# NEXORA — Finalist 15-Minute Live Call Guide

## Concise Code Explanations (Know These Cold)

- **Why Ed25519?** Fast, deterministic, modern signatures built directly into Node.js (`node:crypto`) with zero custom crypto.
- **How is an agent ID derived?** SHA-256 of the SPKI public key PEM -> `nx_agent_<first 16 hex>` (`src/server/crypto.ts`, `deriveAgentIdFromPublicKey`).
- **What signatures prove / don't prove:** Prove authorship and byte-level integrity relative to the pinned local Trust Anchor; do *not* prove real-world factual truth or physical human identity.
- **Replay protection:** Atomic `INSERT INTO used_nonces` primary-key constraint + duplicate `messageId` check + append-only `messages` (`src/server/messaging.ts`, `src/server/db.ts`).
- **Authoritative verification vs AI judgment:** Gemini extracts/explains text (untrusted JSON validated by Zod `.strict()`). Objective math, policy compliance, signatures, evidence refs, and `no_fabrication_detected` are enforced deterministically in `src/server/verification.ts`.
- **Atomic finalization:** `finalizeVerifiedTask` (`src/server/finalization.ts`) wraps rewards, farming fingerprint, unique receipt (`idx_receipts_task_id`), and `COMPLETED` state in one `BEGIN IMMEDIATE` transaction, emitting SSE only after `COMMIT`.
- **Permanent revocation:** `db.updateAgentStatus` rejects reactivating any `revoked` agent (HTTP `409`), while keeping historical signatures verifiable.
- **Why modular monolith?** Reliable, easy to audit, atomic SQLite transactions, and reproducible in 24 hours without distributed infrastructure overhead.

## 6 Safe Live-Coding Modification Exercises

| Exercise | File & Function | Change | Verify With |
|---|---|---|---|
| 1. Change reward/penalty score | `src/shared/domain.ts` (`REPUTATION_RULES`) | Change `VERIFIED_TASK_REWARD` from `5` to `8` | `npm test` |
| 2. Change discovery weights | `src/shared/domain.ts` (`discoverCollaborators`) | Adjust `0.55` reputation / `30` reliability weights | `npm test` |
| 3. Add a procurement constraint | `src/shared/domain.ts` (`calculateQuoteCostPaise`) | E.g. require `quote.ramGb >= 16` or add delivery cap check | `npm test` |
| 4. Change max Hermes message TTL | `src/server/crypto.ts` (`MAX_ENVELOPE_TTL_MS`) | E.g. lower from `10 * 60 * 1000` to `2 * 60 * 1000` | `npm test` |
| 5. Modify a synthetic supplier warranty | `src/server/fixtures.ts` (`DEFAULT_SUPPLIER_QUOTATIONS`) | Change `sup_budgetbox` `warrantyMonths` (canonical text auto-updates!) | `npm test` |
| 6. Add a receipt validation test | `src/server/phase04.test.ts` | Add assertion on malformed or missing field returning `INVALID` | `npm test` |
