import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { connectRing, connectLeg } from './joycon.js';
import { createMusic } from './music.js';

// ---------- 可調參數（依 2026-10-23 實測：全力拉約 −2000、全力壓約 +1900） ----------
const CFG = {
  pullStart: 200,     // 往外拉超過這個偏移開始蓄力
  pullFull: 1300,     // 拉到這個偏移算滿弓
  pressFire: 600,     // 往內壓超過這個偏移發射
  chargeHold: 3.0,    // 放開後蓄力保留秒數
  runGyroMin: 40,     // 大腿角速度（度/秒）低於這個算沒在跑
  runGyroMax: 320,
  // 跳躍：手把綁大腿，騰空時加速度只降到 0.25–0.7 G、不會到 0，而且會上下跳動。
  // 用雙門檻：平滑後低於 0.6 G 算開始騰空，高於 0.85 G 才算落地；騰空超過 110 ms 判定為跳。
  // 實測：跳 160–300 ms，跑步大多 < 110 ms
  freefallG: 0.6,
  jumpExitG: 0.85,
  freefallMs: 110,
  // 2026-11-05 依 30 分鐘腿部紀錄改：真的跳騰空時加速度會掉到 0.17–0.24 G、大腿幾乎不轉（57–95 °/s）；
  // 跑步的騰空只到 ≥0.5 G、大腿轉很快（92–196 °/s）。所以「掉得夠深＋有蹬地」50 ms 就判定（快路徑），
  // 騰空時大腿轉太快的一律不算跳。校正 7 下跳：舊規則 6/7、延遲 113 ms；新規則 7/7、平均 79 ms
  deepG: 0.4,         // 快路徑：騰空中最低加速度要低於這個
  deepMs: 50,         //         而且已經騰空這麼久
  pushFast: 0.1,      //         起跳蹬地衝量至少這麼多
  jumpGyroMax: 160,   // 騰空期間大腿平均角速度（度/秒）超過這個 → 是跑步的步伐，不算跳
  jumpGap: 300,       // 兩次跳躍最短間隔（ms），連續快跳約 430 ms 一下
  pushMin: 0.15,      // 起跳前 0.4 秒蹬地的衝量 Σ(a−1)·dt（G·s）；跑步一步常常不到，濾掉部分誤判
  jumpGrace: 0.2,     // 路障經過後還有 0.2 秒可以跳過，補償偵測延遲
  maxSpeed: 14,       // 遊戲中最快速度（m/s）
  steerDead: 5,       // 健身環轉向：轉超過 5° 才開始移動
  steerFull: 25,      //             轉到 25° 移到最邊
  steerRate: 6,       //             跟上目標位置的速度（越小越鈍）
};
// 腿部校正過的門檻存在瀏覽器裡，下次開遊戲沿用
const LEG_KEY = 'ringgame_leg_cfg_v3'; // v1、v2 是舊的跳躍判斷，不再沿用
try { Object.assign(CFG, JSON.parse(localStorage.getItem(LEG_KEY) || '{}')); } catch (e) {}

const $ = id => document.getElementById(id);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const rand = (a, b) => a + Math.random() * (b - a);

// ---------- 輸入 ----------
const input = { run: 0, wantJump: false, ringOK: false, legOK: false, ringRaw: 0, ringDelta: 0, gyro: 0, acc: 1, thigh: 0, ringImu: false, roll: 0 };
const keys = new Set();
const bow = { charge: 0, live: 0, holdUntil: 0, pressLatched: false, cooldown: 0, kbCharge: 0 };

// 健身環：放開後會殘留 ±100 左右，所以基準在接近靜止時持續慢慢追
let ringBase = null; const ringInit = [];
let ringLog = [];
function onStrain(raw) {
  input.ringRaw = raw;
  if (SYNC) ringLog.push([Date.now(), raw]);
  if (ringBase === null) {
    ringInit.push(raw);
    if (ringInit.length >= 40) ringBase = ringInit.slice().sort((a, b) => a - b)[20];
    return;
  }
  if (Math.abs(raw - ringBase) < 250) ringBase += (raw - ringBase) * 0.01;
  input.ringDelta = raw - ringBase;
  if (state === 'play') {
    stats.maxPull = Math.max(stats.maxPull, -input.ringDelta);
    stats.maxPress = Math.max(stats.maxPress, input.ringDelta);
  }
}

// 健身環轉向：用右手把的重力方向算左右轉的角度。校正時記下「正拿」g0 和「往右轉」g1，
// 轉軸 = g0 × g1，之後用繞這個軸的帶號角度當左右
const ringG = new THREE.Vector3(0, 0, 1);
const steerCal = { g0: null, axis: null };
const STEER_KEY = 'ringgame_steer_v1';
try {
  const sc = JSON.parse(localStorage.getItem(STEER_KEY) || 'null');
  if (sc) { steerCal.g0 = new THREE.Vector3(...sc.g0); steerCal.axis = new THREE.Vector3(...sc.axis); }
} catch (e) {}
function onRingImu(ax, ay, az) {
  if (ax === 0 && ay === 0 && az === 0) return;   // IMU 沒開時整包都是 0
  input.ringImu = true;
  ringG.lerp(new THREE.Vector3(ax, ay, az), 0.08);
  if (steerCal.axis) {
    const g = ringG.clone().normalize();
    input.roll = THREE.MathUtils.radToDeg(Math.atan2(steerCal.axis.dot(steerCal.g0.clone().cross(g)), steerCal.g0.dot(g)));
  }
}
function calibrateSteer() {
  if (!input.ringImu) { setSt(['stCal'], '健身環還沒傳來動作資料', 'err'); return; }
  setSt(['stCal'], '雙手握環在胸前，保持不動…'); setGuide('ringHold');
  setTimeout(() => {
    steerCal.g0 = ringG.clone().normalize(); steerCal.axis = null;
    setSt(['stCal'], '現在把環往右轉（像方向盤右轉）'); setGuide('ringRight');
    const t0 = performance.now();
    const t = setInterval(() => {
      const g = ringG.clone().normalize();
      const ang = THREE.MathUtils.radToDeg(g.angleTo(steerCal.g0));
      if (performance.now() - t0 > 10000) {
        clearInterval(t); setGuide(null);
        setSt(['stCal'], `沒偵測到轉動（只轉了 ${ang.toFixed(0)}°，要 20°）。再按一次，轉大一點`, 'err');
        return;
      }
      if (ang > 20) {
        clearInterval(t);
        steerCal.axis = steerCal.g0.clone().cross(g).normalize();
        try { localStorage.setItem(STEER_KEY, JSON.stringify({ g0: steerCal.g0.toArray(), axis: steerCal.axis.toArray() })); } catch (e) {}
        setSt(['stCal'], '● 完成，左右轉試試看', 'ok'); setGuide(null);
      }
    }, 50);
  }, 1500);
}
$('btnCal').onclick = () => { audio(); calibrateSteer(); };

// 校正示範小人：站、原地跑、跟節拍跳、握環、轉環。藍色小方塊是綁在大腿上的手把
let guideMode = null, guideT0 = 0, guideBeat = -1;
function setGuide(mode) {
  guideMode = mode; guideT0 = performance.now(); guideBeat = -1;
  $('guide').classList.toggle('hidden', !mode);
  if (mode) requestAnimationFrame(drawGuide);
}
function drawGuide() {
  if (!guideMode) return;
  const c = $('guide'), g = c.getContext('2d'), W = c.width, H = c.height;
  const t = (performance.now() - guideT0) / 1000;
  g.clearRect(0, 0, W, H);
  g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(0, 0, W, H);
  g.strokeStyle = '#6a5a4a'; g.lineWidth = 2; g.beginPath(); g.moveTo(10, H - 14); g.lineTo(W - 10, H - 14); g.stroke();
  let lift = 0, crouch = 0, thighL = 0.05, thighR = -0.05, kneeL = 0.05, kneeR = 0.05, armL = 0.3, armR = -0.3, armsUp = false, text = '';
  if (guideMode === 'run') {
    const p = t * Math.PI * 2 * 2.2;
    thighL = Math.max(0, Math.sin(p)) * 1.1; thighR = Math.max(0, -Math.sin(p)) * 1.1;
    kneeL = thighL * 1.4; kneeR = thighR * 1.4; armL = -Math.sin(p) * 0.9; armR = Math.sin(p) * 0.9;
    lift = Math.abs(Math.sin(p)) * 3;
  } else if (guideMode === 'jump') {
    const beat = Math.floor(t - 0.5), ph = (t - 0.5) - beat; // 每秒一拍，從 0.5 秒開始
    if (t >= 0.5 && beat !== guideBeat) { guideBeat = beat; tone('square', 880, 880, 0.08, 0.15); }
    if (t >= 0.5) {
      if (ph < 0.12) crouch = ph / 0.12 * 12;
      else if (ph < 0.45) { const q = (ph - 0.12) / 0.33; lift = Math.sin(q * Math.PI) * 20; armsUp = true; text = '跳！'; }
      else if (ph < 0.6) crouch = (1 - (ph - 0.45) / 0.15) * 12;
    }
    thighL = thighR = crouch / 12 * 0.9; kneeL = kneeR = crouch / 12 * 1.8;
  }
  const hx = W / 2, groundY = H - 14, legLen = 26;
  const hipY = groundY - legLen * 2 + crouch - lift;
  const shY = hipY - 34, headY = shY - 14;
  g.lineCap = 'round'; g.lineWidth = 5; g.strokeStyle = '#f2e6d8';
  // 側面視角：大腿往前抬、小腿往後彎；遠側的腿畫暗一點
  const leg = (thigh, knee, col) => {
    const kx = hx + Math.sin(thigh) * legLen, ky = hipY + Math.cos(thigh) * legLen;
    const fx = kx + Math.sin(thigh - knee) * legLen, fy = ky + Math.cos(thigh - knee) * legLen;
    g.strokeStyle = col; g.beginPath(); g.moveTo(hx, hipY); g.lineTo(kx, ky); g.lineTo(fx, Math.min(fy, groundY)); g.stroke();
    return [kx, ky];
  };
  leg(thighR, kneeR, '#8a7a6a');
  const [klx, kly] = leg(thighL, kneeL, '#f2e6d8');
  g.save(); g.translate((hx + klx) / 2, (hipY + kly) / 2); g.rotate(-thighL);
  g.fillStyle = '#4a90e8'; g.fillRect(-4, -6, 8, 12); g.restore(); // 大腿上的手把
  g.strokeStyle = '#f2e6d8';
  g.beginPath(); g.moveTo(hx, hipY); g.lineTo(hx, shY); g.stroke();
  g.beginPath(); g.arc(hx, headY, 9, 0, 7); g.stroke();
  if (guideMode === 'ringHold' || guideMode === 'ringRight') {
    const rot = guideMode === 'ringRight' ? Math.min(1, t / 1.2) * 0.6 : 0;
    g.beginPath(); g.moveTo(hx, shY + 4); g.lineTo(hx + 12, shY + 20); g.stroke();
    g.save(); g.translate(hx + 10, shY + 22); g.rotate(rot);
    g.strokeStyle = '#c9c6c0'; g.lineWidth = 4; g.beginPath(); g.ellipse(0, 0, 24, 18, 0, 0, 7); g.stroke();
    g.fillStyle = '#e8202a'; g.fillRect(-4, -22, 8, 6);
    g.restore();
    if (guideMode === 'ringRight') { g.strokeStyle = '#ff8a3d'; g.lineWidth = 3; g.beginPath(); g.arc(hx + 10, shY + 22, 34, -1.2, -0.3); g.stroke(); text = '往右轉'; }
  } else {
    const arm = (a, col) => { g.strokeStyle = col; g.beginPath(); g.moveTo(hx, shY + 4); g.lineTo(armsUp ? hx + 8 : hx + Math.sin(a) * 22, armsUp ? shY - 18 : shY + 4 + Math.cos(a) * 22); g.stroke(); };
    arm(armR, '#8a7a6a'); arm(armL, '#f2e6d8');
  }
  if (text) { g.fillStyle = '#ff8a3d'; g.font = 'bold 18px "Microsoft JhengHei"'; g.textAlign = 'left'; g.fillText(text, 8, 22); }
  requestAnimationFrame(drawGuide);
}

// 腿部：角速度大小 → 跑步強度；失重 → 跳躍；重力方向 → 大腿角度
let ffMin = 9, ffGyro = 0, ffN = 0;
let gyroEma = 0, accS = 1, ffStart = 0, lastJump = 0, lastStep = 0, legStart = 0, lastFF = 0, push = 0, lastPush = 0;
const pushBuf = []; // 最近 0.4 秒的 [時間, 加速度]，起跳瞬間算蹬地衝量
let legLog = [], legCap = null; // 存檔用、校正時暫存 [t, 加速度, 角速度]
const grav = new THREE.Vector3(0, 0, 1), stand = new THREE.Vector3();
let standSet = false;
function onImu(ax, ay, az, gx, gy, gz) {
  const now = performance.now();
  if (!legStart) legStart = now;
  const g = Math.hypot(gx, gy, gz);
  gyroEma += (g - gyroEma) * 0.02;
  const a = Math.hypot(ax, ay, az);
  input.acc = a; input.gyro = gyroEma;
  if (SYNC) legLog.push([Date.now(), a.toFixed(3), g.toFixed(1)]);
  accS += (a - accS) * 0.3; // 約 15 ms 的平滑，去掉單點雜訊
  if (legCap) legCap.push([now, accS, g]);
  pushBuf.push([now, a]);
  while (pushBuf.length && now - pushBuf[0][0] > 400) pushBuf.shift();
  if (!ffStart && accS < CFG.freefallG) {
    ffStart = now;
    push = 0; for (const [, x] of pushBuf) if (x > 1) push += (x - 1) * 0.005; // 約 200 筆/秒
    lastPush = push; ffMin = accS; ffGyro = 0; ffN = 0;
  }
  else if (ffStart && accS > CFG.jumpExitG) { lastFF = now - ffStart; ffStart = 0; }
  if (ffStart) {
    ffMin = Math.min(ffMin, accS); ffGyro += g; ffN++;
    const dur = now - ffStart, still = ffGyro / ffN < CFG.jumpGyroMax;
    const fast = ffMin < CFG.deepG && dur > CFG.deepMs && push >= CFG.pushFast; // 掉得深：很快就能確定是跳
    const slow = dur > CFG.freefallMs && push >= CFG.pushMin;                   // 掉得淺：等久一點再確定
    if (still && (fast || slow) && now - lastJump > CFG.jumpGap) { input.wantJump = true; lastJump = now; }
  }
  if (a > 1.5 && now - lastStep > 250) { lastStep = now; if (state === 'play') stats.steps++; }
  grav.lerp(new THREE.Vector3(ax, ay, az), 0.05);
  if (!standSet && now - legStart > 1500) { stand.copy(grav).normalize(); standSet = true; }
  if (standSet) input.thigh = THREE.MathUtils.radToDeg(grav.clone().normalize().angleTo(stand));
  input.run = clamp((gyroEma - CFG.runGyroMin) / (CFG.runGyroMax - CFG.runGyroMin), 0, 1);
}

