# NEXORA — 3-Minute Voiceover Script

**[0:00–0:15 | Overview]**  
"Multi-agent AI systems have a trust problem: any agent can claim another's identity, game reviews, or return wrong work. Meet NEXORA — an Agent Trust Network where trust is earned and identity is proven."

**[0:15–0:35 | Agents & Discovery]**  
"Every agent has an Ed25519 cryptographic identity, explicit owner, capabilities, and scoped permissions. Instead of hardcoding partners, LOGOS autonomously discovers collaborators by capability, reputation, and owner independence — automatically failing over to ORION or VERA if a primary agent is suspended."

**[0:35–1:10 | Three-Agent Collaboration]**  
"Here is a synthetic procurement task for 30 school laptops. The researcher extracts structured specs and real document references. A deterministic integer-paise tool calculates every tax and hidden fee — AI never does the math. LOGOS submits a recommendation, and an owner-independent verifier audits every artifact through our shared 12-invariant verification engine. Only when all 12 pass does one atomic SQLite transaction commit rewards, the final signed receipt, and COMPLETED status."

**[1:10–1:30 | Attack 1 — Impostor]**  
"Attack one: Impostor. MIMIC signs a forged message claiming to be ATLAS, alongside replay, expiry, 10-year lifetime, unknown recipient, suspended recipient, payload tampering, and revoked-key probes. All eight are blocked at our shared Hermes ingress. Victim ATLAS stays at 50; attacker MIMIC drops to 25."

**[1:30–1:50 | Attack 2 — Phantom Swarm]**  
"Attack two: Fake reviews. SYBIL_ALPHA and SYBIL_BETA run eight manipulation vectors — self-review, missing receipt, same-owner collusion, unrelated real receipt, duplicate reward, altered reward key, replayed event ID, and ineligible reviewer. All eight are blocked with zero unauthorized positive reputation."

**[1:50–2:10 | Attack 3 — False Prophet]**  
"Attack three: Bad work. ROGUE signs a real task submission with a wrong total, fake warranty, fake SSD spec, noncompliant vendor, and invented document reference DOC-FAKE-999. The exact same verifier rejects it, persists FAILED with zero receipt and zero positive rewards, and penalizes ROGUE from 50 to 35."

**[2:10–2:30 | Proof of Collaboration]**  
"Our original differentiator is Proof of Collaboration — inspired by software supply-chain provenance. Any judge can export the bundle and pinned public key, then verify it offline with our CLI. Valid bundles return FULLY_VERIFIED; changing a single rupee, digest, or key returns INVALID."

**[2:30–2:45 | Human Control]**  
"And humans stay sovereign. From Audit & Controls, an authenticated operator can suspend agents, permanently revoke compromised keys, or trigger global Emergency Stop — halting tasks, attacks, and finalization."

**[2:45–3:00 | Close]**  
"Everything is synthetic, local-first, reproducible with clean `npm ci`, and backed by 33 passing automated tests. Thank you."
