# Higgsfield Recipe Extraction (raw data, not yet adapted for Veo)

Source: Higgsfield MCP, `get_preset_instructions` (18 product-video recipes) and `editing_room_list_presets` (angles, lighting, camera moves).
Read on: 2026-12-12. These are text recipes only. No models or code.

## 1. Shared recipe structure

All 18 product-video recipes have the same structure. Only the motion sentence differs.

**Pipeline**
1. Use Nano Banana Pro to turn the product photo into a clean start frame (see 1.1).
2. Use that frame as `start_image` and generate a 6-second video from the video prompt.
3. Original Higgsfield settings: Seedance 2.0, 3:4, 6 s, 1080p, silent. (These change for Veo. See section 6.)

### 1.1 Start-frame prompt (shared by every recipe)

> Create a clean, premium product-video start frame from the supplied image, treating the visible product as the authoritative reference. Isolate the product and place it centered, upright, fully visible, and uncropped on a seamless single-color studio background with a matching floor-to-wall transition. Select the background hue directly from a distinctive visible color on the product, packaging, label, logo, or material. Prefer a recognizable brand or accent color over neutral black, white, or gray when one is visible. Use a slightly lighter or darker value of that same sampled hue only when needed to maintain clear edge separation and legibility; do not introduce an unrelated color. Scale the product to occupy approximately 60–70% of the frame while leaving balanced motion-safe space around it. Add soft controlled studio lighting and one physically plausible grounding shadow. Preserve the exact product identity, silhouette, proportions, construction, materials, colors, packaging, logo placement, and all readable label text. Do not redesign, simplify, restyle, relabel, crop, rotate, open, duplicate, or deform the product. Do not add props, people, hands, scenery, patterns, gradients, text, captions, borders, watermarks, or extra products. Deliver a photorealistic, stable, high-detail frame suitable as the first frame of a product animation.

### 1.2 Video prompt prefix (fixed)

> Create a 6-second silent premium product video using the supplied image as the authoritative starting frame and product reference.

### 1.3 Video prompt suffix (fixed anti-distortion guardrails)

> Preserve the exact product identity, silhouette, proportions, materials, colors, logo placement, packaging structure, and readable label text in every frame. Keep motion physically plausible, temporal consistency high, edges stable, and lighting coherent. Do not morph, melt, duplicate, replace, or redesign the product. Do not add people, hands, unsupported claims, extra logos, captions, watermarks, or unrelated products. End on a clean, stable product frame suitable for social media.

## 2. The 18 product-video motion sentences

Full prompt = prefix + motion sentence + suffix.

### Camera moves
| ID | Motion sentence |
|---|---|
| crane-reveal | Begin below or behind a simple foreground element and raise the camera vertically to reveal the full product. End with a balanced hero composition and a short stable hold. |
| push-in | Perform one slow, steady camera push toward the product, beginning with environmental context and ending on a strong close hero framing. Preserve perspective, focus behavior, and product geometry. |
| pull-back | Begin on a close product detail, then pull the camera smoothly backward to reveal the complete product and its environment. Keep the product anchored and sharp throughout the move. |
| whip-pan | Start on a neutral adjacent area, execute one fast motion-blurred whip pan, and land precisely on the product in sharp focus. The transition should feel energetic but not distort the product. |
| topdown-dive | Start from a clean top-down view, then descend and tilt into a close three-quarter product angle in one continuous move. Keep horizon changes smooth and spatial geometry coherent. |

### Product rotation
| ID | Motion sentence |
|---|---|
| half-turn | Keep the camera fixed while the product rotates smoothly through 180 degrees, beginning from the supplied view and ending on a clean complementary angle. Use gentle ease-in and ease-out with stable light. |
| product-spin | Keep the camera locked while the product completes one smooth 360-degree turn on a clean turntable. Use constant angular speed, stable studio lighting, and a subtle grounded shadow. Infer unseen surfaces conservatively and preserve design continuity. |
| floating-roll | Make the product float weightlessly and perform a slow, graceful roll in place. Add minimal vertical drift, soft studio reflections, and physically coherent motion without changing the product shape. |

### Detail showcase
| ID | Motion sentence |
|---|---|
| macro-glide | Use a macro lens to glide slowly across the product surface, revealing material, edges, and print detail with shallow depth of field. Keep macro scale believable and focus transitions controlled. |
| texture-track | Track closely along one visible material texture with raking light that reveals its depth, then widen slightly to reconnect the texture to the full product. Do not replace or exaggerate the material. |
| label-trace | Trace the camera smoothly across the real label, logo, and visible typography, keeping letters stable and legible. Finish by pulling focus to the full front of the product. |
| detail-scan | Move through two or three important visible product details in a continuous cinematic scan. Use precise focus pulls and finish on the complete product without inventing hidden features. |
| light-sweep | Keep the camera and product locked while one controlled band of light sweeps across the surface, revealing contours and materials. Reflections must follow the real geometry and settle into a clean final light. |