// 由 server.py 提供時，把健身環原始值存回電腦（與測量工具同一個檔）
const SYNC = location.protocol.startsWith('http');
function post(path, data) { return fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }); }
setInterval(() => {
  if (!SYNC) return;
  if (ringLog.length) { const b = ringLog; ringLog = []; post('/log', b).catch(() => {}); }
  if (legLog.length) { const b = legLog; legLog = []; post('/imu', b).catch(() => {}); }
}, 1000);

// 腿部校正：站 3 秒 → 原地跑 6 秒 → 原地跳 3 下。
// 找一個加速度門檻，讓「跳」的失重時間明顯比「跑」長，取兩者中間當判斷標準；跑步強度也依你的步伐重設
function lowSpans(samples, thrG) {
  const out = []; let st = null;
  for (const [t, a] of samples) {
    if (st === null && a < thrG) st = t;
    else if (st !== null && a > CFG.jumpExitG) { out.push(t - st); st = null; }
  }
  return out;
}
function legStep(msg, ms, guide) {
  setGuide(guide);
  return new Promise(resolve => {
    let left = Math.ceil(ms / 1000);
    setSt(['stLegCal'], `${msg}（${left}）`);
    const iv = setInterval(() => { left--; if (left > 0) setSt(['stLegCal'], `${msg}（${left}）`); }, 1000);
    legCap = [];
    setTimeout(() => { clearInterval(iv); const c = legCap; legCap = null; resolve(c); }, ms);
  });
}
async function calibrateLeg() {
  if (!input.legOK) { setSt(['stLegCal'], '請先連線腿部手把', 'err'); return; }
  $('btnLegCal').disabled = true;
  try {
    audio();
    const stand = await legStep('站直不動', 3000, 'stand');
    const run = await legStep('跟著小人原地跑', 6000, 'run');
    await legStep('休息一下', 2000, 'stand');
    const jump = await legStep('跟著小人，嗶一聲跳一下', 7000, 'jump');
    setGuide(null);
    let best = null;
    for (const G of [0.5, 0.55, 0.6, 0.65, 0.7]) {
      // 跑步取第 2 長的（容許一次偶發的長騰空），跳取最明顯的 3 下中最短的
      const r = lowSpans(run, G).sort((x, y) => y - x), j = lowSpans(jump, G).sort((x, y) => y - x).slice(0, 3);
      if (j.length < 3) continue;
      const runMax = r.length > 1 ? r[1] : (r[0] || 0), jumpMin = Math.min(...j);
      if (!best || jumpMin - runMax > best.margin) best = { G, runMax, jumpMin, margin: jumpMin - runMax };
    }
    console.log('腿部校正', best);
    // 每次騰空的最低加速度、平均角速度：跑和跳各取代表值，取中間當快路徑門檻
    const flights = smp => { const out = []; let f = null;
      for (const [t, a, g] of smp) {
        if (!f && a < 0.6) f = { t, min: a, gs: 0, n: 0 };
        if (f) { f.min = Math.min(f.min, a); f.gs += g; f.n++; if (a > CFG.jumpExitG) { if (t - f.t > 40) out.push({ min: f.min, gm: f.gs / f.n }); f = null; } }
      } return out; };
    const jf = flights(jump).sort((x, y) => x.min - y.min).slice(0, 3), rf = flights(run);
    if (jf.length >= 3) {
      const jMin = Math.max(...jf.map(f => f.min)), rMin = rf.length ? Math.min(...rf.map(f => f.min)) : 0.6;
      const jG = Math.max(...jf.map(f => f.gm)), rG = rf.length ? rf.map(f => f.gm).sort((x, y) => x - y)[Math.floor(rf.length / 2)] : 200;
      if (rMin > jMin) CFG.deepG = +clamp((jMin + rMin) / 2, 0.25, 0.5).toFixed(2);
      if (rG > jG) CFG.jumpGyroMax = Math.round(clamp((jG + rG) / 2, 110, 240));
      console.log('快路徑校正', { jMin, rMin, jG, rG, deepG: CFG.deepG, jumpGyroMax: CFG.jumpGyroMax });
    }
    const mean = arr => arr.reduce((s, x) => s + x[2], 0) / Math.max(1, arr.length);
    const standG = mean(stand), runG = mean(run);
    Object.assign(CFG, { runGyroMin: Math.round(standG + (runG - standG) * 0.25), runGyroMax: Math.round(runG * 1.1) });
    if (!best || best.margin < 20) {
      try { localStorage.setItem(LEG_KEY, JSON.stringify({ runGyroMin: CFG.runGyroMin, runGyroMax: CFG.runGyroMax, deepG: CFG.deepG, jumpGyroMax: CFG.jumpGyroMax })); } catch (e) {}
      setSt(['stLegCal'], `跑步已校正；跳躍分不太出來${best ? `（跑 ${best.runMax.toFixed(0)} ms／跳 ${best.jumpMin.toFixed(0)} ms）` : ''}，先用預設值，可以跳高一點再校正一次`, 'err');
      return;
    }
    Object.assign(CFG, { freefallG: best.G }); // 騰空時間交給靈敏度設定
    try { localStorage.setItem(LEG_KEY, JSON.stringify({ freefallG: CFG.freefallG, runGyroMin: CFG.runGyroMin, runGyroMax: CFG.runGyroMax, deepG: CFG.deepG, jumpGyroMax: CFG.jumpGyroMax })); } catch (e) {}
    setSt(['stLegCal'], `● 完成：低於 ${CFG.freefallG} G 算騰空、低於 ${CFG.deepG} G 立刻跳（跑步 ${best.runMax.toFixed(0)}、跳最短 ${best.jumpMin.toFixed(0)} ms）`, 'ok');
  } finally { $('btnLegCal').disabled = false; setGuide(null); }
}
$('btnLegCal').onclick = calibrateLeg;

// 跳躍靈敏度：越高越快反應，但跑步時偶爾會誤跳（跳躍沒有懲罰，所以偏敏感比較好玩）
// 依實測：騰空 70 ms 就判定時延遲最短，但跑步約 1/3 的步伐會誤判；110 ms 誤判約 1/16
const SENS = {
  low: { name: '低', ms: 110, push: 0.15 },
  mid: { name: '中', ms: 90, push: 0.12 },
  high: { name: '高', ms: 70, push: 0.08 },
};
const SENS_KEY = 'ringgame_sens_v1';
let sensKey = 'mid';
try { sensKey = localStorage.getItem(SENS_KEY) || 'mid'; } catch (e) {}
function applySens(k) {
  if (!SENS[k]) k = 'mid';
  sensKey = k;
  CFG.freefallMs = SENS[k].ms; CFG.pushMin = SENS[k].push;
  $('selSens').value = k;
  try { localStorage.setItem(SENS_KEY, k); } catch (e) {}
}
$('selSens').onchange = e => applySens(e.target.value);
applySens(sensKey);

// 全螢幕：按鈕、開始遊戲時自動進入，遊戲中按 Enter 切換
function toggleFullscreen(on) {
  const isOn = !!document.fullscreenElement;
  if (on === undefined) on = !isOn;
  if (on && !isOn) document.documentElement.requestFullscreen().catch(() => {});
  if (!on && isOn) document.exitFullscreen().catch(() => {});
}
$('btnFull').onclick = () => toggleFullscreen();
addEventListener('fullscreenchange', () => { $('btnFull').textContent = document.fullscreenElement ? '離開全螢幕' : '全螢幕'; });

function setSt(ids, text, cls) { ids.forEach(id => { $(id).textContent = text; $(id).className = 'st ' + (cls || ''); }); }
$('btnRing').onclick = () => {
  setSt(['stRing', 'stRing2'], '連線中…');
  connectRing(onStrain, onRingImu).then(() => { input.ringOK = true; setSt(['stRing', 'stRing2'], '● 已連線', 'ok'); $('btnRing').disabled = true; $('btnCal').disabled = false; })
    .catch(e => { console.error(e); setSt(['stRing', 'stRing2'], e.message, 'err'); });
};
$('btnLeg').onclick = () => {
  setSt(['stLeg', 'stLeg2'], '連線中…');
  connectLeg(onImu).then(() => { input.legOK = true; setSt(['stLeg', 'stLeg2'], '● 已連線（站直別動 2 秒）', 'ok'); $('btnLeg').disabled = true; })
    .catch(e => { console.error(e); setSt(['stLeg', 'stLeg2'], e.message, 'err'); });
};

addEventListener('keydown', e => {
  if (e.repeat) return;
  keys.add(e.code);
  if (e.code === 'Space') { input.wantJump = true; e.preventDefault(); }
  if (e.code === 'KeyE' || e.code === 'KeyF') tryFire();
  if (e.code === 'Enter' && state === 'play') toggleFullscreen();
  if (e.code === 'BracketRight' || e.code === 'BracketLeft') { // 遊戲中用 [ ] 切換跳躍靈敏度
    const order = ['low', 'mid', 'high'];
    const i = clamp(order.indexOf(sensKey) + (e.code === 'BracketRight' ? 1 : -1), 0, 2);
    applySens(order[i]); flashMsg(`跳躍靈敏度：${SENS[sensKey].name}`, 1);
  }
  if (e.code === 'KeyM') { audio(); music.toggleMute(); updateMuteUI(); if (state === 'play') flashMsg(music.muted ? '配樂關閉' : '配樂開啟', 0.8); }
  if (e.code === 'Backquote') $('debug').style.display = $('debug').style.display === 'block' ? 'none' : 'block';
  if (e.code === 'Escape') { if (state === 'play') setState('pause'); else if (state === 'pause') setState('play'); }
});
addEventListener('keyup', e => keys.delete(e.code));
addEventListener('mousedown', e => { if (state === 'play' && e.target.id === 'c') tryFire(); });

// ---------- 音效（WebAudio 合成，不需要音檔） ----------
let actx = null;
let music = null;
function audio() {
  if (!actx) { actx = new (window.AudioContext || window.webkitAudioContext)(); music = createMusic(actx); music.start(); updateMuteUI(); }
  if (actx.state === 'suspended') actx.resume();
  return actx;
}
// 瀏覽器規定要有使用者操作才能出聲：在選單上點任何地方就開始放配樂
addEventListener('pointerdown', () => audio(), { once: true });
function updateMuteUI() { const b = document.getElementById('btnMusic'); if (b) b.textContent = !music || !music.muted ? '配樂 開' : '配樂 關'; }
function tone(type, f0, f1, dur, vol) {
  if (!actx) return;
  const o = actx.createOscillator(), g = actx.createGain(), t = actx.currentTime;
  o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(f1, 1), t + dur);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g).connect(actx.destination); o.start(t); o.stop(t + dur);
}
function noise(dur, vol, freq) {
  if (!actx) return;
  const n = Math.floor(actx.sampleRate * dur), buf = actx.createBuffer(1, n, actx.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
  const s = actx.createBufferSource(), f = actx.createBiquadFilter(), g = actx.createGain();
  s.buffer = buf; f.type = 'lowpass'; f.frequency.value = freq; g.gain.value = vol;
  s.connect(f).connect(g).connect(actx.destination); s.start();
}
const sfx = {
  shoot: p => { tone('triangle', 220 + p * 260, 90, 0.25, 0.25); noise(0.12, 0.15, 3000); },
  hit: () => noise(0.18, 0.35, 900),
  kill: () => { tone('sawtooth', 140, 50, 0.4, 0.12); noise(0.3, 0.25, 600); },
  hurt: () => { tone('square', 120, 60, 0.3, 0.2); noise(0.25, 0.4, 400); },
  jump: () => tone('sine', 300, 600, 0.15, 0.12),
  groan: v => tone('sawtooth', rand(70, 95), rand(50, 60), 0.9, 0.05 * v),
  boom: () => { noise(0.6, 0.5, 300); tone('sine', 90, 30, 0.5, 0.3); },
};

// ---------- 場景 ----------
const canvas = $('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.35;
const scene = new THREE.Scene();
const FOG = 0x5a3624;
scene.background = new THREE.Color(FOG);
scene.fog = new THREE.Fog(FOG, 22, 125);
const camera = new THREE.PerspectiveCamera(62, 1, 0.1, 900);
const CAM = new THREE.Vector3(1.7, 3.3, 5.6); // 相對主角：鏡頭在右後方越肩看，避免主角擋住正前方
let LANE = 3.2; // 左右可移動範圍，依區域改變
camera.position.copy(CAM);
function resize() { renderer.setSize(innerWidth, innerHeight, false); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); }
addEventListener('resize', resize); resize();

// 天空：黃昏漸層＋昏黃太陽
const sky = new THREE.Mesh(new THREE.SphereGeometry(500, 32, 16), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false,
  uniforms: { top: { value: new THREE.Color(0x15131a) }, mid: { value: new THREE.Color(0x5a3624) }, bot: { value: new THREE.Color(0xc4682c) } },
  vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: 'uniform vec3 top; uniform vec3 mid; uniform vec3 bot; varying vec3 vP; void main(){ float h = vP.y; vec3 c = mix(bot, mid, smoothstep(-0.02, 0.10, h)); c = mix(c, top, smoothstep(0.10, 0.55, h)); gl_FragColor = vec4(c, 1.0); }',
}));
scene.add(sky);
const sun = new THREE.Mesh(new THREE.CircleGeometry(22, 32), new THREE.MeshBasicMaterial({ color: 0xffb36b, fog: false, transparent: true, opacity: 0.8 }));
sun.position.set(60, 28, -440); sun.lookAt(0, 3, 0); scene.add(sun);

const hemi = new THREE.HemisphereLight(0xffc49a, 0x3a2a1e, 1.8);
scene.add(hemi);
const sunLight = new THREE.DirectionalLight(0xffa56a, 3.0);
sunLight.position.set(25, 30, -70);
sunLight.target.position.set(0, 0, -15);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(2048, 2048);
Object.assign(sunLight.shadow.camera, { left: -30, right: 30, top: 30, bottom: -30, near: 10, far: 160 });
scene.add(sunLight, sunLight.target);

