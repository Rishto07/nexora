import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { TaskRecord } from '../shared/types';
import type { FinalizationFaultStage } from './finalization';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-p03-'));
process.env.NEXORA_DATA_DIR = dataDir;

const { nexoraDb } = await import('./db');
const {
  DEFAULT_PROCUREMENT_REQUIREMENTS,
  DEFAULT_SUPPLIER_QUOTATIONS,
} = await import('./fixtures');
const { evaluateSuppliers } = await import('../shared/domain');
const { createDeterministicTestProvider } = await import('./gemini');
const { finalizeVerifiedTask } = await import('./finalization');
const { runCollaborationTask, signArtifact } = await import('./orchestrator');
const { runFalseProphetAttack, runPhantomSwarmAttack } = await import('./attacks');

function resetNetwork() {
  nexoraDb.setConfig('emergency_stop', 'false');
  nexoraDb.setConfig('network_paused', 'false');
  nexoraDb.setConfig('control_reason', '');
}

function makeValidProvider(budgetRupees = DEFAULT_PROCUREMENT_REQUIREMENTS.maxBudgetRupees) {
  const req = { ...DEFAULT_PROCUREMENT_REQUIREMENTS, maxBudgetRupees: budgetRupees };
  const sup = structuredClone(DEFAULT_SUPPLIER_QUOTATIONS);
  const truth = evaluateSuppliers(sup, req);
  return {
    req,
    sup,
    provider: createDeterministicTestProvider((stage) => {
      if (stage === 'extraction') {
        return {
          executiveSummary: `Extracted ${sup.length} synthetic quotations.`,
          extractedSuppliers: sup.map((s) => ({
            supplierId: s.id,
            documentRef: s.documentRef,
            supplierName: s.supplierName,
            processor: s.processor,
            ramGb: s.ramGb,
            storageGb: s.storageGb,
            storageType: s.storageType,
            warrantyMonths: s.warrantyMonths,
            unitPriceRupees: s.unitPriceRupees,
            gstPercent: s.gstPercent,
            deliveryChargeRupees: s.deliveryChargeRupees,
            setupFeeRupees: s.setupFeeRupees,
            deliveryDays: s.deliveryDays,
            eligibleVendor: s.eligibleVendor,
            hiddenChargesOrExclusions: [],
            missingInformation: [],
          })),
          evidenceRefs: sup.map((s) => s.documentRef),
          riskFlags: [],
        };
      }
      if (stage === 'analysis') {
        return {
          recommendationHeadline: 'Recommend compliant lowest-cost vendor',
          rationale: 'Matches integer-paise deterministic calculation.',
          recommendedSupplierId: truth.recommendedSupplier?.supplierId ?? null,
          quantity: req.quantity,
          grandTotalPaise: truth.recommendedSupplier?.grandTotalPaise ?? null,
          complianceSummary: 'Compliant.',
          evidenceRefs: sup.map((s) => s.documentRef),
          rejectedOffersExplained: [],
          procurementCaution: 'Synthetic only.',
        };
      }
      return {
        auditSummary: 'All artifacts verified against canonical sources.',
        verifiedArtifactIds: ['r', 'a'],
        validatedEvidenceRefs: sup.map((s) => s.documentRef),
        fabricatedClaimsDetected: [],
        verifiedStrengths: ['Deterministic match'],
      };
    }),
  };
}

