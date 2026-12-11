// ============================================================
// LTTB (Largest Triangle Three Buckets) DOWNSAMPLING
// ============================================================

function lttb(data, threshold) {
  const n = data.length;
  if (threshold >= n || threshold <= 2) {
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = i;
    return [x, data];
  }

  const x = new Float32Array(threshold);
  const y = new Float32Array(threshold);
  const bucketSize = (n - 2) / (threshold - 2);

  let a = 0;
  x[0] = 0;
  y[0] = data[0];

  for (let i = 0; i < threshold - 2; i++) {
    const rangeOffs = Math.floor((i + 1) * bucketSize) + 1;
    const rangeTo = Math.floor((i + 2) * bucketSize) + 1;
    let avgX = 0, avgY = 0, count = 0;
    for (let j = rangeOffs; j < rangeTo && j < n; j++) {
      if (Number.isFinite(data[j])) {
        avgX += j;
        avgY += data[j];
        count++;
      }
    }
    if (count === 0) {
      avgX = (rangeOffs + rangeTo) / 2;
      avgY = data[rangeOffs] || 0;
    } else {
      avgX /= count;
      avgY /= count;
    }

    const rangeStart = Math.floor(i * bucketSize) + 1;
    const rangeEnd = Math.floor((i + 1) * bucketSize) + 1;

    let maxArea = -1;
    let maxAreaIdx = rangeStart;
    const pointAX = a, pointAY = y[i];
    for (let j = rangeStart; j < rangeEnd && j < n; j++) {
      if (!Number.isFinite(data[j])) continue;
      const area = Math.abs(
        (pointAX - avgX) * (data[j] - pointAY) -
        (pointAX - j) * (avgY - pointAY)
      ) * 0.5;
      if (area > maxArea) {
        maxArea = area;
        maxAreaIdx = j;
      }
    }

    x[i + 1] = maxAreaIdx;
    y[i + 1] = data[maxAreaIdx];
    a = maxAreaIdx;
  }

  x[threshold - 1] = n - 1;
  y[threshold - 1] = data[n - 1];
  return [x, y];
}

// Min-max envelope downsampling for digital signals so narrow pulses never vanish
function digitalDownsample(data, threshold) {
  const n = data.length;
  if (threshold >= n || threshold <= 4) {
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = i;
    return [x, data];
  }
  const buckets = Math.max(2, Math.floor(threshold / 2));
  const outX = new Float32Array(buckets * 2);
  const outY = new Float32Array(buckets * 2);
  let k = 0;
  for (let b = 0; b < buckets; b++) {
    const s = Math.floor((b * n) / buckets);
    const e = Math.max(s + 1, Math.floor(((b + 1) * n) / buckets));
    let mn = Infinity, mx = -Infinity, mnI = s, mxI = s;
    for (let i = s; i < e && i < n; i++) {
      const v = data[i];
      if (!Number.isFinite(v)) continue;
      if (v < mn) { mn = v; mnI = i; }
      if (v > mx) { mx = v; mxI = i; }
    }
    if (!Number.isFinite(mn)) {
      outX[k] = s; outY[k++] = NaN;
      outX[k] = e - 1; outY[k++] = NaN;
    } else if (mnI <= mxI) {
      outX[k] = mnI; outY[k++] = mn;
      outX[k] = mxI; outY[k++] = mx;
    } else {
      outX[k] = mxI; outY[k++] = mx;
      outX[k] = mnI; outY[k++] = mn;
    }
  }
  return [outX.subarray(0, k), outY.subarray(0, k)];
}
