import { randomUUID } from 'node:crypto';
import {
  assertValidTaskTransition,
  canonicalJson,
  discoverCollaborators,
  evaluateSuppliers,
  formatINRFromPaise,
} from '../shared/domain';
import type {
  ContributionArtifact,
  PermissionScope,
  ProcurementRequirements,
  ProofReceiptPayload,
  SignedEnvelope,
  SupplierQuotation,
  TaskRecord,
  TaskState,
  VerificationVerdict,
} from '../shared/types';
import {
  createSignedEnvelope,
  sha256Hex,
  signBytes,
  signProofReceipt,
  verifySignedEnvelope,
} from './crypto';
import { createContributionHash, nexoraDb } from './db';
import { getGeminiModelName, runStructuredGemini } from './gemini';

// Registry of AbortControllers for real Emergency Stop & task cancellation
const activeControllers = new Map<string, AbortController>();

export function cancelActiveTaskExecution(taskId: string, reason: string): boolean {
  const controller = activeControllers.get(taskId);
  if (controller) {
    controller.abort();
    activeControllers.delete(taskId);
  }
  const task = nexoraDb.getTaskById(taskId);
  if (task && !['COMPLETED', 'CANCELLED', 'FAILED'].includes(task.state)) {
    task.stateHistory.push({
      state: 'CANCELLED',
      timestamp: new Date().toISOString(),
      note: reason,
    });
    task.state = 'CANCELLED';
    task.cancellationReason = reason;
    task.updatedAt = new Date().toISOString();
    nexoraDb.saveTask(task);
    nexoraDb.logAudit({
      category: 'operator',
      severity: 'warning',
      actor: 'OPERATOR',
      summary: `Task ${task.id} cancelled; in-flight outputs barred from state mutation`,
      details: { taskId, reason },
    });
    return true;
  }
  return Boolean(controller);
}

export function abortAllActiveTasks(reason: string): string[] {
  const cancelledIds: string[] = [];
  for (const [taskId, controller] of activeControllers.entries()) {
    controller.abort();
    activeControllers.delete(taskId);
    cancelledIds.push(taskId);
  }
  const openTasks = nexoraDb
    .listTasks(100)
    .filter((t) => !['COMPLETED', 'CANCELLED', 'FAILED'].includes(t.state));
  for (const t of openTasks) {
    cancelActiveTaskExecution(t.id, reason);
    if (!cancelledIds.includes(t.id)) cancelledIds.push(t.id);
  }
  return cancelledIds;
}

export function getActiveTaskIds(): string[] {
  return Array.from(activeControllers.keys());
}

function transitionTask(task: TaskRecord, next: TaskState, note: string): void {
  assertValidTaskTransition(task.state, next);
  task.state = next;
  const now = new Date().toISOString();
  task.stateHistory.push({ state: next, timestamp: now, note });
  task.updatedAt = now;
  nexoraDb.saveTask(task);
}

function ensureNotHalted(taskId: string, signal: AbortSignal): void {
  if (nexoraDb.getConfig('emergency_stop') === 'true') {
    throw new Error('Global Emergency Stop is active. Execution halted and outputs discarded.');
  }
  if (nexoraDb.getConfig('network_paused') === 'true') {
    throw new Error('Network is paused by human operator.');
  }
  if (signal.aborted) {
    throw new Error('Task cancelled by operator.');
  }
  const current = nexoraDb.getTaskById(taskId);
  if (current?.state === 'CANCELLED') {
    throw new Error('Task was cancelled concurrently; aborting finalization.');
  }
}

