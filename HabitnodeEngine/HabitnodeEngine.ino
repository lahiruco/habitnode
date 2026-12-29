// HabitNode firmware. Board: ESP32-C3 with a 4x4 WS2812B matrix and 3 buttons.
// Libraries: FastLED and ArduinoJson 7. Everything else comes with the ESP32 core 4.
// Partition Scheme: Minimal SPIFFS (1.9MB APP with OTA). The default is too small.
// First start: join the Wi-Fi network "HabitNode-Setup". See README.md.
#include <WiFi.h>
#include <WebServer.h>
#include <DNSServer.h>
#include <ESPmDNS.h>
#include <HTTPClient.h>
#include <NetworkClientSecure.h>
#include <Preferences.h>
#include <atomic>
#include <time.h>
#include <sys/time.h>
#include <FastLED.h>
#include <ArduinoJson.h>
#include "HabitCore.h"
#include "dashboard.h"  // made from landing/dash/ by tools/embed_dashboard.py

// ---------- Hardware. Change these to match your wiring. ----------
#define LED_PIN      2
#define BUTTON_DONE  3  // each button connects its pin to GND
#define BUTTON_VIEW  4
#define BUTTON_LIGHT 5
#define LED_TYPE     WS2812B
#define COLOR_ORDER  GRB
#define MAX_MILLIAMPS 450  // keeps 16 LEDs inside what a USB port supplies

const char* HOSTNAME = "habitnode";  // http://habitnode.local
#ifndef CLOUD_URL
#define CLOUD_URL "https://habitnode.net"
#endif
const char* SETUP_NETWORK = "HabitNode-Setup";
const uint8_t LIGHT_LEVELS[] = {60, 140, 255};
const uint32_t SETUP_HOLD_MS = 5000;
const uint32_t WIFI_GIVE_UP_MS = 60000;
const uint32_t WIFI_RETRY_MS = 120000;
const uint32_t CLOUD_EVERY_MS = 20000;

// ---------- State ----------
hn::Plan plan;
hn::Plan incoming;  // a new plan is checked here before it replaces `plan`
hn::View view = hn::VIEW_GLOW;
uint8_t lightLevel = 1;
int16_t utcOffset = 330;  // minutes; +05:30 until the dashboard sends its own

CRGB leds[hn::LEDS];
hn::Rgb shown[hn::LEDS];
uint8_t gamma8[256];
bool flashing = false;
uint32_t flashedAt = 0;

Preferences store;
WebServer server(80);
DNSServer dns;
bool setupMode = false;
bool restartSoon = false;
uint32_t restartAt = 0;
bool everConnected = false;
uint32_t wifiStartedAt = 0;
String wifiName, wifiPassword, networkOptions;

// habitnode.net. The request runs in its own task, so the lights and buttons
// never wait for the network. The main loop owns everything else: it fills
// cloudRequest, sets SENDING, and reads cloudReply only after the task sets READY.
enum CloudStep : uint8_t { CLOUD_IDLE, CLOUD_SENDING, CLOUD_READY };
std::atomic<uint8_t> cloudStep{CLOUD_IDLE};
String cloudCode, cloudRequest, cloudAuth, cloudReply;
int cloudStatus = 0;            // HTTP status of the last answer; below 0 is a connection error
uint32_t cloudRev = 0;          // the plan version we last agreed on
bool cloudChanged = false;      // changed here since then
bool cloudChangedInFlight = false;
bool cloudIgnoreReply = false;  // the code changed while a request was out
uint32_t cloudNextAt = 0;
uint32_t cloudWait = CLOUD_EVERY_MS;

// ---------- Time ----------
bool timeKnown() { return time(nullptr) > 1700000000; }
int64_t localSeconds() { return (int64_t)time(nullptr) + utcOffset * 60; }
int minuteNow() { return (localSeconds() / 60) % hn::MINUTES_PER_DAY; }
int32_t dayNow() { return localSeconds() / 86400; }

// Call after every change made on the device, so habitnode.net hears about it.
void changedHere() {
  if (cloudCode.length() == 0) return;
  if (!cloudChanged) store.putBool("changed", true);
  cloudChanged = cloudChangedInFlight = true;
  cloudNextAt = millis() + 1000;
}

