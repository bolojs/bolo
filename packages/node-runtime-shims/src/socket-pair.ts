/**
 * In-memory duplex socket pairs for loopback networking inside the runtime.
 *
 * WebSocket servers (ws, socket.io) take over the underlying net.Socket after
 * the HTTP upgrade handshake and speak their own frame protocol on it. The
 * in-realm HTTP layer synthesizes requests rather than parsing TCP bytes, so
 * without a real byte-stream duplex there is nothing to hand to either side.
 * A pair of these endpoints — writes on one readable on the other — reproduces
 * full-duplex socket semantics closely enough for frame codecs, which only
 * need ordered byte delivery, half-close, and destroy propagation.
 */

import { createEventsShim } from "@bolojs/node-web-shims";

const { EventEmitter } = createEventsShim();

class SocketEnd extends EventEmitter {
  private peer!: SocketEnd;
  readonly remoteAddress = "127.0.0.1";
  readonly remotePort: number;
  readonly localAddress = "127.0.0.1";
  readonly localPort: number;
  encrypted = false;
  readable = true;
  writable = true;
  destroyed = false;
  bytesRead = 0;
  bytesWritten = 0;
  private pendingWrites: Uint8Array[] = [];
  private flushing = false;

  constructor(localPort: number, remotePort: number) {
    super();
    this.localPort = localPort;
    this.remotePort = remotePort;
  }

  static pair(localPort: number): [SocketEnd, SocketEnd] {
    const a = new SocketEnd(localPort, 49152 + Math.floor(Math.random() * 16000));
    const b = new SocketEnd(a.remotePort, localPort);
    a.peer = b;
    b.peer = a;
    return [a, b];
  }

  write(
    chunk: unknown,
    encodingOrCb?: string | ((err?: Error | null) => void),
    cb?: (err?: Error | null) => void,
  ): boolean {
    const callback = typeof encodingOrCb === "function" ? encodingOrCb : cb;
    if (this.destroyed || !this.writable) {
      callback?.(new Error("write after end"));
      return false;
    }
    let bytes: Uint8Array;
    if (typeof chunk === "string") {
      bytes = new TextEncoder().encode(chunk);
    } else if (chunk instanceof Uint8Array) {
      bytes = chunk;
    } else if (ArrayBuffer.isView(chunk)) {
      bytes = new Uint8Array(
        (chunk as ArrayBufferView).buffer.slice(
          (chunk as ArrayBufferView).byteOffset,
          (chunk as ArrayBufferView).byteOffset + (chunk as ArrayBufferView).byteLength,
        ),
      );
    } else if (chunk instanceof ArrayBuffer) {
      bytes = new Uint8Array(chunk);
    } else {
      bytes = new TextEncoder().encode(String(chunk));
    }
    this.bytesWritten += bytes.byteLength;
    // Deliver on a macrotask so write() stays synchronous-nonblocking and a
    // writer's current turn completes before the peer's data listeners run —
    // matching real socket timing closely enough for frame reassembly logic.
    this.peer.deliver(bytes);
    callback?.();
    return true;
  }

  private deliver(bytes: Uint8Array): void {
    if (this.destroyed || !this.readable) return;
    this.pendingWrites.push(bytes);
    if (this.flushing) return;
    this.flushing = true;
    setTimeout(() => {
      this.flushing = false;
      if (this.destroyed) return;
      const pending = this.pendingWrites.splice(0);
      for (const chunk of pending) {
        this.bytesRead += chunk.byteLength;
        // Node socket data events carry Buffer instances; byte identity is
        // what frame parsers depend on, so a plain Uint8Array suffices.
        this.emit("data", chunk);
      }
    }, 0);
  }

  end(chunk?: unknown, encodingOrCb?: string | (() => void), cb?: () => void): this {
    const callback = typeof encodingOrCb === "function" ? encodingOrCb : cb;
    if (chunk !== undefined) this.write(chunk);
    this.writable = false;
    const peer = this.peer;
    setTimeout(() => {
      peer.emit("end");
      peer.readable = false;
      peer.emit("close", false);
    }, 0);
    callback?.();
    return this;
  }

  destroy(error?: Error | null): this {
    if (this.destroyed) return this;
    this.destroyed = true;
    this.readable = false;
    this.writable = false;
    const peer = this.peer;
    setTimeout(() => {
      if (error) this.emit("error", error);
      this.emit("close", Boolean(error));
      if (!peer.destroyed) {
        peer.destroyed = true;
        peer.readable = false;
        peer.writable = false;
        peer.emit("close", Boolean(error));
      }
    }, 0);
    return this;
  }

  // no-op socket knobs ws and friends twiddle
  setTimeout(_ms: number, cb?: () => void): this {
    cb?.();
    return this;
  }
  setNoDelay(_on?: boolean): this {
    return this;
  }
  setKeepAlive(_on?: boolean, _delay?: number): this {
    return this;
  }
  ref(): this {
    return this;
  }
  unref(): this {
    return this;
  }
  cork(): void {}
  uncork(): void {}
  pause(): this {
    return this;
  }
  resume(): this {
    return this;
  }
  // Node sockets are duplex streams — pipe/read exist on the interface but
  // frame users go through data events; pipe is implemented minimally.
  pipe<T extends { write: (c: unknown) => unknown }>(dest: T): T {
    this.on("data", (chunk) => dest.write(chunk));
    return dest;
  }
  read(): null {
    return null;
  }
  setEncoding(_enc: string): this {
    return this;
  }
  address(): { address: string; family: string; port: number } {
    return { address: this.localAddress, family: "IPv4", port: this.localPort };
  }
}

/** Create a connected in-memory socket pair for an in-realm server port. */
export const createSocketPair = (
  serverPort: number,
): [serverEnd: SocketEnd, clientEnd: SocketEnd] => SocketEnd.pair(serverPort);

export type InMemorySocket = SocketEnd;
