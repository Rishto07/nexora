import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FileCheck2,
  FileText,
  GitBranch,
  LayoutGrid,
  Menu,
  OctagonAlert,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  X,
} from 'lucide-react';
import type {
  AgentProfile,
  AttackRunResult,
  AuditEvent,
  ProofOfCollaborationReceipt,
  ReputationEvent,
  TaskRecord,
} from './shared/types';
import { AgentsDiscoveryView } from './components/AgentsDiscoveryView';
import { createApiClient, type AppStatePayload } from './components/api';
import { CollaborationView } from './components/CollaborationView';
import { ControlsAuditView } from './components/ControlsAuditView';
import { OverviewView, type NavView } from './components/OverviewView';
import { ReceiptsView } from './components/ReceiptsView';
import { ReportView } from './components/ReportView';
import { SecurityLabView } from './components/SecurityLabView';

const NAV_ITEMS: Array<{
  id: NavView;
  label: string;
  icon: typeof LayoutGrid;
}> = [
  { id: 'overview', label: 'Overview', icon: LayoutGrid },
  { id: 'agents', label: 'Agents & Discovery', icon: Users },
  { id: 'collaboration', label: 'Collaboration Task', icon: GitBranch },
  { id: 'security', label: 'Security Lab', icon: ShieldAlert },
  { id: 'receipts', label: 'Proof Receipts', icon: FileCheck2 },
  { id: 'controls', label: 'Audit & Controls', icon: SlidersHorizontal },
  { id: 'report', label: 'Submission Report', icon: FileText },
];

