import sys
import os
from PIL import Image

def chroma_key_to_rgba(src_path, dst_path, min_width=None, min_height=None):
    img = Image.open(src_path).convert('RGBA')
    w, h = img.size

    # Optional clean Lanczos upscale if needed to meet studio hero resolution thresholds while preserving aspect ratio
    if min_width or min_height:
        scale = 1.0
        if min_width and w < min_width:
            scale = max(scale, min_width / w)
        if min_height and h < min_height:
            scale = max(scale, min_height / h)
        if scale > 1.0:
            nw, nh = int(round(w * scale)), int(round(h * scale))
            img = img.resize((nw, nh), Image.Resampling.LANCZOS)
            w, h = nw, nh

    px = img.load()
    for y in range(h):
        for x in range(w):
            r, g, b, _ = px[x, y]
            # Green-excess metric: handles pure #00FF00 plus antialiased dark/light edge transitions cleanly
            rb_max = max(r, b)
            excess = g - rb_max

            if excess <= 14:
                # Fully foreground artwork: keep crisp alpha, apply subtle spill suppression on borderline greens
                new_g = min(g, int(rb_max + 10)) if excess > 0 else g
                px[x, y] = (r, new_g, b, 255)
            elif excess >= 82 and g >= 110:
                # Pure green chroma key
                px[x, y] = (0, 0, 0, 0)
            else:
                # Antialiased edge blend with spill suppression
                t = max(0.0, min(1.0, (excess - 14) / 68.0))
                alpha = int(round((1.0 - t) * 255))
                if alpha <= 2:
                    px[x, y] = (0, 0, 0, 0)
                else:
                    # Clamp green channel to suppress neon spill on dark ink / white scarf fringes
                    sup_g = min(g, rb_max)
                    px[x, y] = (r, sup_g, b, alpha)

    os.makedirs(os.path.dirname(dst_path), exist_ok=True)
    img.save(dst_path, 'PNG', optimize=True)
    print(f"Matted RGBA PNG: {dst_path} ({w}x{h})")

def convert_opaque_png(src_path, dst_path, target_width=None, target_height=None):
    img = Image.open(src_path).convert('RGB')
    w, h = img.size
    if target_width and target_height and (w < target_width or h < target_height):
        scale = max(target_width / w, target_height / h)
        img = img.resize((int(round(w * scale)), int(round(h * scale))), Image.Resampling.LANCZOS)
    w, h = img.size
    os.makedirs(os.path.dirname(dst_path), exist_ok=True)
    img.save(dst_path, 'PNG', optimize=True)
    print(f"Converted RGB PNG: {dst_path} ({w}x{h})")

if __name__ == '__main__':
    mode = sys.argv[1]
    if mode == 'matte':
        mw = int(sys.argv[4]) if len(sys.argv) > 4 else None
        mh = int(sys.argv[5]) if len(sys.argv) > 5 else None
        chroma_key_to_rgba(sys.argv[2], sys.argv[3], mw, mh)
    elif mode == 'opaque':
        tw = int(sys.argv[4]) if len(sys.argv) > 4 else None
        th = int(sys.argv[5]) if len(sys.argv) > 5 else None
        convert_opaque_png(sys.argv[2], sys.argv[3], tw, th)
