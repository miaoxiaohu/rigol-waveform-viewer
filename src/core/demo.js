// ============================================================
// BUILT-IN DEMO WAVEFORM GENERATOR (ZERO ASSET OVERHEAD)
// Generates a realistic 4-channel mixed-signal capture:
//   1. SW      (0-12V 50kHz buck converter switching node w/ ringing)
//   2. VOUT    (5.0V rail w/ switching ripple + 2 transient glitches)
//   3. IL      (1.2A ± 0.35A inductor current triangle wave)
//   4. UART_TX (115200 bps 8N1 digital frame: "OK\r\n")
// ============================================================

function generateDemoWaveform() {
  const sampleRate = 10e6; // 10 MSa/s
  const dt = 1.0 / sampleRate;
  const n = 50000;         // 5 ms total capture

  const sw = new Float32Array(n);
  const vout = new Float32Array(n);
  const il = new Float32Array(n);
  const uart = new Float32Array(n);

  const fSw = 50000; // 50 kHz switching frequency
  const period = 1 / fSw;
  const duty = 0.42;

  for (let i = 0; i < n; i++) {
    const t = i * dt;
    const phase = (t % period) / period;

    // 1. SW switching node: 0 -> 12V with realistic rise/fall edges & damped LC ringing
    let vSw = 0;
    const edgeFrac = 0.015;
    if (phase < edgeFrac) {
      vSw = 12 * (phase / edgeFrac);
    } else if (phase < duty) {
      const dtEdge = (phase - edgeFrac) * period;
      const ring = 1.6 * Math.exp(-dtEdge / 4.5e-7) * Math.sin(2 * Math.PI * 3.5e6 * dtEdge);
      vSw = 12 + ring;
    } else if (phase < duty + edgeFrac) {
      vSw = 12 * (1 - (phase - duty) / edgeFrac);
    } else {
      const dtEdge = (phase - duty - edgeFrac) * period;
      vSw = -0.6 * Math.exp(-dtEdge / 3e-7) * Math.sin(2 * Math.PI * 4.2e6 * dtEdge);
    }
    sw[i] = vSw + 0.04 * Math.sin(2 * Math.PI * 1.13e6 * t);

    // 2. VOUT: 5.0V + 45mVpp ripple + two deterministic load-step / EMI glitches
    let vOut = 5.0 + 0.022 * Math.sin(2 * Math.PI * fSw * t - 0.6) + 0.005 * Math.sin(2 * Math.PI * 3 * fSw * t);
    if (i > 14200 && i < 14260) {
      vOut += 0.42 * Math.exp(-Math.pow((i - 14230) / 10, 2));
    }
    if (i > 36800 && i < 36860) {
      vOut -= 0.38 * Math.exp(-Math.pow((i - 36830) / 10, 2));
    }
    vout[i] = vOut;

    // 3. IL: 1.2A triangular inductor current synchronized with SW
    const tri = phase < duty
      ? (-0.35 + 0.70 * (phase / duty))
      : (0.35 - 0.70 * ((phase - duty) / (1 - duty)));
    il[i] = 1.2 + tri + 0.01 * Math.sin(2 * Math.PI * 910e3 * t);
  }

  // 4. UART_TX: 115200 bps 8N1 idle high (3.3V), sending "OK\r\n" twice
  uart.fill(3.3);
  const baud = 115200;
  const spb = sampleRate / baud;
  const msg = 'OK\r\n';
  const bursts = [6000, 28000];
  for (const base of bursts) {
    let cursor = base;
    for (let c = 0; c < msg.length; c++) {
      const code = msg.charCodeAt(c);
      // 1 start bit (0), 8 data bits LSB-first, 1 stop bit (1)
      const bits = [0];
      for (let b = 0; b < 8; b++) bits.push((code >> b) & 1);
      bits.push(1);
      for (let b = 0; b < bits.length; b++) {
        const s0 = Math.round(cursor + b * spb);
        const s1 = Math.min(n, Math.round(cursor + (b + 1) * spb));
        const lvl = bits[b] ? 3.3 : 0.0;
        for (let k = s0; k < s1; k++) uart[k] = lvl;
      }
      cursor += (bits.length + 2) * spb;
    }
  }

  const mkCh = (name, chNumber, unit, kind, samples) => {
    const st = computeStatsFromArray(samples);
    return {
      name, chNumber, unit, kind,
      scale: 1, offset: 0,
      samples,
      min: st.min, max: st.max, mean: st.mean, std: st.std,
      xIncrement: dt, sampleInterval: dt,
      enabled: true,
    };
  };

  return normalizeWaveform({
    format: { name: 'DEMO', desc: '内置电源 + UART 混合信号演示波形' },
    parserId: 'demo',
    model: 'Buck + UART Demo',
    serial: 'SIM-2026',
    date: '2026-12-11',
    time: '09:00:00',
    fileSize: n * 4 * 4,
    sampleInterval: dt,
    supportsBinaryCrop: false,
    supportsOutlierFilter: false,
    channels: [
      mkCh('SW', 1, 'V', 'analog', sw),
      mkCh('VOUT', 2, 'V', 'analog', vout),
      mkCh('IL', 3, 'A', 'analog', il),
      mkCh('UART_TX', 4, 'V', 'digital', uart),
    ],
  });
}
