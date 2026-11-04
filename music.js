// 配樂：全部用 WebAudio 即時合成（不需要音檔、沒有授權問題）
// 結構：A 小調、Am–F–Dm–E 四小節循環、104 BPM。分五層，依遊戲狀態淡入淡出：
//   pad   低音弦樂墊（一直在）          arp   琶音（選單、跑步）
//   bass  八分音符低音脈動（跑步）        drums 大鼓／小鼓／腳踏鈸（跑步，越快越密）
//   war   太鼓＋高八度旋律（血戰屍群）
// 區域：地鐵站整體加重低通、加長殘響；小巷稍暗。HP 低時加一個心跳低頻。

const BPM = 104, BEAT = 60 / BPM, STEP = BEAT / 2; // 八分音符
// 和弦（MIDI 音高）：Am, F, Dm, E
const CHORDS = [[45, 52, 57, 60, 64], [41, 48, 53, 57, 60], [38, 45, 50, 53, 57], [40, 47, 52, 56, 59]];
const BASS = [33, 29, 26, 28];
// 血戰旋律（每小節 8 個八分音符，null 是休止）
const WAR_MEL = [
  [69, null, 72, 71, 69, null, 64, null],
  [65, null, 69, 67, 65, null, 60, null],
  [62, null, 65, 64, 62, null, 69, 68],
  [68, null, 71, null, 76, null, 74, 71],
];
const mtof = m => 440 * Math.pow(2, (m - 69) / 12);

