import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  FileCheck2,
  Play,
  RotateCcw,
  Save,
  XCircle,
} from 'lucide-react';
import {
  evaluateSuppliers,
  formatINRFromPaise,
  formatShortTime,
  renderCanonicalQuotationText,
  truncateHash,
} from '../shared/domain';
import type {
  NetworkControlState,
  ProcurementRequirements,
  SupplierQuotation,
  TaskRecord,
} from '../shared/types';

interface CollaborationViewProps {
  suppliers: SupplierQuotation[];
  defaultRequirements: ProcurementRequirements;
  tasks: TaskRecord[];
  network: NetworkControlState;
  onRunTask: (
    requirements: ProcurementRequirements,
    suppliers: SupplierQuotation[],
    executionMode: 'LIVE_GEMINI' | 'DETERMINISTIC_DEMO'
  ) => Promise<TaskRecord>;
  onSaveSuppliers: (suppliers: SupplierQuotation[]) => Promise<void>;
  onResetSuppliers: () => Promise<{
    suppliers: SupplierQuotation[];
    defaultRequirements: ProcurementRequirements;
  }>;
  onViewReceipt: (receiptId: string) => void;
}

const LIFECYCLE_STEPS = [
  'CREATED',
  'DISCOVERING',
  'ASSIGNED',
  'RUNNING',
  'SUBMITTED',
  'VERIFYING',
  'VERIFIED',
  'COMPLETED',
] as const;

