// ============================================================
// VCD (Value Change Dump, IEEE 1364) DIGITAL WAVEFORM PARSER (.vcd)
// Parses $timescale, $var, $dumpvars, #timestamps, scalar & vector changes
// and resamples onto a uniform time grid for synchronized multi-channel viewing.
// ============================================================

function isVcdFile(buffer, filename) {
  if (filename && /\.vcd$/i.test(filename)) return true;
  if (!buffer || buffer.byteLength < 20) return false;
  const head = decodeTextBuffer(buffer.slice(0, Math.min(2048, buffer.byteLength)));
  return head.includes('$var') && (head.includes('$enddefinitions') || head.includes('$timescale'));
}

function parseVcdTimescale(str) {
  const m = (str || '').match(/(\d+(?:\.\d+)?)\s*(fs|ps|ns|us|ms|s)/i);
  if (!m) return 1e-9;
  const num = parseFloat(m[1]);
  const map = { fs: 1e-15, ps: 1e-12, ns: 1e-9, us: 1e-6, ms: 1e-3, s: 1 };
  return num * (map[m[2].toLowerCase()] || 1e-9);
}

function parseVcdFile(buffer) {
  const text = decodeTextBuffer(buffer);
  const lines = text.split(/\r?\n/);

  let timescaleSec = 1e-9;
  let version = null;
  let date = null;
  const signals = []; // { id, name, width, events: [{ t, v }] }
  const idMap = new Map();
  const scopeStack = [];

  let i = 0;
  let inDefs = true;

  // Header parsing
  while (i < lines.length && inDefs) {
    const line = lines[i].trim();
    i++;
    if (!line) continue;

    if (line.startsWith('$timescale')) {
      let block = line.replace('$timescale', '');
      while (!block.includes('$end') && i < lines.length) {
        block += ' ' + lines[i++];
      }
      timescaleSec = parseVcdTimescale(block.replace('$end', ''));
    } else if (line.startsWith('$date')) {
      let block = line.replace('$date', '');
      while (!block.includes('$end') && i < lines.length) block += ' ' + lines[i++];
      date = block.replace('$end', '').trim() || null;
    } else if (line.startsWith('$version')) {
      let block = line.replace('$version', '');
      while (!block.includes('$end') && i < lines.length) block += ' ' + lines[i++];
      version = block.replace('$end', '').trim() || null;
    } else if (line.startsWith('$scope')) {
      const parts = line.split(/\s+/);
      if (parts[2]) scopeStack.push(parts[2]);
    } else if (line.startsWith('$upscope')) {
      scopeStack.pop();
    } else if (line.startsWith('$var')) {
      // $var wire 1 ! clk $end
      const parts = line.split(/\s+/);
      if (parts.length >= 5) {
        const width = parseInt(parts[2], 10) || 1;
        const id = parts[3];
        const rawName = parts[4];
        const fullName = scopeStack.length ? `${scopeStack[scopeStack.length - 1]}.${rawName}` : rawName;
        if (!idMap.has(id) && signals.length < 32) {
          const sig = { id, name: fullName, width, events: [] };
          signals.push(sig);
          idMap.set(id, sig);
        }
      }
    } else if (line.includes('$enddefinitions')) {
      inDefs = false;
    }
  }

  if (signals.length === 0) throw new Error('VCD 文件中未找到信号定义 ($var)');

  // Value change section
  let curT = 0;
  let maxT = 0;
  let minStep = Infinity;
  let prevT = null;

  for (; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('$')) continue;

    if (line[0] === '#') {
      const t = parseInt(line.slice(1), 10);
      if (Number.isFinite(t)) {
        if (prevT !== null && t > prevT && (t - prevT) < minStep) {
          minStep = t - prevT;
        }
        prevT = t;
        curT = t;
        if (t > maxT) maxT = t;
      }
      continue;
    }

    const c0 = line[0];
    if (c0 === '0' || c0 === '1' || c0 === 'x' || c0 === 'X' || c0 === 'z' || c0 === 'Z') {
      const id = line.slice(1).trim();
      const sig = idMap.get(id);
      if (sig) {
        const val = c0 === '1' ? 1 : (c0 === '0' ? 0 : NaN);
        sig.events.push({ t: curT, v: val });
      }
    } else if (c0 === 'b' || c0 === 'B') {
      const sp = line.indexOf(' ');
      if (sp > 1) {
        const bits = line.slice(1, sp);
        const id = line.slice(sp + 1).trim();
        const sig = idMap.get(id);
        if (sig) {
          const val = /^[01]+$/.test(bits) ? parseInt(bits, 2) : NaN;
          sig.events.push({ t: curT, v: val });
        }
      }
    } else if (c0 === 'r' || c0 === 'R') {
      const sp = line.indexOf(' ');
      if (sp > 1) {
        const val = parseFloat(line.slice(1, sp));
        const id = line.slice(sp + 1).trim();
        const sig = idMap.get(id);
        if (sig) sig.events.push({ t: curT, v: Number.isFinite(val) ? val : NaN });
      }
    }
  }

  // Choose a uniform resampling step so total samples stay bounded (<= 200,000 pts/ch)
  const MAX_POINTS = 200000;
  let stepTicks = Number.isFinite(minStep) && minStep > 0 ? minStep : 1;
  if (maxT <= 0) maxT = 100;
  let nSamples = Math.floor(maxT / stepTicks) + 1;
  if (nSamples > MAX_POINTS) {
    stepTicks = maxT / (MAX_POINTS - 1);
    nSamples = MAX_POINTS;
  } else if (nSamples < 64) {
    stepTicks = maxT / 63;
    nSamples = 64;
  }

  const sampleInterval = stepTicks * timescaleSec;
  const channels = signals.map((sig, idx) => {
    const samples = new Float32Array(nSamples);
    let evIdx = 0;
    let curVal = sig.events.length ? sig.events[0].v : 0;
    for (let s = 0; s < nSamples; s++) {
      const tTick = s * stepTicks;
      while (evIdx < sig.events.length && sig.events[evIdx].t <= tTick) {
        curVal = sig.events[evIdx].v;
        evIdx++;
      }
      samples[s] = curVal;
    }
    const st = computeStatsFromArray(samples);
    return {
      name: sig.name,
      chNumber: idx + 1,
      unit: sig.width === 1 ? 'logic' : 'val',
      kind: 'digital',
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

  return normalizeWaveform({
    format: { name: 'VCD', desc: 'IEEE 1364 数字逻辑波形 (.vcd)' },
    parserId: 'vcd',
    model: version || 'Logic / VCD',
    serial: null,
    date,
    time: null,
    fileSize: buffer.byteLength,
    sampleInterval,
    supportsBinaryCrop: false,
    supportsOutlierFilter: false,
    channels,
  });
}
