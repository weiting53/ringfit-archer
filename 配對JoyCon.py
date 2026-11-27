# -*- coding: utf-8 -*-
"""Scan and pair Joy-Con (R) via WinRT custom pairing (ConfirmOnly)."""
import asyncio
import sys

from winsdk.windows.devices.enumeration import (
    DeviceInformation, DevicePairingKinds, DevicePairingResultStatus)
from winsdk.windows.devices.bluetooth import BluetoothDevice

# 用法: python -X utf8 配對JoyCon.py [L|R]   預設 R
TARGET = "Joy-Con (L)" if (len(sys.argv) > 1 and sys.argv[1].upper() == "L") else "Joy-Con (R)"


async def main():
    aqs = BluetoothDevice.get_device_selector_from_pairing_state(False)
    for rnd in range(1, 5):
        print(f"scan round {rnd}...", flush=True)
        devs = await DeviceInformation.find_all_async(aqs, [])
        names = [d.name for d in devs if d.name]
        print("  seen:", ", ".join(names) if names else "(none)", flush=True)
        jc = next((d for d in devs if d.name == TARGET), None)
        if not jc:
            continue
        print("found, pairing...", flush=True)
        custom = jc.pairing.custom

        def on_requested(sender, args):
            print("  pairing requested ->", args.pairing_kind, flush=True)
            args.accept()

        token = custom.add_pairing_requested(on_requested)
        try:
            res = await custom.pair_async(DevicePairingKinds.CONFIRM_ONLY)
        finally:
            custom.remove_pairing_requested(token)
        print("status:", res.status, flush=True)
        if res.status in (DevicePairingResultStatus.PAIRED,
                          DevicePairingResultStatus.ALREADY_PAIRED):
            return 0
        return 2
    print("no Joy-Con (R) found")
    return 1


sys.exit(asyncio.run(main()))
