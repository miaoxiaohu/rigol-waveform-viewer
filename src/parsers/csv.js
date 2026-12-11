// ============================================================
// UNIVERSAL STREAMING CSV / TSV / TXT WAVEFORM PARSER
// Decodes in 1 MB chunks with growable Float32Array buffers to avoid
// text.split() memory spikes on 100 MB+ oscilloscope CSV captures.
// ============================================================

function isCsvText(buffer, filename) {
  if (filename && /\.(csv|tsv|txt)$/i.test(filename)) return true;
  if (!buffer || buffer.byteLength < 8) return false;
  const u8 = new Uint8Array(buffer, 0, Math.min(512, buffer.byteLength));
  let nonPrintable = 0;
  for (let i = 0; i < u8.length; i++) {
    const c = u8[i];
    if (c === 0) return false;
    if (c < 9 || (c > 13 && c < 32)) nonPrintable++;
  }
  if (nonPrintable > u8.length * 0.05) return false;
  const sample = decodeTextBuffer(buffer.slice(0, Math.min(1024, buffer.byteLength)));
  if (sample.includes('$timescale') || sample.includes('$var')) return false;
  const lines = sample.split(/\r?\n/).filter(l => l.trim().length > 0);
  return lines.length >= 2 && /[,;\t]/.test(sample);
}

function detectTimeUnitFactor(headerText) {
  const s = (headerText || '').toLowerCase();
  if (/\bns\b|nanosec|\(ns\)|\[ns\]|_ns\b/.test(s)) return 1e-9;
  if (/\b(us|µs|μs)\b|microsec|\((us|µs|μs)\)|\[(us|µs|μs)\]|_us\b/.test(s)) return 1e-6;
  if (/\bms\b|millisec|\(ms\)|\[ms\]|_ms\b/.test(s)) return 1e-3;
  return 1.0;
}

function extractNameAndUnit(rawHeader, fallbackName) {
  const h = (rawHeader || '').trim().replace(/^["']|["']$/g, '');
  if (!h) return { name: fallbackName, unit: 'V' };
  const m = h.match(/^(.+?)\s*[\(\[]([^)\]]{1,12})[\)\]]\s*$/);
  if (m) return { name: m[1].trim() || fallbackName, unit: m[2].trim() || 'V' };
  const uMatch = h.match(/^(.+?)_(V|mV|A|mA|W|Hz|dB|C)$/i);
  if (uMatch) return { name: uMatch[1].trim() || fallbackName, unit: uMatch[2] };
  return { name: h, unit: 'V' };
}

