'use strict';
// A post's exact time on a phone (plan 134): hover shows it on a desktop, but a phone has no hover, so a tap on the date
// shows it beside the date. And the "2 h ago" chip reads at 4.5:1 on its tint in every built-in theme (Bright read 4.2).
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { BUILTIN_THEMES } = require('openvibe-shared/builtin-themes');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', 'public', ...p), 'utf8');

// Just enough DOM for post-time.js: one line of nodes, attributes, closest() and event listeners.
function page(stamps) {
    const line = [];
    const byId = () => null;
    function node(tag, attrs = {}) {
        const el = {
            tag, attrs: { ...attrs }, dataset: {}, title: '', textContent: '',
            classList: { contains: (k) => (el.attrs.class || '').split(' ').includes(k) },
            getAttribute: (k) => (k in el.attrs ? el.attrs[k] : null),
            setAttribute: (k, v) => { el.attrs[k] = String(v); },
            get className() { return el.attrs.class || ''; },
            set className(v) { el.attrs.class = v; },
            get id() { return el.attrs.id || ''; },
            set id(v) { el.attrs.id = v; },
            get nextElementSibling() { return line[line.indexOf(el) + 1] || null; },
            after(other) { line.splice(line.indexOf(el) + 1, 0, other); },
            remove() { line.splice(line.indexOf(el), 1); },
            closest: (sel) => (sel === 'time.ov-ts[role="button"]' && el.tag === 'time' && el.attrs.role === 'button' ? el : null),
        };
        return el;
    }
    for (const iso of stamps) line.push(node('time', { class: 'ov-ts', datetime: iso }));
    const on = {};
    const document = {
        querySelectorAll: () => line.filter((n) => n.tag === 'time'),
        getElementById: (id) => line.find((n) => n.id === id) || byId(),
        createElement: (tag) => node(tag),
        addEventListener: (name, fn) => { on[name] = fn; },
    };
    return { line, on, document };
}

function run(now, stamps) {
    const p = page(stamps);
    const clock = class extends Date { static now() { return now; } };
    const intl = { DateTimeFormat: function (_, opts) { return new Intl.DateTimeFormat('en-US', { ...opts, timeZone: 'UTC' }); } };
    vm.runInContext(read('js', 'post-time.js'), vm.createContext({ window: {}, document: p.document, Date: clock, Intl: intl, setInterval() {} }));
    return p;
}

test('a tap on the date shows the exact time after its age chip, and a second tap hides it', () => {
    const { line, on } = run(Date.parse('2026-12-17T12:00:00Z'), ['2026-12-17T10:05:00.000Z']);
    const stamp = line[0];
    assert.equal(line[1].textContent, '1 h ago');
    assert.equal(stamp.getAttribute('role'), 'button');
    assert.equal(stamp.getAttribute('tabindex'), '0');
    assert.equal(stamp.getAttribute('aria-expanded'), 'false');
    assert.ok(typeof on.click === 'function', 'the page listens for taps');

    on.click({ target: stamp });
    assert.equal(stamp.getAttribute('aria-expanded'), 'true');
    assert.equal(line.length, 3);
    assert.equal(line[2].className, 'ov-ts-exact');
    assert.equal(line[2].id, stamp.getAttribute('aria-controls'));
    assert.equal(line[2].textContent, 'Thursday, December 17, 2026 at 10:05 AM');

    on.click({ target: stamp });
    assert.equal(stamp.getAttribute('aria-expanded'), 'false');
    assert.equal(line.length, 2, 'the exact time is gone again');

    on.click({ target: line[1] });
    assert.equal(line.length, 2, 'a tap on the chip is not a tap on the date');
});

test('Enter and Space work the date from a keyboard', () => {
    const { line, on } = run(Date.parse('2026-12-30T12:00:00Z'), ['2026-12-17T10:05:00.000Z']);
    let stopped = 0;
    const key = (k) => on.keydown({ key: k, target: line[0], preventDefault() { stopped++; } });
    key('Enter');
    assert.equal(line[1].className, 'ov-ts-exact', 'no chip after a week: the exact time follows the date');
    key(' ');
    assert.equal(line.length, 1);
    key('a');
    assert.equal(line.length, 1);
    assert.equal(stopped, 2, 'Space does not scroll the page');
});

test('the date is a 44 px target of its own on a touch screen', () => {
    const css = read('css', 'post-time.css');
    const touch = (css.match(/@media \(pointer: coarse\) \{[\s\S]*?\n\}/g) || []).join('\n');
    assert.match(touch, /\.ov-ts\[role="button"\] \{[^}]*min-height: 44px;/, 'the box itself is 44 px, so its line grows to hold it');
    // A touch area spilling past the box overlapped the next line's date: a tap under "December 18" opened "Updated
    // December 21" (test/post-time-targets-chrome.test.js measures it in Chrome).
    assert.doesNotMatch(css, /\.ov-ts\[role="button"\]::(after|before)/);
    assert.match(css, /\.ov-ts\[role="button"\]:focus-visible \{[^}]*outline:/);
});

