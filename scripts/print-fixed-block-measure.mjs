/**
 * Scratch fixed-block geometry measurement (Classic V2).
 * Renders full plans through the real fixture at scales 1.0–1.8 and reports
 * the measured fixed stack per document type / page mode (header, info band,
 * items table head, bottom row, signature band, continuation header).
 *
 *   node scripts/print-fixed-block-measure.mjs --out=p2-fixed-blocks.json
 */
import path from "node:path";
import process from "node:process";
import fs from "node:fs/promises";
import { createServer } from "vite";
import { launchPrintLayoutChromium } from "./print-layout-chromium.mjs";

const root = process.cwd();
const MM_PER_PX = 25.4 / 96;
const args = new Map(
  process.argv.slice(2).map((arg) => {
    const [key, ...rest] = arg.replace(/^--/, "").split("=");
    return [key, rest.join("=")];
  }),
);
const outPath = args.get("out") || "p2-fixed-blocks.json";

const SCALES = [
  { key: "1.0", value: "default" },
  { key: "1.0667", value: "pt:8" },
  { key: "1.1333", value: "pt:8.5" },
  { key: "1.2", value: "large" },
  { key: "1.2667", value: "pt:9.5" },
  { key: "1.3333", value: "pt:10" },
  { key: "1.4", value: "xlarge" },
  { key: "1.4667", value: "pt:11" },
  { key: "1.5333", value: "pt:11.5" },
  { key: "1.6", value: "xxlarge" },
  { key: "1.6667", value: "pt:12.5" },
  { key: "1.7333", value: "pt:13" },
  { key: "1.8", value: "pt:13.5" },
];

// Profiles: single (few rows) + multi (many rows) at each scale.
const PROFILES = [
  { label: "invoice", single: { docType: "invoice", lines: 4, simple: true }, multi: { docType: "invoice", lines: 60 } },
  { label: "invoice-noNote", single: { docType: "invoice", lines: 4, simple: true, noNote: true }, multi: { docType: "invoice", lines: 60, noNote: true } },
  { label: "quotation", single: { docType: "quotation", lines: 2, simple: true }, multi: { docType: "quotation", lines: 12 } },
  { label: "credit_note", single: { docType: "credit_note", lines: 4, simple: true }, multi: { docType: "credit_note", lines: 30 } },
  { label: "debit_note", single: { docType: "debit_note", lines: 4, simple: true }, multi: { docType: "debit_note", lines: 30 } },
  { label: "billing_vat_unpaid", single: { docType: "billing_note", summaryRows: 4 }, multi: { docType: "billing_note", summaryRows: 100 } },
  { label: "billing_vat_paid", single: { docType: "billing_note", summaryRows: 4, billingPaid: true }, multi: { docType: "billing_note", summaryRows: 100, billingPaid: true } },
  { label: "billing_nonvat", single: { docType: "billing_note", summaryRows: 4, vat: false }, multi: { docType: "billing_note", summaryRows: 100, vat: false } },
  { label: "receipt_cash", single: { docType: "receipt", summaryRows: 4, receiptMode: "cash" }, multi: { docType: "receipt", summaryRows: 100, receiptMode: "cash" } },
  { label: "receipt_cheque", single: { docType: "receipt", summaryRows: 4, receiptMode: "chequePartial" }, multi: { docType: "receipt", summaryRows: 100, receiptMode: "chequePartial" } },
  { label: "receipt_cheque_full", single: { docType: "receipt", summaryRows: 4, receiptMode: "cheque" }, multi: { docType: "receipt", summaryRows: 100, receiptMode: "cheque" } },
  { label: "receipt_billing", single: { docType: "receipt", summaryRows: 4, receiptMode: "billingNote" }, multi: { docType: "receipt", summaryRows: 100, receiptMode: "billingNote" } },
  { label: "delivery_hidden", single: { docType: "delivery_note", lines: 4, dnMode: "hidden", simple: true }, multi: { docType: "delivery_note", lines: 30, dnMode: "hidden" } },
  { label: "delivery_full", single: { docType: "delivery_note", lines: 4, dnMode: "full", simple: true }, multi: { docType: "delivery_note", lines: 30, dnMode: "full" } },
  { label: "delivery_fullNoTotals", single: { docType: "delivery_note", lines: 4, dnMode: "fullNoTotals", simple: true }, multi: { docType: "delivery_note", lines: 30, dnMode: "fullNoTotals" } },
  { label: "delivery_blank", single: { docType: "delivery_note", lines: 4, dnMode: "blank", simple: true }, multi: { docType: "delivery_note", lines: 30, dnMode: "blank" } },
  { label: "delivery_soGroups", single: { docType: "delivery_note", lines: 6, dnMode: "soGroups" }, multi: { docType: "delivery_note", lines: 30, dnMode: "soGroups" } },
  { label: "delivery_soGroups_compact", single: { docType: "delivery_note", lines: 6, dnMode: "soGroups", compactDn: true }, multi: { docType: "delivery_note", lines: 30, dnMode: "soGroups", compactDn: true } },
  { label: "invoice_hideEn", single: { docType: "invoice", lines: 4, simple: true, hideEn: true }, multi: { docType: "invoice", lines: 60, hideEn: true } },
  { label: "invoice_compactSig", single: { docType: "invoice", lines: 4, simple: true, compactSig: true }, multi: { docType: "invoice", lines: 60, compactSig: true } },
  { label: "quotation_hideEn", single: { docType: "quotation", lines: 2, simple: true, hideEn: true }, multi: { docType: "quotation", lines: 12, hideEn: true } },
  { label: "credit_hideEn", single: { docType: "credit_note", lines: 4, simple: true, hideEn: true }, multi: { docType: "credit_note", lines: 30, hideEn: true } },
  { label: "billing_hideEn", single: { docType: "billing_note", summaryRows: 4, hideEn: true }, multi: { docType: "billing_note", summaryRows: 100, hideEn: true } },
  { label: "receipt_cheque_hideEn", single: { docType: "receipt", summaryRows: 4, receiptMode: "chequePartial", hideEn: true }, multi: { docType: "receipt", summaryRows: 100, receiptMode: "chequePartial", hideEn: true } },
  { label: "delivery_hidden_hideEn", single: { docType: "delivery_note", lines: 4, dnMode: "hidden", simple: true, hideEn: true }, multi: { docType: "delivery_note", lines: 30, dnMode: "hidden", hideEn: true } },
  { label: "delivery_compact_hideEn", single: { docType: "delivery_note", lines: 6, dnMode: "soGroups", compactDn: true, hideEn: true }, multi: { docType: "delivery_note", lines: 30, dnMode: "soGroups", compactDn: true, hideEn: true } },
];