// ---------- Saved settings ----------
void planToJson(JsonObject out, bool forStorage) {
  JsonArray habits = out["habits"].to<JsonArray>();
  for (int i = 0; i < plan.habitCount; i++) {
    const hn::Habit& h = plan.habits[i];
    JsonObject o = habits.add<JsonObject>();
    char color[8];
    snprintf(color, sizeof(color), "#%02x%02x%02x", h.color.r, h.color.g, h.color.b);
    o["id"] = h.id;
    o["name"] = h.name;
    o["color"] = color;
    if (!forStorage) {
      o["days"] = h.days;
      o["planned"] = h.planned;
    }
  }
  JsonArray blocks = out["blocks"].to<JsonArray>();
  for (int i = 0; i < plan.blockCount; i++) {
    const hn::Block& b = plan.blocks[i];
    JsonObject o = blocks.add<JsonObject>();
    o["id"] = b.id;
    o["habit"] = b.habit;
    o["start"] = b.start;
    o["end"] = b.end;
    o["weekdays"] = b.weekdays;
    if (!forStorage) o["done"] = b.done;
  }
}

// Reads habits and blocks into `incoming`. Returns nullptr, or what is wrong.
const char* readPlan(JsonObjectConst in) {
  memset(&incoming, 0, sizeof(incoming));
  JsonArrayConst habits = in["habits"], blocks = in["blocks"];
  if (habits.isNull() || blocks.isNull()) return "habits and blocks are required";
  if (habits.size() > hn::MAX_HABITS) return "too many habits";
  if (blocks.size() > hn::MAX_BLOCKS) return "too many blocks";
  for (JsonObjectConst o : habits) {
    hn::Habit& h = incoming.habits[incoming.habitCount++];
    h.id = o["id"] | (uint8_t)0;  // out-of-range numbers become 0 and are refused
    const char* name = o["name"] | "";
    if (strlen(name) >= hn::NAME_BYTES) return "habit name is too long";
    strcpy(h.name, name);
    const char* color = o["color"] | "";
    unsigned r, g, b;
    if (strlen(color) != 7 || sscanf(color, "#%2x%2x%2x", &r, &g, &b) != 3) return "color must look like #2f6bff";
    h.color = {(uint8_t)r, (uint8_t)g, (uint8_t)b};
  }
  for (JsonObjectConst o : blocks) {
    hn::Block& b = incoming.blocks[incoming.blockCount++];
    b.id = o["id"] | (uint8_t)0;
    b.habit = o["habit"] | (uint8_t)0;
    b.start = o["start"] | (uint16_t)65535;
    b.end = o["end"] | (uint16_t)0;
    b.weekdays = o["weekdays"].isNull() ? 127 : o["weekdays"] | (uint8_t)0;
  }
  return hn::planError(incoming);
}

bool savePlan() {
  JsonDocument doc;
  planToJson(doc.to<JsonObject>(), true);
  String text;
  serializeJson(doc, text);
  bool ok = store.putBytes("plan", text.c_str(), text.length()) == text.length();
  store.putShort("utc", utcOffset);
  return ok;
}

void saveProgress() {
  JsonDocument doc;
  doc["day"] = plan.day;
  JsonObject days = doc["days"].to<JsonObject>();
  JsonObject planned = doc["planned"].to<JsonObject>();
  for (int i = 0; i < plan.habitCount; i++) {
    days[String(plan.habits[i].id)] = plan.habits[i].days;
    planned[String(plan.habits[i].id)] = plan.habits[i].planned;
  }
  JsonArray done = doc["done"].to<JsonArray>();
  for (int i = 0; i < plan.blockCount; i++) if (plan.blocks[i].done) done.add(plan.blocks[i].id);
  String text;
  serializeJson(doc, text);
  store.putBytes("progress", text.c_str(), text.length());
}

String readStored(const char* key) {
  size_t n = store.getBytesLength(key);
  if (n == 0) return "";
  std::unique_ptr<char[]> buffer(new char[n + 1]);
  store.getBytes(key, buffer.get(), n);
  buffer[n] = 0;
  return String(buffer.get());
}

