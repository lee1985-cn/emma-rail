# Emma Rail

A right-hand status rail for [Hermes Agent](https://hermes-agent.nousresearch.com): an avatar, a live
state (thinking / working / creating / milestone / done), the current task card driven by the agent's
`todo_list`, and a short action history. One package serves both the desktop app and the browser
Webapp (`:9120`).

**[Install in Hermes Desktop](hermes://plugin/install?repo=lee1985-cn/emma-rail&enable=1)** —
or see [Install](#install) below.

Copy link (GitHub strips `hermes://` hrefs, so paste this into your browser / address bar):

```
hermes://plugin/install?repo=lee1985-cn/emma-rail&enable=1
```


> 中文：给 Hermes 加一条右侧状态栏——形象、实时状态（思考/干活/创作/里程碑/完成）、
> 由 `todo_list` 驱动的本轮任务卡、最近动作历史。同一个插件包同时服务桌面 App 和浏览器 Webapp。
> 名字、语言、形象全部是插件设置项；默认零素材，形象用代码画。装完在
> **能力 → 插件** 里打开 **Emma Rail**，再 `⌘K → Reload desktop plugins`。

![Emma Rail with the built-in avatar](docs/screenshot.webp)

The screenshot above is the shipped default: built-in avatar, English copy, no media files.

- **Agent half** (Python): turns Hermes lifecycle hooks into one JSON snapshot.
- **Desktop half** (`plugin.js`): renders a native pane plus a status-bar chip.
- **Backend half** (`plugin_api.py`): serves the snapshot and the avatar media.

Everything user-visible is a plugin setting. With the defaults it ships **no media at all**: the
avatar is drawn in code (state colour + initial), so the package carries nothing personal.

## Install

```bash
hermes plugins install <owner>/emma-rail      # or: hermes://plugin/install?repo=<owner>/emma-rail
hermes plugins enable emma-rail
```

The desktop half is opt-in: turn **Emma Rail** on in **Capabilities → Plugins** (技能与工具 → 插件),
then reload the desktop plugins (⌘K → *Reload desktop plugins*). Restart the gateway after an update
to the backend half — its routes are mounted at startup.

## Settings

Declared in `plugin.yaml` (`config_schema`), stored under
`plugins.entries.emma-rail.settings` in `config.yaml`:

| Key | Default | Meaning |
|---|---|---|
| `display_name` | `Hermes` | Name in the rail header, status chip and pane tab |
| `tagline` | `Hermes` | Small text after the name; empty hides it |
| `language` | `auto` | `auto` / `zh` / `en` — copy in the rail and in generated task labels |
| `avatar` | `builtin` | `builtin` draws the avatar in code; `media` plays your own files |
| `media_dir` | *(empty)* | Folder with per-state videos/posters (absolute, or relative to the plugin) |
| `media_map` | `{}` | Per-state override, e.g. `{"thinking": {"video": "videos/thinking.mp4"}}` |
| `state_file` | *(empty)* | Snapshot path; empty = `<hermes home>/plugin-data/emma-rail/state.json` |

```bash
hermes config set plugins.entries.emma-rail.settings.display_name "Ada"
hermes config set plugins.entries.emma-rail.settings.language zh
hermes plugins config emma-rail          # interactive editor for the same keys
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
`GET /api/plugins/emma-rail/state` every 2 seconds as a fallback. `GET /config` exposes the resolved
settings, `GET /health` reports the state file and media directory, `GET /assets/<path>` serves media
with a traversal guard.

No network calls, no telemetry, no credentials.

## License

MIT — see [LICENSE](LICENSE).
