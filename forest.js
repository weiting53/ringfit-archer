// Ringbound — The Verdant Ruins（森林遺跡）：沿固定路線前進的冒險場景。
// 場景全部程序化產生（地形、樹、草、石頭、遺跡），主角沿用 KayKit Rogue_Hooded。
// 網址參數：?view=1~5 直接站在第 N 站；?t=秒 先快轉；?low 低畫質；?nocoach 不畫教練框
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { createCoach, MOVES } from './coach.js';

const Q = new URLSearchParams(location.search);
const LOW = Q.has('low');
const SHOW_COACH = !Q.has('nocoach');

// ---------- 亂數與雜訊 ----------
let seed = 20261123;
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
  return lerp(lerp(grad(PERM[A], x, y), grad(PERM[B], x - 1, y), u),
    lerp(grad(PERM[A + 1], x, y - 1), grad(PERM[B + 1], x - 1, y - 1), u), v) * 0.25;
}
const fbm = (x, y, o = 5) => { let s = 0, a = 1, f = 1, n = 0; for (let i = 0; i < o; i++) { s += a * noise2(x * f, y * f); n += a; a *= 0.5; f *= 2.03; } return s / n; };
const noise3 = (x, y, z) => noise2(x + z * 1.7, y - z * 1.3) * 0.6 + noise2(y * 1.3 + 5.2, z * 1.1 - x * 0.7) * 0.4;

// ---------- 路線與站點 ----------
const PATH_XZ = [[0, 20], [0, 0], [10, -30], [-8, -60], [-20, -95], [5, -125], [25, -150], [15, -185], [-10, -215], [-15, -250], [0, -282]];
const flatCurve = new THREE.CatmullRomCurve3(PATH_XZ.map(([x, z]) => new THREE.Vector3(x, 0, z)), false, 'catmullrom', 0.5);
const PATH_SAMPLES = flatCurve.getSpacedPoints(500);
const END = PATH_SAMPLES[PATH_SAMPLES.length - 1];
const END_DIR = END.clone().sub(PATH_SAMPLES[PATH_SAMPLES.length - 8]).normalize();

export const STATIONS = [
  { u: 0.10, name: '林間營地', goal: '出發，前往森林深處', move: 'pulldown' },
  { u: 0.31, name: '封印石門', goal: '拉開封印，打開石門', move: 'pulldown' },
  { u: 0.52, name: '瀑布湖畔', goal: '在湖邊喚醒水之符文', move: 'pulldown' },
  { u: 0.74, name: '古樹神殿', goal: '點亮古樹下的石柱', move: 'pulldown' },
  { u: 0.97, name: '日落古環', goal: '啟動古環', move: 'pulldown' },
];
for (const s of STATIONS) {
  s.p = flatCurve.getPointAt(s.u);
  s.t = flatCurve.getTangentAt(s.u);
  s.r = new THREE.Vector3(-s.t.z, 0, s.t.x); // 右手邊
}
const LAKE = STATIONS[2].p.clone().add(STATIONS[2].r.clone().multiplyScalar(30));
const FALL = LAKE.clone().add(STATIONS[2].r.clone().multiplyScalar(19));

// 到路線的距離場（網格查表，地形和擺放都用）
const DF_N = 320, DF_MIN_X = -350, DF_MIN_Z = -500, DF_SIZE = 700, DF_STEP = DF_SIZE / (DF_N - 1);
const DF = new Float32Array(DF_N * DF_N);
for (let j = 0; j < DF_N; j++) for (let i = 0; i < DF_N; i++) {
  const x = DF_MIN_X + i * DF_STEP, z = DF_MIN_Z + j * DF_STEP;
  let m = 1e9;
  for (let k = 0; k < PATH_SAMPLES.length; k += 2) { const p = PATH_SAMPLES[k]; const d = (p.x - x) ** 2 + (p.z - z) ** 2; if (d < m) m = d; }
  DF[j * DF_N + i] = Math.sqrt(m);
}
function distPath(x, z) {
  const fx = Math.min(DF_N - 1.001, Math.max(0, (x - DF_MIN_X) / DF_STEP)), fz = Math.min(DF_N - 1.001, Math.max(0, (z - DF_MIN_Z) / DF_STEP));
  const i = Math.floor(fx), j = Math.floor(fz), a = fx - i, b = fz - j;
  return lerp(lerp(DF[j * DF_N + i], DF[j * DF_N + i + 1], a), lerp(DF[(j + 1) * DF_N + i], DF[(j + 1) * DF_N + i + 1], a), b);
}

// ---------- 地形高度 ----------
function heightAt(x, z) {
  const base = fbm(x * 0.004 + 3, z * 0.004 - 7, 3) * 14;
  const d = distPath(x, z);
  const beyond = (x - END.x) * END_DIR.x + (z - END.z) * END_DIR.z; // 終點前方 >0
  let hills = fbm(x * 0.012, z * 0.012, 5) * 16 + Math.max(0, d - 22) * 0.42 + fbm(x * 0.05, z * 0.05, 3) * 2.2;
  hills *= 1 - smooth(5, 50, beyond); // 終點前方的山壁打開
  let h = base + hills * smooth(3.5, 28, d);
  // 終點是懸崖觀景台：前方掉到谷底，再遠一點是遠山剪影
  h -= smooth(14, 70, beyond) * 55;
  h += smooth(160, 320, beyond) * (40 + fbm(x * 0.01, z * 0.01, 4) * 60);
  // 湖：挖一個碗；湖後面拉高成瀑布崖
  const ld = Math.hypot(x - LAKE.x, z - LAKE.z);
  h -= Math.exp(-((ld / 15) ** 2)) * 9;
  const fd = Math.hypot(x - FALL.x, z - FALL.z);
  h += Math.exp(-((fd / 11) ** 2)) * 22;
  return h;
}
const groundY = (x, z) => heightAt(x, z);
const PATH_Y = s => heightAt(s.x, s.z);
const curve = new THREE.CatmullRomCurve3(flatCurve.getSpacedPoints(160).map(p => new THREE.Vector3(p.x, PATH_Y(p) + 0.02, p.z)), false, 'catmullrom', 0.5);
for (const s of STATIONS) s.p.y = groundY(s.p.x, s.p.z);

// ---------- 渲染器、場景 ----------
const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, LOW ? 1 : 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const FOG = new THREE.Color('#b7ad95');
scene.fog = new THREE.FogExp2(FOG, 0.0042);
const camera = new THREE.PerspectiveCamera(52, innerWidth / innerHeight, 0.1, 2500);

// 天空與太陽：黃昏、太陽在前進方向左前方，低角度長影子
const SUN = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(78), THREE.MathUtils.degToRad(215));
const sky = new Sky();
sky.scale.setScalar(5000);
Object.assign(sky.material.uniforms, {});
sky.material.uniforms.turbidity.value = 7;
sky.material.uniforms.rayleigh.value = 1.6;
sky.material.uniforms.mieCoefficient.value = 0.0035;
sky.material.uniforms.mieDirectionalG.value = 0.86;
sky.material.uniforms.sunPosition.value.copy(SUN);
scene.add(sky);
{
  const pm = new THREE.PMREMGenerator(renderer);
  const skyScene = new THREE.Scene();
  const s2 = new Sky(); s2.scale.setScalar(5000); s2.material.uniforms.sunPosition.value.copy(SUN);
  s2.material.uniforms.turbidity.value = 7; s2.material.uniforms.rayleigh.value = 1.6;
  skyScene.add(s2);
  scene.environment = pm.fromScene(skyScene, 0.04).texture;
}

const sun = new THREE.DirectionalLight(0xffd2a1, 3.8);
sun.castShadow = true;
sun.shadow.mapSize.set(LOW ? 1024 : 2048, LOW ? 1024 : 2048);
const SC = sun.shadow.camera; SC.left = -45; SC.right = 45; SC.top = 45; SC.bottom = -45; SC.near = 1; SC.far = 260;
sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.04;
scene.add(sun, sun.target);
scene.add(new THREE.HemisphereLight(0xb9d0e8, 0x4a5a2e, 1.25));

