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
    buildKeysightBin,
    buildCroppedCsv,
    buildCroppedJson,
    generateDemoWaveform,
    computeWindowMeasurements,
    searchWaveformEvents,
    decodeUART,
    decodeI2C,
    decodeSPI,
    decodeCAN,
    decodeI2S,
    decodeOneWire,
    buildSessionSnapshot,
    applySessionSnapshotToWaveform,
    formatHexPreview,
    t,
    WORKER_PARSER_SOURCE,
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
const jsonOut = JSON.parse(api.buildCroppedJson(wfCsv, {
  startIdx: 0,
  endIdx: 10,
  channelIndices: [0],
  markers: [{ id: 1, idx: 5, label: 'M1' }],
}));
assert(jsonOut.channels[0].samples.length === 10, 'JSON 导出点数不符');
assert(Array.isArray(jsonOut.markers) && jsonOut.markers.length === 1 && jsonOut.markers[0].label === 'M1', 'JSON 导出书签丢失');

// ------------------------------------------------------------------ 13. Demo Waveform Generator + Generic .bin Encode Round-Trip
const wfDemo = api.generateDemoWaveform();
assert(wfDemo && wfDemo.channels.length === 4, `演示波形通道数应为 4，实际 ${wfDemo && wfDemo.channels.length}`);
assert(wfDemo.nSamples === 50000 && wfDemo.sampleRate === 10e6, '演示波形点数或采样率不符');
const demoBin = api.buildCroppedRigolBin(null, wfDemo, {
  startIdx: 100, endIdx: 612, channelIndices: [0, 1, 2, 3],
});
const wfDemoRoundTrip = api.parseRigolBin(demoBin);
assert(wfDemoRoundTrip.nSamples === 512, `通用编码 .bin 回读点数应为 512，实际 ${wfDemoRoundTrip.nSamples}`);
assert(wfDemoRoundTrip.channels.length === 4, `通用编码 .bin 回读通道数应为 4，实际 ${wfDemoRoundTrip.channels.length}`);
assert(wfDemoRoundTrip.channels[0].name === 'SW' && wfDemoRoundTrip.channels[3].name === 'UART_TX', `通用编码 .bin 通道名未保留: ${wfDemoRoundTrip.channels.map(c => c.name).join(',')}`);
assert(Math.abs(wfDemoRoundTrip.sampleRate - wfDemo.sampleRate) < 1, '通用编码 .bin 采样率不一致');
assert(Math.abs(wfDemoRoundTrip.channels[0].samples[0] - wfDemo.channels[0].samples[100]) < 1e-4, '通用编码 .bin 采样值回读不一致');

// Keysight AG10 .bin export + round-trip parse
const demoKsBin = api.buildKeysightBin(wfDemo, {
  startIdx: 100, endIdx: 612, channelIndices: [0, 1, 2, 3],
});
const wfDemoKsRoundTrip = api.parseWaveformFile(demoKsBin, 'demo_ks.bin');
assert(wfDemoKsRoundTrip.parserId === 'keysight-bin', `Keysight AG10 导出回读识别失败: ${wfDemoKsRoundTrip.parserId}`);
assert(wfDemoKsRoundTrip.nSamples === 512, `Keysight AG10 回读点数应为 512，实际 ${wfDemoKsRoundTrip.nSamples}`);
assert(wfDemoKsRoundTrip.channels.length === 4, `Keysight AG10 回读通道数应为 4，实际 ${wfDemoKsRoundTrip.channels.length}`);
assert(wfDemoKsRoundTrip.channels[0].name === 'SW' && wfDemoKsRoundTrip.channels[2].unit === 'A', `Keysight AG10 通道名或单位未保留: ${wfDemoKsRoundTrip.channels.map(c => c.name + '/' + c.unit).join(',')}`);
assert(Math.abs(wfDemoKsRoundTrip.sampleRate - wfDemo.sampleRate) < 1, 'Keysight AG10 采样率不一致');
assert(Math.abs(wfDemoKsRoundTrip.channels[1].samples[0] - wfDemo.channels[1].samples[100]) < 1e-4, 'Keysight AG10 采样值回读不一致');

