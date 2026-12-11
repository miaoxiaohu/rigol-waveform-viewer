// ============================================================
// WAVEFORM EXPORT (.bin lossless crop / RG01 encode, .csv, .json, .png)
// ============================================================

const MIN_CROP_POINTS = 64;
const MAX_RIGOL_BIN_CHANNELS = 16;
const KEYSIGHT_FILE_HDR_SIZE = 12;
const KEYSIGHT_WF_HDR_SIZE = 140;
const KEYSIGHT_BUF_HDR_SIZE = 16;
const MAX_KEYSIGHT_BIN_CHANNELS = 64;

const KEYSIGHT_UNIT_TO_CODE = {
  V: 1, s: 2, A: 4, dB: 5, Hz: 6, W: 7,
};

function canLosslessRigolBinCrop(rawBuffer, wf, channelIndices) {
  if (!rawBuffer || !wf || !wf.supportsBinaryCrop) return false;
  const indices = channelIndices && channelIndices.length
    ? channelIndices
    : wf.channels.map((_, idx) => idx);
  if (indices.length === 0) return false;
  return indices.every(idx => {
    const ch = wf.channels[idx];
    return ch && Number.isInteger(ch.rawBlockStart) && Number.isInteger(ch.rawDataStart);
  });
}

function sanitizeRigolBinLabel(name, fallback) {
  const cleaned = String(name || '')
    .replace(/[\s:/\\]+/g, '_')
    .replace(/[^\x21-\x7E]/g, '')
    .replace(/^_+|_+$/g, '')
    .slice(0, 15);
  return cleaned || fallback;
}

function writeAscii(u8, offset, text, maxLen) {
  const len = Math.min(text.length, maxLen);
  for (let i = 0; i < len; i++) {
    u8[offset + i] = text.charCodeAt(i) & 0x7F;
  }
}

function buildEncodedRigolBin(wf, options) {
  if (!wf) throw new Error('尚未加载波形文件');

  const startIdx = Math.max(0, Math.floor(options.startIdx));
  const endIdx = Math.min(wf.nSamples, Math.floor(options.endIdx));
  const newPoints = endIdx - startIdx;
  if (!Number.isInteger(newPoints) || newPoints < MIN_CROP_POINTS) {
    throw new Error(`剪切区间至少需要 ${MIN_CROP_POINTS} 个采样点（当前 ${Math.max(0, newPoints)} 点）`);
  }

  const channelIndices = options.channelIndices && options.channelIndices.length
    ? options.channelIndices
    : wf.channels.map((_, idx) => idx);
  const selected = channelIndices.map(idx => wf.channels[idx]).filter(Boolean);
  if (selected.length === 0) throw new Error('请至少选择一个通道');
  if (selected.length > MAX_RIGOL_BIN_CHANNELS) {
    throw new Error(`RIGOL .bin 最多支持导出 ${MAX_RIGOL_BIN_CHANNELS} 个通道（当前 ${selected.length} 个）`);
  }

  const fileHdrSize = FILE_HDR_SIZE;
  const chHdrSize = CH_HDR_SIZE;
  const newDataBytes = newPoints * 4;
  const newStride = chHdrSize + newDataBytes;
  const outSize = fileHdrSize + selected.length * newStride;

  const outBuf = new ArrayBuffer(outSize);
  const outU8 = new Uint8Array(outBuf);
  const outDv = new DataView(outBuf);

  writeAscii(outU8, 0, 'RG01', 4);
  outDv.setUint32(0x04, outSize, true);
  outDv.setUint32(0x08, 1, true);
  outDv.setUint32(0x0C, selected.length, true);
  outDv.setUint32(0x10, chHdrSize, true);
  outDv.setUint32(0x14, 0, true);
  outDv.setUint32(0x1C, newPoints, true);

  const dt = wf.sampleInterval > 0 && Number.isFinite(wf.sampleInterval) ? wf.sampleInterval : 1e-6;
  outDv.setFloat64(0x30, dt, true);

  const modelSerial = (wf.model && wf.serial && /^[A-Z]{2,5}\d{3,4}$/.test(wf.model) && /^[A-Z][A-Z0-9]+$/.test(wf.serial))
    ? `${wf.model}:${wf.serial}`
    : 'WV2000:EXPORT0001';
  const now = new Date();
  const pad2 = (n) => String(n).padStart(2, '0');
  const dateStr = wf.date || `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const timeStr = wf.time || `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
  writeAscii(outU8, 0x50, `${modelSerial} ${dateStr} ${timeStr}`, fileHdrSize - 0x50 - 1);

  for (let j = 0; j < selected.length; j++) {
    const ch = selected[j];
    const dstBlock = fileHdrSize + j * newStride;
    const label = sanitizeRigolBinLabel(ch.name, `CH${j + 1}`);
    outDv.setFloat64(dstBlock + 24, 1.0, true);
    writeAscii(outU8, dstBlock + 0x58, label, 15);

    const dataStart = dstBlock + chHdrSize;
    for (let i = 0; i < newPoints; i++) {
      const v = getChannelDisplayValue(ch, startIdx + i);
      outDv.setFloat32(dataStart + i * 4, Number.isFinite(v) ? v : NaN, true);
    }
  }

  return outBuf;
}

