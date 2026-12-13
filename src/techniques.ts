import { ANGLES, LIGHTS, RECIPES, START_FRAME } from "./presets.js";

export interface Technique {
  id: string;
  category: "camera" | "product" | "transition" | "image" | "recipe" | "angle" | "light" | "look";
  name: string;
  needs?: string;
  phrase: string;
}

export interface CinemaOptions {
  camera?: keyof typeof CINEMA_CAMERAS;
  lens?: keyof typeof CINEMA_LENSES;
  focal_length?: 8 | 14 | 24 | 35 | 50 | 85;
  aperture?: "f/1.4" | "f/4" | "f/11";
}

// Cinema Studio optical tables (MIT-licensed prompt mappings documented in docs/higgsfield-recipes.md §7).
export const CINEMA_CAMERAS = {
  "Modular 8K Digital": "modular 8K digital cinema camera",
  "Full-Frame Cine Digital": "full-frame digital cinema camera",
  "Grand Format 70mm Film": "grand format 70mm film camera",
  "Studio Digital S35": "Super 35 studio digital camera",
  "Classic 16mm Film": "classic 16mm film camera",
  "Premium Large Format Digital": "premium large-format digital cinema camera",
} as const;

export const CINEMA_LENSES = {
  "Creative Tilt Lens": "creative tilt lens effect",
  "Compact Anamorphic": "compact anamorphic lens",
  "Extreme Macro": "extreme macro lens",
  "70s Cinema Prime": "1970s cinema prime lens",
  "Classic Anamorphic": "classic anamorphic lens",
  "Premium Modern Prime": "premium modern prime lens",
  "Warm Cinema Prime": "warm-toned cinema prime lens",
  "Swirl Bokeh Portrait": "swirl bokeh portrait lens",
  "Vintage Prime": "vintage prime lens",
  "Halation Diffusion": "halation diffusion filter",
  "Clinical Sharp Prime": "ultra-sharp clinical prime lens",
} as const;

export const CINEMA_FOCAL_LENGTHS: Record<8 | 14 | 24 | 35 | 50 | 85, string> = {
  8: "ultra-wide perspective",
  14: "wide-angle perspective",
  24: "wide-angle dynamic perspective",
  35: "natural cinematic perspective",
  50: "standard portrait perspective",
  85: "classic portrait perspective",
};

export const CINEMA_APERTURES: Record<"f/1.4" | "f/4" | "f/11", string> = {
  "f/1.4": "shallow depth of field, creamy bokeh",
  "f/4": "balanced depth of field",
  "f/11": "deep focus clarity, sharp foreground to background",
};

export function cinemaPhrase(c?: CinemaOptions): string {
  if (!c) return "";
  const parts: string[] = [];
  if (c.camera) parts.push(`shot on a ${CINEMA_CAMERAS[c.camera]}`);
  if (c.lens && c.focal_length) parts.push(`using a ${CINEMA_LENSES[c.lens]} at ${c.focal_length}mm (${CINEMA_FOCAL_LENGTHS[c.focal_length]})`);
  else if (c.lens) parts.push(`using a ${CINEMA_LENSES[c.lens]}`);
  else if (c.focal_length) parts.push(`at ${c.focal_length}mm (${CINEMA_FOCAL_LENGTHS[c.focal_length]})`);
  if (c.aperture) parts.push(`aperture ${c.aperture}, ${CINEMA_APERTURES[c.aperture]}`);
  if (!parts.length) return "";
  return `${parts.join(", ")}, cinematic lighting, natural color science, high dynamic range.`;
}

const LOOKS: Technique[] = [
  { id: "look-film-35mm", category: "look", name: "35mm Film", phrase: "35mm motion picture film look, subtle organic grain, gentle highlight roll-off, natural skin tones, cinematic color science." },
  { id: "look-noir", category: "look", name: "Neo-Noir", phrase: "High-contrast neo-noir look, deep ink shadows, sculpted specular highlights, moody low-key atmosphere." },
  { id: "look-80s-vintage", category: "look", name: "1980s Vintage", phrase: "1980s cinema aesthetic, warm tungsten tones, soft halation around practical lights, subtle vintage film grain." },
  { id: "look-clean-commercial", category: "look", name: "Clean Commercial", phrase: "Crisp modern commercial look, clean neutral whites, true-to-life brand colors, controlled studio contrast, high dynamic range." },
  { id: "look-editorial-fashion", category: "look", name: "Editorial Fashion", phrase: "Editorial fashion photography look, rich skin texture, muted luxury palette, soft directional contrast, magazine-grade finish." },
  { id: "look-cyberpunk-neon", category: "look", name: "Cyberpunk Neon", phrase: "Rain-slicked nocturnal look, deep teal shadows and electric magenta and cyan practical highlights, wet reflections, high dynamic range." },
];