void loadEverything() {
  utcOffset = store.getShort("utc", utcOffset);
  view = (hn::View)(store.getUChar("view", 0) % hn::VIEW_COUNT);
  lightLevel = store.getUChar("light", 1) % 3;
  wifiName = store.getString("ssid", "");
  wifiPassword = store.getString("pass", "");
  cloudCode = store.getString("code", "");
  cloudRev = store.getUInt("rev", 0);
  cloudChanged = store.getBool("changed", false);

  JsonDocument doc;
  bool ok = !deserializeJson(doc, readStored("plan")) && readPlan(doc.as<JsonObjectConst>()) == nullptr;
  if (!ok) {
    doc.clear();
    deserializeJson(doc, R"({"habits":[
      {"id":1,"name":"Drink water","color":"#3b82f6"},{"id":2,"name":"Clean room","color":"#22c55e"},
      {"id":3,"name":"Deep work","color":"#ef4444"},{"id":4,"name":"Workout","color":"#facc15"},
      {"id":5,"name":"Reading","color":"#a855f7"}],
      "blocks":[{"id":1,"habit":1,"start":390,"end":405},{"id":2,"habit":2,"start":480,"end":510,"weekdays":31},
      {"id":3,"habit":3,"start":540,"end":630,"weekdays":31},{"id":4,"habit":1,"start":780,"end":795},
      {"id":5,"habit":4,"start":1050,"end":1110,"weekdays":45},{"id":6,"habit":5,"start":1260,"end":1290}]})");
    readPlan(doc.as<JsonObjectConst>());
  }
  plan = incoming;

  doc.clear();
  if (deserializeJson(doc, readStored("progress"))) return;
  plan.day = doc["day"] | 0;
  for (int i = 0; i < plan.habitCount; i++) {
    plan.habits[i].days = doc["days"][String(plan.habits[i].id)] | 0u;
    plan.habits[i].planned = doc["planned"][String(plan.habits[i].id)] | 0u;
  }
  for (JsonVariantConst id : doc["done"].as<JsonArrayConst>()) {
    hn::Block* b = hn::findBlock(plan, id | 0);
    if (b) b->done = true;
  }
}

// ---------- Web API, used by the dashboard ----------
void sendJson(int code, const JsonDocument& doc) {
  String text;
  serializeJson(doc, text);
  server.sendHeader("Cache-Control", "no-store");
  server.send(code, "application/json", text);
}

void sendError(int code, const char* message) {
  JsonDocument doc;
  doc["error"] = message;
  sendJson(code, doc);
}

void sendState() {
  JsonDocument doc;
  doc["device"] = "habitnode";
  doc["timeKnown"] = timeKnown();
  doc["minute"] = timeKnown() ? minuteNow() : -1;
  doc["utcOffset"] = utcOffset;
  doc["address"] = WiFi.localIP().toString();
  doc["cloud"] = cloudCode.length() == 0 ? "off" : cloudStatus == 200 ? "on" : cloudStatus == 404 ? "wrong code" : cloudStatus == 0 ? "connecting" : "not reachable";
  doc["view"] = (int)view;
  doc["light"] = lightLevel;
  planToJson(doc.as<JsonObject>(), false);
  sendJson(200, doc);
}

// Requiring this content type stops other websites from posting to the device,
// because browsers ask first and the device never says yes.
bool readBody(JsonDocument& doc) {
  if (!server.header("Content-Type").startsWith("application/json")) {
    sendError(415, "send application/json");
    return false;
  }
  if (server.arg("plain").length() > 8192 || deserializeJson(doc, server.arg("plain"))) {
    sendError(400, "that is not valid JSON");
    return false;
  }
  return true;
}

void setOffset(JsonVariantConst v) {
  int offset = v | 9999;
  if (offset >= -720 && offset <= 840) utcOffset = offset;
}

void handleConfig() {
  JsonDocument doc;
  if (!readBody(doc)) return;
  const char* error = readPlan(doc.as<JsonObjectConst>());
  if (error) return sendError(400, error);
  setOffset(doc["utcOffset"]);
  hn::keepProgress(incoming, plan);
  plan = incoming;
  if (!savePlan()) return sendError(500, "the device could not save the plan");
  saveProgress();
  changedHere();
  sendState();
}

