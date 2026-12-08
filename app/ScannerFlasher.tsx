"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ESPLoader, Transport } from "esptool-js";
import {
  APP_DESCRIPTOR_SIZE,
  FALLBACK_APP_ADDRESS,
  PARTITION_TABLE_ADDRESS,
  PARTITION_TABLE_SIZE,
  classifyScannerLayout,
  parseAppDescriptor,
  parsePartitionTable,
  scannerAppOffsets,
  type LayoutKind,
  type Partition,
} from "@/lib/scanner-layout";
import {
  loadManifest,
  loadPayload,
  type PayloadName,
  type PayloadSpec,
  type ReleaseManifest,
} from "@/lib/release";
import {
  cleanDiagnosticText,
  describeDisconnect,
  describeDiagnosticError,
  formatDiagnosticEntry,
  formatUsbId,
  type DiagnosticEntry,
  type DiagnosticLevel,
} from "@/lib/diagnostic-log";
import { isCp210x, selectCp210xPort } from "@/lib/scanner-port";
import { resetAndDisconnectScanner } from "@/lib/scanner-reset";
import { serialAccessIssue, type SerialAccessIssue } from "@/lib/serial-access";
import { resetViaCp210x, selectUsbResetDevice, usbResetAccess, type UsbResetDevice } from "@/lib/cp210x-reset";
import { Cp210xUsbPort } from "@/lib/cp210x-usb";
import { SerialAccessHelp } from "./SerialAccessHelp";

const BAUD_RATE = 921600;
const MAC_USB_BAUD_RATE = 115200;

type Stage = "idle" | "connected" | "working" | "success" | "error" | "unsupported";

type Status = {
  stage: Stage;
  title: string;
  detail: string;
  accessIssue?: SerialAccessIssue;
};

type LoadedPayload = {
  name: PayloadName;
  spec: PayloadSpec;
  data: Uint8Array;
  address: number;
};

type DiagnosticWriter = (message: string, level?: DiagnosticLevel) => void;

const idleStatus: Status = {
  stage: "idle",
  title: "Ready to connect",
  detail: "Turn the scanner off. Connect USB—or leave it connected—then press Refresh.",
};

function readableError(error: unknown): string {
  if (error instanceof DOMException && error.name === "NotFoundError") {
    return "No scanner was selected. Press Refresh to try again. If no selection window appeared, see the access help below.";
  }
  if (serialAccessIssue(error) === "blocked") {
    return "Serial port access was blocked. Follow the access help below, then press Refresh again.";
  }
  if (error instanceof Error) return error.message;
  return "The update stopped unexpectedly. Reconnect the scanner and try again.";
}

function browserPlatform() {
  const platform = navigator.platform.toLowerCase();
  if (platform.includes("win")) return "windows";
  if (platform.includes("mac")) return "macos";
  return "other";
}