// ------------------------------------------------------------------ 14. Auto Waveform Measurements
const measSw = api.computeWindowMeasurements(wfDemo.channels[0], 0, wfDemo.nSamples);
assert(measSw && Math.abs(measSw.freq - 50000) < 1500, `SW 自动测频应接近 50 kHz，实际 ${measSw && measSw.freq}`);
assert(measSw && Math.abs(measSw.duty - 42) < 5, `SW 占空比应接近 42%，实际 ${measSw && measSw.duty}`);
assert(measSw && Number.isFinite(measSw.rms) && measSw.rms > 5, 'SW RMS 计算异常');
assert(measSw && Number.isFinite(measSw.riseTime) && measSw.riseTime > 0, 'SW 上升时间计算异常');
assert(measSw && Number.isFinite(measSw.fallTime) && measSw.fallTime > 0, 'SW 下降时间计算异常');

// ------------------------------------------------------------------ 15. Event / Glitch Search
const hiGlitches = api.searchWaveformEvents(wfDemo.channels[1], { mode: 'above', threshold: 5.2 });
assert(hiGlitches.length === 1 && Math.abs(hiGlitches[0] - 14230) < 40, `VOUT 高毛刺检索异常: ${JSON.stringify(hiGlitches)}`);
const loGlitches = api.searchWaveformEvents(wfDemo.channels[1], { mode: 'below', threshold: 4.8 });
assert(loGlitches.length === 1 && Math.abs(loGlitches[0] - 36830) < 40, `VOUT 低毛刺检索异常: ${JSON.stringify(loGlitches)}`);

// ------------------------------------------------------------------ 16. Protocol Decoders (UART / I2C / SPI)
const uartFrames = api.decodeUART(wfDemo.channels[3], { baudRate: 115200, threshold: 1.65 });
const uartText = uartFrames.map(f => String.fromCharCode(f.value)).join('');
assert(uartFrames.length === 8 && uartText === 'OK\r\nOK\r\n', `UART 解码结果不符: "${uartText}" (${uartFrames.length} 帧)`);

// Synthetic I2C: START -> 0xA0 (addr 0x50 W) + ACK -> 0x42 + ACK -> STOP
function makeI2CSynthetic() {
  const scl = [], sda = [];
  const push = (c, d, rep = 4) => { for (let k = 0; k < rep; k++) { scl.push(c); sda.push(d); } };
  push(1, 1, 8);               // idle
  push(1, 0, 4); push(0, 0, 4);// START
  const sendByte = (byte, ackBit) => {
    for (let b = 7; b >= 0; b--) {
      const bit = (byte >> b) & 1;
      push(0, bit, 3); push(1, bit, 4); push(0, bit, 3);
    }
    push(0, ackBit, 3); push(1, ackBit, 4); push(0, ackBit, 3);
  };
  sendByte(0xA0, 0);
  sendByte(0x42, 0);
  push(0, 0, 4); push(1, 0, 4); push(1, 1, 8); // STOP
  return [
    { samples: Float32Array.from(scl), min: 0, max: 1, scale: 1, offset: 0, sampleInterval: 1e-6 },
    { samples: Float32Array.from(sda), min: 0, max: 1, scale: 1, offset: 0, sampleInterval: 1e-6 },
  ];
}
const [i2cScl, i2cSda] = makeI2CSynthetic();
const i2cFrames = api.decodeI2C(i2cScl, i2cSda, { threshold: 0.5 });
assert(
  i2cFrames.length === 4 &&
  i2cFrames[0].label === 'START' &&
  i2cFrames[1].label === '0x50:W ACK' &&
  i2cFrames[2].value === 0x42 &&
  i2cFrames[3].label === 'STOP',
  `I2C 解码异常: ${JSON.stringify(i2cFrames.map(f => f.label))}`
);

