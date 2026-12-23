import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import { SITE_URL } from "@/lib/siteUrls";
import "./index.css";

const MARKETING_ROUTES = new Set(["/about", "/about-splash", "/about-legacy", "/privacy", "/shop"]);

function Route() {
  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  if (SITE_URL !== "/" && MARKETING_ROUTES.has(path)) {
    window.location.replace(`${SITE_URL}${path}${window.location.search}${window.location.hash}`);
    return null;
  }
  return <App />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Route />
  </StrictMode>,
);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Route />
  </StrictMode>,
);
