// Joy-Con／健身環 WebHID 連線
// 健身環初始化指令參考 mascii/demo-of-ring-con-with-web-hid；IMU 格式參考 dekuNukem/Nintendo_Switch_Reverse_Engineering
export const VID = 0x057e, PID_L = 0x2006, PID_R = 0x2007;
const BTN_R = [[0x01, 'Y'], [0x02, 'X'], [0x04, 'B'], [0x08, 'A'], [0x10, 'SR'], [0x20, 'SL'], [0x40, 'R'], [0x80, 'ZR'], [0x200, '+'], [0x1000, 'Home']];

function sendSub(dev, sub, expected, timeoutMsg = '手把沒有回應（timeout）') {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { dev.removeEventListener('inputreport', check); reject(new Error(timeoutMsg)); }, 5000);
    function check(e) {
      if (e.reportId !== 0x21) return;
      const d = new Uint8Array(e.data.buffer);
      for (const [k, v] of Object.entries(expected)) if (d[k - 1] !== v) return;
      dev.removeEventListener('inputreport', check);
      clearTimeout(timer);
      setTimeout(() => resolve(d), 50);
    }
    dev.addEventListener('inputreport', check);
    dev.sendReport(0x01, new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 0, ...sub]));
  });
}

// 授權過的手把直接用，不再跳選單；forcePick 時一定跳選單（例如有兩支右手把、上次抓錯）
async function pickAll(pid, forcePick) {
  if (!('hid' in navigator)) throw new Error('這個瀏覽器不支援 WebHID，請用 Chrome 或 Edge');
  const filt = d => d.vendorId === VID && d.productId === pid;
  let devs = forcePick ? [] : (await navigator.hid.getDevices()).filter(filt);
  if (!devs.length) devs = (await navigator.hid.requestDevice({ filters: [{ vendorId: VID, productId: pid }] })).filter(filt);
  if (!devs.length) throw new Error('沒有選到手把');
  return devs;
}
async function pick(pid) {
  const dev = (await pickAll(pid, false))[0];
  if (!dev.opened) await dev.open();
  return dev;
}
let ringForcePick = false;

// 右手把＋健身環：onStrain(原始值)，約 66 次/秒；onImu 同左手把格式（每包只取前 2 筆，第 3 筆的位置被健身環資料佔用）
// onButton(名稱)：右手把按鍵剛按下時呼叫一次（A/B/X/Y/R/ZR/SL/SR/+/Home）
export async function connectRing(onStrain, onImu, onButton) {
  const devs = await pickAll(PID_R, ringForcePick);
  let err;
  for (const dev of devs) {
    try {
      if (!dev.opened) await dev.open();
      const r = await initRing(dev, onStrain, onImu, onButton);
      ringForcePick = false;
      return r;
    } catch (e) { err = e; console.warn('這支右手把沒接健身環', dev.productName, e.message); }
  }
  ringForcePick = true;
  throw new Error(err.message + (devs.length > 1 ? `（試過 ${devs.length} 支右手把）` : '') + '。再按一次「連線」可以自己選手把');
}

