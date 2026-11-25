import { describe, expect, it } from "vitest";
import {
  documentPdfFilename,
  documentZipFilename,
  normalizeIssueDate,
  sanitizeFilenameSegment,
  stripCustomerLegalWords,
  variantSuffix,
} from "../../src/lib/download/filename";

const BASE = {
  docNumber: "INV-2569-11-0001",
  customerCode: "LSE",
  issueDate: "2026-11-25",
  today: "2026-11-25",
};

describe("sanitizeFilenameSegment", () => {
  it("turns filesystem-hostile characters into separators", () => {
    expect(sanitizeFilenameSegment("INV/2569/11/0001", 40)).toBe("INV-2569-11-0001");
    expect(sanitizeFilenameSegment('a\\b:c*d?e"f<g>h|i', 40)).toBe("a-b-c-d-e-f-g-h-i");
  });

  it("collapses whitespace and repeated separators", () => {
    expect(sanitizeFilenameSegment("  บริษัท   ทดสอบ   จำกัด  ", 40)).toBe("บริษัท-ทดสอบ-จำกัด");
  });

  it("trims leading and trailing dots, spaces and hyphens", () => {
    expect(sanitizeFilenameSegment("--INV-001..", 40)).toBe("INV-001");
    expect(sanitizeFilenameSegment(" .  ", 40)).toBe("");
  });

  it("normalizes to NFC so decomposed text cannot create look-alike names", () => {
    expect(sanitizeFilenameSegment("e\u0301", 10)).toBe("\u00e9");
  });

  it("guards Windows reserved device names", () => {
    expect(sanitizeFilenameSegment("CON", 10)).toBe("_CON");
    expect(sanitizeFilenameSegment("lpt9", 10)).toBe("_lpt9");
  });

  it("caps the segment length", () => {
    expect(sanitizeFilenameSegment("D".repeat(80), 40)).toBe("D".repeat(40));
  });

  it("returns an empty string when nothing usable survives", () => {
    expect(sanitizeFilenameSegment(null, 40)).toBe("");
    expect(sanitizeFilenameSegment("///", 40)).toBe("");
  });
});

describe("stripCustomerLegalWords", () => {
  it("removes Thai company forms from both ends", () => {
    expect(stripCustomerLegalWords("บริษัท ลัคกี้ สตาร์ จำกัด")).toBe("ลัคกี้ สตาร์");
    expect(stripCustomerLegalWords("บริษัท ลัคกี้ สตาร์ จำกัด (มหาชน)")).toBe("ลัคกี้ สตาร์");
    expect(stripCustomerLegalWords("บริษัทลัคกี้สตาร์จำกัด")).toBe("ลัคกี้สตาร์");
  });

  it("removes partnership and shop forms", () => {
    expect(stripCustomerLegalWords("หจก. ลัคกี้")).toBe("ลัคกี้");
    expect(stripCustomerLegalWords("ห้างหุ้นส่วนจำกัด ลัคกี้")).toBe("ลัคกี้");
    expect(stripCustomerLegalWords("ร้านกาแฟลัคกี้")).toBe("กาแฟลัคกี้");
  });

  it("removes English company forms from the end", () => {
    expect(stripCustomerLegalWords("Lucky Star Co., Ltd.")).toBe("Lucky Star");
    expect(stripCustomerLegalWords("Lucky Star Co.")).toBe("Lucky Star");
    expect(stripCustomerLegalWords("Lucky Star Public Company Limited")).toBe("Lucky Star");
    expect(stripCustomerLegalWords("Lucky Star Limited")).toBe("Lucky Star");
    expect(stripCustomerLegalWords("Lucky Star, Inc.")).toBe("Lucky Star");
  });

  it("keeps a legal word that is part of the trading name", () => {
    expect(stripCustomerLegalWords("บริษัท จำกัดความฝัน จำกัด")).toBe("จำกัดความฝัน");
    expect(stripCustomerLegalWords("Coca-Cola Ltd.")).toBe("Coca-Cola");
    expect(stripCustomerLegalWords("Coca-Cola Co.")).toBe("Coca-Cola");
    expect(stripCustomerLegalWords("Unlimited")).toBe("Unlimited");
    expect(stripCustomerLegalWords("HumorCorp")).toBe("HumorCorp");
  });

  it("returns an empty string when only legal words remain", () => {
    expect(stripCustomerLegalWords("บริษัท จำกัด")).toBe("");
    expect(stripCustomerLegalWords("Ltd.")).toBe("");
    expect(stripCustomerLegalWords(null)).toBe("");
  });
});

describe("normalizeIssueDate", () => {
  it("keeps the ISO date part of a value with a time", () => {
    expect(normalizeIssueDate("2026-11-25T08:00:00Z")).toBe("2026-11-25");
  });

  it("rejects unusable values", () => {
    expect(normalizeIssueDate("25/11/2026")).toBe("");
    expect(normalizeIssueDate(null)).toBe("");
  });
});

