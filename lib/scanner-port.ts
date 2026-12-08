export const CP210X_VENDOR_ID = 0x10c4;
export const CP210X_PRODUCT_ID = 0xea60;

export function isCp210x(port: SerialPort): boolean {
  const info = port.getInfo();
  return info.usbVendorId === CP210X_VENDOR_ID && info.usbProductId === CP210X_PRODUCT_ID;
}

export function requestCp210xPort(serial: Pick<Serial, "requestPort">): Promise<SerialPort> {
  return serial.requestPort({
    filters: [{ usbVendorId: CP210X_VENDOR_ID, usbProductId: CP210X_PRODUCT_ID }],
  });
}

export async function selectCp210xPort(serial: Pick<Serial, "getPorts" | "requestPort">): Promise<SerialPort> {
  const available = (await serial.getPorts()).filter(isCp210x);
  return available.length === 1 ? available[0] : requestCp210xPort(serial);
}
