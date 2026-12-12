import type { Technique } from "./techniques.js";

// Presets distilled from Higgsfield's published product-video recipes, camera angles and lighting library, rewritten
// as plain English prompt phrases for Flow. Higgsfield's angle and lighting widgets use numbers (azimuth, elevation,
// brightness); Flow only takes words, so every number is turned into a description here. Pass an id as a scene's
// `technique`, one per scene. Recipes were written for a 6 s silent clip, so these say nothing about duration.

// Fixed guardrails every recipe ends with: they keep a product from morphing during the move.
const GUARDRAILS =
  "Preserve the exact product identity, silhouette, proportions, materials, colors, logo placement, packaging structure, and readable label text in every frame. Keep motion physically plausible, temporal consistency high, edges stable, and lighting coherent. Do not morph, melt, duplicate, replace, or redesign the product. Do not add people, hands, unsupported claims, extra logos, or unrelated products. End on a clean, stable product frame suitable for social media.";

const NEEDS_PRODUCT = "the product photo (or a clean start frame of it) as first_frame";
const LEAD = "Use the supplied image as the authoritative starting frame and product reference. ";

const recipe = (id: string, name: string, motion: string): Technique => ({
  id: `recipe-${id}`,
  category: "recipe",
  name,
  needs: NEEDS_PRODUCT,
  phrase: `${LEAD}${motion} ${GUARDRAILS}`,
});

export const RECIPES: Technique[] = [
  recipe("crane-reveal", "Crane reveal", "Begin below or behind a simple foreground element and raise the camera vertically to reveal the full product. End with a balanced hero composition and a short stable hold."),
  recipe("push-in", "Slow push-in", "Perform one slow, steady camera push toward the product, beginning with environmental context and ending on a strong close hero framing. Preserve perspective, focus behavior, and product geometry."),
  recipe("pull-back", "Pull-back reveal", "Begin on a close product detail, then pull the camera smoothly backward to reveal the complete product and its environment. Keep the product anchored and sharp throughout the move."),
  recipe("whip-pan", "Whip pan to product", "Start on a neutral adjacent area, execute one fast motion-blurred whip pan, and land precisely on the product in sharp focus. The transition should feel energetic but not distort the product."),
  recipe("topdown-dive", "Top-down dive", "Start from a clean top-down view, then descend and tilt into a close three-quarter product angle in one continuous move. Keep horizon changes smooth and spatial geometry coherent."),
  recipe("half-turn", "Half turn", "Keep the camera fixed while the product rotates smoothly through 180 degrees, beginning from the supplied view and ending on a clean complementary angle. Use gentle ease-in and ease-out with stable light."),
  recipe("product-spin", "Product spin", "Keep the camera locked while the product completes one smooth 360-degree turn on a clean turntable. Use constant angular speed, stable studio lighting, and a subtle grounded shadow. Infer unseen surfaces conservatively and preserve design continuity."),
  recipe("floating-roll", "Floating roll", "Make the product float weightlessly and perform a slow, graceful roll in place. Add minimal vertical drift, soft studio reflections, and physically coherent motion without changing the product shape."),
  recipe("macro-glide", "Macro glide", "Use a macro lens to glide slowly across the product surface, revealing material, edges, and print detail with shallow depth of field. Keep macro scale believable and focus transitions controlled."),
  recipe("texture-track", "Texture track", "Track closely along one visible material texture with raking light that reveals its depth, then widen slightly to reconnect the texture to the full product. Do not replace or exaggerate the material."),
  recipe("label-trace", "Label trace", "Trace the camera smoothly across the real label, logo, and visible typography, keeping letters stable and legible. Finish by pulling focus to the full front of the product."),
  recipe("detail-scan", "Detail scan", "Move through two or three important visible product details in a continuous cinematic scan. Use precise focus pulls and finish on the complete product without inventing hidden features."),
  recipe("light-sweep", "Light sweep", "Keep the camera and product locked while one controlled band of light sweeps across the surface, revealing contours and materials. Reflections must follow the real geometry and settle into a clean final light."),
  recipe("liquid-wrap", "Liquid wrap", "Animate a smooth ribbon of liquid wrapping around the product and peeling away again. The fluid should follow believable momentum and surface interaction without staining, bending, or hiding the product."),
  recipe("impact", "Impact burst", "Begin with the product still, release a controlled radial burst of neutral particles, then freeze them mid-air while the camera makes a short arc. The impact must never move or damage the product."),
  recipe("paint-wave", "Paint wave", "Send a sculptural wave of colored paint past and around the product, using colors derived from the packaging. Keep the product clean and stationary, and make the paint motion thick, coherent, and premium."),
  recipe("shadow-motion", "Shadow motion", "Keep the product fixed while clean graphic shadows move slowly across the background and surface, as if cast by architectural shapes. Maintain one coherent light source and full brand readability."),
  recipe("sunrise-pass", "Sunrise pass", "Animate a gradual sunrise-like lighting transition from cool darkness to warm directional light. Let the product emerge naturally with moving shadows and finish in a bright premium hero state."),
];

