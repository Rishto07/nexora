# NEXORA — Demo Recording & Manual Browser Checklist

- [ ] Add `GEMINI_API_KEY` to `nexora-—-agent-trust-network/.env.local` if recording live Gemini (never show `.env.local` or type the key while recording).
- [ ] Run from `nexora-—-agent-trust-network`:
  ```powershell
  npm ci
  npm run build
  $env:NODE_ENV="production"; npm start
  ```
- [ ] Open `http://127.0.0.1:3000` in a clean browser window (hide bookmarks/personal tabs).
- [ ] Desktop check (`1440×900`): navigate **Overview**, **Agents & Discovery**, **Collaboration**, **Security Lab**, **Proof Receipts**, **Audit & Controls**, **Report**.
- [ ] Mobile check (`390×844` via DevTools responsive mode): verify no major horizontal overflow and Emergency Stop stays accessible.
- [ ] Sign in as operator inside **Audit & Controls** *before* recording.
- [ ] Record the ~3:00 walkthrough following `FINAL_DEMO_SCRIPT.md`.
- [ ] Verify the final video plays cleanly with readable text and contains zero API keys, passwords, or private keys.