export default function App() {
  const [view, setView] = useState<NavView>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [state, setState] = useState<AppStatePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [selectedReceiptId, setSelectedReceiptId] = useState<string | null>(null);

  // Operator session token stays strictly in React memory (never localStorage/sessionStorage)
  const operatorTokenRef = useRef<string | null>(null);
  const [operatorLabel, setOperatorLabel] = useState<string | null>(null);

  const api = useMemo(
    () => createApiClient(() => operatorTokenRef.current),
    []
  );

  const refreshState = useCallback(async () => {
    try {
      const data = await api.getState();
      setState(data);
      setLoadError(null);
      if (data.operator.authenticated && data.operator.operatorLabel) {
        setOperatorLabel(data.operator.operatorLabel);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to reach NEXORA backend');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void refreshState();
  }, [refreshState]);

  // Subscribe to real-time server-sent events for instant task/reputation/audit updates
  useEffect(() => {
    const es = new EventSource('/api/events/stream');

    es.addEventListener('task_updated', (event) => {
      const updated = JSON.parse(event.data) as TaskRecord;
      setState((prev) => {
        if (!prev) return prev;
        const exists = prev.tasks.some((t) => t.id === updated.id);
        const tasks = exists
          ? prev.tasks.map((t) => (t.id === updated.id ? updated : t))
          : [updated, ...prev.tasks];
        return { ...prev, tasks };
      });
    });

    es.addEventListener('agent_updated', (event) => {
      const updated = JSON.parse(event.data) as AgentProfile;
      setState((prev) => {
        if (!prev) return prev;
        const exists = prev.agents.some((a) => a.id === updated.id);
        const agents = exists
          ? prev.agents.map((a) => (a.id === updated.id ? updated : a))
          : [...prev.agents, updated];
        return { ...prev, agents };
      });
    });

    es.addEventListener('reputation_event', (event) => {
      const rep = JSON.parse(event.data) as ReputationEvent;
      setState((prev) => {
        if (!prev) return prev;
        if (prev.reputationEvents.some((e) => e.id === rep.id)) return prev;
        return { ...prev, reputationEvents: [rep, ...prev.reputationEvents].slice(0, 120) };
      });
    });

    es.addEventListener('receipt_issued', (event) => {
      const rcpt = JSON.parse(event.data) as ProofOfCollaborationReceipt;
      setState((prev) => {
        if (!prev) return prev;
        const exists = prev.receipts.some(
          (r) => r.payload.receiptId === rcpt.payload.receiptId
        );
        const receipts = exists
          ? prev.receipts.map((r) =>
              r.payload.receiptId === rcpt.payload.receiptId ? rcpt : r
            )
          : [rcpt, ...prev.receipts];
        return { ...prev, receipts };
      });
    });

    es.addEventListener('attack_run', (event) => {
      const run = JSON.parse(event.data) as AttackRunResult;
      setState((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          latestAttacks: { ...prev.latestAttacks, [run.attackKey]: run },
          attackRuns: [run, ...prev.attackRuns].slice(0, 40),
        };
      });
    });

    es.addEventListener('audit_event', (event) => {
      const evt = JSON.parse(event.data) as AuditEvent;
      setState((prev) => {
        if (!prev) return prev;
        if (prev.auditEvents.some((e) => e.id === evt.id)) return prev;
        return { ...prev, auditEvents: [evt, ...prev.auditEvents].slice(0, 150) };
      });
    });

    es.addEventListener('network_updated', (event) => {
      const network = JSON.parse(event.data) as AppStatePayload['network'];
      setState((prev) => (prev ? { ...prev, network } : prev));
    });

    return () => {
      es.close();
    };
  }, []);

  const navigate = (next: NavView) => {
    setView(next);
    setMobileMenuOpen(false);
  };

  const handleSelectAgent = (id: string) => {
    setSelectedAgentId(id);
    navigate('agents');
  };

  const handleViewReceipt = (receiptId: string) => {
    setSelectedReceiptId(receiptId);
    navigate('receipts');
  };

  const currentNavLabel =
    NAV_ITEMS.find((item) => item.id === view)?.label ?? 'Overview';

  const effectiveOperatorStatus = state
    ? {
        ...state.operator,
        authenticated: Boolean(operatorTokenRef.current),
        operatorLabel,
      }
    : null;

  const sidebarContent = (
    <div className="flex flex-col h-full bg-nx-surface border-r border-nx-border">
      <div className="px-5 h-14 flex items-center gap-2.5 border-b border-nx-border shrink-0">
        <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
          <polygon
            points="12,2 21,7 21,17 12,22 3,17 3,7"
            fill="#172540"
            stroke="#3b82f6"
            strokeWidth="1.75"
          />
          <polygon points="12,7 16.5,12 12,17 7.5,12" fill="#3b82f6" />
        </svg>
        <span className="font-display text-base font-bold tracking-tight text-nx-text whitespace-nowrap">
          NEXORA
        </span>
      </div>

      <nav className="flex-1 p-3 space-y-1 overflow-y-auto" aria-label="Primary navigation">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = view === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => navigate(item.id)}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                active
                  ? 'bg-nx-surface-raised text-nx-text'
                  : 'text-nx-text-muted hover:text-nx-text hover:bg-nx-surface-raised/60'
              }`}
            >
              <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-blue-400' : 'text-nx-text-dim'}`} />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="p-4 border-t border-nx-border text-xs text-nx-text-dim space-y-1">
        <div className="flex items-center gap-1.5 text-nx-text-muted">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span>SQLite Persistent Ledger</span>
        </div>
        <div className="font-mono text-[11px] truncate">
          {state?.network.emergencyStop
            ? 'State: Emergency Stop'
            : state?.network.paused
              ? 'State: Paused'
              : 'State: Operational'}
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-nx-bg text-nx-text flex">
      {/* Desktop sidebar */}
      <aside className="hidden lg:block w-60 shrink-0 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-64 h-full shadow-2xl">{sidebarContent}</div>
          <button
            type="button"
            aria-label="Close navigation menu"
            onClick={() => setMobileMenuOpen(false)}
            className="flex-1 bg-black/60"
          />
        </div>
      )}

      {/* Main content shell */}
      <div className="flex-1 min-w-0 w-full flex flex-col overflow-x-clip">
        <header className="sticky top-0 z-30 h-14 px-4 sm:px-6 bg-nx-bg/95 backdrop-blur border-b border-nx-border flex items-center justify-between gap-4 min-w-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label="Open navigation menu"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className="lg:hidden p-2 -ml-2 rounded-md text-nx-text-muted hover:text-nx-text hover:bg-nx-surface cursor-pointer"
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="font-display font-semibold text-nx-text-muted hidden sm:inline whitespace-nowrap">
                NEXORA
              </span>
              <span className="text-nx-text-dim hidden sm:inline" aria-hidden="true">
                /
              </span>
              <span className="font-medium text-nx-text truncate">{currentNavLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {state?.network.emergencyStop ? (
              <button
                type="button"
                onClick={() => navigate('controls')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
              >
                <OctagonAlert className="w-3.5 h-3.5" />
                Stopped — Resume
              </button>
            ) : (
              <button
                type="button"
                onClick={() => navigate('controls')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-nx-border bg-nx-surface hover:bg-nx-surface-raised text-nx-text text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
              >
                <OctagonAlert className="w-3.5 h-3.5 text-red-400" />
                {effectiveOperatorStatus?.authenticated ? 'Emergency Controls' : 'Operator Controls'}
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 min-w-0 w-full max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
          {loading ? (
            <div className="space-y-6 animate-pulse">
              <div className="h-24 rounded-lg bg-nx-surface border border-nx-border-subtle" />
              <div className="h-28 rounded-lg bg-nx-surface border border-nx-border-subtle" />
              <div className="h-72 rounded-lg bg-nx-surface border border-nx-border-subtle" />
            </div>
          ) : loadError || !state || !effectiveOperatorStatus ? (
            <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-6 space-y-3">
              <h1 className="text-base font-semibold text-red-100">
                Unable to load NEXORA network state
              </h1>
              <p className="text-sm text-red-200">{loadError}</p>
              <button
                type="button"
                onClick={() => void refreshState()}
                className="px-3.5 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-medium cursor-pointer"
              >
                Retry Connection
              </button>
            </div>
          ) : view === 'overview' ? (
            <OverviewView
              agents={state.agents}
              tasks={state.tasks}
              receipts={state.receipts}
              latestAttacks={state.latestAttacks}
              auditEvents={state.auditEvents}
              network={state.network}
              onNavigate={navigate}
              onSelectAgent={handleSelectAgent}
            />
          ) : view === 'agents' ? (
            <AgentsDiscoveryView
              agents={state.agents}
              reputationEvents={state.reputationEvents}
              selectedAgentId={selectedAgentId}
              onSelectAgent={setSelectedAgentId}
              operatorAuthenticated={effectiveOperatorStatus.authenticated}
              onOpenControls={() => navigate('controls')}
              onUpdateStatus={async (id, status, reason) => {
                const res = await api.updateAgentStatus(id, status, reason);
                setState((prev) =>
                  prev
                    ? {
                        ...prev,
                        network: res.network,
                        agents: prev.agents.map((a) => (a.id === id ? res.agent : a)),
                      }
                    : prev
                );
              }}
              onRunDiscovery={(query) => api.queryDiscovery(query)}
            />
          ) : view === 'collaboration' ? (
            <CollaborationView
              suppliers={state.suppliers}
              defaultRequirements={state.defaultRequirements}
              tasks={state.tasks}
              network={state.network}
              onRunTask={async (requirements, suppliers, executionMode) => {
                const res = await api.runTask(requirements, suppliers, executionMode);
                setState((prev) =>
                  prev ? { ...prev, tasks: [res.task, ...prev.tasks] } : prev
                );
                return res.task;
              }}
              onSaveSuppliers={async (suppliers) => {
                const res = await api.saveSuppliers(suppliers);
                setState((prev) => (prev ? { ...prev, suppliers: res.suppliers } : prev));
              }}
              onResetSuppliers={async () => {
                const res = await api.resetSuppliers();
                setState((prev) =>
                  prev
                    ? {
                        ...prev,
                        suppliers: res.suppliers,
                        defaultRequirements: res.defaultRequirements,
                      }
                    : prev
                );
                return res;
              }}
              onViewReceipt={handleViewReceipt}
            />
          ) : view === 'security' ? (
            <SecurityLabView
              latestAttacks={state.latestAttacks}
              onRunAttack={async (key) => {
                const res = await api.runAttack(key);
                setState((prev) =>
                  prev
                    ? {
                        ...prev,
                        agents: res.agents,
                        reputationEvents: res.reputationEvents,
                        latestAttacks: res.latest,
                      }
                    : prev
                );
              }}
            />
          ) : view === 'receipts' ? (
            <ReceiptsView
              receipts={state.receipts}
              initialReceiptId={selectedReceiptId}
              network={state.network}
              onVerifyReceipt={(receipt) => api.verifyReceipt(receipt)}
              onGoToCollaboration={() => navigate('collaboration')}
            />
          ) : view === 'controls' ? (
            <ControlsAuditView
              network={state.network}
              operatorStatus={effectiveOperatorStatus}
              agents={state.agents}
              tasks={state.tasks}
              auditEvents={state.auditEvents}
              onBootstrapOperator={async (passcode, label) => {
                const res = await api.bootstrapOperator(passcode, label);
                operatorTokenRef.current = res.token;
                setOperatorLabel(res.label);
                await refreshState();
              }}
              onLoginOperator={async (passcode) => {
                const res = await api.loginOperator(passcode);
                operatorTokenRef.current = res.token;
                setOperatorLabel(res.label);
                await refreshState();
              }}
              onLogoutOperator={async () => {
                await api.logoutOperator();
                operatorTokenRef.current = null;
                setOperatorLabel(null);
                await refreshState();
              }}
              onEmergencyStop={async (reason) => {
                const res = await api.emergencyStop(reason);
                setState((prev) => (prev ? { ...prev, network: res.network } : prev));
              }}
              onPause={async (reason) => {
                const res = await api.pauseNetwork(reason);
                setState((prev) => (prev ? { ...prev, network: res.network } : prev));
              }}
              onResume={async () => {
                const res = await api.resumeNetwork();
                setState((prev) => (prev ? { ...prev, network: res.network } : prev));
              }}
              onCancelTask={async (taskId) => {
                const res = await api.cancelTask(taskId, 'Cancelled via Human Control Centre');
                setState((prev) =>
                  prev
                    ? {
                        ...prev,
                        network: res.network,
                        tasks: res.task
                          ? prev.tasks.map((t) => (t.id === taskId ? res.task! : t))
                          : prev.tasks,
                      }
                    : prev
                );
              }}
              onUpdateAgentStatus={async (id, status, reason) => {
                const res = await api.updateAgentStatus(id, status, reason);
                setState((prev) =>
                  prev
                    ? {
                        ...prev,
                        network: res.network,
                        agents: prev.agents.map((a) => (a.id === id ? res.agent : a)),
                      }
                    : prev
                );
              }}
            />
          ) : (
            <ReportView
              agents={state.agents}
              tasks={state.tasks}
              receipts={state.receipts}
              latestAttacks={state.latestAttacks}
            />
          )}
        </main>
      </div>
    </div>
  );
}
