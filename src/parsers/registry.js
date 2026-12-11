// ============================================================
// PARSER REGISTRY & MULTI-FILE APPEND HELPER
// ============================================================

const PARSER_REGISTRY = [
  { id: 'rigol-bin',     label: 'RIGOL .bin (RG01/RG02/RG03)',   test: isRigolBin,     parse: parseRigolBin },
  { id: 'keysight-bin',  label: 'Keysight / Agilent .bin',       test: isKeysightBin,  parse: parseKeysightBin },
  { id: 'siglent-bin',   label: 'Siglent SDS .bin',              test: isSiglentBin,   parse: parseSiglentBin },
  { id: 'lecroy-trc',    label: 'Teledyne LeCroy .trc',          test: isLeCroyTrc,    parse: parseLeCroyTrc },
  { id: 'owon-bin',      label: 'OWON .bin (SPB)',               test: isOwonBin,      parse: parseOwonBin },
  { id: 'gwinstek-lsf',  label: 'GW Instek .lsf',                test: isGwInstekLsf,  parse: parseGwInstekLsf },
  { id: 'rs-bin',        label: 'Rohde & Schwarz .bin',          test: isRsBin,        parse: parseRsBin },
  { id: 'rigol-wfm',     label: 'RIGOL .wfm (DS1000Z/E)',        test: isRigolWfm,     parse: parseRigolWfm },
  { id: 'tektronix-wfm', label: 'Tektronix .wfm (WFM#001-003)',  test: isTektronixWfm, parse: parseTektronixWfm },
  { id: 'tektronix-isf', label: 'Tektronix .isf',                test: isTektronixIsf, parse: parseTektronixIsf },
  { id: 'wav',           label: 'WAV Audio / Sensor (.wav)',     test: isWavFile,      parse: parseWavFile },
  { id: 'vcd',           label: 'VCD Digital Logic (.vcd)',      test: isVcdFile,      parse: parseVcdFile },
  { id: 'csv',           label: 'CSV / TSV Text Table',          test: isCsvText,      parse: parseCsvWaveform },
];

function detectWaveformParser(buffer, filename) {
  for (const entry of PARSER_REGISTRY) {
    try {
      if (entry.test(buffer, filename)) return entry;
    } catch (_) {
      // ignore probe errors
    }
  }
  return null;
}

function parseWaveformFile(buffer, filename, options = {}) {
  if (options && options.forceParser === 'raw') {
    return parseRawBinary(buffer, options.rawConfig || {});
  }
  const parser = detectWaveformParser(buffer, filename);
  if (!parser) {
    const err = new Error('未识别的文件格式，可使用「原始二进制导入」手动指定参数');
    err.code = 'UNKNOWN_FORMAT';
    throw err;
  }
  return parser.parse(buffer, options);
}

/**
 * Append channels from a second waveform onto an existing waveform for side-by-side
 * or overlay comparison. Resamples incoming channels via linear interpolation if
 * sampleInterval differs, and pads/clips to the base length cleanly.
 */
function mergeAppendWaveform(baseWf, incomingWf, sourceTag) {
  const targetN = baseWf.nSamples;
  const baseDt = baseWf.sampleInterval;
  const inDt = incomingWf.sampleInterval;
  const ratio = inDt > 0 ? (baseDt / inDt) : 1;
  const tag = (sourceTag || 'F2').replace(/\.[^.]+$/, '').slice(0, 12);

  let nextChNum = baseWf.channels.reduce((mx, c) => Math.max(mx, c.chNumber || 0), 0) + 1;
  const added = [];

  for (const ch of incomingWf.channels) {
    const src = ch.samples;
    const dst = new Float32Array(targetN);
    if (Math.abs(ratio - 1) < 1e-6 && src.length === targetN) {
      dst.set(src);
    } else {
      for (let i = 0; i < targetN; i++) {
        const fIdx = i * ratio;
        if (fIdx >= src.length) {
          dst[i] = NaN;
        } else {
          const i0 = Math.floor(fIdx);
          const i1 = Math.min(src.length - 1, i0 + 1);
          const frac = fIdx - i0;
          const v0 = src[i0];
          const v1 = src[i1];
          if (ch.kind === 'digital' || !Number.isFinite(v1)) dst[i] = v0;
          else if (!Number.isFinite(v0)) dst[i] = v1;
          else dst[i] = v0 + (v1 - v0) * frac;
        }
      }
    }
    const st = computeStatsFromArray(dst);
    const newCh = {
      name: `${ch.name} (${tag})`,
      chNumber: nextChNum++,
      unit: ch.unit || 'V',
      kind: ch.kind || 'analog',
      scale: ch.scale || 1,
      offset: ch.offset || 0,
      samples: dst,
      min: st.min,
      max: st.max,
      mean: st.mean,
      std: st.std,
      xIncrement: baseDt,
      sampleInterval: baseDt,
      enabled: true,
      isAppended: true,
    };
    baseWf.channels.push(newCh);
    added.push(newCh);
  }
  baseWf.nWaveforms = baseWf.channels.length;
  // Once channels from another file are appended, lossless RIGOL .bin crop is disabled
  baseWf.supportsBinaryCrop = false;
  return added;
}
