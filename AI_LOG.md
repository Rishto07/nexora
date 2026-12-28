# NEXORA AI Development Log

Chronological record of actual engineering mistakes found, changes made, and rejected approaches.

## Phase 01 — GENESIS PRIME (28 Dec 2026)

- **Dependency conflict:** Initial codebase declared `esbuild: "^0.25.0"` alongside `vite: "^8.3.0"` (resolved `vite@8.4.6` requiring optional peer `esbuild@"^0.27.0 || ^0.28.0"`). Repaired by aligning `esbuild` to `^0.28.0` and generating `package-lock.json` cleanly without `--legacy-peer-deps`.
- **Unauthenticated mutation routes:** `PUT /api/suppliers`, `POST /api/suppliers/reset`, `POST /api/tasks/run`, and `POST /api/attacks/:key/run` had no auth check. Secured with `requireOperator` and loopback-isolated synthetic attack-lab gating.
- **Nontransactional supplier replacement:** `db.saveSuppliers` executed `DELETE` followed by individual `INSERT`s with no transaction or duplicate validation. Replaced with `validateSupplierBatch` + `BEGIN IMMEDIATE`/`COMMIT`/`ROLLBACK`.
- **Env loader mismatch:** `README.md` referenced `.env.local` while `server.ts` used `dotenv/config` (`.env` only). Fixed to load `.env.local` first, then `.env`.

## Phase 02 — AEGIS ABSOLUTE (28 Dec 2026)

- **Mistake 1 — Excluded fabrication check in acceptance logic:** `src/server/orchestrator.ts` computed `noFabrication` for display but omitted it from `const accepted = winnerMatches && citationsPresent && budgetCheckOk && ownerIndependent;`. Replaced with shared authoritative `verifyTaskSubmission(...)` in `src/server/verification.ts` where every invariant (including `no_fabrication_detected`) must pass.
- **Mistake 2 — Tautological `evidenceRefs`:** Orchestrator auto-attached `task.supplierSnapshot.map(s => s.documentRef)` to every artifact instead of preserving agent-produced references. Removed auto-attachment and added existence, duplicate, and source-fact checks.
- **Mistake 3 — Misleading `isLiveGemini` flag:** Tasks initialized `isLiveGemini: true` even when no live Gemini call succeeded. Changed default to `false` and set `true` only after a genuine `LIVE_GEMINI` inference succeeds.
- **Mistake 4 — Unvalidated `JSON.parse(raw) as T`:** Replaced TypeScript assertions in `src/server/gemini.ts` with strict Zod `.strict()` runtime schemas, failure classification, timeouts, and abort/late-response discard.
- **Mistake 5 — False Prophet outside lifecycle:** Refactored `runFalseProphetAttack` to persist a real synthetic task, sign `ROGUE`'s fabricated artifact, and pass it through the same `verifyTaskSubmission` engine.
- **Mistake 6 — Type/name bugs caught during Phase 02 verification:** Initial edit of `orchestrator.ts` referenced `researchArtifact` instead of `researcherArtifact`, and `verification.ts` omitted `agentName` in `createContributionHash`. Both caught by `tsc --noEmit` and fixed immediately.
- **Mistake 7 — Hardcoded `ATLAS` assumption in test:** Initial `phase02.test.ts` asserted `ATLAS` received `+5`, forgetting that `ORION` and `ATLAS` tie on discovery score and break ties by random UUID `agentId`. Fixed test to assert reward on the actually discovered `task.assignedAgents.researcherId`.
- **Rejected approach:** Did not claim `LIVE_GEMINI` passed without a configured `GEMINI_API_KEY`; explicitly recorded `LIVE_GEMINI_NOT_VERIFIED` and kept Phase 03 reward/receipt refactoring separate.

## Phase 03 — ZEUS SENTINEL ABSOLUTE (28 Dec 2026)

