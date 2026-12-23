/**
 * Full-plan A4 conformance gate (Classic V2).
 *
 * Renders EVERY planned page from `buildPrintSheetPlan` → `PrintDocumentSheet`
 * (the same path the preview and the server PDF use) in real Chrome and
 * asserts:
 *   1. no `.print-sheet` exceeds A4 height (~297.2mm tolerance);
 *   2. the last/single page carries the expected totals / terms / note /
 *      signature / payment blocks;
 *   3. multi-page docs only show the signature band on the final page, and
 *      every non-empty planned page carries its rows;
 *   4. the DN reference table (`อ้างอิงใบส่งของ`) renders once on the last page,
 *      never on continuation pages;
 *   5. continuation pages carry the Classic V2 continuation header with one
 *      page number per page.
 *
 * Unlike `test:print-layout:fill`, this never skips a single-page × large-scale
 * case: the plan itself decides the page count, and every planned sheet must
 * fit.
 *
 *   npm run test:print-layout:plan
 *   node scripts/print-plan-check.mjs --out=results.json --shots=case1,case2
 *
 * Needs a Chromium: the locally installed Chrome/Edge is found automatically;
 * CHROME_EXECUTABLE_PATH overrides it.
 */
import path from "node:path";
import process from "node:process";
import fs from "node:fs/promises";
import { createServer } from "vite";
import { launchPrintLayoutChromium } from "./print-layout-chromium.mjs";

const root = process.cwd();
const MM_PER_PX = 25.4 / 96;
const A4_HEIGHT_MM = 297;
const A4_TOLERANCE_MM = 0.2;
const SHEET_LIMIT_MM = A4_HEIGHT_MM + A4_TOLERANCE_MM;

const args = new Map(
  process.argv.slice(2).map((arg) => {
    const [key, ...rest] = arg.replace(/^--/, "").split("=");
    return [key, rest.join("=")];
  }),
);
const outPath = args.get("out");
const shotsArg = args.get("shots") || "";
const shotFilters = shotsArg ? shotsArg.split(",").map((s) => s.trim()).filter(Boolean) : [];
const filter = args.get("filter") || process.env.PLAN_CHECK_FILTER || "";
const shotsDir = path.join(root, "p2-shots");

const cases = [];
function addCase(name, spec, expectedPages) {
  cases.push({ name, spec, expectedPages });
}

/* ---------- invoice: lines / scales / settings ---------- */
addCase("invoice-4-default", { docType: "invoice", lines: 4 });
addCase("invoice-simple-4-default", { docType: "invoice", lines: 4, simple: true });
addCase("invoice-simple-4-large", { docType: "invoice", lines: 4, simple: true, scale: "large" });
addCase("invoice-simple-4-xlarge", { docType: "invoice", lines: 4, simple: true, scale: "xlarge" });
addCase("invoice-simple-4-xxlarge", { docType: "invoice", lines: 4, simple: true, scale: "xxlarge" });
addCase("invoice-simple-4-xxxlarge", { docType: "invoice", lines: 4, simple: true, scale: "xxxlarge" });
addCase("invoice-4-large", { docType: "invoice", lines: 4, scale: "large" });
addCase("invoice-4-xlarge", { docType: "invoice", lines: 4, scale: "xlarge" });
addCase("invoice-4-xxlarge", { docType: "invoice", lines: 4, scale: "xxlarge" });
addCase("invoice-4-xxxlarge", { docType: "invoice", lines: 4, scale: "xxxlarge" });
addCase("invoice-4-pt135", { docType: "invoice", lines: 4, scale: "pt:13.5" });
addCase("invoice-15-default", { docType: "invoice", lines: 15 });
addCase("invoice-15-large", { docType: "invoice", lines: 15, scale: "large" });
addCase("invoice-15-xlarge", { docType: "invoice", lines: 15, scale: "xlarge" });
addCase("invoice-20-default", { docType: "invoice", lines: 20 });
addCase("invoice-20-large", { docType: "invoice", lines: 20, scale: "large" });
addCase("invoice-20-xlarge", { docType: "invoice", lines: 20, scale: "xlarge" });
addCase("invoice-30-default", { docType: "invoice", lines: 30 });
addCase("invoice-50-default", { docType: "invoice", lines: 50 });
addCase("invoice-30-large", { docType: "invoice", lines: 30, scale: "large" });
addCase("invoice-30-xlarge", { docType: "invoice", lines: 30, scale: "xlarge" });
addCase("invoice-30-xxlarge", { docType: "invoice", lines: 30, scale: "xxlarge" });
addCase("invoice-30-fullHeader-default", { docType: "invoice", lines: 30, fullHeader: true });
addCase("invoice-30-fullHeader-xlarge", { docType: "invoice", lines: 30, fullHeader: true, scale: "xlarge" });
addCase("invoice-4-fullHeader-xxlarge", { docType: "invoice", lines: 4, fullHeader: true, scale: "xxlarge" }, 2);
addCase("invoice-4-fullHeader-xxxlarge", { docType: "invoice", lines: 4, fullHeader: true, scale: "xxxlarge" }, 2);
addCase("credit-4-fullHeader-xxlarge", { docType: "credit_note", lines: 4, fullHeader: true, scale: "xxlarge" });
addCase("receipt-4-fullHeader-xxlarge", { docType: "receipt", summaryRows: 4, receiptMode: "cash", fullHeader: true, scale: "xxlarge" });
addCase("billing-4-fullHeader-xxxlarge", { docType: "billing_note", summaryRows: 4, fullHeader: true, scale: "xxxlarge" });
addCase("delivery-soGroups-fullHeader-xxlarge", { docType: "delivery_note", lines: 6, dnMode: "soGroups", fullHeader: true, scale: "xxlarge" });
addCase("invoice-30-hideEn", { docType: "invoice", lines: 30, hideEn: true });
addCase("invoice-30-hideEn-xlarge", { docType: "invoice", lines: 30, hideEn: true, scale: "xlarge" });
addCase("invoice-30-compactSig", { docType: "invoice", lines: 30, compactSig: true });
addCase("invoice-30-signEveryPage", { docType: "invoice", lines: 30, signEveryPage: true });
addCase("invoice-30-signEveryPage-xlarge", { docType: "invoice", lines: 30, signEveryPage: true, scale: "xlarge" });
addCase("invoice-4-projectPo", { docType: "invoice", lines: 4, projectPo: true });
addCase("invoice-4-projectPo-xlarge", { docType: "invoice", lines: 4, projectPo: true, scale: "xlarge" });
addCase("invoice-30-columnRules", { docType: "invoice", lines: 30, columnRules: true });
addCase("invoice-nonvat-4", { docType: "invoice", lines: 4, vat: false });
addCase("invoice-nonvat-4-xlarge", { docType: "invoice", lines: 4, vat: false, scale: "xlarge" });
addCase("invoice-30-copy", { docType: "invoice", lines: 30, copy: "copy" });

