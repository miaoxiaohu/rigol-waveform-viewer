// ============================================================
// SIGLENT BINARY PARSER (.bin: SDS1000X-E / SDS2000X Plus / SDS800X HD)
// Supports standard Siglent V1.0 / V2.0 / V3.0 / V4.0 binary header layout:
//   0x00: uint32 version (1, 2, 3, 4 or 0x01000000..0x04000000)
//   0x04: uint32 headerBytes (typically 0x800 = 2048 bytes, or 0x1000 = 4096 bytes)
//   0x08..0x17: int32[4] chOn (1 = enabled)
//   0x18..0x57: data_with_unit[4] chVoltDiv (float64 value + int32 unit + int32 pad = 16B each)
//   0x58..0x97: data_with_unit[4] chVoltOffset (16B each)
//   ...
//   data_width (1=int8, 2=int16), code_per_div (typically 25 for 8-bit, 30 or 256*25 for 12/16-bit)
//   wave_length (uint32), sample_rate (float64 + unit)
// ============================================================

const SIGLENT_UNIT_MAG = [
  1e-24, 1e-21, 1e-18, 1e-15, 1e-12, 1e-9, 1e-6, 1e-3,
  1, 1e3, 1e6, 1e9, 1e12, 1e15, 1e18, 1e21, 1e24,
];

function readSiglentDataWithUnit(dv, offset) {
  if (offset + 12 > dv.byteLength) return 0;
  const val = dv.getFloat64(offset, true);
  const magIdx = dv.getInt32(offset + 8, true);
  const scale = (magIdx >= 0 && magIdx < SIGLENT_UNIT_MAG.length) ? SIGLENT_UNIT_MAG[magIdx] : 1;
  return val * scale;
}

function isSiglentBin(buffer, filename) {
  if (!buffer || buffer.byteLength < 2048) return false;
  const dv = new DataView(buffer);
  const u8 = new Uint8Array(buffer, 0, 4);
  // Exclude RIGOL and Keysight magics
  const magic4 = String.fromCharCode(u8[0], u8[1], u8[2], u8[3]);
  if (magic4.startsWith('RG') || magic4.startsWith('AG') || magic4 === 'RIFF') return false;

  const ver = dv.getUint32(0, true);
  const hdrLen = dv.getUint32(4, true);
  // Siglent V1/V2/V3/V4 binary files have version 1..4 (or 0x00010000..0x00040000) and header 0x800 or 0x1000
  const validVer = (ver >= 1 && ver <= 5) || (ver >= 0x00010000 && ver <= 0x00050000);
  const validHdr = hdrLen === 0x800 || hdrLen === 0x1000 || (hdrLen >= 512 && hdrLen <= 8192 && hdrLen % 4 === 0);
  if (!validVer || !validHdr) return false;

  // Check 4 channel enable flags at 0x08..0x17: must be 0 or 1, at least one enabled
  let enabledCount = 0;
  for (let i = 0; i < 4; i++) {
    const flag = dv.getUint32(8 + i * 4, true);
    if (flag !== 0 && flag !== 1) return false;
    enabledCount += flag;
  }
  return enabledCount >= 1;
}

function parseSiglentBin(buffer) {
  if (!isSiglentBin(buffer)) throw new Error('不是有效的 Siglent .bin 文件');
  const dv = new DataView(buffer);
  const u8 = new Uint8Array(buffer);

  const ver = dv.getUint32(0, true);
  const hdrLen = dv.getUint32(4, true);
  const verMajor = ver >= 0x10000 ? (ver >> 16) : ver;

  const chEnabled = [];
  for (let i = 0; i < 4; i++) chEnabled.push(dv.getUint32(8 + i * 4, true) === 1);

  const vDiv = [];
  const vOff = [];
  for (let i = 0; i < 4; i++) {
    vDiv.push(readSiglentDataWithUnit(dv, 0x18 + i * 16));
    vOff.push(readSiglentDataWithUnit(dv, 0x58 + i * 16));
  }

  // Standard Siglent V2/V3/V4 fields:
  // 0x98..0xD7: digital flags / info
  // 0xD8: time_div (16B) or at 0xFC depending on version
  // Let's robustly locate waveLength, sampleRate, dataWidth from known offsets with fallback
  let waveLen = 0;
  let sampleRate = 0;
  let dataWidth = 1; // 1 = int8, 2 = int16
  let codePerDiv = 25;

  const enabledChCount = chEnabled.filter(Boolean).length;
  const payloadBytes = buffer.byteLength - hdrLen;

  // Try standard V2/V3/V4 offsets first (0xE8=wave_length, 0xEC=sample_rate_val, 0x104=data_width, 0x108=code_per_div)
  const candWaveLen = dv.getUint32(0xE8, true);
  const candSampleRate = readSiglentDataWithUnit(dv, 0xEC);
  const candWidth = dv.getUint32(0x104, true);
  const candCode = dv.getFloat64(0x108, true);

  if (candWaveLen > 0 && (candWidth === 1 || candWidth === 2) &&
      candWaveLen * candWidth * enabledChCount <= payloadBytes) {
    waveLen = candWaveLen;
    dataWidth = candWidth;
    if (Number.isFinite(candSampleRate) && candSampleRate > 0) sampleRate = candSampleRate;
    if (Number.isFinite(candCode) && candCode > 0 && candCode < 1e6) codePerDiv = candCode;
  } else {
    // Fallback: derive waveLen from payload size
    dataWidth = (verMajor >= 4 && payloadBytes % (enabledChCount * 2) === 0) ? 2 : 1;
    waveLen = Math.floor(payloadBytes / (enabledChCount * dataWidth));
    codePerDiv = dataWidth === 2 ? 4096 : 25;
  }

  if (sampleRate <= 0 || !Number.isFinite(sampleRate)) sampleRate = 1e6;
  const sampleInterval = 1.0 / sampleRate;

  // Try to scrape model string from header if present
  const hdrText = readAsciiString(u8, 0x120, Math.min(256, hdrLen - 0x120));
  const modelMatch = hdrText.match(/(SDS\w+|SHS\w+)/);
  const model = modelMatch ? modelMatch[1] : 'Siglent SDS';

  const channels = [];
  let offset = hdrLen;

  for (let c = 0; c < 4; c++) {
    if (!chEnabled[c]) continue;
    const vd = (Number.isFinite(vDiv[c]) && vDiv[c] > 0) ? vDiv[c] : 1.0;
    const vo = Number.isFinite(vOff[c]) ? vOff[c] : 0.0;
    const avail = Math.min(waveLen, Math.floor((buffer.byteLength - offset) / dataWidth));
    const samples = new Float32Array(avail);

    if (dataWidth === 2) {
      for (let i = 0; i < avail; i++) {
        const adc = dv.getInt16(offset + i * 2, true);
        samples[i] = (adc / codePerDiv) * vd - vo;
      }
    } else {
      for (let i = 0; i < avail; i++) {
        const raw = u8[offset + i];
        const adc = raw > 127 ? raw - 256 : raw;
        samples[i] = (adc / codePerDiv) * vd - vo;
      }
    }
    offset += avail * dataWidth;

    const st = computeStatsFromArray(samples);
    channels.push({
      name: 'CH' + (c + 1),
      chNumber: channels.length + 1,
      unit: 'V',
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
    format: { name: `Siglent V${verMajor}`, desc: 'Siglent SDS .bin' },
    parserId: 'siglent-bin',
    model,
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
