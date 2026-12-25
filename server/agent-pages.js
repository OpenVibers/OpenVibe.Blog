'use strict';
// The Markdown twins of openvibe.blog's public pages (openvibe-shared/agent-layer): the front page, a
// blog's index and its published posts. A twin is the page's own render: the public router answers the
// request in-process, signed out (no session cookie, no Authorization), so a twin cannot drift from the
// page a browser gets and never carries a signed-in person's edit controls or private cache.
//
// A draft, a private post, a restricted post the anonymous reader may not see and a missing page answers
// 404 (domain/access.js canReadPost) and has no twin, so a draft's twin never answers.
//
// A twin keeps its page's cache policy (twinGate below): a page that is `private, no-store` (an unlisted
// post) has a twin that is `private, no-store` too, with the page's X-Robots-Tag, and a twin chosen by
// Accept alone is never publicly cacheable (shared caches do not key on Accept). A page that answers with a
// redirect (a mixed-case or renamed address) moves its twin with the redirect's own policy; only what the
// anonymous reader may read is ever redirected, since the page is read signed out.
//
// A path that names its own representation (`…/slug.json`, encoded or not, any case) is that
// representation, never a page: `.json.md` and `.json?format=markdown` are 404, and a reader who prefers
// Markdown by Accept gets the representation's own answer.
const { AsyncLocalStorage } = require('node:async_hooks');
const { twinUrl, saysNoAi } = require('openvibe-shared/agent-layer');
const cache = require('openvibe-shared/cache-policy');

const TWIN_PATH_RE = /^\/(?:@[^/]+(?:\/[^/]+)?)?$/;
const REPRESENTATION_RE = /\.json$/i;

/** A request as an anonymous browser makes it: no session, no cookies, no Authorization header. */
function anonymousRequest(url, path, query, host) {
    return {
        method: 'GET', url, originalUrl: url, path, params: {}, query,
        headers: { accept: 'text/html', host }, cookies: {}, body: undefined, protocol: 'https', secure: true,
        ip: '127.0.0.1', ips: ['127.0.0.1'], hostname: host,
        get(name) { return this.headers[String(name || '').toLowerCase()] || ''; },
        accepts(types) {
            if (!Array.isArray(types)) return 'text/html';
            return types.some((t) => t === 'html' || t === 'text/html') ? 'html' : false;
        },
        is() { return false; },
    };
}

/** A response that keeps what the page wrote, so the twin can be built from it. */
function captureResponse() {
    return {
        statusCode: 200, headers: {}, body: null, headersSent: false,
        status(code) { this.statusCode = code; return this; },
        set(name, value) { this.headers[String(name)] = value; return this; },
        setHeader(name, value) { this.headers[String(name)] = value; return this; },
        getHeader(name) { return this.headers[String(name)]; },
        get(name) { return this.headers[String(name)]; },
        removeHeader(name) { delete this.headers[String(name)]; },
        vary(field) {
            const prev = this.headers.Vary ? String(this.headers.Vary).split(',').map((s) => s.trim()) : [];
            for (const f of String(field || '').split(',').map((s) => s.trim()).filter(Boolean)) {
                if (!prev.some((p) => p.toLowerCase() === f.toLowerCase())) prev.push(f);
            }
            this.headers.Vary = prev.join(', ');
            return this;
        },
        type(value) { this.headers['Content-Type'] = value === 'html' ? 'text/html; charset=utf-8' : String(value); return this; },
        location(url) { this.headers.Location = url; return this; },
        send(body) { this.body = body; this.headersSent = true; return this; },
        json(body) { this.body = JSON.stringify(body); this.headersSent = true; return this; },
        redirect(code, url) { this.statusCode = code; this.headers.Location = url; this.body = ''; this.headersSent = true; return this; },
        end(body) { if (body !== undefined) this.body = body; this.headersSent = true; return this; },
        cookie() { return this; }, clearCookie() { return this; },
    };
}

/** Header `name` of a captured page, whatever case the route set it in. */
function headerOf(page, name) {
    const key = Object.keys(page.headers).find((k) => k.toLowerCase() === name.toLowerCase());
    return key ? page.headers[key] : undefined;
}

/** A policy one URL may keep for two answers (Accept): never `public`, never longer than the page's own. */
function privately(policy) {
    if (/\b(?:private|no-store)\b/i.test(policy)) return policy;
    return /\bpublic\b/i.test(policy) ? policy.replace(/\bpublic\b/i, 'private') : `private, ${policy}`;
}

/** The page's own cache policy on its twin (a redirect or a body): Cache-Control, Vary and X-Robots-Tag. */
function keepPolicy(res, page, named) {
    const policy = String(headerOf(page, 'Cache-Control') || cache.htmlHeaders({ private: true }));
    res.setHeader('Cache-Control', named ? policy : privately(policy));
    const vary = String(res.getHeader('Vary') || '').split(/,\s*/).concat(String(headerOf(page, 'Vary') || '').split(/,\s*/), 'Accept').filter(Boolean);
    res.setHeader('Vary', [...new Map(vary.map((f) => [f.toLowerCase(), f])).values()].join(', '));
    const robots = headerOf(page, 'X-Robots-Tag');
    if (robots) res.setHeader('X-Robots-Tag', robots);
}

