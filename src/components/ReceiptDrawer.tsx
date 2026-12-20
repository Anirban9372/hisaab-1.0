import { useState } from 'react';
import { AlertTriangle, Check, Mic, RotateCcw, Trash2, X } from 'lucide-react';
import {
  computeReceiptBalances,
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
        | 'payers'
        | 'splitMode'
        | 'lineItems'
        | 'participants'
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
  const [splitCommand, setSplitCommand] = useState('');
  const [splitPreview, setSplitPreview] = useState<{
    payers?: Receipt['payers'];
    lineItems: Receipt['lineItems'];
    participants: string[];
    splitMode?: Receipt['splitMode'];
    breakdown: { person: string; paidPaise: number; sharePaise: number; netPaise: number }[];
    transfers: { from: string; to: string; amountPaise: number }[];
    directAnswer?: string;
  } | null>(null);
  const [splitWarning, setSplitWarning] = useState('');
  const [listening, setListening] = useState(false);

  const policyEval = evaluatePolicy(
    receipt.category,
    receipt.printedTotalPaise,
    policies,
    receipt.policyStatus === 'waived',
  );
  const liveBalances = computeReceiptBalances(receipt);

  const runSplitCommand = async () => {
    if (!splitCommand.trim()) return;
    setSplitWarning('');
    try {
      const response = await fetch('/api/receipts/split-command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ receipt, transcript: splitCommand, activeUserLabel: 'You' }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not process split command.');
      setSplitPreview({
        payers: data.updatedPayers,
        lineItems: data.updatedLineItems,
        participants: data.updatedParticipants,
        splitMode: data.updatedSplitMode,
        breakdown: data.breakdown,
        transfers: data.transfers,
        directAnswer: data.directAnswer,
      });
      setSplitWarning((data.warnings || []).join(' ') || data.directAnswer || '');
    } catch (error) {
      setSplitWarning(error instanceof Error ? error.message : 'Could not process split command.');
    }
  };

  const toggleVoice = () => {
    const w = window as unknown as {
      SpeechRecognition?: new () => { lang: string; interimResults: boolean; onresult: ((ev: { results: { 0: { 0: { transcript: string } } } }) => void) | null; onend: (() => void) | null; start: () => void; stop: () => void };
      webkitSpeechRecognition?: new () => { lang: string; interimResults: boolean; onresult: ((ev: { results: { 0: { 0: { transcript: string } } } }) => void) | null; onend: (() => void) | null; start: () => void; stop: () => void };
    };
    const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Ctor) {
      setSplitWarning('Voice input is not supported in this browser.');
      return;
    }
    if (listening) {
      setListening(false);
      return;
    }
    const recognition = new Ctor();
    recognition.lang = 'en-IN';
    recognition.interimResults = false;
    recognition.onresult = (event) => setSplitCommand(event.results[0][0].transcript);
    recognition.onend = () => setListening(false);
    recognition.start();
    setListening(true);
  };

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

          {receipt.lineItems.length > 0 && (
            <div className="space-y-3 border-y border-[#232730] py-3">
              <h3 className="text-xs font-medium text-[#7C8492]">Item shares</h3>
              {receipt.lineItems.map((item) => {
                const shares = item.shares?.length
                  ? item.shares
                  : receipt.participants.map((person) => ({ person, weight: 1 }));
                const updateShares = (nextShares: { person: string; weight: number; sizeLabel?: string }[]) => {
                  const lineItems = receipt.lineItems.map((candidate) =>
                    candidate.id === item.id ? { ...candidate, shares: nextShares } : candidate,
                  );
                  void onUpdate(receipt, { lineItems, splitMode: 'itemized' }, `Updated item shares for ${item.description}.`);
                };
                return (
                  <div key={item.id} className="border-b border-[#232730] pb-2 last:border-b-0">
                    <p className="text-xs text-[#D1D5DB]">{item.description}</p>
                    <div className="flex flex-wrap gap-x-3 gap-y-1 mt-1">
                      {receipt.participants.map((person) => {
                        const share = shares.find((candidate) => candidate.person === person);
                        return (
                          <button
                            key={person}
                            type="button"
                            onClick={() => updateShares(share ? shares.filter((candidate) => candidate.person !== person) : [...shares, { person, weight: 1 }])}
                            className={`text-xs underline underline-offset-4 ${share ? 'text-[#F59E0B]' : 'text-[#7C8492]'}`}
                          >
                            {person}
                          </button>
                        );
                      })}
                    </div>
                    {shares.map((share) => (
                      <div key={share.person} className="flex items-center gap-2 mt-1 text-xs">
                        <span className="text-[#A3A9B5] w-16 truncate">{share.person}</span>
                        {[0.5, 1, 2].map((weight) => (
                          <button
                            key={weight}
                            type="button"
                            onClick={() => updateShares(shares.map((candidate) => candidate.person === share.person ? { ...candidate, weight, sizeLabel: weight === 0.5 ? 'Half' : weight === 2 ? 'Double' : 'Full' } : candidate))}
                            className={share.weight === weight ? 'text-[#F59E0B]' : 'text-[#7C8492]'}
                          >
                            {weight === 0.5 ? '½' : `${weight}×`}
                          </button>
                        ))}
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          )}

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

          <div className="space-y-2 border-y border-[#232730] py-3">
            <div className="flex items-center gap-2">
              <button type="button" onClick={toggleVoice} className="text-[#F59E0B]" aria-label={listening ? 'Stop voice split command' : 'Start voice split command'}>
                <Mic className="w-4 h-4" />
              </button>
              <input
                value={splitCommand}
                onChange={(event) => setSplitCommand(event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Enter') void runSplitCommand(); }}
                placeholder="Split command..."
                className="min-w-0 flex-1 bg-transparent border-b border-[#232730] py-1 text-sm outline-none focus:border-[#F59E0B]"
              />
              <button type="button" onClick={() => void runSplitCommand()} className="text-xs text-[#F59E0B] underline underline-offset-4">Preview</button>
            </div>
            <p className="text-[11px] text-[#7C8492]">“Sayan & Arya paid 70%, Anirban & Babu paid 30%” · “Sayan didn’t eat the paneer tikka” · “Half pasta for me, full for Arya, 2 coffees for Sayan”</p>
            {splitWarning && <p className="text-xs text-[#F59E0B]">{splitWarning}</p>}
            {splitPreview && (
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    void onUpdate(receipt, {
                      payers: splitPreview.payers,
                      lineItems: splitPreview.lineItems,
                      participants: splitPreview.participants,
                      splitMode: splitPreview.splitMode,
                    }, 'Applied split command.');
                    setSplitPreview(null);
                  }}
                  className="text-xs text-[#0C0D10] bg-[#F59E0B] px-2 py-1"
                >
                  Apply split
                </button>
                <button type="button" onClick={() => setSplitPreview(null)} className="text-xs text-[#A3A9B5]">Undo preview</button>
              </div>
            )}
          </div>

          {/* Paid vs consumed breakdown */}
          <div className="space-y-2.5">
            <h3 className="text-xs font-medium text-[#7C8492]">Paid vs consumed</h3>
            <div className="divide-y divide-[#232730] border-y border-[#232730]">
              {(splitPreview?.breakdown || liveBalances.balances).map((row) => (
                <div key={row.person} className="py-2 grid grid-cols-4 gap-2 text-xs font-mono tabular-nums">
                  <span className="text-[#F5F2EB] font-sans">{row.person}</span>
                  <span className="text-[#A3A9B5]">{formatINR(row.paidPaise)}</span>
                  <span className="text-[#A3A9B5]">{formatINR(row.sharePaise)}</span>
                  <span className={row.netPaise >= 0 ? 'text-[#34D399]' : 'text-[#FB7185]'}>{formatINR(row.netPaise)}</span>
                </div>
              ))}
            </div>
            {(splitPreview?.transfers || liveBalances.transfers).map((transfer, index) => (
              <p key={`${transfer.from}-${transfer.to}-${index}`} className="text-xs font-mono tabular-nums text-[#A3A9B5]">
                {transfer.from} → {transfer.to} {formatINR(transfer.amountPaise)}
              </p>
            ))}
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
