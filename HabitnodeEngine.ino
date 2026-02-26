#include <WiFi.h>
#include <time.h>
#include <FastLED.h>

// -------------------------------------------------------------------
// WiFi & Time Configuration
// -------------------------------------------------------------------
const char* ssid       = "YOUR_WIFI_SSID";
const char* password   = "YOUR_WIFI_PASSWORD";

// Local time zone offset: +05:30 -> 19800 seconds
// NTP Sync happens automatically in the ESP32 framework roughly every hour
const long  gmtOffset_sec = 19800;
const int   daylightOffset_sec = 0;
const char* ntpServer = "pool.ntp.org";

// -------------------------------------------------------------------
// Hardware Matrix Settings
// Board: ESP32-C3 | Hardware: 4x4 WS2812B Board 
// -------------------------------------------------------------------
#define LED_PIN     2
#define NUM_LEDS    16
#define BRIGHTNESS  255
#define LED_TYPE    WS2812B
#define COLOR_ORDER GRB

CRGB leds[NUM_LEDS];

// -------------------------------------------------------------------
// Data Models Engine
// -------------------------------------------------------------------
struct Habit {
  String Name;
  uint8_t R;
  uint8_t G;
  uint8_t B;
  uint8_t Progress; // 0-100
};

struct TimeBlock {
  int StartHour; // 0-23
  int EndHour;   // 0-23
  int HabitIndex;
};

// -------------------------------------------------------------------
// Habit State Configurations
// Modify these variables to change your desired interactions later!
// -------------------------------------------------------------------
Habit habits[] = {
  {"Deep Work", 0, 150, 255,   80}, // Blue, 80% progress
  {"Exercise", 255, 50, 0,     40}, // Orange/Red, 40%
  {"Reading", 100, 0, 200,     60}, // Purple, 60%
  {"Meditation", 0, 255, 100,  100} // Green, 100%
};

TimeBlock schedule[] = {
  {8, 12, 0},  // 08:00 to 12:00 -> Deep Work
  {17, 18, 1}, // 17:00 to 18:00 -> Exercise
  {20, 21, 2}, // 20:00 to 21:00 -> Reading
  {21, 23, 3}  // 21:00 to 23:00 -> Meditation
};

const int numTimeBlocks = sizeof(schedule) / sizeof(TimeBlock);

// -------------------------------------------------------------------
// Operational Variables
// -------------------------------------------------------------------
CRGB currentActualColor = CRGB::Black;
CRGB currentTargetColor = CRGB::Black;
unsigned long lastDebugPrintTime = 0;

// Gamma correction for perceptual brightness scaling. Ensures math operations 
// map correctly to what the human eye perceives.
const uint8_t PROGMEM gamma8[] = {
    0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,
    0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  1,  1,  1,  1,
    1,  1,  1,  1,  1,  1,  1,  1,  1,  2,  2,  2,  2,  2,  2,  2,
    2,  3,  3,  3,  3,  3,  3,  3,  4,  4,  4,  4,  4,  5,  5,  5,
    5,  6,  6,  6,  6,  7,  7,  7,  7,  8,  8,  8,  9,  9,  9, 10,
   10, 10, 11, 11, 11, 12, 12, 13, 13, 13, 14, 14, 15, 15, 16, 16,
   17, 17, 18, 18, 19, 19, 20, 20, 21, 21, 22, 22, 23, 24, 24, 25,
   25, 26, 27, 27, 28, 29, 29, 30, 31, 32, 32, 33, 34, 35, 35, 36,
   37, 38, 39, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 50,
   51, 52, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 66, 67, 68,
   69, 70, 72, 73, 74, 75, 77, 78, 79, 81, 82, 83, 85, 86, 87, 89,
   90, 92, 93, 95, 96, 98, 99,101,102,104,105,107,109,110,112,114,
  115,117,119,120,122,124,126,127,129,131,133,135,137,138,140,142,
  144,146,148,150,152,154,156,158,160,162,164,167,169,171,173,175,
  177,180,182,184,186,189,191,193,196,198,200,203,205,208,210,213,
  215,218,220,223,225,228,231,233,236,239,241,244,247,249,252,255
};

void syncTime() {
  Serial.print("Waiting for NTP time sync");
  struct tm timeinfo;
  while (!getLocalTime(&timeinfo)) {
    Serial.print(".");
    delay(1000);
  }
  Serial.println("\nTime synchronized successfully!");
}

