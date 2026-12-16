const SECTIONS = [
  { id: "documents-header", label: "หัวเอกสาร" },
  { id: "documents-print", label: "เทมเพลตและการพิมพ์" },
  { id: "documents-content", label: "ข้อความ ลายเซ็น และตราประทับ" },
  { id: "documents-defaults", label: "ค่าเริ่มต้นเอกสาร" },
] as const;

/**
 * Compact in-page navigation for the four document-settings groups. Sticks
 * immediately under the app top bar (top-14 = its 56px height, z-20 below the
 * top bar's z-30) and scrolls horizontally inside its own row on narrow
 * screens so the page never overflows sideways.
 */
export function DocumentsSectionNav() {
  return (
    <nav
      aria-label="หัวข้อการตั้งค่ารูปแบบเอกสาร"
      className="sticky top-14 z-20 rounded-card border border-card-border bg-white/95 p-1 backdrop-blur"
    >
      <div className="no-scrollbar flex gap-1 overflow-x-auto">
        {SECTIONS.map((section) => (
          <a
            key={section.id}
            href={`#${section.id}`}
            className="inline-flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-control px-3 py-2 text-label font-medium text-ink-600 transition-colors hover:bg-ink-50 hover:text-ink-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 md:min-h-9"
          >
            {section.label}
          </a>
        ))}
      </div>
    </nav>
  );
}
