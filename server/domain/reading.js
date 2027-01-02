'use strict';

/**
 * Read models shared by the pages, the JSON representations, the feeds and the sitemaps: URLs for
 * every collection, list items with their authors and tags, feed items, and the category tree.
 * Nothing here decides access — callers pass rows they may show.
 */
const seo = require('openvibe-publishing/seo');
const ssr = require('openvibe-publishing/ssr');
const blocks = require('openvibe-publishing/blocks');
const reviewKind = require('./review-kind');
const { renderBody } = require('../render/pages');

// Match the public index and Network feed queries: first position, newest attachment at that position.
function leadCover(attachments) {
    return attachments.filter((a) => a.role === 'cover' && !a.broken)
        .sort((a, b) => Number(a.position) - Number(b.position) || Number(b.id) - Number(a.id))[0];
}

function createReading({ store, blogs, posts: postsApi, publication, people, media, vip = null }) {
    const { db } = store;

    const blogPath = (blog) => publication.blogPath(blog);
    const base = (blog) => `/@${blog.handle}`;
    const urls = {
        blog: blogPath,
        tag: (tag, blog = null) => (blog ? `${base(blog)}/tags/${tag.slug}` : `/tags/${tag.slug}`),
        category: (blog, term) => `${base(blog)}/categories/${term.slug}`,
        series: (blog, s) => `${base(blog)}/series/${s.slug}`,
        author: (person, blog = null) => `${blog ? base(blog) : ''}/authors/${encodeURIComponent(person.username || person.subject)}`,
        feed: (blog, kind) => `${blog.kind === 'official' ? '' : base(blog)}/${{ rss: 'feed.xml', atom: 'atom.xml', json: 'feed.json' }[kind]}`,
    };

    async function feedsOf(blog) {
        const s = await blogs.feedSettings(blog);
        const out = [];
        if (s.rss) out.push({ type: 'rss', href: urls.feed(blog, 'rss'), title: `${blog.title} (RSS)`, label: 'RSS', mime: 'application/rss+xml' });
        if (s.atom) out.push({ type: 'atom', href: urls.feed(blog, 'atom'), title: `${blog.title} (Atom)`, label: 'Atom', mime: 'application/atom+xml' });
        if (s.json) out.push({ type: 'json', href: urls.feed(blog, 'json'), title: `${blog.title} (JSON Feed)`, label: 'JSON Feed', mime: 'application/feed+json' });
        return out;
    }

    async function termsView(post, blog, { networkTags = false } = {}) {
        const terms = await store.taxonomy.termsFor(post.id);
        return {
            tags: terms.filter((t) => t.vocabulary === 'tag').map((t) => ({ ...t, url: urls.tag(t, networkTags ? null : blog) })),
            categories: terms.filter((t) => t.vocabulary !== 'tag').map((t) => ({ ...t, url: urls.category(blog, t) })),
        };
    }

    /** Blogs of these rows, one lookup per distinct blog, all at once. */
    async function blogsFor(rows) {
        const ids = [...new Set(rows.map((p) => p.blog_id))];
        return new Map(await Promise.all(ids.map(async (id) => [id, await blogs.get(id)])));
    }
    const revRefs = (rows) => rows.map((p) => ({ entityId: p.id, revision: p.published_revision }));

    /** List items for rows of published posts (possibly from several blogs): revisions in one query (no N+1), each post's tags in parallel. */
    async function listItems(rows, { perBlogLinks = true, includeTerms = true } = {}) {
        const [who, revs, blogById] = await Promise.all([people.many(rows.map((p) => p.author_subject)), store.revisions.getMany(revRefs(rows)), blogsFor(rows)]);
        const out = await Promise.all(rows.map(async (post, i) => {
            const rev = revs[i];
            if (!rev) return null;
            const blog = blogById.get(post.blog_id);
            const person = who.get(post.author_subject);
            const { tags, categories } = includeTerms ? await termsView(post, blog, { networkTags: !perBlogLinks }) : { tags: [], categories: [] };
            // The body names candidate art. The one attachment query below confirms it belongs
            // to this post and is not broken, before its URL is shown.
            const tree = blocks.parse(rev.content);
            const hero = (tree.children || []).find((c) => c.type === 'hero');
            let figure = null;
            blocks.walk(tree, node => { if (!figure && node.type === 'figure') figure = node; });
            const artId = figure?.attrs?.src || (hero && hero.attrs && typeof hero.attrs.art === 'string' ? hero.attrs.art : null);
            return {
                post, rev: { ...rev, fields: { ...rev.fields, summary: rev.fields.summary || (hero ? blocks.toText(hero).replace(/^.*?\n/, '').trim().slice(0, 500) : null) } }, blog,
                url: publication.postPath(blog, post),
                author: person ? { name: person.name, url: urls.author(person, blog), subject: post.author_subject || person.subject || null, username: person.username || null } : null,
                tags, categories,
                art: artId && media ? { mediaId: artId, url: media.urlFor(artId) } : null,
                badge: { members: 'Members only', private: 'Private' }[post.visibility] || null,
            };
        }));
        const items = out.filter(Boolean);
        // A post's cover (its designed cover art) is its picture in a list, before a figure in its body (12-12, UI note 599:
        // the index drew title-only art over posts that had one; the owner on a post: "where's our custom hero BG"). One
        // query for the page, the first unbroken cover of each, as the feed Network reads (app.js).
        if (items.length && media) {
            const ids = items.map((i) => i.post.id);
            const artIds = [...new Set(items.map(i => i.art?.mediaId).filter(Boolean))];
            const pictures = artIds.length ? `(role = 'cover' OR media_id IN (${artIds.map(() => '?').join(',')}))` : "role = 'cover'";
            const found = await db.prepare(`SELECT entity_id, media_id, role FROM blog_post_attachments WHERE state <> 'broken'
                AND entity_id IN (${ids.map(() => '?').join(',')}) AND ${pictures} ORDER BY position, id DESC`).all(...ids, ...artIds);
            const covers = new Map(), attached = new Map();
            for (const r of found) {
                if (r.role === 'cover' && !covers.has(r.entity_id)) covers.set(r.entity_id, r.media_id);
                if (!attached.has(r.entity_id)) attached.set(r.entity_id, new Set());
                attached.get(r.entity_id).add(r.media_id);
            }
            // A picture Blog keeps private in Media is linked through Blog's /files/:id (clients/media.js urlFor).
            const gated = store.gatedMedia ? await store.gatedMedia.which(found.map((r) => r.media_id)) : new Set();
            for (const i of items) {
                const id = covers.get(i.post.id);
                if (id) i.art = { mediaId: id, url: media.urlFor(id, { gated: gated.has(id) }) };
                else if (i.art && !attached.get(i.post.id)?.has(i.art.mediaId)) i.art = null;
                else if (i.art) i.art = { ...i.art, url: media.urlFor(i.art.mediaId, { gated: gated.has(i.art.mediaId) }) };
            }
        }
        return items;
    }

    async function categoriesTree(blog) {
        return await store.taxonomy.tree(blogs.categoryVocabulary(blog));
    }

    /** Feed items (openvibe-publishing/seo feed builders skip anything the gate does not list). */
    async function feedItems(blog, { limit, fullContent }) {
        const { posts: rows } = await postsApi.listPublished({ blogId: blog.id, limit, restricted: false });
        const [who, revs] = await Promise.all([people.many(rows.map((p) => p.author_subject)), store.revisions.getMany(revRefs(rows))]);
        const out = [];
        for (const [i, post] of rows.entries()) {
            const rev = revs[i];
            if (!rev) continue;
            const decision = await publication.decide(blog, post, rev);
            const person = who.get(post.author_subject);
            const atts = await store.attachments.list(post.id);
            const cover = leadCover(atts);
            const rel = blog.kind === 'official' ? 'noopener' : 'nofollow ugc noopener';
            out.push({
                post,   // for the AI training answer (http/public.js feed); the feed builders write only their own fields
                id: publication.feedId(post),
                url: publication.postUrl(blog, post),
                title: rev.fields.title,
                summary: rev.fields.summary || ssr.markdownToText(rev.content, 300),
                contentHtml: fullContent ? renderBody(rev.content, atts, { urlFor: media.urlFor, rel }).html : null,
                published: post.first_published_at,
                updated: rev.createdAt,
                decision,
                authors: person && person.known ? [{ name: person.name, url: publication.abs(urls.author(person, blog)) }] : [],
                tags: (await termsView(post, blog)).tags.map((t) => t.name),
                image: cover ? media.urlFor(cover.mediaId, cover) : null,
            });
        }
        return out;
    }

    /** The machine-readable representation of a post (same content as the page). */
    async function postJson({ blog, post, rev, person, decision }) {
        const rec = publication.authorshipOf(rev);
        const kinds = await publication.reviewsOf(post, rev);
        const { tags, categories } = await termsView(post, blog);
        const series = await blogs.seriesById(post.series_id);
        return {
            id: post.id,
            url: publication.postUrl(blog, post),
            blog: { id: blog.id, handle: blog.handle, title: blog.title, url: publication.abs(blogPath(blog)) },
            title: rev.fields.title,
            summary: rev.fields.summary || null,
            art: rev.fields.art ?? null, layout: rev.fields.layout ?? null, look: rev.fields.look ?? null, cover: rev.fields.cover ?? null, site: rev.fields.site ?? null,
            body_markdown: rev.content,
            revision: rev.number,
            state: post.state,
            visibility: post.visibility,
            published_at: post.first_published_at ? new Date(post.first_published_at).toISOString() : null,
            revised_at: rev.createdAt,
            author: person ? { subject: post.author_subject, name: person.known ? person.name : null, username: person.username } : null,
            authorship: rec ? {
                mode: rec.mode, workflow: rec.workflow || null,
                reviewed: publication.approvedReview(kinds),
                labels: reviewKind.labelsFor(kinds),
                disclosure: publication.disclosure(rec, kinds),
                reviews: {
                    person: kinds.person ? { decision: kinds.person.decision, at: kinds.person.reviewedAt } : null,
                    ai_editor: kinds.ai_editor ? { decision: kinds.ai_editor.decision, at: kinds.ai_editor.reviewedAt } : null,
                },
            } : null,
            tags: tags.map((t) => t.name),
            categories: categories.map((c) => c.name),
            series: series ? { title: series.title, url: publication.abs(urls.series(blog, series)), position: post.series_position } : null,
            media: (await store.attachments.list(post.id)).map((a) => ({ media_id: a.mediaId, role: a.role, alt: a.alt, caption: a.caption, state: a.state, broken_reason: a.brokenReason, url: a.broken ? null : media.urlFor(a.mediaId, a) })),
            citations: (await store.citations.forRevision(post.id, rev.number)).map((c) => ({ url: c.url, title: c.title, source_item_id: c.sourceItemId, retrieved_at: c.retrievedAt, quote: c.quote ? c.quote.text : null })),
            indexability: { indexable: decision.indexable, robots: decision.robots, reasons: decision.codes },
        };
    }

    /** BlogPosting JSON-LD from real fields only (missing → omitted). */
    function postJsonLd({ blog, post, rev, person, tags, citations, sections = [], art = null, artAttachment = null }) {
        const url = publication.postUrl(blog, post);
        return seo.structuredData.article({
            type: 'BlogPosting',
            headline: rev.fields.title,
            url,
            description: rev.fields.summary || ssr.markdownToText(rev.content, 200),
            datePublished: post.first_published_at || null,
            dateModified: post.published_revision ? rev.createdAt : null,
            authors: person && person.known ? [{ name: person.name, url: publication.abs(urls.author(person, blog)) }] : [],
            publisher: blog.kind === 'official' ? { name: 'OpenVibe', url: 'https://openvibe.network' } : null,
            image: art ? media.urlFor(art, artAttachment) : null,
            keywords: tags.map((t) => t.name),
            inLanguage: blog.language,
            citations: citations.filter((c) => c.url).map((c) => ({ url: c.url, title: c.title })),
            wordCount: ssr.wordCount(ssr.markdownToText(rev.content)),
            hasPart: sections.map((s) => ({ name: s.name || s.text || s.id, url: `${publication.postUrl(blog, post)}#${s.id}` })),
        });
    }

    /**
     * What a reader without access to a members-only post sees: the title, the author's summary (the
     * teaser — never text taken from the body), where it lives and where to join the owner's plans on
     * OpenVibe.VIP. The official blog has no VIP owner: no join link.
     */
    async function teaser(blog, post, { reason = null } = {}) {
        const rev = post.published_revision ? await store.revisions.get(post.id, post.published_revision) : null;
        const owner = blog.owner_subject ? await people.one(blog.owner_subject) : null;
        return {
            id: post.id,
            url: publication.postUrl(blog, post),
            blog: { id: blog.id, handle: blog.handle, title: blog.title, url: publication.abs(blogPath(blog)) },
            title: rev ? rev.fields.title : null,
            summary: rev ? rev.fields.summary || null : null,
            visibility: post.visibility,
            members_only: true,
            published_at: post.first_published_at ? new Date(post.first_published_at).toISOString() : null,
            owner: owner ? { subject: owner.subject, name: owner.known ? owner.name : null, username: owner.username } : null,
            join_url: owner && vip ? vip.joinUrl(owner) : null,
            reason,
        };
    }

    return { urls, feedsOf, termsView, listItems, categoriesTree, feedItems, postJson, postJsonLd, teaser, leadCover, db };
}

module.exports = { createReading };
