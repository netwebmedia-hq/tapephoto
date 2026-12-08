"""One-off: move the two hand-authored homepages (index.html, en/index.html) from the
scroll-craft darkroom to the minimal white theme (assets/home/minimal.css).
Keeps every word, id, image and JSON-LD; swaps the CSS/JS, the header and the logo,
and drops the darkroom-only chrome (grain, contact strip, index drawer).
Idempotent: re-running on a converted page changes nothing."""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def convert(path: Path) -> None:
    s = path.read_text(encoding="utf-8")
    pre = "/" if path.parent.name == "en" else ""
    s = re.sub(r'\s*<link rel="stylesheet" href="/?assets/home/scrollcraft\.css[^"]*">', "", s)
    s = re.sub(r'href="(/?)assets/home/home\.css[^"]*"', r'href="\1assets/home/minimal.css?v=20261208"', s)
    s = s.replace('<meta name="theme-color" content="#0e0b0b">', '<meta name="theme-color" content="#ffffff">')
    s = re.sub(r'\n<div class="sc-grain"[^>]*></div>', "", s)
    s = re.sub(r'\n<!-- Contact strip[^\n]*\n<nav class="strip".*?</nav>', "", s, flags=re.S)

    # Header: the drawer's site links become a plain visible nav (minimal templates show the menu).
    m = re.search(r'\n<!-- The index:[^\n]*\n<div class="index".*?\n</div>\n', s, flags=re.S)
    if m:
        pages = re.search(r'<nav class="index__pages".*?<ul>(.*?)</ul>', m.group(0), flags=re.S).group(1)
        links = [(h, re.sub(r"<[^>]+>.*?</span>|<[^>]+>", "", t).strip())
                 for h, t in re.findall(r'<li><a href="([^"]+)"[^>]*>(.*?)</a></li>', pages)
                 if not h.startswith(("http", "/en/")) and h != "/"]
        nav = "".join(f'<a href="{h}">{t}</a>' for h, t in links)
        s = s.replace(m.group(0), "\n")
        s = re.sub(r'\s*<button class="btn bar__index"[^>]*>[^<]*</button>',
                   f'\n        <nav class="bar__nav" aria-label="{"Site" if pre else "Sitio"}">{nav}</nav>', s)
    s = s.replace("logo-white.svg?v=2", "logo.svg?v=3")
    s = re.sub(r'\n<script src="/?assets/home/(scrollcraft|home)\.js[^"]*"></script>', "", s)
    path.write_text(s, encoding="utf-8", newline="\n")


if __name__ == "__main__":
    for p in (ROOT / "index.html", ROOT / "en" / "index.html"):
        convert(p)
        t = p.read_text(encoding="utf-8")
        for bad in ("scrollcraft", "home.js", 'class="index"', 'class="strip"', "logo-white"):
            assert bad not in t, f"{p}: {bad} still present"
        assert "<!-- Galleries:" in t and 'class="bar__nav"' in t, p
        print("ok", p.relative_to(ROOT))
