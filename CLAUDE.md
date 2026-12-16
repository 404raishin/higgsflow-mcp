# higgsflow-mcp

Local MCP server (stdio, TypeScript) that drives Google Flow in a dedicated Chrome profile over CDP
(`playwright-core`, `connectOverCDP` on port 9333). No extension. Goal: feature parity with
OmniFlow (lingoflow.pro/omniflow), using subscription credits instead of the API.

## Architecture

- `src/chrome.ts` launch/attach Chrome, `?hl=en` enforcement, minimised-window handling, `openProject`
- `src/flow.ts` `runJob` and the driver's public names; the UI driver itself is `src/flow/`: `page` (tab, overlays, menus, account), `grid` (tiles),
  `composer` (settings, uploads, prompt), `downloads`, `collections`, `generate`, `characters`, `clips` (edit, extend, continue), `agent` (batches)
- `src/tasks.ts` results of slow calls kept on disk (`tasks/<id>.json`, 2 days), so `flow_wait` finds them after a restart
- `src/queue.ts` paced job queue with `jobs.json` persistence, owner-port guard, `.bad` preservation
- `src/core.ts` all tool logic, strict Zod schemas (`schemas`), FIFO Flow window lock (`LocalCore`)
- `src/server.ts` localhost HTTP API + Studio page + range-safe `/media`
- `src/remote.ts` `RemoteCore` over `http.request` (used when another process owns `HIGGSFLOW_MCP_PORT`)
- `src/index.ts` stdio MCP server (29 tools), 45 s `patient()` wrapper, version from package.json, exits when its app closes stdin and nothing is in progress, compact MCP job/technique replies
- `src/studio.ts` standalone panel launcher · `studio/index.html` Studio UI (single file, vanilla JS, mobile-first)
- `src/names.ts` settings (`HIGGSFLOW_MCP_*`) and the name copies know each other by on `/api/health`. Nothing here may read a setting on load: tests set them after importing `media.js`
- `src/files.ts` shared naming / non-overwriting file helpers · `src/media.ts` shared ffmpeg/ffprobe helpers
- `src/chain.ts`, `src/assemble.ts`, `src/presenter.ts`, `src/captions.ts`, `src/vertical.ts`, `src/reframe.ts` (finds shots, their subject and wide words by itself), `src/remotion.ts` local video/audio pipelines
- `src/kokoro.ts`, `src/kokoro-worker.ts`, `src/gemini.ts` local Kokoro and Google AI Studio TTS
- `src/platform.ts` Windows/macOS/Linux helpers (Recycle Bin, quoting) · `src/login.ts` opens the dedicated Chrome profile so the user signs in to Google by hand (`npm run login`)
- `src/techniques.ts`, `src/presets.ts`, `src/playbook.ts` 106 presets, stacking, Cinema Studio optics + prompt guidance returned by `flow_status`
- `src/usage.ts` image model tiering, daily-limit fallback (Nano Banana 3 -> 2.1 only), `usage.json` · `src/errors.ts` error clean-up · `src/inspect.ts` contact sheets · `src/photo.ts` product photos cut for use as references (into `<output>/_photos`), finished sets framed alike
- `tests/` automated test suite (`npm test`): film, numbering, queue, takeover, window-lock, continue-guard, server, panel, headless driver stand-in (`driver`, `driver-views`). `npm run test:quick` needs no Chrome or ffmpeg and is what GitHub runs.
  A test that loads `dist/` in its own process imports `./isolate.mjs` FIRST, or it writes into the user's real `~/.higgsflow-mcp`
- Manual E2E: `node scripts/e2e.mjs <project> '<scenes json>'` (spends credits unless scenes are images)

## Rules

- Never guess selectors. Map them from the live page (`ariaSnapshot`, DOM dump) before writing driver code.
- Anything that spends credits needs the user's OK first. Images (Nano Banana) cost 0 and exercise the same pipeline.
- Never enter Google credentials; the user signs in by hand via `npm run login`.
- No bot-detection evasion. The page has invisible reCAPTCHA; we only drive the real UI at human pace.
- MCP FIRST, ALWAYS. When a new Flow capability or workaround is learned, build it into the MCP before using it for
  the task at hand, and do not ask whether to - the user has made this standing. Hand-driving a path once and moving
  on is not acceptable: the next run must be able to do it through the tools. Map the selectors live, wire the
  feature in, rebuild, then carry on with the user's actual request.
- Never kill another app's `higgsflow-mcp` process (e.g. Claude Desktop's) or the owner's Chrome.
- Keep personal paths, names, emails, keys (`AIza...`, `AQ...`) and real Flow project ids out of the public repo.
- Do not reword the Higgsfield presets in `src/presets.ts` or `docs/higgsfield-recipes.md`.

## Current Flow UI map (verified through 2026-12-12, flow.google.com, `?hl=en`)