function buildCroppedRigolBin(rawBuffer, wf, options) {
  if (!wf) throw new Error('尚未加载波形文件');

  const channelIndices = options.channelIndices && options.channelIndices.length
    ? options.channelIndices
    : wf.channels.map((_, idx) => idx);

  if (!canLosslessRigolBinCrop(rawBuffer, wf, channelIndices)) {
    return buildEncodedRigolBin(wf, options);
  }

  const startIdx = Math.max(0, Math.floor(options.startIdx));
  const endIdx = Math.min(wf.nSamples, Math.floor(options.endIdx));
  const newPoints = endIdx - startIdx;
  if (!Number.isInteger(newPoints) || newPoints < MIN_CROP_POINTS) {
    throw new Error(`剪切区间至少需要 ${MIN_CROP_POINTS} 个采样点（当前 ${Math.max(0, newPoints)} 点）`);
  }

  const selected = channelIndices
    .map(idx => wf.channels[idx])
    .filter(ch => ch && Number.isInteger(ch.rawBlockStart) && Number.isInteger(ch.rawDataStart));
  if (selected.length === 0) throw new Error('请至少选择一个通道');
  if (selected.length > MAX_RIGOL_BIN_CHANNELS) {
    throw new Error(`RIGOL .bin 最多支持导出 ${MAX_RIGOL_BIN_CHANNELS} 个通道（当前 ${selected.length} 个）`);
  }

  const fileHdrSize = wf.fileHdrSize || FILE_HDR_SIZE;
  const chHdrSize = wf.chHdrSize || CH_HDR_SIZE;
  const newDataBytes = newPoints * 4;
  const newStride = chHdrSize + newDataBytes;
  const outSize = fileHdrSize + selected.length * newStride;

  const outBuf = new ArrayBuffer(outSize);
  const outU8 = new Uint8Array(outBuf);
  const outDv = new DataView(outBuf);
  const rawU8 = new Uint8Array(rawBuffer);

  outU8.set(rawU8.subarray(0, fileHdrSize), 0);

  for (let j = 0; j < selected.length; j++) {
    const ch = selected[j];
    const dstBlock = fileHdrSize + j * newStride;
    outU8.set(rawU8.subarray(ch.rawBlockStart, ch.rawBlockStart + chHdrSize), dstBlock);

    if (fileHdrSize <= 0x1C && chHdrSize >= (0x1C - fileHdrSize) + 4) {
      const relPts = 0x1C - fileHdrSize;
      if (outDv.getUint32(dstBlock + relPts, true) === wf.nPoints) {
        outDv.setUint32(dstBlock + relPts, newPoints, true);
      }
    }
    if (chHdrSize >= 16 && outDv.getUint32(dstBlock + chHdrSize - 4, true) === wf.nPoints * 4) {
      outDv.setUint32(dstBlock + chHdrSize - 4, newDataBytes, true);
    }

    const srcDataOff = ch.rawDataStart + startIdx * 4;
    outU8.set(rawU8.subarray(srcDataOff, srcDataOff + newDataBytes), dstBlock + chHdrSize);
  }

  outDv.setUint32(0x04, outSize, true);
  outDv.setUint32(0x0C, selected.length, true);
  if (0x20 <= outSize) outDv.setUint32(0x1C, newPoints, true);
  if (0x38 <= outSize) {
    const xv = outDv.getFloat64(0x30, true);
    if (!(xv > 1e-15 && xv < 1 && Number.isFinite(xv)) && wf.sampleInterval > 0) {
      outDv.setFloat64(0x30, wf.sampleInterval, true);
    }
  }

  return outBuf;
}

