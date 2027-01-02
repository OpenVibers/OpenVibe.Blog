'use strict';
/**
 * OpenAPI 3.1 for OpenVibe.Blog's JSON API, from the route table below.
 *
 * ROUTES is the table: every entry is one method on one path under /api/v1, with the operation the
 * router serves. server/http/api.js mounts exactly these, and test/openapi.test.js walks the mounted
 * router and fails when the two differ in either direction — so the document can never advertise an
 * address this service does not answer.
 *
 *   GET /openapi.json           this document (public, Cache-Control 5 minutes)
 *   GET /api/v1/openapi.json    308 to /openapi.json
 *
 * Request fields come from what the handlers read out of the body (http/api.js) and what the domain
 * validates (domain/posts.js, domain/blogs.js); response properties are the DTOs' output.
 */
const pkg = require('../../package.json');

const MOUNT = '/api/v1';
const SITE = 'https://openvibe.blog';

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const str = (extra = {}) => ({ type: 'string', ...extra });
const nullable = (type, extra = {}) => ({ type: [type, 'null'], ...extra });
const arrayOf = (items) => ({ type: 'array', items });

const problem = {
    description: 'A problem (RFC 9457, application/problem+json): type, title, status and a stable code',
    content: {
        'application/problem+json': {
            schema: {
                type: 'object',
                required: ['type', 'title', 'status'],
                properties: { type: str(), title: str(), status: { type: 'integer' }, code: str(), detail: str(), request_id: str() },
            },
        },
    },
};
const errors = (codes = [400, 401, 403, 404, 409, 413, 422, 428, 429]) => ({
    ...Object.fromEntries(codes.map((code) => [code, problem])),
    default: problem,
});

const path = (name, schema, description) => ({ name, in: 'path', required: true, schema, ...(description && { description }) });
const query = (name, schema, description) => ({ name, in: 'query', required: false, schema, ...(description && { description }) });

const HANDLE = path('handle', str({ pattern: '^[a-z0-9-]{2,40}$' }), 'The blog handle');
const POST = path('id', { type: 'string', pattern: '^pst_[0-9A-HJKMNP-TV-Z]{26}$' }, 'The post id');
const REVISION = path('n', { type: 'integer', minimum: 1 }, 'The revision number');
const SUBJECT = path('subject', { type: 'string', pattern: '^usr_[0-9A-HJKMNP-TV-Z]{26}$' }, 'The person (usr_ id)');
const ATTACHMENT = path('aid', str(), 'The attachment id');

const ANONYMOUS = [{}];
const PERSON = [{ bearer: [] }, { cookie: [] }];

const json = (description, schema) => ({ description, ...(schema ? { content: { 'application/json': { schema } } } : {}) });
const body = (schema, required = true) => ({ required, content: { 'application/json': { schema } } });

const citation = { type: 'object', properties: {
    url: nullable('string'), title: nullable('string'), retrieved_at: nullable('string', { format: 'date-time' }),
    quote: nullable('string'), license_note: nullable('string'),
} };
const visibility = { type: 'string', enum: ['public', 'unlisted', 'members', 'private'], default: 'public' };

const PATHS = {};
function route(method, p, operation) {
    (PATHS[p] = PATHS[p] || {})[method] = operation;
}

