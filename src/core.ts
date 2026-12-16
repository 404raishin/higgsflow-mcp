import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { assemble } from "./assemble.js";
import { GEMINI_VOICES, geminiKey, saveGeminiKey, speakWithGemini } from "./gemini.js";
import { KOKORO_DEFAULT_VOICE, KOKORO_MB, KOKORO_VOICES, kokoroReady, speakWithKokoro } from "./kokoro.js";
import { extractFirstFrame, extractFrameAt, extractLastFrame } from "./chain.js";
import { burnCaptions, captionedName, captionSetup, previewCaptions, transcribe } from "./captions.js";
import { presenter } from "./presenter.js";
import { previewVertical, vertical } from "./vertical.js";
import { toRemotion } from "./remotion.js";
import { contactSheet, isContactSheet } from "./inspect.js";
import { CLASSIC_ASPECTS, IMAGE_ASPECTS, characterLook, currentTitle, createCharacter, createProject, downloadAsset, downloadCollection, trashAsset, editCharacter, getFlowState, listCollection, listAssets, forgetCharacter, listCharacters, rememberCharacter, runJob } from "./flow.js";
import { HOME_DIR, openProject, OUTPUT_ROOT, projectRoot } from "./chrome.js";
import { isInside, isReallyInside, keepTake, safeName } from "./files.js";
import { cropPhoto, framePhotos } from "./photo.js";
import { JobQueue, saveJobs, type Job, type SceneParams } from "./queue.js";
import { BIN, COMPUTER, moveToBin } from "./platform.js";
import { CINEMA_APERTURES, CINEMA_CAMERAS, CINEMA_LENSES, cinemaPhrase, resolveTechniques, TECHNIQUES } from "./techniques.js";
import { getImageUsage, resolveImageModel } from "./usage.js";

export { OUTPUT_ROOT };
// Clips this tool renamed in Flow (<project>-scene-01, <project>-edit-02...): not an untracked Flow continuation.
const OUR_TITLE = /-(?:scene|clip|edit|shot|extend)-\d+(?:-v\d+)?$/i;

export const projectDir = (project: string) => resolve(OUTPUT_ROOT, safeName(project));

// Crops of the user's own photos. Everything else in the films folder was drawn by Flow.
const PHOTOS_DIR = join(OUTPUT_ROOT, "_photos");
const insideOf = (dir: string, file: string) => isAbsolute(file) && isInside(dir, file);
const drawnByFlow = (file: string) => insideOf(OUTPUT_ROOT, file) && !insideOf(PHOTOS_DIR, file);

const imageDetail = {
  image_resolution: z.enum(["1k", "2k"]).optional().describe("Images: the size Nano Banana 3 draws in. Default 2k (a 16:9 image is about 2720x1530). 1k (1344x756) takes half as much of the day's allowance. Nano Banana 2.1 always draws in 1k, so asking for '2k' picks Nano Banana 3 unless `model` says otherwise; on 2.1 use download_quality 'upscaled'."),
  thinking: z.enum(["low", "medium", "high"]).optional().describe("Images: how long Nano Banana 3 or 2.1 thinks before drawing. 'high' is meant for a crowded scene, exact text or many conditions at once. Flow keeps the level for every later image until another one is asked for."),
};

const sceneSchema = z
  .object({
  prompt: z.string().min(1).max(20_000).describe("Full English prompt for one clip: action, shot and camera move, location, style, light, sound."),
  type: z.enum(["video", "image"]).default("video").describe("video (default) spends credits; image (Nano Banana) is free."),
  model: z
    .string()
    .max(100)
    .optional()
    .describe("Model label as shown in Flow, e.g. 'Omni 1.2 Flash' (Flow's default video model), 'Veo 3.1 - Lite', 'Nano Banana 3', 'Nano Banana 2.1'. Emoji prefixes like '🍌 ' are optional. Images auto-tier (hero/product/character -> Nano Banana 3; draft/exploration -> Nano Banana 2.1) and auto-fall back to Nano Banana 2.1 if Nano Banana 3 hits its daily limit."),
  quality: z
    .enum(["draft", "hero"])
    .optional()
    .describe("Image tier shortcut when `model` is omitted: 'draft' uses Nano Banana 2.1 (large daily pool) for storyboards/tests; 'hero' uses Nano Banana 3 (max detail, smaller daily pool)."),
  aspect_ratio: z.enum(IMAGE_ASPECTS).optional().describe("Images: 21:9, 16:9, 4:3, 3:2, 5:4, 4:1, 8:1, 9:16, 3:4, 2:3, 4:5, 1:4, 1:8 or 1:1 (all but 16:9, 9:16, 4:3, 3:4 and 1:1 need Nano Banana 3, the default, or 2.1). Video: 16:9 or 9:16 only."),
  duration: z.number().int().min(3).max(15).optional().describe("Video length in seconds. Omni 1.2 Flash: any whole second from 3 to 15. Leave it out for Veo 3.1 - Lite."),
  resolution: z.enum(["360p", "720p"]).optional().describe("Video resolution. Omni models only."),
  ...imageDetail,
  max_credits: z.number().int().min(0).max(1000).default(25).describe("Safety cap: the scene is skipped (nothing spent) if Flow quotes more credits than this."),
  variants: z.number().int().min(1).max(4).optional().describe("Outputs per prompt (each one spends credits). Default 1."),
  first_frame: z
    .string()
    .max(4096)
    .optional()
    .describe("First frame: absolute image path, 'asset:<title>' for an image already in the Flow project, or the absolute path of a finished clip (.mp4) to start exactly on its last frame - chain_previous across separate calls."),
  first_frame_at: z
    .number()
    .min(0)
    .optional()
    .describe("When first_frame is a clip: start from the frame at this second instead of its last frame, e.g. right where the speech ends, so dead time at the end of a take is skipped. Cut that clip at the same second in flow_assemble's `trims` and the join stays invisible."),
  last_frame: z
    .string()
    .max(4096)
    .optional()
    .describe("Last frame: absolute image path, 'asset:<title>', or the absolute path of a finished clip (.mp4) to end exactly where that clip begins. With first_frame set to the clip before, this redoes a middle clip and keeps both cuts invisible."),
  reference_images: z
    .array(z.string().max(4096))
    .max(3)
    .optional()
    .describe(
      "Reference media: absolute image paths, or 'asset:<title>' for media or characters already in the Flow project. Flow's COMPOSER takes references OR first/last frames on a video scene, never both, so with frames set these are skipped and the job says so. Flow itself can do both via agent mode (save the last frame, Animate it, then add the character).",
    ),
  download_quality: z.enum(["original", "upscaled"]).optional().describe("'upscaled' fetches 1080p video / 2K image (free, slower). Default original."),
  retries: z.number().int().min(0).max(3).default(1).describe("Automatic retries when Flow itself reports the generation failed."),
  technique: z.string().max(100).optional().describe("Single preset id from flow_techniques (e.g. 'orbit-360', 'recipe-push-in'). Can be combined with angle, light, look, and cinema."),
  techniques: z
    .array(z.string().max(100))
    .max(5)
    .optional()
    .describe("Stack multiple orthogonal presets from flow_techniques on one scene (e.g. ['recipe-push-in', 'angle-low', 'light-rembrandt', 'look-clean-commercial']). Conflicting moves in the same category are rejected."),
  angle: z.string().max(100).optional().describe("Camera angle preset from flow_techniques (e.g. 'low', 'angle-low', 'q3l', 'top'). Stacks with technique/light/look/cinema."),
  light: z.string().max(100).optional().describe("Lighting preset from flow_techniques (e.g. 'rembrandt', 'light-rembrandt', 'golden', 'neon-split'). Stacks with technique/angle/look/cinema."),
  look: z.string().max(100).optional().describe("Style/color look preset from flow_techniques (e.g. 'film-35mm', 'noir', 'clean-commercial'). Stacks with technique/angle/light/cinema."),
  cinema: z
    .object({
      camera: z.enum(Object.keys(CINEMA_CAMERAS) as [keyof typeof CINEMA_CAMERAS, ...(keyof typeof CINEMA_CAMERAS)[]]).optional(),
      lens: z.enum(Object.keys(CINEMA_LENSES) as [keyof typeof CINEMA_LENSES, ...(keyof typeof CINEMA_LENSES)[]]).optional(),
      focal_length: z.union([z.literal(8), z.literal(14), z.literal(24), z.literal(35), z.literal(50), z.literal(85)]).optional(),
      aperture: z.enum(Object.keys(CINEMA_APERTURES) as [keyof typeof CINEMA_APERTURES, ...(keyof typeof CINEMA_APERTURES)[]]).optional(),
    })
    .strict()
    .optional()
    .describe("Cinema Studio optical controls: camera body, lens, focal length (8/14/24/35/50/85 mm), and aperture (f/1.4, f/4, f/11)."),
  silent: z
    .boolean()
    .optional()
    .describe("Video only: true asks Flow for a silent clip (no music, ambient noise or speech) — ideal for product ads and clips meant for external voice-over or music. A faint noise can remain in the file, so flow_assemble and flow_to_remotion mute such a clip by themselves; a trims volume of 1 lets it be heard."),
  on_screen_text: z
    .boolean()
    .optional()
    .describe("Video only: true when words SHOULD appear in the picture (a sign, a title card). By default every video prompt forbids subtitles and on-screen text, because Omni otherwise burns in its own garbled captions."),
  outfit: z
    .string()
    .max(300)
    .optional()
    .describe("What a referenced character wears in this scene when it differs from their saved look, e.g. 'a plain cream crewneck sweatshirt'. The character lock then keeps face, hair and build but takes the clothes from here."),
  reference_previous: z
    .boolean()
    .optional()
    .describe("Use the previous scene's finished image as an extra reference, so this scene inherits its exact drawing of the characters, style and palette. Best way to keep a set of stills on-model."),
  chain_previous: z
    .boolean()
    .optional()
    .describe("Continue the previous scene in this call: its last frame becomes this scene's first frame. Not valid on the first scene or together with first_frame."),
})
  .strict();

