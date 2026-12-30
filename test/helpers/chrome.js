'use strict';
/**
 * The few things Blog's real-Chrome tests do on top of openvibe-shared/browser-harness: decide whether a browser runs
 * (OV_SKIP_BROWSER=1 skips on purpose, OV_REQUIRE_BROWSER=1 makes a missing Chrome an error, else no Chrome skips), start
 * one that reaches nothing but this machine, act as a person does with real input events over the DevTools protocol
 * (mouse, finger, keys, typing; never a script's element.click()), and answer chosen requests of the page itself.
 *
 * An element is a CSS selector, or { css, text } for the first match whose text contains `text`.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const h = require('openvibe-shared/browser-harness');

/** Exits now when no browser is to run: 0 for a skip, 1 when a browser is required and there is none. */
function needChrome(name) {
    if (process.env.OV_SKIP_BROWSER === '1') { console.log(`${name}: skipped (OV_SKIP_BROWSER=1)`); process.exit(0); }
    if (h.findChrome()) return;
    if (process.env.OV_REQUIRE_BROWSER === '1') { console.error(`${name}: a browser is required (OV_REQUIRE_BROWSER=1) and no Chrome was found (set CHROME_BIN)`); process.exit(1); }
    console.log(`${name}: skipped (no Chrome; set CHROME_BIN)`);
    process.exit(0);
}

/** Headless Chrome in a temporary profile; every host but this machine fails to resolve. close() removes the profile. */
async function start() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-chrome-'));
    const b = await h.launch({ tmpDir, args: ['--no-proxy-server', '--disable-dev-shm-usage', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] });
    const close = b.close;
    b.close = async () => { await close(); fs.rmSync(tmpDir, { recursive: true, force: true }); };
    return b;
}

/** A tab in a fresh context, `as` a signed-in token when given, in the light or dark scheme when given. */
async function open(browser, base, { width = 1280, height = 900, token = null, scheme = null } = {}) {
    const context = await browser.newContext();
    const p = await h.openPage(browser, context, { width, height });
    if (token) await p.send('Network.setCookie', { name: 'ov_token', value: token, url: base, path: '/' });
    if (scheme) await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
    const close = p.close;
    p.close = async () => { await close(); await context.dispose(); };
    return p;
}

/** The page expression for the element (null while it is not there). */
const el = (target) => typeof target === 'string'
    ? `document.querySelector(${JSON.stringify(target)})`
    : `[...document.querySelectorAll(${JSON.stringify(target.css)})].find((e) => e.textContent.includes(${JSON.stringify(target.text)}))`;
const named = (target) => typeof target === 'string' ? target : `${target.css} "${target.text}"`;

// Scrolls the element into view only when some of it is outside the window: scrollIntoView alone also moves an element
// that is in view but inside the page's scroll-padding (the phone app bar's), and a measure would then see the test's
// own scroll as the page moving.
const SHOW = `const show = (e, block) => { const b = e.getBoundingClientRect();
    if (block === 'nearest' && b.top >= 0 && b.left >= 0 && b.bottom <= innerHeight && b.right <= innerWidth) return;
    e.scrollIntoView({ block, inline: 'nearest' }); };`;

/** The element's box in the viewport (CSS pixels), scrolled into view only when it is not in view already. */
async function box(p, target) {
    const r = await p.evaluate(`(() => { ${SHOW} const e = ${el(target)}; if (!e) return null; show(e, 'nearest');
        const b = e.getBoundingClientRect(); return b.width && b.height ? { x: b.left, y: b.top, width: b.width, height: b.height } : null; })()`);
    if (!r) throw new Error(`${named(target)}: not on the page`);
    return r;
}
/**
 * Where a finger or the mouse lands on the element: its middle, once it is in view and nothing else is on top of it
 * there. Something on top (a floating bar at the screen's edge) is scrolled out from under once, by centring the
 * element, as a person would; still covered, it throws, naming what covers it.
 */
async function middle(p, target) {
    const r = await p.evaluate(`(() => { ${SHOW} const e = ${el(target)}; if (!e) return null;
        const name = (n) => n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + (typeof n.className === 'string' && n.className.trim() ? '.' + n.className.trim().split(/\\s+/).join('.') : '');
        const at = (block) => { show(e, block); const b = e.getBoundingClientRect();
            if (!b.width || !b.height) return { hidden: true };
            const x = b.left + b.width / 2, y = b.top + b.height / 2, hit = document.elementFromPoint(x, y);
            const over = hit && !e.contains(hit) ? (hit.closest('[id]') && !hit.closest('[id]').contains(e) ? name(hit.closest('[id]')) : name(hit)) : null;
            return { x, y, over }; };
        const first = at('nearest'); return first.over ? at('center') : first; })()`);
    if (!r) throw new Error(`${named(target)}: not on the page`);
    if (r.hidden) throw new Error(`${named(target)}: not shown`);
    if (r.over) throw new Error(`${named(target)}: covered by ${r.over}`);
    return { x: r.x, y: r.y };
}

