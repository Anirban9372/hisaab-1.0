import type {
  Category,
  LineItem,
  MathStatus,
  PolicyRule,
  PolicyStatus,
  RagAggregate,
  Receipt,
  SettlementTransfer,
} from './types.ts';
import { DEFAULT_POLICY_CAPS } from './types.ts';

/**
 * Converts a rupee number (e.g. 1452.5) to exact integer paise (145250).
 */
export function toPaise(rupees: number): number {
  if (!Number.isFinite(rupees)) return 0;
  return Math.round(rupees * 100);
}

/**
 * Formats exact integer paise into crisp Indian-grouped currency string (₹1,452.00).
 */
export function formatINR(paise: number, showDecimals = true): string {
  const safe = Number.isFinite(paise) ? Math.round(paise) : 0;
  const negative = safe < 0;
  const absRupees = Math.abs(safe) / 100;
  const formatted = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: showDecimals ? 2 : absRupees % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(absRupees);
  return `${negative ? '-' : ''}₹${formatted}`;
}

export function formatINRCompact(paise: number): string {
  const safe = Number.isFinite(paise) ? Math.round(paise) : 0;
  const rupees = Math.abs(safe) / 100;
  const sign = safe < 0 ? '-' : '';
  if (rupees >= 100000) return `${sign}₹${(rupees / 100000).toFixed(2)}L`;
  if (rupees >= 10000) return `${sign}₹${(rupees / 1000).toFixed(1)}k`;
  return formatINR(safe, false);
}

/**
 * Deterministic Arithmetic Gate:
 * Checks sum(lineItems) vs subtotal, and subtotal + tax + roundOff vs printedTotal.
 */
export function verifyReceiptMath(params: {
  lineItems: LineItem[];
  subtotalPaise: number;
  taxPaise: number;
  roundOffPaise: number;
  printedTotalPaise: number;
}): {
  computedTotalPaise: number;
  lineItemsSumPaise: number;
  deltaPaise: number;
  mathStatus: MathStatus;
} {
  const lineItemsSumPaise = params.lineItems.reduce(
    (sum, item) => sum + Math.round(item.amountPaise),
    0,
  );
  const baseSubtotal =
    params.subtotalPaise > 0 ? Math.round(params.subtotalPaise) : lineItemsSumPaise;
  const computedFromLines =
    lineItemsSumPaise > 0
      ? lineItemsSumPaise + Math.round(params.taxPaise) + Math.round(params.roundOffPaise)
      : baseSubtotal + Math.round(params.taxPaise) + Math.round(params.roundOffPaise);

  const deltaPaise = Math.round(params.printedTotalPaise) - computedFromLines;
  const mathStatus: MathStatus = Math.abs(deltaPaise) <= 1 ? 'verified' : 'mismatch';

  return {
    computedTotalPaise: computedFromLines,
    lineItemsSumPaise,
    deltaPaise,
    mathStatus,
  };
}

/**
 * Evaluates policy cap deterministically in integer paise.
 */
export function evaluatePolicy(
  category: Category,
  totalPaise: number,
  policies: Record<Category, PolicyRule> | PolicyRule[] | null,
  alreadyWaived = false,
): {
  capPaise: number;
  excessPaise: number;
  policyStatus: PolicyStatus;
} {
  let capPaise = DEFAULT_POLICY_CAPS[category].capPaise;
  if (Array.isArray(policies)) {
    const match = policies.find((p) => p.category === category);
    if (match) capPaise = match.capPaise;
  } else if (policies && policies[category]) {
    capPaise = policies[category].capPaise;
  }

  const excessPaise = Math.max(0, Math.round(totalPaise) - capPaise);
  if (excessPaise === 0) {
    return { capPaise, excessPaise: 0, policyStatus: 'ok' };
  }
  return {
    capPaise,
    excessPaise,
    policyStatus: alreadyWaived ? 'waived' : 'over_cap',
  };
}

/**
 * Deterministic equal split in exact integer paise.
 * Remainder paise are distributed 1 paisa at a time to the first participants.
 * Example: 10000 / 3 -> [3334, 3333, 3333]. Sum ALWAYS equals totalPaise.
 */
export function computeEqualSplit(
  totalPaise: number,
  participants: string[],
): { person: string; amountPaise: number }[] {
  const unique = Array.from(new Set(participants.map((p) => p.trim()).filter(Boolean)));
  if (unique.length === 0) return [{ person: 'You', amountPaise: Math.round(totalPaise) }];
  const safeTotal = Math.round(totalPaise);
  const base = Math.floor(safeTotal / unique.length);
  const remainder = safeTotal - base * unique.length;
  return unique.map((person, index) => ({
    person,
    amountPaise: base + (index < remainder ? 1 : 0),
  }));
}

/**
 * Minimum-transfer settlement engine (at most n - 1 transfers) in exact integer paise.
 */
