import { CP210X_PRODUCT_ID, CP210X_VENDOR_ID } from "./scanner-port";
import { pulseCp210xReset, type UsbResetDevice } from "./cp210x-reset";

const UART_ENABLE = 0x00;
const SET_LINE_CONTROL = 0x03;
const SET_MODEM_HANDSHAKE = 0x07;
const SET_FLOW_CONTROL = 0x13;
const SET_EVENT_INSERTION = 0x15;
const SET_BAUD_RATE = 0x1e;
// Exposes the subset of SerialPort that esptool-js Transport consumes.
export class Cp210xUsbPort implements Pick<SerialPort, "getInfo" | "open" | "close" | "readable" | "writable" | "setSignals"> {
  readable: ReadableStream<Uint8Array> | null = null;
  writable: WritableStream<Uint8Array> | null = null;
  private interfaceNumber: number | null = null;

  constructor(readonly device: UsbResetDevice) {
    if (device.vendorId !== CP210X_VENDOR_ID || device.productId !== CP210X_PRODUCT_ID) throw new Error("The selected USB device is not a scanner bridge.");
  }

  getInfo(): SerialPortInfo {
    return { usbVendorId: this.device.vendorId, usbProductId: this.device.productId };
  }

  async open({ baudRate }: SerialOptions): Promise<void> {
    await this.device.open();
    try {
      const interfaces = this.device.configuration?.interfaces.filter((entry) => entry.alternate.interfaceClass === 0xff);
      if (interfaces?.length !== 1) throw new Error("Could not identify the scanner bridge's USB interface.");
      const { interfaceNumber, alternate } = interfaces[0];
      const input = alternate.endpoints.find((endpoint) => endpoint.type === "bulk" && endpoint.direction === "in");
      const output = alternate.endpoints.find((endpoint) => endpoint.type === "bulk" && endpoint.direction === "out");
      if (!input || !output) throw new Error("The scanner bridge is missing its data endpoints.");
      await this.device.claimInterface(interfaceNumber);
      this.interfaceNumber = interfaceNumber;

      const rate = new DataView(new ArrayBuffer(4));
      rate.setUint32(0, baudRate, true);
      // Silicon Labs AN571. Configure an 8N1 UART with manual DTR/RTS and no flow control.
      await this.command(UART_ENABLE, 1);
      await this.command(SET_LINE_CONTROL, 0x0800);
      await this.command(SET_FLOW_CONTROL, 0, new Uint8Array(16));
      await this.command(SET_EVENT_INSERTION, 0);
      await this.command(SET_BAUD_RATE, 0, rate);

      let reading = true;
      this.readable = new ReadableStream({
        pull: async (controller) => {
          const result = await this.device.transferIn(input.endpointNumber, 256);
          if (!reading) return;
          if (result.status !== "ok" || !result.data) throw new Error("Reading from the scanner's USB bridge failed.");
          if (result.data.byteLength) {
            controller.enqueue(new Uint8Array(result.data.buffer, result.data.byteOffset, result.data.byteLength));
          }
        },
        cancel() { reading = false; },
      });
      this.writable = new WritableStream({
        write: async (bytes: Uint8Array) => {
          const result = await this.device.transferOut(output.endpointNumber, new Uint8Array(bytes));
          if (result.status !== "ok" || result.bytesWritten !== bytes.byteLength) {
            throw new Error("Writing to the scanner's USB bridge failed.");
          }
        },
      });
    } catch (error) {
      await this.close().catch(() => undefined);
      throw error;
    }
  }

  async close(): Promise<void> {
    this.readable = null;
    this.writable = null;
    this.interfaceNumber = null;
    // Closing cancels the outstanding bulk read and releases the interface.
    await this.device.close();
  }

  async setSignals({ dataTerminalReady, requestToSend }: SerialOutputSignals): Promise<void> {
    const dtr = dataTerminalReady === undefined ? 0 : 0x0100 | Number(dataTerminalReady);
    const rts = requestToSend === undefined ? 0 : 0x0200 | (Number(requestToSend) << 1);
    await this.command(SET_MODEM_HANDSHAKE, dtr | rts);
  }

  async programmingReset(bootHold: number): Promise<void> {
    await pulseCp210xReset((mask) => this.command(SET_MODEM_HANDSHAKE, 0x0300 | mask), "programming", undefined, bootHold);
  }

  private async command(request: number, value: number, data?: BufferSource): Promise<void> {
    if (this.interfaceNumber === null) throw new Error("The scanner's USB bridge is closed.");
    const result = await this.device.controlTransferOut({
      requestType: "vendor", recipient: "interface", request, value, index: this.interfaceNumber,
    }, data);
    if (result.status !== "ok") throw new Error("The scanner bridge did not accept a USB control command.");
  }
}
