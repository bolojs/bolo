/**
 * Cross-realm WebSocket bridge — the container-realm host half.
 *
 * The webcontainers network model: nothing listens on a real OS port, so a
 * page in the preview iframe cannot open a WebSocket to an in-container
 * server either. StackBlitz bridges browser APIs to the container across
 * isolated realms; this is the same shape over BroadcastChannel, which both
 * the preview document and the container worker realm share same-origin.
 *
 * Byte-level design: the injected preview-side WebSocket shim speaks the
 * real ws client protocol (handshake + masked frames) and exchanges raw
 * socket bytes over the channel. Here in the container realm those bytes
 * are fed through a socket pair into the server's 'upgrade' listeners
 * unmodified — the `ws`/`socket.io` server library frames and handshakes
 * exactly as it would in Node, with no library-level patching.
 *
 * Channel protocol (JSON envelopes, binary payloads as number arrays — the
 * frame sizes involved make structured-clone overhead negligible):
 *   client → host: { kind: "open", id, port, host, path, headers }
 *   client → host: { kind: "data", id, bytes: number[] }
 *   client → host: { kind: "close", id }
 *   host → client: { kind: "data", id, bytes: number[] }   (raw socket bytes)
 *   host → client: { kind: "close", id }
 *   host → client: { kind: "error", id, message }
 */

import { createSocketPair, type InMemorySocket } from "./socket-pair.js";

export const WS_BRIDGE_CHANNEL = "__bolo_ws_bridge";

interface BridgeEnvelope {
  kind: "open" | "data" | "close" | "error";
  id: string;
  port?: number;
  host?: string;
  path?: string;
  headers?: Record<string, string>;
  bytes?: number[];
  message?: string;
}

interface UpgradeCapableServer {
  listenerCount(event: string): number;
  emit(event: string, ...args: unknown[]): boolean;
}

/**
 * `lookupServer` returns the in-realm HTTP server listening on a port (the
 * http shim's localHttpServers map — injected so this module has no import
 * cycle with the shim). `makeRequest` builds the IncomingMessage-shaped
 * object upgrade listeners expect.
 */
export interface WsBridgeHostDeps {
  lookupServer: (port: number) => UpgradeCapableServer | undefined;
  makeUpgradeRequest: (input: {
    url: string;
    method: string;
    headers: Record<string, string>;
    socket: InMemorySocket;
  }) => unknown;
}

export const installWsBridgeHost = (deps: WsBridgeHostDeps): (() => void) => {
  if (typeof BroadcastChannel !== "function") return () => {};
  const channel = new BroadcastChannel(WS_BRIDGE_CHANNEL);
  const sessions = new Map<string, { clientEnd: InMemorySocket }>();

  const closeSession = (id: string) => {
    const session = sessions.get(id);
    if (!session) return;
    sessions.delete(id);
    try {
      session.clientEnd.destroy();
    } catch {
      // already destroyed
    }
  };

  channel.onmessage = (event: MessageEvent<BridgeEnvelope>) => {
    const msg = event.data;
    if (!msg || typeof msg !== "object") return;

    if (msg.kind === "open" && typeof msg.id === "string" && typeof msg.port === "number") {
      const server = deps.lookupServer(msg.port);
      if (!server || server.listenerCount("upgrade") === 0) {
        // Silently ignore: every exec worker runs its own bridge host and a
        // broadcast open reaches all of them — only the realm actually
        // hosting the server may answer, anything else would race a valid
        // handshake with spurious errors. A truly dead port simply never
        // completes the handshake, mirroring a TCP-level drop.
        return;
      }
      const [serverEnd, clientEnd] = createSocketPair(msg.port);
      sessions.set(msg.id, { clientEnd });

      // Bytes the server writes (handshake response, frames) are the remote
      // client's incoming byte stream.
      clientEnd.on("data", (chunk: Uint8Array) => {
        channel.postMessage({
          kind: "data",
          id: msg.id,
          bytes: Array.from(chunk),
        } satisfies BridgeEnvelope);
      });
      clientEnd.on("close", () => {
        channel.postMessage({ kind: "close", id: msg.id } satisfies BridgeEnvelope);
        sessions.delete(msg.id);
      });
      clientEnd.on("error", () => {
        channel.postMessage({ kind: "close", id: msg.id } satisfies BridgeEnvelope);
        sessions.delete(msg.id);
      });

      const request = deps.makeUpgradeRequest({
        url: msg.path ?? "/",
        method: "GET",
        headers: msg.headers ?? {},
        socket: serverEnd,
      });
      queueMicrotask(() => {
        server.emit("upgrade", request, serverEnd, new Uint8Array(0));
      });
      return;
    }

    if (msg.kind === "data" && typeof msg.id === "string" && Array.isArray(msg.bytes)) {
      const session = sessions.get(msg.id);
      if (!session) return;
      session.clientEnd.write(new Uint8Array(msg.bytes));
      return;
    }

    if (msg.kind === "close" && typeof msg.id === "string") {
      closeSession(msg.id);
    }
  };

  return () => {
    for (const id of [...sessions.keys()]) closeSession(id);
    channel.close();
  };
};
