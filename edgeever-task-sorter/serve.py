#!/usr/bin/env python3
"""本地插件安装服务器：为 EdgeEver「从 URL 安装」提供带 CORS 的 manifest.json / main.js。

用法：
    python3 serve.py          # 默认端口 8765
    python3 serve.py 9000     # 自定义端口

然后在 EdgeEver 插件管理 → 从 URL 安装，填入：
    http://127.0.0.1:8765/manifest.json
"""
import http.server
import os
import socketserver
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765


class CorsHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def log_message(self, fmt, *args):
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))


class ReusableTCPServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True


if __name__ == "__main__":
    with ReusableTCPServer(("127.0.0.1", PORT), CorsHandler) as httpd:
        print(f"Serving {ROOT}/plugin files on http://127.0.0.1:{PORT}")
        print(f"在 EdgeEver「从 URL 安装」填入: http://127.0.0.1:{PORT}/manifest.json")
        print("按 Ctrl+C 停止")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass
