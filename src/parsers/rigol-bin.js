// ============================================================
// RIGOL BINARY PARSER (.bin: RG01 / RG02 / RG03)
// ============================================================

const RIGOL_FORMATS = {
  'RG01': { name: 'RG01', desc: 'RIGOL DS1000Z / MSO5000 / DS7000' },
  'RG03': { name: 'RG03', desc: 'RIGOL DHO800 / DHO1000' },
  'RG02': { name: 'RG02', desc: 'RIGOL DS8000 / MSO8000' },
};

const FILE_HDR_SIZE = 128; // legacy fallback path only
const CH_HDR_SIZE = 140;   // legacy fallback path only

const FILE_HDR_CANDIDATES = [16, 8, 12, 20, 24, 28, 32, 48, 64, 104, 128];
const LABEL_SCAN_FROM = 32;
const MAX_FIELD = 16;

function readLabel(u8, off) {
  let len = 0;
  while (len < MAX_FIELD && off + len < u8.length && u8[off + len] !== 0) len++;
  if (len === 0 || len > MAX_FIELD - 1) return null;
  for (let i = 0; i < len; i++) {
    const c = u8[off + i];
    if (c < 0x21 || c > 0x7E) return null;
    const ch = String.fromCharCode(c);
    if (ch === ':' || ch === '/' || ch === '\\') return null;
  }
  return u8.slice(off, off + len);
}

function labelCandidates(u8, blockStart, chHdr) {
  const out = [];
  for (let off = blockStart + LABEL_SCAN_FROM; off <= blockStart + chHdr - 1; off += 4) {
    const bytes = readLabel(u8, off);
    if (bytes) out.push({ off, len: bytes.length });
  }
  return out;
}

function cleanliness(buffer, dataStart, samples) {
  const n = Math.min(samples, Math.floor((buffer.byteLength - dataStart) / 4));
  if (n < 16) return -1;
  const view = new Float32Array(buffer, dataStart, n);
  let good = 0;
  for (let i = 0; i < n; i++) {
    const v = view[i];
    if (Number.isFinite(v) && Math.abs(v) > 1e-30 && Math.abs(v) < 1e7) good++;
  }
  return good / n;
}

function locateChannelBlocks(buffer, nWaveforms, nPoints) {
  if (!Number.isInteger(nWaveforms) || nWaveforms < 1 || nWaveforms > 16) return null;
  if (!Number.isInteger(nPoints) || nPoints < 64 || nPoints > (1 << 28)) return null;

  const u8 = new Uint8Array(buffer);
  const dataBytes = nPoints * 4;
  const labelled = [];
  let bestPlain = null;

  for (const fileHdr of FILE_HDR_CANDIDATES) {
    if (fileHdr % 4 !== 0) continue;
    const total = buffer.byteLength - fileHdr;
    if (total <= 0 || total % nWaveforms !== 0) continue;
    const stride = total / nWaveforms;
    const chHdr = stride - dataBytes;
    if (chHdr < 32 || chHdr > 4096) continue;
    if (chHdr % 4 !== 0 || stride % 4 !== 0) continue;

    let ok = true;
    for (let k = 0; k < nWaveforms; k++) {
      const ds = fileHdr + k * stride + chHdr;
      if (ds < 0 || ds + dataBytes > buffer.byteLength) { ok = false; break; }
    }
    if (!ok) continue;

    const perCh = [];
    let score = 0;
    for (let k = 0; k < nWaveforms; k++) {
      const bs = fileHdr + k * stride;
      perCh.push(labelCandidates(u8, bs, chHdr));
      score += cleanliness(buffer, bs + chHdr, 20000);
    }

    const common = new Set(perCh[0].map(c => c.off - fileHdr));
    for (let k = 1; k < nWaveforms; k++) {
      const rel = new Set(perCh[k].map(c => c.off - (fileHdr + k * stride)));
      for (const v of Array.from(common)) if (!rel.has(v)) common.delete(v);
    }
    const labelRel = common.size ? Math.max(...common) : null;

    const build = (rel) => {
      const metas = [];
      for (let k = 0; k < nWaveforms; k++) {
        const bs = fileHdr + k * stride;
        let name = null;
        if (rel !== null) {
          const b = readLabel(u8, bs + rel);
          if (b) name = String.fromCharCode.apply(null, b);
        } else if (perCh[k].length) {
          const pick = perCh[k][perCh[k].length - 1];
          const b = readLabel(u8, pick.off);
          if (b) name = String.fromCharCode.apply(null, b);
        }
        metas.push({
          name: name || ('CH' + (k + 1)),
          chNumber: k + 1,
          dataStart: bs + chHdr,
        });
      }
      return { fileHdrSize: fileHdr, chHdrSize: chHdr, stride, labelRel, channels: metas };
    };

    if (labelRel !== null) {
      labelled.push({ r: build(labelRel), score });
    } else if (!bestPlain || score > bestPlain.score) {
      bestPlain = { r: build(null), score };
    }
  }

  if (labelled.length) {
    labelled.sort((a, b) => b.score - a.score);
    return labelled[0].r;
  }
  return bestPlain ? bestPlain.r : null;
}

function isRigolBin(buffer) {
  if (!buffer || buffer.byteLength < 24) return false;
  const u8 = new Uint8Array(buffer, 0, 4);
  const cookie = String.fromCharCode(u8[0], u8[1], u8[2], u8[3]);
  return Boolean(RIGOL_FORMATS[cookie]);
}

function parseRigolBin(buffer, options = {}) {
  const maxAbsVolt = (options && options.maxAbsVolt !== undefined) ? options.maxAbsVolt : 100;
  if (buffer.byteLength < 24) throw new Error('文件过小，无法解析');
  const dv = new DataView(buffer);
  const u8 = new Uint8Array(buffer);

  const cookie = String.fromCharCode(u8[0], u8[1], u8[2], u8[3]);
  const fmt = RIGOL_FORMATS[cookie];
  if (!fmt) throw new Error('不是 RIGOL 二进制文件（文件标识：' + cookie + '）');

  const declaredSize = dv.getUint32(4, true);
  const nWaveforms = dv.getUint32(0x0C, true);
  const chHdrField = dv.getUint32(0x10, true);
  const nPoints = dv.getUint32(0x1C, true);

  let xIncrement = 0;
  if (0x38 <= buffer.byteLength) {
    const xv = dv.getFloat64(0x30, true);
    if (xv > 1e-15 && xv < 1 && Number.isFinite(xv)) {
      xIncrement = xv;
    }
  }
  if (xIncrement <= 0) xIncrement = 1.0;

  let model = null, serial = null, date = null, time = null;
  const headerBytes = u8.slice(0, Math.min(256, u8.length));
  const headerStr = String.fromCharCode.apply(null, headerBytes);
  const m = headerStr.match(/([A-Z]{2,5}\d{3,4}):([A-Z][A-Z0-9]+)/);
  if (m) { model = m[1]; serial = m[2]; }
  const dMatch = headerStr.match(/(\d{4}-\d+-\d+)/);
  if (dMatch) date = dMatch[1];
  const tMatch = headerStr.match(/(\d+:\d+:\d+)/);
  if (tMatch) time = tMatch[1];

  let channels = [];
  let perChHdr = CH_HDR_SIZE;
  const layout = locateChannelBlocks(buffer, nWaveforms, nPoints);

  if (layout) {
    perChHdr = layout.chHdrSize;
    for (let k = 0; k < layout.channels.length; k++) {
      const meta = layout.channels[k];
      const view = new Float32Array(buffer, meta.dataStart, nPoints);
      const clean = clipOutliers(view, maxAbsVolt);
      channels.push({
        name: meta.name,
        chNumber: meta.chNumber,
        unit: 'V',
        kind: 'analog',
        scale: 1,
        offset: 0,
        samples: clean.values,
        originalCount: clean.originalCount,
        nOutliers: clean.nOutliers,
        min: clean.min,
        max: clean.max,
        mean: clean.mean,
        std: clean.std,
        xIncrement: xIncrement,
        sampleInterval: xIncrement,
        enabled: true,
        rawBlockStart: layout.fileHdrSize + k * layout.stride,
        rawChHdrSize: layout.chHdrSize,
        rawDataStart: meta.dataStart,
      });
    }
  } else {
    const fileHdrSize = FILE_HDR_SIZE;
    perChHdr = chHdrField || CH_HDR_SIZE;
    const searchLimit = Math.min(buffer.byteLength, fileHdrSize + (perChHdr + nPoints * 4 + 256) * nWaveforms);

    const findOffsets = [];
    for (let i = fileHdrSize; i < searchLimit - 4; i++) {
      if (u8[i] === 0x43 && u8[i + 1] === 0x48 && u8[i + 3] === 0x00 &&
          u8[i + 2] >= 0x31 && u8[i + 2] <= 0x34) {
        findOffsets.push({ ch: u8[i + 2] - 0x31 + 1, headerStart: i });
      }
    }

    for (let i = 0; i < findOffsets.length; i++) {
      const { ch, headerStart } = findOffsets[i];
      const dataStart = headerStart + perChHdr;
      const dataEnd = dataStart + nPoints * 4;
      const safeEnd = Math.min(dataEnd, buffer.byteLength);
      const nAvail = Math.floor((safeEnd - dataStart) / 4);
      if (nAvail <= 0) continue;

      const view = new Float32Array(buffer, dataStart, nAvail);
      const clean = clipOutliers(view, maxAbsVolt);

      channels.push({
        name: 'CH' + ch,
        chNumber: ch,
        unit: 'V',
        kind: 'analog',
        scale: 1,
        offset: 0,
        samples: clean.values,
        originalCount: clean.originalCount,
        nOutliers: clean.nOutliers,
        min: clean.min,
        max: clean.max,
        mean: clean.mean,
        std: clean.std,
        xIncrement: xIncrement,
        sampleInterval: xIncrement,
        enabled: true,
        rawBlockStart: headerStart,
        rawChHdrSize: perChHdr,
        rawDataStart: dataStart,
      });
    }
  }

  return normalizeWaveform({
    format: fmt,
    parserId: 'rigol-bin',
    model, serial, date, time,
    fileSize: buffer.byteLength,
    declaredSize,
    fileHdrSize: layout ? layout.fileHdrSize : FILE_HDR_SIZE,
    chHdrSize: perChHdr,
    nPoints,
    sampleInterval: xIncrement,
    supportsBinaryCrop: true,
    supportsOutlierFilter: true,
    channels,
  });
}
