// The back end of habitnode.net. Everything outside /api is a static file from landing/.
//   POST /api/waitlist        saves a sign-up in the WAITLIST KV namespace
//   /api/plan/<action>        reads and changes a plan, see account.js
//   POST /api/plan/coach      asks the AI coach
import { Account, CoachBudget } from './account.js';
import { askCoach } from './coach.js';

export { Account, CoachBudget };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CODE = /^Bearer ([a-z2-7]{25})$/;
const COACH_PER_DAY = 100;
const MAX_BODY = 16000;
const reply = (status, body) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

async function readJson(request) {
    const text = await request.text();
    if (text.length > MAX_BODY) return null;
    try {
        const body = JSON.parse(text);
        return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
    } catch { return null; }
}

async function waitlist(request, env, url) {
    if (request.method !== 'POST') return reply(405, { error: 'use POST' });
    // Only the website itself may post here.
    if (request.headers.get('Origin') !== url.origin) return reply(403, { error: 'wrong origin' });
    const body = await readJson(request);
    if (!body) return reply(400, { error: 'send JSON' });
    if (typeof body.email !== 'string') return reply(400, { error: 'email is required' });
    const email = body.email.trim().toLowerCase();
    if (email.length > 254 || !EMAIL.test(email)) return reply(400, { error: 'that is not an email address' });
    // One entry per address; signing up again keeps the first date.
    if (await env.WAITLIST.get(email) === null) {
        const joined = new Date().toISOString();
        await env.WAITLIST.put(email, joined, { metadata: { joined } });
    }
    return reply(200, { ok: true });
}

// The code goes in a header that other websites cannot send without permission,
// and this Worker gives no other website permission.
async function plan(request, env, action) {
    const code = CODE.exec(request.headers.get('Authorization') || '')?.[1];
    if (!code) return reply(401, { error: 'a plan code is required' });
    let body = {};
    if (action !== 'state') {
        if (request.method !== 'POST') return reply(405, { error: 'use POST' });
        body = await readJson(request);
        if (!body) return reply(400, { error: 'send JSON' });
    }
    if (action === 'create') {
        const { success } = await env.CREATE_LIMIT.limit({ key: request.headers.get('CF-Connecting-IP') || 'local' });
        if (!success) return reply(429, { error: 'Too many new plans from this network. Try again in a minute.' });
    }
    const goal = action === 'coach' && typeof body.goal === 'string' ? body.goal.trim().slice(0, 500) : '';
    if (action === 'coach' && !goal) return reply(400, { error: 'Type a goal first.' });

    // The name is a hash, so codes never show up in Cloudflare's own tools.
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code)));
    const name = [...hash].map(b => b.toString(16).padStart(2, '0')).join('');
    const result = await env.ACCOUNT.get(env.ACCOUNT.idFromName(name)).act(action, body);
    if (action !== 'coach' || result.status !== 200) return reply(result.status, result.body);

    const busy = 'The coach is not available right now. Try again later.';
    if (!env.AI || !await env.COACH_BUDGET.get(env.COACH_BUDGET.idFromName('all')).spend(COACH_PER_DAY)) return reply(503, { error: busy });
    try {
        return reply(200, await askCoach(env.AI, result.body, goal));
    } catch (e) {
        console.error('coach', e);
        return reply(503, { error: busy });
    }
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        if (url.pathname === '/api/waitlist') return waitlist(request, env, url);
        const action = /^\/api\/plan\/([a-z]+)$/.exec(url.pathname)?.[1];
        return action ? plan(request, env, action) : reply(404, { error: 'not found' });
    },
};
