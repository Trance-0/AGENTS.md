# opencode plugins

The personal dsh / Codex plugins, rewritten as native opencode plugins. Each is
a TypeScript module under `plugin/` exporting a `Plugin` function; shared logic
lives in `lib/`.

| Plugin | Ports | Tools |
| --- | --- | --- |
| `session-manager` | dsh `session-sync`, codex `session-importer` | `session_scan`, `session_search`, `session_list`, `session_read`, `session_import`, `session_sync_all`, `session_projects`, `session_register_projects`, `session_status` |
| `bark-notify` | dsh `dsh-bark-notify` | `bark_send`, `bark_state`, `bark_set_mode`, `bark_set_type`, `bark_profile`, `bark_preview`, `bark_device`, `bark_flush` — plus an `event` hook |
| `cpa-usage` | dsh `cliproxy-quota` | `cpa_quota`, `cpa_models`, `cpa_config` |
| `task-queue` | dsh `task-runner` | `task_create`, `task_list`, `task_update`, `task_run`, `task_retry`, `task_resume`, `task_sync` — plus `session.created` / `session.idle` / `session.error` hooks |
| `model-fallback` | — | CPA Chat Completions failover to configured loopback `local-vllm`; transport/status routing only, no tools |
| `session-rename` | — | `session_rename`, `session_rename_preview`, `session_rename_state` — plus a `session.idle` hook |
| `plugin-manager` | codex `persistent-plugin-manager` | `plugins_status`, `plugins_dashboard`, `plugins_set`, `plugins_toggle`, `plugins_action`, `plugins_versions` |

## Install

opencode auto-discovers any `*.ts` in `~/.config/opencode/plugin/`. This repo is
linked in rather than copied, so edits here are live:

```powershell
cmd /c mklink /J "$env:USERPROFILE\.config\opencode\plugin" "<repo>\opencode\plugin"
cmd /c mklink /J "$env:USERPROFILE\.config\opencode\lib"    "<repo>\opencode\lib"
cmd /c mklink /J "<repo>\opencode\node_modules" "$env:USERPROFILE\.config\opencode\node_modules"
```

The third junction lets the plugins resolve `@opencode-ai/plugin`, which opencode
installs into its config directory. Junctions are used instead of symlinks
because they need no administrator rights.

## Where to see and control them

opencode has **no plugin settings panel and no web UI**. Settings only has
Agents, Commands, MCP, Models, Permissions, Providers and Shortcuts — plugins
are deliberately not configurable from the interface.

**To see them:** the status indicator in the session footer opens a popover with
a **Plugins** tab. It lists `config.plugin` from `opencode.json` and nothing
else — auto-discovered files in `plugin/` never appear there, which is why the
tab reads "Plugins configured in opencode.json" when the key is absent. Listing
the files explicitly makes them show up:

```json
{ "plugin": ["file:///C:/Users/<you>/.config/opencode/plugin/bark-notify.ts"] }
```

This is display-only and does not double-load them: the config loader requires a
`default` export carrying an `id`, and these plugins use named exports, so it
skips them while the directory scanner still loads them once.

Because that surface is so thin, `plugin-manager` supplies its own — see below.

## plugin-manager: settings dashboard and soft hot-plug

Ports the codex `persistent-plugin-manager` panel. Two surfaces over one
registry:

- **Dashboard** — `plugins_dashboard` returns a `http://127.0.0.1:141xx` URL.
  Every plugin's settings, status and actions, with toggles.
- **Tools** — `plugins_status`, `plugins_set`, `plugins_toggle`,
  `plugins_action`, so the same control is reachable from GUI chat.

### Enable / disable without restarting

opencode never unloads a plugin, so disabling is cooperative: a disabled plugin
stays resident but gates its own hooks and actions on `Registry.isEnabled`.
Toggling takes effect immediately and persists in `plugin-manager.json`.

This is genuine suppression, not cosmetic — a disabled `bark-notify` sends no
push, and a disabled `cpa-usage` performs no network probe.

### Adding settings to a plugin

Plugins self-describe, so the dashboard never needs changing:

```ts
Registry.register({
  id: "my-plugin",
  title: "My Plugin",
  description: "…",
  settings: async () => [{ key: "mode", label: "Mode", type: "select", value, options }],
  update: async (key, value) => { /* validate + persist */ },
  status:  async () => [{ label: "queued", value: 3, tone: "warn" }],
  actions: { test: { label: "Send test", run: async () => "sent" } },
})
```

Field types are `boolean`, `string`, `number` and `select`. A new field appears
in both the dashboard and `plugins_set` with no other edits.

### Dashboard layout

A sidebar lists **Home**, every plugin, and every config file. Below 860px —
including when the window is docked beside the opencode GUI — it collapses to an
off-canvas drawer behind a hamburger button.

**Home** shows the plugin-manager's own attributes plus a list of the config
files. **Plugin** pages carry four tabs — **Info**, **Logging**, **Settings**
and **Version**. **Config** pages open the editor.

Panel and version rows each span the full width rather than tiling two to a
row: a task carries a title, a status, a model and its usage, and none of that
fits legibly in half a column.

A panel renders as **cards**, a **tree**, or a **table**. Cards suit items that
differ from one another; a table suits a homogeneous list, because the shared
fields become columns that can be compared down the page instead of labels
repeated on every card. A table row may carry switches bound to a column, which
is what lets a matrix — devices against notification types — be one grid rather
than one collapsed section per row.

The **Logging** tab filters by minimum severity — `all`, `info`, `warn`,
`error`. It is a *minimum*, not an exact match, so selecting `warn` keeps
errors visible; hiding them while looking for problems would be backwards.

