# nowprompting

**Like "now playing", but for your AI coding agents.** Discord Rich Presence for T3 Code, Claude Code, Codex and OpenCode.

<p>
<img src="assets/claude-thinking.gif" width="120" alt="Thinking">
<img src="assets/codex-writing.gif" width="120" alt="Writing code">
<img src="assets/opencode-running.gif" width="120" alt="Running commands">
<img src="assets/antigravity-reading.gif" width="120" alt="Reading the code">
<img src="assets/grok-waiting.gif" width="120" alt="Waiting for a human">
<img src="assets/gemini-done.gif" width="120" alt="Just finished">
</p>

- **One install.** It finds your agents by itself. No hooks, no plugins, no config per tool.
- **Private.** Nothing leaves your machine except the few words you see on Discord. No AI summaries, no telemetry.
- **Small.** No runtime dependencies. It reads what your agents already write to disk, and never writes to it.

## Install

You need [Node.js](https://nodejs.org) 22.13 or newer and the Discord desktop app.

```sh
npm install -g https://github.com/bxnjxmin27/nowprompting/releases/latest/download/nowprompting.tgz
nowprompting install
```

It now runs in the background and starts when you log in. Start an agent and look at your Discord profile.

```sh
nowprompting preview     # what would be shared right now
nowprompting status      # what is being shared
nowprompting pause       # stop sharing, `resume` continues
nowprompting doctor      # something does not work?
nowprompting uninstall
```

## What Discord sees

| Line | Example |
| --- | --- |
| Agent and model | Claude Code · Opus 5.6 |
| Activity | Thinking, Writing code, Running commands, Reading the code, Browsing the web, Waiting for a human, Just finished |
| More agents | +2 agents |
| Time | How long the agent has been working on this request |

**Never shared:** prompts, answers, chat titles, file names, commands, branches and folder paths. The project name is only shared if you turn it on. When no agent works, nothing is shown.

Reading activity means opening the agents' local session files, and those do contain your chats. nowprompting picks out the status, the model, tool names and the folder, and drops the rest. The code that does this is in [`src/sources`](src/sources), about a hundred lines per agent.

## Settings

`nowprompting config` lists them. `nowprompting config set KEY VALUE` takes effect right away.

| Setting | Default | |
| --- | --- | --- |
| `showModel` | on | Model name |
| `showProject` | off | Project name |
| `showHost` | on | "in T3 Code" in the hover text |
| `showSubagents` | on | Count subagents in "+2 agents" |
| `showElapsed` | on | Timer |
| `showButton` | on | Button that links here |
| `ignore` | | Folders to keep secret, for example `~/work, ~/clients` |
| `disabled` | | Sources to switch off: `t3code`, `claude-code`, `codex`, `opencode` |
| `clientId`, `artUrl` | | Your own Discord application and images |

A settings file with a mistake in it pauses sharing instead of falling back to the defaults.

## Supported agents

| Agent | Read from |
| --- | --- |
| T3 Code (with every agent it runs) | `~/.t3/userdata/statev2.sqlite` |
| Claude Code | `~/.claude/sessions`, `~/.claude/projects` |
| Codex (CLI, IDE, desktop) | `~/.codex/sessions` |
| OpenCode 2 | `~/.local/share/opencode/opencode.db` |

These files are not official interfaces, so an update of an agent can break its detection until it is fixed here. The other agents keep working.

Known limits: agents on another machine are not seen, only the ones on the computer where Discord runs. Codex does not record when it waits for an approval, so that shows as running.

## Add an agent

Write a class with one method, `poll()`, that returns the sessions working right now, and add it to [`src/sources/index.ts`](src/sources/index.ts). [`opencode.ts`](src/sources/opencode.ts) is a good example. Then give it a name and a colour in [`src/agents.ts`](src/agents.ts) and [`scripts/art.ts`](scripts/art.ts).

```sh
npm install
npm test
node src/cli.ts preview
npm run art          # redraws assets/, needs ffmpeg
```

## Credits

The mascot is a text cursor with eyes and was drawn for this project. nowprompting is not affiliated with Discord or the makers of the agents. MIT licensed.