function parseCsvWaveform(buffer, options = {}) {
  const u8 = new Uint8Array(buffer);
  let byteOffset = (u8.length >= 3 && u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF) ? 3 : 0;

  const splitLine = (line, delim) => {
    if (delim === 'ws') return line.trim().split(/\s+/);
    return line.split(delim).map(s => s.trim().replace(/^["']|["']$/g, ''));
  };
  const detectDelimiter = (line) => {
    if (line.includes('\t')) return '\t';
    if (line.includes(',')) return ',';
    if (line.includes(';')) return ';';
    return 'ws';
  };
  const isNumericRow = (parts) => {
    if (parts.length < 1) return false;
    let numCount = 0, nonEmpty = 0;
    for (const p of parts) {
      if (p === '') continue;
      nonEmpty++;
      if (Number.isFinite(Number(p))) numCount++;
    }
    return nonEmpty >= 1 && numCount >= Math.max(1, Math.ceil(nonEmpty * 0.7));
  };

  // Pass 1: inspect first 32 KB to detect header, delimiter, columns & metadata
  const probeBytes = u8.subarray(byteOffset, Math.min(u8.length, byteOffset + 32768));
  const probeText = decodeTextBuffer(probeBytes.buffer.slice(probeBytes.byteOffset, probeBytes.byteOffset + probeBytes.byteLength));
  const probeLines = probeText.split(/\r?\n/);

  let metaSampleInterval = 0;
  let metaModel = null;
  let delimiter = null;
  let headerParts = null;
  let dataStartLine = -1;

  for (let i = 0; i < Math.min(probeLines.length, 200); i++) {
    const line = probeLines[i].trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) {
      const rateM = line.match(/sample\s*rate[^0-9]*([0-9.eE+-]+)/i);
      if (rateM) { const r = parseFloat(rateM[1]); if (r > 0) metaSampleInterval = 1 / r; }
      const incM = line.match(/(increment|x_?incr|dt|interval)[^0-9]*([0-9.eE+-]+)/i);
      if (incM) { const dt = parseFloat(incM[2]); if (dt > 0) metaSampleInterval = dt; }
      continue;
    }
    const candDelim = delimiter || detectDelimiter(line);
    const parts = splitLine(line, candDelim);

    if (parts.length >= 2 && /increment/i.test(line) && i + 1 < probeLines.length) {
      const nextParts = splitLine(probeLines[i + 1].trim(), candDelim);
      const incIdx = parts.findIndex(p => /^increment$/i.test(p));
      if (incIdx >= 0 && nextParts[incIdx]) {
        const dt = parseFloat(nextParts[incIdx]);
        if (Number.isFinite(dt) && dt > 0) metaSampleInterval = dt;
      }
    }
    if (parts.length >= 2 && /^model/i.test(parts[0]) && parts[1]) metaModel = parts[1];

    if (isNumericRow(parts)) {
      delimiter = candDelim;
      dataStartLine = i;
      break;
    } else if (parts.length >= 1 && !/^(second|volt|amp|s|v|a|ms|us|ns)$/i.test(parts[0])) {
      headerParts = parts;
    }
  }

  if (dataStartLine < 0) throw new Error('CSV/TSV 文件中未找到数值数据行');

  const firstParts = splitLine(probeLines[dataStartLine].trim(), delimiter);
  const nCols = firstParts.length;

  let hasTimeCol = false;
  let timeFactor = 1.0;
  if (nCols >= 2) {
    const h0 = headerParts && headerParts[0] ? headerParts[0] : '';
    if (/^(t|time|time_s|time_ms|time_us|time_ns|x|second|sec|timestamp)/i.test(h0)) {
      hasTimeCol = true;
      timeFactor = detectTimeUnitFactor(h0);
    } else {
      let mono = true, prev = parseFloat(firstParts[0]), checked = 0;
      for (let i = dataStartLine + 1; i < Math.min(probeLines.length, dataStartLine + 12); i++) {
        const l = probeLines[i].trim();
        if (!l) continue;
        const v = parseFloat(splitLine(l, delimiter)[0]);
        if (!Number.isFinite(v) || v <= prev) { mono = false; break; }
        prev = v; checked++;
      }
      if (mono && checked >= 3) hasTimeCol = true;
    }
  }

  const chColIndices = [];
  for (let c = hasTimeCol ? 1 : 0; c < nCols; c++) {
    if (firstParts[c] === '' || firstParts[c] === undefined) continue;
    if (headerParts && headerParts[c] && /^(start|increment)$/i.test(headerParts[c])) continue;
    chColIndices.push(c);
  }
  if (chColIndices.length === 0) throw new Error('CSV/TSV 文件中未找到有效的波形数据列');

  // Pass 2: streaming chunked UTF-8 decode + growable Float32Array
  let capacity = Math.max(1024, Math.min(2000000, Math.ceil(buffer.byteLength / Math.max(12, nCols * 7))));
  let buffers = chColIndices.map(() => new Float32Array(capacity));
  let rowCount = 0;
  let lineIndex = 0;
  let tFirst = NaN, tSecond = NaN, tLast = NaN;

  const ensureCapacity = () => {
    if (rowCount < capacity) return;
    capacity = Math.floor(capacity * 1.6) + 1024;
    buffers = buffers.map(old => {
      const next = new Float32Array(capacity);
      next.set(old);
      return next;
    });
  };

  const processLine = (rawLine) => {
    const idx = lineIndex++;
    if (idx < dataStartLine) return;
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) return;
    const parts = splitLine(line, delimiter);
    if (parts.length < chColIndices[0] + 1) return;

    if (hasTimeCol) {
      const tv = parseFloat(parts[0]);
      if (Number.isFinite(tv)) {
        const tSec = tv * timeFactor;
        if (!Number.isFinite(tFirst)) tFirst = tSec;
        else if (!Number.isFinite(tSecond)) tSecond = tSec;
        tLast = tSec;
      }
    }

    ensureCapacity();
    let anyValid = false;
    for (let k = 0; k < chColIndices.length; k++) {
      const rawStr = parts[chColIndices[k]];
      const val = (rawStr === '' || rawStr === undefined) ? NaN : parseFloat(rawStr);
      buffers[k][rowCount] = Number.isFinite(val) ? val : NaN;
      if (Number.isFinite(val)) anyValid = true;
    }
    if (anyValid) rowCount++;
  };

  const CHUNK_SIZE = 1024 * 1024; // 1 MB chunks
  const decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8', { fatal: false }) : null;
  let carry = '';

  for (let pos = byteOffset; pos < u8.length; pos += CHUNK_SIZE) {
    const end = Math.min(u8.length, pos + CHUNK_SIZE);
    const slice = u8.subarray(pos, end);
    const chunkStr = decoder
      ? decoder.decode(slice, { stream: end < u8.length })
      : String.fromCharCode.apply(null, slice);
    const combined = carry + chunkStr;
    let start = 0;
    for (let p = 0; p < combined.length; p++) {
      if (combined.charCodeAt(p) === 10) {
        processLine(combined.slice(start, p));
        start = p + 1;
      }
    }
    carry = combined.slice(start);
  }
  if (carry.length > 0) processLine(carry);

  if (rowCount < 2) throw new Error('CSV/TSV 有效采样点数不足（至少需要 2 点）');

  let sampleInterval = metaSampleInterval;
  if (!(sampleInterval > 0) && hasTimeCol && Number.isFinite(tFirst) && Number.isFinite(tLast) && rowCount > 1) {
    const avgDt = (tLast - tFirst) / (rowCount - 1);
    if (Number.isFinite(avgDt) && avgDt > 0) sampleInterval = avgDt;
    else if (Number.isFinite(tSecond) && tSecond > tFirst) sampleInterval = tSecond - tFirst;
  }
  if (!(sampleInterval > 0)) {
    sampleInterval = (options && options.sampleRate > 0) ? (1 / options.sampleRate) : 1e-3;
  }

  const channels = chColIndices.map((colIdx, k) => {
    const samples = buffers[k].subarray(0, rowCount);
    const meta = extractNameAndUnit(headerParts && headerParts[colIdx], 'CH' + (k + 1));
    const st = computeStatsFromArray(samples);
    return {
      name: meta.name,
      chNumber: k + 1,
      unit: meta.unit,
      kind: 'analog',
      scale: 1,
      offset: 0,
      samples,
      min: st.min,
      max: st.max,
      mean: st.mean,
      std: st.std,
      xIncrement: sampleInterval,
      sampleInterval,
      enabled: true,
    };
  });

  const delimName = delimiter === '\t' ? 'TSV' : (delimiter === ';' ? 'CSV(;)' : 'CSV');
  return normalizeWaveform({
    format: { name: delimName, desc: '通用文本表格波形 (' + delimName + ')' },
    parserId: 'csv',
    model: metaModel || 'CSV/TSV',
    serial: null,
    date: null,
    time: null,
    fileSize: buffer.byteLength,
    sampleInterval,
    tOrigin: Number.isFinite(tFirst) ? tFirst : 0,
    supportsBinaryCrop: false,
    supportsOutlierFilter: false,
    channels,
  });
}
