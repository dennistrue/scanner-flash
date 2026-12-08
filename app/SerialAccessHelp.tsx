import type { SerialAccessIssue } from "@/lib/serial-access";

export function SerialAccessHelp({ issue }: { issue: SerialAccessIssue }) {
  return (
    <>
      <h2 id="serial-access-title">
        {issue === "blocked" ? "Serial port access was blocked" : "Did the port selection window not appear?"}
      </h2>
      <p>
        {issue === "blocked"
          ? "Your browser did not allow serial port access. Check the permissions below."
          : "If you cancelled the window, press Refresh to choose the scanner. If no window appeared, serial port access may be blocked."}
      </p>
      <ol>
        <li>Open this page directly in desktop Chrome or Edge.</li>
        <li>Click the site information icon next to the address, then open <strong>Site settings</strong> or <strong>Permissions for this site</strong>.</li>
        <li>Find <strong>Serial ports</strong> and change <strong>Block</strong> to <strong>Ask</strong> or allow the site to ask. If it is missing, search the browser settings for “serial ports”.</li>
        <li>Return to this page, reload it if the browser asks, then press <strong>Refresh</strong> again.</li>
      </ol>
      <p>If the setting is locked or managed by your organization, ask your IT team to allow serial port access for this site.</p>
      <p className="serial-access-note">If the window opens but the scanner is missing, check the USB data cable and the CP210x driver using the connection guide above.</p>
    </>
  );
}
