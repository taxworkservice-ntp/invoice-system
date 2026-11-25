/**
 * Document export filenames — the single source of truth for every PDF/ZIP the
 * app writes (print preview, Download Center, bulk export).
 *
 * Scheme (identity-based, never mutable data):
 *
 *   <doc_number>_<customer>_<issue_date>[_variant].pdf
 *
 * - doc_number: sanitized (filesystem-hostile characters become "-", Thai kept)
 * - customer:   `customers.code`, else the customer name with legal-entity
 *               words removed (`บริษัท … จำกัด` → the trading name), else
 *               omitted
 * - issue_date: YYYY-MM-DD (Asia/Bangkok today when the document has none)
 * - variant:    only for a non-canonical output — `_สำเนา` (copy) or
 *               `_2ฉบับ` (both copies in one file/archive). The plain original
 *               keeps no suffix so it reads as the canonical file.
 *
 * The seller's own company name and any amount are deliberately absent: the
 * company is constant across a workspace (and already printed on the page),
 * and amounts are mutable. Keep this file in step with
 * `server/handlers/_lib/filename.js` — the server sends the same name in its
 * `Content-Disposition` header and cache metadata.
 */

import { localTodayString } from "../devDate";

export type DocumentCopyVariant = "original" | "copy" | "both";

export interface DocumentPdfNameInput {
  docNumber?: string | null;
  customerCode?: string | null;
  customerName?: string | null;
  issueDate?: string | null;
  variant?: DocumentCopyVariant;
  /** Override for deterministic tests; defaults to Asia/Bangkok today. */
  today?: string;
}

const MAX_DOC_NUMBER = 40;
const MAX_CUSTOMER_CODE = 24;
const MAX_CUSTOMER_NAME = 28;
const MAX_STEM = 120;

// Windows refuses these device names as a file stem (with or without an
// extension), so a doc number or customer code that happens to match gets a
// leading underscore.
const RESERVED_DEVICE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

// Legal-entity wrappers around a customer's trading name. Thai names put the
// form at both ends (`บริษัท … จำกัด`, `หจก. …`); English names put it at the
// end (`… Co., Ltd.`). Only the edges are stripped, and only when they are a
// whole token — `บริษัท จำกัดความฝัน จำกัด` keeps its middle `จำกัด`.
const THAI_LEADING_ENTITY =
  /^(?:บริษัทมหาชนจำกัด|บริษัท|ห้างหุ้นส่วนจำกัด|ห้างหุ้นส่วนสามัญ|ห้างหุ้นส่วน|หจก\.?|บจก\.?|บมจ\.?|ร้าน)\s*/;
const EN_LEADING_ENTITY =
  /^(?:public\s+company\s+limited|company\s+limited|co\.?,?\s*ltd\.?|co\.?,?\s*limited)\s+/i;
const THAI_TRAILING_ENTITY = /\s*(?:จำกัด\s*\(?\s*มหาชน\s*\)?|จำกัด|จก\.?)\s*$/;
const EN_TRAILING_ENTITY =
  /(?:^|[\s,]+)(?:public\s+company\s+limited|company\s+limited|co\.?,?\s*ltd\.?|co\.?,?\s*limited|incorporated|corporation|limited|ltd\.?|inc\.?|corp\.?|llc|plc|co\.?)\.?\s*$/i;

function truncate(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length > max ? chars.slice(0, max).join("") : value;
}

/**
 * Cut at the last word boundary when the text exceeds `max`.
 *
 * A hard cut lands mid-word (`…-เอ็น`); trimming to the previous `-` keeps a
 * readable segment, but only when that leaves a substantial prefix — otherwise
 * a short first word would win over the rest of the name.
 */
function truncateAtWordBoundary(value: string, max: number): string {
  const chars = Array.from(value);
  if (chars.length <= max) return value;
  // The cut already falls before a separator, so the prefix is a whole word.
  if (chars[max] === "-") return chars.slice(0, max).join("");

  const cut = chars.slice(0, max).join("");
  const boundary = cut.lastIndexOf("-");
  const minBoundary = Math.floor(max / 2);
  return (boundary >= minBoundary ? cut.slice(0, boundary) : cut).replace(/[-.\s]+$/g, "");
}

