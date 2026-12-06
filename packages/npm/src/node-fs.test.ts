import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNodePmFs } from "./node-fs.js";
import { PackageManager } from "./package-manager.js";

/**
 * Dual-platform proof: the same PackageManager logic that runs on a VfsBus
 * in the browser runs against the real filesystem through createNodePmFs —
 * the one-implementation hypothesis (pm is platform-agnostic, only the fs
 * injection differs) exercised end-to-end.
 *
 * Uses the same ms@2.1.3 fixture as e2e.test.ts: tiny, single-file CJS, no
 * transitive deps. Skippable offline via SKIP_NETWORK_TESTS=1.
 */
const SKIP_NETWORK_TESTS = process.env.SKIP_NETWORK_TESTS === "1";

describe("node pm-fs adapter @e2e", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("createNodePmFs satisfies the PmFs surface on the real filesystem", () => {
    dir = mkdtempSync(join(tmpdir(), "pmfs-"));
    const fs = createNodePmFs();
    const target = join(dir, "a", "b");
    fs.mkdirSync(target, { recursive: true });
    expect(fs.existsSync(target)).toBe(true);
    fs.writeFileSync(join(target, "f.txt"), "hello");
    expect(fs.readFileSync(join(target, "f.txt"), "utf8")).toBe("hello");
    fs.symlinkSync(target, join(dir, "link"), "dir");
    expect(fs.lstatSync(join(dir, "link"))).toBeTruthy();
    fs.unlinkSync(join(dir, "link"));
    expect(fs.existsSync(join(dir, "link"))).toBe(false);
    fs.rmSync(target, { recursive: true });
    expect(fs.existsSync(target)).toBe(false);
  });

  it.skipIf(SKIP_NETWORK_TESTS)(
    "installs ms@2.1.3 onto the real filesystem end-to-end",
    async () => {
      dir = mkdtempSync(join(tmpdir(), "pm-node-install-"));
      const fs = createNodePmFs();
      const pm = new PackageManager({ vfs: fs, cwd: dir });

      await pm.install(["ms@2.1.3"]);

      // Lockfile written through the async writeFile path.
      expect(existsSync(join(dir, "package-lock.json"))).toBe(true);
      const lock = JSON.parse(readFileSync(join(dir, "package-lock.json"), "utf8"));
      expect(lock.packages["node_modules/ms"].version).toBe("2.1.3");

      // Virtual store materialized with the package contents on real disk.
      const storeEntry = join(dir, "node_modules", ".bolo", "ms@2.1.3", "node_modules", "ms");
      expect(existsSync(join(storeEntry, "package.json"))).toBe(true);
      expect(existsSync(join(storeEntry, "index.js"))).toBe(true);
    },
    60000,
  );
});
