import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import AboutPage from "./components/AboutPage";
import PrivacyPage from "./components/PrivacyPage";
import "./index.css";

const INFO_ROUTES: Record<string, React.ComponentType> = {
  "/about": AboutPage,
  "/privacy": PrivacyPage,
};

function Route() {
  const path = window.location.pathname.replace(/\/+$/, "");
  const Info = INFO_ROUTES[path];
  return Info ? <Info /> : <App />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Route />
  </StrictMode>,
);
