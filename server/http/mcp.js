'use strict';
/**
 * POST /mcp: a person's blogs as tools for their own agent (12-13, plan §11b B3; the owner: "Maticus can feed it, like
 * have his agents … and it makes its own blog post based on that"). Their agent on OpenVibe.Codes or Actor (or any key
 * they allow) reaches it through Network's Connect (/mcp/all, OpenVibe Blog as a first-party app): Network mints a
 * delegated person token for this one call and service (SDK 0.187, svc 'blog'), and the person's own sign-in token
 * works too. Blog's pages and API never take a delegated token; this route takes nothing from a cookie.
 *
 *   blogs        read   the blogs the person writes on (handle, title, role, what is waiting to be written about)
 *   blog_notes   read   what one blog was fed and has not used yet
 *   blog_feed    write  feed a blog notes, links or data (server/domain/notes.js); kept until a draft uses them
 *   blog_draft   write  an AI draft from what is waiting; it stays a draft until the person reviews and publishes it
 *
 * Nothing here publishes. A read grant reaches the read tools; feeding and drafting need read and write.
 */
const mcp = require('openvibe-sdk/mcp');
const { isDelegated } = require('openvibe-sdk/auth/delegated');

const SERVER_INFO = { name: 'openvibe-blog', title: 'OpenVibe Blog', version: require('../../package.json').version };
const INSTRUCTIONS = 'Feed the person\'s blogs on OpenVibe Blog, as them: notes on what happened, links (described in a title '
    + 'and a note, never fetched) and data (any JSON with a label). When there is enough for a post, blog_draft has OpenVibe.AI '
    + 'write one from all of it, in a friendly voice; it stays a draft until the person reviews and publishes it. Use only '
    + 'what really happened; one fact a note is best.';
const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const BLOG = { type: 'string', pattern: '^[a-z0-9-]{2,40}$', description: 'The blog\'s handle (from blogs).' };
const tool = (name, title, description, properties = {}, { required = [], annotations = READ } = {}) => ({
    name, title, description,
    inputSchema: { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false },
    annotations: { title, ...annotations },
});

const TOOLS = [
    tool('blogs', 'Your blogs', 'The blogs the person writes on: handle, title, their role, the address, and how many notes are waiting to be written about.'),
    tool('blog_notes', 'What a blog was fed', 'The notes, links and data one blog was fed and has not used in a post yet, newest first.', { blog: BLOG }, { required: ['blog'] }),
    tool('blog_feed', 'Feed a blog', 'Give one blog notes, links or data to write about later. Kept until a draft uses them; nothing is published.', {
        blog: BLOG,
        notes: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 8000 }, description: 'What happened, in plain words; one thing each.' },
        links: { type: 'array', maxItems: 20, items: { type: 'object', properties: { url: { type: 'string', maxLength: 2048 }, title: { type: 'string', maxLength: 300 }, note: { type: 'string', maxLength: 2000 } }, required: ['url'], additionalProperties: false }, description: 'Links, described: they are never fetched.' },
        data: { description: 'Any JSON (numbers, a log, a table), at most 20,000 characters.' },
        label: { type: 'string', maxLength: 200, description: 'What the data is.' },
    }, { required: ['blog'], annotations: WRITE }),
    tool('blog_draft', 'Write a draft from what a blog was fed', 'OpenVibe.AI writes one post from everything waiting on the blog (or the ids given), as a draft the person reviews and publishes. Answers the draft\'s title and where to review it.', {
        blog: BLOG,
        topic: { type: 'string', maxLength: 300, description: 'What the post is about (optional; else the first note).' },
        ids: { type: 'array', maxItems: 50, items: { type: 'string', pattern: '^bnt_[0-9A-HJKMNP-TV-Z]{26}$' }, description: 'Only these notes (from blog_notes).' },
    }, { required: ['blog'], annotations: WRITE }),
];

function badArgs(def, args) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) return 'The arguments are an object.';
    const props = def.inputSchema.properties;
    for (const k of def.inputSchema.required || []) if (args[k] === undefined || args[k] === null) return `${def.name} needs "${k}".`;
    for (const [k, v] of Object.entries(args)) {
        const p = props[k];
        if (!p) return `${def.name} takes no "${k}".`;
        if (p.type === 'string' && (typeof v !== 'string' || (p.maxLength && v.length > p.maxLength) || (p.pattern && !new RegExp(p.pattern).test(v)))) return `"${k}" is not right: ${p.description || 'a string'}`;
        if (p.type === 'array' && (!Array.isArray(v) || (p.maxItems && v.length > p.maxItems))) return `"${k}" is a list of at most ${p.maxItems}.`;
    }
    return null;
}

