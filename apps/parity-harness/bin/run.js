#!/usr/bin/env node
/**
 * Headless parity-harness entry point.
 *
 * Boots the harness page in headless Chromium via playwright-core, runs the
 * full probe battery against all three runtimes, and writes the JSON report
 * to stdout (or --out). CI wiring is out of scope for Q0 — this is the manual
 * entry point a CI job will call later.
 *
 * Requires a running dev server (pnpm --filter @bolojs/parity-harness dev)
 * or a preview build (pnpm --filter @bolojs/parity-harness preview).
 *
 * Knobs (flags win over env):
 *   --timeout-scale <n>   multiplier on every probe deadline (default 1)
 *   --n004 <exact|major>  version-pin strictness for PARITY-N004
 *   --out <path>          write the report JSON to a file
 * Env: PARITY_HARNESS_URL, PARITY_TIMEOUT_MS, PARITY_TIMEOUT_SCALE, PARITY_N004
 */
import { chromium } from "playwright-core";
import { writeFile } from "node:fs/promises";

const HARNESS_URL = process.env.PARITY_HARNESS_URL ?? "http://localhost:5173/";
const TIMEOUT_MS = Number(process.env.PARITY_TIMEOUT_MS ?? 600_000);

const flag = (name) => {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
};

const timeoutScale = Number(flag("--timeout-scale") ?? process.env.PARITY_TIMEOUT_SCALE ?? 1);
const pinStrictness = flag("--n004") ?? process.env.PARITY_N004;

const main = async () => {
  const outPath = flag("--out") ?? null;

  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROME || undefined,
  });
  const page = await browser.newPage();
  page.on("console", (msg) => {
    if (msg.type() === "error") console.error("[page]", msg.text());
  });
  page.on("pageerror", (err) => console.error("[pageerror]", err.message));

  await page.goto(HARNESS_URL, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForFunction(() => typeof window.__parityHarness !== "undefined", {
    timeout: 30_000,
  });

  const report = await page.evaluate(
    async ({ timeout, timeoutScale, pinStrictness }) => {
      if (pinStrictness) window.__parityHarness.setPinStrictness(pinStrictness);
      const result = await Promise.race([
        window.__parityHarness
          .runAll({ timeoutScale })
          .then(() => window.__parityHarness.getReport()),
        new Promise((_, reject) => setTimeout(() => reject(new Error("battery timeout")), timeout)),
      ]);
      return result;
    },
    { timeout: TIMEOUT_MS, timeoutScale, pinStrictness },
  );

  await browser.close();

  const json = JSON.stringify(report, null, 2);
  if (outPath) {
    await writeFile(outPath, json + "\n");
    console.log(`report written to ${outPath}`);
  } else {
    console.log(json);
  }
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
