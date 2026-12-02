# Seedream 5.5 — `seedream/5-5-text-to-image`, `seedream/5-5-image-to-image`

kie.ai OpenAPI specs at <https://docs.kie.ai/market/seedream/5-5-text-to-image> and
<https://docs.kie.ai/market/seedream/5-5-image-to-image> (append `.md` for the raw
spec), plus the model page <https://kie.ai/seedream-5-5>, retrieved 2026-12-01. See
[README.md](README.md) for the shared createTask / recordInfo mechanics.

There is also `seedream/5-5-layer-decomposition` (split an image into a base and
layers); GENie doesn't use it.

## Input

| Field | Type | Notes |
| --- | --- | --- |
| `prompt` | string, **required** | 5–5,000 characters. On image-to-image it is the edit instruction. |
| `image_urls` | string[] | **Image-to-image only, required.** 1–10 public URLs; JPEG / PNG / WEBP, ≤ 10 MB each. Each input image is billed separately. |
| `aspect_ratio` | enum | `1:1` `4:3` `3:4` `16:9` `9:16` `2:3` `3:2` `21:9`. **Required** on text-to-image. Image-to-image also takes `auto` (its default — the model decides). |
| `size` | enum | `1K` \| `1.5K` \| `2K` \| `3K`, default `2K`. Affects the cost. Replaces the 5.0 models' `quality` (basic/high). |
| `output_format` | enum | `png` (default) \| `jpeg`. |
| `background` | enum | `auto` (default) \| `transparent` \| `opaque`. `transparent` only with `png`. |
| `nsfw_checker` | boolean | Default `false` (no extra kie.ai filtering). |

**3K sizes** (about 8 MP, the model's maximum): 1:1 = 2880×2880, 16:9 = 3840×2160,
9:16 = 2160×3840, 4:3 = 3264×2448, 3:4 = 2448×3264, 3:2 = 3504×2336,
2:3 = 2336×3504, 21:9 = 4368×1872. **3K needs a fixed aspect ratio:** with `auto` (or
none) on image-to-image the request returns 422. GENie checks this, and the
transparent-needs-PNG rule, before sending.

## Example

```json
{
  "model": "seedream/5-5-image-to-image",
  "input": {
    "prompt": "Change the dress from silver metal to clear water; keep the pose.",
    "image_urls": ["https://example.com/in.webp"],
    "aspect_ratio": "auto",
    "size": "2K",
    "output_format": "png",
    "background": "auto",
    "nsfw_checker": false
  }
}
```

Result: `resultJson` → `{"resultUrls":["https://.../out.png"]}`.

## In GENie

The Quality select becomes **Size** for 5.5, and a **Background** select appears next
to Format. The prompt cap is 5,000. History stores `size` (not `quality`), and the
cost estimate is learned per model + size from your own runs, like the other Seedream
models.
