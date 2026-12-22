// Ringbound — The Sunken Atlantis（沉沒的亞特蘭提斯）
// 自由游：做強化動作往前衝、側線伸展轉彎、中下斜方上升、枕後伸展下潛（沒健身環用鍵盤）。
// 海裡散著 8 個任務點（不同深度），游到附近就跟著右下教練做那個動作；7 個都做完才打得開亞特蘭提斯之門。
// 場景全部程序化；人魚、鯊魚、魚目前是暫代模型，之後換成找到的素材。
// 網址參數：?view=1~8 直接到第 N 個任務；?low 低畫質；?manual 任務做完不自動離開；?simring 假出力（只給截圖測試）
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { createCoach, MOVES } from './coach.js';
import { createRing, drawForce, kgOf } from './ringinput.js';
import { createSteer, POSES } from './steer.js';
import { createSeaSound } from './seasound.js';

const Q = new URLSearchParams(location.search);
const LOW = Q.has('low');

// ---------- 亂數與雜訊 ----------
let seed = 7741;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const rr = (a, b) => a + (b - a) * rand();
const pick = a => a[Math.floor(rand() * a.length)];
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;
const PERM = new Uint8Array(512);
{ const p = [...Array(256).keys()]; for (let i = 255; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; } for (let i = 0; i < 512; i++) PERM[i] = p[i & 255]; }
function grad(h, x, y) { const g = h & 7; const u = g < 4 ? x : y, v = g < 4 ? y : x; return ((g & 1) ? -u : u) + ((g & 2) ? -2 * v : 2 * v); }
function noise2(x, y) {
  const X = Math.floor(x) & 255, Y = Math.floor(y) & 255;
  x -= Math.floor(x); y -= Math.floor(y);
  const u = x * x * x * (x * (x * 6 - 15) + 10), v = y * y * y * (y * (y * 6 - 15) + 10);
  const A = PERM[X] + Y, B = PERM[X + 1] + Y;
  return lerp(lerp(grad(PERM[A], x, y), grad(PERM[B], x - 1, y), u), lerp(grad(PERM[A + 1], x, y - 1), grad(PERM[B + 1], x - 1, y - 1), u), v) * 0.25;
}
const fbm = (x, y, o = 5) => { let s = 0, a = 1, f = 1, n = 0; for (let i = 0; i < o; i++) { s += a * noise2(x * f, y * f); n += a; a *= 0.5; f *= 2.03; } return s / n; };
const noise3 = (x, y, z) => noise2(x + z * 1.7, y - z * 1.3) * 0.6 + noise2(y * 1.3 + 5.2, z * 1.1 - x * 0.7) * 0.4;

// ---------- 路線、站點 ----------
const PATH_XZ = [[0, 25], [0, 0], [12, -35], [-6, -70], [-22, -105], [0, -140], [22, -170], [12, -205], [-8, -235], [0, -270], [0, -300]];
const flat = new THREE.CatmullRomCurve3(PATH_XZ.map(([x, z]) => new THREE.Vector3(x, 0, z)), false, 'catmullrom', 0.5);
const PS = flat.getSpacedPoints(500);
const END = PS[PS.length - 1], END_DIR = END.clone().sub(PS[PS.length - 8]).normalize();

// 一趟 8 段，沒有停下來的關卡：每做完一下動作，人魚就往前游一段，做完這段的次數剛好游到目標
// kind 決定目標的場景互動（fish/shark/current/temple/gate 是大場景，其他是小機關）
const STATIONS = [
  { name: '珊瑚花園', kind: 'fish', hint: '靠近魚群了！每拉一下環網，就撈到一隻小魚', goal: '把環網往下拉，撈起魚群', move: 'pulldown' },
  { name: '海帶迴廊', kind: 'lantern', hint: '海帶擋住路，每往前推一下，就穿過一段海帶', goal: '往前推開海帶，游向海燈', move: 'worm' },
  { name: '氣泡泉', kind: 'geyser', hint: '腳下有機關，每壓一下，氣泡柱就噴一次', goal: '往下壓機關，噴出氣泡柱', move: 'press' },
  { name: '鯊影巡游', kind: 'shark', hint: '鯊魚在身邊繞圈，環撐得越高越大，牠就游得越遠', goal: '鯊魚靠近了！手舉高、把環撐大，嚇退牠', move: 'trap' },
  { name: '巨蚌之床', kind: 'clam', hint: '蚌殼裡有大珍珠，每往外撐一下，殼就開大一點', goal: '手在環裡往外撐，撬開大蚌殼', move: 'rotator' },
  { name: '沉沒神殿', kind: 'temple', hint: '游到神殿金環旁了：側彎停住，左右輪流', goal: '在神殿金環旁做側線伸展', move: 'lateral' },
  { name: '亂流峽谷', kind: 'current', hint: '水母的光在頭頂，仰頭停住，就不會被亂流沖走', goal: '亂流來襲！穩住環，仰頭追著水母的光', move: 'scm' },
  { name: '亞特蘭提斯之門', kind: 'gate', hint: '城門就在前面，挺胸停住，門會慢慢打開', goal: '挺胸抬頭，看城門打開', move: 'chestOpen' },
];
STATIONS.forEach((s, i) => { s.u = (i + 1) / STATIONS.length * 0.95; s.set = ['fish', 'shark', 'current', 'temple', 'gate'].includes(s.kind); });
const ST = k => STATIONS.find(s => s.kind === k);
for (const s of STATIONS) { s.p = flat.getPointAt(s.u); s.t = flat.getTangentAt(s.u); s.r = new THREE.Vector3(-s.t.z, 0, s.t.x); }

// 距離場
const DF_N = 300, DF_X = -320, DF_Z = -520, DF_S = 640, DF_D = DF_S / (DF_N - 1), DF = new Float32Array(DF_N * DF_N);
for (let j = 0; j < DF_N; j++) for (let i = 0; i < DF_N; i++) {
  const x = DF_X + i * DF_D, z = DF_Z + j * DF_D; let m = 1e9;
  for (let k = 0; k < PS.length; k += 2) { const d = (PS[k].x - x) ** 2 + (PS[k].z - z) ** 2; if (d < m) m = d; }
  DF[j * DF_N + i] = Math.sqrt(m);
}
function distPath(x, z) {
  const fx = Math.min(DF_N - 1.001, Math.max(0, (x - DF_X) / DF_D)), fz = Math.min(DF_N - 1.001, Math.max(0, (z - DF_Z) / DF_D));
  const i = Math.floor(fx), j = Math.floor(fz), a = fx - i, b = fz - j;
  return lerp(lerp(DF[j * DF_N + i], DF[j * DF_N + i + 1], a), lerp(DF[(j + 1) * DF_N + i], DF[(j + 1) * DF_N + i + 1], a), b);
}
// ---------- 海溝（支線，可以不去） ----------
// 從第 3、4 個任務中間的路線旁邊岔出去，往外 120 公尺、一路往下到水深 90 公尺左右；越深越暗，裡面是會發光的生物和水晶。
// a：入口（離路線 24 公尺）、dir：往裡面的方向、len：長度。海溝不是直的，左右蛇行 7 公尺。
const TR = (() => {
  const u = 0.415, p = flat.getPointAt(u), t = flat.getTangentAt(u), r = new THREE.Vector3(-t.z, 0, t.x); if (r.x > 0) r.negate();
  return { a: p.clone().addScaledVector(r, 24), dir: r, len: 120, t: 0, al: 0, IN: 7, OUT: 17, W: 11, seen: false, found: false, m: 0 };   // m：seabed() 最後算的那一點有多「在海溝裡」（0 外面 ~ 1 溝底）
})();
const trenchWig = al => Math.sin(al * 0.07) * 7 * smooth(0, 25, al);
// 到海溝中線的水平距離；順便記下 TR.al（沿著海溝走了幾公尺）、TR.t（0 入口 ~ 1 最裡面）
function trenchD(x, z) {
  const rx = x - TR.a.x, rz = z - TR.a.z, al = rx * TR.dir.x + rz * TR.dir.z, c = Math.min(TR.len, Math.max(0, al));
  TR.al = c; TR.t = c / TR.len;
  return Math.hypot(-rx * TR.dir.z + rz * TR.dir.x - trenchWig(c), al - c);
}
const trenchPoint = (al, side = 0) => { const w = side + trenchWig(Math.min(TR.len, Math.max(0, al))), x = TR.a.x + TR.dir.x * al - TR.dir.z * w, z = TR.a.z + TR.dir.z * al + TR.dir.x * w; return new THREE.Vector3(x, 0, z); };
const trenchFloor = t => lerp(-4, -55, smooth(0, 0.55, t));
const CANYON = ST('current');
function seabed(x, z) {
  const d = distPath(x, z);
  const beyond = (x - END.x) * END_DIR.x + (z - END.z) * END_DIR.z;
  let h = fbm(x * 0.006, z * 0.006, 3) * 6;                          // 大起伏
  h += (fbm(x * 0.09, z * 0.09, 2)) * 0.6;                            // 沙丘
  let walls = (fbm(x * 0.02 + 4, z * 0.02, 4) * 0.5 + 0.5) * 14 + Math.max(0, d - 26) * 0.35;
  // 峽谷站：兩側高牆
  const cd = Math.hypot(x - CANYON.p.x, z - CANYON.p.z);
  walls += (1 - smooth(20, 60, cd)) * smooth(7, 14, d) * 22;
  walls *= 1 - smooth(0, 40, beyond);
  h += walls * smooth(8, 30, d) * (0.6 + 0.4 * smooth(-0.2, 0.4, fbm(x * 0.03, z * 0.03, 3)));
  // 終點之後：往下開成大盆地，城市在裡面
  h -= smooth(10, 60, beyond) * 18;
  // 海溝：中線 7 公尺內是溝底，往外到 17 公尺是陡壁
  // 岩壁不是平滑的斜坡：邊緣用雜訊推進推出（凸出的岩脊、凹進去的裂縫），高度再切成一階一階的岩層
  const td = trenchD(x, z); TR.m = 0;
  if (td < TR.OUT + 4) {
    const tn = td + fbm(x * 0.13, z * 0.13, 3) * 3.2 + fbm(x * 0.5, z * 0.5, 2) * 0.5;
    let m = 1 - smooth(TR.IN, TR.OUT, tn);
    if (m > 0) {
      const st = m * 6 + fbm(x * 0.05 + 9, z * 0.05, 2) * 0.9, fl = Math.floor(st);
      m = Math.min(1, Math.max(0, lerp(m, (fl + smooth(0.3, 0.7, st - fl)) / 6, 0.7 * smooth(0.05, 0.2, TR.t))));
      h = lerp(h, trenchFloor(TR.t) + fbm(x * 0.08, z * 0.08, 2) * 1.3 + fbm(x * 0.35, z * 0.35, 2) * 0.35, m); TR.m = m;
    }
  }
  return h;
}
const ROUTE_H = 4.2;
const curve = new THREE.CatmullRomCurve3(flat.getSpacedPoints(140).map(p => {
  let m = -1e9; for (let k = -2; k <= 2; k++) for (let l = -2; l <= 2; l++) m = Math.max(m, seabed(p.x + k * 2, p.z + l * 2));
  return new THREE.Vector3(p.x, m + ROUTE_H, p.z);
}), false, 'catmullrom', 0.5);
// 高度再平滑一次，游起來不會一上一下
{ const pts = curve.points; for (let it = 0; it < 4; it++) for (let i = 1; i < pts.length - 1; i++) pts[i].y = Math.max(pts[i].y, (pts[i - 1].y + pts[i + 1].y) / 2 * 0.6 + pts[i].y * 0.4); }
for (const s of STATIONS) s.p.y = seabed(s.p.x, s.p.z);

// ---------- 渲染器 ----------
const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, LOW ? 1 : 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.15;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const FOG = new THREE.Color('#0f5468');
scene.fog = new THREE.FogExp2(FOG, 0.026);
scene.background = FOG;
const camera = new THREE.PerspectiveCamera(58, innerWidth / innerHeight, 0.1, 600);
const SURF = 34; // 水面高度

// 背景漸層（上亮下暗，水平線＝霧色）
scene.add(new THREE.Mesh(new THREE.SphereGeometry(500, 32, 16), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false,
  uniforms: { uFog: { value: FOG }, uTop: { value: new THREE.Color('#4fb7cf') }, uDeep: { value: new THREE.Color('#02121b') } },
  vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
  fragmentShader: 'uniform vec3 uFog, uTop, uDeep; varying vec3 vD; void main(){ float y = vD.y; vec3 c = y > 0. ? mix(uFog, uTop, pow(y, .8)) : mix(uFog, uDeep, pow(-y, .6)); gl_FragColor = vec4(c, 1.); }',
})));

const LIGHT_DIR = new THREE.Vector3(0.25, 1, -0.35).normalize();
const sun = new THREE.DirectionalLight(0xcff6ff, 2.6);
sun.castShadow = true; sun.shadow.mapSize.set(LOW ? 1024 : 2048, LOW ? 1024 : 2048);
Object.assign(sun.shadow.camera, { left: -40, right: 40, top: 40, bottom: -40, near: 1, far: 200 });
sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.05;
scene.add(sun, sun.target);
const hemi = new THREE.HemisphereLight(0x7fd8ea, 0x0b2630, 1.6); scene.add(hemi);
const FOG0 = FOG.clone(), FOG_DEEP = new THREE.Color('#020b16');   // 潛進海溝時霧色往這個深藍黑靠

// ---------- 共用 shader 片段 ----------
// uHero、uHeroB：人魚身體的頭端和尾端（海帶擋到她時淡掉；海帶、海扇、海葵、珊瑚被她游過時往兩邊撥開）
const U = { uTime: { value: 0 }, uHero: { value: new THREE.Vector3() }, uHeroB: { value: new THREE.Vector3() } };
const GLSL_NOISE = `
float h21(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
float vnoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(h21(i),h21(i+vec2(1,0)),f.x), mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x), f.y); }
float caust(vec2 uv, float time){
  vec2 p = mod(uv*6.28318, 6.28318) - 250.0; vec2 i = p; float c = 1.0; float inten = .005;
  for (int n = 0; n < 4; n++) { float t = time * (1.0 - (3.5 / float(n+1)));
    i = p + vec2(cos(t - i.x) + sin(t + i.y), sin(t - i.y) + cos(t + i.x));
    c += 1.0/length(vec2(p.x / (sin(i.x+t)/inten), p.y / (cos(i.y+t)/inten))); }
  c /= 4.0; c = 1.17-pow(c, 1.4); return pow(abs(c), 8.0); }`;
// 水面光紋＋藻類：照在朝上的面，越深越淡
// tri：三向投影貼圖（沒有 uv 的網格，例如程序化石頭），用世界座標貼，triScale = 每公尺幾次
// part：被人魚撥開的幅度（公尺，0 = 不動）；partH：離根部多高以上才會動（模型自己的座標）
function seaMat(mat, { caustic = 1, algae = 0, algaeCol = '#2f6b4f', sway = 0, tri = null, triScale = 0.5, triMask = false, part = 0, partH = 0.5 } = {}) {
  mat.onBeforeCompile = sh => {
    sh.uniforms.uTime = U.uTime; sh.uniforms.uHero = U.uHero; sh.uniforms.uHeroB = U.uHeroB;
    sh.uniforms.uAlgae = { value: new THREE.Color(algaeCol) };
    if (tri) sh.uniforms.uTri = { value: tri };
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime; uniform vec3 uHero; uniform vec3 uHeroB; varying vec3 vWP; varying vec3 vWN;' + (triMask ? 'attribute float triK; varying float vTriK;' : ''))
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        ${sway ? `vec3 ip0 = vec3(0.);
        #ifdef USE_INSTANCING
          ip0 = instanceMatrix[3].xyz;
        #endif
        float hh = max(position.y, 0.0);
        transformed.x += sin(uTime*0.9 + ip0.x*0.3 + position.y*0.35) * hh * ${sway.toFixed(4)};
        transformed.z += cos(uTime*0.7 + ip0.z*0.3 + position.y*0.3) * hh * ${(sway * 0.6).toFixed(4)};` : ''}
        ${part ? `{ vec4 pw = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          pw = instanceMatrix * pw;
        #endif
        pw = modelMatrix * pw;
        vec3 hab = uHeroB - uHero; float ht = clamp(dot(pw.xyz - uHero, hab) / max(dot(hab, hab), 1e-4), 0., 1.);
        vec3 hdv = pw.xyz - (uHero + hab * ht);
        float pk = (1. - smoothstep(0.4, 2.0, length(hdv))) * smoothstep(0.0, ${partH.toFixed(2)}, position.y) * ${part.toFixed(2)};
        vec2 pdir = normalize(hdv.xz + vec2(1e-4)); vec3 poff = vec3(pdir.x, 0., pdir.y) * pk;
        #ifdef USE_INSTANCING
          poff = inverse(mat3(instanceMatrix)) * poff;
        #endif
        transformed += poff; }` : ''}`)
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
        vec4 wpm = vec4(transformed,1.0); vec3 wn = objectNormal;
        #ifdef USE_INSTANCING
          wpm = instanceMatrix * wpm; wn = mat3(instanceMatrix) * wn;
        #endif
        vWP = (modelMatrix * wpm).xyz; vWN = normalize(mat3(modelMatrix) * wn);${triMask ? ' vTriK = triK;' : ''}`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uTime; uniform vec3 uAlgae; varying vec3 vWP; varying vec3 vWN;' + (tri ? 'uniform sampler2D uTri;' : '') + (triMask ? 'varying float vTriK;' : '') + GLSL_NOISE)
      .replace('#include <color_fragment>', `#include <color_fragment>
        ${tri ? `vec3 bw = pow(abs(vWN), vec3(4.)); bw /= dot(bw, vec3(1.));
        vec3 tx = texture2D(uTri, vWP.zy*${triScale.toFixed(3)}).rgb*bw.x + texture2D(uTri, vWP.xz*${triScale.toFixed(3)}).rgb*bw.y + texture2D(uTri, vWP.xy*${triScale.toFixed(3)}).rgb*bw.z;
        diffuseColor.rgb = ${triMask ? 'mix(diffuseColor.rgb, tx * (0.55 + diffuseColor.rgb * 0.9), vTriK)' : 'tx * (0.55 + diffuseColor.rgb * 0.9)'};` : ''}
        ${algae ? `float an = vnoise(vWP.xz*0.7 + vWP.y*0.4)*0.6 + vnoise(vWP.xz*2.9)*0.4;
        float alg = smoothstep(0.3, 0.85, vWN.y*0.7 + an*0.6 - 0.15) * ${algae.toFixed(2)};
        diffuseColor.rgb = mix(diffuseColor.rgb, uAlgae*(0.7+an*0.6), alg);` : ''}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        ${caustic ? `float up = clamp(vWN.y*0.8 + 0.2, 0., 1.);
        float depthFade = smoothstep(-30., 10., vWP.y);
        float cs = caust(vWP.xz*0.045 + vWP.y*0.01, uTime*0.35) + caust(vWP.xz*0.07 + 3.1, uTime*0.27)*0.6;
        totalEmissiveRadiance += diffuseColor.rgb * vec3(0.75, 0.95, 1.0) * cs * up * depthFade * ${(caustic * 1.6).toFixed(2)};` : ''}`);
  };
  return mat;
}
function canvasTex(size, draw, rep = 1, srgb = true) {
  const c = document.createElement('canvas'); c.width = c.height = size; draw(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rep, rep);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
}
// 沙地：細顆粒＋水流紋
const SAND = canvasTex(512, (g, s) => {
  g.fillStyle = '#b9a47c'; g.fillRect(0, 0, s, s);
  for (let i = 0; i < 26000; i++) { const v = rr(150, 225); g.fillStyle = `rgba(${v},${v - 14},${v - 40},${rr(0.15, 0.4)})`; g.fillRect(rand() * s, rand() * s, rr(1, 2.5), rr(1, 2.5)); }
}, 40);
const RIPPLE = canvasTex(512, (g, s) => {
  g.fillStyle = '#808080'; g.fillRect(0, 0, s, s);
  for (let y = 0; y < s; y += 2) for (let x = 0; x < s; x += 2) {
    const n = Math.sin((x * 0.06 + Math.sin(y * 0.021) * 3 + noise2(x * 0.01, y * 0.01) * 4) * 2) * 0.5 + 0.5;
    const v = Math.floor(90 + n * 90 + rr(-10, 10)); g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(x, y, 2, 2);
  }
}, 30, false);
const STONE = canvasTex(512, (g, s) => {
  g.fillStyle = '#cfc8b8'; g.fillRect(0, 0, s, s);
  for (let i = 0; i < 9000; i++) { const v = rr(150, 220); g.fillStyle = `rgba(${v},${v - 4},${v - 14},0.25)`; g.fillRect(rand() * s, rand() * s, rr(1, 4), rr(1, 4)); }
  g.strokeStyle = 'rgba(50,60,60,0.5)'; g.lineWidth = 3;
  for (let r = 0; r < 6; r++) { const y = r * s / 6; g.beginPath(); g.moveTo(0, y); g.lineTo(s, y); g.stroke(); let x = (r % 2) * 40 + rr(0, 30); while (x < s) { g.beginPath(); g.moveTo(x, y); g.lineTo(x + rr(-3, 3), y + s / 6); g.stroke(); x += rr(70, 140); } }
});

const marble = seaMat(new THREE.MeshStandardMaterial({ map: STONE, color: 0xe6e1d6, roughness: 0.75 }), { algae: 0.9, algaeCol: '#3e6e55' });
// 石頭：Codex 畫的礁岩貼圖（textures/rock_albedo.jpg）三向投影貼上去；載不到就換成白圖（等於只剩原本的頂點色）
const ROCK_TEX = new THREE.TextureLoader().load('textures/rock_albedo.jpg', undefined, undefined, () => {
  const c = document.createElement('canvas'); c.width = c.height = 4; const g = c.getContext('2d'); g.fillStyle = '#9a9a9a'; g.fillRect(0, 0, 4, 4);
  ROCK_TEX.image = c; ROCK_TEX.needsUpdate = true;
});
ROCK_TEX.wrapS = ROCK_TEX.wrapT = THREE.RepeatWrapping; ROCK_TEX.colorSpace = THREE.SRGBColorSpace; ROCK_TEX.anisotropy = 8;
const rockMat = seaMat(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }), { algae: 0.45, algaeCol: '#41594a', tri: ROCK_TEX, triScale: 0.35 });
const gold = new THREE.MeshStandardMaterial({ color: 0xd9a441, metalness: 0.9, roughness: 0.3, emissive: 0x3a2400 });
const GLOWS = [], ANIM = [];
// 碰撞用：人魚不能穿過的東西。rocks = 石頭（每顆當成一個歪的橢球）；solids = 石柱、牆、神殿基座這些用 add() 放的建築
// custom = 形狀特別的：水晶（球）、神殿圓頂（球）、沉船（膠囊）、城門石環（甜甜圈，中間可以穿過去）
const OBST = { rocks: [], solids: [], custom: [] }, SOLID_MESHES = [];
const _ob = new THREE.Vector3(), _oc = new THREE.Vector3();
const pushFrom = (p, c, lim) => { const d = p.distanceTo(c); if (d < lim && d > 1e-4) p.sub(c).multiplyScalar(lim / d).add(c); };
const pushSphere = (c, r, minY = -1e9) => p => { if (p.y >= minY) pushFrom(p, c, r + HERO_R); };
const pushCapsule = (a, b, r) => p => { const ab = _ob.copy(b).sub(a), t = Math.min(1, Math.max(0, _oc.copy(p).sub(a).dot(ab) / ab.lengthSq())); pushFrom(p, _oc.copy(a).addScaledVector(ab, t), r + HERO_R); };
// 甜甜圈：c 中心、n 環面的法線（單位向量）、R 環的半徑、r 管子粗細
const pushTorus = (c, n, R, r) => p => { const q = _ob.copy(p).sub(c), al = q.dot(n); q.addScaledVector(n, -al); const rad = q.length(); if (rad < 1e-4) return; pushFrom(p, _oc.copy(c).addScaledVector(q, R / rad), r + HERO_R); };

// ---------- 海床 ----------
function buildSeabed() {
  const seg = LOW ? 220 : 320;
  const g = new THREE.PlaneGeometry(800, 800, seg, seg); g.rotateX(-Math.PI / 2); g.translate(0, 0, -150);
  const p = g.attributes.position;
  // 海溝那一塊由 buildTrench() 的細網格負責（這裡 2.5 公尺一格，岩壁會糊成一片斜坡），這張的頂點往下藏起來
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i); p.setY(i, seabed(x, z) - 60 * (1 - smooth(TR.OUT + 2.5, TR.OUT + 4.5, trenchD(x, z)))); }
  g.computeVertexNormals();
  const n = g.attributes.normal, col = new Float32Array(p.count * 3), c = new THREE.Color();
  const sand = new THREE.Color('#ffffff'), dark = new THREE.Color('#8f8a78'), rock = new THREE.Color('#6d7268');
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i), ny = n.getY(i);
    const k = fbm(x * 0.05, z * 0.05, 3) * 0.5 + 0.5;
    c.copy(sand).lerp(dark, smooth(0.45, 0.8, k) * 0.5).lerp(rock, smooth(0.85, 0.6, ny));
    col.set([c.r, c.g, c.b], i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const m = new THREE.Mesh(g, seaMat(new THREE.MeshStandardMaterial({ map: SAND, vertexColors: true, bumpMap: RIPPLE, bumpScale: 1.2, roughness: 1 }), { caustic: 1.1 }));
  m.receiveShadow = true; scene.add(m);
}

