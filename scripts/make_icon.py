"""Generate build/icon.png (Veil gradient V) — used in CI where the binary icon is not committed."""
import os
from PIL import Image, ImageDraw

S = 512
os.makedirs("build", exist_ok=True)
mask = Image.new("L", (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle([16, 16, S - 16, S - 16], radius=110, fill=255)
grad = Image.new("RGBA", (S, S))
gd = ImageDraw.Draw(grad)
for y in range(S):
    t = y / S
    gd.line([(0, y), (S, y)], fill=(int(109 - 89 * t), int(93 + 91 * t), int(246 - 80 * t), 255))
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
img.paste(grad, (0, 0), mask)
ImageDraw.Draw(img).polygon(
    [(140, 150), (256, 380), (372, 150), (312, 150), (256, 272), (200, 150)],
    fill=(255, 255, 255, 255),
)
img.save("build/icon.png")
print("icon written")
