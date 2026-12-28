import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { PortableVerificationBundle, TaskRecord } from '../shared/types';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-p04-'));
process.env.NEXORA_DATA_DIR = dataDir;

const { nexoraDb } = await import('./db');
const {
  createSignedEnvelope,
  sha256Hex,
  signProofReceipt,
  verifyBytes,
  verifyProofReceipt,
} = await import('./crypto');
const { acceptSignedMessage } = await import('./messaging');
const {
  DEFAULT_PROCUREMENT_REQUIREMENTS,
  DEFAULT_SUPPLIER_QUOTATIONS,
} = await import('./fixtures');
const { canonicalJson, evaluateSuppliers } = await import('../shared/domain');
const { finalizeVerifiedTask } = await import('./finalization');
const { signArtifact } = await import('./orchestrator');
const {
  runFalseProphetAttack,
  runImpostorAttack,
  runPhantomSwarmAttack,
} = await import('./attacks');

test('Hermes ingress rejects unknown recipient, suspended recipient, 10-year lifetime, replay, duplicate ID, and preserves accepted history', () => {
  const atlas = nexoraDb.getAgentByName('ATLAS')!;
  const logos = nexoraDb.getAgentByName('LOGOS')!;
  const atlasSrv = nexoraDb.getServerAgentById(atlas.id)!;
  const taskId = `p04_msg_${randomUUID().slice(0, 8)}`;
  const validTasks = new Set([taskId]);

  // Unknown recipient rejected
  const unkEnv = createSignedEnvelope({
    senderAgentId: atlas.id,
    senderPrivateKeyPem: atlasSrv.privateKeyPem,
    recipientAgentId: 'nx_ghost_recipient',
    messageType: 'ATTACK_PROBE',
    taskId,
    payload: { test: 'unknown' },
  });
  const unkRes = acceptSignedMessage({ envelope: unkEnv, validTaskIds: validTasks });
  assert.equal(unkRes.accepted, false);
  assert.equal(unkRes.verification.code, 'UNKNOWN_RECIPIENT');

  // 10-year TTL rejected
  const tenYearEnv = createSignedEnvelope({
    senderAgentId: atlas.id,
    senderPrivateKeyPem: atlasSrv.privateKeyPem,
    recipientAgentId: logos.id,
    messageType: 'ATTACK_PROBE',
    taskId,
    payload: { test: 'ttl' },
    ttlMs: 10 * 365 * 24 * 60 * 60 * 1000,
  });
  const ttlRes = acceptSignedMessage({ envelope: tenYearEnv, validTaskIds: validTasks });
  assert.equal(ttlRes.accepted, false);
  assert.equal(ttlRes.verification.code, 'LIFETIME_EXCEEDED');

  // Valid accepted message + replay does NOT overwrite accepted record
  const validEnv = createSignedEnvelope({
    senderAgentId: atlas.id,
    senderPrivateKeyPem: atlasSrv.privateKeyPem,
    recipientAgentId: logos.id,
    messageType: 'ATTACK_PROBE',
    taskId,
    payload: { seq: 1, original: true },
  });
  const okRes = acceptSignedMessage({ envelope: validEnv, validTaskIds: validTasks });
  assert.equal(okRes.accepted, true);

  const replayRes = acceptSignedMessage({ envelope: validEnv, validTaskIds: validTasks });
  assert.equal(replayRes.accepted, false);
  assert.equal(replayRes.verification.code, 'DUPLICATE_MESSAGE_ID');

  // Same messageId with different nonce & payload must NOT overwrite original accepted row
  const overwriteAttempt = {
    ...validEnv,
    nonce: randomUUID(),
    payload: { seq: 999, tampered: true },
    payloadHash: sha256Hex(canonicalJson({ seq: 999, tampered: true })),
  };
  const owRes = acceptSignedMessage({ envelope: overwriteAttempt, validTaskIds: validTasks });
  assert.equal(owRes.accepted, false);
  assert.equal(owRes.verification.code, 'DUPLICATE_MESSAGE_ID');

  const stored = nexoraDb.db
    .prepare('SELECT envelope_json FROM messages WHERE message_id = ?')
    .get(validEnv.messageId) as { envelope_json: string };
  assert.equal(JSON.parse(stored.envelope_json).payload.original, true);

  // Separate rejection records stored
  const rejCount = (
    nexoraDb.db
      .prepare('SELECT COUNT(*) as c FROM message_rejections WHERE message_id = ?')
      .get(validEnv.messageId) as { c: number }
  ).c;
  assert.ok(rejCount >= 2);
});