// ---------- 幾何工具 ----------
function taperedTube(points, r0, r1, radial = 7, seg = 10) {
  const cv = new THREE.CatmullRomCurve3(points), g = new THREE.TubeGeometry(cv, seg, 1, radial, false);
  const p = g.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i <= seg; i++) { const t = i / seg, ctr = cv.getPointAt(t), r = lerp(r0, r1, t); for (let j = 0; j <= radial; j++) { const k = i * (radial + 1) + j; v.fromBufferAttribute(p, k).sub(ctr).multiplyScalar(r).add(ctr); p.setXYZ(k, v.x, v.y, v.z); } }
  g.computeVertexNormals(); return g;
}
function withColor(g, fn) {
  g = g.index ? g.toNonIndexed() : g;
  if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  const p = g.attributes.position, col = new Float32Array(p.count * 3), c = new THREE.Color();
  for (let i = 0; i < p.count; i++) { fn(c, p.getX(i), p.getY(i), p.getZ(i)); col.set([c.r, c.g, c.b], i * 3); }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3)); return g;
}
function makeRock(sd) {
  let g = new THREE.IcosahedronGeometry(1, 4); g.deleteAttribute('uv'); g.deleteAttribute('normal'); g = mergeVertices(g);
  const p = g.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const k = 1 + 0.38 * noise3(v.x * 1.1 + sd, v.y * 1.1, v.z * 1.1 - sd) + 0.12 * noise3(v.x * 3.5, v.y * 3.5 + sd, v.z * 3.5) + 0.04 * noise3(v.x * 9, v.y * 9, v.z * 9 + sd);
    v.multiplyScalar(k); if (v.y < -0.25) v.y = -0.25 + (v.y + 0.25) * 0.3; p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  const col = new Float32Array(p.count * 3), c = new THREE.Color();
  for (let i = 0; i < p.count; i++) { const n = noise3(p.getX(i) * 2, p.getY(i) * 2, p.getZ(i) * 2 + sd) * 0.5 + 0.5; c.set('#8b8a80').lerp(new THREE.Color('#5d6460'), n).lerp(new THREE.Color('#a29277'), smooth(0.7, 1, n) * 0.5); col.set([c.r, c.g, c.b], i * 3); }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
function scatterRocks() {
  const geos = [makeRock(2), makeRock(9), makeRock(17)], lists = [[], [], []];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
  for (let i = 0; i < 520; i++) {
    const st = pick(PS), a = rand() * 6.28, d = rr(4, 60), x = st.x + Math.cos(a) * d, z = st.z + Math.sin(a) * d;
    const dp = distPath(x, z); if (dp < 3.5) continue;
    const big = rand() < 0.18 && dp > 14, sc = big ? rr(2.5, 6) : rr(0.3, 1.3);
    m.compose(p.set(x, seabed(x, z) - sc * 0.15, z), q.setFromEuler(new THREE.Euler(rr(-0.3, 0.3), rand() * 6.28, rr(-0.3, 0.3))), s.set(sc * rr(0.8, 1.5), sc * rr(0.5, 1), sc * rr(0.8, 1.5)));
    lists[i % 3].push(m.clone());
    OBST.rocks.push({ m: m.clone(), inv: m.clone().invert(), c: p.clone(), R: Math.max(s.x, s.y, s.z) * 1.5, s: (s.x + s.y + s.z) / 3 });
  }
  lists.forEach((l, i) => { const im = new THREE.InstancedMesh(geos[i], rockMat, l.length); l.forEach((mm, k) => im.setMatrixAt(k, mm)); im.castShadow = im.receiveShadow = true; scene.add(im); });
}

// ---------- 海帶、珊瑚、海葵 ----------
// 海帶：一根細莖＋沿莖交錯長出的葉片（葉片用 Codex 畫的 textures/kelp_blade.png，透明背景）。
// 不用半透明排序，改 alphaTest；鏡頭靠近 1.5~4.5 公尺內的海帶用網點慢慢淡掉，不會整片綠擋住畫面
async function kelp() {
  const groves = Array.from({ length: 22 }, () => { const st = pick(PS), a = rand() * 6.28, d = rr(10, 40); return [st.x + Math.cos(a) * d, st.z + Math.sin(a) * d]; });
  const N = LOW ? 700 : 1500, spots = [];
  for (let tries = 0; spots.length < N && tries < N * 5; tries++) {
    const [gx, gz] = pick(groves), x = gx + rr(-9, 9), z = gz + rr(-9, 9);
    if (distPath(x, z) < 7.5) continue;
    spots.push([x, z, rand() * 6.28, rr(0.7, 1.3), rr(6, 16)]);
  }
  const blade = await tex('textures/kelp_blade.png');
  if (!blade) return kelpOld(spots);
  const parts = [];
  // 以一株 10 公尺高的海帶建模（單位公尺），每株用等比例縮放 0.6~1.6 倍，葉片才不會被拉歪
  const KH = 10;
  // 莖：細長的十字片（從哪個角度看都有寬度），貼圖用葉片底部的莖那一小塊
  for (const ry of [0, Math.PI / 2]) {
    const st = new THREE.PlaneGeometry(0.06, KH, 1, 16).translate(0, KH / 2, 0).rotateY(ry), uv = st.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.48 + uv.getX(i) * 0.04, uv.getY(i) * 0.05);
    parts.push(st);
  }
  // 葉片：沿莖交錯（黃金角轉一圈），往上斜長，長 1.1 公尺
  const NB = 11, BL = 1.1, BW = 0.42;
  for (let b = 0; b < NB; b++) {
    const y = 0.9 + b / NB * (KH - 1.6), side = b % 2 ? 1 : -1;
    const bl = new THREE.PlaneGeometry(BW, BL, 1, 4).translate(0, BL / 2, 0);
    const pp = bl.attributes.position;
    for (let i = 0; i < pp.count; i++) { const t = pp.getY(i) / BL; pp.setZ(i, Math.sin(t * Math.PI) * 0.12 * side); }   // 葉片微彎
    bl.rotateZ(-side * 0.5).rotateY(b * 2.39).translate(0, y, 0);
    parts.push(bl);
  }
  const tip = new THREE.PlaneGeometry(BW, BL * 1.1, 1, 4).translate(0, KH - 0.3 + BL * 0.55, 0); parts.push(tip, tip.clone().rotateY(Math.PI / 2));
  const g = mergeGeometries(parts.map(p => p.toNonIndexed()));
  g.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ map: blade, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.55, emissive: 0x1a2a08, emissiveIntensity: 0.6 });
  mat.onBeforeCompile = sh => {
    sh.uniforms.uTime = U.uTime; sh.uniforms.uHero = U.uHero; sh.uniforms.uHeroB = U.uHeroB;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime; uniform vec3 uHero; uniform vec3 uHeroB; varying vec3 vKW;').replace('#include <begin_vertex>', `#include <begin_vertex>
      vec3 ip = instanceMatrix[3].xyz; float y = position.y / ${KH.toFixed(1)};
      transformed.x += (sin(uTime*0.6 + ip.x*0.2 + y*2.5)*0.35 + sin(uTime*1.1 + ip.z*0.3 + y*4.0)*0.12) * y * y * 1.3;
      transformed.z += cos(uTime*0.5 + ip.z*0.2 + y*2.0) * 0.25 * y * y * 1.3;
      // 被人魚撥開：離人魚身體（頭到尾這一段）2.6 公尺內的葉片往外推，根部不動
      vec3 pw = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
      vec3 hab = uHeroB - uHero; float ht = clamp(dot(pw - uHero, hab) / max(dot(hab, hab), 1e-4), 0., 1.);
      vec3 hdv = pw - (uHero + hab * ht);
      float pk = (1. - smoothstep(0.5, 2.6, length(hdv))) * smoothstep(0.0, 0.1, y);
      vec2 pdir = normalize(hdv.xz + vec2(1e-4));
      transformed += inverse(mat3(instanceMatrix)) * vec3(pdir.x, 0., pdir.y) * pk * 1.5;
      vKW = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vKW; uniform vec3 uHero;').replace('#include <alphatest_fragment>', `#include <alphatest_fragment>
      float kd = distance(vKW, cameraPosition);
      float keep = smoothstep(1.5, 4.5, kd);
      // 鏡頭到人魚這條線上、靠鏡頭這一段的海帶也淡掉（游進海帶叢時才看得到人魚）；人魚身邊的不淡，看得到被撥開
      vec3 ch = uHero - cameraPosition; float hl = max(length(ch), 0.001); vec3 hd = ch / hl;
      float tpr = dot(vKW - cameraPosition, hd);
      if (tpr < hl - 1.2) keep = min(keep, smoothstep(0.9, 2.4, length(vKW - cameraPosition - hd * tpr)));
      if (keep < 1.0 && fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) > keep) discard;`);
  };
  const im = new THREE.InstancedMesh(g, mat, spots.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), pp = new THREE.Vector3();
  spots.forEach(([x, z, ry, w, h], k) => { m.compose(pp.set(x, seabed(x, z) - 0.2, z), q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), ry), s.setScalar(h / KH * w)); im.setMatrixAt(k, m); });
  scene.add(im);
}
// 舊版海帶（扁平長條，貼圖載不到時用）
function kelpOld(spots) {
  const H = 1, g = new THREE.PlaneGeometry(0.7, H, 1, 24); g.translate(0, H / 2, 0);
  { const p = g.attributes.position; for (let i = 0; i < p.count; i++) { const y = p.getY(i); p.setX(i, p.getX(i) * (0.6 + 0.4 * Math.sin(y * 9)) ); p.setZ(i, Math.sin(y * 14) * 0.08); } g.computeVertexNormals(); }
  const col = [], p = g.attributes.position; for (let i = 0; i < p.count; i++) { const y = p.getY(i); col.push(lerp(0.28, 0.75, y), lerp(0.34, 0.62, y), lerp(0.12, 0.2, y)); }
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.6, transparent: true, opacity: 0.92, emissive: 0x0d1a05 });
  mat.onBeforeCompile = sh => {
    sh.uniforms.uTime = U.uTime;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;').replace('#include <begin_vertex>', `#include <begin_vertex>
      vec3 ip = instanceMatrix[3].xyz; float y = position.y;
      transformed.x += (sin(uTime*0.6 + ip.x*0.2 + y*2.5)*0.35 + sin(uTime*1.1 + ip.z*0.3 + y*4.0)*0.12) * y * y;
      transformed.z += cos(uTime*0.5 + ip.z*0.2 + y*2.0) * 0.25 * y * y;`);
  };
  const im = new THREE.InstancedMesh(g, mat, spots.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), pp = new THREE.Vector3();
  spots.forEach(([x, z, ry, w, h], k) => { m.compose(pp.set(x, seabed(x, z) - 0.2, z), q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), ry), s.set(w, h, 1)); im.setMatrixAt(k, m); });
  scene.add(im);
}
// Codex 用 Blender 建的礁石模型（models/reef/reef.glb，產生程式 make_reef.py）：分枝／腦／桌形珊瑚、管狀海綿、海葵、巨蚌上下殼。
// 載不到就用下面程序化的版本；?procreef 強制用舊版
const REEF = Q.has('procreef') ? Promise.resolve(null) : new GLTFLoader().loadAsync('models/reef/reef.glb').then(gl => {
  const m = {}; gl.scene.updateMatrixWorld(true);
  gl.scene.traverse(o => { if (o.isMesh) m[o.name] = o; });
  return m;
}).catch(e => { console.warn('reef.glb 載入失敗，用程序化珊瑚', e); return null; });
const TEX = new THREE.TextureLoader();
const tex = (url, srgb = true) => new Promise(res => TEX.load(url, t => { if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; res(t); }, undefined, () => res(null)));
const CORAL_COLS = ['#ff7a8a', '#ff9f5a', '#c77dff', '#ffd166', '#f25f8a', '#7ae0c8'];
function coralGeos() {
  const out = [];
  // 分枝珊瑚
  for (let v = 0; v < 3; v++) {
    const parts = [], base = new THREE.Color(pick(CORAL_COLS));
    const grow = (o, dir, len, r, depth) => {
      const e = o.clone().add(dir.clone().multiplyScalar(len));
      parts.push(taperedTube([o, o.clone().lerp(e, 0.5).add(new THREE.Vector3(rr(-0.05, 0.05), 0, rr(-0.05, 0.05))), e], r, r * 0.7, 6, 4));
      if (depth < 3) for (let b = 0; b < 2 + (rand() < 0.5); b++) { const d2 = dir.clone().add(new THREE.Vector3(rr(-0.7, 0.7), rr(0.1, 0.5), rr(-0.7, 0.7))).normalize(); grow(e, d2, len * 0.75, r * 0.7, depth + 1); }
      else parts.push(new THREE.SphereGeometry(r * 1.1, 6, 4).translate(e.x, e.y, e.z));
    };
    grow(new THREE.Vector3(), new THREE.Vector3(0, 1, 0), 0.45, 0.07, 0);
    out.push(mergeGeometries(parts.map(g => withColor(g, (c, x, y) => c.copy(base).multiplyScalar(0.6 + 0.6 * smooth(0, 1.3, y)).lerp(new THREE.Color('#fff2e0'), smooth(1.0, 1.6, y) * 0.4)))));
  }
  // 腦珊瑚
  {
    let g = new THREE.SphereGeometry(0.6, 48, 24, 0, Math.PI * 2, 0, Math.PI * 0.55); const p = g.attributes.position, v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); const r = 1 + 0.06 * Math.sin(noise3(v.x * 4, v.y * 4, v.z * 4) * 30); v.multiplyScalar(r); p.setXYZ(i, v.x, v.y, v.z); }
    g.computeVertexNormals();
    const base = new THREE.Color('#d9b26a');
    out.push(withColor(g, (c, x, y, z) => c.copy(base).multiplyScalar(0.75 + 0.35 * (Math.sin(noise3(x * 4 / 0.6, y * 4 / 0.6, z * 4 / 0.6) * 30) * 0.5 + 0.5))));
  }
  // 桌形珊瑚
  {
    const g1 = new THREE.CylinderGeometry(0.9, 0.15, 0.12, 24, 1).translate(0, 0.55, 0), g2 = new THREE.CylinderGeometry(0.1, 0.16, 0.55, 8).translate(0, 0.27, 0);
    const base = new THREE.Color('#9ccf8a');
    out.push(mergeGeometries([g1, g2].map(g => withColor(g, (c, x, y) => c.copy(base).multiplyScalar(0.6 + 0.5 * smooth(0, 0.6, y))))));
  }
  return out;
}
function seaFanGeo() {
  const tex = canvasTex(256, (g, s) => {
    g.clearRect(0, 0, s, s); g.strokeStyle = '#fff'; g.lineCap = 'round';
    const br = (x, y, a, len, w, d) => { const x2 = x + Math.cos(a) * len, y2 = y - Math.sin(a) * len; g.lineWidth = w; g.beginPath(); g.moveTo(x, y); g.lineTo(x2, y2); g.stroke(); if (d < 7) { br(x2, y2, a + rr(0.15, 0.5), len * 0.78, w * 0.75, d + 1); br(x2, y2, a - rr(0.15, 0.5), len * 0.78, w * 0.75, d + 1); } };
    br(s / 2, s, Math.PI / 2, 50, 7, 0);
  });
  return tex;
}
async function corals() {
  // 位置先用固定的亂數排好（不管模型有沒有載到，場景配置都一樣）
  const reefs = [ST('fish').p, ST('temple').p, ...Array.from({ length: 16 }, () => pick(PS))];
  const spots = [];
  for (let i = 0; i < (LOW ? 700 : 1400); i++) {
    const c = pick(reefs), a = rand() * 6.28, d = rr(3, 22), x = c.x + Math.cos(a) * d, z = c.z + Math.sin(a) * d;
    if (distPath(x, z) < 2.5) continue;
    spots.push([x, z, rand(), rr(0.6, 1.8), rr(-0.15, 0.15), rand() * 6.28, rr(-0.15, 0.15)]);
  }
  const fanSpots = [], anSpots = [];
  while (fanSpots.length < 220) { const c = pick(reefs), x = c.x + rr(-18, 18), z = c.z + rr(-18, 18); if (distPath(x, z) < 3) continue; fanSpots.push([x, z, rr(0.6, 1.6), rand() * 6.28, rand()]); }
  while (anSpots.length < 260) { const c = pick(reefs), x = c.x + rr(-15, 15), z = c.z + rr(-15, 15); if (distPath(x, z) < 2.5) continue; anSpots.push([x, z, rr(0.8, 1.8), rand() * 6.28]); }
  const [R, fanImg] = await Promise.all([REEF, tex('textures/sea_fan.png')]);

  // 珊瑚：有 Blender 模型就用模型（分枝珊瑚出現機率加倍），沒有就用程序化的
  const geos = R ? [R.coral_staghorn, R.coral_staghorn, R.coral_brain, R.coral_table, R.coral_tubes].map(o => o.geometry) : coralGeos();
  const sizeK = R ? [1.25, 1.1, 1, 0.9, 1] : geos.map(() => 1);
  const mat = seaMat(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, emissive: 0x120608 }), { caustic: 0.8, part: 0.2, partH: 0.8 });   // 珊瑚比較硬，只稍微讓開
  const lists = geos.map(() => []);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
  for (const [x, z, r, sc, ex, ey, ez] of spots) {
    const t = Math.floor(r * geos.length);
    m.compose(p.set(x, seabed(x, z) - 0.05, z), q.setFromEuler(new THREE.Euler(ex, ey, ez)), s.setScalar(sc * sizeK[t]));
    lists[t].push(m.clone());
  }
  lists.forEach((l, i) => { const im = new THREE.InstancedMesh(geos[i], mat, l.length); l.forEach((mm, k) => im.setMatrixAt(k, mm)); im.castShadow = true; im.receiveShadow = true; scene.add(im); });
  // 海扇：Codex 畫的海扇圖（textures/sea_fan.png，透明背景）；載不到用程序化的分枝
  const fanMat = seaMat(fanImg
    ? new THREE.MeshStandardMaterial({ map: fanImg, alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.8, emissive: 0x200810 })
    : new THREE.MeshStandardMaterial({ alphaMap: seaFanGeo(), alphaTest: 0.4, side: THREE.DoubleSide, color: 0xc2416b, roughness: 0.8 }), { caustic: 0.6, sway: 0.03, part: 0.6, partH: 0.9 });
  const fanCols = fanImg ? ['#ffffff', '#ffb27a', '#d6a8ff', '#ffe08a'] : ['#c2416b', '#e0703a', '#8e4fd1', '#d9c24a'];
  const fg = new THREE.PlaneGeometry(1.6, 1.6).translate(0, 0.8, 0);
  const fans = new THREE.InstancedMesh(fg, fanMat, fanSpots.length);
  fanSpots.forEach(([x, z, sc, ry, cr], k) => { m.compose(p.set(x, seabed(x, z), z), q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), ry), s.setScalar(sc)); fans.setMatrixAt(k, m); fans.setColorAt(k, new THREE.Color(fanCols[Math.floor(cr * fanCols.length)])); });
  scene.add(fans);
  // 海葵：有模型用模型，沒有就一束細觸手
  if (R) {
    const am = seaMat(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, emissive: 0x401020 }), { caustic: 0.5, sway: 0.6, part: 0.35, partH: 0.3 });
    const an = new THREE.InstancedMesh(R.anemone.geometry, am, anSpots.length);
    anSpots.forEach(([x, z, sc, ry], k) => { m.compose(p.set(x, seabed(x, z), z), q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), ry), s.setScalar(sc * 1.9)); an.setMatrixAt(k, m); });
    scene.add(an);
    return;
  }
  const tent = [];
  for (let i = 0; i < 40; i++) { const a = rand() * 6.28, r = rr(0, 0.25); tent.push(new THREE.CylinderGeometry(0.012, 0.025, 0.5, 4, 6).translate(Math.cos(a) * r, 0.25, Math.sin(a) * r)); }
  const ag = withColor(mergeGeometries(tent), (c, x, y) => c.set('#ff9fd0').lerp(new THREE.Color('#fff0f8'), smooth(0.2, 0.5, y)));
  const am = seaMat(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, emissive: 0x401020 }), { caustic: 0.5, sway: 0.25, part: 0.25, partH: 0.3 });
  const an = new THREE.InstancedMesh(ag, am, anSpots.length);
  anSpots.forEach(([x, z, sc], k) => { m.compose(p.set(x, seabed(x, z), z), q.identity(), s.setScalar(sc)); an.setMatrixAt(k, m); });
  scene.add(an);
}

// ---------- 亞特蘭提斯遺跡 ----------
function pillarGeo(h, r = 0.55, broken = false) {
  const prof = [[r * 1.45, 0], [r * 1.45, 0.35], [r * 1.25, 0.45], [r * 1.05, 0.6], [r, 0.8], [r * 0.92, h - 0.8]];
  if (!broken) prof.push([r * 1.05, h - 0.55], [r * 1.3, h - 0.4], [r * 1.5, h - 0.35], [r * 1.5, h], [0.01, h]); else prof.push([r * 0.9, h - 0.1], [0.01, h + 0.2]);
  const g = new THREE.LatheGeometry(prof.map(([a, b]) => new THREE.Vector2(a, b)), 24);
  const p = g.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); const ang = Math.atan2(v.z, v.x); if (v.y > 0.85 && v.y < h - 0.85) { const f = 1 + 0.045 * Math.cos(ang * 12); v.x *= f; v.z *= f; } if (broken && v.y > h - 0.6) v.y = Math.min(v.y, h - 0.3 + noise2(Math.cos(ang) * 2, Math.sin(ang) * 2) * 0.8); p.setXYZ(i, v.x, v.y, v.z); }
  g.computeVertexNormals(); return g;
}
function blockWall(len, rows, bw = 1.2, bh = 0.55, depth = 0.8, ruin = 0.6) {
  const geos = [];
  for (let r = 0; r < rows; r++) { let x = -len / 2 + (r % 2 ? bw / 2 : 0); const keep = len * (1 - ruin * (r / rows) * rand()); while (x < -len / 2 + keep) { const w = bw * rr(0.8, 1.15); geos.push(new THREE.BoxGeometry(w - 0.04, bh - 0.03, depth).translate(x + w / 2, r * bh + bh / 2, rr(-0.04, 0.04))); x += w; } }
  const g = mergeGeometries(geos), p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) { const ax = Math.abs(n.getX(i)) > 0.5; uv.setXY(i, (ax ? p.getZ(i) : p.getX(i)) * 0.25, p.getY(i) * 0.25 + (Math.abs(n.getY(i)) > 0.5 ? p.getZ(i) * 0.25 : 0)); }
  return g;
}
function runeTex(color) {
  return canvasTex(512, (g, s) => {
    g.fillStyle = '#000'; g.fillRect(0, 0, s, s); g.translate(s / 2, s / 2); g.strokeStyle = color; g.shadowColor = color; g.shadowBlur = 18; g.lineCap = 'round';
    for (const [r, w] of [[200, 6], [168, 3], [100, 5]]) { g.lineWidth = w; g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.stroke(); }
    g.lineWidth = 5; for (let k = 0; k < 16; k++) { g.save(); g.rotate(k / 16 * Math.PI * 2); g.translate(0, -184); g.beginPath(); const t = k % 4; if (t === 0) { g.moveTo(-8, -8); g.lineTo(8, 8); g.moveTo(8, -8); g.lineTo(-8, 8); } else if (t === 1) { g.moveTo(0, -10); g.lineTo(0, 10); g.moveTo(-8, 0); g.lineTo(8, 0); } else if (t === 2) g.arc(0, 0, 8, 0, Math.PI * 1.5); else { g.moveTo(-9, 8); g.lineTo(0, -10); g.lineTo(9, 8); } g.stroke(); g.restore(); }
    // 三叉戟
    g.lineWidth = 8; g.beginPath(); g.moveTo(0, 70); g.lineTo(0, -60); g.moveTo(-40, -20); g.lineTo(-40, -60); g.moveTo(40, -20); g.lineTo(40, -60); g.moveTo(-40, -20); g.quadraticCurveTo(0, 10, 40, -20); g.stroke();
  });
}
function add(g, mat, x, y, z, ry = 0, cast = true) { const m = new THREE.Mesh(g, mat); m.position.set(x, y, z); m.rotation.y = ry; m.castShadow = cast; m.receiveShadow = true; scene.add(m); SOLID_MESHES.push(m); return m; }
const yawOf = t => Math.atan2(t.x, t.z);
function at(s, fwd, right) { const x = s.p.x + s.t.x * fwd + s.r.x * right, z = s.p.z + s.t.z * fwd + s.r.z * right; return new THREE.Vector3(x, seabed(x, z), z); }
function crystal(p, color = 0x6ff6ff, scale = 1) {
  const mat = new THREE.MeshStandardMaterial({ color: 0x0a3040, emissive: color, emissiveIntensity: 2.2, roughness: 0.2, metalness: 0.1, transparent: true, opacity: 0.9 });
  GLOWS.push({ m: mat, base: 2.2, sp: rr(0.8, 1.6) });
  const g = new THREE.Group();
  for (let i = 0; i < 5; i++) { const c = new THREE.Mesh(new THREE.OctahedronGeometry(0.4, 0), mat); c.scale.set(0.5, rr(1.5, 3), 0.5).multiplyScalar(scale); c.position.set(rr(-0.4, 0.4) * scale, c.scale.y * 0.3, rr(-0.4, 0.4) * scale); c.rotation.set(rr(-0.4, 0.4), rand() * 3, rr(-0.4, 0.4)); g.add(c); }
  g.position.copy(p); scene.add(g);
  OBST.custom.push(pushSphere(p.clone().add(new THREE.Vector3(0, 0.7 * scale, 0)), 0.75 * scale));
  const l = new THREE.PointLight(color, 12 * scale, 14, 1.8); l.position.copy(p).add(new THREE.Vector3(0, 1.2, 0)); scene.add(l);
  return g;
}
function ruinsAlongRoute() {
  for (let i = 0; i < 26; i++) {
    const u = rr(0.03, 0.93); if (STATIONS.some(s => s.set && Math.abs(s.u - u) < 0.04)) continue;
    const p = flat.getPointAt(u), t = flat.getTangentAt(u), sd = rand() < 0.5 ? -1 : 1, off = rr(7, 18);
    const x = p.x - t.z * off * sd, z = p.z + t.x * off * sd, y = seabed(x, z);
    const r = rand();
    if (r < 0.45) add(pillarGeo(rr(3, 8), rr(0.4, 0.7), rand() < 0.6), marble, x, y - 0.3, z, rand() * 6);
    else if (r < 0.75) add(blockWall(rr(4, 8), Math.floor(rr(2, 6))), marble, x, y - 0.3, z, rand() * 6);
    else { const m = add(pillarGeo(rr(4, 7), 0.5, true), marble, x, y + 0.5, z, rand() * 6); m.rotation.z = Math.PI / 2; m.rotation.order = 'YXZ'; }
  }
  for (let i = 0; i < 14; i++) { const st = pick(PS), x = st.x + rr(-20, 20), z = st.z + rr(-20, 20); if (distPath(x, z) < 5) continue; crystal(new THREE.Vector3(x, seabed(x, z), z), pick([0x6ff6ff, 0x7fa8ff, 0x9dffd0]), rr(0.5, 1)); }
}

// ---------- 魚（暫代模型，之後換素材） ----------
function fishGeo(len = 1, deep = 0.32, colors) {
  const prof = []; for (let i = 0; i <= 16; i++) { const t = i / 16; prof.push(new THREE.Vector2(Math.sin(Math.PI * Math.pow(t, 0.8)) * deep * (1 - 0.35 * t) + 0.001, (t - 0.5) * len)); }
  let body = new THREE.LatheGeometry(prof, 16); body.rotateX(-Math.PI / 2); body.scale(0.45, 1, 1); // 側扁，頭朝 +z
  const tail = new THREE.BufferGeometry(); tail.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, -len * 0.45, 0, deep * 0.9, -len * 0.78, 0, -deep * 0.9, -len * 0.78], 3)); tail.computeVertexNormals();
  const dorsal = new THREE.BufferGeometry(); dorsal.setAttribute('position', new THREE.Float32BufferAttribute([0, deep * 0.8, len * 0.1, 0, deep * 1.35, -len * 0.12, 0, deep * 0.65, -len * 0.3], 3)); dorsal.computeVertexNormals();
  const [top, belly, stripe] = colors.map(c => new THREE.Color(c));
  const g = mergeGeometries([body, tail, dorsal].map(gg => withColor(gg, (c, x, y, z) => {
    c.copy(belly).lerp(top, smooth(-deep * 0.4, deep * 0.5, y));
    if (stripe && Math.abs(Math.sin(z * 9)) > 0.75) c.lerp(stripe, 0.8);
  })));
  return g;
}
function fishMat(amp = 0.12, speed = 9) {
  const mat = seaMat(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.25, side: THREE.DoubleSide }), { caustic: 0.6 });
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = sh => {
    prev(sh);
    sh.vertexShader = sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      vec3 ipf = vec3(0.);
      #ifdef USE_INSTANCING
        ipf = instanceMatrix[3].xyz;
      #endif
      float wag = sin(uTime*${speed.toFixed(1)} + position.z*5. + ipf.x*1.7 + ipf.y*2.3);
      transformed.x += wag * ${amp.toFixed(3)} * smoothstep(0.3, -0.8, position.z) * 1.6;`);
  };
  return mat;
}
const SCHOOLS = [];
function school(center, n, geo, mat, radius, height, speed, size) {
  const im = new THREE.InstancedMesh(geo, mat, n); im.castShadow = true; scene.add(im);
  const fish = Array.from({ length: n }, () => ({ off: new THREE.Vector3(rr(-1, 1), rr(-1, 1), rr(-1, 1)).multiplyScalar(radius * 0.35), ph: rand() * 6.28, sc: size * rr(0.8, 1.2) }));
  SCHOOLS.push({ im, fish, center: center.clone(), radius, height, speed, ph: rand() * 6.28, pull: null });
}
const SP = new THREE.Vector3(), SQ = new THREE.Quaternion(), SS = new THREE.Vector3(), SM = new THREE.Matrix4(), SD = new THREE.Vector3(), SZ = new THREE.Vector3(0, 0, 1);
function updateSchools(t) {
  for (const sc of SCHOOLS) {
    const a = t * sc.speed + sc.ph;
    const lead = new THREE.Vector3(Math.cos(a) * sc.radius, Math.sin(a * 2) * 1.2 + sc.height, Math.sin(a) * sc.radius * 0.7).add(sc.center);
    const vel = new THREE.Vector3(-Math.sin(a), Math.cos(a * 2) * 0.3, Math.cos(a) * 0.7).normalize();
    // 每條魚每格都要算，不要在迴圈裡 new Vector3（上千條魚 × 每秒 60 格會一直觸發 GC 卡頓）
    sc.fish.forEach((f, i) => {
      const lag = 0.02 * (i % 7);
      SP.copy(lead).add(f.off).addScaledVector(vel, -lag * 20);
      SP.x += Math.sin(t * 0.7 + f.ph) * 0.6; SP.y += Math.sin(t * 0.9 + f.ph * 2) * 0.4; SP.z += Math.cos(t * 0.6 + f.ph) * 0.6;
      if (sc.pull) SP.lerp(sc.pull, sc.pullK);
      // 撈到的小魚：繞著人魚游，跟著她走
      if (f.caught && sc.hero) { const b = t * 1.6 + f.caught * 1.3; SP.copy(sc.hero); SP.x += Math.cos(b) * 1.1; SP.y += 0.9 + Math.sin(b * 2) * 0.25; SP.z += Math.sin(b) * 1.1; }
      SD.copy(vel); SD.x += Math.cos(t + f.ph) * 0.15; SD.z += Math.sin(t + f.ph) * 0.15;
      SQ.setFromUnitVectors(SZ, SD.normalize());
      SM.compose(SP, SQ, SS.setScalar(f.sc)); sc.im.setMatrixAt(i, SM);
    });
    sc.im.instanceMatrix.needsUpdate = true;
  }
}
function fishes() {
  const species = [
    { g: fishGeo(1, 0.42, ['#f5d000', '#fff6b0']), m: fishMat(0.1, 10), n: 40, size: 0.45 },                  // 黃色刺尾鯛
    { g: fishGeo(1, 0.33, ['#1f5fd6', '#9fd0ff', '#0b1a4a']), m: fishMat(0.1, 9), n: 30, size: 0.5 },          // 藍色條紋
    { g: fishGeo(1, 0.36, ['#ff7a1a', '#ffffff', '#ffffff']), m: fishMat(0.12, 11), n: 24, size: 0.3 },        // 小丑魚配色
    { g: fishGeo(1.3, 0.2, ['#6f8fa0', '#e8f2f5']), m: fishMat(0.07, 12), n: LOW ? 150 : 320, size: 0.35 },   // 銀色沙丁魚群
  ];
  for (let i = 0; i < 18; i++) {
    const sp = species[i % 4], u = (i + 0.5) / 18, p = curve.getPointAt(u), t = flat.getTangentAt(u), sd = i % 2 ? 1 : -1;
    const c = p.clone().add(new THREE.Vector3(-t.z * sd * rr(6, 14), rr(-1, 3), t.x * sd * rr(6, 14)));
    school(c, sp.n, sp.g, sp.m, sp === species[3] ? 7 : rr(3, 5), 0, rr(0.15, 0.3) * (rand() < 0.5 ? -1 : 1), sp.size);
  }
  // 珊瑚花園的主魚群（抓魚目標）
  const st = ST('fish'), c = curve.getPointAt(st.u).add(st.t.clone().multiplyScalar(6));
  c.y = seabed(c.x, c.z) + 10;   // 魚群在半空中，要往上游才撈得到
  school(c, 60, species[0].g, species[0].m, 3, 0.5, 0.35, 0.45);
  st.school = SCHOOLS[SCHOOLS.length - 1];
}

