import { useEffect, useState } from 'react';
import { Search, ShieldOff, ShieldCheck, Ban } from 'lucide-react';
import { formatShortTime, truncateHash } from '../shared/domain';
import type {
  AgentProfile,
  DiscoveryResult,
  ReputationEvent,
} from '../shared/types';
import { GeometricAvatar } from './GeometricAvatar';

interface AgentsDiscoveryViewProps {
  agents: AgentProfile[];
  reputationEvents: ReputationEvent[];
  selectedAgentId: string | null;
  onSelectAgent: (id: string) => void;
  operatorAuthenticated: boolean;
  onOpenControls: () => void;
  onUpdateStatus: (
    agentId: string,
    status: 'active' | 'suspended' | 'revoked',
    reason: string
  ) => Promise<void>;
  onRunDiscovery: (query: {
    requestorAgentId: string;
    requiredCapabilities: string[];
    requiredScopes: string[];
    taskCategory?: string;
    requireOwnerIndependenceFrom?: string[];
  }) => Promise<DiscoveryResult>;
}

const DISCOVERY_PRESETS = [
  {
    key: 'researcher',
    label: 'Discover Research Extractor',
    capabilities: ['document_extraction', 'evidence_structuring'],
    scopes: ['evidence.extract', 'contribution.submit'],
    independentFromRequestor: false,
  },
  {
    key: 'verifier',
    label: 'Discover Independent Verifier',
    capabilities: ['independent_verification', 'constraint_audit'],
    scopes: ['evidence.read', 'result.verify', 'contribution.submit'],
    independentFromRequestor: true,
  },
] as const;

