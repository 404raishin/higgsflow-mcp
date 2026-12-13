# Mode: edit, and the last step of every other mode

## Choose the tool

| The film needs | Use |
|---|---|
| Clips in order, music, one voice-over | `flow_assemble`. One call gives an MP4 |
| One talking presenter (full frame with zoom, or corner circle over footage) | `flow_presenter`, then `flow_assemble` for music, loudness or watermark removal |
| Titles, subtitles, logo, motion graphics, several layers, changes later | `flow_to_remotion` |

Pass `clips` yourself, in play order. Left out, both tools take every numbered clip in the folder, rejected takes included.

Use one of them per film. A film already joined by `flow_assemble` can only be cut again, not re-edited shot by shot.

## Voice-over

1. Split the script into one line per shot and record each with `flow_narrate`. Separate files let every line start with
   its own shot.
2. Keep the returned `output` and `duration`. If a line is longer than its shot, shorten the words or lengthen the shot
   before paying for video.
3. Kokoro, the default, is free, runs on this computer and speaks English only. For another language, use the user's own
   recording or their own voice tool and pass that file.

## Remotion

1. Call `flow_to_remotion` with the `project`, the approved `clips`, the `lines` (file, exact text, start second) and any music. The first call
   needs `remotion_dir`, the folder of the Remotion project; look for a `package.json` that lists `remotion`, and ask if
   there is none. Later calls remember it.
2. Read its `warnings`. "Voice runs past the last clip" means the ending would be cut off.
3. The film is added to `src/Root.tsx` by itself (`registered`). Only if the answer says `not_registered`, add its `register` line by hand. If `@remotion/media` cannot be found, run `npx remotion add @remotion/media`.
4. Build the rest in the generated file: hook title, price, logo, end card. Load the `remotion-best-practices` skill for
   this. Keep text out of the top and bottom fifth of a 9:16 film, where the phone app's own buttons sit.
5. Open Remotion Studio for the user. Render only when they ask.
6. After rendering, check the file: length, sound present, no black frame at a cut.

Replacing one clip: put the new file in the same place in the `clips` list and call `flow_to_remotion` again. The media is
refreshed and the user's edits stay. If the new clip has another length, change its `durationInFrames` by hand.

## Subtitles

The exact words are already in the script, so `flow_to_remotion` shows them from `lines` with no speech recognition.
When a clip's own speech needs captions, or every word must light up in time, use `flow_transcribe` (needs whisper.cpp)
and the `remotion-captions` skill. Use `flow_captions` only on a film that is not going to Remotion, or it gets them twice.

## A vertical version

When the film is for phones only, make the clips in 9:16 from the start: it is sharper. When a wide film also needs a
vertical version, use `flow_vertical` on the film **before** captions are burnt in:

- `blur` (default) loses nothing and leaves room for captions below the picture. Use it when several things matter at once.
- `center` with `x` fits a subject that stays in one place.
- `follow` goes with the subject. Call it without `path` first: the tool finds the shots and, in each, what stands out by
  colour and movement. It cannot know what the story is about, so look at a `flow_contact_sheet` of the result. Where it
  frames the wrong thing, change those points in the `path` it returned and call again with `path` and `whole`. The
  first point of every new shot has `cut: true`, or the slice slides across the cut.

With `center` and `follow`, stretches with words too wide for the slice (an end card) show the whole picture over a
blurred copy, and so do shots where two things stand out equally when the path was worked out. They come back as `whole`;
pass your own list to change them, or `[]` for none.

Check the result with `flow_contact_sheet`, then run `flow_captions` on it with the `caption_position` it returned.
