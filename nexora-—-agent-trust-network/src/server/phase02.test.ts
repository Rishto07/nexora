import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ProcurementRequirements,
  SupplierQuotation,
} from '../shared/types';

// Isolated temp SQLite DB before importing db/orchestrator/attacks
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-p02-'));
process.env.NEXORA_DATA_DIR = dataDir;

const { nexoraDb } = await import('./db');
const {
  DEFAULT_PROCUREMENT_REQUIREMENTS,
  DEFAULT_SUPPLIER_QUOTATIONS,
} = await import('./fixtures');
const {
  detectSupplierSourceContradictions,
  discoverCollaborators,
  evaluateProcessorPolicy,
  evaluateSuppliers,
} = await import('../shared/domain');
const {
  createDeterministicTestProvider,
  createLiveGeminiProvider,
  ModelProviderError,
  parseAndValidateModelJson,
  researchOutputSchema,
} = await import('./gemini');
const {
  cancelActiveTaskExecution,
  runCollaborationTask,
} = await import('./orchestrator');
const { runFalseProphetAttack } = await import('./attacks');

function buildValidResearchOutput(suppliers: SupplierQuotation[]) {
  return {
    executiveSummary: `Extracted structured specifications from ${suppliers.length} synthetic quotations.`,
    extractedSuppliers: suppliers.map((s) => ({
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
      hiddenChargesOrExclusions: s.advertisedPriceExcludesCharges
        ? ['Excludes statutory taxes or fees in headline price']
        : [],
      missingInformation: [],
    })),
    evidenceRefs: suppliers.map((s) => s.documentRef),
    riskFlags: ['Synthetic procurement test data only'],
  };
}

function buildValidAnalysisOutput(
  suppliers: SupplierQuotation[],
  req: ProcurementRequirements
) {
  const truth = evaluateSuppliers(suppliers, req);
  const winner = truth.recommendedSupplier;
  return {
    recommendationHeadline: winner
      ? `Recommend ${winner.supplierName} (${winner.documentRef})`
      : 'No qualifying compliant supplier within constraints',
    rationale: winner
      ? `Lowest all-inclusive compliant offer matching budget and technical policy.`
      : 'All candidate offers failed budget or mandatory technical requirements.',
    recommendedSupplierId: winner?.supplierId ?? null,
    quantity: req.quantity,
    grandTotalPaise: winner?.grandTotalPaise ?? null,
    complianceSummary: winner ? 'All mandatory constraints passed.' : 'No offer compliant.',
    evidenceRefs: suppliers.map((s) => s.documentRef),
    rejectedOffersExplained: truth.calculations
      .filter((c) => !c.compliant)
      .map((c) => ({
        supplierName: c.supplierName,
        reason: c.complianceIssues.join('; '),
      })),
    procurementCaution: 'Synthetic fixture evaluation — no real purchase.',
  };
}

function makeValidProvider(
  suppliers: SupplierQuotation[],
  req: ProcurementRequirements,
  overrides?: {
    research?: (base: ReturnType<typeof buildValidResearchOutput>) => unknown;
    analysis?: (base: ReturnType<typeof buildValidAnalysisOutput>) => unknown;
    verification?: () => unknown;
  }
) {
  return createDeterministicTestProvider((stage) => {
    if (stage === 'extraction') {
      const base = buildValidResearchOutput(suppliers);
      return overrides?.research ? overrides.research(base) : base;
    }
    if (stage === 'analysis') {
      const base = buildValidAnalysisOutput(suppliers, req);
      return overrides?.analysis ? overrides.analysis(base) : base;
    }
    return overrides?.verification
      ? overrides.verification()
      : {
          auditSummary: 'All submitted artifacts match canonical sources and calculations.',
          verifiedArtifactIds: ['research', 'analysis'],
          validatedEvidenceRefs: suppliers.map((s) => s.documentRef),
          fabricatedClaimsDetected: [],
          verifiedStrengths: ['Deterministic integer-paise match', 'Exact document refs'],
        };
  });
}

function resetNetworkState() {
  nexoraDb.setConfig('emergency_stop', 'false');
  nexoraDb.setConfig('network_paused', 'false');
  nexoraDb.setConfig('control_reason', '');
}

