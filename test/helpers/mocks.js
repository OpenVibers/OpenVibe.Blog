'use strict';
/**
 * In-process stand-ins for Blog's neighbours, with a real RS256 key pair:
 *   Network    JWKS, /oauth/token (client_credentials → service tokens with the requested scope as
 *              capabilities), /internal/identity/resolve-batch (needs identity.subject.resolve),
 *              /internal/ai-training/check (needs network.ai_training.read; everyone on until aiTraining.set(subject,
 *              false); aiTraining.down = true answers 503; aiTraining.calls counts the checks)
 *   Community  /api/v1/comments/threads/resolve, GET thread, POST comment, PUT visibility
 *   Media      /api/v2/<app>/objects/:id → 200 | 404 | 410 by a table the test controls; PUT …/:id/visibility (media.visibility)
 * userToken()/serviceToken() mint the tokens browsers and services present to Blog.
 */
const http = require('http');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { serviceAuth, ids } = require('openvibe-contracts');

function listen(handler) {
    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            const chunks = [];
            req.on('data', (c) => chunks.push(c));
            req.on('end', () => {
                const raw = Buffer.concat(chunks).toString('utf8');
                const json = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
                handler(req, raw, json, res);
            });
        });
        server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) }));
    });
}

async function startNetwork() {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const publicPem = publicKey.export({ type: 'spki', format: 'pem' });
    const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const directory = new Map();   // subject → { username, display_name }
    const grants = [];
    let terms = { version: 'test-0', count: 0, terms: [] };   // GET /api/v1/terms, the public term registry
    const authorizationCodes = new Map();
    // "Use my public posts for AI training": subject → { use, revision }; a person never set is on at revision 0.
    const training = new Map();
    const aiTraining = {
        down: false, calls: 0,
        set(subject, use) { const had = training.get(subject); const revision = had ? had.revision + 1 : 1; training.set(subject, { use, revision }); return revision; },
    };
    let issuer = null;
    const srv = await listen((req, raw, json) => {
        if (req.url === '/api/.well-known/jwks') return json(200, { public_key: publicPem, algorithm: 'RS256' });
        if (req.url === '/oauth/token' && req.method === 'POST') {
            let body = {};
            if (String(req.headers['content-type'] || '').includes('application/x-www-form-urlencoded')) body = Object.fromEntries(new URLSearchParams(raw));
            else { try { body = JSON.parse(raw); } catch { /* */ } }
            grants.push(body);
            if (body.client_secret !== 'shh') return json(401, { error: 'invalid_client' });
            if (body.grant_type === 'client_credentials') {
                let scope = body.scope;
                if (scope && typeof scope === 'object') scope = Object.values(scope).join(' ');
                const cap = String(scope || '').split(/\s+/).filter(Boolean);
                return json(200, { access_token: signService({ sub: `svc:${body.client_id}`, aud: [body.audience || 'openvibe.events'], cap }), token_type: 'Bearer', expires_in: 300 });
            }
            if (body.grant_type === 'authorization_code') {
                const authorization = authorizationCodes.get(body.code);
                if (!authorization || body.client_id !== 'blog' || body.redirect_uri !== authorization.redirectUri ||
                    typeof body.code_verifier !== 'string' ||
                    crypto.createHash('sha256').update(body.code_verifier).digest('base64url') !== authorization.challenge) {
                    return json(400, { error: 'invalid_grant' });
                }
                authorizationCodes.delete(body.code);
                return json(200, { access_token: userToken(authorization.user), token_type: 'Bearer', expires_in: 3600 });
            }
            return json(400, { error: 'unsupported_grant_type' });
        }
        if (req.url === '/internal/identity/resolve-batch' && req.method === 'POST') {
            const token = String(req.headers.authorization || '').slice(7);
            const v = serviceAuth.verifyServiceToken(token, { publicKey: publicPem, issuer, audience: 'openvibe.network' });
            if (!v.ok || !(v.claims.cap || []).includes('identity.subject.resolve')) return json(403, { code: 'capability.denied' });
            const b = JSON.parse(raw || '{}');
            const results = {};
            for (const s of b.subject_ids || []) {
                const u = directory.get(s);
                results[s] = u ? { subject: { type: 'user', id: s }, username: u.username, display_name: u.display_name, avatar_url: null, banned: false } : null;
            }
            return json(200, { results });
        }
        if (req.url.startsWith('/internal/identity/resolve?') && req.method === 'GET') {
            const token = String(req.headers.authorization || '').slice(7);
            const v = serviceAuth.verifyServiceToken(token, { publicKey: publicPem, issuer, audience: 'openvibe.network' });
            if (!v.ok || !(v.claims.cap || []).includes('identity.subject.resolve')) return json(403, { code: 'capability.denied' });
            const name = new URL(req.url, 'http://m').searchParams.get('username') || '';
            for (const [subject, u] of directory) {
                if (u.username.toLowerCase() === name.toLowerCase()) return json(200, { subject: { type: 'user', id: subject }, username: u.username, display_name: u.display_name, avatar_url: null, banned: false });
            }
            return json(404, { error: 'no such person' });
        }
        if (req.url === '/internal/ai-training/check' && req.method === 'POST') {
            aiTraining.calls++;
            if (aiTraining.down) return json(503, { error: 'unavailable' });
            const token = String(req.headers.authorization || '').slice(7);
            const v = serviceAuth.verifyServiceToken(token, { publicKey: publicPem, issuer, audience: 'openvibe.network' });
            if (!v.ok || !(v.claims.cap || []).includes('network.ai_training.read')) return json(403, { code: 'capability.denied' });
            const subjects = {};
            for (const s of JSON.parse(raw || '{}').subjects || []) {
                const a = training.get(s);
                subjects[s] = a ? { use_for_training: a.use, revision: a.revision } : { use_for_training: true, revision: 0 };
            }
            return json(200, { subjects, checked_at: new Date().toISOString() });
        }
        if (req.url === '/api/v1/terms' && req.method === 'GET') return json(200, terms);
        if (req.url === '/internal/notifications/push' && req.method === 'POST') return json(202, { queued: true });
        return json(404, { error: 'not found' });
    });
    issuer = srv.url;
    // An app token carries its developer project and env, as Network's do (identity.service-token-claims 1.2.0).
    function signService({ sub, aud, cap, ns, actorType = 'service', extra = {} }) {
        const app = actorType === 'app' ? { project_id: 'prj_01J8ZQ4Y7N3M2K1H0G9F8E7D6C', env: 'production' } : {};
        return serviceAuth.signServiceToken({ iss: issuer, sub, actor_type: actorType, aud, cap, ...(ns ? { ns } : {}), iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300, jti: crypto.randomUUID(), ...app, ...extra }, privatePem);
    }
    function addUser(username, extra = {}) {
        const subject = ids.newId('user');
        const u = { subject, username, display_name: extra.display_name || username[0].toUpperCase() + username.slice(1), role: extra.role || 'user' };
        directory.set(subject, u);
        return u;
    }
    function userToken(u) {
        // Network session tokens carry an audience; openvibe-sdk/sso checks it (verifyUserToken), so the mock
        // signs the audiences a real session token carries for this site.
        return jwt.sign({ sub: String(Math.floor(Math.random() * 1e6)), subject_id: u.subject, username: u.username, display_name: u.display_name, role: u.role || 'user', aud: ['openvibe.network', 'openvibe.blog'] }, privatePem, { algorithm: 'RS256', issuer, expiresIn: '1h' });
    }
    function serviceToken(client, cap) {
        return signService({ sub: `svc:${client}`, aud: ['openvibe.blog'], cap });
    }
    function authorizeUser(user, authorizeUrl) {
        const code = crypto.randomUUID();
        authorizationCodes.set(code, {
            user,
            redirectUri: authorizeUrl.searchParams.get('redirect_uri'),
            challenge: authorizeUrl.searchParams.get('code_challenge'),
        });
        return code;
    }
    // A delegated person token, as Network's Connect mints one for a first-party app's /mcp (SDK 0.187).
    function delegatedToken(u, { scope = 'write', services = ['blog'], by = 'cli_agentkey' } = {}) {
        const { delegatedClaims } = require('openvibe-sdk/auth/delegated');
        const claims = delegatedClaims({ user: { id: 1, subject_id: u.subject, username: u.username, display_name: u.display_name }, by, services, scope, issuer });
        return jwt.sign(claims, privatePem, { algorithm: 'RS256' });
    }
    return { ...srv, publicPem, grants, directory, aiTraining, addUser, userToken, authorizeUser, serviceToken, signService, delegatedToken, setTerms: (list) => { terms = { version: `test-${Date.now()}`, count: list.length, terms: list }; } };
}