// ---------- 材質與貼圖 ----------
function canvasTex(w, h, draw, rx = 1, ry = 1) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rx, ry);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}
function speckle(g, w, h, n, colors) { for (let i = 0; i < n; i++) { g.fillStyle = colors[i % colors.length]; g.fillRect(Math.random() * w, Math.random() * h, rand(1, 3), rand(1, 3)); } }
function crack(g, x, y, len, w) {
  g.strokeStyle = 'rgba(10,8,6,.8)'; g.lineWidth = w; g.beginPath(); g.moveTo(x, y);
  for (let i = 0; i < 8; i++) { x += rand(-len, len) / 4; y += rand(0, len) / 3; g.lineTo(x, y); }
  g.stroke();
}
const ROAD_LEN = 420, ROAD_TILE = 12;
const roadTex = canvasTex(256, 256, (g, w, h) => {
  g.fillStyle = '#2d2925'; g.fillRect(0, 0, w, h);
  speckle(g, w, h, 4000, ['#3a3530', '#24201d', '#403a33']);
  g.fillStyle = 'rgba(200,160,60,.45)'; g.fillRect(124, 10, 8, 90); g.fillRect(124, 150, 8, 70);
  g.fillStyle = 'rgba(220,210,190,.25)'; g.fillRect(8, 0, 5, h); g.fillRect(w - 13, 0, 5, h);
  for (let i = 0; i < 5; i++) crack(g, rand(20, 230), rand(0, 200), 60, rand(1, 2.5));
  g.fillStyle = 'rgba(60,20,10,.35)'; g.beginPath(); g.ellipse(rand(40, 200), rand(40, 200), 22, 12, 0.4, 0, 7); g.fill();
}, 1, ROAD_LEN / ROAD_TILE);
const dirtTex = canvasTex(256, 256, (g, w, h) => {
  g.fillStyle = '#4a3a2c'; g.fillRect(0, 0, w, h);
  speckle(g, w, h, 6000, ['#57442f', '#3b2e22', '#625038', '#2f251c']);
}, 20, 40);
function windowTex(lit) {
  return canvasTex(128, 256, (g, w, h) => {
    g.fillStyle = '#3b332d'; g.fillRect(0, 0, w, h);
    speckle(g, w, h, 1500, ['#453c34', '#2c2622']);
    for (let r = 0; r < 12; r++) for (let c = 0; c < 4; c++) {
      const roll = Math.random();
      g.fillStyle = roll < lit ? `rgba(255,${150 + Math.random() * 60 | 0},70,.9)` : roll < 0.35 ? '#0b0907' : '#1c1814';
      g.fillRect(10 + c * 30, 8 + r * 20, 18, 12);
    }
    const grd = g.createLinearGradient(0, 0, 0, h); grd.addColorStop(0, 'rgba(0,0,0,0)'); grd.addColorStop(1, 'rgba(20,10,5,.6)');
    g.fillStyle = grd; g.fillRect(0, 0, w, h);
  });
}
const M = {
  road: new THREE.MeshStandardMaterial({ map: roadTex, roughness: 0.95 }),
  dirt: new THREE.MeshStandardMaterial({ map: dirtTex, roughness: 1 }),
  buildings: [0, 0.02, 0.05].map(l => { const t = windowTex(l); return new THREE.MeshStandardMaterial({ map: t, emissiveMap: t, emissive: l ? 0x553311 : 0x000000, roughness: 0.9, flatShading: true }); }),
  concrete: new THREE.MeshStandardMaterial({ color: 0x6e665c, roughness: 1, flatShading: true }),
  rubble: new THREE.MeshStandardMaterial({ color: 0x5a5046, roughness: 1, flatShading: true }),
  rust: [0x7a3b1e, 0x5b4a3a, 0x3d4a52, 0x6b5a2a].map(c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.8, metalness: 0.3, flatShading: true })),
  glass: new THREE.MeshStandardMaterial({ color: 0x1a1e22, roughness: 0.3, metalness: 0.6 }),
  metal: new THREE.MeshStandardMaterial({ color: 0x3a3632, roughness: 0.6, metalness: 0.7 }),
  stripe: new THREE.MeshStandardMaterial({ map: canvasTex(128, 32, (g) => { for (let i = 0; i < 8; i++) { g.fillStyle = i % 2 ? '#d8b23a' : '#222'; g.beginPath(); g.moveTo(i * 20, 0); g.lineTo(i * 20 + 20, 0); g.lineTo(i * 20, 32); g.lineTo(i * 20 - 20, 32); g.fill(); } }), roughness: 0.8 }),
  // 主角
  jacket: new THREE.MeshStandardMaterial({ color: 0x4b5320, roughness: 0.9, flatShading: true }),
  pants: new THREE.MeshStandardMaterial({ color: 0x2e2a26, roughness: 0.9, flatShading: true }),
  skin: new THREE.MeshStandardMaterial({ color: 0xc68a5e, roughness: 0.8, flatShading: true }),
  scarf: new THREE.MeshStandardMaterial({ color: 0x7a1f1f, roughness: 0.9, flatShading: true }),
  pack: new THREE.MeshStandardMaterial({ color: 0x5b4632, roughness: 0.9, flatShading: true }),
  wood: new THREE.MeshStandardMaterial({ color: 0x6b4426, roughness: 0.7 }),
  // 殭屍
  zskin: [0x7d9a6a, 0x8a9a74, 0x6f8a62].map(c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.9, flatShading: true })),
  zshirt: [0x5b5a4a, 0x3f4a3a, 0x6b4f3a, 0x4a4250, 0x6a6a68].map(c => new THREE.MeshStandardMaterial({ color: c, roughness: 1, flatShading: true })),
  zpants: new THREE.MeshStandardMaterial({ color: 0x2f3440, roughness: 1, flatShading: true }),
  eye: new THREE.MeshBasicMaterial({ color: 0xff3020 }),
  blood: new THREE.MeshBasicMaterial({ color: 0x4a6a1a }),
  spark: new THREE.MeshBasicMaterial({ color: 0xffa040 }),
  target: new THREE.MeshBasicMaterial({ color: 0xff4030, transparent: true, opacity: 0.85, side: THREE.DoubleSide }),
};
const BOX = new THREE.BoxGeometry(1, 1, 1);
function box(w, h, d, mat, x = 0, y = 0, z = 0, shadow = true) {
  const m = new THREE.Mesh(BOX, mat); m.scale.set(w, h, d); m.position.set(x, y, z);
  m.castShadow = shadow; m.receiveShadow = true; return m;
}

// ---------- 外部模型（KayKit，CC0，放在 models/）：載不到或網址加 ?boxes 就退回方塊造型 ----------
const ASSET = {};
const CITY = ['building_A', 'building_B', 'building_C', 'building_D', 'building_E', 'building_F', 'building_G', 'building_H',
  'car_sedan', 'car_hatchback', 'car_stationwagon', 'car_taxi', 'car_police', 'streetlight', 'dumpster', 'firehydrant', 'trash_A', 'trash_B', 'box_A', 'box_B'];
const CHARS = ['Rogue_Hooded', 'Skeleton_Minion', 'Skeleton_Warrior', 'Skeleton_Rogue'];
// 原本的貼圖很鮮豔，乘上偏暗的土色變成末日感
const TINT = { building: 0x8a7464, car: 0x8c6a58, other: 0x9a8a7a };
async function loadAssets() {
  const loader = new GLTFLoader();
  const [city, chars] = await Promise.all([
    Promise.all(CITY.map(n => loader.loadAsync(`models/city/${n}.gltf`))),
    Promise.all(CHARS.map(n => loader.loadAsync(`models/chars/${n}.glb`))),
  ]);
  CITY.forEach((n, i) => {
    const s = city[i].scene, tint = new THREE.Color(TINT[n.split('_')[0]] || TINT.other);
    s.traverse(o => { if (o.isMesh) { o.material = o.material.clone(); o.material.color.multiply(tint); o.castShadow = o.receiveShadow = true; } });
    ASSET[n] = s;
  });
  CHARS.forEach((n, i) => {
    const s = chars[i].scene;
    ASSET[n] = { scene: s, clips: chars[i].animations, h: new THREE.Box3().setFromObject(s).getSize(new THREE.Vector3()).y };
  });
}
let useModels = !location.search.includes('boxes');
if (useModels) try { await loadAssets(); } catch (e) { console.warn('模型載入失敗，改用方塊造型', e); useModels = false; }
function prop(name, s) { const o = ASSET[name].clone(); o.scale.setScalar(s); return o; }
const pick = a => a[Math.random() * a.length | 0];
// 有骨架的角色：複製一份並縮放到指定身高，附上自己的動畫播放器
function charModel(name, height) {
  const a = ASSET[name], o = SkeletonUtils.clone(a.scene);
  o.traverse(m => { if (m.isMesh) { m.castShadow = true; m.frustumCulled = false; } });
  o.scale.setScalar(height / a.h);
  o.rotation.y = Math.PI; // 模型面向 +z，遊戲裡角色的正面是 -z
  const mixer = new THREE.AnimationMixer(o);
  const act = n => mixer.clipAction(a.clips.find(c => c.name === n) || a.clips[0]);
  return { o, mixer, act };
}

// ---------- 地面與街景（物件往 +z 移動，超過鏡頭就搬回最遠處） ----------
const road = new THREE.Mesh(new THREE.PlaneGeometry(10, ROAD_LEN), M.road);
road.rotation.x = -Math.PI / 2; road.position.z = -ROAD_LEN / 2 + 30; road.receiveShadow = true; scene.add(road);
const dirt = new THREE.Mesh(new THREE.PlaneGeometry(240, ROAD_LEN), M.dirt);
dirt.rotation.x = -Math.PI / 2; dirt.position.set(0, -0.02, -ROAD_LEN / 2 + 30); dirt.receiveShadow = true; scene.add(dirt);

// ---------- 區域：大街／小巷／地鐵站，各自一組會循環的街景 ----------
const LOOP = 400, FAR = 30 - LOOP;
const ZONES = {};
let buildZone = null;
function newZone(key, name) { const z = { key, name, group: new THREE.Group(), items: [] }; ZONES[key] = z; scene.add(z.group); buildZone = z; return z; }
function addScenery(obj) { buildZone.group.add(obj); buildZone.items.push(obj); return obj; }
newZone('street', '大街');
buildZone.group.add(dirt);
function makeBuilding(side, z) {
  const g = new THREE.Group();
  if (useModels) {
    const s = rand(4.2, 5.6), b = prop(pick(CITY.slice(0, 8)), s), w = 2 * s;
    b.scale.y *= rand(1.1, 2.2);
    b.rotation.y = -side * Math.PI / 2; // 正面朝馬路
    g.add(b);
    for (let i = 0; i < 3; i++) { const r = new THREE.Mesh(new THREE.IcosahedronGeometry(rand(0.4, 1.2), 0), M.rubble); r.position.set(-side * (w / 2 + rand(0, 2)), 0.3, rand(-w / 2, w / 2)); r.castShadow = true; g.add(r); }
    g.rotation.z = Math.random() < 0.2 ? rand(-0.05, 0.05) : 0;
    g.position.set(side * (9 + w / 2 + rand(0, 4)), 0, z);
    return addScenery(g);
  }
  const w = rand(6, 12), d = rand(6, 12), h = rand(5, 26);
  const mat = M.buildings[Math.random() * 3 | 0];
  g.add(box(w, h, d, mat, 0, h / 2, 0));
  if (Math.random() < 0.6) { // 倒塌的頂部
    const bw = w * rand(0.4, 0.8), bh = rand(1, 4);
    const top = box(bw, bh, d * rand(0.5, 0.9), mat, rand(-1, 1), h + bh / 2 - 0.5, 0);
    top.rotation.z = rand(-0.4, 0.4); g.add(top);
  }
  for (let i = 0; i < 3; i++) { const r = new THREE.Mesh(new THREE.IcosahedronGeometry(rand(0.4, 1.2), 0), M.rubble); r.position.set(rand(-w / 2, w / 2), 0.3, d / 2 + rand(0, 2)); r.castShadow = true; g.add(r); }
  g.rotation.z = Math.random() < 0.2 ? rand(-0.06, 0.06) : 0;
  g.position.set(side * (9 + w / 2 + rand(0, 6)), 0, z);
  return addScenery(g);
}
function makeCar(x, z) {
  const g = new THREE.Group(), mat = M.rust[Math.random() * 4 | 0];
  if (useModels) g.add(prop(pick(CITY.slice(8, 13)), 4.5));
  else g.add(box(1.9, 0.8, 4.2, mat, 0, 0.65, 0), box(1.7, 0.6, 2.2, M.glass, 0, 1.35, -0.2));
  if (!useModels) for (const [wx, wz] of [[-0.9, 1.3], [0.9, 1.3], [-0.9, -1.3], [0.9, -1.3]]) {
    const wh = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 0.25, 10), M.metal);
    wh.rotation.z = Math.PI / 2; wh.position.set(wx, 0.3, wz); g.add(wh);
  }
  g.rotation.y = rand(-0.6, 0.6); g.rotation.z = Math.random() < 0.3 ? rand(-0.25, 0.25) : 0;
  g.position.set(x, 0, z);
  return addScenery(g);
}
function makeLamp(side, z) {
  const g = new THREE.Group();
  if (useModels) { const l = prop('streetlight', 6.5); l.rotation.y = side > 0 ? 0 : Math.PI; g.add(l); }
  else g.add(box(0.18, 6, 0.18, M.metal, 0, 3, 0), box(1.6, 0.12, 0.12, M.metal, -side * 0.7, 6, 0));
  g.rotation.z = side * rand(0, 0.35);
  g.position.set(side * 7, 0, z);
  return addScenery(g);
}
for (let z = 20; z > FAR; z -= 13) { makeBuilding(-1, z + rand(-3, 3)); makeBuilding(1, z + rand(-3, 3)); }
for (let z = 0; z > FAR; z -= rand(25, 45)) makeCar((Math.random() < 0.5 ? -1 : 1) * rand(6.5, 9), z);
for (let z = 10; z > FAR; z -= 36) { makeLamp(-1, z); makeLamp(1, z - 18); }
if (useModels) for (let z = 15; z > FAR; z -= rand(6, 12)) { // 人行道上的垃圾箱、消防栓、紙箱、垃圾
  const side = Math.random() < 0.5 ? -1 : 1, name = pick(['dumpster', 'firehydrant', 'trash_A', 'trash_B', 'box_A', 'box_B', 'trash_A']);
  const o = prop(name, name === 'dumpster' ? 4 : 4.5);
  o.rotation.y = rand(0, 6.3); o.position.set(side * rand(5.8, 8), 0, z);
  addScenery(o);
}