// Synthetic SPI: CS=0, full-duplex MOSI=0xA5 & MISO=0x3C MSB-first on SCLK rising edge
function makeSPISynthetic() {
  const clk = [], mosi = [], miso = [], cs = [];
  const push = (c, m, mi, s, rep = 4) => { for (let k = 0; k < rep; k++) { clk.push(c); mosi.push(m); miso.push(mi); cs.push(s); } };
  push(0, 0, 0, 1, 6);
  push(0, 0, 0, 0, 4);
  const valMosi = 0xA5, valMiso = 0x3C;
  for (let b = 7; b >= 0; b--) {
    const bm = (valMosi >> b) & 1;
    const bs = (valMiso >> b) & 1;
    push(0, bm, bs, 0, 3); push(1, bm, bs, 0, 4); push(0, bm, bs, 0, 3);
  }
  push(0, 0, 0, 1, 6);
  return [
    { samples: Float32Array.from(clk), min: 0, max: 1, scale: 1, offset: 0, sampleInterval: 1e-6 },
    { samples: Float32Array.from(mosi), min: 0, max: 1, scale: 1, offset: 0, sampleInterval: 1e-6 },
    { samples: Float32Array.from(miso), min: 0, max: 1, scale: 1, offset: 0, sampleInterval: 1e-6 },
    { samples: Float32Array.from(cs), min: 0, max: 1, scale: 1, offset: 0, sampleInterval: 1e-6 },
  ];
}
const [spiClk, spiMosi, spiMiso, spiCs] = makeSPISynthetic();
const spiFrames = api.decodeSPI(spiClk, spiMosi, spiCs, { misoCh: spiMiso, threshold: 0.5, cpol: 0, cpha: 0 });
assert(spiFrames.length === 1 && spiFrames[0].mosi === 0xA5 && spiFrames[0].miso === 0x3C, `SPI 全双工解码异常: ${JSON.stringify(spiFrames)}`);
const spiMisoOnly = api.decodeSPI(spiClk, null, spiCs, { misoCh: spiMiso, threshold: 0.5, cpol: 0, cpha: 0 });
assert(spiMisoOnly.length === 1 && spiMisoOnly[0].miso === 0x3C, `SPI 仅 MISO 解码异常: ${JSON.stringify(spiMisoOnly)}`);

// ------------------------------------------------------------------ 17. Inline Web Worker Parser Bundle
assert(typeof api.WORKER_PARSER_SOURCE === 'string' && api.WORKER_PARSER_SOURCE.length > 5000, 'WORKER_PARSER_SOURCE 未正确注入');
try {
  new Function(api.WORKER_PARSER_SOURCE);
} catch (err) {
  assert(false, `WORKER_PARSER_SOURCE 语法校验失败: ${err.message}`);
}

// ------------------------------------------------------------------ 18. Teledyne LeCroy .trc (WAVEDESC)
function makeLeCroySample() {
  const n = 256;
  const hdr = 346;
  const buf = Buffer.alloc(hdr + n * 2);
  buf.write('WAVEDESC', 0, 'ascii');
  buf.write('LECROY_2_3', 16, 'ascii');
  buf.writeUInt16LE(1, 32);       // word (int16)
  buf.writeUInt16LE(1, 34);       // LOFIRST (LE)
  buf.writeInt32LE(hdr, 36);      // waveDescLen
  buf.writeInt32LE(n * 2, 60);    // waveArray1Len
  buf.write('HDO6054A', 76, 'ascii');
  buf.writeInt32LE(n, 116);       // waveArrayCount
  buf.writeFloatLE(0.001, 156);   // verticalGain = 1 mV/code
  buf.writeFloatLE(0.0, 160);     // verticalOffset
  buf.writeFloatLE(1e-6, 176);    // horizInterval = 1 us
  buf.writeDoubleLE(0.0, 180);
  buf.write('V', 196, 'ascii');
  buf.writeUInt16LE(1, 344);      // C2
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(1500 * Math.sin(i * 0.1)), hdr + i * 2);
  return buf;
}
const wfLc = api.parseWaveformFile(toArrayBuffer(makeLeCroySample()), 'trace.trc');
assert(wfLc.parserId === 'lecroy-trc', `LeCroy .trc 识别失败: ${wfLc.parserId}`);
assert(wfLc.nSamples === 256 && wfLc.channels[0].name === 'C2', 'LeCroy .trc 点数或通道名错误');
assert(Math.abs(wfLc.sampleRate - 1e6) < 1, 'LeCroy .trc 采样率错误');

