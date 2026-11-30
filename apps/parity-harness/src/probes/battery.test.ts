import { describe, it, expect } from "vitest";
import {
  devServerModuleUrl,
  resolvePinStrictness,
  versionMatches,
  setPinStrictness,
  getPinStrictness,
} from "./battery.js";

describe("resolvePinStrictness", () => {
  it("defaults to major when unset", () => {
    expect(resolvePinStrictness(undefined)).toBe("major");
  });
  it("accepts exact", () => {
    expect(resolvePinStrictness("exact")).toBe("exact");
  });
  it("falls back to major for unknown values", () => {
    expect(resolvePinStrictness("nonsense")).toBe("major");
  });
});

describe("versionMatches", () => {
  it("exact mode requires an identical version", () => {
    expect(versionMatches("19.1.1", "19.1.1", "exact")).toBe(true);
    expect(versionMatches("19.1.2", "19.1.1", "exact")).toBe(false);
    expect(versionMatches("19.2.0", "19.1.1", "exact")).toBe(false);
  });
  it("major mode accepts any version with the same major", () => {
    expect(versionMatches("19.1.1", "19.1.1", "major")).toBe(true);
    expect(versionMatches("19.9.9", "19.1.1", "major")).toBe(true);
    expect(versionMatches("18.3.1", "19.1.1", "major")).toBe(false);
  });
  it("major mode does not accept a different minor-major line", () => {
    expect(versionMatches("20.0.0", "19.1.1", "major")).toBe(false);
  });
});

describe("pin strictness setter", () => {
  it("round-trips through the module-level setting", () => {
    const previous = getPinStrictness();
    expect(setPinStrictness("exact")).toBe("exact");
    expect(getPinStrictness()).toBe("exact");
    expect(setPinStrictness("garbage")).toBe("major");
    setPinStrictness(previous);
  });
});

describe("devServerModuleUrl", () => {
  it("maps an announced index document to the source entry with a cold-cache nonce", () => {
    const url = new URL(
      devServerModuleUrl("https://preview.example/__preview/index.html", "n once"),
    );
    expect(url.pathname).toBe("/__preview/src/main.jsx");
    expect(url.searchParams.get("parity-cold")).toBe("n once");
  });

  it("maps a bare preview root to the source entry", () => {
    const url = new URL(devServerModuleUrl("https://preview.example/app/", "x"));
    expect(url.pathname).toBe("/app/src/main.jsx");
  });
});
