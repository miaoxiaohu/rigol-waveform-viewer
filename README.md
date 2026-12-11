# 通用波形查看器 · waveform-viewer (v2.0)

> 单文件、零依赖的通用示波器与波形查看器。双击 `index.html` 就能用，文件全程留在本地浏览器，无需安装任何软件或连着仪器。

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![deps](https://img.shields.io/badge/dependencies-0-success.svg)]()
[![single-file](https://img.shields.io/badge/dist-single%20index.html-brightgreen.svg)]()

**在线演示 → https://miaoxiaohu.github.io/waveform-viewer/**

![界面截图](docs/screenshot.png)

## 为什么做这个

最初为了在离线环境快速查看 RIGOL 示波器导出的 `.bin` 波形而写；v2.0 升级为**多格式通用波形查看器**，保留「单文件 `index.html`、零第三方依赖、纯本地运行」的核心优势，同时打通主流示波器、通用表格、音频/传感器与数字逻辑波形。

## 支持的格式

| 类别 | 格式 | 说明 |
| --- | --- | --- |
| **RIGOL** | `.bin` (`RG01` / `RG02` / `RG03`) | DS1000Z、MSO5000、DS7000、DHO800/1000、DS8000/MSO8000，支持最多 16 通道、自定义探头标签与无损 `.bin` 裁剪 |
| **RIGOL** | `.wfm` | DS1000Z / MSO1000Z、DS1000E/D |
| **Keysight / Agilent** | `.bin` (`AG`) | InfiniiVision / Infiniium 官方二进制波形格式 |
| **Siglent（鼎阳）** | `.bin` | SDS1000X-E / SDS2000X Plus / SDS800X HD（8/16-bit） |
| **Tektronix（泰克）** | `.isf` / `.wfm` | 内部存储格式 `.isf` 与 `WFM#001/002/003` |
| **通用表格** | `.csv` / `.tsv` / `.txt` | 自动识别分隔符、时间列与单位（`s`/`ms`/`µs`/`ns`）、通道名与单位（如 `VOUT (V)`、`IL [A]`） |
| **音频 / 传感器** | `.wav` | RIFF/WAVE（PCM 8/16/24/32-bit 与 IEEE Float 32/64-bit，多声道） |
| **数字逻辑** | `.vcd` | IEEE 1364 Value Change Dump，自动以阶梯波渲染高低电平 |
| **自定义二进制** | `.raw` / 任意二进制 | 无法自动识别时弹出配置窗，可指定数据类型（`int8`~`float64`）、字节序、交错/分段排布、通道数、采样率与偏移 |

## 核心特性

- **零依赖单文件分发**：`index.html` 可直接 `file://` 双击打开或直接部署 GitHub Pages；源码按模块拆在 `src/` 下，通过零依赖 `node tools/build.js` 一键拼接。
- **百万点流畅**：模拟通道用 LTTB 降采样保留毛刺；数字通道用 min-max 包络降采样，窄脉冲不丢失。
- **多通道同步 + 单轴叠加 (`O`)**：支持传统堆叠分图，也可一键切换「单轴叠加」对比相位与边沿。
- **实时窗口 FFT 频谱 (`S`)**：纯 JS 基-2 Cooley-Tukey FFT，支持 Hann / Hamming / Blackman / 矩形窗、dB 与线性幅值切换、自动标出峰值频率。
- **数学运算通道 (`M`)**：内置 `A - B`、`A + B`、`A × B`（自动推导 `V × A → W`）、`A ÷ B`（`V ÷ A → Ω`）、`dA/dt`、`∫A dt` 与 9 点滑动平均滤波。
- **通道探头设置**：点击底部图例上的齿轮 `⚙`，可自定义每个通道的名称、单位、探头倍率（`×0.1` / `×1` / `×10` / `×100` 或任意系数）与垂直偏移。
- **多文件追加对比**：打开波形后再次拖入文件或点击「+ 对比」，可选择替换或将新文件通道重采样后追加到当前视图。
- **相对 / 绝对时间轴 (`T`)**：可在「窗口左端归零」与「相对采集起点绝对时间」之间一键切换。
- **丰富导出 (`Ctrl/Cmd + S`)**：支持裁剪导出为无损 RIGOL `.bin`（当源文件为 RIGOL `.bin`）、`.csv`、`.json`，或导出当前视图为 `.png` 截图。

## 操作方式

### 鼠标

| 操作 | 效果 |
| --- | --- |
| 左键拖拽 | 框选时间区间 → 自动设成 T1/T2 光标 |
| 右键拖拽 | 框选矩形 → 放大到该区域 |
| 中键拖拽 / `Shift` + 左键 | 平移波形（所有通道同步） |
| 滚轮 | 以鼠标光标位置为中心缩放 |
| 拖拽顶部三角手柄 | 微调 T1 / T2 光标位置 |
| 点击底部图例 / 齿轮 `⚙` | 开关通道显示 / 配置探头倍率、偏移与单位 |

### 键盘

| 按键 | 效果 |
| --- | --- |
| `F` | 恢复完整波形显示 |
| `C` | 启用 / 关闭 T1-T2 光标 |
| `L` | 锁定 / 解锁纵轴范围 |
| `O` | 切换堆叠分图 / 单轴叠加模式 |
| `T` | 切换相对时间 / 绝对时间轴 |
| `S` | 显示 / 隐藏窗口 FFT 频谱 |
| `M` | 打开新建数学通道弹窗 |
| `Ctrl` / `Cmd` + `S` | 打开剪切导出弹窗（`.bin` / `.csv` / `.json` / `.png`） |
| `Esc` | 关闭当前弹窗 |

## 项目结构与开发

```
waveform-viewer/
├── index.html                # 构建产出的单文件版本（零依赖，双击即用）
├── src/
│   ├── template.html         # HTML 骨架与弹窗
│   ├── styles.css            # 样式表
│   ├── parsers/              # 各格式独立解析器 + 注册表
│   │   ├── utils.js
│   │   ├── rigol-bin.js
│   │   ├── rigol-wfm.js
│   │   ├── keysight-bin.js
│   │   ├── siglent-bin.js
│   │   ├── tektronix.js
│   │   ├── csv.js
│   │   ├── wav.js
│   │   ├── vcd.js
│   │   ├── raw.js
│   │   └── registry.js
│   ├── core/                 # LTTB、FFT、数学通道、多格式导出
│   └── ui/                   # 画布渲染与交互控制
├── tools/
│   ├── build.js              # 零依赖 Node 打包脚本 -> index.html
│   ├── make-sample-bin.js    # 生成合成 RIGOL .bin 测试样本
│   └── verify-sample.js      # 从 index.html 提取解析器做 12 项端到端校验
└── LICENSE
```

```bash
npm run build      # 将 src/ 打包为单文件 index.html
npm run sample     # 生成示例 RIGOL .bin 波形
npm run verify     # 从 index.html 提取核心模块执行全部格式与功能自测
npm test           # 一键执行 build + sample + verify
```

## License

[MIT](LICENSE)