/** Remove legal-entity words from a customer name used in a filename. */
export function stripCustomerLegalWords(name: string | null | undefined): string {
  if (typeof name !== "string") return "";
  let value = name.replace(/\s+/g, " ").trim();
  if (!value) return "";

  for (let pass = 0; pass < 3; pass += 1) {
    const next = value
      .replace(THAI_LEADING_ENTITY, "")
      .replace(EN_LEADING_ENTITY, "")
      .replace(THAI_TRAILING_ENTITY, "")
      .replace(EN_TRAILING_ENTITY, "")
      .trim();
    if (next === value) break;
    value = next;
  }

  return value.replace(/^[\s.,()-]+|[\s.,()-]+$/g, "").trim();
}

export interface SanitizeFilenameOptions {
  /** Trim to the previous word boundary instead of a mid-word hard cut. */
  wordBoundary?: boolean;
}

/**
 * Turn arbitrary text into one filesystem-safe path segment.
 *
 * Hostile characters become "-" rather than disappearing, so a slash-formatted
 * document number (`INV/2569/11/0001`) keeps its shape (`INV-2569-11-0001`)
 * instead of collapsing into an unreadable `INV2569110001`.
 */
export function sanitizeFilenameSegment(
  value: string | null | undefined,
  max = MAX_CUSTOMER_CODE,
  options: SanitizeFilenameOptions = {},
): string {
  const raw = typeof value === "string" ? value : "";
  if (!raw) return "";

  let result = raw
    .normalize("NFC")
    .replace(/\p{Cc}/gu, "")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");

  result = (
    options.wordBoundary ? truncateAtWordBoundary(result, max) : truncate(result, max)
  ).replace(/[-.]+$/g, "");
  if (!result) return "";
  if (RESERVED_DEVICE_NAME.test(result)) result = `_${result}`;
  return result;
}

/** ISO date part (`YYYY-MM-DD`) of an issue date; empty when unusable. */
export function normalizeIssueDate(value: string | null | undefined): string {
  if (typeof value !== "string") return "";
  const match = value.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : "";
}

export function variantSuffix(variant: DocumentCopyVariant | undefined): string {
  if (variant === "copy") return "สำเนา";
  if (variant === "both") return "2ฉบับ";
  return "";
}

function documentBaseName(input: DocumentPdfNameInput): string {
  const doc = sanitizeFilenameSegment(input.docNumber, MAX_DOC_NUMBER) || "doc";
  const customer =
    sanitizeFilenameSegment(input.customerCode, MAX_CUSTOMER_CODE) ||
    sanitizeFilenameSegment(stripCustomerLegalWords(input.customerName), MAX_CUSTOMER_NAME, {
      wordBoundary: true,
    });
  const date = normalizeIssueDate(input.issueDate) || input.today || localTodayString();

  const parts = [doc];
  if (customer) parts.push(customer);
  parts.push(date);

  // A name is path-safe on its own, but the whole stem still needs a cap so the
  // variant suffix and extension never push it past the filesystem limit.
  return truncate(parts.join("_"), MAX_STEM).replace(/[-.\s]+$/g, "");
}

/** `<doc>_<customer>_<date>[_variant].pdf` — the name of one document PDF. */
export function documentPdfFilename(input: DocumentPdfNameInput): string {
  const stem = documentBaseName(input);
  const suffix = variantSuffix(input.variant);
  return `${suffix ? `${stem}_${suffix}` : stem}.pdf`;
}

/** `<doc>_<customer>_<date>_2ฉบับ.zip` — the "both copies, two files" archive. */
export function documentZipFilename(input: DocumentPdfNameInput): string {
  return `${documentBaseName(input)}_${variantSuffix("both")}.zip`;
}
