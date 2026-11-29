#!/usr/bin/env node
/**
 * QA harness for the catalog use-case UX flows.
 *
 * Drives the real subsites in headless chromium and asserts that each flow
 * completes with zero console errors / page errors / failed requests.
 * Screenshots land in qa-evidence/<flow>.png.
 *
 * Usage:
 *   node scripts/qa-ux-flows.mjs [--site http://localhost:4321]
 *                               [--app http://localhost:5183]
 *                               [--flows ide,app,sandbox,vibe,app-builder]
 *
 * The dev servers must already be running:
 *   apps/site/landing   -> astro dev  (COOP/COEP headers)
 *   examples/app-builder-> vite dev
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const EVIDENCE = resolve(ROOT, "qa-evidence");

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const SITE = argOf("site", "http://localhost:4321");
const APP = argOf("app", "http://localhost:5183");
const FLOWS = argOf("flows", "ide,app,sandbox,vibe,app-builder").split(",").filter(Boolean);
const HEADLESS = args.includes("--headed") ? false : true;

/** Console/page/request noise that is dev-server plumbing, not a UX bug. */
const IGNORED = [
  /504 \(Outdated Optimize Dep\)/,
  /favicon/i,
  /dev-toolbar/i,
  /\[vite\] connect/i,
];

const isNoise = (text) => IGNORED.some((re) => re.test(text));

/** Attach the observability harness (console + pageerror + requestfailed). */
const observe = (page) => {
  const errors = [];
  const failed = [];
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const text = m.text();
    if (isNoise(text)) return;
    errors.push(text.slice(0, 400));
  });
  page.on("pageerror", (e) => errors.push(`PAGEERROR: ${String(e).slice(0, 400)}`));
  page.on("requestfailed", (r) => {
    const url = r.url();
    if (isNoise(url)) return;
    // Cross-origin aborts from a torn-down iframe are not UX errors.
    if (r.failure()?.errorText === "net::ERR_ABORTED") return;
    failed.push(`${url.slice(-120)} :: ${r.failure()?.errorText ?? ""}`);
  });
  return { errors, failed };
};

