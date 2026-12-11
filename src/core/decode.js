// ============================================================
// DIGITAL PROTOCOL DECODER (UART / I2C / SPI)
// Works on both digital (VCD) and analog oscilloscope channels
// via configurable logic threshold binarization.
// ============================================================

function formatDecodedByte(val) {
  const hex = '0x' + val.toString(16).toUpperCase().padStart(2, '0');
  if (val >= 0x20 && val <= 0x7E) {
    return `${hex} '${String.fromCharCode(val)}'`;
  }
  return hex;
}

function getLogicBit(ch, idx, threshold) {
  const v = getChannelDisplayValue(ch, idx);
  if (!Number.isFinite(v)) return 0;
  return v >= threshold ? 1 : 0;
}

function autoChannelThreshold(ch) {
  const scale = Number.isFinite(ch.scale) ? ch.scale : 1;
  const offset = Number.isFinite(ch.offset) ? ch.offset : 0;
  const lo = ch.min * scale + offset;
  const hi = ch.max * scale + offset;
  return (lo + hi) * 0.5;
}

function decodeUART(ch, options = {}) {
  if (!ch || !ch.samples || ch.samples.length < 16) return [];
  const baud = Number(options.baudRate) > 0 ? Number(options.baudRate) : 115200;
  const dataBits = parseInt(options.dataBits, 10) || 8;
  const threshold = Number.isFinite(options.threshold) ? options.threshold : autoChannelThreshold(ch);
  const dt = ch.sampleInterval;
  const samplesPerBit = 1.0 / (baud * dt);
  if (samplesPerBit < 2) return [];

  const n = ch.samples.length;
  const frames = [];
  let i = 1;

  while (i < n - Math.ceil(samplesPerBit * (dataBits + 1.5)) && frames.length < 500) {
    const prev = getLogicBit(ch, i - 1, threshold);
    const cur = getLogicBit(ch, i, threshold);
    // Start bit: falling edge 1 -> 0
    if (prev === 1 && cur === 0) {
      const startIdx = i;
      // Verify start bit is still low at 0.5 bit time
      const midStart = Math.round(startIdx + samplesPerBit * 0.5);
      if (getLogicBit(ch, midStart, threshold) === 0) {
        let byteVal = 0;
        for (let b = 0; b < dataBits; b++) {
          const sampleIdx = Math.round(startIdx + samplesPerBit * (1.5 + b));
          if (sampleIdx >= n) break;
          if (getLogicBit(ch, sampleIdx, threshold)) byteVal |= (1 << b);
        }
        const stopIdx = Math.round(startIdx + samplesPerBit * (1.5 + dataBits));
        const stopOk = stopIdx < n && getLogicBit(ch, stopIdx, threshold) === 1;
        const endIdx = Math.min(n - 1, Math.round(startIdx + samplesPerBit * (2 + dataBits)));
        frames.push({
          protocol: 'UART',
          startIdx,
          endIdx,
          value: byteVal,
          ok: stopOk,
          label: formatDecodedByte(byteVal) + (stopOk ? '' : ' !ERR'),
        });
        i = Math.max(i + 1, Math.round(startIdx + samplesPerBit * (1.5 + dataBits)));
        continue;
      }
    }
    i++;
  }
  return frames;
}

function decodeI2C(sclCh, sdaCh, options = {}) {
  if (!sclCh || !sdaCh) return [];
  const n = Math.min(sclCh.samples.length, sdaCh.samples.length);
  const thrScl = Number.isFinite(options.threshold) ? options.threshold : autoChannelThreshold(sclCh);
  const thrSda = Number.isFinite(options.threshold) ? options.threshold : autoChannelThreshold(sdaCh);

  const frames = [];
  let inTx = false;
  let expectAddr = false;
  let bitCount = 0;
  let curByte = 0;
  let byteStart = 0;

  let prevScl = getLogicBit(sclCh, 0, thrScl);
  let prevSda = getLogicBit(sdaCh, 0, thrSda);

  for (let i = 1; i < n && frames.length < 500; i++) {
    const scl = getLogicBit(sclCh, i, thrScl);
    const sda = getLogicBit(sdaCh, i, thrSda);

    // START: SDA falls while SCL is high
    if (scl === 1 && prevScl === 1 && prevSda === 1 && sda === 0) {
      inTx = true;
      expectAddr = true;
      bitCount = 0;
      curByte = 0;
      byteStart = i;
      frames.push({ protocol: 'I2C', startIdx: i, endIdx: i + 1, label: 'START', ok: true, kind: 'ctrl' });
    }
    // STOP: SDA rises while SCL is high
    else if (scl === 1 && prevScl === 1 && prevSda === 0 && sda === 1) {
      inTx = false;
      frames.push({ protocol: 'I2C', startIdx: i, endIdx: i + 1, label: 'STOP', ok: true, kind: 'ctrl' });
    }
    // Data bit on SCL rising edge
    else if (inTx && prevScl === 0 && scl === 1) {
      if (bitCount === 0) byteStart = i;
      if (bitCount < 8) {
        curByte = (curByte << 1) | sda;
        bitCount++;
      } else {
        // 9th clock = ACK (0) / NACK (1)
        const ack = sda === 0;
        let label;
        if (expectAddr) {
          const addr = curByte >> 1;
          const rw = (curByte & 1) ? 'R' : 'W';
          label = `0x${addr.toString(16).toUpperCase().padStart(2, '0')}:${rw} ${ack ? 'ACK' : 'NACK'}`;
          expectAddr = false;
        } else {
          label = `${formatDecodedByte(curByte)} ${ack ? 'ACK' : 'NACK'}`;
        }
        frames.push({
          protocol: 'I2C',
          startIdx: byteStart,
          endIdx: i,
          value: curByte,
          ok: ack,
          label,
        });
        bitCount = 0;
        curByte = 0;
      }
    }

    prevScl = scl;
    prevSda = sda;
  }
  return frames;
}

