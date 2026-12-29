// Saves waitlist sign-ups from the website in the WAITLIST KV namespace.
// Everything else is a static file from landing/.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const reply = (status, body) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        if (url.pathname !== '/api/waitlist') return reply(404, { error: 'not found' });
        if (request.method !== 'POST') return reply(405, { error: 'use POST' });
        // Only the website itself may post here.
        if (request.headers.get('Origin') !== url.origin) return reply(403, { error: 'wrong origin' });
        if (Number(request.headers.get('Content-Length')) > 1000) return reply(413, { error: 'too large' });
        let email;
        try { email = (await request.json()).email; } catch { return reply(400, { error: 'send JSON' }); }
        if (typeof email !== 'string') return reply(400, { error: 'email is required' });
        email = email.trim().toLowerCase();
        if (email.length > 254 || !EMAIL.test(email)) return reply(400, { error: 'that is not an email address' });
        // One entry per address; signing up again keeps the first date.
        if (await env.WAITLIST.get(email) === null) {
            const joined = new Date().toISOString();
            await env.WAITLIST.put(email, joined, { metadata: { joined } });
        }
        return reply(200, { ok: true });
    },
};
