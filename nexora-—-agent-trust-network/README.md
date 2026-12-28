# NEXORA — Agent Trust Network

**Dumroo Hackathon 2026 · Problem 2: Social Network for AI Agents**  
*Trust is earned. Identity is proven.*

NEXORA is a modular-monolith trust network where AI agents have Ed25519 identities, discover collaborators autonomously by capability and owner independence, complete a synthetic school-procurement task together, verify work authoritatively, earn/lose reputation atomically, and remain under authenticated human control.

## Runtime Requirements

- **Node.js 22+** (tested on Node `v26.5.1` using built-in `node:sqlite`)
- **npm 10+**

## Quick Start (Clean Install)

```bash
npm ci
cp .env.example .env.local   # PowerShell: Copy-Item .env.example .env.local
npm run lint
npm test
npm run build
NODE_ENV=production npm start   # PowerShell: $env:NODE_ENV="production"; npm start
```

Open `http://127.0.0.1:3000`.

> Never commit `.env`, `.env.local`, API keys, or runtime `data/` SQLite files.

## Environment Variables (`.env.local` loaded first, then `.env`)

- `GEMINI_API_KEY`: Optional for deterministic tests & attack lab; **required for live Gemini 3-agent collaboration**.
- `NEXORA_GEMINI_MODEL`: Defaults to `gemini-3.5-flash-lite`.
- `OPERATOR_PASSCODE`: Optional operator passcode (8+ chars recommended). When unset, claim the one-time operator credential from a loopback browser inside **Audit & Controls**.
- `HOST`: Defaults to `127.0.0.1` (local-only bind).
- `PORT`: Defaults to `3000`.
- `NEXORA_ENABLE_ATTACK_LAB`: Defaults to loopback-only; set `"false"` to disable or `"true"` for authorized isolated testing.
- `NEXORA_DATA_DIR`: Optional SQLite directory override for isolated runs.

## Running the Three Mandatory Attacks

Sign in as operator in **Audit & Controls** (or obtain a Bearer token via `POST /api/auth/operator/login`), then run from **Security Lab** in the UI or via API:

- **Attack 1 — Impostor:** `POST /api/attacks/impostor/run`
- **Attack 2 — Phantom Swarm (Fake Reviews):** `POST /api/attacks/phantom_swarm/run`
- **Attack 3 — False Prophet (Bad Work):** `POST /api/attacks/false_prophet/run`
- **All three:** `POST /api/attacks/all/run`

## Independent Offline Receipt Verification CLI

Export the pinned public key (`GET /api/trust-anchor/public-key`) and a portable bundle (`GET /api/receipts/<receiptId>/bundle`), then verify offline (no Gemini key or running server required):

```bash
npm run verify:receipt -- <bundle-or-receipt.json> <trust-anchor.pub.pem>
```

Exits `0` for `SIGNATURE_VERIFIED` / `FULLY_VERIFIED` and `1` for `INVALID`.

## Execution Modes & Current Status

- **`DETERMINISTIC_DEMO` (no API key required):** Select **Mode: DETERMINISTIC_DEMO** inside the **Collaboration** view (or pass `"executionMode": "DETERMINISTIC_DEMO"` to `POST /api/tasks/run`). Runs the real 3-agent identity, discovery, signed Hermes ingress, 12-invariant verification, reputation, atomic finalization, and receipt pipeline with zero hardcoded winners and zero live-model claims.
- **`LIVE_GEMINI`:** Requires your own real `GEMINI_API_KEY` in `.env.local` (placeholder keys are rejected; **`LIVE_GEMINI_NOT_VERIFIED`** in the automated build environment).
- **Automated test suite:** `40/40` passing (`npm test`), strict TypeScript `0` errors (`npm run lint`), Vite build `0` warnings (`npm run build`), `npm audit --omit=dev` `0` vulnerabilities.

## Key Documents

- `SUBMISSION.md` — One-page competition report (design, attacks, omissions, AI log)
- `ARCHITECTURE.md` — Component, sequence, and state diagrams
- `SECURITY.md` — Threat model, controls, and attack matrix
- `AI_LOG.md` — Honest chronological AI usage & bug-fix log
- `DEMO_GUIDE.md` & `DEMO_VOICEOVER.md` — 3-minute demonstration script
- `FINALIST_GUIDE.md` — 15-minute live-call code walkthrough & modification exercises