// ------------------------------------------------------------------ 19. OWON .bin (SPBV)
function makeOwonSample() {
  const n = 200;
  const chHdr = 51;
  const chBlock = chHdr + n * 2;
  const buf = Buffer.alloc(10 + chBlock);
  buf.write('SPBV01', 0, 'ascii');
  buf.writeInt32LE(buf.length, 6);
  const off = 10;
  buf.write('CH1', off, 'ascii');
  buf.writeInt32LE(chBlock, off + 3);
  buf.writeInt32LE(n, off + 7);
  buf.writeInt32LE(8, off + 19);    // timebaseIdx
  buf.writeInt32LE(0, off + 23);    // zeroOffset
  buf.writeInt32LE(8, off + 27);    // 1V/div
  buf.writeInt32LE(0, off + 31);    // 1x
  buf.writeFloatLE(2.0, off + 35);  // 2 us/pt -> 500 kSa/s
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(2560 * Math.sin(i * 0.1)), off + chHdr + i * 2);
  return buf;
}
const wfOwon = api.parseWaveformFile(toArrayBuffer(makeOwonSample()), 'owon.bin');
assert(wfOwon.parserId === 'owon-bin', `OWON .bin 识别失败: ${wfOwon.parserId}`);
assert(wfOwon.nSamples === 200 && Math.abs(wfOwon.sampleRate - 5e5) < 10, 'OWON .bin 参数解析错误');

// ------------------------------------------------------------------ 20. GW Instek .lsf
function makeGwInstekSample() {
  const n = 128;
  const head = `Format,0.08;Memory Length,${n};Vertical Scale,1.0;Vertical Position,0;Sampling Period,1e-6;Horizontal Scale,1e-5;Source,CH1;Model,GDS-2204E;`;
  const dataBytes = n * 2;
  const lenStr = String(dataBytes);
  const prefix = Buffer.from(`${head}#${lenStr.length}${lenStr}`, 'ascii');
  const payload = Buffer.alloc(dataBytes);
  for (let i = 0; i < n; i++) payload.writeInt16LE(Math.round(25 * Math.sin(i * 0.2)), i * 2);
  return Buffer.concat([prefix, payload]);
}
const wfGw = api.parseWaveformFile(toArrayBuffer(makeGwInstekSample()), 'ds0001.lsf');
assert(wfGw.parserId === 'gwinstek-lsf', `GW Instek .lsf 识别失败: ${wfGw.parserId}`);
assert(wfGw.nSamples === 128 && Math.abs(wfGw.sampleRate - 1e6) < 1, 'GW Instek .lsf 参数错误');

// ------------------------------------------------------------------ 21. Rohde & Schwarz .bin
function makeRsSample() {
  const n = 160;
  const hdr = 64;
  const buf = Buffer.alloc(hdr + n * 2 * 4);
  buf.write('RSWFM', 0, 'ascii');
  buf.writeUInt32LE(2, 8);
  buf.writeUInt32LE(n, 12);
  buf.writeDoubleLE(1e-7, 16); // 10 MSa/s
  buf.writeDoubleLE(0, 24);
  buf.write('RTM3004', 32, 'ascii');
  for (let i = 0; i < n; i++) {
    buf.writeFloatLE(Math.sin(i * 0.1), hdr + i * 4);
    buf.writeFloatLE(Math.cos(i * 0.1), hdr + (n + i) * 4);
  }
  return buf;
}
const wfRs = api.parseWaveformFile(toArrayBuffer(makeRsSample()), 'rtm3004.bin');
assert(wfRs.parserId === 'rs-bin', `R&S .bin 识别失败: ${wfRs.parserId}`);
assert(wfRs.channels.length === 2 && wfRs.nSamples === 160, 'R&S .bin 通道或点数错误');