test('legitimate three-agent collaboration succeeds in DETERMINISTIC_TEST mode (never marked live Gemini)', async () => {
  resetNetworkState();
  const req = structuredClone(DEFAULT_PROCUREMENT_REQUIREMENTS);
  const suppliers = structuredClone(DEFAULT_SUPPLIER_QUOTATIONS);
  const scoresBefore = new Map(
    nexoraDb.listAgents(false).map((a) => [a.id, a.reputation])
  );

  const task = await runCollaborationTask({
    requirements: req,
    suppliers,
    ownerUser: 'Phase02 Test Judge',
    provider: makeValidProvider(suppliers, req),
    awaitCompletion: true,
  });

  assert.equal(task.state, 'COMPLETED');
  assert.equal(task.executionMode, 'DETERMINISTIC_TEST');
  assert.equal(task.isLiveGemini, false);
  assert.equal(task.executionMeta?.successfulCalls, 3);
  assert.ok(task.receiptId);
  assert.equal(task.recommendedSupplierId, 'sup_kirantech');
  assert.equal(task.verification?.accepted, true);
  assert.ok(task.assignedAgents.orchestratorId);
  assert.ok(task.assignedAgents.researcherId);
  assert.ok(task.assignedAgents.verifierId);

  for (const participantId of [
    task.assignedAgents.orchestratorId!,
    task.assignedAgents.researcherId!,
    task.assignedAgents.verifierId!,
  ]) {
    const before = scoresBefore.get(participantId)!;
    const after = nexoraDb.getAgentById(participantId)!.reputation;
    assert.equal(after, before + 5, `Expected participant ${participantId} to receive +5`);
  }

  assert.equal(task.contributions.length, 3);
  assert.deepEqual(
    task.contributions[0].evidenceRefs,
    suppliers.map((s) => s.documentRef)
  );
});

test('REGRESSION: explicit verifier fabrication warning MUST reject task, block receipt & positive rewards', async () => {
  resetNetworkState();
  const req = structuredClone(DEFAULT_PROCUREMENT_REQUIREMENTS);
  const suppliers = structuredClone(DEFAULT_SUPPLIER_QUOTATIONS);
  const atlasBefore = nexoraDb.getAgentByName('ATLAS')!.reputation;
  const logosBefore = nexoraDb.getAgentByName('LOGOS')!.reputation;
  const aegisBefore = nexoraDb.getAgentByName('AEGIS')!.reputation;

  const task = await runCollaborationTask({
    requirements: req,
    suppliers,
    ownerUser: 'Phase02 Audit Regression',
    provider: makeValidProvider(suppliers, req, {
      verification: () => ({
        auditSummary: 'Detected fabricated claims in analysis output.',
        verifiedArtifactIds: ['research', 'analysis'],
        validatedEvidenceRefs: ['DOC-SYN-SUP-03'],
        fabricatedClaimsDetected: ['Claimed nonexistent discount certificate CERT-999'],
        verifiedStrengths: [],
      }),
    }),
    awaitCompletion: true,
  });

  assert.equal(task.state, 'FAILED');
  assert.equal(task.verification?.accepted, false);
  assert.ok(task.verification?.failureCodes?.includes('FABRICATION_DETECTED'));
  assert.equal(task.receiptId, null);
  assert.ok((task.quarantinedArtifactIds ?? []).length > 0);
  // Innocent researcher ATLAS and verifier AEGIS must NOT be rewarded or penalized
  assert.equal(nexoraDb.getAgentByName('ATLAS')!.reputation, atlasBefore);
  assert.equal(nexoraDb.getAgentByName('AEGIS')!.reputation, aegisBefore);
  // Responsible analyst LOGOS must NOT gain positive reputation and receives attributable penalty
  assert.ok(nexoraDb.getAgentByName('LOGOS')!.reputation < logosBefore);
});

