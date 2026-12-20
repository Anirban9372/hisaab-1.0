import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import {
  clampText,
  computeEqualSplit,
  computeMinTransfers,
  computeReceiptAggregate,
  computeReceiptBalances,
  computeReceiptFunding,
  computeReceiptShares,
  evaluatePolicy,
  formatINR,
  receiptToRagText,
  toPaise,
  verifyReceiptMath,
} from './src/shared/engine.ts';
import {
  CATEGORIES,
  DEFAULT_POLICY_CAPS,
  FIELD_LIMITS,
  type Category,
  type ClaimStatus,
  type ExtractReceiptResponse,
  type PolicyRule,
  type RagCommandResponse,
  type Receipt,
  type ReceiptEditDiff,
} from './src/shared/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured. Please check Settings > Secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

// In-memory vector cache for semantic RAG over 100+ receipts (per session/hash)
interface VectorEntry {
  hash: string;
  vector: number[];
}
const embeddingCache = new Map<string, VectorEntry>();

function simpleHash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

function lexicalScore(query: string, text: string): number {
  const qTokens = query
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  if (qTokens.length === 0) return 0;
  const hay = text.toLowerCase();
  let hits = 0;
  for (const tok of qTokens) {
    if (hay.includes(tok)) hits += tok.length >= 5 ? 1.4 : 1;
  }
  return Math.min(1, hits / Math.max(1, qTokens.length));
}

function normalizeBox(raw: unknown): { yMin: number; xMin: number; yMax: number; xMax: number } | undefined {
  if (!Array.isArray(raw) || raw.length !== 4) return undefined;
  const nums = raw.map((n) => Number(n));
  if (nums.some((n) => !Number.isFinite(n))) return undefined;
  const [a, b, c, d] = nums.map((n) => Math.max(0, Math.min(1000, Math.round(n))));
  if (c <= a || d <= b) return undefined;
  return { yMin: a, xMin: b, yMax: c, xMax: d };
}

function safeCategory(value: string): Category {
  const match = CATEGORIES.find((c) => c.toLowerCase() === value?.toLowerCase());
  if (match) return match;
  const v = (value || '').toLowerCase();
  if (/food|dinner|lunch|breakfast|coffee|cafe|biryani|tea|snack|swiggy|zomato|meal/.test(v)) return 'Meals';
  if (/cab|auto|taxi|uber|ola|rapido|metro|train|flight|travel|fare|ride|commute/.test(v)) return 'Travel';
  if (/hotel|stay|room|lodge|oyo|treebo|hostel/.test(v)) return 'Stay';
  if (/client|sponsor|meeting|pitch|mentor|speaker|hospitality/.test(v)) return 'Client';
  if (/print|poster|banner|internet|wifi|broadband|utility|cloud|bill/.test(v)) return 'Utilities';
  return 'Supplies';
}

function mapGeminiError(err: unknown): { status: number; message: string } {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('GEMINI_API_KEY')) return { status: 500, message: msg };
  if (/PERMISSION_DENIED|API_KEY_INVALID|403/.test(msg)) {
    return {
      status: 403,
      message: 'Gemini API key rejected. Please check Settings > Secrets.',
    };
  }
  if (/RESOURCE_EXHAUSTED|429/.test(msg)) {
    return {
      status: 429,
      message: 'Gemini quota limit reached. Please retry shortly or check Settings > Secrets.',
    };
  }
  return { status: 502, message: msg || 'Upstream AI service error.' };
}

const ExtractBodySchema = z.object({
  imageBase64: z.string().min(20),
  mimeType: z.string().regex(/^image\/(jpeg|jpg|png|webp|gif)$/i),
  intentText: z.string().max(600).optional().default(''),
  nextReceiptCode: z.string().max(24).optional().default('R101'),
  policies: z.array(z.object({
    category: z.enum(CATEGORIES),
    capPaise: z.number().int().min(0),
  })).optional(),
});

const CompactReceiptSchema = z.object({
  id: z.string().max(128),
  receiptCode: z.string().max(24),
  merchant: z.string().max(120),
  city: z.string().max(60),
  category: z.enum(CATEGORIES),
  dateIso: z.string().max(16),
  subtotalPaise: z.number().int(),
  taxPaise: z.number().int(),
  roundOffPaise: z.number().int().optional().default(0),
  printedTotalPaise: z.number().int(),
  computedTotalPaise: z.number().int(),
  mathStatus: z.enum(['verified', 'mismatch']),
  policyStatus: z.enum(['ok', 'over_cap', 'waived']),
  claimStatus: z.enum(['draft', 'pending', 'claimed', 'settled']),
  paidBy: z.string().max(40),
  participants: z.array(z.string().max(40)).max(12),
  lineItems: z.array(z.object({
    id: z.string().max(40),
    description: z.string().max(120),
    quantity: z.number(),
    amountPaise: z.number().int(),
    shares: z.array(z.object({
      person: z.string().max(40),
      weight: z.number(),
      sizeLabel: z.string().max(40).optional(),
    })).optional(),
  })).max(15),
  payers: z.array(z.object({
    person: z.string().max(40),
    amountPaise: z.number().int(),
    percent: z.number().optional(),
  })).optional(),
  splitMode: z.enum(['equal', 'percent', 'itemized']).optional(),
  notes: z.string().max(400).optional().default(''),
  reason: z.string().max(240).optional().default(''),
  paymentMode: z.string().max(40).optional().default('UPI'),
});

const RagIndexBodySchema = z.object({
  ownerScope: z.string().min(1).max(128),
  receipts: z.array(CompactReceiptSchema).max(250),
});