test('permanent credential revocation prevents reactivation while preserving historical signature verification', () => {
  const probe = nexoraDb.getOrCreateAdversarialAgent(
    'REV_PERM_PROBE',
    'Revocation Test Agent',
    'Tests permanent revocation',
    ['document_extraction'],
    ['evidence.extract']
  );
  const envBefore = createSignedEnvelope({
    senderAgentId: probe.id,
    senderPrivateKeyPem: probe.privateKeyPem,
    recipientAgentId: nexoraDb.getAgentByName('LOGOS')!.id,
    messageType: 'ATTACK_PROBE',
    taskId: `rev_task_${randomUUID().slice(0, 6)}`,
    payload: { historical: true },
  });

  // Historical signature verifies cryptographically
  assert.equal(
    verifyBytes(
      probe.publicKeyPem,
      `NEXORA-HERMES-v1|${canonicalJson({
        protocolVersion: envBefore.protocolVersion,
        messageId: envBefore.messageId,
        senderAgentId: envBefore.senderAgentId,
        recipientAgentId: envBefore.recipientAgentId,
        messageType: envBefore.messageType,
        taskId: envBefore.taskId,
        timestamp: envBefore.timestamp,
        expiresAt: envBefore.expiresAt,
        nonce: envBefore.nonce,
        payloadHash: envBefore.payloadHash,
      })}`,
      envBefore.signature
    ),
    true
  );

  nexoraDb.updateAgentStatus(probe.id, 'revoked', 'TEST', 'Compromised key');
  // Cannot reactivate revoked credential
  assert.throws(
    () => nexoraDb.updateAgentStatus(probe.id, 'active', 'TEST', 'Attempt reactivate'),
    /permanently revoked/i
  );
  // New action rejected by ingress (pass validTaskIds so check reaches AGENT_REVOKED)
  const postRevRes = acceptSignedMessage({
    envelope: envBefore,
    validTaskIds: new Set([envBefore.taskId]),
  });
  assert.equal(postRevRes.accepted, false);
  assert.equal(postRevRes.verification.code, 'AGENT_REVOKED');
});

