'use strict';

/**
 * Server request analytics (plan-analytics-1219 P1, "a few services first (Network, Blog)"): Blog's requests
 * counted by openvibe-sdk/analytics and delivered to Network's P1 ingest (POST /api/v1/analytics/ingest, the
 * network.analytics.ingest cap), like IndexNow below: env-gated and created once at boot. Unset
 * ANALYTICS_INGEST_URL (tests, drills, not yet turned on) → null and nothing is mounted. Configured but
 * half-set (no 32-byte ANALYTICS_VISITOR_KEY, or no service credentials) → null with one warning, never a
 * half-activated collector silently dropping events: a service must never fail to boot over counting.
 * Visitors key on Blog's validated client address (req.ip under the trust proxy; behind nginx the socket
 * address is the proxy's, shared by everyone), hashed by the SDK — never a raw address. Route labels stay
 * stable: /api/v1 keeps its mount prefix and /docs, /devblog collapse to one label each. The collector
 * itself never throws into a request, hashes visitors with
 * the daily-rotating key (never a raw address) and names no account on its own. Turning it on for real is
 * Claude's step: the ingest grant for Blog's principal in Network's deployment config, then the env here.
 */
const { collect } = require('openvibe-sdk/analytics');
const { serviceAuth } = require('openvibe-contracts');

function createAnalyticsCollector({ config, fetchImpl, log = console, env = process.env } = {}) {
    const ingestUrl = env.ANALYTICS_INGEST_URL || '';
    if (!ingestUrl) return null;
    try {
        const tokens = config.oauth.clientSecret && config.networkInternalUrl
            ? serviceAuth.createTokenClient({
                tokenUrl: `${config.networkInternalUrl}/oauth/token`, clientId: config.oauth.clientId,
                clientSecret: config.oauth.clientSecret, audience: 'openvibe.network',
                scope: 'network.analytics.ingest', fetchImpl,
            })
            : null;
        if (!tokens) {
            log.warn('[Blog] analytics collector off: no service credentials (OV_OAUTH_CLIENT_SECRET / Network internal URL), so collected events could not be sent (set ANALYTICS_INGEST_URL and a 32-byte ANALYTICS_VISITOR_KEY to turn it on)');
            return null;
        }
        let site = 'openvibe.blog';
        try { site = new URL(config.baseUrl).hostname || site; } catch { /* keep the canonical Blog host */ }
        return collect({
            ingestUrl, site, fetch: fetchImpl,
            visitorKey: env.ANALYTICS_VISITOR_KEY,
            // Behind nginx the socket address is the proxy's, shared by every visitor: key visitors by Blog's
            // validated client address (req.ip under the configured trust proxy). The SDK hashes it; no raw
            // address is queued or sent.
            clientIp: (req) => req.ip,
            // Stable bounded route labels: without this the SDK falls back to the matched sub-router template,
            // losing mount prefixes (/api/v1) and keeping alias params (/devblog/:service). Everything else
            // keeps the SDK's matched-template fallback.
            describeRequest: (req) => {
                const path = String(req.originalUrl || req.url || '/').split('?')[0];
                if (path === '/api/v1' || path.startsWith('/api/v1/')) {
                    const sub = typeof req.route?.path === 'string' ? req.route.path : '';
                    return { route: !sub || sub === '/' ? '/api/v1' : sub === '/api/v1' || sub.startsWith('/api/v1/') ? sub : `/api/v1${sub}` };
                }
                if (path === '/docs' || path.startsWith('/docs/')) return { route: '/docs' };
                if (path === '/devblog' || path.startsWith('/devblog/')) return { route: '/devblog' };
                return {};
            },
            getServiceToken: async () => {
                if (!tokens) throw new Error('Blog has no service token (OV_OAUTH_CLIENT_SECRET / Network internal URL), so analytics cannot be sent');
                const headers = await tokens.authHeaders();
                const m = /^Bearer (.+)$/.exec(headers.Authorization || '');
                if (!m) throw new Error('analytics service token unavailable');
                return m[1];
            },
        });
    } catch (e) {
        log.warn(`[Blog] analytics collector off: ${e.message} (set ANALYTICS_INGEST_URL and a 32-byte ANALYTICS_VISITOR_KEY to turn it on)`);
        return null;
    }
}

module.exports = { createAnalyticsCollector };
