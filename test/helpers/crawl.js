'use strict';
/**
 * Blog's wiring for the shared route walker (openvibe-sdk/testing crawlRoutes, SDK 0.238.0). The walker
 * lists every route of an Express app, fills the parameters from fixtures, asks every route as every
 * identity and names any planted secret an answer carries. What the Blog gives it is here:
 *
 *   - its app: the booted app's own router stack, plus UNSEEN (the routes the app answers from a
 *     middleware, so its router stack does not show them), plus the caller's `extra` GET paths;
 *   - one client address per request (TRUST_PROXY is on in tests), so the per-address limits in
 *     server/app.js are not what is read;
 *   - its forms: a string body is the form a page sends (application/x-www-form-urlencoded).
 *
 * The inventory routes below are never run: the walker reads them for paths, and every request goes to
 * the Blog app itself. test/security-crawl.test.js checks that each one is really served.
 */
const express = require('express');
const { crawlRoutes } = require('openvibe-sdk/testing');

/** The routes Blog's router stack does not show, with the parameters the fixtures fill. */
const UNSEEN = {
    get: [
        // The share API (openvibe-sdk/share), mounted behind a path test (server/app.js).
        '/api/v1/shared-with-me', '/api/v1/share/people?name=:handle', '/api/v1/post/:id/share', '/api/v1/post/:id/share/requests',
        // The agent and MCP discovery documents and the Markdown twins (openvibe-shared/agent-layer).
        '/.well-known/agent.json', '/.well-known/mcp.json', '/.well-known/mcp',
        '/index.md', '/@:handle.md', '/@:handle/:slug.md',
        // The short link: a RegExp route, which the walker asks with a made-up sample, not a real link.
        '/:short',
    ],
    write: [
        ['put', '/api/v1/post/:id/share'],
        ['post', '/api/v1/post/:id/share/requests'],
        ['post', '/api/v1/post/:id/share/requests/:requestId/dismiss'],
        ['post', '/api/v1/post/:id/share/transfer'],
        ['post', '/api/v1/post/:id/share/transfer/accept'],
        ['post', '/api/v1/post/:id/share/transfer/decline'],
        ['post', '/api/v1/post/:id/share/transfer/cancel'],
    ],
};

let seq = 0;
/** A fresh client address for each request. */
function nextAddress() { seq++; return `10.${(seq >> 16) & 255}.${(seq >> 8) & 255}.${seq & 255}`; }

function inventory(get, write = []) {
    const router = express.Router();
    const never = (_req, _res, next) => next();
    for (const p of get) router.get(p, never);
    for (const [method, p] of write) router[method](p, never);
    return router.stack;
}

/** The request as the Blog's clients send it, then the Blog app itself. */
function handler(app) {
    return (req, res) => {
        req.headers['x-forwarded-for'] = nextAddress();
        if (String(req.headers['content-type'] || '').startsWith('text/plain')) req.headers['content-type'] = 'application/x-www-form-urlencoded';
        app(req, res);
    };
}

/**
 * Walk the booted Blog (t from test/helpers/boot.js) with crawlRoutes. `extra` adds GET paths to the
 * walk; `only` walks just those GET paths instead of the whole app. Write requests carry the Blog's own
 * origin (config.baseUrl), as a browser on the site does. Other options go to crawlRoutes as they are.
 */
function walk(t, { extra = [], only = null, writes, ...options } = {}) {
    const target = only
        ? { stack: inventory(only), handle: handler(t.app) }
        : { _router: t.app._router, stack: inventory([...UNSEEN.get, ...extra], UNSEEN.write), handle: handler(t.app) };
    const write = writes === false ? false : { origin: t.ctx.config.baseUrl, ...(writes && typeof writes === 'object' ? writes : {}) };
    return crawlRoutes(target, { ...options, writes: only ? false : write });
}

/** A signed-in person, with the session cookie the Blog reads. */
function person(t, user) { return { cookie: `ov_token=${t.network.userToken(user)}` }; }

/**
 * The cells that did not get a full answer. CONNECT is left out: Express lists it for app.all('/mcp'),
 * but a Node server hands CONNECT to its 'connect' event and never to the app, so no site can answer it.
 */
function unanswered(report) {
    return report.cells.filter((c) => c.outcome !== 'answered' && c.method !== 'CONNECT')
        .map((c) => `${c.identity} ${c.method} ${c.path}: ${c.outcome} ${c.error || ''}`.trim());
}

/** Where a planted secret was found: "<identity> <method> <path> <status>: <names>". */
function leaks(report) {
    return report.cells.filter((c) => c.leaks.length).map((c) => `${c.identity} ${c.method} ${c.path} ${c.status}: ${c.leaks.join(', ')}`);
}

/**
 * The paths the walk asked that the route itself does not match. The walker puts a fixture value into a
 * `:name(pattern)` parameter as it is and never tests it against the pattern, so a value outside it
 * (a post id for `:action(edit|delete)`) is a path no handler serves: the app's not-found answer, read
 * and counted as answered. Each such route is matched here the way Express matches it.
 */
function offRoute(report) {
    const out = [];
    for (const r of report.routes) {
        if (!/:[A-Za-z0-9_]+\(/.test(r.path)) continue;
        const router = express.Router();
        router.all(r.path, () => {});
        const layer = router.stack[0];
        for (const p of r.paths) if (!layer.match(p.split('?')[0])) out.push(`${r.method} ${p} (route ${r.path})`);
    }
    return out;
}

module.exports = { UNSEEN, walk, person, unanswered, leaks, offRoute, nextAddress };
