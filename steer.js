// 健身環姿勢 → 方向控制（轉彎、上升、下潛）
// 右手把的加速度計讀得到「環現在怎麼擺」（重力方向）。先讓玩家擺五個姿勢各記一次重力方向（校正），
// 之後每一刻看現在的方向最接近哪一個姿勢、離「拿正」多遠，就知道要轉彎還是上下。
// 這裡不猜手把座標軸，全部靠校正，所以手把怎麼插、環怎麼拿都能用；但兩個姿勢的角度太像（< 15°）就分不出來。
import * as THREE from 'three';

const KEY = 'sea-steer-v3';   // v3：轉彎改成環拿胸前側彎（像方向盤），舊校正作廢
export const POSES = [
  { key: 'rest', move: 'worm', label: '拿正', say: '雙手握環在胸前，環拿正，不要動' },
  // 轉彎：環放在大腿上滾，環的「倒向」幾乎不變，手把量不出來；改成環拿在胸前側彎，環像方向盤一樣倒向一邊
  { key: 'right', move: 'lean', side: -1, label: '右轉', say: '環拿在胸前，身體往右側彎，環像方向盤往右倒，停住' },
  { key: 'left', move: 'lean', side: 1, label: '左轉', say: '環拿在胸前，身體往左側彎，環像方向盤往左倒，停住' },
  // 上升、下潛都取自脊椎毛毛蟲的兩個停點。手把只量得到「環倒向哪邊」，量不到「環舉多高」，
  // 所以環一定要倒下去：舉到頭頂時往後倒平、捲下去時往前倒（p = 教練停在毛毛蟲的哪個進度）
  { key: 'up', move: 'worm', p: 0.8, label: '上升', say: '毛毛蟲舉高：環舉到頭頂，往後倒平，停住' },
  { key: 'down', move: 'worm', p: 0.3, label: '下潛', say: '毛毛蟲捲下：背捲下去，環往前倒，停住' },
];
const MIN_SEP = 15, DEAD = 6;   // 度