async function initRing(dev, onStrain, onImu, onButton) {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const hx = (d, a, b) => Array.from(d.slice(a, b), x => x.toString(16).padStart(2, '0')).join(' ');
  const MCU_CFG = [0x21, 0x21, 0x01, 0x01, ...new Array(34).fill(0), 0xF3];
  await sendSub(dev, [0x03, 0x30], { 14: 0x03 });
  // 先開 IMU：較新韌體的手把，沒開 IMU 時外接裝置偵測可能一直回 0
  await sendSub(dev, [0x40, 0x01], { 14: 0x40 }).catch(e => console.warn('右手把動作感測器沒開成功', e));
  const mcu = await sendSub(dev, [0x22, 0x01], { 14: 0x22 });
  console.log('MCU 開電回覆：', hx(mcu, 12, 40));
  await wait(500);
  let cfg = '無', found = false, last = [];
  // MCU 剛開電時常常還沒準備好，偵測健身環會回 0，所以多問幾次；每 3 次重送一次 MCU 設定
  for (let i = 0; i < 12 && !found; i++) {
    if (i) await wait(400);
    if (i % 3 === 0) {
      const c = await sendSub(dev, MCU_CFG, { 14: 0x21 }).catch(() => null);
      if (c) { cfg = hx(c, 12, 20); console.log(`MCU 設定回覆（第 ${i / 3 + 1} 次）：`, hx(c, 12, 48)); }
      await wait(200);
    }
    const d = await sendSub(dev, [0x59], { 14: 0x59 }).catch(() => null);
    if (!d) { console.log(`健身環偵測第 ${i + 1} 次：沒回應`); continue; }
    last = Array.from(d.slice(13, 20), b => b.toString(16).padStart(2, '0'));
    console.log(`健身環偵測第 ${i + 1} 次：`, hx(d, 12, 40));
    found = d[15] === 0x20;
  }
  if (!found) throw new Error(`找不到健身環（MCU ${hx(mcu, 12, 14)}／設定 ${cfg}／偵測 ${last.join(' ') || '無'}）：把手把拔出再插緊，重新整理後再連`);
  await sendSub(dev, [0x5C, 0x06, 0x03, 0x25, 0x06, 0x00, 0x00, 0x00, 0x00, 0x1C, 0x16, 0xED, 0x34, 0x36,
    0x00, 0x00, 0x00, 0x0A, 0x64, 0x0B, 0xE6, 0xA9, 0x22, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x90, 0xA8, 0xE1, 0x34, 0x36], { 14: 0x5C });
  await sendSub(dev, [0x5A, 0x04, 0x01, 0x01, 0x02], { 14: 0x5A });
  // IMU 設成模式 03：較新韌體的手把要這樣，第 38 位元組才是健身環數值（模式 01 時那裡是加速度計）
  await sendSub(dev, [0x40, 0x03], { 14: 0x40 }).catch(e => console.warn('右手把動作感測器沒開成功', e));
  let btnPrev = 0;
  dev.addEventListener('inputreport', e => {
    if (e.reportId !== 0x30) return;
    const dv = new DataView(e.data.buffer);
    const v = dv.getInt16(38, true);
    if (v !== 0) onStrain(v);
    // 按鍵（WebHID 的資料不含 report id：第 2 位元組是右手把按鍵、第 3 位元組是共用按鍵），只在剛按下時通知
    if (onButton) {
      const bits = dv.getUint8(2) | dv.getUint8(3) << 8, down = bits & ~btnPrev; btnPrev = bits;
      if (down) for (const [m, name] of BTN_R) if (down & m) onButton(name);
    }
    if (onImu) for (let i = 0; i < 2; i++) {
      const b = 12 + i * 12;
      onImu(dv.getInt16(b, true) / 4096, dv.getInt16(b + 2, true) / 4096, dv.getInt16(b + 4, true) / 4096,
        dv.getInt16(b + 6, true) * 0.06103, dv.getInt16(b + 8, true) * 0.06103, dv.getInt16(b + 10, true) * 0.06103);
    }
  });
  return dev;
}

// 左手把（綁大腿）：onImu(ax, ay, az [G], gx, gy, gz [度/秒])，每包 3 筆，約 200 次/秒
export async function connectLeg(onImu) {
  const dev = await pick(PID_L);
  await sendSub(dev, [0x03, 0x30], { 14: 0x03 });
  await sendSub(dev, [0x40, 0x01], { 14: 0x40 });
  dev.addEventListener('inputreport', e => {
    if (e.reportId !== 0x30) return;
    const dv = new DataView(e.data.buffer);
    for (let i = 0; i < 3; i++) {
      const b = 12 + i * 12;
      if (b + 12 > dv.byteLength) break;
      onImu(
        dv.getInt16(b, true) / 4096, dv.getInt16(b + 2, true) / 4096, dv.getInt16(b + 4, true) / 4096,
        dv.getInt16(b + 6, true) * 0.06103, dv.getInt16(b + 8, true) * 0.06103, dv.getInt16(b + 10, true) * 0.06103,
      );
    }
  });
  return dev;
}
