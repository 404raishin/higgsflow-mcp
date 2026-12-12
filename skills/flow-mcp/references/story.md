# Mode: story

A short film of several clips that feel like one piece.

## Steps

1. **Pitch.** Give three ideas in different genres, following `story_pitches` in the playbook. The user picks one before
   anything is made.
2. **Decide how the clips join,** and tell the user which it is:

   | Join | How |
   |---|---|
   | One unbroken shot | `flow_extend`, 3 to 10 seconds at a time, into the same clip |
   | Next clip starts on the last frame | `chain_previous: true` in one call, or `first_frame` = the finished .mp4 |
   | From one picture to another | `first_frame` and `last_frame`, both made as free stills |
   | Cut to a new place | A new still with the character as reference |

3. **Cast.** Make each recurring person or creature with `flow_character` before the first shot.
4. **Film in order, and check each clip before the next one.** A mistake in clip 2 is carried into every clip after it.
   For a chained film, send one scene per call with `first_frame` set to the clip before, so a bad take costs one clip.
5. **Keep the camera moving the same way across a join.** If clip 1 ends drifting back and clip 2 pushes in, the join
   shows even when the frames match.
6. **Finish** with edit.md: narration, music that follows the story, title at the end.
