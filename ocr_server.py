#!/usr/bin/env python3
"""本地验证码识别服务：接收 dataURL / base64，返回 OCR 文本。"""
from __future__ import annotations

import argparse
import base64
import io
import json
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MAX_BODY = 6 * 1024 * 1024

_engine = None
_engine_lock = threading.Lock()


def get_engine(kind: str):
    global _engine
    with _engine_lock:
        if _engine is None:
            import ddddocr
            if kind == "det":
                _engine = ddddocr.DdddOcr(det=True, show_ad=False)
            else:
                _engine = ddddocr.DdddOcr(show_ad=False)
        return _engine


def decode_image(payload: str) -> bytes:
    payload = payload.strip()
    if payload.startswith("data:"):
        _, _, payload = payload.partition(",")
    return base64.b64decode(payload, validate=False)


def preprocess(raw: bytes, scale: int) -> bytes:
    if not scale or scale == 1:
        return raw
    try:
        from PIL import Image
    except ImportError:
        return raw
    img = Image.open(io.BytesIO(raw)).convert("RGB")
    img = img.resize((img.width * scale, img.height * scale), Image.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def recognize(raw: bytes, kind: str, scale: int) -> dict:
    import ddddocr
    data = preprocess(raw, scale)
    engine = get_engine(kind)
    if kind == "det":
        boxes = engine.detection(data)
        crops = []
        if boxes:
            image = ddddocr.utils.open_image(data)
            for box in boxes:
                crops.append(engine.classification(ddddocr.utils.cut_image(image, box)))
        text = "".join(crops)
        return {"text": text, "boxes": len(boxes or [])}
    text = engine.classification(data)
    return {"text": text}


class Handler(BaseHTTPRequestHandler):
    server_version = "CaptchaOCR/1.0"

    def _send(self, code: int, obj: dict) -> None:
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self) -> None:
        self._send(204, {})

    def do_GET(self) -> None:
        if self.path.startswith("/health"):
            self._send(200, {"ok": True, "engine": self.server.engine_kind})
        else:
            self._send(200, {"ok": True, "usage": "POST /ocr {image: dataURL|base64}"})

    def do_POST(self) -> None:
        if not self.path.startswith("/ocr"):
            self._send(404, {"error": "not found"})
            return
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BODY:
            self._send(400, {"error": "body size invalid"})
            return
        raw_body = self.rfile.read(length)
        try:
            body = json.loads(raw_body.decode("utf-8") or "{}")
        except json.JSONDecodeError as exc:
            self._send(400, {"error": f"bad json: {exc}"})
            return
        image = body.get("image") or body.get("img") or ""
        if not image:
            self._send(400, {"error": "missing image"})
            return
        scale = int(body.get("scale") or self.server.scale)
        kind = body.get("mode") or self.server.engine_kind
        try:
            img = decode_image(image)
        except Exception as exc:  # noqa: BLE001
            self._send(400, {"error": f"bad base64: {exc}"})
            return
        try:
            result = recognize(img, kind, scale)
        except Exception as exc:  # noqa: BLE001
            self._send(500, {"error": f"{type(exc).__name__}: {exc}"})
            return
        result["engine"] = kind
        self._send(200, result)

    def log_message(self, fmt: str, *args) -> None:
        if os.environ.get("CAPTCHA_OCR_VERBOSE"):
            super().log_message(fmt, *args)


def main() -> None:
    parser = argparse.ArgumentParser(description="本地验证码识别服务")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8848)
    parser.add_argument("--mode", default="default", choices=["default", "det"])
    parser.add_argument("--scale", type=int, default=2, help="识别前放大倍数，<=1 表示不放大")
    args = parser.parse_args()

    server = ThreadingHTTPServer((args.host, args.port), Handler)
    server.engine_kind = args.mode
    server.scale = args.scale
    print(f"captcha-ocr listening on http://{args.host}:{args.port}  mode={args.mode} scale={args.scale}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
