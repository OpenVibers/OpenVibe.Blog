'use strict';

/**
 * OpenVibe.Media: attachments are Media object ids (med_…); the bytes stay in Media.
 *
 *   urlFor(mediaId, att)  the delivery URL: GET /o/:id on the Media host, or Blog's own /files/:id for an attachment
 *                      Blog keeps private in Media and serves itself (att.gated, store.gatedMedia; http/public.js)
 *   signedUrl(mediaId) a short-lived signed URL of a private object of Blog's tenant (GET …/objects/:id/download?format=json),
 *                      handed only to a reader Blog has just let read the post; null when Media has no such object
 *   resolve(mediaId)   for openvibe-publishing/media verify(): asks Media's object API
 *                      (GET /api/v2/<app>/objects/:id, capability media.object.read for the
 *                      namespace BLOG_MEDIA_APP, audience openvibe.media) whether the object exists:
 *                        200 ready/uploading   → { exists: true }
 *                        200 lifecycle deleted → { exists: false, reason: 'deleted' }
 *                        410                   → { exists: false, reason: 'deleted' }
 *                        404                   → { exists: false, reason: 'not_found' }
 *                        anything else (401/403 grants, 5xx, timeouts) THROWS: an outage or a
 *                        missing grant is not evidence the object is gone (check_failed)
 *
 * Media does not publish a deletion event yet, so Blog's worker re-verifies the attachments of
 * published posts every BLOG_MEDIA_VERIFY_INTERVAL_MS; a broken attachment renders as an explicit
 * "media unavailable" placeholder, never as a silently missing image.
 */
const { serviceAuth } = require('openvibe-contracts');

/** The tenant the shots live in (plan L9): OpenVibe.Host stores them in its own Media tenant. */
const SHOTS_APP = 'host';
const READY_MS = 60 * 60_000, MISSING_MS = 60_000, READS_AT_ONCE = 4;
const READ_CACHE_LIMIT = 4096;
/** How long a signed URL Blog hands a reader opens a private object (Media clamps it to 30 s … 1 h). */
const SIGNED_TTL_S = 120;