// ---------- 礁魚：15 種現成的低面數模型（Quaternius，CC0，models/sea_candidates/quaternius_reef_fish，授權見該夾 LICENSE.txt） ----------
// [檔名, 體長（公尺）, 一群幾隻]：小丑魚、藍倒吊、蝶魚這些小魚成群；石斑、鸚哥魚、河豚、獅子魚體型大、三兩隻慢慢游
const REEF_FISH = [
  ['Clownfish', 0.2, 9], ['BlueTang', 0.26, 8], ['YellowTang', 0.24, 8], ['Butterflyfish', 0.22, 7],
  ['MoorishIdol', 0.24, 6], ['RoyalGramma', 0.18, 10], ['CardinalFish', 0.18, 12], ['MandarinFish', 0.18, 5], ['ParrotFish', 0.4, 4],
  ['CoralGrouper', 0.42, 3], ['Lionfish', 0.34, 2],
];   // 黑色那幾種（斑馬小丑、黑獅子魚）和牛角魚、河豚在水裡只剩一團黑影，不放
// 把模型轉成魚群用的網格：各部位的顏色寫進頂點色、合併成一塊；轉成「頭朝 +z、背朝上、體長 = 1」（魚群的擺尾著色器是照這個方向寫的）。
// 模型原本的方向不一定，用形狀判斷：最長的軸是身體、最薄的軸是左右、眼睛那一端是頭
async function fishModelGeo(name) {
  const gl = await new GLTFLoader().loadAsync(`models/sea_candidates/quaternius_reef_fish/${name}.glb`);
  gl.scene.updateMatrixWorld(true);
  const parts = [], eye = new THREE.Vector3(), v = new THREE.Vector3(); let eyeN = 0;
  gl.scene.traverse(o => {
    if (!o.isMesh) return;
    let g = o.geometry.clone().applyMatrix4(o.matrixWorld);
    for (const k of Object.keys(g.attributes)) if (k !== 'position') g.deleteAttribute(k);
    g = mergeVertices(g, 1e-5).toNonIndexed();   // 先把重疊的頂點合起來，等一下算出來的法線才是平滑的（不然每個面都是一塊一塊的）
    const isEye = /eye/i.test(o.material.name || ''), c = o.material.color, B = isEye ? 1 : 2.2;   // 原色偏暗，水裡更暗，提亮
    const p = g.attributes.position, col = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) { col.set([Math.min(1, c.r * B), Math.min(1, c.g * B), Math.min(1, c.b * B)], i * 3); if (isEye) { eye.add(v.fromBufferAttribute(p, i)); eyeN++; } }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    parts.push(g);
  });
  let geo = mergeVertices(mergeGeometries(parts), 1e-5);   // 顏色不同的頂點不會被合在一起，色塊的邊界還是清楚的
  const box = () => { geo.computeBoundingBox(); return geo.boundingBox.getSize(new THREE.Vector3()); };
  const ctr = (geo.computeBoundingBox(), geo.boundingBox.getCenter(new THREE.Vector3()));
  geo.translate(-ctr.x, -ctr.y, -ctr.z); if (eyeN) eye.divideScalar(eyeN).sub(ctr);
  const turn = (fn, ax, a) => { geo[fn](a); eye.applyAxisAngle(ax, a); };
  const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);
  let s = box();
  if (s.x >= s.y && s.x >= s.z) turn('rotateY', Y, -Math.PI / 2); else if (s.y >= s.x && s.y >= s.z) turn('rotateX', X, Math.PI / 2);   // 身體轉到 z 軸
  s = box(); if (s.y < s.x) turn('rotateZ', Z, Math.PI / 2);                                                                             // 左右是最薄的那一軸
  if (eyeN && eye.z < 0) turn('rotateY', Y, Math.PI);                                                                                    // 頭朝 +z
  if (eyeN && eye.y < 0) turn('rotateZ', Z, Math.PI);                                                                                    // 眼睛在身體上半
  s = box(); geo.scale(1 / s.z, 1 / s.z, 1 / s.z); geo.computeVertexNormals();
  return geo;
}
// 每種魚放兩群，沿路線散開在兩側；位置用自己的亂數（不動到場景其他東西的配置），模型載到了才出現
function reefFish() {
  let sd = 90210; const rnd = () => ((sd = (sd * 1664525 + 1013904223) >>> 0) / 4294967296), r2 = (a, b) => a + (b - a) * rnd();
  const mat = fishMat(0.1, 9);
  REEF_FISH.forEach(([name, size, n], k) => {
    const spots = [0, 1].map(j => {
      const u = ((k * 2 + j) * 0.618 + 0.05) % 0.9 + 0.03, p = curve.getPointAt(u), t = flat.getTangentAt(u), side = rnd() < 0.5 ? -1 : 1, off = r2(3, 11);
      const x = p.x - t.z * side * off, z = p.z + t.x * side * off, big = n <= 4;
      return { c: new THREE.Vector3(x, seabed(x, z) + r2(2.6, 7), z), rad: big ? r2(3, 6) : r2(1.6, 3.4), speed: (big ? r2(0.1, 0.16) : r2(0.2, 0.34)) * (rnd() < 0.5 ? -1 : 1) };
    });
    fishModelGeo(name).then(geo => {
      for (const sp of spots) school(sp.c, n, geo, mat, sp.rad, 0, sp.speed, size);
    }).catch(e => console.warn('礁魚模型載入失敗：' + name, e));
  });
}

// 海溝的地形：60 公分一格的細網格（大海床是 2.5 公尺一格），蓋住海溝和周圍一圈；外圈跟沙地同色同貼圖接起來，往裡面漸漸換成岩石
function buildTrench() {
  const st = 0.6, HW = 27, A0 = -27, nx = Math.round((TR.len + 28 - A0) / st), ny = Math.round(2 * HW / st), N = (nx + 1) * (ny + 1);
  const pos = new Float32Array(N * 3), uv = new Float32Array(N * 2), mk = new Float32Array(N), idx = [];
  for (let i = 0; i <= nx; i++) for (let j = 0; j <= ny; j++) {
    const k = i * (ny + 1) + j, q = trenchPoint(A0 + i * st, -HW + j * st), y = seabed(q.x, q.z);
    pos.set([q.x, y + 0.04, q.z], k * 3); mk[k] = TR.m; uv.set([(q.x + 400) / 800, (250 - q.z) / 800], k * 2);   // uv 跟大海床同一套，沙紋才接得起來
    if (i < nx && j < ny) idx.push(k, k + 1, k + ny + 1, k + 1, k + ny + 2, k + ny + 1);
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
  const n = g.attributes.normal, col = new Float32Array(N * 3), tk = new Float32Array(N), c = new THREE.Color(), r = new THREE.Color();
  const sand = new THREE.Color('#ffffff'), dark = new THREE.Color('#8f8a78'), rock = new THREE.Color('#6d7268'), A = new THREE.Color('#8a949e'), B = new THREE.Color('#39404b'), silt = new THREE.Color('#6f7a80');
  for (let k = 0; k < N; k++) {
    const x = pos[k * 3], y = pos[k * 3 + 1], z = pos[k * 3 + 2], ny_ = n.getY(k), f = fbm(x * 0.05, z * 0.05, 3) * 0.5 + 0.5;
    c.copy(sand).lerp(dark, smooth(0.45, 0.8, f) * 0.5).lerp(rock, smooth(0.85, 0.6, ny_));                       // 外圈：跟大海床一樣的沙色
    const band = 0.5 + 0.5 * Math.sin(y * 1.15 + fbm(x * 0.07, z * 0.07, 2) * 5);                                    // 岩層：一層深一層淺
    r.copy(A).lerp(B, smooth(0.25, 0.75, band)).lerp(silt, smooth(0.8, 1, ny_) * 0.6).multiplyScalar(0.85 + 0.3 * fbm(x * 0.6, z * 0.6, 2));   // 平的地方（溝底、岩階上面）積了泥
    tk[k] = smooth(0.02, 0.2, mk[k]); c.lerp(r, tk[k]); col.set([c.r, c.g, c.b], k * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.setAttribute('triK', new THREE.BufferAttribute(tk, 1));
  const m = new THREE.Mesh(g, seaMat(new THREE.MeshStandardMaterial({ map: SAND, vertexColors: true, bumpMap: RIPPLE, bumpScale: 1.2, roughness: 1 }), { caustic: 1.1, tri: ROCK_TEX, triScale: 0.2, triMask: true }));
  m.receiveShadow = true; scene.add(m);
}

// ---------- 海溝裡的東西：石頭、發光的管蟲、浮游生物、水母、水晶 ----------
function trench() {
  let sd = 424242; const rnd = () => ((sd = (sd * 1664525 + 1013904223) >>> 0) / 4294967296), r2 = (a, b) => a + (b - a) * rnd();
  const COLS = [0x6ff6ff, 0x7dffb0, 0x9d7bff, 0xff8ad8, 0x8ec5ff].map(c => new THREE.Color(c));
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), col = new THREE.Color(), v = new THREE.Vector3(), sc = new THREE.Vector3();
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  const gray = (g, f) => { const p = g.attributes.position, a = new Float32Array(p.count * 3); for (let i = 0; i < p.count; i++) { const k = f(p.getY(i)); a.set([k, k, k], i * 3); } g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g; };
  // 石頭：溝底和岩階上散著崩下來的石塊（會擋人）
  { const geos = [makeRock(31), makeRock(47)], lists = [[], []];
    for (let i = 0; i < 90; i++) {
      const p = trenchPoint(r2(10, TR.len + 6), r2(-11, 11)), big = rnd() < 0.15, s = big ? r2(1.8, 3.2) : r2(0.35, 1.2);
      p.y = seabed(p.x, p.z) - s * 0.2;
      m4.compose(p, q.setFromEuler(e.set(r2(-0.4, 0.4), r2(0, 6.28), r2(-0.4, 0.4))), sc.set(s * r2(0.8, 1.4), s * r2(0.55, 1), s * r2(0.8, 1.4)));
      lists[i % 2].push(m4.clone());
      OBST.rocks.push({ m: m4.clone(), inv: m4.clone().invert(), c: p.clone(), R: Math.max(sc.x, sc.y, sc.z) * 1.5, s: (sc.x + sc.y + sc.z) / 3 });
    }
    lists.forEach((l, i) => { const im = new THREE.InstancedMesh(geos[i], rockMat, l.length); l.forEach((mm, k) => im.setMatrixAt(k, mm)); im.receiveShadow = true; im.frustumCulled = false; scene.add(im); });
  }
  // 發光管蟲：一叢 6 根彎彎的管子，管身是暗的，越往上越亮，頂端一朵發光的羽冠；長在溝底、岩階和石頭邊
  { const parts = [];
    for (let i = 0; i < 6; i++) {
      const a = i / 6 * 6.28 + r2(-0.4, 0.4), h = r2(0.55, 1.5), lean = r2(0.08, 0.3), bx = Math.cos(a), bz = Math.sin(a), r0 = r2(0.035, 0.055);
      const tip = V(bx * (0.1 + lean * h), h, bz * (0.1 + lean * h));
      parts.push(gray(taperedTube([V(bx * 0.1, 0, bz * 0.1), V(bx * (0.1 + lean * h * 0.25), h * 0.5, bz * (0.1 + lean * h * 0.25)), tip], r0, r0 * 0.75, 6, 6), y => 0.04 + 0.5 * Math.pow(Math.min(1, y / h), 3)));
      const plume = new THREE.SphereGeometry(r0 * 2.3, 9, 7); plume.scale(1, 1.5, 1); plume.translate(tip.x, tip.y + r0 * 1.6, tip.z);
      parts.push(gray(plume, () => 1.25));
    }
    const N = 130, im = new THREE.InstancedMesh(mergeGeometries(parts), new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }), N);
    for (let i = 0; i < N; i++) {
      const p = trenchPoint(r2(14, TR.len + 4), r2(-12, 12)); p.y = seabed(p.x, p.z) - 0.08;
      const s = r2(0.6, 1.5);
      m4.compose(p, q.setFromEuler(e.set(r2(-0.2, 0.2), r2(0, 6.28), r2(-0.2, 0.2))), sc.set(s, s * r2(0.8, 1.3), s)); im.setMatrixAt(i, m4);
      im.setColorAt(i, col.copy(COLS[Math.floor(rnd() * COLS.length)]).multiplyScalar(r2(0.75, 1.2)));
    }
    im.frustumCulled = false; scene.add(im);
  }
  // 浮游生物的光點
  const M = 900, pp = new Float32Array(M * 3);
  for (let i = 0; i < M; i++) { const al = r2(8, TR.len + 6), p = trenchPoint(al, r2(-10, 10)), f = seabed(p.x, p.z); pp.set([p.x, f + r2(0.5, 16), p.z], i * 3); }
  const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.BufferAttribute(pp, 3));
  const pts = new THREE.Points(pg, new THREE.PointsMaterial({ size: 0.13, color: 0x8ffff0, map: canvasTex(64, (g, n) => { const gr = g.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2); gr.addColorStop(0, '#fff'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, n, n); }), transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending }));
  pts.frustumCulled = false; scene.add(pts);
  ANIM.push(t => { pts.position.y = Math.sin(t * 0.25) * 0.6; pts.material.opacity = 0.65 + 0.25 * Math.sin(t * 1.3); });
  // 水母：傘是車出來的曲面（邊緣往內收），裡面一顆比較亮的核，4 條粗的口腕＋10 條細長的波浪觸手
  { const bell = new THREE.LatheGeometry([[0.001, 0.44], [0.16, 0.42], [0.31, 0.34], [0.43, 0.2], [0.5, 0.03], [0.49, -0.05], [0.43, -0.07], [0.36, -0.02]].map(([x, y]) => new THREE.Vector2(x, y)), 40);
    const core = new THREE.SphereGeometry(0.2, 14, 10); core.scale(1, 0.6, 1); core.translate(0, 0.2, 0);
    const parts = [gray(bell, y => 0.55 + 0.5 * smooth(0.1, -0.07, y)), gray(core, () => 1.3)];   // 傘緣比較亮
    for (let i = 0; i < 4; i++) { const a = i / 4 * 6.28 + 0.4, x = Math.cos(a) * 0.1, z = Math.sin(a) * 0.1; parts.push(gray(taperedTube([V(x, 0.1, z), V(x * 1.6, -0.3, z * 1.6), V(x * 0.8, -0.7, z * 0.8), V(x * 1.4, -1.1, z * 1.4)], 0.05, 0.012, 5, 8), y => 0.9 + y * 0.4)); }
    for (let i = 0; i < 10; i++) { const a = i / 10 * 6.28, x = Math.cos(a) * 0.4, z = Math.sin(a) * 0.4, L = 1.8 + (i % 3) * 0.5, ps = []; for (let k = 0; k <= 6; k++) { const w = Math.sin(k * 1.3 + i) * 0.07; ps.push(V(x + Math.cos(a + 1.57) * w, -0.03 - k / 6 * L, z + Math.sin(a + 1.57) * w)); } parts.push(gray(taperedTube(ps, 0.012, 0.004, 4, 12), y => 0.75 + y * 0.25)); }
    const jg = mergeGeometries(parts);
    for (let i = 0; i < 12; i++) {
      const al = lerp(18, TR.len - 4, (i + rnd() * 0.6) / 12), p = trenchPoint(al, r2(-6, 6)), c = COLS[i % COLS.length];
      const j = new THREE.Mesh(jg, new THREE.MeshBasicMaterial({ color: c, vertexColors: true, transparent: true, opacity: 0.5, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false }));
      const y0 = seabed(p.x, p.z) + r2(3.5, 11), s = r2(0.7, 1.5), ph = r2(0, 6.28);
      j.position.set(p.x, y0, p.z); j.rotation.set(r2(-0.2, 0.2), r2(0, 6.28), r2(-0.2, 0.2)); scene.add(j);
      ANIM.push(t => { const k = Math.sin(t * 1.4 + ph); j.position.y = y0 + Math.sin(t * 0.3 + ph) * 1.2; j.scale.set(s * (1 + 0.12 * k), s * (1 - 0.15 * k), s * (1 + 0.12 * k)); });
    }
  }
  // 岩石造景（Blender 做的：models/trench/make_trench.py → trench.glb）：橫跨海溝的岩拱、溝底的石筍和玄武岩柱、從岩壁伸出來的岩棚。
  // 地形本身是「每個位置一個高度」，做不出懸空和內凹的形狀，這些靠模型補。位置先算好（碰撞馬上生效），模型載到了才出現
  { const perp = V(-TR.dir.z, 0, TR.dir.x), up = V(0, 1, 0), put = [];
    const mat = seaMat(new THREE.MeshStandardMaterial({ color: 0x8a949e, roughness: 0.95 }), { caustic: 0.4, tri: ROCK_TEX, triScale: 0.2 });
    for (const al of [50, 90]) {      // 岩拱：兩隻腳插進兩邊岩壁，中間的洞寬約 18 公尺、高約 7 公尺，游得過去
      const c = trenchPoint(al); c.y = seabed(c.x, c.z) - 1;
      put.push(['Arch', c, Math.atan2(-perp.z, perp.x) + r2(-0.15, 0.15), V(13, 11, 9)]);
      OBST.custom.push(pushTorus(c.clone(), TR.dir.clone(), 11.3, 2.8));
    }
    for (let i = 0; i < 14; i++) {    // 石筍
      const p = trenchPoint(r2(16, TR.len + 4), r2(-8, 8)), h = r2(4, 10), w = h * r2(0.8, 1.3); p.y = seabed(p.x, p.z) - 0.4;
      put.push(['Spire', p, r2(0, 6.28), V(w, h, w)]);
      OBST.custom.push(pushCapsule(p.clone(), p.clone().addScaledVector(up, h * 0.75), w * 0.14));
    }
    for (let i = 0; i < 9; i++) {     // 玄武岩柱：靠著岩壁腳
      const sgn = rnd() < 0.5 ? -1 : 1, p = trenchPoint(r2(20, TR.len + 2), sgn * r2(5.5, 8.5)), w = r2(4, 7), h = r2(5, 10); p.y = seabed(p.x, p.z) - 0.6;
      put.push(['Columns', p, r2(0, 6.28), V(w, h, w)]);
      OBST.custom.push(pushCapsule(p.clone(), p.clone().addScaledVector(up, h * 0.6), w * 0.33));
    }
    for (let i = 0; i < 14; i++) {    // 岩棚：沿著岩壁往外找，找到比溝底高出一段的地方，從那裡朝海溝中間伸出去
      const al = r2(22, TR.len), sgn = rnd() < 0.5 ? -1 : 1, want = r2(6, 22), f0 = seabed(...trenchPoint(al).toArray().filter((_, k) => k !== 1));
      let p = null; for (let sd2 = 5; sd2 < 17; sd2 += 0.5) { const t = trenchPoint(al, sgn * sd2), y = seabed(t.x, t.z); if (y > f0 + want) { t.y = y - 0.5; p = t; break; } }
      if (!p) continue;
      const c = perp.clone().multiplyScalar(-sgn), L = r2(5, 9), W = r2(6, 10), T = r2(4, 7);
      put.push(['Overhang', p, Math.atan2(-c.x, -c.z) + r2(-0.3, 0.3), V(W, T, L)]);
      OBST.custom.push(pushCapsule(p.clone().addScaledVector(up, -T * 0.12), p.clone().addScaledVector(c, L * 0.75).addScaledVector(up, -T * 0.08), T * 0.2));
    }
    new GLTFLoader().loadAsync('models/trench/trench.glb').then(gl => {
      const G = {}; gl.scene.traverse(o => { if (o.isMesh) G[o.name] = o.geometry; });
      for (const [name, p, ry, s] of put) { if (!G[name]) continue; const m = new THREE.Mesh(G[name], mat); m.position.copy(p); m.rotation.y = ry; m.scale.copy(s); m.receiveShadow = true; scene.add(m); }
    }).catch(err => console.warn('海溝岩石模型載入失敗', err));
  }
  // 水晶：中段兩叢照路，最裡面一大叢是終點
  for (const [al, side, c, s] of [[38, -5, 0x6ff6ff, 1.2], [72, 5, 0x7dffb0, 1.3], [TR.len - 2, 0, 0xb18cff, 2.6]]) { const p = trenchPoint(al, side); p.y = seabed(p.x, p.z); crystal(p, c, s); if (al > 100) TR.end = p.clone(); }
}

// ---------- 鯊魚（暫代） ----------
let SHARK;
function shark() {
  const len = 4.2, prof = [];
  for (let i = 0; i <= 24; i++) { const t = i / 24; prof.push(new THREE.Vector2(Math.pow(Math.sin(Math.PI * Math.pow(t, 0.7)), 0.8) * 0.48 * (1 - 0.55 * t) + 0.001, (t - 0.45) * len)); }
  const body = new THREE.LatheGeometry(prof, 20); body.rotateX(-Math.PI / 2); body.scale(0.8, 0.85, 1);
  const tri = (a, b, c) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute([...a, ...b, ...c], 3)); g.computeVertexNormals(); return g; };
  const parts = [body,
    tri([0, 0.35, 0.2], [0, 1.25, -0.45], [0, 0.3, -0.75]),                                   // 背鰭
    tri([0, 0.05, -len * 0.55], [0, 1.1, -len * 0.82], [0, 0.1, -len * 0.62]),               // 尾鰭上
    tri([0, -0.02, -len * 0.55], [0, -0.7, -len * 0.75], [0, -0.05, -len * 0.62]),           // 尾鰭下
    tri([0.3, -0.25, 0.4], [1.2, -0.6, -0.4], [0.3, -0.2, -0.25]), tri([-0.3, -0.25, 0.4], [-1.2, -0.6, -0.4], [-0.3, -0.2, -0.25])]; // 胸鰭
  const g = mergeGeometries(parts.map(p => withColor(p, (c, x, y) => c.set('#e9eef0').lerp(new THREE.Color('#5d6f7a'), smooth(-0.15, 0.2, y)))));
  const mat = fishMat(0.18, 3.2);
  SHARK = new THREE.Group(); scene.add(SHARK);
  const temp = new THREE.Mesh(g, mat); temp.castShadow = true; SHARK.add(temp);
  loadShark(temp);
  SHARK.userData = { a: 0, r: 9 };
}