test('receipt verification distinguishes INVALID, SIGNATURE_VERIFIED, and FULLY_VERIFIED; rejects malformed, unknown/missing evidence', () => {
  const anchor = nexoraDb.getTrustAnchor();
  const logos = nexoraDb.getAgentByName('LOGOS')!;
  const researcher = nexoraDb.getAgentByName('ATLAS')!;
  const verifier = nexoraDb.getAgentByName('AEGIS')!;
  const req = {
    ...DEFAULT_PROCUREMENT_REQUIREMENTS,
    title: `Phase04 Receipt Test ${randomUUID().slice(0, 6)}`,
  };
  const suppliers = structuredClone(DEFAULT_SUPPLIER_QUOTATIONS);
  const truth = evaluateSuppliers(suppliers, req);
  const now = new Date().toISOString();
  const taskId = `tsk_p04_${randomUUID().slice(0, 8)}`;

  const rArt = signArtifact({
    taskId,
    agentId: researcher.id,
    stage: 'extraction',
    summary: 'Research',
    structuredData: { ok: true },
    evidenceRefs: suppliers.map((s) => s.documentRef),
    modelUsed: 'deterministic-test',
  });
  const vArt = signArtifact({
    taskId,
    agentId: verifier.id,
    stage: 'verification',
    summary: 'Verify',
    structuredData: { ok: true },
    evidenceRefs: suppliers.map((s) => s.documentRef),
    modelUsed: 'deterministic-test',
  });
  const task: TaskRecord = {
    id: taskId,
    title: req.title,
    state: 'VERIFYING',
    stateHistory: [{ state: 'VERIFYING', timestamp: now, note: 'Ready' }],
    ownerUser: 'Phase04 Test',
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
      checks: [{ name: 'OK', passed: true, detail: 'OK' }],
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
    geminiNote: 'DETERMINISTIC_TEST',
    executionMode: 'DETERMINISTIC_TEST',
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

  // Malformed receipt never throws -> INVALID
  const malformedReport = verifyProofReceipt({
    receipt: { payload: { protocolVersion: 123, broken: true } },
    pinnedTrustAnchorPublicKeyPem: anchor.publicKeyPem,
    pinnedTrustAnchorFingerprint: anchor.fingerprint,
  });
  assert.equal(malformedReport.overallValid, false);
  assert.equal(malformedReport.verificationLevel, 'INVALID');

  // Signature only (no baseline) -> SIGNATURE_VERIFIED (NOT FULLY_VERIFIED!)
  const sigOnlyReport = verifyProofReceipt({
    receipt: fin.receipt,
    pinnedTrustAnchorPublicKeyPem: anchor.publicKeyPem,
    pinnedTrustAnchorFingerprint: anchor.fingerprint,
  });
  assert.equal(sigOnlyReport.overallValid, true);
  assert.equal(sigOnlyReport.verificationLevel, 'SIGNATURE_VERIFIED');
  assert.equal(sigOnlyReport.checks.find((c) => c.id === 'evidence_hashes')?.status, 'NOT_CHECKED');

  // Unknown evidence ref in signed receipt MUST FAIL under full baseline verification
  const tamperedEvPayload = structuredClone(fin.receipt.payload);
  tamperedEvPayload.evidenceHashes.push({
    documentRef: 'DOC-UNKNOWN-999',
    sha256: sha256Hex('fake'),
  });
  const resignedBadEv = signProofReceipt(
    tamperedEvPayload,
    anchor.privateKeyPem,
    anchor.publicKeyPem
  );
  const knownEvidence = new Map(suppliers.map((s) => [s.documentRef, sha256Hex(s.rawDocumentText)]));
  const badEvReport = verifyProofReceipt({
    receipt: resignedBadEv,
    pinnedTrustAnchorPublicKeyPem: anchor.publicKeyPem,
    pinnedTrustAnchorFingerprint: anchor.fingerprint,
    knownEvidenceHashes: knownEvidence,
  });
  assert.equal(badEvReport.overallValid, false);
  assert.equal(badEvReport.verificationLevel, 'INVALID');

  // Portable verification bundle + independent CLI (valid = exit 0, tampered = exit nonzero)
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

  const bundlePath = path.join(dataDir, 'bundle.json');
  const badBundlePath = path.join(dataDir, 'bundle-bad.json');
  const keyPath = path.join(dataDir, 'trust-anchor.pub.pem');
  fs.writeFileSync(bundlePath, JSON.stringify(bundle, null, 2));
  fs.writeFileSync(keyPath, anchor.publicKeyPem);

  const cliOut = execFileSync(
    process.execPath,
    ['--import', 'tsx', 'scripts/verify-receipt.ts', bundlePath, keyPath],
    { cwd: process.cwd(), encoding: 'utf8' }
  );
  const cliReport = JSON.parse(cliOut);
  assert.equal(cliReport.overallValid, true);
  assert.equal(cliReport.verificationLevel, 'FULLY_VERIFIED');

  const tamperedBundle = structuredClone(bundle);
  tamperedBundle.receipt.payload.recommendedGrandTotalPaise = 1;
  fs.writeFileSync(badBundlePath, JSON.stringify(tamperedBundle, null, 2));
  assert.throws(() =>
    execFileSync(
      process.execPath,
      ['--import', 'tsx', 'scripts/verify-receipt.ts', badBundlePath, keyPath],
      { cwd: process.cwd(), encoding: 'utf8' }
    )
  );
});

test('startup reconciliation marks interrupted active tasks FAILED without receipts or rewards', () => {
  const now = new Date().toISOString();
  const staleId = `tsk_stale_${randomUUID().slice(0, 8)}`;
  const staleTask: TaskRecord = {
    id: staleId,
    title: 'Interrupted task',
    state: 'RUNNING',
    stateHistory: [{ state: 'RUNNING', timestamp: now, note: 'Running before restart' }],
    ownerUser: 'Test',
    requirements: DEFAULT_PROCUREMENT_REQUIREMENTS,
    supplierSnapshot: DEFAULT_SUPPLIER_QUOTATIONS,
    assignedAgents: { orchestratorId: null, researcherId: null, verifierId: null },
    discoveryLogs: [],
    calculations: [],
    contributions: [],
    messages: [],
    verification: null,
    recommendedSupplierId: null,
    receiptId: null,
    retryCount: 0,
    maxRetries: 0,
    deadlineAt: now,
    errorMessage: null,
    cancellationReason: null,
    reassignedFrom: null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    isLiveGemini: false,
    geminiNote: null,
  };
  nexoraDb.saveTask(staleTask);

  const reconciled = nexoraDb.reconcileInterruptedTasks();
  assert.ok(reconciled.includes(staleId));
  const after = nexoraDb.getTaskById(staleId)!;
  assert.equal(after.state, 'FAILED');
  assert.equal(after.receiptId, null);
  assert.equal(after.failureCategory, 'CANCELLED');
});

test('all three official attacks (Impostor, Phantom Swarm, False Prophet) PASS through shared services', () => {
  const a1 = runImpostorAttack();
  assert.equal(a1.status, 'PASS');
  assert.equal(a1.subTests.length, 8);
  assert.ok(a1.subTests.every((t) => t.blocked));

  const a2 = runPhantomSwarmAttack();
  assert.equal(a2.status, 'PASS');
  assert.equal(a2.subTests.length, 8);
  assert.ok(a2.subTests.every((t) => t.blocked));

  const a3 = runFalseProphetAttack();
  assert.equal(a3.status, 'PASS');
  assert.equal(a3.finalState.receiptId, null);
});

test.after(() => {
  try {
    nexoraDb.db.close();
  } catch {
    // Ignore
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});
