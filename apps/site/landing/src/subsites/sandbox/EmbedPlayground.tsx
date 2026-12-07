import "../../demo/client-globals";
import { createEffect, createSignal, onMount, Show } from "solid-js";
import type { BrowserContainer } from "@bolojs/runtime";
import { bootSubsite } from "../shared/boot";

const DEFAULT_PROGRAM = `// Node.js running entirely in your browser — no server involved.
import { createHash } from 'node:crypto';
import os from 'node:os';

console.log('platform:', os.platform(), 'arch:', os.arch());
console.log('sha256("hello"):',
  createHash('sha256').update('hello').digest('hex').slice(0, 16) + '…');
console.log('pid:', process.pid, 'node:', process.version);
`;

/**
 * Minimal iframe-friendly embed: editor + run + console. Designed as the
 * proof-of-product artifact a docs site can drop into an iframe — no chrome,
 * no navigation, small surface. Query params: ?autorun=1 to run on boot.
 */
const EmbedPlayground = () => {
  const [ready, setReady] = createSignal(false);
  const [running, setRunning] = createSignal(false);
  const [code, setCode] = createSignal(DEFAULT_PROGRAM);
  const [output, setOutput] = createSignal("");
  let container: BrowserContainer | undefined;

  const run = async () => {
    if (!container || running()) return;
    setRunning(true);
    setOutput("");
    try {
      const target = container.workdir + "/embed-main.mjs";
      await container.fs.mkdir(container.workdir, { recursive: true });
      await container.fs.writeFile(target, code());
      const proc = container.spawn("node", ["embed-main.mjs"]);
      const reader = proc.output.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          setOutput((prev) => prev + value);
        }
      } finally {
        reader.releaseLock();
      }
      const exit = await proc.exit;
      if (exit !== 0) setOutput((prev) => prev + `\n(exit ${exit})`);
    } catch (err) {
      setOutput((prev) => prev + `\nerror: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRunning(false);
    }
  };

  onMount(async () => {
    container = await bootSubsite();
    setReady(true);
    if (new URLSearchParams(location.search).get("autorun") === "1") void run();
  });

  createEffect(() => {
    // no-op reactive anchor; keeps solid's compiler happy about signals in JSX
    void ready();
  });

  return (
    <div style={{
      display: "flex", "flex-direction": "column", height: "100vh",
      "font-family": "ui-monospace, monospace", background: "#0d1117", color: "#e6edf3",
    }}>
      <div style={{ display: "flex", "align-items": "center", gap: "8px", padding: "6px 10px", "border-bottom": "1px solid #30363d" }}>
        <button
          onClick={() => void run()}
          disabled={!ready() || running()}
          style={{
            background: "#238636", color: "#fff", border: "none", "border-radius": "6px",
            padding: "4px 14px", cursor: "pointer", opacity: !ready() || running() ? 0.5 : 1,
          }}
        >
          {running() ? "running…" : ready() ? "▶ run" : "booting…"}
        </button>
        <span style={{ "font-size": "11px", color: "#8b949e" }}>node in-browser · zero server</span>
      </div>
      <textarea
        value={code()}
        onInput={(e) => setCode(e.currentTarget.value)}
        spellcheck={false}
        style={{
          flex: 1, background: "#0d1117", color: "#e6edf3", border: "none", resize: "none",
          padding: "10px", "font-family": "inherit", "font-size": "13px", outline: "none",
          "min-height": "40%",
        }}
      />
      <pre style={{
        flex: 1, margin: 0, padding: "10px", overflow: "auto", "border-top": "1px solid #30363d",
        "font-size": "12px", "white-space": "pre-wrap", color: "#a5d6a7",
      }}>
        {output() || "// output appears here"}
      </pre>
    </div>
  );
};

export default EmbedPlayground;