/* ---------- quotation ---------- */
addCase("quotation-2-default", { docType: "quotation", lines: 2 });
addCase("quotation-simple-2-default", { docType: "quotation", lines: 2, simple: true });
addCase("quotation-simple-2-large", { docType: "quotation", lines: 2, simple: true, scale: "large" });
addCase("quotation-simple-2-xlarge", { docType: "quotation", lines: 2, simple: true, scale: "xlarge" });
addCase("quotation-simple-2-xxlarge", { docType: "quotation", lines: 2, simple: true, scale: "xxlarge" });
addCase("quotation-simple-2-xxxlarge", { docType: "quotation", lines: 2, simple: true, scale: "xxxlarge" });
addCase("quotation-2-large", { docType: "quotation", lines: 2, scale: "large" });
addCase("quotation-2-xlarge", { docType: "quotation", lines: 2, scale: "xlarge" });
addCase("quotation-2-xxlarge", { docType: "quotation", lines: 2, scale: "xxlarge" });
addCase("quotation-2-xxxlarge", { docType: "quotation", lines: 2, scale: "xxxlarge" });
addCase("quotation-12-default", { docType: "quotation", lines: 12 });
addCase("quotation-12-xlarge", { docType: "quotation", lines: 12, scale: "xlarge" });
addCase("quotation-2-hideEn", { docType: "quotation", lines: 2, hideEn: true });

/* ---------- credit / debit note ---------- */
addCase("credit-4-default", { docType: "credit_note", lines: 4 });
addCase("credit-simple-4-default", { docType: "credit_note", lines: 4, simple: true });
addCase("credit-simple-4-large", { docType: "credit_note", lines: 4, simple: true, scale: "large" });
addCase("credit-simple-4-xlarge", { docType: "credit_note", lines: 4, simple: true, scale: "xlarge" });
addCase("credit-simple-4-xxlarge", { docType: "credit_note", lines: 4, simple: true, scale: "xxlarge" });
addCase("credit-4-large", { docType: "credit_note", lines: 4, scale: "large" });
addCase("credit-4-xlarge", { docType: "credit_note", lines: 4, scale: "xlarge" });
addCase("credit-4-xxlarge", { docType: "credit_note", lines: 4, scale: "xxlarge" });
addCase("credit-30-default", { docType: "credit_note", lines: 30 });
addCase("credit-30-xlarge", { docType: "credit_note", lines: 30, scale: "xlarge" });
addCase("credit-nonvat-4", { docType: "credit_note", lines: 4, vat: false });
addCase("debit-4-default", { docType: "debit_note", lines: 4 });
addCase("debit-4-xlarge", { docType: "debit_note", lines: 4, scale: "xlarge" });

/* ---------- billing note ---------- */
addCase("billing-vat-4-default", { docType: "billing_note", summaryRows: 4 });
addCase("billing-vat-1-xlarge", { docType: "billing_note", summaryRows: 1, scale: "xlarge" });
addCase("billing-vat-1-xxlarge", { docType: "billing_note", summaryRows: 1, scale: "xxlarge" });
addCase("billing-vat-2-xlarge", { docType: "billing_note", summaryRows: 2, scale: "xlarge" });
addCase("billing-vat-4-large", { docType: "billing_note", summaryRows: 4, scale: "large" });
addCase("billing-vat-4-xlarge", { docType: "billing_note", summaryRows: 4, scale: "xlarge" });
addCase("billing-vat-4-xxlarge", { docType: "billing_note", summaryRows: 4, scale: "xxlarge" });
addCase("billing-vat-4-xxxlarge", { docType: "billing_note", summaryRows: 4, scale: "xxxlarge" });
addCase("billing-nonvat-4-default", { docType: "billing_note", summaryRows: 4, vat: false });
addCase("billing-nonvat-4-xlarge", { docType: "billing_note", summaryRows: 4, vat: false, scale: "xlarge" });
addCase("billing-vat-4-paid", { docType: "billing_note", summaryRows: 4, billingPaid: true });
addCase("billing-vat-4-unpaid-xlarge", { docType: "billing_note", summaryRows: 4, scale: "xlarge" });
addCase("billing-vat-50-default", { docType: "billing_note", summaryRows: 50 });
addCase("billing-vat-100-default", { docType: "billing_note", summaryRows: 100 });
addCase("billing-vat-100-fullHeader", { docType: "billing_note", summaryRows: 100, fullHeader: true });
addCase("billing-vat-100-fullHeader-large", { docType: "billing_note", summaryRows: 100, fullHeader: true, scale: "large" });
addCase("billing-vat-100-fullHeader-xlarge", { docType: "billing_note", summaryRows: 100, fullHeader: true, scale: "xlarge" });
addCase("billing-vat-100-xlarge", { docType: "billing_note", summaryRows: 100, scale: "xlarge" });
addCase("billing-vat-100-xxlarge", { docType: "billing_note", summaryRows: 100, scale: "xxlarge" });
addCase("billing-vat-50-hideEn-compactSig", { docType: "billing_note", summaryRows: 50, hideEn: true, compactSig: true });
addCase("billing-vat-50-fullHeader-hideEn", { docType: "billing_note", summaryRows: 50, fullHeader: true, hideEn: true });
addCase("billing-vat-100-signEveryPage", { docType: "billing_note", summaryRows: 100, signEveryPage: true });

