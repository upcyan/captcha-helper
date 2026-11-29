import base64, io, json, sys
import numpy as np
from PIL import Image

sys.path.insert(0, '.venv/lib/python3.11/site-packages/ddddocr')
from charsets import CHARSET_OLD

fx = json.load(open('test/fixtures/fixtures.json'))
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

json.dump({'charset': CHARSET_OLD, 'cases': cases}, open('test/ortweb_input.json', 'w'))
print('dumped', len(cases), 'cases, charset', len(CHARSET_OLD))
