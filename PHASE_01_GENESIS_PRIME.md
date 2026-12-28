# PHASE 01: GENESIS PRIME — Engineering & Security Report

**Date:** 28 December 2026 (~12:30 IST)  
**Official Deadline:** 28 December 2026, 7:00 PM IST  
**Scope:** Phase 01 only (baseline, dependency lockfile, strict TypeScript, startup/env config, auth & API hardening, isolated attack lab, transactional supplier replacement, regression tests). Phase 02 was **not** started.  
**Verdict:** **`PHASE_01_COMPLETE`**

---

## 1. Original Baseline

- **Inputs inspected:**
  - Existing codebase: `nexora-—-agent-trust-network/` (React 19 + Vite 8 + Express 4 + `node:sqlite` + TypeScript)
  - Official brief: `Dumroo-Hackathon-2-AI-Agent-Network.pdf` (2 pages; Problem 2 · Social Network for AI Agents)
  - Prior audit: `NEXORA-Final-Doomsday-Audit.md` (verdict: `NOT_READY`)
- **Runtime environment:** Node `v26.5.1`, npm `11.17.0`, Git `2.55.0.windows.3`, Windows.
- **Git status:** No repository existed. Initialized Git at workspace root with `.gitignore` excluding `node_modules/`, `dist/`, `build/`, `coverage/`, `.env*` (except `.env.example`), `data/`, `*.db*`, `*.sqlite*`, and `.playwright-cli/`. Created clean baseline commit `ea037f2` (`42 files changed, 9751 insertions(+)`).
- **Reproduced baseline defect (clean `npm install --dry-run`):**
  - Failed with `ERESOLVE`: `Found: esbuild@0.25.12` (root `devDependencies.esbuild: "^0.25.0"`) vs `peerOptional esbuild@"^0.27.0 || ^0.28.0" from vite@8.4.6`.
- **Runtime DB / secrets at baseline:** No `node_modules/`, no `data/`, no `.env`, no `.env.local` present.
- **Gemini API key:** Not configured in this environment (`geminiConfigured: false`); no live Gemini model call was performed or fabricated.

---

## 2. Files Modified & Added

| File | Change summary |
|---|---|
| `.gitignore` (root, new) | Ignore `node_modules/`, `dist/`, `build/`, `coverage/`, `.env*` (keeping `!.env.example`), `data/`, `*.db*`, `*.sqlite*`, `.playwright-cli/`. |
| `nexora-—-agent-trust-network/.gitignore` | Added `*.db`, `*.db-wal`, `*.db-shm`, `*.sqlite`, `*.sqlite3`. |
| `nexora-—-agent-trust-network/package.json` | Aligned `esbuild` from `^0.25.0` to `^0.28.0`; switched `dev`, `start`, and `test` scripts to `node --import tsx`; added `src/server/phase01.test.ts` to `test`; made `clean` cross-platform using Node `fs.rmSync`. |
| `nexora-—-agent-trust-network/package-lock.json` (new) | Authoritative npm lockfile generated cleanly without `--legacy-peer-deps`. |
| `nexora-—-agent-trust-network/tsconfig.json` | Enabled `"strict": true`. |
| `nexora-—-agent-trust-network/vite.config.ts` | Replaced `__dirname` with `path.dirname(fileURLToPath(import.meta.url))` to eliminate native-loader warnings. |
| `nexora-—-agent-trust-network/.env.example` | Documented `.env.local`/`.env` load order, `HOST`, `PORT`, `OPERATOR_PASSCODE`, `NEXORA_ALLOW_REMOTE_BOOTSTRAP`, `NEXORA_ENABLE_ATTACK_LAB`, and `NEXORA_DATA_DIR`. |
| `nexora-—-agent-trust-network/README.md` | Replaced generic AI Studio stub with accurate local setup, lockfile install (`npm ci`), env configuration, scripts, and security notes. |
| `nexora-—-agent-trust-network/src/server/db.ts` | Added `SupplierValidationError` and `validateSupplierBatch`; wrapped `saveSuppliers` in `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`; upgraded operator hashing to async `scrypt` (`promisify`); enforced 8-character minimum bootstrap passcode and atomic single-claim transaction; added expired-session pruning and 50-session cap; added optional `NEXORA_DATA_DIR` override for isolated tests. |
| `nexora-—-agent-trust-network/server.ts` | Loaded `.env.local` then `.env`; defaulted bind host to `127.0.0.1`; added per-IP auth rate limiting (10 attempts / 60s -> HTTP 429); restricted operator bootstrap to loopback unless `NEXORA_ALLOW_REMOTE_BOOTSTRAP=true`; enforced 8-char bootstrap passcode; secured `PUT /api/suppliers`, `POST /api/suppliers/reset`, `POST /api/tasks/run`, and `POST /api/attacks/:key/run` with `requireOperator`; added `requireSyntheticAttackLab` middleware (loopback-only unless `NEXORA_ENABLE_ATTACK_LAB=true`, disabled when `false`, HTTP 409 when paused or emergency-stopped); validated duplicate supplier IDs and `documentRef` values before mutation (HTTP 400). |
| `nexora-—-agent-trust-network/src/server/phase01.test.ts` (new) | Regression test suite covering supplier validation, transactional rollback (including mid-transaction SQLite trigger failure), operator bootstrap/session hardening, HTTP API authorization, isolated attack lab gating, and rate limiting. |

