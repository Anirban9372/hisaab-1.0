import { useState } from 'react';
import { AlertTriangle, Check, RotateCcw, Trash2, X } from 'lucide-react';
import {
  computeEqualSplit,
  evaluatePolicy,
  formatFullDate,
  formatINR,
} from '../shared/engine.ts';
import {
  CATEGORIES,
  type ClaimStatus,
  type PolicyRule,
  type Receipt,
  type SettlementBatch,
} from '../shared/types.ts';
import { ReceiptEvidence, type EvidenceHighlightTarget } from './ReceiptEvidence.tsx';

interface ReceiptDrawerProps {
  receipt: Receipt;
  policies: PolicyRule[];
  settlementBatch?: SettlementBatch;
  onClose: () => void;
  onUpdate: (
    receipt: Receipt,
    patch: Partial<
      Pick<
        Receipt,
        | 'category'
        | 'claimStatus'
        | 'policyStatus'
        | 'reason'
        | 'printedTotalPaise'
        | 'computedTotalPaise'
        | 'mathStatus'
      >
    >,
    summary: string,
  ) => Promise<void>;
  onDelete: (receipt: Receipt) => Promise<void>;
}

const STATUS_LABEL: Record<ClaimStatus, string> = {
  draft: 'Draft',
  pending: 'Unsettled',
  claimed: 'Claimed',
  settled: 'Cleared',
};

