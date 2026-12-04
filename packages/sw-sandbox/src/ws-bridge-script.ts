/**
 * Preview-side half of the cross-realm WebSocket bridge, injected into HTML
 * responses served for virtual origins. Patches `window.WebSocket` so that
 * connections aimed at loopback ports are bridged over BroadcastChannel to
 * the container realm, where an in-memory socket pair feeds the bytes into
 * the server's upgrade listeners — the webcontainers virtualized-network
 * model. The shim speaks the real ws client protocol (HTTP upgrade +
 * masked frames), so in-container `ws`/`socket.io` servers work unmodified.
 *
 * Non-loopback URLs fall through to the native constructor.
 *
 * The script is a plain string constant because it executes in the preview
 * document, not in this package's module graph — keep it dependency-free
 * ES2019 inside the template literal.
 */
export const WS_BRIDGE_CHANNEL = "__bolo_ws_bridge";

export const WS_BRIDGE_SCRIPT = `<script data-bolo-ws-bridge>
(() => {
  if (typeof BroadcastChannel !== "function") return;
  const CHANNEL = "${WS_BRIDGE_CHANNEL}";
  const channel = new BroadcastChannel(CHANNEL);
  const NativeWebSocket = window.WebSocket;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  const isLoopback = (host) =>
    host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";

  const b64 = (bytes) => {
    let s = "";
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s);
  };

  const randomKey = () => {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return b64(bytes);
  };

  // --- minimal ws frame codec ---------------------------------------------
  const encodeFrame = (opcode, payload) => {
    const mask = new Uint8Array(4);
    crypto.getRandomValues(mask);
    const len = payload.byteLength;
    let header;
    if (len < 126) {
      header = new Uint8Array([0x80 | opcode, 0x80 | len]);
    } else if (len < 65536) {
      header = new Uint8Array([0x80 | opcode, 0x80 | 126, len >> 8, len & 0xff]);
    } else {
      header = new Uint8Array(10);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 127;
      const view = new DataView(header.buffer);
      view.setUint32(2, 0);
      view.setUint32(6, len);
    }
    const frame = new Uint8Array(header.byteLength + 4 + len);
    frame.set(header, 0);
    frame.set(mask, header.byteLength);
    for (let i = 0; i < len; i++) frame[header.byteLength + 4 + i] = payload[i] ^ mask[i % 4];
    return frame;
  };

  // incremental frame parser; calls back with (opcode, payload)
  const makeFrameParser = (onFrame) => {
    let buffer = new Uint8Array(0);
    return (chunk) => {
      const merged = new Uint8Array(buffer.byteLength + chunk.byteLength);
      merged.set(buffer, 0);
      merged.set(chunk, buffer.byteLength);
      buffer = merged;
      for (;;) {
        if (buffer.byteLength < 2) return;
        const b0 = buffer[0];
        const b1 = buffer[1];
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let len = b1 & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buffer.byteLength < 4) return;
          len = (buffer[2] << 8) | buffer[3];
          offset = 4;
        } else if (len === 127) {
          if (buffer.byteLength < 10) return;
          const view = new DataView(buffer.buffer, buffer.byteOffset);
          len = view.getUint32(6);
          offset = 10;
        }
        const maskLen = masked ? 4 : 0;
        if (buffer.byteLength < offset + maskLen + len) return;
        const payload = new Uint8Array(len);
        for (let i = 0; i < len; i++) {
          const raw = buffer[offset + maskLen + i];
          payload[i] = masked ? raw ^ buffer[offset + (i % 4)] : raw;
        }
        buffer = buffer.slice(offset + maskLen + len);
        onFrame(opcode, payload);
      }
    };
  };

  const sockets = new Map();

  class BridgedWebSocket extends EventTarget {
    constructor(url, protocols) {
      super();
      const parsed = new URL(String(url), location.href);
      this.url = parsed.href;
      this.protocol = "";
      this.readyState = 0; // CONNECTING
      this.bufferedAmount = 0;
      this.extensions = "";
      this.binaryType = "blob";
      this.onopen = null;
      this.onmessage = null;
      this.onclose = null;
      this.onerror = null;
      this._id = Math.random().toString(36).slice(2) + Date.now().toString(36);
      this._sendQueue = [];
      this._closed = false;

      const port = parsed.port ? Number(parsed.port) : parsed.protocol === "wss:" ? 443 : 80;
      const key = randomKey();
      const headers = {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-key": key,
        "sec-websocket-version": "13",
        host: parsed.host,
      };
      if (protocols) {
        headers["sec-websocket-protocol"] = Array.isArray(protocols) ? protocols.join(", ") : String(protocols);
      }

      this._parseFrames = makeFrameParser((opcode, payload) => this._onFrame(opcode, payload));
      this._handshakeBuffer = new Uint8Array(0);
      this._handshakeDone = false;

      sockets.set(this._id, this);
      channel.postMessage({
        kind: "open",
        id: this._id,
        port,
        host: parsed.hostname,
        path: parsed.pathname + parsed.search,
        headers,
      });
    }

    _dispatch(type, init) {
      const event = type === "message" ? new MessageEvent("message", init) : new Event(type);
      this["on" + type]?.(event);
      this.dispatchEvent(event);
    }

    _onBytes(bytes) {
      if (!this._handshakeDone) {
        const merged = new Uint8Array(this._handshakeBuffer.byteLength + bytes.byteLength);
        merged.set(this._handshakeBuffer, 0);
        merged.set(bytes, this._handshakeBuffer.byteLength);
        this._handshakeBuffer = merged;
        const text = decoder.decode(merged);
        const end = text.indexOf("\\r\\n\\r\\n");
        if (end === -1) return;
        const head = text.slice(0, end);
        const statusLine = head.split("\\r\\n")[0] || "";
        const status = Number(statusLine.split(" ")[1] ?? 0);
        if (status !== 101) {
          this._fail("unexpected server response: " + status);
          return;
        }
        const protoMatch = head.match(/sec-websocket-protocol\\s*:\\s*([^\\r\\n]+)/i);
        if (protoMatch) this.protocol = protoMatch[1].trim();
        this._handshakeDone = true;
        this.readyState = 1; // OPEN
        for (const queued of this._sendQueue) this._sendData(queued);
        this._sendQueue = [];
        this._dispatch("open");
        const overflow = merged.slice(end + 4);
        if (overflow.byteLength > 0) this._parseFrames(overflow);
        return;
      }
      this._parseFrames(bytes);
    }

    _onFrame(opcode, payload) {
      if (opcode === 0x1) {
        this._dispatch("message", { data: decoder.decode(payload) });
      } else if (opcode === 0x2) {
        const copy = payload.slice().buffer;
        this._dispatch("message", { data: this.binaryType === "blob" ? new Blob([copy]) : copy });
      } else if (opcode === 0x8) {
        if (!this._closed) {
          this._closed = true;
          // echo close per RFC 6455 then tear down
          this._sendNow({ opcode: 0x8, payload });
          channel.postMessage({ kind: "close", id: this._id });
          this.readyState = 3; // CLOSED
          this._dispatch("close");
        }
      } else if (opcode === 0x9) {
        this._sendNow({ opcode: 0xA, payload }); // ping -> pong
      }
    }

    _sendNow({ opcode, payload }) {
      channel.postMessage({ kind: "data", id: this._id, bytes: Array.from(encodeFrame(opcode, payload)) });
    }

    send(data) {
      if (this.readyState === 0) {
        // browsers throw InvalidStateError for send-before-open; queuing is a
        // documented bolo deviation while the bridge handshake completes
        this._sendQueue.push(data);
        return;
      }
      if (this.readyState !== 1) return;
      this._sendData(data);
    }

    _sendData(data) {
      if (typeof data === "string") {
        this._sendNow({ opcode: 0x1, payload: encoder.encode(data) });
      } else if (data instanceof ArrayBuffer) {
        this._sendNow({ opcode: 0x2, payload: new Uint8Array(data) });
      } else if (ArrayBuffer.isView(data)) {
        this._sendNow({ opcode: 0x2, payload: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) });
      } else if (data instanceof Blob) {
        data.arrayBuffer().then((buf) => this._sendNow({ opcode: 0x2, payload: new Uint8Array(buf) }));
      }
    }

    close() {
      if (this.readyState >= 2) return;
      this.readyState = 2; // CLOSING
      this._sendNow({ opcode: 0x8, payload: new Uint8Array(0) });
      channel.postMessage({ kind: "close", id: this._id });
      this.readyState = 3;
      this._closed = true;
      this._dispatch("close");
    }

    _fail(message) {
      this.readyState = 3;
      this._closed = true;
      this._dispatch("error");
      this._dispatch("close");
      if (typeof console !== "undefined") console.warn("[bolo ws-bridge]", message);
    }
  }

  // deliver host bytes to the right socket
  channel.onmessage = (event) => {
    const msg = event.data;
    if (!msg || typeof msg.id !== "string") return;
    const socket = sockets.get(msg.id);
    if (!socket) return;
    if (msg.kind === "data" && Array.isArray(msg.bytes)) {
      socket._onBytes(new Uint8Array(msg.bytes));
    } else if (msg.kind === "close") {
      if (!socket._closed) {
        socket._closed = true;
        socket.readyState = 3;
        socket._dispatch("close");
      }
      sockets.delete(msg.id);
    } else if (msg.kind === "error") {
      socket._fail(msg.message || "bridge error");
      sockets.delete(msg.id);
    }
  };

  window.WebSocket = class extends BridgedWebSocket {
    constructor(url, protocols) {
      const parsed = new URL(String(url), location.href);
      const scheme = parsed.protocol;
      if ((scheme === "ws:" || scheme === "wss:") && isLoopback(parsed.hostname)) {
        super(url, protocols);
        return;
      }
      // non-loopback: native constructor — replace this instance entirely.
      return new NativeWebSocket(url, protocols);
    }
  };
  window.WebSocket.CONNECTING = 0;
  window.WebSocket.OPEN = 1;
  window.WebSocket.CLOSING = 2;
  window.WebSocket.CLOSED = 3;
})();
</script>`;