---

## 3. Vulnerabilities Repaired (Phase 01 Scope)

1. **Dependency resolution conflict (Build/Supply Chain):** `vite@8.4.6` vs `esbuild@^0.25.0` ERESOLVE resolved by updating `esbuild` to `^0.28.0`. Verified deduped `esbuild@0.28.2` across root, `tsx@4.23.16`, and `vite@8.4.6`.
2. **Unauthenticated state-changing HTTP endpoints (P0):**
   - `PUT /api/suppliers` -> now requires `requireOperator` (401 without Bearer token).
   - `POST /api/suppliers/reset` -> now requires `requireOperator` (401 without Bearer token).
   - `POST /api/tasks/run` -> now requires `requireOperator` (401 without Bearer token).
   - `POST /api/attacks/:key/run` -> now requires `requireOperator` + `requireSyntheticAttackLab` (401 unauthenticated, 403 disabled/non-loopback, 409 paused/emergency-stopped).
3. **Unrestricted attack lab execution (P0):** Restricted attack endpoints to authenticated operators in isolated local synthetic laboratory mode; blocked when emergency stop or network pause is active; logged execution to the audit ledger.
4. **Nontransactional supplier replacement & missing duplicate checks (P0):**
   - `validateSupplierBatch` rejects empty batches, >12 items, duplicate trimmed `id` values, and case-insensitive duplicate `documentRef` values before any DB write (HTTP 400).
   - `saveSuppliers` executes `DELETE` + all `INSERT`s inside `BEGIN IMMEDIATE` / `COMMIT` with `ROLLBACK` on error, preventing partial or empty table states on invalid input or DB errors.
5. **Weak operator bootstrap, auth, and session handling (P1):**
   - Default bind host changed from `0.0.0.0` to `127.0.0.1`.
   - Operator bootstrap restricted to loopback unless `NEXORA_ALLOW_REMOTE_BOOTSTRAP=true`.
   - Minimum bootstrap passcode length raised from 4 to 8 characters.
   - Bootstrap claim wrapped in SQLite `BEGIN IMMEDIATE` transaction.
   - Password hashing switched from sync `scryptSync` to async `scrypt`.
   - Added per-IP rate limiting (10 attempts / 60s window -> HTTP 429) on `/api/auth/operator/login` and `/api/auth/operator/bootstrap`.
   - Bounded in-memory operator session store to 50 sessions with opportunistic TTL expiration pruning (12h TTL).
6. **Startup/env discrepancies (P0/P1):**
   - `dotenv` now loads `.env.local` before `.env`, matching README and `.env.example`.
   - Startup and test scripts now use `node --import tsx`, avoiding `tsx` CLI IPC socket `EPERM` issues.

---

## 4. Actual Commands Executed & Results

| Command | Result |
|---|---|
| `npm --prefix "nexora-—-agent-trust-network" install --dry-run` (baseline, unsandboxed) | **FAIL (expected baseline reproduction):** `ERESOLVE` `esbuild@0.25.12` vs `vite@8.4.6` `peerOptional esbuild@"^0.27.0 || ^0.28.0"` |
| `npm --prefix "nexora-—-agent-trust-network" install` (after fix, unsandboxed) | **PASS:** `added 176 packages, and audited 183 packages in 15s`, `found 0 vulnerabilities`, generated `package-lock.json` |
| `npm --prefix "nexora-—-agent-trust-network" ls esbuild vite` | **PASS:** `esbuild@0.28.2` deduped across root, `tsx@4.23.16`, `vite@8.4.6` |
| `npm --prefix "nexora-—-agent-trust-network" test` | **PASS:** `tests 13`, `pass 13`, `fail 0`, `duration_ms 2318.6283` |
| `npm --prefix "nexora-—-agent-trust-network" run lint` (`tsc --noEmit`, `strict: true`) | **PASS:** exit code 0, 0 errors |
| `npm --prefix "nexora-—-agent-trust-network" run build` | **PASS:** `vite v8.4.6`, `1671 modules transformed`, `dist/assets/index-BeEM4ETz.js 315.38 kB │ gzip: 91.25 kB`, `built in 694ms`, 0 warnings |
| `npm --prefix "nexora-—-agent-trust-network" start` (smoke test on `127.0.0.1:3917`, isolated temp DB) | **PASS:** `HEALTH: {"ok":true,"geminiConfigured":false,"model":"gemini-3.5-flash-lite"}`; loaded `.env.local` and `.env`; bound to `http://127.0.0.1:3917` |
| PowerShell `Select-String` secret scan across `nexora-—-agent-trust-network` (excluding `node_modules`, `dist`, `data`, `.git`, binary images/PDFs/lockfiles) | **PASS:** only placeholder `.env.example:6 GEMINI_API_KEY="MY_GEMINI_API_KEY"` matched |