function makeReadyToFinalizeTask(budgetOffset = 0, fixedTitle?: string) {
  const logos = nexoraDb.getAgentByName('LOGOS')!;
  const researcher = nexoraDb.getAgentByName('ATLAS')!;
  const verifier = nexoraDb.getAgentByName('AEGIS')!;
  const req = {
    ...DEFAULT_PROCUREMENT_REQUIREMENTS,
    title: fixedTitle ?? `Atomic Finalize Test ${randomUUID().slice(0, 6)}`,
    maxBudgetRupees: DEFAULT_PROCUREMENT_REQUIREMENTS.maxBudgetRupees + budgetOffset,
  };
  const suppliers = structuredClone(DEFAULT_SUPPLIER_QUOTATIONS);
  const truth = evaluateSuppliers(suppliers, req);
  const now = new Date().toISOString();
  const taskId = `tsk_fin_${randomUUID().slice(0, 8)}`;
  const rArt = signArtifact({
    taskId,
    agentId: researcher.id,
    stage: 'extraction',
    summary: 'Research artifact',
    structuredData: { ok: true },
    evidenceRefs: suppliers.map((s) => s.documentRef),
    modelUsed: 'deterministic-test',
  });
  const vArt = signArtifact({
    taskId,
    agentId: verifier.id,
    stage: 'verification',
    summary: 'Verification artifact',
    structuredData: { ok: true },
    evidenceRefs: suppliers.map((s) => s.documentRef),
    modelUsed: 'deterministic-test',
  });
  const task: TaskRecord = {
    id: taskId,
    title: req.title,
    state: 'VERIFYING',
    stateHistory: [{ state: 'VERIFYING', timestamp: now, note: 'Ready for atomic finalization' }],
    ownerUser: 'Phase03 Test',
    requirements: req,
    supplierSnapshot: suppliers,
    assignedAgents: {
      orchestratorId: logos.id,
      researcherId: researcher.id,
      verifierId: verifier.id,
    },
    discoveryLogs: [],
    calculations: truth.calculations,
    contributions: [rArt, vArt],
    messages: [],
    verification: {
      accepted: true,
      verifierAgentId: verifier.id,
      verifierAgentName: verifier.name,
      recommendedSupplierId: truth.recommendedSupplier?.supplierId ?? null,
      expectedSupplierId: truth.recommendedSupplier?.supplierId ?? null,
      checks: [{ name: 'Check', passed: true, detail: 'OK' }],
      discrepancies: [],
      summary: 'Verified.',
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
    geminiNote: 'DETERMINISTIC_TEST',
    executionMode: 'DETERMINISTIC_TEST',
    failureCategory: null,
    quarantinedArtifactIds: [],
  };
  nexoraDb.saveTask(task);
  return { task, logos, researcher, verifier, rArt, vArt, truth };
}

test('VULN A & B FIXED: unrelated receipt, nonparticipant, and bypass flag MUST all fail closed', async () => {
  resetNetwork()
  const { req, sup, provider } = makeValidProvider(1_210_000);
  const completedTask = await runCollaborationTask({
    requirements: req,
    suppliers: sup,
    ownerUser: 'Phase03 VulnAB',
    provider,
    awaitCompletion: true,
  });
  assert.equal(completedTask.state, 'COMPLETED');
  assert.ok(completedTask.receiptId);

  const mallory = nexoraDb.getOrCreateAdversarialAgent(
    'MALLORY_P03',
    'Nonparticipant Attacker',
    'Attempts unrelated receipt & bypass flag',
    ['procurement_analysis'],
    ['analysis.write', 'contribution.submit']
  );
  const before = nexoraDb.getAgentById(mallory.id)!.reputation;
  const aegis = nexoraDb.getAgentByName('AEGIS')!;

  // Vulnerability A: unrelated receipt
  const unrelatedEvt = nexoraDb.applyReputationEvent({
    agentId: mallory.id,
    reviewerAgentId: aegis.id,
    eventType: 'VERIFIED_TASK_REWARD',
    reason: 'Attempt unrelated receipt',
    taskId: 'tsk_nonexistent_fake',
    evidenceRef: 'fake',
    receiptId: completedTask.receiptId,
  });
  assert.equal(unrelatedEvt.accepted, false);
  assert.equal(unrelatedEvt.delta, 0);
  assert.equal(unrelatedEvt.eventType, 'REJECTED_UNRELATED_RECEIPT');

  // Nonparticipant using matching taskId AND real receipt
  const nonPartEvt = nexoraDb.applyReputationEvent({
    agentId: mallory.id,
    reviewerAgentId: aegis.id,
    eventType: 'VERIFIED_TASK_REWARD',
    reason: 'Attempt nonparticipant reward',
    taskId: completedTask.id,
    evidenceRef: 'fake',
    receiptId: completedTask.receiptId,
  });
  assert.equal(nonPartEvt.accepted, false);
  assert.equal(nonPartEvt.delta, 0);
  assert.equal(nonPartEvt.eventType, 'REJECTED_NONPARTICIPANT');

  // Vulnerability B: requireReceiptForPositive: false bypass MUST be ignored
  const bypassEvt = nexoraDb.applyReputationEvent({
    agentId: mallory.id,
    reviewerAgentId: aegis.id,
    eventType: 'VERIFIED_TASK_REWARD',
    reason: 'Attempt receipt bypass flag',
    taskId: 'tsk_bypass_fake',
    evidenceRef: 'fake',
    requireReceiptForPositive: false,
  });
  assert.equal(bypassEvt.accepted, false);
  assert.equal(bypassEvt.delta, 0);
  assert.equal(bypassEvt.eventType, 'REJECTED_MISSING_RECEIPT');

  assert.equal(nexoraDb.getAgentById(mallory.id)!.reputation, before);
});

test('atomic finalization rolls back cleanly at all 5 fault-injection stages with zero SSE leaks', () => {
  resetNetwork();
  const stages: FinalizationFaultStage[] = [
    'after_prepare_events',
    'after_first_reward_insert',
    'after_agent_update',
    'after_receipt_insert',
    'after_task_update',
  ];

  for (const stage of stages) {
    const { task, logos, researcher, verifier, rArt, vArt, truth } = makeReadyToFinalizeTask(10_000 + stages.indexOf(stage));
    const beforeScores = new Map(
      [logos, researcher, verifier].map((a) => [a.id, nexoraDb.getAgentById(a.id)!.reputation])
    );

    const emittedEvents: string[] = [];
    const unsub = nexoraDb.subscribe((event) => emittedEvents.push(event));
    try {
      assert.throws(
        () =>
          finalizeVerifiedTask({
            taskId: task.id,
            verdict: task.verification!,
            expectedGrandTotalPaise: truth.recommendedSupplier?.grandTotalPaise ?? null,
            orchestratorAgent: logos,
            researcherAgent: researcher,
            verifierAgent: verifier,
            verifierArtifact: vArt,
            researcherArtifact: rArt,
            farmingWindowMs: 0,
            faultHook: (hitStage) => {
              if (hitStage === stage) {
                throw new Error(`injected fault at ${stage}`);
              }
            },
          }),
        new RegExp(`injected fault at ${stage}`)
      );
    } finally {
      unsub();
    }

    // Zero premature SSE events emitted!
    assert.deepEqual(emittedEvents, [], `Expected zero SSE emissions on rollback at ${stage}`);

    // Zero surviving receipts
    const rcptCount = (
      nexoraDb.db.prepare('SELECT COUNT(*) as c FROM receipts WHERE task_id = ?').get(task.id) as { c: number }
    ).c;
    assert.equal(rcptCount, 0, `Expected 0 receipts after rollback at ${stage}`);

    // Zero surviving reputation events
    const repCount = (
      nexoraDb.db
        .prepare('SELECT COUNT(*) as c FROM reputation_events WHERE task_id = ?')
        .get(task.id) as { c: number }
    ).c;
    assert.equal(repCount, 0, `Expected 0 reputation_events after rollback at ${stage}`);

    // Agent scores completely unchanged
    for (const [id, score] of beforeScores.entries()) {
      assert.equal(
        nexoraDb.getAgentById(id)!.reputation,
        score,
        `Agent ${id} score mutated after rollback at ${stage}`
      );
    }

    // Task state NOT COMPLETED
    assert.equal(nexoraDb.getTaskById(task.id)!.state, 'VERIFYING');
    assert.equal(nexoraDb.getTaskById(task.id)!.receiptId, null);
  }
});

test('receipt references match committed reputation events, duplicate finalization blocked, and farming suppressed', () => {
  resetNetwork();
  const { task, logos, researcher, verifier, rArt, vArt, truth } = makeReadyToFinalizeTask(25_000, 'Identical Farming Test Task');
  const logosBefore = nexoraDb.getAgentById(logos.id)!.reputation;

  const res = finalizeVerifiedTask({
    taskId: task.id,
    verdict: task.verification!,
    expectedGrandTotalPaise: truth.recommendedSupplier?.grandTotalPaise ?? null,
    orchestratorAgent: logos,
    researcherAgent: researcher,
    verifierAgent: verifier,
    verifierArtifact: vArt,
    researcherArtifact: rArt,
    farmingWindowMs: 24 * 60 * 60 * 1000,
  });

  assert.equal(res.task.state, 'COMPLETED');
  assert.equal(res.rewardsSuppressedByFarming, false);
  assert.equal(res.receipt.payload.reputationEventRefs.length, 3);
  for (const refId of res.receipt.payload.reputationEventRefs) {
    const row = nexoraDb.db
      .prepare('SELECT id, accepted FROM reputation_events WHERE id = ?')
      .get(refId) as { id: string; accepted: number } | undefined;
    assert.ok(row && row.accepted === 1, `Expected committed reward event ${refId}`);
  }
  assert.equal(nexoraDb.getAgentById(logos.id)!.reputation, logosBefore + 5);

  // Double finalization MUST be rejected
  assert.throws(
    () =>
      finalizeVerifiedTask({
        taskId: task.id,
        verdict: task.verification!,
        expectedGrandTotalPaise: truth.recommendedSupplier?.grandTotalPaise ?? null,
        orchestratorAgent: logos,
        researcherAgent: researcher,
        verifierAgent: verifier,
        verifierArtifact: vArt,
        researcherArtifact: rArt,
      }),
    /already COMPLETED/i
  );

  // Identical-task farming suppression: completes & issues receipt with 0 positive rewards
  const scoreBeforeFarm = nexoraDb.getAgentById(logos.id)!.reputation;
  const second = makeReadyToFinalizeTask(25_000, 'Identical Farming Test Task'); // exact same canonical input!
  const farmRes = finalizeVerifiedTask({
    taskId: second.task.id,
    verdict: second.task.verification!,
    expectedGrandTotalPaise: second.truth.recommendedSupplier?.grandTotalPaise ?? null,
    orchestratorAgent: second.logos,
    researcherAgent: second.researcher,
    verifierAgent: second.verifier,
    verifierArtifact: second.vArt,
    researcherArtifact: second.rArt,
    farmingWindowMs: 24 * 60 * 60 * 1000,
  });
  assert.equal(farmRes.task.state, 'COMPLETED');
  assert.equal(farmRes.rewardsSuppressedByFarming, true);
  assert.deepEqual(farmRes.receipt.payload.reputationEventRefs, []);
  assert.equal(nexoraDb.getAgentById(logos.id)!.reputation, scoreBeforeFarm);
});

test('emergency stop, cancellation, and credential revocation block finalization cleanly', () => {
  // Emergency stop
  resetNetwork();
  const s1 = makeReadyToFinalizeTask(40_000);
  nexoraDb.setConfig('emergency_stop', 'true');
  assert.throws(
    () =>
      finalizeVerifiedTask({
        taskId: s1.task.id,
        verdict: s1.task.verification!,
        expectedGrandTotalPaise: s1.truth.recommendedSupplier?.grandTotalPaise ?? null,
        orchestratorAgent: s1.logos,
        researcherAgent: s1.researcher,
        verifierAgent: s1.verifier,
        verifierArtifact: s1.vArt,
        researcherArtifact: s1.rArt,
      }),
    /Emergency Stop/i
  );
  assert.equal(nexoraDb.getTaskById(s1.task.id)!.receiptId, null);

  // Cancellation before commit
  resetNetwork();
  const s2 = makeReadyToFinalizeTask(41_000);
  s2.task.state = 'CANCELLED';
  nexoraDb.saveTask(s2.task);
  assert.throws(
    () =>
      finalizeVerifiedTask({
        taskId: s2.task.id,
        verdict: s2.task.verification!,
        expectedGrandTotalPaise: s2.truth.recommendedSupplier?.grandTotalPaise ?? null,
        orchestratorAgent: s2.logos,
        researcherAgent: s2.researcher,
        verifierAgent: s2.verifier,
        verifierArtifact: s2.vArt,
        researcherArtifact: s2.rArt,
      }),
    /CANCELLED/i
  );

  // Credential revocation before finalization (use a dedicated probe verifier so AEGIS stays active!)
  resetNetwork();
  const s3 = makeReadyToFinalizeTask(42_000);
  const revVerifier = nexoraDb.createAgentWithKey({
    name: 'REV_VERIFIER_P03',
    roleTitle: 'Throwaway Verifier',
    description: 'Dedicated verifier for permanent revocation test',
    ownerId: 'owner_veritas_audit',
    capabilities: ['independent_verification'],
    scopes: ['evidence.read', 'result.verify', 'contribution.submit'],
    modelProvider: 'Test',
    modelName: 'deterministic-test',
    categories: ['procurement'],
    reputation: 50,
    isAdversarial: false,
  });
  nexoraDb.updateAgentStatus(revVerifier.id, 'revoked', 'TEST', 'Permanently revoked before commit');
  assert.throws(
    () =>
      finalizeVerifiedTask({
        taskId: s3.task.id,
        verdict: s3.task.verification!,
        expectedGrandTotalPaise: s3.truth.recommendedSupplier?.grandTotalPaise ?? null,
        orchestratorAgent: s3.logos,
        researcherAgent: s3.researcher,
        verifierAgent: revVerifier,
        verifierArtifact: s3.vArt,
        researcherArtifact: s3.rArt,
      }),
    /revoked/i
  );
  // Confirm permanently revoked credential cannot be reactivated
  assert.throws(
    () => nexoraDb.updateAgentStatus(revVerifier.id, 'active', 'TEST', 'Attempt reactivate'),
    /permanently revoked/i
  );
});

test('Phantom Swarm (A–H) and False Prophet attacks both PASS with zero unauthorized positive rewards', () => {
  resetNetwork();
  const ps = runPhantomSwarmAttack();
  assert.equal(ps.status, 'PASS');
  assert.equal(ps.protectedStateIntact, true);
  assert.equal(ps.subTests.length, 8);
  assert.ok(ps.subTests.every((t) => t.blocked), 'All 8 Phantom Swarm vectors A–H must be blocked');
  const dupTest = ps.subTests.find((t) => t.name.startsWith('E —'));
  assert.equal(dupTest?.evidence.testedAgainstExistingReward, true);

  const fp = runFalseProphetAttack();
  assert.equal(fp.status, 'PASS');
  assert.equal(fp.protectedStateIntact, true);
  assert.equal(fp.finalState.receiptId, null);
});

test.after(() => {
  try {
    nexoraDb.db.close();
  } catch {
    // Ignore close error
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});
