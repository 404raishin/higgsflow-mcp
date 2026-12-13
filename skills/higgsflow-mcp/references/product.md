# Mode: product video

One product photo in, short product clips out. The product must never change shape, colour or label.

## Steps

1. **Clean start frame, free.** Cut the photo to the product first (`flow_crop_photo`), or use an approved
   picture from [product-photos.md](product-photos.md). `flow_generate` with `type: "image"`, the photo in `reference_images` and
   `technique: "img-product-start-frame"`. Use the film's aspect ratio. Compare it with the photo, label text included,
   and redo it until it matches.
2. **Pick recipes.** `flow_techniques` with `category: "recipe"` lists all 18. Choose by what the product has to show:

   | To show | Recipes |
   |---|---|
   | The whole product | `recipe-push-in`, `recipe-pull-back`, `recipe-crane-reveal`, `recipe-topdown-dive` |
   | All sides | `recipe-product-spin`, `recipe-half-turn`, `recipe-floating-roll` |
   | Material or label | `recipe-light-sweep`, `recipe-macro-glide`, `recipe-texture-track`, `recipe-label-trace`, `recipe-detail-scan` |
   | Energy | `recipe-liquid-wrap`, `recipe-paint-wave`, `recipe-impact`, `recipe-whip-pan` |
   | Mood | `recipe-shadow-motion`, `recipe-sunrise-pass` |

3. **Generate.** One scene per recipe: `first_frame` = the start frame, `technique` = the recipe id, `prompt` = what the
   product is and where it stands. The recipe already brings the camera move and the rules that protect the product, so
   do not add a second camera move. 3 to 4 seconds suits a single move; give `recipe-macro-glide`,
   `recipe-detail-scan` and `recipe-label-trace` 5 to 6.

A 15 second ad that works: an energy recipe as the hook, two or three that show the product, a calm hero shot to end on.

## Seen in real runs

- Reliable: push-in, product-spin, light-sweep, liquid-wrap.
- `recipe-whip-pan` invented a different room on the way. Add to the prompt that the camera passes over the same
  background.
- `recipe-impact` threw white shards that looked like a broken mug. Ask for soft coloured powder.
- `recipe-label-trace` needs a product with a label.
- `recipe-product-spin` has to invent the back. If the real back matters, use light-sweep or push-in.
