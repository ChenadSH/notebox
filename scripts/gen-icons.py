"""生成扩展图标（渐变圆角方块 + 白色 N 字母）

用法： python scripts/gen-icons.py
"""

import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "extension", "icons")
SIZES = [16, 32, 48, 128]

TOP = (92, 141, 255)
BOTTOM = (43, 87, 214)
LETTER = (255, 255, 255)

FONT_CANDIDATES = [
    r"C:\Windows\Fonts\arialbd.ttf",
    r"C:\Windows\Fonts\segoeuib.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/System/Library/Fonts/Helvetica.ttc",
]


def find_font():
    for path in FONT_CANDIDATES:
        if os.path.exists(path):
            return path
    return None


def make_icon(size: int, font_path) -> Image.Image:
    ss = size * 4  # 超采样后缩小，边缘更平滑
    img = Image.new("RGBA", (ss, ss), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    radius = int(ss * 0.22)
    # 渐变底
    grad = Image.new("RGBA", (ss, ss))
    g = ImageDraw.Draw(grad)
    for y in range(ss):
        t = y / max(ss - 1, 1)
        color = tuple(int(TOP[i] + (BOTTOM[i] - TOP[i]) * t) for i in range(3)) + (255,)
        g.line([(0, y), (ss, y)], fill=color)
    mask = Image.new("L", (ss, ss), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, ss - 1, ss - 1], radius=radius, fill=255)
    img.paste(grad, (0, 0), mask)

    # 白色便签纸
    pad = int(ss * 0.22)
    note = [pad, int(ss * 0.17), ss - pad, int(ss * 0.83)]
    radius_note = int(ss * 0.09)
    d.rounded_rectangle(note, radius=radius_note, fill=LETTER)

    # 便签上的三条横线
    line_color = (78, 124, 245, 255)
    lx0 = note[0] + int(ss * 0.10)
    lx1 = note[2] - int(ss * 0.10)
    ly = note[1] + int(ss * 0.13)
    step = int(ss * 0.14)
    lw = max(int(ss * 0.055), 1)
    for i in range(3):
        y = ly + i * step
        if y + lw > note[3] - int(ss * 0.06):
            break
        right = lx1 if i < 2 else lx0 + int((lx1 - lx0) * 0.6)
        d.rounded_rectangle([lx0, y, right, y + lw], radius=lw // 2, fill=line_color)

    return img.resize((size, size), Image.LANCZOS)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    font_path = find_font()
    for size in SIZES:
        icon = make_icon(size, font_path)
        path = os.path.join(OUT_DIR, f"icon{size}.png")
        icon.save(path, "PNG")
        print("generated", path)
    print("done")


if __name__ == "__main__":
    main()
