# Kling 4.5 Preview (kie.ai)

Two model ids, one per mode, on the shared Jobs API (see [README.md](README.md)):

- `kling-4.5-preview/text-to-video`
- `kling-4.5-preview/image-to-video`

Sources: <https://docs.kie.ai/market/kling/v4-5-preview-text-to-video.md>,
<https://docs.kie.ai/market/kling/v4-5-preview-image-to-video.md> and the model page
<https://kie.ai/kling-4-5> (retrieved 2026-12-16).

## text-to-video `input`

| Field | Type | Req. | Values / limits |
| --- | --- | :---: | --- |
| `prompt` | string | ✓ | 1–52,000 chars; see the length rule below. A length or ratio named in the prompt is followed when `duration` / `aspect_ratio` leave it open. |
| `resolution` | enum | | `480p`, `1080p` (default `1080p`) |
| `duration` | integer | | 3–45 s, no default. Omitted: the length named in the prompt, else 30 s. Billed on the actual length. |
| `aspect_ratio` | enum | | `auto` (default; a ratio in the prompt, else 16:9), `21:9`, `16:9`, `4:3`, `1:1`, `3:4`, `9:16` |

## image-to-video `input`

| Field | Type | Req. | Values / limits |
| --- | --- | :---: | --- |
| `first_frame_url` | URL | ✓ | JPG / JPEG / PNG, ≤ 30 MB, each side ≥ 300 px, aspect 2:5–5:2 |
| `last_frame_url` | URL | | Same limits; only with a first frame |
| `prompt` | string | | ≤ 52,000 chars, same rule |
| `resolution` | enum | | `480p`, `1080p` (default `1080p`) |
| `duration` | integer | | 3–45 s, as above |

No `aspect_ratio`: the output follows the frames.

## Notes

- **Prompt length:** 52,000 characters if all English, 22,000 if none is;
  mixed text must satisfy English ÷ 52,000 + other ÷ 22,000 ≤ 1. GENie counts ASCII
  as English.
- **Audio** is always generated (native stereo, 26 dialogue languages); there's no
  switch.
- **No references:** no reference images/videos, elements, voices, middle keyframes
  or @ mentions (unlike Kling 4.0), and no `dynamic_range` / HDR.
- **Price** (kie.ai page, promotional, "will change"): 480p 8.8 credits/s, 1080p
  35.4 credits/s. Failed tasks aren't charged.
