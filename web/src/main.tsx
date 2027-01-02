import "@fontsource-variable/archivo/wdth.css";
import "./styles/tokens.css";
import "./styles/ui.css";
import "./styles/chess.css";
import "./styles/app.css";
import "./styles/landing.css";
import * as Tooltip from "@radix-ui/react-tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { App } from "./App";
import { ToastProvider } from "./components/ui/Toasts";
import { shouldRetry } from "./lib/api";
import { API_URL } from "./lib/http";
import { reloadOnStalePage } from "./lib/stalePage";

reloadOnStalePage();

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, retry: shouldRetry } },
});

// A sleeping backend can take a minute to start, so wake it before it is needed
void fetch(`${API_URL}/health`).catch(() => {});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <Tooltip.Provider delayDuration={400}>
        <BrowserRouter>
          <ToastProvider>
            <App />
          </ToastProvider>
        </BrowserRouter>
      </Tooltip.Provider>
    </QueryClientProvider>
  </StrictMode>,
);
