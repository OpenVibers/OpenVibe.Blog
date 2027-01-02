'use strict';

/**
 * OpenVibe.Blog — Express app factory. server/index.js listens and starts the worker; tests build
 * their own instance with a temp database, an injectable clock and mock neighbours.
 *
 *   Pages (server-rendered, http/public.js)   Editor (forms, http/editor.js)   API (http/api.js)
 *   Discovery (robots, llms, sitemaps)         /auth/* (Network SSO)            /api/health, /api/ready,
 *                                                                               /release.json, /metrics
 */
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const contracts = require('openvibe-contracts');

const configLib = require('./config');
const { openStore } = require('./db');
const { createSsoClient, claimsToUser } = require('openvibe-sdk/sso');
const { jwksClient } = require('openvibe-sdk/auth');
const { createViewerResolver } = require('./auth/viewer');
const access = require('./domain/access');
const { createBlogs } = require('./domain/blogs');
const { createPublication } = require('./domain/publication');
const { createPosts } = require('./domain/posts');
const accountDataLib = require('./domain/account-data');
const { createNetworkSender } = require('openvibe-sdk/account-data');
const { createReading } = require('./domain/reading');
const { createEffects } = require('./domain/effects');
const { createPeople } = require('./clients/network');
const { createCommunity } = require('./clients/community');
const { createMedia } = require('./clients/media');
const { createVip } = require('./clients/vip');
const { createServiceOutbox } = require('openvibe-sdk/events');
const { createIndexNow } = require('openvibe-shared/indexnow');
const analytics = require('openvibe-sdk/analytics');
const cache = require('openvibe-shared/cache-policy');
const { createPublicRoutes, cursorOf } = require('./http/public');
const { createEditorRoutes } = require('./http/editor');
const { createApi } = require('./http/api');
const { createDiscoveryRoutes } = require('./http/discovery');
const { createActorLimits } = require('./http/actor-limits');
const { createBlogReadiness } = require('./observability');
const { createWorker } = require('./worker');
const { receiptCountable } = require('./domain/ai-activity');
const { checkCapability, CAPABILITIES } = require('./auth/capabilities');
const { createSharing, describeRef, shareSheetGuard } = require('./sharing');
const { assetVersion, PUBLISHING_FILES } = require('./render/layout');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const VERSION = require('../package.json').version;

/**
 * opts: config, store, now (clock), fetchImpl, auth (an openvibe-sdk/sso client-like object),
 *       entitlementCheck ({ subject, key, blog, post }) → bool (replaces VIP), log,
 *       limitsNow (the per-actor limiter's clock, tests)
 */
