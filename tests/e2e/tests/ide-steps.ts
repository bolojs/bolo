import { Step } from "gauge-ts";
import { currentPage } from "./hooks";

/**
 * IdeSteps - drives the /ide workbench through its real UI: template picker,
 * file tree, CodeMirror editor, terminal and preview iframe.
 */
export default class IdeSteps {
  @Step("I pick the IDE template <id>")
  async pickTemplate(id: string) {
    const button = `[data-template="${id}"]:not([disabled])`;
    await currentPage.waitForSelector(button, { timeout: 90000 });
    await currentPage.click(button);
    await currentPage.waitForSelector('[data-subsite][data-project-state="ready"]', {
      timeout: 180000,
    });
  }

  @Step("The IDE file tree lists <path>")
  async fileTreeLists(path: string) {
    await currentPage
      .waitForSelector(`[data-panel="file-tree"] [data-file="${path}"]`, {
        state: "attached",
        timeout: 30000,
      })
      .catch(async () => {
        // Parent directories start collapsed: expand each ancestor, then retry.
        const parts = path.split("/").filter(Boolean);
        for (let i = 1; i < parts.length; i++) {
          const dir = "/" + parts.slice(0, i).join("/");
          const button = currentPage.locator(`[data-panel="file-tree"] [data-file="${dir}"]`);
          if (await button.count()) {
            const arrow = (await button.first().innerText()).trim();
            if (arrow.startsWith("▸")) await button.first().click();
          }
        }
        await currentPage.waitForSelector(`[data-panel="file-tree"] [data-file="${path}"]`, {
          timeout: 10000,
        });
      });
  }

  @Step("The IDE terminal output contains <text>")
  async terminalContains(text: string) {
    // The mirror node holds the full stripped stream (visible rows plus
    // scrollback), so this asserts output that already scrolled off.
    await currentPage.waitForFunction(
      (t) =>
        (document.querySelector("[data-terminal-buffer]")?.textContent ?? "").includes(t) ||
        (document.querySelector(".xterm-rows")?.textContent ?? "").includes(t),
      text,
      { timeout: 30000 },
    );
  }

  @Step("I type <command> in the IDE terminal")
  async typeInTerminal(command: string) {
    // Click the xterm container — its mousedown handler focuses the hidden
    // helper textarea (clicking .xterm-rows directly does not).
    await currentPage.click('[data-panel="terminal"] [aria-label="Terminal"]');
    await currentPage.keyboard.type(command);
    await currentPage.keyboard.press("Enter");
  }

  @Step("The IDE status bar shows <text>")
  async statusBarShows(text: string) {
    await currentPage.waitForFunction(
      (t) => document.querySelector('[data-panel="status-bar"]')?.textContent?.includes(t) ?? false,
      text,
      { timeout: 30000 },
    );
  }

  @Step("I open the IDE file <path>")
  async openFile(path: string) {
    await this.fileTreeLists(path);
    await currentPage.click(`[data-panel="file-tree"] [data-file="${path}"]`);
    await currentPage.waitForSelector(`[data-panel="workbench-tabs"] [data-tab]`, {
      timeout: 10000,
    });
  }

  @Step("The IDE tab strip lists <title>")
  async tabStripLists(title: string) {
    await currentPage.waitForFunction(
      (t) =>
        Array.from(document.querySelectorAll('[data-panel="workbench-tabs"] [data-tab]')).some(
          (el) => el.textContent?.includes(t),
        ),
      title,
      { timeout: 10000 },
    );
  }

  @Step("The IDE tab strip does not list <title>")
  async tabStripOmits(title: string) {
    await currentPage.waitForFunction(
      (t) =>
        !Array.from(document.querySelectorAll('[data-panel="workbench-tabs"] [data-tab]')).some(
          (el) => el.textContent?.includes(t),
        ),
      title,
      { timeout: 10000 },
    );
  }

  @Step("I close the IDE tab <title>")
  async closeTab(title: string) {
    await currentPage.click(`[data-panel="workbench-tabs"] [aria-label="Close ${title}"]`);
  }

  @Step("I switch to the IDE tab <title>")
  async activateTab(title: string) {
    await currentPage
      .locator(`[data-panel="workbench-tabs"] [data-tab]`, { hasText: title })
      .first()
      .click();
  }

  @Step("I reload the IDE preview")
  async reloadPreview() {
    await currentPage.click("[data-preview-reload]");
  }

  @Step("The IDE preview shows <text>")
  async previewShows(text: string) {
    await currentPage.waitForFunction(
      (t) => {
        const iframe = document.querySelector("iframe[data-preview]") as HTMLIFrameElement | null;
        return iframe?.contentDocument?.body?.innerText?.includes(t) ?? false;
      },
      text,
      { timeout: 60000 },
    );
  }

  @Step("I edit the IDE file <path> to render the heading <heading>")
  async editFile(path: string, heading: string) {
    await this.fileTreeLists(path);
    await currentPage.click(`[data-panel="file-tree"] [data-file="${path}"]`);
    const content = currentPage.locator('[data-panel="editor"] .cm-content');
    await content.click();
    await currentPage.keyboard.press("ControlOrMeta+A");
    await currentPage.keyboard.press("Backspace");
    await currentPage.keyboard.insertText(
      `export default function App() { return <h1>${heading}</h1>; }`,
    );
  }

  @Step("The IDE preview origin returns <text> for <path>")
  async previewApi(text: string, path: string) {
    await currentPage.waitForFunction(
      async ([p, t]) => {
        const res = await fetch(p, { cache: "no-store" });
        return res.ok && (await res.text()).includes(t);
      },
      [path, text] as [string, string],
      { timeout: 30000 },
    );
  }
}
