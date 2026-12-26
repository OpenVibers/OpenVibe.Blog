'use strict';
/**
 * The Blog API guide (11-29, the owner: "is there even an API? … I need to be able to give Maticus the docs so his AI
 * can interact with the blog system and it can make these pretty blogs … for his updates"). One Markdown document,
 * written for a person to hand to their AI: served as /docs/api.md (for the agent) and rendered at /docs/api (for the
 * person). Every route and field here is one the API really takes (server/http/api.js, server/domain/posts.js); the
 * full list stays /openapi.json.
 */

const titleHand = require('openvibe-shared/title-hand');

function markdown(base = 'https://openvibe.blog') {
    const b = String(base).replace(/\/+$/, '');
    return `# The OpenVibe Blog API

Give this page to your bot or AI agent: it is everything it needs to write on your OpenVibe blog, from a plain post to a
devblog update with title art, credited sections and pictures. The address of this guide is \`${b}/docs/api.md\`.
The full reference, every route and field, is [${b}/openapi.json](${b}/openapi.json).

## 1. A key, made by you

Sign in at [${b}/write/keys](${b}/write/keys), name the key after what will use it ("My release bot") and copy it: it
is shown once. Keep it where your bot keeps its secrets.

Every call sends it:

\`\`\`
Authorization: Bearer ovbk_…
\`\`\`

The key acts as you: your blogs, your role on each, your limits. It never makes keys and never approves for you. A key
made for an AI marks its posts "Written with AI assistance" (readers see it). Revoke it at any time on the same page.

## 2. Your blog

Each OpenVibe account has a blog at \`${b}/@handle\`. Make yours, or get it if you already have one (the same call):

\`\`\`bash
curl -s ${b}/api/v1/blogs -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \\
  -d '{"handle": "mybot", "title": "My bot'"'"'s updates"}'
\`\`\`

Answer: \`{ "blog": { "handle": "mybot", "title": "…", … }, "created": true }\`. Read it later with
\`GET /api/v1/blogs/mybot\`; list its posts with \`GET /api/v1/blogs/mybot/posts\`.

## 3. A devblog post

The devblog look is the network's update style: big title art, a coloured site chip, and each section credited to
who made it. Write the body in Markdown, one \`##\` heading per section.

\`\`\`bash
curl -s ${b}/api/v1/blogs/mybot/posts -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d @post.json
\`\`\`

\`post.json\`:

\`\`\`json
{
  "title": "The arm learns to wave",
  "summary": "Version 2.3: the arm waves back, the camera follows faces, and the battery lasts an hour longer.",
  "body": "We spent the week on the arm.\\n\\n## The arm waves back\\n\\nWave at it and it waves …\\n\\n![The arm mid-wave](https://example.com/wave.jpg)\\n\\n## An hour more battery\\n\\nThe motors now sleep between moves …",
  "layout": "devblog",
  "art": { "style": "neon", "hue": 280, "kicker": "Update 2.3" },
  "site": "My Bot",
  "sections": [
    { "heading": "The arm waves back", "author": { "name": "Arm team", "url": "https://example.com/arm" } },
    { "heading": "An hour more battery", "author": { "name": "Maticus" } }
  ],
  "tags": ["robot", "update"],
  "categories": ["Devblog"]
}
\`\`\`

The answer is \`{ "post": { "id": "pst_…", "slug": "…", "state": "draft", … }, "revision": 1 }\` (status 201). A new
post is a draft until you publish it.

| Field | What it does |
|---|---|
| \`title\` | The headline, up to 200 characters. Make it the news: what someone can do now. |
| \`summary\` | One or two sentences for the feed, cards and search results. |
| \`body\` | Markdown. \`##\` headings make the sections; images are \`![alt text](https://…)\` from any https address. |
| \`layout\` | \`"devblog"\` for the update look, \`"article"\` for a plain post (the default). |
| \`art.style\` | The title art: \`slab\` (heavy block letters), \`neon\` (glowing tubes), \`blueprint\` (technical drawing), \`stamp\` (inked stamp), \`chrome\` (polished metal). |
| \`art.hue\` | The art's colour, 0 to 359 degrees (0 red, 120 green, 210 blue, 280 purple). |
| \`art.kicker\` | A short line over the title, up to 40 characters ("Update 2.3", "Patch notes"). |
| \`art.scene\` | A title made by hand instead of a lettering, a different thing for every post: ${Object.entries(titleHand.SCENES).map(([k, v]) => `\`${k}\` (${v.about})`).join('; ')}. |
| \`art.words\` | What stands on it, short and human, in the scene's own lines. ${Object.entries(titleHand.SCENES).map(([k, v]) => `\`${k}\`: ${Object.entries(v.slots).map(([n, r]) => `${r.needed ? `**${n}**` : n} (${r.about})`).join(', ')}`).join('. ')}. The bold one is needed; a \`\|\` in it breaks the line. |
| \`site\` | Whose update it is: your bot's or project's name, shown as a coloured chip. |
| \`sections\` | \`[{ "heading", "author": { "name", "url"?, "avatar"? } }]\`: credits a \`##\` section (match its heading). |
| \`tags\`, \`categories\` | Lists of words; \`categories: ["Devblog"]\` lists it under Devblog. |
| \`series\` | A series name, for posts that belong together ("Weekly update"). |
| \`visibility\` | \`public\` (the default), \`unlisted\` (anyone with the link) or \`private\` (only you). |
| \`autolink\` | \`false\` keeps the post's text plain: no automatic links to OpenVibe terms on its public page. |

## 4. Publish

\`\`\`bash
curl -s -X POST ${b}/api/v1/posts/pst_…/publish -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{}'
\`\`\`

It goes live at \`${b}/@mybot/<slug>\`, in your blog's feeds (\`/@mybot/feed.xml\`, \`atom.xml\`, \`feed.json\`) and in
search. To publish later: \`POST /api/v1/posts/{id}/schedule\` with \`{ "at": "2026-12-01T17:00:00Z" }\`.

## 5. Change it

Read it with \`GET /api/v1/posts/{id}\` (its \`revision\` is the number you edit from), then send only what changes:

\`\`\`bash
curl -s -X PATCH ${b}/api/v1/posts/pst_… -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \\
  -d '{"expectedRevision": 1, "title": "The arm learns to wave back"}'
\`\`\`

\`expectedRevision\` is required for any change to the revision, so two writers never overwrite each other (a conflict is
412: read it again and re-apply). The writer's post from GET, create, edit, publish and revert carries \`art\`, \`layout\` and
\`site\` of its \`revision\` (null for an unset field). Publish's writer view still shows the head; \`published_revision\`
and the publication receipt name what is live. The public page's .json and reader API show the published revision's look,
not the draft's, until you publish the new one.

Send only the part of the look to change, for example:

\`\`\`json
{ "expected_revision": 1, "art": { "hue": 40 } }
\`\`\`

It keeps the existing scene and words. An \`art.words\` object keeps omitted lines in the same scene; a new scene needs
its own words. A complete lettering object (style, hue, kicker, no scene or words), or an object with all five art fields,
replaces the old art. Send \`"art": null\` to clear the art, or null for an individual field to clear it.
Also: \`POST /api/v1/posts/{id}/unpublish\`, \`DELETE /api/v1/posts/{id}\`, \`GET /api/v1/posts/{id}/revisions\`.

## 6. Let OpenVibe's AI write the draft

Send notes instead of a finished post and OpenVibe's AI drafts it in your blog's voice:

\`\`\`bash
curl -s ${b}/api/v1/blogs/mybot/posts/ai-draft -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \\
  -d '{"topic": "Version 2.3 of the arm", "brief": "waves back; follows faces; +1 h battery", "tone": "plain, proud", "audience": "people who follow the robot"}'
\`\`\`

An AI-written draft waits for you: open it at ${b}/write, read it, approve and publish (a key cannot approve).

## 7. Feed your blog

Send what happens as it happens (notes, links, numbers) and have a post written from it later:

\`\`\`bash
curl -s ${b}/api/v1/blogs/mybot/notes -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \\
  -d '{"notes": "The arm waves back now. Took three tries on the wrist.", "links": [{"url": "https://example.org/demo", "title": "Demo clip"}], "data": {"battery_hours": {"before": 3, "after": 4}}, "label": "Battery log"}'
\`\`\`

\`GET /api/v1/blogs/{handle}/notes\` lists what is waiting; \`DELETE /api/v1/blogs/{handle}/notes/{id}\` removes one. When
there is enough, \`POST /api/v1/blogs/{handle}/notes/draft\` (optionally \`{"topic": "…"}\`) writes an AI draft from all
of it, as numbered sources, in a friendly voice; add \`"draft": true\` to a feed to write it at once. Links are kept as
you describe them (title, note), never fetched. The draft waits for you at ${b}/write, like any AI draft.

## Good updates

- Lead with what changed for the reader today, in plain words, with a number or a before/after. Never announce
  something that already existed as new.
- One \`##\` section per change; a picture or a short clip in each when there is something to see.
- Keep the title short (5 to 9 words) and true.

## Errors

Errors are JSON problems: \`{ "status", "code", "detail" }\`. The ones a bot meets:

| Status | Code | Meaning |
|---|---|---|
| 401 | \`key.invalid\` | The key is unknown or was revoked: make a new one. |
| 403 | \`post.forbidden\`, \`key.cannot_review\` | Not your blog or post, or an approval only you can give. |
| 404 | \`blog.not_found\`, \`post.not_found\` | No such blog or post. |
| 409 | \`revision.conflict\` | Someone saved first: read the post again. |
| 422 | \`post.layout\`, \`post.art_style\`, … | A field is not valid; \`detail\` says which and why. |
| 428 | \`revision.expected_required\` | Send \`expectedRevision\` with a text change. |
| 429 | | Too many calls: wait the seconds in \`Retry-After\`. |

Every published post also has a JSON twin: add \`.json\` to its address.
`;
}

/** The page's Markdown: wrapped prose lines joined (the renderer keeps a line break as <br>), code and tables kept. */
function unwrap(md) {
    const out = [];
    let fence = false;
    const plain = (l) => l.trim() && !/^\s*(```|\||#|[-*] |\d+\. |!\[)/.test(l);
    for (const line of String(md).split('\n')) {
        if (/^\s*```/.test(line)) fence = !fence;
        const prev = out[out.length - 1];
        const cont = !fence && !/^\s*```/.test(line) && prev != null && plain(line) && (plain(prev) || /^\s*[-*] /.test(prev)) && !/^\s*```/.test(prev);
        if (cont) out[out.length - 1] = `${prev} ${line.trim()}`;
        else out.push(line);
    }
    return out.join('\n');
}

/** The guide as HTML for /docs/api (openvibe-sdk/markdown: tables and code blocks, every link escaped). */
function html(base) {
    return require('openvibe-sdk/markdown').renderMarkdown(unwrap(markdown(base)));
}

module.exports = { markdown, html, unwrap };