async function createApp(opts = {}) {
    const config = opts.config || configLib.load();
    const log = opts.log || console;
    const fetchImpl = opts.fetchImpl || globalThis.fetch;
    // PostgreSQL (ADR-035): opened and migrated here unless the caller (a test, a script) hands in a store.
    const store = opts.store || await openStore(config, { now: opts.now, log });

    // Service outbox (openvibe-sdk/events): rows join the change's own transaction; the relay publishes
    // with Blog's service token when EVENTS_URL and the client secret are set, else rows wait in event_outbox.
    const outbox = createServiceOutbox({
        db: store.db, source: 'blog', eventsUrl: config.events.url, networkInternalUrl: config.networkInternalUrl,
        clientId: config.oauth.clientId, clientSecret: config.oauth.clientSecret, intervalMs: config.events.intervalMs,
        now: store.now, fetch: fetchImpl, log,
    });
    // IndexNow (openvibe-shared/indexnow): created once at boot from INDEXNOW_KEY. Unset → off, nothing
    // mounted, nothing sent; tests and drills never set it.
    const indexnow = opts.indexnow !== undefined ? opts.indexnow : createIndexNow({
        host: config.baseUrl, key: config.indexnow.key, ...(fetchImpl ? { fetch: fetchImpl } : {}), log,
    });
    const blogs = createBlogs({ store, config });
    const community = createCommunity({ store, config, fetchImpl });
    const media = createMedia({ config, fetchImpl, now: store.now });
    // A post's files open in Media with the post and close with it (domain/file-visibility.js): queued with the change, done by the worker.
    const fileVisibility = require('./domain/file-visibility').createFileVisibility({ store, log,
        setVisibility: opts.setVisibility !== undefined ? opts.setVisibility : require('./covers').mediaVisibility(config, fetchImpl, media) });
    const publication = createPublication({ store, config, outbox, indexnow, community, log, files: fileVisibility });
    // Sharing (openvibe-sdk/share): the shares row next to each post, members, transfers and the one
    // access check every read path asks (domain/access.js canReadPost).
    const sharing = opts.sharing || createSharing({ db: store.db, config, outbox, publication, now: store.now, fetchImpl: opts.fetchImpl, log });
    const posts = createPosts({ store, blogs, publication, access, outbox, log, sharing, media, files: fileVisibility });
    if (typeof sharing.setAfterAudienceChange === 'function') sharing.setAfterAudienceChange(posts.afterAudienceChange);
    const people = createPeople({ store, config, fetchImpl });
    const vip = createVip({ config, fetchImpl, now: store.now, log });
    const reading = createReading({ store, blogs, posts, publication, people, media, vip });
    const effects = createEffects({ outbox });
    const entitlements = access.createEntitlementChecker({ provider: config.entitlements.provider, check: opts.entitlementCheck, vip });
    // Sign-in with OpenVibe.Network (openvibe-sdk/sso): routes, cookies and offline verification in one call.
    const networkJwksUrl = `${config.networkInternalUrl}/api/.well-known/jwks`;
    const sso = createSsoClient({
        site: 'blog', baseUrl: config.baseUrl, clientId: config.oauth.clientId, clientSecret: config.oauth.clientSecret,
        redirectUri: config.oauth.redirectUri, scope: config.oauth.scope, networkUrl: config.networkUrl,
        networkInternalUrl: config.networkInternalUrl, issuer: config.networkUrl, secureCookies: config.cookies.secure,
    });
    const auth = opts.auth || sso;
    // Warm the shared JWKS cache at boot (non-fatal if the Network is down).
    if (auth === sso) jwksClient(networkJwksUrl).keysForKid(null).catch(() => {});
    const apiKeys = require('./domain/api-keys').createApiKeys({ store });
    const viewers = createViewerResolver({ auth, config, people, keys: apiKeys });
    const worker = createWorker({ config, store, posts, media, outbox, log, files: fileVisibility });
    await blogs.ensureOfficial();

    const aiDrafts = opts.aiDrafts || require('./domain/ai-drafts').createAiDrafts({ config, store, posts, access, fetchImpl });
    // Patch notes v2: the story map, the template, the voice cards and the review gate. The changelog files drafts
    // through it; posts.publish refuses a draft with a blocking check or no person's approval.
    // A post's cover, drawn for it (12-11, covers.js): OpenVibe.AI's art, the first screenshot framed on it, kept in Media.
    let sharp = null;
    try { sharp = require('sharp'); } catch { sharp = null; }
    const covers = opts.covers || require('./covers').createCovers({ config, posts, media, fetchImpl, log, sharp,
        upload: config.covers === false ? null : require('./covers').mediaUploader(config, fetchImpl, media) });
    // A writer's own picture, sent as bytes with the blog key (POST /api/v1/posts/:id/images).
    const mediaUpload = opts.imageUpload || require('./covers').mediaUploader(config, fetchImpl, media);
    const postImages = require('./domain/post-images').createPostImages({ posts, access, store, sharp, upload: mediaUpload, visibility: fileVisibility });
    // Any file for a post (POST /api/v1/posts/:id/files): read by openvibe-shared/files, kept in Media, a picture as above.
    const postFiles = require('./domain/post-files').createPostFiles({ posts, access, store, upload: mediaUpload, images: postImages, visibility: fileVisibility });
    const patchNotes = opts.patchNotes || require('./patch-notes').createPatchNotes({ config, store, blogs, posts, publication, aiDrafts, media, covers, fetchImpl, log });
    // The changelog's tags: housekeeping is internal without a model; the rest ask OpenVibe.AI's
    // blog.changelog.tag task (server/changelog/tagger.js), whose owner-chosen model answers.
    const changelogTagger = opts.changelogTagger || (opts.changelog ? null : require('./changelog/tagger').createChangelogTagger({ config, fetchImpl, log }));
    const changelog = opts.changelog || require('./changelog').createChangelog({ config, store, blogs, posts, reading, tagger: changelogTagger, patchNotes, fetchImpl, log });
    const devblog = require('./devblog').createDevblog({ config, store, blogs, posts, access, aiDrafts, media, log });
    // Feed your blog (12-13, plan §11b B3): notes, links and data kept until a draft is written from them.
    const notes = opts.notes || require('./domain/notes').createNotes({ store, access, aiDrafts });
    if (changelog.attachDevblog) changelog.attachDevblog(devblog);
    if (patchNotes.attach) patchNotes.attach({ changelog });
    posts.setPublishGate(patchNotes.gate);
    // The AI desks (server/desks/): digests from Sources' items and the satire desk, beside the blogs.
    const desks = opts.desks || require('./desks/desks').createDesks({ config, store, fetchImpl, log });
    const shortLinks = require('./domain/short-links').createShortLinks({ store, posts, publication, sharing });
    // "Use my public posts for AI training" (Network): asked before a public page, feed or llms-full is written.
    const aiTraining = require('./domain/ai-training').createPostTraining({ store, config, fetchImpl, log });
    // Network's term registry, linked into public post prose by the shared linker (never blocks a page; off in a drill).
    const terms = opts.terms || require('openvibe-shared/ov-terms-linker').createLinker({ url: config.networkInternalUrl, site: 'blog', fetch: fetchImpl, log, drill: config.analytics.drill });
    const ctx = { config, store, outbox, blogs, publication, posts, people, community, media, covers, postImages, postFiles, fileVisibility, reading, effects, entitlements, vip, auth, viewers, access, worker, aiDrafts, changelog, patchNotes, devblog, desks, indexnow, sharing, apiKeys, notes, shortLinks, aiTraining, terms };

    const app = express();
    app.disable('x-powered-by');
    app.set('trust proxy', config.trustProxy);
    const release = require('openvibe-shared/release').createRelease({ service: 'blog', root: path.join(__dirname, '..') });
    require('./render/layout').setRelease(release.release);
    const metrics = require('openvibe-shared/metrics').instrument(app, { service: 'blog', release: release.release });
    app.locals.metrics = metrics.registry;
    // Request telemetry (openvibe-sdk/service): one aggregated sample per route template, status class and flush
    // window, stored in Blog's own telemetry_samples table; static assets and /metrics produce none.
    const { createHttpTelemetry } = require('openvibe-sdk/service');
    const { createPgTelemetrySink } = require('openvibe-sdk/telemetry');
    const telemetry = createHttpTelemetry({
        service: 'blog',
        sink: opts.telemetrySink || createPgTelemetrySink({ db: store.db, log }),
        skipPrefixes: ['/shared'],
    });
    app.use(telemetry.middleware());
    ctx.telemetry = telemetry;
    // Request analytics (openvibe-sdk/analytics): before the routes, labelled with the prefixes the routers below are
    // mounted at. Null (nothing mounted) when ANALYTICS_INGEST_URL is unset, in a drill, or half configured.
    const traffic = analytics.forService({
        service: 'Blog', baseUrl: config.baseUrl, networkUrl: config.networkInternalUrl, clientId: config.oauth.clientId,
        clientSecret: config.oauth.clientSecret, ingestUrl: config.analytics.ingestUrl, visitorKey: config.analytics.visitorKey,
        drill: config.analytics.drill, mounts: ['/auth', '/api/ai', '/api/v1', '/write'], log,
    });
    if (traffic) app.use(traffic);
    ctx.traffic = traffic;
    app.locals.ctx = ctx;
    // Per-actor limits (http/actor-limits.js) for the API, the editor and comment posts, counted once each
    // router resolved req.viewer; the per-address limits below stay.
    // Valkey (ADR-035): shared, never-authoritative state (per-actor limit counters). Optional.
    const valkey = opts.valkey !== undefined ? opts.valkey : (config.valkey.url ? require('openvibe-sdk/valkey').createValkey({ url: config.valkey.url, prefix: config.valkey.prefix, log }) : null);
    ctx.valkey = valkey;
    ctx.limits = createActorLimits({ config, now: opts.limitsNow || (() => Date.now()), registry: metrics.registry, log, valkey });

    app.use(contracts.http.middleware());

    // ── OpenVibe.Events → Blog (loopback only: nginx answers 404 for /internal/) ──
    // network.account.export_requested and network.account.deleted (ADR-033), answered by openvibe-sdk/account-data's
    // consumer over domain/account-data.js. It reads the raw body itself (the v2 signature covers it) and refuses a request
    // that came through a proxy. The sender posts to Network's internal routes with Blog's own token.
    // network.ai_training.changed reaches the same route, verified the same way, and goes to the AI training reader.
    ctx.accountData = accountDataLib.create({ db: store.db, posts, log });
    ctx.accountSend = opts.accountSend || (config.oauth.clientSecret
        ? createNetworkSender({ networkInternalUrl: config.networkInternalUrl, clientId: config.oauth.clientId, clientSecret: config.oauth.clientSecret, fetch: fetchImpl })
        : async () => { throw new Error('OV_OAUTH_CLIENT_SECRET is not set: Blog cannot answer account events'); });
    app.post('/internal/events', ctx.accountData.consumer({ secrets: config.events.secrets, send: ctx.accountSend, log, onEvent: (ev) => (ev.event_type === 'network.ai_training.changed' ? aiTraining.onEvent(ev) : 'ignored:type') }));
    // ── Network → Blog: the scoped ai.activity receipt recheck (item 172; loopback only, like /internal/events) ──
    // Before it counts an ai.activity event, Network asks whether the post behind that event id is still countable
    // public AI work. Only Network's own service token holding blog.ai_activity.verify may ask, and the answer is
    // { countable } alone: no post id, title or blog, and an unknown event id looks the same as a withdrawn post.
    app.get('/internal/ai-activity/receipts/:eventId', viewers.middleware(), async (req, res, next) => {
        try {
            const v = req.viewer;
            if (!v || v.kind !== 'service') return contracts.http.sendProblem(res, 401, 'auth.required', { detail: 'a Network service token is required', ctx: req.ov });
            const cap = checkCapability(v.claims, CAPABILITIES.AI_ACTIVITY_VERIFY);
            if (v.service !== 'svc:network' || !cap.allowed) {
                return contracts.http.sendProblem(res, 403, 'capability.denied', { detail: `${CAPABILITIES.AI_ACTIVITY_VERIFY} is Network's alone`, ctx: req.ov });
            }
            const countable = await receiptCountable({ store, publication }, req.params.eventId);
            res.set('Cache-Control', 'no-store').json({ countable });
        } catch (err) { next(err); }
    });

    app.use(helmet({
        contentSecurityPolicy: {
            directives: {
                defaultSrc: ["'self'"],
                // The OpenVibe Frame (theme-loader, navbar, footer) comes from the Network; the inline init is ours.
                // Cloudflare Web Analytics: Cloudflare injects its beacon at the edge and the privacy text says it may
                // measure performance; script-src loads the beacon, connect-src is where it reports.
                scriptSrc: ["'self'", "'unsafe-inline'", 'https://openvibe.network', 'https://static.cloudflareinsights.com'],
                styleSrc: ["'self'", "'unsafe-inline'", 'https://openvibe.network', 'https://fonts.googleapis.com', 'https://cdnjs.cloudflare.com'],
                fontSrc: ["'self'", 'data:', 'https://fonts.gstatic.com', 'https://cdnjs.cloudflare.com'],
                // Media objects are served by openvibe.media (which may redirect to object storage).
                imgSrc: ["'self'", 'data:', 'https:'],
                mediaSrc: ["'self'", 'https:'],
                // openvibe.events: release notifications (release-watch's EventSource, openvibe-shared 1.17).
                // The navbar's Messages count asks Chat (openvibe-shared 4.130.0). Picture search goes through
                // Blog's own server and the shared image task, so no picture source is a browser origin.
                connectSrc: ["'self'", 'https://openvibe.chat', 'https://openvibe.network', 'https://openvibe.media', 'https://cloudflareinsights.com', 'https://openvibe.events'],
                frameSrc: ["'self'", 'https://openvibe.network', 'https://openvibe.chat'],
                frameAncestors: ["'self'"],
                objectSrc: ["'none'"],
                baseUri: ["'self'"],
                formAction: ["'self'", 'https://openvibe.network'],
            },
        },
        crossOriginEmbedderPolicy: false,
        crossOriginResourcePolicy: { policy: 'same-site' },
        referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    }));
    app.use(cookieParser());

    // ── Machine endpoints ───────────────────────────────────
    app.get('/api/health', (_req, res) => res.json({ status: 'ok', service: 'openvibe-blog', version: VERSION }));
    // GET /release.json (ADR-016) and POST /release-metrics: open tabs' update reports into /metrics.
    release.mount(app, { registry: metrics.registry });
    const readiness = createBlogReadiness({ store, auth, outbox, release: release.release, valkey: ctx.valkey, jwksUrl: networkJwksUrl });
    app.get('/api/ready', readiness.handler);
    // The one feed (12-11; the owner: "the blog ones should have the image … and formatting where it shows … the first
    // section"): every public post with its own id, its summary, its author and its cover (else its hero art), read by
    // Network at /api/v1/feed/public (openvibe-shared/feed-source). Network read the RSS feed before: no picture, and the
    // address as the id, so a post came twice beside its publish event.
    {
        // One post of the list whose person said no to AI training makes the answer say noai, noimageai, the same as the
        // post and the blog's feeds, and that post's own item carries train: false (domain/ai-training.js mark), as the
        // API's lists do. No post is left out. The shared list keeps only its own item fields today, so the header is
        // still the only signal on the wire until Shared passes train through and Network's reader takes it per item;
        // the mark is given either way, so neither waits on this site. One source per request: list() is given no response.
        const { createFeedSource, FEED_PATH } = require('openvibe-shared/feed-source');
        app.get(FEED_PATH, (req, res, next) => createFeedSource({ site: 'blog', siteName: 'Blog', origin: publication.abs('/'), list: async ({ limit }) => {
            const rows = await posts.listPublicFeed(limit);
            // Never re-read the live taxonomy after selecting public rows; that could mix two saves.
            const items = await reading.listItems(rows, { includeTerms: false });
            const entries = items.map((i) => ({
                id: i.post.id, type: 'post', kind: 'update', title: i.rev.fields.title, text: i.rev.fields.summary || '',
                url: publication.abs(i.url), picture: (i.art && i.art.url) || null,
                actor: i.author ? { subject: i.post.author_subject, name: i.author.name } : null,
                ...(i.post.feed_topics.length ? { topics: i.post.feed_topics } : {}),
                at: new Date(Number(i.post.first_published_at || i.post.published_at)).toISOString(),
            }));
            // The people of the revision each card was read from (shown), not of whatever is published by now: a
            // republish between listItems and here must not drop a guest byline the served card still holds.
            return (await aiTraining.mark(res, entries, items.map((i) => i.post), { shown: new Map(items.map((i) => [i.post.id, i.rev])) })).entries;
        } })(req, res).catch(next));
    }

    // ── Sign-in (OAuth2 client of OpenVibe.Network) ─────────
    // /auth/me is the navbar's who-is-signed-in read on every page, so it is not counted with sign-ins: 60 page views in 15 minutes made a signed-in visitor look signed out.
    app.use('/auth/', rateLimit({ windowMs: 15 * 60_000, max: 60, skip: (req) => req.path === '/me', standardHeaders: true, legacyHeaders: false }));
    // /auth/me: the shared navbar probes it on every page view, so a guest is a signed-out answer (200
    // { user: null }), not a 401. The SDK router's own /me answers 401 for an absent session; this route,
    // registered first, keeps Blog's contract and marks the answer private / no-store.
    app.get('/auth/me', async (req, res) => {
        res.set('Cache-Control', cache.htmlHeaders({ private: true }));
        res.vary('Cookie');
        res.vary('Authorization');
        const token = auth.extractToken(req);
        if (!token) return res.json({ user: null });
        const claims = await auth.verify(token);
        if (!claims) return res.status(401).json({ error: 'Invalid or expired token' });
        return res.json({ user: claimsToUser(claims), expires_at: claims.exp ? claims.exp * 1000 : null });
    });
    app.use('/auth', sso.router(express));
    { const legal = require('openvibe-shared/legal'); app.get(legal.PATHS, legal.handler({ id: 'blog', service: 'blog', host: 'openvibe.blog', name: 'OpenVibe.Blog', profile: 'ugc' })); }

    // GET /<key>.txt — the IndexNow key file (mounted only when a key is configured; it serves itself).
    if (indexnow.enabled) app.use(indexnow.keyFile);

    // ── Static assets (content-hashed ?v= → immutable) ──────
    // This site's own pinned copy of the OpenVibe Frame's browser files (openvibe-shared/serve).
    app.use('/shared', require('openvibe-shared/serve').handler());
    // openvibe-publishing's own browser files: the blocks' styles and the audio block's player.
    for (const [rel, file] of Object.entries(PUBLISHING_FILES)) app.get('/' + rel, (req, res) => {
        const v = req.query.v;
        res.type(path.extname(rel).slice(1)).set('Cache-Control', cache.assetHeaders(rel, { hashed: !!v && v === assetVersion(rel) })).sendFile(file);
    });
    app.use(express.static(PUBLIC_DIR, {
        index: false, redirect: false,
        setHeaders(res, filePath) {
            const rel = path.relative(PUBLIC_DIR, filePath).split(path.sep).join('/');
            const v = res.req && res.req.query && res.req.query.v;
            res.setHeader('Cache-Control', cache.assetHeaders(rel, { hashed: !!v && v === assetVersion(rel) }));
        },
    }));

    // ── /api/v1/<kind>/<id>/share — the uniform share API (openvibe-sdk/share) ────
    // GET/PUT /api/v1/post/:id/share, .../share/requests, .../share/transfer[/accept|decline|cancel],
    // GET /api/v1/share/people?name=, GET /api/v1/shared-with-me. Authentication is Blog's own viewer;
    // the router answers only its own paths, so the rest of /api/v1 keeps its own 404.
    {
        const shareApi = express.Router();
        shareApi.use(viewers.middleware({ services: false }));
        // A post's sheet is its owner's only while they may edit the post on its blog (a removed author's is not).
        shareApi.use(shareSheetGuard({ store, access }));
        shareApi.use(sharing.shares.router({
            service: 'blog',
            authenticate: (req) => sharing.shareViewer(req.viewer),
            describe: describeRef(store.db, config),
        }));
        const SHARE_PATH = /^\/api\/v1\/(?:shared-with-me$|share\/people$|[^/]+\/[^/]+\/share(?:\/|$))/;
        app.use((req, res, next) => (SHARE_PATH.test(req.path) ? shareApi(req, res, next) : next()));
    }
    // Expire members and transfers and send queued share events/notifications.
    if (opts.startSharingWorker !== false) {
        const timer = setInterval(() => { sharing.work().catch(() => { /* logged inside */ }); }, 15_000);
        if (timer.unref) timer.unref();
        app.locals.sharingTimer = timer;
    }

    // ── API ─────────────────────────────────────────────────
    // GET /openapi.json: the API document, generated from the table the /api/v1 router mounts (http/openapi.js).
    // Mounted before the API router, whose last layer answers 404 for anything it does not serve.
    require('./http/openapi').mount(app);
    // The model picker's two routes (12-13, plan §11b B4; server/http/ai-choices.js): Shared's ov-ai-choice asks this
    // origin, and Blog passes it to OpenVibe.AI as the person (a session only; never a key or a delegated token).
    app.use('/api/ai', rateLimit({ windowMs: 60_000, max: 120, standardHeaders: true, legacyHeaders: false }), async (req, res, next) => {
        try { req.viewer = await viewers.resolve(req, { services: false }); next(); } catch (err) { next(err); }
    }, require('./http/ai-choices').createAiChoices({ config }));
    app.use('/api/v1', rateLimit({ windowMs: 60_000, max: 240, standardHeaders: true, legacyHeaders: false }), createApi(ctx));

    // POST /mcp (12-13, plan §11b B3; server/http/mcp.js): the person's blogs as tools for their own agent through
    // Network's Connect (OpenVibe Blog as a first-party app). A Bearer token only: the person's own, or a delegated one
    // naming Blog (SDK 0.187), which only this route takes; never a cookie, so no page's session can be ridden here.
    const mcpAuth = opts.mcpVerify ? { verify: opts.mcpVerify } : createSsoClient({
        site: 'blog', baseUrl: config.baseUrl, clientId: config.oauth.clientId, clientSecret: config.oauth.clientSecret,
        redirectUri: config.oauth.redirectUri, scope: config.oauth.scope, networkUrl: config.networkUrl,
        networkInternalUrl: config.networkInternalUrl, issuer: config.networkUrl, secureCookies: config.cookies.secure, delegated: true,
    });
    const blogMcp = require('./http/mcp').createBlogMcp({ ctx, verify: (token) => (opts.auth ? auth.verify(token) : mcpAuth.verify(token)) });
    app.post('/mcp', rateLimit({ windowMs: 60_000, max: 120, standardHeaders: true, legacyHeaders: false }), express.json({ limit: '256kb' }),
        (req, res, next) => { res.set('Cache-Control', 'no-store'); blogMcp.handler(req, res).catch(next); });
    app.all('/mcp', (_req, res) => res.status(405).set('Allow', 'POST').json({ error: 'POST a JSON-RPC request.' }));

    // ── Discovery, editor, public pages ─────────────────────
    app.use(createDiscoveryRoutes(ctx));
    app.use(require('./desks/routes').createDeskRoutes(ctx));
    const publicRoutes = createPublicRoutes(ctx);
    ctx.publicRoutes = publicRoutes;
    // The agent layer (openvibe-shared/agent-layer): /.well-known/agent.json, and the Markdown twins of the
    // public pages. Gated to the manifest and twin requests only, so a browser (signed in or not) keeps the
    // page its own route renders; the twins are rendered signed out through the same public router.
    {
        const agentRouter = express.Router();
        agentRouter.get('/.well-known/agent.json', (_req, res) => res.json({
            ...require('openvibe-shared/agent-layer').agentManifest(require('./agent-descriptor')),
            skills: [{ name: 'Draft my project’s devblog', url: `${config.baseUrl}/skills/devblog.json`, task: 'blog.devblog.write', workflow: 'content.devblog', result: 'draft' }],
        }));
        const agentPages = require('./agent-pages').createAgentPages({ router: publicRoutes.router, host: new URL(config.baseUrl).hostname });
        require('openvibe-shared/agent-layer').mount(agentRouter, {
            descriptor: require('./agent-descriptor'),
            render: agentPages.renderPublicPage,
        });
        // A twin keeps its page's cache policy, redirects included (server/agent-pages.js twinGate).
        const twinGate = agentPages.twinGate(agentRouter);
        app.use((req, res, next) => {
            // The manifest and MCP card exactly: the rest of /.well-known/ (security.txt) belongs to the app.
            if (['/.well-known/agent.json', '/.well-known/mcp.json', '/.well-known/mcp'].includes(req.path)) return agentRouter(req, res, next);
            if (String(req.path || '').endsWith('.md') || (req.query && req.query.format === 'markdown')
                || req.accepts(['html', 'text/markdown']) === 'text/markdown') return twinGate(req, res, next);
            return next();
        });
    }
    app.use('/write', rateLimit({ windowMs: 60_000, max: 120, standardHeaders: true, legacyHeaders: false }), createEditorRoutes({ ...ctx, publicRoutes }));
    app.use(publicRoutes.router);
    // A short link (12-17): /<slug> an admin set on a post, answered only after every real route above has passed.
    app.get(/^\/([a-z0-9][a-z0-9-]{0,79})\/?$/i, async (req, res, next) => {
        let to = null;
        try { to = await shortLinks.resolve(req.params[0]); } catch { to = null; }
        if (!to) return next();
        res.set('Cache-Control', 'private, no-store');
        // The comments cursor goes along, as on a post's own address redirects.
        return res.redirect(302, to + cursorOf(req));
    });
    app.use((req, res) => publicRoutes.notFound(req, res));

    // eslint-disable-next-line no-unused-vars
    app.use((err, req, res, _next) => {
        log.error('[Blog]', err && err.stack ? err.stack : err);
        if (res.headersSent) return;
        res.set('Cache-Control', cache.htmlHeaders({ private: true }));
        if (req.path.startsWith('/api/')) return contracts.http.sendProblem(res, 500, 'internal.error', { detail: 'Internal error', ctx: req.ov });
        res.status(500).type('text/plain').send('Something went wrong on our side. Try again in a moment.');
    });

    return { app, ctx };
}

module.exports = { createApp };
