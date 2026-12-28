import { useState } from 'react';
import {
  KeyRound,
  LogOut,
  OctagonAlert,
  Pause,
  Play,
  XCircle,
} from 'lucide-react';
import { formatShortTime } from '../shared/domain';
import type {
  AgentProfile,
  AuditEvent,
  NetworkControlState,
  OperatorAuthStatus,
  TaskRecord,
} from '../shared/types';

interface ControlsAuditViewProps {
  network: NetworkControlState;
  operatorStatus: OperatorAuthStatus;
  agents: AgentProfile[];
  tasks: TaskRecord[];
  auditEvents: AuditEvent[];
  onBootstrapOperator: (passcode: string, label: string) => Promise<void>;
  onLoginOperator: (passcode: string) => Promise<void>;
  onLogoutOperator: () => Promise<void>;
  onEmergencyStop: (reason: string) => Promise<void>;
  onPause: (reason: string) => Promise<void>;
  onResume: () => Promise<void>;
  onCancelTask: (taskId: string) => Promise<void>;
  onUpdateAgentStatus: (
    agentId: string,
    status: 'active' | 'suspended' | 'revoked',
    reason: string
  ) => Promise<void>;
}

export function ControlsAuditView({
  network,
  operatorStatus,
  agents,
  tasks,
  auditEvents,
  onBootstrapOperator,
  onLoginOperator,
  onLogoutOperator,
  onEmergencyStop,
  onPause,
  onResume,
  onCancelTask,
  onUpdateAgentStatus,
}: ControlsAuditViewProps) {
  const [passcode, setPasscode] = useState('');
  const [label, setLabel] = useState('Human Operator');
  const [authError, setAuthError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [auditFilter, setAuditFilter] = useState<string>('all');
  const [busy, setBusy] = useState(false);

  const activeTasks = tasks.filter(
    (t) => !['COMPLETED', 'CANCELLED', 'FAILED'].includes(t.state)
  );
  const filteredEvents =
    auditFilter === 'all'
      ? auditEvents
      : auditEvents.filter((e) => e.category === auditFilter);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setBusy(true);
    try {
      if (operatorStatus.requiresBootstrap) {
        await onBootstrapOperator(passcode, label);
      } else {
        await onLoginOperator(passcode);
      }
      setPasscode('');
      setActionNotice('Operator session unlocked in memory.');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setBusy(false);
    }
  };

  const runAction = async (fn: () => Promise<void>, successMsg: string) => {
    setActionError(null);
    setActionNotice(null);
    setBusy(true);
    try {
      await fn();
      setActionNotice(successMsg);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-8 min-w-0 w-full">
      <section className="flex flex-col md:flex-row md:items-end md:justify-between gap-4 pb-5 border-b border-nx-border">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-nx-text">
            Human Control Centre & Audit Ledger
          </h1>
          <p className="text-sm text-nx-text-muted mt-1">
            Operator actions require authenticated Bearer session tokens kept in memory only. Emergency Stop cancels active abort signals and blocks in-flight results from changing protected state.
          </p>
        </div>
      </section>

      {actionError && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-200">
          {actionError}
        </div>
      )}
      {actionNotice && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-200">
          {actionNotice}
        </div>
      )}

      {/* Operator Auth & Emergency Stop Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <section className="lg:col-span-5 rounded-lg border border-nx-border bg-nx-surface p-6 space-y-4">
          <h2 className="text-base font-semibold text-nx-text flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-blue-400" />
            Operator Authentication
          </h2>

          {operatorStatus.authenticated ? (
            <div className="space-y-4">
              <p className="text-sm text-nx-text-muted">
                Signed in as <strong className="text-nx-text">{operatorStatus.operatorLabel}</strong>. Protected controls are unlocked for this tab session.
              </p>
              <button
                type="button"
                onClick={() =>
                  void runAction(onLogoutOperator, 'Operator session locked.')
                }
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-nx-border bg-nx-bg hover:bg-nx-surface-raised text-xs font-medium text-nx-text cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                Lock Operator Session
              </button>
            </div>
          ) : (
            <form onSubmit={handleAuthSubmit} className="space-y-3">
              <p className="text-xs text-nx-text-muted leading-relaxed">
                {operatorStatus.requiresBootstrap
                  ? 'First-run setup: claim an operator passcode (hashed server-side with scrypt) to unlock Emergency Stop, pause/resume, and agent suspension.'
                  : operatorStatus.passcodeEnvConfigured
                    ? 'Enter the configured OPERATOR_PASSCODE to unlock privileged network controls.'
                    : 'Enter your claimed operator passcode to unlock privileged network controls.'}
              </p>
              {operatorStatus.requiresBootstrap && (
                <label className="block text-xs space-y-1">
                  <span className="text-nx-text-dim">Operator Display Name</span>
                  <input
                    type="text"
                    required
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    className="w-full rounded-md border border-nx-border bg-nx-bg px-3 py-2 text-sm text-nx-text"
                  />
                </label>
              )}
              <label className="block text-xs space-y-1">
                <span className="text-nx-text-dim">
                  {operatorStatus.requiresBootstrap ? 'Create Passcode (min 4 chars)' : 'Operator Passcode'}
                </span>
                <input
                  type="password"
                  required
                  minLength={4}
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  className="w-full rounded-md border border-nx-border bg-nx-bg px-3 py-2 text-sm text-nx-text"
                />
              </label>
              {authError && <p className="text-xs text-red-300">{authError}</p>}
              <button
                type="submit"
                disabled={busy}
                className="w-full py-2 rounded-lg bg-nx-accent hover:bg-nx-accent-hover disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
              >
                {operatorStatus.requiresBootstrap
                  ? 'Claim & Unlock Operator Console'
                  : 'Sign In as Operator'}
              </button>
            </form>
          )}
        </section>

        <section className="lg:col-span-7 rounded-lg border border-nx-border bg-nx-surface p-6 flex flex-col justify-between gap-5">
          <div className="space-y-2">
            <h2 className="text-base font-semibold text-nx-text">
              Global Sovereignty Controls
            </h2>
            <p className="text-xs text-nx-text-muted leading-relaxed">
              Current state:{' '}
              <strong
                className={
                  network.emergencyStop
                    ? 'text-red-400'
                    : network.paused
                      ? 'text-amber-400'
                      : 'text-emerald-400'
                }
              >
                {network.emergencyStop
                  ? 'Emergency Stopped'
                  : network.paused
                    ? 'Paused'
                    : 'Operational'}
              </strong>
              {' · '}Model: <span className="font-mono">{network.geminiModel}</span>
              {' · '}Persistence: <span className="font-mono">SQLite (local)</span>
            </p>
            {network.lastOperatorActionAt && (
              <p className="text-xs text-nx-text-dim font-mono">
                Last operator action by {network.lastOperatorActor} at {formatShortTime(network.lastOperatorActionAt)}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={busy || !operatorStatus.authenticated}
              onClick={() =>
                void runAction(
                  () => onEmergencyStop('Human operator activated global emergency stop'),
                  'Global Emergency Stop executed server-side.'
                )
              }
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-40 text-white text-xs font-semibold whitespace-nowrap cursor-pointer"
            >
              <OctagonAlert className="w-4 h-4" />
              Global Emergency Stop
            </button>
            <button
              type="button"
              disabled={busy || !operatorStatus.authenticated || network.paused}
              onClick={() =>
                void runAction(
                  () => onPause('Operator paused network for inspection'),
                  'Network paused.'
                )
              }
              className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 disabled:opacity-40 text-amber-200 text-xs font-medium whitespace-nowrap cursor-pointer"
            >
              <Pause className="w-3.5 h-3.5" />
              Pause Network
            </button>
            <button
              type="button"
              disabled={busy || !operatorStatus.authenticated || (!network.paused && !network.emergencyStop)}
              onClick={() =>
                void runAction(onResume, 'Network resumed and accepting new tasks.')
              }
              className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 disabled:opacity-40 text-emerald-200 text-xs font-medium whitespace-nowrap cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              Resume Network
            </button>
          </div>

          <p className="text-[11px] text-nx-text-dim">
            Limitation disclosed: if an external Gemini API HTTP call is already in flight when Emergency Stop fires, it cannot always cancel the remote computation mid-token, so NEXORA discards the returned payload before mutating task state or issuing reputation rewards.
          </p>
        </section>
      </div>

      {/* Active Tasks */}
      <section className="rounded-lg border border-nx-border bg-nx-surface p-6 space-y-3">
        <h2 className="text-base font-semibold text-nx-text">
          In-Flight Tasks ({activeTasks.length})
        </h2>
        {activeTasks.length === 0 ? (
          <p className="text-xs text-nx-text-muted">No active tasks currently running.</p>
        ) : (
          <div className="divide-y divide-nx-border-subtle">
            {activeTasks.map((t) => (
              <div
                key={t.id}
                className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
              >
                <div>
                  <div className="text-nx-text font-medium">{t.title}</div>
                  <div className="font-mono text-nx-text-dim">
                    {t.id} · State: {t.state}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={!operatorStatus.authenticated || busy}
                  onClick={() =>
                    void runAction(() => onCancelTask(t.id), `Cancelled task ${t.id}.`)
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-red-500/40 bg-red-500/10 text-red-300 disabled:opacity-40 cursor-pointer"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  Cancel Task
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Permission & Status Matrix */}
      <section className="rounded-lg border border-nx-border bg-nx-surface p-6 space-y-4">
        <h2 className="text-base font-semibold text-nx-text">
          Permission Scope & Credential Matrix
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="text-nx-text-dim border-b border-nx-border-subtle">
              <tr>
                <th className="py-2 pr-3 font-medium">Agent</th>
                <th className="py-2 pr-3 font-medium">Owner</th>
                <th className="py-2 pr-3 font-medium">Permission Scopes</th>
                <th className="py-2 pr-3 font-medium">Status</th>
                <th className="py-2 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-nx-border-subtle">
              {agents
                .filter((a) => !a.isAdversarial)
                .map((a) => (
                  <tr key={a.id}>
                    <td className="py-2.5 pr-3 font-medium text-nx-text whitespace-nowrap">
                      {a.name}
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-nx-text-muted whitespace-nowrap">
                      {a.ownerId}
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-nx-text-dim">
                      {a.scopes.join(', ')}
                    </td>
                    <td
                      className={`py-2.5 pr-3 whitespace-nowrap ${
                        a.status === 'active'
                          ? 'text-emerald-400'
                          : a.status === 'suspended'
                            ? 'text-amber-400'
                            : 'text-red-400'
                      }`}
                    >
                      {a.status}
                    </td>
                    <td className="py-2.5 text-right whitespace-nowrap">
                      {a.status === 'active' ? (
                        <button
                          type="button"
                          disabled={!operatorStatus.authenticated || busy}
                          onClick={() =>
                            void runAction(
                              () => onUpdateAgentStatus(a.id, 'suspended', 'Suspended via control matrix'),
                              `Suspended ${a.name}.`
                            )
                          }
                          className="text-amber-300 hover:text-amber-200 disabled:opacity-40 font-medium cursor-pointer"
                        >
                          Suspend
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={!operatorStatus.authenticated || busy}
                          onClick={() =>
                            void runAction(
                              () => onUpdateAgentStatus(a.id, 'active', 'Restored via control matrix'),
                              `Restored ${a.name}.`
                            )
                          }
                          className="text-emerald-300 hover:text-emerald-200 disabled:opacity-40 font-medium cursor-pointer"
                        >
                          Restore
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Live Audit Ledger */}
      <section className="rounded-lg border border-nx-border bg-nx-surface p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-nx-border-subtle">
          <h2 className="text-base font-semibold text-nx-text">
            Immutable Audit Event Ledger ({filteredEvents.length})
          </h2>
          <select
            aria-label="Filter audit events by category"
            value={auditFilter}
            onChange={(e) => setAuditFilter(e.target.value)}
            className="rounded-md border border-nx-border bg-nx-bg px-3 py-1.5 text-xs text-nx-text"
          >
            <option value="all">All categories</option>
            <option value="identity">identity</option>
            <option value="discovery">discovery</option>
            <option value="messaging">messaging</option>
            <option value="task">task</option>
            <option value="verification">verification</option>
            <option value="reputation">reputation</option>
            <option value="security">security</option>
            <option value="operator">operator</option>
            <option value="receipt">receipt</option>
          </select>
        </div>

        <div className="overflow-x-auto max-h-[420px]">
          <table className="w-full text-xs text-left">
            <thead className="text-nx-text-dim border-b border-nx-border-subtle sticky top-0 bg-nx-surface">
              <tr>
                <th className="py-2 pr-3 font-medium">Time</th>
                <th className="py-2 pr-3 font-medium">Category</th>
                <th className="py-2 pr-3 font-medium">Actor</th>
                <th className="py-2 font-medium">Event Summary</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-nx-border-subtle">
              {filteredEvents.map((ev) => (
                <tr key={ev.id}>
                  <td className="py-2 pr-3 font-mono text-nx-text-dim whitespace-nowrap">
                    {formatShortTime(ev.timestamp)}
                  </td>
                  <td
                    className={`py-2 pr-3 font-mono whitespace-nowrap ${
                      ev.severity === 'critical'
                        ? 'text-red-400'
                        : ev.severity === 'warning'
                          ? 'text-amber-400'
                          : 'text-nx-text-muted'
                    }`}
                  >
                    {ev.category}
                  </td>
                  <td className="py-2 pr-3 font-mono text-nx-text whitespace-nowrap">
                    {ev.actor}
                  </td>
                  <td className="py-2 text-nx-text-muted">{ev.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
