# Changelog

All notable changes to GENie are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

**Releasing:** bump `version` in `package.json` (the only place the number lives — the
startup log and the page footer read it), move the **Unreleased** notes under a new
heading for that version with the date, commit, then tag the commit `vX.Y.Z`.

## [Unreleased]

### Added

- **Kling 4.5 (kie.ai)** — two new entries in the model dropdown,
  `kling-4.5-preview/text-to-video` and `kling-4.5-preview/image-to-video`. 3–45 s,
  480p or 1080p, audio always on. Text-to-video adds an aspect ratio (auto, 21:9, 16:9,
  4:3, 1:1, 3:4, 9:16); image-to-video takes a first frame and an optional last frame,
  and may run without a prompt. Prompts can be up to 52,000 English characters (22,000
  in other scripts). The cost estimate uses kie.ai's published rate (8.8 credits/s at
  480p, 35.4 at 1080p). API notes in [docs/kie-api/kling-4-5.md](docs/kie-api/kling-4-5.md).
- **HappyWan and HappyWan Prime (kie.ai)** — two new entries in the model dropdown
  (`happywan/video`, `happywan/video-prime`; same parameters). The form is Wan 3.0's
  with more room: up to 45 s, 50 reference images, 10 videos and 10 audio clips (45 s
  of each), a 21:9 ratio and MP4 or MOV output. A **References** box says what to do
  with them: *Auto*, *Use as references*, *Edit the video* or *Extend the video*. Edit
  and extend take exactly one reference video and keep its aspect ratio; an edit keeps
  its length too, so Duration is switched off. First / last frames work as on Wan,
  and a last frame can be sent on its own. Reference video plus output is capped at
  90 s. API notes in [docs/kie-api/happywan.md](docs/kie-api/happywan.md).
- **More detail while the LLM works.** The status line of a Revise, a build, an
  image analysis or a job in the list says which stage it is at and for how long:
  *reading the request* (with a % on llama.cpp, which reports it), *thinking (2,310
  characters)* — counted whether the model thinks inline or in a separate field — and
  *writing 1,204 characters, ~45%, ≈ 21 tokens/s*, then "· 0:42" for the time at that
  stage. A Revise's % is estimated from the length of the prompt it revises; once the
  reply passes that, it says *longer than the original* instead. The server log gets
  a line per request: what was sent, each change of stage, and a summary with the
  time read, thought and written, tokens per second and the server's token counts.
