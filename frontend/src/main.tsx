import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";

const container = document.getElementById("root");
if (!container) {
  throw new Error("Root element was not found.");
}

// StrictMode is intentionally not used: the player page opens native playback
// on mount, and double-invoked effects would start/stop MPV twice in dev.
createRoot(container).render(<App />);
