import { createRequire } from "node:module";
const require = createRequire("/home/ubuntu/repos/bolo/apps/compat-harness/package.json");
const { chromium } = require("playwright-core");

const url = process.env.HARNESS_URL || "http://127.0.0.1:5199";
const probePath = process.argv[2];
const waitMs = Number(process.argv[3] || 25000);
if (!probePath) throw new Error("usage: node vite-spike-runner.mjs <probe-file> [waitMs]");
const source = await import("node:fs/promises").then((fs) => fs.readFile(probePath, "utf8"));

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME || undefined });
const context = await browser.newContext();
const page = await context.newPage();
page.on("console", (msg) => console.log(`[browser:${msg.type()}]`, msg.text().slice(0, 500)));
page.on("pageerror", (err) => console.log(`[pageerror]`, err.message));
page.on("requestfailed", (req) => console.log(`[requestfailed]`, req.url(), req.failure()?.errorText));

await page.goto(url, { timeout: 120000 });
await page.waitForFunction(() => typeof window.__compatHarness !== "undefined", undefined, { timeout: 120000 });
await page.evaluate(async () => {
  await window.__compatHarness.boot();
});
console.log("booted");

const install = await page.evaluate(async () => window.__compatHarness.install(["vite@8.4.1"]));
console.log("install", install.exitCode, install.output.slice(-1000));
if (install.exitCode !== 0) process.exit(2);

await page.evaluate(async ({ source }) => {
  await window.__compatHarness.write("/probe/vite-spike.mjs", source);
  window.__probeExec = window.__compatHarness.exec("/probe/vite-spike.mjs").then(
    (result) => ({ settled: true, result }),
    (error) => ({ settled: true, error: String(error && error.stack || error) }),
  );
}, { source });
console.log("probe started");

await new Promise((resolve) => setTimeout(resolve, waitMs));
const inspection = await page.evaluate(async () => {
  const out = { exec: null, markers: [], files: {}, vfsType: typeof window.__vfsBus };
  try {
    if (window.__probeExec) {
      const settled = await Promise.race([
        window.__probeExec,
        new Promise((resolve) => setTimeout(() => resolve({ settled: false }), 1000)),
      ]);
      out.exec = settled;
    }
  } catch (error) { out.execError = String(error); }
  try {
    const hot = window.__vfsBus?.hot;
    if (hot?.existsSync("/home/harness/vite-markers")) {
      out.markers = hot.readdirSync("/home/harness/vite-markers").map(String).sort();
      for (const name of out.markers) {
        try { out.files[name] = String(hot.readFileSync(`/home/harness/vite-markers/${name}`, "utf8")); } catch {}
      }
    }
  } catch (error) { out.markerError = String(error && error.stack || error); }
  return out;
});
console.log(JSON.stringify(inspection, null, 2));
await browser.close();