export function createMusic(ctx, opts = {}) {
  const AHEAD = opts.ahead || 0.15; // 測試時可以一次排好幾秒（OfflineAudioContext）
  const out = ctx.createGain(); out.gain.value = 0;
  const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -18; comp.ratio.value = 4;
  const tone = ctx.createBiquadFilter(); tone.type = 'lowpass'; tone.frequency.value = 9000; // 區域明暗
  out.connect(tone).connect(comp).connect(ctx.destination);

  // 殘響：自己產生一段衰減雜訊當脈衝響應
  const verb = ctx.createConvolver(), verbGain = ctx.createGain(); verbGain.gain.value = 0.25;
  const makeIR = sec => {
    const n = Math.floor(ctx.sampleRate * sec), b = ctx.createBuffer(2, n, ctx.sampleRate);
    for (let c = 0; c < 2; c++) { const d = b.getChannelData(c); for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3); }
    return b;
  };
  verb.buffer = makeIR(2.2); verb.connect(verbGain).connect(out);

  const bus = {};
  for (const k of ['pad', 'arp', 'bass', 'drums', 'war', 'heart']) {
    const g = ctx.createGain(); g.gain.value = 0; g.connect(out);
    const send = ctx.createGain(); send.gain.value = k === 'drums' || k === 'heart' ? 0.12 : 0.5; g.connect(send).connect(verb);
    bus[k] = g;
  }
  const noiseBuf = (() => { const n = ctx.sampleRate, b = ctx.createBuffer(1, n, ctx.sampleRate), d = b.getChannelData(0); for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1; return b; })();

  // ---- 音色 ----
  function pad(t, notes, dur) {
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 0.7;
    f.frequency.setValueAtTime(500, t); f.frequency.linearRampToValueAtTime(1100, t + dur * 0.5); f.frequency.linearRampToValueAtTime(600, t + dur);
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.07, t + 0.8); g.gain.setValueAtTime(0.07, t + dur - 0.6); g.gain.linearRampToValueAtTime(0, t + dur + 0.4);
    f.connect(g).connect(bus.pad);
    for (const m of notes) for (const det of [-7, 7]) {
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = mtof(m); o.detune.value = det;
      o.connect(f); o.start(t); o.stop(t + dur + 0.5);
    }
  }
  function pluck(t, m, vol, dest, type = 'triangle', len = 0.35) {
    const o = ctx.createOscillator(), g = ctx.createGain(); o.type = type; o.frequency.value = mtof(m);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0008, t + len);
    o.connect(g).connect(dest); o.start(t); o.stop(t + len + 0.05);
  }
  function bass(t, m, vol) {
    const o = ctx.createOscillator(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    o.type = 'sawtooth'; o.frequency.value = mtof(m); f.type = 'lowpass'; f.Q.value = 6;
    f.frequency.setValueAtTime(900, t); f.frequency.exponentialRampToValueAtTime(140, t + 0.2);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + STEP * 0.95);
    o.connect(f).connect(g).connect(bus.bass); o.start(t); o.stop(t + STEP);
  }
  function kick(t, vol, dest = bus.drums) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.setValueAtTime(130, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.18);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.32);
    o.connect(g).connect(dest); o.start(t); o.stop(t + 0.35);
  }
  function hiss(t, vol, len, type, freq, dest = bus.drums) {
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = noiseBuf; f.type = type; f.frequency.value = freq;
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + len);
    s.connect(f).connect(g).connect(dest); s.start(t, Math.random() * 0.5); s.stop(t + len + 0.02);
  }
  const snare = (t, v) => { hiss(t, v, 0.18, 'bandpass', 1800); pluck(t, 50, v * 0.6, bus.drums, 'triangle', 0.1); };
  const hat = (t, v) => hiss(t, v, 0.04, 'highpass', 7000);
  function taiko(t, vol) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.setValueAtTime(95, t); o.frequency.exponentialRampToValueAtTime(55, t + 0.25);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
    o.connect(g).connect(bus.war); o.start(t); o.stop(t + 0.55);
    hiss(t, vol * 0.5, 0.08, 'lowpass', 600, bus.war);
  }

  // ---- 排程：每 25 ms 往前排 0.15 秒內的八分音符 ----
  let step = 0, next = 0, running = false;
  const S = { intensity: 0, speed: 0, war: 0, heart: 0 }; // 目前的層狀態（給排程判斷要不要下音）
  function schedule() {
    if (!running) return;
    while (next < ctx.currentTime + AHEAD) {
      const t = next, bar = Math.floor(step / 8) % 4, s8 = step % 8;
      if (s8 === 0) pad(t, CHORDS[bar].slice(0, 4), BEAT * 4);
      // 琶音：選單時慢（四分音符），跑步時八分音符
      const ch = CHORDS[bar], arpNote = ch[[1, 2, 3, 4, 3, 2, 3, 4][s8]] + 12;
      if (S.intensity < 0.3 ? s8 % 2 === 0 : true) pluck(t, arpNote, 0.05, bus.arp);
      bass(t, BASS[bar] + (s8 === 7 ? 12 : 0), 0.18);
      // 鼓：越快越密
      if (s8 === 0 || s8 === 4 || (S.speed > 0.6 && s8 === 6)) kick(t, 0.5);
      if (s8 === 2 || s8 === 6) snare(t, 0.16);
      hat(t, s8 % 2 ? 0.05 : 0.08); if (S.speed > 0.75) hat(t + STEP / 2, 0.035);
      // 血戰：太鼓＋旋律
      if (S.war > 0.01) {
        if (s8 % 2 === 0 || s8 === 7) taiko(t, s8 === 0 ? 0.6 : 0.35);
        const m = WAR_MEL[bar][s8]; if (m) pluck(t, m, 0.07, bus.war, 'square', STEP * 1.6);
      }
      if (S.heart > 0.01 && (s8 === 0 || s8 === 1)) kick(t, s8 ? 0.25 : 0.4, bus.heart);
      next += STEP; step++;
    }
  }
  if (!opts.manual) setInterval(schedule, 25);

  let muted = false;
  try { muted = localStorage.getItem('ringgame_music_muted') === '1'; } catch (e) {}
  const level = { pad: 0, arp: 0, bass: 0, drums: 0, war: 0, heart: 0 };
  const ramp = (p, v, sec = 0.6) => { p.cancelScheduledValues(ctx.currentTime); p.setTargetAtTime(v, ctx.currentTime, sec / 3); };

  return {
    pump: () => schedule(), // 測試用：手動排程
    start() { if (running) return; running = true; next = ctx.currentTime + 0.05; ramp(out.gain, muted ? 0 : 0.7, 1.5); },
    get muted() { return muted; },
    toggleMute() {
      muted = !muted; try { localStorage.setItem('ringgame_music_muted', muted ? '1' : '0'); } catch (e) {}
      ramp(out.gain, muted ? 0 : 0.7, 0.3); return muted;
    },
    // 每幀呼叫：state = menu/play/pause/over；speed 0–1；battle、zone、hp
    update({ state, speed, battle, zone, hp }) {
      const play = state === 'play';
      S.speed = play ? speed : 0;
      S.intensity = play ? 0.4 + speed * 0.6 : 0.1;
      S.war = play && battle ? 1 : 0;
      S.heart = play && hp < 35 ? 1 : 0;
      const tgt = {
        pad: state === 'pause' ? 0.5 : 1,
        arp: state === 'menu' ? 0.9 : play ? 0.5 + speed * 0.3 : 0.4,
        bass: play ? 0.6 + speed * 0.4 : 0,
        drums: play ? Math.min(1, 0.25 + speed) : 0,
        war: S.war, heart: S.heart * 0.8,
      };
      if (battle && play) { tgt.arp = 0.2; tgt.drums = 1; }
      for (const k in tgt) if (Math.abs(tgt[k] - level[k]) > 0.02) { level[k] = tgt[k]; ramp(bus[k].gain, tgt[k], 0.8); }
      const z = zone === 'subway' ? { f: 1400, v: 0.55 } : zone === 'alley' ? { f: 4000, v: 0.3 } : { f: 9000, v: 0.22 };
      if (this._zf !== z.f) { this._zf = z.f; ramp(tone.frequency, z.f, 1.2); ramp(verbGain.gain, z.v, 1.2); }
    },
  };
}
