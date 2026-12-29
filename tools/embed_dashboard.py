#!/usr/bin/env python3
"""Puts landing/dash/ into HabitnodeEngine/dashboard.h, compressed, so the device can serve it.

Run after every change in landing/dash/. With --check it only reports whether
the header is up to date.
"""
import gzip
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "HabitnodeEngine" / "dashboard.h"
FILES = {"DASHBOARD_HTML": "index.html", "DASHBOARD_JS": "app.js", "DASHBOARD_RULES": "rules.js", "DASHBOARD_CSS": "styles.css"}
source = {name: (ROOT / "landing" / "dash" / file).read_bytes() for name, file in FILES.items()}

if "--check" in sys.argv:
    # Compares the unpacked files, because zlib versions compress differently.
    found = re.findall(r"uint8_t (\w+)\[\] PROGMEM = \{([^}]*)\}", OUT.read_text()) if OUT.exists() else []
    if {n: gzip.decompress(bytes(int(x) for x in b.split(",") if x.strip())) for n, b in found} != source:
        sys.exit("dashboard.h is out of date. Run: python3 tools/embed_dashboard.py")
    print("dashboard.h is up to date")
else:
    text = "// Made by tools/embed_dashboard.py. Edit landing/dash/ and run it again.\n#pragma once\n#include <Arduino.h>\n"
    for name, body in source.items():
        data = gzip.compress(body, 9, mtime=0)
        rows = (",".join(map(str, data[i:i + 32])) for i in range(0, len(data), 32))
        text += f"\nconst uint8_t {name}[] PROGMEM = {{\n" + ",\n".join(rows) + "};\n"
        print(f"{FILES[name]}: {len(body)} bytes, {len(data)} compressed")
    OUT.write_text(text)
