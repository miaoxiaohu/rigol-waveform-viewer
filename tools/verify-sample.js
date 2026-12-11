#!/usr/bin/env node
/**
 * tools/verify-sample.js — 从打包后的单文件 index.html 提取解析器与核心算法，
 * 端到端验证所有格式解析、FFT 频谱、数学通道、多文件追加与裁剪导出。
 */

const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scriptStart = html.indexOf('<script>\n\'use strict\';');
const uiStart = html.indexOf('// ---- MODULE: src/ui/chart.js ----');
if (scriptStart < 0 || uiStart < 0) {
  throw new Error('无法在 index.html 中定位解析器与核心模块代码段，请先运行 npm run build');
}

const coreCode = html.slice(scriptStart + '<script>\n\'use strict\';'.length, uiStart);
const api = new Function(`
  ${coreCode}
  return {
    parseWaveformFile,
    parseRigolBin,
    parseRawBinary,
    mergeAppendWaveform,
    computeWindowFFT,
    createMathChannel,
    buildCroppedRigolBin,
    buildCroppedCsv,
    buildCroppedJson,
  };
`)();

const failures = [];
function assert(cond, msg) {
  if (!cond) failures.push(msg);
}

function toArrayBuffer(buf) {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

// ------------------------------------------------------------------ 1. RIGOL .bin
const binPath = process.argv[2] || path.join(__dirname, '..', 'sample', 'DHO814_demo.bin');
const rigolBuf = fs.readFileSync(binPath);
const wfRigol = api.parseWaveformFile(toArrayBuffer(rigolBuf), path.basename(binPath));
assert(wfRigol.parserId === 'rigol-bin', 'RIGOL .bin parserId 错误');
assert(wfRigol.channels.length === 2, 'RIGOL .bin 通道数应为 2');
assert(wfRigol.nSamples === 200000, `RIGOL .bin 点数应为 200000，实际 ${wfRigol.nSamples}`);
assert(Math.abs(wfRigol.sampleRate - 1e9) < 1, 'RIGOL .bin 采样率应为 1 GS/s');
assert(wfRigol.supportsBinaryCrop === true, 'RIGOL .bin 应支持无损 .bin 裁剪');

// Test lossless .bin crop + reparse
const croppedBin = api.buildCroppedRigolBin(toArrayBuffer(rigolBuf), wfRigol, {
  startIdx: 1000, endIdx: 2024, channelIndices: [0, 1],
});
const wfCropped = api.parseRigolBin(croppedBin);
assert(wfCropped.nSamples === 1024, `裁剪后 .bin 点数应为 1024，实际 ${wfCropped.nSamples}`);

// ------------------------------------------------------------------ 2. Keysight .bin
function makeKeysightSample() {
  const n = 512;
  const buf = Buffer.alloc(12 + 140 + 16 + n * 4);
  buf.write('AG10', 0, 'ascii');
  buf.writeInt32LE(buf.length, 4);
  buf.writeInt32LE(1, 8);
  let off = 12;
  buf.writeInt32LE(140, off);       // wHdrSize
  buf.writeInt32LE(1, off + 4);     // normal
  buf.writeInt32LE(1, off + 8);     // 1 buffer
  buf.writeInt32LE(n, off + 12);    // nPoints
  buf.writeDoubleLE(1e-6, off + 32);// xInc = 1us
  buf.writeInt32LE(1, off + 52);    // V
  buf.write('DSOX3024T:MY1234', off + 88, 'ascii');
  buf.write('VBUS', off + 112, 'ascii');
  off += 140;
  buf.writeInt32LE(16, off);        // bHdrSize
  buf.writeInt16LE(1, off + 4);     // float32
  buf.writeInt16LE(4, off + 6);
  buf.writeInt32LE(n * 4, off + 8);
  off += 16;
  for (let i = 0; i < n; i++) buf.writeFloatLE(Math.sin(2 * Math.PI * 5000 * i * 1e-6), off + i * 4);
  return buf;
}
const wfKs = api.parseWaveformFile(toArrayBuffer(makeKeysightSample()), 'keysight.bin');
assert(wfKs.parserId === 'keysight-bin', 'Keysight .bin 识别失败');
assert(wfKs.channels[0].name === 'VBUS', 'Keysight 通道名错误');
assert(wfKs.nSamples === 512, 'Keysight 点数错误');

// ------------------------------------------------------------------ 3. Siglent .bin
function makeSiglentSample() {
  const hdr = 0x800;
  const n = 400;
  const buf = Buffer.alloc(hdr + n * 2);
  buf.writeUInt32LE(2, 0);          // V2
  buf.writeUInt32LE(hdr, 4);
  buf.writeUInt32LE(1, 8);          // CH1 on
  buf.writeUInt32LE(1, 12);         // CH2 on
  buf.writeDoubleLE(1.0, 0x18);     // CH1 1V/div
  buf.writeInt32LE(8, 0x20);        // unit=1
  buf.writeDoubleLE(2.0, 0x28);     // CH2 2V/div
  buf.writeInt32LE(8, 0x30);
  buf.writeUInt32LE(n, 0xE8);       // waveLen
  buf.writeDoubleLE(10, 0xEC);      // 10 MSa/s
  buf.writeInt32LE(10, 0xF4);       // 1e6
  buf.writeUInt32LE(1, 0x104);      // int8
  buf.writeDoubleLE(25, 0x108);     // codePerDiv
  buf.write('SDS2104X Plus', 0x120, 'ascii');
  for (let i = 0; i < n; i++) {
    buf.writeInt8(Math.round(25 * Math.sin(i * 0.1)), hdr + i);
    buf.writeInt8(Math.round(25 * Math.cos(i * 0.1)), hdr + n + i);
  }
  return buf;
}
const wfSig = api.parseWaveformFile(toArrayBuffer(makeSiglentSample()), 'siglent.bin');
assert(wfSig.parserId === 'siglent-bin', 'Siglent .bin 识别失败');
assert(wfSig.channels.length === 2 && wfSig.nSamples === 400, 'Siglent 通道或点数错误');

// ------------------------------------------------------------------ 4. RIGOL .wfm
function makeRigolWfmSample() {
  const n = 256;
  const dataOff = 0x0C00;
  const buf = Buffer.alloc(dataOff + n);
  buf.writeUInt32LE(0x01FFFFFF, 0);
  buf.writeUInt16LE(0xA5A5, 4);
  buf.write('DS1054Z', 0x10, 'ascii');
  buf.writeUInt32LE(n, 0x48);
  buf.writeUInt8(0x01, 0x50);       // CH1
  buf.writeFloatLE(1e8, 0x54);      // 100 MSa/s
  buf.writeUInt32LE(dataOff, 0x68);
  buf.writeFloatLE(1.0, 0x80);      // vScale
  buf.writeFloatLE(0.0, 0x84);      // vOffset
  for (let i = 0; i < n; i++) buf[dataOff + i] = 127 + Math.round(25 * Math.sin(i * 0.2));
  return buf;
}
const wfRWfm = api.parseWaveformFile(toArrayBuffer(makeRigolWfmSample()), 'ds1054z.wfm');
assert(wfRWfm.parserId === 'rigol-wfm' && wfRWfm.nSamples === 256, 'RIGOL .wfm 解析失败');

// ------------------------------------------------------------------ 5. Tektronix .isf
function makeTekIsfSample() {
  const n = 200;
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16BE(Math.round(1000 * Math.sin(i * 0.15)), i * 2);
  const lenStr = String(data.length);
  const hdr = `:WFMPRE:BYT_NR 2;BIT_NR 16;BN_FMT RI;BYT_OR MSB;NR_PT ${n};XINCR 1e-6;XZERO 0;YMULT 0.001;YOFF 0;YZERO 0;YUNIT "V";WFID "Ch1, DC coupling";CURVE #${lenStr.length}${lenStr}`;
  return Buffer.concat([Buffer.from(hdr, 'ascii'), data]);
}
const wfTek = api.parseWaveformFile(toArrayBuffer(makeTekIsfSample()), 'tek.isf');
assert(wfTek.parserId === 'tektronix-isf' && wfTek.nSamples === 200, 'Tektronix .isf 解析失败');

// ------------------------------------------------------------------ 6. CSV / TSV
const csvText = 'time_ms,VOUT (V),IL (A)\n' +
  Array.from({ length: 128 }, (_, i) => `${(i * 0.1).toFixed(3)},${Math.sin(i * 0.2).toFixed(4)},${(0.5 * Math.cos(i * 0.2)).toFixed(4)}`).join('\n');
const wfCsv = api.parseWaveformFile(toArrayBuffer(Buffer.from(csvText, 'utf8')), 'power.csv');
assert(wfCsv.parserId === 'csv', 'CSV 解析失败');
assert(wfCsv.channels[0].unit === 'V' && wfCsv.channels[1].unit === 'A', 'CSV 通道单位解析失败');
assert(Math.abs(wfCsv.sampleInterval - 1e-4) < 1e-7, 'CSV 毫秒时间列换算失败');

// ------------------------------------------------------------------ 7. WAV (PCM16 stereo)
function makeWavSample() {
  const sr = 48000, n = 1024, ch = 2, bps = 16;
  const dataSize = n * ch * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + dataSize, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(ch, 22); buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * ch * 2, 28); buf.writeUInt16LE(ch * 2, 32); buf.writeUInt16LE(bps, 34);
  buf.write('data', 36); buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.round(16000 * Math.sin(2 * Math.PI * 1500 * i / sr));
    buf.writeInt16LE(v, 44 + i * 4);
    buf.writeInt16LE(-v, 44 + i * 4 + 2);
  }
  return buf;
}
const wfWav = api.parseWaveformFile(toArrayBuffer(makeWavSample()), 'tone.wav');
assert(wfWav.parserId === 'wav' && wfWav.channels.length === 2 && wfWav.sampleRate === 48000, 'WAV 解析失败');