export function computeMinTransfers(receipts: Receipt[]): {
  transfers: SettlementTransfer[];
  balances: { person: string; netPaise: number; paidPaise: number; sharePaise: number }[];
} {
  const paidMap = new Map<string, number>();
  const shareMap = new Map<string, number>();

  for (const r of receipts) {
    const payer = r.paidBy || 'You';
    paidMap.set(payer, (paidMap.get(payer) ?? 0) + r.printedTotalPaise);

    const split = computeEqualSplit(r.printedTotalPaise, r.participants);
    for (const s of split) {
      shareMap.set(s.person, (shareMap.get(s.person) ?? 0) + s.amountPaise);
    }
  }

  const people = Array.from(new Set([...paidMap.keys(), ...shareMap.keys()]));
  const balances = people
    .map((person) => {
      const paidPaise = paidMap.get(person) ?? 0;
      const sharePaise = shareMap.get(person) ?? 0;
      return {
        person,
        paidPaise,
        sharePaise,
        netPaise: paidPaise - sharePaise,
      };
    })
    .sort((a, b) => b.netPaise - a.netPaise);

  const creditors = balances
    .filter((b) => b.netPaise > 0)
    .map((b) => ({ person: b.person, amount: b.netPaise }));
  const debtors = balances
    .filter((b) => b.netPaise < 0)
    .map((b) => ({ person: b.person, amount: -b.netPaise }));

  const transfers: SettlementTransfer[] = [];
  let ci = 0;
  let di = 0;

  while (ci < creditors.length && di < debtors.length) {
    const cred = creditors[ci];
    const debt = debtors[di];
    const amountPaise = Math.min(cred.amount, debt.amount);

    if (amountPaise > 0) {
      transfers.push({
        from: debt.person,
        to: cred.person,
        amountPaise,
      });
    }

    cred.amount -= amountPaise;
    debt.amount -= amountPaise;
    if (cred.amount === 0) ci++;
    if (debt.amount === 0) di++;
  }

  return { transfers, balances };
}

/**
 * Exact deterministic rollups across any slice of receipts.
 */
export function computeReceiptAggregate(receipts: Receipt[]): RagAggregate {
  let totalPaise = 0;
  let taxPaise = 0;
  let overCapCount = 0;
  let mismatchCount = 0;
  let unsettledPaise = 0;

  const catMap = new Map<Category, { count: number; totalPaise: number }>();
  const personShare = new Map<string, number>();
  const personPaid = new Map<string, number>();

  for (const r of receipts) {
    totalPaise += r.printedTotalPaise;
    taxPaise += r.taxPaise;
    if (r.policyStatus === 'over_cap') overCapCount++;
    if (r.mathStatus === 'mismatch') mismatchCount++;
    if (r.claimStatus !== 'settled') unsettledPaise += r.printedTotalPaise;

    const prevCat = catMap.get(r.category) ?? { count: 0, totalPaise: 0 };
    catMap.set(r.category, {
      count: prevCat.count + 1,
      totalPaise: prevCat.totalPaise + r.printedTotalPaise,
    });

    personPaid.set(r.paidBy, (personPaid.get(r.paidBy) ?? 0) + r.printedTotalPaise);
    for (const s of computeEqualSplit(r.printedTotalPaise, r.participants)) {
      personShare.set(s.person, (personShare.get(s.person) ?? 0) + s.amountPaise);
    }
  }

  const byCategory = Array.from(catMap.entries())
    .map(([category, v]) => ({ category, ...v }))
    .sort((a, b) => b.totalPaise - a.totalPaise);

  const allPeople = Array.from(new Set([...personShare.keys(), ...personPaid.keys()]));
  const byPerson = allPeople
    .map((person) => ({
      person,
      sharePaise: personShare.get(person) ?? 0,
      paidPaise: personPaid.get(person) ?? 0,
    }))
    .sort((a, b) => b.sharePaise - a.sharePaise);

  return {
    count: receipts.length,
    totalPaise,
    taxPaise,
    overCapCount,
    mismatchCount,
    unsettledPaise,
    byCategory,
    byPerson,
  };
}

/**
 * Generates compact canonical text for semantic embedding and lexical RAG indexing.
 */
export function receiptToRagText(r: Pick<
  Receipt,
  | 'receiptCode'
  | 'merchant'
  | 'city'
  | 'category'
  | 'dateIso'
  | 'printedTotalPaise'
  | 'taxPaise'
  | 'mathStatus'
  | 'policyStatus'
  | 'claimStatus'
  | 'paidBy'
  | 'participants'
  | 'lineItems'
  | 'notes'
  | 'reason'
  | 'paymentMode'
>): string {
  const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];
  const monthIdx = Number(r.dateIso.split('-')[1]) - 1;
  const monthLabel = monthNames[monthIdx] || '';
  const itemsText = r.lineItems.map((i) => `${i.description} x${i.quantity} ${formatINR(i.amountPaise, false)}`).join(', ');
  return [
    `Receipt ${r.receiptCode} at ${r.merchant}, ${r.city}`,
    `Date: ${r.dateIso} (${monthLabel})`,
    `Category: ${r.category}`,
    `Total: ${formatINR(r.printedTotalPaise)} Tax: ${formatINR(r.taxPaise)}`,
    `Paid by: ${r.paidBy} | Split with: ${r.participants.join(', ')}`,
    `Payment: ${r.paymentMode}`,
    `Status: claim=${r.claimStatus}, math=${r.mathStatus}, policy=${r.policyStatus}`,
    `Items: ${itemsText}`,
    r.notes ? `Notes: ${r.notes}` : '',
    r.reason ? `Reason: ${r.reason}` : '',
  ]
    .filter(Boolean)
    .join(' | ');
}

export function formatShortDate(dateIso: string): string {
  if (!dateIso || !dateIso.includes('-')) return dateIso;
  const [y, m, d] = dateIso.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  return dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

export function formatFullDate(dateIso: string): string {
  if (!dateIso || !dateIso.includes('-')) return dateIso;
  const [y, m, d] = dateIso.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  return dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function clampText(value: string, maxLen: number): string {
  const s = typeof value === 'string' ? value.trim() : '';
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}
