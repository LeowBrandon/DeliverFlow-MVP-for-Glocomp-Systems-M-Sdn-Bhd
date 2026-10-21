"""Render the documented production proposal to SVG and a shareable PNG.

Uses local Pillow + Windows fonts. No diagram data is uploaded to a service.
"""
from pathlib import Path
from html import escape
from PIL import Image, ImageDraw, ImageFont
import math
import sys

OUT = Path(__file__).resolve().parent
WITH_AI = '--with-ai' in sys.argv
WIDTH, HEIGHT = 1900, 1520 if WITH_AI else 1260
NAVY, TEAL, INK, MUTED = '#202020', '#303030', '#303030', '#505050'
LINE, PURPLE = '#707070', '#505050'
image = Image.new('RGB', (WIDTH, HEIGHT), 'white')
draw = ImageDraw.Draw(image)
svg = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{WIDTH}" height="{HEIGHT}" viewBox="0 0 {WIDTH} {HEIGHT}" role="img" aria-labelledby="title description">',
       '<title id="title">DeliverFlow proposed production architecture</title>',
       '<desc id="description">Staff use an HTTPS reverse proxy serving React. Express listens on loopback port 3001, and connects to PostgreSQL on private TLS port 5432. Protected driver access, corporate SSO, POD storage, WhatsApp and backups are planned. Two VMs each have an estimated 4 vCPU and 8 GB RAM. Glocomp provides 1 TB; five-year capacity is unvalidated.</desc>',
       '<rect width="100%" height="100%" fill="white"/>']

def rect(x, y, w, h, fill='white', stroke=LINE, radius=0, width=2):
    draw.rounded_rectangle((x, y, x+w, y+h), radius, fill=fill, outline=stroke, width=width)
    svg.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{radius}" fill="{fill}" stroke="{stroke}" stroke-width="{width}"/>')

def text(x, y, content, size=20, color=INK, bold=False, align='left', max_width=None):
    font_path = 'C:/Windows/Fonts/segoeuib.ttf' if bold else 'C:/Windows/Fonts/segoeui.ttf'
    font = ImageFont.truetype(font_path, size)
    box = draw.textbbox((0, 0), content, font=font)
    actual = box[2]-box[0]
    if max_width is not None:
        assert actual <= max_width, f'Text exceeds box: {content} ({actual} > {max_width})'
    left = x - actual/2 if align == 'center' else x - actual if align == 'right' else x
    draw.text((left, y), content, fill=color, font=font, anchor='lt')
    anchor = {'left':'start', 'center':'middle', 'right':'end'}[align]
    svg.append(f'<text x="{x}" y="{y}" dominant-baseline="text-before-edge" text-anchor="{anchor}" font-family="Segoe UI,Arial,sans-serif" font-size="{size}" font-weight="{700 if bold else 400}" fill="{color}">{escape(content)}</text>')

def path(points, color=TEAL, width=3, dashed=False, arrow=True):
    if dashed:
        for a, b in zip(points, points[1:]):
            length = math.dist(a,b)
            for pos in range(0, int(length), 17):
                p = (a[0]+(b[0]-a[0])*pos/length, a[1]+(b[1]-a[1])*pos/length)
                end = min(pos+9,length)
                q = (a[0]+(b[0]-a[0])*end/length, a[1]+(b[1]-a[1])*end/length)
                draw.line((p,q), fill=color, width=width)
    else:
        draw.line(points, fill=color, width=width, joint='curve')
    svg.append(f'<polyline points="{" ".join(f"{x},{y}" for x,y in points)}" fill="none" stroke="{color}" stroke-width="{width}" stroke-linejoin="round" stroke-linecap="round"'+(' stroke-dasharray="9 8"' if dashed else '')+'/>')
    if arrow:
        a,b = points[-2:]
        angle = math.atan2(b[1]-a[1], b[0]-a[0]); length=12
        tip = [b, (b[0]-length*math.cos(angle-.45), b[1]-length*math.sin(angle-.45)), (b[0]-length*math.cos(angle+.45), b[1]-length*math.sin(angle+.45))]
        draw.polygon(tip, fill=color)
        svg.append(f'<polygon points="{" ".join(f"{x},{y}" for x,y in tip)}" fill="{color}"/>')

def pill(x, y, w, label, bg='#e6f3f1', fg=TEAL, size=15):
    rect(x,y,w,32,bg,bg,8,1)
    text(x+w/2,y+7,label,size,fg,True,'center',w-18)

exec(compile((OUT/'architecture_layout.py').read_text(encoding='utf-8'), str(OUT/'architecture_layout.py'), 'exec'))
svg.append('</svg>')
OUT.mkdir(parents=True, exist_ok=True)
stem = 'deliverflow-production-architecture-with-ai' if WITH_AI else 'deliverflow-production-architecture'
image.save(OUT/(stem+'.png'), optimize=True)
(OUT/(stem+'.svg')).write_text('\n'.join(svg)+'\n',encoding='utf-8')
print(f'Rendered PNG and SVG: {WIDTH}×{HEIGHT}; local output directory: {OUT}')
