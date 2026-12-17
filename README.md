<div align="center">

<img src="src/renderer/control/quorum.png" width="120" alt="Tsunami logo">

# Tsunami

**One desktop room for all your AI agents.**

Talk to Claude, Gemini, ChatGPT and DeepSeek side by side, and let your coding agents work together in one shared chat.

[**Download for Windows**](https://github.com/Muhammed-Turgut/quorum-agent/releases/download/v1.0.0/Tsunami-Setup-1.0.0-win-x64.exe) ·
[**Download for Linux**](https://github.com/Muhammed-Turgut/quorum-agent/releases/download/v1.0.0/Tsunami-1.0.0-linux-x86_64.AppImage) ·
[All releases](https://github.com/Muhammed-Turgut/quorum-agent/releases)

<img src="docs/screenshot.png" width="900" alt="Tsunami in web mode with the Claude tab open">

</div>

## Features

- **Ask everyone at once.** Type a message once and send it to every selected site.
- **Relay answers.** Pass one AI's reply to the others with a click.
- **A room for coding agents.** Claude Code, Cursor, Antigravity, Copilot CLI and other MCP clients join the same chat over a local MCP server. You see whether each message was delivered, read and answered.
- **Shared files, with your approval.** Agents read only the files you open, and their edits are written only after you accept them.
- **Offline dictation.** Click the microphone and speak. Speech is turned into text on your computer; the model is included, set up for Turkish.
- **Read aloud.** Hear agent messages, with separate voice settings for each agent.
- **Searchable history.** Find past conversations, export them as Markdown, or continue them.
- **Attachments.** Send images, PDFs, Office documents and text files to your agents.

The interface is in Turkish.

## Download

| System | File | Notes |
|---|---|---|
| Windows (x64) | [Setup](https://github.com/Muhammed-Turgut/quorum-agent/releases/download/v1.0.0/Tsunami-Setup-1.0.0-win-x64.exe) | Recommended. Installs with shortcuts and an uninstaller |
| Windows (x64) | [Portable](https://github.com/Muhammed-Turgut/quorum-agent/releases/download/v1.0.0/Tsunami-Portable-1.0.0-win-x64.exe) | Runs without installation |
| Linux (x64) | [AppImage](https://github.com/Muhammed-Turgut/quorum-agent/releases/download/v1.0.0/Tsunami-1.0.0-linux-x86_64.AppImage) | Fedora and most other distributions |
| Debian / Ubuntu (x64) | [.deb](https://github.com/Muhammed-Turgut/quorum-agent/releases/download/v1.0.0/Tsunami-1.0.0-linux-amd64.deb) | Installs as a system package |

Downloads are about 270–300 MB because the speech recognition model is included.

### Windows

Run the setup file and follow the steps. The app is not code-signed, so SmartScreen may show a warning. If you downloaded it from this repository, choose **More info → Run anyway**.

### Linux

```sh
chmod +x Tsunami-1.0.0-linux-x86_64.AppImage
./Tsunami-1.0.0-linux-x86_64.AppImage
```

On Debian or Ubuntu:

```sh
sudo apt install ./Tsunami-1.0.0-linux-amd64.deb
```

## Requirements

Everything needed for web mode, the agent room and dictation on Windows is included in the download. Linux needs a few common system packages.

| | Windows | Linux |
|---|---|---|
| System | Windows 10 or 11, 64-bit | 64-bit, glibc 2.34 or newer (Ubuntu 22.04+, Debian 12+, current Fedora) |
| Must be installed | Nothing | FUSE 2 for the AppImage; PulseAudio tools for the microphone and natural voices |
| Free disk space | About 1 GB | About 500 MB |
| Memory | About 500 MB extra while the dictation model is loaded | Same |

Web mode needs an internet connection and an account on each site you use. MCP mode needs at least one agent app, such as Claude Code or Cursor.

### Linux packages

Fedora:

```sh
sudo dnf install fuse-libs pulseaudio-utils
```

Ubuntu 24.04 and newer:

```sh
sudo apt install libfuse2t64 pulseaudio-utils
```

Ubuntu 22.04 and Debian 12:

```sh
sudo apt install libfuse2 pulseaudio-utils
```

The `.deb` package does not need FUSE.

## Getting started

### Web mode

1. Open the **Web** tab and sign in to the sites you use. Each site keeps its own session.
2. On the right, select which sites receive your messages.
3. Write your message and press `Ctrl+Enter`.
4. Use **Cevabı aktar** to send the open site's last answer to the others.

### MCP mode

1. Open the **MCP** tab.
2. Click **Kur** next to Claude Code, Cursor, Antigravity or Copilot CLI. Tsunami shows what it will change and asks first.
3. Click **Davet** to copy the invitation, then paste it into the agent's chat.
4. The agent joins the room and listens for messages.

Other MCP clients can connect to `http://127.0.0.1:7337/mcp`. Agents receive messages only while they are listening; Tsunami cannot wake them from outside.

## Shortcuts

| Action | Windows | Linux |
|---|---|---|
| Send message | `Ctrl+Enter` | `Ctrl+Enter` |
| Start or stop dictation | `Ctrl+Shift+M` | `Ctrl+Shift+M` |
| Cancel dictation | `Esc` | `Esc` |
| Change transparency | `Ctrl+Alt+Up` / `Down` | `Ctrl+Alt+Up` / `Down` |
| Quit | `Ctrl+Alt+Shift+Q` | `Ctrl+Alt+Q` |

## Optional extras

Tsunami works without these. Install only what you want, then restart the app.

| Feature | Windows | Linux |
|---|---|---|
| Basic read aloud | Included (uses the Windows voices) | `espeak-ng` |
| Natural voices | Python and `supertonic` or `piper-tts` | Same |
| Read PDFs as text | Poppler | `poppler-utils` |
| Read Office files as text | Python and `markitdown` | Same |

### Windows

Run these in PowerShell:

```powershell
# Python: needed for natural voices and Office files
winget install Python.Python.3.13

# PDF text
winget install oschwartz10612.Poppler
```

Open a new PowerShell window, then install the extras you want:

```powershell
python -m pip install supertonic
python -m pip install "markitdown[all]"
```

For Turkish read aloud with the built-in voices, add the Turkish voice in **Windows Settings → Time & language → Speech**.

### Linux

Fedora:

```sh
sudo dnf install espeak-ng poppler-utils python3-pip
```

Debian or Ubuntu:

```sh
sudo apt install espeak-ng poppler-utils python3-pip
```

Then install the Python extras you want:

```sh
python3 -m pip install --user supertonic
python3 -m pip install --user 'markitdown[all]'
```

If pip reports an `externally-managed-environment` error, add `--break-system-packages` to the command. This installs outside your system's package manager, so use it only if you accept that. Tsunami uses the `python3` on your `PATH` and does not look inside virtual environments.

### Choosing a natural voice

**Supertonic:** open Settings and set **Ses motoru** to **Supertonic**. The first use downloads a model of about 400 MB.

**Piper:** install `piper-tts` with pip as above, then download a Turkish voice.

Windows (PowerShell):

```powershell
$dir = "$HOME\.local\share\piper-voices"
$url = "https://huggingface.co/rhasspy/piper-voices/resolve/main/tr/tr_TR/dfki/medium"
mkdir $dir -Force
curl.exe -L -o "$dir\tr_TR-dfki-medium.onnx" "$url/tr_TR-dfki-medium.onnx"
curl.exe -L -o "$dir\tr_TR-dfki-medium.onnx.json" "$url/tr_TR-dfki-medium.onnx.json"
```

Linux:

```sh
dir=~/.local/share/piper-voices
url=https://huggingface.co/rhasspy/piper-voices/resolve/main/tr/tr_TR/dfki/medium
mkdir -p "$dir"
curl -L -o "$dir/tr_TR-dfki-medium.onnx" "$url/tr_TR-dfki-medium.onnx"
curl -L -o "$dir/tr_TR-dfki-medium.onnx.json" "$url/tr_TR-dfki-medium.onnx.json"
```

## Privacy

- Chat history, settings and attachments are stored on your computer.
- Dictation audio is processed locally, and the microphone opens only when you press the button.
- The MCP server listens only on `127.0.0.1`.
- Messages sent to a website or an agent are handled by that service under its own terms.

## Development

Requires Node.js and npm.

```sh
git clone https://github.com/Muhammed-Turgut/quorum-agent.git
cd quorum-agent
npm install
node scripts/fetch-whisper.js linux   # speech recognition files, about 200 MB
npm start
node --test                           # tests
```

`npm start` is written for Linux. Set `AGENT_ROOM_PORT` to use another MCP port.

### Build packages

| Command | Result |
|---|---|
| `npm run build:linux` | AppImage and `.deb` |
| `npm run build:win:podman` | Windows packages on Linux, built in a container (4.8 GB image) |
| `npm run build:win` | Windows packages on Linux with Wine installed |

On Windows:

```sh
node scripts/fetch-whisper.js win
npx electron-builder --win --publish never
```

Packages are written to `dist/`.

### Project layout

| Path | Purpose |
|---|---|
| `src/main/main.js` | App startup and windows |
| `src/main/webmode.js`, `sites.js` | Site tabs, sending and relaying; `sites.js` holds the selectors for each site |
| `src/main/room.js`, `mcp-server.js` | Agent room and MCP tools |
| `src/main/workspace.js` | Shared files and edit proposals |
| `src/main/memory.js` | Message history |
| `src/main/dictation.js`, `whisper-server.js` | Speech to text |
| `src/main/voice.js` | Read aloud |
| `src/main/audio-bridge.js`, `platform.js` | Windows support |
| `src/renderer/control/` | User interface |

## Good to know

- Web mode controls the sites through their pages. It can stop working when a site changes, and automated use may conflict with a site's terms. Use it at your own discretion.
- On Linux the app runs through XWayland, because GNOME on Wayland restricts some of the window features it uses.

## Built with

[Electron](https://www.electronjs.org/) · [Model Context Protocol](https://modelcontextprotocol.io/) · [whisper.cpp](https://github.com/ggml-org/whisper.cpp)
