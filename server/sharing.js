'use strict';

/**
 * Sharing for Blog posts and drafts (design 2026-11-06, VISIBILITY-EVERYWHERE step 4; openvibe-sdk/share).
 *
 * The SDK owns the model and the rules: the `shares` row next to each post, the one access check
 * (canView), members, access requests, transfers, the append-only log and the delivery queue. This
 * file is the wiring a service supplies:
 *
 *   - network.json       Network's identity lookups (@name → subject, and a person's card for the sheet)
 *   - events.publish     Blog's own Events outbox, so share.* envelopes go out with every other blog.* event
 *   - notify             Network's notification push; a refusal is logged, never allowed to stall the queue
 *   - onAudienceChange   keeps blog_posts.visibility in step (public→public, link→unlisted, people→private,
 *                        private→private), so an old reader that only knows the column fails closed, records
 *                        the AI activity of a post that becomes public in the same transaction, and
 *                        re-syncs Search so a post that leaves Everyone is tombstoned at once
 *   - onOwnerChange      moves blog_posts.author_subject to the new owner
 *
 * A draft is registered private (Only me). The sheet on the draft can name people ("look at this
 * before I post it"); the post's page at /@handle/:slug is the link, and it answers with the gate,
 * never the text, to anyone not on the list. `members` (OpenVibe.VIP) is the fifth audience that
 * already existed on Blog; the sheet never offers it, and canReadPost keeps deciding it the old way.
 */
const { createShares } = require('openvibe-sdk/share');
const { serviceAuth } = require('openvibe-contracts');

const SERVICE = 'blog';
const KIND = 'post';
const AUDIENCES = ['public', 'link', 'people', 'private'];
/** Blog's visibility words to the SDK's, and back. `members` is VIP and not a share audience. */
const TO_SDK = { public: 'public', unlisted: 'link', private: 'private', members: 'private' };
const FROM_SDK = { public: 'public', link: 'unlisted', people: 'private', private: 'private' };
/**
 * The audiences a person can make their default for new posts. Specific people needs a list per item,
 * so it stays a per-post choice in the Share sheet; everyone else can be a default.
 */
const DEFAULTABLE = ['public', 'unlisted', 'private'];

const refOf = (id) => ({ service: SERVICE, kind: KIND, id: String(id) });

/** Blog's viewer as the SDK wants it: a subject object, and the staff bit. */
function shareViewer(v) {
    if (!v || !v.subject) return null;
    if (String(v.subject).startsWith('usr_')) return { subject: { type: 'user', id: v.subject }, staff: !!v.staff };
    if (String(v.subject).startsWith('gst_')) return { subject: { type: 'guest', id: v.subject }, staff: !!v.staff };
    return null;
}

