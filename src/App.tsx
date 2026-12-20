/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { Check, Loader2, RotateCcw, X } from 'lucide-react';
import { AuditStage } from './components/AuditStage.tsx';
import { CaptureStage } from './components/CaptureStage.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { ReceiptDrawer } from './components/ReceiptDrawer.tsx';
import { SettleStage } from './components/SettleStage.tsx';
import { VaultStage } from './components/VaultStage.tsx';
import { auth, signInWithGoogle, signOutUser } from './lib/firebase.ts';
import {
  applyReceiptUpdates,
  commitSettlementBatch,
  loadVault,
  markAuditUndone,
  removeReceipt,
  saveNewReceipt,
  savePolicyCapAndReevaluate,
  seedSampleVault,
} from './lib/firestoreStore.ts';
import { formatINR } from './shared/engine.ts';
import {
  SAMPLE_PHOTO_DEFS,
  type AuditEntry,
  type Category,
  type PolicyRule,
  type Receipt,
  type ReceiptEditDiff,
  type ReceiptUndoPatch,
  type SettlementBatch,
  type SettlementTransfer,
} from './shared/types.ts';

type ActiveTab = 'capture' | 'vault' | 'settle' | 'audit';

interface ToastState {
  message: string;
  tone: 'info' | 'success' | 'error';
  undoLogId?: string;
  undoPayload?: ReceiptUndoPatch[];
}

