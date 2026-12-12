# Mode: ugc

A person talks to the camera about a product, the way a customer would.

## Steps

1. **The person.** `flow_character` with `describe`, plus a `voice`. Draw them from words: Flow can refuse every video
   of a character made from a photo of a real-looking person.
2. **The script.** 15 to 25 seconds: hook, problem, product, proof, call to action. Short spoken sentences. Only claims
   the user gave you.
3. **One still of the setup, free:** the person in the place, product in hand, camera at eye level. Reuse this same
   still for every talking clip, so they match.
4. **Talking clips.** `reference_images` = `["asset:<name>", "<the still>"]`, the line in quotes at its second in the
   prompt, length to fit the words. Keep the product still and close to the camera; hands doing things is where the
   picture breaks.
5. **Product cutaways.** One or two clips with no hands, made as in product.md. They carry the proof and hide the joins
   between talking clips.
6. **Finish.** Follow edit.md. Keep the clips' own sound at full volume, since that is the voice. For a cutaway that
   plays while the person keeps talking, use `inserts` in `flow_assemble`.

Listen to the first second of every talking take. Flow sometimes starts on a stray half-word; trim it off.
