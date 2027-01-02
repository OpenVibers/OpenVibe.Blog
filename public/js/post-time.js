/*
 * The server prints a post's first day and time in UTC; here they are written in the reader's own time zone and clock: the
 * device's, or the one the person chose for OpenVibe (theme-loader.js time.zone(), hour12()). Hover shows the whole of it, and the
 * age chip counts the same calendar days, so "Yesterday" also works over DST or midnight.
 * Phones have no hover, so a tap (or Enter/Space) on the date shows that exact time beside it.
 */
(function () {
    'use strict';
    if (window.__ovPostTime) return;
    window.__ovPostTime = true;
    const DAY = 86400000;
    // The zone and clock a person chose, '' and undefined for the device's own.
    let zone = '', h12, key = null, full = null, long = null, day = null;
    function clock() {
        const t = window.OpenVibeThemeLoader && window.OpenVibeThemeLoader.time;
        let z = '', h;
        try { if (t) { z = t.zone() === t.device() ? '' : t.zone(); h = t.hour12(); } } catch { /* the device's */ }
        if (key === `${z}|${h}`) return;
        zone = z; h12 = h; key = `${z}|${h}`;
        const own = { ...(z ? { timeZone: z } : {}), ...(h === undefined ? {} : { hour12: h }) };
        const make = (o) => { try { return new Intl.DateTimeFormat(undefined, { ...o, ...own }); } catch { return null; } };   // null: the server's words stay
        full = make({ dateStyle: 'full', timeStyle: 'short' }); long = make({ dateStyle: 'long', timeStyle: 'short' }); day = make({ dateStyle: 'long' });
    }
    // Using UTC to number the reader's local dates keeps 23h and 25h days one day long.
    function localDay(ms) {
        const d = new Date(ms);
        if (!zone) return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY;
        const p = {}; for (const x of new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(d)) p[x.type] = Number(x.value);
        return Date.UTC(p.year, p.month - 1, p.day) / DAY;
    }
    function ago(t, now) {
        if (t > now) return '';
        const days = localDay(now) - localDay(t);
        if (days >= 7) return '';
        if (days === 1) return 'Yesterday';
        if (days > 1) return `${days} days ago`;
        const s = Math.floor((now - t) / 1000);
        if (s < 60) return 'just now';
        if (s < 3600) return `${Math.floor(s / 60)} min ago`;
        return `${Math.floor(s / 3600)} h ago`;
    }
    let ids = 0;
    // The date as a button: a tap shows the exact time after it (and after its age chip), a second tap hides it.
    function asButton(el) {
        if (el.getAttribute('role') === 'button') return;
        el.setAttribute('role', 'button');
        el.setAttribute('tabindex', '0');
        el.setAttribute('aria-expanded', 'false');
        el.setAttribute('aria-controls', `ov-ts-exact-${++ids}`);
    }
    function toggle(el) {
        const id = el.getAttribute('aria-controls');
        const open = el.getAttribute('aria-expanded') === 'true';
        const shown = document.getElementById(id);
        if (open) { if (shown) shown.remove(); el.setAttribute('aria-expanded', 'false'); return; }
        const exact = document.createElement('span');
        exact.className = 'ov-ts-exact';
        exact.id = id;
        exact.textContent = el.title;
        const chip = el.nextElementSibling && el.nextElementSibling.classList.contains('ov-ts-ago') ? el.nextElementSibling : null;
        (chip || el).after(exact);
        el.setAttribute('aria-expanded', 'true');
    }
    const stampOf = (e) => (e.target && e.target.closest ? e.target.closest('time.ov-ts[role="button"]') : null);
    function paint() {
        const now = Date.now();
        clock();
        document.querySelectorAll('time.ov-ts[datetime]').forEach((el) => {
            const t = Date.parse(el.getAttribute('datetime'));
            if (!Number.isFinite(t)) return;
            const quiet = el.classList.contains('ov-ts-quiet');
            if (full && el.dataset.local !== key) {
                el.title = full.format(new Date(t)); el.dataset.local = key;
                const label = el.querySelector && el.querySelector('.ov-ts-w'), as = quiet ? day : long;
                if (label && as) label.textContent = as.format(new Date(t));
            }
            const upd = quiet && el.dataset.first && el.closest('.ov-ts-upd');
            if (upd) upd.hidden = localDay(Date.parse(el.dataset.first)) === localDay(t);
            asButton(el);
            const words = quiet ? '' : ago(t, now);
            let chip = el.nextElementSibling && el.nextElementSibling.classList.contains('ov-ts-ago') ? el.nextElementSibling : null;
            if (!words) { if (chip) chip.remove(); return; }
            if (!chip) { chip = document.createElement('span'); chip.className = 'ov-ts-ago'; el.after(chip); }
            chip.textContent = words;
        });
    }
    paint();
    document.addEventListener('ov:boost:load', paint);
    // The person's own choice may be known only later, or change while they read.
    if (window.addEventListener) { window.addEventListener('ov:display', paint); window.addEventListener('load', paint); }
    document.addEventListener('click', (e) => { const el = stampOf(e); if (el) toggle(el); });
    document.addEventListener('keydown', (e) => {
        const el = (e.key === 'Enter' || e.key === ' ') && stampOf(e);
        if (el) { e.preventDefault(); toggle(el); }
    });
    setInterval(paint, 60000);
})();