const RagCommandBodySchema = z.object({
  ownerScope: z.string().min(1).max(128),
  command: z.string().min(1).max(600),
  receipts: z.array(CompactReceiptSchema).max(250),
  policies: z.array(z.object({
    id: z.enum(CATEGORIES),
    category: z.enum(CATEGORIES),
    capPaise: z.number().int().min(0),
    description: z.string().max(200),
  })),
});

const SplitCommandBodySchema = z.object({
  receipt: z.record(z.string(), z.unknown()),
  transcript: z.string().min(1).max(600),
  activeUserLabel: z.string().min(1).max(40).default('You'),
});

async function computeMissingEmbeddings(
  ai: GoogleGenAI,
  ownerScope: string,
  receipts: z.infer<typeof CompactReceiptSchema>[],
): Promise<{ usedEmbeddings: boolean; indexedCount: number; cachedCount: number }> {
  const missing: { key: string; hash: string; text: string }[] = [];
  let cachedCount = 0;

  for (const r of receipts) {
    const text = receiptToRagText(r);
    const hash = simpleHash(text);
    const key = `${ownerScope}:${r.id}`;
    const existing = embeddingCache.get(key);
    if (existing && existing.hash === hash && existing.vector.length > 0) {
      cachedCount++;
    } else {
      missing.push({ key, hash, text });
    }
  }

  if (missing.length === 0) {
    return { usedEmbeddings: cachedCount > 0, indexedCount: 0, cachedCount };
  }

  // Batch embed in chunks of 25 using gemini-embedding-2
  const CHUNK_SIZE = 25;
  let indexedCount = 0;
  try {
    for (let i = 0; i < missing.length; i += CHUNK_SIZE) {
      const chunk = missing.slice(i, i + CHUNK_SIZE);
      const res = await ai.models.embedContent({
        model: 'gemini-embedding-2',
        contents: chunk.map((c) => c.text),
      });
      const embeddings = res.embeddings ?? [];
      for (let j = 0; j < chunk.length; j++) {
        const vec = embeddings[j]?.values ?? [];
        if (vec.length > 0) {
          embeddingCache.set(chunk[j].key, { hash: chunk[j].hash, vector: vec });
          indexedCount++;
        }
      }
    }
    return { usedEmbeddings: indexedCount + cachedCount > 0, indexedCount, cachedCount };
  } catch (err) {
    console.warn('Embedding call unavailable, falling back to structured+lexical retrieval:', err);
    return { usedEmbeddings: cachedCount > 0, indexedCount, cachedCount };
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '15mb' }));

  // Health check
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, hasKey: Boolean(process.env.GEMINI_API_KEY) });
  });

  // 1. Live Receipt Vision Extraction + Arithmetic Gate + UI-Spec Planning
  app.post('/api/receipts/extract', async (req, res) => {
    const parsed = ExtractBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid receipt extraction payload.', details: parsed.error.flatten() });
      return;
    }

    try {
      const ai = getGeminiClient();
      const { imageBase64, mimeType, intentText, nextReceiptCode, policies } = parsed.data;
      const cleanBase64 = imageBase64.replace(/^data:image\/[a-zA-Z]+;base64,/, '');

      const systemInstruction = `You are Hisaab's receipt vision parser and expense intent analyzer.
Carefully read the receipt image and optional user spoken instruction.
Return strictly valid JSON with exact numbers read from the receipt image:
- merchant: store or restaurant name
- city: city/locality printed on receipt (default "Kolkata" if unclear)
- dateIso: YYYY-MM-DD (convert "18 OCT 2026" -> "2026-10-18")
- paymentMode: Cash, UPI, Card, or Wallet
- lineItems: array of up to 12 items with description, quantity, amountRupees (exact line total), and box [yMin, xMin, yMax, xMax] normalized 0-1000
- subtotalRupees: printed subtotal before taxes (or sum of items if none printed)
- taxRupees: sum of ALL CGST + SGST + GST + VAT taxes printed
- roundOffRupees: printed round-off amount (can be negative or 0)
- printedTotalRupees: the exact bold grand total printed on the receipt
- merchantBox, taxBox, totalBox: bounding boxes [yMin, xMin, yMax, xMax] in 0-1000
- category: best category among Meals, Travel, Supplies, Stay, Client, Utilities (respect user intent override!)
- paidBy: who paid ("You" unless user intent names someone else)
- participants: array of names to split between (always include "You" if user says "split with X and Y")
- notes: short 1-line summary of the expense
- intentSummary: plain-English 1-sentence summary of what the user asked
- lowClarity: true only if the photo is genuinely blurry or unreadable`;

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        system_instruction: systemInstruction,
        store: false,
        input: [
          {
            type: 'image',
            mime_type: mimeType === 'image/jpg' ? 'image/jpeg' : mimeType,
            data: cleanBase64,
          },
          {
            type: 'text',
            text: intentText.trim()
              ? `User spoken instruction: "${intentText.trim()}". Extract all receipt fields and bounding boxes.`
              : 'Extract all receipt fields, exact amounts, taxes, and bounding boxes from this receipt.',
          },
        ],
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              merchant: { type: 'string' },
              city: { type: 'string' },
              dateIso: { type: 'string' },
              paymentMode: { type: 'string' },
              category: { type: 'string' },
              paidBy: { type: 'string' },
              participants: { type: 'array', items: { type: 'string' } },
              notes: { type: 'string' },
              intentSummary: { type: 'string' },
              lowClarity: { type: 'boolean' },
              subtotalRupees: { type: 'number' },
              taxRupees: { type: 'number' },
              roundOffRupees: { type: 'number' },
              printedTotalRupees: { type: 'number' },
              merchantBox: { type: 'array', items: { type: 'number' } },
              taxBox: { type: 'array', items: { type: 'number' } },
              totalBox: { type: 'array', items: { type: 'number' } },
              lineItems: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    description: { type: 'string' },
                    quantity: { type: 'number' },
                    amountRupees: { type: 'number' },
                    box: { type: 'array', items: { type: 'number' } },
                  },
                  required: ['description', 'quantity', 'amountRupees'],
                },
              },
            },
            required: ['merchant', 'subtotalRupees', 'taxRupees', 'printedTotalRupees', 'lineItems'],
          },
        },
      });

      const rawText = interaction.output_text?.trim();
      if (!rawText) {
        throw new Error('Model returned an empty receipt extraction response.');
      }

      const data = JSON.parse(rawText) as {
        merchant: string;
        city?: string;
        dateIso?: string;
        paymentMode?: string;
        category?: string;
        paidBy?: string;
        participants?: string[];
        notes?: string;
        intentSummary?: string;
        lowClarity?: boolean;
        subtotalRupees: number;
        taxRupees: number;
        roundOffRupees?: number;
        printedTotalRupees: number;
        merchantBox?: number[];
        taxBox?: number[];
        totalBox?: number[];
        lineItems: { description: string; quantity: number; amountRupees: number; box?: number[] }[];
      };

      const lineItems = (data.lineItems || []).slice(0, FIELD_LIMITS.lineItemsMax).map((it, idx) => ({
        id: `li-${idx + 1}`,
        description: clampText(it.description || 'Item', FIELD_LIMITS.itemDescMax),
        quantity: Number.isFinite(it.quantity) && it.quantity > 0 ? Math.round(it.quantity) : 1,
        amountPaise: toPaise(Number(it.amountRupees) || 0),
        box: normalizeBox(it.box),
      }));

      const subtotalPaise = toPaise(Number(data.subtotalRupees) || 0);
      const taxPaise = toPaise(Number(data.taxRupees) || 0);
      const roundOffPaise = toPaise(Number(data.roundOffRupees) || 0);
      const printedTotalPaise = toPaise(Number(data.printedTotalRupees) || 0);

      // Deterministic Arithmetic Gate! Never trust model confidence alone.
      const math = verifyReceiptMath({
        lineItems,
        subtotalPaise,
        taxPaise,
        roundOffPaise,
        printedTotalPaise,
      });

      const category = safeCategory(data.category || 'Meals');
      const policyMap: Record<Category, PolicyRule> = {} as Record<Category, PolicyRule>;
      for (const c of CATEGORIES) {
        const custom = policies?.find((p) => p.category === c);
        policyMap[c] = {
          id: c,
          ownerId: 'system',
          category: c,
          capPaise: custom ? custom.capPaise : DEFAULT_POLICY_CAPS[c].capPaise,
          description: DEFAULT_POLICY_CAPS[c].description,
        };
      }
      const policy = evaluatePolicy(category, printedTotalPaise, policyMap, false);

      const paidBy = clampText(data.paidBy || 'You', FIELD_LIMITS.personMax) || 'You';
      const participants = Array.from(
        new Set(
          ['You', paidBy, ...(data.participants || [])]
            .map((p) => clampText(p, FIELD_LIMITS.personMax))
            .filter(Boolean),
        ),
      ).slice(0, FIELD_LIMITS.participantsMax);

      const splitBreakdown = computeEqualSplit(printedTotalPaise, participants);

      const issues: ExtractReceiptResponse['issues'] = [];
      if (math.mathStatus === 'mismatch') {
        issues.push({
          kind: 'arithmetic_mismatch',
          title: `Math mismatch of ${formatINR(Math.abs(math.deltaPaise))}`,
          detail: `Items + tax compute to ${formatINR(math.computedTotalPaise)}, while the printed total reads ${formatINR(printedTotalPaise)}.`,
          deltaPaise: math.deltaPaise,
          actions: [
            { id: 'use_computed', label: `Use computed ${formatINR(math.computedTotalPaise)}` },
            { id: 'keep_printed', label: `Keep printed ${formatINR(printedTotalPaise)}` },
          ],
        });
      }
      if (policy.policyStatus === 'over_cap') {
        issues.push({
          kind: 'policy_over_cap',
          title: `${category} is ${formatINR(policy.excessPaise)} over the ${formatINR(policy.capPaise, false)} cap`,
          detail: `You can split the excess personally, record a brief justification, or move this receipt to Client meetings.`,
          deltaPaise: policy.excessPaise,
          actions: [
            { id: 'split_excess', label: 'Split excess equally' },
            { id: 'waive_reason', label: 'Add reason & approve' },
            { id: 'move_client', label: 'Move to Client' },
          ],
        });
      }
      if (data.lowClarity) {
        issues.push({
          kind: 'low_clarity',
          title: 'Low photo clarity detected',
          detail: 'Double-check highlighted receipt amounts before saving to the vault.',
          actions: [{ id: 'confirm_clarity', label: 'Looks accurate' }],
        });
      }

      const component: ExtractReceiptResponse['component'] =
        math.mathStatus === 'mismatch'
          ? 'mismatch_card'
          : policy.policyStatus === 'over_cap'
          ? 'confirm_cap_card'
          : 'verify_card';

      const dateIso =
        data.dateIso && /^\d{4}-\d{2}-\d{2}$/.test(data.dateIso)
          ? data.dateIso
          : new Date().toISOString().slice(0, 10);

      const response: ExtractReceiptResponse = {
        component,
        receipt: {
          receiptCode: clampText(nextReceiptCode, FIELD_LIMITS.receiptCodeMax),
          merchant: clampText(data.merchant || 'Unknown Merchant', FIELD_LIMITS.merchantMax),
          city: clampText(data.city || 'Kolkata', FIELD_LIMITS.cityMax),
          category,
          dateIso,
          currency: 'INR',
          subtotalPaise: subtotalPaise > 0 ? subtotalPaise : math.lineItemsSumPaise,
          taxPaise,
          roundOffPaise,
          printedTotalPaise,
          computedTotalPaise: math.computedTotalPaise,
          mathStatus: math.mathStatus,
          policyStatus: policy.policyStatus,
          claimStatus: 'pending',
          paidBy,
          participants,
          lineItems,
          notes: clampText(data.notes || intentText || '', FIELD_LIMITS.notesMax),
          reason: '',
          source: 'upload',
          merchantBox: normalizeBox(data.merchantBox),
          taxBox: normalizeBox(data.taxBox),
          totalBox: normalizeBox(data.totalBox),
          paymentMode: clampText(data.paymentMode || 'UPI', FIELD_LIMITS.paymentModeMax),
        },
        issues,
        intentSummary:
          clampText(
            data.intentSummary || `Extracted ${lineItems.length} items totaling ${formatINR(printedTotalPaise)} under ${category}.`,
            240,
          ),
        splitBreakdown,
      };

      res.json(response);
    } catch (err) {
      const mapped = mapGeminiError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  // 2. Semantic Vector Indexing Endpoint (gemini-embedding-2)
  app.post('/api/rag/index', async (req, res) => {
    const parsed = RagIndexBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid index payload.' });
      return;
    }

    try {
      const ai = getGeminiClient();
      const status = await computeMissingEmbeddings(ai, parsed.data.ownerScope, parsed.data.receipts);
      res.json({ ok: true, ...status });
    } catch (err) {
      const mapped = mapGeminiError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  // Deterministic receipt split command: Gemini extracts intent, TypeScript does all money math.
  app.post('/api/receipts/split-command', async (req, res) => {
    const parsed = SplitCommandBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid split command payload.', details: parsed.error.flatten() });
      return;
    }

    try {
      const ai = getGeminiClient();
      const { receipt: rawReceipt, transcript, activeUserLabel } = parsed.data;
      const receipt = rawReceipt as unknown as Receipt;
      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        store: false,
        system_instruction: `Extract only structured split intent. Never calculate money or percentages.
Receipt line items: ${(receipt.lineItems || []).map((item) => `${item.id}: ${item.description}`).join('; ')}.
Known participants: ${[...(receipt.participants || []), activeUserLabel].join(', ')}.
For payerGroups, use percent (0-100) or exact amountRupees. Preserve custom names. For itemUpdates, target existing itemId.
questionOnly means no mutation. targetPerson is who the question is about; referencePerson is who is owed (usually activeUserLabel).`,
        input: transcript,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              payerGroups: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    people: { type: 'array', items: { type: 'string' } },
                    percent: { type: 'number' },
                    amountRupees: { type: 'number' },
                  },
                  required: ['people'],
                },
              },
              itemUpdates: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    itemId: { type: 'string' },
                    excludePeople: { type: 'array', items: { type: 'string' } },
                    includePeople: { type: 'array', items: { type: 'string' } },
                    shares: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: { person: { type: 'string' }, weight: { type: 'number' }, sizeLabel: { type: 'string' } },
                        required: ['person', 'weight'],
                      },
                    },
                    mode: { type: 'string', enum: ['replace', 'modify'] },
                  },
                  required: ['itemId'],
                },
              },
              questionOnly: { type: 'boolean' },
              targetPerson: { type: 'string' },
              referencePerson: { type: 'string' },
              summary: { type: 'string' },
            },
            required: ['payerGroups', 'itemUpdates', 'questionOnly', 'summary'],
          },
        },
      });

      const rawPlan = interaction.output_text?.trim();
      if (!rawPlan) throw new Error('Empty split command returned by Gemini.');
      const plan = JSON.parse(rawPlan) as {
        payerGroups?: { people: string[]; percent?: number; amountRupees?: number }[];
        itemUpdates?: {
          itemId: string;
          excludePeople?: string[];
          includePeople?: string[];
          shares?: { person: string; weight: number; sizeLabel?: string }[];
          mode?: 'replace' | 'modify';
        }[];
        questionOnly?: boolean;
        targetPerson?: string;
        referencePerson?: string;
        summary?: string;
      };

      let updated = structuredClone(receipt);
      const warnings: string[] = [];
      const percentGroups = (plan.payerGroups || []).filter((g) => g.percent !== undefined);
      const percentTotal = percentGroups.reduce((sum, g) => sum + (g.percent || 0), 0);
      if (percentGroups.length > 0 && Math.abs(percentTotal - 100) > 0.001) {
        warnings.push(`Payer percentages sum to ${percentTotal}% rather than 100%.`);
      }

      if (!plan.questionOnly && (plan.payerGroups || []).length > 0) {
        const payerAllocations: { person: string; amountPaise: number; percent?: number }[] = [];
        for (const group of plan.payerGroups || []) {
          const people = Array.from(new Set(group.people.map((p) => p.trim()).filter(Boolean)));
          if (people.length === 0) continue;
          const groupAmount = group.amountRupees !== undefined
            ? Math.round(group.amountRupees * 100)
            : Math.round(updated.printedTotalPaise * (group.percent || 0) / 100);
          const base = Math.floor(groupAmount / people.length);
          const remainder = groupAmount - base * people.length;
          people.forEach((person, index) => payerAllocations.push({
            person,
            amountPaise: base + (index < remainder ? 1 : 0),
            percent: group.percent,
          }));
        }
        updated.payers = payerAllocations;
        updated.splitMode = 'percent';
      }

      if (!plan.questionOnly) {
        let changedItems = false;
        for (const operation of plan.itemUpdates || []) {
          const item = updated.lineItems.find((candidate) =>
            candidate.id === operation.itemId
            || candidate.description.toLowerCase().includes(operation.itemId.toLowerCase()),
          );
          if (!item) {
            warnings.push(`Could not find item "${operation.itemId}".`);
            continue;
          }
          changedItems = true;
          const existing = item.shares || [];
          let shares = operation.mode === 'modify' ? [...existing] : [];
          for (const person of operation.excludePeople || []) {
            shares = shares.filter((share) => share.person.toLowerCase() !== person.toLowerCase());
          }
          for (const person of operation.includePeople || []) {
            if (!shares.some((share) => share.person.toLowerCase() === person.toLowerCase())) {
              shares.push({ person, weight: 1 });
            }
          }
          if (operation.shares?.length) {
            if (operation.mode === 'modify') {
              for (const share of operation.shares) {
                const index = shares.findIndex((candidate) => candidate.person.toLowerCase() === share.person.toLowerCase());
                if (index >= 0) shares[index] = share;
                else shares.push(share);
              }
            } else {
              shares = operation.shares;
            }
          }
          item.shares = shares;
        }
        if (changedItems) updated.splitMode = 'itemized';
      }

      updated.participants = Array.from(new Set([
        ...(updated.participants || []),
        ...((plan.itemUpdates || []).flatMap((operation) => [
          ...(operation.includePeople || []),
          ...((operation.shares || []).map((share) => share.person)),
        ])),
      ].filter(Boolean)));

      const breakdown = computeReceiptBalances(updated).balances;
      const transfers = computeReceiptBalances(updated).transfers;
      const target = plan.targetPerson?.trim();
      const reference = plan.referencePerson?.trim() || activeUserLabel;
      let directAnswer: string | undefined;
      if (plan.questionOnly && target) {
        const targetBalance = breakdown.find((row) => row.person.toLowerCase() === target.toLowerCase());
        const transfer = transfers.find((row) =>
          row.from.toLowerCase() === target.toLowerCase()
          && (!reference || row.to.toLowerCase() === reference.toLowerCase()),
        );
        if (transfer) {
          directAnswer = `${target} owes ${transfer.to} ${formatINR(transfer.amountPaise)}.`;
        } else if (targetBalance) {
          directAnswer = `${target}'s net is ${formatINR(targetBalance.netPaise)}.`;
        }
      }

      res.json({
        updatedPayers: updated.payers,
        updatedLineItems: updated.lineItems,
        updatedParticipants: updated.participants,
        updatedSplitMode: updated.splitMode,
        breakdown,
        transfers,
        directAnswer,
        summary: plan.summary || 'Split command processed.',
        warnings,
      });
    } catch (err) {
      const mapped = mapGeminiError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  // 3. Hybrid RAG Search + Aggregate + Natural-Language Edit Planner
  app.post('/api/rag/command', async (req, res) => {
    const parsed = RagCommandBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid RAG command payload.', details: parsed.error.flatten() });
      return;
    }

    try {
      const ai = getGeminiClient();
      const { ownerScope, command, receipts, policies } = parsed.data;

      // Ensure semantic index is warm (uses cached embeddings whenever unchanged)
      const indexStatus = await computeMissingEmbeddings(ai, ownerScope, receipts);

      const merchantList = Array.from(new Set(receipts.map((r) => r.merchant))).slice(0, 25);
      const peopleList = Array.from(
        new Set(receipts.flatMap((r) => [r.paidBy, ...r.participants])),
      ).slice(0, 15);
      const policySummary = policies
        .map((p) => `${p.category}: ₹${Math.round(p.capPaise / 100)}`)
        .join(', ');

      // Step A: Parse intent, structured filters, and optional edit operation using gemini-helium
      const planner = await ai.interactions.create({
        model: 'gemini-helium',
        store: false,
        system_instruction: `You are the deterministic query and edit planner for Hisaab Vault, an Indian expense archive of ${receipts.length} receipts (dates Sep-Dec 2026).
Known merchants: ${merchantList.join(', ')}.
Known people: ${peopleList.join(', ')}.
Current policy caps: ${policySummary}.
Categories: Meals, Travel, Supplies, Stay, Client, Utilities.
Claim statuses: draft, pending, claimed, settled.
Math statuses: verified, mismatch.
Policy statuses: ok, over_cap, waived.

Translate the user's natural-language command into structured JSON filters and an optional editAction.
Rules:
- For questions/searches/summaries ("show", "find", "list", "how much", "total", "which"), set intent to "search" or "aggregate" and leave editAction.type = "none".
- For modifications ("move", "change", "reclassify", "split", "mark", "flag", "approve", "waive", "set"), set intent to "bulk_edit" and specify editAction cleanly.
- For policy cap updates ("raise Meals cap to 1500", "set Travel limit to 1000"), set intent to "policy_update" and fill policyUpdate.
- For settlements ("who owes whom", "settle up", "settle all pending"), set intent to "settle".
- Month mapping: September="2026-09", October="2026-10", November="2026-11", December="2026-12".
- Only set filters that the user explicitly asked for or clearly implied. Keep semanticQuery short for fuzzy meaning like "late-night cab" or "coffee meeting".`,
        input: command,
        generation_config: { thinking_level: 'low' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              intent: { type: 'string', enum: ['search', 'aggregate', 'bulk_edit', 'policy_update', 'settle', 'help'] },
              headline: { type: 'string' },
              explanation: { type: 'string' },
              semanticQuery: { type: 'string' },
              filters: {
                type: 'object',
                properties: {
                  categories: { type: 'array', items: { type: 'string' } },
                  merchantContains: { type: 'string' },
                  cityContains: { type: 'string' },
                  person: { type: 'string' },
                  paidBy: { type: 'string' },
                  monthPrefix: { type: 'string' },
                  minRupees: { type: 'number' },
                  maxRupees: { type: 'number' },
                  mathStatus: { type: 'string' },
                  policyStatus: { type: 'string' },
                  claimStatus: { type: 'string' },
                  receiptCodes: { type: 'array', items: { type: 'string' } },
                  keywordContains: { type: 'string' },
                },
              },
              editAction: {
                type: 'object',
                properties: {
                  type: { type: 'string', enum: ['none', 'set_category', 'set_claim_status', 'split_equally', 'waive_policy', 'add_note'] },
                  newCategory: { type: 'string' },
                  newClaimStatus: { type: 'string' },
                  participants: { type: 'array', items: { type: 'string' } },
                  noteText: { type: 'string' },
                },
              },
              policyUpdate: {
                type: 'object',
                properties: {
                  category: { type: 'string' },
                  newCapRupees: { type: 'number' },
                },
              },
              suggestedFollowups: { type: 'array', items: { type: 'string' } },
            },
            required: ['intent', 'headline', 'explanation'],
          },
        },
      });

      const planRaw = planner.output_text?.trim();
      if (!planRaw) throw new Error('Empty RAG query plan returned by Gemini.');
      const plan = JSON.parse(planRaw) as {
        intent: RagCommandResponse['intent'];
        headline: string;
        explanation: string;
        semanticQuery?: string;
        filters?: {
          categories?: string[];
          merchantContains?: string;
          cityContains?: string;
          person?: string;
          paidBy?: string;
          monthPrefix?: string;
          minRupees?: number;
          maxRupees?: number;
          mathStatus?: string;
          policyStatus?: string;
          claimStatus?: string;
          receiptCodes?: string[];
          keywordContains?: string;
        };
        editAction?: {
          type?: 'none' | 'set_category' | 'set_claim_status' | 'split_equally' | 'waive_policy' | 'add_note';
          newCategory?: string;
          newClaimStatus?: string;
          participants?: string[];
          noteText?: string;
        };
        policyUpdate?: {
          category?: string;
          newCapRupees?: number;
        };
        suggestedFollowups?: string[];
      };

      const f = plan.filters || {};
      const appliedFilters: string[] = [];
      if (f.categories?.length) appliedFilters.push(`Category: ${f.categories.join(', ')}`);
      if (f.merchantContains) appliedFilters.push(`Merchant: ${f.merchantContains}`);
      if (f.cityContains) appliedFilters.push(`City: ${f.cityContains}`);
      if (f.person) appliedFilters.push(`Includes: ${f.person}`);
      if (f.paidBy) appliedFilters.push(`Paid by: ${f.paidBy}`);
      if (f.monthPrefix) appliedFilters.push(`Month: ${f.monthPrefix}`);
      if (typeof f.minRupees === 'number' && f.minRupees > 0) appliedFilters.push(`≥ ₹${f.minRupees}`);
      if (typeof f.maxRupees === 'number' && f.maxRupees > 0) appliedFilters.push(`≤ ₹${f.maxRupees}`);
      if (f.mathStatus) appliedFilters.push(`Math: ${f.mathStatus}`);
      if (f.policyStatus) appliedFilters.push(`Policy: ${f.policyStatus}`);
      if (f.claimStatus) appliedFilters.push(`Status: ${f.claimStatus}`);
      if (f.receiptCodes?.length) appliedFilters.push(`Codes: ${f.receiptCodes.join(', ')}`);
      if (f.keywordContains) appliedFilters.push(`Keyword: ${f.keywordContains}`);

      // Step B: Deterministic structured filter pass
      const structuredMatches = receipts.filter((r) => {
        if (f.categories?.length) {
          const ok = f.categories.some((c) => c.toLowerCase() === r.category.toLowerCase());
          if (!ok) return false;
        }
        if (f.merchantContains && !r.merchant.toLowerCase().includes(f.merchantContains.toLowerCase())) {
          return false;
        }
        if (f.cityContains && !r.city.toLowerCase().includes(f.cityContains.toLowerCase())) {
          return false;
        }
        if (f.person) {
          const pLow = f.person.toLowerCase();
          const has =
            r.participants.some((p) => p.toLowerCase().includes(pLow)) ||
            r.paidBy.toLowerCase().includes(pLow);
          if (!has) return false;
        }
        if (f.paidBy && !r.paidBy.toLowerCase().includes(f.paidBy.toLowerCase())) {
          return false;
        }
        if (f.monthPrefix && !r.dateIso.startsWith(f.monthPrefix)) {
          return false;
        }
        if (typeof f.minRupees === 'number' && f.minRupees > 0 && r.printedTotalPaise < toPaise(f.minRupees)) {
          return false;
        }
        if (typeof f.maxRupees === 'number' && f.maxRupees > 0 && r.printedTotalPaise > toPaise(f.maxRupees)) {
          return false;
        }
        if (f.mathStatus && r.mathStatus !== f.mathStatus) return false;
        if (f.policyStatus && r.policyStatus !== f.policyStatus) return false;
        if (f.claimStatus && r.claimStatus !== f.claimStatus) return false;
        if (f.receiptCodes?.length) {
          const normalizedCodes = f.receiptCodes.map((c) => c.replace(/^#/, '').toUpperCase());
          if (!normalizedCodes.includes(r.receiptCode.toUpperCase())) return false;
        }
        if (f.keywordContains) {
          const hay = receiptToRagText(r).toLowerCase();
          if (!hay.includes(f.keywordContains.toLowerCase())) return false;
        }
        return true;
      });

      // Step C: Hybrid Semantic Embedding + Lexical Re-ranking
      let queryVector: number[] = [];
      let retrievalMode: RagCommandResponse['retrievalMode'] = 'structured_lexical';
      const semQuery = (plan.semanticQuery || command).trim();

      if (indexStatus.usedEmbeddings && semQuery.length >= 2) {
        try {
          const qEmbed = await ai.models.embedContent({
            model: 'gemini-embedding-2',
            contents: [semQuery],
          });
          queryVector = qEmbed.embeddings?.[0]?.values ?? [];
          if (queryVector.length > 0) retrievalMode = 'hybrid_embedding';
        } catch {
          retrievalMode = 'structured_lexical';
        }
      }

      const hasStructuredFilter = appliedFilters.length > 0;
      const scored = structuredMatches
        .map((r) => {
          const ragText = receiptToRagText(r);
          const lex = lexicalScore(semQuery, ragText);
          let sem = 0;
          if (queryVector.length > 0) {
            const cached = embeddingCache.get(`${ownerScope}:${r.id}`);
            if (cached?.vector.length) {
              sem = Math.max(0, cosineSimilarity(queryVector, cached.vector));
            }
          }
          const score =
            retrievalMode === 'hybrid_embedding'
              ? hasStructuredFilter
                ? 0.4 + 0.45 * sem + 0.15 * lex
                : 0.72 * sem + 0.28 * lex
              : hasStructuredFilter
              ? 0.65 + 0.35 * lex
              : lex;

          const reasons: string[] = [];
          if (f.merchantContains && r.merchant.toLowerCase().includes(f.merchantContains.toLowerCase())) {
            reasons.push('merchant');
          }
          if (f.person) reasons.push(`with ${f.person}`);
          if (f.policyStatus === 'over_cap') reasons.push('over cap');
          if (f.mathStatus === 'mismatch') reasons.push('math gap');
          if (sem >= 0.55) reasons.push('semantic match');
          else if (lex >= 0.4) reasons.push('text match');

          return { id: r.id, score: Number(score.toFixed(3)), matchReasons: reasons.slice(0, 3) };
        })
        .sort((a, b) => b.score - a.score);

      // If no structured filter was extracted, keep strong semantic/lexical hits (max 30)
      const finalScored = hasStructuredFilter
        ? scored
        : scored.filter((s) => s.score >= (retrievalMode === 'hybrid_embedding' ? 0.45 : 0.2)).slice(0, 30);

      const matchedIds = new Set(finalScored.map((s) => s.id));
      const matchedReceipts = receipts.filter((r) => matchedIds.has(r.id)) as unknown as Receipt[];

      const aggregate = computeReceiptAggregate(matchedReceipts);

      // Handle Policy Cap Update intent
      if (plan.intent === 'policy_update' && plan.policyUpdate?.category && plan.policyUpdate.newCapRupees) {
        const cat = safeCategory(plan.policyUpdate.category);
        const beforeRule = policies.find((p) => p.category === cat);
        const beforeCapPaise = beforeRule ? beforeRule.capPaise : DEFAULT_POLICY_CAPS[cat].capPaise;
        const afterCapPaise = toPaise(Math.max(100, plan.policyUpdate.newCapRupees));
        const resp: RagCommandResponse = {
          component: 'policy_confirm_card',
          intent: 'policy_update',
          headline: `Update ${cat} cap to ${formatINR(afterCapPaise, false)}`,
          explanation: `Changes the ${cat} policy threshold from ${formatINR(beforeCapPaise, false)} to ${formatINR(afterCapPaise, false)} and re-checks every receipt in your vault.`,
          retrievalMode,
          appliedFilters: [`Policy: ${cat}`],
          matchedReceipts: [],
          aggregate,
          policyChange: { category: cat, beforeCapPaise, afterCapPaise },
          suggestedFollowups: [
            `Show ${cat} receipts over cap`,
            'Show unsettled expenses',
            'Who owes whom right now?',
          ],
        };
        res.json(resp);
        return;
      }

      // Handle Settlement intent
      if (plan.intent === 'settle') {
        const target = matchedReceipts.filter((r) => r.claimStatus !== 'settled');
        const effective = target.length > 0 ? target : receipts.filter((r) => r.claimStatus !== 'settled') as unknown as Receipt[];
        const { transfers } = computeMinTransfers(effective);
        const effAgg = computeReceiptAggregate(effective);
        const resp: RagCommandResponse = {
          component: 'settlement_card',
          intent: 'settle',
          headline: `${transfers.length} transfer${transfers.length === 1 ? '' : 's'} settle ${effective.length} receipts`,
          explanation: `Minimum-transfer integer-paise settlement across ${formatINR(effAgg.totalPaise)} of unsettled expenses.`,
          retrievalMode,
          appliedFilters: appliedFilters.length ? appliedFilters : ['Status: unsettled'],
          matchedReceipts: effective.map((r) => ({ id: r.id, score: 1, matchReasons: ['unsettled'] })),
          aggregate: effAgg,
          transfers,
          suggestedFollowups: [
            'Mark all pending travel receipts as settled',
            'Show receipts that broke policy caps',
            'How much did we spend in November?',
          ],
        };
        res.json(resp);
        return;
      }

      // Handle Bulk Edit intent with deterministic before->after preview diffs!
      if (plan.intent === 'bulk_edit' && plan.editAction && plan.editAction.type && plan.editAction.type !== 'none') {
        const action = plan.editAction;
        const editDiffs: ReceiptEditDiff[] = [];

        for (const r of matchedReceipts) {
          const changes: ReceiptEditDiff['changes'] = [];
          const patch: ReceiptEditDiff['patch'] = {};
          const previous: ReceiptEditDiff['previous'] = {};

          if (action.type === 'set_category' && action.newCategory) {
            const nextCat = safeCategory(action.newCategory);
            if (nextCat !== r.category) {
              changes.push({ field: 'category', label: 'Category', before: r.category, after: nextCat });
              patch.category = nextCat;
              previous.category = r.category;

              const policyRule = policies.find((p) => p.category === nextCat);
              const nextPolicy = evaluatePolicy(
                nextCat,
                r.printedTotalPaise,
                policyRule ? [{ ...policyRule, ownerId: ownerScope }] : null,
                r.policyStatus === 'waived',
              );
              if (nextPolicy.policyStatus !== r.policyStatus) {
                changes.push({ field: 'policyStatus', label: 'Policy', before: r.policyStatus, after: nextPolicy.policyStatus });
                patch.policyStatus = nextPolicy.policyStatus;
                previous.policyStatus = r.policyStatus;
              }
            }
          } else if (action.type === 'set_claim_status' && action.newClaimStatus) {
            const validStatuses: ClaimStatus[] = ['draft', 'pending', 'claimed', 'settled'];
            const nextStatus = validStatuses.find((s) => s === action.newClaimStatus) || 'claimed';
            if (nextStatus !== r.claimStatus) {
              changes.push({ field: 'claimStatus', label: 'Status', before: r.claimStatus, after: nextStatus });
              patch.claimStatus = nextStatus;
              previous.claimStatus = r.claimStatus;
            }
          } else if (action.type === 'split_equally' && action.participants?.length) {
            const nextParticipants = Array.from(
              new Set(action.participants.map((p) => clampText(p, FIELD_LIMITS.personMax)).filter(Boolean)),
            ).slice(0, FIELD_LIMITS.participantsMax);
            const beforeStr = r.participants.join(', ');
            const afterStr = nextParticipants.join(', ');
            if (beforeStr !== afterStr) {
              changes.push({ field: 'participants', label: 'Split with', before: beforeStr, after: afterStr });
              patch.participants = nextParticipants;
              previous.participants = [...r.participants];
            }
          } else if (action.type === 'waive_policy') {
            if (r.policyStatus === 'over_cap') {
              changes.push({ field: 'policyStatus', label: 'Policy', before: 'over_cap', after: 'waived' });
              patch.policyStatus = 'waived';
              previous.policyStatus = r.policyStatus;
              const reasonStr = clampText(action.noteText || 'Approved via AI command', FIELD_LIMITS.reasonMax);
              changes.push({ field: 'reason', label: 'Reason', before: r.reason || '—', after: reasonStr });
              patch.reason = reasonStr;
              previous.reason = r.reason;
            }
          } else if (action.type === 'add_note' && action.noteText) {
            const nextNote = clampText(
              r.notes ? `${r.notes} · ${action.noteText}` : action.noteText,
              FIELD_LIMITS.notesMax,
            );
            changes.push({ field: 'notes', label: 'Notes', before: r.notes || '—', after: nextNote });
            patch.notes = nextNote;
            previous.notes = r.notes;
          }

          if (changes.length > 0) {
            editDiffs.push({
              receiptId: r.id,
              receiptCode: r.receiptCode,
              merchant: r.merchant,
              dateIso: r.dateIso,
              printedTotalPaise: r.printedTotalPaise,
              changes,
              patch,
              previous,
            });
          }
        }

        const resp: RagCommandResponse = {
          component: 'batch_edit_preview',
          intent: 'bulk_edit',
          headline:
            editDiffs.length > 0
              ? `Ready to update ${editDiffs.length} receipt${editDiffs.length === 1 ? '' : 's'}`
              : 'No matching receipts need that change',
          explanation: plan.explanation,
          retrievalMode,
          appliedFilters,
          matchedReceipts: finalScored,
          aggregate,
          editDiffs,
          editSummary: plan.headline,
          suggestedFollowups: [
            'Show receipts that broke policy caps',
            'Show all arithmetic mismatches',
            'Who owes whom across unsettled bills?',
          ],
        };
        res.json(resp);
        return;
      }

      // Default: RAG Search / Aggregate Card
      const resp: RagCommandResponse = {
        component: 'rag_answer_card',
        intent: plan.intent === 'help' ? 'help' : plan.intent === 'aggregate' ? 'aggregate' : 'search',
        headline: plan.headline || `${matchedReceipts.length} matching receipts · ${formatINR(aggregate.totalPaise)}`,
        explanation: plan.explanation,
        retrievalMode,
        appliedFilters,
        matchedReceipts: finalScored,
        aggregate,
        suggestedFollowups:
          plan.suggestedFollowups?.length
            ? plan.suggestedFollowups.slice(0, 3)
            : [
                'Move all Starbucks receipts to Client',
                'Show receipts with arithmetic mismatches',
                'Who owes whom across these receipts?',
              ],
      };

      res.json(resp);
    } catch (err) {
      const mapped = mapGeminiError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  // Vite dev middleware vs static production serving
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Hisaab Vault server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
