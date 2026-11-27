# -*- coding: utf-8 -*-
"""Ring-Con flex 值即時顯示 + 體重機對照記錄工具 (Windows / Bluetooth)

用法:
  1. Joy-Con (R) 先與電腦藍牙配對, 然後插回健身環
  2. python ringcon_log.py
  3. 看到即時 flex 值後, 按 Enter 取樣 -> 輸入體重機讀數 kg -> 自動寫入 CSV
  4. 按 q 結束

協定來源: Ringcon-Driver (rragain/Ringcon-Driver) + dekuNukem 逆向文件
flex 值: input report byte 40, 靜止約 10, 全拉 0, 全壓 20 (>=100 視為負值)
"""

import hid
import time
import sys
import threading
import csv
import os
import msvcrt
from collections import deque
from datetime import datetime

VID, PID = 0x057E, 0x2007  # Joy-Con (R)

# MCU CRC-8 (poly 0x07, init 0x00)
_CRC_TABLE = []
for _i in range(256):
    _c = _i
    for _ in range(8):
        _c = ((_c << 1) ^ 0x07) & 0xFF if _c & 0x80 else (_c << 1) & 0xFF
    _CRC_TABLE.append(_c)


def crc8(data):
    c = 0
    for b in data:
        c = _CRC_TABLE[c ^ b]
    return c


class RingCon:
    def __init__(self):
        self.dev = hid.device()
        self.dev.open(VID, PID)
        self.dev.set_nonblocking(0)
        self.pkt = 0

    def _send(self, subcmd, args=b"", mcu_crc=False):
        buf = bytearray(49)
        buf[0] = 0x01
        buf[1] = self.pkt & 0x0F
        self.pkt += 1
        buf[2:10] = bytes([0x00, 0x01, 0x40, 0x40, 0x00, 0x01, 0x40, 0x40])
        buf[10] = subcmd
        buf[11:11 + len(args)] = args
        if mcu_crc:
            buf[48] = crc8(buf[12:48])
        self.dev.write(bytes(buf))

    def _read(self, timeout_ms=200):
        d = self.dev.read(49, timeout_ms)
        return bytes(d) if d else None

    def _step(self, name, subcmd, args=b"", mcu_crc=False, check=None,
              tries=30):
        """送 subcommand, 重試直到回應滿足 check(buf)"""
        for _ in range(tries):
            self._send(subcmd, args, mcu_crc)
            t_end = time.time() + 0.3
            while time.time() < t_end:
                r = self._read(100)
                if not r:
                    continue
                if check is None:
                    if r[0] == 0x21 and len(r) > 14 and r[14] == subcmd:
                        return r
                elif check(r):
                    return r
        raise RuntimeError(f"init 失敗於步驟 {name} (subcmd 0x{subcmd:02X})")

    def init_ringcon(self, _second_pass=False):
        st = self._step
        st("vibration", 0x48, b"\x01")
        st("imu", 0x40, b"\x01")
        st("report-mode", 0x03, b"\x30")
        # MCU resume
        st("mcu-resume", 0x22, b"\x01",
           check=lambda r: r[0] == 0x21 and len(r) > 14
           and r[13] == 0x80 and r[14] == 0x22)
        # Set MCU mode standby
        st("mcu-mode", 0x21, b"\x21\x00\x03", mcu_crc=True,
           check=lambda r: r[0] == 0x21 and len(r) > 22
           and r[15] == 0x01 and r[22] == 0x03)
        # MCU ext mode
        st("mcu-ext", 0x21, b"\x21\x01\x01", mcu_crc=True,
           check=lambda r: r[0] == 0x21 and len(r) > 17
           and r[15] == 0x09 and r[17] == 0x01)
        # 偵測 Ring-Con (ext device id 0x20)
        st("ring-detect", 0x59,
           check=lambda r: r[0] == 0x21 and len(r) > 16
           and r[14] == 0x59 and r[16] == 0x20)
        # Ringcon IMU mode
        st("ring-imu", 0x40, b"\x03",
           check=lambda r: r[0] == 0x21 and len(r) > 14 and r[14] == 0x40)
        if not _second_pass:
            # 驅動作者作法: 第一輪後重跑整個序列一次, 否則數據會異常
            self._send(0x40, b"\x02")
            time.sleep(0.05)
            self._send(0x40, b"\x01")
            time.sleep(0.05)
            return self.init_ringcon(_second_pass=True)
        # ext dev format config
        cfg = bytearray(38)
        cfg[0:4] = bytes([0x06, 0x03, 0x25, 0x06])
        cfg[8:13] = bytes([0x1C, 0x16, 0xED, 0x34, 0x36])
        cfg[16:24] = bytes([0x0A, 0x64, 0x0B, 0xE6, 0xA9, 0x22, 0x00, 0x00])
        cfg[24] = 0x04
        cfg[32:37] = bytes([0x90, 0xA8, 0xE1, 0x34, 0x36])
        st("ext-config", 0x5C, bytes(cfg),
           check=lambda r: r[0] == 0x21 and len(r) > 14 and r[14] == 0x5C)
        # start external polling
        st("ext-poll", 0x5A, b"\x04\x01\x01\x02",
           check=lambda r: r[0] == 0x21 and len(r) > 14 and r[14] == 0x5A)
        # set ext config
        st("ext-set", 0x58, b"\x04\x04\x12\x02",
           check=lambda r: r[0] == 0x21 and len(r) > 14 and r[14] == 0x58)

    def poke(self):
        """驅動的 poll 催資料 (output report 0x1E)"""
        buf = bytearray(49)
        buf[0] = 0x1E
        try:
            self.dev.write(bytes(buf))
        except OSError:
            pass