export function AgentsDiscoveryView({
  agents,
  reputationEvents,
  selectedAgentId,
  onSelectAgent,
  operatorAuthenticated,
  onOpenControls,
  onUpdateStatus,
  onRunDiscovery,
}: AgentsDiscoveryViewProps) {
  const [filterMode, setFilterMode] = useState<'legitimate' | 'adversarial' | 'all'>('legitimate');
  const [presetKey, setPresetKey] = useState<'researcher' | 'verifier'>('verifier');
  const [discoveryResult, setDiscoveryResult] = useState<DiscoveryResult | null>(null);
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);
  const [busyStatus, setBusyStatus] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  const logos = agents.find((a) => a.name === 'LOGOS' && !a.isAdversarial);

  const filtered = agents.filter((a) => {
    if (filterMode === 'legitimate') return !a.isAdversarial;
    if (filterMode === 'adversarial') return a.isAdversarial;
    return true;
  });

  const activeAgent =
    agents.find((a) => a.id === selectedAgentId) ??
    filtered[0] ??
    agents[0] ??
    null;

  const agentHistory = activeAgent
    ? reputationEvents.filter((e) => e.agentId === activeAgent.id)
    : [];

  const executeDiscovery = async (key: 'researcher' | 'verifier') => {
    if (!logos) return;
    setDiscoveryError(null);
    const preset = DISCOVERY_PRESETS.find((p) => p.key === key)!;
    try {
      const res = await onRunDiscovery({
        requestorAgentId: logos.id,
        requiredCapabilities: [...preset.capabilities],
        requiredScopes: [...preset.scopes],
        taskCategory: 'procurement',
        requireOwnerIndependenceFrom: preset.independentFromRequestor ? [logos.id] : undefined,
      });
      setDiscoveryResult(res);
    } catch (err) {
      setDiscoveryError(err instanceof Error ? err.message : 'Discovery failed');
    }
  };

  useEffect(() => {
    if (logos) {
      void executeDiscovery(presetKey);
    }
    // Re-run whenever agent status/reputation changes so suspension switch is immediately visible
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presetKey, agents]);

  const handleStatusChange = async (status: 'active' | 'suspended' | 'revoked') => {
    if (!activeAgent) return;
    if (!operatorAuthenticated) {
      onOpenControls();
      return;
    }
    setBusyStatus(true);
    setStatusError(null);
    try {
      await onUpdateStatus(
        activeAgent.id,
        status,
        `Operator set ${activeAgent.name} to ${status} from Identity Registry`
      );
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Failed to update status');
    } finally {
      setBusyStatus(false);
    }
  };

  const statusTextClass = (s: AgentProfile['status']) =>
    s === 'active' ? 'text-emerald-400' : s === 'suspended' ? 'text-amber-400' : 'text-red-400';

  return (
    <div className="space-y-8">
      <section className="flex flex-col md:flex-row md:items-end md:justify-between gap-4 pb-5 border-b border-nx-border">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-nx-text">
            Agent Identity Registry & Discovery
          </h1>
          <p className="text-sm text-nx-text-muted mt-1">
            Cryptographic Ed25519 keys prove key possession, not unique real-world human identity. Private keys remain isolated server-side.
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-nx-surface border border-nx-border rounded-lg self-start">
          {(['legitimate', 'adversarial', 'all'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => setFilterMode(mode)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                filterMode === mode
                  ? 'bg-nx-surface-raised text-nx-text'
                  : 'text-nx-text-muted hover:text-nx-text'
              }`}
            >
              {mode === 'legitimate'
                ? 'Core Network'
                : mode === 'adversarial'
                  ? 'Lab Probes'
                  : 'All Identities'}
            </button>
          ))}
        </div>
      </section>

      {/* Master-Detail split: Agent list + full identity inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-5 rounded-lg border border-nx-border bg-nx-surface divide-y divide-nx-border-subtle">
          {filtered.length === 0 ? (
            <div className="p-6 text-sm text-nx-text-muted">
              No identities match this filter. Run a Security Lab attack to spawn adversarial test probes.
            </div>
          ) : (
            filtered.map((agent) => {
              const selected = activeAgent?.id === agent.id;
              return (
                <button
                  key={agent.id}
                  type="button"
                  onClick={() => onSelectAgent(agent.id)}
                  className={`w-full text-left p-4 flex items-center gap-3.5 transition-colors cursor-pointer ${
                    selected ? 'bg-nx-surface-raised' : 'hover:bg-nx-surface-raised/60'
                  }`}
                >
                  <GeometricAvatar agent={agent} size={42} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-nx-text truncate">
                        {agent.name}
                      </span>
                      <span className="text-xs font-mono tabular-nums text-nx-text">
                        {agent.reputation}/100
                      </span>
                    </div>
                    <div className="text-xs text-nx-text-muted truncate mt-0.5">
                      {agent.roleTitle}
                    </div>
                    <div className="text-xs text-nx-text-dim mt-1">
                      <span className={statusTextClass(agent.status)}>{agent.status}</span>
                      <span aria-hidden="true"> · </span>
                      <span>{agent.ownerName}</span>
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="xl:col-span-7 rounded-lg border border-nx-border bg-nx-surface p-6 space-y-6">
          {!activeAgent ? (
            <p className="text-sm text-nx-text-muted">Select an agent to inspect its cryptographic profile.</p>
          ) : (
            <>
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-5 border-b border-nx-border-subtle">
                <div className="flex items-start gap-4">
                  <GeometricAvatar agent={activeAgent} size={52} />
                  <div className="space-y-1">
                    <h2 className="text-xl font-bold text-nx-text">{activeAgent.name}</h2>
                    <div className="text-xs text-nx-text-muted">
                      <span>{activeAgent.roleTitle}</span>
                      <span aria-hidden="true"> · </span>
                      <span className={statusTextClass(activeAgent.status)}>
                        {activeAgent.status}
                      </span>
                      <span aria-hidden="true"> · </span>
                      <span>{activeAgent.availability}</span>
                    </div>
                    <p className="text-xs font-mono text-nx-text-dim">{activeAgent.id}</p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {activeAgent.status !== 'active' && (
                    <button
                      type="button"
                      disabled={busyStatus}
                      onClick={() => void handleStatusChange('active')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20 text-xs font-medium whitespace-nowrap cursor-pointer"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      Restore
                    </button>
                  )}
                  {activeAgent.status === 'active' && (
                    <button
                      type="button"
                      disabled={busyStatus}
                      onClick={() => void handleStatusChange('suspended')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20 text-xs font-medium whitespace-nowrap cursor-pointer"
                    >
                      <ShieldOff className="w-3.5 h-3.5" />
                      Suspend
                    </button>
                  )}
                  {activeAgent.status !== 'revoked' && (
                    <button
                      type="button"
                      disabled={busyStatus}
                      onClick={() => void handleStatusChange('revoked')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/20 text-xs font-medium whitespace-nowrap cursor-pointer"
                    >
                      <Ban className="w-3.5 h-3.5" />
                      Revoke Key
                    </button>
                  )}
                </div>
              </div>

              {statusError && (
                <p className="text-xs text-red-300">{statusError}</p>
              )}
              {!operatorAuthenticated && (
                <p className="text-xs text-nx-text-dim">
                  Suspend, restore, and revoke actions require operator sign-in in Audit & Controls.
                </p>
              )}

              <p className="text-sm text-nx-text-muted leading-relaxed">
                {activeAgent.description}
              </p>

              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4 text-xs">
                <div>
                  <dt className="text-nx-text-dim">Owner Account</dt>
                  <dd className="text-nx-text mt-1">
                    {activeAgent.ownerName} · {activeAgent.ownerOrg}
                  </dd>
                </div>
                <div>
                  <dt className="text-nx-text-dim">Model & Provider</dt>
                  <dd className="text-nx-text mt-1 font-mono">
                    {activeAgent.modelProvider} / {activeAgent.modelName}
                  </dd>
                </div>
                <div>
                  <dt className="text-nx-text-dim">Ed25519 Key Fingerprint</dt>
                  <dd className="text-nx-text mt-1 font-mono">{activeAgent.keyFingerprint}</dd>
                </div>
                <div>
                  <dt className="text-nx-text-dim">Track Record</dt>
                  <dd className="text-nx-text mt-1 tabular-nums">
                    Rep {activeAgent.reputation}/100 · {activeAgent.verifiedTaskCount} verified ·{' '}
                    {activeAgent.rejectedTaskCount} rejected · {activeAgent.securityIncidentCount} incidents
                  </dd>
                </div>
                <div>
                  <dt className="text-nx-text-dim">Published Capabilities</dt>
                  <dd className="text-nx-text mt-1 font-mono">
                    {activeAgent.capabilities.join(' · ')}
                  </dd>
                </div>
                <div>
                  <dt className="text-nx-text-dim">Permission Scopes</dt>
                  <dd className="text-nx-text mt-1 font-mono">
                    {activeAgent.scopes.join(' · ')}
                  </dd>
                </div>
              </dl>

              <div className="pt-4 border-t border-nx-border-subtle space-y-2">
                <div className="text-xs text-nx-text-dim">
                  Ed25519 Public Key (Proof of Possession: {truncateHash(activeAgent.proofOfPossession, 12, 8)})
                </div>
                <pre className="text-[11px] font-mono text-nx-text-muted bg-nx-bg border border-nx-border-subtle rounded-md p-3 overflow-x-auto">
                  {activeAgent.publicKeyPem}
                </pre>
              </div>

              <div className="pt-4 border-t border-nx-border-subtle space-y-3">
                <h3 className="text-sm font-semibold text-nx-text">Evidence-Based Reputation History</h3>
                {agentHistory.length === 0 ? (
                  <p className="text-xs text-nx-text-muted">
                    Baseline score {activeAgent.reputation}/100. No verified task receipts or incident events recorded yet.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="text-nx-text-dim border-b border-nx-border-subtle">
                        <tr>
                          <th className="py-2 pr-3 font-medium">Event</th>
                          <th className="py-2 pr-3 font-medium">Outcome</th>
                          <th className="py-2 pr-3 font-medium text-right">Score</th>
                          <th className="py-2 font-medium text-right">Time</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-nx-border-subtle">
                        {agentHistory.slice(0, 8).map((ev) => (
                          <tr key={ev.id}>
                            <td className="py-2.5 pr-3 text-nx-text">
                              <div>{ev.eventType}</div>
                              <div className="text-nx-text-dim mt-0.5">{ev.reason}</div>
                            </td>
                            <td className={`py-2.5 pr-3 whitespace-nowrap ${ev.accepted ? 'text-emerald-400' : 'text-amber-400'}`}>
                              {ev.accepted ? 'Applied' : 'Blocked'}
                            </td>
                            <td className="py-2.5 pr-3 font-mono tabular-nums text-right whitespace-nowrap text-nx-text">
                              {ev.previousScore} → {ev.newScore}{' '}
                              <span className={ev.delta > 0 ? 'text-emerald-400' : ev.delta < 0 ? 'text-red-400' : 'text-nx-text-dim'}>
                                ({ev.delta > 0 ? `+${ev.delta}` : ev.delta})
                              </span>
                            </td>
                            <td className="py-2.5 font-mono text-nx-text-dim text-right whitespace-nowrap">
                              {formatShortTime(ev.timestamp)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Live Capability Discovery Simulator */}
      <section className="rounded-lg border border-nx-border bg-nx-surface p-6 space-y-5">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 pb-4 border-b border-nx-border-subtle">
          <div>
            <h2 className="text-base font-semibold text-nx-text flex items-center gap-2">
              <Search className="w-4 h-4 text-blue-400" />
              Live Autonomous Discovery Simulator
            </h2>
            <p className="text-xs text-nx-text-muted mt-1">
              Simulates LOGOS querying the registry without hardcoded partner IDs. Suspend AEGIS or ATLAS above to watch selection switch automatically to VERA or ORION.
            </p>
          </div>
          <div className="flex items-center gap-1 p-1 bg-nx-bg border border-nx-border rounded-lg self-start">
            {DISCOVERY_PRESETS.map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => setPresetKey(p.key)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  presetKey === p.key
                    ? 'bg-nx-surface-raised text-nx-text'
                    : 'text-nx-text-muted hover:text-nx-text'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {discoveryError && <p className="text-xs text-red-400">{discoveryError}</p>}

        {discoveryResult && (
          <div className="space-y-4">
            <div className="text-sm text-nx-text">
              <span className="text-nx-text-muted">Selected partner:</span>{' '}
              <strong className="font-semibold text-blue-300">
                {discoveryResult.selectedAgentName ?? 'None (no eligible candidate)'}
              </strong>
              <span className="text-nx-text-dim mx-2">·</span>
              <span className="text-xs text-nx-text-muted">{discoveryResult.explanation}</span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="text-nx-text-dim border-b border-nx-border-subtle">
                  <tr>
                    <th className="py-2 pr-4 font-medium">Candidate</th>
                    <th className="py-2 pr-4 font-medium">Owner</th>
                    <th className="py-2 pr-4 font-medium">Eligibility</th>
                    <th className="py-2 pr-4 font-medium text-right">Score</th>
                    <th className="py-2 font-medium">Reasoning / Rejection Constraints</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-nx-border-subtle">
                  {discoveryResult.candidates.map((c) => (
                    <tr
                      key={c.agentId}
                      className={c.selected ? 'bg-blue-500/10' : ''}
                    >
                      <td className="py-2.5 pr-4 font-medium text-nx-text whitespace-nowrap">
                        {c.agentName}
                        {c.selected ? ' (Selected)' : ''}
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-nx-text-muted whitespace-nowrap">
                        {c.ownerId}
                      </td>
                      <td className={`py-2.5 pr-4 whitespace-nowrap ${c.eligible ? 'text-emerald-400' : 'text-nx-text-dim'}`}>
                        {c.eligible ? 'Eligible' : 'Filtered out'}
                      </td>
                      <td className="py-2.5 pr-4 font-mono tabular-nums text-right text-nx-text">
                        {c.scoreBreakdown ? c.scoreBreakdown.totalScore.toFixed(1) : '—'}
                      </td>
                      <td className="py-2.5 text-nx-text-muted">
                        {c.eligible && c.scoreBreakdown
                          ? `Rep ${c.scoreBreakdown.reputationScore} + Rel ${c.scoreBreakdown.reliabilityScore} + Cap ${c.scoreBreakdown.capabilityBonus} + Cat ${c.scoreBreakdown.categoryBonus}`
                          : c.rejectionReasons.join('; ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