// ---------- 共用：材質加料（青苔、風） ----------
const U = { uTime: { value: 0 } };
const GLSL_NOISE = `
float h21(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
float vnoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(h21(i),h21(i+vec2(1,0)),f.x), mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x), f.y); }`;
function addMoss(mat, amount = 1, mossCol = '#4f6b2c') {
  mat.onBeforeCompile = sh => {
    sh.uniforms.uMoss = { value: new THREE.Color(mossCol) };
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWP; varying vec3 vWN;')
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
        vec4 wpm = vec4(transformed,1.0); vec3 wn = objectNormal;
        #ifdef USE_INSTANCING
          wpm = instanceMatrix * wpm; wn = mat3(instanceMatrix) * wn;
        #endif
        vWP = (modelMatrix * wpm).xyz; vWN = normalize(mat3(modelMatrix) * wn);`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vWP; varying vec3 vWN; uniform vec3 uMoss;' + GLSL_NOISE)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float n = vnoise(vWP.xz*0.9 + vWP.y*0.3)*0.6 + vnoise(vWP.xz*3.7)*0.4;
        float moss = smoothstep(0.35, 0.8, vWN.y*0.75 + n*0.55 - 0.1) * ${amount.toFixed(2)};
        moss = max(moss, smoothstep(0.75, 1.0, n) * 0.35 * ${amount.toFixed(2)});
        float dirt = smoothstep(0.6, 0.0, vWP.y - ${'0.0'}) * 0.0;
        diffuseColor.rgb = mix(diffuseColor.rgb, uMoss * (0.75 + n*0.5), moss);`);
  };
  return mat;
}
function addWind(mat, amp) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = sh => {
    sh.uniforms.uTime = U.uTime;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec3 ip = vec3(0.0);
        #ifdef USE_INSTANCING
          ip = instanceMatrix[3].xyz;
        #endif
        float hh = max(position.y, 0.0);
        float w = sin(uTime*1.6 + ip.x*0.21 + ip.z*0.17) * 0.6 + sin(uTime*2.7 + ip.z*0.5 + position.x) * 0.3;
        transformed.x += w * hh * hh * ${amp.toFixed(4)};
        transformed.z += w * 0.6 * hh * hh * ${amp.toFixed(4)};`);
    if (prev) prev(sh);
  };
  return mat;
}

function canvasTex(size, draw, repeat = 1) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat, repeat);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}
// 石材貼圖：石塊縫＋斑點
const STONE_TEX = canvasTex(512, (g, s) => {
  g.fillStyle = '#9d968a'; g.fillRect(0, 0, s, s);
  for (let i = 0; i < 9000; i++) { const v = 120 + rand() * 70; g.fillStyle = `rgba(${v},${v - 4},${v - 12},0.25)`; g.fillRect(rand() * s, rand() * s, rr(1, 4), rr(1, 4)); }
  g.strokeStyle = 'rgba(45,40,34,0.55)'; g.lineWidth = 3;
  const rows = 6;
  for (let r = 0; r < rows; r++) {
    const y = r * s / rows; g.beginPath(); g.moveTo(0, y); g.lineTo(s, y); g.stroke();
    let x = (r % 2) * 40 + rr(0, 30);
    while (x < s) { g.beginPath(); g.moveTo(x, y); g.lineTo(x + rr(-3, 3), y + s / rows); g.stroke(); x += rr(70, 140); }
  }
  g.strokeStyle = 'rgba(40,35,30,0.35)'; g.lineWidth = 1.2;
  for (let i = 0; i < 30; i++) { g.beginPath(); let x = rand() * s, y = rand() * s; g.moveTo(x, y); for (let k = 0; k < 6; k++) { x += rr(-14, 14); y += rr(4, 16); g.lineTo(x, y); } g.stroke(); }
});
const BARK_TEX = canvasTex(256, (g, s) => {
  g.fillStyle = '#5a4535'; g.fillRect(0, 0, s, s);
  for (let i = 0; i < 160; i++) { g.strokeStyle = `rgba(${rr(20, 60)},${rr(15, 40)},${rr(10, 30)},0.6)`; g.lineWidth = rr(1, 4); const x = rand() * s; g.beginPath(); g.moveTo(x, 0); g.bezierCurveTo(x + rr(-8, 8), s * 0.3, x + rr(-8, 8), s * 0.7, x + rr(-6, 6), s); g.stroke(); }
});
BARK_TEX.repeat.set(2, 3);

const stoneMat = addMoss(new THREE.MeshStandardMaterial({ map: STONE_TEX, color: 0xd8d0c0, roughness: 0.92 }), 1.0);
const rockMat = addMoss(new THREE.MeshStandardMaterial({ color: 0x8a857a, roughness: 0.95, flatShading: true }), 0.9);
const barkMat = addWind(addMoss(new THREE.MeshStandardMaterial({ map: BARK_TEX, roughness: 1 }), 0.5), 0.0015);

// ---------- 地形 ----------
function buildTerrain() {
  const seg = LOW ? 200 : 300;
  const g = new THREE.PlaneGeometry(900, 900, seg, seg);
  g.rotateX(-Math.PI / 2);
  g.translate(0, 0, -160);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) pos.setY(i, heightAt(pos.getX(i), pos.getZ(i)));
  g.computeVertexNormals();
  const nrm = g.attributes.normal;
  const col = new Float32Array(pos.count * 3);
  const grass1 = new THREE.Color('#4d6b25'), grass2 = new THREE.Color('#7a8a33'), moss = new THREE.Color('#344a1e');
  const dirt = new THREE.Color('#7b6447'), dirt2 = new THREE.Color('#5d4a35'), rock = new THREE.Color('#7d776c'), c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i), y = pos.getY(i), ny = nrm.getY(i);
    const n = fbm(x * 0.06, z * 0.06, 3) * 0.5 + 0.5, n2 = fbm(x * 0.21 + 9, z * 0.21, 2) * 0.5 + 0.5;
    c.copy(grass1).lerp(grass2, smooth(0.35, 0.75, n)).lerp(moss, smooth(0.55, 0.8, n2) * 0.6);
    const d = distPath(x, z);
    const pathW = 1.7 + fbm(x * 0.1, z * 0.1, 2) * 0.8;
    c.lerp(dirt.clone().lerp(dirt2, n2), 1 - smooth(pathW, pathW + 1.4, d));
    c.lerp(rock, smooth(0.82, 0.62, ny));
    // 營地、站點周圍踩出的空地
    for (const s of STATIONS) { const sd = Math.hypot(x - s.p.x, z - s.p.z); c.lerp(dirt, (1 - smooth(4, 9, sd)) * 0.35 * n); }
    if (y < waterLevel + 0.4 && Math.hypot(x - LAKE.x, z - LAKE.z) < 30) c.lerp(new THREE.Color('#6b5e48'), 0.7);
    col.set([c.r, c.g, c.b], i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, envMapIntensity: 0.4 }));
  m.receiveShadow = true;
  scene.add(m);
}

// 湖面高度：取湖邊一圈最低點再往下一點
let waterLevel = Infinity;
for (let k = 0; k < 48; k++) { const a = k / 48 * Math.PI * 2; waterLevel = Math.min(waterLevel, heightAt(LAKE.x + Math.cos(a) * 17, LAKE.z + Math.sin(a) * 17)); }
waterLevel -= 0.6;

// ---------- 幾何小工具 ----------
function prep(g, colorFn) {
  g = g.index ? g.toNonIndexed() : g;
  if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  const p = g.attributes.position, col = new Float32Array(p.count * 3), c = new THREE.Color();
  for (let i = 0; i < p.count; i++) { colorFn(c, p.getX(i), p.getY(i), p.getZ(i)); col.set([c.r, c.g, c.b], i * 3); }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
const white = c => c.setRGB(1, 1, 1);
function taperedTube(points, r0, r1, radial = 7, seg = 10) {
  const cv = new THREE.CatmullRomCurve3(points);
  const g = new THREE.TubeGeometry(cv, seg, 1, radial, false);
  const p = g.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i <= seg; i++) {
    const t = i / seg, ctr = cv.getPointAt(t), r = lerp(r0, r1, t);
    for (let j = 0; j <= radial; j++) { const k = i * (radial + 1) + j; v.fromBufferAttribute(p, k).sub(ctr).multiplyScalar(r).add(ctr); p.setXYZ(k, v.x, v.y, v.z); }
  }
  g.computeVertexNormals();
  return g;
}
function blob(r, detail, cx, cy, cz, rough = 0.28) {
  const g = new THREE.IcosahedronGeometry(r, detail);
  const p = g.attributes.position, n = g.attributes.normal, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const k = 1 + rough * noise3(v.x * 0.9 + cx, v.y * 0.9 + cy, v.z * 0.9 + cz) + 0.08 * noise3(v.x * 3, v.y * 3, v.z * 3);
    v.multiplyScalar(k);
    p.setXYZ(i, v.x + cx, v.y + cy, v.z + cz);
    v.normalize(); n.setXYZ(i, v.x, v.y * 0.8 + 0.2, v.z); // 圓滑法線＝卡通樹冠
  }
  return g;
}

// ---------- 樹 ----------
const LEAF_COLS = ['#557a2a', '#6d8c2e', '#4a6d2d', '#7f8f31', '#8a7a2c'];
function makeBroadleaf(type) {
  const H = rr(5.5, 8), parts = [], leaves = [];
  const lean = new THREE.Vector3(rr(-0.6, 0.6), 0, rr(-0.6, 0.6));
  const trunkPts = [0, 0.33, 0.66, 1].map(t => new THREE.Vector3(lean.x * t * t + rr(-0.2, 0.2) * t, H * t, lean.z * t * t + rr(-0.2, 0.2) * t));
  parts.push(taperedTube([new THREE.Vector3(0, -0.4, 0), ...trunkPts], 0.42, 0.14, 8, 10));
  const top = trunkPts[3];
  const base = new THREE.Color(pick(LEAF_COLS));
  const ends = [top.clone().add(new THREE.Vector3(0, 0.6, 0))];
  const nb = 4 + Math.floor(rand() * 3);
  for (let b = 0; b < nb; b++) {
    const t = rr(0.45, 0.85), a = b / nb * Math.PI * 2 + rr(-0.4, 0.4);
    const o = new THREE.Vector3(lean.x * t * t, H * t, lean.z * t * t);
    const len = rr(2.2, 3.6);
    const e = o.clone().add(new THREE.Vector3(Math.cos(a) * len, len * rr(0.45, 0.8), Math.sin(a) * len));
    const m = o.clone().lerp(e, 0.5).add(new THREE.Vector3(0, 0.3, 0));
    parts.push(taperedTube([o, m, e], 0.16, 0.05, 5, 5));
    ends.push(e);
  }
  for (const e of ends) {
    const r = rr(1.4, 2.1);
    const sub = 2 + Math.floor(rand() * 2);
    for (let k = 0; k < sub; k++) {
      const c = e.clone().add(new THREE.Vector3(rr(-1, 1), rr(-0.3, 0.7), rr(-1, 1)));
      const tint = base.clone().offsetHSL(rr(-0.02, 0.02), rr(-0.05, 0.05), rr(-0.04, 0.04));
      leaves.push(prep(blob(r * rr(0.7, 1), 2, c.x, c.y, c.z), (col, x, y, z) => {
        const up = (y - c.y) / r; // -1 下 ~ 1 上
        col.copy(tint).multiplyScalar(0.7 + 0.55 * smooth(-1, 1, up));
        col.lerp(new THREE.Color('#c8b452'), smooth(0.5, 1.1, up) * 0.25);
      }));
    }
  }
  return { trunk: mergeGeometries(parts.map(g => prep(g, white))), leaf: mergeGeometries(leaves), h: H };
}
function makePine() {
  const H = rr(9, 14);
  const trunk = prep(taperedTube([new THREE.Vector3(0, -0.4, 0), new THREE.Vector3(0, H * 0.5, 0), new THREE.Vector3(0, H, 0)], 0.35, 0.06, 7, 6), white);
  const leaves = [], base = new THREE.Color(pick(['#2f4f2c', '#36532e', '#2c4a33']));
  const layers = 6;
  for (let i = 0; i < layers; i++) {
    const t = i / (layers - 1), r = lerp(3.0, 0.9, t), y = lerp(H * 0.28, H * 0.95, t);
    const g = new THREE.ConeGeometry(r, r * 1.5, 10, 2, true);
    const p = g.attributes.position, v = new THREE.Vector3();
    for (let k = 0; k < p.count; k++) {
      v.fromBufferAttribute(p, k);
      const ang = Math.atan2(v.z, v.x), rad = Math.hypot(v.x, v.z);
      const jag = 1 + 0.18 * Math.sin(ang * 7 + i) * (rad / r);
      p.setXYZ(k, v.x * jag, v.y + y + (rad / r) * -0.35 * Math.sin(ang * 3 + i), v.z * jag);
    }
    g.computeVertexNormals();
    leaves.push(prep(g, (col, x, yy) => { col.copy(base).multiplyScalar(0.6 + 0.5 * smooth(y - r, y + r * 0.8, yy)); }));
  }
  return { trunk, leaf: mergeGeometries(leaves), h: H };
}
const leafMat = addWind(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, envMapIntensity: 0.6 }), 0.0022);
const pineMat = addWind(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide, envMapIntensity: 0.5 }), 0.0012);

const TREE_TYPES = [makeBroadleaf(), makeBroadleaf(), makeBroadleaf(), makePine(), makePine()];
function placeInstanced(list, typeIdx, mats) {
  const t = TREE_TYPES[typeIdx];
  const im1 = new THREE.InstancedMesh(t.trunk, barkMat, list.length), im2 = new THREE.InstancedMesh(t.leaf, typeIdx >= 3 ? pineMat : leafMat, list.length);
  list.forEach((m, i) => { im1.setMatrixAt(i, m); im2.setMatrixAt(i, m); });
  for (const im of [im1, im2]) { im.castShadow = true; im.receiveShadow = true; scene.add(im); }
}
function scatterTrees() {
  const buckets = TREE_TYPES.map(() => []);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
  const N = LOW ? 900 : 1600;
  let tries = 0, placed = 0;
  while (placed < N && tries++ < N * 8) {
    const st = pick(PATH_SAMPLES);
    const ang = rand() * Math.PI * 2, dist = 7 + Math.pow(rand(), 1.4) * 110;
    const x = st.x + Math.cos(ang) * dist, z = st.z + Math.sin(ang) * dist;
    const d = distPath(x, z);
    if (d < 10 + rand() * 4) continue;
    if (STATIONS.some(S => Math.hypot(x - S.p.x, z - S.p.z) < 16)) continue;
    if (Math.hypot(x - LAKE.x, z - LAKE.z) < 22) continue;
    const beyond = (x - END.x) * END_DIR.x + (z - END.z) * END_DIR.z;
    if (beyond > 8 && beyond < 150) continue;
    const y = groundY(x, z);
    const type = d > 35 || rand() < 0.25 ? (rand() < 0.6 ? 3 + Math.floor(rand() * 2) : Math.floor(rand() * 3)) : Math.floor(rand() * 3);
    const sc = rr(0.8, 1.35) * (d > 40 ? 1.2 : 1);
    m.compose(p.set(x, y, z), q.setFromEuler(new THREE.Euler(rr(-0.05, 0.05), rand() * 6.28, rr(-0.05, 0.05))), s.set(sc, sc * rr(0.9, 1.15), sc));
    buckets[type].push(m.clone());
    placed++;
  }
  buckets.forEach((b, i) => b.length && placeInstanced(b, i));
}

// ---------- 草、花 ----------
function buildGrass() {
  const blades = [];
  for (let b = 0; b < 7; b++) {
    const h = rr(0.35, 0.75), w = rr(0.035, 0.06), a = rand() * Math.PI, ox = rr(-0.25, 0.25), oz = rr(-0.25, 0.25), bend = rr(0.05, 0.22);
    const g = new THREE.BufferGeometry();
    const ca = Math.cos(a), sa = Math.sin(a);
    const pts = [[-w, 0], [w, 0], [-w * 0.6, h * 0.5], [w * 0.6, h * 0.5], [0, h]];
    const pos = [], col = [];
    const P = ([px, py]) => { const t = py / h; return [ox + px * ca + bend * t * t * sa, py, oz + px * sa - bend * t * t * ca]; };
    const tri = [[0, 1, 2], [1, 3, 2], [2, 3, 4]];
    for (const tr of tri) for (const k of tr) { pos.push(...P(pts[k])); const t = pts[k][1] / h; col.push(lerp(0.32, 1.0, t), lerp(0.42, 1.0, t), lerp(0.18, 0.62, t)); }
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(new Array(pos.length).fill(0).map((_, i) => i % 3 === 1 ? 1 : 0), 3));
    blades.push(g);
  }
  const clump = mergeGeometries(blades);
  const mat = addWind(new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 1, envMapIntensity: 0.3 }), 0.55);
  const N = LOW ? 14000 : 32000;
  const im = new THREE.InstancedMesh(clump, mat, N);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), c = new THREE.Color();
  const tints = ['#5f7f2a', '#7d9233', '#4f6e2a', '#93963a', '#6a8a3a'];
  let i = 0, tries = 0;
  while (i < N && tries++ < N * 6) {
    const st = pick(PATH_SAMPLES);
    const x = st.x + rr(-30, 30), z = st.z + rr(-30, 30);
    const d = distPath(x, z);
    if (d < 2.3 + rand() * 1.5 || d > 32) continue;
    const y = groundY(x, z);
    if (y < waterLevel + 0.3 && Math.hypot(x - LAKE.x, z - LAKE.z) < 25) continue;
    const sc = rr(0.7, 1.5) * (d < 4 ? 0.6 : 1);
    m.compose(p.set(x, y - 0.03, z), q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rand() * 6.28), s.set(sc, sc, sc));
    im.setMatrixAt(i, m);
    im.setColorAt(i, c.set(pick(tints)).offsetHSL(0, 0, rr(-0.05, 0.05)));
    i++;
  }
  im.count = i;
  im.receiveShadow = true;
  scene.add(im);

  // 小花
  const fg = new THREE.IcosahedronGeometry(0.07, 0);
  const fm = new THREE.MeshStandardMaterial({ roughness: 0.6, emissive: 0x221100 });
  const FN = 2500, fi = new THREE.InstancedMesh(fg, fm, FN);
  const fc = ['#f4e3a1', '#e8a3b8', '#f7f2ea', '#c7a6f0', '#f0b25a'];
  let k = 0;
  while (k < FN) {
    const st = pick(PATH_SAMPLES), x = st.x + rr(-20, 20), z = st.z + rr(-20, 20), d = distPath(x, z);
    if (d < 3 || d > 22) continue;
    const y = groundY(x, z);
    if (y < waterLevel + 0.3 && Math.hypot(x - LAKE.x, z - LAKE.z) < 25) continue;
    m.compose(p.set(x, y + rr(0.25, 0.5), z), q.identity(), s.setScalar(rr(0.7, 1.3)));
    fi.setMatrixAt(k, m); fi.setColorAt(k, c.set(pick(fc))); k++;
  }
  scene.add(fi);
}

// ---------- 石頭 ----------
function makeRock(sd) {
  let g = new THREE.IcosahedronGeometry(1, 3);
  g.deleteAttribute('uv'); g.deleteAttribute('normal');
  g = mergeVertices(g);
  const p = g.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const k = 1 + 0.35 * noise3(v.x * 1.2 + sd, v.y * 1.2, v.z * 1.2 - sd) + 0.1 * noise3(v.x * 4, v.y * 4 + sd, v.z * 4);
    v.multiplyScalar(k); v.y = v.y < -0.2 ? -0.2 + (v.y + 0.2) * 0.3 : v.y; // 底部壓平
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}
function scatterRocks() {
  const geos = [makeRock(1), makeRock(7), makeRock(13)];
  const lists = [[], [], []];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
  for (let i = 0; i < 420; i++) {
    const st = pick(PATH_SAMPLES), ang = rand() * 6.28, dd = rr(3.5, 45);
    const x = st.x + Math.cos(ang) * dd, z = st.z + Math.sin(ang) * dd;
    if (distPath(x, z) < 3) continue;
    const big = rand() < 0.12, sc = big ? rr(1.8, 3.5) : rr(0.25, 0.9);
    m.compose(p.set(x, groundY(x, z) - sc * 0.1, z), q.setFromEuler(new THREE.Euler(rr(-0.3, 0.3), rand() * 6.28, rr(-0.3, 0.3))), s.set(sc * rr(0.8, 1.4), sc * rr(0.6, 1), sc * rr(0.8, 1.4)));
    lists[i % 3].push(m.clone());
  }
  // 湖邊和瀑布崖的大石
  for (let i = 0; i < 40; i++) {
    const a = rand() * 6.28, r = rr(14, 20), x = LAKE.x + Math.cos(a) * r, z = LAKE.z + Math.sin(a) * r;
    if (distPath(x, z) < 4) continue;
    const sc = rr(0.8, 2.4);
    m.compose(p.set(x, groundY(x, z) - 0.3, z), q.setFromEuler(new THREE.Euler(0, rand() * 6.28, 0)), s.set(sc, sc * 0.7, sc));
    lists[i % 3].push(m.clone());
  }
  lists.forEach((l, i) => { const im = new THREE.InstancedMesh(geos[i], rockMat, l.length); l.forEach((mm, k) => im.setMatrixAt(k, mm)); im.castShadow = im.receiveShadow = true; scene.add(im); });
}

// ---------- 遺跡零件 ----------
function addMesh(g, mat, x, y, z, ry = 0, cast = true) {
  const m = new THREE.Mesh(g, mat); m.position.set(x, y, z); m.rotation.y = ry; m.castShadow = cast; m.receiveShadow = true; scene.add(m); return m;
}
function pillarGeo(h, r = 0.55, broken = false) {
  const prof = [[r * 1.45, 0], [r * 1.45, 0.35], [r * 1.25, 0.45], [r * 1.05, 0.6], [r, 0.8], [r * 0.92, h - 0.8]];
  if (!broken) prof.push([r * 1.05, h - 0.55], [r * 1.3, h - 0.4], [r * 1.5, h - 0.35], [r * 1.5, h], [0.01, h]);
  else prof.push([r * 0.9, h - 0.1], [0.01, h + 0.2]);
  const g = new THREE.LatheGeometry(prof.map(([a, b]) => new THREE.Vector2(a, b)), 22);
  const p = g.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const ang = Math.atan2(v.z, v.x), y = v.y;
    if (y > 0.85 && y < h - 0.85) { const f = 1 + 0.045 * Math.cos(ang * 11); v.x *= f; v.z *= f; }
    if (broken && y > h - 0.6) { const cut = noise2(Math.cos(ang) * 2, Math.sin(ang) * 2) * 0.8; v.y = Math.min(v.y, h - 0.3 + cut); }
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}
function blockWall(len, rows, bw = 1.2, bh = 0.55, depth = 0.8, ruin = 0.6) {
  const geos = [];
  for (let r = 0; r < rows; r++) {
    let x = -len / 2 + (r % 2 ? bw / 2 : 0);
    const keep = len * (1 - ruin * (r / rows) * rand());
    while (x < -len / 2 + keep) {
      const w = bw * rr(0.8, 1.15);
      const g = new THREE.BoxGeometry(w - 0.04, bh - 0.03, depth * rr(0.92, 1.05));
      g.translate(x + w / 2, r * bh + bh / 2, rr(-0.04, 0.04));
      g.rotateY(rr(-0.015, 0.015));
      geos.push(g);
      x += w;
    }
  }
  const g = mergeGeometries(geos);
  // 盒子 uv 依世界尺寸重設，貼圖才不會拉伸
  const p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) { const ax = Math.abs(n.getX(i)) > 0.5; uv.setXY(i, (ax ? p.getZ(i) : p.getX(i)) * 0.25, p.getY(i) * 0.25 + (Math.abs(n.getY(i)) > 0.5 ? p.getZ(i) * 0.25 : 0)); }
  return g;
}
function runeTexture(color = '#7ff0d0') {
  return canvasTex(512, (g, s) => {
    g.fillStyle = '#000'; g.fillRect(0, 0, s, s);
    g.translate(s / 2, s / 2);
    g.strokeStyle = color; g.shadowColor = color; g.shadowBlur = 18; g.lineCap = 'round';
    for (const [r, w] of [[200, 6], [168, 3], [100, 5]]) { g.lineWidth = w; g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.stroke(); }
    g.lineWidth = 5;
    for (let k = 0; k < 16; k++) {
      g.save(); g.rotate(k / 16 * Math.PI * 2); g.translate(0, -184);
      g.beginPath();
      const t = k % 4;
      if (t === 0) { g.moveTo(-8, -8); g.lineTo(8, 8); g.moveTo(8, -8); g.lineTo(-8, 8); }
      else if (t === 1) { g.moveTo(0, -10); g.lineTo(0, 10); g.moveTo(-8, 0); g.lineTo(8, 0); }
      else if (t === 2) { g.arc(0, 0, 8, 0, Math.PI * 1.5); }
      else { g.moveTo(-9, 8); g.lineTo(0, -10); g.lineTo(9, 8); }
      g.stroke(); g.restore();
    }
    g.lineWidth = 7;
    g.beginPath(); for (let k = 0; k < 6; k++) { const a = k / 6 * Math.PI * 2 - Math.PI / 2; g[k ? 'lineTo' : 'moveTo'](Math.cos(a) * 100, Math.sin(a) * 100); } g.closePath(); g.stroke();
    g.beginPath(); g.arc(0, 0, 30, 0, Math.PI * 2); g.stroke();
  }, 1);
}
const GLOWS = []; // 會呼吸的發光材質

// 沿路的石燈籠
function lanterns() {
  const geoBase = new THREE.CylinderGeometry(0.18, 0.25, 0.9, 8), geoBox = new THREE.BoxGeometry(0.5, 0.45, 0.5), geoRoof = new THREE.ConeGeometry(0.48, 0.35, 4);
  const lampMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffb357, emissiveIntensity: 3.2 });
  GLOWS.push({ m: lampMat, base: 3.2, sp: 2.1 });
  for (let u = 0.03; u < 0.98; u += 0.045) {
    if (STATIONS.some(s => Math.abs(s.u - u) < 0.03)) continue;
    const p = flatCurve.getPointAt(u), t = flatCurve.getTangentAt(u), side = (Math.round(u * 100) % 2 ? 1 : -1);
    const x = p.x - t.z * 2.6 * side, z = p.z + t.x * 2.6 * side, y = groundY(x, z);
    addMesh(geoBase, stoneMat, x, y + 0.45, z);
    addMesh(geoBox, stoneMat, x, y + 1.12, z, rand());
    addMesh(new THREE.BoxGeometry(0.3, 0.26, 0.52), lampMat, x, y + 1.12, z, 0, false);
    addMesh(geoRoof, stoneMat, x, y + 1.52, z, Math.PI / 4);
  }
}

// ---------- 各站 ----------
const ANIM = []; // 每幀更新的東西
function frameAt(s, fwd, right, up = 0) { return s.p.clone().add(s.t.clone().multiplyScalar(fwd)).add(s.r.clone().multiplyScalar(right)).setY(groundY(s.p.x + s.t.x * fwd + s.r.x * right, s.p.z + s.t.z * fwd + s.r.z * right) + up); }
const yawOf = t => Math.atan2(t.x, t.z);

function stationCamp(s) {
  const c = frameAt(s, 1, 5.5);
  // 營火：石圈、木柴、火焰
  for (let k = 0; k < 9; k++) { const a = k / 9 * 6.28; const g = makeRockSmall(); const m = addMesh(g, rockMat, c.x + Math.cos(a) * 0.85, c.y + 0.05, c.z + Math.sin(a) * 0.85, a); m.scale.setScalar(0.28); }
  const logMat = new THREE.MeshStandardMaterial({ map: BARK_TEX, roughness: 1 });
  for (let k = 0; k < 4; k++) { const m = addMesh(new THREE.CylinderGeometry(0.09, 0.1, 1.1, 7), logMat, c.x, c.y + 0.25, c.z, k * 0.8); m.rotation.z = 1.1; m.rotation.order = 'YZX'; }
  const fireTex = canvasTex(128, (g, n) => { const gr = g.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2); gr.addColorStop(0, 'rgba(255,240,200,1)'); gr.addColorStop(0.3, 'rgba(255,160,60,0.8)'); gr.addColorStop(1, 'rgba(255,60,0,0)'); g.fillStyle = gr; g.fillRect(0, 0, n, n); });
  const flames = [];
  for (let k = 0; k < 7; k++) {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: fireTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    sp.position.set(c.x, c.y + 0.5, c.z); scene.add(sp); flames.push({ sp, ph: rand() * 10 });
  }
  const light = new THREE.PointLight(0xff8a3a, 30, 18, 1.6);
  light.position.set(c.x, c.y + 1.2, c.z); scene.add(light);
  ANIM.push(t => {
    light.intensity = 26 + Math.sin(t * 13) * 4 + Math.sin(t * 7.3) * 3;
    for (const f of flames) { const k = (t * 1.3 + f.ph) % 1; f.sp.position.set(c.x + Math.sin(f.ph * 5) * 0.15, c.y + 0.35 + k * 1.1, c.z + Math.cos(f.ph * 3) * 0.15); f.sp.scale.setScalar(lerp(0.9, 0.2, k)); f.sp.material.opacity = 1 - k; }
  });
  // 帳篷
  const tent = new THREE.Group();
  const cloth = new THREE.MeshStandardMaterial({ color: 0x9a4b34, roughness: 0.95, side: THREE.DoubleSide });
  for (const sgn of [1, -1]) { const pl = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 2.0), cloth); pl.position.set(sgn * 0.65, 0.78, 0); pl.rotation.set(0, Math.PI / 2, sgn * 0.62); pl.castShadow = true; tent.add(pl); }
  const tp = frameAt(s, 5, 7.5);
  tent.position.copy(tp); tent.rotation.y = yawOf(s.t) + 0.6; scene.add(tent);
  // 坐的木頭、背包
  addMesh(new THREE.CylinderGeometry(0.22, 0.22, 1.8, 9), logMat, c.x - 1.6, c.y + 0.2, c.z + 0.6, 0.4).rotation.z = Math.PI / 2;
  blockRuin(frameAt(s, -6, -7), yawOf(s.t), 5, 3);
}
function makeRockSmall() { return makeRock(Math.floor(rand() * 100)); }
function blockRuin(p, ry, len, rows) { const g = blockWall(len, rows); addMesh(g, stoneMat, p.x, p.y - 0.2, p.z, ry); }

let GATE;
function stationGate(s) {
  const ry = yawOf(s.t);
  const c = frameAt(s, 9, 0);
  const local = (x, y, z) => c.clone().add(s.r.clone().multiplyScalar(x)).add(s.t.clone().multiplyScalar(z)).add(new THREE.Vector3(0, y, 0));
  const H = 9;
  for (const sx of [-4.2, 4.2]) { const p = local(sx, 0, 0); addMesh(pillarGeo(H, 0.85), stoneMat, p.x, c.y - 0.3, p.z, ry); }
  const lintel = blockWall(11.5, 2, 1.6, 0.7, 1.9, 0);
  const lp = local(0, H - 0.4, 0); addMesh(lintel, stoneMat, lp.x, lp.y, lp.z, ry);
  // 門板（左右兩扇）＋符文
  const rune = runeTexture('#7ff0d0');
  const doorMats = [-1, 1].map(sd => {
    const m = new THREE.MeshStandardMaterial({ map: STONE_TEX, color: 0xb7af9f, roughness: 0.9, emissive: 0xffffff, emissiveMap: rune, emissiveIntensity: 2.2 });
    rune.offset.set(0, 0);
    return m;
  });
  const doors = [-1, 1].map((sd, i) => {
    const pivot = new THREE.Group();
    const hinge = local(sd * 3.4, 0, 0); pivot.position.set(hinge.x, c.y - 0.1, hinge.z); pivot.rotation.y = ry;
    const g = new THREE.BoxGeometry(3.4, 7.6, 0.45);
    // uv：左右兩扇各拿符文的一半
    const uv = g.attributes.uv;
    for (let k = 0; k < uv.count; k++) uv.setX(k, i === 0 ? uv.getX(k) * 0.5 : 0.5 + uv.getX(k) * 0.5);
    g.translate(sd * 1.7, 3.8, 0);
    const m = new THREE.Mesh(g, doorMats[i]); m.castShadow = m.receiveShadow = true;
    pivot.add(m); scene.add(pivot);
    GLOWS.push({ m: doorMats[i], base: 2.2, sp: 1.4 });
    return { pivot, sd };
  });
  GATE = { doors, open: 0, ry };
  ANIM.push(() => { for (const d of doors) d.pivot.rotation.y = ry + d.sd * GATE.open * 1.35; });
  // 兩側殘牆與傾倒石柱
  for (const sd of [-1, 1]) {
    const w = local(sd * 9, 0, 0.5); addMesh(blockWall(6, 5), stoneMat, w.x, w.y - 0.3, w.z, ry);
    const fp = local(sd * 7, 0.6, -6); const fm = addMesh(pillarGeo(6, 0.55, true), stoneMat, fp.x, fp.y, fp.z, ry + sd * 0.4); fm.rotation.z = Math.PI / 2 * sd; fm.rotation.order = 'YXZ';
  }
  // 引道兩旁石柱
  for (let k = 1; k <= 3; k++) for (const sd of [-1, 1]) { const p = local(sd * 3.6, 0, -k * 5); addMesh(pillarGeo(rr(2.5, 6), 0.45, rand() < 0.7), stoneMat, p.x, p.y - 0.2, p.z, rand()); }
}

let WATER;
function stationLake(s) {
  const wmat = new THREE.ShaderMaterial({
    transparent: true, fog: true,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uTime: { value: 0 }, uSun: { value: SUN.clone() }, uCenter: { value: new THREE.Vector2(LAKE.x, LAKE.z) } }]),
    vertexShader: `varying vec3 vWP;
      #include <fog_pars_vertex>
      void main(){ vec4 wp = modelMatrix*vec4(position,1.); vWP = wp.xyz; vec4 mvPosition = viewMatrix*wp; gl_Position = projectionMatrix*mvPosition;
      #include <fog_vertex>
      }`,
    fragmentShader: `uniform float uTime; uniform vec3 uSun; uniform vec2 uCenter; varying vec3 vWP; ${GLSL_NOISE}
      #include <common>
      #include <fog_pars_fragment>
      void main(){
        vec2 p = vWP.xz;
        float n1 = vnoise(p*0.35 + vec2(uTime*0.12, uTime*0.07)), n2 = vnoise(p*0.9 - vec2(uTime*0.18, -uTime*0.1));
        vec3 nrm = normalize(vec3((n1-0.5)*0.6 + (n2-0.5)*0.3, 1., (n2-0.5)*0.6));
        vec3 V = normalize(cameraPosition - vWP);
        float fres = pow(1. - max(dot(V, nrm), 0.), 4.);
        float r = length(p - uCenter) / 30.;
        vec3 deep = vec3(0.03, 0.17, 0.17), shallow = vec3(0.16, 0.38, 0.30);
        vec3 col = mix(deep, shallow, smoothstep(0.35, 1.0, r));
        col = mix(col, vec3(0.75, 0.72, 0.6), fres*0.55);
        vec3 H = normalize(normalize(uSun) + V);
        col += vec3(1., .8, .55) * pow(max(dot(nrm, H), 0.), 160.) * 2.5;
        float foam = smoothstep(0.82, 0.98, r + (n2-0.5)*0.15);
        col = mix(col, vec3(0.85), foam*0.5);
        gl_FragColor = vec4(col, 0.92);
        #include <fog_fragment>
      }`,
  });
  WATER = new THREE.Mesh(new THREE.CircleGeometry(30, 64), wmat);
  WATER.rotation.x = -Math.PI / 2;
  WATER.position.set(LAKE.x, waterLevel, LAKE.z);
  scene.add(WATER);
  // 瀑布
  const top = groundY(FALL.x, FALL.z) - 1.5, h = top - waterLevel;
  const dirToLake = LAKE.clone().sub(FALL).setY(0).normalize();
  const fallPos = FALL.clone().add(dirToLake.clone().multiplyScalar(7.5));
  const fallMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, uniforms: { uTime: U.uTime },
    vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: `varying vec2 vUv; uniform float uTime; ${GLSL_NOISE}
      void main(){ vec2 p = vec2(vUv.x*14., vUv.y*3. + uTime*2.2);
        float n = vnoise(p)*0.6 + vnoise(p*2.3+7.)*0.4;
        float streak = smoothstep(0.35, 0.9, n);
        float edge = smoothstep(0., .12, vUv.x)*smoothstep(1., .88, vUv.x);
        vec3 col = mix(vec3(.55,.75,.78), vec3(1.), streak);
        gl_FragColor = vec4(col*1.15, (0.45 + streak*0.5)*edge*smoothstep(0.,.05,vUv.y)); }`,
  });
  const fall = new THREE.Mesh(new THREE.PlaneGeometry(5, h + 2, 1, 8), fallMat);
  fall.position.set(fallPos.x, waterLevel + h / 2, fallPos.z);
  fall.lookAt(fallPos.clone().add(dirToLake).setY(fall.position.y));
  // 彎曲成往外拋的弧
  { const p = fall.geometry.attributes.position; for (let i = 0; i < p.count; i++) { const t = 1 - (p.getY(i) + (h + 2) / 2) / (h + 2); p.setZ(i, Math.sin(t * Math.PI * 0.5) * -1.2 + 1.2); } fall.geometry.computeVertexNormals(); }
  scene.add(fall);
  // 水霧粒子
  const mistN = 260, mg = new THREE.BufferGeometry(), mp = new Float32Array(mistN * 3), mph = new Float32Array(mistN);
  for (let i = 0; i < mistN; i++) { mph[i] = rand(); }
  mg.setAttribute('position', new THREE.BufferAttribute(mp, 3));
  const mistTex = canvasTex(64, (g, n) => { const gr = g.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2); gr.addColorStop(0, 'rgba(255,255,255,0.9)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, n, n); });
  const mist = new THREE.Points(mg, new THREE.PointsMaterial({ size: 1.6, map: mistTex, transparent: true, opacity: 0.35, depthWrite: false }));
  scene.add(mist);
  const base = new THREE.Vector3(fall.position.x, waterLevel, fall.position.z);
  ANIM.push(t => { for (let i = 0; i < mistN; i++) { const k = (t * 0.25 + mph[i]) % 1, a = mph[i] * 40; mp[i * 3] = base.x + Math.cos(a) * k * 4 + dirToLake.x * 1.5; mp[i * 3 + 1] = base.y + k * 3; mp[i * 3 + 2] = base.z + Math.sin(a) * k * 4 + dirToLake.z * 1.5; } mg.attributes.position.needsUpdate = true; });
  // 湖中的斷柱與符文石碑
  for (let k = 0; k < 5; k++) { const a = rr(-1, 1), r = rr(6, 14); const p = LAKE.clone().add(new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r)); addMesh(pillarGeo(rr(3, 6), 0.5, true), stoneMat, p.x, waterLevel - 1, p.z, rand()); }
  const stele = frameAt(s, 2, 5);
  addMesh(new THREE.BoxGeometry(1.6, 3.2, 0.5), stoneMat, stele.x, stele.y + 1.4, stele.z, yawOf(s.t) + Math.PI / 2 + 0.3);
  const rm = new THREE.MeshStandardMaterial({ color: 0, emissive: 0xffffff, emissiveMap: runeTexture('#8fd0ff'), emissiveIntensity: 2.5, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
  GLOWS.push({ m: rm, base: 2.5, sp: 1.1 });
  const rp = addMesh(new THREE.PlaneGeometry(1.3, 1.3), rm, stele.x, stele.y + 1.7, stele.z, yawOf(s.t) + Math.PI / 2 + 0.3, false);
  rp.translateZ(0.26);
}

function stationTemple(s) {
  const c = frameAt(s, 4, -13);
  const ry = yawOf(s.t);
  // 兩層圓形平台＋階梯
  addMesh(new THREE.CylinderGeometry(10, 10.6, 1.2, 40), stoneMat, c.x, c.y - 0.2, c.z);
  addMesh(new THREE.CylinderGeometry(7, 7.4, 0.8, 40), stoneMat, c.x, c.y + 0.75, c.z);
  for (let k = 0; k < 10; k++) {
    const a = k / 10 * 6.28, p = new THREE.Vector3(c.x + Math.cos(a) * 8.6, 0, c.z + Math.sin(a) * 8.6);
    addMesh(pillarGeo(k % 3 === 0 ? rr(2, 4) : 7, 0.5, k % 3 === 0), stoneMat, p.x, c.y + 0.35, p.z, a);
  }
  // 環形橫樑（只剩一段）
  const arc = new THREE.Mesh(new THREE.TorusGeometry(8.6, 0.45, 8, 40, Math.PI * 0.9), stoneMat);
  arc.rotation.x = Math.PI / 2; arc.position.set(c.x, c.y + 7.6, c.z); arc.rotation.z = ry + 0.6; arc.castShadow = true; scene.add(arc);
  // 古樹（放大的樹，長在平台中央）
  const t = makeBroadleaf();
  const g = new THREE.Group();
  const tr = new THREE.Mesh(t.trunk, barkMat), lf = new THREE.Mesh(t.leaf, leafMat);
  tr.castShadow = lf.castShadow = true; tr.receiveShadow = lf.receiveShadow = true;
  g.add(tr, lf); g.scale.setScalar(2.6); g.position.set(c.x, c.y + 1.1, c.z); scene.add(g);
  // 根部的發光石柱（等待點亮）
  const orbMat = new THREE.MeshStandardMaterial({ color: 0, emissive: 0x9cff9c, emissiveIntensity: 2.6 });
  GLOWS.push({ m: orbMat, base: 2.6, sp: 0.9 });
  for (let k = 0; k < 4; k++) { const a = k / 4 * 6.28 + 0.4; const o = addMesh(new THREE.OctahedronGeometry(0.35), orbMat, c.x + Math.cos(a) * 4.5, c.y + 2.4, c.z + Math.sin(a) * 4.5, 0, false); ANIM.push(tt => { o.position.y = c.y + 2.4 + Math.sin(tt * 1.5 + k) * 0.2; o.rotation.y = tt; }); addMesh(pillarGeo(1.5, 0.3), stoneMat, o.position.x, c.y + 1.1, o.position.z); }
  // 階梯朝路
  for (let k = 0; k < 4; k++) { const p = c.clone().add(s.r.clone().multiplyScalar(10.4 + k * 0.7)); addMesh(new THREE.BoxGeometry(4, 0.3, 0.7), stoneMat, p.x, c.y + 0.25 - k * 0.3, p.z, ry); }
}

let PORTAL;
function stationRing(s) {
  const c = frameAt(s, 10, 0);
  const ry = yawOf(s.t);
  const g = new THREE.Group(); g.position.copy(c); g.rotation.y = ry; scene.add(g);
  // 大石環：用石塊沿圓排成一圈，有缺角
  const blocks = [];
  for (let k = 0; k < 26; k++) {
    if (k === 7 || k === 8) continue;
    const a = k / 26 * Math.PI * 2;
    const b = new THREE.BoxGeometry(1.5, 1.35, 1.6);
    b.translate(0, 6.2, 0); b.rotateZ(a);
    blocks.push(b);
  }
  const ringGeo = mergeGeometries(blocks);
  const rm = new THREE.Mesh(ringGeo, stoneMat); rm.position.y = 7.4; rm.castShadow = true; rm.receiveShadow = true; g.add(rm);
  const baseG = blockWall(6, 3, 1.4, 0.7, 2.6, 0.2); const bm = new THREE.Mesh(baseG, stoneMat); bm.castShadow = true; g.add(bm);
  // 內圈符文光環
  const portalMat = new THREE.MeshBasicMaterial({ color: 0xffc77a, transparent: true, opacity: 0.0, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false, map: runeTexture('#ffd08a') });
  const pm = new THREE.Mesh(new THREE.CircleGeometry(5.3, 64), portalMat); pm.position.y = 7.4; g.add(pm);
  const glowRing = new THREE.Mesh(new THREE.TorusGeometry(5.4, 0.08, 8, 96), new THREE.MeshStandardMaterial({ color: 0, emissive: 0xffc77a, emissiveIntensity: 3 }));
  glowRing.position.y = 7.4; g.add(glowRing);
  PORTAL = { mat: portalMat, power: 0.25 };
  ANIM.push(t => { portalMat.opacity = PORTAL.power * (0.7 + 0.3 * Math.sin(t * 2)); pm.rotation.z = t * 0.15; });
  // 觀景台石欄
  for (const sd of [-1, 1]) { const p = frameAt(s, 4, sd * 6); addMesh(blockWall(5, 2), stoneMat, p.x, p.y - 0.2, p.z, ry + Math.PI / 2); }
}

// ---------- 光束、飄浮光點 ----------
function godRays() {
  const tex = canvasTex(64, (g, n) => { const gr = g.createLinearGradient(0, 0, 0, n); gr.addColorStop(0, 'rgba(255,230,180,0.9)'); gr.addColorStop(1, 'rgba(255,230,180,0)'); g.fillStyle = gr; g.fillRect(0, 0, n, n); const gx = g.createLinearGradient(0, 0, n, 0); });
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.07, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
  const dir = SUN.clone().normalize();
  for (let k = 0; k < 40; k++) {
    const st = pick(PATH_SAMPLES), x = st.x + rr(-14, 14), z = st.z + rr(-14, 14), y = groundY(x, z);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(rr(1.2, 3.5), 30), mat);
    const center = new THREE.Vector3(x, y, z).add(dir.clone().multiplyScalar(15));
    m.position.copy(center);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    m.rotateY(rand() * 3);
    scene.add(m);
  }
}
function motes() {
  const N = LOW ? 600 : 1400, g = new THREE.BufferGeometry(), p = new Float32Array(N * 3), ph = new Float32Array(N);
  for (let i = 0; i < N; i++) { const st = pick(PATH_SAMPLES); const x = st.x + rr(-18, 18), z = st.z + rr(-18, 18); p.set([x, groundY(x, z) + rr(0.3, 5), z], i * 3); ph[i] = rand() * 100; }
  g.setAttribute('position', new THREE.BufferAttribute(p, 3)); g.setAttribute('ph', new THREE.BufferAttribute(ph, 1));
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uTime: U.uTime, uPR: { value: renderer.getPixelRatio() } },
    vertexShader: `attribute float ph; uniform float uTime; uniform float uPR; varying float vA;
      void main(){ vec3 q = position + vec3(sin(uTime*0.4+ph)*0.8, sin(uTime*0.7+ph*1.3)*0.5, cos(uTime*0.35+ph)*0.8);
        vec4 mv = modelViewMatrix*vec4(q,1.); gl_Position = projectionMatrix*mv;
        vA = 0.5+0.5*sin(uTime*2.+ph*7.); gl_PointSize = uPR * 9. * (0.6+vA) / -mv.z * 4.; }`,
    fragmentShader: `varying float vA; void main(){ float d = length(gl_PointCoord-0.5); gl_FragColor = vec4(vec3(1.,.85,.5)*1.6, smoothstep(.5,.0,d)*vA); }`,
  });
  scene.add(new THREE.Points(g, mat));
}

// ---------- 主角 ----------
const hero = new THREE.Group(); scene.add(hero);
let mixer, acts = {};
const shadowBlob = new THREE.Mesh(new THREE.CircleGeometry(0.55, 24), new THREE.MeshBasicMaterial({ color: 0, transparent: true, opacity: 0.35, depthWrite: false }));
shadowBlob.rotation.x = -Math.PI / 2; shadowBlob.position.y = 0.03; hero.add(shadowBlob);
async function loadHero() {
  try {
    const gl = await new GLTFLoader().loadAsync('models/chars/Rogue_Hooded.glb');
    const o = gl.scene;
    const h = new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3()).y;
    o.scale.setScalar(1.75 / h);
    o.traverse(m => { if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; } });
    hero.add(o);
    mixer = new THREE.AnimationMixer(o);
    for (const n of ['Walking_A', 'Idle', 'Running_A', 'Cheer']) { const c = gl.animations.find(a => a.name === n); if (c) acts[n] = mixer.clipAction(c); }
    acts.Idle?.play();
  } catch (e) {
    console.warn('主角模型載入失敗，用膠囊代替', e);
    const m = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 1.1), new THREE.MeshStandardMaterial({ color: 0x556070 }));
    m.position.y = 0.85; m.castShadow = true; hero.add(m);
  }
}
let curAct = 'Idle';
function playAct(n) { if (n === curAct || !acts[n]) return; acts[n].reset().fadeIn(0.35).play(); acts[curAct]?.fadeOut(0.35); curAct = n; }

// ---------- 後製：bloom＋調色 ----------
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.32, 0.6, 0.97);
composer.addPass(bloom);
composer.addPass(new OutputPass());
const grade = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uLetter: { value: 0 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
  fragmentShader: `uniform sampler2D tDiffuse; uniform float uTime; uniform float uLetter; varying vec2 vUv;
    float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)))*43758.5453); }
    void main(){
      vec2 d = vUv - 0.5;
      vec3 c = vec3(texture2D(tDiffuse, vUv - d*0.0025).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv + d*0.0025).b);
      float l = dot(c, vec3(.299,.587,.114));
      c = mix(c, c*c*(3.-2.*c), 0.22);                                  // S 曲線
      c += mix(vec3(-.012,.008,.03), vec3(.045,.018,-.03), smoothstep(.15,.85,l)); // 暗部偏青、亮部偏暖
      c = mix(vec3(l), c, 1.1);
      c *= 1. - dot(d,d)*1.05;                                          // 暗角
      c += (h(vUv*1000. + uTime) - .5) * .022;                          // 底片顆粒
      float bar = step(vUv.y, uLetter) + step(1.-uLetter, vUv.y);       // 電影黑邊
      gl_FragColor = vec4(mix(c, vec3(0.), bar), 1.); }`,
});
composer.addPass(grade);

// ---------- 教練框 ----------
const coach = createCoach();

// ---------- 小地圖 ----------
const mapC = document.getElementById('radar'), mctx = mapC.getContext('2d');
function drawRadar(pos, yaw) {
  const S = mapC.width, sc = 1.5; // 每公尺幾像素
  mctx.clearRect(0, 0, S, S);
  mctx.save();
  mctx.beginPath(); mctx.arc(S / 2, S / 2, S / 2 - 3, 0, Math.PI * 2); mctx.clip();
  mctx.fillStyle = 'rgba(28,40,26,0.85)'; mctx.fillRect(0, 0, S, S);
  mctx.translate(S / 2, S / 2); mctx.rotate(yaw + Math.PI); mctx.translate(-pos.x * sc, -pos.z * sc);
  // 湖
  mctx.fillStyle = 'rgba(70,130,140,0.8)'; mctx.beginPath(); mctx.arc(LAKE.x * sc, LAKE.z * sc, 17 * sc, 0, Math.PI * 2); mctx.fill();
  // 路
  mctx.strokeStyle = 'rgba(214,190,140,0.95)'; mctx.lineWidth = 8; mctx.lineJoin = 'round';
  mctx.beginPath(); PATH_SAMPLES.forEach((p, i) => mctx[i ? 'lineTo' : 'moveTo'](p.x * sc, p.z * sc)); mctx.stroke();
  // 站點
  STATIONS.forEach((s, i) => {
    mctx.fillStyle = i <= stationIdx ? '#7ff0c8' : '#ffd27a';
    mctx.beginPath(); mctx.arc(s.p.x * sc, s.p.z * sc, 6, 0, Math.PI * 2); mctx.fill();
  });
  mctx.restore();
  // 自己（永遠朝上）
  mctx.fillStyle = '#fff'; mctx.beginPath(); mctx.moveTo(S / 2, S / 2 - 9); mctx.lineTo(S / 2 + 6, S / 2 + 6); mctx.lineTo(S / 2, S / 2 + 3); mctx.lineTo(S / 2 - 6, S / 2 + 6); mctx.closePath(); mctx.fill();
  mctx.strokeStyle = 'rgba(255,255,255,0.8)'; mctx.lineWidth = 3; mctx.beginPath(); mctx.arc(S / 2, S / 2, S / 2 - 3, 0, Math.PI * 2); mctx.stroke();
  mctx.fillStyle = '#fff'; mctx.font = 'bold 13px sans-serif'; mctx.textAlign = 'center';
  const na = yaw + Math.PI; // 北方（-z）在雷達上的方向
  mctx.fillText('N', S / 2 + Math.sin(-na + Math.PI) * (S / 2 - 14), S / 2 - Math.cos(-na + Math.PI) * (S / 2 - 14) + 4);
}

// ---------- 流程 ----------
let u = 0.0, stationIdx = -1, mode = 'walk', waitT = 0, auto = !Q.has('manual');
const SPEED = 2.0; // 公尺/秒
const pathLen = curve.getLength();
const ui = { goal: document.getElementById('goal'), title: document.getElementById('title'), sub: document.getElementById('sub'), rep: document.getElementById('rep'), cue: document.getElementById('cue'), mname: document.getElementById('mname'), muscle: document.getElementById('muscle'), bar: document.getElementById('repbar') };
function nextStation() { return STATIONS.findIndex((s, i) => i > stationIdx); }
function arrive(i) {
  stationIdx = i; mode = 'station'; waitT = 0;
  const s = STATIONS[i], m = MOVES[s.move];
  coach.setMove(m); coach.setActive(true);
  ui.title.textContent = s.name; ui.sub.textContent = `第 ${i + 1} 站`;
  document.body.classList.add('cine'); setTimeout(() => document.body.classList.remove('cine'), 3800);
  ui.goal.innerHTML = `<b>${s.goal}</b><br>跟著教練做 ${m.reps} 下「${m.name}」`;
  playAct('Idle');
}
function leave() {
  mode = 'walk'; coach.setActive(false);
  const n = nextStation();
  ui.goal.innerHTML = n >= 0 ? `前往 <b>${STATIONS[n].name}</b>` : '旅程完成';
  if (stationIdx === 1) GATE.target = 1;
  if (stationIdx === 4) PORTAL.target = 1;
}
addEventListener('keydown', e => {
  if (e.code === 'Space') { if (mode === 'station') leave(); }
  if (e.key >= '1' && e.key <= '5') jumpTo(+e.key - 1);
  if (e.key === 'f') fast = !fast;
  if (e.key === 'h') document.body.classList.toggle('nohud');
});
let fast = false;
function jumpTo(i) { u = STATIONS[i].u; arrive(i); snapCam = true; }

// ---------- 攝影機 ----------
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3();
let snapCam = true;
function updateCamera(dt, heroPos, fwd) {
  const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
  let wantPos, wantLook;
  if (mode === 'station') {
    // 站點：鏡頭繞到側前方，主角和地標都入鏡
    const s = STATIONS[stationIdx];
    const land = frameAt(s, 9, stationIdx === 2 ? 22 : stationIdx === 3 ? -10 : 0, 3);
    const k = Math.min(1, waitT / 3);
    const orbit = lerp(0, 0.5, k);
    const side = stationIdx === 3 ? 1 : stationIdx === 2 ? -1 : 0.6;
    wantPos = heroPos.clone().add(fwd.clone().multiplyScalar(-8.5 + orbit * 1.5)).add(right.clone().multiplyScalar(side * (2 + orbit * 2.5))).add(new THREE.Vector3(0, 3.4 + orbit, 0));
    wantLook = heroPos.clone().add(new THREE.Vector3(0, 1.4, 0)).lerp(land, 0.7);
  } else {
    // 走路：肩後跟拍
    wantPos = heroPos.clone().add(fwd.clone().multiplyScalar(-6.2)).add(right.clone().multiplyScalar(1.4)).add(new THREE.Vector3(0, 2.6, 0));
    wantLook = heroPos.clone().add(fwd.clone().multiplyScalar(7)).add(right.clone().multiplyScalar(1.2)).add(new THREE.Vector3(0, 1.2, 0));
  }
  const gy = groundY(wantPos.x, wantPos.z) + 0.8;
  if (wantPos.y < gy) wantPos.y = gy;
  if (snapCam) { camPos.copy(wantPos); camLook.copy(wantLook); snapCam = false; }
  const k = 1 - Math.exp(-dt * 2.5);
  camPos.lerp(wantPos, k); camLook.lerp(wantLook, k);
  camera.position.copy(camPos); camera.lookAt(camLook);
}

// ---------- 建置 ----------
buildTerrain();
scatterTrees();
buildGrass();
scatterRocks();
lanterns();
stationCamp(STATIONS[0]);
stationGate(STATIONS[1]);
stationLake(STATIONS[2]);
stationTemple(STATIONS[3]);
stationRing(STATIONS[4]);
godRays();
motes();
scene.traverse(o => { if (o.material && o.material.envMapIntensity === 1) o.material.envMapIntensity = 0.55; });
await loadHero();

if (Q.has('view')) jumpTo(Math.min(5, Math.max(1, +Q.get('view'))) - 1);
else { ui.goal.innerHTML = `前往 <b>${STATIONS[0].name}</b>`; }

function resize() {
  renderer.setSize(innerWidth, innerHeight); composer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
}
addEventListener('resize', resize);

// ---------- 主迴圈 ----------
const clock = new THREE.Clock();
let simT = 0;
function step(dt) {
  simT += dt; U.uTime.value = simT; grade.uniforms.uTime.value = simT;
  if (mode === 'walk') {
    u = Math.min(1, u + dt * SPEED * (fast ? 4 : 1) / pathLen);
    const n = nextStation();
    if (n >= 0 && u >= STATIONS[n].u) { u = STATIONS[n].u; arrive(n); }
    playAct(u >= 1 ? 'Idle' : 'Walking_A');
  } else {
    waitT += dt;
    if (auto && waitT > 14) leave();
  }
  const hp = curve.getPointAt(Math.min(u, 0.999)), fwd = curve.getTangentAt(Math.min(u, 0.999)).setY(0).normalize();
  hp.y = groundY(hp.x, hp.z);
  hero.position.copy(hp);
  const yaw = Math.atan2(fwd.x, fwd.z);
  hero.rotation.y = mode === 'station' ? lerp(hero.rotation.y, yaw, 0.1) : yaw;
  mixer?.update(dt);
  updateCamera(dt, hp, fwd);
  // 陰影跟著主角
  sun.position.copy(hp).add(SUN.clone().multiplyScalar(120)); sun.target.position.copy(hp);
  // 門、環
  if (GATE) GATE.open = lerp(GATE.open, GATE.target || 0, dt * 0.8);
  if (PORTAL) PORTAL.power = lerp(PORTAL.power, PORTAL.target ? 1 : 0.25, dt * 0.8);
  for (const g of GLOWS) g.m.emissiveIntensity = g.base * (0.75 + 0.25 * Math.sin(simT * g.sp));
  for (const f of ANIM) f(simT);
  if (WATER) WATER.material.uniforms.uTime.value = simT;
  grade.uniforms.uLetter.value = lerp(grade.uniforms.uLetter.value, document.body.classList.contains('cine') ? 0.085 : 0, dt * 3);
  coach.update(dt);
  drawRadar(hp, yaw);
  // 教練框文字
  const st = coach.state;
  ui.mname.textContent = st.move.name; ui.muscle.textContent = st.move.muscles;
  ui.rep.textContent = mode === 'station' ? `${st.rep} / ${st.reps}` : '— / —';
  ui.cue.textContent = mode === 'station' ? st.cue : '走到下一站就開始';
  ui.bar.style.width = (mode === 'station' ? st.p * 100 : 0) + '%';
}
const coachCanvas = document.getElementById('coachCanvas');
const coachRenderer = new THREE.WebGLRenderer({ canvas: coachCanvas, antialias: true, alpha: true });
coachRenderer.setPixelRatio(Math.min(devicePixelRatio, 2));
coachRenderer.toneMapping = THREE.ACESFilmicToneMapping;
function render() {
  composer.render();
  if (SHOW_COACH) {
    const w = coachCanvas.clientWidth, h = coachCanvas.clientHeight;
    if (coachCanvas.width !== Math.floor(w * coachRenderer.getPixelRatio())) coachRenderer.setSize(w, h, false);
    coach.camera.aspect = w / h; coach.camera.updateProjectionMatrix();
    coachRenderer.render(coach.scene, coach.camera);
  }
}

// 截圖用：?t=秒 先快轉
const pre = +(Q.get('t') || 0);
for (let k = 0; k < pre * 30; k++) step(1 / 30);
document.body.classList.add('ready');
window.__ready = true;
renderer.setAnimationLoop(() => { step(Math.min(0.05, clock.getDelta())); render(); });
