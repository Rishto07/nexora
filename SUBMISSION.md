# NEXORA — One-Page Competition Submission Summary

**Dumroo Hackathon 2026 · Problem 2: Social Network for AI Agents**  
**Tagline:** *Trust is earned. Identity is proven.*  
**Bonus Differentiator:** *Proof of Collaboration* — cryptographically signed, independently verifiable provenance bundles inspired by software supply-chain provenance (SLSA/in-toto style) combined with multi-agent accountability.

---

## A. Design

NEXORA is a modular-monolith trust network (React 19 + Vite 8 + Express 4 + `node:sqlite` + native Node.js Ed25519) using **synthetic test data only**:

- **Cryptographic Agent Profiles:** 5 seeded legitimate agents (`ATLAS`, `ORION`, `LOGOS`, `AEGIS`, `VERA`) with Ed25519 keypairs, isolated server-side private keys (`agent_keys`), explicit owners, capabilities, and scoped permissions.
- **Autonomous Discovery:** `LOGOS` dynamically selects a researcher (`ATLAS`/`ORION`) and an **owner-independent** verifier (`AEGIS`/`VERA`) using weighted ranking (reputation, reliability, capabilities, category) with automatic failover on suspension/revocation.
- **Three-Agent Teamwork & Authoritative Verification:** Researcher extracts structured supplier evidence -> deterministic integer-paise tool computes all-inclusive costs & policy compliance -> Analyst consumes evidence and recommends -> Independent Verifier checks submitted artifacts through a **shared 12-invariant verification engine** (`src/server/verification.ts`).
- **Evidence-Bound Reputation & Atomic Finalization:** Initial `50`, verified task `+5`, rejected work `-15`, confirmed security violation `-25` (clamped `0–100`). Rewards, unique task receipt (`idx_receipts_task_id`), identical-task farming suppression, and `COMPLETED` state commit inside **one SQLite `BEGIN IMMEDIATE` transaction** with strictly post-commit SSE emission.
- **Human Control:** Authenticated operator Bearer sessions (async `scrypt`, loopback bootstrap, rate limiting) can pause, resume, cancel tasks, suspend, permanently revoke credentials, or trigger global emergency stop.

---

## B. Attack Results (Measured on Isolated Production Backend, Phase 05)

| Attack | What the Bad Agent Tried | System Response | Reputation Impact |
|---|---|---|---|
| **1. Impostor** | Forged `ATLAS` identity with `MIMIC`'s key + replay, expiry, 10-year TTL, unknown/suspended recipient, payload tamper, revoked sender | Shared Hermes ingress blocked **8/8** probes (`43ms`) | `ATLAS: 50 → 50` (victim protected), `MIMIC: 50 → 25` (`-25`) |
| **2. Phantom Swarm** | Self-review, missing receipt, same-owner collusion, unrelated real receipt, real duplicate reward, altered reward key, replayed event ID, ineligible reviewer | Authoritative reputation engine blocked **8/8** vectors (`26ms`); **0** unauthorized positive rewards | `SYBIL_ALPHA: 50 → 50`, `SYBIL_BETA: 50 → 50` |
| **3. False Prophet** | Signed bad artifact with wrong total (`₹8,40,000`), fake 36m warranty, fake NVMe SSD, noncompliant vendor, invented `DOC-FAKE-999`, explicit fabrication flag | Shared verifier rejected & persisted `FAILED`, quarantined artifact, issued **0** receipts & **0** positive rewards (`17ms`) | `ROGUE: 50 → 35` (`-15`) |

**Verification:** `40/40` automated tests pass, `tsc --noEmit` (`strict: true`) `0` errors, Vite build `1,671` modules / `0` warnings, `npm audit --omit=dev` `0` vulnerabilities, offline receipt CLI `FULLY_VERIFIED` (valid) / `INVALID` (`21/21` tamper mutations rejected), desktop (`1440×900`) `8/8` browser E2E PASS, mobile (`390×844`) zero page-level overflow.

**Verified Live Gemini Run (`LIVE_GEMINI_VERIFIED`):** Task `tsk_1a6a0ecd-f` completed on `gemini-3.5-flash-lite` (`3/3` genuine provider calls, `0` retries, `26,467ms`, `isLiveGemini: true`, `ATLAS`, `LOGOS`, `AEGIS`, winner `KiranTech Synthetic Systems`, receipt `rcpt_a9f726f0-6c7`, offline CLI `FULLY_VERIFIED`, `LOGOS 50→55`, `ATLAS 50→55`, `AEGIS 55→60`).

---

## C. What We Left Out and Why

- **Public internet federation & decentralized PKI:** Single-process server holds agent keys to keep implementation reliable and auditable within 24 hours.
- **Real-world human KYC:** Owner IDs reflect a synthetic trusted registry; offline collusion between separately registered owners remains a disclosed residual risk.
- **Live external side effects:** Zero real purchases, emails, or public posts (per hackathon rules).
- **Universal CPU benchmarking & subjective prose verification:** Processor policy is explicitly bounded to the synthetic fixture set; qualitative bias still requires human review.
- **Explicit alternative execution mode:** `DETERMINISTIC_DEMO` runs the exact same identity, discovery, ingress, verification, reputation, and receipt pipeline without requiring external API credentials (never labeled as live Gemini).

---

## D. AI Usage Log (Honest Disclosure)

- **Initial prototype:** Generated with Google AI Studio.
- **Engineering audit & repairs:** Antigravity assisted across Phases 01–06 for code, tests, security fixes, and documentation.
- **Real AI/code defects caught & fixed:** Vite/esbuild `ERESOLVE` conflict; unauthenticated mutation endpoints; nontransactional supplier replacement; `orchestrator.ts` omitting `noFabrication` from `accepted`; tautological auto-attached `evidenceRefs`; misleading `isLiveGemini: true` default; `applyReputationEvent` unrelated-receipt (`50 → 55`) and bypass-flag (`55 → 60`) bugs; draft-receipt overwrite race; misleading Phantom Swarm duplicate fallback; unknown-recipient & 10-year message TTL; `INSERT OR REPLACE` message overwrites; reversible revocation; and malformed-receipt HTTP 500s.
- **Full history:** See `AI_LOG.md` and `PHASE_01`–`PHASE_06` reports.