/** What the request asks a twin of, read as openvibe-shared/agent-layer reads it. */
function twinRequestOf(req) {
    const url = new URL(req.url || '/', 'https://agent.invalid');
    const named = url.pathname.endsWith('.md') || url.searchParams.get('format') === 'markdown';
    let path = url.pathname;
    if (path === '/index.md') path = '/';
    else if (path.endsWith('.md')) path = path.slice(0, -3);
    url.searchParams.delete('format');
    return { named, path, query: url.searchParams };
}

function decodedPath(path) {
    try { return decodeURIComponent(path); } catch { return path; }
}

function createAgentPages({ router, host }) {
    // The page the gate already read for this request, so the twin is made from it and not read twice.
    const current = new AsyncLocalStorage();
    const keyOf = (path, query) => `${path}?${query ? query.toString() : ''}`;

    /** The public page at `path` as an anonymous browser gets it: { status, headers, body }, or null when it has no twin. */
    async function capturePublicPage(path, { query } = {}) {
        const p = String(path || '/').replace(/\/+$/, '') || '/';
        if (!TWIN_PATH_RE.test(p) || REPRESENTATION_RE.test(decodedPath(p))) return null;
        const search = query ? query.toString() : '';
        const url = search ? `${p}?${search}` : p;
        const req = anonymousRequest(url, p, Object.fromEntries(new URLSearchParams(search)), host);
        const res = captureResponse();
        await new Promise((resolve) => {
            let settled = false;
            const finish = () => { if (!settled) { settled = true; resolve(); } };
            const send = res.send.bind(res);
            res.send = (body) => { send(body); finish(); return res; };
            const redirect = res.redirect.bind(res);
            res.redirect = (code, location) => { redirect(code, location); finish(); return res; };
            try { router(req, res, () => finish()); } catch { finish(); }
            const timer = setTimeout(finish, 10000);
            if (timer.unref) timer.unref();
        });
        return { status: res.statusCode, headers: res.headers, body: res.body };
    }

    async function renderPublicPage(path, { query } = {}) {
        const slot = current.getStore();
        const page = slot && slot.key === keyOf(path, query) ? slot.page : await capturePublicPage(path, { query });
        // A page the anonymous reader may not see (a draft, a private or members-only post) has no twin.
        if (!page || page.status !== 200 || page.body == null) return null;
        const html = Buffer.isBuffer(page.body) ? page.body.toString('utf8') : String(page.body);
        if (!/^text\/html/i.test(String(headerOf(page, 'Content-Type') || ''))) return null;
        // A page whose person said no to AI training (http/public.js send) has a twin that says no: ai-train=no.
        return saysNoAi(html, headerOf(page, 'X-Robots-Tag')) ? { html, train: false } : { html };
    }

    /**
     * Express middleware for every Markdown request (.md, ?format=markdown, Accept: text/markdown) in front of
     * `agentRouter` (openvibe-shared/agent-layer.mount with renderPublicPage): the page's policy on its twin.
     */
    function twinGate(agentRouter) {
        return (req, res, next) => {
            if (req.method !== 'GET' && req.method !== 'HEAD') return agentRouter(req, res, next);
            const { named, path, query } = twinRequestOf(req);
            if (REPRESENTATION_RE.test(decodedPath(path))) {
                if (!named) return next();
                res.status(404).set('Cache-Control', cache.htmlHeaders({ private: true })).type('text/markdown; charset=utf-8');
                return res.end(req.method === 'HEAD' ? undefined : '# Not found\n');
            }
            Promise.resolve().then(async () => {
                const page = await capturePublicPage(path, { query });
                const location = page && page.status >= 300 && page.status < 400 ? String(headerOf(page, 'Location') || '') : '';
                if (location.startsWith('/') && !location.startsWith('//')) {
                    // A moved page moves its twin (the address agent-layer would give it), with the move's own policy.
                    const to = new URL(location, 'https://agent.invalid');
                    res.statusCode = page.status;
                    res.setHeader('Location', /\.[a-z0-9]{2,5}$/i.test(to.pathname) ? to.pathname + to.search : twinUrl(to.pathname + to.search));
                    keepPolicy(res, page, named);
                    return res.end();
                }
                const writeHead = res.writeHead;
                res.writeHead = function twinPolicy(status, ...rest) {
                    const code = typeof status === 'number' ? status : res.statusCode;
                    if (code >= 300 && !res.getHeader('Cache-Control')) {
                        // A redirect agent-layer read from the site itself (a short link) answers no-store, and so does its twin;
                        // so does a twin that is not there (404/410, as the page's own refusal is).
                        res.setHeader('Cache-Control', cache.htmlHeaders({ private: true }));
                        res.vary('Accept');
                    } else if (page && page.status === 200 && res.getHeader('X-Markdown-Tokens') != null) {
                        keepPolicy(res, page, named);
                    }
                    return writeHead.call(this, status, ...rest);
                };
                current.run({ key: keyOf(path, query), page }, () => agentRouter(req, res, next));
            }).catch(next);
        };
    }

    return { renderPublicPage, capturePublicPage, twinGate };
}

module.exports = { createAgentPages, TWIN_PATH_RE, REPRESENTATION_RE };
