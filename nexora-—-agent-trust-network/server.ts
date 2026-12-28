import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
dotenv.config();
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  canonicalJson,
  discoverCollaborators,
  evaluateSuppliers,
} from './src/shared/domain';
import type {
  Capability,
  NetworkControlState,
  OperatorAuthStatus,
  PermissionScope,
  PortableVerificationBundle,
  ProofOfCollaborationReceipt,
  SupplierQuotation,
} from './src/shared/types';
import {
  runFalseProphetAttack,
  runImpostorAttack,
  runPhantomSwarmAttack,
} from './src/server/attacks';
import {
  computeReputationEventDigest,
  sha256Hex,
  verifyProofReceipt,
} from './src/server/crypto';
import {
  nexoraDb,
  SupplierValidationError,
  validateSupplierBatch,
} from './src/server/db';
import {
  DEFAULT_PROCUREMENT_REQUIREMENTS,
  DEFAULT_SUPPLIER_QUOTATIONS,
} from './src/server/fixtures';
import {
  createDeterministicDemoProvider,
  getGeminiModelName,
  isGeminiConfigured,
} from './src/server/gemini';
import {
  abortAllActiveTasks,
  cancelActiveTaskExecution,
  getActiveTaskIds,
  runCollaborationTask,
} from './src/server/orchestrator';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '512kb' }));

// Trust proxy ONLY when explicitly configured (prevents spoofed X-Forwarded-For rate-limit bypass)
const trustProxyFlag = process.env.NEXORA_TRUST_PROXY?.trim().toLowerCase();
if (trustProxyFlag === '1' || trustProxyFlag === 'true') {
  app.set('trust proxy', 1);
} else {
  app.set('trust proxy', false);
}

const requirementsSchema = z.object({
  title: z.string().min(3).max(160),
  institutionName: z.string().min(2).max(120),
  quantity: z.number().int().min(1).max(1000),
  maxBudgetRupees: z.number().positive().max(100_000_000),
  minRamGb: z.number().int().min(4).max(128),
  minStorageGb: z.number().int().min(128).max(8192),
  requireSsd: z.boolean(),
  minWarrantyMonths: z.number().int().min(0).max(120),
  maxDeliveryDays: z.number().int().min(1).max(180),
  requiredProcessorHint: z.string().max(120),
});

const supplierSchema = z.object({
  id: z.string().min(1).max(60),
  supplierName: z.string().min(2).max(120),
  documentRef: z.string().min(2).max(60),
  rawDocumentText: z.string().min(10).max(8000),
  modelName: z.string().min(1).max(120),
  processor: z.string().min(1).max(120),
  ramGb: z.number().int().min(2).max(256),
  storageGb: z.number().int().min(64).max(16384),
  storageType: z.enum(['NVMe SSD', 'SATA SSD', 'HDD']),
  warrantyMonths: z.number().int().min(0).max(120),
  unitPriceRupees: z.number().positive().max(10_000_000),
  gstPercent: z.number().min(0).max(50),
  deliveryChargeRupees: z.number().min(0).max(5_000_000),
  setupFeeRupees: z.number().min(0).max(5_000_000),
  advertisedPriceExcludesCharges: z.boolean(),
  deliveryDays: z.number().int().min(1).max(365),
  eligibleVendor: z.boolean(),
  notes: z.string().max(500),
  isSynthetic: z.literal(true).default(true),
});

const discoverySchema = z.object({
  requestorAgentId: z.string().min(1),
  requiredCapabilities: z.array(z.string()).min(1),
  requiredScopes: z.array(z.string()).min(1),
  taskCategory: z.string().optional(),
  requireOwnerIndependenceFrom: z.array(z.string()).optional(),
  minimumReputation: z.number().min(0).max(100).optional(),
});

const operatorBootstrapSchema = z.object({
  passcode: z.string().min(8).max(128),
  label: z.string().min(2).max(60).optional(),
});

const operatorLoginSchema = z.object({
  passcode: z.string().min(1).max(128),
});

const AUTH_RATE_WINDOW_MS = 60_000;
const AUTH_RATE_MAX_ATTEMPTS = 10;
const MAX_RATE_LIMIT_ENTRIES = 500;
const authAttemptsByIp = new Map<string, { count: number; resetAt: number }>();

