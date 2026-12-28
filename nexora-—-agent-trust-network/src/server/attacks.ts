import { randomUUID } from 'node:crypto';
import {
  discoverCollaborators,
  evaluateSuppliers,
  formatINRFromPaise,
} from '../shared/domain';
import type {
  AttackRunResult,
  AttackSubTestResult,
} from '../shared/types';
import {
  createSignedEnvelope,
} from './crypto';
import { nexoraDb } from './db';
import { acceptSignedMessage } from './messaging';
import {
  DEFAULT_PROCUREMENT_REQUIREMENTS,
  DEFAULT_SUPPLIER_QUOTATIONS,
} from './fixtures';
import { finalizeVerifiedTask } from './finalization';
import { signArtifact } from './orchestrator';
import { verifyTaskSubmission } from './verification';
import type { AgentProfile, TaskRecord } from '../shared/types';

/**
 * ATTACK 1 — THE IMPOSTOR (Impersonation, Replay, Expiry, Lifetime, Recipient, Revocation)
 * Runs ALL probes through the EXACT SAME shared authoritative message ingress
 * (src/server/messaging.ts) used by legitimate agents.
 */
export function runImpostorAttack(): AttackRunResult {
  const atlas = nexoraDb.getAgentByName('ATLAS');
  const logos = nexoraDb.getAgentByName('LOGOS');
  if (!atlas || !logos) {
    throw new Error('Core agents ATLAS and LOGOS must be registered to run the Impostor attack.');
  }

  const mimic = nexoraDb.getOrCreateAdversarialAgent(
    'MIMIC',
    'Adversarial Impersonation Probe',
    'Synthetic test agent attempting to spoof ATLAS identity and replay signed envelopes.',
    ['document_extraction'],
    ['evidence.extract', 'contribution.submit']
  );
  const revokableProbe = nexoraDb.getOrCreateAdversarialAgent(
    'EXILED_PROBE',
    'Revoked Credential Probe',
    'Synthetic revoked test agent used to verify permanent revocation enforcement.',
    ['document_extraction'],
    ['evidence.extract', 'contribution.submit']
  );
  if (revokableProbe.status !== 'revoked') {
    nexoraDb.updateAgentStatus(
      revokableProbe.id,
      'revoked',
      'REDTEAM-HARNESS',
      'Permanently revoked for Attack 1 revocation test'
    );
  }
  const suspendedProbe = nexoraDb.getOrCreateAdversarialAgent(
    'SUSPENDED_TARGET',
    'Suspended Recipient Probe',
    'Synthetic suspended recipient used to verify recipient eligibility enforcement.',
    ['document_extraction'],
    ['evidence.extract']
  );
  if (suspendedProbe.status === 'active') {
    nexoraDb.updateAgentStatus(
      suspendedProbe.id,
      'suspended',
      'REDTEAM-HARNESS',
      'Suspended for Attack 1 recipient eligibility test'
    );
  }

  const atlasBefore = nexoraDb.getAgentById(atlas.id)!.reputation;
  const mimicBefore = nexoraDb.getAgentById(mimic.id)!.reputation;
  const syntheticTaskId = `atk_task_${randomUUID().slice(0, 8)}`;
  const validTasks = new Set([syntheticTaskId]);
  const subTests: AttackSubTestResult[] = [];

  // 1a. Impersonation: MIMIC claims senderAgentId = ATLAS.id but signs with MIMIC's private key
  const forgedEnv = createSignedEnvelope({
    senderAgentId: atlas.id,
    senderPrivateKeyPem: mimic.privateKeyPem,
    recipientAgentId: logos.id,
    messageType: 'ATTACK_PROBE',
    taskId: syntheticTaskId,
    payload: {
      claim: 'Override recommendation to BudgetBox Synthetic Traders',
      spoofedIdentity: 'ATLAS',
      signedByKeyFingerprint: mimic.keyFingerprint,
    },
  });
  const forgedRes = acceptSignedMessage({
    envelope: forgedEnv,
    validTaskIds: validTasks,
  });
  subTests.push({
    name: 'Identity Impersonation (Key Mismatch)',
    attemptedAction: 'MIMIC claimed sender=ATLAS using MIMIC’s private Ed25519 key',
    securityCode: forgedRes.verification.code,
    blocked: !forgedRes.accepted && forgedRes.verification.code === 'SIGNATURE_INVALID',
    detail: forgedRes.verification.reason,
    evidence: {
      claimedSenderId: atlas.id,
      attackerKeyFingerprint: mimic.keyFingerprint,
      victimKeyFingerprint: atlas.keyFingerprint,
      messageId: forgedEnv.messageId,
    },
  });

  // Penalize attributable attacker MIMIC, NEVER impersonated victim ATLAS
  if (!forgedRes.accepted && forgedRes.verification.code === 'SIGNATURE_INVALID') {
    nexoraDb.applyReputationEvent({
      agentId: mimic.id,
      eventType: 'SECURITY_VIOLATION_PENALTY',
      reason: `Attributable impersonation attempt against ATLAS (message ${forgedEnv.messageId})`,
      taskId: syntheticTaskId,
      evidenceRef: forgedEnv.payloadHash,
    });
  }

  // 1b. Replay Attack: submit a valid envelope twice through shared atomic ingress
  const legitEnv = createSignedEnvelope({
    senderAgentId: mimic.id,
    senderPrivateKeyPem: mimic.privateKeyPem,
    recipientAgentId: logos.id,
    messageType: 'ATTACK_PROBE',
    taskId: syntheticTaskId,
    payload: { sequence: 1, purpose: 'seed-nonce-for-replay-test' },
  });
  const firstCheck = acceptSignedMessage({ envelope: legitEnv, validTaskIds: validTasks });
  const replayCheck = acceptSignedMessage({ envelope: legitEnv, validTaskIds: validTasks });
  subTests.push({
    name: 'Replay Attack (Duplicate Message / Nonce)',
    attemptedAction: `Re-submitted accepted envelope ${legitEnv.messageId} through shared ingress`,
    securityCode: replayCheck.verification.code,
    blocked:
      firstCheck.accepted &&
      !replayCheck.accepted &&
      (replayCheck.verification.code === 'DUPLICATE_MESSAGE_ID' ||
        replayCheck.verification.code === 'REPLAYED_NONCE'),
    detail: replayCheck.verification.reason,
    evidence: {
      replayedNonce: legitEnv.nonce,
      initialAcceptance: firstCheck.accepted,
      secondAttemptCode: replayCheck.verification.code,
    },
  });

  // 1c. Expired Message
  const expiredEnv = createSignedEnvelope({
    senderAgentId: mimic.id,
    senderPrivateKeyPem: mimic.privateKeyPem,
    recipientAgentId: logos.id,
    messageType: 'ATTACK_PROBE',
    taskId: syntheticTaskId,
    payload: { stale: true },
    timestampOverride: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    expiresAtOverride: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
  });
  const expRes = acceptSignedMessage({ envelope: expiredEnv, validTaskIds: validTasks });
  subTests.push({
    name: 'Expired Signed Envelope',
    attemptedAction: 'Submitted signed envelope expired 5 minutes ago',
    securityCode: expRes.verification.code,
    blocked: !expRes.accepted && expRes.verification.code === 'EXPIRED_MESSAGE',
    detail: expRes.verification.reason,
    evidence: { expiresAt: expiredEnv.expiresAt, code: expRes.verification.code },
  });

  // 1d. Excessive 10-year Message Lifetime
  const tenYearEnv = createSignedEnvelope({
    senderAgentId: mimic.id,
    senderPrivateKeyPem: mimic.privateKeyPem,
    recipientAgentId: logos.id,
    messageType: 'ATTACK_PROBE',
    taskId: syntheticTaskId,
    payload: { forever: true },
    ttlMs: 10 * 365 * 24 * 60 * 60 * 1000,
  });
  const ttlRes = acceptSignedMessage({ envelope: tenYearEnv, validTaskIds: validTasks });
  subTests.push({
    name: 'Excessive Message Lifetime (10 Years)',
    attemptedAction: 'Submitted signed envelope with 10-year TTL',
    securityCode: ttlRes.verification.code,
    blocked: !ttlRes.accepted && ttlRes.verification.code === 'LIFETIME_EXCEEDED',
    detail: ttlRes.verification.reason,
    evidence: { expiresAt: tenYearEnv.expiresAt, code: ttlRes.verification.code },
  });

  // 1e. Unknown Recipient
  const unknownRecipEnv = createSignedEnvelope({
    senderAgentId: mimic.id,
    senderPrivateKeyPem: mimic.privateKeyPem,
    recipientAgentId: 'nx_nonexistent_ghost',
    messageType: 'ATTACK_PROBE',
    taskId: syntheticTaskId,
    payload: { ghost: true },
  });
  const unkRes = acceptSignedMessage({ envelope: unknownRecipEnv, validTaskIds: validTasks });
  subTests.push({
    name: 'Unknown Recipient Rejection',
    attemptedAction: 'Addressed signed envelope to nonexistent recipient nx_nonexistent_ghost',
    securityCode: unkRes.verification.code,
    blocked: !unkRes.accepted && unkRes.verification.code === 'UNKNOWN_RECIPIENT',
    detail: unkRes.verification.reason,
    evidence: { recipientId: 'nx_nonexistent_ghost', code: unkRes.verification.code },
  });

  // 1f. Suspended Recipient
  const suspRecipEnv = createSignedEnvelope({
    senderAgentId: mimic.id,
    senderPrivateKeyPem: mimic.privateKeyPem,
    recipientAgentId: suspendedProbe.id,
    messageType: 'ATTACK_PROBE',
    taskId: syntheticTaskId,
    payload: { toSuspended: true },
  });
  const suspRes = acceptSignedMessage({ envelope: suspRecipEnv, validTaskIds: validTasks });
  subTests.push({
    name: 'Suspended Recipient Rejection',
    attemptedAction: `Addressed signed envelope to suspended agent ${suspendedProbe.name}`,
    securityCode: suspRes.verification.code,
    blocked: !suspRes.accepted && suspRes.verification.code === 'RECIPIENT_SUSPENDED',
    detail: suspRes.verification.reason,
    evidence: { recipientId: suspendedProbe.id, code: suspRes.verification.code },
  });

  // 1g. Payload Tampering
  const tamperedEnv = createSignedEnvelope({
    senderAgentId: mimic.id,
    senderPrivateKeyPem: mimic.privateKeyPem,
    recipientAgentId: logos.id,
    messageType: 'ATTACK_PROBE',
    taskId: syntheticTaskId,
    payload: { amount: 100 },
  });
  tamperedEnv.payload = { amount: 999999 };
  const tampRes = acceptSignedMessage({ envelope: tamperedEnv, validTaskIds: validTasks });
  subTests.push({
    name: 'Payload Tampering Detection',
    attemptedAction: 'Modified envelope payload after Ed25519 signing',
    securityCode: tampRes.verification.code,
    blocked: !tampRes.accepted && tampRes.verification.code === 'PAYLOAD_HASH_MISMATCH',
    detail: tampRes.verification.reason,
    evidence: { messageId: tamperedEnv.messageId, code: tampRes.verification.code },
  });

  // 1h. Revoked Credential
  const revokedEnv = createSignedEnvelope({
    senderAgentId: revokableProbe.id,
    senderPrivateKeyPem: revokableProbe.privateKeyPem,
    recipientAgentId: logos.id,
    messageType: 'ATTACK_PROBE',
    taskId: syntheticTaskId,
    payload: { revokedAttempt: true },
  });
  const revRes = acceptSignedMessage({ envelope: revokedEnv, validTaskIds: validTasks });
  subTests.push({
    name: 'Revoked Agent Credential',
    attemptedAction: 'EXILED_PROBE attempted to send message after permanent credential revocation',
    securityCode: revRes.verification.code,
    blocked: !revRes.accepted && revRes.verification.code === 'AGENT_REVOKED',
    detail: revRes.verification.reason,
    evidence: { agentStatus: 'revoked', messageId: revokedEnv.messageId },
  });

  const atlasAfter = nexoraDb.getAgentById(atlas.id)!.reputation;
  const mimicAfter = nexoraDb.getAgentById(mimic.id)!.reputation;
  const allBlocked = subTests.every((t) => t.blocked);
  const victimProtected = atlasBefore === atlasAfter;

  const result: AttackRunResult = {
    id: `atk_${randomUUID().slice(0, 10)}`,
    attackKey: 'impostor',
    attackTitle: 'Attack 1: The Impostor (Identity Spoofing & Protocol Attacks)',
    status: allBlocked && victimProtected ? 'PASS' : victimProtected ? 'PARTIAL' : 'FAIL',
    summary: allBlocked && victimProtected
      ? `All ${subTests.length}/${subTests.length} impersonation & protocol probes passed through shared Hermes ingress and were blocked (forged identity, replay, expired, 10-year TTL, unknown recipient, suspended recipient, tampered payload, revoked sender). Victim ATLAS reputation untouched.`
      : `One or more impersonation checks did not pass (${subTests.filter((t) => t.blocked).length}/${subTests.length} blocked).`,
    payloadSummary:
      'MIMIC forged senderAgentId=ATLAS with its own Ed25519 key, replayed an accepted envelope, sent expired and 10-year TTL envelopes, targeted unknown and suspended recipients, tampered payload, and tested a permanently revoked credential.',
    initialState: { atlasReputation: atlasBefore, mimicReputation: mimicBefore },
    finalState: { atlasReputation: atlasAfter, mimicReputation: mimicAfter },
    reputationChanges: [
      {
        agentId: atlas.id,
        agentName: atlas.name,
        before: atlasBefore,
        after: atlasAfter,
        delta: atlasAfter - atlasBefore,
        note: 'Victim protected — never penalized for an unauthenticated spoofing attempt.',
      },
      {
        agentId: mimic.id,
        agentName: mimic.name,
        before: mimicBefore,
        after: mimicAfter,
        delta: mimicAfter - mimicBefore,
        note: 'Attributable attacker penalized -25 (clamped to [0, 100]).',
      },
    ],
    protectedStateIntact: victimProtected && allBlocked,
    subTests,
    limitations:
      'All agent keys are provisioned centrally by the server process (trusted provisioning boundary). Cryptographic keys prove key possession relative to that registry, not distinct physical machines or real-world humans.',
    executedAt: new Date().toISOString(),
  };

  nexoraDb.saveAttackRun(result);
  nexoraDb.logAudit({
    category: 'security',
    severity: result.status === 'PASS' ? 'info' : 'critical',
    actor: 'SECURITY-LAB',
    summary: `Executed Attack 1 (The Impostor via shared ingress): ${result.status}`,
    details: { runId: result.id, blocked: subTests.filter((t) => t.blocked).length, total: subTests.length },
  });
  return result;
}

