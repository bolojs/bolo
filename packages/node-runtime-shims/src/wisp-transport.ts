/**
 * Wisp protocol client transport (v1) — a ByteTransport that multiplexes TCP
 * streams over a single websocket to any wisp-compatible server.
 *
 * Wisp is a standardized WS→TCP relay protocol (MercuryWorkshop/wisp-protocol)
 * with server implementations in JS, Rust, Python, C++ and — critically for
 * zero-infra hosting — Cloudflare Workers (wisp-server-workers). Speaking the
 * standard means bolo consumers can point at any existing wisp deployment
 * instead of hosting our bespoke relay.
 *
 * Wire format (all integers little-endian):
 *   [type u8][streamId u32][payload]
 *   0x01 CONNECT  client→server  [streamType u8 (1=TCP, 2=UDP)][port u16][hostname utf8]
 *   0x02 DATA     both ways      raw bytes
 *   0x03 CONTINUE server→client  [bufferRemaining u32] flow-control credits
 *   0x04 CLOSE    both ways      [reason u8]
 *
 * Implemented from the published spec (protocol.md, v1.2); no upstream code
 * is vendored (the ecosystem licenses trend GPL).
 */

import type { ByteTransport, AcceptedConnection } from "./net-shim.js";

interface NetConnectOptionsShape {
  host?: string;
  port?: number;
}

const WISP_TYPE = {
  CONNECT: 0x01,
  DATA: 0x02,
  CONTINUE: 0x03,
  CLOSE: 0x04,
} as const;

const STREAM_TCP = 0x01;

const CLOSE_REASONS: Record<number, string> = {
  0x01: "unspecified error",
  0x02: "stream refused by the network",
  0x03: "invalid CONNECT payload",
  0x81: "server unreachable",
};

const wsSend = (ws: WebSocket, frame: Uint8Array): void => {
  ws.send(frame as unknown as ArrayBufferView<ArrayBuffer>);
};

const encodeFrame = (type: number, streamId: number, payload: Uint8Array): Uint8Array => {
  const frame = new Uint8Array(5 + payload.length);
  const view = new DataView(frame.buffer);
  frame[0] = type;
  view.setUint32(1, streamId >>> 0, true);
  frame.set(payload, 5);
  return frame;
};

const buildConnectPayload = (port: number, hostname: string): Uint8Array => {
  const hostBytes = new TextEncoder().encode(hostname);
  const payload = new Uint8Array(3 + hostBytes.length);
  const view = new DataView(payload.buffer);
  payload[0] = STREAM_TCP;
  view.setUint16(1, port, true);
  payload.set(hostBytes, 3);
  return payload;
};

export interface WispTransportOptions {
  /** WebSocket URL of the wisp server, e.g. `wss://relay.example.com/wisp`. */
  url: string;
  /**
   * Injectable WebSocket implementation — browsers use the global; tests and
   * non-DOM realms inject their own. Must match the DOM WebSocket surface.
   */
  WebSocketImpl?: typeof WebSocket;
  /** Initial per-stream flow-control buffer the client advertises. */
  bufferSize?: number;
  /** Milliseconds to wait for the websocket to open before failing. */
  openTimeoutMs?: number;
}

interface WispStream {
  readableController: ReadableStreamDefaultController<Uint8Array> | null;
  writable: WritableStream<Uint8Array>;
  closed: boolean;
  onError?: (err: Error) => void;
}

/**
 * Create a ByteTransport speaking the wisp v1 protocol over one shared
 * websocket connection. Streams are lazily multiplexed onto it; the socket
 * is opened on first connect and reused thereafter.
 */
