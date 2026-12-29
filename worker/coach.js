// Turns a goal into time blocks with Workers AI. The answer is only a
// suggestion: the dashboard adds it when the person agrees.
import { clock, DAY, habitOf, MAX_BLOCKS, overlaps, WEEKDAYS } from '../landing/dash/rules.js';

const MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const SCHEMA = {
    type: 'object', required: ['reply', 'blocks'],
    properties: {
        reply: { type: 'string' },
        blocks: { type: 'array', items: {
            type: 'object', required: ['habit', 'start', 'minutes', 'days'],
            properties: { habit: { type: 'string' }, start: { type: 'string' }, minutes: { type: 'integer' }, days: { type: 'array', items: { type: 'string', enum: WEEKDAYS } } },
        } },
    },
};

const describe = plan => plan.blocks.map(b => `${habitOf(plan, b.habit).name}: ${clock(b.start)}-${clock(b.end)} ${WEEKDAYS.filter((_, i) => b.weekdays >> i & 1).join(' ')}`).join('\n') || 'Nothing yet';

export async function askCoach(ai, plan, goal) {
    const answer = await ai.run(MODEL, {
        max_tokens: 500,
        messages: [
            { role: 'system', content: `You are the coach in HabitNode, a habit planner with a weekly timetable. Suggest 1 to 3 small, realistic weekly time blocks for the person's goal. Start smaller than they ask. Reuse a habit name from the timetable when it fits; otherwise invent a name of 1 to 3 words. Avoid times that are already taken. "start" is 24-hour HH:MM. "minutes" is 5 to 180. "reply" is 1 to 3 short, friendly sentences in the person's language that explain the plan. You are not a doctor: for a health problem or a crisis, suggest no blocks and kindly say to talk to a professional. If the message is not about a goal or habit, suggest no blocks and ask for a goal.\n\nTimetable:\n${describe(plan)}` },
            { role: 'user', content: goal },
        ],
        response_format: { type: 'json_schema', json_schema: SCHEMA },
    });
    const raw = typeof answer.response === 'string' ? JSON.parse(answer.response) : answer.response;
    return { reply: String(raw.reply).slice(0, 600), blocks: place(plan, Array.isArray(raw.blocks) ? raw.blocks : []) };
}

// Checks what the model wrote, and moves a block that overlaps to the next free time that day.
export function place(plan, wanted) {
    const taken = [...plan.blocks], out = [];
    for (const w of wanted.slice(0, 3)) {
        const time = /^(\d{1,2}):(\d{2})$/.exec(w?.start), name = typeof w?.habit === 'string' ? w.habit.trim().slice(0, 24) : '';
        const weekdays = Array.isArray(w?.days) ? w.days.reduce((n, d) => WEEKDAYS.includes(d) ? n | 1 << WEEKDAYS.indexOf(d) : n, 0) : 0;
        if (!time || !name || !weekdays || taken.length >= MAX_BLOCKS) continue;
        const length = Math.min(180, Math.max(5, Math.round(Number(w.minutes) || 30)));
        let start = Number(time[1]) * 60 + Number(time[2]), clash;
        while ((clash = taken.find(t => overlaps(t, { start, end: start + length, weekdays })))) start = clash.end;
        if (start + length > DAY) continue;
        const b = { name, start, end: start + length, weekdays };
        taken.push(b);
        out.push(b);
    }
    return out;
}