route('get', '/blogs/{handle}', {
    operationId: 'getBlog', summary: 'One blog', tags: ['blogs'], security: ANONYMOUS, parameters: [HANDLE],
    description: 'A member of the blog (or Network staff) also sees its status, owner and feed settings.',
    responses: { 200: json('The blog', { type: 'object', required: ['blog'], properties: { blog: ref('Blog') } }), ...errors([400, 404, 429]) },
});
route('post', '/blogs', {
    operationId: 'ensureBlog', summary: 'Get or create the acting member\'s blog', tags: ['blogs'], security: PERSON,
    description: 'blog.blog.create. Idempotent: 201 when it created the blog, 200 when it already existed.',
    requestBody: body({ type: 'object', properties: { handle: str({ pattern: '^[a-z0-9-]{2,40}$' }), title: str({ maxLength: 200 }), description: str({ maxLength: 1000 }) } }, false),
    responses: { 200: json('The existing blog', { type: 'object', properties: { blog: ref('Blog'), created: { const: false } } }),
        201: json('The new blog', { type: 'object', properties: { blog: ref('Blog'), created: { const: true } } }), ...errors() },
});
route('patch', '/blogs/{handle}', {
    operationId: 'configureBlog', summary: 'Change a blog\'s title, description, language or feeds', tags: ['blogs'], security: PERSON, parameters: [HANDLE],
    description: 'blog.blog.configure. Owners only.',
    requestBody: body({ type: 'object', properties: {
        title: str({ maxLength: 200 }), description: str({ maxLength: 1000 }), language: str(),
        feeds: { type: 'object', properties: { rss: { type: 'boolean' }, atom: { type: 'boolean' }, json: { type: 'boolean' }, item_count: { type: 'integer', minimum: 1 }, full_content: { type: 'boolean' } } },
    } }),
    responses: { 200: json('The blog', { type: 'object', properties: { blog: ref('Blog') } }), ...errors() },
});
route('put', '/blogs/{handle}/theme', {
    operationId: 'setBlogTheme', summary: 'Set the blog\'s theme preset', tags: ['blogs'], security: PERSON, parameters: [HANDLE],
    description: 'blog.theme.set.',
    requestBody: body({ type: 'object', required: ['theme'], properties: { theme: { type: 'string', enum: ['vibe', 'paper', 'slate', 'sand', 'nord', 'high-contrast'] } } }),
    responses: { 200: json('The blog and every preset', { type: 'object', properties: { blog: ref('Blog'), themes: arrayOf(str()) } }), ...errors() },
});
route('get', '/blogs/{handle}/members', {
    operationId: 'listBlogMembers', summary: 'A blog\'s members', tags: ['members'], security: PERSON, parameters: [HANDLE],
    description: 'blog.member.manage. Owners only.',
    responses: { 200: json('The members', { type: 'object', properties: { members: arrayOf(ref('Member')) } }), ...errors([400, 401, 403, 404, 429]) },
});
route('put', '/blogs/{handle}/members/{subject}', {
    operationId: 'setBlogMember', summary: 'Set a person\'s role on a blog', tags: ['members'], security: PERSON, parameters: [HANDLE, SUBJECT],
    description: 'blog.member.manage. Owners only.',
    requestBody: body({ type: 'object', required: ['role'], properties: { role: { type: ['string', 'null'], enum: ['owner', 'editor', 'author', null] } } }),
    responses: { 200: json('The member', { type: 'object', properties: { member: ref('Member') } }), ...errors() },
});
route('delete', '/blogs/{handle}/members/{subject}', {
    operationId: 'removeBlogMember', summary: 'Remove a person from a blog', tags: ['members'], security: PERSON, parameters: [HANDLE, SUBJECT],
    description: 'blog.member.manage. Owners only.',
    responses: { 200: json('Whether a role was removed', { type: 'object', properties: { removed: { type: 'boolean' } } }), ...errors() },
});
route('get', '/blogs/{handle}/posts', {
    operationId: 'listBlogPosts', summary: 'A blog\'s posts (published, or every draft with ?all=1 for a member)', tags: ['posts'], security: ANONYMOUS, parameters: [HANDLE,
        query('limit', { type: 'integer', minimum: 1, maximum: 100, default: 20 }), query('offset', { type: 'integer', minimum: 0, maximum: 100000 }),
        query('all', { type: 'string', enum: ['1'] }, 'Every state: members only, and a service token needs blog.post.read')],
    responses: { 200: json('Posts, newest first', { type: 'object', properties: { total: { type: 'integer' }, posts: arrayOf(ref('Post')) } }), ...errors([400, 403, 404, 429]) },
});
route('get', '/changelog', {
    operationId: 'getChangelog', summary: 'What shipped on every OpenVibe site, newest first', tags: ['changelog'], security: ANONYMOUS, parameters: [
        query('service', str({ pattern: '^[a-z][a-z0-9-]{1,39}$' }), 'Only this service\'s entries (default: every site)'),
        query('kind', { type: 'string', enum: ['new', 'better', 'fixed', 'internal'] }, 'Only this kind of change'),
        query('area', str({ pattern: '^[a-z][a-z0-9-]{0,39}$' }), 'Only changes touching this area (the response vocabulary lists them)'),
        query('q', str({ maxLength: 200 }), 'The plain words or the commit subject'),
        query('limit', { type: 'integer', minimum: 1 }), query('before', str(), 'The cursor from the previous page')],
    description: 'Public and CORS *, cached 60 seconds: each site\'s "recently shipped" reads it. Entries are blog.changelog-entry@2: plain words, kind, areas, time, commit and pull request. facets counts the kinds and areas in the same service and q scope; internal housekeeping is filterable with kind=internal.',
    responses: { 200: json('Entries, the cursor for the next page, the facets, the vocabulary and the latest patch notes post', { type: 'object', properties: {
        service: nullable('string'), entries: arrayOf({ type: 'object' }), next: nullable('string'),
        facets: { type: 'object', properties: { kinds: { type: 'object' }, areas: { type: 'object' } } },
        vocabulary: { type: 'object', properties: { kinds: arrayOf(str()), areas: arrayOf({ type: 'object', properties: { id: str(), label: str() } }) } },
        latest_post: nullable('object'), posts: arrayOf({ type: 'object' }), sites: arrayOf({ type: 'object' }),
    } }), ...errors([400, 429]) },
});
route('get', '/devblogs', {
    operationId: 'listDevblogs', summary: 'Published devblogs across the network or for one site', tags: ['posts'],
    parameters: [{ name: 'service', in: 'query', schema: str() }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } }, { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, maximum: 100000 } }],
    responses: { 200: json('Public summaries and the blocks’ first figure', { type: 'object' }), ...errors() },
});
route('post', '/blogs/{handle}/posts/devblog', {
    operationId: 'draftDevblog', summary: 'Draft a devblog from a site’s merged changes', tags: ['posts'], security: PERSON, parameters: [HANDLE],
    description: 'Only the owner of the site’s configured blog. At most one draft per site per week and seven-day cadence; meaningful changes only. Runs content.devblog using AI task blog.devblog.write. Never publishes. An existing weekly draft is returned unchanged.',
    requestBody: body({ type: 'object', required: ['service'], properties: { service: str({ pattern: '^[a-z][a-z0-9-]{0,63}$' }) } }),
    responses: { 201: json('The draft', { type: 'object', properties: { post: ref('Post'), created: { type: 'boolean' } } }), 409: problem, 422: problem, 503: problem, ...errors() },
});

route('get', '/feed/public', {
    operationId: 'getFeedPublic', summary: 'The newest public posts, for the one feed (openvibe-shared/feed-source)', tags: ['posts'], security: ANONYMOUS,
    parameters: [query('limit', { type: 'integer', minimum: 1, maximum: 100 }, 'At most this many (50)')],
    description: 'Public, CORS *, cached 60 seconds, an ETag (304 when unchanged): every public, published post with its id, title, summary, address, cover (else its hero art), author and time. Network reads it every 5 minutes for the feed.',
    responses: { 200: json('{ site, site_name, items, generated_at }', { type: 'object', properties: { site: str(), site_name: str(), items: arrayOf({ type: 'object' }), generated_at: str() } }), 503: problem },
});

