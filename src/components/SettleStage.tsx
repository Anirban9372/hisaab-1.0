import { useMemo, useState } from 'react';
import { ArrowRight, Check, ChevronDown, ChevronRight, Loader2 } from 'lucide-react';
import {
  computeMinTransfers,
  formatINR,
  formatINRCompact,
  formatShortDate,
} from '../shared/engine.ts';
import type { Receipt, SettlementBatch, SettlementTransfer } from '../shared/types.ts';

interface SettleStageProps {
  receipts: Receipt[];
  settlements: SettlementBatch[];
  onOpenReceipt: (receipt: Receipt) => void;
  onCommitSettlement: (
    title: string,
    receiptIds: string[],
    totalPaise: number,
    transfers: SettlementTransfer[],
  ) => Promise<void>;
}

export function SettleStage({
  receipts,
  settlements,
  onOpenReceipt,
  onCommitSettlement,
}: SettleStageProps) {
  const [scope, setScope] = useState<'all_unsettled' | 'pending' | 'claimed'>('all_unsettled');
  const [committing, setCommitting] = useState(false);
  const [expandedBatchId, setExpandedBatchId] = useState<string | null>(null);

  const receiptMap = useMemo(() => {
    const m = new Map<string, Receipt>();
    for (const r of receipts) m.set(r.id, r);
    return m;
  }, [receipts]);

  const eligible = useMemo(() => {
    return receipts.filter((r) => {
      if (scope === 'pending') return r.claimStatus === 'pending';
      if (scope === 'claimed') return r.claimStatus === 'claimed';
      return r.claimStatus !== 'settled';
    });
  }, [receipts, scope]);

  const clearedReceipts = useMemo(
    () => receipts.filter((r) => r.claimStatus === 'settled'),
    [receipts],
  );

  const { transfers, balances } = useMemo(() => computeMinTransfers(eligible), [eligible]);
  const openTotalPaise = useMemo(
    () => eligible.reduce((s, r) => s + r.printedTotalPaise, 0),
    [eligible],
  );
  const clearedTotalPaise = useMemo(
    () => clearedReceipts.reduce((s, r) => s + r.printedTotalPaise, 0),
    [clearedReceipts],
  );

  const handleSettle = async () => {
    if (eligible.length === 0 || committing) return;
    setCommitting(true);
    try {
      const label =
        scope === 'pending'
          ? 'Pending bills settlement'
          : scope === 'claimed'
          ? 'Claimed bills settlement'
          : 'Unsettled bills settlement';
      await onCommitSettlement(
        label,
        eligible.map((r) => r.id),
        openTotalPaise,
        transfers,
      );
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div className="space-y-10">
      {/* Header & Underline Scope Switch */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 border-b border-[#232730] pb-5">
        <div className="space-y-1.5">
          <h1 className="text-3xl md:text-4xl font-bold tracking-tight text-[#F5F2EB]">
            Settlements
          </h1>
          <p className="text-sm text-[#A3A9B5]">
            {eligible.length} unsettled · {clearedReceipts.length} cleared and permanently kept in your account
          </p>
        </div>

        <div className="flex items-center gap-6">
          {(
            [
              { id: 'all_unsettled', label: 'All open' },
              { id: 'pending', label: 'Pending' },
              { id: 'claimed', label: 'Claimed' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setScope(t.id)}
              className={`pb-1 text-xs font-medium border-b-2 transition-colors whitespace-nowrap ${
                scope === t.id
                  ? 'text-[#F5F2EB] border-[#F59E0B]'
                  : 'text-[#7C8492] border-transparent hover:text-[#D1D5DB]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Minimum Transfers + Net Balances */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
        <section className="lg:col-span-7 space-y-5">
          <div className="flex items-baseline justify-between gap-4">
            <h2 className="text-lg font-bold text-[#F5F2EB]">Transfers to clear open bills</h2>
            <span className="font-mono text-xs text-[#F59E0B] tabular-nums">
              {transfers.length} transfer{transfers.length === 1 ? '' : 's'} · {formatINR(openTotalPaise)}
            </span>
          </div>

          {transfers.length === 0 ? (
            <div className="py-10 border-y border-[#232730] flex items-center gap-3 text-sm text-[#34D399]">
              <Check className="w-4 h-4 shrink-0" />
              <span>All bills in this scope are already cleared. They remain clickable below.</span>
            </div>
          ) : (
            <>
              <div className="divide-y divide-[#232730] border-y border-[#232730]">
                {transfers.map((tr, i) => (
                  <div
                    key={`${tr.from}-${tr.to}-${i}`}
                    className="py-4 flex items-center justify-between gap-4"
                  >
                    <div className="flex items-center gap-3 text-sm font-medium text-[#F5F2EB]">
                      <span>{tr.from}</span>
                      <ArrowRight className="w-4 h-4 text-[#F59E0B]" />
                      <span>{tr.to}</span>
                    </div>
                    <span className="font-mono text-base font-semibold tabular-nums text-[#F59E0B]">
                      {formatINR(tr.amountPaise)}
                    </span>
                  </div>
                ))}
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                <p className="text-xs text-[#7C8492]">
                  Settling moves these bills to Cleared — none are deleted.
                </p>
                <button
                  type="button"
                  disabled={committing}
                  onClick={() => void handleSettle()}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-md bg-[#F59E0B] text-[#0C0D10] font-semibold text-xs hover:bg-[#D97706] disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  {committing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                  {committing ? 'Clearing...' : `Clear ${eligible.length} bill${eligible.length === 1 ? '' : 's'}`}
                </button>
              </div>
            </>
          )}
        </section>

        <section className="lg:col-span-5 space-y-4">
          <h2 className="text-lg font-bold text-[#F5F2EB]">Net balances</h2>
          {balances.length === 0 ? (
            <p className="text-sm text-[#7C8492] py-6 border-y border-[#232730]">No open balances.</p>
          ) : (
            <div className="divide-y divide-[#232730] border-y border-[#232730]">
              {balances.map((b) => (
                <div key={b.person} className="py-3 flex items-center justify-between gap-4">
                  <div>
                    <p className="text-sm font-medium text-[#F5F2EB]">{b.person}</p>
                    <p className="text-xs text-[#7C8492] font-mono tabular-nums">
                      Paid {formatINRCompact(b.paidPaise)} · Share {formatINRCompact(b.sharePaise)}
                    </p>
                  </div>
                  <span
                    className={`font-mono text-sm font-semibold tabular-nums ${
                      b.netPaise > 0
                        ? 'text-[#34D399]'
                        : b.netPaise < 0
                        ? 'text-[#F59E0B]'
                        : 'text-[#7C8492]'
                    }`}
                  >
                    {b.netPaise > 0 ? `+${formatINR(b.netPaise, false)}` : formatINR(b.netPaise, false)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Clickable Unsettled Bills List */}
      {eligible.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-baseline justify-between">
            <h2 className="text-base font-bold text-[#F5F2EB]">
              Unsettled receipts ({eligible.length})
            </h2>
            <span className="text-xs text-[#7C8492]">Click any bill to inspect</span>
          </div>
          <div className="divide-y divide-[#1A1D24] border-y border-[#232730]">
            {eligible.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => onOpenReceipt(r)}
                className="w-full py-3 px-1 flex items-center justify-between gap-4 text-left hover:bg-[#13151A] transition-colors group"
              >
                <div className="min-w-0 flex items-baseline gap-3">
                  <span className="font-mono text-xs text-[#7C8492] group-hover:text-[#F59E0B] shrink-0">
                    {r.receiptCode}
                  </span>
                  <span className="text-sm text-[#F5F2EB] group-hover:text-[#F59E0B] truncate transition-colors">
                    {r.merchant}
                  </span>
                  <span className="text-xs text-[#7C8492] hidden sm:inline shrink-0">
                    {r.category} · {formatShortDate(r.dateIso)} · Paid by {r.paidBy}
                  </span>
                </div>
                <span className="font-mono text-sm font-semibold tabular-nums text-[#F5F2EB] shrink-0">
                  {formatINR(r.printedTotalPaise)}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Past Settlement Batches — Expandable to reveal every linked receipt! */}
      {settlements.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-base font-bold text-[#F5F2EB]">Settlement history</h2>
          <div className="divide-y divide-[#232730] border-y border-[#232730]">
            {settlements.map((batch) => {
              const isOpen = expandedBatchId === batch.id;
              const linked = batch.receiptIds
                .map((id) => receiptMap.get(id))
                .filter((r): r is Receipt => Boolean(r));
              return (
                <div key={batch.id}>
                  <button
                    type="button"
                    onClick={() => setExpandedBatchId(isOpen ? null : batch.id)}
                    className="w-full py-3.5 flex items-center justify-between gap-4 text-left hover:bg-[#13151A] transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {isOpen ? (
                        <ChevronDown className="w-4 h-4 text-[#F59E0B] shrink-0" />
                      ) : (
                        <ChevronRight className="w-4 h-4 text-[#7C8492] shrink-0" />
                      )}
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-[#F5F2EB] truncate">{batch.title}</p>
                        <p className="text-xs text-[#7C8492]">
                          {batch.receiptCount} bills · {batch.transfers.length} transfer{batch.transfers.length === 1 ? '' : 's'}
                        </p>
                      </div>
                    </div>
                    <span className="font-mono text-sm font-semibold tabular-nums text-[#34D399] shrink-0">
                      {formatINR(batch.totalPaise)}
                    </span>
                  </button>

                  {isOpen && (
                    <div className="pl-7 pb-4 space-y-2">
                      {linked.length === 0 ? (
                        <p className="text-xs text-[#7C8492]">Linked bills are no longer in this vault.</p>
                      ) : (
                        linked.map((r) => (
                          <button
                            key={r.id}
                            type="button"
                            onClick={() => onOpenReceipt(r)}
                            className="w-full py-2 flex items-center justify-between gap-4 text-left border-b border-[#1A1D24] last:border-b-0 hover:text-[#F59E0B] transition-colors group"
                          >
                            <span className="text-xs text-[#D1D5DB] group-hover:text-[#F59E0B] truncate">
                              <span className="font-mono text-[#7C8492] mr-2">{r.receiptCode}</span>
                              {r.merchant} · {formatShortDate(r.dateIso)}
                            </span>
                            <span className="font-mono text-xs tabular-nums text-[#A3A9B5] shrink-0">
                              {formatINR(r.printedTotalPaise)}
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Permanent Archive of All Cleared Receipts — Always Visible & Clickable */}
      <section className="space-y-3">
        <div className="flex items-baseline justify-between gap-4">
          <h2 className="text-base font-bold text-[#F5F2EB]">
            Cleared receipts ({clearedReceipts.length})
          </h2>
          <span className="font-mono text-xs text-[#34D399] tabular-nums">
            {formatINR(clearedTotalPaise)} cleared
          </span>
        </div>

        {clearedReceipts.length === 0 ? (
          <p className="text-sm text-[#7C8492] py-6 border-y border-[#232730]">
            Bills you clear will stay permanently archived and clickable right here.
          </p>
        ) : (
          <div className="divide-y divide-[#1A1D24] border-y border-[#232730]">
            {clearedReceipts.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => onOpenReceipt(r)}
                className="w-full py-3 px-1 flex items-center justify-between gap-4 text-left hover:bg-[#13151A] transition-colors group"
              >
                <div className="min-w-0 flex items-baseline gap-3">
                  <span className="font-mono text-xs text-[#7C8492] group-hover:text-[#F59E0B] shrink-0">
                    {r.receiptCode}
                  </span>
                  <span className="text-sm text-[#D1D5DB] group-hover:text-[#F59E0B] truncate transition-colors">
                    {r.merchant}
                  </span>
                  <span className="text-xs text-[#7C8492] hidden sm:inline shrink-0">
                    {r.category} · {formatShortDate(r.dateIso)} · Paid by {r.paidBy}
                  </span>
                </div>
                <div className="flex items-center gap-4 shrink-0">
                  <span className="text-xs text-[#34D399] hidden sm:inline">Cleared</span>
                  <span className="font-mono text-sm tabular-nums text-[#F5F2EB]">
                    {formatINR(r.printedTotalPaise)}
                  </span>
                </div>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
