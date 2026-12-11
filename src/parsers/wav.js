// ============================================================
// WAV / PCM AUDIO & SENSOR WAVEFORM PARSER (.wav)
// Supports PCM 8/16/24/32-bit and IEEE Float 32/64-bit, multi-channel.
// ============================================================

function isWavFile(buffer) {
  if (!buffer || buffer.byteLength < 44) return false;
  const u8 = new Uint8Array(buffer, 0, 12);
  return (
    u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46 && // "RIFF"
    u8[8] === 0x57 && u8[9] === 0x41 && u8[10] === 0x56 && u8[11] === 0x45  // "WAVE"
  );
}

function parseWavFile(buffer) {
  if (!isWavFile(buffer)) throw new Error('不是有效的 RIFF/WAVE (.wav) 文件');
  const dv = new DataView(buffer);
  const u8 = new Uint8Array(buffer);

  let audioFormat = 1; // 1 = PCM, 3 = IEEE float, 0xFFFE = extensible
  let numChannels = 1;
  let sampleRate = 44100;
  let bitsPerSample = 16;
  let dataStart = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= buffer.byteLength) {
    const chunkId = String.fromCharCode(u8[offset], u8[offset + 1], u8[offset + 2], u8[offset + 3]);
    const chunkSize = dv.getUint32(offset + 4, true);
    const body = offset + 8;

    if (chunkId === 'fmt ' && body + 16 <= buffer.byteLength) {
      audioFormat = dv.getUint16(body, true);
      numChannels = dv.getUint16(body + 2, true);
      sampleRate = dv.getUint32(body + 4, true);
      bitsPerSample = dv.getUint16(body + 14, true);
      if (audioFormat === 0xFFFE && chunkSize >= 40 && body + 26 <= buffer.byteLength) {
        audioFormat = dv.getUint16(body + 24, true);
      }
    } else if (chunkId === 'data') {
      dataStart = body;
      dataSize = Math.min(chunkSize, buffer.byteLength - body);
      break;
    }
    offset = body + chunkSize + (chunkSize & 1); // word-aligned chunks
  }

  if (dataStart < 0 || dataSize <= 0) throw new Error('WAV 文件中未找到 data 区块');
  if (audioFormat !== 1 && audioFormat !== 3) {
    throw new Error(`暂不支持压缩 WAV 编码格式 (format=${audioFormat})，仅支持 PCM / IEEE Float`);
  }

  const bytesPerSample = Math.max(1, bitsPerSample >> 3);
  const blockAlign = bytesPerSample * numChannels;
  const nFrames = Math.floor(dataSize / blockAlign);
  if (nFrames <= 0) throw new Error('WAV 采样点数为 0');

  const sampleInterval = 1.0 / sampleRate;
  const chNames = numChannels === 1 ? ['Mono'] : (numChannels === 2 ? ['Left', 'Right'] : null);
  const arrays = Array.from({ length: numChannels }, () => new Float32Array(nFrames));

  for (let i = 0; i < nFrames; i++) {
    const frameOff = dataStart + i * blockAlign;
    for (let c = 0; c < numChannels; c++) {
      const p = frameOff + c * bytesPerSample;
      let val = 0;
      if (audioFormat === 3) {
        val = bitsPerSample === 64 ? dv.getFloat64(p, true) : dv.getFloat32(p, true);
      } else if (bitsPerSample === 8) {
        val = (u8[p] - 128) / 128.0;
      } else if (bitsPerSample === 16) {
        val = dv.getInt16(p, true) / 32768.0;
      } else if (bitsPerSample === 24) {
        let s = u8[p] | (u8[p + 1] << 8) | (u8[p + 2] << 16);
        if (s & 0x800000) s |= ~0xFFFFFF;
        val = s / 8388608.0;
      } else if (bitsPerSample === 32) {
        val = dv.getInt32(p, true) / 2147483648.0;
      }
      arrays[c][i] = val;
    }
  }

  const channels = arrays.map((samples, c) => {
    const st = computeStatsFromArray(samples);
    return {
      name: chNames ? chNames[c] : ('CH' + (c + 1)),
      chNumber: c + 1,
      unit: 'FS',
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

  const encLabel = audioFormat === 3 ? `Float${bitsPerSample}` : `PCM${bitsPerSample}`;
  return normalizeWaveform({
    format: { name: 'WAV ' + encLabel, desc: `RIFF/WAVE (${encLabel}, ${numChannels}ch)` },
    parserId: 'wav',
    model: 'WAV Audio/Sensor',
    serial: null,
    date: null,
    time: null,
    fileSize: buffer.byteLength,
    sampleInterval,
    supportsBinaryCrop: false,
    supportsOutlierFilter: false,
    channels,
  });
}
