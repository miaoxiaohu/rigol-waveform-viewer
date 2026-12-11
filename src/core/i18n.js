// ============================================================
// LIGHTWEIGHT I18N (zh / en)
// Zero-dependency bilingual UI switcher with localStorage persistence.
// ============================================================

const I18N_DICT = {
  zh: {
    appTitle: '通用波形查看器',
    menuFile: '文件',
    menuView: '视图',
    menuAnalysis: '分析',
    openFile: '打开波形…',
    loadDemo: '⚡ 加载演示波形',
    appendFile: '+ 追加对比文件…',
    saveSession: '保存工作区 (.wvproj)',
    loadSession: '加载工作区 (.wvproj)…',
    exportWave: '导出波形…',
    lockY: '锁定纵轴',
    overlay: '单轴叠加',
    normalize: '归一化 (0–100%)',
    absTime: '绝对时间轴',
    fftPanel: '窗口 FFT 频谱',
    xyPanel: 'XY 李萨如图',
    refLock: '锁定参考波形 (Ref)',
    newMath: '新建数学通道…',
    eventSearch: '事件 / 毛刺搜索',
    protoDecode: '协议解码 (UART/I2C/SPI/CAN/I2S/1-Wire)',
    addMarker: '添加时间轴书签…',
    fullZoom: '全波形',
    modePan: '拖动',
    modeCursor: '光标',
    modeMarker: '书签',
    noFile: '未加载文件',
    tabMeasure: '测量',
    tabDecode: '解码器',
    autoMeasure: '自动测量',
    secFile: '文件',
    secAcq: '采集参数',
    secCursors: '时间光标 (T1 / T2)',
    secMarkers: '时间轴书签',
    dropTitle: '拖放示波器 / 通用波形文件到此处',
    dropBtn: '选择波形文件',
    dropDemoBtn: '⚡ 加载演示波形',
    shortcutsTitle: '快捷键与操作指南',
    reportModeLabel: '包含测量统计与光标读数（报告模式）',
    copyDiag: '复制诊断头信息（提 Issue）',
    cancelLoad: '取消加载',
  },
  en: {
    appTitle: 'Universal Waveform Viewer',
    menuFile: 'File',
    menuView: 'View',
    menuAnalysis: 'Analysis',
    openFile: 'Open Waveform…',
    loadDemo: '⚡ Load Demo Waveform',
    appendFile: '+ Append Overlay File…',
    saveSession: 'Save Workspace (.wvproj)',
    loadSession: 'Load Workspace (.wvproj)…',
    exportWave: 'Export Waveform…',
    lockY: 'Lock Y Axis',
    overlay: 'Overlay Mode',
    normalize: 'Normalize (0–100%)',
    absTime: 'Absolute Time',
    fftPanel: 'Window FFT Spectrum',
    xyPanel: 'XY Lissajous Plot',
    refLock: 'Lock Reference Trace (Ref)',
    newMath: 'New Math Channel…',
    eventSearch: 'Event / Glitch Search',
    protoDecode: 'Protocol Decode (UART/I2C/SPI/CAN/I2S/1-Wire)',
    addMarker: 'Add Timeline Bookmark…',
    fullZoom: 'Full View',
    modePan: 'Pan',
    modeCursor: 'Cursor',
    modeMarker: 'Marker',
    noFile: 'No file loaded',
    tabMeasure: 'Measure',
    tabDecode: 'Decoders',
    autoMeasure: 'Measurements',
    secFile: 'File',
    secAcq: 'Acquisition',
    secCursors: 'Cursors (T1 / T2)',
    secMarkers: 'Bookmarks',
    dropTitle: 'Drop Oscilloscope / Waveform Files Here',
    dropBtn: 'Open Waveform File',
    dropDemoBtn: '⚡ Load Demo Waveform',
    shortcutsTitle: 'Shortcuts & Quick Guide',
    reportModeLabel: 'Include Measurements & Cursor Readout (Report Mode)',
    copyDiag: 'Copy Header Diagnostics (for Issue)',
    cancelLoad: 'Cancel',
  },
};

let currentLang = 'zh';

function detectInitialLang() {
  try {
    const saved = localStorage.getItem('wv_lang');
    if (saved === 'zh' || saved === 'en') return saved;
  } catch (_) {}
  if (typeof navigator !== 'undefined' && navigator.language && !/^zh/i.test(navigator.language)) {
    return 'en';
  }
  return 'zh';
}

function t(key, fallback) {
  const dict = I18N_DICT[currentLang] || I18N_DICT.zh;
  return dict[key] || I18N_DICT.zh[key] || fallback || key;
}

function applyLanguage(lang) {
  currentLang = (lang === 'en') ? 'en' : 'zh';
  try { localStorage.setItem('wv_lang', currentLang); } catch (_) {}
  if (typeof document === 'undefined') return;
  document.documentElement.lang = currentLang === 'en' ? 'en' : 'zh-CN';
  document.title = t('appTitle');
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const k = el.getAttribute('data-i18n');
    if (k && I18N_DICT[currentLang][k]) el.textContent = I18N_DICT[currentLang][k];
  });
  const btn = document.getElementById('btnLang');
  if (btn) btn.textContent = currentLang === 'zh' ? 'EN' : '中';
}

function toggleLanguage() {
  applyLanguage(currentLang === 'zh' ? 'en' : 'zh');
}
