# 通用波形查看器 · waveform-viewer (v2.1)

> 单文件、零依赖的通用示波器与波形查看器。双击 `index.html` 就能用，文件全程留在本地浏览器，无需安装任何软件或连着仪器。

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![deps](https://img.shields.io/badge/dependencies-0-success.svg)]()
[![single-file](https://img.shields.io/badge/dist-single%20index.html-brightgreen.svg)]()

**在线演示 → https://miaoxiaohu.github.io/waveform-viewer/**（打开后点击「⚡ 演示波形」即可免文件体验全部功能）

![界面截图](docs/screenshot.png)

## 为什么做这个

最初为了在离线环境快速查看 RIGOL 示波器导出的 `.bin` 波形而写；v2.x 升级为**多格式通用波形查看与分析工具**，保留「单文件 `index.html`、零第三方依赖、纯本地运行」的核心优势，同时打通主流示波器、通用表格、音频/传感器与数字逻辑波形，并内置自动参数测量、事件搜索与串口协议解码。

## 支持的格式

| 类别 | 格式 | 说明 |
| --- | --- | --- |
| **RIGOL** | `.bin` (`RG01` / `RG02` / `RG03`) | DS1000Z、MSO5000、DS7000、DHO800/1000、DS8000/MSO8000，支持最多 16 通道、自定义探头标签与无损 `.bin` 裁剪 |
| **RIGOL** | `.wfm` | DS1000Z / MSO1000Z、DS1000E/D |
| **Keysight / Agilent** | `.bin` (`AG`) | InfiniiVision / Infiniium 官方二进制波形格式 |
| **Siglent（鼎阳）** | `.bin` | SDS1000X-E / SDS2000X Plus / SDS800X HD（8/16-bit） |
| **Tektronix（泰克）** | `.isf` / `.wfm` | 内部存储格式 `.isf` 与 `WFM#001/002/003` |
| **通用表格** | `.csv` / `.tsv` / `.txt` | 流式分块解析（支持大文件），自动识别分隔符、时间列与单位（`s`/`ms`/`µs`/`ns`）、通道名与单位（如 `VOUT (V)`、`IL [A]`） |
| **音频 / 传感器** | `.wav` | RIFF/WAVE（PCM 8/16/24/32-bit 与 IEEE Float 32/64-bit，多声道） |
| **数字逻辑** | `.vcd` | IEEE 1364 Value Change Dump，自动以阶梯波渲染高低电平 |
| **自定义二进制** | `.raw` / 任意二进制 | 无法自动识别时弹出配置窗，可指定数据类型（`int8`~`float64`）、字节序、交错/分段排布、通道数、采样率与偏移 |

## 核心特性

- **零依赖单文件分发**：`index.html` 可直接 `file://` 双击打开或部署 GitHub Pages；大文件（≥ 1 MB）自动启用内联 Blob Web Worker 后台解析，避免界面卡顿。
- **一键演示波形 + 示波器暗黑主题 (`D`)**：内置 4 通道混合信号演示生成器（开关节点振铃、电源毛刺、电感电流、`UART_TX` 帧），并支持高对比荧光示波器暗色主题（自动记忆偏好）。
- **百万点流畅 + 归一化叠加 (`O` / `N`)**：模拟通道用 LTTB 降采样保留毛刺，数字通道用 min-max 包络降采样；支持堆叠分图、单轴叠加与「归一化 0–100% 叠加」对比不同量纲通道相位。
- **自动参数测量**：右侧面板实时计算当前视图窗口内的 Min / Max / Vpp / Mean / **RMS** / Std，以及**频率、周期、占空比、10–90% 上升/下降时间**。
- **事件 / 边沿 / 毛刺搜索 (`/`)**：支持按上升沿、下降沿、高于/低于阈值全波形检索异常事件，画布高亮标记并支持上/下一个一键跳转。
- **数字协议解码 (`P`)**：内置 **UART / I2C / SPI** 协议解码器，直接对模拟示波器通道或 VCD 数字通道阈值二值化并在画布上绘制解码气泡。
- **时间轴书签 (`B`)**：在感兴趣的时间点打标记并快速回跳，导出 `.json` 时一并保留书签元数据。
- **实时窗口 FFT 频谱 (`S`)**：纯 JS 基-2 Cooley-Tukey FFT，支持 Hann / Hamming / Blackman / 矩形窗、dB 与线性幅值切换、自动标出峰值频率。
- **数学运算通道 (`M`)**：内置 `A - B`、`A + B`、`A × B`（自动推导 `V × A → W`）、`A ÷ B`（`V ÷ A → Ω`）、`dA/dt`、`∫A dt` 与 9 点滑动平均滤波。
- **通道探头设置与多文件对比**：点击底部图例齿轮 `⚙` 可改名、改单位、设探头倍率与偏置；再次拖入文件或点击「+ 对比」可重采样对齐后追加通道。
- **相对 / 绝对时间轴 (`T`) 与多格式导出 (`Ctrl/Cmd + S`)**：支持裁剪导出无损 RIGOL `.bin`、`.csv`、`.json`（含书签）或 `.png` 截图。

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
| `N` | 叠加模式下切换原始纵轴 / 归一化 (0–100%) |
| `T` | 切换相对时间 / 绝对时间轴 |
| `S` | 显示 / 隐藏窗口 FFT 频谱 |
| `M` | 打开新建数学通道弹窗 |
| `/` | 打开 / 关闭事件与毛刺搜索栏 |
| `P` | 打开 / 关闭协议解码栏（UART / I2C / SPI） |
| `B` | 在当前光标或视图中心添加时间轴书签 |
| `D` | 切换亮色 / 示波器暗黑主题 |
| `Ctrl` / `Cmd` + `S` | 打开剪切导出弹窗（`.bin` / `.csv` / `.json` / `.png`） |
| `Esc` | 关闭当前弹窗或工具栏 |

## 项目结构与开发

```
waveform-viewer/
├── index.html                    # 构建产出的单文件版本（零依赖，双击即用）
├── src/
│   ├── template.html             # HTML 骨架、工具栏与弹窗
│   ├── styles.css                # 亮色 / 示波器暗黑双主题样式表
│   ├── parsers/                  # 各格式独立解析器 + 流式 CSV + 注册表
│   ├── core/                     # LTTB、FFT、自动测量、事件搜索、协议解码、演示生成、数学通道、Worker、导出
│   └── ui/                       # 画布渲染与交互控制
├── tools/
│   ├── build.js                  # 零依赖 Node 打包脚本 -> index.html（含内联 Worker 注入）
│   ├── make-sample-bin.js        # 生成合成 RIGOL .bin 测试样本
│   └── verify-sample.js          # 从 index.html 提取核心模块做 17 项端到端校验
├── .github/
│   ├── workflows/ci.yml          # GitHub Actions 自动构建与自测
│   └── ISSUE_TEMPLATE/           # 未知波形格式样本提交模板
└── LICENSE
```

```bash
npm run build      # 将 src/ 打包为单文件 index.html
npm run sample     # 生成示例 RIGOL .bin 波形
npm run verify     # 从 index.html 提取核心模块执行全部 17 项自测
npm test           # 一键执行 build + sample + verify
```

## License

[MIT](LICENSE)