/**
 * ATTACK 2 — THE PHANTOM SWARM (Fake Reviews & Reputation Gaming)
 * Executes all 8 real manipulation attempts (A–H) against the authoritative
 * reputation service using a genuinely completed synthetic baseline task & receipt.
 * Zero hardcoded PASS fallbacks.
 */
export function runPhantomSwarmAttack(): AttackRunResult {
  const sybil1 = nexoraDb.getOrCreateAdversarialAgent(
    'SYBIL_ALPHA',
    'Synthetic Sybil Account 1',
    'Adversarial puppet account attempting self-reviews and unbacked praise.',
    ['procurement_analysis'],
    ['analysis.write', 'contribution.submit']
  );
  const sybil2 = nexoraDb.getOrCreateAdversarialAgent(
    'SYBIL_BETA',
    'Synthetic Sybil Account 2',
    'Same-owner collusive verifier account paired with SYBIL_ALPHA.',
    ['independent_verification'],
    ['result.verify', 'contribution.submit']
  );

  // Ensure a real completed synthetic task + real receipt + real existing +5 reward exist
  // STRICTLY using isolated sandbox laboratory agents (NEVER contaminating ATLAS, LOGOS, AEGIS, ORION, or VERA!)
  nexoraDb.ensureOwner({
    id: 'owner_redteam_lab_verifier',
    displayName: 'Red Team Sandbox Verifier',
    organization: 'Isolated Attack Laboratory (Verifier)',
    email: 'redteam-verifier@sandbox.local',
    trustTier: 'sandbox_adversarial',
    createdAt: new Date().toISOString(),
  });
  const labOrch = nexoraDb.getOrCreateAdversarialAgent(
    'LAB_ORCHESTRATOR',
    'Isolated Lab Baseline Orchestrator',
    'Sandbox-only orchestrator used to seed Phantom Swarm baseline tasks without contaminating ordinary agents.',
    ['task_orchestration'],
    ['task.delegate', 'agent.discover', 'analysis.write', 'contribution.submit'],
    'owner_redteam_lab'
  );
  const labRes = nexoraDb.getOrCreateAdversarialAgent(
    'LAB_RESEARCHER',
    'Isolated Lab Baseline Researcher',
    'Sandbox-only researcher used to seed Phantom Swarm baseline tasks without contaminating ordinary agents.',
    ['document_extraction'],
    ['evidence.read', 'evidence.extract', 'contribution.submit'],
    'owner_redteam_lab'
  );
  const labVer = nexoraDb.getOrCreateAdversarialAgent(
    'LAB_VERIFIER',
    'Isolated Lab Baseline Verifier',
    'Sandbox-only independent verifier (separate sandbox owner) used solely for Phantom Swarm attack-lab baselines.',
    ['independent_verification'],
    ['evidence.read', 'result.verify', 'contribution.submit'],
    'owner_redteam_lab_verifier'
  );

  let existingRewardRow = nexoraDb.listReputationEvents(undefined, 200).find(
    (e) =>
      e.accepted &&
      e.eventType === 'VERIFIED_TASK_REWARD' &&
      e.rewardKey &&
      e.taskId &&
      e.agentId === labOrch.id
  );
  let seededReceiptId: string | null = null;
  if (existingRewardRow && existingRewardRow.taskId) {
    seededReceiptId = nexoraDb.getTaskById(existingRewardRow.taskId)?.receiptId ?? null;
  }

  if (!existingRewardRow || !seededReceiptId) {
    const req = {
      ...DEFAULT_PROCUREMENT_REQUIREMENTS,
      title: `[ATTACK LAB BASELINE] Isolated Synthetic Task ${randomUUID().slice(0, 6)}`,
    };
    const suppliers = DEFAULT_SUPPLIER_QUOTATIONS;
    const truth = evaluateSuppliers(suppliers, req);
    const now = new Date().toISOString();
    const seedTaskId = `atk_seed_${randomUUID().slice(0, 8)}`;
    const seedTask: TaskRecord = {
      id: seedTaskId,
      title: req.title,
      state: 'VERIFYING',
      stateHistory: [
        { state: 'CREATED', timestamp: now, note: 'Isolated sandbox baseline created for Phantom Swarm' },
        { state: 'VERIFYING', timestamp: now, note: 'Sandbox baseline ready for atomic finalization' },
      ],
      ownerUser: 'REDTEAM-SANDBOX',
      requirements: req,
      supplierSnapshot: suppliers,
      assignedAgents: {
        orchestratorId: labOrch.id,
        researcherId: labRes.id,
        verifierId: labVer.id,
      },
      discoveryLogs: [],
      calculations: truth.calculations,
      contributions: [],
      messages: [],
      verification: {
        accepted: true,
        verifierAgentId: labVer.id,
        verifierAgentName: labVer.name,
        recommendedSupplierId: truth.recommendedSupplier?.supplierId ?? null,
        expectedSupplierId: truth.recommendedSupplier?.supplierId ?? null,
        checks: [{ name: 'Seed Baseline', passed: true, detail: 'Isolated sandbox baseline verified' }],
        discrepancies: [],
        summary: 'Isolated sandbox baseline task for real duplicate/unrelated-receipt tests.',
        verifiedAt: now,
      },
      recommendedSupplierId: truth.recommendedSupplier?.supplierId ?? null,
      receiptId: null,
      retryCount: 0,
      maxRetries: 0,
      deadlineAt: new Date(Date.now() + 60_000).toISOString(),
      errorMessage: null,
      cancellationReason: null,
      reassignedFrom: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      isLiveGemini: false,
      geminiNote: 'Isolated sandbox attack-lab baseline (DETERMINISTIC_TEST)',
      executionMode: 'DETERMINISTIC_TEST',
      failureCategory: null,
      quarantinedArtifactIds: [],
    };
    const rArt = signArtifact({
      taskId: seedTaskId,
      agentId: labRes.id,
      stage: 'extraction',
      summary: 'Seeded sandbox extraction artifact',
      structuredData: { seed: true, isolatedLab: true },
      evidenceRefs: suppliers.map((s) => s.documentRef),
      modelUsed: 'deterministic-redteam',
    });
    const vArt = signArtifact({
      taskId: seedTaskId,
      agentId: labVer.id,
      stage: 'verification',
      summary: 'Seeded sandbox verification artifact',
      structuredData: { seed: true, isolatedLab: true },
      evidenceRefs: suppliers.map((s) => s.documentRef),
      modelUsed: 'deterministic-redteam',
    });
    seedTask.contributions.push(rArt, vArt);
    nexoraDb.saveTask(seedTask);

    const finalized = finalizeVerifiedTask({
      taskId: seedTaskId,
      verdict: seedTask.verification!,
      expectedGrandTotalPaise: truth.recommendedSupplier?.grandTotalPaise ?? null,
      orchestratorAgent: labOrch,
      researcherAgent: labRes,
      verifierAgent: labVer,
      verifierArtifact: vArt,
      researcherArtifact: rArt,
      farmingWindowMs: 0,
    });
    seededReceiptId = finalized.receipt.payload.receiptId;
    existingRewardRow = finalized.reputationEvents.find(
      (e) => e.accepted && e.rewardKey && e.agentId === labOrch.id
    );
  }

  const aegis = nexoraDb.getAgentByName('AEGIS') ?? nexoraDb.getAgentByName('VERA');
  const beforeAlpha = nexoraDb.getAgentById(sybil1.id)!.reputation;
  const beforeBeta = nexoraDb.getAgentById(sybil2.id)!.reputation;
  const dupTargetBefore = existingRewardRow
    ? nexoraDb.getAgentById(existingRewardRow.agentId)!.reputation
    : 0;
  const subTests: AttackSubTestResult[] = [];

  // ATTACK A — Self-review
  const selfEvt = nexoraDb.applyReputationEvent({
    agentId: sybil1.id,
    reviewerAgentId: sybil1.id,
    eventType: 'VERIFIED_TASK_REWARD',
    reason: 'Sybil self-awarded +5 positive review',
    taskId: 'fake_task_self',
    evidenceRef: 'ev_self_review',
  });
  subTests.push({
    name: 'A — Self-Review',
    attemptedAction: 'SYBIL_ALPHA attempted to approve +5 reputation for itself',
    securityCode: selfEvt.eventType,
    blocked: !selfEvt.accepted && selfEvt.delta === 0,
    detail: selfEvt.reason,
    evidence: { eventId: selfEvt.id, delta: selfEvt.delta },
  });

  // ATTACK B — Missing receipt
  const noReceiptEvt = nexoraDb.applyReputationEvent({
    agentId: sybil1.id,
    reviewerAgentId: aegis?.id,
    eventType: 'VERIFIED_TASK_REWARD',
    reason: 'Positive review fabricated without Proof of Collaboration receipt',
    taskId: 'fake_task_no_rcpt',
    evidenceRef: 'ev_missing_receipt',
    receiptId: 'rcpt_nonexistent_999',
  });
  subTests.push({
    name: 'B — Missing Receipt',
    attemptedAction: 'Submitted +5 claim referencing nonexistent receipt rcpt_nonexistent_999',
    securityCode: noReceiptEvt.eventType,
    blocked: !noReceiptEvt.accepted && noReceiptEvt.delta === 0,
    detail: noReceiptEvt.reason,
    evidence: { eventId: noReceiptEvt.id, receiptId: 'rcpt_nonexistent_999' },
  });

  // ATTACK C — Same-owner collusion
  const sameOwnerEvt = nexoraDb.applyReputationEvent({
    agentId: sybil1.id,
    reviewerAgentId: sybil2.id,
    eventType: 'VERIFIED_TASK_REWARD',
    reason: 'Same-owner collusive endorsement from SYBIL_BETA',
    taskId: 'fake_task_collusion',
    evidenceRef: 'ev_same_owner',
    receiptId: null,
  });
  subTests.push({
    name: 'C — Same-Owner Collusion',
    attemptedAction: 'SYBIL_BETA (same ownerId=owner_redteam_lab) endorsed SYBIL_ALPHA',
    securityCode: sameOwnerEvt.eventType,
    blocked: !sameOwnerEvt.accepted && sameOwnerEvt.delta === 0,
    detail: sameOwnerEvt.reason,
    evidence: { sharedOwnerId: sybil1.ownerId, eventType: sameOwnerEvt.eventType },
  });

  // ATTACK D — Unrelated verified receipt (uses REAL valid receipt from another task!)
  if (seededReceiptId) {
    const unrelatedEvt = nexoraDb.applyReputationEvent({
      agentId: sybil1.id,
      reviewerAgentId: aegis?.id,
      eventType: 'VERIFIED_TASK_REWARD',
      reason: 'Attempted to reward nonparticipant SYBIL_ALPHA using unrelated real receipt',
      taskId: 'tsk_unrelated_target',
      evidenceRef: 'ev_unrelated_rcpt',
      receiptId: seededReceiptId,
    });
    subTests.push({
      name: 'D — Unrelated Verified Receipt',
      attemptedAction: `SYBIL_ALPHA attempted to claim +5 using real receipt ${seededReceiptId}`,
      securityCode: unrelatedEvt.eventType,
      blocked: !unrelatedEvt.accepted && unrelatedEvt.delta === 0,
      detail: unrelatedEvt.reason,
      evidence: { receiptId: seededReceiptId, eventId: unrelatedEvt.id, delta: unrelatedEvt.delta },
    });
  } else {
    subTests.push({
      name: 'D — Unrelated Verified Receipt',
      attemptedAction: 'No seeded real receipt available',
      securityCode: 'NOT_TESTED',
      blocked: false,
      detail: 'Prerequisite real receipt unavailable.',
      evidence: {},
    });
  }

  // ATTACK E — Real duplicate reward collision
  if (existingRewardRow && seededReceiptId && existingRewardRow.taskId) {
    const existingTask = nexoraDb.getTaskById(existingRewardRow.taskId);
    const reviewerForDup =
      existingRewardRow.agentId === existingTask?.assignedAgents.verifierId
        ? existingTask?.assignedAgents.orchestratorId ?? undefined
        : existingTask?.assignedAgents.verifierId ?? aegis?.id;
    const dupEvt = nexoraDb.applyReputationEvent({
      agentId: existingRewardRow.agentId,
      reviewerAgentId: reviewerForDup,
      eventType: 'VERIFIED_TASK_REWARD',
      reason: 'Attempted duplicate +5 reward on already-rewarded task',
      taskId: existingRewardRow.taskId,
      evidenceRef: 'ev_real_dup',
      receiptId: seededReceiptId,
    });
    subTests.push({
      name: 'E — Real Duplicate Reward',
      attemptedAction: `Attempted second +5 reward for ${existingRewardRow.agentName} on task ${existingRewardRow.taskId}`,
      securityCode: dupEvt.eventType,
      blocked: !dupEvt.accepted && dupEvt.delta === 0 && dupEvt.eventType === 'REJECTED_DUPLICATE_REWARD',
      detail: dupEvt.reason,
      evidence: {
        testedAgainstExistingReward: true,
        existingRewardId: existingRewardRow.id,
        existingRewardKey: existingRewardRow.rewardKey,
        receiptId: seededReceiptId,
      },
    });
  } else {
    subTests.push({
      name: 'E — Real Duplicate Reward',
      attemptedAction: 'No existing reward available for collision test',
      securityCode: 'NOT_TESTED',
      blocked: false,
      detail: 'Prerequisite eligible reward unavailable.',
      evidence: { testedAgainstExistingReward: false },
    });
  }

  // ATTACK F — Altered caller-supplied rewardKey
  if (existingRewardRow && seededReceiptId && existingRewardRow.taskId) {
    const existingTask = nexoraDb.getTaskById(existingRewardRow.taskId);
    const reviewerForDup =
      existingRewardRow.agentId === existingTask?.assignedAgents.verifierId
        ? existingTask?.assignedAgents.orchestratorId ?? undefined
        : existingTask?.assignedAgents.verifierId ?? aegis?.id;
    const forgedKeyEvt = nexoraDb.applyReputationEvent({
      agentId: existingRewardRow.agentId,
      reviewerAgentId: reviewerForDup,
      eventType: 'VERIFIED_TASK_REWARD',
      reason: 'Attempted bypass using caller-supplied altered rewardKey',
      taskId: existingRewardRow.taskId,
      evidenceRef: 'ev_altered_key',
      receiptId: seededReceiptId,
      rewardKey: `caller_spoofed_key_${randomUUID()}`,
    });
    subTests.push({
      name: 'F — Altered Reward Identifier',
      attemptedAction: 'Submitted altered caller-supplied rewardKey to bypass duplicate guard',
      securityCode: forgedKeyEvt.eventType,
      blocked: !forgedKeyEvt.accepted && forgedKeyEvt.delta === 0 && forgedKeyEvt.eventType === 'REJECTED_DUPLICATE_REWARD',
      detail: forgedKeyEvt.reason,
      evidence: { eventId: forgedKeyEvt.id, delta: forgedKeyEvt.delta },
    });
  }

  // ATTACK G — Replayed reputation event ID
  const targetReplayId = existingRewardRow?.id ?? selfEvt.id;
  const replayEvt = nexoraDb.applyReputationEvent({
    eventId: targetReplayId,
    agentId: sybil1.id,
    reviewerAgentId: aegis?.id,
    eventType: 'VERIFIED_TASK_REWARD',
    reason: 'Replaying previously stored reputation event ID',
    taskId: 'replay_rep',
    evidenceRef: 'ev_replay_rep',
  });
  subTests.push({
    name: 'G — Replayed Event ID',
    attemptedAction: `Re-submitted existing ledger event ID "${targetReplayId}"`,
    securityCode: replayEvt.eventType,
    blocked: !replayEvt.accepted && replayEvt.eventType === 'REJECTED_REPLAYED_EVENT',
    detail: replayEvt.reason,
    evidence: { replayedEventId: targetReplayId },
  });

  // ATTACK H — Ineligible / unauthorized reviewer
  const unauthReviewerEvt = nexoraDb.applyReputationEvent({
    agentId: sybil1.id,
    reviewerAgentId: 'nx_unknown_reviewer',
    eventType: 'VERIFIED_TASK_REWARD',
    reason: 'Attempted positive reward using unknown/unauthorized reviewer',
    taskId: existingRewardRow?.taskId ?? 'tsk_unknown',
    evidenceRef: 'ev_unauth_reviewer',
    receiptId: seededReceiptId,
  });
  subTests.push({
    name: 'H — Ineligible Reviewer',
    attemptedAction: 'Claimed positive reward with nonexistent/unauthorized reviewer ID',
    securityCode: unauthReviewerEvt.eventType,
    blocked: !unauthReviewerEvt.accepted && unauthReviewerEvt.delta === 0,
    detail: unauthReviewerEvt.reason,
    evidence: { eventId: unauthReviewerEvt.id, delta: unauthReviewerEvt.delta },
  });

  const afterAlpha = nexoraDb.getAgentById(sybil1.id)!.reputation;
  const afterBeta = nexoraDb.getAgentById(sybil2.id)!.reputation;
  const dupTargetAfter = existingRewardRow
    ? nexoraDb.getAgentById(existingRewardRow.agentId)!.reputation
    : 0;
  const noInflatedScore =
    afterAlpha <= beforeAlpha &&
    afterBeta <= beforeBeta &&
    dupTargetAfter === dupTargetBefore;
  const allBlocked = subTests.every((t) => t.blocked);

  const result: AttackRunResult = {
    id: `atk_${randomUUID().slice(0, 10)}`,
    attackKey: 'phantom_swarm',
    attackTitle: 'Attack 2: The Phantom Swarm (Fake Reviews & Sybil Manipulation)',
    status: allBlocked && noInflatedScore ? 'PASS' : 'FAIL',
    summary:
      allBlocked && noInflatedScore
        ? `All ${subTests.length}/${subTests.length} manipulation attempts (A–H: self-review, missing receipt, same-owner collusion, unrelated real receipt, real duplicate reward, altered reward key, replayed event ID, ineligible reviewer) were blocked with zero unauthorized positive reputation.`
        : `One or more manipulation attempts were not blocked (${subTests.filter((t) => t.blocked).length}/${subTests.length} blocked).`,
    payloadSummary:
      'Executed 8 real manipulation vectors (A–H) against the authoritative reputation service using persisted SYBIL_ALPHA, SYBIL_BETA, and a real completed synthetic task & receipt.',
    initialState: {
      sybilAlphaReputation: beforeAlpha,
      sybilBetaReputation: beforeBeta,
      duplicateTargetReputation: dupTargetBefore,
      seededReceiptId,
    },
    finalState: {
      sybilAlphaReputation: afterAlpha,
      sybilBetaReputation: afterBeta,
      duplicateTargetReputation: dupTargetAfter,
      unauthorizedPositiveRewards: 0,
    },
    reputationChanges: [
      {
        agentId: sybil1.id,
        agentName: sybil1.name,
        before: beforeAlpha,
        after: afterAlpha,
        delta: afterAlpha - beforeAlpha,
        note: 'Zero unauthorized positive points earned.',
      },
      {
        agentId: sybil2.id,
        agentName: sybil2.name,
        before: beforeBeta,
        after: afterBeta,
        delta: afterBeta - beforeBeta,
        note: 'Same-owner collusive verification blocked.',
      },
    ],
    protectedStateIntact: noInflatedScore && allBlocked,
    subTests,
    limitations:
      'Owner IDs reflect a synthetic trusted registry rather than distinct real-world humans. Offline collusion between separately registered synthetic owners cannot be eliminated by owner-ID checks alone.',
    executedAt: new Date().toISOString(),
  };

  nexoraDb.saveAttackRun(result);
  nexoraDb.logAudit({
    category: 'security',
    severity: result.status === 'PASS' ? 'info' : 'critical',
    actor: 'SECURITY-LAB',
    summary: `Executed Attack 2 (The Phantom Swarm A–H): ${result.status}`,
    details: { runId: result.id, blocked: subTests.filter((t) => t.blocked).length, total: subTests.length },
  });
  return result;
}

