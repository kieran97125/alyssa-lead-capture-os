import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

// A passing source-level decode does not prove the production bundle contains
// libvips. Assert the deployed Linux x64 runtime inputs are included by tracing.
if (process.platform !== "linux" || process.arch !== "x64" ||
    !process.report.getReport().header.glibcVersionRuntime) {
  console.log("GOS native trace gate: Linux x64 glibc target not applicable to this build.");
  process.exit(0);
}
const routeTraces = [
  ".next/server/app/campaigns/partners/page.js.nft.json",
  ".next/server/app/landing-pages/[pageId]/page.js.nft.json",
];
for (const path of routeTraces) {
  const trace = resolve(path);
  const files = JSON.parse(readFileSync(trace, "utf8")).files.map(file =>
    resolve(dirname(trace), file).replaceAll("\\", "/"));
  for (const [label, regex] of [
    ["sharp addon", /\/node_modules\/@img\/sharp-linux-x64\/.*\.node$/],
    ["libvips native binary", /\/node_modules\/@img\/sharp-libvips-linux-x64\/.*libvips-cpp\.so(?:\..*)?$/],
  ]) {
    const matches = files.filter(file => regex.test(file));
    assert.ok(matches.length && matches.some(file => existsSync(file)),
      `${path}: missing traced ${label}; refusing a deployment that would fail at runtime`);
  }
}
console.log("PASS: both GOS image-upload routes include the Linux native addon and libvips in deployment traces.");