function createBlogMcp({ ctx, verify }) {
    const { blogs, notes, publication, reading } = ctx;
    const asResult = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError: false });
    const asError = (message) => ({ content: [{ type: 'text', text: message }], isError: true });
    const abs = (p) => (publication && publication.abs ? publication.abs(p) : p);

    /** The person as Blog's viewer: an agent's call is kept as "an agent" on what it fed. */
    const viewerOf = (who) => ({ kind: 'user', subject: who.subject_id, staff: false, editorial: false, origin: 'user', via: 'key',
        key: { id: null, label: isDelegated(who) ? 'An agent (Connect)' : 'An app (MCP)', ai: true }, user: null, token: null });

    async function blogOf(viewer, handle) {
        const blog = await blogs.byHandle(String(handle || ''));
        if (!blog) throw Object.assign(new Error('No blog with that handle: blogs lists the person\'s.'), { status: 404 });
        return blog;
    }
    const RUN = {
        async blogs(viewer) {
            const rows = await blogs.blogsOf(viewer.subject);
            const out = [];
            for (const b of rows.filter((r) => ['owner', 'editor', 'author'].includes(r.role)).slice(0, 50)) {
                const waiting = await notes.list(viewer, b).then((n) => n.length, () => 0);
                out.push({ handle: b.handle, title: b.title, role: b.role, url: abs(publication.blogPath(b)), waiting });
            }
            return { blogs: out };
        },
        async blog_notes(viewer, a) {
            const blog = await blogOf(viewer, a.blog);
            return { blog: blog.handle, notes: await notes.list(viewer, blog) };
        },
        async blog_feed(viewer, a) {
            const blog = await blogOf(viewer, a.blog);
            const kept = await notes.add(viewer, blog, { notes: a.notes, links: a.links, data: a.data, label: a.label });
            return { blog: blog.handle, kept: kept.map((n) => ({ id: n.id, kind: n.kind })), next: 'Feed more, or call blog_draft when there is enough for a post.' };
        },
        async blog_draft(viewer, a) {
            const blog = await blogOf(viewer, a.blog);
            const recent = (await reading.feedItems(blog, { limit: 5 }).catch(() => [])).map((i) => i && i.title).filter(Boolean);
            const { post, revision, used } = await notes.draft(viewer, blog, { topic: a.topic, ids: a.ids, recent });
            const head = await ctx.posts.head(post).catch(() => null);
            return { blog: blog.handle, draft: { id: post.id, title: (head && head.fields && head.fields.title) || null, revision: revision.number, review: abs(`/write/posts/${post.id}`) },
                used: used.length, next: 'It stays a draft, marked as written with AI, until the person reviews and publishes it there.' };
        },
    };

    async function call(who, params) {
        const def = TOOLS.find((t) => t.name === String(params && params.name));
        if (!def) return { error: { code: mcp.ERRORS.invalidParams, message: `No tool named ${String(params && params.name)}.` } };
        const me = who && /^usr_/.test(String(who.subject_id || '')) ? String(who.subject_id) : null;
        if (!me) return { result: asError('OpenVibe Blog works on the person\'s own blogs: connect OpenVibe Blog on the Apps page (https://openvibe.network/apps), or call with their own sign-in.') };
        const args = params.arguments == null ? {} : params.arguments;
        const bad = badArgs(def, args);
        if (bad) return { result: asError(bad) };
        const scope = isDelegated(who) ? String((who.delegated && who.delegated.scope) || who.scope || 'read') : 'write';
        if (!def.annotations.readOnlyHint && scope !== 'write') return { result: asError('This feeds or drafts on a blog, and this agent may only read: give it read and write in OpenVibe Blog on the Apps page (https://openvibe.network/apps).') };
        try { return { result: asResult(await RUN[def.name](viewerOf(who), args)) }; } catch (err) {
            if (err && err.status && err.status < 500) return { result: asError(err.detail || err.message) };
            if (err && err.status === 503) return { result: asError(err.message) };
            throw err;
        }
    }

    async function handler(req, res) {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const id = Object.prototype.hasOwnProperty.call(body, 'id') ? body.id : null;
        const method = body.method;
        const params = body.params && typeof body.params === 'object' ? body.params : {};
        const reply = (result, status = 200) => res.status(status).json({ jsonrpc: '2.0', id, result });
        const fail = (status, error) => res.status(status).json({ jsonrpc: '2.0', id, error });
        if (body.jsonrpc !== '2.0' || typeof method !== 'string') return fail(400, { code: mcp.ERRORS.invalidRequest, message: 'A JSON-RPC 2.0 request.' });
        const modern = mcp.requestVersion(params);
        if (modern) {
            const bad = mcp.checkRequest({ header: (n) => req.get(n), method, params });
            if (bad) return fail(bad.status, bad.error);
        }
        if (!Object.prototype.hasOwnProperty.call(body, 'id') || method.startsWith('notifications/')) return res.status(202).end();
        switch (method) {
            case 'initialize':
                return reply({ protocolVersion: mcp.legacyVersion(params.protocolVersion), capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS });
            case 'server/discover':
                return reply(mcp.discoverResult({ serverInfo: SERVER_INFO, capabilities: { tools: { listChanged: false } }, instructions: INSTRUCTIONS }));
            case 'ping':
                return reply(modern ? mcp.complete({}) : {});
            case 'tools/list':
                return reply(modern ? mcp.listResult('tools', TOOLS, { cacheScope: 'public' }) : { tools: TOOLS });
            case 'tools/call': {
                const header = String(req.get('authorization') || '');
                const who = /^Bearer\s+\S/i.test(header) ? await verify(header.replace(/^Bearer\s+/i, '').trim()) : null;
                const out = await call(who, params);
                if (out.error) return fail(200, out.error);
                return reply(modern ? mcp.complete(out.result) : out.result);
            }
            default: {
                const nf = mcp.methodNotFound(method);
                return fail(nf.status, nf.error);
            }
        }
    }

    return { tools: TOOLS, handler };
}

module.exports = { createBlogMcp, TOOLS };
