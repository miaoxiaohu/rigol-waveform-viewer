// ============================================================
// WAVEFORM EXPORT (.bin lossless crop, .csv, .json, .png)
// ============================================================

const MIN_CROP_POINTS = 64;

function buildCroppedRigolBin(rawBuffer, wf, options) {
  if (!rawBuffer || !wf) throw new Error('尚未加载波形文件');
  if (!wf.supportsBinaryCrop) throw new Error('当前文件格式不支持无损 RIGOL .bin 导出，请选择 CSV / JSON / PNG');

  const startIdx = Math.max(0, Math.floor(options.startIdx));
  const endIdx = Math.min(wf.nSamples, Math.floor(options.endIdx));
  const newPoints = endIdx - startIdx;
  if (!Number.isInteger(newPoints) || newPoints < MIN_CROP_POINTS) {
    throw new Error(`剪切区间至少需要 ${MIN_CROP_POINTS} 个采样点（当前 ${Math.max(0, newPoints)} 点）`);
  }

  const channelIndices = options.channelIndices && options.channelIndices.length
    ? options.channelIndices
    : wf.channels.map((_, idx) => idx);
  const selected = channelIndices
    .map(idx => wf.channels[idx])
    .filter(ch => ch && Number.isInteger(ch.rawBlockStart) && Number.isInteger(ch.rawDataStart));
  if (selected.length === 0) throw new Error('请至少选择一个原始 RIGOL 通道（数学/追加通道仅支持 CSV/JSON 导出）');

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

function compositeChartsToPngBlob(canvases, titleText) {
  return new Promise((resolve, reject) => {
    const valid = (canvases || []).filter(c => c && c.width > 0 && c.height > 0);
    if (valid.length === 0) return reject(new Error('当前没有可见的波形画布'));

    const dpr = window.devicePixelRatio || 1;
    const pad = Math.round(16 * dpr);
    const gap = Math.round(10 * dpr);
    const headerH = Math.round(32 * dpr);
    const maxW = Math.max(...valid.map(c => c.width));
    const totalH = headerH + pad * 2 + valid.reduce((s, c) => s + c.height, 0) + gap * (valid.length - 1);

    const out = document.createElement('canvas');
    out.width = maxW + pad * 2;
    out.height = totalH;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);

    // Header bar
    ctx.fillStyle = '#14171e';
    ctx.font = `600 ${Math.round(13 * dpr)}px Outfit, sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.fillText(titleText || 'Universal Waveform Viewer', pad, pad + headerH / 2);

    let y = pad + headerH;
    for (const c of valid) {
      ctx.strokeStyle = '#e4e4e7';
      ctx.lineWidth = Math.max(1, dpr);
      ctx.strokeRect(pad - 1, y - 1, c.width + 2, c.height + 2);
      ctx.drawImage(c, pad, y);
      y += c.height + gap;
    }

    out.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('PNG 导出失败'));
    }, 'image/png');
  });
}