const mouseAt = (p, x, y, type) => p.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
/** A mouse click on the element, once it is there. */
async function click(p, target, { timeout = 8000 } = {}) {
    const { x, y } = await h.eventually(() => middle(p, target), { timeout });
    await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
    await mouseAt(p, x, y, 'mousePressed');
    await mouseAt(p, x, y, 'mouseReleased');
}
// Touches carry their own time (seconds), never earlier than the last one on that page: a finger's pace is told to
// Chrome by the events, not by sleeping.
const clocks = new WeakMap();
function touch(p, type, points, afterMs = 16) {
    const at = Math.max(Date.now() / 1000, (clocks.get(p) || 0) + afterMs / 1000);
    clocks.set(p, at);
    return p.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y]) => ({ x, y })), timestamp: at });
}
/** A finger on the element: down, a moment (80 ms), up. */
async function tap(p, target, { timeout = 8000 } = {}) {
    const { x, y } = await h.eventually(() => middle(p, target), { timeout });
    await touch(p, 'touchStart', [[x, y]]);
    await touch(p, 'touchEnd', [], 80);
}
/** A tap on a touch screen, else a click. */
const press = (p, target, { touch: finger = false } = {}) => (finger ? tap : click)(p, target);

const KEYS = { Enter: [13, '\r'], End: [35], Backspace: [8] };
/** One key, down and up, on whatever has the focus. */
async function key(p, name) {
    const [code, text] = KEYS[name];
    await p.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: name, code: name, windowsVirtualKeyCode: code, ...(text ? { text, unmodifiedText: text } : {}) });
    await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: code });
}
/** Text typed where the caret is (input events fire, as from a keyboard's word or a paste). */
const insert = (p, text) => p.send('Input.insertText', { text });
/**
 * Clicks (or with { touch: true } taps) into a field, selects what is in it and types the words over it; '' deletes
 * it with Backspace.
 */
async function type(p, target, text, { touch: finger = false } = {}) {
    await press(p, target, { touch: finger });
    await p.evaluate(`${el(target)}.select()`);
    if (text) await insert(p, text); else await key(p, 'Backspace');
}

/** Waits for the expression to be truthy in the page and answers its value. */
async function until(p, expression, { timeout = 10000, why = expression } = {}) {
    return h.eventually(async () => {
        const v = await p.evaluate(expression);
        if (!v) throw new Error(`never became true: ${why}`);
        return v;
    }, { timeout });
}

/**
 * Answers the page's requests whose path is `pathname` with what answer({ url, networkId }) resolves to: { json }, or
 * { contentType, body }. It may wait before it answers (a request still on the wire). The latest route for a path wins.
 */
function route(p, pathname, answer) {
    if (!p.routes) {
        p.routes = [];
        p.on('Fetch.requestPaused', async ({ requestId, request, networkId }) => {
            const u = new URL(request.url);
            const hit = [...p.routes].reverse().find((r) => r.pathname === u.pathname);
            try {
                if (!hit) { await p.send('Fetch.continueRequest', { requestId }); return; }
                const a = await hit.answer({ url: u, networkId });
                const body = a.json !== undefined ? JSON.stringify(a.json) : a.body;
                const contentType = a.json !== undefined ? 'application/json' : a.contentType;
                await p.send('Fetch.fulfillRequest', { requestId, responseCode: a.status || 200,
                    responseHeaders: [{ name: 'content-type', value: contentType }], body: Buffer.from(body).toString('base64') });
            } catch { await p.send('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(() => {}); } // a closed page cancels it
        });
    }
    p.routes.push({ pathname, answer });
    return p.send('Fetch.enable', { patterns: p.routes.map((r) => ({ urlPattern: `*${r.pathname}*` })) });
}

/** Resolves when the request (its Network id) has finished loading. */
const finished = (p, networkId) => new Promise((resolve) => {
    p.on('Network.loadingFinished', (e) => { if (e.requestId === networkId) resolve(); });
    p.on('Network.loadingFailed', (e) => { if (e.requestId === networkId) resolve(); });
});

module.exports = { needChrome, start, open, box, middle, click, tap, press, key, insert, type, until, route, finished };
