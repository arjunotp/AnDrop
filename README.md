# AnDrop — Direct Android ↔ iPhone File Transfer (No PC Needed)

A zero-dependency, **direct phone-to-phone** WebRTC PWA for transferring photos, videos, files, voice notes, and chat between **Android** and **iPhone** with **no PC in between** and **no app store install**.

## One-Time Setup (15 seconds)

Host this static folder **once** on any free `https://` static host (only one is needed):

- **Netlify Drop:** Drag and drop this folder onto [app.netlify.com/drop](https://app.netlify.com/drop) *(sign in free to keep your URL permanent)*
- **Cloudflare Pages:** Create a project → **Upload assets** → drop this folder
- **GitHub Pages:** Push these files to a repo → Settings → Pages → enable on `main`

Open that `https://` link on both phones and tap **Add to Home Screen** — you never need a PC again.

## Features

- **Direct Encrypted WebRTC P2P:** Zero cloud file storage. End-to-end AES-256-GCM encrypted signaling (`broker.emqx.io` + automatic failover to `broker.hivemq.com`).
- **Screen Wake Lock:** Keeps both screens awake automatically during active transfers so phones don't lock and drop WebRTC.
- **One-Tap "Save All (.zip)":** Pure-JS ZIP builder (`zip.js`, STORE + CRC-32 + UTF-8 filenames) bundles multiple received files into a single `.zip` at original quality — great for iPhone Safari.
- **In-App QR Scanner:** Scan the other phone's QR code right inside AnDrop (`BarcodeDetector` where supported, with graceful native Camera app / manual code fallback on browsers without it).
- **Android Share Sheet (`share_target`):** Installing AnDrop on Android Chrome adds it directly to the native **Share** menu (*Gallery → Share → AnDrop*), queueing files/text in IndexedDB for one-tap sending.
- **iPhone Share Sheet & Auto-Hotspot QR Flow:**
  - *Outbound:* Tap **Share / Photos** on any received item to open the native iOS Share Sheet (Save Image/Video straight to Photos).
  - *Inbound:* Use Apple Shortcuts to check Wi-Fi → turn on Personal Hotspot if disconnected → open `https://<your-site>/?hotspot=1` (plus optional `#ssid=NAME&pass=PASS` fragment so your password is never sent to GitHub Pages). AnDrop shows a **Step 1: Wi-Fi Hotspot Join QR** (`WIFI:T:WPA;S:...;P:...;;`) with SSID/password copy buttons, then transitions to **Step 2: AnDrop Pairing QR**.
  - Hotspot details can also be saved once locally inside **Settings → iPhone Personal Hotspot QR** (stored only in `localStorage`).
- **Connection Type Badge + Optional TURN:** Displays **Local Wi-Fi**, **Internet P2P (STUN)**, or **TURN Relay** via `pc.getStats()`, plus an optional custom **TURN Server** setting under the gear icon.
- **Transfer Resume & Auto-Retry:** Automatically rejoins and resumes from the last received byte offset if Wi-Fi briefly drops mid-transfer (up to 4 retries).
- **Chunked Large-File Storage (`storage.js`):**
  - *Tier 1:* Direct-to-disk streaming via `showSaveFilePicker` on supported browsers (Android Chrome / Desktop) for files ≥ 20 MB.
  - *Tier 2:* IndexedDB 2 MB batch staging on iOS Safari & other browsers to reduce RAM usage and preserve chunks for resume.
  - *Tier 3:* Fast in-memory fallback for small files.
- **Sound / Vibration Alerts & Recent Devices:** Gentle Web Audio chime + haptic buzz (toggleable in Settings) and 1-tap reconnect chips for previously paired devices (with simultaneous-join tie-breaking).
- **Voice Notes & Mini Chat:** Inline quick-reply chat bar + `MediaRecorder` voice note recorder (auto-selects `webm/opus` on Android and `mp4/aac` on iPhone) with built-in `<audio>` playback.
- **Offline Manual Pairing:** Exchange Offer/Answer codes directly over Wi-Fi/hotspot with zero internet and zero relay.

## Files

- `index.html`, `styles.css` — Mobile-first PWA UI & adaptive light/dark styling
- `app.js` — WebRTC P2P engine, Wake Lock, QR scanner, voice notes, chat, auto-resume, TURN, alerts
- `signaling.js` — Minimal MQTT 3.1.1-over-WSS client with failover & AES-256-GCM encryption
- `qr.js` — Pure-JS ISO/IEC 18004 QR code SVG generator (Versions 1–10, ECC M)
- `zip.js` — Pure-JS zero-dependency ZIP builder (STORE, CRC-32, UTF-8)
- `storage.js` — Tiered chunked storage engine (File System Access API + IndexedDB + share inbox)
- `manifest.json`, `sw.js`, `icon.svg` — PWA manifest with Android `share_target`, offline cache v2, and icon