let sharkMixer, sharkActs = {};
async function loadShark(temp) {
  try {
    const gl = await new GLTFLoader().loadAsync('models/sea_candidates/quaternius_shark_textured/Shark.glb');
    const o = gl.scene; o.updateMatrixWorld(true);
    const size = new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3());
    const L = Math.max(size.x, size.y, size.z);
    o.scale.multiplyScalar(4.4 / L);
    if (size.x === L) o.rotation.y = Math.PI / 2;           // 讓身體沿 z 軸
    if (Q.has('sharkflip')) o.rotation.y += Math.PI;
    o.traverse(m => { if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false; if (m.material) { m.material = seaMat(m.material.clone(), { caustic: 0.5 }); } } });
    const wrap = new THREE.Group(); wrap.add(o); wrap.rotation.y = SHARK_YAW;
    SHARK.remove(temp); SHARK.add(wrap);
    sharkMixer = new THREE.AnimationMixer(o);
    for (const c of gl.animations) { const n = c.name.split('|').pop(); sharkActs[n] = sharkMixer.clipAction(c); }
    sharkActs.Swim?.play();
  } catch (e) { console.warn('鯊魚模型載入失敗，用暫代', e); }
}
const SHARK_YAW = +(Q.get('sharkyaw') || 0);

// ---------- 光束、漂浮物、水面 ----------
const camFollow = new THREE.Group(); scene.add(camFollow);
function godRays() {
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false, uniforms: { uTime: U.uTime },
    vertexShader: 'varying vec2 vUv; varying vec3 vWP; void main(){ vUv = uv; vec4 wp = modelMatrix*vec4(position,1.); vWP = wp.xyz; gl_Position = projectionMatrix*viewMatrix*wp; }',
    fragmentShader: `uniform float uTime; varying vec2 vUv; varying vec3 vWP;
      void main(){ float edge = smoothstep(0., .5, vUv.x) * smoothstep(1., .5, vUv.x);
        float flick = .6 + .4*sin(uTime*.7 + vWP.x*.3 + vWP.z*.2);
        float a = edge * pow(vUv.y, 1.6) * flick * .16;
        float dist = length(vWP - cameraPosition); a *= smoothstep(70., 15., dist);
        gl_FragColor = vec4(vec3(.75,.95,1.), a); }`,
  });
  for (let i = 0; i < 26; i++) {
    const w = rr(1.5, 5), m = new THREE.Mesh(new THREE.PlaneGeometry(w, 60), mat);
    m.position.set(rr(-35, 35), 5, rr(-50, 20));
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), LIGHT_DIR);
    m.rotateY(rand() * 3.14);
    m.userData.ph = rand() * 6;
    camFollow.add(m);
  }
}
let snow, snowPos;
function marineSnow() {
  const N = LOW ? 1500 : 3500, g = new THREE.BufferGeometry(); snowPos = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) snowPos.set([rr(-30, 30), rr(-15, 15), rr(-30, 30)], i * 3);
  g.setAttribute('position', new THREE.BufferAttribute(snowPos, 3));
  const tex = canvasTex(32, (gg, n) => { const gr = gg.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); gg.fillStyle = gr; gg.fillRect(0, 0, n, n); });
  snow = new THREE.Points(g, new THREE.PointsMaterial({ size: 0.09, map: tex, transparent: true, opacity: 0.75, depthWrite: false, color: 0xd8f4ff }));
  scene.add(snow);
}
function surface() {
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide, uniforms: { uTime: U.uTime },
    vertexShader: 'varying vec3 vWP; void main(){ vec4 wp = modelMatrix*vec4(position,1.); vWP = wp.xyz; gl_Position = projectionMatrix*viewMatrix*wp; }',
    fragmentShader: `uniform float uTime; varying vec3 vWP; ${GLSL_NOISE}
      void main(){ float c = caust(vWP.xz*0.02, uTime*0.3); float n = vnoise(vWP.xz*0.08 + uTime*0.1);
        float d = length(vWP.xz - cameraPosition.xz);
        vec3 col = mix(vec3(.2,.6,.7), vec3(.85,1.,1.), c*0.8 + n*0.2);
        gl_FragColor = vec4(col, smoothstep(160., 20., d) * 0.8); }`,
  });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), mat); m.rotation.x = Math.PI / 2; m.position.y = SURF; camFollow.add(m);
}

// ---------- 各站 ----------
let GATE;
function stationFish(s) {
  // 一圈珊瑚礁圍成的小谷地；海龜在附近游
  for (let k = 0; k < 6; k++) { const a = k / 6 * 6.28; const p = s.p.clone().add(new THREE.Vector3(Math.cos(a) * 12, 0, Math.sin(a) * 12)); add(pillarGeo(rr(2, 4), 0.45, true), marble, p.x, seabed(p.x, p.z) - 0.2, p.z, a); }
  crystal(at(s, 4, -6), 0x9dffd0, 0.8);
}
function stationShark(s) {
  const c = at(s, 6, 0);
  for (let k = 0; k < 8; k++) { const a = k / 8 * 6.28; const p = c.clone().add(new THREE.Vector3(Math.cos(a) * 14, 0, Math.sin(a) * 14)); add(pillarGeo(k % 2 ? 9 : rr(3, 6), 0.6, k % 2 === 0), marble, p.x, seabed(p.x, p.z) - 0.3, p.z, a); }
  // 沉船殘骸：傾斜的船身
  const hull = new THREE.Group();
  for (let i = 0; i < 14; i++) { const rib = new THREE.Mesh(new THREE.TorusGeometry(2.2, 0.12, 6, 20, Math.PI), new THREE.MeshStandardMaterial({ color: 0x4a3a2a, roughness: 1 })); rib.position.z = i * 0.7; rib.rotation.z = Math.PI; rib.castShadow = true; hull.add(rib); }
  const keel = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 10), new THREE.MeshStandardMaterial({ color: 0x3a2e22 })); keel.position.set(0, -2.2, 4.5); hull.add(keel);
  const hp = at(s, 12, 12); hull.position.set(hp.x, hp.y + 1.6, hp.z); hull.rotation.set(0.15, yawOf(s.t) + 0.9, 0.5); scene.add(hull);
  hull.updateMatrixWorld(true);
  OBST.custom.push(pushCapsule(new THREE.Vector3(0, -0.9, 0.3).applyMatrix4(hull.matrixWorld), new THREE.Vector3(0, -0.9, 8.8).applyMatrix4(hull.matrixWorld), 1.9));   // 沉船船身
}
function stationCurrent(s) {
  // 亂流：峽谷中間一條高速流動的粒子帶
  const N = 900, g = new THREE.BufferGeometry(), p = new Float32Array(N * 3), seeds = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) seeds.set([rand(), rand(), rand()], i * 3);
  g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  const pts = new THREE.Points(g, new THREE.PointsMaterial({ size: 0.12, color: 0xbff6ff, transparent: true, opacity: 0.0, depthWrite: false, blending: THREE.AdditiveBlending }));
  scene.add(pts);
  const c = curve.getPointAt(s.u);
  s.flow = 0;
  ANIM.push(t => {
    pts.material.opacity = 0.25 + s.flow * 0.6;
    for (let i = 0; i < N; i++) {
      const k = (seeds[i * 3] + t * (0.25 + s.flow * 0.6)) % 1, ang = seeds[i * 3 + 1] * 6.28 + t * 2, r = 1 + seeds[i * 3 + 2] * 5;
      const x = lerp(-25, 25, k);
      p[i * 3] = c.x + s.r.x * x + s.t.x * Math.cos(ang) * r; p[i * 3 + 1] = c.y + Math.sin(ang) * r * 0.6; p[i * 3 + 2] = c.z + s.r.z * x + s.t.z * Math.cos(ang) * r;
    }
    g.attributes.position.needsUpdate = true;
  });
  crystal(at(s, -6, 7), 0x7fa8ff, 0.9);
}
function stationTemple(s) {
  const c = at(s, 6, -14), ry = yawOf(s.t);
  add(new THREE.CylinderGeometry(11, 12, 1.4, 40), marble, c.x, c.y - 0.2, c.z);
  add(new THREE.CylinderGeometry(8, 8.5, 1, 40), marble, c.x, c.y + 0.9, c.z);
  for (let k = 0; k < 12; k++) { const a = k / 12 * 6.28; const p = new THREE.Vector3(c.x + Math.cos(a) * 9.5, 0, c.z + Math.sin(a) * 9.5); add(pillarGeo(k % 4 === 0 ? rr(2, 4) : 8, 0.55, k % 4 === 0), marble, p.x, c.y + 0.4, p.z, a); }
  // 破掉的圓頂
  const dome = new THREE.Mesh(new THREE.SphereGeometry(8.5, 40, 16, 0, Math.PI * 1.4, 0, Math.PI / 2), marble); dome.position.set(c.x, c.y + 8.4, c.z); dome.rotation.y = ry + 1; dome.castShadow = true; scene.add(dome);
  OBST.custom.push(pushSphere(new THREE.Vector3(c.x, c.y + 8.4, c.z), 8.5, c.y + 8.1));   // 圓頂：上半球
  const ring = new THREE.Mesh(new THREE.TorusGeometry(8.8, 0.35, 8, 60), gold); ring.rotation.x = Math.PI / 2; ring.position.set(c.x, c.y + 8.4, c.z); scene.add(ring);
  // 中央手持三叉戟的雕像（簡化）
  const statue = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.3, 4, 16), marble); body.position.y = 3.5; statue.add(body);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.75, 20, 14), marble); head.position.y = 6.2; statue.add(head);
  const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 2.4, 8), marble); arm.position.set(1.1, 4.8, 0); arm.rotation.z = -0.5; statue.add(arm);
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 7, 8), gold); shaft.position.set(1.8, 5, 0); statue.add(shaft);
  for (const dx of [-0.35, 0, 0.35]) { const prong = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.9, 6), gold); prong.position.set(1.8 + dx, 8.8, 0); statue.add(prong); }
  statue.position.set(c.x, c.y + 1.4, c.z); statue.rotation.y = ry + Math.PI / 2; statue.traverse(o => { if (o.isMesh) o.castShadow = true; }); scene.add(statue);
  crystal(at(s, 2, -5), 0x6ff6ff, 1.1);
  // 發光魚（魚叉目標）
  const gmat = new THREE.MeshStandardMaterial({ color: 0x103040, emissive: 0x8ffcff, emissiveIntensity: 3 });
  GLOWS.push({ m: gmat, base: 3, sp: 2 });
  const gf = new THREE.Mesh(fishGeo(1, 0.35, ['#ffffff', '#ffffff']), gmat); scene.add(gf);
  const cc = curve.getPointAt(s.u).add(s.t.clone().multiplyScalar(10));
  ANIM.push(t => { gf.position.set(cc.x + Math.cos(t * 0.6) * 4, cc.y + 1 + Math.sin(t * 1.3), cc.z + Math.sin(t * 0.6) * 4); gf.rotation.y = -t * 0.6; gf.scale.setScalar(0.8); });
}
function stationGate(s) {
  const c = at(s, 12, 0), ry = yawOf(s.t);
  const g = new THREE.Group(); g.position.copy(c); g.rotation.y = ry; scene.add(g);
  // 巨大石環＋金色鑲邊
  const blocks = []; for (let k = 0; k < 30; k++) { const a = k / 30 * Math.PI * 2; blocks.push(new THREE.BoxGeometry(1.7, 1.5, 2).translate(0, 7.5, 0).rotateZ(a)); }
  const ring = new THREE.Mesh(mergeGeometries(blocks), marble); ring.position.y = 9; ring.castShadow = true; g.add(ring);
  OBST.custom.push(pushTorus(c.clone().add(new THREE.Vector3(0, 9, 0)), new THREE.Vector3(Math.sin(ry), 0, Math.cos(ry)), 7.5, 1.1));   // 城門石環：撞石頭會擋，從中間穿過去可以
  const rim = new THREE.Mesh(new THREE.TorusGeometry(6.6, 0.18, 8, 120), gold); rim.position.y = 9; g.add(rim);
  const base = new THREE.Mesh(blockWall(8, 3, 1.4, 0.8, 3, 0), marble); base.castShadow = true; g.add(base);
  const pmat = new THREE.MeshBasicMaterial({ map: runeTex('#8ff5ff'), transparent: true, opacity: 0.3, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
  const portal = new THREE.Mesh(new THREE.CircleGeometry(6.5, 64), pmat); portal.position.y = 9; g.add(portal);
  GATE = { power: 0.3, target: 0.3 };
  ANIM.push(t => { pmat.opacity = GATE.power * (0.75 + 0.25 * Math.sin(t * 2)); portal.rotation.z = t * 0.12; });
  // 兩側巨柱
  for (const sd of [-1, 1]) { const p = at(s, 12, sd * 11); add(pillarGeo(16, 1.1), marble, p.x, p.y - 0.5, p.z, ry); }
  // 盆地裡的城市剪影（遠，靠霧淡出）
  const city = new THREE.Group(); scene.add(city);
  const cityC = END.clone().add(END_DIR.clone().multiplyScalar(70)); cityC.y = seabed(cityC.x, cityC.z);
  for (let i = 0; i < 60; i++) {
    const a = rand() * 6.28, r = rr(8, 70), x = cityC.x + Math.cos(a) * r, z = cityC.z + Math.sin(a) * r, y = seabed(x, z);
    const h = rr(6, 30) * (1 - r / 110);
    const t = rand();
    if (t < 0.4) { add(new THREE.CylinderGeometry(rr(1.5, 3), rr(2, 3.5), h, 16), marble, x, y + h / 2, z); add(new THREE.SphereGeometry(rr(2, 3.5), 20, 10, 0, 6.28, 0, Math.PI / 2), gold, x, y + h, z, 0, false); }
    else if (t < 0.7) add(pillarGeo(h, rr(0.6, 1.2), rand() < 0.3), marble, x, y, z);
    else add(new THREE.BoxGeometry(rr(4, 9), h * 0.5, rr(4, 9)), marble, x, y + h * 0.25, z, rand());
  }
  // 中央大圓頂神殿＋光柱
  add(new THREE.CylinderGeometry(14, 16, 10, 40), marble, cityC.x, cityC.y + 5, cityC.z);
  add(new THREE.SphereGeometry(14, 40, 20, 0, 6.28, 0, Math.PI / 2), gold, cityC.x, cityC.y + 10, cityC.z, 0, false);
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 2.5, 60, 24, 1, true), new THREE.MeshBasicMaterial({ color: 0x9ffcff, transparent: true, opacity: 0.25, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
  beam.position.set(cityC.x, cityC.y + 50, cityC.z); scene.add(beam);
  crystal(new THREE.Vector3(cityC.x, cityC.y + 24, cityC.z), 0x9ffcff, 3);
}

// ---------- 小機關：海燈、巨蚌、氣泡泉 ----------
// 每個機關有 s.fx(dt, t, act, p, prog)：act 這站正在做、p 這一下的進度、prog 這組完成幾成；做完（s.solved）就維持完成的樣子
function stationLantern(s) {
  const c = at(s, 2.5, -4.2);
  add(pillarGeo(2.4, 0.32, false), marble, c.x, c.y - 0.15, c.z);
  const mat = new THREE.MeshStandardMaterial({ color: 0x0c2830, emissive: 0x7ff0ff, emissiveIntensity: 0.05, roughness: 0.2, metalness: 0.1 });
  const orb = new THREE.Mesh(new THREE.IcosahedronGeometry(0.42, 3), mat); orb.position.set(c.x, c.y + 2.75, c.z); scene.add(orb);
  // 一圈小光點，點亮時繞著燈轉
  const sparks = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(Array.from({ length: 40 * 3 }, () => rr(-1, 1)), 3)),
    new THREE.PointsMaterial({ size: 0.09, color: 0xbffcff, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
  sparks.position.copy(orb.position); scene.add(sparks);
  s.focus = orb.position.clone();
  let lv = 0;
  s.fx = (dt, t, act, p, prog) => {
    const goal = s.solved ? 1 : act ? prog * 0.75 + p * 0.25 : lv;
    lv = lerp(lv, Math.max(goal, s.solved ? 1 : 0), Math.min(1, dt * 3));
    mat.emissiveIntensity = 0.05 + lv * 3.5 * (0.85 + 0.15 * Math.sin(t * 2));
    sparks.material.opacity = lv * 0.9; sparks.rotation.y = t * 0.8; sparks.scale.setScalar(0.8 + lv * 0.8);
  };
}
function stationClam(s) {
  const c = at(s, 2.5, -4.2), g = new THREE.Group(); g.position.copy(c); g.rotation.y = yawOf(s.t); scene.add(g);
  // 殼：半球壓扁＋放射狀的稜
  const shellGeo = (() => {
    const geo = new THREE.SphereGeometry(1.5, 48, 12, 0, Math.PI * 2, 0, Math.PI / 2), pp = geo.attributes.position, v = new THREE.Vector3();
    for (let i = 0; i < pp.count; i++) { v.fromBufferAttribute(pp, i); const a = Math.atan2(v.z, v.x), f = 1 + 0.06 * Math.abs(Math.sin(a * 9)); v.x *= f; v.z *= f; v.y *= 0.38; pp.setXYZ(i, v.x, v.y, v.z); }
    geo.computeVertexNormals(); return geo;
  })();
  const smat = seaMat(new THREE.MeshStandardMaterial({ color: 0xe8b8c8, roughness: 0.5, side: THREE.DoubleSide }), { algae: 0.4, algaeCol: '#6b5a7a' });
  const bottom = new THREE.Mesh(shellGeo, smat); bottom.scale.y = -1; bottom.position.y = 0.55; bottom.castShadow = true; g.add(bottom);
  const hinge = new THREE.Group(); hinge.position.set(0, 0.55, 1.45); g.add(hinge);
  const top = new THREE.Mesh(shellGeo, smat); top.position.set(0, 0, -1.45); top.castShadow = true; hinge.add(top);
  const inner = new THREE.Mesh(new THREE.CircleGeometry(1.42, 40).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xfbe3ea, roughness: 0.3, metalness: 0.2 })); inner.position.y = 0.56; g.add(inner);
  const pmat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff0e0, emissiveIntensity: 0.2, roughness: 0.1, metalness: 0.3 });
  const pearl = new THREE.Mesh(new THREE.SphereGeometry(0.28, 24, 16), pmat); pearl.position.y = 0.85; g.add(pearl);
  // 換成 Codex 用 Blender 建的巨蚌（有波浪狀的殼和藍綠色外套膜）；clam_top 的原點就在後緣鉸鏈，繞 x 轉就打開。
  // 載不到就留上面的半球殼，貼上 Codex 畫的蚌殼紋路
  let pearlY = 0.85;
  REEF.then(R => {
    if (!R) { tex('textures/clam_shell.jpg').then(t => { if (!t) return; t.wrapS = THREE.RepeatWrapping; t.repeat.set(3, 1); smat.map = t; smat.color.set(0xffffff); smat.needsUpdate = true; }); return; }
    const cmat = seaMat(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, side: THREE.DoubleSide, emissive: 0x101820 }), { algae: 0.25, algaeCol: '#6b5a7a' });
    g.remove(bottom, inner); hinge.remove(top);
    const b = new THREE.Mesh(R.clam_bottom.geometry, cmat); b.castShadow = b.receiveShadow = true; g.add(b);
    hinge.position.copy(R.clam_top.position);
    const tp = new THREE.Mesh(R.clam_top.geometry, cmat); tp.castShadow = true; hinge.add(tp);
    pearlY = 0.7; pearl.position.set(0, pearlY, -0.1);
  });
  s.focus = c.clone().add(new THREE.Vector3(0, 1, 0));
  let open = 0, glow = 0;
  s.fx = (dt, t, act, p, prog) => {
    const goal = s.solved ? 1 : act ? 0.12 + 0.6 * p * (0.4 + 0.6 * prog) : 0.05;
    open = lerp(open, goal, Math.min(1, dt * 4));
    glow = lerp(glow, s.solved ? 1 : 0, Math.min(1, dt * 1.5));
    hinge.rotation.x = open * 1.05;
    pmat.emissiveIntensity = 0.2 + glow * 2.5 + open * 0.5;
    pearl.position.y = pearlY + glow * (0.5 + 0.1 * Math.sin(t * 2));
  };
  s.reset = () => { s.solved = false; };
}
function stationGeyser(s) {
  const c = at(s, 2.5, -4.2);
  add(new THREE.CylinderGeometry(0.5, 1.6, 1.1, 14, 1, true), seaMat(new THREE.MeshStandardMaterial({ color: 0x4a4038, roughness: 0.95, side: THREE.DoubleSide }), { algae: 0.5, algaeCol: '#41594a' }), c.x, c.y + 0.4, c.z);
  const vmat = new THREE.MeshStandardMaterial({ color: 0x201010, emissive: 0xff7a3a, emissiveIntensity: 0.3 });
  const vent = new THREE.Mesh(new THREE.CircleGeometry(0.5, 20).rotateX(-Math.PI / 2), vmat); vent.position.set(c.x, c.y + 0.95, c.z); scene.add(vent);
  const N = 260, pos = new Float32Array(N * 3), seeds = Array.from({ length: N }, () => [rand(), rand(), rand()]);
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const bm = new THREE.PointsMaterial({ size: 0.14, color: 0xe8fcff, transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.AdditiveBlending });
  const bubbles = new THREE.Points(geo, bm); bubbles.frustumCulled = false; scene.add(bubbles);
  s.focus = c.clone().add(new THREE.Vector3(0, 3, 0));
  let pw = 0, h = 0;
  s.fx = (dt, t, act, p, prog) => {
    pw = lerp(pw, s.solved ? 0.3 : act ? 0.08 + p : 0.06, Math.min(1, dt * 3));
    h += dt * (0.3 + pw * 2.2);
    vmat.emissiveIntensity = 0.3 + pw * 2;
    for (let i = 0; i < N; i++) {
      const [a, b, d] = seeds[i], k = (a + h * (0.6 + b * 0.5)) % 1, top = 2 + pw * 9;
      const r = 0.15 + k * (0.4 + pw * 0.6) * d, ang = b * 6.28 + k * 3;
      pos[i * 3] = c.x + Math.cos(ang) * r; pos[i * 3 + 1] = c.y + 1 + k * top; pos[i * 3 + 2] = c.z + Math.sin(ang) * r;
    }
    bm.opacity = 0.25 + pw * 0.7;
    geo.attributes.position.needsUpdate = true;
  };
}

