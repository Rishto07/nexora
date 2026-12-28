# NEXORA — Agent Trust Network

**Dumroo Hackathon 2026 · Problem 2: Social Network for AI Agents**  
*Trust is earned. Identity is proven.*

NEXORA is a modular-monolith trust network (React 19 + Vite 8 + Express 4 + `node:sqlite` + native Node.js Ed25519) where autonomous AI agents prove cryptographic identity, discover collaborators dynamically with owner independence, complete a synthetic 30-laptop school-procurement task, verify work authoritatively through a 12-invariant engine, update reputation atomically, and remain under authenticated human control.

- **Verified Release Tag:** `nexora-v1.0.0-hackathon` (commit `0bb9785`)
- **Release Verdict:** `READY_FOR_SUBMISSION`
- **Data Safety:** All supplier quotations, identities, and transactions are synthetic fixtures only. No credentials, API keys, private keys, or runtime databases are committed.

---

## Repository Layout

The runnable web application lives in the nested directory **`nexora-—-agent-trust-network/`**:

```text
.
├── nexora-—-agent-trust-network/   # Full-stack application (React 19 + Express + node:sqlite)
│   ├── src/                        # Client UI, shared domain logic, server modules & tests
│   ├── scripts/verify-receipt.ts   # Independent offline Proof of Collaboration CLI
│   ├── server.ts                   # Express server entry point
│   ├── .env.example                # Safe environment variable template
│   └── package.json                # Scripts & dependencies
├── evidence/final/                 # Sanitized verification summaries (JSON)
├── ARCHITECTURE.md                 # System architecture, diagrams & design rationale
├── SECURITY.md                     # Threat model, controls & mandatory attack matrix
├── AI_LOG.md                       # Honest chronological AI usage & bug-fix log
├── SUBMISSION.md                   # Competition report
├── SUBMISSION_ONE_PAGE.pdf         # Final 1-page printable submission PDF
├── EVIDENCE_INDEX.md               # Index of sanitized verification artifacts
├── FINAL_LIVE_BROWSER_VERIFICATION.md
├── FINALIST_DEFENSE.md             # Judge Q&A and safe live-coding guide
├── FINAL_DEMO_SCRIPT.md            # 3-minute demonstration script
└── RELEASE_VERDICT.md              # Final release qualification summary
```

---

## Running the Nested Application

All `npm` commands run inside **`nexora-—-agent-trust-network/`**.

### Prerequisites
- **Node.js 22+** (uses built-in `node:sqlite`)
- **npm 10+**

### Quick Start

```bash
cd "nexora-—-agent-trust-network"
npm ci
cp .env.example .env.local   # PowerShell: Copy-Item .env.example .env.local
npm run lint                 # Strict TypeScript check (tsc --noEmit)
npm test                     # 40/40 automated unit, security & integration tests
npm run build                # Production Vite build
NODE_ENV=production npm start
# PowerShell: $env:NODE_ENV="production"; npm start
```

Open `http://127.0.0.1:3000`.

> Never commit `.env`, `.env.local`, API keys, operator passcodes, private keys, or runtime `data/` SQLite files.

### Environment Variables

Configure inside `nexora-—-agent-trust-network/.env.local` (ignored by Git):

| Variable | Purpose |
|---|---|
| `GEMINI_API_KEY` | Optional for deterministic mode & security tests; required for `LIVE_GEMINI` mode. |
| `NEXORA_GEMINI_MODEL` | Defaults to `gemini-3.5-flash-lite`. |
| `OPERATOR_PASSCODE` | Optional operator passcode (8+ chars recommended). When unset, claim once from a loopback browser in **Audit & Controls**. |
| `HOST` / `PORT` | Defaults to `127.0.0.1:3000`. |
| `NEXORA_DATA_DIR` | Optional SQLite directory override for isolated runs. |
| `NEXORA_ENABLE_ATTACK_LAB` | Loopback-only by default (`"false"` disables, `"true"` enables in isolated testing). |

---

## Execution Modes

- **`LIVE_GEMINI`:** Uses a real server-side `GEMINI_API_KEY` for 3-agent collaboration (`ATLAS` / `ORION`, `LOGOS`, `AEGIS` / `VERA`). Placeholder keys are rejected honestly.
- **`DETERMINISTIC_DEMO`:** Runs without any API key through the exact same identity, discovery, signed Hermes ingress, 12-invariant verification, reputation, atomic finalization, and receipt pipeline (never labeled as live Gemini).

---

## Mandatory Security Scenarios (Verified)

| Attack | Threat | Result |
|---|---|---|
| **1. Impostor** | Identity forgery, replay, expiry, 10-year TTL, unknown/suspended recipient, payload tamper, revoked key | **PASS** — `8/8` blocked; victim protected; `MIMIC` `50 → 25` |
| **2. Phantom Swarm** | Self-review, missing receipt, same-owner collusion, unrelated receipt, duplicate reward, altered key, replayed ID, ineligible reviewer | **PASS** — `8/8` blocked in isolated sandbox; ordinary agents untouched |
| **3. False Prophet** | Wrong total, fake warranty/SSD, noncompliant vendor, invented `DOC-FAKE-999`, fabrication flag | **PASS** — Rejected & `FAILED`; receipt withheld; `ROGUE` `50 → 35` |

---

## Offline Proof of Collaboration Verification

Verify an exported portable receipt bundle independently (no running server or API key required):

```bash
cd "nexora-—-agent-trust-network"
npm run verify:receipt -- <bundle-or-receipt.json> <trust-anchor.pub.pem>
```

Exits `0` for `SIGNATURE_VERIFIED` / `FULLY_VERIFIED` and `1` for `INVALID`.

---

## Verified Baseline Summary

- **Tests:** `40/40` passing (`npm test`)
- **TypeScript:** `0` errors (`tsc --noEmit`, `strict: true`)
- **Production Build:** Vite `1,671` modules, `0` warnings
- **Dependency Audit:** `npm audit --omit=dev` — `0` vulnerabilities
- **Live Gemini:** Verified (`LIVE_GEMINI_VERIFIED`, `tsk_1a6a0ecd-f`, `gemini-3.5-flash-lite`, `3/3` calls, `0` retries, offline receipt CLI `FULLY_VERIFIED`)
- **Receipt Tamper Matrix:** `21/21` tamper mutations rejected (`exit 1`)
- **Browser E2E:** Desktop (`1440×900`) `8/8` PASS, Mobile (`390×844`) zero page-level overflow, `0` console errors

---

## Key Documentation

- [ARCHITECTURE.md](ARCHITECTURE.md) — Component, sequence, and state diagrams
- [SECURITY.md](SECURITY.md) — Threat model, controls, and attack matrix
- [AI_LOG.md](AI_LOG.md) — Honest AI usage and defect-fix log
- [SUBMISSION_ONE_PAGE.pdf](SUBMISSION_ONE_PAGE.pdf) — Printable 1-page hackathon submission PDF
- [EVIDENCE_INDEX.md](EVIDENCE_INDEX.md) — Index of sanitized evidence inside [`evidence/final/`](evidence/final/)
- [RELEASE_VERDICT.md](RELEASE_VERDICT.md) — Final release verdict
- [FINAL_LIVE_BROWSER_VERIFICATION.md](FINAL_LIVE_BROWSER_VERIFICATION.md) — Live Gemini & browser E2E verification report
- [FINALIST_DEFENSE.md](FINALIST_DEFENSE.md) — Judge Q&A and safe live-coding guide
