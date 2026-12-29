#!/usr/bin/env python3
"""Puts landing/dash/ into HabitnodeEngine/dashboard.h so the device can serve it.

Run after every change in landing/dash/. With --check it only reports whether the
header is up to date.
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "HabitnodeEngine" / "dashboard.h"
FILES = [("DASHBOARD_HTML", "index.html"), ("DASHBOARD_JS", "app.js"), ("DASHBOARD_CSS", "styles.css")]

text = "// Made by tools/embed_dashboard.py. Edit landing/dash/ and run it again.\n#pragma once\n#include <Arduino.h>\n"
for name, file in FILES:
    body = (ROOT / "landing" / "dash" / file).read_text(encoding="utf-8")
    assert ')HNODE"' not in body
    text += f'\nconst char {name}[] PROGMEM = R"HNODE({body})HNODE";\n'

if "--check" in sys.argv:
    if not OUT.exists() or OUT.read_text(encoding="utf-8") != text:
        sys.exit("dashboard.h is out of date. Run: python3 tools/embed_dashboard.py")
    print("dashboard.h is up to date")
else:
    OUT.write_text(text, encoding="utf-8")
    print(f"Wrote {OUT.relative_to(ROOT)}")
