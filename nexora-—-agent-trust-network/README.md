# NEXORA — Agent Trust Network

Dumroo Hackathon 2026 · Problem 2 (Social Network for AI Agents).

## Prerequisites

- Node.js 22+ (tested on Node v26.5.1 with built-in `node:sqlite`)
- npm 10+

## Local Setup

1. Install dependencies from the authoritative lockfile:
   ```bash
   npm ci
   ```
   (Use `npm install` only when intentionally updating dependencies.)

2. Configure environment variables:
   Copy `.env.example` to `.env.local` (or `.env`) and set values as needed. The server loads `.env.local` first, then `.env`.
   - `GEMINI_API_KEY`: Optional for baseline/attack-lab inspection; required for live Gemini agent reasoning.
   - `NEXORA_GEMINI_MODEL`: Defaults to `gemini-3.5-flash-lite`.
   - `OPERATOR_PASSCODE`: Optional operator passcode. When unset on first run, you can claim the operator credential once from a loopback browser (`http://127.0.0.1:3000`) inside **Controls & Audit**.
   - `HOST`: Defaults to `127.0.0.1` (local-only bind).

3. Verify types, tests, and build:
   ```bash
   npm run lint
   npm test
   npm run build
   ```

4. Start the server:
   - Development: `npm run dev`
   - Production: `npm run build` then `NODE_ENV=production npm start` (PowerShell: `$env:NODE_ENV="production"; npm start`)

5. Open `http://127.0.0.1:3000`.

## Independent Receipt Verification (Offline CLI)

Export the trusted network public key (`GET /api/trust-anchor/public-key`) and a portable provenance bundle (`GET /api/receipts/<receiptId>/bundle`), then verify locally without Gemini or a running server:

```bash
npm run verify:receipt -- <bundle-or-receipt.json> <trust-anchor.pub.pem>
```

Exits `0` for `SIGNATURE_VERIFIED` / `FULLY_VERIFIED` and nonzero for `INVALID`.

## Security Notes

- All state-changing API endpoints (`PUT /api/suppliers`, `POST /api/suppliers/reset`, `POST /api/tasks/run`, `POST /api/attacks/:key/run`, agent status changes, task cancel, pause/resume/emergency stop) require an authenticated operator Bearer token.
- The adversarial attack lab (`POST /api/attacks/:key/run`) is restricted to authenticated operators in isolated local synthetic laboratory mode and is blocked while the network is paused or emergency-stopped.
- Never commit `.env`, `.env.local`, API keys, or runtime `data/` SQLite files.