// Raw shapes double as MCP input schemas and, wrapped in z.object, as HTTP body validators.
const verticalFields = {
  video: z.string().min(1).max(4096).describe("Absolute path of a wide video on this computer, such as a film made with flow_assemble."),
  layout: z
    .enum(["blur", "center", "follow"])
    .default("blur")
    .describe(
      "blur: the whole wide picture in the middle over a blurred copy of itself, nothing cut off, room for captions below. center: one slice of the full height, the rest is lost. follow: a slice that moves with the subject, worked out from the picture or along your own `path`. Where words too wide for the slice are on screen, such as an end card, center and follow show the whole picture as blur does.",
    ),
  x: z.number().min(0).max(1).default(0.5).describe("center only: where the middle of the slice sits across the picture, 0 = left edge, 1 = right edge."),
  path: z
    .array(
      z
        .object({
          at: z.number().min(0).describe("Seconds into the film."),
          x: z.number().min(0).max(1).describe("Where the subject's middle is then, 0 = left edge, 1 = right edge."),
          cut: z.boolean().optional().describe("Jump to this place instead of gliding there. Use it for the first point of every new shot."),
        })
        .strict(),
    )
    .min(1)
    .max(400)
    .optional()
    .describe("follow only: the subject's place over time, read from flow_contact_sheet pictures of the film. Two or three points a shot are enough; between them the slice glides. Left out, it is worked out from what stands out in each shot, and the reply has it for you to correct."),
  whole: z
    .array(z.object({ from: z.number().min(0), to: z.number().positive(), why: z.string().max(200).optional() }).strict())
    .max(400)
    .optional()
    .describe("center and follow: stretches, in seconds, that show the whole picture over the blurred copy. Left out, they are found: shots with words wider than the slice and, when the path is worked out too, shots where it is not clear what matters. [] = none."),
};

const captionFields = {
  video: z.string().min(1).max(4096).describe("Absolute path of the video to caption: any MP4 or MOV on this computer, such as a film made with flow_assemble."),
  style: z
    .enum(["bold", "highlight", "reveal", "clean", "boxed"])
    .default("bold")
    .describe(
      "bold: big capitals, 1-3 words at a time, the spoken word lights up (the short-form look). highlight: the spoken word sits on a coloured block. reveal: words appear as they are said. clean: classic subtitles. boxed: white words on a dark band.",
    ),
  position: z
    .union([z.enum(["bottom", "middle", "top"]), z.number().min(0).max(100)])
    .default("bottom")
    .describe("bottom, middle or top - or a number for an exact height: how far down the frame the middle of the caption sits, 0 = top edge, 100 = bottom edge."),
  size: z
    .union([z.enum(["small", "medium", "large"]), z.number().min(40).max(250)])
    .default("medium")
    .describe("small, medium, large, or a percentage of the style's normal size (100 = medium, 150 = half again as big)."),
  lead: z
    .number()
    .min(-0.5)
    .max(0.5)
    .optional()
    .describe("Seconds the highlight runs ahead of the voice. Default 0.12; raise it if words still light up late, lower it if early."),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe("Highlight colour as #RRGGBB, for bold, highlight and reveal."),
  letters: z
    .enum(["as_said", "capitals", "lowercase"])
    .optional()
    .describe("as_said keeps normal capitals (sentence starts, names); capitals is the high-energy short-form look; lowercase is the calm, casual look, and names still keep their capital in it. Default: capitals for bold, as_said for the rest."),
  names: z
    .array(z.string().min(1).max(100))
    .max(50)
    .optional()
    .describe("Lowercase only: names to keep capitalised even where they start a sentence (e.g. [\"Juno\"]). Names in the middle of a sentence are found by themselves."),
  text: z.string().max(50_000).optional().describe("Corrected words, to fix anything misheard. Timings are kept for every word that still matches; a line break starts a new caption."),
  words: z
    .array(z.object({ text: z.string().min(1).max(200), start: z.number().min(0), end: z.number().min(0) }).strict())
    .max(5000)
    .optional()
    .describe("Word timings to use instead of hearing the whole video, e.g. from flow_transcribe on each clip of a joined film, shifted by where each clip starts in it. Use it when the film's own sound (music, a train, crowd) throws the timing off. text still corrects the words on top."),
  language: z
    .string()
    .max(32)
    .default("auto")
    .describe(
      "Spoken language as a code: en, es, fr, de, pt, tr, ja, zh, ar... Pass it whenever you know it. auto detects it (a 60 MB detector downloads once). English uses a 148 MB model; every other language a 574 MB one, each downloaded the first time.",
    ),
};