void handleDone() {
  JsonDocument doc;
  if (!readBody(doc)) return;
  hn::Block* b = hn::findBlock(plan, doc["block"] | 0);
  if (!b || !hn::isToday(plan, *b)) return sendError(404, "no such block today");
  b->done = doc["done"] | true;
  hn::refreshToday(plan);
  saveProgress();
  changedHere();
  sendState();
}

void handleView() {
  JsonDocument doc;
  if (!readBody(doc)) return;
  int v = doc["view"] | (int)view, l = doc["light"] | (int)lightLevel;
  if (v < 0 || v >= hn::VIEW_COUNT || l < 0 || l > 2) return sendError(400, "view and light must be 0, 1 or 2");
  view = (hn::View)v;
  lightLevel = l;
  store.putUChar("view", v);
  store.putUChar("light", l);
  changedHere();
  sendState();
}

// Lets the browser set the clock when the network blocks internet time.
void handleTime() {
  JsonDocument doc;
  if (!readBody(doc)) return;
  setOffset(doc["utcOffset"]);
  store.putShort("utc", utcOffset);
  int64_t epoch = doc["epoch"] | (int64_t)0;
  if (!timeKnown() && epoch > 1700000000) {
    timeval tv = {(time_t)epoch, 0};
    settimeofday(&tv, nullptr);
  }
  sendState();
}

// Connects this device to a plan on habitnode.net. An empty code disconnects it.
void handleCloud() {
  JsonDocument doc;
  if (!readBody(doc)) return;
  String code;
  for (const char* c = doc["code"] | ""; *c; c++)
    if (*c != '-' && *c != ' ') code += (char)tolower(*c);
  bool good = code.length() == 0 || code.length() == 25;
  for (char c : code) good = good && ((c >= 'a' && c <= 'z') || (c >= '2' && c <= '7'));
  if (!good) return sendError(400, "that code is not complete");
  cloudIgnoreReply = cloudStep != CLOUD_IDLE;
  cloudCode = code;
  cloudRev = 0;  // the plan on habitnode.net replaces the one here
  cloudChanged = cloudChangedInFlight = false;
  cloudStatus = 0;
  cloudNextAt = millis();
  store.putString("code", code);
  store.putUInt("rev", 0);
  store.putBool("changed", false);
  sendState();
}

// ---------- Sync with habitnode.net ----------
void cloudTask(void*) {
  while (true) {
    if (cloudStep == CLOUD_SENDING) {
      NetworkClientSecure tls;
      tls.useBuiltinCACertBundle();  // checks that this really is habitnode.net
      HTTPClient http;
      http.setConnectTimeout(8000);
      http.setTimeout(8000);
      if (http.begin(tls, CLOUD_URL "/api/plan/sync")) {
        http.addHeader("Content-Type", "application/json");
        http.addHeader("Authorization", cloudAuth);
        cloudStatus = http.POST(cloudRequest);
        cloudReply = cloudStatus == 200 ? http.getString() : String("");
        http.end();
      } else {
        cloudStatus = -1;
      }
      cloudStep = CLOUD_READY;
    }
    delay(50);
  }
}

