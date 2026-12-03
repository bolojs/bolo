/** @jsxImportSource solid-js */
import "./client-globals";
import { createSignal, For, onMount } from "solid-js";
import { boot, type BrowserContainer } from "@bolojs/runtime";
import { getLogger } from "@bolojs/log/browser";
import { catalogPreviewServers } from "../subsites/shared/boot";
import { splitShellWords } from "../subsites/shared/shell-words";
import Terminal from "../subsites/ui/Terminal";
import Editor from "./Editor";

declare global {
  var __preferLocalRolldown: boolean | undefined;
}

// See Demo.tsx: prefer the same-origin rolldown build over esm.sh.
globalThis.__preferLocalRolldown = true;

const logger = getLogger(["bolo", "site-landing", "hero-demo"]);

const SERVER_JS = `import { createServer } from "node:http";

createServer((req, res) => {
  res.end("hello from this tab");
}).listen(3000);

// press a command below to run it
`;

const PACKAGE_JSON = JSON.stringify({ name: "demo", private: true, type: "module" }, null, 2);

interface Command {
  label: string;
  line: string;
}

const COMMANDS: Command[] = [
  { label: "Start the server", line: "node server.js" },
  { label: "Install a package", line: "npm install chalk" },
];

type BootState = "booting" | "ready" | "error";

/**
 * Landing hero: a real container in a light editor / terminal / command-card
 * shell. Commands run in the tab; when the server announces itself the demo
 * requests it once and prints the response, so the visitor sees localhost
 * answer without leaving the page.
 */
export default function HeroDemo() {
  const [state, setState] = createSignal<BootState>("booting");
  const [lines, setLines] = createSignal<string[]>([]);
  const [source, setSource] = createSignal(SERVER_JS);
  const [input, setInput] = createSignal({ value: "", trigger: 0 });
  const [active, setActive] = createSignal(COMMANDS[0]!.line);
  let container: BrowserContainer | undefined;
  let current: ReturnType<BrowserContainer["spawn"]> | null = null;

  const append = (s: string) => setLines((prev) => [...prev, s]);

  const drain = async (proc: ReturnType<BrowserContainer["spawn"]>) => {
    const reader = proc.output.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        append(value);
      }
    } finally {
      reader.releaseLock();
    }
    return proc.exit;
  };

  const run = async (line: string) => {
    if (!container) return;
    const [command, ...args] = splitShellWords(line);
    if (!command) return;
    await container.fs.writeFile(`${container.workdir}/server.js`, source());
    try {
      const proc = container.spawn(command, args);
      current = proc;
      const code = await drain(proc);
      if (code !== 0) append(`\x1b[2mexit ${code}\x1b[0m\r\n`);
    } catch (err) {
      append(`\x1b[31m${err instanceof Error ? err.message : String(err)}\x1b[0m\r\n`);
    } finally {
      current = null;
    }
  };

  const press = (cmd: Command) => {
    if (state() !== "ready") return;
    setActive(cmd.line);
    setInput((prev) => ({ value: cmd.line, trigger: prev.trigger + 1 }));
  };

  onMount(() => {
    (async () => {
      try {
        container = await boot({
          workdirName: "/home/web",
          swPath: "/sw.js",
          previewServers: catalogPreviewServers(),
        });
        container.on("server-ready", (port, url) => {
          const resolved = new URL(url, location.origin);
          // boot() announces the registered framework preview adapters
          // ("/__preview/", "/__next/") as server-ready; those are not user
          // servers. A user server announces a virtual URL ("/__virtual__/<port>").
          if (!resolved.pathname.includes("/__virtual__/")) return;
          void fetch(resolved)
            .then((r) => r.text())
            .then((body) => {
              append(`\x1b[32mlistening on localhost:${port}\x1b[0m\r\n`);
              append(`\x1b[2m$ curl localhost:${port}\x1b[0m\r\n${body}\r\n`);
            })
            .catch(() => append(`\x1b[32mlistening on localhost:${port}\x1b[0m\r\n`));
        });
        await container.mount({
          "package.json": { file: { contents: PACKAGE_JSON } },
          "server.js": { file: { contents: SERVER_JS } },
        });
        setState("ready");
      } catch (err) {
        logger.error("hero boot failed", { error: err instanceof Error ? err.message : String(err) });
        setState("error");
        append("\x1b[31mThe runtime could not start in this browser. Try Chrome, or open the playground.\x1b[0m\r\n");
      }
    })();
  });

  return (
    <div class="landing-hero-shell" data-boot-state={state()}>
      <section class="landing-hero-pane" aria-label="Editor">
        <header class="landing-hero-pane-head">server.js</header>
        <div class="min-h-0 flex-1">
          <Editor value={source()} onChange={setSource} />
        </div>
      </section>
      <section class="landing-hero-pane landing-hero-pane-term" aria-label="Terminal">
        <Terminal
          lines={lines()}
          disabled={state() !== "ready"}
          inputValue={input().value}
          focusTrigger={input().trigger}
          prompt={"\x1b[34m~/demo\x1b[0m $ "}
          onSubmit={run}
          onInterrupt={() => current?.kill()}
        />
      </section>
      <div class="landing-hero-cmds">
        <For each={COMMANDS}>
          {(cmd) => (
            <button
              type="button"
              class="landing-hero-cmd"
              classList={{ "is-active": active() === cmd.line }}
              disabled={state() !== "ready"}
              onClick={() => press(cmd)}
            >
              <span>{cmd.label}</span>
              <code>{cmd.line}</code>
            </button>
          )}
        </For>
      </div>
    </div>
  );
}