function buildKeysightBin(wf, options) {
  if (!wf) throw new Error('尚未加载波形文件');

  const startIdx = Math.max(0, Math.floor(options.startIdx));
  const endIdx = Math.min(wf.nSamples, Math.floor(options.endIdx));
  const newPoints = endIdx - startIdx;
  if (!Number.isInteger(newPoints) || newPoints < 2) {
    throw new Error(`Keysight .bin 导出至少需要 2 个采样点（当前 ${Math.max(0, newPoints)} 点）`);
  }

  const channelIndices = options.channelIndices && options.channelIndices.length
    ? options.channelIndices
    : wf.channels.map((_, idx) => idx);
  const selected = channelIndices.map(idx => wf.channels[idx]).filter(Boolean);
  if (selected.length === 0) throw new Error('请至少选择一个通道');
  if (selected.length > MAX_KEYSIGHT_BIN_CHANNELS) {
    throw new Error(`Keysight .bin 最多支持导出 ${MAX_KEYSIGHT_BIN_CHANNELS} 个通道（当前 ${selected.length} 个）`);
  }

  const dt = wf.sampleInterval > 0 && Number.isFinite(wf.sampleInterval) ? wf.sampleInterval : 1e-6;
  const xOrigin = (Number.isFinite(wf.tOrigin) ? wf.tOrigin : 0) + startIdx * dt;
  const xDisplayRange = newPoints * dt;
  const dataBytes = newPoints * 4;
  const perWfBytes = KEYSIGHT_WF_HDR_SIZE + KEYSIGHT_BUF_HDR_SIZE + dataBytes;
  const outSize = KEYSIGHT_FILE_HDR_SIZE + selected.length * perWfBytes;

  const outBuf = new ArrayBuffer(outSize);
  const outU8 = new Uint8Array(outBuf);
  const outDv = new DataView(outBuf);

  // File Header (12 bytes): "AG10" + fileSize + nWaveforms
  writeAscii(outU8, 0, 'AG10', 4);
  outDv.setInt32(4, outSize, true);
  outDv.setInt32(8, selected.length, true);

  const now = new Date();
  const pad2 = (n) => String(n).padStart(2, '0');
  const dateStr = wf.date || `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const timeStr = wf.time || `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
  const frameModel = wf.model
    ? (wf.serial ? `${wf.model}:${wf.serial}` : String(wf.model))
    : 'WaveformViewer:AG10';

  let off = KEYSIGHT_FILE_HDR_SIZE;
  for (let j = 0; j < selected.length; j++) {
    const ch = selected[j];
    const isDigital = ch.kind === 'digital';
    const yUnitCode = isDigital ? 0 : (KEYSIGHT_UNIT_TO_CODE[ch.unit] ?? 1);

    // Waveform Header (140 bytes)
    outDv.setInt32(off + 0x00, KEYSIGHT_WF_HDR_SIZE, true);
    outDv.setInt32(off + 0x04, isDigital ? 6 : 1, true);
    outDv.setInt32(off + 0x08, 1, true);
    outDv.setInt32(off + 0x0C, newPoints, true);
    outDv.setInt32(off + 0x10, 1, true);
    outDv.setFloat32(off + 0x14, xDisplayRange, true);
    outDv.setFloat64(off + 0x18, xOrigin, true);
    outDv.setFloat64(off + 0x20, dt, true);
    outDv.setFloat64(off + 0x28, xOrigin, true);
    outDv.setInt32(off + 0x30, 2, true); // xUnits = seconds
    outDv.setInt32(off + 0x34, yUnitCode, true);
    writeAscii(outU8, off + 0x38, dateStr, 15);
    writeAscii(outU8, off + 0x48, timeStr, 15);
    writeAscii(outU8, off + 0x58, frameModel, 23);
    writeAscii(outU8, off + 0x70, String(ch.name || `CH${j + 1}`), 15);
    off += KEYSIGHT_WF_HDR_SIZE;

    // Buffer Header (16 bytes): float32 (bufferType=1, bytesPerPoint=4)
    outDv.setInt32(off + 0x00, KEYSIGHT_BUF_HDR_SIZE, true);
    outDv.setInt16(off + 0x04, 1, true);
    outDv.setInt16(off + 0x06, 4, true);
    outDv.setInt32(off + 0x08, dataBytes, true);
    off += KEYSIGHT_BUF_HDR_SIZE;

    // Sample data
    for (let i = 0; i < newPoints; i++) {
      const v = getChannelDisplayValue(ch, startIdx + i);
      outDv.setFloat32(off + i * 4, Number.isFinite(v) ? v : NaN, true);
    }
    off += dataBytes;
  }

  return outBuf;
}