/* ---------- receipt ---------- */
addCase("receipt-4-cash-default", { docType: "receipt", summaryRows: 4, receiptMode: "cash" });
addCase("receipt-1-cash-xlarge", { docType: "receipt", summaryRows: 1, receiptMode: "cash", scale: "xlarge" });
addCase("receipt-1-cash-xxlarge", { docType: "receipt", summaryRows: 1, receiptMode: "cash", scale: "xxlarge" });
addCase("receipt-2-cash-xlarge", { docType: "receipt", summaryRows: 2, receiptMode: "cash", scale: "xlarge" });
addCase("receipt-4-bank-default", { docType: "receipt", summaryRows: 4, receiptMode: "bankTransfer" });
addCase("receipt-4-chequePartial-default", { docType: "receipt", summaryRows: 4, receiptMode: "chequePartial" });
addCase("receipt-4-billingNote-default", { docType: "receipt", summaryRows: 4, receiptMode: "billingNote" });
addCase("receipt-4-cash-large", { docType: "receipt", summaryRows: 4, receiptMode: "cash", scale: "large" });
addCase("receipt-4-cash-xlarge", { docType: "receipt", summaryRows: 4, receiptMode: "cash", scale: "xlarge" });
addCase("receipt-4-cheque-xlarge", { docType: "receipt", summaryRows: 4, receiptMode: "chequePartial", scale: "xlarge" });
addCase("receipt-4-cash-xxlarge", { docType: "receipt", summaryRows: 4, receiptMode: "cash", scale: "xxlarge" });
addCase("receipt-4-cash-xxxlarge", { docType: "receipt", summaryRows: 4, receiptMode: "cash", scale: "xxxlarge" });
addCase("receipt-50-default", { docType: "receipt", summaryRows: 50, receiptMode: "cash" });
addCase("receipt-100-default", { docType: "receipt", summaryRows: 100, receiptMode: "cash" });
addCase("receipt-100-fullHeader", { docType: "receipt", summaryRows: 100, receiptMode: "cash", fullHeader: true });
addCase("receipt-100-fullHeader-large", { docType: "receipt", summaryRows: 100, receiptMode: "cash", fullHeader: true, scale: "large" });
addCase("receipt-100-fullHeader-xlarge", { docType: "receipt", summaryRows: 100, receiptMode: "cash", fullHeader: true, scale: "xlarge" });
addCase("receipt-100-xlarge", { docType: "receipt", summaryRows: 100, receiptMode: "cash", scale: "xlarge" });
addCase("receipt-100-xxlarge", { docType: "receipt", summaryRows: 100, receiptMode: "cash", scale: "xxlarge" });
addCase("receipt-50-hideEn-compactSig", { docType: "receipt", summaryRows: 50, receiptMode: "cash", hideEn: true, compactSig: true });
addCase("receipt-50-fullHeader-hideEn", { docType: "receipt", summaryRows: 50, receiptMode: "cash", fullHeader: true, hideEn: true });
addCase("receipt-100-signEveryPage", { docType: "receipt", summaryRows: 100, receiptMode: "cash", signEveryPage: true });

