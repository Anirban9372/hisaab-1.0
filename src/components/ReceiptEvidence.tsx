import { useState } from 'react';
import { formatFullDate, formatINR } from '../shared/engine.ts';
import type { BoundingBox, Receipt } from '../shared/types.ts';
import { SAMPLE_PHOTO_DEFS } from '../shared/types.ts';

export type EvidenceHighlightTarget =
  | { kind: 'merchant' }
  | { kind: 'tax' }
  | { kind: 'total' }
  | { kind: 'item'; index: number }
  | null;

interface ReceiptEvidenceProps {
  receipt: Pick<
    Receipt,
    | 'receiptCode'
    | 'merchant'
    | 'city'
    | 'dateIso'
    | 'subtotalPaise'
    | 'taxPaise'
    | 'roundOffPaise'
    | 'printedTotalPaise'
    | 'computedTotalPaise'
    | 'mathStatus'
    | 'lineItems'
    | 'paymentMode'
    | 'sampleImageKey'
    | 'merchantBox'
    | 'taxBox'
    | 'totalBox'
  >;
  imageUrl?: string | null;
  highlight: EvidenceHighlightTarget;
  onHighlight?: (target: EvidenceHighlightTarget) => void;
}

function getBoxStyle(box?: BoundingBox) {
  if (!box) return null;
  return {
    top: `${(box.yMin / 1000) * 100}%`,
    left: `${(box.xMin / 1000) * 100}%`,
    height: `${Math.max(2, ((box.yMax - box.yMin) / 1000) * 100)}%`,
    width: `${Math.max(6, ((box.xMax - box.xMin) / 1000) * 100)}%`,
  };
}

