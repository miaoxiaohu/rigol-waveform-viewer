// ============================================================
// UNIVERSAL CSV / TSV / TXT WAVEFORM PARSER
// Handles exports from RIGOL, Keysight, Tektronix, Siglent, Saleae,
// Excel, Python/NumPy, MATLAB, etc.
// ============================================================

function isCsvText(buffer, filename) {
  if (filename && /\.(csv|tsv|txt)$/i.test(filename)) return true;
  if (!buffer || buffer.byteLength < 8) return false;
  const u8 = new Uint8Array(buffer, 0, Math.min(512, buffer.byteLength));
  // Reject binary files containing null bytes or excessive non-printable bytes
  let nonPrintable = 0;
  for (let i = 0; i < u8.length; i++) {
    const c = u8[i];
    if (c === 0) return false;
    if (c < 9 || (c > 13 && c < 32)) nonPrintable++;
  }
  if (nonPrintable > u8.length * 0.05) return false;
  const sample = decodeTextBuffer(buffer.slice(0, Math.min(1024, buffer.byteLength)));
  // Exclude VCD files
  if (sample.includes('$timescale') || sample.includes('$var')) return false;
  // Must have at least 2 lines with delimiter-separated numbers
  const lines = sample.split(/\r?\n/).filter(l => l.trim().length > 0);
  return lines.length >= 2 && /[,;\t]/.test(sample);
}

function detectTimeUnitFactor(headerText) {
  const s = (headerText || '').toLowerCase();
  if (/\bns\b|nanosec|\(ns\)|\[ns\]|_ns\b/.test(s)) return 1e-9;
  if (/\b(us|µs|μs)\b|microsec|\((us|µs|μs)\)|\[(us|µs|μs)\]|_us\b/.test(s)) return 1e-6;
  if (/\bms\b|millisec|\(ms\)|\[ms\]|_ms\b/.test(s)) return 1e-3;
  return 1.0; // seconds
}

function extractNameAndUnit(rawHeader, fallbackName) {
  const h = (rawHeader || '').trim().replace(/^["']|["']$/g, '');
  if (!h) return { name: fallbackName, unit: 'V' };
  const m = h.match(/^(.+?)\s*[\(\[]([^)\]]{1,12})[\)\]]\s*$/);
  if (m) {
    return { name: m[1].trim() || fallbackName, unit: m[2].trim() || 'V' };
  }
  const uMatch = h.match(/^(.+?)_(V|mV|A|mA|W|Hz|dB|C)$/i);
  if (uMatch) {
    return { name: uMatch[1].trim() || fallbackName, unit: uMatch[2] };
  }
  return { name: h, unit: 'V' };
}

