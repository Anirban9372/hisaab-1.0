# Hisaab Vault

**Show it. Say it. Settled.** — Zero-form voice & vision expense capture merged with a 100+ receipt hybrid RAG vault, deterministic paise math, and cloud persistence.

🔗 **Live:** https://hisaab-1-0-1.onrender.com/

---

## What it is

Hisaab Vault is an Indian expense ledger built around receipts, not spreadsheets. Snap a photo of a bill, speak who shared it, and the app:

1. **Reads the receipt** with Gemini vision — merchant, city, date, line items, taxes, total — complete with bounding-box evidence you can tap on.
2. **Verifies the math** deterministically in integer paise against the printed total, so you never trust model confidence alone.
3. **Checks policy caps** per category (Meals, Travel, Supplies, Stay, Client, Utilities) and flags over-cap bills before you save.
4. **Lets you search your entire vault in plain language** — "Show receipts over policy cap", "Who owes whom?", "Move all Starbucks receipts to Client" — with hybrid semantic + exact matching over 100+ bills.
5. **Computes minimum transfers** (n − 1) to settle up, with exact rupee/paise accounting and a permanent cleared-bill archive.

Everything is stored per-user in Firestore, every change is logged with an undo option, and amounts are handled in exact integer paise — no floating-point drift.

---

## Screenshots / What you can do

| Stage | What happens |
|-------|--------------|
| **Capture** | Upload or photograph a receipt, speak or type who it was with, verify totals, apply splits, save to your account. |
| **Vault** | Search 100+ receipts with natural language, run bulk edits (reclassify, waive caps, change status), update policy caps, settle up. |
| **Settlements** | See who owes whom, minimum-transfer plan, net balances, settle bills, browse cleared archive. |
| **Audit** | View spending caps, per-category steppers, full activity log with one-tap undo. |

---

## Tech stack

**Frontend**
- React 19 + TypeScript, Vite, Tailwind CSS 4
- Lucide React icons, Web Speech API for voice input
- Dark, flat architectural UI (obsidian / ivory / amber accents)

**Backend (Express, served by the same Vite dev/prod server)**
- `server.ts` — all API routes, receipt extraction, RAG command planner, split-command engine, health check

**AI**
- Google Gemini (`@google/genai`) — vision receipt extraction (`gemini-helium`), RAG query planning, query + receipt embeddings (`gemini-embedding-2`)

**Data / Auth**
- Firebase Auth (Google sign-in), Firestore (receipts, policies, settlements, audit logs)
- `firebase-applet-config.json` — Firebase project config

**Core engine (`src/shared/engine.ts`)**
- `toPaise` / `formatINR` — exact integer-paise money handling
- `verifyReceiptMath` — arithmetic gate (line items + tax + round off vs printed total)
- `evaluatePolicy` — per-category cap check
- `computeEqualSplit`, `computeReceiptShares`, `computeReceiptFunding`, `computeReceiptBalances` — split math
- `computeMinTransfers` — minimum n − 1 settlement transfers
- `computeReceiptAggregate` — rollups by category/person
- `receiptToRagText` — canonical text for hybrid RAG indexing

**Sample data (`src/data/sampleReceipts.ts`)**
- 100 deterministic, reproducible receipts (Sep–Dec 2026) across 14 merchant templates and 6 categories
- 4 featured receipts with real generated photos: Bengal Spice Kitchen, Metro Cab Services, Chandni Electronics Hub, Roast & Theory Cafe
- 5 intentional arithmetic mismatches so the Arithmetic Gate demonstrates real auditing

---

## Project structure

