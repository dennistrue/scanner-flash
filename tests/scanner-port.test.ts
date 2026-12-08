import assert from "node:assert/strict";
import test from "node:test";
import { CP210X_PRODUCT_ID, CP210X_VENDOR_ID, selectCp210xPort } from "../lib/scanner-port";

test("refresh uses the filtered chooser when access has not been granted", async () => {
  const expectedPort = {} as SerialPort;
  let receivedOptions: SerialPortRequestOptions | undefined;
  const serial = {
    getPorts: async () => [],
    requestPort: async (options?: SerialPortRequestOptions) => {
      receivedOptions = options;
      return expectedPort;
    },
  };

  const selectedPort = await selectCp210xPort(serial);

  assert.equal(selectedPort, expectedPort);
  assert.deepEqual(receivedOptions, {
    filters: [{ usbVendorId: CP210X_VENDOR_ID, usbProductId: CP210X_PRODUCT_ID }],
  });
});

test("refresh reuses the only authorized scanner and never picks between two scanners", async () => {
  const scanner = { getInfo: () => ({ usbVendorId: CP210X_VENDOR_ID, usbProductId: CP210X_PRODUCT_ID }) } as SerialPort;
  const unrelated = { getInfo: () => ({ usbVendorId: 1, usbProductId: 2 }) } as SerialPort;
  const selected = {} as SerialPort;
  let options: SerialPortRequestOptions | undefined;
  const requestPort = async (filters?: SerialPortRequestOptions) => {
    options = filters;
    return selected;
  };
  assert.equal(await selectCp210xPort({ getPorts: async () => [unrelated, scanner], requestPort }), scanner);
  assert.equal(options, undefined);
  assert.equal(await selectCp210xPort({ getPorts: async () => [scanner, scanner], requestPort }), selected);
  assert.deepEqual(options, { filters: [{ usbVendorId: CP210X_VENDOR_ID, usbProductId: CP210X_PRODUCT_ID }] });
});
