#!/usr/bin/env node
/**
 * tools/build.js — 零依赖单文件打包脚本
 *
 * 将 src/template.html + src/styles.css + src/(parsers|core|ui)/*.js
 * 拼装成根目录的单文件 index.html，并把解析器源码内联注入 Blob Web Worker。
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');

const PARSER_MODULES = [
  'parsers/utils.js',
  'parsers/rigol-bin.js',
  'parsers/rigol-wfm.js',
  'parsers/keysight-bin.js',
  'parsers/siglent-bin.js',
  'parsers/lecroy-trc.js',
  'parsers/owon-bin.js',
  'parsers/gwinstek-lsf.js',
  'parsers/rs-bin.js',
  'parsers/tektronix.js',
  'parsers/csv.js',
  'parsers/wav.js',
  'parsers/vcd.js',
  'parsers/raw.js',
  'parsers/registry.js',
];

const JS_ORDER = [
  ...PARSER_MODULES,
  'core/i18n.js',
  'core/lttb.js',
  'core/fft.js',
  'core/measure.js',
  'core/math.js',
  'core/search.js',
  'core/decode.js',
  'core/demo.js',
  'core/worker.js',
  'core/export.js',
  'core/session.js',
  'ui/chart.js',
  'ui/app.js',
];

function build() {
  const template = fs.readFileSync(path.join(SRC, 'template.html'), 'utf8');
  const styles = fs.readFileSync(path.join(SRC, 'styles.css'), 'utf8');

  const workerParserBundle = PARSER_MODULES.map((rel) =>
    fs.readFileSync(path.join(SRC, rel), 'utf8').trimEnd()
  ).join('\n\n');

  const scripts = JS_ORDER.map((rel) => {
    let code = fs.readFileSync(path.join(SRC, rel), 'utf8').trimEnd();
    if (rel === 'core/worker.js') {
      // Escape </script> inside string literal just in case
      const serialized = JSON.stringify(workerParserBundle).replace(/<\/script/gi, '<\\/script');
      code = code.replace('__WORKER_PARSER_SOURCE__', () => serialized);
    }
    return `// ---- MODULE: src/${rel} ----\n${code}`;
  }).join('\n\n');

  const output = template
    .replace('{{STYLES}}', () => styles)
    .replace('{{SCRIPTS}}', () => scripts);

  const outPath = path.join(ROOT, 'index.html');
  fs.writeFileSync(outPath, output, 'utf8');

  const lines = output.split(/\r?\n/).length;
  console.log(`Built ${outPath}`);
  console.log(`  Modules : ${JS_ORDER.length} JS + 1 CSS + 1 HTML template (incl. inline Web Worker)`);
  console.log(`  Output  : ${lines.toLocaleString()} lines, ${(Buffer.byteLength(output, 'utf8') / 1024).toFixed(1)} KB`);
}

if (require.main === module) {
  build();
}

module.exports = { build, JS_ORDER, PARSER_MODULES };
