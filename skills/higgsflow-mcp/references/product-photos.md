# Mode: product photos

Studio pictures of a real product, made from the user's own photos. Two things to keep apart:

- **The photos teach what the product looks like.** They are casual phone snapshots, often tilted. Never copy their camera
  angle, framing, light or background.
- **You are the photographer.** Camera angle, framing, light and arrangement are fixed by this guide and the approved
  plan, so every product gets the same clean set.

Nothing here is specific to one product. Every product gets its own plan from what its photos show.

## Call forms

| The user types | Do |
|---|---|
| `/higgsflow-mcp product` | Full set: the eight standard angles below |
| `/higgsflow-mcp product 3/4 right` | That one angle only. Same steps, one scene |
| `/higgsflow-mcp product 3/4 right, back` | Only the angles named |
| `/higgsflow-mcp product apart` | The product with its removable parts taken off and laid out (section 6) |
| `/higgsflow-mcp product 3/4 right <note>` | One angle plus the note (for example "on a dark grey backdrop") |

`product` is always photos. Video is `product video`, a separate guide ([product.md](product.md)).

## The fixed angles

Front is the face with the main label or the one a buyer looks at, with the product held the way it is used. Left and
right are the **viewer's** left and right when facing the front. Copy the camera line into the prompt and add what is seen
there on this product.

| Angle | Camera line for the prompt |
|---|---|
| `front` | Camera exactly square to the front face, at the height of its middle, 0 degrees. Only the front is seen, its edges horizontal and vertical. |
| `3/4 left` | Camera moved 45 degrees around to the left, same height. The front and the left side are both seen, all upright edges vertical. |
| `3/4 right` | Camera moved 45 degrees around to the right, same height. The front and the right side are both seen, all upright edges vertical. |
| `left side` | Camera moved 90 degrees to the left, square to the left side. The front face is not seen. |
| `right side` | Camera moved 90 degrees to the right, square to the right side. The front face is not seen. |
| `back` | Camera moved 180 degrees, square to the back. The front face is not seen. |
| `above` | Camera in front and 45 degrees higher, looking down. The front and the top are both seen, left and right symmetrical. The top looks <ratio> as tall in the picture as the front. |
| `below` | Camera in front and 30 degrees lower, looking up. The front and the underside are both seen, left and right symmetrical. The underside looks <ratio> as tall in the picture as the front. |

**The ratio for `above` and `below`.** Flow tends to draw these two flatter than asked: a view ordered at 45 degrees came out
at about 31. So work out a number, put it in the prompt in plain words ("about two thirds"), and measure the result with it:

