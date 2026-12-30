import os
import random
from PIL import Image, ImageDraw

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CHAR_DIR = os.path.join(BASE_DIR, 'assets', 'characters')
FX_DIR = os.path.join(BASE_DIR, 'assets', 'effects')
os.makedirs(FX_DIR, exist_ok=True)

def split_scarf_layer(src_name, body_name, scarf_name, split_x, y_min, y_max, feather=18):
    src = Image.open(os.path.join(CHAR_DIR, src_name)).convert('RGBA')
    w, h = src.size
    body = src.copy()
    scarf = Image.new('RGBA', (w, h), (0, 0, 0, 0))

    s_px = src.load()
    b_px = body.load()
    f_px = scarf.load()

    half_f = feather // 2
    for y in range(y_min, min(h, y_max + 1)):
        for x in range(max(0, split_x - half_f), w):
            r, g, b, a = s_px[x, y]
            if a == 0:
                continue
            if x >= split_x + half_f:
                f_px[x, y] = (r, g, b, a)
                b_px[x, y] = (0, 0, 0, 0)
            else:
                t = (x - (split_x - half_f)) / max(1, feather)
                fa = int(round(a * t))
                ba = int(round(a * (1.0 - t)))
                f_px[x, y] = (r, g, b, fa)
                b_px[x, y] = (r, g, b, ba)

    body.save(os.path.join(CHAR_DIR, body_name), 'PNG')
    scarf.save(os.path.join(CHAR_DIR, scarf_name), 'PNG')
    print(f"Split {src_name} -> {body_name} & {scarf_name} ({w}x{h})")

def generate_rain_plate(out_name, count=140, width=1920, height=2160, alpha_max=90, thickness=2, seed=42):
    # Tall 1920x2160 transparent RGBA plate so vertical loop scroll is seamless across shots
    img = Image.new('RGBA', (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    rng = random.Random(seed)
    for _ in range(count):
        x = rng.randint(0, width - 1)
        y = rng.randint(0, height // 2 - 1)
        length = rng.randint(45, 110)
        dx = int(round(length * -0.14))
        a = rng.randint(alpha_max // 3, alpha_max)
        col = (205, 228, 255, a)
        # Draw wrapped across upper & lower half for seamless periodic loop
        draw.line([(x, y), (x + dx, y + length)], fill=col, width=thickness)
        draw.line([(x, y + height // 2), (x + dx, y + height // 2 + length)], fill=col, width=thickness)
    img.save(os.path.join(FX_DIR, out_name), 'PNG')
    print(f"Generated transparent rain depth plate: {out_name} ({width}x{height})")

split_scarf_layer('protagonist_stand.png', 'protagonist_stand_body.png', 'protagonist_stand_scarf.png', split_x=584, y_min=310, y_max=605, feather=14)
split_scarf_layer('protagonist_closeup.png', 'protagonist_closeup_body.png', 'protagonist_closeup_scarf.png', split_x=925, y_min=540, y_max=730, feather=16)
generate_rain_plate('rain_far_depth.png', count=180, alpha_max=65, thickness=1, seed=707)
generate_rain_plate('rain_mid_depth.png', count=120, alpha_max=95, thickness=2, seed=808)