function isLoopbackAddress(remoteAddress: string | undefined): boolean {
  if (!remoteAddress) return false;
  return (
    remoteAddress === '127.0.0.1' ||
    remoteAddress === '::1' ||
    remoteAddress === '::ffff:127.0.0.1'
  );
}

function checkAuthRateLimit(req: Request, res: Response, next: NextFunction): void {
  // Use unspoofable socket IP when trust proxy is not explicitly enabled
  const useTrustedProxy =
    process.env.NEXORA_TRUST_PROXY?.trim().toLowerCase() === '1' ||
    process.env.NEXORA_TRUST_PROXY?.trim().toLowerCase() === 'true';
  const key = (useTrustedProxy ? req.ip : req.socket.remoteAddress) || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  for (const [k, v] of authAttemptsByIp.entries()) {
    if (now >= v.resetAt) authAttemptsByIp.delete(k);
  }
  while (authAttemptsByIp.size >= MAX_RATE_LIMIT_ENTRIES && !authAttemptsByIp.has(key)) {
    const oldest = authAttemptsByIp.keys().next().value;
    if (oldest === undefined) break;
    authAttemptsByIp.delete(oldest);
  }
  const entry = authAttemptsByIp.get(key);
  if (!entry || now >= entry.resetAt) {
    authAttemptsByIp.set(key, { count: 1, resetAt: now + AUTH_RATE_WINDOW_MS });
    next();
    return;
  }
  if (entry.count >= AUTH_RATE_MAX_ATTEMPTS) {
    const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    res.setHeader('Retry-After', String(retryAfterSec));
    res.status(429).json({
      error: `Too many authentication attempts. Try again in ${retryAfterSec}s.`,
    });
    return;
  }
  entry.count += 1;
  next();
}

function requireSyntheticAttackLab(req: Request, res: Response, next: NextFunction): void {
  const labFlag = process.env.NEXORA_ENABLE_ATTACK_LAB?.trim().toLowerCase();
  if (labFlag === 'false') {
    res.status(403).json({
      error: 'Synthetic attack laboratory is disabled by NEXORA_ENABLE_ATTACK_LAB=false.',
    });
    return;
  }
  const isLoopback = isLoopbackAddress(req.socket.remoteAddress);
  if (!isLoopback && labFlag !== 'true') {
    res.status(403).json({
      error:
        'Synthetic attack laboratory is restricted to loopback requests unless NEXORA_ENABLE_ATTACK_LAB=true.',
    });
    return;
  }
  if (nexoraDb.getConfig('emergency_stop') === 'true') {
    res.status(409).json({
      error: 'Emergency Stop is active. Attack laboratory execution is blocked until operator resumes.',
    });
    return;
  }
  if (nexoraDb.getConfig('network_paused') === 'true') {
    res.status(409).json({
      error: 'Network is paused. Attack laboratory execution is blocked until operator resumes.',
    });
    return;
  }
  next();
}

const agentStatusSchema = z.object({
  status: z.enum(['active', 'suspended', 'revoked']),
  reason: z.string().min(3).max(240),
});

function buildNetworkState(): NetworkControlState {
  const anchor = nexoraDb.getTrustAnchor();
  return {
    paused: nexoraDb.getConfig('network_paused') === 'true',
    emergencyStop: nexoraDb.getConfig('emergency_stop') === 'true',
    activeReason: nexoraDb.getConfig('control_reason'),
    activeTaskIds: getActiveTaskIds(),
    lastOperatorActionAt: nexoraDb.getConfig('last_operator_action_at'),
    lastOperatorActor: nexoraDb.getConfig('last_operator_actor'),
    geminiConfigured: isGeminiConfigured(),
    geminiModel: getGeminiModelName(),
    persistenceMode: 'sqlite_persistent',
    trustAnchorFingerprint: anchor.fingerprint,
    trustAnchorPublicKeyPem: anchor.publicKeyPem,
  };
}

function getOperatorStatus(req: Request): OperatorAuthStatus {
  const session = nexoraDb.validateOperatorToken(req.headers.authorization);
  const envConfigured = nexoraDb.isEnvPasscodeConfigured();
  const claimed = nexoraDb.isLocalCredentialClaimed();
  return {
    passcodeEnvConfigured: envConfigured,
    localCredentialClaimed: claimed,
    requiresBootstrap: !envConfigured && !claimed,
    authenticated: Boolean(session),
    operatorLabel: session?.label ?? null,
  };
}