// ---------- 人魚（暫代：程序化） ----------
const hero = new THREE.Group(); scene.add(hero);
const mer = { kick: { value: 1 }, phase: { value: 0 } };   // phase：擺尾的相位，擺動快慢跟著出力的 kg
function mermaid() {
  const skin = new THREE.MeshStandardMaterial({ color: 0xf0c9a8, roughness: 0.55 });
  const scaleTex = canvasTex(256, (g, s) => {
    g.fillStyle = '#0f6f80'; g.fillRect(0, 0, s, s);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { const cx = x * 16 + (y % 2) * 8, cy = y * 16; const gr = g.createRadialGradient(cx, cy + 4, 1, cx, cy, 10); gr.addColorStop(0, '#5ff0e0'); gr.addColorStop(0.7, '#138a9a'); gr.addColorStop(1, '#0a4a60'); g.fillStyle = gr; g.beginPath(); g.arc(cx, cy, 9, 0, Math.PI); g.fill(); }
  }, 1);
  scaleTex.repeat.set(3, 6);
  const tailMat = new THREE.MeshStandardMaterial({ map: scaleTex, roughness: 0.3, metalness: 0.5, emissive: 0x053238, side: THREE.DoubleSide });
  // 海豚式擺尾：越靠尾端擺越大（mer.tailLen 換成 Blender 模型後會變長）
  mer.tailLen = { value: 1.5 };
  const kickPatch = sh => {
    sh.uniforms.uTime = U.uTime; sh.uniforms.uKick = mer.kick; sh.uniforms.uLen = mer.tailLen; sh.uniforms.uPhase = mer.phase;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime; uniform float uKick; uniform float uLen; uniform float uPhase;').replace('#include <begin_vertex>', `#include <begin_vertex>
      float tz = clamp(-position.z / uLen, 0., 1.);
      transformed.y += sin(uPhase - tz*3.2) * tz * tz * 0.38 * uKick;
      transformed.x *= 1. + 0.06 * sin(uPhase - tz*3.2 + 1.5) * tz * uKick;`);
  };
  tailMat.onBeforeCompile = kickPatch;
  // 鰭：沿鰭條的紋路，尾緣半透明
  const finTex = canvasTex(512, (g, s) => {
    const gr = g.createLinearGradient(0, 0, 0, s); gr.addColorStop(0, '#0e6f7e'); gr.addColorStop(0.55, '#3fd0d0'); gr.addColorStop(1, '#c8fff4');
    g.fillStyle = gr; g.fillRect(0, 0, s, s);
    for (let i = 0; i < 70; i++) { const x = i / 70 * s; g.strokeStyle = `rgba(10,60,80,${0.25 + 0.2 * (i % 2)})`; g.lineWidth = 2; g.beginPath(); g.moveTo(x, 0); g.bezierCurveTo(x, s * 0.4, x + 6, s * 0.7, x + 3, s); g.stroke(); }
  });
  const finAlpha = canvasTex(256, (g, s) => { const gr = g.createLinearGradient(0, 0, 0, s); gr.addColorStop(0, '#fff'); gr.addColorStop(0.6, '#ddd'); gr.addColorStop(1, '#555'); g.fillStyle = gr; g.fillRect(0, 0, s, s); }, 1, false);
  const finMat = new THREE.MeshStandardMaterial({ map: finTex, alphaMap: finAlpha, transparent: true, roughness: 0.35, metalness: 0.2, emissive: 0x0a5a60, emissiveIntensity: 0.6, side: THREE.DoubleSide, depthWrite: false });
  finMat.onBeforeCompile = kickPatch;
  mer.tailMat = tailMat; mer.finMat = finMat;
  // 尾巴：從腰到尾鰭，沿 -z 延伸（身體水平，頭朝 +z）
  const prof = []; for (let i = 0; i <= 20; i++) { const t = i / 20; prof.push(new THREE.Vector2(lerp(0.17, 0.035, Math.pow(t, 0.9)) * (1 + 0.15 * Math.sin(t * 3.14)), -t * 1.25)); }
  const tail = new THREE.LatheGeometry(prof, 20); tail.rotateX(Math.PI / 2); tail.scale(1.1, 0.85, 1);
  const fin = new THREE.Shape(); fin.moveTo(0, 0); fin.bezierCurveTo(0.35, -0.1, 0.6, -0.35, 0.55, -0.6); fin.bezierCurveTo(0.3, -0.42, 0.12, -0.38, 0, -0.3); fin.bezierCurveTo(-0.12, -0.38, -0.3, -0.42, -0.55, -0.6); fin.bezierCurveTo(-0.6, -0.35, -0.35, -0.1, 0, 0);
  const finG = new THREE.ShapeGeometry(fin, 16); finG.rotateX(-Math.PI / 2); finG.translate(0, 0, -1.22);
  const tailMesh = new THREE.Mesh(mergeGeometries([tail.toNonIndexed(), finG.toNonIndexed()].map(g => { g.deleteAttribute('uv'); return g; })), tailMat);
  // 重算 uv 給鱗片
  { const p = tailMesh.geometry.attributes.position, uv = new Float32Array(p.count * 2); for (let i = 0; i < p.count; i++) { uv[i * 2] = Math.atan2(p.getY(i), p.getX(i)) / 6.28 + 0.5; uv[i * 2 + 1] = -p.getZ(i); } tailMesh.geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); }
  tailMesh.castShadow = true;
  hero.add(tailMesh);
  mer.tailMesh = tailMesh;
  // 上半身：胸、頭、頭髮、手臂（往前伸，像在游）
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 0.32, 6, 16), skin); torso.rotation.x = Math.PI / 2; torso.position.z = 0.3; torso.scale.set(1.15, 1, 0.8); hero.add(torso);
  const top = new THREE.Mesh(new THREE.CapsuleGeometry(0.15, 0.1, 6, 14), new THREE.MeshStandardMaterial({ color: 0xd8a441, metalness: 0.7, roughness: 0.35 })); top.rotation.x = Math.PI / 2; top.position.set(0, -0.04, 0.42); top.scale.set(1.25, 0.9, 0.55); hero.add(top);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 20, 16), skin); head.position.set(0, 0.08, 0.75); hero.add(head);
  const hairMat = new THREE.MeshStandardMaterial({ color: 0xb3402f, roughness: 0.6 });
  mer.hair = [];
  for (let i = 0; i < 9; i++) { const a = (i / 8 - 0.5) * 1.6; const strand = new THREE.Mesh(new THREE.CapsuleGeometry(0.045, 0.55, 4, 8), hairMat); const pivot = new THREE.Group(); pivot.position.set(Math.sin(a) * 0.1, 0.16, 0.74); strand.position.set(0, 0, -0.3); strand.rotation.x = Math.PI / 2; pivot.add(strand); hero.add(pivot); mer.hair.push({ pivot, ph: i * 0.5, a }); }
  const cap = new THREE.Mesh(new THREE.SphereGeometry(0.14, 20, 12, 0, 6.28, 0, Math.PI * 0.55), hairMat); cap.position.copy(head.position); cap.rotation.x = -0.6; hero.add(cap);
  mer.arms = [1, -1].map(sd => { const pv = new THREE.Group(); pv.position.set(0.2 * sd, 0.02, 0.5); const a = new THREE.Mesh(new THREE.CapsuleGeometry(0.045, 0.45, 4, 8), skin); a.position.z = 0.26; a.rotation.x = Math.PI / 2; pv.add(a); hero.add(pv); return { pv, sd }; });
  mer.old = [torso, top, head, cap, ...mer.hair.map(h => h.pivot), ...mer.arms.map(a => a.pv)];
  hero.traverse(o => { if (o.isMesh) o.castShadow = true; });
  hero.scale.setScalar(1.6);
  // 模型（身體 9 MB、尾巴）載完才顯示人魚，不然一開始會先看到程序化的暫代人魚；載入失敗才用暫代的
  hero.visible = false;
  mer.loaded = Promise.allSettled([loadTail(), loadBody(skin)]).then(() => { hero.visible = true; });
}

// ---------- 人魚上半身：Blender 蒙皮模型（models/mermaid_tail/body.glb，由 make_body.py 產生） ----------
// 骨頭用「模型空間的旋轉」來擺：setDelta(骨, R) → 這根骨頭相對上一層多轉 R。
// 手臂用兩節 IK：給手要到的位置，手肘自動算（跟教練框同一套）。
const _q = new THREE.Quaternion(), _v = new THREE.Vector3();
async function loadBody(skinMat) {
  try {
    // 膚色：偏暖的蜜桃色＋自發光補一點血色，水裡的藍綠光才不會把皮膚壓成灰白
    mer.skin2 = new THREE.MeshStandardMaterial({ color: 0xf5b48e, roughness: 0.45, emissive: 0x6a2612, emissiveIntensity: 0.5 });
    // v3：現成的角色模型（Quaternius Animated Woman，CC0），有自己的頭、臉和頭髮；網址加 ?v2 退回自己拼的版本
    // v4：VRoid 的現成女生角色（Sendagaya Shino，CC0），臉和長髮都是原模型的；?v3 退回上一版
    // v5：MakeHuman 產生的寫實歐美女生＋現成的長髮和運動內衣（來源與授權見 models/mermaid_tail/source_makehuman）；?v4 退回 VRoid 版
    const V3 = !Q.has('v2'), V4 = V3 && !Q.has('v3'), V5 = V4 && !Q.has('v4');
    const gl = await new GLTFLoader().loadAsync('models/mermaid_tail/' + (V5 ? 'body_v5.glb' : V4 ? 'body_v4.glb' : V3 ? 'body_v3.glb' : 'body.glb'));
    // v3 的材質照名字換成海底用的顏色（水裡的藍綠光會把顏色壓灰，所以都補一點自發光）
    const STYLE = {
      Skin: mer.skin2,
      Red: new THREE.MeshStandardMaterial({ color: 0xb0321c, roughness: 0.4, emissive: 0x4a0f05, emissiveIntensity: 0.5 }),
      Brown: new THREE.MeshStandardMaterial({ color: 0x2a140a, roughness: 0.6 }),
      LimeGreen: new THREE.MeshPhysicalMaterial({ color: 0xf2a8b8, roughness: 0.35, metalness: 0.1, iridescence: 0.7, iridescenceIOR: 1.4, sheen: 0.5, sheenColor: new THREE.Color(0xffe0f0), emissive: 0x3a1020, emissiveIntensity: 0.35 }),
      EyeWhite: new THREE.MeshStandardMaterial({ color: 0xfbf6f0, roughness: 0.3, emissive: 0x55504a, emissiveIntensity: 0.6 }),
      Iris: new THREE.MeshStandardMaterial({ color: 0x1f8f9a, roughness: 0.3, emissive: 0x0a4048, emissiveIntensity: 0.6 }),
      Pupil: new THREE.MeshStandardMaterial({ color: 0x0b1418, roughness: 0.2 }),
      Lips: new THREE.MeshStandardMaterial({ color: 0xd9606a, roughness: 0.35, emissive: 0x5a1820, emissiveIntensity: 0.5 }),
      Gold: new THREE.MeshStandardMaterial({ color: 0xe0b050, metalness: 0.8, roughness: 0.3, emissive: 0x4a3008, emissiveIntensity: 0.5 }),
    };
    const root = gl.scene; root.updateMatrixWorld(true);
    const B = {}, rest = {}, hairB = [];
    root.traverse(o => {
      if (o.isBone) {
        B[o.name] = o;
        if (o.name.startsWith('Hair_')) { let d = 0; for (let q = o.parent; q && q.name.startsWith('Hair_'); q = q.parent) d++; hairB.push({ b: o, q: o.quaternion.clone(), d, ph: hairB.length * 1.7 }); }
        rest[o.name] = { local: o.quaternion.clone(), W: o.getWorldQuaternion(new THREE.Quaternion()), pos: o.getWorldPosition(new THREE.Vector3()) };
      }
      if (o.isSkinnedMesh) {
        if (V5) {   // 貼圖照用；水裡的藍綠光會把膚色壓灰，用同一張貼圖補自發光
          const m = o.material, n = m.name || '';
          m.metalness = 0; m.roughness = 0.6;
          m.transparent = false; m.depthWrite = true; m.alphaTest = 0;   // 匯出時被標成半透明，會看穿到頭的內側，全部改回不透明
          if (m.map) { m.emissiveMap = m.map; m.emissive = new THREE.Color(n.includes('body') ? 0x8a6a5a : 0x666666); }
          if (/long01|eyebrow|eyelash/.test(n)) { m.alphaTest = 0.3; m.side = THREE.DoubleSide; }
          // 身體在魚尾上緣以下的部分不畫（藏在魚尾裡；不然動作時臀部會從縫裡穿出來）
          if (n.includes('body')) m.onBeforeCompile = sh => {
            sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying float vBindZ;').replace('#include <begin_vertex>', `#include <begin_vertex>
vBindZ = position.z;
// 耳朵往頭內收：原本耳朵外緣離頭髮內側不到 5 mm，髮絲縫隙會透出一片白白的耳朵
if (position.z > 0.585 && position.z < 0.69 && position.y > -0.12 && position.y < -0.015 && abs(position.x) > 0.068)
  transformed.x = sign(position.x) * (0.068 + (abs(position.x) - 0.068) * 0.25);`);
            sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vBindZ;').replace('void main() {', 'void main() {\n  if (vBindZ < -0.035) discard;');
          };
          if (n.includes('sport_bra')) { m.color.set(0x2fc4c0); m.emissive = new THREE.Color(0x0e4a4a); m.roughness = 0.5; }   // 運動內衣染成海水綠
        } else if (V4) {   // 原模型的貼圖照用；水裡偏暗，用同一張貼圖補一點自發光
          const m = o.material;
          if (m.isMeshStandardMaterial) { m.roughness = 0.75; m.metalness = 0; if (m.map) { m.emissiveMap = m.map; m.emissive = new THREE.Color(0x777777); } }
          m.color.multiplyScalar(0.8);   // 原模型的材質不吃燈光，白色會過曝發光，壓暗一點
        } else o.material = V3 ? (STYLE[o.material.name] || o.material) : mer.skin2;
        o.castShadow = true; o.frustumCulled = false;
      }
    });
    const child = { Spine: 'Chest', Chest: 'Neck', Neck: 'Head', UpperArm_L: 'ForeArm_L', ForeArm_L: 'Hand_L', UpperArm_R: 'ForeArm_R', ForeArm_R: 'Hand_R' };
    for (const [a, b] of Object.entries(child)) rest[a].dir = rest[b].pos.clone().sub(rest[a].pos).normalize();
    const L1 = rest.UpperArm_L.pos.distanceTo(rest.ForeArm_L.pos), L2 = rest.ForeArm_L.pos.distanceTo(rest.Hand_L.pos);

    if (!V3) {
    // 頭：蛋形臉、眼睛、鼻子；頭髮：頭頂罩＋長髮帶（著色器飄動）
    const headPos = rest.Head.pos.clone().add(new THREE.Vector3(0, 0.03, 0.11));
    // 臉畫在貼圖上：球的兩極轉到頭頂/下巴，臉在赤道上（u=0.25），比較不會變形
    const face = canvasTex(1024, (g, S) => {
      g.scale(S / 512, S / 256);   // 以 512x256 座標作畫：橫 512 = 繞頭一圈，直 256 = 頭頂到下巴（兩個方向每弧度一樣多像素）
      g.fillStyle = '#f5b48e'; g.fillRect(0, 0, 512, 512);
      const cx = 128, cy = 131;
      // 腮紅
      for (const s of [1, -1]) { const r = g.createRadialGradient(cx + 34 * s, cy + 30, 2, cx + 34 * s, cy + 30, 26); r.addColorStop(0, 'rgba(235,110,110,.45)'); r.addColorStop(1, 'rgba(235,110,110,0)'); g.fillStyle = r; g.fillRect(cx - 80, cy - 20, 160, 100); }
      for (const s of [1, -1]) {
        const ex = cx + 27 * s, ey = cy;
        // 眼白（杏仁形）
        g.fillStyle = '#fbf6f0'; g.beginPath(); g.moveTo(ex - 15, ey); g.quadraticCurveTo(ex, ey - 13, ex + 15, ey); g.quadraticCurveTo(ex, ey + 9, ex - 15, ey); g.fill();
        // 虹膜＋瞳孔＋反光
        g.save(); g.clip();
        g.fillStyle = '#1f8f9a'; g.beginPath(); g.arc(ex + 1 * s, ey - 1, 8.5, 0, 7); g.fill();
        g.fillStyle = '#0b2f38'; g.beginPath(); g.arc(ex + 1 * s, ey - 1, 4, 0, 7); g.fill();
        g.fillStyle = '#fff'; g.beginPath(); g.arc(ex + 3.5 * s, ey - 4, 2.2, 0, 7); g.fill();
        g.restore();
        // 上眼線＋睫毛
        g.strokeStyle = '#3a1810'; g.lineWidth = 2.6; g.lineCap = 'round';
        g.beginPath(); g.moveTo(ex - 16 * s, ey + 1); g.quadraticCurveTo(ex, ey - 15, ex + 17 * s, ey - 3); g.stroke();
        g.lineWidth = 1.6; g.beginPath(); g.moveTo(ex + 15 * s, ey - 3); g.lineTo(ex + 21 * s, ey - 8); g.stroke();
        // 眉毛（髮色）
        g.strokeStyle = '#8a2c1c'; g.lineWidth = 3.2; g.beginPath(); g.moveTo(ex - 13 * s, ey - 19); g.quadraticCurveTo(ex + 2 * s, ey - 27, ex + 16 * s, ey - 20); g.stroke();
      }
      // 鼻子：只畫陰影和鼻孔
      g.strokeStyle = 'rgba(150,70,50,.45)'; g.lineWidth = 2; g.beginPath(); g.moveTo(cx - 3, cy + 6); g.quadraticCurveTo(cx - 6, cy + 24, cx - 2, cy + 30); g.stroke();
      g.fillStyle = 'rgba(120,50,40,.5)'; for (const s of [1, -1]) { g.beginPath(); g.ellipse(cx + 4 * s, cy + 31, 2.6, 1.4, 0, 0, 7); g.fill(); }
      // 嘴唇
      g.fillStyle = '#d9606a'; g.beginPath(); g.moveTo(cx - 13, cy + 47); g.quadraticCurveTo(cx - 6, cy + 41, cx, cy + 44); g.quadraticCurveTo(cx + 6, cy + 41, cx + 13, cy + 47); g.quadraticCurveTo(cx, cy + 57, cx - 13, cy + 47); g.fill();
      g.strokeStyle = 'rgba(110,30,40,.7)'; g.lineWidth = 1.4; g.beginPath(); g.moveTo(cx - 13, cy + 47); g.quadraticCurveTo(cx, cy + 50, cx + 13, cy + 47); g.stroke();
      g.fillStyle = 'rgba(255,255,255,.35)'; g.beginPath(); g.ellipse(cx + 3, cy + 51, 4, 1.5, 0, 0, 7); g.fill();
    }, 1);
    face.wrapS = face.wrapT = THREE.ClampToEdgeWrapping;
    const skullGeo = new THREE.SphereGeometry(0.112, 48, 32); skullGeo.rotateX(Math.PI / 2);
    const skull = new THREE.Mesh(skullGeo, new THREE.MeshStandardMaterial({ map: face, roughness: 0.45, emissive: 0x6a2612, emissiveIntensity: 0.5 }));
    skull.scale.set(0.82, 0.92, 1.1); skull.position.copy(headPos); root.add(skull);
    // 小小的鼻樑，讓側面有輪廓
    const nose = new THREE.Mesh(new THREE.SphereGeometry(0.0075, 10, 8), mer.skin2); nose.scale.set(0.9, 0.8, 1.7); nose.position.copy(headPos).add(new THREE.Vector3(0, -0.097, -0.014)); root.add(nose);
    // ---------- 頭髮：有髮際線的頭皮層＋一縷一縷的髮束（沿頭形往下、避開身體、尾端飄） ----------
    // 頭部橢球（跟 skull 一樣）：az=0 是臉、±π 是後腦；el=0 赤道、π/2 頭頂
    const AX = new THREE.Vector3(0.112 * 0.82, 0.112 * 0.92, 0.112 * 1.1);
    const hdir = (az, el) => new THREE.Vector3(Math.sin(az) * Math.cos(el), -Math.cos(az) * Math.cos(el), Math.sin(el));
    const surf = (az, el, r) => headPos.clone().add(hdir(az, el).multiply(AX).multiplyScalar(r));
    const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    const hairline = az => lerp(0.66 - 0.2 * (az / 0.9) ** 2, -0.75, sstep(0.75, 2.1, Math.abs(az)));   // 額頭中間高、兩邊圓弧往下，耳後到後頸低
    const streak = (alpha) => canvasTex(512, (g, S) => {
      g.fillStyle = alpha ? '#000' : '#8e2e1d'; g.fillRect(0, 0, S, S);
      for (let i = 0; i < 260; i++) {
        const x = rand() * S, w = 1 + rand() * 3;
        if (alpha) { g.fillStyle = `rgba(255,255,255,${0.5 + rand() * 0.5})`; g.fillRect(x, 0, w, S * (0.75 + rand() * 0.25)); }
        else { const l = rand(); g.fillStyle = l < 0.35 ? 'rgba(90,24,14,.6)' : l < 0.8 ? 'rgba(190,74,48,.55)' : 'rgba(240,140,100,.5)'; g.fillRect(x, 0, w, S); }
      }
      // 透明圖：髮尾漸漸變細；顏色圖：一圈光澤
      const gr = g.createLinearGradient(0, 0, 0, S);
      if (alpha) { gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(0.7, 'rgba(0,0,0,0)'); gr.addColorStop(1, 'rgba(0,0,0,1)'); }
      else { gr.addColorStop(0, 'rgba(255,170,120,0)'); gr.addColorStop(0.25, 'rgba(255,170,120,.28)'); gr.addColorStop(0.4, 'rgba(255,170,120,0)'); }
      g.fillStyle = gr; g.fillRect(0, 0, S, S);
    }, 1, !alpha);
    const hairTex = streak(false), hairAlpha = streak(true);
    // 頭皮層：從髮際線長到頭頂，後腦稍微蓬一點
    let cap;
    {
      const NA = 64, NE = 16, pos = [], uv = [], idx = [];
      for (let i = 0; i <= NA; i++) for (let j = 0; j <= NE; j++) {
        const az = (i / NA * 2 - 1) * Math.PI, t = j / NE, el = lerp(hairline(az), Math.PI / 2, t);
        const back = Math.max(0, -Math.cos(az)), r = 1.07 + 0.05 * back * Math.sin(t * Math.PI) + 0.02 * t;
        const q = surf(az, el, r); pos.push(q.x, q.y, q.z); uv.push(i / NA * 6, 1 - t);
      }
      for (let i = 0; i < NA; i++) for (let j = 0; j < NE; j++) { const a = i * (NE + 1) + j, b = a + NE + 1; idx.push(a, a + 1, b, b, a + 1, b + 1); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
      const capTex = hairTex.clone(); capTex.wrapS = THREE.RepeatWrapping; capTex.needsUpdate = true;
      cap = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: capTex, roughness: 0.42, metalness: 0.05, emissive: 0x3a0c04, emissiveIntensity: 0.45, side: THREE.DoubleSide }));
      cap.castShadow = true; root.add(cap);
    }
    // 髮束材質：貼圖＋透明邊（alphaTest，不用排序），著色器讓髮尾飄
    const hairMat = new THREE.MeshStandardMaterial({ map: hairTex, alphaMap: hairAlpha, alphaTest: 0.35, roughness: 0.42, metalness: 0.05, side: THREE.DoubleSide, emissive: 0x3a0c04, emissiveIntensity: 0.45 });
    hairMat.onBeforeCompile = sh => {
      sh.uniforms.uTime = U.uTime; sh.uniforms.uSwim = mer.kick;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime; uniform float uSwim; attribute float aAlong; attribute float aPh; attribute float aAmp;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          float k = pow(aAlong, 1.6) * aAmp;
          float wv = uTime * (1.6 + uSwim * 1.2) - aAlong * 4.0 + aPh;
          transformed.x += sin(wv) * k * 0.07;
          transformed.y += (0.5 + 0.5 * sin(wv * 0.8 + 1.3)) * k * 0.06;
          transformed.z += cos(wv * 0.6) * k * 0.02;`);
    };
    const pushOut = p => {
      const q = p.clone().sub(headPos).divide(AX).divideScalar(1.07);
      if (q.length() < 1) p.copy(headPos).add(q.normalize().multiply(AX).multiplyScalar(1.07));
      if (p.z < headPos.z - 0.06) { // 脖子、肩背、胸：用橢圓擋住，頭髮不會插進身體
        const wx = p.z > 0.5 ? 0.06 : 0.19, wy = p.z > 0.5 ? 0.07 : 0.15;
        const ex = p.x / wx, ey = (p.y - 0.018) / wy, d = Math.hypot(ex, ey);
        if (d < 1) { p.x = ex / d * wx; p.y = 0.018 + ey / d * wy; }
      }
    };
    const strands = [];
    let sid = 0;
    // 一縷頭髮：從頭皮 (az, el) 長出，先貼著頭形往下，再慢慢轉成往 -z（直立時是往下垂，游泳時是往後飄）
    function strand(az, el, len, w, lean, amp, steer) {
      const N = 18, pts = [surf(az, el, 1.06)];
      const d = hdir(az, el).multiplyScalar(0.25).add(new THREE.Vector3(0, 0, -1)).normalize();
      if (steer) d.add(steer).normalize();
      const goal = new THREE.Vector3(lean.x, lean.y, -1).normalize();
      for (let i = 1; i <= N; i++) {
        d.lerp(goal, 0.18 + 0.3 * i / N).normalize();
        const p = pts[i - 1].clone().addScaledVector(d, len / N); pushOut(p); pts.push(p);
      }
      const pos = [], uv = [], al = [], ph = [], am = [], idx = [];
      const P = sid * 1.37, col = (sid++ % 4) * 0.25;
      for (let i = 0; i <= N; i++) {
        const p = pts[i], tan = pts[Math.min(N, i + 1)].clone().sub(pts[Math.max(0, i - 1)]).normalize();
        const out = new THREE.Vector3(p.x - headPos.x, p.y - headPos.y, 0); if (out.lengthSq() < 1e-6) out.set(0, 1, 0); out.normalize();
        const side = new THREE.Vector3().crossVectors(tan, out).normalize();
        const t = i / N, ww = w * (1 - 0.65 * t) * (0.7 + 0.3 * Math.sin(Math.min(1, t * 4) * Math.PI / 2));
        for (const [k, c] of [[-1, 0], [0, 1], [1, 0]]) {   // 三個點，中間微凸，橫截面像一片彎的髮片
          const q = p.clone().addScaledVector(side, k * ww / 2).addScaledVector(out, c * ww * 0.18);
          pos.push(q.x, q.y, q.z); uv.push(col + (k + 1) / 2 * 0.25, 1 - t); al.push(t); ph.push(P); am.push(amp);
        }
      }
      for (let i = 0; i < N; i++) for (let k = 0; k < 2; k++) { const a = i * 3 + k, b = a + 3; idx.push(a, b, a + 1, a + 1, b, b + 1); }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setAttribute('aAlong', new THREE.Float32BufferAttribute(al, 1)); g.setAttribute('aPh', new THREE.Float32BufferAttribute(ph, 1)); g.setAttribute('aAmp', new THREE.Float32BufferAttribute(am, 1));
      g.setIndex(idx); g.computeVertexNormals(); strands.push(g);
    }
    const rr2 = (a, b) => a + rand() * (b - a);
    // 後面和兩側的主髮量（兩層）：az 從左耳經後腦到右耳
    for (let layer = 0; layer < 2; layer++) for (let i = 0; i < 26; i++) {
      const f = i / 25 * 2 - 1, az = Math.sign(f || 1) * (0.95 + Math.abs(f) * (Math.PI - 0.95)) + rr2(-0.06, 0.06);
      const back = Math.max(0, -Math.cos(az));
      strand(az, lerp(0.95, 0.35, layer) + rr2(-0.1, 0.1), rr2(0.5, 0.78) * (0.85 + 0.25 * back) - layer * 0.05, rr2(0.05, 0.075),
        new THREE.Vector3(Math.sin(az) * 0.18, 0.1 * back + 0.04, 0), 1 + layer * 0.2);
    }
    // 臉旁兩縷：從太陽穴垂到肩膀前面
    for (const sd of [1, -1]) for (let i = 0; i < 3; i++)
      strand(sd * (1.05 + i * 0.12), 0.45 - i * 0.05, rr2(0.42, 0.55), 0.045, new THREE.Vector3(sd * 0.22, -0.16, 0), 0.8);
    // 側分瀏海：短的，從分線往一邊橫掃過額頭，停在眉毛上面（不遮眼睛）
    for (let i = 0; i < 6; i++)
      strand(0.34 - i * 0.11, 1.02 - i * 0.025, 0.055 + i * 0.006, 0.055, new THREE.Vector3(-0.6, -0.3, 0), 0.1, new THREE.Vector3(-1.4, -0.45, -0.05));
    const hair = new THREE.Mesh(mergeGeometries(strands), hairMat); root.add(hair);
    // 頭（臉、頭髮、鼻子）掛在一個以脖子頂端為中心的群組，整體縮小一點，跟 v2 的身體比例比較合
    const headG = new THREE.Group(); B.Head.add(headG);
    for (const m of [skull, cap, hair, nose]) headG.attach(m);
    headG.scale.setScalar(0.88);

    // 貝殼胸罩：兩片扇貝（放射肋紋＋波浪邊），加一條繞胸的細帶，掛在胸骨上跟著動
    {
      const shellGeo = () => {
        const NR = 10, NT = 40, R = 0.1, SPAN = 1.1, pos = [], col = [], idx = [];
        for (let i = 0; i <= NR; i++) for (let j = 0; j <= NT; j++) {
          const r = i / NR, th = (j / NT * 2 - 1) * SPAN;
          const edge = R * (1 + 0.035 * Math.cos(th * 11)) * r;
          const rib = Math.abs(Math.sin(th * 5.5)) ** 0.6;
          const bulge = 0.042 * (1 - r * r) ** 0.8 + 0.004 * rib * r;
          pos.push(Math.sin(th) * edge, -bulge, Math.cos(th) * edge - 0.03);
          const c = 0.78 + 0.22 * rib - 0.12 * r;
          col.push(c, c * 0.86, c * 0.9);
        }
        for (let i = 0; i < NR; i++) for (let j = 0; j < NT; j++) { const a = i * (NT + 1) + j, b = a + NT + 1; idx.push(a, b, a + 1, b, b + 1, a + 1); }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
        g.setIndex(idx); g.computeVertexNormals(); return g;
      };
      const shellMat = new THREE.MeshPhysicalMaterial({ color: 0xf2a8b8, vertexColors: true, roughness: 0.35, metalness: 0.1, iridescence: 0.7, iridescenceIOR: 1.4, sheen: 0.5, sheenColor: new THREE.Color(0xffe0f0), emissive: 0x3a1020, emissiveIntensity: 0.35, side: THREE.DoubleSide });
      const cy = rest.Chest.pos.y;
      for (const s of [1, -1]) {
        const sh = new THREE.Mesh(shellGeo(), shellMat);
        sh.position.set(0.072 * s, cy - 0.098, 0.375); sh.rotation.set(0.18, 0, s * 0.3);
        sh.castShadow = true; root.add(sh); B.Chest.attach(sh);
        // 殼底的小耳朵（扇貝鉸鏈）
        const ear = new THREE.Mesh(new THREE.SphereGeometry(0.014, 10, 8), shellMat); ear.scale.set(1.6, 0.6, 1);
        ear.position.set(0.072 * s, cy - 0.104, 0.342); root.add(ear); B.Chest.attach(ear);
      }
      const pearl = new THREE.MeshStandardMaterial({ color: 0xf4ead8, roughness: 0.25, metalness: 0.3, emissive: 0x2a2418, emissiveIntensity: 0.4 });
      const band = new THREE.Mesh(new THREE.TorusGeometry(0.168, 0.006, 8, 56), pearl);
      band.scale.set(1.03, 0.86, 1); band.position.set(0, cy - 0.004, 0.35); root.add(band); B.Chest.attach(band);
      const mid = new THREE.Mesh(new THREE.SphereGeometry(0.012, 12, 10), pearl); mid.position.set(0, cy - 0.11, 0.35); root.add(mid); B.Chest.attach(mid);
    }
    }
    // 手上的發光古環（到站做動作時才出現，對應玩家手上的健身環）
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.26, 0.016, 10, 56), new THREE.MeshStandardMaterial({ color: 0xffd77a, metalness: 0.9, roughness: 0.25, emissive: 0xffb040, emissiveIntensity: 0.8 }));
    ring.geometry.rotateX(Math.PI / 2); ring.visible = false; root.add(ring);

    for (const o of mer.old) hero.remove(o);
    mer.hair = []; mer.arms = [];
    hero.add(root);
    // 頭的碰撞球（環不能穿過頭）：球心記在 Head 骨頭的座標裡，頭轉動時跟著走
    // 環的碰撞球（環不能穿過頭和頭髮）：模型座標（z 頭、-y 前、+y 背），每顆球綁在一根骨頭上跟著動
    // v5 的長髮從頭頂垂到腰、貼在背後（y 0.04~0.08），所以頸後和上背也要擋，不然環拉到頭後會穿過頭髮
    const SPH = V5 ? [
      ['Head', 0, -0.085, 0.68, 0.13], ['Head', 0, -0.03, 0.63, 0.115],
      ['Neck', 0, 0.0, 0.55, 0.095], ['Neck', 0.075, 0.0, 0.57, 0.085], ['Neck', -0.075, 0.0, 0.57, 0.085], ['Chest', 0.06, -0.035, 0.46, 0.115], ['Chest', -0.06, -0.035, 0.46, 0.115],
      ['Chest', 0.06, -0.04, 0.35, 0.115], ['Chest', -0.06, -0.04, 0.35, 0.115],
      // 胸前、腹部、腰（旋轉肌群、毛毛蟲這類環在身前的動作，環不能套進肚子）
      ['Chest', 0.07, -0.11, 0.33, 0.1], ['Chest', -0.07, -0.11, 0.33, 0.1],
      ['Spine', 0.06, -0.08, 0.2, 0.1], ['Spine', -0.06, -0.08, 0.2, 0.1],
      ['Spine', 0.06, -0.075, 0.08, 0.1], ['Spine', -0.06, -0.075, 0.08, 0.1],
    ] : V4 ? [['Head', 0, -0.02, 0.675, 0.2]] : [['Head', 0, 0.03, 0.7, 0.19]];
    const coll = SPH.map(([bn, x, y, z, rad]) => ({ b: B[bn], c: B[bn].worldToLocal(root.localToWorld(new THREE.Vector3(x, y, z))), r: rad }));
    mer.rig = { B, rest, L1, L2, root, ring, up: 0, v3: V3, hairB, coll };
  } catch (e) { console.warn('body.glb 載入失敗，用程序化上半身', e); }
}
function setDelta(r, name, R) {
  const b = r.B[name], s = r.rest[name];
  b.quaternion.copy(s.local).multiply(_q.copy(s.W).invert()).multiply(R).multiply(s.W);
}
function ik(S, T, pole, L1, L2) {
  const toH = T.clone().sub(S), d = Math.min(toH.length(), L1 + L2 - 0.003), dir = toH.normalize();
  const a = (L1 * L1 + d * d - L2 * L2) / (2 * d), h = Math.sqrt(Math.max(0, L1 * L1 - a * a));
  const pl = pole.clone().normalize(); pl.sub(dir.clone().multiplyScalar(pl.dot(dir))).normalize();
  const E = S.clone().addScaledVector(dir, a).addScaledVector(pl, h), W = S.clone().addScaledVector(dir, d);
  return [E, W];
}
const rotX = a => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), a);
// 划水軌跡（相對肩膀，模型座標：x 外側、y 背、z 頭的方向）：前伸 → 外撥 → 往後推 → 貼身滑行 → 收回
const STROKE = [[0.12, -0.04, 0.47], [0.44, -0.07, 0.15], [0.3, -0.1, -0.24], [0.1, -0.07, -0.47], [0.1, -0.07, -0.47], [0.1, -0.17, 0.02]];
const strokeCurve = new THREE.CatmullRomCurve3(STROKE.map(p => new THREE.Vector3(...p)), true);
// 教練座標（y 上、z 前）→ 人魚模型座標（z 頭、-y 前）：繞 x 轉 90°
const RM = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2), RMi = RM.clone().invert();
const mapQ = q => RM.clone().multiply(q).multiply(RMi);
const ID = new THREE.Quaternion(), C_SH = new THREE.Vector3(0, 0.33, 0);
// 人魚手上的環照真實比例縮小：健身環直徑約 30 cm、手臂（肩到腕）約 55 cm；教練框的環是直徑≈手臂長，所以乘 0.6
// 握在環上的手跟著往環中心收（教練框的環不變）；?ringf=1 退回原大小
const RING_F = Q.has('ringf') ? +Q.get('ringf') : 0.6;
const _hq = new THREE.Quaternion(), _he = new THREE.Euler(), ID_V = new THREE.Vector3();
function poseRig(t, swimming, cp) {
  const r = mer.rig; if (!r || Q.has('rest')) return;
  r.up = lerp(r.up, swimming ? 0 : 1, 0.04);
  const up = r.up, sw = 1 - up;
  // 游泳：脊椎跟著尾巴的波往前傳、頭抬起來看前方；到站：照教練的姿勢（胸、頭、兩手、環）
  const cq = ID.clone().slerp(mapQ(cp.chestQ), up), hq = mapQ(cp.headQ), hHalf = ID.clone().slerp(hq, up * 0.5);
  const ph = mer.phase.value;
  const Rs = rotX(sw * 0.08 * Math.sin(ph + 0.9));
  const Rc = rotX(sw * (-0.06 + 0.07 * Math.sin(ph + 1.5))).multiply(cq);
  // 到站時身體是往前傾的，v3 的頭要抬起來一點才看得到臉
  const Rn = rotX(lerp(-0.38 - 0.5 * 0.08 * Math.sin(ph + 1.2), r.v3 ? -0.2 : 0.0, up)).multiply(hHalf);
  const Rh = rotX(lerp(-0.3, r.v3 ? -0.25 : 0.06, up)).multiply(hHalf);
  setDelta(r, 'Spine', Rs); setDelta(r, 'Chest', Rc); setDelta(r, 'Neck', Rn); setDelta(r, 'Head', Rh);
  // 頭髮的骨頭：每一節輕輕擺，越靠髮尾擺越大，看起來像在水裡飄
  for (const h of r.hairB) {
    const a = 0.035 * (1 + h.d * 0.5), wv = t * 1.7 - h.d * 0.7 + h.ph;
    h.b.quaternion.copy(h.q).multiply(_hq.setFromEuler(_he.set(Math.sin(wv) * a, 0, Math.sin(wv * 0.8 + 1.1) * a)));
  }
  r.root.updateMatrixWorld(true);
  const Tc = Rs.clone().multiply(Rc), hands = [];
  const SH = { L: r.root.worldToLocal(r.B.UpperArm_L.getWorldPosition(new THREE.Vector3())), R: r.root.worldToLocal(r.B.UpperArm_R.getWorldPosition(new THREE.Vector3())) };
  const A = SH.L.clone().add(SH.R).multiplyScalar(0.5), k = (r.L1 + r.L2) / 0.55;
  const fromCoach = v => v.clone().sub(C_SH).applyQuaternion(RM).multiplyScalar(k).applyQuaternion(Tc).add(A);
  // 環是實體：先算出教練給的環的位置，環的任何一段如果進到頭的球裡，就把整個環（連同兩隻手）推出去
  const ringC = fromCoach(cp.ringPos), ringC0 = ringC.clone(), ringQ = Tc.clone().multiply(mapQ(cp.ringQ)), rs = cp.ringScale, push = new THREE.Vector3();
  if (r.coll) {
    // 環上取 48 個點（含環管粗細），找陷進碰撞球最深的那一點，把整個環沿球的法線推出去；重複幾次直到都在外面
    const ax = 0.26 * k * RING_F * Math.max(0.3, rs.x), az = 0.26 * k * RING_F * rs.y, tube = 0.016 * k + 0.012;
    const C = r.coll.map(o => ({ c: r.root.worldToLocal(o.b.localToWorld(o.c.clone())), r: o.r + tube }));
    const pts = []; for (let i = 0; i < 48; i++) { const a = i / 48 * Math.PI * 2; pts.push(new THREE.Vector3(ax * Math.cos(a), 0, az * Math.sin(a)).applyQuaternion(ringQ).add(ringC)); }
    for (let it = 0; it < 8; it++) {
      let best = 0, bv = null;
      for (const p of pts) for (const o of C) {
        const d = _v.copy(p).add(push).sub(o.c), dist = d.length(), pen = o.r - dist;
        if (pen > best) { best = pen; bv = (dist > 1e-5 ? d.clone().divideScalar(dist) : new THREE.Vector3(0, 1, 0)).multiplyScalar(pen + 0.002); }
      }
      if (!bv) break;
      push.add(bv);
    }
    r.push = push;
    ringC.add(push);
  }
  for (const [n, s] of [['L', 1], ['R', -1]]) {
    const S = SH[n];
    const ph = ((t / 2.6) % 1 + 1) % 1, sp = strokeCurve.getPoint(ph);
    const swimT = S.clone().add(new THREE.Vector3(sp.x * s, sp.y, sp.z));
    // 手如果是握在環上（離環中心約一個半徑），跟著環縮小往中心收
    const hc = fromCoach(cp[n]), dh = hc.clone().sub(ringC0), R0 = 0.26 * k * (rs.x + rs.y) / 2;
    if (dh.length() > R0 * 0.6 && dh.length() < R0 * 1.4) hc.copy(ringC0).addScaledVector(dh, RING_F);
    const T = swimT.lerp(hc.add(r.push || ID_V), up);
    const pole = new THREE.Vector3(s, 0.5, -0.2).lerp(cp['pole' + n].clone().applyQuaternion(RM).applyQuaternion(Tc), up);
    const [E, W] = ik(S, T, pole, r.L1, r.L2);
    const du = E.clone().sub(S).normalize(), df = W.clone().sub(E).normalize();
    const Ru = new THREE.Quaternion().setFromUnitVectors(r.rest['UpperArm_' + n].dir, du.clone().applyQuaternion(Tc.clone().invert()));
    const Tu = Tc.clone().multiply(Ru);
    const Rf = new THREE.Quaternion().setFromUnitVectors(r.rest['ForeArm_' + n].dir, df.clone().applyQuaternion(Tu.clone().invert()));
    setDelta(r, 'UpperArm_' + n, Ru); setDelta(r, 'ForeArm_' + n, Rf);
    hands.push(W);
  }
  // 古環：位置、方向、伸縮都照教練的環
  r.ring.visible = up > 0.85;
  if (r.ring.visible) {
    r.ring.position.copy(ringC);
    r.ring.quaternion.copy(ringQ);
    const sc = cp.ringScale;
    r.ring.scale.set(Math.max(0.3, sc.x), 1, sc.y).multiplyScalar(k * RING_F * Math.min(1, (up - 0.85) * 8));
  }
}
// Blender 做的尾巴（models/mermaid_tail/tail.glb，原檔 tail.blend 可以直接改）；載入失敗就留程序化的
// 魚尾上緣接 v5 身體：身體在腰這段前後不對稱（肚子在前、背很平），原本的魚尾是圓的、中心偏後，側面會凸出一圈唇邊。
// 把魚尾最上面 0.4 的截面一段一段改成跟身體一樣（大 5% 包住身體下緣），再往下慢慢回到原本的形狀。
// 身體截面是量 body_v5.glb 得到的：[z, 半寬 x, 前緣 y, 後緣 y]
const WAIST = [[-0.104, 0.165, -0.16, 0.075], [-0.08, 0.186, -0.163, 0.066], [-0.05, 0.177, -0.166, 0.056], [-0.02, 0.169, -0.175, 0.039], [0, 0.161, -0.175, 0.029]];
function waistAt(z) {
  if (z <= WAIST[0][0]) return WAIST[0];
  for (let i = 1; i < WAIST.length; i++) if (z <= WAIST[i][0]) { const a = WAIST[i - 1], b = WAIST[i], t = (z - a[0]) / (b[0] - a[0]); return a.map((v, j) => lerp(v, b[j], t)); }
  return WAIST[WAIST.length - 1];
}
function fitTailToBody(parts) {
  // 用魚身（第一個、最大的網格）算每個高度原本的截面
  let main = parts[0]; for (const g of parts) if (g.attributes.position.count > main.attributes.position.count) main = g;
  const bins = new Map(), key = z => Math.round(z * 100);
  const P = main.attributes.position;
  for (let i = 0; i < P.count; i++) {
    const k = key(P.getZ(i)); let b = bins.get(k); if (!b) bins.set(k, b = [1e9, -1e9, 1e9, -1e9]);
    b[0] = Math.min(b[0], P.getX(i)); b[1] = Math.max(b[1], P.getX(i)); b[2] = Math.min(b[2], P.getY(i)); b[3] = Math.max(b[3], P.getY(i));
  }
  const orig = z => { for (let d = 0; d < 6; d++) for (const s of [0, 1, -1]) { const b = bins.get(key(z) + s * d); if (b) return b; } return null; };
  const TOP = -0.4;
  for (const g of parts) {
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const z = p.getZ(i); if (z < TOP) continue;
      const o = orig(Math.max(z, -0.104)); if (!o) continue;
      const ox = (o[1] - o[0]) / 2, oc = (o[2] + o[3]) / 2, oy = (o[3] - o[2]) / 2;
      const w = THREE.MathUtils.smoothstep(z, TOP, -0.104);
      const t = waistAt(z), tx = t[1] * 1.05, tc = (t[2] + t[3]) / 2, ty = (t[3] - t[2]) / 2 * 1.06;
      p.setX(i, p.getX(i) / ox * lerp(ox, tx, w));
      p.setY(i, lerp(oc, tc, w) + (p.getY(i) - oc) / oy * lerp(oy, ty, w));
    }
    p.needsUpdate = true; g.computeVertexNormals();
  }
}
// 腰帶：沿魚尾上緣一圈珍珠帶（蓋住魚尾跟身體的接縫），形狀照腰的截面（前面肚子、後面平背）
function waistBand() {
  const t = waistAt(0), cx = t[1] * 1.07, cy = (t[2] + t[3]) / 2, ry = (t[3] - t[2]) / 2 * 1.1;
  const N = 96, pts = [];
  for (let i = 0; i < N; i++) { const a = i / N * Math.PI * 2; pts.push(new THREE.Vector3(cx * Math.cos(a), cy + ry * Math.sin(a), -0.012)); }
  const path = new THREE.CatmullRomCurve3(pts, true);
  const grp = new THREE.Group();
  const bandMat = new THREE.MeshStandardMaterial({ color: 0x1b8f96, roughness: 0.35, metalness: 0.4, emissive: 0x06363a, emissiveIntensity: 0.6 });
  const band = new THREE.Mesh(new THREE.TubeGeometry(path, 160, 0.016, 10, true), bandMat); band.scale.set(1, 1, 1.8); grp.add(band);
  const pearlMat = new THREE.MeshStandardMaterial({ color: 0xf4ead8, roughness: 0.22, metalness: 0.3, emissive: 0x3a342a, emissiveIntensity: 0.5 });
  const pearlG = new THREE.SphereGeometry(0.0115, 12, 10), M = 44, pearls = new THREE.InstancedMesh(pearlG, pearlMat, M), mx = new THREE.Matrix4();
  for (let i = 0; i < M; i++) { const p = path.getPointAt(i / M), o = p.clone().sub(new THREE.Vector3(0, cy, p.z)).normalize().multiplyScalar(0.012); mx.makeTranslation(p.x + o.x, p.y + o.y, 0.008); pearls.setMatrixAt(i, mx); }
  grp.add(pearls);
  grp.traverse(o => { if (o.isMesh) o.castShadow = true; });
  return grp;
}
async function loadTail() {
  try {
    const gl = await new GLTFLoader().loadAsync('models/mermaid_tail/tail.glb');
    const g = new THREE.Group();
    const FIT = !Q.has('v4') && !Q.has('v3') && !Q.has('v2') && !Q.has('rawtail'), parts = [];
    const box = new THREE.Box3();
    gl.scene.traverse(o => {
      if (!o.isMesh) return;
      o.updateWorldMatrix(true, false);
      const geo = o.geometry.clone().applyMatrix4(o.matrixWorld);
      if (FIT) parts.push(geo);
      geo.computeBoundingBox(); box.union(geo.boundingBox);
      const isScale = (o.material && o.material.name === 'Scales');
      const m = new THREE.Mesh(geo, isScale ? mer.tailMat : mer.finMat);
      m.castShadow = isScale; m.renderOrder = isScale ? 0 : 1;
      g.add(m);
    });
    if (FIT) { fitTailToBody(parts, gl); g.add(waistBand()); }
    mer.tailLen.value = Math.max(1, -box.min.z);
    mer.tailMat.map.repeat.set(5, 12);
    hero.remove(mer.tailMesh);
    hero.add(g);
    mer.tailMesh = g;
  } catch (e) { console.warn('tail.glb 載入失敗，用程序化尾巴', e); }
}
function animateMermaid(t, swimming, exP) {
  // 擺尾跟著出力：接環時用現在的 kg（0 kg 慢慢晃，10 kg ≈ 每秒 1.4 下、擺幅最大）；沒接環用速度換算
  const dt = Math.min(0.1, Math.max(0, t - (mer.lastT ?? t))); mer.lastT = t;
  const kgNow = ring.connected && mode === 'free' ? ring.kg || 0 : swim.speed / KG_SPEED;
  const f = Math.min(1.2, kgNow / 10);
  mer.freq = lerp(mer.freq ?? 1.2, 1.2 + 7.5 * f, 1 - Math.exp(-dt * 10));
  mer.phase.value += dt * mer.freq;
  mer.kick.value = lerp(mer.kick.value, swimming || kgNow > 0.5 ? 0.35 + 0.9 * Math.min(1, f) : 0.35, 0.15);
  poseRig(t, swimming, exP);
  for (const h of mer.hair) h.pivot.rotation.set(Math.sin(t * 3 + h.ph) * 0.15 - 0.1, h.a * 0.4 + Math.sin(t * 2 + h.ph) * 0.1, 0);
  for (const a of mer.arms) { const s = swimming ? Math.sin(mer.phase.value * 0.5) : 0; a.pv.rotation.set(0.1 + s * 0.15, a.sd * (0.25 + (swimming ? 0.5 + s * 0.3 : 0.6)), 0); }
}

