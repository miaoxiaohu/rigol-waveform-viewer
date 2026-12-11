#!/usr/bin/env node
/**
 * tools/build.js — 零依赖单文件打包脚本
 *
 * 将 src/template.html + src/styles.css + src/(parsers|core|ui)/*.js
 * 按固定依赖顺序拼装成根目录的单文件 index.html，保持零依赖、零构建部署体验。
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');

const JS_ORDER = [
  'parsers/utils.js',
  'parsers/rigol-bin.js',
  'parsers/rigol-wfm.js',
  'parsers/keysight-bin.js',
  'parsers/siglent-bin.js',
  'parsers/tektronix.js',
  'parsers/csv.js',
  'parsers/wav.js',
  'parsers/vcd.js',
  'parsers/raw.js',
  'parsers/registry.js',
  'core/lttb.js',
  'core/fft.js',
  'core/math.js',
  'core/export.js',
  'ui/chart.js',
  'ui/app.js',
];

function build() {
  const template = fs.readFileSync(path.join(SRC, 'template.html'), 'utf8');
  const styles = fs.readFileSync(path.join(SRC, 'styles.css'), 'utf8');

  const scripts = JS_ORDER.map((rel) => {
    const full = path.join(SRC, rel);
    const code = fs.readFileSync(full, 'utf8').trimEnd();
    return `// ---- MODULE: src/${rel} ----\n${code}`;
  }).join('\n\n');

  const output = template
    .replace('{{STYLES}}', () => styles)
    .replace('{{SCRIPTS}}', () => scripts);

  const outPath = path.join(ROOT, 'index.html');
  fs.writeFileSync(outPath, output, 'utf8');

  const lines = output.split(/\r?\n/).length;
  console.log(`Built ${outPath}`);
  console.log(`  Modules : ${JS_ORDER.length} JS + 1 CSS + 1 HTML template`);
  console.log(`  Output  : ${lines.toLocaleString()} lines, ${(Buffer.byteLength(output, 'utf8') / 1024).toFixed(1)} KB`);
}

if (require.main === module) {
  build();
}

module.exports = { build, JS_ORDER };