// ------------------------------------------------------------------ 22. Extended Protocol Decoders (CAN / I2S / 1-Wire)
function makeCanSynthetic() {
  const spb = 10;
  const bits = [];
  const rawFields = [];
  const pushBits = (val, cnt) => { for (let k = cnt - 1; k >= 0; k--) rawFields.push((val >> k) & 1); };
  pushBits(0, 1);     // SOF
  pushBits(0x123, 11);// Standard ID
  pushBits(0, 1);     // RTR=0
  pushBits(0, 1);     // IDE=0
  pushBits(0, 1);     // r0=0
  pushBits(2, 4);     // DLC=2
  pushBits(0xAB, 8);
  pushBits(0xCD, 8);
  // Compute CRC-15
  let crc = 0;
  for (const b of rawFields) {
    const nxt = ((crc >> 14) & 1) ^ b;
    crc = (crc << 1) & 0x7FFF;
    if (nxt) crc ^= 0x4599;
  }
  pushBits(crc, 15);
  // Apply bit-stuffing
  const stuffed = [];
  let last = -1, run = 0;
  for (const b of rawFields) {
    stuffed.push(b);
    if (b === last) run++; else { last = b; run = 1; }
    if (run === 5) { stuffed.push(b ^ 1); last = b ^ 1; run = 1; }
  }
  // Idle high + stuffed + CRC delim (1) + ACK (0) + ACK delim (1) + EOF (7x1)
  for (let k = 0; k < 8; k++) bits.push(1);
  for (const b of stuffed) bits.push(b);
  bits.push(1, 0, 1, 1, 1, 1, 1, 1, 1, 1);
  const samples = new Float32Array(bits.length * spb);
  for (let bi = 0; bi < bits.length; bi++) {
    for (let s = 0; s < spb; s++) samples[bi * spb + s] = bits[bi] ? 3.3 : 0;
  }
  return { samples, min: 0, max: 3.3, scale: 1, offset: 0, sampleInterval: 1 / (500000 * spb) };
}
const canFrames = api.decodeCAN(makeCanSynthetic(), { baudRate: 500000, threshold: 1.65 });
assert(canFrames.length === 1 && canFrames[0].id === 0x123 && canFrames[0].ok && canFrames[0].data[0] === 0xAB && canFrames[0].data[1] === 0xCD, `CAN 解码异常: ${JSON.stringify(canFrames)}`);

function makeI2SSynthetic() {
  const bclk = [], ws = [], sd = [];
  const pushBit = (w, d) => {
    for (let k = 0; k < 2; k++) { bclk.push(0); ws.push(w); sd.push(d); }
    for (let k = 0; k < 2; k++) { bclk.push(1); ws.push(w); sd.push(d); }
  };
  // Initial R idle -> switch to L (0), 1-BCLK Philips delay, then 16-bit 0x1234 -> switch to R (1)
  pushBit(1, 0);
  pushBit(0, 0); // WS changes to 0; delay slot
  const wordL = 0x1234;
  for (let b = 15; b >= 0; b--) pushBit(b === 0 ? 1 : 0, (wordL >> b) & 1);
  pushBit(1, 0);
  return [
    { samples: Float32Array.from(bclk), min: 0, max: 1, scale: 1, offset: 0, sampleInterval: 1e-6 },
    { samples: Float32Array.from(ws), min: 0, max: 1, scale: 1, offset: 0, sampleInterval: 1e-6 },
    { samples: Float32Array.from(sd), min: 0, max: 1, scale: 1, offset: 0, sampleInterval: 1e-6 },
  ];
}
const [i2sB, i2sW, i2sD] = makeI2SSynthetic();
const i2sFrames = api.decodeI2S(i2sB, i2sW, i2sD, { threshold: 0.5, wordBits: 16 });
assert(i2sFrames.length >= 1 && i2sFrames[0].channel === 'L' && i2sFrames[0].value === 0x1234, `I2S 解码异常: ${JSON.stringify(i2sFrames)}`);

