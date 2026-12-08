export const POST_FLASH_RESET_SEQUENCE = "D0|R1|W120|R0|W650|D0";

type ResetLoader = {
  after(mode: "custom_reset", usingUsbOtg: boolean, sequence: string): Promise<void>;
};

type ResetTransport = {
  disconnect(): Promise<void>;
};

export async function resetAndDisconnectScanner(loader: ResetLoader, transport: ResetTransport): Promise<void> {
  await loader.after("custom_reset", false, POST_FLASH_RESET_SEQUENCE);
  try {
    await transport.disconnect();
  } catch {
    // A successful reset can make the browser observe the USB device as gone
    // before it has finished closing the serial port.
  }
}
