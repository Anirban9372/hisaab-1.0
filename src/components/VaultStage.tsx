import { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Loader2,
  Mic,
  MicOff,
  Search,
  X,
} from 'lucide-react';
import {
  computeReceiptAggregate,
  formatINR,
  formatINRCompact,
  formatShortDate,
} from '../shared/engine.ts';
import {
  type Category,
  type ClaimStatus,
  type PolicyRule,
  type RagCommandResponse,
  type Receipt,
  type ReceiptEditDiff,
  type SettlementTransfer,
} from '../shared/types.ts';

interface VaultStageProps {
  ownerScope: string;
  receipts: Receipt[];
  policies: PolicyRule[];
  indexingStatus: 'idle' | 'indexing' | 'ready';
  onOpenReceipt: (receipt: Receipt) => void;
  onApplyBatchEdit: (diffs: ReceiptEditDiff[], summary: string) => Promise<void>;
  onUpdatePolicyCap: (category: Category, newCapPaise: number) => Promise<void>;
  onCommitSettlement: (
    title: string,
    receiptIds: string[],
    totalPaise: number,
    transfers: SettlementTransfer[],
  ) => Promise<void>;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

const EXAMPLE_COMMANDS = [
  'Show receipts over policy cap',
  'Move all Starbucks receipts to Client',
  'Find rides to Salt Lake',
  'Show math mismatches',
  'Who owes whom?',
];

type LedgerFilter = 'all' | 'unsettled' | 'cleared' | 'over_cap' | 'mismatch';

const STATE_LABEL: Record<ClaimStatus, string> = {
  draft: 'Draft',
  pending: 'Unsettled',
  claimed: 'Claimed',
  settled: 'Cleared',
};

interface SpeechRec {
  lang: string;
  interimResults: boolean;
  onresult: ((ev: { results: { 0: { 0: { transcript: string } } } }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export function VaultStage({
  ownerScope,
  receipts,
  policies,
  indexingStatus,
  onOpenReceipt,
  onApplyBatchEdit,
  onUpdatePolicyCap,
  onCommitSettlement,
  onNotify,
}: VaultStageProps) {
  const [command, setCommand] = useState('');
  const [listening, setListening] = useState(false);
  const [running, setRunning] = useState(false);
  const [applying, setApplying] = useState(false);
  const [ragError, setRagError] = useState<string | null>(null);
  const [ragResult, setRagResult] = useState<RagCommandResponse | null>(null);
  const [filter, setFilter] = useState<LedgerFilter>('all');
  const recognitionRef = useRef<SpeechRec | null>(null);

  const receiptMap = useMemo(() => {
    const m = new Map<string, Receipt>();
    for (const r of receipts) m.set(r.id, r);
    return m;
  }, [receipts]);

  const summary = useMemo(() => computeReceiptAggregate(receipts), [receipts]);
  const clearedCount = useMemo(
    () => receipts.filter((r) => r.claimStatus === 'settled').length,
    [receipts],
  );
  const unsettledCount = receipts.length - clearedCount;

  const displayedRows = useMemo(() => {
    if (ragResult?.component === 'rag_answer_card') {
      return ragResult.matchedReceipts
        .map((m) => receiptMap.get(m.id))
        .filter((r): r is Receipt => Boolean(r));
    }

    return receipts.filter((r) => {
      if (filter === 'unsettled') return r.claimStatus !== 'settled';
      if (filter === 'cleared') return r.claimStatus === 'settled';
      if (filter === 'over_cap') return r.policyStatus === 'over_cap';
      if (filter === 'mismatch') return r.mathStatus === 'mismatch';
      return true;
    });
  }, [receipts, ragResult, filter, receiptMap]);

  const runRagCommand = async (rawCommand: string) => {
    const trimmed = rawCommand.trim();
    if (!trimmed) return;
    setCommand(trimmed);
    setRunning(true);
    setRagError(null);

    try {
      const res = await fetch('/api/rag/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ownerScope,
          command: trimmed,
          receipts: receipts.map((r) => ({
            id: r.id,
            receiptCode: r.receiptCode,
            merchant: r.merchant,
            city: r.city,
            category: r.category,
            dateIso: r.dateIso,
            subtotalPaise: r.subtotalPaise,
            taxPaise: r.taxPaise,
            roundOffPaise: r.roundOffPaise,
            printedTotalPaise: r.printedTotalPaise,
            computedTotalPaise: r.computedTotalPaise,
            mathStatus: r.mathStatus,
            policyStatus: r.policyStatus,
            claimStatus: r.claimStatus,
            paidBy: r.paidBy,
            participants: r.participants,
            lineItems: r.lineItems.map((li) => ({
              id: li.id,
              description: li.description,
              quantity: li.quantity,
              amountPaise: li.amountPaise,
            })),
            notes: r.notes,
            reason: r.reason,
            paymentMode: r.paymentMode,
          })),
          policies: policies.map((p) => ({
            id: p.category,
            category: p.category,
            capPaise: p.capPaise,
            description: p.description,
          })),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Could not process vault query.');
      setRagResult(json as RagCommandResponse);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Search failed.';
      setRagError(msg);
      onNotify(msg, 'error');
    } finally {
      setRunning(false);
    }
  };

  const toggleVoice = () => {
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRec;
      webkitSpeechRecognition?: new () => SpeechRec;
    };
    const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Ctor) {
      onNotify('Voice input is not supported in this browser.', 'info');
      return;
    }
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }
    const rec = new Ctor();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.onresult = (ev) => {
      const transcript = ev.results?.[0]?.[0]?.transcript || '';
      if (transcript) {
        setCommand(transcript);
        void runRagCommand(transcript);
      }
    };
    rec.onerror = () => {
      setListening(false);
      onNotify('Microphone unavailable. Type your question instead.', 'info');
    };
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  const handleConfirmBatchEdit = async () => {
    if (!ragResult?.editDiffs?.length || applying) return;
    setApplying(true);
    try {
      await onApplyBatchEdit(
        ragResult.editDiffs,
        ragResult.editSummary || `Updated ${ragResult.editDiffs.length} receipt(s).`,
      );
      setRagResult(null);
    } finally {
      setApplying(false);
    }
  };

  const handleConfirmPolicyChange = async () => {
    if (!ragResult?.policyChange || applying) return;
    setApplying(true);
    try {
      await onUpdatePolicyCap(ragResult.policyChange.category, ragResult.policyChange.afterCapPaise);
      setRagResult(null);
    } finally {
      setApplying(false);
    }
  };

  const handleConfirmRagSettlement = async () => {
    if (!ragResult?.transfers || applying) return;
    setApplying(true);
    try {
      await onCommitSettlement(
        ragResult.headline,
        ragResult.matchedReceipts.map((m) => m.id),
        ragResult.aggregate.totalPaise,
        ragResult.transfers,
      );
      setRagResult(null);
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="space-y-9">
      {/* Grounded Editorial Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-6">
        <div className="space-y-2">
          <h1 className="text-3xl md:text-4xl font-bold tracking-tight text-[#F5F2EB]">
            Receipt ledger
          </h1>
          <p className="text-sm text-[#A3A9B5]">
            {receipts.length} bills stored · {unsettledCount} unsettled · {clearedCount} cleared ·{' '}
            <span className="font-mono tabular-nums text-[#F5F2EB]">{formatINRCompact(summary.totalPaise)}</span> total
            {indexingStatus === 'indexing' ? ' · Syncing search index' : ''}
          </p>
        </div>

        <div className="flex items-baseline gap-7 text-sm">
          <div>
            <p className="text-xs text-[#7C8492]">Open balance</p>
            <p className="font-mono text-xl font-semibold tabular-nums text-[#F5F2EB] mt-0.5">
              {formatINRCompact(summary.unsettledPaise)}
            </p>
          </div>
          <div>
            <p className="text-xs text-[#7C8492]">Over cap</p>
            <p className="font-mono text-xl font-semibold tabular-nums text-[#F59E0B] mt-0.5">
              {summary.overCapCount}
            </p>
          </div>
          <div>
            <p className="text-xs text-[#7C8492]">Math gaps</p>
            <p className="font-mono text-xl font-semibold tabular-nums text-[#FB7185] mt-0.5">
              {summary.mismatchCount}
            </p>
          </div>
        </div>
      </div>

      {/* Minimal Architectural Search & Edit Bar */}
      <div className="space-y-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runRagCommand(command);
          }}
          className="flex items-center gap-3 bg-[#13151A] border border-[#232730] focus-within:border-[#F59E0B] rounded-lg px-3 py-2 transition-colors"
        >
          <button
            type="button"
            onClick={toggleVoice}
            aria-label={listening ? 'Stop voice input' : 'Speak search or edit command'}
            className={`p-2 rounded transition-colors shrink-0 ${
              listening ? 'bg-[#FB7185] text-[#0C0D10]' : 'text-[#F59E0B] hover:bg-[#1E222B]'
            }`}
          >
            {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
          </button>

          <Search className="w-4 h-4 text-[#7C8492] shrink-0 hidden sm:block" />

          <input
            type="text"
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder='Ask or edit — "Move all Starbucks receipts to Client" or "Show bills with Sayan"'
            className="flex-1 bg-transparent text-sm text-[#F5F2EB] placeholder:text-[#7C8492] focus:outline-none py-1.5"
          />

          {ragResult && (
            <button
              type="button"
              onClick={() => {
                setRagResult(null);
                setCommand('');
              }}
              className="p-1.5 text-[#7C8492] hover:text-[#F5F2EB] transition-colors shrink-0"
              aria-label="Clear query"
            >
              <X className="w-4 h-4" />
            </button>
          )}

          <button
            type="submit"
            disabled={running || !command.trim()}
            className="px-4 py-2 rounded-md bg-[#F59E0B] text-[#0C0D10] text-xs font-semibold hover:bg-[#D97706] disabled:opacity-45 transition-colors shrink-0 whitespace-nowrap"
          >
            {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Run'}
          </button>
        </form>

        {/* Quiet plain-text shortcut links (no pill clutter) */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-[#7C8492]">
          {EXAMPLE_COMMANDS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() => void runRagCommand(prompt)}
              className="hover:text-[#F5F2EB] underline underline-offset-4 decoration-[#2E333E] hover:decoration-[#F59E0B] transition-colors whitespace-nowrap"
            >
              {prompt}
            </button>
          ))}
        </div>
      </div>

      {ragError && (
        <div className="border-t border-b border-[#FB7185]/40 py-3 flex items-center gap-2.5 text-sm text-[#FECDD3]">
          <AlertTriangle className="w-4 h-4 text-[#FB7185] shrink-0" />
          <span>{ragError}</span>
        </div>
      )}

      {/* Search / Edit Result Band */}
      {running && (
        <div className="border-y border-[#232730] py-6 space-y-2.5 animate-pulse">
          <div className="h-5 w-56 bg-[#1A1D24] rounded" />
          <div className="h-4 w-80 max-w-full bg-[#1A1D24] rounded" />
        </div>
      )}

      {!running && ragResult && (
        <section className="bg-[#13151A] border border-[#232730] rounded-lg p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-4 border-b border-[#232730]">
            <div className="space-y-1">
              <p className="text-xs text-[#F59E0B]">
                {ragResult.retrievalMode === 'hybrid_embedding' ? 'Semantic + exact match' : 'Structured match'}
                {ragResult.appliedFilters.length > 0 ? ` · ${ragResult.appliedFilters.join(' · ')}` : ''}
              </p>
              <h2 className="text-xl font-bold text-[#F5F2EB]">{ragResult.headline}</h2>
              <p className="text-sm text-[#A3A9B5]">{ragResult.explanation}</p>
            </div>
            <button
              type="button"
              onClick={() => setRagResult(null)}
              className="text-xs text-[#7C8492] hover:text-[#F5F2EB] whitespace-nowrap self-start"
            >
              Clear result
            </button>
          </div>

          {ragResult.component === 'rag_answer_card' && (
            <div className="flex flex-wrap items-baseline gap-x-8 gap-y-3 text-sm">
              <div>
                <span className="text-xs text-[#7C8492] mr-2">Matched</span>
                <span className="font-mono font-semibold tabular-nums text-[#F5F2EB]">
                  {ragResult.aggregate.count} bills
                </span>
              </div>
              <div>
                <span className="text-xs text-[#7C8492] mr-2">Exact sum</span>
                <span className="font-mono font-semibold tabular-nums text-[#F5F2EB]">
                  {formatINR(ragResult.aggregate.totalPaise)}
                </span>
              </div>
              <div>
                <span className="text-xs text-[#7C8492] mr-2">Tax</span>
                <span className="font-mono tabular-nums text-[#A3A9B5]">
                  {formatINR(ragResult.aggregate.taxPaise)}
                </span>
              </div>
              <div>
                <span className="text-xs text-[#7C8492] mr-2">Over cap</span>
                <span className="font-mono tabular-nums text-[#F59E0B]">
                  {ragResult.aggregate.overCapCount}
                </span>
              </div>
            </div>
          )}

          {ragResult.component === 'batch_edit_preview' && ragResult.editDiffs && (
            <div className="space-y-4">
              {ragResult.editDiffs.length === 0 ? (
                <p className="text-sm text-[#A3A9B5]">No matching receipts require that update.</p>
              ) : (
                <>
                  <div className="divide-y divide-[#232730] max-h-72 overflow-y-auto border-y border-[#232730]">
                    {ragResult.editDiffs.map((diff) => {
                      const target = receiptMap.get(diff.receiptId);
                      return (
                        <div
                          key={diff.receiptId}
                          className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                        >
                          <button
                            type="button"
                            onClick={() => target && onOpenReceipt(target)}
                            className="text-left group"
                          >
                            <span className="font-mono text-[#7C8492] mr-2">{diff.receiptCode}</span>
                            <span className="text-[#F5F2EB] font-medium group-hover:text-[#F59E0B] underline-offset-4 group-hover:underline">
                              {diff.merchant}
                            </span>
                            <span className="text-[#7C8492] ml-2 font-mono tabular-nums">
                              {formatShortDate(diff.dateIso)} · {formatINR(diff.printedTotalPaise, false)}
                            </span>
                          </button>
                          <div className="flex flex-wrap items-center gap-3">
                            {diff.changes.map((ch, idx) => (
                              <span key={idx} className="inline-flex items-center gap-1.5">
                                <span className="text-[#7C8492]">{ch.label}</span>
                                <span className="line-through text-[#A3A9B5]">{ch.before}</span>
                                <ArrowRight className="w-3 h-3 text-[#F59E0B]" />
                                <span className="text-[#F59E0B] font-semibold">{ch.after}</span>
                              </span>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <div className="flex items-center gap-4">
                    <button
                      type="button"
                      disabled={applying}
                      onClick={() => void handleConfirmBatchEdit()}
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-md bg-[#F59E0B] text-[#0C0D10] text-xs font-semibold hover:bg-[#D97706] disabled:opacity-50 transition-colors whitespace-nowrap"
                    >
                      {applying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                      Apply {ragResult.editDiffs.length} change{ragResult.editDiffs.length === 1 ? '' : 's'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setRagResult(null)}
                      className="text-xs text-[#A3A9B5] hover:text-[#F5F2EB]"
                    >
                      Cancel
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {ragResult.component === 'policy_confirm_card' && ragResult.policyChange && (
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="text-sm font-mono tabular-nums text-[#F5F2EB] inline-flex items-center gap-2">
                <span>{ragResult.policyChange.category}</span>
                <span className="line-through text-[#A3A9B5]">
                  {formatINR(ragResult.policyChange.beforeCapPaise, false)}
                </span>
                <ArrowRight className="w-3.5 h-3.5 text-[#F59E0B]" />
                <span className="text-[#F59E0B] font-semibold">
                  {formatINR(ragResult.policyChange.afterCapPaise, false)}
                </span>
              </div>
              <div className="flex items-center gap-4">
                <button
                  type="button"
                  disabled={applying}
                  onClick={() => void handleConfirmPolicyChange()}
                  className="px-4 py-2 rounded-md bg-[#F59E0B] text-[#0C0D10] text-xs font-semibold hover:bg-[#D97706] disabled:opacity-50"
                >
                  {applying ? 'Updating...' : 'Confirm update'}
                </button>
                <button
                  type="button"
                  onClick={() => setRagResult(null)}
                  className="text-xs text-[#A3A9B5] hover:text-[#F5F2EB]"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {ragResult.component === 'settlement_card' && ragResult.transfers && (
            <div className="space-y-4">
              <div className="divide-y divide-[#232730] border-y border-[#232730]">
                {ragResult.transfers.map((t, i) => (
                  <div key={`${t.from}-${t.to}-${i}`} className="py-2.5 flex items-center justify-between text-sm">
                    <span className="inline-flex items-center gap-2 text-[#F5F2EB]">
                      {t.from}
                      <ArrowRight className="w-3.5 h-3.5 text-[#F59E0B]" />
                      {t.to}
                    </span>
                    <span className="font-mono font-semibold tabular-nums text-[#F59E0B]">
                      {formatINR(t.amountPaise)}
                    </span>
                  </div>
                ))}
              </div>
              {ragResult.transfers.length > 0 && (
                <button
                  type="button"
                  disabled={applying}
                  onClick={() => void handleConfirmRagSettlement()}
                  className="px-5 py-2.5 rounded-md bg-[#F59E0B] text-[#0C0D10] text-xs font-semibold hover:bg-[#D97706] disabled:opacity-50"
                >
                  {applying ? 'Settling...' : `Mark ${ragResult.matchedReceipts.length} bills cleared`}
                </button>
              )}
            </div>
          )}
        </section>
      )}

      {/* Architectural Underline Filter Tabs + Crisp Ledger Table */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#232730]">
          <div className="flex items-center gap-6 overflow-x-auto">
            {(
              [
                { id: 'all', label: `All (${receipts.length})` },
                { id: 'unsettled', label: `Unsettled (${unsettledCount})` },
                { id: 'cleared', label: `Cleared (${clearedCount})` },
                { id: 'over_cap', label: `Over cap (${summary.overCapCount})` },
                { id: 'mismatch', label: `Math gap (${summary.mismatchCount})` },
              ] as { id: LedgerFilter; label: string }[]
            ).map((tab) => {
              const active = filter === tab.id && ragResult?.component !== 'rag_answer_card';
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setFilter(tab.id);
                    if (ragResult?.component === 'rag_answer_card') setRagResult(null);
                  }}
                  className={`pb-3 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'text-[#F5F2EB] border-[#F59E0B]'
                      : 'text-[#7C8492] border-transparent hover:text-[#D1D5DB]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
          <p className="pb-3 text-xs text-[#7C8492] hidden sm:block">
            Click any bill to inspect evidence or change status
          </p>
        </div>

        {/* Columnar Ledger — flat, unboxed, zero card-within-card noise */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#232730] text-xs font-medium text-[#7C8492]">
                <th className="py-2.5 pr-4 font-medium whitespace-nowrap">Bill</th>
                <th className="py-2.5 pr-4 font-medium">Merchant</th>
                <th className="py-2.5 pr-4 font-medium hidden md:table-cell whitespace-nowrap">Category</th>
                <th className="py-2.5 pr-4 font-medium hidden sm:table-cell whitespace-nowrap">Date</th>
                <th className="py-2.5 pr-4 font-medium hidden lg:table-cell whitespace-nowrap">People</th>
                <th className="py-2.5 pr-4 font-medium whitespace-nowrap">State</th>
                <th className="py-2.5 text-right font-medium whitespace-nowrap">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1A1D24]">
              {displayedRows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-sm text-[#7C8492]">
                    No receipts match this view.
                  </td>
                </tr>
              ) : (
                displayedRows.map((r) => (
                  <tr
                    key={r.id}
                    onClick={() => onOpenReceipt(r)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onOpenReceipt(r);
                      }
                    }}
                    tabIndex={0}
                    role="button"
                    className="group cursor-pointer hover:bg-[#13151A] focus:bg-[#13151A] focus:outline-none transition-colors"
                  >
                    <td className="py-3.5 pr-4 font-mono text-xs text-[#7C8492] group-hover:text-[#F59E0B] tabular-nums whitespace-nowrap">
                      {r.receiptCode}
                    </td>
                    <td className="py-3.5 pr-4 max-w-[260px]">
                      <p className="text-sm font-medium text-[#F5F2EB] truncate group-hover:text-[#F59E0B] transition-colors">
                        {r.merchant}
                      </p>
                      <p className="text-xs text-[#7C8492] md:hidden truncate mt-0.5">
                        {r.category} · {formatShortDate(r.dateIso)}
                      </p>
                    </td>
                    <td className="py-3.5 pr-4 text-xs text-[#A3A9B5] hidden md:table-cell whitespace-nowrap">
                      {r.category}
                    </td>
                    <td className="py-3.5 pr-4 text-xs text-[#A3A9B5] font-mono tabular-nums hidden sm:table-cell whitespace-nowrap">
                      {formatShortDate(r.dateIso)}
                    </td>
                    <td className="py-3.5 pr-4 text-xs text-[#7C8492] hidden lg:table-cell whitespace-nowrap">
                      {r.paidBy} · {r.participants.length} split
                    </td>
                    <td className="py-3.5 pr-4 text-xs whitespace-nowrap">
                      <span
                        className={
                          r.mathStatus === 'mismatch'
                            ? 'text-[#FB7185]'
                            : r.policyStatus === 'over_cap'
                            ? 'text-[#F59E0B]'
                            : r.claimStatus === 'settled'
                            ? 'text-[#34D399]'
                            : 'text-[#A3A9B5]'
                        }
                      >
                        {r.mathStatus === 'mismatch'
                          ? 'Math gap'
                          : r.policyStatus === 'over_cap'
                          ? 'Over cap'
                          : STATE_LABEL[r.claimStatus]}
                      </span>
                    </td>
                    <td className="py-3.5 text-right font-mono text-sm font-semibold tabular-nums text-[#F5F2EB] whitespace-nowrap">
                      {formatINR(r.printedTotalPaise)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
