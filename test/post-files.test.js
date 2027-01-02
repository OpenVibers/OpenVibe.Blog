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
    const t = await boot({
        env: { BLOG_WORKER: 'off' },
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
    const send = (q, body, as = key, type = 'application/octet-stream', post = id) => t.get(`/api/v1/posts/${post}/files${q}`, { as, method: 'POST', body, headers: { 'content-type': type } });
    const is = async (r, status, code) => { const x = await r; assert.strictEqual(x.status, status, x.text.slice(0, 300)); if (code) assert.strictEqual(x.json().code, code); return x; };
    const signups = 'name,email,amount\nAda,ada@example.com,12\nBo,bo@example.org,7\n';

    await check('a JSON file on a draft: read, kept private with its name and type, attached as a file, with its block', async () => {
        const r = await is(send(`?name=${encodeURIComponent('../stats.json')}&title=${encodeURIComponent('The "numbers" {v2}')}&caption=Per%20day`, JSON.stringify({ days: [{ day: 1, errors: 3 }] }), key, 'application/json'), 201);
        const out = r.json();
        assert.deepStrictEqual([out.file.media_id, out.file.name, out.file.kind, out.file.mime, out.file.visibility, out.file.covered], [MED(1), 'stats.json', 'tree', 'application/json', 'private', false]);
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

    await check('a file of a public post is public in Media', async () => {
        const post = (await t.get('/api/v1/blogs/maticus/posts', { as: key, json: { title: 'The fix', summary: 'Fixed.', body: 'Words.' } })).json().post;
        await is(t.get(`/api/v1/posts/${post.id}/publish`, { as: key, method: 'POST', json: {} }), 200);
        const out = (await is(send('?name=notes.txt', 'All fine now.\n', key, 'text/plain', post.id), 201)).json();
        assert.deepStrictEqual([out.file.visibility, kept[kept.length - 1].opts.visibility], ['public', 'public']);
    });

    await check('a post taken back while its file is read: the file is kept private', async () => {
        const { createPostFiles } = require('../server/domain/post-files');
        const now = { id: 'pst_1', state: 'published', visibility: 'public' };
        const got = [];
        const postFiles = createPostFiles({ store: {}, access: { canWrite: async () => true },
            posts: { blogOf: async () => ({}), mustGet: async () => ({ ...now }), attach: async (v, p, a) => a },
            upload: async (buf, opts) => { got.push(opts.visibility); return { id: MED(90) }; },
            reader: { readSafe: async () => { now.state = 'draft'; return { kind: 'text', mime: 'text/plain', facts: [], findings: [] }; } } });
        const out = await postFiles.add({ subject: 'usr_1' }, { ...now }, Buffer.from('words'), { name: 'a.txt' });
        assert.deepStrictEqual([got, out.file.visibility], [['private'], 'private']);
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
