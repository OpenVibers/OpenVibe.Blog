'use strict';
/**
 * The crawler behind the security suites (roadmap WS-R task 5): lists every route of the booted
 * Blog app (walking Express's router stack, so a route added later is crawled without anyone
 * listing it), fills route parameters with seeded values, and GETs each path as several people,
 * reporting any response whose body or headers carry a value that person must never see.
 * Not a test itself (no .test.js); used with test/helpers/boot.js.
 */

/** The path an Express 4 layer is mounted at ('' for app-level middleware), or null when it is a pattern. */
function mountPath(layer) {
    if (!layer.regexp || layer.regexp.fast_slash) return '';
    let src = layer.regexp.source.replace(/^\^/, '').replace(/\\\/\?\(\?=\\\/\|\$\)$/i, '').replace(/\/\?\(\?=\/\|\$\)$/i, '');
    let i = 0;
    src = src.replace(/\(\?:\(\[\^\\\/\]\+\?\)\)/g, () => `:${(layer.keys[i++] || {}).name || 'param'}`);
    src = src.replace(/\\\//g, '/').replace(/\\\./g, '.').replace(/\\-/g, '-');
    return /[\\^$()|[\]*+?]/.test(src) ? null : src;
}

/**
 * Every route of the booted Blog's Express app (t.app): [{ path, methods }].
 * A layer is a route when Express says so; a layer with a router behind it is walked into; anything
 * else is middleware, and middleware answers no path of its own: the rate limiter in front of /api/v1,
 * the static handler in front of /shared and the app's own not-found answer a mount path the app never
 * serves, so counting them as routes counts a fallback as coverage. The routes that middleware hides
 * are written by hand: HIDDEN below.
 */
function listRoutes(app) {
    if (!app || !app._router) throw new Error('no Express app');
    const out = [];
    const walk = (stack, prefix) => {
        for (const layer of stack) {
            if (layer.route) {
                const methods = Object.keys(layer.route.methods).filter((m) => layer.route.methods[m]);
                for (const p of [].concat(layer.route.path)) if (typeof p === 'string') out.push({ path: prefix + p, methods });
            } else if (layer.handle && Array.isArray(layer.handle.stack)) {
                const mp = mountPath(layer);
                if (mp !== null) walk(layer.handle.stack, prefix + mp);
            }
            // A layer that is neither a route nor a router is middleware: it answers no path of its
            // own, so asking its mount path would ask a path the app never serves.
        }
    };
    walk(app._router.stack, '');
    const seen = new Set();
    return out.filter((r) => { const k = `${r.methods.join(',')} ${r.path}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

/**
 * Concrete paths for a template: candidate i of every parameter, for each i (no cross product).
 * A parameter's own '?' is kept (a page may be asked as Markdown with ?format=markdown); the
 * parameter's constraint is dropped, because a path is asked, not a pattern.
 */
function expand(template, values) {
    const names = [];
    const t = `/${template.replace(/^\/+/, '')}`.replace(/\*/g, 'x').replace(/:([A-Za-z0-9_]+)(\?)?(\([^)]*\))?/g, (m, n, q) => { names.push(n); return `:${n}${q || ''}`; });
    if (!names.length) return [t];
    const lists = names.map((n) => values(n));
    const width = Math.max(...lists.map((l) => l.length));
    const paths = new Set();
    for (let i = 0; i < width; i++) {
        let j = 0;
        paths.add(t.replace(/:([A-Za-z0-9_]+)/g, () => { const l = lists[j++]; return encodeURIComponent(String(l[Math.min(i, l.length - 1)])); }));
    }
    return [...paths];
}

/**
 * The routes the router-stack walk cannot see, written by hand. A count that cannot see them is not
 * coverage, so the crawler's own path lists carry them and the suites count the walk plus this list.
 *
 *   - The share API (openvibe-sdk/share): the app mounts it behind a path test, so no route is
 *     registered for it in the router stack at all.
 *   - The agent and MCP discovery documents: the app answers them from a middleware that hands the
 *     request to another router, so no route is registered for them either.
 *   - The Markdown twins of the public pages, and the pages asked as Markdown with the query: the
 *     agent layer answers them from a middleware, and the twin of a page is not a route of its own.
 *   - The short link: a pattern route, so Express keeps it as a RegExp and the walk skips it.
 */
const HIDDEN = {
    get: [
        // The share API, mounted behind a path test (server/app.js).
        '/api/v1/shared-with-me',
        '/api/v1/share/people?name=:handle',
        '/api/v1/post/:id/share',
        '/api/v1/post/:id/share/requests',
        // The agent and MCP discovery documents (openvibe-shared/agent-layer).
        '/.well-known/agent.json',
        '/.well-known/mcp.json',
        '/.well-known/mcp',
        // The Markdown twins of the public pages, and the pages asked as Markdown with the query.
        '/index.md',
        '/?format=markdown',
        '/@:handle.md',
        '/@:handle/:slug.md',
        '/@:handle?format=markdown',
        '/@:handle/:slug?format=markdown',
        // The short link: a pattern route (server/app.js).
        '/:short',
    ],
    write: [
        { method: 'put', path: '/api/v1/post/:id/share' },
        { method: 'post', path: '/api/v1/post/:id/share/requests' },
        { method: 'post', path: '/api/v1/post/:id/share/requests/:requestId/dismiss' },
        { method: 'post', path: '/api/v1/post/:id/share/transfer' },
        { method: 'post', path: '/api/v1/post/:id/share/transfer/accept' },
        { method: 'post', path: '/api/v1/post/:id/share/transfer/decline' },
        { method: 'post', path: '/api/v1/post/:id/share/transfer/cancel' },
    ],
};

/** The hand-written routes as concrete paths: { get: [...], write: [{ method, path }] }. */
function hiddenPaths(values) {
    const get = [];
    for (const t of HIDDEN.get) for (const p of expand(t, values)) get.push(p);
    const write = [];
    for (const r of HIDDEN.write) for (const p of expand(r.path, values)) write.push({ method: r.method, path: p });
    return { get, write };
}

/** Every GET path: each GET route expanded, also with `query` appended, plus the hand-written ones and `extra`. */
function getPaths(app, values, { query = '', extra = [], hidden = true } = {}) {
    const paths = new Set();
    for (const r of listRoutes(app)) {
        if (!r.methods.includes('get') && !r.methods.includes('_all')) continue;
        for (const p of expand(r.path, values)) {
            paths.add(p);
            if (query && !p.includes('?')) paths.add(`${p}?${query}`);
        }
    }
    if (hidden) for (const p of hiddenPaths(values).get) paths.add(p);
    for (const p of extra) paths.add(p);
    return [...paths];
}

/**
 * How a person is asked: an object signs in with the session cookie, a string is the bearer token the
 * request carries (the helper's own `bearer` input - asking a string as a person signed it in with a
 * cookie instead, so an app or a service was never really the identity it claimed to be).
 */
function identity(as) {
    if (!as) return {};
    return typeof as === 'string' ? { bearer: as } : { as };
}

/** Which of `needles` ({ label: value }) a response carries: [{ label, where }]. */
function leaks(res, needles) {
    const found = [];
    const headerText = [...(res.headers && typeof res.headers.entries === 'function' ? res.headers.entries() : Object.entries(res.headers || {}))].map(([k, v]) => `${k}: ${v}`).join('\n');
    for (const [label, value] of Object.entries(needles)) {
        if (!value) continue;
        if (res.text && res.text.includes(value)) found.push({ label, where: 'body' });
        if (headerText.includes(value)) found.push({ label, where: 'headers' });
    }
    return found;
}

/** A fresh client address per request (TRUST_PROXY is on in tests): the per-address rate limits are not what is being read. */
let seq = 0;
function nextAddress() { seq++; return `10.${(seq >> 16) & 255}.${(seq >> 8) & 255}.${seq & 255}`; }

/**
 * The number of requests this repo's crawl asks at a time. The GET crawl asks GET_CONCURRENCY
 * requests at a time (one person at a time), and the write half asks WRITE_CONCURRENCY broken
 * bodies at a time. Both numbers are this repo's own measurement - the PR body of the change that
 * added this file carries the measurement behind them - and test/security-crawl-concurrency.test.js
 * measures the requests really in flight against them, so the claim cannot drift from the code again.
 */
const GET_CONCURRENCY = 6;
const WRITE_CONCURRENCY = 1;

/**
 * GET every path as every person ({ who: user | token | null }) through t.get (a user object signs
 * in with the session cookie, a string is a bearer token). `needlesFor(who)` names what that person
 * must never see. Resolves { found, answered, statuses, outcomes }.
 *
 * Every request is named by how it ended: read (the answer came and could be read), refused (the
 * request never reached the app), timeout (it ran out of time) or unreadable (the answer came but its
 * body could not be read). Only an answer that could be read is coverage.
 */
async function crawl(t, paths, people, needlesFor, { concurrency = GET_CONCURRENCY, headers = {} } = {}) {
    const found = [];
    const statuses = {};
    const hows = {};
    const outcomes = {};
    let answered = 0;
    let asked = 0;
    const missed = [];
    for (const [who, as] of Object.entries(people)) {
        const needles = needlesFor(who);
        const queue = [...paths];
        await Promise.all(Array.from({ length: concurrency }, async () => {
            while (queue.length) {
                const p = queue.shift();
                asked++;
                let r;
                let how = 'read';
                try { r = await t.get(p, { ...identity(as), headers: { ...headers, 'x-forwarded-for': nextAddress() } }); how = r.how || 'read'; } catch (e) { how = (e && e.how) || 'refused'; r = { status: 0, text: '', headers: {} }; missed.push(who + ' GET ' + p); }
                hows[who + ' GET ' + p] = how;
                outcomes[how] = (outcomes[how] || 0) + 1;
                if (how === 'read' && r.status) answered++;
                const cls = r.status ? `${String(r.status)[0]}xx` : 'none';
                statuses[cls] = (statuses[cls] || 0) + 1;
                for (const l of leaks(r, needles)) found.push(`${who}: GET ${p} → ${r.status} carries ${l.label} in its ${l.where}`);
            }
        }));
    }
    return { found, answered, asked, missed, statuses, hows, outcomes };
}

/**
 * Every write route of the app with its parameters filled: [{ method, path }], one per route and path.
 * The routes the walk cannot see (the share API, which is mounted behind a path test) are in the
 * hand-written inventory, so the walker's own list is never the whole list.
 */
function writePaths(app, values, { extra = [], hidden = true } = {}) {
    const out = [];
    for (const route of listRoutes(app)) {
        for (const method of route.methods.filter((m) => ["post", "put", "patch", "delete"].includes(m))) {
            for (const p of expand(route.path, values)) out.push({ method, path: p });
        }
    }
    if (hidden) for (const r of hiddenPaths(values).write) out.push(r);
    for (const e of extra) out.push(typeof e === 'string' ? { method: 'post', path: e } : e);
    return out;
}

/**
 * Every write route with a broken body and with a well-formed one, as every person: the same matrix as
 * the crawl (every write route and path, every person, one address per request) and the same counted
 * requests. The write half was the other way the file reached a secret. A request that never reached the
 * app is counted as asked but not as answered, and the test says every one of them must have been
 * answered - so the outcome of every request is named (read, refused, timeout, unreadable) and counted.
 *
 * The request carries the app's own Origin and the same-site marker a browser sends: without the origin a
 * write is not the request a browser makes, and without the marker the first-party guard refuses it before
 * the route's own authorization is reached (the share API's CSRF guard answers 403 and the route is never
 * asked). The origin is the app's own baseUrl and the crawl refuses to run without it.
 *
 * `bodies` are the bodies the matrix asks, each a { body, contentType } pair. `fixture` is the
 * route-specific fixture of one case ({ who, as, method, path, body, contentType, bi }): a route that
 * reads a form gets the form the page sends, and a case that would change the fixture gets one of its
 * own, so an earlier delete cannot change a later case.
 */
const BROKEN = '{"broken": ';
async function crawlWrites(t, app, values, people, needles, { concurrency = WRITE_CONCURRENCY, bodies = null, origin = null, extra = [], fixture = null, timeoutMs = 0 } = {}) {
    if (!origin) throw new Error('crawlWrites needs the app origin (config.baseUrl): a write without it is not the request a browser makes');
    const wanted = bodies || [{ body: BROKEN, contentType: 'application/json' }];
    const tasks = [];
    for (const { method, path: p } of writePaths(app, values, { extra })) {
        for (const [who, as] of Object.entries(people)) {
            for (const [bi, b] of wanted.entries()) tasks.push({ who, as, method, path: p, body: b.body, contentType: b.contentType || 'application/json', bi });
        }
    }
    const found = [];
    const statuses = {};
    const hows = {};
    const outcomes = { read: 0, refused: 0, timeout: 0, unreadable: 0 };
    let answered = 0;
    let asked = 0;
    const missed = [];
    const queue = [...tasks];
    await Promise.all(Array.from({ length: concurrency }, async () => {
        while (queue.length) {
            const task = queue.shift();
            asked++;
            const key = task.who + " " + task.method + " " + task.path + " #" + (task.bi + 1);
            let one = task;
            if (fixture) one = { ...task, ...(await fixture(task)) };
            let r;
            let how = "read";
            try { r = await t.get(one.path, { method: task.method.toUpperCase(), ...identity(task.as), body: one.body, timeoutMs, headers: { "content-type": one.contentType, origin, "sec-fetch-site": "same-origin", "x-forwarded-for": nextAddress(), ...(one.headers || {}) } }); how = r.how || "read"; } catch (e) { how = (e && e.how) || "refused"; r = { status: 0, text: "", headers: {} }; }
            hows[key] = how;
            outcomes[how] = (outcomes[how] || 0) + 1;
            if (how === "read") answered++;
            else missed.push(key + " (" + how + ")");
            const cls = r.status ? String(r.status)[0] + "xx" : "none";
            statuses[cls] = (statuses[cls] || 0) + 1;
            for (const l of leaks(r, needles)) found.push(task.who + ": " + task.method + " " + task.path + " to " + r.status + " carries " + l.label + " in its " + l.where);
        }
    }));
    return { found, answered, asked, missed, expected: tasks.length, statuses, outcomes, hows };
}
module.exports = { GET_CONCURRENCY, WRITE_CONCURRENCY, BROKEN, writePaths, crawlWrites, listRoutes, mountPath, expand, getPaths, hiddenPaths, HIDDEN, identity, leaks, crawl, nextAddress };
