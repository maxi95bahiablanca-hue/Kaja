import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { Page } from "./Page";
import "./styles.css";

// /demo is the app (a link shared before the app had its own page): the
// server answers it with the site, so the site sends it on.
if (/^\/demo\/?$/.test(window.location.pathname)) window.location.replace(`/app.html${window.location.hash}`);
// /pitch without its slash (as printed under a QR code) is the slides.
if (window.location.pathname === "/pitch") window.location.replace(`/pitch/${window.location.hash}`);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Page />
  </StrictMode>,
);
