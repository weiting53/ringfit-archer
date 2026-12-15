// 健身環輸入：自動歸零、偵測每一下出力、換算 kg
// 校正（2026-11-10 體重計，12 點，R²=0.92）：kg = 0.00615·Δ + 0.66，只校正了「壓」的方向（Δ > 0）
// 「拉」的方向（Δ < 0）沒有校正，畫面上的 kg 會標「未校正」
import { connectRing } from './joycon.js';

export const KG_A = 0.00615, KG_B = 0.66;
const ON = 300;      // |Δ| 超過這個開始算一下（約 2.5 kg）
const OFF = 180;     // |Δ| 低於這個算放開（要高過壓後殘留的 100~160）
const OFF_MS = 250;  // 放開要維持這麼久才算這下結束
const MIN_MS = 350;  // 一下至少要用力這麼久，太短當雜訊
const STILL = 25;    // 放鬆時，|最近變化| 小於這個才更新基準
export const kgOf = d => Math.max(0, KG_A * Math.abs(d) + KG_B);

export function createRing({ sim = false, replay = null } = {}) {
  const R = {
    connected: false, raw: 0, base: null, delta: 0, kg: 0,
    phase: 'idle',          // idle 還沒歸零／rest 放鬆／effort 用力中／settle 剛放開
    peak: 0, effortMs: 0,
    hist: [],               // 最近 8 秒 { t, d }
    onRep: null,            // 每做完一下呼叫 onRep({ peak, kg, pulled, ms })
    onImu: null,            // 手把加速度計 onImu(ax, ay, az)，單位 G（給轉向用）
    onButton: null,         // 手把按鍵剛按下 onButton('A')
    ref: 900,               // 進度條滿格的 Δ，會跟著玩家最好的出力調整
    error: '',
  };
  let lastRaw = null, offT = 0, startT = 0, ema = null, zeroReq = false, stillT = 0;
  let lastFeedT = 0;              // 最後一次收到環的讀數（訊號中斷偵測用）
  let resetSign = 0, resetMag = 0, resetT = -1e9;// 用力太久被強制歸零時，那一下的方向和時間（放開時會出現反方向的假出力）

  function feed(raw, now = performance.now()) {
    lastFeedT = now;
    if (R.lost) { R.lost = false; zeroReq = true; }   // 訊號回來：重新歸零
    R.raw = raw;
    if (ema === null) ema = raw;
    const jitter = Math.abs(raw - ema); ema += (raw - ema) * 0.2;
    if (R.base === null) { R.base = raw; R.phase = 'rest'; }
    // 要求歸零：等環穩住（沒在變）0.3 秒才歸零，避免剛好在用力時把基準設錯
    stillT = jitter < STILL ? (stillT || now) : 0;
    if (zeroReq && R.phase !== 'effort' && stillT && now - stillT > 300) { R.base = raw; R.phase = 'rest'; zeroReq = false; }
    let d = raw - R.base;
    // 放鬆時慢慢追基準：每一下用力前都重新歸零（壓過後會殘留 1~2 kg）
    if ((R.phase === 'rest' || R.phase === 'settle') && Math.abs(d) < OFF && jitter < STILL) {
      R.base += (raw - R.base) * 0.08; d = raw - R.base;
    }
    R.delta = d; R.kg = Math.abs(d) < ON * 0.5 ? 0 : kgOf(d);
    const a = Math.abs(d);
    if (R.phase !== 'effort') {
      if (a > ON) { R.phase = 'effort'; R.peak = d; startT = now; offT = 0; }
      else if (R.phase === 'settle' && jitter < STILL) R.phase = 'rest';
    } else {
      if (a > Math.abs(R.peak)) R.peak = d;
      // 用力超過 6 秒還沒放開，而且環是穩的：多半是基準錯了（例如歸零時正在用力），重新歸零，這下不算
      if (now - startT > 6000 && stillT && now - stillT > 1000) { resetSign = Math.sign(d); resetMag = Math.abs(d); resetT = now; R.base = raw; R.phase = 'rest'; R.delta = 0; R.kg = 0; return; }
      // 剛被強制歸零（例如一直壓著超過 6 秒）之後放開：讀數會往反方向跳一大段，那不是出力。
      // 10 秒內出現反方向、而且環已經穩住 0.4 秒 → 直接當新的基準，這下不算
      if (now - resetT < 10000 && Math.sign(d) === -resetSign && Math.abs(a - resetMag) < resetMag * 0.5 && stillT && now - stillT > 400) {
        R.base = raw; R.phase = 'rest'; R.delta = 0; R.kg = 0; resetT = -1e9; return;
      }
      if (a < OFF) {
        offT = offT || now;
        if (now - offT > OFF_MS) {
          const ms = offT - startT;
          R.phase = 'settle';
          if (ms >= MIN_MS) {
            const pk = Math.abs(R.peak);
            R.ref = Math.max(700, Math.min(2400, Math.max(R.ref * 0.9, pk * 1.05)));
            R.onRep?.({ peak: R.peak, kg: kgOf(R.peak), pulled: R.peak < 0, ms });
          }
        }
      } else offT = 0;
    }
    R.hist.push({ t: now, d });
    while (R.hist.length && now - R.hist[0].t > 8000) R.hist.shift();
    lastRaw = raw;
  }

  // 0~1：目前出力占進度條的多少（給人魚、場景、進度條用）
  R.level = () => Math.min(1, Math.abs(R.delta) / R.ref);
  let watch = null;
  R.zero = () => { zeroReq = true; };

  R.connect = async () => {
    R.error = '';
    try {
      const dev = await connectRing(v => feed(v), (ax, ay, az) => R.onImu?.(ax, ay, az), b => R.onButton?.(b));
      R.connected = true; lastFeedT = performance.now();
      setTimeout(R.zero, 600);
      // 手把斷線（沒電、離太遠）：讀數會停在最後一個值，人魚會一直被當成在出力往前游。
      // 超過 0.8 秒沒收到讀數就把出力歸 0；藍牙真的斷掉就標成未連線，讓玩家可以重連
      if (!watch) watch = setInterval(() => {
        if (R.connected && !R.lost && performance.now() - lastFeedT > 800) {
          R.lost = true; R.delta = 0; R.kg = 0; R.phase = 'idle'; R.hist.length = 0; R.onLost?.('stale');
        }
      }, 250);
      navigator.hid?.addEventListener('disconnect', e => {
        if (e.device !== dev || !R.connected) return;
        R.connected = false; R.lost = true; R.delta = 0; R.kg = 0; R.phase = 'idle'; R.hist.length = 0; R.onLost?.('disconnect');
      });
    } catch (e) { R.error = e.message; throw e; }
  };

  // ?replay=檔案.json：重播之前真的玩過、從錄影讀出來的 kg（{ fps, kg: [...] }），用來重拍遊戲畫面。
  // 換回環的讀數（kg → Δ），走跟真的環一樣的判斷（哪時算一下、峰值多少）。呼叫 R.replayGo() 才開始播。
  if (replay) {
    R.connected = true; R.replay = true;
    let data = null, t0 = null;
    fetch(replay).then(r => r.json()).then(d => { data = d; });
    R.replayGo = () => { t0 = performance.now(); };
    R.replayDone = () => !!data && t0 !== null && (performance.now() - t0) / 1000 * data.fps >= data.kg.length;
    setInterval(() => {
      let kg = 0;
      if (data && t0 !== null) { const i = Math.floor((performance.now() - t0) / 1000 * data.fps); kg = data.kg[Math.min(i, data.kg.length - 1)] || 0; if (i >= data.kg.length) kg = 0; }
      feed(3360 + (kg > 0 ? (kg - KG_B) / KG_A : 0));
    }, 15);
  }
  // ?simring：只給沒有健身環的截圖測試用，出力是假的，不要拿來拍 demo
  if (sim) {
    R.connected = true; R.sim = true;
    let t0 = null;
    setInterval(() => {
      t0 ??= performance.now() + 1500;   // 先放鬆 1.5 秒才開始
      const t = Math.max(0, (performance.now() - t0) / 1000), c = t ? t % 4.2 : 4;
      const amp = (1400 + 300 * Math.sin(t / 3)) * (sim === 'pull' ? -1 : 1);
      const f = c < 1.2 ? Math.sin(c / 1.2 * Math.PI / 2) : c < 1.7 ? 1 : c < 3.2 ? Math.cos((c - 1.7) / 1.5 * Math.PI / 2) : 0;
      feed(3360 + amp * f + (Math.random() - 0.5) * 3);
    }, 15);
  }
  return R;
}

