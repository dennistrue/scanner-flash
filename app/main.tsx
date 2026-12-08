import { createRoot } from "react-dom/client";
import { ScannerFlasher } from "./ScannerFlasher";
import "./globals.css";

const container = document.getElementById("root");
if (!container) throw new Error("Scanner Flasher root is missing.");

const advanced = new URLSearchParams(location.search).has("diagnostics");
createRoot(container).render(<ScannerFlasher advanced={advanced} />);