export const shapes = {
  status: {
    detailed: z.boolean().default(true).describe("false skips the plan/credits readout, which briefly opens Flow's account panel."),
    playbook: z.boolean().optional().describe("The prompt playbook (~10 KB) comes with the first call only. true sends it again, false leaves it out."),
    all_jobs: z.boolean().optional().describe("true lists every job. Default: the ones still open, the last failed ones and the last five finished ones, with a count of the rest."),
  },
  generate: {
    project: z.string().min(1).max(200).describe("Folder name for the downloaded clips, e.g. 'HotelPromo'."),
    scenes: z.array(sceneSchema).min(1).max(100).describe("One entry per shot, in play order. Each scene is its own paced job and its own numbered file."),
  },
  wait: {
    job_ids: z.array(z.string().min(1).max(100)).max(200).optional().describe("Job ids from a queued call, or the task_id of a call that answered still_working. Default: every queued job."),
    timeout_seconds: z.number().int().min(5).max(900).default(40).describe("An MCP call returns after at most 40 s whatever this says, so call again until finished is true."),
  },
  cancel: { job_id: z.string().min(1).max(100).describe("Id of a queued job, from flow_generate or flow_status.") },
  retry: {
    job_ids: z.array(z.string().min(1).max(100)).max(200).optional().describe("Jobs to re-queue. Default: every failed job."),
    max_credits: z.number().int().min(1).max(1000).optional().describe("A new safety cap for the retried clips, for jobs refused because the price was above their old one. Needs job_ids, and the user's OK for that price."),
  },
  clear_jobs: {
    include_failed: z.boolean().default(false).describe("Also drop failed jobs and batches with images still to retry; flow_retry can then no longer redo them."),
  },
  assets: {
    kind: z.enum(["image", "video", "scene", "collection"]).optional().describe("Only this kind."),
    collection: z.string().min(1).max(200).optional().describe("List what is inside this collection (or every collection: 'all') instead of the project's All media. An image a batch made also shows the `scene` it was saved as. Opens each one, a few seconds apiece."),
  },
  download: {
    project: z.string().min(1).max(200).describe("Local folder name under the output root."),
    assets: z.array(z.string().min(1).max(300)).max(30).default([]).describe("Titles (or title prefixes) from flow_assets, in the order they should be numbered."),
    quality: z.enum(["original", "upscaled"]).default("original").describe("'upscaled' fetches 1080p video / 2K images: free, slower."),
    collection: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe("Name of a Flow collection: every image in it comes down in ONE ZIP (originals), each under its own title. Use it to fetch a batch whose download stopped."),
  },
  assemble: {
    project: z.string().min(1).max(200).describe("Same project name used in flow_generate."),
    clips: z.array(z.string().max(4096)).max(500).optional().describe("Absolute clip paths in play order. Default: every scene-NN.mp4 in the project folder (first variant of each)."),
    music: z.string().max(4096).optional().describe("Absolute path to a music file; looped and trimmed to the film length."),
    music_volume: z.number().min(0).max(1).default(0.25).describe("Music level, 0-1."),
    end_hold: z.object({ seconds: z.number().min(0).max(10), fade: z.number().min(0).max(10).optional() }).strict().optional().describe("Hold the last frame this many seconds at the end, fading to black over its last `fade` seconds."),
    music_curve: z.array(z.object({ at: z.number().min(0), volume: z.number().min(0).max(2) }).strict()).max(500).optional().describe("Music level over the film on top of music_volume: {at: seconds, volume}, straight lines between points. Fade in, drop for a quiet moment, rise for the ending."),
    duck_music: z.boolean().optional().describe("Pull the music down automatically while the voiceover speaks, and let it back up in the gaps."),
    clip_volume: z
      .number()
      .min(0)
      .max(1)
      .default(1)
      .describe("Volume of the clips' own sound, 0-1. Lower it (around 0.2-0.3) so a narration sits clearly on top; 1 keeps it as recorded."),
    voiceover: z.string().max(4096).optional().describe("Absolute path to a voiceover audio file, starts at 0:00."),
    voice_lines: z
      .array(
        z
          .object({
            file: z.string().min(1).max(4096).describe("Take to cut the line from: audio or video (its sound is used)."),
            from: z.number().min(0).optional().describe("Start of the line within the take, seconds (from flow_transcribe word times)."),
            to: z.number().min(0).optional().describe("End of the line within the take, seconds."),
            at: z.number().min(0).describe("Where the line starts in the film, seconds."),
            max_seconds: z.number().min(0.2).optional().describe("Longest it may last; a longer line is sped up slightly (at most 1.25x)."),
          })
          .strict(),
      )
      .max(60)
      .optional()
      .describe(
        "A timed voiceover built from separate lines, each placed at its own moment in the film - for example lines cut from several Flow takes in your avatar's voice, each landing on the title it describes. Replaces `voiceover`.",
      ),
    output_name: z.string().max(120).default("final").describe("File name of the film, without .mp4."),
    hold_last_frame: z.boolean().default(true).describe("Freeze the final frame so a longer voiceover is not cut off."),
    trims: z
      .array(
        z
          .object({
            from: z.number().min(0).optional().describe("First second of this clip to keep."),
            to: z.number().min(0).optional().describe("Last second of this clip to keep."),
            volume: z.number().min(0).max(2).optional().describe("This clip's own sound level, 1 = as made (the default, but 0 for a clip made with silent: true). Lower a take whose background noise is louder than the clip before it, so the room does not jump at the cut."),
            fade_in: z.number().min(0).max(2).optional().describe("Seconds to fade this clip's sound in (trimmed edges always get 0.015 s so a cut never clicks)."),
            fade_out: z.number().min(0).max(2).optional().describe("Seconds to fade this clip's sound out."),
            soften_in: z.number().min(0).max(3).optional().describe("For a clip that continues the one before from its last frame: if it starts noticeably sharper than that clip ends (a visible 'skip' at the join), it opens equally soft and sharpens over this many seconds (1 is good). Measured automatically; does nothing when the two already match."),
            saturation: z.number().min(0.5).max(2).optional().describe("Scales this clip's colour (1 = as is). For a clip animated from the last frame of the one before, which can come back paler, so the join shows: measure both sides and match."),
            crop: z
              .object({
                x: z.number().min(0).max(1).optional().describe("Left edge, as a fraction of the width. Default: centred."),
                y: z.number().min(0).max(1).optional().describe("Top edge, as a fraction of the height. Default: centred."),
                w: z.number().min(0.1).max(1).describe("Width kept, as a fraction (0.8 = a 1.25x punch-in)."),
                h: z.number().min(0.1).max(1).optional().describe("Height kept; defaults to w, which keeps the frame's shape."),
              })
              .strict()
              .optional()
              .describe("Punch in on part of this clip, e.g. {x: 0, y: 0, w: 0.78} drops the bottom and right edges to hide something the model put in a corner."),
          })
          .strict()
          .nullable(),
      )
      .max(500)
      .optional()
      .describe("One entry per clip, in play order: the seconds of that clip to keep, e.g. [{from: 0.6}, null, {to: 8.4}] cuts a dead start off clip 1 and an awkward pause off the end of clip 3 (null keeps a clip whole). The same clip may be listed twice with two windows to cut a repeated or fluffed line out of its middle. Use flow_transcribe's word times to find the cut points, and never cut inside a stray sound at the start of a take."),
    end_card: z
      .object({
        text: z.string().min(1).max(120).describe("The words, e.g. 'Link in bio' or 'Desk lamp · link below'. A line break starts a new line."),
        seconds: z.number().min(1).max(10).optional().describe("How long it shows. Default 2.5."),
      })
      .strict()
      .optional()
      .describe("A closing card: big centred words over the film's own last frame, blurred and darkened. Free, made on this computer."),
    inserts: z
      .array(
        z
          .object({
            clip: z.string().min(1).max(4096).describe("Absolute path of the cutaway clip, e.g. a product close-up."),
            over: z.number().int().min(1).describe("Which clip it covers, counting from 1 in play order."),
            at: z.number().min(0).describe("Where it starts, in seconds into that clip's kept part (after its trim)."),
            seconds: z.number().min(0.2).optional().describe("How long it shows. Default: as long as the cutaway lasts, or to the end of the covered clip."),
            from: z.number().min(0).optional().describe("Start inside the cutaway clip. Default 0."),
            volume: z.number().min(0).max(1).optional().describe("The cutaway's own sound under the covered clip's sound. Default 0.3."),
            crop: z
              .object({ x: z.number().min(0).max(1).optional(), y: z.number().min(0).max(1).optional(), w: z.number().min(0.1).max(1), h: z.number().min(0.1).max(1).optional() })
              .strict()
              .optional()
              .describe("Crop the cutaway like a clip's `trims` crop (fractions), e.g. to take a vertical picture out of a 16:9 export."),
          })
          .strict(),
      )
      .max(200)
      .optional()
      .describe("B-roll cutaways: show another clip's picture over part of a clip while that clip's own sound keeps playing - the person keeps talking over the product shot and the picture cuts back to them mid-take, in sync and at the same loudness. Better than voice_lines when the line comes from one of the film's own clips."),
    size: z
      .string()
      .regex(/^\d{2,4}x\d{2,4}$/)
      .optional()
      .describe("Film size as WIDTHxHEIGHT, e.g. '1080x1920' for a phone-ready vertical master. Default: the biggest clip, after any crop."),
    loudness: z
      .number()
      .min(-30)
      .max(-9)
      .optional()
      .describe("Level the finished film's sound to this loudness in LUFS. Flow's takes come out near -24, which is quiet on a phone; social video sits around -14."),
    remove_watermark: z
      .boolean()
      .optional()
      .describe("Paint out the sparkle mark Google's video models put in the bottom-right corner, found automatically and filled from the pixels around it (no crop). The invisible SynthID mark stays, and platforms still expect an AI-content label."),
    watermark_margin: z.number().min(0).max(40).optional().describe("With remove_watermark: grow the mask by this many pixels and make it a diamond. Use about 10 after a long Extend chain, where the mark has been redrawn thicker. Look at the corner afterwards."),
  },
  transcribe: {
    video: z.string().min(1).max(4096).describe("Absolute path of a video or audio file on this computer."),
    language: z.string().max(32).default("auto").describe("Spoken language code (en, es, tr, ja...) or auto. Pass it whenever you know it."),
    words: z.boolean().default(true).describe("Include every word with its start and end time in seconds."),
  },
  caption_preview: captionFields,
  vertical_preview: { ...verticalFields, at: z.number().min(0).optional().describe("Second of the film to show.") },
  vertical: {
    ...verticalFields,
    project: z.string().max(200).optional().describe("Films folder to save into. Default: the video's own folder when it is already in the films folder, otherwise 'Vertical'."),
  },
  presenter: {
    project: z.string().min(1).max(200).describe("Films folder to save into."),
    presenter: z.string().min(1).max(4096).describe("Absolute path of the talking recording (an avatar video, say). Its sound plays throughout."),
    segments: z
      .array(
        z
          .object({
            from: z.number().min(0).describe("Start in the recording, in seconds."),
            to: z.number().min(0).describe("End in the recording, in seconds."),
            layout: z.enum(["full", "corner"]).describe("full: the presenter fills the frame. corner: a circle in the corner over `background`."),
            zoom: z
              .object({ from: z.number().min(1).max(3).optional(), to: z.number().min(1).max(3).optional(), x: z.number().min(0).max(1).optional(), y: z.number().min(0).max(1).optional() })
              .strict()
              .optional()
              .describe("Full layout only. A slow move from `from` to `to`, where 1 is the whole frame; x and y are the point to zoom toward, as fractions of the frame (default 0.5, 0.45)."),
            background: z
              .object({
                clip: z.string().min(1).max(4096).describe("Absolute path of the clip behind the presenter."),
                from: z.number().min(0).optional().describe("Second of that clip to start at."),
                retime: z.array(z.object({ from: z.number().min(0), to: z.number().min(0), speed: z.number().min(0.1).max(8) }).strict()).max(100).optional().describe("Parts of the clip to play faster or slower, so its action lands on the presenter's words. Times are in the original clip; `from` above is measured after this."),
              })
              .strict()
              .optional()
              .describe("Corner layout only: the clip behind the presenter, and where in it to start."),
            shrink: z.number().min(0.1).max(3).optional().describe("Corner layout only: animate from full frame into the circle over this many seconds at the start of the stretch."),
          })
          .strict(),
      )
      .min(1)
      .max(500)
      .describe("The film in order. Each stretch is cut in as listed."),
    corner: z
      .object({
        position: z.enum(["bottom-right", "bottom-left", "top-right", "top-left"]).optional().describe("Corner for the circle. Default bottom-right."),
        size: z.number().min(0.15).max(0.7).optional().describe("Circle diameter as a fraction of the frame's height. Default 0.36: readable on a phone."),
        face: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().min(0.1).max(1) }).strict().optional().describe("The square of the recording to show in the circle: centre x, centre y, width, as fractions of the recording."),
        margin: z.number().min(0).max(0.2).optional().describe("Gap to the frame's edges, as a fraction of its height. Default 0.045."),
        ring_color: z
          .string()
          .regex(/^(#|0x)?[0-9A-Za-z]{1,24}(@[0-9.]{1,5})?$/)
          .optional()
          .describe("Colour of the ring around the circle: a name such as 'white' (the default) or #RRGGBB."),
      })
      .strict()
      .optional()
      .describe("How the corner circle looks, for stretches with layout 'corner'."),
    size: z.string().regex(/^\d{2,4}x\d{2,4}$/).optional().describe("Film size. Default 1920x1080, or 1080x1920 when the recording is upright."),
    output_name: z.string().max(120).optional().describe("File name of the film, without .mp4."),
  },
  remotion: {
    project: z.string().min(1).max(200).describe("Films folder the clips are in."),
    name: z.string().min(1).max(120).optional().describe("Name of the Remotion composition. Default: the project name."),
    remotion_dir: z.string().min(1).max(4096).optional().describe("Absolute path of the Remotion project (the folder with its package.json). Remembered after the first call."),
    clips: z
      .array(z.object({ file: z.string().min(1).max(4096).describe("Absolute path."), from: z.number().min(0).optional(), to: z.number().min(0).optional() }).strict())
      .max(500)
      .optional()
      .describe("Clips in play order, each with the seconds to keep. Default: the project's scene-NN, clip-NN and edit-NN files, whole."),
    lines: z
      .array(z.object({ file: z.string().min(1).max(4096).describe("Absolute path of this line's recording, e.g. from flow_narrate."), text: z.string().min(1).max(3000).describe("The exact words, for the subtitle."), at: z.number().min(0).optional().describe("Second it starts in the film. Default: 0.3 s after the line before.") }).strict())
      .max(500)
      .optional()
      .describe("Voice-over, one recording per line, so each line is timed to its shot."),
    music: z.string().min(1).max(4096).optional().describe("Absolute path of a music track, looped under the whole film."),
    music_volume: z.number().min(0).max(1).optional().describe("Default 0.15."),
    clip_volume: z.number().min(0).max(1).optional().describe("The clips' own sound. Default 0.25 under a voice-over, otherwise 1."),
    subtitles: z.boolean().optional().describe("Show each voice line's words. Default true when there are lines."),
    fps: z.number().int().min(12).max(60).optional().describe("Default: the first clip's own rate, which avoids judder."),
    size: z.string().regex(/^\d{2,4}x\d{2,4}$/).optional().describe("Default 1920x1080, 1080x1920 or 1080x1080, after the first clip's shape."),
  },
  captions: {
    ...captionFields,
    project: z.string().max(200).optional().describe("Films folder to save into. Default: the video's own folder when it is already in the films folder, otherwise 'Captions'."),
  },
  caption_setup: {},
  agent: {
    project: z.string().min(1).max(200).describe("Folder name for the downloaded images."),
    scenes: z.array(z.string().min(1).max(8000)).min(1).max(50).describe("One image description per scene, in order."),
    aspect_ratio: z.enum(IMAGE_ASPECTS).default("16:9").describe("Any of Flow's 14 image shapes: 21:9, 16:9, 4:3, 3:2, 5:4, 4:1, 8:1, 9:16, 3:4, 2:3, 4:5, 1:4, 1:8, 1:1."),
    model: z.string().min(1).max(100).optional().describe("Image model as Flow names it, e.g. 'Nano Banana 2.1' or 'Nano Banana 3' (emoji optional). Default: smart tiering (Nano Banana 2.1 for batches unless quality: 'hero' is set), with automatic fallback to Nano Banana 2.1 if Nano Banana 3 hits its daily limit."),
    quality: z.enum(["draft", "hero"]).optional().describe("Image tier when `model` is omitted: 'draft' (default for agent batches) uses Nano Banana 2.1; 'hero' uses Nano Banana 3."),
    ...imageDetail,
    download_quality: z.enum(["original", "upscaled"]).optional().describe("'upscaled' fetches 1080p video / 2K images: free, slower. Default original."),
    references: z
      .array(
        z
          .object({
            image: z.string().min(1).max(4096).describe("Absolute image path, or 'asset:<title>' for an image or character already in the Flow project."),
            name: z.string().min(1).max(40).describe("Short name the scenes use for it, e.g. 'Ines' or 'the station'."),
          })
          .strict(),
      )
      .max(10)
      .optional()
      .describe(
        "Reference images for the whole batch (characters, places, objects), attached once in the agent's composer like the + button does, so every scene stays on-model. Pair with scene_references to say which scenes use which.",
      ),
    scene_references: z
      .array(z.array(z.string().max(40)).max(10))
      .max(50)
      .optional()
      .describe("One list per scene, in scene order: the reference names that scene uses (empty list for none). Without it the agent decides which references fit each scene."),
  },
  voices: {},
  narrate: {
    project: z.string().min(1).max(200).describe("Folder for the narration audio."),
    engine: z
      .enum(["kokoro", "gemini"])
      .default("kokoro")
      .describe(
        "'kokoro' (the default) is Kokoro, a free voice that runs on this computer: no key, no quota, any length; the first take downloads its model once (326 MB). 'gemini' uses Google AI Studio's text-to-speech - the same voices Flow has, free on the AI Studio tier but with a daily limit, needs a key in ~/.higgsflow-mcp/gemini-key; when that limit is used up the take is recorded with Kokoro instead and the result says so.",
      ),
    text: z.string().min(1).max(3000).describe("The line to speak. About 2.5 words per second: 25 words fit 10 s, 75 words fit 30 s. Record a whole narration in one take."),
    voice: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .describe("Voice name from flow_voices for the chosen engine. Defaults: am_michael for Kokoro (try af_heart, af_bella, bf_emma), Charon for Google (Aoede, Gacrux...)."),
    speed: z.number().min(0.5).max(2).optional().describe("Kokoro only: speaking speed, 1 = normal. 0.9 is a calmer narrator pace."),
    style: z.string().max(200).optional().describe("Delivery note for the 'gemini' engine, e.g. 'slowly and warmly'. Keep it to a few words: long notes make the model ramble."),
  },
  edit: {
    project: z.string().min(1).max(200).describe("Local folder for the edited clip."),
    asset: z.string().min(1).max(300).describe("Title (or title prefix) of a video already in the Flow project; see flow_assets."),
    prompt: z.string().min(1).max(20_000).describe("What to change, e.g. 'change the time of day to golden hour', 'remove the cup', 'make it snow'."),
    acknowledge_cost: z
      .literal(true)
      .describe("Must be true. Flow shows no quote for edits. Measured: 20 credits for 4 s in September 2026, 9 for 3 s in December. The real cost is reported on the finished job."),
    max_credits: z.number().int().min(0).max(1000).default(25).describe("Safety cap against an estimate, 5 credits a second of the clip (4 s is 20, 10 s is 50). Above it, or with too few credits left, nothing is generated."),
    download_quality: z.enum(["original", "upscaled"]).optional().describe("'upscaled' fetches 1080p video / 2K images: free, slower. Default original."),
  },
  extend: {
    project: z.string().min(1).max(200).describe("Local folder for the extended clip."),
    asset: z.string().min(1).max(300).describe("Title (or title prefix) of a video already in the Flow project; see flow_assets. Flow adds the new seconds to this same clip, so extend it again for a longer shot. The clip is then renamed to match the new file (<project>-extend-NN); its old title still finds it."),
    prompt: z
      .string()
      .min(1)
      .max(20_000)
      .describe("What happens next, as one continuous moment: who does what, any spoken line in quotes at the moment it is said. 'Continue the scene seamlessly for N seconds' and 'keep the same characters, style and lighting' are added unless the prompt already says so."),
    seconds: z.number().int().min(3).max(10).default(8).describe("How many seconds to add, 3 to 10 per extension."),
    silent: z.boolean().optional().describe("true asks Flow for no music, ambient noise or speech in the new part; it is not carried over from the clip."),
    max_credits: z.number().int().min(0).max(1000).default(25).describe("Safety cap: nothing is generated if Flow quotes more than this. 1 credit a second on a 360p clip, 3 on a 720p one: 10 s at 720p is 30, above the default."),
    download_quality: z.enum(["original", "upscaled"]).optional().describe("'upscaled' fetches 1080p video / 2K images: free, slower. Default original."),
  },
  continue_shot: {
    project: z.string().min(1).max(200).describe("Local folder for the new clip."),
    from_asset: z.string().min(1).max(300).describe("Title (or title prefix) of the video to continue from; see flow_assets."),
    prompt: z.string().min(1).max(20_000).describe("What happens in the new clip, written as one continuous shot with one camera move."),
    attach: z
      .array(z.string().min(1).max(200))
      .max(3)
      .optional()
      .describe("Characters or avatars to keep attached, by name, e.g. ['Me'] for your own Flow avatar or ['Pip']. This is the whole point of this tool: the normal composer cannot hold a character and a start frame at the same time."),
    aspect_ratio: z.enum(["16:9", "9:16"]).default("16:9").describe("Shape of the new clip."),
    mode: z
      .enum(["exact", "likeness"])
      .default("exact")
      .describe(
        "'exact' uses Flow's first-frame animation (I2V): the clip begins on the source clip's real last frame, invisible cut, but attached characters are IGNORED - the likeness has to come from the frame itself. 'likeness' uses reference-to-video (R2V): the character stays locked but the opening frame is only approximate. Flow cannot do both; this is a model limit, not a UI one.",
      ),
    acknowledge_cost: z
      .literal(true)
      .describe("Must be true. Agent mode shows no credit quote before it runs; the real cost is reported on the finished job."),
    silent: z.boolean().optional().describe("true asks Flow for no music, ambient noise or speech in the new part; it is not carried over from the clip."),
    max_credits: z.number().int().min(0).max(1000).default(30).describe("Safety cap against an estimate of 30 credits (10 s at 720p). Set lower, or with too few credits left, nothing is generated."),
    download_quality: z.enum(["original", "upscaled"]).optional().describe("'upscaled' fetches 1080p video / 2K images: free, slower. Default original."),
    force: z
      .boolean()
      .optional()
      .describe("Skip the guard that refuses to run when Flow already holds a fresh-looking continuation of this clip. Only pass it when you have checked the grid and genuinely want another paid take."),
  },
  trash: { name: z.string().min(1).max(300).describe("Exact title of the item to move to Flow's Trash, as listed by flow_assets. For an image that shares its title, the id flow_assets shows.") },
  set_key: { key: z.string().min(1).max(200) },
  discard: { path: z.string().min(1).max(4096).describe("A saved film, still, narration or whole project folder inside the films folder, to move to this computer's bin (Mac Trash, Windows Recycle Bin).") },
  outputs: {},
  characters: {},
  character_edit: {
    name: z.string().min(1).max(200).describe("Character to change, as listed by flow_characters."),
    change: z
      .string()
      .min(1)
      .max(600)
      .optional()
      .describe(
        "What to change about the look, e.g. 'make his coat red, keep everything else the same'. Leave it out to only save the character's current portrait (after a change made by hand in Flow, or one whose portrait never arrived).",
      ),
    look: z
      .string()
      .min(1)
      .max(1500)
      .optional()
      .describe(
        "The character's whole description AFTER the change, e.g. the old one with 'navy coat' swapped for 'red coat'. Scenes quote it word for word to hold the design, so a stale colour in it fights the new portrait. Without it, the change is added to the end of the old description.",
      ),
    model: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .describe("Optional image model override when redrawing (e.g. 'Nano Banana 2.1'). Defaults to Nano Banana 3 with automatic fallback to 2.1 on daily limit."),
  },
  new_project: {
    title: z.string().max(80).optional().describe("Name for the new project, e.g. 'Desk lamp UGC ad'. Default: Flow's own date-and-time name."),
  },
  character: {
    name: z.string().min(1).max(60).describe("Character name; scenes then reference it as 'asset:<name>' in reference_images."),
    describe: z
      .string()
      .max(1200)
      .optional()
      .describe("What the character looks like. Flow draws the portrait first (free image), then builds the character from it. Use this or `image`."),
    image: z
      .string()
      .min(1)
      .max(4096)
      .optional()
      .describe("Existing picture instead of `describe`: absolute path, or 'asset:<title>' of an image already in the Flow project."),
    aspect_ratio: z.enum(["3:4", "1:1", "9:16", "16:9", "4:3"]).optional().describe("Frame for the drawn portrait when using `describe`. Default 3:4."),
    model: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .describe("Optional image model when using `describe` (e.g. 'Nano Banana 2.1' or 'Nano Banana 3'). Defaults to Nano Banana 3 with automatic fallback to 2.1 on daily limit."),
    look: z
      .string()
      .max(1200)
      .optional()
      .describe("With `image`: the person in the picture in words (face, hair, clothes). Every scene's character lock quotes it word for word, so describe only what the picture shows. Without it, an older description saved under the same name is dropped."),
    personality: z.string().max(500).optional().describe("How the character acts; Flow uses it when crafting scenes."),
    voice: z.string().max(100).optional().describe("Flow voice name, e.g. 'Charon' (male, informative) or 'Aoede' (female, breezy)."),
  },
  techniques: {
    category: z
      .enum(["camera", "product", "transition", "image", "recipe", "angle", "light", "look"])
      .optional()
      .describe("Read the full phrases of this category. Left out: ids, categories and names only."),
  },
  crop_photo: {
    image: z.string().min(1).max(4096).describe("Absolute path of the photo (.jpg, .png, .webp). It is left as it is."),
    turn: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).optional().describe("Degrees clockwise, so that the print on the product reads upright. Default 0."),
    left: z.number().min(0).max(0.95).optional().describe("Left edge of the box to keep, as a fraction (0 to 1) of the width of the picture AFTER the turn. Default 0."),
    top: z.number().min(0).max(0.95).optional().describe("Top edge, as a fraction of the height after the turn. Default 0."),
    width: z.number().min(0.05).max(1).optional().describe("Width of the box as a fraction. Default: to the right edge."),
    height: z.number().min(0.05).max(1).optional().describe("Height of the box as a fraction. Default: to the bottom edge."),
  },
  frame_photos: {
    images: z.array(z.string().min(1).max(4096)).min(1).max(40).describe("Absolute paths of finished product pictures on a plain backdrop, one per angle. Give the whole set in one call. They are left as they are."),
    size: z.number().int().min(500).max(4000).optional().describe("Width and height of the square result in pixels. Default 2000."),
    fill: z.number().min(0.4).max(0.95).optional().describe("How much of the square the longer side of the product fills. Default 0.82; more when a picture on a grey or coloured backdrop has less empty space than that, up to 0.92."),
  },
  contact_sheet: {
    video: z.string().min(1).max(4096).describe("Absolute path of a local video clip (.mp4, .mov, .webm) to inspect."),
    start_seconds: z.number().min(0).optional().describe("Where to start sampling, seconds. Default 0."),
    seconds: z.number().min(0.2).max(600).optional().describe("How many seconds to sample. Default: fills the grid (3 s at 8 fps on 6x4)."),
    fps: z.number().min(0.1).max(24).optional().describe("Frames per second to sample. Default 8. Below 1 looks over a whole film: 0.5 is one picture every 2 s."),
    columns: z.number().int().min(1).max(10).optional().describe("Grid columns. Default 6."),
    rows: z.number().int().min(1).max(10).optional().describe("Grid rows. Default 4."),
    tile_width: z.number().int().min(120).max(640).optional().describe("Width of each thumbnail in pixels. Default 320."),
    output: z.string().min(1).max(4096).optional().describe("Optional output JPEG path. Default: <video>-sheet.jpg next to the clip."),
  },
};

