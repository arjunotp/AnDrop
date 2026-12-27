(() => {
  "use strict";

  // ---------- Config ----------
  const CHUNK_SIZE = 32 * 1024;           // 32 KB — safe for iOS Safari & Android Chrome SCTP
  const BUFFER_HIGH = 512 * 1024;         // Pause sending above 512 KB buffered
  const BUFFER_LOW = 192 * 1024;          // Resume sending below 192 KB buffered
  const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 unambiguous chars
  const ICE_SERVERS = [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    { urls: "stun:stun.cloudflare.com:3478" },
  ];

  // ---------- Icons ----------
  const ICONS = {
    ios: `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2" width="12" height="20" rx="3"/><line x1="10" y1="5" x2="14" y2="5"/><circle cx="12" cy="18.2" r="0.8" fill="currentColor"/></svg>`,
    android: `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="5.5" y="2" width="13" height="20" rx="2.5"/><circle cx="12" cy="5.2" r="0.6" fill="currentColor"/><line x1="10" y1="18.5" x2="14" y2="18.5"/></svg>`,
    desktop: `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="4" width="19" height="12.5" rx="2"/><line x1="8" y1="20" x2="16" y2="20"/><line x1="12" y1="16.5" x2="12" y2="20"/></svg>`,
    file: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`,
    download: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
  };

  function detectSelf() {
    const ua = navigator.userAgent || "";
    const low = ua.toLowerCase();
    let name = "Device";
    let type = "desktop";
    if (low.includes("iphone")) { name = "iPhone"; type = "ios"; }
    else if (low.includes("ipad")) { name = "iPad"; type = "ios"; }
    else if (low.includes("android")) {
      type = "android";
      const m = ua.match(/Android\s+[\d.]+;\s*([^;\)]+?)(?:\s+Build\/|\))/i);
      const model = m ? m[1].trim() : "";
      name = model && model.length <= 24 && !/^(K|U)$/i.test(model) ? model : "Android Phone";
    } else if (low.includes("macintosh")) { name = "Mac"; type = "desktop"; }
    else if (low.includes("windows")) { name = "Windows PC"; type = "desktop"; }
    const saved = localStorage.getItem("androp_name");
    return { name: saved || name, type };
  }

  function randomId(len = 10) {
    const bytes = new Uint8Array(len);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("").slice(0, len);
  }

  function generateRoomCode() {
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    const chars = Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]);
    return `${chars.slice(0, 4).join("")}-${chars.slice(4, 8).join("")}`;
  }

  function normalizeCode(raw) {
    const clean = String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (clean.length === 8) return `${clean.slice(0, 4)}-${clean.slice(4, 8)}`;
    return clean;
  }

  // ---------- State ----------
  const selfInfo = detectSelf();
  const state = {
    peerId: randomId(12),
    me: selfInfo,
    roomCode: "",
    role: "host",              // "host" (waits for hello, sends offer) | "joiner" (sends hello, sends answer)
    signaling: null,
    pc: null,
    dc: null,
    remotePeer: { name: "Connected Phone", type: "other" },
    remoteSigId: null,
    pendingCandidates: [],
    helloTimer: null,
    connecting: false,
    autoAccept: localStorage.getItem("androp_auto_accept") === "1",

    transfers: new Map(),      // transferId -> { transferId, direction, files, totalSize, thumbnail, status, bytes, speedBps, startedAt, error }
    outgoingFiles: new Map(),  // transferId -> File[]
    activeSend: null,          // { transferId, cancelled }
    receiving: null,           // { transferId, fileIndex, name, size, mime, chunks: ArrayBuffer[], received }
    history: [],               // completed files & text items
    dragDepth: 0,
    offlinePc: null,
  };

  // ---------- DOM ----------
  const $ = (id) => document.getElementById(id);
  const els = {
    connPill: $("connPill"),
    connLabel: $("connLabel"),
    disconnectBtn: $("disconnectBtn"),
    renameBtn: $("renameBtn"),
    meIcon: $("meIcon"),
    meName: $("meName"),
    pairView: $("pairView"),
    connectedView: $("connectedView"),
    qrBox: $("qrBox"),
    roomCodeText: $("roomCodeText"),
    copyCodeBtn: $("copyCodeBtn"),
    shareLinkBtn: $("shareLinkBtn"),
    copyLinkBtn: $("copyLinkBtn"),
    newRoomBtn: $("newRoomBtn"),
    signalStatus: $("signalStatus"),
    joinForm: $("joinForm"),
    joinInput: $("joinInput"),
    openOfflineBtn: $("openOfflineBtn"),
    peerAvatar: $("peerAvatar"),
    peerName: $("peerName"),
    peerSub: $("peerSub"),
    p2pBadge: $("p2pBadge"),
    sendMediaBtn: $("sendMediaBtn"),
    sendFilesBtn: $("sendFilesBtn"),
    sendTextBtn: $("sendTextBtn"),
    fileInputMedia: $("fileInputMedia"),
    fileInputAny: $("fileInputAny"),
    liveTransfers: $("liveTransfers"),
    autoAcceptToggle: $("autoAcceptToggle"),
    historyList: $("historyList"),
    dropOverlay: $("dropOverlay"),
    textModal: $("textModal"),
    textForm: $("textForm"),
    textInput: $("textInput"),
    renameModal: $("renameModal"),
    renameForm: $("renameForm"),
    renameInput: $("renameInput"),
    offlineModal: $("offlineModal"),
    offlineCreateOfferBtn: $("offlineCreateOfferBtn"),
    offlineOfferOut: $("offlineOfferOut"),
    offlineCopyOfferBtn: $("offlineCopyOfferBtn"),
    offlineOfferIn: $("offlineOfferIn"),
    offlineAcceptOfferBtn: $("offlineAcceptOfferBtn"),
    offlineAnswerOut: $("offlineAnswerOut"),
    offlineCopyAnswerBtn: $("offlineCopyAnswerBtn"),
    offlineAnswerIn: $("offlineAnswerIn"),
    offlineFinishBtn: $("offlineFinishBtn"),
    offlineStatus: $("offlineStatus"),
    toastHost: $("toastHost"),
  };

  // ---------- Utilities ----------
  function escapeHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function formatBytes(n) {
    const v = Number(n) || 0;
    if (v === 0) return "0 B";
    const u = ["B", "KB", "MB", "GB"];
    const i = Math.min(u.length - 1, Math.floor(Math.log(v) / Math.log(1024)));
    const x = v / Math.pow(1024, i);
    return `${x >= 10 || i === 0 ? x.toFixed(0) : x.toFixed(1)} ${u[i]}`;
  }

  function formatEta(rem, bps) {
    if (!bps || bps < 1024 || rem <= 0) return "";
    const s = Math.ceil(rem / bps);
    return s < 60 ? `${s}s left` : `${Math.floor(s / 60)}m ${s % 60}s left`;
  }

  function extractUrl(t) {
    const s = String(t || "").trim();
    return /^https?:\/\/\S+$/i.test(s) ? s : null;
  }

  function toast(msg, kind = "") {
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    el.textContent = msg;
    els.toastHost.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.2s";
      setTimeout(() => el.remove(), 220);
    }, 2800);
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        toast("Copied!", "success");
        return;
      }
    } catch {}
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); toast("Copied!", "success"); }
    catch { toast("Hold to copy manually", "error"); }
    ta.remove();
  }

  function setConnStatus(mode, label) {
    els.connPill.classList.remove("online", "offline");
    if (mode) els.connPill.classList.add(mode);
    els.connLabel.textContent = label;
  }

  function renderMe() {
    els.meName.textContent = state.me.name;
    els.meIcon.innerHTML = (ICONS[state.me.type] || ICONS.android).replace('width="26" height="26"', 'width="16" height="16"');
  }

  function getRoomUrl() {
    const u = new URL(window.location.href);
    u.search = "";
    u.hash = "";
    u.searchParams.set("r", state.roomCode);
    return u.toString();
  }

  function renderQrAndCode() {
    els.roomCodeText.textContent = state.roomCode;
    const url = getRoomUrl();
    try {
      els.qrBox.innerHTML = window.AnDropQR.renderSvg(url, { border: 3, dark: "#0f172a", light: "#ffffff" });
    } catch {
      els.qrBox.textContent = state.roomCode;
    }
  }

  function showPairView() {
    els.connectedView.classList.add("hidden");
    els.pairView.classList.remove("hidden");
    els.disconnectBtn.classList.add("hidden");
  }

  function showConnectedView() {
    els.pairView.classList.add("hidden");
    els.connectedView.classList.remove("hidden");
    els.disconnectBtn.classList.remove("hidden");
    renderRemotePeer();
    renderLiveTransfers();
    renderHistory();
  }

  function renderRemotePeer() {
    const p = state.remotePeer;
    els.peerName.textContent = p.name || "Connected Phone";
    els.peerAvatar.className = `peer-avatar ${p.type || "other"}`;
    els.peerAvatar.innerHTML = ICONS[p.type] || ICONS.android;
    setConnStatus("online", "Direct P2P");
  }

  // ---------- Thumbnail ----------
  function makeThumb(file) {
    return new Promise((resolve) => {
      if (!file || !file.type || !file.type.startsWith("image/")) return resolve(null);
      const url = URL.createObjectURL(file);
      const img = new Image();
      const t = setTimeout(() => { URL.revokeObjectURL(url); resolve(null); }, 2500);
      img.onload = () => {
        clearTimeout(t);
        try {
          const scale = Math.min(1, 160 / Math.max(img.width, img.height));
          const c = document.createElement("canvas");
          c.width = Math.max(1, Math.round(img.width * scale));
          c.height = Math.max(1, Math.round(img.height * scale));
          c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
          const dataUrl = c.toDataURL("image/jpeg", 0.62);
          URL.revokeObjectURL(url);
          resolve(dataUrl.length <= 45000 ? dataUrl : null);
        } catch {
          URL.revokeObjectURL(url);
          resolve(null);
        }
      };
      img.onerror = () => { clearTimeout(t); URL.revokeObjectURL(url); resolve(null); };
      img.src = url;
    });
  }

  // ---------- WebRTC Setup ----------
  function cleanupPeer() {
    clearInterval(state.helloTimer);
    state.helloTimer = null;
    if (state.activeSend) state.activeSend.cancelled = true;
    state.activeSend = null;
    state.receiving = null;
    state.pendingCandidates = [];
    if (state.dc) {
      try { state.dc.onopen = state.dc.onmessage = state.dc.onclose = null; state.dc.close(); } catch {}
      state.dc = null;
    }
    if (state.pc) {
      try { state.pc.onicecandidate = state.pc.ondatachannel = state.pc.onconnectionstatechange = null; state.pc.close(); } catch {}
      state.pc = null;
    }
    state.connecting = false;
  }

  function createRTCPeerConnection(onCandidate) {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    pc.onicecandidate = (ev) => {
      if (ev.candidate && onCandidate) onCandidate(ev.candidate.toJSON());
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
        if (state.dc && state.dc.readyState === "open") return;
        setConnStatus("offline", "Reconnecting…");
      } else if (pc.connectionState === "closed") {
        if (!state.dc || state.dc.readyState !== "open") {
          setConnStatus("", "Waiting");
          showPairView();
        }
      }
    };
    return pc;
  }

  function attachDataChannel(dc) {
    state.dc = dc;
    dc.binaryType = "arraybuffer";
    try { dc.bufferedAmountLowThreshold = BUFFER_LOW; } catch {}

    dc.onopen = () => {
      clearInterval(state.helloTimer);
      state.helloTimer = null;
      // Close signaling WS once direct P2P channel is open — pure phone-to-phone!
      if (state.signaling) {
        state.signaling.close();
        state.signaling = null;
      }
      sendCtrl({ type: "peer_info", name: state.me.name, deviceType: state.me.type });
      showConnectedView();
      toast("Connected directly phone-to-phone!", "success");
    };

    dc.onclose = () => {
      toast("Peer disconnected");
      startRoom(generateRoomCode(), "host");
    };

    dc.onerror = () => {
      // Handled by onclose
    };

    dc.onmessage = (ev) => {
      if (typeof ev.data === "string") {
        handleCtrlMessage(JSON.parse(ev.data));
      } else {
        handleBinaryChunk(ev.data);
      }
    };
  }

  function sendCtrl(obj) {
    if (state.dc && state.dc.readyState === "open") {
      state.dc.send(JSON.stringify(obj));
      return true;
    }
    return false;
  }

  async function flushPendingCandidates() {
    if (!state.pc || !state.pc.remoteDescription) return;
    while (state.pendingCandidates.length) {
      const c = state.pendingCandidates.shift();
      try { await state.pc.addIceCandidate(new RTCIceCandidate(c)); } catch {}
    }
  }

  // ---------- Signaling Room Flow ----------
  async function startRoom(roomCode, role) {
    cleanupPeer();
    if (state.signaling) {
      state.signaling.close();
      state.signaling = null;
    }
    state.roomCode = normalizeCode(roomCode);
    state.role = role;
    state.remoteSigId = null;
    renderQrAndCode();
    showPairView();
    setConnStatus("", role === "joiner" ? "Joining…" : "Waiting");
    els.signalStatus.textContent = "Connecting to encrypted pairing relay…";

    const sig = new window.AnDropSignaling.MqttSignaling({
      roomCode: state.roomCode,
      secret: "",
      peerId: state.peerId,
      onStatus: (status) => {
        if (status === "connected") {
          els.signalStatus.textContent = role === "joiner"
            ? "Room found — establishing direct phone-to-phone link…"
            : "Ready — scan the QR code with the other phone.";
          setConnStatus("", role === "joiner" ? "Connecting…" : "Waiting for phone");
          if (role === "joiner") {
            sig.send({ type: "hello", name: state.me.name, deviceType: state.me.type });
            clearInterval(state.helloTimer);
            state.helloTimer = setInterval(() => {
              if (!state.dc || state.dc.readyState !== "open") {
                sig.send({ type: "hello", name: state.me.name, deviceType: state.me.type });
              }
            }, 2200);
          }
        } else if (status === "reconnecting") {
          els.signalStatus.textContent = "Reconnecting to backup relay…";
        }
      },
      onMessage: handleSignalMessage,
    });
    state.signaling = sig;
    await sig.start();
  }

  async function handleSignalMessage(msg) {
    if (state.dc && state.dc.readyState === "open") return;

    if (msg.type === "hello" && state.role === "host") {
      if (state.connecting) return;
      state.connecting = true;
      state.remoteSigId = msg.from;
      if (msg.name) state.remotePeer = { name: msg.name, type: msg.deviceType || "other" };
      els.signalStatus.textContent = `Pairing with ${state.remotePeer.name}…`;
      setConnStatus("", "Connecting…");

      const pc = createRTCPeerConnection((cand) => {
        state.signaling?.send({ type: "candidate", to: msg.from, candidate: cand });
      });
      state.pc = pc;
      const dc = pc.createDataChannel("androp", { ordered: true });
      attachDataChannel(dc);

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      state.signaling?.send({
        type: "offer",
        to: msg.from,
        sdp: pc.localDescription.toJSON(),
        name: state.me.name,
        deviceType: state.me.type,
      });
    } else if (msg.type === "offer" && state.role === "joiner") {
      if (state.pc && state.pc.signalingState !== "stable") return;
      state.remoteSigId = msg.from;
      if (msg.name) state.remotePeer = { name: msg.name, type: msg.deviceType || "other" };
      els.signalStatus.textContent = `Connecting directly to ${state.remotePeer.name}…`;
      setConnStatus("", "Connecting…");

      const pc = createRTCPeerConnection((cand) => {
        state.signaling?.send({ type: "candidate", to: msg.from, candidate: cand });
      });
      state.pc = pc;
      pc.ondatachannel = (ev) => attachDataChannel(ev.channel);

      await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
      await flushPendingCandidates();
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      state.signaling?.send({
        type: "answer",
        to: msg.from,
        sdp: pc.localDescription.toJSON(),
        name: state.me.name,
        deviceType: state.me.type,
      });
    } else if (msg.type === "answer" && state.pc && state.role === "host") {
      if (state.pc.signalingState === "have-local-offer") {
        if (msg.name) state.remotePeer = { name: msg.name, type: msg.deviceType || "other" };
        await state.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        await flushPendingCandidates();
      }
    } else if (msg.type === "candidate" && msg.candidate) {
      if (state.pc && state.pc.remoteDescription) {
        try { await state.pc.addIceCandidate(new RTCIceCandidate(msg.candidate)); } catch {}
      } else {
        state.pendingCandidates.push(msg.candidate);
      }
    }
  }

  // ---------- Offline Manual WebRTC Pairing (Zero Internet!) ----------
  function encodeSdp(desc) {
    return window.AnDropSignaling.b64UrlEncode(new TextEncoder().encode(JSON.stringify({ t: desc.type, s: desc.sdp })));
  }

  function decodeSdp(code) {
    const obj = JSON.parse(new TextDecoder().decode(window.AnDropSignaling.b64UrlDecode(code.trim())));
    return new RTCSessionDescription({ type: obj.t, sdp: obj.s });
  }

  function waitIceComplete(pc, timeoutMs = 4000) {
    return new Promise((resolve) => {
      if (pc.iceGatheringState === "complete") return resolve();
      const done = () => {
        clearTimeout(t);
        pc.removeEventListener("icegatheringstatechange", check);
        resolve();
      };
      const check = () => { if (pc.iceGatheringState === "complete") done(); };
      const t = setTimeout(done, timeoutMs);
      pc.addEventListener("icegatheringstatechange", check);
    });
  }

  // ---------- File & Text Transfer Engine ----------
  async function offerFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    if (!state.dc || state.dc.readyState !== "open") {
      toast("Connect to the other phone first.", "error");
      return;
    }

    const transferId = randomId(12);
    const firstImg = files.find((f) => f.type && f.type.startsWith("image/"));
    const thumbnail = firstImg ? await makeThumb(firstImg) : null;
    const metas = files.map((f, i) => ({
      index: i,
      name: f.name || `file_${i + 1}`,
      size: f.size || 0,
      mime: f.type || "application/octet-stream",
    }));
    const totalSize = metas.reduce((s, m) => s + m.size, 0);

    state.outgoingFiles.set(transferId, files);
    state.transfers.set(transferId, {
      transferId,
      direction: "out",
      files: metas,
      totalSize,
      thumbnail,
      status: "pending",
      bytes: 0,
      speedBps: 0,
    });
    renderLiveTransfers();

    sendCtrl({ type: "offer", transferId, files: metas, totalSize, thumbnail });
    toast("Offer sent — waiting for accept");
  }

  function handleCtrlMessage(msg) {
    switch (msg.type) {
      case "peer_info":
        state.remotePeer = { name: msg.name || "Phone", type: msg.deviceType || "other" };
        renderRemotePeer();
        break;

      case "offer": {
        const tr = {
          transferId: msg.transferId,
          direction: "in",
          files: msg.files || [],
          totalSize: msg.totalSize || 0,
          thumbnail: msg.thumbnail || null,
          status: "pending",
          bytes: 0,
          speedBps: 0,
        };
        state.transfers.set(tr.transferId, tr);
        renderLiveTransfers();
        if (state.autoAccept) {
          acceptTransfer(tr.transferId);
        } else {
          toast(`${state.remotePeer.name} wants to send ${tr.files.length === 1 ? tr.files[0].name : `${tr.files.length} files`}`);
        }
        break;
      }

      case "accept":
        startSendingFiles(msg.transferId);
        break;

      case "decline": {
        const tr = state.transfers.get(msg.transferId);
        if (tr) {
          tr.status = "declined";
          state.outgoingFiles.delete(msg.transferId);
          addTransferHistory(tr);
          renderLiveTransfers();
          renderHistory();
          toast("Transfer declined");
        }
        break;
      }

      case "cancel": {
        const tr = state.transfers.get(msg.transferId);
        if (tr) {
          tr.status = "cancelled";
          if (state.activeSend?.transferId === msg.transferId) state.activeSend.cancelled = true;
          if (state.receiving?.transferId === msg.transferId) state.receiving = null;
          state.outgoingFiles.delete(msg.transferId);
          addTransferHistory(tr);
          renderLiveTransfers();
          renderHistory();
          toast("Transfer cancelled");
        }
        break;
      }

      case "file_start": {
        const tr = state.transfers.get(msg.transferId);
        if (tr) {
          tr.status = "transferring";
          if (!tr.startedAt) tr.startedAt = performance.now();
        }
        state.receiving = {
          transferId: msg.transferId,
          fileIndex: msg.fileIndex,
          name: msg.name,
          size: msg.size,
          mime: msg.mime || "application/octet-stream",
          chunks: [],
          received: 0,
        };
        renderLiveTransfers();
        break;
      }

      case "file_done": {
        const rec = state.receiving;
        if (!rec || rec.transferId !== msg.transferId) break;
        const blob = new Blob(rec.chunks, { type: rec.mime });
        const url = URL.createObjectURL(blob);
        const fileObj = new File([blob], rec.name, { type: rec.mime });
        state.history.unshift({
          kind: "file",
          direction: "in",
          name: rec.name,
          size: blob.size,
          mime: rec.mime,
          url,
          file: fileObj,
          ts: Date.now(),
        });
        state.receiving = null;

        const tr = state.transfers.get(msg.transferId);
        if (tr && msg.fileIndex >= tr.files.length - 1) {
          tr.status = "completed";
          tr.speedBps = 0;
          state.transfers.delete(tr.transferId);
          toast(`Received ${tr.files.length === 1 ? rec.name : `${tr.files.length} files`}!`, "success");
        }
        renderLiveTransfers();
        renderHistory();
        break;
      }

      case "text":
        state.history.unshift({
          kind: "text",
          direction: "in",
          id: msg.msgId || randomId(8),
          text: msg.text,
          ts: msg.ts || Date.now(),
        });
        renderHistory();
        toast(`Received text from ${state.remotePeer.name}`, "success");
        break;
    }
  }

  function handleBinaryChunk(arrayBuf) {
    const rec = state.receiving;
    if (!rec) return;
    rec.chunks.push(arrayBuf);
    rec.received += arrayBuf.byteLength;

    const tr = state.transfers.get(rec.transferId);
    if (tr) {
      tr.bytes += arrayBuf.byteLength;
      const now = performance.now();
      if (!tr._lastUi || now - tr._lastUi > 110) {
        const elapsed = Math.max(0.001, (now - tr.startedAt) / 1000);
        tr.speedBps = tr.bytes / elapsed;
        tr._lastUi = now;
        renderLiveTransfers();
      }
    }
  }

  function waitForDrain(dc) {
    return new Promise((resolve) => {
      if (dc.bufferedAmount <= BUFFER_LOW || dc.readyState !== "open") return resolve();
      const done = () => {
        clearTimeout(timer);
        dc.removeEventListener("bufferedamountlow", done);
        resolve();
      };
      const timer = setTimeout(done, 120);
      dc.addEventListener("bufferedamountlow", done);
    });
  }

  async function startSendingFiles(transferId) {
    const files = state.outgoingFiles.get(transferId);
    const tr = state.transfers.get(transferId);
    if (!files || !tr || !state.dc || state.dc.readyState !== "open") return;

    const sendCtx = { transferId, cancelled: false };
    state.activeSend = sendCtx;
    tr.status = "transferring";
    tr.startedAt = performance.now();
    tr.bytes = 0;
    renderLiveTransfers();

    try {
      for (let i = 0; i < files.length; i++) {
        if (sendCtx.cancelled) break;
        const f = files[i];
        sendCtrl({
          type: "file_start",
          transferId,
          fileIndex: i,
          name: f.name || `file_${i + 1}`,
          size: f.size || 0,
          mime: f.type || "application/octet-stream",
        });

        let offset = 0;
        while (offset < f.size) {
          if (sendCtx.cancelled || state.dc.readyState !== "open") {
            sendCtx.cancelled = true;
            break;
          }
          if (state.dc.bufferedAmount > BUFFER_HIGH) {
            await waitForDrain(state.dc);
          }
          const slice = f.slice(offset, offset + CHUNK_SIZE);
          const buf = await slice.arrayBuffer();
          state.dc.send(buf);
          offset += buf.byteLength;
          tr.bytes += buf.byteLength;

          const now = performance.now();
          if (!tr._lastUi || now - tr._lastUi > 110) {
            const elapsed = Math.max(0.001, (now - tr.startedAt) / 1000);
            tr.speedBps = tr.bytes / elapsed;
            tr._lastUi = now;
            renderLiveTransfers();
          }
        }

        if (sendCtx.cancelled) break;
        sendCtrl({ type: "file_done", transferId, fileIndex: i });
      }

      if (!sendCtx.cancelled) {
        tr.status = "completed";
        tr.speedBps = 0;
        addTransferHistory(tr);
        state.transfers.delete(transferId);
        toast("Sent successfully!", "success");
      }
    } catch {
      tr.status = "error";
      addTransferHistory(tr);
      state.transfers.delete(transferId);
      toast("Transfer interrupted", "error");
    } finally {
      state.outgoingFiles.delete(transferId);
      if (state.activeSend === sendCtx) state.activeSend = null;
      renderLiveTransfers();
      renderHistory();
    }
  }

  function acceptTransfer(transferId) {
    const tr = state.transfers.get(transferId);
    if (!tr) return;
    tr.status = "transferring";
    tr.startedAt = performance.now();
    sendCtrl({ type: "accept", transferId });
    renderLiveTransfers();
  }

  function addTransferHistory(tr) {
    state.history.unshift({
      kind: "summary",
      direction: tr.direction,
      name: tr.files.length === 1 ? tr.files[0].name : `${tr.files.length} files`,
      size: tr.totalSize,
      status: tr.status,
      ts: Date.now(),
    });
  }

  // ---------- Rendering ----------
  function renderLiveTransfers() {
    const list = Array.from(state.transfers.values());
    els.liveTransfers.innerHTML = list.map((tr) => {
      const incoming = tr.direction === "in";
      const pct = tr.totalSize > 0 ? Math.min(100, Math.round((tr.bytes / tr.totalSize) * 100)) : (tr.status === "transferring" ? 50 : 0);
      const headline = tr.files.length === 1 ? tr.files[0].name : `${tr.files.length} files (${tr.files[0].name} + ${tr.files.length - 1})`;
      const thumb = tr.thumbnail
        ? `<img class="transfer-thumb" src="${escapeHtml(tr.thumbnail)}" alt="Preview" />`
        : `<div class="transfer-icon-box">${incoming ? ICONS.download : ICONS.file}</div>`;
      const sub = tr.status === "pending"
        ? (incoming ? `From ${state.remotePeer.name} • ${formatBytes(tr.totalSize)}` : `Waiting for ${state.remotePeer.name}… • ${formatBytes(tr.totalSize)}`)
        : (incoming ? `Receiving directly…` : `Sending directly…`);
      const speed = tr.speedBps > 0 ? `${formatBytes(tr.speedBps)}/s` : "";
      const eta = formatEta(tr.totalSize - tr.bytes, tr.speedBps);

      const actions = incoming && tr.status === "pending"
        ? `<button type="button" class="btn-primary grow" data-accept="${escapeHtml(tr.transferId)}">Accept &amp; Receive</button>
           <button type="button" class="btn-danger" data-decline="${escapeHtml(tr.transferId)}">Decline</button>`
        : `<button type="button" class="btn-danger btn-sm" data-cancel="${escapeHtml(tr.transferId)}">Cancel</button>`;

      const prog = tr.status === "transferring"
        ? `<div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
           <div class="progress-meta"><span>${formatBytes(tr.bytes)} / ${formatBytes(tr.totalSize)} (${pct}%)</span><span>${[speed, eta].filter(Boolean).join(" • ")}</span></div>`
        : "";

      return `
        <div class="transfer-card${incoming && tr.status === "pending" ? " incoming-pending" : ""}">
          <div class="transfer-top">
            ${thumb}
            <div class="transfer-info">
              <div class="transfer-title">${escapeHtml(headline)}</div>
              <div class="transfer-sub">${escapeHtml(sub)}</div>
            </div>
          </div>
          ${prog}
          <div class="transfer-actions">${actions}</div>
        </div>
      `;
    }).join("");
  }

  function renderHistory() {
    if (!state.history.length) {
      els.historyList.innerHTML = `<div class="history-empty muted small">Files and text shared between your phones appear here.</div>`;
      return;
    }
    const canShareFiles = Boolean(navigator.canShare);
    els.historyList.innerHTML = state.history.map((item, idx) => {
      if (item.kind === "text") {
        const url = extractUrl(item.text);
        return `
          <div class="history-item">
            <div class="history-main">
              <div class="history-title">${item.direction === "in" ? "Received text" : "Sent text"}</div>
              <div class="history-text">${escapeHtml(item.text)}</div>
            </div>
            <div class="history-right">
              ${url ? `<a class="btn-secondary btn-sm" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Open</a>` : ""}
              <button type="button" class="btn-secondary btn-sm" data-copy-idx="${idx}">Copy</button>
            </div>
          </div>
        `;
      }
      if (item.kind === "file") {
        const shareBtn = canShareFiles
          ? `<button type="button" class="btn-secondary btn-sm" data-share-idx="${idx}">Save to Photos / Share</button>`
          : "";
        return `
          <div class="history-item">
            <div class="history-main">
              <div class="history-title">${escapeHtml(item.name)}</div>
              <div class="history-meta">Received • ${formatBytes(item.size)}</div>
            </div>
            <div class="history-right">
              <a class="btn-primary btn-sm" href="${escapeHtml(item.url)}" download="${escapeHtml(item.name)}">Save</a>
              ${shareBtn}
            </div>
          </div>
        `;
      }
      return `
        <div class="history-item">
          <div class="history-main">
            <div class="history-title">${escapeHtml(item.name)}</div>
            <div class="history-meta">${item.direction === "in" ? "From" : "To"} ${escapeHtml(state.remotePeer.name)} • ${formatBytes(item.size)}</div>
          </div>
          <div class="history-right">
            <span class="status-pill ${escapeHtml(item.status)}">${escapeHtml(item.status)}</span>
          </div>
        </div>
      `;
    }).join("");
  }

  // ---------- Events ----------
  els.copyCodeBtn.addEventListener("click", () => copyText(state.roomCode));
  els.copyLinkBtn.addEventListener("click", () => copyText(getRoomUrl()));
  els.shareLinkBtn.addEventListener("click", async () => {
    const url = getRoomUrl();
    if (navigator.share) {
      try {
        await navigator.share({ title: "AnDrop", text: `Connect to my phone on AnDrop (code ${state.roomCode})`, url });
        return;
      } catch {}
    }
    copyText(url);
  });

  els.newRoomBtn.addEventListener("click", () => {
    history.replaceState({}, "", window.location.pathname);
    startRoom(generateRoomCode(), "host");
  });

  els.joinForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const code = normalizeCode(els.joinInput.value);
    if (code.replace(/[^A-Z0-9]/g, "").length < 4) {
      toast("Enter the pairing code shown on the other phone", "error");
      return;
    }
    startRoom(code, "joiner");
  });

  els.disconnectBtn.addEventListener("click", () => {
    history.replaceState({}, "", window.location.pathname);
    startRoom(generateRoomCode(), "host");
  });

  els.renameBtn.addEventListener("click", () => {
    els.renameInput.value = state.me.name;
    els.renameModal.classList.remove("hidden");
    setTimeout(() => els.renameInput.select(), 60);
  });

  els.renameForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const v = els.renameInput.value.trim();
    if (!v) return;
    state.me.name = v.slice(0, 32);
    localStorage.setItem("androp_name", state.me.name);
    renderMe();
    sendCtrl({ type: "peer_info", name: state.me.name, deviceType: state.me.type });
    els.renameModal.classList.add("hidden");
    toast(`Renamed to ${state.me.name}`, "success");
  });

  els.sendMediaBtn.addEventListener("click", () => { els.fileInputMedia.value = ""; els.fileInputMedia.click(); });
  els.sendFilesBtn.addEventListener("click", () => { els.fileInputAny.value = ""; els.fileInputAny.click(); });
  els.fileInputMedia.addEventListener("change", () => offerFiles(els.fileInputMedia.files));
  els.fileInputAny.addEventListener("change", () => offerFiles(els.fileInputAny.files));

  els.sendTextBtn.addEventListener("click", () => {
    els.textInput.value = "";
    els.textModal.classList.remove("hidden");
    setTimeout(() => els.textInput.focus(), 60);
  });

  els.textForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = els.textInput.value;
    if (!text.trim()) return;
    const msgId = randomId(8);
    if (!sendCtrl({ type: "text", msgId, text, ts: Date.now() })) {
      toast("Not connected to peer", "error");
      return;
    }
    state.history.unshift({ kind: "text", direction: "out", id: msgId, text, ts: Date.now() });
    renderHistory();
    els.textModal.classList.add("hidden");
    toast("Text sent!", "success");
  });

  els.autoAcceptToggle.checked = state.autoAccept;
  els.autoAcceptToggle.addEventListener("change", () => {
    state.autoAccept = els.autoAcceptToggle.checked;
    localStorage.setItem("androp_auto_accept", state.autoAccept ? "1" : "0");
  });

  els.liveTransfers.addEventListener("click", (e) => {
    const acc = e.target.closest("[data-accept]");
    if (acc) return acceptTransfer(acc.dataset.accept);

    const dec = e.target.closest("[data-decline]");
    if (dec) {
      const id = dec.dataset.decline;
      sendCtrl({ type: "decline", transferId: id });
      const tr = state.transfers.get(id);
      if (tr) { tr.status = "declined"; addTransferHistory(tr); state.transfers.delete(id); }
      renderLiveTransfers(); renderHistory();
      return;
    }

    const can = e.target.closest("[data-cancel]");
    if (can) {
      const id = can.dataset.cancel;
      sendCtrl({ type: "cancel", transferId: id });
      if (state.activeSend?.transferId === id) state.activeSend.cancelled = true;
      if (state.receiving?.transferId === id) state.receiving = null;
      const tr = state.transfers.get(id);
      if (tr) { tr.status = "cancelled"; addTransferHistory(tr); state.transfers.delete(id); }
      state.outgoingFiles.delete(id);
      renderLiveTransfers(); renderHistory();
    }
  });

  els.historyList.addEventListener("click", async (e) => {
    const c = e.target.closest("[data-copy-idx]");
    if (c) {
      const item = state.history[Number(c.dataset.copyIdx)];
      if (item) copyText(item.text);
      return;
    }
    const sh = e.target.closest("[data-share-idx]");
    if (sh) {
      const item = state.history[Number(sh.dataset.shareIdx)];
      if (item?.file && navigator.share) {
        try {
          if (!navigator.canShare || navigator.canShare({ files: [item.file] })) {
            await navigator.share({ files: [item.file], title: item.name });
            return;
          }
        } catch {}
      }
      if (item?.url) {
        const a = document.createElement("a");
        a.href = item.url;
        a.download = item.name;
        a.click();
      }
    }
  });

  // Offline Manual Handshake
  els.openOfflineBtn.addEventListener("click", () => {
    els.offlineStatus.textContent = "";
    els.offlineModal.classList.remove("hidden");
  });

  els.offlineCreateOfferBtn.addEventListener("click", async () => {
    cleanupPeer();
    els.offlineStatus.textContent = "Gathering local Wi-Fi / hotspot candidates…";
    const pc = createRTCPeerConnection(null);
    state.offlinePc = pc;
    state.pc = pc;
    attachDataChannel(pc.createDataChannel("androp", { ordered: true }));
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitIceComplete(pc);
    els.offlineOfferOut.value = encodeSdp(pc.localDescription);
    els.offlineOfferOut.classList.remove("hidden");
    els.offlineCopyOfferBtn.classList.remove("hidden");
    els.offlineStatus.textContent = "Copy the offer code and send it to Phone B.";
  });

  els.offlineCopyOfferBtn.addEventListener("click", () => copyText(els.offlineOfferOut.value));

  els.offlineAcceptOfferBtn.addEventListener("click", async () => {
    try {
      const desc = decodeSdp(els.offlineOfferIn.value);
      cleanupPeer();
      els.offlineStatus.textContent = "Creating answer code…";
      const pc = createRTCPeerConnection(null);
      state.offlinePc = pc;
      state.pc = pc;
      pc.ondatachannel = (ev) => {
        els.offlineModal.classList.add("hidden");
        attachDataChannel(ev.channel);
      };
      await pc.setRemoteDescription(desc);
      const ans = await pc.createAnswer();
      await pc.setLocalDescription(ans);
      await waitIceComplete(pc);
      els.offlineAnswerOut.value = encodeSdp(pc.localDescription);
      els.offlineAnswerOut.classList.remove("hidden");
      els.offlineCopyAnswerBtn.classList.remove("hidden");
      els.offlineStatus.textContent = "Copy the answer code back to Phone A.";
    } catch {
      els.offlineStatus.textContent = "Invalid offer code — copy the entire string from Phone A.";
    }
  });

  els.offlineCopyAnswerBtn.addEventListener("click", () => copyText(els.offlineAnswerOut.value));

  els.offlineFinishBtn.addEventListener("click", async () => {
    try {
      if (!state.offlinePc) throw new Error("Create an offer first");
      const desc = decodeSdp(els.offlineAnswerIn.value);
      await state.offlinePc.setRemoteDescription(desc);
      els.offlineModal.classList.add("hidden");
      toast("Establishing direct local connection…");
    } catch {
      els.offlineStatus.textContent = "Invalid answer code — make sure you created the Offer on this phone first.";
    }
  });

  // Modal close handlers
  document.addEventListener("click", (e) => {
    const closeBtn = e.target.closest("[data-close]");
    if (closeBtn) $(closeBtn.dataset.close).classList.add("hidden");
    else if (e.target.classList.contains("modal-backdrop")) e.target.classList.add("hidden");
  });

  // Drag & Drop
  const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files");
  window.addEventListener("dragenter", (e) => {
    if (!hasFiles(e) || !state.dc || state.dc.readyState !== "open") return;
    e.preventDefault();
    state.dragDepth++;
    els.dropOverlay.classList.remove("hidden");
  });
  window.addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener("dragleave", (e) => {
    if (!hasFiles(e)) return;
    state.dragDepth = Math.max(0, state.dragDepth - 1);
    if (state.dragDepth === 0) els.dropOverlay.classList.add("hidden");
  });
  window.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    state.dragDepth = 0;
    els.dropOverlay.classList.add("hidden");
    if (state.dc && state.dc.readyState === "open" && e.dataTransfer.files?.length) {
      offerFiles(e.dataTransfer.files);
    }
  });

  // Register offline-friendly service worker if served over HTTPS / localhost
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  // ---------- Boot ----------
  renderMe();
  const params = new URLSearchParams(window.location.search);
  const urlRoom = params.get("r") || params.get("room");
  if (urlRoom) {
    startRoom(urlRoom, "joiner");
  } else {
    startRoom(generateRoomCode(), "host");
  }
})();
