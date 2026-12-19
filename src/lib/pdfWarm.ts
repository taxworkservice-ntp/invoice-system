import { PRINT_LAYOUT_VERSION } from "../constants";
import { apiFetch } from "./api";

/** The copy types a document can be rendered as. */
export type WarmCopyType = "original" | "copy";

/** One cache variant to warm; matches the server's pdfVariant() key. */
export interface WarmPdfVariant {
  copyTypes: WarmCopyType[];
  /** 1 = interleave pages (default), 0 = each copy complete first. */
  interleave?: 0 | 1;
}

// Tier-1 PDF pre-warm: after a document is finalized, render its PDF in the
// background so the later download is a cache hit. Called fire-and-forget
// next to success toasts, before navigate() — warming runs while the user
// reads the success state.
//
// Professional guarantees (do not weaken these):
// - Silent by contract: never throws, never toasts, never blocks. A failed
//   warm degrades to today's behavior (one slow download, then cached).
// - Deduped: save-then-navigate flows would otherwise render the same doc
//   twice. In-flight + recently-warmed guards make repeats no-ops.
// - Variants match the handler keys: original, copy, and two-copy combined
//   variants keyed by copy order + interleave.
// - One background retry on failure (still silent, still bounded).

const WARM_TTL_MS = 5 * 60 * 1000;
const MAX_TRACKED = 500;
const WARM_RETRY_DELAY_MS = 2000;
const COPY_ORDER_STORAGE_KEY = "invoice-system.copy-order";
const INTERLEAVE_STORAGE_KEY = "invoice-system.interleave-copies";
const MAX_FINALIZE_VARIANTS = 4;

const warmedAt = new Map<string, number>();
const inFlight = new Set<string>();

function pruneWarmed(now: number) {
  if (warmedAt.size <= MAX_TRACKED) return;
  const cutoff = now - WARM_TTL_MS;
  for (const [id, at] of warmedAt) {
    if (at <= cutoff) warmedAt.delete(id);
    if (warmedAt.size > MAX_TRACKED) break;
  }
  if (warmedAt.size > MAX_TRACKED) warmedAt.clear();
}

export function normalizeWarmVariant(variant: WarmPdfVariant): {
  copyTypes: WarmCopyType[];
  interleave: 0 | 1;
} {
  const filtered = (variant.copyTypes || []).filter(
    (type): type is WarmCopyType => type === "original" || type === "copy",
  );
  const fallback: WarmCopyType[] = ["original"];
  const copyTypes: WarmCopyType[] = (filtered.length > 0 ? filtered : fallback).slice(0, 2);
  return {
    copyTypes,
    interleave: variant.interleave === 0 ? 0 : 1,
  };
}

/** Variant key matching server pdfVariant() — single copy ignores interleave. */
export function warmVariantKey(variant: WarmPdfVariant): string {
  const normalized = normalizeWarmVariant(variant);
  if (normalized.copyTypes.length === 1) return normalized.copyTypes[0];
  return `both-${normalized.copyTypes.join("-")}-il${normalized.interleave}`;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function requestWarm(
  documentId: string,
  variant: ReturnType<typeof normalizeWarmVariant>,
): Promise<void> {
  // warm:true asks the server to render + backfill the cache and reply with
  // JSON instead of shipping PDF bytes back to a caller that will discard them.
  await apiFetch<{ success: boolean; cached: boolean }>(
    `/api/documents/${encodeURIComponent(documentId)}/pdf`,
    {
      method: "POST",
      body: JSON.stringify({
        copyTypes: variant.copyTypes,
        interleave: variant.interleave,
        warm: true,
        layoutVersion: PRINT_LAYOUT_VERSION,
      }),
    },
  );
}

/** Warm one specific cache variant (deduped + one background retry). */
export function warmPdfVariant(
  documentId: string | null | undefined,
  variant: WarmPdfVariant,
): void {
  if (!documentId || typeof documentId !== "string") return;
  const normalized = normalizeWarmVariant(variant);
  const variantKey = warmVariantKey(normalized);
  const key = `${documentId}:${variantKey}`;
  const now = Date.now();
  if (inFlight.has(key)) return;
  const last = warmedAt.get(key);
  if (last !== undefined && now - last < WARM_TTL_MS) return;

  inFlight.add(key);
  void (async () => {
    try {
      try {
        await requestWarm(documentId, normalized);
      } catch {
        // One background retry: a transient 502/network blip shouldn't leave
        // the first download after finalize cold. Still silent.
        await delay(WARM_RETRY_DELAY_MS);
        await requestWarm(documentId, normalized);
      }
      pruneWarmed(Date.now());
      warmedAt.set(key, Date.now());
    } catch {
      // Silent: a failed warm only costs one slow download later.
    } finally {
      inFlight.delete(key);
    }
  })();
}

/** Warm several variants in parallel (each deduped independently). */
export function warmPdfVariants(
  documentId: string | null | undefined,
  variants: WarmPdfVariant[],
): void {
  for (const variant of variants) warmPdfVariant(documentId, variant);
}

/**
 * Warm the PDF cache for one document variant.
 *
 * The copy type matters: the original and the copy are separate cached
 * renders, so warming only the original leaves the "สำเนา" download cold.
 * Callers that always mean the original keep the one-argument form.
 */
export function warmPdfCache(
  documentId: string | null | undefined,
  copyType: WarmCopyType = "original",
): void {
  warmPdfVariant(documentId, { copyTypes: [copyType], interleave: 1 });
}

/**
 * The user's saved two-copy preference when it differs from the default
 * (original first, interleaved). Guarded so SSR or blocked storage never
 * throws; returns null when the default is already selected.
 */
function preferredCombinedVariant(): WarmPdfVariant | null {
  if (typeof window === "undefined") return null;
  try {
    const storage = window.localStorage;
    if (!storage) return null;
    const copyFirst = storage.getItem(COPY_ORDER_STORAGE_KEY) === "copy-first";
    const interleave: 0 | 1 = storage.getItem(INTERLEAVE_STORAGE_KEY) === "0" ? 0 : 1;
    if (!copyFirst && interleave === 1) return null;
    return {
      copyTypes: copyFirst ? ["copy", "original"] : ["original", "copy"],
      interleave,
    };
  } catch {
    return null;
  }
}

/**
 * Warm the variants a newly finalized document is most likely to be
 * downloaded as: original, copy, and the default combined two-copy PDF
 * ("both-original-copy-il1", the primary "2 ฉบับ รวมไฟล์เดียว" action). When
 * the browser has a non-default copy-order/interleave preference, warm that
 * combined variant too (at most four jobs total). Server-side warm renders
 * are low priority and skipped/queued when a real download is active or
 * waiting, and the client retries a skipped warm once in the background.
 */
export function warmPdfAfterFinalize(documentId: string | null | undefined): void {
  if (!documentId || typeof documentId !== "string") return;
  const variants: WarmPdfVariant[] = [
    { copyTypes: ["original"], interleave: 1 },
    { copyTypes: ["copy"], interleave: 1 },
    { copyTypes: ["original", "copy"], interleave: 1 },
  ];
  const preferred = preferredCombinedVariant();
  if (preferred) {
    const preferredKey = warmVariantKey(preferred);
    if (!variants.some((variant) => warmVariantKey(variant) === preferredKey)) {
      variants.push(preferred);
    }
  }
  warmPdfVariants(documentId, variants.slice(0, MAX_FINALIZE_VARIANTS));
}
