import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { generate100SampleReceipts } from '../data/sampleReceipts.ts';
import { clampText, evaluatePolicy } from '../shared/engine.ts';
import {
  CATEGORIES,
  DEFAULT_POLICY_CAPS,
  FIELD_LIMITS,
  type AuditEntry,
  type Category,
  type PolicyRule,
  type Receipt,
  type ReceiptUndoPatch,
  type SettlementBatch,
  type SettlementTransfer,
} from '../shared/types.ts';
import { db, handleFirestoreError, OperationType } from './firebase.ts';

export interface VaultPayload {
  seeded: boolean;
  receipts: Receipt[];
  policies: PolicyRule[];
  settlements: SettlementBatch[];
  auditLogs: AuditEntry[];
}

function defaultPolicies(uid: string): PolicyRule[] {
  return CATEGORIES.map((category) => ({
    id: category,
    ownerId: uid,
    category,
    capPaise: DEFAULT_POLICY_CAPS[category].capPaise,
    description: DEFAULT_POLICY_CAPS[category].description,
  }));
}

function sanitizeReceiptForWrite(
  uid: string,
  r: Omit<Receipt, 'createdAt' | 'updatedAt'>,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    ownerId: uid,
    receiptCode: clampText(r.receiptCode, FIELD_LIMITS.receiptCodeMax) || 'R000',
    merchant: clampText(r.merchant, FIELD_LIMITS.merchantMax) || 'Unknown Merchant',
    city: clampText(r.city, FIELD_LIMITS.cityMax),
    category: r.category,
    dateIso: /^\d{4}-\d{2}-\d{2}$/.test(r.dateIso) ? r.dateIso : '2026-12-20',
    currency: 'INR',
    subtotalPaise: Math.max(0, Math.round(r.subtotalPaise)),
    taxPaise: Math.max(0, Math.round(r.taxPaise)),
    roundOffPaise: Math.max(-10000, Math.min(10000, Math.round(r.roundOffPaise))),
    printedTotalPaise: Math.max(0, Math.round(r.printedTotalPaise)),
    computedTotalPaise: Math.max(0, Math.round(r.computedTotalPaise)),
    mathStatus: r.mathStatus,
    policyStatus: r.policyStatus,
    claimStatus: r.claimStatus,
    paidBy: clampText(r.paidBy || 'You', FIELD_LIMITS.personMax) || 'You',
    participants: Array.from(
      new Set(r.participants.map((p) => clampText(p, FIELD_LIMITS.personMax)).filter(Boolean)),
    ).slice(0, FIELD_LIMITS.participantsMax),
    lineItems: r.lineItems.slice(0, FIELD_LIMITS.lineItemsMax).map((li) => ({
      id: clampText(li.id, 40) || 'i',
      description: clampText(li.description, FIELD_LIMITS.itemDescMax) || 'Item',
      quantity: Math.max(1, Math.round(li.quantity || 1)),
      amountPaise: Math.round(li.amountPaise || 0),
      ...(li.box ? { box: li.box } : {}),
      ...(li.shares ? { shares: li.shares.map((share) => ({ person: clampText(share.person, FIELD_LIMITS.personMax), weight: Number(share.weight) || 0, ...(share.sizeLabel ? { sizeLabel: clampText(share.sizeLabel, 40) } : {}) })) } : {}),
      ...(li.sizeLabel ? { sizeLabel: clampText(li.sizeLabel, 40) } : {}),
    })),
    notes: clampText(r.notes || '', FIELD_LIMITS.notesMax),
    reason: clampText(r.reason || '', FIELD_LIMITS.reasonMax),
    source: r.source,
    paymentMode: clampText(r.paymentMode || 'UPI', FIELD_LIMITS.paymentModeMax),
  };
  if (r.sampleImageKey) payload.sampleImageKey = clampText(r.sampleImageKey, 40);
  if (r.merchantBox) payload.merchantBox = r.merchantBox;
  if (r.taxBox) payload.taxBox = r.taxBox;
  if (r.totalBox) payload.totalBox = r.totalBox;
  if (r.payers) {
    payload.payers = r.payers.map((payer) => ({
      person: clampText(payer.person, FIELD_LIMITS.personMax),
      amountPaise: Math.round(payer.amountPaise),
      ...(payer.percent !== undefined ? { percent: payer.percent } : {}),
    }));
  }
  if (r.splitMode) payload.splitMode = r.splitMode;
  return payload;
}

