"""验证：自实现的预处理 + CTC 解码与 ddddocr 官方结果一致。"""
import base64, json, os, sys
import numpy as np
import onnxruntime as ort
from PIL import Image
import io

P = os.path.join(os.path.dirname(__file__), "..", ".venv/lib/python3.11/site-packages/ddddocr")
sys.path.insert(0, P)
from charsets import CHARSET_OLD  # noqa: E402

MODEL = os.path.join(P, "common_old.onnx")
sess = ort.InferenceSession(MODEL, providers=["CPUExecutionProvider"])
inp = sess.get_inputs()[0]
out = sess.get_outputs()[0]
print("input:", inp.name, inp.shape, " output:", out.name, out.shape)

charset = CHARSET_OLD
print("charset len:", len(charset))


def preprocess(png_bytes):
    img = Image.open(io.BytesIO(png_bytes)).convert("RGB")
    w, h = img.size
    th = 64
    tw = int(w * (th / h))
    img = img.resize((tw, th), Image.LANCZOS)
    img = img.convert("L")
    arr = np.array(img).astype(np.float32) / 255.0
    arr = np.expand_dims(arr, 0)   # channel
    arr = np.expand_dims(arr, 0)   # batch
    return arr, tw


def ctc_decode(logits):
    # 实测输出是 [T, 1, C]，时间维在前
    lg = logits
    while lg.ndim > 2:
        lg = lg[:, 0] if lg.shape[1] == 1 else np.squeeze(lg, 1)
    idx = lg.argmax(axis=1)
    out_s, prev = [], -1
    for i in idx:
        if i != prev and i != 0:
            out_s.append(int(i))
        prev = i
    return "".join(charset[i] if i < len(charset) else "?" for i in out_s)


fx = json.load(open(os.path.join(os.path.dirname(__file__), "fixtures/fixtures.json")))
import ddddocr
engine = ddddocr.DdddOcr(show_ad=False)

for item in fx:
    raw = base64.b64decode(item["dataUrl"].split(",")[1])
    arr, tw = preprocess(raw)
    res = sess.run(None, {inp.name: arr})[0]
    mine = ctc_decode(res)
    official = engine.classification(raw)
    mark = "OK " if mine.upper() == official.upper() == item["truth"] else "DIFF"
    print(f"  {mark} truth={item['truth']} 自实现={mine!r} ddddocr={official!r}  out_shape={res.shape} W={tw}")