- **A warning when Unsloth Studio puts work on the CPU.** Unsloth checks VRAM when it
  loads a model and may quietly run the image encoder on the CPU — a Revise with
  images then takes many minutes instead of seconds. GENie reads Unsloth's status
  before each request and says so on the status line and in the log, with the fix
  (`--mmproj-offload` in Unsloth's advanced arguments, or a lower Context length).
  The same goes for part of the model itself landing on the CPU.
- **HappyWan guide** for ✨ Revise with AI, from Pika's HappyWan prompt guide (with
  Higgsfield's for what Pika leaves out): references named Image1 / Video1 / Audio1,
  each with one job; the prompt laid out as Story, timed Beats (one action and one
  camera move each), Look, Sound and Rules, or a GOAL / TIMELINE brief for multi-shot
  films; dialogue with speaker, language and delivery. See
  [docs/HAPPYWAN-PROMPTING.md](docs/HAPPYWAN-PROMPTING.md).
- **kie.ai's chat models are listed from kie.ai.** ⚙ LLM settings → **Test & list
  models** now reads the list live (Claude, GPT, and the catalogue's other chat
  models) instead of a list built into GENie, so new models show up and withdrawn
  ones drop out without an update. A job whose model has been withdrawn stops with
  "kie.ai no longer offers …" rather than retrying. Each model shows kie.ai's price
  (credits per 1M tokens in and out) in the dropdown, and its full pricing note below. Models kie.ai doesn't describe
  show "vision: unknown" until tried. If a list can't be fetched, the built-in one
  stands in. See [docs/LLM.md](docs/LLM.md#kieai).
- **Unsloth Studio as an LLM server.** ⚙ LLM settings → ＋ Add… → **Unsloth Studio**
  (port 8888). GENie lists its models, loads the chosen one with the settings saved for
  it in Unsloth, and unloads it to hand the GPU back, as with LM Studio. Unsloth needs
  an API key, created in its settings. The model list shows each
  entry's quant (Q4_K_M, Q4_K_S …), so a repo downloaded in several quants no longer
  looks like the same model listed three times. See [docs/LLM.md](docs/LLM.md#unsloth-studio).
- **Token counts in the 🕘 Revision history.** Each ✨ Revise records what the LLM
  server says the request used — tokens in and out, plus thinking and cached tokens
  where it reports them — and the history row shows them: "Tokens: 4,210 in (≈ 1,100
  text + ≈ 3,110 for 3 images) · 380 out". No server GENie talks to says how the input
  divides between text and images, so that split is an estimate (about 4 characters
  per token for the text; the rest is the images), marked ≈. Local servers are asked
  for the counts with `stream_options.include_usage`; one that refuses the option is
  asked again without it and simply shows no counts.
- **MiniMax H3 first/last-frame video workflows** are recognized: MiniMax H3 Image to
  Video gives the **Prompt** box and two single-picture uploads, **First Frame** and
  **Last Frame**. Both are optional — use either, both, or neither (text-to-video); a
  frame left empty is simply not wired. A default workflow for it ships as
  **MiniMax H3 FLFV**, without file names like the other defaults.
- **MiniMax H3 First/Last Frame guide** for ✨ Revise with AI, from MiniMax's own
  prompt-writing guide: the frame alignment line first (first frame, first and last, or
  last frame only, timed to the clip's length), then `integrated_multimodal_description`
  written as the path from one frame to the other in a single shot,
  `overall_soundscape` and `non_diegetic_music`. See
  [docs/MINIMAX-FLF-PROMPTING.md](docs/MINIMAX-FLF-PROMPTING.md).
- **A switch between two step counts** (20 normally, 8 with a Lightning LoRA) gets a
  **Steps** section with a box for each branch, instead of one Steps box that wrote
  the same number over both. The Boolean driving the switch keeps its own checkbox.
- **MiniMax H3 Image workflows** are recognized: MiniMax H3 Image Conditioning gives
  the **Prompt** box and an optional **Reference Images** upload (up to 16, `<Picture 1>`,
  `<Picture 2>`… in the prompt). Its prompt enhancer works like Qwen Image's: the
  **Rewrite the prompt with the LLM** toggle and the collapsed LLM Settings (max
  length, thinking, system prompt) for Generate Text V2, with the prompt followed
  through Replace Text (into its `replace` text only, so the task template is kept) and
  Extract Text from JSON. The rewritten prompt is saved to History as before.
- **📋 Copy to clipboard** in the video editor's Frames row, beside Download and
  Save as…: copies a picked frame as a PNG image, ready to paste. The clipboard holds
  one image, so with several frames picked it copies the picked frame on screen.
  Browsers allow this only on localhost or https pages; elsewhere the button stays
  off and its tooltip says why.
- **Seedream 5.5.** ByteDance's newest image model through kie.ai, as two Model
  picker entries: text-to-image and image-to-image (1–10 input images). A **Size**
  choice of 1K / 1.5K / 2K / 3K (about 8 MP) replaces Quality, plus PNG/JPEG and a
  **Background** of auto, transparent (PNG only) or opaque. Image-to-image adds an
  *auto* aspect ratio, which 3K doesn't allow. API notes in
  [`docs/kie-api/seedream-5-5.md`](docs/kie-api/seedream-5-5.md).
- **Preview: HQ settings in the form.** With Preview: HQ picked, a video workflow
  that doesn't have the Model Preview Override gets a **Live Preview (HQ)** section:
  tiny VAE, max size, JPEG quality, clip fps, frames per preview and *Hide the stock
  preview*. A note there says the node is added to the run and the workflow file isn't
  changed. Frames and fps left at 0 follow the 👁 menu beside Generate. The settings
  are saved per workflow like the rest of the form, and History card upscales use
  them too.
- **Save settings without generating.** For ComfyUI workflows, Generate is a split
  button: its ▾ half opens a menu with **💾 Save settings**, which stores the form as
  the workflow's settings, the same
  as Generate does after queueing, so a History card's ⇧ Upscale and your next visit
  pick up the changes without a run. It won't save while ComfyUI is offline, since the
  empty pickers would overwrite your choices.
- **Delete a project with its media.** The delete-project dialog has a box to delete
  the project's gallery media, history and everything in its output folder instead of
  moving them to Default. Saved prompts and variables still move to Default.

### Changed

- **Seedance is switched off.** kie.ai no longer lists Seedance 2.5, 2, 2 Fast or
  2 Mini (gone from its docs, market and pricing pages as of 2026-12-18). They stay in
  the Model picker, greyed out, and the server refuses them; past Seedance runs stay in
  History, without Re-import, Re-run or **Finalize 1080p**. The code is kept for if they
  come back: see `data-unavailable` in `public/index.html` and `UNAVAILABLE_MODELS` in
  `server.js`.
- **No default model.** GENie starts with nothing picked and asks you to choose; the
  model you used last is still remembered. Without a kie.ai key it no longer picks the
  first ComfyUI workflow for you.

### Fixed

- **Re-run on a run whose model or workflow is gone** no longer generates whatever the
  form happened to hold; it only says why the run can't be loaded.
- **Unknown models are refused, not swapped.** The server used to send any model it
  didn't recognize as Seedance 2, so a page newer than the running server could
  start a paid video run nobody asked for. It now answers 400 with a message to
  restart the server.
- **LLM model is loaded again after the server drops it.** If the model GENie had
  loaded was unloaded outside GENie (by hand, or Unsloth Studio stopping its
  llama-server after an error), GENie still thought it was loaded and every job
  failed with "No model loaded". It now checks before each step and loads it again.

## [1.6.2] - 2026-11-14

### Added

- **Preview: HQ for every local video run.** A new choice in the 👁 preview menu
  beside Generate. On a video run whose workflow doesn't have KJNodes' Model Preview
  Override, GENie adds it for that run, on the model going into each sampler. The run
  card then shows its larger preview, and a looping clip when the frames menu beside
  it isn't on *First frame* (played at the fps chosen there). MiniMax H3 runs preview
  in true colour with the `taeh3` tiny VAE; other models use their latent colours. A
  workflow that has the node keeps its own, with its own on/off box. Image runs, and a
  ComfyUI without ComfyUI-KJNodes, get the usual fast preview.
- **Output size in the Resolution and Encode Size sections.** The Resolution
  Selector's section shows the width × height it will output, worked out the way
  ComfyUI does, and so does *Scale Image to Total Pixels* (Encode Size in MiniMax H3
  Video Upscale), from the size of the video in the form. It updates as you change
  the settings, and shows beside the section title too.
- **RelayVSR and RelayVSR DLSS5 default workflows.** Video upscalers that ship with
  RelayVSR's own model and VAE names and an empty source video. The DLSS5 one adds
  DLSS 5, RTX Frame Generation and RTX Video HDR, each with an on/off box.

## [1.6.1] - 2026-11-14

### Added

- **Two-stage MiniMax H3 with the latent upscaler.** Workflows that sample small,
  upscale the latent (Minimax H3 Latent Upscaler 3D) and refine get a **Latent
  Upscale** section (model, scale, precision, align, temporal chunking, unload after
  use), **Split Sigmas** (the step stage 1 stops at), the stage-2 **Manual Sigmas**
  list, and **Sigma Shift** (video/audio shift). Spare sigma lists and values that
  aren't wired to anything stay out of the form.
- **Live previews from KJNodes' Model Preview Override.** When a workflow has the
  node, its section has a **Use Model Preview Override for live previews** checkbox
  plus its settings (tiny VAE, max size, quality, clip fps, frames per preview, hide
  the stock preview). Checked, the run card shows that node's sharper preview, and a
  whole looping clip when it sends one; unchecked, the node is left out and the usual
  👁 preview is used.
- **MiniMax H3 Video Upscale workflow.** Upscales a video you already have with the
  same Latent Upscale node and stage-2 refine as the two-stage workflow. The clip is
  trimmed to H3's frame grid (capped by **Max Duration**), encoded at the **Encode
  Size** megapixels in its own aspect, upscaled in latent space, and refined from
  **Refine Sigmas**. The first value sets how much changes; 0.63 keeps faces and
  motion. It keeps the clip's original audio, cut to match. The core *Scale Image to
  Total Pixels* node now shows its settings in the form.
- **Bypass any node.** Every node section has a **Bypass** box beside Reset, and so
  does every node listed under *Other nodes — run as-is*. A bypassed node is skipped
  for the run, the way ComfyUI's own bypass works: whatever went into it is handed to
  whatever came after it, matched by type. That way you can switch one of two
  samplers off, or skip the latent upscaler. A node with nothing of its type to pass
  on (a loader, say) just disconnects what it fed, and ComfyUI says if something
  needed it. The choice is saved with the workflow's settings, like everything else.
- **Import from ComfyUI can start the copy clean.** A new checkbox, on by default,
  clears the imported copy's media file names, prompt text and LoRA picks. The import
  message says what it cleared. Untick it to copy the workflow exactly as saved.
- **"⇧ Upscale" on video History cards (kie.ai Video Upscaler).** Pick 1080p, 2K or
  4K; GENie checks kie.ai's limits (MP4/MOV/MKV, ≤50 MB, ≤60 s), shows the cost
  (1.5 / 3 / 6 credits per second of video) and asks first, then uploads the clip and
  adds the upscaled result as a new card beside the source. The new card keeps the
  source's prompt and settings, so Re-import / Re-run bring back the original run.
- **Video Upscaler in the model list.** Pick it and the form shrinks to one video
  (upload it, pick it from the Gallery, or send it from a History card with "＋ Video
  ref"; "use last N sec" works too) plus a 1080p / 2K / 4K choice, with the cost
  shown before you press **Upscale Video**.
- **"Use last N sec" on reference videos, local and kie.ai.** Each reference video
  gets a box to send only the end of the clip — handy for continuing a shot, and
  cheaper.
  - *Local MiniMax H3 workflows:* the video loader skips the start of the clip, so
    nothing is re-encoded and its sound stays in sync. The kept part rounds down to
    H3's frame grid (5, 22, 39, 56 … frames), and the hint beside the box shows what
    will be kept.
  - *kie.ai models that take reference videos:* GENie cuts the clip with ffmpeg
    before uploading it. The cut keeps one spare frame, so "last 2 sec" clears
    kie.ai's 2-second minimum.

  The trim is recorded on the History card and Re-import puts it back. Trims stored
  with saved prompts now apply on kie.ai runs too.
- **＋ Video ref on History cards.** Puts the card's video into the form's
  reference-video field: a workflow's Reference Videos box, or kie.ai's Reference
  videos list. The video is copied into the project Gallery once, and clicking again
  reuses that copy.
- **＋ Img ref on History cards.** Puts the card's image into the form's reference
  images (or the first frame for H3 image-to-video), using the card's own file — no
  Gallery copy. It stays when you switch models, and Re-run / Re-import bring it back.
  Saved prompts only keep Gallery files, so it's left out of a prompt you save.
- **Video editor: ±24 frame steps and 🖼 Save to Gallery.** −24 / +24 buttons (or
  Page Up / Page Down) step one second at 24 fps — e.g. ⏭ then −24 twice to keep a
  clip's last two seconds. On a phone the step buttons sit on their own row. *Save to
  Gallery* re-encodes the result and adds it to the project Gallery as a new video,
  ready to use as a reference.
- **Per-file checks on kie.ai references.** Before sending, each reference video and
  audio file is checked against the model's limits: length per clip (e.g. 2–15s for
  MiniMax H3), file size, and frame size where the model has one (H3, Wan). A file
  that breaks a limit stops the run with a message naming it, and the first problem
  shows beside the cost estimate as soon as the file is added. Before, kie.ai only
  refused it after sending.
- **Video Upscalers in ⚙ Settings.** A new tab picks which upscalers a History
  video's **⇧ Upscale** offers: kie.ai's Video Upscaler at 1080p / 2K / 4K, and any
  ComfyUI workflow. One is the **default**, run by the button itself; the others are in
  the **Other…** menu beside it (with each video of a card that has several). A
  workflow runs in the background: the card's video goes into its video field and one
  run is queued with the settings you last ran it with in the form, which isn't
  touched. The picks are saved on the server, so every device shares them. Until you
  save the tab, the three kie.ai tiers are offered with 2K as the default.
- **RelayVSR and DLSS 5 nodes.** Forms for **VSR Decode** (detail kept), **CFG
  Guider** (CFG), **DLSS5 Settings** (mode, model, neural style / preset / intensity,
  tone, structure, skin, mask, motion and the advanced options) and **DLSS5 Enhance
  Images** (an on/off box, and failing when neural rendering didn't run). A **VHS Load
  Video** that loads a workflow's source video gets a **Source Video** upload plus its
  frame cap, skip, every-Nth and force-FPS settings.
- **＋ Video ref fills a Source Video.** In a workflow with no reference-video list, a
  History card's ＋ Video ref puts the video in its Source Video, replacing what was
  there.

### Fixed

- **GENie's connection to ComfyUI no longer drops on big messages.** Node's built-in
  WebSocket hung up on anything over 4 MB, which a preview clip easily is, so the card
  stuck on the first (noise) frame. GENie now uses the `ws` package for that socket,
  so run `npm install` after updating.

## [1.6.0] - 2026-11-12

### Added

- **Your own History tags.** A **＋** after the Filter chips opens *Your tags*: add a
  tag for the project History is showing, or tick **Global** to have it in every
  project. Each tag is a switch on the History cards (after ☆ favorite and 📝 draft)
  and a Filter chip. Removing a tag takes it off the cards that had it.
- **Notes on History cards.** A one-line note (up to 255 characters) at the foot of
  each card, saved as you type.
- **✨ Revise with AI keeps a history.** The prompt box's Revise panel has a
  **🕘 Revision history**, per project: the prompt before, what you asked (with the
  guide, length and model), and the result once a suggestion comes back — marked
  applied, not applied, discarded, stopped or failed. Open one for the before → after
  diff, to ask the same thing again, or to put either text back in the prompt box
  (with ↶ Undo). The newest 200 are kept, in `projects/<project>/revisions.json`.
- **💬 Chat.** *💬 Chat* in the page header opens a conversation with the LLM chosen in
  ⚙ Settings → LLM. Attach pictures (up to 10 a message), a video (sent as a handful of
  its frames) or a text file; the reply appears as it's written. Chats are kept on the
  server, so one started on the desktop carries on from the phone.

- **One ⚙ Settings window, and no `.env` editing to get started.** *⚙ Settings* in the
  page header opens a single window with a tab per section: **Image / Video** (your
  ComfyUI servers), **LLM** (the LLM settings, moved in from their own window) and
  **Online providers** (API keys for cloud services). A fresh install needs no `.env`
  at all; it's now only for the optional extras (port, LAN access, password, folders).
- **Several ComfyUI servers.** Add as many as you use — this PC, a RunPod pod, another
  machine — each with a name, an address and a *Test* button. With more than one, a 🖥
  picker next to **Generate** chooses which runs the next job, and the last one used is
  remembered. A run stays tied to the server it was queued on (progress, previews,
  cancel, the finished file), so runs can be in flight on several at once; a local LLM
  only takes turns on the GPU with the ComfyUI on this PC. A server behind a login can
  be given a **Sign-in** — an access token (a login custom node such as ComfyUI-Login)
  or a username and password (a reverse proxy) — kept on the GENie machine and sent
  with every request to that server, the progress socket included.
- **kie.ai as an online provider.** Its key is entered once, under *Online providers*,
  and covers both the cloud image/video models and kie.ai's chat models — which switch
  on as soon as it's saved, no restart. In the LLM tab, **＋ Add…** now offers each
  server type directly, kie.ai included. `KIE_API_KEY` and `COMFYUI_URL` are no longer
  read from `.env`: if an existing `.env` has them, they're copied into
  `settings/generation.json` the first time this version starts, and changed in
  ⚙ Settings from then on.

- **Import from ComfyUI.** *Import a workflow from ComfyUI…* under the Model picker lists
  the workflows saved in ComfyUI's editor and copies a chosen one into
  `workflows/comfyui/`, converting it from the editor's graph format to API format
  (subgraphs, bypassed/muted nodes, Reroute and Get/Set nodes included) — no manual
  *Export (API)*. It's a one-way copy: ComfyUI's workflow is never modified and the copy
  doesn't follow later edits (the list flags one that changed; import again to refresh).
  A workflow that can't be converted faithfully — a node pack that isn't installed, say —
  is refused with the reason.
- **Searchable Model picker with folders.** The Model control opens a list you can
  search (every word must match; Enter takes the first hit), with ComfyUI workflows
  laid out as a collapsible folder tree — `comfyui/…` imports, `default/`, cloned
  repos — and the API models listed beneath. It opens on the selected model's folder.
- **Organize workflows from the Model picker.** Create, rename and delete folders, and
  rename, move, copy and delete workflows, from a ⋯ menu on each. `default/` is
  protected: nothing is created, changed or deleted there, and its workflows can only be
  copied out. Nothing is overwritten, deletes go to `workflows/.trash/` rather than being
  destroyed, and a moved or renamed workflow keeps its settings, model type and History
  runs.
- **LoRA info.** Each LoRA row has an ⓘ button (between the strength and ×) that opens
  your notes on that LoRA file: display name, description, URL (with an open link) and
  trigger phrases. Saved server-side in `settings/loras.json`, keyed by filename, so
  every workflow and device shares them; the button lights up when a file has notes.
- **Model types and a LoRA browser.** A **Model type** field under the Model picker
  labels any model — ComfyUI workflow or API model — e.g. "MiniMax H3" (saved per model
  in `settings/model-types.json`); a LoRA's ⓘ info takes the same label, suggested from
  the types already in use. **📚 Browse LoRAs** in the LoRAs section lists the installed
  LoRAs marked with the selected model's type by display name, with description and
  triggers, and adds one to the loadout in a click (tick "All installed LoRAs" to see
  every file).
- **Global saved prompts.** Tick **🌐 Global** in the saved-prompt editor and the prompt
  is listed in every project's Saved Prompts, after that project's own (marked
  "from <project>"). It stays stored in its home project, so edits, deletes and History
  links made from anywhere change the one prompt; only its home project reorders it.
- **✨ Revise with AI: Length, and a blank box applies the guide.** The prompt box's
  Revise panel has a **Length** (seconds) field the LLM paces the action to. With
  nothing typed, ✨ Revise reworks the prompt to fit the selected guide and/or length,
  keeping its content.
- **Qwen Image 2.1 Edit prompting.** A guide in
  [docs/QWEN-EDIT-PROMPTING.md](docs/QWEN-EDIT-PROMPTING.md) (from PixelDojo's Qwen
  Image 2.1 prompting guide, using the workflow's `<image1>` names), and **✨ Revise
  with AI** has a **Qwen Image 2.1 Edit guide**.
- **Seedance 2.5 prompting.** A guide in [docs/SEEDANCE-PROMPTING.md](docs/SEEDANCE-PROMPTING.md)
  (from Runway's Seedance 2.5 prompt guide, using kie.ai's `@Image1` / `@Video1` /
  `@Audio1` names). **＋ Seedance template** on the prompt box inserts a blank prompt
  for the selected mode: asset bindings, a summary, timed beats and a consistency
  line for references, or the first and last frames and the beats between them.
  **✨ Revise with AI** has a **Seedance 2.5 guide**. The reference-image hint shows
  the `@Image1` names on 2.5.
- **kie.ai's chat models as an LLM server.** ⚙ LLM settings → ＋ Add → type **kie.ai
  (cloud: Claude, GPT, Gemini…)** runs ✨ Build, Revise and Analyze on any of kie.ai's
  chat models — Claude (Opus 5.5, Sonnet 5.5, Haiku 5.5 …), GPT-6 / 6.1 / 5.6, Gemini 4
  Argon, 3.8 Flash and 3.1 Pro, Grok 4.7, Kimi K3 and DeepSeek V4.1 Flash — images
  included. It uses the `KIE_API_KEY` from `.env` unless the server has a key of its
  own. Being a cloud server, it never waits for ComfyUI or the GPU, and GENie retries
  kie.ai's occasional "Internal error" on its own. The temperature setting doesn't
  apply to it, and Max tokens applies only to Claude.
- **✏ Draw in the 🖼 Image editor.** A Crop / Draw switch; Draw gives a pen, line,
  arrow and box, an eraser, an eyedropper (💧 Pick, a colour from the picture), a size
  slider and a 12-colour palette (plus any colour from the system picker), with Undo
  (Ctrl+Z), Redo (Ctrl+Y) and Clear drawing. A stylus draws thicker the harder it's
  pressed. The drawing is a layer of its own over the image — the eraser only rubs out
  drawing, never the image — and is merged in when the edit is saved. The pen's
  colour, size and tool are remembered on the server, shared by phone and desktop.
  Works by touch on a phone; follows the image when flipped.
- **Zoom in the 🖼 Image editor.** Pinch with two fingers (or Ctrl + scroll / a
  trackpad pinch) to zoom up to 8× and move around, for fine cropping and drawing;
  ⤢ Fit zooms back out.
- **◐ Mask in the 🖼 Image editor.** Paint a mask (brush, filled box, eraser, with its
  own Undo / Redo / Clear) over the image, shown half see-through, and save it as a
  black-and-white PNG — white where painted, or **Invert** for black — to the Gallery,
  straight into the form's reference images (a ComfyUI workflow's first image input, or
  the Reference images list), or to the device. The mask is its own layer, apart from
  the drawing, and comes out the size of the crop box, so it lines up with the image
  as saved (flipped too).
- **Reference images for ✨ Revise with AI on the prompt box.** Drop, browse, paste or
  pick from the gallery up to 10 images under the instruction; the LLM sees them as
  <Picture 1>, <Picture 2> … and works what it sees into the revised prompt ("describe
  her outfit from the picture"). Dropped and pasted files are saved to the gallery
  like any reference. Needs a vision-capable model. **✓ Apply** also adds the images
  to the form's references (H3 image-to-video: the first, as its first frame) and
  renumbers each <Picture N> in the revised text to the image's place there.
- **＋ MiniMax template** on the prompt box: inserts a blank MiniMax Ref2Video prompt
  (subjects, summary, retention, shots, soundscape, music) at the cursor, with
  [bracketed] notes to write over. Ctrl+Z takes it back out. Shown only for MiniMax H3:
  kie.ai's three models and local workflows with its node (the shipped Basic and
  Advanced). Text-to-video and image-to-video get MiniMax's base format instead
  (integrated_multimodal_description, soundscape, music; image-to-video opens with the
  line that pins <Picture 1> as the first frame).

- **🎨 Effects in the ✂ Video editor.** Under the clips: PNG **overlay layers** — on
  the whole video or on one clip, stretched over the frame or placed in a corner, on
  an edge or in the centre, with size, margin and opacity, stacked in order; images
  are kept in `edited_videos/overlays` and offered again under **Reuse an overlay…**.
  **Brightness**, **Contrast** and **Saturation** sliders from -100 through 0 (as is) to
  +100 (twice as much; -100 is black, flat grey and black & white), a **Hue** shift of
  ±180°, and **resize** to a width, a height (the other follows) or
  both (**Fit** with bars, **Fill** with a crop, or **Stretch**). The player previews
  the overlays and colour changes; overlays keep their colour. Saved edit projects keep
  the effects, and an effect alone is enough to Save.
- **🧩 Local plugins.** Folders in `plugins/` (git-ignored; `PLUGINS_DIR` in `.env`)
  are loaded at startup: a `server.js` gets the app and the video editor's export
  engine, `public/client.js` and `public/style.css` are added to the page, and
  `window.GENie.videoEditor` lets a plugin add buttons to the editor and read its
  effects. A plugin that fails to load is skipped with a message.
- **⇆ Flip in the 🖼 Image editor.** Mirrors the image left to right, alone or with a
  crop (the crop box follows the picture); a flip alone is enough to Save. Reset
  unflips. Saved files are named `-flip` / `-crop-flip`.
- **Kling 4.0 (kie.ai)** — two new entries in the model dropdown, one per kie.ai model:
  - **Reference-to-video:** up to 10 reference images, 5 videos (≤ 30s total) and 3
    voices (the Reference audio list, sent as `@voice_1` …), 15 references at most in
    all; **Keep original sound** keeps a reference video's soundtrack.
  - **Keyframe-to-video:** first frame, up to 8 middle keyframes (the image list, in
    order) and a last frame; the total is capped by the duration (4 frames at 3s … 10
    at 9s+).
  - Both: 3–30s, 720p or 1080p, aspect ratio auto / 16:9 / 9:16 / 1:1 / 21:9, prompts
    up to 8,000 characters. Audio is native, so there is no audio / web search / NSFW
    switch.
  - **Prompting:** a guide in [docs/KLING-PROMPTING.md](docs/KLING-PROMPTING.md)
    (from Kuaishou's Kling 4 user guide, using kie.ai's `@image_1` / `@first_frame`
    names). **＋ Kling template** on the prompt box inserts a blank prompt for the
    selected mode, and **✨ Revise with AI** has a **Kling 4.0 guide**.
- **Wan 3.0 and Wan 3.0 Prime (kie.ai)** — two new entries in the model dropdown
  (`wan/3-0-video`, and the faster, pricier `wan/3-0-video-prime`; same parameters).
  The Image source toggle works as on Seedance 2.5: up to 10 reference images, 5
  videos and 5 audio clips (each kind ≤ 15s total; mention them as `Image1`, `Video1`,
  `Audio1`), or a first frame with an optional last frame and no references. 2–30s
  (reference video + output ≤ 30s), 480p / 720p / 1080p, aspect ratio adaptive / 16:9
  / 4:3 / 1:1 / 3:4 / 9:16, Generate audio and NSFW checker; no web search. API notes
  in [docs/kie-api/wan-3-0.md](docs/kie-api/wan-3-0.md).
- **Seedance 2.5 drafts.** A **Draft (480p preview)** checkbox sends `draft: true` — a
  cheap 480p preview (the resolution is pinned, Return last frame is off). A finished
  draft's History card gets **⇪ Finalize 1080p** for 7 days, which renders it at
  1080p through `bytedance/seedance-2-5-draft`; the new card keeps the draft's prompt
  and settings. Unrelated to the 📝 draft tag.

### Removed

- **Auto duration** on the Seedance video models. Kie accepted `duration: -1` but
  the runs failed on their side ("Internal Error") while the same request with a set
  length went through. Re-running an old Auto entry fills in the length field's
  current value instead.
- **Prompt groups.** The 📚 group picker in the prompt editor, the group blocks on the
  Saved Prompts tab (▶ on a group, **Render**, ＋ Next, Rename, Ungroup, group 🗑) and
  dragging cards into or out of a group are gone; ▶ on a card generates one prompt as
  before. Existing groups are dropped the first time their project is loaded — their
  prompts stay, in the same order, on their own. A ✨ Build with AI with breaks now
  saves its prompts one after another (`Title — 1/3`…) instead of as a group.
- **Follow my Rules** in ✨ Revise with AI (the saved-prompt editor and the quick
  revise under the prompt box). A revise no longer adds the ✨ Build form's Rules;
  builds still use them.

### Changed

- **History's Hide: checkboxes are now Filter: chips.** Click a chip to show only
  those cards (**+**), again to show everything but them (**−**), again to clear it;
  right-click goes straight to **−**. Besides Video, Image, Draft, Favorite and
  Cancelled there's a chip for every workflow auto-tag on the project's cards.
  Chips combine: every **+** tag must be on a card (Video and Image: either one),
  no **−** tag may be. Your old hidden tags carry over as **−** chips.

- **✨ Revise shows its model.** A line under the ✨ Revise button names the model and
  server it will use, and whether that's a local server or an API.

- **Seedance 2.5 prompt cap is 20,480 characters** (was 30,000), per kie.ai's current
  docs.

- **Runs in flight show in History whatever project is picked.** A card that's
  generating or queued stays in the list after you switch projects, labelled with its
  own project, and drops out of the other project's view once it finishes.

## [1.5.1] - 2026-10-19

### Fixed

- **A moved History card keeps its reference media.** References are Gallery items,
  and a moved card used to keep pointing at the old project's Gallery — so tidying
  that Gallery took them off the card. Now moving a card (one at a time or with
  ☑ Select) copies each reference it uses into the new project's Gallery and points
  the card at the copy; the original stays for anything else that uses it. Cards
  that share a reference share one copy, and moving a card back uses the original
  again. For cards moved before this, `npm run rehome-refs` (try `-- --dry-run`
  first) gives each card its own copies the same way.
- **Deleting a Gallery file asks first, and says what it breaks.** The × on the
  thumbnails in the reference pickers deleted the file at once — easy to take for
  "remove from this field" — and History cards that used it lost their reference.
  Both deletes now ask, with how many History cards use it as a reference.
- **kie.ai cards show their saved references.** They showed kie.ai's hosted copies,
  which expire after a few days; they now show the Gallery files GENie kept, and
  the hosted links only when no file is left.
- **Recover deleted references from ComfyUI.** `npm run recover-refs` (try
  `-- --dry-run` first) finds the file behind each reference a card lost: ComfyUI
  keeps a copy of every reference it was given, and the card's own output records
  which one. Each is put back in the Gallery under its old id, so the cards and
  saved prompts using it get it back. References only used in kie.ai runs can't be
  recovered this way.

## [1.5.0] - 2026-10-19

### Added

- **Project folders.** The header's project picker now opens a **Projects** browser
  where projects can be filed into folders and sub-folders, as deep as you like.
  **＋ Project** / **＋ Folder** add at the top level; a row's **⋯** renames, moves
  (⇄ Move to…) or deletes it, and a folder's adds a project or sub-folder inside it.
  On desktop, drag a project or folder onto a folder, or onto empty space for the top
  level. The search box finds a project by its name or any folder above it. The
  header shows the active project's folder path, and every project dropdown (History
  filter, Move to…) groups projects under their folder. Deleting a folder moves its
  contents up a level — no project is deleted, and folders never move files on disk.
  Folders live in `project-folders.json`; which ones are open is remembered on the
  server. A new project's name can be a path — `Clients/Acme/Spot 1` — to make the
  folders it needs at the same time.
- **Move many History cards at once.** **☑ Select** (beside the History filter) puts
  a checkbox on each card; tap a card or its box to pick it, Shift-click for a range.
  The bar that stays at the bottom picks the **Page**, **All** the filter shows (every
  page) or **None**, and **⇄ Move N to…** sends them — with their saved files — to
  any project. **📂 Browse projects…** opens the Projects window to pick the
  destination by folder (search works, and **＋ Project** there makes the project
  and moves the cards into it). **＋ New project…** in that list opens the Projects
  window's **New project** form: type a name, tap the folder it goes in (or ⌂ Top
  level, or **＋ Folder** to make one there), and **Create & move** makes it and moves
  the cards in one go. A / in the name makes folders too (`Acme/Spot 1`). Every other
  ＋ for a new project (the header, the Projects window, a folder's ⋯) uses the same
  form. Runs
  still generating can't be picked; a card whose file is in use stays selected to
  try again.
- **✨ Revise with AI on the prompt box.** Tell the LLM what to change in the prompt
  and it rewrites the text in place; pick a **Guide** for it to follow (the video
  prompt guide from ⚙ LLM settings, or a MiniMax H3 Ref2Video / Text2Video guide).
  The guide picked is remembered on the server.
- **📋 Paste media.** Ctrl+V with an image (or files copied in the file manager) on
  the clipboard drops them into a drop zone: the one under the mouse, the one whose
  field was last clicked, or the Gallery — inside an open dialog, that dialog's.
  Where the page may read the clipboard (localhost or HTTPS), image zones also get
  a **paste** link, for phones.
- **🖼 Image editor**, beside the video editor in the header, and as **✂ Crop** on
  History image cards and Gallery images. Open an image from the device or from
  GENie (History, Gallery, earlier crops), and crop it: drag inside the box to move
  it, a corner to resize it, or anywhere else to draw a new one (arrow keys nudge
  it). Lock it to a shape — Original, 1:1, 2:3, 3:4, 16:9, 9:16, 4:3, 3:2 — or leave
  it Free. **💾 Save** puts the crop in the project's `edited_images` folder (or,
  opened from a card, adds it to the card or replaces its image), **＋ Gallery** adds
  it as a reference image, and **Save as…** saves it on this device. The crop keeps
  the image's own format (PNG, JPEG or WebP) and full resolution.
- **Filters in the video editor's Import from GENie picker.** A search box (every
  word must be in the prompt, name or tags; a `-word` must not) and a chip for each
  source and tag in the list — draft, favorite, a workflow's auto-tags. Click a chip
  to show only those videos (**+**), again to hide them (**−**), again to clear it;
  right-click goes straight to hiding. Picks stay picked while filtered out, and the
  filters are remembered on the server, so they follow you to another device.
- **Video editor projects.** **💾 Save project** (or Ctrl+S) keeps the clips, their
  order, cuts and size/fit choices to come back to and add to; **📂 Open project…**
  lists them to open, rename (✎) or delete. Clips uploaded from your device are moved
  into the project's `edited_videos/sources` folder when first saved, so they outlive
  the temp folder's 12-hour sweep. Videos saved while a project is open (to
  edited_videos, a card or the Gallery) are listed in it under **Saved from this
  project**, to watch again or add back as a clip. The heading shows the open
  project, with • while it has unsaved changes. Projects are stored in
  `video-edits.json`.