void readCloudReply() {
  cloudRequest = "";
  uint32_t wait = CLOUD_EVERY_MS;
  JsonDocument doc;
  if (cloudStatus == 200 && !deserializeJson(doc, cloudReply)) {
    uint32_t rev = doc["rev"] | 0u;
    if (doc["accepted"] | false) {
      cloudRev = rev;
      cloudChanged = cloudChangedInFlight;
    } else if (cloudChangedInFlight) {
      // A button was pressed while we waited. Send that first; the next answer has everything.
    } else if (doc["habits"].isNull()) {
      cloudRev = rev;
    } else if (readPlan(doc.as<JsonObjectConst>()) == nullptr) {
      for (int i = 0; i < incoming.habitCount; i++) {
        incoming.habits[i].days = doc["habits"][i]["days"] | 0u;
        incoming.habits[i].planned = doc["habits"][i]["planned"] | 0u;
      }
      for (int i = 0; i < incoming.blockCount; i++) incoming.blocks[i].done = doc["blocks"][i]["done"] | false;
      incoming.day = doc["day"] | plan.day;
      plan = incoming;
      setOffset(doc["utcOffset"]);
      view = (hn::View)((doc["view"] | 0) % hn::VIEW_COUNT);
      lightLevel = (doc["light"] | 1) % 3;
      savePlan();
      saveProgress();
      store.putUChar("view", view);
      store.putUChar("light", lightLevel);
      cloudRev = rev;
      cloudChanged = false;
    }
    store.putUInt("rev", cloudRev);
    store.putBool("changed", cloudChanged);
    if (cloudChanged) wait = 1000;
    cloudWait = CLOUD_EVERY_MS;
  } else {
    // Wait longer after each failure, up to 5 minutes.
    wait = cloudWait;
    cloudWait = min(cloudWait * 2, (uint32_t)300000);
  }
  cloudReply = "";
  cloudNextAt = millis() + wait;
}

void keepCloud() {
  if (cloudStep == CLOUD_READY) {
    if (cloudIgnoreReply) cloudStatus = 0;
    else readCloudReply();
    cloudIgnoreReply = false;
    cloudStep = CLOUD_IDLE;
  }
  // Checking the site's certificate needs the right date.
  if (cloudStep != CLOUD_IDLE || cloudCode.length() == 0 || !timeKnown() || WiFi.status() != WL_CONNECTED) return;
  if ((int32_t)(millis() - cloudNextAt) < 0) return;
  JsonDocument doc;
  doc["rev"] = cloudRev;
  if (cloudChanged) {
    doc["changed"] = true;
    doc["day"] = plan.day;
    doc["utcOffset"] = utcOffset;
    doc["view"] = (int)view;
    doc["light"] = lightLevel;
    planToJson(doc.as<JsonObject>(), false);
  }
  serializeJson(doc, cloudRequest);
  cloudAuth = "Bearer " + cloudCode;
  cloudChangedInFlight = false;
  cloudStep = CLOUD_SENDING;
}

// ---------- Wi-Fi setup page ----------
String escapeHtml(const String& in) {
  String out;
  for (char c : in) {
    if (c == '&') out += "&amp;";
    else if (c == '<') out += "&lt;";
    else if (c == '>') out += "&gt;";
    else if (c == '"') out += "&quot;";
    else out += c;
  }
  return out;
}

void sendSetupPage(const char* message) {
  String page = F("<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'>"
    "<title>HabitNode Wi-Fi</title><style>body{font:17px system-ui;max-width:22rem;margin:3rem auto;padding:0 1rem}"
    "input,button{font:inherit;width:100%;box-sizing:border-box;padding:.7rem;margin:.3rem 0 1rem;border-radius:.6rem;border:1px solid #aaa}"
    "button{background:#2f6bff;color:#fff;border:0}</style><h1>Connect HabitNode</h1><p>");
  page += message;
  page += F("</p><form method=post action=/wifi><label>Wi-Fi name<input name=ssid list=n required maxlength=32></label><datalist id=n>");
  page += networkOptions;
  page += F("</datalist><label>Password<input name=pass type=password maxlength=63></label><button>Connect</button></form>");
  server.send(200, "text/html", page);
}

void handleWifi() {
  if (!setupMode) return sendError(403, "hold the light button for 5 seconds first");
  String name = server.arg("ssid"), pass = server.arg("pass");
  if (name.length() == 0 || name.length() > 32 || pass.length() > 63 || (pass.length() > 0 && pass.length() < 8))
    return sendSetupPage("Check the name. A password has 8 to 63 characters.");
  store.putString("ssid", name);
  store.putString("pass", pass);
  server.send(200, "text/html", F("<!doctype html><meta name=viewport content='width=device-width'><h1>Saved</h1>"
    "<p>HabitNode is restarting. Join your normal Wi-Fi, then open <b>http://habitnode.local</b>. "
    "If the corner light turns blue again, the password was wrong.</p>"));
  restartSoon = true;
  restartAt = millis() + 1500;
}

