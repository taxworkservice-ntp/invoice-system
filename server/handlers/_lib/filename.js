/**
 * Server mirror of `src/lib/download/filename.ts`.
 *
 * The client names the file it saves (the preview reads the bytes, not the
 * response headers), and the server sends the same name in
 * `Content-Disposition` and stores it with the cached render. Keeping the two
 * implementations identical means a direct API link and an in-app download
 * never disagree. Change both files together.
 */

const MAX_DOC_NUMBER = 40;
const MAX_CUSTOMER_CODE = 24;
const MAX_CUSTOMER_NAME = 28;
const MAX_STEM = 120;

// Windows refuses these device names as a file stem (with or without an
// extension), so a doc number or customer code that matches gets a leading
// underscore.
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

function truncate(value, max) {
  const chars = Array.from(value);
  return chars.length > max ? chars.slice(0, max).join("") : value;
}

function truncateAtWordBoundary(value, max) {
  const chars = Array.from(value);
  if (chars.length <= max) return value;
  if (chars[max] === "-") return chars.slice(0, max).join("");

  const cut = chars.slice(0, max).join("");
  const boundary = cut.lastIndexOf("-");
  const minBoundary = Math.floor(max / 2);
  return (boundary >= minBoundary ? cut.slice(0, boundary) : cut).replace(/[-.\s]+$/g, "");
}

/** Remove legal-entity words from a customer name used in a filename. */
export function stripCustomerLegalWords(name) {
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

/** Turn arbitrary text into one filesystem-safe path segment (Thai kept). */
export function sanitizeFilenameSegment(value, max = MAX_CUSTOMER_CODE, options = {}) {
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

function normalizeIssueDate(value) {
  if (typeof value !== "string") return "";
  const match = value.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : "";
}

function bangkokToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
}

export function variantSuffix(variant) {
  if (variant === "copy") return "สำเนา";
  if (variant === "both") return "2ฉบับ";
  return "";
}

function documentBaseName(input = {}) {
  const doc = sanitizeFilenameSegment(input.docNumber, MAX_DOC_NUMBER) || "doc";
  const customer =
    sanitizeFilenameSegment(input.customerCode, MAX_CUSTOMER_CODE) ||
    sanitizeFilenameSegment(stripCustomerLegalWords(input.customerName), MAX_CUSTOMER_NAME, {
      wordBoundary: true,
    });
  const date = normalizeIssueDate(input.issueDate) || input.today || bangkokToday();

  const parts = [doc];
  if (customer) parts.push(customer);
  parts.push(date);
  return truncate(parts.join("_"), MAX_STEM).replace(/[-.\s]+$/g, "");
}

/** `<doc>_<customer>_<date>[_variant].pdf` — the name of one document PDF. */
export function documentPdfFilename(input = {}) {
  const stem = documentBaseName(input);
  const suffix = variantSuffix(input.variant);
  return `${suffix ? `${stem}_${suffix}` : stem}.pdf`;
}

/** `<doc>_<customer>_<date>_2ฉบับ.zip` — the "both copies, two files" archive. */
export function documentZipFilename(input = {}) {
  return `${documentBaseName(input)}_${variantSuffix("both")}.zip`;
}