- Measure depth and height of the main body on the side photo, without parts that stick out.
- `above` at 45 degrees: ratio = depth / height. `below` at 30 degrees: ratio = 0.58 x depth / height.
- Example: a body 66 mm deep and 100 mm high gives 0.66 from above. If the top measures only 0.40, the camera is too low.
- More than a fifth off: redo it. The ratio in the prompt is not always enough. Then try a steeper order ("60 degrees
  higher, looking steeply down"), or leave out a reference photo that was itself taken from a low angle. Measure again, as
  neither is proven.

A named angle must work on its own, without making the rest of the set.

## 1. Check the photos

Always needed, one original photo each: **front, back, left side, right side, top**. They are what every result is checked
against, also when only one angle is asked for.

- **Every angle that is made also needs its own real photo.** The five cover front, back, both sides and above.
  `3/4 left`, `3/4 right` and `below` each need one more, so the full set needs eight photos.
- `apart` needs a photo with the parts taken off, and one of each loose part if that photo does not show it clearly.
- Something missing: stop and ask for it. Name the angle and say what must be visible. The photo may be crooked; it must be
  sharp, show the whole product, and have no glare on the print. Ask for the original files, not copies sent through a chat.
- A side nobody photographed is a guess. Offer three ways on, the first one preferred: the user sends the photo; the angle
  is left out; or the user says yes to a guess. A guess is worked out only from what the other photos show (an outline, a
  thickness, holes that go through) and is otherwise plain: no invented text, screws or sockets. Put `-guess` in its file
  name, and say "guess, not the real product" in the plan and beside the picture. It is for trying out, not for selling.
- Small print, stickers and moulded or engraved marks: look whether they can be read. If not, ask for a close-up.
- Scale: if the user gives the size or a ruler is in a photo, record it. Without it, say in the plan that sizes are judged
  by eye.

## 2. Inspect, then think

Look at every photo, enlarged, before writing anything. A photo may lie on its side: read the direction of the print first.
Write down:

- **How it is held:** one sentence that places the parts, with the front facing the viewer. Example: "The label faces
  forward and reads upright, the sensor points straight down from the middle of the bottom edge, the cable entry sticks out
  of the right end, the mounting plate is at the back."
- **Counts:** screws, holes, buttons, vents, and where they are ("two round holes at each short end, four in all").
- **Parts:** what comes off, what moves, what connects to what.
- **Materials and colour:** matt or gloss plastic, metal, glass, mesh, fabric, paper. Is it close to the backdrop colour?
- **Print:** every word, logo, serial number, date and certificate mark, with its colours.
- **Stickers of this one unit**: calibration or test certificates, serial numbers, dates, stock or price stickers. They are
  not part of the product as sold. Propose in the plan to leave them out, and keep them only if the user wants them.
- **Dirt and damage** in the photos: dust, stains, scratches. They get copied unless the prompt names them as dirt.
- **Selling points** the user stated, and which picture shows them.

## 3. Show the plan, wait for approval

Do not draw anything before the user approves. Short and plain, in the user's language:

1. **What I see:** the how-it-is-held sentence, the counts, the print. The user must confirm these: Flow follows the words
   over the photo, so one wrong "on the left" spoils the whole set.
2. **Shots:** one line per picture: angle, and which photos feed it.
3. **Look:** one backdrop, one light, one way of standing or hanging, the same for every picture.
4. **Layout:** only for `apart`: where each part goes and why.
5. **Risks:** print nobody can read, missing sides, parts that may come out wrong, and how each will be checked.
6. **Draft or final** (section 4), and the number of pictures: the set, plus about as many again for redos. Both cost 0
   credits. Finals use the Nano Banana 3 allowance, about 70 pictures at 2k in 24 hours; `flow_status` shows how many were
   used. If fewer are left than the set needs, say that the rest comes the next day.

Ask once. One yes covers the list and its redos; more pictures than listed need a new yes.

## 4. Make the pictures

Two rounds, each with one model from the first picture to the last:

| Round | Settings | For |
|---|---|---|
| **Draft** | `model: "Nano Banana 2.1"` (1k) | Finding the words: angle, parts, support, light. Small print may be blurred |
| **Final** | `model: "Nano Banana 3"`, `image_resolution: "2k"` | The pictures the user keeps |

Start with the draft round. Show it, and draw the finals when the user is happy with it, with the same words and the same
references. Skip the drafts only if the user asks for finals at once. "Just testing" means: stop after the drafts.

Keep one Flow project per product: every try, draft and final goes into it. A new project per try fills up the user's account.

A final is a new drawing, not the draft made sharper, so it gets the full check of section 7 again. Never use a draft as a
reference.

1. **Cut the photos** with `flow_crop_photo`: the product fills the picture, nothing else is in it, the print reads upright
   where the product allows. Make a close-up of the label the same way. Look at each result.
   - Try each photo upside down too: one taken from behind the product is often the view from above once turned 180 degrees.
   - Dirt and unit stickers get copied even when the prompt says to leave them out. Paint them over in the copy that is
     used as reference.
   - A part hidden in the photo of that angle comes out as another part. Add a reference that shows it.
2. **References, at most three per scene:** first the photo of that angle, then the close-up of the print seen there, then,
   if a side is seen at a slant, the photo of that side. Never a picture Flow drew: its mistakes are copied.
3. **One scene per angle** with `flow_generate`: `type: "image"`, `technique: "img-product-studio"`, the model of the
   round, `thinking: "high"`, `aspect_ratio: "1:1"`, `max_credits: 0`. The preset already says that the
   photos only teach the product, and asks for a level product, a long lens and nothing added. Do not add a preset from
   `angle`, `light` or `look`.
4. **The prompt has four parts**, and 1, 3 and 4 are the same words in every scene:
   1. The how-it-is-held sentence from the plan.
   2. The camera line from the table, plus what is seen there on this product.
   3. Light and backdrop (section 5).
   4. Counts, the exact text of small stickers that stay, and what to leave out: named dirt, and stickers of this one unit
      ("no sticker on the left end: plain clean plastic there").
5. **Front first**, in both rounds. Draw it, check it (section 7), correct the shared words, then draw the rest in one
   call. A mistake in the shared words then costs one picture instead of eight.
6. **One angle requested:** make that one, two or three versions at most, and stop.

`img-product-retouch` is the other method: it keeps the photo's own camera angle. Use it only if the user says the photo's
angle is already right, with the rules in [images.md](images.md#retouching-one-photo).

## 5. Light and backdrop

Default for every product: plain seamless light grey backdrop, one large softbox from the upper left, gentle fill from the
right, thin rim light along the edges, soft natural shadow, neutral white balance.

Say how the product is supported, with the same words in every scene. Left open, half of a set hangs and half stands.

- Something that hangs on a wall, or has no natural base: "The product floats in the air a little in front of the backdrop,
  with no support: no floor, table, wall line or horizon is seen, only a faint soft shadow on the backdrop behind it."
- Something that stands: on a seamless surface of the backdrop's colour.

Flow draws products larger than asked. Add: "The camera stands further back: the product takes up only the middle two thirds
of the picture, with wide empty backdrop on all four sides."

Change the default only where the material needs it:

| Material | Change |
|---|---|
| Matt plastic | None |
| Gloss plastic or glass | Add a narrow strip light at the edge so the shape shows; clean reflections |
| Metal or mesh | Add a strip light that sweeps across it, so the texture reads |
| Paper label or print | Even light on it, no glare on the words |
| White or very light product | Mid-grey backdrop so the edges do not vanish |
| Black or very dark product | Light backdrop with stronger rim light |

Pure white when the user asks for it (many shops do).

## 6. Layout of `apart`

Never copy how the parts happened to lie in the photo. Offer one of these in the plan, or both:

- **Exploded:** the part floats on the line it comes off along, facing its socket, with a gap of about half its own height.
  Best to show how it fits.
- **Laid out:** the part sits beside the product, level with the place it came from, its most telling side square to the
  camera. Best to show the part itself.

For both: camera square to the front; nothing tilted; parts parallel to the product and the picture edges; real relative
size; equal gaps; the whole group centred as one block, not only its biggest part.

## 7. Check, then frame

1. Put each result beside its photos, enlarged. Check, in this order:
   - the camera angle is the one in the table, not the one of the photo; for `above` and `below`, measure the ratio;
   - silhouette, parts and which side they are on (a mirrored product looks plausible);
   - screws, holes and buttons, counted;
   - colours, and which way the print runs;
   - every line of text, and serial numbers and dates digit by digit;
   - small marks: anything readable in the result must be readable in a photo;
   - nothing added, no dirt copied, same support and backdrop as the others.
2. Redo only what fails, and change the prompt first: the same words fail the same way. If the only fault is a sticker,
   stain or speck on plain plastic, retouch that spot in a copy instead: a new drawing can break what was already right.
3. **Marks nobody can read** in the photos come out as invented letters. What to do depends on the mark:
   - It can be read in real life: ask for a close-up and use it as a reference.
   - It can hardly be seen in real life, such as letters moulded in the part's own colour: keep it faint. Write "tiny faint
     moulded marks, black on black, that can hardly be seen: no readable letters there".
   - No close-up can be had: tell the user. Leave the mark out only if they agree, because the real product has it.
4. **Finals must all come from Nano Banana 3.** When its allowance runs out, Flow's refusal makes the tool draw on Nano
   Banana 2.1 in 1k instead and say so in the job's `note`. Read the notes, stop, keep the pictures that are right, and draw
   the rest when the allowance is back (it returns bit by bit over 24 hours).
5. When all pass, run `flow_frame_photos` once with the whole set: same size, same margin, centred. On a grey or coloured
   backdrop it only cuts and never paints more backdrop, so it refuses a picture whose product is too close to the edge;
   redo that one with "more empty backdrop on all four sides".
6. Show the set. Say which text was checked, and anything you are not happy with.
