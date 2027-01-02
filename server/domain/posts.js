'use strict';

/**
 * Posts: drafts, immutable revisions, publication, scheduling, unpublish, delete, slug changes,
 * taxonomy, series, citations, media attachments, and the human review AI drafts need.
 *
 * Every state change runs in one PostgreSQL transaction together with its events (SDK outbox) and its
 * Search document (index-hooks), so the event exists if and only if the change committed.
 *
 * Content lives in blog_post_revisions (openvibe-publishing/revisions): content = Markdown body,
 * fields = { title, summary, layout?, art?, look?, site?, sections? }, meta = { authorship } (openvibe-publishing/authorship record).
 * The presentation fields (2026-11-28, the devblog look): layout 'devblog' | 'article', art { style, hue, kicker, scene, words },
 * look { preset, …knobs } (domain/looks.js: a report, a guide, a story …), cover { focus, fit, ratio } (domain/covers.js),
 * site (the site or bot the post is about: its hue), sections [{ heading, author { name, url?, avatar? } }].
 * blog_posts.published_revision says which revision readers see; editing a published post adds a
 * revision without changing what readers see until that revision is published.
 *
 * Scheduled publication (openvibe-publishing/schedule) applies the idempotent effect "revision N is
 * the published one": a worker that dies after applying it and before recording the job as done
 * re-runs it after the lease expires, and the second run changes nothing and emits nothing.
 */
const { ids } = require('openvibe-contracts');
const titleHand = require('openvibe-shared/title-hand');
const { slugify } = require('openvibe-publishing/taxonomy');
const seo = require('openvibe-publishing/seo');
const authorship = require('openvibe-publishing/authorship');
const { isMediaId } = require('openvibe-publishing/media');
const blocks = require('openvibe-publishing/blocks');
const looks = require('./looks');
const covers = require('./covers');
const { ApiError } = require('../http/errors');
const { actorRef, canPublish } = require('./publication');
const reviewKind = require('./review-kind');
const erasureGuard = require('./erasure-guard');
const { checkCapability, CAPABILITIES } = require('../auth/capabilities');

/**
 * The Media objects a post's blocks name (a figure's src, a picture's id, a gallery's items, before/after), in order,
 * at most 50. 12-10, UI note #458: "Find a picture" put a Commons picture in the text but never attached it, so the
 * saved preview said "This media is no longer available". Saving now attaches what the text names.
 */
function mediaIdsIn(content) {
    let tree;
    try { tree = typeof content === 'string' ? blocks.parse(content) : content; } catch { return []; }
    const out = [];
    const visit = (n) => {
        if (!n || typeof n !== 'object') return;
        if (Array.isArray(n)) { n.forEach(visit); return; }
        if (n.attrs && typeof n.attrs === 'object') {
            for (const v of Object.values(n.attrs)) {
                for (const part of String(v == null ? '' : v).split(',')) {
                    const id = part.trim();
                    if (id.startsWith('med_') && isMediaId(id) && !out.includes(id)) out.push(id);
                }
            }
        }
        if (Array.isArray(n.children)) n.children.forEach(visit);
    };
    visit(tree);
    return out.slice(0, 50);
}

const VISIBILITIES = ['public', 'unlisted', 'members', 'private'];
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const KEY_RE = /^[a-z][a-z0-9_.:-]{0,127}$/;
const MAX_BODY = 200000;
const MAX_TAGS = 20;
const MEDIA_ROLES = ['cover', 'inline', 'gallery'];

const newPostId = (now) => `pst_${ids.ulid(now)}`;

const truthy = (v) => v === true || v === 1 || v === '1' || v === 'on' || v === 'true';

/**
 * The AI editor records a review as itself: a first-party service principal (svc:…) with no
 * person named, holding blog.review.ai_editor. A service acting for a person is that person.
 */
function isAiEditor(viewer) {
    if (!viewer || viewer.kind !== 'service' || viewer.subject || !/^svc:/.test(String(viewer.service))) return false;
    return checkCapability(viewer.claims, CAPABILITIES.REVIEW_AI_EDITOR).allowed;
}

function listOf(v) {
    if (v == null || v === '') return [];
    const arr = Array.isArray(v) ? v : String(v).split(',');
    return arr.map((s) => String(s).replace(/\s+/g, ' ').trim()).filter(Boolean);
}

function receiptDto(r) {
    if (!r) return null;
    return {
        post_id: r.post_id, revision: Number(r.revision), url: r.url, visibility: r.visibility, public: Boolean(r.public),
        event: r.event_id ? { id: r.event_id, visibility: r.event_visibility } : null,
        published_by: { kind: r.publisher_kind, id: r.published_by || null },
        cover: r.cover_media_id || null, published_at: new Date(Number(r.published_at)).toISOString(),
    };
}

