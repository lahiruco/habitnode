// Made by tools/embed_dashboard.py. Edit landing/dash/ and run it again.
#pragma once
#include <Arduino.h>

const char DASHBOARD_HTML[] PROGMEM = R"HNODE(<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>HabitNode</title>
    <link rel="stylesheet" href="styles.css">
    <link href="https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;600;800&display=swap" rel="stylesheet">
</head>
<body>
    <div id="login-modal" class="modal-overlay">
        <form id="login-form" class="modal-content glass-panel login-panel">
            <div class="logo modal-logo"><div class="logo-dot"></div><h2>HabitNode</h2></div>
            <p class="modal-subtitle">No device here, so this is a preview. Your plan is saved in this browser only.</p>
            <input type="text" id="username-input" placeholder="Profile name" aria-label="Profile name" autocomplete="off" required>
            <button class="primary-btn">Open preview</button>
        </form>
    </div>

    <div id="settings-modal" class="modal-overlay">
        <div class="modal-content glass-panel settings-panel" role="dialog" aria-label="Edit plan">
            <div class="settings-header">
                <h2>Edit plan</h2>
                <button id="close-settings-btn" class="icon-btn" aria-label="Close without saving">&times;</button>
            </div>
            <div class="settings-body">
                <div class="settings-section">
                    <div class="section-title"><h3>Habits</h3><button id="add-habit-btn" class="text-btn">+ Add habit</button></div>
                    <div id="habits-editor-list" class="editor-list"></div>
                </div>
                <div class="settings-section">
                    <div class="section-title"><h3>Time blocks</h3><button id="add-schedule-btn" class="text-btn">+ Add block</button></div>
                    <div id="schedule-editor-list" class="editor-list"></div>
                </div>
            </div>
            <div class="settings-footer">
                <p id="settings-error" class="error-text" role="alert"></p>
                <button id="save-settings-btn" class="primary-btn">Save</button>
            </div>
        </div>
    </div>

    <div class="dashboard">
        <header>
            <div class="logo"><div class="logo-dot"></div><h1>HabitNode</h1></div>
            <div class="header-controls">
                <span id="current-username"></span>
                <button id="open-settings-btn" class="icon-btn header-btn" title="Edit plan" aria-label="Edit plan">⚙️</button>
                <button id="logout-btn" class="icon-btn header-btn" title="Switch profile" aria-label="Switch profile">🔌</button>
                <div class="time-display" id="time-display">00:00:00</div>
            </div>
        </header>
        <p id="notice" class="error-text" role="status"></p>

        <main>
            <section class="active-habit glass-panel">
                <div class="status-badge"><span class="live-indicator" id="live-indicator"></span><span id="connection">Connecting</span></div>
                <h2 id="active-name">HabitNode</h2>
                <div class="progress-ring-container">
                    <svg class="progress-ring" width="300" height="300" aria-hidden="true">
                        <circle class="progress-ring__circle" stroke="rgba(255,255,255,0.05)" stroke-width="12" fill="transparent" r="140" cx="150" cy="150" />
                        <circle class="progress-ring__circle breathe" id="progress-circle" stroke="#333" stroke-width="12" fill="transparent" r="140" cx="150" cy="150" stroke-dasharray="879.6" stroke-dashoffset="879.6" />
                    </svg>
                    <div class="progress-text"><span id="progress-value">0</span><span class="percent">%</span></div>
                </div>
                <button id="done-btn" class="primary-btn done-btn" hidden>Mark done</button>
            </section>

            <div class="side-panel">
                <section class="matrix-view glass-panel">
                    <h3>Lights</h3>
                    <div class="matrix-grid" id="matrix-grid"></div>
                    <div class="view-switch" id="view-switch" role="group" aria-label="Light view">
                        <button data-view="0">Full glow</button>
                        <button data-view="1">Progress</button>
                        <button data-view="2">Days</button>
                    </div>
                </section>
                <section class="schedule-view glass-panel">
                    <h3>Today</h3>
                    <p class="hint">Drag a block to move it, or drag its bottom edge to change its length. Click an empty time to add one.</p>
                    <div class="day-scroll" id="day-scroll"><div class="day" id="day"></div></div>
                </section>
            </div>
        </main>
    </div>
    <script src="app.js"></script>
</body>
</html>
)HNODE";

const char DASHBOARD_JS[] PROGMEM = R"HNODE(// The HabitNode dashboard. The device serves this page at http://habitnode.local
// and the page then reads and changes the device through /api. Opened anywhere
// else, it is a preview that keeps its plan in this browser.
const DAY = 1440, SNAP = 15, LEDS = 16, MAX_HABITS = 12, MAX_BLOCKS = 24, NAME_BYTES = 72;
const PX_PER_MINUTE = 0.8;
const $ = id => document.getElementById(id);