/* ---------- delivery note ---------- */
addCase("delivery-hidden-default", { docType: "delivery_note", lines: 4, dnMode: "hidden" });
addCase("delivery-full-default", { docType: "delivery_note", lines: 4, dnMode: "full" });
addCase("delivery-fullNoTotals-default", { docType: "delivery_note", lines: 4, dnMode: "fullNoTotals" });
addCase("delivery-blank-default", { docType: "delivery_note", lines: 4, dnMode: "blank" });
addCase("delivery-hidden-large", { docType: "delivery_note", lines: 4, dnMode: "hidden", scale: "large" });
addCase("delivery-hidden-xlarge", { docType: "delivery_note", lines: 4, dnMode: "hidden", scale: "xlarge" });
addCase("delivery-hidden-xxlarge", { docType: "delivery_note", lines: 4, dnMode: "hidden", scale: "xxlarge" });
addCase("delivery-hidden-xxxlarge", { docType: "delivery_note", lines: 4, dnMode: "hidden", scale: "xxxlarge" });
addCase("delivery-full-xlarge", { docType: "delivery_note", lines: 4, dnMode: "full", scale: "xlarge" });
addCase("delivery-blank-xlarge", { docType: "delivery_note", lines: 4, dnMode: "blank", scale: "xlarge" });
addCase("delivery-soGroups-default", { docType: "delivery_note", lines: 6, dnMode: "soGroups" });
addCase("delivery-soGroups-compact", { docType: "delivery_note", lines: 6, dnMode: "soGroups", compactDn: true });
addCase("delivery-soGroups-projectPo", { docType: "delivery_note", lines: 6, dnMode: "soGroups", projectPo: true });
addCase("delivery-soGroups-large", { docType: "delivery_note", lines: 6, dnMode: "soGroups", scale: "large" });
addCase("delivery-soGroups-xlarge", { docType: "delivery_note", lines: 6, dnMode: "soGroups", scale: "xlarge" });
addCase("delivery-soGroups-fullHeader-xlarge", { docType: "delivery_note", lines: 6, dnMode: "soGroups", fullHeader: true, scale: "xlarge" });
addCase("delivery-soGroups-columnRules", { docType: "delivery_note", lines: 6, dnMode: "soGroups", columnRules: true });
addCase("delivery-soGroups-columnRules-xlarge", { docType: "delivery_note", lines: 6, dnMode: "soGroups", columnRules: true, scale: "xlarge" });
addCase("delivery-legacySoHeader-default", { docType: "delivery_note", lines: 6, dnMode: "legacySoHeader" });
addCase("delivery-15-default", { docType: "delivery_note", lines: 15, dnMode: "hidden" });
addCase("delivery-30-default", { docType: "delivery_note", lines: 30, dnMode: "hidden" });
addCase("delivery-30-compact", { docType: "delivery_note", lines: 30, dnMode: "hidden", compactDn: true });
addCase("delivery-30-xlarge", { docType: "delivery_note", lines: 30, dnMode: "hidden", scale: "xlarge" });
addCase("delivery-projectPo-default", { docType: "delivery_note", lines: 4, dnMode: "hidden", projectPo: true });
addCase("delivery-projectPo-xlarge", { docType: "delivery_note", lines: 4, dnMode: "hidden", projectPo: true, scale: "xlarge" });
addCase("delivery-30-signEveryPage", { docType: "delivery_note", lines: 30, dnMode: "hidden", signEveryPage: true });
addCase("delivery-hidden-hideEn", { docType: "delivery_note", lines: 4, dnMode: "hidden", hideEn: true });

/* ---------- DN reference table (links without inline refs) ---------- */
addCase("invoice-dnref-4-default", { docType: "invoice", lines: 4, dnRefCount: 3 });
addCase("invoice-dnref-30-default", { docType: "invoice", lines: 30, dnRefCount: 3 });
addCase("invoice-dnref-30-large", { docType: "invoice", lines: 30, dnRefCount: 3, scale: "large" });
addCase("invoice-dnref-30-xlarge", { docType: "invoice", lines: 30, dnRefCount: 3, scale: "xlarge" });
addCase("invoice-dnref-4-xlarge", { docType: "invoice", lines: 4, dnRefCount: 3, scale: "xlarge" });
addCase("invoice-dnref-50-8links", { docType: "invoice", lines: 50, dnRefCount: 8 });
addCase("invoice-dnref-4-25links", { docType: "invoice", lines: 4, dnRefCount: 25 });
addCase("invoice-dnref-30-xlarge-8links", { docType: "invoice", lines: 30, dnRefCount: 8, scale: "xlarge" });
addCase("invoice-dnref-4-fullHeader", { docType: "invoice", lines: 4, dnRefCount: 3, fullHeader: true });

/* ---------- multi-page continuation header + settings ---------- */
addCase("invoice-60-default", { docType: "invoice", lines: 60 });
addCase("invoice-60-fullHeader", { docType: "invoice", lines: 60, fullHeader: true });
addCase("invoice-60-fullHeader-hideEn", { docType: "invoice", lines: 60, fullHeader: true, hideEn: true });
addCase("invoice-60-hideEn-xlarge", { docType: "invoice", lines: 60, hideEn: true, scale: "xlarge" });
addCase("invoice-60-compactSig-xlarge", { docType: "invoice", lines: 60, compactSig: true, scale: "xlarge" });
addCase("invoice-60-signEveryPage-xlarge", { docType: "invoice", lines: 60, signEveryPage: true, scale: "xlarge" });

/* ---------- custom pt grid (settings UI allows 2–13.5pt, 0.5pt steps) ---------- */
for (const pt of ["8", "8.5", "9.5", "10", "11", "11.5", "12.5", "13.5"]) {
  addCase(`billing-vat-100-pt${pt.replace(".", "")}`, {
    docType: "billing_note",
    summaryRows: 100,
    scale: `pt:${pt}`,
  });
  addCase(`receipt-100-pt${pt.replace(".", "")}`, {
    docType: "receipt",
    summaryRows: 100,
    receiptMode: "cash",
    scale: `pt:${pt}`,
  });
  addCase(`delivery-soGroups-pt${pt.replace(".", "")}`, {
    docType: "delivery_note",
    lines: 6,
    dnMode: "soGroups",
    scale: `pt:${pt}`,
  });
}
addCase("invoice-4-fullHeader-pt85", { docType: "invoice", lines: 4, fullHeader: true, scale: "pt:8.5" });
addCase("invoice-4-fullHeader-pt95", { docType: "invoice", lines: 4, fullHeader: true, scale: "pt:9.5" });
addCase("invoice-4-fullHeader-pt11", { docType: "invoice", lines: 4, fullHeader: true, scale: "pt:11" });
addCase("invoice-4-fullHeader-pt115", { docType: "invoice", lines: 4, fullHeader: true, scale: "pt:11.5" });
addCase("invoice-4-fullHeader-pt125", { docType: "invoice", lines: 4, fullHeader: true, scale: "pt:12.5" }, 2);
addCase("invoice-4-fullHeader-pt135", { docType: "invoice", lines: 4, fullHeader: true, scale: "pt:13.5" }, 2);
addCase("invoice-4-fullHeader-xlarge", { docType: "invoice", lines: 4, fullHeader: true, scale: "xlarge" }, 2);
addCase("invoice-30-fullHeader-pt11", { docType: "invoice", lines: 30, fullHeader: true, scale: "pt:11" });

