import { describe, it, expect, vi, beforeEach } from "vitest";

const readFile = vi.fn();
const exists = vi.fn(() => true);

vi.mock("node:fs", () => ({
  existsSync: (...args: unknown[]) => exists(...args),
  readFileSync: (...args: unknown[]) => readFile(...args),
}));

const { coopCoepHeaders, corpHeader, hostHeaders, hostHeadersFile, classicSwScript } = await import(
  "./host-config.js"
);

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