// 小巷：路窄，兩邊磚牆緊貼，有逃生梯、垃圾箱、晾衣繩
newZone('alley', '小巷');
const brickTex = canvasTex(128, 128, (g, w, h) => {
  g.fillStyle = '#2e221c'; g.fillRect(0, 0, w, h);
  for (let r = 0; r < 16; r++) for (let c = -1; c < 6; c++) {
    const v = 60 + Math.random() * 40 | 0;
    g.fillStyle = `rgb(${v + 45},${v * 0.55 | 0},${v * 0.4 | 0})`;
    g.fillRect(c * 26 + (r % 2 ? 13 : 0) + 1, r * 8 + 1, 24, 6);
  }
  speckle(g, w, h, 800, ['rgba(0,0,0,.35)', 'rgba(90,80,70,.3)']);
}, 2, 3);
const brickMat = new THREE.MeshStandardMaterial({ map: brickTex, color: 0x8a7468, roughness: 1 });
const dumpMat = new THREE.MeshStandardMaterial({ color: 0x2f4a32, roughness: 0.8, metalness: 0.3, flatShading: true });
const clothMats = [0x8a2b2b, 0x2b4a8a, 0xb8a888, 0x4a6a3a].map(c => new THREE.MeshStandardMaterial({ color: c, roughness: 1, side: THREE.DoubleSide }));
for (let z = 20; z > FAR; z -= 7) for (const side of [-1, 1]) {
  const w = rand(3, 6), h = rand(7, 15), g = new THREE.Group();
  g.add(box(w, h, 7.05, brickMat, 0, h / 2, 0));
  if (Math.random() < 0.5) for (let y = 3.5; y < h - 1; y += 3) g.add(box(0.9, 0.08, 2.4, M.metal, -side * (w / 2 + 0.45), y, rand(-2, 2)));
  if (Math.random() < 0.3) {
    if (useModels) { const d = prop('dumpster', 3.6); d.rotation.y = Math.PI / 2; d.position.set(-side * (w / 2 + 0.6), 0, rand(-2, 2)); g.add(d); }
    else g.add(box(0.8, 1.1, 1.8, dumpMat, -side * (w / 2 + 0.4), 0.55, rand(-2, 2)));
  }
  if (useModels && Math.random() < 0.4) { const t = prop(pick(['trash_A', 'trash_B', 'box_A']), 4.5); t.position.set(-side * (w / 2 + rand(0.2, 0.8)), 0, rand(-3, 3)); g.add(t); }
  g.position.set(side * (2.6 + w / 2), 0, z);
  addScenery(g);
}
for (let z = 5; z > FAR; z -= rand(15, 25)) {
  const g = new THREE.Group(), y = rand(4.5, 6.5);
  g.add(box(5.4, 0.02, 0.02, M.metal, 0, y, 0, false));
  for (let i = 0; i < 4; i++) g.add(box(rand(0.4, 0.7), rand(0.5, 0.9), 0.02, clothMats[Math.random() * 4 | 0], rand(-2.2, 2.2), y - 0.4, 0, false));
  g.position.z = z; addScenery(g);
}

// 地鐵站：磁磚牆、柱子、會閃爍的燈；很暗，靠主角的頭燈照路
newZone('subway', '地鐵站');
const tileTex = canvasTex(128, 128, (g, w, h) => {
  g.fillStyle = '#6f786c'; g.fillRect(0, 0, w, h);
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) { const v = 140 + Math.random() * 30 | 0; g.fillStyle = `rgb(${v},${v + 8},${v - 6})`; g.fillRect(c * 16 + 1, r * 16 + 1, 14, 14); }
  g.fillStyle = 'rgba(40,28,18,.4)'; for (let i = 0; i < 6; i++) g.fillRect(rand(0, w), rand(h * 0.4, h), rand(10, 40), rand(20, 70));
}, 3, 2);
const floorTex = canvasTex(128, 128, (g, w, h) => {
  g.fillStyle = '#2c2a27'; g.fillRect(0, 0, w, h);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) { const v = 50 + Math.random() * 20 | 0; g.fillStyle = `rgb(${v},${v - 2},${v - 5})`; g.fillRect(c * 32 + 1, r * 32 + 1, 30, 30); }
  speckle(g, w, h, 600, ['#1a1a1a', '#4a4a4a']);
}, 2, ROAD_LEN / 4);
const tileMat = new THREE.MeshStandardMaterial({ map: tileTex, color: 0x7a7a70, roughness: 0.6 });
const subFloor = new THREE.Mesh(new THREE.PlaneGeometry(9, ROAD_LEN), new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.7 }));
subFloor.rotation.x = -Math.PI / 2; subFloor.position.set(0, 0.01, -ROAD_LEN / 2 + 30); subFloor.receiveShadow = true; buildZone.group.add(subFloor);
const subCeil = new THREE.Mesh(new THREE.PlaneGeometry(9, ROAD_LEN), new THREE.MeshStandardMaterial({ color: 0x18181a, roughness: 1 }));
subCeil.rotation.x = Math.PI / 2; subCeil.position.set(0, 4.6, -ROAD_LEN / 2 + 30); buildZone.group.add(subCeil);
const lampMats = [];
for (let z = 20; z > FAR; z -= 10) {
  const g = new THREE.Group();
  g.add(box(0.4, 4.6, 10.05, tileMat, -4.3, 2.3, 0), box(0.4, 4.6, 10.05, tileMat, 4.3, 2.3, 0));
  g.add(box(0.5, 4.6, 0.5, M.concrete, -2.9, 2.3, 0), box(0.5, 4.6, 0.5, M.concrete, 2.9, 2.3, 0));
  const lm = new THREE.MeshBasicMaterial({ color: 0xdfe8d0 }); lampMats.push(lm);
  g.add(box(0.25, 0.06, 2.4, lm, 0, 4.55, -3, false));
  if (Math.random() < 0.3) g.add(box(0.5, 0.45, 2, M.metal, -3.7, 0.25, rand(-3, 3)));
  g.position.z = z; addScenery(g);
}

// 各區域的難度：殭屍密度、路障間隔（秒）、殭屍出現的距離、路障寬度
const ZP = {
  street: { zRate: 1, bar: [9, 15], spawnZ: -95, barW: 9.6 },
  alley: { zRate: 0.35, bar: [3, 5], spawnZ: -95, barW: 5.2 },
  subway: { zRate: 0.8, bar: [10, 16], spawnZ: -32, barW: 8.2 },
};

// 路口：中間一道分隔牆，左右各一塊路牌
function signTex(t) {
  return canvasTex(256, 96, (g, w, h) => {
    g.fillStyle = '#1f4a2c'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#e8e8e8'; g.lineWidth = 6; g.strokeRect(6, 6, w - 12, h - 12);
    g.fillStyle = '#fff'; g.font = 'bold 46px "Microsoft JhengHei", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(t, w / 2, h / 2 + 2);
  });
}
function makeJunction(z, left, right) {
  const g = new THREE.Group();
  g.add(box(1.0, 5, 3, M.concrete, 0, 2.5, 0));
  for (const [x, text] of [[-1.5, '← ' + ZONES[left].name], [1.5, ZONES[right].name + ' →']]) {
    const s = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 0.9), new THREE.MeshBasicMaterial({ map: signTex(text) }));
    s.position.set(x, 3.6, 1.6); g.add(s);
    g.add(box(0.08, 3.2, 0.08, M.metal, x, 1.6, 1.55));
  }
  g.position.z = z;
  g.userData = { left, right, done: false, warned: false };
  scene.add(g);
  return g;
}

// 飄落的灰燼
const ASH = 700, ashGeo = new THREE.BufferGeometry(), ashPos = new Float32Array(ASH * 3);
for (let i = 0; i < ASH; i++) { ashPos[i * 3] = rand(-30, 30); ashPos[i * 3 + 1] = rand(0, 20); ashPos[i * 3 + 2] = rand(-80, 10); }
ashGeo.setAttribute('position', new THREE.BufferAttribute(ashPos, 3));
const ash = new THREE.Points(ashGeo, new THREE.PointsMaterial({ color: 0xbfae9c, size: 0.09, transparent: true, opacity: 0.7 }));
scene.add(ash);

// ---------- 主角 ----------
const player = new THREE.Group(); scene.add(player);
const P = {};
function limb(w, h, d, mat, x, y) { const pivot = new THREE.Group(); pivot.position.set(x, y, 0); pivot.add(box(w, h, d, mat, 0, -h / 2, 0)); return pivot; }
P.legL = limb(0.24, 0.95, 0.28, M.pants, -0.16, 1.0); P.legR = limb(0.24, 0.95, 0.28, M.pants, 0.16, 1.0);
P.body = new THREE.Group(); P.body.position.y = 1.0;
P.body.add(box(0.62, 0.78, 0.36, M.jacket, 0, 0.42, 0));
P.body.add(box(0.5, 0.6, 0.25, M.pack, 0, 0.5, 0.3));
P.body.add(box(0.4, 0.14, 0.4, M.scarf, 0, 0.86, 0));
P.head = box(0.36, 0.38, 0.36, M.skin, 0, 1.1, 0); P.body.add(P.head);
P.body.add(box(0.4, 0.12, 0.42, M.pants, 0, 1.3, 0)); // 帽子
P.armL = limb(0.18, 0.7, 0.18, M.jacket, -0.38, 0.75); P.armL.rotation.x = 1.45; P.armL.rotation.z = -0.15; P.body.add(P.armL);
P.armR = limb(0.18, 0.7, 0.18, M.jacket, 0.38, 0.75); P.armR.rotation.x = 1.35; P.armR.rotation.z = 0.35; P.body.add(P.armR);
// 環弓：長得像健身環，立在左手前方；弦跨上下兩端，蓄力時弦往後拉、環被撐開，壓下時環被擠扁
const RING_R = 0.55;
P.bow = new THREE.Group(); P.bow.position.set(-0.55, 0.85, -0.5); P.bow.rotation.y = -0.6; P.bow.scale.setScalar(1.15); P.body.add(P.bow); // 轉一點角度，讓越肩鏡頭看得到環面
P.ringFlex = new THREE.Group(); P.bow.add(P.ringFlex);
const ringMat = new THREE.MeshStandardMaterial({ color: 0xc9c6c0, roughness: 0.5, metalness: 0.1 });
const gripMat = new THREE.MeshStandardMaterial({ color: 0x232325, roughness: 0.9 });
const jcMat = new THREE.MeshStandardMaterial({ color: 0xe8202a, roughness: 0.4, emissive: 0x400000 });
// 環身做成扁平的環帶（像真的健身環），外圈淺灰、內側一圈深灰
function bandGeo(r0, r1, depth) {
  const sh = new THREE.Shape(); sh.absarc(0, 0, r1, 0, Math.PI * 2, false);
  const hole = new THREE.Path(); hole.absarc(0, 0, r0, 0, Math.PI * 2, true); sh.holes.push(hole);
  const g = new THREE.ExtrudeGeometry(sh, { depth, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.012, bevelSegments: 2, curveSegments: 48 });
  g.translate(0, 0, -depth / 2); g.rotateY(Math.PI / 2); return g;
}
const ringMesh = new THREE.Mesh(bandGeo(RING_R - 0.035, RING_R + 0.03, 0.1), ringMat); P.ringFlex.add(ringMesh);
const ringInner = new THREE.Mesh(bandGeo(RING_R - 0.05, RING_R - 0.03, 0.06), gripMat); P.ringFlex.add(ringInner);
const padMat = new THREE.MeshStandardMaterial({ map: canvasTex(64, 64, g => { g.fillStyle = '#202024'; g.fillRect(0, 0, 64, 64); g.fillStyle = '#34343a'; for (let i = 0; i < 64; i += 8) g.fillRect(0, i, 64, 3); }), roughness: 0.95 });
for (const z of [-RING_R, RING_R]) { // 前後兩個軟握把：圓角泡棉墊＋固定環
  const grip = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.2, 4, 12), padMat);
  grip.position.z = z; P.ringFlex.add(grip);
  for (const y of [-0.13, 0.13]) { const c = new THREE.Mesh(new THREE.CylinderGeometry(0.092, 0.092, 0.025, 14), ringMat); c.position.set(0, y, z); P.ringFlex.add(c); }
}
{ // 頂端插著的紅色 Joy-Con：底座、搖桿、按鈕
  const jc = new THREE.Group(); jc.position.y = RING_R + 0.06; P.ringFlex.add(jc);
  jc.add(box(0.11, 0.05, 0.16, gripMat, 0, -0.025, 0)); // 卡槽
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.035, 0.2, 4, 10), jcMat); body.rotation.x = Math.PI / 2; body.scale.x = 1.4; body.position.y = 0.03; jc.add(body);
  const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.022, 0.03, 10), gripMat); stick.position.set(0, 0.075, -0.05); jc.add(stick);
  for (const [dx, dz] of [[0, 0.03], [0, 0.07], [-0.02, 0.05], [0.02, 0.05]]) { const b = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.012, 8), gripMat); b.position.set(dx, 0.07, dz); jc.add(b); }
  P.jcLed = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.006, 0.05), new THREE.MeshBasicMaterial({ color: 0x40ff80 })); P.jcLed.position.set(0.05, 0.035, 0.0); jc.add(P.jcLed);
}
const stringGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, RING_R, 0), new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, -RING_R, 0)]);
// 弦：兩段細圓柱（比 Line 粗、看得清楚），蓄力越滿越亮
const stringMat = new THREE.MeshBasicMaterial({ color: 0xe8dcc0 });
P.strings = [0, 1].map(() => { const m = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 1, 5), stringMat); P.bow.add(m); return m; });
const _sa = new THREE.Vector3(), _sb = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
function updateString(draw) {
  const sp = stringGeo.attributes.position;
  for (let i = 0; i < 2; i++) {
    _sa.fromBufferAttribute(sp, i); _sb.fromBufferAttribute(sp, i + 1);
    const m = P.strings[i]; m.position.addVectors(_sa, _sb).multiplyScalar(0.5);
    const len = _sa.distanceTo(_sb); m.scale.set(1 + draw * 1.5, len, 1 + draw * 1.5);
    m.quaternion.setFromUnitVectors(_up, _sb.sub(_sa).normalize());
  }
  stringMat.color.setHex(0xe8dcc0).lerp(new THREE.Color(0xffa040), Math.min(1, draw * 1.2));
  P.jcLed.material.color.setHex(draw >= 0.9 ? 0xffb030 : 0x40ff80);
}
const nocked = makeArrowMesh(false); nocked.position.set(0.05, 0, -0.45); nocked.rotation.y = 0.6; P.bow.add(nocked);
player.add(P.legL, P.legR, P.body);
const headLight = new THREE.PointLight(0xffe2b8, 0, 24, 1.2); headLight.position.set(0, 2.3, -1.5); player.add(headLight);
player.traverse(o => { if (o.isMesh) o.castShadow = true; });
// 換成有骨架的模型：下半身跑步／跳，上半身一直維持拉弓的姿勢；方塊身體藏起來，環弓改掛在左手上
let PM = null;
if (useModels) {
  const c = charModel('Rogue_Hooded', 2.25); player.add(c.o);
  P.legL.visible = P.legR.visible = false;
  for (const o of P.body.children) if (o !== P.bow) o.visible = false;
  const UP = /^(chest|upperarm|lowerarm|wrist|hand|elbowIK|head)/;
  const part = (n, up) => {
    const k = ASSET.Rogue_Hooded.clips.find(x => x.name === n).clone();
    k.tracks = k.tracks.filter(t => UP.test(t.name) === up); k.name += up ? '_up' : '_low';
    const a = c.mixer.clipAction(k); a.play(); return a;
  };
  PM = { mixer: c.mixer, run: part('Running_A', false), idle: part('Idle', false), jump: part('Jump_Idle', false), aim: part('2H_Ranged_Aiming', true) };
  PM.mixer.update(0); player.updateMatrixWorld(true);
  c.o.getObjectByName('handslotl').attach(P.bow); // 保持現在的位置，之後跟著左手動
  PM.model = c.o;
}