def flex_decode(raw):
    v = raw
    if v >= 100:
        v -= 255
    return v


def main():
    print("連接 Joy-Con (R)...")
    try:
        rc = RingCon()
    except (OSError, IOError):
        print("找不到 Joy-Con (R)。確認已藍牙配對且按任意鍵喚醒。")
        sys.exit(1)
    print("初始化 Ring-Con (約需幾秒)...")
    rc.init_ringcon()
    print("Ring-Con 啟用成功。靜止值應約 10。")

    latest = {"flex": None, "t": 0.0}
    window = deque()  # (time, flex) 最近樣本
    stop = threading.Event()

    def reader():
        last_poke = 0.0
        last_good = 10
        while not stop.is_set():
            now = time.time()
            if now - last_poke > 1.0:
                rc.poke()
                last_poke = now
            try:
                r = rc._read(100)
            except OSError:
                break
            if not r or r[0] not in (0x30, 0x31, 0x32) or len(r) < 41:
                continue
            raw = r[40]
            if raw == 0:
                raw_v = last_good  # 驅動同款 glitch 處理
            else:
                raw_v = flex_decode(raw)
                last_good = raw_v
            latest["flex"] = raw_v
            latest["t"] = time.time()
            window.append((latest["t"], raw_v))
            while window and window[0][0] < latest["t"] - 1.0:
                window.popleft()

    th = threading.Thread(target=reader, daemon=True)
    th.start()

    csv_path = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                            "ringcon_scale_log.csv")
    new_file = not os.path.exists(csv_path)
    f = open(csv_path, "a", newline="", encoding="utf-8-sig")
    w = csv.writer(f)
    if new_file:
        w.writerow(["時間", "flex即時", "flex_0.5秒平均", "體重機讀數kg", "備註"])
        f.flush()

    print()
    print("操作: [Enter]=取樣並輸入體重機讀數  [q]=結束")
    print(f"記錄檔: {csv_path}")
    print()

    try:
        while True:
            fx = latest["flex"]
            disp = f"{fx:>4}" if fx is not None else " --"
            print(f"\r當前 flex: {disp}   ", end="", flush=True)
            if msvcrt.kbhit():
                ch = msvcrt.getwch()
                if ch in ("q", "Q"):
                    break
                if ch in ("\r", "\n"):
                    now = time.time()
                    recent = [v for (t, v) in list(window) if t > now - 0.5]
                    avg = round(sum(recent) / len(recent), 2) if recent else ""
                    fx_now = latest["flex"]
                    print(f"\n取樣: flex={fx_now}  0.5s平均={avg}")
                    kg = input("體重機讀數 kg (空白=跳過): ").strip()
                    note = input("備註 (可空白): ").strip()
                    if kg:
                        w.writerow([datetime.now().strftime("%H:%M:%S"),
                                    fx_now, avg, kg, note])
                        f.flush()
                        print("已記錄。\n")
                    else:
                        print("已跳過。\n")
            time.sleep(0.1)
    except KeyboardInterrupt:
        pass
    finally:
        stop.set()
        f.close()
        print(f"\n結束。資料在 {csv_path}")


if __name__ == "__main__":
    main()