export const schemas = Object.fromEntries(Object.entries(shapes).map(([k, v]) => [k, z.object(v).strict()])) as {
  [K in keyof typeof shapes]: z.ZodObject<(typeof shapes)[K]>;
};

type Args<K extends keyof typeof shapes> = z.infer<z.ZodObject<(typeof shapes)[K]>>;

// How often flow_wait looks at the in-memory queue. Nothing here touches Flow, so this is not pacing.
const WAIT_POLL_MS = 250;

const SILENT = " Silent video: no audio, no background music, no sound effects, no dialogue.";

export const jobView = ({ id, status, params, files, attempts, credits, quoted_credits, progress, note, error, failed_scenes }: Job) => ({
  id,
  status,
  project: params.output_dir,
  scene: params.file_stem,
  prompt: params.prompt,
  attempts,
  credits,
  ...(quoted_credits !== undefined ? { quoted_credits } : {}),
  progress,
  files,
  note,
  error,
  failed_scenes,
});

// One implementation runs in whichever process owns the Flow tab; the other process talks to it over HTTP (remote.ts).
export interface Core {
  status(a: Args<"status">): Promise<unknown>;
  generate(a: Args<"generate">): Promise<unknown>;
  wait(a: Args<"wait">): Promise<unknown>;
  cancel(a: Args<"cancel">): Promise<unknown>;
  retry(a: Args<"retry">): Promise<unknown>;
  clear_jobs(a: Args<"clear_jobs">): Promise<unknown>;
  assets(a: Args<"assets">): Promise<unknown>;
  download(a: Args<"download">): Promise<unknown>;
  assemble(a: Args<"assemble">): Promise<unknown>;
  techniques(a: Args<"techniques">): Promise<unknown>;
  voices(): Promise<unknown>;
  narrate(a: Args<"narrate">): Promise<unknown>;
  new_project(a: Args<"new_project">): Promise<unknown>;
  character(a: Args<"character">): Promise<unknown>;
  characters(): Promise<unknown>;
  character_edit(a: Args<"character_edit">): Promise<unknown>;
  edit(a: Args<"edit">): Promise<unknown>;
  extend(a: Args<"extend">): Promise<unknown>;
  trash(a: Args<"trash">): Promise<unknown>;
  discard(a: Args<"discard">): Promise<unknown>;
  set_key(a: Args<"set_key">): Promise<unknown>;
  continue_shot(a: Args<"continue_shot">): Promise<unknown>;
  agent(a: Args<"agent">): Promise<unknown>;
  outputs(): Promise<unknown>;
  transcribe(a: Args<"transcribe">): Promise<unknown>;
  caption_preview(a: Args<"caption_preview">): Promise<unknown>;
  captions(a: Args<"captions">): Promise<unknown>;
  vertical_preview(a: Args<"vertical_preview">): Promise<unknown>;
  vertical(a: Args<"vertical">): Promise<unknown>;
  presenter(a: Args<"presenter">): Promise<unknown>;
  remotion(a: Args<"remotion">): Promise<unknown>;
  caption_setup(): Promise<unknown>;
  contact_sheet(a: Args<"contact_sheet">): Promise<unknown>;
  crop_photo(a: Args<"crop_photo">): Promise<unknown>;
  frame_photos(a: Args<"frame_photos">): Promise<unknown>;
}

