import assert from "node:assert/strict";
import test from "node:test";
import { resetViaCp210x, selectUsbResetDevice, type UsbResetDevice } from "../lib/cp210x-reset";

function bridge(operations: string[]): UsbResetDevice {
  return {
    vendorId: 0x10c4, productId: 0xea60,
    configuration: { interfaces: [{
      interfaceNumber: 0,
      alternates: [{ interfaceClass: 0xff }],
      alternate: { interfaceClass: 0xff, endpoints: [
        { type: "bulk", direction: "in", endpointNumber: 1 },
        { type: "bulk", direction: "out", endpointNumber: 1 },
      ] },
    }] },
    async transferIn() { return { status: "ok", data: new DataView(new ArrayBuffer(0)) }; },
    async transferOut(_ep, data) { return { status: "ok", bytesWritten: data.byteLength }; },
    async open() { operations.push("open"); },
    async close() { operations.push("close"); },
    async claimInterface(index) { operations.push(`claim ${index}`); },
    async releaseInterface(index) { operations.push(`release ${index}`); },
    async controlTransferOut({ requestType, recipient, request, value, index }) {
      assert.equal(requestType, "vendor");
      assert.equal(recipient, "interface");
      assert.equal(index, 0);
      operations.push(`${request} 0x${value.toString(16)}`);
      return { status: "ok" };
    },
  };
}

test("USB reset changes BOOT and reset together and releases the bridge before serial sync", async () => {
  const operations: string[] = [];
  await resetViaCp210x(bridge(operations), "programming", async (ms) => { operations.push(`wait ${ms}`); });
  assert.deepEqual(operations, [
    "open", "claim 0", "0 0x1", "7 0x300", "7 0x303", "7 0x302", "wait 100",
    "7 0x301", "wait 90", "7 0x300", "release 0", "close",
  ]);
});

test("normal reset releases both lines even after a transfer failure", async () => {
  const operations: string[] = [];
  const device = bridge(operations);
  const transfer = device.controlTransferOut;
  device.controlTransferOut = async (command) => {
    const result = await transfer(command);
    return command.value === 0x302 ? { status: "stall" } : result;
  };
  await assert.rejects(resetViaCp210x(device, "normal", async () => {}), /did not accept/);
  assert.deepEqual(operations, [
    "open", "claim 0", "0 0x1", "7 0x300", "7 0x302", "7 0x300", "release 0", "close",
  ]);
});

test("automatic reset reuses the only authorized scanner, otherwise asks for the bridge", async () => {
  const authorized = bridge([]);
  const other = { ...bridge([]), productId: 1 };
  const chosen = bridge([]);
  let requests = 0;
  const requestDevice = async (options: { filters: Array<{ vendorId: number; productId: number }> }) => {
    requests++;
    assert.deepEqual(options, { filters: [{ vendorId: 0x10c4, productId: 0xea60 }] });
    return chosen;
  };
  assert.equal(await selectUsbResetDevice({ getDevices: async () => [authorized, other], requestDevice }), authorized);
  assert.equal(requests, 0);
  assert.equal(await selectUsbResetDevice({ getDevices: async () => [other], requestDevice }), chosen);
  assert.equal(await selectUsbResetDevice({ getDevices: async () => [authorized, chosen], requestDevice }), chosen);
  assert.equal(requests, 2);
});

test("the direct USB port initializes the UART and sends data through the selected bridge", async () => {
  const { Cp210xUsbPort } = await import("../lib/cp210x-usb");
  const operations: string[] = [];
  const device = bridge(operations);
  const control = device.controlTransferOut;
  device.controlTransferOut = async (setup, data) => {
    if (setup.request === 0x1e) {
      assert.ok(data instanceof DataView);
      assert.equal(data.getUint32(0, true), 115200);
    }
    return control(setup, data);
  };
  device.transferIn = async (endpoint, length) => {
    assert.equal(endpoint, 1);
    assert.equal(length, 256);
    return { status: "ok", data: new DataView(Uint8Array.of(0xc0, 0x08, 0xc0).buffer) };
  };
  device.transferOut = async (endpoint, data) => {
    assert.equal(endpoint, 1);
    assert.deepEqual(data, Uint8Array.of(0xc0, 0x08, 0xc0));
    return { status: "ok", bytesWritten: data.byteLength };
  };

  const port = new Cp210xUsbPort(device);
  await port.open({ baudRate: 115200 });
  assert.deepEqual(operations, ["open", "claim 0", "0 0x1", "3 0x800", "19 0x0", "21 0x0", "30 0x0"]);
  await port.setSignals({ dataTerminalReady: true, requestToSend: false });
  assert.equal(operations.at(-1), "7 0x301");
  const reader = port.readable!.getReader();
  const writer = port.writable!.getWriter();
  const packet = Uint8Array.of(0xc0, 0x08, 0xc0);
  assert.deepEqual((await reader.read()).value, packet);
  await writer.write(packet);
  await reader.cancel();
  reader.releaseLock();
  writer.releaseLock();
  await port.close();
  assert.equal(port.readable, null);
  assert.equal(port.writable, null);
  assert.equal(operations.at(-1), "close");
});