One renderer serves every plugin's Logging tab. On the **plugin manager** it
merges all of them into a single time-ordered stream, each line tagged with the
plugin that wrote it: the manager owns the others, and a misbehaving background
job is easier to spot next to what else was happening than on a tab you would
have to already suspect. Plugins append with `Logs.log(id, message, level)` as
well as to opencode's own stream, because that stream cannot be read back.

Every plugin announces itself once per process with the configuration that
decides its behaviour — the model it will use, how many subscribers it has,
whether a key is missing — so a plugin that is loaded but inert says so instead
of looking identical to one that is working. The line is guarded on
`globalThis`, since opencode instantiates a plugin once per project and 40+
copies of the same announcement would bury everything else.

### Persistent logs

Every line also goes to a file, one per plugin per day:

```
~/.local/share/opencode/plugin-logs/<plugin>/<plugin>-<YYYY-MM-DD>.log
```

A dropdown on the right of the filter row selects which day to read; the
default, **Latest (live)**, is the in-memory tail and the only view that
updates as the process runs. Days are listed as dates — `2026-09-21 (today)` —
rather than filenames, since which file holds them is an implementation detail.

The buffer alone was not enough: it dies with the process, which is exactly
when a log matters most, because the run that ended badly is the one worth
reading. Records follow the repository's logging convention — one per line,
`<ISO timestamp> <LEVEL> <message>` — so the files stay greppable. A multi-line
message has its continuations indented, which keeps "a record starts at column
zero" true and lets `grep -v '^ '` separate records without parsing.

Files older than 30 days are deleted on the first write of each day. Writes are
best-effort: a full disk or a read-only data directory degrades to the buffer
alone rather than breaking the plugin that was trying to log. Clearing the view
empties the buffer only — an operator quietening a noisy tab should not destroy
the record of what happened.

### Appearance

The dashboard's **Settings** tab has an *Appearance* section: `dark`, `light`
or `system` (which follows `prefers-color-scheme`), plus an accent for each
palette. The mode is written onto `<html>` server-side, so the right palette is
painted on the first frame rather than flashing the wrong one; the theme is
re-read per request, so a change needs only a reload.

Accents are a fixed named set rather than a free-form colour, each pre-checked
against both palettes. An arbitrary hex value very easily produces text that
cannot be read against its own background.

The **Version** tab shows the installed build alongside a **Published release**
section carrying the notes from that release's GitHub body, when it published
any, with a link to the release page. Those notes are the release's own — the
manifest's `notes` describe the *installed* build, which for a beta is not the
same thing.

### Panel types

A panel is either `cards` (the default) or `tree`.

`cards` lays `items` out in a grid, optionally filtered by chips.

`tree` renders `groups` as collapsible headers and asks the panel's `children`
resolver for one group's rows the first time it is opened:

```ts
{
  key: "projects",
  type: "tree",
  title: "Projects",
  items: [],
  groups: [{ id, title, subtitle?, count?, fields?, expanded?, menu? }],
  async children(groupID) { return [ /* PanelItem[] */ ] },
}
```

`children` is a server-side resolver, not data. `Registry.snapshot()` strips it
before the payload is serialised, so it never reaches the browser and is only
invoked by an explicit request for one group. That is the whole point of the
type: a plugin listing hundreds of rows across dozens of groups would otherwise
build all of them on every poll.

A group's `menu` renders behind a `⋯` button as `button`, `prompt` or `select`
entries, each running one of the plugin's actions with `input` set — the same
convention as per-card `controls`.

An action reached this way should be declared `hidden: true`, which keeps it
off the Settings tab's button row. Those buttons take no argument, so an action
that needs one — a project to rename, a session to open — either does nothing
or acts on the wrong thing when rendered there. `hidden` does not restrict the
action itself; it only stops it being offered where it cannot be given what it
needs.

The rule of thumb: an action belongs on the button row only if it operates on
the plugin as a whole. `Send test push` and `Flush queue` qualify; `Rename
subscriber` does not, and lives on the subscriber's own row. Adding a record
belongs on the panel header, via `Panel.action`, since it acts on the list
rather than on any row in it. The menu is appended to `document.body` so a
poll cannot destroy it mid-click, and the poll is suppressed while it is open.

Open/closed state and loaded rows live at module scope in the client, keyed
`"<plugin>:<panel>:<group>"`, because `render()` rebuilds the pane wholesale
every five seconds.

### Choosing a model

A setting of type `model` is a model chooser with a throwaway chat window
attached:

```ts
...(await ModelPicker.fields({
  client, key: "model", label: "Rename model",
  current: config.model, noneLabel: "none — renaming off",
  description: "…", action: "chat-model",
}))
```

One field, not two. It was previously a `select` plus a separate "test this
model" action, which meant two controls for one concern and a reply that could
only be read on another tab.

The chat is collapsed until asked for, and each exchange runs in a scratch
session the server deletes immediately afterwards. The transcript lives in
memory on `globalThis` and is never written anywhere, so **nothing said while
testing a model is saved** — it exists to judge the model, not to be kept.
Because each exchange gets a fresh session, the transcript is replayed as
context, which is what makes the conversation continuous without persisting it.

### Search

A plugin that declares `search` gets a search box on its Info tab:

```ts
search: {
  placeholder: "Search every session…",
  async run(query) { return [ /* PanelItem[] */ ] },
}
```

Like `children`, `run` stays server-side — the snapshot advertises only the
placeholder — and is served by `GET /api/plugins/:id/search?q=`. The query is
in the URL so a search is shareable and cannot be mistaken for a mutation.

Results replace the panels while a query is active, since a search is a
question the user asked rather than state to be polled. Searching runs on
submit, not on keystroke, because a full-text scan is far too expensive to fire
per character. `render()` restores the caret and the in-progress value, so a
poll landing mid-word neither steals focus nor reverts what was typed.