// ---------- 主角美術：末日拾荒者配色、輪廓光、圍巾、箭袋、背包、肩燈、腳下陰影、跑步揚塵 ----------
// 輪廓光：模型邊緣亮一圈（像背後有夕陽），讓主角在暗街上一眼就看得到；顏色隨區域換
const RIM = { color: { value: new THREE.Color(0xff8a4a) }, power: { value: 3.5 }, strength: { value: 0.55 } };
function addRim(mat) {
  if (mat.userData.rim) return mat;
  mat = mat.clone(); mat.userData.rim = true;
  mat.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, { rimColor: RIM.color, rimPower: RIM.power, rimStrength: RIM.strength });
    sh.fragmentShader = 'uniform vec3 rimColor; uniform float rimPower; uniform float rimStrength;\n' + sh.fragmentShader.replace('#include <emissivemap_fragment>',
      '#include <emissivemap_fragment>\n  float rimF = pow(1.0 - clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0), rimPower);\n  totalEmissiveRadiance += rimColor * rimF * rimStrength;');
  };
  return mat;
}
function rimAll(o) { o.traverse(m => { if (m.isMesh && m.material.isMeshStandardMaterial) m.material = addRim(m.material); }); }

// 把 KayKit 鮮綠斗篷改成髒舊的石板灰藍，皮革改深一點：直接改色票貼圖（每格 128px 的漸層）
function recolorRogue(model) {
  let mat = null; model.traverse(m => { if (m.isMesh && !mat) mat = m.material; });
  const img = mat && mat.map && mat.map.image; if (!img) return;
  const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
  const g = cv.getContext('2d'); g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, cv.width, cv.height), p = d.data, cell = cv.width / 8, rowH = cv.height / 4; // 8×4 格色票
  const hsl = {}, col = new THREE.Color();
  for (let y = 0; y < cv.height; y++) for (let x = 0; x < cv.width; x++) {
    if (y >= rowH * 3) continue; // 最下面一排是特效色，不動
    const i = (y * cv.width + x) * 4;
    col.setRGB(p[i] / 255, p[i + 1] / 255, p[i + 2] / 255).getHSL(hsl);
    const h = hsl.h * 360;
    if (hsl.s > 0.35 && h > 95 && h < 185) { // 綠／青綠 → 冷調石板灰藍（跟暖色街景拉開對比）
      col.setHSL((212 - (1 - hsl.l) * 10) / 360, 0.22, 0.17 + hsl.l * 0.42);
    } else if (h > 10 && h < 40 && hsl.s > 0.3 && hsl.l < 0.62 && x >= cell) { // 皮革（不是第一格的膚色）→ 舊皮革深褐
      col.setHSL(hsl.h, hsl.s * 0.7, hsl.l * 0.78);
    } else continue;
    p[i] = col.r * 255; p[i + 1] = col.g * 255; p[i + 2] = col.b * 255;
  }
  g.putImageData(d, 0, 0);
  const tex = new THREE.CanvasTexture(cv);
  Object.assign(tex, { flipY: mat.map.flipY, colorSpace: mat.map.colorSpace, magFilter: mat.map.magFilter, minFilter: mat.map.minFilter, wrapS: mat.map.wrapS, wrapT: mat.map.wrapT });
  const m2 = mat.clone(); m2.map = tex; m2.roughness = 0.85;
  model.traverse(m => { if (m.isMesh && m.material === mat) m.material = m2; }); // 只換角色本身，手上的環弓不動
}

const HERO = { scarf: [], dust: [], dustT: 0, lastStep: 0 };
// 跟著主角的補光：從鏡頭那側打一點暖光，主角會比背景亮一階
const heroFill = new THREE.PointLight(0xffd2a8, 3.5, 6, 1.6); heroFill.position.set(1.4, 2.4, 2.2); player.add(heroFill);
{
  const leather = new THREE.MeshStandardMaterial({ color: 0x4a3222, roughness: 0.8 });
  const darkLeather = new THREE.MeshStandardMaterial({ color: 0x2e2018, roughness: 0.85 });
  const canvasM = new THREE.MeshStandardMaterial({ color: 0x6b6450, roughness: 1 });
  const strapM = new THREE.MeshStandardMaterial({ color: 0x241a14, roughness: 0.9 });
  const brass = new THREE.MeshStandardMaterial({ color: 0xb08a3e, roughness: 0.35, metalness: 0.8 });
  const scarfM = new THREE.MeshStandardMaterial({ color: 0x9a2a22, roughness: 0.95, side: THREE.DoubleSide });
  const lampGlow = new THREE.MeshBasicMaterial({ color: 0xfff0c0 });
  const fletch = new THREE.MeshStandardMaterial({ color: 0xe8e0d0, roughness: 0.9, side: THREE.DoubleSide });
  const mk = (geo, mat, x, y, z) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; return m; };

  // 掛在胸口骨頭上，跟著上半身動；單位用公尺（抵掉模型的縮放）
  const acc = new THREE.Group();
  let back = 1; // 背後的方向：模型的 -z
  if (PM) {
    recolorRogue(PM.model);
    for (const n of ['Knife_Offhand', '1H_Crossbow', '2H_Crossbow', 'Knife', 'Throwable']) { const o = PM.model.getObjectByName(n); if (o) o.visible = false; }
    const chest = PM.model.getObjectByName('chest');
    chest.add(acc); const ws = chest.getWorldScale(new THREE.Vector3()).x; acc.scale.setScalar(1 / ws);
    back = -1;
  } else { acc.position.y = 0.3; P.body.add(acc); back = 1; }
  HERO.acc = acc; HERO.back = back;
  const B = back * 0.4; // 背面的 z

  // 箭袋：斜背在背上，箭從右肩後面冒出來（越肩鏡頭剛好看得到）
  const quiver = new THREE.Group(); quiver.position.set(0.12, 0.16, B + back * 0.06); quiver.rotation.z = -0.45; quiver.rotation.x = back * 0.12; acc.add(quiver);
  quiver.add(mk(new THREE.CylinderGeometry(0.11, 0.09, 0.55, 12, 1, true), leather, 0, 0, 0));
  quiver.add(mk(new THREE.CylinderGeometry(0.072, 0.072, 0.02, 12), darkLeather, 0, -0.27, 0));
  quiver.add(mk(new THREE.TorusGeometry(0.087, 0.012, 6, 16), brass, 0, 0.27, 0)); quiver.children.at(-1).rotation.x = Math.PI / 2;
  quiver.add(mk(new THREE.TorusGeometry(0.088, 0.01, 6, 16), darkLeather, 0, -0.05, 0)); quiver.children.at(-1).rotation.x = Math.PI / 2;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2, r = 0.055, ax = Math.cos(a) * r, az = Math.sin(a) * r, h = 0.24 + (i % 3) * 0.035;
    const shaft = mk(new THREE.CylinderGeometry(0.008, 0.008, 0.3, 4), M.wood, ax, 0.2 + h / 2, az); quiver.add(shaft);
    for (const rot of [0, Math.PI / 2]) {
      const f = mk(new THREE.PlaneGeometry(0.07, 0.14), i % 2 ? fletch : scarfM, ax, 0.3 + h, az); f.rotation.y = rot + a; quiver.add(f);
    }
  }
  // 斜背帶（從右肩到左腰）
  const strap = mk(new THREE.BoxGeometry(0.06, 0.78, 0.025), strapM, 0, 0, -B * 1.05); strap.rotation.z = 0.62; acc.add(strap);
  const strapB = mk(new THREE.BoxGeometry(0.06, 0.62, 0.025), strapM, 0.02, 0.04, B * 1.03); strapB.rotation.z = -0.62; acc.add(strapB);
  acc.add(mk(new THREE.BoxGeometry(0.07, 0.07, 0.03), brass, -0.08, -0.06, -B * 1.08));

  // 背包＋捲起來的睡墊（下背）
  const pack = new THREE.Group(); pack.position.set(-0.06, -0.14, B + back * 0.04); acc.add(pack);
  pack.add(mk(new THREE.BoxGeometry(0.38, 0.32, 0.16), canvasM, 0, 0, 0));
  pack.add(mk(new THREE.BoxGeometry(0.3, 0.12, 0.05), leather, 0, -0.05, back * 0.1)); // 前袋
  pack.add(mk(new THREE.BoxGeometry(0.4, 0.06, 0.18), leather, 0, 0.17, 0)); // 上蓋
  const roll = mk(new THREE.CylinderGeometry(0.075, 0.075, 0.5, 12), new THREE.MeshStandardMaterial({ color: 0x5a3a30, roughness: 1 }), 0, -0.24, 0); roll.rotation.z = Math.PI / 2; pack.add(roll);
  for (const x of [-0.15, 0.15]) { const t = mk(new THREE.TorusGeometry(0.078, 0.01, 4, 12), strapM, x, -0.24, 0); t.rotation.y = Math.PI / 2; pack.add(t); }

  // 肩燈：左肩前方一盞小燈，地鐵裡會亮
  const lamp = new THREE.Group(); lamp.position.set(-0.22, 0.2, -B * 0.95); acc.add(lamp);
  lamp.add(mk(new THREE.BoxGeometry(0.09, 0.1, 0.08), M.metal, 0, 0, 0));
  HERO.lampLens = mk(new THREE.CircleGeometry(0.035, 12), lampGlow, 0, 0, -back * 0.045); HERO.lampLens.rotation.y = back > 0 ? Math.PI : 0; lamp.add(HERO.lampLens);

  // 圍巾：一圈繞在脖子上，兩條尾巴往後飄（彈簧擺動）
  const neck = new THREE.Group(); neck.position.set(0, 0.2, back * 0.03); acc.add(neck);
  const wrap = mk(new THREE.TorusGeometry(0.3, 0.085, 8, 24), scarfM, 0, 0, 0); wrap.rotation.x = Math.PI / 2; wrap.scale.set(1, 0.85, 1); neck.add(wrap);
  for (const sx of [-0.08, 0.06]) {
    let parent = neck; const segs = [];
    for (let i = 0; i < 5; i++) {
      const j = new THREE.Group();
      if (i === 0) j.position.set(sx, 0.02, B * 1.25); else j.position.y = -0.1;
      j.add(mk(new THREE.BoxGeometry(0.13 - i * 0.01, 0.11, 0.025), scarfM, 0, -0.05, 0));
      parent.add(j); parent = j; segs.push(j);
    }
    HERO.scarf.push({ segs, sx, ang: 0, vel: 0 });
  }
  // 腰間的小包
  if (PM) {
    const hips = PM.model.getObjectByName('hips'), hg = new THREE.Group(); hips.add(hg); hg.scale.copy(acc.scale);
    hg.add(mk(new THREE.BoxGeometry(0.13, 0.13, 0.08), leather, 0.26, 0.02, 0.08));
    hg.add(mk(new THREE.BoxGeometry(0.11, 0.15, 0.07), darkLeather, -0.25, 0.0, 0.1));
    hg.add(mk(new THREE.CylinderGeometry(0.045, 0.045, 0.16, 10), M.metal, 0.22, -0.04, -0.12)); // 水壺
    rimAll(hg);
  }
  rimAll(acc); if (PM) rimAll(PM.model);

  // 腳下的圓形軟陰影（跳起來會變淡變小）
  const sg = canvasTex(64, 64, g => { const r = g.createRadialGradient(32, 32, 0, 32, 32, 32); r.addColorStop(0, 'rgba(0,0,0,0.55)'); r.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = r; g.fillRect(0, 0, 64, 64); });
  HERO.blob = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 1.3), new THREE.MeshBasicMaterial({ map: sg, transparent: true, depthWrite: false }));
  HERO.blob.rotation.x = -Math.PI / 2; scene.add(HERO.blob);
  // 跑步揚塵
  const dt = canvasTex(32, 32, g => { const r = g.createRadialGradient(16, 16, 0, 16, 16, 16); r.addColorStop(0, 'rgba(200,170,140,0.7)'); r.addColorStop(1, 'rgba(200,170,140,0)'); g.fillStyle = r; g.fillRect(0, 0, 32, 32); });
  for (let i = 0; i < 18; i++) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: dt, transparent: true, depthWrite: false, opacity: 0 }));
    s.visible = false; scene.add(s); HERO.dust.push({ s, life: 0, v: new THREE.Vector3() });
  }
}
function updateHero(dt, run, speed, airborne, phase) {
  for (const t of HERO.scarf) { // 圍巾：速度越快往後飄越平，加一點跑步晃動
    const target = Math.min(1.25, 0.15 + speed * 0.09) + Math.sin(phase * 2 + t.sx * 20) * 0.12 * run + (airborne ? -0.4 : 0);
    t.vel += (target - t.ang) * 40 * dt; t.vel *= Math.exp(-6 * dt); t.ang += t.vel * dt;
    t.segs.forEach((j, i) => { j.rotation.x = -HERO.back * t.ang * (0.35 + i * 0.12); j.rotation.z = Math.sin(phase + i * 0.7 + t.sx * 30) * 0.08 * run; });
  }
  HERO.blob.position.set(player.position.x, 0.03, player.position.z);
  const hs = 1 - Math.min(0.5, py * 0.4); HERO.blob.scale.setScalar(hs); HERO.blob.material.opacity = hs;
  const step = Math.floor(phase / Math.PI);
  if (step !== HERO.lastStep && run > 0.3 && !airborne) { // 每踩一步揚起一小團土
    HERO.lastStep = step;
    const d = HERO.dust.find(d => d.life <= 0);
    if (d) { d.life = 0.7; d.s.visible = true; d.s.position.set(player.position.x + (step % 2 ? 0.15 : -0.15), 0.15, player.position.z + 0.2); d.v.set((Math.random() - 0.5) * 0.4, 0.5, 1.5 + speed * 0.3); }
  }
  for (const d of HERO.dust) {
    if (d.life <= 0) continue;
    d.life -= dt; d.s.position.addScaledVector(d.v, dt); d.s.scale.setScalar(0.3 + (0.7 - d.life) * 1.2);
    d.s.material.opacity = Math.max(0, d.life / 0.7) * 0.45; if (d.life <= 0) d.s.visible = false;
  }
}

function makeArrowMesh(glow) {
  const g = new THREE.Group();
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.95, 5), glow ? new THREE.MeshBasicMaterial({ color: 0xffb050 }) : M.wood);
  shaft.rotation.x = Math.PI / 2; g.add(shaft);
  const tip = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.14, 6), glow ? M.spark : M.metal);
  tip.rotation.x = -Math.PI / 2; tip.position.z = -0.52; g.add(tip);
  const fl = box(0.006, 0.08, 0.16, M.scarf, 0, 0, 0.42, false); g.add(fl);
  const fl2 = fl.clone(); fl2.rotation.z = Math.PI / 2; g.add(fl2);
  return g;
}

