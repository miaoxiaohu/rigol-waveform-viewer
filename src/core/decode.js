// ============================================================
// DIGITAL PROTOCOL DECODER (UART / I2C / SPI / CAN / I2S / 1-Wire)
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

function canCrc15Step(crc, bit) {
  const nxt = ((crc >> 14) & 1) ^ bit;
  crc = (crc << 1) & 0x7FFF;
  if (nxt) crc ^= 0x4599;
  return crc;
}

function decodeCAN(ch, options = {}) {
  if (!ch || !ch.samples || ch.samples.length < 32) return [];
  const baud = Number(options.baudRate) > 0 ? Number(options.baudRate) : 500000;
  const threshold = Number.isFinite(options.threshold) ? options.threshold : autoChannelThreshold(ch);
  const dt = ch.sampleInterval;
  const spb = 1.0 / (baud * dt);
  if (spb < 2) return [];

  const n = ch.samples.length;
  const frames = [];
  let i = 1;

  while (i < n - Math.ceil(spb * 40) && frames.length < 300) {
    // SOF: recessive (1) -> dominant (0)
    if (getLogicBit(ch, i - 1, threshold) === 1 && getLogicBit(ch, i, threshold) === 0) {
      const startIdx = i;
      const mid0 = Math.round(startIdx + spb * 0.5);
      if (mid0 >= n || getLogicBit(ch, mid0, threshold) !== 0) { i++; continue; }

      // Read raw bits with CAN bit-destuffing until we have header + payload + CRC
      const bits = [];
      let rawIdx = 0;
      let lastBit = 0;
      let runLen = 1;
      let stuffErr = false;
      const readNextBit = (destuff) => {
        rawIdx++;
        const sIdx = Math.round(startIdx + spb * (0.5 + rawIdx));
        if (sIdx >= n) return -1;
        let b = getLogicBit(ch, sIdx, threshold);
        if (destuff && runLen === 5) {
          if (b === lastBit) stuffErr = true;
          lastBit = b;
          runLen = 1;
          rawIdx++;
          const sIdx2 = Math.round(startIdx + spb * (0.5 + rawIdx));
          if (sIdx2 >= n) return -1;
          b = getLogicBit(ch, sIdx2, threshold);
        }
        if (b === lastBit) runLen++;
        else { lastBit = b; runLen = 1; }
        return b;
      };

      const readBits = (cnt, destuff = true) => {
        let v = 0;
        for (let k = 0; k < cnt; k++) {
          const b = readNextBit(destuff);
          if (b < 0) return null;
          bits.push(b);
          v = (v << 1) | b;
        }
        return v;
      };

      // Include SOF (0) in CRC stream
      let crc = canCrc15Step(0, 0);
      const feedCrc = (val, nBits) => {
        for (let k = nBits - 1; k >= 0; k--) crc = canCrc15Step(crc, (val >> k) & 1);
      };

      const id11 = readBits(11, true);
      const rtrOrSrr = readBits(1, true);
      const ide = readBits(1, true);
      if (id11 === null || rtrOrSrr === null || ide === null) break;
      feedCrc(id11, 11);
      feedCrc(rtrOrSrr, 1);
      feedCrc(ide, 1);

      let frameId = id11;
      let extended = false;
      let rtr = rtrOrSrr;
      if (ide === 1) {
        extended = true;
        const id18 = readBits(18, true);
        const rtrExt = readBits(1, true);
        const r1 = readBits(1, true);
        const r0 = readBits(1, true);
        if (id18 === null || rtrExt === null || r1 === null || r0 === null) break;
        frameId = ((id11 << 18) | id18) >>> 0;
        rtr = rtrExt;
        feedCrc(id18, 18);
        feedCrc(rtrExt, 1);
        feedCrc(r1, 1);
        feedCrc(r0, 1);
      } else {
        const r0 = readBits(1, true);
        if (r0 === null) break;
        feedCrc(r0, 1);
      }

      const dlcRaw = readBits(4, true);
      if (dlcRaw === null) break;
      feedCrc(dlcRaw, 4);
      const dlc = Math.min(8, dlcRaw);
      const data = [];
      if (!rtr) {
        for (let b = 0; b < dlc; b++) {
          const byteVal = readBits(8, true);
          if (byteVal === null) { data.length = 0; break; }
          data.push(byteVal);
          feedCrc(byteVal, 8);
        }
      }
      const rxCrc = readBits(15, true);
      const crcDelim = readBits(1, false);
      const ackSlot = readBits(1, false);
      if (rxCrc === null || crcDelim === null || ackSlot === null) break;

      const crcOk = !stuffErr && (rxCrc === crc);
      const ack = ackSlot === 0;
      const ok = crcOk && ack;
      const idHex = '0x' + frameId.toString(16).toUpperCase().padStart(extended ? 8 : 3, '0');
      const dataStr = rtr ? 'RTR' : data.map(b => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
      const errTag = !crcOk ? ' !CRC' : (!ack ? ' NACK' : '');
      const endIdx = Math.min(n - 1, Math.round(startIdx + spb * (rawIdx + 2)));

      frames.push({
        protocol: 'CAN',
        startIdx,
        endIdx,
        id: frameId,
        extended,
        dlc,
        data,
        crcOk,
        ack,
        ok,
        label: `ID:${idHex} [${dlc}] ${dataStr}${errTag}`.trim(),
      });
      i = Math.max(i + 1, endIdx + Math.round(spb * 3));
      continue;
    }
    i++;
  }
  return frames;
}

function decodeI2S(bclkCh, wsCh, sdCh, options = {}) {
  if (!bclkCh || !wsCh || !sdCh) return [];
  const n = Math.min(bclkCh.samples.length, wsCh.samples.length, sdCh.samples.length);
  const thrBclk = Number.isFinite(options.threshold) ? options.threshold : autoChannelThreshold(bclkCh);
  const thrWs = Number.isFinite(options.threshold) ? options.threshold : autoChannelThreshold(wsCh);
  const thrSd = Number.isFinite(options.threshold) ? options.threshold : autoChannelThreshold(sdCh);
  const wordBits = [16, 24, 32].includes(parseInt(options.wordBits, 10)) ? parseInt(options.wordBits, 10) : 16;

  const frames = [];
  let prevBclk = getLogicBit(bclkCh, 0, thrBclk);
  let prevWs = getLogicBit(wsCh, 0, thrWs);
  let pendingChannel = -1;
  let activeChannel = -1;
  let bitCount = 0;
  let acc = 0;
  let wordStart = 0;

  const flushWord = (endIdx) => {
    if (activeChannel < 0 || bitCount < 8) return;
    const bitsUsed = Math.min(bitCount, wordBits);
    const shift = 32 - bitsUsed;
    const signed = (acc << shift) >> shift;
    const mask = bitsUsed >= 32 ? 0xFFFFFFFF : ((1 << bitsUsed) - 1);
    const hex = '0x' + ((signed & mask) >>> 0).toString(16).toUpperCase().padStart(Math.ceil(bitsUsed / 4), '0');
    const side = activeChannel === 0 ? 'L' : 'R';
    frames.push({
      protocol: 'I2S',
      startIdx: wordStart,
      endIdx,
      channel: side,
      value: signed,
      ok: true,
      label: `${side}:${hex} (${signed})`,
    });
  };

  for (let i = 1; i < n && frames.length < 500; i++) {
    const bclk = getLogicBit(bclkCh, i, thrBclk);
    const ws = getLogicBit(wsCh, i, thrWs);
    // Rising edge of BCLK samples SD and latches WS transition (Philips 1-BCLK delay)
    if (prevBclk === 0 && bclk === 1) {
      if (pendingChannel >= 0) {
        flushWord(i);
        activeChannel = pendingChannel;
        pendingChannel = -1;
        bitCount = 0;
        acc = 0;
        wordStart = i;
      }
      if (activeChannel >= 0 && bitCount < wordBits) {
        const bit = getLogicBit(sdCh, i, thrSd);
        acc = ((acc << 1) | bit) >>> 0;
        bitCount++;
      }
      if (ws !== prevWs) {
        pendingChannel = ws;
        prevWs = ws;
      }
    }
    prevBclk = bclk;
  }
  if (activeChannel >= 0 && bitCount >= wordBits && frames.length < 500) {
    flushWord(n - 1);
  }
  return frames;
}

const ONEWIRE_CMDS = {
  0x33: 'Read ROM',
  0x55: 'Match ROM',
  0xCC: 'Skip ROM',
  0xF0: 'Search ROM',
  0x44: 'Convert T',
  0xBE: 'Read Scratchpad',
};

function decodeOneWire(ch, options = {}) {
  if (!ch || !ch.samples || ch.samples.length < 32) return [];
  const threshold = Number.isFinite(options.threshold) ? options.threshold : autoChannelThreshold(ch);
  const dt = ch.sampleInterval;
  if (!Number.isFinite(dt) || dt <= 0) return [];
  const n = ch.samples.length;
  const frames = [];

  let byteVal = 0;
  let bitCount = 0;
  let byteStart = 0;
  let i = 1;

  while (i < n && frames.length < 500) {
    // Falling edge marks start of Reset or Bit slot
    if (getLogicBit(ch, i - 1, threshold) === 1 && getLogicBit(ch, i, threshold) === 0) {
      const fallIdx = i;
      let riseIdx = i;
      while (riseIdx < n && getLogicBit(ch, riseIdx, threshold) === 0) riseIdx++;
      const lowUs = (riseIdx - fallIdx) * dt * 1e6;

      // Reset pulse: >= 360 us low
      if (lowUs >= 360) {
        bitCount = 0;
        byteVal = 0;
        // Look for Presence pulse within 10..120 us after release
        let presStart = -1;
        const maxWaitIdx = Math.min(n - 1, Math.round(riseIdx + 120e-6 / dt));
        for (let k = riseIdx; k <= maxWaitIdx; k++) {
          if (getLogicBit(ch, k, threshold) === 0) { presStart = k; break; }
        }
        let hasPresence = false;
        let endIdx = riseIdx;
        if (presStart >= 0) {
          let presEnd = presStart;
          while (presEnd < n && getLogicBit(ch, presEnd, threshold) === 0) presEnd++;
          const presUs = (presEnd - presStart) * dt * 1e6;
          hasPresence = presUs >= 30 && presUs <= 280;
          endIdx = presEnd;
        }
        frames.push({
          protocol: '1-Wire',
          startIdx: fallIdx,
          endIdx: Math.min(n - 1, endIdx),
          kind: 'ctrl',
          ok: hasPresence,
          label: hasPresence ? 'RESET + PRESENCE' : 'RESET (NO DEV)',
        });
        i = Math.max(riseIdx + 1, endIdx + 1);
        continue;
      }

      // Data bit slot: low < 120 us; short low (< 22 us) = '1', long low (22..120 us) = '0'
      if (lowUs >= 1 && lowUs < 120) {
        const bit = lowUs < 22 ? 1 : 0;
        if (bitCount === 0) byteStart = fallIdx;
        if (bit) byteVal |= (1 << bitCount);
        bitCount++;
        if (bitCount === 8) {
          const hex = '0x' + byteVal.toString(16).toUpperCase().padStart(2, '0');
          const cmd = ONEWIRE_CMDS[byteVal];
          frames.push({
            protocol: '1-Wire',
            startIdx: byteStart,
            endIdx: Math.min(n - 1, riseIdx),
            value: byteVal,
            ok: true,
            label: cmd ? `${hex} (${cmd})` : formatDecodedByte(byteVal),
          });
          bitCount = 0;
          byteVal = 0;
        }
        i = riseIdx + 1;
        continue;
      }
      i = riseIdx + 1;
      continue;
    }
    i++;
  }
  return frames;
}
