import { describe, it, expect } from "vitest";
import { VfsBus } from "@bolojs/fs";
import { createModuleShim } from "./module-shim.js";

describe("createModuleShim", () => {
  it("resolves node builtins via the supplied getShim", () => {
    const vfs = new VfsBus();
    const pathShim = { sep: "/" };
    const moduleShim = createModuleShim({
      vfs,
      getShim: (name) => (name === "path" ? pathShim : undefined),
    });

    const require = moduleShim.createRequire("/entry.ts");
    expect(require("node:path")).toBe(pathShim);
    expect(require("path")).toBe(pathShim);
  });

  it("resolves subpath builtins via the parent shim's variant property", () => {
    const vfs = new VfsBus();
    const promises = { readFile: () => {} };
    const fsShim = { promises };
    const pathShim = { posix: { sep: "/" }, win32: { sep: "\\" } };
    const utilShim = { types: { isDate: () => true } };
    const moduleShim = createModuleShim({
      vfs,
      getShim: (name) =>
        (({ fs: fsShim, path: pathShim, util: utilShim }) as Record<string, unknown>)[name],
    });
    const require = moduleShim.createRequire("/entry.ts");

    expect(require("node:fs/promises")).toBe(promises);
    expect(require("node:path/win32")).toBe(pathShim.win32);
    expect(require("node:util/types")).toBe(utilShim.types);
  });

  it("resolves dns/promises to the dns shim itself (its API is already promisified)", () => {
    const vfs = new VfsBus();
    const dnsShim = { resolve4: () => Promise.resolve([]) };
    const moduleShim = createModuleShim({
      vfs,
      getShim: (name) => (name === "dns" ? dnsShim : undefined),
    });
    const require = moduleShim.createRequire("/entry.ts");

    expect(require("node:dns/promises")).toBe(dnsShim);
  });

  it("prefers a dedicated registry key over the parent-property walk", () => {
    const vfs = new VfsBus();
    const dedicated = { scheduler: true };
    const timersShim = { setTimeout: () => {} };
    const moduleShim = createModuleShim({
      vfs,
      getShim: (name) =>
        (({ timers: timersShim, "timers/promises": dedicated }) as Record<string, unknown>)[name],
    });
    const require = moduleShim.createRequire("/entry.ts");

    expect(require("node:timers/promises")).toBe(dedicated);
  });

  it("throws a clear error for a builtin with no registered shim", () => {
    const vfs = new VfsBus();
    const moduleShim = createModuleShim({ vfs, getShim: () => undefined });
    const require = moduleShim.createRequire("/entry.ts");

    expect(() => require("node:worker_threads")).toThrow(
      /no browser shim registered for node builtin "worker_threads"/,
    );
  });

  it("throws a clear extension-point message for an unregistered pluggable builtin", () => {
    const vfs = new VfsBus();
    const moduleShim = createModuleShim({ vfs, getShim: () => undefined });
    const require = moduleShim.createRequire("/entry.ts");

    expect(() => require("node:dgram")).toThrow(/Register a custom backend/);
    expect(moduleShim.isBuiltin("dgram")).toBe(true);
  });

  it("routes a pluggable builtin through getShim when one is registered", () => {
    const vfs = new VfsBus();
    const dgramShim = { createSocket: () => {} };
    const moduleShim = createModuleShim({
      vfs,
      getShim: (name) => (name === "dgram" ? dgramShim : undefined),
    });
    const require = moduleShim.createRequire("/entry.ts");

    expect(require("node:dgram")).toBe(dgramShim);
  });

  it("loads .node files via nativeAddonLoader when provided", () => {
    const vfs = new VfsBus();
    const addon = { native: true };
    const moduleShim = createModuleShim({
      vfs,
      getShim: () => undefined,
      nativeAddonLoader: (path) => ({ path, addon }),
    });
    const require = moduleShim.createRequire("/entry.ts");

    expect(require("./native.node")).toEqual({ path: "/native.node", addon });
  });

  it("throws when a .node import has no nativeAddonLoader", () => {
    const vfs = new VfsBus();
    const moduleShim = createModuleShim({ vfs, getShim: () => undefined });
    const require = moduleShim.createRequire("/entry.ts");

    expect(() => require("./native.node")).toThrow(/Pass nativeAddonLoader/);
  });

  it("passes the resolved absolute path and the live vfs to nativeAddonLoader", () => {
    // The default resolver (@bolojs/registry's createWasmNativeAddonLoader)
    // relies on this contract: an absolute VFS path it can walk up to the
    // owning package.json, plus the same VfsBus the shim was built with.
    const vfs = new VfsBus();
    const seen: Array<{ path: string; sameVfs: boolean }> = [];
    const moduleShim = createModuleShim({
      vfs,
      getShim: () => undefined,
      nativeAddonLoader: (path, loaderVfs) => {
        seen.push({ path, sameVfs: loaderVfs === vfs });
        return { ok: true };
      },
    });
    const require = moduleShim.createRequire("/pkg/sub/entry.ts");

    expect(require("../native.node")).toEqual({ ok: true });
    expect(require("/abs/native.node")).toEqual({ ok: true });
    expect(seen).toEqual([
      { path: "/pkg/native.node", sameVfs: true },
      { path: "/abs/native.node", sameVfs: true },
    ]);
  });

  it("reads JSON files synchronously off the vfs, resolved relative to the requiring file", () => {
    const vfs = new VfsBus();
    (vfs.hot as unknown as { mkdirSync: (p: string, o?: unknown) => void }).mkdirSync("/pkg", {
      recursive: true,
    });
    (vfs.hot as unknown as { writeFileSync: (p: string, c: string) => void }).writeFileSync(
      "/pkg/data.json",
      '{"ok":true}',
    );
    const moduleShim = createModuleShim({ vfs, getShim: () => undefined });
    const require = moduleShim.createRequire("/pkg/entry.ts");

    expect(require("./data.json")).toEqual({ ok: true });
  });

  it("codes every seam-miss error with ERR_BOL_UNSUPPORTED_* naming the seam", () => {
    const vfs = new VfsBus();
    const moduleShim = createModuleShim({ vfs, getShim: () => undefined });
    const require = moduleShim.createRequire("/entry.ts");
    const codeOf = (fn: () => unknown): string | undefined => {
      try {
        fn();
      } catch (e) {
        return (e as { code?: string }).code;
      }
      return undefined;
    };

    expect(codeOf(() => require("node:dgram"))).toBe("ERR_BOL_UNSUPPORTED_DGRAM_BACKEND");
    expect(codeOf(() => require("node:tls"))).toBe("ERR_BOL_UNSUPPORTED_TLS_BACKEND");
    expect(codeOf(() => require("node:worker_threads"))).toBe("ERR_BOL_UNSUPPORTED_NODE_BUILTIN");
    expect(codeOf(() => require("./native.node"))).toBe("ERR_BOL_UNSUPPORTED_NATIVE_ADDON_LOADER");
    expect(codeOf(() => require("lodash"))).toBe("ERR_BOL_UNSUPPORTED_DYNAMIC_REQUIRE");
    // require.resolve resolves bare specifiers through the real exports-map-aware ancestor walk; a genuinely absent package fails with Node's plain "Cannot find module" error instead of a seam code.
    expect(() => require.resolve("lodash")).toThrow(/Cannot find module/);
  });

  it("throws a clear error for a dynamic require of an npm package", () => {
    const vfs = new VfsBus();
    const moduleShim = createModuleShim({ vfs, getShim: () => undefined });
    const require = moduleShim.createRequire("/entry.ts");

    expect(() => require("lodash")).toThrow(/dynamic require\(\) of npm packages is not available/);
  });

  it("resolves package exports subpaths with require conditions", () => {
    const vfs = new VfsBus();
    vfs.hot.mkdirSync("/app/node_modules/vue/compiler-sfc", { recursive: true });
    vfs.hot.writeFileSync(
      "/app/node_modules/vue/package.json",
      JSON.stringify({
        name: "vue",
        exports: {
          ".": { require: "./index.cjs.js", import: "./index.mjs" },
          "./compiler-sfc": {
            require: "./compiler-sfc/compiler-sfc.cjs.js",
            default: "./compiler-sfc/index.mjs",
          },
          "./internal": null,
        },
      }),
    );
    vfs.hot.writeFileSync(
      "/app/node_modules/vue/index.cjs.js",
      "module.exports = { entry: 'main' };",
    );
    vfs.hot.writeFileSync(
      "/app/node_modules/vue/compiler-sfc/compiler-sfc.cjs.js",
      "module.exports = { entry: 'sfc' };",
    );
    const moduleShim = createModuleShim({ vfs, getShim: () => undefined });
    const require = moduleShim.createRequire("/app/src/entry.ts");

    expect(require("vue/compiler-sfc")).toEqual({ entry: "sfc" });
    expect(require("vue")).toEqual({ entry: "main" });
    expect(require.resolve("vue/compiler-sfc")).toBe(
      "/app/node_modules/vue/compiler-sfc/compiler-sfc.cjs.js",
    );
  });

  it("honors exports encapsulation and wildcard patterns", () => {
    const vfs = new VfsBus();
    vfs.hot.mkdirSync("/app/node_modules/pkg/features", { recursive: true });
    vfs.hot.writeFileSync(
      "/app/node_modules/pkg/package.json",
      JSON.stringify({
        name: "pkg",
        exports: {
          ".": "./main.js",
          "./features/*.js": "./dist/features/*.cjs",
        },
      }),
    );
    vfs.hot.writeFileSync("/app/node_modules/pkg/main.js", "module.exports = 1;");
    vfs.hot.mkdirSync("/app/node_modules/pkg/dist/features", { recursive: true });
    vfs.hot.writeFileSync("/app/node_modules/pkg/dist/features/x.cjs", "module.exports = 'x';");
    const moduleShim = createModuleShim({ vfs, getShim: () => undefined });
    const require = moduleShim.createRequire("/app/entry.ts");

    expect(require("pkg/features/x.js")).toBe("x");
    // Encapsulated: the physical file exists but the map does not expose it.
    expect(() => require("pkg/main.js")).toThrow();
  });

  it("isBuiltin recognizes both prefixed and bare builtin names", () => {
    const vfs = new VfsBus();
    const moduleShim = createModuleShim({ vfs, getShim: () => undefined });

    expect(moduleShim.isBuiltin("node:fs")).toBe(true);
    expect(moduleShim.isBuiltin("fs")).toBe(true);
    expect(moduleShim.isBuiltin("lodash")).toBe(false);
  });

  it("exposes the Module constructor and statics (vite's named `Module` import)", () => {
    const vfs = new VfsBus();
    const moduleShim = createModuleShim({ vfs, getShim: () => undefined });
    const { Module } = moduleShim;

    const m = new Module("/app/entry.js");
    expect(m.id).toBe("/app/entry.js");
    expect(m.exports).toEqual({});

    expect(Module.builtinModules).toContain("fs");
    expect(Module.builtinModules).toContain("v8");
    expect(Module.builtinModules).toContain("http2");
    expect(typeof Module.createRequire).toBe("function");
    expect(Module._nodeModulePaths("/a/b/c")).toEqual([
      "/a/b/c/node_modules",
      "/a/b/node_modules",
      "/a/node_modules",
      "/node_modules",
    ]);
    // no-op-friendly statics
    expect(() => Module.syncBuiltinESMExports()).not.toThrow();
    expect(() => Module.register("./hooks.mjs")).not.toThrow();
    expect(Module.wrap("x()")).toBe(
      "(function (exports, require, module, __filename, __dirname) {x()\n})",
    );
  });

  it("findPackageJSON walks up from a resolved relative specifier", () => {
    const vfs = new VfsBus();
    const hot = vfs.hot as unknown as {
      mkdirSync: (p: string, o?: unknown) => void;
      writeFileSync: (p: string, c: string) => void;
    };
    hot.mkdirSync("/pkg/sub", { recursive: true });
    hot.writeFileSync("/pkg/package.json", "{}");
    hot.writeFileSync("/pkg/sub/deep.js", "");
    const moduleShim = createModuleShim({ vfs, getShim: () => undefined });

    expect(moduleShim.findPackageJSON("./sub/deep.js", "/pkg/index.js")).toBe("/pkg/package.json");
    expect(moduleShim.findPackageJSON("/pkg/sub/deep.js")).toBe("/pkg/package.json");
    expect(moduleShim.findPackageJSON("lodash")).toBeUndefined();
    expect(moduleShim.findPackageJSON("./nope.js", "/other/index.js")).toBeUndefined();
  });

  it("compiles a relative .js require with the live Module.wrapper", () => {
    const vfs = new VfsBus();
    vfs.hot.mkdirSync("/app", { recursive: true });
    vfs.hot.writeFileSync("/app/entry.js", "require('./dep.js');");
    vfs.hot.writeFileSync("/app/dep.js", "module.exports.ran = true;");
    const shim = createModuleShim({ vfs, getShim: () => undefined }) as Record<string, unknown> & {
      Module: { wrapper: string[] };
      __compileCjs: (path: string) => unknown;
      __isDefaultWrapper: () => boolean;
      createRequire: (filename: string) => (specifier: string) => unknown;
    };

    expect(shim.wrapper).toBe(shim.Module.wrapper);
    expect(shim.__isDefaultWrapper()).toBe(true);

    // Node: a program that customizes Module.wrapper before a require sees
    // the prefix run inside the required file.
    const require = shim.createRequire("/app/entry.js");
    shim.Module.wrapper[0] += "globalThis.__mwc = (globalThis.__mwc || 0) + 1;";
    expect(shim.__isDefaultWrapper()).toBe(false);
    const g = globalThis as { __mwc?: number };
    g.__mwc = 0;
    try {
      const dep = require("./dep.js") as { ran: boolean };
      expect(dep.ran).toBe(true);
      expect(g.__mwc).toBe(1);
    } finally {
      delete (globalThis as { __mwc?: number }).__mwc;
    }
  });

  it("caches relative requires by path so require.cache deletion re-executes", () => {
    const vfs = new VfsBus();
    vfs.hot.mkdirSync("/app", { recursive: true });
    vfs.hot.writeFileSync("/app/entry.js", "require('./dep.js');");
    vfs.hot.writeFileSync("/app/dep.js", "let n = 0; module.exports.count = () => ++n;");
    const shim = createModuleShim({ vfs, getShim: () => undefined });
    const require = shim.createRequire("/app/entry.js");
    const first = require("./dep.js") as { count: () => number };
    const second = require("./dep.js") as { count: () => number };
    expect(second).toBe(first);
    expect(second.count()).toBe(1);
    expect(second.count()).toBe(2);
  });
});
