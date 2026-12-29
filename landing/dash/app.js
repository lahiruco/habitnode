// The HabitNode dashboard. It runs in two places:
// - habitnode.net/dash keeps the plan online, under a secret code. See worker/account.js.
// - http://habitnode.local is served by the device, and changes the device directly.
import { clock, clone, COLORS, DAY, dayAt, freeId, habitOf, isOn, MAX_HABITS, newBlock as block, newHabit as habit,
    pad, planProblem, refreshToday, rollDay, WEEKDAYS, weekdayOf } from './rules.js';

const SNAP = 15, LEDS = 16, HOUR_PX = 40;
const VIEWS = ['Full glow', 'Progress', 'Days'], LIGHTS = ['Low', 'Medium', 'High'];
const $ = s => document.querySelector(s);

let plan = null;       // what the page shows
let onDevice = false;
let reachable = true;
let code = null;       // the plan's secret code on habitnode.net
let chat = [];         // [{ me, text, blocks, added }]
let drag = null;
let busy = 0;          // saves in flight; polling must not overwrite them
let shownKey = '';

// ---------- Helpers ----------
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const utcOffset = () => -new Date().getTimezoneOffset();
const minuteNow = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const today = () => dayAt(Date.now(), utcOffset());
const isToday = b => isOn(b, today());
const todays = () => plan.blocks.filter(isToday);
const activeBlock = () => todays().find(b => minuteNow() >= b.start && minuteNow() < b.end);
const kept = (h, ago) => (h.days >>> ago) & 1;
const planned = (h, ago) => ((h.planned | h.days) >>> ago) & 1;
const percent = (part, all) => all ? Math.round(100 * part / all) : null;
const orDash = p => p === null ? '–' : `${p}%`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const lengthText = m => m < 60 ? `${m} min` : `${+(m / 60).toFixed(1)} h`;
const daysText = w => w === 127 ? 'Daily' : w === 31 ? 'Weekdays' : w === 96 ? 'Weekends' : WEEKDAYS.filter((_, i) => w >> i & 1).join(', ');

function toast(text) {
    const t = $('#toast');
    t.textContent = text;
    t.classList.add('on');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove('on'), 3500);
}

// Fills in what plans from earlier dashboards did not have.
function upgrade(saved) {
    if (!saved) return null;
    if (saved.schedule) {
        const hex = n => pad(Number(n).toString(16));
        let end = 0;
        saved = {
            habits: saved.habits.map((h, i) => habit(i + 1, h.Name, `#${hex(h.R)}${hex(h.G)}${hex(h.B)}`)),
            blocks: saved.schedule.filter(s => saved.habits[s.HabitIndex]).sort((a, b) => a.StartHour - b.StartHour).flatMap((s, i) => {
                const start = Math.max(s.StartHour * 60, end);
                if (start >= s.EndHour * 60) return [];
                end = s.EndHour * 60;
                return [block(i + 1, s.HabitIndex + 1, start, end, 127)];
            }),
        };
    }
    return {
        day: saved.day, view: saved.view || 0, light: saved.light ?? 1,
        habits: saved.habits.map(h => ({ ...habit(), ...h })),
        blocks: saved.blocks.map(b => ({ weekdays: 127, ...b })),
    };
}

// ---------- Talking to the device or to habitnode.net ----------
class HttpError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

async function api(path, body) {
    const headers = { ...(body && { 'Content-Type': 'application/json' }), ...(code && { Authorization: `Bearer ${code}` }) };
    const options = body ? { method: 'POST', headers, body: JSON.stringify(body) } : { headers };
    const r = await fetch(`/api/${code ? 'plan/' : ''}${path}`, { ...options, signal: AbortSignal.timeout(path === 'coach' ? 60000 : 8000) });
    const data = await r.json();
    if (!r.ok) throw new HttpError(r.status, data.error || `Error ${r.status}`);
    return data;
}