function decodeSPI(sclkCh, mosiCh, csCh, options = {}) {
  const misoCh = options.misoCh || null;
  if (!sclkCh || (!mosiCh && !misoCh)) return [];
  const n = Math.min(
    sclkCh.samples.length,
    mosiCh ? mosiCh.samples.length : Infinity,
    misoCh ? misoCh.samples.length : Infinity,
    csCh ? csCh.samples.length : Infinity
  );
  const thrClk = Number.isFinite(options.threshold) ? options.threshold : autoChannelThreshold(sclkCh);
  const thrMosi = mosiCh ? (Number.isFinite(options.threshold) ? options.threshold : autoChannelThreshold(mosiCh)) : 0.5;
  const thrMiso = misoCh ? (Number.isFinite(options.threshold) ? options.threshold : autoChannelThreshold(misoCh)) : 0.5;
  const thrCs = csCh ? (Number.isFinite(options.threshold) ? options.threshold : autoChannelThreshold(csCh)) : 0.5;
  const cpol = options.cpol ? 1 : 0;
  const cpha = options.cpha ? 1 : 0;
  // Mode 0 (0,0) & Mode 3 (1,1) sample on rising edge; Mode 1 (0,1) & Mode 2 (1,0) sample on falling edge
  const sampleOnFalling = (cpol ^ cpha) === 1;
  const csInactiveLevel = options.csActiveHigh ? 0 : 1;

  const frames = [];
  let bitCount = 0;
  let curMosi = 0;
  let curMiso = 0;
  let byteStart = 0;
  let prevClk = getLogicBit(sclkCh, 0, thrClk);

  for (let i = 1; i < n && frames.length < 500; i++) {
    if (csCh && getLogicBit(csCh, i, thrCs) === csInactiveLevel) {
      bitCount = 0;
      curMosi = 0;
      curMiso = 0;
      prevClk = getLogicBit(sclkCh, i, thrClk);
      continue;
    }
    const clk = getLogicBit(sclkCh, i, thrClk);
    const edge = sampleOnFalling ? (prevClk === 1 && clk === 0) : (prevClk === 0 && clk === 1);
    if (edge) {
      if (bitCount === 0) byteStart = i;
      if (mosiCh) curMosi = (curMosi << 1) | getLogicBit(mosiCh, i, thrMosi);
      if (misoCh) curMiso = (curMiso << 1) | getLogicBit(misoCh, i, thrMiso);
      bitCount++;
      if (bitCount === 8) {
        let label;
        if (mosiCh && misoCh) {
          const mh = '0x' + curMosi.toString(16).toUpperCase().padStart(2, '0');
          const sh = '0x' + curMiso.toString(16).toUpperCase().padStart(2, '0');
          label = `MOSI:${mh} MISO:${sh}`;
        } else if (mosiCh) {
          label = formatDecodedByte(curMosi);
        } else {
          label = formatDecodedByte(curMiso);
        }
        frames.push({
          protocol: 'SPI',
          startIdx: byteStart,
          endIdx: i,
          value: mosiCh ? curMosi : curMiso,
          mosi: mosiCh ? curMosi : undefined,
          miso: misoCh ? curMiso : undefined,
          ok: true,
          label,
        });
        bitCount = 0;
        curMosi = 0;
        curMiso = 0;
      }
    }
    prevClk = clk;
  }
  return frames;
}