const DEFAULT_PLAN = {
    view: 0,
    habits: [
        { id: 1, name: 'Drink water', color: '#2f6bff', days: 0 },
        { id: 2, name: 'Workout', color: '#ffc400', days: 0 },
        { id: 3, name: 'Deep work', color: '#ff3b30', days: 0 },
        { id: 4, name: 'Clean room', color: '#22c55e', days: 0 },
    ],
    blocks: [
        { id: 1, habit: 4, start: 480, end: 510, done: false },
        { id: 2, habit: 3, start: 540, end: 720, done: false },
        { id: 3, habit: 2, start: 1020, end: 1080, done: false },
    ],
};

let plan = null;        // what the page shows
let draft = null;       // the copy being edited in settings
let onDevice = false;
let reachable = false;
let user = null;        // preview profile
let drag = null;
let busy = 0;           // saves in flight; polling must not overwrite them

// ---------- Helpers ----------
const clone = x => JSON.parse(JSON.stringify(x));
const pad = n => String(n).padStart(2, '0');
const clock = m => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
const utcOffset = () => -new Date().getTimezoneOffset();
const minuteNow = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const today = () => Math.floor((Date.now() / 60000 + utcOffset()) / DAY);
const habitOf = (p, id) => p.habits.find(h => h.id === id);
const activeBlock = () => plan.blocks.find(b => minuteNow() >= b.start && minuteNow() < b.end);

function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
}

// An id that is not in any of the lists, so new items never inherit old history.
function freeId(...lists) {
    const used = new Set(lists.flat().map(x => x.id));
    for (let i = 1; i < 256; i++) if (!used.has(i)) return i;
    throw new Error('No free id');
}

// The same rules as planError() in HabitCore.h, in words for people.
function planProblem(p) {
    if (p.habits.length > MAX_HABITS) return `HabitNode holds up to ${MAX_HABITS} habits.`;
    if (p.blocks.length > MAX_BLOCKS) return `HabitNode holds up to ${MAX_BLOCKS} time blocks.`;
    for (const h of p.habits) {
        if (!h.name.trim()) return 'Give every habit a name.';
        if (new TextEncoder().encode(h.name).length > NAME_BYTES) return `"${h.name}" is too long.`;
    }
    const sorted = [...p.blocks].sort((a, b) => a.start - b.start);
    for (const [i, b] of sorted.entries()) {
        if (!(b.start >= 0 && b.end <= DAY && b.start < b.end))
            return 'Each block must end after it starts. For a block past midnight, add two blocks.';
        if (i && b.start < sorted[i - 1].end)
            return `The blocks at ${clock(sorted[i - 1].start)} and ${clock(b.start)} overlap.`;
    }
    return '';
}

function refreshToday(p) {
    for (const h of p.habits) {
        const mine = p.blocks.filter(b => b.habit === h.id);
        const kept = mine.length > 0 && mine.every(b => b.done);
        h.days = ((h.days & ~1) | (kept ? 1 : 0)) >>> 0;
    }
}

function rollDay(p) {
    const now = today();
    if (p.day === now) return false;
    if (p.day && now > p.day) {
        const gap = now - p.day;
        p.habits.forEach(h => { h.days = gap >= 32 ? 0 : (h.days << gap) >>> 0; });
        p.blocks.forEach(b => { b.done = false; });
    }
    p.day = now;
    return true;
}

// Plans saved by the first dashboard used whole hours and list positions.
function upgrade(saved) {
    if (!saved.schedule) return saved;
    const hex = n => pad(Number(n).toString(16));
    const blocks = [];
    [...saved.schedule].sort((a, b) => a.StartHour - b.StartHour).forEach(s => {
        const start = Math.max(s.StartHour * 60, blocks.length ? blocks[blocks.length - 1].end : 0);
        if (saved.habits[s.HabitIndex] && start < s.EndHour * 60)
            blocks.push({ id: blocks.length + 1, habit: s.HabitIndex + 1, start, end: s.EndHour * 60, done: false });
    });
    return {
        view: 0,
        habits: saved.habits.map((h, i) => ({ id: i + 1, name: h.Name, color: `#${hex(h.R)}${hex(h.G)}${hex(h.B)}`, days: 0 })),
        blocks,
    };
}

// ---------- Device and preview storage ----------
async function api(path, body) {
    const options = body
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : {};
    const r = await fetch(`/api/${path}`, { ...options, signal: AbortSignal.timeout(6000) });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || `Error ${r.status}`);
    return data;
}

function setPlan(next) {
    plan = next;
    plan.blocks.sort((a, b) => a.start - b.start);
    drawDay();
    tick();
}

const savePreview = () => localStorage.setItem(`habitnode_${user}`, JSON.stringify(plan));