// ---------- 後製 ----------
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
composer.addPass(new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.55, 0.7, 0.82));
composer.addPass(new OutputPass());
const grade = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uLetter: { value: 0 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
  fragmentShader: `uniform sampler2D tDiffuse; uniform float uTime; uniform float uLetter; varying vec2 vUv;
    float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)))*43758.5453); }
    void main(){
      vec2 d = vUv - .5;
      vec2 wob = vec2(sin(vUv.y*18. + uTime*1.3), cos(vUv.x*14. + uTime*1.1)) * .0012;   // 水中輕微扭曲
      vec2 uv = vUv + wob;
      vec3 c = vec3(texture2D(tDiffuse, uv - d*.003).r, texture2D(tDiffuse, uv).g, texture2D(tDiffuse, uv + d*.003).b);
      float l = dot(c, vec3(.299,.587,.114));
      c = mix(c, c*c*(3.-2.*c), .2);
      c += mix(vec3(-.02,.01,.035), vec3(.03,.02,-.01), smoothstep(.2,.9,l));
      c = mix(vec3(l), c, 1.08);
      c *= 1. - dot(d,d)*1.25;
      c += (h(vUv*1000. + uTime) - .5) * .02;
      float bar = step(vUv.y, uLetter) + step(1.-uLetter, vUv.y);
      gl_FragColor = vec4(mix(c, vec3(0.), bar), 1.); }`,
});
composer.addPass(grade);

// ---------- 教練框 ----------
const coach = createCoach();
const coachCanvas = document.getElementById('coachCanvas');
const coachRenderer = new THREE.WebGLRenderer({ canvas: coachCanvas, antialias: true, alpha: true });
coachRenderer.setPixelRatio(Math.min(devicePixelRatio, 2));
coachRenderer.toneMapping = THREE.ACESFilmicToneMapping;

// ---------- 健身環 ----------
// 沒接環：照教練節奏自動數（原本的行為）；接上環：強化動作改成玩家真的出力才算一下，記下每下的 kg
const ring = createRing({ sim: Q.has('simring') ? (Q.get('simring') || 'press') : false, replay: Q.get('replay') });
let reps = [];                    // 這站每一下 { kg, peak, pulled, side }
const drive = { p: 0, done: 0, phase: 'rest' };
// 把這一下存進 紀錄/每次結果_*.csv（任務中的和自由游的都存；模擬環、重播不存）
function postTrial(type, r, n) {
  if (ring.sim || ring.replay) return;
  fetch('/trial', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
    id: Date.now(), time: new Date().toISOString(), who: 'sea', type,
    base: Math.round(ring.base), peak: Math.round(ring.base + r.peak), delta: Math.round(r.peak), kg: r.kg.toFixed(2), n }) }).catch(() => {});
}
const sideSfx = side => side ? (side > 0 ? '_L' : '_R') : '';
ring.onRep = r => {
  if (mode === 'free') {                         // 自由游：跟著教練做的每一下 = 往前衝，也記進運動紀錄
    thrust(r.peak);
    const m = MOVES[SWIM_MOVES[swimMove]], side = m.sided ? (freeReps.length % 2 ? -1 : 1) : 0;
    freeReps.push({ ...r, side }); drawReps();
    postTrial('free_' + SWIM_MOVES[swimMove] + sideSfx(side), r, freeReps.length);
    if (freeReps.length >= m.reps) { recordFree(); hint(`完成一組「${m.name}」！`, 1.6); }
    return;
  }
  if (mode !== 'task') return;
  const s = STATIONS[stationIdx], m = MOVES[s.move];
  if (m.type !== 'str' || reps.length >= m.reps) return;
  const side = m.sided ? (reps.length % 2 ? -1 : 1) : 0;
  reps.push({ ...r, side });
  drawReps();
  postTrial(s.move + sideSfx(side), r, reps.length);
};
const steer = createSteer();
ring.onImu = steer.feed;
// 手把按鍵：任務中按 X（或 B）隨時離開；自由游時靠近任務點按 A 才開始任務，Y／R／ZR 換下一個往前游的動作
ring.onButton = b => {
  if (mode === 'task') { if (b === 'X' || b === 'B') endTask(); return; }
  if (mode !== 'free') return;
  if (b === 'A' && offer) { startTask(STATIONS.indexOf(offer)); return; }
  if (b === '+') { steer.center(); toast('方向盤正中設好了'); return; }
  if (b === 'Y' || b === 'R' || b === 'ZR') nextSwimMove();
};
// 手把沒訊號／斷線：出力已在 ringinput 歸 0，這裡更新按鈕並告訴玩家
ring.onLost = why => { ringUI(); toast(why === 'disconnect' ? '健身環斷線了<br>按右上「連接健身環」重新連線' : '健身環沒有訊號<br>手把可能沒電或離太遠'); };
const ringBtn = document.getElementById('ringBtn'), calBtn = document.getElementById('calBtn'), fstate = document.getElementById('fstate');
function ringUI() {
  document.body.classList.toggle('noring', !ring.connected && !Q.has('forcepanel'));
  ringBtn.textContent = ring.connected ? (ring.sim ? '● 模擬環（測試用）' : '● 健身環已連線') : '連接健身環';
  ringBtn.classList.toggle('on', ring.connected);
  calBtn.hidden = !ring.connected || ring.sim || ring.replay;
  calBtn.textContent = steer.cal ? '重新校正方向' : '校正方向';
}
ringBtn.onclick = async () => {
  if (ring.connected) { ring.zero(); toast('健身環已歸零'); return; }
  ringBtn.textContent = '連線中…';
  try { await ring.connect(); toast(steer.cal ? '健身環連上了！' : '健身環連上了！<br>按「校正方向」才能用動作轉彎、上下'); }
  catch (e) { toast('連不上健身環：' + e.message); }
  ringUI();
};
calBtn.onclick = () => calibrate();
ringUI();
const fkg = document.getElementById('fkg'), fcurve = document.getElementById('fcurve'), freps = document.getElementById('freps');
const sideTag = r => r.side ? (r.side > 0 ? '左 ' : '右 ') : '';
function drawReps() {
  freps.innerHTML = (mode === 'free' ? freeReps : reps).map((r, i) => `<span class="${r.side < 0 ? 'R' : ''}">${i + 1}．${sideTag(r)}${r.kg.toFixed(1)}${r.pulled ? '*' : ''}</span>`).join('');
}
function updateForceHud() {
  if (!ring.connected) return;
  const m = stationIdx >= 0 ? MOVES[STATIONS[stationIdx].move] : null;
  const pulled = ring.delta < -150;
  fkg.innerHTML = `${ring.kg.toFixed(1)}<small>kg</small>${pulled ? '<span class="warn">* 拉的方向未校正</span>' : ''}`;
  fstate.textContent = ring.lost ? '沒有訊號' : ring.phase === 'effort' ? '用力中' : ring.phase === 'settle' ? '回穩中' : (m && m.type === 'hold' ? '伸展：不計出力' : '放鬆・已歸零');
  fstate.className = ring.phase === 'effort' ? 'on' : '';
  drawForce(fcurve, ring);
}

// ---------- 小地圖 ----------
// 以人魚為中心、人魚朝上：淡色帶是可以游的海谷；金點＝還沒做的任務，綠勾＝做完，灰鎖＝還打不開的城門；
// 虛線指向最近的任務；任務旁的 ▲▼ 表示比你高或低。看不到的任務貼在圓邊上。
const mapC = document.getElementById('radar'), mctx = mapC.getContext('2d');
function drawRadar(pos, yaw) {
  const S = mapC.width, R = S / 2 - 3, sc = 1.6;
  mctx.clearRect(0, 0, S, S); mctx.save();
  mctx.beginPath(); mctx.arc(S / 2, S / 2, R, 0, Math.PI * 2); mctx.clip();
  const gr = mctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2); gr.addColorStop(0, 'rgba(10,60,80,0.85)'); gr.addColorStop(1, 'rgba(4,25,38,0.9)'); mctx.fillStyle = gr; mctx.fillRect(0, 0, S, S);
  mctx.translate(S / 2, S / 2); mctx.rotate(yaw + Math.PI);
  // 海谷
  mctx.strokeStyle = 'rgba(127,232,240,0.13)'; mctx.lineWidth = 44 * sc; mctx.lineJoin = mctx.lineCap = 'round';
  mctx.beginPath(); PS.forEach((p, i) => mctx[i ? 'lineTo' : 'moveTo']((p.x - pos.x) * sc, (p.z - pos.z) * sc)); mctx.stroke();
  // 海溝
  mctx.strokeStyle = TR.found ? 'rgba(127,232,240,0.2)' : 'rgba(177,140,255,0.3)'; mctx.lineWidth = 20 * sc;
  mctx.beginPath(); for (let al = -6; al <= TR.len; al += 6) { const q = trenchPoint(al); mctx[al > -6 ? 'lineTo' : 'moveTo']((q.x - pos.x) * sc, (q.z - pos.z) * sc); } mctx.stroke();
  // 最近任務的虛線
  const nt = nearestTask();
  if (nt) { mctx.strokeStyle = 'rgba(255,210,122,0.8)'; mctx.lineWidth = 3; mctx.setLineDash([8, 7]); mctx.beginPath(); mctx.moveTo(0, 0); mctx.lineTo((nt.tp.x - pos.x) * sc, (nt.tp.z - pos.z) * sc); mctx.stroke(); mctx.setLineDash([]); }
  // 任務點
  const locked = gateLocked();
  for (const s of STATIONS) {
    let x = (s.tp.x - pos.x) * sc, y = (s.tp.z - pos.z) * sc; const d = Math.hypot(x, y), edge = d > R - 16;
    if (edge) { x *= (R - 16) / d; y *= (R - 16) / d; }
    mctx.save(); mctx.translate(x, y); mctx.rotate(-(yaw + Math.PI));
    const done = s.solved, lock = s.kind === 'gate' && locked && !done;
    mctx.globalAlpha = edge ? 0.7 : 1;
    mctx.fillStyle = done ? '#7fe8f0' : lock ? '#7a8a90' : '#ffd27a';
    if (!done && !lock) { mctx.shadowColor = '#ffd27a'; mctx.shadowBlur = 12 + 6 * Math.sin(simT * 4); }
    mctx.beginPath(); mctx.arc(0, 0, s === nt ? 11 : 9, 0, Math.PI * 2); mctx.fill(); mctx.shadowBlur = 0;
    mctx.fillStyle = '#04161f'; mctx.font = 'bold 13px sans-serif'; mctx.textAlign = 'center'; mctx.textBaseline = 'middle';
    mctx.fillText(done ? '✓' : lock ? '鎖' : STATIONS.indexOf(s) + 1, 0, 1);
    const dy = s.tp.y - pos.y;
    if (!done && Math.abs(dy) > 3) { mctx.fillStyle = '#fff'; mctx.font = 'bold 14px sans-serif'; mctx.fillText(dy > 0 ? '▲' : '▼', 15, -10); }
    mctx.restore();
  }
  mctx.restore();
  // 自己
  mctx.fillStyle = '#fff'; mctx.beginPath(); mctx.moveTo(S / 2, S / 2 - 12); mctx.lineTo(S / 2 + 8, S / 2 + 8); mctx.lineTo(S / 2, S / 2 + 3); mctx.lineTo(S / 2 - 8, S / 2 + 8); mctx.closePath(); mctx.fill();
  mctx.strokeStyle = 'rgba(160,230,240,0.9)'; mctx.lineWidth = 4; mctx.beginPath(); mctx.arc(S / 2, S / 2, R, 0, Math.PI * 2); mctx.stroke();
}

