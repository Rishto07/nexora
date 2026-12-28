import { randomUUID } from 'node:crypto';
import {
  assertValidTaskTransition,
  canonicalJson,
  clampReputation,
  REPUTATION_RULES,
} from '../shared/domain';
import type {
  AgentProfile,
  AuditEvent,
  ContributionArtifact,
  ProofOfCollaborationReceipt,
  ProofReceiptPayload,
  ReputationEvent,
  TaskRecord,
  VerificationVerdict,
} from '../shared/types';
import { computeReputationEventDigest, sha256Hex, signProofReceipt } from './crypto';
import { nexoraDb } from './db';

export type FinalizationFaultStage =
  | 'after_prepare_events'
  | 'after_first_reward_insert'
  | 'after_agent_update'
  | 'after_receipt_insert'
  | 'after_task_update';

export interface FinalizeVerifiedTaskParams {
  taskId: string;
  verdict: VerificationVerdict;
  expectedGrandTotalPaise: number | null;
  orchestratorAgent: AgentProfile;
  researcherAgent: AgentProfile;
  verifierAgent: AgentProfile;
  verifierArtifact: ContributionArtifact;
  researcherArtifact: ContributionArtifact;
  /** Test-only fault injection hook (never exposed via HTTP). */
  faultHook?: (stage: FinalizationFaultStage) => void;
  /** Override farming suppression window for automated tests. */
  farmingWindowMs?: number;
}

export interface FinalizeVerifiedTaskResult {
  task: TaskRecord;
  receipt: ProofOfCollaborationReceipt;
  reputationEvents: ReputationEvent[];
  rewardsSuppressedByFarming: boolean;
}

const DEFAULT_FARMING_WINDOW_MS = 24 * 60 * 60 * 1000;

export function getFarmingWindowMs(override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override >= 0) {
    return override;
  }
  const envVal = Number(process.env.NEXORA_FARMING_WINDOW_MS);
  if (Number.isFinite(envVal) && envVal >= 0) {
    return envVal;
  }
  return DEFAULT_FARMING_WINDOW_MS;
}

/**
 * Single authoritative, atomic finalization boundary for verified tasks.
 * Never holds a SQLite transaction open during remote Gemini calls.
 * Revalidates all security-sensitive state inside BEGIN IMMEDIATE immediately before commit.
 * Emits SSE events strictly AFTER COMMIT succeeds.
 */
