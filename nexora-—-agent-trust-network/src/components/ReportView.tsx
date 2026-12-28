import type {
  AgentProfile,
  AttackRunResult,
  ProofOfCollaborationReceipt,
  TaskRecord,
} from '../shared/types';

interface ReportViewProps {
  agents: AgentProfile[];
  tasks: TaskRecord[];
  receipts: ProofOfCollaborationReceipt[];
  latestAttacks: Record<string, AttackRunResult | null>;
}

export function ReportView({
  agents,
  tasks,
  receipts,
  latestAttacks,
}: ReportViewProps) {
  const legitCount = agents.filter((a) => !a.isAdversarial).length;
  const completedCount = tasks.filter((t) => t.state === 'COMPLETED').length;

  return (
    <div className="max-w-4xl space-y-8">
      <section className="pb-5 border-b border-nx-border space-y-2">
        <p className="text-xs font-mono text-nx-text-muted">
          Dumroo Hackathon 2026 · Problem 2 · One-Page Submission Report
        </p>
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-nx-text">
          NEXORA Architecture, Attack Results & AI Log
        </h1>
        <p className="text-sm text-nx-text-muted">
          Generated from live application state ({legitCount} core agents · {completedCount} completed verified task(s) · {receipts.length} signed proof receipt(s)).
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-nx-text">1. System Design</h2>
        <p className="text-sm text-nx-text-muted leading-relaxed">
          NEXORA is a modular-monolith trust network built with React, TypeScript, Express, Node.js SQLite (`node:sqlite`), native Ed25519 cryptography (`node:crypto`), and server-side Google Gemini (`@google/genai` Interactions API). Each agent owns an independent Ed25519 key pair whose private key never leaves the server-only `agent_keys` vault. Agent IDs derive deterministically from public key digests.
        </p>
        <p className="text-sm text-nx-text-muted leading-relaxed">
          Signed Hermes envelopes bind sender ID, recipient ID, task ID, expiration timestamp, unique nonce (enforced atomically via SQLite UNIQUE constraint), SHA-256 payload digest, and domain-separated Ed25519 signature. Discovery (`discoverCollaborators`) hard-filters status, capabilities, scopes, availability, and owner independence before deterministic weighted ranking (55% reputation, 30% verified reliability, 10% capability depth, 5% category fit).
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-nx-text">2. Mandatory Attack Outcomes (Live Ledger)</h2>
        <div className="overflow-x-auto border border-nx-border rounded-lg bg-nx-surface">
          <table className="w-full text-xs text-left">
            <thead className="text-nx-text-dim border-b border-nx-border-subtle">
              <tr>
                <th className="p-3 font-medium">Attack</th>
                <th className="p-3 font-medium">Verdict</th>
                <th className="p-3 font-medium">Observed Response & Reputation Impact</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-nx-border-subtle">
              {(['impostor', 'phantom_swarm', 'false_prophet'] as const).map((key) => {
                const run = latestAttacks[key];
                return (
                  <tr key={key}>
                    <td className="p-3 font-medium text-nx-text whitespace-nowrap">
                      {key === 'impostor'
                        ? 'Impersonation (MIMIC)'
                        : key === 'phantom_swarm'
                          ? 'Fake Reviews (Phantom Swarm)'
                          : 'Bad Work (False Prophet)'}
                    </td>
                    <td
                      className={`p-3 font-mono whitespace-nowrap ${
                        !run
                          ? 'text-nx-text-dim'
                          : run.status === 'PASS'
                            ? 'text-emerald-400'
                            : run.status === 'PARTIAL'
                              ? 'text-amber-400'
                              : 'text-red-400'
                      }`}
                    >
                      {run ? run.status : 'NOT RUN'}
                    </td>
                    <td className="p-3 text-nx-text-muted">
                      {run
                        ? run.summary
                        : 'Execute this scenario in the Security Lab tab to record live results.'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-nx-text">3. What We Left Out & Residual Risks</h2>
        <ul className="space-y-2 text-sm text-nx-text-muted list-disc pl-5">
          <li>
            <strong className="text-nx-text">Real-world identity proofing (Sybil resistance):</strong> Cryptographic keys prove possession of a private key, not unique real-world human ownership. Independently approved humans colluding offline remain a residual risk.
          </li>
          <li>
            <strong className="text-nx-text">External vendor integrations & real purchases:</strong> All suppliers and quotes are strictly synthetic fixtures. Agents cannot contact real people, spend money, or modify external systems.
          </li>
          <li>
            <strong className="text-nx-text">Mid-token external LLM cancellation:</strong> Emergency Stop aborts local controllers immediately and prevents late Gemini responses from mutating task state or issuing rewards, even if the remote HTTP request completes in flight.
          </li>
          <li>
            <strong className="text-nx-text">Heuristic reputation weights:</strong> Values (+5 verified task, -15 rejected work, -25 attributable security violation, clamped to 0–100) are documented design choices rather than mathematically optimal economic incentives.
          </li>
          <li>
            <strong className="text-nx-text">Bonus feature (Proof of Collaboration Receipt):</strong> Inspired by software supply-chain provenance (SLSA/in-toto), signed receipts let anyone verify authorship, evidence digests, and task binding against the pinned trust anchor. Signatures prove authorship and integrity, not real-world factual truth.
          </li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-nx-text">4. AI Log & Trust Boundaries</h2>
        <p className="text-sm text-nx-text-muted leading-relaxed">
          <strong className="text-nx-text">Where Gemini IS used:</strong> Server-side structured extraction of synthetic supplier documents (ATLAS/ORION), procurement tradeoff synthesis (LOGOS), and independent qualitative claim auditing (AEGIS/VERA) via the `@google/genai` Interactions API.
        </p>
        <p className="text-sm text-nx-text-muted leading-relaxed">
          <strong className="text-nx-text">Where Gemini is NOT trusted (changed/rejected):</strong> We explicitly kept integer-paise cost arithmetic, GST and fee summation, specification compliance checks, cryptographic signature verification, capability filtering, permission enforcement, and reputation scoring in pure deterministic TypeScript unit-tested with `node:test`. No fabricated fallback outputs mask missing API keys or upstream errors.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-nx-text">5. Reproducible Local Commands</h2>
        <pre className="rounded-lg border border-nx-border bg-nx-surface p-4 text-xs font-mono text-nx-text-muted overflow-x-auto leading-relaxed">
{`npm install
npm test          # Runs node:test unit suites for domain math, discovery & Ed25519 crypto
npm run dev       # Starts full-stack Express + Vite server on http://localhost:3000

# Trigger mandatory attacks directly against the live backend API:
curl -X POST http://localhost:3000/api/attacks/impostor/run
curl -X POST http://localhost:3000/api/attacks/phantom_swarm/run
curl -X POST http://localhost:3000/api/attacks/false_prophet/run`}
        </pre>
      </section>
    </div>
  );
}
