"""Screenshot an HTML file to PNGs and print a JSON summary.

Usage: uv run --with playwright python render_deck.py <file.html> [--mode auto|slides|pages] [--force]

pages:  the full page cut into strips that join without overlap.
slides: the first selector with 2+ matches, paged with ArrowRight, then by
        forcing each slide visible if paging stalls; stacked slides are shot
        one element at a time.
auto:   slides when the page has them, else pages.

A render newer than the file, in the same mode, is reused unless --force.
"""

import argparse
import hashlib
import json
import struct
import sys
import time
from pathlib import Path

SELECTORS = [".slide", "section", ".scene", "[data-slide]", ".page"]
WIDTH, HEIGHT = 1280, 800
MAX_SHOTS = 60

VISIBLE_JS = r"""
(sel) => [...document.querySelectorAll(sel)].map(s => {
  const r = s.getBoundingClientRect(), cs = getComputedStyle(s);
  return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden'
    && cs.display !== 'none' && +cs.opacity > 0.01
    && r.bottom > 0 && r.top < innerHeight;
})
"""

FORCE_JS = r"""
([sel, i]) => {
  const all = [...document.querySelectorAll(sel)];
  all.forEach((s, j) => {
    const on = j === i;
    for (const c of ['on', 'active', 'current', 'present', 'visible']) s.classList.toggle(c, on);
    s.style.setProperty('display', on ? '' : 'none', 'important');
    if (on) {
      s.style.setProperty('visibility', 'visible', 'important');
      s.style.setProperty('opacity', '1', 'important');
      s.style.setProperty('transform', 'none', 'important');
    }
  });
  all[i].scrollIntoView({block: 'start'});
}
"""


def png_size(path):
    with open(path, "rb") as f:
        head = f.read(24)
    return list(struct.unpack(">II", head[16:24]))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("file")
    ap.add_argument("--mode", default="auto", choices=["auto", "slides", "pages"])
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()

    src = Path(args.file).resolve()
    out = Path.home() / ".cache" / "deck-browser" / hashlib.sha1(str(src).encode()).hexdigest()[:12]
    out.mkdir(parents=True, exist_ok=True)
    manifest = out / "manifest.json"

    if not args.force and manifest.exists():
        cached = json.loads(manifest.read_text())
        is_fresh = cached.get("rendered_at", 0) >= src.stat().st_mtime
        is_whole = "sizes" in cached and all(Path(p).exists() for p in cached["shots"])
        if is_fresh and is_whole and args.mode in ("auto", cached["mode"]):
            json.dump({**cached, "cached": True}, sys.stdout)
            return

    from playwright.sync_api import sync_playwright

    for old in out.glob("shot-*.png"):
        old.unlink()
    stamp = int(time.time())
    shots = []

    def shoot(page, element=None, clip=None):
        path = out / f"shot-{len(shots) + 1:02d}-{stamp}.png"
        if clip:
            page.screenshot(path=str(path), clip=clip, full_page=True)
        else:
            (element or page).screenshot(path=str(path))
        shots.append(str(path))

    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": WIDTH, "height": HEIGHT})
        page.goto(src.as_uri(), wait_until="networkidle")
        page.wait_for_timeout(400)
        title = page.title() or src.name

        sel = next((s for s in SELECTORS if page.locator(s).count() >= 2), None)
        mode = "slides" if sel and args.mode != "pages" else "pages"

        if mode == "slides":
            count = min(page.locator(sel).count(), MAX_SHOTS)
            if sum(page.evaluate(VISIBLE_JS, sel)) <= 1:
                page.keyboard.press("Home")
                seen = []
                for _ in range(count):
                    page.wait_for_timeout(600)
                    vis = page.evaluate(VISIBLE_JS, sel)
                    idx = vis.index(True) if True in vis else -1
                    if idx < 0 or idx in seen:
                        break
                    seen.append(idx)
                    shoot(page)
                    page.keyboard.press("ArrowRight")
                if len(seen) < count:
                    for old in shots:
                        Path(old).unlink()
                    shots.clear()
                    for i in range(count):
                        page.evaluate(FORCE_JS, [sel, i])
                        page.wait_for_timeout(250)
                        shoot(page)
            else:
                for i in range(count):
                    shoot(page, page.locator(sel).nth(i))
        else:
            total = page.evaluate("document.documentElement.scrollHeight")
            width = page.evaluate("document.documentElement.scrollWidth")
            for top in range(0, min(total, HEIGHT * MAX_SHOTS), HEIGHT):
                shoot(page, clip={"x": 0, "y": top, "width": min(width, WIDTH), "height": min(HEIGHT, total - top)})
        browser.close()

    result = {
        "file": str(src),
        "title": title,
        "mode": mode,
        "has_slides": sel is not None,
        "shots": shots,
        "sizes": [png_size(p) for p in shots],
        "rendered_at": time.time(),
    }
    manifest.write_text(json.dumps(result))
    json.dump({**result, "cached": False}, sys.stdout)


if __name__ == "__main__":
    main()
