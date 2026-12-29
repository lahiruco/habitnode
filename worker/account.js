// One Account holds one plan. It is found by a secret code, which people and
// their HabitNode device share. Cloudflare runs each Account one request at a
// time, so two screens cannot overwrite each other half way.
import { DurableObject } from 'cloudflare:workers';
import { clone, dayAt, defaultPlan, habitOf, isOn, keepProgress, planProblem, refreshToday, rollDay } from '../landing/dash/rules.js';

const SEEN_EVERY = 60000;
const whole = (n, from, to) => Number.isInteger(n) && n >= from && n <= to;
const goodOffset = n => whole(n, -720, 840);
const bits = n => whole(n, 0, 0xffffffff) ? n : 0;
export class Refused extends Error {}

// Only the fields a plan has, with history if `from` is trusted to know it.
function readPlan(from) {
    const problem = planProblem(from);
    if (problem) throw new Refused(problem);
    return {
        habits: from.habits.map(h => ({ id: h.id, name: h.name, color: h.color.toLowerCase(), days: bits(h.days), planned: bits(h.planned) })),
        blocks: from.blocks.map(b => ({ id: b.id, habit: b.habit, start: b.start, end: b.end, weekdays: b.weekdays, done: b.done === true })),
    };
}

export class Account extends DurableObject {
    // Every action answers { status, body }, so refusals cross to the Worker as plain data.
    async act(action, body) {
        try {
            if (action === 'create') return { status: 200, body: await this.create(body) };
            const plan = await this.load();
            if (!plan) return { status: 404, body: { error: 'no plan has this code' } };
            if (!['state', 'config', 'done', 'view', 'time', 'sync', 'delete', 'coach'].includes(action)) return { status: 404, body: { error: 'not found' } };
            return { status: 200, body: await this[action](plan, body) };
        } catch (e) {
            if (e instanceof Refused) return { status: 400, body: { error: e.message } };
            throw e;
        }
    }

    async load() {
        const plan = await this.ctx.storage.get('plan');
        if (plan && rollDay(plan, dayAt(Date.now(), plan.utcOffset))) await this.save(plan);
        return plan;
    }

    async save(plan) {
        plan.rev++;
        await this.ctx.storage.put('plan', plan);
        return plan;
    }

    async state(plan) {
        return { ...plan, seen: this.seen ?? await this.ctx.storage.get('seen') ?? 0, now: Date.now() };
    }

    async create({ name, utcOffset, plan: old }) {
        if (await this.ctx.storage.get('plan')) throw new Refused('this code is already used');
        if (typeof name !== 'string' || !name.trim() || name.length > 40) throw new Refused('Type a name of up to 40 letters.');
        if (!goodOffset(utcOffset)) throw new Refused('bad time zone');
        const start = old || defaultPlan();
        const plan = {
            rev: 0, name: name.trim(), utcOffset, ...readPlan(start),
            day: whole(start.day, 1, 1e6) ? start.day : 0,
            view: whole(start.view, 0, 2) ? start.view : 0, light: whole(start.light, 0, 2) ? start.light : 1,
        };
        rollDay(plan, dayAt(Date.now(), utcOffset));
        return this.state(await this.save(plan));
    }

    async config(plan, body) {
        const next = readPlan(body);
        if (goodOffset(body.utcOffset)) plan.utcOffset = body.utcOffset;
        keepProgress(next, plan);
        return this.state(await this.save({ ...plan, ...next }));
    }

    async done(plan, { block, done }) {
        const b = plan.blocks.find(x => x.id === block);
        if (!b || !isOn(b, plan.day)) throw new Refused('no such block today');
        b.done = done !== false;
        refreshToday(plan);
        return this.state(await this.save(plan));
    }

    async view(plan, { view = plan.view, light = plan.light }) {
        if (!whole(view, 0, 2) || !whole(light, 0, 2)) throw new Refused('view and light must be 0, 1 or 2');
        return this.state(await this.save({ ...plan, view, light }));
    }

    async time(plan, { utcOffset }) {
        if (!goodOffset(utcOffset)) throw new Refused('bad time zone');
        plan.utcOffset = utcOffset;
        rollDay(plan, dayAt(Date.now(), utcOffset));
        return this.state(await this.save(plan));
    }

    async delete() {
        await this.ctx.storage.deleteAll();
        return { ok: true };
    }

    // The device sends the last `rev` it knows. With `changed` it also sends its
    // plan, because somebody used its buttons or its own dashboard.
    async sync(plan, body) {
        if (Date.now() - (this.seen ?? await this.ctx.storage.get('seen') ?? 0) > SEEN_EVERY) {
            this.seen = Date.now();
            await this.ctx.storage.put('seen', this.seen);
        }
        if (body.changed) {
            const theirs = { ...readPlan(body), day: whole(body.day, 1, 1e6) ? body.day : plan.day };
            if (body.rev === plan.rev) {
                rollDay(theirs, plan.day);
                const next = { ...plan, ...theirs, day: plan.day };
                for (const k of ['view', 'light']) if (whole(body[k], 0, 2)) next[k] = body[k];
                if (goodOffset(body.utcOffset)) next.utcOffset = body.utcOffset;
                refreshToday(next);
                return { accepted: true, rev: (await this.save(next)).rev };
            }
            // Both sides changed. Keep the plan from here, and add what was done on the device.
            const merged = clone(plan);
            rollDay(theirs, merged.day);
            for (const h of merged.habits) h.days = (h.days | (habitOf(theirs, h.id)?.days & ~1)) >>> 0;
            for (const b of merged.blocks) b.done ||= theirs.blocks.some(t => t.id === b.id && t.habit === b.habit && t.done);
            refreshToday(merged);
            plan = await this.save(merged);
        }
        return body.rev === plan.rev ? { rev: plan.rev } : plan;
    }

    // Counts one coach question for today. Returns the plan, or refuses.
    async coach(plan) {
        const day = dayAt(Date.now(), 0), used = await this.ctx.storage.get('coach');
        const count = used?.day === day ? used.count : 0;
        if (count >= 10) throw new Refused('You have asked the coach 10 times today. Come back tomorrow.');
        await this.ctx.storage.put('coach', { day, count: count + 1 });
        return plan;
    }
}

// One shared counter, so the coach stays inside Cloudflare's free daily allowance.
export class CoachBudget extends DurableObject {
    async spend(limit) {
        const day = dayAt(Date.now(), 0), used = await this.ctx.storage.get('used');
        const count = used?.day === day ? used.count : 0;
        if (count >= limit) return false;
        await this.ctx.storage.put('used', { day, count: count + 1 });
        return true;
    }
}