// Prompt fragments for common film moves. One per scene: two camera instructions fight each other.
const BASE: Technique[] = [
  // camera
  { id: "dolly-zoom", category: "camera", name: "Dolly zoom (vertigo)", phrase: "Dolly zoom: the camera tracks backward while zooming in, the subject stays the same size in frame while the background stretches away behind them." },
  { id: "snap-zoom-eyes", category: "camera", name: "Snap zoom to eyes", phrase: "Sudden snap zoom from a medium shot straight into an extreme close-up of the eyes, ending perfectly sharp." },
  { id: "crash-zoom", category: "camera", name: "Crash zoom", phrase: "Aggressive crash zoom toward the subject that stops abruptly with a slight impact shake." },
  { id: "orbit-360", category: "camera", name: "Orbit 360", phrase: "The camera orbits a full 360 degrees around the subject at constant height while the subject stays frozen in place, bullet-time style." },
  { id: "frozen-time", category: "camera", name: "Frozen time", phrase: "Time is frozen: droplets, debris and fabric hang motionless in the air while the camera glides slowly through the scene." },
  { id: "speed-ramp", category: "camera", name: "Speed ramp", phrase: "One continuous shot with a speed ramp: slow motion, a burst of fast motion, then slow motion again, no cuts." },
  { id: "fpv-flythrough", category: "camera", name: "FPV fly-through", phrase: "FPV drone shot flying fast and low, weaving between obstacles in a single continuous take." },
  { id: "pull-back-reveal", category: "camera", name: "Pull-back reveal", phrase: "The camera pulls straight back from a close-up to a very wide shot, revealing the true scale of the surroundings." },
  { id: "static", category: "camera", name: "Locked-off static", phrase: "Locked-off static camera on a tripod, no camera movement, no cuts, a single framing for the whole shot." },
  { id: "handheld", category: "camera", name: "Handheld documentary", phrase: "Handheld documentary camera with subtle natural shake and small reframing, observational feel." },
  { id: "lateral-track", category: "camera", name: "Lateral tracking", phrase: "The camera tracks sideways parallel to the subject at a steady pace, foreground elements sliding past for parallax." },
  { id: "crane-up", category: "camera", name: "Crane up", phrase: "The camera cranes smoothly upward from eye level to a high angle, opening the scene from above." },
  { id: "top-down", category: "camera", name: "Top-down", phrase: "Strict top-down overhead shot, camera pointing straight down, perfectly perpendicular to the surface." },
  { id: "zoom-out-to-space", category: "camera", name: "Zoom out to space", phrase: "One continuous pull-back that starts on the subject and rises through the clouds until the whole Earth is visible from space." },
  { id: "dolly-in", category: "camera", name: "Dolly in", phrase: "The camera dollies smoothly forward toward the subject, building intimacy and spatial depth." },
  { id: "dolly-out", category: "camera", name: "Dolly out", phrase: "The camera dollies smoothly backward away from the subject, revealing more of the surrounding space." },
  { id: "crane-down", category: "camera", name: "Crane down", phrase: "The camera cranes smoothly downward while tilting up to keep the subject framed." },
  { id: "orbit-left", category: "camera", name: "Orbit left", phrase: "The camera arcs smoothly around the subject toward frame-left at steady height." },
  { id: "orbit-right", category: "camera", name: "Orbit right", phrase: "The camera arcs smoothly around the subject toward frame-right at steady height." },
  { id: "dutch-push", category: "camera", name: "Dutch angle push", phrase: "The camera pushes steadily toward the subject while the horizon rolls into a tilted Dutch angle." },
  { id: "rack-focus", category: "camera", name: "Rack focus", phrase: "The camera holds steady while focus shifts smoothly from a foreground element to the sharp main subject." },
  { id: "snorricam", category: "camera", name: "Snorricam", phrase: "Camera rigged to the subject so they stay locked in the center of the frame while the background shifts and tilts around them." },
  // product
  { id: "hero-rotation", category: "product", name: "Hero rotation", needs: "one product photo as reference_images", phrase: "The exact product from the reference image rotates slowly on a dark studio pedestal, rim light tracing its edges, shape and label unchanged." },
  { id: "levitation", category: "product", name: "Levitation", needs: "one product photo as reference_images", phrase: "The exact product from the reference image floats in mid-air and turns slowly, soft shadow beneath it, premium studio look." },
  { id: "liquid-splash", category: "product", name: "Liquid splash", needs: "one product photo as reference_images", phrase: "Liquid splashes around the product in extreme slow motion, droplets catching the light, the product stays sharp and unchanged." },
  { id: "macro-bokeh", category: "product", name: "Macro bokeh", needs: "one product photo as reference_images", phrase: "Extreme macro close-up gliding across the product surface, shallow depth of field, golden bokeh highlights in the background." },
  { id: "turntable", category: "product", name: "Turntable", needs: "one product photo as reference_images", phrase: "The product sits on a slowly rotating turntable, camera completely static, clean seamless backdrop, even soft light." },
  { id: "bloom", category: "product", name: "Bloom timelapse", phrase: "Flower buds around the product open in timelapse, fresh natural light, the product stays still in the centre." },
  { id: "inner-glow", category: "product", name: "Inner glow", needs: "one product photo as reference_images", phrase: "The product begins to glow from within, light pulsing softly through it and spilling onto the dark surroundings." },
  { id: "talking-avatar", category: "product", name: "Talking avatar", needs: "one portrait as first_frame, the line in quotes in the prompt", phrase: "The person looks into the camera and speaks the quoted line with natural facial expressions and accurate lip sync, static medium close-up." },
  // transitions (first_frame + last_frame)
  { id: "whip-pan", category: "transition", name: "Whip pan", needs: "first_frame and last_frame", phrase: "A fast whip pan with heavy motion blur sweeps the first scene away and lands on the final frame." },
  { id: "into-the-screen", category: "transition", name: "Into the screen", needs: "first_frame and last_frame", phrase: "The camera pushes into a screen inside the first frame until its image fills the view and becomes the final frame." },
  { id: "seamless-loop", category: "transition", name: "Seamless loop", needs: "the same image as first_frame and last_frame", phrase: "The motion ends exactly where it started so the clip loops seamlessly with no visible seam." },
  { id: "before-after", category: "transition", name: "Before / after", needs: "first_frame and last_frame", phrase: "The first frame transforms smoothly and continuously into the final frame, camera static, a clear before-and-after change." },
  { id: "match-cut", category: "transition", name: "Match cut morph", needs: "first_frame and last_frame", phrase: "The main shapes of the first frame flow and morph into the matching shapes of the final frame." },
  { id: "logo-resolve", category: "transition", name: "Logo resolve", needs: "logo image as last_frame", phrase: "The elements of the scene break apart, swirl together and assemble into the logo shown in the final frame." },
  { id: "particle-dissolve", category: "transition", name: "Particle dissolve", needs: "first_frame and last_frame", phrase: "The subject disintegrates into fine particles that drift and reassemble into the subject of the final frame." },
  { id: "axis-flip", category: "transition", name: "Axis flip", needs: "first_frame and last_frame", phrase: "The camera rolls a full turn around its lens axis and settles on the final frame as the new scene." },
  // image commands (type: image, photo as reference_images)
  { id: "img-hero-shot", category: "image", name: "Product hero shot", needs: "product photo as reference_images", phrase: "Turn this product photo into a premium studio hero shot on a dark pedestal with controlled rim lighting; keep the product identical." },
  { id: "img-white-bg", category: "image", name: "White background", needs: "product photo as reference_images", phrase: "Place the same product on a pure white seamless background with a soft natural shadow, marketplace listing style; keep the product identical." },
  // Measured 2026-12-13: nine angles of one product, each made from its own photo, kept shape, angle, label and colours.
  { id: "img-product-retouch", category: "image", name: "Real photo to studio photo", needs: "ONE photo taken from the wanted angle as the first of reference_images (cut with flow_crop_photo); a close-up of the label may follow", phrase: "Retouch this product photo for a shop listing. Replace only the background and the light: pure white seamless background, soft even studio light with neutral white balance, a soft natural shadow under the product. Keep the product itself exactly as photographed: the same camera angle and perspective, the same shape and proportions, every part in the same place, the same number of screws and holes, the same colours, and every printed or engraved word letter for letter, in the same position, direction and colour. Wipe away dust, lint and smudges. Add nothing that is not in the photo: no extra parts, holes, text, logos or ticks. The whole product is in the picture, centred, large and sharp from front to back, with nothing else around it." },
  { id: "img-product-studio", category: "image", name: "Real product, fixed studio camera", needs: "the user's own photo of that side first in reference_images, then a close-up of the print; the prompt says how the product is held, the camera angle, the light and the backdrop", phrase: "Studio catalogue photograph of the exact product in the reference photos. They are casual phone snapshots: use them only to learn what the product looks like, its shape, proportions, parts, colours and print. Do not copy their camera position, tilt, distortion, light or background. Long lens from far away, so there is no perspective distortion: parallel edges stay parallel, the product is level and everything is sharp from front to back. Clean, factory-new product without dust, stains or smudges. Every printed word letter for letter, in the same place, direction and colour as in the photos. Add nothing that is not in the photos: no part, hole, text, logo, tick, cable, stand or prop. The whole product is in the picture, centred, and fills about 70 percent of it, with plain backdrop on all four sides." },
  { id: "img-cleanup", category: "image", name: "Remove clutter", needs: "photo as reference_images", phrase: "Remove clutter and stray objects from the image; leave everything else exactly as it is." },
  { id: "img-restore", category: "image", name: "Restore old photo", needs: "photo as reference_images", phrase: "Restore this old photograph: remove scratches and dust, recover natural colour, keep every face exactly as it is." },
  { id: "img-figurine", category: "image", name: "Collectible figurine", needs: "portrait as reference_images", phrase: "Turn the person in the photo into a detailed collectible figurine on a round display stand, on a desk, realistic product photography." },
  { id: "img-outfit", category: "image", name: "Change outfit", needs: "portrait as reference_images, describe the outfit", phrase: "Keep the same person, face, pose and background; change only the clothing as described." },
  { id: "img-flat-lay", category: "image", name: "Flat lay", phrase: "Neat flat lay of the items shot strictly from above on a clean surface, even soft light." },
  { id: "img-cinematic", category: "image", name: "Cinematic keyframe", phrase: "Cinematic film still, 85mm lens, shallow depth of field, golden hour light, subtle film grain." },
  { id: "img-insert-person", category: "image", name: "Person into scene", needs: "two reference_images: the person and the scene", phrase: "Place the person from the first image into the scene from the second image with matching light and perspective; keep the face unchanged." },
];