export async function loadVault(uid: string): Promise<VaultPayload> {
  const metaPath = `users/${uid}/meta/vaultState`;
  let seeded = false;
  try {
    const metaSnap = await getDoc(doc(db, 'users', uid, 'meta', 'vaultState'));
    if (metaSnap.exists()) seeded = Boolean(metaSnap.data()?.seeded);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, metaPath);
  }

  const receiptsPath = `users/${uid}/receipts`;
  let receipts: Receipt[] = [];
  try {
    const q = query(
      collection(db, 'users', uid, 'receipts'),
      where('ownerId', '==', uid),
      limit(250),
    );
    const snap = await getDocs(q);
    receipts = snap.docs
      .map((d) => ({ ...(d.data() as Receipt), id: d.id }))
      .sort((a, b) => b.dateIso.localeCompare(a.dateIso) || a.receiptCode.localeCompare(b.receiptCode));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, receiptsPath);
  }

  const policiesPath = `users/${uid}/policies`;
  let policies = defaultPolicies(uid);
  try {
    const q = query(
      collection(db, 'users', uid, 'policies'),
      where('ownerId', '==', uid),
      limit(20),
    );
    const snap = await getDocs(q);
    if (!snap.empty) {
      const storedMap = new Map<Category, PolicyRule>();
      for (const d of snap.docs) {
        const data = d.data() as PolicyRule;
        storedMap.set(data.category, { ...data, id: data.category });
      }
      policies = CATEGORIES.map((cat) => storedMap.get(cat) ?? defaultPolicies(uid).find((p) => p.category === cat)!);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, policiesPath);
  }

  const settlementsPath = `users/${uid}/settlements`;
  let settlements: SettlementBatch[] = [];
  try {
    const q = query(
      collection(db, 'users', uid, 'settlements'),
      where('ownerId', '==', uid),
      limit(50),
    );
    const snap = await getDocs(q);
    const toMillis = (ts: unknown): number => {
      if (ts && typeof ts === 'object' && 'toMillis' in ts && typeof (ts as { toMillis: () => number }).toMillis === 'function') {
        return (ts as { toMillis: () => number }).toMillis();
      }
      return 0;
    };
    settlements = snap.docs
      .map((d) => ({ ...(d.data() as SettlementBatch), id: d.id }))
      .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, settlementsPath);
  }

  const auditPath = `users/${uid}/auditLogs`;
  let auditLogs: AuditEntry[] = [];
  try {
    const q = query(
      collection(db, 'users', uid, 'auditLogs'),
      where('ownerId', '==', uid),
      limit(60),
    );
    const snap = await getDocs(q);
    const toMillis = (ts: unknown): number => {
      if (ts && typeof ts === 'object' && 'toMillis' in ts && typeof (ts as { toMillis: () => number }).toMillis === 'function') {
        return (ts as { toMillis: () => number }).toMillis();
      }
      return 0;
    };
    auditLogs = snap.docs
      .map((d) => ({ ...(d.data() as AuditEntry), id: d.id }))
      .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, auditPath);
  }

  return { seeded, receipts, policies, settlements, auditLogs };
}

/**
 * One-time explicit user action to populate 100 searchable receipts + default policy caps.
 * Guarded by users/{uid}/meta/vaultState sentinel so it never runs automatically on mount.
 */
export async function seedSampleVault(uid: string): Promise<void> {
  const sampleReceipts = generate100SampleReceipts(uid);
  const policies = defaultPolicies(uid);

  // Batch write in chunks of 45 (safely below Firestore's 500-write batch limit)
  try {
    const firstBatch = writeBatch(db);
    for (const p of policies) {
      firstBatch.set(doc(db, 'users', uid, 'policies', p.category), {
        ownerId: uid,
        category: p.category,
        capPaise: p.capPaise,
        description: clampText(p.description, 200),
        updatedAt: serverTimestamp(),
      });
    }
    firstBatch.set(doc(db, 'users', uid, 'meta', 'vaultState'), {
      ownerId: uid,
      seeded: true,
      receiptCount: sampleReceipts.length,
      defaultCurrency: 'INR',
      updatedAt: serverTimestamp(),
    });
    const logId = `seed-${Date.now()}`;
    firstBatch.set(doc(db, 'users', uid, 'auditLogs', logId), {
      ownerId: uid,
      actionType: 'seed',
      summary: 'Loaded 100 searchable Indian receipts and 6 policy caps into cloud vault.',
      affectedCount: sampleReceipts.length,
      undone: false,
      createdAt: serverTimestamp(),
    });
    await firstBatch.commit();

    const CHUNK = 45;
    for (let i = 0; i < sampleReceipts.length; i += CHUNK) {
      const batch = writeBatch(db);
      for (const r of sampleReceipts.slice(i, i + CHUNK)) {
        batch.set(doc(db, 'users', uid, 'receipts', r.id), {
          ...sanitizeReceiptForWrite(uid, r),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}/receipts`);
  }
}

export async function saveNewReceipt(
  uid: string,
  receipt: Omit<Receipt, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>,
  auditSummary: string,
): Promise<Receipt> {
  const id = `rcpt-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const full: Omit<Receipt, 'createdAt' | 'updatedAt'> = {
    ...receipt,
    id,
    ownerId: uid,
  };
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'users', uid, 'receipts', id), {
      ...sanitizeReceiptForWrite(uid, full),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'users', uid, 'auditLogs', `cap-${Date.now()}`), {
      ownerId: uid,
      actionType: 'capture',
      summary: clampText(auditSummary, FIELD_LIMITS.summaryMax),
      affectedCount: 1,
      undone: false,
      createdAt: serverTimestamp(),
    });
    await batch.commit();
    return full;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `users/${uid}/receipts/${id}`);
  }
}

