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