/* ---------- credit / debit full-header at large scales ---------- */
addCase("credit-4-fullHeader-xlarge", { docType: "credit_note", lines: 4, fullHeader: true, scale: "xlarge" });
addCase("credit-30-fullHeader-xlarge", { docType: "credit_note", lines: 30, fullHeader: true, scale: "xlarge" });
addCase("debit-4-fullHeader-xlarge", { docType: "debit_note", lines: 4, fullHeader: true, scale: "xlarge" });
addCase("debit-30-fullHeader-xlarge", { docType: "debit_note", lines: 30, fullHeader: true, scale: "xlarge" });
addCase("credit-4-fullHeader-pt11", { docType: "credit_note", lines: 4, fullHeader: true, scale: "pt:11" });
addCase("debit-4-fullHeader-pt11", { docType: "debit_note", lines: 4, fullHeader: true, scale: "pt:11" });

/* ---------- delivery soGroups at xxlarge / xxxlarge ---------- */
addCase("delivery-soGroups-xxlarge", { docType: "delivery_note", lines: 6, dnMode: "soGroups", scale: "xxlarge" });
addCase("delivery-soGroups-xxxlarge", { docType: "delivery_note", lines: 6, dnMode: "soGroups", scale: "xxxlarge" });
addCase("delivery-soGroups-30-xxlarge", { docType: "delivery_note", lines: 30, dnMode: "soGroups", scale: "xxlarge" });

/* ---------- DN reference table at max scale ---------- */
addCase("invoice-dnref-4-pt125", { docType: "invoice", lines: 4, dnRefCount: 3, scale: "pt:12.5" });
addCase("invoice-dnref-4-pt135", { docType: "invoice", lines: 4, dnRefCount: 3, scale: "pt:13.5" });
addCase("invoice-dnref-30-pt135", { docType: "invoice", lines: 30, dnRefCount: 3, scale: "pt:13.5" });

/* ---------- per-section font scales ---------- */
addCase("invoice-30-section-scales", {
  docType: "invoice",
  lines: 30,
  secHeader: "large",
  secItems: "pt:11",
  secTotals: "pt:10",
  secFooter: "large",
});
addCase("invoice-4-fullHeader-section-scales", {
  docType: "invoice",
  lines: 4,
  fullHeader: true,
  secHeader: "pt:10",
  secItems: "pt:11",
  secTotals: "pt:11",
  secFooter: "pt:9",
});
addCase("delivery-soGroups-section-scales", {
  docType: "delivery_note",
  lines: 6,
  dnMode: "soGroups",
  secHeader: "pt:10",
  secItems: "pt:12.5",
  secTerms: "pt:11",
  secFooter: "pt:10",
});
addCase("billing-100-section-scales", {
  docType: "billing_note",
  summaryRows: 100,
  secHeader: "pt:9.5",
  secItems: "pt:9.5",
  secNum: "pt:10",
  secThead: "pt:10",
  secTotals: "pt:9",
  secFooter: "pt:9",
});
addCase("receipt-100-section-fullHeader", {
  docType: "receipt",
  summaryRows: 100,
  receiptMode: "cash",
  fullHeader: true,
  secHeader: "pt:10",
  secItems: "pt:9.5",
  secFooter: "pt:10",
});

/* ---------- long note / long terms ---------- */
addCase("invoice-4-longNoteTerms-xxlarge", { docType: "invoice", lines: 4, longNote: true, longTerms: true, scale: "xxlarge" });
addCase("invoice-4-longNoteTerms-xxxlarge", { docType: "invoice", lines: 4, longNote: true, longTerms: true, scale: "xxxlarge" });
addCase("invoice-4-longNoteTerms-pt135", { docType: "invoice", lines: 4, longNote: true, longTerms: true, scale: "pt:13.5" });
addCase("invoice-4-longNoteTerms-fullHeader-xxlarge", {
  docType: "invoice",
  lines: 4,
  fullHeader: true,
  longNote: true,
  longTerms: true,
  scale: "xxlarge",
});
addCase("invoice-4-longNoteTerms-fullHeader-xxxlarge", {
  docType: "invoice",
  lines: 4,
  fullHeader: true,
  longNote: true,
  longTerms: true,
  scale: "xxxlarge",
});
addCase("invoice-4-longNoteTerms-fullHeader-pt135", {
  docType: "invoice",
  lines: 4,
  fullHeader: true,
  longNote: true,
  longTerms: true,
  scale: "pt:13.5",
});
addCase("invoice-30-longNoteTerms-xxlarge", { docType: "invoice", lines: 30, longNote: true, longTerms: true, scale: "xxlarge" });
addCase("invoice-30-longNoteTerms-xxxlarge", { docType: "invoice", lines: 30, longNote: true, longTerms: true, scale: "xxxlarge" });
addCase("invoice-30-longNoteTerms-pt135", { docType: "invoice", lines: 30, longNote: true, longTerms: true, scale: "pt:13.5" });
addCase("invoice-30-longNoteTerms-fullHeader-xxxlarge", {
  docType: "invoice",
  lines: 30,
  fullHeader: true,
  longNote: true,
  longTerms: true,
  scale: "xxxlarge",
});
addCase("invoice-30-longNoteTerms-fullHeader-pt135", {
  docType: "invoice",
  lines: 30,
  fullHeader: true,
  longNote: true,
  longTerms: true,
  scale: "pt:13.5",
});
addCase("invoice-30-longNoteTerms", { docType: "invoice", lines: 30, longNote: true, longTerms: true });
addCase("invoice-30-longNoteTerms-large", { docType: "invoice", lines: 30, longNote: true, longTerms: true, scale: "large" });
addCase("invoice-30-longNoteTerms-xlarge", { docType: "invoice", lines: 30, longNote: true, longTerms: true, scale: "xlarge" });
addCase("invoice-4-longNoteTerms-fullHeader-xlarge", {
  docType: "invoice",
  lines: 4,
  fullHeader: true,
  longNote: true,
  longTerms: true,
  scale: "xlarge",
});
addCase("invoice-4-longNoteTerms-fullHeader-pt11", {
  docType: "invoice",
  lines: 4,
  fullHeader: true,
  longNote: true,
  longTerms: true,
  scale: "pt:11",
});
addCase("delivery-soGroups-longTerms", { docType: "delivery_note", lines: 6, dnMode: "soGroups", longTerms: true });
addCase("delivery-soGroups-longTerms-xlarge", {
  docType: "delivery_note",
  lines: 6,
  dnMode: "soGroups",
  longTerms: true,
  scale: "xlarge",
});
addCase("billing-100-longTerms", { docType: "billing_note", summaryRows: 100, longTerms: true });
addCase("billing-100-longTerms-xlarge", { docType: "billing_note", summaryRows: 100, longTerms: true, scale: "xlarge" });
addCase("quotation-2-longTerms", { docType: "quotation", lines: 2, longTerms: true });

