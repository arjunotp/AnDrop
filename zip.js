/* Pure-JS zero-dependency ZIP builder (STORE method, UTF-8 filenames, CRC-32).
 * Bundles multiple received files into a single .zip right in the browser
 * with zero compression lag and full original quality (ideal for iPhone Safari).
 */
(function (global) {
  "use strict";

  const CRC_TABLE = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    CRC_TABLE[i] = c >>> 0;
  }

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function dosDateTime(ts) {
    const d = new Date(ts || Date.now());
    const year = Math.max(1980, d.getFullYear());
    const time =
      ((d.getHours() & 0x1f) << 11) |
      ((d.getMinutes() & 0x3f) << 5) |
      ((Math.floor(d.getSeconds() / 2)) & 0x1f);
    const date =
      (((year - 1980) & 0x7f) << 9) |
      (((d.getMonth() + 1) & 0x0f) << 5) |
      (d.getDate() & 0x1f);
    return { time, date };
  }

  function sanitizeName(name, fallback) {
    let s = String(name || "").replace(/\\/g, "/").split("/").pop() || "";
    s = s.replace(/[\x00-\x1f\x7f]+/g, "").trim();
    if (!s || s === "." || s === "..") return fallback || "file";
    return s;
  }

  function uniqueName(name, used) {
    const safe = sanitizeName(name, "file");
    const lower = safe.toLowerCase();
    if (!used.has(lower)) {
      used.add(lower);
      return safe;
    }
    const dot = safe.lastIndexOf(".");
    const stem = dot > 0 ? safe.slice(0, dot) : safe;
    const ext = dot > 0 ? safe.slice(dot) : "";
    let i = 1;
    while (true) {
      const cand = `${stem} (${i})${ext}`;
      if (!used.has(cand.toLowerCase())) {
        used.add(cand.toLowerCase());
        return cand;
      }
      i++;
    }
  }

  /**
   * Build a ZIP Blob from an array of `{ name, blob | file, lastModified? }`.
   * Note: For each entry, reads bytes incrementally and computes CRC-32.
   */
  async function createZipBlob(entries) {
    const enc = new TextEncoder();
    const parts = [];
    const central = [];
    const used = new Set();
    let offset = 0;

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const fileObj = entry.file || entry.blob;
      if (!fileObj) continue;

      const name = uniqueName(entry.name || fileObj.name || `file_${i + 1}`, used);
      const nameBytes = enc.encode(name);
      const data = new Uint8Array(await fileObj.arrayBuffer());
      const crc = crc32(data);
      const size = data.byteLength;
      const { time, date } = dosDateTime(entry.lastModified || fileObj.lastModified);

      // Local File Header (30 bytes + filename)
      const lh = new Uint8Array(30 + nameBytes.length);
      const lhv = new DataView(lh.buffer);
      lhv.setUint32(0, 0x04034b50, true);
      lhv.setUint16(4, 20, true);          // version needed
      lhv.setUint16(6, 0x0800, true);      // UTF-8 filename
      lhv.setUint16(8, 0, true);           // STORE (no compression)
      lhv.setUint16(10, time, true);
      lhv.setUint16(12, date, true);
      lhv.setUint32(14, crc, true);
      lhv.setUint32(18, size, true);
      lhv.setUint32(22, size, true);
      lhv.setUint16(26, nameBytes.length, true);
      lhv.setUint16(28, 0, true);          // extra length
      lh.set(nameBytes, 30);

      parts.push(lh, data);
      central.push({ nameBytes, crc, size, offset, time, date });
      offset += lh.byteLength + data.byteLength;
    }

    const cdOffset = offset;
    let cdSize = 0;

    for (const c of central) {
      const ch = new Uint8Array(46 + c.nameBytes.length);
      const chv = new DataView(ch.buffer);
      chv.setUint32(0, 0x02014b50, true);
      chv.setUint16(4, 20, true);          // version made by
      chv.setUint16(6, 20, true);          // version needed
      chv.setUint16(8, 0x0800, true);      // UTF-8 filename
      chv.setUint16(10, 0, true);          // STORE
      chv.setUint16(12, c.time, true);
      chv.setUint16(14, c.date, true);
      chv.setUint32(16, c.crc, true);
      chv.setUint32(20, c.size, true);
      chv.setUint32(24, c.size, true);
      chv.setUint16(28, c.nameBytes.length, true);
      chv.setUint16(30, 0, true);          // extra length
      chv.setUint16(32, 0, true);          // comment length
      chv.setUint16(34, 0, true);          // disk start
      chv.setUint16(36, 0, true);          // internal attrs
      chv.setUint32(38, 0, true);          // external attrs
      chv.setUint32(42, c.offset, true);   // local header offset
      ch.set(c.nameBytes, 46);
      parts.push(ch);
      cdSize += ch.byteLength;
    }

    // End of Central Directory (22 bytes)
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, central.length, true);
    ev.setUint16(10, central.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, cdOffset, true);
    ev.setUint16(20, 0, true);
    parts.push(eocd);

    return new Blob(parts, { type: "application/zip" });
  }

  global.AnDropZip = { createZipBlob, crc32 };
})(window);
