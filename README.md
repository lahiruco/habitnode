# HabitNode

A small desk light that glows with the habit you planned for right now. 4x4 LEDs, 3 buttons, and a web dashboard.

| Folder | What it is |
| --- | --- |
| `HabitnodeEngine/` | Firmware for the ESP32-C3 |
| `landing/` | The website, habitnode.net |
| `landing/dash/` | The dashboard. The website shows it at `/dash` as a preview, and the device serves the same files |
| `worker/` | Saves waitlist emails |
| `tests/` | Tests, and a simulator that runs the firmware on a computer |

## Put the firmware on a device

1. In the Arduino IDE, install the **esp32** boards by Espressif, and the libraries **FastLED** and **ArduinoJson** (version 7).
2. Open `HabitnodeEngine/HabitnodeEngine.ino`. Check the pins at the top against your wiring: LEDs on GPIO 2, and buttons from GPIO 3, 4 and 5 to GND. The button pins are a suggestion, because the hardware is not final.
3. Choose the board **ESP32C3 Dev Module** and upload. The firmware fills 97% of the default program space. If you add to it, choose Partition Scheme > Huge APP.
4. The corner light pulses blue. Join the Wi-Fi network **HabitNode-Setup** and choose your 2.4 GHz Wi-Fi.
5. Open <http://habitnode.local>. If it does not open, use the address that the Serial Monitor prints.

## Buttons

| Button | Press | Hold for 5 seconds |
| --- | --- | --- |
| Done (GPIO 3) | Marks the current block done, or undoes it. Between blocks, marks the one that just ended | |
| View (GPIO 4) | Full glow, progress fill, one LED per day | |
| Light (GPIO 5) | Changes brightness | Opens Wi-Fi setup |

A habit counts as kept for the day when all of its blocks are done.

A pulsing amber corner light means that the device does not know the time yet. It gets it from the internet, or from the dashboard when you open it.

Anyone on the same Wi-Fi can open the dashboard and change the plan. The setup network has no password, so use it only when you set up the device.

## Change the dashboard

Edit the files in `landing/dash/`, then run `python3 tools/embed_dashboard.py` to put them in the firmware.

## Tests

```sh
git clone --depth 1 https://github.com/bblanchon/ArduinoJson /tmp/ArduinoJson
g++ -std=c++17 tests/core_test.cpp -o /tmp/core_test && /tmp/core_test
g++ -std=gnu++17 -Itests/sim -I/tmp/ArduinoJson/src tests/sim/main.cpp -o /tmp/habitnode-sim
npm install --no-save playwright && npx playwright install chromium
node tests/dashboard.test.mjs
node tests/device.test.mjs
python3 tools/embed_dashboard.py --check
```

**Try it without a device:** run `/tmp/habitnode-sim` and open <http://127.0.0.1:8080>. The simulator is for Linux and macOS.

## Website

Cloudflare publishes every push to `main` using `wrangler.jsonc`. Waitlist emails are in the Cloudflare dashboard under Storage & databases > Workers KV, in the namespace for `WAITLIST`.
