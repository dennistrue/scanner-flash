export type PayloadName = "app" | "bootloader" | "partitionTable" | "otaData" | "storage";

export type PayloadSpec = {
  file: string;
  size: number;
  sha256: string;
  md5: string;
};

export type ReleaseManifest = {
  schema: number;
  releaseId: string;
  releaseLabel: string;
  status: "test" | "release";
  espVisibleVersion: string;
  dsp: { version: number; encrypted: boolean; sha256: string };
  flash: { chip: string; flashSize: string; flashMode: "dio"; flashFrequency: "40m" };
  payloads: Record<PayloadName, PayloadSpec>;
};

export const RELEASE_ID = "ep42-ff-display-factor-20261208";
export const APP_SHA = "f4f3f1ccd52c89f2523483b163d9e1711f928376012abf65ae00d738b6328037";
const releaseBase = `${import.meta.env.BASE_URL}firmware/ep42/`;

export async function sha256(data: Uint8Array): Promise<string> {
  const buffer = new ArrayBuffer(data.byteLength);
  new Uint8Array(buffer).set(data);
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function loadManifest(): Promise<ReleaseManifest> {
  const response = await fetch(`${releaseBase}manifest.json`, { cache: "no-store" });
  if (!response.ok) throw new Error("The firmware manifest could not be downloaded.");
  const manifest = (await response.json()) as ReleaseManifest;
  if (manifest.schema !== 1 || manifest.status !== "release" || manifest.releaseId !== RELEASE_ID || manifest.payloads?.app?.sha256 !== APP_SHA) {
    throw new Error("The firmware manifest is not supported.");
  }
  return manifest;
}

export async function loadPayload(spec: PayloadSpec): Promise<Uint8Array> {
  if (!/^[a-z0-9_-]+\.bin$/u.test(spec.file)) throw new Error("The firmware filename is invalid.");
  const response = await fetch(`${releaseBase}${spec.file}`, { cache: "no-store" });
  if (!response.ok) throw new Error(`The firmware file ${spec.file} could not be downloaded.`);
  const data = new Uint8Array(await response.arrayBuffer());
  if (data.length !== spec.size) throw new Error(`The firmware file ${spec.file} has the wrong size.`);
  if (await sha256(data) !== spec.sha256.toLowerCase()) {
    throw new Error(`The firmware file ${spec.file} failed its integrity check.`);
  }
  return data;
}