function makeOneWireSynthetic() {
  // 1 sample = 1 us
  const arr = [];
  const push = (v, us) => { for (let k = 0; k < us; k++) arr.push(v); };
  push(1, 50);
  push(0, 480); // Reset
  push(1, 30);
  push(0, 100); // Presence
  push(1, 200);
  // Send 0xCC (Skip ROM) LSB-first: 0,0,1,1,0,0,1,1
  const byteVal = 0xCC;
  for (let b = 0; b < 8; b++) {
    const bit = (byteVal >> b) & 1;
    push(0, bit ? 6 : 60);
    push(1, bit ? 64 : 10);
  }
  push(1, 50);
  return { samples: Float32Array.from(arr), min: 0, max: 1, scale: 1, offset: 0, sampleInterval: 1e-6 };
}
const owFrames = api.decodeOneWire(makeOneWireSynthetic(), { threshold: 0.5 });
assert(owFrames.length === 2 && owFrames[0].ok && owFrames[1].value === 0xCC, `1-Wire 解码异常: ${JSON.stringify(owFrames)}`);

// ------------------------------------------------------------------ 23. Session Snapshot + Hex Diag + i18n
const sessSnap = api.buildSessionSnapshot({
  waveform: wfDemo,
  fileName: 'demo_buck_uart.sim',
  globalZoom: { tStart: 100, tEnd: 2000 },
  overlayMode: true,
  normalizeOverlay: false,
  yLocked: true,
  timeAxisMode: 'relative',
  cursors: { enabled: true, t1Idx: 200, t2Idx: 800 },
  markers: [{ id: 1, idx: 500, label: 'M1' }],
  decoders: [],
});
assert(sessSnap.schema === 'waveform-viewer-project' && sessSnap.markers.length === 1, '工作区快照生成异常');
const hexText = api.formatHexPreview(toArrayBuffer(rigolBuf), 32);
assert(hexText.includes('52 47 30 31') && hexText.includes('RG01'), `Hex 诊断预览异常: ${hexText}`);
assert(typeof api.t === 'function' && api.t('menuFile').length > 0, 'i18n 函数异常');

if (failures.length) {
  console.error('\n❌ 校验失败:\n  - ' + failures.join('\n  - '));
  process.exit(1);
}

console.log('✅ 全部 23 项端到端校验通过（从单文件 index.html 提取验证）：');
console.log('   1. RIGOL .bin (RG01) + 无损 .bin 裁剪回读');
console.log('   2. Keysight / Agilent .bin (AG)');
console.log('   3. Siglent SDS .bin (V2)');
console.log('   4. RIGOL .wfm (DS1000Z)');
console.log('   5. Tektronix .isf');
console.log('   6. CSV / TSV (流式分块 + 自动时间与通道单位)');
console.log('   7. WAV / PCM16 立体声');
console.log('   8. VCD 数字逻辑波形');
console.log('   9. Raw Binary 自定义二进制');
console.log(`  10. 窗口 FFT 频谱峰值检测 (${fftRes.peakFreq.toFixed(1)} Hz ≈ 1500 Hz)`);
console.log('  11. 数学通道 (V × A → W)');
console.log('  12. 多文件追加对比 + CSV / JSON (含书签) 导出');
console.log('  13. 内置演示波形 + 通用 RIGOL .bin & Keysight AG10 .bin 编码回读');
console.log(`  14. 自动参数测量 (Freq ${(measSw.freq / 1000).toFixed(2)} kHz, Duty ${measSw.duty.toFixed(1)}%, RMS ${measSw.rms.toFixed(2)} V)`);
console.log('  15. 事件 / 毛刺检索 (VOUT 高/低毛刺精确定位)');
console.log('  16. 数字协议解码 (UART / I2C / SPI)');
console.log(`  17. 内联 Blob Web Worker 解析包注入与语法校验 (${(api.WORKER_PARSER_SOURCE.length / 1024).toFixed(1)} KB)`);
console.log('  18. Teledyne LeCroy .trc (WAVEDESC)');
console.log('  19. OWON .bin (SPBV)');
console.log('  20. GW Instek .lsf');
console.log('  21. Rohde & Schwarz .bin (RSWFM)');
console.log('  22. 扩展协议解码 (CAN 2.0A 0x123 / I2S L:0x1234 / 1-Wire RESET+0xCC)');
console.log('  23. 工作区快照 (.wvproj) + Hex 诊断预览 + i18n 双语字典');
