# Mode: images

Stills only. They cost 0 credits, so make options and let the user choose.

| Need | Use |
|---|---|
| Exact result, up to about 5 images | `flow_generate` with `type: "image"` |
| Many different scenes | `flow_agent_images`, at most 10 per call. Wait for one batch before the next |
| The same person or object throughout | `flow_character` first, then `asset:<name>` as a reference |

- **Angles:** `flow_techniques` `category: "angle"` (16). **Lighting:** `category: "light"` (16). Each scene takes one
  `technique`. To combine an angle with a light, put the second one's `phrase` in the prompt.
- `flow_agent_images` takes no `technique`; write the phrase into the scene text.
- Cut-outs on a plain background: use no style reference. The agent copies the reference's background as well.
- 14 shapes, from 8:1 to 1:8. Make stills that will become video in 16:9 or 9:16.

If a batch ends with "still failed: scene ...", `flow_retry` with its job id makes only those again.
