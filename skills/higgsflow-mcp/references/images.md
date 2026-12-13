# Mode: images

Stills only. They cost 0 credits, so make options and let the user choose.

| Need | Use |
|---|---|
| Exact result, up to about 5 images | `flow_generate` with `type: "image"` |
| Many different scenes | `flow_agent_images`, at most 10 per call. Wait for one batch before the next |
| The same person or object throughout | `flow_character` first, then `asset:<name>` as a reference |

- **Angles:** `flow_techniques` `category: "angle"` (16). **Lighting:** `category: "light"` (16). Give a scene one of
  each with `angle`, `light` and `look`, next to `technique`. Two of the same kind are refused.
- `flow_agent_images` takes none of these; write the phrase into the scene text. It draws with Nano Banana 2.1
  (1376x768) unless `quality: "hero"` or `image_resolution: "2k"` is set.
- Cut-outs on a plain background: use no style reference. The agent copies the reference's background as well.
- 14 shapes, from 8:1 to 1:8. Make stills that will become video in 16:9 or 9:16.

## Photos of a real product

The aim is the same product in better light, not a drawing of it. Anything Flow draws from memory or from its own
earlier picture drifts: a hole too many, a label in another colour, a changed serial number.

1. **One photo per angle.** Ask for the original files, not copies sent through a chat. For an angle nobody photographed,
   ask for a photo; do not make it up.
2. **Cut each one** with `flow_crop_photo`: the product fills the picture, its label reads upright. Look at the result.
   If the product stands so that its print is upside down in real life, leave it so: turning it changes the product.
3. **One scene per angle**, `technique: "img-product-retouch"`, `quality: "hero"`, `image_resolution: "2k"`,
   `thinking: "high"`, and the aspect ratio nearest to the cut photo. First reference: the photo of that angle. A close-up
   of the label may come second when the label is small or tilted; say in the prompt that it is only for the words and
   colours. Never mix in other angles.
4. **Keep the prompt short**: the product's name and anything special about that angle. Do not describe where the parts
   are. Where words and photo disagree Flow follows the words, and one wrong "on the left" spoils a whole batch.
5. **Never use a picture Flow drew as a reference** for a real product. The tool warns when you do.
6. **Check each result beside its photo**, enlarged: silhouette, holes and screws, which way the print runs, every line of
   text. Serial numbers, dates and certificates above all: they come out sharp and wrong. Give a close-up of that sticker
   as a reference and its exact text in the prompt, or have it removed if the user agrees.

A product in a scene (kitchen, wall, desk): same references, describe only the scene, and keep the product large. Its
smallest print needs a label about a fifth of the picture wide at 2k; smaller than that it turns to nonsense.

If a batch ends with "still failed: scene ...", `flow_retry` with its job id makes only those again.