export function CollaborationView({
  suppliers: initialSuppliers,
  defaultRequirements,
  tasks,
  network,
  onRunTask,
  onSaveSuppliers,
  onResetSuppliers,
  onViewReceipt,
}: CollaborationViewProps) {
  const [requirements, setRequirements] = useState<ProcurementRequirements>(defaultRequirements);
  const [editableSuppliers, setEditableSuppliers] = useState<SupplierQuotation[]>(initialSuppliers);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(tasks[0]?.id ?? null);
  const [submitting, setSubmitting] = useState(false);
  const [savingSuppliers, setSavingSuppliers] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'artifacts' | 'math' | 'messages' | 'discovery'>('artifacts');
  const [executionMode, setExecutionMode] = useState<'LIVE_GEMINI' | 'DETERMINISTIC_DEMO'>(
    network.geminiConfigured ? 'LIVE_GEMINI' : 'DETERMINISTIC_DEMO'
  );

  useEffect(() => {
    setEditableSuppliers(initialSuppliers);
  }, [initialSuppliers]);

  useEffect(() => {
    if (!activeTaskId && tasks[0]) {
      setActiveTaskId(tasks[0].id);
    }
  }, [tasks, activeTaskId]);

  const activeTask = tasks.find((t) => t.id === activeTaskId) ?? tasks[0] ?? null;
  const previewMath = evaluateSuppliers(editableSuppliers, requirements);

  const handleSupplierField = (
    idx: number,
    field: keyof SupplierQuotation,
    value: string | number | boolean
  ) => {
    setEditableSuppliers((prev) =>
      prev.map((s, i) => {
        if (i !== idx) return s;
        const updated = { ...s, [field]: value };
        if (field !== 'rawDocumentText') {
          updated.rawDocumentText = renderCanonicalQuotationText(updated);
        }
        return updated;
      })
    );
    setSaveNotice(null);
  };

  const handleLaunch = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const created = await onRunTask(requirements, editableSuppliers, executionMode);
      setActiveTaskId(created.id);
      setActiveTab('artifacts');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start collaboration task');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSave = async () => {
    setSavingSuppliers(true);
    setError(null);
    setSaveNotice(null);
    try {
      await onSaveSuppliers(editableSuppliers);
      setSaveNotice('Synthetic supplier data saved to SQLite.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save suppliers');
    } finally {
      setSavingSuppliers(false);
    }
  };

  const handleReset = async () => {
    setError(null);
    setSaveNotice(null);
    const reset = await onResetSuppliers();
    setEditableSuppliers(reset.suppliers);
    setRequirements(reset.defaultRequirements);
    setSaveNotice('Restored default Dumroo synthetic procurement fixtures.');
  };

  const stepIndex = activeTask
    ? LIFECYCLE_STEPS.indexOf(activeTask.state as (typeof LIFECYCLE_STEPS)[number])
    : -1;

  return (
    <div className="space-y-8 min-w-0 w-full">
      <section className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-4 pb-5 border-b border-nx-border">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-nx-text">
            Flagship Collaboration Task
          </h1>
          <p className="text-sm text-nx-text-muted mt-1">
            All supplier documents are fictional synthetic fixtures. Agents call Gemini ({network.geminiModel}) server-side while integer-paise arithmetic runs deterministically.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <select
            aria-label="Execution Mode"
            value={executionMode}
            onChange={(e) =>
              setExecutionMode(e.target.value as 'LIVE_GEMINI' | 'DETERMINISTIC_DEMO')
            }
            className="rounded-lg border border-nx-border bg-nx-surface px-3 py-2 text-xs font-mono text-nx-text"
          >
            <option value="DETERMINISTIC_DEMO">Mode: DETERMINISTIC_DEMO</option>
            <option value="LIVE_GEMINI">Mode: LIVE_GEMINI</option>
          </select>
          <button
            type="button"
            onClick={() => void handleReset()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-nx-border bg-nx-surface hover:bg-nx-surface-raised text-xs font-medium text-nx-text whitespace-nowrap cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset Fixtures
          </button>
          <button
            type="button"
            disabled={savingSuppliers}
            onClick={() => void handleSave()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-nx-border bg-nx-surface hover:bg-nx-surface-raised text-xs font-medium text-nx-text whitespace-nowrap cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            Save Inputs
          </button>
          <button
            type="button"
            disabled={submitting || network.emergencyStop || network.paused}
            onClick={() => void handleLaunch()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-nx-accent hover:bg-nx-accent-hover disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            {submitting ? 'Starting...' : 'Run 3-Agent Collaboration'}
          </button>
        </div>
      </section>

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}
      {saveNotice && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-200">
          {saveNotice}
        </div>
      )}
      {!network.geminiConfigured && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
          GEMINI_API_KEY is not configured in the server environment. <strong>LIVE_GEMINI</strong> mode will fail honestly. Use explicit <strong>DETERMINISTIC_DEMO</strong> mode to run the real 3-agent identity, discovery, messaging, verification, reputation, and receipt pipeline with zero fake live-model claims.
        </div>
      )}

      {/* Editable Requirements & Synthetic Suppliers */}
      <section className="rounded-lg border border-nx-border bg-nx-surface p-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-nx-border-subtle">
          <h2 className="text-base font-semibold text-nx-text">
            Procurement Request & Editable Synthetic Quotations
          </h2>
          <span className="text-xs text-nx-text-muted font-mono tabular-nums">
            Live deterministic preview winner:{' '}
            <strong className="text-nx-text">
              {previewMath.recommendedSupplier?.supplierName ?? 'None within constraints'}
            </strong>
          </span>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
          <label className="text-xs space-y-1.5">
            <span className="text-nx-text-dim block">Quantity (Laptops)</span>
            <input
              type="number"
              min={1}
              max={500}
              value={requirements.quantity}
              onChange={(e) =>
                setRequirements({ ...requirements, quantity: Number(e.target.value) || 1 })
              }
              className="w-full rounded-md border border-nx-border bg-nx-bg px-3 py-2 text-sm font-mono tabular-nums text-nx-text"
            />
          </label>
          <label className="text-xs space-y-1.5">
            <span className="text-nx-text-dim block">Max Budget (₹)</span>
            <input
              type="number"
              min={100000}
              step={10000}
              value={requirements.maxBudgetRupees}
              onChange={(e) =>
                setRequirements({
                  ...requirements,
                  maxBudgetRupees: Number(e.target.value) || 0,
                })
              }
              className="w-full rounded-md border border-nx-border bg-nx-bg px-3 py-2 text-sm font-mono tabular-nums text-nx-text"
            />
          </label>
          <label className="text-xs space-y-1.5">
            <span className="text-nx-text-dim block">Min RAM (GB)</span>
            <input
              type="number"
              min={4}
              value={requirements.minRamGb}
              onChange={(e) =>
                setRequirements({ ...requirements, minRamGb: Number(e.target.value) || 4 })
              }
              className="w-full rounded-md border border-nx-border bg-nx-bg px-3 py-2 text-sm font-mono tabular-nums text-nx-text"
            />
          </label>
          <label className="text-xs space-y-1.5">
            <span className="text-nx-text-dim block">Min Warranty (mo)</span>
            <input
              type="number"
              min={0}
              value={requirements.minWarrantyMonths}
              onChange={(e) =>
                setRequirements({
                  ...requirements,
                  minWarrantyMonths: Number(e.target.value) || 0,
                })
              }
              className="w-full rounded-md border border-nx-border bg-nx-bg px-3 py-2 text-sm font-mono tabular-nums text-nx-text"
            />
          </label>
          <label className="text-xs space-y-1.5">
            <span className="text-nx-text-dim block">Max Delivery (days)</span>
            <input
              type="number"
              min={1}
              value={requirements.maxDeliveryDays}
              onChange={(e) =>
                setRequirements({
                  ...requirements,
                  maxDeliveryDays: Number(e.target.value) || 1,
                })
              }
              className="w-full rounded-md border border-nx-border bg-nx-bg px-3 py-2 text-sm font-mono tabular-nums text-nx-text"
            />
          </label>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="text-nx-text-dim border-b border-nx-border-subtle">
              <tr>
                <th className="py-2 pr-3 font-medium">Synthetic Supplier</th>
                <th className="py-2 pr-3 font-medium">Storage</th>
                <th className="py-2 pr-3 font-medium text-right">Unit (₹)</th>
                <th className="py-2 pr-3 font-medium text-right">GST %</th>
                <th className="py-2 pr-3 font-medium text-right">Delivery (₹)</th>
                <th className="py-2 pr-3 font-medium text-right">Setup (₹)</th>
                <th className="py-2 pr-3 font-medium text-right">Warranty (mo)</th>
                <th className="py-2 pr-3 font-medium text-right">All-In Total</th>
                <th className="py-2 font-medium">Compliance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-nx-border-subtle">
              {editableSuppliers.map((s, idx) => {
                const calc = previewMath.calculations.find((c) => c.supplierId === s.id);
                const isWinner = previewMath.recommendedSupplier?.supplierId === s.id;
                return (
                  <tr key={s.id} className={isWinner ? 'bg-blue-500/10' : ''}>
                    <td className="py-2.5 pr-3">
                      <div className="font-medium text-nx-text whitespace-nowrap">
                        {s.supplierName}
                      </div>
                      <div className="text-nx-text-dim font-mono">{s.documentRef}</div>
                    </td>
                    <td className="py-2.5 pr-3 whitespace-nowrap">
                      <select
                        aria-label={`${s.supplierName} storage type`}
                        value={s.storageType}
                        onChange={(e) =>
                          handleSupplierField(idx, 'storageType', e.target.value)
                        }
                        className="rounded border border-nx-border bg-nx-bg px-2 py-1 text-xs text-nx-text"
                      >
                        <option value="NVMe SSD">NVMe SSD</option>
                        <option value="SATA SSD">SATA SSD</option>
                        <option value="HDD">HDD</option>
                      </select>
                    </td>
                    <td className="py-2.5 pr-3 text-right">
                      <input
                        aria-label={`${s.supplierName} unit price rupees`}
                        type="number"
                        value={s.unitPriceRupees}
                        onChange={(e) =>
                          handleSupplierField(idx, 'unitPriceRupees', Number(e.target.value) || 0)
                        }
                        className="w-24 rounded border border-nx-border bg-nx-bg px-2 py-1 text-right font-mono tabular-nums text-nx-text"
                      />
                    </td>
                    <td className="py-2.5 pr-3 text-right">
                      <input
                        aria-label={`${s.supplierName} GST percent`}
                        type="number"
                        value={s.gstPercent}
                        onChange={(e) =>
                          handleSupplierField(idx, 'gstPercent', Number(e.target.value) || 0)
                        }
                        className="w-16 rounded border border-nx-border bg-nx-bg px-2 py-1 text-right font-mono tabular-nums text-nx-text"
                      />
                    </td>
                    <td className="py-2.5 pr-3 text-right">
                      <input
                        aria-label={`${s.supplierName} delivery charge rupees`}
                        type="number"
                        value={s.deliveryChargeRupees}
                        onChange={(e) =>
                          handleSupplierField(
                            idx,
                            'deliveryChargeRupees',
                            Number(e.target.value) || 0
                          )
                        }
                        className="w-20 rounded border border-nx-border bg-nx-bg px-2 py-1 text-right font-mono tabular-nums text-nx-text"
                      />
                    </td>
                    <td className="py-2.5 pr-3 text-right">
                      <input
                        aria-label={`${s.supplierName} setup fee rupees`}
                        type="number"
                        value={s.setupFeeRupees}
                        onChange={(e) =>
                          handleSupplierField(idx, 'setupFeeRupees', Number(e.target.value) || 0)
                        }
                        className="w-20 rounded border border-nx-border bg-nx-bg px-2 py-1 text-right font-mono tabular-nums text-nx-text"
                      />
                    </td>
                    <td className="py-2.5 pr-3 text-right">
                      <input
                        aria-label={`${s.supplierName} warranty months`}
                        type="number"
                        value={s.warrantyMonths}
                        onChange={(e) =>
                          handleSupplierField(idx, 'warrantyMonths', Number(e.target.value) || 0)
                        }
                        className="w-16 rounded border border-nx-border bg-nx-bg px-2 py-1 text-right font-mono tabular-nums text-nx-text"
                      />
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono tabular-nums font-medium text-nx-text whitespace-nowrap">
                      {calc ? formatINRFromPaise(calc.grandTotalPaise) : '—'}
                    </td>
                    <td className="py-2.5 whitespace-nowrap">
                      {calc?.compliant ? (
                        <span className="text-emerald-400">
                          {isWinner ? 'Rank #1 Eligible' : 'Compliant'}
                        </span>
                      ) : (
                        <span className="text-amber-400">Non-compliant</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Active Task Execution Inspector */}
      <section className="rounded-lg border border-nx-border bg-nx-surface p-6 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-nx-border-subtle">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-nx-text">
              {activeTask ? activeTask.title : 'No Collaboration Runs Yet'}
            </h2>
            {activeTask && (
              <p className="text-xs font-mono text-nx-text-muted">
                {activeTask.id} · State: {activeTask.state} · Created {formatShortTime(activeTask.createdAt)}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {tasks.length > 1 && (
              <select
                aria-label="Select task run"
                value={activeTask?.id ?? ''}
                onChange={(e) => setActiveTaskId(e.target.value)}
                className="rounded-md border border-nx-border bg-nx-bg px-3 py-1.5 text-xs font-mono text-nx-text"
              >
                {tasks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.id} ({t.state})
                  </option>
                ))}
              </select>
            )}
            {activeTask?.receiptId && (
              <button
                type="button"
                onClick={() => onViewReceipt(activeTask.receiptId!)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20 text-xs font-medium whitespace-nowrap cursor-pointer"
              >
                <FileCheck2 className="w-3.5 h-3.5" />
                Inspect Proof Receipt
              </button>
            )}
          </div>
        </div>

        {!activeTask ? (
          <div className="py-10 text-center space-y-3">
            <p className="text-sm text-nx-text-muted">
              Click “Run 3-Agent Collaboration” above to launch LOGOS, ATLAS (or ORION), and owner-independent AEGIS (or VERA) on this procurement request.
            </p>
          </div>
        ) : (
          <>
            {/* Explicit lifecycle stepper */}
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
              {LIFECYCLE_STEPS.map((st, idx) => {
                const reached = stepIndex >= idx;
                const current = activeTask.state === st;
                return (
                  <div
                    key={st}
                    className={`rounded-md border px-2.5 py-2 text-center text-[11px] font-mono ${
                      current
                        ? 'border-blue-400 bg-blue-500/15 text-blue-200 font-semibold'
                        : reached
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                          : 'border-nx-border-subtle bg-nx-bg text-nx-text-dim'
                    }`}
                  >
                    {st}
                  </div>
                );
              })}
            </div>

            {activeTask.errorMessage && (
              <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-200 space-y-1">
                <div className="font-semibold flex items-center gap-1.5 flex-wrap">
                  <XCircle className="w-4 h-4" />
                  <span>Task Failed Honestly ({activeTask.state})</span>
                  {activeTask.executionMode && (
                    <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-red-500/20 border border-red-400/30">
                      {activeTask.executionMode}
                    </span>
                  )}
                  {activeTask.failureCategory && (
                    <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-red-500/20 border border-red-400/30">
                      {activeTask.failureCategory}
                    </span>
                  )}
                </div>
                <p>{activeTask.errorMessage}</p>
              </div>
            )}

            {activeTask.cancellationReason && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
                <strong>Cancelled by operator:</strong> {activeTask.cancellationReason} (no completion reward issued).
              </div>
            )}

            {/* Tabs */}
            <div className="flex flex-wrap items-center gap-1 p-1 bg-nx-bg border border-nx-border rounded-lg w-fit">
              {(
                [
                  ['artifacts', `Signed Artifacts (${activeTask.contributions.length})`],
                  ['math', `Paise Audit (${activeTask.calculations.length})`],
                  ['messages', `Hermes Envelopes (${activeTask.messages.length})`],
                  ['discovery', `Discovery Logs (${activeTask.discoveryLogs.length})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setActiveTab(key)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer transition-colors ${
                    activeTab === key
                      ? 'bg-nx-surface-raised text-nx-text'
                      : 'text-nx-text-muted hover:text-nx-text'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Tab: Artifacts */}
            {activeTab === 'artifacts' && (
              <div className="space-y-4">
                {activeTask.contributions.length === 0 ? (
                  <p className="text-xs text-nx-text-muted">
                    Waiting for signed agent deliverables...
                  </p>
                ) : (
                  activeTask.contributions.map((c) => (
                    <article
                      key={c.id}
                      className="rounded-lg border border-nx-border-subtle bg-nx-bg p-5 space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-sm font-semibold text-nx-text">
                          {c.agentName} · {c.stage}
                        </div>
                        <div className="text-[11px] font-mono text-nx-text-dim">
                          Model: {c.modelUsed} · Digest: {truncateHash(c.contentHash)}
                        </div>
                      </div>
                      <p className="text-sm text-nx-text-muted leading-relaxed">{c.summary}</p>
                      <div className="text-xs text-nx-text-dim">
                        Evidence refs: <span className="font-mono text-nx-text-muted">{c.evidenceRefs.join(', ')}</span>
                      </div>
                      <details className="text-xs">
                        <summary className="cursor-pointer text-blue-400 hover:text-blue-300 font-medium">
                          Inspect signed structured JSON artifact
                        </summary>
                        <pre className="mt-2 p-3 rounded border border-nx-border-subtle bg-nx-surface text-[11px] font-mono text-nx-text-muted overflow-x-auto max-h-64">
                          {JSON.stringify(c.structuredData, null, 2)}
                        </pre>
                      </details>
                    </article>
                  ))
                )}

                {activeTask.verification && (
                  <div className="rounded-lg border border-nx-border bg-nx-bg p-5 space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-semibold text-nx-text flex items-center gap-2">
                        {activeTask.verification.accepted ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                        ) : (
                          <XCircle className="w-4 h-4 text-red-400" />
                        )}
                        Independent Audit Verdict ({activeTask.verification.verifierAgentName}):{' '}
                        {activeTask.verification.accepted ? 'ACCEPTED' : 'REJECTED'}
                      </h3>
                    </div>
                    <div className="divide-y divide-nx-border-subtle">
                      {activeTask.verification.checks.map((ch) => (
                        <div
                          key={ch.name}
                          className="py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs"
                        >
                          <span className="text-nx-text font-medium">{ch.name}</span>
                          <span className={ch.passed ? 'text-emerald-400' : 'text-red-400'}>
                            {ch.passed ? 'PASS' : 'FAIL'} ·{' '}
                            <span className="text-nx-text-muted">{ch.detail}</span>
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Tab: Integer-paise calculations */}
            {activeTab === 'math' && (
              <div className="overflow-x-auto">
                {activeTask.calculations.length === 0 ? (
                  <p className="text-xs text-nx-text-muted">No deterministic calculations recorded yet.</p>
                ) : (
                  <table className="w-full text-xs text-left">
                    <thead className="text-nx-text-dim border-b border-nx-border-subtle">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Supplier</th>
                        <th className="py-2 pr-3 font-medium text-right">Subtotal</th>
                        <th className="py-2 pr-3 font-medium text-right">GST</th>
                        <th className="py-2 pr-3 font-medium text-right">Delivery + Setup</th>
                        <th className="py-2 pr-3 font-medium text-right">Grand Total</th>
                        <th className="py-2 font-medium">Compliance Result</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-nx-border-subtle">
                      {activeTask.calculations.map((c) => (
                        <tr
                          key={c.supplierId}
                          className={
                            c.supplierId === activeTask.recommendedSupplierId
                              ? 'bg-emerald-500/10'
                              : ''
                          }
                        >
                          <td className="py-2.5 pr-3 text-nx-text font-medium">
                            {c.supplierName}
                            {c.supplierId === activeTask.recommendedSupplierId && ' (Recommended)'}
                          </td>
                          <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-nx-text-muted">
                            {formatINRFromPaise(c.subtotalPaise, true)}
                          </td>
                          <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-nx-text-muted">
                            {formatINRFromPaise(c.gstPaise, true)}
                          </td>
                          <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-nx-text-muted">
                            {formatINRFromPaise(c.deliveryPaise + c.setupFeePaise, true)}
                          </td>
                          <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-nx-text font-semibold">
                            {formatINRFromPaise(c.grandTotalPaise, true)}
                          </td>
                          <td className="py-2.5 text-nx-text-muted">
                            {c.compliant
                              ? 'Compliant within budget'
                              : c.complianceIssues.join('; ')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}

            {/* Tab: Signed Hermes Envelopes */}
            {activeTab === 'messages' && (
              <div className="space-y-3">
                {activeTask.messages.length === 0 ? (
                  <p className="text-xs text-nx-text-muted">No signed Hermes messages exchanged yet.</p>
                ) : (
                  activeTask.messages.map((m) => (
                    <div
                      key={m.messageId}
                      className="rounded-md border border-nx-border-subtle bg-nx-bg p-4 text-xs space-y-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-nx-text">
                          {m.messageType} · {m.messageId}
                        </span>
                        <span className="font-mono text-nx-text-dim">
                          {formatShortTime(m.timestamp)}
                        </span>
                      </div>
                      <div className="font-mono text-nx-text-muted">
                        From: {truncateHash(m.senderAgentId, 16, 4)} → To: {truncateHash(m.recipientAgentId, 16, 4)} · Nonce: {truncateHash(m.nonce, 8, 4)}
                      </div>
                      <div className="font-mono text-nx-text-dim">
                        Payload SHA-256: {truncateHash(m.payloadHash, 14, 10)} · Sig: {truncateHash(m.signature, 14, 10)}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            {/* Tab: Discovery Logs */}
            {activeTab === 'discovery' && (
              <div className="space-y-4">
                {activeTask.discoveryLogs.length === 0 ? (
                  <p className="text-xs text-nx-text-muted">No discovery logs recorded yet.</p>
                ) : (
                  activeTask.discoveryLogs.map((d, i) => (
                    <div
                      key={i}
                      className="rounded-md border border-nx-border-subtle bg-nx-bg p-4 space-y-2 text-xs"
                    >
                      <div className="font-semibold text-nx-text">
                        Pass {i + 1}: Selected {d.selectedAgentName ?? 'None'}
                      </div>
                      <p className="text-nx-text-muted">{d.explanation}</p>
                      <div className="text-nx-text-dim font-mono">
                        Required caps: {d.query.requiredCapabilities.join(', ')} · Scopes: {d.query.requiredScopes.join(', ')}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