function parseCsvWaveform(buffer, options = {}) {
  const text = decodeTextBuffer(buffer);
  const rawLines = text.split(/\r?\n/);

  // Extract optional RIGOL/Tek/Keysight metadata from top comment/key-value lines
  let metaSampleInterval = 0;
  let metaModel = null;
  let delimiter = null;

  // Find first numeric data line and preceding header line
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
    let numCount = 0;
    let nonEmpty = 0;
    for (const p of parts) {
      if (p === '') continue;
      nonEmpty++;
      if (Number.isFinite(Number(p))) numCount++;
    }
    return nonEmpty >= 1 && numCount >= Math.max(1, Math.ceil(nonEmpty * 0.7));
  };

  let dataStartLine = -1;
  let headerParts = null;

  for (let i = 0; i < Math.min(rawLines.length, 200); i++) {
    const line = rawLines[i].trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) {
      const rateM = line.match(/sample\s*rate[^0-9]*([0-9.eE+-]+)/i);
      if (rateM) {
        const r = parseFloat(rateM[1]);
        if (r > 0) metaSampleInterval = 1 / r;
      }
      const incM = line.match(/(increment|x_?incr|dt|interval)[^0-9]*([0-9.eE+-]+)/i);
      if (incM) {
        const dt = parseFloat(incM[2]);
        if (dt > 0) metaSampleInterval = dt;
      }
      continue;
    }

    const candDelim = delimiter || detectDelimiter(line);
    const parts = splitLine(line, candDelim);

    // RIGOL CSV special second header row: "X,CH1,CH2,Start,Increment" followed by "Second,Volt,Volt,-0.001,1e-6"
    if (parts.length >= 2 && /increment/i.test(line) && i + 1 < rawLines.length) {
      const nextParts = splitLine(rawLines[i + 1].trim(), candDelim);
      const incIdx = parts.findIndex(p => /^increment$/i.test(p));
      if (incIdx >= 0 && nextParts[incIdx]) {
        const dt = parseFloat(nextParts[incIdx]);
        if (Number.isFinite(dt) && dt > 0) metaSampleInterval = dt;
      }
    }

    if (parts.length >= 2 && /^model/i.test(parts[0]) && parts[1]) {
      metaModel = parts[1];
    }

    if (isNumericRow(parts)) {
      delimiter = candDelim;
      dataStartLine = i;
      break;
    } else {
      // Candidate header line (prefer the last non-empty non-unit line before data)
      if (parts.length >= 1 && !/^(second|volt|amp|s|v|a|ms|us|ns)$/i.test(parts[0])) {
        headerParts = parts;
      }
    }
  }

  if (dataStartLine < 0) throw new Error('CSV/TSV 文件中未找到数值数据行');

  const firstParts = splitLine(rawLines[dataStartLine].trim(), delimiter);
  const nCols = firstParts.length;

  // Decide if column 0 is a time / X axis
  let hasTimeCol = false;
  let timeFactor = 1.0;
  if (nCols >= 2) {
    const h0 = headerParts && headerParts[0] ? headerParts[0] : '';
    if (/^(t|time|time_s|time_ms|time_us|time_ns|x|second|sec|timestamp)/i.test(h0)) {
      hasTimeCol = true;
      timeFactor = detectTimeUnitFactor(h0);
    } else {
      // Check if column 0 is strictly monotonic over the first few rows
      let mono = true;
      let prev = parseFloat(firstParts[0]);
      let checked = 0;
      for (let i = dataStartLine + 1; i < Math.min(rawLines.length, dataStartLine + 12); i++) {
        const l = rawLines[i].trim();
        if (!l) continue;
        const p = splitLine(l, delimiter);
        const v = parseFloat(p[0]);
        if (!Number.isFinite(v) || v <= prev) { mono = false; break; }
        prev = v;
        checked++;
      }
      if (mono && checked >= 3) hasTimeCol = true;
    }
  }

  const chColIndices = [];
  for (let c = hasTimeCol ? 1 : 0; c < nCols; c++) {
    // Skip trailing empty/metadata columns (e.g. RIGOL CSV's Start/Increment columns that are empty on data rows)
    if (firstParts[c] === '' || firstParts[c] === undefined) continue;
    if (headerParts && headerParts[c] && /^(start|increment)$/i.test(headerParts[c])) continue;
    chColIndices.push(c);
  }
  if (chColIndices.length === 0) throw new Error('CSV/TSV 文件中未找到有效的波形数据列');

  // Pre-count approximate valid rows
  const estRows = Math.max(16, rawLines.length - dataStartLine);
  const buffers = chColIndices.map(() => new Float32Array(estRows));
  let rowCount = 0;
  let tFirst = NaN;
  let tSecond = NaN;
  let tLast = NaN;

  for (let i = dataStartLine; i < rawLines.length; i++) {
    const line = rawLines[i].trim();
    if (!line || line.startsWith('#')) continue;
    const parts = splitLine(line, delimiter);
    if (parts.length < chColIndices[0] + 1) continue;

    if (hasTimeCol) {
      const tv = parseFloat(parts[0]);
      if (Number.isFinite(tv)) {
        const tSec = tv * timeFactor;
        if (!Number.isFinite(tFirst)) tFirst = tSec;
        else if (!Number.isFinite(tSecond)) tSecond = tSec;
        tLast = tSec;
      }
    }

    let anyValid = false;
    for (let k = 0; k < chColIndices.length; k++) {
      const rawStr = parts[chColIndices[k]];
      const val = (rawStr === '' || rawStr === undefined) ? NaN : parseFloat(rawStr);
      buffers[k][rowCount] = Number.isFinite(val) ? val : NaN;
      if (Number.isFinite(val)) anyValid = true;
    }
    if (anyValid) rowCount++;
  }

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
