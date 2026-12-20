'use strict';
/**
 * Server-side link-graph consumer (plan-link-graph-1218, piece 5): Blog runs the Network term registry over
 * each rendered post before caching, collects the mentions it linked and exposes their JSON-LD. The registry
 * is cached by its version; a failed read keeps the last good matcher and never breaks page rendering.
 */
const OVTerms = require('openvibe-shared/ov-terms');

function createTermsLinker({ config, fetchImpl = globalThis.fetch, now = () => Date.now(), ttlMs = 5 * 60_000, retryMs = 30_000, log = null } = {}) {
    const base = String((config && config.networkUrl) || 'https://openvibe.network').replace(/\/+$/, '');
    const url = `${base}/api/v1/terms`;
    let current = null;
    let fetchedAt = 0;
    let failedAt = 0;
    let pending = null;

    async function refresh() {
        const res = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
        if (!res || !res.ok) throw new Error(`terms registry answered ${res ? res.status : 'nothing'}`);
        const doc = await res.json();
        if (!doc || !Array.isArray(doc.terms)) throw new Error('terms registry answer has no terms list');
        const version = doc.version == null ? '' : String(doc.version);
        const key = version || JSON.stringify(doc.terms);
        if (current && current.key === key) {
            fetchedAt = now();
            return current.matcher;
        }
        const matcher = OVTerms.compile(doc.terms, { version });
        current = { matcher, version, key };
        fetchedAt = now();
        return matcher;
    }

    async function matcher() {
        const at = now();
        if (current && at - fetchedAt < ttlMs) return current.matcher;
        if (failedAt && at - failedAt < retryMs && current) return current.matcher;
        if (failedAt && at - failedAt < retryMs && !current) return null;
        if (!pending) {
            pending = refresh().then((m) => m, (err) => {
                failedAt = now();
                if (log && typeof log.warn === 'function') log.warn(`[terms] ${err && err.message ? err.message : err}`);
                return current ? current.matcher : null;
            }).finally(() => { pending = null; });
        }
        return pending;
    }

    function linkHtml(html, { matcher: compiled = null, self = null, density = 60 } = {}) {
        const m = compiled || (current && current.matcher);
        if (!m) return { html, mentions: [] };
        try {
            return OVTerms.linkHtml(html, { matcher: m, self, density });
        } catch {
            return { html, mentions: [] };
        }
    }

    return { url, matcher, linkHtml, reset() { current = null; fetchedAt = 0; failedAt = 0; pending = null; } };
}

module.exports = { createTermsLinker };