describe("variantSuffix", () => {
  it("suffixes only non-canonical outputs", () => {
    expect(variantSuffix("original")).toBe("");
    expect(variantSuffix(undefined)).toBe("");
    expect(variantSuffix("copy")).toBe("สำเนา");
    expect(variantSuffix("both")).toBe("2ฉบับ");
  });
});

describe("documentPdfFilename", () => {
  it("names the original without a suffix", () => {
    expect(documentPdfFilename({ ...BASE, variant: "original" })).toBe(
      "INV-2569-11-0001_LSE_2026-11-25.pdf",
    );
  });

  it("suffixes the copy and the combined file", () => {
    expect(documentPdfFilename({ ...BASE, variant: "copy" })).toBe(
      "INV-2569-11-0001_LSE_2026-11-25_สำเนา.pdf",
    );
    expect(documentPdfFilename({ ...BASE, variant: "both" })).toBe(
      "INV-2569-11-0001_LSE_2026-11-25_2ฉบับ.pdf",
    );
  });

  it("sanitizes a slash-formatted document number instead of letting the browser rewrite it", () => {
    expect(documentPdfFilename({ ...BASE, docNumber: "INV/2569/11/0001" })).toBe(
      "INV-2569-11-0001_LSE_2026-11-25.pdf",
    );
  });

  it("falls back to the customer name when no code exists", () => {
    expect(
      documentPdfFilename({ ...BASE, customerCode: null, customerName: "Lucky Star Engineering" }),
    ).toBe("INV-2569-11-0001_Lucky-Star-Engineering_2026-11-25.pdf");
  });

  it("strips legal-entity words from the name fallback", () => {
    expect(
      documentPdfFilename({
        ...BASE,
        customerCode: null,
        customerName: "บริษัท ลัคกี้ สตาร์ จำกัด",
      }),
    ).toBe("INV-2569-11-0001_ลัคกี้-สตาร์_2026-11-25.pdf");
    expect(
      documentPdfFilename({
        ...BASE,
        customerCode: null,
        customerName: "Lucky Star Co., Ltd.",
      }),
    ).toBe("INV-2569-11-0001_Lucky-Star_2026-11-25.pdf");
  });

  it("prefers the code even when the name has legal words to strip", () => {
    expect(
      documentPdfFilename({
        ...BASE,
        customerCode: "LSE",
        customerName: "บริษัท ลัคกี้ สตาร์ จำกัด",
      }),
    ).toBe("INV-2569-11-0001_LSE_2026-11-25.pdf");
  });

  it("omits the customer segment when the name is only legal words", () => {
    expect(documentPdfFilename({ ...BASE, customerCode: null, customerName: "บริษัท จำกัด" })).toBe(
      "INV-2569-11-0001_2026-11-25.pdf",
    );
  });

  it("caps an over-long fallback name at a word boundary", () => {
    expect(
      documentPdfFilename({
        ...BASE,
        customerCode: null,
        customerName: "Lucky Star Engineering Works Thailand",
      }),
    ).toBe("INV-2569-11-0001_Lucky-Star-Engineering-Works_2026-11-25.pdf");
    expect(
      documentPdfFilename({
        ...BASE,
        customerCode: null,
        customerName: "ลัคกี้ สตาร์ เอ็นจิเนียริ่ง แอนด์ พาร์ทเนอร์ส จำกัด",
      }),
    ).toBe("INV-2569-11-0001_ลัคกี้-สตาร์-เอ็นจิเนียริ่ง_2026-11-25.pdf");
  });

  it("hard-cuts a name with no word boundaries", () => {
    expect(documentPdfFilename({ ...BASE, customerCode: null, customerName: "X".repeat(40) })).toBe(
      `INV-2569-11-0001_${"X".repeat(28)}_2026-11-25.pdf`,
    );
  });

  it("omits the customer segment when neither code nor name is usable", () => {
    expect(documentPdfFilename({ ...BASE, customerCode: null, customerName: null })).toBe(
      "INV-2569-11-0001_2026-11-25.pdf",
    );
  });

  it("uses the injected today when the document has no issue date", () => {
    expect(documentPdfFilename({ ...BASE, issueDate: null, today: "2026-12-01" })).toBe(
      "INV-2569-11-0001_LSE_2026-12-01.pdf",
    );
  });

  it("keeps Thai text in document numbers and customer codes", () => {
    expect(
      documentPdfFilename({
        docNumber: "ใบแจ้งหนี้/2569/001",
        customerCode: "บริษัท ก",
        issueDate: "2026-11-25",
      }),
    ).toBe("ใบแจ้งหนี้-2569-001_บริษัท-ก_2026-11-25.pdf");
  });

  it("caps the document number and customer segments", () => {
    expect(
      documentPdfFilename({
        docNumber: "D".repeat(80),
        customerCode: "C".repeat(60),
        issueDate: "2026-11-25",
      }),
    ).toBe(`${"D".repeat(40)}_${"C".repeat(24)}_2026-11-25.pdf`);
  });
});

describe("documentZipFilename", () => {
  it("names the two-file archive with the both-copies suffix", () => {
    expect(documentZipFilename(BASE)).toBe("INV-2569-11-0001_LSE_2026-11-25_2ฉบับ.zip");
  });
});
