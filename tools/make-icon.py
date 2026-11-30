"""Generate the VI All-in-one Launcher application icon from the supplied artwork.

Source: assets/icon-source.png (600x600 orb, dark violet core with a warm
orange/pink rim light).  Produces:

    assets/icon.png   512x512  (window / taskbar / store)
    assets/icon.ico   multi-size (16/24/32/48/64/128/256)

Every size is downscaled from the same master with LANCZOS so the rim light
stays smooth and the 16px frame keeps its silhouette.

    python tools/make-icon.py
"""
import os
import sys

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS = os.path.join(ROOT, "assets")
SOURCE = os.path.join(ASSETS, "icon-source.png")
MASTER = 512
ICO_SIZES = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]


def load_source():
    if not os.path.exists(SOURCE):
        raise SystemExit(f"missing source artwork: {SOURCE}")
    img = Image.open(SOURCE).convert("RGBA")
    # Trim to the painted circle so the icon is optically centred even if the
    # source has a transparent margin, then pad back to a square.
    bbox = img.getchannel("A").point(lambda v: 255 if v > 8 else 0).getbbox()
    if bbox:
        img = img.crop(bbox)
    side = max(img.size)
    square = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    square.paste(img, ((side - img.width) // 2, (side - img.height) // 2))
    return square


def resized(master, size):
    return master.resize((size, size), Image.LANCZOS)


def main():
    os.makedirs(ASSETS, exist_ok=True)
    square = load_source()
    master = resized(square, MASTER)

    png_path = os.path.join(ASSETS, "icon.png")
    master.save(png_path, optimize=True)
    print("wrote", png_path, master.size, os.path.getsize(png_path), "bytes")

    frames = [resized(master, s[0]) for s in ICO_SIZES]
    ico_path = os.path.join(ASSETS, "icon.ico")
    master.save(ico_path, format="ICO", sizes=ICO_SIZES, append_images=frames[1:])
    print("wrote", ico_path, os.path.getsize(ico_path), "bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main())