A result carrying `hits` renders as a **search card** rather than a plain item:

- **Header** — title, directory and the usual fields; opens the session.
- **Body** — each matching message, role-tagged, with the terms highlighted and
  a **Fork here** button.
- **Footer** — tokens, cost and model, plus a count of matches not shown.

Highlight offsets are computed server-side and sent as `ranges`. The server has
already parsed the query — quoting, escaping, case-folding — so re-finding the
terms in the browser would be a second implementation of those rules, free to
disagree with the one that selected the rows. Marks are built as text nodes, so
a transcript containing markup is displayed rather than interpreted.

### URLs

Every page has its own address, so it can be bookmarked, reloaded, opened in a
second tab, or reached with back/forward:

| Route | Page |
| --- | --- |
| `/` | the plugin manager |
| `/plugin/<id>` | that plugin's Info tab |
| `/plugin/<id>/<tab>` | `info`, `logging`, `settings` or `version` |
| `/config/<file>` | the config editor for one file |
| `/session/<id>` | one opencode session and the tail of its transcript |

The server answers every non-`/api/` path with the same shell, which then
routes on the URL — that is what lets a deep link survive a direct load rather
than 404ing. Sidebar entries are real anchors, so middle-click and "open in new
tab" behave normally; a plain click stays a soft navigation.

Navigation renders from the already-loaded plugin list first and refreshes only
what the open page needs, instead of re-fetching every endpoint on each move.
The marketplace is only contacted when the Version tab is actually opened.

## Versioning

Every plugin declares its version in [`versions.json`](versions.json), the one
place a version is written. `lib/versions.ts` reads it, so the dashboard, the
release workflow and the marketplace all agree on one number.

Versions are `va.b.c`:

| Part | Meaning |
| --- | --- |
| `a` | Major. Only ever set by a human. |
| `b` | The stable line. `x.y.0` is a release. |
| `c` | Beta counter. Any `c > 0` is a local, unverified build. |

So `1.2.0` is stable and `1.2.1` is a beta on top of it. Promoting a verified
beta bumps `b` and resets `c`: `1.2.1` becomes `1.3.0`. **Only `x.y.0` is ever
published** — a beta is a local build, which is what lets the release workflow
decide what to ship from the version alone.

The **Version** tab shows the installed version, its channel, the newest
published release, and the release tag. A local beta is reported as *not
published* rather than as out of date, because it is ahead of the marketplace by
construction. `plugins_versions` reports the same from a session.

### Releases

Releases are published manually from `ai-infra-v0` (the automatic GitHub Actions
workflow was removed when the code moved off `main`). `scripts/plan-release.mjs`
compares the manifest against existing `opencode-*` tags and lists every plugin
that is stable and untagged; betas and already-released versions are skipped.

Each release is tagged `opencode-<plugin>-v<a.b.c>` and carries
`<plugin>-<a.b.c>.zip` containing that plugin, the whole of `lib/`, and the
manifest — the plugins import `lib/` directly, so a single-file asset would not
install.

The planner also validates the manifest: a plugin file that is not listed, a
manifest entry with no file, or a malformed version fails the build rather than
publishing something unversioned.

### Marketplace

The manifest's `repository` is the default update source. `plugin-manager`
reads its releases and reports which plugins have a newer stable version, from
the Version tab's **Check for updates** button or `plugins_versions`.

Any repository following the same tag and asset convention works, so the source
is configurable from the manager's own settings:

| Setting | Meaning |
| --- | --- |
| `marketplace.repository` | `owner/name` whose releases are offered |
| `marketplace.apiBase` | GitHub API root, for an Enterprise host |
| `marketplace.enabled` | When off, the manager never contacts the network |

The result is cached in `marketplace-cache.json`, so the dashboard renders the
last known state without polling GitHub. Checking is always an explicit action.

### Config editor

Edits `opencode.json`, `opencode.jsonc` and the plugins' own state files.
Saving is two-step: *Review & save* diffs the draft against disk and shows the
change before anything is written.

- Invalid JSON **blocks the save** — the Save button stays disabled — so a typo
  cannot leave opencode unable to start. JSONC comments and trailing commas are
  tolerated in `.jsonc`.
- Every overwrite keeps a timestamped `.bak-<iso>` copy, and writes go through a
  temp file so an interrupted save cannot truncate the config.
- Files opencode reads at startup are labelled **restart**; the diff dialog
  repeats the warning, since the change only applies on the next launch.

### Why it is in-process, not a daemon

The codex original spawned a detached server. opencode instantiates plugins
**once per project directory** — 40+ times on this device — so a daemon would be
spawned 40+ times. Instead the dashboard lives in the opencode process and the
port bind *is* the lock: `listen` is atomic, so exactly one instance wins and
the rest defer to it. Verified with 40 concurrent instances: one port, one
shared registry (on `globalThis`), no leaked processes. It exits with opencode.

## bark-notify: templates and subscribers

Each notification type owns a **message template** and its Bark presentation,
and every subscriber can override any type independently.

Titles and bodies are templates. A known `<placeholder>` with no value renders
empty and its line is dropped; an unknown one is left verbatim so a typo stays
visible.

| Placeholder | Value |
| --- | --- |
| `<session_title>` | The session's title |
| `<complete_summary>` | The final assistant message of the turn |
| `<request_error>` | Error text when the turn failed |
| `<permission_title>` | What needs approving, e.g. `Run: git push origin master` |
| `<permission_type>` | Permission kind, e.g. `bash` |
| `<permission_pattern>` | The matched pattern, e.g. `git push*` |
| `<directory>` | The session's working directory |
| `<session_id>` | opencode session id |
| `<event>` | The opencode event that fired |
| `<time>` | Local time the notification was built |

