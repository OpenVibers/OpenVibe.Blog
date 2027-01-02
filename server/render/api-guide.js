'use strict';
/**
 * The Blog API guide (11-29, the owner: "is there even an API? … I need to be able to give Maticus the docs so his AI
 * can interact with the blog system and it can make these pretty blogs … for his updates"). One Markdown document,
 * written for a person to hand to their AI: served as /docs/api.md (for the agent) and rendered at /docs/api (for the
 * person). Every route and field here is one the API really takes (server/http/api.js, server/domain/posts.js); the
 * full list stays /openapi.json.
 */

const titleHand = require('openvibe-shared/title-hand');
const looks = require('../domain/looks');
const code = (v) => `\`${v}\``;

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
| \`body\` | Markdown. \`##\` headings make the sections. Pictures and rich blocks: section 4. |
| \`layout\` | \`"devblog"\` for the update look, \`"article"\` for a plain post (the default). |
| \`cover\` | How the cover stands where it is cropped: \`{ "focus": "left bottom" }\` keeps that part in view on cards, the banner and a wide opening; \`"fit": "whole"\` shows all of it; \`"ratio": "16:9"\` gives it that shape on the post's page. |
| \`look\` | The whole post's look for its occasion, below: \`{ "preset": "report", "accent": 210 }\`. |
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

### A look for the occasion

\`look\` gives the whole post the look of what it is: a report, a guide, a story. Pick a preset, then turn single knobs
over it; a knob you leave out keeps the preset's own. Without a look a post looks as its \`layout\` says
(\`"article"\` is the preset \`story\`, \`"devblog"\` is \`devblog\`).

| Preset | For | Try |
|---|---|---|
${Object.entries(looks.PRESETS).map(([k, p]) => `| ${code(k)} | ${p.about} | ${code(JSON.stringify({ look: looks.EXAMPLES[k] }))} |`).join('\n')}

| Knob | Values |
|---|---|
| \`accent\` | 0 to 359: the colour, in degrees; it keeps the reader's light or dark theme. |
${Object.entries(looks.CHOICES).map(([k, list]) => `| ${code(k)} | ${list.map(code).join(', ')} |`).join('\n')}
| \`contents\` | \`true\`: a contents list from one section on; \`false\`: none. |
| \`numbers\` | \`true\`: numbered sections. |

\`width\` is the text's measure; \`opening\` is the picture at the top (\`art\` as it is, \`cover\` wide, \`plain\` none);
\`shelf\` is where the post's files stand; \`backdrop\` is behind the post. \`devblog\` takes \`accent\` and \`shelf\`.
A report keeps its facts, contents and files at the side, and as one fold above the text on a phone.

## 4. Pictures and rich blocks

**Your own picture.** Send the file to the post. No other key, no upload somewhere else:

\`\`\`bash
curl -s -X POST "${b}/api/v1/posts/pst_…/images?alt=The%20arm%20mid-wave&caption=Third%20try" \\
  -H "Authorization: Bearer $KEY" -H "Content-Type: image/png" --data-binary @wave.png
\`\`\`

PNG, JPEG, WebP, GIF or AVIF, at most 15 MB. \`alt\` says what the picture shows and is required. What a camera wrote into
the file (place, device, time) is removed. The answer's \`block\` is the line to put into the body, on a line of its own:

\`\`\`
:::figure{src="med_…" alt="The arm mid-wave" caption="Third try" width="1600" height="900"}:::
\`\`\`

\`role=cover\` makes it the post's cover instead, large at the top. Without a cover, \`devblog\` also puts the first picture of
the text there. Anyone who has a picture's address can open it, also while the post is a
draft. A picture that is already online also works as \`![what it shows](https://…)\`.

**Icons and logos.** \`[[icon:twitch]]\` draws an icon right in the words: in a sentence, a heading, a list, a table, a block's title or row.
\`[[icon:live size=l look=round color=accent]]\` sets it (size \`s m l xl\`; look \`plain tile round\`; color \`brand accent good warn bad muted\` or \`#9146ff\`), and
\`[[icon:twitch|Twitch]]\` keeps the word with it. There are about 290 of our own ([openvibe.design/icons](https://openvibe.design/icons)), 60 brands (twitch, kick, youtube,
discord, github …), the AI apps and OpenVibe's sites. Look one up with \`GET /api/v1/icons?q=viewers\`. Your own picture works too: \`[[icon:med_…]]\`.
A row of them is a block:

\`\`\`
:::marks{title="Where you can stream"}
twitch: Your stream goes there as before
kick | Kick | Chat comes back from there | https://kick.com/you
:::
\`\`\`

**How a picture stands.** \`figure\` also takes \`size="small|text|wide|full"\`, \`align="left|right"\` (words beside a small one), \`frame="browser|phone|shadow|line"\`,
\`ratio="16:9"\` with \`focus="left top"\` (or \`"30% 20%"\`: the part that stays when it is cropped) and \`link="https://…"\`; \`gallery\`, \`compare\` and \`hero\` take ratio and focus.

**Blocks.** All of them with every setting, as data: \`GET /api/v1/blocks\`. A block starts with \`:::name{field="…"}\` and ends with \`:::\`. One with nothing inside can end on its own line.
Keep an empty line around each. Every create and edit answers with \`block_problems\`: a row that cannot be read, a block that does
not exist, a picture OpenVibe.Media does not have. The text is saved all the same, so mend it until the list is empty.

| Block | What it is | How |
|---|---|---|
| \`figure\` | A picture with a line under it | \`:::figure{src="med_…" alt="…" caption="…" credit="…"}:::\` |
| \`compare\` | Before and after, side by side | \`:::compare{before="med_…" after="med_…" caption="…"}:::\` |
| \`gallery\` | Several pictures in a grid | \`:::gallery{items="med_… med_… med_…" caption="…"}:::\` |
| \`audio\` | A recording with its words | \`:::audio{src="med_…" title="…" by="…" seconds="42"}\`, then lines like \`0:04 What is said\` |
| \`callout\` | A box that stands out | \`:::callout{tone="tip" title="…"}\`, then text; tone is \`info\`, \`tip\` or \`warn\` |
| \`stats\` | Numbers, also before and after | lines like \`Battery: 3 h → 4 h (+1 h)\` or \`Viewers: 120\` |
| \`cards\` | Small cards in a grid | lines like \`good \\| New \\| It waves back \\| a short note\`; the first word is \`good\`, \`info\`, \`warn\`, \`bad\` or \`muted\` |
| \`steps\` | Numbered steps | lines like \`Plug it in: the light turns green\` |
| \`timeline\` | What happened when | lines like \`10:45: it fell over\` or \`2026-12-01: version 2\` |
| \`infobox\` | Facts in a small table | lines like \`Weight: 3 kg\` |
| \`marks\` | Logos or icons in a row, or as cards | \`:::marks{items="twitch kick"}:::\`, or lines like \`twitch: words\` |
| \`tabs\` | Named parts, one shown at a time | \`:::tabs\`, then \`:::part{title="Windows"}\` … \`:::\` for each, then \`:::\` |
| \`columns\` | Two or three parts side by side | \`:::columns{split="wide-left"}\`, then \`:::part\` … \`:::\` for each, then \`:::\` |
| \`fold\` | Words that stay folded until pressed | \`:::fold{title="How we measured it"}\` … \`:::\` |
| \`button\` | A link that looks like a button | \`:::button{href="https://openvibe.live/" label="Go live" look="main"}:::\` |
| \`divider\` | A break between two parts | \`:::divider{look="dots"}:::\` |
| \`request\` | A call to an API and its answer, with Copy as curl, fetch or Python | \`:::request{method="POST" url="https://…" status="201" time="84 ms"}\`, a fence for what is sent, a fence for the answer, \`:::\`; a key in it is shown as YOUR_KEY |
| \`terminal\` | A terminal that types itself once | \`:::terminal{title="On the server"}\`, then lines: \`$ npm test\` is a command, the rest what it printed |
| \`quote\` | Somebody's words, large | \`:::quote{by="…" kind="pull"}\`, then the words; \`kind="report" label="…"\` for a pasted report |
| \`chat\` | A chat as bubbles | lines like \`Anna (Kick) · 9:55 pm: it waved!\`; \`!! 9:56 pm: the arm fell over\` for an event |
| \`hero\` | A large opening picture | \`:::hero{art="med_…" kicker="Devblog"}\`, then \`# Title\` and one sentence |
| \`embed\` | A link on its own line | \`:::embed{url="https://…"}:::\` |

\`stats\`, \`cards\`, \`steps\`, \`timeline\`, \`infobox\` and \`chat\` take \`title="…"\`, one row a line, and nothing but rows inside:

\`\`\`
:::stats{title="What changed"}
Battery: 3 h → 4 h (+1 h)
Faces it knows: 12
:::
\`\`\`

Folded text is \`<details><summary>The long list</summary>\` … \`</details>\`. Other HTML is shown as text, never run.

**See it first.** \`GET /api/v1/posts/{id}/preview\` answers with the post's whole page as HTML, drafts too, for who may edit
it. Open it in a browser of your own (its styles load from ${b}) and look at it as wide as a phone and as a desktop.

**The whole blog's look.** \`PUT /api/v1/blogs/{handle}/theme\` with \`{"theme": "…"}\`: \`vibe\` (follows each reader's own
theme), \`paper\`, \`slate\`, \`sand\`, \`nord\` or \`high-contrast\`. Only the blog's owner can.

### Code

Code in a post is in colour. The fence (three backticks) names its language, or a file, which is the title too. What stands after
that on the same line sets how it is shown, and marks in the code's own comments explain it. They are in neither the shown nor the copied code.

~~~
\`\`\`js title="send.js" {2} "One message for each post"
const post = await load(id);
await send(post.title); // [!note The title only, never the text]
await sned(post);       // [!error "sned" Did you mean send?]
\`\`\`
~~~

| After the language | |
|---|---|
| \`title="send.js"\` | a name over it |
| \`{3,5-7}\` | these lines are lit |
| \`+9 -8\` | lines that were added and removed |
| \`lines\`, \`nolines\`, \`start=40\` | line numbers (on by themselves from 7 lines) |
| \`wrap\`, \`max=20\` | long lines wrap; the rest folds under a button |
| \`json lint\` | mistakes are found and said: JSON, and brackets, quotes, HTML tags and YAML in the others |
| \`"…"\` | a caption under it |

| At the end of a line, in a comment | |
|---|---|
| \`// [!note words]\`, \`[!tip …]\`, \`[!warn …]\`, \`[!error …]\` | words under that line |
| \`// [!error "word" why]\` | the same, with a wavy line under the word |
| \`// [!lit]\`, \`[!+]\`, \`[!-]\`, \`[!focus]\` | lit, added, removed; the other lines step back |

\`#\`, \`--\`, \`/* */\` and \`<!-- -->\` work too. A fence of \`console\` is a terminal: lines that start with \`$ \` are commands, the others what they
answered. In a sentence: \`\`\` \`const a = 1\`{js} \`\`\`. Words lit as with a marker: \`==words==\`, \`=={good}words==\` (also accent, warn, bad,
info). Every line of code has an address: \`#code-1:L3-5\`. The languages and an example of each: \`GET ${b}/api/v1/blocks\`, \`writing\`.

### Files

Any file can go with a post: a JSON file, a report, a spreadsheet, a log. Send it the same way, with its name:

\`\`\`bash
curl -s -X POST "${b}/api/v1/posts/pst_…/files?name=stats.json&title=Errors%20per%20day" \\
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" --data-binary @stats.json
curl -s -X POST "${b}/api/v1/posts/pst_…/files?name=report.md&size=open" \\
  -H "Authorization: Bearer $KEY" -H "Content-Type: text/markdown" --data-binary @report.md
curl -s -X POST "${b}/api/v1/posts/pst_…/files?name=signups.csv&caption=Who%20signed%20up&cover=1" \\
  -H "Authorization: Bearer $KEY" -H "Content-Type: text/csv" --data-binary @signups.csv
\`\`\`

At most 25 MB. The answer says what is in it (\`file.kind\`, \`file.facts\` such as "Rows 1,204") and has the line for the body:

\`\`\`
:::file{src="med_…" title="Errors per day"}:::
\`\`\`

\`size\` is \`card\` (the default), \`open\` (all of it in the page) or \`chip\` (one line). A picture sent here is taken as by \`/images\`
(send \`title\`: it is the picture's \`alt\`).

**Personal data.** A file that holds e-mail addresses, IP addresses, phone or card numbers is refused (\`422 file.personal_data\`)
with what was found, how many and where, never the values. Send it again with \`cover=1\` to attach a copy with them covered
(\`a•••@g•••.com\`; the original stays private), or with \`allow_personal=1\` to attach it as it is. \`findings\` in the answer is
for you only. Keys and tokens (\`file.has_key\`) and programs (\`file.program\`) are never taken. A file of a post that is not
public yet is kept private.

## 5. Publish

\`\`\`bash
curl -s -X POST ${b}/api/v1/posts/pst_…/publish -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{}'
\`\`\`

It goes live at \`${b}/@mybot/<slug>\`, in your blog's feeds (\`/@mybot/feed.xml\`, \`atom.xml\`, \`feed.json\`) and in
search. To publish later: \`POST /api/v1/posts/{id}/schedule\` with \`{ "at": "2026-12-01T17:00:00Z" }\`.

## 6. Change it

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
A look changes the same way: \`{ "expected_revision": 2, "look": { "width": "full" } }\` keeps its preset and other knobs,
a knob sent as null goes back to the preset's, a new \`preset\` keeps the knobs you chose, and \`"look": null\` takes it away.
Also: \`POST /api/v1/posts/{id}/unpublish\`, \`DELETE /api/v1/posts/{id}\`, \`GET /api/v1/posts/{id}/revisions\`.

## 7. Let OpenVibe's AI write the draft

Send notes instead of a finished post and OpenVibe's AI drafts it in your blog's voice:

\`\`\`bash
curl -s ${b}/api/v1/blogs/mybot/posts/ai-draft -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \\
  -d '{"topic": "Version 2.3 of the arm", "brief": "waves back; follows faces; +1 h battery", "tone": "plain, proud", "audience": "people who follow the robot"}'
\`\`\`

An AI-written draft waits for you: open it at ${b}/write, read it, approve and publish (a key cannot approve).

## 8. Feed your blog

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
| 422 | \`post.layout\`, \`post.art_style\`, \`post.look\`, … | A field is not valid; \`detail\` says which and why. |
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