export async function applyReceiptUpdates(params: {
  uid: string;
  updates: {
    id: string;
    patch: Partial<
      Pick<
        Receipt,
        | 'category'
        | 'policyStatus'
        | 'claimStatus'
        | 'participants'
        | 'paidBy'
        | 'notes'
        | 'reason'
        | 'printedTotalPaise'
        | 'computedTotalPaise'
        | 'mathStatus'
        | 'payers'
        | 'splitMode'
        | 'lineItems'
      >
    >;
    previous?: ReceiptUndoPatch['previous'];
  }[];
  actionType: AuditEntry['actionType'];
  summary: string;
  recordUndo?: boolean;
}): Promise<string> {
  const { uid, updates, actionType, summary, recordUndo = true } = params;
  const logId = `log-${Date.now()}-${Math.floor(Math.random() * 999)}`;
  try {
    const CHUNK = 45;
    for (let i = 0; i < updates.length; i += CHUNK) {
      const batch = writeBatch(db);
      for (const u of updates.slice(i, i + CHUNK)) {
        const cleanPatch: Record<string, unknown> = { updatedAt: serverTimestamp() };
        if (u.patch.category !== undefined) cleanPatch.category = u.patch.category;
        if (u.patch.policyStatus !== undefined) cleanPatch.policyStatus = u.patch.policyStatus;
        if (u.patch.claimStatus !== undefined) cleanPatch.claimStatus = u.patch.claimStatus;
        if (u.patch.participants !== undefined) {
          cleanPatch.participants = u.patch.participants
            .map((p) => clampText(p, FIELD_LIMITS.personMax))
            .filter(Boolean)
            .slice(0, FIELD_LIMITS.participantsMax);
        }
        if (u.patch.paidBy !== undefined) cleanPatch.paidBy = clampText(u.patch.paidBy, FIELD_LIMITS.personMax);
        if (u.patch.notes !== undefined) cleanPatch.notes = clampText(u.patch.notes, FIELD_LIMITS.notesMax);
        if (u.patch.reason !== undefined) cleanPatch.reason = clampText(u.patch.reason, FIELD_LIMITS.reasonMax);
        if (u.patch.printedTotalPaise !== undefined) cleanPatch.printedTotalPaise = Math.round(u.patch.printedTotalPaise);
        if (u.patch.computedTotalPaise !== undefined) cleanPatch.computedTotalPaise = Math.round(u.patch.computedTotalPaise);
        if (u.patch.mathStatus !== undefined) cleanPatch.mathStatus = u.patch.mathStatus;
        if (u.patch.payers !== undefined) {
          cleanPatch.payers = u.patch.payers.map((payer) => ({
            person: clampText(payer.person, FIELD_LIMITS.personMax),
            amountPaise: Math.round(payer.amountPaise),
            ...(payer.percent !== undefined ? { percent: payer.percent } : {}),
          }));
        }
        if (u.patch.splitMode !== undefined) cleanPatch.splitMode = u.patch.splitMode;
        if (u.patch.lineItems !== undefined) {
          cleanPatch.lineItems = u.patch.lineItems.slice(0, FIELD_LIMITS.lineItemsMax).map((li) => ({
            id: clampText(li.id, 40) || 'i',
            description: clampText(li.description, FIELD_LIMITS.itemDescMax) || 'Item',
            quantity: Math.max(1, Math.round(li.quantity || 1)),
            amountPaise: Math.round(li.amountPaise || 0),
            ...(li.box ? { box: li.box } : {}),
            ...(li.shares ? { shares: li.shares.map((share) => ({ person: clampText(share.person, FIELD_LIMITS.personMax), weight: Number(share.weight) || 0, ...(share.sizeLabel ? { sizeLabel: clampText(share.sizeLabel, 40) } : {}) })) } : {}),
            ...(li.sizeLabel ? { sizeLabel: clampText(li.sizeLabel, 40) } : {}),
          }));
        }

        batch.update(doc(db, 'users', uid, 'receipts', u.id), cleanPatch);
      }
      if (i === 0) {
        const undoPayload: ReceiptUndoPatch[] = recordUndo
          ? updates
              .filter((u) => u.previous)
              .slice(0, 100)
              .map((u) => ({ id: u.id, previous: u.previous! }))
          : [];
        batch.set(doc(db, 'users', uid, 'auditLogs', logId), {
          ownerId: uid,
          actionType,
          summary: clampText(summary, FIELD_LIMITS.summaryMax),
          affectedCount: updates.length,
          ...(undoPayload.length > 0 ? { undoPayload } : {}),
          undone: false,
          createdAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }
    return logId;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/receipts`);
  }
}

export async function markAuditUndone(uid: string, logId: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'users', uid, 'auditLogs', logId), { undone: true });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/auditLogs/${logId}`);
  }
}

export async function savePolicyCapAndReevaluate(params: {
  uid: string;
  category: Category;
  newCapPaise: number;
  receipts: Receipt[];
}): Promise<number> {
  const { uid, category, newCapPaise, receipts } = params;
  const safeCap = Math.max(1000, Math.round(newCapPaise));
  try {
    await setDoc(doc(db, 'users', uid, 'policies', category), {
      ownerId: uid,
      category,
      capPaise: safeCap,
      description: DEFAULT_POLICY_CAPS[category].description,
      updatedAt: serverTimestamp(),
    });

    const updates: { id: string; patch: { policyStatus: Receipt['policyStatus'] }; previous: { policyStatus: Receipt['policyStatus'] } }[] = [];
    for (const r of receipts) {
      if (r.category !== category) continue;
      const evalRes = evaluatePolicy(
        category,
        r.printedTotalPaise,
        [{ id: category, ownerId: uid, category, capPaise: safeCap, description: '' }],
        r.policyStatus === 'waived',
      );
      if (evalRes.policyStatus !== r.policyStatus) {
        updates.push({
          id: r.id,
          patch: { policyStatus: evalRes.policyStatus },
          previous: { policyStatus: r.policyStatus },
        });
      }
    }

    if (updates.length > 0) {
      await applyReceiptUpdates({
        uid,
        updates,
        actionType: 'policy_update',
        summary: `Updated ${category} cap to ₹${Math.round(safeCap / 100)} and re-checked ${updates.length} receipt${updates.length === 1 ? '' : 's'}.`,
      });
    } else {
      await setDoc(doc(db, 'users', uid, 'auditLogs', `pol-${Date.now()}`), {
        ownerId: uid,
        actionType: 'policy_update',
        summary: `Updated ${category} cap to ₹${Math.round(safeCap / 100)}.`,
        affectedCount: 0,
        undone: false,
        createdAt: serverTimestamp(),
      });
    }
    return updates.length;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}/policies/${category}`);
  }
}

export async function commitSettlementBatch(params: {
  uid: string;
  title: string;
  receiptIds: string[];
  totalPaise: number;
  transfers: SettlementTransfer[];
}): Promise<SettlementBatch> {
  const { uid, title, receiptIds, totalPaise, transfers } = params;
  const id = `stl-${Date.now()}`;
  const cleanIds = receiptIds.slice(0, 200);
  const cleanTransfers = transfers.slice(0, 16);
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'users', uid, 'settlements', id), {
      ownerId: uid,
      title: clampText(title, FIELD_LIMITS.titleMax) || 'Settlement',
      receiptIds: cleanIds,
      receiptCount: cleanIds.length,
      totalPaise: Math.max(0, Math.round(totalPaise)),
      transfers: cleanTransfers,
      createdAt: serverTimestamp(),
    });
    batch.set(doc(db, 'users', uid, 'auditLogs', `stl-log-${Date.now()}`), {
      ownerId: uid,
      actionType: 'settlement',
      summary: clampText(`Settled ${cleanIds.length} receipts with ${cleanTransfers.length} transfer(s).`, FIELD_LIMITS.summaryMax),
      affectedCount: cleanIds.length,
      undone: false,
      createdAt: serverTimestamp(),
    });
    await batch.commit();

    const CHUNK = 45;
    for (let i = 0; i < cleanIds.length; i += CHUNK) {
      const rBatch = writeBatch(db);
      for (const rid of cleanIds.slice(i, i + CHUNK)) {
        rBatch.update(doc(db, 'users', uid, 'receipts', rid), {
          claimStatus: 'settled',
          updatedAt: serverTimestamp(),
        });
      }
      await rBatch.commit();
    }

    return {
      id,
      ownerId: uid,
      title,
      receiptIds: cleanIds,
      receiptCount: cleanIds.length,
      totalPaise,
      transfers: cleanTransfers,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}/settlements/${id}`);
  }
}

export async function removeReceipt(uid: string, receiptId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'users', uid, 'receipts', receiptId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${uid}/receipts/${receiptId}`);
  }
}
