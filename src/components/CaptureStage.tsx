import { useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  Loader2,
  Mic,
  MicOff,
  RotateCcw,
  Upload,
} from 'lucide-react';
import {
  computeEqualSplit,
  evaluatePolicy,
  formatINR,
  verifyReceiptMath,
} from '../shared/engine.ts';
import {
  CATEGORIES,
  SAMPLE_PHOTO_DEFS,
  TEAM_MEMBERS,
  type Category,
  type ExtractReceiptResponse,
  type PolicyRule,
  type Receipt,
} from '../shared/types.ts';
import { ReceiptEvidence, type EvidenceHighlightTarget } from './ReceiptEvidence.tsx';

interface CaptureStageProps {
  policies: PolicyRule[];
  nextReceiptCode: string;
  onSaveReceipt: (
    receipt: Omit<Receipt, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>,
    summary: string,
  ) => Promise<void>;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  onresult: ((ev: { results: { 0: { 0: { transcript: string } } } }) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function getSpeechCtor(): (new () => SpeechRecognitionInstance) | null {
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionInstance;
    webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export function CaptureStage({ policies, nextReceiptCode, onSaveReceipt, onNotify }: CaptureStageProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);

  const [intentText, setIntentText] = useState('');
  const [listening, setListening] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [extraction, setExtraction] = useState<ExtractReceiptResponse | null>(null);
  const [draft, setDraft] = useState<Omit<Receipt, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'> | null>(null);
  const [highlight, setHighlight] = useState<EvidenceHighlightTarget>({ kind: 'total' });
  const [reasonPromptOpen, setReasonPromptOpen] = useState(false);
  const [reasonInput, setReasonInput] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const [splitCommand, setSplitCommand] = useState('');
  const [splitWarning, setSplitWarning] = useState('');
  const [splitPreview, setSplitPreview] = useState<{ payers?: Receipt['payers']; lineItems: Receipt['lineItems']; participants: string[]; splitMode?: Receipt['splitMode'] } | null>(null);

  const runSplitCommand = async () => {
    if (!draft || !splitCommand.trim()) return;
    setSplitWarning('');
    try {
      const response = await fetch('/api/receipts/split-command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ receipt: draft, transcript: splitCommand, activeUserLabel: 'You' }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not process split command.');
      setSplitPreview({
        payers: data.updatedPayers,
        lineItems: data.updatedLineItems,
        participants: data.updatedParticipants,
        splitMode: data.updatedSplitMode,
      });
      setSplitWarning((data.warnings || []).join(' ') || data.directAnswer || '');
    } catch (error) {
      setSplitWarning(error instanceof Error ? error.message : 'Could not process split command.');
    }
  };

  const runExtraction = async (
    base64: string,
    mimeType: string,
    spokenIntent: string,
    sampleKey?: 'fest_dinner' | 'auto_cab' | 'tech_supplies' | 'team_cafe',
    displayUrl?: string,
  ) => {
    setExtracting(true);
    setErrorMsg(null);
    setExtraction(null);
    setDraft(null);
    setReasonPromptOpen(false);
    setReasonInput('');
    if (displayUrl) setPreviewUrl(displayUrl);

    try {
      const res = await fetch('/api/receipts/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: base64,
          mimeType,
          intentText: spokenIntent,
          nextReceiptCode,
          policies: policies.map((p) => ({ category: p.category, capPaise: p.capPaise })),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Could not extract receipt data.');
      const result = json as ExtractReceiptResponse;
      setExtraction(result);
      setDraft({
        ...result.receipt,
        source: sampleKey ? ('sample' as const) : ('upload' as const),
        ...(sampleKey ? { sampleImageKey: sampleKey } : {}),
      });
      setHighlight(result.receipt.totalBox ? { kind: 'total' } : null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Receipt extraction failed.';
      setErrorMsg(msg);
      onNotify(msg, 'error');
    } finally {
      setExtracting(false);
    }
  };

  const handleFile = (file: File) => {
    if (!file.type.startsWith('image/')) {
      setErrorMsg('Please select a JPG, PNG, or WebP receipt photograph.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      void runExtraction(dataUrl, file.type || 'image/jpeg', intentText, undefined, dataUrl);
    };
    reader.readAsDataURL(file);
  };

  const handleSamplePhoto = async (sample: (typeof SAMPLE_PHOTO_DEFS)[number]) => {
    const activeIntent = intentText.trim() || sample.suggestedVoice;
    setIntentText(activeIntent);
    setExtracting(true);
    setErrorMsg(null);
    setPreviewUrl(sample.imageUrl);
    try {
      const imgRes = await fetch(sample.imageUrl);
      if (!imgRes.ok) throw new Error('Sample photo unavailable.');
      const blob = await imgRes.blob();
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read sample image.'));
        reader.readAsDataURL(blob);
      });
      await runExtraction(base64, blob.type || 'image/jpeg', activeIntent, sample.key, sample.imageUrl);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load sample receipt.';
      setErrorMsg(msg);
      setExtracting(false);
    }
  };

  const toggleVoice = () => {
    const Ctor = getSpeechCtor();
    if (!Ctor) {
      onNotify('Voice input is not supported in this browser. Type your sentence instead.', 'info');
      return;
    }
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }
    const rec = new Ctor();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.onresult = (ev) => {
      const transcript = ev.results?.[0]?.[0]?.transcript || '';
      if (transcript) {
        setIntentText((prev) => (prev ? `${prev} ${transcript}` : transcript));
      }
    };
    rec.onerror = () => {
      setListening(false);
      onNotify('Microphone unavailable. Type your instruction instead.', 'info');
    };
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  const applyCategoryChange = (category: Category) => {
    if (!draft) return;
    const pol = evaluatePolicy(category, draft.printedTotalPaise, policies, draft.policyStatus === 'waived');
    setDraft({ ...draft, category, policyStatus: pol.policyStatus });
  };

  const toggleParticipant = (person: string) => {
    if (!draft) return;
    const exists = draft.participants.includes(person);
    if (exists && draft.participants.length <= 1) return;
    const next = exists
      ? draft.participants.filter((p) => p !== person)
      : [...draft.participants, person].slice(0, 10);
    setDraft({ ...draft, participants: next });
  };

  const resolveIssueAction = (actionId: string) => {
    if (!draft) return;
    if (actionId === 'use_computed') {
      const math = verifyReceiptMath({
        lineItems: draft.lineItems,
        subtotalPaise: draft.subtotalPaise,
        taxPaise: draft.taxPaise,
        roundOffPaise: draft.roundOffPaise,
        printedTotalPaise: draft.computedTotalPaise,
      });
      const pol = evaluatePolicy(draft.category, draft.computedTotalPaise, policies, draft.policyStatus === 'waived');
      setDraft({
        ...draft,
        printedTotalPaise: draft.computedTotalPaise,
        mathStatus: math.mathStatus,
        policyStatus: pol.policyStatus,
      });
      onNotify('Total updated to verified computed sum.', 'success');
    } else if (actionId === 'keep_printed') {
      setDraft({
        ...draft,
        mathStatus: 'verified',
        reason: draft.reason || 'Confirmed printed total manually',
      });
    } else if (actionId === 'move_client') {
      applyCategoryChange('Client');
    } else if (actionId === 'split_excess') {
      const pol = evaluatePolicy(draft.category, draft.printedTotalPaise, policies, false);
      setDraft({
        ...draft,
        policyStatus: 'waived',
        reason: `Excess ${formatINR(pol.excessPaise)} split across ${draft.participants.length} people`,
      });
    } else if (actionId === 'waive_reason') {
      setReasonPromptOpen(true);
    }
  };

  const handleConfirmSave = async () => {
    if (!draft || saving) return;
    setSaving(true);
    try {
      await onSaveReceipt(
        draft,
        `Added ${draft.receiptCode} · ${draft.merchant} (${formatINR(draft.printedTotalPaise)}) under ${draft.category}.`,
      );
      setDraft(null);
      setExtraction(null);
      setPreviewUrl(null);
      setIntentText('');
      setReasonPromptOpen(false);
    } finally {
      setSaving(false);
    }
  };

  const currentPolicyEval = draft
    ? evaluatePolicy(draft.category, draft.printedTotalPaise, policies, draft.policyStatus === 'waived')
    : null;
  const currentSplit = draft ? computeEqualSplit(draft.printedTotalPaise, draft.participants) : [];

  return (
    <div className="space-y-9">
      {/* Grounded Editorial Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-[#232730] pb-5">
        <div className="space-y-1.5">
          <h1 className="text-3xl md:text-4xl font-bold tracking-tight text-[#F5F2EB]">
            Add a receipt
          </h1>
          <p className="text-sm text-[#A3A9B5] max-w-2xl">
            Drop a bill photo and say who shared it. Amounts are checked against the printed total before saving to your account.
          </p>
        </div>
        {draft && (
          <button
            type="button"
            onClick={() => {
              setDraft(null);
              setExtraction(null);
              setPreviewUrl(null);
              setErrorMsg(null);
            }}
            className="inline-flex items-center gap-2 text-xs font-medium text-[#A3A9B5] hover:text-[#F5F2EB] transition-colors self-start md:self-auto whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Start over
          </button>
        )}
      </div>

      {/* Flat Intent Bar */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 bg-[#13151A] border border-[#232730] focus-within:border-[#F59E0B] rounded-lg p-2 transition-colors">
        <button
          type="button"
          onClick={toggleVoice}
          aria-label={listening ? 'Stop voice input' : 'Speak instruction'}
          className={`inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-md text-xs font-medium transition-colors shrink-0 whitespace-nowrap ${
            listening
              ? 'bg-[#FB7185] text-[#0C0D10]'
              : 'text-[#F59E0B] hover:bg-[#1E222B]'
          }`}
        >
          {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
          {listening ? 'Listening' : 'Speak'}
        </button>

        <input
          type="text"
          value={intentText}
          onChange={(e) => setIntentText(e.target.value)}
          placeholder='e.g. "Claim the fest dinner, split with Sayan and Rishan"'
          className="flex-1 bg-transparent text-sm text-[#F5F2EB] placeholder:text-[#7C8492] focus:outline-none px-2 py-2"
        />

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) handleFile(f);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-md bg-[#F59E0B] text-[#0C0D10] text-xs font-semibold hover:bg-[#D97706] transition-colors shrink-0 whitespace-nowrap"
        >
          <Camera className="w-4 h-4" />
          Upload photo
        </button>
      </div>

      {errorMsg && (
        <div className="border-y border-[#FB7185]/40 py-3 text-sm text-[#FECDD3] flex items-center gap-2.5">
          <AlertTriangle className="w-4 h-4 shrink-0 text-[#FB7185]" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Stage Body */}
      {!draft && !extracting ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
          {/* Flat Architectural Dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragActive(false);
              const f = e.dataTransfer.files?.[0];
              if (f) handleFile(f);
            }}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click();
            }}
            className={`lg:col-span-5 rounded-lg border border-dashed px-8 py-14 flex flex-col items-center justify-center text-center cursor-pointer transition-colors ${
              dragActive
                ? 'border-[#F59E0B] bg-[#F59E0B]/5'
                : 'border-[#2E333E] hover:border-[#F59E0B]/60'
            }`}
          >
            <Upload className="w-6 h-6 text-[#F59E0B] mb-4" />
            <h2 className="text-base font-semibold text-[#F5F2EB]">Drop a receipt image</h2>
            <p className="text-xs text-[#A3A9B5] mt-2 max-w-[240px] leading-relaxed">
              JPG, PNG, or WebP. Printed bills and crumpled thermal receipts work best.
            </p>
          </div>

          {/* Sample Photographic Bills List */}
          <div className="lg:col-span-7 space-y-3">
            <div className="flex items-baseline justify-between border-b border-[#232730] pb-2.5">
              <h2 className="text-sm font-semibold text-[#F5F2EB]">Sample bills</h2>
              <span className="text-xs text-[#7C8492]">Select any photo to extract live</span>
            </div>
            <div className="divide-y divide-[#1A1D24]">
              {SAMPLE_PHOTO_DEFS.map((sample) => (
                <button
                  key={sample.key}
                  type="button"
                  onClick={() => void handleSamplePhoto(sample)}
                  className="group w-full py-3.5 flex items-center gap-4 text-left hover:bg-[#13151A] px-2 -mx-2 rounded-md transition-colors"
                >
                  <div className="w-12 h-16 rounded overflow-hidden bg-[#13151A] shrink-0">
                    <img
                      src={sample.imageUrl}
                      alt={sample.label}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-[#F5F2EB] group-hover:text-[#F59E0B] transition-colors truncate">
                      {sample.label}
                    </p>
                    <p className="text-xs text-[#7C8492] mt-0.5 truncate">{sample.subtitle}</p>
                  </div>
                  <span className="text-xs text-[#A3A9B5] group-hover:text-[#F5F2EB] whitespace-nowrap shrink-0">
                    Scan →
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : extracting ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
          <div className="lg:col-span-5 rounded-lg overflow-hidden bg-[#13151A] aspect-[3/4] max-h-[460px] flex items-center justify-center relative">
            {previewUrl && (
              <img src={previewUrl} alt="Reading receipt" className="w-full h-full object-contain opacity-35" />
            )}
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-[#0C0D10]/55">
              <Loader2 className="w-6 h-6 text-[#F59E0B] animate-spin" />
              <p className="text-sm text-[#F5F2EB]">Reading items and totals...</p>
            </div>
          </div>
          <div className="lg:col-span-7 space-y-4 pt-2 animate-pulse">
            <div className="h-8 w-56 bg-[#13151A] rounded" />
            <div className="h-4 w-72 bg-[#13151A] rounded" />
            <div className="h-44 bg-[#13151A] rounded-lg" />
          </div>
        </div>
      ) : draft && extraction ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
          <div className="lg:col-span-5 space-y-2.5">
            <ReceiptEvidence
              receipt={draft}
              imageUrl={previewUrl}
              highlight={highlight}
              onHighlight={setHighlight}
            />
            <p className="text-xs text-[#7C8492]">
              Select any line item, tax, or total to highlight where it was read.
            </p>
          </div>

          <div className="lg:col-span-7 space-y-6">
            {/* Merchant & Verified Total Header */}
            <div className="flex flex-wrap items-baseline justify-between gap-4 border-b border-[#232730] pb-4">
              <div>
                <button
                  type="button"
                  onClick={() => setHighlight({ kind: 'merchant' })}
                  className="text-2xl font-bold text-[#F5F2EB] hover:text-[#F59E0B] transition-colors text-left"
                >
                  {draft.merchant}
                </button>
                <p className="text-xs text-[#A3A9B5] mt-1">
                  {draft.receiptCode} · {draft.dateIso} · {draft.city} · {draft.paymentMode}
                </p>
              </div>
              <button type="button" onClick={() => setHighlight({ kind: 'total' })} className="text-right">
                <p className="text-2xl font-mono font-semibold tabular-nums text-[#F5F2EB] hover:text-[#F59E0B] transition-colors">
                  {formatINR(draft.printedTotalPaise)}
                </p>
                <p
                  className={`text-xs mt-0.5 ${
                    draft.mathStatus === 'verified' ? 'text-[#34D399]' : 'text-[#FB7185]'
                  }`}
                >
                  {draft.mathStatus === 'verified' ? 'Total matches line items' : 'Total mismatch'}
                </p>
              </button>
            </div>

            <div className="space-y-2 border-y border-[#232730] py-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const Ctor = getSpeechCtor();
                    if (!Ctor) { setSplitWarning('Voice input is not supported in this browser.'); return; }
                    const rec = new Ctor();
                    rec.lang = 'en-IN';
                    rec.interimResults = false;
                    rec.onresult = (ev) => setSplitCommand(ev.results?.[0]?.[0]?.transcript || '');
                    rec.start();
                  }}
                  className="text-[#F59E0B]"
                  aria-label="Speak split command"
                >
                  <Mic className="w-4 h-4" />
                </button>
                <input
                  value={splitCommand}
                  onChange={(event) => setSplitCommand(event.target.value)}
                  onKeyDown={(event) => { if (event.key === 'Enter') void runSplitCommand(); }}
                  placeholder="Sayan & Arya paid 70%, Anirban & Babu paid 30%"
                  className="min-w-0 flex-1 bg-transparent border-b border-[#232730] py-1 text-sm outline-none focus:border-[#F59E0B]"
                />
                <button type="button" onClick={() => void runSplitCommand()} className="text-xs text-[#F59E0B] underline underline-offset-4">Preview</button>
              </div>
              <p className="text-[11px] text-[#7C8492]">“Sayan didn’t eat the paneer tikka” · “Half pasta for me, full for Arya, 2 coffees for Sayan”</p>
              {splitWarning && <p className="text-xs text-[#F59E0B]">{splitWarning}</p>}
              {splitPreview && (
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setDraft((current) => current ? {
                        ...current,
                        payers: splitPreview.payers,
                        lineItems: splitPreview.lineItems,
                        participants: splitPreview.participants,
                        splitMode: splitPreview.splitMode,
                      } : current);
                      setSplitPreview(null);
                    }}
                    className="text-xs bg-[#F59E0B] text-[#0C0D10] px-2 py-1"
                  >
                    Apply split
                  </button>
                  <button type="button" onClick={() => setSplitPreview(null)} className="text-xs text-[#A3A9B5]">Undo preview</button>
                </div>
              )}
            </div>

            {/* Line Items Table */}
            <div className="divide-y divide-[#1A1D24] border-b border-[#232730]">
              {draft.lineItems.map((item, idx) => {
                const active = highlight?.kind === 'item' && highlight.index === idx;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setHighlight(active ? null : { kind: 'item', index: idx })}
                    className={`w-full flex items-center justify-between gap-4 py-2.5 px-2 -mx-2 rounded text-sm transition-colors ${
                      active ? 'bg-[#F59E0B]/12 text-[#F5F2EB]' : 'text-[#D1D5DB] hover:bg-[#13151A]'
                    }`}
                  >
                    <span className="truncate">{item.description}</span>
                    <span className="font-mono tabular-nums text-xs shrink-0">
                      {formatINR(item.amountPaise)}
                    </span>
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setHighlight({ kind: 'tax' })}
                className={`w-full flex items-center justify-between gap-4 py-2.5 px-2 -mx-2 rounded text-xs transition-colors ${
                  highlight?.kind === 'tax' ? 'bg-[#F59E0B]/12 text-[#F5F2EB]' : 'text-[#A3A9B5] hover:bg-[#13151A]'
                }`}
              >
                <span>
                  GST / Taxes {draft.roundOffPaise !== 0 ? `· Round off ${formatINR(draft.roundOffPaise)}` : ''}
                </span>
                <span className="font-mono tabular-nums">{formatINR(draft.taxPaise)}</span>
              </button>
            </div>

            {/* Category & Participants — Clean Underline Toggles (no pill soup!) */}
            <div className="space-y-4">
              <div className="space-y-2">
                <p className="text-xs text-[#7C8492]">Category</p>
                <div className="flex flex-wrap gap-x-5 gap-y-2 border-b border-[#232730] pb-2">
                  {CATEGORIES.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => applyCategoryChange(cat)}
                      className={`pb-1 text-xs font-medium border-b-2 transition-colors whitespace-nowrap ${
                        draft.category === cat
                          ? 'text-[#F59E0B] border-[#F59E0B]'
                          : 'text-[#A3A9B5] border-transparent hover:text-[#F5F2EB]'
                      }`}
                    >
                      {cat}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-xs text-[#7C8492]">Split equally with</p>
                <div className="flex flex-wrap gap-x-5 gap-y-2 border-b border-[#232730] pb-2">
                  {TEAM_MEMBERS.map((person) => {
                    const active = draft.participants.includes(person);
                    return (
                      <button
                        key={person}
                        type="button"
                        onClick={() => toggleParticipant(person)}
                        className={`pb-1 text-xs font-medium border-b-2 transition-colors whitespace-nowrap ${
                          active
                            ? 'text-[#F5F2EB] border-[#F5F2EB]'
                            : 'text-[#7C8492] border-transparent hover:text-[#D1D5DB]'
                        }`}
                      >
                        {person}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Decision Prompt — Only appears when a cap or math check fails */}
            {(draft.mathStatus === 'mismatch' || currentPolicyEval?.policyStatus === 'over_cap') && (
              <div className="border-y border-[#F59E0B]/45 py-4 space-y-3">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-[#F59E0B] shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm font-semibold text-[#F5F2EB]">
                      {draft.mathStatus === 'mismatch'
                        ? `Printed ${formatINR(draft.printedTotalPaise)} vs computed ${formatINR(draft.computedTotalPaise)}`
                        : `${draft.category} exceeds the ${formatINR(currentPolicyEval?.capPaise || 0, false)} cap by ${formatINR(currentPolicyEval?.excessPaise || 0)}`}
                    </p>
                    <p className="text-xs text-[#A3A9B5] mt-0.5">
                      Choose how to handle this before saving.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-4 pt-1">
                  {draft.mathStatus === 'mismatch' ? (
                    <>
                      <button
                        type="button"
                        onClick={() => resolveIssueAction('use_computed')}
                        className="px-3.5 py-2 rounded-md bg-[#F59E0B] text-[#0C0D10] text-xs font-semibold hover:bg-[#D97706] whitespace-nowrap"
                      >
                        Use {formatINR(draft.computedTotalPaise)}
                      </button>
                      <button
                        type="button"
                        onClick={() => resolveIssueAction('keep_printed')}
                        className="text-xs text-[#D1D5DB] hover:text-[#F5F2EB] underline underline-offset-4"
                      >
                        Keep printed total
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => resolveIssueAction('split_excess')}
                        className="px-3.5 py-2 rounded-md bg-[#F59E0B] text-[#0C0D10] text-xs font-semibold hover:bg-[#D97706] whitespace-nowrap"
                      >
                        Split excess equally
                      </button>
                      <button
                        type="button"
                        onClick={() => resolveIssueAction('waive_reason')}
                        className="text-xs text-[#D1D5DB] hover:text-[#F5F2EB] underline underline-offset-4"
                      >
                        Add reason & approve
                      </button>
                      <button
                        type="button"
                        onClick={() => resolveIssueAction('move_client')}
                        className="text-xs text-[#D1D5DB] hover:text-[#F5F2EB] underline underline-offset-4"
                      >
                        Move to Client
                      </button>
                    </>
                  )}
                </div>

                {reasonPromptOpen && (
                  <div className="flex items-center gap-2 pt-2">
                    <input
                      type="text"
                      value={reasonInput}
                      onChange={(e) => setReasonInput(e.target.value)}
                      placeholder="Short note (e.g. Judge dinner approved)"
                      className="flex-1 bg-[#13151A] border border-[#232730] rounded-md px-3 py-2 text-xs text-[#F5F2EB] focus:outline-none focus:border-[#F59E0B]"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setDraft({
                          ...draft,
                          policyStatus: 'waived',
                          reason: reasonInput.trim() || 'Approved exception',
                        });
                        setReasonPromptOpen(false);
                      }}
                      className="px-3.5 py-2 rounded-md bg-[#F59E0B] text-[#0C0D10] text-xs font-semibold whitespace-nowrap"
                    >
                      Approve
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Split Summary & Explicit Save */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-2">
              <div className="space-y-1">
                <p className="text-xs text-[#7C8492]">Exact split ({currentSplit.length} people)</p>
                <p className="font-mono text-xs tabular-nums text-[#F5F2EB]">
                  {currentSplit.map((s) => `${s.person} ${formatINR(s.amountPaise)}`).join(' · ')}
                </p>
                {draft.reason && <p className="text-xs text-[#34D399]">{draft.reason}</p>}
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleConfirmSave()}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-md bg-[#F59E0B] text-[#0C0D10] font-semibold text-xs hover:bg-[#D97706] disabled:opacity-50 transition-colors shrink-0 whitespace-nowrap"
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                {saving ? 'Saving...' : 'Save to account'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