function createPosts({ store, blogs, publication, access, outbox, log = console, sharing = null, media = null, files = null }) {
    const { db } = store;
    const q = {
        byId: db.prepare('SELECT * FROM blog_posts WHERE id = ?'),
        bySlug: db.prepare("SELECT * FROM blog_posts WHERE blog_id = ? AND slug = ? AND state <> 'deleted'"),
        foldedSlug: db.prepare(`SELECT * FROM blog_posts WHERE blog_id = ? AND lower(slug) = lower(?) AND state <> 'deleted'
                                ORDER BY (slug = lower(slug)) DESC, created_at, id LIMIT 1`),
        deletedBySlug: db.prepare("SELECT id FROM blog_posts WHERE blog_id = ? AND slug = ? AND state = 'deleted' LIMIT 1"),
        deletedByFold: db.prepare("SELECT id FROM blog_posts WHERE blog_id = ? AND lower(slug) = lower(?) AND state = 'deleted' LIMIT 1"),
        redirectPath: db.prepare('SELECT from_path FROM blog_redirects WHERE from_path = ?'),
        foldedRedirectPath: db.prepare(`SELECT from_path FROM blog_redirects WHERE lower(from_path) = lower(?)
                                        ORDER BY (from_path = lower(from_path)) DESC, created_at, from_path LIMIT 1`),
        // The live post an old address of this blog still redirects to (the slug it had before a rename).
        byOldAddress: db.prepare(`SELECT p.* FROM blog_redirects r JOIN blog_posts p ON p.id = r.entity_id
                                  WHERE r.from_path = ? AND p.blog_id = ? AND p.state <> 'deleted'`),
        // Ask 48 (12-19): an address another post has, had (an old address that still redirects to it), or had when it
        // was deleted (410) stays that post's for good. Before Ask 48 a new post could take a deleted post's address, so
        // a deleted post may share it with a newer one; then the newer one (it has it now, or the address redirects to
        // it) is the holder, and the deleted one does not keep it from that post. Addresses compare without case
        // (@slug is lowercase): an old row or redirect that differs only in case holds the address too.
        slugHeld: db.prepare(`SELECT id FROM blog_posts WHERE blog_id = @blog AND lower(slug) = @slug AND id <> @self
                                AND (state <> 'deleted' OR NOT (EXISTS (SELECT 1 FROM blog_posts WHERE id = @self AND lower(slug) = @slug)
                                                                OR EXISTS (SELECT 1 FROM blog_redirects WHERE lower(from_path) = lower(@path) AND entity_id = @self)))
                              UNION ALL SELECT entity_id AS id FROM blog_redirects WHERE lower(from_path) = lower(@path) AND entity_id <> @self LIMIT 1`),
        insert: db.prepare(`INSERT INTO blog_posts (id, blog_id, slug, state, visibility, entitlement_key, author_subject, series_id, series_position,
                            allow_comments, noindex, created_at, updated_at)
                            VALUES (@id, @blog_id, @slug, 'draft', @visibility, @entitlement_key, @author_subject, @series_id, @series_position,
                            @allow_comments, @noindex, @now, @now)`),
    };
    const blogOf = async (post) => await blogs.get(post.blog_id);
    // Staff acting where only their staff powers allow it (not a role on the blog, not their own post)
    // is moderation: it also goes to Network's moderation audit log (ADR-022).
    const byStaff = async (viewer, blog, action, post) => access.isStaff(viewer) && !await access.canWrite(store, { ...viewer, staff: false }, blog, action, post);
    const moderated = async (action, post, viewer, ctx, details) => await outbox.moderationAction({
        action, target: { type: 'post', id: post.id, owner_subject: post.author_subject }, actorSubject: viewer.subject, details: { blog_id: post.blog_id, ...details },
    }, { traceparent: ctx.traceparent });

    // ── Input normalisation ─────────────────────────────────

    function title(v) {
        const t = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
        if (!t) throw new ApiError(422, 'post.invalid_title', 'A post needs a title');
        if (t.length > 200) throw new ApiError(422, 'post.invalid_title', 'A title is at most 200 characters');
        return t;
    }
    function body(v) {
        const b = String(v == null ? '' : v).replace(/\r\n/g, '\n');
        if (b.length > MAX_BODY) throw new ApiError(413, 'post.too_long', `A post is at most ${MAX_BODY} characters`);
        return b;
    }
    /**
     * The body of a post: Markdown, or the blocks of a body. A caller may send either (SDK:
     * posts.create({ markdown | blocks })); the Markdown is what the post keeps, so blocks are
     * written back as the Markdown they parse from. The Markdown stays the source of truth.
     */
    function bodyOf(input) {
        if (input.blocks !== undefined && input.blocks !== null) {
            // A malformed tree is refused here, not stored as a body its own renderer cannot read.
            const tree = Array.isArray(input.blocks) ? { type: 'root', children: input.blocks } : input.blocks;
            const check = blocks.validate(tree);
            if (!check.ok) throw new ApiError(422, 'post.blocks_invalid', `The blocks are not valid: ${check.errors.slice(0, 5).map((e) => e.message).join('; ')}`);
            const md = blocks.serialize(tree);
            if (md.length > MAX_BODY) throw new ApiError(413, 'post.too_long', `A post is at most ${MAX_BODY} characters`);
            return md;
        }
        return body(input.body !== undefined ? input.body : input.markdown);
    }
    function summary(v) {
        if (v == null) return null;
        const s = String(v).replace(/\s+/g, ' ').trim().slice(0, 500);
        return s || null;
    }
    // The presentation fields, checked: anything else in them is dropped, a wrong type is a 422.
    const ART_STYLES = ['slab', 'neon', 'blueprint', 'stamp', 'chrome'];
    const line = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
    const httpUrl = (v) => { const s = line(v, 2048); return /^https:\/\//i.test(s) || (s.startsWith('/') && !s.startsWith('//')) ? s : null; };
    function presentation(input, head = {}) {
        const out = {};
        const has = (k) => input[k] !== undefined;
        const layout = has('layout') ? input.layout : head.layout;
        if (layout != null && layout !== '') {
            if (!['devblog', 'article'].includes(layout)) throw new ApiError(422, 'post.layout', "layout is 'devblog' or 'article'");
            out.layout = layout;
        }
        let art = has('art') ? input.art : head.art;
        const suppliedArt = has('art') && art != null ? art : null;
        if (art != null) {
            if (typeof art !== 'object' || Array.isArray(art)) throw new ApiError(422, 'post.art', 'art is { style, hue, kicker, scene, words }');
            const own = (k) => suppliedArt !== null && Object.hasOwn(suppliedArt, k);
            // PATCH is a partial change against the revision the caller named. A complete legacy
            // lettering (style, hue, kicker with no scene) or all five fields still replaces the look.
            // On a scene change, its words belong to the new scene; never borrow the old scene's lines.
            const full = ['style', 'hue', 'kicker'].every(own) && ((!own('scene') && !own('words')) || (own('scene') && own('words')));
            if (suppliedArt && !full && head.art && typeof head.art === 'object' && !Array.isArray(head.art)) {
                const changedScene = own('scene') && suppliedArt.scene !== head.art.scene;
                art = { ...head.art, ...(changedScene ? { words: undefined } : {}), ...suppliedArt };
                if (!changedScene && own('words') && suppliedArt.words != null && typeof suppliedArt.words === 'object' && !Array.isArray(suppliedArt.words)
                    && head.art.words && typeof head.art.words === 'object' && !Array.isArray(head.art.words)) {
                    art.words = { ...head.art.words, ...suppliedArt.words };
                }
            }
            const a = {};
            if (art.style != null && art.style !== '') { if (!ART_STYLES.includes(art.style)) throw new ApiError(422, 'post.art_style', `art.style is one of ${ART_STYLES.join(', ')}`); a.style = art.style; }
            if (art.hue != null && art.hue !== '') { const h = Number(art.hue); if (!Number.isFinite(h)) throw new ApiError(422, 'post.art_hue', 'art.hue is a number of degrees (0-359)'); a.hue = ((Math.round(h) % 360) + 360) % 360; }
            if (art.kicker != null && line(art.kicker, 40)) a.kicker = line(art.kicker, 40);
            // A title made by hand (openvibe-shared/title-hand): the scene and its own short lines. An unknown scene, or one without the
            // line it needs, is said, not dropped: the writer would look for a picture that never comes.
            // (A scene stored long ago that the kit no longer knows never blocks an edit that does not touch it.)
            if (art.scene != null && art.scene !== '' && (own('scene') || own('words') || titleHand.clean(art.scene, art.words))) {
                const scenes = titleHand.SCENES, rule = Object.hasOwn(scenes, art.scene) ? scenes[art.scene] : null;
                if (!rule) throw new ApiError(422, 'post.art_scene', `art.scene is one of ${Object.keys(scenes).join(', ')}`);
                const words = titleHand.clean(art.scene, art.words);
                if (!words) { const need = Object.keys(rule.slots).filter((k) => rule.slots[k].needed); throw new ApiError(422, 'post.art_words', `art.words for "${art.scene}" needs ${need.join(', ')}, in Latin letters, digits and plain punctuation`); }
                a.scene = art.scene; a.words = words;
            }
            if (Object.keys(a).length) out.art = a;
        }
        // The look (kept or cleared as art is). A layout sent alone over a look names its preset: article is story.
        const layoutOnly = has('layout') && !has('look') && out.layout && head.look;
        const look = looks.clean(layoutOnly ? { preset: out.layout === 'devblog' ? 'devblog' : 'story' } : input.look, head.look);
        if (look) out.look = look;
        // How the cover stands where it is cropped (kept or cleared as the look is).
        const cover = covers.clean(input.cover, head.cover);
        if (cover) out.cover = cover;
        const site = has('site') ? input.site : head.site;
        if (site != null && line(site, 64)) out.site = line(site, 64);
        const sections = has('sections') ? input.sections : head.sections;
        if (sections != null) {
            if (!Array.isArray(sections)) throw new ApiError(422, 'post.sections', 'sections is a list of { heading, author }');
            const list = sections.slice(0, 40).map((s) => {
                const heading = line(s && s.heading, 200);
                const a = s && s.author;
                const author = a && line(a.name, 80) ? { name: line(a.name, 80), ...(httpUrl(a.url) ? { url: httpUrl(a.url) } : {}), ...(httpUrl(a.avatar) ? { avatar: httpUrl(a.avatar) } : {}) } : null;
                return heading && author ? { heading, author } : null;
            }).filter(Boolean);
            if (list.length) out.sections = list;
        }
        // autolink: false keeps the post's text plain on its public page (no term links); it carries over to later revisions.
        const autolink = has('autolink') ? input.autolink : head.autolink;
        if (autolink !== undefined) {
            if (typeof autolink !== 'boolean') throw new ApiError(422, 'post.autolink', 'autolink is true or false');
            out.autolink = autolink;
        }
        return out;
    }
    function visibilityOf(blog, v, key) {
        const vis = v == null || v === '' ? 'public' : String(v);
        if (!VISIBILITIES.includes(vis)) throw new ApiError(422, 'post.invalid_visibility', `visibility must be one of ${VISIBILITIES.join(', ')}`);
        if (vis !== 'members') return { visibility: vis, entitlement_key: null };
        const k = String(key || `vip:${blog.handle}`).trim().toLowerCase();   // informational: VIP decides (domain/access.js)
        if (!KEY_RE.test(k)) throw new ApiError(422, 'post.invalid_entitlement', 'entitlement key must match ^[a-z][a-z0-9_.:-]{0,127}$');
        return { visibility: vis, entitlement_key: k };
    }
    const addressTaken = () => new ApiError(409, 'post.slug_taken', 'That post address is already in use. Choose another address.');
    async function addressWrite(fn) {
        try { return await store.tx(fn); } catch (err) {
            // A check in slugFor gives quick feedback; the database wins when two edits race.
            if (err.code === '23505' && err.constraint === 'blog_posts_slug') throw addressTaken();
            throw err;
        }
    }

    /** Is this address another post's, now or ever, in any case? */
    async function slugHeld(blog, slug, postId) {
        const self = postId || '';
        return Boolean(await q.slugHeld.get({ blog: blog.id, slug, self, path: publication.postPath(blog, { slug }) }));
    }
    /**
     * The address for a post. One from its title gets a number when the plain one is held; one its author chose
     * (chosen) is refused instead, so a reader's old link never changes post.
     */
    async function slugFor(blog, wanted, postId = null, { chosen = false } = {}) {
        let base;
        try { base = slugify(wanted); } catch { throw new ApiError(422, 'post.invalid_slug', 'That title or slug has no letters or digits to make a URL from'); }
        if (!SLUG_RE.test(base)) throw new ApiError(422, 'post.invalid_slug', 'slug must be lowercase letters, digits and dashes');
        for (let i = 1; i < 1000; i++) {
            const s = i === 1 ? base : `${base.slice(0, 75)}-${i}`;
            if (!await slugHeld(blog, s, postId)) return s;
            if (chosen) throw new ApiError(409, 'post.slug_taken', `Another post uses or once used the address "${base}", so it stays theirs. Pick a different address. Nothing was saved.`);
        }
        throw addressTaken();
    }

    /** The acting person (usr_) or refuse. */
    function actingSubject(viewer) {
        if (!viewer || !viewer.subject) throw new ApiError(403, 'subject.required', 'This needs a signed-in member (or a service acting for one with X-OV-Subject)');
        return viewer.subject;
    }

    /** The authorship record of a new revision, from who is writing and what came before. */
    function authorshipFor(viewer, input, previous) {
        const subject = viewer.subject;
        const a = input.authorship || {};
        if (viewer.kind === 'service' && viewer.origin === 'ai') {
            // OpenVibe.AI output (blog.draft_post): AI-generated, draft + noindex until a person reviews it.
            return authorship.record({ mode: 'ai', workflow: a.workflow, stubProvider: Boolean(a.stubProvider || a.stub_provider), source: a.source || null });
        }
        // A person's bot with a Blog key made for an AI (11-29): AI-assisted, the person accountable, the key named.
        if (viewer.via === 'key' && viewer.key && viewer.key.ai) {
            return authorship.record({ mode: 'hybrid', authors: [subject], workflow: { id: 'blog.api_key', runId: viewer.key.id }, source: { label: viewer.key.label } });
        }
        if (a.mode === 'hybrid' || (previous && (previous.mode === 'ai' || previous.mode === 'hybrid'))) {
            const workflow = a.workflow || (previous && previous.workflow);
            return authorship.record({ mode: 'hybrid', authors: [subject], workflow });
        }
        if (a.mode === 'imported') {
            return authorship.record({ mode: 'imported', authors: [], importedFrom: a.importedFrom || a.imported_from });
        }
        return authorship.record({ mode: 'human', authors: [subject] });
    }

    function authorLabel(viewer) {
        if (viewer.kind === 'service') return viewer.origin === 'ai' ? `${viewer.service} (ai)` : `${viewer.service} for ${viewer.subject}`;
        if (viewer.via === 'key' && viewer.key) return `${viewer.subject} via key ${viewer.key.label}`.slice(0, 200);
        return viewer.subject;
    }

    async function setTerms(blog, post, input) {
        if (input.tags !== undefined) {
            const tags = listOf(input.tags);
            if (tags.length > MAX_TAGS) throw new ApiError(422, 'post.too_many_tags', `At most ${MAX_TAGS} tags`);
            for (const t of tags) if (t.length > 50) throw new ApiError(422, 'post.invalid_tag', 'A tag is at most 50 characters');
            await store.taxonomy.setTerms(post.id, 'tag', tags);
        }
        if (input.categories !== undefined) {
            const vocab = blogs.categoryVocabulary(blog);
            const termIds = [];
            // "Parent > Child" makes a nested category (breadcrumbs, parent pages include children).
            for (const pathText of listOf(input.categories).slice(0, 10)) {
                let parentId = null;
                for (const name of pathText.split('>').map((s) => s.trim()).filter(Boolean).slice(0, 4)) {
                    const term = await store.taxonomy.ensureTerm({ vocabulary: vocab, name: name.slice(0, 80), parentId });
                    parentId = term.id;
                }
                if (parentId != null) termIds.push(parentId);
            }
            await store.taxonomy.setTerms(post.id, vocab, termIds);
        }
    }

    async function seriesOf(blog, input, current) {
        if (input.series === undefined && input.seriesId === undefined && input.series_id === undefined) return current;
        const v = input.seriesId ?? input.series_id ?? input.series;
        if (v == null || v === '') return { series_id: null, series_position: null };
        let series = typeof v === 'string' && v.startsWith('ser_') ? await blogs.seriesById(v) : await blogs.ensureSeries(blog, typeof v === 'object' ? v.title : v);
        if (!series || series.blog_id !== blog.id) throw new ApiError(422, 'post.invalid_series', 'That series is not on this blog');
        const posRaw = input.seriesPosition ?? input.series_position;
        const pos = posRaw == null || posRaw === '' ? null : parseInt(posRaw, 10);
        if (pos != null && (!Number.isInteger(pos) || pos < 1 || pos > 10000)) throw new ApiError(422, 'post.invalid_series_position', 'series position is a whole number from 1');
        return { series_id: series.id, series_position: pos };
    }

    /** Attach, once, every Media object the post's blocks name that is not attached yet (mediaIdsIn). */
    async function attachNamedMedia(postId, content) {
        const named = mediaIdsIn(content);
        if (!named.length) return;
        const have = new Set((await store.attachments.list(postId)).map((a) => a.mediaId));
        for (const mediaId of named) {
            if (!have.has(mediaId)) {
                await store.attachments.attach({ entityId: postId, mediaId, role: 'inline', alt: null, caption: null, position: 0 });
                media?.forget?.(mediaId);
            }
        }
    }

    async function attachCitations(post, revision, list) {
        if (!Array.isArray(list) || !list.length) return;
        await store.citations.attachMany(post.id, revision, list.slice(0, 100).map((c) => ({
            url: c.url || null, sourceItemId: c.sourceItemId || c.source_item_id || null, title: c.title || null,
            retrievedAt: c.retrievedAt || c.retrieved_at || null,
            quote: c.quote ? (typeof c.quote === 'string' ? { text: c.quote } : c.quote) : null,
            licenseNote: c.licenseNote || c.license_note || null,
        })));
    }

    // ── Reads ───────────────────────────────────────────────

    // Patch notes v2 (server/patch-notes/index.js): refuses a publish the reviewer's checks block.
    let publishGate = null;
    async function validatePublication(post, rev) {
        const { tags } = await publication.termsOf(post);
        const series = post.series_id ? await blogs.seriesById(post.series_id) : null;
        const patchNotes = [...tags, series?.title].some((label) => /^patch[\s_-]+notes$/i.test(String(label || '').trim()));
        const template = require('../patch-notes/slop').templateIssues({ title: rev.fields.title, dek: rev.fields.summary, body: rev.content }, { patchNotes });
        if (template.length) throw new ApiError(409, 'post.patch_template', template[0].message);
        await devblogReview(post, rev);
        const ok = canPublish(publication.authorshipOf(rev) || { mode: 'human' }, await publication.reviewOf(post, rev));
        if (!ok.ok) throw new ApiError(409, 'post.review_required', `Revision ${rev.number} is AI-generated and needs a person's or the AI editor's approval (${ok.reason})`);
        if (publishGate) {
            const gate = await publishGate(post, rev);
            if (gate && gate.blocking && gate.blocking.length) {
                const codes = [...new Set(gate.blocking.map((b) => b.code))].join(', ');
                throw new ApiError(409, 'post.patch_notes_blocked', `This Patch notes draft has ${gate.blocking.length} blocking problem${gate.blocking.length === 1 ? '' : 's'} (${codes}). Fix them, or have the editor override a banned phrase with a reason, then publish.`);
            }
        }
    }

    function setPublishGate(fn) { publishGate = typeof fn === 'function' ? fn : null; }

    async function devblogReview(post, rev) {
        if (!await db.prepare('SELECT 1 AS x FROM blog_devblog_slots WHERE post_id = ?').get(post.id)) return;
        const review = await publication.reviewOf(post, rev);
        if (!require('./review-kind').isPersonReview(review)) throw new ApiError(409, 'devblog.person_review_required', 'A person must approve this devblog revision before publication');
    }

    /**
     * Write the receipt of a publication, in its transaction. "public" is the same test the published event uses (a
     * public, listable post), so the receipt never says public for an unlisted, members-only or private post.
     * at: when readers got it, for an edit that changed a published post's audience or address (default: its publish).
     */
    async function recordReceipt({ post, blog, event, decision }, actor, { at } = {}) {
        const by = actorRef(actor);
        // A person whose account was erased while this publish was in flight: the receipt keeps the kind, not the name,
        // as their erasure leaves it (erasure-guard; checked after the post's row lock).
        const name = by.type === 'user' && await erasureGuard.isErased(db, by.id) ? null : by.id;
        const cover = (await api.coversOf([post.id])).get(post.id) || null;
        const { rows } = await db.prepare(`INSERT INTO blog_publication_receipts (post_id, revision, url, visibility, public, event_id, event_visibility,
                publisher_kind, published_by, cover_media_id, published_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`).run(
            post.id, post.published_revision, publication.postUrl(blog, post), post.visibility,
            post.visibility === 'public' && Boolean(decision && decision.listable),
            event ? event.event_id : null, event ? event.visibility : null,
            by.type === 'user' ? 'person' : 'service', name, cover, Number(at ?? post.published_at));
        return receiptDto(rows[0]);
    }

    /**
     * The person who scheduled a job, as the receipt's publisher; null (the Blog service) when none is on record or their
     * account was erased. Read in the publish's own transaction, right before its receipt is written.
     */
    async function scheduledBy(jobId) {
        const row = await db.prepare('SELECT scheduled_by FROM blog_schedule_requesters WHERE job_id = ?').get(jobId);
        if (!row || !row.scheduled_by || await erasureGuard.isErased(db, row.scheduled_by)) return null;
        return { type: 'user', id: row.scheduled_by };
    }

    /**
     * May this person publish this post on this blog by their membership alone (owner or editor, or the author of their
     * own post, on an active blog)? A Network role from their sign-in (staff, editorial) cannot be proven while they are
     * away, so a schedule never counts it: scheduling a publish asks this when the job is made and again when it is due.
     */
    async function memberMayPublish(subject, blog, post) {
        if (!subject || !blog) return false;
        return await access.canWrite(store, { kind: 'user', subject, staff: false, editorial: false }, blog, 'publish', post);
    }

    /**
     * A due scheduled publish: may the person who made the job still publish this post on this blog? Their membership
     * now, never the role they had when they scheduled it. The person is the one the request acted for: a person, or a
     * service acting for them (acting_subject; scheduled_by on rows made before it existed). A row with neither left is
     * a person whose account was erased since: they can no longer publish anything. A job with no row (made by the
     * service, or before people were recorded) runs as before. Read in the publish's own transaction, after the post's
     * row lock.
     */
    async function scheduleStillAllowed(jobId, post) {
        const row = await db.prepare('SELECT scheduled_by, acting_subject FROM blog_schedule_requesters WHERE job_id = ?').get(jobId);
        if (!row) return true;
        const subject = row.acting_subject || row.scheduled_by;
        if (!subject || await erasureGuard.isErased(db, subject)) return false;
        return await memberMayPublish(subject, await blogOf(post), post);
    }

    /**
     * The post's row, locked until the caller's transaction ends. Changes of its publication state take turns on it (a
     * publish, by hand or due, holds it too), and the row read after the wait is the one the other change wrote.
     * Order: pending jobs first (cancelPending), then this row, as publish does, so two of them never wait on each other.
     */
    async function lockedPost(id) {
        return await db.prepare('SELECT * FROM blog_posts WHERE id = ? FOR UPDATE').get(id);
    }

    const JOBS = store.scheduler.table;

    /**
     * A due job's handler goes on only while its job is still claimed (running): one that an unpublish, a delete or a
     * cancel of the schedule stopped (stopClaimed) does nothing, on the worker that claimed it and on a re-run after
     * its lease. Read after the post's row lock, so a stop is either committed by then or still waiting for this.
     */
    async function stillClaimed(jobId) {
        const row = await db.prepare(`SELECT status FROM ${JOBS} WHERE id = ?`).get(String(jobId));
        return Boolean(row && row.status === 'running');
    }

    /** A claimed job's effect is in place: its revision is the published one, or (an unpublish) the post is not published. */
    async function tookEffect(post, job) {
        if (job.action === 'unpublish') return post.state !== 'published';
        if (post.state !== 'published') return false;
        const number = job.revision == null ? ((await store.revisions.head(post.id)) || {}).number : job.revision;
        return post.published_revision === number;
    }

    /**
     * cancelPending leaves the jobs a worker has already claimed: they are running, not pending, and would still publish
     * (or unpublish) after the person took that back, or run again when the worker's lease runs out. Called under the
     * post's row lock (lockedPost), after any running handler's change committed: an unpublish or a delete stops them
     * all (a re-run would put the post back), a cancel of the schedule those that have not taken effect (a publish
     * that ran stands). Returns how many it stopped.
     */
    async function stopClaimed(post, { evenApplied }) {
        const jobs = await db.prepare(`SELECT id, action, revision FROM ${JOBS} WHERE entity_id = ? AND status = 'running' ORDER BY id`).all(post.id);
        let n = 0;
        for (const job of jobs) {
            if (!evenApplied && await tookEffect(post, job)) continue;
            n += (await db.prepare(`UPDATE ${JOBS} SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'running'`).run(store.now(), job.id)).changes;
        }
        return n;
    }

    /** The receipt of the publication a published post shows now, read in the caller's transaction. */
    async function currentReceipt(post) {
        if (!post || post.state !== 'published') return null;
        return receiptDto(await db.prepare('SELECT * FROM blog_publication_receipts WHERE post_id = ? AND revision = ? ORDER BY id DESC LIMIT 1')
            .get(post.id, post.published_revision));
    }

    const api = {
        VISIBILITIES, MEDIA_ROLES,

        get: async (id) => await q.byId.get(String(id || '')) || null,
        // A post's address in any case: the exact spelling first (an old row may differ only in case), then the
        // folded match readAddress would choose. The public page answers a 301 to the stored spelling.
        bySlug: async (blog, slug) => {
            const s = String(slug || '');
            return await q.bySlug.get(blog.id, s) || await q.foldedSlug.get(blog.id, s) || null;
        },
        // Preserve an exact old spelling before falling back to a folded one. Do not choose a
        // different post if the selected one is unreadable. For old case-colliding rows, the
        // lowercase spelling wins a folded match, then the oldest row with a stable ID tie-break.
        async readAddress(blog, slug) {
            const path = publication.postPath(blog, { slug });
            const exact = await q.bySlug.get(blog.id, slug);
            if (exact) return { post: exact };
            const history = await q.redirectPath.get(path);
            if (history) return { history: history.from_path };
            if (await q.deletedBySlug.get(blog.id, slug)) return { gone: true };
            const folded = await q.foldedSlug.get(blog.id, slug);
            if (folded) return { post: folded };
            const old = await q.foldedRedirectPath.get(path);
            if (old) return { history: old.from_path };
            return { gone: Boolean(await q.deletedByFold.get(blog.id, slug)) };
        },
        /** The live post with this address now or before a rename (its old address still redirects to it), else null. */
        async byAddress(blog, slug) {
            const lower = String(slug || '').toLowerCase();
            return await api.bySlug(blog, lower) || await q.byOldAddress.get(publication.postPath(blog, { slug: lower }), blog.id) || null;
        },
        blogOf,

        /** Must exist and not be deleted, else 404. */
        async mustGet(id) {
            const p = await api.get(id);
            if (!p || p.state === 'deleted') throw new ApiError(404, 'post.not_found', 'No such post');
            return p;
        },

        /**
         * Published posts for listings. `restricted` = also every members/private post (the viewer is
         * an editor of the blog or staff); `restrictedAuthor` = also the members/private posts that
         * author wrote (an author-level member, who may read only their own). Unlisted posts are never
         * listed. The caller picks the scope with access.listingScope so a list never names a post the
         * same viewer's post page would refuse.
         * filters: blogId, termIds (any), seriesId, authorSubject, restricted, restrictedAuthor, limit, offset
         */
        async listPublished({ service = null, categorySlug = null, blogId = null, termIds = null, seriesId = null, authorSubject = null, restricted = false, restrictedAuthor = null, limit = 20, offset = 0, order = 'recent' } = {}) {
            const where = ["p.state = 'published'"];
            const args = [];
            if (restricted) where.push("p.visibility IN ('public','members','private')");
            else if (restrictedAuthor) {
                where.push("(p.visibility = 'public' OR (p.visibility IN ('members','private') AND p.author_subject = ?))");
                args.push(restrictedAuthor);
            } else where.push("p.visibility = 'public'");
            if (service) { where.push('EXISTS (SELECT 1 FROM blog_devblog_slots ds WHERE ds.post_id = p.id AND ds.service = ?)'); args.push(service); }
            // 'devblog' (11-29) also holds the network's update posts (linked to the commits they cover): every one wears the
            // Devblog badge, and the Devblog tab said "Nothing published here yet" because they predate the category.
            if (categorySlug === 'devblog') { where.push("(EXISTS (SELECT 1 FROM blog_term_links l JOIN blog_terms t ON t.id = l.term_id WHERE l.entity_id = p.id AND t.slug = ? AND t.vocabulary <> 'tag') OR EXISTS (SELECT 1 FROM changelog_entries e WHERE e.post_id = p.id))"); args.push(categorySlug); }
            else if (categorySlug) { where.push("EXISTS (SELECT 1 FROM blog_term_links l JOIN blog_terms t ON t.id = l.term_id WHERE l.entity_id = p.id AND t.slug = ? AND t.vocabulary <> 'tag')"); args.push(categorySlug); }
            if (blogId) { where.push('p.blog_id = ?'); args.push(blogId); }
            if (seriesId) { where.push('p.series_id = ?'); args.push(seriesId); }
            if (authorSubject) { where.push('p.author_subject = ?'); args.push(authorSubject); }
            if (termIds) {
                if (!termIds.length) return { total: 0, posts: [] };
                where.push(`p.id IN (SELECT entity_id FROM blog_term_links WHERE term_id IN (${termIds.map(() => '?').join(',')}))`);
                args.push(...termIds);
            }
            where.push("EXISTS (SELECT 1 FROM blogs b WHERE b.id = p.blog_id AND b.status = 'active')");
            const w = where.join(' AND ');
            const total = (await db.prepare(`SELECT COUNT(*) AS n FROM blog_posts p WHERE ${w}`).get(...args)).n;
            const orderBy = order === 'series' ? 'COALESCE(p.series_position, 1e9), p.first_published_at, p.id' : 'p.published_at DESC, p.id DESC';
            const posts = await db.prepare(`SELECT p.* FROM blog_posts p WHERE ${w} ORDER BY ${orderBy} LIMIT ? OFFSET ?`).all(...args, limit, offset);
            return { total, posts };
        },

        /** The Network feed reads the public row and its ordered tag slugs in the same database snapshot. */
        async listPublicFeed(limit) {
            return db.prepare(`SELECT p.*, ARRAY(
                SELECT t.slug FROM blog_term_links l JOIN blog_terms t ON t.id = l.term_id
                WHERE l.entity_id = p.id AND t.vocabulary = 'tag' ORDER BY l.position, t.name
            ) AS feed_topics
                FROM blog_posts p WHERE p.state = 'published' AND p.visibility = 'public'
                AND EXISTS (SELECT 1 FROM blogs b WHERE b.id = p.blog_id AND b.status = 'active')
                ORDER BY p.published_at DESC, p.id DESC LIMIT ?`).all(limit);
        },

        /** Every non-deleted post of a blog, for its members' dashboard (authors: their own). */
        /** Each post's cover (its first unbroken cover attachment), in one query: Map post id → media id (the Studio). */
        async coversOf(postIds) {
            const ids = [...new Set((postIds || []).filter(Boolean))];
            if (!ids.length) return new Map();
            const rows = await db.prepare(`SELECT entity_id, media_id FROM blog_post_attachments WHERE role = 'cover' AND state <> 'broken'
                AND entity_id IN (${ids.map(() => '?').join(',')}) ORDER BY position, id DESC`).all(...ids);
            const out = new Map();
            for (const r of rows) if (!out.has(r.entity_id)) out.set(r.entity_id, r.media_id);
            return out;
        },
        async listForDashboard(blog, viewer) {
            const role = await access.effectiveRole(store, viewer, blog);
            if (!role && !access.isStaff(viewer)) return [];
            const own = role === 'author' ? ' AND author_subject = ?' : '';
            const args = role === 'author' ? [blog.id, viewer.subject] : [blog.id];
            return await db.prepare(`SELECT * FROM blog_posts WHERE blog_id = ? AND state <> 'deleted'${own} ORDER BY updated_at DESC LIMIT 500`).all(...args);
        },

        head: async (post) => await store.revisions.head(post.id),
        revision: async (post, n) => await store.revisions.get(post.id, n),
        revisions: async (post, opts) => await store.revisions.list(post.id, opts),
        diff: async (post, from, to, mode) => await store.revisions.diff(post.id, from, to, { mode: mode === 'word' ? 'word' : 'line' }),
        pendingJobs: async (post) => (await store.scheduler.jobs(post.id)).filter((j) => j.status === 'pending' || j.status === 'running'),
        attachments: async (post) => await store.attachments.list(post.id),
        citations: async (post, rev) => (rev ? await store.citations.forRevision(post.id, rev) : []),

        // ── Writes ──────────────────────────────────────────

        /** A new draft (revision 1). Returns { post, revision }. */
        async create(viewer, blog, input = {}, { traceparent } = {}) {
            const subject = actingSubject(viewer);
            if (!await access.canWrite(store, viewer, blog, 'create')) throw new ApiError(403, 'blog.forbidden', 'You cannot write on this blog');
            const t = title(input.title);
            const content = bodyOf(input);
            // A person's default audience for new posts (VISIBILITY-EVERYWHERE rule 1); a per-post choice
            // in the form or the API still wins.
            let wanted = input.visibility;
            if ((wanted === undefined || wanted === null || wanted === '') && sharing) wanted = await sharing.defaultOf(subject, 'post');
            const vis = visibilityOf(blog, wanted, input.entitlementKey ?? input.entitlement_key);
            const rec = authorshipFor(viewer, input, null);
            return await addressWrite(async () => {
                const now = store.now();
                const id = newPostId(now);
                // Never an address another post had: its redirect stays. One from the title gets a number; one the caller
                // chose (the API's slug) is refused with 409 like an edit, before anything is written.
                const slug = await slugFor(blog, input.slug || t, null, { chosen: Boolean(input.slug) });
                const ser = await seriesOf(blog, input, { series_id: null, series_position: null });
                await q.insert.run({
                    id, blog_id: blog.id, slug, ...vis, author_subject: subject, ...ser,
                    allow_comments: input.allowComments === undefined && input.allow_comments === undefined ? 1 : (truthy(input.allowComments ?? input.allow_comments) ? 1 : 0),
                    noindex: truthy(input.noindex) ? 1 : 0, now,
                });
                const { revision } = await store.revisions.create({
                    entityId: id, expectedRevision: 0, content, fields: { title: t, summary: summary(input.summary), ...presentation(input) },
                    meta: { authorship: rec }, author: authorLabel(viewer), message: input.message || 'First draft',
                });
                await attachCitations({ id }, revision.number, input.citations);
                await attachNamedMedia(id, content);
                // A new post is a draft: Only me until its author shares it (the Share sheet) or publishes it.
                if (sharing) await sharing.register(viewer, id, 'private');
                const post = await q.byId.get(id);
                await setTerms(blog, post, input);
                // The draft names its subject for the Dock: the blog and the post's own title, the run
                // that wrote it (when an agent did) and the skill it ran. A person's draft carries no run.
                await outbox.emit({
                    event_type: 'blog.post.created', actor: actorRef(viewer), visibility: 'internal', priority: 'low',
                    subject: { type: 'post', id, revision: revision.number },
                    payload: {
                        blog: { id: blog.id, handle: blog.handle, title: blog.title, url: publication.blogPath(blog) },
                        post: { id, title: t, url: publication.postPath(blog, post) },
                        state: 'draft', visibility: post.visibility, authorship: rec.mode,
                        skill: (rec.workflow && rec.workflow.id) || 'blog.post.create',
                        run_id: (rec.workflow && rec.workflow.runId) || null,
                        ...(rec.workflow ? { workflow: rec.workflow } : {}),
                    },
                }, { traceparent });
                return { post: await q.byId.get(id), revision };
            });
        },

        /**
         * Edit: content (title/body/summary) becomes a new revision (expectedRevision required, 412
         * on conflict); slug, visibility, taxonomy, series and flags change the post row. A slug
         * change leaves a 301 from the old path.
         */
        async update(viewer, post, input = {}, { traceparent } = {}) {
            actingSubject(viewer);
            const blog = await blogOf(post);
            if (!await access.canWrite(store, viewer, blog, 'edit', post)) throw new ApiError(403, 'post.forbidden', 'You cannot edit this post');
            if (post.state === 'deleted') throw new ApiError(404, 'post.not_found', 'No such post');
            return await addressWrite(async () => {
                const before = await publication.beforeChange(blog, post);
                const head = await store.revisions.head(post.id);
                let revision = head;
                let created = false;
                const contentChange = input.title !== undefined || input.body !== undefined || input.markdown !== undefined || input.blocks !== undefined || input.summary !== undefined
                    || ['layout', 'art', 'look', 'cover', 'site', 'sections', 'autolink'].some((k) => input[k] !== undefined);
                if (contentChange) {
                    const expected = input.expectedRevision ?? input.expected_revision;
                    if (expected == null || expected === '') throw new ApiError(428, 'revision.expected_required', 'Send expectedRevision (the revision you edited) so concurrent edits are not lost');
                    const fields = {
                        title: input.title !== undefined ? title(input.title) : head.fields.title,
                        summary: input.summary !== undefined ? summary(input.summary) : (head.fields.summary || null),
                        ...presentation(input, head.fields || {}),
                    };
                    const rec = authorshipFor(viewer, input, publication.authorshipOf(head));
                    const out = await store.revisions.create({
                        entityId: post.id, expectedRevision: parseInt(expected, 10), content: (input.body !== undefined || input.markdown !== undefined || input.blocks !== undefined) ? bodyOf(input) : head.content,
                        fields, meta: { authorship: rec }, author: authorLabel(viewer), message: input.message || null,
                    });
                    revision = out.revision;
                    created = out.created;
                    if (created && (input.body !== undefined || input.markdown !== undefined || input.blocks !== undefined)) await attachNamedMedia(post.id, bodyOf(input));
                    if (created) {
                        // An edit that does not send citations keeps the ones it had (the /write editor does not
                        // resend them); sending a list, even an empty one, replaces them.
                        if (input.citations !== undefined) await attachCitations(post, revision.number, input.citations);
                        else await store.citations.carryForward({ entityId: post.id, fromRevision: head.number, toRevision: revision.number, attachedBy: viewer.subject });
                    }
                }
                const sets = {};
                let wantSlug = input.slug !== undefined && input.slug !== '' && input.slug !== post.slug ? input.slug : null;
                const chosen = Boolean(wantSlug);
                // 12-18 (the owner: a renamed post kept its old title in the link): a post that was never published has no
                // link out in the world yet, so it follows its title unless the edit chose an address of its own.
                if (!wantSlug && !post.first_published_at && input.title !== undefined && title(input.title) !== head.fields.title) wantSlug = title(input.title);
                if (wantSlug) {
                    const slug = await slugFor(blog, wantSlug, post.id, { chosen });
                    if (slug !== post.slug) {
                        await store.redirects.recordMove(post.id, publication.postPath(blog, post), publication.postPath(blog, { ...post, slug }), { reason: 'slug_changed' });
                        sets.slug = slug;
                    }
                }
                if (input.visibility !== undefined || input.entitlementKey !== undefined || input.entitlement_key !== undefined) {
                    Object.assign(sets, visibilityOf(blog, input.visibility ?? post.visibility, input.entitlementKey ?? input.entitlement_key ?? post.entitlement_key));
                }
                Object.assign(sets, await seriesOf(blog, input, { series_id: post.series_id, series_position: post.series_position }));
                if (input.allowComments !== undefined || input.allow_comments !== undefined) sets.allow_comments = truthy(input.allowComments ?? input.allow_comments) ? 1 : 0;
                // Hide from search engines: the editor form also sends the value it showed (noindexWas). A form that leaves
                // the box as it found it changes nothing, so an older tab saved after a newer one cannot undo that tab's
                // choice; only a box the person moved is written. Callers without noindexWas set the value they send.
                if (input.noindex !== undefined) {
                    const want = truthy(input.noindex) ? 1 : 0;
                    const was = input.noindexWas ?? input.noindex_was;
                    if (was === undefined || was === null || was === '' || want !== (truthy(was) ? 1 : 0)) sets.noindex = want;
                }
                const keys = Object.keys(sets);
                // The post as it is now, held until this edit commits: a publish or unpublish that landed while this edit
                // waited is the one decided on below, and the select is compared with the column it actually changes.
                const cur = sharing && sets.visibility ? await db.prepare('SELECT state, visibility FROM blog_posts WHERE id = ? FOR UPDATE').get(post.id) : null;
                await db.prepare(`UPDATE blog_posts SET ${keys.map((k) => `${k} = @${k}`).concat('updated_at = @now').join(', ')} WHERE id = @id`)
                    .run({ ...sets, now: store.now(), id: post.id });
                // The editor's "Who can read it" moves the share row of a published post, so the sheet and the select
                // never disagree. On a post that is not out it only names who may read it once published (applyPublish
                // widens the row then): Only me and Members only narrow the row at once, nothing else opens it.
                // Only a choice that changes the select moves the row: the sheet's Specific people reads "Only me" in
                // the select, and saving the text with it as it was must not take the post from the people on it.
                if (cur && cur.visibility !== sets.visibility) {
                    const narrows = sets.visibility === 'private' || sets.visibility === 'members';
                    if (narrows || cur.state === 'published') await sharing.syncAudience(post.id, sets.visibility);
                }
                await setTerms(blog, post, input);
                const out = await publication.afterChange(before, post.id, { actor: viewer, traceparent });
                // A published post made public, unlisted, members-only or private, or moved to a new address, sends an
                // updated event: readers now get what its last receipt does not say, so the change is receipted too.
                if (out.action === 'updated' && out.post.state === 'published') await recordReceipt(out, viewer, { at: store.now() });
                return { post: out.post, revision, created };
            });
        },

        /**
         * The idempotent effect: revision N is the published one. Returns { changed, post, receipt }, all from this
         * transaction: the receipt it wrote, or (nothing changed) the one of the publication already in place.
         * Editor and scheduled publishes of a post take turns on its row (FOR UPDATE), and the UPDATE only applies when
         * revision N is not already the published one, so two publishes racing to the same transition write one
         * receipt. A later publish after an unpublish is a new transition and gets its own.
         */
        // at (11-29): when the post counts as published, for the pipeline's own posts only (auto-publish dates a day's
        // update to that day); never later than now. The HTTP routes never pass it.
        // jobId (a due scheduled publish): its receipt names the person who scheduled that job, read in this transaction.
        async applyPublish(postId, revisionNumber, actor, { traceparent, at, jobId = null } = {}) {
            return await store.tx(async () => {
                const post = await db.prepare('SELECT * FROM blog_posts WHERE id = ? FOR UPDATE').get(postId);
                // A due job that was stopped after its claim (the person unpublished, deleted or cancelled it) does nothing.
                if (jobId && !await stillClaimed(jobId)) return { changed: false, post, receipt: await currentReceipt(post) };
                if (!post || post.state === 'deleted') throw new ApiError(409, 'post.deleted', 'The post was deleted');
                const rev = revisionNumber ? await store.revisions.get(post.id, revisionNumber) : await store.revisions.head(post.id);
                if (!rev) throw new ApiError(404, 'revision.not_found', `No revision ${revisionNumber} of this post`);
                const unchanged = async () => {
                    const cur = await q.byId.get(post.id);
                    return { changed: false, post: cur, receipt: await currentReceipt(cur) };
                };
                if (post.state === 'published' && post.published_revision === rev.number) return await unchanged();
                // Lost the right since scheduling (removed, made a lesser role, the blog suspended): the post stays
                // non-public, and after the job's retries it goes back to draft with blog.schedule.failed (runScheduled).
                if (jobId && !await scheduleStillAllowed(jobId, post)) {
                    throw new ApiError(403, 'schedule.publisher_forbidden', 'The person who scheduled this publish can no longer publish on this blog');
                }
                await validatePublication(post, rev);
                const before = await publication.beforeChange(await blogOf(post), post);
                const now = store.now();
                const when = Number.isFinite(at) && at > 0 && at < now ? at : now;
                const set = await db.prepare(`UPDATE blog_posts SET state = 'published', published_revision = ?, first_published_at = COALESCE(first_published_at, ?),
                            published_at = ?, updated_at = ? WHERE id = ? AND NOT (state = 'published' AND published_revision = ?)`)
                    .run(rev.number, when, when, now, post.id, rev.number);
                // Another publish made revision N the published one since this one read the row: it wrote the receipt.
                if (!set.changes) return await unchanged();
                // Publishing a draft that was never shared widens it to the visibility the author chose.
                if (sharing) await sharing.syncAudience(post.id, post.visibility);
                // Dated more than two days back: published quietly (no product event; publication.afterChange).
                const out = await publication.afterChange(before, post.id, { actor, traceparent, quiet: now - when > 2 * 86400000 });
                const receipt = await recordReceipt(out, (jobId && await scheduledBy(jobId)) || actor);
                return { changed: true, post: out.post, receipt };
            });
        },

        /**
         * After the Share sheet (or applying a default to posts already written) moved a post's audience: re-sync it and,
         * when a published post now has another audience, receipt what readers get, naming who changed it (actor, from
         * the share log; null is the Blog service). before: the post as it was, read in the share's own transaction.
         */
        async afterAudienceChange(before, postId, actor = null) {
            return await store.tx(async () => {
                if (!await db.prepare('SELECT id FROM blog_posts WHERE id = ? FOR UPDATE').get(postId)) return null;
                // activity: false — sharing's onAudienceChange already recorded the AI activity in the audience
                // change's own transaction (item 172); this runs after that commit.
                const out = await publication.afterChange(before, postId, { actor: null, activity: false });
                if (out.action === 'updated' && out.post.state === 'published' && before && before.visibility !== out.post.visibility) {
                    await recordReceipt(out, actor, { at: store.now() });
                }
                return out;
            });
        },

        // The post's row is read FOR UPDATE: a due scheduled publish holding it commits first, and this unpublishes what
        // that wrote (an unlocked read saw it scheduled, did nothing, and the post went live after its unpublish ran).
        // jobId (a due scheduled unpublish): nothing when that job was stopped after its claim (a cancel of the schedule).
        async applyUnpublish(postId, actor, { traceparent, jobId = null } = {}) {
            return await store.tx(async () => {
                const post = await lockedPost(postId);
                if (jobId && !await stillClaimed(jobId)) return { changed: false, post };
                if (!post || post.state === 'deleted') throw new ApiError(409, 'post.deleted', 'The post was deleted');
                if (post.state !== 'published') return { changed: false, post };
                const before = await publication.beforeChange(await blogOf(post), post);
                await db.prepare("UPDATE blog_posts SET state = 'unpublished', updated_at = ? WHERE id = ?").run(store.now(), post.id);
                // Unpublishing takes it back to Only me: the share row must not keep a public door open.
                if (sharing) await sharing.syncAudience(post.id, 'private');
                return { changed: true, post: (await publication.afterChange(before, post.id, { actor, traceparent })).post };
            });
        },

        async publish(viewer, post, { revision, at } = {}, ctx = {}) {
            actingSubject(viewer);
            if (!await access.canWrite(store, viewer, await blogOf(post), 'publish', post)) throw new ApiError(403, 'post.forbidden', 'You cannot publish this post');
            const n = revision == null || revision === '' ? null : parseInt(revision, 10);
            return await store.tx(async () => {
                await store.scheduler.cancelPending(post.id, 'publish');
                return await api.applyPublish(post.id, n, viewer, { ...ctx, at });
            });
        },

        async unpublish(viewer, post, ctx = {}) {
            actingSubject(viewer);
            if (!await access.canWrite(store, viewer, await blogOf(post), 'unpublish', post)) throw new ApiError(403, 'post.forbidden', 'You cannot unpublish this post');
            const moderation = await byStaff(viewer, await blogOf(post), 'unpublish', post);
            return await store.tx(async () => {
                await store.scheduler.cancelPending(post.id);
                // A claimed job is not pending and runs anyway: when its publish holds the row, wait for it, so a post it
                // just published is unpublished (tombstoned in Search, off the feeds), not set back to a draft.
                const cur = await lockedPost(post.id);
                // A claimed job that has not run yet would publish the post the person takes back now; one that ran would
                // run again after a lost lease and put it back.
                await stopClaimed(cur, { evenApplied: true });
                let out;
                if (cur.state === 'scheduled') {
                    await db.prepare("UPDATE blog_posts SET state = 'draft', updated_at = ? WHERE id = ?").run(store.now(), post.id);
                    out = { changed: true, post: await q.byId.get(post.id) };
                } else {
                    out = await api.applyUnpublish(post.id, viewer, ctx);
                }
                if (moderation && out.changed) await moderated('post.unpublished', cur, viewer, ctx, { previous: cur.state });
                return out;
            });
        },

        /**
         * Schedule a publish (of revision N, default the head) or an unpublish at a future time.
         * Idempotent: the same (post, action, time, revision) is one job.
         */
        async schedule(viewer, post, { at, revision, action = 'publish' } = {}) {
            actingSubject(viewer);
            const blog = await blogOf(post);
            if (!await access.canWrite(store, viewer, blog, action === 'unpublish' ? 'unpublish' : 'publish', post)) throw new ApiError(403, 'post.forbidden', 'You cannot schedule this post');
            if (!['publish', 'unpublish'].includes(action)) throw new ApiError(422, 'schedule.invalid_action', 'action is publish or unpublish');
            const t = at instanceof Date ? at.getTime() : typeof at === 'number' ? at : Date.parse(at);
            if (!Number.isFinite(t)) throw new ApiError(422, 'schedule.invalid_time', 'at must be an ISO 8601 time');
            if (t <= store.now()) throw new ApiError(422, 'schedule.in_past', 'Scheduled time must be in the future');
            const rev = action === 'publish' ? (revision ? await store.revisions.get(post.id, parseInt(revision, 10)) : await store.revisions.head(post.id)) : null;
            if (action === 'publish') {
                if (!rev) throw new ApiError(404, 'revision.not_found', 'No such revision');
                await validatePublication(post, rev);
                // The job is checked against this person's membership when it is due (scheduleStillAllowed): a sign-in
                // role alone would be accepted now and refused then, so it is refused now.
                if (!await memberMayPublish(viewer.subject, blog, post)) {
                    throw new ApiError(403, 'schedule.publisher_forbidden', 'Scheduling a publish needs a role on this blog (owner, editor, or the author of this post): publish it now instead');
                }
            }
            return await store.tx(async () => {
                const spec = { entityId: post.id, action, runAt: t, revision: rev ? rev.number : null };
                let { job, created } = await store.scheduler.schedule(spec);
                // A cancelled job keeps its key (post, action, time, revision; openvibe-publishing/schedule), so setting
                // the same time again after a cancel would get the cancelled job back: the post says scheduled and
                // nothing runs (nor would it name who scheduled it again). A new key after each cancelled job, so a
                // repeat or a double click still finds that one new job.
                // The same goes for a pending publish whose maker can no longer publish (removed, made a lesser role, their
                // account erased): it would be refused when due, so a repeat by a person who may publish replaces it with
                // their own job rather than answering with one that cannot run. A job that can still run is kept as it is.
                const refusedWhenDue = async (j) => !created && action === 'publish' && j.status === 'pending' && !await scheduleStillAllowed(j.id, post);
                for (let n = 0; job.status === 'cancelled' || await refusedWhenDue(job); n++) {
                    if (n >= 100) throw new ApiError(409, 'schedule.too_many_cancels', 'This time was scheduled and cancelled too often: pick another time');
                    if (job.status !== 'cancelled') await store.scheduler.cancel(job.id);
                    ({ job, created } = await store.scheduler.schedule({ ...spec, key: `${post.id}:${action}:${t}:${spec.revision ?? '-'}:after:${job.id}` }));
                }
                // A concurrent editor publish may hold this row. Wait for it before deciding the new state.
                const cur = await lockedPost(post.id);
                if (action === 'publish' && (cur.state === 'draft' || cur.state === 'unpublished')) {
                    await db.prepare("UPDATE blog_posts SET state = 'scheduled', updated_at = ? WHERE id = ?").run(store.now(), post.id);
                }
                // The receipt of a due publish names the person who made the job. Only the request that made it says who:
                // a repeat of an existing job (whoever sends it) never adds or changes a name, so a job made by the
                // service, or before this record existed, stays the service's. Not a person erased meanwhile
                // (erasure-guard, after the post's row lock).
                // Every publish job a request makes records the person it acted for (acting_subject), the one checked when
                // it is due, also when a service made it for them (X-OV-Origin ai: receipted as the service). A person
                // erased meanwhile leaves a row with no name, which is refused when due.
                const by = actorRef(viewer);
                if (created && action === 'publish') {
                    const erased = await erasureGuard.isErased(db, viewer.subject);
                    await db.prepare('INSERT INTO blog_schedule_requesters (job_id, scheduled_by, acting_subject, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (job_id) DO NOTHING')
                        .run(job.id, by.type === 'user' && !erased ? by.id : null, erased ? null : viewer.subject, store.now());
                }
                return { job, created, post: await q.byId.get(post.id) };
            });
        },

        async cancelSchedule(viewer, post) {
            actingSubject(viewer);
            if (!await access.canWrite(store, viewer, await blogOf(post), 'publish', post)) throw new ApiError(403, 'post.forbidden', 'You cannot change this post');
            return await store.tx(async () => {
                const n = await store.scheduler.cancelPending(post.id);
                // Too late for a job already running: its publish stands, the post is not made a published draft.
                const cur = await lockedPost(post.id);
                // A job claimed but not run yet is still cancelled: it does nothing when its worker goes on.
                const stopped = await stopClaimed(cur, { evenApplied: false });
                if (cur.state === 'scheduled') await db.prepare("UPDATE blog_posts SET state = 'draft', updated_at = ? WHERE id = ?").run(store.now(), post.id);
                return { cancelled: n + stopped, post: await q.byId.get(post.id) };
            });
        },

        /**
         * Worker step: claim and run due jobs. A failed job (after its retries) emits
         * blog.schedule.failed and returns a scheduled post to draft. That includes a publish whose scheduler can no
         * longer publish on the blog (applyPublish, scheduleStillAllowed).
         */
        async runScheduled(worker) {
            const summary = await store.scheduler.runDue({
                worker,
                handler: async (job) => (job.action === 'publish'
                    ? (await api.applyPublish(job.entityId, job.revision, null, { jobId: job.id })).changed
                    : (await api.applyUnpublish(job.entityId, null, { jobId: job.id })).changed),
            });
            for (const job of summary.failed) {
                await store.tx(async () => {
                    // Locked like every other state change: a cancel and a new schedule either committed before this
                    // read or wait for it (their schedule then re-reads the row and sets 'scheduled' itself). State
                    // alone cannot tell a stale reset from a live one: cancelled and scheduled again, the post is
                    // 'scheduled' again for the new job, and drafting it would show a draft that publishes anyway.
                    // Reset only when the failed job is still the current one: no other publish pending or running. Only a
                    // publish makes the post 'scheduled' (schedule()); a pending unpublish of a post that never published
                    // does nothing when due (applyUnpublish), so it does not keep the post scheduled.
                    const post = await lockedPost(job.entityId);
                    const superseded = post && await db.prepare(`SELECT id FROM ${JOBS} WHERE entity_id = ? AND action = 'publish' AND status IN ('pending', 'running') AND id <> ? LIMIT 1`).get(post.id, String(job.id));
                    if (post && post.state === 'scheduled' && !superseded) await db.prepare("UPDATE blog_posts SET state = 'draft', updated_at = ? WHERE id = ? AND state = 'scheduled'").run(store.now(), post.id);
                    await outbox.emit({
                        event_type: 'blog.schedule.failed', actor: { type: 'service', id: 'blog' }, visibility: 'internal', priority: 'important',
                        subject: { type: 'post', id: job.entityId, ...(job.revision ? { revision: job.revision } : {}) },
                        payload: { job_id: job.id, action: job.action, revision: job.revision, run_at: job.runAt, attempts: job.attempts, error: job.lastError, blog_id: post ? post.blog_id : null },
                    });
                });
                log.warn(`[Blog] scheduled ${job.action} of ${job.entityId} failed: ${job.lastError}`);
            }
            return summary;
        },

        /** Soft delete: readers get 410, Search a tombstone, revisions are kept. */
        async remove(viewer, post, ctx = {}) {
            actingSubject(viewer);
            const blog = await blogOf(post);
            if (!await access.canWrite(store, viewer, blog, 'delete', post)) throw new ApiError(403, 'post.forbidden', 'You cannot delete this post');
            const moderation = await byStaff(viewer, blog, 'delete', post);
            return await store.tx(async () => {
                await store.scheduler.cancelPending(post.id);
                // Locked like an unpublish: a running due publish commits first (before is what readers had), and its job
                // is stopped, so it neither publishes the deleted post nor retries into blog.schedule.failed.
                const cur = await lockedPost(post.id);
                await stopClaimed(cur, { evenApplied: true });
                const before = await publication.beforeChange(blog, cur);
                const now = store.now();
                await db.prepare("UPDATE blog_posts SET state = 'deleted', deleted_at = ?, updated_at = ? WHERE id = ?").run(now, now, post.id);
                if (moderation && cur.state !== 'deleted') await moderated('post.deleted', cur, viewer, ctx, { previous: cur.state });
                return await publication.afterChange(before, post.id, { actor: viewer, ...ctx });
            });
        },

        /** Revert = a new revision copying revision N (content, fields and its authorship). */
        async revert(viewer, post, { toRevision, expectedRevision } = {}) {
            actingSubject(viewer);
            if (!await access.canWrite(store, viewer, await blogOf(post), 'edit', post)) throw new ApiError(403, 'post.forbidden', 'You cannot edit this post');
            const target = await store.revisions.get(post.id, parseInt(toRevision, 10));
            if (!target) throw new ApiError(404, 'revision.not_found', `No revision ${toRevision}`);
            return await store.tx(async () => {
                const { revision } = await store.revisions.revert({
                    entityId: post.id, toRevision: target.number, expectedRevision: parseInt(expectedRevision, 10),
                    author: authorLabel(viewer), meta: { authorship: publication.authorshipOf(target) },
                });
                await store.citations.carryForward({ entityId: post.id, fromRevision: target.number, toRevision: revision.number, attachedBy: viewer.subject });
                await db.prepare('UPDATE blog_posts SET updated_at = ? WHERE id = ?').run(store.now(), post.id);
                return { revision, post: await q.byId.get(post.id) };
            });
        },

        /**
         * Posts whose head revision is AI-generated and nobody has approved it yet: what a person
         * still has to review before the post can be published or indexed. Only posts this viewer
         * may review, oldest first. The gate's own reasons and words come with each item, and an
         * ai_editor decision is named in `reviewed` (an approval publishes and leaves the queue; a
         * rejection stays until a person decides).
         */
        async pendingReviews(viewer) {
            // Only the candidates, in SQL (12-24: the 1,000 oldest published posts were read and filtered here, so once
            // more were published a newer AI post that waited never showed): published posts on active blogs whose head
            // revision is AI-written (or a stub provider's) and has no person's review and no AI editor approval.
            // No cap: each is a post a person still has to look at. The gate below decides as before.
            const rows = await db.prepare(`SELECT p.*, h.number AS head_number FROM blog_posts p
                JOIN blogs b ON b.id = p.blog_id
                JOIN LATERAL (SELECT r.number, r.meta FROM blog_post_revisions r WHERE r.entity_id = p.id ORDER BY r.number DESC LIMIT 1) h ON true
                WHERE p.deleted_at IS NULL AND p.state = 'published' AND b.status = 'active'
                  AND (h.meta #>> '{authorship,mode}' = 'ai' OR COALESCE(h.meta #>> '{authorship,stubProvider}', '') NOT IN ('', 'false', '0', 'null'))
                  AND NOT EXISTS (SELECT 1 FROM blog_post_reviews v WHERE v.entity_id = p.id AND v.revision = h.number
                      AND v.reviewer_kind IS DISTINCT FROM 'ai_editor')
                  AND COALESCE((SELECT v.decision FROM blog_post_reviews v WHERE v.entity_id = p.id AND v.revision = h.number
                      AND v.reviewer_kind = 'ai_editor' ORDER BY v.id DESC LIMIT 1), '') <> 'approved'
                ORDER BY p.created_at, p.id`).all();
            const blogById = new Map();
            const items = [];
            for (let i = 0; i < rows.length; i += 500) {
                const chunk = rows.slice(i, i + 500);
                const refs = chunk.map((p) => ({ entityId: p.id, revision: Number(p.head_number) }));
                const [heads, reviews] = await Promise.all([store.revisions.getMany(refs), store.reviews.latestByKindMany(refs)]);
                for (const [n, row] of chunk.entries()) {
                    const post = { ...row };
                    delete post.head_number;
                    if (!blogById.has(post.blog_id)) blogById.set(post.blog_id, await blogOf(post));
                    const blog = blogById.get(post.blog_id);
                    if (!blog || !await access.canWrite(store, viewer, blog, 'publish', post)) continue;
                    const head = heads[n];
                    const rec = publication.authorshipOf(head);
                    if (!head || !publication.needsReview(rec)) continue;
                    const kinds = reviews[n];
                    if (kinds.person) continue;   // a person's decision, approved or rejected, has been made for this revision
                    if (kinds.ai_editor && kinds.ai_editor.decision === 'approved') continue;   // the AI editor approved it: published and indexable
                    const ai = kinds.ai_editor;
                    const decision = await publication.decide(blog, post, head, { review: reviewKind.latestOf(kinds) });
                    if (decision && decision.indexable) continue;
                    items.push({
                        site: 'blog',
                        kind: post.state === 'draft' ? 'blog_draft' : 'blog_post',
                        id: post.id,
                        title: head.fields.title || post.slug,
                        revision: head.number,
                        state: post.state,
                        url: publication.postUrl(blog, post),
                        editUrl: `/write/posts/${post.id}`,
                        createdAt: new Date(head.createdAt).toISOString(),
                        reasons: decision.reasons.map((r) => ({ ...r, text: (seo.REASON_BY_CODE[r.code] || {}).description || r.code })),
                        reviewed: ai ? { kind: reviewKind.AI_EDITOR, decision: ai.decision, by: ai.reviewer, at: ai.reviewedAt, label: reviewKind.aiEditorVerdict(ai) } : null,
                        review: { method: 'POST', path: `/api/v1/posts/${encodeURIComponent(post.id)}/reviews` },
                        ...(post.state === 'draft' ? { publish: { method: 'POST', path: `/api/v1/posts/${encodeURIComponent(post.id)}/publish` } } : {}),
                    });
                }
            }
            return items.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
        },

        /**
         * A review of one revision: a signed-in person's (what lets an AI draft be published and
         * indexed), or the AI editor's — a svc:… service principal acting as itself with
         * blog.review.ai_editor — recorded with kind `ai_editor`, never as a person's review.
         */
        async review(viewer, post, { revision, decision, note } = {}, ctx = {}) {
            const aiEditor = isAiEditor(viewer);
            if (!aiEditor && (!viewer || viewer.kind !== 'user' || !viewer.subject)) throw new ApiError(403, 'review.person_required', 'Only a signed-in person (or the AI editor) can review a revision');
            const blog = await blogOf(post);
            if (!aiEditor && !await access.canWrite(store, viewer, blog, 'publish', post)) throw new ApiError(403, 'post.forbidden', 'You cannot review this post');
            const n = parseInt(revision, 10);
            if (!await store.revisions.get(post.id, n)) throw new ApiError(404, 'revision.not_found', `No revision ${revision}`);
            return await store.tx(async () => {
                const before = await publication.beforeChange(blog, post);
                const row = aiEditor
                    ? await store.reviews.recordAiEditor({ entityId: post.id, revision: n, principal: viewer.service, decision, note })
                    : await store.reviews.record({ entityId: post.id, revision: n, reviewer: viewer.subject, decision, note });
                await publication.afterChange(before, post.id, { actor: viewer, ...ctx });
                return row;
            });
        },

        /**
         * OpenVibe's AI editor approves a revision from inside Blog (the Patch notes auto-publish, 2026-11-28): the same
         * ai_editor row a svc: principal with blog.review.ai_editor writes over the API, under svc:blog-editor. Never
         * reachable over HTTP; the label stays "Checked by OpenVibe's AI editor".
         */
        async reviewAsEditor(post, { revision, decision = 'approved', note = null } = {}, ctx = {}) {
            const n = parseInt(revision, 10);
            if (!await store.revisions.get(post.id, n)) throw new ApiError(404, 'revision.not_found', `No revision ${revision}`);
            const blog = await blogOf(post);
            return await store.tx(async () => {
                const before = await publication.beforeChange(blog, post);
                const row = await store.reviews.recordAiEditor({ entityId: post.id, revision: n, principal: 'svc:blog-editor', decision, note });
                await publication.afterChange(before, post.id, { actor: { kind: 'service', service: 'svc:blog-editor' }, ...ctx });
                return row;
            });
        },

        // The role 'file' is only for a file the reader has looked at (domain/post-files.js), never an id sent in by hand.
        async attach(viewer, post, { mediaId, role = 'inline', alt = null, caption = null, position = 0 } = {}, { coverMode = null, read = false } = {}) {
            actingSubject(viewer);
            if (!await access.canWrite(store, viewer, await blogOf(post), 'edit', post)) throw new ApiError(403, 'post.forbidden', 'You cannot edit this post');
            const id = String(mediaId || '').trim();
            if (!isMediaId(id) || !id.startsWith('med_')) throw new ApiError(422, 'media.invalid_id', 'Attach an OpenVibe.Media object id (med_…)');
            if (!MEDIA_ROLES.includes(role) && !(role === 'file' && read)) throw new ApiError(422, 'media.invalid_role', `role must be one of ${MEDIA_ROLES.join(', ')}`);
            const pos = parseInt(position, 10);
            const attach = () => store.attachments.attach({
                entityId: post.id, mediaId: id, role, alt: alt || null, caption: caption || null, position: Number.isInteger(pos) ? pos : 0,
            });
            if (role !== 'cover') {
                const attached = await attach();
                media?.forget?.(id);
                return attached;
            }
            let replaced = [];
            const attached = await store.tx(async () => {
                // Serialize generated replacements with other cover writes to this post.
                const current = await db.prepare('SELECT state FROM blog_posts WHERE id = ? FOR UPDATE').get(post.id);
                if (!current || current.state === 'deleted') throw new ApiError(404, 'post.not_found', 'There is no such post');
                if (!coverMode) return await attach();
                if (coverMode === 'if-missing') {
                    const existing = await db.prepare(`SELECT 1 FROM blog_post_attachments
                        WHERE entity_id = ? AND role = 'cover' AND state <> 'broken' LIMIT 1`).get(post.id);
                    if (existing) return null;
                }
                replaced = await db.prepare("DELETE FROM blog_post_attachments WHERE entity_id = ? AND role = 'cover' RETURNING media_id").all(post.id);
                return await attach();
            });
            if (attached) {
                media?.forget?.(id);
                for (const row of replaced) media?.forget?.(row.media_id);
            }
            return attached;
        },

        setPublishGate,

        /** The receipt of the post's current publication (null when it is not published, or was published before receipts). */
        async receipt(post) {
            return await currentReceipt(await q.byId.get(post.id));
        },

        /** Every publication of the post, newest first. */
        async receipts(post, { limit = 20 } = {}) {
            const n = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
            return (await db.prepare('SELECT * FROM blog_publication_receipts WHERE post_id = ? ORDER BY id DESC LIMIT ?').all(post.id, n)).map(receiptDto);
        },

        async detach(viewer, post, attachmentId) {
            actingSubject(viewer);
            if (!await access.canWrite(store, viewer, await blogOf(post), 'edit', post)) throw new ApiError(403, 'post.forbidden', 'You cannot edit this post');
            const attachment = await store.attachments.get(attachmentId);
            const removed = await store.attachments.detach(post.id, attachmentId);
            if (removed && attachment?.entityId === post.id) media?.forget?.(attachment.mediaId);
            // A file or a kept picture taken off a post closes in Media unless another open post still has it.
            if (removed && attachment?.entityId === post.id && files) {
                if (attachment.role === 'file') await files.queue([attachment.mediaId]);
                else if (files.requeue) await files.requeue([attachment.mediaId]);
            }
            return removed;
        },
    };
    return api;
}

module.exports = { createPosts, VISIBILITIES, MEDIA_ROLES, listOf, truthy };
