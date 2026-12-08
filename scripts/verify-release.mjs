import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const code = await readFile(new URL("lib/release.ts", root), "utf8");
const releasePath = code.match(/\}firmware\/([a-z0-9_-]+)\/`/u)?.[1];
assert.ok(releasePath, "The browser release directory must be pinned.");
const firmware = new URL(`public/firmware/${releasePath}/`, root);
const manifest = JSON.parse(await readFile(new URL("manifest.json", firmware), "utf8"));
assert.equal(manifest.status, "release");
assert.equal(manifest.schema, 1);
assert.equal(manifest.releaseId, code.match(/RELEASE_ID = "([^"]+)"/u)?.[1]);
assert.equal(manifest.payloads.app.sha256, code.match(/APP_SHA = "([a-f0-9]+)"/u)?.[1]);
assert.deepEqual(Object.keys(manifest.payloads).sort(), ["app", "bootloader", "otaData", "partitionTable", "storage"]);
for (const [role, spec] of Object.entries(manifest.payloads)) {
  assert.match(spec.file, /^[a-z0-9_-]+\.bin$/u);
  const data = await readFile(new URL(spec.file, firmware));
  assert.equal(data.length, spec.size, `${role} size`);
  assert.equal(createHash("sha256").update(data).digest("hex"), spec.sha256, `${role} SHA-256`);
  assert.equal(createHash("md5").update(data).digest("hex"), spec.md5, `${role} MD5`);
}
console.log(`Verified ${manifest.espVisibleVersion}, DSP ${manifest.dsp.version}, and all five firmware files.`);
