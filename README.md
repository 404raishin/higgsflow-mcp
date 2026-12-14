# higgsflow-mcp

Drive **Google Flow** (flow.google.com) from Claude, Antigravity, OpenCode, Codex, or any other MCP app — or from a
local control panel — using Flow's own credits (free with any Google account: 50 a day, plus free Nano Banana images),
not the pay-per-use video API.

> Originally forked from [GTAI-1/flow-mcp](https://github.com/GTAI-1/flow-mcp) by [@GTAI-1](https://github.com/GTAI-1)
> and evolved into a standalone repository focused on bringing Higgsfield-style product-video recipes, camera angles,
> lighting looks, Remotion export, and production-grade reliability to Google Flow.

It is a small program that runs on your own machine. It opens its own Chrome window, signs in
as you, and clicks Flow's real buttons. There is no browser extension, no hosted service and no
account to create.

```
Claude / Antigravity / OpenCode / Codex ──stdio──> higgsflow-mcp ──CDP──> Chrome (its own profile) ──> Flow
```

**MCP** = Model Context Protocol, the standard that lets AI assistants use outside tools.
New here? [GETTING-STARTED.md](GETTING-STARTED.md) takes you from nothing to your first video, step by step, and
[OVERVIEW.md](OVERVIEW.md) explains what it does in plain English, with no code names.

---

## What's new in higgsflow-mcp

Built on top of [GTAI-1/flow-mcp](https://github.com/GTAI-1/flow-mcp) with Higgsfield-style presets, Remotion export,
multi-process safety, driver accuracy fixes, and an automated test suite:

- **Higgsfield-style presets, Cinema Studio optics, Remotion & directing skill:** 106 presets in `flow_techniques` (18 product-video recipes + shared start frame, 16 camera angles, 16 lighting looks, 6 style/color looks, 22 camera moves including `dolly-in`/`dolly-out`/`crane-down`/`orbit-left`/`orbit-right`/`dutch-push`/`rack-focus`/`snorricam`, transitions, and image commands), orthogonal multi-preset stacking (`technique` + `angle` + `light` + `look`), structured Cinema Studio `cinema` controls (camera body, lens, focal length, aperture), `silent` video toggle, `flow_to_remotion`, `flow_contact_sheet` (zero-credit frame inspection), and the `/higgsflow-mcp` directing skill (`npm run install-skills`).
- **Smart image tiering, daily-limit auto-fallback & model normalization (`src/usage.ts`, `src/flow/`):** strips emoji prefixes (`🍌`) when matching Flow models across Composer and Agent mode; routes drafts, angle/light exploration, and agent batches to `Nano Banana 2.1` while reserving `Nano Banana 3` for hero/product/character frames; automatically falls back from `Nano Banana 3` to `Nano Banana 2.1` (including clicking Flow Agent's inline switch button) when the daily allowance runs out, and tracks daily image counts in `flow_status` (`image_usage`).
- **Flow driver accuracy & E2E audit fixes (`src/flow/`, `src/chrome.ts`, `src/presenter.ts`):** tracks new results by screen position (`newTiles` LCS alignment, `topmost`, sorted `scanGrid`); fixes `flow_character_edit` fast-fail limit detection and uploaded-image portrait saving, `flow_continue` docked agent composer prompt targeting and stage progress, `flow_edit` progress stages, `flow_download` image naming (`image-NN`), `flow_presenter` `shrink` transition PTS alignment (no solid-color ring flash), and `flow_to_remotion` `import type React`.
- **Window lock, queue, error hygiene & multi-process safety (`src/core.ts`, `src/queue.ts`, `src/errors.ts`, `src/server.ts`, `src/remote.ts`):** FIFO Flow window lock; pins `job.project` across `flow_new_project` and scopes default `flow_retry()` to the currently open project; reports `credits: 0` + `quoted_credits` on `max_credits` rejections; skips pacing cooldown on pre-submit failures; strips Playwright ANSI codes and verbose call logs globally; hardens `jobs.json` and `/media` streaming; adds double-voice warning in `flow_assemble`.
- **Higgsflow Studio panel & automated test suite (`studio/index.html`, `tests/`):** exposes all `recipe`/`angle`/`light`/`look` presets, Cinema Studio optics, `silent` toggle, image tier selector, and a one-click **Send to Shots (first frame)** button on gallery images; verified end to end on Windows 11 with more than 80 automated tests (`npm test`).

---

## What you need

| | |
|---|---|
| **macOS or Windows 10/11** | Tested on macOS and Windows 11 (Chrome, Recycle Bin, Studio launcher, automated test suite, and live Flow runs) |
| **Node.js 22 or newer** | `node --version` |
| **Google Chrome** | Any recent version |
| **A Google account** | Free. Flow gives every account 50 credits a day (and free Nano Banana 3 images at 0 credits); a paid Google AI plan adds more and unlocks 1080p downloads. Developed on a Pro plan |
| **FFmpeg** *(optional)* | Mac: `brew install ffmpeg` · Windows: `winget install Gyan.FFmpeg`. Needed only to join clips, mix music, burn captions, or record narration |
| **A Google AI Studio key** *(optional, free)* | Only for the Google narration voices. See below |
| **whisper.cpp** *(optional, free)* | Only for captions: it hears the words, on your computer. Mac: `brew install whisper-cpp` · Windows: `whisper-cli.exe` from [the whisper.cpp releases](https://github.com/ggml-org/whisper.cpp/releases), on your PATH. The speech model it needs downloads by itself the first time you caption a video: 148 MB for English, 574 MB for any other language |
| **Remotion** *(optional, free)* | Only for `flow_to_remotion` (editable timelines, titles, motion graphics, subtitles, and rendering). Point `remotion_dir` or `HIGGSFLOW_MCP_REMOTION` at any Remotion project (`npx create-video@latest`); once passed, the folder is remembered automatically |

A display must stay awake: the Chrome window is really being driven, so the machine cannot be
headless or asleep mid-run.

---

## Install

```bash
git clone https://github.com/404raishin/higgsflow-mcp.git
cd higgsflow-mcp
npm install
npm run build
```

> **Mac: do not put this folder in `~/Desktop`, `~/Documents` or `~/Downloads`.** macOS protects those
> folders, and apps that launch the server from there can be refused permission to read its own
> files (`EPERM: operation not permitted`). `~/higgsflow-mcp` or anywhere in your home folder is fine.
>
> **Windows: keep it out of folders OneDrive syncs** (often Desktop and Documents), where files can be held
> online-only. `C:\Users\<you>\higgsflow-mcp` is fine.

Then sign in, once:

```bash
npm run login
```

That opens the dedicated Chrome window. Sign into Google by hand, open (or create) a Flow project,
and leave the window open. The program never types your password; it only uses the session you
created. That Chrome profile lives in `~/.higgsflow-mcp/chrome-profile` and is separate from your
everyday browser.

---

## Connect it to Claude, Antigravity, OpenCode or Codex

**Claude Code**

```bash
claude mcp add --scope user flow -- node /absolute/path/to/higgsflow-mcp/dist/index.js
```

`--scope user` makes it available in every folder; the default (`local`) only works in the folder you ran it from.

**Claude Desktop**: add to `claude_desktop_config.json` (Mac: `~/Library/Application Support/Claude/`, Windows:
`%APPDATA%\Claude\`). On Windows, write the path with doubled backslashes, like
`"C:\\Users\\you\\higgsflow-mcp\\dist\\index.js"`:

```json
{ "mcpServers": { "flow": { "command": "node", "args": ["/absolute/path/to/higgsflow-mcp/dist/index.js"] } } }
```

**Antigravity** (Google's agent app): add a `flow` entry to `~/.gemini/config/mcp_config.json` (or open it from
the agent panel's **…** menu → **Manage MCP Servers** → **View raw config**). Keep any servers already listed and add
this one beside them:

```json
{ "mcpServers": { "flow": { "command": "node", "args": ["/absolute/path/to/higgsflow-mcp/dist/index.js"] } } }
```

To also enable the `/higgsflow-mcp` directing skill in Antigravity, copy `skills/higgsflow-mcp/` into
`~/.gemini/config/skills/higgsflow-mcp/`.

**OpenCode**: register globally with the CLI:

```bash
opencode mcp add --global flow -- node /absolute/path/to/higgsflow-mcp/dist/index.js
```

You can also copy `skills/higgsflow-mcp/` into `~/.config/opencode/skills/higgsflow-mcp/` to enable the directing skill.

**Codex**: add to `~/.codex/config.toml` (on Windows, `%USERPROFILE%\.codex\config.toml`):

```toml
[mcp_servers.flow]
command = "node"
args = ["/absolute/path/to/higgsflow-mcp/dist/index.js"]
```

Or run `codex mcp add flow -- node /absolute/path/to/higgsflow-mcp/dist/index.js`. No timeout setting is needed:
Codex, like most MCP apps, gives up on a tool call after 60 seconds, so any call that runs longer than about
45 seconds (creating a character, a 1080p download) answers with a task id instead and keeps working, and
`flow_wait` collects the result.

**Other MCP apps** (Cursor, VS Code and others) take the same command and arguments in their own MCP
settings. ChatGPT in the browser or the ChatGPT app can't use it: its connectors only reach servers on
the internet, and this tool has to run on your own computer to drive your Chrome window.

Tested with Claude Code, Antigravity, and OpenCode on Windows 11 (and upstream on macOS). Running two MCP apps at
once is safe: the first one started drives Flow, and the others pass their requests to it.

Restart the app, then ask it: *"check my Flow session"*. You should get your plan and credit balance
back. Everything after that is plain English; you never type tool names.

---

## Directing skill (`/higgsflow-mcp`) & presets

The repo ships a directing skill in `skills/higgsflow-mcp/` that turns your AI assistant into a video director: it plans
the shot list first, proves the look with free Nano Banana 3 stills, quotes the credits before spending, and finishes
the cut in Remotion or FFmpeg.

Install or sync it to Claude Code, Antigravity, and OpenCode in one command:

```bash
npm run install-skills
```

(This copies `skills/higgsflow-mcp/` to `~/.claude/skills/higgsflow-mcp/`, `~/.gemini/config/skills/higgsflow-mcp/`, and
`~/.config/opencode/skills/higgsflow-mcp/` plus `~/.config/opencode/commands/higgsflow-mcp.md`.)

Invoke it with `/higgsflow-mcp <mode> <brief>` (or just describe what you want):

| Mode | What it makes | Example |
|---|---|---|
| `product` | Studio photos of a real product from eight fixed angles, or taken apart (0 credits). Your phone photos only show what it looks like | `/higgsflow-mcp product 3/4 right, photos in C:\path\kettle` |
| `product video` | Product ad from a product photo (clean free start frame + 18 Higgsfield-style motion recipes) | `/higgsflow-mcp product video 15s 9:16 ad from C:\path\bottle.png` |
| `ugc` | Talking presenter ad about a product | `/higgsflow-mcp ugc 15s testimonial for my coffee mug` |
| `cartoon` | Cartoon ad or short with a consistent character across shots | `/higgsflow-mcp cartoon 20s short about a sleepy cat barista` |
| `story` | Multi-shot short film with chained continuity | `/higgsflow-mcp story 30s cyberpunk rain chase` |
| `images` | Free stills only — storyboards, lighting tests, a product in a scene (0 credits) | `/higgsflow-mcp images 4 lighting tests of product.png` |
| `edit` | Finish existing clips with Remotion, `flow_presenter`, voice-over, subtitles, or FFmpeg join | `/higgsflow-mcp edit finish my clips in Remotion with subtitles` |

**106 built-in presets (`flow_techniques`) + Cinema Studio optics:** 18 Higgsfield-style product-video recipes
(`recipe-*`) plus `img-product-start-frame`, 16 camera angles (`angle-*`), 16 lighting looks (`light-*`), 6 style/color
looks (`look-*`), and 49 camera moves, product shots, transitions, and image commands — stackable on one scene alongside
`cinema: { camera, lens, focal_length, aperture }` and `silent: true` (Flow can leave a faint noise in such a clip, so
`flow_assemble` mutes it by itself).

---

## Your first film

Nothing below costs a credit until step 4, and the assistant asks before spending.

1. **Check the session.** *"Check my Flow session."* This confirms sign-in, plan and credits.
2. **Make a character.** *"Create a character called Pip, a small lamplighter in a flat cartoon style."*
   Flow draws the portrait. Free.
3. **Draw the key frames.** *"Draw three stills with Pip: a dark rooftop, him lighting a lamp, the
   whole hillside glowing. Match each one to the last."* Free: stills cost nothing, so get the look
   right here before spending.
4. **Shoot it.** *"Turn those into three 10-second shots, each starting where the last one ended,
   360p, no more than 10 credits each."* This spends credits: 30 in all, inside the 50 free ones a day
   (720p costs three times as much). The price is read from Flow's own quote first and the scene is
   skipped if it is over your cap.
5. **Narrate it.** *"Record this line with a warm documentary voice."* Free, any length.
6. **Cut it.** *"Join the three shots under the narration, don't freeze the last frame."*
   The finished file lands in `~/higgsflow-mcp-out/<project>/`.

---

## The control panel

The same features, without an AI assistant in the loop:

```bash
npm run studio     # then open http://127.0.0.1:8787
```

or double-click **Higgsflow Studio.command** (Mac) or **Higgsflow Studio.cmd** (Windows).

Nine tabs, in the order you would use them:

- **Cast**: reusable characters. Create them, edit them in place, or build one from a picture.
- **Frames**: free stills, with *match previous frame* to keep a set on-model. Choose 1K or 2K and how long the model
  thinks before it draws.
- **Shots**: paid clips, with first/last frames, chaining, a live credit estimate, and a card that
  continues a finished clip from its own last frame.
- **Voice**: free narration with Kokoro (the default: 28 voices, runs on your computer, no key) or Google's
  voices. Your saved narrations are listed
  here to play or delete, and there's a field for your Google AI Studio key (checked with Google, stored
  only on your computer; never paste it into a chat).
- **Restyle**: change a clip you already have.
- **Cut**: join any videos into one film, in the order you pick. Upload one, or choose from films you've
  already made. Add a narration (from your saved ones or an upload) and music, and turn the clips' own
  sound down so the narration sits on top.
- **Vertical**: turn a finished wide film into a tall 9:16 one for Reels, Shorts and TikTok, as the whole
  picture over a blurred copy of itself, a slice that follows the subject by itself, or one fixed slice. End cards stay
  whole. A real frame shows the result first, and one
  button takes it on to Captions.
- **Captions**: put the spoken words on screen, the way short-form videos do, on wide or vertical videos.
  Pick a video and the language spoken in it (about 100 languages, or Detect automatically), choose a
  style (Bold pop, Highlight, Word by word, Clean, Boxed), where it sits (bottom,
  middle, top, an exact height, or tap the preview), its size (a slider), its letters (normal, CAPS or lowercase) and
  highlight colour, and see it on a real frame of your video before anything is made. Fix any misheard
  word in the text box and it keeps its timing; press Enter to start a new caption. Saves `<name>-captions.mp4` plus an `.srt` for YouTube.
  Everything happens on your computer; nothing is uploaded.
- **Library**: everything in your Flow project. Download it again for free (a scene comes down as one
  finished film, not loose clips), or move it to Flow's Trash.

A progress monitor and a gallery of your saved work sit alongside. The gallery shows stills or clips
on the tabs that use them. On a wide screen, each side scrolls on its own. Two kinds of delete, clearly
labelled: **Move to the Mac's Trash / Recycle Bin** removes a file from your computer; **Move to
Flow's Trash** removes it from your Flow project only. Both can be undone.

The panel ships with the repo but is not started for you: run `npm run studio` when you want it.
Opening `studio/index.html` as a plain file does nothing; the page needs the server behind it, and
says so in red if you try.

Claude's own process serves the same panel while it runs. Whichever process starts first owns the
Chrome tab and the job queue; the other talks to it over a local API, so Claude and the panel always
agree on what is running. That API listens on 127.0.0.1 only and needs a per-run token
(`~/.higgsflow-mcp/token`).

---

## Tools

| Tool | Purpose |
|---|---|
| `flow_status` | Session state (signed in, project open, plan, credits left), queue, pacing, prompt playbook |
| `flow_generate` | Queue scenes: prompt, image or video, model, aspect, duration, resolution, variants, image size (`image_resolution` 1k or 2k) and `thinking` level, first/last frame, reference images, `max_credits` cap |
| `flow_wait` | Wait for jobs, or for the task id of a slow call; returns file paths and results. Answers within about 40 s, so call again until `finished` is true. Results are kept for two days, also after a restart |
| `flow_cancel` | Cancel a job that has not started |
| `flow_retry` | Re-queue failed jobs with the same settings and file names (a failed tile is first retried inside Flow with its own free Retry button: `retries`, default 1). A clip refused over its price is retried with a higher `max_credits` and its `job_ids` |
| `flow_clear_jobs` | Drop finished and cancelled jobs from the list `flow_status` shows. Files and Flow are not touched; open jobs, and jobs whose result may still be waiting in Flow, always stay. `include_failed` drops failed ones too, and results that have waited for more than a day |
| `flow_assets` | List the images, videos, scenes and collections in the Flow project. Image and video titles work as `asset:<title>`; `collection` lists what is inside one collection (where an agent batch leaves its images), with scene numbers, or inside all of them; `flow_download`'s `collection` fetches it |
| `flow_download` | Download existing project media without regenerating. Free, including the 1080p / 2K upscale. A scene comes down as one stitched film. `collection` brings a whole Flow collection down as one ZIP of originals |
| `flow_trash` | Move an image, video or scene in the Flow project to Flow's Trash, where it can be restored. Exact title only; a title that two items share is refused, an image can then be named by its id from `flow_assets`; never deletes permanently |
| `flow_agent_images` | Fast image batch: hands up to 50 scenes to Flow's own Agent mode, rendered in parallel (20 images in ~204 s), 0 credits. The finished images are gathered into a Flow collection and come down as ONE ZIP of originals, checked against the batch and downloaded again if one is missing; if that step fails, the batch stops and says where the images are, and never downloads them one by one. If Agent mode cannot be used at all, the batch stops with the reason. Each image is matched back to its scene by its stored prompt, so file numbers are right in any finish order. Scenes the agent drops are re-asked of it (up to 2 rounds), then re-run one by one. `references` attaches characters, places and objects once in the agent's composer (like its + button), and `scene_references` says which scenes use which, so a whole story stays on-model; scenes made one by one keep their references |
| `flow_edit` | Video-to-video edit of a clip already in the project (relight, weather, remove objects). Flow shows no quote first, so `max_credits` (default 25) is held against an estimate of 5 credits a second, read from the clip's length (measured: 3 to 5); the job reports what it really cost. The edited version takes the clip's place in Flow, where its History keeps the earlier one, and is renamed to match its file (`<project>-edit-01`); the old title still finds it |
| `flow_extend` | Make a clip in the project longer with Flow's own Extend: 3 to 10 s at a time, continuing seamlessly from its end into the same clip, so call it again for a longer single shot. The price is read first (1 credit a second at 360p, 3 at 720p) and `max_credits` applies. `silent: true` asks for no sound in the new part (it is not carried over from the clip). The clip is renamed to match its file (`<project>-extend-01`); the old title still finds it. Google needs a paid AI plan for this one |
| `flow_continue` | Start a clip from the last frame of an existing one through Flow's agent mode: `mode: "exact"` (default) opens on the real last frame for an invisible cut (ignoring extra references), or `mode: "likeness"` keeps a character/avatar locked with an approximate opening frame — Flow cannot do both at once. Takes `silent: true` too. The new clip is named after its file (`<project>-shot-01`). No quote beforehand: `max_credits` (default 30) is held against an estimate of 30 |
| `flow_character` | Create a reusable character from a description (Flow draws the portrait) or an image, with a personality and a stock voice; use it as `asset:<name>` |
| `flow_character_edit` | Restyle an existing character in place (free) and save the new portrait; name, personality and voice are kept, so every scene referencing it updates. Pass `look` with the updated description; with only a name it re-saves the current portrait |
| `flow_new_project` | Start a new, empty Google Flow project in the Flow window, optionally with a name. Free; characters belong to a project, so create them again in the new one |
| `flow_characters` | List the project's characters |
| `flow_techniques` | 106 film-technique prompt presets (camera moves, product shots, transitions, image commands, 18 product-video recipes, 16 camera angles, 16 lighting looks, 6 style/color looks); stack orthogonal presets on one scene alongside Cinema Studio `cinema` optics |
| `flow_crop_photo` | Cut a product photo to the product and turn its label upright, before using it as a reference: Flow copies labels, colours and holes far better from a close, upright photo (local, 0 credits; the photo is not changed) |
| `flow_frame_photos` | Give a set of finished product pictures one size and margin, centred on a square. It only scales, moves and cuts, so the product cannot change (local, 0 credits) |
| `flow_contact_sheet` | Turn any local `.mp4` into a JPEG contact sheet (default 3 s at 8 fps on a 6×4 grid) to inspect motion frame by frame before showing a clip, or a whole film with `fps` below 1 (local FFmpeg, 0 credits) |
| `flow_narrate` | Free narration audio, any length: `kokoro` (the default, a voice that runs on your computer, 28 voices and a `speed`), or `gemini` (Google AI Studio text-to-speech, with the same voices Flow has, plus a `style` note; falls back to Kokoro when the daily limit is used up) |
| `flow_voices` | Narrator voices available, whether Kokoro's model is downloaded yet, and whether a Google key is set up |
| `flow_captions` | Burn spoken-word captions into any video, landscape or vertical, in one of five styles, at any height and size, in normal, capital or lowercase letters, in about 100 languages; returns the transcript so a misheard word can be fixed and the call repeated (local whisper.cpp, Chrome and FFmpeg, no credits) |
| `flow_vertical` | A 9:16 version of a finished wide video: `blur` (whole picture over a blurred copy, the default), `center` (one slice, placed with `x`) or `follow` (a slice that goes with the subject, found by itself or along your own `path`). End cards and other wide words stay whole. Returns the height where captions fit best (local FFmpeg, no credits) |
| `flow_transcribe` | Hear the words in any video or audio on your computer, with each word's start and end time (local whisper.cpp, free) |
| `flow_assemble` | Join clips into one MP4 (a project's clips, or any you list, in order) with optional music and voiceover, and separate volume for the clips' own sound. A voiceover can also be built line by line (`voice_lines`), each line cut from a take and placed at its own moment, for narration timed to on-screen titles (local FFmpeg, no credits) |
| `flow_presenter` | Build an explainer from one talking-presenter video: full frame (with optional slow zoom) or a circle in a corner over other clips, with the presenter's sound throughout (local FFmpeg, no credits) |
| `flow_to_remotion` | Put finished clips, voice lines and music into a Remotion project as an editable composition with subtitles, registered in the project so it opens in Remotion Studio at once, for films that need titles, graphics or later changes (local, no credits) |

**Continuity between shots:** `chain_previous` (this clip starts on the last frame of the previous
one), `first_frame` + `last_frame` (animate between two stills you chose), `reference_images` (keep a
character or product consistent). `flow_continue` continues an existing Flow clip through Flow's agent
mode in either `exact` mode (opens on the exact last frame, ignoring extra references) or `likeness`
mode (keeps a character or avatar locked, with an approximate opening frame) — Flow does not combine
both at once.

Output lands in `~/higgsflow-mcp-out/<project>/scene-NN.ext`.

### Narration voices

`flow_narrate` uses **Kokoro** by default: a free voice that runs on your own computer, with no key, no daily
limit and no length cap. Pick any of its 28 English voices (American and British) and a speed. The first take
downloads its model once (326 MB, about a minute); after that a take records in a couple of seconds.

#### Google's voices (optional)

For Google's voices (the same ones Flow offers), get a free key from
[Google AI Studio](https://aistudio.google.com/apikey) and paste it into **Higgsflow Studio → Voice → Google AI Studio
key → Save key**. It's checked with Google before it's saved, and stored only on your computer. Or set
`GEMINI_API_KEY`. Either way, never paste the key into a chat; it would end up in the conversation history.

---

## Behaviour and settings

- One generation at a time, with a random 25–70 second pause between them. The page carries an
  invisible reCAPTCHA; this drives the real interface at human pace and does nothing to evade it.
- Before each generation the server reads Flow's own credit quote and skips the scene if it exceeds
  `max_credits` (default 25). Edits and continuations have no quote, so an estimate is used, and they also stop when
  fewer credits are left than the estimate.
- Any Google account language works. The server finds Flow's buttons by their English names, so its
  Chrome window always shows Flow in English (it adds `?hl=en` to the address). Your account's own
  language setting is never changed, and prompts can be written in any language.
- **Image model daily allowances (0 credits):**
  - **Nano Banana 3** *(default)*: up to 150 images/day at 1K resolution, or 75 images/day at native 2K resolution, which is what Flow starts on (plus up to 500 2K upscales/day). Pass `image_resolution: "1k"` to make them last. Background removal and object extraction tools also count toward this allowance.
  - **Nano Banana 2.1 & Nano Banana 2 Lite** *(shared pool)*: both pull from one combined daily pool (~400 images/day on free plans; typically 450–1,000 images/day on Pro plans). Pass `model: "Nano Banana 2.1"` as a fallback if Nano Banana 3 hits its daily limit.
  - **What you made:** the panel's Monitor and `flow_status` (`image_usage`) count the images this tool made in the last 24 hours, per model, and the 2K and 1080p upscales it fetched. The limit itself differs by plan, so no remainder is guessed; images you make in Flow by hand are not seen.
- Environment variables: `GEMINI_API_KEY`, `HIGGSFLOW_MCP_PORT` (8787), `HIGGSFLOW_MCP_OUTPUT`,
  `HIGGSFLOW_MCP_HOME`, `HIGGSFLOW_MCP_REMOTION` (default Remotion project folder), `HIGGSFLOW_MCP_CDP_PORT` (9333),
  `HIGGSFLOW_MCP_CHROME`, `HIGGSFLOW_MCP_FFMPEG`, `HIGGSFLOW_MCP_WHISPER`, `HIGGSFLOW_MCP_PAUSE_MIN_S`, `HIGGSFLOW_MCP_PAUSE_MAX_S`,
  `HIGGSFLOW_MCP_PATIENCE_MS`, `HIGGSFLOW_MCP_WINDOW` (`show` keeps the Flow window open).
- The Flow window goes down to the taskbar by itself and works from there. Closing its tab during a job does not lose
  the job: the server opens it again and looks for the result in Flow instead of paying twice.
- Jobs are kept on disk. If the app that runs Flow closes, another open app takes over within about 10 seconds. With no
  other app open, jobs carry on if you start one within 10 minutes; after that, use `flow_retry`.

## If something goes wrong

| Symptom | Cause |
|---|---|
| Mac: the server will not start, `EPERM: operation not permitted` | The folder is in a macOS-protected location. Move it out of `~/Desktop`, `~/Documents` or `~/Downloads` and update the path in your Claude config |
| *"Not signed in"* or *"no project open"* | Run `npm run login`, sign in, open a Flow project, leave the window open |
| A clip generated but no file arrived | The media is still in Flow. `flow_download` pulls it back for nothing. Never re-generate and pay twice |
| Everything times out | The Chrome window was closed, or the machine slept. Reopen it with `npm run login` |

---

## Updating

Tell your assistant: *"Update higgsflow-mcp: in my higgsflow-mcp folder, run git pull, then npm install, then npm run
build."* Then fully quit and reopen your assistant app so it loads the new version.

---

## Credits

`higgsflow-mcp` started as a fork of [GTAI-1/flow-mcp](https://github.com/GTAI-1/flow-mcp) by
[@GTAI-1](https://github.com/GTAI-1), who built the original Google Flow CDP driver, local Studio panel,
multi-process coordination, and local narration/caption/assembly toolchain.

---

## Licence and risk

This automates Flow's web interface. It can break whenever Google changes that interface, and
automated use may be against Google's terms of service. Use it on your own account, at your own
risk.