// Flow's own voices: still offered when giving a character a voice, but narration no longer goes through Flow.
export const VOICES = [
  { name: "Achernar", description: "female, soft, high pitch" },
  { name: "Achird", description: "male, friendly, mid pitch" },
  { name: "Algenib", description: "male, gravelly, low pitch" },
  { name: "Algieba", description: "male, easy-going, mid-low pitch" },
  { name: "Alnilam", description: "male, firm, mid-low pitch" },
  { name: "Aoede", description: "female, breezy, mid pitch" },
  { name: "Autonoe", description: "female, bright, mid pitch" },
  { name: "Callirrhoe", description: "female, easy-going, mid pitch" },
  { name: "Charon", description: "male, informative, lower pitch" },
  { name: "Despina", description: "female, smooth, mid pitch" },
  { name: "Enceladus", description: "male, breathy, lower pitch" },
  { name: "Erinome", description: "female, clear, mid pitch" },
  { name: "Fenrir", description: "male, excitable, younger pitch" },
  { name: "Gacrux", description: "female, mature, mid pitch" },
  { name: "Iapetus", description: "male, clear, mid-low pitch" },
];

const defaultDriver = {
  runJob,
  listAssets,
  listCollection,
  downloadAsset,
  downloadCollection,
  trashAsset,
  createProject,
  createCharacter,
  editCharacter,
  listCharacters,
  getFlowState,
  openProject,
};
export type FlowDriver = typeof defaultDriver;

export class LocalCore implements Core {
  private driver: FlowDriver;
  private windowTail: Promise<void> = Promise.resolve();
  private windowUsers = 0;

  constructor(driver: Partial<FlowDriver> = {}) {
    this.driver = { ...defaultDriver, ...driver };
  }

  // One caller at a time may drive the Flow Chrome window (first come, first served). Never nest calls to this.
  private async withWindow<T>(fn: () => Promise<T>): Promise<T> {
    this.windowUsers++;
    const prev = this.windowTail;
    let release!: () => void;
    this.windowTail = new Promise<void>((r) => (release = r));
    try {
      await prev;
      return await fn();
    } finally {
      this.windowUsers--;
      release();
    }
  }

  private enqueue(params: SceneParams, project?: string): Job {
    return this.queue.add(params, project ?? this.driver.openProject());
  }

  private queue: JobQueue = new JobQueue(async (job) => {
    const { chain_from, reference_from } = job.params;
    if (reference_from) {
      const still = this.queue.get(reference_from)?.files.find((f) => /\.(jpe?g|png|webp)$/i.test(f));
      if (!still) throw new Error(`reference_previous: the previous scene (${reference_from}) produced no image.`);
      job.params.reference_images = [still, ...(job.params.reference_images ?? []).filter((f) => f !== still)].slice(0, 3);
    }
    // A clip given as the first frame means "carry on from where it ends", so a clip made in an earlier call can be
    // continued after the user has looked at it.
    const ff = job.params.first_frame;
    if (ff && !ff.startsWith("asset:") && /\.(mp4|webm|mov)$/i.test(ff))
      job.params.first_frame = job.params.first_frame_at !== undefined ? await extractFrameAt(ff, job.params.first_frame_at) : await extractLastFrame(ff);
    // And a clip given as the last frame means "end where it begins": with both, a middle clip can be redone without
    // touching the clips on either side.
    const lf = job.params.last_frame;
    if (lf && !lf.startsWith("asset:") && /\.(mp4|webm|mov)$/i.test(lf)) job.params.last_frame = await extractFirstFrame(lf);
    if (chain_from) {
      const clip = this.queue.get(chain_from)?.files.find((f) => /\.(mp4|webm|mov)$/i.test(f));
      if (!clip) throw new Error(`chain_previous: the previous scene (${chain_from}) produced no video, so this scene was skipped.`);
      job.params.first_frame = await extractLastFrame(clip);
    }
    return this.withWindow(() => this.driver.runJob(job));
  });

  // Called once this process owns Flow: from here on the job list is on disk.
  keepJobs(port?: number): Promise<void> {
    return this.queue.keepIn(join(HOME_DIR, "jobs.json"), port);
  }

  async status({ detailed }: Args<"status">) {
    // Never wait for the Flow window: take it only when completely free so `detailed` cannot collide with a job or tool
    // starting right after the check.
    const flow =
      detailed && !this.windowUsers && !this.queue.busy
        ? await this.withWindow(() => this.driver.getFlowState(true))
        : await this.driver.getFlowState(false);
    return { flow, pacing: this.queue.pausedReason, image_usage: getImageUsage(), output_root: OUTPUT_ROOT, jobs: this.queue.list().map(jobView) };
  }

