// ============================================================
// KEYSIGHT / AGILENT BINARY PARSER (.bin: "AG" magic)
// Official Keysight InfiniiVision / Infiniium Binary Format:
//   File Header (12 bytes):
//     0x00: "AG" (2 bytes)
//     0x02: version (2 bytes, e.g. "10" or "01")
//     0x04: int32 fileSize
//     0x08: int32 nWaveforms
//   Per Waveform:
//     Waveform Header (headerSize, typically 140 bytes):
//       +0x00: int32 headerSize
//       +0x04: int32 waveformType (1=normal, 2=peak, 3=avg, 6=logic)
//       +0x08: int32 nWaveformBuffers
//       +0x0C: int32 nPoints
//       +0x10: int32 count
//       +0x14: float32 xDisplayRange
//       +0x18: float64 xDisplayOrigin
//       +0x20: float64 xIncrement
//       +0x28: float64 xOrigin
//       +0x30: int32 xUnits (0=unknown, 1=V, 2=s, 3=const, 4=A, 5=dB, 6=Hz)
//       +0x34: int32 yUnits
//       +0x38: char[16] date
//       +0x48: char[16] time
//       +0x58: char[24] frameModel (MODEL:SERIAL)
//       +0x70: char[16] waveformLabel
//     Per Buffer:
//       Buffer Header (headerSize, typically 16 bytes):
//         +0x00: int32 headerSize
//         +0x04: int16 bufferType (1=float32, 2=float32 max, 3=float32 min, 4=float32, 5=int16, 6=uint8 logic)
//         +0x06: int16 bytesPerPoint
//         +0x08: int32 bufferSize (bytes)
//       Raw Data (bufferSize bytes)
// ============================================================

const KEYSIGHT_UNITS = {
  0: '', 1: 'V', 2: 's', 3: '', 4: 'A', 5: 'dB', 6: 'Hz', 7: 'W',
};

function isKeysightBin(buffer) {
  if (!buffer || buffer.byteLength < 168) return false;
  const u8 = new Uint8Array(buffer, 0, 4);
  if (u8[0] !== 0x41 || u8[1] !== 0x47) return false; // 'A', 'G'
  const dv = new DataView(buffer);
  const nWaveforms = dv.getInt32(8, true);
  return nWaveforms >= 1 && nWaveforms <= 64;
}

function parseKeysightBin(buffer) {
  if (!isKeysightBin(buffer)) throw new Error('不是有效的 Keysight / Agilent .bin 文件');
  const dv = new DataView(buffer);
  const u8 = new Uint8Array(buffer);

  const version = readAsciiString(u8, 2, 2) || '10';
  const fileSize = dv.getInt32(4, true);
  const nWaveforms = dv.getInt32(8, true);

  let offset = 12;
  let model = null, serial = null, date = null, time = null;
  let globalXIncrement = 0;
  let globalXOrigin = 0;
  const channels = [];

  for (let w = 0; w < nWaveforms; w++) {
    if (offset + 140 > buffer.byteLength) break;
    const wHdrSize = dv.getInt32(offset, true);
    if (wHdrSize < 120 || offset + wHdrSize > buffer.byteLength) {
      throw new Error(`Keysight 波形头长度异常 (${wHdrSize})`);
    }
    const wfType = dv.getInt32(offset + 4, true);
    const nBuffers = Math.max(1, dv.getInt32(offset + 8, true));
    const nPoints = dv.getInt32(offset + 12, true);
    const xInc = dv.getFloat64(offset + 32, true);
    const xOrig = dv.getFloat64(offset + 40, true);
    const yUnitsCode = dv.getInt32(offset + 52, true);
    const wDate = readAsciiString(u8, offset + 56, 16);
    const wTime = readAsciiString(u8, offset + 72, 16);
    const frameStr = readAsciiString(u8, offset + 88, 24);
    const label = readAsciiString(u8, offset + 112, 16) || ('CH' + (w + 1));

    if (!date && wDate) date = wDate;
    if (!time && wTime) time = wTime;
    if (!model && frameStr) {
      const parts = frameStr.split(':');
      model = parts[0] || frameStr;
      serial = parts[1] || null;
    }
    if (globalXIncrement <= 0 && Number.isFinite(xInc) && xInc > 0) {
      globalXIncrement = xInc;
      globalXOrigin = Number.isFinite(xOrig) ? xOrig : 0;
    }

    offset += wHdrSize;

    for (let b = 0; b < nBuffers; b++) {
      if (offset + 16 > buffer.byteLength) break;
      const bHdrSize = dv.getInt32(offset, true);
      const bufferType = dv.getInt16(offset + 4, true);
      const bytesPerPoint = dv.getInt16(offset + 6, true);
      const bufferSize = dv.getInt32(offset + 8, true);
      offset += bHdrSize;

      const safeBytes = Math.min(bufferSize, buffer.byteLength - offset);
      if (b === 0 && safeBytes > 0 && bytesPerPoint > 0) {
        const count = Math.min(nPoints > 0 ? nPoints : Infinity, Math.floor(safeBytes / bytesPerPoint));
        const samples = new Float32Array(count);
        const isLogic = wfType === 6 || bufferType === 6;

        if (bytesPerPoint === 4 && (bufferType >= 1 && bufferType <= 4)) {
          for (let i = 0; i < count; i++) {
            samples[i] = dv.getFloat32(offset + i * 4, true);
          }
        } else if (bytesPerPoint === 2) {
          for (let i = 0; i < count; i++) {
            samples[i] = dv.getInt16(offset + i * 2, true);
          }
        } else if (bytesPerPoint === 1) {
          for (let i = 0; i < count; i++) {
            samples[i] = u8[offset + i];
          }
        } else if (bytesPerPoint === 8) {
          for (let i = 0; i < count; i++) {
            samples[i] = dv.getFloat64(offset + i * 8, true);
          }
        }

        const st = computeStatsFromArray(samples);
        channels.push({
          name: label,
          chNumber: channels.length + 1,
          unit: isLogic ? 'logic' : (KEYSIGHT_UNITS[yUnitsCode] || 'V'),
          kind: isLogic ? 'digital' : 'analog',
          scale: 1,
          offset: 0,
          samples,
          min: st.min,
          max: st.max,
          mean: st.mean,
          std: st.std,
          xIncrement: xInc > 0 ? xInc : (globalXIncrement || 1e-6),
          sampleInterval: xInc > 0 ? xInc : (globalXIncrement || 1e-6),
          enabled: true,
        });
      }
      offset += bufferSize;
    }
  }

  return normalizeWaveform({
    format: { name: 'AG' + version, desc: 'Keysight / Agilent .bin' },
    parserId: 'keysight-bin',
    model: model || 'Keysight',
    serial,
    date,
    time,
    fileSize: buffer.byteLength,
    declaredSize: fileSize,
    sampleInterval: globalXIncrement > 0 ? globalXIncrement : 1e-6,
    tOrigin: globalXOrigin,
    supportsBinaryCrop: false,
    supportsOutlierFilter: false,
    channels,
  });
}
