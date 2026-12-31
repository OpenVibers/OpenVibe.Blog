'use strict';
const assert = require('node:assert/strict');
const titles = require('../server/domain/title-revisions');
const cli = require('../scripts/retitle-automatic-posts');
const editor = require('../server/render/editor');
const blog = { id: 'b', handle: 'openvibe', kind: 'official', status: 'active' };
const owner = { kind: 'user', subject: 'usr_fixture' };
const post = n => ({ id: 'p'+n, blog_id: 'b', state:'published', visibility:'public', slug:'address-'+n, published_revision:1, first_published_at:n, published_at:n });
const revision = n => ({ number:1, author:'svc:patch-notes (ai)', message:'Patch notes draft fixture', fields:{title:'Old title '+n, summary:'People can see their saved pictures. More notes follow.', layout:'article'}, content:'Saved pictures.' });
const pairs = Array.from({length: 45},(_,i)=>({post:post(i+1),live:revision(i+1)}));
const heads = new Map(), reviews = new Map(), drafts = new Set(), writes = [], approvals = [];
const state = new Map(pairs.map(row=>[row.post.id,row]));
const ctx = {
    blogs:{byHandle:async h=>h===blog.handle?blog:null},
    store:{db:{prepare:()=>({get:async()=>({subject:owner.subject,role:'owner'})})},revisions:{drafts:async id=>drafts.has(id)?[{}]:[]}},
    posts:{
        listPublished:async ({blogId,limit,offset})=>{assert.equal(blogId,'b');const rows=[...state.values()].map(r=>r.post).sort((a,b)=>b.published_at-a.published_at);return {total:rows.length,posts:rows.slice(offset,offset+limit)};},
        revision:async p=>state.get(p.id).live,
        head:async p=>heads.get(p.id)||state.get(p.id).live,
        get:async id=>state.get(id)?.post,
        update:async (viewer,p,input)=>{
            assert.deepEqual(viewer,owner); assert.deepEqual(Object.keys(input).sort(),['expectedRevision','message','title']);
            assert.equal(input.expectedRevision,1); writes.push(p.id);
            const r=state.get(p.id).live;
            heads.set(p.id,{...r,number:2,parentNumber:1,message:input.message,fields:{...r.fields,title:input.title}});
            return {created:true};
        },
        review:async (viewer,p,input)=>{assert.deepEqual(viewer,owner);assert.deepEqual(input,{revision:2,decision:'approved'});approvals.push(p.id);reviews.set(p.id,{decision:'approved'});}
    },
    publication:{reviewsOf:async p=>({person:reviews.get(p.id)||null})}
};
(async()=>{
    const planned=titles.plan(pairs);
    assert.equal(planned.length,40);
    assert.equal(planned[0].id,'p45'); assert.equal(planned[39].id,'p6');
    assert.equal(planned[0].proposed,'People can see their saved pictures');
    assert.equal(titles.plan([{post:post(99),live:{...revision(99),author:'usr_fixture'}}]).length,0);
    assert.equal(titles.plan([{post:{...post(99),visibility:'private'},live:revision(99)}]).length,0);
    assert.equal(titles.suggestedTitle({...revision(99),fields:{title:'Old',summary:'layout.js'},content:'plain'}),null);
    assert.equal(titles.suggestedTitle({...revision(99),fields:{title:'Old',summary:''},content:'## Pictures keep their size'}),'Pictures keep their size');
    const dev={...revision(99),author:'usr_fixture',meta:{authorship:{mode:'ai'}},message:'Devblog draft, fixture, week 2026-01-01'};
    assert.equal(titles.plan([{post:post(99),live:dev}]).length,1);
    heads.set('p44',{...revision(44),number:2,message:'Someone else edited'});
    drafts.add('p43');
    const prep = await titles.prepare(ctx,owner,blog,[{id:'p45',revision:1,title:'Clearer pictures'},{id:'p45',revision:1,title:'Duplicate title'},{id:'p44',revision:1,title:'Do not overwrite'},{id:'p43',revision:1,title:'Keep working draft'},{id:'p42',revision:99,title:'Stale draft'},{id:'p41',revision:1,title:'layout.js'},{id:'p1',revision:1,title:'Outside the newest set'}]);
    assert.deepEqual(prep,{saved:1,skipped:6});
    assert.deepEqual(writes,['p45']);
    assert.equal(state.get('p45').post.slug,'address-45'); assert.equal(state.get('p45').post.published_revision,1);
    assert.ok(titles.titleOnly(revision(45),heads.get('p45')));
    assert.ok(!titles.titleOnly(revision(45),{...heads.get('p45'),content:'Changed body'}));
    let rows=await titles.list(ctx,blog);
    assert.equal(rows.find(r=>r.id==='p45').draft,2);
    const html=editor.titleRevisionsPage({blog,rows,csrf:'fixture-csrf'});
    assert.match(html,/Approve all 1 listed drafts/); assert.match(html,/name="selected" value="p45:2"/);
    assert.match(html,/preview\?revision=2/); assert.doesNotMatch(html,/action="[^"]*publish/);
    assert.match(html,/name="_csrf" value="fixture-csrf"/);
    const result=await titles.approve(ctx,owner,blog,[{id:'p45',revision:1},{id:'p44',revision:2},{id:'p45',revision:2}]);
    // The stale duplicate is deliberately consumed, so a repeated selection cannot change its meaning.
    assert.deepEqual(result,{approved:0,skipped:3});
    assert.deepEqual(await titles.approve(ctx,owner,blog,[{id:'p45',revision:2}]),{approved:1,skipped:0});
    assert.deepEqual(approvals,['p45']); assert.equal(state.get('p45').post.published_revision,1);
    assert.deepEqual(await titles.approve(ctx,owner,blog,[{id:'p45',revision:2}]),{approved:0,skipped:1});
    const cliResult=await cli.writeDrafts(ctx,'openvibe');
    assert.deepEqual(cliResult,{saved:37,skipped:0});
    assert.equal(approvals.length,1); assert.equal(writes.length,38);
    for(const {post:p} of pairs){assert.equal(p.slug,'address-'+p.id.slice(1));assert.equal(p.published_revision,1);}
    await assert.rejects(cli.writeDrafts(ctx,'missing'),/active official blog/);
    rows=await titles.list(ctx,blog);assert.equal(rows.filter(r=>r.draft).length,37);
    console.log('automatic-title-revisions: all fixture assertions passed');
})().catch(err=>{console.error(err);process.exitCode=1;});
