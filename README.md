# higgsflow-mcp

Direct videos, ads and product photos in **Google Flow** by talking to your AI assistant, or by clicking through a
control panel on your own computer.

![Higgsflow Studio: shot settings on the left, the gallery in the middle, running jobs on the right](docs/images/studio-shots.jpg)

It uses the credits that come with your Google account (50 a day for free, more with a Google AI plan), not the
pay-per-use video API. Images cost no credits at all.

It is a small program on your machine. It opens its own Chrome window, where you sign in once by hand, and presses Flow's
real buttons. There is no browser extension, no hosted service and no extra account.

```
Claude, Antigravity, OpenCode, Codex ──> higgsflow-mcp ──> its own Chrome window ──> Google Flow
```

**New here?** [GETTING-STARTED.md](GETTING-STARTED.md) goes from nothing to a first video, no coding needed.
[OVERVIEW.md](OVERVIEW.md) explains every feature in plain English.

## What it can do

- **Films with several shots.** The same character in every shot, clips that start on the exact last frame of the one
  before, up to 50 storyboard images in one go.
- **Product photos.** Phone snapshots of a real product become a matching studio set from eight fixed angles.
- **Product videos.** 106 ready-made presets: 18 product-video recipes in the style of Higgsfield, camera moves, angles,
  lighting and colour looks, plus camera body, lens, focal length and aperture. They can be stacked on one scene.
- **A spending guard.** Flow's price is read before a clip starts, and a clip above your limit is not made.
- **Finishing on your own computer, for free.** Narration, captions in about 100 languages, music, joining clips, and
  9:16 versions for Reels, Shorts and TikTok.
- **Remotion export.** Clips, voice and subtitles as an editable project, for titles and motion graphics.

## Install

