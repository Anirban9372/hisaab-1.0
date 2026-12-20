import { evaluatePolicy, verifyReceiptMath } from '../shared/engine.ts';
import type { Category, ClaimStatus, LineItem, Receipt } from '../shared/types.ts';
import { DEFAULT_POLICY_CAPS } from '../shared/types.ts';

interface MerchantTemplate {
  merchant: string;
  city: string;
  category: Category;
  taxRateBps: number; // e.g., 500 = 5%, 1800 = 18%, 0 = 0%
  paymentModes: string[];
  items: { desc: string; minRupees: number; maxRupees: number }[];
  notesPool: string[];
}

const TEMPLATES: MerchantTemplate[] = [
  {
    merchant: 'Swiggy',
    city: 'Kolkata',
    category: 'Meals',
    taxRateBps: 500,
    paymentModes: ['UPI', 'Card'],
    items: [
      { desc: 'Veg Biryani Combo', minRupees: 220, maxRupees: 340 },
      { desc: 'Butter Chicken Bowl', minRupees: 280, maxRupees: 420 },
      { desc: 'Paneer Roll Pack', minRupees: 160, maxRupees: 290 },
      { desc: 'Garlic Naan & Dal', minRupees: 210, maxRupees: 360 },
      { desc: 'Cold Coffee Bottle', minRupees: 95, maxRupees: 150 },
    ],
    notesPool: ['Late-night hackathon sprint dinner', 'Hostel club planning dinner', 'Post-demo team meal', 'Weekend workshop lunch'],
  },
  {
    merchant: 'Zomato',
    city: 'Kolkata',
    category: 'Meals',
    taxRateBps: 500,
    paymentModes: ['UPI', 'Wallet'],
    items: [
      { desc: 'Tandoori Momos Plate', minRupees: 180, maxRupees: 260 },
      { desc: 'Margherita Pizza Large', minRupees: 390, maxRupees: 590 },
      { desc: 'Chicken Shawarma Box', minRupees: 210, maxRupees: 340 },
      { desc: 'Iced Lemon Tea Pitcher', minRupees: 140, maxRupees: 220 },
    ],
    notesPool: ['Fest rehearsal supper', 'Midnight coding delivery', 'Volunteer crew lunch', 'Design review order'],
  },
  {
    merchant: 'Starbucks',
    city: 'Kolkata',
    category: 'Meals',
    taxRateBps: 500,
    paymentModes: ['Card', 'UPI'],
    items: [
      { desc: 'Java Chip Frappuccino', minRupees: 360, maxRupees: 420 },
      { desc: 'Caffe Latte Grande', minRupees: 285, maxRupees: 330 },
      { desc: 'Smoked Chicken Croissant', minRupees: 260, maxRupees: 320 },
      { desc: 'Cold Brew Tall', minRupees: 270, maxRupees: 310 },
    ],
    notesPool: ['Sponsor pitch prep coffee', 'Morning sync coffee', 'Judge briefing refreshments', 'Client coffee catch-up'],
  },
  {
    merchant: 'Peter Cat',
    city: 'Park Street, Kolkata',
    category: 'Client',
    taxRateBps: 500,
    paymentModes: ['Card'],
    items: [
      { desc: 'Chelo Kebab Classic', minRupees: 680, maxRupees: 820 },
      { desc: 'Fish Meuniere', minRupees: 620, maxRupees: 740 },
      { desc: 'Fresh Lime Soda', minRupees: 140, maxRupees: 190 },
      { desc: 'Prawn Cocktail', minRupees: 490, maxRupees: 620 },
    ],
    notesPool: ['Annual fest sponsor lunch', 'Alumni mentor dinner', 'Keynote speaker hospitality', 'Partner onboarding dinner'],
  },
  {
    merchant: 'Uber Auto',
    city: 'Salt Lake, Kolkata',
    category: 'Travel',
    taxRateBps: 0,
    paymentModes: ['UPI', 'Cash'],
    items: [
      { desc: 'Base Auto Fare', minRupees: 45, maxRupees: 65 },
      { desc: 'Distance Charge', minRupees: 90, maxRupees: 280 },
      { desc: 'Peak Waiting Fee', minRupees: 15, maxRupees: 65 },
    ],
    notesPool: ['Late-night cab to Salt Lake', 'Campus to Sector V meetup', 'Return commute after pitch', 'Printing press pickup ride'],
  },
  {
    merchant: 'Metro Cab Services',
    city: 'Salt Lake, Kolkata',
    category: 'Travel',
    taxRateBps: 500,
    paymentModes: ['UPI', 'Card'],
    items: [
      { desc: 'City Sedan Base Fare', minRupees: 120, maxRupees: 180 },
      { desc: 'Airport / Highway Distance', minRupees: 240, maxRupees: 680 },
      { desc: 'Toll & Parking Fee', minRupees: 40, maxRupees: 120 },
    ],
    notesPool: ['Airport drop for guest speaker', 'Equipment transport to Salt Lake', 'Late-night return to hostel', 'Hardware market round trip'],
  },
  {
    merchant: 'Rapido',
    city: 'Jadavpur, Kolkata',
    category: 'Travel',
    taxRateBps: 0,
    paymentModes: ['UPI'],
    items: [
      { desc: 'Bike Taxi Ride', minRupees: 65, maxRupees: 145 },
      { desc: 'Surge Convenience', minRupees: 15, maxRupees: 40 },
    ],
    notesPool: ['Quick errand to stationery store', 'Station drop off', 'Fast commute to lab'],
  },
  {
    merchant: 'Chandni Electronics Hub',
    city: 'Kolkata',
    category: 'Supplies',
    taxRateBps: 1800,
    paymentModes: ['Card', 'UPI'],
    items: [
      { desc: 'ESP32 DevKit Board', minRupees: 340, maxRupees: 450 },
      { desc: 'USB-C Braided Cable', minRupees: 210, maxRupees: 320 },
      { desc: 'Raspberry Pi Power Adapter', minRupees: 620, maxRupees: 780 },
      { desc: 'Solderless Breadboard Kit', minRupees: 240, maxRupees: 390 },
      { desc: 'HDMI Capture Dongle', minRupees: 850, maxRupees: 1250 },
    ],
    notesPool: ['Prototype demo sensors', 'Stage display cables', 'Robotics club spare batch', 'Lab bench restock'],
  },
  {
    merchant: 'Amazon Business',
    city: 'Bengaluru',
    category: 'Supplies',
    taxRateBps: 1800,
    paymentModes: ['Card'],
    items: [
      { desc: 'Wireless Presenter Clicker', minRupees: 780, maxRupees: 1150 },
      { desc: 'Thermal Receipt Paper Rolls', minRupees: 420, maxRupees: 640 },
      { desc: 'Badge Lanyards Pack (50)', minRupees: 520, maxRupees: 760 },
      { desc: 'Extension Surge Strip', minRupees: 690, maxRupees: 990 },
    ],
    notesPool: ['Hackathon booth kit', 'Stage check-in materials', 'Hardware demo desk supplies'],
  },
  {
    merchant: 'Blinkit',
    city: 'Ballygunge, Kolkata',
    category: 'Meals',
    taxRateBps: 500,
    paymentModes: ['UPI'],
    items: [
      { desc: 'Red Bull Energy Pack', minRupees: 240, maxRupees: 480 },
      { desc: 'Potato Chips & Dip', minRupees: 120, maxRupees: 220 },
      { desc: 'Instant Noodles Crate', minRupees: 180, maxRupees: 280 },
      { desc: 'Mineral Water Case', minRupees: 110, maxRupees: 180 },
    ],
    notesPool: ['Overnight hackathon snacks', 'Common room pantry refill', 'Crew hydration stock'],
  },
  {
    merchant: 'Third Wave Coffee',
    city: 'Park Street, Kolkata',
    category: 'Client',
    taxRateBps: 500,
    paymentModes: ['Card', 'UPI'],
    items: [
      { desc: 'Pour Over Single Origin', minRupees: 260, maxRupees: 340 },
      { desc: 'Sea Salt Mocha', minRupees: 290, maxRupees: 360 },
      { desc: 'Sourdough Toastie', minRupees: 310, maxRupees: 420 },
    ],
    notesPool: ['VC feedback session', 'Design mentor coffee', 'Partner scoping meeting'],
  },
  {
    merchant: 'Treebo Trend',
    city: 'Salt Lake, Kolkata',
    category: 'Stay',
    taxRateBps: 1200,
    paymentModes: ['Card'],
    items: [
      { desc: 'Executive Twin Room (1 Night)', minRupees: 2100, maxRupees: 3400 },
      { desc: 'Early Check-in Charge', minRupees: 450, maxRupees: 950 },
      { desc: 'Buffet Breakfast Add-on', minRupees: 320, maxRupees: 520 },
    ],
    notesPool: ['Outstation judge stay', 'Visiting team lodging', 'Inter-college finals hotel'],
  },
  {
    merchant: 'Printo',
    city: 'Salt Lake, Kolkata',
    category: 'Utilities',
    taxRateBps: 1800,
    paymentModes: ['UPI', 'Card'],
    items: [
      { desc: 'Standee Banner 6x3 ft', minRupees: 950, maxRupees: 1450 },
      { desc: 'Glossy Event Posters (20)', minRupees: 420, maxRupees: 680 },
      { desc: 'Laminated ID Cards Set', minRupees: 320, maxRupees: 540 },
    ],
    notesPool: ['Stage signage printing', 'Participant kit cards', 'Sponsor booth backdrop'],
  },
  {
    merchant: 'JioFiber Broadband',
    city: 'Kolkata',
    category: 'Utilities',
    taxRateBps: 1800,
    paymentModes: ['UPI'],
    items: [
      { desc: '300 Mbps Monthly Plan', minRupees: 1499, maxRupees: 1499 },
      { desc: 'Static IP Add-on', minRupees: 299, maxRupees: 599 },
    ],
    notesPool: ['Club room high-speed internet', 'Demo live-stream backup line'],
  },
  {
    merchant: 'Crossword Bookstore',
    city: 'Elgin Road, Kolkata',
    category: 'Supplies',
    taxRateBps: 0,
    paymentModes: ['Card', 'UPI'],
    items: [
      { desc: 'Dot-Grid Notebooks (3)', minRupees: 450, maxRupees: 690 },
      { desc: 'Whiteboard Markers Pack', minRupees: 260, maxRupees: 390 },
      { desc: 'Prize Gift Voucher', minRupees: 1000, maxRupees: 1500 },
    ],
    notesPool: ['Workshop ideation kits', 'Runner-up team prize voucher', 'Brainstorm markers'],
  },
];

