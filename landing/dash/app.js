// The HabitNode dashboard. The device serves this page at http://habitnode.local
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
