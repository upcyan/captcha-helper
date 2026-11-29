#!/usr/bin/env python3
"""生成已知答案的验证码图片，批量送本地服务识别，统计准确率。"""
import base64
import io
import json
import random
import sys
import urllib.request

from PIL import Image, ImageDraw, ImageFont

CHARS = "ABCDEFGHJKLMNPQRSTUVWXY3456789"
ENDPOINT = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8848/ocr"
COUNT = int(sys.argv[2]) if len(sys.argv) > 2 else 20


def load_font(size):
    for path in (
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ):
        try:
            return ImageFont.truetype(path, size)
        except OSError:
            continue
    return ImageFont.load_default()


def make_captcha(text, width=120, height=40):
    img = Image.new("RGB", (width, height), (250, 250, 250))
    draw = ImageDraw.Draw(img)
    font = load_font(26)
    for i, ch in enumerate(text):
        layer = Image.new("RGBA", (30, 40), (0, 0, 0, 0))
        d = ImageDraw.Draw(layer)
        color = (random.randint(20, 110), random.randint(20, 110), random.randint(20, 110))
        d.text((4, 4), ch, font=font, fill=color)
        layer = layer.rotate(random.uniform(-18, 18), resample=Image.BICUBIC)
        img.paste(layer, (14 + i * 25, 2), layer)
    for _ in range(3):
        draw.line(
            [(random.randint(0, width), random.randint(0, height)),
             (random.randint(0, width), random.randint(0, height))],
            fill=(150, 150, 170), width=1,
        )
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def ocr(png):
    payload = json.dumps({"image": "data:image/png;base64," + base64.b64encode(png).decode()}).encode()
    req = urllib.request.Request(ENDPOINT, data=payload, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode())


def main():
    ok = 0
    rows = []
    for _ in range(COUNT):
        truth = "".join(random.choice(CHARS) for _ in range(4))
        png = make_captcha(truth)
        try:
            got = (ocr(png).get("text") or "").upper()
        except Exception as exc:  # noqa: BLE001
            rows.append((truth, f"<error {exc}>"))
            continue
        hit = got == truth
        ok += hit
        rows.append((truth, got + ("  ✓" if hit else "")))

    for truth, got in rows:
        print(f"  truth={truth}  got={got}")
    print(f"\n整图命中 {ok}/{COUNT} = {ok / COUNT:.0%}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
