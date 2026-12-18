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
const exportTarget = parsePrintExportTarget(window.location.pathname, window.location.search);

async function boot() {
  const root = ReactDOM.createRoot(rootElement);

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

void boot();
