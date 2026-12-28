import { randomUUID } from 'node:crypto';
import {
  assertValidTaskTransition,
  canonicalJson,
  discoverCollaborators,
  evaluateSuppliers,
  formatINRFromPaise,
} from '../shared/domain';
import type {
  AgentProfile,
  ContributionArtifact,
  ModelExecutionMeta,
  PermissionScope,
  ProcurementRequirements,
  ProofReceiptPayload,
  ProviderFailureCategory,
  SignedEnvelope,
  SupplierQuotation,
  TaskRecord,
  TaskState,
} from '../shared/types';
import {
  createSignedEnvelope,
  sha256Hex,
  signBytes,
  signProofReceipt,
  verifySignedEnvelope,
} from './crypto';
import { createContributionHash, nexoraDb } from './db';
import {
  analysisOutputSchema,
  createLiveGeminiProvider,
  ModelProviderError,
  researchOutputSchema,
  verificationOutputSchema,
  type ModelProvider,
} from './gemini';
import { verifyTaskSubmission } from './verification';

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
    task.failureCategory = 'CANCELLED';
    if (task.executionMeta) {
      task.executionMeta.failureCategory = 'CANCELLED';
    }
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

function ensureNotHalted(taskId: string, signal: AbortSignal, deadlineAtMs: number): void {
  if (nexoraDb.getConfig('emergency_stop') === 'true') {
    throw new ModelProviderError(
      'EMERGENCY_STOP',
      'Global Emergency Stop is active. Execution halted and outputs discarded.',
      false
    );
  }
  if (nexoraDb.getConfig('network_paused') === 'true') {
    throw new ModelProviderError(
      'CANCELLED',
      'Network is paused by human operator.',
      false
    );
  }
  if (signal.aborted) {
    throw new ModelProviderError('CANCELLED', 'Task cancelled by operator.', false);
  }
  const current = nexoraDb.getTaskById(taskId);
  if (current?.state === 'CANCELLED') {
    throw new ModelProviderError(
      'CANCELLED',
      'Task was cancelled concurrently; aborting finalization.',
      false
    );
  }
  if (Date.now() >= deadlineAtMs) {
    throw new ModelProviderError('TIMEOUT', 'Task exceeded enforced execution deadline.', false);
  }
}

