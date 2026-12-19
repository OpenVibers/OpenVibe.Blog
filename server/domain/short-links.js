'use strict';
/**
 * Short links (12-17, the owner: "admin can set a custom url for a blog post, for instance 'example123' would make
 * openvibe.blog/example123 redirect to that blog post if set"). One per post; staff set and remove them (Network admins:
 * viewer.staff). The site answers /<slug> only after every real route has passed, so a short link can never shadow a page,
 * and a slug that names one of the site's own top-level addresses is refused when it is set.
 *
 *   createShortLinks({ store, posts, publication, sharing })
 *     set(viewer, post, slug)  → { slug, url }          staff only; replaces the post's previous short link
 *     clear(viewer, post)      → { removed: bool }
 *     forPost(postId)          → slug | null
 *     resolve(slug)            → { slug, post, blog } when it is published and public, else null
 */
const SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/;
// The site's own first path segments (server/app.js, http/public.js, http/discovery.js, desks): never a short link.
const RESERVED = new Set(['write', 'api', 'auth', 'shared', 'mcp', 'docs', 'skills', 'desks', 'desk', 'feed', 'feeds', 'rss', 'atom',
    'sitemap', 'search', 'tags', 'tag', 'topics', 'series', 'categories', 'category', 'explore', 'new', 'latest', 'popular', 'about',
    'terms', 'privacy', 'dmca', 'refunds', 'contact', 'how-it-works', 'stats', 'updates', 'status', 'healthz', 'readyz', 'metrics',
    'login', 'logout', 'signin', 'signout', 'settings', 'admin', 'staff', 'notes', 'share', 'embed', 'media', 'css', 'js', 'img',
    'images', 'fonts', 'favicon', 'well-known', 'p', 'post', 'posts', 'blog', 'blogs', 'u', 'user', 'users']);

function createShortLinks({ store, posts, publication, sharing }) {
    const { db } = store;
    const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
    const clean = (s) => String(s == null ? '' : s).trim().replace(/^\/+|\/+$/g, '').toLowerCase();

    function check(viewer) {
        if (!viewer || !viewer.staff) throw fail(403, 'short_link.staff_only', 'Only OpenVibe admins can set a short link');
    }

    async function set(viewer, post, raw) {
        check(viewer);
        const slug = clean(raw);
        if (!SLUG.test(slug)) throw fail(422, 'short_link.invalid', 'Use lowercase letters, digits and hyphens, starting with a letter or digit (up to 80)');
        if (RESERVED.has(slug)) throw fail(409, 'short_link.reserved', `openvibe.blog/${slug} is one of the site's own addresses`);
        try {
            await db.prepare(`INSERT INTO blog_short_links (slug, post_id, created_by, created_at) VALUES (?, ?, ?, ?)
                ON CONFLICT (post_id) DO UPDATE SET slug = excluded.slug, created_by = excluded.created_by, created_at = excluded.created_at`)
                .run(slug, post.id, viewer.subject || null, store.now());
        } catch (err) {
            if (err.code !== '23505' || err.constraint !== 'blog_short_links_pkey') throw err;
            throw fail(409, 'short_link.taken', `openvibe.blog/${slug} already points to another post. Choose another address.`);
        }
        return { slug, url: publication.abs(`/${slug}`) };
    }

    async function clear(viewer, post) {
        check(viewer);
        const r = await db.prepare('DELETE FROM blog_short_links WHERE post_id = ?').run(post.id);
        return { removed: Boolean(r && (r.changes || r.rowCount)) };
    }

    async function forPost(postId) {
        const row = await db.prepare('SELECT slug FROM blog_short_links WHERE post_id = ?').get(postId);
        return row ? row.slug : null;
    }

    async function resolve(raw) {
        const slug = clean(raw);
        if (!SLUG.test(slug) || RESERVED.has(slug)) return null;
        const row = await db.prepare('SELECT slug, post_id FROM blog_short_links WHERE slug = ?').get(slug);
        if (!row) return null;
        const post = await posts.get(row.post_id);
        if (!post || post.state !== 'published' || post.visibility !== 'public' || post.deleted_at) return null;
        const blog = await posts.blogOf(post);
        if (!blog || blog.status !== 'active') return null;
        // The share row, when present, is the current audience authority. A short link
        // must never disclose a destination that is not public to an anonymous visitor.
        const share = await sharing.shareOf(post.id);
        if (share && share.audience !== 'public') return null;
        return { slug: row.slug, post, blog };
    }

    return { set, clear, forPost, resolve };
}

module.exports = { createShortLinks, SLUG, RESERVED };
