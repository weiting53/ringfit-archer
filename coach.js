// 教練示範小人：畫在畫面右下的方框裡，示範目前這一站要做的動作（全部坐著做）。
// 人偶用基本形狀拼成，手臂用兩節 IK 算：只要給「手要到哪裡」，手肘自動算出來。
// 每個動作是一個 pose(p, s) 函式：p = 0~1 動作進度，s = ±1 哪一側（單側動作每下左右交換）。
// 座標：胸口座標（chest 群組，原點在腰上方，y 上、z 前、+x 是人偶的左邊）；HIP(...) 表示骨盆座標（坐的椅面附近，用在「壓在大腿上」）。
import * as THREE from 'three';

const ease = t => t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const HIP = v => ({ hip: v });
const lerp = (a, b, t) => a + (b - a) * t;
const UP = V(0, 1, 0);
const STR = [1.2, 0.5, 1.5, 0.3];   // 強化：往下拉、停、慢慢回去、頂端停
const HOLD = [1.5, 5, 1.5, 1];      // 伸展：慢慢做到位、停 5 秒、慢慢回來、放鬆
const HOLD_CUES = ['慢慢做到位', '停住，慢慢呼吸', '慢慢回來', '放鬆一下'];
const sym = (L, pole) => ({ L, R: V(-L.x, L.y, L.z), poleL: pole, poleR: V(-pole.x, pole.y, pole.z) });
// 頭的轉動中心在脖子（胸口座標 y=0.45），頭上某一點跟著頭轉之後的位置
const NECK = V(0, 0.45, 0);
const headPoint = (local, rot) => local.clone().applyEuler(new THREE.Euler(...rot)).add(NECK);
// 多段動作：給幾個關鍵姿勢（t = 0~1），中間平滑內插
function keyframes(K) {
  const mix = (a, b, u) => a.map((v, i) => lerp(v, b[i], u));
  return p => {
    let i = 0; while (i < K.length - 2 && p > K[i + 1].t) i++;
    const a = K[i], b = K[i + 1], u = ease(Math.min(1, Math.max(0, (p - a.t) / (b.t - a.t))));
    const n = k => lerp(a[k], b[k], u);
    return {
      ...sym(V(...mix(a.L, b.L, u)), V(...mix(a.pole, b.pole, u))),
      chest: [n('chest'), 0, 0], head: [n('head'), 0, 0], ring: { rot: [n('ring'), 0, 0] },
    };
  };
}