async function startCommunity({ network }) {
    const threads = new Map();   // id → { ref, visibility, comments: [] }
    const byRef = new Map();
    const calls = [];
    let down = false;
    let seq = 0;
    let cseq = 0;
    const srv = await listen((req, raw, json) => {
        calls.push({ method: req.method, url: req.url, subject: req.headers['x-ov-subject'] || null, auth: Boolean(req.headers.authorization) });
        if (down) return json(503, { code: 'down' });
        const auth = () => {
            const token = String(req.headers.authorization || '').slice(7);
            const v = serviceAuth.verifyServiceToken(token, { publicKey: network.publicPem, issuer: network.url, audience: 'openvibe.community' });
            return v.ok ? v.claims : null;
        };
        if (req.url === '/api/v1/comments/threads/resolve' && req.method === 'POST') {
            const c = auth();
            if (!c || !(c.cap || []).includes('community.comment.write')) return json(403, { code: 'capability.denied' });
            const { ref } = JSON.parse(raw);
            const key = `${ref.service}:${ref.type}:${ref.id}`;
            if (byRef.has(key)) return json(200, { thread: { id: byRef.get(key), visibility: threads.get(byRef.get(key)).visibility }, created: false });
            const id = `cth_${String(++seq).padStart(10, '0')}`; // Community's access id, as production stores it
            threads.set(id, { ref, visibility: 'public', comments: [], reactions: {} });
            byRef.set(key, id);
            return json(201, { thread: { id, visibility: 'public' }, created: true });
        }
        let m = req.url.match(/^\/api\/v1\/comments\/threads\/(cth_[A-Za-z0-9_-]+)(\?.*)?$/);
        if (m && req.method === 'GET') {
            const t = threads.get(m[1]);
            if (!t || t.visibility === 'hidden') return json(404, { code: 'thread.not_found' });
            return json(200, { thread: { id: m[1], visibility: t.visibility, comment_count: t.comments.length }, comments: t.comments, next_cursor: null });
        }
        m = req.url.match(/^\/api\/v1\/comments\/threads\/(cth_[A-Za-z0-9_-]+)\/comments$/);
        if (m && req.method === 'POST') {
            const c = auth();
            if (!c || !(c.cap || []).includes('community.comment.write')) return json(403, { code: 'capability.denied' });
            const t = threads.get(m[1]);
            const body = JSON.parse(raw);
            const who = network.directory.get(req.headers['x-ov-subject']);
            // Like Community: each comment carries its author's subject, and its id is unique across threads.
            const comment = { id: ++cseq, origin: 'user', author: { subject: req.headers['x-ov-subject'] || null }, display_name: who ? who.display_name : 'Someone', message: body.message, deleted: false, created_at: new Date().toISOString() };
            t.comments.push(comment);
            return json(201, { comment });
        }
        // One's own comment, as Community refuses it: the write capability, and the author only (403 otherwise).
        m = req.url.match(/^\/api\/v1\/comments\/(\d+)$/);
        if (m && (req.method === 'PATCH' || req.method === 'DELETE')) {
            const c = auth();
            if (!c || !(c.cap || []).includes('community.comment.write')) return json(403, { code: 'capability.denied' });
            const found = [...threads.values()].flatMap((t) => t.comments).find((x) => x.id === Number(m[1]));
            if (!found || found.deleted) return json(404, { code: 'comment.not_found' });
            if (!req.headers['x-ov-subject'] || found.author.subject !== req.headers['x-ov-subject']) return json(403, { code: 'comment.forbidden', detail: 'not your comment' });
            if (req.method === 'DELETE') { found.deleted = true; found.message = null; return json(200, { comment: found }); }
            found.message = JSON.parse(raw).message;
            return json(200, { comment: found });
        }
        m = req.url.match(/^\/api\/v1\/comments\/threads\/(cth_[A-Za-z0-9_-]+)\/section-reactions$/);
        if (m && req.method === 'GET') {
            const t = threads.get(m[1]);
            if (!t || t.visibility === 'hidden') return json(404, { code: 'thread.not_found' });
            const sections = {};
            for (const [key, r] of Object.entries(t.reactions)) {
                const id = key.split(':')[0];
                const s = sections[id] || (sections[id] = { up: 0, down: 0, mine: 0 });
                if (r.value === 1) s.up++; else s.down++;
            }
            return json(200, { thread_id: m[1], sections });
        }
        if (m && req.method === 'POST') {
            const c = auth();
            if (!c || !(c.cap || []).includes('community.comment.write')) return json(403, { code: 'capability.denied' });
            const t = threads.get(m[1]);
            if (!t) return json(404, { code: 'thread.not_found' });
            const body = JSON.parse(raw);
            const who = network.directory.get(req.headers['x-ov-subject']);
            const key = `${body.section_id}:${who ? who.subject_id : 'anon'}`;
            if (body.value === 0) delete t.reactions[key];
            else t.reactions[key] = { value: body.value };
            const sections = {};
            for (const [key, r] of Object.entries(t.reactions)) {
                const id = key.split(':')[0];
                const s = sections[id] || (sections[id] = { up: 0, down: 0 });
                if (r.value === 1) s.up++; else s.down++;
            }
            const out = sections[body.section_id] || { up: 0, down: 0 };
            return json(200, { section_id: body.section_id, value: body.value, upvotes: out.up, downvotes: out.down });
        }
        m = req.url.match(/^\/api\/v1\/comments\/threads\/(cth_[A-Za-z0-9_-]+)\/visibility$/);
        if (m && req.method === 'PUT') {
            const c = auth();
            if (!c || !(c.cap || []).includes('community.comment.moderate')) return json(403, { code: 'capability.denied' });
            threads.get(m[1]).visibility = JSON.parse(raw).visibility;
            return json(200, { ok: true });
        }
        return json(404, { code: 'route.not_found' });
    });
    return { ...srv, threads, calls, setDown: (v) => { down = v; } };
}

