// The back end, the dashboard and the firmware together: wrangler runs the back
// end, the simulator runs the firmware, and a browser uses both. See README.md, "Tests".
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import assert from 'node:assert/strict';

const root = new URL('..', import.meta.url).pathname, SIM = process.env.SIM ?? '/tmp/habitnode-sim';
const WEB = 'http://127.0.0.1:8300', DEV = 'http://127.0.0.1:8201', SETUP = 'http://127.0.0.1:8202';
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(what, f, ms = 15000) {
    for (const end = Date.now() + ms; Date.now() < end; await wait(150)) if (await f().catch(() => false)) return;
    assert.fail(`waited for: ${what}`);
}

// The same settings without the AI, which only exists on Cloudflare.
const config = `${root}wrangler.test.json`, store = mkdtempSync('/tmp/habitnode-');
const settings = JSON.parse(readFileSync(`${root}wrangler.jsonc`, 'utf8').replace(/^\s*\/\/.*$/gm, ''));
delete settings.ai;
writeFileSync(config, JSON.stringify(settings));
const kids = [
    spawn('npx', ['wrangler', 'dev', '-c', config, '--port', '8300', '--persist-to', store], { cwd: root, stdio: 'ignore', detached: true }),
    spawn(SIM, { env: { ...process.env, SIM_PORT: '8201' }, stdio: 'ignore', detached: true }),
    spawn(SIM, { env: { ...process.env, SIM_PORT: '8202', SIM_NO_WIFI: '1' }, stdio: 'ignore', detached: true }),
];
const kill = k => { try { process.kill(-k.pid); } catch { /* already gone */ } };
const J = 'application/json';
async function call(base, path, body, code, type = J) {
    const headers = { ...(body !== undefined && { 'Content-Type': type }), ...(code && { Authorization: `Bearer ${code}` }) };
    const r = await fetch(`${base}/api/${path}`, body === undefined ? { headers } : { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
    return [r.status, await r.json()];
}
const dev = (...a) => call(DEV, ...a), web = (...a) => call(WEB, ...a);
const press = async (pin, ms = 80) => { await fetch(`${DEV}/sim/press/${pin}/${ms}`); await wait(ms + 150); };
const allDay = (name = 'Focus') => ({ habits: [{ id: 1, name, color: '#ef4444' }], blocks: [{ id: 1, habit: 1, start: 0, end: 1440, weekdays: 127 }] });
let browser;
try {
    await until('the back end', async () => (await web('nothing'))[0] === 404, 40000);
    // ---------- Device alone ----------
    let [status, s] = await dev('state');
    assert.equal(s.habits.length, 5); assert.equal(s.cloud, 'off');
    const w = f => { const p = { utcOffset: 330, ...allDay() }; f(p); return p; };
    for (const [body, want, type] of [[allDay(), 415, 'text/plain'], ['{bad', 400], [{}, 400], [w(p => { p.blocks[0].habit = 9; }), 400],
        [w(p => { p.blocks[0].start = -5; }), 400], [w(p => { p.blocks[0].id = 300; }), 400], [w(p => { p.blocks[0].weekdays = 0; }), 400],
        [w(p => { p.blocks[0].weekdays = 200; }), 400], [w(p => { p.habits[0].name = 'x'.repeat(80); }), 400], [w(p => { p.habits[0].color = 'red'; }), 400]])
        assert.equal((await dev('config', body, undefined, type))[0], want, JSON.stringify(body));
    assert.equal((await dev('state'))[1].habits.length, 5, 'refused plans change nothing');
    [status, s] = await dev('config', w(p => { p.habits[0].name = 'වතුර "bonus"'; }));
    assert.deepEqual([status, s.habits[0].name, s.blocks[0].weekdays], [200, 'වතුර "bonus"', 127]);
    await press(3); [, s] = await dev('state'); assert.deepEqual([s.blocks[0].done, s.habits[0].days, s.habits[0].planned], [true, 1, 1]);
    await press(3); await press(3, 8); [, s] = await dev('state'); assert.equal(s.blocks[0].done, false, 'a spike is not a press');
    await press(4); await press(5); [, s] = await dev('state'); assert.deepEqual([s.view, s.light], [1, 2]);
    await dev('view', { view: 0 }); await dev('done', { block: 1, done: true }); await wait(1500);
    const leds = await (await fetch(`${DEV}/sim/leds`)).json(); assert.ok(leds.every(l => `${l}` === `${leds[0]}`) && leds[0][0] > 200, `${leds}`);
    // Wi-Fi setup page
    assert.ok((await (await fetch(SETUP)).text()).includes('Home &quot;5&quot; &lt;b&gt;'));
    const wifi = x => fetch(`${SETUP}/wifi`, { method: 'POST', body: new URLSearchParams(x) }).then(r => r.text());
    assert.match(await wifi({ ssid: 'Home', pass: 'short' }), /8 to 63/); assert.match(await wifi({ ssid: 'Home', pass: 'longenough' }), /Saved/);

    // ---------- Back end alone ----------
    const other = 'b'.repeat(25);
    assert.equal((await web('plan/state'))[0], 401); assert.equal((await web('plan/state', undefined, other))[0], 404);
    assert.equal((await web('plan/create', { name: '', utcOffset: 330 }, other))[0], 400);
    assert.equal((await web('plan/create', { name: 'X', utcOffset: 330, plan: { habits: [], blocks: [{}] } }, other))[0], 400);
    assert.equal((await web('plan/create', { name: 'X', utcOffset: 330 }, other))[0], 200);
    assert.equal((await web('plan/create', { name: 'Y', utcOffset: 330 }, other))[0], 400, 'a code is used once');
    assert.equal((await web('plan/load', {}, other))[0], 404); assert.equal((await web('plan/config', 'x'.repeat(20000), other))[0], 400);
    assert.equal((await web('plan/coach', { goal: 'run' }, other))[0], 503, 'no AI here');
    assert.equal((await web('plan/delete', {}, other))[0], 200); assert.equal((await web('plan/state', undefined, other))[0], 404);
    assert.equal((await web('waitlist', { email: 'a@b.co' }))[0], 403);

    // ---------- Dashboard on the website ----------
    browser = await chromium.launch({ executablePath: process.env.CHROME, args: ['--no-sandbox', '--host-resolver-rules=MAP habitnode.local 127.0.0.1:8201'] });
    const errors = [];
    const open = async (context, url) => {
        const page = await context.newPage();
        page.on('pageerror', e => errors.push(e.message)); page.setDefaultTimeout(12000);
        await page.route(/googleapis|gstatic/, r => r.abort());
        await page.goto(url);
        return page;
    };
    const newContext = () => browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: 'Asia/Colombo' });
    const one = await newContext();
    // a plan from the first dashboard, with markup in a name
    await one.addInitScript(() => { if (!localStorage.habitnode_code && !window.seeded) { localStorage.habitnode_session = 'Lahiru'; localStorage.habitnode_Lahiru = JSON.stringify({ habits: [{ Name: '<b>A</b>', R: 0, G: 150, B: 255, Progress: 80 }, { Name: 'B', R: 255, G: 50, B: 0, Progress: 1 }], schedule: [{ StartHour: 20, EndHour: 24, HabitIndex: 1 }, { StartHour: 8, EndHour: 12, HabitIndex: 0 }] }); } });
    const page = await open(one, `${WEB}/dash/`), text = sel => page.textContent(sel);
    await page.click('#dialog [type=submit]'); await page.waitForSelector('.sb, .blk');
    const code = await page.evaluate(() => localStorage.habitnode_code); assert.match(code, /^[a-z2-7]{25}$/);
    const state = async () => (await web('plan/state', undefined, code))[1];
    s = await state(); assert.deepEqual(s.blocks.map(b => [b.habit, b.start, b.end]), [[1, 480, 720], [2, 1200, 1440]]); assert.equal(s.name, 'Lahiru');
    assert.match(await text('#title'), /Lahiru/); assert.equal(await page.locator('#view b b').count(), 0);

    await web('plan/config', { utcOffset: 330, habits: [{ id: 1, name: 'Water', color: '#3b82f6' }, { id: 2, name: 'Read', color: '#a855f7' }], blocks: [{ id: 1, habit: 1, start: 540, end: 600, weekdays: 31 }] }, code);
    await page.goto(`${WEB}/dash/#schedule`); await page.reload(); await page.waitForSelector('.sb');
    assert.equal(await page.locator('.sb').count(), 5);
    const drag = async (from, dx, dy) => { const b = await from.boundingBox(), x = b.x + b.width / 2, y = b.y + b.height / 2; await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx / 2, y + dy / 2); await page.mouse.move(x + dx, y + dy, { steps: 4 }); await page.mouse.up(); };
    await drag(page.locator('.sb').first(), 0, 40);
    await until('the drag to save', async () => (await state()).blocks[0].start === 600);
    assert.equal(await page.locator('dialog[open]').count(), 0, 'a drag does not open the editor');
    // drag a habit onto Sunday 08:00
    const sunday = await page.locator('.dcol').nth(6).boundingBox(), pal = await page.locator('.pal').nth(1).boundingBox();
    await drag(page.locator('.pal').nth(1), sunday.x + 20 - pal.x - pal.width / 2, sunday.y + 8 * 40 - pal.y - pal.height / 2);
    await until('the new block', async () => (await state()).blocks.some(b => b.habit === 2 && b.weekdays === 64 && b.start === 480));
    // editor: an overlap is refused and nothing typed is lost
    await page.click('#cta'); await page.fill('[name=start]', '10:15'); await page.fill('[name=end]', '11:15');
    for (const i of [0, 1, 2, 3, 4, 5, 6]) await page.locator('[name=day]').nth(i).setChecked(i === 2, { force: true });
    await page.click('dialog [type=submit]'); await until('the refusal', async () => /overlaps/.test(await text('.err')));
    assert.equal(await page.inputValue('[name=start]'), '10:15');
    await page.fill('[name=start]', '23:00'); await page.fill('[name=end]', '00:00'); await page.click('dialog [type=submit]');
    await until('a block up to midnight', async () => (await state()).blocks.some(b => b.start === 1380 && b.end === 1440 && b.weekdays === 4));
    // habits: add, colors locked, delete takes only its own blocks
    await page.goto(`${WEB}/dash/#habits`); await page.click('[data-habit=new]'); await page.fill('[name=name]', 'Run <i>x</i>');
    assert.equal(await page.locator('[name=color]:disabled').count(), 2); await page.click('dialog [type=submit]');
    await until('the new habit', async () => (await state()).habits.length === 3); assert.equal(await page.locator('#view i:not(.dot)').count(), 0);
    await page.click('[data-habit="1"]'); await page.click('[data-delete]'); await until('the delete', async () => { s = await state(); return s.habits.length === 2 && s.blocks.every(b => b.habit === 2); });
    // coach
    await page.route('**/api/plan/coach', r => r.fulfill({ json: { reply: 'Start small.', blocks: [{ name: 'read', start: 1260, end: 1280, weekdays: 1 }, { name: 'Stretch', start: 420, end: 430, weekdays: 127 }] } }));
    await page.goto(`${WEB}/dash/#coach`); await page.fill('#ask input', 'Move more'); await page.press('#ask input', 'Enter'); await page.click('[data-add]');
    await until('the coach plan', async () => { s = await state(); return s.habits.length === 3 && s.blocks.some(b => b.start === 1260 && b.habit === 2); });
    for (const k of ['insights', 'devices', 'dashboard']) { await page.goto(`${WEB}/dash/#${k}`); await wait(150); assert.ok((await text('#view')).trim().length > 60, k); }

    // ---------- Second browser, and the device ----------
    const two = await newContext(), page2 = await open(two, `${WEB}/dash/#code=${code}`);
    await page2.waitForSelector('.blk, .empty'); assert.equal(await page2.evaluate(() => location.hash), '', 'the code leaves the address bar');
    await web('plan/config', { utcOffset: 330, ...allDay('Shared') }, code);
    const local = await open(two, `http://habitnode.local/#link=${code}`);
    await local.click('dialog [type=submit]');
    await until('the device to take the plan', async () => { [, s] = await dev('state'); return s.cloud === 'on' && s.habits[0].name === 'Shared'; });
    assert.equal(s.blocks[0].done, false); assert.ok(!JSON.stringify(s).includes(code), 'the device keeps the code to itself');
    // button on the device -> website
    await press(3); await until('the button to reach the website', async () => { s = await state(); return s.blocks[0].done && s.habits[0].days === 1; });
    await until('the second browser to show it', async () => /Undo/.test(await page2.locator('#mark').textContent({ timeout: 500 })), 20000);
    assert.equal(await page2.textContent('.badge.live'), 'Connected');
    // website -> device
    await page2.click('#mark'); await page2.goto(`${WEB}/dash/#devices`); await page2.click('[data-light="0"]');
    await until('the website to reach the device', async () => { [, s] = await dev('state'); return !s.blocks[0].done && s.light === 0; }, 25000);
    // both change before the next sync: the website plan stays, and the device's done mark is added
    await Promise.all([web('plan/config', { utcOffset: 330, ...allDay('Renamed') }, code), press(3)]);
    await until('both changes', async () => { [, s] = await dev('state'); const c = await state(); return s.habits[0].name === 'Renamed' && s.blocks[0].done && c.blocks[0].done && c.habits[0].name === 'Renamed'; });
    // a change on the device's own dashboard
    await local.goto('http://habitnode.local/#habits'); await local.click('[data-habit="1"]'); await local.fill('[name=name]', 'From device'); await local.click('dialog [type=submit]');
    await until('the device edit to reach the website', async () => (await state()).habits[0].name === 'From device');
    // disconnect, wrong code
    await local.goto('http://habitnode.local/#devices'); await local.click('[data-unlink]'); await local.click('dialog [type=submit]');
    await until('disconnect', async () => (await dev('state'))[1].cloud === 'off'); assert.equal((await dev('cloud', { code: 'short' }))[0], 400);
    await dev('cloud', { code: 'c'.repeat(25) }); await until('wrong code', async () => (await dev('state'))[1].cloud === 'wrong code');
    // sign out and delete
    await page2.click('#switch-user'); await page2.click('dialog [type=submit]'); await page2.waitForSelector('dialog [name=code]'); assert.equal(await page2.evaluate(() => localStorage.habitnode_code), undefined);
    await page.goto(`${WEB}/dash/#devices`); await page.click('[data-delete-plan]'); await page.click('dialog [type=submit]'); await until('deleted', async () => (await web('plan/state', undefined, code))[0] === 404);
    // phone width
    const phone = await browser.newContext({ viewport: { width: 390, height: 800 } }), small = await open(phone, `${WEB}/dash/`);
    await small.fill('[name=name]', 'P'); await small.click('dialog [type=submit]'); await small.waitForSelector('.blk');
    for (const k of ['dashboard', 'schedule', 'habits', 'coach', 'insights', 'devices']) { await small.goto(`${WEB}/dash/#${k}`); await wait(120); assert.equal(await small.evaluate(() => document.documentElement.scrollWidth), 390, k); if (process.env.SHOTS) await small.screenshot({ path: `${process.env.SHOTS}/p-${k}.png`, fullPage: true }); }
    if (process.env.SHOTS) for (const k of ['schedule', 'coach', 'devices']) { await small.setViewportSize({ width: 1280, height: 900 }); await small.goto(`${WEB}/dash/#${k}`); await wait(200); await small.screenshot({ path: `${process.env.SHOTS}/d-${k}.png`, fullPage: true }); }
    assert.deepEqual(errors, []);
    console.log('together test passed');
} finally {
    kids.forEach(kill);
    await browser?.close();
    rmSync(config, { force: true });
    rmSync(store, { recursive: true, force: true });
}
