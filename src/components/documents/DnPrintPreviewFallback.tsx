import { Spinner } from "../ui/Spinner";

/**
 * Suspense fallback while the lazy DN preview chunk (modal + real print
 * templates) downloads on open. Matches the modal overlay veil.
 */
export function DnPrintPreviewFallback() {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30"
      role="status"
      aria-live="polite"
      aria-label="กำลังโหลดตัวอย่างใบส่งของ"
    >
      <Spinner />
    </div>
  );
}
