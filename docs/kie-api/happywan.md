# HappyWan — `happywan/video`, `happywan/video-prime`

Video models (Alibaba). Source: kie.ai's model page <https://kie.ai/happywan> (its
parameter table, playground field notes and FAQ) and the catalogue entry from
`GET /api/v1/models`, read 2026-12-08. The OpenAPI specs are linked from that page as
<https://docs.kie.ai/market/happywan/video> and `…/video-prime`, but `docs.kie.ai` did
not resolve that day, so types and defaults below come from the model page, not a
spec — **re-check against the spec when it's reachable.** See [README.md](README.md)
for shared endpoints, auth, polling, callbacks, and error codes.

The two models take the identical `input` schema; only the `model` string differs.
One model id covers every mode: text-to-video, first/last-frame-to-video, multimodal
reference, video edit and video extend. Output is 24 fps.

| Parameter | Type | Default | Notes |
| --- | --- | --- | --- |
| `prompt` | string | — | ≤ 20,000 chars, Chinese or English. Mention media as `Image1` / `Video1` / `Audio1` (upload order within each kind). |
| `first_frame_url` | string | — | A start frame. Sides 240–8000px; aspect ≤ 8:1; no transparent PNG. Not with any `reference_*_urls`. |
| `last_frame_url` | string | — | An end frame; may be sent alone or with the first. Same limits. |
| `reference_image_urls` | string[] | — | Up to 50. Same limits as the frames. JPG/PNG/WebP/BMP/TIFF/GIF (first frame only), HEIC/HEIF by URL; the playground caps a file at 30MB. |
| `reference_video_urls` | string[] | — | Up to 10; mp4/mov; each 2–45s, total ≤ 45s; sides 240–4096px; ≤ 100MB each. Input video + output ≤ 90s. |
| `reference_audio_urls` | string[] | — | Up to 10; wav/mp3; each 2–45s, total ≤ 45s; ≤ 15MB each. |
| `reference_task_type` | string | `auto` | `auto` (the model decides) \| `reference` \| `edit` \| `extend`. `edit` and `extend` need exactly 1 reference video (images/audio optional) and `aspect_ratio: adaptive`. `edit` also needs `duration: -1`; its output keeps the source's ratio and roughly its length. `extend` returns only the new segment. |
| `resolution` | string | `1080P` | `480P` \| `720P` \| `1080P` (capitals). |
| `aspect_ratio` | string | `adaptive` | `adaptive` \| `21:9` \| `16:9` \| `4:3` \| `1:1` \| `3:4` \| `9:16`. |
| `duration` | integer | — | 2–45, or `-1` to let the model choose. |
| `audio` | boolean | `true` | Whether the output has an audio track. |
| `output_format` | string | `mp4` | `mp4` \| `mov`. |
| `return_last_frame` | boolean | `false` | Also returns the last frame as a JPEG (`lastFrameUrl` in the result). |
| `nsfw_checker` | boolean | `true` in the playground | Same meaning as on Seedance (kie.ai's own filter only). |

GENie shapes the form like Wan 3.0's. The Image source toggle picks **Reference
images** (sends the three `reference_*_urls` lists and `reference_task_type`, from the
**References** box) or **First / last frames** (sends only the frames; a last frame
alone is allowed). With *Edit the video* the Duration box is off and `duration: -1` is
sent; with *Edit* or *Extend* the aspect ratio is fixed to `adaptive`, and Generate
refuses anything but one reference video. **Format** is sent as `output_format`, and
**Generate audio** as `audio`. `return_last_frame` is not exposed yet (GENie doesn't
read `lastFrameUrl`).

```json
{
  "model": "happywan/video",
  "input": {
    "prompt": "Replace the car in Video1 with the one in Image1; keep the street and the light.",
    "reference_image_urls": ["https://example.com/car.png"],
    "reference_video_urls": ["https://example.com/street.mp4"],
    "reference_task_type": "edit",
    "resolution": "1080P",
    "aspect_ratio": "adaptive",
    "duration": -1,
    "audio": true,
    "output_format": "mp4",
    "nsfw_checker": false
  }
}
```

## Pricing (kie.ai catalogue, 2026-12-08)

Billed per second of generated video, plus every second of reference video sent.

| Model | 480P | 720P | 1080P |
| --- | --- | --- | --- |
| `happywan/video` — output and input seconds | 10 credits/s | 20 credits/s | 40 credits/s |
| `happywan/video-prime` — output seconds | 13.6 credits/s | 28 credits/s | 56 credits/s |
| `happywan/video-prime` — input video seconds | 8.16 credits/s | 16.8 credits/s | 33.6 credits/s |

GENie's estimate is learned from your own runs (credits ÷ output + reference seconds),
so for Prime with a reference video it is approximate.
