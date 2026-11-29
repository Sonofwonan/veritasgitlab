import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";
import { applySiteTheme, loadStoredSiteTheme } from "./lib/site-theme";

applySiteTheme(loadStoredSiteTheme(), false);

createRoot(document.getElementById("root")!).render(<App />);
