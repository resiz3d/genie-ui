# Magi 2 — `magi-2/text-to-video`, `magi-2/image-to-video`, `magi-2/reference-to-video`

Video model from Sand AI: 1080p clips of 4–30s with generated audio. Source: official
kie.ai OpenAPI specs at <https://docs.kie.ai/market/magi-2/text-to-video>,
<https://docs.kie.ai/market/magi-2/image-to-video> and
<https://docs.kie.ai/market/magi-2/reference-to-video>, plus the model page
<https://kie.ai/magi-2>, retrieved 2026-11-25. See [README.md](README.md) for shared
endpoints, auth, polling, callbacks, and error codes.

Like MiniMax H3, kie.ai splits Magi 2 into one model id per mode, so GENie lists three
entries in the Model picker.

## Shared parameters (all three modes)

| Parameter | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `prompt` | string | t2v, ref2v | — | ≤ 15,000 chars. Describe subjects, action, camera moves and sound; put dialogue in quotes. Optional on image-to-video (empty animates the frame on its own). |
| `duration` | integer | No | `5` | 4–30s. Billed per second. |
| `resolution` | string | No | `1080p` | `1080p` only. |
| `generate_audio` | boolean | No | `true` | `false` gives a silent video at the same price. |
| `seed` | integer | No | random | 0–2147483647. Not exposed in GENie. |

No `web_search`, `nsfw_checker`, `output_format` or `return_last_frame`.

## Per mode

**`magi-2/text-to-video`** — adds `aspect_ratio`: `21:9` \| `16:9` \| `4:3` \| `1:1` \|
`3:4` \| `9:16`, default `16:9`.

**`magi-2/image-to-video`** — no `aspect_ratio` (the output follows the first frame).

| Parameter | Type | Required | Notes |
| --- | --- | --- | --- |
| `first_frame_url` | string | **Yes** | JPG/PNG/WEBP, ≤ 30MB. |
| `last_frame_url` | string | No | The video ends on this image. JPG/PNG/WEBP. |

**`magi-2/reference-to-video`** — `aspect_ratio` as text-to-video, plus:

| Parameter | Type | Required | Notes |
| --- | --- | --- | --- |
| `reference_image_urls` | string[] | No | Up to 10. JPG/PNG/WEBP, ≤ 30MB each. |
| `reference_video_urls` | string[] | No | Up to 5. MP4/MOV, each 2–30s, total ≤ 30s, ≤ 200MB each. |
| `reference_audio_urls` | string[] | No | Up to 5. MP3/WAV, each 2–30s, total ≤ 30s, ≤ 15MB each. |

At least one image, video or audio reference is required (stated in the description;
the schema doesn't express it). GENie checks this, the counts, the per-clip lengths,
the totals and the sizes before uploading.

```json
{
  "model": "magi-2/reference-to-video",
  "input": {
    "prompt": "The woman from the reference image sings the melody from the audio on a rooftop at dusk.",
    "reference_image_urls": ["https://example.com/woman.png"],
    "reference_audio_urls": ["https://example.com/melody.mp3"],
    "duration": 5,
    "aspect_ratio": "16:9",
    "resolution": "1080p",
    "generate_audio": true
  }
}
```

## Pricing (kie.ai model page, 2026-11-25)

**17.6 credits per second** of 1080p video, audio included — the same on all three
modes, with audio on or off and regardless of reference files. 5s ≈ 88 credits, 30s ≈
528. Failed tasks are not charged. GENie's estimate uses this published rate directly
instead of learning it from History.

## Result

Same as every kie.ai job: `recordInfo` → `data.resultJson` is a JSON string with
`resultUrls` (the MP4). The schema says it may also carry `firstFrameUrl`,
`lastFrameUrl` or `resultObject`; GENie reads `resultUrls` only.