export function ReceiptDrawer({
  receipt,
  policies,
  settlementBatch,
  onClose,
  onUpdate,
  onDelete,
}: ReceiptDrawerProps) {
  const [highlight, setHighlight] = useState<EvidenceHighlightTarget>({ kind: 'total' });
  const [confirmDelete, setConfirmDelete] = useState(false);

  const policyEval = evaluatePolicy(
    receipt.category,
    receipt.printedTotalPaise,
    policies,
    receipt.policyStatus === 'waived',
  );
  const split = computeEqualSplit(receipt.printedTotalPaise, receipt.participants);

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[#07080A]/75 backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Receipt ${receipt.receiptCode} from ${receipt.merchant}`}
    >
      <aside
        className="w-full max-w-xl h-full bg-[#101216] border-l border-[#232730] overflow-y-auto flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drawer Header */}
        <div className="sticky top-0 z-10 bg-[#101216]/95 backdrop-blur-sm px-6 py-4 border-b border-[#232730] flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="font-mono text-xs text-[#7C8492] tabular-nums">
              {receipt.receiptCode} · {formatFullDate(receipt.dateIso)} · {STATUS_LABEL[receipt.claimStatus]}
            </p>
            <h2 className="text-xl font-bold text-[#F5F2EB] mt-0.5 truncate">{receipt.merchant}</h2>
            <p className="text-xs text-[#A3A9B5] mt-0.5 truncate">
              {receipt.city} · Paid by {receipt.paidBy} via {receipt.paymentMode}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close receipt details"
            className="p-2 text-[#7C8492] hover:text-[#F5F2EB] transition-colors shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Drawer Body */}
        <div className="p-6 space-y-6 flex-1">
          {/* Permanent account & settlement record notice */}
          {receipt.claimStatus === 'settled' && (
            <div className="pb-4 border-b border-[#232730] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs text-[#34D399]">
                <Check className="w-4 h-4 shrink-0" />
                <span>
                  Cleared and kept in your account
                  {settlementBatch ? ` · ${settlementBatch.title}` : ''}
                </span>
              </div>
              <button
                type="button"
                onClick={() =>
                  void onUpdate(
                    receipt,
                    { claimStatus: 'pending' },
                    `Reopened ${receipt.receiptCode} (${receipt.merchant}) back to unsettled.`,
                  )
                }
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#A3A9B5] hover:text-[#F59E0B] transition-colors whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reopen
              </button>
            </div>
          )}

          {/* Evidence Image or Interactive Thermal Receipt Slip */}
          <ReceiptEvidence
            receipt={receipt}
            highlight={highlight}
            onHighlight={setHighlight}
          />

          {/* Arithmetic & Policy Exceptions */}
          {receipt.mathStatus === 'mismatch' && (
            <div className="border border-[#FB7185]/35 bg-[#FB7185]/5 p-4 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 text-xs text-[#FECDD3]">
                <AlertTriangle className="w-4 h-4 text-[#FB7185] shrink-0 mt-0.5" />
                <span>
                  Printed total {formatINR(receipt.printedTotalPaise)} differs from computed sum{' '}
                  {formatINR(receipt.computedTotalPaise)}.
                </span>
              </div>
              <button
                type="button"
                onClick={() =>
                  void onUpdate(
                    receipt,
                    { printedTotalPaise: receipt.computedTotalPaise, mathStatus: 'verified' },
                    `Corrected ${receipt.receiptCode} total to verified ${formatINR(receipt.computedTotalPaise)}.`,
                  )
                }
                className="px-3 py-1.5 rounded bg-[#F59E0B] text-[#0C0D10] text-xs font-semibold hover:bg-[#D97706] transition-colors whitespace-nowrap shrink-0"
              >
                Use {formatINR(receipt.computedTotalPaise)}
              </button>
            </div>
          )}

          {receipt.policyStatus === 'over_cap' && (
            <div className="border border-[#F59E0B]/35 bg-[#F59E0B]/5 p-4 rounded-lg flex items-center justify-between gap-3">
              <p className="text-xs text-[#FDE68A]">
                {receipt.category} is {formatINR(policyEval.excessPaise)} over the{' '}
                {formatINR(policyEval.capPaise, false)} cap.
              </p>
              <button
                type="button"
                onClick={() =>
                  void onUpdate(
                    receipt,
                    { policyStatus: 'waived', reason: 'Approved from receipt record' },
                    `Approved over-cap exception for ${receipt.receiptCode}.`,
                  )
                }
                className="px-3 py-1.5 rounded bg-[#F59E0B] text-[#0C0D10] text-xs font-semibold hover:bg-[#D97706] transition-colors whitespace-nowrap shrink-0"
              >
                Approve
              </button>
            </div>
          )}

          {/* Split Breakdown Table */}
          <div className="space-y-2.5">
            <h3 className="text-xs font-medium text-[#7C8492]">Split breakdown</h3>
            <div className="divide-y divide-[#232730] border-y border-[#232730]">
              {split.map((row) => (
                <div
                  key={row.person}
                  className="py-2 flex items-center justify-between text-sm"
                >
                  <span className="text-[#F5F2EB]">
                    {row.person}
                    {row.person === receipt.paidBy ? (
                      <span className="text-xs text-[#7C8492] ml-2">paid bill</span>
                    ) : null}
                  </span>
                  <span className="font-mono tabular-nums text-[#F5F2EB]">
                    {formatINR(row.amountPaise)}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Flat Architectural Category & Status Switches */}
          <div className="grid grid-cols-1 gap-5 pt-1">
            <div className="space-y-2">
              <p className="text-xs font-medium text-[#7C8492]">Category</p>
              <div className="flex flex-wrap gap-x-4 gap-y-2 border-b border-[#232730] pb-2">
                {CATEGORIES.map((cat) => {
                  const active = receipt.category === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => {
                        if (active) return;
                        const pol = evaluatePolicy(
                          cat,
                          receipt.printedTotalPaise,
                          policies,
                          receipt.policyStatus === 'waived',
                        );
                        void onUpdate(
                          receipt,
                          { category: cat, policyStatus: pol.policyStatus },
                          `Moved ${receipt.receiptCode} from ${receipt.category} to ${cat}.`,
                        );
                      }}
                      className={`pb-1 text-xs font-medium border-b-2 transition-colors whitespace-nowrap ${
                        active
                          ? 'text-[#F59E0B] border-[#F59E0B]'
                          : 'text-[#A3A9B5] border-transparent hover:text-[#F5F2EB]'
                      }`}
                    >
                      {cat}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              <p className="text-xs font-medium text-[#7C8492]">Status</p>
              <div className="flex flex-wrap gap-x-5 gap-y-2 border-b border-[#232730] pb-2">
                {(['draft', 'pending', 'claimed', 'settled'] as ClaimStatus[]).map((st) => {
                  const active = receipt.claimStatus === st;
                  return (
                    <button
                      key={st}
                      type="button"
                      onClick={() => {
                        if (active) return;
                        void onUpdate(
                          receipt,
                          { claimStatus: st },
                          `Marked ${receipt.receiptCode} as ${STATUS_LABEL[st].toLowerCase()}.`,
                        );
                      }}
                      className={`pb-1 text-xs font-medium border-b-2 transition-colors whitespace-nowrap ${
                        active
                          ? st === 'settled'
                            ? 'text-[#34D399] border-[#34D399]'
                            : 'text-[#F59E0B] border-[#F59E0B]'
                          : 'text-[#A3A9B5] border-transparent hover:text-[#F5F2EB]'
                      }`}
                    >
                      {STATUS_LABEL[st]}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {receipt.notes && (
            <div className="space-y-1">
              <p className="text-xs font-medium text-[#7C8492]">Notes</p>
              <p className="text-sm text-[#D1D5DB]">{receipt.notes}</p>
            </div>
          )}

          {receipt.reason && (
            <div className="space-y-1">
              <p className="text-xs font-medium text-[#7C8492]">Exception note</p>
              <p className="text-sm text-[#34D399]">{receipt.reason}</p>
            </div>
          )}
        </div>

        {/* Drawer Footer with Safe Two-Step Remove */}
        <div className="px-6 py-4 border-t border-[#232730] flex items-center justify-between gap-4">
          {!confirmDelete ? (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="inline-flex items-center gap-1.5 text-xs text-[#7C8492] hover:text-[#FB7185] transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Remove from account
            </button>
          ) : (
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  const target = receipt;
                  onClose();
                  void onDelete(target);
                }}
                className="px-3 py-1.5 rounded bg-[#FB7185] text-[#0C0D10] text-xs font-semibold hover:bg-[#F43F5E] transition-colors whitespace-nowrap"
              >
                Confirm remove
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="text-xs text-[#A3A9B5] hover:text-[#F5F2EB]"
              >
                Keep receipt
              </button>
            </div>
          )}

          <span className="font-mono text-xs text-[#7C8492] tabular-nums">
            Total {formatINR(receipt.printedTotalPaise)}
          </span>
        </div>
      </aside>
    </div>
  );
}