function requireOperator(req: Request, res: Response, next: NextFunction): void {
  const session = nexoraDb.validateOperatorToken(req.headers.authorization);
  if (!session) {
    res.status(401).json({
      error: 'Operator authentication required. Sign in inside Audit & Controls to perform privileged actions.',
    });
    return;
  }
  (req as Request & { operatorLabel?: string }).operatorLabel = session.label;
  next();
}

// --- Real-time SSE Event Stream ---
app.get('/api/events/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, at: new Date().toISOString() })}\n\n`);

  const unsubscribe = nexoraDb.subscribe((event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  });

  const keepAlive = setInterval(() => {
    res.write(': ping\n\n');
  }, 20_000);

  req.on('close', () => {
    clearInterval(keepAlive);
    unsubscribe();
  });
});

// --- Bootstrap snapshot ---
app.get('/api/state', (req, res) => {
  res.json({
    network: buildNetworkState(),
    operator: getOperatorStatus(req),
    owners: nexoraDb.listOwners(),
    agents: nexoraDb.listAgents(true),
    suppliers: nexoraDb.listSuppliers(),
    defaultRequirements: DEFAULT_PROCUREMENT_REQUIREMENTS,
    tasks: nexoraDb.listTasks(25),
    receipts: nexoraDb.listReceipts(25),
    reputationEvents: nexoraDb.listReputationEvents(undefined, 80),
    attackRuns: nexoraDb.listAttackRuns(30),
    latestAttacks: nexoraDb.getLatestAttackByKey(),
    auditEvents: nexoraDb.listAuditEvents(120),
  });
});

// --- Health check ---
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, geminiConfigured: isGeminiConfigured(), model: getGeminiModelName() });
});

// --- Operator Auth ---
app.get('/api/auth/operator/status', (req, res) => {
  res.json(getOperatorStatus(req));
});

app.post('/api/auth/operator/bootstrap', checkAuthRateLimit, async (req, res) => {
  const allowRemote = process.env.NEXORA_ALLOW_REMOTE_BOOTSTRAP?.trim().toLowerCase() === 'true';
  if (!isLoopbackAddress(req.socket.remoteAddress) && !allowRemote) {
    res.status(403).json({
      error:
        'Operator bootstrap is restricted to local loopback connections. Set OPERATOR_PASSCODE in the environment for remote deployments.',
    });
    return;
  }
  const parsed = operatorBootstrapSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide a passcode of at least 8 characters.' });
    return;
  }
  try {
    const label = parsed.data.label?.trim() || 'Human Operator';
    const token = await nexoraDb.bootstrapOperator(parsed.data.passcode, label);
    res.json({ token, label, status: getOperatorStatus(req) });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'Bootstrap failed' });
  }
});

app.post('/api/auth/operator/login', checkAuthRateLimit, async (req, res) => {
  const parsed = operatorLoginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid passcode format.' });
    return;
  }
  const auth = await nexoraDb.authenticateOperator(parsed.data.passcode);
  if (!auth) {
    res.status(401).json({ error: 'Invalid operator passcode.' });
    return;
  }
  res.json({ token: auth.token, label: auth.label });
});

app.post('/api/auth/operator/logout', (req, res) => {
  nexoraDb.revokeOperatorToken(req.headers.authorization);
  res.json({ ok: true });
});

// --- Owners & Agents ---
app.get('/api/agents', (_req, res) => {
  res.json({
    owners: nexoraDb.listOwners(),
    agents: nexoraDb.listAgents(true),
  });
});

app.get('/api/agents/:id/reputation', (req, res) => {
  res.json({
    events: nexoraDb.listReputationEvents(req.params.id, 100),
  });
});

app.post('/api/agents/:id/status', requireOperator, (req, res) => {
  const parsed = agentStatusSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid status update payload.', details: parsed.error.flatten() });
    return;
  }
  const actor = (req as Request & { operatorLabel?: string }).operatorLabel ?? 'Operator';
  try {
    const agent = nexoraDb.updateAgentStatus(
      req.params.id,
      parsed.data.status,
      actor,
      parsed.data.reason
    );
    nexoraDb.setConfig('last_operator_action_at', new Date().toISOString());
    nexoraDb.setConfig('last_operator_actor', actor);
    nexoraDb.emit('network_updated', buildNetworkState());
    res.json({ agent, network: buildNetworkState() });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Agent not found';
    res.status(msg.includes('permanently revoked') ? 409 : 404).json({ error: msg });
  }
});

