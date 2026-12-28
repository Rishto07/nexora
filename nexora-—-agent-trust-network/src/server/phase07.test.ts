import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { PortableVerificationBundle, SignedEnvelope, TaskRecord } from '../shared/types';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-p07-'));
process.env.NEXORA_DATA_DIR = dataDir;

const { nexoraDb } = await import('./db');
const {
  createSignedEnvelope,
  signProofReceipt,
  verifyProofReceipt,
} = await import('./crypto');
const { acceptSignedMessage } = await import('./messaging');
const { isGeminiConfigured, isPlaceholderApiKey } = await import('./gemini');
const { runPhantomSwarmAttack } = await import('./attacks');
const {
  DEFAULT_PROCUREMENT_REQUIREMENTS,
  DEFAULT_SUPPLIER_QUOTATIONS,
} = await import('./fixtures');
const { evaluateSuppliers } = await import('../shared/domain');
const { finalizeVerifiedTask } = await import('./finalization');
const { signArtifact } = await import('./orchestrator');

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('Failed to get free port'));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function waitForHealth(baseUrl: string, timeoutMs = 15_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/health`);
}

test('SENTINEL 1: Phantom Swarm isolation does NOT contaminate ordinary agent reputations', () => {
  const before = new Map(
    ['ATLAS', 'ORION', 'LOGOS', 'AEGIS', 'VERA'].map((name) => [
      name,
      nexoraDb.getAgentByName(name)!.reputation,
    ])
  );
  const ps = runPhantomSwarmAttack();
  assert.equal(ps.status, 'PASS');
  assert.equal(ps.subTests.length, 8);
  assert.ok(ps.subTests.every((t) => t.blocked));

  for (const [name, score] of before.entries()) {
    assert.equal(
      nexoraDb.getAgentByName(name)!.reputation,
      score,
      `Phantom Swarm MUST NOT contaminate legitimate agent ${name} reputation`
    );
  }
});

test('SENTINEL 2: All 4 independently discovered receipt bundle tamper cases return INVALID (exit 1)', () => {
  const anchor = nexoraDb.getTrustAnchor();
  const logos = nexoraDb.getAgentByName('LOGOS')!;
  const researcher = nexoraDb.getAgentByName('ATLAS')!;
  const verifier = nexoraDb.getAgentByName('AEGIS')!;
  const req = {
    ...DEFAULT_PROCUREMENT_REQUIREMENTS,
    title: `Phase07 Tamper Regression ${randomUUID().slice(0, 6)}`,
  };
  const suppliers = structuredClone(DEFAULT_SUPPLIER_QUOTATIONS);
  const truth = evaluateSuppliers(suppliers, req);
  const now = new Date().toISOString();
  const taskId = `tsk_p07_${randomUUID().slice(0, 8)}`;

  const rArt = signArtifact({
    taskId,
    agentId: researcher.id,
    stage: 'extraction',
    summary: 'Original extraction summary',
    structuredData: { verified: true, count: suppliers.length },
    evidenceRefs: suppliers.map((s) => s.documentRef),
    modelUsed: 'deterministic-demo',
  });
  const vArt = signArtifact({
    taskId,
    agentId: verifier.id,
    stage: 'verification',
    summary: 'Original verification summary',
    structuredData: { accepted: true },
    evidenceRefs: suppliers.map((s) => s.documentRef),
    modelUsed: 'deterministic-demo',
  });

  const task: TaskRecord = {
    id: taskId,
    title: req.title,
    state: 'VERIFYING',
    stateHistory: [{ state: 'VERIFYING', timestamp: now, note: 'Ready' }],
    ownerUser: 'Phase07 Test',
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
      summary: 'Verified',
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
    geminiNote: 'DETERMINISTIC_DEMO',
    executionMode: 'DETERMINISTIC_DEMO',
    failureCategory: null,
    quarantinedArtifactIds: [],
  };
  nexoraDb.saveTask(task);

  const fin = finalizeVerifiedTask({
    taskId,
    verdict: task.verification!,
    expectedGrandTotalPaise: truth.recommendedSupplier?.grandTotalPaise ?? null,
    orchestratorAgent: logos,
    researcherAgent: researcher,
    verifierAgent: verifier,
    verifierArtifact: vArt,
    researcherArtifact: rArt,
    farmingWindowMs: 0,
  });

  const bundle: PortableVerificationBundle = {
    bundleVersion: 'nexora.omega.bundle.v1',
    receipt: fin.receipt,
    taskInput: { taskId, requirements: req, suppliers },
    contributions: [rArt, vArt],
    verdict: task.verification!,
    finalResult: {
      recommendedSupplierId: task.recommendedSupplierId,
      calculations: truth.calculations,
    },
    reputationEvents: fin.reputationEvents,
    trustAnchorFingerprint: anchor.fingerprint,
    exportedAt: new Date().toISOString(),
  };

  const keyPath = path.join(dataDir, 'p07-anchor.pub.pem');
  const validPath = path.join(dataDir, 'p07-valid.json');
  fs.writeFileSync(keyPath, anchor.publicKeyPem);
  fs.writeFileSync(validPath, JSON.stringify(bundle));

  const runCli = (filePath: string) =>
    execFileSync(
      process.execPath,
      ['--import', 'tsx', 'scripts/verify-receipt.ts', filePath, keyPath],
      { cwd: process.cwd(), encoding: 'utf8' }
    );

  // Original valid bundle -> exit 0, FULLY_VERIFIED
  const okReport = JSON.parse(runCli(validPath));
  assert.equal(okReport.overallValid, true);
  assert.equal(okReport.verificationLevel, 'FULLY_VERIFIED');

  // A: Modified contribution summary
  const tSummary = structuredClone(bundle);
  tSummary.contributions[0].summary = 'Tampered summary text';
  fs.writeFileSync(path.join(dataDir, 't-summary.json'), JSON.stringify(tSummary));
  assert.throws(() => runCli(path.join(dataDir, 't-summary.json')));

  // B: Modified contribution structuredData
  const tStruct = structuredClone(bundle);
  tStruct.contributions[0].structuredData = { verified: false, injected: true };
  fs.writeFileSync(path.join(dataDir, 't-struct.json'), JSON.stringify(tStruct));
  assert.throws(() => runCli(path.join(dataDir, 't-struct.json')));

  // C: Modified reputation event delta to 999
  const tDelta = structuredClone(bundle);
  tDelta.reputationEvents[0].delta = 999;
  fs.writeFileSync(path.join(dataDir, 't-delta.json'), JSON.stringify(tDelta));
  assert.throws(() => runCli(path.join(dataDir, 't-delta.json')));

  // D: Modified exported taskInput.taskId
  const tTaskId = structuredClone(bundle);
  tTaskId.taskInput.taskId = 'tsk_replaced_evil';
  fs.writeFileSync(path.join(dataDir, 't-taskid.json'), JSON.stringify(tTaskId));
  assert.throws(() => runCli(path.join(dataDir, 't-taskid.json')));

  // Legacy receipt without reputationEventDigests MUST NOT receive FULLY_VERIFIED
  const legacyPayload = structuredClone(fin.receipt.payload);
  delete legacyPayload.reputationEventDigests;
  const legacyReceipt = signProofReceipt(legacyPayload, anchor.privateKeyPem, anchor.publicKeyPem);
  const legacyReport = verifyProofReceipt({
    receipt: legacyReceipt,
    pinnedTrustAnchorPublicKeyPem: anchor.publicKeyPem,
    pinnedTrustAnchorFingerprint: anchor.fingerprint,
    suppliedTaskId: taskId,
    suppliedContributions: [rArt, vArt],
    suppliedReputationEvents: fin.reputationEvents,
  });
  assert.equal(legacyReport.overallValid, true);
  assert.equal(legacyReport.verificationLevel, 'SIGNATURE_VERIFIED');
});

test('SENTINEL 3: Message ingress rejects null safely and rejects nonexistent/cancelled tasks', () => {
  // Null envelope does NOT crash
  const nullRes = acceptSignedMessage({
    envelope: null as unknown as SignedEnvelope,
  });
  assert.equal(nullRes.accepted, false);
  assert.equal(nullRes.verification.code, 'MALFORMED_PAYLOAD');

  // Nonexistent task rejected when validTaskIds omitted
  const atlas = nexoraDb.getServerAgentById(nexoraDb.getAgentByName('ATLAS')!.id)!;
  const logos = nexoraDb.getAgentByName('LOGOS')!;
  const ghostTaskEnv = createSignedEnvelope({
    senderAgentId: atlas.id,
    senderPrivateKeyPem: atlas.privateKeyPem,
    recipientAgentId: logos.id,
    messageType: 'ATTACK_PROBE',
    taskId: 'tsk_does_not_exist_999',
    payload: { hello: true },
  });
  const ghostRes = acceptSignedMessage({ envelope: ghostTaskEnv });
  assert.equal(ghostRes.accepted, false);
  assert.equal(ghostRes.verification.code, 'INVALID_TASK_REF');
});

test('SENTINEL 4: Placeholder GEMINI_API_KEY is rejected as unconfigured', () => {
  assert.equal(isPlaceholderApiKey('MY_GEMINI_API_KEY'), true);
  assert.equal(isPlaceholderApiKey('YOUR_API_KEY'), true);
  assert.equal(isPlaceholderApiKey(''), true);
  const prev = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'MY_GEMINI_API_KEY';
  try {
    assert.equal(isGeminiConfigured(), false);
  } finally {
    if (prev === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prev;
  }
});

test('NEXUS + SENTINEL HTTP: emergency stop blocks supplier mutation, XFF cannot bypass rate limit, DETERMINISTIC_DEMO completes real 3-agent task', async () => {
  const httpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-p07-http-'));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      NODE_ENV: 'production',
      NEXORA_DATA_DIR: httpDir,
      OPERATOR_PASSCODE: 'SentinelNexus!2026',
      NEXORA_TRUST_PROXY: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForHealth(baseUrl);

    const loginRes = await fetch(`${baseUrl}/api/auth/operator/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'SentinelNexus!2026' }),
    });
    const { token } = (await loginRes.json()) as { token: string };
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    };

    // 1. DETERMINISTIC_DEMO runs full 3-agent HTTP workflow
    const runRes = await fetch(`${baseUrl}/api/tasks/run`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        executionMode: 'DETERMINISTIC_DEMO',
        requirements: DEFAULT_PROCUREMENT_REQUIREMENTS,
        suppliers: DEFAULT_SUPPLIER_QUOTATIONS,
      }),
    });
    assert.equal(runRes.status, 202);
    const { task: launched } = (await runRes.json()) as { task: TaskRecord };

    let completed: TaskRecord | null = null;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const tRes = await fetch(`${baseUrl}/api/tasks/${launched.id}`);
      const tBody = (await tRes.json()) as { task: TaskRecord };
      if (['COMPLETED', 'FAILED', 'CANCELLED'].includes(tBody.task.state)) {
        completed = tBody.task;
        break;
      }
    }
    assert.ok(completed);
    assert.equal(completed.state, 'COMPLETED');
    assert.equal(completed.executionMode, 'DETERMINISTIC_DEMO');
    assert.equal(completed.isLiveGemini, false);
    assert.ok(completed.receiptId);
    assert.equal(completed.contributions.length, 3);
    assert.equal(completed.verification?.accepted, true);

    // 2. Changed budget -> honest null abstention via HTTP
    const tightRes = await fetch(`${baseUrl}/api/tasks/run`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        executionMode: 'DETERMINISTIC_DEMO',
        requirements: {
          ...DEFAULT_PROCUREMENT_REQUIREMENTS,
          title: 'Tight Budget Abstention Test',
          maxBudgetRupees: 850000,
        },
        suppliers: DEFAULT_SUPPLIER_QUOTATIONS,
      }),
    });
    assert.equal(tightRes.status, 202);
    const { task: tightLaunched } = (await tightRes.json()) as { task: TaskRecord };
    let tightDone: TaskRecord | null = null;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const tBody = (await (await fetch(`${baseUrl}/api/tasks/${tightLaunched.id}`)).json()) as {
        task: TaskRecord;
      };
      if (['COMPLETED', 'FAILED', 'CANCELLED'].includes(tBody.task.state)) {
        tightDone = tBody.task;
        break;
      }
    }
    assert.equal(tightDone?.state, 'COMPLETED');
    assert.equal(tightDone?.recommendedSupplierId, null);

    // 3. Emergency stop returns 409 and MUST NOT mutate global suppliers
    const beforeSup = ((await (await fetch(`${baseUrl}/api/suppliers`)).json()) as {
      suppliers: typeof DEFAULT_SUPPLIER_QUOTATIONS;
    }).suppliers;
    const stopRes = await fetch(`${baseUrl}/api/operator/emergency-stop`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ reason: 'Phase07 stop mutation test' }),
    });
    assert.equal(stopRes.status, 200);

    const modifiedSuppliers = structuredClone(DEFAULT_SUPPLIER_QUOTATIONS).map((s) => ({
      ...s,
      unitPriceRupees: 1,
    }));
    const blockedTask = await fetch(`${baseUrl}/api/tasks/run`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        executionMode: 'DETERMINISTIC_DEMO',
        suppliers: modifiedSuppliers,
      }),
    });
    assert.equal(blockedTask.status, 409);
    const afterSup = ((await (await fetch(`${baseUrl}/api/suppliers`)).json()) as {
      suppliers: typeof DEFAULT_SUPPLIER_QUOTATIONS;
    }).suppliers;
    assert.deepEqual(afterSup, beforeSup, 'Emergency-stop rejected task MUST NOT mutate global suppliers!');

    // 4. Spoofed X-Forwarded-For MUST NOT bypass login rate limiting
    let saw429 = false;
    for (let i = 0; i < 12; i++) {
      const r = await fetch(`${baseUrl}/api/auth/operator/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': `203.0.113.${i + 1}`,
        },
        body: JSON.stringify({ passcode: 'wrong-pass' }),
      });
      if (r.status === 429) {
        saw429 = true;
        break;
      }
    }
    assert.equal(saw429, true, 'Spoofed X-Forwarded-For MUST NOT bypass login rate limiting');
  } finally {
    proc.kill('SIGTERM');
    await new Promise((r) => proc.once('exit', r));
    fs.rmSync(httpDir, { recursive: true, force: true });
  }
});

test.after(() => {
  try {
    nexoraDb.db.close();
  } catch {
    // ignore
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});