// Shows the change at once, then sends it. If the device refuses, puts the old plan back.
async function change(next, path, body) {
    const before = plan;
    refreshToday(next);
    setPlan(next);
    if (!onDevice) { savePreview(); return ''; }
    busy++;
    try {
        const saved = await api(path, body);
        reachable = true;
        if (busy === 1) setPlan(saved);
        $('notice').textContent = '';
        return '';
    } catch (e) {
        setPlan(before);
        const text = `Not saved to HabitNode: ${e.message}`;
        $('notice').textContent = text;
        return text;
    } finally {
        busy--;
    }
}

function savePlan(next) {
    return change(next, 'config', {
        utcOffset: utcOffset(),
        habits: next.habits.map(({ id, name, color }) => ({ id, name, color })),
        blocks: next.blocks.map(({ id, habit, start, end }) => ({ id, habit, start, end })),
    });
}

async function poll() {
    if (busy || drag) return;
    try {
        const state = await api('state');
        reachable = true;
        if (busy || drag) return;
        if (!state.timeKnown || state.utcOffset !== utcOffset())
            await api('time', { epoch: Math.floor(Date.now() / 1000), utcOffset: utcOffset() });
        setPlan(state);
    } catch {
        reachable = false;
        tick();
    }
}

// ---------- Main screen ----------
// The same picture as render() in HabitCore.h.
function ledLevels(block, habit) {
    const lit = block.done ? LEDS : 1 + Math.floor((minuteNow() - block.start) * LEDS / (block.end - block.start));
    return Array.from({ length: LEDS }, (_, i) => {
        if (plan.view === 1) return i < lit ? 1 : 0.15;
        if (plan.view === 2) return (habit.days >>> (LEDS - 1 - i)) & 1 ? 1 : 0.15;
        return block.done ? 1 : 0.6;
    });
}

function tick() {
    if (!plan) return;
    if (!onDevice && rollDay(plan)) { refreshToday(plan); savePreview(); drawDay(); }
    const d = new Date();
    $('time-display').textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    $('connection').textContent = !onDevice ? 'Preview, no device' : reachable ? 'Connected' : 'Device not reachable';
    $('live-indicator').classList.toggle('on', onDevice && reachable);

    const block = activeBlock(), habit = block && habitOf(plan, block.habit);
    const color = habit ? habit.color : '#333333';
    document.documentElement.style.setProperty('--active-color', habit ? color : '#2a2a30');
    $('active-name').textContent = habit ? habit.name : 'Nothing planned now';
    const seconds = minuteNow() * 60 + d.getSeconds();
    const part = !habit ? 0 : block.done ? 1 : (seconds - block.start * 60) / ((block.end - block.start) * 60);
    $('progress-value').textContent = Math.floor(part * 100);
    $('progress-circle').setAttribute('stroke', color);
    $('progress-circle').setAttribute('stroke-dashoffset', 879.6 * (1 - part));
    $('done-btn').hidden = !habit;
    $('done-btn').textContent = block && block.done ? 'Done. Undo?' : 'Mark done';

    const levels = habit ? ledLevels(block, habit) : [];
    [...$('matrix-grid').children].forEach((led, i) => {
        led.classList.toggle('active', Boolean(habit));
        led.style.opacity = habit ? levels[i] : 1;
    });
    document.querySelectorAll('#view-switch button').forEach(b =>
        b.setAttribute('aria-pressed', Number(b.dataset.view) === plan.view));
    const line = document.querySelector('.now-line');
    if (line) line.style.top = `${minuteNow() * PX_PER_MINUTE}px`;
    document.querySelectorAll('.day-block').forEach(n =>
        n.classList.toggle('current', Boolean(block) && Number(n.dataset.id) === block.id));
}

function toggleDone(id) {
    const next = clone(plan), b = next.blocks.find(x => x.id === id);
    if (!b) return;
    b.done = !b.done;
    change(next, 'done', { block: id, done: b.done });
}

// ---------- Day calendar ----------
function drawDay() {
    const day = $('day');
    day.replaceChildren();
    day.style.height = `${DAY * PX_PER_MINUTE}px`;
    for (let h = 0; h < 24; h++) {
        const row = el('div', { className: 'hour', textContent: clock(h * 60) });
        row.style.top = `${h * 60 * PX_PER_MINUTE}px`;
        day.append(row);
    }
    for (const b of plan.blocks) {
        const habit = habitOf(plan, b.habit);
        if (!habit) continue;
        const check = el('button', { className: 'block-check', textContent: b.done ? '✓' : '' });
        check.setAttribute('aria-label', `${habit.name} at ${clock(b.start)}, ${b.done ? 'done' : 'not done'}`);
        check.addEventListener('click', () => toggleDone(b.id));
        const label = el('span', { className: 'block-label', textContent: `${habit.name}  ${clock(b.start)}–${clock(b.end)}` });
        const node = el('div', { className: 'day-block' + (b.done ? ' done' : '') }, check, label, el('div', { className: 'block-edge' }));
        node.dataset.id = b.id;
        node.style.setProperty('--item-color', habit.color);
        place(node, b);
        day.append(node);
    }
    day.append(el('div', { className: 'now-line' }));
}

