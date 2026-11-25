import { beforeAll, describe, expect, it } from "vitest";
import {
  documentPdfFilename,
  documentZipFilename,
  type DocumentPdfNameInput,
} from "../../src/lib/download/filename";

type ServerNaming = {
  documentPdfFilename: (input: DocumentPdfNameInput) => string;
  documentZipFilename: (input: DocumentPdfNameInput) => string;
};

// Imported through a variable so TypeScript does not try to resolve the plain
// JS server module (it has no declarations); Vitest resolves it at runtime.
const serverModulePath = "../../server/handlers/_lib/filename.js";
let server: ServerNaming;

beforeAll(async () => {
  server = (await import(serverModulePath)) as ServerNaming;
});

const CASES: DocumentPdfNameInput[] = [
  {
    docNumber: "INV-2569-11-0001",
    customerCode: "LSE",
    issueDate: "2026-11-25",
    variant: "original",
    today: "2026-11-25",
  },
  {
    docNumber: "INV/2569/11/0001",
    customerCode: "LSE",
    issueDate: "2026-11-25",
    variant: "copy",
    today: "2026-11-25",
  },
  {
    docNumber: null,
    customerCode: null,
    customerName: "Lucky Star Engineering",
    issueDate: null,
    variant: "both",
    today: "2026-12-01",
  },
  {
    docNumber: "ใบแจ้งหนี้/2569/001",
    customerCode: "บริษัท ก",
    issueDate: "2026-11-25T08:00:00Z",
    today: "2026-11-25",
  },
  {
    docNumber: "CON",
    customerCode: "",
    customerName: "",
    issueDate: "2026-11-25",
    today: "2026-11-25",
  },
  {
    docNumber: "INV-2569-11-0001",
    customerCode: null,
    customerName: "บริษัท ลัคกี้ สตาร์ จำกัด",
    issueDate: "2026-11-25",
    variant: "copy",
    today: "2026-11-25",
  },
  {
    docNumber: "INV-2569-11-0001",
    customerCode: null,
    customerName: "Lucky Star Engineering Works Co., Ltd.",
    issueDate: "2026-11-25",
    variant: "both",
    today: "2026-11-25",
  },
];

describe("server filename mirror", () => {
  it("matches the client PDF name for every case", () => {
    for (const input of CASES) {
      expect(server.documentPdfFilename(input)).toBe(documentPdfFilename(input));
    }
  });

  it("matches the client two-file archive name for every case", () => {
    for (const input of CASES) {
      expect(server.documentZipFilename(input)).toBe(documentZipFilename(input));
    }
  });
});
