# NEXORA — Final Submission Checklist

Deadline: **28 December 2026, 7:00 PM IST**

## Automated / Verified Items (Complete)
- [x] Clean-install reproduction (`git archive` -> `npm ci`, `npm run lint`, `npm test`, `npm run build` all exit `0`)
- [x] `33/33` automated tests passing across domain, crypto, Phase 01–04 suites
- [x] `tsc --noEmit` (`strict: true`) — `0` errors
- [x] Vite production build — `1,671` modules, `0` warnings
- [x] Attack 1 (Impostor) — `8/8` blocked, `ATLAS: 50 → 50`, `MIMIC: 50 → 25`
- [x] Attack 2 (Phantom Swarm) — `8/8` blocked, `0` unauthorized positive rewards
- [x] Attack 3 (False Prophet) — persisted `FAILED`, `receiptId: null`, `ROGUE: 50 → 35`
- [x] Offline receipt verification CLI (`scripts/verify-receipt.ts`) — valid `FULLY_VERIFIED`, 5 tampered variants `INVALID`
- [x] `npm audit --omit=dev` — `0` vulnerabilities
- [x] Source secret scan — `0` exposed keys/tokens/private keys
- [x] Documentation complete: `README.md`, `SUBMISSION.md`, `ARCHITECTURE.md`, `SECURITY.md`, `AI_LOG.md`, `DEMO_GUIDE.md`, `DEMO_VOICEOVER.md`, `FINALIST_GUIDE.md`, `PHASE_01`–`PHASE_06` reports
- [x] Clean submission ZIP (`nexora-dumroo-submission.zip`) created without `node_modules`, `data/`, `.env*`, or secrets

## Remaining Human Actions Before 19:00 IST
- [ ] Add your valid `GEMINI_API_KEY` to `nexora-—-agent-trust-network/.env.local` (do NOT commit it)
- [ ] Run one live 3-agent collaboration in the browser to capture live Gemini evidence (`LIVE_GEMINI_NOT_VERIFIED` until run)
- [ ] Perform quick interactive visual check on desktop (`1440×900`) and mobile (`390×844`) viewports
- [ ] Export `SUBMISSION.md` to a 1-page PDF (`SUBMISSION_ONE_PAGE.pdf`) via browser Print-to-PDF or Markdown-to-PDF viewer
- [ ] Record the ~3-minute demo video following `DEMO_GUIDE.md` and `DEMO_VOICEOVER.md`
- [ ] Upload code ZIP, 1-page PDF, and demo video to the Dumroo Hackathon portal before 19:00 IST
