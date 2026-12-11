# Universal Waveform Viewer · waveform-viewer (v2.0)

> Single-file, zero-dependency universal oscilloscope & waveform viewer. Double-click `index.html` to run — everything stays 100% local in your browser with no server or install required.

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![deps](https://img.shields.io/badge/dependencies-0-success.svg)]()
[![single-file](https://img.shields.io/badge/dist-single%20index.html-brightgreen.svg)]()

**Live Demo → https://miaoxiaohu.github.io/waveform-viewer/**

## Supported Formats

| Category | Format | Details |
| --- | --- | --- |
| **RIGOL** | `.bin` (`RG01`/`RG02`/`RG03`) | DS1000Z, MSO5000, DS7000, DHO800/1000, DS8000/MSO8000 (up to 16 channels, custom probe labels, lossless `.bin` cropping) |
| **RIGOL** | `.wfm` | DS1000Z / MSO1000Z, DS1000E/D |
| **Keysight / Agilent** | `.bin` (`AG`) | InfiniiVision / Infiniium official binary waveform format |
| **Siglent** | `.bin` | SDS1000X-E / SDS2000X Plus / SDS800X HD (8/16-bit) |
| **Tektronix** | `.isf` / `.wfm` | Internal Storage Format `.isf` and `WFM#001/002/003` |
| **Text Tables** | `.csv` / `.tsv` / `.txt` | Auto-detects delimiters, time column/units (`s`/`ms`/`µs`/`ns`), channel names & units |
| **Audio / Sensors** | `.wav` | RIFF/WAVE (PCM 8/16/24/32-bit & IEEE Float 32/64-bit, multi-channel) |
| **Digital Logic** | `.vcd` | IEEE 1364 Value Change Dump with crisp step-wave rendering |
| **Raw Binary** | `.raw` / any binary | Interactive import modal for custom dtype (`int8`..`float64`), endianness, interleaved/planar layout, header skip, sample rate & scaling |

## Highlights

- **Zero-Dependency Single-File Build**: Modular source in `src/` bundled into root `index.html` via `node tools/build.js` (0 npm packages).
- **Stacked & Overlay Modes (`O`)**: Switch between per-channel stacked lanes and single-axis overlay comparison.
- **Window-Scoped FFT (`S`)**: Pure-JS radix-2 Cooley-Tukey FFT (Hann / Hamming / Blackman / Rect windows, dB / linear scale, automatic peak frequency readout).
- **Math Channels (`M`)**: `A - B`, `A + B`, `A × B` (auto unit `V × A → W`), `A ÷ B` (`V ÷ A → Ω`), `dA/dt`, `∫A dt`, and 9-point moving average.
- **Per-Channel Probe Scale / Offset / Unit**: Click the gear icon (`⚙`) on any legend chip to apply probe multipliers (`×0.1`/`×1`/`×10`/`×100`/custom), vertical offset, or rename/re-unit channels.
- **Multi-File Comparison**: Drop a second file or click `+ 对比` to replace or append channels (auto-resampled to align timebases).
- **Relative / Absolute Time Axis (`T`)** & **Multi-Format Export (`Ctrl/Cmd+S`)**: Export cropped `.bin` (lossless for RIGOL `.bin`), `.csv`, `.json`, or `.png` snapshot.

## Development

```bash
npm run build      # Bundle src/ -> index.html
npm run sample     # Generate sample/DHO814_demo.bin
npm run verify     # Run 12 end-to-end checks extracted from index.html
npm test           # build + sample + verify
```

## License

[MIT](LICENSE)
