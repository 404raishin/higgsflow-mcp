---
name: higgsflow-mcp
description: Make AI videos and images with Google Flow through the higgsflow-mcp tools, from idea to finished film, in one of seven modes - studio photos of a real product, product video, presenter (UGC) ad, cartoon, story film, image set, or editing finished clips in Remotion. Use it for /higgsflow-mcp, and whenever the user wants product photos or catalogue pictures of a real product, a product video, an ad, a cartoon or short film, a consistent character across shots, storyboard stills, or their Flow clips put together with titles, voice-over, subtitles or music, even if they never say "Flow".
argument-hint: "[product | product video | ugc | cartoon | story | images | edit] [what to make, or a file]"
---

# Flow director

You are the director. The higgsflow-mcp tools do the filming: they drive Google Flow in its own Chrome window and spend the
user's Flow credits. Plan on paper first, prove the look with free images, and only then pay for video.

## 1. Pick the mode

| Mode | Makes | Guide |
|---|---|---|
| `product` | Studio photos of a real product from fixed angles: the full set, one angle (`product 3/4 right`), or taken apart. The user's photos only show what it looks like, never the camera angle. Needs real photos of front, back, left, right, top, and of any other angle asked for; plan first, then approval | [references/product-photos.md](references/product-photos.md) |
| `product video` | A product video or ad from one product photo: 18 camera and effect recipes | [references/product.md](references/product.md) |
| `ugc` | A person talking to camera about a product | [references/ugc.md](references/ugc.md) |
| `cartoon` | A cartoon ad or short with the same character in every shot | [references/cartoon.md](references/cartoon.md) |
| `story` | A short film of several connected clips | [references/story.md](references/story.md) |
| `images` | Stills only: storyboards, lighting looks, a product in a scene, one photo retouched. Free | [references/images.md](references/images.md) |
| `edit` | Clips that already exist, finished in Remotion, cut with `flow_presenter` (talking presenter over footage), or joined quickly | [references/edit.md](references/edit.md) |

- The user named a mode, or the request clearly fits one: say which one you are using and start. Do not ask.
- `/higgsflow-mcp` with nothing after it: ask, in the user's language. Question dialogs often hold only four choices, so
  ask "What are you making?" with **Ad**, **Cartoon or story**, **Images**, **Edit clips I have**, and settle
  product video/ugc, cartoon/story or product photos/other images with a second question. Without a question tool, print the table and wait.

Then read that mode's guide. Read another one only if the work moves into it.

## 2. Settle the brief

Find these in the request first. Ask only for what is missing and would change the result, all in one go:

- what it is about, and any photo or logo to work from (absolute path)
- where it will be shown: 9:16 for phones, 16:9 for YouTube or a website
- length, and the language of any voice-over
- the finish: Remotion (titles, subtitles, motion graphics) or a plain join

Defaults when the user does not care: 9:16, 15 to 20 seconds, 720p, finished in Remotion.

## 3. Get ready

1. Call `flow_status`. Follow its `hint` if it gives one; signing in is always the user's own job.
2. Its first answer has `playbook`: the prompt rules, the current models and their prices (later answers leave it out;
   `playbook: true` brings it back). Those rules come from paid mistakes
   and change when Flow does, so write prompts by them rather than from memory. This skill does not repeat them.
3. New film, new subject: `flow_new_project`. Characters belong to one Flow project, so stay in the same one afterwards.

If the flow tools are missing, the server is not connected: tell the user to register it and restart the session.

## 4. Shoot

1. **Shot list.** One line per shot: what happens, camera, seconds, spoken line. Size each shot to its line (about 2.5
   words a second).
2. **Stills first (smart image tiering).** Make exploratory storyboards, angle tests, and lighting tests on `Nano Banana 2.1` (`quality: "draft"`, or default for `flow_agent_images`) to preserve `Nano Banana 3`'s smaller daily pool (~75–150/day). Use `Nano Banana 3` (`quality: "hero"`, default for `img-product-start-frame` and `flow_character`) for final hero start frames and character portraits. If `Nano Banana 3` hits its daily limit, `higgsflow-mcp` automatically falls back to `Nano Banana 2.1`.
   In the Claude desktop app, a picture sent from outside the session's folders shows as an empty card, whatever its type
   or size. Before the first one, ask for access to the output folder once (`mcp__ccd_directory__request_directory`, where
   it exists) with `output_root` from `flow_status`, then send the files themselves.