export function createSteer() {
  const g = new THREE.Vector3(0, 0, 1), tmp = new THREE.Vector3();
  const S = { has: false, cal: null, turn: 0, climb: 0, which: 'rest', sep: {}, flipT: 1, flipY: 1, th0: null };
  try { const f = JSON.parse(localStorage.getItem('sea-steer-flip') || '{}'); S.flipT = f.t || 1; S.flipY = f.y || 1; } catch (e) {}
  S.flip = axis => { if (axis === 't') S.flipT *= -1; else S.flipY *= -1; try { localStorage.setItem('sea-steer-flip', JSON.stringify({ t: S.flipT, y: S.flipY })); } catch (e) {} };
  try { const c = JSON.parse(localStorage.getItem(KEY)); if (c && POSES.every(p => Array.isArray(c[p.key]) && Math.hypot(...c[p.key]) > 0.5)) S.cal = Object.fromEntries(Object.entries(c).map(([k, v]) => [k, new THREE.Vector3(...v)])); } catch (e) {}   // 存壞的（零向量、缺方向）就當沒校正

  S.feed = (ax, ay, az) => {
    if (!ax && !ay && !az) return;          // IMU 沒開時整包是 0
    S.has = true; S.t = performance.now(); S.raw = [ax, ay, az]; g.lerp(tmp.set(ax, ay, az), 0.08);
  };
  S.now = () => g.clone().normalize();
  S.center = () => { const v = S.now(); S.th0 = Math.hypot(v.x, v.y) > 0.5 ? Math.atan2(v.x, v.y) : null; };   // 現在的環 = 方向盤正中

  // 校正：依序擺 POSES 的姿勢，每個姿勢由外面呼叫 S.capture(key) 記下平均方向
  let acc = null, n = 0;
  S.startCapture = () => { acc = new THREE.Vector3(); n = 0; };
  S.sample = () => { if (acc) { acc.add(S.now()); n++; } };
  // 回傳有沒有取到樣本；沒取到（n = 0）就不寫，不然會存成零向量，之後轉向完全沒反應
  S.capture = (key, into) => { const ok = n > 0 && acc.lengthSq() > 0; if (ok) into[key] = acc.clone().divideScalar(n).normalize(); acc = null; return ok; };
  S.finish = cal => {
    S.cal = cal; S.sep = {};
    for (const p of POSES) if (p.key !== 'rest') S.sep[p.key] = THREE.MathUtils.radToDeg(cal[p.key].angleTo(cal.rest));
    try { localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(Object.entries(cal).map(([k, v]) => [k, v.toArray()])))); } catch (e) {}
    return POSES.filter(p => p.key !== 'rest' && S.sep[p.key] < MIN_SEP).map(p => p.label);   // 分不出來的方向
  };
  if (S.cal) S.finish(S.cal);

  // 每一刻：最接近哪個姿勢；強度 = 離「拿正」的角度 / 那個姿勢離拿正的角度
  S.update = () => {
    S.turn = 0; S.climb = 0; S.which = 'rest'; S.off = 0;
    if (!S.has) return;
    if (performance.now() - S.t > 500) return;   // 手把斷線／沒資料：最後一筆會停在原本的傾斜，不能拿來一直轉彎
    const v = S.now();
    if (!S.cal) {
      // 還沒校正：用預設的軸（12/21 實測紀錄）。手把的 z 軸 = 環面的法線：環平放 z≈-1；環立在胸前像方向盤時重力在環面上（y≈±1）。
      // 轉彎 = 方向盤轉的角度（重力在環面上轉了幾度），只有環立著（|z| 小）時才算，
      //   做動作時環平舉、翻過來都不會被當成轉彎（之前用 x 直接算，環一歪就一直轉，會原地繞圈）
      // 上升／下潛 = 環往後／往前倒（z），倒超過約 35° 才算，這時不轉彎
      // 方向相反的話按 T（左右）或 Y（上下）對調，會記住
      const inPlane = Math.hypot(v.x, v.y);
      S.off = THREE.MathUtils.radToDeg(Math.atan2(Math.abs(v.z), inPlane));   // 環離「立正」倒了幾度
      if (Math.abs(v.z) > 0.57) {
        const k = Math.min(1, (Math.abs(v.z) - 0.57) / 0.3);
        S.climb = Math.sign(v.z) * k * S.flipY; S.which = S.climb > 0 ? 'up' : 'down';
      } else if (inPlane > 0.5) {
        // 方向盤轉角：重力在環面上的角度，跟「正中」比。正中 = 第一次把環立起來（環面上的重力 > 0.85）時的角度，
        // 之後按手把 + 或鍵盤 Z 可以重設。手把裝在環的哪個位置都能用（紀錄裡做動作時環會翻來翻去，猜固定的軸會猜錯）
        const th = Math.atan2(v.x, v.y);
        if (S.th0 == null && inPlane > 0.85) S.th0 = th;
        if (S.th0 == null) return;
        const ang = THREE.MathUtils.radToDeg(Math.atan2(Math.sin(th - S.th0), Math.cos(th - S.th0)));
        S.off = Math.abs(ang);
        const k = Math.sign(ang) * Math.min(1, Math.max(0, (Math.abs(ang) - 12) / 33));   // 12° 內不轉，45° 轉到最快
        S.turn = k * S.flipT;
        if (S.turn) S.which = S.turn > 0 ? 'right' : 'left';
      }
      return;
    }
    let best = 'rest', bd = v.angleTo(S.cal.rest);
    const fromRest = THREE.MathUtils.radToDeg(bd);
    S.off = fromRest;   // 離「拿正」幾度，畫面上顯示給玩家看
    for (const p of POSES) {
      if (p.key === 'rest' || !(S.sep[p.key] >= MIN_SEP)) continue;
      const d = v.angleTo(S.cal[p.key]); if (d < bd) { bd = d; best = p.key; }
    }
    if (best === 'rest') return;
    const k = Math.min(1, Math.max(0, (fromRest - DEAD) / (S.sep[best] * 0.7 - DEAD)));
    S.which = best;
    if (best === 'right') S.turn = k; else if (best === 'left') S.turn = -k;
    else if (best === 'up') S.climb = k; else S.climb = -k;
  };
  return S;
}