void startSetup() {
  if (setupMode) return;
  setupMode = true;
  WiFi.setAutoReconnect(false);
  WiFi.disconnect();
  WiFi.mode(WIFI_AP_STA);
  networkOptions = "";
  int n = WiFi.scanNetworks();
  for (int i = 0; i < n && i < 20; i++)
    networkOptions += "<option value=\"" + escapeHtml(WiFi.SSID(i)) + "\">";
  WiFi.scanDelete();
  WiFi.softAP(SETUP_NETWORK);
  dns.start(53, "*", WiFi.softAPIP());
  wifiStartedAt = millis();
  Serial.println("Setup: join HabitNode-Setup and open http://192.168.4.1");
}

void stopSetup() {
  dns.stop();
  WiFi.softAPdisconnect(true);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  setupMode = false;
}

void keepWifi() {
  if (setupMode) dns.processNextRequest();
  if (WiFi.status() == WL_CONNECTED) {
    if (!everConnected) {
      everConnected = true;
      Serial.printf("Connected. Open http://%s.local or http://%s\n", HOSTNAME, WiFi.localIP().toString().c_str());
      configTime(0, 0, "pool.ntp.org", "time.google.com");
      MDNS.begin(HOSTNAME);
      MDNS.addService("http", "tcp", 80);
      if (setupMode) stopSetup();
    }
    return;
  }
  uint32_t waited = millis() - wifiStartedAt;
  if (!setupMode && !everConnected && waited > WIFI_GIVE_UP_MS) startSetup();
  // A router that was off comes back: try again when nobody is using the setup page.
  if (setupMode && wifiName.length() && !everConnected && waited > WIFI_RETRY_MS && WiFi.softAPgetStationNum() == 0) {
    wifiStartedAt = millis();
    WiFi.begin(wifiName.c_str(), wifiPassword.c_str());
  }
}

// The dashboard files are stored compressed; every browser unpacks them.
void sendFile(const char* type, const uint8_t* data, size_t size) {
  server.sendHeader("Content-Encoding", "gzip");
  server.sendHeader("Cache-Control", "no-cache");
  server.send_P(200, type, (const char*)data, size);
}

void startServer() {
  static const char* wanted[] = {"Content-Type"};
  server.collectHeaders(wanted, 1);
  server.on("/", HTTP_GET, []() {
    if (setupMode) sendSetupPage("Choose your Wi-Fi network. HabitNode uses 2.4 GHz.");
    else sendFile("text/html; charset=utf-8", DASHBOARD_HTML, sizeof(DASHBOARD_HTML));
  });
  server.on("/app.js", HTTP_GET, []() { sendFile("text/javascript; charset=utf-8", DASHBOARD_JS, sizeof(DASHBOARD_JS)); });
  server.on("/rules.js", HTTP_GET, []() { sendFile("text/javascript; charset=utf-8", DASHBOARD_RULES, sizeof(DASHBOARD_RULES)); });
  server.on("/styles.css", HTTP_GET, []() { sendFile("text/css; charset=utf-8", DASHBOARD_CSS, sizeof(DASHBOARD_CSS)); });
  server.on("/api/state", HTTP_GET, sendState);
  server.on("/api/config", HTTP_POST, handleConfig);
  server.on("/api/done", HTTP_POST, handleDone);
  server.on("/api/view", HTTP_POST, handleView);
  server.on("/api/time", HTTP_POST, handleTime);
  server.on("/api/cloud", HTTP_POST, handleCloud);
  server.on("/wifi", HTTP_POST, handleWifi);
  server.onNotFound([]() {
    if (!setupMode) return sendError(404, "not found");
    server.sendHeader("Location", "http://192.168.4.1/");  // makes phones open the setup page
    server.send(302, "text/plain", "");
  });
  server.begin();
}

// ---------- Buttons ----------
struct Button {
  uint8_t pin;
  bool raw;          // what the pin said last time
  bool down;         // what it has said for 25 ms, so contact bounce is ignored
  bool held;
  uint32_t rawSince, downSince;
};
Button buttons[] = {{BUTTON_DONE}, {BUTTON_VIEW}, {BUTTON_LIGHT}};