- **⫽ Split here** (B) and **⧉ Duplicate** (D) in the video editor. Split cuts the
  clip on screen in two at the frame on screen — that frame starts the second part —
  so each part can be moved, cut or dropped on its own; duplicate puts a copy of a
  clip, cuts and all, right after it. Both share the original file, so nothing is
  uploaded or copied again.
- **The video editor's clips are a grid of cards** instead of one sideways-scrolling
  row: each shows a still of where the clip starts, its number and kept length, then
  its name and ◀ ▶ ⧉ × — and can be dragged to a new place. The grid wraps to the
  dialog's width and scrolls up and down past about two rows; ＋ Prepend and
  Append ＋ sit above it.
- **A second Generate bar under the prompt**, so a long form doesn't have to be
  scrolled to its end to run: Generate, ×count, preview mode, the price estimate and
  the ComfyUI stats line (with Free VRAM), all in step with the ones at the bottom —
  change either and both follow. It sits at the bottom of whichever prompt is on
  screen (kie.ai's, or a ComfyUI workflow's), under every prompt tab.
- **⏹ Cancel all queued** and **🧹 Clear all cancelled** above the History cards.
  Cancel all queued cancels every run still waiting in ComfyUI's queue and leaves
  the one generating now alone; Clear all cancelled deletes every cancelled / failed
  card of the project picked in the History filter. Each shows only when it has
  something to do, with a count.