function HisaabApp() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const [tab, setTab] = useState<ActiveTab>('vault');
  const [loadingVault, setLoadingVault] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [seeded, setSeeded] = useState(false);

  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [policies, setPolicies] = useState<PolicyRule[]>([]);
  const [settlements, setSettlements] = useState<SettlementBatch[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditEntry[]>([]);
  const [activeReceiptId, setActiveReceiptId] = useState<string | null>(null);
  const [indexingStatus, setIndexingStatus] = useState<'idle' | 'indexing' | 'ready'>('idle');
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimer = useRef<number | null>(null);

  const notify = useCallback(
    (
      message: string,
      tone: 'info' | 'success' | 'error' = 'info',
      undoOpts?: { logId: string; payload: ReceiptUndoPatch[] },
    ) => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
      setToast({
        message,
        tone,
        undoLogId: undoOpts?.logId,
        undoPayload: undoOpts?.payload,
      });
      toastTimer.current = window.setTimeout(() => setToast(null), undoOpts ? 8000 : 4500);
    },
    [],
  );

  const refreshVault = useCallback(
    async (uid: string) => {
      setLoadingVault(true);
      try {
        const payload = await loadVault(uid);
        setSeeded(payload.seeded);
        setReceipts(payload.receipts);
        setPolicies(payload.policies);
        setSettlements(payload.settlements);
        setAuditLogs(payload.auditLogs);
        if (payload.receipts.length === 0) setTab('capture');
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Failed to load vault.', 'error');
      } finally {
        setLoadingVault(false);
      }
    },
    [notify],
  );

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (nextUser) {
        void refreshVault(nextUser.uid);
      } else {
        setReceipts([]);
        setPolicies([]);
        setSettlements([]);
        setAuditLogs([]);
        setSeeded(false);
        setActiveReceiptId(null);
        setIndexingStatus('idle');
      }
    });
    return unsub;
  }, [refreshVault]);

  useEffect(() => {
    if (!user || receipts.length === 0 || indexingStatus !== 'idle') return;
    let cancelled = false;
    setIndexingStatus('indexing');
    void (async () => {
      try {
        await fetch('/api/rag/index', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ownerScope: user.uid,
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
          }),
        });
      } catch {
        // Non-blocking warmup
      } finally {
        if (!cancelled) setIndexingStatus('ready');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, receipts, indexingStatus]);

  const activeReceipt = useMemo(
    () => (activeReceiptId ? receipts.find((r) => r.id === activeReceiptId) ?? null : null),
    [receipts, activeReceiptId],
  );

  const activeReceiptBatch = useMemo(() => {
    if (!activeReceipt) return undefined;
    return settlements.find((b) => b.receiptIds.includes(activeReceipt.id));
  }, [settlements, activeReceipt]);

  const nextReceiptCode = useMemo(() => {
    let maxNum = 100;
    for (const r of receipts) {
      const m = r.receiptCode.match(/\d+/);
      if (m) maxNum = Math.max(maxNum, Number(m[0]));
    }
    return `R${String(maxNum + 1).padStart(3, '0')}`;
  }, [receipts]);

  const handleSignIn = async () => {
    setSigningIn(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Sign-in cancelled.', 'error');
    } finally {
      setSigningIn(false);
    }
  };

  const handleSeed100 = async () => {
    if (!user || seeding) return;
    setSeeding(true);
    try {
      await seedSampleVault(user.uid);
      setIndexingStatus('idle');
      await refreshVault(user.uid);
      setTab('vault');
      notify('Loaded 100 sample bills into your account.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not load sample bills.', 'error');
    } finally {
      setSeeding(false);
    }
  };

  const handleSaveReceipt = async (
    draft: Omit<Receipt, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>,
    summary: string,
  ) => {
    if (!user) return;
    const saved = await saveNewReceipt(user.uid, draft, summary);
    setReceipts((prev) => [saved, ...prev]);
    setIndexingStatus('idle');
    await refreshVault(user.uid);
    notify(`Saved ${saved.receiptCode} (${saved.merchant} · ${formatINR(saved.printedTotalPaise)})`, 'success');
  };

  const handleApplyBatchEdit = async (diffs: ReceiptEditDiff[], summary: string) => {
    if (!user || diffs.length === 0) return;
    const updates = diffs.map((d) => ({ id: d.receiptId, patch: d.patch, previous: d.previous }));
    const logId = await applyReceiptUpdates({
      uid: user.uid,
      updates,
      actionType: 'rag_edit',
      summary,
      recordUndo: true,
    });
    const undoPayload: ReceiptUndoPatch[] = diffs.map((d) => ({ id: d.receiptId, previous: d.previous }));
    await refreshVault(user.uid);
    setIndexingStatus('idle');
    notify(`Updated ${diffs.length} bill${diffs.length === 1 ? '' : 's'}.`, 'success', {
      logId,
      payload: undoPayload,
    });
  };

  const handleUndo = async (logId: string, payload: ReceiptUndoPatch[]) => {
    if (!user || payload.length === 0) return;
    await applyReceiptUpdates({
      uid: user.uid,
      updates: payload.map((item) => ({ id: item.id, patch: item.previous })),
      actionType: 'rag_edit',
      summary: `Reverted edit on ${payload.length} bill${payload.length === 1 ? '' : 's'}.`,
      recordUndo: false,
    });
    await markAuditUndone(user.uid, logId);
    await refreshVault(user.uid);
    setIndexingStatus('idle');
    notify('Changes reverted.', 'info');
  };

  const handleUpdateSingleReceipt = async (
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
  ) => {
    if (!user) return;
    const previous: ReceiptUndoPatch['previous'] = {
      category: receipt.category,
      claimStatus: receipt.claimStatus,
      policyStatus: receipt.policyStatus,
      reason: receipt.reason,
      printedTotalPaise: receipt.printedTotalPaise,
      computedTotalPaise: receipt.computedTotalPaise,
      mathStatus: receipt.mathStatus,
      payers: receipt.payers,
      splitMode: receipt.splitMode,
      lineItems: receipt.lineItems,
      participants: receipt.participants,
    };
    const logId = await applyReceiptUpdates({
      uid: user.uid,
      updates: [{ id: receipt.id, patch, previous }],
      actionType: patch.mathStatus === 'verified' ? 'verify_fix' : 'rag_edit',
      summary,
      recordUndo: true,
    });
    await refreshVault(user.uid);
    notify(summary, 'success', { logId, payload: [{ id: receipt.id, previous }] });
  };

  const handleDeleteReceipt = async (receipt: Receipt) => {
    if (!user) return;
    await removeReceipt(user.uid, receipt.id);
    setReceipts((prev) => prev.filter((r) => r.id !== receipt.id));
    notify(`Removed ${receipt.receiptCode} (${receipt.merchant}).`, 'info');
  };

  const handleUpdatePolicyCap = async (category: Category, newCapPaise: number) => {
    if (!user) return;
    const count = await savePolicyCapAndReevaluate({
      uid: user.uid,
      category,
      newCapPaise,
      receipts,
    });
    await refreshVault(user.uid);
    notify(`${category} cap set to ${formatINR(newCapPaise, false)} · ${count} updated.`, 'success');
  };

  const handleCommitSettlement = async (
    title: string,
    receiptIds: string[],
    totalPaise: number,
    transfers: SettlementTransfer[],
  ) => {
    if (!user || receiptIds.length === 0) return;
    await commitSettlementBatch({ uid: user.uid, title, receiptIds, totalPaise, transfers });
    await refreshVault(user.uid);
    notify(`Cleared ${receiptIds.length} bills (${formatINR(totalPaise)}). Still saved in your account.`, 'success');
  };

  return (
    <div className="min-h-screen bg-[#0C0D10] text-[#F5F2EB] flex flex-col">
      {/* Strict 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 bg-[#0C0D10]/95 backdrop-blur-md border-b border-[#232730]">
        <div className="max-w-6xl mx-auto px-5 h-16 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => setTab(receipts.length > 0 ? 'vault' : 'capture')}
            className="font-display text-xl font-bold tracking-tight text-[#F5F2EB] whitespace-nowrap shrink-0"
          >
            Hisaab
          </button>

          {user ? (
            <nav className="hidden sm:flex items-center gap-8 text-sm font-medium">
              {(
                [
                  { id: 'capture', label: 'Capture' },
                  { id: 'vault', label: 'Vault' },
                  { id: 'settle', label: 'Settle' },
                  { id: 'audit', label: 'Audit' },
                ] as const
              ).map((item) => {
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTab(item.id)}
                    className={`py-1 whitespace-nowrap shrink-0 border-b-2 transition-colors ${
                      active
                        ? 'text-[#F5F2EB] border-[#F59E0B]'
                        : 'text-[#7C8492] border-transparent hover:text-[#D1D5DB]'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </nav>
          ) : (
            <nav className="hidden sm:flex items-center gap-8 text-sm text-[#A3A9B5]">
              <a href="#overview" className="hover:text-[#F5F2EB] transition-colors whitespace-nowrap shrink-0">Overview</a>
              <a href="#why" className="hover:text-[#F5F2EB] transition-colors whitespace-nowrap shrink-0">Why Hisaab</a>
            </nav>
          )}

          <div className="flex items-center shrink-0">
            {user ? (
              <button
                type="button"
                onClick={() => setTab('capture')}
                className="px-4 py-2 rounded-md bg-[#F59E0B] text-[#0C0D10] text-xs font-semibold hover:bg-[#D97706] transition-colors whitespace-nowrap shrink-0"
              >
                Add receipt
              </button>
            ) : (
              <button
                type="button"
                disabled={!authReady || signingIn}
                onClick={() => void handleSignIn()}
                className="px-4 py-2 rounded-md bg-[#F59E0B] text-[#0C0D10] text-xs font-semibold hover:bg-[#D97706] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
              >
                {signingIn ? 'Signing in...' : 'Sign in'}
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Mobile Nav */}
      {user && (
        <div className="sm:hidden border-b border-[#232730] bg-[#0C0D10] px-4 py-2 flex items-center justify-around text-xs font-medium">
          {(['capture', 'vault', 'settle', 'audit'] as const).map((id) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`capitalize px-3 py-1 border-b-2 whitespace-nowrap ${
                tab === id ? 'text-[#F5F2EB] border-[#F59E0B]' : 'text-[#7C8492] border-transparent'
              }`}
            >
              {id}
            </button>
          ))}
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-5 py-8 md:py-12">
        {!authReady ? (
          <div className="min-h-[60vh] flex items-center justify-center">
            <Loader2 className="w-6 h-6 text-[#F59E0B] animate-spin" />
          </div>
        ) : !user ? (
          <div className="space-y-16">
            <section id="overview" className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-center py-6 md:py-10">
              <div className="lg:col-span-6 space-y-7">
                <h1 className="text-4xl sm:text-5xl lg:text-6xl font-bold tracking-tight leading-[1.05] text-[#F5F2EB]">
                  Show it. Say it.{' '}
                  <span className="text-[#F59E0B]">Settled.</span>
                </h1>
                <p className="text-base text-[#A3A9B5] leading-relaxed max-w-lg">
                  Keep every shared bill in one account—whether unsettled or cleared. Capture receipts with a photo, search them in plain English, and settle balances in the fewest transfers.
                </p>

                <div className="flex flex-wrap items-center gap-5 pt-1">
                  <button
                    type="button"
                    disabled={signingIn}
                    onClick={() => void handleSignIn()}
                    className="px-6 py-3 rounded-md bg-[#F59E0B] text-[#0C0D10] font-semibold text-sm hover:bg-[#D97706] disabled:opacity-50 transition-colors whitespace-nowrap"
                  >
                    {signingIn ? 'Opening Google...' : 'Continue with Google'}
                  </button>
                  <a
                    href="#why"
                    className="text-xs text-[#A3A9B5] hover:text-[#F5F2EB] underline underline-offset-4 decoration-[#2E333E]"
                  >
                    Why not just use a chat box?
                  </a>
                </div>

                <div className="grid grid-cols-3 gap-6 pt-7 border-t border-[#232730] max-w-md">
                  <div>
                    <p className="font-mono text-lg font-semibold text-[#F5F2EB] tabular-nums">1 photo</p>
                    <p className="text-xs text-[#7C8492] mt-1">Line-item capture</p>
                  </div>
                  <div>
                    <p className="font-mono text-lg font-semibold text-[#F5F2EB] tabular-nums">100 bills</p>
                    <p className="text-xs text-[#7C8492] mt-1">Searchable vault</p>
                  </div>
                  <div>
                    <p className="font-mono text-lg font-semibold text-[#F5F2EB] tabular-nums">n − 1</p>
                    <p className="text-xs text-[#7C8492] mt-1">Exact transfers</p>
                  </div>
                </div>
              </div>

              {/* Clean Photographic Specimen Wall */}
              <div className="lg:col-span-6 grid grid-cols-2 gap-4">
                {SAMPLE_PHOTO_DEFS.map((sample) => (
                  <figure key={sample.key} className="space-y-2">
                    <div className="rounded-md overflow-hidden bg-[#13151A] aspect-[3/4]">
                      <img
                        src={sample.imageUrl}
                        alt={sample.label}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <figcaption className="flex items-baseline justify-between gap-2 text-xs">
                      <span className="text-[#F5F2EB] truncate font-medium">{sample.label}</span>
                      <span className="text-[#7C8492] shrink-0 font-mono tabular-nums">
                        {sample.subtitle.split(' · ')[1]}
                      </span>
                    </figcaption>
                  </figure>
                ))}
              </div>
            </section>

            {/* Why Hisaab over a generic chat assistant */}
            <section id="why" className="border-t border-[#232730] pt-12 pb-6 space-y-6">
              <div className="max-w-xl">
                <h2 className="text-2xl md:text-3xl font-bold tracking-tight text-[#F5F2EB]">
                  Built for real money, not chat threads.
                </h2>
                <p className="text-sm text-[#A3A9B5] mt-2">
                  General chatbots forget past bills, estimate sums, and leave no audit trail. Hisaab uses AI to read intent and code to enforce accuracy.
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-8 pt-2 border-t border-[#1A1D24]">
                <div className="pt-4 space-y-1.5">
                  <p className="text-sm font-semibold text-[#F5F2EB]">Verified arithmetic</p>
                  <p className="text-xs text-[#A3A9B5] leading-relaxed">
                    Every line item and tax check runs in integer paise against the printed grand total. Mismatches stop and ask you instead of silently passing.
                  </p>
                </div>
                <div className="pt-4 space-y-1.5">
                  <p className="text-sm font-semibold text-[#F5F2EB]">Permanent bill records</p>
                  <p className="text-xs text-[#A3A9B5] leading-relaxed">
                    Both open and cleared receipts stay tied to your account, clickable anytime with highlighted source evidence and full split details.
                  </p>
                </div>
                <div className="pt-4 space-y-1.5">
                  <p className="text-sm font-semibold text-[#F5F2EB]">Safe bulk edits with Undo</p>
                  <p className="text-xs text-[#A3A9B5] leading-relaxed">
                    Ask in plain English to reclassify or settle dozens of bills. You always approve a before-and-after diff and can revert in one tap.
                  </p>
                </div>
              </div>
            </section>
          </div>
        ) : loadingVault ? (
          <div className="min-h-[55vh] flex flex-col items-center justify-center gap-3">
            <Loader2 className="w-6 h-6 text-[#F59E0B] animate-spin" />
            <p className="text-sm text-[#A3A9B5]">Loading your receipts...</p>
          </div>
        ) : (
          <div className="space-y-8">
            {!seeded && receipts.length === 0 && (
              <div className="border-y border-[#F59E0B]/40 py-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                  <h2 className="text-base font-bold text-[#F5F2EB]">
                    Load 100 sample bills to start exploring
                  </h2>
                  <p className="text-xs text-[#A3A9B5] mt-1 max-w-xl">
                    Populates your account once with realistic unsettled and cleared bills so you can test search, edits, and settlements immediately.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={seeding}
                  onClick={() => void handleSeed100()}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-md bg-[#F59E0B] text-[#0C0D10] text-xs font-semibold hover:bg-[#D97706] disabled:opacity-50 transition-colors shrink-0 whitespace-nowrap"
                >
                  {seeding ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                  {seeding ? 'Loading bills...' : 'Load 100 sample bills'}
                </button>
              </div>
            )}

            {tab === 'capture' && (
              <CaptureStage
                policies={policies}
                nextReceiptCode={nextReceiptCode}
                onSaveReceipt={handleSaveReceipt}
                onNotify={notify}
              />
            )}

            {tab === 'vault' && (
              <VaultStage
                ownerScope={user.uid}
                receipts={receipts}
                policies={policies}
                indexingStatus={indexingStatus}
                onOpenReceipt={(r) => setActiveReceiptId(r.id)}
                onApplyBatchEdit={handleApplyBatchEdit}
                onUpdatePolicyCap={handleUpdatePolicyCap}
                onCommitSettlement={handleCommitSettlement}
                onNotify={notify}
              />
            )}

            {tab === 'settle' && (
              <SettleStage
                receipts={receipts}
                settlements={settlements}
                onOpenReceipt={(r) => setActiveReceiptId(r.id)}
                onCommitSettlement={handleCommitSettlement}
              />
            )}

            {tab === 'audit' && (
              <AuditStage
                userEmail={user.email || ''}
                userName={user.displayName || ''}
                receiptCount={receipts.length}
                policies={policies}
                auditLogs={auditLogs}
                onAdjustPolicyCap={handleUpdatePolicyCap}
                onUndoAudit={(entry) => handleUndo(entry.id, entry.undoPayload || [])}
                onSignOut={async () => {
                  await signOutUser();
                }}
              />
            )}
          </div>
        )}
      </main>

      {/* Shared Clickable Receipt Inspector Drawer (accessible from every tab) */}
      {activeReceipt && (
        <ReceiptDrawer
          receipt={activeReceipt}
          policies={policies}
          settlementBatch={activeReceiptBatch}
          onClose={() => setActiveReceiptId(null)}
          onUpdate={handleUpdateSingleReceipt}
          onDelete={handleDeleteReceipt}
        />
      )}

      {/* Quiet Toast Notification */}
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 max-w-sm bg-[#13151A] border border-[#232730] rounded-lg px-4 py-3 flex items-center gap-3">
          <span
            className={`text-xs font-medium flex-1 ${
              toast.tone === 'error'
                ? 'text-[#FECDD3]'
                : toast.tone === 'success'
                ? 'text-[#6EE7B7]'
                : 'text-[#F5F2EB]'
            }`}
          >
            {toast.message}
          </span>
          {toast.undoLogId && toast.undoPayload && (
            <button
              type="button"
              onClick={() => {
                const { undoLogId, undoPayload } = toast;
                setToast(null);
                if (undoLogId && undoPayload) void handleUndo(undoLogId, undoPayload);
              }}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#F59E0B] hover:text-[#FBBF24] whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3 h-3" />
              Undo
            </button>
          )}
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-[#7C8492] hover:text-[#F5F2EB] shrink-0"
            aria-label="Dismiss"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <HisaabApp />
    </ErrorBoundary>
  );
}
