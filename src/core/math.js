// ============================================================
// VIRTUAL MATH CHANNELS (A-B, A+B, A*B, A/B, dA/dt, ∫A dt, Smooth)
// ============================================================

const MATH_OPS = {
  sub:    { label: 'A − B (差分)',      binary: true,  symbol: '-' },
  add:    { label: 'A + B (求和)',      binary: true,  symbol: '+' },
  mul:    { label: 'A × B (乘积/功率)', binary: true,  symbol: '×' },
  div:    { label: 'A ÷ B (比值)',      binary: true,  symbol: '/' },
  diff:   { label: 'dA/dt (微分)',      binary: false, symbol: 'd/dt' },
  integ:  { label: '∫A dt (积分)',      binary: false, symbol: '∫' },
  smooth: { label: '平滑滤波 (MA-9)',    binary: false, symbol: 'MA' },
};

function inferMathUnit(op, unitA, unitB) {
  const ua = (unitA || '').trim();
  const ub = (unitB || '').trim();
  if (op === 'add' || op === 'sub') return ua === ub ? (ua || 'V') : (ua || ub || '');
  if (op === 'mul') {
    if ((ua === 'V' && ub === 'A') || (ua === 'A' && ub === 'V')) return 'W';
    if (ua && ub) return ua === ub ? `${ua}²` : `${ua}·${ub}`;
    return '';
  }
  if (op === 'div') {
    if (ua === 'V' && ub === 'A') return 'Ω';
    if (ua === ub) return '';
    return ua && ub ? `${ua}/${ub}` : '';
  }
  if (op === 'diff') return ua ? `${ua}/s` : '1/s';
  if (op === 'integ') return ua ? `${ua}·s` : 's';
  return ua || 'V';
}

function createMathChannel(wf, config) {
  const op = config.op || 'sub';
  const chA = wf.channels[config.chAIdx];
  const chB = MATH_OPS[op] && MATH_OPS[op].binary ? wf.channels[config.chBIdx] : null;
  if (!chA) throw new Error('请选择通道 A');
  if (MATH_OPS[op].binary && !chB) throw new Error('请选择通道 B');

  const n = wf.nSamples;
  const dt = wf.sampleInterval || 1;
  const out = new Float32Array(n);

  if (op === 'sub') {
    for (let i = 0; i < n; i++) out[i] = getChannelDisplayValue(chA, i) - getChannelDisplayValue(chB, i);
  } else if (op === 'add') {
    for (let i = 0; i < n; i++) out[i] = getChannelDisplayValue(chA, i) + getChannelDisplayValue(chB, i);
  } else if (op === 'mul') {
    for (let i = 0; i < n; i++) out[i] = getChannelDisplayValue(chA, i) * getChannelDisplayValue(chB, i);
  } else if (op === 'div') {
    for (let i = 0; i < n; i++) {
      const b = getChannelDisplayValue(chB, i);
      out[i] = Math.abs(b) > 1e-12 ? (getChannelDisplayValue(chA, i) / b) : NaN;
    }
  } else if (op === 'diff') {
    for (let i = 0; i < n; i++) {
      const iPrev = Math.max(0, i - 1);
      const iNext = Math.min(n - 1, i + 1);
      const span = (iNext - iPrev) * dt;
      out[i] = span > 0 ? (getChannelDisplayValue(chA, iNext) - getChannelDisplayValue(chA, iPrev)) / span : 0;
    }
  } else if (op === 'integ') {
    let acc = 0;
    for (let i = 0; i < n; i++) {
      const v = getChannelDisplayValue(chA, i);
      if (Number.isFinite(v)) acc += v * dt;
      out[i] = acc;
    }
  } else if (op === 'smooth') {
    const half = 4; // 9-point moving average
    for (let i = 0; i < n; i++) {
      let s = 0, c = 0;
      const a = Math.max(0, i - half);
      const b = Math.min(n - 1, i + half);
      for (let j = a; j <= b; j++) {
        const v = getChannelDisplayValue(chA, j);
        if (Number.isFinite(v)) { s += v; c++; }
      }
      out[i] = c > 0 ? s / c : NaN;
    }
  }

  const st = computeStatsFromArray(out);
  const nextChNum = wf.channels.reduce((mx, c) => Math.max(mx, c.chNumber || 0), 0) + 1;
  const defaultName = MATH_OPS[op].binary
    ? `${chA.name}${MATH_OPS[op].symbol}${chB.name}`
    : `${MATH_OPS[op].symbol}(${chA.name})`;
  const unit = (config.unit && config.unit.trim()) || inferMathUnit(op, chA.unit, chB && chB.unit);

  return {
    name: (config.name && config.name.trim()) || defaultName,
    chNumber: nextChNum,
    unit,
    kind: 'analog',
    scale: 1,
    offset: 0,
    samples: out,
    min: st.min,
    max: st.max,
    mean: st.mean,
    std: st.std,
    xIncrement: dt,
    sampleInterval: dt,
    enabled: true,
    isMath: true,
  };
}
