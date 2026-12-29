// The rules of HabitNode, with no Arduino code in them, so tests/core_test.cpp
// can run them on a computer. HabitnodeEngine.ino connects them to the hardware.
#pragma once
#include <stdint.h>
#include <string.h>

namespace hn {

const int LEDS = 16;
const int MAX_HABITS = 12;
const int MAX_BLOCKS = 40;
const int NAME_BYTES = 73;  // 72 bytes of UTF-8 and the end marker
const int MINUTES_PER_DAY = 1440;

struct Rgb { uint8_t r, g, b; };

struct Habit {
  uint8_t id;            // 1-255, never changes when habits are reordered
  char name[NAME_BYTES];
  Rgb color;
  uint32_t days;         // bit 0 = today, bit 1 = yesterday; set when the habit was kept
  uint32_t planned;      // the same days; set when the habit had a block
};

struct Block {
  uint8_t id;            // 1-255
  uint8_t habit;         // Habit.id
  uint16_t start, end;   // minutes after midnight; end can be 1440
  uint8_t weekdays;      // bit 0 = Monday ... bit 6 = Sunday
  bool done;             // finished today
};

enum View : uint8_t { VIEW_GLOW = 0, VIEW_PROGRESS = 1, VIEW_DAYS = 2, VIEW_COUNT = 3 };

struct Plan {
  Habit habits[MAX_HABITS];
  uint8_t habitCount;
  Block blocks[MAX_BLOCKS];
  uint8_t blockCount;
  int32_t day;           // local days since 1970 that `done` and `days` belong to; 0 = never set
};

inline Habit* findHabit(Plan& p, uint8_t id) {
  for (int i = 0; i < p.habitCount; i++) if (p.habits[i].id == id) return &p.habits[i];
  return nullptr;
}

inline Block* findBlock(Plan& p, uint8_t id) {
  for (int i = 0; i < p.blockCount; i++) if (p.blocks[i].id == id) return &p.blocks[i];
  return nullptr;
}

// 0 = Monday. 1 January 1970 was a Thursday.
inline int weekdayOf(int32_t day) { return (day + 3) % 7; }
inline bool isToday(const Plan& p, const Block& b) { return (b.weekdays >> weekdayOf(p.day)) & 1; }

// Today's block that contains this minute, or nullptr.
inline Block* activeBlock(Plan& p, int minute) {
  for (int i = 0; i < p.blockCount; i++)
    if (isToday(p, p.blocks[i]) && minute >= p.blocks[i].start && minute < p.blocks[i].end) return &p.blocks[i];
  return nullptr;
}

// The block that ended most recently today, or nullptr.
inline Block* lastEndedBlock(Plan& p, int minute) {
  Block* best = nullptr;
  for (int i = 0; i < p.blockCount; i++) {
    Block& b = p.blocks[i];
    if (isToday(p, b) && b.end <= minute && (!best || b.end > best->end)) best = &b;
  }
  return best;
}

// A habit is kept today when it has blocks today and all of them are done.
inline void refreshToday(Plan& p) {
  for (int i = 0; i < p.habitCount; i++) {
    int total = 0, done = 0;
    for (int j = 0; j < p.blockCount; j++) {
      if (p.blocks[j].habit != p.habits[i].id || !isToday(p, p.blocks[j])) continue;
      total++;
      if (p.blocks[j].done) done++;
    }
    if (total > 0 && done == total) p.habits[i].days |= 1u;
    else p.habits[i].days &= ~1u;
    if (total > 0) p.habits[i].planned |= 1u;
    else p.habits[i].planned &= ~1u;
  }
}

// Moves to a new day: history shifts and today's marks clear. Returns true if anything changed.
inline bool rollToDay(Plan& p, int32_t today) {
  if (p.day == today) return false;
  if (p.day != 0 && today > p.day) {
    int32_t gap = today - p.day;
    for (int i = 0; i < p.habitCount; i++) {
      Habit& h = p.habits[i];
      h.days = gap >= 32 ? 0 : h.days << gap;
      h.planned = gap >= 32 ? 0 : h.planned << gap;
      // Days that passed with the device off were planned too, and nobody marked them.
      for (int ago = 1; ago < gap && ago < 32; ago++)
        for (int j = 0; j < p.blockCount; j++)
          if (p.blocks[j].habit == h.id && ((p.blocks[j].weekdays >> weekdayOf(today - ago)) & 1)) h.planned |= 1u << ago;
    }
    for (int j = 0; j < p.blockCount; j++) p.blocks[j].done = false;
  }
  // First known day, or the clock was corrected backwards: keep the marks.
  p.day = today;
  refreshToday(p);
  return true;
}

// The Done button. In a block it marks or unmarks it. Between blocks it only
// marks the one that just ended. Returns the block it changed, or nullptr.
inline Block* pressDone(Plan& p, int minute) {
  Block* b = activeBlock(p, minute);
  if (b) {
    b->done = !b->done;
  } else {
    b = lastEndedBlock(p, minute);
    if (!b || b->done) return nullptr;
    b->done = true;
  }
  refreshToday(p);
  return b;
}

// Checks a new plan before it replaces the old one. Returns nullptr if it is fine.
inline const char* planError(const Plan& p) {
  for (int i = 0; i < p.habitCount; i++) {
    if (p.habits[i].id == 0) return "habit id must be 1 to 255";
    if (p.habits[i].name[0] == 0) return "habit name is empty";
    for (int j = 0; j < i; j++) if (p.habits[j].id == p.habits[i].id) return "two habits share an id";
  }
  for (int i = 0; i < p.blockCount; i++) {
    const Block& b = p.blocks[i];
    if (b.id == 0) return "block id must be 1 to 255";
    if (b.start >= b.end || b.end > MINUTES_PER_DAY) return "block must end after it starts, on the same day";
    if (b.weekdays == 0 || b.weekdays > 127) return "block needs at least one weekday";
    bool known = false;
    for (int j = 0; j < p.habitCount; j++) known = known || p.habits[j].id == b.habit;
    if (!known) return "block uses a habit that does not exist";
    for (int j = 0; j < i; j++) {
      if (p.blocks[j].id == b.id) return "two blocks share an id";
      if ((b.weekdays & p.blocks[j].weekdays) && b.start < p.blocks[j].end && p.blocks[j].start < b.end) return "two blocks overlap";
    }
  }
  return nullptr;
}

// Carries history and today's marks from the old plan to the new one by id.
inline void keepProgress(Plan& next, Plan& old) {
  next.day = old.day;
  for (int i = 0; i < next.habitCount; i++) {
    Habit* h = findHabit(old, next.habits[i].id);
    next.habits[i].days = h ? h->days : 0;
    next.habits[i].planned = h ? h->planned : 0;
  }
  for (int i = 0; i < next.blockCount; i++) {
    Block* b = findBlock(old, next.blocks[i].id);
    next.blocks[i].done = b && b->habit == next.blocks[i].habit && b->done;
  }
  refreshToday(next);
}

inline uint8_t scale(uint8_t v, uint8_t by) { return (uint16_t(v) * by) / 255; }
inline Rgb scale(Rgb c, uint8_t by) { return {scale(c.r, by), scale(c.g, by), scale(c.b, by)}; }

// Colors for the 16 LEDs, before gamma and breathing.
// Glow: every LED, dimmer until the block is done.
// Progress: one more LED for each sixteenth of the block; all of them once done.
// Days: the last 16 days with today last; a missed day is faint, a day without blocks is off.
inline void render(Plan& p, int minute, View view, Rgb out[LEDS]) {
  for (int i = 0; i < LEDS; i++) out[i] = {0, 0, 0};
  Block* b = activeBlock(p, minute);
  Habit* h = b ? findHabit(p, b->habit) : nullptr;
  if (!h) return;
  const uint8_t FAINT = 60, WAITING = 170;
  int lit = 0;
  if (view == VIEW_PROGRESS)
    lit = b->done ? LEDS : 1 + (minute - b->start) * LEDS / (b->end - b->start);
  for (int i = 0; i < LEDS; i++) {
    uint8_t level;
    if (view == VIEW_PROGRESS) level = i < lit ? 255 : FAINT;
    else if (view == VIEW_DAYS) {
      int ago = LEDS - 1 - i;
      level = (h->days >> ago) & 1 ? 255 : (h->planned >> ago) & 1 ? FAINT : 0;
    }
    else level = b->done ? 255 : WAITING;
    out[i] = scale(h->color, level);
  }
}

}  // namespace hn