### Changed

- **🗑 on a cancelled or failed History card deletes it straight away** — there's no
  output file to lose, so no confirmation.
- **Room to breathe on wide screens.** From 1200px wide the page is two columns under
  the header, each scrolling on its own and filling the window: the form (with
  ComfyUI stats and errors) on the left, and History on the right, one card per row
  and ending with the footer — split 60/40 in the form's
  favor. While History's column is narrow its cards stack as on a phone (media on
  top). Re-import, Re-run and Continue now scroll only
  the form's column, so History stays where you were. The video editor and its
  Import from GENie picker grow on big screens too. Phones and narrower windows are
  unchanged.

### Fixed

- Deleting a project no longer leaves empty `favorites/`, `drafts/` (and other)
  sub-folders behind in its `output` and `input` folders. A folder that still has a
  file in it is kept.

## [1.4.0] - 2026-10-14

### Changed

- **✨ Build with AI works in two steps, for every format.** *How many* is now **Shot
  count**: the model first writes only a shot list — that many shots, adding up to the
  **Duration** — shown under the form as editable shot cards. Add a **✂ break**
  between shots wherever a new prompt should start, then **✨ Write prompts**: the
  model writes the rest of each prompt (subjects, summary, retention, style,
  soundscape, music) around its shots, which go in exactly as you left them. Breaks
  make a prompt group, one prompt per run of shots; the automatic split every 15
  seconds and the variations count are gone. The shot list is kept on the server per
  project.
