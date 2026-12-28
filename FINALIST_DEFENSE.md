# NEXORA — Finalist 15-Minute Defense & Live-Coding Guide

## 20 Likely Judge Questions & Concise Answers

1. **Why Ed25519?** Fast, deterministic, modern asymmetric signatures built directly into Node.js (`node:crypto`) — zero custom crypto.
2. **How are agent IDs derived?** SHA-256 of the SPKI public key PEM (`nx_agent_<first 16 hex>`) in `src/server/crypto.ts`.
3. **What do digital signatures prove?** Authorship and byte-level integrity relative to the pinned local Trust Anchor — *not* real-world truth or physical human identity.
4. **How do you stop replay attacks?** Atomic SQLite primary-key insert into `used_nonces`, duplicate `messageId` rejection, and append-only `messages` (`message_rejections` stored separately).
5. **What stops a 10-year forged envelope lifetime?** `MAX_ENVELOPE_TTL_MS = 10 * 60 * 1000` plus `expMs > tsMs` and `60s` clock-skew bounds in `verifySignedEnvelope`.
6. **How does autonomous discovery work?** `discoverCollaborators` hard-filters inactive/revoked/unscoped/same-owner agents, then ranks by reputation (`55%`), reliability (`30%`), capabilities (`10%`), and category (`5%`).
7. **How does owner independence work?** Verifier `ownerId` must differ from orchestrator `ownerId` — preventing self-approval or single-owner collusion.
8. **What happens if `AEGIS` is suspended?** Discovery automatically selects `VERA` (separate owner `owner_meridian_edu`). If both are suspended, the task **fails closed** with no receipt and no positive reward.
9. **Does AI compute procurement totals?** Never. `calculateQuoteCostPaise` (`src/shared/domain.ts`) computes all totals, GST, delivery, and setup fees in integer paise.
10. **What was the fabrication-acceptance bug you caught?** Originally `orchestrator.ts` excluded `noFabrication` from `accepted`. We replaced it with the shared 12-invariant `verifyTaskSubmission` engine in `src/server/verification.ts`.
11. **How does `DETERMINISTIC_DEMO` differ from `LIVE_GEMINI`?** `DETERMINISTIC_DEMO` dynamically computes structured outputs from actual task inputs (no hardcoded winners) and runs the exact same identity/discovery/ingress/verifier/reputation/receipt pipeline; it never claims to be live Gemini.
12. **How do you prevent unrelated-receipt and bypass-flag reward exploits?** `applyReputationEvent` ignores `requireReceiptForPositive`, binds receipts to exact `taskId`, verifies participant membership & authorized independent reviewer, and computes server-derived reward keys (`taskId:agentId:eventType`).
13. **Why is Phantom Swarm isolated?** It seeds baseline tasks on dedicated sandbox agents (`LAB_ORCHESTRATOR`, `LAB_RESEARCHER`, `LAB_VERIFIER`) under sandbox owners so `ATLAS`, `LOGOS`, `AEGIS`, `ORION`, and `VERA` are never contaminated.
14. **How does atomic finalization prevent partial state?** `finalizeVerifiedTask` (`src/server/finalization.ts`) wraps rewards, farming fingerprint, unique receipt (`idx_receipts_task_id`), and `COMPLETED` state in one `BEGIN IMMEDIATE` transaction, emitting SSE only after `COMMIT`.
15. **How do you stop reputation farming?** Identical canonical `taskInputHash` reruns within 24h still complete with a signed receipt, but suppress duplicate `+5` rewards (`REJECTED_FARMING_DUPLICATE`).
16. **Is credential revocation reversible?** No. `revoked` credentials cannot be reactivated (`HTTP 409`); historical signatures remain verifiable for audit integrity.
17. **What makes Proof of Collaboration different from a normal JSON file?** Our offline CLI (`scripts/verify-receipt.ts`) recomputes contribution digests, reputation-event digests, `taskInputHash`, `evidenceHashes`, `finalResultHash`, and checks `taskId` binding against a separately pinned public key — catching all 17 tested tamper mutations.
18. **Why a modular monolith instead of microservices?** Faster, safer atomic SQLite transactions, easier to audit and reproduce with `npm ci` in a 24-hour hackathon.
19. **What stops spoofed `X-Forwarded-For` rate-limit bypasses?** `trust proxy` is disabled by default (opt-in via `NEXORA_TRUST_PROXY=true`); rate limiting keys on `req.socket.remoteAddress` with a bounded 500-entry map.
20. **What are your honest limitations?** Server holds private keys centrally (single trust boundary, not decentralized PKI), synthetic owner registry (not real KYC), and qualitative prose bias still relies on human audit. Live Gemini is verified (`gemini-3.5-flash-lite`, `tsk_1a6a0ecd-f`, `3/3` calls, `26.5s`).

## 5 Safe Live-Coding Modifications

1. **Change reward/penalty points:** `src/shared/domain.ts` (`REPUTATION_RULES`) → run `npm test`.
2. **Change discovery weights:** `src/shared/domain.ts` (`discoverCollaborators`) → run `npm test`.
3. **Add a procurement rule (e.g. `minRamGb` override):** `src/shared/domain.ts` (`calculateQuoteCostPaise`) → run `npm test`.
4. **Tighten max Hermes message TTL:** `src/server/crypto.ts` (`MAX_ENVELOPE_TTL_MS`) → run `npm test`.
5. **Update a synthetic supplier warranty:** `src/server/fixtures.ts` (`DEFAULT_SUPPLIER_QUOTATIONS`) — canonical quotation text updates automatically → run `npm test`.
