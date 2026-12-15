import { describe, expect, it } from "vitest";
import { createWispTransport } from "./wisp-transport.js";

/** In-memory WebSocket mock capturing sent frames and scripting responses. */
class MockWebSocket {
  static instances: MockWebSocket[] = [];
  readonly url: string;
  binaryType = "arraybuffer";
  readyState = 0;
  readonly OPEN = 1;
  sent: Uint8Array[] = [];
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: { data: ArrayBuffer }) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
    queueMicrotask(() => {
      this.readyState = 1;
      this.onopen?.();
    });
  }

  send(frame: Uint8Array | ArrayBufferView): void {
    this.sent.push(new Uint8Array((frame as Uint8Array).buffer ?? frame));
  }

  close(): void {
    this.onclose?.();
  }

  /** Test helper: deliver a server frame. */
  receive(type: number, streamId: number, payload: Uint8Array): void {
    const frame = new Uint8Array(5 + payload.length);
    new DataView(frame.buffer).setUint32(1, streamId >>> 0, true);
    frame[0] = type;
    frame.set(payload, 5);
    this.onmessage?.({ data: frame.buffer });
  }

  static reset(): void {
    MockWebSocket.instances = [];
  }
}

const frameType = (frame: Uint8Array): number => frame[0] ?? -1;
const frameStreamId = (frame: Uint8Array): number => new DataView(frame.buffer).getUint32(1, true);
const framePayload = (frame: Uint8Array): Uint8Array => frame.slice(5);

const freshTransport = () => {
  MockWebSocket.reset();
  return createWispTransport({
    url: "ws://wisp.test/",
    WebSocketImpl: MockWebSocket as unknown as typeof WebSocket,
  });
};

describe("wisp transport", () => {
  it("sends a CONNECT frame with TCP stream type, port and hostname", async () => {
    const transport = freshTransport();
    await transport.connect({ host: "example.com", port: 443 } as never, () => {});
    const ws = MockWebSocket.instances[0]!;
    const connect = ws.sent[0]!;
    expect(frameType(connect)).toBe(0x01);
    const payload = framePayload(connect);
    expect(payload[0]).toBe(0x01); // TCP
    expect(new DataView(payload.buffer).getUint16(1, true)).toBe(443);
    expect(new TextDecoder().decode(payload.slice(3))).toBe("example.com");
  });

  it("multiplexes DATA frames under distinct stream ids", async () => {
    const transport = freshTransport();
    const first = await transport.connect({ host: "a.test", port: 80 } as never, () => {});
    const second = await transport.connect({ host: "b.test", port: 81 } as never, () => {});
    const ws = MockWebSocket.instances[0]!;
    const writer1 = first.writable.getWriter();
    const writer2 = second.writable.getWriter();
    await writer1.write(new Uint8Array([1, 2]));
    await writer2.write(new Uint8Array([3]));
    const dataFrames = ws.sent.filter((f) => frameType(f) === 0x02);
    expect(dataFrames.length).toBe(2);
    expect(frameStreamId(dataFrames[0]!)).not.toBe(frameStreamId(dataFrames[1]!));
    expect([...framePayload(dataFrames[0]!)]).toEqual([1, 2]);
    writer1.releaseLock();
    writer2.releaseLock();
  });

  it("delivers inbound DATA payloads to the correct stream readable", async () => {
    const transport = freshTransport();
    const conn = await transport.connect({ host: "a.test", port: 80 } as never, () => {});
    const ws = MockWebSocket.instances[0]!;
    const connectFrame = ws.sent[0]!;
    const streamId = frameStreamId(connectFrame);
    ws.receive(0x02, streamId, new Uint8Array([9, 8, 7]));
    const reader = conn.readable.getReader();
    const { value } = await reader.read();
    expect([...(value ?? [])]).toEqual([9, 8, 7]);
    reader.releaseLock();
  });

  it("closes the stream readable when the server sends CLOSE with reason 0", async () => {
    const transport = freshTransport();
    const conn = await transport.connect({ host: "a.test", port: 80 } as never, () => {});
    const ws = MockWebSocket.instances[0]!;
    const streamId = frameStreamId(ws.sent[0]!);
    ws.receive(0x04, streamId, new Uint8Array([0]));
    const reader = conn.readable.getReader();
    const { done } = await reader.read();
    expect(done).toBe(true);
    reader.releaseLock();
  });

  it("surfaces non-zero CLOSE reasons as errors", async () => {
    const transport = freshTransport();
    let surfaced: Error | undefined;
    const conn = await transport.connect(
      { host: "a.test", port: 80 } as never,
      () => {},
      (e) => {
        surfaced = e;
      },
    );
    const ws = MockWebSocket.instances[0]!;
    const streamId = frameStreamId(ws.sent[0]!);
    ws.receive(0x04, streamId, new Uint8Array([0x02]));
    const reader = conn.readable.getReader();
    await expect(reader.read()).rejects.toThrow(/refused/);
    expect(surfaced?.message).toMatch(/refused/);
    reader.releaseLock();
  });

  it("rejects listen as not expressible in the protocol", async () => {
    const transport = freshTransport();
    await expect(
      transport.listen(
        8080,
        "0.0.0.0",
        () => {},
        () => {},
      ),
    ).rejects.toThrow(/not expressible/);
  });
});