function buildCroppedCsv(wf, options) {
  if (!wf) throw new Error('尚未加载波形文件');
  const startIdx = Math.max(0, Math.floor(options.startIdx));
  const endIdx = Math.min(wf.nSamples, Math.floor(options.endIdx));
  const newPoints = endIdx - startIdx;
  if (!Number.isInteger(newPoints) || newPoints < 2) {
    throw new Error(`CSV 导出至少需要 2 个采样点（当前 ${Math.max(0, newPoints)} 点）`);
  }

  const channelIndices = options.channelIndices && options.channelIndices.length
    ? options.channelIndices
    : wf.channels.map((_, idx) => idx);
  const selected = channelIndices.map(idx => wf.channels[idx]).filter(Boolean);
  if (selected.length === 0) throw new Error('请至少选择一个通道');

  const dt = wf.sampleInterval;
  const header = ['time_s', ...selected.map(ch => ch.unit ? `${ch.name} (${ch.unit})` : ch.name)].join(',');
  const lines = new Array(newPoints + 1);
  lines[0] = header;

  for (let i = 0; i < newPoints; i++) {
    const idx = startIdx + i;
    const tStr = (i * dt).toPrecision(10);
    let row = tStr;
    for (let c = 0; c < selected.length; c++) {
      const v = getChannelDisplayValue(selected[c], idx);
      row += ',' + (Number.isFinite(v) ? v : '');
    }
    lines[i + 1] = row;
  }
  return lines.join('\n') + '\n';
}

function buildCroppedJson(wf, options) {
  if (!wf) throw new Error('尚未加载波形文件');
  const startIdx = Math.max(0, Math.floor(options.startIdx));
  const endIdx = Math.min(wf.nSamples, Math.floor(options.endIdx));
  const newPoints = endIdx - startIdx;
  if (!Number.isInteger(newPoints) || newPoints < 2) {
    throw new Error(`JSON 导出至少需要 2 个采样点（当前 ${Math.max(0, newPoints)} 点）`);
  }

  const channelIndices = options.channelIndices && options.channelIndices.length
    ? options.channelIndices
    : wf.channels.map((_, idx) => idx);
  const selected = channelIndices.map(idx => wf.channels[idx]).filter(Boolean);
  if (selected.length === 0) throw new Error('请至少选择一个通道');

  const payload = {
    meta: {
      format: wf.format ? wf.format.name : 'unknown',
      model: wf.model || null,
      serial: wf.serial || null,
      sampleRate: wf.sampleRate,
      sampleInterval: wf.sampleInterval,
      startIdx,
      nSamples: newPoints,
      duration: newPoints * wf.sampleInterval,
    },
    markers: (options.markers || [])
      .filter(m => m.idx >= startIdx && m.idx < endIdx)
      .map(m => ({ idx: m.idx - startIdx, time_s: (m.idx - startIdx) * wf.sampleInterval, label: m.label })),
    channels: selected.map(ch => {
      const arr = new Array(newPoints);
      for (let i = 0; i < newPoints; i++) {
        const v = getChannelDisplayValue(ch, startIdx + i);
        arr[i] = Number.isFinite(v) ? Number(v.toPrecision(7)) : null;
      }
      return {
        name: ch.name,
        unit: ch.unit || '',
        kind: ch.kind || 'analog',
        scale: ch.scale || 1,
        offset: ch.offset || 0,
        samples: arr,
      };
    }),
  };
  return JSON.stringify(payload);
}