- **History cards are regrouped.** The top line holds the kind and workflow tags
  with **☆ favorite** and **📝 draft** as on/off chips, then the date. Under it, one
  row for the output — ⛶ Open, ✂ Edit video, ＋ Gallery (and ⛓ Continue / ↻ Re-roll
  for a chained workflow) — ending in a 🗑 delete icon (Ctrl+click still skips the
  confirmation) and a **⋯** menu holding the rarely used ▶ Re-run, Re-import and
  ⟳ Refresh. A second row holds where the card belongs: the linked saved prompt
  (✎ beside it edits that prompt) and the 📁 project. **⧉ Copy** moved into
  *Settings & full prompt*, beside the prompt it copies. A run with no output keeps
  Re-run and Re-import in view. Several videos on one card stack one above the other.
- **⇥ Last frame and 🎞 Frames are now part of the video editor.** History cards and
  Gallery videos have one **✂ Edit video** button instead (a menu on a card with
  several videos), which opens the editor on that video. Its **Frames** row does what
  the two buttons did: **＋ Pick frame** (Enter) and **⇥ Last frame** (L) pick stills,
  **Save to gallery** adds them as `<name>-f0001.png` / `<name>-last-frame.png`, and
  **⬇ Download** saves them as PNGs. Without ffmpeg you can still pick frames, at an
  assumed 24 fps, as before.

### Removed

- The "over 15s" warning under a MiniMax prompt's shots.

### Added

- **RTX video upscaling.** GENie recognizes NVIDIA's RTX Video nodes
  (comfyui_nvidia_rtx_nodes): **Super Resolution** (scale, quality, strength, image
  encoding), **Frame Generation** (frame-rate multiplier, mode, shot-change options,
  image encoding) and **Video HDR** (contrast, saturation, middle gray, peak luminance,
  output colorspace, debanding), each as its own section. A **Source Video** field on
  Get Video Components takes the video to process (upload or pick from the gallery);
  left empty, the workflow's own Load Video runs. The shipped `rtx_upscale` workflow
  wires its frame-rate multiplier from the Multiplier node, so the one control sets both
  the frames generated and Create Video's fps (source fps × multiplier). Frame
  Generation and Video HDR each have an on/off checkbox; with Frame Generation off,
  its Math Expression goes too and the video keeps the source's frame rate. With Video
  HDR off, Create Video encodes as sRGB for that run.
- **Auto-tags per workflow.** An **Auto-tags** field at the bottom of a ComfyUI
  workflow's form takes your own comma-separated tags (say `upscaled, video`); every run
  of that workflow gets them on its History card when it finishes. The list is kept in
  the workflow's server-side settings, so it's the same on every device, and saves as
  you edit it.

- **🎬 Previous scene** on a MiniMax prompt's subjects: tick **Previous scene** on a
  subject (or **＋ Add previous scene**) and pick a gallery image — usually the last
  frame of the clip before. It joins the references as `<previous_scene>` on that prompt
  only (its gallery key is left alone), as a reference for the staging and set, not a
  first frame. The definition, a `partially_preserved - keep the staging and the set:`
  retention line and Shot 1's "Continuing from the staging in `<previous_scene>`:" lead
  are filled in for you. **✨ Analyze scene** has a vision LLM write who stands where
  (by `<key>`, screen-left/right, facing whom), the room's fixed details and lighting
  into the retention line, and an opening staging sentence into Shot 1. **Next prompt**
  in a group keeps the subject but clears its frame for the new clip.

- **✂ Video editor**, in the header and as **✂ Edit video** on History cards and
  Gallery videos. Opened from a card, **💾 Add to card** saves the edit to the card as
  another video, and ticking **Overwrite the card's current video** replaces that video
  instead (after a confirmation; the old file is deleted, and ⟳ Refresh can still bring
  a generated original back). For a Gallery video the same choice adds a new Gallery
  video or replaces the file in place, so saved prompts using it get the edit.
  Deleting a card now removes all of its videos, and ⟳ Refresh keeps the ones the
  editor added. Open video files from your
  file explorer (or drop them in), or **📚 Import from GENie** — a picker of the
  project's History results, Gallery videos and earlier edits (tick **All projects**
  for the rest); imported videos are read where they are, not copied. Step through a
  clip frame by frame, then
  **Start here** / **End here** to trim its ends or **Mark in** / **Mark out** →
  **Cut selection** to remove a part from the middle. **Prepend** and **Append** add
  more clips before or after, from the same picker or from your device; the clip strip switches between them, reorders them (◀ ▶)
  and removes them (×), and each clip keeps its own cuts. Play previews the result,
  skipping what's cut and running on into the next clip. **Save** re-encodes it all
  as one file (H.264 MP4, near-lossless) in `output/<project>/edited_videos/`, where
  it shows up in the picker for further edits; a name that's taken gets `-2`, `-3`, …
  so no file is ever overwritten, and the videos you edit are never changed.
  **Save as…** asks where to put it instead — in browsers without a save dialog for
  web pages it goes to the browser's downloads. When clips differ in
  size or frame rate, a warning lists what will happen to each clip, with two choices:
  which clip the result takes its size and frame rate from (the largest, unless you
  pick one) and whether the others **Fit** inside it with black bars or **Fill** it and
  lose their edges — never stretched. A clip without sound gets silence. It adds nothing to the gallery or history. Needs ffmpeg on the PATH, or
  `FFMPEG_PATH` in `.env` — see [`docs/FFMPEG.md`](docs/FFMPEG.md) for installing it
  on Windows, macOS and Linux.
- **⧉ Copy** on a saved prompt's card copies the prompt as Generate would send it —
  compiled, `$variables` filled in and each `%wildcard%` picked afresh — for pasting
  somewhere else.
- **✨ Analyze images** in a MiniMax prompt's `subject_definitions`: a vision LLM looks
  at each reference image that has a `@key` and fills in that subject's definition and
  `retention_analysis`, keeping what you'd already written as its notes. **↶ Undo** puts
  it back. The Gallery's **Edit** dialog has it too, for the definition saved on the
  file. Choose its server and image size in ⚙ LLM settings.
- **CPU only** servers (⚙ LLM settings): a model kept in system RAM skips the GPU
  turn-taking with ComfyUI, runs while a video generates, and stays loaded — made for
  Analyze. **⏏ Unload model** on the server's settings frees its RAM. See
  [`docs/LLM.md`](docs/LLM.md).
- **llama.cpp server (GENie runs it)**, a new server type in ⚙ LLM settings: give it
  the path to `llama-server`, a model `.gguf`, its vision projector and a port, and
  GENie starts it when a job first needs the model and stops it to unload and on exit.
  With **CPU only** it runs with `--device none`, so the model and its projector use no
  VRAM — the recommended server for Analyze.
- **Qwen Image 2.1 Image Edit** ships as a default workflow. Load one or more images
  (up to 16) — each thumbnail shows the `<image1>`, `<image2>` tag to use in the
  prompt — with LoRAs, a custom output size, and pickers for the diffusion model, CLIP,
  VAE and the enhancer's LLM.
- **Prompt enhancers.** A workflow that rewrites the prompt with an LLM gets a
  **Prompt Enhancer** checkbox, and its History card keeps both the prompt you typed
  and the **enhanced prompt** the model was given (under *Settings & full prompt*, and
  in project exports). When the LLM returns nothing — it ran out of tokens while
  thinking, so the image was made from a blank prompt — the card says so; the
  enhancer's **Max length** and **Thinking** are in the form to fix it.
- **Subgraph exports are recognized.** The inner nodes of a subgraph (`459:474`-style
  ids) build the form like any others, and a value the subgraph fed to several inner
  inputs is one control that writes them all.
- Node recognition: `value_through` (follow a value through switches, text previews
  and Generate Text), `reports_text`, the `consumes` match predicate, and reference
  collections that count slots from 1 (`start`) or feed a second node (`mirrors`).
  Save Image (Advanced) exposes its filename prefix. See `node_types/README.md`.