function place(node, b) {
    node.style.top = `${b.start * PX_PER_MINUTE}px`;
    node.style.height = `${(b.end - b.start) * PX_PER_MINUTE}px`;
}

function dragStart(e) {
    const node = e.target.closest('.day-block');
    if (!node || e.target.closest('.block-check') || e.button) return;
    const b = plan.blocks.find(x => x.id === Number(node.dataset.id));
    drag = { node, block: clone(b), from: clone(b), y: e.clientY, resize: e.target.classList.contains('block-edge') };
    node.setPointerCapture(e.pointerId);
    node.classList.add('dragging');
}

function dragMove(e) {
    if (!drag) return;
    const by = Math.round((e.clientY - drag.y) / PX_PER_MINUTE / SNAP) * SNAP;
    const { block, from } = drag;
    if (drag.resize) {
        block.end = Math.min(DAY, Math.max(from.start + SNAP, from.end + by));
    } else {
        const length = from.end - from.start;
        block.start = Math.min(DAY - length, Math.max(0, from.start + by));
        block.end = block.start + length;
    }
    place(drag.node, block);
    drag.node.querySelector('.block-label').textContent =
        `${habitOf(plan, block.habit).name}  ${clock(block.start)}–${clock(block.end)}`;
}

function dragEnd(e) {
    if (!drag) return;
    const { block, from } = drag;
    drag = null;
    const next = clone(plan);
    const i = next.blocks.findIndex(b => b.id === block.id);
    const moved = block.start !== from.start || block.end !== from.end;
    if (e.type === 'pointercancel' || !moved || i < 0) return drawDay();
    next.blocks[i] = { ...next.blocks[i], start: block.start, end: block.end };
    const problem = planProblem(next);
    $('notice').textContent = problem;
    if (problem) return drawDay();
    savePlan(next);
}

function addAt(e) {
    if (e.target.closest('.day-block') || !plan.habits.length) return;
    const minute = (e.clientY - $('day').getBoundingClientRect().top) / PX_PER_MINUTE;
    const start = Math.min(DAY - SNAP, Math.max(0, Math.floor(minute / 30) * 30));
    const later = plan.blocks.filter(b => b.end > start).map(b => b.start);
    const end = Math.min(start + 30, DAY, ...later.filter(s => s > start));
    openSettings({ start, end });
}

// ---------- Plan editor. It works on `draft`, so nothing is lost or saved early. ----------
function openSettings(block) {
    draft = clone(plan);
    if (block) draft.blocks.push({ id: freeId(draft.blocks), habit: draft.habits[0].id, done: false, ...block });
    $('settings-error').textContent = '';
    drawEditor();
    $('settings-modal').classList.add('active');
    if (block) $('schedule-editor-list').lastElementChild.scrollIntoView({ block: 'center' });
}

function closeSettings() {
    $('settings-modal').classList.remove('active');
    draft = null;
}

function drawEditor() {
    $('habits-editor-list').replaceChildren(...draft.habits.map(h => {
        const name = el('input', { type: 'text', value: h.name, placeholder: 'Habit name', className: 'habit-name-input' });
        const color = el('input', { type: 'color', value: h.color, className: 'color-picker' });
        const remove = el('button', { className: 'delete-btn', textContent: '×' });
        name.setAttribute('aria-label', 'Habit name');
        color.setAttribute('aria-label', 'Color');
        remove.setAttribute('aria-label', `Delete ${h.name} and its time blocks`);
        name.addEventListener('input', () => { h.name = name.value; });
        name.addEventListener('change', drawEditor);
        color.addEventListener('input', () => { h.color = color.value; });
        remove.addEventListener('click', () => {
            draft.habits = draft.habits.filter(x => x !== h);
            draft.blocks = draft.blocks.filter(b => b.habit !== h.id);
            drawEditor();
        });
        return el('div', { className: 'editor-item' }, name, color, remove);
    }));

    $('schedule-editor-list').replaceChildren(...draft.blocks.map(b => {
        const pick = el('select', {}, ...draft.habits.map(h => el('option', { value: h.id, textContent: h.name, selected: h.id === b.habit })));
        pick.setAttribute('aria-label', 'Habit');
        pick.addEventListener('change', () => { b.habit = Number(pick.value); });
        const time = (key, label) => {
            // A time field has no 24:00, so an end of 00:00 means midnight.
            const input = el('input', { type: 'time', value: clock(b[key] % DAY), required: true });
            input.setAttribute('aria-label', label);
            input.addEventListener('input', () => {
                const [h, m] = input.value.split(':').map(Number);
                b[key] = input.value ? h * 60 + m : NaN;
                if (key === 'end' && b.end === 0) b.end = DAY;
            });
            return input;
        };
        const remove = el('button', { className: 'delete-btn', textContent: '×' });
        remove.setAttribute('aria-label', 'Delete block');
        remove.addEventListener('click', () => { draft.blocks = draft.blocks.filter(x => x !== b); drawEditor(); });
        return el('div', { className: 'editor-item' }, pick,
            el('div', { className: 'time-selects' }, time('start', 'Start'), 'to', time('end', 'End')), remove);
    }));
    $('add-schedule-btn').disabled = draft.habits.length === 0;
}