```
hisaab-1.0-main/
├── README.md
├── server.ts              # Express backend + API routes
├── index.html
├── vite.config.ts
├── tsconfig.json
├── package.json
├── bun.lock
├── .env.example           # Copy to .env and add GEMINI_API_KEY
├── firebase-applet-config.json
├── firestore.rules
├── firebase-blueprint.json
├── firebase-applet-config.json
├── metadata.json
├── eslint.config.js
├── .gitignore
├── public/
│   └── assets/
├── src/
│   ├── main.tsx
│   ├── App.tsx
│   ├── index.css
│   ├── components/
│   │   ├── CaptureStage.tsx        # Receipt upload + voice + extraction
│   │   ├── VaultStage.tsx          # RAG search, bulk edits, settlements
│   │   ├── SettleStage.tsx         # Minimum transfers + net balances
│   │   ├── AuditStage.tsx          # Policy caps + activity log
│   │   ├── ReceiptDrawer.tsx       # Receipt detail + item shares
│   │   ├── ReceiptEvidence.tsx     # Receipt image + bounding boxes
│   │   └── ErrorBoundary.tsx
│   ├── data/
│   │   └── sampleReceipts.ts       # 100 deterministic sample receipts
│   ├── lib/
│   │   ├── firebase.ts             # Firebase init + auth
│   │   └── firestoreStore.ts       # Vault CRUD, seeding, audit logs
│   └── shared/
│       ├── engine.ts               # Deterministic money + RAG engine
│       └── types.ts                # TypeScript types & constants
└── src/assets/                     # Sample receipt photos
```

---

## Getting started

### Prerequisites

- Node.js (v18+) or Bun
- A Gemini API key (Google AI Studio)

### Install & run locally

```bash
# 1. Enter the project folder
cd hisaab-1.0-main

# 2. Install dependencies
npm install
# or: bun install

# 3. Configure environment
cp .env.example .env
# Edit .env and set your GEMINI_API_KEY

# 4. Run the dev server (Express + Vite)
npm run dev
# or: bun run dev

# 5. Open http://localhost:3000
```

### Available scripts

| Script | What it does |
|--------|--------------|
| `npm run dev` | Start Express + Vite dev server on port 3000 |
| `npm run start` | Run the compiled production server (`node server.ts`) |
| `npm run build` | Vite production build (`dist/`) |
| `npm run preview` | Preview the production build locally |
| `npm run clean` | Remove `dist/` and compiled `server.js` |
| `npm run lint` | TypeScript type check (`tsc --noEmit`) |

---

## Configuration

Create a `.env` from `.env.example`:

```env
GEMINI_API_KEY="your_gemini_api_key_here"
APP_URL="http://localhost:3000"
```

- `GEMINI_API_KEY` — required for all Gemini calls (vision extraction, RAG planning, embeddings).
- `APP_URL` — used for self-referential links, OAuth callbacks, and API endpoints.

Firebase configuration comes from `firebase-applet-config.json` (Google Auth + Firestore).

---

## API routes

| Route | Method | Description |
|-------|--------|-------------|
| `/api/health` | GET | Health check + API key status |
| `/api/receipts/extract` | POST | Upload receipt image → Gemini vision extraction + arithmetic gate + policy check |
| `/api/receipts/split-command` | POST | Natural-language split instruction → deterministic split math |
| `/api/rag/index` | POST | Build semantic embedding index for a user's receipts |
| `/api/rag/command` | POST | Plain-language vault query / bulk edit / policy update / settlement |

---

## Key design decisions

- **Deterministic money math.** All currency is stored and computed in integer paise. The Arithmetic Gate recomputes line items + tax + round off and compares to the printed total — mismatches are surfaced for you to resolve, not silently ignored.
- **Hybrid RAG.** Receipts are embedded with `gemini-embedding-2` and re-ranked with lexical scoring. Structured filters (category, merchant, date range, amount, claim status) are applied deterministically before semantic scoring.
- **Minimum-transfer settlement.** `computeMinTransfers` produces at most n − 1 transfers to clear all open balances, tied back to source receipts.
- **Undoable audit log.** Every capture, edit, policy change, and settlement is logged with a before/after snapshot and a one-tap undo.
- **No floating point.** `formatINR` uses `Intl.NumberFormat('en-IN')` for crisp Indian grouping (₹1,452.00).

---

## Sample data

Run the app and seed your vault to get 100 receipts across:

- **Meals** — Swiggy, Zomato, Starbucks, Blinkit, Peter Cat, Third Wave Coffee
- **Travel** — Uber Auto, Metro Cab Services, Rapido
- **Supplies** — Chandni Electronics Hub, Amazon Business, Crossword Bookstore
- **Stay** — Treebo Trend
- **Client** — Peter Cat, Third Wave Coffee
- **Utilities** — Printo, JioFiber Broadband

Four receipts include real generated photos with bounding boxes you can tap to see exactly where each field was read.

---

## License

MIT. Built for tracking shared expenses with precision and transparency.

---

*Made with React, TypeScript, Gemini, and Firebase.* 🧾