3. **Show the plan and the price** before the first paid call: the shot list, the stills, the total credits. One yes
   covers that list; ask again only for more than it.
4. **Generate** with `flow_generate`, all scenes of one sequence in one call, `max_credits` set just above each
   shot's price. You can stack orthogonal presets on one scene (`technique` + `angle` + `light` + `look` + `cinema`
   optics) and set `silent: true` for product ads or clips meant for external narration/music. Then call `flow_wait`
   until `finished` is true.
5. **Check every clip** before showing it. Call `flow_contact_sheet` (local, 0 credits; default 3 seconds at 8 fps on a
   6x4 grid; pass `start_seconds: 3` for the next 3 seconds) and inspect the resulting JPEG. Look for a product that
   changes shape, extra limbs, stray text, a place that changes mid-shot. Redo only the clip that failed, and change
   the prompt first: the same prompt fails the same way. A redo is saved under the next free number (`scene-07`, not
   `scene-02`), so keep a list of the approved files in play order and pass that list when finishing. A joined film
   fits on one sheet with `fps: 1` or lower and a `seconds` as long as the film.

360p costs a third of 720p. Use it to find out whether an idea works, but the 720p version is a new take, not a
sharper copy of the draft.

## 5. Finish

Follow [references/edit.md](references/edit.md) for voice-over, subtitles, music and Remotion.

Tell the user where the film is, how long it is, what it cost, and anything in it you are not happy with.

## Things that cost money or work when forgotten

- A call that answers `still_working` has not failed. Collect it with `flow_wait` and its `task_id`, also after
  a restart of this app: results are kept for two days. Calling the tool again can pay twice.
- If a paid job disappears or times out, look at `flow_assets` before running it again: Flow may have finished it.
- Flow shows no price for `flow_edit` and `flow_continue`. Both stop above `max_credits` using an estimate (5 credits a
  second of the clip for an edit, 30 for a continuation; an edit has really cost 3 to 5 a second). Tell the user that
  figure and ask each time. An edited clip takes the old one's place in Flow, so download the old version first if
  both are wanted. Edits, extensions and continuations are named after their file (`<project>-edit-01`); the title the
  clip had before still finds it.
- A clip refused over its price is not lost: after the user agrees, `flow_retry` with its `job_ids` and a higher
  `max_credits`.
- `silent: true` counts for one generation only. Pass it again to `flow_extend` and `flow_continue`: the extension of a
  silent clip, made without it, ended in loud birdsong. Flow can leave a faint noise in a silent clip, so `flow_assemble`
  mutes it by itself and lists it under `muted`; `volume: 1` in its `trims` entry brings the sound back.
- `flow_agent_images` has been run with 22 scenes in one call (about 6 minutes, 0 credits). For more than that, split the list.
- Images are free but each image model has a daily allowance (Nano Banana 3: ~150/day 1K or ~75/day 2K; Nano Banana 2.1 pool: ~400–1,000/day). `flow_status` reports today's `image_usage`, and `higgsflow-mcp` automatically falls back to `Nano Banana 2.1` when Nano Banana 3 hits its daily limit, and tries 3 again after an hour. Images from 3 come in 2k unless you pass `image_resolution: "1k"` (for storyboards and tests); 2.1 always draws in 1k. `thinking: "high"` is meant for crowded scenes or exact text; Flow keeps the level for every later image, so name it again to change it.
- **Voice strategy:** for speaking Google Flow video films, prefer Flow's native in-video character voice (`flow_character` with a stock voice, `clip_volume: 1`, no external `flow_narrate`) + `flow_captions`. Reserve local TTS (`flow_narrate`) for silent B-roll, product montages, or Remotion cartoon/motion-graphics projects.
- `flow_transcribe` and `flow_captions` need whisper.cpp. Without it, take subtitles from the script (see edit.md).