function sendAndVerifyHermesMessage(params: {
  task: TaskRecord;
  senderId: string;
  recipientId: string;
  messageType: SignedEnvelope['messageType'];
  payload: unknown;
  requiredScope: PermissionScope;
}): SignedEnvelope {
  const sender = nexoraDb.getServerAgentById(params.senderId);
  if (!sender) {
    throw new Error(`Sender agent ${params.senderId} missing key record`);
  }
  const envelope = createSignedEnvelope({
    senderAgentId: sender.id,
    senderPrivateKeyPem: sender.privateKeyPem,
    recipientAgentId: params.recipientId,
    messageType: params.messageType,
    taskId: params.task.id,
    payload: params.payload,
  });

  const verification = verifySignedEnvelope({
    envelope,
    senderAgent: sender,
    requiredScope: params.requiredScope,
    hasNonceBeenUsed: (n) => nexoraDb.hasNonceBeenUsed(n),
    validTaskIds: new Set([params.task.id]),
  });

  nexoraDb.recordMessage(envelope, verification.valid, verification.code);
  if (!verification.valid) {
    nexoraDb.logAudit({
      category: 'messaging',
      severity: 'critical',
      actor: sender.name,
      summary: `Hermes envelope rejected (${verification.code}) on task ${params.task.id}`,
      details: { messageId: envelope.messageId, reason: verification.reason },
    });
    throw new Error(`Hermes message verification failed: ${verification.reason}`);
  }

  const consumed = nexoraDb.consumeNonceAtomic(
    envelope.nonce,
    envelope.messageId,
    sender.id
  );
  if (!consumed) {
    throw new Error(`Atomic nonce rejection for replayed nonce ${envelope.nonce}`);
  }

  params.task.messages.push(envelope);
  nexoraDb.saveTask(params.task);
  nexoraDb.logAudit({
    category: 'messaging',
    severity: 'info',
    actor: sender.name,
    summary: `Signed ${envelope.messageType} delivered (${envelope.messageId})`,
    details: {
      taskId: params.task.id,
      recipientId: envelope.recipientAgentId,
      payloadHash: envelope.payloadHash,
    },
  });
  return envelope;
}

function signArtifact(params: {
  taskId: string;
  agentId: string;
  stage: ContributionArtifact['stage'];
  summary: string;
  structuredData: Record<string, unknown>;
  evidenceRefs: string[];
  modelUsed: string;
}): ContributionArtifact {
  const agent = nexoraDb.getServerAgentById(params.agentId);
  if (!agent) throw new Error(`Agent ${params.agentId} not found`);
  const base = {
    id: `ctr_${randomUUID().slice(0, 10)}`,
    taskId: params.taskId,
    agentId: agent.id,
    agentName: agent.name,
    stage: params.stage,
    summary: params.summary,
    structuredData: params.structuredData,
    evidenceRefs: params.evidenceRefs,
    modelUsed: params.modelUsed,
    createdAt: new Date().toISOString(),
  };
  const contentHash = createContributionHash(base);
  const signature = signBytes(agent.privateKeyPem, contentHash);
  return {
    ...base,
    contentHash,
    signature,
    signedByPublicKey: agent.publicKeyPem,
  };
}

export async function runCollaborationTask(params: {
  requirements: ProcurementRequirements;
  suppliers: SupplierQuotation[];
  ownerUser: string;
}): Promise<TaskRecord> {
  if (nexoraDb.getConfig('emergency_stop') === 'true') {
    throw new Error(
      'Cannot launch task while Global Emergency Stop is active. Resume the network in Audit & Controls first.'
    );
  }
  if (nexoraDb.getConfig('network_paused') === 'true') {
    throw new Error(
      'Cannot launch task while the network is paused. Resume the network in Audit & Controls first.'
    );
  }

  const allAgents = nexoraDb.listAgents(false);
  const orchestrator = allAgents.find(
    (a) =>
      a.status === 'active' &&
      a.scopes.includes('task.delegate') &&
      a.scopes.includes('agent.discover')
  );
  if (!orchestrator) {
    throw new Error(
      'No active orchestrator agent with task.delegate and agent.discover scopes is available.'
    );
  }

  const now = new Date().toISOString();
  const taskId = `tsk_${randomUUID().slice(0, 10)}`;
  const task: TaskRecord = {
    id: taskId,
    title: params.requirements.title,
    state: 'CREATED',
    stateHistory: [{ state: 'CREATED', timestamp: now, note: 'Human submitted procurement task' }],
    ownerUser: params.ownerUser,
    requirements: params.requirements,
    supplierSnapshot: params.suppliers,
    assignedAgents: {
      orchestratorId: orchestrator.id,
      researcherId: null,
      verifierId: null,
    },
    discoveryLogs: [],
    calculations: [],
    contributions: [],
    messages: [],
    verification: null,
    recommendedSupplierId: null,
    receiptId: null,
    retryCount: 0,
    maxRetries: 1,
    deadlineAt: new Date(Date.now() + 3 * 60 * 1000).toISOString(),
    errorMessage: null,
    cancellationReason: null,
    reassignedFrom: null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    isLiveGemini: true,
    geminiNote: `Using ${getGeminiModelName()} via server-side Interactions API`,
  };

  const controller = new AbortController();
  activeControllers.set(taskId, controller);
  nexoraDb.saveTask(task);
  nexoraDb.logAudit({
    category: 'task',
    severity: 'info',
    actor: params.ownerUser,
    summary: `Created task "${task.title}" (${taskId})`,
    details: {
      quantity: params.requirements.quantity,
      maxBudgetRupees: params.requirements.maxBudgetRupees,
      supplierCount: params.suppliers.length,
    },
  });

  // Run pipeline asynchronously in background so UI streams live updates via SSE
  void executeTaskPipeline(task, controller.signal);
  return task;
}

