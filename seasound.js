// 海底遊戲的音效：全部用 Web Audio 現場合成，沒有音檔。
// 水底環境聲（低沉的水聲＋偶爾冒泡）、游動的水流聲（跟著速度變大變亮、隨擺尾起伏）、
// 每做一下的划水聲＋一串氣泡、任務中做完一下的提示音、任務完成的鈴聲。
// 瀏覽器規定要使用者按過鍵或點過畫面才能出聲，所以 start() 要在按鍵／點擊事件裡呼叫（可以重複呼叫）。
export function createSeaSound() {
  let ctx = null, master, noiseBuf, flowGain, flowFilter, ambFilter, analyser, kick = 0, on = true;
  const S = { get on() { return on; }, get started() { return !!ctx; } };
  const VOL = 0.55;

  function noiseSrc() { const n = ctx.createBufferSource(); n.buffer = noiseBuf; n.loop = true; n.loopStart = Math.random() * 1.5; return n; }

  S.start = () => {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
    ctx = new AC();
    master = ctx.createGain(); master.gain.value = on ? VOL : 0;
    analyser = ctx.createAnalyser(); analyser.fftSize = 1024;
    master.connect(analyser); analyser.connect(ctx.destination);
    // 2 秒白雜訊，水聲都從這裡濾出來
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    // 水底環境聲：很低的悶響，濾波頻率慢慢飄
    const amb = noiseSrc(); ambFilter = ctx.createBiquadFilter(); ambFilter.type = 'lowpass'; ambFilter.frequency.value = 180; ambFilter.Q.value = 0.4;
    const ambGain = ctx.createGain(); ambGain.gain.value = 0.5;
    const lfo = ctx.createOscillator(), lfoGain = ctx.createGain(); lfo.frequency.value = 0.07; lfoGain.gain.value = 60; lfo.connect(lfoGain); lfoGain.connect(ambFilter.frequency); lfo.start();
    amb.connect(ambFilter); ambFilter.connect(ambGain); ambGain.connect(master); amb.start();
    // 游動的水流聲：音量和亮度在 update() 裡跟著速度調
    const flow = noiseSrc(); flowFilter = ctx.createBiquadFilter(); flowFilter.type = 'bandpass'; flowFilter.frequency.value = 300; flowFilter.Q.value = 0.6;
    flowGain = ctx.createGain(); flowGain.gain.value = 0;
    flow.connect(flowFilter); flowFilter.connect(flowGain); flowGain.connect(master); flow.start();
  };

  // 一顆氣泡：音高很快往上滑的短正弦波
  function bubble(delay = 0, vol = 0.07, f0 = 350 + Math.random() * 900) {
    const t = ctx.currentTime + delay, dur = 0.06 + Math.random() * 0.09;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f0 * (1.5 + Math.random() * 0.8), t + dur);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0005, t + dur);
    o.connect(g); g.connect(master); o.start(t); o.stop(t + dur + 0.02);
  }
  // 一個音（提示音、鈴聲用）
  function tone(freq, delay, dur, vol, type = 'sine') {
    const t = ctx.currentTime + delay, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + 0.015); g.gain.exponentialRampToValueAtTime(0.0005, t + dur);
    o.connect(g); g.connect(master); o.start(t); o.stop(t + dur + 0.05);
  }

  // 每一格呼叫：speed = 現在游多快（m/s），vy = 上升／下潛的速度
  S.update = (dt, speed = 0, vy = 0) => {
    if (!ctx || ctx.state !== 'running') return;
    const v = Math.min(1, (speed + Math.abs(vy) * 0.6) / 9);
    kick += dt * (1.2 + v * 2.2);                                       // 擺尾：游越快擺越快
    const pulse = 0.72 + 0.28 * Math.sin(kick * Math.PI * 2);
    flowGain.gain.setTargetAtTime(Math.pow(v, 0.8) * 0.55 * pulse, ctx.currentTime, 0.08);
    flowFilter.frequency.setTargetAtTime(260 + v * 900, ctx.currentTime, 0.15);
    // 偶爾冒泡：平常每 3 秒左右一顆，游得快時多一點
    if (Math.random() < dt * (0.3 + v * 2.5)) bubble(0, 0.025 + v * 0.03);
  };

  // 做完一下往前衝：划水聲（雜訊從亮掃到悶）＋一串氣泡。strength 0~1 = 這下多用力
  S.stroke = (strength = 0.6) => {
    if (!ctx) return;
    const k = 0.45 + 0.55 * Math.min(1, Math.max(0, strength)), t = ctx.currentTime;
    const n = noiseSrc(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    f.type = 'bandpass'; f.Q.value = 0.9; f.frequency.setValueAtTime(1400 * k + 400, t); f.frequency.exponentialRampToValueAtTime(220, t + 0.7);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.9 * k, t + 0.07); g.gain.exponentialRampToValueAtTime(0.001, t + 0.85);
    n.connect(f); f.connect(g); g.connect(master); n.start(t); n.stop(t + 0.9);
    for (let i = 0, N = 4 + Math.round(k * 6); i < N; i++) bubble(0.05 + Math.random() * 0.5, 0.05 + 0.04 * k);
  };
  // 任務中做完一下：兩個往上的水滴音＋幾顆氣泡
  S.rep = () => { if (!ctx) return; tone(660, 0, 0.25, 0.12); tone(990, 0.09, 0.35, 0.1); for (let i = 0; i < 4; i++) bubble(Math.random() * 0.25, 0.05); };
  // 任務完成：往上的琶音
  S.complete = () => { if (!ctx) return; [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) => { tone(f, i * 0.11, 1.4, 0.13, 'triangle'); tone(f * 2, i * 0.11, 0.9, 0.035); }); for (let i = 0; i < 10; i++) bubble(Math.random() * 0.8, 0.045); };

  S.toggle = () => { on = !on; if (ctx) master.gain.setTargetAtTime(on ? VOL : 0, ctx.currentTime, 0.05); return on; };
  // 現在的輸出音量（0~1 左右），測試用
  S.level = () => { if (!ctx) return 0; const a = new Float32Array(analyser.fftSize); analyser.getFloatTimeDomainData(a); let s = 0; for (const x of a) s += x * x; return Math.sqrt(s / a.length); };
  return S;
}
