# Universal Waveform Viewer · waveform-viewer (v3.0)

> Single-file, zero-dependency universal oscilloscope & waveform viewer. Double-click `index.html` to run — everything stays 100% local in your browser with no server or install required, plus an optional PWA offline shell & OS file handler when hosted over HTTPS.

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![deps](https://img.shields.io/badge/dependencies-0-success.svg)]()
[![single-file](https://img.shields.io/badge/dist-single%20index.html-brightgreen.svg)]()
[![pwa](https://img.shields.io/badge/PWA-optional%20offline-0ea5e9.svg)]()

**Live Demo → https://miaoxiaohu.github.io/waveform-viewer/** (click **⚡ 演示波形** / **Demo** to try all features instantly without uploading a file; toggle **EN / 中** in the top bar)

## Supported Formats

| Category | Format | Details |
| --- | --- | --- |
| **RIGOL** | `.bin` (`RG01`/`RG02`/`RG03`) | DS1000Z, MSO5000, DS7000, DHO800/1000, DS8000/MSO8000 (up to 16 channels, custom probe labels, lossless `.bin` cropping & generic RG01 export) |
| **RIGOL** | `.wfm` | DS1000Z / MSO1000Z, DS1000E/D |
| **Keysight / Agilent** | `.bin` (`AG` / `AG10`) | InfiniiVision / Infiniium official binary waveform format (both import & AG10 `.bin` export) |
| **Siglent** | `.bin` | SDS1000X-E / SDS2000X Plus / SDS800X HD (8/16-bit) |
| **Tektronix** | `.isf` / `.wfm` | Internal Storage Format `.isf` and `WFM#001/002/003` |
| **Teledyne LeCroy** | `.trc` | `WAVEDESC` format (BE/LE, 8/16-bit, optional SCPI `#9` prefix) |
| **OWON** | `.bin` | `SPB*` header and `CH1..CH4` channel blocks |
| **GW Instek** | `.lsf` | ASCII `key,value;` header + `#<n><len>` binary waveform payload |
| **Rohde & Schwarz** | `.bin` | `RSWFM` / `R&S` binary waveform format |
| **Text Tables** | `.csv` / `.tsv` / `.txt` | Streaming chunked parser for large captures; auto-detects delimiters, time column/units (`s`/`ms`/`µs`/`ns`), channel names & units |
| **Audio / Sensors** | `.wav` | RIFF/WAVE (PCM 8/16/24/32-bit & IEEE Float 32/64-bit, multi-channel) |
| **Digital Logic** | `.vcd` | IEEE 1364 Value Change Dump with crisp step-wave rendering |
| **Workspace** | `.wvproj` | Save & restore zoom window, T1/T2 cursors, bookmarks, probe scaling, theme & channel state (with automatic per-file restore) |
| **Raw Binary** | `.raw` / any binary | Interactive import modal with 128-byte Hex preview & copyable diagnostics, custom dtype (`int8`..`float64`), endianness, interleaved/planar layout, header skip & sample rate |

## Highlights

- **Single-File Core + Optional PWA Shell**: Modular source in `src/` bundled into root `index.html` via `node tools/build.js` (0 npm packages) that opens directly via `file://`. When served over HTTPS/localhost, `manifest.json` and `sw.js` enable offline caching and OS file-handler integration. Files ≥ 1 MB parse off-thread in an inline Blob Web Worker with cancellation support and automatic `rawBuffer` release for large (>32 MB) non-RIGOL captures.
- **Built-in Demo, Dark Theme (`D`), EN/ZH i18n & Shortcuts Guide (`?`)**: One-click 4-channel mixed-signal demo generator, persistent high-contrast phosphor dark mode, instant Chinese/English UI switcher, and `?` keyboard cheat sheet.
- **Stacked, Overlay, Normalized (`O` / `N`) & Trackpad Gestures**: LTTB / min-max decimation for smooth multi-million-point rendering, trackpad pinch-to-zoom and 2-finger pan, and responsive canvas reflow when collapsing sidebars.
- **Auto Waveform Measurements**: Live window-scoped Min, Max, Vpp, Mean, **RMS**, Std, **Frequency, Period, Duty Cycle, and 10–90% Rise / Fall Time**.
- **6 Protocol Decoders (`P`)**: Built-in **UART / I2C / SPI / CAN / I2S / 1-Wire** decoders with configurable logic thresholds, on-canvas decoded bubbles, packet table, and an **Errors-only** filter.
- **XY Lissajous (`X`) & Reference Trace Lock (`Ref`)**: Interactive dual-channel XY plotting and translucent dashed reference trace snapshots for before/after comparison.
- **Event / Edge / Glitch Search (`/`) & Timeline Bookmarks (`B`)**: Search rising/falling edges or threshold excursions across millions of samples and save named timeline markers in `.json` / `.wvproj`.
- **Window-Scoped FFT (`S`) & Math Channels (`M`)**: Pure-JS radix-2 Cooley-Tukey FFT (Hann / Hamming / Blackman / Rect, dB / linear) and math ops (`+`, `-`, `×`, `÷`, `dA/dt`, `∫A dt`, moving average) with automatic unit inference (`V × A → W`, `V ÷ A → Ω`).
- **Pro Export (`Ctrl/Cmd+S`)**: Export cropped **RIGOL `.bin`** (lossless byte crop for original RIGOL files or generic RG01 encoding), **Keysight `.bin` (AG10)**, `.csv`, `.json` (with bookmarks), and **report-mode `.png`** with an embedded cursor & measurement summary table.

## Development

```bash
npm run build      # Bundle src/ -> index.html (with inline worker source)
npm run sample     # Generate sample/DHO814_demo.bin
npm run verify     # Run 23 end-to-end checks extracted from index.html
npm run ui-test    # Run zero-dependency headless Chrome/Edge CDP UI smoke test
npm test           # build + sample + verify
```

## License

[MIT](LICENSE)