### Fixed

- Save Video's **Codec** wrote to a key ComfyUI ignores; it now sets the real codec
  (`format.codec`), and Container and Codec list their choices.
- A workflow's core **Load Video** node shows in "Media in this workflow" (it names its
  input `file`, not `video`), and its file list fills from ComfyUI.
- A ComfyUI run with a Load Video no longer saves a copy of its source video as the
  run's first result.

## [1.3.0] - 2026-10-05

### Added

- **Prompt groups** replace shot sections. A group is a named sequence of whole saved
  prompts, each generated as its own clip with its own summary, subjects, retention
  and references. On the Saved Prompts tab a group is a collapsible block with
  numbered prompts; **▶** on its header makes Generate render every prompt in it, in
  order — one run and History card each, at that prompt's own length and with only
  its own images (on both ComfyUI and kie.ai) — and **Render** picks just one of them.
  The cost estimate adds up the group. **＋ Next** adds the next prompt as a copy of
  the last one's subjects, references, style and sound with a blank summary and
  shots; **✎ Rename** renames, **Ungroup** keeps the prompts but drops the group,
  **🗑** deletes the group and its prompts (after a confirm listing them), **▲ ▼**
  move the whole group. On phones these are full-size buttons. In the prompt editor, **📚** puts a prompt in a group, a new
  one, or none; dragging a card among a group's cards adds it, dragging it out
  removes it.
- **Build with AI writes long videos as a group.** A MiniMax build over 15 seconds
  is written clip by clip — each a complete prompt, shown the clips before it — and
  saved as a group, each prompt carrying only the images the model said that clip
  needs (renumbered from `<Picture 1>`). Each variation is its own group.

- **🎞 Frames.** A frame picker beside **⇥ Last frame** on History and Gallery video
  cards: step through the video one frame (or ten) at a time, scrub, or play and
  pause; pick any number of frames (they show as ticks on the scrubber and in a strip
  you can click to jump back to), then save them to the gallery as
  `<name>-f0001.png`… or download them. Frame rate and count come from ffprobe
  (new `/api/video/probe`), with an editable fallback. Keys: ←/→ (Shift for 10),
  Home/End, Space, Enter or S to pick, Esc to close. Each upload retries on its
  own if the connection drops, saved frames get a ✓, and Save only sends the frames
  that aren't in the gallery yet, so a retry never duplicates.
- **✨ Revise with AI**, in the saved-prompt editor. Say what to change ("make her
  lines teasing", "add a cut at 00:06 to a close-up", "slow the pacing") and the LLM
  rewrites the prompt as it stands in the editor, including unsaved edits, seeing
  its reference images. Works on Default, MiniMax H3 and MiniMax T2V prompts. The
  suggestion is shown as a word-level diff against the editor; **Apply to editor**
  puts it in, **Save changes** keeps it, and **↶ Undo** or Cancel throws it away.
  **Try again** asks for another take. **Follow my Rules** adds the project's
  Build-with-AI rules. It runs through the same queue and GPU turn-taking as a
  build, and a MiniMax section the reply leaves empty keeps its current text.

### Removed

- **Shot sections**, added earlier in this release (✂ in the shot editor, section
  headers, the Render-a-section picker). One prompt's shared summary and references
  couldn't fit every clip. Existing sectioned prompts are split into a prompt group
  the first time their project is loaded: one prompt per section, each a full copy
  of the original with that section's shots and length; the first keeps the History
  link.

### Changed

- **The Gallery shows cards, two to a row:** the preview on the left (click to view
  full size); the kind, @key, date, pixel size and video length on the right; and
  a row of actions along the bottom — **＋** use, **✎** edit, **Move to…** and
  **🗑** delete — in place of the icons that sat on each thumbnail. Delete now
  asks first. **Edit** opens a modal with the filename and the file's **@key**
  and **definition** — the same pair the saved-prompt editor edits. The
  "Pick from gallery" pickers inside reference fields keep the compact grid.
- **⇥ Last frame** on a gallery video and on a History video card saves the clip's
  final frame to the gallery as a PNG at the video's own resolution, ready to use
  as the next clip's first frame. It is read in the browser, so no ffmpeg is needed.
- **Seedance form rules match kie.ai's current API docs** (re-read 2026-10-01).
  - **Seedance 2.5:** first/last-frame mode now hides and leaves out reference video
    and audio (the API treats frames and references as mutually exclusive), and a
    last frame without a first frame is refused before submitting. Its reference
    limits are shown and checked as 30 images, 10 videos and 10 audio files, 30s
    total, 200MB per video; the prompt cap is 30,000 characters.
  - **Seedance 2 and 2 Fast** offer the **adaptive** aspect ratio.
  - **Auto duration** — a new checkbox on every Seedance video model sends
    `duration: -1` so the model picks the length (no cost estimate for those runs).
  - **Seedance 2 Fast / Mini:** Web search is left off a run that carries references
    or frames, since those models only accept it for text-to-video.
  - Reference counts and total reference-video seconds over a model's limit are
    refused before anything is uploaded.
  - The NSFW checker switch is unchanged: unchecked still sends
    `nsfw_checker: false`, which turns off kie.ai's filter but not the model
    provider's own moderation.
- **MiniMax shots hold a length, not a start time, and can be re-ordered.** Each
  shot in the saved-prompt editor — Shot 1 included — has a **Length** in seconds;
  the "At MM:SS.mmm" cut times in the compiled prompt are worked out from the order
  and the lengths before each shot. Drag a shot by its **⠿** grip or use **▲ ▼** to
  move it, and **×** removes any shot. The last shot's length can be left empty (it
  runs to the end), each card shows when it starts, and the shots' total is shown
  under the list. The editor's **Duration** field is gone for MiniMax prompts: the
  saved duration now follows the shots. Existing prompts are converted from their
  cut times when opened, and Build / Revise with AI now asks the LLM for each
  shot's seconds.
- **The kie.ai form remembers each model's settings.** Resolution, aspect ratio,
  duration, quality and output format are kept per model on the server
  (`settings/app.json`), so a page reload, or switching to a local workflow or
  another model and back, no longer resets them to the defaults — and the phone and
  every other browser see the same choices. An active prompt group's **Render** pick
  is kept there too. An open tab picks up changes made elsewhere when it is looked at
  again.
- **Every remembered choice is now shared across browsers.** The active project,
  last-used model, open prompt tab, each project's ▶ Active saved prompt, hidden
  History tags, live preview method and the prompt-carry lock moved from the
  browser's storage to the server (`settings/app.json`), so the phone and desktop
  open where the other left off. The page loads them as `settings.js` before the
  app starts; a value an older version stored in the browser is moved up the first
  time it's read.
- **Typing `<` in a prompt offers its tags.** The list under the caret (the one `%`
  and `$` open) shows the subjects in play (`<witch>`), the reference labels
  (`<Picture 1>`) and **dialogue**, which writes `<d>[English] </d>` and leaves the
  caret inside. In the saved-prompt editor it reads that prompt's references and
  subjects; in the Prompt tab, the form's references.
- **Build with AI writes long MiniMax prompts in sections.** With a **Duration**
  over 15 seconds, the LLM is told the video is made as separate clips of up to 15
  seconds (25s → 15 + 10) and numbers each shot's section; it is asked to open
  every section by re-establishing the scene, since each clip is generated on its
  own. A reply without section numbers is split automatically. Revise with AI
  keeps a prompt's sections.
- **Build / Revise with AI: a MiniMax reply that isn't MiniMax JSON is sent back to
  be fixed.** The LLM gets its own reply and is asked to repair the JSON — a
  text-only request, so the reference images aren't processed again — up to 3
  times. If it still can't be read, the reply is discarded and the prompt is
  written again; nothing malformed is saved.

### Added

- **Build with AI: Rules, and a form that follows you between browsers.** A
  **Rules** box sits under Theme for standing instructions (things to always do,
  never do, how to write dialogue…). They're added to the system prompt as firm
  rules that override the default guidance, and recorded on each saved prompt
  (`llm.rules`). The whole form — format, images, description, theme, rules, count,
  duration, title prefix — is now saved on the server per project
  (`projects/<slug>/llm-builder.json`) as you type, so the phone and every other
  browser open it as you left it; it no longer uses the browser's localStorage.
  **↺ Recent builds** refills the form from any of the project's last 20 builds.
  A project that has never had rules starts from the ones you used most recently.

- **Build with AI: Format.** The build dialog can now write **MiniMax H3**
  (reference-to-video) or **MiniMax T2V** (text-to-video) prompts as well as Default
  ones. The MiniMax formats have their own instructions and fill the structured
  fields — subjects, summary, retention, style, shots, soundscape, music — so each
  result opens in the MiniMax editor; T2V hides the image picker and takes no
  references. The last format picked is remembered.

- **✨ Build with AI.** A vision LLM writes prompts for you: on the Saved Prompts
  tab, pick images from the project's gallery (their click order becomes
  `<Picture 1>`, `<Picture 2>`, …), describe what should happen and the theme, and
  choose how many variations. Each one is saved as a Default prompt with the images
  as its references, and a gallery file's key and definition are passed along.
  Works with any OpenAI-compatible server. **⚙ LLM settings** has presets for
  LM Studio, text-generation-webui and Ollama, a model list with vision marked 👁,
  and an editable system prompt. Builds run on the server, so they survive a
  closed tab and can be started from the phone. See [docs/LLM.md](docs/LLM.md).
- **The LLM and ComfyUI take turns on the GPU.** A build waits for ComfyUI's queue
  to empty (plus a grace period), checks free VRAM against the model's size, and
  asks ComfyUI to unload its models when the LLM doesn't fit. A generation that
  starts, whether from GENie or from ComfyUI's own UI, unloads the LLM first. The
  build pauses and picks up the same prompt once ComfyUI is idle. The LLM is
  unloaded when the build finishes.