function setPlan(next) {
    next.blocks.sort((a, b) => a.start - b.start);
    next.habits.forEach(h => { if (!/^#[0-9a-f]{6}$/i.test(h.color)) h.color = COLORS.Blue; });
    plan = next;
    tick();
}

// Shows the change at once, then saves it. If that fails, puts the old plan back.
// Returns what went wrong, or ''.
async function change(next, path, body) {
    const before = plan;
    next.day = today();
    refreshToday(next);
    setPlan(next);
    busy++;
    try {
        const saved = await api(path, body);
        reachable = true;
        if (busy === 1) setPlan(saved);
        return '';
    } catch (e) {
        setPlan(before);
        const text = `Not saved: ${e instanceof HttpError ? e.message : 'no connection. Try again.'}`;
        toast(text);
        return text;
    } finally {
        busy--;
    }
}

function savePlan(next) {
    const problem = planProblem(next);
    if (problem) return Promise.resolve(problem);
    return change(next, 'config', {
        utcOffset: utcOffset(),
        habits: next.habits.map(({ id, name, color }) => ({ id, name, color })),
        blocks: next.blocks.map(({ id, habit, start, end, weekdays }) => ({ id, habit, start, end, weekdays })),
    });
}

let zoneSent = false;
async function poll() {
    if (busy || drag || (!onDevice && !code)) return;
    const asked = code;
    try {
        let state = await api('state');
        reachable = true;
        // Once per visit, so two screens in different time zones do not take turns.
        if (state.timeKnown === false || (!zoneSent && state.utcOffset !== utcOffset()))
            state = await api('time', { epoch: Math.floor(Date.now() / 1000), utcOffset: utcOffset() });
        zoneSent = true;
        if (!busy && !drag && code === asked) setPlan(state);
    } catch (e) {
        if (code && code === asked && e.status === 404) return signOut('This plan was deleted, or the code is wrong.');
        reachable = false;
        tick();
    }
}

function toggleDone(id) {
    const next = clone(plan), b = next.blocks.find(x => x.id === id);
    if (!b) return;
    b.done = !b.done;
    change(next, 'done', { block: id, done: b.done });
}

// ---------- Icons and lights ----------
const ICONS = {
    dashboard: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
    schedule: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
    habits: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
    insights: '<path d="M3 3v18h18"/><path d="M18 17V9M13 17V5M8 17v-3"/>',
    coach: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 16v5M16.5 18.5h5"/>', send: '<path d="M22 2L11 13M22 2l-7 20-4-9-9-4z"/>',
    devices: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M15 2v2M15 20v2M2 15h2M2 9h2M20 15h2M20 9h2M9 2v2M9 20v2"/>',
    check: '<path d="M20 6L9 17l-5-5"/>', plus: '<path d="M12 5v14M5 12h14"/>',
    flame: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
    trend: '<path d="M22 7l-8.5 8.5-5-5L2 17"/><path d="M16 7h6v6"/>', clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    out: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>', zap: '<path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/>',
    droplet: '<path d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"/>',
    dumbbell: '<path d="M6.5 6.5v11M17.5 6.5v11M3 9v6M21 9v6M6.5 12h11"/>', home: '<path d="M3 10l9-7 9 7v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 22V12h6v10"/>',
    book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V2H6.5A2.5 2.5 0 0 0 4 4.5z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>',
};
const icon = (name, size = 18, color = 'var(--ink2)') => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
const WORDS = [[/water|drink|hydrat/i, 'droplet'], [/clean|room|home|tidy/i, 'home'], [/work ?out|gym|exercise|run|sport|walk/i, 'dumbbell'], [/read|book|study|learn/i, 'book'], [/work|focus|code|build/i, 'zap']];
const habitIcon = (h, size = 16) => `<span class="hi" style="--c:${h.color}">${icon((WORDS.find(([w]) => w.test(h.name)) || [0, 'habits'])[1], size, h.color)}</span>`;
const led = (color, state) => `<span class="led ${state}" style="--c:${color}"></span>`;
const dayLed = (h, ago) => led(h.color, kept(h, ago) ? 'on' : planned(h, ago) && ago > 0 ? 'miss' : '');

// The same picture as render() in HabitCore.h.
function cube() {
    const b = activeBlock(), h = b && habitOf(plan, b.habit);
    if (!h) return `<div class="cube" style="--c:transparent">${led('transparent', '').repeat(LEDS)}</div>`;
    const lit = b.done ? LEDS : 1 + Math.floor((minuteNow() - b.start) * LEDS / (b.end - b.start));
    const state = i => {
        if (plan.view === 1) return i < lit ? 'on' : 'miss';
        if (plan.view === 2) return kept(h, LEDS - 1 - i) ? 'on' : planned(h, LEDS - 1 - i) ? 'miss' : '';
        return b.done ? 'on' : 'wait';
    };
    return `<div class="cube" style="--c:${h.color}">${Array.from({ length: LEDS }, (_, i) => led(h.color, state(i))).join('')}</div>`;
}
const viewButtons = () => VIEWS.map((v, i) => `<button data-light-view="${i}" aria-pressed="${plan.view === i}">${v}</button>`).join('');

// ---------- History. A day without blocks for a habit neither helps nor breaks a streak. ----------
// Today counts only once it is done, because it is not over yet.
function streak(h) {
    let n = 0;
    for (let ago = 0; ago < 32; ago++) {
        if (kept(h, ago)) n++;
        else if (planned(h, ago) && ago > 0) break;
    }
    return n;
}
function longestStreak(h) {
    let best = 0, n = 0;
    for (let ago = 31; ago >= 0; ago--) {
        if (kept(h, ago)) best = Math.max(best, ++n);
        else if (planned(h, ago) && ago > 0) n = 0;
    }
    return best;
}
// Kept and planned habit-days from `from` to `to` days ago.
function tally(habits, from, to, only = () => true) {
    let done = 0, all = 0;
    for (const h of habits) for (let ago = from; ago <= to; ago++) {
        if (!planned(h, ago) || !only(ago) || (ago === 0 && !kept(h, 0))) continue;
        all++;
        done += kept(h, ago);
    }
    return { done, all, rate: percent(done, all) };
}
const best = (habits, f) => habits.reduce((a, h) => f(h) > a.n ? { n: f(h), name: h.name } : a, { n: 0, name: '' });

// ---------- Screens ----------
const stat = (label, value, note, name, color) => `<div class="card stat"><div class="h"><span class="ib">${icon(name, 18, color)}</span>${label}</div><div class="v">${value}</div><div class="muted">${note}</div></div>`;

const SCREENS = {
    dashboard: {
        name: 'Dashboard', cta: 'New time block',
        title: () => { const h = new Date().getHours(), part = h < 12 ? 'morning' : h < 18 ? 'afternoon' : 'evening'; return `Good ${part}${plan.name ? `, ${plan.name}` : ''}`; },
        sub: () => `${new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })} · ${plural(todays().filter(b => !b.done).length, 'block')} left today`,
        html() {
            const list = todays(), done = list.filter(b => b.done), now = activeBlock(), minute = minuteNow();
            const s = best(plan.habits, streak), week = tally(plan.habits, 0, weekdayOf(today()));
            const rows = list.map(b => {
                const h = habitOf(plan, b.habit);
                return `<div class="blk"><div class="mono">${clock(b.start)}<div class="muted">${clock(b.end)}</div></div>
                    <div class="bx ${b === now ? 'now' : ''} ${b.done ? 'done' : ''}" style="--c:${h.color}">${habitIcon(h)}<span class="nm">${esc(h.name)}</span>
                    ${b === now ? `<span class="badge">Now · ${b.end - minute} min left</span>` : ''}
                    <button class="chk" data-done="${b.id}" aria-pressed="${b.done}" aria-label="${esc(h.name)} at ${clock(b.start)} done">${b.done ? icon('check', 14, 'var(--bg)') : ''}</button></div></div>`;
            }).join('') || '<p class="empty">No blocks today. Add one with “New time block”.</p>';
            const h = now && habitOf(plan, now.habit), next = list.find(b => b.start > minute);
            const date = new Date(), days = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
            const month = plan.habits.map(x => `<span><i class="dot" style="background:${x.color}"></i>${esc(x.name)}</span>` +
                Array.from({ length: days }, (_, i) => { const ago = date.getDate() - 1 - i; return ago < 0 ? led(x.color, '') : dayLed(x, ago); }).join('')).join('');
            return `<div class="row c4">
                ${stat('Best current streak', plural(s.n, 'day'), s.n ? esc(s.name) : 'Finish a habit to start one', 'flame', 'var(--orange)')}
                ${stat('Today', `${done.length} / ${list.length}`, 'blocks done', 'check', 'var(--ok)')}
                ${stat('This week', orDash(week.rate), 'of planned habits kept', 'trend', 'var(--acc)')}
                ${stat('Time done today', lengthText(done.reduce((n, b) => n + b.end - b.start, 0)), 'in finished blocks', 'clock', 'var(--red)')}</div>
            <div class="row split"><section class="card"><div class="ch"><h2>Today’s time blocks</h2><a class="btn s" href="#schedule">Open week</a></div>${rows}</section>
            <section class="card"><div class="ch"><h2>On your HabitNode</h2><span class="badge ${deviceLive() ? 'live' : ''}">${connection()}</span></div>
                <div class="stage">${cube()}</div><div class="seg" role="group" aria-label="Light view">${viewButtons()}</div>
                <div><b>${h ? esc(h.name) : 'No active block'}</b><div class="sec">${h ? `${clock(now.start)} – ${clock(now.end)}` : next ? `Next: ${esc(habitOf(plan, next.habit).name)} at ${clock(next.start)}` : 'Nothing more today'}</div></div>
                ${h ? `<div class="bar" style="--c:${h.color}"><i style="width:${now.done ? 100 : 100 * (minute - now.start) / (now.end - now.start)}%"></i></div>
                <button class="btn p" data-done="${now.id}" id="mark">${now.done ? 'Done. Undo?' : 'Mark done'}</button>` : ''}</section></div>
            <section class="card"><div class="ch"><h2>${date.toLocaleDateString('en-GB', { month: 'long' })} at a glance</h2><span class="sec">One LED per day</span></div>
                <div class="scroll"><div class="month" style="grid-template-columns:130px repeat(${days},13px)">${month}</div></div>
                <div class="key"><span>${led('var(--ink2)', 'on')}Kept</span><span>${led('', 'miss')}Missed</span><span>${led('', '')}Not planned or still to come</span></div></section>`;
        },
    },
    schedule: {
        name: 'Schedule', cta: 'New time block', title: () => 'Schedule', sub: () => 'Your week repeats. HabitNode lights the active block.',
        html() {
            const now = weekdayOf(today());
            const columns = WEEKDAYS.map((_, d) => `<div class="dcol ${d === now ? 't' : ''}" data-day="${d}">${plan.blocks.filter(b => b.weekdays >> d & 1).map(b => {
                const h = habitOf(plan, b.habit), px = (b.end - b.start) * HOUR_PX / 60;
                return `<button class="sb" data-block="${b.id}" style="--c:${h.color};top:${b.start * HOUR_PX / 60 + 1}px;height:${Math.max(px - 2, 9)}px${px < 18 ? ';padding-top:0;padding-bottom:0;font-size:9px;line-height:9px' : ''}" aria-label="${esc(h.name)}, ${WEEKDAYS[d]} ${clock(b.start)} to ${clock(b.end)}">${esc(h.name)}${px >= 32 ? `<em>${clock(b.start)}–${clock(b.end)}</em>` : ''}</button>`;
            }).join('')}${d === now ? `<div class="nowl" style="top:${minuteNow() * HOUR_PX / 60}px"></div>` : ''}</div>`).join('');
            return `<div class="row split3"><section class="card"><p class="sec">Drag a block to change its time on every day it repeats. Click it to choose days, length or habit.</p>
                <div class="wkscroll" id="week" tabindex="0" aria-label="Week"><div class="wk"><div class="wkh"><span></span>${WEEKDAYS.map((d, i) => `<span class="${i === now ? 't' : ''}"><b>${d.toUpperCase()}</b></span>`).join('')}</div>
                <div class="wkb"><div class="hrs">${Array.from({ length: 24 }, (_, i) => `<span class="mono" style="top:${i * HOUR_PX}px">${pad(i)}:00</span>`).join('')}</div>${columns}</div></div></div></section>
                <aside><section class="card"><div class="ch"><h2>Your habits</h2><a class="btn s" href="#habits">Edit</a></div><p class="sec">Drag a habit onto a day to create a block.</p>
                ${plan.habits.map(h => `<button class="pal" data-pal="${h.id}">${led(h.color, 'on')}<span><b>${esc(h.name)}</b><span class="muted">${summary(h)}</span></span></button>`).join('')}</section></aside></div>`;
        },
    },
    habits: {
        name: 'Habits', cta: 'New habit', title: () => 'Habits', sub: () => plural(plan.habits.length, 'habit'),
        html: () => `<div class="row c3">${plan.habits.map(h => `<section class="card"><div class="hh">${habitIcon(h, 20)}<div><b>${esc(h.name)}</b><small>${summary(h)}</small></div><button class="btn s" data-habit="${h.id}" aria-label="Edit ${esc(h.name)}">Edit</button></div>
                <div class="l30" role="img" aria-label="Last 30 days: kept ${tally([h], 0, 29).done} of ${tally([h], 0, 29).all}">${Array.from({ length: 30 }, (_, i) => dayLed(h, 29 - i)).join('')}</div>
                <div class="hh">${icon('flame', 14, 'var(--orange)')}<span class="sec">${streak(h)}-day streak</span></div></section>`).join('')}
            <button class="add" data-habit="new"><span class="ib">${icon('plus', 20, 'var(--brand)')}</span><b>Add a habit</b></button></div>
            <p class="muted">Every habit has its own color. Colors in use are locked, so two habits never look the same on your device.</p>`,
    },
    coach: {
        name: 'AI Coach', title: () => 'AI Coach', sub: () => 'Turn a goal into small, colored time blocks',
        html: () => `<section class="card chat"><div class="msgs" id="msgs" aria-live="polite">${chat.length ? '' : '<div class="m">Tell me one goal and a little about your day. For example: “I want to run 5 km by spring. I work from 9.”</div>'}
            ${chat.map((m, i) => `<div class="m ${m.me ? 'me' : ''}">${esc(m.text)}${m.blocks?.length ? `<div class="plan">${m.blocks.map(b => `<div class="r">${led(colorFor(b.name), 'on')}<b>${esc(b.name)}</b><span class="sec">${clock(b.start)}–${clock(b.end)} · ${daysText(b.weekdays)}</span></div>`).join('')}
                <button class="btn p" data-add="${i}" ${m.added ? 'disabled' : ''}>${m.added ? 'Added' : 'Add to schedule'}</button></div>` : ''}</div>`).join('')}</div>
            <form class="ask" id="ask"><input name="goal" maxlength="500" placeholder="My goal is…" aria-label="Your goal" autocomplete="off" required><button class="btn p" aria-label="Send">${icon('send', 16, 'var(--bg)')}</button></form>
            <p class="muted">The coach is an AI and can be wrong. It sees your habits and schedule. 10 questions a day.</p></section>`,
    },
    insights: {
        name: 'Insights', title: () => 'Insights', sub: () => 'The last 30 days',
        html() {
            const all = tally(plan.habits, 0, 29);
            if (!all.all) return '<p class="empty">Insights appear once you have marked a habit done. Your first finished block starts them.</p>';
            const long = best(plan.habits, longestStreak), current = best(plan.habits, streak);
            const weeks = [3, 2, 1, 0].map(w => tally(plan.habits, w * 7, w * 7 + 6).rate);
            const x = i => 60 + i * 160, y = v => 20 + (100 - v) * 1.5;
            const points = weeks.map((v, i) => v === null ? null : [x(i), y(v), v]).filter(Boolean);
            const rate = WEEKDAYS.map((_, d) => tally(plan.habits, 0, 29, ago => weekdayOf(today() - ago) === d).rate);
            return `<div class="row c4">
                ${stat('Kept', orDash(all.rate), 'of planned habits', 'trend', 'var(--acc)')}
                ${stat('Habit days', all.done, `of ${all.all} planned`, 'check', 'var(--ok)')}
                ${stat('Longest streak', plural(long.n, 'day'), esc(long.name), 'flame', 'var(--orange)')}
                ${stat('Current streak', plural(current.n, 'day'), esc(current.name) || 'None right now', 'zap', 'var(--red)')}</div>
            <div class="row split"><section class="card"><h2>Kept each week</h2><svg class="trend" viewBox="0 0 600 220" role="img" aria-label="Kept each week, oldest first: ${weeks.map(orDash).join(', ')}">
                ${[0, 50, 100].map(v => `<line x1="50" x2="590" y1="${y(v)}" y2="${y(v)}" stroke="var(--bd)"/><text x="0" y="${y(v) + 4}">${v}%</text>`).join('')}
                <polyline points="${points.map(p => `${p[0]},${p[1]}`).join(' ')}" fill="none" stroke="var(--brand)" stroke-width="3"/>
                ${points.map(p => `<circle cx="${p[0]}" cy="${p[1]}" r="5" fill="var(--brand)"/>`).join('')}
                ${['3 weeks ago', '2 weeks ago', 'Last week', 'Last 7 days'].map((t, i) => `<text x="${x(i)}" y="200" text-anchor="middle">${t}</text>`).join('')}</svg></section>
            <section class="card"><h2>By habit</h2>${plan.habits.map(h => { const r = tally([h], 0, 29).rate; return `<div class="hb"><span>${led(h.color, 'on')}${esc(h.name)}</span><div class="bar" style="--c:${h.color}"><i style="width:${r || 0}%"></i></div><span>${orDash(r)}</span></div>`; }).join('')}</section></div>
            <section class="card"><h2>When you follow through</h2><div class="weekrate">${WEEKDAYS.map((d, i) => `<span>${d}<i style="background:color-mix(in srgb,var(--brand) ${(rate[i] || 0) * .7}%,var(--s2))">${orDash(rate[i])}</i></span>`).join('')}</div></section>`;
        },
    },
    devices: {
        name: 'Devices', title: () => 'Devices', sub: () => connection(),
        html() {
            const b = activeBlock(), card = (n, t, tag, live) => `<section class="card"><div class="hh"><span class="ib">${icon('devices', 16)}</span><div><b>${n}</b><small>${t}</small></div></div><span class="badge ${live ? 'live' : ''}">${tag}</span></section>`;
            const choice = (attr, names, notes, on) => `<div class="opt">${names.map((n, i) => `<button ${attr}="${i}" aria-pressed="${on === i}"><b>${n}</b><span class="sec">${notes[i]}</span></button>`).join('')}</div>`;
            const facts = [['Status', connection()], ['Showing', b ? esc(habitOf(plan, b.habit).name) : 'Nothing right now'],
                ...(onDevice ? [['Address', esc(plan.address || location.host)], ['habitnode.net', { on: 'Connected', off: 'Not connected' }[plan.cloud] || esc(plan.cloud || '')]] : []),
                ['Time zone', `UTC${utcOffset() < 0 ? '-' : '+'}${clock(Math.abs(utcOffset()))}`]];
            return `<div class="row c3">${card('HabitNode Tag', '4×4 LEDs', connection(), deviceLive())}${card('HabitNode Month', '31 LEDs', 'In development')}${card('HabitNode Year', '365 LEDs', 'In development')}</div>
            <div class="row split"><section class="card"><h2>HabitNode Tag</h2>
                <h3>LED brightness</h3>${choice('data-light', LIGHTS, ['For a dark room', 'For most desks', 'For daylight'], plan.light)}
                <h3>What the lights show</h3>${choice('data-light-view', VIEWS, ['All lights in the habit color', 'Lights fill as the block goes by', 'One light for each day'], plan.view)}
                <h3>Buttons on the device</h3><dl class="kv"><dt>Done</dt><dd>Marks the block done</dd><dt>View</dt><dd>Changes what the lights show</dd><dt>Light</dt><dd>Changes brightness. Hold 5 seconds for Wi-Fi setup</dd></dl></section>
            <section class="card"><h2>Device status</h2><div class="stage">${cube()}</div><dl class="kv">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl></section></div>
            ${onDevice ? cloudCard() : codeCards()}`;
        },
    },
};

// On habitnode.net, a device counts as connected when it asked for news in the last 3 minutes.
const deviceLive = () => onDevice ? reachable : Boolean(plan.seen) && plan.now - plan.seen < 180000;
const connection = () => onDevice ? (reachable ? 'Connected' : 'Not reachable') : deviceLive() ? 'Connected' : plan.seen ? 'Offline' : 'No device yet';
const prettyCode = () => code.match(/.{5}/g).join('-');
const readCode = text => { const c = String(text).toLowerCase().replace(/^.*#code=/, '').replace(/[\s-]/g, ''); return /^[a-z2-7]{25}$/.test(c) ? c : ''; };

function cloudCard() {
    return plan.cloud && plan.cloud !== 'off'
        ? `<section class="card"><h2>habitnode.net</h2><p class="sec">${plan.cloud === 'on' ? 'This device follows your plan on habitnode.net. Changes on either side reach the other in about 20 seconds.' : plan.cloud === 'wrong code' ? 'No plan has the code this device uses. Disconnect, then connect again from habitnode.net/dash.' : 'This device is trying to reach habitnode.net. It keeps working with its saved plan.'}</p><button class="btn s" data-unlink>Disconnect</button></section>`
        : `<section class="card"><h2>Connect to habitnode.net</h2><p class="sec">Change your plan from anywhere. Open habitnode.net/dash, go to Devices, and copy your plan code. Your plan there replaces the one on this device.</p>
            <form class="ask" id="link"><input name="code" placeholder="Plan code" aria-label="Plan code" autocomplete="off" required><button class="btn p">Connect</button></form></section>`;
}

function codeCards() {
    return `<div class="row c2"><section class="card"><h2>${plan.seen ? 'Connect again' : 'Connect your HabitNode'}</h2><ol class="steps"><li>Plug in the device. Its corner light pulses blue.</li><li>Join the Wi-Fi network HabitNode-Setup and choose your home Wi-Fi.</li><li>Join your home Wi-Fi again, then use this button.</li></ol>
            <a class="btn p" href="http://habitnode.local/#link=${code}" target="_blank" rel="noreferrer">Connect this plan to my device</a></section>
        <section class="card"><h2>Your plan code</h2><p class="sec">Use it to open this plan on another phone or computer. Save it somewhere safe: it is the only way back to your plan, and anyone who has it can change your plan.</p>
            <input class="inp mono" id="code" value="${prettyCode()}" readonly aria-label="Plan code"><div class="acts"><button class="btn s" data-copy="code">Copy code</button><button class="btn s" data-copy="link">Copy link</button><span class="grow"></span><button class="btn d" data-delete-plan>Delete plan</button></div></section></div>`;
}

function summary(h) {
    const mine = plan.blocks.filter(b => b.habit === h.id);
    if (!mine.length) return 'No time blocks yet';
    return `${daysText(mine.reduce((w, b) => w | b.weekdays, 0))} · ${mine.map(b => clock(b.start)).join(', ')}`;
}

function draw() {
    const key = location.hash.slice(1), name = SCREENS[key] && !(onDevice && key === 'coach') ? key : 'dashboard', screen = SCREENS[name];
    const typed = $('#view form input')?.value;
    const old = $('#week'), scroll = old ? old.scrollTop : null;
    const focus = document.activeElement && document.activeElement.closest('#view') && [...document.activeElement.attributes].find(a => a.name.startsWith('data-') || a.name === 'name');
    document.title = `${screen.name} · HabitNode`;
    $('#title').textContent = screen.title();
    $('#subtitle').textContent = screen.sub();
    $('#cta').hidden = !screen.cta;
    $('#cta').textContent = screen.cta || '';
    document.querySelectorAll('#nav a').forEach(a => {
        a.classList.toggle('on', a.hash === `#${name}`);
        if (a.hash === `#${name}`) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    $('#view').innerHTML = `<div class="content">${screen.html()}</div>`;
    if ($('#week')) $('#week').scrollTop = scroll ?? 6 * HOUR_PX;
    if (typed && $('#view form input')) $('#view form input').value = typed;
    if ($('#msgs')) $('#msgs').scrollTop = $('#msgs').scrollHeight;
    if (focus) $(`#view [${focus.name}="${focus.value}"]`)?.focus({ preventScroll: true });

    const b = activeBlock();
    $('#dev-name').textContent = 'HabitNode Tag';
    $('#dev-dot').classList.toggle('live', deviceLive());
    $('#dev-now').textContent = !deviceLive() ? connection() : b ? `Now: ${habitOf(plan, b.habit).name}` : 'No active block';
    $('#alert').hidden = reachable;
    $('#alert').textContent = onDevice ? 'HabitNode is not reachable. Check that it has power and is on the same Wi-Fi.' : 'No connection to habitnode.net. You can look, but changes are not saved.';
    $('#user').hidden = onDevice;
    $('#user-name').textContent = plan.name || '';
    $('#user-initial').textContent = [...(plan.name || '?')][0].toUpperCase();
}

// Redraws only when something on the page would change.
function tick() {
    if (!plan || drag) return;
    rollDay(plan, today());  // the same as the device or habitnode.net is doing now
    // `now`, `rev` and `seen` move all the time; only what they mean is on the page.
    const key = JSON.stringify([{ ...plan, now: 0, rev: 0, seen: 0 }, connection(), minuteNow(), today(), reachable, location.hash, chat]);
    if (key === shownKey) return;
    shownKey = key;
    draw();
}

// ---------- Dialogs ----------
function openDialog(html, onSave) {
    const d = $('#dialog');
    d.innerHTML = `<form method="dialog">${html}</form>`;
    d.querySelector('form').addEventListener('submit', async e => {
        e.preventDefault();
        const button = d.querySelector('[type=submit]');
        button.disabled = true;
        const problem = await onSave(new FormData(e.target));
        button.disabled = false;
        if (problem) d.querySelector('.err').textContent = problem;
        else d.close();
    });
    d.querySelector('[data-close]')?.addEventListener('click', () => d.close());
    d.oncancel = null;
    d.showModal();
    return d;
}
const buttons = canDelete => `<p class="err" role="alert"></p><div class="acts">${canDelete ? '<button type="button" class="btn d" data-delete>Delete</button>' : ''}<span class="grow"></span><button type="button" class="btn s" data-close>Cancel</button><button type="submit" class="btn p">Save</button></div>`;

function onDelete(dialog, makeNext) {
    dialog.querySelector('[data-delete]')?.addEventListener('click', async () => {
        const problem = await savePlan(makeNext());
        if (problem) dialog.querySelector('.err').textContent = problem;
        else dialog.close();
    });
}

// `b` is an existing block, or a new one without an id.
function editBlock(b) {
    if (!plan.habits.length) { toast('Add a habit first.'); location.hash = 'habits'; return; }
    const d = openDialog(`<h2>${b.id ? 'Edit time block' : 'New time block'}</h2>
        <label class="f">Habit<select class="inp" name="habit">${plan.habits.map(h => `<option value="${h.id}" ${h.id === b.habit ? 'selected' : ''}>${esc(h.name)}</option>`).join('')}</select></label>
        <div class="row c2"><label class="f">Starts<input class="inp" type="time" name="start" value="${clock(b.start)}" required></label><label class="f">Ends<input class="inp" type="time" name="end" value="${clock(b.end % DAY)}" required></label></div>
        <fieldset><legend>Repeats on</legend><div class="chips">${WEEKDAYS.map((w, i) => `<label><input type="checkbox" name="day" value="${i}" ${b.weekdays >> i & 1 ? 'checked' : ''}><span>${w}</span></label>`).join('')}</div></fieldset>${buttons(b.id)}`, form => {
        const minutes = key => { const [h, m] = form.get(key).split(':').map(Number); return h * 60 + m; };
        const next = clone(plan), old = next.blocks.find(x => x.id === b.id), habitId = Number(form.get('habit'));
        const edited = {
            id: b.id || freeId(plan.blocks), habit: habitId, start: minutes('start'),
            end: minutes('end') || DAY,  // a time field has no 24:00, so 00:00 is midnight
            weekdays: form.getAll('day').reduce((w, i) => w | 1 << i, 0),
            // Moving a block to another habit clears its mark, as the device does.
            done: Boolean(old && old.done && old.habit === habitId),
        };
        next.blocks = [...next.blocks.filter(x => x.id !== edited.id), edited];
        return savePlan(next);
    });
    onDelete(d, () => { const next = clone(plan); next.blocks = next.blocks.filter(x => x.id !== b.id); return next; });
}

function newBlock(day, start, habitId) {
    start = Math.min(DAY - 30, start ?? Math.ceil((minuteNow() + 1) / 30) * 30);
    editBlock({ habit: habitId, start, end: start + 30, weekdays: 1 << (day ?? weekdayOf(today())) });
}

function editHabit(id) {
    const h = habitOf(plan, id), taken = plan.habits.filter(x => x !== h).map(x => x.color.toLowerCase());
    if (!h && plan.habits.length >= MAX_HABITS) return toast(`HabitNode holds up to ${MAX_HABITS} habits.`);
    const colors = { ...COLORS };
    if (h && !Object.values(COLORS).includes(h.color.toLowerCase())) colors['Current color'] = h.color;
    const chosen = h ? h.color.toLowerCase() : Object.values(COLORS).find(c => !taken.includes(c));
    const d = openDialog(`<h2>${h ? 'Edit habit' : 'New habit'}</h2>
        <label class="f">Name<input class="inp" name="name" value="${h ? esc(h.name) : ''}" autocomplete="off" required></label>
        <fieldset><legend>Color</legend><div class="chips sws">${Object.entries(colors).map(([n, c]) => `<label title="${n}"><input type="radio" name="color" value="${c}" aria-label="${n}" ${c.toLowerCase() === chosen ? 'checked' : taken.includes(c) ? 'disabled' : ''}><span style="--c:${c}"></span></label>`).join('')}</div></fieldset>
        ${h ? '<p class="sec">Deleting a habit also deletes its time blocks and history.</p>' : ''}${buttons(h)}`, form => {
        const next = clone(plan), values = { name: form.get('name').trim(), color: form.get('color') };
        if (h) Object.assign(habitOf(next, id), values);
        else next.habits.push({ ...habit(freeId(plan.habits)), ...values });
        return savePlan(next);
    });
    onDelete(d, () => {
        const next = clone(plan);
        next.habits = next.habits.filter(x => x.id !== id);
        next.blocks = next.blocks.filter(b => b.habit !== id);
        return next;
    });
}

// ---------- Plans on habitnode.net ----------
function makeCode() {
    // 25 random letters and digits: too many to guess.
    return Array.from(crypto.getRandomValues(new Uint8Array(25)), n => 'abcdefghijklmnopqrstuvwxyz234567'[n % 32]).join('');
}

// Plans from before habitnode.net saved them online are still in this browser.
function oldPreview() {
    const name = localStorage.getItem('habitnode_session');
    try { return { name, plan: name && upgrade(JSON.parse(localStorage.getItem(`habitnode_${name}`))) }; } catch { return { name }; }
}

function welcome(message = '') {
    const old = oldPreview();
    const d = openDialog(`<h2>Welcome to HabitNode</h2><p class="sec">Plan your week in colored blocks, with or without a device. No email or password needed.</p>
        <label class="f">Your name<input class="inp" name="name" maxlength="40" autocomplete="given-name" value="${esc(old.name || '')}"></label>
        ${old.plan ? '<p class="sec">The plan you made in this browser comes with you, and is saved on habitnode.net.</p>' : ''}
        <label class="f">Or open a plan you already have<input class="inp mono" name="code" placeholder="Plan code" autocomplete="off"></label>
        <p class="err" role="alert">${esc(message)}</p><div class="acts"><button type="submit" class="btn p grow">Start</button></div>`, async form => {
        const wanted = form.get('code').trim(), name = form.get('name').trim();
        if (!wanted && !name) return 'Type your name, or a plan code.';
        const before = code;
        code = wanted ? readCode(wanted) : makeCode();
        if (!code) return 'That code is not complete.';
        try {
            const state = wanted ? await api('state') : await api('create', { name, utcOffset: utcOffset(), plan: old.plan || undefined });
            openPlan(state);
            return '';
        } catch (e) {
            code = before;
            return e.status === 404 ? 'No plan has that code.' : e instanceof HttpError ? e.message : 'No connection. Try again.';
        }
    });
    d.oncancel = e => e.preventDefault();
}

function openPlan(state) {
    localStorage.setItem('habitnode_code', code);
    localStorage.removeItem('habitnode_session');
    reachable = true;
    chat = [];
    setPlan(state);
}

function signOut(message) {
    code = plan = null;
    localStorage.removeItem('habitnode_code');
    $('#view').replaceChildren();
    $('#user').hidden = true;
    shownKey = '';
    $('#dialog').close();
    welcome(message);
}

function ask(title, text, yes, action) {
    openDialog(`<h2>${title}</h2><p class="sec">${text}</p><p class="err" role="alert"></p><div class="acts"><span class="grow"></span><button type="button" class="btn s" data-close>Cancel</button><button type="submit" class="btn p">${yes}</button></div>`, action);
}

// ...#code=xxxxx opens a plan on habitnode.net; ...#link=xxxxx connects this device to one.
async function readLink() {
    const [, kind, text] = /^#(code|link)=(.+)$/.exec(location.hash) || [];
    if (!kind) return false;
    history.replaceState(null, '', location.pathname + (kind === 'link' ? '#devices' : ''));
    const wanted = readCode(text);
    if (!wanted) { toast('That link is not complete.'); return false; }
    if (kind === 'link' && onDevice) {
        ask('Connect to habitnode.net?', 'This HabitNode will follow the plan you just opened on habitnode.net. That plan replaces the one on the device.', 'Connect', () => link(wanted));
        return false;
    }
    if (kind !== 'code' || onDevice || wanted === code) return false;
    const open = async () => {
        const before = code;
        code = wanted;
        try { openPlan(await api('state')); return ''; } catch (e) { code = before; return e.status === 404 ? 'No plan has that code.' : 'No connection. Try again.'; }
    };
    if (code) { ask('Open another plan?', 'Your current plan stays online, but you need its code to open it again.', 'Open', open); return false; }
    const problem = await open();
    if (problem) toast(problem);
    return !problem;
}

async function link(wanted) {
    try {
        setPlan(await api('cloud', { code: wanted }));
        return '';
    } catch (e) { return e instanceof HttpError ? e.message : 'The device did not answer. Try again.'; }
}

// ---------- AI coach ----------
const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
const freeColor = habits => Object.values(COLORS).find(c => !habits.some(h => h.color.toLowerCase() === c)) || COLORS.White;
const colorFor = name => (plan.habits.find(h => sameName(h.name, name)) || { color: freeColor(plan.habits) }).color;

async function askCoach(goal) {
    const waiting = { text: 'Thinking…' };
    chat.push({ me: true, text: goal }, waiting);
    tick();
    try {
        const answer = await api('coach', { goal });
        waiting.text = answer.reply;
        waiting.blocks = answer.blocks;
    } catch (e) {
        waiting.text = e instanceof HttpError ? e.message : 'No connection. Try again.';
    }
    tick();
}

async function addSuggestion(message) {
    const next = clone(plan);
    for (const b of message.blocks) {
        let h = next.habits.find(x => sameName(x.name, b.name));
        if (!h) next.habits.push(h = habit(freeId(next.habits), b.name, freeColor(next.habits)));
        next.blocks.push(block(freeId(next.blocks), h.id, b.start, b.end, b.weekdays));
    }
    const problem = await savePlan(next);
    if (problem) return toast(problem);
    message.added = true;
    toast('Added to your schedule');
    tick();
}

// ---------- Dragging in the week ----------
const snap = (px, height = 0) => Math.max(0, Math.min(DAY - height, Math.round(px / HOUR_PX * 60 / SNAP) * SNAP));

function dragStart(e) {
    const node = e.target.closest('.sb, .pal');
    if (!node || e.button) return;
    const b = node.dataset.block && plan.blocks.find(x => x.id === Number(node.dataset.block));
    drag = { node, block: b, habit: Number(node.dataset.pal), x: e.clientX, y: e.clientY, start: b ? b.start : 0, moved: false };
    node.setPointerCapture(e.pointerId);
}

function dragMove(e) {
    if (!drag) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
    drag.moved = true;
    if (drag.block) {
        const { block: b, node } = drag;
        drag.start = snap(b.start * HOUR_PX / 60 + e.clientY - drag.y, b.end - b.start);
        document.querySelectorAll(`.sb[data-block="${b.id}"]`).forEach(n => {
            n.style.top = `${drag.start * HOUR_PX / 60 + 1}px`;
            n.classList.toggle('drag', n === node);
            const time = n.querySelector('em');
            if (time) time.textContent = `${clock(drag.start)}–${clock(drag.start + b.end - b.start)}`;
        });
        return;
    }
    if (!drag.ghost) {
        const h = habitOf(plan, drag.habit);
        drag.ghost = Object.assign(document.createElement('div'), { className: 'ghost', textContent: h.name });
        drag.ghost.style.setProperty('--c', h.color);
        document.body.append(drag.ghost);
    }
    drag.ghost.style.left = `${e.clientX}px`;
    drag.ghost.style.top = `${e.clientY}px`;
}

async function dragEnd(e) {
    if (!drag) return;
    const { block: b, habit: habitId, moved, start, ghost } = drag;
    ghost?.remove();
    drag = null;
    shownKey = '';
    if (e.type === 'pointercancel') return tick();
    if (!moved) {
        tick();
        return b ? editBlock(b) : newBlock(undefined, undefined, habitId);
    }
    const next = clone(plan);
    if (b) {
        const mine = next.blocks.find(x => x.id === b.id);
        if (!mine || start === b.start) return tick();
        mine.end += start - mine.start;
        mine.start = start;
    } else {
        const week = $('#week').getBoundingClientRect();
        const inside = e.clientX > week.left && e.clientX < week.right && e.clientY > week.top && e.clientY < week.bottom;
        const column = inside && [...document.querySelectorAll('.dcol')].find(c => { const r = c.getBoundingClientRect(); return e.clientX >= r.left && e.clientX < r.right; });
        if (!column) return tick();
        const at = snap(e.clientY - column.getBoundingClientRect().top, 30);
        next.blocks.push(block(freeId(plan.blocks), habitId, at, at + 30, 1 << column.dataset.day));
    }
    const problem = await savePlan(next);
    if (problem) toast(problem);
    tick();
}

// ---------- Start ----------
function onClick(e) {
    const t = e.target.closest('button, .dcol');
    if (!t || !plan) return;
    const d = t.dataset;
    if (d.done) toggleDone(Number(d.done));
    else if (d.lightView) change({ ...clone(plan), view: Number(d.lightView) }, 'view', { view: Number(d.lightView) });
    else if (d.light) change({ ...clone(plan), light: Number(d.light) }, 'view', { light: Number(d.light) });
    else if (d.habit) editHabit(d.habit === 'new' ? null : Number(d.habit));
    else if (d.add) addSuggestion(chat[Number(d.add)]);
    else if ('unlink' in d) ask('Disconnect from habitnode.net?', 'The device keeps its plan, but changes no longer sync.', 'Disconnect', () => link(''));
    else if (d.copy) navigator.clipboard.writeText(d.copy === 'code' ? prettyCode() : `${location.origin}/dash/#code=${code}`).then(() => toast('Copied'), () => $('#code').select());
    else if ('deletePlan' in d) ask('Delete this plan?', 'This deletes your habits, schedule and history from habitnode.net. It cannot be undone.', 'Delete', async () => {
        try { await api('delete', {}); } catch { return 'Not deleted. Try again.'; }
        setTimeout(signOut);
        return '';
    });
    else if (d.day) newBlock(Number(d.day), Math.floor((e.clientY - t.getBoundingClientRect().top) / HOUR_PX * 2) * 30);
    // Pointer clicks on blocks and habits end in dragEnd(); this is the keyboard.
    else if (e.detail === 0 && d.block) editBlock(plan.blocks.find(b => b.id === Number(d.block)));
    else if (e.detail === 0 && d.pal) newBlock(undefined, undefined, Number(d.pal));
}

async function start() {
    const mark = ['Blue', 'Blue', 'Yellow', 'Blue', 'Red', 'Yellow', 'Blue', 'Yellow', 'Green', 'Red', 'Yellow', 'Blue', 'Red', 'Green', '', ''];
    $('#logo-mark').innerHTML = `<svg width="32" height="32" viewBox="0 0 100 100" aria-hidden="true"><rect width="100" height="100" rx="22" fill="#1E232E"/>${mark.map((c, i) => `<rect x="${10.7 + i % 4 * 20.87}" y="${10.7 + Math.floor(i / 4) * 20.87}" width="16.7" height="16.7" rx="3.2" fill="${{ Blue: '#2F6BFF', Yellow: '#F2B705', Red: '#E5484D', Green: '#2E9E6B' }[c] || '#3A4452'}"/>`).join('')}</svg>`;
    $('#nav').innerHTML = Object.entries(SCREENS).map(([k, s]) => `<a href="#${k}">${icon(k, 20)}${s.name}</a>`).join('');
    $('#switch-user').innerHTML = icon('out', 18, 'var(--mute)');
    $('#switch-user').addEventListener('click', () => ask('Sign out on this browser?', `Your plan stays online. To open it again you need its code: <b class="mono">${prettyCode()}</b>`, 'Sign out', () => { setTimeout(signOut); return ''; }));
    $('#cta').addEventListener('click', () => location.hash === '#habits' ? editHabit(null) : newBlock());
    const view = $('#view');
    view.addEventListener('click', onClick);
    view.addEventListener('pointerdown', dragStart);
    view.addEventListener('pointermove', dragMove);
    view.addEventListener('pointerup', dragEnd);
    view.addEventListener('pointercancel', dragEnd);
    view.addEventListener('submit', async e => {
        e.preventDefault();
        const input = e.target.querySelector('input'), text = input.value.trim();
        if (!text) return;
        if (e.target.id === 'ask') { input.value = ''; askCoach(text); return; }
        const wanted = readCode(text), problem = wanted ? await link(wanted) : 'That code is not complete.';
        if (problem) toast(problem);
    });
    addEventListener('hashchange', async () => { await readLink(); tick(); scrollTo(0, 0); });
    setInterval(tick, 1000);

    try {
        onDevice = (await api('state')).device === 'habitnode';
    } catch (e) {
        // The device answers with its own page, so no answer there is only a slow device.
        onDevice = /^(habitnode\.local|\d+\.\d+\.\d+\.\d+)$/.test(location.hostname) && location.port === '';
    }
    if (onDevice) $('#nav a[href="#coach"]').remove();
    else code = readCode(localStorage.getItem('habitnode_code') || '') || null;
    const opened = await readLink();
    if (onDevice || code) { if (!opened) await poll(); } else welcome();
    setInterval(() => { if (!document.hidden) poll(); }, onDevice ? 5000 : 10000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
}
start();