function createSharing({ db, config, outbox, publication, now = Date.now, fetchImpl = globalThis.fetch, log = console } = {}) {
    const base = String(config.networkInternalUrl || config.networkUrl || '').replace(/\/+$/, '');
    const tokens = config.oauth && config.oauth.clientSecret ? serviceAuth.createTokenClient({
        tokenUrl: `${base}/oauth/token`,
        clientId: config.oauth.clientId,
        clientSecret: config.oauth.clientSecret,
        audience: 'openvibe.network',
        scope: 'identity.subject.resolve network.notifications.push',
        fetchImpl,
    }) : null;

    async function networkJson({ path, method = 'GET', json, query } = {}) {
        if (!tokens) throw new Error('Network is not configured for this service');
        const url = new URL(`${base}${path}`);
        for (const [k, v] of Object.entries(query || {})) if (v != null) url.searchParams.set(k, String(v));
        const headers = { Accept: 'application/json', ...(await tokens.authHeaders()) };
        if (json !== undefined) headers['Content-Type'] = 'application/json';
        const res = await fetchImpl(url, { method, headers, body: json === undefined ? undefined : JSON.stringify(json), signal: AbortSignal.timeout(8000) });
        const body = await res.json().catch(() => null);
        if (!res.ok) {
            const err = new Error(`Network ${method} ${path} ${res.status}: ${(body && (body.detail || body.error)) || 'failed'}`);
            err.status = res.status;
            throw err;
        }
        return body;
    }

    /** One notification, addressed by canonical subject. It never carries a post's title or text. */
    async function notify(n) {
        const to = n && n.to;
        if (!to || to.type !== 'user') return;
        const words = {
            'share.added': ['A post was shared with you', 'Open it on OpenVibe.Blog.'],
            'share.access_requested': ['Someone asked for access to your post', 'Review the request on OpenVibe.Blog.'],
            'share.transfer.requested': ['Someone wants to give you a post', 'Accept or decline it on OpenVibe.Blog.'],
            'share.transfer.answered': ['A post transfer was answered', 'See what happened on OpenVibe.Blog.'],
        }[n.kind] || ['Sharing on OpenVibe.Blog', 'There is something new for you.'];
        try {
            await networkJson({
                path: '/internal/notifications/push', method: 'POST',
                json: {
                    subject: to.id, type: 'GENERIC', title: words[0], message: words[1],
                    service: 'blog', url: n.ref && n.ref.id ? `${config.baseUrl}/p/${encodeURIComponent(n.ref.id)}` : config.baseUrl,
                    category: 'social',
                },
            });
        } catch (err) {
            log.warn('[Sharing] notification not sent:', err.message);
        }
    }

    // Set by the app once posts exist: re-syncs a post after its audience moved and receipts what readers now get.
    let afterAudience = null;

    /** The row's audience change keeps the old column in step and re-indexes (a no-op when already there). */
    async function onAudienceChange(ref, audience, tx) {
        if (ref.service !== SERVICE || ref.kind !== KIND) return;
        const row = await tx.maybe('SELECT state, visibility, slug, blog_id FROM blog_posts WHERE id = $1', [ref.id]);
        if (!row) return;
        const before = { state: row.state, visibility: row.visibility, revision: null, url: null };
        const visibility = FROM_SDK[audience] || 'private';
        // `members` is OpenVibe.VIP and has no share audience: leave that column alone.
        if (!(row.visibility === 'members' && audience === 'private')) {
            await tx.exec('UPDATE blog_posts SET visibility = $1, updated_at = $3 WHERE id = $2', [visibility, ref.id, now()]);
        }
        const blog = await tx.maybe('SELECT id, handle, kind FROM blogs WHERE id = $1', [row.blog_id]);
        if (blog) before.url = blog.kind === 'official' ? `/${row.slug}` : `/@${blog.handle}/${row.slug}`;
        // AI at work (item 172): a post the sheet makes public counts in THIS transaction (the share row's own, which
        // the store's db joins), so the receipt and the event commit with the audience change or roll back with it;
        // the best-effort sync below runs after the commit and must not be where the first public count lives.
        await publication.recordActivity(before, ref.id);
        // Its files open or close with the audience, queued in this same transaction (domain/file-visibility.js).
        if (publication.queueFiles) await publication.queueFiles(before, ref.id);
        // The SDK logs who changed the audience right after this hook, in this transaction, while it holds the share
        // row: the first audience.changed entry after the log as it stands now is this change's.
        const seen = Number(await tx.value('SELECT COALESCE(MAX(sequence), 0) FROM share_log WHERE service = $1 AND kind = $2 AND resource_id = $3', [SERVICE, KIND, ref.id]));
        tx.afterCommit(async () => {
            try {
                const by = await db.value(`SELECT actor FROM share_log WHERE service = $1 AND kind = $2 AND resource_id = $3 AND action = 'audience.changed'
                    AND sequence > $4 ORDER BY sequence LIMIT 1`, [SERVICE, KIND, ref.id, seen]);
                const actor = by && by.type === 'user' && by.id ? { type: 'user', id: by.id } : null;   // a person, or the service
                // activity: false — the AI activity was recorded above, inside the audience change's own transaction.
                await (afterAudience ? afterAudience(before, ref.id, actor) : publication.afterChange(before, ref.id, { actor: null, activity: false }));
            } catch (err) { log.warn('[Sharing] search sync:', err.message); }
        });
    }

    async function onOwnerChange(ref, from, to, tx) {
        if (ref.service !== SERVICE || ref.kind !== KIND) return;
        const owner = to && to.type === 'user' ? to.id : null;
        await tx.exec('UPDATE blog_posts SET author_subject = $1, updated_at = $3 WHERE id = $2', [owner, ref.id, now()]);
    }

    const shares = createShares({
        db,
        network: { json: networkJson },
        events: { publish: async (envelope) => await outbox.emit(envelope) },
        notify,
        onAudienceChange,
        onOwnerChange,
    });

    const sv = (viewer) => shareViewer(viewer);
    const at = (id) => refOf(id);

    return {
        shares,
        SERVICE,
        KIND,
        AUDIENCES,
        DEFAULTABLE,
        refOf,
        shareViewer,
        /** fn(before, postId, actor): what runs once an audience change from the sheet commits (default: Search sync). */
        setAfterAudienceChange: (fn) => { afterAudience = typeof fn === 'function' ? fn : null; },
        /** Register a post with the sharing system (inside the post's own transaction). */
        register: async (viewer, id, audience = 'private') => await shares.register(at(id), {
            owner_subject: viewer && viewer.subject ? { type: String(viewer.subject).startsWith('gst_') ? 'guest' : 'user', id: viewer.subject } : { type: 'service', id: SERVICE },
            audience: TO_SDK[audience] || 'private',
        }),
        /**
         * The service's own audience move (a create form, the editor's select, a publish). The caller
         * has already passed access.canWrite and owns the column and the Search sync; this only keeps
         * the share row in step. The SDK's owner check is for people using the sheet.
         */
        syncAudience: async (id, audience) => {
            const next = TO_SDK[audience] || 'private';
            await db.tx(async (t) => {
                const row = await t.maybe('SELECT audience FROM shares WHERE service = $1 AND kind = $2 AND resource_id = $3 FOR UPDATE', [SERVICE, KIND, String(id)]);
                if (!row || row.audience === next) return;
                await t.exec('UPDATE shares SET audience = $1, revision = revision + 1 WHERE service = $2 AND kind = $3 AND resource_id = $4', [next, SERVICE, KIND, String(id)]);
            });
        },
        shareOf: async (id) => await db.maybe('SELECT * FROM shares WHERE service = $1 AND kind = $2 AND resource_id = $3', [SERVICE, KIND, String(id)]),
        /** The person's default audience for new posts; Everyone unless they chose another. */
        defaultOf: async (owner, kind = KIND) => {
            if (!owner) return 'public';
            const row = await db.maybe('SELECT audience FROM share_defaults WHERE owner_subject = $1 AND kind = $2', [String(owner), String(kind)]);
            return row ? row.audience : 'public';
        },
        /** Store a person's default for new posts (VISIBILITY-EVERYWHERE rule 1). */
        setDefault: async (owner, audience, kind = KIND) => {
            if (!owner) throw new Error('a default needs an owner');
            if (!DEFAULTABLE.includes(audience)) throw new Error(`default audience must be one of ${DEFAULTABLE.join(', ')}`);
            await db.prepare(`INSERT INTO share_defaults (owner_subject, kind, audience, updated_at) VALUES (?, ?, ?, ?)
                              ON CONFLICT (owner_subject, kind) DO UPDATE SET audience = excluded.audience, updated_at = excluded.updated_at`)
                .run(String(owner), String(kind), audience, new Date(now()).toISOString());
            return audience;
        },
        /**
         * Rule 2: apply an audience to posts this person already wrote. A published post moves through
         * the SDK's own update, so the old column stays in step and a post that leaves Everyone is
         * re-synced (or tombstoned) exactly as the Share sheet would do it. A draft is still Only me
         * until its author publishes it, so only its intended-publish column moves: applying Everyone
         * to a draft must not make the unpublished text readable by link.
         */
        applyDefault: async (viewer, items, audience, kind = KIND) => {
            const next = TO_SDK[audience];
            if (!next || next === 'people') throw new Error('an applied audience must be Everyone, Anyone with the link or Only me');
            let changed = 0;
            for (const item of items || []) {
                const id = typeof item === 'string' ? item : item.id;
                if (item && item.state === 'published') {
                    await shares.update(sv(viewer), at(id), { audience: next, members: [] });
                } else {
                    await db.prepare('UPDATE blog_posts SET visibility = ?, updated_at = ? WHERE id = ?')
                        .run(audience, now(), String(id));
                }
                changed++;
            }
            return changed;
        },
        canView: async (viewer, id) => await shares.canView(sv(viewer), at(id)),
        canEdit: async (viewer, id) => await shares.canEdit(sv(viewer), at(id)),
        get: async (viewer, id) => await shares.get(sv(viewer), at(id)),
        getWithRevision: async (viewer, id) => await shares.getWithRevision(sv(viewer), at(id)),
        setAudience: async (viewer, id, audience) => await shares.setAudience(sv(viewer), at(id), TO_SDK[audience] || 'private'),
        addMembers: async (viewer, id, list) => await shares.addMembers(sv(viewer), at(id), list),
        removeMember: async (viewer, id, subject) => await shares.removeMember(sv(viewer), at(id), subject),
        update: async (viewer, id, body, opts) => await shares.update(sv(viewer), at(id), body, opts),
        requestAccess: async (viewer, id) => await shares.requestAccess(sv(viewer), at(id)),
        dismiss: async (viewer, id, requestId) => await shares.dismiss(sv(viewer), at(id), requestId),
        transfer: async (viewer, id, input) => await shares.transfer(sv(viewer), at(id), input),
        accept: async (viewer, id, transferId) => await shares.accept(sv(viewer), at(id), transferId),
        decline: async (viewer, id, transferId) => await shares.decline(sv(viewer), at(id), transferId),
        cancel: async (viewer, id, transferId) => await shares.cancel(sv(viewer), at(id), transferId),
        lookup: async (viewer, name) => await shares.lookup(sv(viewer), name),
        sharedWithMe: async (viewer, opts) => await shares.sharedWithMe(sv(viewer), { service: SERVICE, ...(opts || {}) }),
        /** Expire members and transfers, then send queued events and notifications. */
        work: async ({ flush = true } = {}) => {
            let expired = 0;
            try { expired = await shares.expireMembers(); } catch (err) { log.warn('[Sharing] expiry sweep:', err.message); }
            let sent = 0;
            if (flush) { try { sent = await shares.flush(); } catch (err) { log.warn('[Sharing] deliveries:', err.message); } }
            return { expired, sent };
        },
    };
}

