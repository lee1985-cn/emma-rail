# Hermes Status Rail

**English** · **[中文说明](README.zh-CN.md)**

A right-hand status rail for [Hermes Agent](https://hermes-agent.nousresearch.com): an avatar, a live
state (thinking / working / creating / milestone / done), the current task card driven by the agent's
`todo_list`, and a short action history. One package serves both the desktop app and the browser
Webapp (`:9120`).

**[Install in Hermes Desktop](hermes://plugin/install?repo=lee1985-cn/hermes-status-rail&enable=1)** —
or see [Install](#install) below.

Copy link (GitHub strips `hermes://` hrefs, so paste this into your browser / address bar):

```
hermes://plugin/install?repo=lee1985-cn/hermes-status-rail&enable=1
```

> **中文**：完整说明在 **[README.zh-CN.md](README.zh-CN.md)**（安装、设置、素材、任务卡显示规则、本地验证都在里面）。
> 一句话：给 Hermes 加一条右侧状态栏——形象、实时状态、`todo_list` 驱动的本轮任务卡、最近动作历史；
> 名字 / 语言 / 形象都是设置项，默认零素材、形象用代码画。


![Hermes Status Rail with the built-in avatar](docs/screenshot.webp)

The screenshot above is the shipped default: built-in avatar, English copy, no media files.

- **Agent half** (Python): turns Hermes lifecycle hooks into one JSON snapshot.
- **Desktop half** (`plugin.js`): renders a native pane plus a status-bar chip.
- **Backend half** (`plugin_api.py`): serves the snapshot and the avatar media.

Everything user-visible is a plugin setting. With the defaults it ships **no media at all**: the
avatar is drawn in code (state colour + initial), so the package carries nothing personal.

## Install

```bash
hermes plugins install <owner>/hermes-status-rail      # or: hermes://plugin/install?repo=<owner>/hermes-status-rail
hermes plugins enable hermes-status-rail
```

The desktop half is opt-in: turn **Status Rail** on in **Capabilities → Plugins** (技能与工具 → 插件),
then reload the desktop plugins (⌘K → *Reload desktop plugins*). Restart the gateway after an update
to the backend half — its routes are mounted at startup.

## Settings

Declared in `plugin.yaml` (`config_schema`), stored under
`plugins.entries.hermes-status-rail.settings` in `config.yaml`:

| Key | Default | Meaning |
|---|---|---|
| `display_name` | `Hermes` | Name in the rail header, status chip and pane tab |
| `tagline` | `Hermes` | Small text after the name; empty hides it |
| `language` | `auto` | `auto` / `zh` / `en` — copy in the rail and in generated task labels |
| `avatar` | `builtin` | `builtin` draws the avatar in code; `media` plays your own files |
| `media_dir` | *(empty)* | Folder with per-state videos/posters (absolute, or relative to the plugin) |
| `media_map` | `{}` | Per-state override, e.g. `{"thinking": {"video": "videos/thinking.mp4"}}` |
| `state_file` | *(empty)* | Snapshot path; empty = `<hermes home>/plugin-data/hermes-status-rail/state.json` |

```bash
hermes config set plugins.entries.hermes-status-rail.settings.display_name "Ada"
hermes config set plugins.entries.hermes-status-rail.settings.language zh
hermes plugins config hermes-status-rail          # interactive editor for the same keys
```

### Using your own avatar media

Set `avatar: media` and point `media_dir` at a folder laid out as:

```
videos/idle.mp4      posters/idle.jpg
videos/thinking.mp4  posters/thinking.jpg
videos/working.mp4   posters/working.jpg
videos/creating.mp4  posters/creating.jpg
videos/milestone.mp4 posters/milestone.jpg
```

`media_map` overrides any of those paths (relative to `media_dir`). Missing files fall back to the
poster, then to the built-in avatar — the rail never breaks on a missing video. `done` and `error`
reuse the `idle` media.

## How it works

| Hook | State written |
|---|---|
| `pre_llm_call` | `thinking` (a new turn resets the step counter) |
| `pre_tool_call` | `working` / `creating`; `todo_list` calls update the task card |
| `post_llm_call` | `milestone` when the turn ran ≥ 8 tools, else `done` |
| `on_session_end` | `idle` (only when nothing wrote for 2 minutes) |

Writes go to the state file and are broadcast to a connected desktop/webapp; the frontend also polls
`GET /api/plugins/hermes-status-rail/state` every 2 seconds as a fallback. `GET /config` exposes the resolved
settings, `GET /health` reports the state file and media directory, `GET /assets/<path>` serves media
with a traversal guard.

No network calls, no telemetry, no credentials.

### When the task card shows

- The card prefers **this session's own plan** (`tasks_by_session[current session]`), so it follows you when you switch sessions.
- A plan whose items are **all done stays on the card**: the header gets an "all done" chip and the count reads `6/6`, so a finished round is still readable. Only a plan older than 24 hours is dropped.
- "No plan yet" appears only when the current session never had one.
- A plan borrowed from another session (global fallback) is not kept around: it disappears 60 seconds after its last item is done.

## Development

```bash
hermes plugins validate ~/.hermes/plugins/hermes-status-rail   # manifest / hooks / security / desktop surface
hermes plugins doctor hermes-status-rail                       # runtime load and registrations
```

The desktop half is verifiable offline: rewrite its three imports (`@hermes/plugin-sdk`, `react`,
`react/jsx-runtime`) to local stubs and walk the component tree with a text renderer — that is enough to
assert copy, counts, avatar fallbacks and the task-card visibility rules without a login or a gateway.

Built by [lee1985-cn](https://github.com/lee1985-cn); developed in collaboration with 艾玛, a Hermes agent.

## Migrating from `emma-rail` (0.2.x)

The plugin was renamed: id, repo, API paths, event name, config keys and state path are now
`hermes-status-rail`. The old id cannot be updated in place, and the desktop toggle is stored per id:

```bash
hermes plugins install lee1985-cn/hermes-status-rail --enable
# copy the keys under plugins.entries.emma-rail.settings to plugins.entries.hermes-status-rail.settings
# optional: cp plugin-data/emma-rail/state.json plugin-data/hermes-status-rail/state.json
hermes plugins disable emma-rail && hermes plugins remove emma-rail
```

Then turn **Status Rail** on in Capabilities → Plugins and reload desktop plugins. Write the settings
**before** the plugin loads (or `disable` → `enable` afterwards): the agent half reads its settings once,
at load time.

## License

MIT — see [LICENSE](LICENSE).