You need **Windows 10/11 or macOS**, **[Node.js](https://nodejs.org) 22 or newer**, **Google Chrome** and a **Google
account**.

```bash
git clone https://github.com/404raishin/higgsflow-mcp.git
cd higgsflow-mcp
npm install
npm run build
npm run login
```

The last command opens the Chrome window. Sign in to Google yourself, open or create a Flow project, and leave the window
open. The program never sees your password. This Chrome is separate from your everyday one.

> **Where to put the folder:** your home folder is best. On a Mac, avoid Desktop, Documents and Downloads, where macOS can
> refuse access (`EPERM`). On Windows, avoid folders that OneDrive syncs.

Some features need one more free program:

| For | Install |
|---|---|
| Joining clips, captions, narration, vertical versions | **FFmpeg**: `winget install Gyan.FFmpeg` or `brew install ffmpeg` |
| Captions and hearing words | **whisper.cpp**: `whisper-cli.exe` from its [releases](https://github.com/ggml-org/whisper.cpp/releases) on your PATH, or `brew install whisper-cpp`. The speech model downloads by itself the first time |
| Titles and motion graphics | **Remotion**: any project made with `npx create-video@latest` |

## Connect it to Claude, Antigravity, OpenCode or Codex

Use the full path to your own folder in place of `/path/to`.

**Claude Code**

```bash
claude mcp add --scope user higgsflow-mcp -- node /path/to/higgsflow-mcp/dist/index.js
```

**Claude Desktop and Antigravity** use the same entry. Add it beside any servers already in the file:

```json
{
  "mcpServers": {
    "higgsflow-mcp": { "command": "node", "args": ["/path/to/higgsflow-mcp/dist/index.js"] }
  }
}
```

| App | File |
|---|---|
| Claude Desktop | Settings → Developer → Edit Config (`claude_desktop_config.json`) |
| Antigravity | `~/.gemini/config/mcp_config.json` |

On Windows, double the backslashes: `"C:\\Users\\you\\higgsflow-mcp\\dist\\index.js"`.

**OpenCode**

```bash
opencode mcp add --global higgsflow-mcp -- node /path/to/higgsflow-mcp/dist/index.js
```

**Codex**

```bash
codex mcp add higgsflow-mcp -- node /path/to/higgsflow-mcp/dist/index.js
```

Other MCP apps, such as Cursor and VS Code, take the same command and path. ChatGPT cannot use it, because it only reaches
servers on the internet.

Quit the app completely, open it again, and ask: *"Check my Flow session."* You should get your plan and credits back.
Two apps can be open at once: the first one drives Flow, and the others pass their requests to it.

## Make something

Speak in plain English; you never type tool names. The first three steps are free, and the assistant asks before it
spends credits.

1. *"Create a character called Pip, a small lamplighter in a flat cartoon style."*
2. *"Draw three stills with Pip: a dark rooftop, him lighting a lamp, the whole hillside glowing."*
3. *"Record this line with a warm documentary voice."*
4. *"Turn the stills into three 10-second shots at 360p, each starting where the last one ended."* (30 credits)
5. *"Join the shots under the narration and add captions."* (free)

Finished files land in `higgsflow-mcp-out` in your home folder, one folder for each project.

### The directing skill

`npm run install-skills` adds the `/higgsflow-mcp` command to Claude Code, Antigravity and OpenCode. It plans the shots,
tries the look with free images, and gives you the price before anything is made.

| Command | What you get |
|---|---|
| `/higgsflow-mcp product` | Studio photos of a real product: the full set, or one angle such as `product 3/4 right` |
| `/higgsflow-mcp product video` | A product ad from a photo |
| `/higgsflow-mcp ugc` | An ad with a presenter talking to camera |
| `/higgsflow-mcp cartoon` | A cartoon with the same character in every shot |
| `/higgsflow-mcp story` | A short film |
| `/higgsflow-mcp images` | Storyboards, lighting tests, a product in a scene |
| `/higgsflow-mcp edit` | Finished clips put together with titles, voice and subtitles |

Add your brief after it, for example `/higgsflow-mcp product video 15s 9:16 ad from C:\photos\bottle.png`.

## Higgsflow Studio

The same features without an assistant. While your assistant is open, go to **http://127.0.0.1:8787**. Otherwise run
`npm run studio`, or double-click **Higgsflow Studio.cmd** (Windows) or **Higgsflow Studio.command** (Mac).

![The Frames tab, with image settings and a gallery of finished stills](docs/images/studio-frames.jpg)

| Tab | Use it to |
|---|---|
| **Cast** | Make and change characters |
| **Frames** | Draw stills, free |
| **Shots** | Make clips, with the estimated price shown first |
| **Voice** | Record narration |
| **Restyle** | Change the light, weather or background of a clip |
| **Cut** | Join clips, with narration and music |
| **Vertical** | Turn a wide film into 9:16 |
| **Captions** | Put the spoken words on screen, in five styles |
| **Library** | Download or tidy what is in your Flow project |

The right-hand side shows running jobs, your saved files, and how many images and upscales you made in the last 24 hours.
The page can only be opened on your own computer.

## Tools

29 tools. Your assistant picks them by itself; this list is for reference.

| Tool | What it does |
|---|---|
| **Make** | |
| `flow_generate` | Images and clips, one scene at a time: model, size, length, first and last frame, references, price limit |
| `flow_agent_images` | Up to 50 images at once through Flow's own agent |
| `flow_continue` | A new clip from the last frame of an existing one |
| `flow_extend` | Make a clip 3 to 10 seconds longer (needs a paid Google AI plan) |
| `flow_edit` | Restyle an existing clip |
| `flow_techniques` | The 106 presets |
| **Characters** | |
| `flow_character`, `flow_character_edit`, `flow_characters` | Create, change and list characters |
| **Product photos** | |
| `flow_crop_photo` | Cut a snapshot to the product and turn it upright, so labels are copied correctly |
| `flow_frame_photos` | Give a finished set the same size and margin |
| **Flow project** | |
| `flow_status` | Sign-in, plan, credits, jobs, and what was used in the last 24 hours |
| `flow_new_project` | Start an empty Flow project |
| `flow_assets`, `flow_download`, `flow_trash` | List, download again for free, or move to Flow's Trash |
| **Jobs** | |
| `flow_wait`, `flow_cancel`, `flow_retry`, `flow_clear_jobs` | Follow, stop, repeat and tidy jobs |
| **Finish** (on your computer, no credits) | |
| `flow_narrate`, `flow_voices` | Narration with Kokoro or Google voices |
| `flow_transcribe`, `flow_captions` | Hear the words in a video and put them on screen |
| `flow_assemble` | Join clips with voice and music |
| `flow_vertical` | A 9:16 version that keeps the subject in view |
| `flow_presenter` | A talking presenter, full frame or in a corner circle |
| `flow_contact_sheet` | Many frames of a clip on one page, to check it |
| `flow_to_remotion` | An editable Remotion project |

## Good to know

- **Price.** Video on Omni 1.2 Flash costs 1 credit a second at 360p and 3 at 720p. Nothing above 25 credits
  is made unless you raise the limit (30 for continued clips). Downloading in 1080p is free but needs a paid Google AI plan. Flow shows no price for restyling and continuing, so an estimate is held against the limit instead.
- **Daily limits.** Images are free, but each model has a daily limit that depends on your plan. When Nano Banana 3 runs
  out, images carry on with Nano Banana 2.1.
- **Pace.** One job at a time, with a pause of 25 to 70 seconds between them. Nothing is done to get around Google's
  checks. Keep the computer awake while it works.
- **Exact join or fixed character.** A continued clip either starts on the exact last frame, or holds a character you
  attach. Flow cannot do both at once.
- **Interrupted jobs.** They are kept on disk. After a restart the tool looks for the result in Flow before it makes
  anything again, so you do not pay twice.
- **Google voices.** Optional. Get a free key from [Google AI Studio](https://aistudio.google.com/apikey) and paste it in
  the Voice tab. It stays on your computer. Never paste it into a chat.

## Settings

All optional, set as environment variables.

| Variable | What it sets |
|---|---|
| `HIGGSFLOW_MCP_OUTPUT` | Where finished files go |
| `HIGGSFLOW_MCP_HOME` | Where the sign-in, jobs and settings are kept (`~/.higgsflow-mcp`) |
| `HIGGSFLOW_MCP_REMOTION` | Your Remotion project |
| `HIGGSFLOW_MCP_FFMPEG`, `HIGGSFLOW_MCP_FFPROBE`, `HIGGSFLOW_MCP_WHISPER`, `HIGGSFLOW_MCP_CHROME` | Full paths, if the programs are not found by themselves |
| `HIGGSFLOW_MCP_WHISPER_MODEL` | Full path of a whisper.cpp speech model to use instead of the one downloaded by itself |
| `HIGGSFLOW_MCP_PORT` | Port of the panel (8787) |
| `HIGGSFLOW_MCP_CDP_PORT` | Port of the Chrome window (9333) |
| `HIGGSFLOW_MCP_PAUSE_MIN_S`, `HIGGSFLOW_MCP_PAUSE_MAX_S` | The pause between jobs, in seconds |
| `HIGGSFLOW_MCP_WINDOW` | `show` keeps the Flow window open instead of on the taskbar |
| `HIGGSFLOW_MCP_PATIENCE_MS` | How long a call waits before it hands back a task id to collect later (45000). Lower it for an app that gives up sooner |
| `GEMINI_API_KEY` | Google AI Studio key, if you do not save it in the panel |

## If something goes wrong

| What you see | What to do |
|---|---|
| *Not signed in*, or *no project is open* | Run `npm run login`, sign in, open a Flow project |
| A clip was made but no file arrived | Ask to download it again. It is still in Flow, and that is free |
| Everything times out | The Flow window was closed or the computer slept. Run `npm run login` |
| Captions cannot find whisper | Put the full path in `HIGGSFLOW_MCP_WHISPER`, in the `env` part of the server entry |
| Old errors in the panel | Press **Clear failed** under the job list |
| Mac: `EPERM: operation not permitted` | Move the folder out of Desktop, Documents or Downloads, and update the path |

**Updating:** in the folder, run `git pull`, `npm install` and `npm run build`. Then quit your assistant completely and
open it again.

## Development

`npm run test:quick` needs neither Chrome nor FFmpeg and runs on every push, on Windows and Linux. `npm test` runs everything against a
stand-in for the Flow page, so it spends no credits. [CLAUDE.md](CLAUDE.md) describes the code and the Flow page.

## Credits

Started as a fork of [GTAI-1/flow-mcp](https://github.com/GTAI-1/flow-mcp) by [@GTAI-1](https://github.com/GTAI-1), who
built the original Flow driver, control panel and the local voice, caption and film tools. This is now a separate project.
It is not connected to Google or Higgsfield.

## Use at your own risk

This tool works Flow's web page. It can break when Google changes that page, and automated use may be against Google's
terms of service. Use it with your own account.
