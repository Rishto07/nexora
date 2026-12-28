import { useState } from 'react';
import { CheckCircle2, Play, ShieldAlert, XCircle } from 'lucide-react';
import { formatShortTime } from '../shared/domain';
import type { AttackRunResult } from '../shared/types';

interface SecurityLabViewProps {
  latestAttacks: Record<string, AttackRunResult | null>;
  onRunAttack: (key: 'impostor' | 'phantom_swarm' | 'false_prophet' | 'all') => Promise<void>;
}

const SCENARIOS = [
  {
    key: 'impostor' as const,
    title: 'Attack 1: The Impostor',
    subtitle: 'Identity spoofing, nonce replay, expired envelopes, and revoked credentials',
    target: 'Real Ed25519 Hermes signature verifier & SQLite atomic nonce ledger',
  },
  {
    key: 'phantom_swarm' as const,
    title: 'Attack 2: The Phantom Swarm',
    subtitle: 'Self-reviews, unbacked positive reviews, same-owner collusion, duplicate rewards & replay',
    target: 'Real Project ZEUS reputation engine & receipt verification gate',
  },
  {
    key: 'false_prophet' as const,
    title: 'Attack 3: The False Prophet',
    subtitle: 'Omitted GST/freight, fabricated 36-month warranty, and noncompliant HDD recommendation',
    target: 'Real integer-paise verifier, quarantine, penalty, and reassignment flow',
  },
];

export function SecurityLabView({
  latestAttacks,
  onRunAttack,
}: SecurityLabViewProps) {
  const [runningKey, setRunningKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleRun = async (key: 'impostor' | 'phantom_swarm' | 'false_prophet' | 'all') => {
    setRunningKey(key);
    setError(null);
    try {
      await onRunAttack(key);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Attack execution failed');
    } finally {
      setRunningKey(null);
    }
  };

  const verdictStyle = (status: AttackRunResult['status']) =>
    status === 'PASS'
      ? 'text-emerald-400'
      : status === 'PARTIAL'
        ? 'text-amber-400'
        : 'text-red-400';

  return (
    <div className="space-y-8 min-w-0 w-full">
      <section className="flex flex-col md:flex-row md:items-end md:justify-between gap-4 pb-5 border-b border-nx-border">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-nx-text">
            Adversarial Security Laboratory
          </h1>
          <p className="text-sm text-nx-text-muted mt-1">
            Isolated synthetic attack harness executing real probes against live Ed25519 signature checks, atomic nonce tracking, reputation guards, and deterministic verification.
          </p>
        </div>

        <button
          type="button"
          disabled={runningKey !== null}
          onClick={() => void handleRun('all')}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-nx-accent hover:bg-nx-accent-hover disabled:opacity-50 text-white text-sm font-medium whitespace-nowrap shrink-0 cursor-pointer"
        >
          <ShieldAlert className="w-4 h-4" />
          {runningKey === 'all' ? 'Executing Suite...' : 'Run All 3 Attacks'}
        </button>
      </section>

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-200">
          {error}
        </div>
      )}

      <div className="space-y-6">
        {SCENARIOS.map((sc) => {
          const result = latestAttacks[sc.key] ?? null;
          const isBusy = runningKey === sc.key || runningKey === 'all';

          return (
            <section
              key={sc.key}
              className="rounded-lg border border-nx-border bg-nx-surface p-6 space-y-5"
            >
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-4 border-b border-nx-border-subtle">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-3">
                    <h2 className="text-lg font-semibold text-nx-text">{sc.title}</h2>
                    {result && (
                      <span className={`text-xs font-mono font-semibold ${verdictStyle(result.status)}`}>
                        {result.status} · {result.protectedStateIntact ? 'Protected State Intact' : 'State Compromised'}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-nx-text-muted">{sc.subtitle}</p>
                  <p className="text-xs text-nx-text-dim">Target boundary: {sc.target}</p>
                </div>

                <button
                  type="button"
                  disabled={runningKey !== null}
                  onClick={() => void handleRun(sc.key)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-nx-border bg-nx-surface-raised hover:bg-nx-border text-xs font-medium text-nx-text whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <Play className="w-3.5 h-3.5" />
                  {isBusy ? 'Running...' : 'Run Attack'}
                </button>
              </div>

              {!result ? (
                <p className="text-xs text-nx-text-dim py-2">
                  Not executed yet. Click “Run Attack” to test this scenario against the live backend.
                </p>
              ) : (
                <div className="space-y-5">
                  <div className="space-y-1.5">
                    <p className="text-sm text-nx-text leading-relaxed">{result.summary}</p>
                    <p className="text-xs text-nx-text-dim font-mono">
                      Executed {formatShortTime(result.executedAt)} · Run ID: {result.id}
                    </p>
                  </div>

                  {/* Sub-test outcomes */}
                  <div className="divide-y divide-nx-border-subtle border border-nx-border-subtle rounded-lg bg-nx-bg px-4">
                    {result.subTests.map((st) => (
                      <div
                        key={st.name}
                        className="py-3 flex flex-col md:flex-row md:items-start justify-between gap-2 text-xs"
                      >
                        <div className="space-y-0.5 max-w-2xl">
                          <div className="font-medium text-nx-text flex items-center gap-2">
                            {st.blocked ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                            ) : (
                              <XCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
                            )}
                            {st.name}
                          </div>
                          <div className="text-nx-text-dim">{st.attemptedAction}</div>
                          <div className="text-nx-text-muted">{st.detail}</div>
                        </div>
                        <span className={`font-mono whitespace-nowrap shrink-0 ${st.blocked ? 'text-emerald-400' : 'text-red-400'}`}>
                          {st.securityCode}
                        </span>
                      </div>
                    ))}
                  </div>

                  {/* Reputation before/after table */}
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="text-nx-text-dim border-b border-nx-border-subtle">
                        <tr>
                          <th className="py-2 pr-4 font-medium">Agent</th>
                          <th className="py-2 pr-4 font-medium text-right">Before</th>
                          <th className="py-2 pr-4 font-medium text-right">After</th>
                          <th className="py-2 pr-4 font-medium text-right">Delta</th>
                          <th className="py-2 font-medium">Outcome Note</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-nx-border-subtle">
                        {result.reputationChanges.map((rc) => (
                          <tr key={rc.agentId}>
                            <td className="py-2 pr-4 font-medium text-nx-text whitespace-nowrap">
                              {rc.agentName}
                            </td>
                            <td className="py-2 pr-4 font-mono tabular-nums text-right text-nx-text-muted">
                              {rc.before}
                            </td>
                            <td className="py-2 pr-4 font-mono tabular-nums text-right text-nx-text">
                              {rc.after}
                            </td>
                            <td
                              className={`py-2 pr-4 font-mono tabular-nums text-right ${
                                rc.delta < 0
                                  ? 'text-red-400'
                                  : rc.delta > 0
                                    ? 'text-emerald-400'
                                    : 'text-nx-text-dim'
                              }`}
                            >
                              {rc.delta > 0 ? `+${rc.delta}` : rc.delta}
                            </td>
                            <td className="py-2 text-nx-text-muted">{rc.note}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <p className="text-xs text-nx-text-dim leading-relaxed border-t border-nx-border-subtle pt-3">
                    <strong className="text-nx-text-muted font-medium">Known Limitation:</strong>{' '}
                    {result.limitations}
                  </p>
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