- **Variables.** A fourth tab beside Wildcards holds named blocks of text: write
  `$name` in any prompt — kie.ai, ComfyUI (every text field) or a saved prompt —
  and Generate swaps in its text. Each project has its own
  (`projects/<slug>/variables.json`); tick **Global** on one to share it with every
  project (`variables.json`), and a project's own variable wins over a global of
  the same name. Rows edit in place and save as you type. A value can hold
  `%wildcards%` and other `$variables`; an unknown variable, or one that uses
  itself, stops the run before anything is sent. `$5` and the like are left
  alone (a name starts with a letter or `_`). Typing `$` suggests variables, and
  they're highlighted green in the text (red when unknown). A deleted project's
  variables move to Default, like its saved prompts.

### Fixed

- A Default saved prompt with references of its own now sends them when it's the
  active prompt (loaded into the workflow's reference fields in order, like a MiniMax
  prompt), instead of sending its text alone with whatever the form held.

- **Wildcard highlighting and zoom on iPhone/iPad.** Highlights no longer drift
  off their words (iOS insets textarea text 3px, and enlarged other text in
  landscape), and tapping a field no longer leaves the page zoomed in.
- **Empty reference slots no longer break a run.** A workflow shared without its
  author's local reference file (`LoadImage` with an empty filename) made ComfyUI
  open its input _folder_ — "LoadImage: [Errno 13] Permission denied:
  …\ComfyUI\input" — on every run that didn't supply that reference. Blank
  slots are now unwired and dropped before the workflow is sent; slots with a real
  filename still run as exported.
- **A workflow's own media is now shown in the UI instead of loading invisibly.**
  A `LoadImage` (or audio/video loader) with a filename baked in fed every run
  with nothing on screen to say so, and failed outright when that file wasn't in
  your ComfyUI input folder. A **Media in this workflow** panel now lists each
  one: point it at another file in your input folder, or uncheck it to take it
  out of the run. A loader a reference field already covers is marked as such,
  since adding your own files there replaces it. Remembered per workflow and
  recorded on the History entry, so Re-import brings the same state back.
- **A workflow's own LoRAs are now shown in the UI instead of applying invisibly.**
  A workflow exported straight from ComfyUI carries its LoRAs in the graph, and
  GENie's LoRA panel only ever listed the ones you added — so the baked ones
  stacked underneath every run with nothing on screen to say so (and, if the file
  wasn't installed, failed validation with "Value not in list — lora_name"). They
  now head the LoRA list, tagged **in workflow**: change the file or strength and
  that node is rewritten, or uncheck it and the node is taken out of the graph
  for the run (its MODEL and CLIP wiring is reconnected around it). LoRAs you add
  are still spliced in on top, and the state is remembered per workflow.
- **A model the workflow names is found even when it sits in a subfolder.**
  ComfyUI lists a model by its path inside the models folder
  (`Minimax\h3.safetensors`), so a workflow naming the bare filename matched
  nothing and the dropdown quietly fell back to the _first installed model_ —
  which could be a completely different architecture, failing deep in the sampler
  ("SamplerCustomAdvanced: tuple index out of range") rather than up front. The
  same filename elsewhere in the tree is now used, when it's unambiguous.
- **A reference field says when the run would fall back to the workflow's own
  file.** An untouched reference field looks empty while the workflow's baked
  `LoadImage` still feeds the node, so it now reads "Nothing loaded here — the
  run uses what the workflow already has: 'she-hulk.webp'". It appears only when
  that file is really in your ComfyUI input folder, and goes as soon as you add a
  file of your own or uncheck the loader. A file the workflow names but you don't
  have is never warned about — your own selection simply replaces it.
- **The bundled workflows ship without file names.** Every model, CLIP, VAE and
  reference-image field in `workflows/default/` is now empty: the nodes are the
  workflow, the files are yours. GENie fills each dropdown from what ComfyUI has
  installed and drops empty reference slots from the graph, so a default runs
  without chasing someone else's files. What each was built against is recorded
  in `workflows/default/README.md`.
- **The bundled MiniMax H3 Ref2Video workflows no longer ask for files you don't
  have.** The Advanced workflow had a LoRA loader wired to one specific local
  `.safetensors`, which failed validation ("Value not in list — lora_name") for
  anyone else. It's gone: add LoRAs from the UI instead and GENie splices them in
  at generate time, as it does for every other workflow. Their baked reference
  images were cleared too.

## [1.2.0] - 2026-09-21

### Added

- **Add media straight to the gallery.** The Gallery panel has its own drop zone:
  drop images, videos or audio on it (or click to browse) and they're saved to
  the active project — no need to route them through a reference field or a
  History card. The panel is also available for every model now (including
  ComfyUI workflows and text-to-image models), since it's the project's media
  library rather than part of the reference fields.
- **MiniMax T2V saved prompts.** A second MiniMax format for text-to-video, per
  MiniMax's base prompt guide: the same style, cuts, soundscape and music fields
  as the MiniMax form, without references, subjects, summary or retention. It
  compiles to `integrated_multimodal_description`, `overall_soundscape` and
  `non_diegetic_music`. Create one with **＋ New MiniMax T2V prompt**, choose it
  as the format when saving, or switch an existing prompt with **⇄ To T2V** /
  **⇄ To MiniMax ref** in the editor.
- **Wildcards.** A third tab beside Saved Prompts holds named lists of values,
  grouped by category and shared by every project (`wildcards.json`). Write
  `%category:key%` in any prompt — kie.ai, ComfyUI (every text field) or a
  saved prompt — and each run picks one value at random; a ×N batch or queue
  gets fresh picks per run. A token used more than once in a run never repeats a
  value until the list is used up. `%category:key:1%` keeps its pick, so a later
  `%category:key%` in the same run reuses it. Values can contain tokens of their
  own, one level deep: a list used inside another can't hold tokens itself (so
  there are no loops), and the editor won't save one that would. An unknown or
  empty wildcard, or one nested too deep, stops the run before anything is sent.
  History shows the prompt as sent, and Re-import brings back the `%…%`
  template. Tokens copy with a click or go into the prompt with ＋ Insert.
  Typing `%` in any prompt box (including the saved-prompt editor) suggests
  categories and lists as you type; ↑/↓ and Enter or Tab to pick one. Tokens
  are highlighted in the text — tinted when the list exists, red when it doesn't
  (a typo, or a list that was deleted).
  On first start, `wildcards.json` is created from `default.wildcards.json`, a
  starter set of example lists (clothing, rooms, hair, dialogue) kept in the
  repo; your own `wildcards.json` stays out of git.

## [1.1.0] - 2026-09-19

### Added

- **Prompt lock (🔒): keep the prompt and references when switching models.** The
  kie.ai form and each ComfyUI workflow were separate forms, so switching from a
  local draft (e.g. MiniMax H3 on ComfyUI) to the cloud model for the final run
  left your prompt and reference images behind. Now, while the lock on the prompt
  is on (the default, remembered per browser), a switch between ComfyUI and
  kie.ai — or between two workflows — brings the prompt and the reference images,
  videos and audio with it, in order, so `<Picture N>` still points at the same
  file. What you carry beats a workflow's saved settings. An empty prompt or empty
  reference list never wipes the other side's. Resolution, duration and other
  settings stay per model. Hosted-URL references can't go to a local workflow;
  you'll see a note when one is left behind.
- **Saved Prompts.** A **💾 Save prompt** button on the prompt saves the prompt
  text, its reference images/videos/audio and the duration under a title you
  choose, per project (`projects/<project>/prompts.json`). The prompt's header is
  now two tabs, **Prompt** and **Saved Prompts**; the second lists the project's
  saved prompts as compact cards (filterable; the tab you were on is remembered
  across reloads), ordered Drupal-style by **weight**: lighter (lower) rises to
  the top, heavier sinks, default 0. Drag a
  card, or use its ▲ ▼ (Alt+↑/↓), to reorder — that renumbers the weights 0, 1,
  2… in the new order. Clicking a card opens an editor for its title, prompt,
  duration, weight and references — × drops one, and **＋ Add media** picks more
  from the project's gallery (click again to take one out) or uploads/drops new
  files straight into the prompt — with
  **Import** (into the current model or workflow — replaces the prompt,
  references and duration), **Duplicate**, **Move to…** / **Copy to…** another
  project and **Delete**. Works for kie.ai models and for a ComfyUI workflow's
  main prompt. References point at gallery files (nothing is duplicated); one
  deleted from the gallery shows as missing and is skipped on import. Deleting a
  project moves its saved prompts to Default.
- **Link a History card to a saved prompt.** A finished History card has a
  **📌 Saved prompt** dropdown: pick one of its project's saved prompts and that
  output (image, or video — it plays with sound on hover) becomes the prompt card's
  thumbnail, and shows in the prompt's editor under **Output**. Each prompt shows
  one take, so linking another replaces it; unlink from the dropdown or the
  editor. A duplicated or copied prompt starts unlinked; deleting the History
  entry drops the thumbnail. On a linked card, **📌 Re-import** restores the run's
  model and settings but takes the prompt text, references and duration from
  the saved prompt (its current version), and **✎ Edit prompt** opens that
  prompt's editor — even when the card is from another project.
- **Generate straight from a saved prompt.** Press **▶** on a saved-prompt card to
  make it the project's active prompt (remembered per browser). While the **Saved
  Prompts** tab is open, Generate (marked 📌) sends that prompt's text in place of
  the Prompt tab's; settings stay as the form has them, and your draft in the
  Prompt tab is untouched. A Default prompt sends only its text (references come
  from the form); a MiniMax prompt also loads its own references into the form's
  reference fields, in its order, since its `<Picture N>` labels are numbered from
  them. Switch back to the Prompt
  tab and Generate uses the textarea again. Works for kie.ai models and ComfyUI
  workflows. The run's History card links itself to the saved prompt once it has
  an output, so a failed or cancelled run never replaces the prompt's thumbnail.