### Effects
| ID | Motion sentence |
|---|---|
| liquid-wrap | Animate a smooth ribbon of liquid wrapping around the product and peeling away again. The fluid should follow believable momentum and surface interaction without staining, bending, or hiding the product. |
| impact | Begin with the product still, release a controlled radial burst of neutral particles, then freeze them mid-air while the camera makes a short arc. The impact must never move or damage the product. |
| paint-wave | Send a sculptural wave of colored paint past and around the product, using colors derived from the packaging. Keep the product clean and stationary, and make the paint motion thick, coherent, and premium. |
| shadow-motion | Keep the product fixed while clean graphic shadows move slowly across the background and surface, as if cast by architectural shapes. Maintain one coherent light source and full brand readability. |
| sunrise-pass | Animate a gradual sunrise-like lighting transition from cool darkness to warm directional light. Let the product emerge naturally with moving shadows and finish in a bright premium hero state. |

## 3. Portable camera moves (method = prompt, text only)

Higgsfield only exposes the name and a one-line description, not the prompt text. These must be rewritten into prompts.

| ID | Name | Description | Group |
|---|---|---|---|
| dollyin | Dolly in | The camera travels forward toward the person | Push and pull |
| dollyout | Dolly out | The camera travels back, revealing more of the space | Push and pull |
| pushin | Slow push in | A slow, barely noticeable push toward the face | Push and pull |
| craneup | Crane up | The camera rises and tilts down to keep the person | Crane |
| cranedown | Crane down | The camera lowers and tilts up to keep the person | Crane |
| orbitleft | Orbit left | The camera arcs around the person toward frame-left | Orbit |
| orbitright | Orbit right | The camera arcs around the person toward frame-right | Orbit |
| dutchpush | Dutch angle push | A push in while the horizon rolls into a dutch angle | Roll |
| handheld | Handheld | Operator drift and micro-shake | Feel |
| fpv | FPV drone | A fast swooping drone arc that passes close to the person | Feel |

### Not portable (method = preset, depends on Higgsfield's own reference videos)
Crash zoom in, Zoom in, Dolly zoom, 360 orbit, Close orbit, Over-the-head pass, Barrel roll, Robo arm.
These would have to be rewritten from scratch as text. Results will not match the originals.

## 4. Camera angle library (azimuth = horizontal angle, elevation = vertical angle, degrees)

| ID | Name | azimuth | elevation |
|---|---|---|---|
| front | Front | 0 | 0 |
| q3l | 3/4 left | 315 | 0 |
| q3r | 3/4 right | 45 | 0 |
| profl | Profile left | 270 | 0 |
| profr | Profile right | 90 | 0 |
| back | Back | 180 | 0 |
| ots | Over the shoulder right | 150 | 10 |
| ots_left | Over the shoulder left | 210 | 10 |
| low | Low | 0 | -25 |
| high | High | 0 | 45 |
| top | Top-down | 0 | 90 |
| high_q3l | High 3/4 left | 315 | 30 |
| high_q3r | High 3/4 right | 45 | 30 |
| low_q3l | Low 3/4 left | 315 | -20 |
| low_q3r | Low 3/4 right | 45 | -20 |
| rear_q3r | Rear 3/4 right | 135 | 0 |

## 5. Lighting library (az = azimuth, el = elevation, brightness 0-100, diffuse = softness 0-100)

### Basic
| ID | Name | Lights |
|---|---|---|
| golden | Golden hour | #FFB25C az -70 el 12 brightness 85 diffuse 60 |
| studio | Studio key | #FFFFFF az -40 el 35 brightness 75 diffuse 45 |
| moon | Moonlight | #8FB4FF az 150 el 50 brightness 70 diffuse 35 |
| neon | Neon split | #FF3DB8 az -80 el 5 b85 d40 + #29D3FF az 80 el 5 b85 d40 |
| rim | Rim light | #FFFFFF az 170 el 20 brightness 90 diffuse 20 |
| fire | Campfire | #FF7A2E az 0 el -60 brightness 80 diffuse 55 |

