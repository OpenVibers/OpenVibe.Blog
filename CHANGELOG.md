# Changelog

## Unreleased

- **A post's pictures open and close with the post.** A picture sent for a post (`POST /api/v1/posts/:id/images`, or a picture
  sent to `/files`) is kept in OpenVibe.Media no wider than the post: private for a draft, members-only or private post. It then
  follows the post like a file does: published for everyone it opens (`unlisted` for an unlisted post, `public` for a public
  one), taken back, made members-only, deleted or taken off the post it closes. Only open posts of the picture's own blog count
  (`blog_file_visibility.blog_id`, migration 0031), so an id attached by hand elsewhere opens nothing; an object Blog did not
  keep for a post is never touched. A figure saved in a draft now shows once the post is out. `test/post-image-audience.test.js`.
- **A post's date is the reader's own.** The day and the time a post first went out are written in the reader's time zone and clock
  (the device's, or the one chosen for OpenVibe); the day stood in UTC, so a post of January 1, 7:05 PM said January 2. A revision
  never changes it, and "Updated" is not said where both days are one for the reader. Without script it says UTC.
  `test/post-time-zone-chrome.test.js`.
- **A post's files open and close with the post.** A file attached with the role `file` is public in OpenVibe.Media only while
  a post that has it is published for everyone. Publish, unpublish, members-only or private, delete, the Share sheet and
  taking a file off a post queue it in the change's own transaction (`blog_file_visibility`, migration 0030). The worker then
  tells Media (`PUT /api/v2/blog/objects/:id/visibility`, OpenVibe.Media #1057) through the SDK's objects client, and asks
  again after 15 s, 30 s … 30 min while Media is slow. A publish never waits for Media. Until the file is open, the post page
  says "On its way" instead of linking to nothing; a file a review closed says "Not available". A covered file's original
  is never attached, so it stays private. `server/domain/file-visibility.js`; `test/file-visibility.test.js`.
- **Two blocks for code.** `:::request` shows a call to an API and its answer as one card, with Copy as curl, fetch or Python (a key in
  it is shown as YOUR_KEY); `:::terminal` types itself once when it is first seen (openvibe-publishing v1.23.0). The cards on the home
  page and in lists say the reader's own day (openvibe-shared v4.612.0).
- **Code in a post is in colour.** A fence takes a title, lit, added and removed lines, numbers, wrap, a fold, a check for
  mistakes and a caption after its language; marks in the code's own comments put words under a line or a wavy line under a
  word. A terminal, code in a sentence (`` `const a = 1`{js} ``), words lit as with a marker (`==words==`). Copy gives the clean
  code and every line has an address. Feeds and the JSON twin keep the plain code. `GET /api/v1/blocks` lists it under
  `writing`; the API guide has a Code part. openvibe-shared v4.610.0, openvibe-publishing v1.22.0. `test/post-code.test.js`.
- The date under a post's title stands on the line of its words (it was 4 px too high), and the view count there is words, not a
  plate with the dot inside it.
- **Any file for a post, with what is in it.** `POST /api/v1/posts/:id/files?name&title&caption&size&cover&allow_personal`
  takes the file's bytes (any type, 25 MB, also with a blog key), reads it with openvibe-shared/files' `readSafe` (its own
  thread, a hard stop), keeps it in OpenVibe.Media with its name and type and attaches it with the role `file` (only this
  door may give that role). The answer is `{ file, findings, attachment, block }`. E-mail addresses, IPs, phone and card
  numbers are refused with what, how many and where, never a value; `cover=1` attaches a copy made by `coverSafe` and keeps
  the original private; `allow_personal=1` takes it as it is. Keys, tokens and programs are refused always. A draft's file
  is private in Media. A picture sent here is taken as by `/images`. The API guide has a Files part, each example tried.
  `server/domain/post-files.js`; `test/post-files.test.js`.
- **A post can look like a report, a guide or a story.** A revision's new `look` field (beside `layout` and `art`) is a
  preset (`story`, `devblog`, `report`, `evidence`, `guide`, `data`, `note`) with knobs over it: accent, width, font,
  density, contents, numbers, opening, shelf and backdrop. It goes through POST and PATCH (kept or cleared as art is),
  the preview, the JSON twin, /openapi.json, the API guide and the editor's new Look card (a small picture of each preset,
  then the knobs). A report keeps its facts, contents and files at the side; on a phone they are one fold above the text.
  Its styles are in `public/css/looks.css`, loaded only by a post with a look. A post without a look renders byte for
  byte as before. Files with the role `file` stand on the look's shelf. `server/domain/looks.js`, `server/render/pages.js`,
  `server/render/editor.js`; `test/post-looks.test.js`, `test/post-looks-api.test.js`, `test/post-looks-chrome.test.js`.
- **The home opens faster on a phone.** The home's post cards are blocks of openvibe-shared's fold (docs/fold.md): on a
  fresh visit a card far below the first screen keeps its place and is drawn when the reader comes near it. They were
  most of the home's blocked time at 390 px with the processor 4x slower; no card is on the first screen at 390, 768 or
  1280 px. Every card, title and link stays in the HTML; a reload, an #anchor, Tab, Ctrl+F and printing open them all.
  `server/render/home.js`, `public/js/blog-index.js`, `public/css/blog.css`; `test/home-fold-chrome.test.js`.
- **Drafts are written once, also after a restart.** A week's devblog that a restart or deploy interrupted is written by
  the next tick or the owner's retry once its 30-minute reservation is over, instead of answering "already being
  written" for good; a run that comes back late makes no second post. "Write a draft from the notes" claims the notes
  before asking the AI, one draft from a blog's waiting notes at a time, so a double click, a retry or MCP beside the web
  form pays for one run and makes one draft, and never takes the next 50 notes while the first draft is written; a
  failed run gives the notes back, and a claim a stopped process left frees them after three hours. Notes a draft holds
  still count toward a blog's 200 unused notes, so a refused draft never leaves more than 200. A post's Share sheet
  answers only people who may still edit the post on its blog, so an author the owner removed no longer changes who
  reads the drafts and posts they wrote there. `server/devblog/index.js`, `server/domain/notes.js`, `server/sharing.js`;
  `test/devblog-resumes-after-restart.test.js`, `test/notes-draft-once.test.js`, `test/share-sheet-blog-members.test.js`.
- Automatic drafts resume without repeated failures. See [behavior and release order](docs/agents-failures.md).

- **Views on every post** (the owner, 12-25: "add the views feature to everything else, like pastes and posts"). Every
  card of a published public post (the home's banner, art cards and members' cards, a blog's index, the devblog, tag,
  category, series and writer pages) carries `data-ov-view="blog:post:<id>"`, the ref Network's feed already counts a
  post under, and its meta line shows the eye and the public number (openvibe-shared 4.532.0 `ov-views.js`, pinned).
  A post's own page shows its number with the date and says `data-ov-view-open="blog:post:<id>"` on its `<main>`:
  Shared opens it once, also when Boost swaps the next post in without a load, and stops it when the page is left, so
  the post left behind no longer sends 5 s and 60 s while the next one is read. Blog has no script of its own that
  calls `OpenVibeViews.open` (the owner's rule, 12-25). Unlisted, members-only and private posts, drafts and previews
  carry no ref and show nothing. On a phone the banner's long date and its tag already fill the line, so the banner's
  number stands beside Read more. A suspended blog's post, which only staff can open, counts nothing either.
  `server/render/views.js`, `server/render/layout.js`; `test/views-everywhere.test.js`.
- **The home's next page is art cards** like its first. `/?page=2` was a blog's plain post list, so the script that adds
  the next page in place found no card, added nothing and removed the Next page link; a tab's next page also lost its
  tab. It is now the index's cards alone, with its tabs and filter. `test/devblog-index.test.js`.
- **An unpublish during a scheduled publish no longer leaves a published draft** (the owner, 12-24). A job the worker
  has already claimed can't be cancelled, and it runs. An unpublish or a cancel of the schedule sent while that
  publish was running read the post as still scheduled and set it back to a draft, while Search and the feeds had it
  published. A scheduled unpublish running beside it did nothing, so the post went live after its unpublish had run.
  `unpublish`, `applyUnpublish` and `cancelSchedule` now read the post `FOR UPDATE`. They wait for the publish, then
  unpublish what it wrote, or (a cancel that came too late) leave it published. A job claimed but not yet run was
  still published after an unpublish, a cancel or a delete, and a job whose worker died after publishing ran again
  when its lease ran out and put an unpublished post back: these now also stop the claimed job (a cancel only one
  that has not taken effect), and the worker does nothing for a stopped job. `server/domain/posts.js`;
  `test/unpublish-schedule-race.test.js` (the claimed-job cases on PGlite too, the races on PostgreSQL, `npm run test:pg`).
- **A person's "no" to AI training reaches their posts** (the owner, 12-24). When a person turns off "Use my public
  posts for AI training" on OpenVibe.Network, their post, its Markdown twin and `.json`, their author pages, a list or
  feed that carries their post, and the API feed say `noai, noimageai` (header and robots meta; the twin
  `ai-train=no`), and `llms-full.txt` leaves the post out. A post is everyone who wrote it: its author, each person
  whose revision it holds, and each section credited to an account; one "no" is enough. A member blog's own front and
  its feeds also say no when one of its owners did, with no post on it or only another person's. Blog reads the switch with
  `openvibe-sdk/ai-training` and hears `network.ai_training.changed` on `/internal/events`; Network not answering
  is a no. Pages stay public, indexed and in the sitemap. `llms-full.txt` is cached five minutes (was an hour).
  Shared 4.505.0. Needs the Network grant `[blog, network.ai_training.read, openvibe.network]`.
  `server/domain/ai-training.js`; `test/ai-training.test.js`.
- **Automatic post titles say what a visitor can do now** (the owner, 12-23). A title over 60 letters, with a label
  before a colon ("Dev Blog: …"), a developer's word (fallback, tagline, suite, schema, chars, "…-first"), code (a path,
  a file or a name in code at its dot: "layout.js", "posts.create", "2.4.1"), or a commit message said again is refused:
  the Patch notes writer files no draft with it (`writer_title`), a draft filed before this check cannot be published
  until a person fixes it (`title.not_for_visitors`), and the weekly devblog takes the first of the writer's names that
  passes, or makes no draft (422 `devblog.title`, the owner may retry). A week of tests or regression suites is no
  devblog; a week that lets you "log in" some new way still is. `server/patch-notes/text.js`, `review.js`, `index.js`,
  `draft.js`, `server/devblog/index.js`; `test/post-titles.test.js`.
- **An old address stays its post's for good** (the owner, Ask 48, 12-19). A post's author changes its address in the
  editor (or `PATCH /api/v1/posts/{id}`); every old one, in any case, still 301s to the newest. An address another
  post of the blog has, had, or had when it was deleted is now refused in plain words (409 `post.slug_taken`,
  nothing of that save is kept) instead of quietly becoming `-2` or taking over the old link; an address made from a
  title skips those too; one asked for by `POST /api/v1/blogs/{handle}/posts` is refused the same way, and no draft
  is made. A new post no longer frees an old address's redirect. `npm run seed` finds its post by its old address
  after an owner renamed it, so a rerun makes no numbered copy. A post the previous release put on a deleted post's
  address keeps it (a retitle stays there) and may go back to it. `server/domain/posts.js`, `server/seed.js`;
  `test/slug-history.test.js`, `test/slug-media.test.js`, `test/seed-ops.test.js`.
- **A due scheduled publish checks who scheduled it** (plan card 34, SRC-04). Before the job publishes, the person
  who scheduled it must still be able to publish that post on that blog, by their membership at that moment (a
  sign-in role such as staff can't be proven then and doesn't count). Removed, made an author of someone else's post,
  or the blog suspended: the post stays non-public, and after the job's retries it is a draft again with
  `blog.schedule.failed`. The same holds for a person whose account was erased since, and for a job a service made
  for a person (X-OV-Origin ai; `blog_schedule_requesters.acting_subject`, migration 0025). Scheduling a publish now
  needs that same membership (a sign-in role alone gets 403 `schedule.publisher_forbidden` instead of a job that
  would fail), and setting the same time again over a job that would be refused makes a new job of one's own. A job
  with no person on record runs as before. `server/domain/posts.js`; `test/schedule-authority.test.js`.
- **A post's parts follow a light theme** (plan 133, UI note #2628). Under Bright, Daylight or any light theme the
  devblog parts' floor, prose panel, links, headings and quotes take the theme's colours instead of the dark slab;
  dark themes look as before. `public/css/blog.css`; `test/devblog-light-panels-chrome.test.js`.
- **The devblog look** (the owner, 11-28: updates "beautiful and extravagant", shared across sites and bots). The home
  opens with the newest post as a poster banner (its title drawn as art, the date, the summary, Read more), then square
  tabs and art cards; the pitch for writing your own follows the posts. The official blog's posts render as a devblog:
  the title as poster art over the post's picture, the intro in a panel, one part per heading with its tag, its author
  and its picture (a screenshot) blurred behind a dark panel. All of it is openvibe-shared/devblog (4.348.0), the kit
  every site and bot shares; `devblog.css` is on every page. `layout: 'article'` keeps a post plain.
  `server/render/home.js`, `server/render/pages.js`, `server/render/layout.js`, `public/css/blog.css`;
  `test/devblog-layout.test.js`.
- **A bot's journal, or anyone's post, in that look**: `POST /api/v1/blogs/{handle}/posts`, `PATCH /api/v1/posts/{id}`
  and `POST /api/v1/blogs/{handle}/posts/ai-draft` take `layout` ('devblog' | 'article'), `art` ({ style: slab | neon
  | blueprint | stamp | chrome, hue, kicker }), `site` (the site or bot it is about: its colour) and `sections`
  ([{ heading, author { name, url, avatar } }]); a wrong value is a 422. A bot with its person's token posts its
  journal, or hands its notes to "Draft with AI" in one call. `server/domain/posts.js`, `server/domain/ai-drafts.js`,
  `server/http/openapi.js`; `test/devblog-api.test.js`.
- **Auto-publish** (`BLOG_AUTO_PUBLISH=on`, `BLOG_AUTO_PUBLISH_DAYS`, default 3): a finished day's Patch notes draft
  that passes every check but a person's approval is approved by OpenVibe's AI editor (an `ai_editor` review under
  `svc:blog-editor`, labelled "Checked by OpenVibe's AI editor", never a person's) and published by the blog's owner.
  A banned phrase, sex acts or porn, a broken link, a missing alt text or a [TODO] still keeps it a draft; today's
  draft waits for its fold. 146 drafts had piled up waiting for a person. `server/patch-notes/index.js`,
  `server/patch-notes/review.js`, `server/domain/posts.js` (`reviewAsEditor`, not on HTTP), `server/changelog.js`;
  `test/patch-notes-auto-publish.test.js`.

- The editor's picture search and "Make an image" now call OpenVibe.AI's one shared image task (`image.picture`):
  find keeps the licence, author and source page and stores the picture in Media for the blog; make returns a Media
  reference and the caption credit "Made with AI (<model>)". The browser no longer asks Openverse or Commons, and their
  hosts are gone from the content security policy. `server/domain/ai-drafts.js`, `server/http/editor.js`,
  `public/js/blog-editor.js`; `test/image-task.test.js`.
- Weekly devblogs use the content.devblog AI agent and blog.devblog.write task: meaningful merged changes, stored screenshots, rich blocks, and a person-only review gate. Owner requests and the opt-in scheduler share durable weekly reservations. Per-site and network indexes use the first figure and summary; the back-catalogue script defaults to a read-only dry run.
- The network changelog's entries carry `kind` (new, better, fixed or internal), one to three fixed `areas` and the
  subject in `plain` words. Library pins, merges and test/docs/CI-only work become internal without a model; the rest
  is tagged by OpenVibe.AI's `blog.changelog.tag` task. `GET /api/v1/changelog` filters by `kind`, `area` and `q` and
  returns facets and the vocabulary; `GET /api/v1/changelog/devblog?service=` answers a site's newest devblog post
  (title, teaser, date, hero image, URL) for the home card and /updates. `scripts/backfill-changelog-tags.js` tags
  existing entries, dry run first.

- The screenshot pass, from the Blog's side (plan L9, devblog §3.3): when the patch notes are drafted, Blog reads the shots
  OpenVibe.Host captured (the newest one taken before the release and the first one taken after it, per page and viewport).
  When the two differ by more than 0.5 % of the pixels, both are attached to the draft (before, after) with the alt text and the
  caption of §3.3; when they do not, only the shot after the release is attached; when there is no shot, the draft keeps its
  "No screenshot" line. A person still reviews the draft; nothing publishes itself.

- Patch notes: one waiting draft per day (2026-11-02). A person reviews every Patch notes post, and drafts filed every
  few hours piled up faster than anyone could read them (27 waiting, none published since v2). A batch whose day
  already has a waiting draft nobody has touched is folded into it: a fresh draft from all of the day's commits, the
  old one soft-deleted, so a reviewer opens one post per day. Each tick folds the backlog the same way. A draft a
  person edited or reviewed is never folded.
- Account export and deletion (ADR-033): `POST /internal/events` (loopback, `BLOG_EVENTS_SECRET`) answers network.account.export_requested and network.account.deleted through `server/domain/account-data.js` over `openvibe-sdk/account-data` (SDK v0.37.0, was v0.35.0).
  - **Their own blog:** its posts are removed and the blog closed.
  - **Elsewhere:** their posts stay without their id.
  - **Deleted:** memberships, drafts and the name cache.
  - **Kept:** reviews.
  - Migration `0002_account_erasure.sql` adds `account_data_events` and lets only the erasure transaction clear the author on the append-only revisions and citations. The two subscriptions are created at boot. `test/account-data.test.js`.
- openvibe-contracts moves from v0.79.0 to v0.97.0 (pin, lockfile and `node_modules`); nothing in the range breaks Blog, and the contracts' own service check is green. All twelve `blog.*` ids are now defined by the release, so `server/auth/capabilities.js` drops its local fallback for proposed ids and sends every check through the library's grant rule; `test/capabilities.test.js` pins that every guarded id is defined and that exact, prefix, denied and unknown ids answer as `capabilities.check()` does. README and STATUS.json name v0.97.0.
- Every page is rendered through `openvibe-publishing/layout` (v1.2.0, on `openvibe-shared/shell` v2.6.0): the head, the Frame, the noscript navigation, the footer and its init come from the shared document; robots and the canonical still come from the indexability gate's decision, and a blog's theme preset stays on its content surface. The shell adds `web-runtime.js`, so the home page's JS budget is raised to 5 files, 245 KB, 59 KB brotli (measured 239.1 KB, 56.3 KB brotli; 212.2 KB, 49.9 KB before).
