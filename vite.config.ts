import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Resolve the npm package root for a module id (handles scoped packages and
 * Windows/POSIX separators). Chunking by exact package keeps React's ecosystem
 * (react, react-dom, scheduler, lucide-react) in one acyclic chunk; matching
 * by substring (`id.includes("react")`) accidentally split scheduler out and
 * pulled react-router's @remix-run/router into `vendor`, creating a
 * react-vendor <-> vendor import cycle.
 */
function packageName(id: string): string | null {
  const match = id.match(/[\\/]node_modules[\\/]((?:@[^\\/]+[\\/][^\\/]+)|[^\\/]+)/);
  return match ? match[1].replace(/\\/g, "/") : null;
}

export default defineConfig({
  base: "/",
  plugins: [react()],
  esbuild: {
    target: "safari15",
  },
  resolve: {
    alias: {
      "@": "/src",
    },
    preserveSymlinks: true,
  },
  server: {
    proxy: {
      "/api": {
        target: "http://localhost:8787",
        changeOrigin: true,
        xfwd: true,
      },
    },
  },
  build: {
    target: ["es2020", "safari15"],
    modulePreload: false,
    cssCodeSplit: false,
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Virtual Vite helpers have no package path. Left to Rollup they
          // merged into the `pdf` (jspdf) chunk, which made the entry module
          // statically load the whole 342 kB jspdf bundle on every page —
          // including the lean server-side PDF export root. Pin them to a
          // small, always-needed chunk instead.
          if (id.includes("vite/preload-helper") || id.includes("vite/modulepreload-polyfill")) {
            return "react-vendor";
          }
          const pkg = packageName(id);
          if (!pkg) return undefined;
          if (pkg === "exceljs") return "excel-export";
          if (pkg === "jspdf") return "pdf";
          if (pkg === "pdf-lib") return "pdf-merge";
          if (pkg === "html2canvas") return "html-render";
          if (pkg === "jszip") return "zip";
          if (pkg === "@supabase/supabase-js" || pkg.startsWith("@supabase/")) return "supabase";
          if (
            pkg === "react-router-dom" ||
            pkg === "react-router" ||
            pkg === "@remix-run/router"
          ) {
            return "router";
          }
          // React ecosystem in one acyclic chunk (scheduler MUST live here:
          // react-dom imports it synchronously; when it was in `vendor`, the
          // dynamic-import boot order initialized react-vendor before vendor
          // and crashed with `Cannot set properties of undefined
          // (setting 'unstable_now')`).
          if (
            pkg === "react" ||
            pkg === "react-dom" ||
            pkg === "scheduler" ||
            pkg === "lucide-react"
          ) {
            return "react-vendor";
          }
          return "vendor";
        },
      },
    },
  },
});
