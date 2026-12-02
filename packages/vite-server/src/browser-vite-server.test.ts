import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { VfsBus } from "@bolojs/fs";
import { BrowserViteServer } from "./browser-vite-server.js";

vi.mock("@sebastianwessel/quickjs", () => ({
  getTypescriptSupport: vi.fn().mockResolvedValue({
    transpileFile: (code: string, _opts?: unknown, _fileName?: string) => {
      let result = code;
      result = result.replace(/:\s*(string|number|boolean|void)\b/g, "");
      result = result.replace(/<\w+>/g, "");
      return result;
    },
  }),
}));

const mockBroadcastChannel = () => {
  const channels = new Map<string, Set<{ postMessage: (msg: unknown) => void }>>();
  return {
    Channel: vi.fn().mockImplementation(function (name: string) {
      if (!channels.has(name)) channels.set(name, new Set());
      const listeners = channels.get(name)!;
      return {
        name,
        postMessage: vi.fn((msg: unknown) => {
          for (const l of listeners) l.postMessage(msg);
        }),
        close: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };
    }),
    channels,
  };
};

describe("BrowserViteServer", () => {
  let vfs: VfsBus;
  let bc: ReturnType<typeof mockBroadcastChannel>;

  beforeEach(async () => {
    bc = mockBroadcastChannel();
    vi.stubGlobal("BroadcastChannel", bc.Channel);

    vfs = new VfsBus();
    await vfs.mkdir("/project", { recursive: true });
    await vfs.writeFile("/project/index.html", "<html><head></head><body>Hello</body></html>");
    await vfs.writeFile("/project/main.ts", 'const x: string = "hello";\nexport { x };');
    await vfs.writeFile("/project/style.css", "body { color: red; }");
    await vfs.writeFile("/project/data.json", '{"key": "value"}');
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  const createServer = async (root?: string) => {
    const server = new BrowserViteServer({ vfs, root });
    await server.start();
    return server;
  };

  it("reads files from VfsBus via transformRequest", async () => {
    const server = await createServer();
    const res = await server.transformRequest("http://localhost/main.ts");

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/javascript");
    const body = await res.text();
    expect(body).not.toContain(": string");
    expect(body).toContain('const x = "hello"');
  });

  it("returns 404 for non-existent files", async () => {
    const server = await createServer();
    const res = await server.transformRequest("http://localhost/nonexistent.js");

    expect(res.status).toBe(404);
  });

  it("serves .js files without transformation", async () => {
    await vfs.writeFile("/project/app.js", "const y = 42;");
    const server = await createServer();
    const res = await server.transformRequest("http://localhost/app.js");

    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toBe("const y = 42;");
  });

  it("rewrites bare imports in .js files through the project importmap", async () => {
    await vfs.writeFile(
      "/project/importmap.json",
      JSON.stringify({
        imports: {
          react: "https://esm.sh/react@19",
          "react-dom/": "https://esm.sh/react-dom@19/",
        },
      }),
    );
    await vfs.writeFile(
      "/project/app.js",
      `import React from "react";\nimport { createRoot } from "react-dom/client";\nconsole.log(React, createRoot);`,
    );
    const server = await createServer();
    const res = await server.transformRequest("http://localhost/app.js");

    const body = await res.text();
    expect(body).toContain('from "https://esm.sh/react@19?dev"');
    expect(body).toContain('from "https://esm.sh/react-dom@19/client?dev"');
    expect(body).not.toContain('from "react-dom/client"');
  });

  it("serves CSS with correct content type", async () => {
    const server = await createServer();
    const res = await server.transformRequest("http://localhost/style.css");

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/css");
    const body = await res.text();
    expect(body).toBe("body { color: red; }");
  });

  it("serves JSON with correct content type", async () => {
    const server = await createServer();
    const res = await server.transformRequest("http://localhost/data.json");

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/json");
  });

  it("onFetch serves index.html at root path", async () => {
    const server = await createServer();
    const req = new Request("http://localhost/");
    const res = await server.onFetch("http://localhost/", req);

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/html");
    const body = await res.text();
    expect(body).toContain("Hello");
  });

  it("onFetch serves index.html at /index.html", async () => {
    const server = await createServer();
    const req = new Request("http://localhost/index.html");
    const res = await server.onFetch("http://localhost/index.html", req);

    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("Hello");
  });

  it("onFetch delegates non-html to transformRequest", async () => {
    const server = await createServer();
    const req = new Request("http://localhost/main.ts");
    const res = await server.onFetch("http://localhost/main.ts", req);

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/javascript");
  });

  it("transformIndexHtml injects importmap from VFS", async () => {
    await vfs.writeFile(
      "/project/importmap.json",
      JSON.stringify({
        imports: { react: "https://esm.sh/react@18" },
      }),
    );

    const server = await createServer();
    const html = "<html><head></head><body></body></html>";
    const result = await server.transformIndexHtml(html);

    expect(result).toContain('<script type="importmap">');
    expect(result).toContain('"react":"https://esm.sh/react@18"');
    expect(result).toContain("</head>");
  });

  it("transformIndexHtml injects the HMR client without an importmap", async () => {
    const server = await createServer();
    const html = "<html><head></head><body></body></html>";
    const result = await server.transformIndexHtml(html);

    expect(result).toContain("react-refresh");
    expect(result).toContain("__vite_hot_context__");
    expect(result).not.toContain('<script type="importmap">');
  });

  it("transformIndexHtml appends importmap before </head>", async () => {
    await vfs.writeFile("/project/importmap.json", "{}");

    const server = await createServer();
    const html = "<html><head><title>Test</title></head><body></body></html>";
    const result = await server.transformIndexHtml(html);

    const headIdx = result.indexOf("</head>");
    const scriptIdx = result.indexOf('<script type="importmap">');
    expect(scriptIdx).toBeLessThan(headIdx);
  });

  it("transformIndexHtml appends importmap at start when no </head>", async () => {
    await vfs.writeFile("/project/importmap.json", "{}");

    const server = await createServer();
    const html = "<div>no head</div>";
    const result = await server.transformIndexHtml(html);

    expect(result.startsWith('<script type="importmap">')).toBe(true);
    expect(result).toContain("<div>no head</div>");
  });

  it("transformIndexHtml still injects HMR for invalid importmap.json", async () => {
    await vfs.writeFile("/project/importmap.json", "not json");

    const server = await createServer();
    const html = "<html><head></head><body></body></html>";
    const result = await server.transformIndexHtml(html);

    expect(result).toContain("__vite_hot_context__");
    expect(result).not.toContain('<script type="importmap">');
  });

  it("uses custom root option", async () => {
    await vfs.mkdir("/custom", { recursive: true });
    await vfs.writeFile("/custom/app.ts", "const z: number = 1;");

    const server = await createServer("/custom");
    const res = await server.transformRequest("http://localhost/app.ts");

    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("const z = 1");
  });

  it("broadcastHMR normalizes VFS paths and sends via BroadcastChannel", async () => {
    const server = await createServer();
    server.broadcastHmr({ type: "update", path: "/project/main.ts" });

    expect(bc.Channel).toHaveBeenCalledWith("vite-hmr");
    const channel = bc.Channel.mock.results[0].value;
    expect(channel.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "update", path: "/main.ts", timestamp: expect.any(Number) }),
    );
  });

  it("_transformModule throws if server not started", async () => {
    const server = new BrowserViteServer({ vfs });

    await expect(server._transformModule("/test.ts", 'const x: string = "hi"')).rejects.toThrow(
      "not started",
    );
  });

  it("sets Cache-Control: no-cache on responses", async () => {
    const server = await createServer();
    const res = await server.transformRequest("http://localhost/style.css");

    expect(res.headers.get("Cache-Control")).toBe("no-cache");
  });

  it("rewrites locally installed non-React npm imports to the npm module endpoint", async () => {
    await vfs.mkdir("/project/node_modules/answer", { recursive: true });
    await vfs.writeFile(
      "/project/node_modules/answer/package.json",
      JSON.stringify({ name: "answer", type: "module", main: "./index.js" }),
    );
    await vfs.writeFile("/project/node_modules/answer/index.js", "export const value = 42;");
    await vfs.writeFile("/project/main.ts", 'import { value } from "answer";\nconsole.log(value);');
    const server = await createServer();
    const res = await server.transformRequest("http://localhost/main.ts");

    expect(await res.text()).toContain('from "/_npm/answer"');
  });

  it("serves a locally installed npm package as browser ESM", async () => {
    await vfs.mkdir("/project/node_modules/answer", { recursive: true });
    await vfs.writeFile(
      "/project/node_modules/answer/package.json",
      JSON.stringify({ name: "answer", type: "module", main: "./index.js" }),
    );
    await vfs.writeFile("/project/node_modules/answer/index.js", "export const value = 42;");
    const server = await createServer();
    const res = await server.onFetch(
      "http://localhost/_npm/answer",
      new Request("http://localhost/_npm/answer"),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/javascript");
    expect(await res.text()).toContain("value");
  });

  it("preserves named exports from simple CJS npm packages", async () => {
    await vfs.mkdir("/project/node_modules/cjs-answer", { recursive: true });
    await vfs.writeFile(
      "/project/node_modules/cjs-answer/package.json",
      JSON.stringify({ name: "cjs-answer", main: "./index.js" }),
    );
    await vfs.writeFile(
      "/project/node_modules/cjs-answer/index.js",
      'exports.value = 42; module.exports.extra = "yes";',
    );
    const server = await createServer();
    const res = await server.onFetch(
      "http://localhost/_npm/cjs-answer",
      new Request("http://localhost/_npm/cjs-answer"),
    );

    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toMatch(/export\s*\{[^}]*value/);
  });

  it("bundles packages linked through the virtual store layout", async () => {
    const target = "/project/node_modules/.bolo/answer@1.0.0/node_modules/answer";
    await vfs.mkdir(target, { recursive: true });
    await vfs.writeFile(
      `${target}/package.json`,
      JSON.stringify({ name: "answer", type: "module", main: "./index.js" }),
    );
    await vfs.writeFile(`${target}/index.js`, "export const value = 42;");
    vfs.hot.mkdirSync("/project/node_modules", { recursive: true });
    vfs.hot.symlinkSync(target, "/project/node_modules/answer", "dir");
    const server = await createServer();
    const res = await server.onFetch(
      "http://localhost/_npm/answer",
      new Request("http://localhost/_npm/answer"),
    );

    expect(res.status).toBe(200);
    expect(await res.text()).toContain("value");
  });

  it("keeps React-dependent packages on CDN resolution", async () => {
    await vfs.mkdir("/project/node_modules/reactish", { recursive: true });
    await vfs.writeFile(
      "/project/node_modules/reactish/package.json",
      JSON.stringify({
        name: "reactish",
        main: "./index.js",
        peerDependencies: { react: "^19" },
      }),
    );
    await vfs.writeFile("/project/node_modules/reactish/index.js", "export const x = 1;");
    await vfs.writeFile(
      "/project/importmap.json",
      JSON.stringify({ imports: { reactish: "https://esm.sh/reactish@1" } }),
    );
    await vfs.writeFile("/project/main.ts", 'import { x } from "reactish";\nexport { x };');
    const server = await createServer();
    const res = await server.transformRequest("http://localhost/main.ts");

    expect(await res.text()).toContain('from "https://esm.sh/reactish@1"');
  });

  it("marks CSS imports in transformed modules with ?import", async () => {
    await vfs.writeFile("/project/main.ts", 'import "./style.css";\nexport const x: number = 1;');
    const server = await createServer();
    const res = await server.transformRequest("http://localhost/main.ts");

    expect(await res.text()).toContain("./style.css?import");
  });

  it("stop closes BroadcastChannel", async () => {
    const server = await createServer();
    await server.stop();

    const bcInstance = bc.Channel.mock.results[0].value;
    expect(bcInstance.close).toHaveBeenCalled();
  });

  it("transpiles JSX using the automatic runtime, with no raw JSX left", async () => {
    await vfs.writeFile(
      "/project/App.tsx",
      "export default function App() { return <h1>Hi</h1>; }",
    );
    const server = await createServer();
    const res = await server.transformRequest("http://localhost/App.tsx");

    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("react/jsx-runtime");
    expect(body).not.toMatch(/<h1>/);
    expect(body).not.toContain("React.createElement");
  });
  it("serves CSS modules with scoped class mappings", async () => {
    await vfs.writeFile(
      "/project/Button.module.css",
      ".root { color: red; } .label { color: blue; }",
    );
    const server = await createServer();
    const res = await server.transformRequest("http://localhost/Button.module.css?import");

    const body = await res.text();
    expect(body).toContain("const classes = {");
    expect(body).toContain('"root": "root_');
    expect(body).toContain('"label": "label_');
    expect(body).toContain(".root_");
    expect(body).toContain("data-vite-dev-id");
  });

  it("serves imported plain CSS as a replaceable style module", async () => {
    const server = await createServer();
    const res = await server.transformRequest("http://localhost/style.css?import");

    const body = await res.text();
    expect(body).toContain("data-vite-dev-id");
    expect(body).toContain("style.textContent = css");
    expect(body).toContain("export default css");
  });

  it("registers JSX components with React Refresh", async () => {
    await vfs.writeFile(
      "/project/App.tsx",
      "export default function App() { return <h1>Hi</h1>; }",
    );
    const server = await createServer();
    const res = await server.transformRequest("http://localhost/App.tsx");

    const body = await res.text();
    expect(body).toContain('window.__vite_hot_context__("/App.tsx")');
    expect(body).toContain('$RefreshReg$(App, "/App.tsx App")');
  });
});
