// ============================================================
// AUTOMATIC WAVEFORM PARAMETER MEASUREMENTS
// Computes window-scoped Min, Max, Vpp, Mean, RMS, Std,
// Frequency, Period, Duty Cycle, Rise Time (10-90%), Fall Time (90-10%).
// ============================================================

function computeWindowMeasurements(ch, i0, i1) {
  const samples = ch.samples;
  const start = Math.max(0, i0);
  const end = Math.min(samples.length, i1);
  const scale = Number.isFinite(ch.scale) ? ch.scale : 1;
  const offset = Number.isFinite(ch.offset) ? ch.offset : 0;
  const dt = ch.sampleInterval || 1;

  let sum = 0, sumSq = 0, n = 0, mn = Infinity, mx = -Infinity;
  for (let i = start; i < end; i++) {
    const raw = samples[i];
    if (!Number.isFinite(raw)) continue;
    const v = raw * scale + offset;
    if (v < mn) mn = v;
    if (v > mx) mx = v;
    sum += v;
    sumSq += v * v;
    n++;
  }

  if (n === 0) return null;

  const mean = sum / n;
  const rms = Math.sqrt(sumSq / n);
  const std = Math.sqrt(Math.max(0, sumSq / n - mean * mean));
  const p2p = mx - mn;

  let freq = NaN, period = NaN, duty = NaN, riseTime = NaN, fallTime = NaN;

  if (n >= 8 && p2p > 1e-9) {
    const mid = (mn + mx) * 0.5;
    const hyst = p2p * 0.08;
    const hiThr = mid + hyst;
    const loThr = mid - hyst;
    const v10 = mn + p2p * 0.1;
    const v90 = mn + p2p * 0.9;

    // Limit edge scan stride on multi-million-point views so stats stay instant
    const span = end - start;
    const step = span > 200000 ? Math.floor(span / 200000) : 1;

    let state = 0; // -1 = low, +1 = high
    let risingEdges = [];
    let highCount = 0;
    let totalCount = 0;

    for (let i = start; i < end; i += step) {
      const raw = samples[i];
      if (!Number.isFinite(raw)) continue;
      const v = raw * scale + offset;
      totalCount++;
      if (v >= mid) highCount++;

      if (state <= 0 && v >= hiThr) {
        if (state === -1) risingEdges.push(i);
        state = 1;
      } else if (state >= 0 && v <= loThr) {
        state = -1;
      }
    }

    if (totalCount > 0) {
      duty = (highCount / totalCount) * 100;
    }

    if (risingEdges.length >= 2) {
      const totalSpanIdx = risingEdges[risingEdges.length - 1] - risingEdges[0];
      const avgPeriodIdx = totalSpanIdx / (risingEdges.length - 1);
      if (avgPeriodIdx > 0) {
        period = avgPeriodIdx * dt;
        freq = 1.0 / period;
      }
    }

    // Measure 10%->90% rise time & 90%->10% fall time (scan up to 50k points for precision)
    const edgeScanEnd = Math.min(end, start + 50000);
    let riseStart = -1;
    let fallStart = -1;
    let riseSum = 0, riseN = 0;
    let fallSum = 0, fallN = 0;

    for (let i = start; i < edgeScanEnd; i++) {
      const raw = samples[i];
      if (!Number.isFinite(raw)) continue;
      const v = raw * scale + offset;

      if (v <= v10) {
        riseStart = i;
        if (fallStart >= 0 && i > fallStart) {
          fallSum += (i - fallStart) * dt;
          fallN++;
          fallStart = -1;
        }
      } else if (v >= v90) {
        fallStart = i;
        if (riseStart >= 0 && i > riseStart) {
          riseSum += (i - riseStart) * dt;
          riseN++;
          riseStart = -1;
        }
      }
      if (riseN >= 16 && fallN >= 16) break;
    }

    if (riseN > 0) riseTime = riseSum / riseN;
    if (fallN > 0) fallTime = fallSum / fallN;
  }

  return {
    n, min: mn, max: mx, p2p, mean, rms, std,
    freq, period, duty, riseTime, fallTime,
  };
}