route('get', '/changelog/devblog', {
    operationId: 'getChangelogDevblog', summary: 'The newest devblog post of a site (or of each site)', tags: ['changelog'], security: ANONYMOUS, parameters: [
        query('service', str({ pattern: '^[a-z][a-z0-9-]{1,39}$' }), 'That site\'s newest devblog post; without it, the newest of each site')],
    description: 'Public and CORS *: the Rich Content §9 home card and /updates day section. A devblog post is on the official blog, tagged with the service and categorized Devblog; the hero block\'s art is hero_image_url.',
    responses: { 200: json('{ devblog } for one service, { devblogs } for all', { type: 'object', properties: {
        service: nullable('string'), devblog: nullable('object'), devblogs: arrayOf({ type: 'object' }),
    } }), ...errors([400, 429]) },
});

const titleHand = require('openvibe-shared/title-hand');
const looks = require('../domain/looks');
// The devblog look's fields (2026-11-28): a bot's journal or a site's update as poster art and parts.
const PRESENTATION = {
    layout: nullable('string', { enum: ['devblog', 'article', null], description: "'devblog': the title as poster art, one part per heading over its picture (the official blog's default); 'article': plain" }),
    art: { type: ['object', 'null'], description: 'The title art; null clears it. PATCH keeps omitted fields (and omitted words in the same scene). A complete legacy lettering (style, hue, kicker, no scene or words), or all five fields, replaces it. A new scene needs its own words.', properties: { style: nullable('string', { enum: ['slab', 'neon', 'blueprint', 'stamp', 'chrome', null] }), hue: nullable('integer', { minimum: 0, maximum: 359 }), kicker: nullable('string', { maxLength: 40 }),
        scene: nullable('string', { enum: [...Object.keys(titleHand.SCENES), null], description: `A title made by hand instead of a lettering: ${Object.entries(titleHand.SCENES).map(([k, v]) => `${k} (${v.about})`).join('; ')}` }),
        words: { type: ['object', 'null'], description: `The scene's own short lines (a | in the big words breaks the line). ${Object.entries(titleHand.SCENES).map(([k, v]) => `${k}: ${Object.entries(v.slots).map(([n, r]) => `${n}${r.needed ? '*' : ''} up to ${r.max}`).join(', ')}`).join('. ')}. * is needed`, additionalProperties: { type: ['string', 'null'] } } } },
    look: { type: ['object', 'null'], description: `The whole post's look: a preset and knobs over it (leave a knob out for the preset's own). null clears it; PATCH changes only what it names, a knob sent as null goes back to the preset's. preset is needed while the post has no look. Without a look a post looks as its layout says. ${Object.entries(looks.PRESETS).map(([k, v]) => `${k}: ${v.about}`).join(' ')}`,
        properties: {
            preset: { type: 'string', enum: Object.keys(looks.PRESETS) }, accent: nullable('integer', { minimum: 0, maximum: 359, description: 'The accent colour in degrees, in the reader\'s theme' }),
            ...Object.fromEntries(Object.entries(looks.CHOICES).map(([k, list]) => [k, nullable('string', { enum: [...list, null] })])),
            contents: nullable('boolean', { description: 'true: a contents list from one section on; false: none' }), numbers: nullable('boolean', { description: 'Numbered sections' }),
        } },
    cover: { type: ['object', 'null'], description: 'How the cover stands: PATCH changes only what it names, a setting sent as null goes back, null clears it', properties: {
        focus: nullable('string', { description: 'The part that stays in view where the cover is cropped: left, right, top, bottom, left bottom … or 30% 80%' }),
        fit: nullable('string', { enum: ['crop', 'whole', null], description: 'whole shows all of it' }), ratio: nullable('string', { description: 'Its shape on the post\'s own page, such as 16:9 or 21:9' }) } },
    site: nullable('string', { maxLength: 64, description: 'The site or bot the post is about; it picks the post\'s colour when art.hue is not set' }),
    sections: arrayOf({ type: 'object', properties: { heading: str({ maxLength: 200 }), author: { type: 'object', properties: { name: str({ maxLength: 80 }), url: str({ maxLength: 2048 }), avatar: str({ maxLength: 2048 }) } } } }),
};
route('post', '/blogs/{handle}/posts/ai-draft', {
    operationId: 'draftPostWithAi', summary: 'Have OpenVibe.AI write a draft', tags: ['posts'], security: PERSON, parameters: [HANDLE],
    description: 'blog.post.create. The draft is AI-authored and cannot publish until a person reviews it; 503 when AI drafting is not configured here.',
    requestBody: body({ type: 'object', required: ['topic'], properties: {
        topic: str({ maxLength: 300 }), brief: str({ maxLength: 4000, description: 'Notes to write from: a bot\'s journal, a list of changes' }), tone: str({ maxLength: 200 }), audience: str({ maxLength: 300 }),
        ...PRESENTATION,
    } }),
    responses: { 201: json('The draft and its revision number', { type: 'object', properties: { post: ref('Post'), revision: { type: 'integer' } } }), 503: problem, ...errors() },
});
// Feed your blog (12-13, plan §11b B3): notes, links and data kept until a draft is written from them.
const NOTE_ID = path('id', str({ pattern: '^bnt_[0-9A-HJKMNP-TV-Z]{26}$' }), 'A note id');
const NOTE = { type: 'object', properties: {
    id: str(), kind: str({ enum: ['note', 'link', 'data'] }), body: { type: 'object', additionalProperties: true },
    via: str({ enum: ['session', 'key', 'service'] }), source: { type: ['string', 'null'] }, created_at: { type: 'integer' },
    used_post_id: { type: ['string', 'null'] }, used_at: { type: ['integer', 'null'] },
} };
route('get', '/blogs/{handle}/notes', {
    operationId: 'listBlogNotes', summary: 'What the blog was fed and has not written about yet', tags: ['notes'], security: PERSON,
    parameters: [HANDLE, { name: 'all', in: 'query', required: false, schema: str({ enum: ['1'] }), description: '1: the used ones too' }],
    description: 'blog.post.create. Newest first.',
    responses: { 200: json('The notes', { type: 'object', properties: { notes: arrayOf(NOTE) } }), ...errors() },
});
route('post', '/blogs/{handle}/notes', {
    operationId: 'feedBlog', summary: 'Feed the blog notes, links or data (and optionally write a draft from them)', tags: ['notes'], security: PERSON, parameters: [HANDLE],
    description: 'blog.post.create. A person, their key (a bot or an agent) or a service acting for them. Links are kept as given (title, note), never fetched. draft: true writes an AI draft from what was just sent (an AI draft waits for a person\'s review).',
    requestBody: body({ type: 'object', properties: {
        notes: { oneOf: [str({ maxLength: 8000 }), arrayOf(str({ maxLength: 8000 }))] },
        links: arrayOf({ oneOf: [str({ maxLength: 2048 }), { type: 'object', required: ['url'], properties: { url: str({ maxLength: 2048 }), title: str({ maxLength: 300 }), note: str({ maxLength: 2000 }) } }] }),
        data: { description: 'Any JSON, at most 20,000 characters' }, label: str({ maxLength: 200, description: 'What the data is' }),
        draft: { type: 'boolean' }, topic: str({ maxLength: 300 }),
    } }),
    responses: { 201: json('The notes kept (and the draft)', { type: 'object', properties: { notes: arrayOf(NOTE), used: arrayOf(str()), post: ref('Post'), revision: { type: 'integer' } } }), ...errors() },
});
route('delete', '/blogs/{handle}/notes/{id}', {
    operationId: 'removeBlogNote', summary: 'Remove a note the blog has not used', tags: ['notes'], security: PERSON, parameters: [HANDLE, NOTE_ID],
    description: 'blog.post.create.',
    responses: { 200: json('The removed id', { type: 'object', properties: { removed: str() } }), ...errors() },
});
route('post', '/blogs/{handle}/notes/draft', {
    operationId: 'draftFromBlogNotes', summary: 'Write an AI draft from what the blog was fed', tags: ['notes'], security: PERSON, parameters: [HANDLE],
    description: 'blog.post.create. Every unused note (or the ids given) as numbered sources; the notes are marked with the post. 503 when AI drafting is not configured here.',
    requestBody: body({ type: 'object', properties: { topic: str({ maxLength: 300 }), ids: arrayOf(str()) } }),
    responses: { 201: json('The draft', { type: 'object', properties: { used: arrayOf(str()), post: ref('Post'), revision: { type: 'integer' } } }), 503: problem, ...errors() },
});
route('post', '/blogs/{handle}/posts', {
    operationId: 'createPost', summary: 'Create a post (a draft)', tags: ['posts'], security: PERSON, parameters: [HANDLE],
    description: 'blog.post.create. X-OV-Origin: ai marks the revision AI-authored (it then needs a review before publishing). A slug another post of the blog has or had is refused (409 post.slug_taken) and no draft is made; without a slug, one from the title skips those addresses.',
    requestBody: body({ type: 'object', required: ['title'], properties: {
        title: str({ maxLength: 200 }), body: str({ maxLength: 200000, description: 'Markdown' }), markdown: str({ maxLength: 200000, description: 'Markdown (the same as body)' }),
        ...PRESENTATION,
        blocks: { type: 'object', description: 'A block tree (see openvibe-publishing/blocks); the Markdown that parses back into it is what the post keeps', additionalProperties: true },
        summary: str({ maxLength: 500 }),
        slug: str({ pattern: '^[A-Za-z0-9][A-Za-z0-9-]{0,79}$', description: 'Stored lowercase.' }), visibility,
        entitlement_key: str({ pattern: '^[a-z][a-z0-9_.:-]{0,127}$', description: 'Only for visibility members' }),
        tags: arrayOf(str({ maxLength: 50 })), categories: arrayOf(str()), series: nullable('string'), series_position: nullable('integer', { minimum: 1 }),
        allow_comments: { type: 'boolean' }, noindex: { type: 'boolean' }, autolink: { type: 'boolean', description: 'False: no automatic term links on this post.' }, citations: arrayOf(citation), message: str(),
    } }),
    responses: { 201: json('The post, its revision number and what is wrong with its blocks (saved all the same)', { type: 'object', properties: { post: ref('Post'), revision: { type: 'integer' }, block_problems: arrayOf({ type: 'object', properties: { block: str(), message: str() } }) } }), ...errors() },
});
route('get', '/blogs/{handle}/feed', {
    operationId: 'getBlogFeed', summary: 'The blog\'s JSON Feed', tags: ['feeds'], security: ANONYMOUS, parameters: [HANDLE],
    description: 'blog.feed.read. Public posts only, per the blog\'s feed settings; JSON Feed 1.1.',
    responses: { 200: { description: 'The feed (application/feed+json)', content: { 'application/feed+json': { schema: { type: 'object' } } } }, ...errors([404, 429]) },
});
route('get', '/posts/{id}', {
    operationId: 'getPost', summary: 'One post', tags: ['posts'], security: ANONYMOUS,
    parameters: [POST, query('format', { type: 'string', enum: ['blocks'] }, 'blocks: the body parsed as blocks, without the Markdown')],
    description: 'blog.post.read. A member sees the full post; a reader of a members-only post gets 403 with a teaser. art, layout, look, cover and site describe the returned revision (null if unset). For a writer the post carries the blocks next to the Markdown; ?format=blocks answers with the blocks alone.',
    responses: { 200: json('The post', { type: 'object', properties: { post: ref('Post'), blocks: { type: 'object' } } }), 403: problem, ...errors([400, 404, 429]) },
});
route('patch', '/posts/{id}', {
    operationId: 'updatePost', summary: 'Edit a post: a new revision, or the row (slug, visibility, terms, flags)', tags: ['posts'], security: PERSON, parameters: [POST],
    description: 'blog.post.update. Any content change needs expected_revision (428 without it; 412 when it is stale). Every old slug keeps a 301 to the newest; a slug another post of the blog has or had is refused (409 post.slug_taken) and nothing is saved. Send only what changes; send art:null or look:null to clear.',
    requestBody: body({ type: 'object', examples: [{ expected_revision: 1, art: { hue: 40 } }, { expected_revision: 1, look: { preset: 'report', accent: 210 } }], properties: {
        ...PRESENTATION,
        expected_revision: { type: 'integer', minimum: 0 }, title: str({ maxLength: 200 }), body: str({ maxLength: 200000 }), markdown: str({ maxLength: 200000 }),
        blocks: { type: 'object', description: 'A block tree; the Markdown that parses back into it is what the revision keeps', additionalProperties: true },
        summary: str({ maxLength: 500 }),
        slug: str({ pattern: '^[A-Za-z0-9][A-Za-z0-9-]{0,79}$', description: 'Stored lowercase.' }), visibility, entitlement_key: str(),
        tags: arrayOf(str()), categories: arrayOf(str()), series: nullable('string'), series_position: nullable('integer'),
        allow_comments: { type: 'boolean' }, noindex: { type: 'boolean' }, autolink: { type: 'boolean', description: 'False: no automatic term links on this post.' }, citations: arrayOf(citation), message: str(),
    } }),
    responses: { 200: json('The post, the revision, whether one was created, and what is wrong with its blocks (saved all the same)', { type: 'object', properties: { post: ref('Post'), revision: { type: 'integer' }, created: { type: 'boolean' }, block_problems: arrayOf({ type: 'object', properties: { block: str(), message: str() } }) } }), ...errors([412]) },
});
const receipt = (type) => ({ type, properties: {
    post_id: str(), revision: { type: 'integer' }, url: str({ format: 'uri' }), visibility: str(), public: { type: 'boolean' },
    event: { type: ['object', 'null'], properties: { id: str(), visibility: { type: 'string', enum: ['public', 'internal'] } } },
    published_by: { type: 'object', properties: { kind: { type: 'string', enum: ['person', 'service'] }, id: nullable('string') } },
    cover: nullable('string'), published_at: str({ format: 'date-time' }),
} });
const shortLinkFields = { slug: str({ pattern: '^[a-z0-9][a-z0-9-]{0,79}$' }), url: str({ format: 'uri' }) };
const shortLinkResult = (type) => ({ type: 'object', required: ['short_link'], properties: {
    short_link: { type, required: ['slug', 'url'], properties: shortLinkFields },
} });
route('get', '/posts/{id}/short-link', {
    operationId: 'getPostShortLink', summary: 'Read a post’s short link (staff only)', tags: ['posts'], security: PERSON, parameters: [POST],
    responses: { 200: json('The short link, or null when unset', shortLinkResult(['object', 'null'])), ...errors([403, 404, 429]) },
});
route('put', '/posts/{id}/short-link', {
    operationId: 'setPostShortLink', summary: 'Set or replace a post’s short link (staff only)', tags: ['posts'], security: PERSON, parameters: [POST],
    description: 'blog.post.update. The shortcut redirects only while the destination is published and public. Site route names and slugs used by another post are refused.',
    requestBody: body({ type: 'object', required: ['slug'], properties: { slug: str({ description: 'One segment; case and surrounding slashes are normalized before validation.' }) } }),
    responses: { 200: json('The saved short link', shortLinkResult('object')), ...errors() },
});
route('delete', '/posts/{id}/short-link', {
    operationId: 'deletePostShortLink', summary: 'Remove a post’s short link (staff only)', tags: ['posts'], security: PERSON, parameters: [POST],
    description: 'blog.post.update.',
    responses: { 200: json('Whether a link was removed', { type: 'object', required: ['removed'], properties: { removed: { type: 'boolean' } } }), ...errors([401, 403, 404, 429]) },
});
route('post', '/posts/{id}/publish', {
    operationId: 'publishPost', summary: 'Publish a post (its head, or a named revision)', tags: ['posts'], security: PERSON, parameters: [POST],
    description: 'blog.post.publish. An AI-authored revision needs a person\'s review first (409 post.review_required).',
    requestBody: body({ type: 'object', properties: { revision: { type: 'integer', minimum: 1 } } }, false),
    responses: { 200: json('The post, whether this call changed it, and the receipt of its publication', { type: 'object', properties: { post: ref('Post'), changed: { type: 'boolean' }, receipt: receipt(['object', 'null']) } }), ...errors() },
});
route('get', '/posts/{id}/receipts', {
    operationId: 'listPostReceipts', summary: 'Every publication of a post, newest first', tags: ['posts'], security: PERSON,
    parameters: [POST, query('limit', { type: 'integer', minimum: 1, maximum: 100, default: 20 }, 'How many')],
    description: 'blog.post.read; the post\'s writers and staff. One for each publish, and for each edit that changes a published post\'s audience or address. public is true only for a public, listable post; event is null for a quiet publish.',
    responses: { 200: json('The receipts', { type: 'object', required: ['receipts'], properties: { receipts: arrayOf(receipt('object')) } }), ...errors([401, 404, 429]) },
});
route('post', '/posts/{id}/schedule', {
    operationId: 'schedulePost', summary: 'Schedule a publish or an unpublish', tags: ['posts'], security: PERSON, parameters: [POST],
    description: 'blog.post.schedule. Idempotent: the same (post, action, time, revision) is one job.',
    requestBody: body({ type: 'object', required: ['at'], properties: {
        at: str({ format: 'date-time' }), revision: { type: 'integer', minimum: 1 }, action: { type: 'string', enum: ['publish', 'unpublish'], default: 'publish' },
    } }),
    responses: { 201: json('The job and the post', { type: 'object', properties: { job: { type: 'object' }, created: { type: 'boolean' }, post: ref('Post') } }), ...errors() },
});
route('delete', '/posts/{id}/schedule', {
    operationId: 'cancelScheduledPost', summary: 'Cancel a post\'s pending schedule', tags: ['posts'], security: PERSON, parameters: [POST],
    description: 'blog.post.schedule.',
    responses: { 200: json('Whether a job was cancelled', { type: 'object', properties: { cancelled: { type: 'boolean' }, post: ref('Post') } }), ...errors() },
});
route('post', '/posts/{id}/unpublish', {
    operationId: 'unpublishPost', summary: 'Unpublish a post', tags: ['posts'], security: PERSON, parameters: [POST],
    description: 'blog.post.unpublish.',
    responses: { 200: json('The post and whether this call changed it', { type: 'object', properties: { post: ref('Post'), changed: { type: 'boolean' } } }), ...errors() },
});
route('delete', '/posts/{id}', {
    operationId: 'deletePost', summary: 'Delete a post', tags: ['posts'], security: PERSON, parameters: [POST],
    description: 'blog.post.delete.',
    responses: { 200: json('What was deleted', { type: 'object', properties: { deleted: { const: true }, id: str() } }), ...errors() },
});
route('post', '/posts/{id}/revert', {
    operationId: 'revertPost', summary: 'Revert a post to an earlier revision', tags: ['revisions'], security: PERSON, parameters: [POST],
    description: 'blog.post.update. The revert is a new revision, not a rewrite of history.',
    requestBody: body({ type: 'object', required: ['to_revision', 'expected_revision'], properties: {
        to_revision: { type: 'integer', minimum: 1 }, expected_revision: { type: 'integer', minimum: 0 },
    } }),
    responses: { 201: json('The revert revision and the post', { type: 'object', properties: { revision: { type: 'integer' }, post: ref('Post') } }), ...errors() },
});
route('get', '/review-queue', {
    operationId: 'getReviewQueue', summary: 'The reviewer queue: posts whose AI-written head waits for a person', tags: ['revisions'], security: PERSON,
    description: 'Editorial staff only. Oldest first, with the gate\'s reason codes and words and the review path for each post. An item the AI editor rejected carries `reviewed` (kind, decision, principal, time, label); the AI editor\'s approvals publish the post and leave the queue.',
    responses: { 200: json('The waiting posts', { type: 'object', properties: { items: arrayOf({ type: 'object' }) } }), ...errors([401, 403, 429]) },
});
route('post', '/posts/{id}/reviews', {
    operationId: 'reviewPostRevision', summary: 'Approve or reject an AI-authored revision', tags: ['revisions'], security: PERSON, parameters: [POST],
    description: 'A person who may publish the post (blog.post.publish), or the AI editor — a svc:… service principal acting as itself with blog.review.ai_editor — whose review is recorded with kind `ai_editor` and labelled "Checked by OpenVibe\'s AI editor", never "Reviewed by a person". An approved revision may then publish.',
    requestBody: body({ type: 'object', required: ['revision', 'decision'], properties: {
        revision: { type: 'integer', minimum: 1 }, decision: { type: 'string', enum: ['approved', 'rejected'] }, note: nullable('string'),
    } }),
    responses: { 201: json('The review', { type: 'object', properties: { review: { type: 'object' } } }), ...errors() },
});
route('post', '/posts/{id}/attachments', {
    operationId: 'attachMedia', summary: 'Attach an OpenVibe.Media object to a post', tags: ['media'], security: PERSON, parameters: [POST],
    description: 'blog.post.update. Attaching the same object twice updates its role, alt, caption and position instead.',
    requestBody: body({ type: 'object', required: ['media_id'], properties: {
        media_id: str(), role: { type: 'string', enum: ['cover', 'inline', 'gallery'], default: 'inline' },
        alt: nullable('string'), caption: nullable('string'), position: { type: 'integer', minimum: 0, default: 0 },
    } }),
    responses: { 201: json('The attachment', { type: 'object', properties: { attachment: { type: 'object' } } }), ...errors() },
});
route('get', '/blocks', {
    operationId: 'listBlocks', summary: 'Every block a post may hold, with its settings and an example', tags: ['posts'], security: [], parameters: [],
    description: 'What to write into a post\'s body: each block\'s name, what it is for, whether it takes words or rows, its settings (type, choices, default) and an example that works as it stands.',
    responses: { 200: json('The blocks and the inline elements', { type: 'object', properties: { blocks: arrayOf({ type: 'object', properties: { name: str(), title: str(), about: str(), body: str({ enum: ['none', 'rows', 'words'] }), settings: { type: 'object' }, example: str() } }), inline: { type: 'object' }, guide: str() } }), ...errors([429]) },
});
route('get', '/icons', {
    operationId: 'findIcons', summary: 'The icons and logos a post\'s words may hold', tags: ['posts'], security: [], parameters: [query('q', str({ maxLength: 64 }), 'What it is called; empty for every name')],
    description: 'Our own icons (openvibe.design/icons), brands and AI apps. `use` is what to write into the text.',
    responses: { 200: json('The icons nearest to q, or every name by set', { type: 'object', properties: { q: str(), icons: arrayOf({ type: 'object', properties: { name: str(), set: str(), title: str(), color: nullable('string'), use: str() } }),
        sets: { type: 'object' }, settings: { type: 'object' }, use: str(), all: str({ format: 'uri' }) } }), ...errors([429]) },
});
route('get', '/posts/{id}/preview', {
    operationId: 'previewPost', summary: 'The post\'s page as it would be read', tags: ['posts'], security: PERSON, parameters: [POST,
        query('revision', { type: 'integer', minimum: 1 }, 'A revision other than the newest')],
    description: 'blog.post.read, for who may edit the post: the whole page as HTML, drafts too. Nobody else sees it and no view is counted.',
    responses: { 200: { description: 'The page', content: { 'text/html': { schema: str() } } }, ...errors([401, 403, 404, 429]) },
});
route('post', '/posts/{id}/images', {
    operationId: 'addPostImage', summary: 'Send a picture: kept in OpenVibe.Media and attached to the post', tags: ['media'], security: PERSON, parameters: [POST,
        { ...query('alt', str(), 'What the picture shows'), required: true }, query('caption', str(), 'A line under the picture'),
        query('role', { type: 'string', enum: ['cover', 'inline', 'gallery'], default: 'inline' }), query('position', { type: 'integer', minimum: 0, default: 0 })],
    description: 'blog.post.update, also with a blog key. The body is the picture itself (PNG, JPEG, WebP, GIF or AVIF, at most 15 MB). It is encoded anew as WebP, at most 2400 pixels wide, without what a camera wrote into it. `block` is the line to put into the post\'s body.',
    requestBody: { required: true, content: Object.fromEntries(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'].map((t) => [t, { schema: { type: 'string', format: 'binary' } }])) },
    responses: { 201: json('The picture, its attachment and its block', { type: 'object', properties: {
        image: { type: 'object', properties: { media_id: str(), width: { type: 'integer' }, height: { type: 'integer' }, bytes: { type: 'integer' }, animated: { type: 'boolean' } } },
        attachment: { type: 'object' }, block: nullable('string') } }), ...errors() },
});
route('post', '/posts/{id}/files', {
    operationId: 'addPostFile', summary: 'Send any file: read, kept in OpenVibe.Media and attached to the post', tags: ['media'], security: PERSON, parameters: [POST,
        { ...query('name', str({ maxLength: 160 }), 'The file\'s name with its ending: report.csv'), required: true }, query('title', str(), 'A title over the file'),
        query('caption', str(), 'A line under the file'), query('size', { type: 'string', enum: ['card', 'open', 'chip'], default: 'card' }, 'How the block shows it'),
        query('cover', { type: 'string', enum: ['1'] }, 'Attach a copy with personal data covered; the original stays private'),
        query('allow_personal', { type: 'string', enum: ['1'] }, 'Attach it with the personal data it holds, on purpose'),
        query('unchecked', { type: 'string', enum: ['1'] }, 'Attach a PDF, recording, video, font or 3D model whose words are not read here: you looked at it yourself')],
    description: 'blog.post.update, also with a blog key. The body is the file itself, any type, at most 25 MB. What is in it is read (openvibe-shared/files): a file holding e-mail addresses, IPs, phone or card numbers is refused with what, how many and where (never a value) unless cover=1 or allow_personal=1; keys, tokens and programs (by name, type or first bytes) are refused always. Only files read word by word are checked: a PDF, recording, video, font or 3D model is refused (file.not_checked) unless unchecked=1; an archive or a file of no known type is refused always (file.opaque). A picture is taken as by /images. Every file is private in OpenVibe.Media; `file.url` (GET /files/{media_id}) opens it, through a short-lived signed URL, for whoever may read the post at that moment, so it follows publish, unpublish and every change of who may read the post. `findings` is for the writer who sent it only. `block` is the line to put into the post\'s body.',
    requestBody: { required: true, content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } },
    responses: { 201: json('The file, what was found in it, its attachment and its block', { type: 'object', properties: {
        file: { type: 'object', properties: { media_id: str(), name: str(), kind: str(), mime: str(), bytes: { type: 'integer' }, title: nullable('string'), facts: arrayOf({ type: 'object', properties: { label: str(), value: str() } }),
            problem: nullable('string'), visibility: { type: 'string', enum: ['private'] }, url: nullable('string'), covered: { type: 'boolean' }, original_id: nullable('string'), checked: { type: 'boolean' } } },
        findings: arrayOf({ type: 'object', properties: { what: { type: 'string', enum: ['email', 'ip', 'phone', 'card', 'key'] }, count: { type: 'integer' }, where: arrayOf(str()) } }),
        attachment: { type: 'object' }, block: str() } }), ...errors([400, 401, 403, 404, 413, 422, 429, 502, 503]) },
});
route('delete', '/posts/{id}/attachments/{aid}', {
    operationId: 'detachMedia', summary: 'Remove an attachment from a post', tags: ['media'], security: PERSON, parameters: [POST, ATTACHMENT],
    description: 'blog.post.update.',
    responses: { 200: json('Whether an attachment was removed', { type: 'object', properties: { removed: { type: 'boolean' } } }), ...errors() },
});
route('get', '/posts/{id}/revisions', {
    operationId: 'listRevisions', summary: 'A post\'s revision history (no bodies)', tags: ['revisions'], security: PERSON, parameters: [POST,
        query('limit', { type: 'integer', minimum: 1 }), query('before', { type: 'integer', minimum: 1 }, 'The cursor: the newest revision to return')],
    description: 'blog.post.read, and writers or staff only.',
    responses: { 200: json('Revisions with their content length', { type: 'object', properties: { revisions: arrayOf({ type: 'object' }) } }), ...errors([400, 401, 403, 404, 429]) },
});
route('get', '/posts/{id}/revisions/{n}', {
    operationId: 'getRevision', summary: 'One revision of a post, with its citations', tags: ['revisions'], security: PERSON, parameters: [POST, REVISION],
    description: 'blog.post.read, and writers or staff only.',
    responses: { 200: json('The revision and its citations', { type: 'object', properties: { revision: { type: 'object' }, citations: arrayOf(citation) } }), ...errors([400, 401, 403, 404, 429]) },
});
route('get', '/posts/{id}/diff', {
    operationId: 'diffRevisions', summary: 'The diff between two revisions', tags: ['revisions'], security: PERSON, parameters: [POST,
        query('from', { type: 'integer', minimum: 1 }, 'Required'), query('to', { type: 'integer', minimum: 1 }, 'Required'),
        query('mode', { type: 'string', enum: ['word', 'line'] })],
    description: 'blog.post.read, and writers or staff only.',
    responses: { 200: json('{ diff }', { type: 'object', properties: { diff: { type: 'object' } } }), ...errors([400, 401, 403, 404, 429]) },
});

function openapi() {
    return {
        openapi: '3.1.0',
        info: {
            title: 'OpenVibe.Blog API',
            version: pkg.version,
            description: pkg.description,
            license: { name: 'AGPL-3.0-only', identifier: 'AGPL-3.0-only' },
            contact: { name: 'OpenVibers', url: 'https://github.com/OpenVibers/OpenVibe.Blog', email: 'contact@openvibe.network' },
        },
        servers: [{ url: SITE }],
        tags: ['blogs', 'posts', 'revisions', 'members', 'media', 'feeds', 'changelog'].map((name) => ({ name })),
        components: {
            securitySchemes: {
                bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'A Network user JWT (people) or a service token for audience openvibe.blog carrying the route\'s capability, acting for the person named in X-OV-Subject' },
                cookie: { type: 'apiKey', in: 'cookie', name: 'ov_token', description: 'The browser session: the same Network user JWT as a host-only cookie' },
            },
            schemas: {
                Blog: { type: 'object', required: ['id', 'handle', 'title'], properties: {
                    id: str({ pattern: '^blg_' }), kind: str(), handle: str(), title: str(), description: nullable('string'), url: str(),
                    theme: str(), language: str(), feeds: arrayOf({ type: 'object', properties: { type: str(), url: str() } }),
                    status: str({ description: 'Active blogs only are readable; members also see it' }),
                    owner_subject: nullable('string'), feed_settings: { type: 'object' },
                } },
                Post: { type: 'object', required: ['id', 'blog', 'slug', 'state'], properties: {
                    id: str({ pattern: '^pst_' }), blog: { type: 'object', properties: { id: str(), handle: str() } }, slug: str(), url: str(),
                    state: { type: 'string', enum: ['draft', 'scheduled', 'published', 'unpublished', 'deleted'] },
                    visibility: { type: 'string', enum: ['public', 'unlisted', 'members', 'private'] },
                    author_subject: nullable('string'), title: nullable('string'), summary: nullable('string'),
                    art: PRESENTATION.art, layout: PRESENTATION.layout, look: PRESENTATION.look, cover: PRESENTATION.cover, site: PRESENTATION.site,
                    revision: nullable('integer'), published_revision: nullable('integer'),
                    first_published_at: nullable('string', { format: 'date-time' }), published_at: nullable('string', { format: 'date-time' }),
                    tags: arrayOf(str()), categories: arrayOf(str()),
                    series: nullable('object', { properties: { id: str(), slug: str(), title: str(), position: nullable('integer') } }),
                    allow_comments: { type: 'boolean' }, noindex: { type: 'boolean' },
                    train: { type: 'boolean', enum: [false], description: 'Only on a post one of whose people said no to AI training (or Network cannot tell); the answer then says noai, noimageai too. Lists carry it on each such entry.' },
                    indexability: nullable('object', { properties: { indexable: { type: 'boolean' }, robots: nullable('string'), reasons: arrayOf(str()) } }),
                    entitlement_key: nullable('string'), body: nullable('string'), authorship: nullable('object'),
                    review: nullable('object'), scheduled: arrayOf({ type: 'object' }), attachments: arrayOf({ type: 'object' }),
                    citations: arrayOf(citation),
                } },
                Member: { type: 'object', properties: { subject: str(), role: str(), name: nullable('string'), username: nullable('string') } },
            },
        },
        paths: { ...Object.fromEntries(Object.entries(PATHS).map(([p, item]) => [MOUNT + p, item])) },
    };
}

/** The documented routes as "METHOD /api/v1/path": what the router must mount. */
function routes() {
    return Object.entries(PATHS).flatMap(([p, item]) => Object.keys(item).map((method) => `${method.toUpperCase()} ${MOUNT}${p}`)).sort();
}

/** Serve GET /openapi.json here; GET /api/v1/openapi.json redirects to it (308). */
function mount(app, document = openapi()) {
    const send = (_req, res) => {
        res.set('Cache-Control', 'public, max-age=300');
        res.type('application/json; charset=utf-8').send(JSON.stringify(document));
    };
    app.get('/openapi.json', send);
    app.get('/api/v1/openapi.json', (_req, res) => res.redirect(308, '/openapi.json'));
}

module.exports = { openapi, routes, mount, MOUNT };