### Detailed test suite output (13/13 PASS)

- `src/server/crypto.test.ts` (3/3): Ed25519 proof of possession; Hermes envelope valid/impostor/replay/expiry/revocation; Proof of Collaboration receipt tamper & fake trust anchor rejection.
- `src/shared/domain.test.ts` (6/6): `canonicalJson` sorting; integer-paise calculation & hidden fees; `evaluateSuppliers` ranking; task state machine transitions; reputation clamping `0..100`; `discoverCollaborators` owner independence & suspension failover.
- `src/server/phase01.test.ts` (4/4): `validateSupplierBatch` duplicate ID & case-insensitive `documentRef` rejection; `saveSuppliers` rollback on validation and simulated mid-transaction SQLite trigger failure; operator bootstrap min-length/single-claim/revocation; end-to-end HTTP API tests verifying 401 on unauthenticated state changes, 400 on short bootstrap, 200 on valid loopback bootstrap, 409 on duplicate bootstrap, 400 + intact DB on duplicate supplier ID/docRef in both `PUT /api/suppliers` and `POST /api/tasks/run`, 409 on attack execution while emergency-stopped, 200 on attack execution after resume, and 429 rate limiting on repeated login attempts.

---

## 5. Architectural Decisions

- **Preserve architecture:** Kept Express + Vite + React + `node:sqlite` single-process architecture intact without rebuilding UI views or renaming routes.
- **Fail closed on mutation:** All state-changing API endpoints require authenticated operator Bearer tokens; `src/components/api.ts` already attaches the token when signed in.
- **Defense in depth for supplier persistence:** Validated batch uniqueness in both route handlers (for clean HTTP 400 errors) and inside `db.saveSuppliers` (so internal callers cannot corrupt state either), wrapped in a `BEGIN IMMEDIATE` transaction.
- **Local-first default:** Bound Express to `127.0.0.1` by default and restricted bootstrap + attack lab to loopback unless explicitly overridden via environment variables.
- **Non-blocking test isolation:** Added optional `NEXORA_DATA_DIR` support so regression tests never mutate the runtime `./data/nexora.db`.

---

## 6. Remaining Vulnerabilities (Deferred to Phase 02+)

From `NEXORA-Final-Doomsday-Audit.md`, the following remain open and were intentionally **not** modified in Phase 01:

- **P0 — `orchestrator.ts`:** Server-side citation generation from all fixture docs; recomputation self-comparison; `accepted` omitting `noFabrication`; `isLiveGemini` labeling before verified live inference.
- **P0 — `db.ts` (`applyReputationEvent`):** Reward guard only checks receipt existence and accepts caller-supplied keys/optional reviewer/`requireReceiptForPositive: false`.
- **P0 — `attacks.ts`:** Duplicate reward check does not collide against an actual existing reward; bad work harness bypasses full persisted task submission/quarantine/reassignment lifecycle.
- **P0 — `gemini.ts`:** `JSON.parse` + TS cast lacks runtime Zod schema validation; no remote abort signal propagation or enforced task deadline.
- **P1 — `db.ts` / `orchestrator.ts`:** Separate writes for task, reward, and receipt (needs atomic finalization and unique task receipt).
- **P1 — `crypto.ts` / `db.ts`:** Internal envelope validator caller-supplied scope/task set, recipient check, max TTL cap, append-only `messages` table.
- **P1 — `crypto.ts` / `server.ts`:** Malformed receipt field handling, digest shape/set equality checks, final-result hash verification.
- **P1 — `domain.ts` / UI:** Processor hint enforcement, canonical quote representation, SSE reconnect reconciliation, and verified desktop/mobile browser smoke test.
- **P0 — Submission artifacts:** One-page design/attack/omissions/AI-log report, live Gemini 3-agent demo, and clean judge reproduction verification.

---

## 7. Phase 02 Prerequisites

1. Configure a valid `GEMINI_API_KEY` in `.env.local` (never committed) for live three-agent verification and demo capture.
2. Commit the Phase 01 changes to Git as a clean checkpoint before beginning Phase 02.
3. Proceed in Phase 02 with: runtime Zod schemas & deadline/abort in `gemini.ts`, shared independent validator & `noFabrication` enforcement in `orchestrator.ts`, atomic task/receipt/reward finalization in `db.ts`, and end-to-end persisted attack verification in `attacks.ts`.