async function startMedia({ network }) {
    const objects = new Map();   // id → 'ready' | 'deleted' | 'gone' (404), or explicit fixture projection
    const asked = [];
    const visibility = [];        // every PUT …/visibility that was answered: { app, id, visibility }
    const refuse = new Map();     // id → [status, code]: how Media answers a visibility change of that object
    let down = false, hold = null;   // hold: (id) => a promise the next visibility answer waits for
    const srv = await listen((req, raw, json, res) => {
        if (down) return json(503, { code: 'down' });
        const put = req.method === 'PUT' && req.url.match(/^\/api\/v2\/([a-z0-9-]+)\/objects\/(med_[0-9A-Z]+)\/visibility$/);
        if (put) {
            const token = String(req.headers.authorization || '').slice(7);
            const v = serviceAuth.verifyServiceToken(token, { publicKey: network.publicPem, issuer: network.url, audience: 'openvibe.media' });
            if (!v.ok || !(v.claims.cap || []).includes('media.object.upload')) return json(403, { code: 'capability.denied' });
            if (refuse.has(put[2])) { const [status, code] = refuse.get(put[2]); return json(status, { code, detail: code }); }
            const want = JSON.parse(raw || '{}').visibility;
            if (!['public', 'unlisted', 'private'].includes(want)) return json(400, { code: 'media.object.invalid' });
            const st = objects.get(put[2]);
            if (!st || st === 'gone') return json(404, { code: 'media.object.not_found' });
            if (st === 'deleted') return json(410, { code: 'media.object.deleted' });
            const answer = () => { visibility.push({ app: put[1], id: put[2], visibility: want }); json(200, { id: put[2], visibility: want, lifecycle_status: 'ready' }); };
            if (!hold) return answer();
            const wait = hold; hold = null;
            return Promise.resolve(wait(put[2])).then(answer);
        }
        const m = req.url.match(/^\/api\/v2\/([a-z0-9-]+)\/objects\/(med_[0-9A-Z]+)$/);
        if (!m) return json(404, { code: 'route.not_found' });
        const token = String(req.headers.authorization || '').slice(7);
        const v = serviceAuth.verifyServiceToken(token, { publicKey: network.publicPem, issuer: network.url, audience: 'openvibe.media' });
        if (!v.ok || !(v.claims.cap || []).includes('media.object.read')) return json(403, { code: 'capability.denied' });
        asked.push({ app: m[1], id: m[2] });
        const st = objects.get(m[2]);
        if (st && typeof st === 'object') {
            if (st.status === 429) { res.setHeader('Retry-After', String(st.retryAfter || 60)); return json(429, { code: 'media.rate_limited' }); }
            return json(200, { id: m[2], ...st });
        }
        if (!st || st === 'gone') return json(404, { code: 'media.object.not_found' });
        if (st === 'deleted') return json(410, { code: 'media.object.deleted' });
        return json(200, { id: m[2], lifecycle_status: 'ready' });
    });
    return { ...srv, objects, asked, visibility, refuse, setDown: (v) => { down = v; }, holdNext: (fn) => { hold = fn; } };
}

module.exports = { startNetwork, startCommunity, startMedia, listen };
