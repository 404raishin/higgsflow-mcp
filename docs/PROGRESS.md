# Progress log

Last updated: 2026-12-12

## Goal

Claude acts as director: script and shot list, then AI shots through Google Flow (higgsflow-mcp), frame checks,
then assembly (Remotion for cartoon ads, DaVinci only for live-action grading). Voice-over is local TTS
(Qwen3 TTS or Kokoro), done outside higgsflow-mcp. No local AI image/video generation (too slow).

## Setup (Windows 11, Node 26, ffmpeg 9, Chrome)

1. Cloned GTAI-1/flow-mcp (shallow) and read the network/process/storage code before installing.
   Findings: outbound calls go only to flow.google.com, 127.0.0.1, optional Google AI Studio (narration) and
   Hugging Face (optional model downloads). No cookie reading. Local server binds to 127.0.0.1 with a random token.
2. `npm ci --ignore-scripts`, then `npm run build`: clean. Three dependencies have install scripts
   (onnxruntime-node, sharp, protobufjs); they were skipped, which only affects the optional Kokoro narration.
   `npm audit` reports 13 issues, mostly denial-of-service in server-side libraries; low risk for a
   localhost-only tool. Not auto-fixed.
3. `npm run login` opens a dedicated Chrome profile (`~/.higgsflow-mcp/chrome-profile`). The user signs in by hand
   with a secondary Google account. Using the everyday browser profile was rejected on purpose.
4. Registered as a user-scope MCP server named `flow` (restart the session to see its tools).

## Verified on Windows (secondary account, Google AI Pro)

| Check | Result |
|---|---|
| Tool list over MCP | 24 tools |
| `flow_status` | Signed in; models seen: Omni 1.2 Flash (default), Veo 3.1 Lite, Nano Banana 3 |
| `flow_new_project` | Works |
| `flow_generate` image (Nano Banana 3) | 0 credits, 2720x1530 |
| `flow_agent_images` (3 scenes) | 0 credits, all 3 in scene order, 2720x1530 |
| `flow_generate` video | Omni 1.2 Flash, 360p, 3 s, first frame from an image: 3 credits, 640x360, with audio |
| `flow_character` (describe) | Works; takes longer than the 45 s tool limit, so poll with `flow_wait` on the task id |
| Two clips sharing one photo | The photo is uploaded once (2 clips, 360p, 6 credits). The check that compares file content was added after this run |
| Character reference in scenes | All 3 drawn on-model. Scene 2 was in Flow but had not been saved; it was downloaded later. Why it was not saved is not known |
| `flow_agent_images` with `model` "Nano Banana 2.1" (3 scenes) | 0 credits, all 3 saved, 1376x768 |
| `flow_download` of a collection into another folder | 23 of 23 files in the folder asked for |
| `flow_download` by media id | Works for images in the main grid. An image inside a collection is not found by id; download the collection |
| `flow_narrate` (Kokoro) | Works; 36 s the first time with the download, about 3 s after |
| `flow_transcribe` (whisper.cpp) | 15 of 15 English words right. Other languages not tested |
| `flow_captions` | Works (bold style, English) |
| `flow_assemble` | 2 clips and a voice joined; -13.7 LUFS measured for a -14 target |

Notes:
- The video model is **Omni 1.2 Flash**, not "2.1" (that name belongs to an image model, Nano Banana 2.1).
- A test client that exits before a long task finishes abandons it. Keep the client alive and wait on the task id.
- Without a character, three images of "the same mascot" came back as three different designs. Build the
  character first, then use it as a reference.

## Presets

`src/presets.ts` holds 18 motion recipes, 16 camera angles, 16 lighting looks and one product start frame,
rewritten as text from the Higgsfield presets. Pass a preset id as a scene's `technique`.

Eight recipes were run on one mug photo (Omni 1.2 Flash, 720p, 3 s). The mug kept its shape in all eight,
judged by eye from one frame every 0.5 s.

| Recipe | Result |
|---|---|
| push-in, product-spin, light-sweep, liquid-wrap | Good |
| whip-pan | Cuts through a different dark room; should name the same background |
| macro-glide | Reads as a push-in, not a glide along the surface |
| impact | Particles look like ceramic shards, as if the mug broke |
| label-trace | Not judged: the mug has no label |

## Skill and Remotion

- `skills/higgsflow-mcp/` is the `/higgsflow-mcp` skill. Modes: product, ugc, cartoon, story, images, edit. The skill follows
  the playbook that `flow_status` returns instead of keeping its own copy of the prompt rules. It has not been used on a
  real film yet.
- `flow_to_remotion` turns finished clips, voice lines and music into an editable Remotion composition. Checked in a
  separate Remotion project: the generated code compiles, one frame renders with its subtitle, and a redone clip replaces
  the old one without touching the composition file. Not yet run on a real film or called over MCP.

To install the skill, link the folder into the skills folder of the app, so there is only one copy to edit
(Claude Code: `~/.claude/skills/higgsflow-mcp`). `npm run install-skills` copies it instead, and leaves a linked
folder alone.

## Caveats

- The account has Google AI Pro. `flow_status` reads the credit balance and the plan name.
- Costs seen (720p, Omni 1.2 Flash): 3 credits a second up to 10 s, 6 after. 360p is a third of that.
- Characters belong to one project, not the whole account.
- Characters made from a real person's photo can make stills but video may be refused as a "prominent person".
  Draw characters from a description.
- `remove_watermark` stays in the tool. No visible mark was found on the one 360p clip checked.
- One agent batch of 32 images stopped after 9. Flow had drawn the images, but the grid scan counted them by title and
  Flow reuses titles. Images are now counted by media id. On Flow, the scan then found all 39 mug images, and the 23
  missing ones were matched to their scenes and downloaded as one collection. A new batch of more than 3 scenes has not
  been run from start to finish since the fix, because the daily allowance ran out.
- Images cost 0 credits but each image model has a daily allowance. Nano Banana 3 reached 0 images left on 2026-12-12.
  Pass `model` to `flow_agent_images` to use another one.
- `flow_transcribe` and `flow_captions` need whisper.cpp. Set `HIGGSFLOW_MCP_WHISPER` to `whisper-cli.exe` if it is not on the
  PATH, then restart the app.
- `npm audit` went from 13 warnings to 4. The 4 left come from `sharp` (through `kokoro-js`), which has no compatible fix
  yet, and `tar`, used only by an install script that is skipped.
- A comment in `src/platform.ts` still says the Windows branches were never run; the paths above now have been.

- Interruptions are handled since 2026-12-12: the Flow tab can be closed or moved during a job, and the app that runs
  Flow can be closed while another one is open. Tested with free images. A paid video was not interrupted for real.
- The Flow window stays minimised. It comes up when a sign-in is needed. Set `HIGGSFLOW_MCP_WINDOW=show` to keep it open.

## V2 (in progress)

## Next steps

- Run one new batch of about 20 images when the daily allowance is back.
- Make one short film through `/higgsflow-mcp` from start to finish. That tests the skill, Kokoro and `flow_to_remotion`.
- Review the whole server and the skill after that.
- Test label-trace on a product that has a label. The other recipes stay as they are.
