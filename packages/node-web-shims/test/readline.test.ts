import { describe, it, expect } from "vitest";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import { createReadlineShim, createInterface, Interface } from "../src/readline.ts";

/**
 * Minimal port of node:test's common/arraystream — a Duplex-ish collector
 * with no-op pause/resume/write that tests can replace.
 */
class ArrayStream extends EventEmitter {
  readable = true;
  writable = true;
  pause(): void {}
  resume(): void {}
  write(): boolean {
    return true;
  }
}

describe("node-web-shims: readline", () => {
  it("should match node:readline type shape", () => {
    const shim = createReadlineShim();
    const _nodeReadline: typeof import("node:readline") = shim;
    expect(_nodeReadline).toBeDefined();
  });

  // Verbatim port of node v22.0.0 test-readline-interface-no-trailing-newline.js
  it("terminal interface echoes written data back to output (#47305)", () => {
    const rli = new Interface({
      terminal: true,
      input: new ArrayStream(),
      output: new ArrayStream(),
    });

    const testInput = "{\n}";

    let accum = "";
    (rli.output as unknown as { write: (data: string) => void }).write = (data) => {
      accum += data.replace("\r", "");
    };

    rli.write(testInput);

    expect(accum).toBe(testInput);
  });

  // Verbatim port of node v22.0.0 test-readline-carriage-return-between-chunks.js
  it("crlfDelay:Infinity never emits a line containing \\r across chunks", async () => {
    const input = Readable.from(
      (function* () {
        yield "a\nb";
        yield "\r\n";
      })(),
    );
    const rl = createInterface({ input, crlfDelay: Infinity });
    let carriageReturns = 0;
    const lines: string[] = [];

    rl.on("line", (line) => {
      lines.push(line);
      if (line.includes("\r")) carriageReturns++;
    });

    await new Promise<void>((resolve) => rl.on("close", resolve));

    expect(carriageReturns).toBe(0);
    expect(lines).toEqual(["a", "b"]);
  });

  // Verbatim port of node v22.0.0 test-readline-interface-recursive-writes.js
  it("recursive writes from a 'line' handler are queued, not recursed (#46731)", () => {
    const rli = new Interface({
      terminal: true,
      input: new ArrayStream(),
    });

    let recursionDepth = 0;

    const testInput = " \n}\n";
    const numberOfExpectedLines = testInput.match(/\n/g)?.length ?? 0;

    rli.on("line", () => {
      // Abort in case of infinite loop
      if (recursionDepth > numberOfExpectedLines) {
        return;
      }
      recursionDepth++;
      // Write something recursively to readline
      rli.write("foo");
    });

    rli.write(testInput);

    expect(recursionDepth).toBe(numberOfExpectedLines);
  });

  it("emits the trailing unterminated line on close", async () => {
    const input = Readable.from(["partial"]);
    const rl = createInterface({ input });
    const lines: string[] = [];
    rl.on("line", (line) => lines.push(line));
    await new Promise<void>((resolve) => rl.on("close", resolve));
    expect(lines).toEqual(["partial"]);
  });
});

describe("node-web-shims: readline terminal/close semantics", () => {
  class TrackedInput extends EventEmitter {
    isTTY = false;
    paused = false;
    pause(): this {
      this.paused = true;
      return this;
    }
    resume(): this {
      this.paused = false;
      return this;
    }
    emitData(chunk: string): void {
      this.emit("data", chunk);
    }
  }

  it("close() pauses input and removes data/end listeners", () => {
    const input = new TrackedInput();
    const rli = createInterface({ input: input as never, terminal: false });
    expect(input.listenerCount("data")).toBe(1);
    expect(input.listenerCount("end")).toBe(1);
    rli.close();
    expect(input.paused).toBe(true);
    expect(input.listenerCount("data")).toBe(0);
    expect(input.listenerCount("end")).toBe(0);
    // Post-close input must not reach the interface.
    let lines = 0;
    rli.on("line", () => lines++);
    input.emitData("ignored\n");
    expect(lines).toBe(0);
  });

  it("infers terminal from output.isTTY when the option is omitted", () => {
    const input = new TrackedInput();
    const output = new ArrayStream() as unknown as { isTTY: boolean; write(d: string): void };
    output.isTTY = true;
    const rli = createInterface({ input: input as never, output: output as never });
    expect(rli.terminal).toBe(true);
    const rli2 = createInterface({
      input: new TrackedInput() as never,
      output: { write: () => true } as never,
      terminal: false,
    });
    expect(rli2.terminal).toBe(false);
  });

  it("pty-backed input (isTTY) suppresses Interface echo — the ldisc owns it", () => {
    const input = new TrackedInput();
    input.isTTY = true;
    const written: string[] = [];
    const output = {
      isTTY: true,
      write: (d: string) => {
        written.push(d);
        return true;
      },
    };
    const rli = createInterface({ input: input as never, output: output as never });
    input.emitData("abc\n");
    expect(rli.terminal).toBe(true);
    // No Interface echo: the terminal's line discipline already echoed.
    expect(written).toEqual([]);
  });

  it("pipe-fed input still echoes in terminal mode", () => {
    const input = new TrackedInput();
    const written: string[] = [];
    const output = {
      isTTY: true,
      write: (d: string) => {
        written.push(d);
        return true;
      },
    };
    createInterface({ input: input as never, output: output as never });
    input.emitData("abc\n");
    expect(written.join("")).toContain("abc");
  });
});
