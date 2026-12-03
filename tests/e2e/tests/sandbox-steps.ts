import { Step } from "gauge-ts";
import { currentPage } from "./hooks";

/**
 * SandboxSteps - drives the /sandbox subsite's terminal-first UI: the
 * example picker in the editor header, Node REPL mode, and terminal
 * assertions. Reuses
 * the generic "I run <cmd> in the terminal" / "The terminal output contains"
 * steps from BrowserSteps for typed input and output checks.
 */
export default class SandboxSteps {
  /**
   * Step: Pick a ready-made example from the editor header picker. Loading an
   * example mounts its files and queues its run command in the terminal.
   */
  @Step("I pick the sandbox example <label>")
  async pickExample(label: string) {
    await currentPage.locator("[data-example-picker]").selectOption({ label }, { timeout: 10000 });
  }

  /** Step: Assert the CodeMirror editor buffer contains text. */
  @Step("The editor contains <text>")
  async editorContains(text: string) {
    await currentPage.waitForFunction(
      (t) => document.querySelector(".cm-content")?.textContent?.includes(t) ?? false,
      text,
      { timeout: 10000 },
    );
  }

  /**
   * Step: Assert the terminal stream never shows text. Gives async output a
   * beat to land before checking the mirrored buffer and visible rows.
   */
  @Step("The terminal output does not contain <text>")
  async terminalOutputDoesNotContain(text: string) {
    await currentPage.waitForTimeout(800);
    const found = await currentPage.evaluate((t) => {
      const buffer = document.querySelector("[data-terminal-buffer]");
      if (buffer?.textContent?.includes(t)) return true;
      return document.querySelector(".xterm-rows")?.textContent?.includes(t) ?? false;
    }, text);
    if (found) throw new Error(`Terminal output unexpectedly contains "${text}"`);
  }

  /** Step: Click the editor pane's primary Run action. */
  @Step("I click the sandbox editor run button")
  async clickEditorRun() {
    await currentPage.locator("[data-run-editor]").click();
  }

  /** Step: Type into the xterm input without submitting it. */
  @Step("I type <text> in the terminal input")
  async typeTerminalInput(text: string) {
    const textarea = currentPage.locator(".xterm-helper-textarea");
    await textarea.click();
    await textarea.type(text);
  }

  /** Step: Recall command history with the terminal's ArrowUp handling. */
  @Step("I recall terminal history entry <count>")
  async recallTerminalHistory(count: string) {
    const textarea = currentPage.locator(".xterm-helper-textarea");
    await textarea.click();
    for (let i = 0; i < Number(count); i += 1) await textarea.press("ArrowUp");
  }

  /** Step: Clear the current terminal input with the readline Ctrl+U binding. */
  @Step("I clear the terminal input")
  async clearTerminalInput() {
    const textarea = currentPage.locator(".xterm-helper-textarea");
    await textarea.click();
    await textarea.press("Control+U");
  }

  /** Step: Assert visible terminal rows contain text (not just the hidden output mirror). */
  @Step("The visible terminal contains <text>")
  async visibleTerminalContains(text: string) {
    await currentPage.waitForFunction(
      (t) => document.querySelector(".xterm-rows")?.textContent?.includes(t) ?? false,
      text,
      { timeout: 5000 },
    );
  }

  /** Step: Assert visible terminal rows do not contain text. */
  @Step("The visible terminal does not contain <text>")
  async visibleTerminalDoesNotContain(text: string) {
    await currentPage.waitForFunction(
      (t) => !(document.querySelector(".xterm-rows")?.textContent?.includes(t) ?? false),
      text,
      { timeout: 5000 },
    );
  }

  /**
   * Step: The sandbox starts a user server and the shared Preview panel
   * appears next to the terminal.
   */
  @Step("A preview is shown for the sandbox server")
  async previewShown() {
    await currentPage.waitForSelector("iframe[data-preview]", { timeout: 15000 });
  }
}
