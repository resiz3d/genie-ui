# Prompting Magi 2

How to write prompts for **Magi 2** (Sand AI) in GENie: text-to-video
(`magi-2/text-to-video`), image-to-video (`magi-2/image-to-video`) and
reference-to-video (`magi-2/reference-to-video`), all through kie.ai. The API details
(fields, limits, pricing) are in [kie-api/magi-2.md](kie-api/magi-2.md).

Sand AI publishes very little prompting advice. kie.ai's docs only say to describe the
subjects, the action, the camera moves and the sound, and to put dialogue in quotes. So
this guide doesn't copy an official layout. It asks for a **specific, detailed prompt
in a fixed order**, which gives the model every decision spelled out.

In GENie, **✨ Revise with AI → Guide → Magi 2 guide** has the LLM follow these rules
while it edits a prompt. The guide's text is `MAGI_INSTRUCTIONS` in
[`llm.js`](../llm.js).

## Naming references

Magi refers to its reference media by kind and number, with a space and no `@`:

| Kind | Names |
| --- | --- |
| Reference images | `Image 1` … `Image 10` |
| Reference videos | `Video 1` … `Video 5` |
| Reference audio | `Audio 1` … `Audio 5` |

Each kind is numbered on its own, in the order the files are sent (the order of the
form's lists). Don't use `@Image1`, `image_1` or `<Picture 1>`. Mention only files that
are actually attached. Text-to-video and image-to-video take no references, so their
prompts use no names.

During a revise, pictures you attach (`<Picture 1>` …) and audio (`<Audio 1>` …) are
taken to be the references in the same order. The LLM writes them as `Image 1` /
`Audio 1` in the prompt.

## Layout (reference-to-video)

Labelled parts in this order:

1. **References:** one line per file with one job and what to keep from it.
2. **Scene:** the place, time of day, weather, the main light and its direction, the
   palette and the look.
3. **Action:** a timeline of continuous whole-second beats from 0s to the clip's end.
   Each beat covers the camera, then the action, the expression, and the dialogue and
   sound that land in it.
4. **Sound:** ambience, effects tied to actions, and music (or "No background music").
5. **Style:** lens, depth of field, texture or grain, colour grade, and what stays
   constant.

```text
References:
Image 1: Mara, the hero — keep her face, short silver hair and green raincoat exactly.
Image 2: the night market street she walks through.
Video 1: copy its slow tracking move and pacing, not its people or setting.
Audio 1: Mara's voice.

Scene: A narrow night market from Image 2 just after rain, neon signs in pink and
teal reflecting in puddles, steam rising from food stalls, cool blue ambient light
with warm tungsten spill from the stalls on the right.

Action:
0s–4s: The camera tracks alongside Mara at shoulder height, as in Video 1, as she
walks left to right past the stalls, hands in her raincoat pockets, eyes scanning
the crowd.
4s–7s: She stops at a noodle stall and turns toward the camera; slow push-in to a
medium close-up. She says quietly, in the voice from Audio 1: "He was here."
7s–10s: She looks down at a torn ticket in her hand; rack focus from her face to
the ticket.

Sound: Rain dripping from awnings, sizzling woks, low crowd chatter, distant
traffic. No background music, only the sounds of the scene.

Style: 35mm lens, shallow depth of field, fine film grain, teal-and-orange grade.
One continuous shot, no cuts. Mara's look and the wet street stay the same throughout.
No subtitles.
```

## Text-to-video

Same parts, without References. Describe every person, creature, object and place in
full the first time it appears: age, build, face, hair, clothing with its colours and
materials, and anything distinctive. After that, use one short name for it, and restate
two or three fixed traits after any cut.

## Image-to-video

Start from the frame, not a description of it. Name what's there in a few words, then
spend the words on what changes: who moves and how, what the camera does, what is
heard. With a last frame, say what it shows and how the action and camera get there.
The prompt may be left empty (Magi animates the frame on its own), but a written one
gives more control.

## Rules the guide applies everywhere

- **Concrete over vague:** materials, light, colours, lens and grain instead of
  "cinematic", "premium" or "epic". Use concrete verbs with direction, speed and
  distance ("walks three steps toward the camera and stops").
- **Timing:** about one main action every 2–4 seconds. The beats have no gaps, and the
  last one ends on the clip's length.
- **Cuts:** "One continuous shot, no cuts" for a single take. Otherwise say where each
  hard cut falls, and keep people, props and lighting continuous.
- **Camera:** plain film language with amounts (slow push-in, half orbit, crane up,
  85mm close-up, rack focus).
- **Dialogue:** in double quotes, after who says it and how (language, tone, volume,
  pace). One speaker at a time, about 2–3 words per second of beat. A voice from an
  audio reference is tied to its speaker ("in the voice from Audio 1").
- **Video references:** say what's borrowed (camera move, choreography, timing,
  setting). To change a video instead: "Edit Video 1: … Keep everything else in Video 1
  unchanged."
- **Positive wording:** describe what should be seen. The only exclusions are "No
  subtitles", "No on-screen text" and "No background music".
- **Length:** plain text with the part labels, within 15,000 characters.