function addHabit() {
    draft.habits.push({ id: freeId(draft.habits, plan.habits), name: '', color: '#2f6bff', days: 0 });
    drawEditor();
    $('habits-editor-list').lastElementChild.querySelector('input').focus();
}

function addBlock() {
    const start = Math.min(DAY - 30, Math.max(0, ...draft.blocks.map(b => b.end || 0)));
    draft.blocks.push({ id: freeId(draft.blocks, plan.blocks), habit: draft.habits[0].id, start, end: start + 30, done: false });
    drawEditor();
}

async function saveSettings() {
    const next = clone(draft);
    next.habits.forEach(h => { h.name = h.name.trim(); });
    // Moving a block to another habit clears its mark, as the device does.
    next.blocks.forEach(b => {
        const old = plan.blocks.find(x => x.id === b.id);
        b.done = Boolean(old && old.habit === b.habit && old.done);
    });
    const problem = planProblem(next);
    if (problem) { $('settings-error').textContent = problem; return; }
    $('save-settings-btn').disabled = true;
    const error = await savePlan(next);
    $('save-settings-btn').disabled = false;
    if (error) $('settings-error').textContent = error;
    else closeSettings();
}

// ---------- Start ----------
function openPreview(name) {
    user = name;
    localStorage.setItem('habitnode_session', name);
    $('current-username').textContent = name;
    $('login-modal').classList.remove('active');
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(`habitnode_${name}`)); } catch { /* unreadable: start again */ }
    const next = saved && saved.habits ? upgrade(saved) : clone(DEFAULT_PLAN);
    rollDay(next);
    setPlan(next);
    savePreview();
    showNow();
}

const showNow = () => { $('day-scroll').scrollTop = minuteNow() * PX_PER_MINUTE - 120; };

async function start() {
    for (let i = 0; i < LEDS; i++) $('matrix-grid').append(el('div', { className: 'led' }));
    $('open-settings-btn').addEventListener('click', () => plan && openSettings());
    $('close-settings-btn').addEventListener('click', closeSettings);
    $('save-settings-btn').addEventListener('click', saveSettings);
    $('add-habit-btn').addEventListener('click', addHabit);
    $('add-schedule-btn').addEventListener('click', addBlock);
    $('done-btn').addEventListener('click', () => { const b = activeBlock(); if (b) toggleDone(b.id); });
    $('view-switch').addEventListener('click', e => {
        if (!e.target.dataset.view || !plan) return;
        const view = Number(e.target.dataset.view);
        change({ ...clone(plan), view }, 'view', { view });
    });
    $('day').addEventListener('pointerdown', dragStart);
    $('day').addEventListener('pointermove', dragMove);
    $('day').addEventListener('pointerup', dragEnd);
    $('day').addEventListener('pointercancel', dragEnd);
    $('day').addEventListener('click', addAt);
    $('login-form').addEventListener('submit', e => {
        e.preventDefault();
        const name = $('username-input').value.trim();
        if (name) openPreview(name);
    });
    $('logout-btn').addEventListener('click', () => {
        localStorage.removeItem('habitnode_session');
        $('login-modal').classList.add('active');
    });

    setInterval(tick, 1000);
    try {
        onDevice = location.protocol.startsWith('http') && (await api('state')).device === 'habitnode';
    } catch { onDevice = false; }
    // The device serves this page, so a slow first answer there is not a preview.
    if (!onDevice && /^(habitnode\.local|\d+\.\d+\.\d+\.\d+)$/.test(location.hostname) && location.port === '') onDevice = true;
    if (onDevice) {
        $('logout-btn').hidden = true;
        $('save-settings-btn').textContent = 'Save to HabitNode';
        await poll();
        if (plan) showNow();
        setInterval(poll, 5000);
        return;
    }
    const session = localStorage.getItem('habitnode_session');
    if (session) openPreview(session);
    else $('login-modal').classList.add('active');
}
start();
)HNODE";

const char DASHBOARD_CSS[] PROGMEM = R"HNODE(:root {
    --bg-dark: #09090b;
    --panel-bg: rgba(25, 25, 30, 0.4);
    --panel-border: rgba(255, 255, 255, 0.05);
    --text-main: #ffffff;
    --text-muted: #888899;
}

* {
    box-sizing: border-box;
    margin: 0;
    padding: 0;
}