// 畫最近 8 秒的出力曲線（kg）
export function drawForce(cv, R) {
  const ctx = cv.getContext('2d'), W = cv.width, H = cv.height, now = performance.now();
  ctx.clearRect(0, 0, W, H);
  const maxKg = Math.max(8, Math.ceil(kgOf(R.ref) / 2) * 2);
  ctx.strokeStyle = 'rgba(255,255,255,.12)'; ctx.fillStyle = 'rgba(255,255,255,.45)'; ctx.font = `${H * 0.11}px sans-serif`; ctx.lineWidth = 1;
  for (let k = 0; k <= maxKg; k += maxKg / 2) {
    const y = H - 4 - (k / maxKg) * (H - 10);
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); ctx.fillText(`${k}`, 3, y - 2);
  }
  if (R.hist.length < 2) return;
  const g = ctx.createLinearGradient(0, 0, W, 0); g.addColorStop(0, 'rgba(127,232,240,.2)'); g.addColorStop(1, '#7fe8f0');
  ctx.strokeStyle = g; ctx.lineWidth = 3; ctx.lineJoin = 'round'; ctx.beginPath();
  R.hist.forEach((h, i) => {
    const x = W - (now - h.t) / 8000 * W, kg = Math.abs(h.d) < ON * 0.5 ? 0 : kgOf(h.d);
    const y = H - 4 - Math.min(1, kg / maxKg) * (H - 10);
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  });
  ctx.stroke();
}
