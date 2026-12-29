// Just enough of the Arduino and ESP32 libraries to run HabitnodeEngine.ino on
// a computer. Real: HTTP, JSON, plan rules, light math. Pretend: Wi-Fi, buttons,
// flash memory (kept in RAM) and the LEDs (read them at /sim/leds).
#pragma once
#include <arpa/inet.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <map>
#include <memory>
#include <string>
#include <vector>

struct String : std::string {
  using std::string::string;
  String() {}
  String(const std::string& s) : std::string(s) {}
  explicit String(int n) : std::string(std::to_string(n)) {}
  String& operator=(const char* s) { assign(s ? s : ""); return *this; }
  bool concat(const char* s) { append(s); return true; }
  bool startsWith(const char* p) const { return rfind(p, 0) == 0; }

 private:
  using const_iterator = void;  // or ArduinoJson takes it for a standard container
};
#define F(x) x
#define PROGMEM
#define INPUT_PULLUP 0
#define LOW 0
#define HIGH 1

inline uint32_t millis() {
  using namespace std::chrono;
  static auto t0 = steady_clock::now();
  return duration_cast<milliseconds>(steady_clock::now() - t0).count();
}
inline void delay(int ms) { usleep(ms * 1000); }
inline std::map<int, uint32_t> pressedUntil;
inline int digitalRead(int pin) { return millis() < pressedUntil[pin] ? LOW : HIGH; }
inline void pinMode(int, int) {}
inline void configTime(long, int, const char*, const char*) {}
struct { void begin(int) {} void println(const char* s) { puts(s); } template <class... A> void printf(const char* f, A... a) { ::printf(f, a...); } } Serial;
struct { void restart() { puts("restart"); exit(0); } } ESP;

struct Preferences {
  std::map<std::string, std::string> data;
  void begin(const char*, bool) {}
  size_t putBytes(const char* k, const void* v, size_t n) { data[k] = std::string((const char*)v, n); return n; }
  size_t getBytesLength(const char* k) { return data.count(k) ? data[k].size() : 0; }
  size_t getBytes(const char* k, void* out, size_t n) { memcpy(out, data[k].data(), n); return n; }
  void putString(const char* k, const String& v) { data[k] = v; }
  String getString(const char* k, const char* d) { return data.count(k) ? String(data[k]) : String(d); }
  void putShort(const char* k, int v) { data[k] = std::to_string(v); }
  int getShort(const char* k, int d) { return data.count(k) ? atoi(data[k].c_str()) : d; }
  void putUChar(const char* k, int v) { putShort(k, v); }
  int getUChar(const char* k, int d) { return getShort(k, d); }
};

struct IP { String toString() { return "127.0.0.1"; } };
enum { WIFI_STA, WIFI_AP_STA, WL_CONNECTED, WL_DISCONNECTED };
struct {
  bool on = getenv("SIM_NO_WIFI") == nullptr;
  int status() { return on ? WL_CONNECTED : WL_DISCONNECTED; }
  void begin(const char*, const char*) {}
  void disconnect() {}
  void mode(int) {}
  void persistent(bool) {}
  void setHostname(const char*) {}
  void setAutoReconnect(bool) {}
  int scanNetworks() { return 1; }
  void scanDelete() {}
  String SSID(int) { return "Home \"5\" <b>"; }
  void softAP(const char*) {}
  void softAPdisconnect(bool) {}
  int softAPgetStationNum() { return 0; }
  IP softAPIP() { return {}; }
  IP localIP() { return {}; }
} WiFi;
struct { void begin(const char*) {} void addService(const char*, const char*, int) {} } MDNS;
struct DNSServer { void start(int, const char*, IP) {} void stop() {} void processNextRequest() {} };

struct CRGB {
  uint8_t r = 0, g = 0, b = 0;
  CRGB() {}
  CRGB(int r, int g, int b) : r(r), g(g), b(b) {}
};
enum { WS2812B, GRB, TypicalLEDStrip };
inline CRGB* simLeds;
struct {
  auto& setCorrection(int) { return *this; }
  template <int, int, int> auto& addLeds(CRGB* l, int) { simLeds = l; return *this; }
  void setMaxPowerInVoltsAndMilliamps(int, int) {}
  void clear(bool) {}
  void setBrightness(int) {}
  void show() {}
} FastLED;
inline void fill_solid(CRGB* l, int n, CRGB c) { for (int i = 0; i < n; i++) l[i] = c; }
inline uint8_t beatsin8(int, int, int high) { return high; }
#define EVERY_N_MILLISECONDS(n) static uint32_t lastRun = 0; if (millis() - lastRun >= n && (lastRun = millis(), true))

