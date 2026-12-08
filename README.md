# Simplewire Scanner Flasher

Public USB updater for already-programmed Simplewire Scanners. It uses desktop Chrome or Edge and a USB data cable. The page, its runtime assets and the firmware package are served together. `?diagnostics=1` enables the diagnostic log and a local download.

## Develop

```sh
npm ci
npm test
npm run build
npm run dev
```

The scanner-identification, reset and flash paths come from the public Simplewire updater delivered with Sites build 21. The current firmware package is EP39 / DSP220. Scanner identification, firmware download checks and flash readback checks run in the browser.

## Publish an approved release

1. Place the approved public package in `public/firmware/<release>/`. Update the directory, release ID and app SHA-256 in `lib/release.ts` and the customer-facing release notes in `app/ScannerFlasher.tsx`.
2. Run `npm test` and `npm run build`. Check both existing and legacy scanner layouts in the intended release flow, including any required bootloader update.
3. Push the reviewed commit to `main`. In **Actions → Publish Scanner Flasher**, run the workflow on `main`. It tests, builds and deploys `dist/` to GitHub Pages.
4. Check the published page, version and firmware files. For Jet, confirm that his Windows station can download the package and complete a scanner update.

Publish only public releases here. Keep service firmware and other private assets in their existing release channel. A blank production PCB goes through the Windows factory station with TI UniFlash and XDS110.