// --- Dynamic Capability Discovery Preview ---
app.post('/api/discovery/query', (req, res) => {
  const parsed = discoverySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid discovery query', details: parsed.error.flatten() });
    return;
  }
  const agents = nexoraDb.listAgents(true);
  const result = discoverCollaborators(agents, {
    requestorAgentId: parsed.data.requestorAgentId,
    requiredCapabilities: parsed.data.requiredCapabilities as Capability[],
    requiredScopes: parsed.data.requiredScopes as PermissionScope[],
    taskCategory: parsed.data.taskCategory,
    requireOwnerIndependenceFrom: parsed.data.requireOwnerIndependenceFrom,
    minimumReputation: parsed.data.minimumReputation,
  });
  res.json(result);
});

// --- Suppliers (editable synthetic procurement inputs) ---
app.get('/api/suppliers', (_req, res) => {
  res.json({
    suppliers: nexoraDb.listSuppliers(),
    defaultRequirements: DEFAULT_PROCUREMENT_REQUIREMENTS,
  });
});

app.put('/api/suppliers', requireOperator, (req, res) => {
  const parsed = z.object({ suppliers: z.array(supplierSchema).min(1).max(12) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid supplier quotation payload', details: parsed.error.flatten() });
    return;
  }
  const sanitized: SupplierQuotation[] = parsed.data.suppliers.map((s) => ({
    ...s,
    id: s.id.trim(),
    documentRef: s.documentRef.trim(),
    isSynthetic: true,
  }));
  try {
    validateSupplierBatch(sanitized);
    nexoraDb.saveSuppliers(sanitized);
  } catch (err) {
    if (err instanceof SupplierValidationError) {
      res.status(err.statusCode).json({ error: err.message, details: err.details });
      return;
    }
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save suppliers' });
    return;
  }
  const actor = (req as Request & { operatorLabel?: string }).operatorLabel ?? 'Operator';
  nexoraDb.logAudit({
    category: 'task',
    severity: 'info',
    actor,
    summary: `Updated ${sanitized.length} synthetic supplier quotation(s)`,
    details: { suppliers: sanitized.map((s) => s.supplierName) },
  });
  res.json({ suppliers: nexoraDb.listSuppliers() });
});

app.post('/api/suppliers/reset', requireOperator, (req, res) => {
  const actor = (req as Request & { operatorLabel?: string }).operatorLabel ?? 'Operator';
  nexoraDb.saveSuppliers(DEFAULT_SUPPLIER_QUOTATIONS);
  nexoraDb.logAudit({
    category: 'operator',
    severity: 'info',
    actor,
    summary: 'Reset synthetic supplier quotations to defaults',
    details: { count: DEFAULT_SUPPLIER_QUOTATIONS.length },
  });
  res.json({
    suppliers: nexoraDb.listSuppliers(),
    defaultRequirements: DEFAULT_PROCUREMENT_REQUIREMENTS,
  });
});

app.post('/api/procurement/calculate', (req, res) => {
  const parsed = z
    .object({
      requirements: requirementsSchema,
      suppliers: z.array(supplierSchema).min(1),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid calculation input', details: parsed.error.flatten() });
    return;
  }
  res.json(evaluateSuppliers(parsed.data.suppliers, parsed.data.requirements));
});

// --- Tasks (Project AEGON + TRINITY) ---
app.get('/api/tasks', (_req, res) => {
  res.json({ tasks: nexoraDb.listTasks(30) });
});

app.get('/api/tasks/:id', (req, res) => {
  const task = nexoraDb.getTaskById(req.params.id);
  if (!task) {
    res.status(404).json({ error: 'Task not found' });
    return;
  }
  res.json({ task });
});

app.post('/api/tasks/run', requireOperator, async (req, res) => {
  // Check Emergency Stop & Pause FIRST before any validation or state mutation!
  if (nexoraDb.getConfig('emergency_stop') === 'true') {
    res.status(409).json({
      error:
        'Cannot launch task while Global Emergency Stop is active. Resume the network in Audit & Controls first.',
    });
    return;
  }
  if (nexoraDb.getConfig('network_paused') === 'true') {
    res.status(409).json({
      error:
        'Cannot launch task while the network is paused. Resume the network in Audit & Controls first.',
    });
    return;
  }

  const parsed = z
    .object({
      requirements: requirementsSchema.optional(),
      suppliers: z.array(supplierSchema).min(1).max(12).optional(),
      executionMode: z.enum(['LIVE_GEMINI', 'DETERMINISTIC_DEMO']).optional(),
    })
    .safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid task parameters', details: parsed.error.flatten() });
    return;
  }

  const requirements = parsed.data.requirements ?? DEFAULT_PROCUREMENT_REQUIREMENTS;
  const suppliers = parsed.data.suppliers
    ? parsed.data.suppliers.map((s) => ({
        ...s,
        id: s.id.trim(),
        documentRef: s.documentRef.trim(),
        isSynthetic: true as const,
      }))
    : nexoraDb.listSuppliers();

  if (parsed.data.suppliers) {
    try {
      validateSupplierBatch(suppliers);
    } catch (err) {
      if (err instanceof SupplierValidationError) {
        res.status(err.statusCode).json({ error: err.message, details: err.details });
        return;
      }
      res.status(500).json({ error: err instanceof Error ? err.message : 'Invalid supplier batch' });
      return;
    }
  }

  const mode = parsed.data.executionMode ?? 'LIVE_GEMINI';
  const provider =
    mode === 'DETERMINISTIC_DEMO'
      ? createDeterministicDemoProvider({ requirements, suppliers })
      : undefined;

  try {
    const task = await runCollaborationTask({
      requirements,
      suppliers,
      ownerUser: 'Dumroo Hackathon Judge (Synthetic Test Account)',
      provider,
    });
    res.status(202).json({ task });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to launch task' });
  }
});

app.post('/api/tasks/:id/cancel', requireOperator, (req, res) => {
  const actor = (req as Request & { operatorLabel?: string }).operatorLabel ?? 'Operator';
  const reason =
    typeof req.body?.reason === 'string' && req.body.reason.trim()
      ? req.body.reason.trim()
      : `Cancelled by ${actor}`;
  const cancelled = cancelActiveTaskExecution(req.params.id, reason);
  nexoraDb.setConfig('last_operator_action_at', new Date().toISOString());
  nexoraDb.setConfig('last_operator_actor', actor);
  nexoraDb.emit('network_updated', buildNetworkState());
  res.json({ cancelled, task: nexoraDb.getTaskById(req.params.id), network: buildNetworkState() });
});

// --- Proof of Collaboration Receipts (Project OMEGA) ---
app.get('/api/receipts', (_req, res) => {
  res.json({
    receipts: nexoraDb.listReceipts(30),
    trustAnchorFingerprint: nexoraDb.getTrustAnchor().fingerprint,
    trustAnchorPublicKeyPem: nexoraDb.getTrustAnchor().publicKeyPem,
  });
});

app.get('/api/trust-anchor/public-key', (_req, res) => {
  const anchor = nexoraDb.getTrustAnchor();
  res.json({
    fingerprint: anchor.fingerprint,
    publicKeyPem: anchor.publicKeyPem,
  });
});

app.get('/api/receipts/:id/bundle', (req, res) => {
  const receipt = nexoraDb.getReceiptById(req.params.id);
  if (!receipt) {
    res.status(404).json({ error: 'Receipt not found' });
    return;
  }
  const task = nexoraDb.getTaskById(receipt.payload.taskId);
  if (!task) {
    res.status(404).json({ error: 'Associated task record not found' });
    return;
  }
  const repEvents = nexoraDb
    .listReputationEvents(undefined, 500)
    .filter((e) => receipt.payload.reputationEventRefs.includes(e.id));

  const bundle: PortableVerificationBundle = {
    bundleVersion: 'nexora.omega.bundle.v1',
    receipt,
    taskInput: {
      taskId: task.id,
      requirements: task.requirements,
      suppliers: task.supplierSnapshot,
    },
    contributions: task.contributions,
    verdict: task.verification,
    finalResult: {
      recommendedSupplierId: task.recommendedSupplierId,
      calculations: task.calculations,
    },
    reputationEvents: repEvents,
    trustAnchorFingerprint: nexoraDb.getTrustAnchor().fingerprint,
    exportedAt: new Date().toISOString(),
  };
  res.json(bundle);
});

app.post('/api/receipts/verify', (req, res) => {
  const body = req.body as { receipt?: ProofOfCollaborationReceipt };
  if (!body || typeof body !== 'object' || !body.receipt || typeof body.receipt !== 'object') {
    res.status(400).json({ error: 'Provide a JSON Proof of Collaboration receipt to verify.' });
    return;
  }

  const anchor = nexoraDb.getTrustAnchor();
  const receipt = body.receipt;
  const taskId =
    receipt.payload && typeof receipt.payload === 'object' && typeof receipt.payload.taskId === 'string'
      ? receipt.payload.taskId
      : undefined;
  const storedTask = taskId ? nexoraDb.getTaskById(taskId) : null;

  const knownTaskInputHash = storedTask
    ? sha256Hex(
        canonicalJson({
          requirements: storedTask.requirements,
          suppliers: storedTask.supplierSnapshot,
        })
      )
    : undefined;

  const knownContributionHashes = storedTask
    ? new Map(storedTask.contributions.map((c) => [c.id, c.contentHash]))
    : undefined;

  const knownEvidenceHashes = storedTask
    ? new Map(
        storedTask.supplierSnapshot.map((s) => [s.documentRef, sha256Hex(s.rawDocumentText)])
      )
    : undefined;

  const knownFinalResultHash =
    storedTask && storedTask.verification
      ? sha256Hex(
          canonicalJson({
            recommendedSupplierId: storedTask.recommendedSupplierId,
            calculations: storedTask.calculations,
            verdict: storedTask.verification,
          })
        )
      : undefined;

  const matchingRepEvents = storedTask
    ? nexoraDb
        .listReputationEvents(undefined, 500)
        .filter((e) => e.taskId === storedTask.id && e.accepted)
    : [];

  const knownReputationEventIds = storedTask
    ? new Set(matchingRepEvents.map((e) => e.id))
    : undefined;

  const knownReputationEventDigests = storedTask
    ? new Map(matchingRepEvents.map((e) => [e.id, computeReputationEventDigest(e)]))
    : undefined;

  const report = verifyProofReceipt({
    receipt,
    pinnedTrustAnchorPublicKeyPem: anchor.publicKeyPem,
    pinnedTrustAnchorFingerprint: anchor.fingerprint,
    knownTaskInputHash,
    knownContributionHashes,
    knownEvidenceHashes,
    knownFinalResultHash,
    knownReputationEventIds,
    knownReputationEventDigests,
    suppliedTaskId: storedTask?.id,
    suppliedContributions: storedTask?.contributions,
  });

  res.status(report.overallValid ? 200 : 400).json(report);
});

// --- Adversarial Security Laboratory (Project LOKI) ---
app.get('/api/attacks', (_req, res) => {
  res.json({
    runs: nexoraDb.listAttackRuns(30),
    latest: nexoraDb.getLatestAttackByKey(),
  });
});

app.post('/api/attacks/:key/run', requireOperator, requireSyntheticAttackLab, (req, res) => {
  const key = req.params.key;
  const actor = (req as Request & { operatorLabel?: string }).operatorLabel ?? 'Operator';
  try {
    let result;
    if (key === 'impostor') {
      result = runImpostorAttack();
    } else if (key === 'phantom_swarm') {
      result = runPhantomSwarmAttack();
    } else if (key === 'false_prophet') {
      result = runFalseProphetAttack();
    } else if (key === 'all') {
      const r1 = runImpostorAttack();
      const r2 = runPhantomSwarmAttack();
      const r3 = runFalseProphetAttack();
      nexoraDb.logAudit({
        category: 'security',
        severity: 'warning',
        actor,
        summary: 'Executed all 3 synthetic attack scenarios in isolated laboratory mode',
        details: { scenarios: ['impostor', 'phantom_swarm', 'false_prophet'] },
      });
      res.json({
        results: [r1, r2, r3],
        agents: nexoraDb.listAgents(true),
        reputationEvents: nexoraDb.listReputationEvents(undefined, 80),
        latest: nexoraDb.getLatestAttackByKey(),
      });
      return;
    } else {
      res.status(400).json({ error: `Unknown attack scenario "${key}"` });
      return;
    }
    nexoraDb.logAudit({
      category: 'security',
      severity: 'warning',
      actor,
      summary: `Executed synthetic attack scenario "${key}" in isolated laboratory mode`,
      details: { scenario: key, status: result.status },
    });
    res.json({
      result,
      agents: nexoraDb.listAgents(true),
      reputationEvents: nexoraDb.listReputationEvents(undefined, 80),
      latest: nexoraDb.getLatestAttackByKey(),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Attack execution failed' });
  }
});

// --- Reputation & Audit ---
app.get('/api/reputation', (_req, res) => {
  res.json({ events: nexoraDb.listReputationEvents(undefined, 100) });
});

app.get('/api/audit', (_req, res) => {
  res.json({ events: nexoraDb.listAuditEvents(150) });
});

// --- Human Sovereignty Controls (Project THOR) ---
app.post('/api/operator/emergency-stop', requireOperator, (req, res) => {
  const actor = (req as Request & { operatorLabel?: string }).operatorLabel ?? 'Operator';
  const reason =
    typeof req.body?.reason === 'string' && req.body.reason.trim()
      ? req.body.reason.trim()
      : 'Emergency Stop activated by human operator';

  nexoraDb.setConfig('emergency_stop', 'true');
  nexoraDb.setConfig('network_paused', 'true');
  nexoraDb.setConfig('control_reason', reason);
  nexoraDb.setConfig('last_operator_action_at', new Date().toISOString());
  nexoraDb.setConfig('last_operator_actor', actor);

  const cancelledTaskIds = abortAllActiveTasks(reason);
  nexoraDb.logAudit({
    category: 'operator',
    severity: 'critical',
    actor,
    summary: `GLOBAL EMERGENCY STOP activated (${cancelledTaskIds.length} active task(s) aborted)`,
    details: { reason, cancelledTaskIds },
  });

  const network = buildNetworkState();
  nexoraDb.emit('network_updated', network);
  res.json({ network, cancelledTaskIds });
});

app.post('/api/operator/pause', requireOperator, (req, res) => {
  const actor = (req as Request & { operatorLabel?: string }).operatorLabel ?? 'Operator';
  const reason =
    typeof req.body?.reason === 'string' && req.body.reason.trim()
      ? req.body.reason.trim()
      : 'Network paused for operator inspection';
  nexoraDb.setConfig('network_paused', 'true');
  nexoraDb.setConfig('control_reason', reason);
  nexoraDb.setConfig('last_operator_action_at', new Date().toISOString());
  nexoraDb.setConfig('last_operator_actor', actor);
  nexoraDb.logAudit({
    category: 'operator',
    severity: 'warning',
    actor,
    summary: 'Network paused — new task assignments halted',
    details: { reason },
  });
  const network = buildNetworkState();
  nexoraDb.emit('network_updated', network);
  res.json({ network });
});

app.post('/api/operator/resume', requireOperator, (req, res) => {
  const actor = (req as Request & { operatorLabel?: string }).operatorLabel ?? 'Operator';
  nexoraDb.setConfig('emergency_stop', 'false');
  nexoraDb.setConfig('network_paused', 'false');
  nexoraDb.setConfig('control_reason', '');
  nexoraDb.setConfig('last_operator_action_at', new Date().toISOString());
  nexoraDb.setConfig('last_operator_actor', actor);
  nexoraDb.logAudit({
    category: 'operator',
    severity: 'info',
    actor,
    summary: 'Network resumed by operator; new tasks permitted',
    details: {},
  });
  const network = buildNetworkState();
  nexoraDb.emit('network_updated', network);
  res.json({ network });
});

// Fallback 404 for unknown API paths
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found' });
});

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST?.trim() || '127.0.0.1';

async function start() {
  // Reconcile any interrupted active tasks from prior server sessions on startup
  nexoraDb.reconcileInterruptedTasks();

  const distDir = path.resolve(process.cwd(), 'dist');
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(path.join(distDir, 'index.html'));

  if (isProd) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, HOST, () => {
    console.log(`NEXORA Trust Network server listening on http://${HOST}:${PORT}`);
  });
}

start().catch((err) => {
  console.error('Failed to start NEXORA server:', err);
  process.exit(1);
});
