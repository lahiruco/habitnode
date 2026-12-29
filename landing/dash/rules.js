// The rules of a HabitNode plan, shared by the dashboard and worker/index.js.
// The device follows the same rules in HabitCore.h.
export const DAY = 1440, MAX_HABITS = 12, MAX_BLOCKS = 40, NAME_BYTES = 72;
export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
// Each habit has its own color, so there are as many colors as habits.
export const COLORS = { Blue: '#3b82f6', Green: '#22c55e', Red: '#ef4444', Yellow: '#facc15', Purple: '#a855f7', Orange: '#fb923c',
    Teal: '#3ee6c1', Pink: '#ec4899', Lime: '#84cc16', Cyan: '#06b6d4', Violet: '#8b7cff', White: '#f3f5f9' };

export const clone = x => JSON.parse(JSON.stringify(x));
export const pad = n => String(n).padStart(2, '0');
export const clock = m => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
export const dayAt = (ms, utcOffset) => Math.floor((ms / 60000 + utcOffset) / DAY);  // local days since 1970
export const weekdayOf = day => (day + 3) % 7;  // 0 = Monday
export const isOn = (b, day) => Boolean((b.weekdays >> weekdayOf(day)) & 1);
export const habitOf = (p, id) => p.habits.find(h => h.id === id);

export const newHabit = (id, name, color) => ({ id, name, color, days: 0, planned: 0 });
export const newBlock = (id, habit, start, end, weekdays) => ({ id, habit, start, end, weekdays, done: false });
export const defaultPlan = () => ({
    view: 0, light: 1,
    habits: [newHabit(1, 'Drink water', COLORS.Blue), newHabit(2, 'Clean room', COLORS.Green), newHabit(3, 'Deep work', COLORS.Red),
        newHabit(4, 'Workout', COLORS.Yellow), newHabit(5, 'Reading', COLORS.Purple)],
    blocks: [newBlock(1, 1, 390, 405, 127), newBlock(2, 2, 480, 510, 31), newBlock(3, 3, 540, 630, 31),
        newBlock(4, 1, 780, 795, 127), newBlock(5, 4, 1050, 1110, 45), newBlock(6, 5, 1260, 1290, 127)],
});

// An id that is not in the list, so new items never inherit old history.
export function freeId(list) {
    const used = new Set(list.map(x => x.id));
    for (let i = 1; i < 256; i++) if (!used.has(i)) return i;
    throw new Error('No free id');
}

export const overlaps = (a, b) => (a.weekdays & b.weekdays) && a.start < b.end && b.start < a.end;

// What is wrong with a plan, in words for people, or ''.
export function planProblem(p) {
    const whole = (n, from, to) => Number.isInteger(n) && n >= from && n <= to;
    const unique = list => new Set(list.map(x => x.id)).size === list.length && list.every(x => whole(x.id, 1, 255));
    if (!Array.isArray(p?.habits) || !Array.isArray(p.blocks)) return 'The plan needs habits and blocks.';
    if (p.habits.length > MAX_HABITS) return `HabitNode holds up to ${MAX_HABITS} habits.`;
    if (p.blocks.length > MAX_BLOCKS) return `HabitNode holds up to ${MAX_BLOCKS} time blocks.`;
    if (!unique(p.habits) || !unique(p.blocks)) return 'Every habit and block needs its own id.';
    for (const h of p.habits) {
        if (typeof h.name !== 'string' || !h.name.trim()) return 'Give the habit a name.';
        if (new TextEncoder().encode(h.name).length > NAME_BYTES) return 'That name is too long.';
        if (!/^#[0-9a-f]{6}$/i.test(h.color)) return 'A color must look like #2f6bff.';
    }
    for (const [i, b] of p.blocks.entries()) {
        if (!habitOf(p, b.habit)) return 'A block uses a habit that does not exist.';
        if (!whole(b.start, 0, DAY) || !whole(b.end, 0, DAY) || b.start >= b.end) return 'The block must end after it starts. For a block past midnight, add two blocks.';
        if (!whole(b.weekdays, 1, 127)) return 'Choose at least one day.';
        const other = p.blocks.slice(0, i).find(o => overlaps(o, b));
        if (other) return `${habitOf(p, b.habit).name} at ${clock(b.start)} overlaps ${habitOf(p, other.habit).name} at ${clock(other.start)}.`;
    }
    return '';
}

// A habit is kept today when it has blocks today and all of them are done.
export function refreshToday(p) {
    for (const h of p.habits) {
        const mine = p.blocks.filter(b => b.habit === h.id && isOn(b, p.day));
        const done = mine.length > 0 && mine.every(b => b.done);
        h.days = ((h.days & ~1) | (done ? 1 : 0)) >>> 0;
        h.planned = ((h.planned & ~1) | (mine.length ? 1 : 0)) >>> 0;
    }
}

// Moves to a new day: history shifts and today's marks clear. Returns whether anything changed.
export function rollDay(p, day) {
    if (p.day === day) return false;
    const gap = day - p.day;
    if (p.day && gap > 0) {
        for (const h of p.habits) {
            h.days = gap >= 32 ? 0 : (h.days << gap) >>> 0;
            h.planned = gap >= 32 ? 0 : (h.planned << gap) >>> 0;
            // Days that passed unseen were planned too, and nobody marked them.
            for (let ago = 1; ago < Math.min(gap, 32); ago++)
                if (p.blocks.some(b => b.habit === h.id && isOn(b, day - ago))) h.planned = (h.planned | 1 << ago) >>> 0;
        }
        p.blocks.forEach(b => { b.done = false; });
    }
    p.day = day;
    refreshToday(p);
    return true;
}

// Carries history and today's marks from the old plan to the new one by id.
export function keepProgress(next, old) {
    next.day = old.day;
    for (const h of next.habits) {
        const was = habitOf(old, h.id);
        h.days = was ? was.days : 0;
        h.planned = was ? was.planned : 0;
    }
    for (const b of next.blocks) b.done = old.blocks.some(o => o.id === b.id && o.habit === b.habit && o.done);
    refreshToday(next);
}
