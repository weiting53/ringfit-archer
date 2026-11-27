"""健身環測量的本機伺服器：提供網頁，並把網頁傳來的數值存成 CSV。

用法：python -X utf8 server.py   然後開 http://localhost:8765/
只綁 127.0.0.1，外部連不到。
"""
import json
import os
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
LOG_DIR = os.path.join(HERE, "紀錄")
os.makedirs(LOG_DIR, exist_ok=True)
SESSION = time.strftime("%Y%m%d_%H%M%S")
LIVE = os.path.join(LOG_DIR, f"連續_{SESSION}.csv")
TRIALS = os.path.join(LOG_DIR, f"每次結果_{SESSION}.csv")
LEG = os.path.join(LOG_DIR, f"腿部_{SESSION}.csv")


def append(path, header, rows):
    new = not os.path.exists(path)
    with open(path, "a", encoding="utf-8-sig" if new else "utf-8", newline="") as f:
        if new:
            f.write(",".join(header) + "\n")
        for r in rows:
            f.write(",".join(str(x) for x in r) + "\n")


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=HERE, **kw)

    def do_GET(self):
        route, _, query = self.path.partition("?")
        if route == "/":
            self.path = "/健身環測量.html"
        elif route == "/game":
            self.path = "/末日弓箭手.html" + ("?" + query if query else "")
        elif route == "/sea":
            self.path = "/海底亞特蘭提斯.html" + ("?" + query if query else "")
        elif route == "/forest":
            self.path = "/森林遺跡.html" + ("?" + query if query else "")
        return super().do_GET()

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        try:
            data = json.loads(body)
        except ValueError:
            self.send_error(400)
            return
        if self.path == "/log":
            append(LIVE, ["wall_ms", "raw"], data)
        elif self.path == "/imu":
            append(LEG, ["wall_ms", "acc_g", "gyro_dps"], data)
        elif self.path == "/diag":
            with open(os.path.join(LOG_DIR, "診斷.log"), "a", encoding="utf-8") as f:
                f.write(str(data) + "\n")
        elif self.path == "/trial":
            keys = ["id", "time", "who", "type", "base", "peak", "delta", "kg", "n"]
            append(TRIALS, keys, [[data.get(k, "") for k in keys]])
        else:
            self.send_error(404)
            return
        self.send_response(204)
        self.end_headers()

    def end_headers(self):
        # 開發中常改程式，叫瀏覽器每次都重新抓，避免用到舊的 js
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    print("連續資料:", LIVE, flush=True)
    print("開啟 http://localhost:8765/", flush=True)
    ThreadingHTTPServer(("127.0.0.1", 8765), Handler).serve_forever()
