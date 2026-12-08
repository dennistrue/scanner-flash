import { CP210X_PRODUCT_ID, CP210X_VENDOR_ID } from "./scanner-port";

const CP210X_FILTER = { vendorId: CP210X_VENDOR_ID, productId: CP210X_PRODUCT_ID };
const UART_ENABLE = 0x00;
const SET_MODEM_HANDSHAKE = 0x07;
const WRITE_DTR_AND_RTS = 0x0300;
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type Endpoint = {
  direction: "in" | "out";
  endpointNumber: number;
  type: string;
};

export type UsbResetDevice = {
  vendorId: number;
  productId: number;
  configuration: { interfaces: readonly {
    interfaceNumber: number;
    alternates: readonly { interfaceClass: number }[];
    alternate: { interfaceClass: number; endpoints: readonly Endpoint[] };
  }[] } | null;
  open(): Promise<void>;
  close(): Promise<void>;
  claimInterface(interfaceNumber: number): Promise<void>;
  releaseInterface(interfaceNumber: number): Promise<void>;
  controlTransferOut(setup: {
    requestType: "vendor"; recipient: "interface"; request: number; value: number; index: number;
  }, data?: BufferSource): Promise<{ status: string }>;
  transferIn(endpoint: number, length: number): Promise<{ status: string; data?: DataView }>;
  transferOut(endpoint: number, buffer: BufferSource): Promise<{ status: string; bytesWritten: number }>;
};

type UsbResetAccess = {
  getDevices(): Promise<UsbResetDevice[]>;
  addEventListener(type: "disconnect", listener: (event: Event & { device: UsbResetDevice }) => void): void;
  removeEventListener(type: "disconnect", listener: (event: Event & { device: UsbResetDevice }) => void): void;
  requestDevice(options: { filters: Array<typeof CP210X_FILTER> }): Promise<UsbResetDevice>;
};

export function usbResetAccess(navigator: Navigator): UsbResetAccess | undefined {
  return (navigator as Navigator & { usb?: UsbResetAccess }).usb;
}

export async function selectUsbResetDevice(usb: Pick<UsbResetAccess, "getDevices" | "requestDevice">): Promise<UsbResetDevice> {
  const available = (await usb.getDevices()).filter(({ vendorId, productId }) =>
    vendorId === CP210X_VENDOR_ID && productId === CP210X_PRODUCT_ID);
  return available.length === 1 ? available[0] : usb.requestDevice({ filters: [CP210X_FILTER] });
}

export async function pulseCp210xReset(
  setLines: (mask: number) => Promise<void>,
  mode: "programming" | "normal",
  wait = delay,
  bootHold = 90,
): Promise<void> {
  try {
    await setLines(0);
    if (mode === "programming") await setLines(3);
    await setLines(2); // Assert RTS and release DTR to hold the ESP32 in reset.
    await wait(100);
    if (mode === "programming") {
      await setLines(1); // Release reset and assert BOOT in one CP210x request.
      await wait(Math.max(bootHold, 90));
    }
  } finally {
    await setLines(0);
  }
}

export async function resetViaCp210x(
  device: UsbResetDevice,
  mode: "programming" | "normal",
  wait = delay,
): Promise<void> {
  if (device.vendorId !== CP210X_VENDOR_ID || device.productId !== CP210X_PRODUCT_ID) {
    throw new Error("The selected USB device is not a scanner bridge.");
  }
  await device.open();
  try {
    const interfaces = device.configuration?.interfaces.filter((entry) =>
      entry.alternates.some((alternate) => alternate.interfaceClass === 0xff));
    if (interfaces?.length !== 1) throw new Error("Could not identify the scanner bridge's USB interface.");
    const index = interfaces[0].interfaceNumber;
    await device.claimInterface(index);
    try {
      const transfer = async (request: number, value: number) => {
        const result = await device.controlTransferOut({
          requestType: "vendor", recipient: "interface", request, value, index,
        });
        if (result.status !== "ok") throw new Error("The scanner bridge did not accept the USB reset command.");
      };
      // CP210x AN571 SET_MHS writes both modem lines in a single USB request.
      // Web Serial can split an opposing DTR/RTS change into two operations.
      const setLines = (mask: number) => transfer(SET_MODEM_HANDSHAKE, WRITE_DTR_AND_RTS | mask);
      await transfer(UART_ENABLE, 1);
      await pulseCp210xReset(setLines, mode, wait);
    } finally {
      await device.releaseInterface(index);
    }
  } finally {
    await device.close();
  }
}