// 動作表：依「強化、強化、伸展」穿插的順序見 sea.js 的 ROUTE
export const MOVES = {
  pulldown: {
    name: '闊背下拉', type: 'str', muscles: '闊背肌・中下斜方肌', reps: 5, tempo: STR, view: 0.35,
    cues: ['手肘往外、往下拉到頭後', '挺胸，停一下', '慢慢回到頭頂', '吸氣'],
    pose: p => ({
      ...sym(V(0.26 + 0.015 * p, 0.82 - 0.40 * p, 0.06 - 0.22 * p), V(1, -0.45, -0.35)),
      chest: [-0.12 * p, 0, 0], head: [0.1 * p, 0, 0],
      ring: { rot: [-0.35 * p, 0, 0], sy: 1 - 0.06 * p },
    }),
  },
  // 照教練影片：反手握環立在胸前 → 往前推、背一節一節捲下去（環往前倒到膝蓋前）
  // → 手往前伸直、身體前傾 → 環舉到頭頂轉平、挺胸 → 收回胸前。整段是一個循環，不是來回。
  // 接健身環時人魚只跟到「往前推、伸直」那半段（driveMap），出力越大推越遠
  worm: {
    name: '脊椎毛毛蟲', type: 'str', muscles: '前鋸肌・脊椎分節', reps: 5, tempo: [6.5, 0, 0, 0.8], view: -1.1,
    cues: ['反手握環，往前推、背一節一節捲下去', '推到最遠，肩胛骨往前滑', '環舉到頭頂，轉平、挺胸', '收回胸前，坐直吸氣'],
    cueAt: p => p < 0.42 ? 0 : p < 0.62 ? 1 : p < 0.86 ? 2 : 3,
    driveMap: p => 0.55 * p,
    pose: keyframes([
      { t: 0, L: [0.235, 0.24, 0.32], pole: [1, -0.6, -0.2], chest: 0, head: 0, ring: 0 },
      { t: 0.3, L: [0.22, 0.02, 0.5], pole: [1, -0.4, -0.4], chest: 0.6, head: 0.65, ring: 0.45 },
      { t: 0.55, L: [0.22, 0.62, 0.45], pole: [1, -0.6, 0], chest: 0.6, head: 0.15, ring: -0.6 },
      { t: 0.8, L: [0.24, 0.86, 0.06], pole: [1, 0, -0.3], chest: -0.12, head: -0.2, ring: -1.45 },
      { t: 1, L: [0.235, 0.24, 0.32], pole: [1, -0.6, -0.2], chest: 0, head: 0, ring: 0 },
    ]),
  },
  trap: {
    name: '中下斜方・菱形肌', type: 'str', muscles: '中下斜方肌・大小菱形肌', reps: 5, tempo: STR, view: -1.1,
    cues: ['手肘打直，環往外拉，舉到頭頂', '在頭頂停一下', '慢慢放回斜前方', '手保持打直'],
    pose: p => {
      const e = lerp(Math.PI / 4, Math.PI / 2 * 0.97, p);
      return {
        ...sym(V(0.24 + 0.03 * p, 0.33 + 0.545 * Math.sin(e), 0.545 * Math.cos(e)), V(1, 0, -1)),
        chest: [-0.05 * p, 0, 0], head: [-0.1 * p, 0, 0],
        ring: { rot: [Math.PI / 2 - e, 0, 0] },
      };
    },
  },
  press: {
    name: '單手下壓', type: 'str', muscles: '闊背肌・前鋸肌', reps: 5, tempo: STR, view: 0.3, sided: true,
    cues: ['手心朝下，抬頭挺胸往下壓', '壓住，停一下', '慢慢放鬆', '換手'],
    pose: (p, s) => ({
      L: s > 0 ? HIP(V(0.36, 0.14 - 0.04 * p, 0.03)) : HIP(V(0.12, 0.09, 0.3)),
      R: s > 0 ? HIP(V(-0.12, 0.09, 0.3)) : HIP(V(-0.36, 0.14 - 0.04 * p, 0.03)),
      poleL: V(1, 0, s > 0 ? -1 : 0.2), poleR: V(-1, 0, s < 0 ? -1 : 0.2),
      chest: [-0.08 * p, 0, 0], head: [-0.05 * p, 0, 0],
      ring: { at: HIP(V(0.36 * s, -0.12, 0.03)), rot: [0, Math.PI / 2, 0], sy: 1 - 0.08 * p },
    }),
  },
  rotator: {
    name: '旋轉肌群', type: 'str', muscles: '棘下肌・小圓肌', reps: 5, tempo: STR, view: 0.2,
    cues: ['手肘夾在腰旁，手往外推開環', '撐住，停一下', '慢慢收回來', '手肘不要離開腰'],
    pose: p => ({
      ...sym(V(0.13 + 0.13 * p, 0.08, 0.27 - 0.04 * p), V(0.3, -1, -0.3)),
      chest: [-0.04 * p, 0, 0], head: [0, 0, 0],
      ring: { rot: [Math.PI / 2, 0, 0], sx: 1 + 0.06 * p },
    }),
  },
  // 轉彎用（只在校正方向時出現）：環拿在胸前，身體側彎，環像方向盤一樣跟著往同一邊倒
  lean: {
    name: '側彎轉向', type: 'hold', muscles: '側腹・腰方肌', reps: 5, tempo: HOLD, view: 0, sided: true,
    cues: HOLD_CUES,
    pose: (p, s) => ({
      ...sym(V(0.235, 0.24, 0.32), V(1, -0.6, -0.2)),
      chest: [0, 0, -s * 0.35 * p], head: [0, 0, -s * 0.12 * p],
      ring: { rot: [0, 0, -s * 0.45 * p] },
    }),
  },
  // ---------- 伸展 ----------
  upperTrap: {
    name: '上斜方伸展', type: 'hold', muscles: '上斜方肌', reps: 5, tempo: HOLD, view: 0.1, sided: true,
    cues: HOLD_CUES,
    pose: (p, s) => {
      // s 那一側的手把環壓在大腿旁，另一手越過頭頂把頭往另一邊帶
      const head = [0, 0, s * 0.42 * p];
      const onHead = headPoint(V(0.06 * s, 0.15, 0.01), head);
      const press = HIP(V(0.36 * s, 0.14, 0.05));
      return {
        L: s > 0 ? press : onHead, R: s > 0 ? onHead : press,
        poleL: s > 0 ? V(1, 0, -0.5) : V(1, 0.7, 0), poleR: s > 0 ? V(-1, 0.7, 0) : V(-1, 0, -0.5),
        chest: [0, 0, 0], head,
        ring: { at: HIP(V(0.36 * s, -0.12, 0.05)), rot: [0, Math.PI / 2, 0], sy: 0.97 },
      };
    },
  },
  suboccipital: {
    name: '枕後伸展', type: 'hold', muscles: '枕下肌群・頸後', reps: 5, tempo: HOLD, view: -0.9,
    cues: ['環套在後腦，下巴慢慢往胸口收', '停住，背跟著拱起來', '慢慢抬頭回來', '放鬆一下'],
    pose: p => {
      const head = [0.5 * p, 0, 0];
      const c = headPoint(V(0, 0.1, 0.13), head);
      const side = V(0.235, 0, 0).applyEuler(new THREE.Euler(...head));
      return {
        L: c.clone().add(side), R: c.clone().sub(side), poleL: V(0.3, -1, 0.8), poleR: V(-0.3, -1, 0.8),
        chest: [0.15 * p, 0, 0], head,
        ring: { at: c, rot: [Math.PI / 2 - 0.45 + 0.5 * p, 0, 0] },
      };
    },
  },
  scm: {
    name: '胸鎖乳突肌伸展', type: 'hold', muscles: '胸鎖乳突肌', reps: 5, tempo: HOLD, view: 0.3, sided: true,
    cues: ['雙手把環往內壓，頭往後仰、轉向另一邊', '停住，慢慢呼吸', '慢慢轉回正面', '放鬆一下'],
    pose: (p, s) => ({
      ...sym(V(0.26 * (1 - 0.06 * p), 0.12, 0.26), V(1, -0.5, -0.4)),
      chest: [0, 0, 0], head: [-0.35 * p, -s * 0.55 * p, 0],
      ring: { rot: [Math.PI / 2, 0, 0], sx: 1 - 0.06 * p },
    }),
  },
  lateral: {
    name: '側線伸展', type: 'hold', muscles: '腰方肌・側腹・背闊肌', reps: 5, tempo: HOLD, view: 0, sided: true,
    cues: ['手扶環在大腿上往外滾，身體側彎', '停住，另一手往同側延伸', '慢慢滾回來坐正', '放鬆一下'],
    pose: (p, s) => {
      const rc = V(s * (0.17 + 0.17 * p), 0.32, 0.26);
      const onRing = HIP(rc.clone().add(V(0, 0.25, 0)));
      const over = V(0.02 * s, 0.86, 0.03);
      return {
        L: s > 0 ? onRing : over, R: s > 0 ? over : onRing,
        poleL: s > 0 ? V(1, -0.3, -0.5) : V(1, 0.3, -0.5), poleR: s > 0 ? V(-1, 0.3, -0.5) : V(-1, -0.3, -0.5),
        chest: [0, 0, -s * 0.45 * p], head: [0, 0, -s * 0.15 * p],
        ring: { at: HIP(rc), rot: [0, 0, -s * p * 0.8] },
      };
    },
  },
  chestOpen: {
    name: '胸大肌・胸小肌伸展', type: 'hold', muscles: '胸大肌・胸小肌', reps: 5, tempo: HOLD, view: -1.1,
    cues: ['手在背後輕拿環（不用力），挺胸往上看', '停住，肩膀往後下放', '慢慢回來', '放鬆一下'],
    pose: p => ({
      ...sym(V(0.2, -0.05 + 0.03 * p, -0.22 - 0.08 * p), V(1, 0, 0.3)),
      chest: [-0.28 * p, 0, 0], head: [-0.35 * p, 0, 0],
      ring: { rot: [0, 0, 0] },
    }),
  },
};