body {
    font-family: 'Outfit', sans-serif;
    background-color: var(--bg-dark);
    background-image:
        radial-gradient(circle at 15% 50%, rgba(0, 150, 255, 0.03), transparent 25%),
        radial-gradient(circle at 85% 30%, rgba(200, 0, 255, 0.03), transparent 25%);
    color: var(--text-main);
    min-height: 100vh;
    display: flex;
    justify-content: center;
    align-items: center;
}

.dashboard {
    width: 100%;
    max-width: 1100px;
    display: flex;
    flex-direction: column;
    gap: 2rem;
    padding: 2rem;
}

header {
    display: flex;
    justify-content: space-between;
    align-items: center;
}

.header-controls {
    display: flex;
    align-items: center;
    gap: 1.5rem;
}

#current-username {
    color: #fff;
    font-weight: 600;
}

.header-btn {
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid var(--panel-border);
    border-radius: 50%;
    width: 40px;
    height: 40px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 1.2rem;
    cursor: pointer;
    transition: all 0.3s ease;
}

.header-btn:hover {
    background: rgba(255, 255, 255, 0.15);
    transform: translateY(-2px);
    box-shadow: 0 5px 15px rgba(0, 0, 0, 0.3);
}

.icon-btn {
    background: none;
    border: none;
    color: var(--text-main);
    cursor: pointer;
    font-size: 1.5rem;
}

.logo {
    display: flex;
    align-items: center;
    gap: 12px;
}

.logo-dot {
    width: 12px;
    height: 12px;
    background: #fff;
    border-radius: 50%;
    box-shadow: 0 0 15px rgba(255, 255, 255, 0.7);
}

header h1 {
    font-size: 1.5rem;
    font-weight: 600;
    letter-spacing: 2px;
    text-transform: uppercase;
}

.time-display {
    font-size: 2rem;
    font-weight: 300;
    font-variant-numeric: tabular-nums;
    color: var(--text-muted);
}

main {
    display: grid;
    grid-template-columns: 1.2fr 1fr;
    gap: 2rem;
}

@media (max-width: 900px) {
    main {
        grid-template-columns: 1fr;
    }
}

.glass-panel {
    background: var(--panel-bg);
    border: 1px solid var(--panel-border);
    border-radius: 24px;
    padding: 2.5rem;
    backdrop-filter: blur(24px);
    -webkit-backdrop-filter: blur(24px);
    box-shadow: 0 20px 40px rgba(0, 0, 0, 0.4);
    position: relative;
}

.active-habit {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    position: relative;
    overflow: hidden;
    min-height: 500px;
}

.active-habit::before {
    content: '';
    position: absolute;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    width: 350px;
    height: 350px;
    background: var(--active-color, #0096FF);
    opacity: 0.1;
    filter: blur(100px);
    border-radius: 50%;
    z-index: 0;
    transition: background 1.5s ease;
}

.status-badge {
    position: absolute;
    top: 2rem;
    left: 2.5rem;
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 0.8rem;
    font-weight: 600;
    letter-spacing: 1px;
    color: var(--text-muted);
    background: rgba(0, 0, 0, 0.5);
    padding: 6px 14px;
    border-radius: 100px;
    border: 1px solid var(--panel-border);
    z-index: 2;
}

.live-indicator {
    width: 8px;
    height: 8px;
    background: #ff3b30;
    border-radius: 50%;
    box-shadow: 0 0 10px #ff3b30;
    animation: pulseLive 2s infinite;
}

@keyframes pulseLive {
    0% {
        transform: scale(1);
        opacity: 1;
    }

    50% {
        transform: scale(1.3);
        opacity: 0.4;
    }

    100% {
        transform: scale(1);
        opacity: 1;
    }
}

#active-name {
    font-size: 3rem;
    font-weight: 800;
    z-index: 1;
    margin-bottom: 2.5rem;
    text-align: center;
    text-shadow: 0 0 30px rgba(255, 255, 255, 0.1);
}

.progress-ring-container {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 1;
}

.progress-ring {
    transform: rotate(-90deg);
}

.progress-ring__circle {
    transition: stroke-dashoffset 1.5s cubic-bezier(0.4, 0, 0.2, 1), stroke 1.5s ease;
}

.breathe {
    animation: breatheEffect 4s ease-in-out infinite;
    transform-origin: center;
}