// Base moves first, then the presets distilled from Higgsfield (see presets.ts), then look/palette presets.
export const TECHNIQUES: Technique[] = [...BASE, ...RECIPES, START_FRAME, ...ANGLES, ...LIGHTS, ...LOOKS];

export const techniqueById = (id: string) => TECHNIQUES.find((t) => t.id === id);

const MOTION_CATEGORIES = new Set<Technique["category"]>(["camera", "recipe", "transition", "product"]);

function prefixedId(prefix: string, value?: string): string | undefined {
  if (!value?.trim()) return undefined;
  const v = value.trim();
  return v.startsWith(`${prefix}-`) ? v : `${prefix}-${v}`;
}

// Resolves and validates stacked presets for one scene. Orthogonal categories (motion/recipe + angle + light + look)
// combine cleanly; conflicting presets in the same category (e.g. two camera moves) are rejected with a clear error.
export function resolveTechniques(opts: {
  technique?: string;
  techniques?: string[];
  angle?: string;
  light?: string;
  look?: string;
}): { ids: string[]; phrase: string } {
  const rawIds = [
    ...(opts.technique ? [opts.technique] : []),
    ...(opts.techniques ?? []),
    ...(opts.angle ? [prefixedId("angle", opts.angle)!] : []),
    ...(opts.light ? [prefixedId("light", opts.light)!] : []),
    ...(opts.look ? [prefixedId("look", opts.look)!] : []),
  ];
  const ids = [...new Set(rawIds.map((s) => s.trim()).filter(Boolean))];
  if (!ids.length) return { ids: [], phrase: "" };

  const resolved: Technique[] = [];
  const seenBuckets = new Map<string, string>();
  for (const id of ids) {
    const t = techniqueById(id);
    if (!t) throw new Error(`Unknown technique "${id}". Call flow_techniques for valid ids.`);
    const bucket = MOTION_CATEGORIES.has(t.category) ? "motion" : t.category;
    const prev = seenBuckets.get(bucket);
    if (prev) {
      throw new Error(`Conflicting techniques "${prev}" and "${id}" both set ${bucket}. Combine orthogonal categories instead (e.g. one recipe/camera move + angle + light + look).`);
    }
    seenBuckets.set(bucket, id);
    resolved.push(t);
  }
  return { ids, phrase: resolved.map((t) => t.phrase).join(" ") };
}