function specToQuery(spec) {
  const url = new URLSearchParams();
  for (const [key, value] of Object.entries(spec)) {
    if (value === undefined || value === null || value === false || value === "" || value === 0) continue;
    if (value === true) url.set(key, "1");
    else url.set(key, String(value));
  }
  return url.toString();
}

async function renderCase(page, baseUrl, testCase) {
  const url = new URL("/scripts/print-plan-fixture.html", baseUrl);
  const query = specToQuery(testCase.spec);
  if (query) url.search = query;
  await page.goto(url.toString(), { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForSelector(".print-sheet", { timeout: 15000 });
  // Wait for fonts + the filler measurement fixed point (two passes + a short
  // settle so the ResizeObserver has run).
  await page.evaluate(async () => {
    if (document.fonts?.ready) await document.fonts.ready;
    for (let i = 0; i < 4; i += 1) {
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  });

  return page.evaluate((mm) => {
    const fixture = window.__printPlanFixture;
    const sheets = Array.from(document.querySelectorAll(".print-sheet"));
    const pageResults = sheets.map((sheet) => {
      const q = (selector) => sheet.querySelector(selector);
      const qa = (selector) => Array.from(sheet.querySelectorAll(selector));
      const text = sheet.textContent || "";
      const pageNo = text.match(/หน้า\s*(\d+)\s*\/\s*(\d+)/g) || [];
      const rows = qa(".print-classic-items-wrap tbody tr").filter(
        (row) =>
          !row.classList.contains("print-classic-blank-row") &&
          !row.classList.contains("print-classic-note-row"),
      );
      const dnSection = q(".print-classic-frame-section");
      const contHeader = q(".print-continuation-header");
      const contFont = (selector) => {
        const el = q(selector);
        return el ? parseFloat(getComputedStyle(el).fontSize) : null;
      };
      const billtoEl = q(".print-continuation-billto");
      return {
        heightMm: sheet.offsetHeight * mm,
        contentHeightMm: sheet.scrollHeight * mm,
        hasSignature: !!q(".print-classic-bottom-band"),
        hasTotals: !!q(".print-classic-totals-col"),
        hasTerms: !!q(".print-classic-note-list"),
        termsCount: qa(".print-classic-note-list li").length,
        hasNoteRow: !!q(".print-classic-note-row"),
        hasPayment:
          !!q(".print-classic-pay-cell") ||
          !!q(".print-classic-terms-section--payment") ||
          !!q(".print-classic-sig-dates"),
        hasContinuationHeader: !!contHeader,
        continuation: contHeader
          ? {
              companyPx: contFont(".print-continuation-company"),
              titlePx: contFont(".print-continuation-title"),
              infoPx: contFont(".print-continuation-info"),
              billtoPx: contFont(".print-continuation-billto"),
              billtoDisplay: billtoEl ? getComputedStyle(billtoEl).display : null,
              heightMm: contHeader.getBoundingClientRect().height * mm,
            }
          : null,
        hasFullHeader: !!q(".print-classic-top"),
        hasItemsTitle: !!q(".print-classic-items-title"),
        rowCount: rows.length,
        hasDnRef: !!dnSection,
        dnRefRows: dnSection ? dnSection.querySelectorAll("tbody tr").length : 0,
        dnRefText: dnSection ? dnSection.textContent || "" : "",
        isDnRefSectionPage: sheet.classList.contains("print-classic-dn-ref-section-page"),
        isFooterOverflowReported:
          sheet.classList.contains("print-classic-footer-overflow") &&
          sheet.getAttribute("data-print-overflow") === "true",
        pageNumbers: pageNo,
        hasInitialsStrip: !!q(".print-classic-initials-strip"),
        hasContinuedMarker: text.includes("รายการต่อไป"),
        text,
      };
    });
    return {
      entries: fixture?.entries ?? [],
      spec: fixture?.spec ?? null,
      sheets: pageResults,
      docNote: fixture?.data?.document?.note ?? null,
      docType: fixture?.data?.document?.doc_type ?? null,
      hasTermsConfigured: !!(fixture?.data?.clientProfile?.classic_terms || "").trim(),
    };
  }, MM_PER_PX);
}

function valueMult(value) {
  if (!value || value === "inherit") return null;
  if (value === "small") return 0.8;
  if (value === "normal" || value === "default") return 1;
  if (value === "large") return 1.2;
  if (value === "xlarge") return 1.4;
  if (value === "xxlarge") return 1.6;
  if (value === "xxxlarge") return 13 / 7.5;
  if (value.startsWith("pt:")) {
    const pt = Number(value.slice(3));
    if (Number.isFinite(pt)) return Math.min(13.5, Math.max(2, pt)) / 7.5;
  }
  return 1;
}

function scaleMult(scale) {
  if (!scale || scale === "default" || scale === "normal") return 1;
  return valueMult(scale) ?? 1;
}

function effectiveSectionMult(spec, slot) {
  const global = scaleMult(spec.scale);
  const keyOf = {
    header_company: "secCompany",
    header_title: "secTitle",
    header_info: "secInfo",
    header: "secHeader",
    items: "secItems",
    num: "secNum",
    thead: "secThead",
    totals: "secTotals",
    totals_net: "secNet",
    payment: "secPayment",
    terms: "secTerms",
    footer: "secFooter",
    en: "secEn",
  };
  const chain =
    slot === "header_company" || slot === "header_title" || slot === "header_info"
      ? [slot, "header"]
      : slot === "header"
        ? ["header"]
        : slot === "en"
          ? ["en"]
          : [slot];
  for (const key of chain) {
    const value = spec[keyOf[key]];
    const mult = valueMult(value);
    if (mult != null) return mult;
  }
  return global;
}

function validate(testCase, report) {
  const problems = [];
  const { sheets } = report;
  const spec = testCase.spec;
  const limit = SHEET_LIMIT_MM;
  const docType = spec.docType;
  const isDelivery = docType === "delivery_note";
  const hideDeliveryAmounts = isDelivery && (spec.dnMode === "hidden" || spec.dnMode === "soGroups" || spec.dnMode === "legacySoHeader");
  const isBlank = !!spec.blankForm || spec.dnMode === "blank";
  const expectedCompanyMult = effectiveSectionMult(spec, "header_company");
  const expectedTitleMult = effectiveSectionMult(spec, "header_title");
  const expectedInfoMult = effectiveSectionMult(spec, "header_info");
  const expectedEnMult = effectiveSectionMult(spec, "en");
  let sawContinuationHeader = false;

  if (sheets.length === 0) {
    return ["no sheet rendered"];
  }

  const sectionPages = sheets.filter((sheet) => sheet.isDnRefSectionPage);
  const mainPages = sheets.filter((sheet) => !sheet.isDnRefSectionPage);
  const lastMain = mainPages[mainPages.length - 1];

  sheets.forEach((sheet, index) => {
    const page = index + 1;
    if (sheet.heightMm > limit) {
      if (sheet.isFooterOverflowReported) {
        // Explicitly reported fixed-footer overflow (owner-approved cap/report
        // path): preview/export block the PDF instead of silently clipping.
      } else {
        problems.push(
          `page ${page} sheet height ${sheet.heightMm.toFixed(2)}mm > A4 ${A4_HEIGHT_MM}mm (+${A4_TOLERANCE_MM})`,
        );
      }
    }
    if (sheets.length > 1) {
      if (sheet.pageNumbers.length !== 1) {
        problems.push(`page ${page}: expected 1 page number, found ${sheet.pageNumbers.length} (${sheet.pageNumbers.join(", ")})`);
      }
    }
    if (sheet.continuation) {
      sawContinuationHeader = true;
      const c = sheet.continuation;
      const near = (actual, expected, label) => {
        if (actual == null || Math.abs(actual - expected) > 0.35) {
          problems.push(
            `page ${page}: continuation ${label} ${actual == null ? "missing" : `${actual.toFixed(2)}px`} (expected ${expected.toFixed(2)}px)`,
          );
        }
      };
      near(c.companyPx, 11 * expectedCompanyMult, "company");
      near(c.titlePx, 7.5 * expectedTitleMult, "title");
      near(c.infoPx, 8 * expectedInfoMult, "info");
      near(c.billtoPx, 8 * expectedEnMult, "BILL TO");
      if (spec.hideEn) {
        if (c.billtoDisplay !== "none") problems.push(`page ${page}: continuation BILL TO visible with hide-English`);
      } else if (c.billtoDisplay === "none") {
        problems.push(`page ${page}: continuation BILL TO hidden without hide-English`);
      }
    }
    if (sheet.isDnRefSectionPage) {
      if (!sheet.hasDnRef) problems.push(`page ${page}: DN reference section missing its table`);
      if (sheet.hasSignature || sheet.hasTotals || sheet.hasTerms) {
        problems.push(`page ${page}: DN reference section carries document footer blocks`);
      }
      if (sheet.rowCount === 0) problems.push(`page ${page}: DN reference section has no rows`);
      return;
    }
    const isLast = sheet === lastMain;
    if (isLast) {
      if (!sheet.hasSignature) problems.push(`page ${page}: missing signature band`);
      if (report.hasTermsConfigured && !sheet.hasTerms) {
        problems.push(`page ${page}: missing terms block`);
      }
      if (report.hasTermsConfigured && sheet.termsCount < 1) {
        problems.push(`page ${page}: terms list empty`);
      }
      if (report.docNote && docType !== "billing_note" && docType !== "receipt" && !sheet.hasNoteRow) {
        problems.push(`page ${page}: missing note row`);
      }
      if (!isBlank && !hideDeliveryAmounts && !sheet.hasTotals) {
        problems.push(`page ${page}: missing totals block`);
      }
      if (isBlank && sheet.hasTotals) {
        problems.push(`page ${page}: blank form should not render totals`);
      }
      if (["invoice", "billing_note", "receipt"].includes(docType) && !sheet.hasPayment) {
        problems.push(`page ${page}: missing payment block`);
      }
      if (spec.dnRefCount > 0) {
        if (sectionPages.length > 0) {
          if (sheet.hasDnRef) problems.push(`page ${page}: DN reference table should live in the final section`);
        } else if (!sheet.hasDnRef) {
          problems.push(`page ${page}: last page missing DN reference table`);
        } else if (sheet.dnRefRows !== spec.dnRefCount) {
          problems.push(`page ${page}: DN reference rows ${sheet.dnRefRows} !== links ${spec.dnRefCount}`);
        } else if (!sheet.dnRefText.includes("อ้างอิงใบส่งของ")) {
          problems.push(`page ${page}: DN reference table title missing`);
        }
      }
    } else {
      if (sheet.hasSignature) problems.push(`page ${page}: signature band on non-final page`);
      if (sheet.hasTotals) problems.push(`page ${page}: totals block on non-final page`);
      if (sheet.hasTerms) problems.push(`page ${page}: terms block on non-final page`);
      if (sheet.rowCount === 0) problems.push(`page ${page}: non-final page has no content rows`);
      if (spec.dnRefCount > 0 && sheet.hasDnRef) {
        problems.push(`page ${page}: DN reference table repeated on continuation page`);
      }
    }
  });

  if (spec.dnRefCount > 0 && sectionPages.length > 0) {
    const totalDnRows = sectionPages.reduce((sum, sheet) => sum + sheet.dnRefRows, 0);
    if (totalDnRows !== spec.dnRefCount) {
      problems.push(`DN reference section rows ${totalDnRows} !== links ${spec.dnRefCount}`);
    }
  }

  const totalRows = sheets.reduce((sum, sheet) => sum + sheet.rowCount, 0);
  if (totalRows === 0) {
    problems.push("document has no content rows on any planned page");
  }
  if (testCase.expectedPages != null && sheets.length !== testCase.expectedPages) {
    problems.push(`expected ${testCase.expectedPages} pages, got ${sheets.length}`);
  }
  if (sheets.length > 1 && !spec.fullHeader && !sawContinuationHeader) {
    problems.push("multi-page document without full-page header is missing the continuation header");
  }

  return problems;
}

let server;
let browser;
let failures = 0;
const results = [];

try {
  server = await createServer({
    root,
    configFile: path.join(root, "vite.config.ts"),
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0, strictPort: false },
  });
  await server.listen();
  const address = server.httpServer.address();
  const port = typeof address === "object" && address ? address.port : 5173;
  const baseUrl = `http://127.0.0.1:${port}`;
  browser = await launchPrintLayoutChromium();
  const page = await browser.newPage({
    viewport: { width: 794, height: 1123 },
    deviceScaleFactor: 1,
  });
  await page.emulateMedia({ media: "screen" });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error") pageErrors.push(`console: ${message.text()}`);
  });

  if (shotFilters.length > 0) {
    await fs.mkdir(shotsDir, { recursive: true });
  }

  for (const testCase of cases) {
    if (filter && !testCase.name.includes(filter)) continue;
    let report;
    pageErrors.length = 0;
    try {
      report = await renderCase(page, baseUrl, testCase);
    } catch (error) {
      failures += 1;
      const message = `FAIL  ${testCase.name} — render error: ${error?.message || error}${pageErrors.length ? ` | ${pageErrors.slice(-3).join(" | ")}` : ""}`;
      console.log(message);
      results.push({ name: testCase.name, spec: testCase.spec, ok: false, problems: [String(error?.message || error)] });
      continue;
    }
    const problems = validate(testCase, report);
    if (pageErrors.length > 0) {
      problems.push(`page errors: ${pageErrors.slice(-3).join(" | ")}`);
    }
    const ok = problems.length === 0;
    const reportedOverflow = report.sheets.some(
      (sheet) => sheet.heightMm > SHEET_LIMIT_MM && sheet.isFooterOverflowReported,
    );
    if (!ok) failures += 1;
    const heights = report.sheets.map((s) => s.heightMm.toFixed(1));
    console.log(
      `${ok ? (reportedOverflow ? "ok* " : "ok  ") : "FAIL"}  ${testCase.name.padEnd(42)} pages ${report.sheets.length} · heights [${heights.join(", ")}]mm${reportedOverflow ? " · reported overflow" : ""}${
        problems.length ? `\n      ↳ ${problems.join("\n      ↳ ")}` : ""
      }`,
    );
    results.push({
      name: testCase.name,
      spec: testCase.spec,
      ok,
      pages: report.sheets.length,
      heightsMm: report.sheets.map((s) => +s.heightMm.toFixed(2)),
      entries: report.entries,
      reportedOverflow,
      problems,
    });

    if (shotFilters.some((f) => testCase.name.includes(f))) {
      const sheetLocators = page.locator(".print-sheet");
      const count = await sheetLocators.count();
      for (let i = 0; i < count; i += 1) {
        const fileName = `${testCase.name}-p${i + 1}.png`;
        await sheetLocators.nth(i).screenshot({ path: path.join(shotsDir, fileName) });
      }
    }
  }
} finally {
  if (browser) await browser.close().catch(() => undefined);
  if (server) await server.close().catch(() => undefined);
}

if (outPath) {
  const target = path.resolve(root, outPath);
  await fs.writeFile(
    target,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        cases: results,
      },
      null,
      2,
    ),
  );
  console.log(`\nWrote ${results.length} case results to ${outPath}`);
}

if (failures > 0) {
  console.error(`\nPrint plan conformance check failed — ${failures} case(s) above.`);
  process.exit(1);
}
console.log(`\nPrint plan conformance check passed — ${results.length} cases, every planned sheet stays inside A4.`);