enum { HTTP_GET, HTTP_POST };
struct WebServer {
  int fd = -1, client = -1;
  std::map<std::string, std::function<void()>> routes;
  std::function<void()> missing;
  String contentType, body, extra;
  WebServer(int) {}
  void collectHeaders(const char**, int) {}
  void on(const char* path, int method, std::function<void()> f) { routes[(method == HTTP_GET ? "GET " : "POST ") + std::string(path)] = f; }
  void onNotFound(std::function<void()> f) { missing = f; }
  void begin() {
    fd = socket(AF_INET, SOCK_STREAM, 0);
    int yes = 1;
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));
    sockaddr_in a{};
    a.sin_family = AF_INET;
    a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    a.sin_port = htons(getenv("SIM_PORT") ? atoi(getenv("SIM_PORT")) : 8080);
    if (bind(fd, (sockaddr*)&a, sizeof(a)) || listen(fd, 8)) { perror("bind"); exit(1); }
  }
  String header(const char*) { return contentType; }
  String arg(const char* name) {
    if (!strcmp(name, "plain")) return body;
    std::string key = std::string(name) + "=", all = "&" + body;
    size_t at = all.find("&" + key);
    if (at == std::string::npos) return "";
    at += key.size() + 1;
    return String(all.substr(at, all.find('&', at) - at));
  }
  void sendHeader(const char* k, const char* v) { extra += std::string(k) + ": " + v + "\r\n"; }
  void send(int code, const char* type, const std::string& text) {
    std::string out = "HTTP/1.1 " + std::to_string(code) + " x\r\nContent-Type: " + type + "\r\nContent-Length: " +
                      std::to_string(text.size()) + "\r\nConnection: close\r\n" + extra + "\r\n" + text;
    extra.clear();
    for (size_t sent = 0; sent < out.size();) {
      ssize_t n = ::send(client, out.data() + sent, out.size() - sent, MSG_NOSIGNAL);
      if (n <= 0) break;
      sent += n;
    }
  }
  void send_P(int code, const char* type, const char* text) { send(code, type, text); }
  void simRequest(const std::string& path) {
    int pin = 0, ms = 0;
    if (sscanf(path.c_str(), "/sim/press/%d/%d", &pin, &ms) == 2) { pressedUntil[pin] = millis() + ms; return send(200, "text/plain", "ok"); }
    std::string t = "[";
    for (int i = 0; i < 16; i++) t += (i ? ",[" : "[") + std::to_string(simLeds[i].r) + "," + std::to_string(simLeds[i].g) + "," + std::to_string(simLeds[i].b) + "]";
    send(200, "application/json", t + "]");
  }
  void handleClient() {
    pollfd p{fd, POLLIN, 0};
    if (poll(&p, 1, 0) <= 0) return;
    client = accept(fd, nullptr, nullptr);
    timeval limit{0, 300000};  // browsers open spare connections and send nothing
    setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, &limit, sizeof(limit));
    std::string in;
    char buf[4096];
    size_t head = std::string::npos, need = 0;
    while (head == std::string::npos || in.size() < head + 4 + need) {
      ssize_t n = recv(client, buf, sizeof(buf), 0);
      if (n <= 0) { close(client); return; }
      in.append(buf, n);
      if (head == std::string::npos && (head = in.find("\r\n\r\n")) != std::string::npos) {
        contentType.clear();
        std::string low = in.substr(0, head);
        for (char& c : low) c = tolower(c);
        size_t at = low.find("\r\ncontent-length:");
        if (at != std::string::npos) need = atoi(low.c_str() + at + 17);
        at = low.find("\r\ncontent-type: ");
        if (at != std::string::npos) contentType = String(low.substr(at + 16, low.find("\r\n", at + 2) - at - 16));
      }
    }
    body = String(in.substr(head + 4));
    std::string route = in.substr(0, in.find(' ', in.find(' ') + 1));
    if (route.rfind("GET /sim/", 0) == 0) simRequest(route.substr(4));
    else if (routes.count(route)) routes[route]();
    else missing();
    close(client);
  }
};
