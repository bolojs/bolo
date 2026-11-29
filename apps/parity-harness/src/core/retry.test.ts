import { describe, it, expect } from "vitest";
import { runProbeWithRetry } from "./retry.js";
import { UnsupportedError, type ProbeCell, type ProbeDefinition } from "../types.js";

const probe = (overrides: Partial<ProbeDefinition> = {}): ProbeDefinition => ({
  id: "PARITY-T000",
  name: "test probe",
  stage: "boot",
  description: "unit test probe",
  timeoutMs: 1000,
  run: async () => ({}),
  ...overrides,
});

const cell = (status: ProbeCell["status"], extra: Partial<ProbeCell> = {}): ProbeCell => ({
  status,
  durationMs: 10,
  ...extra,
});

describe("runProbeWithRetry", () => {
  it("passes through a clean first-attempt pass with attempts=1", async () => {
    const result = await runProbeWithRetry(probe(), () => Promise.resolve(cell("pass")));
    expect(result.status).toBe("pass");
    expect(result.attempts).toBe(1);
  });

  it("never retries an unsupported verdict", async () => {
    let calls = 0;
    const result = await runProbeWithRetry(probe(), () => {
      calls += 1;
      return Promise.resolve(cell("unsupported", { note: "no such capability" }));
    });
    expect(calls).toBe(1);
    expect(result.status).toBe("unsupported");
    expect(result.attempts).toBe(1);
  });

  it("never retries a skip verdict", async () => {
    let calls = 0;
    const result = await runProbeWithRetry(probe(), () => {
      calls += 1;
      return Promise.resolve(cell("skip"));
    });
    expect(calls).toBe(1);
    expect(result.status).toBe("skip");
  });

  it("marks pass-after-retry as flaky, never plain pass", async () => {
    let calls = 0;
    const result = await runProbeWithRetry(probe(), () => {
      calls += 1;
      return Promise.resolve(calls === 1 ? cell("fail", { note: "boom" }) : cell("pass"));
    });
    expect(calls).toBe(2);
    expect(result.status).toBe("flaky");
    expect(result.attempts).toBe(2);
    expect(result.note).toContain("boom");
  });

  it("records the second failure when both attempts fail", async () => {
    let calls = 0;
    const result = await runProbeWithRetry(probe(), () => {
      calls += 1;
      return Promise.resolve(cell("fail", { note: `fail-${calls}` }));
    });
    expect(calls).toBe(2);
    expect(result.status).toBe("fail");
    expect(result.attempts).toBe(2);
    expect(result.note).toContain("fail-2");
    expect(result.note).toContain("fail-1");
  });

  it("classifies a thrown UnsupportedError as unsupported", async () => {
    const result = await runProbeWithRetry(probe(), () =>
      Promise.reject(new UnsupportedError("not implemented")),
    );
    expect(result.status).toBe("unsupported");
    expect(result.attempts).toBe(1);
  });

  it("classifies a thrown generic error as fail and retries once", async () => {
    let calls = 0;
    const result = await runProbeWithRetry(probe(), () => {
      calls += 1;
      if (calls === 1) return Promise.reject(new Error("first attempt blew up"));
      return Promise.resolve(cell("pass"));
    });
    expect(calls).toBe(2);
    expect(result.status).toBe("flaky");
    expect(result.note).toContain("first attempt blew up");
  });

  it("upgrades to unsupported when the retry says unsupported", async () => {
    let calls = 0;
    const result = await runProbeWithRetry(probe(), () => {
      calls += 1;
      return Promise.resolve(
        calls === 1
          ? cell("fail", { note: "transient" })
          : cell("unsupported", { note: "genuinely absent" }),
      );
    });
    expect(result.status).toBe("unsupported");
    expect(result.attempts).toBe(2);
    expect(result.note).toContain("genuinely absent");
  });

  it("makes exactly two attempts, never more", async () => {
    let calls = 0;
    await runProbeWithRetry(probe(), () => {
      calls += 1;
      return Promise.resolve(cell("fail"));
    });
    expect(calls).toBe(2);
  });
});
