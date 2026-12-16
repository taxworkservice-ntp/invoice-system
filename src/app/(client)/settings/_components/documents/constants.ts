export const DOC_VISIBILITY_TYPES = [
  { key: "quotation", label: "ใบเสนอราคา" },
  { key: "invoice", label: "ใบแจ้งหนี้" },
  { key: "billing_note", label: "ใบวางบิล" },
  { key: "receipt", label: "ใบเสร็จ" },
  { key: "delivery_note", label: "ใบส่งของ" },
  { key: "credit_note", label: "ใบลดหนี้" },
  { key: "debit_note", label: "ใบเพิ่มหนี้" },
  { key: "wht", label: "หัก ณ ที่จ่าย (ภ.ง.ด.)" },
];

export type ClassicV2Options = {
  fullPageHeader: boolean;
  hideEnglishLabels: boolean;
  compactSignature: boolean;
  signEveryPage: boolean;
  regularItemFont: boolean;
  compactDn: boolean;
  columnRules: boolean;
  tableLines: "all" | "rows" | "none";
};

export const CLASSIC_V2_DEFAULT_OPTIONS: ClassicV2Options = {
  fullPageHeader: false,
  hideEnglishLabels: false,
  compactSignature: false,
  signEveryPage: false,
  regularItemFont: false,
  compactDn: false,
  columnRules: false,
  tableLines: "all",
};
