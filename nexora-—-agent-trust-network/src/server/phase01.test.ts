import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import net from 'node:net';
import type { SupplierQuotation } from '../shared/types';

// Ensure DB module uses an isolated temp directory before importing it
const unitDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-p01-unit-'));
process.env.NEXORA_DATA_DIR = unitDataDir;

const { nexoraDb, SupplierValidationError, validateSupplierBatch } = await import('./db');
const { DEFAULT_SUPPLIER_QUOTATIONS } = await import('./fixtures');

function cloneSuppliers(): SupplierQuotation[] {
  return structuredClone(DEFAULT_SUPPLIER_QUOTATIONS);
}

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
      // Server not ready yet
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/health`);
}

test('validateSupplierBatch rejects empty, duplicate IDs, and case-insensitive duplicate documentRefs', () => {
  assert.throws(() => validateSupplierBatch([]), SupplierValidationError);

  const dupId = cloneSuppliers();
  dupId[1].id = dupId[0].id;
  assert.throws(() => validateSupplierBatch(dupId), (err: unknown) => {
    assert.ok(err instanceof SupplierValidationError);
    assert.match(err.message, /duplicate supplier ID/i);
    return true;
  });

  const dupRef = cloneSuppliers();
  dupRef[1].documentRef = dupRef[0].documentRef.toLowerCase();
  assert.throws(() => validateSupplierBatch(dupRef), (err: unknown) => {
    assert.ok(err instanceof SupplierValidationError);
    assert.match(err.message, /duplicate document reference/i);
    return true;
  });

  assert.doesNotThrow(() => validateSupplierBatch(cloneSuppliers()));
});

test('saveSuppliers rolls back atomically on validation or mid-transaction DB failure', () => {
  const baseline = cloneSuppliers();
  nexoraDb.saveSuppliers(baseline);
  const beforeCount = nexoraDb.listSuppliers().length;
  assert.equal(beforeCount, baseline.length);

  // Duplicate ID must fail before mutation and preserve all existing suppliers
  const dupId = cloneSuppliers().slice(0, 2);
  dupId[1].id = dupId[0].id;
  assert.throws(() => nexoraDb.saveSuppliers(dupId), SupplierValidationError);
  assert.equal(nexoraDb.listSuppliers().length, beforeCount);
  assert.deepEqual(
    nexoraDb.listSuppliers().map((s) => s.id),
    baseline.map((s) => s.id)
  );

  // Duplicate documentRef must fail before mutation and preserve all existing suppliers
  const dupRef = cloneSuppliers().slice(0, 2);
  dupRef[1].documentRef = dupRef[0].documentRef.toUpperCase();
  assert.throws(() => nexoraDb.saveSuppliers(dupRef), SupplierValidationError);
  assert.equal(nexoraDb.listSuppliers().length, beforeCount);

  // Simulate mid-transaction DB constraint error after first insert
  nexoraDb.db.exec(`
    CREATE TRIGGER fail_second_supplier
    BEFORE INSERT ON suppliers
    WHEN NEW.sort_order = 1
    BEGIN
      SELECT RAISE(ABORT, 'simulated mid-transaction failure');
    END;
  `);
  try {
    const replacement = cloneSuppliers().slice(0, 2).map((s, i) => ({
      ...s,
      id: `new_sup_${i}`,
      documentRef: `DOC-NEW-${i}`,
    }));
    assert.throws(() => nexoraDb.saveSuppliers(replacement), /simulated mid-transaction failure/);
  } finally {
    nexoraDb.db.exec('DROP TRIGGER IF EXISTS fail_second_supplier;');
  }

  // All original suppliers must still be intact after rollback
  assert.deepEqual(
    nexoraDb.listSuppliers().map((s) => s.id),
    baseline.map((s) => s.id)
  );
});

test('operator bootstrap and session handling enforce min length, single claim, and revocation', async () => {
  const prevEnv = process.env.OPERATOR_PASSCODE;
  delete process.env.OPERATOR_PASSCODE;
  try {
    await assert.rejects(() => nexoraDb.bootstrapOperator('short', 'Test Op'), /at least 8/i);
    const token = await nexoraDb.bootstrapOperator('StrongPass!2026', 'Unit Test Operator');
    assert.ok(token.length >= 32);
    assert.equal(nexoraDb.validateOperatorToken(`Bearer ${token}`)?.label, 'Unit Test Operator');

    await assert.rejects(
      () => nexoraDb.bootstrapOperator('AnotherPass!2026', 'Attacker'),
      /already been claimed/i
    );

    const badLogin = await nexoraDb.authenticateOperator('wrong-password');
    assert.equal(badLogin, null);

    const goodLogin = await nexoraDb.authenticateOperator('StrongPass!2026');
    assert.ok(goodLogin);

    nexoraDb.revokeOperatorToken(`Bearer ${token}`);
    assert.equal(nexoraDb.validateOperatorToken(`Bearer ${token}`), null);
  } finally {
    if (prevEnv === undefined) {
      delete process.env.OPERATOR_PASSCODE;
    } else {
      process.env.OPERATOR_PASSCODE = prevEnv;
    }
  }
});

test('HTTP API enforces auth, isolated attack lab, validation, rollback, and rate limits', async () => {
  const httpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-p01-http-'));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const serverProcess = spawn(
    process.execPath,
    ['--import', 'tsx', 'server.ts'],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: String(port),
        HOST: '127.0.0.1',
        NODE_ENV: 'production',
        NEXORA_DATA_DIR: httpDataDir,
        OPERATOR_PASSCODE: '',
        NEXORA_ENABLE_ATTACK_LAB: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  try {
    await waitForHealth(baseUrl);

    // Unauthenticated state-changing endpoints MUST return 401
    const unauthPutSuppliers = await fetch(`${baseUrl}/api/suppliers`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ suppliers: cloneSuppliers() }),
    });
    assert.equal(unauthPutSuppliers.status, 401);

    const unauthReset = await fetch(`${baseUrl}/api/suppliers/reset`, { method: 'POST' });
    assert.equal(unauthReset.status, 401);

    const unauthTask = await fetch(`${baseUrl}/api/tasks/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(unauthTask.status, 401);

    const unauthAttack = await fetch(`${baseUrl}/api/attacks/impostor/run`, { method: 'POST' });
    assert.equal(unauthAttack.status, 401);

    // Bootstrap rejects short passcode (< 8 chars)
    const shortBoot = await fetch(`${baseUrl}/api/auth/operator/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: '1234', label: 'Short' }),
    });
    assert.equal(shortBoot.status, 400);

    // Valid loopback bootstrap succeeds
    const okBoot = await fetch(`${baseUrl}/api/auth/operator/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'GenesisPrime!2026', label: 'Phase01 Operator' }),
    });
    assert.equal(okBoot.status, 200);
    const { token } = (await okBoot.json()) as { token: string };
    assert.ok(token);
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    };

    // Second bootstrap MUST fail with 409
    const dupBoot = await fetch(`${baseUrl}/api/auth/operator/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'SecondPass!2026', label: 'Second' }),
    });
    assert.equal(dupBoot.status, 409);

    // Record baseline suppliers via GET
    const beforeSuppliers = ((await (await fetch(`${baseUrl}/api/suppliers`)).json()) as {
      suppliers: SupplierQuotation[];
    }).suppliers;
    assert.ok(beforeSuppliers.length >= 3);

    // Authenticated PUT with duplicate IDs MUST return 400 and leave suppliers intact
    const dupIdPayload = cloneSuppliers().slice(0, 2);
    dupIdPayload[1].id = dupIdPayload[0].id;
    const dupIdRes = await fetch(`${baseUrl}/api/suppliers`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ suppliers: dupIdPayload }),
    });
    assert.equal(dupIdRes.status, 400);
    const afterDupId = ((await (await fetch(`${baseUrl}/api/suppliers`)).json()) as {
      suppliers: SupplierQuotation[];
    }).suppliers;
    assert.deepEqual(
      afterDupId.map((s) => s.id),
      beforeSuppliers.map((s) => s.id)
    );

    // Authenticated PUT with duplicate documentRef MUST return 400 and leave suppliers intact
    const dupRefPayload = cloneSuppliers().slice(0, 2);
    dupRefPayload[1].documentRef = dupRefPayload[0].documentRef.toLowerCase();
    const dupRefRes = await fetch(`${baseUrl}/api/suppliers`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ suppliers: dupRefPayload }),
    });
    assert.equal(dupRefRes.status, 400);
    const afterDupRef = ((await (await fetch(`${baseUrl}/api/suppliers`)).json()) as {
      suppliers: SupplierQuotation[];
    }).suppliers;
    assert.deepEqual(
      afterDupRef.map((s) => s.id),
      beforeSuppliers.map((s) => s.id)
    );

    // Authenticated POST /api/tasks/run with duplicate supplier IDs MUST return 400 and not mutate DB
    const badTaskRes = await fetch(`${baseUrl}/api/tasks/run`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ suppliers: dupIdPayload }),
    });
    assert.equal(badTaskRes.status, 400);
    const afterBadTask = ((await (await fetch(`${baseUrl}/api/suppliers`)).json()) as {
      suppliers: SupplierQuotation[];
    }).suppliers;
    assert.deepEqual(
      afterBadTask.map((s) => s.id),
      beforeSuppliers.map((s) => s.id)
    );

    // Attack execution MUST be blocked when Emergency Stop is active (409)
    const stopRes = await fetch(`${baseUrl}/api/operator/emergency-stop`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ reason: 'Phase01 test stop' }),
    });
    assert.equal(stopRes.status, 200);
    const attackWhileStopped = await fetch(`${baseUrl}/api/attacks/impostor/run`, {
      method: 'POST',
      headers: authHeaders,
    });
    assert.equal(attackWhileStopped.status, 409);

    // Resume and run attack lab on loopback -> 200
    const resumeRes = await fetch(`${baseUrl}/api/operator/resume`, {
      method: 'POST',
      headers: authHeaders,
    });
    assert.equal(resumeRes.status, 200);
    const attackRes = await fetch(`${baseUrl}/api/attacks/impostor/run`, {
      method: 'POST',
      headers: authHeaders,
    });
    assert.equal(attackRes.status, 200);

    // Auth rate limiter returns 429 after 10 total attempts from same IP
    let saw429 = false;
    for (let i = 0; i < 12; i++) {
      const loginRes = await fetch(`${baseUrl}/api/auth/operator/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'wrong-passcode' }),
      });
      if (loginRes.status === 429) {
        saw429 = true;
        break;
      }
    }
    assert.equal(saw429, true, 'Expected HTTP 429 rate limit on repeated auth attempts');
  } finally {
    serverProcess.kill('SIGTERM');
    await new Promise((r) => serverProcess.once('exit', r));
    fs.rmSync(httpDataDir, { recursive: true, force: true });
  }
});

test.after(() => {
  try {
    nexoraDb.db.close();
  } catch {
    // Ignore close error
  }
  fs.rmSync(unitDataDir, { recursive: true, force: true });
});
