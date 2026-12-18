import React from "react";
import ReactDOM from "react-dom/client";
import "./index.css";
import {
  applyPrintExportDocumentClasses,
  parsePrintExportTarget,
} from "./lib/printExportRoute";

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}

const rootElement = document.getElementById("root")!;
const root = ReactDOM.createRoot(rootElement);
const exportTarget = parsePrintExportTarget(window.location.pathname, window.location.search);

function BootErrorCard({ exportMode }: { exportMode: boolean }) {
  return (
    <div className="min-h-screen bg-page-bg px-6 py-10">
      <div className="mx-auto max-w-3xl rounded-card border border-line bg-paper p-8">
        <h1 className="text-subtitle font-semibold text-ink-900">
          {exportMode ? "ไม่สามารถเปิดหน้าเอกสารได้" : "ไม่สามารถเปิดระบบได้"}
        </h1>
        <p className="mt-3 text-body text-ink-600">
          {exportMode
            ? "โหลดหน้าเอกสารสำหรับสร้าง PDF ไม่สำเร็จ กรุณาลองรีเฟรชหน้านี้"
            : "โหลดหน้าเว็บไม่สำเร็จ กรุณาลองรีเฟรชหน้านี้"}
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-6 rounded-control border border-line px-4 py-2 text-body text-ink-700 hover:bg-paper-field"
        >
          ลองใหม่
        </button>
      </div>
    </div>
  );
}

async function boot() {
  // Server-side PDF render: mount only the lean export root — no AuthProvider,
  // workspace bootstrap queries, toast provider or app shell.
  if (exportTarget) {
    applyPrintExportDocumentClasses();
    const { PrintExportRoot } = await import("./app/(client)/documents/print-export");
    root.render(<PrintExportRoot target={exportTarget} />);
    return;
  }

  const [{ BrowserRouter }, { ToastProvider }, { AuthProvider }, { default: App }] = await Promise.all([
    import("react-router-dom"),
    import("./hooks/useToast"),
    import("./hooks/useAuth"),
    import("./App"),
  ]);

  root.render(
    <ToastProvider>
      <BrowserRouter>
        <AuthProvider>
          <App />
        </AuthProvider>
      </BrowserRouter>
    </ToastProvider>,
  );
}

void boot().catch((error) => {
  console.error("[boot] failed to start application", {
    exportMode: Boolean(exportTarget),
    error,
  });
  try {
    root.render(<BootErrorCard exportMode={Boolean(exportTarget)} />);
  } catch (renderError) {
    console.error("[boot] failed to render error card", renderError);
    rootElement.textContent = exportTarget
      ? "ไม่สามารถเปิดหน้าเอกสารได้ กรุณาลองรีเฟรชหน้านี้"
      : "ไม่สามารถเปิดระบบได้ กรุณาลองรีเฟรชหน้านี้";
  }
});
