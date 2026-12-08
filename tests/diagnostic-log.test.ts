import assert from "node:assert/strict";
import test from "node:test";
import {
  cleanDiagnosticText,
  describeDisconnect,
  describeDiagnosticError,
  formatDiagnosticEntry,
  formatUsbId,
} from "../lib/diagnostic-log";

test("diagnostic formatting removes terminal control sequences", () => {
  assert.equal(cleanDiagnosticText("\u001b[31mConnecting\r\n\u0000"), "Connecting");
  assert.equal(
    formatDiagnosticEntry({ id: 1, timestamp: "2026-08-11T08:00:00.000Z", level: "warn", message: "USB lost" }),
    "[2026-08-11T08:00:00.000Z] [WARN] USB lost",
  );
});

test("disconnect diagnostics retain the active failure phase", () => {
  for (const phase of [
    "connecting to ESP32 bootloader",
    "writing flash",
    "verifying flash MD5",
    "resetting and disconnecting scanner",
  ]) {
    assert.equal(describeDisconnect("USB transport", phase), `USB transport disconnect during ${phase}.`);
    assert.equal(describeDisconnect("browser serial", phase), `browser serial disconnect during ${phase}.`);
  }
});

test("diagnostic helpers preserve actionable error and USB details", () => {
  assert.equal(describeDiagnosticError(new Error("The device has been lost")), "Error: The device has been lost");
  assert.equal(formatUsbId(0x10c4), "0x10c4");
  assert.equal(formatUsbId(undefined), "unknown");
});
