# Universal Waveform Viewer · waveform-viewer (v2.1)

> Single-file, zero-dependency universal oscilloscope & waveform viewer. Double-click `index.html` to run — everything stays 100% local in your browser with no server or install required.

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![deps](https://img.shields.io/badge/dependencies-0-success.svg)]()
[![single-file](https://img.shields.io/badge/dist-single%20index.html-brightgreen.svg)]()

**Live Demo → https://miaoxiaohu.github.io/waveform-viewer/** (click **⚡ 演示波形** to try all features instantly without uploading a file)

## Supported Formats

| Category | Format | Details |
| --- | --- | --- |
| **RIGOL** | `.bin` (`RG01`/`RG02`/`RG03`) | DS1000Z, MSO5000, DS7000, DHO800/1000, DS8000/MSO8000 (up to 16 channels, custom probe labels, lossless `.bin` cropping) |
| **RIGOL** | `.wfm` | DS1000Z / MSO1000Z, DS1000E/D |
| **Keysight / Agilent** | `.bin` (`AG`) | InfiniiVision / Infiniium official binary waveform format |
| **Siglent** | `.bin` | SDS1000X-E / SDS2000X Plus / SDS800X HD (8/16-bit) |
| **Tektronix** | `.isf` / `.wfm` | Internal Storage Format `.isf` and `WFM#001/002/003` |
| **Text Tables** | `.csv` / `.tsv` / `.txt` | Streaming chunked parser for large captures; auto-detects delimiters, time column/units (`s`/`ms`/`µs`/`ns`), channel names & units |
| **Audio / Sensors** | `.wav` | RIFF/WAVE (PCM 8/16/24/32-bit & IEEE Float 32/64-bit, multi-channel) |
| **Digital Logic** | `.vcd` | IEEE 1364 Value Change Dump with crisp step-wave rendering |
| **Raw Binary** | `.raw` / any binary | Interactive import modal for custom dtype (`int8`..`float64`), endianness, interleaved/planar layout, header skip, sample rate & scaling |

## Highlights

- **Zero-Dependency Single-File Build + Inline Web Worker**: Modular source in `src/` bundled into root `index.html` via `node tools/build.js` (0 npm packages); files ≥ 1 MB parse off-thread in an inline Blob Web Worker with automatic main-thread fallback.
- **Built-in Demo & Dark Oscilloscope Theme (`D`)**: One-click 4-channel mixed-signal demo generator (buck switching node w/ ringing, 5 V rail glitches, inductor current, 115200 bps UART) and persistent high-contrast phosphor dark mode.
- **Stacked, Overlay & Normalized Modes (`O` / `N`)**: Compare channels in stacked lanes, shared-axis overlay, or 0–100% normalized overlay for cross-unit phase alignment.
- **Auto Waveform Measurements**: Live window-scoped Min, Max, Vpp, Mean, **RMS**, Std, **Frequency, Period, Duty Cycle, and 10–90% Rise / Fall Time**.
- **Event / Edge / Glitch Search (`/`)**: Find rising/falling edges or above/below threshold excursions across millions of samples with on-canvas markers and Prev/Next jump.
- **Protocol Decoder (`P`)**: Built-in **UART / I2C / SPI** decoders with configurable logic thresholds and on-canvas decoded byte bubbles.
- **Timeline Bookmarks (`B`)**: Drop named markers on the timeline, jump between them, and export them inside `.json` snapshots.
- **Window-Scoped FFT (`S`) & Math Channels (`M`)**: Pure-JS radix-2 Cooley-Tukey FFT (Hann / Hamming / Blackman / Rect, dB / linear) and math ops (`+`, `-`, `×`, `÷`, `dA/dt`, `∫A dt`, moving average) with automatic unit inference (`V × A → W`, `V ÷ A → Ω`).
- **Probe Scaling, Multi-File Comparison & Export (`Ctrl/Cmd+S`)**: Per-channel multiplier/offset/unit (`⚙`), multi-file append with resampling, relative/absolute time axis (`T`), and `.bin`/`.csv`/`.json`/`.png` export.

## Development

```bash
npm run build      # Bundle src/ -> index.html (with inline worker source)
npm run sample     # Generate sample/DHO814_demo.bin
npm run verify     # Run 17 end-to-end checks extracted from index.html
npm test           # build + sample + verify
```

## License

[MIT](LICENSE)
