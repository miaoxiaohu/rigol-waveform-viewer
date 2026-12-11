// ============================================================
// OWON BINARY PARSER (.bin: SPBV / SPBX / SPBM / SPBS)
// Supports OWON SDS / XDS / HDS / VDS series binary captures
// ============================================================

const OWON_TIMEBASE_S = [
  2e-9, 5e-9, 10e-9, 20e-9, 50e-9, 100e-9, 200e-9, 500e-9,
  1e-6, 2e-6, 5e-6, 10e-6, 20e-6, 50e-6, 100e-6, 200e-6, 500e-6,
  1e-3, 2e-3, 5e-3, 10e-3, 20e-3, 50e-3, 100e-3, 200e-3, 500e-3,
  1, 2, 5, 10, 20, 50, 100,
];
const OWON_VOLT_DIV = [
  0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5,
  1, 2, 5, 10, 20, 50, 100,
];

function isOwonBin(buffer) {
  if (!buffer || buffer.byteLength < 64) return false;
  const u8 = new Uint8Array(buffer, 0, 6);
  const magic = readAsciiString(u8, 0, 6);
  return /^SPB[A-Z0-9]{1,3}$/.test(magic);
}

function parseOwonBin(buffer) {
  if (!isOwonBin(buffer)) throw new Error('不是有效的 OWON .bin 文件');
  const u8 = new Uint8Array(buffer);
  const dv = new DataView(buffer);
  const magic = readAsciiString(u8, 0, 6);
  const declaredLen = dv.getInt32(6, true);

  // Scan for "CH1".."CH4" channel block headers starting after 10-byte file header
  const channels = [];
  let globalDt = 0;
  let pos = 10;

  while (pos + 51 <= buffer.byteLength && channels.length < 4) {
    // Advance to next "CH" marker if not immediately aligned
    if (!(u8[pos] === 0x43 && u8[pos + 1] === 0x48 && u8[pos + 2] >= 0x31 && u8[pos + 2] <= 0x34)) {
      let found = -1;
      for (let s = pos; s <= Math.min(buffer.byteLength - 51, pos + 256); s++) {
        if (u8[s] === 0x43 && u8[s + 1] === 0x48 && u8[s + 2] >= 0x31 && u8[s + 2] <= 0x34) {
          found = s;
          break;
        }
      }
      if (found < 0) break;
      pos = found;
    }

    const chName = readAsciiString(u8, pos, 3);
    const blockLen = dv.getInt32(pos + 3, true);
    // Standard OWON SDS/XDS 51-byte channel header:
    // +0: char[3] "CH1", +3: int32 blockLen, +7: int32 nSamples, +11: int32 screenSamples,
    // +15: int32 slowMove, +19: int32 timebaseIdx, +23: int32 zeroOffset, +27: int32 voltDivIdx,
    // +31: int32 attenIdx, +35: float32 sampleIntervalUs, +39: float32 freq, +43: float32 period, +47: float32 vScale
    const nSamples = dv.getInt32(pos + 7, true);
    const timebaseIdx = dv.getInt32(pos + 19, true);
    const zeroOffset = dv.getInt32(pos + 23, true);
    const voltDivIdx = dv.getInt32(pos + 27, true);
    const attenIdx = dv.getInt32(pos + 31, true);
    const dtUs = dv.getFloat32(pos + 35, true);

    const hdrSize = 51;
    const dataStart = pos + hdrSize;
    if (nSamples <= 0 || dataStart >= buffer.byteLength) break;

    const payloadBytes = blockLen > hdrSize ? Math.min(blockLen - hdrSize, buffer.byteLength - dataStart) : (buffer.byteLength - dataStart);
    const bytesPerSample = payloadBytes >= nSamples * 2 ? 2 : 1;
    const count = Math.min(nSamples, Math.floor(payloadBytes / bytesPerSample));
    if (count <= 0) break;

    const attenMul = [1, 10, 100, 1000][attenIdx] || 1;
    const vDiv = (OWON_VOLT_DIV[voltDivIdx] || 1.0) * attenMul;
    const codesPerDiv = bytesPerSample === 2 ? 2560 : 25;
    const vPerCode = vDiv / codesPerDiv;

    let dt = (Number.isFinite(dtUs) && dtUs > 1e-6 && dtUs < 1e6) ? (dtUs * 1e-6) : 0;
    if (dt <= 0) {
      const tb = OWON_TIMEBASE_S[timebaseIdx] || 1e-3;
      dt = (tb * 10) / Math.max(1, count);
    }
    if (globalDt <= 0) globalDt = dt;

    const samples = new Float32Array(count);
    if (bytesPerSample === 2) {
      for (let i = 0; i < count; i++) {
        samples[i] = (dv.getInt16(dataStart + i * 2, true) - zeroOffset) * vPerCode;
      }
    } else {
      for (let i = 0; i < count; i++) {
        samples[i] = (dv.getInt8(dataStart + i) - zeroOffset) * vPerCode;
      }
    }

    const st = computeStatsFromArray(samples);
    channels.push({
      name: chName || ('CH' + (channels.length + 1)),
      chNumber: parseInt(chName.replace(/\D/g, ''), 10) || (channels.length + 1),
      unit: 'V',
      kind: 'analog',
      scale: 1,
      offset: 0,
      samples,
      min: st.min,
      max: st.max,
      mean: st.mean,
      std: st.std,
      xIncrement: dt,
      sampleInterval: dt,
      enabled: true,
    });

    pos = dataStart + count * bytesPerSample;
  }

  if (channels.length === 0) {
    throw new Error('未能从 OWON .bin 中解析出有效通道数据');
  }

  return normalizeWaveform({
    format: { name: `OWON ${magic}`, desc: 'OWON Binary (.bin)' },
    parserId: 'owon-bin',
    model: 'OWON',
    serial: null,
    date: null,
    time: null,
    fileSize: buffer.byteLength,
    declaredSize: declaredLen > 0 ? declaredLen : buffer.byteLength,
    sampleInterval: globalDt > 0 ? globalDt : 1e-6,
    tOrigin: 0,
    supportsBinaryCrop: false,
    supportsOutlierFilter: false,
    channels,
  });
}
