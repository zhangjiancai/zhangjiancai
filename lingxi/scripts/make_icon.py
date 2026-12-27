"""Generate the Lingxi app / tray icon without external assets.

The mark is a deep-space glass pearl with three living ribbons and a warm white
nucleus. Rendered on a 1024 px canvas and downsampled for crisp Windows icons.
"""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
ASSETS.mkdir(parents=True, exist_ok=True)

S = 1024
C = S / 2
R = 336.0  # glass sphere radius at 1024 px
yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
dx = xx - C
dy = yy - C
dist = np.sqrt(dx * dx + dy * dy)
theta = np.arctan2(dy, dx)


def smoothstep(edge0, edge1, value):
    t = np.clip((value - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def rgba_layer(alpha: np.ndarray, rgb: tuple[int, int, int]) -> Image.Image:
    layer = np.zeros((S, S, 4), dtype=np.float32)
    layer[..., 0], layer[..., 1], layer[..., 2] = rgb
    layer[..., 3] = np.clip(alpha, 0.0, 1.0) * 255.0
    return Image.fromarray(layer.astype(np.uint8), "RGBA")


def build_icon() -> Image.Image:
    canvas = Image.new("RGBA", (S, S), (0, 0, 0, 0))

    # -- Ambient aura -------------------------------------------------------
    aura_falloff = np.exp(-((dist - 355.0) / 108.0) ** 2)
    aura = aura_falloff * (0.34 + 0.14 * np.cos(theta - 0.6))
    aura_rgb = np.zeros((S, S, 3), dtype=np.float32)
    mix = (np.cos(theta + 2.4) + 1.0) * 0.5
    aura_rgb[..., 0] = 74 + 72 * mix
    aura_rgb[..., 1] = 218 - 42 * mix
    aura_rgb[..., 2] = 255 - 18 * mix
    aura_img = Image.fromarray(
        np.dstack([aura_rgb, np.clip(aura, 0, 1) * 255.0]).astype(np.uint8), "RGBA"
    ).filter(ImageFilter.GaussianBlur(20))
    canvas = Image.alpha_composite(canvas, aura_img)

    # -- Glass body ---------------------------------------------------------
    # Offset inner illumination for a dark, refractive glass rather than a flat disc.
    hx, hy = C - R * 0.25, C - R * 0.30
    hdist = np.sqrt((xx - hx) ** 2 + (yy - hy) ** 2) / R
    body = np.zeros((S, S, 4), dtype=np.float32)
    edge = smoothstep(R + 1.4, R - 1.4, dist)
    glow = np.exp(-(hdist * 1.45) ** 2)
    body[..., 0] = 4 + 18 * glow + 7 * (dist / R)
    body[..., 1] = 9 + 31 * glow + 15 * (dist / R)
    body[..., 2] = 23 + 63 * glow + 28 * (dist / R)
    body[..., 3] = edge * 255.0
    canvas = Image.alpha_composite(canvas, Image.fromarray(body.astype(np.uint8), "RGBA"))

    # -- Interior light ribbons --------------------------------------------
    def ribbon(points, widths, color, glow_blur, core_alpha, glow_alpha=0.85):
        rib = Image.new("RGBA", (S, S), (0, 0, 0, 0))
        draw = ImageDraw.Draw(rib)
        for i in range(len(points) - 1):
            w = max(1, int(round((widths[i] + widths[i + 1]) * 0.5)))
            a = int(255 * (0.22 + 0.78 * (i / (len(points) - 1))) * core_alpha)
            draw.line([points[i], points[i + 1]], fill=(*color, a), width=w)
            r = w // 2
            draw.ellipse([points[i][0] - r, points[i][1] - r, points[i][0] + r, points[i][1] + r], fill=(*color, a))
        glow = rib.filter(ImageFilter.GaussianBlur(glow_blur))
        if glow_alpha != 1.0:
            gp = np.asarray(glow).astype(np.float32)
            gp[..., 3] *= glow_alpha
            glow = Image.fromarray(gp.astype(np.uint8), "RGBA")
        return Image.alpha_composite(glow, rib.filter(ImageFilter.GaussianBlur(0.7)))

    ribbons = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    specs = [
        # color, phase, vertical amplitude, yaw, thickness, glow blur
        ((92, 236, 255), 0.00, 158, 0.56, 22, 28),
        ((146, 132, 255), 1.85, 186, 0.73, 17, 24),
        ((255, 224, 184), 3.45, 142, 1.05, 9, 17),
        ((108, 196, 255), 4.6, 112, 0.38, 8, 15),
    ]
    for color, phase, amp, yaw, thick, blur in specs:
        pts, widths = [], []
        n = 140
        for i in range(n):
            u = i / (n - 1)
            t = u * 2.0 * math.pi
            # A folded orbit: reads as a silk ribbon turning through depth.
            bx = (R * 0.82) * math.sin(t + phase)
            by = amp * math.sin(2.0 * (t + phase) * 0.74 + 0.4) * (0.35 + 0.65 * math.cos(t * 0.5 + phase) ** 2)
            by += 48 * math.sin(t + phase * 0.5)
            rx = bx * math.cos(yaw) - by * math.sin(yaw) * 0.42
            ry = bx * math.sin(yaw) + by * math.cos(yaw)
            px = C + rx * (0.92 + 0.08 * math.sin(t))
            py = C + ry * (0.65 + 0.25 * math.cos(yaw))
            pts.append((px, py))
            widths.append(thick * (0.28 + 0.72 * math.sin(math.pi * u) ** 1.25))
        ribbons = Image.alpha_composite(ribbons, ribbon(pts, widths, color, blur, 0.86, 0.78))

    # Torus-like small orbit around the core for a galaxy feel.
    for color, rx, ry, rot, alpha, width in [
        ((155, 240, 255), 236, 72, -0.44, 180, 5),
        ((180, 157, 255), 278, 54, 0.56, 130, 4),
    ]:
        orbit = Image.new("RGBA", (S, S), (0, 0, 0, 0))
        d = ImageDraw.Draw(orbit)
        pts = []
        for i in range(190):
            t = 2 * math.pi * i / 190
            ox, oy = rx * math.cos(t), ry * math.sin(t)
            px = C + ox * math.cos(rot) - oy * math.sin(rot)
            py = C + 10 + ox * math.sin(rot) + oy * math.cos(rot)
            pts.append((px, py))
        for i in range(len(pts) - 1):
            a = int(alpha * (0.25 + 0.75 * (math.sin(2 * math.pi * i / 190) + 1) / 2))
            d.line([pts[i], pts[i + 1]], fill=(*color, a), width=width)
        orbit_glow = orbit.filter(ImageFilter.GaussianBlur(9))
        ribbons = Image.alpha_composite(ribbons, orbit_glow)
        ribbons = Image.alpha_composite(ribbons, orbit)

    # Clip ribbons to the glass body.
    clip = Image.new("L", (S, S), 0)
    ImageDraw.Draw(clip).ellipse([C - R + 3, C - R + 3, C + R - 3, C + R - 3], fill=255)
    clip = clip.filter(ImageFilter.GaussianBlur(1.0))
    ribbons.putalpha(Image.fromarray(
        (np.asarray(ribbons.getchannel("A")).astype(np.float32) * np.asarray(clip).astype(np.float32) / 255.0).astype(np.uint8)
    ))
    canvas = Image.alpha_composite(canvas, ribbons)

    # -- Nucleus ------------------------------------------------------------
    nx, ny = C + 22, C - 16
    nd = np.sqrt((xx - nx) ** 2 + (yy - ny) ** 2)
    core_wide = np.exp(-(nd / 98.0) ** 2) * 0.46
    core_tight = np.exp(-(nd / 30.0) ** 2) * 0.98
    core_halo = rgba_layer(core_wide, (126, 226, 255))
    canvas = Image.alpha_composite(canvas, core_halo)
    core_rgb = np.zeros((S, S, 3), dtype=np.float32)
    core_rgb[..., 0] = 240
    core_rgb[..., 1] = 252
    core_rgb[..., 2] = 255
    canvas = Image.alpha_composite(canvas, rgba_layer(core_tight, (248, 252, 255)))
    # Thin star flare (horizontal + subtle vertical).
    flare = np.exp(-(np.abs(yy - ny) / 2.5) ** 1.3) * np.exp(-(np.abs(xx - nx) / 200.0) ** 2) * 0.72
    flare += np.exp(-(np.abs(xx - nx) / 2.2) ** 1.3) * np.exp(-(np.abs(yy - ny) / 96.0) ** 2) * 0.42
    canvas = Image.alpha_composite(canvas, rgba_layer(flare, (207, 242, 255)))

    # -- Glass rim and specular crescent -----------------------------------
    rim_band = np.exp(-((dist - (R - 3.2)) / 3.0) ** 2)
    rim_strength = 0.20 + 0.68 * (0.5 + 0.5 * np.cos(theta + 0.9)) ** 2
    rim_rgb = np.zeros((S, S, 3), dtype=np.float32)
    rim_rgb[..., 0] = 108 + 102 * (0.5 + 0.5 * np.cos(theta - 1.2))
    rim_rgb[..., 1] = 218 + 20 * np.cos(theta)
    rim_rgb[..., 2] = 255
    rim_layer = Image.fromarray(
        np.dstack([rim_rgb, np.clip(rim_band * rim_strength, 0, 1) * 255.0]).astype(np.uint8), "RGBA"
    ).filter(ImageFilter.GaussianBlur(1.0))
    canvas = Image.alpha_composite(canvas, rim_layer)

    spec = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    sd = ImageDraw.Draw(spec)
    sd.arc([C - R + 42, C - R + 42, C + R - 42, C + R - 42], start=202, end=274, fill=(224, 245, 255, 170), width=11)
    spec = spec.filter(ImageFilter.GaussianBlur(7))
    canvas = Image.alpha_composite(canvas, spec)

    # Soft top-left glint.
    glint = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glint)
    gd.ellipse([C - 214, C - 258, C - 122, C - 196], fill=(224, 248, 255, 105))
    glint = glint.filter(ImageFilter.GaussianBlur(18))
    canvas = Image.alpha_composite(canvas, glint)

    # Motes around the pearl.
    motes = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    md = ImageDraw.Draw(motes)
    for angle, radius, size, alpha in [
        (-0.78, 426, 6, 190), (-2.22, 418, 4, 140), (-1.27, 440, 3, 120),
        (0.15, 402, 4, 130), (2.67, 430, 5, 135), (-0.38, 464, 2, 110),
    ]:
        px, py = C + radius * math.cos(angle), C + radius * math.sin(angle)
        md.ellipse([px - size, py - size, px + size, py + size], fill=(190, 239, 255, alpha))
    motes = motes.filter(ImageFilter.GaussianBlur(1.2))
    canvas = Image.alpha_composite(canvas, motes)

    return canvas


def main():
    master = build_icon()
    master.save(ASSETS / "icon-1024.png")
    icon512 = master.resize((512, 512), Image.Resampling.LANCZOS)
    icon512.save(ASSETS / "icon.png")
    icon256 = master.resize((256, 256), Image.Resampling.LANCZOS)
    icon256.save(ASSETS / "icon-256.png")

    # Tray mark: slightly more solid at tiny sizes so it stays legible on both
    # light and dark Windows taskbars.
    tray_bg = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    td = ImageDraw.Draw(tray_bg)
    td.ellipse([C - R - 18, C - R - 18, C + R + 18, C + R + 18], fill=(5, 10, 24, 245))
    tray_bg = Image.alpha_composite(tray_bg, master)
    tray_bg.resize((64, 64), Image.Resampling.LANCZOS).save(ASSETS / "tray.png")
    tray_bg.resize((32, 32), Image.Resampling.LANCZOS).save(ASSETS / "tray-32.png")
    tray_bg.resize((16, 16), Image.Resampling.LANCZOS).save(ASSETS / "tray-16.png")

    sizes = [16, 24, 32, 48, 64, 128, 256]
    master.resize((256, 256), Image.Resampling.LANCZOS).save(
        ASSETS / "icon.ico", format="ICO", sizes=[(s, s) for s in sizes]
    )
    print("icons written to", ASSETS)


if __name__ == "__main__":
    main()
