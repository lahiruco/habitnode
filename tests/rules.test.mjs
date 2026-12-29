// The shared rules, old plans, and what the coach may suggest. Run: node tests/rules.test.mjs
import assert from 'node:assert/strict';
import { defaultPlan, keepProgress, newBlock, newHabit, planProblem, refreshToday, rollDay, weekdayOf } from '../landing/dash/rules.js';
import { askCoach, place } from '../worker/coach.js';

const TUESDAY = 20816;  // 29 December 2026
assert.equal(weekdayOf(TUESDAY), 1);
const p = { ...defaultPlan(), day: TUESDAY };
refreshToday(p);
assert.equal(planProblem(p), '');
assert.equal(p.habits[3].planned, 0, 'no workout on Tuesday');
p.blocks[1].done = true; refreshToday(p); assert.equal(p.habits[1].days, 1);
p.blocks[0].done = true; refreshToday(p); assert.equal(p.habits[0].days, 0, 'water has two blocks');
rollDay(p, TUESDAY + 1); assert.deepEqual([p.habits[1].days, p.habits[1].planned, p.blocks[1].done], [2, 3, false]);
rollDay(p, TUESDAY + 6); assert.equal(p.habits[1].planned, 0b1111001, 'the weekend is not planned');
rollDay(p, TUESDAY + 100); assert.equal(p.habits[1].days, 0);

const bad = f => { const q = defaultPlan(); f(q); return planProblem(q); };
assert.match(bad(q => { q.blocks[2].start = 500; }), /overlaps/);
assert.equal(bad(q => { q.blocks[2].start = 500; q.blocks[2].weekdays = 96; }), '');
assert.ok(bad(q => { q.blocks[0].weekdays = 0; }) && bad(q => { q.blocks[0].weekdays = 128; }) && bad(q => { q.blocks[0].habit = 99; }));
assert.ok(bad(q => { q.habits[0].color = 'red;x'; }) && bad(q => { q.habits[0].name = 'x'.repeat(73); }) && bad(q => { q.habits[1].id = 1; }));
assert.ok(planProblem(null) && planProblem({}));

const old = { day: TUESDAY, habits: [newHabit(1, 'A', '#111111'), newHabit(2, 'B', '#222222')], blocks: [newBlock(1, 2, 0, 60, 127)] };
old.blocks[0].done = true; old.habits[1].days = 0b101;
const next = { habits: [newHabit(2, 'B2', '#333333'), newHabit(3, 'C', '#444444')], blocks: [newBlock(1, 2, 60, 90, 127)] };
keepProgress(next, old); assert.deepEqual([next.habits[0].days, next.habits[1].days, next.blocks[0].done], [0b101, 0, true]);

// Coach suggestions are checked, and moved when the time is taken.
const plan = defaultPlan();
assert.deepEqual(place(plan, [{ habit: ' Run ', start: '9:15', minutes: 20, days: ['Mon', 'Sat', 'Funday'] }]), [{ name: 'Run', start: 630, end: 650, weekdays: 0b100001 }]);
assert.deepEqual(place(plan, [{ habit: 'X', start: 'soon', days: ['Mon'] }, { habit: 'X', start: '23:50', minutes: 60, days: ['Mon'] }, { habit: 'X', start: '99:00', days: ['Mon'] }, null]), []);
const two = place(plan, [{ habit: "A", start: "15:00", minutes: 30, days: ["Mon"] }, { habit: "B", start: "15:10", minutes: 60, days: ["Tue", "Mon"] }]);
assert.deepEqual(two.map(b => [b.start, b.end]), [[900, 930], [930, 990]]);
assert.equal(planProblem({ habits: plan.habits, blocks: [...plan.blocks, ...two.map((b, i) => newBlock(50 + i, 1, b.start, b.end, b.weekdays))] }), "");
let sent;
const ai = { run: async (model, input) => { sent = input; return { response: { reply: 'Go!', blocks: [{ habit: 'Run', start: '07:00', minutes: 20, days: ['Mon'] }] } }; } };
assert.deepEqual(await askCoach(ai, plan, 'run 5 km'), { reply: 'Go!', blocks: [{ name: 'Run', start: 420, end: 440, weekdays: 1 }] });
assert.match(sent.messages[0].content, /Deep work: 09:00-10:30 Mon Tue Wed Thu Fri/);
console.log('rules test passed');
