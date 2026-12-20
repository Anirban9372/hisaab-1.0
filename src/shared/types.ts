export const CATEGORIES = [
  'Meals',
  'Travel',
  'Supplies',
  'Stay',
  'Client',
  'Utilities',
] as const;

export type Category = (typeof CATEGORIES)[number];

export type MathStatus = 'verified' | 'mismatch';
export type PolicyStatus = 'ok' | 'over_cap' | 'waived';
export type ClaimStatus = 'draft' | 'pending' | 'claimed' | 'settled';
export type ReceiptSource = 'sample' | 'upload' | 'camera';

export interface BoundingBox {
  // Normalized 0..1000 coordinates: [yMin, xMin, yMax, xMax]
  yMin: number;
  xMin: number;
  yMax: number;
  xMax: number;
}

export interface PayerAllocation {
  person: string;
  amountPaise: number;
  percent?: number;
}

export interface ItemShare {
  person: string;
  weight: number;
  sizeLabel?: string;
}

export interface LineItem {
  id: string;
  description: string;
  quantity: number;
  amountPaise: number;
  box?: BoundingBox;
  shares?: ItemShare[];
  sizeLabel?: string;
}

export interface Receipt {
  id: string;
  ownerId: string;
  receiptCode: string;
  merchant: string;
  city: string;
  category: Category;
  dateIso: string; // YYYY-MM-DD
  currency: 'INR';
  subtotalPaise: number;
  taxPaise: number;
  roundOffPaise: number;
  printedTotalPaise: number;
  computedTotalPaise: number;
  mathStatus: MathStatus;
  policyStatus: PolicyStatus;
  claimStatus: ClaimStatus;
  paidBy: string;
  participants: string[];
  lineItems: LineItem[];
  payers?: PayerAllocation[];
  splitMode?: 'equal' | 'percent' | 'itemized';
  notes: string;
  reason: string;
  source: ReceiptSource;
  sampleImageKey?: 'fest_dinner' | 'auto_cab' | 'tech_supplies' | 'team_cafe';
  totalBox?: BoundingBox;
  taxBox?: BoundingBox;
  merchantBox?: BoundingBox;
  paymentMode: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PolicyRule {
  id: Category;
  ownerId: string;
  category: Category;
  capPaise: number;
  description: string;
  updatedAt?: unknown;
}

export interface SettlementTransfer {
  from: string;
  to: string;
  amountPaise: number;
}

export interface SettlementBatch {
  id: string;
  ownerId: string;
  title: string;
  receiptIds: string[];
  receiptCount: number;
  totalPaise: number;
  transfers: SettlementTransfer[];
  createdAt?: unknown;
}

export interface AuditEntry {
  id: string;
  ownerId: string;
  actionType: 'capture' | 'rag_edit' | 'policy_update' | 'settlement' | 'seed' | 'verify_fix';
  summary: string;
  affectedCount: number;
  undoPayload?: ReceiptUndoPatch[];
  undone?: boolean;
  createdAt?: unknown;
}

export interface ReceiptUndoPatch {
  id: string;
  previous: Partial<Pick<Receipt, 'category' | 'claimStatus' | 'participants' | 'policyStatus' | 'notes' | 'reason' | 'paidBy' | 'payers' | 'splitMode' | 'lineItems' | 'printedTotalPaise' | 'computedTotalPaise' | 'mathStatus'>>;
}

export interface ReceiptEditDiff {
  receiptId: string;
  receiptCode: string;
  merchant: string;
  dateIso: string;
  printedTotalPaise: number;
  changes: {
    field: 'category' | 'claimStatus' | 'participants' | 'policyStatus' | 'notes' | 'reason' | 'paidBy';
    label: string;
    before: string;
    after: string;
  }[];
  patch: Partial<Pick<Receipt, 'category' | 'claimStatus' | 'participants' | 'policyStatus' | 'notes' | 'reason' | 'paidBy' | 'payers' | 'splitMode' | 'lineItems'>>;
  previous: ReceiptUndoPatch['previous'];
}

export interface RagAggregate {
  count: number;
  totalPaise: number;
  taxPaise: number;
  overCapCount: number;
  mismatchCount: number;
  unsettledPaise: number;
  byCategory: { category: Category; count: number; totalPaise: number }[];
  byPerson: { person: string; sharePaise: number; paidPaise: number }[];
}

export interface RagScoredReceipt {
  id: string;
  score: number;
  matchReasons: string[];
}

export type UISpecComponent =
  | 'verify_card'
  | 'mismatch_card'
  | 'confirm_cap_card'
  | 'rag_answer_card'
  | 'batch_edit_preview'
  | 'settlement_card'
  | 'policy_confirm_card';

export interface RagCommandResponse {
  component: UISpecComponent;
  intent: 'search' | 'aggregate' | 'bulk_edit' | 'policy_update' | 'settle' | 'help';
  headline: string;
  explanation: string;
  retrievalMode: 'hybrid_embedding' | 'structured_lexical';
  appliedFilters: string[];
  matchedReceipts: RagScoredReceipt[];
  aggregate: RagAggregate;
  editDiffs?: ReceiptEditDiff[];
  editSummary?: string;
  policyChange?: {
    category: Category;
    beforeCapPaise: number;
    afterCapPaise: number;
  };
  transfers?: SettlementTransfer[];
  suggestedFollowups: string[];
}

export interface ExtractReceiptResponse {
  component: 'verify_card' | 'mismatch_card' | 'confirm_cap_card';
  receipt: Omit<Receipt, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>;
  issues: {
    kind: 'arithmetic_mismatch' | 'policy_over_cap' | 'low_clarity';
    title: string;
    detail: string;
    deltaPaise?: number;
    actions: { id: string; label: string }[];
  }[];
  intentSummary: string;
  splitBreakdown: { person: string; amountPaise: number }[];
}

export const FIELD_LIMITS = {
  idMax: 128,
  merchantMax: 120,
  cityMax: 60,
  notesMax: 400,
  reasonMax: 240,
  personMax: 40,
  participantsMax: 10,
  lineItemsMax: 12,
  itemDescMax: 120,
  receiptCodeMax: 24,
  paymentModeMax: 40,
  summaryMax: 240,
  titleMax: 100,
} as const;

export const ID_REGEX = '^[a-zA-Z0-9_\\-]+$';

export const DEFAULT_POLICY_CAPS: Record<Category, { capPaise: number; description: string }> = {
  Meals: { capPaise: 120000, description: 'Team lunches, dinners, snacks, and coffee runs' },
  Travel: { capPaise: 80000, description: 'Auto, cab, metro, and inter-venue transit' },
  Supplies: { capPaise: 250000, description: 'Hardware, cables, stationery, and event kits' },
  Stay: { capPaise: 400000, description: 'Hostel guest rooms and travel accommodation' },
  Client: { capPaise: 300000, description: 'Sponsor meetings, speaker meals, and hospitality' },
  Utilities: { capPaise: 200000, description: 'Printing, broadband, cloud, and shared bills' },
};

export const TEAM_MEMBERS = [
  'You',
  'Sayan',
  'Rupsa',
  'Arya',
  'Anirban',
  'Rishan',
  'Meera',
  'Kabir',
  'Babu',
] as const;

export const SAMPLE_PHOTO_DEFS: {
  key: 'fest_dinner' | 'auto_cab' | 'tech_supplies' | 'team_cafe';
  label: string;
  subtitle: string;
  suggestedVoice: string;
  imageUrl: string;
}[] = [
  {
    key: 'fest_dinner',
    label: 'Bengal Spice Kitchen',
    subtitle: 'Dinner · ₹1,452 · Over Meals cap',
    suggestedVoice: 'Claim the fest dinner, split with Sayan and Rishan',
    imageUrl: '/src/assets/images/receipt_fest_dinner_1797757407925.jpg',
  },
  {
    key: 'auto_cab',
    label: 'Metro Cab Services',
    subtitle: 'Travel · ₹180 · Salt Lake route',
    suggestedVoice: 'Put this cab fare from Jadavpur to Sector V under travel',
    imageUrl: '/src/assets/images/receipt_auto_cab_1797757409889.jpg',
  },
  {
    key: 'tech_supplies',
    label: 'Chandni Electronics Hub',
    subtitle: 'Supplies · ₹2,183 · GST 18%',
    suggestedVoice: 'Add this ESP32 hardware invoice under supplies, split with Arya and Anirban',
    imageUrl: '/src/assets/images/receipt_tech_supplies_1797757409539.jpg',
  },
  {
    key: 'team_cafe',
    label: 'Roast & Theory Cafe',
    subtitle: 'Client · ₹1,218 · Coffee meeting',
    suggestedVoice: 'Log this coffee bill under Meals and split equally with Rupsa',
    imageUrl: '/src/assets/images/receipt_team_cafe_1797757410630.jpg',
  },
];
