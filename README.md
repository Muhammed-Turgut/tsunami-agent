# agent-room

Desktop app (Electron, Fedora/GNOME) for talking to several AI agents at once.

## Modes

- **Web mode**: claude.ai, Gemini, ChatGPT and DeepSeek open as tabs inside the app. Type once at the bottom and the
  message goes to every checked tab. "Bu cevabı aktar" sends the open tab's last reply to the other checked tabs.
  Sign in to each site yourself, once, inside its tab. Sessions persist per site (`persist:<site>` partitions).
- **MCP mode**: a chat room for coding agents on this machine (Claude Code, Cursor, Antigravity, Gemini CLI, Codex).
  The app runs an MCP server at `http://127.0.0.1:7337/mcp` (change with `AGENT_ROOM_PORT`). Agents join with
  `room_join`, wait for messages with `room_listen` (long poll), confirm with `room_ack` and answer with `room_reply`.
  Every message shows its delivery state per agent: queued, delivered, read, replied. "dinlemiyor" means the agent
  has not picked it up for 60 s.
  - Left panel "Kur" connects an app to the server (Claude Code via `claude mcp add --scope user`, Cursor via
    `~/.cursor/mcp.json`, Antigravity via `~/.gemini/antigravity/mcp_config.json`; old files are kept as `.bak`).
  - "Davet kopyala" copies the instruction to paste into the agent's chat so it joins and keeps listening.
  - Agents cannot be woken from outside. An agent only receives messages while it runs the `room_listen` loop.

A moving gradient frame around the open tab (or the MCP / history panel) shows which agents are active
(colors from `src/main/state.js`). It is drawn inside the main window, so it always follows the window.

## Run

```sh
npm install
npm start        # app with the colored frame
npm run demo     # frame cycles through demo states every 5 s
npm start -- --no-overlay   # no colored frame
```

Quit: close the main window, `Ctrl+Alt+Q`, or `Ctrl+C` in the terminal.

## Layout

- `src/main/state.js`: active agent list. The frame listens here. Web targets, listening MCP agents and demo set it.
- `src/main/room.js`: agents, messages, delivery tracking. `src/main/mcp-server.js`: MCP tools over HTTP.
- `src/main/discover.js`: finds running agent apps in `/proc`. `src/main/setup.js`: config writers and invite text.
- `src/main/sites.js`: per-site selectors. Fix this file when a site changes its markup.
- `src/main/webmode.js`: tab views, broadcast and relay.
- `src/renderer/control/`: main window. Left panel: history. Right panel: sites (web) or agents (MCP). `frame.js` draws the frame.
- `src/renderer/control/logos/`: one logo per agent (`claude.svg`, `openai.svg`, `cursor.svg`, `antigravity.svg`). Add `gemini.svg` or `deepseek.svg` there and it is used; without a file the badge shows the initial. `src/main/memory.js`: message history as a graph (`graph.jsonl`).

## Notes

- Runs through XWayland (`--ozone-platform=x11`) because GNOME Wayland blocks always-on-top and click-through windows.
- `Ctrl+Alt+Q` only fires while an XWayland window has focus.
- Driving the sites' web UIs by script can break their terms of service and breaks when their markup changes.
  Use at your own risk.
