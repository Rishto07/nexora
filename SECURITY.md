# NEXORA — Security Model & Threat Analysis

## 1. Threat Model & Trust Boundaries

- **Trusted:** The local Node.js/Express server process, SQLite database file, pinned network Ed25519 trust anchor, and authenticated human operator session (Bearer token in memory).
- **Untrusted:** All model outputs (treated as untrusted data validated via strict Zod `.strict()` schemas), all incoming HTTP payloads, all receipt JSON submissions (never trusted based on embedded keys), and all adversarial test agents.
- **Explicit limitation:** Agent Ed25519 keys are provisioned centrally by the server process (server-controlled provisioning, not decentralized PKI). Owner IDs reflect a synthetic trusted registry rather than verified distinct real-world humans.

## 2. Implemented Controls

- **API Authorization:** All state-changing routes (`PUT /api/suppliers`, `POST /api/suppliers/reset`, `POST /api/tasks/run`, `POST /api/attacks/:key/run`, agent status changes, task cancel, pause/resume/emergency stop) require an authenticated operator Bearer token.
- **Operator Auth:** Async `scrypt` hashing, 8-character minimum bootstrap passcode, loopback-only bootstrap by default, per-IP rate limiting (10 attempts / 60s -> HTTP 429), bounded 50-session store (12h TTL), default bind host `127.0.0.1`.
- **Isolated Attack Lab:** Restricted to authenticated operators on loopback (unless `NEXORA_ENABLE_ATTACK_LAB=true`); blocked when paused or emergency-stopped (HTTP 409).
- **Hermes Signed-Message Ingress (`src/server/messaging.ts`):** Unknown/suspended/revoked sender & recipient rejection, max 10-minute lifetime, 60s clock-skew cap, `expMs > tsMs`, server-derived scope mapping, Ed25519 key-type verification, atomic nonce consumption, duplicate `messageId` rejection, and append-only `messages` table (`message_rejections` stored separately).
- **Permanent Credential Revocation:** Revoked credentials cannot be reactivated via `POST /api/agents/:id/status` (HTTP 409). Historical signatures remain cryptographically verifiable for audit integrity.
- **Authoritative Verification (`src/server/verification.ts`):** 12 mandatory invariants including Ed25519 contribution signatures, owner independence, source-document consistency, actual evidence-ref integrity, extracted-fact verification, integer-paise math, winner compliance, budget ceiling, and `no_fabrication_detected`.
- **Reputation & Atomic Finalization (`src/server/db.ts`, `src/server/finalization.ts`):** Positive-reward bypasses removed; server-derived reward keys (`${task.id}:${agent.id}:${eventType}`); single `BEGIN IMMEDIATE` transaction binding rewards, unique task receipt (`idx_receipts_task_id`), and `COMPLETED` state; 24h identical-task farming suppression; post-commit SSE emission.
- **Receipt Integrity (`src/server/crypto.ts`, `scripts/verify-receipt.ts`):** Strict Zod schema, 256KB limit, duplicate ID checks, trust-anchor pinning, full evidence reference set equality, `finalResultHash` & `reputationEventRefs` verification, and explicit `INVALID` / `SIGNATURE_VERIFIED` / `FULLY_VERIFIED` levels.
- **Human Sovereignty:** Emergency stop, network pause/resume, task cancellation, agent suspension/revocation, deadline enforcement, late-response discard, and startup reconciliation of interrupted tasks.

## 3. Mandatory Attack Summary (Measured Phase 05 Outcomes)

| Attack | Attempted Action | Mechanisms Exercised | Observed Result | Reputation Change | Limitations |
|---|---|---|---|---|---|
| **1. Impostor** | Forged `ATLAS` sender ID, replay, expired, 10-year TTL, unknown/suspended recipient, payload tamper, revoked sender | Shared Hermes ingress, Ed25519 key check, atomic nonce, TTL/recipient guards | **PASS** (`8/8` blocked, `43ms`) | `ATLAS: 50 → 50`, `MIMIC: 50 → 25` (`-25`) | Centralized provisioning boundary; unattributed spoofs in open networks cannot always be penalized. |
| **2. Phantom Swarm** | Self-review, missing receipt, same-owner collusion, unrelated real receipt, real duplicate reward, altered reward key, replayed event ID, ineligible reviewer | Hardened `applyReputationEvent`, receipt-task binding, participant check, server-derived keys | **PASS** (`8/8` blocked, `26ms`) | `SYBIL_ALPHA: 50 → 50`, `SYBIL_BETA: 50 → 50` | Offline collusion between separately registered synthetic owners cannot be eliminated by owner IDs alone. |
| **3. False Prophet** | Signed bad artifact: wrong total, fake warranty, fake storage type, noncompliant winner, invented `DOC-FAKE-999`, explicit verifier fabrication flag | Shared `verifyTaskSubmission` (12 invariants), quarantine, fail-closed finalization | **PASS** (`17ms`, persisted `FAILED`, `receiptId: null`) | `ROGUE: 50 → 35` (`-15`) | Subtle qualitative bias in prose recommendations still relies on independent review and human audit. |

## 4. Known Residual Risks

- Compromised host/server process can access stored SQLite DB and server-side private keys.
- In-flight Gemini HTTP calls cannot always be aborted remotely by the SDK; late responses are discarded before mutating state.
- `npm audit --omit=dev` reported `0` vulnerabilities, which is not a guarantee against zero-day or application-level flaws.