void setup() {
  Serial.begin(115200);
  delay(1000); // Allow serial peripheral output stable time

  // Build connection to matrix LEDs
  // Using FastLED for seamless transition math and breathe mechanics
  FastLED.addLeds<LED_TYPE, LED_PIN, COLOR_ORDER>(leds, NUM_LEDS).setCorrection(TypicalLEDStrip);
  FastLED.setBrightness(BRIGHTNESS);
  FastLED.clear();
  
  // Set history placeholders to dim static colors
  for (int i = 1; i < NUM_LEDS; i++) {
    leds[i] = CRGB(4, 4, 4);  // Dim white backdrop
  }
  FastLED.show();

  // Connect to WiFi
  Serial.printf("\nConnecting to %s", ssid);
  WiFi.begin(ssid, password);
  while (WiFi.status() != WL_CONNECTED) {
    delay(500);
    Serial.print(".");
  }
  Serial.println("\nWiFi Connected!");

  // Call config time API. Under ESP-IDF, SNTP hooks automatically keep 
  // time updated internally roughly every hour once booted.
  configTime(gmtOffset_sec, daylightOffset_sec, ntpServer);
  syncTime();
}

void loop() {
  struct tm timeinfo;
  if (!getLocalTime(&timeinfo)) {
    Serial.println("Warning: Time skew or desync. Retrying...");
    delay(2000); 
    return;
  }

  int currentHour = timeinfo.tm_hour;

  // 1. Logic Loop: Determine active habit state
  int newActiveHabitIndex = -1;
  for (int i = 0; i < numTimeBlocks; i++) {
    if (currentHour >= schedule[i].StartHour && currentHour < schedule[i].EndHour) {
      newActiveHabitIndex = schedule[i].HabitIndex;
      break;
    }
  }

  Habit* activeHabit = nullptr;
  if (newActiveHabitIndex != -1) {
    activeHabit = &habits[newActiveHabitIndex];

    // Scale intensity explicitly using progress (Linear mapping component)
    float pct = activeHabit->Progress / 100.0;
    
    // Establishing Target base
    uint8_t targetR = activeHabit->R * pct;
    uint8_t targetG = activeHabit->G * pct;
    uint8_t targetB = activeHabit->B * pct;
    
    currentTargetColor = CRGB(targetR, targetG, targetB);
  } else {
    // If no block matches, sleep/turn off focus LED
    currentTargetColor = CRGB::Black;
  }

  // Debug Print: Check active time and habits (Every 10 seconds locally to avoid spam)
  if (millis() - lastDebugPrintTime > 10000) {
    char timeString[6];
    strftime(timeString, sizeof(timeString), "%H:%M", &timeinfo);
    
    if (activeHabit != nullptr) {
      Serial.printf("Current Time: %s | Active Habit: %s | Progress: %d%%\n", 
                    timeString, activeHabit->Name.c_str(), activeHabit->Progress);
    } else {
      Serial.printf("Current Time: %s | Active Habit: None | Progress: N/A\n", timeString);
    }
    lastDebugPrintTime = millis();
  }

  // 2. Visual Engine component 1: Smooth shift
  // Approaches target color by 1 unit progressively avoiding hard bumps or flickering
  EVERY_N_MILLISECONDS(20) {
    if (currentActualColor.r < currentTargetColor.r) currentActualColor.r++;
    if (currentActualColor.r > currentTargetColor.r) currentActualColor.r--;
    
    if (currentActualColor.g < currentTargetColor.g) currentActualColor.g++;
    if (currentActualColor.g > currentTargetColor.g) currentActualColor.g--;
    
    if (currentActualColor.b < currentTargetColor.b) currentActualColor.b++;
    if (currentActualColor.b > currentTargetColor.b) currentActualColor.b--;
  }

  // 3. Visual Engine component 2: Breathe Oscillation
  // Subtly pulsate between 230(90%) and 255(100%) multiplier 15 beats per minute
  uint8_t breathMultiplier = beatsin8(15, 230, 255); 

  // 4. Visual Engine component 3: Gamma correction for aesthetic mapping
  // Formula calculation prevents washing out colors while applying the bounce effect
  uint8_t finalR = pgm_read_byte(&gamma8[(currentActualColor.r * breathMultiplier) / 255]);
  uint8_t finalG = pgm_read_byte(&gamma8[(currentActualColor.g * breathMultiplier) / 255]);
  uint8_t finalB = pgm_read_byte(&gamma8[(currentActualColor.b * breathMultiplier) / 255]);

  leds[0] = CRGB(finalR, finalG, finalB);

  // Preserve matrix dim history constants
  for (int i = 1; i < NUM_LEDS; i++) {
    leds[i] = CRGB(4, 4, 4); // Keep them dim static white
  }

  FastLED.show();
  
  // A small delay to keep ESP task watchdog happy
  delay(1);
}
