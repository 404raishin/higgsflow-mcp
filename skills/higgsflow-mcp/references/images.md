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

If a batch ends with "still failed: scene ...", `flow_retry` with its job id makes only those again.
