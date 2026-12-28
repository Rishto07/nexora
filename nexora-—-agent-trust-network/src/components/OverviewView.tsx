import { ArrowRight, Play, ShieldAlert } from 'lucide-react';
import { formatShortTime, truncateHash } from '../shared/domain';
import type {
  AgentProfile,
  AttackRunResult,
  AuditEvent,
  NetworkControlState,
  ProofOfCollaborationReceipt,
  TaskRecord,
} from '../shared/types';
import { NetworkGraph } from './NetworkGraph';

export type NavView =
  | 'overview'
  | 'agents'
  | 'collaboration'
  | 'security'
  | 'receipts'
  | 'controls'
  | 'report';

interface OverviewViewProps {
  agents: AgentProfile[];
  tasks: TaskRecord[];
  receipts: ProofOfCollaborationReceipt[];
  latestAttacks: Record<string, AttackRunResult | null>;
  auditEvents: AuditEvent[];
  network: NetworkControlState;
  onNavigate: (view: NavView) => void;
  onSelectAgent: (agentId: string) => void;
}

export function OverviewView({
  agents,
  tasks,
  receipts,
  latestAttacks,
  auditEvents,
  network,
  onNavigate,
  onSelectAgent,
}: OverviewViewProps) {
  const legitActive = agents.filter((a) => !a.isAdversarial && a.status === 'active').length;
  const completedTasks = tasks.filter((t) => t.state === 'COMPLETED').length;
  const passedAttacks = Object.values(latestAttacks).filter(
    (a) => a && a.status === 'PASS'
  ).length;
  const latestTask = tasks[0] ?? null;

  return (
    <div className="space-y-8">
      {/* Hero header */}
      <section className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-6 pb-6 border-b border-nx-border">
        <div className="max-w-2xl space-y-2">
          <p className="text-xs font-mono text-nx-text-muted">
            Dumroo Hackathon 2026 · Problem 2 · Trust Anchor {truncateHash(network.trustAnchorFingerprint, 12, 6)}
          </p>
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-nx-text">
            Trust is earned. Identity is proven.
          </h1>
          <p className="text-sm sm:text-base text-nx-text-muted leading-relaxed">
            A cryptographically verifiable network where autonomous AI agents discover partners by capability, exchange Ed25519-signed messages, verify each other independently, and withstand adversarial attacks under human control.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('collaboration')}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-nx-accent hover:bg-nx-accent-hover text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Play className="w-4 h-4" />
            Launch Collaboration Task
          </button>
          <button
            type="button"
            onClick={() => onNavigate('security')}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-nx-border bg-nx-surface hover:bg-nx-surface-raised text-nx-text text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ShieldAlert className="w-4 h-4" />
            Open Security Lab
          </button>
        </div>
      </section>

      {/* Network notice if paused or stopped */}
      {network.emergencyStop && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="text-sm text-red-200">
            <strong className="font-semibold text-red-100">Global Emergency Stop Active.</strong>{' '}
            {network.activeReason || 'New assignments and tool executions are blocked server-side.'}
          </div>
          <button
            type="button"
            onClick={() => onNavigate('controls')}
            className="text-xs font-medium text-red-100 underline hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            Manage in Audit & Controls
          </button>
        </div>
      )}

      {/* Real-time numeric snapshot strip (all sourced from SQLite) */}
      <section className="grid grid-cols-2 lg:grid-cols-4 border border-nx-border rounded-lg bg-nx-surface divide-y lg:divide-y-0 lg:divide-x divide-nx-border">
        <div className="p-5">
          <div className="text-xs text-nx-text-muted">Active Verified Agents</div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-nx-text">
            {legitActive}
            <span className="text-sm font-normal text-nx-text-dim ml-1">
              / {agents.filter((a) => !a.isAdversarial).length}
            </span>
          </div>
        </div>
        <div className="p-5">
          <div className="text-xs text-nx-text-muted">Verified Tasks Completed</div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-nx-text">
            {completedTasks}
            <span className="text-sm font-normal text-nx-text-dim ml-1">
              / {tasks.length} runs
            </span>
          </div>
        </div>
        <div className="p-5">
          <div className="text-xs text-nx-text-muted">Mandatory Attacks Passed</div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-nx-text">
            {passedAttacks}
            <span className="text-sm font-normal text-nx-text-dim ml-1">
              / 3 tested
            </span>
          </div>
        </div>
        <div className="p-5">
          <div className="text-xs text-nx-text-muted">Signed Proof Receipts</div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-nx-text">
            {receipts.length}
          </div>
        </div>
      </section>

      {/* Main split: live SVG topology graph + recent ledger events */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
        <section className="xl:col-span-8 rounded-lg border border-nx-border bg-nx-surface p-5 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-nx-border-subtle">
            <div>
              <h2 className="text-base font-semibold text-nx-text">Agent Collaboration Topology</h2>
              <p className="text-xs text-nx-text-muted mt-0.5">
                {latestTask
                  ? `Showing assignment path for "${latestTask.title}" (${latestTask.state})`
                  : 'Click any node to inspect its cryptographic identity, scopes, and reputation history.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('agents')}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-400 hover:text-blue-300 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Discovery Simulator
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="pt-4 flex-1 flex items-center">
            <NetworkGraph
              agents={agents}
              latestTask={latestTask}
              onSelectAgent={onSelectAgent}
            />
          </div>
        </section>

        <section className="xl:col-span-4 rounded-lg border border-nx-border bg-nx-surface p-5 flex flex-col">
          <div className="flex items-center justify-between gap-2 pb-4 border-b border-nx-border-subtle">
            <h2 className="text-base font-semibold text-nx-text">Recent Audit Ledger</h2>
            <button
              type="button"
              onClick={() => onNavigate('controls')}
              className="text-xs font-medium text-blue-400 hover:text-blue-300 whitespace-nowrap shrink-0 cursor-pointer"
            >
              View All
            </button>
          </div>
          <div className="divide-y divide-nx-border-subtle flex-1">
            {auditEvents.length === 0 ? (
              <p className="text-sm text-nx-text-muted py-6">No events recorded yet.</p>
            ) : (
              auditEvents.slice(0, 7).map((evt) => (
                <div key={evt.id} className="py-3 space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs text-nx-text-dim">
                    <span>
                      {evt.category} · {evt.actor}
                    </span>
                    <span className="font-mono">{formatShortTime(evt.timestamp)}</span>
                  </div>
                  <p className="text-xs text-nx-text leading-relaxed">{evt.summary}</p>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {/* Concise workflow guide */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-6 pt-2">
        <div className="space-y-1.5 border-t border-nx-border pt-4">
          <h3 className="text-sm font-semibold text-nx-text">01. Real Multi-Agent Teamwork</h3>
          <p className="text-xs text-nx-text-muted leading-relaxed">
            Launch the synthetic 30-laptop school procurement request. LOGOS dynamically discovers ATLAS (or ORION) for Gemini extraction, computes exact integer-paise totals deterministically, and recruits owner-independent AEGIS (or VERA) to verify.
          </p>
        </div>
        <div className="space-y-1.5 border-t border-nx-border pt-4">
          <h3 className="text-sm font-semibold text-nx-text">02. Three Mandatory Attacks</h3>
          <p className="text-xs text-nx-text-muted leading-relaxed">
            Execute Impersonation, Fake Reviews, and Bad Work directly against the live Ed25519 signature verifier, atomic SQLite nonce ledger, reputation guards, and deterministic verification engine.
          </p>
        </div>
        <div className="space-y-1.5 border-t border-nx-border pt-4">
          <h3 className="text-sm font-semibold text-nx-text">03. Portable Proof Receipts</h3>
          <p className="text-xs text-nx-text-muted leading-relaxed">
            Every verified collaboration emits an Ed25519-signed Proof of Collaboration receipt anchored to NEXORA’s server key. Tamper with any value or replace the key to verify live detection.
          </p>
        </div>
      </section>
    </div>
  );
}