  async generate({ project, scenes }: Args<"generate">) {
    const invalid = scenes.findIndex((s, i) => s.chain_previous && (i === 0 || s.first_frame || s.type === "image"));
    if (invalid >= 0) {
      throw new Error(`Scene ${invalid + 1}: chain_previous needs a preceding video scene in the same call and cannot be combined with first_frame.`);
    }
    const noPrev = scenes.findIndex((s, i) => s.reference_previous && i === 0);
    if (noPrev >= 0) throw new Error("Scene 1 has no previous scene to reference.");
    const wideVideo = scenes.findIndex((s) => s.type !== "image" && s.aspect_ratio && s.aspect_ratio !== "16:9" && s.aspect_ratio !== "9:16");
    if (wideVideo >= 0) throw new Error(`Scene ${wideVideo + 1}: video comes only in 16:9 or 9:16; ${scenes[wideVideo].aspect_ratio} is for images.`);
    const notImage = scenes.findIndex((s) => s.type !== "image" && (s.image_resolution || s.thinking));
    if (notImage >= 0) throw new Error(`Scene ${notImage + 1}: image_resolution and thinking are for images. A video has \`resolution\`.`);
    const onlyNew = scenes.findIndex(
      (s) => s.type === "image" && s.aspect_ratio && !CLASSIC_ASPECTS.includes(s.aspect_ratio) && s.model && /\bpro\b|\blite\b/i.test(s.model),
    );
    if (onlyNew >= 0) {
      throw new Error(`Scene ${onlyNew + 1}: ${scenes[onlyNew].aspect_ratio} images come only from Nano Banana 3 (the default: leave model out) or 2.1. ${scenes[onlyNew].model} makes 16:9, 9:16, 4:3, 3:4 and 1:1.`);
    }
    const resolvedTechs = scenes.map((s) => resolveTechniques({ technique: s.technique, techniques: s.techniques, angle: s.angle, light: s.light, look: s.look }));

    const output_dir = projectDir(project);
    // Continue numbering after whatever is already on disk or queued, so reruns never overwrite earlier scenes.
    const offset = this.highestNumber(output_dir, "scene");
    const jobs: Job[] = [];
    for (const [i, { chain_previous, reference_previous, technique, techniques, angle, light, look, cinema, silent, outfit, on_screen_text, quality, ...scene }] of scenes.entries()) {
      const { ids: techIds, phrase: techPhrase } = resolvedTechs[i];
      const optics = cinemaPhrase(cinema);
      const silence = scene.type !== "image" && silent ? SILENT : "";
      const phrase = [techPhrase, optics].filter(Boolean).join(" ");
      const resolvedImage = scene.type === "image" ? resolveImageModel({ model: scene.model, quality: scene.image_resolution === "2k" ? "hero" : quality, techniques: techIds }) : undefined;
      if (resolvedImage) scene.model = resolvedImage.model;
      // A referenced character must come out identical, not merely similar, so the scene says so explicitly. The
      // wording stays medium-neutral: the same lock has to serve a flat cartoon character and a photoreal avatar.
      const cast = (scene.reference_images ?? [])
        .filter((r) => r.startsWith("asset:"))
        .map((r) => r.slice(6).trim())
        .filter((n) => characterLook(n) !== undefined || /^[\w .'-]{1,60}$/.test(n));
      // With an outfit the lock still pins face, hair and build, but the clothes come from the scene: otherwise the
      // saved look (Skye's denim shirt) fights a costume the prompt asks for.
      const lock = cast.length
        ? ` CHARACTER LOCK — ${cast.join(" and ")} must match the reference image exactly, as if copying it: same head shape and size, same face, same eyes, same hair, same skin, same build and proportions,${outfit ? "" : " same clothing items in the same colours,"} same hands, and the same rendering style and level of realism as the reference. Never redesign, ${outfit ? "" : "restyle, "}re-proportion, re-age or re-colour them${outfit ? "" : ", and never swap an item for a similar one"}.${cast
            .map((n) => (characterLook(n) ? ` ${n} is exactly: ${characterLook(n)}.` : ""))
            .join("")}${outfit ? ` WARDROBE IN THIS SCENE: ${outfit.trim().replace(/\.$/, "")}. This replaces any clothing in the reference image or the description above, and stays identical for the whole scene.` : ""}`
        : "";
      // Omni burns its own subtitles into talking clips now and then, garbled ("thyel", "voch"), even when the prompt
      // says "no captions" near the end (protein soda clip 1, 15 credits). Every video therefore opens AND closes on it,
      // unless the scene really wants words in the picture. Captions are added afterwards by flow_captions.
      const noText = scene.type !== "image" && !on_screen_text;
      const textFirst = noText ? "NO SUBTITLES, NO CAPTIONS, NO TEXT OF ANY KIND ON SCREEN. " : "";
      const textLast = noText
        ? " NO TEXT ON SCREEN: never add subtitles, captions, titles, speech transcripts, words or letters anywhere in the picture, at any moment; any speech is heard only, never written."
        : "";
      const inherit = reference_previous
        ? " Match the previous image exactly for the subject's appearance, colour palette, lighting and rendering style; this is the same scene a moment later."
        : "";
      const job = this.enqueue({
        ...scene,
        ...(silence ? { silent: true } : {}),
        prompt: `${textFirst}${scene.prompt.trim().replace(/\.?$/, ".")}${phrase ? ` ${phrase}` : ""}${silence}${lock}${inherit}${textLast}`,
        chain_from: chain_previous ? jobs[i - 1].id : undefined,
        reference_from: reference_previous ? jobs[i - 1].id : undefined,
        output_dir,
        file_stem: `scene-${String(offset + i + 1).padStart(2, "0")}`,
      });
      const drawn = scene.type === "image" ? (scene.reference_images ?? []).filter(drawnByFlow) : [];
      const copied = drawn.length
        ? `${drawn.map((f) => basename(f)).join(", ")} ${drawn.length > 1 ? "were" : "was"} drawn by Flow, and its mistakes are copied into this image. Fine for a drawn character; for a real product give only the user's own photos, cut with flow_crop_photo.`
        : "";
      const note = [resolvedImage?.note, copied].filter(Boolean).join(" · ");
      if (note) job.note = note;
      jobs.push(job);
    }
    return { output_dir, jobs: jobs.map(jobView) };
  }

  async wait({ job_ids, timeout_seconds }: Args<"wait">) {
    const found = () =>
      job_ids
        ? job_ids.map((id) => this.queue.get(id)).filter((j): j is Job => Boolean(j))
        : this.queue.list().filter((j) => !j.restored || j.status === "queued" || j.status === "running");
    // The queue lives in this process, so looking costs nothing: look often, and never sleep past the deadline. A fixed
    // 3 s nap answered up to 3 s after the last job had finished, and up to 3 s after the caller's own limit.
    const deadline = Date.now() + timeout_seconds * 1000;
    while (Date.now() < deadline && found().some((j) => j.status === "queued" || j.status === "running")) {
      await new Promise((r) => setTimeout(r, Math.min(WAIT_POLL_MS, Math.max(1, deadline - Date.now()))));
    }
    const jobs = job_ids
      ? job_ids.map((id) => {
          const j = this.queue.get(id);
          return j
            ? jobView(j)
            : {
                id,
                status: "unknown" as const,
                note: "No job with this id is in the queue (it may be a typo, or from a session that closed). Check flow_status and flow_assets before running it again so you do not pay twice.",
              };
        })
      : found().map(jobView);
    return {
      finished: jobs.every((j) => j.status !== "queued" && j.status !== "running" && j.status !== "unknown"),
      pacing: this.queue.pausedReason,
      jobs,
    };
  }

  async cancel({ job_id }: Args<"cancel">) {
    const job = this.queue.cancel(job_id);
    if (!job) throw new Error(`No job with id ${job_id}. Use flow_status to list jobs.`);
    // Only a job that has not started can be cancelled. Handing back a running job's view without a word read as if it
    // had been stopped, while Flow went on making (and charging for) it.
    if (job.status === "running") return { ...jobView(job), note: "Already running, so it was not cancelled: Flow may already be making it. flow_wait gives its result." };
    if (job.status !== "cancelled") return { ...jobView(job), note: `Already ${job.status}, so there was nothing to cancel.` };
    return jobView(job);
  }

  async clear_jobs({ include_failed }: Args<"clear_jobs">) {
    return this.queue.clear(include_failed);
  }

  async retry({ job_ids, max_credits }: Args<"retry">) {
    if (max_credits !== undefined && !job_ids?.length) throw new Error("Name the jobs (job_ids) that max_credits is for, so the cap is not raised for every failed job at once.");
    const currentProject = this.driver.openProject();
    const ids =
      job_ids ??
      this.queue
        .list()
        .filter((j) => !j.restored && (!currentProject || !j.project || j.project === currentProject) && (j.status === "failed" || j.failed_scenes?.length))
        .map((j) => j.id);
    const jobs: Job[] = [];
    for (const id of ids) {
      const job = this.queue.get(id);
      const p = job?.params;
      if (job?.failed_scenes?.length && p?.agent_scenes && job.status === "done") {
        // A batch that finished with some images still failed: make just those again, under their own scene numbers,
        // instead of re-running the whole batch. The list moves to the new job, so it is never retried twice.
        const base = Number(p.file_stem.match(/\d+/)?.[0] ?? 1);
        const numbers = p.agent_numbers ?? p.agent_scenes.map((_, i) => base + i);
        const pick = job.failed_scenes.map((n) => numbers.indexOf(n)).filter((i) => i >= 0);
        // Scene numbers this batch never had (a hand-edited jobs.json) would make an empty job saved as "scene-undefined".
        if (!pick.length) continue;
        job.failed_scenes = undefined;
        jobs.push(
          this.enqueue(
            {
              ...p,
              prompt: `Agent batch: ${pick.length} failed image(s) again`,
              agent_scenes: pick.map((i) => p.agent_scenes![i]),
              agent_numbers: pick.map((i) => numbers[i]),
              agent_scene_refs: p.agent_scene_refs ? pick.map((i) => p.agent_scene_refs![i]) : undefined,
              file_stem: `scene-${String(numbers[pick[0]]).padStart(2, "0")}`,
            },
            job.project,
          ),
        );
        continue;
      }
      // Only a failed or cancelled job goes back in line. A running or finished one used to be listed as retried too,
      // as if another take had been queued.
      const was = job?.status;
      const again = this.queue.retry(id, max_credits);
      if (again && (was === "failed" || was === "cancelled")) jobs.push(again);
    }
    if (!jobs.length) {
      const named = (job_ids ?? []).map((id) => `${id} (${this.queue.get(id)?.status ?? "unknown"})`);
      throw new Error(
        named.length
          ? `Nothing to retry: only a failed or cancelled job, or a batch with failed images, can be retried. Asked for ${named.join(", ")}.`
          : "Nothing to retry: no failed jobs, and no batch with failed images. A job from before a restart is retried only by its own id (see flow_status).",
      );
    }
    return { jobs: jobs.map(jobView) };
  }

  async assets({ kind, collection }: Args<"assets">) {
    return this.withWindow(async () => {
      if (collection) return (await this.driver.listCollection(collection)).filter((a) => !kind || a.kind === kind);
      const all = await this.driver.listAssets();
      // Flow reuses titles, so an image that shares one also shows its id; flow_download takes that id as the name.
      const shared = (a: { name: string }) => all.filter((b) => b.name === a.name).length > 1;
      return all.filter((a) => !kind || a.kind === kind).map((a) => ({ name: a.name, kind: a.kind, ...(a.id && shared(a) ? { id: a.id } : {}) }));
    });
  }

  async download({ project, assets, quality, collection }: Args<"download">) {
    if (!assets.length && !collection) throw new Error("Name the assets to download, or a collection.");
    return this.withWindow(async () => {
      const dir = projectDir(project);
      mkdirSync(dir, { recursive: true });
      const { files, note } = collection ? await this.driver.downloadCollection(collection, dir) : { files: [] as string[], note: undefined };
      // Numbering from 1 every call overwrote clips fetched earlier - it destroyed a finished shot once. Carry on from
      // the highest clip-NN / image-NN already on disk instead, naming downloaded images `image-NN` rather than `clip-NN`.
      let nextClip = Math.max(0, ...readdirSync(dir).map((f) => Number(f.match(/^clip-(\d+)/)?.[1] ?? 0))) + 1;
      let nextImage = Math.max(0, ...readdirSync(dir).map((f) => Number(f.match(/^image-(\d+)/)?.[1] ?? 0))) + 1;
      for (const name of assets) {
        try {
          const got = await this.driver.downloadAsset(name, join(dir, `clip-${String(nextClip).padStart(2, "0")}`), quality);
          for (const f of got) {
            if (/\.(jpe?g|png|webp)$/i.test(f) && existsSync(f)) {
              files.push(keepTake(f, join(dir, `image-${String(nextImage++).padStart(2, "0")}${extname(f)}`)));
            } else {
              nextClip++;
              files.push(f);
            }
          }
        } catch (err) {
          throw new Error(`${err instanceof Error ? err.message : err} (downloaded so far: ${files.length})`);
        }
      }
      return { dir, files, note };
    });
  }

  assemble = assembleHere;
  transcribe = transcribeHere;
  caption_preview = captionPreviewHere;
  captions = captionsHere;
  presenter = presenterHere;
  vertical_preview = previewVertical;
  vertical = verticalHere;
  remotion = remotionHere;
  caption_setup = captionSetupHere;
  contact_sheet = contactSheetHere;
  crop_photo = cropPhotoHere;
  frame_photos = framePhotosHere;

  // Everything already downloaded, newest project first, so the panel can show past work after a restart.
  async outputs() {
    if (!existsSync(OUTPUT_ROOT)) return { root: OUTPUT_ROOT, projects: [] };
    const media = /\.(mp4|webm|mov|gif|jpe?g|png|webp|m4a|mp3|wav|aiff?)$/i;
    const projects = readdirSync(OUTPUT_ROOT, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => {
        const dir = join(OUTPUT_ROOT, d.name);
        // One folder that cannot be read, or a file that is moved away (a take being renamed) or is a broken link, must
        // not empty the whole list: it is left out instead.
        const mtime = (f: string) => {
          try {
            return statSync(join(dir, f)).mtimeMs;
          } catch {
            return undefined;
          }
        };
        let names: string[] = [];
        try {
          names = readdirSync(dir);
        } catch {
          // unreadable folder: shown as empty, so it drops out below
        }
        const files = names
          .filter((f) => media.test(f) && !f.endsWith("-lastframe.jpg") && !isContactSheet(f))
          .map((f) => ({ name: f, path: join(dir, f), kind: /\.(mp4|webm|mov)$/i.test(f) ? "video" : /\.(m4a|mp3|wav|aiff?)$/i.test(f) ? "audio" : "image", mtime: mtime(f) }))
          .filter((f): f is typeof f & { mtime: number } => f.mtime !== undefined)
          .sort((a, b) => a.name.localeCompare(b.name));
        return { name: d.name, dir, files, mtime: Math.max(0, ...files.map((f) => f.mtime)) };
      })
      .filter((p) => p.files.length)
      .sort((a, b) => b.mtime - a.mtime);
    return { root: OUTPUT_ROOT, projects };
  }

  private highestNumber(output_dir: string, prefix: string): number {
    const re = new RegExp(`^${prefix}-(\\d+)`);
    const onDisk = existsSync(output_dir) ? readdirSync(output_dir).map((f) => Number(f.match(re)?.[1] ?? 0)) : [];
    const queued = this.queue
      .list()
      .filter((j) => j.params.output_dir === output_dir)
      .flatMap((j) => {
        const match = j.params.file_stem.match(re);
        if (!match) return [];
        const first = Number(match[1]);
        if (j.params.agent_numbers?.length) return j.params.agent_numbers;
        if (j.params.agent_scenes?.length) return j.params.agent_scenes.map((_, i) => first + i);
        return [first];
      });
    return Math.max(0, ...onDisk, ...queued);
  }

  private nextStem(output_dir: string, prefix: string): string {
    return `${prefix}-${String(this.highestNumber(output_dir, prefix) + 1).padStart(2, "0")}`;
  }

  async agent({ project, scenes, aspect_ratio, model, quality, image_resolution, thinking, download_quality, references, scene_references }: Args<"agent">) {
    const output_dir = projectDir(project);
    if (scene_references && scene_references.length !== scenes.length) {
      throw new Error(`scene_references has ${scene_references.length} entries for ${scenes.length} scenes; give one list per scene (empty for none).`);
    }
    const known = new Set((references ?? []).map((r) => r.name.toLowerCase()));
    const unknown = [...new Set((scene_references ?? []).flat().filter((n) => !known.has(n.toLowerCase())))];
    if (unknown.length) throw new Error(`scene_references names ${unknown.map((n) => `"${n}"`).join(", ")}, which is not in references.`);
    for (const r of references ?? []) {
      if (!r.image.startsWith("asset:") && !existsSync(r.image)) throw new Error(`Reference image not found: ${r.image}`);
    }
    const resolved = resolveImageModel({ model, quality: image_resolution === "2k" ? "hero" : quality, isAgentBatch: true });
    const job = this.enqueue({
      agent_refs: references?.length ? references : undefined,
      agent_scene_refs: references?.length ? scene_references : undefined,
      prompt: `Agent batch: ${scenes.length} images`,
      type: "image",
      model: resolved.model,
      max_credits: 0,
      aspect_ratio,
      image_resolution,
      thinking,
      download_quality,
      agent_scenes: scenes,
      output_dir,
      file_stem: this.nextStem(output_dir, "scene"),
    });
    if (resolved.note) job.note = resolved.note;
    return { output_dir, jobs: [jobView(job)] };
  }

  async edit({ project, asset, prompt, max_credits, download_quality }: Args<"edit">) {
    const output_dir = projectDir(project);
    const job = this.enqueue({ prompt, type: "video", max_credits, edit_asset: asset, download_quality, output_dir, file_stem: this.nextStem(output_dir, "edit") });
    return { output_dir, jobs: [jobView(job)] };
  }

  // Lengthens a clip with Flow's own Extend, which continues it seamlessly in the same tile. The prompt is framed the way
  // that worked in the user's own tests: "Continue the scene seamlessly for N seconds ... Keep the same ... style".
  async extend({ project, asset, prompt, seconds, silent, max_credits, download_quality }: Args<"extend">) {
    const output_dir = projectDir(project);
    const body = prompt.trim().replace(/\.?$/, ".");
    const opening = /^\s*continue\b/i.test(body) ? "" : `Continue the scene seamlessly for ${seconds} seconds, picking up exactly where the clip ends. `;
    const keep = /\b(keep|maintain)\b[^.]*\b(same|style|look)\b/i.test(body) ? "" : " Keep the same characters, look, style, lighting and camera as the clip so far.";
    const text = `NO SUBTITLES, NO CAPTIONS, NO TEXT OF ANY KIND ON SCREEN. ${opening}${body}${keep}${silent ? SILENT : ""} NO TEXT ON SCREEN: never add subtitles, captions, titles, speech transcripts, words or letters anywhere in the picture, at any moment; any speech is heard only, never written.`;
    const job = this.enqueue({ prompt: text, type: "video", max_credits, duration: seconds, extend_asset: asset, silent, download_quality, output_dir, file_stem: this.nextStem(output_dir, "extend") });
    return { output_dir, jobs: [jobView(job)] };
  }

  // Flow's composer takes a start frame OR a character, never both; agent mode takes both, so this goes that way.
  async continue_shot({ project, from_asset, prompt, attach, aspect_ratio, mode, silent, max_credits, download_quality, force }: Args<"continue_shot">) {
    // A lost queue entry is not proof that nothing ran: when the owner process is replaced mid-job the job vanishes
    // while Flow carries on and charges for it. Re-running then spends twice, which is exactly what happened on
    // 2026-09-20. Flow's own grid is the only honest record, so ask it before starting another paid generation.
    if (!force) {
      // The clip may have had a new name since: an edit or extension renames it.
      const source = from_asset.trim().toLowerCase();
      const sameSource = (other?: string) => {
        const s = other?.trim().toLowerCase();
        return Boolean(s && (s === source || s.startsWith(source) || source.startsWith(s)));
      };
      const prior = this.queue
        .list()
        .find((j) => sameSource(j.params.continue_from) && (j.status === "queued" || j.status === "running" || j.status === "done" || Boolean(j.sent)));
      if (prior) {
        throw new Error(
          `Job ${prior.id} (${prior.status}) already continued "${prior.params.continue_from}". ` +
            `Check flow_status and flow_assets before spending again. Pass force: true if you really do want another take.`,
        );
      }
      const videos = await this.withWindow(async () => (await this.driver.listAssets()).filter((a) => a.kind === "video"));
      let sourceAt = videos.findIndex((a) => a.name.toLowerCase() === source);
      const now = currentTitle(from_asset).toLowerCase();
      if (sourceAt < 0) sourceAt = videos.findIndex((a) => a.name.toLowerCase() === now);
      if (sourceAt < 0) {
        const starts = videos.map((a, i) => ({ a, i })).filter(({ a }) => a.name.toLowerCase().startsWith(source));
        if (starts.length === 1) sourceAt = starts[0].i;
      }
      const newer = sourceAt > 0 ? videos.slice(0, sourceAt).find((a) => !OUR_TITLE.test(a.name)) : undefined;
      if (newer) {
        throw new Error(
          `Flow already holds a newer clip called "${newer.name}" above "${from_asset}", which may be a continuation that was already generated and charged for. ` +
            `Check it with flow_assets / flow_download before spending again. Pass force: true if you really do want another take.`,
        );
      }
    }
    const output_dir = projectDir(project);
    const job = this.enqueue({
      prompt: silent ? prompt.trim().replace(/[.!?]?$/, (end) => end || ".") + SILENT : prompt,
      type: "video",
      max_credits,
      continue_from: from_asset,
      attach,
      continue_mode: mode,
      silent,
      aspect_ratio,
      download_quality,
      output_dir,
      file_stem: this.nextStem(output_dir, "shot"),
    });
    return { output_dir, jobs: [jobView(job)] };
  }

  // Moves a file or a project folder from the films folder to the system's bin - recoverable from there, never
  // erased. Anything outside the films folder is refused, so a bad path can never reach the rest of the Mac.
  async discard({ path }: Args<"discard">) {
    const target = resolve(path);
    // A path that climbs out ("..") or lands on another drive is refused, and so is the films folder itself.
    if (!isInside(OUTPUT_ROOT, target)) throw new Error("Only things inside your films folder can be moved to the bin from here.");
    if (!existsSync(target)) throw new Error("That file is already gone.");
    // Judged again by where it really leads, so a link inside the films folder cannot send something outside it to the bin.
    if (!isReallyInside(OUTPUT_ROOT, target)) throw new Error("Only things inside your films folder can be moved to the bin from here.");
    return { trashed: target, to: moveToBin(target), bin: BIN };
  }

  async trash({ name }: Args<"trash">) {
    return this.withWindow(() => this.driver.trashAsset(name));
  }

  async new_project({ title }: Args<"new_project">) {
    return this.withWindow(async () => {
      // Pin any waiting (or pre-window running) jobs that have no project yet to the currently open one before moving the window.
      const unpinned = this.queue.list().filter((j) => (j.status === "queued" || j.status === "running") && !j.project);
      if (unpinned.length) {
        const current =
          this.driver.openProject() ??
          projectRoot((await this.driver.getFlowState(false).catch(() => undefined))?.url ?? "");
        if (current) {
          for (const j of unpinned) j.project = current;
          saveJobs();
        }
      }
      const made = await this.driver.createProject(title);
      return { ...made, note: "The Flow window now has this empty project open; every generation goes into it. Characters belong to a project, so make them again here." };
    });
  }

  async character(a: Args<"character">) {
    if (!a.image && !a.describe) throw new Error("Pass either `describe` (Flow draws the portrait) or `image`.");
    return this.withWindow(async () => {
      const resolved = a.describe && !a.image ? resolveImageModel({ model: a.model, isCharacter: true }) : undefined;
      const made = await this.driver.createCharacter({ ...a, ...(resolved ? { model: resolved.model } : {}) });
      // Every scene quotes the saved description in its character lock, so a character made from a picture must not
      // inherit an older description saved under the same name: it described someone else (a "Maya" with a ponytail and
      // a mustard sweater, when the new picture showed loose hair and a grey tee).
      if (a.describe) rememberCharacter(a.name, a.describe);
      else if (a.look) rememberCharacter(a.name, a.look);
      else forgetCharacter(a.name);
      const note = [resolved?.note, made.note].filter(Boolean).join(" · ") || undefined;
      return { ...made, ...(note ? { note } : {}), use_as: `asset:${a.name}` };
    });
  }

  async character_edit({ name, change, look, model }: Args<"character_edit">) {
    return this.withWindow(async () => {
      const resolved = change ? resolveImageModel({ model, isCharacter: true }) : undefined;
      const out = await this.driver.editCharacter(name, change, undefined, resolved?.model);
      // Every scene that references the character quotes this description in its character lock, so it has to describe
      // the NEW look - "deep navy coat" left in it would argue with a portrait whose coat is now red.
      if (look) rememberCharacter(name, look);
      else if (change) rememberCharacter(name, `${characterLook(name) ?? ""} Changed since, and this wins over anything above: ${change.replace(/[.\s]+$/, "")}`.trim());
      const note = [resolved?.note, out.note].filter(Boolean).join(" · ") || undefined;
      return { ...out, ...(note ? { note } : {}), use_as: `asset:${name}` };
    });
  }

  async characters() {
    return this.withWindow(async () => {
      const castDir = join(OUTPUT_ROOT, "_cast");
      const files = existsSync(castDir) ? readdirSync(castDir) : [];
      return (await this.driver.listCharacters()).map((name) => {
        const stem = `${safeName(name).toLowerCase()}.`;
        const hit = files.find((f) => f.toLowerCase().startsWith(stem));
        return { name, use_as: `asset:${name}`, ...(hit ? { portrait: join(castDir, hit) } : {}) };
      });
    });
  }

  // Panel only: deliberately NOT registered as an MCP tool, so a key typed into Higgsflow Studio never reaches Claude.
  async set_key({ key }: Args<"set_key">) {
    return saveGeminiKey(key);
  }

  voices = voicesHere;
  narrate = narrateHere;

  techniques = techniquesHere;
}

export async function techniquesHere({ category }: Args<"techniques">) {
  return TECHNIQUES.filter((t) => !category || t.category === category);
}

// Narration never touches Chrome, so it runs in whichever process gets the call. A client then never depends on the
// owner's code: Claude Desktop's own higgsflow-mcp process can be a release behind until the user restarts the app.
export async function voicesHere() {
  // The panel words itself from these, so a PC never reads "this Mac".
  const place = { computer: COMPUTER, bin: BIN, platform: process.platform };
  return { kokoro: KOKORO_VOICES, kokoro_ready: kokoroReady(), kokoro_mb: KOKORO_MB, gemini: GEMINI_VOICES, gemini_ready: Boolean(geminiKey()), flow: VOICES, place };
}

export async function assembleHere({ project, ...a }: Args<"assemble">) {
  return assemble({ dir: projectDir(project), ...a });
}

// Lines are often recorded several at a time, so each takes its number at once by making the empty file: counting the
// files alone gave them all the same one.
function nextNarration(dir: string): string {
  mkdirSync(dir, { recursive: true });
  for (let n = Math.max(0, ...readdirSync(dir).map((f) => Number(f.match(/^narration-(\d+)/)?.[1] ?? 0))) + 1; ; n++) {
    const file = join(dir, `narration-${String(n).padStart(2, "0")}.m4a`);
    try {
      writeFileSync(file, "", { flag: "wx" });
      return file;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
}

export async function narrateHere(a: Args<"narrate">) {
  const output_dir = projectDir(a.project);
  const target = nextNarration(output_dir);
  try {
    return { output_dir, credits: 0, ...(await record(a, target)) };
  } catch (err) {
    rmSync(target, { force: true });
    throw err;
  }
}

async function record({ text, voice, engine, speed, style }: Args<"narrate">, target: string) {
  const line = text.trim();
  if (engine === "kokoro") {
    const v = voice ?? KOKORO_DEFAULT_VOICE;
    return { engine, voice: v, ...(await speakWithKokoro(line, v, target, speed)) };
  }
  const v = voice ?? "Charon";
  try {
    return { engine, voice: v, ...(await speakWithGemini(line, v, target, style)) };
  } catch (err) {
    // The free AI Studio tier has a daily limit. Running out of it should not stop the film: Kokoro records the line
    // now, and the note says how to get the Google voice back once the limit resets.
    if (!/\b429\b|quota|RESOURCE_EXHAUSTED|rate limit/i.test(String((err as Error).message))) throw err;
    const spoken = await speakWithKokoro(line, KOKORO_DEFAULT_VOICE, target);
    return {
      engine: "kokoro", voice: KOKORO_DEFAULT_VOICE, fell_back_from: "gemini", ...spoken,
      note: `Google AI Studio's daily limit is used up, so this take was recorded with Kokoro (${KOKORO_DEFAULT_VOICE}) instead. Record it again with ${v} once the limit resets.`,
    };
  }
}

// Captions never touch Flow or its queue: whisper.cpp hears the words, a headless Chrome of its own draws them. So,
// like narration, they run in whichever process gets the call and never wait for the owner to be restarted.
export async function transcribeHere({ video, language, words }: Args<"transcribe">) {
  const t = await transcribe(video, language);
  return {
    text: t.text,
    word_count: t.words.length,
    language: t.language,
    model: t.model,
    ...(words ? { words: t.words.map((w) => ({ text: w.text, start: Number(w.start.toFixed(2)), end: Number(w.end.toFixed(2)) })) } : {}),
  };
}

export async function presenterHere({ project, ...a }: Args<"presenter">) {
  return presenter({ ...a, dir: projectDir(project) });
}

export async function remotionHere({ project, name, ...a }: Args<"remotion">) {
  return toRemotion({ ...a, name: name ?? project, dir: projectDir(project) });
}

export async function captionPreviewHere(a: Args<"caption_preview">) {
  return previewCaptions(a.video, a);
}

// Next to the video when it is already one of the user's films, otherwise in a folder of its own.
function folderFor(video: string, project: string | undefined, otherwise: string): string {
  const inFilms = isInside(OUTPUT_ROOT, dirname(video));
  return project ? projectDir(project) : inFilms ? dirname(video) : projectDir(otherwise);
}

export async function verticalHere({ project, ...a }: Args<"vertical">) {
  return vertical(a, folderFor(a.video, project, "Vertical"));
}

export async function captionsHere({ project, ...a }: Args<"captions">) {
  const dir = folderFor(a.video, project, "Captions");
  mkdirSync(dir, { recursive: true });
  return burnCaptions(a.video, a, captionedName(dir, a.video));
}

export async function captionSetupHere() {
  return captionSetup();
}

export async function contactSheetHere(a: Args<"contact_sheet">) {
  return contactSheet(a);
}

export async function cropPhotoHere(a: Args<"crop_photo">) {
  return cropPhoto(a, PHOTOS_DIR);
}

export async function framePhotosHere(a: Args<"frame_photos">) {
  return framePhotos(a);
}