test('fabricated source ref, warranty, storage type, wrong total, and noncompliant winner all fail closed', async () => {
  resetNetworkState();
  const req = structuredClone(DEFAULT_PROCUREMENT_REQUIREMENTS);
  const suppliers = structuredClone(DEFAULT_SUPPLIER_QUOTATIONS);

  // Fabricated evidence reference from researcher
  const fakeRefTask = await runCollaborationTask({
    requirements: req,
    suppliers,
    ownerUser: 'Phase02 FakeRef Test',
    provider: makeValidProvider(suppliers, req, {
      research: (base) => ({
        ...base,
        evidenceRefs: ['DOC-SYN-SUP-01', 'DOC-INVENTED-999'],
      }),
    }),
    awaitCompletion: true,
  });
  assert.equal(fakeRefTask.state, 'FAILED');
  assert.equal(fakeRefTask.receiptId, null);
  assert.ok(fakeRefTask.verification?.failureCodes?.includes('FABRICATED_EVIDENCE_REF'));

  // Fabricated warranty from researcher
  const fakeWarrantyTask = await runCollaborationTask({
    requirements: req,
    suppliers,
    ownerUser: 'Phase02 FakeWarranty Test',
    provider: makeValidProvider(suppliers, req, {
      research: (base) => ({
        ...base,
        extractedSuppliers: base.extractedSuppliers.map((s) =>
          s.supplierId === 'sup_budgetbox' ? { ...s, warrantyMonths: 36 } : s
        ),
      }),
    }),
    awaitCompletion: true,
  });
  assert.equal(fakeWarrantyTask.state, 'FAILED');
  assert.equal(fakeWarrantyTask.receiptId, null);
  assert.ok(fakeWarrantyTask.verification?.failureCodes?.includes('EXTRACTION_FACT_MISMATCH'));

  // Incorrect storage spec from researcher
  const fakeStorageTask = await runCollaborationTask({
    requirements: req,
    suppliers,
    ownerUser: 'Phase02 FakeStorage Test',
    provider: makeValidProvider(suppliers, req, {
      research: (base) => ({
        ...base,
        extractedSuppliers: base.extractedSuppliers.map((s) =>
          s.supplierId === 'sup_budgetbox' ? { ...s, storageType: 'NVMe SSD' } : s
        ),
      }),
    }),
    awaitCompletion: true,
  });
  assert.equal(fakeStorageTask.state, 'FAILED');
  assert.ok(fakeStorageTask.verification?.failureCodes?.includes('EXTRACTION_FACT_MISMATCH'));

  // Incorrect grandTotalPaise and noncompliant recommendation from analyst
  const badMathTask = await runCollaborationTask({
    requirements: req,
    suppliers,
    ownerUser: 'Phase02 BadMath Test',
    provider: makeValidProvider(suppliers, req, {
      analysis: (base) => ({
        ...base,
        recommendedSupplierId: 'sup_budgetbox',
        grandTotalPaise: 84000000,
      }),
    }),
    awaitCompletion: true,
  });
  assert.equal(badMathTask.state, 'FAILED');
  assert.equal(badMathTask.receiptId, null);
  assert.ok(badMathTask.verification?.failureCodes?.includes('COST_MISMATCH'));
  assert.ok(badMathTask.verification?.failureCodes?.includes('NONCOMPLIANT_RECOMMENDATION'));
});

test('contradictory supplier source document is detected and rejected', async () => {
  resetNetworkState();
  const req = structuredClone(DEFAULT_PROCUREMENT_REQUIREMENTS);
  const suppliers = structuredClone(DEFAULT_SUPPLIER_QUOTATIONS);
  suppliers[0].rawDocumentText = suppliers[0].rawDocumentText.replace(
    'Warranty: 12 months',
    'Warranty: 48 months'
  );
  const contradictions = detectSupplierSourceContradictions(suppliers[0]);
  assert.ok(contradictions.some((c) => /Warranty mismatch/i.test(c)));

  const task = await runCollaborationTask({
    requirements: req,
    suppliers,
    ownerUser: 'Phase02 Contradiction Test',
    provider: makeValidProvider(suppliers, req),
    awaitCompletion: true,
  });
  assert.equal(task.state, 'FAILED');
  assert.equal(task.receiptId, null);
  assert.ok(task.verification?.failureCodes?.includes('SOURCE_CONTRADICTION'));
});

test('valid no-compliant-supplier abstention succeeds and changed budget alters selection', async () => {
  resetNetworkState();
  const suppliers = structuredClone(DEFAULT_SUPPLIER_QUOTATIONS);
  const tightReq: ProcurementRequirements = {
    ...DEFAULT_PROCUREMENT_REQUIREMENTS,
    maxBudgetRupees: 900000,
  };
  const abstentionTask = await runCollaborationTask({
    requirements: tightReq,
    suppliers,
    ownerUser: 'Phase02 Abstention Test',
    provider: makeValidProvider(suppliers, tightReq),
    awaitCompletion: true,
  });
  assert.equal(abstentionTask.state, 'COMPLETED');
  assert.equal(abstentionTask.recommendedSupplierId, null);
  assert.equal(abstentionTask.verification?.accepted, true);

  // Relaxing budget allows compliant winner again
  const roomyReq: ProcurementRequirements = {
    ...DEFAULT_PROCUREMENT_REQUIREMENTS,
    maxBudgetRupees: 1300000,
  };
  const changed = evaluateSuppliers(suppliers, roomyReq);
  assert.equal(changed.recommendedSupplier?.supplierId, 'sup_kirantech');
});