export function createCoach() {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 50);
  camera.position.set(2.0, 1.2, 3.7);
  camera.lookAt(0, 0.78, 0.05);

  scene.add(new THREE.HemisphereLight(0xdfeeff, 0x2a3a30, 1.4));
  const key = new THREE.DirectionalLight(0xfff1dc, 2.4);
  key.position.set(2, 4, 3);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0x8fd8ff, 2.0);
  rim.position.set(-3, 2, -3);
  scene.add(rim);

  const floor = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.8, 0.06, 48),
    new THREE.MeshStandardMaterial({ color: 0x24352f, roughness: 0.9 }));
  floor.position.y = -0.03;
  scene.add(floor);
  const ringLine = new THREE.Mesh(new THREE.TorusGeometry(0.74, 0.008, 6, 64),
    new THREE.MeshBasicMaterial({ color: 0x7fe0b8 }));
  ringLine.rotation.x = Math.PI / 2;
  ringLine.position.y = 0.005;
  scene.add(ringLine);

  const skin = new THREE.MeshStandardMaterial({ color: 0xe9d8c4, roughness: 0.55 });
  const shirt = new THREE.MeshStandardMaterial({ color: 0x2f9e86, roughness: 0.6 });
  const pants = new THREE.MeshStandardMaterial({ color: 0x2b3340, roughness: 0.7 });
  const shoe = new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.5 });
  const joint = new THREE.MeshStandardMaterial({ color: 0xcdb9a3, roughness: 0.5 });
  const metal = new THREE.MeshStandardMaterial({ color: 0x55606a, roughness: 0.4, metalness: 0.6 });
  const cushion = new THREE.MeshStandardMaterial({ color: 0x15181c, roughness: 0.8 });

  const man = new THREE.Group();
  scene.add(man);

  // 無椅背圓凳
  const stool = new THREE.Group();
  man.add(stool);
  const seat = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.19, 0.07, 28), cushion);
  seat.position.y = 0.43;
  stool.add(seat);
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.36, 10), metal);
  post.position.y = 0.22;
  stool.add(post);
  for (let k = 0; k < 5; k++) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.025, 0.26), metal);
    const a = k / 5 * Math.PI * 2;
    leg.position.set(Math.sin(a) * 0.13, 0.05, Math.cos(a) * 0.13);
    leg.rotation.y = a;
    stool.add(leg);
  }

  const hips = new THREE.Group();
  hips.position.y = 0.52;
  man.add(hips);
  const pelvis = new THREE.Mesh(new THREE.CapsuleGeometry(0.13, 0.08, 6, 16), pants);
  pelvis.scale.set(1.25, 0.8, 0.85);
  hips.add(pelvis);

  function limb(r, len, mat) {
    const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, Math.max(0.01, len - 2 * r), 6, 14), mat);
    m.userData.len = len;
    return m;
  }
  function place(mesh, a, b) {
    mesh.position.copy(a).add(b).multiplyScalar(0.5);
    mesh.quaternion.setFromUnitVectors(UP, b.clone().sub(a).normalize());
  }

  // 坐姿的腿：大腿往前平放、小腿垂直
  for (const s of [1, -1]) {
    const hipJ = V(0.1 * s, -0.01, 0), knee = V(0.12 * s, -0.03, 0.42), ankle = V(0.13 * s, -0.47, 0.45);
    const thigh = limb(0.078, hipJ.distanceTo(knee) + 0.12, pants); place(thigh, hipJ, knee); hips.add(thigh);
    const shin = limb(0.06, knee.distanceTo(ankle) + 0.08, pants); place(shin, knee, ankle); hips.add(shin);
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.07, 0.24), shoe);
    foot.position.set(0.13 * s, -0.48, 0.52);
    hips.add(foot);
  }

  const chest = new THREE.Group();
  chest.position.y = 0.12;
  hips.add(chest);
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.15, 0.24, 6, 16), shirt);
  torso.scale.set(1.3, 1, 0.78);
  torso.position.y = 0.2;
  chest.add(torso);
  const neck = limb(0.045, 0.1, skin);
  neck.position.y = 0.42;
  chest.add(neck);
  // 頭群組：轉動中心在脖子，頭髮、鼻子、頭帶跟著頭一起動
  const headG = new THREE.Group();
  headG.position.copy(NECK);
  chest.add(headG);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.11, 24, 18), skin);
  head.scale.set(0.92, 1.08, 1);
  head.position.y = 0.1;
  headG.add(head);
  const hair = new THREE.Mesh(new THREE.SphereGeometry(0.115, 24, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), pants);
  hair.position.y = 0.115;
  hair.rotation.x = -0.25;
  headG.add(hair);
  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.02, 8, 6), skin);
  nose.position.set(0, 0.1, 0.105);
  headG.add(nose);
  const band = new THREE.Mesh(new THREE.TorusGeometry(0.108, 0.012, 6, 32), shirt);
  band.rotation.x = Math.PI / 2 - 0.15;
  band.position.y = 0.15;
  headG.add(band);

  const arms = [1, -1].map(s => {
    const sh = V(0.2 * s, 0.33, 0);
    const shoulderBall = new THREE.Mesh(new THREE.SphereGeometry(0.07, 16, 12), shirt);
    shoulderBall.position.copy(sh);
    chest.add(shoulderBall);
    const upper = limb(0.058, 0.28, shirt);
    const fore = limb(0.048, 0.27, skin);
    const elbow = new THREE.Mesh(new THREE.SphereGeometry(0.05, 12, 10), joint);
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.05, 12, 10), skin);
    chest.add(upper, fore, elbow, hand);
    return { s, sh, upper, fore, elbow, hand };
  });

  // 健身環：放在骨盆群組（壓在大腿上的時候不會跟著上身動）
  const ringGroup = new THREE.Group();
  hips.add(ringGroup);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.26, 0.022, 10, 64),
    new THREE.MeshStandardMaterial({ color: 0x3a3f47, roughness: 0.4, metalness: 0.2 }));
  ring.scale.z = 1.8;
  ringGroup.add(ring);
  const glow = new THREE.Mesh(new THREE.TorusGeometry(0.26, 0.006, 6, 64),
    new THREE.MeshBasicMaterial({ color: 0x8ff5c8 }));
  glow.position.z = 0.035;
  ringGroup.add(glow);
  for (const s of [1, -1]) {
    const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.13, 16),
      new THREE.MeshStandardMaterial({ color: 0x1b1d22, roughness: 0.9 }));
    grip.position.x = 0.26 * s;
    ringGroup.add(grip);
  }

  const L1 = 0.28, L2 = 0.27;
  function solveArm(arm, target, poleIn) {
    const S = arm.sh;
    const toH = target.clone().sub(S);
    const d = Math.min(toH.length(), L1 + L2 - 0.002);
    const dir = toH.normalize();
    const a = (L1 * L1 + d * d - L2 * L2) / (2 * d);
    const h = Math.sqrt(Math.max(0, L1 * L1 - a * a));
    const pole = poleIn.clone().normalize();
    pole.sub(dir.clone().multiplyScalar(pole.dot(dir))).normalize();
    const E = S.clone().add(dir.clone().multiplyScalar(a)).add(pole.multiplyScalar(h));
    const W = S.clone().add(dir.multiplyScalar(d));
    place(arm.upper, S, E);
    place(arm.fore, E, W);
    arm.elbow.position.copy(E);
    arm.hand.position.copy(W);
    return W;
  }

  // 座標轉換：骨盆 ↔ 胸口
  const toChest = v => v.clone().sub(chest.position).applyQuaternion(chest.quaternion.clone().invert());
  const toHip = v => v.clone().applyQuaternion(chest.quaternion).add(chest.position);
  const inChest = t => (t.hip ? toChest(t.hip) : t.clone());

  // 輸出給人魚用的姿勢（都是胸口座標）
  const out = {
    L: V(0, 0, 0), R: V(0, 0, 0), poleL: V(1, 0, 0), poleR: V(-1, 0, 0),
    chestQ: new THREE.Quaternion(), headQ: new THREE.Quaternion(),
    ringPos: V(0, 0, 0), ringQ: new THREE.Quaternion(), ringScale: V(1, 1, 1),
  };

  function pose(p, s) {
    const P = move.pose(p, s);
    chest.rotation.set(...P.chest);
    chest.position.y = 0.12 + 0.012 * p;
    headG.rotation.set(...P.head);
    chest.updateMatrix();
    const tl = inChest(P.L), tr = inChest(P.R);
    const wl = solveArm(arms[0], tl, P.poleL);
    const wr = solveArm(arms[1], tr, P.poleR);
    // 環：沒指定位置就放在兩手中間，寬度跟著兩手距離
    const r = P.ring;
    const rc = r.at ? inChest(r.at) : wl.clone().add(wr).multiplyScalar(0.5);
    const rq = new THREE.Quaternion().setFromEuler(new THREE.Euler(...r.rot));
    if (r.at && r.at.hip) { ringGroup.position.copy(r.at.hip); ringGroup.quaternion.copy(rq); }
    else { ringGroup.position.copy(toHip(rc)); ringGroup.quaternion.copy(chest.quaternion).multiply(rq); }
    const sx = r.sx ?? (r.at ? 1 : wl.distanceTo(wr) / 0.52);
    ringGroup.scale.set(sx, r.sy ?? 1, 1);
    out.L.copy(wl); out.R.copy(wr); out.poleL.copy(P.poleL); out.poleR.copy(P.poleR);
    out.chestQ.copy(chest.quaternion); out.headQ.copy(headG.quaternion);
    out.ringPos.copy(rc);
    out.ringQ.copy(chest.quaternion).invert().multiply(ringGroup.quaternion);
    out.ringScale.copy(ringGroup.scale);
  }

  // 玩家姿勢（接健身環時用）：跟 out 同格式，另外存一份
  const outP = {};
  const copyOut = () => { for (const k in out) outP[k] = out[k].clone(); };

  // 狀態
  let move = MOVES.pulldown;
  let t = 0, done = 0, tdone = 0, active = false;
  // drive：接上健身環時由遊戲給 { p: 0~1 目前出力, done: 做完幾下, phase: 'rest'|'effort'|'settle' }
  // 有 drive 時：教練照節奏一直示範（給玩家參考）；次數、人魚、場景跟著玩家實際出力
  let drive = null;
  const state = { rep: 0, reps: move.reps, cue: '', phaseIndex: -1, move, p: 0, side: 1, done: 0, finished: false, holdSec: 0, pose: out, driven: false };

  function update(dt) {
    const [a, b, c, d] = move.tempo;
    const cycle = a + b + c + d;
    const useDrive = drive && move.type === 'str';
    if (useDrive) done = drive.done;
    const finished = done >= move.reps;
    if (active && (!finished || useDrive)) {
      t += dt;
      if (t >= cycle) { t -= cycle; tdone++; if (!useDrive) done++; }
    } else if (!active) { t = 0; tdone = 0; }
    let p, i;
    if (!active || (finished && !useDrive)) { p = 0.06 + 0.03 * Math.sin(performance.now() / 600); i = -1; t = 0; }
    else if (t < a) { p = ease(t / a); i = 0; }
    else if (t < a + b) { p = 1; i = 1; if (move.type === 'hold') state.holdSec += dt; }
    else if (t < a + b + c) { p = 1 - ease((t - a - b) / c); i = 2; }
    else { p = 0; i = 3; }
    if (finished && useDrive) { p = 0.06 + 0.03 * Math.sin(performance.now() / 600); i = -1; }
    if (drive && drive.fix != null) { p = drive.fix; i = 1; }   // 校正方向：教練停在指定姿勢
    const s = drive?.side || (move.sided && (useDrive ? tdone : done) % 2 ? -1 : 1);   // drive.side：校正時指定哪一側
    const ps = drive?.side || (move.sided && done % 2 ? -1 : 1);
    let pp = p;
    if (useDrive) {
      // 先算玩家的姿勢存起來，再算教練示範的姿勢（教練框畫的是後者）
      pp = active && !finished ? drive.p : 0.06;
      if (drive.fix != null) pp = drive.fix;
      else if (move.driveMap) pp = move.driveMap(pp);
      pose(pp, ps); copyOut();
      state.pose = outP;
    } else state.pose = out;
    pose(p, s);
    man.rotation.y = (move.view || 0) + Math.sin(performance.now() / 4000) * 0.08;
    state.rep = Math.min(done + 1, move.reps);
    state.reps = move.reps;
    state.done = done;
    state.finished = done >= move.reps;
    state.driven = useDrive;
    const side = useDrive ? ps : s;
    const sideTxt = move.sided ? (side > 0 ? '（左側）' : '（右側）') : '';
    if (!active) state.cue = '準備：坐在沒有椅背的椅子上，雙手拿好健身環';
    else if (state.finished) state.cue = '這組完成！';
    else if (useDrive) {
      // 提示跟著玩家：放鬆時告訴他怎麼做，用力時叫他停住，剛放開時提醒放鬆讓環回原位
      state.cue = drive.phase === 'effort' ? move.cues[1] : drive.phase === 'settle' ? '放鬆，讓環回到原位'
        : move.cueAt && i >= 0 ? move.cues[move.cueAt(p)] : move.cues[0] + sideTxt;
    } else if (move.cueAt && i >= 0) state.cue = move.cues[move.cueAt(p)];
    else state.cue = move.cues[i] + (i <= 1 ? sideTxt : '');
    state.phaseIndex = i;
    state.move = move;
    state.p = pp;
    state.side = side;
  }

  return {
    scene, camera, state, update,
    setActive(v) { active = v; },
    setDrive(d) { drive = d; },
    setMove(m) { move = m; t = 0; done = 0; tdone = 0; state.holdSec = 0; state.finished = false; state.done = 0; },
  };
}
