# Progress log

Last updated: 2026-12-12

## Goal

Claude acts as director: script and shot list, then AI shots through Google Flow (flow-mcp), frame checks,
then assembly (Remotion for cartoon ads, DaVinci only for live-action grading). Voice-over is local TTS
(Qwen3 TTS or Kokoro), done outside flow-mcp. No local AI image/video generation (too slow).

## Setup (Windows 11, Node 26, ffmpeg 9, Chrome)

1. Cloned GTAI-1/flow-mcp (shallow) and read the network/process/storage code before installing.
   Findings: outbound calls go only to flow.google.com, 127.0.0.1, optional Google AI Studio (narration) and
   Hugging Face (optional model downloads). No cookie reading. Local server binds to 127.0.0.1 with a random token.
2. `npm ci --ignore-scripts`, then `npm run build`: clean. Three dependencies have install scripts
   (onnxruntime-node, sharp, protobufjs); they were skipped, which only affects the optional Kokoro narration.
   `npm audit` reports 13 issues, mostly denial-of-service in server-side libraries; low risk for a
   localhost-only tool. Not auto-fixed.
3. `npm run login` opens a dedicated Chrome profile (`~/.flow-mcp/chrome-profile`). The user signs in by hand
   with a secondary Google account. Using the everyday browser profile was rejected on purpose.
4. Registered as a user-scope MCP server named `flow` (restart the session to see its tools).

## Verified on Windows (secondary account, free tier)

| Check | Result |
|---|---|
| Tool list over MCP | 23 tools |
| `flow_status` | Signed in; models seen: Omni 1.2 Flash (default), Veo 3.1 Lite, Nano Banana 3 |
| `flow_new_project` | Works |
| `flow_generate` image (Nano Banana 3) | 0 credits, 2720x1530 |
| `flow_agent_images` (3 scenes) | 0 credits, all 3 in scene order, 2720x1530 |
| `flow_generate` video | Omni 1.2 Flash, 360p, 3 s, first frame from an image: 3 credits, 640x360, with audio |
| `flow_character` (describe) | Works; takes longer than the 45 s tool limit, so poll with `flow_wait` on the task id |
| Character reference in scenes | 2 of 3 scenes came back on-model; scene 2 produced no file (cause not yet read) |

Notes:
- The video model is **Omni 1.2 Flash**, not "2.1" (that name belongs to an image model, Nano Banana 2.1).
- A test client that exits before a long task finishes abandons it. Keep the client alive and wait on the task id.
- Without a character, three images of "the same mascot" came back as three different designs. Build the
  character first, then use it as a reference.

## Caveats

- A secondary account is probably on the free tier: 50 credits a day, no Extend, no 1080p upscale.
  Final high-resolution renders may need the paid account.
- Costs seen (720p, Omni 1.2 Flash): 3 credits a second up to 10 s, 6 after. 360p is a third of that.
- Characters belong to one project, not the whole account.
- Characters made from a real person's photo can make stills but video may be refused as a "prominent person".
  Draw characters from a description.
- flow-mcp can paint over Google's corner watermark. That option should be left out of this project:
  generated clips should stay labelable as AI content.
- The flow-mcp README says Windows was never tested; the paths above now are.

## Next steps

- Re-run the failed character scene and read the failure reason.
- Test `flow_assemble` (join clips, loudness, captions) without spending credits.
- Strip unused tools, add a preset layer built from `higgsfield-recipes.md` (lighting numbers rewritten as words),
  save assets straight into the Remotion project, lower the default credit cap.
- Write the director skill: script, character, shots, frame check, voice-over, Remotion assembly.
- Try the Higgsfield functions (read-only first) to decide which recipes are worth porting.
