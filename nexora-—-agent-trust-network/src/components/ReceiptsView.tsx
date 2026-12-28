import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  RotateCcw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { formatINRFromPaise, formatShortTime, truncateHash } from '../shared/domain';
import type {
  NetworkControlState,
  ProofOfCollaborationReceipt,
  ReceiptVerificationReport,
} from '../shared/types';

interface ReceiptsViewProps {
  receipts: ProofOfCollaborationReceipt[];
  initialReceiptId: string | null;
  network: NetworkControlState;
  onVerifyReceipt: (
    receipt: ProofOfCollaborationReceipt
  ) => Promise<ReceiptVerificationReport>;
  onGoToCollaboration: () => void;
}

export function ReceiptsView({
  receipts,
  initialReceiptId,
  network,
  onVerifyReceipt,
  onGoToCollaboration,
}: ReceiptsViewProps) {
  const [selectedId, setSelectedId] = useState<string | null>(
    initialReceiptId ?? receipts[0]?.payload.receiptId ?? null
  );
  const [editorJson, setEditorJson] = useState('');
  const [report, setReport] = useState<ReceiptVerificationReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);

  useEffect(() => {
    if (initialReceiptId) {
      setSelectedId(initialReceiptId);
    } else if (!selectedId && receipts[0]) {
      setSelectedId(receipts[0].payload.receiptId);
    }
  }, [initialReceiptId, receipts, selectedId]);

  const selectedReceipt =
    receipts.find((r) => r.payload.receiptId === selectedId) ?? receipts[0] ?? null;

  useEffect(() => {
    if (selectedReceipt) {
      setEditorJson(JSON.stringify(selectedReceipt, null, 2));
      setReport(null);
      setError(null);
      void runVerify(selectedReceipt);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedReceipt?.payload.receiptId]);

  const runVerify = async (parsed: ProofOfCollaborationReceipt) => {
    setVerifying(true);
    setError(null);
    try {
      const res = await onVerifyReceipt(parsed);
      setReport(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed');
    } finally {
      setVerifying(false);
    }
  };

  const handleVerifyEditor = async () => {
    try {
      const parsed = JSON.parse(editorJson) as ProofOfCollaborationReceipt;
      await runVerify(parsed);
    } catch {
      setError('Invalid JSON syntax. Fix the JSON before verifying.');
      setReport(null);
    }
  };

  const handleTamperPrice = () => {
    if (!selectedReceipt) return;
    const copy = structuredClone(selectedReceipt);
    copy.payload.recommendedGrandTotalPaise = 49900000; // Tampered ₹4,99,000
    setEditorJson(JSON.stringify(copy, null, 2));
    void runVerify(copy);
  };

  const handleTamperKey = () => {
    if (!selectedReceipt) return;
    const copy = structuredClone(selectedReceipt);
    copy.embeddedTrustAnchorPublicKeyPem =
      '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAFakeRogueKeyReplacedByAttacker00000=\n-----END PUBLIC KEY-----\n';
    setEditorJson(JSON.stringify(copy, null, 2));
    void runVerify(copy);
  };

  const handleRestore = () => {
    if (!selectedReceipt) return;
    setEditorJson(JSON.stringify(selectedReceipt, null, 2));
    void runVerify(selectedReceipt);
  };

  const handleDownload = () => {
    if (!selectedReceipt) return;
    const blob = new Blob([editorJson], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${selectedReceipt.payload.receiptId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-8">
      <section className="flex flex-col md:flex-row md:items-end md:justify-between gap-4 pb-5 border-b border-nx-border">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-nx-text">
            Proof of Collaboration Receipts
          </h1>
          <p className="text-sm text-nx-text-muted mt-1">
            Original differentiator: portable Ed25519 receipts verified strictly against NEXORA’s pinned trust anchor ({truncateHash(network.trustAnchorFingerprint, 12, 8)}). Signatures prove authorship and integrity, not factual truth.
          </p>
        </div>
      </section>

      {receipts.length === 0 ? (
        <section className="rounded-lg border border-nx-border bg-nx-surface p-10 text-center space-y-4">
          <p className="text-sm text-nx-text-muted">
            No Proof of Collaboration receipts have been issued yet. Complete a verified 3-agent collaboration task to mint your first signed receipt.
          </p>
          <button
            type="button"
            onClick={onGoToCollaboration}
            className="px-4 py-2 rounded-lg bg-nx-accent hover:bg-nx-accent-hover text-white text-sm font-medium cursor-pointer"
          >
            Go to Collaboration Task
          </button>
        </section>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Receipt List */}
          <aside className="xl:col-span-4 rounded-lg border border-nx-border bg-nx-surface divide-y divide-nx-border-subtle">
            {receipts.map((r) => {
              const active = selectedReceipt?.payload.receiptId === r.payload.receiptId;
              return (
                <button
                  key={r.payload.receiptId}
                  type="button"
                  onClick={() => setSelectedId(r.payload.receiptId)}
                  className={`w-full text-left p-4 space-y-1 transition-colors cursor-pointer ${
                    active ? 'bg-nx-surface-raised' : 'hover:bg-nx-surface-raised/60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-mono text-nx-text font-medium">
                      {r.payload.receiptId}
                    </span>
                    <span className="text-[11px] font-mono text-nx-text-dim">
                      {formatShortTime(r.payload.issuedAt)}
                    </span>
                  </div>
                  <div className="text-sm text-nx-text font-medium truncate">
                    {r.payload.taskTitle}
                  </div>
                  <div className="text-xs text-nx-text-muted font-mono tabular-nums">
                    {r.payload.recommendedGrandTotalPaise
                      ? formatINRFromPaise(r.payload.recommendedGrandTotalPaise)
                      : 'No winner'}{' '}
                    · {r.payload.participatingAgents.length} agents
                  </div>
                </button>
              );
            })}
          </aside>

          {/* Inspector & Tamper Workbench */}
          <section className="xl:col-span-8 space-y-6">
            {report && (
              <div
                className={`rounded-lg border p-5 space-y-4 ${
                  report.overallValid
                    ? 'border-emerald-500/40 bg-emerald-500/10'
                    : 'border-red-500/40 bg-red-500/10'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold text-nx-text">
                    {report.overallValid ? (
                      <ShieldCheck className="w-5 h-5 text-emerald-400" />
                    ) : (
                      <XCircle className="w-5 h-5 text-red-400" />
                    )}
                    {report.overallValid
                      ? 'RECEIPT AUTHENTIC — All cryptographic & binding checks passed'
                      : 'VERIFICATION FAILED — Tampering or untrusted anchor detected'}
                  </div>
                  <span className="text-xs font-mono text-nx-text-muted">
                    Anchor {truncateHash(report.verifiedAgainstFingerprint, 12, 6)}
                  </span>
                </div>

                <div className="divide-y divide-nx-border-subtle/60">
                  {report.checks.map((ch) => (
                    <div
                      key={ch.id}
                      className="py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs"
                    >
                      <span className="font-medium text-nx-text flex items-center gap-1.5">
                        {ch.passed ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        ) : (
                          <XCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
                        )}
                        {ch.label}
                      </span>
                      <span className="text-nx-text-muted">{ch.detail}</span>
                    </div>
                  ))}
                </div>

                <p className="text-[11px] text-nx-text-muted leading-relaxed">
                  {report.trustAnchorExplanation}
                </p>
              </div>
            )}

            <div className="rounded-lg border border-nx-border bg-nx-surface p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-sm font-semibold text-nx-text">
                  Interactive Tamper-Detection Verifier
                </h2>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleTamperPrice}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20 text-xs font-medium whitespace-nowrap cursor-pointer"
                  >
                    <AlertTriangle className="w-3.5 h-3.5" />
                    Tamper Cost
                  </button>
                  <button
                    type="button"
                    onClick={handleTamperKey}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/20 text-xs font-medium whitespace-nowrap cursor-pointer"
                  >
                    <AlertTriangle className="w-3.5 h-3.5" />
                    Swap Anchor Key
                  </button>
                  <button
                    type="button"
                    onClick={handleRestore}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-nx-border bg-nx-bg hover:bg-nx-surface-raised text-xs text-nx-text whitespace-nowrap cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Restore
                  </button>
                  <button
                    type="button"
                    onClick={handleDownload}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-nx-border bg-nx-bg hover:bg-nx-surface-raised text-xs text-nx-text whitespace-nowrap cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Export JSON
                  </button>
                </div>
              </div>

              {error && <p className="text-xs text-red-300">{error}</p>}

              <label className="block text-xs text-nx-text-dim space-y-1.5">
                <span>Receipt JSON Payload (edit any field and re-verify)</span>
                <textarea
                  value={editorJson}
                  onChange={(e) => setEditorJson(e.target.value)}
                  rows={16}
                  spellCheck={false}
                  className="w-full rounded-md border border-nx-border bg-nx-bg p-3 text-xs font-mono text-nx-text-muted leading-relaxed"
                />
              </label>

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={verifying}
                  onClick={() => void handleVerifyEditor()}
                  className="px-4 py-2 rounded-lg bg-nx-accent hover:bg-nx-accent-hover disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                >
                  {verifying ? 'Verifying...' : 'Verify Against Pinned Anchor'}
                </button>
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
