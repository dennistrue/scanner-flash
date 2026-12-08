export type SerialAccessIssue = "blocked" | "no-selection";

export function serialAccessIssue(error: unknown): SerialAccessIssue | undefined {
  if (!(error instanceof DOMException)) return undefined;
  if (error.name === "SecurityError" || error.name === "NotAllowedError") return "blocked";
  // Chromium also returns NotFoundError when site policy suppresses the chooser.
  // It cannot be distinguished reliably from the user cancelling the chooser.
  if (error.name === "NotFoundError") return "no-selection";
  return undefined;
}
