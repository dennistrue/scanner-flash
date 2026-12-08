export type DiagnosticLevel = "info" | "warn" | "error" | "esptool";

export type DiagnosticEntry = {
  id: number;
  timestamp: string;
  level: DiagnosticLevel;
  message: string;
};

export function cleanDiagnosticText(value: unknown): string {
  const input = String(value ?? "");
  let output = "";
  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index);
    if (code === 27 && input[index + 1] === "[") {
      index += 2;
      while (index < input.length && (input.charCodeAt(index) < 64 || input.charCodeAt(index) > 126)) index += 1;
      continue;
    }
    if (code === 9 || code === 10 || code >= 32 && code !== 127) output += input[index];
  }
  return output.trim();
}

export function formatDiagnosticEntry(entry: DiagnosticEntry): string {
  return `[${entry.timestamp}] [${entry.level.toUpperCase()}] ${cleanDiagnosticText(entry.message)}`;
}

export function describeDiagnosticError(error: unknown): string {
  if (error instanceof DOMException) return `${error.name}: ${error.message}`;
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return cleanDiagnosticText(error) || "Unknown error";
}

export function formatUsbId(value: number | undefined): string {
  return value === undefined ? "unknown" : `0x${value.toString(16).padStart(4, "0")}`;
}

export function describeDisconnect(source: "browser serial" | "USB transport", phase: string): string {
  return `${source} disconnect during ${phase}.`;
}