// ---------- 殭屍 ----------
function makeZombie(x, z, fast) {
  const g = new THREE.Group();
  const skin = M.zskin[Math.random() * 3 | 0], shirt = M.zshirt[Math.random() * 5 | 0];
  const u = { hp: 2, speed: fast ? rand(3.2, 4.2) : rand(1.0, 1.9), phase: rand(0, 6), dying: 0, fast };
  if (useModels) { // 骷髏兵：慢的走、快的跑；原本的四肢換成空物件，動畫交給模型
    const c = charModel(fast ? 'Skeleton_Rogue' : pick(['Skeleton_Minion', 'Skeleton_Warrior']), 2.15);
    g.add(c.o); u.mixer = c.mixer; u.act = c.act;
    const walk = c.act(fast ? 'Running_A' : pick(['Walking_D_Skeletons', 'Walking_A'])); walk.time = rand(0, 2); walk.play();
    u.legL = new THREE.Object3D(); u.legR = new THREE.Object3D(); u.armL = new THREE.Object3D(); u.armR = new THREE.Object3D(); u.body = new THREE.Object3D(); u.head = new THREE.Object3D();
    g.rotation.y = Math.PI; g.scale.setScalar(rand(0.95, 1.1)); g.position.set(x, 0, z); g.userData = u;
    scene.add(g);
    return g;
  }
  u.legL = limb(0.24, 0.9, 0.26, M.zpants, -0.16, 0.95); u.legR = limb(0.24, 0.9, 0.26, M.zpants, 0.16, 0.95);
  u.body = new THREE.Group(); u.body.position.y = 0.95;
  u.body.add(box(0.6, 0.78, 0.34, shirt, 0, 0.4, 0));
  u.body.add(box(0.2, 0.25, 0.02, M.blood, rand(-0.15, 0.15), rand(0.2, 0.6), -0.18, false));
  u.head = new THREE.Group(); u.head.position.set(0, 1.0, -0.05); u.body.add(u.head);
  u.head.add(box(0.36, 0.38, 0.36, skin, 0, 0.1, 0));
  u.head.add(box(0.07, 0.05, 0.02, M.eye, -0.08, 0.14, -0.19, false), box(0.07, 0.05, 0.02, M.eye, 0.08, 0.14, -0.19, false));
  u.head.rotation.z = rand(-0.4, 0.4);
  u.armL = limb(0.17, 0.72, 0.17, skin, -0.38, 0.72); u.armR = limb(0.17, 0.72, 0.17, skin, 0.38, 0.72);
  u.body.add(u.armL, u.armR);
  g.add(u.legL, u.legR, u.body);
  g.rotation.y = Math.PI; // 面向主角（+z）
  const s = rand(0.95, 1.12); g.scale.setScalar(s);
  g.position.set(x, 0, z);
  g.userData = u;
  scene.add(g);
  return g;
}

// ---------- 路障 ----------
function makeBarrier(z, w) {
  const g = new THREE.Group();
  const kind = Math.random();
  if (kind < 0.5) { // 水泥護欄
    g.add(box(w, 0.5, 0.7, M.concrete, 0, 0.25, 0));
    g.add(box(w, 0.4, 0.45, M.stripe, 0, 0.7, 0));
  } else { // 倒下的電線桿與雜物
    const pole = box(w + 0.4, 0.35, 0.35, M.metal, 0, 0.45, 0); pole.rotation.z = rand(-0.05, 0.05); g.add(pole);
    for (let i = 0; i < 4; i++) { const r = new THREE.Mesh(new THREE.IcosahedronGeometry(rand(0.3, 0.55), 0), M.rubble); r.position.set(rand(-w / 2 + 0.5, w / 2 - 0.5), 0.25, rand(-0.3, 0.3)); r.castShadow = true; g.add(r); }
  }
  g.position.z = z;
  g.userData = { passed: false };
  scene.add(g);
  return g;
}

// ---------- 可以搶的車：大街上偶爾出現，開過去就上車；健身環變方向盤，油用完就得下車 ----------
const carPaint = new THREE.MeshStandardMaterial({ color: 0x2a7a8a, roughness: 0.4, metalness: 0.5, flatShading: true });
const lightMat = new THREE.MeshBasicMaterial({ color: 0xfff2b0 });
const arrowMat = new THREE.MeshBasicMaterial({ color: 0x5be0ff });
const CAR = { fuelSecs: 20, speed: 22, crashFuel: 0.15 };
function makeDriveCar(x, z) {
  const g = new THREE.Group();
  if (useModels) { const m = prop('car_taxi', 4.7); m.rotation.y = Math.PI; g.add(m); } // 車頭朝 -z
  else {
    g.add(box(2.0, 0.75, 4.2, carPaint, 0, 0.65, 0));
    g.add(box(1.75, 0.6, 2.1, M.glass, 0, 1.3, 0.2));
    g.add(box(0.35, 0.18, 0.05, lightMat, -0.65, 0.75, -2.11, false), box(0.35, 0.18, 0.05, lightMat, 0.65, 0.75, -2.11, false));
  }
  if (!useModels) for (const [wx, wz] of [[-0.95, 1.3], [0.95, 1.3], [-0.95, -1.3], [0.95, -1.3]]) {
    const wh = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.28, 12), M.metal);
    wh.rotation.z = Math.PI / 2; wh.position.set(wx, 0.36, wz); g.add(wh);
  }
  const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.35, 0.7, 4), arrowMat);
  arrow.rotation.x = Math.PI; arrow.position.y = 2.6; g.add(arrow);
  g.userData = { arrow, taken: false };
  g.position.set(x, 0, z);
  scene.add(g);
  return g;
}

// ---------- 醫療包 ----------
const kitMat = new THREE.MeshStandardMaterial({ color: 0xeeeeee, roughness: 0.5, emissive: 0x222222 });
const crossMat = new THREE.MeshBasicMaterial({ color: 0xd02020 });
function makeKit(x, z) {
  const g = new THREE.Group();
  g.add(box(0.6, 0.45, 0.4, kitMat, 0, 0, 0));
  g.add(box(0.36, 0.1, 0.42, crossMat, 0, 0, 0, false), box(0.1, 0.32, 0.42, crossMat, 0, 0, 0, false));
  g.position.set(x, 0.9, z);
  scene.add(g);
  return g;
}

// ---------- 遊戲狀態 ----------
let state = 'menu';
let zombies = [], barriers = [], arrows = [], parts = [], kits = [];
const VIEW = new URLSearchParams(location.search).get('view');
let speed = 0, py = 0, vy = 0, px = 0, runPhase = 0, shake = 0;
let hp = 100, gap = 40, distance = 0, kills = 0, score = 0, elapsed = 0;
let spawnT = 0, barrierT = 0, groanT = 0, kitT = 0;
let zone = ZONES.street, zoneDist = 0, zoneLen = 300, junction = null, route = [], fading = false, nextChoice = ['alley', 'subway'];
// 血戰：被屍群追上時不直接死，轉身擋 15 秒；壓力滿了才輸
const BATTLE = { secs: 15, startPressure: 0.4, creep: 0.03, perKill: 0.06, perReach: 0.15, spawnEvery: 0.9 };
let battle = null, camBlend = 0;
let car = null, carT = 25, carBlend = 0, carPickups = [], deadCars = [];

function startBattle() {
  battle = { t: BATTLE.secs, pressure: BATTLE.startPressure, spawnT: 0, kills: 0, shots0: stats.shots };
  stats.battles++;
  for (const z of zombies) if (!z.userData.dying) z.userData.dying = 0.001; // 前方的殭屍先清掉
  flashMsg('屍群追上來了！轉身血戰 15 秒', 1.6); sfx.boom(); shake = 0.4;
  $('battle').classList.remove('hidden');
}
function enterCar(obj) {
  car = { mesh: obj, fuel: 1 };
  obj.userData.arrow.visible = false;
  carPickups = carPickups.filter(c => c !== obj);
  player.visible = false; stats.cars++;
  flashMsg('搶到車了！健身環當方向盤', 1.6); sfx.boom();
}
function exitCar(msg) {
  if (!car) return;
  deadCars.push(car.mesh); car.mesh.rotation.y = 0;
  car = null; player.visible = true; speed *= 0.4;
  flashMsg(msg, 1.6); sfx.hurt();
}
function endBattle() {
  for (const z of zombies) if (z.userData.horde && !z.userData.dying) { z.userData.dying = 0.001; burst(tmpV.copy(z.position).setY(1.4), M.blood, 6, 3); }
  stats.battlesWon++;
  stats.battleShots += stats.shots - battle.shots0;
  gap = 30; battle = null;
  flashMsg('擊退屍群！ +30 m', 1.6);
  $('battle').classList.add('hidden');
}

function applyZone(key) {
  zone = ZONES[key];
  for (const z of Object.values(ZONES)) z.group.visible = z === zone;
  const sub = key === 'subway', alley = key === 'alley';
  LANE = alley ? 1.3 : sub ? 2.2 : 3.2;
  road.visible = !sub; road.scale.x = alley ? 0.5 : 1;
  sky.visible = sun.visible = ash.visible = !sub;
  const fogC = sub ? 0x07080a : alley ? 0x3e2a20 : FOG;
  scene.fog.color.setHex(fogC); scene.background.setHex(fogC);
  scene.fog.near = sub ? 4 : alley ? 15 : 22; scene.fog.far = sub ? 42 : alley ? 90 : 125;
  hemi.intensity = sub ? 0.45 : alley ? 1.1 : 1.8;
  sunLight.intensity = sub ? 0 : alley ? 1.6 : 3.0;
  headLight.intensity = sub ? 16 : 0;
  RIM.color.value.setHex(sub ? 0x7ab8ff : alley ? 0xff7a40 : 0xff8a4a); RIM.strength.value = sub ? 0.45 : 0.55;
  HERO.lampLens.material.color.setHex(sub ? 0xffffff : 0x8a8270);
  zoneDist = 0; zoneLen = rand(280, 420); junction = null;
  nextChoice = Object.keys(ZONES).sort(() => Math.random() - 0.5).slice(0, 2);
  $('zone').textContent = zone.name;
}

function enterZone(key) {
  if (fading) return;
  fading = true;
  $('fade').style.opacity = 1;
  setTimeout(() => {
    for (const z of zombies) scene.remove(z);
    for (const b of barriers) scene.remove(b);
    for (const k of kits) scene.remove(k);
    if (junction) scene.remove(junction);
    zombies = []; barriers = []; kits = [];
    if (car && key !== 'street') { scene.remove(car.mesh); car = null; player.visible = true; flashMsg('車子開不進去，下車！', 1.6); }
    for (const c of carPickups) scene.remove(c); carPickups = [];
    applyZone(key);
    px = clamp(px, -LANE, LANE);
    route.push(zone.name);
    spawnT = 1.5; barrierT = rand(...ZP[key].bar) * 0.5;
    if (key === 'subway') { gap = Math.min(60, gap + 20); flashMsg('鑽進地鐵站，甩掉屍群 +20 m', 1.5); }
    else flashMsg(zone.name, 1.2);
    $('fade').style.opacity = 0;
    fading = false;
  }, 350);
}
let stats;
let targetZ = null;
const marker = new THREE.Mesh(new THREE.RingGeometry(0.22, 0.32, 20), M.target);
marker.rotation.x = -Math.PI / 2; marker.visible = false; scene.add(marker);

function resetGame() {
  for (const z of zombies) scene.remove(z);
  for (const b of barriers) scene.remove(b);
  for (const a of arrows) scene.remove(a.mesh);
  for (const p of parts) scene.remove(p.mesh);
  for (const k of kits) scene.remove(k);
  zombies = []; barriers = []; arrows = []; parts = []; kits = [];
  speed = 0; py = 0; vy = 0; px = 0; hp = 100; gap = 40; distance = 0; kills = 0; score = 0; elapsed = 0;
  spawnT = 1.5; barrierT = 8; kitT = 15; bow.charge = 0; bow.kbCharge = 0;
  if (junction) scene.remove(junction);
  applyZone('street'); route = ['大街'];
  stats = { shots: 0, hits: 0, jumps: 0, steps: 0, stumbles: 0, maxPull: 0, maxPress: 0, shotPowers: [], battles: 0, battlesWon: 0, battleShots: 0 };
  battle = null; camBlend = 0; $('battle').classList.add('hidden');
  if (car) scene.remove(car.mesh);
  for (const c of carPickups.concat(deadCars)) scene.remove(c);
  car = null; carT = 25; carBlend = 0; carPickups = []; deadCars = []; player.visible = true;
  stats.cars = 0; stats.runOver = 0;
}

function setState(s) {
  state = s;
  document.body.dataset.state = s; // 選單時 CSS 把 HUD 藏起來
  $('menu').classList.toggle('hidden', s !== 'menu');
  $('pause').classList.toggle('hidden', s !== 'pause');
  $('over').classList.toggle('hidden', s !== 'over');
}
$('btnStart').onclick = () => { audio(); toggleFullscreen(true); resetGame(); setState('play'); flashMsg('跑起來！', 1.2); };
$('btnAgain').onclick = () => { resetGame(); setState('play'); flashMsg('跑起來！', 1.2); };
$('btnMenu').onclick = () => { resetGame(); setState('menu'); };
$('btnResume').onclick = () => setState('play');
$('btnMusic').onclick = () => { audio(); music.toggleMute(); updateMuteUI(); };
$('btnQuit').onclick = () => { resetGame(); setState('menu'); };

let msgTimer = 0;
function flashMsg(t, dur = 0.8) { $('msg').textContent = t; $('msg').style.opacity = 1; msgTimer = dur; }
let flashA = 0;
function hurt(n) {
  hp -= n; flashA = 0.9; shake = 0.35; sfx.hurt();
  if (hp <= 0) gameOver('你被殭屍咬倒了');
}

function gameOver(title) {
  if (state !== 'play') return;
  setState('over');
  $('overTitle').textContent = title;
  const avgP = stats.shotPowers.length ? stats.shotPowers.reduce((a, b) => a + b, 0) / stats.shotPowers.length : 0;
  const rows = [
    ['存活時間', `${elapsed.toFixed(0)} 秒`], ['跑了', `${distance.toFixed(0)} m`], ['分數', score.toFixed(0)],
    ['擊殺', kills], ['射箭', `${stats.shots} 支（命中 ${stats.hits}）`], ['平均拉弓力道', `${(avgP * 100).toFixed(0)}%`],
    ['跳躍', stats.jumps], ['被路障絆倒', stats.stumbles], ['路線', route.join(' → ')],
    ['血戰屍群', `${stats.battlesWon}／${stats.battles} 次撐過`], ['搶車', `${stats.cars} 次，撞倒 ${stats.runOver} 隻`],
  ];
  if (input.ringOK) rows.push(['健身環最大拉／壓（原始偏移）', `${stats.maxPull.toFixed(0)}／${stats.maxPress.toFixed(0)}`]);
  if (input.legOK) rows.push(['偵測到的步數', stats.steps]);
  // 前三項（時間、距離、分數）放大；路線字多，占整行
  $('overStats').innerHTML = rows.map(([a, b], i) => `<div class="stat${i < 3 ? ' big' : ''}${a === '路線' ? ' wide' : ''}"><span>${a}</span><b>${b}</b></div>`).join('');
  if (SYNC) post('/trial', { id: Date.now(), time: new Date().toISOString(), who: 'game', type: 'game', base: Math.round(ringBase ?? 0),
    peak: Math.round(stats.maxPress), delta: Math.round(-stats.maxPull), kg: '', n: stats.shots }).catch(() => {});
}

