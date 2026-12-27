/* Zero-dependency MQTT 3.1.1 over WSS signaling client with AES-256-GCM E2E encryption.
 * Used ONLY to exchange tiny WebRTC handshake metadata (SDP & ICE candidates).
 * Actual file bytes flow directly peer-to-peer between Android and iPhone over WebRTC.
 */
(function (global) {
  "use strict";

  const BROKERS = [
    "wss://broker.emqx.io:8084/mqtt",
    "wss://broker.hivemq.com:8884/mqtt",
  ];

  const enc = new TextEncoder();
  const dec = new TextDecoder();

  function b64UrlEncode(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function b64UrlDecode(str) {
    const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
    const bin = atob(str.replace(/-/g, "+").replace(/_/g, "/") + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function hex(buf) {
    return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  async function deriveRoomCrypto(roomCode, secret) {
    const normCode = String(roomCode || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    const normSecret = String(secret || "");
    const seed = `${normCode}:${normSecret}`;
    if (global.crypto && crypto.subtle) {
      const topicHash = await crypto.subtle.digest("SHA-256", enc.encode(`androp-topic-v1:${seed}`));
      const keyHash = await crypto.subtle.digest("SHA-256", enc.encode(`androp-aes-v1:${seed}`));
      const key = await crypto.subtle.importKey("raw", keyHash, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
      return {
        topic: `androp/v1/${hex(topicHash).slice(0, 28)}`,
        key,
        encrypted: true,
      };
    }
    // Plain-fallback only if crypto.subtle unavailable (non-HTTPS localhost dev edge case)
    return {
      topic: `androp/v1/${normCode.toLowerCase()}-${normSecret.slice(0, 12)}`,
      key: null,
      encrypted: false,
    };
  }

  async function encryptJson(obj, key) {
    const raw = enc.encode(JSON.stringify(obj));
    if (!key) return JSON.stringify({ p: 0, d: b64UrlEncode(raw) });
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, raw);
    return JSON.stringify({ p: 1, i: b64UrlEncode(iv), d: b64UrlEncode(new Uint8Array(ct)) });
  }

  async function decryptJson(text, key) {
    const wrap = JSON.parse(text);
    if (!wrap.p || !key) {
      return JSON.parse(dec.decode(b64UrlDecode(wrap.d)));
    }
    const iv = b64UrlDecode(wrap.i);
    const ct = b64UrlDecode(wrap.d);
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
    return JSON.parse(dec.decode(new Uint8Array(pt)));
  }

  // ---- Minimal MQTT 3.1.1 Wire Encoding ----
  function encodeVarLen(n) {
    const out = [];
    do {
      let b = n % 128;
      n = Math.floor(n / 128);
      if (n > 0) b |= 0x80;
      out.push(b);
    } while (n > 0);
    return out;
  }

  function encodeStr(str) {
    const b = enc.encode(str);
    return [(b.length >> 8) & 0xff, b.length & 0xff, ...b];
  }

  function concatBytes(arr) {
    return new Uint8Array(arr);
  }

  function pktConnect(clientId) {
    const vh = [...encodeStr("MQTT"), 4, 2, 0, 45]; // v3.1.1, clean session, 45s keepalive
    const pl = encodeStr(clientId);
    return concatBytes([0x10, ...encodeVarLen(vh.length + pl.length), ...vh, ...pl]);
  }

  function pktSubscribe(pid, topic) {
    const vh = [(pid >> 8) & 0xff, pid & 0xff];
    const pl = [...encodeStr(topic), 0]; // QoS 0
    return concatBytes([0x82, ...encodeVarLen(vh.length + pl.length), ...vh, ...pl]);
  }

  function pktPublish(topic, payloadStr) {
    const t = encodeStr(topic);
    const p = enc.encode(payloadStr);
    const remLen = t.length + p.length;
    const header = concatBytes([0x30, ...encodeVarLen(remLen), ...t]);
    const out = new Uint8Array(header.length + p.length);
    out.set(header, 0);
    out.set(p, header.length);
    return out;
  }

  function pktPing() {
    return new Uint8Array([0xc0, 0x00]);
  }

  function pktDisconnect() {
    return new Uint8Array([0xe0, 0x00]);
  }

  class MqttSignaling {
    constructor({ roomCode, secret, peerId, onMessage, onStatus }) {
      this.roomCode = roomCode;
      this.secret = secret;
      this.peerId = peerId;
      this.onMessage = onMessage;
      this.onStatus = onStatus || (() => {});
      this.cryptoInfo = null;
      this.ws = null;
      this.closed = false;
      this.brokerIdx = 0;
      this.pingTimer = null;
      this.reconnectTimer = null;
      this.buf = new Uint8Array(0);
      this.pktId = 1;
      this.ready = false;
    }

    async start() {
      this.closed = false;
      this.cryptoInfo = await deriveRoomCrypto(this.roomCode, this.secret);
      this._connect();
    }

    _connect() {
      if (this.closed) return;
      const url = BROKERS[this.brokerIdx % BROKERS.length];
      this.ready = false;
      this.buf = new Uint8Array(0);
      this.onStatus("connecting", url);

      let ws;
      try {
        ws = new WebSocket(url, "mqtt");
      } catch {
        this._scheduleReconnect(true);
        return;
      }
      ws.binaryType = "arraybuffer";
      this.ws = ws;

      const connTimeout = setTimeout(() => {
        if (!this.ready && ws.readyState !== WebSocket.CLOSED) {
          try { ws.close(); } catch {}
        }
      }, 6500);

      ws.onopen = () => {
        const cid = `ad_${this.peerId}_${Math.random().toString(36).slice(2, 6)}`;
        ws.send(pktConnect(cid));
      };

      ws.onmessage = (ev) => {
        const chunk = new Uint8Array(ev.data);
        const merged = new Uint8Array(this.buf.length + chunk.length);
        merged.set(this.buf, 0);
        merged.set(chunk, this.buf.length);
        this.buf = merged;
        this._parsePackets(connTimeout);
      };

      ws.onerror = () => {
        // Handled by onclose
      };

      ws.onclose = () => {
        clearTimeout(connTimeout);
        this._stopPing();
        this.ready = false;
        if (!this.closed) {
          this._scheduleReconnect(true);
        }
      };
    }

    _parsePackets(connTimeout) {
      while (this.buf.length >= 2) {
        const type = this.buf[0] >> 4;
        let mult = 1;
        let remLen = 0;
        let idx = 1;
        let digit;
        let complete = false;
        do {
          if (idx >= this.buf.length) return;
          digit = this.buf[idx++];
          remLen += (digit & 127) * mult;
          mult *= 128;
          if ((digit & 128) === 0) {
            complete = true;
            break;
          }
        } while (mult <= 128 * 128 * 128);
        if (!complete) return;

        const pktEnd = idx + remLen;
        if (this.buf.length < pktEnd) return;

        const body = this.buf.subarray(idx, pktEnd);
        this.buf = this.buf.subarray(pktEnd);

        if (type === 2) {
          // CONNACK
          clearTimeout(connTimeout);
          if (body.length >= 2 && body[1] === 0) {
            this.ws.send(pktSubscribe(this.pktId++, this.cryptoInfo.topic));
          } else {
            this.ws.close();
          }
        } else if (type === 9) {
          // SUBACK
          this.ready = true;
          this._startPing();
          this.onStatus("connected", BROKERS[this.brokerIdx % BROKERS.length]);
        } else if (type === 3) {
          // PUBLISH (QoS 0)
          if (body.length < 2) continue;
          const tLen = (body[0] << 8) | body[1];
          const payloadBytes = body.subarray(2 + tLen);
          const payloadText = dec.decode(payloadBytes);
          this._handleIncoming(payloadText);
        }
      }
    }

    async _handleIncoming(text) {
      try {
        const msg = await decryptJson(text, this.cryptoInfo.key);
        if (!msg || msg.from === this.peerId) return;
        if (msg.to && msg.to !== this.peerId) return;
        this.onMessage(msg);
      } catch {
        // Ignore unrelated or wrong-key payloads cleanly
      }
    }

    async send(obj) {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.ready) return false;
      try {
        const payload = { ...obj, from: this.peerId };
        const encText = await encryptJson(payload, this.cryptoInfo.key);
        this.ws.send(pktPublish(this.cryptoInfo.topic, encText));
        return true;
      } catch {
        return false;
      }
    }

    _startPing() {
      this._stopPing();
      this.pingTimer = setInterval(() => {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          try { this.ws.send(pktPing()); } catch {}
        }
      }, 25000);
    }

    _stopPing() {
      if (this.pingTimer) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
    }

    _scheduleReconnect(nextBroker) {
      if (this.closed) return;
      clearTimeout(this.reconnectTimer);
      if (nextBroker) this.brokerIdx++;
      this.onStatus("reconnecting", "");
      this.reconnectTimer = setTimeout(() => this._connect(), 1400);
    }

    close() {
      this.closed = true;
      this.ready = false;
      this._stopPing();
      clearTimeout(this.reconnectTimer);
      if (this.ws) {
        try {
          if (this.ws.readyState === WebSocket.OPEN) this.ws.send(pktDisconnect());
          this.ws.close();
        } catch {}
        this.ws = null;
      }
    }
  }

  global.AnDropSignaling = {
    MqttSignaling,
    b64UrlEncode,
    b64UrlDecode,
  };
})(window);