test('on the dark devblog hero the date, chip and exact time read at 4.5:1 in every theme, over a light picture too', () => {
    const css = read('css', 'post-time.css');
    const kit = fs.readFileSync(require.resolve('openvibe-shared/devblog.css'), 'utf8');
    const ovdb = Object.fromEntries([.../\.ovdb\{([^}]*)\}/.exec(kit)[1].matchAll(/(--ovdb-[a-z]+):([^;]+)/g)].map((m) => [m[1], m[2].trim()]));
    const rgb = (v) => { const m = /^#([0-9a-f]{6})$/i.exec(v); if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)).concat(1);
        const n = /^rgb\((\d+) (\d+) (\d+) \/ ([.\d]+)\)$/.exec(v); assert.ok(n, v); return [+n[1], +n[2], +n[3], +n[4]]; };
    // var(--ovdb-x, fallback): the kit's value, which is the same in every theme.
    const value = (expr) => { const m = /^var\((--ovdb-[a-z]+), ([^)]+\)?)\)$/.exec(expr.trim()); assert.ok(m, expr); return rgb(ovdb[m[1]] || m[2]); };
    const rules = [...css.matchAll(/((?:\.ovdb [^,{]+,?\s*)+)\{([^}]*)\}/g)].map((m) => ({ sel: m[1].split(',').map((x) => x.trim()), body: m[2] }));
    const decl = (sel, k) => { let out = null; for (const r of rules) if (r.sel.includes(sel)) { const d = new RegExp(`(?:^|;|\\s)${k}:\\s*([^;]+);`).exec(r.body); if (d) out = d[1]; } return out; };
    const over = (top, under) => top.slice(0, 3).map((v, i) => v * top[3] + under[i] * (1 - top[3])).concat(1);
    const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
    const ratio = (x, y) => { const [p, q] = [lum(x), lum(y)].sort((m, n) => n - m); return (p + 0.05) / (q + 0.05); };
    for (const sel of ['.ovdb .ov-ts', '.ovdb .ov-ts-ago', '.ovdb .ov-ts-exact']) {
        const color = decl(sel, 'color'), background = decl(sel, 'background');
        assert.ok(color && background, `${sel} sets its own colour and panel, not the theme's`);
        assert.doesNotMatch(color + background, /--(text|accent|bg)-/, `${sel} uses no theme colour on the hero`);
        for (const ground of [[13, 15, 19, 1], [255, 255, 255, 1]]) {
            const panel = over(value(background), ground);
            const c = ratio(value(color), panel);
            assert.ok(c >= 4.5, `${sel} reads at ${c.toFixed(2)}:1 over rgb(${ground.slice(0, 3)})`);
        }
    }
});

// The chip's colour and tint, worked out from its CSS with each theme's tokens, over each surface it can sit on.
function chipContrast(theme) {
    const css = read('css', 'post-time.css');
    const rule = /\.ov-ts-ago \{([^}]*)\}/.exec(css)[1];
    const decl = (k) => new RegExp(`(?:^|;|\\s)${k}:\\s*([^;]+);`).exec(rule)[1].trim();
    const hex = (h) => { h = h.slice(1); if (h.length === 3) h = [...h].map((c) => c + c).join(''); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); };
    const split = (s) => { let depth = 0; const out = ['']; for (const c of s) { if (c === '(') depth++; if (c === ')') depth--; if (c === ',' && !depth) out.push(''); else out[out.length - 1] += c; } return out.map((x) => x.trim()); };
    function color(expr, under) {
        expr = expr.trim();
        if (expr === 'transparent') return under;
        if (expr.startsWith('#')) return hex(expr);
        const fn = /^([a-z-]+)\(([\s\S]*)\)$/.exec(expr);
        assert.ok(fn, expr);
        const args = split(fn[2]);
        if (fn[1] === 'var') return theme.variables[args[0]] ? hex(theme.variables[args[0]]) : color(args[1], under);
        assert.equal(fn[1], 'color-mix');
        assert.equal(args[0], 'in srgb');
        const pct = /\s(\d+)%$/.exec(args[1]);
        const a = color(pct ? args[1].slice(0, pct.index) : args[1], under);
        const b = color(args[2], under);
        const w = pct ? pct[1] / 100 : 0.5;
        return a.map((v, i) => v * w + b[i] * (1 - w));
    }
    const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
    const ratio = (x, y) => { const [p, q] = [lum(x), lum(y)].sort((m, n) => n - m); return (p + 0.05) / (q + 0.05); };
    return Math.min(...['--bg-primary', '--bg-secondary', '--bg-tertiary', '--bg-card'].filter((k) => theme.variables[k]).map((k) => {
        const surface = hex(theme.variables[k]);
        return ratio(color(decl('color'), surface), color(decl('background'), surface));
    }));
}

test('the age chip reads at 4.5:1 in every built-in theme, Bright too', () => {
    assert.ok(BUILTIN_THEMES.some((t) => t.slug === 'bright'));
    const low = BUILTIN_THEMES.map((t) => [t.slug, chipContrast(t)]).filter(([, c]) => c < 4.5).map(([s, c]) => `${s} ${c.toFixed(2)}`);
    assert.deepEqual(low, []);
});
