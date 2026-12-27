# AnDrop — Direct Android ↔ iPhone File Transfer (No PC Needed)

A zero-dependency, **direct phone-to-phone** WebRTC PWA for transferring photos, videos, files, and text between **Android** and **iPhone** with **no PC in between** and **no app store install**.

## One-Time Setup (15 seconds)

Because iPhone Safari and Android Chrome require an `https://` link for WebRTC + PWA install, upload this folder **once** to any free static host (no backend, no build step, no database):

- **Netlify Drop:** Drag and drop this folder onto [app.netlify.com/drop](https://app.netlify.com/drop)
- **Cloudflare Pages:** Create a project → **Upload assets** → drop this folder
- **GitHub Pages:** Push these files to a repo → Settings → Pages → enable on `main`

Bookmark that link (or tap **Share → Add to Home Screen** on iPhone and **Menu → Add to Home screen** on Android). **You never need a PC again.**

## How to Transfer Between Android & iPhone

1. Open AnDrop on **Phone A** — it shows a **QR code** and an **8-character code** (e.g. `K7P4-M2X9`).
2. Scan the QR code with **Phone B's camera** (or open AnDrop on Phone B and type the code).
3. The two phones connect **directly via encrypted WebRTC (`Direct P2P`)** — works on the same Wi-Fi, a phone hotspot, **or even mobile data**.
4. Tap **Photos & Videos**, **Any File**, or **Text / Link** to send.
5. On the receiving phone, tap **Accept & Receive**, then tap **Save** (or **Save to Photos / Share** on iPhone/Android to save straight into your Photo Library!).

## Privacy & Architecture

- **No PC, no custom server, no cloud file storage.**
- **Zero third-party JS libraries or CDNs** — pure HTML, CSS, and vanilla JS.
- **End-to-end encrypted signaling:** [signaling.js](signaling.js) uses public MQTT-over-WSS relays (`broker.emqx.io` with automatic failover to `broker.hivemq.com`) solely to exchange WebRTC handshake packets. Both the MQTT topic and payload are derived from your room code using **SHA-256 + AES-256-GCM** (WebCrypto), so the relay cannot read your handshake.
- **Direct encrypted transfer:** As soon as the `RTCDataChannel` opens, the signaling socket closes immediately. All files and text flow **directly phone-to-phone** encrypted by WebRTC DTLS/SCTP (32 KB chunks with backpressure for iOS Safari + Android Chrome stability).
- **No internet? Offline Manual Pairing:** Both phones on the same Wi-Fi/hotspot can tap **No internet? Use Offline Manual Pairing** to exchange Offer/Answer codes directly with zero signaling relay and zero internet.

## Files

- `index.html` — Mobile-first PWA UI
- `styles.css` — Adaptive light/dark responsive styles
- `app.js` — WebRTC P2P engine, chunked file transfer, thumbnails, offline handshake
- `signaling.js` — Minimal MQTT 3.1.1 over WSS client with failover & AES-256-GCM encryption
- `qr.js` — Pure-JS ISO/IEC 18004 QR code SVG generator (Versions 1–10, ECC M)
- `manifest.json`, `sw.js`, `icon.svg` — PWA manifest, offline app-shell cache, and icon

## Limitations to Know

- **Very large files (multi-GB) on mobile browsers:** Because received files are assembled in browser memory as a `Blob` before saving, transfers up to a few hundred MB work smoothly on modern phones; 4K multi-GB videos may hit iOS Safari tab memory limits.
- **Strict carrier/corporate NATs:** On the same Wi-Fi or mobile hotspot, phones connect directly over LAN. Across two separate cellular networks with symmetric NAT, a TURN relay would be required for guaranteed traversal.
