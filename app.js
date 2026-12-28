(() => {
  "use strict";

  // ---------- Config ----------
  const CHUNK_SIZE = 32 * 1024;           // 32 KB — safe for iOS Safari & Android Chrome SCTP
  const BUFFER_HIGH = 512 * 1024;         // Pause sending above 512 KB buffered
  const BUFFER_LOW = 192 * 1024;          // Resume sending below 192 KB buffered
  const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const MAX_AUTO_RETRIES = 4;
  const MAX_VOICE_SECONDS = 60;
  const DISK_SAVE_THRESHOLD = 20 * 1024 * 1024; // Suggest direct-to-disk save for >= 20 MB files
  const DEFAULT_ICE_SERVERS = [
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

  function loadSettings() {
    let turn = { url: "", user: "", pass: "" };
    try { turn = { ...turn, ...JSON.parse(localStorage.getItem("androp_turn") || "{}") }; } catch {}
    return {
      sound: localStorage.getItem("androp_sound") !== "0",
      diskSave: localStorage.getItem("androp_disk_save") !== "0",
      turn,
    };
  }

  function loadHotspot() {
    try {
      const hs = JSON.parse(localStorage.getItem("androp_hotspot") || "{}");
      return {
        ssid: String(hs.ssid || "").trim(),
        pass: String(hs.pass || ""),
        security: hs.security === "nopass" ? "nopass" : "WPA",
      };
    } catch {
      return { ssid: "", pass: "", security: "WPA" };
    }
  }

  function saveHotspot(hs) {
    const clean = {
      ssid: String(hs.ssid || "").trim(),
      pass: hs.security === "nopass" ? "" : String(hs.pass || ""),
      security: hs.security === "nopass" || !hs.pass ? "nopass" : "WPA",
    };
    state.hotspot = clean;
    localStorage.setItem("androp_hotspot", JSON.stringify(clean));
    return clean;
  }

  function escapeWifiField(val) {
    return String(val || "").replace(/([\\;,:"])/g, "\\$1");
  }

  function buildWifiQrString(hs) {
    const s = escapeWifiField(hs.ssid);
    if (hs.security === "nopass" || !hs.pass) {
      return `WIFI:T:nopass;S:${s};;`;
    }
    const p = escapeWifiField(hs.pass);
    return `WIFI:T:WPA;S:${s};P:${p};;`;
  }

  function loadRecent() {
    try {
      const arr = JSON.parse(localStorage.getItem("androp_recent") || "[]");
      return Array.isArray(arr) ? arr.slice(0, 5) : [];
    } catch { return []; }
  }

  function saveRecent(peerName, peerType, roomCode) {
    if (!roomCode) return;
    const list = loadRecent().filter((r) => r.roomCode !== roomCode);
    list.unshift({ name: peerName || "Phone", type: peerType || "other", roomCode, ts: Date.now() });
    localStorage.setItem("androp_recent", JSON.stringify(list.slice(0, 5)));
    renderRecent();
  }

  function getIceServers() {
    const list = [...DEFAULT_ICE_SERVERS];
    const t = state.settings.turn;
    if (t && t.url && t.url.trim()) {
      const entry = { urls: t.url.trim() };
      if (t.user) entry.username = t.user.trim();
      if (t.pass) entry.credential = t.pass;
      list.push(entry);
    }
    return list;
  }

  function randomId(len = 12) {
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

  function extractRoomFromQrText(raw) {
    const s = String(raw || "").trim();
    try {
      const u = new URL(s);
      const r = u.searchParams.get("r") || u.searchParams.get("room");
      if (r) return normalizeCode(r);
    } catch {}
    const norm = normalizeCode(s);
    if (norm.replace(/[^A-Z0-9]/g, "").length === 8) return norm;
    return null;
  }

  // ---------- Audio & Haptic Alerts (zero audio asset files) ----------
  let audioCtx = null;
  function playAlert(kind) {
    if (!state.settings.sound) return;
    try {
      const canVibrate = navigator.vibrate && (!navigator.userActivation || navigator.userActivation.hasBeenActive);
      if (canVibrate) {
        if (kind === "offer") navigator.vibrate([40, 40, 40]);
        else if (kind === "done") navigator.vibrate([35, 30, 60]);
        else if (kind === "message") navigator.vibrate(25);
        else navigator.vibrate(30);
      }
    } catch {}
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
      const now = audioCtx.currentTime;
      const seq = {
        connect: [523.25, 659.25],
        offer: [587.33, 880],
        done: [523.25, 659.25, 783.99],
        message: [698.46],
      }[kind] || [523.25];
      seq.forEach((freq, i) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + i * 0.085);
        gain.gain.setValueAtTime(0.0001, now + i * 0.085);
        gain.gain.exponentialRampToValueAtTime(0.06, now + i * 0.085 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.085 + 0.2);
        osc.connect(gain).connect(audioCtx.destination);
        osc.start(now + i * 0.085);
        osc.stop(now + i * 0.085 + 0.22);
      });
    } catch {}
  }

  // ---------- Wake Lock API ----------
  async function updateWakeLock() {
    const needLock = state.transfers.size > 0;
    if (needLock && !state.wakeLock && "wakeLock" in navigator) {
      try {
        const sentinel = await navigator.wakeLock.request("screen");
        state.wakeLock = sentinel;
        sentinel.addEventListener("release", () => {
          if (state.wakeLock === sentinel) {
            state.wakeLock = null;
            els.wakeBadge.classList.add("hidden");
          }
        });
        els.wakeBadge.classList.remove("hidden");
      } catch {}
    } else if (!needLock && state.wakeLock) {
      try { await state.wakeLock.release(); } catch {}
      state.wakeLock = null;
      els.wakeBadge.classList.add("hidden");
    }
  }

  // ---------- State ----------
  const state = {
    peerId: randomId(12),
    me: detectSelf(),
    settings: loadSettings(),
    hotspot: loadHotspot(),
    hotspotMode: false,
    pairStep: "androp",
    hotspotPassVisible: false,
    roomCode: "",
    role: "host",
    signaling: null,
    pc: null,
    dc: null,
    remotePeer: { name: "Connected Phone", type: "other" },
    pendingCandidates: [],
    helloTimer: null,
    connecting: false,
    intentionalClose: false,
    autoAccept: localStorage.getItem("androp_auto_accept") === "1",
    wakeLock: null,

    // Retry / resume
    retryAttempt: 0,
    retryTimer: null,
    resumeState: null,         // { transferId, fileIndex, offset }

    transfers: new Map(),      // transferId -> metadata & progress
    outgoingFiles: new Map(),  // transferId -> File[]
    activeSend: null,          // { transferId, cancelled }
    receiving: null,           // { transferId, fileIndex, name, size, mime, isVoice, writer: ChunkWriter }
    history: [],               // received/sent files, voice notes, text messages
    queuedShare: null,         // { files: File[], text: string } from Android share_target / iOS Shortcut

    // Scanners / voice
    qrStream: null,
    qrLoopTimer: null,
    voiceRecorder: null,
    voiceStream: null,
    voiceChunks: [],
    voiceBlob: null,
    voiceTimer: null,
    voiceStartedAt: 0,

    dragDepth: 0,
    offlinePc: null,
  };

  // ---------- DOM ----------
  const $ = (id) => document.getElementById(id);
  const els = {
    connPill: $("connPill"),
    connLabel: $("connLabel"),
    settingsBtn: $("settingsBtn"),
    disconnectBtn: $("disconnectBtn"),
    renameBtn: $("renameBtn"),
    meIcon: $("meIcon"),
    meName: $("meName"),
    shareBanner: $("shareBanner"),
    shareBannerTitle: $("shareBannerTitle"),
    shareBannerSub: $("shareBannerSub"),
    sendQueuedShareBtn: $("sendQueuedShareBtn"),
    dismissShareBtn: $("dismissShareBtn"),
    pairView: $("pairView"),
    pairTitle: $("pairTitle"),
    pairSubtitle: $("pairSubtitle"),
    hotspotStepper: $("hotspotStepper"),
    stepHotspotBtn: $("stepHotspotBtn"),
    stepAndropBtn: $("stepAndropBtn"),
    hotspotQrPanel: $("hotspotQrPanel"),
    hotspotQrBox: $("hotspotQrBox"),
    hotspotDetailsView: $("hotspotDetailsView"),
    hotspotSsidText: $("hotspotSsidText"),
    hotspotPassField: $("hotspotPassField"),
    hotspotPassText: $("hotspotPassText"),
    copyHsSsidBtn: $("copyHsSsidBtn"),
    toggleHsPassBtn: $("toggleHsPassBtn"),
    copyHsPassBtn: $("copyHsPassBtn"),
    hotspotNextBtn: $("hotspotNextBtn"),
    editHotspotBtn: $("editHotspotBtn"),
    hotspotQuickForm: $("hotspotQuickForm"),
    hsQuickSsid: $("hsQuickSsid"),
    hsQuickPass: $("hsQuickPass"),
    hsQuickSkipBtn: $("hsQuickSkipBtn"),
    andropQrPanel: $("andropQrPanel"),
    andropCodeLabel: $("andropCodeLabel"),
    connectedView: $("connectedView"),
    qrBox: $("qrBox"),
    roomCodeText: $("roomCodeText"),
    copyCodeBtn: $("copyCodeBtn"),
    scanQrBtn: $("scanQrBtn"),
    shareLinkBtn: $("shareLinkBtn"),
    copyLinkBtn: $("copyLinkBtn"),
    newRoomBtn: $("newRoomBtn"),
    signalStatus: $("signalStatus"),
    recentWrap: $("recentWrap"),
    recentChips: $("recentChips"),
    joinForm: $("joinForm"),
    joinInput: $("joinInput"),
    openHotspotBtn: $("openHotspotBtn"),
    openOfflineBtn: $("openOfflineBtn"),
    openIosShareBtn: $("openIosShareBtn"),
    peerAvatar: $("peerAvatar"),
    peerName: $("peerName"),
    peerSub: $("peerSub"),
    p2pBadge: $("p2pBadge"),
    wakeBadge: $("wakeBadge"),
    sendMediaBtn: $("sendMediaBtn"),
    sendFilesBtn: $("sendFilesBtn"),
    sendTextBtn: $("sendTextBtn"),
    recordVoiceBtn: $("recordVoiceBtn"),
    quickChatForm: $("quickChatForm"),
    quickChatInput: $("quickChatInput"),
    retryBanner: $("retryBanner"),
    retryBannerText: $("retryBannerText"),
    manualRetryBtn: $("manualRetryBtn"),
    fileInputMedia: $("fileInputMedia"),
    fileInputAny: $("fileInputAny"),
    liveTransfers: $("liveTransfers"),
    saveAllZipBtn: $("saveAllZipBtn"),
    autoAcceptToggle: $("autoAcceptToggle"),
    historyList: $("historyList"),
    dropOverlay: $("dropOverlay"),
    qrScanModal: $("qrScanModal"),
    scannerFrame: $("scannerFrame"),
    qrVideo: $("qrVideo"),
    qrScanStatus: $("qrScanStatus"),
    qrScanFallback: $("qrScanFallback"),
    qrManualForm: $("qrManualForm"),
    qrManualInput: $("qrManualInput"),
    voiceModal: $("voiceModal"),
    voiceIndicator: $("voiceIndicator"),
    voiceTimer: $("voiceTimer"),
    voiceHint: $("voiceHint"),
    voicePreview: $("voicePreview"),
    voiceStartBtn: $("voiceStartBtn"),
    voiceStopBtn: $("voiceStopBtn"),
    voiceSendBtn: $("voiceSendBtn"),
    textModal: $("textModal"),
    textForm: $("textForm"),
    textInput: $("textInput"),
    renameModal: $("renameModal"),
    renameForm: $("renameForm"),
    renameInput: $("renameInput"),
    settingsModal: $("settingsModal"),
    settingsForm: $("settingsForm"),
    soundToggle: $("soundToggle"),
    diskSaveRow: $("diskSaveRow"),
    diskSaveToggle: $("diskSaveToggle"),
    turnUrlInput: $("turnUrlInput"),
    turnUserInput: $("turnUserInput"),
    turnPassInput: $("turnPassInput"),
    hsSsidInput: $("hsSsidInput"),
    hsPassInput: $("hsPassInput"),
    hsSecuritySelect: $("hsSecuritySelect"),
    settingsIosGuideBtn: $("settingsIosGuideBtn"),
    clearRecentBtn: $("clearRecentBtn"),
    iosShareModal: $("iosShareModal"),
    iosShortcutUrl: $("iosShortcutUrl"),
    copyIosShortcutBtn: $("copyIosShortcutBtn"),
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

  function formatDuration(sec) {
    const s = Math.max(0, Math.floor(sec));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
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

  function renderHotspotPanel() {
    const hs = state.hotspot;
    const hasSsid = Boolean(hs && hs.ssid);
    els.hotspotDetailsView.classList.toggle("hidden", !hasSsid);
    els.hotspotQuickForm.classList.toggle("hidden", hasSsid);
    if (!hasSsid) {
      els.hotspotQrBox.innerHTML = `<div class="muted small center" style="padding:14px;">Enter your hotspot details to generate a Wi-Fi QR code.</div>`;
      return;
    }
    const wifiStr = buildWifiQrString(hs);
    try {
      els.hotspotQrBox.innerHTML = window.AnDropQR.renderSvg(wifiStr, { border: 3, dark: "#0f172a", light: "#ffffff" });
    } catch {
      els.hotspotQrBox.textContent = hs.ssid;
    }
    els.hotspotSsidText.textContent = hs.ssid;
    const isOpen = hs.security === "nopass" || !hs.pass;
    els.hotspotPassField.classList.toggle("hidden", isOpen);
    if (!isOpen) {
      els.hotspotPassText.textContent = state.hotspotPassVisible ? hs.pass : "•".repeat(Math.min(14, Math.max(6, hs.pass.length)));
      els.toggleHsPassBtn.textContent = state.hotspotPassVisible ? "Hide" : "Show";
    }
  }

  function setPairStep(step) {
    state.pairStep = step === "hotspot" ? "hotspot" : "androp";
    const showStepper = state.hotspotMode || Boolean(state.hotspot && state.hotspot.ssid);
    els.hotspotStepper.classList.toggle("hidden", !showStepper);
    els.stepHotspotBtn.classList.toggle("active", state.pairStep === "hotspot");
    els.stepHotspotBtn.setAttribute("aria-selected", String(state.pairStep === "hotspot"));
    els.stepAndropBtn.classList.toggle("active", state.pairStep === "androp");
    els.stepAndropBtn.setAttribute("aria-selected", String(state.pairStep === "androp"));

    els.hotspotQrPanel.classList.toggle("hidden", state.pairStep !== "hotspot");
    els.andropQrPanel.classList.toggle("hidden", state.pairStep !== "androp");

    if (state.pairStep === "hotspot") {
      els.pairTitle.textContent = "Step 1: Join iPhone Hotspot";
      els.pairSubtitle.innerHTML = "Point the other phone's camera at this QR code to join your Personal Hotspot. Once connected, tap <strong>Connected? Show AnDrop QR →</strong>.";
      renderHotspotPanel();
    } else {
      els.pairTitle.textContent = showStepper ? "Step 2: Connect on AnDrop" : "Connect Android & iPhone";
      els.pairSubtitle.innerHTML = "Scan this QR code with the other phone — or enter the code below. Files go <strong>directly</strong> between phones, encrypted end-to-end.";
      els.andropCodeLabel.textContent = showStepper ? "Step 2 — AnDrop Pairing Code" : "Pairing Code";
    }
  }

  function renderRecent() {
    const list = loadRecent();
    els.recentWrap.classList.toggle("hidden", !list.length);
    els.recentChips.innerHTML = list
      .map((r) => `<button type="button" class="recent-chip" data-recent-code="${escapeHtml(r.roomCode)}">${escapeHtml(r.name)} • ${escapeHtml(r.roomCode)}</button>`)
      .join("");
  }

  function renderShareBanner() {
    const q = state.queuedShare;
    if (!q || (!q.files.length && !q.text)) {
      els.shareBanner.classList.add("hidden");
      return;
    }
    const parts = [];
    if (q.files.length) parts.push(`${q.files.length} file${q.files.length === 1 ? "" : "s"}`);
    if (q.text) parts.push("shared text");
    els.shareBannerTitle.textContent = `Queued from Share Sheet: ${parts.join(" + ")}`;
    const connected = state.dc && state.dc.readyState === "open";
    els.shareBannerSub.textContent = connected
      ? `Tap Send Now to transfer directly to ${state.remotePeer.name}.`
      : "Connect to the other phone to send.";
    els.sendQueuedShareBtn.classList.toggle("hidden", !connected);
    els.shareBanner.classList.remove("hidden");
  }

  function showPairView() {
    els.connectedView.classList.add("hidden");
    els.pairView.classList.remove("hidden");
    els.disconnectBtn.classList.add("hidden");
    els.retryBanner.classList.add("hidden");
    setPairStep(state.hotspotMode ? state.pairStep : "androp");
    renderRecent();
    renderShareBanner();
  }

  function showConnectedView() {
    els.pairView.classList.add("hidden");
    els.connectedView.classList.remove("hidden");
    els.disconnectBtn.classList.remove("hidden");
    els.retryBanner.classList.add("hidden");
    renderRemotePeer();
    renderShareBanner();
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

  // ---------- Connection Type Detection (Local Wi-Fi vs STUN vs TURN) ----------
  async function inspectConnectionType() {
    if (!state.pc) return;
    try {
      const stats = await state.pc.getStats();
      let selected = null;
      stats.forEach((report) => {
        if (report.type === "transport" && report.selectedCandidatePairId) {
          selected = stats.get(report.selectedCandidatePairId);
        }
      });
      if (!selected) {
        stats.forEach((report) => {
          if (report.type === "candidate-pair" && report.state === "succeeded" && report.nominated) {
            selected = report;
          }
        });
      }
      if (!selected) return;
      const local = stats.get(selected.localCandidateId);
      const remote = stats.get(selected.remoteCandidateId);
      const lt = local?.candidateType || "";
      const rt = remote?.candidateType || "";

      els.p2pBadge.classList.remove("stun", "relay");
      if (lt === "relay" || rt === "relay") {
        els.p2pBadge.classList.add("relay");
        els.p2pBadge.textContent = "TURN Relay";
        els.peerSub.textContent = "Encrypted via TURN relay • Works across strict mobile networks";
      } else if (lt === "host" && rt === "host") {
        els.p2pBadge.textContent = "Local Wi-Fi";
        els.peerSub.textContent = "Direct LAN connection (fastest) • Zero server storage";
      } else {
        els.p2pBadge.classList.add("stun");
        els.p2pBadge.textContent = "Internet P2P";
        els.peerSub.textContent = "Encrypted device-to-device via STUN • Zero server storage";
      }
    } catch {}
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
  function cleanupPeer(preserveTransfers = false) {
    clearInterval(state.helloTimer);
    state.helloTimer = null;
    if (state.activeSend) state.activeSend.cancelled = true;
    state.activeSend = null;
    if (!preserveTransfers) {
      if (state.receiving?.writer) state.receiving.writer.abort().catch(() => {});
      state.receiving = null;
      state.resumeState = null;
      state.transfers.clear();
      state.outgoingFiles.clear();
      updateWakeLock();
    }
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
    const pc = new RTCPeerConnection({ iceServers: getIceServers() });
    pc.onicecandidate = (ev) => {
      if (ev.candidate && onCandidate) onCandidate(ev.candidate.toJSON());
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") {
        inspectConnectionType();
        setTimeout(inspectConnectionType, 1800);
      } else if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
        if (state.dc && state.dc.readyState === "open") return;
        setConnStatus("offline", "Reconnecting…");
      }
    };
    return pc;
  }

  function hasActiveTransfer() {
    for (const tr of state.transfers.values()) {
      if (tr.status === "transferring" || tr.status === "pending") return true;
    }
    return false;
  }

  async function scheduleAutoReconnect() {
    if (state.intentionalClose || state.retryAttempt >= MAX_AUTO_RETRIES) {
      els.retryBannerText.textContent = "Could not reconnect automatically. Tap Retry Now or Disconnect.";
      return;
    }
    state.retryAttempt += 1;
    const delayMs = [1500, 3000, 5000, 7000][state.retryAttempt - 1] || 5000;
    els.retryBanner.classList.remove("hidden");
    els.retryBannerText.textContent = `Connection dropped — retrying (${state.retryAttempt}/${MAX_AUTO_RETRIES}) to resume transfer…`;
    setConnStatus("offline", `Retrying ${state.retryAttempt}/${MAX_AUTO_RETRIES}`);

    if (state.receiving?.writer) {
      const savedBytes = await state.receiving.writer.pauseForResume();
      state.resumeState = {
        transferId: state.receiving.transferId,
        fileIndex: state.receiving.fileIndex,
        offset: savedBytes,
      };
    }

    clearTimeout(state.retryTimer);
    state.retryTimer = setTimeout(() => {
      startRoom(state.roomCode, state.role, true);
    }, delayMs);
  }

  function attachDataChannel(dc) {
    state.dc = dc;
    dc.binaryType = "arraybuffer";
    try { dc.bufferedAmountLowThreshold = BUFFER_LOW; } catch {}

    dc.onopen = () => {
      clearInterval(state.helloTimer);
      clearTimeout(state.retryTimer);
      state.helloTimer = null;
      state.retryAttempt = 0;

      if (state.signaling) {
        state.signaling.close();
        state.signaling = null;
      }

      sendCtrl({ type: "peer_info", name: state.me.name, deviceType: state.me.type });
      saveRecent(state.remotePeer.name, state.remotePeer.type, state.roomCode);
      showConnectedView();
      inspectConnectionType();
      setTimeout(inspectConnectionType, 1800);

      // Resume paused incoming transfer if one exists!
      if (state.resumeState) {
        const rs = state.resumeState;
        toast(`Reconnected! Resuming from ${formatBytes(rs.offset)}…`, "success");
        sendCtrl({ type: "resume_sync", ...rs });
        state.resumeState = null;
      } else {
        playAlert("connect");
        toast("Connected directly phone-to-phone!", "success");
      }
    };

    dc.onclose = () => {
      if (!state.intentionalClose && hasActiveTransfer() && state.roomCode) {
        cleanupPeer(true);
        scheduleAutoReconnect();
        return;
      }
      if (!state.intentionalClose) {
        toast("Peer disconnected");
        state.intentionalClose = true;
        startRoom(generateRoomCode(), "host", false);
      }
    };

    dc.onerror = () => {};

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
  async function startRoom(roomCode, role, isResume = false) {
    state.intentionalClose = false;
    clearTimeout(state.retryTimer);
    cleanupPeer(isResume);
    if (state.signaling) {
      state.signaling.close();
      state.signaling = null;
    }
    state.roomCode = normalizeCode(roomCode);
    state.role = role;
    if (!isResume) {
      state.retryAttempt = 0;
      renderQrAndCode();
      showPairView();
    }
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
            }, 2000);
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

    // Deterministic tie-breaker if both phones tap the same Recent Device chip simultaneously
    if (msg.type === "hello" && state.role === "joiner" && !state.connecting && state.peerId < msg.from) {
      state.role = "host";
      clearInterval(state.helloTimer);
      state.helloTimer = null;
    }

    if (msg.type === "hello" && state.role === "host") {
      if (state.connecting) return;
      state.connecting = true;
      if (msg.name) state.remotePeer = { name: msg.name, type: msg.deviceType || "other" };
      els.signalStatus.textContent = `Pairing with ${state.remotePeer.name}…`;
      setConnStatus("", "Connecting…");

      const pc = createRTCPeerConnection((cand) => {
        state.signaling?.send({ type: "candidate", to: msg.from, candidate: cand });
      });
      state.pc = pc;
      attachDataChannel(pc.createDataChannel("androp", { ordered: true }));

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

  // ---------- Offline Manual WebRTC Pairing ----------
  function encodeSdp(desc) {
    return window.AnDropSignaling.b64UrlEncode(new TextEncoder().encode(JSON.stringify({ t: desc.type, s: desc.sdp })));
  }

  function decodeSdp(code) {
    const obj = JSON.parse(new TextDecoder().decode(window.AnDropSignaling.b64UrlDecode(code.trim())));
    return new RTCSessionDescription({ type: obj.t, s: obj.s });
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

  // ---------- In-App QR Scanner ----------
  function stopQrScanner() {
    clearTimeout(state.qrLoopTimer);
    state.qrLoopTimer = null;
    if (state.qrStream) {
      state.qrStream.getTracks().forEach((t) => t.stop());
      state.qrStream = null;
    }
    els.qrVideo.srcObject = null;
  }

  async function openQrScanner() {
    els.qrScanModal.classList.remove("hidden");
    els.qrScanFallback.classList.add("hidden");
    els.scannerFrame.classList.add("hidden");
    els.qrScanStatus.textContent = "Checking camera & QR support…";

    if (typeof window.BarcodeDetector === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      els.qrScanStatus.textContent = "Live QR scanning unavailable in this browser.";
      els.qrScanFallback.classList.remove("hidden");
      return;
    }

    try {
      const detector = new window.BarcodeDetector({ formats: ["qr_code"] });
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      state.qrStream = stream;
      els.qrVideo.srcObject = stream;
      await els.qrVideo.play();
      els.scannerFrame.classList.remove("hidden");
      els.qrScanStatus.textContent = "Point camera at the QR code on the other phone.";

      const scan = async () => {
        if (!state.qrStream) return;
        try {
          const codes = await detector.detect(els.qrVideo);
          for (const c of codes) {
            const room = extractRoomFromQrText(c.rawValue);
            if (room) {
              stopQrScanner();
              els.qrScanModal.classList.add("hidden");
              playAlert("connect");
              toast(`Scanned ${room} — connecting!`, "success");
              startRoom(room, "joiner");
              return;
            }
          }
        } catch {}
        state.qrLoopTimer = setTimeout(scan, 180);
      };
      scan();
    } catch {
      els.qrScanStatus.textContent = "Camera permission denied or unavailable.";
      els.qrScanFallback.classList.remove("hidden");
    }
  }

  // ---------- Voice Note Recorder ----------
  function pickVoiceMime() {
    if (typeof MediaRecorder === "undefined") return "";
    const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/aac", ""];
    for (const m of candidates) {
      if (!m || MediaRecorder.isTypeSupported(m)) return m;
    }
    return "";
  }

  function stopVoiceTracks() {
    clearInterval(state.voiceTimer);
    state.voiceTimer = null;
    if (state.voiceStream) {
      state.voiceStream.getTracks().forEach((t) => t.stop());
      state.voiceStream = null;
    }
    els.voiceIndicator.classList.remove("recording");
  }

  function resetVoiceModal() {
    stopVoiceTracks();
    state.voiceRecorder = null;
    state.voiceChunks = [];
    state.voiceBlob = null;
    els.voiceTimer.textContent = "0:00 / 1:00";
    els.voiceHint.textContent = "Tap Start to record a voice clip (up to 60 seconds).";
    els.voicePreview.classList.add("hidden");
    els.voicePreview.src = "";
    els.voiceStartBtn.classList.remove("hidden");
    els.voiceStopBtn.classList.add("hidden");
    els.voiceSendBtn.classList.add("hidden");
  }

  // ---------- Transfer Engine ----------
  async function offerFiles(fileList, opts = {}) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    if (!state.dc || state.dc.readyState !== "open") {
      toast("Connect to the other phone first.", "error");
      return;
    }

    const transferId = randomId(12);
    const isVoice = Boolean(opts.isVoice);
    const firstImg = !isVoice ? files.find((f) => f.type && f.type.startsWith("image/")) : null;
    const thumbnail = firstImg ? await makeThumb(firstImg) : null;
    const metas = files.map((f, i) => ({
      index: i,
      name: f.name || `file_${i + 1}`,
      size: f.size || 0,
      mime: f.type || "application/octet-stream",
      isVoice,
    }));
    const totalSize = metas.reduce((s, m) => s + m.size, 0);

    state.outgoingFiles.set(transferId, files);
    state.transfers.set(transferId, {
      transferId,
      direction: "out",
      files: metas,
      totalSize,
      thumbnail,
      isVoice,
      status: "pending",
      bytes: 0,
      speedBps: 0,
    });
    updateWakeLock();
    renderLiveTransfers();

    sendCtrl({ type: "offer", transferId, files: metas, totalSize, thumbnail, isVoice });
    toast(isVoice ? "Sending voice note…" : "Offer sent — waiting for accept");
  }

  async function handleCtrlMessage(msg) {
    switch (msg.type) {
      case "peer_info":
        state.remotePeer = { name: msg.name || "Phone", type: msg.deviceType || "other" };
        saveRecent(state.remotePeer.name, state.remotePeer.type, state.roomCode);
        renderRemotePeer();
        break;

      case "offer": {
        const tr = {
          transferId: msg.transferId,
          direction: "in",
          files: msg.files || [],
          totalSize: msg.totalSize || 0,
          thumbnail: msg.thumbnail || null,
          isVoice: Boolean(msg.isVoice),
          status: "pending",
          bytes: 0,
          speedBps: 0,
        };
        state.transfers.set(tr.transferId, tr);
        updateWakeLock();
        renderLiveTransfers();
        playAlert("offer");

        // Auto-accept small voice notes or when auto-accept toggle is enabled
        if (state.autoAccept || (tr.isVoice && tr.totalSize < 5 * 1024 * 1024)) {
          acceptTransfer(tr.transferId, null);
        } else {
          toast(`${state.remotePeer.name} wants to send ${tr.files.length === 1 ? tr.files[0].name : `${tr.files.length} files`}`);
        }
        break;
      }

      case "accept":
        startSendingFiles(msg.transferId, 0, 0);
        break;

      case "resume_sync": {
        const { transferId, fileIndex, offset } = msg;
        if (state.outgoingFiles.has(transferId)) {
          toast(`Resuming transfer at ${formatBytes(offset)}…`, "success");
          startSendingFiles(transferId, fileIndex || 0, offset || 0);
        } else {
          sendCtrl({ type: "cancel", transferId });
        }
        break;
      }

      case "decline": {
        const tr = state.transfers.get(msg.transferId);
        if (tr) {
          tr.status = "declined";
          state.outgoingFiles.delete(msg.transferId);
          addTransferHistory(tr);
          state.transfers.delete(msg.transferId);
          updateWakeLock();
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
          if (state.receiving?.transferId === msg.transferId) {
            await state.receiving.writer?.abort();
            state.receiving = null;
          }
          state.outgoingFiles.delete(msg.transferId);
          addTransferHistory(tr);
          state.transfers.delete(msg.transferId);
          updateWakeLock();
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
        // If resuming same file, keep existing ChunkWriter!
        if (msg.resume && state.receiving && state.receiving.transferId === msg.transferId && state.receiving.fileIndex === msg.fileIndex) {
          renderLiveTransfers();
          break;
        }
        const writable = tr?.pendingWritable && msg.fileIndex === 0 ? tr.pendingWritable : null;
        if (tr && writable) tr.pendingWritable = null;

        const writer = new window.AnDropStorage.ChunkWriter({
          transferId: msg.transferId,
          fileIndex: msg.fileIndex,
          name: msg.name,
          mime: msg.mime || "application/octet-stream",
          size: msg.size || 0,
          writable,
          resume: Boolean(msg.resume),
        });
        await writer.init();

        state.receiving = {
          transferId: msg.transferId,
          fileIndex: msg.fileIndex,
          name: msg.name,
          size: msg.size || 0,
          mime: msg.mime || "application/octet-stream",
          isVoice: Boolean(msg.isVoice || tr?.isVoice),
          writer,
        };
        updateWakeLock();
        renderLiveTransfers();
        break;
      }

      case "file_done": {
        const rec = state.receiving;
        if (!rec || rec.transferId !== msg.transferId) break;
        const result = await rec.writer.finalize();
        state.receiving = null;

        state.history.unshift({
          kind: rec.isVoice ? "voice" : "file",
          direction: "in",
          name: rec.name,
          size: rec.size || (result.blob?.size || 0),
          mime: rec.mime,
          url: result.url,
          file: result.file,
          blob: result.blob,
          savedDirectly: result.savedDirectly,
          ts: Date.now(),
        });

        const tr = state.transfers.get(msg.transferId);
        if (tr && msg.fileIndex >= tr.files.length - 1) {
          tr.status = "completed";
          tr.speedBps = 0;
          state.transfers.delete(tr.transferId);
          updateWakeLock();
          playAlert("done");
          toast(
            result.savedDirectly
              ? `Saved ${rec.name} directly to disk!`
              : (rec.isVoice ? "Voice note received!" : `Received ${tr.files.length === 1 ? rec.name : `${tr.files.length} files`}!`),
            "success"
          );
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
        playAlert("message");
        renderHistory();
        toast(`Message from ${state.remotePeer.name}`);
        break;
    }
  }

  function handleBinaryChunk(arrayBuf) {
    const rec = state.receiving;
    if (!rec || !rec.writer) return;
    rec.writer.write(arrayBuf);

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

  async function startSendingFiles(transferId, startIdx = 0, startOffset = 0) {
    const files = state.outgoingFiles.get(transferId);
    const tr = state.transfers.get(transferId);
    if (!files || !tr || !state.dc || state.dc.readyState !== "open") return;

    if (state.activeSend) state.activeSend.cancelled = true;
    const sendCtx = { transferId, cancelled: false };
    state.activeSend = sendCtx;
    tr.status = "transferring";
    tr.startedAt = performance.now();
    // Compute already-sent bytes accurately for resume
    let priorBytes = startOffset;
    for (let k = 0; k < startIdx; k++) priorBytes += files[k]?.size || 0;
    tr.bytes = priorBytes;
    updateWakeLock();
    renderLiveTransfers();

    try {
      for (let i = startIdx; i < files.length; i++) {
        if (sendCtx.cancelled) break;
        const f = files[i];
        const resumingThis = i === startIdx && startOffset > 0;
        sendCtrl({
          type: "file_start",
          transferId,
          fileIndex: i,
          name: f.name || `file_${i + 1}`,
          size: f.size || 0,
          mime: f.type || "application/octet-stream",
          isVoice: Boolean(tr.isVoice),
          resume: resumingThis,
        });

        let offset = resumingThis ? startOffset : 0;
        while (offset < f.size) {
          if (sendCtx.cancelled || !state.dc || state.dc.readyState !== "open") {
            sendCtx.cancelled = true;
            break;
          }
          if (state.dc.bufferedAmount > BUFFER_HIGH) {
            await waitForDrain(state.dc);
          }
          if (sendCtx.cancelled || !state.dc || state.dc.readyState !== "open") {
            sendCtx.cancelled = true;
            break;
          }
          const slice = f.slice(offset, offset + CHUNK_SIZE);
          const buf = await slice.arrayBuffer();
          state.dc.send(buf);
          offset += buf.byteLength;
          tr.bytes += buf.byteLength;

          const now = performance.now();
          if (!tr._lastUi || now - tr._lastUi > 110) {
            const elapsed = Math.max(0.001, (now - tr.startedAt) / 1000);
            tr.speedBps = (tr.bytes - priorBytes) / elapsed;
            tr._lastUi = now;
            renderLiveTransfers();
          }
        }

        if (sendCtx.cancelled) break;
        sendCtrl({ type: "file_done", transferId, fileIndex: i });
        if (tr.isVoice) {
          const vUrl = URL.createObjectURL(f);
          state.history.unshift({ kind: "voice", direction: "out", name: f.name, size: f.size, url: vUrl, ts: Date.now() });
        }
      }

      if (!sendCtx.cancelled) {
        tr.status = "completed";
        tr.speedBps = 0;
        if (!tr.isVoice) addTransferHistory(tr);
        state.outgoingFiles.delete(transferId);
        state.transfers.delete(transferId);
        playAlert("done");
        toast(tr.isVoice ? "Voice note sent!" : "Sent successfully!", "success");
      }
    } catch {
      // Keep outgoingFiles intact if connection dropped so auto-resume can finish it!
      if (state.dc && state.dc.readyState === "open") {
        tr.status = "error";
        addTransferHistory(tr);
        state.outgoingFiles.delete(transferId);
        state.transfers.delete(transferId);
        toast("Transfer failed", "error");
      }
    } finally {
      if (state.activeSend === sendCtx) state.activeSend = null;
      updateWakeLock();
      renderLiveTransfers();
      renderHistory();
    }
  }

  async function acceptTransfer(transferId, evt) {
    const tr = state.transfers.get(transferId);
    if (!tr) return;

    // Optional Tier 1: Direct-to-disk save via File System Access API (must run inside user tap gesture)
    if (
      evt &&
      state.settings.diskSave &&
      window.AnDropStorage.supportsFileSystemSave() &&
      tr.files.length === 1 &&
      !tr.isVoice &&
      tr.files[0].size >= DISK_SAVE_THRESHOLD
    ) {
      try {
        const handle = await window.showSaveFilePicker({ suggestedName: tr.files[0].name });
        tr.pendingWritable = await handle.createWritable();
      } catch (err) {
        if (err && err.name === "AbortError") return; // User cancelled save picker
      }
    }

    tr.status = "transferring";
    tr.startedAt = performance.now();
    sendCtrl({ type: "accept", transferId });
    updateWakeLock();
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

  function receivedDownloadableFiles() {
    return state.history.filter((h) => h.kind === "file" && (h.file || h.blob) && !h.savedDirectly);
  }

  // ---------- Rendering ----------
  function renderLiveTransfers() {
    const list = Array.from(state.transfers.values());
    els.liveTransfers.innerHTML = list.map((tr) => {
      const incoming = tr.direction === "in";
      const pct = tr.totalSize > 0 ? Math.min(100, Math.round((tr.bytes / tr.totalSize) * 100)) : (tr.status === "transferring" ? 50 : 0);
      const headline = tr.isVoice
        ? "Voice Note"
        : (tr.files.length === 1 ? tr.files[0].name : `${tr.files.length} files (${tr.files[0].name} + ${tr.files.length - 1})`);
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
    const zipCandidates = receivedDownloadableFiles();
    els.saveAllZipBtn.classList.toggle("hidden", zipCandidates.length < 2);
    if (zipCandidates.length >= 2) {
      els.saveAllZipBtn.textContent = `Save All (${zipCandidates.length}) .zip`;
    }

    if (!state.history.length) {
      els.historyList.innerHTML = `<div class="history-empty muted small">Files, voice notes, and chat messages appear here.</div>`;
      return;
    }
    const canShareFiles = Boolean(navigator.canShare);
    els.historyList.innerHTML = state.history.map((item, idx) => {
      if (item.kind === "text") {
        const url = extractUrl(item.text);
        return `
          <div class="history-item${item.direction === "out" ? " out-chat" : ""}">
            <div class="history-main">
              <div class="history-title">${item.direction === "in" ? escapeHtml(state.remotePeer.name) : "You"}</div>
              <div class="history-text">${escapeHtml(item.text)}</div>
            </div>
            <div class="history-right">
              ${url ? `<a class="btn-secondary btn-sm" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Open</a>` : ""}
              <button type="button" class="btn-secondary btn-sm" data-copy-idx="${idx}">Copy</button>
            </div>
          </div>
        `;
      }
      if (item.kind === "voice") {
        return `
          <div class="history-item${item.direction === "out" ? " out-chat" : ""}">
            <div class="history-main">
              <div class="history-title">${item.direction === "in" ? `Voice note from ${escapeHtml(state.remotePeer.name)}` : "Your voice note"}</div>
              <audio class="voice-audio" controls preload="metadata" src="${escapeHtml(item.url)}"></audio>
            </div>
            <div class="history-right">
              ${item.direction === "in" ? `<a class="btn-secondary btn-sm" href="${escapeHtml(item.url)}" download="${escapeHtml(item.name)}">Save</a>` : ""}
            </div>
          </div>
        `;
      }
      if (item.kind === "file") {
        if (item.savedDirectly) {
          return `
            <div class="history-item">
              <div class="history-main">
                <div class="history-title">${escapeHtml(item.name)}</div>
                <div class="history-meta">Saved directly to disk • ${formatBytes(item.size)}</div>
              </div>
              <div class="history-right"><span class="status-pill completed">Saved</span></div>
            </div>
          `;
        }
        const shareBtn = canShareFiles
          ? `<button type="button" class="btn-secondary btn-sm" data-share-idx="${idx}">Share / Photos</button>`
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

  function sendChatText(text) {
    const clean = String(text || "");
    if (!clean.trim()) return false;
    const msgId = randomId(8);
    if (!sendCtrl({ type: "text", msgId, text: clean, ts: Date.now() })) {
      toast("Not connected to peer", "error");
      return false;
    }
    state.history.unshift({ kind: "text", direction: "out", id: msgId, text: clean, ts: Date.now() });
    renderHistory();
    return true;
  }

  // ---------- Event Listeners ----------
  els.copyCodeBtn.addEventListener("click", () => copyText(state.roomCode));
  els.copyLinkBtn.addEventListener("click", () => copyText(getRoomUrl()));
  els.scanQrBtn.addEventListener("click", openQrScanner);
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
    state.intentionalClose = true;
    history.replaceState({}, "", window.location.pathname);
    startRoom(generateRoomCode(), "host", false);
  });

  els.joinForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const code = normalizeCode(els.joinInput.value);
    if (code.replace(/[^A-Z0-9]/g, "").length < 4) {
      toast("Enter the pairing code shown on the other phone", "error");
      return;
    }
    startRoom(code, "joiner", false);
  });

  els.qrManualForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const code = normalizeCode(els.qrManualInput.value);
    if (code.replace(/[^A-Z0-9]/g, "").length < 4) return;
    stopQrScanner();
    els.qrScanModal.classList.add("hidden");
    startRoom(code, "joiner", false);
  });

  els.recentChips.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-recent-code]");
    if (!btn) return;
    startRoom(btn.dataset.recentCode, "joiner", false);
  });

  els.disconnectBtn.addEventListener("click", () => {
    state.intentionalClose = true;
    history.replaceState({}, "", window.location.pathname);
    startRoom(generateRoomCode(), "host", false);
  });

  els.manualRetryBtn.addEventListener("click", () => {
    state.retryAttempt = 0;
    startRoom(state.roomCode, state.role, true);
  });

  // Share Sheet Queue
  els.sendQueuedShareBtn.addEventListener("click", async () => {
    const q = state.queuedShare;
    if (!q) return;
    if (q.text) sendChatText(q.text);
    if (q.files.length) await offerFiles(q.files);
    state.queuedShare = null;
    await window.AnDropStorage.clearSharedPayload();
    renderShareBanner();
  });

  els.dismissShareBtn.addEventListener("click", async () => {
    state.queuedShare = null;
    await window.AnDropStorage.clearSharedPayload();
    renderShareBanner();
  });

  // Save All as ZIP
  els.saveAllZipBtn.addEventListener("click", async () => {
    const items = receivedDownloadableFiles();
    if (!items.length) return;
    els.saveAllZipBtn.disabled = true;
    els.saveAllZipBtn.textContent = "Bundling…";
    try {
      const zipBlob = await window.AnDropZip.createZipBlob(
        items.map((it) => ({ name: it.name, file: it.file || it.blob, lastModified: it.ts }))
      );
      const url = URL.createObjectURL(zipBlob);
      const stamp = new Date().toISOString().replace(/[:T-]/g, "").slice(0, 14);
      const a = document.createElement("a");
      a.href = url;
      a.download = `AnDrop_${stamp}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      toast(`Bundled ${items.length} files into ZIP!`, "success");
    } catch {
      toast("Could not create ZIP archive", "error");
    } finally {
      els.saveAllZipBtn.disabled = false;
      renderHistory();
    }
  });

  // Send Actions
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
    if (sendChatText(els.textInput.value)) {
      els.textModal.classList.add("hidden");
      toast("Sent!", "success");
    }
  });

  els.quickChatForm.addEventListener("submit", (e) => {
    e.preventDefault();
    if (sendChatText(els.quickChatInput.value)) {
      els.quickChatInput.value = "";
    }
  });

  // Voice Note Recorder
  els.recordVoiceBtn.addEventListener("click", () => {
    resetVoiceModal();
    els.voiceModal.classList.remove("hidden");
  });

  els.voiceStartBtn.addEventListener("click", async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      els.voiceHint.textContent = "Audio recording is not supported in this browser.";
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      state.voiceStream = stream;
      state.voiceChunks = [];
      const mimeType = pickVoiceMime();
      const rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      state.voiceRecorder = rec;
      state.voiceStartedAt = Date.now();

      rec.ondataavailable = (ev) => { if (ev.data && ev.data.size > 0) state.voiceChunks.push(ev.data); };
      rec.onstop = () => {
        stopVoiceTracks();
        const usedMime = rec.mimeType || mimeType || "audio/webm";
        const ext = usedMime.includes("mp4") || usedMime.includes("aac") ? "m4a" : "webm";
        state.voiceBlob = new File(state.voiceChunks, `VoiceNote_${Date.now()}.${ext}`, { type: usedMime });
        els.voicePreview.src = URL.createObjectURL(state.voiceBlob);
        els.voicePreview.classList.remove("hidden");
        els.voiceStopBtn.classList.add("hidden");
        els.voiceSendBtn.classList.remove("hidden");
        els.voiceHint.textContent = "Preview your recording, then tap Send Voice Note.";
      };

      rec.start();
      els.voiceIndicator.classList.add("recording");
      els.voiceStartBtn.classList.add("hidden");
      els.voiceStopBtn.classList.remove("hidden");
      els.voiceHint.textContent = "Recording… tap Stop when finished.";

      state.voiceTimer = setInterval(() => {
        const elapsed = (Date.now() - state.voiceStartedAt) / 1000;
        els.voiceTimer.textContent = `${formatDuration(elapsed)} / 1:00`;
        if (elapsed >= MAX_VOICE_SECONDS && rec.state === "recording") rec.stop();
      }, 250);
    } catch {
      els.voiceHint.textContent = "Microphone permission denied.";
    }
  });

  els.voiceStopBtn.addEventListener("click", () => {
    if (state.voiceRecorder && state.voiceRecorder.state === "recording") state.voiceRecorder.stop();
  });

  els.voiceSendBtn.addEventListener("click", async () => {
    if (!state.voiceBlob) return;
    const f = state.voiceBlob;
    els.voiceModal.classList.add("hidden");
    resetVoiceModal();
    await offerFiles([f], { isVoice: true });
  });

  // Rename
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

  // Settings & TURN
  els.settingsBtn.addEventListener("click", () => {
    els.soundToggle.checked = state.settings.sound;
    els.diskSaveToggle.checked = state.settings.diskSave;
    els.diskSaveRow.classList.toggle("hidden", !window.AnDropStorage.supportsFileSystemSave());
    els.hsSsidInput.value = state.hotspot.ssid || "";
    els.hsPassInput.value = state.hotspot.pass || "";
    els.hsSecuritySelect.value = state.hotspot.security || "WPA";
    els.turnUrlInput.value = state.settings.turn.url || "";
    els.turnUserInput.value = state.settings.turn.user || "";
    els.turnPassInput.value = state.settings.turn.pass || "";
    els.settingsModal.classList.remove("hidden");
  });

  els.settingsForm.addEventListener("submit", (e) => {
    e.preventDefault();
    state.settings.sound = els.soundToggle.checked;
    state.settings.diskSave = els.diskSaveToggle.checked;
    state.settings.turn = {
      url: els.turnUrlInput.value.trim(),
      user: els.turnUserInput.value.trim(),
      pass: els.turnPassInput.value,
    };
    saveHotspot({
      ssid: els.hsSsidInput.value,
      pass: els.hsPassInput.value,
      security: els.hsSecuritySelect.value,
    });
    localStorage.setItem("androp_sound", state.settings.sound ? "1" : "0");
    localStorage.setItem("androp_disk_save", state.settings.diskSave ? "1" : "0");
    localStorage.setItem("androp_turn", JSON.stringify(state.settings.turn));
    renderHotspotPanel();
    if (state.pairView && !state.pairView.classList.contains("hidden")) {
      setPairStep(state.pairStep);
    }
    els.settingsModal.classList.add("hidden");
    toast("Settings saved", "success");
  });

  // Hotspot 2-Step QR Listeners
  els.stepHotspotBtn.addEventListener("click", () => {
    state.hotspotMode = true;
    setPairStep("hotspot");
  });
  els.stepAndropBtn.addEventListener("click", () => setPairStep("androp"));
  els.hotspotNextBtn.addEventListener("click", () => setPairStep("androp"));
  els.openHotspotBtn.addEventListener("click", () => {
    state.hotspotMode = true;
    setPairStep("hotspot");
  });
  els.hsQuickSkipBtn.addEventListener("click", () => setPairStep("androp"));
  els.copyHsSsidBtn.addEventListener("click", () => copyText(state.hotspot.ssid));
  els.copyHsPassBtn.addEventListener("click", () => copyText(state.hotspot.pass));
  els.toggleHsPassBtn.addEventListener("click", () => {
    state.hotspotPassVisible = !state.hotspotPassVisible;
    renderHotspotPanel();
  });
  els.editHotspotBtn.addEventListener("click", () => {
    els.settingsBtn.click();
    setTimeout(() => els.hsSsidInput.focus(), 60);
  });
  els.hotspotQuickForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const ssid = els.hsQuickSsid.value.trim();
    const pass = els.hsQuickPass.value;
    if (!ssid) return;
    saveHotspot({ ssid, pass, security: pass ? "WPA" : "nopass" });
    state.hotspotMode = true;
    renderHotspotPanel();
    toast("Hotspot QR ready!", "success");
  });

  els.clearRecentBtn.addEventListener("click", () => {
    localStorage.removeItem("androp_recent");
    renderRecent();
    toast("Recent devices cleared");
  });

  // iPhone Share Sheet Guide
  function openIosShareModal() {
    const base = `${window.location.origin}${window.location.pathname}`;
    els.iosShortcutUrl.textContent = `${base}?hotspot=1`;
    els.iosShareModal.classList.remove("hidden");
  }
  els.openIosShareBtn.addEventListener("click", openIosShareModal);
  els.settingsIosGuideBtn.addEventListener("click", () => {
    els.settingsModal.classList.add("hidden");
    openIosShareModal();
  });
  els.copyIosShortcutBtn.addEventListener("click", () => copyText(els.iosShortcutUrl.textContent));

  // Auto-accept
  els.autoAcceptToggle.checked = state.autoAccept;
  els.autoAcceptToggle.addEventListener("change", () => {
    state.autoAccept = els.autoAcceptToggle.checked;
    localStorage.setItem("androp_auto_accept", state.autoAccept ? "1" : "0");
  });

  // Transfer Card Actions
  els.liveTransfers.addEventListener("click", (e) => {
    const acc = e.target.closest("[data-accept]");
    if (acc) return acceptTransfer(acc.dataset.accept, e);

    const dec = e.target.closest("[data-decline]");
    if (dec) {
      const id = dec.dataset.decline;
      sendCtrl({ type: "decline", transferId: id });
      const tr = state.transfers.get(id);
      if (tr) { tr.status = "declined"; addTransferHistory(tr); state.transfers.delete(id); }
      updateWakeLock(); renderLiveTransfers(); renderHistory();
      return;
    }

    const can = e.target.closest("[data-cancel]");
    if (can) {
      const id = can.dataset.cancel;
      sendCtrl({ type: "cancel", transferId: id });
      if (state.activeSend?.transferId === id) state.activeSend.cancelled = true;
      if (state.receiving?.transferId === id) {
        state.receiving.writer?.abort().catch(() => {});
        state.receiving = null;
      }
      const tr = state.transfers.get(id);
      if (tr) { tr.status = "cancelled"; addTransferHistory(tr); state.transfers.delete(id); }
      state.outgoingFiles.delete(id);
      updateWakeLock(); renderLiveTransfers(); renderHistory();
    }
  });

  // History / Chat Actions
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
    cleanupPeer(false);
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
      cleanupPeer(false);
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
  function closeModalById(id) {
    $(id).classList.add("hidden");
    if (id === "qrScanModal") stopQrScanner();
    if (id === "voiceModal") resetVoiceModal();
  }

  document.addEventListener("click", (e) => {
    const closeBtn = e.target.closest("[data-close]");
    if (closeBtn) closeModalById(closeBtn.dataset.close);
    else if (e.target.classList.contains("modal-backdrop")) closeModalById(e.target.id);
  });

  // Re-acquire wake lock when returning to tab during active transfer
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") updateWakeLock();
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

  // Register Service Worker
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  // ---------- Boot ----------
  async function boot() {
    renderMe();
    renderRecent();

    const params = new URLSearchParams(window.location.search);
    // Capture #hash BEFORE any history.replaceState() strips it!
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    let cleanedUrl = false;

    // Android Web Share Target inbox check
    if (params.get("shared") === "1") {
      const payload = await window.AnDropStorage.getSharedPayload();
      if (payload && ((payload.files && payload.files.length) || payload.text)) {
        const files = (payload.files || []).map((f) => new File([f.blob], f.name, { type: f.type }));
        state.queuedShare = { files, text: payload.text || "" };
      }
      params.delete("shared");
      cleanedUrl = true;
    }

    // iPhone Shortcut URL deep-link share check
    const shareText = params.get("share_text") || "";
    const shareUrl = params.get("share_url") || "";
    if (shareText || shareUrl) {
      state.queuedShare = {
        files: [],
        text: [shareText, shareUrl].filter(Boolean).join("\n"),
      };
      params.delete("share_text");
      params.delete("share_url");
      cleanedUrl = true;
    }

    // Hotspot QR mode (?hotspot=1) — reads optional credentials from URL #fragment (never sent to host!)
    const hsFlag = params.get("hotspot") || params.get("hs");
    const urlSsid = hashParams.get("ssid") || params.get("ssid") || "";
    const urlPass = hashParams.get("pass") ?? params.get("pass") ?? null;
    const urlSec = hashParams.get("sec") || params.get("sec") || "";
    if (urlSsid || urlPass !== null) {
      saveHotspot({
        ssid: urlSsid || state.hotspot.ssid,
        pass: urlPass !== null ? urlPass : state.hotspot.pass,
        security: urlSec || (urlPass === "" ? "nopass" : "WPA"),
      });
      cleanedUrl = true;
    }
    if (hsFlag === "1" || hsFlag === "true") {
      state.hotspotMode = true;
      state.pairStep = "hotspot";
      params.delete("hotspot");
      params.delete("hs");
      cleanedUrl = true;
    }
    params.delete("ssid");
    params.delete("pass");
    params.delete("sec");
    if (cleanedUrl) {
      history.replaceState({}, "", window.location.pathname + (params.toString() ? `?${params}` : ""));
    }

    renderShareBanner();

    const urlRoom = params.get("r") || params.get("room");
    if (urlRoom) {
      startRoom(urlRoom, "joiner", false);
    } else {
      startRoom(generateRoomCode(), "host", false);
    }
  }

  boot();
})();
