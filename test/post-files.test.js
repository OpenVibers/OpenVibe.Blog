'use strict';
/**
 * Any file for a post (2027-01-02, ask 166 step C2): POST /api/v1/posts/:id/files takes the file's bytes, reads what is
 * in it with openvibe-shared/files, keeps it in Media with its name and type, attaches it with the role 'file' and
 * answers with its facts, what was found in it and the line for the body. Personal data is refused until the writer
 * covers it or says so; keys and programs are refused always; a draft's file stays private.
 */
const assert = require('assert');
const sharp = require('sharp');
const blocks = require('openvibe-publishing/blocks');
const { boot, check, done } = require('./helpers/boot');

const MED = (n) => `med_01MF${String(n).padStart(22, '0')}`;

(async () => {
    const kept = [];
    let media = null;
    // Blog's own limit is 20 media sends a minute for each caller: every send here moves its clock 4 s on, no wait.
    let limitsAt = 1_800_000_000_000;
    const t = await boot({
        env: { BLOG_WORKER: 'off' },
        limitsNow: () => limitsAt,
        imageUpload: async (buf, opts) => { const id = MED(kept.length + 1); kept.push({ id, buf, opts }); media.objects.set(id, 'ready'); return { id }; },
    });
    media = t.media;
    const maticus = t.network.addUser('maticus');
    const sam = t.network.addUser('sam');
    const keyOf = async (who) => (await t.get('/write/keys', { as: who, method: 'POST', form: { _csrf: t.csrf(who), label: 'Report bot', ai: '0' } })).text.match(/ovbk_[A-Za-z0-9_-]{43}/)[0];
    const key = await keyOf(maticus);
    const other = await keyOf(sam);
    await t.get('/api/v1/blogs', { as: key, json: { handle: 'maticus', title: 'Reports' } });
    const made = (await t.get('/api/v1/blogs/maticus/posts', { as: key, json: { title: 'The outage', summary: 'What broke.', body: 'First words.' } })).json();
    const id = made.post.id;
    const send = (q, body, as = key, type = 'application/octet-stream', post = id) => (limitsAt += 4000, t.get(`/api/v1/posts/${post}/files${q}`, { as, method: 'POST', body, headers: { 'content-type': type } }));
    const is = async (r, status, code) => { const x = await r; assert.strictEqual(x.status, status, x.text.slice(0, 300)); if (code) assert.strictEqual(x.json().code, code); return x; };
    const signups = 'name,email,amount\nAda,ada@example.com,12\nBo,bo@example.org,7\n';

    await check('a JSON file on a draft: read, kept private with its name and type, attached as a file, with its block', async () => {
        const r = await is(send(`?name=${encodeURIComponent('../stats.json')}&title=${encodeURIComponent('The "numbers" {v2}')}&caption=Per%20day`, JSON.stringify({ days: [{ day: 1, errors: 3 }] }), key, 'application/json'), 201);
        const out = r.json();
        assert.deepStrictEqual([out.file.media_id, out.file.name, out.file.kind, out.file.mime, out.file.visibility, out.file.covered], [MED(1), 'stats.json', 'tree', 'application/json', 'private', false]);
        assert.deepStrictEqual([out.file.url, out.file.checked], [`https://openvibe.blog/files/${MED(1)}`, true]);
        assert.ok(out.file.facts.some((f) => f.label === 'Format' && f.value === 'JSON'), JSON.stringify(out.file.facts));
        assert.deepStrictEqual(out.findings, []);
        assert.deepStrictEqual([kept[0].opts.visibility, kept[0].opts.filename, kept[0].opts.mimeType, kept[0].opts.metadata.post], ['private', 'stats.json', 'application/json', id]);
        assert.deepStrictEqual([out.attachment.role, out.attachment.alt, out.attachment.caption], ['file', 'The \'numbers\' (v2)', 'Per day']);
        assert.strictEqual(out.block, `:::file{src="${MED(1)}" title="The 'numbers' (v2)" caption="Per day"}:::`);
        assert.ok(blocks.validate(blocks.parse(out.block)).ok, JSON.stringify(blocks.validate(blocks.parse(out.block))));
        const md = await is(send('?name=report.md&size=open', '# Report\n\nAll good.\n'), 201);
        assert.deepStrictEqual([md.json().file.kind, md.json().file.title, md.json().block], ['markdown', 'Report', `:::file{src="${MED(2)}" size="open"}:::`]);
    });

    await check('personal data is refused with what, how many and where, never a value, and nothing is kept', async () => {
        const n = kept.length;
        const r = await is(send('?name=signups.csv', signups), 422, 'file.personal_data');
        assert.deepStrictEqual(r.json().findings, [{ what: 'email', count: 2, where: ['email'] }]);
        assert.match(r.json().detail, /2 e-mail addresses \(email\).*cover=1.*allow_personal=1/);
        assert.ok(!/ada@|bo@|example\.(com|org)/.test(r.text), 'no value in the answer');
        assert.strictEqual(kept.length, n);
    });

    await check('cover=1 keeps the original private and attaches the covered copy', async () => {
        const r = await is(send('?name=signups.csv&cover=1', signups), 201);
        const out = r.json();
        const [original, copy] = kept.slice(-2);
        assert.deepStrictEqual([original.opts.visibility, original.opts.metadata.role, String(original.buf)], ['private', 'original', signups]);
        assert.ok(!/ada@example\.com|bo@example\.org/.test(String(copy.buf)), String(copy.buf));
        assert.match(String(copy.buf), /a•••@e•••\.com/);
        assert.deepStrictEqual([out.file.media_id, out.file.covered, out.file.original_id, copy.opts.metadata.original], [copy.id, true, original.id, original.id]);
        assert.deepStrictEqual([out.file.kind, out.findings[0].what, out.attachment.mediaId], ['table', 'email', copy.id]);
        assert.ok(!r.text.includes('ada@example.com'));
    });

    await check('allow_personal=1 takes it as it is', async () => {
        const out = (await is(send('?name=signups.csv&allow_personal=1', signups), 201)).json();
        assert.strictEqual(String(kept[kept.length - 1].buf), signups);
        assert.deepStrictEqual([out.file.covered, out.findings[0].count], [false, 2]);
    });

    await check('keys and programs are refused always, whatever the writer says', async () => {
        const n = kept.length;
        const token = `deploy:\n  token: ghp_${'a1B2c3D4e5'.repeat(4).slice(0, 36)}\n`;
        const k = await is(send('?name=deploy.yml&allow_personal=1&cover=1', token), 422, 'file.has_key');
        assert.ok(!k.text.includes('ghp_'), 'no key in the answer');
        assert.strictEqual(k.json().findings[0].what, 'key');
        await is(send('?name=tool', Buffer.concat([Buffer.from('\x7fELF', 'latin1'), Buffer.alloc(64)])), 422, 'file.program');
        await is(send('?name=setup.exe', 'hello'), 422, 'file.program');
        assert.strictEqual(kept.length, n);
    });

    await check('a picture through the same door is made ready for the web, without what a camera wrote into it', async () => {
        const photo = await sharp({ create: { width: 800, height: 400, channels: 3, background: '#2468ac' } }).withExif({ IFD0: { Make: 'PhoneMaker' } }).jpeg().toBuffer();
        const out = (await is(send('?name=arm.jpg&title=The%20arm', photo, key, 'image/jpeg'), 201)).json();
        const last = kept[kept.length - 1];
        assert.deepStrictEqual([out.file.kind, out.image.width, last.opts.mimeType, out.attachment.role], ['image', 800, 'image/webp', 'inline']);
        assert.ok(!last.buf.includes('PhoneMaker'));
        assert.match(out.block, /^:::figure\{src="med_[^"]+" alt="The arm"/);
        await is(send('?name=arm.jpg', photo, key, 'image/jpeg'), 422, 'image.alt_required');
    });

    // What a page links a file to, and what opening it does for one reader at this moment.
    const open = (mediaId, as) => t.get(`/files/${mediaId}`, as ? { as } : {});
    const opens = async (mediaId, as) => {
        const r = await open(mediaId, as);
        assert.strictEqual(r.status, 302, `${mediaId} should open: ${r.status} ${r.text.slice(0, 200)}`);
        assert.strictEqual(r.headers.get('location'), `https://openvibe.media/o/${mediaId}?exp=${1900000000 + 120}&sig=signed-${mediaId}`);
        assert.match(r.headers.get('cache-control'), /no-store/);
        return r;
    };
    const shut = async (mediaId, as) => {
        const r = await open(mediaId, as);
        assert.strictEqual(r.status, 404, `${mediaId} should not open: ${r.status} ${r.headers.get('location') || ''}`);
        assert.strictEqual(r.headers.get('location'), null);
        assert.match(r.headers.get('cache-control'), /no-store/);
    };
    const newPost = async (title, extra = {}) => (await t.get('/api/v1/blogs/maticus/posts', { as: key, json: { title, summary: 'Words.', body: 'Words.', ...extra } })).json().post;
    const withBlock = async (post, block) => {
        const head = (await t.get(`/api/v1/posts/${post.id}`, { as: key })).json().post;
        const saved = await t.get(`/api/v1/posts/${post.id}`, { as: key, method: 'PATCH', json: { expectedRevision: head.revision, body: `Words.\n\n${block}\n` } });
        assert.strictEqual(saved.status, 200, saved.text.slice(0, 300));
    };

    await check('a draft\'s file, attached before publishing as the guide says: closed while a draft, open once published, closed again once unpublished', async () => {
        const post = await newPost('Attach then publish');
        const out = (await is(send('?name=notes.txt', 'All fine now.\n', key, 'text/plain', post.id), 201)).json();
        const mediaId = out.file.media_id;
        assert.deepStrictEqual([out.file.visibility, kept[kept.length - 1].opts.visibility], ['private', 'private']);
        await withBlock(post, out.block);
        await shut(mediaId);                  // a reader: the draft is nobody's to read yet
        await opens(mediaId, maticus);        // its writer, signed in, previews it
        await shut(mediaId, sam);
        const live = await is(t.get(`/api/v1/posts/${post.id}/publish`, { as: key, method: 'POST', json: {} }), 200);
        const page = (await t.get(new URL(live.json().post.url).pathname)).text;
        assert.ok(page.includes(`https://openvibe.blog/files/${mediaId}`), 'the page links the file through Blog');
        assert.ok(!page.includes(`https://openvibe.media/o/${mediaId}`), 'never to Media\'s public door');
        await opens(mediaId);                 // published: every reader
        await opens(mediaId, sam);
        assert.deepStrictEqual(t.media.signed.slice(-1), [{ app: 'blog', id: mediaId, ttl: 120, format: 'json' }]);
        await is(t.get(`/api/v1/posts/${post.id}/unpublish`, { as: key, method: 'POST', json: {} }), 200);
        await shut(mediaId);
        await shut(mediaId, sam);
    });

    await check('a public post\'s file with personal data on purpose stops opening once the post is members-only, unpublished or deleted', async () => {
        const post = await newPost('Who signed up');
        await is(t.get(`/api/v1/posts/${post.id}/publish`, { as: key, method: 'POST', json: {} }), 200);
        const out = (await is(send('?name=signups.csv&allow_personal=1', signups, key, 'text/csv', post.id), 201)).json();
        const mediaId = out.file.media_id;
        assert.strictEqual(kept[kept.length - 1].opts.visibility, 'private', 'private in Media even on a public post');
        await opens(mediaId);
        await is(t.get(`/api/v1/posts/${post.id}`, { as: key, method: 'PATCH', json: { visibility: 'members', entitlement_key: 'vip:maticus' } }), 200);
        await shut(mediaId);
        await shut(mediaId, sam);
        await opens(mediaId, maticus);
        await is(t.get(`/api/v1/posts/${post.id}`, { as: key, method: 'PATCH', json: { visibility: 'public' } }), 200);
        await opens(mediaId);
        await is(t.get(`/api/v1/posts/${post.id}/attachments/${out.attachment.id}`, { as: key, method: 'DELETE' }), 200);
        await shut(mediaId, maticus);         // taken off the post: nobody's to hand out
        const again = (await is(send('?name=signups.csv&allow_personal=1', signups, key, 'text/csv', post.id), 201)).json();
        await opens(again.file.media_id);
        await is(t.get(`/api/v1/posts/${post.id}`, { as: key, method: 'DELETE' }), 200);
        await shut(again.file.media_id);
        await shut(again.file.media_id, maticus);
        await shut('med_01MF0000000000000000009999');   // never kept: the same 404
    });

    await check('a post unpublished while Media signs the file\'s URL: the URL is not handed out', async () => {
        const post = await newPost('Taken back while signed');
        await is(t.get(`/api/v1/posts/${post.id}/publish`, { as: key, method: 'POST', json: {} }), 200);
        const out = (await is(send('?name=notes.txt', 'Fine.\n', key, 'text/plain', post.id), 201)).json();
        await opens(out.file.media_id);
        const signedUrl = t.ctx.media.signedUrl;
        t.ctx.media.signedUrl = async (...a) => {
            const r = await signedUrl(...a);
            await is(t.get(`/api/v1/posts/${post.id}/unpublish`, { as: key, method: 'POST', json: {} }), 200);
            return r;
        };
        try { await shut(out.file.media_id); } finally { t.ctx.media.signedUrl = signedUrl; }
        await shut(out.file.media_id);
    });

    await check('a post taken back while its file is covered: nothing was kept public, and the file does not open', async () => {
        const post = await newPost('Taken back');
        await is(t.get(`/api/v1/posts/${post.id}/publish`, { as: key, method: 'POST', json: {} }), 200);
        const files = require('openvibe-shared/files');
        const postFiles = t.ctx.postFiles;
        const { createPostFiles } = require('../server/domain/post-files');
        const got = [];
        const slow = createPostFiles({ posts: t.ctx.posts, access: t.ctx.access, store: t.ctx.store, urlFor: t.ctx.media.urlFor,
            upload: async (buf, opts) => { const id = MED(kept.length + 1); kept.push({ id, buf, opts }); t.media.objects.set(id, 'ready'); got.push(opts.visibility); return { id }; },
            reader: { readSafe: files.readSafe, coverSafe: async (...a) => {
                await is(t.get(`/api/v1/posts/${post.id}/unpublish`, { as: key, method: 'POST', json: {} }), 200);
                return files.coverSafe(...a);
            } } });
        assert.ok(postFiles && postFiles.enabled);
        const viewer = { kind: 'user', subject: maticus.subject, user: maticus };
        const out = await slow.add(viewer, await t.ctx.posts.mustGet(post.id), Buffer.from(signups), { name: 'signups.csv', cover: '1' });
        assert.deepStrictEqual([got, out.file.visibility, out.file.covered], [['private', 'private'], 'private', true]);
        await shut(out.file.media_id);
        await shut(out.file.original_id, maticus);   // the original is never attached, so never handed out
    });

    await check('what the reader does not read is not taken as checked: a PDF needs unchecked=1, an archive never goes, and a renamed program is still a program', async () => {
        const n = kept.length;
        const pdf = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n(Contact ada@example.com, key ghp_' + 'a1B2c3D4e5'.repeat(4).slice(0, 36) + ')\ntrailer << /Root 1 0 R >>\n%%EOF\n', 'latin1');
        const p = await is(send('?name=report.pdf&allow_personal=1', pdf, key, 'application/pdf'), 422, 'file.not_checked');
        assert.match(p.json().detail, /unchecked=1/);
        // A zip holding a log full of e-mail addresses, and one holding a program under a harmless name.
        const zip = (entries) => {
            const zlib = require('zlib');
            const locals = [], centrals = [];
            let at = 0;
            for (const [name, data] of entries) {
                const nm = Buffer.from(name), body = Buffer.from(data), crc = zlib.crc32(body);
                const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt32LE(crc, 14); l.writeUInt32LE(body.length, 18); l.writeUInt32LE(body.length, 22); l.writeUInt16LE(nm.length, 26);
                const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc, 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(body.length, 24); c.writeUInt16LE(nm.length, 28); c.writeUInt32LE(at, 42);
                locals.push(l, nm, body); centrals.push(c, nm); at += 30 + nm.length + body.length;
            }
            const cd = Buffer.concat(centrals), e = Buffer.alloc(22);
            e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(entries.length, 8); e.writeUInt16LE(entries.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(at, 16);
            return Buffer.concat([...locals, cd, e]);
        };
        const elf = Buffer.concat([Buffer.from('\x7fELF', 'latin1'), Buffer.alloc(64)]);
        for (const [name, bytes] of [['logs.zip', zip([['app.log', 'ada@example.com signed in\nbo@example.org signed in\n']])], ['tools.zip', zip([['readme.txt', elf]])]]) {
            await is(send(`?name=${name}&allow_personal=1&unchecked=1`, bytes, key, 'application/zip'), 422, 'file.opaque');
        }
        await is(send('?name=notes.txt&unchecked=1', elf, key, 'text/plain'), 422, 'file.program');
        const pe = Buffer.alloc(256); pe.write('MZ', 0, 'latin1'); pe.writeUInt32LE(0x80, 0x3c); pe.write('PE\0\0', 0x80, 'latin1');
        await is(send('?name=report.csv&unchecked=1', pe, key, 'text/csv'), 422, 'file.program');
        await is(send('?name=blob.dat&unchecked=1', Buffer.from([0x13, 0x37, 0, 1, 2, 3, 0xff, 0xfe, 0, 0, 0, 9]), key), 422, 'file.opaque');
        assert.strictEqual(kept.length, n, 'nothing was kept');
        const ok = (await is(send('?name=report.pdf&unchecked=1', pdf, key, 'application/pdf'), 201)).json();
        assert.deepStrictEqual([ok.file.kind, ok.file.checked, ok.file.visibility, kept[kept.length - 1].opts.visibility], ['pdf', false, 'private', 'private']);
    });

    await check('the guide\'s Files part: its JSON file, Markdown report and spreadsheet are each taken as it writes them', async () => {
        const md = (await t.get('/docs/api.md')).text;
        const part = md.slice(md.indexOf('### Files'), md.indexOf('## 5. Publish'));
        const calls = [...part.matchAll(/\/api\/v1\/posts\/pst_…\/files(\?[^"]+)" \\\n\s+-H "Authorization: Bearer \$KEY" -H "Content-Type: ([^"]+)" --data-binary @(\S+)/g)];
        const bytes = { 'stats.json': JSON.stringify({ days: [{ day: '2027-01-01', errors: 3 }, { day: '2027-01-02', errors: 0 }] }),
            'report.md': '# The outage\n\n## What broke\n\nThe queue filled up.\n', 'signups.csv': signups };
        assert.deepStrictEqual(calls.map((c) => c[3]), Object.keys(bytes));
        const kinds = [];
        for (const [, q, type, file] of calls) {
            const out = (await is(send(q, bytes[file], key, type), 201)).json();
            assert.ok(blocks.validate(blocks.parse(out.block)).ok, out.block);
            kinds.push([out.file.name, out.file.kind, out.file.covered]);
        }
        assert.deepStrictEqual(kinds, [['stats.json', 'tree', false], ['report.md', 'markdown', false], ['signups.csv', 'table', true]]);
        assert.ok(part.includes(':::file{src="med_…" title="Errors per day"}:::'));
    });

    await check('refused in words: no name, a wrong size, empty, too large, somebody else\'s post, no key, the role by hand', async () => {
        const n = kept.length;
        await is(send('', 'a'), 422, 'file.name_required');
        await is(send('?name=a.txt&size=huge', 'a'), 422, 'file.invalid_size');
        await is(send('?name=a.txt', Buffer.alloc(0)), 422, 'file.empty');
        await is(send('?name=a.bin', Buffer.alloc(25 * 1024 * 1024 + 1)), 413, 'file.too_large');
        await is(send('?name=a.txt', 'a', other), 403);
        const anon = await t.get(`/api/v1/posts/${id}/files?name=a.txt`, { method: 'POST', body: 'a', headers: { 'content-type': 'text/plain' } });
        assert.ok([401, 403].includes(anon.status), String(anon.status));
        await is(t.get(`/api/v1/posts/${id}/attachments`, { as: key, json: { media_id: MED(1), role: 'file' } }), 422, 'media.invalid_role');
        assert.strictEqual(kept.length, n, 'nothing was kept');
    });

    await done(t);
})();
