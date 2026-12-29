// Runs the real firmware on a computer: see README.md, "Try it without a device".
#include "Arduino.h"
#define ARDUINOJSON_ENABLE_ARDUINO_STRING 1
#define ARDUINOJSON_ENABLE_STD_STRING 0
#include "../../HabitnodeEngine/HabitnodeEngine.ino"
int main() {
  setvbuf(stdout, nullptr, _IOLBF, 0);
  setup();
  while (true) loop();
}
