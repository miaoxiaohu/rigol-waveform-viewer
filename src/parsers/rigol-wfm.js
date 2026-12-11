// ============================================================
// RIGOL .WFM PARSER (DS1000Z / MSO1000Z & DS1000E/D)
// Supports:
//   - DS1000Z / MSO1000Z: magic 0x01FFFFFF at 0x00, 0xA5A5 at 0x04
//   - DS1000E / DS1000D:  magic 0xA5A5 at 0x00 (uint16 LE)
// ============================================================

function isRigolWfm(buffer, filename) {
  if (!buffer || buffer.byteLength < 300) return false;
  const dv = new DataView(buffer);
  const m0 = dv.getUint32(0, true);
  const m4 = dv.getUint16(4, true);
  // DS1000Z / MSO1000Z: 0x01FFFFFF + 0xA5A5
  if (m0 === 0x01FFFFFF && m4 === 0xA5A5) return true;
  // DS1000E / DS1000D: 0xA5A5 at offset 0 and .wfm extension
  if (dv.getUint16(0, true) === 0xA5A5 && filename && /\.wfm$/i.test(filename)) return true;
  return false;
}

function parseRigolWfm(buffer) {
  if (buffer.byteLength < 300) throw new Error('RIGOL .wfm 文件过小');
  const dv = new DataView(buffer);
  const u8 = new Uint8Array(buffer);

  // ---- Branch 1: DS1000Z / MSO1000Z (0x01FFFFFF + 0xA5A5) ----
  if (dv.getUint32(0, true) === 0x01FFFFFF && dv.getUint16(4, true) === 0xA5A5) {
    const model = readAsciiString(u8, 0x10, 20) || 'RIGOL DS1000Z';
    const fwVer = readAsciiString(u8, 0x24, 20);
    // WFM header starts at 0x40 (64 bytes):
    //   0x40 + 0x08 (0x48): uint32 points
    //   0x40 + 0x10 (0x50): uint8 chMask (bits 0..3)
    //   0x40 + 0x18 (0x58): float64 timeScale (s/div) or sampleRate at 0x40 + 0x20
    //   Data typically starts at 0x0C00 (3072) or header-specified dataOffset
    const hdrOffset = 0x40;
    const points = dv.getUint32(hdrOffset + 0x08, true);
    const chMask = u8[hdrOffset + 0x10] || 0x01;
    let sampleRate = dv.getFloat32(hdrOffset + 0x14, true);
    if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
      sampleRate = dv.getFloat64(hdrOffset + 0x18, true);
    }
    if (!Number.isFinite(sampleRate) || sampleRate <= 0) sampleRate = 1e9;
    const sampleInterval = 1.0 / sampleRate;

    const dataOffset = dv.getUint32(hdrOffset + 0x28, true);
    const actualDataStart = (dataOffset >= 256 && dataOffset < buffer.byteLength) ? dataOffset : 0x0C00;

    const enabledIndices = [];
    for (let c = 0; c < 4; c++) {
      if (chMask & (1 << c)) enabledIndices.push(c);
    }
    if (enabledIndices.length === 0) enabledIndices.push(0);

    const nAvail = Math.min(
      points > 0 ? points : Infinity,
      Math.floor((buffer.byteLength - actualDataStart) / enabledIndices.length)
    );
    if (nAvail <= 0) throw new Error('RIGOL .wfm 中无有效采样数据');

    const channels = [];
    for (let idx = 0; idx < enabledIndices.length; idx++) {
      const c = enabledIndices[idx];
      // Per-channel scale/offset table at 0x80 + c*24 (fallback to 1V/div, 0 offset)
      const chCfg = 0x80 + c * 24;
      let vScale = (chCfg + 8 <= buffer.byteLength) ? dv.getFloat32(chCfg, true) : 1.0;
      let vOffset = (chCfg + 8 <= buffer.byteLength) ? dv.getFloat32(chCfg + 4, true) : 0.0;
      if (!Number.isFinite(vScale) || vScale <= 0 || vScale > 1e5) vScale = 1.0;
      if (!Number.isFinite(vOffset) || Math.abs(vOffset) > 1e5) vOffset = 0.0;

      const samples = new Float32Array(nAvail);
      // DS1000Z stores interleaved uint8 samples across enabled channels
      const stride = enabledIndices.length;
      for (let i = 0; i < nAvail; i++) {
        const raw = u8[actualDataStart + i * stride + idx];
        samples[i] = ((raw - 127) / 25.0) * vScale - vOffset;
      }
      const st = computeStatsFromArray(samples);
      channels.push({
        name: 'CH' + (c + 1),
        chNumber: c + 1,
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
      format: { name: 'RIGOL WFM', desc: 'RIGOL DS1000Z / MSO1000Z .wfm' },
      parserId: 'rigol-wfm',
      model,
      serial: fwVer || null,
      date: null,
      time: null,
      fileSize: buffer.byteLength,
      sampleInterval,
      supportsBinaryCrop: false,
      supportsOutlierFilter: false,
      channels,
    });
  }

  // ---- Branch 2: DS1000E / DS1000D (0xA5A5 at 0x00, 276-byte header) ----
  if (dv.getUint16(0, true) === 0xA5A5) {
    const ch1Points = dv.getUint32(28, true);
    const ch1Enabled = u8[48] !== 0;
    const ch2Enabled = u8[72] !== 0;
    const ch1Scale = dv.getInt32(36, true) * 1e-6 || 1.0;
    const ch1Shift = dv.getInt16(40, true);
    const ch2Scale = dv.getInt32(60, true) * 1e-6 || 1.0;
    const ch2Shift = dv.getInt16(64, true);
    let sampleRate = dv.getFloat32(100, true);
    if (!Number.isFinite(sampleRate) || sampleRate <= 0) sampleRate = 1e8;
    const sampleInterval = 1.0 / sampleRate;

    const dataStart = 276;
    const channels = [];
    let off = dataStart;

    const defs = [
      { enabled: ch1Enabled, name: 'CH1', chNumber: 1, scale: ch1Scale, shift: ch1Shift },
      { enabled: ch2Enabled, name: 'CH2', chNumber: 2, scale: ch2Scale, shift: ch2Shift },
    ];
    if (!ch1Enabled && !ch2Enabled) defs[0].enabled = true;

    for (const d of defs) {
      if (!d.enabled) continue;
      const n = Math.min(ch1Points > 0 ? ch1Points : buffer.byteLength - off, buffer.byteLength - off);
      if (n <= 0) continue;
      const samples = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        samples[i] = ((125 - u8[off + i]) - d.shift) * (d.scale / 25.0);
      }
      off += n;
      const st = computeStatsFromArray(samples);
      channels.push({
        name: d.name,
        chNumber: d.chNumber,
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
      format: { name: 'RIGOL WFM-E', desc: 'RIGOL DS1000E/D .wfm' },
      parserId: 'rigol-wfm',
      model: 'RIGOL DS1000E',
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

  throw new Error('不支持的 RIGOL .wfm 版本');
}