@keyframes breatheEffect {
    0% {
        filter: drop-shadow(0 0 8px var(--active-color, #0096FF)) brightness(1);
    }

    50% {
        filter: drop-shadow(0 0 20px var(--active-color, #0096FF)) brightness(1.2);
    }

    100% {
        filter: drop-shadow(0 0 8px var(--active-color, #0096FF)) brightness(1);
    }
}

.progress-text {
    position: absolute;
    font-size: 5rem;
    font-weight: 300;
    display: flex;
    align-items: baseline;
    text-shadow: 0 0 20px rgba(255, 255, 255, 0.2);
}

.percent {
    font-size: 2rem;
    color: var(--text-muted);
    margin-left: 5px;
}

.side-panel {
    display: flex;
    flex-direction: column;
    gap: 2rem;
}

.matrix-view {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1.5rem;
}

.matrix-view h3,
.schedule-view h3 {
    font-size: 1.1rem;
    font-weight: 400;
    color: var(--text-muted);
    align-self: flex-start;
    letter-spacing: 1px;
}

.matrix-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 16px;
    background: #000;
    padding: 30px;
    border-radius: 20px;
    box-shadow: inset 0 0 30px rgba(0, 0, 0, 0.8), 0 20px 40px rgba(0, 0, 0, 0.5);
    border: 1px solid #1a1a1a;
}

.led {
    width: 24px;
    height: 24px;
    border-radius: 50%;
    background: #0a0a0a;
    box-shadow: inset 0 2px 5px rgba(0, 0, 0, 0.8);
    transition: background 1s ease, box-shadow 1s ease;
    position: relative;
}

/* Glass dome effect over the LED */
.led::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 4px;
    width: 8px;
    height: 6px;
    background: rgba(255, 255, 255, 0.3);
    border-radius: 50% 50% 0 0;
    transform: rotate(-30deg);
}

.led.active {
    background: var(--active-color, #0096FF);
    box-shadow: 0 0 20px var(--active-color, #0096FF), inset 0 0 10px rgba(255, 255, 255, 0.8);
    animation: ledBreathe 4s ease-in-out infinite;
}

@keyframes ledBreathe {
    0% {
        transform: scale(1);
        filter: brightness(0.9);
    }

    50% {
        transform: scale(1.03);
        filter: brightness(1.1);
    }

    100% {
        transform: scale(1);
        filter: brightness(0.9);
    }
}

.schedule-view {
    flex-grow: 1;
}

/* Modals & Overlays */
.modal-overlay {
    position: fixed;
    top: 0;
    left: 0;
    width: 100vw;
    height: 100vh;
    background: rgba(0, 0, 0, 0.8);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    z-index: 100;
    display: flex;
    justify-content: center;
    align-items: center;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.4s ease;
}

.modal-overlay.active {
    opacity: 1;
    pointer-events: all;
}

.modal-content {
    transform: translateY(20px);
    transition: transform 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275);
    width: 90%;
}

.modal-overlay.active .modal-content {
    transform: translateY(0);
}

.login-panel {
    max-width: 400px;
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 1.5rem;
    padding: 3rem;
}

.modal-logo {
    margin-bottom: 0.5rem;
}

.modal-subtitle {
    color: var(--text-muted);
    font-size: 0.9rem;
    margin-bottom: 1rem;
}

input[type="text"],
input[type="time"],
select {
    width: 100%;
    padding: 1rem 1.2rem;
    background: rgba(0, 0, 0, 0.3);
    border: 1px solid var(--panel-border);
    border-radius: 12px;
    color: #fff;
    font-family: 'Outfit', sans-serif;
    font-size: 1rem;
    outline: none;
    transition: all 0.3s ease;
}

input[type="text"]:focus,
select:focus {
    border-color: rgba(255, 255, 255, 0.3);
    box-shadow: 0 0 15px rgba(255, 255, 255, 0.1);
}

.primary-btn {
    width: 100%;
    padding: 1rem;
    background: #fff;
    color: #000;
    border: none;
    border-radius: 12px;
    font-weight: 600;
    font-size: 1rem;
    cursor: pointer;
    font-family: inherit;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    transition: all 0.3s ease;
}

.primary-btn:hover {
    transform: translateY(-2px);
    box-shadow: 0 10px 20px rgba(255, 255, 255, 0.2);
}

.settings-panel {
    max-width: 800px;
    max-height: 90vh;
    display: flex;
    flex-direction: column;
    padding: 0;
    overflow: hidden;
}

.settings-header,
.settings-footer {
    padding: 1.5rem 2.5rem;
    background: rgba(0, 0, 0, 0.2);
}

.settings-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    border-bottom: 1px solid var(--panel-border);
}

.settings-footer {
    border-top: 1px solid var(--panel-border);
}

.settings-body {
    padding: 2.5rem;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 3rem;
}

/* Custom Scrollbar for Settings */
.settings-body::-webkit-scrollbar {
    width: 8px;
}

.settings-body::-webkit-scrollbar-track {
    background: rgba(0, 0, 0, 0.1);
}

.settings-body::-webkit-scrollbar-thumb {
    background: rgba(255, 255, 255, 0.1);
    border-radius: 4px;
}

.section-title {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 1.5rem;
    color: var(--text-muted);
}

.text-btn {
    background: none;
    border: none;
    color: #0096FF;
    font-weight: 600;
    cursor: pointer;
    font-size: 0.9rem;
}

.text-btn:hover {
    color: #33b5ff;
}

.editor-list {
    display: flex;
    flex-direction: column;
    gap: 1rem;
}

.editor-item {
    display: flex;
    align-items: center;
    gap: 1rem;
    background: rgba(0, 0, 0, 0.3);
    padding: 1rem;
    border-radius: 12px;
    border: 1px solid transparent;
    transition: border 0.3s;
}

.editor-item:focus-within {
    border-color: rgba(255, 255, 255, 0.1);
}

.color-picker {
    width: 40px;
    height: 40px;
    border: none;
    border-radius: 8px;
    cursor: pointer;
    background: none;
    padding: 0;
    overflow: hidden;
}

.color-picker::-webkit-color-swatch-wrapper {
    padding: 0;
}

.color-picker::-webkit-color-swatch {
    border: 2px solid rgba(255, 255, 255, 0.2);
    border-radius: 8px;
}

.delete-btn {
    background: rgba(255, 59, 48, 0.1);
    color: #ff3b30;
    border: 1px solid rgba(255, 59, 48, 0.2);
    border-radius: 8px;
    width: 40px;
    height: 40px;
    cursor: pointer;
    font-size: 1.2rem;
    transition: all 0.2s;
}

.delete-btn:hover {
    background: rgba(255, 59, 48, 0.3);
}

.time-selects {
    display: flex;
    align-items: center;
    gap: 0.5rem;
}

select {
    padding: 0.8rem;
    width: auto;
    min-width: 120px;
}

select option {
    background: #1a1a1a;
    color: #fff;
}

[hidden] {
    display: none !important;
}

.live-indicator:not(.on) {
    background: #888899;
    box-shadow: none;
    animation: none;
}

.live-indicator.on {
    background: #22c55e;
    box-shadow: 0 0 10px #22c55e;
}

.error-text {
    color: #ff8a80;
    min-height: 1.4em;
}

.done-btn {
    width: auto;
    padding: 0.8rem 2rem;
    margin-top: 2rem;
    z-index: 1;
}

.view-switch {
    display: flex;
    gap: 0.5rem;
}

.view-switch button {
    background: rgba(255, 255, 255, 0.05);
    color: var(--text-main);
    border: 1px solid var(--panel-border);
    border-radius: 100px;
    padding: 0.5rem 1rem;
    font: inherit;
    font-size: 0.9rem;
    cursor: pointer;
}

.view-switch button[aria-pressed="true"] {
    background: #fff;
    color: #000;
}

.hint {
    color: var(--text-muted);
    font-size: 0.85rem;
    margin: 0.5rem 0 1rem;
}

.day-scroll {
    height: 420px;
    overflow-y: auto;
    border-radius: 12px;
    background: rgba(0, 0, 0, 0.3);
}

.day {
    position: relative;
}

.hour {
    position: absolute;
    left: 0;
    right: 0;
    padding: 2px 8px;
    border-top: 1px solid rgba(255, 255, 255, 0.07);
    font-size: 0.75rem;
    color: var(--text-muted);
}

.day-block {
    position: absolute;
    left: 56px;
    right: 8px;
    min-height: 12px;
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 2px 8px;
    overflow: hidden;
    border-radius: 8px;
    border-left: 4px solid var(--item-color);
    background: color-mix(in srgb, var(--item-color) 28%, #15151a);
    font-size: 0.85rem;
    line-height: 18px;
    cursor: grab;
    touch-action: none;
    user-select: none;
}

.day-block.current {
    box-shadow: 0 0 14px color-mix(in srgb, var(--item-color) 60%, transparent);
}

.day-block.done .block-label {
    text-decoration: line-through;
    opacity: 0.7;
}

.day-block.dragging {
    cursor: grabbing;
    z-index: 3;
    opacity: 0.85;
}

.block-check {
    flex: none;
    width: 18px;
    height: 18px;
    line-height: 14px;
    border: 1px solid rgba(255, 255, 255, 0.6);
    border-radius: 50%;
    background: none;
    color: #fff;
    cursor: pointer;
}

.block-label {
    white-space: nowrap;
}

.block-edge {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 6px;
    cursor: ns-resize;
}

.now-line {
    position: absolute;
    left: 48px;
    right: 0;
    border-top: 2px solid #fff;
    pointer-events: none;
    z-index: 2;
}

button:focus-visible,
input:focus-visible {
    outline: 2px solid #fff;
    outline-offset: 2px;
}

@media (max-width: 600px) {
    .dashboard {
        padding: 1rem;
    }

    .glass-panel {
        padding: 1.5rem;
    }

    .time-display {
        display: none;
    }

    .status-badge {
        position: static;
        margin-bottom: 1.5rem;
    }

    .editor-item {
        flex-wrap: wrap;
    }
}
)HNODE";
