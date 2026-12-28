import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { PortableVerificationBundle } from '../shared/types';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-p08-seal-'));
process.env.NEXORA_DATA_DIR = dataDir;

const { nexoraDb } = await import('./db');
const { createSignedEnvelope } = await import('./crypto');
const { acceptSignedMessage } = await import('./messaging');
const { createDeterministicDemoProvider } = await import('./gemini');
const {
  DEFAULT_PROCUREMENT_REQUIREMENTS,
  DEFAULT_SUPPLIER_QUOTATIONS,
} = await import('./fixtures');
const { runCollaborationTask } = await import('./orchestrator');

test('FINAL SEAL: genuine completed DETERMINISTIC_DEMO bundle rejects all 4 new tamper defects', async () => {
  const req = structuredClone(DEFAULT_PROCUREMENT_REQUIREMENTS);
  const suppliers = structuredClone(DEFAULT_SUPPLIER_QUOTATIONS);
  const task = await runCollaborationTask({
    requirements: req,
    suppliers,
    ownerUser: 'Final Seal Test',
    provider: createDeterministicDemoProvider({ requirements: req, suppliers }),
    awaitCompletion: true,
  });

  assert.equal(task.state, 'COMPLETED');
  assert.ok(task.receiptId);
  const receipt = nexoraDb.getReceiptById(task.receiptId)!;
  const repEvents = nexoraDb
    .listReputationEvents(undefined, 200)
    .filter((e) => receipt.payload.reputationEventRefs.includes(e.id));
  assert.equal(repEvents.length, 3);

  const anchor = nexoraDb.getTrustAnchor();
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
    trustAnchorFingerprint: anchor.fingerprint,
    exportedAt: new Date().toISOString(),
  };

  const keyPath = path.join(dataDir, 'seal-anchor.pub.pem');
  const validPath = path.join(dataDir, 'seal-valid.json');
  fs.writeFileSync(keyPath, anchor.publicKeyPem);
  fs.writeFileSync(validPath, JSON.stringify(bundle));

  const runCli = (filePath: string) =>
    execFileSync(
      process.execPath,
      ['--import', 'tsx', 'scripts/verify-receipt.ts', filePath, keyPath],
      { cwd: process.cwd(), encoding: 'utf8' }
    );

  // Valid bundle -> exit 0, FULLY_VERIFIED
  const ok = JSON.parse(runCli(validPath));
  assert.equal(ok.overallValid, true);
  assert.equal(ok.verificationLevel, 'FULLY_VERIFIED');

  // Defect 1: Replacing exported contribution signature
  const d1 = structuredClone(bundle);
  d1.contributions[0].signature = 'B'.repeat(88);
  fs.writeFileSync(path.join(dataDir, 'd1-sig.json'), JSON.stringify(d1));
  assert.throws(() => runCli(path.join(dataDir, 'd1-sig.json')));

  // Defect 2: Replacing exported signedByPublicKey with a bogus value
  const d2 = structuredClone(bundle);
  d2.contributions[0].signedByPublicKey = 'BOGUS-PUBLIC-KEY-VALUE';
  fs.writeFileSync(path.join(dataDir, 'd2-pub.json'), JSON.stringify(d2));
  assert.throws(() => runCli(path.join(dataDir, 'd2-pub.json')));

  // Defect 3: Replacing one reputation event with a duplicate of another (preserving length!)
  const d3 = structuredClone(bundle);
  d3.reputationEvents[2] = structuredClone(d3.reputationEvents[0]);
  assert.equal(d3.reputationEvents.length, bundle.reputationEvents.length);
  fs.writeFileSync(path.join(dataDir, 'd3-dup-rep.json'), JSON.stringify(d3));
  assert.throws(() => runCli(path.join(dataDir, 'd3-dup-rep.json')));

  // Defect 4: Removing taskInput.taskId entirely
  const d4 = structuredClone(bundle) as unknown as Record<string, unknown>;
  delete (d4.taskInput as Record<string, unknown>).taskId;
  fs.writeFileSync(path.join(dataDir, 'd4-no-taskid.json'), JSON.stringify(d4));
  assert.throws(() => runCli(path.join(dataDir, 'd4-no-taskid.json')));
});

test('FINAL SEAL: validTaskIds cannot authorize a nonexistent SQLite task for non-probe messages', () => {
  const atlas = nexoraDb.getServerAgentById(nexoraDb.getAgentByName('ATLAS')!.id)!;
  const logos = nexoraDb.getAgentByName('LOGOS')!;
  const env = createSignedEnvelope({
    senderAgentId: atlas.id,
    senderPrivateKeyPem: atlas.privateKeyPem,
    recipientAgentId: logos.id,
    messageType: 'EVIDENCE_SUBMISSION',
    taskId: 'tsk_fake_bypass_attempt',
    payload: { sneaky: true },
  });
  const res = acceptSignedMessage({
    envelope: env,
    validTaskIds: new Set(['tsk_fake_bypass_attempt']),
  });
  assert.equal(res.accepted, false);
  assert.equal(res.verification.code, 'INVALID_TASK_REF');
});

test.after(() => {
  try {
    nexoraDb.db.close();
  } catch {
    // ignore
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});