// The shared start-frame step: one free image, made before any paid video, so the clip starts on a clean frame.
export const START_FRAME: Technique = {
  id: "img-product-start-frame",
  category: "image",
  name: "Clean product start frame",
  needs: "product photo as reference_images",
  phrase:
    "Create a clean, premium product-video start frame from the supplied image, treating the visible product as the authoritative reference. Isolate the product and place it centered, upright, fully visible, and uncropped on a seamless single-color studio background with a matching floor-to-wall transition. Pick the background hue from a distinctive color visible on the product, packaging, or logo, preferring a recognizable brand or accent color over neutral black, white, or gray; use a slightly lighter or darker value of the same hue only when needed for edge separation. Scale the product to about 60-70% of the frame, leaving balanced space around it. Add soft controlled studio lighting and one physically plausible grounding shadow. Preserve the exact product identity, silhouette, proportions, materials, colors, packaging, logo placement, and all readable label text. Do not redesign, simplify, restyle, relabel, crop, rotate, open, duplicate, or deform the product. Do not add props, people, hands, scenery, patterns, gradients, text, borders, watermarks, or extra products.",
};

const angle = (id: string, name: string, phrase: string): Technique => ({ id: `angle-${id}`, category: "angle", name, phrase });

// Higgsfield angle numbers (azimuth 0 = front, 90 = subject's right side, 180 = back; elevation in degrees) as words.
export const ANGLES: Technique[] = [
  angle("front", "Front", "Straight-on front view at eye level, the camera facing the subject directly."),
  angle("q3l", "3/4 left", "Three-quarter view from the subject's front-left, camera at eye level."),
  angle("q3r", "3/4 right", "Three-quarter view from the subject's front-right, camera at eye level."),
  angle("profile-left", "Profile left", "Full side profile seen from the subject's left, camera at eye level."),
  angle("profile-right", "Profile right", "Full side profile seen from the subject's right, camera at eye level."),
  angle("back", "Back", "View from directly behind the subject, camera at eye level."),
  angle("ots-right", "Over the shoulder right", "Over-the-shoulder shot from behind and slightly above, past the subject's right shoulder."),
  angle("ots-left", "Over the shoulder left", "Over-the-shoulder shot from behind and slightly above, past the subject's left shoulder."),
  angle("low", "Low angle", "Low camera angle looking up at the subject from about 25 degrees below eye level, making it look larger and more imposing."),
  angle("high", "High angle", "High camera angle looking down at the subject from about 45 degrees above, front-on."),
  angle("top", "Top-down", "Strict top-down view, the camera directly overhead pointing straight down."),
  angle("high-q3l", "High 3/4 left", "High three-quarter view from the subject's front-left, camera about 30 degrees above eye level."),
  angle("high-q3r", "High 3/4 right", "High three-quarter view from the subject's front-right, camera about 30 degrees above eye level."),
  angle("low-q3l", "Low 3/4 left", "Low three-quarter view from the subject's front-left, camera about 20 degrees below eye level."),
  angle("low-q3r", "Low 3/4 right", "Low three-quarter view from the subject's front-right, camera about 20 degrees below eye level."),
  angle("rear-q3r", "Rear 3/4 right", "Rear three-quarter view from behind the subject's right side, camera at eye level."),
];

const light = (id: string, name: string, phrase: string): Technique => ({ id: `light-${id}`, category: "light", name, phrase });

// Higgsfield lighting presets (colour, direction, brightness, softness) as words. "Hard" = no diffusion.
export const LIGHTS: Technique[] = [
  light("golden", "Golden hour", "Warm golden-hour light from low on the left, soft and diffused, long gentle shadows."),
  light("studio", "Studio key", "Clean white studio key light from the front-left and above, moderately soft, even and flattering."),
  light("moon", "Moonlight", "Cool blue moonlight from behind and above, fairly soft, dim ambient fill, quiet night mood."),
  light("neon-split", "Neon split", "Split neon lighting: hot pink light from one side and cyan from the other, both low and bright, dark ambient room."),
  light("rim", "Rim light", "Bright white rim light from behind the subject tracing its edges, a hard narrow glow, the front left in shadow."),
  light("campfire", "Campfire", "Warm orange firelight from below, flickering and fairly soft, casting upward shadows."),
  light("hard-split", "Hard neutral split", "Hard neutral-white light from the side at low height, no diffusion, one half of the subject lit and the other in deep shadow."),
  light("rembrandt", "Golden hard Rembrandt", "Hard golden key light from high front-right, creating a Rembrandt triangle of light on the shadowed side."),
  light("overhead-spot", "Overhead spot", "A hard white spotlight straight down from above, a pool of light with dark surroundings."),
  light("grazing", "Grazing side contours", "Hard white light grazing the subject from both sides at a low angle, carving out every contour and surface texture."),
  light("amber-cobalt", "Amber key, cobalt edge", "Warm amber key light from the front-left with a hard cobalt-blue edge light from behind on the right."),
  light("red-cyan", "Red-cyan cross", "Hard red light from one side crossing hard cyan light from the other, strong color contrast on the subject."),
  light("cobalt-night", "Cobalt night, amber edge", "Deep cobalt-blue night light from the side with a thin amber rim light from behind."),
  light("amber-under", "Amber underlight, blue rim", "Hard amber light from below with a soft blue rim light from behind, dramatic and moody."),
  light("magenta-cyan", "Magenta-cyan twin edges", "Hard magenta and cyan edge lights from behind on opposite sides, with a very faint soft white fill from the front."),
  light("beauty", "Luminous white beauty", "Large, soft, luminous white beauty lighting from the front with a gentle side fill and a subtle back kicker, very flattering and low contrast."),
];
