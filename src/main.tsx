import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import PrivacyPage from "./components/PrivacyPage";
import "./index.css";

const AboutPage = lazy(() => import("./components/AboutPage"));

const INFO_ROUTES: Record<string, React.ComponentType> = {
  "/about": AboutPage,
  "/privacy": PrivacyPage,
};

function Route() {
  const path = window.location.pathname.replace(/\/+$/, "");
  const Info = INFO_ROUTES[path];
  return Info ? <Suspense fallback={null}><Info /></Suspense> : <App />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Route />
  </StrictMode>,
);
