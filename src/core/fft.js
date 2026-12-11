// ============================================================
// PURE-JS RADIX-2 COOLEY-TUKEY FFT (WINDOW-SCOPED SPECTRUM)
// ============================================================

function computeWindowFFT(samples, startIdx, endIdx, sampleRate, options = {}) {
  const windowType = options.window || 'hann';
  const maxN = options.maxN || 16384;
  const scale = Number.isFinite(options.scale) ? options.scale : 1;
  const offset = Number.isFinite(options.offset) ? options.offset : 0;

  const avail = Math.max(0, Math.min(samples.length, endIdx) - Math.max(0, startIdx));
  if (avail < 16 || !(sampleRate > 0)) return null;

  // Largest power of 2 <= min(avail, maxN)
  let N = 1;
  while ((N << 1) <= avail && (N << 1) <= maxN) N <<= 1;
  if (N < 16) return null;

  // Decimate evenly if avail > N so the FFT spans the entire visible window
  const stride = avail / N;
  const effectiveSampleRate = sampleRate / stride;

  const re = new Float64Array(N);
  const im = new Float64Array(N);

  // First pass: collect values and remove DC mean (for cleaner AC spectrum)
  let mean = 0;
  let valid = 0;
  for (let i = 0; i < N; i++) {
    const idx = startIdx + Math.min(avail - 1, Math.floor(i * stride));
    const raw = samples[idx];
    const v = Number.isFinite(raw) ? (raw * scale + offset) : 0;
    re[i] = v;
    if (Number.isFinite(raw)) { mean += v; valid++; }
  }
  if (valid > 0) mean /= valid;

  // Apply window function + coherent gain compensation
  let winSum = 0;
  for (let i = 0; i < N; i++) {
    let w = 1.0;
    const x = (2 * Math.PI * i) / (N - 1);
    if (windowType === 'hann') {
      w = 0.5 * (1 - Math.cos(x));
    } else if (windowType === 'hamming') {
      w = 0.54 - 0.46 * Math.cos(x);
    } else if (windowType === 'blackman') {
      w = 0.42 - 0.5 * Math.cos(x) + 0.08 * Math.cos(2 * x);
    }
    re[i] = (re[i] - mean) * w;
    winSum += w;
  }
  const norm = winSum > 0 ? (2.0 / winSum) : (2.0 / N);

  // Bit-reversal permutation
  for (let i = 1, j = 0; i < N; i++) {
    let bit = N >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }

  // Iterative Cooley-Tukey FFT
  for (let len = 2; len <= N; len <<= 1) {
    const half = len >> 1;
    const ang = -2 * Math.PI / len;
    const wLenR = Math.cos(ang);
    const wLenI = Math.sin(ang);
    for (let i = 0; i < N; i += len) {
      let wR = 1, wI = 0;
      for (let j = 0; j < half; j++) {
        const uR = re[i + j], uI = im[i + j];
        const vR = re[i + j + half] * wR - im[i + j + half] * wI;
        const vI = re[i + j + half] * wI + im[i + j + half] * wR;
        re[i + j] = uR + vR;
        im[i + j] = uI + vI;
        re[i + j + half] = uR - vR;
        im[i + j + half] = uI - vI;
        const nextR = wR * wLenR - wI * wLenI;
        wI = wR * wLenI + wI * wLenR;
        wR = nextR;
      }
    }
  }

  const bins = N >> 1;
  const freqs = new Float64Array(bins);
  const magLin = new Float64Array(bins);
  const magDb = new Float64Array(bins);
  const df = effectiveSampleRate / N;

  let peakBin = 1;
  let peakMag = -Infinity;
  for (let k = 0; k < bins; k++) {
    freqs[k] = k * df;
    const mag = Math.hypot(re[k], im[k]) * (k === 0 ? norm * 0.5 : norm);
    magLin[k] = mag;
    magDb[k] = 20 * Math.log10(Math.max(mag, 1e-12));
    if (k >= 1 && mag > peakMag) {
      peakMag = mag;
      peakBin = k;
    }
  }

  return {
    N,
    df,
    nyquist: effectiveSampleRate * 0.5,
    effectiveSampleRate,
    freqs,
    magLin,
    magDb,
    peakFreq: freqs[peakBin] || 0,
    peakMag,
    peakDb: magDb[peakBin] || -120,
  };
}
