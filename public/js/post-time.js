/*
 * The server's UTC date stays as printed. Hover shows the reader's exact local time;
 * the age chip uses local calendar days so "Yesterday" also works over DST or midnight.
 * Phones have no hover, so a tap (or Enter/Space) on the date shows that exact time beside it.
 */
(function () {
    'use strict';
    if (window.__ovPostTime) return;
    window.__ovPostTime = true;
    const DAY = 86400000;
    let full = null;
    try { full = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'short' }); } catch { /* keep the SSR title */ }
    // Using UTC to number the reader's local dates keeps 23h and 25h days one day long.
    function localDay(ms) {
        const d = new Date(ms);
        return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY;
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
        document.querySelectorAll('time.ov-ts[datetime]').forEach((el) => {
            const t = Date.parse(el.getAttribute('datetime'));
            if (!Number.isFinite(t)) return;
            if (full && !el.dataset.local) { el.title = full.format(new Date(t)); el.dataset.local = '1'; }
            asButton(el);
            const words = el.classList.contains('ov-ts-quiet') ? '' : ago(t, now);
            let chip = el.nextElementSibling && el.nextElementSibling.classList.contains('ov-ts-ago') ? el.nextElementSibling : null;
            if (!words) { if (chip) chip.remove(); return; }
            if (!chip) { chip = document.createElement('span'); chip.className = 'ov-ts-ago'; el.after(chip); }
            chip.textContent = words;
        });
    }
    paint();
    document.addEventListener('ov:boost:load', paint);
    document.addEventListener('click', (e) => { const el = stampOf(e); if (el) toggle(el); });
    document.addEventListener('keydown', (e) => {
        const el = (e.key === 'Enter' || e.key === ' ') && stampOf(e);
        if (el) { e.preventDefault(); toggle(el); }
    });
    setInterval(paint, 60000);
})();
