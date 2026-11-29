import { chromium } from "playwright-core";
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.HOME + "/.cache/ms-playwright/chromium_headless_shell-1228/chrome-headless-shell-linux64/chrome-headless-shell",
});
const page = await browser.newPage();
page.on("console", (m) => { if (m.type() === "error") console.log("[console.error]", m.text().slice(0, 200)); });
page.on("pageerror", (e) => console.log("[pageerror]", e.message.slice(0, 200)));
await page.goto("http://localhost:4173/", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => typeof window.__parityHarness !== "undefined", { timeout: 20000 });
console.log("running battery...");
const report = await page.evaluate(async () => {
  await window.__parityHarness.runAll();
  return window.__parityHarness.getReport();
});
console.log(JSON.stringify(report, null, 1).slice(0, 6000));
await browser.close();
