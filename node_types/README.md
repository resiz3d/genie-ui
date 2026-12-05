# Node types — the recognition library

GENie drives its form entirely from a **raw ComfyUI API export** — no authoring
required. It does that by recognizing nodes **by `class_type`** and turning their
inputs into form controls. This folder is the library that makes that possible: one
small JSON file per node type (or a group of related ones).

Adding support for a new node is **a new file here** — no server code. Drop it
in, reload, done. The engine ([`../comfy-recognize.js`](../comfy-recognize.js))
never needs to grow for a new node; entries only reference the fixed primitives
below.

> This also replaces the old single `comfyui_known_nodes.json`. Reference-only
> metadata for custom nodes still lives here too (see `apply_vdn_h3.json`) — an
> entry doesn't need a `recognize` block to be a useful reference.

## File shape

Each file holds one or more entries under `nodes`, keyed by ComfyUI `class_type`:

```jsonc
{
  "nodes": {
    "KSampler": { "recognize": { "variants": [ … ] } }
  }
}
```

A later-loaded file wins a duplicate `class_type` (with a console warning), so a
user drop-in can override a shipped entry — the same shipped-vs-yours idea as
`workflows/`.

## Entry fields

| Field | Meaning |
| --- | --- |
| `display_name` | Human label (reference/UI only). |
| `output` | `true` marks a terminal/sink node (SaveImage, VideoCombine). The `feeds_output` predicate walks toward these. |
| `value_source` | `{ "input": "value" }` — marks a passthrough value provider (a Primitive\*). When another node's exposed input is *wired from* this node, recognition follows the link here to the real editable value. |
| `value_through` | `{ "inputs": ["on_false", "on_true"] }` — marks a node a value merely passes through (an If/Else Switch, a Preview as Text, a Generate Text rewriting its `prompt`). Recognition follows **every** listed input, so one control can write several places: a subgraph's prompt is exported as the same literal on both branches of a switch, and the one Prompt box fills both. See `logic.json`. |
| `reports_text` | `true` marks a node whose output is the text that went through it (Preview as Text). When the `prompt` control reaches its encoder through one, GENie reads that text back from the finished run and stores it on the History entry as the **enhanced prompt** whenever it differs from what was typed. |
| `bypassable` | `true` gives every instance an **enable/disable** checkbox at the top of its section; unchecked, the node is removed at generate time and its `model` link reconnected. For optional MODEL-in/MODEL-out patches (Sage Attention, attention backends, sparse attention, Spectrum — see `attention.json`). The same as a workflow's `_meta.bypassable`, without editing the export. |
| `bypass_passthrough` | With `bypassable`: the input whose link replaces the node's output when it's disabled (`"images"`). Needed when the node has more than one link input; otherwise its `model` input, or its only link input, is used. The same as a workflow's `_meta.bypass_passthrough`. A workflow node can also name a toggle it belongs to with `_meta.bypass_with: "<id>"` — it's removed (and its section hidden) whenever that node is disabled. |
| `bypass_sets` | With `bypassable`: `{ "Class.input": value }` written on every node of that class the disabled node fed (directly or further down) — e.g. Video HDR's `{ "CreateVideo.color_space": "sRGB" }`, since the frames are SDR without it. |
| `bypass_label` | With `bypassable`: the checkbox's text, in place of the node's title — for a toggle that reads better as a choice ("Use Model Preview Override for live previews"). |
| `bypassed_by_default` | `true` with `bypassable` starts the checkbox **off**. Saved settings win once the workflow has run. |
| `progress_passes` | `{ "passes": 2, "when": [{ "input": "…", "equals": true, "default": true }] }` — the node makes the sampler go over its steps `passes` times and reports them as one combined progress count (Spectrum's capture + replay reports `2 × steps`). When every `when` condition holds on the node's input (a wired or absent input counts as `default`), a run's card shows **pass 1 of 2 · step N/steps**, with the bar and time left for the current pass. See `spectrum_minimax_h3.json`. |
| `swap` | An interchangeable loader class with the same output — `{ "class_type": "UnetLoaderGGUF", "package": "ComfyUI-GGUF", "toggle": { "name", "label", "order" }, "expose": { … } }`. The node's section gets a checkbox; checked, the node's own controls are swapped for the `expose` ones (enriched from the *other* class's `/object_info`), and at generate time the node takes that `class_type`, keeping only the exposed inputs. When ComfyUI doesn't have the class, the checkbox is disabled and names `package`. See `loaders.json` (Load Diffusion Model ↔ Unet Loader GGUF). |
| `recognize` | How this node becomes controls (below). |
| _anything else_ | Free-form reference metadata (schema, install notes, tokenize hints). Ignored by the engine. |

## `recognize`

```jsonc
"recognize": {
  "variants": [
    {
      "match": [ { "when": "feeds_output" }, { "when": "only" } ],
      "expose": {
        "seed":  { "name": "seed",  "label": "Seed",  "control": "number", "width": "1/3", "order": 10 },
        "steps": { "name": "steps", "label": "Steps", "control": "number", "width": "1/3", "order": 11 }
      }
    }
  ]
}
```

- **`variants`** are tried in order; the first whose `match` passes claims the
  node. Use multiple variants when the same class means different things in
  different wiring (e.g. a `CLIPTextEncode` is the *positive* or *negative*
  prompt depending on which KSampler input it feeds).
- **`match`** is an array of predicates; the variant matches when **any** passes
  (OR). Shorthand: an entry with `recognize.inputs` (no `variants`) is treated as
  one always-matching variant.
- **`group`** (optional, per variant) is the label for the collapsible section the
  variant's controls render under in the UI — one section per matched node
  instance (e.g. `"Prompt"`, `"KSampler"`, `"Latent Image"`). Omit it and the
  label falls back to the entry's `display_name`, then the node's `_meta.title`,
  then the `class_type`. (Grouped sections are shown only for recognized/raw
  workflows; tokenized workflows keep the flat form.)
- **`preview`** (optional, per variant) adds a live readout to the section, worked
  out in the browser from the section's own controls and redrawn as they change; it
  also shows beside the section's title, so it reads while collapsed. Its `kind`
  picks the calculation and the other keys name the inputs it reads (see
  `resolution.json`):
  - `"resolution"` — `{ "kind", "aspect_ratio", "megapixels", "multiple" }`: the
    width × height a Resolution Selector will output.
  - `"scale_total_pixels"` — `{ "kind", "megapixels", "resolution_steps" }`: the size
    Scale Image to Total Pixels resizes its source to. That depends on the source's
    own size, read from the first file in the form's first video field (else image
    field); until one is added it says so.
- **`expose`** maps a node **input key** → a control. Only listed inputs become
  controls; everything else is left alone. If an exposed input is wired from
  another node, recognition follows the link to the editable value (see
  `value_source`); if it leads somewhere non-editable, the control is silently
  skipped. So is one that leads, through a switch, to two **different numbers** (20
  steps, or 8 with a Lightning LoRA): that is a choice between values, not copies of
  one, and a single box would overwrite both. The switch's own entry exposes each
  branch instead (`logic.json`'s **Steps** variant), or the primitives behind it get
  their standalone controls.

### `expose` control fields

| Field | Meaning |
| --- | --- |
| `name` | The control's form key (defaults to the input key). Reuse the token naming heuristics: a name containing `seed` gets the seed widget, `prompt` gets a multi-line box, numeric names get number boxes. Duplicate names are auto-suffixed `_2`, `_3`. |
| `label` | Display label. |
| `control` | `number` \| `text` \| `combo` \| `seed` \| `media` \| `toggle`. Combos/numbers still enrich from ComfyUI `/object_info` (installed files, real min/max), and a `BOOLEAN` input renders as a checkbox. The declared kind also picks the widget when ComfyUI is offline, so a name like `audio_blend_weight` isn't mistaken for an upload. Per-format widgets that `/object_info` only describes under a combo's `formats` (VHS Video Combine's `crf`, `pix_fmt`) enrich from there. |
| `multiline` | `true` with `control: "text"` for a textarea. |
| `options` | Inline dropdown choices, if you don't want `/object_info` to fill them. |
| `recommended` | The value the node section's **Reset** button restores. Without it, Reset uses ComfyUI's own default for the input from `/object_info` (which for patch nodes like Spectrum and Model Sparse Attention is already the author's recommended value); with neither, text clears to empty, a dropdown takes its first choice and a number keeps its value. Reset never restores the workflow's baked value. Set it only where the node's default isn't the right recommendation (e.g. KJ Sage Attention, whose default is `disabled`). |
| `width` | Grid span: `full`, `1/2`, `1/3`, `1/4`, `2/3`, `3/4`. |
| `order` | Sort position (ascending). |

## Media inputs — `references` (driven by the importing node)

Media (images / videos / audio) is exposed by the node that **imports** it, not by
the `LoadImage` / `VHS_LoadVideo` loader nodes. A consuming node declares its media
collections; GENie renders a multi-upload per collection, and at submit **injects one
loader node per uploaded file** and wires it into the target's inputs — so the user
can add 1 or more of each, with no pre-wired slots. A collection left untouched keeps
whatever the export had baked. Loader nodes already wired into a collection are
"consumed" — they don't also appear as standalone controls.

Add a `references` array to a variant (alongside or instead of `expose`):

```jsonc
"references": [
  {
    "name": "ref_image",          // control id + submit key
    "kind": "image",              // image | video | audio  → upload dropzone type
    "label": "Reference Images",
    "max": 9,                     // cap (1 = a single-media input)
    "order": 3,
    "loader": { "class_type": "LoadImage", "input": "image" },  // node to inject per file
    "wires": [ { "prefix": "ref_images.ref_image_", "slot": 0 } ], // target input(s): prefix+index = [loaderId, slot]
    "mirrors": [ { "class_type": "BatchImagesNode", "prefix": "images.image", "slot": 0 } ] // optional, below
  }
]
```

- **`loader`** is the node GENie creates for each file: its `input` receives the
  uploaded filename; optional `defaults` fill the loader's other inputs (e.g. the
  `VHS_LoadVideo` frame options).
- **`wires`** are the target node's dotted dynamic inputs. Each file `i` sets
  `<prefix><i> = [loaderId, slot]` for every wire — so one loader can feed several
  inputs (a video feeding both `ref_video_N` and `ref_video_audio_N`).
- A wire's optional **`start`** is the index of its first slot (default `0`). Qwen
  Image 2.1's encoder numbers its pictures from 1 (`images.image_1`), so its wire is
  `{ "prefix": "images.image_", "slot": 0, "start": 1 }`.
- A wire's optional **`exact`** (`true`) makes its prefix the whole input name, with
  no slot number appended — for a plain single input such as Get Video Components'
  `video` (`{ "prefix": "video", "slot": 0, "exact": true }`, with `max: 1`).
- An optional **`tail`** (`{ "input": "skip_first_frames", "grid": [17, 5] }`) gives each
  file of a video collection a "use last N sec" box. GENie writes the frame skip into
  the injected loader's `input`, keeping a frame count snapped down to `n % k === r`
  for `grid: [k, r]` (leave `grid` out for no snapping). MiniMax H3's reference
  videos use it.
- **`mirrors`** name other nodes that must receive the same files — e.g. the Batch
  Images node that hands a prompt enhancer the pictures the encoder also gets. Each is
  `{ class_type, prefix, slot, start }`, resolved to the node of that class already
  sharing one of the collection's loaders (or the only one in the graph) and wired
  exactly like the target. A mirror left with no files is removed from the run, along
  with the links into it.
- A single-media input is just `max: 1`.

## Match predicates (the closed set)

| `when` | Passes when… |
| --- | --- |
| `any` | always (expose every instance). |
| `only` | there is exactly one node of this `class_type` in the workflow. |
| `feeds_output` | a path runs forward from this node to any `output: true` node. |
| `produces` + `target: "Class.input"` | this node is the **direct** upstream producer of that input on some node of that class (e.g. `KSampler.positive`). Direct, not transitive — so a node reaching the sampler only through a `ConditioningZeroOut` does **not** match. |
| `produces_input` + `input: "name"` | like `produces` but matches an input of that name on **any** node class (e.g. `audio_vae` to tell an audio VAE loader from an image one). |
| `consumes` + `source: "Class"` (+ `input: "name"`) | this node's own input — the named one, or any — is wired **from** a node of that class (e.g. the If/Else Switch whose `on_true` comes from a `TextGenerate` is the prompt-enhancer switch). |
| `title_matches` + `pattern` | the node's `_meta.title` matches the (case-insensitive) regex. |

Recognition is the sole source of form controls. (GENie's older `{{token}}` authoring
layer has been retired; the one surviving `{{token}}` — the `; continue.in/out`
continuation role — isn't a form control and is handled separately. See
[`../docs/COMFYUI.md`](../docs/COMFYUI.md).)
