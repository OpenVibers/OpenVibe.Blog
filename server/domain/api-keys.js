'use strict';
/**
 * Blog keys (11-29, the owner: "I need to be able to give Maticus the docs so his AI can interact with the blog system
 * and it can make these pretty blogs … for his updates"). A person makes a key at /write/keys and gives it to their
 * bot; the bot sends `Authorization: Bearer ovbk_…` to /api/v1 and acts as that person: their blogs, their roles, the
 * same limits. Three things a key never does: make or revoke keys, give a person's review (an AI-written draft still
 * waits for the person, signed in), or sign anyone else in. A key made for an AI marks what it writes as AI-assisted
 * (authorship hybrid, the reader sees it). Only the SHA-256 of a key is stored; the key itself is shown once.
 *
 *   create(viewer, { label, ai }) → { key, record }   (viewer: a signed-in person, never a key)
 *   list(subject) → records (newest first; revoked ones last a day so the page can say so)
 *   revoke(subject, id) → boolean
 *   resolve(raw) → { id, subject, username, display_name, label, ai } | null   (touches last_used_at once a minute)
 */
const crypto = require('crypto');

const PREFIX = 'ovbk_';
const KEY_RE = /^ovbk_[A-Za-z0-9_-]{43}$/;
const MAX_KEYS = 10;
const clean = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
const hash = (raw) => crypto.createHash('sha256').update(String(raw)).digest('hex');
const isKey = (raw) => KEY_RE.test(String(raw || ''));

function createApiKeys({ store }) {
    const { db } = store;
    const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
    const view = (r) => ({
        id: r.id, label: r.label, prefix: r.prefix, ai: Boolean(r.ai), created_at: Number(r.created_at),
        last_used_at: r.last_used_at == null ? null : Number(r.last_used_at), revoked_at: r.revoked_at == null ? null : Number(r.revoked_at),
    });

    async function create(viewer, { label, ai = true } = {}) {
        if (!viewer || viewer.kind !== 'user' || !viewer.subject || viewer.via === 'key') throw fail(403, 'key.session_required', 'Make a key signed in on openvibe.blog: a key cannot make keys');
        const name = clean(label, 60);
        if (!name) throw fail(422, 'key.label_required', 'Name the key after what will use it ("My release bot")');
        const live = await db.prepare('SELECT count(*) AS n FROM blog_api_keys WHERE subject = ? AND revoked_at IS NULL').get(viewer.subject);
        if (Number(live && live.n) >= MAX_KEYS) throw fail(409, 'key.too_many', `You have ${MAX_KEYS} keys: revoke one you no longer use first`);
        const raw = `${PREFIX}${crypto.randomBytes(32).toString('base64url')}`;
        const id = `key_${crypto.randomBytes(10).toString('hex')}`;
        const user = viewer.user || {};
        const row = {
            id, subject: viewer.subject, username: clean(user.username, 40) || null, display_name: clean(user.display_name || user.displayName, 80) || null,
            label: name, prefix: raw.slice(0, PREFIX.length + 6), key_hash: hash(raw), ai: ai !== false && ai !== 'false' && ai !== '0', created_at: store.now(),
        };
        await db.prepare(`INSERT INTO blog_api_keys (id, subject, username, display_name, label, prefix, key_hash, ai, created_at)
            VALUES (@id, @subject, @username, @display_name, @label, @prefix, @key_hash, @ai, @created_at)`).run(row);
        return { key: raw, record: view(row) };
    }

    async function list(subject) {
        const rows = await db.prepare(`SELECT * FROM blog_api_keys WHERE subject = ? AND (revoked_at IS NULL OR revoked_at > ?)
            ORDER BY (revoked_at IS NULL) DESC, created_at DESC`).all(String(subject || ''), store.now() - 86400000);
        return rows.map(view);
    }

    async function revoke(subject, id) {
        const r = await db.prepare('UPDATE blog_api_keys SET revoked_at = ? WHERE id = ? AND subject = ? AND revoked_at IS NULL').run(store.now(), String(id || ''), String(subject || ''));
        return Boolean(r && (r.changes || r.rowCount));
    }

    async function resolve(raw) {
        if (!isKey(raw)) return null;
        const row = await db.prepare('SELECT * FROM blog_api_keys WHERE key_hash = ?').get(hash(raw));
        if (!row || row.revoked_at != null) return null;
        const last = row.last_used_at == null ? 0 : Number(row.last_used_at);
        if (store.now() - last > 60000) await db.prepare('UPDATE blog_api_keys SET last_used_at = ? WHERE id = ?').run(store.now(), row.id).catch(() => {});
        return { id: row.id, subject: row.subject, username: row.username, display_name: row.display_name, label: row.label, ai: Boolean(row.ai) };
    }

    return { create, list, revoke, resolve, isKey, MAX_KEYS };
}

module.exports = { createApiKeys, isKey, PREFIX };