### Bold
| ID | Name | Lights |
|---|---|---|
| bold-01 | Hard neutral split | #FFF5E8 az -90 el 10 b100 d0 |
| bold-02 | Golden hard Rembrandt | #FFBC70 az 45 el 35 b100 d10 |
| bold-03 | White overhead spot | #F4F7FF az 0 el 88 b100 d0 |
| bold-04 | White grazing side contours | #FFFFFF az -110 el 15 b100 d0 + #FFFFFF az 110 el 15 b100 d0 |
| bold-05 | Amber key cobalt edge | #FFAC48 az -40 el 25 b100 d25 + #236BFF az 140 el 25 b100 d0 |
| bold-06 | Red cyan hard cross | #FF1838 az -90 el 10 b100 d0 + #00DFFF az 90 el 10 b100 d0 |
| bold-07 | Cobalt night amber edge | #2361FF az 65 el 15 b100 d5 + #FF9A30 az -145 el 25 b65 d0 |
| bold-08 | Amber underlight blue rim | #FF9C3D az 0 el -45 b100 d0 + #377DFF az 150 el 30 b55 d0 |
| bold-09 | Magenta cyan twin edges | #FF15B7 az -145 el 20 b100 d0 + #00DFFF az 145 el 20 b100 d0 + #E3E9FF az 0 el 15 b10 d65 |
| bold-10 | Luminous white beauty | #FFF8F0 az 0 el 25 b100 d85 + #F0F5FF az 60 el 10 b65 d90 + #FFFFFF az -145 el 35 b80 d25 |

## 6. Differences to expect when moving to Veo / Flow (UNVERIFIED, not confirmed facts)

- Higgsfield uses 3:4. Flow is usually 16:9 and 9:16. Check whether 3:4 is supported.
- Higgsfield output is silent. Veo may add audio by default. Write "silent / no audio" in the prompt or mute in post.
- Duration: Higgsfield uses 6 s. Check Veo's available durations with `flow_status` or a real generation.
- The start-frame step uses Nano Banana Pro. Flow has Nano Banana, and higgsflow-mcp's `flow_agent_images` can do the equivalent.
- Lighting numbers (az / el) drive Higgsfield's lighting widget. Veo does not take numbers, so they need to be rewritten as text, for example "key light from front-left at about 40 degrees elevation".

## 7. Extra material from open-generative-ai (MIT license, anil-matcha/open-generative-ai)

Source file: `src/lib/promptUtils.js`. These are plain text maps that turn "Cinema Studio" camera, lens, focal length and aperture choices into prompt phrases. They are portable to Veo prompts as-is.

### Camera body
| Name | Prompt phrase |
|---|---|
| Modular 8K Digital | modular 8K digital cinema camera |
| Full-Frame Cine Digital | full-frame digital cinema camera |
| Grand Format 70mm Film | grand format 70mm film camera |
| Studio Digital S35 | Super 35 studio digital camera |
| Classic 16mm Film | classic 16mm film camera |
| Premium Large Format Digital | premium large-format digital cinema camera |

### Lens
| Name | Prompt phrase |
|---|---|
| Creative Tilt Lens | creative tilt lens effect |
| Compact Anamorphic | compact anamorphic lens |
| Extreme Macro | extreme macro lens |
| 70s Cinema Prime | 1970s cinema prime lens |
| Classic Anamorphic | classic anamorphic lens |
| Premium Modern Prime | premium modern prime lens |
| Warm Cinema Prime | warm-toned cinema prime lens |
| Swirl Bokeh Portrait | swirl bokeh portrait lens |
| Vintage Prime | vintage prime lens |
| Halation Diffusion | halation diffusion filter |
| Clinical Sharp Prime | ultra-sharp clinical prime lens |

### Focal length
8 = ultra-wide perspective, 14 = wide-angle perspective, 24 = wide-angle dynamic perspective, 35 = natural cinematic perspective, 50 = standard portrait perspective, 85 = classic portrait perspective.

### Aperture
- f/1.4 = shallow depth of field, creamy bokeh
- f/4 = balanced depth of field
- f/11 = deep focus clarity, sharp foreground to background

### Prompt assembly pattern
`{base prompt}, shot on a {camera}, using a {lens} at {N}mm ({perspective}), aperture {f}, {depth effect}, cinematic lighting, natural color science, high dynamic range`

## 8. What the two reference repos do NOT contain

- `wide-trace/open-higgsfield`: no prompts, no presets, no recipes. It is a Next.js UI plus a per-model settings catalog (aspect ratio, duration, resolution options). It sends requests to whatever `HF_API_BASE_URL` points at. No LICENSE file. No Veo.
- `anil-matcha/open-generative-ai`: UI plus model registry. It calls the hosted Muapi API (`x-api-key` header). It lists Veo 3 / 3.1 / 4 variants (text-to-video, image-to-video, reference-to-video, extend, 4K upscale) but only through Muapi, not through Google Flow. Only a few generic quick prompts (portrait, product, food...) exist. No product-video recipes.
- Neither repo contains Higgsfield's actual recipes. Those exist only in the Higgsfield MCP (section 2).
