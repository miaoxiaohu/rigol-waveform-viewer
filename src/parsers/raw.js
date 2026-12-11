// ============================================================
// GENERIC RAW BINARY PARSER (.raw / custom binary fallback)
// Lets users open ANY flat binary capture by specifying dtype,
// endianness, channel count, layout (interleaved / planar),
// header skip bytes, sample rate, scale, offset, and unit.
// ============================================================

const RAW_DTYPE_SIZES = {
  int8: 1,
  uint8: 1,
  int16: 2,
  uint16: 2,
  int32: 4,
  uint32: 4,
  float32: 4,
  float64: 8,
};

function readRawSample(dv, u8, byteOffset, dtype, littleEndian) {
  switch (dtype) {
    case 'int8':    return dv.getInt8(byteOffset);
    case 'uint8':   return u8[byteOffset];
    case 'int16':   return dv.getInt16(byteOffset, littleEndian);
    case 'uint16':  return dv.getUint16(byteOffset, littleEndian);
    case 'int32':   return dv.getInt32(byteOffset, littleEndian);
    case 'uint32':  return dv.getUint32(byteOffset, littleEndian);
    case 'float32': return dv.getFloat32(byteOffset, littleEndian);
    case 'float64': return dv.getFloat64(byteOffset, littleEndian);
    default:        return dv.getFloat32(byteOffset, littleEndian);
  }
}

function parseRawBinary(buffer, config = {}) {
  const dtype = RAW_DTYPE_SIZES[config.dtype] ? config.dtype : 'float32';
  const bps = RAW_DTYPE_SIZES[dtype];
  const littleEndian = config.endian !== 'be';
  const layout = config.layout === 'planar' ? 'planar' : 'interleaved';
  const nChannels = Math.max(1, Math.min(32, parseInt(config.channels, 10) || 1));
  const headerBytes = Math.max(0, parseInt(config.headerBytes, 10) || 0);
  const sampleRate = (Number(config.sampleRate) > 0) ? Number(config.sampleRate) : 1e6;
  const scale = Number.isFinite(Number(config.scale)) && Number(config.scale) !== 0 ? Number(config.scale) : 1;
  const offsetVal = Number.isFinite(Number(config.offset)) ? Number(config.offset) : 0;
  const unit = (config.unit || 'V').trim() || 'V';

  if (headerBytes >= buffer.byteLength) {
    throw new Error('跳过的头部字节数超出文件大小');
  }
  const availBytes = buffer.byteLength - headerBytes;
  const nSamples = Math.floor(availBytes / (bps * nChannels));
  if (nSamples < 2) {
    throw new Error('按当前参数解析出的每通道采样点数不足 2 点');
  }

  const dv = new DataView(buffer);
  const u8 = new Uint8Array(buffer);
  const sampleInterval = 1.0 / sampleRate;
  const channels = [];

  for (let c = 0; c < nChannels; c++) {
    const samples = new Float32Array(nSamples);
    if (layout === 'interleaved') {
      const frameBytes = bps * nChannels;
      for (let i = 0; i < nSamples; i++) {
        const raw = readRawSample(dv, u8, headerBytes + i * frameBytes + c * bps, dtype, littleEndian);
        samples[i] = raw * scale + offsetVal;
      }
    } else {
      const chBase = headerBytes + c * nSamples * bps;
      for (let i = 0; i < nSamples; i++) {
        const raw = readRawSample(dv, u8, chBase + i * bps, dtype, littleEndian);
        samples[i] = raw * scale + offsetVal;
      }
    }
    const st = computeStatsFromArray(samples);
    channels.push({
      name: 'CH' + (c + 1),
      chNumber: c + 1,
      unit,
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
    });
  }

  return normalizeWaveform({
    format: { name: `RAW ${dtype}`, desc: `自定义二进制 (${dtype}, ${littleEndian ? 'LE' : 'BE'}, ${layout})` },
    parserId: 'raw',
    model: 'Raw Binary',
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