The approval placeholders come from the `permission.updated` payload, which is
the only thing that says *what* is being approved — a session title alone
cannot tell two pending approvals apart.

`session.idle` carries only a `sessionID`, so the title and summary are fetched
from `session.get` and `session.messages` when the event fires. A failed lookup
leaves the placeholder empty rather than dropping the push.

Each type also carries `level`, `sound`, `icon` and `group`. Levels are
`passive`, `active`, `timeSensitive` and `critical`; `passive` pushes silently.

| Type | Default level | Fires on |
| --- | --- | --- |
| `taskDone` | `active` | `session.idle` |
| `question` | `timeSensitive` | (reserved) |
| `approval` | `timeSensitive` | `permission.updated` |
| `error` | `timeSensitive` | `session.error` |
| `start` | `passive` | `server.connected` |
| `quit` | `passive` | (reserved) |

Every field is editable from the dashboard's **Settings** tab; the **Info** tab
renders each template with sample data. `bark_preview` renders a type without
sending it.

### The subscriber table

Devices are a table on the **Info** tab — one row per device, one column per
notification type:

| name | key | on | taskDone | question | approval | error | start | quit |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 我的 iPhone | …zDzB | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| iPad | …ipad | ✓ | ✓ | ✓ | — | ✓ | ✓ | — |
| MacBook | …0mac | — | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |

Every switch is visible at once, so *"which devices get `approval`?"* is
answered by reading one column down the page. The same information as collapsed
per-device sections, except those hid exactly that comparison: finding it meant
opening every device in turn and remembering what each one said.

`on` controls the whole device; the type columns mute one notification on that
device alone. **Rename**, **Test** and **Remove** sit at the end of the row, and
**Add subscriber** on the panel header — adding is not an operation on any
existing row.

Only the last four characters of a device key are shown: enough to tell two
phones apart, never enough to push to one. **Test** pushes to that row's device
alone, since testing one phone by pushing to all of them proves nothing.

Toggles send the state being *requested* rather than flipping the stored value,
so two rapid clicks cannot leave the switch and the config disagreeing. A
failed write reverts the switch.

**Send test push** pushes every enabled type through its own template, so the
test shows exactly what each notification will look like rather than one fixed
string. The test, the preview tool and the Info panel share one sample context.

Plugins load at startup, so edits here only take effect after opencode is
restarted; until then the previous build keeps sending its own messages.

Pre-template configs — a `devices` list with boolean `types` — are upgraded on
read, so an existing device and its toggles survive. In `away` mode the event
*context* is queued rather than the rendered text, so a template edited while
away applies when the queue is flushed.

## session-manager

Indexes every coding-agent transcript on the device and imports it into
opencode's own database, so past Claude Code / Codex / dsh work shows up in the
session picker.

### The Info tab

A search box and the project tree, and nothing else. The flat list of every
indexed transcript that used to sit here duplicated what the tree shows per
project and was capped at 60 rows anyway; search answers "where is that
session" better, and `session_list` still hands the raw index to a model.

**Projects** is a tree of every project opencode knows about. Groups load up
front; a project's sessions are fetched only when it is expanded, over
`GET /api/plugins/session-manager/panel/projects/children?group=<projectID>`.
A project with hundreds of sessions would otherwise be paid for on every
five-second dashboard poll.

This panel reads opencode's own `project` / `session` tables rather than the
session index, so **natively created sessions appear alongside imported ones**.
Each card is labelled with where it came from — `opencode`, `Claude Code`,
`Codex` or `dsh` — taken from `metadata.imported.source`; a session with no such
metadata was created by opencode itself.

### Searching transcripts

Search scans the text of every message in every session, native and imported
alike, so it finds work by what was *discussed* — which for an imported
transcript is the only way, since its title is just the first prompt.

Terms are ANDed across the session, not within one message: a session that
discussed two things in separate turns is still the session being looked for.
`"quoted phrases"` match as a unit, which is usually the difference between 5
results and 60.

Each result lists its matching messages inline, highlighted, rather than only
naming the session. Finding *where* something was decided is normally the real
question, and a bare list of sessions leaves it two navigations away. Five
messages are shown per session; the header reports the true total, so a session
that mentions a term thirty times does not bury the ones below it.

**Fork here** branches a new session containing everything up to that message,
through opencode's own fork endpoint — so the branch is a first-class session
rather than a transcript this plugin reassembled. That makes "continue from the
point this went wrong, without the turns that followed" a single click.

### Indexing happens on its own

The index no longer has to be refreshed by hand. A scan runs:

- **on load**, so the index reflects what is on disk from the first moment.
  It is deferred by a tick rather than run inline, because a plugin that blocks
  its own construction delays opencode's startup;
- whenever a session goes idle, which is when its transcript stops changing and
  opencode is quiet enough to afford the work;
- every 10 minutes otherwise.

Only the periodic sweep is paced. A scan on load, or one asked for by hand,
runs regardless of when the last one happened — otherwise a second opencode
window opened inside the interval would come up with a stale index.

Scanning is `stat` plus a bounded head read, so it is cheap enough to run while
opencode is working. *Importing* is not, and is still only done on request —
a sweep that finds unimported transcripts says so in the log rather than
deciding for you.

The sweep state lives on `globalThis`, not in the plugin instance. opencode
instantiates a plugin **once per project** — 44 times on this device — and all
of those instances share one index file. Per-instance guards let every copy
scan and save at once, and two concurrent saves make the atomic rename fail
with `EPERM: operation not permitted` on Windows, because the target is still
open. Shared state is what makes "one sweep at a time" mean one *per process*;
the timers are likewise scheduled once, and `unref`'d so they never hold
opencode open.

`Index.save` is hardened to match: each write goes to a uniquely named temp
file rather than a shared `.tmp`, and the rename retries a few times on the
transient lock codes (`EPERM`/`EACCES`/`EBUSY`) that an antivirus scanner or a
file watcher can cause.

