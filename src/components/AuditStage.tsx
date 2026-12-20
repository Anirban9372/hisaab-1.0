import { LogOut, Minus, Plus, RotateCcw } from 'lucide-react';
import { formatINR } from '../shared/engine.ts';
import type { AuditEntry, Category, PolicyRule } from '../shared/types.ts';

interface AuditStageProps {
  userEmail: string;
  userName: string;
  receiptCount: number;
  policies: PolicyRule[];
  auditLogs: AuditEntry[];
  onAdjustPolicyCap: (category: Category, newCapPaise: number) => Promise<void>;
  onUndoAudit: (entry: AuditEntry) => Promise<void>;
  onSignOut: () => Promise<void>;
}

export function AuditStage({
  userEmail,
  userName,
  receiptCount,
  policies,
  auditLogs,
  onAdjustPolicyCap,
  onUndoAudit,
  onSignOut,
}: AuditStageProps) {
  return (
    <div className="space-y-10">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-[#232730] pb-5">
        <div className="space-y-1.5">
          <h1 className="text-3xl md:text-4xl font-bold tracking-tight text-[#F5F2EB]">
            Policy & history
          </h1>
          <p className="text-sm text-[#A3A9B5]">
            {receiptCount} receipts retained in your account · Every change is logged and reversible.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void onSignOut()}
          className="inline-flex items-center gap-2 text-xs font-medium text-[#A3A9B5] hover:text-[#F5F2EB] transition-colors self-start md:self-auto whitespace-nowrap"
        >
          <LogOut className="w-3.5 h-3.5" />
          Sign out ({userName || userEmail})
        </button>
      </div>

      {/* Why Hisaab vs. General Chat Assistants */}
      <section className="space-y-4 pb-6 border-b border-[#232730]">
        <h2 className="text-lg font-bold text-[#F5F2EB]">Why use Hisaab instead of a chat assistant</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-[#232730] text-xs text-[#7C8492]">
                <th className="py-2.5 pr-4 font-medium">Question</th>
                <th className="py-2.5 pr-4 font-medium">ChatGPT / Gemini chat</th>
                <th className="py-2.5 font-medium text-[#F59E0B]">Hisaab Vault</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1A1D24]">
              <tr>
                <td className="py-3 pr-4 text-[#A3A9B5]">Can you trust the math?</td>
                <td className="py-3 pr-4 text-[#7C8492]">Model estimates totals and rounding</td>
                <td className="py-3 text-[#F5F2EB]">Exact integer-paise checks against printed total</td>
              </tr>
              <tr>
                <td className="py-3 pr-4 text-[#A3A9B5]">Where do 100+ bills live?</td>
                <td className="py-3 pr-4 text-[#7C8492]">Lost across old chat threads</td>
                <td className="py-3 text-[#F5F2EB]">Permanent, clickable archive for open and cleared bills</td>
              </tr>
              <tr>
                <td className="py-3 pr-4 text-[#A3A9B5]">Who checks spending rules?</td>
                <td className="py-3 pr-4 text-[#7C8492]">You re-paste policy rules every time</td>
                <td className="py-3 text-[#F5F2EB]">Automatic cap checks with one-tap resolution</td>
              </tr>
              <tr>
                <td className="py-3 pr-4 text-[#A3A9B5]">What if an AI edit is wrong?</td>
                <td className="py-3 pr-4 text-[#7C8492]">No diff preview, no rollback</td>
                <td className="py-3 text-[#F5F2EB]">Before/after preview, confirmation gate, and Undo</td>
              </tr>
              <tr>
                <td className="py-3 pr-4 text-[#A3A9B5]">How do people settle up?</td>
                <td className="py-3 pr-4 text-[#7C8492]">Manual spreadsheet transfers</td>
                <td className="py-3 text-[#F5F2EB]">Minimum n − 1 exact transfers tied to source receipts</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* Policy Cap Steppers */}
      <section className="space-y-4">
        <div>
          <h2 className="text-lg font-bold text-[#F5F2EB]">Spending caps</h2>
          <p className="text-xs text-[#7C8492] mt-0.5">
            Step limits up or down by ₹200, or ask in Vault to change a cap.
          </p>
        </div>

        <div className="divide-y divide-[#1A1D24] border-y border-[#232730] grid grid-cols-1 md:grid-cols-2 md:divide-y-0 md:gap-x-12">
          {policies.map((p) => (
            <div
              key={p.category}
              className="py-3.5 md:border-b md:border-[#1A1D24] flex items-center justify-between gap-4"
            >
              <div>
                <p className="text-sm font-medium text-[#F5F2EB]">{p.category}</p>
                <p className="text-xs text-[#7C8492] mt-0.5">{p.description}</p>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <button
                  type="button"
                  aria-label={`Decrease ${p.category} cap`}
                  onClick={() => void onAdjustPolicyCap(p.category, Math.max(20000, p.capPaise - 20000))}
                  className="p-1.5 text-[#7C8492] hover:text-[#F5F2EB] transition-colors"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <span className="font-mono text-sm font-semibold tabular-nums text-[#F59E0B] w-16 text-center">
                  {formatINR(p.capPaise, false)}
                </span>
                <button
                  type="button"
                  aria-label={`Increase ${p.category} cap`}
                  onClick={() => void onAdjustPolicyCap(p.category, p.capPaise + 20000)}
                  className="p-1.5 text-[#7C8492] hover:text-[#F5F2EB] transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Activity Ledger */}
      <section className="space-y-4">
        <div className="flex items-baseline justify-between">
          <h2 className="text-lg font-bold text-[#F5F2EB]">Activity log</h2>
          <span className="text-xs text-[#7C8492]">{auditLogs.length} entries</span>
        </div>

        {auditLogs.length === 0 ? (
          <p className="text-sm text-[#7C8492] py-6 border-y border-[#232730]">No changes recorded yet.</p>
        ) : (
          <div className="divide-y divide-[#1A1D24] border-y border-[#232730]">
            {auditLogs.map((log) => {
              const canUndo = Boolean(log.undoPayload?.length && !log.undone);
              return (
                <div
                  key={log.id}
                  className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div>
                    <p className="text-sm text-[#F5F2EB]">{log.summary}</p>
                    <p className="text-xs text-[#7C8492] mt-0.5 capitalize">
                      {log.actionType.replace('_', ' ')} · {log.affectedCount} bill{log.affectedCount === 1 ? '' : 's'}
                      {log.undone ? ' · Reverted' : ''}
                    </p>
                  </div>
                  {canUndo && (
                    <button
                      type="button"
                      onClick={() => void onUndoAudit(log)}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-[#A3A9B5] hover:text-[#F59E0B] transition-colors shrink-0 self-start sm:self-auto whitespace-nowrap"
                    >
                      <RotateCcw className="w-3 h-3" />
                      Undo
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