/**
 * The Share sheet of a post is its owner's only while they may still edit it on its blog (12-24). The share row names
 * whoever created the post, and a member the blog's owner removed (or one a transfer made owner without a membership)
 * keeps that row: this answers the sheet's 404 to them for every method, so only the blog's people decide who reads its
 * posts. Everyone else (a reader asking for access, the person a transfer is offered to, staff) goes on to the SDK's
 * own rules. A lookup that fails refuses; it never lets the request through.
 */
function shareSheetGuard({ store, access }) {
    const PATH = new RegExp(`^/api/v1/${KIND}/([^/]+)/share(?:/|$)`);
    return async (req, res, next) => {
        const m = req.path.match(PATH);
        const viewer = m && shareViewer(req.viewer);
        if (!viewer) return next();
        try {
            let id; try { id = decodeURIComponent(m[1]); } catch { return next(); }
            const row = await store.db.prepare('SELECT owner_subject FROM shares WHERE service = ? AND kind = ? AND resource_id = ?').get(SERVICE, KIND, id);
            const owner = row && (typeof row.owner_subject === 'string' ? JSON.parse(row.owner_subject) : row.owner_subject);
            if (!owner || owner.type !== viewer.subject.type || owner.id !== viewer.subject.id) return next();
            const post = await store.db.prepare('SELECT * FROM blog_posts WHERE id = ?').get(id);
            const blog = post && await store.db.prepare('SELECT * FROM blogs WHERE id = ?').get(post.blog_id);
            if (blog && await access.canWrite(store, req.viewer, blog, 'edit', post)) return next();
            return res.status(404).set('Cache-Control', 'no-store').json({ code: 'share.not_found', error: 'Not found' });
        } catch {
            return res.status(500).set('Cache-Control', 'no-store').json({ code: 'share.internal', error: 'Sharing unavailable' });
        }
    };
}

