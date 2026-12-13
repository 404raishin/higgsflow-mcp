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

Read [product-photos.md](product-photos.md) and follow it: clean studio pictures from fixed angles, with the user's photos
used only to learn the product. The two sections below are for the cases it does not cover.

The aim is always the same product, not a drawing of it. Never use a picture Flow drew as a reference for a real product:
a hole too many or a changed serial number is copied into everything after it. The tool warns when you do.

### Retouching one photo

Only when the photo's own camera angle is already right and the user wants to keep it. New light and background, the
product untouched.

1. **Cut it** with `flow_crop_photo`: the product fills the picture, its label reads upright. If the product stands so that
   its print is upside down in real life, leave it so: turning it changes the product.
2. `technique: "img-product-retouch"`, `quality: "hero"`, `image_resolution: "2k"`, `thinking: "high"`, and the aspect ratio
   nearest to the cut photo. First reference: that photo. A close-up of the label may come second; say in the prompt that
   it is only for the words and colours. No other angles.
3. **Keep the prompt short**: the product's name and anything special. Here the photo already shows where the parts are, so
   do not describe it. Where words and photo disagree Flow follows the words.
4. **Check the result beside the photo**, enlarged, as in section 7 of product-photos.md.

### A product in a scene

Kitchen, wall, desk: same references, describe only the scene, and keep the product large. Its smallest print needs a label
about a fifth of the picture wide at 2k; smaller than that it turns to nonsense.

If a batch ends with "still failed: scene ...", `flow_retry` with its job id makes only those again.