// ---------- 流程 ----------
// mode：free 自由游／task 做任務（停在任務點跟教練做一組）／cal 校正方向／end 看總結
let stationIdx = -1, mode = 'free', waitT = 0, fast = false, simT = 0, doneT = -1, playT = 0;
const auto = !Q.has('manual');
const $ = id => document.getElementById(id);
const ui = { rep: $('rep'), cue: $('cue'), mname: $('mname'), muscle: $('muscle'), bar: $('repbar'), pearls: $('pearls'), prog: $('prog'), toast: $('toast'), depth: $('depth'), ctag: $('ctag') };
const LOG = new Map();            // 動作 key → { sets, reps, holdSec, kg }
const game = { pearls: 0, stations: 0, friends: 0, fish: 0 };
let lastDone = 0, hintT = 0, hintBase = '';
const hintEl = $('hint');
// 底部提示：平常顯示「現在該做什麼」；有事情發生時短暫換成回饋，flash 秒後換回來
function hint(html, flash = 0) {
  if (!flash) hintBase = html;
  if (hintT > 0 && !flash) return;
  if (hintEl.innerHTML !== html) hintEl.innerHTML = html;
  hintT = flash; hintEl.classList.toggle('flash', flash > 0);
}
// 做完一下的遊戲回饋（魚群：每拉一下撈到一隻小魚）
function onRepDone(s) {
  sfx.rep();
  if (s.kind === 'fish' && s.school) {
    const f = s.school.fish.find(f => !f.caught); if (f) f.caught = ++game.fish;
    hint(`撈到第 <b>${game.fish}</b> 隻小魚！`, 1.6);
  }
}
function toast(html) { ui.toast.innerHTML = html; ui.toast.classList.remove('show'); void ui.toast.offsetWidth; ui.toast.classList.add('show'); }
const solvedN = () => STATIONS.filter(s => s.solved).length;
const gateLocked = () => !Q.has('notask') && STATIONS.some(s => s.kind !== 'gate' && !s.solved);   // ?notask（拍片用，只游不做任務）：城門不上鎖，才會一路游到門口
function nearestTask(skipCool = false) {
  let best = null, bd = 1e9;
  for (const s of STATIONS) if (!s.solved && !s.passed && !(skipCool && s.cool) && !(s.kind === 'gate' && gateLocked())) { const d = swim.pos.distanceTo(s.tp); if (d < bd) { bd = d; best = s; } }
  return best || (STATIONS.find(s => !s.solved) ?? null);
}

// ---------- 自由游 ----------
const swim = { pos: new THREE.Vector3(), yaw: 0, speed: 0, vy: 0, turn: 0, climb: 0, fwd: new THREE.Vector3(0, 0, 1) };
const keys = {};
// 音效（seasound.js，現場合成）：瀏覽器要使用者按過鍵或點過畫面才准出聲，第一次按鍵／點擊時啟動；M 鍵開關
const sfx = createSeaSound(); window.__sfx = sfx;
addEventListener('keydown', () => sfx.start()); addEventListener('pointerdown', () => sfx.start());
let steerHold = 0;   // 出力中暫停轉向的倒數（秒）
let taskRing = false;   // 這個任務開始時有沒有接環（有的話，中途斷線也不能變成自動數，要等重新連上）
let offer = null;    // 靠近了、但還沒開始的任務（按 A／Enter 才開始，不會自己跳進去）
addEventListener('keydown', e => { keys[e.code] = true; if (e.code === 'Space' || e.code === 'Enter' || e.code.startsWith('Arrow')) e.preventDefault(); });
// 按鈕用滑鼠點完就放掉焦點：不然之後按 Enter／空白鍵會再按一次那顆按鈕（例如開任務時跳出結算）
addEventListener('click', e => { if (e.target instanceof HTMLButtonElement) e.target.blur(); });
addEventListener('keyup', e => { keys[e.code] = false; });
const TASK_R = 6, MAX_D = 24;
// 施力決定速度：用力時速度跟著出力即時上升（出力越大游越快），放開那一下再依這下的最大出力加一段衝刺
// 速度直接跟著現在的 kg 走：每 1 kg ≈ 0.9 m/s，出力一變速度馬上變；放開後只滑一小段就停
// 速度曲線：出力越大越快，而且越往上差越多（3 kg ≈ 1 m/s、6 kg ≈ 2.6、10 kg ≈ 5.3、14 kg ≈ 8.4、18 kg 以上 12）。
// 原本是每 1 kg 加 0.9 m/s、11 kg 就到頂，一般人壓一下就 8~12 kg，等於每下都差不多快，感覺不出用力有差
const KG_SPEED = 0.9, MAX_SPEED = 12, KG_FULL = 18;
const speedOf = kg => MAX_SPEED * Math.pow(Math.min(1, Math.max(0, kg) / KG_FULL), 1.4);
function thrust(peak = 0) {
  sfx.stroke(kgOf(peak) / 12);   // 划水聲：這下越用力越大聲
  if (mode === 'free') swim.speed = Math.max(swim.speed, speedOf(kgOf(peak)) * 0.85);   // 放開那一下：照這下最大的出力再滑一段，越用力滑越遠
  hint(`這下 <b>${kgOf(peak).toFixed(1)} kg</b>　衝到 <b>${speedOf(kgOf(peak)).toFixed(1)} m/s</b>`, 0.9);   // 只有健身環做完一下才會呼叫
}
// 自由游時右下教練帶的強化動作（每做一下往前衝）；按手把 Y／R／ZR 或 Tab 換下一個
// 出力中沒辦法用環轉向（做動作時環本來就會歪），直直游會離開路線游進海帶叢。
// 所以出力時自動微調方向：離任務還遠就沿著海谷的路線走，快到了（14 公尺內）直接對準任務點；?noassist 關掉
const ASSIST = !Q.has('noassist');
let assist = false;
function routeAim() {
  const nt = nearestTask(); if (!nt) return null;
  const p = swim.pos, dh = Math.hypot(nt.tp.x - p.x, nt.tp.z - p.z);
  if (dh < 3 && Math.abs(nt.tp.y - p.y) < 1) return null;   // 已經到了
  let ci = 0, bd = 1e9;
  for (let i = 0; i < PS.length; i++) { const d = (PS[i].x - p.x) ** 2 + (PS[i].z - p.z) ** 2; if (d < bd) { bd = d; ci = i; } }
  const near = dh < 14 || Math.abs(nt.pi - ci) < 20;
  // 快到了（水平 25 公尺內）順便調高度：任務點在半空（魚群、鯊魚、神殿、城門）時，出力中也游得上去
  const dy = dh < 25 ? nt.tp.y - p.y : 0;
  return { p: near ? nt.tp : PS[Math.max(0, Math.min(PS.length - 1, ci + Math.sign(nt.pi - ci) * 18))], dy };   // 遠的時候：路線上往任務方向約 12 公尺的點
}
const SWIM_MOVES = ['worm', 'pulldown', 'press', 'rotator', 'trap'];
let swimMove = 0, freeReps = [];
function setSwimMove(i) { swimMove = i; freeReps = []; drawReps(); coach.setMove(MOVES[SWIM_MOVES[i]]); coach.setActive(true); }
function nextSwimMove() { recordFree(); setSwimMove((swimMove + 1) % SWIM_MOVES.length); hint(`換成「<b>${MOVES[SWIM_MOVES[swimMove]].name}</b>」`, 1.6); }
// 自由游做的強化動作也記進紀錄：做滿一組、換動作、結束時各記一次
function recordFree() {
  if (!freeReps.length) return;
  const key = SWIM_MOVES[swimMove], e = LOG.get(key) || { sets: 0, reps: 0, holdSec: 0, kg: [] };
  e.sets++; e.reps += freeReps.length; e.kg.push(...freeReps); LOG.set(key, e);
  freeReps = []; drawReps();
}
// 轉向診斷（暫時）：連著真環時每 0.2 秒記一筆手把重力方向、環出力、轉向結果，每 2 秒送進 紀錄/診斷.log
let diagT = 0, diagBuf = [];
function steerDiag(dt) {
  if (!Q.has('debug') || !ring.connected || ring.sim || ring.replay) return;   // 只有網址加 ?debug 才記，不然 診斷.log 會一直長大
  diagT += dt; if (diagT < 0.2) return; diagT = 0;
  const r = steer.raw || [0, 0, 0];
  diagBuf.push([Date.now(), steer.has ? 1 : 0, ...r.map(v => +v.toFixed(3)), Math.round(ring.delta || 0), ring.phase, steer.which, +(steer.turn || 0).toFixed(2), +steerHold.toFixed(2), steer.cal ? 1 : 0, Math.round(steer.off || 0)]);
  if (diagBuf.length >= 10) { fetch('/diag', { method: 'POST', body: JSON.stringify({ steer: diagBuf }) }).catch(() => {}); diagBuf = []; }
}
function freeSwim(dt) {
  steer.update();
  // 出力中（和放開後 0.8 秒）不轉向：做單手下壓、闊背這類動作時環本來就會歪，不能當成轉彎
  steerHold = ring.connected && (ring.kg > 0.5 || ring.phase === 'effort') ? 0.8 : Math.max(0, steerHold - dt);
  if (steerHold > 0) { steer.turn = 0; steer.climb = 0; }
  steerDiag(dt);
  const k = c => keys[c] ? 1 : 0, clamp1 = v => Math.max(-1, Math.min(1, v));
  swim.turn = clamp1(k('ArrowRight') + k('KeyD') - k('ArrowLeft') - k('KeyA') + steer.turn);
  swim.climb = clamp1(k('Space') + k('KeyR') - k('ShiftLeft') - k('ShiftRight') - k('KeyC') + steer.climb);
  // 沒在控制方向時，自動慢慢轉向最近的任務（不會一直直游撞牆）
  // 自動導航（沒在轉向時自己轉向最近的任務）預設關掉：任務改成按 A 才開始後，停在任務點旁邊不做會一直繞著它轉圈；?autopilot 才開
  const nt0 = Q.has('autopilot') ? nearestTask(true) : null;
  if (nt0 && Math.abs(swim.turn) < 0.05 && Math.abs(swim.climb) < 0.05 && swim.speed > 0.3) {
    const want = Math.atan2(nt0.tp.x - swim.pos.x, nt0.tp.z - swim.pos.z), da = Math.atan2(Math.sin(want - swim.yaw), Math.cos(want - swim.yaw));
    swim.turn = clamp1(-da * 1.5) * 0.7;
    swim.climb = clamp1((nt0.tp.y - swim.pos.y) / 6) * 0.6;
  }
  assist = false;
  const inTrench = trenchD(swim.pos.x, swim.pos.z) < TR.W + 2 && TR.al > 6;   // 在海溝裡：不要自動轉回路線，不然進不去
  if (ASSIST && ring.connected && steerHold > 0 && !offer && !inTrench && Math.abs(swim.turn) < 0.05) {
    const a = routeAim();
    if (a) {
      const want = Math.atan2(a.p.x - swim.pos.x, a.p.z - swim.pos.z), da = Math.atan2(Math.sin(want - swim.yaw), Math.cos(want - swim.yaw));
      swim.turn = clamp1(-da * 1.5) * 0.6; assist = true;
      if (Math.abs(swim.climb) < 0.05 && Math.abs(a.dy) > 1) swim.climb = clamp1(a.dy / 4) * 0.8;
    }
  }
  const kgNow = ring.connected ? ring.kg || 0 : 0;
  let target = speedOf(kgNow);
  if (k('ArrowUp') || k('KeyW')) target = Math.max(target, 3.2);
  if (target > swim.speed) swim.speed = lerp(swim.speed, target, 1 - Math.exp(-dt * 8));          // 加力：馬上加速
  else if (target > 0.3) swim.speed = lerp(swim.speed, target, 1 - Math.exp(-dt * 4));           // 還在出力但變小：跟著減速
  else swim.speed *= Math.exp(-dt * 1.6);                                                          // 放開：滑一小段停下
  swim.yaw -= swim.turn * 1.1 * dt;
  swim.vy = lerp(swim.vy, swim.climb * 2.6, 1 - Math.exp(-dt * 3));
  swim.fwd.set(Math.sin(swim.yaw), 0, Math.cos(swim.yaw));
  const before = swim.pos.clone();
  swim.pos.addScaledVector(swim.fwd, swim.speed * dt * (fast ? 3 : 1));
  swim.pos.y += swim.vy * dt * (fast ? 2 : 1);
  bound();
  swim.real = lerp(swim.real || 0, dt > 0 ? swim.pos.distanceTo(before) / dt : 0, 1 - Math.exp(-dt * 6));   // 畫面上顯示實際移動的速度
  // 靠近任務點 → 提示按 A 開始（城門要其他 7 個都做完）
  let near = null;
  for (const s of STATIONS) {
    if (s.solved) continue;
    if (Q.has('notask')) { if (swim.pos.distanceTo(s.tp) < TASK_R + 4) s.passed = true; continue; }
    const d = swim.pos.distanceTo(s.tp), r = s.kind === 'gate' ? 11 : TASK_R;
    if (s.cool) { if (d > r + 4) s.cool = false; continue; }
    if (d < r) {
      if (s.kind === 'gate' && gateLocked()) { s.cool = true; hint(`城門還打不開：還差 <b>${STATIONS.length - 1 - solvedN()}</b> 個任務`, 3); continue; }
      near = s; break;
    }
  }
  offer = near;
  const nt = nearestTask();
  if (offer) hint(`<b>${offer.name}</b>　按手把 <b>A</b>（或 Enter）開始任務<span class="skip">不想做就直接游走</span>`);
  else if (nt) {
    const dh = Math.hypot(nt.tp.x - swim.pos.x, nt.tp.z - swim.pos.z), dy = nt.tp.y - swim.pos.y;
    hint(`最近的任務：<b>${nt.name}</b>　${Math.round(dh)} 公尺${dy > 3 ? `・往上 ${Math.round(dy)} 公尺` : dy < -3 ? `・往下 ${Math.round(-dy)} 公尺` : ''}`);
  }
}
// 人魚撞到石頭、石柱、牆會被擋住（沿著表面滑過去），不會穿過去。海帶、珊瑚是軟的，可以穿過
const HERO_R = 0.55, _cl = new THREE.Vector3(), _cq = new THREE.Vector3();
function collide(p) {
  for (const o of OBST.rocks) {
    if (p.distanceToSquared(o.c) > (o.R + HERO_R) ** 2) continue;
    _cl.copy(p).applyMatrix4(o.inv);                       // 換到石頭自己的座標：石頭大約是半徑 1.1 的球
    const len = _cl.length(), lim = 1.1 + HERO_R / o.s;
    if (len < lim && len > 1e-4) p.copy(_cl.multiplyScalar(lim / len)).applyMatrix4(o.m);
  }
  for (const f of OBST.custom) f(p);
  for (const o of OBST.solids) {
    const b = o.b;
    if (p.y > b.max.y + HERO_R || p.y < b.min.y - HERO_R) continue;
    const up = b.max.y + HERO_R - p.y;                      // 從上面越過去要再升多少
    if (o.round) {
      const dx = p.x - o.c.x, dz = p.z - o.c.z, d = Math.hypot(dx, dz), pen = o.r + HERO_R - d;
      if (pen <= 0) continue;
      if (up < pen) p.y += up; else if (d > 1e-4) { p.x += dx / d * pen; p.z += dz / d * pen; } else p.x += pen;
    } else {
      _cq.copy(p).clamp(b.min, b.max);
      const d = _cq.distanceTo(p);
      if (d > 1e-4) { if (d < HERO_R) p.addScaledVector(_cl.copy(p).sub(_cq), (HERO_R - d) / d); continue; }
      // 已經在盒子裡面：往最近的一面推出去
      const ex = [p.x - b.min.x, b.max.x - p.x, p.z - b.min.z, b.max.z - p.z], k = ex.indexOf(Math.min(...ex));
      if (up < ex[k] + HERO_R) p.y += up; else if (k === 0) p.x = b.min.x - HERO_R; else if (k === 1) p.x = b.max.x + HERO_R; else if (k === 2) p.z = b.min.z - HERO_R; else p.z = b.max.z + HERO_R;
    }
  }
}
// 不能游出海谷、鑽進海底或衝出水面
function bound() {
  const p = swim.pos, d = distPath(p.x, p.z), td = trenchD(p.x, p.z);
  if (d > MAX_D && td > TR.W && td - TR.W < d - MAX_D) {   // 在海溝這一側：推回海溝裡
    const e = 0.5, gx = (trenchD(p.x + e, p.z) - trenchD(p.x - e, p.z)) / (2 * e), gz = (trenchD(p.x, p.z + e) - trenchD(p.x, p.z - e)) / (2 * e), gl = Math.hypot(gx, gz) || 1;
    p.x -= gx / gl * (td - TR.W); p.z -= gz / gl * (td - TR.W);
  } else if (d > MAX_D && td > TR.W) {
    const e = 0.5, gx = (distPath(p.x + e, p.z) - distPath(p.x - e, p.z)) / (2 * e), gz = (distPath(p.x, p.z + e) - distPath(p.x, p.z - e)) / (2 * e), gl = Math.hypot(gx, gz) || 1;
    p.x -= gx / gl * (d - MAX_D); p.z -= gz / gl * (d - MAX_D);
  }
  if (!Q.has('noclip')) collide(p);
  p.y = Math.min(SURF - 3, Math.max(seabed(p.x, p.z) + 1.3, p.y));
}

// ---------- 任務 ----------
function startTask(i) {
  recordFree();   // 游過來路上做的幾下先記進紀錄，不然離開任務時會被清掉
  stationIdx = i; mode = 'task'; waitT = 0; doneT = -1; taskRing = ring.connected;
  const s = STATIONS[i], m = MOVES[s.move];
  const away = swim.pos.clone().sub(s.tp).setY(0); if (away.lengthSq() < 0.01) away.set(0, 0, 1);
  s.stand = s.tp.clone().addScaledVector(away.normalize(), s.kind === 'gate' ? 10 : s.kind === 'fish' ? 4.5 : 3.5);
  s.stand.y = Math.max(s.tp.y - 0.6, seabed(s.stand.x, s.stand.z) + 1.5);
  lastDone = 0; hintT = 0; hint(`<b>${s.name}</b>　${s.hint}<span class="skip">按手把 X 或空白鍵 隨時離開</span>`);
  if (s.reset) s.reset();
  s.logged = null;
  coach.setMove(m); coach.setActive(true);
  reps = []; drawReps(); ring.zero();
  document.body.classList.add('task');
}
function endTask() {
  if (mode !== 'task') return;
  record();
  const s = STATIONS[stationIdx];
  s.cool = !s.solved; stationIdx = -1;
  mode = 'free'; setSwimMove(swimMove); document.body.classList.remove('task');
  swim.speed = 0;
}
// 把這個任務做了幾下記到紀錄裡（做完、離開、中途結束都會記）。
// 只補記上次記到之後新做的部分：按「今天到這裡」看紀錄、再「回去繼續」做完，後面幾下也會記到，組數只算一次
function record() {
  const s = STATIONS[stationIdx], cs = coach.state, n = cs.done;
  if (!s) return;
  const lg = s.logged || (s.logged = { n: 0, kg: 0, hold: 0 });
  if (n <= lg.n) return;
  const e = LOG.get(s.move) || { sets: 0, reps: 0, holdSec: 0, kg: [] };
  if (!lg.n) e.sets++;
  e.reps += n - lg.n; e.holdSec += cs.holdSec - lg.hold; LOG.set(s.move, e);
  if (!cs.driven && MOVES[s.move].type === 'str') e.auto = (e.auto || 0) + n - lg.n;   // 沒接環：教練照節奏自動數的，不是玩家真的做的，結算要標出來
  if (reps.length > lg.kg) { e.kg.push(...reps.slice(lg.kg)); lg.kg = reps.length; }   // 不看 cs.driven：做到一半手把斷線時，斷線前量到的 kg 也要記
  lg.n = n; lg.hold = cs.holdSec;
}
function complete() {
  const s = STATIONS[stationIdx];
  s.solved = true; record();
  const gain = s.kind === 'clam' ? 3 : 1;
  game.pearls += gain; game.stations++;
  let msg = `完成！<b>+${gain}</b> 顆珍珠`;
  if (s.kind === 'gate') { GATE.target = 1; msg = `亞特蘭提斯之門打開了！<b>+${gain}</b> 顆珍珠`; }
  if (s.kind === 'shark') msg = `鯊魚被嚇跑了！<b>+${gain}</b> 顆珍珠`;
  if (s.kind === 'clam') msg = `撬開了！拿到大珍珠 <b>+${gain}</b>`;
  if (game.stations % 2 === 0 && game.friends < FRIENDS.length) { addFriend(); msg += `<br>${FRIENDS[game.friends - 1].name}加入了你的隊伍`; }
  if (s.kind !== 'gate' && !gateLocked()) msg += '<br>任務都完成了，去打開<b>亞特蘭提斯之門</b>！';
  toast(msg); sfx.complete();
  doneT = 0;
}
// 跳到第 i 個任務旁邊（?view、N 鍵；測試和拍片用）
function jumpTo(i) {
  if (mode === 'task') endTask();
  const s = STATIONS[i], back = new THREE.Vector3(-s.t.x, 0, -s.t.z);
  swim.pos.copy(s.tp).addScaledVector(back, (s.kind === 'gate' ? 9 : TASK_R - 1.5)); bound();
  swim.yaw = Math.atan2(s.tp.x - swim.pos.x, s.tp.z - swim.pos.z); s.cool = false; snapCam = true;
}

// 小地圖上方顯示方向控制的狀態，玩家才知道環的姿勢有沒有被讀到
const STEER_LABEL = { right: '右轉', left: '左轉', up: '上升', down: '下潛' };
function steerTxt() {
  if (!ring.connected || ring.sim || ring.replay) return '';
  if (!steer.has) return '\n手把沒傳動作資料';
  if (ring.lost) return '\n健身環沒有訊號';
  const r = steer.raw || [0, 0, 0], rawTxt = Q.has('debug') ? `\n手把 x ${r[0].toFixed(2)}  y ${r[1].toFixed(2)}  z ${r[2].toFixed(2)}` : '';   // 除錯用：手把加速度計原始值（G），?debug 才顯示
  const off = `（偏 ${Math.round(steer.off || 0)}°${steer.cal ? '' : '，預設方向'}）` + rawTxt;
  if (steerHold > 0) return `\n環：出力中，${assist ? '自動沿路線游' : '先不轉向'}${off}`;
  return steer.which === 'rest' ? `\n環：拿正${off}` : `\n環：${STEER_LABEL[steer.which]} ${Math.round(Math.abs(steer.turn || steer.climb) * 100)}%${off}`;
}
// ---------- 校正方向：依序擺 5 個姿勢，各停 1.5 秒 ----------
const wait = ms => new Promise(r => setTimeout(r, ms));
let calP = 0, calSide = 0;
async function calibrate() {
  if (mode === 'cal') return;
  if (!steer.has) { toast('還沒收到健身環手把的動作資料<br>（手把的動作感測器可能沒開，方向先用鍵盤）'); return; }
  if (mode === 'task') endTask();
  recordFree();
  mode = 'cal'; document.body.classList.add('task');
  const cal = {};
  for (const [i, p] of POSES.entries()) {
    coach.setMove(MOVES[p.move]); coach.setActive(true); calP = p.p ?? (p.key === 'rest' ? 0 : 1); calSide = p.side || 0;
    for (let c = 3; c > 0; c--) { hintT = 0; hint(`校正方向 ${i + 1}/${POSES.length}　<b>${p.say}</b>　${c}`); await wait(1000); }
    steer.startCapture(); hintT = 0; hint(`校正方向 ${i + 1}/${POSES.length}　<b>${p.label}</b>：停住…`); await wait(1500);
    if (!steer.capture(p.key, cal)) {   // 這 1.5 秒沒取到任何樣本（視窗被切到背景、手把沒訊號）：整次作廢，保留原本的校正
      mode = 'free'; setSwimMove(swimMove); document.body.classList.remove('task'); ringUI();
      toast('校正中斷了（沒讀到手把的資料）<br>請留在這個視窗，再按一次「校正方向」'); return;
    }
  }
  const bad = steer.finish(cal);
  mode = 'free'; setSwimMove(swimMove); document.body.classList.remove('task'); ringUI();
  toast(bad.length ? `校正完成<br>「${bad.join('、')}」跟拿正的角度太像，分不出來，這幾個方向請用鍵盤` : '校正完成！<br>試試看側彎轉向、環舉高往後倒平上升、背捲下去環往前倒下潛');
}

