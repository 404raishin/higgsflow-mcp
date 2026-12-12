# Mode: cartoon

The same cartoon character in every shot, filmed by Flow and put together in Remotion.

If the user wants flat characters in a 3D world with everything drawn in code (the bridge short), that is the
separate `cartoon-3d-short` skill. It does not use Flow or credits.

## Steps

1. **Style line.** Write one sentence for the drawing style (line weight, shading, palette) and repeat it word for word
   in every prompt.
2. **Character first.** `flow_character` with `describe`: body shape, colours, clothes, one feature that is easy to
   recognise. Without this step, three images of "the same mascot" came back as three different mascots. Show the
   portrait to the user, and fix it with `flow_character_edit`.
3. **Script.** One situation, one problem, one turn. Each shot has one action with a clear beginning and end. Tell it
   with a narrator, so no shot needs lip-sync.
4. **Keyframes, free.** One image per shot with `reference_images: ["asset:<name>"]` and `reference_previous: true`
   from the second on. Lay them side by side and check that character, palette and line weight match before paying.
5. **Animate.** Each keyframe becomes the `first_frame` of its clip. Frames and character references cannot be used
   together on a clip, so the keyframe has to be right by itself.
6. **Voice, one line per shot,** then edit.md. Titles, speech bubbles, price tags and logos belong in Remotion: text
   drawn by a video model comes out garbled.