function browserFamily() {
  const userAgent = navigator.userAgent;
  if (/Edg\//u.test(userAgent)) return "edge";
  if (/Chrome\//u.test(userAgent)) return "chrome";
  return "other";
}

function payloadAddresses(): Record<PayloadName, number> {
  return {
    bootloader: 0x1000,
    partitionTable: 0x8000,
    app: 0x10000,
    otaData: 0x610000,
    storage: 0x612000,
  };
}

async function inspectScanner(
  loader: ESPLoader,
  diagnostic?: DiagnosticWriter,
): Promise<{ layout: LayoutKind; partitions: Partition[] }> {
  const chipName = loader.chip.CHIP_NAME;
  diagnostic?.(`Chip identified as ${chipName}.`);
  if (chipName !== "ESP32") {
    throw new Error("This USB device is not a supported Simplewire scanner.");
  }

  const flashSize = await loader.detectFlashSize();
  diagnostic?.(`Flash size detected as ${flashSize}.`);
  if (flashSize !== "16MB") {
    throw new Error("This device does not have the expected scanner flash memory.");
  }

  const tableData = await loader.readFlash(PARTITION_TABLE_ADDRESS, PARTITION_TABLE_SIZE);
  let partitions: Partition[] = [];
  try {
    partitions = parsePartitionTable(tableData);
    diagnostic?.(
      `Partition table: ${partitions
        .map((partition) => `${partition.label}@0x${partition.offset.toString(16)}/0x${partition.size.toString(16)}`)
        .join(", ")}.`,
    );
  } catch {
    // Very old scanners can have an unreadable or pre-production table. The
    // app descriptor below still has to prove that this is scanner firmware.
    diagnostic?.("Partition table could not be parsed; checking the fallback scanner app descriptor.", "warn");
  }

  const offsets = partitions.length ? scannerAppOffsets(partitions) : [FALLBACK_APP_ADDRESS];
  const descriptors = [];
  for (const offset of offsets.slice(0, 3)) {
    const data = await loader.readFlash(offset, APP_DESCRIPTOR_SIZE);
    const descriptor = parseAppDescriptor(data);
    descriptors.push(descriptor);
    diagnostic?.(
      descriptor
        ? `App descriptor at 0x${offset.toString(16)}: project=${descriptor.projectName}, version=${descriptor.version || "unknown"}.`
        : `No valid app descriptor at 0x${offset.toString(16)}.`,
      descriptor ? "info" : "warn",
    );
  }

  const layout = classifyScannerLayout(partitions, descriptors);
  diagnostic?.(`Scanner layout classified as ${layout}.`);
  return { layout, partitions };
}

async function fetchPayloads(
  manifest: ReleaseManifest,
  layout: LayoutKind,
  onProgress: (value: number) => void,
  diagnostic?: DiagnosticWriter,
): Promise<LoadedPayload[]> {
  const names: PayloadName[] =
    layout === "production"
      ? ["app", "otaData"]
      : ["bootloader", "partitionTable", "app", "otaData", "storage"];
  const addresses = payloadAddresses();
  const loaded: LoadedPayload[] = [];

  for (let index = 0; index < names.length; index += 1) {
    const name = names[index];
    const spec = manifest.payloads[name];
    diagnostic?.(`Downloading ${spec.file} (${spec.size} bytes).`);
    const data = await loadPayload(spec);
    loaded.push({ name, spec, data, address: addresses[name] });
    diagnostic?.(`Downloaded and SHA-256 verified ${spec.file}; target 0x${addresses[name].toString(16)}.`);
    onProgress(18 + Math.round(((index + 1) / names.length) * 12));
  }
  return loaded;
}

export function ScannerFlasher({ advanced = false }: { advanced?: boolean }) {
  const operationRef = useRef(false);
  const [status, setStatus] = useState<Status>(idleStatus);
  const [progress, setProgress] = useState(0);
  const [selectedPort, setSelectedPort] = useState<SerialPort | null>(null);
  const [selectedUsb, setSelectedUsb] = useState<UsbResetDevice | null>(null);
  const [serialFallback, setSerialFallback] = useState(false);
  const baudRate = selectedUsb ? MAC_USB_BAUD_RATE : BAUD_RATE;
  const [busy, setBusy] = useState(false);
  const [release, setRelease] = useState<ReleaseManifest | null>(null);
  const [supported, setSupported] = useState<boolean | null>(null);
  const [diagnostics, setDiagnostics] = useState<DiagnosticEntry[]>([]);
  const diagnosticIdRef = useRef(0);
  const activePhaseRef = useRef("idle");
  const terminalBufferRef = useRef("");
  const accessHelpRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!status.accessIssue) return;
    accessHelpRef.current?.focus({ preventScroll: true });
    accessHelpRef.current?.scrollIntoView({ block: "nearest" });
  }, [status]);

  const appendDiagnostic = useCallback(
    (message: string, level: DiagnosticLevel = "info") => {
      const cleaned = cleanDiagnosticText(message);
      if (!cleaned) return;
      diagnosticIdRef.current += 1;
      const entry: DiagnosticEntry = {
        id: diagnosticIdRef.current,
        timestamp: new Date().toISOString(),
        level,
        message: cleaned,
      };
      if (advanced) setDiagnostics((current) => [...current.slice(-799), entry]);
    },
    [advanced],
  );

  const diagnosticText = useMemo(
    () => diagnostics.map(formatDiagnosticEntry).join("\n"),
    [diagnostics],
  );

  const setDiagnosticPhase = useCallback(
    (phase: string) => {
      activePhaseRef.current = phase;
      appendDiagnostic(`Phase: ${phase}.`);
    },
    [appendDiagnostic],
  );

  useEffect(() => {
    const hasWebSerial =
      typeof window !== "undefined" &&
      typeof navigator !== "undefined" &&
      window.isSecureContext &&
      "serial" in navigator;
    queueMicrotask(() => setSupported(hasWebSerial));

    if (advanced) {
      appendDiagnostic(
        `Advanced diagnostic session started; browser=${browserFamily()}, platform=${browserPlatform()}, secureContext=${window.isSecureContext}.`,
      );
      appendDiagnostic(`User agent: ${navigator.userAgent}.`);
    }

    if (!hasWebSerial) {
      queueMicrotask(() => {
        setStatus({
          stage: "unsupported",
          title: "Open in Chrome or Edge",
          detail: "USB updating works in desktop Chrome or Edge on Windows and macOS.",
        });
      });
      appendDiagnostic("Web Serial is unavailable in this browser or context.", "error");
      return undefined;
    }

    const handleSerialDisconnect = (event: Event) => {
      appendDiagnostic(describeDisconnect("browser serial", activePhaseRef.current), "error");
      setSelectedPort((port) => port === event.target ? null : port);
    };
    const usb = usbResetAccess(navigator);
    const handleUsbDisconnect = (event: Event & { device: UsbResetDevice }) => {
      setSelectedUsb((device) => device === event.device ? null : device);
    };
    navigator.serial.addEventListener("disconnect", handleSerialDisconnect);
    usb?.addEventListener("disconnect", handleUsbDisconnect);

    loadManifest()
      .then((manifest) => {
        setRelease(manifest);
        appendDiagnostic(
          `Release manifest loaded: ${manifest.releaseId}; app=${manifest.payloads.app.sha256}; DSP=${manifest.dsp.version} encrypted.`,
        );
      })
      .catch((error) => {
        appendDiagnostic(`Release manifest failed: ${describeDiagnosticError(error)}.`, "error");
        setStatus({ stage: "error", title: "Update unavailable", detail: "Reload this page and try again." });
      });

    return () => {
      navigator.serial.removeEventListener("disconnect", handleSerialDisconnect);
      usb?.removeEventListener("disconnect", handleUsbDisconnect);
    };
  }, [advanced, appendDiagnostic]);

  async function copyDiagnosticLog() {
    if (!diagnosticText) return;
    try {
      await navigator.clipboard.writeText(diagnosticText);
      appendDiagnostic("Diagnostic log copied to the clipboard.");
    } catch (error) {
      appendDiagnostic(`Could not copy diagnostic log: ${describeDiagnosticError(error)}.`, "warn");
    }
  }

  function downloadDiagnosticLog() {
    if (!diagnosticText) return;
    const blob = new Blob([`${diagnosticText}\n`], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `simplewire-scanner-flash-${new Date().toISOString().replace(/[:.]/gu, "-")}.log`;
    anchor.click();
    URL.revokeObjectURL(url);
    appendDiagnostic("Diagnostic log download requested.");
  }

  async function refreshScanner() {
    if (!supported || busy || operationRef.current) return;
    try {
      const usb = !serialFallback && browserPlatform() === "macos" ? usbResetAccess(navigator) : undefined;
      setDiagnosticPhase(usb ? "selecting scanner USB bridge" : "requesting CP210x port");
      if (usb) {
        setSelectedUsb(await selectUsbResetDevice(usb));
        setSelectedPort(null);
      } else {
        setSelectedPort(await selectCp210xPort(navigator.serial));
        setSelectedUsb(null);
      }
      appendDiagnostic(usb ? "Scanner USB bridge selected." : "Scanner serial port selected.");
      setProgress(0);
      setStatus({ stage: "connected", title: "Scanner ready", detail: "Press Flash scanner to begin." });
      setDiagnosticPhase("scanner selected");
    } catch (error) {
      appendDiagnostic(`Port selection failed: ${describeDiagnosticError(error)}.`, "error");
      setSelectedPort(null);
      setSelectedUsb(null);
      setStatus({
        stage: "error",
        title: "Scanner not connected",
        detail: readableError(error),
        accessIssue: serialAccessIssue(error),
      });
      activePhaseRef.current = "idle";
    }
  }

  async function flashScanner() {
    if (!supported || busy || operationRef.current) return;
    operationRef.current = true;
    setBusy(true);
    let port = selectedPort;
    const usb = !selectedUsb && browserPlatform() === "macos" ? usbResetAccess(navigator) : undefined;
    let directReset: UsbResetDevice | null = null;
    let directResetStarted = false;
    let flashWriteStarted = false;
    let nativeUsbPort: Cp210xUsbPort | null = null;
    let transport: Transport | null = null;
    let loader: ESPLoader | undefined;
    appendDiagnostic(`Flash attempt started; browser=${browserFamily()}, platform=${browserPlatform()}.`);

    try {
      if (selectedUsb) nativeUsbPort = new Cp210xUsbPort(selectedUsb);
      if (!port && !nativeUsbPort) {
        setDiagnosticPhase("requesting CP210x port");
        port = await selectCp210xPort(navigator.serial);
        setSelectedPort(port);
      }
      // The WebUSB adapter provides the SerialPort methods used by esptool-js.
      const selectedDevice = nativeUsbPort ? nativeUsbPort as unknown as SerialPort : port!;
      const portInfo = selectedDevice.getInfo();
      appendDiagnostic(
        `Starting flash with usbVendorId=${formatUsbId(portInfo.usbVendorId)}, usbProductId=${formatUsbId(portInfo.usbProductId)}, baud=${baudRate}.`,
      );
      if (!isCp210x(selectedDevice)) throw new Error("The selected USB device is not a supported scanner adapter.");

      if (usb) {
        setDiagnosticPhase("authorizing scanner USB reset");
        setStatus({ stage: "working", title: "Connecting to scanner", detail: "If asked, select the scanner’s USB bridge." });
        try {
          directReset = await selectUsbResetDevice(usb);
        } catch (error) {
          if (error instanceof DOMException && error.name === "NotFoundError") {
            throw new Error("Select the scanner’s USB bridge to continue the update.");
          }
          appendDiagnostic(`Direct USB access unavailable: ${describeDiagnosticError(error)}. Trying standard reset.`, "warn");
        }
      }

      setBusy(true);
      setProgress(3);
      setStatus({ stage: "working", title: "Checking scanner", detail: "Keep the scanner connected." });

      setDiagnosticPhase("loading esptool");
      const { ESPLoader, Transport } = await import("esptool-js");
      const flushTerminalLine = (line: string) => appendDiagnostic(line, "esptool");
      const terminal = {
        clean() {
          terminalBufferRef.current = "";
          appendDiagnostic("esptool terminal cleared.", "esptool");
        },
        writeLine(data: string) {
          flushTerminalLine(data);
        },
        write(data: string) {
          terminalBufferRef.current += data;
          const lines = terminalBufferRef.current.split(/\r?\n/gu);
          terminalBufferRef.current = lines.pop() ?? "";
          lines.forEach(flushTerminalLine);
          if (terminalBufferRef.current.length > 240) {
            flushTerminalLine(terminalBufferRef.current);
            terminalBufferRef.current = "";
          }
        },
      };
      const activeUsbPort = nativeUsbPort;
      const makeLoader = (connection: Transport) => {
        connection.setDeviceLostCallback(() => {
          appendDiagnostic(describeDisconnect("USB transport", activePhaseRef.current), "error");
          setSelectedPort(null);
          setSelectedUsb(null);
        });
        return new ESPLoader({ transport: connection, baudrate: baudRate, terminal, debugLogging: true,
          ...(activeUsbPort ? { resetConstructors: {
            classicReset: (connection, hold) => ({
              transport: connection, resetDelay: hold, reset: () => activeUsbPort.programmingReset(hold),
            }),
          } } : {}),
        });
      };
      let useDirectReset = false;
      if (directReset) {
        setDiagnosticPhase("resetting scanner via its USB bridge");
        directResetStarted = true;
        try {
          await resetViaCp210x(directReset, "programming");
          useDirectReset = true;
          appendDiagnostic("Direct USB reset completed. Continuing over the selected serial port.");
        } catch (error) {
          appendDiagnostic(`Direct USB reset unavailable: ${describeDiagnosticError(error)}. Trying standard reset.`, "warn");
        }
      }
      if (activeUsbPort) {
        transport = new class extends Transport {
          override async write(bytes: Uint8Array) {
            const writer = activeUsbPort.writable?.getWriter();
            if (!writer) throw new Error("The scanner's USB bridge is closed.");
            try { await writer.write(this.slipWriter(bytes)); }
            finally { writer.releaseLock(); }
          }
        }(selectedDevice, false);
      } else {
        transport = new Transport(selectedDevice, false);
      }
      loader = makeLoader(transport);
      setDiagnosticPhase("connecting to ESP32 bootloader");
      await loader.main(useDirectReset ? "no_reset" : "default_reset");
      appendDiagnostic("ESP32 bootloader connection established.");
      setProgress(10);

      setDiagnosticPhase("inspecting scanner");
      const inspection = await inspectScanner(loader, appendDiagnostic);
      if (inspection.layout === "unknown") {
        throw new Error("This device could not be identified as a Simplewire scanner. Nothing was written.");
      }

      const manifest = release ?? (await loadManifest());
      setRelease(manifest);
      setStatus(
        inspection.layout === "production"
          ? {
              stage: "working",
              title: "Updating scanner",
              detail: "Compatible layout found. Saved settings are retained where supported; older formats may reset to defaults.",
            }
          : {
              stage: "working",
              title: "Updating older scanner",
              detail: "The scanner will be migrated automatically. Stored settings and results will be reset.",
            },
      );
      setProgress(18);

      setDiagnosticPhase("downloading and verifying release payloads");
      const payloads = await fetchPayloads(manifest, inspection.layout, setProgress, appendDiagnostic);
      const totalSize = payloads.reduce((sum, payload) => sum + payload.data.length, 0);
      const precedingBytes = payloads.map((_, index) =>
        payloads.slice(0, index).reduce((sum, payload) => sum + payload.data.length, 0),
      );

      setStatus({ stage: "working", title: "Flashing scanner", detail: "Do not unplug the USB cable." });
      setDiagnosticPhase("writing flash");
      appendDiagnostic(
        `Writing ${payloads.length} payloads (${totalSize} bytes total): ${payloads.map((payload) => payload.spec.file).join(", ")}.`,
      );
      let lastFileIndex = -1;
      let lastLoggedPercent = -1;
      flashWriteStarted = true;
      await loader.writeFlash({
        fileArray: payloads.map((payload) => ({ data: payload.data, address: payload.address })),
        flashMode: inspection.layout === "legacy" ? "dio" : "keep",
        flashFreq: inspection.layout === "legacy" ? "40m" : "keep",
        flashSize: inspection.layout === "legacy" ? "16MB" : "keep",
        eraseAll: false,
        compress: true,
        reportProgress(fileIndex, written) {
          const completed = precedingBytes[fileIndex] + written;
          const percent = Math.min(100, Math.round((completed / totalSize) * 100));
          setProgress(30 + Math.min(58, Math.round((completed / totalSize) * 58)));
          if (fileIndex !== lastFileIndex) {
            lastFileIndex = fileIndex;
            appendDiagnostic(
              `Writing ${payloads[fileIndex]?.spec.file ?? `payload ${fileIndex + 1}`} at 0x${(payloads[fileIndex]?.address ?? 0).toString(16)}.`,
            );
          }
          if (percent === 100 || percent >= lastLoggedPercent + 5) {
            lastLoggedPercent = percent;
            appendDiagnostic(`Flash write progress ${percent}% (${completed}/${totalSize} bytes).`);
          }
        },
      });
      appendDiagnostic("Flash write completed.");

      setStatus({ stage: "working", title: "Verifying update", detail: "The scanner will restart automatically." });
      setDiagnosticPhase("verifying flash MD5");
      for (let index = 0; index < payloads.length; index += 1) {
        const payload = payloads[index];
        appendDiagnostic(`Verifying ${payload.spec.file} at 0x${payload.address.toString(16)}.`);
        const actualMd5 = (await loader.flashMd5sum(payload.address, payload.data.length)).toLowerCase();
        if (actualMd5 !== payload.spec.md5.toLowerCase()) {
          appendDiagnostic(
            `MD5 mismatch for ${payload.spec.file}: expected=${payload.spec.md5.toLowerCase()}, actual=${actualMd5}.`,
            "error",
          );
          throw new Error(`Verification failed for ${payload.spec.file}. Please retry the update.`);
        }
        appendDiagnostic(`Verified ${payload.spec.file}: md5=${actualMd5}.`);
        setProgress(88 + Math.round(((index + 1) / payloads.length) * 10));
      }

      setDiagnosticPhase("resetting and disconnecting scanner");
      await resetAndDisconnectScanner(loader, transport);
      appendDiagnostic("Post-flash reset sequence and transport disconnect completed.");
      transport = null;
      setSelectedPort(null);
      setSelectedUsb(null);
      setProgress(100);
      setDiagnosticPhase("complete");
      setStatus({
        stage: "success",
        title: "Update complete",
        detail: `${manifest.releaseLabel} is written and verified. Leave USB connected while the scanner restarts and updates its DSP. Press its power button when ready.`,
      });
    } catch (error) {
      if (terminalBufferRef.current) {
        appendDiagnostic(terminalBufferRef.current, "esptool");
        terminalBufferRef.current = "";
      }
      appendDiagnostic(`Flash failed during ${activePhaseRef.current}: ${describeDiagnosticError(error)}.`, "error");
      setProgress(0);
      const offerSerial = nativeUsbPort && activePhaseRef.current === "connecting to ESP32 bootloader";
      if (offerSerial) {
        setSerialFallback(true);
        setSelectedUsb(null);
      }
      setStatus({
        stage: "error",
        title: "Update not completed",
        detail: offerSerial ? "Press Refresh to retry using the serial port." : readableError(error),
        accessIssue: serialAccessIssue(error),
      });
    } finally {
      if (terminalBufferRef.current) {
        appendDiagnostic(terminalBufferRef.current, "esptool");
        terminalBufferRef.current = "";
      }
      if (transport) {
        try {
          if (nativeUsbPort && loader && nativeUsbPort.readable && !flashWriteStarted) {
            try { await resetAndDisconnectScanner(loader, transport); }
            catch { await transport.disconnect(); }
          } else {
            await transport.disconnect();
          }
          appendDiagnostic("Transport closed during cleanup.");
        } catch {
          // The browser can close the port itself when the scanner resets.
          appendDiagnostic("Transport was already unavailable during cleanup.", "warn");
        }
      }
      if (directReset && directResetStarted && !flashWriteStarted) {
        try {
          await resetViaCp210x(directReset, "normal");
        } catch (error) {
          appendDiagnostic(`USB cleanup: ${describeDiagnosticError(error)}.`, "warn");
        }
      }
      operationRef.current = false;
      setBusy(false);
    }
  }

  const releaseText = release
    ? `${release.releaseLabel}  ·  DSP ${release.dsp.version} encrypted`
    : "Loading firmware version…";

  return (
    <main className="page-shell">
      <section className={`flasher-card${advanced ? " flasher-card-advanced" : ""}`} aria-labelledby="page-title">
        {/* The original brand asset is intentionally served directly without image processing. */}
        <img
          className="simplewire-logo"
          src={`${import.meta.env.BASE_URL}brand/simplewire-logotype-blue.png`}
          alt="Simplewire"
          width={184}
          height={34}
        />

        <header className="hero-copy">
          <p className="test-pill">{advanced ? "ADVANCED DIAGNOSTICS" : "FIRMWARE UPDATE"}</p>
          <h1 id="page-title">{advanced ? "Advanced Scanner Flasher" : "Scanner Flasher"}</h1>
          <p className="release-line">{releaseText}</p>
        </header>

        <section className="internal-release-note" aria-label="About this update">
          <strong>Discreet overload warnings by default</strong>
          <p>Includes improved startup and scrolling names. Previously saved warning preferences are kept. Fuse Finder requires the hardware modification.</p>
        </section>

        <div className={`status-panel status-${status.stage}`} role="status" aria-live="polite">
          <span className="status-mark" aria-hidden="true">
            {status.stage === "success" ? "✓" : status.stage === "error" || status.stage === "unsupported" ? "!" : "●"}
          </span>
          <span className="status-copy">
            <strong>{status.title}</strong>
            <span>{status.detail}</span>
          </span>
        </div>

        <section className="connection-guide" aria-labelledby="connection-guide-title">
          <h2 id="connection-guide-title">Connect the scanner in this order</h2>
          <ol>
            <li>
              <span className="connection-step-number" aria-hidden="true">1</span>
              <span>
                <strong>Turn the scanner completely off.</strong> If USB is already connected, leave it connected and
                turn the scanner off.
              </span>
            </li>
            <li>
              <span className="connection-step-number" aria-hidden="true">2</span>
              <span>
                Connect a <strong>USB data cable</strong>. The cable supplied with the scanner is charge-only and
                cannot be used for this update.
              </span>
            </li>
            <li>
              <span className="connection-step-number" aria-hidden="true">3</span>
              <span>Wait two seconds, press <strong>Refresh</strong>, and select the scanner if asked.</span>
            </li>
          </ol>
          <p>If the port is missing, confirm the scanner is off and press Refresh again. Reconnect USB only if needed.</p>
        </section>

        <p className="port-note">
          <strong>Windows will ask you to select a serial port.</strong> Choose <b>Silicon Labs CP210x USB to UART
          Bridge (COM…)</b>. This is the scanner&apos;s expected USB interface. If it is missing, install the{" "}
          <a href="https://www.silabs.com/software-and-tools/usb-to-uart-bridge-vcp-drivers?tab=downloads" target="_blank" rel="noreferrer">
            official CP210x Universal Windows driver
          </a>.
        </p>

        <div className="progress-wrap" aria-label={`Update progress ${progress}%`}>
          <div className="progress-track">
            <span className="progress-fill" style={{ width: `${progress}%` }} />
          </div>
          <span className="progress-value">{progress > 0 ? `${progress}%` : ""}</span>
        </div>

        <div className="button-row">
          <button className="button button-secondary" type="button" onClick={refreshScanner} disabled={!supported || busy}>
            Refresh
          </button>
          <button
            className="button button-primary"
            type="button"
            onClick={() => void flashScanner()}
            disabled={!supported || busy || (!selectedPort && !selectedUsb) || !release}
          >
            {busy ? "Flashing…" : "Flash scanner"}
          </button>
        </div>

        {status.accessIssue ? (
          <section
            className="serial-access-help"
            ref={accessHelpRef}
            tabIndex={-1}
            aria-labelledby="serial-access-title"
          >
            <SerialAccessHelp issue={status.accessIssue} />
          </section>
        ) : null}

        {advanced ? (
          <section className="diagnostic-panel" aria-labelledby="diagnostic-title">
            <div className="diagnostic-header">
              <div>
                <h2 id="diagnostic-title">Diagnostic log</h2>
                <p>This log stays in your browser. You can download it to share with support.</p>
              </div>
              <div className="diagnostic-actions">
                <button
                  className="diagnostic-action"
                  type="button"
                  onClick={copyDiagnosticLog}
                  disabled={!diagnosticText}
                >
                  Copy log
                </button>
                <button
                  className="diagnostic-action"
                  type="button"
                  onClick={downloadDiagnosticLog}
                  disabled={!diagnosticText}
                >
                  Download log
                </button>
                <button
                  className="diagnostic-action"
                  type="button"
                  onClick={() => {
                    terminalBufferRef.current = "";
                    setDiagnostics([]);
                  }}
                  disabled={!diagnosticText}
                >
                  Clear
                </button>
              </div>
            </div>
            <pre className="diagnostic-log" aria-live="polite">
              {diagnosticText || "Waiting for diagnostic events…"}
            </pre>
          </section>
        ) : null}

        <footer>
          <p>Desktop Chrome or Edge · Windows and macOS</p>
          <p className="footer-note">Keep the scanner connected while its DSP updates after restart.</p>
        </footer>
      </section>
    </main>
  );
}
