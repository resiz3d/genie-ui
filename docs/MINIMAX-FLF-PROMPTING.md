# Prompting MiniMax H3 with a first and/or last frame

How to write prompts for **MiniMax H3** when it is given keyframes: the ComfyUI
**MiniMax H3 Image to Video** node (the `fl2va` model, see
[COMFYUI.md](COMFYUI.md)) and `minimax-h3/image-to-video` through kie.ai
([kie-api/minimax-h3.md](kie-api/minimax-h3.md)). This is distilled from MiniMax's own
[Video Prompt Writing Guide (T2VA / I2VA / FL2VA / L2VA)](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_base_en.md)
and the repo's
[h3-prompt-writing skill](https://github.com/MiniMax-AI/MiniMax-H3/blob/main/skills/h3-prompt-writing/SKILL.md)
(read 2026-12-05).

In GENie, **✨ Revise with AI → Guide → MiniMax H3 First/Last Frame guide** has the LLM
follow these rules while it edits a prompt. Set **Length** to the clip's length so the
alignment line gets the right time, and attach the frames (first, then last) if you
want the LLM to see them.

## The modes

MiniMax names them by what the model is given. All four share the same three fields;
the keyframe modes add one line in front.

| Mode | Frames | The description is… |
| --- | --- | --- |
| T2VA | none | the whole timeline, from text |
| I2VA | first | a path that develops forward from the first frame |
| FL2VA | first and last | a continuous path from the first frame to the last |
| L2VA | last | a path that converges on the last frame from a plausible earlier state |

For text-to-video with no frames, use the **MiniMax H3 Text2Video guide** instead.

## Naming the frames

Frames are numbered in the order they are given, which is how ComfyUI's text encoder
labels them: one frame is `Picture 1` whether it is the first or the last; with both,
the first frame is `Picture 1` and the last is `Picture 2`.

## Part one — the alignment line

The first line of the prompt says where each frame sits in the video, followed by a
blank line. MiniMax's guide gives the wording exactly; only `N` and `S.SS` change.

**First frame only (I2VA):**

```text
For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.
```

**First and last frame (FL2VA):**

```text
How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot N) aligns with the S.SS-second mark of the target video.
```

**Last frame only (L2VA):**

```text
How the reference pictures align with the target video — <Picture 1> (from [Shot N]) aligns with the S.SS-second mark of the target video.
```

`N` is the number of the final shot (1 for a single shot). `S.SS` is the video's
length in seconds with exactly two decimals (`8.00`). Note the FL2VA line writes
`Picture 1` and `Shot 1` without brackets, and the other two with them — that is how
the guide has them.

> The ComfyUI node does not add this line; it has to be in the Prompt box. The node
> also snaps the frame count up to a 17k+5 grid at 24 fps, so a 5-second clip is
> really 124 frames (about 5.17 s).

## Part two — the three fields

```text
integrated_multimodal_description: [Shot 1] ...

overall_soundscape: ...

non_diegetic_music: ...
```

- **integrated_multimodal_description** — visuals, actions, shots, speakers, dialogue,
  singing and diegetic sound, along the timeline. Everything in it is something seen
  or heard.
- **overall_soundscape** — 1–4 sentences, one paragraph: ambience, physical action
  sounds and non-verbal human sounds over the whole video. No dialogue, singing or
  diegetic music (those go in the description). `N/A` only for complete silence.
- **non_diegetic_music** — 1–3 sentences on the score only the audience hears:
  instruments, tempo, rhythm, dynamics — not mood words. `N/A` when there is none.

## Writing the path between the frames

`[Shot 1]` opens with the overall style and the initial composition. For keyframe
prompts the style comes from the frame (`Live-action, cinematic`, `2D-animated`,
`3D CG`, `claymation`, `watercolor`, `vintage film` …).

**Don't describe the two frames as still pictures** — the model already has them.
Supply the motion that connects them: how the subject moves, how poses change, how
objects are handled, how the composition evolves, how the scene or the lighting
changes. Identity, clothing, colours, key objects and spatial relationships stay
consistent.

| Mode | Recommended structure |
| --- | --- |
| First frame | first-frame anchor → action onset → continuous development → result or reaction |
| First and last | first-frame state → observable intermediate changes → progressively narrowing differences → last-frame state |
| Last frame | plausible preceding state → explicit action and transition path → gradual convergence in the final shot → last-frame landing |

**First and last frame favours a single shot**, so the model can interpolate
continuously from one frame to the other. Use several shots only when you mean to; the
last frame must be reached by the final `[Shot N]`, at the end of the video.

With a last frame only, `Picture 1` is the *end* of the video and belongs to the last
shot — infer a plausible earlier state and let everything approach the frame.

## Shots and cuts

The first shot has no timestamp. Later shots are numbered in order, each with a cut
time that rises and stays inside the video:

```text
[Shot 2] At 00:03.500, the camera cuts to...
```

Use `the camera cuts to`, `the shot cuts to`, `the shot transitions to`, `the shot
changes to` or `the shot switches to`. A cut should show something new; for a change
of distance or a slight angle, move the camera instead.

## Camera — motion type + amplitude + speed

| | Expressions |
| --- | --- |
| Motion type | Zoom In / Zoom Out · Push In / Pull Out · Pan Left / Right · Truck Left / Right · Tilt Up / Down · Pedestal Up / Down · Arc Shot · Tracking Shot · Static Shot · Shake Slightly / Strongly · POV · Roll Clockwise / Counterclockwise |
| Amplitude | `with small amplitude` · `with large amplitude` |
| Speed | `at slow speed` · `at fast speed` |

Add amplitude and speed only when they matter (medium and normal are left out), and
write the move as part of the action rather than as labels at the end:

```text
The camera pushes in with small amplitude at slow speed toward the folded letter in her hands.
```

## Speakers and dialogue

Anyone who speaks or sings gets a stable ID — `(S1)`, `(S2)`, or `(S1,S2)` together —
kept across shots; silent characters get none. Introduce a speaker with enough to fix
the voice (age, gender, pitch, timbre, rate, accent). Only the language tag and the
exact words go inside `<d>`, never translated or reworded:

```text
The young woman with a quiet, breathy voice (S1) says: <d>[English] I get off at the next station.</d>
```

A voice-over uses the exact phrase `says in an off-screen voiceover`, followed by a
note that the on-screen character's lips stay closed. Text visible on screen (signs,
labels) goes in double quotes, verbatim.

## Example — first and last frame, 8 seconds, one shot

MiniMax's own example:

```text
How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot 1) aligns with the 8.00-second mark of the target video.

integrated_multimodal_description: [Shot 1] Live-action, cinematic, a rain-soaked cyclist begins in the position and framing established by Picture 1, holding a closed black umbrella beside a silver bicycle. The camera pulls out with small amplitude at slow speed as she releases the bicycle handle, raises the umbrella above her shoulder, and presses the runner upward until the canopy opens. Water rolls from the expanding fabric while she steps beneath it, rotates the handle into the final angle, and settles into the pose, spacing, and composition established by Picture 2 at the end of the shot.

overall_soundscape: Rain falls steadily on the pavement, followed by the metallic click of the umbrella runner and the soft snap of the canopy opening. Water drips from the bicycle frame as distant traffic passes.

non_diegetic_music: N/A
```

## Common mistakes

- Leaving out the alignment line, or giving it a time that isn't the clip's length.
- Describing each frame instead of the movement between them — the clip then holds on
  the opening and jumps or morphs into the ending.
- Packing a sequence of actions into a few seconds.
- Cutting between the frames when a single continuous shot would do.
- Mood words for the music ("tense", "uplifting") instead of instruments and tempo.
