/** @jsxImportSource solid-js */
import "../../demo/client-globals";
import { createEffect, createSignal, onMount } from "solid-js";
import { getLogger } from "@bolojs/log/browser";
import type { BrowserContainer, ReplResult } from "@bolojs/runtime";
import { bootSubsite } from "../shared/boot";
import { installSwErrorTracking, observePreviewUrl } from "../shared/sw-handlers";
import { splitShellWords } from "../shared/shell-words";
import Terminal from "../ui/Terminal";
import Editor, { type EditorDocument } from "../ui/Editor";
import Preview from "../ui/Preview";
import SplitPane from "../ui/SplitPane";

declare global {
  var __preferLocalRolldown: boolean | undefined;
}

// See Demo.tsx: the esm.sh-hosted rolldown build panics in real browsers, so
// opt into the same-origin bundled dependency.
globalThis.__preferLocalRolldown = true;

const logger = getLogger(["bolo", "site-landing", "sandbox"]);

type BootState = "booting" | "ready" | "error";
const statusLabels: Record<BootState, string> = {
  booting: "booting…",
  ready: "ready",
  error: "error",
};

const statusDotStyles: Record<BootState, string> = {
  booting: "bg-muted animate-pulse",
  ready: "bg-[var(--success)]",
  error: "bg-[var(--danger)]",
};

const EDITOR_PATH = "/home/web/index.js";

const STARTER_FILES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "bolo-sandbox", private: true, type: "module" }, null, 2),
  "index.js":
    'console.log("Hello from the bolo sandbox");\nconsole.log("node " + process.version);\n',
  "chalk-demo.js":
    'import chalk from "chalk";\nconsole.log("chalk says " + chalk.green("hello"));\n',
  "server.js":
    'import { createServer } from "node:http";\n\nconst server = createServer((_req, res) => {\n  res.writeHead(200, { "content-type": "text/plain" });\n  res.end("hello from the sandbox server");\n});\nserver.listen(3000, () => console.log("sandbox server listening on 3000"));\n',
};

interface ExampleChip {
  label: string;
  command: string;
  note: string;
  repl?: boolean;
}

const CHIPS: ExampleChip[] = [
  { label: "Run index.js", command: "node index.js", note: "run a script" },
  { label: "Install chalk", command: "npm install chalk", note: "npm install" },
  { label: "Try chalk", command: "node chalk-demo.js", note: "use the package" },
  { label: "Start HTTP server", command: "node server.js", note: "http server" },
  {
    label: "REPL: open a function",
    command: "const twice = (n) => {",
    repl: true,
    note: "repl continuation",
  },
];