- **Reproduced defects:** Confirmed both internal `applyReputationEvent` failures against an isolated temp DB: (A) unrelated real receipt rewarded nonparticipant `MALLORY_REPRO` `50 → 55`; (B) `requireReceiptForPositive: false` bypassed receipt verification and rewarded `55 → 60`.
- **Root-cause fix:** Eliminated positive-reward bypasses; bound positive rewards to verified/completed task, actual assigned participant, authorized active independent reviewer, matching receipt `taskId`, and server-derived reward keys (`${task.id}:${agent.id}:${eventType}`).
- **Atomic finalization:** Replaced the draft-receipt + 3 separate writes + overwrite-receipt pattern in `orchestrator.ts` with `finalizeVerifiedTask(...)` in `src/server/finalization.ts` using a single `BEGIN IMMEDIATE` transaction, `idx_receipts_task_id` unique index, identical-task farming suppression, and strictly post-commit SSE emission.
- **Attack-lab fix:** Refactored `runPhantomSwarmAttack()` to genuinely execute all 8 subtests (A–H) against a real completed synthetic task, real receipt, and real existing `+5` reward instead of falling back to a missing-receipt result.
- **Test mistake caught:** Initial farming test in `phase03.test.ts` reused a helper that generated a random UUID in `requirements.title`, so the two tasks had different canonical hashes and were rightly both rewarded. Updated the test to pass an identical title so farming suppression was genuinely exercised.
- **Rejected approach:** Did not add HTTP-accessible fault-injection endpoints or delete legacy data during migration; `idx_receipts_task_id` is created safely only when no duplicate `task_id` rows exist.

## Phase 04 — OMEGA ABSOLUTE (28 Dec 2026)

- **Hardened Hermes ingress:** Added `src/server/messaging.ts` (`acceptSignedMessage`) enforcing unknown/suspended/revoked recipient checks, `MAX_ENVELOPE_TTL_MS = 10m`, `expMs > tsMs`, server-derived scope mapping, Ed25519 key type check, atomic nonce consumption, duplicate `messageId` rejection, and append-only `messages` (rejections stored separately in `message_rejections`).
- **Permanent revocation & restart recovery:** Prevented `db.updateAgentStatus` from reactivating permanently revoked credentials (HTTP `409`); preserved cryptographic verification of historical signatures. Added `reconcileInterruptedTasks()` invoked on server startup.
- **Strict receipt validation & portable CLI:** Added Zod schema validation, size cap, duplicate ID checks, full evidence reference set equality, `finalResultHash` & `reputationEventRefs` verification, explicit `INVALID` / `SIGNATURE_VERIFIED` / `FULLY_VERIFIED` levels (`PASS` / `FAIL` / `NOT_CHECKED`), `GET /api/trust-anchor/public-key`, `GET /api/receipts/:id/bundle`, and offline `scripts/verify-receipt.ts`.
- **Two test shortcuts caught by new checks:** (1) `crypto.test.ts` set `expiresAtOverride` in the past without `timestampOverride`, rightly failing the new `expMs <= tsMs` check; fixed test timestamp. (2) `phase03.test.ts` revoked and tried to reactivate `AEGIS`, rightly blocked by permanent revocation; updated test to use a dedicated throwaway verifier.

## Phase 05 — APEX SUPREME (28 Dec 2026)

- **Clean-install reproduction:** Verified `git archive HEAD` -> temp directory -> `npm ci` (`10585ms`), `npm run lint` (`1056ms`), `npm test` (`3544ms`, `33/33`), `npm run build` (`1525ms`) all exit `0`.
- **End-to-end production server verification:** Measured startup (`1168ms`, restart `1006ms`), unauthenticated attack rejection (`401`), all 3 mandatory attacks (`PASS`, `8/8`, `8/8`, persisted `FAILED`/`receiptId: null`), offline CLI tamper matrix (valid `exit 0` `FULLY_VERIFIED`, 5 tampered variants `exit 1` `INVALID`), persistence across restart, `npm audit --omit=dev` (`0` vulnerabilities), and secret scan (`0` matches).
- **Mistake caught in clean-install script:** First two attempts failed with `spawnSync` ENOENT because `tar` decoded the UTF-8 em-dash folder name `—` in Windows OEM codepage; fixed by locating the extracted directory dynamically with `fs.readdirSync(extDir).find(d => d.startsWith('nexora-'))`.
- **Honest disclosures:** `LIVE_GEMINI_NOT_VERIFIED` (`GEMINI_API_KEY` unset) and browser E2E `NOT_TESTED` in this turn; both remain explicit prerequisites before final Phase 06 submission.

## Phase 06 — FINAL DOOMSDAY ABSOLUTE (28 Dec 2026)

