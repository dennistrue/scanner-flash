import assert from "node:assert/strict";
import test from "node:test";
import { POST_FLASH_RESET_SEQUENCE, resetAndDisconnectScanner } from "../lib/scanner-reset";

test("post-flash reset pulses reset with the boot pin released before disconnect", async () => {
  const calls: string[] = [];
  const loader = {
    async after(mode: "custom_reset", usingUsbOtg: boolean, sequence: string) {
      calls.push(`after:${mode}:${usingUsbOtg}:${sequence}`);
    },
  };
  const transport = {
    async disconnect() {
      calls.push("disconnect");
    },
  };

  await resetAndDisconnectScanner(loader, transport);

  assert.equal(POST_FLASH_RESET_SEQUENCE, "D0|R1|W120|R0|W650|D0");
  assert.deepEqual(calls, [`after:custom_reset:false:${POST_FLASH_RESET_SEQUENCE}`, "disconnect"]);
});

test("a USB disappearance during disconnect does not turn a verified flash into a failure", async () => {
  const loader = {
    async after() {},
  };
  const transport = {
    async disconnect() {
      throw new Error("The device has been lost");
    },
  };

  await assert.doesNotReject(resetAndDisconnectScanner(loader, transport));
});
