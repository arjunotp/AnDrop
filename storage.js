/* Chunked large-file storage engine (zero dependencies).
 * Tier 1: File System Access API (showSaveFilePicker) — streams directly to disk (Android Chrome / Desktop).
 * Tier 2: IndexedDB chunk staging — flushes every 2 MB to reduce JS RAM usage and support resume after disconnects.
 * Tier 3: In-memory array — fast fallback for small files (< 2 MB) or when IDB is unavailable.
 * Also manages the Android Web Share Target inbox (`share_inbox`).
 */
(function (global) {
  "use strict";

  const DB_NAME = "androp-db";
  const DB_VERSION = 1;
  const CHUNK_STORE = "chunks";
  const SHARE_STORE = "share_inbox";
  const FLUSH_THRESHOLD = 2 * 1024 * 1024; // 2 MB batch flush to IndexedDB

  let dbPromise = null;

  function openDb() {
    if (!global.indexedDB) return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(CHUNK_STORE)) {
            const cs = db.createObjectStore(CHUNK_STORE, { keyPath: "id" });
            cs.createIndex("prefix", "prefix", { unique: false });
          }
          if (!db.objectStoreNames.contains(SHARE_STORE)) {
            db.createObjectStore(SHARE_STORE, { keyPath: "id" });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return dbPromise;
  }

  function idbReq(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function putChunk(prefix, seq, blob) {
    const db = await openDb();
    if (!db) return false;
    try {
      const tx = db.transaction(CHUNK_STORE, "readwrite");
      tx.objectStore(CHUNK_STORE).put({
        id: `${prefix}:${String(seq).padStart(8, "0")}`,
        prefix,
        seq,
        blob,
      });
      await new Promise((res, rej) => {
        tx.oncomplete = res;
        tx.onerror = () => rej(tx.error);
      });
      return true;
    } catch {
      return false;
    }
  }

  async function readChunksByPrefix(prefix) {
    const db = await openDb();
    if (!db) return [];
    const tx = db.transaction(CHUNK_STORE, "readonly");
    const idx = tx.objectStore(CHUNK_STORE).index("prefix");
    const rows = await idbReq(idx.getAll(prefix));
    rows.sort((a, b) => a.seq - b.seq);
    return rows;
  }

  async function clearChunksByPrefix(prefix) {
    const db = await openDb();
    if (!db) return;
    try {
      const tx = db.transaction(CHUNK_STORE, "readwrite");
      const store = tx.objectStore(CHUNK_STORE);
      const idx = store.index("prefix");
      const keys = await idbReq(idx.getAllKeys(prefix));
      for (const k of keys) store.delete(k);
      await new Promise((res) => { tx.oncomplete = res; tx.onerror = res; });
    } catch {}
  }

  // ---- Share Sheet Inbox (populated by sw.js on Android POST ./share-target) ----
  async function getSharedPayload() {
    const db = await openDb();
    if (!db) return null;
    try {
      const tx = db.transaction(SHARE_STORE, "readonly");
      return (await idbReq(tx.objectStore(SHARE_STORE).get("latest"))) || null;
    } catch {
      return null;
    }
  }

  async function clearSharedPayload() {
    const db = await openDb();
    if (!db) return;
    try {
      const tx = db.transaction(SHARE_STORE, "readwrite");
      tx.objectStore(SHARE_STORE).delete("latest");
      await new Promise((res) => { tx.oncomplete = res; tx.onerror = res; });
    } catch {}
  }

  // ---- Chunk Writer ----
  class ChunkWriter {
    /**
     * @param {Object} opts
     * @param {string} opts.transferId
     * @param {number} opts.fileIndex
     * @param {string} opts.name
     * @param {string} opts.mime
     * @param {number} opts.size
     * @param {FileSystemWritableFileStream|null} [opts.writable]
     * @param {boolean} [opts.resume]
     */
    constructor(opts) {
      this.prefix = `${opts.transferId}:${opts.fileIndex}`;
      this.name = opts.name;
      this.mime = opts.mime || "application/octet-stream";
      this.size = opts.size || 0;
      this.writable = opts.writable || null;
      this.resume = Boolean(opts.resume);
      this.mode = this.writable ? "fs" : (this.size >= FLUSH_THRESHOLD && global.indexedDB ? "idb" : "mem");
      this.mem = [];
      this.pending = [];
      this.pendingBytes = 0;
      this.seq = 0;
      this.received = 0;
      this._queue = Promise.resolve();
    }

    async init() {
      if (this.mode === "idb" && this.resume) {
        const rows = await readChunksByPrefix(this.prefix);
        if (rows.length) {
          this.seq = rows[rows.length - 1].seq + 1;
          this.received = rows.reduce((sum, r) => sum + (r.blob?.size || 0), 0);
        }
      } else if (this.mode === "idb") {
        await clearChunksByPrefix(this.prefix);
      }
      return this.received;
    }

    write(arrayBuffer) {
      this.received += arrayBuffer.byteLength;
      if (this.mode === "fs") {
        this._queue = this._queue.then(() => this.writable.write(arrayBuffer));
        return;
      }
      if (this.mode === "idb") {
        this.pending.push(arrayBuffer);
        this.pendingBytes += arrayBuffer.byteLength;
        if (this.pendingBytes >= FLUSH_THRESHOLD) {
          this._flushPending();
        }
        return;
      }
      this.mem.push(arrayBuffer);
    }

    _flushPending() {
      if (!this.pending.length) return;
      const batch = this.pending;
      const seq = this.seq++;
      this.pending = [];
      this.pendingBytes = 0;
      const blob = new Blob(batch, { type: this.mime });
      this._queue = this._queue.then(async () => {
        const ok = await putChunk(this.prefix, seq, blob);
        if (!ok) {
          // Graceful fallback to memory if IDB quota hit
          this.mode = "mem";
          this.mem.push(blob);
        }
      });
    }

    async finalize() {
      if (this.mode === "fs") {
        await this._queue;
        await this.writable.close();
        return { savedDirectly: true, blob: null, file: null, url: null };
      }
      if (this.mode === "idb") {
        this._flushPending();
        await this._queue;
        const rows = await readChunksByPrefix(this.prefix);
        const parts = rows.map((r) => r.blob);
        if (this.mem.length) parts.push(...this.mem);
        const blob = new Blob(parts, { type: this.mime });
        await clearChunksByPrefix(this.prefix);
        const url = URL.createObjectURL(blob);
        const file = new File([blob], this.name, { type: this.mime });
        return { savedDirectly: false, blob, file, url };
      }
      const blob = new Blob(this.mem, { type: this.mime });
      this.mem = [];
      const url = URL.createObjectURL(blob);
      const file = new File([blob], this.name, { type: this.mime });
      return { savedDirectly: false, blob, file, url };
    }

    async pauseForResume() {
      if (this.mode === "idb") {
        this._flushPending();
        await this._queue;
      } else if (this.mode === "fs") {
        await this._queue;
      }
      return this.received;
    }

    async abort() {
      if (this.mode === "fs" && this.writable) {
        try { await this._queue; await this.writable.abort(); } catch {}
      }
      if (this.mode === "idb") {
        await this._queue;
        await clearChunksByPrefix(this.prefix);
      }
      this.mem = [];
      this.pending = [];
    }
  }

  function supportsFileSystemSave() {
    return typeof global.showSaveFilePicker === "function";
  }

  global.AnDropStorage = {
    ChunkWriter,
    supportsFileSystemSave,
    getSharedPayload,
    clearSharedPayload,
    clearChunksByPrefix,
  };
})(window);
