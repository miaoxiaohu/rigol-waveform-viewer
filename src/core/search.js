// ============================================================
// EVENT / EDGE / GLITCH SEARCH ENGINE
// Finds rising edges, falling edges, or threshold excursions
// across millions of samples with hysteresis & dead-time debounce.
// ============================================================

function searchWaveformEvents(ch, options = {}) {
  if (!ch || !ch.samples || ch.samples.length < 2) return [];
  const mode = options.mode || 'rising'; // 'rising' | 'falling' | 'above' | 'below'
  const threshold = Number.isFinite(options.threshold) ? options.threshold : ((ch.min + ch.max) * 0.5);
  const maxResults = options.maxResults || 2000;
  const scale = Number.isFinite(ch.scale) ? ch.scale : 1;
  const offset = Number.isFinite(ch.offset) ? ch.offset : 0;

  const spanY = Math.abs((ch.max - ch.min) * scale) || 1;
  const hyst = Number.isFinite(options.hysteresis) ? options.hysteresis : spanY * 0.03;
  const samples = ch.samples;
  const n = samples.length;
  const matches = [];

  if (mode === 'rising' || mode === 'falling') {
    const hi = threshold + hyst * 0.5;
    const lo = threshold - hyst * 0.5;
    let armed = false;
    for (let i = 0; i < n; i++) {
      const raw = samples[i];
      if (!Number.isFinite(raw)) continue;
      const v = raw * scale + offset;
      if (mode === 'rising') {
        if (!armed && v <= lo) armed = true;
        else if (armed && v >= hi) {
          matches.push(i);
          armed = false;
          if (matches.length >= maxResults) break;
        }
      } else {
        if (!armed && v >= hi) armed = true;
        else if (armed && v <= lo) {
          matches.push(i);
          armed = false;
          if (matches.length >= maxResults) break;
        }
      }
    }
  } else if (mode === 'above' || mode === 'below') {
    let inside = false;
    for (let i = 0; i < n; i++) {
      const raw = samples[i];
      if (!Number.isFinite(raw)) continue;
      const v = raw * scale + offset;
      const hit = mode === 'above' ? (v > threshold) : (v < threshold);
      if (hit && !inside) {
        matches.push(i);
        inside = true;
        if (matches.length >= maxResults) break;
      } else if (!hit) {
        inside = false;
      }
    }
  }

  return matches;
}