const results = [];
const record = (flow, ok, detail) => {
  results.push({ flow, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${flow}${detail ? ` — ${detail}` : ""}`);
};

const shoot = async (page, name) => {
  await mkdir(EVIDENCE, { recursive: true });
  await page.screenshot({ path: resolve(EVIDENCE, `${name}.png`) });
};

/* ------------------------------------------------------------------ flows */

const flowIde = async (browser) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const obs = observe(page);
  await page.goto(`${SITE}/ide`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("[data-template]", { timeout: 90_000 });
  await shoot(page, "qa-ide-1-picker");

  await page.click('[data-template="vite-react"]');

  // Boot must reach "ready" and the preview iframe must exist.
  const deadline = Date.now() + 240_000;
  let state = "";
  while (Date.now() < deadline) {
    state = (await page.getAttribute("[data-subsite]", "data-project-state")) ?? "";
    if (state === "ready" || state === "error") break;
    await page.waitForTimeout(5000);
  }
  await shoot(page, "qa-ide-2-ready");
  if (state !== "ready") {
    await ctx.close();
    return record("ide", false, `boot state ${state}`);
  }

  // Preview chrome: URL bar + reload + open-in-new-tab.
  const urlBar = await page.inputValue("[data-preview-url]").catch(() => null);
  const hasReload = await page.locator("[data-preview-reload]").isVisible().catch(() => false);
  const hasNewTab = await page.locator("[data-preview-new-tab]").isVisible().catch(() => false);
  if (!hasReload || !hasNewTab) {
    await ctx.close();
    return record("ide", false, "preview chrome missing");
  }

  // Preview document must actually render the template headline.
  await page.waitForTimeout(6000);
  const frame = page.frames().find((f) => f.url().includes("__preview"));
  let rendered = false;
  if (frame) {
    const body = await frame
      .evaluate(() => document.body?.innerText ?? "")
      .catch(() => "");
    rendered = /bolo|hello|vite|react/i.test(body);
  }

  // File tree: the mounted project files are listed.
  const files = await page.locator("[data-file]").evaluateAll((els) =>
    els.map((e) => e.getAttribute("data-file")),
  );

  // Create a file through the tree -> it lands in the VFS and opens.
  await page.click("[data-new-file]");
  await page.fill("[data-create-input]", "qa-created.ts");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(2500);
  const created = await page
    .locator('[data-file$="qa-created.ts"]')
    .count()
    .catch(() => 0);

  // Type in the terminal and run it (interactive terminal parity).
  await page.click('[data-panel="terminal"] .xterm-screen').catch(() => {});
  await page.waitForTimeout(500);
  await page.keyboard.type("echo ux-parity-ok");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(3000);
  const termText = await page
    .locator("[data-panel='terminal']")
    .textContent()
    .catch(() => "");
  const termEchoed = termText.includes("ux-parity-ok");

  // Rename the file we created through the tree's inline rename control.
  await page.locator('[data-file$="qa-created.ts"]').first().hover().catch(() => {});
  await page.locator('[aria-label="Rename qa-created.ts"]').first().click().catch(() => {});
  await page.waitForTimeout(400);
  await page.fill("[data-rename-input]", "qa-renamed.ts");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(2000);
  const renamed = await page.locator('[data-file$="qa-renamed.ts"]').count().catch(() => 0);

  // Delete the file we created.
  await page.locator('[data-file$="qa-renamed.ts"]').first().hover().catch(() => {});
  await page.locator('[aria-label="Delete qa-renamed.ts"]').first().click().catch(() => {});
  await page.waitForTimeout(1500);
  const deleted = await page.locator('[data-file$="qa-renamed.ts"]').count().catch(() => 0);

  await shoot(page, "qa-ide-3-verified");
  await ctx.close();

  const problems = [];
  if (!rendered) problems.push("preview did not render");
  if (!files.some((f) => f?.includes("package.json"))) problems.push("file tree empty");
  if (!created) problems.push("create-file failed");
  if (!renamed) problems.push("rename failed");
  if (deleted !== 0) problems.push("delete failed");
  if (!termEchoed) problems.push("terminal echo missing");
  if (obs.errors.length) problems.push(`console errors: ${obs.errors[0]}`);
  if (obs.failed.length) problems.push(`request failures: ${obs.failed[0]}`);
  return record("ide", problems.length === 0, problems.join("; ") || `url=${urlBar}`);
};

const flowSurface = async (browser, name, path, expect) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const obs = observe(page);
  await page.goto(`${SITE}${path}`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(expect.settle);
  await shoot(page, `qa-${name}`);

  const state = await page.getAttribute("[data-subsite]", "data-project-state").catch(() => null);
  const preview = await page.locator("iframe[data-preview]").count().catch(() => 0);
  await ctx.close();

  const problems = [];
  if (expect.state && state !== expect.state) problems.push(`state=${state}`);
  if (expect.preview && preview === 0) problems.push("no preview iframe");
  if (obs.errors.length) problems.push(`console errors: ${obs.errors[0]}`);
  if (obs.failed.length) problems.push(`request failures: ${obs.failed[0]}`);
  return record(name, problems.length === 0, problems.join("; "));
};

const flowAppBuilder = async (browser) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const obs = observe(page);
  await page.goto(APP, { waitUntil: "domcontentloaded" });

  // Boot + npm install can take a while; the top bar reports the container
  // status ("Ready" once the starter is mounted and installed).
  const deadline = Date.now() + 240_000;
  let installed = false;
  while (Date.now() < deadline) {
    const text = await page.locator("body").textContent().catch(() => "");
    if (text?.includes("Ready")) {
      installed = true;
      break;
    }
    await page.waitForTimeout(5000);
  }
  await shoot(page, "qa-app-builder-1-boot");
  if (!installed) {
    await ctx.close();
    return record("app-builder", false, "npm install never finished");
  }

  // The preview must render the starter app (not a blank frame).
  const frame = page.frames().find((f) => f.url().includes("__preview"));
  let rendered = false;
  if (frame) {
    const body = await frame
      .evaluate(() => document.body?.innerText ?? "")
      .catch(() => "");
    rendered = /hello, world/i.test(body);
  }

  // Preview chrome present.
  const hasReload = await page.locator("[data-preview-reload]").isVisible().catch(() => false);
  const hasNewTab = await page.locator("[data-preview-new-tab]").isVisible().catch(() => false);

  // Code tab: file tree + CodeMirror editor.
  await page.locator('[role="tab"]', { hasText: "Code" }).first().click().catch(() => {});
  await page.waitForTimeout(2500);
  // Open the first file in the tree — the editor only mounts with a selection.
  await page.locator(".group").first().click().catch(() => {});
  await page.waitForTimeout(2500);
  const cm = await page.locator(".cm-editor").count().catch(() => 0);
  await shoot(page, "qa-app-builder-2-code");

  // Interactive terminal: type and echo.
  // On desktop the terminal is always mounted in the bottom panel (the
  // "Terminal" tab only exists in the mobile layout).
  const terminalTab = page.getByText("Terminal", { exact: true }).first();
  if (await terminalTab.isVisible().catch(() => false)) await terminalTab.click().catch(() => {});
  await page.waitForTimeout(1500);
  await page.locator(".xterm-screen").first().click().catch(() => {});
  await page.keyboard.type("echo ux-parity-ok");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(4000);
  const termText = await page.locator(".xterm-rows").textContent().catch(() => "");
  const termEchoed = (termText ?? "").includes("ux-parity-ok");
  await shoot(page, "qa-app-builder-3-terminal");

  await ctx.close();

  const problems = [];
  if (!rendered) problems.push("preview did not render the starter");
  if (!hasReload || !hasNewTab) problems.push("preview chrome missing");
  if (!cm) problems.push("no CodeMirror editor");
  if (!termEchoed) problems.push("terminal echo missing");
  if (obs.errors.length) problems.push(`console errors: ${obs.errors[0]}`);
  if (obs.failed.length) problems.push(`request failures: ${obs.failed[0]}`);
  return record("app-builder", problems.length === 0, problems.join("; "));
};

/* ------------------------------------------------------------------- main */

const browser = await chromium.launch({ headless: HEADLESS, args: ["--no-sandbox"] });
try {
  for (const flow of FLOWS) {
    try {
      if (flow === "ide") await flowIde(browser);
      else if (flow === "app-builder") await flowAppBuilder(browser);
      else if (flow === "app")
        await flowSurface(browser, "app", "/app", { settle: 30_000, preview: false });
      else if (flow === "sandbox")
        await flowSurface(browser, "sandbox", "/sandbox", { settle: 30_000, preview: true });
      else if (flow === "vibe")
        await flowSurface(browser, "vibe", "/vibe", { settle: 25_000, preview: false });
      else console.log(`SKIP unknown flow ${flow}`);
    } catch (err) {
      record(flow, false, `exception: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
} finally {
  await browser.close();
}

await mkdir(EVIDENCE, { recursive: true });
await writeFile(
  resolve(EVIDENCE, "qa-report.json"),
  JSON.stringify({ site: SITE, app: APP, results }, null, 2),
);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} flows passed`);
if (failed.length) {
  console.log("failed:", failed.map((f) => f.flow).join(", "));
  process.exitCode = 1;
}
