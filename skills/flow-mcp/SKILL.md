---
name: flow-mcp
description: Make AI videos and images with Google Flow through the flow-mcp tools, from idea to finished film, in one of six modes - product ad, presenter (UGC) ad, cartoon, story film, image set, or editing finished clips in Remotion. Use it for /flow-mcp, and whenever the user wants a product video, an ad, a cartoon or short film, a consistent character across shots, storyboard stills, or their Flow clips put together with titles, voice-over, subtitles or music, even if they never say "Flow".
argument-hint: "[product | ugc | cartoon | story | images | edit] [what to make, or a file]"
---

# Flow director

You are the director. The flow-mcp tools do the filming: they drive Google Flow in its own Chrome window and spend the
user's Flow credits. Plan on paper first, prove the look with free images, and only then pay for video.

## 1. Pick the mode

| Mode | Makes | Guide |
|---|---|---|
| `product` | A product clip or ad from one product photo: 18 camera and effect recipes | [references/product.md](references/product.md) |
| `ugc` | A person talking to camera about a product | [references/ugc.md](references/ugc.md) |
| `cartoon` | A cartoon ad or short with the same character in every shot | [references/cartoon.md](references/cartoon.md) |
| `story` | A short film of several connected clips | [references/story.md](references/story.md) |
| `images` | Stills only: storyboards, product angles, lighting looks. Free | [references/images.md](references/images.md) |
| `edit` | Clips that already exist, finished in Remotion, cut with `flow_presenter` (talking presenter over footage), or joined quickly | [references/edit.md](references/edit.md) |

- The user named a mode, or the request clearly fits one: say which one you are using and start. Do not ask.
- `/flow-mcp` with nothing after it: ask, in the user's language. Question dialogs often hold only four choices, so
  ask "What are you making?" with **Ad**, **Cartoon or story**, **Images**, **Edit clips I have**, and settle
  product/ugc or cartoon/story with a second question. Without a question tool, print the table and wait.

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
2. It returns `playbook`: the prompt rules, the current models and their prices. Those rules come from paid mistakes
   and change when Flow does, so write prompts by them rather than from memory. This skill does not repeat them.
3. New film, new subject: `flow_new_project`. Characters belong to one Flow project, so stay in the same one afterwards.

If the flow tools are missing, the server is not connected: tell the user to register it and restart the session.

## 4. Shoot

1. **Shot list.** One line per shot: what happens, camera, seconds, spoken line. Size each shot to its line (about 2.5
   words a second).
2. **Stills first.** Make each opening frame as a free image and look at it. A wrong product or face costs nothing here.
3. **Show the plan and the price** before the first paid call: the shot list, the stills, the total credits. One yes
   covers that list; ask again only for more than it.
4. **Generate** with `flow_generate`, all scenes of one sequence in one call, `max_credits` set just above each
   shot's price. Then call `flow_wait` until `finished` is true.
5. **Check every clip** before showing it. Make a contact sheet and look at it:
   `ffmpeg -y -i scene-01.mp4 -vf "fps=8,scale=320:-1,tile=6x4" -frames:v 1 check.jpg` (3 seconds per sheet; add
   `-ss 3` before `-i` for the next three). Look for a product that changes shape, extra limbs, stray text, a place that
   changes mid-shot. Redo only the clip that failed, and change the prompt first: the same prompt fails the same way.
   A redo is saved under the next free number (`scene-07`, not `scene-02`), so keep a list of the approved files in play
   order and pass that list when finishing.

360p costs a third of 720p. Use it to find out whether an idea works, but the 720p version is a new take, not a
sharper copy of the draft.

## 5. Finish

Follow [references/edit.md](references/edit.md) for voice-over, subtitles, music and Remotion.

Tell the user where the film is, how long it is, what it cost, and anything in it you are not happy with.

## Things that cost money or work when forgotten

- A call that answers `still_working` has not failed. Collect it with `flow_wait` and its `task_id`. Calling the tool
  again can pay twice.
- If a paid job disappears or times out, look at `flow_assets` before running it again: Flow may have finished it.
- `flow_edit` and `flow_continue` show no price in advance. Ask the user each time.
- Keep `flow_agent_images` to about 10 scenes a call until a larger batch has been run from start to finish.
- Images are free but each image model has a daily allowance. If Flow says "0 images left", tell the user and offer
  `model: "Nano Banana 2.1"`, which draws smaller pictures (1376x768 instead of 2720x1530).
- `flow_transcribe` and `flow_captions` need whisper.cpp. Without it, take subtitles from the script (see edit.md).
