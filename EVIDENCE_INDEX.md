# NEXORA — Final Evidence Index

All files in `evidence/final/` are sanitized (zero API keys, passwords, Bearer tokens, or private keys).

| File | Source | What It Proves |
|---|---|---|
| `evidence/final/live-gemini-verified.json` | Live isolated production run recorded at commit `5746816` | Genuine `LIVE_GEMINI` 3-agent collaboration on `gemini-3.5-flash-lite` (`3/3` calls, `0` retries, `26,467ms`, `isLiveGemini: true`, receipt `rcpt_a9f726f0-6c7`, `FULLY_VERIFIED`). |
| `evidence/final/browser-e2e-summary.json` | Interactive browser subagent runs on `b01e3f4` (desktop) & `730e3a1` (mobile) | Desktop `1440×900` `8/8` PASS, mobile `390×844` zero page-level overflow (`382px ≤ 390px`), `0` console errors. |
| `evidence/final/receipt-tamper-matrix.json` | Offline CLI (`scripts/verify-receipt.ts`) runs on `04af941` & `b01e3f4` | Valid bundle `FULLY_VERIFIED` (exit `0`), all `21/21` tested tamper mutations rejected / downgraded. |
| `evidence/phase05/attack-results.json` | Isolated Phase 05 production attack run | Historical measured Impostor (`8/8`), Phantom Swarm (`8/8`), and False Prophet (`FAILED`, `receiptId: null`) outcomes. |
| `evidence/phase05/requirement-matrix.md` | Dumroo Problem 2 traceability review | Historical requirement mapping preserved as captured in Phase 05. |
| `FINAL_LIVE_BROWSER_VERIFICATION.md` | Root report | Full details of `LIVE_GEMINI_VERIFIED` and browser E2E verification. |
| `AI_LOG.md` | Root log | Honest chronological AI usage & bug-fix record across Phases 01–10 + Final Seal + Final Crown. |