function createMedia({ config, fetchImpl = globalThis.fetch, now = Date.now, cacheLimit = READ_CACHE_LIMIT }) {
    const enabled = Boolean(config.oauth.clientSecret && config.media.internalUrl);
    const tokens = enabled ? serviceAuth.createTokenClient({
        tokenUrl: `${config.networkInternalUrl}/oauth/token`, clientId: config.oauth.clientId, clientSecret: config.oauth.clientSecret,
        audience: 'openvibe.media', scope: 'media.object.read', fetchImpl,
    }) : null;

    /** The tenant an object is asked for: Blog's own, or Host's (the shots, plan L9). */
    const shotsApp = () => (config.media.shotsApp || SHOTS_APP);

    // One instance is bound to one service credential and Media origin. The tenant and id complete
    // the key: a Host object cannot satisfy Blog's own lookup. Keep only the existence verdict, not
    // a Media response, bytes, owner, signed URL or other private metadata.
    const cache = new Map(), inFlight = new Map(), waiters = [];
    const bound = Math.max(1, Math.min(READ_CACHE_LIMIT, Math.floor(Number(cacheLimit) || READ_CACHE_LIMIT)));
    const ownApp = () => config.media.app || 'blog';
    const keyOf = (app, id) => JSON.stringify([app, String(id)]);
    let active = 0, retryUntil = 0;

    async function withReadSlot(fn) {
        if (active >= READS_AT_ONCE) await new Promise(resolve => waiters.push(resolve));
        else active++;
        try { return await fn(); }
        finally { const next = waiters.shift(); if (next) next(); else active--; }
    }
    function remember(key, value, ttl) {
        cache.delete(key);
        const at = now();
        cache.set(key, { value: { ...value }, at, until: at + ttl });
        while (cache.size > bound) cache.delete(cache.keys().next().value);
        return value;
    }
    function lastReady(key) {
        const entry = cache.get(key);
        // An expired negative must never become a fresh broken-picture verdict because of a limit.
        return entry?.value.exists === true ? { exists: true, stale: true } : null;
    }
    function limited() {
        const err = new Error("Media rate limited; retry after the server's interval");
        err.code = 'media.rate_limited';
        return err;
    }
    function deferReads(res) {
        const header = res.headers?.get?.('Retry-After');
        const at = now();
        const seconds = header != null && /^\d+(?:\.\d+)?$/.test(String(header).trim()) ? Number(header) : NaN;
        const date = header == null ? NaN : Date.parse(header);
        const until = Number.isFinite(seconds) ? at + seconds * 1000 : Number.isFinite(date) ? Math.max(at, date) : at + MISSING_MS;
        retryUntil = Math.max(retryUntil, Math.min(Number.MAX_SAFE_INTEGER, until));
    }

    /** The object in one tenant, or why it is not there. Anything else THROWS (check_failed). */
    function resolveIn(app, mediaId) {
        const key = keyOf(app, mediaId), entry = cache.get(key);
        if (entry && now() >= entry.at && now() < entry.until) {
            cache.delete(key); cache.set(key, entry); // bounded LRU; don't renew its age
            return Promise.resolve({ ...entry.value });
        }
        if (inFlight.has(key)) return inFlight.get(key).promise;
        const pending = {};
        const stillCurrent = () => {
            if (inFlight.get(key) !== pending) throw new Error('Media object changed during lookup');
        };
        inFlight.set(key, pending);
        pending.promise = withReadSlot(async () => {
            stillCurrent();
            if (now() < retryUntil) {
                const stale = lastReady(key);
                if (stale) return stale;
                throw limited();
            }
            const auth = await tokens.authHeaders();
            stillCurrent();
            if (now() < retryUntil) {
                const stale = lastReady(key);
                if (stale) return stale;
                throw limited();
            }
            const res = await fetchImpl(`${config.media.internalUrl}/api/v2/${encodeURIComponent(app)}/objects/${encodeURIComponent(mediaId)}`, {
                headers: { Accept: 'application/json', ...auth },
                signal: AbortSignal.timeout(5000),
            });
            if (res.status === 429) {
                deferReads(res);
                stillCurrent();
                const stale = lastReady(key);
                if (stale) return stale;
                throw limited();
            }
            stillCurrent();
            if (res.status === 404) return remember(key, { exists: false, reason: 'not_found' }, MISSING_MS);
            if (res.status === 410) return remember(key, { exists: false, reason: 'deleted' }, MISSING_MS);
            if (res.status === 401 && tokens.invalidate) tokens.invalidate();
            if (res.status === 401 || res.status === 403) cache.delete(key);
            if (!res.ok) throw new Error(`Media answered ${res.status}`);
            const data = await res.json().catch(() => null);
            stillCurrent();
            const obj = data && (data.object || data);
            if (obj && obj.lifecycle_status === 'deleted') {
                const gone = { exists: false, reason: 'deleted' };
                if (obj.visibility === 'public' && obj.sandbox !== true) return remember(key, gone, MISSING_MS);
                cache.delete(key);
                return gone;
            }
            // Public visibility alone is insufficient: Media can withhold the public URL for a
            // sandbox or moderated object. Never retain private, unlisted, uploading or unknown data.
            const value = { exists: true };
            if (obj?.id === mediaId && obj.visibility === 'public' && obj.lifecycle_status === 'ready' && obj.sandbox !== true
                && typeof obj.public_url === 'string' && obj.public_url.length > 0) return remember(key, value, READY_MS);
            cache.delete(key);
            return value; // preserve the fresh read's original verification semantics
        }).finally(() => { if (inFlight.get(key) === pending) inFlight.delete(key); });
        return pending.promise;
    }

    async function resolve(mediaId) {
        if (!tokens) throw new Error('Media verification is not configured');
        const app = ownApp(), other = shotsApp();
        let own;
        try { own = await resolveIn(app, mediaId); }
        catch (err) {
            // A previously missing Blog object may be a known public Host screenshot. If the service
            // is rate limited, that old positive existence still stands, not a new missing verdict.
            if (err.code === 'media.rate_limited' && other && other !== app
                && cache.get(keyOf(app, mediaId))?.value.reason === 'not_found') {
                const stale = lastReady(keyOf(other, mediaId));
                if (stale) return stale;
            }
            throw err;
        }
        if (own.exists || own.reason === 'deleted') return own;
        if (other && other !== app) {
            const there = await resolveIn(other, mediaId);
            if (there.exists || there.reason === 'deleted') return there;
        }
        return own;
    }

    // Media exposes filtered tenant listings, not a multi-id metadata read. Share the same bounded
    // pool as single reads, without sweeping the tenant or asking for unrelated private objects.
    async function resolveMany(ids) {
        const out = new Array(ids.length);
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(READS_AT_ONCE, ids.length) }, async () => {
            while (next < ids.length) {
                const i = next++;
                try { out[i] = { status: 'fulfilled', value: await resolve(ids[i]) }; }
                catch (reason) { out[i] = { status: 'rejected', reason }; }
            }
        }));
        return out;
    }

    function forget(mediaId) {
        for (const app of new Set([ownApp(), shotsApp()])) {
            const key = keyOf(app, mediaId);
            cache.delete(key); inFlight.delete(key); // a late old response is no longer current
        }
    }

    return {
        enabled,
        urlFor: (mediaId, att = null) => (att && att.gated
            ? `${config.baseUrl}/files/${encodeURIComponent(mediaId)}`
            : `${config.media.publicUrl}/o/${encodeURIComponent(mediaId)}`),
        resolve, resolveMany, forget,

        /** A signed URL of one of Blog's own private objects, good for SIGNED_TTL_S: { url, expiresAt } | null. */
        async signedUrl(mediaId) {
            if (!tokens) throw new Error('Media is not configured');
            const res = await fetchImpl(`${config.media.internalUrl}/api/v2/${encodeURIComponent(ownApp())}/objects/${encodeURIComponent(mediaId)}/download?format=json&ttl=${SIGNED_TTL_S}`, {
                headers: { Accept: 'application/json', ...(await tokens.authHeaders()) },
                redirect: 'manual',
                signal: AbortSignal.timeout(5000),
            });
            if (res.status === 401 && tokens.invalidate) tokens.invalidate();
            if ([404, 409, 410].includes(res.status)) return null;
            if (!res.ok) throw new Error(`Media answered ${res.status}`);
            const data = await res.json().catch(() => null);
            return data && typeof data.url === 'string' && /^https?:\/\//.test(data.url) ? { url: data.url, expiresAt: data.expires_at || null } : null;
        },

        /** The shots Host captured (plan L9): the index of the host tenant, newest first, up to `limit` of them over
         *  Media's pages (200 at most each). 11-29: it read the newest 100 only, and a round of Host's shots is 126
         *  (63 sites' homes on a phone and a desktop): most sites had no shot at all and none had an older one to
         *  compare, so a day's update post found one picture for four parts. 1,000 is about two days of rounds. */
        async listShots({ app = null, kind = 'screenshot', limit = 1000 } = {}) {
            if (!tokens) throw new Error('Media verification is not configured');
            const tenant = app || shotsApp();
            const out = [];
            let cursor = null;
            do {
                const page = Math.min(200, limit - out.length);
                const res = await fetchImpl(`${config.media.internalUrl}/api/v2/${encodeURIComponent(tenant)}/objects?kind=${encodeURIComponent(kind)}&limit=${page}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, {
                    headers: { Accept: 'application/json', ...(await tokens.authHeaders()) },
                    signal: AbortSignal.timeout(8000),
                });
                if (res.status === 401 && tokens.invalidate) tokens.invalidate();
                if (!res.ok) {
                    if (out.length) break;   // the pages already read still serve
                    throw new Error(`Media answered ${res.status}`);
                }
                const data = await res.json().catch(() => null);
                const objects = (data && Array.isArray(data.objects)) ? data.objects : [];
                out.push(...objects);
                cursor = data && objects.length ? data.next_cursor : null;
            } while (cursor && out.length < limit);
            return out;
        },

        /** The bytes of one shot. */
        async download(mediaId, { app = null } = {}) {
            if (!tokens) throw new Error('Media verification is not configured');
            const tenant = app || shotsApp();
            const res = await fetchImpl(`${config.media.internalUrl}/api/v2/${encodeURIComponent(tenant)}/objects/${encodeURIComponent(mediaId)}/download`, {
                headers: { ...(await tokens.authHeaders()) },
                redirect: 'follow',
                signal: AbortSignal.timeout(30000),
            });
            if (!res.ok) throw new Error(`Media answered ${res.status}`);
            return Buffer.from(await res.arrayBuffer());
        },
    };
}

module.exports = { createMedia };