- **Saved prompt formats: Default and MiniMax H3.** A saved prompt now has a
  format, and each format has its own edit form. **Default** is the plain text as
  before. **MiniMax H3** stores fields instead of text and compiles them into the
  six sections of MiniMax's full-reference prompt format whenever the prompt is
  used (Generate, Import, preview) — the compiled text isn't stored, so nothing is
  kept twice:
  - `subject_definitions` comes from the references' gallery key + definition
    (`<genie>, seen in <Picture 1>, is …`), plus subjects without an image typed
    on the prompt (e.g. `<new>`). Keys ignore case (`GENie` and `genie` are
    one subject; keys are stored lowercase), a definition typed on the prompt
    overrides the image's gallery one, and a definition that already starts with
    `<genie> is …` (or just `is …`) isn't doubled. Only subjects with a definition get
    a line: a reference whose key isn't defined anywhere (say a second image of
    a subject, cited as `@manuela_sheet` in `<manuela>`'s definition) is just an
    `@key` token.
  - **@key tokens:** write `@genie` anywhere in a MiniMax prompt to mean the
    reference file with that key; it compiles to its current label (`<Picture 1>`,
    or `<Picture 1> and <Picture 2>` for a key on several files), so re-ordering
    the references keeps every mention on the right file. A shot that mentions
    `@genie` counts as `<genie>` appearing in it.
  - The **reference media** (their thumbnails, key and definition boxes, and
    ＋ Add media) sit between subject_definitions and summary in this form, so the
    images are in view while you write the definitions.
  - `summary`: free text — you write the `[reference generation] …` prefix.
  - `retention_analysis`: written under each subject, right below its definition
    (e.g. `fully_preserved - …`); "(appears in [Shot N])" is added from which
    shots mention the subject's `<label>`, and `@shots` in the text becomes that
    same list (`[Shot 1], [Shot 3]`).
  - `detailed_description`: a style opening, Shot 1, and a list of **cuts** you add
    and remove, each with a time — compiled as `[Shot N] At 00:05.000, …`. Cuts
    keep themselves in time order: change a cut's time and it moves (and renumbers)
    into place when you finish typing.
  - `overall_soundscape` and `non_diegetic_music`.
    The editor shows the compiled prompt live. **＋ New MiniMax prompt** (Saved
    Prompts tab) starts one from the form's references; the Save dialog has a
    **Format** choice (picked for you when the text already has MiniMax sections);
    and **⇄ To MiniMax** / **⇄ To plain text** convert an existing prompt, splitting
    text on its section headers, `[Shot N]` markers and "At 00:15.000" paragraphs.
- **Subject key and definition on gallery media.** Each gallery file can now carry
  a key (e.g. `@genie`) and a definition of what it shows. Every reference in
  the saved-prompt editor has a key field and a definition box, saved with
  **Save changes**. They're stored on the gallery item, so every prompt using that
  file shares them. Groundwork for LLM-assisted prompting.

## [1.0.1] - 2026-09-17

### Added

- **MiniMax H3 (Hailuo 03) on kie.ai** — three new cloud models in the model
  dropdown: **text-to-video**, **image-to-video** (first and/or last frame) and
  **reference-to-video** (up to 9 images, 3 videos and 3 audio references). 4–15s
  clips at **768P or 2K** with native audio, so the form drops the Generate-audio,
  Web-search and NSFW-checker switches for these models, swaps in H3's own
  resolution tiers, and hides Aspect ratio for image-to-video (which has no such
  parameter). GENie also checks H3's input rules before submitting: image-to-video
  needs a frame, and reference-to-video needs an image or video reference — audio
  can't stand alone. API details are in [docs/kie-api/minimax-h3.md](docs/kie-api/minimax-h3.md).
- **Free VRAM** in the ComfyUI host-stats strip — unloads ComfyUI's models and clears
  its cache. With a run in flight it takes effect once that run finishes; the next
  run reloads its models.
- **Reset** on each recognized node's section header — puts that section's controls
  back to recommended values, never the workflow's own baked ones. The value comes
  from a new `recommended` field in `node_types/`, else ComfyUI's node default from
  `/object_info`; text clears, a dropdown takes its first choice, and a number with
  neither keeps its value. Controls locked by an armed continuation are left alone,
  and it asks first if a typed prompt would be wiped.
- **Model Sparse Attention** (ComfyUI core's `BlockSparseAttention`) is recognized,
  replacing the deprecated kijai `SolAttnPatch` entry. Its `method` is a DynamicCombo,
  so recognition now resolves the dotted inputs an API export stores for those
  (`selection.tau`) from the chosen option's schema.
- Spectrum MiniMax H3 exposes **model-aware mode** and its **risk threshold**.

### Changed

- A ComfyUI run that goes over its sampler steps twice now shows it on the card:
  **pass 1 of 2 · step 8/25** instead of **step 8/50**, with the bar and time left
  for the current pass. The time left used to assume the fast second pass took as
  long as the first. This applies to MiniMax H3 workflows using Spectrum with
  **Offline smoothing replay** on; other nodes can opt in through a new
  `progress_passes` field in `node_types/`.
- Extra LoRAs splice onto the workflow's model loader (or the last LoRA already
  stacked on it) instead of wherever the model chain was first found, so they sit
  **ahead of** MODEL patches like attention backends, sparse attention and Spectrum
  rather than between those and the sampler.
- A ComfyUI number input whose step `/object_info` doesn't describe now accepts
  decimals instead of being rounded to whole numbers by the browser.

## [1.0.0] - 2026-09-13

First versioned release. GENie is a local front-end and project manager for your own
ComfyUI, with kie.ai cloud models (Seedance video, Seedream images) as an optional
second path.

### Highlights

- **Zero-authoring ComfyUI workflows** — drop a raw _File → Export (API)_ `.json` in
  `workflows/` and the form is built from recognized nodes, one collapsible section
  per node. Support for a node type is a small JSON file in `node_types/`.
- **Projects, History and gallery** — every run (local or cloud) is filed per project
  with its prompt, settings, references and result, with Re-import, Re-run and Export.
- **Live runs** — sampler progress, latent previews, host CPU/GPU/VRAM stats, dynamic
  LoRAs, on/off toggles for optional patch nodes, and Continue for stateful workflows.
- **kie.ai cloud (optional)** — Seedance 2.5 / 2 / 2 Fast / 2 Mini and Seedream 5.0
  Lite / Pro, with a live credit balance and measured cost estimates.

### Added in the run-up to 1.0.0

- **Batches for kie.ai** — the ×N counter beside Generate queues up to 20 identical
  runs in one click. Reference media is uploaded once and shared by the batch, one
  task per run is created (spaced to stay under kie.ai's rate limit), and the cost
  estimate shows the batch total.
- **Runs without a kie.ai key** — GENie now starts and works as a ComfyUI-only
  front-end. The kie.ai models are listed but disabled with a hint, the credit pills
  are hidden, and kie.ai routes return a clear "no key configured" error.
- **New recognized nodes** — `PathchSageAttentionKJ`, `ModelAttentionBackend`,
  `SolAttnPatch`, `SpectrumApplyMiniMaxH3` and `VHS_VideoCombine`.
- **Recognition features** — a `node_types` entry can mark a node `bypassable` (and
  `bypassed_by_default`) so a raw export gets an on/off toggle; `BOOLEAN` inputs render
  as checkboxes; per-format widgets (VHS `crf` / `pix_fmt`) pick up their options and
  ranges from ComfyUI.
- **Version in the footer** — the page footer shows the running version and links
  here.

### Changed

- The Model dropdown lists **Local · ComfyUI** first, with the cloud models grouped
  under **kie.ai API**.
- The header balance is labelled **kie.ai credits**.
- Phone layout: the header stacks under the title, and page, form and section padding
  is thinner.
- A section's only control no longer repeats the section's name as its label (e.g.
  "Prompt" inside Prompt), and prompt boxes open at 15 rows.
- The "Prompt tags — …" summary under MiniMax H3 references is gone; each thumbnail
  still shows its tag.
- The shipped `MiniMax_H3_Ref2Video.json` workflow is now `MiniMax H3 Ref2Video Basic`,
  alongside a new `MiniMax H3 Ref2Video Advanced`. History runs of the old name can't
  be re-imported.

### Fixed

- The server exited at startup without `KIE_API_KEY`, although the docs called the
  key optional.
- A long ComfyUI workflow name (no spaces) widened the whole page on phones.
- The ComfyUI ×N and Preview controls, and the History header, ran off narrow screens.
- A failed run's long error message (e.g. kie.ai's "Timeout while downloading url=…")
  took over its History card and crushed the buttons beside it.

[Unreleased]: https://github.com/resiz3d/genie-ui/compare/v1.6.2...HEAD
[1.6.2]: https://github.com/resiz3d/genie-ui/compare/v1.6.1...v1.6.2
[1.6.1]: https://github.com/resiz3d/genie-ui/compare/v1.6.0...v1.6.1
[1.6.0]: https://github.com/resiz3d/genie-ui/compare/v1.5.1...v1.6.0
[1.5.1]: https://github.com/resiz3d/genie-ui/compare/v1.5.0...v1.5.1
[1.5.0]: https://github.com/resiz3d/genie-ui/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/resiz3d/genie-ui/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/resiz3d/genie-ui/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/resiz3d/genie-ui/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/resiz3d/genie-ui/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/resiz3d/genie-ui/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/resiz3d/genie-ui/releases/tag/v1.0.0
