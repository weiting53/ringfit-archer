// Joy-Con／健身環 WebHID 連線
// 健身環初始化指令參考 mascii/demo-of-ring-con-with-web-hid；IMU 格式參考 dekuNukem/Nintendo_Switch_Reverse_Engineering
export const VID = 0x057e, PID_L = 0x2006, PID_R = 0x2007;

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

async function pick(pid) {
  if (!('hid' in navigator)) throw new Error('這個瀏覽器不支援 WebHID，請用 Chrome 或 Edge');
  // 授權過的手把直接用，不再跳選單
  const known = (await navigator.hid.getDevices()).find(d => d.vendorId === VID && d.productId === pid);
  const dev = known || (await navigator.hid.requestDevice({ filters: [{ vendorId: VID, productId: pid }] }))[0];
  if (!dev) throw new Error('沒有選到手把');
  if (!dev.opened) await dev.open();
  return dev;
}

// 右手把＋健身環：onStrain(原始值)，約 66 次/秒；onImu 同左手把格式（每包只取前 2 筆，第 3 筆的位置被健身環資料佔用）
export async function connectRing(onStrain, onImu) {
  const dev = await pick(PID_R);
  await sendSub(dev, [0x03, 0x30], { 14: 0x03 });
  const mcu = await sendSub(dev, [0x22, 0x01], { 14: 0x22 });
  const hx = (d, a, b) => Array.from(d.slice(a, b), x => x.toString(16).padStart(2, '0')).join(' ');
  let cfg = '無';
  // MCU 剛開電時常常還沒準備好，第一次問「有沒有外接裝置」會回別的值，所以重試幾次
  let found = false, last = [];
  for (let i = 0; i < 8 && !found; i++) {
    if (i) await new Promise(r => setTimeout(r, 250 + i * 100));
    const c = await sendSub(dev, [0x21, 0x21, 0x01, 0x01, ...new Array(34).fill(0), 0xF3], { 14: 0x21 }).catch(() => null);
    if (c) cfg = hx(c, 12, 20);
    const d = await sendSub(dev, [0x59], { 14: 0x59 }).catch(() => null);
    if (!d) continue;
    last = Array.from(d.slice(13, 20), b => b.toString(16).padStart(2, '0'));
    console.log(`健身環偵測第 ${i + 1} 次：`, last.join(' '));
    found = d[15] === 0x20;
  }
  if (!found) throw new Error(`找不到健身環（MCU ${hx(mcu, 12, 14)}／設定 ${cfg}／偵測 ${last.join(' ') || '無'}）：把手把拔出再插緊，重新整理後再連`);
  await sendSub(dev, [0x5C, 0x06, 0x03, 0x25, 0x06, 0x00, 0x00, 0x00, 0x00, 0x1C, 0x16, 0xED, 0x34, 0x36,
    0x00, 0x00, 0x00, 0x0A, 0x64, 0x0B, 0xE6, 0xA9, 0x22, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x90, 0xA8, 0xE1, 0x34, 0x36], { 14: 0x5C });
  await sendSub(dev, [0x5A, 0x04, 0x01, 0x01, 0x02], { 14: 0x5A });
  if (onImu) await sendSub(dev, [0x40, 0x01], { 14: 0x40 }).catch(e => console.warn('右手把動作感測器沒開成功', e));
  dev.addEventListener('inputreport', e => {
    if (e.reportId !== 0x30) return;
    const dv = new DataView(e.data.buffer);
    const v = dv.getInt16(38, true);
    if (v !== 0) onStrain(v);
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