- **Documentation & submission packaging:** Finalized `README.md`, `ARCHITECTURE.md`, `SECURITY.md`, `SUBMISSION.md` (1-page report), `DEMO_GUIDE.md`, `DEMO_VOICEOVER.md`, `FINALIST_GUIDE.md`, `SUBMISSION_CHECKLIST.md`, `RELEASE_VERDICT.md`, and `PHASE_06_FINAL_DOOMSDAY.md`.
- **Final quality gate:** Re-verified `npm test` (`33/33`), `npm run lint` (`0` errors), `npm run build` (`0` warnings), and clean submission ZIP packaging from Git (zero secrets, zero `node_modules`, zero runtime DBs).
- **Honest verdict:** `CONDITIONAL_READY` — disclosed `LIVE_GEMINI_NOT_VERIFIED` (`GEMINI_API_KEY` unset), interactive browser E2E `NOT_TESTED`, PDF export of `SUBMISSION.md`, and demo video recording as the exact remaining human actions before 28 Dec 2026, 7:00 PM IST.

## Phase 07 — SENTINEL ABSOLUTE × NEXUS INTELLIGENCE (28 Dec 2026)

- **Receipt/bundle integrity fixes:** Caught and fixed all 4 independent QA tampering cases (modified contribution `summary`, modified `structuredData`, modified reputation event `delta: 999`, modified `taskInput.taskId`). Unified `createContributionHash` and `computeContributionArtifactDigest` after our own new test caught `agentName` missing from the legacy `db.ts` hash helper!
- **Phantom Swarm isolation:** Moved baseline task seeding onto dedicated sandbox agents (`LAB_ORCHESTRATOR`, `LAB_RESEARCHER`, `LAB_VERIFIER`) under isolated sandbox owners so `ATLAS`, `LOGOS`, `AEGIS`, `ORION`, and `VERA` are never contaminated.
- **Ingress, emergency stop & rate-limit fixes:** Made `acceptSignedMessage` null-safe, removed `requiredScopeOverride`, enforced SQLite task lookup, moved emergency-stop check before any mutation in `POST /api/tasks/run`, and disabled unconditional `trust proxy` (using socket IP + bounded map for login rate limiting).
- **Explicit dual execution modes:** Added placeholder API-key rejection and genuine `DETERMINISTIC_DEMO` mode selectable in UI and `POST /api/tasks/run` (never silently falls back or pretends to be live Gemini).
- **Verification:** `38/38` tests pass, `tsc --noEmit` (`strict: true`) `0` errors, Vite build `496ms` (`0` warnings), `npm audit --omit=dev` `0` vulnerabilities.

## Phases 08–10 — FINAL APEX DOOMSDAY (28 Dec 2026)

- **Torture test:** Verified `PHANTOM_SWARM` on fresh DB leaves ordinary agents uncontaminated, ordinary `DETERMINISTIC_DEMO` 3-agent collaboration completes with `isLiveGemini: false`, adaptive failover selects `VERA` when `AEGIS` is suspended, no-verifier fails closed (`FAILED`, `receiptId: null`), and **all 17/17** tampered receipt bundle variants are rejected by `scripts/verify-receipt.ts` while the valid bundle returns `FULLY_VERIFIED` (exit `0`).
- **One-page PDF visually caught & fixed:** First render of `SUBMISSION_ONE_PAGE.pdf` spilled 2 lines onto page 2 (`page_count="2"`); adjusted typography/margins and re-rendered to a verified **`page_count="1"`** PDF (`157,492` bytes).
- **Release docs:** Created `FINAL_DEMO_SCRIPT.md`, `DEMO_RECORDING_CHECKLIST.md`, `FINALIST_DEFENSE.md`, and `PHASE_08_09_10_FINAL_APEX_DOOMSDAY.md`. Built clean `nexora-dumroo-final-submission.zip`.

## Operation Final Crown — Synchronized Release (28 Dec 2026)

- Synchronized `README.md`, `SUBMISSION.md`, `SUBMISSION_ONE_PAGE.html`, `SUBMISSION_ONE_PAGE.pdf` (verified exact 1 page), `FINALIST_DEFENSE.md`, and `SUBMISSION_CHECKLIST.md` with the verified `LIVE_GEMINI_VERIFIED` run (`tsk_1a6a0ecd-f`, `gemini-3.5-flash-lite`, `3/3` calls, `0` retries, `26,467ms`, `rcpt_a9f726f0-6c7`, `FULLY_VERIFIED`), `40/40` tests, `21/21` receipt tamper mutations rejected, and mobile overflow fix (`730e3a1`).
- Organized sanitized final evidence in `evidence/final/` with `EVIDENCE_INDEX.md`.
- Tagged `nexora-v1.0.0-hackathon`, generated `NEXORA_DUMROO_2026_FINAL_SUBMISSION.zip`, and populated `FINAL_SUBMISSION/`.