**Rescan stores** now lives on the Settings tab, with the manual run bypassing
the pacing. It is maintenance, and the Info tab is for reading.

### Search

The Info tab carries a search box over the **full text of every opencode
session** — natively created ones and imported transcripts alike. It reads
message bodies, not titles: an imported transcript's title is only its first
prompt, which usually says nothing about what the session went on to do.

- All terms must appear somewhere in the session, though not in the same
  message — a session that discussed two things in separate turns is still the
  one being looked for.
- `"quoted phrases"` match as a unit.
- `%` and `_` are literal, not wildcards.
- Results rank by how many times a session matched, then by recency, so a
  passing mention does not outrank the session that did the work.
- Each result shows the project, source, match count and a snippet around the
  first hit, and opens that session's transcript.

The same thing is available to a model as `session_search`, which additionally
takes `project` and `source` filters.

This is a plain scan rather than an FTS index. At the scale opencode reaches —
~23k parts, ~33 MB — the worst case (a term matching nothing, so `LIMIT` cannot
short-circuit) answers in about 150 ms, and an index would mean maintaining a
shadow table inside a database this plugin does not own.

### Two titles per session

A session can have two names, and both are kept.

**The source title** is what the originating tool calls it. Codex titles a
thread with a short summary — `Debug slow Python extension load` — and stores
it in `~/.codex/session_index.jsonl`, *not* in the transcript. The transcript's
first line is the raw prompt, so a session imported from its transcript alone
was titled `debug on this computer vs code is spending unreasonable itme to
load python extension` and could not be found by the only name its user knew.
Claude Code and dsh keep no title of their own, so theirs is null.

**The opencode title** starts as the source title and is free to change;
`session-rename` rewrites it from the transcript.

The source title is recorded on import (`metadata.imported.sourceTitle`) and
never rewritten, so a renamed session can still be traced back to the name its
tool gave it. The session card shows it only once the two have diverged —
repeating an identical title is noise. `session_list` and `session_search`
match against both.

The Codex sidecar is **only ever read**. A session's name in Codex belongs to
Codex; opencode has its own title and its own renamer, and writing back would
make two tools fight over one field.

### Why the counts differ

The status line reports two different populations, which is why they disagree:

| Label | Counts |
| --- | --- |
| `sources` | external transcripts found on this device |
| `imported` | how many of those were written into opencode |
| `pending` | the remainder, not yet imported |
| `opencode sessions` | **every** session opencode holds |
| `native` | those opencode created itself, which this plugin never imported |

So `opencode sessions` ≈ `imported` + `native`, and it exceeding `sources` is
normal rather than a mismatch.

### The project menu

The `⋯` button on a project offers:

- **Open in opencode** — hands the project to the desktop app.
- **Rename project…** — changes the display name only; no session moves.
- **Add folder or remote URL…** — registers another directory against the
  project, which is what makes a second checkout of the same repository resolve
  into the project you already have instead of splitting off a new one.
- **Merge into…** — re-points every session onto another project and deletes
  the emptied one. Directories are carried across so a later import cannot
  recreate what was just merged away.

opencode reads its project list at startup, so each of these ends by telling you
to **restart opencode** before the change appears in the app itself. The
dashboard reflects it immediately.

Merging rewrites session rows and cannot be undone from the UI, so it copies the
database to `opencode.db.<timestamp>.backup` first, via `VACUUM INTO` — a plain
file copy would risk a torn file, since WAL mode keeps committed pages in the
`-wal` sidecar.

### Clicking a session opens the transcript, not the app

A session card opens `/session/<id>` in this dashboard. It cannot focus that
session inside opencode: the desktop app registers an `opencode://` handler but
its parser accepts exactly two routes —

```js
if (url.hostname !== "open-project") return;   // ?directory=
if (url.hostname !== "new-session") return;    // ?directory=&prompt=
```

— with no session-scoped variant. "Open in opencode" therefore opens the
*project*; the session itself is rendered here rather than pretending to hand
off.

