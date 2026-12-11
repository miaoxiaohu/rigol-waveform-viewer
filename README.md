# 通用波形查看器 · waveform-viewer (v3.0)

> 单文件、零依赖的通用示波器与波形查看器。双击 `index.html` 就能用，文件全程留在本地浏览器，无需安装任何软件或连着仪器；部署到 HTTPS / GitHub Pages 时自动启用可选 PWA 离线外壳与系统文件关联。

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![deps](https://img.shields.io/badge/dependencies-0-success.svg)]()
[![single-file](https://img.shields.io/badge/dist-single%20index.html-brightgreen.svg)]()
[![pwa](https://img.shields.io/badge/PWA-optional%20offline-0ea5e9.svg)]()

**在线演示 → https://miaoxiaohu.github.io/waveform-viewer/**（打开后点击「⚡ 演示波形」即可免文件体验全部功能）

![界面截图](docs/screenshot.png)

## 为什么做这个

最初为了在离线环境快速查看 RIGOL 示波器导出的 `.bin` 波形而写；v3.0 采用「**单文件核心 + 可选 PWA 外壳**」架构升级为产品级多品牌通用示波器分析工具——保留双击 `index.html` 零依赖即开的纯净体验，同时覆盖 8 大主流示波器二进制格式、6 种总线协议解码、XY 李萨如、参考波形锁定、`.wvproj` 工程存档、Keysight/RIGOL 双向 `.bin` 导出、报告级 PNG 与中英双语界面。

## 支持的格式

| 类别 | 格式 | 说明 |
| --- | --- | --- |
| **RIGOL（普源）** | `.bin` (`RG01` / `RG02` / `RG03`) | DS1000Z、MSO5000、DS7000、DHO800/1000、DS8000/MSO8000，支持最多 16 通道、自定义探头标签；支持原文件无损裁剪与通用 RG01 `.bin` 导出 |
| **RIGOL（普源）** | `.wfm` | DS1000Z / MSO1000Z、DS1000E/D |
| **Keysight / Agilent** | `.bin` (`AG` / `AG10`) | InfiniiVision / Infiniium 官方二进制波形格式，支持解析与标准 AG10 `.bin` 导出 |
| **Siglent（鼎阳）** | `.bin` | SDS1000X-E / SDS2000X Plus / SDS800X HD（8/16-bit） |
| **Tektronix（泰克）** | `.isf` / `.wfm` | 内部存储格式 `.isf` 与 `WFM#001/002/003` |
| **Teledyne LeCroy（力科）** | `.trc` | `WAVEDESC` 格式，支持大/小端、8/16-bit 及可选 SCPI `#9` 前缀 |
| **OWON（欧万）** | `.bin` | `SPB*` 文件头与 `CH1..CH4` 多通道数据块 |
| **GW Instek（固纬）** | `.lsf` | ASCII 键值头 + `#<n><len>` 二进制波形块 |
| **Rohde & Schwarz（罗德与施瓦茨）** | `.bin` | `RSWFM` / `R&S` 二进制波形格式 |
| **通用表格** | `.csv` / `.tsv` / `.txt` | 流式分块解析（支持大文件），自动识别分隔符、时间列与单位（`s`/`ms`/`µs`/`ns`）、通道名与单位（如 `VOUT (V)`、`IL [A]`） |
| **音频 / 传感器** | `.wav` | RIFF/WAVE（PCM 8/16/24/32-bit 与 IEEE Float 32/64-bit，多声道） |
| **数字逻辑** | `.vcd` | IEEE 1364 Value Change Dump，自动以阶梯波渲染高低电平 |
| **工作区工程** | `.wvproj` | 保存/恢复当前视图范围、T1/T2 光标、书签、通道可见性、探头倍率/偏置与主题偏好（同文件自动记忆恢复） |
| **自定义二进制** | `.raw` / 任意二进制 | 无法自动识别时弹出配置窗，内置前 128 字节 Hex 预览与一键复制诊断信息，可指定数据类型（`int8`~`float64`）、字节序、交错/分段排布与采样率 |

## 核心特性

- **单文件核心 + 可选 PWA 外壳**：`index.html` 可直接 `file://` 双击运行；在 HTTPS / `localhost` 环境下自动注册 `sw.js` 离线缓存与 `manifest.json` 文件关联（支持系统直接用应用打开波形文件）。大文件（≥ 1 MB）自动启用内联 Blob Web Worker 后台解析，支持中途取消并在解析非 RIGOL 超大文件（> 32 MB）后自动释放原始缓冲。
- **一键演示波形 + 双主题 (`D`) + 中英双语 (`EN`/`中`)**：内置 4 通道混合信号演示生成器（开关节点振铃、电源毛刺、电感电流、`UART_TX` 帧），支持高对比示波器暗黑主题与零依赖中/英界面即时切换（均自动持久化）。
- **百万点流畅 + 归一化叠加 (`O` / `N`) + 触控板手势**：模拟通道用 LTTB 降采样保留毛刺，数字通道用 min-max 包络降采样；支持堆叠分图、单轴叠加与「归一化 0–100% 叠加」，支持触控板双指捏合缩放/横向平移，左右侧栏折叠时画布自动响应式重排。
- **自动参数测量**：右侧面板实时计算当前视图窗口内的 Min / Max / Vpp / Mean / **RMS** / Std，以及**频率、周期、占空比、10–90% 上升/下降时间**。
- **6 种数字协议解码 (`P`)**：内置 **UART / I2C / SPI / CAN / I2S / 1-Wire** 解码器，直接对模拟示波器通道或 VCD 数字通道阈值二值化，画布叠加气泡与底部协议表，支持「仅看异常帧」快速过滤。
- **XY 李萨如模式 (`X`) 与参考波形锁定 (Ref)**：随时开启双通道 XY 相位/李萨如图；一键将任意通道快照锁定为半透明虚线参考波形（Ref）用于改动前后对比。
- **事件 / 边沿 / 毛刺搜索 (`/`) & 时间轴书签 (`B`)**：按上升沿、下降沿或阈值越限全波形检索异常事件并一键跳转；在关键时间点打书签并随 `.json` / `.wvproj` 一并保存。
- **实时窗口 FFT 频谱 (`S`) & 数学运算通道 (`M`)**：纯 JS 基-2 Cooley-Tukey FFT（Hann / Hamming / Blackman / 矩形窗，dB / 线性切换，峰值标注）；数学通道支持 `+`、`-`、`×`（`V × A → W`）、`÷`（`V ÷ A → Ω`）、`dA/dt`、`∫A dt` 与 9 点滑动平均滤波。
- **双向专业导出 (`Ctrl/Cmd + S`)**：支持裁剪导出 **RIGOL `.bin`**（原 RIGOL 通道无损字节裁剪，其余来源自动编码为标准 RG01）、**Keysight `.bin` (AG10)**、`.csv`、`.json`（含书签）以及**报告级 `.png`**（可选附带底部 T1/T2 光标与全通道测量参数汇总表）。

## 操作方式

### 鼠标与触控板

| 操作 | 效果 |
| --- | --- |
| 左键拖拽 | 框选时间区间 → 自动设成 T1/T2 光标 |
| 右键拖拽 | 框选矩形 → 放大到该区域 |
| 中键拖拽 / `Shift` + 左键 / 触控板双指横滑 | 平移波形（所有通道同步） |
| 滚轮 / 触控板双指捏合 | 以鼠标光标位置为中心缩放 |
| 拖拽顶部三角手柄 | 微调 T1 / T2 光标位置 |
| 点击底部图例 / 齿轮 `⚙` | 开关通道显示 / 配置探头倍率、偏移、单位与锁定 Ref |

### 键盘

| 按键 | 效果 |
| --- | --- |
| `F` | 恢复完整波形显示 |
| `C` | 启用 / 关闭 T1-T2 光标 |
| `L` | 锁定 / 解锁纵轴范围 |
| `O` | 切换堆叠分图 / 单轴叠加模式 |
| `N` | 叠加模式下切换原始纵轴 / 归一化 (0–100%) |
| `T` | 切换相对时间 / 绝对时间轴 |
| `S` | 显示 / 隐藏窗口 FFT 频谱 |
| `X` | 显示 / 隐藏 XY 李萨如模式 |
| `M` | 打开新建数学通道弹窗 |
| `/` | 打开 / 关闭事件与毛刺搜索栏 |
| `P` | 打开 / 关闭协议解码栏（UART / I2C / SPI / CAN / I2S / 1-Wire） |
| `B` | 在当前光标或视图中心添加时间轴书签 |
| `D` | 切换亮色 / 示波器暗黑主题 |
| `?` | 打开快捷键速查弹窗 |
| `Ctrl` / `Cmd` + `S` | 打开剪切导出弹窗（RIGOL/Keysight `.bin` / `.csv` / `.json` / 报告级 `.png`） |
| `Esc` | 关闭当前弹窗或工具栏 |

## 项目结构与开发

```
waveform-viewer/
├── index.html                    # 构建产出的单文件核心（零依赖，双击即用）
├── manifest.json                 # 可选 PWA 清单（含示波器文件关联）
├── sw.js                         # 可选离线 Service Worker（仅 HTTPS/localhost 生效）
├── icons/icon.svg                # 应用矢量图标
├── src/
│   ├── template.html             # HTML 骨架、工具栏与弹窗
│   ├── styles.css                # 亮色 / 示波器暗黑双主题响应式样式表
│   ├── parsers/                  # 8 大示波器品牌 + 流式 CSV/WAV/VCD/RAW 解析器 + 注册表
│   ├── core/                     # LTTB、FFT、测量、搜索、6 协议解码、演示、数学、Worker、导出、i18n、工作区存档
│   └── ui/                       # 画布渲染、XY/Ref/触控板手势与交互控制
├── tools/
│   ├── build.js                  # 零依赖 Node 打包脚本 -> index.html（含内联 Worker 注入）
│   ├── make-sample-bin.js        # 生成合成 RIGOL .bin 测试样本
│   ├── verify-sample.js          # 从 index.html 提取核心模块做 23 项端到端校验
│   └── ui-smoke-test.js          # 零依赖无头 Chrome/Edge CDP 界面冒烟测试
├── .github/
│   ├── workflows/ci.yml          # GitHub Actions 自动构建与自测
│   └── ISSUE_TEMPLATE/           # 未知波形格式样本提交模板
└── LICENSE
```

```bash
npm run build      # 将 src/ 打包为单文件 index.html
npm run sample     # 生成示例 RIGOL .bin 波形
npm run verify     # 从 index.html 提取核心模块执行全部 23 项端到端校验
npm run ui-test    # 启动本地无头 Chrome/Edge 执行 UI 冒烟测试（零外部依赖）
npm test           # 一键执行 build + sample + verify
```

## License

[MIT](LICENSE)