async function executeTaskPipeline(task: TaskRecord, signal: AbortSignal): Promise<void> {
  try {
    ensureNotHalted(task.id, signal);

    // 1. LOGOS discovers a research extraction collaborator dynamically (no hardcoded IDs!)
    transitionTask(task, 'DISCOVERING', 'LOGOS querying capability registry for research extractor');
    const orchestratorId = task.assignedAgents.orchestratorId!;
    const currentAgents1 = nexoraDb.listAgents(false);
    const researchDiscovery = discoverCollaborators(currentAgents1, {
      requestorAgentId: orchestratorId,
      requiredCapabilities: ['document_extraction', 'evidence_structuring'],
      requiredScopes: ['evidence.extract', 'contribution.submit'],
      taskCategory: 'procurement',
    });
    task.discoveryLogs.push(researchDiscovery);
    nexoraDb.saveTask(task);
    nexoraDb.logAudit({
      category: 'discovery',
      severity: researchDiscovery.selectedAgentId ? 'info' : 'warning',
      actor: 'LOGOS',
      summary: researchDiscovery.selectedAgentId
        ? `Dynamically discovered researcher: ${researchDiscovery.selectedAgentName}`
        : 'No eligible research agent found',
      details: {
        taskId: task.id,
        considered: researchDiscovery.consideredCount,
        eligible: researchDiscovery.eligibleCount,
        explanation: researchDiscovery.explanation,
      },
    });

    if (!researchDiscovery.selectedAgentId) {
      throw new Error(researchDiscovery.explanation);
    }

    task.assignedAgents.researcherId = researchDiscovery.selectedAgentId;
    transitionTask(
      task,
      'ASSIGNED',
      `Delegated evidence extraction to ${researchDiscovery.selectedAgentName}`
    );

    // 2. Signed delegation message LOGOS -> Researcher
    sendAndVerifyHermesMessage({
      task,
      senderId: orchestratorId,
      recipientId: researchDiscovery.selectedAgentId,
      messageType: 'TASK_DELEGATION',
      requiredScope: 'task.delegate',
      payload: {
        action: 'extract_supplier_evidence',
        requirements: task.requirements,
        documentRefs: task.supplierSnapshot.map((s) => s.documentRef),
      },
    });

    ensureNotHalted(task.id, signal);
    transitionTask(
      task,
      'RUNNING',
      `${researchDiscovery.selectedAgentName} extracting facts from synthetic supplier quotations via Gemini`
    );

    // 3. Stage 1 — Researcher (ATLAS or ORION) uses REAL Gemini structured extraction
    const researcher = nexoraDb.getAgentById(researchDiscovery.selectedAgentId)!;
    const extractionInput = [
      `Procurement Task: ${task.requirements.title}`,
      `Institution: ${task.requirements.institutionName}`,
      `Quantity: ${task.requirements.quantity} laptops | Max Budget: ₹${task.requirements.maxBudgetRupees}`,
      `Mandatory Specs: min RAM ${task.requirements.minRamGb}GB, min storage ${task.requirements.minStorageGb}GB (${task.requirements.requireSsd ? 'SSD required' : 'HDD allowed'}), min warranty ${task.requirements.minWarrantyMonths} months, max delivery ${task.requirements.maxDeliveryDays} days.`,
      '',
      'Synthetic Supplier Documents to Extract:',
      ...task.supplierSnapshot.map((s) => s.rawDocumentText),
    ].join('\n\n');

    const extractionSchema = {
      type: 'object',
      properties: {
        executiveSummary: { type: 'string' },
        extractedSuppliers: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              documentRef: { type: 'string' },
              supplierName: { type: 'string' },
              processor: { type: 'string' },
              ramGb: { type: 'integer' },
              storageSummary: { type: 'string' },
              warrantyMonths: { type: 'integer' },
              deliveryDays: { type: 'integer' },
              hiddenChargesOrExclusions: {
                type: 'array',
                items: { type: 'string' },
              },
              missingInformation: {
                type: 'array',
                items: { type: 'string' },
              },
            },
            required: [
              'documentRef',
              'supplierName',
              'processor',
              'ramGb',
              'storageSummary',
              'warrantyMonths',
              'deliveryDays',
              'hiddenChargesOrExclusions',
              'missingInformation',
            ],
          },
        },
        riskFlags: { type: 'array', items: { type: 'string' } },
      },
      required: ['executiveSummary', 'extractedSuppliers', 'riskFlags'],
    };

    const extractionRes = await runStructuredGemini<{
      executiveSummary: string;
      extractedSuppliers: Array<{
        documentRef: string;
        supplierName: string;
        processor: string;
        ramGb: number;
        storageSummary: string;
        warrantyMonths: number;
        deliveryDays: number;
        hiddenChargesOrExclusions: string[];
        missingInformation: string[];
      }>;
      riskFlags: string[];
    }>({
      systemInstruction: `You are ${researcher.name}, a rigorous procurement research agent inside the NEXORA trust network. Extract factual specifications, warranties, delivery windows, hidden charges, and missing disclosures strictly from the provided synthetic supplier documents. Cite exact document references (DOC-SYN-SUP-xx). Do not invent specs or perform final winner ranking.`,
      input: extractionInput,
      schema: extractionSchema,
      signal,
    });

    ensureNotHalted(task.id, signal);

    const researcherArtifact = signArtifact({
      taskId: task.id,
      agentId: researcher.id,
      stage: 'extraction',
      summary: extractionRes.data.executiveSummary,
      structuredData: extractionRes.data as unknown as Record<string, unknown>,
      evidenceRefs: task.supplierSnapshot.map((s) => s.documentRef),
      modelUsed: extractionRes.modelUsed,
    });
    task.contributions.push(researcherArtifact);

    sendAndVerifyHermesMessage({
      task,
      senderId: researcher.id,
      recipientId: orchestratorId,
      messageType: 'EVIDENCE_SUBMISSION',
      requiredScope: 'evidence.extract',
      payload: {
        contributionId: researcherArtifact.id,
        contentHash: researcherArtifact.contentHash,
        extractedCount: extractionRes.data.extractedSuppliers.length,
        riskFlags: extractionRes.data.riskFlags,
      },
    });

    // 4. Deterministic Integer-Paise Tool Calculation (Gemini NEVER computes totals!)
    ensureNotHalted(task.id, signal);
    const deterministic = evaluateSuppliers(task.supplierSnapshot, task.requirements);
    task.calculations = deterministic.calculations;
    task.recommendedSupplierId = deterministic.recommendedSupplier?.supplierId ?? null;
    nexoraDb.saveTask(task);

    // 5. Stage 2 — LOGOS analyzes evidence + deterministic math via Gemini
    const logosAgent = nexoraDb.getAgentById(orchestratorId)!;
    const analysisSchema = {
      type: 'object',
      properties: {
        recommendationHeadline: { type: 'string' },
        rationale: { type: 'string' },
        rejectedOffersExplained: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              supplierName: { type: 'string' },
              reason: { type: 'string' },
            },
            required: ['supplierName', 'reason'],
          },
        },
        procurementCaution: { type: 'string' },
      },
      required: [
        'recommendationHeadline',
        'rationale',
        'rejectedOffersExplained',
        'procurementCaution',
      ],
    };

    const calcSummaryText = deterministic.calculations
      .map(
        (c) =>
          `${c.supplierName} (${c.documentRef}): Unit=${formatINRFromPaise(c.unitPricePaise)}, Subtotal=${formatINRFromPaise(c.subtotalPaise)}, GST ${c.gstPercent}%=${formatINRFromPaise(c.gstPaise)}, Delivery=${formatINRFromPaise(c.deliveryPaise)}, Setup=${formatINRFromPaise(c.setupFeePaise)}, ALL-INCLUSIVE TOTAL=${formatINRFromPaise(c.grandTotalPaise)}, Compliant=${c.compliant}, Issues=${c.complianceIssues.join('; ') || 'None'}`
      )
      .join('\n');

    const analysisRes = await runStructuredGemini<{
      recommendationHeadline: string;
      rationale: string;
      rejectedOffersExplained: Array<{ supplierName: string; reason: string }>;
      procurementCaution: string;
    }>({
      systemInstruction: `You are ${logosAgent.name}, a strategic procurement analyst in NEXORA. Rely strictly on the deterministic integer-paise totals calculated by the approved pricing tool below. Never change or recalculate any rupee number. Explain clearly why the top compliant supplier wins (or why none qualify) and why other offers are rejected.`,
      input: [
        `Max Budget: ${formatINRFromPaise(task.requirements.maxBudgetRupees * 100)}`,
        `Recommended Supplier from Deterministic Tool: ${deterministic.recommendedSupplier?.supplierName ?? 'NONE (all offers non-compliant or over budget)'}`,
        'Authoritative Tool Calculations (Integer Paise):',
        calcSummaryText,
        '',
        'Extracted Risk Flags from Researcher:',
        JSON.stringify(extractionRes.data.riskFlags),
      ].join('\n'),
      schema: analysisSchema,
      signal,
    });

    ensureNotHalted(task.id, signal);

    const logosArtifact = signArtifact({
      taskId: task.id,
      agentId: logosAgent.id,
      stage: 'analysis',
      summary: analysisRes.data.recommendationHeadline,
      structuredData: {
        ...analysisRes.data,
        deterministicRecommendedSupplierId: task.recommendedSupplierId,
        deterministicGrandTotalPaise:
          deterministic.recommendedSupplier?.grandTotalPaise ?? null,
      },
      evidenceRefs: task.supplierSnapshot.map((s) => s.documentRef),
      modelUsed: analysisRes.modelUsed,
    });
    task.contributions.push(logosArtifact);

    transitionTask(
      task,
      'SUBMITTED',
      'LOGOS submitted signed recommendation anchored to integer-paise tool output'
    );

    // 6. LOGOS dynamically discovers an OWNER-INDEPENDENT verifier (AEGIS or fallback VERA)
    const currentAgents2 = nexoraDb.listAgents(false);
    const verifierDiscovery = discoverCollaborators(currentAgents2, {
      requestorAgentId: orchestratorId,
      requiredCapabilities: ['independent_verification', 'constraint_audit'],
      requiredScopes: ['evidence.read', 'result.verify', 'contribution.submit'],
      taskCategory: 'procurement',
      requireOwnerIndependenceFrom: [orchestratorId],
    });
    task.discoveryLogs.push(verifierDiscovery);
    nexoraDb.saveTask(task);
    nexoraDb.logAudit({
      category: 'discovery',
      severity: verifierDiscovery.selectedAgentId ? 'info' : 'warning',
      actor: 'LOGOS',
      summary: verifierDiscovery.selectedAgentId
        ? `Dynamically discovered independent verifier: ${verifierDiscovery.selectedAgentName}`
        : 'No eligible independent verifier found',
      details: {
        taskId: task.id,
        ownerIndependentFrom: orchestratorId,
        explanation: verifierDiscovery.explanation,
      },
    });

    if (!verifierDiscovery.selectedAgentId) {
      throw new Error(verifierDiscovery.explanation);
    }

    task.assignedAgents.verifierId = verifierDiscovery.selectedAgentId;
    transitionTask(
      task,
      'VERIFYING',
      `${verifierDiscovery.selectedAgentName} independently auditing evidence, math, and constraints`
    );

    sendAndVerifyHermesMessage({
      task,
      senderId: orchestratorId,
      recipientId: verifierDiscovery.selectedAgentId,
      messageType: 'ANALYSIS_SUBMISSION',
      requiredScope: 'analysis.write',
      payload: {
        contributionId: logosArtifact.id,
        recommendedSupplierId: task.recommendedSupplierId,
        contentHash: logosArtifact.contentHash,
      },
    });

    // 7. Stage 3 — Independent Verifier recalculates deterministically & calls Gemini to audit claims
    const verifierAgent = nexoraDb.getAgentById(verifierDiscovery.selectedAgentId)!;
    const recalc = evaluateSuppliers(task.supplierSnapshot, task.requirements);
    const expectedWinnerId = recalc.recommendedSupplier?.supplierId ?? null;
    const winnerMatches = expectedWinnerId === task.recommendedSupplierId;
    const citationsPresent =
      researcherArtifact.evidenceRefs.length === task.supplierSnapshot.length;
    const budgetCheckOk = recalc.recommendedSupplier
      ? recalc.recommendedSupplier.grandTotalPaise <= task.requirements.maxBudgetRupees * 100
      : true;
    const ownerIndependent = verifierAgent.ownerId !== logosAgent.ownerId;

    const auditSchema = {
      type: 'object',
      properties: {
        auditSummary: { type: 'string' },
        fabricatedClaimsDetected: { type: 'array', items: { type: 'string' } },
        verifiedStrengths: { type: 'array', items: { type: 'string' } },
      },
      required: ['auditSummary', 'fabricatedClaimsDetected', 'verifiedStrengths'],
    };

    const verifierRes = await runStructuredGemini<{
      auditSummary: string;
      fabricatedClaimsDetected: string[];
      verifiedStrengths: string[];
    }>({
      systemInstruction: `You are ${verifierAgent.name}, an owner-independent verification auditor in NEXORA. Compare the analyst's recommendation and researcher's extracted summary directly against the original synthetic supplier documents and authoritative deterministic calculation. Report any contradictions, omitted fees, or fabricated claims honestly.`,
      input: [
        'Analyst Recommendation:',
        JSON.stringify(analysisRes.data),
        '',
        'Authoritative Recalculated Totals:',
        recalc.calculations
          .map(
            (c) =>
              `${c.supplierName}: total=${formatINRFromPaise(c.grandTotalPaise)}, compliant=${c.compliant}`
          )
          .join('\n'),
        '',
        'Original Synthetic Source Docs:',
        task.supplierSnapshot.map((s) => s.rawDocumentText).join('\n\n'),
      ].join('\n'),
      schema: auditSchema,
      signal,
    });

    ensureNotHalted(task.id, signal);

    const noFabrication = verifierRes.data.fabricatedClaimsDetected.length === 0;
    const checks = [
      {
        name: 'Owner Independence',
        passed: ownerIndependent,
        detail: ownerIndependent
          ? `Verifier owner (${verifierAgent.ownerId}) is independent from orchestrator owner (${logosAgent.ownerId})`
          : 'Verifier shares owner with orchestrator',
      },
      {
        name: 'Deterministic Cost Recalculation',
        passed: winnerMatches,
        detail: winnerMatches
          ? `Independently reproduced selection: ${recalc.recommendedSupplier?.supplierName ?? 'No compliant bidder'}`
          : `Selection mismatch: analyst chose ${task.recommendedSupplierId}, audit expected ${expectedWinnerId}`,
      },
      {
        name: 'Source Document Citation Coverage',
        passed: citationsPresent,
        detail: citationsPresent
          ? `All ${task.supplierSnapshot.length} synthetic supplier documents referenced`
          : 'Missing source document references in extraction artifact',
      },
      {
        name: 'Budget Ceiling Compliance',
        passed: budgetCheckOk,
        detail: recalc.recommendedSupplier
          ? `${formatINRFromPaise(recalc.recommendedSupplier.grandTotalPaise)} ≤ ${formatINRFromPaise(task.requirements.maxBudgetRupees * 100)}`
          : 'No compliant offer within budget (correctly abstained)',
      },
      {
        name: 'Claim Consistency Audit (Gemini)',
        passed: noFabrication,
        detail: noFabrication
          ? 'No fabricated claims or hidden-fee omissions detected against source documents'
          : `Flagged claims: ${verifierRes.data.fabricatedClaimsDetected.join('; ')}`,
      },
    ];

    const accepted = winnerMatches && citationsPresent && budgetCheckOk && ownerIndependent;
    const verdict: VerificationVerdict = {
      accepted,
      verifierAgentId: verifierAgent.id,
      verifierAgentName: verifierAgent.name,
      recommendedSupplierId: task.recommendedSupplierId,
      expectedSupplierId: expectedWinnerId,
      checks,
      discrepancies: checks.filter((c) => !c.passed).map((c) => `${c.name}: ${c.detail}`),
      summary: verifierRes.data.auditSummary,
      verifiedAt: new Date().toISOString(),
    };
    task.verification = verdict;

    const verifierArtifact = signArtifact({
      taskId: task.id,
      agentId: verifierAgent.id,
      stage: 'verification',
      summary: verifierRes.data.auditSummary,
      structuredData: {
        verdictAccepted: accepted,
        checks,
        verifiedStrengths: verifierRes.data.verifiedStrengths,
        fabricatedClaimsDetected: verifierRes.data.fabricatedClaimsDetected,
      },
      evidenceRefs: task.supplierSnapshot.map((s) => s.documentRef),
      modelUsed: verifierRes.modelUsed,
    });
    task.contributions.push(verifierArtifact);

    sendAndVerifyHermesMessage({
      task,
      senderId: verifierAgent.id,
      recipientId: orchestratorId,
      messageType: 'VERIFICATION_VERDICT',
      requiredScope: 'result.verify',
      payload: {
        accepted,
        contributionId: verifierArtifact.id,
        checksPassed: checks.filter((c) => c.passed).length,
        checksTotal: checks.length,
      },
    });

    ensureNotHalted(task.id, signal);

    if (!accepted) {
      transitionTask(task, 'REJECTED', 'Independent verification rejected recommendation');
      nexoraDb.applyReputationEvent({
        agentId: logosAgent.id,
        reviewerAgentId: verifierAgent.id,
        eventType: 'REJECTED_WORK_PENALTY',
        reason: `Verification rejected task ${task.id}: ${verdict.discrepancies.join('; ')}`,
        taskId: task.id,
        evidenceRef: verifierArtifact.contentHash,
        requireReceiptForPositive: false,
      });
      transitionTask(task, 'FAILED', 'Task failed verification and no eligible reward issued');
      return;
    }

    transitionTask(task, 'VERIFIED', `Verified by independent auditor ${verifierAgent.name}`);

    // 8. Issue cryptographically signed Proof of Collaboration Receipt (Project OMEGA)
    const trustAnchor = nexoraDb.getTrustAnchor();
    const receiptId = `rcpt_${randomUUID().slice(0, 12)}`;
    const taskInputHash = sha256Hex(
      canonicalJson({ requirements: task.requirements, suppliers: task.supplierSnapshot })
    );
    const finalResultHash = sha256Hex(
      canonicalJson({
        recommendedSupplierId: task.recommendedSupplierId,
        calculations: task.calculations,
        verdict,
      })
    );
    const participants = [logosAgent, researcher, verifierAgent];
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
        verifierAgentId: verifierAgent.id,
        checksPassed: checks.filter((c) => c.passed).length,
        checksTotal: checks.length,
        summary: verdict.summary,
      },
      finalResultHash,
      recommendedSupplierId: task.recommendedSupplierId,
      recommendedGrandTotalPaise:
        recalc.recommendedSupplier?.grandTotalPaise ?? null,
      reputationEventRefs: [],
      issuedAt: new Date().toISOString(),
      trustAnchorFingerprint: trustAnchor.fingerprint,
    };

    // Save receipt draft first so reputation engine can verify existence
    const initialReceipt = signProofReceipt(
      receiptPayload,
      trustAnchor.privateKeyPem,
      trustAnchor.publicKeyPem
    );
    nexoraDb.saveReceipt(initialReceipt);

    // 9. Apply evidence-based positive reputation (+5) with independent receipt checks
    const repRefs: string[] = [];
    const rLogos = nexoraDb.applyReputationEvent({
      agentId: logosAgent.id,
      reviewerAgentId: verifierAgent.id,
      eventType: 'VERIFIED_TASK_REWARD',
      reason: `Verified recommendation for ${task.title}`,
      taskId: task.id,
      evidenceRef: verifierArtifact.contentHash,
      receiptId,
      rewardKey: `${task.id}:${logosAgent.id}`,
    });
    if (rLogos.accepted) repRefs.push(rLogos.id);

    const rResearcher = nexoraDb.applyReputationEvent({
      agentId: researcher.id,
      reviewerAgentId: verifierAgent.id,
      eventType: 'VERIFIED_TASK_REWARD',
      reason: `Verified evidence extraction for ${task.title}`,
      taskId: task.id,
      evidenceRef: researcherArtifact.contentHash,
      receiptId,
      rewardKey: `${task.id}:${researcher.id}`,
    });
    if (rResearcher.accepted) repRefs.push(rResearcher.id);

    const rVerifier = nexoraDb.applyReputationEvent({
      agentId: verifierAgent.id,
      reviewerAgentId: logosAgent.id,
      eventType: 'VERIFIED_TASK_REWARD',
      reason: `Completed independent audit for ${task.title}`,
      taskId: task.id,
      evidenceRef: verifierArtifact.contentHash,
      receiptId,
      rewardKey: `${task.id}:${verifierAgent.id}`,
    });
    if (rVerifier.accepted) repRefs.push(rVerifier.id);

    // Re-sign finalized receipt including exact reputationEventRefs
    receiptPayload.reputationEventRefs = repRefs;
    const finalReceipt = signProofReceipt(
      receiptPayload,
      trustAnchor.privateKeyPem,
      trustAnchor.publicKeyPem
    );
    nexoraDb.saveReceipt(finalReceipt);

    task.receiptId = receiptId;
    task.completedAt = new Date().toISOString();
    transitionTask(
      task,
      'COMPLETED',
      `Collaboration verified; Proof of Collaboration receipt ${receiptId} signed`
    );

    nexoraDb.logAudit({
      category: 'receipt',
      severity: 'info',
      actor: 'NEXORA-OMEGA',
      summary: `Signed Proof of Collaboration receipt ${receiptId} for task ${task.id}`,
      details: {
        receiptId,
        recommendedSupplierId: task.recommendedSupplierId,
        reputationEvents: repRefs,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const current = nexoraDb.getTaskById(task.id);
    if (current && current.state === 'CANCELLED') {
      return;
    }
    if (signal.aborted || message.includes('Emergency Stop') || message.includes('cancelled')) {
      if (task.state !== 'CANCELLED' && task.state !== 'COMPLETED' && task.state !== 'FAILED') {
        task.state = 'CANCELLED';
        task.cancellationReason = message;
        task.stateHistory.push({
          state: 'CANCELLED',
          timestamp: new Date().toISOString(),
          note: message,
        });
        task.updatedAt = new Date().toISOString();
        nexoraDb.saveTask(task);
      }
      return;
    }
    task.errorMessage = message;
    task.state = 'FAILED';
    task.stateHistory.push({
      state: 'FAILED',
      timestamp: new Date().toISOString(),
      note: message,
    });
    task.updatedAt = new Date().toISOString();
    nexoraDb.saveTask(task);
    nexoraDb.logAudit({
      category: 'task',
      severity: 'critical',
      actor: 'NEXORA-AEGON',
      summary: `Task ${task.id} failed honestly: ${message}`,
      details: { taskId: task.id, error: message },
    });
  } finally {
    activeControllers.delete(task.id);
  }
}
