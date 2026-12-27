/* Pure-JS ISO/IEC 18004 QR Code Generator (zero dependencies).
 * Byte mode, Error Correction Level M, Versions 1-10 (up to 213 UTF-8 bytes).
 * Supports crisp SVG rendering for pairing links & WebRTC QR handshakes.
 */
(function (global) {
  "use strict";

  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    let g = [1];
    for (let i = 0; i < degree; i++) {
      const ng = new Array(g.length + 1).fill(0);
      const root = EXP[i];
      for (let j = 0; j < g.length; j++) {
        ng[j] ^= g[j];
        ng[j + 1] ^= gfMul(g[j], root);
      }
      g = ng;
    }
    return g;
  }

  function rsEncode(data, ecCount) {
    const gen = rsGeneratorPoly(ecCount);
    const buf = new Array(data.length + ecCount).fill(0);
    for (let i = 0; i < data.length; i++) buf[i] = data[i];
    for (let i = 0; i < data.length; i++) {
      const coef = buf[i];
      if (coef !== 0) {
        for (let j = 1; j < gen.length; j++) {
          buf[i + j] ^= gfMul(gen[j], coef);
        }
      }
    }
    return buf.slice(data.length);
  }

  // ECC Level M specs for Versions 1-10:
  // groups: array of [numBlocks, dataCodewordsPerBlock]
  const SPECS = {
    1:  { ec: 10, groups: [[1, 16]],          align: [] },
    2:  { ec: 16, groups: [[1, 28]],          align: [6, 18] },
    3:  { ec: 26, groups: [[1, 44]],          align: [6, 22] },
    4:  { ec: 18, groups: [[2, 32]],          align: [6, 26] },
    5:  { ec: 24, groups: [[2, 43]],          align: [6, 30] },
    6:  { ec: 16, groups: [[4, 27]],          align: [6, 34] },
    7:  { ec: 18, groups: [[4, 31]],          align: [6, 22, 38] },
    8:  { ec: 22, groups: [[2, 38], [2, 39]], align: [6, 24, 42] },
    9:  { ec: 22, groups: [[3, 36], [2, 37]], align: [6, 26, 46] },
    10: { ec: 26, groups: [[4, 43], [1, 44]], align: [6, 28, 50] },
  };

  const FORMAT_MASK = 0x5412;
  const ECC_M_BITS = 0b00;

  function totalDataCodewords(spec) {
    return spec.groups.reduce((sum, [n, cw]) => sum + n * cw, 0);
  }

  function selectVersion(byteLen) {
    for (let v = 1; v <= 10; v++) {
      const lenBits = v <= 9 ? 8 : 16;
      const capBytes = Math.floor((totalDataCodewords(SPECS[v]) * 8 - 4 - lenBits) / 8);
      if (byteLen <= capBytes) return v;
    }
    throw new Error(`QR payload too long (${byteLen} bytes; max 213).`);
  }

  function encodeData(payload, version) {
    const spec = SPECS[version];
    const totalCw = totalDataCodewords(spec);
    const lenBits = version <= 9 ? 8 : 16;
    const bits = [];

    const pushBits = (val, n) => {
      for (let i = n - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };

    pushBits(0b0100, 4); // Byte mode
    pushBits(payload.length, lenBits);
    for (let i = 0; i < payload.length; i++) pushBits(payload[i], 8);

    const capBits = totalCw * 8;
    const term = Math.min(4, capBits - bits.length);
    pushBits(0, term);
    while (bits.length % 8 !== 0) bits.push(0);

    const cw = [];
    for (let i = 0; i < bits.length; i += 8) {
      let v = 0;
      for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
      cw.push(v);
    }
    const pads = [0xec, 0x11];
    let p = 0;
    while (cw.length < totalCw) {
      cw.push(pads[p % 2]);
      p++;
    }
    return cw;
  }

  function buildCodewordStream(payload) {
    const version = selectVersion(payload.length);
    const spec = SPECS[version];
    const raw = encodeData(payload, version);

    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    let maxDataLen = 0;
    for (const [count, size] of spec.groups) {
      if (size > maxDataLen) maxDataLen = size;
      for (let i = 0; i < count; i++) {
        const blk = raw.slice(offset, offset + size);
        offset += size;
        dataBlocks.push(blk);
        ecBlocks.push(rsEncode(blk, spec.ec));
      }
    }

    const stream = [];
    for (let i = 0; i < maxDataLen; i++) {
      for (const b of dataBlocks) {
        if (i < b.length) stream.push(b[i]);
      }
    }
    for (let i = 0; i < spec.ec; i++) {
      for (const e of ecBlocks) stream.push(e[i]);
    }
    return { version, stream };
  }

  function formatBits(maskId) {
    const data = (ECC_M_BITS << 3) | maskId;
    let rem = data << 10;
    for (let i = 14; i >= 10; i--) {
      if (rem & (1 << i)) rem ^= 0x537 << (i - 10);
    }
    return ((data << 10) | rem) ^ FORMAT_MASK;
  }

  function versionBits(version) {
    let rem = version << 12;
    for (let i = 17; i >= 12; i--) {
      if (rem & (1 << i)) rem ^= 0x1f25 << (i - 12);
    }
    return (version << 12) | rem;
  }

  function maskCond(maskId, r, c) {
    switch (maskId) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
      default: return false;
    }
  }

  function createBase(version) {
    const size = 17 + 4 * version;
    const mat = Array.from({ length: size }, () => new Uint8Array(size));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

    const setFunc = (r, c, v) => {
      mat[r][c] = v;
      isFunc[r][c] = 1;
    };

    const placeFinder = (top, left) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = top + dr;
          const c = left + dc;
          if (r < 0 || r >= size || c < 0 || c >= size) continue;
          if (dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6) {
            const dark = dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4);
            setFunc(r, c, dark ? 1 : 0);
          } else {
            setFunc(r, c, 0);
          }
        }
      }
    };

    placeFinder(0, 0);
    placeFinder(0, size - 7);
    placeFinder(size - 7, 0);

    const align = SPECS[version].align;
    for (const r0 of align) {
      for (const c0 of align) {
        if ((r0 <= 8 && c0 <= 8) || (r0 <= 8 && c0 >= size - 9) || (r0 >= size - 9 && c0 <= 8)) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
            setFunc(r0 + dr, c0 + dc, dark ? 1 : 0);
          }
        }
      }
    }

    for (let i = 8; i < size - 8; i++) {
      const v = i % 2 === 0 ? 1 : 0;
      if (!isFunc[6][i]) setFunc(6, i, v);
      if (!isFunc[i][6]) setFunc(i, 6, v);
    }

    // Reserve format info
    for (let i = 0; i < 9; i++) {
      if (i !== 6) {
        isFunc[8][i] = 1;
        isFunc[i][8] = 1;
      }
    }
    for (let i = 0; i < 8; i++) isFunc[8][size - 1 - i] = 1;
    for (let i = 0; i < 7; i++) isFunc[size - 1 - i][8] = 1;

    // Version info for V7+
    if (version >= 7) {
      const vb = versionBits(version);
      for (let i = 0; i < 18; i++) {
        const bit = (vb >> i) & 1;
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        setFunc(a, b, bit);
        setFunc(b, a, bit);
      }
    }

    setFunc(size - 8, 8, 1); // Dark module
    return { mat, isFunc, size };
  }

  function writeFormat(mat, size, maskId) {
    const fmt = formatBits(maskId);
    const bit = (i) => (fmt >> i) & 1;
    for (let c = 0; c < 6; c++) mat[8][c] = bit(14 - c);
    mat[8][7] = bit(8);
    mat[8][8] = bit(7);
    mat[7][8] = bit(6);
    for (let r = 0; r < 6; r++) mat[5 - r][8] = bit(5 - r);
    for (let i = 0; i < 7; i++) mat[size - 1 - i][8] = bit(14 - i);
    for (let i = 0; i < 8; i++) mat[8][size - 8 + i] = bit(7 - i);
  }

  function penalty(mat, size) {
    let score = 0;
    const scoreLine = (get) => {
      let val = get(0);
      let run = 1;
      for (let i = 1; i < size; i++) {
        const v = get(i);
        if (v === val) run++;
        else {
          if (run >= 5) score += run - 2;
          val = v;
          run = 1;
        }
      }
      if (run >= 5) score += run - 2;
    };

    for (let r = 0; r < size; r++) scoreLine((c) => mat[r][c]);
    for (let c = 0; c < size; c++) scoreLine((r) => mat[r][c]);

    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const v = mat[r][c];
        if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) score += 3;
      }
    }

    const matchPat = (get, start) => {
      const a = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
      const b = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
      let ma = true, mb = true;
      for (let i = 0; i < 11; i++) {
        const v = get(start + i);
        if (v !== a[i]) ma = false;
        if (v !== b[i]) mb = false;
        if (!ma && !mb) return false;
      }
      return true;
    };
    for (let r = 0; r < size; r++) {
      for (let c = 0; c <= size - 11; c++) {
        if (matchPat((i) => mat[r][i], c)) score += 40;
      }
    }
    for (let c = 0; c < size; c++) {
      for (let r = 0; r <= size - 11; r++) {
        if (matchPat((i) => mat[i][c], r)) score += 40;
      }
    }

    let dark = 0;
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) dark += mat[r][c];
    const pct = (dark * 100) / (size * size);
    const prev5 = Math.floor(pct / 5) * 5;
    const next5 = prev5 + 5;
    score += Math.min(Math.abs(prev5 - 50) / 5, Math.abs(next5 - 50) / 5) * 10;
    return score;
  }

  function makeMatrix(text) {
    const payload = new TextEncoder().encode(text);
    const { version, stream } = buildCodewordStream(payload);
    const { mat, isFunc, size } = createBase(version);

    const bits = [];
    for (const cw of stream) {
      for (let i = 7; i >= 0; i--) bits.push((cw >> i) & 1);
    }

    let bi = 0;
    let upward = true;
    for (let col = size - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (let step = 0; step < size; step++) {
        const r = upward ? size - 1 - step : step;
        for (const c of [col, col - 1]) {
          if (!isFunc[r][c]) {
            mat[r][c] = bi < bits.length ? bits[bi++] : 0;
          }
        }
      }
      upward = !upward;
    }

    let best = null;
    let bestScore = Infinity;
    for (let m = 0; m < 8; m++) {
      const cand = mat.map((row) => new Uint8Array(row));
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (!isFunc[r][c] && maskCond(m, r, c)) cand[r][c] ^= 1;
        }
      }
      writeFormat(cand, size, m);
      const sc = penalty(cand, size);
      if (sc < bestScore) {
        bestScore = sc;
        best = cand;
      }
    }
    return best;
  }

  function renderSvg(text, opts = {}) {
    const border = opts.border ?? 3;
    const dark = opts.dark ?? "#0f172a";
    const light = opts.light ?? "#ffffff";
    const mat = makeMatrix(text);
    const size = mat.length;
    const view = size + border * 2;
    let d = "";
    for (let r = 0; r < size; r++) {
      let c = 0;
      while (c < size) {
        if (mat[r][c]) {
          const start = c;
          while (c < size && mat[r][c]) c++;
          d += `M${start + border},${r + border}h${c - start}v1h-${c - start}z`;
        } else {
          c++;
        }
      }
    }
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${view} ${view}" ` +
      `shape-rendering="crispEdges" role="img" aria-label="QR code">` +
      `<rect width="${view}" height="${view}" fill="${light}"/>` +
      `<path d="${d}" fill="${dark}"/></svg>`
    );
  }

  global.AnDropQR = { makeMatrix, renderSvg, _SPECS: SPECS, _gfMul: gfMul, _EXP: EXP, _createBase: createBase, _FORMAT_MASK: FORMAT_MASK, _maskCond: maskCond, _ECC_M_BITS: ECC_M_BITS };
})(window);