// ------------------------------------------------------------------ 8. VCD
const vcdText = `$timescale 1ns $end\n$scope module top $end\n$var wire 1 ! clk $end\n$var wire 1 " data $end\n$upscope $end\n$enddefinitions $end\n#0\n0!\n0"\n#10\n1!\n1"\n#20\n0!\n#30\n1!\n0"\n#40\n0!\n`;
const wfVcd = api.parseWaveformFile(toArrayBuffer(Buffer.from(vcdText, 'utf8')), 'sim.vcd');
assert(wfVcd.parserId === 'vcd' && wfVcd.channels.length === 2 && wfVcd.channels[0].kind === 'digital', 'VCD 解析失败');

// ------------------------------------------------------------------ 9. Raw Binary
const rawBuf = Buffer.alloc(200 * 2);
for (let i = 0; i < 200; i++) rawBuf.writeInt16LE(i - 100, i * 2);
const wfRaw = api.parseRawBinary(toArrayBuffer(rawBuf), { dtype: 'int16', endian: 'le', channels: 1, sampleRate: 1e5, scale: 0.01, unit: 'A' });
assert(wfRaw.parserId === 'raw' && wfRaw.channels[0].unit === 'A' && wfRaw.nSamples === 200, 'Raw Binary 解析失败');

// ------------------------------------------------------------------ 10. FFT Peak Check
const fftRes = api.computeWindowFFT(wfWav.channels[0].samples, 0, wfWav.nSamples, wfWav.sampleRate, { window: 'hann' });
assert(fftRes && Math.abs(fftRes.peakFreq - 1500) <= fftRes.df * 1.5, `FFT 峰值频率应接近 1500 Hz，实际 ${fftRes && fftRes.peakFreq}`);

