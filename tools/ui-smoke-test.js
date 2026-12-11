#!/usr/bin/env node
/**
 * tools/ui-smoke-test.js — 零依赖真实浏览器 UI 烟雾测试（Chrome / Edge Headless CDP）
 *
 * 验证：
 *  1. index.html 打开无任何 JS 报错 / 未捕获异常
 *  2. 点击「⚡ 加载演示波形」正常渲染 4 通道画布
 *  3. 收起左侧栏 & 右侧栏后，波形画布宽度自动增大（ResizeObserver 生效）
 *  4. 切换 XY 李萨如图、锁定参考波形 (Ref)、中英双语 (i18n)、暗黑主题无报错
 *  5. 打开导出弹窗，RIGOL .bin 和 Keysight .bin (AG10) 均可选，PNG 报告模式复选框可见
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function startStaticServer() {
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.svg': 'image/svg+xml',
  };
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const clean = (req.url || '/').split('?')[0];
      const rel = clean === '/' ? 'index.html' : clean.replace(/^\/+/, '');
      const full = path.join(ROOT, rel);
      if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
        res.writeHead(404); res.end('Not found'); return;
      }
      const ext = path.extname(full).toLowerCase();
      res.writeHead(200, { 'Content-Type': mime[ext] || 'application/octet-stream' });
      fs.createReadStream(full).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

async function fetchJson(url) {
  const res = await fetch(url);
  return res.json();
}

async function waitForDebugger(port, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const list = await fetchJson(`http://127.0.0.1:${port}/json/list`);
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('等待浏览器 CDP 端口超时');
}

function createCdpClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    const events = [];
    ws.addEventListener('open', () => {
      resolve({
        events,
        send(method, params = {}) {
          return new Promise((res, rej) => {
            const reqId = ++id;
            pending.set(reqId, { res, rej });
            ws.send(JSON.stringify({ id: reqId, method, params }));
          });
        },
        close() { try { ws.close(); } catch (_) {} },
      });
    });
    ws.addEventListener('error', reject);
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      } else if (msg.method) {
        events.push(msg);
      }
    });
  });
}

async function main() {
  const browser = findBrowser();
  if (!browser) {
    console.error('❌ 未找到 Chrome / Edge，请设置 CHROME_PATH 环境变量');
    process.exit(1);
  }
  if (typeof WebSocket === 'undefined') {
    console.error('❌ 需要 Node >= 22（内置 WebSocket）以零依赖运行 CDP 测试');
    process.exit(1);
  }

  const { srv, port } = await startStaticServer();
  const cdpPort = 19222 + Math.floor(Math.random() * 1000);
  const tmpProfile = path.join(ROOT, '.tmp-ui-profile');
  fs.rmSync(tmpProfile, { recursive: true, force: true });

  const proc = spawn(browser, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1440,900',
    `--user-data-dir=${tmpProfile}`,
    `--remote-debugging-port=${cdpPort}`,
    `http://127.0.0.1:${port}/index.html`,
  ], { stdio: 'ignore' });

  let cdp = null;
  try {
    const wsUrl = await waitForDebugger(cdpPort);
    cdp = await createCdpClient(wsUrl);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Log.enable');
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/index.html` });
    await new Promise((r) => setTimeout(r, 900));

    const evalJs = async (expression) => {
      const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'JS exception');
      return r.result && r.result.value;
    };

    const report = await evalJs(`(async () => {
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      const errors = [];
      window.addEventListener('error', e => errors.push(e.message));
      window.addEventListener('unhandledrejection', e => errors.push(String(e.reason)));

      // 1. Load Demo
      document.getElementById('btnLoadDemoMenu').click();
      await sleep(250);
      const canvasBefore = document.querySelector('#chartsContainer canvas');
      const wBefore = canvasBefore ? canvasBefore.getBoundingClientRect().width : 0;

      // 2. Collapse left & right sidebars -> wait >250ms for 0.2s transition + ResizeObserver
      document.getElementById('btnToggleLeft').click();
      document.getElementById('btnToggleRight').click();
      await sleep(380);
      const wAfter = canvasBefore ? canvasBefore.getBoundingClientRect().width : 0;

      // 3. Toggle XY panel + Lock Ref + Theme + i18n
      document.getElementById('btnXy').click();
      await sleep(120);
      const xyVisible = document.getElementById('xyPanel').style.display === 'flex';

      document.getElementById('btnRefLock').click();
      await sleep(120);
      const chCountAfterRef = document.querySelectorAll('#chartsContainer canvas').length;

      document.getElementById('btnTheme').click();
      const darkActive = document.documentElement.getAttribute('data-theme') === 'dark';

      document.getElementById('btnLang').click();
      const langAfter = document.documentElement.lang;

      // 4. Open Export modal & check RIGOL .bin + Keysight .bin enabled
      document.getElementById('btnCropSave').click();
      await sleep(100);
      const rigolBinEnabled = !document.getElementById('cropFmtBin').disabled;
      const ksBinEnabled = !document.getElementById('cropFmtKsbin').disabled;
      document.getElementById('cropFmtPng').click();
      const pngReportVisible = document.getElementById('cropPngReportWrap').style.display !== 'none';

      return { errors, wBefore, wAfter, xyVisible, chCountAfterRef, darkActive, langAfter, rigolBinEnabled, ksBinEnabled, pngReportVisible };
    })()`);

    const runtimeErrors = cdp.events
      .filter((e) => e.method === 'Runtime.exceptionThrown')
      .map((e) => {
        const d = e.params && e.params.exceptionDetails;
        return (d && d.exception && d.exception.description) || (d && d.text) || JSON.stringify(d);
      });

    const fails = [];
    if (runtimeErrors.length || report.errors.length) fails.push(`运行时异常: ${JSON.stringify([...runtimeErrors, ...report.errors])}`);
    if (!(report.wBefore > 200)) fails.push(`初始画布宽度异常: ${report.wBefore}`);
    if (!(report.wAfter > report.wBefore + 250)) fails.push(`收起左右栏后画布未适配增大: ${report.wBefore} -> ${report.wAfter}`);
    if (!report.xyVisible) fails.push('XY 面板未正常打开');
    if (report.chCountAfterRef < 5) fails.push(`锁定参考波形后通道数应 >= 5，实际 ${report.chCountAfterRef}`);
    if (!report.darkActive) fails.push('暗黑主题切换失败');
    if (report.langAfter !== 'en' && report.langAfter !== 'zh-CN') fails.push(`语言切换异常: ${report.langAfter}`);
    if (!report.rigolBinEnabled || !report.ksBinEnabled) fails.push('导出弹窗中 RIGOL/Keysight .bin 按钮未启用');
    if (!report.pngReportVisible) fails.push('PNG 报告模式选项未显示');

    if (fails.length) {
      console.error('❌ UI 烟雾测试失败:\n  - ' + fails.join('\n  - '));
      process.exitCode = 1;
    } else {
      console.log('✅ 真实浏览器 UI 烟雾测试全部通过：');
      console.log(`   - 演示波形渲染 & 零运行时报错`);
      console.log(`   - 左右侧栏收起后波形画布自动适配: ${Math.round(report.wBefore)}px → ${Math.round(report.wAfter)}px`);
      console.log(`   - XY 李萨如图、参考波形 Ref (${report.chCountAfterRef} 通道)、暗黑主题、中英双语切换正常`);
      console.log(`   - 导出弹窗 RIGOL .bin / Keysight .bin (AG10) / PNG 报告模式全部可用`);
    }
  } finally {
    if (cdp) cdp.close();
    try { proc.kill(); } catch (_) {}
    srv.close();
    setTimeout(() => { try { fs.rmSync(tmpProfile, { recursive: true, force: true }); } catch (_) {} }, 400);
  }
}

main().catch((err) => {
  console.error('❌ UI 烟雾测试异常:', err);
  process.exit(1);
});