const PEOPLE = ['You', 'Sayan', 'Rupsa', 'Arya', 'Anirban', 'Rishan', 'Meera', 'Kabir'];

// Deterministic Mulberry32 PRNG so the 100 sample receipts are stable and reproducible
function mulberry32(seed: number): () => number {
  let t = seed;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function buildLineBoxes(count: number): {
  merchantBox: { yMin: number; xMin: number; yMax: number; xMax: number };
  itemBoxes: { yMin: number; xMin: number; yMax: number; xMax: number }[];
  taxBox: { yMin: number; xMin: number; yMax: number; xMax: number };
  totalBox: { yMin: number; xMin: number; yMax: number; xMax: number };
} {
  const startY = 340;
  const rowH = Math.min(72, Math.floor(260 / Math.max(count, 1)));
  const itemBoxes = Array.from({ length: count }, (_, i) => ({
    yMin: startY + i * rowH,
    xMin: 120,
    yMax: startY + (i + 1) * rowH - 6,
    xMax: 880,
  }));
  const afterItems = startY + count * rowH + 24;
  return {
    merchantBox: { yMin: 90, xMin: 140, yMax: 210, xMax: 860 },
    itemBoxes,
    taxBox: { yMin: afterItems, xMin: 120, yMax: afterItems + 76, xMax: 880 },
    totalBox: { yMin: afterItems + 94, xMin: 120, yMax: afterItems + 165, xMax: 880 },
  };
}

export function generate100SampleReceipts(ownerId: string): Omit<Receipt, 'createdAt' | 'updatedAt'>[] {
  const rand = mulberry32(20261220);
  const receipts: Omit<Receipt, 'createdAt' | 'updatedAt'>[] = [];

  // First 4 receipts match our high-resolution generated receipt photos verbatim!
  const featured: Omit<Receipt, 'createdAt' | 'updatedAt'>[] = [
    {
      id: 'rcpt-r001',
      ownerId,
      receiptCode: 'R001',
      merchant: 'Bengal Spice Kitchen',
      city: 'Park Street, Kolkata',
      category: 'Meals',
      dateIso: '2026-10-18',
      currency: 'INR',
      subtotalPaise: 138000,
      taxPaise: 6900,
      roundOffPaise: 300,
      printedTotalPaise: 145200,
      computedTotalPaise: 145200,
      mathStatus: 'verified',
      policyStatus: 'over_cap',
      claimStatus: 'pending',
      paidBy: 'You',
      participants: ['You', 'Sayan', 'Rishan'],
      lineItems: [
        { id: 'i1', description: 'Chicken Biryani x2', quantity: 2, amountPaise: 64000, box: { yMin: 405, xMin: 245, yMax: 432, xMax: 780 } },
        { id: 'i2', description: 'Paneer Tikka Masala', quantity: 1, amountPaise: 38000, box: { yMin: 432, xMin: 245, yMax: 458, xMax: 780 } },
        { id: 'i3', description: 'Butter Naan x4', quantity: 4, amountPaise: 24000, box: { yMin: 456, xMin: 245, yMax: 482, xMax: 780 } },
        { id: 'i4', description: 'Masala Chai x3', quantity: 3, amountPaise: 12000, box: { yMin: 480, xMin: 245, yMax: 506, xMax: 780 } },
      ],
      notes: 'Fest committee dinner on Park Street',
      reason: '',
      source: 'sample',
      sampleImageKey: 'fest_dinner',
      merchantBox: { yMin: 140, xMin: 260, yMax: 245, xMax: 750 },
      taxBox: { yMin: 545, xMin: 245, yMax: 615, xMax: 780 },
      totalBox: { yMin: 648, xMin: 245, yMax: 705, xMax: 780 },
      paymentMode: 'Cash',
    },
    {
      id: 'rcpt-r002',
      ownerId,
      receiptCode: 'R002',
      merchant: 'Metro Cab Services',
      city: 'Salt Lake, Kolkata',
      category: 'Travel',
      dateIso: '2026-10-19',
      currency: 'INR',
      subtotalPaise: 18000,
      taxPaise: 0,
      roundOffPaise: 0,
      printedTotalPaise: 18000,
      computedTotalPaise: 18000,
      mathStatus: 'verified',
      policyStatus: 'ok',
      claimStatus: 'pending',
      paidBy: 'Sayan',
      participants: ['You', 'Sayan'],
      lineItems: [
        { id: 'i1', description: 'Base Fare', quantity: 1, amountPaise: 5000, box: { yMin: 425, xMin: 260, yMax: 455, xMax: 750 } },
        { id: 'i2', description: 'Distance: 14.2 km', quantity: 1, amountPaise: 11800, box: { yMin: 455, xMin: 260, yMax: 488, xMax: 750 } },
        { id: 'i3', description: 'Waiting Time', quantity: 1, amountPaise: 1200, box: { yMin: 512, xMin: 260, yMax: 542, xMax: 750 } },
      ],
      notes: 'Jadavpur to Sector V Salt Lake ride',
      reason: '',
      source: 'sample',
      sampleImageKey: 'auto_cab',
      merchantBox: { yMin: 230, xMin: 260, yMax: 300, xMax: 750 },
      taxBox: { yMin: 488, xMin: 260, yMax: 518, xMax: 750 },
      totalBox: { yMin: 565, xMin: 255, yMax: 618, xMax: 755 },
      paymentMode: 'UPI',
    },
    {
      id: 'rcpt-r003',
      ownerId,
      receiptCode: 'R003',
      merchant: 'Chandni Electronics Hub',
      city: 'Kolkata',
      category: 'Supplies',
      dateIso: '2026-11-04',
      currency: 'INR',
      subtotalPaise: 185000,
      taxPaise: 33300,
      roundOffPaise: 0,
      printedTotalPaise: 218300,
      computedTotalPaise: 218300,
      mathStatus: 'verified',
      policyStatus: 'ok',
      claimStatus: 'claimed',
      paidBy: 'Arya',
      participants: ['You', 'Arya', 'Anirban'],
      lineItems: [
        { id: 'i1', description: 'ESP32 Dev Module x3', quantity: 3, amountPaise: 105000, box: { yMin: 382, xMin: 250, yMax: 432, xMax: 775 } },
        { id: 'i2', description: 'USB-C Data Cable x2', quantity: 2, amountPaise: 48000, box: { yMin: 432, xMin: 250, yMax: 482, xMax: 775 } },
        { id: 'i3', description: 'Solderless Breadboard x2', quantity: 2, amountPaise: 32000, box: { yMin: 480, xMin: 250, yMax: 530, xMax: 775 } },
      ],
      notes: 'Hackathon prototype microcontroller & cable kit',
      reason: '',
      source: 'sample',
      sampleImageKey: 'tech_supplies',
      merchantBox: { yMin: 135, xMin: 255, yMax: 205, xMax: 755 },
      taxBox: { yMin: 560, xMin: 245, yMax: 642, xMax: 775 },
      totalBox: { yMin: 645, xMin: 245, yMax: 690, xMax: 775 },
      paymentMode: 'Cash',
    },
    {
      id: 'rcpt-r004',
      ownerId,
      receiptCode: 'R004',
      merchant: 'Roast and Theory Cafe',
      city: 'Ballygunge, Kolkata',
      category: 'Meals',
      dateIso: '2026-11-12',
      currency: 'INR',
      subtotalPaise: 116000,
      taxPaise: 5800,
      roundOffPaise: 0,
      printedTotalPaise: 121800,
      computedTotalPaise: 121800,
      mathStatus: 'verified',
      policyStatus: 'over_cap',
      claimStatus: 'pending',
      paidBy: 'Rupsa',
      participants: ['You', 'Rupsa', 'Sayan'],
      lineItems: [
        { id: 'i1', description: 'Iced Cold Brew x2', quantity: 2, amountPaise: 44000, box: { yMin: 428, xMin: 295, yMax: 472, xMax: 725 } },
        { id: 'i2', description: 'Oat Flat White x2', quantity: 2, amountPaise: 38000, box: { yMin: 472, xMin: 295, yMax: 515, xMax: 725 } },
        { id: 'i3', description: 'Butter Croissant x2', quantity: 2, amountPaise: 34000, box: { yMin: 512, xMin: 295, yMax: 555, xMax: 725 } },
      ],
      notes: 'Sponsor pitch coffee & croissants at Ballygunge',
      reason: '',
      source: 'sample',
      sampleImageKey: 'team_cafe',
      merchantBox: { yMin: 200, xMin: 295, yMax: 248, xMax: 725 },
      taxBox: { yMin: 585, xMin: 295, yMax: 645, xMax: 725 },
      totalBox: { yMin: 658, xMin: 295, yMax: 706, xMax: 725 },
      paymentMode: 'Card',
    },
  ];

  receipts.push(...featured);

  // Remaining 96 deterministic synthetic receipts (R005 - R100) across Sep-Dec 2026
  const months = [
    { y: 2026, m: 9, days: 30 },
    { y: 2026, m: 10, days: 31 },
    { y: 2026, m: 11, days: 30 },
    { y: 2026, m: 12, days: 19 },
  ];

  for (let i = 5; i <= 100; i++) {
    const tpl = TEMPLATES[Math.floor(rand() * TEMPLATES.length)];
    const monthPick = months[Math.floor(rand() * months.length)];
    const day = 1 + Math.floor(rand() * monthPick.days);
    const dateIso = `${monthPick.y}-${String(monthPick.m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

    const itemCount = Math.min(tpl.items.length, 2 + Math.floor(rand() * 2));
    const shuffled = [...tpl.items].sort(() => rand() - 0.5).slice(0, itemCount);
    const boxes = buildLineBoxes(itemCount);

    const lineItems: LineItem[] = shuffled.map((it, idx) => {
      const qty = tpl.category === 'Meals' && rand() > 0.55 ? 2 : 1;
      const unitRupees = Math.round(it.minRupees + rand() * (it.maxRupees - it.minRupees));
      const amountPaise = unitRupees * qty * 100;
      return {
        id: `li-${i}-${idx}`,
        description: qty > 1 ? `${it.desc} x${qty}` : it.desc,
        quantity: qty,
        amountPaise,
        box: boxes.itemBoxes[idx],
      };
    });

    const subtotalPaise = lineItems.reduce((s, x) => s + x.amountPaise, 0);
    const taxPaise = Math.round((subtotalPaise * tpl.taxRateBps) / 10000);
    const exactTotal = subtotalPaise + taxPaise;

    // Inject 5 intentional arithmetic mismatches so the Arithmetic Gate proves real auditing!
    const isIntentionalMismatch = i === 14 || i === 29 || i === 47 || i === 68 || i === 89;
    const mismatchDeltaPaise = isIntentionalMismatch ? (i % 2 === 0 ? 4500 : -2000) : 0;
    const printedTotalPaise = exactTotal + mismatchDeltaPaise;

    const mathCheck = verifyReceiptMath({
      lineItems,
      subtotalPaise,
      taxPaise,
      roundOffPaise: 0,
      printedTotalPaise,
    });

    const paidBy = PEOPLE[Math.floor(rand() * PEOPLE.length)];
    const splitCount = 1 + Math.floor(rand() * 4);
    const participants = Array.from(
      new Set([paidBy, 'You', ...[...PEOPLE].sort(() => rand() - 0.5).slice(0, splitCount)]),
    ).slice(0, 6);

    // Deterministic policy evaluation against default caps
    const policy = evaluatePolicy(tpl.category, printedTotalPaise, null, false);
    // Keep a few over-cap bills already waived for realistic variety
    const finalPolicyStatus =
      policy.policyStatus === 'over_cap' && rand() > 0.72 ? 'waived' : policy.policyStatus;

    let claimStatus: ClaimStatus;
    const statusRoll = rand();
    if (monthPick.m === 9 && statusRoll > 0.25) claimStatus = 'settled';
    else if (statusRoll > 0.72) claimStatus = 'settled';
    else if (statusRoll > 0.45) claimStatus = 'claimed';
    else if (statusRoll > 0.15) claimStatus = 'pending';
    else claimStatus = 'draft';

    const code = `R${String(i).padStart(3, '0')}`;
    const note = tpl.notesPool[Math.floor(rand() * tpl.notesPool.length)];
    const paymentMode = tpl.paymentModes[Math.floor(rand() * tpl.paymentModes.length)];

    receipts.push({
      id: `rcpt-${code.toLowerCase()}`,
      ownerId,
      receiptCode: code,
      merchant: tpl.merchant,
      city: tpl.city,
      category: tpl.category,
      dateIso,
      currency: 'INR',
      subtotalPaise,
      taxPaise,
      roundOffPaise: 0,
      printedTotalPaise,
      computedTotalPaise: mathCheck.computedTotalPaise,
      mathStatus: mathCheck.mathStatus,
      policyStatus: finalPolicyStatus,
      claimStatus,
      paidBy,
      participants,
      lineItems,
      notes: isIntentionalMismatch
        ? `${note} (OCR total discrepancy flagged)`
        : note,
      reason:
        finalPolicyStatus === 'waived'
          ? `Approved by treasurer above ${Math.round(DEFAULT_POLICY_CAPS[tpl.category].capPaise / 100)} cap`
          : '',
      source: 'sample',
      merchantBox: boxes.merchantBox,
      taxBox: boxes.taxBox,
      totalBox: boxes.totalBox,
      paymentMode,
    });
  }

  return receipts;
}
