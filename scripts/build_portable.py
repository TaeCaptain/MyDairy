#!/usr/bin/env python3
"""Build a single self-contained HTML file (standalone/mygym-diary-portable.html).

Reads CSS, SVG sprites, app icon, and ES modules from standalone/, strips ES
import/export syntax in dependency order into a single IIFE <script> block,
and outputs a zero-server portable HTML file that opens directly via file://
on macOS, iPadOS, and Windows with zero CORS issues.
"""

from __future__ import annotations

import base64
import json
import re
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
STANDALONE_DIR = ROOT_DIR / "standalone"
OUTPUT_FILE = STANDALONE_DIR / "mygym-diary-portable.html"

JS_MODULES_ORDER: tuple[str, ...] = (
    "js/constants.js",
    "js/utils.js",
    "js/local-engine.js",
    "js/notifications.js",
    "js/charts.js",
    "js/map.js",
    "js/views/home.js",
    "js/views/calendar.js",
    "js/views/planner.js",
    "js/views/stats.js",
    "js/app.js",
)

IMPORT_RE = re.compile(
    r"^[ \t]*import\s+(?:[\s\S]*?\s+from\s+)?['\"][^'\"]+['\"];?[ \t]*\r?\n?",
    re.MULTILINE,
)
EXPORT_DECL_RE = re.compile(
    r"^([ \t]*)export\s+(?=(?:async\s+)?function\b|const\b|let\b|var\b|class\b)",
    re.MULTILINE,
)
EXPORT_DEFAULT_RE = re.compile(r"^([ \t]*)export\s+default\s+", re.MULTILINE)
EXPORT_LIST_RE = re.compile(r"^[ \t]*export\s*\{[^}]*\};?[ \t]*\r?\n?", re.MULTILINE)


def strip_es_module_syntax(source: str) -> str:
    """Remove ES import/export syntax so modules can be concatenated into an IIFE."""
    code = IMPORT_RE.sub("", source)
    code = EXPORT_DECL_RE.sub(r"\1", code)
    code = EXPORT_DEFAULT_RE.sub(r"\1", code)
    code = EXPORT_LIST_RE.sub("", code)
    return code.strip()


def prepare_inline_sprite(svg_text: str) -> str:
    """Inject id='mygym-icon-sprite' onto the root <svg> element."""
    cleaned = svg_text.strip()
    if 'id="mygym-icon-sprite"' in cleaned:
        return cleaned
    return re.sub(
        r"<svg\b",
        '<svg id="mygym-icon-sprite"',
        cleaned,
        count=1,
    )


def escape_style_body(css_code: str) -> str:
    """Prevent accidental </style> termination inside inline <style>."""
    return re.sub(r"</style", "<\\/style", css_code, flags=re.IGNORECASE)


def escape_script_body(js_code: str) -> str:
    """Prevent accidental </script> or HTML comment termination inside inline <script>."""
    safe = re.sub(r"</script", "<\\/script", js_code, flags=re.IGNORECASE)
    return safe.replace("<!--", "<\\!--")


def build_portable_html() -> Path:
    leaflet_css = (STANDALONE_DIR / "vendor" / "leaflet" / "leaflet.css").read_text(
        encoding="utf-8"
    )
    leaflet_js = (STANDALONE_DIR / "vendor" / "leaflet" / "leaflet.js").read_text(
        encoding="utf-8"
    )
    tokens_css = (STANDALONE_DIR / "css" / "tokens.css").read_text(encoding="utf-8")
    app_css = (STANDALONE_DIR / "css" / "app.css").read_text(encoding="utf-8")
    icon_svg_bytes = (STANDALONE_DIR / "icons" / "icon.svg").read_bytes()
    categories_svg = (STANDALONE_DIR / "icons" / "categories.svg").read_text(encoding="utf-8")

    icon_data_uri = "data:image/svg+xml;base64," + base64.b64encode(icon_svg_bytes).decode("ascii")
    inline_sprite = prepare_inline_sprite(categories_svg)

    bundled_parts: list[str] = []
    for rel_path in JS_MODULES_ORDER:
        mod_path = STANDALONE_DIR / rel_path
        raw_js = mod_path.read_text(encoding="utf-8")
        stripped = strip_es_module_syntax(raw_js)
        bundled_parts.append(f"  // === {rel_path} ===\n{stripped}")

    iife_js = (
        f"window.__MYGYM_PORTABLE__ = true;\n"
        f"window.__MYGYM_BRAND_ICON_URI__ = {json.dumps(icon_data_uri)};\n"
        f"(() => {{\n"
        f"  'use strict';\n\n"
        + "\n\n".join(bundled_parts)
        + "\n})();\n"
    )
    safe_leaflet_js = escape_script_body(leaflet_js)
    safe_js = escape_script_body(iife_js)
    safe_css = escape_style_body(f"{leaflet_css}\n\n{tokens_css}\n\n{app_css}")

    html = f"""<!DOCTYPE html>
<html lang="th">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <title>MyGym Diary (Portable Offline Edition) — บันทึกออกกำลังกาย &amp; คุ้มค่าเมมเบอร์ยิม</title>
  <meta name="description" content="MyGym Diary ไฟล์เดียวจบ เปิดใช้งานออฟไลน์ได้ทันทีบน MacBook, iPad, และ iPhone โดยไม่ต้องใช้เซิร์ฟเวอร์" />
  <meta name="theme-color" content="#0D9488" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="default" />
  <meta name="apple-mobile-web-app-title" content="MyGym Diary" />
  <link rel="icon" type="image/svg+xml" href="{icon_data_uri}" />
  <style>
{safe_css}
  </style>
</head>
<body>
  {inline_sprite}

  <div id="app" class="app-root">
    <div class="boot-screen" aria-label="กำลังโหลด MyGym Diary">
      <img src="{icon_data_uri}" alt="" width="56" height="56" class="boot-logo" />
      <p class="boot-text">กำลังโหลด MyGym Diary...</p>
    </div>
  </div>

  <div id="modal-root" aria-live="polite"></div>
  <div id="toast-container" class="toast-container" aria-live="polite" aria-atomic="true"></div>
  <div id="live-announcer" class="sr-only" aria-live="polite" aria-atomic="true"></div>

  <script>
{safe_leaflet_js}
  </script>
  <script>
{safe_js}
  </script>
</body>
</html>
"""

    OUTPUT_FILE.write_text(html, encoding="utf-8")
    return OUTPUT_FILE


def main() -> None:
    out = build_portable_html()
    size_kb = out.stat().st_size / 1024.0
    print(f"Built portable bundle: {out} ({size_kb:.1f} KB)")


if __name__ == "__main__":
    main()