function toQuery(spec) {
  const url = new URLSearchParams();
  for (const [key, value] of Object.entries(spec)) {
    if (value === undefined || value === null || value === false || value === "" || value === 0) continue;
    if (value === true) url.set(key, "1");
    else url.set(key, String(value));
  }
  return url.toString();
}

async function measureCase(page, baseUrl, spec) {
  const url = new URL("/scripts/print-plan-fixture.html", baseUrl);
  const query = toQuery(spec);
  if (query) url.search = query;
  await page.goto(url.toString(), { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForSelector(".print-sheet", { timeout: 15000 });
  await page.evaluate(async () => {
    if (document.fonts?.ready) await document.fonts.ready;
    for (let i = 0; i < 4; i += 1) {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
  return page.evaluate((mm) => {
    const fixture = window.__printPlanFixture;
    const pxToMm = (px) => px * mm;
    const outerHeight = (el) => {
      if (!el) return 0;
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return pxToMm(
        rect.height + (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0),
      );
    };
    const heightOf = (el) => (el ? pxToMm(el.getBoundingClientRect().height) : 0);
    const sheets = Array.from(document.querySelectorAll(".print-sheet"));
    return sheets.map((sheet, index) => {
      const entry = fixture.entries[index];
      const top = sheet.querySelector(".print-classic-top");
      const info = sheet.querySelector(".print-classic-info-band");
      const cont = sheet.querySelector(".print-continuation-header");
      const itemsWrap = sheet.querySelector(".print-classic-items-wrap");
      const mainTable = sheet.querySelector(".print-classic-items-wrap > .print-classic-table-frame > table.print-classic-items-table");
      const dnSection = sheet.querySelector(".print-classic-frame-section");
      const bottomRow = sheet.querySelector(".print-classic-bottom-row");
      const bottomBand = sheet.querySelector(".print-classic-bottom-band");
      const initials = sheet.querySelector(".print-classic-initials-strip");
      const title = sheet.querySelector(".print-classic-items-title");
      const thead = mainTable ? mainTable.querySelector("thead") : null;
      const tbodyRows = mainTable ? Array.from(mainTable.querySelectorAll("tbody tr")) : [];
      const rowsHeight = tbodyRows.reduce((sum, row) => sum + heightOf(row), 0);
      const noteRow = mainTable ? mainTable.querySelector("tr.print-classic-note-row") : null;
      const itemsWrapOuter = outerHeight(itemsWrap);
      const dnOuter = outerHeight(dnSection);
      const bottomRowOuter = outerHeight(bottomRow);
      // The bottom row lives inside the items-wrap / table-frame; remove it
      // from the wrapper remainder so it is not charged twice.
      const itemsFixed = itemsWrapOuter - rowsHeight - dnOuter - bottomRowOuter;
      const headerOuter = outerHeight(top);
      const infoOuter = outerHeight(info);
      const contOuter = outerHeight(cont);
      const bottomBandOuter = outerHeight(bottomBand);
      const initialsOuter = outerHeight(initials);
      const fixedSum =
        headerOuter + infoOuter + contOuter + itemsFixed + bottomRowOuter + bottomBandOuter + initialsOuter;
      return {
        index,
        mode: entry?.mode ?? null,
        kind: entry?.kind ?? null,
        sheetMm: sheet.offsetHeight * mm,
        headerOuter,
        infoOuter,
        contOuter,
        itemsFixed,
        title: heightOf(title),
        thead: heightOf(thead),
        bottomRowOuter,
        bottomBandOuter,
        initialsOuter,
        dnOuter,
        noteRowMm: heightOf(noteRow),
        rowsHeight,
        fixedSum,
        hasTop: !!top,
        hasCont: !!cont,
      };
    });
  }, MM_PER_PX);
}

let server;
let browser;
const results = {};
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
  const page = await browser.newPage({ viewport: { width: 794, height: 1123 }, deviceScaleFactor: 1 });
  await page.emulateMedia({ media: "screen" });

  for (const profile of PROFILES) {
    results[profile.label] = {};
    for (const scale of SCALES) {
      const singleSpec = { ...profile.single, scale: scale.value };
      const multiSpec = { ...profile.multi, scale: scale.value };
      const single = await measureCase(page, baseUrl, singleSpec);
      const multi = await measureCase(page, baseUrl, multiSpec);
      const multiFull = await measureCase(page, baseUrl, { ...multiSpec, fullHeader: true });
      const byMode = {};
      if (single.length === 1) byMode.single = single[0];
      const first = multi.find((s) => s.mode === "first");
      const cont = multi.find((s) => s.mode === "continuation");
      const last = multi.find((s) => s.mode === "last");
      const contFull = multiFull.find((s) => s.mode === "continuation");
      const lastFull = multiFull.find((s) => s.mode === "last");
      if (first) byMode.first = first;
      if (cont) byMode.continuation = cont;
      if (last) byMode.last = last;
      if (contFull) byMode.continuationFullHeader = contFull;
      if (lastFull) byMode.lastFullHeader = lastFull;
      results[profile.label][scale.key] = byMode;
    }
    const one = results[profile.label]["1.0"] || {};
    const fmt = (m) =>
      m
        ? `${(m.fixedSum ?? 0).toFixed(1)}mm (top ${(m.headerOuter ?? 0).toFixed(1)} info ${(m.infoOuter ?? 0).toFixed(1)} cont ${(m.contOuter ?? 0).toFixed(1)} items ${(m.itemsFixed ?? 0).toFixed(1)} bottom ${(m.bottomRowOuter ?? 0).toFixed(1)} sig ${(m.bottomBandOuter ?? 0).toFixed(1)})`
        : "-";
    console.log(`${profile.label}`);
    for (const mode of ["single", "first", "continuation", "continuationFullHeader", "last", "lastFullHeader"]) {
      const line = SCALES.map((s) => `${s.key}:${results[profile.label][s.key]?.[mode]?.fixedSum?.toFixed(1) ?? "-"}`).join("  ");
      console.log(`  ${mode.padEnd(24)} ${line}`);
    }
    console.log(`  single@1.0 detail: ${fmt(one.single)}`);
    console.log(`  cont@1.0 detail:   ${fmt(one.continuation)}`);
    console.log(`  last@1.0 detail:   ${fmt(one.last)}`);
  }
} finally {
  if (browser) await browser.close().catch(() => undefined);
  if (server) await server.close().catch(() => undefined);
}

await fs.writeFile(path.resolve(root, outPath), JSON.stringify(results, null, 2));
console.log(`\nWrote ${outPath}`);