// ------------------------------------------------------------------ 11. Math Channel + Unit Inference
const mathPwr = api.createMathChannel(wfCsv, { op: 'mul', chAIdx: 0, chBIdx: 1 });
assert(mathPwr.unit === 'W', `V × A 单位推导应为 W，实际 ${mathPwr.unit}`);
assert(mathPwr.samples.length === wfCsv.nSamples, '数学通道点数不一致');

// ------------------------------------------------------------------ 12. Multi-file Append + Export CSV/JSON
const added = api.mergeAppendWaveform(wfCsv, wfWav, 'tone.wav');
assert(added.length === 2 && wfCsv.channels.length === 4, '多文件追加通道失败');
const csvOut = api.buildCroppedCsv(wfCsv, { startIdx: 0, endIdx: 10, channelIndices: [0, 1] });
assert(csvOut.startsWith('time_s,VOUT (V),IL (A)\n'), 'CSV 导出表头格式不符');
const jsonOut = JSON.parse(api.buildCroppedJson(wfCsv, { startIdx: 0, endIdx: 10, channelIndices: [0] }));
assert(jsonOut.channels[0].samples.length === 10, 'JSON 导出点数不符');

if (failures.length) {
  console.error('\n❌ 校验失败:\n  - ' + failures.join('\n  - '));
  process.exit(1);
}

console.log('✅ 全部 12 项端到端校验通过（从单文件 index.html 提取验证）：');
console.log('   1. RIGOL .bin (RG01) + 无损 .bin 裁剪回读');
console.log('   2. Keysight / Agilent .bin (AG)');
console.log('   3. Siglent SDS .bin (V2)');
console.log('   4. RIGOL .wfm (DS1000Z)');
console.log('   5. Tektronix .isf');
console.log('   6. CSV / TSV (自动时间单位与通道单位)');
console.log('   7. WAV / PCM16 立体声');
console.log('   8. VCD 数字逻辑波形');
console.log('   9. Raw Binary 自定义二进制');
console.log(`  10. 窗口 FFT 频谱峰值检测 (${fftRes.peakFreq.toFixed(1)} Hz ≈ 1500 Hz)`);
console.log('  11. 数学通道 (V × A → W)');
console.log('  12. 多文件追加对比 + CSV / JSON 导出');
