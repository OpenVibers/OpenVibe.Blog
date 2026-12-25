'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { boot, check, done } = require('./helpers/boot');
const { MIGRATIONS } = require('../server/db');

(async () => {
    const t = await boot();
    const author = t.network.addUser('alex');
    const admin = t.network.addUser('administrator', { role: 'admin' });
    const blogApi = '/api/v1/blogs/alex/posts';
    const postApi = (post) => `/api/v1/posts/${post.id}`;
    const create = (title, slug, visibility) => t.get(blogApi, { as: author, json: { title, body: title + ' body', slug, visibility } });
    const publish = (post) => t.get(`${postApi(post)}/publish`, { as: author, json: {} });
    const rename = (post, slug) => t.get(postApi(post), { as: author, method: 'PATCH', json: { slug } });
    const alias = (post, slug) => t.get(`${postApi(post)}/short-link`, { as: admin, method: 'PUT', json: { slug } });
    async function published(title, slug, visibility) {
        const response = await create(title, slug, visibility);
        assert.equal(response.status, 201, response.text);
        const post = response.json().post;
        const live = await publish(post);
        assert.equal(live.status, 200, live.text);
        return post;
    }
    async function redirect(path, to, opts, status = 301) {
        const response = await t.get(path, opts);
        assert.equal(response.status, status, path);
        assert.equal(response.headers.get('location'), to, path);
        assert.match(response.headers.get('cache-control'), /no-store/, path);
    }
    async function hidden(path) {
        const response = await t.get(path);
        assert.equal(response.status, 404, path);
        assert.equal(response.headers.get('location'), null, path);
        assert.doesNotMatch(response.text, /Never show this secret/);
    }
    async function serves(path, title) {
        const response = await t.get(path);
        assert.equal(response.status, 200, path);
        assert.ok(response.text.includes(title), path);
        return response;
    }

    try {
        const created = await t.get('/api/v1/blogs', { as: author, json: { handle: 'alex' } });
        assert.ok([200, 201].includes(created.status), created.text);
        const first = await published('Supreme misinformation', 'Supreme-MisInforMATION');
        const second = await published('Another public post', 'another-public');
        const originalPath = '/@alex/supreme-misinformation';
        let legacyAlone;   // a post the pre-migration fixture gives a mixed-case address

        await check('a stored lowercase slug is 200 and mixed-case slug/author/JSON send one 301 to it', async () => {
            assert.equal(first.slug, 'supreme-misinformation');
            await redirect('/@alex/supreme-mIsiNformation', originalPath);
            await redirect('/@ALeX/supreme-misinformation', originalPath);
            await redirect('/@ALeX/supreme-mIsiNformation/', originalPath);
            await redirect('/@ALeX/supreme-mIsiNformation.JSoN', originalPath + '.json');
            await serves(originalPath, 'Supreme misinformation');
            const json = await t.get(originalPath + '.json');
            assert.equal(json.status, 200, json.text);
            assert.equal(json.json().url, 'https://openvibe.blog' + originalPath);
        });

        await check('creation and editing refuse a case-only clash with a plain 409 instead of appending a suffix', async () => {
            for (const response of [await create('Duplicate', 'SuPrEmE-MiSiNfOrMaTiOn'), await rename(second, 'SUPREME-misinformation')]) {
                assert.equal(response.status, 409, response.text);
                assert.equal(response.json().code, 'post.slug_taken');
                // main's Ask 48 wording for an address another post holds.
                assert.match(response.text, /Another post uses or once used the address \\"supreme-misinformation\\", so it stays theirs\. Pick a different address\./);
            }
            await serves('/@alex/another-public', 'Another public post');
            const auto = await create('Supreme misinformation');
            assert.equal(auto.status, 201, auto.text);
            assert.equal(auto.json().post.slug, 'supreme-misinformation-2', 'automatic title suffix is unchanged');
        });

        await check('both mixed and stored historical paths go directly to the current stored address', async () => {
            const r = await rename(first, 'Updated-STORY');
            assert.equal(r.status, 200, r.text);
            assert.equal(r.json().post.slug, 'updated-story');
            const canonical = '/@alex/updated-story';
            await redirect('/@AlEX/Supreme-MISINFORMATION', canonical);
            await redirect(originalPath, canonical);
            await redirect('/@alEX/supreme-MISINFORMATION.JSON', canonical + '.json');
            await serves(canonical, 'Supreme misinformation');
        });

        await check('the public short link is stored lowercase and redirects in any case to the post\'s current address', async () => {
            const saved = await alias(first, 'Supreme-MisInforMATION');
            assert.equal(saved.status, 200, saved.text);
            assert.equal(saved.json().short_link.slug, 'supreme-misinformation');
            // main's short-link contract (12-17): a 302 to the post, never a second copy of the page.
            await redirect('/supreme-mIsiNformation', '/@alex/updated-story', undefined, 302);
            await redirect('/supreme-misinformation', '/@alex/updated-story', undefined, 302);
            const taken = await alias(second, 'SUPREME-misinformation');
            assert.equal(taken.status, 409, taken.text);
            assert.match(taken.text, /already points to another post\. Choose another address/);
        });

        await check('current, old and short-link redirects keep the comments cursor', async () => {
            const cursor = '?comments_after=cmt_page2';
            await redirect('/@ALEX/Updated-STORY' + cursor, '/@alex/updated-story' + cursor);
            await redirect('/@alex/updated-story/' + cursor, '/@alex/updated-story' + cursor);
            await redirect(originalPath + cursor, '/@alex/updated-story' + cursor);
            await redirect('/@AlEX/Supreme-MISINFORMATION' + cursor, '/@alex/updated-story' + cursor);
            await redirect('/SUPREME-misinformation' + cursor, '/@alex/updated-story' + cursor, undefined, 302);
        });

        await check('a public noindex post\'s short link moves its Markdown twin to the post\'s twin', async () => {
            const quiet = await create('Quiet public notes', 'quiet-public-notes');
            assert.equal(quiet.status, 201, quiet.text);
            const post = quiet.json().post;
            const flagged = await t.get(postApi(post), { as: author, method: 'PATCH', json: { noindex: true } });
            assert.equal(flagged.status, 200, flagged.text);
            assert.equal((await publish(post)).status, 200);
            assert.equal((await alias(post, 'quiet-notes')).status, 200);
            for (const [path, opts] of [['/quiet-notes.md'], ['/Quiet-Notes.md'], ['/quiet-notes', { headers: { accept: 'text/markdown' } }]]) {
                await redirect(path, '/@alex/quiet-public-notes.md', opts, 302);
            }
            const md = await t.get('/@alex/quiet-public-notes.md');
            assert.equal(md.status, 200, md.text);
            assert.match(md.headers.get('content-type'), /^text\/markdown/);
            assert.ok(md.text.includes('Quiet public notes'));
            assert.match(md.headers.get('x-robots-tag') || '', /noindex/);
            await redirect('/Quiet-Notes', '/@alex/quiet-public-notes', undefined, 302);
            const html = await serves('/@alex/quiet-public-notes', 'Quiet public notes');
            assert.match(html.headers.get('x-robots-tag') || '', /noindex/);
        });

        await check('making a post private leaves no address redirect through alias, current slug, or history', async () => {
            const cutoff = await t.get(postApi(first), { as: author, method: 'PATCH', json: { visibility: 'private' } });
            assert.equal(cutoff.status, 200, cutoff.text);
            for (const path of ['/supreme-misinformation', '/supreme-misinformation.md', '/SuPrEmE-MiSiNfOrMaTiOn', originalPath, '/@AlEX/Supreme-MISINFORMATION', '/@ALEx/Updated-STORY', '/@ALEx/Updated-STORY.JSON']) {
                await hidden(path);
            }
            await serves('/@alex/another-public', 'Another public post');
        });

        await check('concurrent writes cannot claim the same normalized post or short address', async () => {
            const race = await Promise.all([create('Racer A', 'SaMe'), create('Racer B', 'SAME')]);
            assert.deepEqual(race.map(({ status }) => status).sort(), [201, 409]);
            const lost = race.find(({ status }) => status === 409);
            assert.equal(lost.json().code, 'post.slug_taken');
            // The check before the write or, when both pass it at once, the database's own rule.
            assert.match(lost.text, /already in use|so it stays theirs/);
            const winner = race.find(({ status }) => status === 201).json().post;
            assert.equal(winner.slug, 'same');
            const shortRace = await Promise.all([alias(second, 'NeW-Alias'), alias(winner, 'NEW-ALIAS')]);
            assert.deepEqual(shortRace.map(({ status }) => status).sort(), [200, 409]);
            assert.match(shortRace.find(({ status }) => status === 409).text, /already points to another post/);
        });

        await check('pre-migration case collisions preserve exact and stable folded choices without revealing private destinations', async () => {
            const secret = await published('Never show this secret', 'legacy-collision', 'private');
            const legacy = await published('The legacy spelling', 'legacy-seed');
            legacyAlone = await published('Only legacy', 'legacy-alone-seed');
            const db = t.ctx.store.db;
            // Rows from before the migration: only the table's owner may switch its trigger off. The app's runtime
            // role (hosted PostgreSQL) is DML only, so the fixture runs on the owner's handle.
            await t.asOwner(async (owner) => {
                await owner.exec('ALTER TABLE blog_posts DISABLE TRIGGER blog_posts_new_address');
                try {
                    await owner.prepare('UPDATE blog_posts SET slug = ? WHERE id = ?').run('Legacy-Collision', legacy.id);
                    await owner.prepare('UPDATE blog_posts SET slug = ? WHERE id = ?').run('Legacy-Alone', legacyAlone.id);
                } finally {
                    await owner.exec('ALTER TABLE blog_posts ENABLE TRIGGER blog_posts_new_address');
                }
            });
            await serves('/@alex/Legacy-Collision', 'The legacy spelling');
            await hidden('/@alex/Legacy-COLLISION');
            await hidden('/@alex/legacy-collision');
            await redirect('/@AlEX/LEGACY-ALONE', '/@alex/Legacy-Alone');
            await serves('/@alex/Legacy-Alone', 'Only legacy');
            assert.equal((await t.ctx.posts.get(secret.id)).slug, 'legacy-collision');
            assert.equal((await create('Colliding legacy address', 'legacy-alone')).status, 409);
            // Writers outside the HTTP process must honor the same lower-case ownership rule.
            await assert.rejects(db.prepare('UPDATE blog_posts SET slug = ? WHERE id = ?').run('legacy-alone', second.id),
                (err) => err.code === '23505' && err.constraint === 'blog_posts_slug');
            await assert.rejects(db.prepare('UPDATE blog_posts SET slug = ? WHERE id = ?').run('Brand-New', second.id),
                (err) => err.code === '23514');
            assert.equal((await t.ctx.posts.get(second.id)).slug, 'another-public');
        });

        await check('a legacy mixed-case address, now or in its history, stays its post\'s in any case', async () => {
            // The legacy row 'Legacy-Alone' holds 'legacy-alone': a title takes the next number, not the database's 409.
            const titled = await create('Legacy alone');
            assert.equal(titled.status, 201, titled.text);
            assert.equal(titled.json().post.slug, 'legacy-alone-2');
            const moved = await rename(legacyAlone, 'legacy-alone-moved');
            assert.equal(moved.status, 200, moved.text);
            // Its old mixed-case address now only redirects, and it is still that post's: refused, in any case.
            for (const slug of ['legacy-alone', 'LEGACY-alone']) {
                const taken = await create('Taker', slug);
                assert.equal(taken.status, 409, `${slug}: ${taken.text}`);
                assert.equal(taken.json().code, 'post.slug_taken');
            }
            await redirect('/@alex/legacy-alone', '/@alex/legacy-alone-moved');
            await redirect('/@alex/Legacy-Alone', '/@alex/legacy-alone-moved');
        });

        await check('the address migration applies on a database that already ran every other Blog migration', async () => {
            // Production has main's migrations applied; the SDK refuses a new file numbered below an applied one.
            const file = fs.readdirSync(MIGRATIONS).find((f) => /^\d+_case_insensitive_post_addresses\.sql$/.test(f));
            const id = file.split('_')[0];
            // Migrations numbered after it (merged later) are unapplied with it: they run after it, in order.
            await t.asOwner(async (owner) => {
                const rows = await owner.prepare('SELECT * FROM ov_migrations WHERE id >= ? ORDER BY id').all(id);
                assert.ok(rows.length && rows[0].id === id, file);
                await owner.prepare('DELETE FROM ov_migrations WHERE id >= ?').run(id);
                try {
                    const plan = await owner.migrate({ dir: MIGRATIONS, dryRun: true, log: { log() {} } });
                    assert.deepEqual(plan.pending.map((m) => m.id), rows.map((r) => r.id));
                } finally {
                    for (const row of rows) {
                        await owner.prepare('INSERT INTO ov_migrations (id, name, phase, checksum, applied_at, duration_ms) VALUES (?, ?, ?, ?, ?, ?)')
                            .run(row.id, row.name, row.phase, row.checksum, row.applied_at, row.duration_ms);
                    }
                }
            });
        });
    } finally {
        await t.close();
    }
    done();
})().catch((err) => { console.error(err); process.exit(1); });