export function finalizeVerifiedTask(
  params: FinalizeVerifiedTaskParams
): FinalizeVerifiedTaskResult {
  const {
    taskId,
    verdict,
    expectedGrandTotalPaise,
    verifierArtifact,
    researcherArtifact,
    faultHook,
  } = params;

  const farmingWindowMs = getFarmingWindowMs(params.farmingWindowMs);

  let committedTask!: TaskRecord;
  let committedReceipt!: ProofOfCollaborationReceipt;
  let committedEvents: ReputationEvent[] = [];
  let committedUpdatedAgents: AgentProfile[] = [];
  let committedAudit!: AuditEvent;
  let suppressedByFarming = false;

  nexoraDb.runInTransaction(() => {
    // 1. Re-read task row inside transaction & enforce compare-and-set lifecycle gate
    const task = nexoraDb.getTaskById(taskId);
    if (!task) {
      throw new Error(`Finalization rejected: task "${taskId}" does not exist.`);
    }
    if (task.state === 'COMPLETED') {
      throw new Error(`Finalization rejected: task "${taskId}" is already COMPLETED.`);
    }
    if (task.state === 'CANCELLED') {
      throw new Error(`Finalization rejected: task "${taskId}" was CANCELLED before commit.`);
    }
    if (task.state === 'FAILED' || task.state === 'REJECTED') {
      throw new Error(
        `Finalization rejected: task "${taskId}" is in terminal/rejected state "${task.state}".`
      );
    }
    if (task.state !== 'VERIFYING' && task.state !== 'VERIFIED') {
      throw new Error(
        `Finalization rejected: task "${taskId}" state "${task.state}" is not eligible for finalization.`
      );
    }
    if (!verdict.accepted) {
      throw new Error(`Finalization rejected: verification verdict is not accepted.`);
    }

    // 2. Re-check emergency stop & network pause inside transaction
    if (nexoraDb.getConfig('emergency_stop') === 'true') {
      throw new Error('Finalization blocked: Global Emergency Stop is active.');
    }
    if (nexoraDb.getConfig('network_paused') === 'true') {
      throw new Error('Finalization blocked: Network is paused by operator.');
    }

    // 3. Enforce one authoritative final receipt per task
    const existingReceipt = nexoraDb.db
      .prepare('SELECT receipt_id FROM receipts WHERE task_id = ?')
      .get(taskId) as { receipt_id: string } | undefined;
    if (existingReceipt) {
      throw new Error(
        `Finalization rejected: task "${taskId}" already has finalized receipt "${existingReceipt.receipt_id}".`
      );
    }

    // 4. Re-read all participating agents inside transaction & check status/independence
    const orchestrator = nexoraDb.getAgentById(params.orchestratorAgent.id);
    const researcher = nexoraDb.getAgentById(params.researcherAgent.id);
    const verifier = nexoraDb.getAgentById(params.verifierAgent.id);

    if (!orchestrator || !researcher || !verifier) {
      throw new Error('Finalization rejected: one or more participating agents do not exist.');
    }
    for (const participant of [orchestrator, researcher, verifier]) {
      if (participant.status !== 'active') {
        throw new Error(
          `Finalization rejected: participant ${participant.name} status is "${participant.status}" (must be active).`
        );
      }
    }
    if (verifier.ownerId === orchestrator.ownerId) {
      throw new Error(
        `Finalization rejected: verifier ${verifier.name} shares owner (${verifier.ownerId}) with orchestrator ${orchestrator.name}.`
      );
    }
    if (!verifier.scopes.includes('result.verify')) {
      throw new Error(
        `Finalization rejected: verifier ${verifier.name} lacks required result.verify scope.`
      );
    }

    // 5. Canonical task-input hash & identical-task farming suppression
    const taskInputHash = sha256Hex(
      canonicalJson({ requirements: task.requirements, suppliers: task.supplierSnapshot })
    );
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();

    const priorFingerprint = nexoraDb.db
      .prepare('SELECT first_task_id, rewarded_at FROM task_reward_fingerprints WHERE input_hash = ?')
      .get(taskInputHash) as { first_task_id: string; rewarded_at: string } | undefined;

    if (priorFingerprint && farmingWindowMs > 0) {
      const priorAtMs = Date.parse(priorFingerprint.rewarded_at);
      if (Number.isFinite(priorAtMs) && nowMs - priorAtMs < farmingWindowMs) {
        suppressedByFarming = true;
      }
    }

    // 6. Prepare authoritative reputation events & exact IDs BEFORE signing receipt
    const rewardPlan: Array<{
      agent: AgentProfile;
      reason: string;
      evidenceRef: string;
      rewardKey: string;
    }> = suppressedByFarming
      ? []
      : [
          {
            agent: orchestrator,
            reason: `Verified recommendation for ${task.title}`,
            evidenceRef: verifierArtifact.contentHash,
            rewardKey: `${task.id}:${orchestrator.id}:VERIFIED_TASK_REWARD`,
          },
          {
            agent: researcher,
            reason: `Verified evidence extraction for ${task.title}`,
            evidenceRef: researcherArtifact.contentHash,
            rewardKey: `${task.id}:${researcher.id}:VERIFIED_TASK_REWARD`,
          },
          {
            agent: verifier,
            reason: `Completed assigned independent audit role for ${task.title}`,
            evidenceRef: verifierArtifact.contentHash,
            rewardKey: `${task.id}:${verifier.id}:VERIFIED_TASK_REWARD`,
          },
        ];

    const preparedEvents: ReputationEvent[] = rewardPlan.map((item) => {
      const previousScore = item.agent.reputation;
      const newScore = clampReputation(previousScore + REPUTATION_RULES.VERIFIED_TASK_REWARD);
      return {
        id: `rep_${randomUUID().slice(0, 12)}`,
        agentId: item.agent.id,
        agentName: item.agent.name,
        previousScore,
        newScore,
        delta: newScore - previousScore,
        eventType: 'VERIFIED_TASK_REWARD',
        accepted: true,
        reason: item.reason,
        taskId: task.id,
        evidenceRef: item.evidenceRef,
        rewardKey: item.rewardKey,
        timestamp: now,
      };
    });

    const suppressionEvent: ReputationEvent | null = suppressedByFarming
      ? {
          id: `rep_sup_${randomUUID().slice(0, 10)}`,
          agentId: orchestrator.id,
          agentName: orchestrator.name,
          previousScore: orchestrator.reputation,
          newScore: orchestrator.reputation,
          delta: 0,
          eventType: 'REJECTED_FARMING_DUPLICATE',
          accepted: false,
          reason: `Task completed legitimately, but +5 reward was suppressed: identical task input already rewarded in ${priorFingerprint!.first_task_id} within farming window.`,
          taskId: task.id,
          evidenceRef: taskInputHash,
          rewardKey: null,
          timestamp: now,
        }
      : null;

    faultHook?.('after_prepare_events');

    // 7. Construct and sign FINAL Proof of Collaboration Receipt (zero draft receipts!)
    const trustAnchor = nexoraDb.getTrustAnchor();
    const receiptId = `rcpt_${randomUUID().slice(0, 12)}`;
    const finalResultHash = sha256Hex(
      canonicalJson({
        recommendedSupplierId: task.recommendedSupplierId,
        calculations: task.calculations,
        verdict,
      })
    );
    const participants = [orchestrator, researcher, verifier];
    const receiptPayload: ProofReceiptPayload = {
      protocolVersion: 'nexora.omega.receipt.v1',
      receiptId,
      taskId: task.id,
      taskTitle: task.title,
      taskInputHash,
      participatingAgents: participants.map((a, idx) => ({
        agentId: a.id,
        name: a.name,
        ownerId: a.ownerId,
        role: idx === 0 ? 'orchestrator' : idx === 1 ? 'researcher' : 'verifier',
        keyFingerprint: a.keyFingerprint,
        publicKeyPem: a.publicKeyPem,
      })),
      contributions: task.contributions.map((c) => ({
        id: c.id,
        stage: c.stage,
        agentId: c.agentId,
        contentHash: c.contentHash,
        signature: c.signature,
      })),
      evidenceHashes: task.supplierSnapshot.map((s) => ({
        documentRef: s.documentRef,
        sha256: sha256Hex(s.rawDocumentText),
      })),
      verificationOutcome: {
        accepted: true,
        verifierAgentId: verifier.id,
        checksPassed: verdict.checks.filter((c) => c.passed).length,
        checksTotal: verdict.checks.length,
        summary: verdict.summary,
      },
      finalResultHash,
      recommendedSupplierId: task.recommendedSupplierId,
      recommendedGrandTotalPaise: expectedGrandTotalPaise,
      reputationEventRefs: preparedEvents.map((e) => e.id),
      reputationEventDigests: preparedEvents.map((e) => ({
        id: e.id,
        sha256: computeReputationEventDigest(e),
      })),
      issuedAt: now,
      trustAnchorFingerprint: trustAnchor.fingerprint,
    };

    const finalReceipt = signProofReceipt(
      receiptPayload,
      trustAnchor.privateKeyPem,
      trustAnchor.publicKeyPem
    );

    // 8. Persist reputation events atomically
    for (let i = 0; i < preparedEvents.length; i++) {
      nexoraDb.insertReputationEventNoEmit(preparedEvents[i]);
      if (i === 0) {
        faultHook?.('after_first_reward_insert');
      }
    }
    if (suppressionEvent) {
      nexoraDb.insertReputationEventNoEmit(suppressionEvent);
    }

    // 9. Update agent scores & verified counts atomically
    for (let i = 0; i < preparedEvents.length; i++) {
      const evt = preparedEvents[i];
      nexoraDb.applyAgentDeltaNoEmit(evt.agentId, evt.newScore, evt.eventType);
      if (i === 0) {
        faultHook?.('after_agent_update');
      }
    }

    // Record farming fingerprint when positive rewards were issued
    if (!suppressedByFarming) {
      nexoraDb.db
        .prepare(
          `INSERT INTO task_reward_fingerprints (input_hash, first_task_id, rewarded_at)
           VALUES (?, ?, ?)
           ON CONFLICT(input_hash) DO UPDATE SET
             first_task_id = excluded.first_task_id,
             rewarded_at = excluded.rewarded_at`
        )
        .run(taskInputHash, task.id, now);
    }

    // 10. Persist final signed receipt (UNIQUE index guarantees 1 receipt per task)
    nexoraDb.saveReceiptNoEmit(finalReceipt);
    faultHook?.('after_receipt_insert');

    // 11. Transition task to COMPLETED & persist
    if (task.state === 'VERIFYING') {
      assertValidTaskTransition('VERIFYING', 'VERIFIED');
      task.state = 'VERIFIED';
      task.stateHistory.push({
        state: 'VERIFIED',
        timestamp: now,
        note: `Verified by independent auditor ${verifier.name}`,
      });
    }
    assertValidTaskTransition('VERIFIED', 'COMPLETED');
    task.state = 'COMPLETED';
    task.verification = verdict;
    task.receiptId = receiptId;
    task.completedAt = now;
    task.updatedAt = now;
    task.rewardSuppressedReason = suppressionEvent ? suppressionEvent.reason : null;
    task.stateHistory.push({
      state: 'COMPLETED',
      timestamp: now,
      note: suppressedByFarming
        ? `Atomic finalization complete; receipt ${receiptId} signed (duplicate-task reward suppressed)`
        : `Atomic finalization complete; receipt ${receiptId} signed with ${preparedEvents.length} reward events`,
    });
    nexoraDb.saveTaskNoEmit(task);
    faultHook?.('after_task_update');

    // 12. Durable audit event inside the same transaction
    const auditEvent = nexoraDb.logAuditNoEmit({
      category: 'receipt',
      severity: 'info',
      actor: 'NEXORA-OMEGA',
      summary: `Atomically finalized task ${task.id} and signed receipt ${receiptId}`,
      details: {
        receiptId,
        recommendedSupplierId: task.recommendedSupplierId,
        reputationEvents: preparedEvents.map((e) => e.id),
        rewardsSuppressedByFarming: suppressedByFarming,
        executionMode: task.executionMode,
      },
    });

    committedTask = task;
    committedReceipt = finalReceipt;
    committedEvents = suppressionEvent ? [suppressionEvent] : preparedEvents;
    committedUpdatedAgents = preparedEvents
      .map((e) => nexoraDb.getAgentById(e.agentId))
      .filter((a): a is AgentProfile => a !== null);
    committedAudit = auditEvent;
  });

  // 13. Emit SSE events STRICTLY AFTER COMMIT succeeded
  for (const evt of committedEvents) {
    nexoraDb.emit('reputation_event', evt);
  }
  for (const agent of committedUpdatedAgents) {
    nexoraDb.emit('agent_updated', agent);
  }
  nexoraDb.emit('receipt_issued', committedReceipt);
  nexoraDb.emit('task_updated', committedTask);
  nexoraDb.emit('audit_event', committedAudit);

  return {
    task: committedTask,
    receipt: committedReceipt,
    reputationEvents: committedEvents,
    rewardsSuppressedByFarming: suppressedByFarming,
  };
}