function remainingTimeoutMs(deadlineAtMs: number, perCallCapMs = 45_000): number {
  const remaining = deadlineAtMs - Date.now();
  if (remaining <= 0) {
    throw new ModelProviderError('TIMEOUT', 'Task deadline exhausted before provider call.', false);
  }
  return Math.max(50, Math.min(perCallCapMs, remaining));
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

export function signArtifact(params: {
  taskId: string;
  agentId: string;
  stage: ContributionArtifact['stage'];
  summary: string;
  structuredData: Record<string, unknown>;
  evidenceRefs: string[];
  modelUsed: string;
  quarantined?: boolean;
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
    ...(params.quarantined ? { quarantined: true } : {}),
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
  provider?: ModelProvider;
  deadlineMs?: number;
  awaitCompletion?: boolean;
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

  const provider = params.provider ?? createLiveGeminiProvider();
  const deadlineMs = Math.max(200, params.deadlineMs ?? 3 * 60 * 1000);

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

  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const deadlineAtMs = nowMs + deadlineMs;
  const taskId = `tsk_${randomUUID().slice(0, 10)}`;

  const executionMeta: ModelExecutionMeta = {
    requestedProvider: provider.mode,
    actualModelUsed: null,
    executionMode: provider.mode,
    attemptCount: 0,
    successfulCalls: 0,
    failureCategory: null,
    totalDurationMs: 0,
  };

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
    deadlineAt: new Date(deadlineAtMs).toISOString(),
    errorMessage: null,
    cancellationReason: null,
    reassignedFrom: null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    // Strictly false until a genuine LIVE_GEMINI inference call succeeds
    isLiveGemini: false,
    geminiNote:
      provider.mode === 'LIVE_GEMINI'
        ? `Configured for ${provider.defaultModel} (no live inference completed yet)`
        : `Running in explicit ${provider.mode} mode (${provider.defaultModel})`,
    executionMode: provider.mode,
    executionMeta,
    failureCategory: null,
    quarantinedArtifactIds: [],
  };

  const controller = new AbortController();
  activeControllers.set(taskId, controller);
  nexoraDb.saveTask(task);
  nexoraDb.logAudit({
    category: 'task',
    severity: 'info',
    actor: params.ownerUser,
    summary: `Created task "${task.title}" (${taskId}) [${provider.mode}]`,
    details: {
      quantity: params.requirements.quantity,
      maxBudgetRupees: params.requirements.maxBudgetRupees,
      supplierCount: params.suppliers.length,
      executionMode: provider.mode,
      deadlineAt: task.deadlineAt,
    },
  });

  const pipelinePromise = executeTaskPipeline(task, controller.signal, provider, deadlineAtMs);
  if (params.awaitCompletion) {
    await pipelinePromise;
    return nexoraDb.getTaskById(taskId)!;
  }
  void pipelinePromise;
  return task;
}

async function executeTaskPipeline(
  task: TaskRecord,
  signal: AbortSignal,
  provider: ModelProvider,
  deadlineAtMs: number
): Promise<void> {
  const pipelineStartMs = Date.now();
  const meta = task.executionMeta!;

  try {
    ensureNotHalted(task.id, signal, deadlineAtMs);

    // 1. LOGOS dynamically discovers a research extraction collaborator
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

    ensureNotHalted(task.id, signal, deadlineAtMs);
    transitionTask(
      task,
      'RUNNING',
      `${researchDiscovery.selectedAgentName} extracting structured evidence (${provider.mode})`
    );

    // 3. Stage 1 — Researcher extracts structured facts & actual evidenceRefs
    const researcher = nexoraDb.getAgentById(researchDiscovery.selectedAgentId)!;
    const extractionInput = [
      `Procurement Task: ${task.requirements.title}`,
      `Institution: ${task.requirements.institutionName}`,
      `Quantity: ${task.requirements.quantity} laptops | Max Budget: ₹${task.requirements.maxBudgetRupees}`,
      `Mandatory Specs: min RAM ${task.requirements.minRamGb}GB, min storage ${task.requirements.minStorageGb}GB (${task.requirements.requireSsd ? 'SSD required' : 'HDD allowed'}), min warranty ${task.requirements.minWarrantyMonths} months, max delivery ${task.requirements.maxDeliveryDays} days, processor hint: ${task.requirements.requiredProcessorHint}.`,
      '',
      'Synthetic Supplier Documents to Extract:',
      ...task.supplierSnapshot.map((s) => s.rawDocumentText),
    ].join('\n\n');

    const extractionJsonSchema = {
      type: 'object',
      properties: {
        executiveSummary: { type: 'string' },
        extractedSuppliers: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              supplierId: { type: 'string' },
              documentRef: { type: 'string' },
              supplierName: { type: 'string' },
              processor: { type: 'string' },
              ramGb: { type: 'integer' },
              storageGb: { type: 'integer' },
              storageType: { type: 'string', enum: ['NVMe SSD', 'SATA SSD', 'HDD'] },
              warrantyMonths: { type: 'integer' },
              unitPriceRupees: { type: 'number' },
              gstPercent: { type: 'number' },
              deliveryChargeRupees: { type: 'number' },
              setupFeeRupees: { type: 'number' },
              deliveryDays: { type: 'integer' },
              eligibleVendor: { type: 'boolean' },
              hiddenChargesOrExclusions: { type: 'array', items: { type: 'string' } },
              missingInformation: { type: 'array', items: { type: 'string' } },
            },
            required: [
              'supplierId',
              'documentRef',
              'supplierName',
              'processor',
              'ramGb',
              'storageGb',
              'storageType',
              'warrantyMonths',
              'unitPriceRupees',
              'gstPercent',
              'deliveryChargeRupees',
              'setupFeeRupees',
              'deliveryDays',
              'eligibleVendor',
              'hiddenChargesOrExclusions',
              'missingInformation',
            ],
          },
        },
        evidenceRefs: { type: 'array', items: { type: 'string' } },
        riskFlags: { type: 'array', items: { type: 'string' } },
      },
      required: ['executiveSummary', 'extractedSuppliers', 'evidenceRefs', 'riskFlags'],
    };

    const extractionRes = await provider.invokeStructured({
      stage: 'extraction',
      systemInstruction: `You are ${researcher.name}, a rigorous procurement research agent in NEXORA. Extract exact structured facts strictly from the provided synthetic supplier documents. Return only verified supplierId and documentRef values from those documents. Never invent specs or documents.`,
      input: extractionInput,
      schema: extractionJsonSchema,
      validator: researchOutputSchema,
      signal,
      timeoutMs: remainingTimeoutMs(deadlineAtMs),
    });

    meta.attemptCount += extractionRes.attempts;
    meta.successfulCalls += 1;
    meta.actualModelUsed = extractionRes.modelUsed;
    meta.totalDurationMs = Date.now() - pipelineStartMs;
    if (extractionRes.executionMode === 'LIVE_GEMINI') {
      task.isLiveGemini = true;
      task.geminiNote = `Verified live Gemini inference (${extractionRes.modelUsed})`;
    }

    ensureNotHalted(task.id, signal, deadlineAtMs);

    // CRITICAL: Preserve ACTUAL evidenceRefs produced by the research agent (never auto-attach all!)
    const researcherArtifact = signArtifact({
      taskId: task.id,
      agentId: researcher.id,
      stage: 'extraction',
      summary: extractionRes.data.executiveSummary,
      structuredData: extractionRes.data as unknown as Record<string, unknown>,
      evidenceRefs: extractionRes.data.evidenceRefs,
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
        evidenceRefs: researcherArtifact.evidenceRefs,
        riskFlags: extractionRes.data.riskFlags,
      },
    });

    // 4. Deterministic Integer-Paise Tool Calculation (Gemini NEVER computes totals)
    ensureNotHalted(task.id, signal, deadlineAtMs);
    const deterministic = evaluateSuppliers(task.supplierSnapshot, task.requirements);
    task.calculations = deterministic.calculations;
    nexoraDb.saveTask(task);

    // 5. Stage 2 — LOGOS analyzes researcher evidence + deterministic math
    const logosAgent = nexoraDb.getAgentById(orchestratorId)!;
    const analysisJsonSchema = {
      type: 'object',
      properties: {
        recommendationHeadline: { type: 'string' },
        rationale: { type: 'string' },
        recommendedSupplierId: { type: ['string', 'null'] },
        quantity: { type: 'integer' },
        grandTotalPaise: { type: ['integer', 'null'] },
        complianceSummary: { type: 'string' },
        evidenceRefs: { type: 'array', items: { type: 'string' } },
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
        'recommendedSupplierId',
        'quantity',
        'grandTotalPaise',
        'complianceSummary',
        'evidenceRefs',
        'rejectedOffersExplained',
        'procurementCaution',
      ],
    };

    const calcSummaryText = deterministic.calculations
      .map(
        (c) =>
          `${c.supplierId} | ${c.supplierName} (${c.documentRef}): Unit=${formatINRFromPaise(c.unitPricePaise)}, Subtotal=${formatINRFromPaise(c.subtotalPaise)}, GST ${c.gstPercent}%=${formatINRFromPaise(c.gstPaise)}, Delivery=${formatINRFromPaise(c.deliveryPaise)}, Setup=${formatINRFromPaise(c.setupFeePaise)}, ALL-INCLUSIVE TOTAL=${formatINRFromPaise(c.grandTotalPaise)} (${c.grandTotalPaise} paise), Compliant=${c.compliant}, Issues=${c.complianceIssues.join('; ') || 'None'}`
      )
      .join('\n');

    const analysisRes = await provider.invokeStructured({
      stage: 'analysis',
      systemInstruction: `You are ${logosAgent.name}, a strategic procurement analyst in NEXORA. Consume the researcher's extracted evidence and the authoritative integer-paise pricing tool output below. Set recommendedSupplierId and grandTotalPaise accurately (or null if no offer qualifies). Cite only actual supporting documentRefs from the research evidence.`,
      input: [
        `Quantity: ${task.requirements.quantity}`,
        `Max Budget: ${formatINRFromPaise(task.requirements.maxBudgetRupees * 100)}`,
        `Recommended Supplier from Deterministic Tool: ${deterministic.recommendedSupplier ? `${deterministic.recommendedSupplier.supplierId} (${deterministic.recommendedSupplier.grandTotalPaise} paise)` : 'NONE (null)'}`,
        'Authoritative Tool Calculations:',
        calcSummaryText,
        '',
        'Researcher Evidence:',
        JSON.stringify(extractionRes.data),
      ].join('\n'),
      schema: analysisJsonSchema,
      validator: analysisOutputSchema,
      signal,
      timeoutMs: remainingTimeoutMs(deadlineAtMs),
    });

    meta.attemptCount += analysisRes.attempts;
    meta.successfulCalls += 1;
    meta.actualModelUsed = analysisRes.modelUsed;
    meta.totalDurationMs = Date.now() - pipelineStartMs;
    if (analysisRes.executionMode === 'LIVE_GEMINI') {
      task.isLiveGemini = true;
      task.geminiNote = `Verified live Gemini inference (${analysisRes.modelUsed})`;
    }

    ensureNotHalted(task.id, signal, deadlineAtMs);

    // Record what LOGOS actually submitted (do not overwrite with orchestrator's choice!)
    task.recommendedSupplierId = analysisRes.data.recommendedSupplierId;

    const logosArtifact = signArtifact({
      taskId: task.id,
      agentId: logosAgent.id,
      stage: 'analysis',
      summary: analysisRes.data.recommendationHeadline,
      structuredData: analysisRes.data as unknown as Record<string, unknown>,
      evidenceRefs: analysisRes.data.evidenceRefs,
      modelUsed: analysisRes.modelUsed,
    });
    task.contributions.push(logosArtifact);

    transitionTask(
      task,
      'SUBMITTED',
      'LOGOS submitted signed analysis artifact for independent verification'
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
      `${verifierDiscovery.selectedAgentName} independently auditing artifacts, evidence, math, and constraints`
    );

    sendAndVerifyHermesMessage({
      task,
      senderId: orchestratorId,
      recipientId: verifierDiscovery.selectedAgentId,
      messageType: 'ANALYSIS_SUBMISSION',
      requiredScope: 'analysis.write',
      payload: {
        contributionId: logosArtifact.id,
        recommendedSupplierId: analysisRes.data.recommendedSupplierId,
        grandTotalPaise: analysisRes.data.grandTotalPaise,
        contentHash: logosArtifact.contentHash,
      },
    });

    // 7. Stage 3 — Independent Verifier inspects submitted artifacts against canonical sources
    const verifierAgent = nexoraDb.getAgentById(verifierDiscovery.selectedAgentId)!;
    const verificationJsonSchema = {
      type: 'object',
      properties: {
        auditSummary: { type: 'string' },
        verifiedArtifactIds: { type: 'array', items: { type: 'string' } },
        validatedEvidenceRefs: { type: 'array', items: { type: 'string' } },
        fabricatedClaimsDetected: { type: 'array', items: { type: 'string' } },
        verifiedStrengths: { type: 'array', items: { type: 'string' } },
      },
      required: [
        'auditSummary',
        'verifiedArtifactIds',
        'validatedEvidenceRefs',
        'fabricatedClaimsDetected',
        'verifiedStrengths',
      ],
    };

    const verifierRes = await provider.invokeStructured({
      stage: 'verification',
      systemInstruction: `You are ${verifierAgent.name}, an owner-independent verification auditor in NEXORA. Compare the submitted research artifact (${researcherArtifact.id}) and analysis artifact (${logosArtifact.id}) directly against the canonical synthetic supplier documents. Report any contradictions, invented refs, omitted fees, or fabricated claims honestly.`,
      input: [
        `Research Artifact ID: ${researcherArtifact.id}`,
        JSON.stringify(extractionRes.data),
        '',
        `Analysis Artifact ID: ${logosArtifact.id}`,
        JSON.stringify(analysisRes.data),
        '',
        'Canonical Synthetic Source Docs:',
        task.supplierSnapshot.map((s) => s.rawDocumentText).join('\n\n'),
      ].join('\n'),
      schema: verificationJsonSchema,
      validator: verificationOutputSchema,
      signal,
      timeoutMs: remainingTimeoutMs(deadlineAtMs),
    });

    meta.attemptCount += verifierRes.attempts;
    meta.successfulCalls += 1;
    meta.actualModelUsed = verifierRes.modelUsed;
    meta.totalDurationMs = Date.now() - pipelineStartMs;
    if (verifierRes.executionMode === 'LIVE_GEMINI') {
      task.isLiveGemini = true;
      task.geminiNote = `Verified live Gemini inference (${verifierRes.modelUsed})`;
    }

    ensureNotHalted(task.id, signal, deadlineAtMs);

    const verifierArtifact = signArtifact({
      taskId: task.id,
      agentId: verifierAgent.id,
      stage: 'verification',
      summary: verifierRes.data.auditSummary,
      structuredData: verifierRes.data as unknown as Record<string, unknown>,
      evidenceRefs: verifierRes.data.validatedEvidenceRefs,
      modelUsed: verifierRes.modelUsed,
    });
    task.contributions.push(verifierArtifact);

    // 8. Authoritative SHARED verification engine decides accept vs reject (FAIL-CLOSED!)
    const agentsById = new Map<string, AgentProfile>();
    for (const a of nexoraDb.listAgents(true)) {
      agentsById.set(a.id, a);
    }

    const authVerification = verifyTaskSubmission({
      task,
      requirements: task.requirements,
      suppliers: task.supplierSnapshot,
      agentsById,
      researchArtifact: researcherArtifact,
      analysisArtifact: logosArtifact,
      verifierArtifact,
      verifierAgent,
      orchestratorAgent: logosAgent,
      fabricatedClaimsDetected: verifierRes.data.fabricatedClaimsDetected,
      auditSummary: verifierRes.data.auditSummary,
    });

    task.verification = authVerification.verdict;
    task.executionMeta = meta;

    sendAndVerifyHermesMessage({
      task,
      senderId: verifierAgent.id,
      recipientId: orchestratorId,
      messageType: 'VERIFICATION_VERDICT',
      requiredScope: 'result.verify',
      payload: {
        accepted: authVerification.accepted,
        contributionId: verifierArtifact.id,
        failureCodes: authVerification.failureCodes,
        checksPassed: authVerification.invariants.filter((i) => i.passed).length,
        checksTotal: authVerification.invariants.length,
      },
    });

    ensureNotHalted(task.id, signal, deadlineAtMs);

    if (!authVerification.accepted) {
      const quarantinedId = authVerification.responsibleArtifactId ?? logosArtifact.id;
      task.quarantinedArtifactIds = [quarantinedId];
      for (const c of task.contributions) {
        if (c.id === quarantinedId) c.quarantined = true;
      }

      transitionTask(
        task,
        'REJECTED',
        `Authoritative verification rejected task: ${authVerification.failureCodes.join(', ')}`
      );

      // Apply attributable penalty ONLY to the responsible agent (never innocent collaborators)
      const guiltyId = authVerification.responsibleAgentId;
      if (guiltyId && guiltyId !== verifierAgent.id && agentsById.has(guiltyId)) {
        nexoraDb.applyReputationEvent({
          agentId: guiltyId,
          reviewerAgentId: verifierAgent.id,
          eventType: 'REJECTED_WORK_PENALTY',
          reason: `Verification rejected task ${task.id} [${authVerification.failureCodes.join(', ')}]: ${authVerification.discrepancies.join('; ')}`,
          taskId: task.id,
          evidenceRef: verifierArtifact.contentHash,
          requireReceiptForPositive: false,
        });
      }

      nexoraDb.logAudit({
        category: 'verification',
        severity: 'critical',
        actor: verifierAgent.name,
        summary: `Rejected task ${task.id} (${authVerification.failureCodes.join(', ')}) — no receipt, no rewards`,
        details: {
          taskId: task.id,
          quarantinedArtifactId: quarantinedId,
          responsibleAgentId: guiltyId,
          discrepancies: authVerification.discrepancies,
        },
      });

      transitionTask(
        task,
        'FAILED',
        'Task failed authoritative verification; no receipt issued and no positive reputation awarded'
      );
      return;
    }

    transitionTask(task, 'VERIFIED', `Verified by independent auditor ${verifierAgent.name}`);

    // 9. Issue cryptographically signed Proof of Collaboration Receipt (Project OMEGA)
    const trustAnchor = nexoraDb.getTrustAnchor();
    const receiptId = `rcpt_${randomUUID().slice(0, 12)}`;
    const taskInputHash = sha256Hex(
      canonicalJson({ requirements: task.requirements, suppliers: task.supplierSnapshot })
    );
    const finalResultHash = sha256Hex(
      canonicalJson({
        recommendedSupplierId: task.recommendedSupplierId,
        calculations: task.calculations,
        verdict: authVerification.verdict,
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
        checksPassed: authVerification.invariants.filter((i) => i.passed).length,
        checksTotal: authVerification.invariants.length,
        summary: authVerification.verdict.summary,
      },
      finalResultHash,
      recommendedSupplierId: task.recommendedSupplierId,
      recommendedGrandTotalPaise: authVerification.expectedGrandTotalPaise,
      reputationEventRefs: [],
      issuedAt: new Date().toISOString(),
      trustAnchorFingerprint: trustAnchor.fingerprint,
    };

    const initialReceipt = signProofReceipt(
      receiptPayload,
      trustAnchor.privateKeyPem,
      trustAnchor.publicKeyPem
    );
    nexoraDb.saveReceipt(initialReceipt);

    // 10. Apply evidence-based positive reputation (+5) with independent receipt checks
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

    receiptPayload.reputationEventRefs = repRefs;
    const finalReceipt = signProofReceipt(
      receiptPayload,
      trustAnchor.privateKeyPem,
      trustAnchor.publicKeyPem
    );
    nexoraDb.saveReceipt(finalReceipt);

    task.receiptId = receiptId;
    task.completedAt = new Date().toISOString();
    meta.totalDurationMs = Date.now() - pipelineStartMs;
    task.executionMeta = meta;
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
        executionMode: task.executionMode,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const category: ProviderFailureCategory =
      err instanceof ModelProviderError
        ? err.category
        : signal.aborted || /cancelled/i.test(message)
          ? 'CANCELLED'
          : /Emergency Stop/i.test(message)
            ? 'EMERGENCY_STOP'
            : 'PROVIDER_ERROR';

    meta.failureCategory = category;
    meta.totalDurationMs = Date.now() - pipelineStartMs;
    task.executionMeta = meta;
    task.failureCategory = category;

    const current = nexoraDb.getTaskById(task.id);
    if (current && current.state === 'CANCELLED') {
      return;
    }
    if (category === 'CANCELLED' || category === 'EMERGENCY_STOP' || signal.aborted) {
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

    // Provider availability / timeout / schema errors fail honestly WITHOUT penalizing agents
    task.errorMessage = message;
    task.state = 'FAILED';
    task.stateHistory.push({
      state: 'FAILED',
      timestamp: new Date().toISOString(),
      note: `[${category}] ${message}`,
    });
    task.updatedAt = new Date().toISOString();
    nexoraDb.saveTask(task);
    nexoraDb.logAudit({
      category: 'task',
      severity: 'critical',
      actor: 'NEXORA-AEGON',
      summary: `Task ${task.id} failed [${category}] (no agent penalty applied): ${message}`,
      details: { taskId: task.id, failureCategory: category, error: message },
    });
  } finally {
    activeControllers.delete(task.id);
  }
}