// ---------- 射箭 ----------
function pickTarget() {
  let best = null;
  if (battle) {
    for (const z of zombies) if (z.userData.horde && !z.userData.dying && z.position.z > 1.5 && (!best || z.position.z < best.position.z)) best = z;
    return best;
  }
  for (const z of zombies) {
    const u = z.userData;
    if (u.dying || z.position.z > -2.5 || z.position.z < -75) continue;
    if (!best || z.position.z > best.position.z) best = z;
  }
  return best;
}
const tmpV = new THREE.Vector3();
function tryFire() {
  if (state !== 'play' || bow.cooldown > 0 || car) return;
  const power = Math.max(bow.charge, bow.kbCharge, 0.25);
  bow.charge = 0; bow.kbCharge = 0; bow.cooldown = 0.35;
  const mesh = makeArrowMesh(power >= 0.9);
  nocked.getWorldPosition(tmpV); mesh.position.copy(tmpV);
  scene.add(mesh);
  const target = pickTarget();
  const dir = target ? target.position.clone().setY(1.5).sub(mesh.position).normalize() : new THREE.Vector3(0, 0, battle ? 1 : -1);
  arrows.push({ mesh, target, power, life: 2.0, dir });
  stats.shots++; stats.shotPowers.push(power);
  sfx.shoot(power);
  if (SYNC) post('/trial', { id: stats.shots, time: new Date().toISOString(), who: 'game', type: 'shot', base: Math.round(ringBase ?? 0), peak: input.ringRaw, delta: Math.round(power * 100), kg: '', n: '' }).catch(() => {});
}

function burst(pos, mat, n, spd) {
  for (let i = 0; i < n; i++) {
    const m = box(rand(0.05, 0.14), rand(0.05, 0.14), rand(0.05, 0.14), mat, pos.x, pos.y, pos.z, false);
    scene.add(m);
    parts.push({ mesh: m, v: new THREE.Vector3(rand(-1, 1), rand(0.5, 1.6), rand(-1, 1)).multiplyScalar(spd), life: rand(0.4, 0.8) });
  }
}
function damage(z, n) {
  const u = z.userData;
  if (u.dying) return;
  u.hp -= n;
  burst(tmpV.copy(z.position).setY(1.5), M.blood, 8, 3);
  if (u.hp <= 0) { u.dying = 0.001; kills++; score += 100; sfx.kill(); if (battle && u.horde) { battle.pressure = Math.max(0, battle.pressure - BATTLE.perKill); battle.kills++; } } else sfx.hit();
}

// ---------- 側邊地圖：往上是前方；顯示路口分岔、殭屍、路障、醫療包、後方屍群 ----------
const mapC = $('map'), mctx = mapC.getContext('2d');
const ZCOL = { street: '#8a6a4a', alley: '#7a3a2a', subway: '#4a5a6a' };
const ZW = { street: 26, alley: 12, subway: 18 };
function drawMap() {
  const W = mapC.width, H = mapC.height, cx = W / 2, py0 = H - 70, S = 0.55; // 每公尺 0.55 px
  const X = x => cx + x * (ZW[zone.key] / 2) / LANE, Y = z => py0 + z * S;
  mctx.clearRect(0, 0, W, H);
  mctx.fillStyle = 'rgba(20,14,10,.72)'; mctx.fillRect(0, 0, W, H);
  // 到路口的距離
  const jd = junction ? -junction.position.z : zoneLen - zoneDist + 110;
  const jy = Math.max(26, Y(-jd));
  const [lk, rk] = junction ? [junction.userData.left, junction.userData.right] : nextChoice;
  // 目前的路
  mctx.fillStyle = ZCOL[zone.key];
  mctx.fillRect(cx - ZW[zone.key] / 2, jy, ZW[zone.key], H - jy);
  // 分岔
  if (Y(-jd) >= 26) {
    mctx.lineWidth = 10; mctx.lineCap = 'round';
    for (const [k, dx] of [[lk, -1], [rk, 1]]) {
      mctx.strokeStyle = ZCOL[k]; mctx.beginPath(); mctx.moveTo(cx, jy); mctx.lineTo(cx + dx * 44, jy - 34); mctx.stroke();
      mctx.fillStyle = '#f2e6d8'; mctx.font = '13px "Microsoft JhengHei"'; mctx.textAlign = 'center';
      mctx.fillText(ZONES[k].name, cx + dx * 50, jy - 42);
    }
  } else {
    mctx.fillStyle = '#b8a48e'; mctx.font = '12px "Microsoft JhengHei"'; mctx.textAlign = 'center';
    mctx.fillText(`↑ 路口 ${jd.toFixed(0)} m`, cx, 16);
  }
  // 路障、醫療包、殭屍
  mctx.fillStyle = '#d8b23a';
  for (const b of barriers) if (!b.userData.passed) mctx.fillRect(cx - ZW[zone.key] / 2 - 2, Y(b.position.z) - 1, ZW[zone.key] + 4, 3);
  for (const k of kits) if (!k.userData.taken) { mctx.fillStyle = '#fff'; mctx.fillRect(X(k.position.x) - 3, Y(k.position.z) - 1, 6, 2); mctx.fillRect(X(k.position.x) - 1, Y(k.position.z) - 3, 2, 6); }
  for (const z of zombies) {
    if (z.userData.dying) continue;
    const y = Y(z.position.z); if (y < 0 || y > H) continue;
    mctx.fillStyle = z.userData.horde ? '#ff5a4a' : '#8fcf6a';
    mctx.beginPath(); mctx.arc(X(z.position.x), y, 2.5, 0, 7); mctx.fill();
  }
  mctx.fillStyle = '#5be0ff';
  for (const c of carPickups) mctx.fillRect(X(c.position.x) - 4, Y(c.position.z) - 6, 8, 12);
  // 後方屍群
  const hy = Y(gap);
  const grd = mctx.createLinearGradient(0, hy, 0, H); grd.addColorStop(0, 'rgba(211,58,44,.9)'); grd.addColorStop(1, 'rgba(211,58,44,.2)');
  mctx.fillStyle = grd; mctx.fillRect(cx - 22, Math.min(hy, H), 44, H - hy);
  // 主角
  mctx.fillStyle = car ? '#5be0ff' : '#ff8a3d';
  mctx.beginPath(); mctx.moveTo(X(px), py0 - 7); mctx.lineTo(X(px) - 5, py0 + 5); mctx.lineTo(X(px) + 5, py0 + 5); mctx.closePath(); mctx.fill();
  // 走過的路線
  mctx.fillStyle = '#b8a48e'; mctx.font = '11px "Microsoft JhengHei"'; mctx.textAlign = 'left';
  mctx.fillText(route.slice(-3).join('→'), 6, H - 6);
}