test('processor policy enforces bounded synthetic fixture tier and treats vague hints as advisory', () => {
  const i3Fail = evaluateProcessorPolicy(
    'Intel Core i3-1215U',
    'Intel Core i5 / AMD Ryzen 5 (or equivalent)'
  );
  assert.equal(i3Fail.enforced, true);
  assert.equal(i3Fail.matched, false);

  const r5Pass = evaluateProcessorPolicy(
    'AMD Ryzen 5 7530U',
    'Intel Core i5 / AMD Ryzen 5 (or equivalent)'
  );
  assert.equal(r5Pass.enforced, true);
  assert.equal(r5Pass.matched, true);

  const advisory = evaluateProcessorPolicy('Any CPU', 'Good for browsing');
  assert.equal(advisory.enforced, false);
  assert.equal(advisory.matched, true);
});

test('malformed JSON, schema-invalid output, missing Gemini key, and timeout are classified without penalizing agents', async () => {
  resetNetworkState();
  assert.throws(
    () => parseAndValidateModelJson('{bad json', researchOutputSchema, 'test'),
    (err: unknown) => err instanceof ModelProviderError && err.category === 'INVALID_JSON'
  );
  assert.throws(
    () =>
      parseAndValidateModelJson(
        JSON.stringify({ executiveSummary: 'ok', extraForbidden: true }),
        researchOutputSchema,
        'test'
      ),
    (err: unknown) => err instanceof ModelProviderError && err.category === 'SCHEMA_INVALID'
  );

  // Missing API key fails honestly with isLiveGemini=false and zero agent penalty
  const prevKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  const atlasBefore = nexoraDb.getAgentByName('ATLAS')!.reputation;
  try {
    const missingKeyTask = await runCollaborationTask({
      requirements: DEFAULT_PROCUREMENT_REQUIREMENTS,
      suppliers: DEFAULT_SUPPLIER_QUOTATIONS,
      ownerUser: 'Phase02 MissingKey Test',
      provider: createLiveGeminiProvider(),
      awaitCompletion: true,
    });
    assert.equal(missingKeyTask.state, 'FAILED');
    assert.equal(missingKeyTask.isLiveGemini, false);
    assert.equal(missingKeyTask.failureCategory, 'MISSING_API_KEY');
    assert.equal(missingKeyTask.receiptId, null);
    assert.equal(nexoraDb.getAgentByName('ATLAS')!.reputation, atlasBefore);
  } finally {
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }

  // Enforced task deadline timeout
  const slowProvider = createDeterministicTestProvider(
    async () => {
      await new Promise((r) => setTimeout(r, 800));
      return buildValidResearchOutput(DEFAULT_SUPPLIER_QUOTATIONS);
    },
    'slow-test-provider'
  );
  const timeoutTask = await runCollaborationTask({
    requirements: DEFAULT_PROCUREMENT_REQUIREMENTS,
    suppliers: DEFAULT_SUPPLIER_QUOTATIONS,
    ownerUser: 'Phase02 Timeout Test',
    provider: slowProvider,
    deadlineMs: 250,
    awaitCompletion: true,
  });
  assert.equal(timeoutTask.state, 'FAILED');
  assert.equal(timeoutTask.failureCategory, 'TIMEOUT');
  assert.equal(timeoutTask.receiptId, null);
});

