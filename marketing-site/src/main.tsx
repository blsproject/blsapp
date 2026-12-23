import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";

import AboutSplashPage from "./components/AboutSplashPage";
import PrivacySplashPage from "./components/PrivacySplashPage";
import ShopSplashPage from "./components/ShopSplashPage";
import SplashPage from "./components/SplashPage";
import "./index.css";

const AboutPage = lazy(() => import("./components/AboutPage"));

// Marketing-only router. The editor App is intentionally never imported here.
const ROUTES: Record<string, React.ComponentType> = {
  "/": SplashPage,
  "/about": AboutSplashPage,
  "/about-splash": AboutSplashPage,
  "/about-legacy": AboutPage,
  "/privacy": PrivacySplashPage,
  "/shop": ShopSplashPage,
};

function Route() {
  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  const Page = ROUTES[path] ?? SplashPage;
  return (
    <Suspense fallback={null}>
      <Page />
    </Suspense>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Route />
  </StrictMode>,
);