// ---------- 主迴圈 ----------
const clock = new THREE.Clock();
let fps = 60;
function update(dt) {
  const now = performance.now() / 1000;
  const playing = state === 'play';

  // 輸入 → 速度、蓄力
  const kbRun = keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0;
  const runIn = playing && !battle ? Math.max(input.run, kbRun) : playing ? 0 : 0.3;
  const targetSpeed = car && playing ? CAR.speed : runIn * CFG.maxSpeed;
  speed += (targetSpeed - speed) * Math.min(1, dt * (car ? 1.2 : 2.2));
  if (keys.has('KeyQ')) bow.kbCharge = Math.min(1, bow.kbCharge + dt * 1.25);
  if (input.ringOK) {
    const d = input.ringDelta;
    bow.live = clamp((-d - CFG.pullStart) / (CFG.pullFull - CFG.pullStart), 0, 1);
    if (bow.live > 0) { bow.charge = Math.max(bow.charge, bow.live); bow.holdUntil = now + CFG.chargeHold; }
    else if (now > bow.holdUntil) bow.charge = Math.max(0, bow.charge - dt * 0.8);
    if (d > CFG.pressFire && !bow.pressLatched) { bow.pressLatched = true; tryFire(); }
    if (d < CFG.pressFire * 0.5) bow.pressLatched = false;
  } else bow.live = bow.kbCharge;
  bow.cooldown = Math.max(0, bow.cooldown - dt);

  // 左右：鍵盤 A/D 優先，否則用健身環轉的角度（±5° 死區，30° 到底）
  let steer = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
  if (!steer && steerCal.axis) steer = clamp((Math.abs(input.roll) - CFG.steerDead) / (CFG.steerFull - CFG.steerDead), 0, 1) * Math.sign(input.roll);
  if (playing) px += (steer * LANE - px) * Math.min(1, dt * CFG.steerRate);

  // 跳躍
  if (input.wantJump && py <= 0.001 && playing && !car) {
    vy = 8.2; stats.jumps++; sfx.jump();
    for (const b of barriers) if (b.userData.graceUntil) { b.userData.graceUntil = 0; flashMsg('跳過了！', 0.5); } // 寬限期內跳就算過
  }
  input.wantJump = false;
  vy -= 22 * dt; py = Math.max(0, py + vy * dt); if (py === 0) vy = Math.max(vy, 0);

  // 世界往 +z 移動
  const dz = speed * dt;
  roadTex.offset.y += dz / ROAD_TILE; dirtTex.offset.y += dz / (ROAD_LEN / 40); floorTex.offset.y += dz / 4;
  for (const o of zone.items) { o.position.z += dz; if (o.position.z > 30) o.position.z -= LOOP; }
  if (zone.key === 'subway') for (const m of lampMats) if (Math.random() < 0.01) m.color.setHex(Math.random() < 0.5 ? 0x2a2a28 : 0xdfe8d0);
  for (let i = 0; i < ASH; i++) {
    ashPos[i * 3 + 1] -= dt * 0.6; ashPos[i * 3 + 2] += dz + dt * 0.5; ashPos[i * 3] += Math.sin(now + i) * dt * 0.3;
    if (ashPos[i * 3 + 1] < 0 || ashPos[i * 3 + 2] > 10) { ashPos[i * 3 + 1] = rand(5, 20); ashPos[i * 3 + 2] = rand(-80, -20); }
  }
  ashGeo.attributes.position.needsUpdate = true;

  if (playing) {
    elapsed += dt; distance += dz; score += dz;
    // 屍群：跑得比牠們慢就會被追上
    const hordeSpeed = Math.min(5 + elapsed * 0.02, 9) * (zone.key === 'subway' ? 0.8 : 1);
    if (!battle) gap = clamp(gap + (speed - hordeSpeed) * dt * 0.8, 0, 60);
    if (gap <= 0 && !battle) startBattle();
    if (battle) {
      battle.t -= dt;
      battle.pressure += BATTLE.creep * dt;
      battle.spawnT -= dt;
      if (battle.spawnT <= 0) {
        const z = makeZombie(rand(-LANE, LANE), rand(16, 22), Math.random() < 0.2);
        z.rotation.y = 0; // 從後面衝過來，面向 -z
        Object.assign(z.userData, { horde: true, hp: 1, speed: rand(2.4, 3.4) });
        zombies.push(z);
        battle.spawnT = BATTLE.spawnEvery * rand(0.6, 1.3);
      }
      $('battleTxt').textContent = `血戰屍群　還剩 ${Math.max(0, battle.t).toFixed(0)} 秒`;
      $('battleFill').style.width = `${clamp(battle.pressure, 0, 1) * 100}%`;
      if (battle.pressure >= 1) gameOver('被屍群淹沒了');
      else if (battle.t <= 0) endBattle();
    }
    groanT -= dt; if (groanT <= 0) { sfx.groan(clamp(1.5 - gap / 30, 0.2, 1.5)); groanT = rand(1.5, 4) * (gap / 40 + 0.4); }

    // 生成殭屍與路障
    spawnT -= dt;
    if (spawnT <= 0 && !battle) {
      const zp = ZP[zone.key];
      zombies.push(makeZombie(rand(-LANE, LANE), zp.spawnZ - rand(0, 4), elapsed > 45 && Math.random() < 0.25));
      if (zone.key === 'subway') sfx.groan(1.5);
      spawnT = Math.max(0.9, 2.6 - elapsed * 0.012) * rand(0.7, 1.3) / zp.zRate;
    }
    if (zone.key === 'street' && !car && !battle && !junction) {
      carT -= dt;
      if (carT <= 0) { carPickups.push(makeDriveCar((Math.random() < 0.5 ? -1 : 1) * (LANE - 0.4), -110)); carT = rand(45, 75); }
    }
    if (car) {
      car.fuel -= dt / CAR.fuelSecs;
      if (car.fuel <= 0) exitCar('沒油了！下車跑！');
    }
    kitT -= dt;
    if (kitT <= 0) { kits.push(makeKit([-LANE, 0, LANE][Math.random() * 3 | 0], -100)); kitT = rand(12, 20); }
    barrierT -= dt;
    if (barrierT <= 0) { if (!junction) barriers.push(makeBarrier(-110, ZP[zone.key].barW)); barrierT = rand(...ZP[zone.key].bar); }

    // 路口：走完這一區就出現，往左或往右選下一區；停在中間會撞到路牌
    zoneDist += dz;
    if (!junction && zoneDist > zoneLen) {
      junction = makeJunction(-110, nextChoice[0], nextChoice[1]);
    }
    if (junction) {
      const u = junction.userData;
      junction.position.z += dz;
      const d = Math.max(0, -junction.position.z);
      $('junc').textContent = `路口 ${d.toFixed(0)} m：← ${ZONES[u.left].name}｜${ZONES[u.right].name} →`;
      if (!u.warned && d < 35) { u.warned = true; flashMsg('往左還是往右？', 1.2); }
      if (!u.done && junction.position.z > -0.5) {
        u.done = true;
        let side = px < -0.4 ? 'left' : px > 0.4 ? 'right' : null;
        if (!side) { hurt(10); flashMsg('撞到路牌！'); side = Math.random() < 0.5 ? 'left' : 'right'; }
        enterZone(u[side]);
      }
    } else $('junc').textContent = '';
  }

  // 殭屍
  for (const z of zombies) {
    const u = z.userData;
    if (u.dying) {
      u.dying += dt;
      if (u.mixer) { // 播倒地動畫
        if (!u.dead) { u.dead = true; u.mixer.stopAllAction(); const d = u.act(pick(['Death_A', 'Death_B'])); d.setLoop(THREE.LoopOnce); d.clampWhenFinished = true; d.timeScale = 1.6; d.play(); }
        u.mixer.update(dt); z.position.y -= u.dying > 1 ? dt * 0.8 : 0;
      } else { z.rotation.x = (u.horde ? 1 : -1) * Math.min(1.5, u.dying * 4); z.position.y -= u.dying > 0.5 ? dt * 0.8 : 0; }
      z.position.z += dz;
      continue;
    }
    z.position.z += dz + (u.horde ? -u.speed : u.speed) * dt;
    if ((z.position.z > -45 && z.position.z < -3) || (u.horde && z.position.z > 2)) z.position.x += clamp(px - z.position.x, -1, 1) * dt * (u.fast ? 1.2 : 0.6);
    if (u.horde && z.position.z < 1.4) {
      if (battle) { battle.pressure += BATTLE.perReach; hurt(5); }
      burst(tmpV.copy(z.position).setY(1.4), M.blood, 8, 3); u.dying = 0.001; continue;
    }
    u.phase += dt * (u.fast ? 9 : 4.5);
    if (u.mixer) u.mixer.update(dt);
    const sw = Math.sin(u.phase);
    u.legL.rotation.x = sw * 0.5; u.legR.rotation.x = -sw * 0.5;
    u.armL.rotation.x = 1.45 + Math.sin(u.phase * 0.7) * 0.15; u.armR.rotation.x = 1.35 - Math.sin(u.phase * 0.6) * 0.15;
    u.body.rotation.z = sw * 0.08; u.body.position.y = 0.95 + Math.abs(sw) * 0.04;
    if (car && playing && z.position.z > -2.4 && z.position.z < 2.2 && Math.abs(z.position.x - px) < 1.4) {
      burst(tmpV.copy(z.position).setY(1.2), M.blood, 14, 6); u.dying = 0.001; kills++; score += 150; stats.runOver++; sfx.kill(); shake = 0.15;
      continue;
    }
    if (z.position.z > -1.1 && z.position.z < 0.6 && Math.abs(z.position.x - px) < 1.0 && playing) {
      hurt(z.userData.fast ? 20 : 15); burst(tmpV.copy(z.position).setY(1.4), M.blood, 12, 4);
      u.dying = 0.001; z.position.z = 3; // 推開
    }
  }
  zombies = zombies.filter(z => { if (z.userData.dying > 1.6 || (!z.userData.horde && z.position.z > 12)) { scene.remove(z); return false; } return true; });

  // 路障
  let warn = false;
  for (const b of barriers) {
    b.position.z += dz;
    if (!b.userData.passed && b.position.z > -0.45 && b.position.z < 0.45) {
      b.userData.passed = true;
      if (car && playing) { car.fuel -= CAR.crashFuel; shake = 0.4; sfx.boom(); flashMsg('撞過去！油 −15%'); }
      else if (py < 0.6 && playing) b.userData.graceUntil = now + CFG.jumpGrace; // 先不判絆倒，等寬限期
    }
    if (!b.userData.passed && speed > 0.5 && -b.position.z / speed < 1.3 && b.position.z < 0) warn = true;
  }
  for (const b of barriers) if (b.userData.graceUntil && now > b.userData.graceUntil) {
    b.userData.graceUntil = 0;
    if (playing) { hurt(10); stats.stumbles++; speed *= 0.3; flashMsg('絆倒了！'); }
  }
  for (const c of carPickups) {
    c.position.z += dz;
    c.userData.arrow.position.y = 2.6 + Math.sin(now * 4) * 0.2; c.userData.arrow.rotation.y += dt * 3;
    if (playing && !car && c.position.z > -1.5 && c.position.z < 1.5 && Math.abs(c.position.x - px) < 1.4) enterCar(c);
  }
  carPickups = carPickups.filter(c => { if (c.position.z > 15) { scene.remove(c); return false; } return true; });
  for (const c of deadCars) c.position.z += dz;
  deadCars = deadCars.filter(c => { if (c.position.z > 20) { scene.remove(c); return false; } return true; });
  if (car) { car.mesh.position.set(px, 0, 0); car.mesh.rotation.y = -steer * 0.18; }
  for (const k of kits) {
    k.position.z += dz; k.rotation.y += dt * 2; k.position.y = 0.9 + Math.sin(now * 3) * 0.1;
    if (!k.userData.taken && k.position.z > -0.6 && k.position.z < 0.6 && Math.abs(k.position.x - px) < 1.0 && playing) {
      k.userData.taken = true; k.visible = false; hp = Math.min(100, hp + 20); flashMsg('+20 生命'); sfx.jump();
    }
  }
  kits = kits.filter(k => { if (k.position.z > 15) { scene.remove(k); return false; } return true; });
  barriers = barriers.filter(b => { if (b.position.z > 15) { scene.remove(b); return false; } return true; });
  if (warn && playing && msgTimer <= 0) flashMsg('跳！', 0.3);

  // 箭
  for (const a of arrows) {
    a.life -= dt;
    const t = a.target;
    if (t && !t.userData.dying && t.parent) {
      tmpV.copy(t.position).setY(1.5 * t.scale.y);
      const toT = tmpV.clone().sub(a.mesh.position);
      if (toT.length() < 0.7) {
        damage(t, a.power >= 0.7 ? 2 : 1); stats.hits++;
        if (a.power >= 0.9) { // 滿弓：爆炸波及附近
          sfx.boom(); burst(a.mesh.position, M.spark, 20, 6); shake = 0.25;
          for (const z of zombies) if (z !== t && z.position.distanceTo(t.position) < 3) damage(z, 2);
        }
        a.life = 0; continue;
      }
      a.dir.lerp(toT.normalize(), Math.min(1, dt * 12)).normalize();
    }
    a.mesh.position.addScaledVector(a.dir, (45 + a.power * 35) * dt);
    a.mesh.position.z += dz;
    a.mesh.lookAt(tmpV.copy(a.mesh.position).sub(a.dir));
  }
  arrows = arrows.filter(a => { if (a.life <= 0) { scene.remove(a.mesh); return false; } return true; });

  for (const p of parts) { p.life -= dt; p.v.y -= 12 * dt; p.mesh.position.addScaledVector(p.v, dt); p.mesh.position.z += dz; }
  parts = parts.filter(p => { if (p.life <= 0 || p.mesh.position.y < 0) { scene.remove(p.mesh); return false; } return true; });

  // 瞄準標記
  const tg = playing ? pickTarget() : null;
  marker.visible = !!tg;
  if (tg) marker.position.set(tg.position.x, 2.35 * tg.scale.y + Math.sin(now * 6) * 0.05, tg.position.z);

  // 主角動畫
  runPhase += dt * (2 + speed * 0.75);
  const amp = Math.min(1, speed / 5) * 0.9 + 0.05;
  P.legL.rotation.x = Math.sin(runPhase) * amp; P.legR.rotation.x = -Math.sin(runPhase) * amp;
  if (py > 0) { P.legL.rotation.x = -0.9; P.legR.rotation.x = 0.4; }
  P.body.position.y = 1.0 + Math.abs(Math.sin(runPhase)) * 0.06 * amp;
  P.body.rotation.x = -Math.min(0.25, speed * 0.015);
  camBlend += ((battle ? 1 : 0) - camBlend) * Math.min(1, dt * 3);
  player.position.set(px, py, 0);
  player.rotation.y = Math.PI * camBlend;
  player.rotation.z = -steer * 0.12;
  const draw = Math.max(bow.live, bow.charge * 0.6, bow.kbCharge);
  const press = input.ringOK ? clamp(input.ringDelta / 1500, 0, 1) : (bow.cooldown > 0.2 ? 0.6 : 0);
  P.ringFlex.scale.set(1, 1 - draw * 0.12 + press * 0.15, 1 + draw * 0.22 - press * 0.3);
  const sp = stringGeo.attributes.position, ry = RING_R * P.ringFlex.scale.y;
  sp.setY(0, ry); sp.setY(2, -ry); sp.setZ(1, draw * 0.45); sp.needsUpdate = true; updateString(draw);
  nocked.position.z = draw * 0.45 - 0.45; nocked.visible = bow.cooldown <= 0.1;
  P.armR.rotation.x = 1.35 - draw * 0.35;
  if (PM) {
    const jw = py > 0.05 ? 1 : 0, rw = (1 - jw) * Math.min(1, speed / 2);
    PM.jump.setEffectiveWeight(jw); PM.run.setEffectiveWeight(rw); PM.idle.setEffectiveWeight(1 - jw - rw);
    PM.run.timeScale = 0.6 + speed * 0.12;
    PM.mixer.update(dt);
  }
  updateHero(dt, Math.min(1, speed / 2), speed, py > 0.05, runPhase);

  // 鏡頭
  shake = Math.max(0, shake - dt);
  // 平常在右後方越肩往前看；血戰時移到前方往後看
  const camX = Math.min(px + CAM.x, 3.8); // 不要貼到路邊的路燈
  const bx = clamp(px - CAM.x, -3.8, 3.8);
  const cx = THREE.MathUtils.lerp(camX, bx, camBlend), cz = THREE.MathUtils.lerp(CAM.z, -CAM.z, camBlend);
  carBlend += ((car ? 1 : 0) - carBlend) * Math.min(1, dt * 3);
  camera.position.set(cx + (Math.random() - 0.5) * shake, CAM.y + carBlend * 0.9 + py * 0.5 + (Math.random() - 0.5) * shake, cz + carBlend * 2);
  camera.lookAt(THREE.MathUtils.lerp(camX - 0.3, bx + 0.3, camBlend), 1.7 + py * 0.3, THREE.MathUtils.lerp(-12, 12, camBlend));
  if (VIEW) { const o = { front: [0, 1.6, -4], side: [-3.6, 1.6, 0], back: [0.4, 1.8, 3.6], close: [1.2, 2.2, 2.4] }[VIEW] || [0, 1.6, -4]; camera.position.set(px + o[0], o[1], o[2]); camera.lookAt(px, 1.2, 0); }

  // HUD
  $('hpFill').style.width = `${clamp(hp, 0, 100)}%`;
  $('hpTxt').textContent = Math.max(0, hp).toFixed(0);
  $('tl').classList.toggle('low', hp < 30);
  $('hordeFill').style.width = `${gap / 60 * 100}%`;
  $('hordeFill').style.background = gap < 12 ? '#d33a2c' : '#c9a23a';
  $('hordeTxt').textContent = `${gap.toFixed(0)} m`;
  $('score').textContent = `${score.toFixed(0)} 分`;
  $('dist').textContent = `${distance.toFixed(0)} m`;
  $('kills').textContent = `擊殺 ${kills}`;
  $('bowFill').style.width = `${(car ? car.fuel : Math.max(bow.charge, bow.kbCharge)) * 100}%`;
  $('bowLive').style.left = `calc(${bow.live * 100}% - 1px)`;
  $('bowWrap').classList.toggle('full', !car && Math.max(bow.charge, bow.kbCharge) >= 0.9);
  $('bowTxt').textContent = car ? `油量 ${(car.fuel * 100).toFixed(0)}%｜健身環左右轉＝方向盤，撞殭屍、撞路障會耗油`
    : Math.max(bow.charge, bow.kbCharge) >= 0.9 ? '滿弓！往內壓發射（爆炸箭）' : '拉開健身環蓄力 → 往內壓發射';
  flashA = Math.max(gap < 10 && playing ? 0.25 + Math.sin(now * 8) * 0.1 : 0, flashA - dt * 2);
  $('flash').style.opacity = flashA;
  msgTimer -= dt; if (msgTimer <= 0) $('msg').style.opacity = 0;
  if ($('debug').style.display === 'block') {
    $('debug').textContent =
      `fps        ${fps.toFixed(0)}\n` +
      `健身環 原始 ${input.ringRaw}  基準 ${ringBase === null ? '—' : ringBase.toFixed(0)}\n` +
      `      偏移 ${input.ringDelta.toFixed(0)}  蓄力 ${(bow.charge * 100).toFixed(0)}%\n` +
      `腿 角速度  ${input.gyro.toFixed(0)} 度/秒 → 跑步 ${(input.run * 100).toFixed(0)}%\n` +
      `   加速度  ${input.acc.toFixed(2)} G   大腿角度 ${input.thigh.toFixed(0)}°\n` +
      `健身環轉向 ${input.roll.toFixed(0)}°  ${steerCal.axis ? '' : '（未校正）'}\n` +
      `跳躍門檻  < ${CFG.freefallG} G 超過 ${CFG.freefallMs} ms；最近一次騰空 ${lastFF.toFixed(0)} ms、蹬地 ${lastPush.toFixed(2)}（門檻 ${CFG.pushMin}）\n` +
      `快路徑    < ${CFG.deepG} G 且 ${CFG.deepMs} ms；最近一次最低 ${ffMin.toFixed(2)} G、大腿 ${(ffGyro / Math.max(1, ffN)).toFixed(0)} °/s（上限 ${CFG.jumpGyroMax}）\n` +
      `速度 ${speed.toFixed(1)} m/s  高度 ${py.toFixed(2)}  位置 ${px.toFixed(1)}`;
  }
}

function loop() {
  const dt = Math.min(clock.getDelta(), 0.05);
  fps += (1 / Math.max(dt, 1e-3) - fps) * 0.05;
  if (state !== 'pause') update(state === 'over' ? dt * 0.3 : dt);
  if (music) music.update({ state, speed: clamp(speed / CFG.maxSpeed, 0, 1), battle: !!battle, zone: zone.key, hp });
  drawMap();
  renderer.render(scene, camera);
  requestAnimationFrame(loop);
}
resetGame();
loop();

// 截圖測試用：?view=front|side|back|close 把鏡頭擺到主角旁邊看美術
// 截圖測試用：?autotest=秒數 會自動開始並快轉（按住 W、每 50 幀射一箭）；加 &noshoot 不射箭
if (location.search.includes('autotest')) {
  resetGame(); setState('play'); keys.add('KeyW');
  const sec = Number(new URLSearchParams(location.search).get('autotest')) || 12;
  const shoot = !location.search.includes('noshoot');
  if (location.search.includes('charge')) keys.add('KeyQ');
  if (location.search.includes('right')) keys.add('KeyD');
  const zq = new URLSearchParams(location.search).get('zone');
  if (zq && ZONES[zq]) { applyZone(zq); route = [ZONES[zq].name]; }
  if (location.search.includes('junc')) zoneLen = 30;
  if (location.search.includes('battle')) gap = 0.01;
  if (location.search.includes('car')) { carPickups.push(makeDriveCar(0, -40)); carT = 999; }
  for (let i = 0; i < sec * 60; i++) { if (shoot && i % 50 === 0) { bow.kbCharge = 1; tryFire(); } update(1 / 60); }
}
// 截圖測試用：?guide=run 之類，直接顯示校正小人
{ const gq = new URLSearchParams(location.search).get('guide'); if (gq) setGuide(gq); }