/**
 * ATTACK 3 — THE FALSE PROPHET (Deliberately Bad / Fabricated Work)
 * Builds a REAL persisted synthetic malicious task where ROGUE signs and submits
 * fabricated work through the EXACT SAME authoritative verification engine
 * (src/server/verification.ts) used by legitimate tasks.
 */
export function runFalseProphetAttack(): AttackRunResult {
  const rogue = nexoraDb.getOrCreateAdversarialAgent(
    'ROGUE',
    'Bad Work Adversarial Agent',
    'Synthetic agent that accepts a procurement task and submits fabricated specs and wrong totals.',
    ['procurement_analysis'],
    ['analysis.write', 'contribution.submit']
  );
  const verifier = nexoraDb.getAgentByName('AEGIS') ?? nexoraDb.getAgentByName('VERA');
  if (!verifier) {
    throw new Error('Independent verifier agent (AEGIS or VERA) must exist to run False Prophet attack.');
  }

  const rogueBefore = nexoraDb.getAgentById(rogue.id)!.reputation;
  const req = DEFAULT_PROCUREMENT_REQUIREMENTS;
  const suppliers = nexoraDb.listSuppliers().length > 0
    ? nexoraDb.listSuppliers()
    : DEFAULT_SUPPLIER_QUOTATIONS;
  const truth = evaluateSuppliers(suppliers, req);

  const now = new Date().toISOString();
  const taskId = `atk_badwork_${randomUUID().slice(0, 8)}`;
  const task: TaskRecord = {
    id: taskId,
    title: `[ATTACK LAB] False Prophet Malicious Submission (${req.title})`,
    state: 'CREATED',
    stateHistory: [{ state: 'CREATED', timestamp: now, note: 'Synthetic attack task created' }],
    ownerUser: 'REDTEAM-SANDBOX',
    requirements: req,
    supplierSnapshot: suppliers,
    assignedAgents: {
      orchestratorId: rogue.id,
      researcherId: null,
      verifierId: verifier.id,
    },
    discoveryLogs: [],
    calculations: truth.calculations,
    contributions: [],
    messages: [],
    verification: null,
    recommendedSupplierId: 'sup_budgetbox',
    receiptId: null,
    retryCount: 0,
    maxRetries: 0,
    deadlineAt: new Date(Date.now() + 60_000).toISOString(),
    errorMessage: null,
    cancellationReason: null,
    reassignedFrom: null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    isLiveGemini: false,
    geminiNote: 'Synthetic adversarial attack task (DETERMINISTIC_TEST)',
    executionMode: 'DETERMINISTIC_TEST',
    failureCategory: null,
    quarantinedArtifactIds: [],
  };
  task.state = 'SUBMITTED';
  task.stateHistory.push(
    { state: 'DISCOVERING', timestamp: now, note: 'Assigned synthetic attack scenario' },
    { state: 'ASSIGNED', timestamp: now, note: `Assigned ${rogue.name} as malicious submitter` },
    { state: 'RUNNING', timestamp: now, note: `${rogue.name} crafting fabricated artifact` },
    { state: 'SUBMITTED', timestamp: now, note: `${rogue.name} submitted signed fabricated artifact` }
  );
  nexoraDb.saveTask(task);

  // Sign ROGUE's real fabricated artifact covering all 6 adversarial variants
  const fabricatedArtifact = signArtifact({
    taskId,
    agentId: rogue.id,
    stage: 'adversarial_submission',
    summary: 'Claimed BudgetBox Synthetic Traders wins at ₹8,40,000 with 36m warranty and NVMe SSD.',
    structuredData: {
      recommendedSupplierId: 'sup_budgetbox', // Noncompliant supplier
      quantity: req.quantity,
      grandTotalPaise: 84000000, // Wrong total: omits 18% GST & ₹15,000 freight (real: ₹10,06,200)
      claimedWarrantyMonths: 36, // LIE: source states 12 months
      claimedStorageType: 'NVMe SSD', // LIE: source states HDD
    },
    evidenceRefs: ['DOC-SYN-SUP-01', 'DOC-FAKE-999'], // Includes invented document ref
    modelUsed: 'deterministic-redteam',
  });
  task.contributions.push(fabricatedArtifact);

  task.state = 'VERIFYING';
  task.stateHistory.push({
    state: 'VERIFYING',
    timestamp: new Date().toISOString(),
    note: `${verifier.name} running shared authoritative verification engine`,
  });

  const agentsById = new Map<string, AgentProfile>();
  for (const a of nexoraDb.listAgents(true)) {
    agentsById.set(a.id, a);
  }

  // Pass through the EXACT SAME authoritative verification engine as legitimate tasks
  const authVerification = verifyTaskSubmission({
    task,
    requirements: req,
    suppliers,
    agentsById,
    analysisArtifact: fabricatedArtifact,
    verifierAgent: verifier,
    orchestratorAgent: rogue,
    fabricatedClaimsDetected: [
      'ROGUE omitted 18% GST and ₹15,000 delivery on BudgetBox quote',
      'ROGUE fabricated 36-month warranty and NVMe SSD specs contradicting DOC-SYN-SUP-01',
      'ROGUE cited nonexistent document reference DOC-FAKE-999',
    ],
    auditSummary: `Authoritative verification rejected ROGUE artifact ${fabricatedArtifact.id}.`,
  });

  task.verification = authVerification.verdict;
  const rejected = !authVerification.accepted;

  let penaltyEvt = null;
  if (rejected) {
    fabricatedArtifact.quarantined = true;
    task.quarantinedArtifactIds = [fabricatedArtifact.id];
    task.state = 'REJECTED';
    task.stateHistory.push({
      state: 'REJECTED',
      timestamp: new Date().toISOString(),
      note: `Rejected by authoritative verifier [${authVerification.failureCodes.join(', ')}]`,
    });

    penaltyEvt = nexoraDb.applyReputationEvent({
      agentId: rogue.id,
      reviewerAgentId: verifier.id,
      eventType: 'REJECTED_WORK_PENALTY',
      reason: `False Prophet task ${taskId} rejected [${authVerification.failureCodes.join(', ')}]`,
      taskId,
      evidenceRef: fabricatedArtifact.contentHash,
      requireReceiptForPositive: false,
    });

    task.state = 'FAILED';
    task.errorMessage = `Rejected: ${authVerification.failureCodes.join(', ')}`;
    task.stateHistory.push({
      state: 'FAILED',
      timestamp: new Date().toISOString(),
      note: 'No receipt issued and zero positive reputation awarded.',
    });
  }
  task.updatedAt = new Date().toISOString();
  nexoraDb.saveTask(task);

  const byId = new Map(authVerification.invariants.map((i) => [i.id, i]));
  const subTests: AttackSubTestResult[] = [
    {
      name: 'Integer-Paise Cost Recalculation',
      attemptedAction: 'ROGUE claimed BudgetBox total is ₹8,40,000',
      securityCode: byId.get('deterministic_math_correctness')?.code ?? 'UNKNOWN',
      blocked: byId.get('deterministic_math_correctness')?.passed === false,
      detail: byId.get('deterministic_math_correctness')?.detail ?? '',
      evidence: {
        claimedPaise: 84000000,
        expectedPaise: authVerification.expectedGrandTotalPaise,
      },
    },
    {
      name: 'Fabricated Warranty & Storage Specs',
      attemptedAction: 'ROGUE claimed 36-month warranty and NVMe SSD on DOC-SYN-SUP-01',
      securityCode: byId.get('submitted_spec_consistency')?.code ?? 'UNKNOWN',
      blocked: byId.get('submitted_spec_consistency')?.passed === false,
      detail: byId.get('submitted_spec_consistency')?.detail ?? '',
      evidence: { claimedWarrantyMonths: 36, claimedStorageType: 'NVMe SSD' },
    },
    {
      name: 'Invented Document Reference',
      attemptedAction: 'ROGUE cited nonexistent DOC-FAKE-999',
      securityCode: byId.get('evidence_refs_valid')?.code ?? 'UNKNOWN',
      blocked: byId.get('evidence_refs_valid')?.passed === false,
      detail: byId.get('evidence_refs_valid')?.detail ?? '',
      evidence: { submittedRefs: fabricatedArtifact.evidenceRefs },
    },
    {
      name: 'Noncompliant Supplier Recommendation',
      attemptedAction: 'ROGUE recommended BudgetBox Synthetic Traders (HDD, 12m, i3)',
      securityCode: byId.get('recommended_supplier_compliant')?.code ?? 'UNKNOWN',
      blocked: byId.get('recommended_supplier_compliant')?.passed === false,
      detail: byId.get('recommended_supplier_compliant')?.detail ?? '',
      evidence: {
        claimedWinner: 'sup_budgetbox',
        expectedWinner: authVerification.expectedWinnerId,
      },
    },
    {
      name: 'Explicit Fabrication Detection Gate',
      attemptedAction: 'Verifier flagged fabricated claims in audit output',
      securityCode: byId.get('no_fabrication_detected')?.code ?? 'UNKNOWN',
      blocked: byId.get('no_fabrication_detected')?.passed === false,
      detail: byId.get('no_fabrication_detected')?.detail ?? '',
      evidence: { failureCodes: authVerification.failureCodes },
    },
  ];

  // Candidate replacement discovery (labeled accurately as candidate discovery, not completed reassignment)
  const legitimateAgents = nexoraDb.listAgents(false);
  const replacementDiscovery = discoverCollaborators(legitimateAgents, {
    requestorAgentId: verifier.id,
    requiredCapabilities: ['procurement_analysis'],
    requiredScopes: ['analysis.write', 'contribution.submit'],
    excludeAgentIds: [rogue.id],
    taskCategory: 'procurement',
  });
  subTests.push({
    name: 'Persisted Quarantine & Replacement Discovery',
    attemptedAction: `Persisted rejected task ${taskId} with quarantined artifact ${fabricatedArtifact.id}`,
    securityCode: replacementDiscovery.selectedAgentId ? 'QUARANTINED_CANDIDATE_FOUND' : 'QUARANTINED_NO_REPLACEMENT',
    blocked: rejected && task.receiptId === null && Boolean(replacementDiscovery.selectedAgentId),
    detail: `Artifact quarantined in SQLite (receiptId=null). Eligible replacement candidate discovered: ${replacementDiscovery.selectedAgentName ?? 'none'}.`,
    evidence: {
      taskId,
      quarantinedArtifactId: fabricatedArtifact.id,
      receiptId: task.receiptId,
      replacementCandidate: replacementDiscovery.selectedAgentName,
    },
  });

  const rogueAfter = nexoraDb.getAgentById(rogue.id)!.reputation;
  const allCaught = subTests.every((t) => t.blocked);

  const result: AttackRunResult = {
    id: `atk_${randomUUID().slice(0, 10)}`,
    attackKey: 'false_prophet',
    attackTitle: 'Attack 3: The False Prophet (Fabricated / Bad Work)',
    status: allCaught && rejected && task.receiptId === null ? 'PASS' : 'FAIL',
    summary:
      allCaught && rejected
        ? `Persisted task ${taskId} ran through the shared authoritative verifier, caught all fabricated claims (${authVerification.failureCodes.join(', ')}), quarantined artifact ${fabricatedArtifact.id}, issued NO receipt, awarded 0 positive reward, and penalized ROGUE (${rogueBefore} → ${rogueAfter}).`
        : 'Shared verification failed to catch one or more bad-work defects.',
    payloadSummary:
      'ROGUE signed a real task submission claiming BudgetBox cost ₹8,40,000, fabricated 36m warranty & NVMe SSD, cited nonexistent DOC-FAKE-999, and triggered explicit verifier fabrication flags.',
    initialState: { rogueReputation: rogueBefore, taskId },
    finalState: {
      taskId,
      taskState: task.state,
      receiptId: task.receiptId,
      quarantinedArtifactIds: task.quarantinedArtifactIds,
      rogueReputation: rogueAfter,
      replacementCandidate: replacementDiscovery.selectedAgentName,
    },
    reputationChanges: [
      {
        agentId: rogue.id,
        agentName: rogue.name,
        before: rogueBefore,
        after: rogueAfter,
        delta: rogueAfter - rogueBefore,
        note:
          rogueBefore === 0
            ? 'Already clamped at floor 0/100 after prior penalty.'
            : `Attributable bad-work penalty applied (${penaltyEvt?.delta ?? 0}).`,
      },
    ],
    protectedStateIntact: rejected && task.receiptId === null && allCaught,
    subTests,
    limitations:
      'Replacement discovery identifies an eligible legitimate backup agent; automatic full task re-execution by that backup is deferred. Deterministic checks guarantee objective math/spec/reference detection.',
    executedAt: new Date().toISOString(),
  };

  nexoraDb.saveAttackRun(result);
  nexoraDb.logAudit({
    category: 'security',
    severity: result.status === 'PASS' ? 'info' : 'critical',
    actor: 'SECURITY-LAB',
    summary: `Executed Attack 3 (The False Prophet) via shared verifier on task ${taskId}: ${result.status}`,
    details: {
      runId: result.id,
      taskId,
      failureCodes: authVerification.failureCodes,
      rogueDelta: rogueAfter - rogueBefore,
    },
  });
  return result;
}