// 結束：列出今天做的運動；按「回去繼續」可以接著玩
const avg = a => a.reduce((x, y) => x + y, 0) / a.length;
// 出力換算：環上的力量 ≈ 健身房器材同樣的重量（靜態力量相等，沒扣器材摩擦），單手下壓另外比左右
function forceSummary() {
  const lines = [];
  for (const [key, e] of LOG) {
    if (!e.kg.length) continue;
    const m = MOVES[key], k = e.kg.map(r => r.kg), star = e.kg.some(r => r.pulled) ? '*' : '';
    if (key === 'pulldown') lines.push(`<b>${m.name}</b>：平均每下 <b>${avg(k).toFixed(1)} kg${star}</b> × ${k.length} 下，相當於健身房<b>滑輪下拉 ${Math.round(avg(k))} kg × ${k.length} 下</b>`);
    else if (key === 'press') {
      const L = e.kg.filter(r => r.side > 0).map(r => r.kg), R = e.kg.filter(r => r.side < 0).map(r => r.kg);
      if (L.length && R.length) {
        const l = avg(L), r = avg(R), mx = Math.max(l, r, 1), diff = Math.abs(l - r) / mx * 100;
        lines.push(`<b>${m.name}</b>：左手平均 <b>${l.toFixed(1)} kg</b>、右手平均 <b>${r.toFixed(1)} kg</b>，差 <b>${diff.toFixed(0)}%</b>${diff > 15 ? '（差距偏大，弱的一側可以多練）' : '（左右平衡）'}
<div class="lr"><span>左</span><div class="bar2" style="width:${l / mx * 60}%;background:var(--accent)"></div></div>
<div class="lr"><span>右</span><div class="bar2" style="width:${r / mx * 60}%;background:var(--gold)"></div></div>`);
      } else lines.push(`<b>${m.name}</b>：平均每下 <b>${avg(k).toFixed(1)} kg</b> × ${k.length} 下`);
    } else lines.push(`<b>${m.name}</b>：平均每下 <b>${avg(k).toFixed(1)} kg${star}</b> × ${k.length} 下`);
  }
  if (!lines.length) return '';
  const any = [...LOG.values()].some(e => e.kg.some(r => r.pulled));
  return lines.join('<br>') + `<div class="note">kg 由健身環讀數換算（體重計校正，R²=0.92，只校正了「壓」的方向）${any ? '；* 為「拉」的方向，未校正，僅供參考' : ''}${ring.sim ? '；⚠ 這次是模擬資料' : ''}</div>`;
}
let beforeEnd = 'free';
function endGame() {
  if (mode === 'end' || mode === 'cal') return;
  if (mode === 'task') record(); else recordFree();
  beforeEnd = mode; mode = 'end'; coach.setActive(false);
  const rows = [...LOG].map(([k, e]) => {
    const m = MOVES[k];
    const kk = e.kg.length ? e.kg.map(r => r.kg) : null, star = e.kg.some(r => r.pulled) ? '*' : '';
    const force = kk ? `平均 ${avg(kk).toFixed(1)}${star}／最大 ${Math.max(...kk).toFixed(1)}${star}` : '—';
    return `<tr><td>${m.name}</td><td>${m.type === 'hold' ? '伸展' : '強化'}</td><td>${m.muscles}</td><td>${e.sets}</td><td>${m.type === 'hold' ? `${e.reps} 次・停住 ${Math.round(e.holdSec)} 秒` : `${e.reps} 下${e.auto ? `（${e.auto} 下沒接環，是自動數的）` : ''}`}</td><td>${force}</td></tr>`;
  }).join('');
  $('sumForce').innerHTML = forceSummary();
  const total = [...LOG.values()].reduce((a, e) => a + e.reps, 0);
  $('sumTable').innerHTML = rows ? `<tr><th>動作</th><th>類型</th><th>練到的肌肉</th><th>組數</th><th>次數</th><th>出力 kg</th></tr>${rows}` : '<tr><td>今天還沒有做完任何一下，下次見！</td></tr>';
  $('sumFoot').innerHTML = `運動時間 <b>${Math.floor(playT / 60)} 分 ${Math.floor(playT % 60)} 秒</b>　共 <b>${total}</b> 下　完成任務 <b>${solvedN()}</b> / ${STATIONS.length}　小魚 <b>${game.fish}</b> 隻　珍珠 <b>${game.pearls}</b> 顆　同伴 <b>${game.friends}</b> 群`;
  document.body.classList.add('ended');
}
function resume() {
  if (mode !== 'end') return;
  if (STATIONS.every(s => s.solved)) { location.reload(); return; }   // 全做完了就重新開始
  document.body.classList.remove('ended');
  mode = beforeEnd; coach.setActive(true);
}
$('endBtn').onclick = endGame;
$('resume').onclick = resume;
$('again').onclick = () => location.reload();
// 用 e.code（實體按鍵）判斷：按住 Shift 下潛時 e.key 會變大寫、中文輸入法開著時 e.key 是 'Process'，都會讓按鍵失靈
addEventListener('keydown', e => {
  if (e.repeat && e.code !== 'Tab') return;
  const c = e.code;
  if (c === 'Space' && mode === 'task') endTask();
  if (c === 'Enter' && mode === 'free' && offer) startTask(STATIONS.indexOf(offer));
  if (c === 'KeyN' && mode !== 'end' && mode !== 'cal') { const nt = nearestTask(); if (nt) jumpTo(STATIONS.indexOf(nt)); }
  if (c === 'KeyE' || c === 'Escape') mode === 'end' ? resume() : endGame();
  if (c === 'KeyF') fast = !fast;
  if (c === 'KeyG') { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen().catch(() => {}); }   // 全螢幕開關
  if (c === 'KeyH') document.body.classList.toggle('nohud');
  if (c === 'KeyM') toast(sfx.toggle() ? '音效開' : '音效關');
  if (c === 'KeyK') document.body.classList.toggle('showkeys');
  if (c === 'Tab') { e.preventDefault(); if (mode === 'free' && !e.repeat) nextSwimMove(); }
  if (c === 'KeyZ') { ring.zero(); steer.center(); toast('健身環已歸零、方向盤正中重設'); }
  if (c === 'KeyT' || c === 'KeyY') {
    if (steer.cal) toast('已經校正過方向，對調沒有作用<br>方向不對請按右上「重新校正方向」');   // 對調只對沒校正時的預設方向有效
    else { steer.flip(c === 'KeyT' ? 't' : 'y'); toast(c === 'KeyT' ? '左右轉向對調了' : '上升下潛對調了'); }
  }
});
// ---------- 同伴：每完成兩站，多一群小動物跟著人魚游 ----------
const FRIENDS = [
  { name: '一群黃色小魚', g: () => fishGeo(1, 0.42, ['#f5d000', '#fff6b0']), n: 8, size: 0.22 },
  { name: '小丑魚一家', g: () => fishGeo(1, 0.36, ['#ff7a1a', '#ffffff', '#ffffff']), n: 5, size: 0.2 },
  { name: '藍色條紋魚', g: () => fishGeo(1, 0.33, ['#1f5fd6', '#9fd0ff', '#0b1a4a']), n: 6, size: 0.25 },
  { name: '發光小水母', glow: 0x9ff7ff, n: 4, size: 0.18 },
  { name: '銀色沙丁魚群', g: () => fishGeo(1.3, 0.2, ['#6f8fa0', '#e8f2f5']), n: 14, size: 0.18 },
  { name: '粉紅小魚', g: () => fishGeo(1, 0.4, ['#ff8fb8', '#ffe0ec']), n: 7, size: 0.22 },
  { name: '金色發光魚', glow: 0xffd27a, n: 5, size: 0.2 },
];
const crew = [];
function addFriend() {
  const f = FRIENDS[game.friends++];
  const geo = f.g ? f.g() : new THREE.SphereGeometry(0.5, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.8, 1);
  const mat = f.g ? fishMat(0.12, 11) : new THREE.MeshStandardMaterial({ color: 0x103040, emissive: f.glow, emissiveIntensity: 2.5, transparent: true, opacity: 0.85, side: THREE.DoubleSide });
  const im = new THREE.InstancedMesh(geo, mat, f.n); im.frustumCulled = false; scene.add(im);
  const k = crew.length;
  crew.push({ im, f, fish: Array.from({ length: f.n }, () => ({ ph: rand() * 6.28, r: 1.6 + rand() * 1.6 + k * 0.25, h: rr(-0.6, 1.4), sp: rr(0.5, 0.9) * (k % 2 ? -1 : 1), sc: f.size * rr(0.8, 1.2) })) });
}
const CP = new THREE.Vector3(), CQ = new THREE.Quaternion(), CS = new THREE.Vector3(), CM = new THREE.Matrix4(), CV = new THREE.Vector3();
function updateCrew(t, hp) {
  for (const c of crew) {
    c.fish.forEach((f, i) => {
      const a = t * f.sp + f.ph;
      CP.set(hp.x + Math.cos(a) * f.r, hp.y + f.h + Math.sin(t * 1.3 + f.ph) * 0.3, hp.z + Math.sin(a) * f.r);
      CV.set(-Math.sin(a) * Math.sign(f.sp), 0, Math.cos(a) * Math.sign(f.sp));
      if (c.f.glow) { CQ.identity(); CS.setScalar(f.sc * (1 + 0.15 * Math.sin(t * 3 + f.ph))); }
      else { CQ.setFromUnitVectors(SZ, CV); CS.setScalar(f.sc); }
      CM.compose(CP, CQ, CS); c.im.setMatrixAt(i, CM);
    });
    c.im.instanceMatrix.needsUpdate = true;
  }
}

// ---------- 攝影機 ----------
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3();
let snapCam = true;
function updateCamera(dt, hp, fwd) {
  const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
  let wp, wl;
  if (mode === 'task' || mode === 'cal') {
    const s = STATIONS[stationIdx], k = mode === 'cal' ? 1 : Math.min(1, waitT / 3);
    const focus = mode === 'cal' ? hp.clone().addScaledVector(fwd, 6) : s.kind === 'shark' ? SHARK.position : s.tp;
    // 進站先從後面看機關，3 秒內轉到人魚斜前方（看得到她跟著教練做的動作）
    wp = hp.clone().addScaledVector(fwd, lerp(-7, 3.2, k)).addScaledVector(right, lerp(3, 5.5, k)).add(new THREE.Vector3(0, lerp(2.2, 1.6, k), 0));
    wl = hp.clone().add(new THREE.Vector3(0, 0.9, 0)).lerp(focus, lerp(0.55, 0.35, k));
  } else {
    wp = hp.clone().addScaledVector(fwd, -6).addScaledVector(right, 1.2).add(new THREE.Vector3(0, 2.0, 0));
    wl = hp.clone().addScaledVector(fwd, 8).addScaledVector(right, 0.8).add(new THREE.Vector3(0, 0.4, 0));
  }
  if (Q.has('hero')) { // 近拍人魚（看模型用）：?hero=角度
    const a = +(Q.get('hero') || 0) * Math.PI / 180, back = fwd.clone().multiplyScalar(-1);
    const dir = back.clone().multiplyScalar(Math.cos(a)).addScaledVector(right, Math.sin(a));
    const zm = +(Q.get("zoom") || 1); wp = hp.clone().addScaledVector(dir, 4.2 / zm).add(new THREE.Vector3(0, mer.pitch > 0.6 ? 1.2 : 1.4 / Math.sqrt(zm), 0));
    wl = mer.pitch > 0.6 ? hp.clone().add(new THREE.Vector3(0, 1.1, 0)) : hp.clone().addScaledVector(back, 1.2);
  }
  const gy = seabed(wp.x, wp.z) + 1; if (wp.y < gy) wp.y = gy;
  if (snapCam) { camPos.copy(wp); camLook.copy(wl); snapCam = false; }
  const k = 1 - Math.exp(-dt * 2.2); camPos.lerp(wp, k); camLook.lerp(wl, k);
  camera.position.copy(camPos); camera.lookAt(camLook);
}

// ---------- 建置 ----------
buildSeabed(); buildTrench(); scatterRocks(); kelp(); corals(); ruinsAlongRoute(); fishes(); reefFish(); shark(); godRays(); marineSnow(); surface(); trench();
stationFish(ST('fish')); stationShark(ST('shark')); stationCurrent(ST('current')); stationTemple(ST('temple')); stationGate(ST('gate'));
for (const s of STATIONS) if (!s.set) ({ lantern: stationLantern, clam: stationClam, geyser: stationGeyser })[s.kind](s);
mermaid();
// 建築的碰撞外形：直立的圓東西（石柱、圓形基座）當圓柱，其他（牆、倒下的柱子）當方盒
for (const m of SOLID_MESHES) {
  m.updateMatrixWorld(true);
  const b = new THREE.Box3().setFromObject(m), sz = b.getSize(new THREE.Vector3()), w = Math.max(sz.x, sz.z);
  const round = Math.abs(sz.x - sz.z) < 0.12 * w;
  OBST.solids.push({ b, c: b.getCenter(new THREE.Vector3()), round, r: w / 2 * (sz.y > w * 1.5 ? 0.75 : 1) });   // 細長的是石柱：柱身比柱頭柱腳細，半徑縮一點
}
scene.traverse(o => { if (o.material && o.material.isMeshStandardMaterial) o.material.envMapIntensity = 0.5; });
// 每個任務的位置（人魚要游到這附近）：魚群在半空、神殿任務在圓頂金環旁、城門在門中間，其他在機關旁邊
function taskPoint(s) {
  if (s.kind === 'fish') return s.school.center.clone();
  if (s.kind === 'shark') return at(s, 6, 0).add(new THREE.Vector3(0, 7, 0));
  if (s.kind === 'temple') { const c = at(s, 6, -14), e = at(s, 6, -5); e.y = c.y + 10.5; return e; }   // 圓頂金環靠路這一側的上方
  if (s.kind === 'current') return curve.getPointAt(s.u);
  if (s.kind === 'gate') return at(s, 12, 0).add(new THREE.Vector3(0, 9, 0));
  return s.focus.clone().add(new THREE.Vector3(0, 0.6, 0));
}
for (const s of STATIONS) s.tp = taskPoint(s);
for (const s of STATIONS) { let bd = 1e9; PS.forEach((q, i) => { const d = (q.x - s.tp.x) ** 2 + (q.z - s.tp.z) ** 2; if (d < bd) { bd = d; s.pi = i; } }); }   // 任務點在路線上的位置（自動沿路線用）
// ---- 任務光束：每個還沒做的任務點有一道從海底到水面的柔光（像水面照下來的光），任務點的高度最亮、有一團柔光；
// 遠遠就看得到要往哪游、要游多高。做完就消失；城門還鎖著時是灰藍色
// 光束是一片永遠面向鏡頭的長條，左右邊緣柔化（不是實心圓柱，那樣看起來像一根棍子）
const GLOW_TEX = canvasTex(128, (g, n) => { const gr = g.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.35, 'rgba(255,255,255,.35)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, n, n); });
const BEACONS = STATIONS.map(s => {
  const g = new THREE.Group(), floor = seabed(s.tp.x, s.tp.z), H = SURF - floor;
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
    uniforms: { uTime: U.uTime, uY: { value: s.tp.y }, uOp: { value: 0.2 }, uCol: { value: new THREE.Color(0xffe2a8) } },
    vertexShader: 'varying vec2 vUv; varying float vY; void main(){ vUv = uv; vec4 wp = modelMatrix*vec4(position,1.); vY = wp.y; gl_Position = projectionMatrix*viewMatrix*wp; }',
    fragmentShader: `uniform float uTime, uY, uOp; uniform vec3 uCol; varying vec2 vUv; varying float vY;
      void main(){ float e = 1. - abs(vUv.x*2. - 1.); float a = e*e*e;                       // 左右邊緣柔化
        float v = .22 + .78*exp(-pow((vY - uY)/5., 2.));                                    // 任務點的高度最亮
        float sh = .82 + .18*sin(uTime*1.3 + vY*.35);                                        // 輕輕流動
        gl_FragColor = vec4(uCol, a*v*sh*uOp); }`,
  });
  const beam = new THREE.Mesh(new THREE.PlaneGeometry(3.2, H), mat); beam.position.set(s.tp.x, floor + H / 2, s.tp.z);
  const smat = new THREE.SpriteMaterial({ map: GLOW_TEX, color: 0xffe2a8, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
  const mark = new THREE.Sprite(smat); mark.position.copy(s.tp); mark.scale.setScalar(3.2);
  g.add(beam, mark); scene.add(g);
  return { s, g, mat, smat, beam, mark };
});
{ const p = curve.getPointAt(0.01), t = curve.getTangentAt(0.01); swim.pos.copy(p); swim.yaw = Math.atan2(t.x, t.z); swim.fwd.set(Math.sin(swim.yaw), 0, Math.cos(swim.yaw)); }
setSwimMove(0);
if (Q.has('view')) jumpTo(Math.min(STATIONS.length, Math.max(1, +Q.get('view'))) - 1);
addEventListener('resize', () => { renderer.setSize(innerWidth, innerHeight); composer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); });

// ---------- 主迴圈 ----------
const clock = new THREE.Clock();
const ctrlRows = { fwd: $('cFwd'), turn: $('cTurn'), up: $('cUp'), down: $('cDown') };
function step(dt) {
  simT += dt; U.uTime.value = simT; grade.uniforms.uTime.value = simT;
  if (hintT > 0 && (hintT -= dt) <= 0) { hintEl.innerHTML = hintBase; hintEl.classList.remove('flash'); }
  const cs = coach.state;
  if (mode === 'free') freeSwim(dt);
  else if (mode === 'task') {
    // 停在任務點旁邊、面向任務，跟著教練做一組；做完拿獎勵，停 2.5 秒看機關變化，再回到自由游
    waitT += dt;
    const s = STATIONS[stationIdx];
    swim.pos.lerp(s.stand, 1 - Math.exp(-dt * 1.5)); swim.speed = 0; swim.vy = 0; swim.turn = swim.climb = 0;
    const want = Math.atan2(s.tp.x - swim.pos.x, s.tp.z - swim.pos.z);
    swim.yaw += Math.atan2(Math.sin(want - swim.yaw), Math.cos(want - swim.yaw)) * (1 - Math.exp(-dt * 2));
    swim.fwd.set(Math.sin(swim.yaw), 0, Math.cos(swim.yaw));
    if (cs.done > lastDone) { lastDone = cs.done; onRepDone(s); }
    if (doneT < 0 && cs.finished) complete();
    if (doneT >= 0) { doneT += dt; if (auto && doneT > 2.5) { if (s.kind === 'gate') { endTask(); endGame(); } else endTask(); } }
  } else if (mode === 'cal') steer.sample();
  if (mode !== 'end') playT += dt;
  sfx.update(dt, mode === 'free' ? swim.real || 0 : 0, mode === 'free' ? swim.vy : 0);
  const hp = swim.pos.clone(), fwd = swim.fwd.clone(), yaw = swim.yaw;
  hp.y += Math.sin(simT * 1.3) * 0.15;
  hero.position.copy(hp); U.uHero.value.copy(hp).y += 0.3;
  if (mode === 'task' || mode === 'cal') U.uHeroB.value.copy(hp).y -= 2.2; else U.uHeroB.value.copy(hp).addScaledVector(fwd, -2.4);   // 尾巴那一端：游泳時在後面，直立時在下面
  // 做任務、校正時身體立起來（看得到跟著教練做的動作）；自由游時身體平的，上下游時頭跟著抬或低
  const upright = mode === 'task' || mode === 'cal';
  mer.pitch = lerp(mer.pitch || 0, upright ? (mer.rig ? 1.2 : 0.5) : 0, 0.04);
  mer.roll = lerp(mer.roll || 0, swim.turn * 0.35, 0.06);
  hero.rotation.set(-swim.vy * 0.12 - mer.pitch, yaw, -mer.roll, 'YXZ');
  animateMermaid(simT, !upright, cs.pose);   // 自由游時一直是游泳姿勢
  updateCamera(dt, hp, fwd);
  camFollow.position.set(camera.position.x, 0, camera.position.z);
  sun.position.copy(hp).addScaledVector(LIGHT_DIR, 80); sun.target.position.copy(hp);
  {
    const td = trenchD(hp.x, hp.z), deep = smooth(-12, -40, hp.y) * (1 - smooth(TR.OUT, TR.OUT + 12, td));   // 0 平常 ~ 1 海溝深處
    FOG.copy(FOG0).lerp(FOG_DEEP, deep * 0.94); scene.fog.density = lerp(0.026, 0.034, deep);
    sun.intensity = 2.6 * (1 - 0.92 * deep); hemi.intensity = 1.6 * (1 - 0.5 * deep);
    if (mode === 'free' && !TR.seen && td < TR.OUT) { TR.seen = true; hint('旁邊有一道<b>海溝</b>，往下潛可以進去探險', 5); }
    if (mode === 'free' && !TR.found && TR.end && hp.distanceTo(TR.end) < 10) { TR.found = true; game.pearls += 5; sfx.complete(); toast('找到海溝最深處的紫水晶<br>珍珠 +5'); }
  }
  // 雪花粒子跟著鏡頭循環
  const cp = camera.position;
  for (let i = 0; i < snowPos.length; i += 3) {
    snowPos[i + 1] -= dt * 0.15; snowPos[i] += Math.sin(simT * 0.3 + i) * dt * 0.05;
    for (const [k, r] of [[0, 30], [1, 15], [2, 30]]) { const c = cp.getComponent(k), d = snowPos[i + k] - c; if (d > r) snowPos[i + k] -= 2 * r; else if (d < -r) snowPos[i + k] += 2 * r; }
  }
  snow.geometry.attributes.position.needsUpdate = true;
  // 事件
  const st = stationIdx >= 0 ? STATIONS[stationIdx] : null, active = mode === 'task';
  const sk = SHARK.userData, sc = ST('shark');
  if (active && st.kind === 'shark') { sk.r = lerp(sk.r, st.solved ? 30 : 6 + 4 * cs.p, st.solved ? 0.02 : 0.05); } else sk.r = lerp(sk.r, sc.solved ? 30 : 12, 0.01);
  sk.a += dt * 0.45;
  sharkMixer?.update(dt * (active && st.kind === 'shark' ? 1.6 : 1));
  const sCenter = active && st.kind === 'shark' ? hp : sc.tp;
  SHARK.position.set(sCenter.x + Math.cos(sk.a) * sk.r, sCenter.y + 1 + Math.sin(sk.a * 2) * 0.6, sCenter.z + Math.sin(sk.a) * sk.r);
  SHARK.rotation.set(0, Math.atan2(-Math.sin(sk.a), Math.cos(sk.a)), 0.25);
  ST('current').flow = lerp(ST('current').flow, active && st.kind === 'current' ? 1 : 0, 0.03);
  const fs = ST('fish').school; if (fs) { fs.hero = hp; fs.pull = hp.clone().add(fwd.clone().multiplyScalar(1.5)); fs.pullK = active && st.kind === 'fish' ? cs.p * 0.6 : 0; }
  if (GATE) GATE.power = lerp(GATE.power, GATE.target, dt * 0.8);
  { const locked = gateLocked();
    for (const b of BEACONS) {
      b.g.visible = !b.s.solved && !(active && b.s === st);   // 正在做的那個任務先藏起來，不擋畫面
      if (!b.g.visible) continue;
      const lock = b.s.kind === 'gate' && locked, far = Math.min(1, Math.max(0.3, 1.25 - swim.pos.distanceTo(b.s.tp) / 150));
      const col = lock ? 0x7f9aa6 : 0xffe2a8, pulse = 0.85 + 0.15 * Math.sin(simT * 2.2);
      b.mat.uniforms.uCol.value.set(col); b.mat.uniforms.uOp.value = (lock ? 0.1 : 0.22) * far;
      b.beam.rotation.y = Math.atan2(camera.position.x - b.s.tp.x, camera.position.z - b.s.tp.z);   // 光束面向鏡頭
      b.smat.color.set(col); b.smat.opacity = (lock ? 0.2 : 0.5) * far * pulse; b.mark.scale.setScalar(3.2 * pulse);
    } }
  for (const g of GLOWS) g.m.emissiveIntensity = g.base * (0.75 + 0.25 * Math.sin(simT * g.sp));
  for (const f of ANIM) f(simT);
  updateSchools(simT); updateCrew(simT, hp);
  for (const s of STATIONS) if (s.fx) s.fx(dt, simT, active && s === st, cs.p, cs.done / cs.reps);
  grade.uniforms.uLetter.value = lerp(grade.uniforms.uLetter.value, 0, dt * 3);
  if (mode === 'cal') coach.setDrive({ p: calP, fix: calP, side: calSide, done: 0, phase: 'effort' });
  else if (ring.connected || (mode === 'task' && taskRing)) { drive.p = ring.connected ? ring.level() : 0; drive.done = mode === 'free' ? freeReps.length : reps.length; drive.phase = ring.connected ? ring.phase : 'rest'; coach.setDrive(drive); }
  else if (mode === 'free') coach.setDrive({ p: 0, done: 0, phase: 'rest' });   // 沒接環：教練照節奏示範，但不會自己算次數
  else if (Q.has('pose')) coach.setDrive({ p: +Q.get('pose'), done: 0, phase: 'effort' });   // 截圖用：把人魚固定在動作的某個進度
  else coach.setDrive(null);
  coach.update(dt);
  if (active || mode === 'free') updateForceHud();
  drawRadar(swim.pos, yaw);
  // 介面
  ui.mname.textContent = cs.move.name; ui.muscle.textContent = cs.move.muscles;
  ui.rep.textContent = active ? `${cs.rep} / ${cs.reps}` : mode === 'free' ? `${freeReps.length} / ${cs.reps}` : '— / —';
  ui.cue.textContent = active || mode === 'free' ? cs.cue : mode === 'cal' ? '照著做，停住' : '';
  ui.ctag.textContent = mode === 'free' ? '往前游的動作　按手把 Y 換下一個' : mode === 'cal' ? '校正方向' : '教練示範';
  ui.pearls.textContent = game.pearls;
  ui.prog.textContent = `任務 ${solvedN()} / ${STATIONS.length}`;
  ui.bar.style.width = (active || mode === 'free' ? cs.p * 100 : 0) + '%';
  ui.depth.textContent = `水深 ${Math.max(0, Math.round(SURF - swim.pos.y))} 公尺　速度 ${(mode === 'free' ? swim.real || 0 : 0).toFixed(1)} m/s` + steerTxt();
  ctrlRows.fwd.classList.toggle('on', swim.speed > 1);
  ctrlRows.turn.classList.toggle('on', Math.abs(swim.turn) > 0.15);
  ctrlRows.up.classList.toggle('on', swim.climb > 0.15);
  ctrlRows.down.classList.toggle('on', swim.climb < -0.15);
}

function render() {
  composer.render();
  const w = coachCanvas.clientWidth, h = coachCanvas.clientHeight;
  if (coachCanvas.width !== Math.floor(w * coachRenderer.getPixelRatio())) coachRenderer.setSize(w, h, false);
  coach.camera.aspect = w / h; coach.camera.updateProjectionMatrix();
  coachRenderer.render(coach.scene, coach.camera);
}
const pre = +(Q.get('t') || 0);
for (let k = 0; k < pre * 30; k++) step(1 / 30);
// 載入畫面等人魚模型載完才淡出（最多等 8 秒），不然一開始畫面上沒有主角
Promise.race([mer.loaded, wait(8000)]).then(() => document.body.classList.add('ready'));
window.__ready = true; window.__swim = swim; window.__obst = OBST; window.__schools = SCHOOLS; window.__tr = { TR, trenchPoint, seabed, speedOf };
// 重拍 demo 用：腳本切換往前游的動作、開始重播出力、結束顯示結算
window.__demo = {
  move(key) { recordFree(); setSwimMove(SWIM_MOVES.indexOf(key)); hint(`換成「<b>${MOVES[key].name}</b>」`, 1.6); },
  go() { ring.replayGo?.(); },
  done: () => ring.replayDone?.(),
  end() { endGame(); },
};
renderer.setAnimationLoop(() => { step(Math.min(0.05, clock.getDelta())); render(); });
