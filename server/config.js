'use strict';

/**
 * OpenVibe.Blog configuration. Every value comes from the environment (production:
 * /etc/openvibe/blog.env, see .env.example). Only environment variable NAMES appear in code and
 * docs; secrets are never logged.
 *
 * load(env) is pure so tests can build a config without touching process.env.
 */
require('dotenv').config();

const trim = (s) => String(s || '').replace(/\/+$/, '');
const int = (v, def) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : def);
const list = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);

function load(env = process.env) {
    const nodeEnv = env.NODE_ENV || 'development';
    const isProduction = nodeEnv === 'production';
    const port = int(env.PORT, 4810);
    const baseUrl = trim(env.BASE_URL || (isProduction ? 'https://openvibe.blog' : `http://localhost:${port}`));

    return {
        service: 'blog',
        port,
        host: env.HOST || '127.0.0.1',
        nodeEnv,
        isProduction,
        // Public origin: canonical URLs, feeds, sitemaps and JSON-LD are built from it.
        baseUrl,
        trustProxy: env.TRUST_PROXY != null ? Number(env.TRUST_PROXY) : 2,
        // Per-actor limits (server/http/actor-limits.js, roadmap WS-R task 4): the API reads one caller may
        // make per minute and per hour. Writes set tighter numbers there.
        limits: {
            minute: Math.max(1, int(env.BLOG_LIMITS_MINUTE, 120)),
            hour: Math.max(1, int(env.BLOG_LIMITS_HOUR, 3000)),
        },

        // PostgreSQL (ADR-035): DATABASE_URL serves (PgBouncer), DATABASE_DIRECT_URL migrates (owner role).
        // Non-production without DATABASE_URL: the embedded PGlite database in data/pglite
        // (BLOG_PGLITE_DIR, tests: an isolated directory of their own).
        db: { url: env.DATABASE_URL || '', directUrl: env.DATABASE_DIRECT_URL || '', pgliteDir: env.BLOG_PGLITE_DIR || '' },
        valkey: { url: env.VALKEY_URL || '', prefix: env.VALKEY_PREFIX || 'ov:blog:' },

        // OpenVibe.Network: SSO (OAuth2 authorization server), JWKS, client-credentials tokens.
        networkUrl: trim(env.OV_NETWORK_URL || 'https://openvibe.network'),
        networkInternalUrl: trim(env.OV_NETWORK_INTERNAL_URL || 'http://127.0.0.1:4000'),
        // The network changelog and its patch notes (server/changelog.js).
        changelog: {
            enabled: env.CHANGELOG !== 'off',
            networkUrl: trim(env.OV_NETWORK_INTERNAL_URL || 'http://127.0.0.1:4000'),
            githubToken: env.CHANGELOG_GITHUB_TOKEN || '',
            // OpenVibe.Git's mirror answers a compare when GitHub refuses (its rate limit); 'off' turns it off.
            forgeUrl: env.CHANGELOG_FORGE_URL === 'off' ? '' : trim(env.CHANGELOG_FORGE_URL || 'https://git.openvibe.codes'),
            blogHandle: String(env.CHANGELOG_BLOG || 'openvibe').toLowerCase(),
            batchSize: Math.max(5, parseInt(env.CHANGELOG_BATCH_SIZE, 10) || 40),
            majorLines: Math.max(50, parseInt(env.CHANGELOG_MAJOR_LINES, 10) || 800),
            quietMs: Math.max(0, parseInt(env.CHANGELOG_QUIET_MS, 10) || 30 * 60 * 1000),
            maxAgeMs: Math.max(0, parseInt(env.CHANGELOG_MAX_AGE_MS, 10) || 7 * 24 * 3600 * 1000),
            minGapMs: Math.max(0, parseInt(env.CHANGELOG_MIN_GAP_MS, 10) || 6 * 3600 * 1000),
            intervalMs: Math.max(60 * 1000, parseInt(env.CHANGELOG_INTERVAL_MS, 10) || 5 * 60 * 1000),
            history: Math.max(0, Math.min(100, parseInt(env.CHANGELOG_HISTORY ?? '60', 10) || 0)),
            firstDelayMs: 60 * 1000,
            since: env.CHANGELOG_SINCE && !Number.isNaN(Date.parse(env.CHANGELOG_SINCE)) ? new Date(env.CHANGELOG_SINCE).toISOString() : null,
            // blog.changelog.tag: on when OV_AI_INTERNAL_URL and the service secret are set; off leaves
            // entries untagged for the backfill (the deterministic plain words are still stored).
            tag: env.CHANGELOG_AI_TAG !== 'off',
        },
        // Patch notes v2 (server/patch-notes/): how many workstreams get an H2, and how many published posts the AI
        // prompt gets as voice samples. CHANGELOG_AI_DRAFT=off leaves the changes pending for a writer.
        patchNotes: {
            maxStories: Math.max(2, Math.min(8, int(env.BLOG_PATCH_NOTES_STORIES, 6))),
            samples: Math.max(0, Math.min(4, int(env.BLOG_PATCH_NOTES_SAMPLES, 2))),
            ai: env.CHANGELOG_AI_DRAFT !== 'off',
            // 2026-11-28 (the owner: updates should show up as posts people read): a finished day's draft that passes
            // every check but a person's approval is approved by OpenVibe's AI editor (labelled as such, never as a
            // person) and published. Off unless BLOG_AUTO_PUBLISH=on; a person can still edit or unpublish it.
            autoPublish: env.BLOG_AUTO_PUBLISH === 'on',
            autoPublishDays: Math.max(1, Math.min(60, int(env.BLOG_AUTO_PUBLISH_DAYS, 3))),
        },
        // OpenVibe.AI for "Draft with AI" (server/domain/ai-drafts.js); empty = the button is not offered.
        devblog: { enabled: env.BLOG_DEVBLOG_ENABLED === 'on', sites: JSON.parse(env.BLOG_DEVBLOG_SITES || '{}') },
        aiUrl: trim(env.OV_AI_INTERNAL_URL || ''),
        // A post's cover drawn by OpenVibe.AI with its screenshot framed on it (12-11, server/covers.js); BLOG_COVERS=0 turns it off.
        covers: env.BLOG_COVERS !== '0',
        // OpenVibe.Sources (sources.item.read): the items the AI desks write their digests from (server/desks/).
        sources: { internalUrl: trim(env.OV_SOURCES_INTERNAL_URL || ''), timeoutMs: int(env.BLOG_SOURCES_TIMEOUT_MS, 10000) },
        // OpenVibe.Food's recipe library feed (/recipes/library.json, public): the budget-recipes desk. Empty = off.
        food: { url: trim(env.OV_FOOD_URL || ''), timeoutMs: int(env.BLOG_FOOD_TIMEOUT_MS, 10000) },
        // The AI desks (server/desks/desks.js): pull, write and prune every intervalMs where the worker runs. Off with
        // BLOG_DESKS=off; the digests also need OV_SOURCES_INTERNAL_URL, every desk needs OV_AI_INTERNAL_URL.
        desks: { enabled: env.BLOG_DESKS !== 'off', intervalMs: Math.max(60_000, int(env.BLOG_DESKS_INTERVAL_MS, 15 * 60_000)) },

        // IndexNow (openvibe-shared/indexnow): a key makes search engines recrawl a page the moment
        // it appears, changes or leaves the index (the key file is served at /<key>.txt). Unset →
        // off: no key file, nothing sent. Tests and drills never set it.
        indexnow: { key: String(env.INDEXNOW_KEY || '').trim() },
        // Request analytics (openvibe-sdk/analytics forService): Blog's requests counted at Network's ingest. Off unless
        // ANALYTICS_INGEST_URL is set, and off in a restore drill (BLOG_DRILL=1); a missing visitor key or credential is
        // one log line, never a failed boot.
        analytics: {
            ingestUrl: trim(env.ANALYTICS_INGEST_URL || ''), visitorKey: String(env.ANALYTICS_VISITOR_KEY || ''),
            drill: /^(1|true|yes|on)$/i.test(String(env.BLOG_DRILL || '').trim()),
        },
        oauth: {
            clientId: env.OV_OAUTH_CLIENT_ID || 'blog',
            clientSecret: env.OV_OAUTH_CLIENT_SECRET || '',
            redirectUri: env.OV_OAUTH_REDIRECT_URI || `${baseUrl}/auth/callback`,
            scope: 'profile theme',
        },
        cookies: { secure: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : isProduction },
        // Signs the per-session form token (CSRF). Unset: a random per-process key (forms opened
        // before a restart must be re-submitted).
        formSecret: env.BLOG_FORM_SECRET || '',

        // The official blog (served at /). Its owners are Network subjects (usr_…); Network
        // admins may also edit it (staff).
        official: {
            handle: 'openvibe',
            title: env.BLOG_OFFICIAL_TITLE || 'The OpenVibe blog',
            description: env.BLOG_OFFICIAL_DESCRIPTION || 'News and release notes from the OpenVibe network.',
            owners: list(env.BLOG_OFFICIAL_OWNERS),
        },

        // OpenVibe.Media: attachments are Media object ids; bytes are served by Media.
        media: {
            publicUrl: trim(env.OV_MEDIA_URL || 'https://openvibe.media'),
            internalUrl: trim(env.OV_MEDIA_INTERNAL_URL || 'http://127.0.0.1:4100'),
            // The Media tenant (namespace) Blog's objects live in; media.object.read is granted for it.
            app: env.BLOG_MEDIA_APP || 'blog',
            verifyIntervalMs: int(env.BLOG_MEDIA_VERIFY_INTERVAL_MS, 10 * 60 * 1000),
        },

        // OpenVibe.Community: comment threads (referenced by id, never copied).
        community: {
            publicUrl: trim(env.OV_COMMUNITY_URL || 'https://openvibe.community'),
            internalUrl: trim(env.OV_COMMUNITY_INTERNAL_URL || 'http://127.0.0.1:4200'),
        },

        // OpenVibe.Events: the outbox relay runs only when EVENTS_URL and the client secret are set.
        events: {
            url: trim(env.EVENTS_URL || ''),
            intervalMs: int(env.EVENTS_RELAY_INTERVAL_MS, 2000),
            // OpenVibe.Events → Blog (ADR-033 account export and deletion, server/domain/account-data.js): the secret(s)
            // that sign a delivery to POST /internal/events (comma-separated for rotation, 32+ characters each). Unset:
            // the route answers 503 and no subscription is created at boot.
            secrets: String(env.BLOG_EVENTS_SECRET || '').split(',').map((x) => x.trim()).filter(Boolean),
        },

        // AI at work (item 172, server/domain/ai-activity.js): the anonymous internal ai.activity event for a post
        // that first becomes public AI work. Off unless BLOG_AI_ACTIVITY=on: until Events grants Blog the declared
        // ai.activity type (Events#523), Events refuses it for good (403) and the post's one count is lost, so nothing
        // is queued or receipted while this is off. Turn it on only once that grant is deployed.
        aiActivity: { enabled: env.BLOG_AI_ACTIVITY === 'on' },

        // Scheduled publication worker.
        worker: {
            enabled: env.BLOG_WORKER !== 'off',
            intervalMs: int(env.BLOG_SCHEDULE_INTERVAL_MS, 15000),
            id: env.BLOG_WORKER_ID || `blog-${process.pid}`,
        },

        // Entitlement checks for members-only posts. 'vip' (the default when Blog has a client secret):
        // OpenVibe.VIP decides (policies/evaluate with the blog owner as owner and the product's default
        // gate { member, blog:gated_post }), through a cache. 'none' (the default without a secret):
        // nobody outside the blog's members and staff reads a members-only post. Both fail closed.
        entitlements: { provider: env.BLOG_ENTITLEMENTS_PROVIDER || (env.OV_OAUTH_CLIENT_SECRET ? 'vip' : 'none') },

        // OpenVibe.VIP: the service Blog asks (loopback) and the public site readers join on. A cached
        // "yes" lives BLOG_VIP_CACHE_TTL_MS at most — the bound on how long Blog keeps admitting a
        // reader after VIP stops (README, "Members-only posts").
        vip: {
            internalUrl: trim(env.OV_VIP_INTERNAL_URL || 'http://127.0.0.1:4620'),
            publicUrl: trim(env.OV_VIP_URL || 'https://openvibe.vip'),
            timeoutMs: int(env.BLOG_VIP_TIMEOUT_MS, 2000),
            ttlMs: int(env.BLOG_VIP_CACHE_TTL_MS, 30_000),
            denyTtlMs: int(env.BLOG_VIP_CACHE_DENY_TTL_MS, 10_000),
            unavailableTtlMs: int(env.BLOG_VIP_CACHE_UNAVAILABLE_TTL_MS, 2_000),
        },

        // Browser origins that may call /api/v1 with a Bearer Network JWT (no cookies cross origins).
        apiCorsOrigins: list(env.API_CORS_ORIGINS || 'https://openvibe.network,https://openvibe.live,https://openvibe.community,https://openvibe.media'),
    };
}

module.exports = { load };