> **Deferred:** a shared, redirect-capable card is wanted by both this plugin
> and `task-queue`. It is parked until the upstream deep-link work in
> [anomalyco/opencode#45103](https://github.com/anomalyco/opencode/pull/45103)
> lands, since that is what would make a session-scoped redirect possible;
> building the abstraction first would only encode the current limitation.

### Sources

| Source | Location | Format |
| --- | --- | --- |
| Claude Code | `~/.claude/projects/**/*.jsonl` | JSONL |
| Codex | `~/.codex/sessions/**/rollout-*.jsonl` | JSONL |
| dsh | `~/.dsh/sessions/**/session.v2.jsonl.zstd` | concatenated zstd frames of JSONL |

dsh appends each write as its own zstd frame, so the file is a sequence of
frames rather than one stream and has to be decoded frame by frame.

### The index

`~/.config/opencode/session-index.json` records one entry per transcript with
its fingerprint (`size:mtime`) and, once imported, the opencode session it
became. `session_scan` diffs the stores against it and classifies each entry:

- **added** — new transcript, not yet imported
- **grown** — appended to since import; the new tail is *merged* into the
  existing session
- **rewritten** — shrank or was replaced under the same id; *branches* into a
  new session rather than overwriting
- **missing** — the source file is gone

Importing is lazy: scanning only records state, and rows are written when
`session_import` or `session_sync_all` asks for them.

### Devices

The index is designed to be shared between machines, so every entry records the
device that observed it (`~/.config/opencode/device.json`). A scan therefore
only marks its *own* device's entries as missing — another machine's sessions
are absent by design, not lost.

### Project merging

A directory path is not stable across devices, so projects are keyed in this
order:

1. **Git remote URL**, normalised to `host/owner/repo` and hashed the same way
   opencode hashes it. This is the only globally stable key: the same repository
   cloned to different paths on different machines collapses into one project.
   Codex records the remote in `session_meta.git.repository_url`, which is what
   makes transcripts from a machine you are not on resolvable at all.
2. **Root commit**, for a repository with no remote.
3. **Directory basename**, lower-cased and namespaced under `name:` so it can
   never collide with a real repository id.

Because only Codex records a remote, sessions that ran in the same directory
would otherwise split between a remote-keyed project and a name-keyed one. The
resolver avoids that by learning every remote it can — from transcripts and from
git — before resolving anything, and sharing what it learns across all sessions
in that directory and all directories with that basename. Resolution is
therefore order-independent.

On this device that merges 23 `.codex/worktrees/*/Notechondria` checkouts into
the single `Notechondria` project.

### Making projects visible in the desktop app

Importing into the database is **not** enough for a project to appear in the
desktop app. The desktop does not derive its project list from the `project`
table — it keeps its own list of worktrees in `opencode.global.dat` under the
Electron user-data directory, and only spawns a server instance for those:

```json
"server": { "projects": { "local": [ { "worktree": "…", "expanded": true } ] } }
```

`session_register_projects` adds every project that owns imported sessions to
that list. It preserves existing entries and every unrelated key, skips
worktrees that no longer exist on this device, and writes atomically via a temp
file. **Restart the desktop app afterwards** — the list is read once at startup.

### Safety

Rows are only ever inserted, never updated or deleted, and each import runs in
its own transaction. The generated `session`/`message`/`part` rows are
field-identical to the ones opencode writes itself, including the 26-character
timestamp-ordered ids and the `parentID` linking every assistant message to the
user message it answers. Each imported session carries its provenance in
`session.metadata.imported`.

## task-queue: concurrency, retry and restart

The queue is also the scheduler. Every session becomes a task, so the store is
the record of what is running — which is what lets it bound concurrency, retry
failures, and pick work back up after a restart.

### Where task state comes from

Events alone are not a sound basis for tracking. A plugin only receives them
once it is loaded, so every session that already existed at startup is
invisible to it, and any event fired while the process was down is lost. That
is why the queue could read `active=0/3` with sessions plainly running, and why
there was nothing to resume after a restart.

Two sources are consulted, because neither alone is sufficient:

- **The database** (`opencode.db`, read-only) decides whether a session exists,
  and supplies its title and usage. The HTTP API is **directory-scoped** — a
  client answers only for the project it was created for — so asking this
  process's single client about a session in another project reports it as
  missing. That is what dropped a live 21-message session as *"session no
  longer exists"*.
- **`session.status()`** decides whether a session is busy, which is not
  persisted anywhere. It is queried once per directory that tracked tasks
  actually live in, and the answers merged.

The store is reconciled against both on every tick, whenever the dashboard
polls, and on demand via `task_sync`:

- a **busy** session that is not tracked is adopted as a running task — this is
  what picks up work that predates the plugin loading;
- a tracked task whose session is **idle** is completed, recovering the slot
  when the idle event was missed;
- a task whose session **no longer exists** is dropped rather than held forever.

Events still drive the fast path; reconciliation only repairs what they missed.
It is deliberately conservative: a failed probe changes nothing (rather than
reading as "every session vanished"), an unreadable database never causes a
drop, a task dispatched within the last ten seconds is left alone (it may not
have registered as busy yet), and tasks owned by another live process are never
touched.

### Titles, summaries and stats

A task called `New session - 2026-09-19T02:42:59.433Z` says nothing about what
it is, which makes the queue unreadable exactly when it matters. Each task
therefore carries a title, a one-line summary, and the session's usage.

Titles come from the session itself once opencode names it — a real name always
replaces a placeholder. Summaries are produced two ways:

1. **A model**, selected by the `summaryModel` setting. Summarising is small and
   self-contained, so a cheap local model suits it; the default offers
   `freetoken/Qwen3.8-27B-NVFP4`. It runs in a scratch session that is deleted
   afterwards, so nothing touches the transcript being summarised. This is also
   the seam the planned auto-distribution work will reuse.

   That scratch session is titled `task-queue summary`. Every plugin that opens
   one registers its title in `lib/scratch.ts`, and every consumer checks that
   one set, so a scratch session is skipped everywhere rather than in whichever
   consumer happened to be updated.

   Both halves matter. Wrapping a scratch session queues a task, whose own
   summary opens another scratch session — that loop once filled the queue with
   177 entries. Renaming one starts a rename, which opens another scratch
   session, which is what made rename sessions keep popping up. The set is
   seeded with the shipped titles rather than relying only on registration,
   since a consumer can run before its producer has been loaded.
2. **The built-in parser** otherwise — and whenever the model is absent,
   misconfigured, slow, failing or answers unusably. Set the model to *none* to
   use it exclusively. It never leaves the process, so the queue works with no
   model configured at all.

### Testing a model

Every model selector carries a **Test this model** button beside it, from the
shared picker in `lib/model-picker.ts` — task-queue's summariser and
session-rename's titler use the same component.

The fallback above is what makes a test necessary. A model that is missing,
slow, or answers in prose instead of the requested shape all behave
identically: the plugin silently falls back to the parser and the only symptom
is work that is quietly never summarised. The test turns each into a distinct
answer, reporting the reply verbatim, its latency, and whether it *parses* —
which is the question that actually matters.

The prompt is pre-filled with the real template rather than a greeting, since
"is this model reachable" is not the question. Each plugin supplies its own
acceptance check: a summariser must return `TITLE:`, a titler must return a
bare title and nothing else. Note that session-rename's check is deliberately
stricter than its own sanitiser, which clips a rambling reply rather than
rejecting it — forgiving enough for a real rename, too forgiving to be a
verdict.

Results appear on the **Info** tab, because a toast cannot hold a multi-line
reply and the reply is the point.

Each card shows how long the session has been active, its context tokens
(cache reads counted separately, since they are billed differently), cost when
the provider reports one, and its message count. The status line totals tokens
and cost across everything still live.

### Concurrency

Each session occupies one of `maxConcurrent` slots (default 3, editable). Past
the limit new work sits as `pending` and starts when a slot frees, which
`session.idle` reports immediately — the poll timer is only a backstop.

A session the user starts by hand counts exactly like a queued task; otherwise
the limit would constrain the queue while the editor ran unbounded beside it.
Subagent sessions (those with a `parentID`) run inside their parent's turn and
take no slot of their own.

Finding those sessions takes a deliberate search. `session.status()` is
**directory-scoped**, so it only answers for projects it is asked about, and
asking only about directories the queue already tracks can never discover a
session in a project it has never seen — which is why the active count read
low while several sessions were plainly running. Recently-touched sessions from
the database supply the additional directories to ask about, bounded to the
last 30 minutes so the fan-out stays small.

### Model fallbacks

`modelFallbacks` is an ordered list of `providerID/modelID` routes tried when
dispatching a queued session. A task's own `model` is attempted first, then
each fallback in order, then opencode's configured default; the first accepted
prompt ends the sequence.

This matters for queued work specifically: a task may be dispatched long after
it was created, by which time one provider can be down or rate-limited while
another is healthy. Entries are separated by commas or new lines, deduplicated,
and anything not shaped `provider/model` is rejected on save.

### Scheduling a task

`task_create` takes an optional `nextAttemptAt` (ISO 8601). The task is queued
immediately but is not dispatched before that time, so a resume can be parked on
a quota reset or left to run overnight; the scheduler arms its timer for the
soonest such moment. A scheduled task is ordinary `pending` work, so it survives
a restart like anything else in the queue. The session's directory and project
are read from the database and stored on the task, since the scheduler holds one
client bound to one project and a prompt without a directory resolves against
the wrong one.

`sessionID` is optional. Omit it and the task creates a fresh session the first
time it runs — titled from the task, in the task's directory — and records the
new id, so a scheduled *new* session is expressible and not only a resume. The
task then behaves like any other: it holds a slot while its turn runs.

`bypassPermissions` answers the permission prompts such a session would
otherwise raise. An unattended run has nobody to approve an edit or a command,
so for a flagged task the plugin replies `always` the moment
`permission.updated` arrives, which approves that request and every later one
of its kind. It is per-task, so it never widens what an interactive session
may do.

Work can also be queued while opencode is not running, by writing
`task-queue-seed.json` (an array of tasks in the store's own shape). The seed is
merged once at startup and renamed to `.applied`. It exists because the store is
rewritten by whichever process is running, so a task placed there by an older
build — or while the process is down — would otherwise be dropped or stripped.

### Restart resume

A task marked `running` belongs to a process that no longer exists, so on
startup those return to the queue and are resumed — restarting opencode
mid-turn is routine while developing a plugin, and the work in flight would
otherwise be lost. A session with nothing of its own to replay is resumed with
a continuation prompt.

Recovery runs *before* the first reconcile, so an orphaned task is re-queued
for resumption rather than adopted as though it were still running.

Ownership is tracked by PID rather than assumed, because every opencode process
on the device shares one store: reclaiming *every* running task would let a
second instance seize sessions the first is still driving. Only tasks whose
owning process is gone are reclaimed. Turn it off with `resumeOnRestart`.

### Rate limits

A `429` waits for the model's own reset time, read from cpa-usage's management
API — the provider knows exactly when the window refills, so retrying earlier
only burns requests and retrying later wastes budget. `retryIntervalSeconds`
(default 300) is the fallback for a model CPA does not report, and the whole
policy when `rateLimitMode` is `interval`.

### Automatic retry

opencode calls the model with `maxRetries: input.retries ?? 0` and exposes **no
config key** for it, so a dropped TLS socket ends the turn outright:

```
TypeError: terminated
  at Fetch.onAborted (undici)
  at TLSSocket.onHttpSocketClose (undici)
```

That is a transport failure, not a refusal. The plugin's `session.error` hook
catches it and queues a retry.

That is a transport failure, not a refusal.

| Kind | Examples | Action |
| --- | --- | --- |
| `transport` | `terminated`, `ECONNRESET`, `socket hang up`, `fetch failed` | retry with backoff |
| `quota` | `429`, `rate limit`, `insufficient credit` | retry at the model's reset time |
| `permanent` | `does not support this model`, `unauthorized`, `context length exceeded` | never retried |
| `unknown` | anything else | not retried — better to surface it than to loop |

The governing rule is that **anything that ends other than by completing falls
back to the queue** with a `nextAttemptAt`, so no work is silently dropped:

- Retries are **queued, never fired mid-turn**, so they stay visible in
  `task_list` and on the dashboard, and quota-gated like everything else.
- Transport backoff is exponential with jitter — 6s, 11s, 23s, 43s … capped at
  5 min. Jitter matters because one proxy outage tends to fail several sessions
  at once; without it they would all retry on the same beat.
- A session already tracked as a task is rescheduled **in place** rather than
  spawning a second entry for the same work.
- Attempts are capped (default 10) so a broken endpoint cannot loop forever.
- `requireQuota` skips a transport retry when the quota probe says exhausted. A
  *quota* failure is exempt — waiting is the entire point.
- `task_retry` runs the same path manually; `task_resume` forces a restart sweep.

Every knob is editable from the dashboard and persists in
`task-queue-retry.json`.

### The queue panel

The panel opens on **active** — what holds a slot right now — rather than on
everything, since a long-lived queue accumulates finished tasks that are no
longer actionable. The `active` and `waiting` chips are derived rather than
stored: `waiting` is pending work whose retry delay has not yet elapsed, shown
with a live countdown. `task_list` applies the same default and takes the same
filters.

Only a task that will actually run again counts as `waiting`. A terminal task
can still carry the timestamp of a retry it never got, and treating that as
waiting hid it from the `failed` chip — a failure vanishing from the one filter
meant to show it.

### Restarting clears the verdict

**Start** and **Continue** re-queue a task through `Tasks.restart`, which drops
the status, the error, the backoff **and the outcome** together. Clearing only
the first three left the card still reporting `last: error` in red and the
`failed` chip still counting it, so a task the user had restarted went on
looking failed.

A restart is the user overruling the previous run, so the task stops *being*
that failure rather than merely changing status. The failure is not lost: the
outcome and its error are written to the log first, which is where a past run
belongs — the task row describes the run that is current, and after a restart
that run has not happened yet.

The attempt count is deliberately kept. How many times something has been tried
is a fact about the task; the outcome was a verdict on it, and the verdict is
what a restart overturns.

Pausing is not a restart: it keeps the previous outcome, because pausing says
"not now", not "that failure was wrong".

## session-rename: titles that track the work

opencode names a session from its first prompt and never revisits it, so the
picker fills with titles describing the question that *opened* a session rather
than the work it turned into. The title is the only thing the picker shows, so a
stale one is the difference between finding old work again and not.

When a turn completes, the recent transcript is handed to a small model under a
prompt you own, and the reply becomes the new title. The model is deliberately
not the one driving the session: naming is a one-line job that a cheap model does
well and an expensive one should not be paying for.

### No model means off

With no model configured there is nothing to do the work, so the plugin disables
itself — the dashboard toggle flips to off and the `session.idle` hook stops
acting. Choosing a model from the **Rename model** dropdown re-enables it, so
that one setting is all it takes to start or stop using the feature. Deriving a
title by string-munging instead would be no better than the one opencode already
wrote, which is why there is no parser fallback here (unlike `task-queue`, whose
summaries are a convenience on top of a working queue).

### The prompt is yours

The prompt owns the title format — length, mood, language, whatever convention
you want — and is edited from the Settings tab. Placeholders:

| Placeholder | Value |
| --- | --- |
| `<transcript>` | Recent turns, speaker-labelled, oldest first |
| `<current_title>` | The title being replaced |
| `<directory>` | The session's working directory |
| `<session_id>` | opencode session id |
| `<max_length>` | The configured length limit, so the rules stay in one place |

A known placeholder with no value renders empty; an unknown one is left verbatim
so a typo stays visible. The **Info** tab renders the prompt with sample values,
and `session_rename_preview` renders it for a real session without calling the
model or touching the title.

### What is skipped, and why

| Setting | Effect |
| --- | --- |
| `mode` | `always` keeps the title current; `placeholder` only names sessions opencode never titled |
| `minMessages` | Sessions shorter than this are not worth a model call |
| `cooldownSeconds` | Minimum gap between two renames of the same session |
| `recentTurns` | How much of the tail the model is shown |
| `maxLength` | Titles longer than this are clipped at a word boundary |

Subagent sessions are skipped — they never appear in the picker, so naming them
serves nobody — as are the plugin's own scratch sessions, which would otherwise
rename themselves in a loop. `session_rename` ignores the threshold and the
cooldown, since asking for a rename by hand should not be refused by gates that
exist only to keep the automatic path cheap.

The rename runs in a throwaway session that is deleted afterwards, so the
transcript being renamed is never perturbed by having been read. A model that
times out, fails, or answers with prose rather than a title leaves the existing
title alone: a wrong title is worse than a stale one. Every decision, including
each skip, is listed on the **Info** tab.

## Configuration

All state lives under `~/.config/opencode/`:

| File | Owner |
| --- | --- |
| `device.json` | this device's identity |
| `session-index.json` | session-manager |
| `bark-notify.json`, `bark-notify-queue.json` | bark-notify |
| `cpa-usage.json` | cpa-usage |
| `task-queue.json`, `task-queue-retry.json`, `task-queue-seed.json` | task-queue |
| `session-rename.json` | session-rename |
| `plugin-manager.json` | which plugins are enabled |
| `marketplace.json`, `marketplace-cache.json` | marketplace source and the last update check |

`bark-notify` migrates `~/.dsh/bark-notify.json` and `~/.codex/bark-notify.json`
on first read. `cpa-usage` reads its API key from the `cpa` provider block in
`opencode.json`, then Codex's `config.toml`, then `CPA_API_KEY`; it never writes
the key back.

Logs are the exception: they live under `~/.local/share/opencode/plugin-logs/`,
beside the database rather than with the configuration. They are operational
records, not settings, and must not travel when a config directory is copied to
another machine — they carry timings, paths and hostnames.

### Context sync and recovery integration

The session manager now registers PCP projects/workspaces, writes versioned
task context and merges redacted messages by stable identity. Legacy messages
are mapped without changing their IDs or contents. The plugin is split into
focused registration, tool and synchronization modules.

The OpenClaw release helper deploys immutable images, verifies runtime identity
and channel health, and promotes known-good releases after a soak. Its systemd
watchdog recovers independently of Jenkins; the dashboard reads a restricted
status record. Staging rollback, recovery and kill-switch checks passed.

## Session Manager source

The `session-manager` entry point uses the generated PCP module in `lib/pcp-session-manager.mjs`. Edit and test the source in the PCP repository under `adapters/opencode/session-manager/`. The plugin ID, local index, device identity and cursor files are unchanged. A previously installed release continues working offline.
