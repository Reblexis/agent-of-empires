// Import order matters: logging, then token capture, then legacy URL redirect.
import "./logging-init";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./lib/token";
import "./lib/legacySessionRedirect";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { ToastBusBridge, ToastProvider } from "./components/Toasts";
import { installFetchErrorToasts } from "./lib/fetchInterceptor";
import { installEditingFocus } from "./lib/editingFocus";
import "./index.css";
import "./styles/charter-tokens.css";
import "./styles/look.css";

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js");
  // Its first visit loaded before the worker ran; parts opened later are kept as they load.
  window.addEventListener("load", () => {
    void navigator.serviceWorker.ready.then(({ active }) => {
      const paths = performance
        .getEntriesByType("resource")
        .map((entry) => new URL(entry.name))
        .filter((url) => url.origin === location.origin)
        .map((url) => url.pathname);
      active?.postMessage({ type: "aoe-keep", paths: [...new Set(paths)] });
    });
  });
}

installFetchErrorToasts();
installEditingFocus();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <ToastProvider>
        <ToastBusBridge />
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </ToastProvider>
    </ErrorBoundary>
  </StrictMode>,
);
