# HabitNode

A small desk light that glows with the habit you planned for right now. 4x4 LEDs, 3 buttons, and a web dashboard.

| Folder | What it is |
| --- | --- |
| `HabitnodeEngine/` | Firmware for the ESP32-C3 |
| `landing/` | The website, habitnode.net |
| `landing/dash/` | The dashboard, habitnode.net/dash. The device serves the same files at `http://habitnode.local` |
| `worker/` | The back end: plans, device sync, AI coach, waitlist |
| `tests/` | Tests, and a simulator that runs the firmware on a computer |

## How it fits together

A plan is kept online under a secret 25-letter code. A browser that knows the code can open the plan, and so can a device. There are no emails or passwords, so a lost code cannot be recovered.

The device asks habitnode.net for news every 20 seconds and sends its own changes about a second after they happen. Without internet it keeps working with its saved plan. If both sides changed at once, the plan from habitnode.net stays and anything marked done on the device is added to it.

The rules of a plan are in `landing/dash/rules.js` (dashboard and back end) and `HabitnodeEngine/HabitCore.h` (device). Change both together.

## Put the firmware on a device

1. In the Arduino IDE, install the **esp32** boards by Espressif (version 4), and the libraries **FastLED** and **ArduinoJson** (version 7).
2. Open `HabitnodeEngine/HabitnodeEngine.ino`. Check the pins at the top against your wiring: LEDs on GPIO 2, and buttons from GPIO 3, 4 and 5 to GND. The button pins are a suggestion, because the hardware is not final.
3. Choose the board **ESP32C3 Dev Module** and **Partition Scheme > Minimal SPIFFS (1.9MB APP with OTA)**. The default partition is too small. Then upload.
4. The corner light pulses blue. Join the Wi-Fi network **HabitNode-Setup** and choose your 2.4 GHz Wi-Fi.
5. On habitnode.net/dash, open **Devices** and use **Connect this plan to my device**. Your computer must be on the same Wi-Fi. If `habitnode.local` does not open, use the address that the Serial Monitor prints, and paste the plan code there.

## Buttons

| Button | Press | Hold for 5 seconds |
| --- | --- | --- |
| Done (GPIO 3) | Marks the current block done, or undoes it. Between blocks, marks the one that just ended | |
| View (GPIO 4) | Full glow, progress fill, one LED per day | |
| Light (GPIO 5) | Changes brightness | Opens Wi-Fi setup |

A habit counts as kept for the day when all of its blocks that day are done.

A pulsing amber corner light means that the device does not know the time yet. It gets it from the internet, or from the dashboard on `habitnode.local` when you open it.

Anyone on the same Wi-Fi can open the device's dashboard and change the plan. The setup network has no password, so use it only when you set up the device.

## Change the dashboard

Edit the files in `landing/dash/`, then run `python3 tools/embed_dashboard.py` to put them in the firmware.

## Tests

```sh
git clone --depth 1 https://github.com/bblanchon/ArduinoJson /tmp/ArduinoJson
g++ -std=c++17 tests/core_test.cpp -o /tmp/core_test && /tmp/core_test
g++ -std=gnu++17 -pthread -DCLOUD_URL='"http://127.0.0.1:8300"' -Itests/sim -I/tmp/ArduinoJson/src tests/sim/main.cpp -o /tmp/habitnode-sim
npm install --no-save wrangler playwright && npx playwright install chromium
node tests/rules.test.mjs
node tests/together.test.mjs
python3 tools/embed_dashboard.py --check
```

**Try the device without hardware:** run `/tmp/habitnode-sim` and open <http://127.0.0.1:8080>. The simulator is for Linux and macOS.

## Hosting

Cloudflare publishes every push to `main` using `wrangler.jsonc`. Waitlist emails are in the Cloudflare dashboard under Storage & databases > Workers KV, in the namespace for `WAITLIST`.

Cloudflare's free plan allows 100,000 Worker requests a day. One device makes about 4,300, and an open dashboard about 360 an hour. The AI coach is limited to 10 questions a day for each plan and 100 a day in total, to stay inside the free Workers AI allowance.