- **Projects:** `flow.google.com/project/<uuid>` (signed-out redirects to `/about` or `accounts.google.com`). Home page
  has button `New project`; project title is textbox `Editable text` (fill + Enter).
- **Overlays:** `flow-change-log-modal` ("What's new") blocks the page until paged through (`Next` inside its iframe ->
  `Get started`, or `View all changelogs` + reload). Some menus leave `.cdk-overlay-backdrop.cdk-overlay-backdrop-showing`.
- **Left navigation (`Project navigation`):** `All media`, `Images`, `Videos`, `Characters`, `Scenes`, `Uploads`, `Tools`,
  `Trash`. Blur focus inside `mat-sidenav` before pressing Escape or the drawer closes. `Create collection` adds to list
  `Collections` (textbox `Rename item`).
- **Composer (`flow-project-page flow-prompt-box .ProseMirror`):** scoped to avoid docked Tool Builder boxes. Buttons:
  `Flow Agent` (or `Agent`, `aria-pressed`), `Agent settings` (inside `flow-base-prompt-box`), `Settings trigger`,
  `Start generation`, `Add ingredients to the prompt box`, `Clear prompt`; Frames mode replaces ingredients with `Start` / `End`.
- **Settings popover:** radios `Image` | `Video`, `Frames` | `Ingredients`, `x1`–`x4`, `360p` | `720p`; video aspect
  radios `16:9` | `9:16`; image aspect menu button `Aspect ratio: <ratio>` -> `menuitemradio` (14 ratios; 9 newer ones
  require Nano Banana 3 or 2.1); `Select model family` menu (images default to newest non-Lite Nano Banana; video:
  `Omni 1.2 Flash` with `Length` range slider 3–15 s, `Veo 3.1 - Lite`); quote link `<N> credits`.
- **Agent settings (`flow-agent-panel`):** saves immediately (no Save button). Confirm radios `Always` | `Never`;
  `Image defaults ...` sub-panel holds radiogroup `Model` (bare inputs named by `<label>`), aspect menu, outputs, resolution and thinking level (the button that sums them up leaves the last two out);
  `Back` exits sub-panels. Docked agent session panels have `Close` / `Start new session`.
- **Grid:** `flow-grid-tile-container` (`aria-label` = title), virtualised inside `.page-container` with recycled DOM
  order (always sort by screen `top`, `left` rather than DOM order). Tile kinds: `flow-image-tile` (`img[data-media-id]`),
  `flow-video-tile` (`img[alt="Generated video thumbnail"]` or `<video>`), `flow-scene-tile`, `flow-collection-tile`,
  `flow-error-tile` (`.error-message-text`, `Retry` on manual tiles only).
- **Downloads & tile actions:** (JPEGs are saved as `.jpg`, never `.jpeg`) move real mouse to tile centre (`hoverTile`) -> `More options` -> `Rename`, `Download`
  (submenu `1K Original size` / `2K Upscaled` / `720p Original size` / `1080p Upscaled`), `Animate` (images), `Move to trash`
  (instant, recoverable in `Trash`). Track downloads only via CDP `Browser.setDownloadBehavior` (`allowAndName`) +
  `Browser.downloadWillBegin` / `Browser.downloadProgress` on the Flow page session.
- **Edit / Extend / Continue:** clicking a video opens `/project/<id>/edit/<uuid>` (`Skip to next clip`, `Save frame`,
  `Add clip` -> `Extend` with `Extend Length` 3–10 s slider, `Exit extend mode`, `Back button to go to previous page`).
  `flow_continue` uses `mode: "exact"` (I2V, exact last frame, ignores extra references) OR `mode: "likeness"` (R2V,
  locked character, approximate opening frame) — Flow does not combine both.
  An edit adds a step to the clip's own list (`.editor-history-container .history-step`), not a tile: same title, the tile
  shows and downloads the newest step. The tool then renames it to its file's name and keeps old -> new in
  `renamed-titles.json` (HIGGSFLOW_MCP_HOME), so an old title still finds the clip. After `Save frame` a notice (`mat-snack-bar-container`, button `Dismiss`) lies over
  the agent panel's buttons until it is dismissed or fades.
- **Character editor portraits:** every redraw joins the portrait list; after a reload Flow selects the FIRST one, and after a
  failed redraw none (button `Create portrait`), so a retry must pick the portrait again or it draws a stranger.
- **Characters (per project):** `flow-character-tile` elements; `/character/<uuid>` has `Character name`, `Select a voice`,
  `Character personality`, `Download image` (revealed on mouse hover), `Done editing` / `Done`. Its prompt bar (`flow-character-prompt-box`) has
  `Select model family` directly and NO `Settings trigger`.
- **Account panel:** button `Account details` -> link `/Google Flow credits/` + plan tier line + `Close account panel`.
  Only inside a project: the home page has another account button and no balance, and a deleted project lands on `/404?reason=project`.
  With none open, `besideFlow` reads it from the first `Open project` link in a tab of its own.
