import base64, io, json
import numpy as np
from PIL import Image

# 字符集取仓库内的 assets/charset.json，不依赖作者本机的 ddddocr 安装路径——
# 否则换台机器就 `No module named charsets`，基准数据永远生成不出来。
charset = json.load(open('assets/charset.json', encoding='utf-8'))

fx = json.load(open('test/fixtures/fixtures.json', encoding='utf-8'))
cases = []
for item in fx:
    raw = base64.b64decode(item['dataUrl'].split(',')[1])
    img = Image.open(io.BytesIO(raw)).convert('RGB')
    w, h = img.size
    th = 64
    tw = int(w * (th / h))
    img = img.resize((tw, th), Image.LANCZOS).convert('L')
    arr = (np.array(img).astype(np.float32) / 255.0)[None, None, :, :]
    cases.append({'truth': item['truth'], 'shape': list(arr.shape), 'data': arr.flatten().tolist()})

json.dump({'charset': charset, 'cases': cases}, open('test/ortweb_input.json', 'w'))
print('dumped', len(cases), 'cases, charset', len(charset))