/** The uniform API's describe(ref): the sheet shows the post's title and link to its owner. */
function describeRef(db, config) {
    return async (ref) => {
        if (ref.service !== SERVICE || ref.kind !== KIND) return {};
        const post = await db.maybe(`SELECT p.id, p.slug, p.state, p.visibility, b.handle, b.kind AS blog_kind
            FROM blog_posts p JOIN blogs b ON b.id = p.blog_id WHERE p.id = $1 AND p.state <> 'deleted'`, [ref.id]);
        if (!post) return {};
        const head = await db.maybe('SELECT fields FROM blog_post_revisions WHERE entity_id = $1 ORDER BY number DESC LIMIT 1', [post.id]);
        const fields = head && head.fields ? (typeof head.fields === 'string' ? JSON.parse(head.fields) : head.fields) : {};
        const link = post.blog_kind === 'official' ? `/${post.slug}` : `/@${post.handle}/${post.slug}`;
        return {
            title: fields.title || 'Untitled',
            link: `${String(config.baseUrl || '').replace(/\/+$/, '')}${link}`,
            roles: ['viewer'],
            audiences: AUDIENCES,
            transferable: true,
        };
    };
}

module.exports = { createSharing, describeRef, shareSheetGuard, shareViewer, refOf, AUDIENCES, TO_SDK, FROM_SDK, SERVICE, KIND };