void flash() {
  flashing = true;
  flashedAt = millis();
}

void pressed(uint8_t pin) {
  if (pin == BUTTON_DONE) {
    if (timeKnown() && hn::pressDone(plan, minuteNow())) {
      saveProgress();
      changedHere();
      flash();
    }
  } else if (pin == BUTTON_VIEW) {
    view = (hn::View)((view + 1) % hn::VIEW_COUNT);
    store.putUChar("view", view);
    changedHere();
  } else {
    lightLevel = (lightLevel + 1) % 3;
    store.putUChar("light", lightLevel);
    changedHere();
    flash();
  }
}

void readButtons() {
  uint32_t now = millis();
  for (Button& b : buttons) {
    bool raw = digitalRead(b.pin) == LOW;
    if (raw != b.raw) {
      b.raw = raw;
      b.rawSince = now;
    }
    if (b.down != b.raw && now - b.rawSince >= 25) {
      b.down = b.raw;
      if (b.down) b.downSince = now;
      else if (!b.held) pressed(b.pin);
      b.held = false;
    }
    if (b.down && !b.held && b.pin == BUTTON_LIGHT && now - b.downSince > SETUP_HOLD_MS) {
      b.held = true;
      everConnected = false;
      startSetup();
    }
  }
}

// ---------- Lights ----------
uint8_t toward(uint8_t from, uint8_t to) {
  if (from == to) return to;
  int step = 1 + abs((int)to - from) / 16;
  return from < to ? from + step : from - step;
}

void drawLights() {
  hn::Rgb target[hn::LEDS] = {};
  if (timeKnown()) hn::render(plan, minuteNow(), view, target);

  uint8_t breath = beatsin8(15, 225, 255);
  for (int i = 0; i < hn::LEDS; i++) {
    shown[i] = {toward(shown[i].r, target[i].r), toward(shown[i].g, target[i].g), toward(shown[i].b, target[i].b)};
    hn::Rgb c = hn::scale(shown[i], breath);
    leds[i] = CRGB(gamma8[c.r], gamma8[c.g], gamma8[c.b]);
  }
  // Corner light: blue while waiting for Wi-Fi setup, amber while waiting for the time.
  uint8_t pulse = beatsin8(40, 10, 90);
  if (setupMode) leds[0] = CRGB(0, 0, pulse);
  else if (!timeKnown()) leds[0] = CRGB(pulse, pulse / 3, 0);
  if (millis() - flashedAt > 180) flashing = false;
  if (flashing) fill_solid(leds, hn::LEDS, CRGB(90, 90, 90));

  FastLED.setBrightness(LIGHT_LEVELS[lightLevel]);
  FastLED.show();
}

// ---------- Arduino ----------
void setup() {
  Serial.begin(115200);
  for (int i = 0; i < 256; i++) gamma8[i] = powf(i / 255.0f, 2.8f) * 255.0f + 0.5f;
  FastLED.addLeds<LED_TYPE, LED_PIN, COLOR_ORDER>(leds, hn::LEDS).setCorrection(TypicalLEDStrip);
  FastLED.setMaxPowerInVoltsAndMilliamps(5, MAX_MILLIAMPS);
  FastLED.clear(true);
  for (Button& b : buttons) pinMode(b.pin, INPUT_PULLUP);

  store.begin("habitnode", false);
  loadEverything();

  WiFi.persistent(false);
  WiFi.setHostname(HOSTNAME);
  WiFi.mode(WIFI_STA);
  wifiStartedAt = millis();
  if (wifiName.length()) WiFi.begin(wifiName.c_str(), wifiPassword.c_str());
  else startSetup();
  startServer();
  xTaskCreate(cloudTask, "cloud", 12288, nullptr, 1, nullptr);
}

void loop() {
  keepWifi();
  server.handleClient();
  readButtons();
  if (timeKnown() && hn::rollToDay(plan, dayNow())) saveProgress();
  keepCloud();
  EVERY_N_MILLISECONDS(20) { drawLights(); }
  if (restartSoon && (int32_t)(millis() - restartAt) > 0) ESP.restart();
  delay(1);
}
