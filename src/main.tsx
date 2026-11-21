import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import AboutPage from "./components/AboutPage";
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {window.location.pathname.replace(/\/+$/, "") === "/about" ? <AboutPage /> : <App />}
  </StrictMode>,
);