export function ReceiptEvidence({ receipt, imageUrl, highlight, onHighlight }: ReceiptEvidenceProps) {
  const [imgFailed, setImgFailed] = useState(false);

  const resolvedPhotoUrl =
    imageUrl ||
    (receipt.sampleImageKey
      ? SAMPLE_PHOTO_DEFS.find((p) => p.key === receipt.sampleImageKey)?.imageUrl
      : undefined);

  const activeBox =
    highlight?.kind === 'merchant'
      ? receipt.merchantBox
      : highlight?.kind === 'tax'
      ? receipt.taxBox
      : highlight?.kind === 'total'
      ? receipt.totalBox
      : highlight?.kind === 'item'
      ? receipt.lineItems[highlight.index]?.box
      : undefined;

  const activeStyle = getBoxStyle(activeBox);

  if (resolvedPhotoUrl && !imgFailed) {
    return (
      <div className="relative rounded-md overflow-hidden bg-[#0C0D10] border border-[#232730]">
        <div className="relative w-full aspect-[3/4] max-h-[500px] flex items-center justify-center bg-[#0B0D10]">
          <img
            src={resolvedPhotoUrl}
            alt={`Receipt from ${receipt.merchant}`}
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-contain select-none"
          />

          {/* Subtle clickable bounding regions so users can tap directly on the receipt */}
          {receipt.merchantBox && getBoxStyle(receipt.merchantBox) && (
            <button
              type="button"
              aria-label="Highlight merchant"
              onClick={() => onHighlight?.(highlight?.kind === 'merchant' ? null : { kind: 'merchant' })}
              style={getBoxStyle(receipt.merchantBox)!}
              className={`absolute rounded transition-all duration-150 ${
                highlight?.kind === 'merchant'
                  ? 'border-2 border-[#F59E0B] bg-[#F59E0B]/20'
                  : 'border border-transparent hover:border-[#F59E0B]/50'
              }`}
            />
          )}

          {receipt.lineItems.map((item, idx) => {
            const st = getBoxStyle(item.box);
            if (!st) return null;
            const active = highlight?.kind === 'item' && highlight.index === idx;
            return (
              <button
                key={item.id}
                type="button"
                aria-label={`Highlight ${item.description}`}
                onClick={() => onHighlight?.(active ? null : { kind: 'item', index: idx })}
                style={st}
                className={`absolute rounded transition-all duration-150 ${
                  active
                    ? 'border-2 border-[#F59E0B] bg-[#F59E0B]/20'
                    : 'border border-transparent hover:border-[#F59E0B]/40'
                }`}
              />
            );
          })}

          {receipt.taxBox && getBoxStyle(receipt.taxBox) && (
            <button
              type="button"
              aria-label="Highlight tax region"
              onClick={() => onHighlight?.(highlight?.kind === 'tax' ? null : { kind: 'tax' })}
              style={getBoxStyle(receipt.taxBox)!}
              className={`absolute rounded transition-all duration-150 ${
                highlight?.kind === 'tax'
                  ? 'border-2 border-[#F59E0B] bg-[#F59E0B]/20'
                  : 'border border-transparent hover:border-[#F59E0B]/50'
              }`}
            />
          )}

          {receipt.totalBox && getBoxStyle(receipt.totalBox) && (
            <button
              type="button"
              aria-label="Highlight printed total"
              onClick={() => onHighlight?.(highlight?.kind === 'total' ? null : { kind: 'total' })}
              style={getBoxStyle(receipt.totalBox)!}
              className={`absolute rounded transition-all duration-150 ${
                highlight?.kind === 'total'
                  ? receipt.mathStatus === 'mismatch'
                    ? 'border-2 border-[#F43F5E] bg-[#F43F5E]/20'
                    : 'border-2 border-[#F59E0B] bg-[#F59E0B]/20'
                  : 'border border-transparent hover:border-[#F59E0B]/50'
              }`}
            />
          )}

          {/* Active coordinate label overlay (only when highlighting) */}
          {activeBox && activeStyle && (
            <div
              className="pointer-events-none absolute left-3 bottom-3 px-2.5 py-1 rounded-md bg-[#0D0F12]/90 border border-[#F59E0B]/50 text-[11px] font-mono tabular-nums text-[#F5F3EE]"
            >
              Region [{activeBox.yMin}, {activeBox.xMin}, {activeBox.yMax}, {activeBox.xMax}]
            </div>
          )}
        </div>
      </div>
    );
  }

  // Crisp paper-receipt slip fallback for all 100 synthetic vault receipts with interactive highlight rows
  return (
    <div className="rounded-md bg-[#EAE5DA] text-[#171717] p-6 font-mono border border-[#232730]">
      <div className="text-center pb-4 border-b border-dashed border-[#A8A29E]">
        <button
          type="button"
          onClick={() => onHighlight?.(highlight?.kind === 'merchant' ? null : { kind: 'merchant' })}
          className={`inline-block px-2 py-0.5 rounded transition-colors ${
            highlight?.kind === 'merchant' ? 'bg-[#F59E0B]/35 ring-2 ring-[#D97706]' : 'hover:bg-black/5'
          }`}
        >
          <p className="text-base font-semibold tracking-tight uppercase">{receipt.merchant}</p>
        </button>
        <p className="text-[11px] text-[#57534E] mt-1">
          {receipt.city} · {receipt.receiptCode}
        </p>
        <p className="text-[11px] text-[#57534E] mt-0.5">
          {formatFullDate(receipt.dateIso)} · Paid via {receipt.paymentMode}
        </p>
      </div>

      <div className="py-4 space-y-1.5 border-b border-dashed border-[#A8A29E]">
        {receipt.lineItems.map((item, idx) => {
          const active = highlight?.kind === 'item' && highlight.index === idx;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onHighlight?.(active ? null : { kind: 'item', index: idx })}
              className={`w-full flex items-baseline justify-between gap-4 text-left text-xs px-2 py-1 rounded transition-colors ${
                active ? 'bg-[#F59E0B]/35 ring-2 ring-[#D97706]' : 'hover:bg-black/5'
              }`}
            >
              <span className="truncate">{item.description}</span>
              <span className="tabular-nums shrink-0">{formatINR(item.amountPaise)}</span>
            </button>
          );
        })}
      </div>

      <div className="py-3 space-y-1 text-xs border-b border-dashed border-[#A8A29E]">
        <div className="flex justify-between px-2 text-[#44403C]">
          <span>Subtotal</span>
          <span className="tabular-nums">{formatINR(receipt.subtotalPaise)}</span>
        </div>
        <button
          type="button"
          onClick={() => onHighlight?.(highlight?.kind === 'tax' ? null : { kind: 'tax' })}
          className={`w-full flex justify-between px-2 py-1 rounded transition-colors ${
            highlight?.kind === 'tax' ? 'bg-[#F59E0B]/35 ring-2 ring-[#D97706]' : 'hover:bg-black/5 text-[#44403C]'
          }`}
        >
          <span>GST / Taxes</span>
          <span className="tabular-nums">{formatINR(receipt.taxPaise)}</span>
        </button>
        {receipt.roundOffPaise !== 0 && (
          <div className="flex justify-between px-2 text-[#44403C]">
            <span>Round off</span>
            <span className="tabular-nums">{formatINR(receipt.roundOffPaise)}</span>
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={() => onHighlight?.(highlight?.kind === 'total' ? null : { kind: 'total' })}
        className={`w-full flex items-baseline justify-between mt-3 px-2 py-2 rounded transition-colors ${
          highlight?.kind === 'total'
            ? receipt.mathStatus === 'mismatch'
              ? 'bg-[#F43F5E]/25 ring-2 ring-[#E11D48]'
              : 'bg-[#F59E0B]/35 ring-2 ring-[#D97706]'
            : 'hover:bg-black/5'
        }`}
      >
        <span className="text-sm font-semibold">TOTAL</span>
        <span className="text-base font-semibold tabular-nums">{formatINR(receipt.printedTotalPaise)}</span>
      </button>

      {receipt.mathStatus === 'mismatch' && (
        <p className="mt-2 px-2 text-[11px] text-[#BE123C]">
          Computed sum {formatINR(receipt.computedTotalPaise)} differs from printed total.
        </p>
      )}
    </div>
  );
}