function compositeChartsToPngBlob(canvases, titleText, reportMeta = null) {
  return new Promise((resolve, reject) => {
    const valid = (canvases || []).filter(c => c && c.width > 0 && c.height > 0);
    if (valid.length === 0) return reject(new Error('当前没有可见的波形画布'));

    const dpr = window.devicePixelRatio || 1;
    const pad = Math.round(16 * dpr);
    const gap = Math.round(10 * dpr);
    const headerH = Math.round(34 * dpr);
    const maxW = Math.max(...valid.map(c => c.width));
    const dark = Boolean(reportMeta && reportMeta.dark);

    const rows = (reportMeta && Array.isArray(reportMeta.rows)) ? reportMeta.rows : [];
    const cursorLine = (reportMeta && reportMeta.cursorSummary) ? reportMeta.cursorSummary : '';
    const subMeta = (reportMeta && reportMeta.subTitle) ? reportMeta.subTitle : '';
    const rowH = Math.round(22 * dpr);
    const hasReport = Boolean(reportMeta && (rows.length > 0 || cursorLine));
    const reportH = hasReport
      ? Math.round((cursorLine ? 28 : 0) * dpr + (rows.length ? (rows.length + 1) * rowH + 18 * dpr : 0) + 14 * dpr)
      : 0;

    const totalH = headerH + (subMeta ? Math.round(18 * dpr) : 0) + pad * 2 +
      valid.reduce((s, c) => s + c.height, 0) + gap * Math.max(0, valid.length - 1) + reportH;

    const out = document.createElement('canvas');
    out.width = maxW + pad * 2;
    out.height = totalH;
    const ctx = out.getContext('2d');
    ctx.fillStyle = dark ? '#0b0f17' : '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);

    // Header bar
    ctx.fillStyle = dark ? '#e5e7eb' : '#14171e';
    ctx.font = `600 ${Math.round(13 * dpr)}px Outfit, sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.fillText(titleText || 'Universal Waveform Viewer', pad, pad + Math.round(14 * dpr));
    let y = pad + headerH;
    if (subMeta) {
      ctx.fillStyle = dark ? '#94a3b8' : '#71717a';
      ctx.font = `400 ${Math.round(11 * dpr)}px JetBrains Mono, monospace`;
      ctx.fillText(subMeta, pad, y - Math.round(4 * dpr));
      y += Math.round(18 * dpr);
    }

    for (const c of valid) {
      ctx.strokeStyle = dark ? '#232b3a' : '#e4e4e7';
      ctx.lineWidth = Math.max(1, dpr);
      ctx.strokeRect(pad - 1, y - 1, c.width + 2, c.height + 2);
      ctx.drawImage(c, pad, y);
      y += c.height + gap;
    }

    if (hasReport) {
      y += Math.round(6 * dpr);
      if (cursorLine) {
        ctx.fillStyle = dark ? '#38bdf8' : '#2563eb';
        ctx.font = `500 ${Math.round(11 * dpr)}px JetBrains Mono, monospace`;
        ctx.fillText(cursorLine, pad, y + Math.round(10 * dpr));
        y += Math.round(28 * dpr);
      }
      if (rows.length > 0) {
        const cols = ['Channel', 'Vpp', 'RMS', 'Min', 'Max', 'Freq', 'Duty'];
        const colW = Math.floor(maxW / cols.length);
        ctx.fillStyle = dark ? '#111827' : '#f4f4f5';
        ctx.fillRect(pad, y, maxW, rowH);
        ctx.fillStyle = dark ? '#94a3b8' : '#52525b';
        ctx.font = `600 ${Math.round(10.5 * dpr)}px Outfit, sans-serif`;
        cols.forEach((h, ci) => ctx.fillText(h, pad + ci * colW + Math.round(8 * dpr), y + rowH / 2));
        y += rowH;
        ctx.font = `400 ${Math.round(10.5 * dpr)}px JetBrains Mono, monospace`;
        rows.forEach((r) => {
          ctx.strokeStyle = dark ? '#1f2937' : '#e4e4e7';
          ctx.beginPath();
          ctx.moveTo(pad, y);
          ctx.lineTo(pad + maxW, y);
          ctx.stroke();
          const vals = [r.name, r.vpp, r.rms, r.min, r.max, r.freq, r.duty];
          vals.forEach((v, ci) => {
            ctx.fillStyle = ci === 0 ? (r.color || (dark ? '#e5e7eb' : '#14171e')) : (dark ? '#d1d5db' : '#27272a');
            ctx.fillText(String(v || '-'), pad + ci * colW + Math.round(8 * dpr), y + rowH / 2);
          });
          y += rowH;
        });
      }
    }

    out.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('PNG 导出失败'));
    }, 'image/png');
  });
}
