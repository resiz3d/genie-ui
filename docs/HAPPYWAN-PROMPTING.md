# Prompting HappyWan

How to write prompts for **HappyWan** and **HappyWan Prime** (`happywan/video`,
`happywan/video-prime`) in GENie, through kie.ai.

This guide is distilled from Pika's
[HappyWan prompt guide](https://pika.art/learn/happywan-prompt-guide), read in full
from a saved copy on 2026-12-09. Where Pika says nothing, it adds points from
Higgsfield's [Happy Wan prompt guide](https://higgsfield.ai/blog/happy-wan-prompt-guide).
Reference names are changed to the ones kie.ai's API uses. The API details (fields,
limits, prices) are in [kie-api/happywan.md](kie-api/happywan.md).

In GENie, **✨ Revise with AI → Guide → HappyWan guide** has the LLM follow these rules
while it edits a prompt.

Neither page says how HappyWan differs from Wan 2.x or 3.0. Neither covers negative
prompts or a prompt length limit; kie.ai caps a prompt at 20,000 characters.

## Naming references: use kie.ai's names, not Pika's

Pika writes `@Image 1`, and Higgsfield writes `@` tags. **kie.ai documents `Image1`,
`Video1`, `Audio1`**, numbered in upload order within each kind. Those are what GENie
sends, so the guide uses them.

| What | Mention it as | Comes from GENie's… |
| --- | --- | --- |
| Reference images | `Image1`, `Image2` … | Reference images, in order |
| Reference videos | `Video1` … | Reference videos, in order |
| Reference audio | `Audio1` … | Reference audio, in order |

Reference clips and audio tracks each run 2–45 s, and 45 s in total. Audio must be MP3
or WAV.

## Give every reference one job

Put the reference roles first. For each one, say what to take from it and what to leave
behind, e.g. "Use only the character from Image1; ignore its background." Name only the
traits that must be kept. Re-describing a whole reference can pull it out of shape.

| Reference | What it controls | How to write it |
| --- | --- | --- |
| Character image or sheet | Face, hair, outfit, props | "Image1 is Mara: keep her face, braid and green coat in every shot" |
| Location image | The set and its light | "Image3 is the only location. Keep its layout and light" |
| Product photo or detail sheet | Shape, materials, logo, selling points | "Keep the product exactly as in Image2 and show every feature on the sheet" |
| Storyboard or comic page | Shot order and framing | "Follow the panels of Image1 in order, one shot per panel" |
| Poster, manual or infographic | The content to explain | "Turn the steps in Image1 into a tutorial, one step per shot" |
| Style, colour, light or material image | The look only | "Match the colour grade of Image4; do not copy its content" |
| Font or logo | Lettering and the end card | "End on the logo from Image5" |
| Blocking video (grey 3D shapes or clay) | Positions, moves, camera, timing | "The green cylinder in Video1 is Mara. Follow its path, the camera and the timing" |
| Performance video | Dance, pose or emotion | "Video1 sets the dance moves only. The dancer is Image1" |
| Edit or effects video | Cut rhythm or an effect | "Cut on the same beats as Video1 and use its soundtrack" |

**Audio references** can set a voice, a whole line, a sound effect or the music. Say how
each one is used, and when:

- "Audio1 is the little one's voice: keep its pitch and accent for every line."
- "Audio2 is the line "…". Use the words, pauses and stress as recorded."
- "Audio3 is the oven bell. It rings once at 4s."

A song starts at 0s, plays at its original speed, and drives the cuts and the lip-sync.
Then say who sings, and when.

## The layout: Story, Beats, Look, Sound, Rules

```
Image1 is … Image2 is …            (only with references)
A [length]-second [kind of film]: [one-sentence story].
0–4s: [shot size and camera move]. [One main action.] [How the beat ends.]
4–9s: …
Look: [style, light, colour, texture].
Sound: [who speaks, language and delivery: "line"]. [Ambience]. [Effects]. [Music, or "no music"].
Rules: [what stays the same]. [What must not appear].
```

- Give each beat one main action and one camera move. The next beat starts where the
  last one ended, and the last beat ends at the clip's length.
- For a 20–45 s take, write each beat as `0–5s | Wide, slow push-in. … Ends on [the
  image the next beat opens from].`
- For one continuous take, write "one take, no cuts" and let the camera carry the
  transitions.

**Multi-shot films** can instead be written as a brief in labelled blocks:

- **GOAL**: length and kind of film, the story in one sentence, the cast described once,
  how many shots there are and how they join.
- **TIMELINE**: `00:00-00:02 Shot 1, [framing and where the camera is]: [action].`, with
  `Hard cut.` between shots.
- **VISUAL STYLE**
- **CONSISTENCY**: what stays the same, and who speaks in which shot and language.
- **AUDIO**

**Products and hands:**

- Give a product a setting with its own logic (a market stall, a diner counter) and
  show it being handled.
- With only hands on screen, describe the hands once, and give each step its own shot
  and sound.

## Camera

Name the move, where it starts and where it ends. Pika's table lists:

- one take, push-in / pull-back, dolly zoom, crash zoom
- whip pan (with a whoosh on each pan)
- orbit, crane-up reveal, spiral up, FPV drone
- bullet time, SnorriCam, handheld
- rack focus, overcranking (slow motion, then normal speed)
- fisheye, macro, tilt-shift, soft focus

Use one clear move per shot. Say where the camera is in every shot (in hand, propped on
the mat, at floor level).

## Performance

- Show feeling through small visible actions (a dropped gaze, a held breath, pressed
  lips), not words like "sad". Keep it believable with "restrained", "a beat of silence"
  and "eyes glistening, no tears falling".
- Build an emotional beat in three parts:
  1. The setting, who is with whom, and what she wants.
  2. The event that lands, and the face's first reaction.
  3. How the feeling comes out, and how much she holds back.
- In a close-up, lock the camera and give each change its own second, e.g. one tear at
  00:02.
- If a physical cue is overdone, keep the emotion and limit the cue: "her nose keeps its
  natural color."

## Action

Structure: a short setup, then a detailed moment of impact, then the follow-through.

Four things make action feel real:

- **Weight:** where each strike lands and what it moves.
- **The whole body:** footwork, ducking and shifts of weight, not just arms.
- **Momentum across cuts:** each shot opens from the pose the last one ended on.
- **Rhythm:** vary the moves, with half a beat before each new one.

Add the camera to every move, and write rules, e.g. "stay on one side of the 180-degree
line, only these two fighters, one sword each".

## Sound

- **Placement:** name each sound once, near the moment it belongs to, or end with a
  sound line.
- **Dialogue:** script every spoken word: `Woman A (Korean, quick, anxious): "…"`. Keep
  lines short enough for the beat, with a pause between speakers.
- **Several languages:** give each character one language and voice, and keep them in
  fixed positions.
- **Music:** genre, tempo and instruments, and how it changes over time. Or write "no
  vocals" or "No music."
- **Singing:** lyrics in quotes, which voice sings, everyone else's mouth closed.
- **Silence:** "No dialogue and no music, only room tone." Or turn Generate audio off.

## Frames, edit and extend

**First / last frames:** the still sets the subject, place, light and style. Describe
only what moves, where the camera goes ("static shot" keeps it still), and what is
heard. Don't name any references.

**Edit the video:** the clip is Video1, and the output keeps its length. Give each
change a time range and end with "Everything else stays the same." Several changes can
go in one pass.

| Change | Write it as | Example |
| --- | --- | --- |
| Add an element | Timing + style + look + where and what it does + how it enters or leaves | "4–6s: add one white hamster in a top hat dancing on the champagne glasses. Only one hamster" |
| Visual effect | Timing + style + look + where + how it starts and stops | "6–12s: a grey-purple tentacle presses against the office windows on the right" |
| Style or colour | Timing + what it applies to + the target look | "0–6s: the man in the white shirt becomes comic-book style; the background stays unchanged" |
| Camera | Timing + the new move | "8–13s: change the camera move to an orbit" |
| Swap a character | Who replaces whom, left to right, and what carries over | "The dancer on the far left becomes the toad in Image1; keep her moves exactly" |

**Extend the video:** describe only the new footage, starting from the clip's last
moment ("She sets the cup down and turns to the window"). Only the new footage comes
back. Higgsfield found it keeps the last shot's framing, so a cut to a new angle is
unreliable.

## Style

Name one style near the start and back it with one or two concrete details:

- "Anime game CG, high-detail 3D with a 2D look, hard-edged cel shading"
- "Cinematic 3D animation, Western cartoon look, stylized textures"
- "2D Japanese anime, semi-realistic cel shading, TV animation style"
- "Hand-painted watercolor, fairy-tale style, European indie animation"
- "Choppy low-frame-rate motion, wool felt texture, stylized characters"
- "Stop-motion, toy-brick style, miniature photography"
- "Hand-drawn flat colors, bold ink-brush outlines"
- "Neo-pop art, collage and comic-book effects, 3D animation"

When styles mix, say which part gets which. For an animated look, leave out
"photorealistic" and "8K".

## When the clip goes wrong

| What happens | What to change |
| --- | --- |
| Acting is overdone | Name the exact expression and its strength; "slightly", "a brief pause" |
| Dialogue is rushed or words go missing | Shorten the lines or lengthen the clip; "an unhurried pace, a short pause between sentences" |
| The style is vague or mixed | Put one style first, with concrete details, and say which elements share it |
| Too realistic for an animated style | Remove "photorealistic" and similar words; describe the texture |
| The camera move fights the style | Simplify it: a fixed shot, one pan, fewer cuts |
| Characters or props change between shots | Use the same name every time; lock outfits and held objects |
| The clip copies the wrong part of a reference | Give each reference one job and say what to ignore |
| People jump around between shots | Anchor positions to things in the room; start each shot where the last ended |
| Action feels stiff or choppy | Describe impact, footwork and momentum; vary the rhythm |
| Everyone in a crowd looks alike | Give each person a different hairstyle, outfit colour or accessory |

Draft at 480p or 720p, then render the final at 1080p. Long takes and edits render
slowly.