export default function SandboxApp() {
  const [bootState, setBootState] = createSignal<BootState>("booting");
  const [previewUrl, setPreviewUrl] = createSignal<string | null>(null);
  const [previewHidden, setPreviewHidden] = createSignal(false);
  const [terminalLines, setTerminalLines] = createSignal<string[]>([]);
  const [replActive, setReplActive] = createSignal(false);
  const [terminalInput, setTerminalInput] = createSignal({ value: "", trigger: 0 });
  const [documents, setDocuments] = createSignal<EditorDocument[]>([
    { path: EDITOR_PATH, contents: STARTER_FILES["index.js"] ?? "" },
  ]);
  let container: BrowserContainer | undefined;
  let replStartPromise: Promise<void> | null = null;
  let currentProcess: ReturnType<BrowserContainer["spawn"]> | null = null;

  const appendTerminal = (s: string) => setTerminalLines((prev) => [...prev, s]);
  let outputMidline = false;

  const runToCompletion = async (proc: ReturnType<BrowserContainer["spawn"]>) => {
    const reader = proc.output.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        appendTerminal(value);
        outputMidline = !/[\r\n]$/.test(value);
      }
    } finally {
      reader.releaseLock();
    }
    return proc.exit;
  };

  const runScriptCommand = async (line: string) => {
    if (!container) return;
    const [command, ...args] = splitShellWords(line);
    if (!command) return;
    // The terminal already echoes the submitted line at the prompt — a
    // second dim echo here would print every command twice.
    try {
      const proc = container.spawn(command, args);
      currentProcess = proc;
      outputMidline = false;
      const exitCode = await runToCompletion(proc);
      appendTerminal(`${outputMidline ? "\r\n" : ""}\x1b[2mexit ${exitCode}\x1b[0m\r\n`);
      outputMidline = false;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      appendTerminal(`\x1b[31m${message}\x1b[0m\r\n`);
      if (/not supported|unsupported|unimplemented|missing export/i.test(message)) {
        appendTerminal(
          "\x1b[2mCompatibility note: this Node.js API or package shape is not supported by bolo yet. See /docs/compat/.\x1b[0m\r\n",
        );
      }
    } finally {
      currentProcess = null;
    }
  };

  const startRepl = (): Promise<void> => {
    if (!container) return Promise.resolve();
    replStartPromise ??= (async () => {
      appendTerminal("\x1b[2mStarting Node.js REPL…\x1b[0m\r\n");
      await container?.startRepl();
      appendTerminal('\x1b[2mWelcome to Node.js REPL. Type ".exit" to leave.\x1b[0m\r\n');
      setReplActive(true);
    })().catch((err: unknown) => {
      replStartPromise = null;
      setReplActive(false);
      const message = err instanceof Error ? err.message : String(err);
      appendTerminal(`\x1b[31mCould not start the Node.js REPL: ${message}\x1b[0m\r\n`);
      logger.error("repl start failed", { error: message });
    });
    return replStartPromise;
  };

  const submitReplLine = async (line: string): Promise<{ continuation?: boolean } | void> => {
    if (!container) return;
    if (line.trim() === ".exit") {
      container.exitRepl();
      setReplActive(false);
      replStartPromise = null;
      appendTerminal("\x1b[2mREPL closed. Back at the shell.\x1b[0m\r\n");
      return;
    }
    const result: ReplResult = await container.evalRepl(line);
    if (result.error) {
      appendTerminal(`\x1b[31m${result.error}\x1b[0m\r\n`);
    } else if (result.value !== undefined) {
      appendTerminal(`${result.value}\r\n`);
    }
    return result.continuation ? { continuation: true } : {};
  };

  const enqueueInput = (value: string) => {
    setTerminalInput((prev) => ({ value, trigger: prev.trigger + 1 }));
  };

  const enqueueShellCommand = (command: string) => {
    if (!replActive()) {
      enqueueInput(command);
      return;
    }
    enqueueInput(".exit");
    setTimeout(() => enqueueInput(command), 50);
  };

  const runChip = (chip: ExampleChip) => {
    if (!chip.repl) {
      enqueueShellCommand(chip.command);
      return;
    }
    if (!replActive()) enqueueInput("node");
    // Queue behind the `node` submission; the terminal keeps injected lines
    // in order while the REPL starts and republishes its prompt.
    setTimeout(() => enqueueInput(chip.command), 50);
  };

  const submitTerminalLine = (line: string) => {
    if (replActive()) return submitReplLine(line);
    const [command, ...args] = splitShellWords(line);
    if (command === "node" && args.length === 0) return startRepl();
    return runScriptCommand(line);
  };

  onMount(() => {
    installSwErrorTracking();
    (async () => {
      try {
        container = await bootSubsite("sandbox");
        observePreviewUrl(container, setPreviewUrl);
        await container.mount(
          Object.fromEntries(
            Object.entries(STARTER_FILES).map(([name, contents]) => [name, { file: { contents } }]),
          ),
        );
        appendTerminal(
          "\x1b[2mWelcome to the bolo sandbox. Pick an example below or type a command; `node` starts a REPL.\x1b[0m\r\n",
        );
        setBootState("ready");
      } catch (err) {
        logger.error("sandbox boot failed", {
          error: err instanceof Error ? err.message : String(err),
        });
        setBootState("error");
      }
    })();
  });

  // A new server announcement re-shows the preview even if a previous one
  // was dismissed.
  let lastPreviewUrl: string | null = null;
  createEffect(() => {
    const url = previewUrl();
    if (url !== lastPreviewUrl) {
      lastPreviewUrl = url;
      setPreviewHidden(false);
    }
  });

  const writeEditorFile = (path: string, contents: string) => {
    setDocuments((docs) => docs.map((doc) => (doc.path === path ? { ...doc, contents } : doc)));
    void container?.fs.writeFile(path, contents).catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      appendTerminal(`\x1b[31mCould not save ${path}: ${message}\x1b[0m\r\n`);
    });
  };

  const runEditorFile = () => {
    if (bootState() !== "ready") return;
    enqueueShellCommand("node index.js");
  };

  const editorPane = () => (
    <section
      data-panel="editor"
      class="flex h-full min-h-0 flex-col overflow-hidden border-r border-border"
    >
      <div class="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3">
        <span class="font-mono text-[11.5px] text-muted">index.js</span>
        <button
          type="button"
          data-run-editor
          disabled={bootState() !== "ready"}
          class="ml-auto rounded-md bg-[var(--accent)] px-2.5 py-1 text-[11.5px] font-medium leading-none text-white transition-opacity hover:opacity-90 disabled:opacity-40"
          onClick={runEditorFile}
        >
          Run
        </button>
      </div>
      <div class="min-h-0 flex-1 overflow-hidden">
        <Editor
          documents={documents()}
          activePath={EDITOR_PATH}
          showTabs={false}
          onSelect={() => {}}
          onClose={() => {}}
          onChange={writeEditorFile}
          onSave={writeEditorFile}
        />
      </div>
    </section>
  );

  const terminal = () => (
    <Terminal
      dark
      lines={terminalLines()}
      disabled={bootState() !== "ready"}
      inputValue={terminalInput().value}
      focusTrigger={terminalInput().trigger}
      prompt={replActive() ? "\x1b[36m>\x1b[0m " : "\x1b[36m~/project\x1b[0m $ "}
      onSubmit={submitTerminalLine}
      onInterrupt={() => {
        if (!replActive()) currentProcess?.kill();
      }}
    />
  );

  return (
    <div
      data-subsite="sandbox"
      data-panels="editor terminal"
      data-boot-state={bootState()}
      data-terminal-mode={replActive() ? "repl" : "shell"}
      class="flex h-full min-h-0 flex-col overflow-hidden"
    >
      <div class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-[var(--surface-2)] shadow-sm">
        {/* Panel header: session tabs on the left, cwd + runtime status + preview toggle on the right. */}
        <header class="flex h-9 shrink-0 items-center gap-2 border-b border-border bg-[color-mix(in_srgb,var(--fg)_3%,transparent)] px-2">
          <span class="font-mono text-[11.5px] text-muted">sandbox</span>
          <span class="ml-auto hidden items-center font-mono text-[11px] leading-none text-muted sm:flex">
            ~/project
          </span>
          <span class="ml-auto flex items-center gap-1.5 text-[11px] leading-none text-muted sm:ml-0">
            <span
              class={`size-1.5 rounded-full transition-colors duration-500 ${statusDotStyles[bootState()]}`}
            />
            <span>{statusLabels[bootState()]}</span>
          </span>
          {previewUrl() && (
            <button
              type="button"
              data-preview-toggle
              class="rounded border border-border px-1.5 py-0.5 text-[11px] leading-none text-muted transition-colors hover:border-[var(--accent)] hover:text-[var(--fg)]"
              onClick={() => setPreviewHidden((v) => !v)}
            >
              {previewHidden() ? "Show preview" : "Hide preview"}
            </button>
          )}
        </header>

        <div class="flex min-h-0 flex-1 overflow-hidden">
          <SplitPane
            direction="row"
            initialRatio={0.46}
            min={0.28}
            max={0.68}
            dataPanel="editor-terminal"
            first={editorPane()}
            second={
              previewUrl() && !previewHidden() ? (
                <SplitPane
                  direction="column"
                  initialRatio={0.58}
                  dataPanel="terminal-preview"
                  first={terminal()}
                  second={<Preview url={previewUrl()} />}
                />
              ) : (
                terminal()
              )
            }
          />
        </div>

        {/* Example strip, attached to the card's bottom edge. */}
        <footer class="flex h-9 shrink-0 items-center gap-0.5 overflow-x-auto border-t border-border bg-[color-mix(in_srgb,var(--fg)_3%,transparent)] px-2">
          {CHIPS.map((chip) => (
            <button
              type="button"
              class="flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] leading-none text-muted transition-colors hover:bg-[color-mix(in_srgb,var(--fg)_6%,transparent)] hover:text-[var(--fg)] disabled:opacity-40"
              disabled={bootState() !== "ready"}
              title={chip.note}
              onClick={() => runChip(chip)}
            >
              <span aria-hidden="true" class="text-[8px]">
                ▸
              </span>
              {chip.label}
            </button>
          ))}
        </footer>
      </div>
    </div>
  );
}
