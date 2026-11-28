import { chromium } from "playwright-core";
const browser = await chromium.launch({ headless: true, executablePath: process.env.HOME + "/.cache/ms-playwright/chromium_headless_shell-1228/chrome-headless-shell-linux64/chrome-headless-shell" });
const page = await browser.newPage();
page.on("console", (m) => console.log("[c]", m.type(), m.text().slice(0,200)));
page.on("pageerror", (e) => console.log("[pe]", e.message.slice(0,200)));
await page.goto("http://localhost:4173/", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => typeof window.__parityHarness !== "undefined", { timeout: 20000 });
const out = await page.evaluate(async () => {
  const { boot } = await import("/node_modules/.vite/deps/@bolojs_runtime.js").catch(() => ({}));
  return "skip";
});
console.log(out);
await browser.close();