export const createWispTransport = (options: WispTransportOptions): ByteTransport => {
  const WS = options.WebSocketImpl ?? WebSocket;
  const bufferSize = options.bufferSize ?? 65536;
  let wsPromise: Promise<WebSocket> | undefined;
  const streams = new Map<number, WispStream>();
  let nextStreamId = 1;

  const openSocket = (): Promise<WebSocket> => {
    if (wsPromise) return wsPromise;
    wsPromise = new Promise((resolve, reject) => {
      const ws = new WS(options.url);
      ws.binaryType = "arraybuffer";
      const timeout = setTimeout(() => {
        reject(new Error(`wisp: websocket open timed out (${options.url})`));
      }, options.openTimeoutMs ?? 10000);
      ws.onopen = () => {
        clearTimeout(timeout);
        resolve(ws);
      };
      ws.onerror = () => {
        clearTimeout(timeout);
        reject(new Error(`wisp: websocket failed (${options.url})`));
      };
      ws.onclose = () => {
        // All streams die with the socket — surface as connection errors.
        for (const stream of streams.values()) {
          stream.closed = true;
          try {
            stream.readableController?.close();
          } catch {
            /* already errored */
          }
          stream.onError?.(new Error("wisp: relay websocket closed"));
        }
        streams.clear();
        wsPromise = undefined;
      };
      ws.onmessage = (event: MessageEvent) => {
        const bytes = new Uint8Array(event.data as ArrayBuffer);
        if (bytes.length < 5) return;
        const view = new DataView(bytes.buffer);
        const type = bytes[0] ?? 0;
        const streamId = view.getUint32(1, true);
        const payload = bytes.slice(5);
        if (type === WISP_TYPE.CONTINUE) {
          // Flow-control credits — the simple client does not pause sending,
          // so credits are advisory only. Buffered writes are flushed here
          // when backpressure support lands.
          return;
        }
        const stream = streams.get(streamId);
        if (!stream) return;
        if (type === WISP_TYPE.DATA) {
          try {
            stream.readableController?.enqueue(payload);
          } catch {
            /* stream already closed */
          }
        } else if (type === WISP_TYPE.CLOSE) {
          stream.closed = true;
          const reason = payload[0] ?? 0x01;
          try {
            if (reason === 0) {
              stream.readableController?.close();
            } else {
              const message = CLOSE_REASONS[reason] ?? `close reason 0x${reason.toString(16)}`;
              stream.readableController?.error(new Error(`wisp: ${message}`));
              stream.onError?.(new Error(`wisp: ${message}`));
            }
          } catch {
            /* already closed */
          }
          streams.delete(streamId);
        }
      };
    });
    return wsPromise;
  };

  const connect: ByteTransport["connect"] = async (connectOptions, _onControl, onError) => {
    const opts = connectOptions as NetConnectOptionsShape;
    const host = opts.host ?? "127.0.0.1";
    const port = opts.port ?? 0;
    const ws = await openSocket();
    const streamId = nextStreamId++;
    // Skip zero — stream 0 is reserved for the v2 handshake.
    if (streamId === 0) nextStreamId++;

    let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
    const readable = new ReadableStream<Uint8Array>({
      start: (c) => {
        controller = c;
      },
    });
    const stream: WispStream = {
      readableController: null,
      writable: new WritableStream<Uint8Array>({
        write: (chunk) => {
          if (stream.closed) return;
          if (ws.readyState !== ws.OPEN) {
            stream.closed = true;
            return;
          }
          wsSend(ws, encodeFrame(WISP_TYPE.DATA, streamId, chunk));
        },
        close: () => {
          if (!stream.closed && ws.readyState === ws.OPEN) {
            wsSend(ws, encodeFrame(WISP_TYPE.CLOSE, streamId, new Uint8Array([0])));
          }
          stream.closed = true;
        },
        abort: () => {
          stream.closed = true;
          try {
            wsSend(ws, encodeFrame(WISP_TYPE.CLOSE, streamId, new Uint8Array([0x01])));
          } catch {
            /* best-effort */
          }
        },
      }),
      closed: false,
      onError,
    };
    stream.readableController = controller;
    streams.set(streamId, stream);
    wsSend(ws, encodeFrame(WISP_TYPE.CONNECT, streamId, buildConnectPayload(port, host)));
    return {
      readable,
      writable: stream.writable,
      remoteAddress: host,
      remotePort: port,
    };
  };

  return {
    connect,
    // Wisp is client-side only — the protocol cannot relay inbound listening
    // sockets. `listen` falls back to whatever other transport is composed
    // (loopback handles in-process pairing; the bespoke relay covers the
    // inbound case today).
    listen: () =>
      Promise.reject(
        new Error(
          "wisp: inbound listening is not expressible in the wisp protocol — compose with the loopback or bespoke relay transport",
        ),
      ),
  };
};

export type { AcceptedConnection };