test('cancellation during provider execution discards late response and prevents rewards/receipts', async () => {
  resetNetworkState();
  const slowProvider = createDeterministicTestProvider(
    async (_stage) => {
      await new Promise((r) => setTimeout(r, 500));
      return buildValidResearchOutput(DEFAULT_SUPPLIER_QUOTATIONS);
    },
    'cancel-test-provider'
  );
  const launched = await runCollaborationTask({
    requirements: DEFAULT_PROCUREMENT_REQUIREMENTS,
    suppliers: DEFAULT_SUPPLIER_QUOTATIONS,
    ownerUser: 'Phase02 Cancel Test',
    provider: slowProvider,
    awaitCompletion: false,
  });
  await new Promise((r) => setTimeout(r, 60));
  const cancelled = cancelActiveTaskExecution(launched.id, 'Test mid-flight cancel');
  assert.equal(cancelled, true);
  await new Promise((r) => setTimeout(r, 600));
  const finalTask = nexoraDb.getTaskById(launched.id)!;
  assert.equal(finalTask.state, 'CANCELLED');
  assert.equal(finalTask.receiptId, null);
});

test('dynamic discovery selects alternate researcher and alternate verifier on suspension', () => {
  const agents = nexoraDb.listAgents(false);
  const logos = agents.find((a) => a.name === 'LOGOS')!;

  const firstR = discoverCollaborators(agents, {
    requestorAgentId: logos.id,
    requiredCapabilities: ['document_extraction', 'evidence_structuring'],
    requiredScopes: ['evidence.extract', 'contribution.submit'],
    taskCategory: 'procurement',
  });
  assert.ok(firstR.selectedAgentId);
  const withFirstRSuspended = agents.map((a) =>
    a.id === firstR.selectedAgentId ? { ...a, status: 'suspended' as const } : a
  );
  const altR = discoverCollaborators(withFirstRSuspended, {
    requestorAgentId: logos.id,
    requiredCapabilities: ['document_extraction', 'evidence_structuring'],
    requiredScopes: ['evidence.extract', 'contribution.submit'],
    taskCategory: 'procurement',
  });
  assert.ok(altR.selectedAgentId);
  assert.notEqual(altR.selectedAgentId, firstR.selectedAgentId);

  const aegisSuspended = agents.map((a) =>
    a.name === 'AEGIS' ? { ...a, status: 'suspended' as const } : a
  );
  const vAlt = discoverCollaborators(aegisSuspended, {
    requestorAgentId: logos.id,
    requiredCapabilities: ['independent_verification', 'constraint_audit'],
    requiredScopes: ['evidence.read', 'result.verify', 'contribution.submit'],
    taskCategory: 'procurement',
    requireOwnerIndependenceFrom: [logos.id],
  });
  assert.equal(vAlt.selectedAgentName, 'VERA');
});

test('False Prophet attack persists real rejected task through shared verifier with quarantine, no receipt, and ROGUE penalty', () => {
  resetNetworkState();
  const rogue = nexoraDb.getOrCreateAdversarialAgent(
    'ROGUE',
    'Bad Work Adversarial Agent',
    'Synthetic bad-work agent',
    ['procurement_analysis'],
    ['analysis.write', 'contribution.submit']
  );
  const rogueBefore = nexoraDb.getAgentById(rogue.id)!.reputation;
  const result = runFalseProphetAttack();
  assert.equal(result.status, 'PASS');
  assert.equal(result.protectedStateIntact, true);
  assert.equal(result.finalState.receiptId, null);
  assert.equal(result.finalState.taskState, 'FAILED');

  const persistedTaskId = String(result.finalState.taskId);
  const persistedTask = nexoraDb.getTaskById(persistedTaskId);
  assert.ok(persistedTask, 'Expected False Prophet malicious task to be persisted in SQLite');
  assert.equal(persistedTask.receiptId, null);
  assert.equal(persistedTask.state, 'FAILED');
  assert.ok((persistedTask.quarantinedArtifactIds ?? []).length > 0);
  assert.ok(persistedTask.verification?.failureCodes?.includes('COST_MISMATCH'));
  assert.ok(persistedTask.verification?.failureCodes?.includes('FABRICATED_SPEC_CLAIM'));
  assert.ok(persistedTask.verification?.failureCodes?.includes('FABRICATED_EVIDENCE_REF'));
  assert.ok(persistedTask.verification?.failureCodes?.includes('NONCOMPLIANT_RECOMMENDATION'));
  assert.ok(persistedTask.verification?.failureCodes?.includes('FABRICATION_DETECTED'));

  const rogueAfter = nexoraDb.getAgentById(rogue.id)!.reputation;
  assert.equal(rogueAfter, Math.max(0, rogueBefore - 15));
});

test.after(() => {
  try {
    nexoraDb.db.close();
  } catch {
    // Ignore close error
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});
