#!/usr/bin/env python3
"""Copies the thank-you card maker (backendwala-website-tycm, its offline one-file build) to public/meesho-cards.html,
which Admin > Meesho > Labels opens in a frame (src/pages/admin/meesho/ThankCards.tsx). Run again after the tool changes.

Only added: noindex, and Skinly's own settings for a browser that has none saved (the design of the 7 Dec 2026 cards).
"""
import base64, io, json, pathlib, sys
from PIL import Image
root = pathlib.Path(__file__).resolve().parents[2]
src = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else root.parent / "backendwala-website-tycm/backendwala-src/thank-you-cards/thank-you-card-maker.html"
html = src.read_text()
im = Image.open(root / "public/logo.webp").convert("RGBA")  # 640x257
im.paste((0, 0, 0, 0), (0, 172, 432, 257))  # without "Quirky wear for your gadgets": too small to read on a card
buf = io.BytesIO()
im.save(buf, "PNG", optimize=True)
logo = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()
first = {"brand": "SKINLY", "lang": "hinglish", "rev": "meesho", "theme": "navy", "paper": True, "size": "a4-6", "designs": ["festive"], "dedupe": False, "logoScale": 1.6, "logo": logo}
at = '<meta charset="utf-8">'
assert html.count(at) == 1 and "window.__tycm" in html, "the tool's page has changed"
seed = "<script>try{if(!localStorage.getItem('tycm'))localStorage.setItem('tycm',JSON.stringify(%s))}catch(e){}</script>" % json.dumps(first)
html = html.replace(at, at + '\n<meta name="robots" content="noindex">\n' + seed)
(root / "public/meesho-cards.html").write_text(html)
print("public/meesho-cards.html", round(len(html) / 1e6, 1), "MB")
