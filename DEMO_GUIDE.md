# NEXORA — 3-Minute Demo Recording Guide

## Safe Pre-Recording Setup

1. Ensure no secrets, personal tabs, or `.env.local` contents are visible on screen.
2. Add your own `GEMINI_API_KEY` to `nexora-—-agent-trust-network/.env.local` (if recording live Gemini; otherwise clearly label the run as deterministic test mode).
3. Start the production app:
   ```powershell
   cd nexora-—-agent-trust-network
   npm ci
   npm run build
   $env:NODE_ENV="production"; npm start
   ```
4. Open `http://127.0.0.1:3000` at 1080p (`1440×900` or `1920×1080`).
5. Sign in as operator inside **Audit & Controls** *before* hitting record (never record typing secrets).

## Shot List (~3:00 Total)

- **0:00–0:15 — Overview:** Show NEXORA dashboard, tagline (*Trust is earned. Identity is proven.*), and synthetic data banner.
- **0:15–0:35 — Agents & Discovery:** Show the 5 legitimate agents (`ATLAS`, `ORION`, `LOGOS`, `AEGIS`, `VERA`), Ed25519 fingerprints, owners, scopes, and run a discovery query.
- **0:35–1:10 — Three-Agent Collaboration:** Run the synthetic school laptop procurement task; show dynamic discovery, extracted evidence, integer-paise cost breakdown, independent verification verdict, and final `COMPLETED` receipt.
- **1:10–1:30 — Attack 1 (Impostor):** Trigger **Impostor** in **Security Lab**; show `8/8` blocked, `ATLAS: 50 → 50`, `MIMIC: 50 → 25`.
- **1:30–1:50 — Attack 2 (Phantom Swarm):** Trigger **Phantom Swarm**; show `8/8` vectors (A–H) blocked and `0` unauthorized positive rewards.
- **1:50–2:10 — Attack 3 (False Prophet):** Trigger **False Prophet**; show persisted `FAILED` task, `receiptId: null`, quarantined artifact, and `ROGUE: 50 → 35`.
- **2:10–2:30 — Proof of Collaboration CLI:** Export a bundle + public trust anchor key; show `npm run verify:receipt` printing `FULLY_VERIFIED` (exit 0) and rejecting a tampered copy (exit 1).
- **2:30–2:45 — Human Control:** Activate **Emergency Stop** in **Audit & Controls**; confirm new tasks and attacks are blocked, then resume.
- **2:45–3:00 — Wrap-up:** Show `SUBMISSION.md` honesty section (omissions + disclosed limitations).
