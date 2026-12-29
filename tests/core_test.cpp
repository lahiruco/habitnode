// g++ -std=c++17 -Wall -Wextra -Werror tests/core_test.cpp -o /tmp/core_test && /tmp/core_test
#include "../HabitnodeEngine/HabitCore.h"
#include <cstdio>
using namespace hn;
static int fails = 0, checks = 0;
#define CHECK(x) do { checks++; if (!(x)) { fails++; printf("FAIL line %d: %s\n", __LINE__, #x); } } while (0)

static Plan sample() {
  Plan p{};
  p.habitCount = 2;
  p.habits[0].id = 1; strcpy(p.habits[0].name, "Clean"); p.habits[0].color = {0, 255, 0};
  p.habits[1].id = 7; strcpy(p.habits[1].name, "Work"); p.habits[1].color = {200, 0, 0};
  p.blockCount = 3;
  p.blocks[0] = {1, 1, 480, 510, 127, false};
  p.blocks[1] = {2, 7, 540, 720, 127, false};
  p.blocks[2] = {3, 7, 1380, 1440, 127, false};
  p.day = 100;
  return p;
}
static int litCount(Rgb* o) { int n = 0; for (int i = 0; i < LEDS; i++) n += o[i].g == 255; return n; }

int main() {
  Plan p = sample();
  CHECK(planError(p) == nullptr);
  // half-hour edges, and a block that runs to midnight
  CHECK(activeBlock(p, 479) == nullptr);
  CHECK(activeBlock(p, 480)->id == 1);
  CHECK(activeBlock(p, 509)->id == 1);
  CHECK(activeBlock(p, 510) == nullptr);
  CHECK(activeBlock(p, 1439)->id == 3);

  // Done: toggles inside a block, only marks between blocks
  CHECK(pressDone(p, 490)->id == 1 && p.blocks[0].done && (p.habits[0].days & 1));
  CHECK(pressDone(p, 490) && !p.blocks[0].done && !(p.habits[0].days & 1));
  CHECK(pressDone(p, 520)->id == 1 && p.blocks[0].done);
  CHECK(pressDone(p, 520) == nullptr && p.blocks[0].done);
  CHECK(pressDone(p, 10) == nullptr);

  // a habit with two blocks is kept only when both are done
  pressDone(p, 600); CHECK(!(p.habits[1].days & 1));
  pressDone(p, 1400); CHECK(p.habits[1].days & 1);

  // day change
  CHECK(!rollToDay(p, 100));
  CHECK(rollToDay(p, 101) && p.habits[0].days == 2 && !p.blocks[0].done);
  CHECK(rollToDay(p, 103) && p.habits[0].days == 8);
  Plan far = p; rollToDay(far, 500); CHECK(far.habits[0].days == 0);
  Plan back = sample(); pressDone(back, 490); rollToDay(back, 99); CHECK(back.blocks[0].done && back.day == 99);
  Plan first = sample(); first.day = 0; pressDone(first, 490); rollToDay(first, 20000); CHECK(first.blocks[0].done);

  // deleting and reordering habits keeps blocks and history on the right habit
  Plan old = sample(); pressDone(old, 600); pressDone(old, 1400);
  Plan next{}; next.habitCount = 1; next.habits[0] = old.habits[1]; next.habits[0].days = 0;
  next.blockCount = 2; next.blocks[0] = old.blocks[2]; next.blocks[1] = old.blocks[1];
  next.blocks[0].done = next.blocks[1].done = false;
  CHECK(planError(next) == nullptr); keepProgress(next, old);
  CHECK(next.habits[0].days == 1 && next.blocks[0].done && next.blocks[1].done && next.day == 100);

  // weekdays: 20816 is Tuesday, 29 December 2026
  CHECK(weekdayOf(20816) == 1 && weekdayOf(0) == 3);
  Plan w = sample(); w.day = 20816; w.blocks[0].weekdays = 1; w.blocks[1].weekdays = 2; w.blocks[2].weekdays = 1;
  CHECK(activeBlock(w, 490) == nullptr && lastEndedBlock(w, 520) == nullptr && activeBlock(w, 600)->id == 2);
  pressDone(w, 600); CHECK(w.habits[1].days == 1 && w.habits[1].planned == 1 && w.habits[0].planned == 0);
  rollToDay(w, 20817); CHECK(w.habits[1].days == 2 && w.habits[1].planned == 2);
  rollToDay(w, 20822); CHECK(weekdayOf(w.day) == 0 && w.habits[0].planned == 1);
  { Plan g = sample(); g.day = 20816; refreshToday(g); rollToDay(g, 20819); CHECK(g.habits[0].planned == 0b1111 && g.habits[0].days == 0); }
  w.blocks[1].start = 480; CHECK(planError(w) == nullptr);
  w.blocks[1].weekdays = 3; CHECK(planError(w));
  w.blocks[1].weekdays = 0; CHECK(planError(w));

  // bad plans
  Plan bad = sample(); bad.blocks[1].start = 500; CHECK(planError(bad));
  bad = sample(); bad.blocks[0].habit = 9; CHECK(planError(bad));
  bad = sample(); bad.blocks[0].end = 480; CHECK(planError(bad));
  bad = sample(); bad.blocks[2].end = 1441; CHECK(planError(bad));
  bad = sample(); bad.habits[1].id = 1; CHECK(planError(bad));

  // views
  Rgb o[LEDS]; p = sample();
  render(p, 100, VIEW_GLOW, o); CHECK(o[0].g == 0 && o[15].g == 0);
  render(p, 480, VIEW_GLOW, o); CHECK(o[0].g == 170 && o[15].g == 170);
  render(p, 480, VIEW_PROGRESS, o); CHECK(litCount(o) == 1);
  render(p, 495, VIEW_PROGRESS, o); CHECK(litCount(o) == 9);
  render(p, 509, VIEW_PROGRESS, o); CHECK(litCount(o) == 16);
  p.habits[0].days = 0b1011; p.habits[0].planned = 0b1111;
  render(p, 480, VIEW_DAYS, o); CHECK(litCount(o) == 3 && o[15].g == 255 && o[13].g == 60 && o[11].g == 0);
  pressDone(p, 480); render(p, 480, VIEW_GLOW, o); CHECK(litCount(o) == 16);

  printf("%d checks, %d failed\n", checks, fails);
  return fails != 0;
}
