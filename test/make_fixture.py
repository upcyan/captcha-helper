#!/usr/bin/env python3
"""生成 e2e 用的固定验证码素材（PNG + 答案），供 jsdom 测试嵌入。"""
import base64
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from accuracy import make_captcha  # noqa: E402

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures")
os.makedirs(OUT, exist_ok=True)

items = []
for i, truth in enumerate(["A7K2", "M4XQ"]):
    png = make_captcha(truth)
    path = os.path.join(OUT, f"captcha{i}.png")
    with open(path, "wb") as fh:
        fh.write(png)
    items.append({"truth": truth, "file": f"captcha{i}.png",
                  "dataUrl": "data:image/png;base64," + base64.b64encode(png).decode()})

with open(os.path.join(OUT, "fixtures.json"), "w") as fh:
    json.dump(items, fh, ensure_ascii=False)
print("fixtures written:", [i["file"] for i in items])
