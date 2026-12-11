// ============================================================
// INLINE WEB WORKER PARSER RUNNER (ZERO-DEPENDENCY BLOB WORKER)
// Keeps the UI responsive when parsing large (>1 MB) captures.
// Automatically falls back to main thread if Worker/Blob is blocked.
// ============================================================

const WORKER_PARSER_SOURCE = __WORKER_PARSER_SOURCE__;

let _parseWorker = null;
let _workerFailed = false;
let _workerReqId = 1;
const _workerPending = new Map();

function _getParseWorker() {
  if (_workerFailed || typeof Worker === 'undefined' || typeof Blob === 'undefined' || !WORKER_PARSER_SOURCE) {
    return null;
  }
  if (_parseWorker) return _parseWorker;
  try {
    const fullSrc = `'use strict';\n${WORKER_PARSER_SOURCE}\n` +
      `self.onmessage = function(e) {\n` +
      `  const { id, buffer, filename, options } = e.data;\n` +
      `  try {\n` +
      `    const wf = parseWaveformFile(buffer, filename, options);\n` +
      `    const transfers = [];\n` +
      `    const seen = new Set();\n` +
      `    for (const ch of wf.channels) {\n` +
      `      if (ch.samples && ch.samples.buffer && ch.samples.buffer !== buffer && !seen.has(ch.samples.buffer)) {\n` +
      `        seen.add(ch.samples.buffer);\n` +
      `        transfers.push(ch.samples.buffer);\n` +
      `      }\n` +
      `    }\n` +
      `    self.postMessage({ id, ok: true, waveform: wf }, transfers);\n` +
      `  } catch (err) {\n` +
      `    self.postMessage({ id, ok: false, message: err.message || String(err), code: err.code || '' });\n` +
      `  }\n` +
      `};\n`;
    const blob = new Blob([fullSrc], { type: 'application/javascript' });
    const url = URL.createObjectURL(blob);
    _parseWorker = new Worker(url);
    _parseWorker.onmessage = (e) => {
      const { id, ok, waveform, message, code } = e.data;
      const p = _workerPending.get(id);
      if (!p) return;
      _workerPending.delete(id);
      if (ok) p.resolve(waveform);
      else {
        const err = new Error(message || '解析失败');
        if (code) err.code = code;
        p.reject(err);
      }
    };
    _parseWorker.onerror = () => {
      _workerFailed = true;
      _parseWorker = null;
    };
    return _parseWorker;
  } catch (_) {
    _workerFailed = true;
    return null;
  }
}

function parseWaveformAsync(buffer, filename, options = {}) {
  // Small files (< 1 MB) parse instantaneously on main thread without copy overhead
  if (!buffer || buffer.byteLength < 1024 * 1024) {
    return Promise.resolve().then(() => parseWaveformFile(buffer, filename, options));
  }
  const worker = _getParseWorker();
  if (!worker) {
    return Promise.resolve().then(() => parseWaveformFile(buffer, filename, options));
  }
  return new Promise((resolve, reject) => {
    const id = _workerReqId++;
    _workerPending.set(id, { resolve, reject });
    // Pass a copy so rawBuffer stays intact on main thread for lossless .bin crop & reparse
    const copy = buffer.slice(0);
    worker.postMessage({ id, buffer: copy, filename, options }, [copy]);
  });
}
