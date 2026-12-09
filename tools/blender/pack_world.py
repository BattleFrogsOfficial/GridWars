# Packs the panoramas rendered by build_world.py for the TV: WebP at full size, plus a half-size
# "-low" set for ?q=low. Run with the system Python (needs Pillow):
#
#   python3 tools/blender/pack_world.py
import os
import sys
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
SRC = os.path.join(ROOT, 'build', 'world')
DST = os.path.join(ROOT, 'public', 'tv', 'world')

os.makedirs(DST, exist_ok=True)
names = sys.argv[1:] or sorted(f[:-4] for f in os.listdir(SRC) if f.endswith('.png'))
for name in names:
    im = Image.open(os.path.join(SRC, f'{name}.png')).convert('RGBA')
    im.save(os.path.join(DST, f'{name}.webp'), 'WEBP', quality=86, method=6)
    im.resize((im.width // 2, im.height // 2), Image.LANCZOS).save(os.path.join(DST, f'{name}-low.webp'), 'WEBP', quality=84, method=6)
    sizes = [os.path.getsize(os.path.join(DST, f'{name}{s}.webp')) // 1024 for s in ('', '-low')]
    print(f'{name}: {im.width}x{im.height}, {sizes[0]} KB (+{sizes[1]} KB low)')
