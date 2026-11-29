import { describe, it, expect, vi, beforeEach } from "vitest";

const readFile = vi.fn((_path: string) => "");
const exists = vi.fn((_path: string) => true);

vi.mock("node:fs", () => ({
  existsSync: (path: string) => exists(path),
  readFileSync: (path: string) => readFile(path),
}));

const {
  coopCoepHeaders,
  corpHeader,
  hostHeaders,
  hostHeadersFile,
  classicSwScript,
  bolojsHostConfigPlugin,
} = await import("./host-config.js");

describe("hostHeaders", () => {
  it("extends coopCoepHeaders with Cross-Origin-Resource-Policy", () => {
    expect(hostHeaders).toEqual({
      ...coopCoepHeaders,
      ...corpHeader,
    });
    expect(hostHeaders["Cross-Origin-Resource-Policy"]).toBe("same-origin");
  });

  it("reuses the coopCoepHeaders literals rather than duplicating them", () => {
    expect(hostHeaders["Cross-Origin-Opener-Policy"]).toBe(
      coopCoepHeaders["Cross-Origin-Opener-Policy"],
    );
    expect(hostHeaders["Cross-Origin-Embedder-Policy"]).toBe(
      coopCoepHeaders["Cross-Origin-Embedder-Policy"],
    );
  });
});

describe("hostHeadersFile", () => {
  it("renders a single /* block in Cloudflare Pages / Netlify format", () => {
    const expected = [
      "/*",
      ...Object.entries(hostHeaders).map(([name, value]) => `  ${name}: ${value}`),
      "",
    ].join("\n");
    expect(hostHeadersFile()).toBe(expected);
    expect(hostHeadersFile()).toContain("  Cross-Origin-Opener-Policy: same-origin");
    expect(hostHeadersFile()).toContain("  Cross-Origin-Resource-Policy: same-origin");
  });

  it("keeps insertion order of the header set", () => {
    const body = hostHeadersFile({ "X-A": "1", "X-B": "2" });
    expect(body).toBe("/*\n  X-A: 1\n  X-B: 2\n");
  });

  it("accepts a custom header set for apps needing a different COEP value", () => {
    const body = hostHeadersFile({ "Cross-Origin-Embedder-Policy": "require-corp" });
    expect(body).toContain("Cross-Origin-Embedder-Policy: require-corp");
    expect(body).not.toContain("credentialless");
  });
});

describe("classicSwScript", () => {
  beforeEach(() => {
    readFile.mockReset();
    exists.mockReset().mockReturnValue(true);
  });

  it("returns the classic SW artifact from @bolojs/sandbox", () => {
    readFile.mockReturnValue("function initSW(){}\ninitSW(self);\n");
    expect(classicSwScript()).toContain("initSW(self)");
  });

  it("throws a build-order error when the sandbox package is not built", () => {
    exists.mockReturnValue(false);
    expect(() => classicSwScript()).toThrow(/is not built/);
  });
});

describe("bolojsHostConfigPlugin", () => {
  const emit = (plugin: ReturnType<typeof bolojsHostConfigPlugin>) => {
    const files: Array<{ fileName: string; source: string }> = [];
    const hook = plugin.generateBundle;
    if (typeof hook !== "function") throw new Error("generateBundle hook missing");
    (hook as (this: unknown) => void).call({
      emitFile: (file: { fileName: string; source: string }) => files.push(file),
    });
    return files;
  };

  beforeEach(() => {
    readFile.mockReset().mockReturnValue("function initSW(){}\ninitSW(self);\n");
    exists.mockReset().mockReturnValue(true);
  });

  it("emits sw.js and _headers into the build output", () => {
    const files = emit(bolojsHostConfigPlugin());
    expect(files.map((f) => f.fileName).sort()).toEqual(["_headers", "sw.js"]);
    expect(files.find((f) => f.fileName === "sw.js")?.source).toContain("initSW(self)");
    expect(files.find((f) => f.fileName === "_headers")?.source).toBe(hostHeadersFile());
  });

  it("honours a custom swPath", () => {
    const files = emit(bolojsHostConfigPlugin({ swPath: "/demo/sw.js" }));
    expect(files.map((f) => f.fileName)).toContain("demo/sw.js");
  });

  it("can skip the service worker or the headers file", () => {
    const noSw = emit(bolojsHostConfigPlugin({ serviceWorker: false }));
    expect(noSw.map((f) => f.fileName)).toEqual(["_headers"]);
    const noHeaders = emit(bolojsHostConfigPlugin({ headersFile: false }));
    expect(noHeaders.map((f) => f.fileName)).toEqual(["sw.js"]);
  });

  it("writes a custom header set into _headers", () => {
    const files = emit(
      bolojsHostConfigPlugin({ headers: { "Cross-Origin-Embedder-Policy": "require-corp" } }),
    );
    expect(files.find((f) => f.fileName === "_headers")?.source).toContain("require-corp");
  });
});
