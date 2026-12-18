import express from "express";
import { WebSocket } from "ws";
import { blankPersonalContent } from "./comfy-blank.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID, randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { spawn, execFile } from "node:child_process";
import os from "node:os";
import {
  loadNodeTypes,
  recognizeWorkflow,
  applyRecognizedValues,
  applySwaps,
  applyReferenceCollections,
  progressPasses,
} from "./comfy-recognize.js";
import { graphToApi } from "./comfy-graph.js";
import { createLlm } from "./llm.js";
import { registerVideoEditor } from "./video-editor.js";
import { loadPlugins } from "./plugins.js";
import { registerImageEditor } from "./image-editor.js";
import { rehomeEntryRefs } from "./gallery-refs.js";
import "dotenv/config";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// The release number lives in package.json alone (see CHANGELOG.md); the startup log
// and the page footer read it from here.
const APP_VERSION = (() => {
  try {
    return (
      JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8"))
        .version || ""
    );
  } catch {
    return "";
  }
})();

const API_BASE = "https://api.kie.ai/api/v1/jobs";
const UPLOAD_URL = "https://kieai.redpandaai.co/api/file-stream-upload";
const CREDITS_URL = "https://api.kie.ai/api/v1/chat/credit";
// Optional: without a key GENie is a pure ComfyUI front-end. The key is entered in the
// app (⚙ Image/Video settings, or a kie.ai server in ⚙ LLM settings) — see kieKey().
const PORT = process.env.PORT || 3000;
// Network interface to bind. Default 127.0.0.1 = this PC only. Set HOST=0.0.0.0
// in .env to also accept connections from other devices on your home network
// (see the security warning printed at startup).
const HOST = process.env.HOST || "127.0.0.1";
// Optional password gate. When APP_PASSWORD is set in .env, every page/route
// (UI, API, and saved media) requires signing in first; unset = no auth.
const APP_PASSWORD = process.env.APP_PASSWORD || "";
const AUTH_ENABLED = APP_PASSWORD.length > 0;

// Media folders — INPUT_DIR holds saved reference media (the gallery), OUTPUT_DIR
// holds generated results. Override via .env; a relative value resolves against the
// app root, an absolute path is used as-is. Per-project subfolders live inside each.
// The legacy VIDEO_DIR / IMAGES_DIR names are still honored as a fallback.
const OUTPUT_DIR = path.resolve(
  __dirname,
  process.env.OUTPUT_DIR || process.env.VIDEO_DIR || "output",
);
const INPUT_DIR = path.resolve(
  __dirname,
  process.env.INPUT_DIR || process.env.IMAGES_DIR || "input",
);
// Where "Export" writes shareable, self-contained history bundles (one subfolder
// per export). Override via EXPORTS_DIR; created on demand, not at startup.
const EXPORTS_DIR = path.resolve(
  __dirname,
  process.env.EXPORTS_DIR || "exports",
);
const HISTORY_FILE = path.join(__dirname, "history.json");
const IMAGES_FILE = path.join(__dirname, "images.json");
const PROJECTS_FILE = path.join(__dirname, "projects.json");
// Folders for organising the project list: [{ id, name, parentId, createdAt }], a
// tree by parentId (null = top level). A project's folderId puts it in one. Purely
// organisational — a project's media folders on disk never move.
const PROJECT_FOLDERS_FILE = path.join(__dirname, "project-folders.json");
// Wildcards (shared by every project): named lists a prompt picks from at random.
const WILDCARDS_FILE = path.join(__dirname, "wildcards.json");
// Global variables ($name, shared by every project); each project also keeps its own
// in <PROJECT_DATA_DIR>/<slug>/variables.json.
const VARIABLES_FILE = path.join(__dirname, "variables.json");
// Per-project data that isn't media: <PROJECT_DATA_DIR>/<slug>/prompts.json holds the
// project's saved prompts. Keyed by slug like the media folders (slugs survive renames).
const PROJECT_DATA_DIR = path.resolve(
  __dirname,
  process.env.PROJECT_DATA_DIR || "projects",
);

// --- ComfyUI (optional local backend) -------------------------------------
// Point at a running ComfyUI instance to run local workflows from the UI.
// WORKFLOWS_DIR holds raw ComfyUI API-format .json exports — drop one in and GENie
// builds the form from its recognized nodes (see node_types/). No authoring needed.
// See docs/COMFYUI.md.
// Workflows load from two places: WORKFLOWS_DIR itself (the user's custom
// workflows) and its `default/` subfolder (the ones GENie ships). A custom file
// overrides a shipped default of the same name. Workflows in *subfolders* of
// WORKFLOWS_DIR — e.g. a workflow repo cloned into workflows/<repo>/ — are listed
// too and addressed by their relative path, while top-level and shipped ones keep
// their bare filename, which is what every history entry written before subfolders
// existed uses.
const WORKFLOWS_DIR = path.resolve(
  __dirname,
  process.env.WORKFLOWS_DIR || "workflows",
);
const WORKFLOWS_DEFAULT_DIR = path.join(WORKFLOWS_DIR, "default");
// Per-workflow config (chosen model/LoRA/VAE/sampler + the dynamic LoRA list),
// stored server-side so it's shared across devices (incl. the phone over LAN).
const COMFY_SETTINGS_DIR = path.resolve(
  __dirname,
  process.env.COMFY_SETTINGS_DIR || "settings/comfy",
);

// --- image/video generation settings (settings/generation.json) ---------------
// Where generations run, set up in the app (⚙ Image/Video settings) rather than .env:
//   comfy.instances — the ComfyUI servers: [{ id, name, url, auth? }] (this PC, a RunPod
//                     pod…). `auth` is the sign-in a protected one asks for:
//                     { type: "bearer", secret } or { type: "basic", username, secret }.
//                     ComfyUI has no password of its own; a login custom node or a
//                     reverse proxy in front of it adds one. Secrets stay on this server.
//   comfy.activeId  — the one last picked next to Generate
//   kieApiKey       — the kie.ai key for the cloud models (never sent to the browser)
//   videoUpscalers  — { ids, defaultId }: what History's ⇧ Upscale offers (⚙ Video Upscalers)
// Git-ignored like the rest of settings/. The first time it's needed, a KIE_API_KEY /
// COMFYUI_URL left in .env by an older version is copied in; after that .env isn't read
// for either.
const GEN_SETTINGS_FILE = path.join(COMFY_SETTINGS_DIR, "..", "generation.json");
const DEFAULT_COMFY_URL = "http://127.0.0.1:8188";
function cleanComfyUrl(u) {
  let s = String(u || "").trim().replace(/\/+$/, "");
  if (s && !/^https?:\/\//i.test(s)) s = `http://${s}`;
  return s.slice(0, 300);
}
function normalizeGenSettings(raw) {
  const seen = new Set();
  const instances = [];
  for (const x of Array.isArray(raw?.comfy?.instances) ? raw.comfy.instances : []) {
    const url = cleanComfyUrl(x?.url);
    const id = String(x?.id || randomUUID()).slice(0, 60);
    if (!url || seen.has(id) || instances.length >= 20) continue;
    seen.add(id);
    const name = String(x?.name || "").trim().slice(0, 60) || `ComfyUI ${instances.length + 1}`;
    const inst = { id, name, url };
    const type = x?.auth?.type;
    const secret = String(x?.auth?.secret || "").slice(0, 2000);
    const username = String(x?.auth?.username || "").trim().slice(0, 200);
    if (type === "bearer" && secret) inst.auth = { type, secret: secret.trim() };
    else if (type === "basic" && (username || secret)) inst.auth = { type, username, secret };
    instances.push(inst);
  }
  if (!instances.length)
    instances.push({ id: "local", name: "Local ComfyUI", url: DEFAULT_COMFY_URL });
  const activeId =
    instances.some((i) => i.id === raw?.comfy?.activeId) ? raw.comfy.activeId : instances[0].id;
  return {
    kieApiKey: String(raw?.kieApiKey || "").trim().slice(0, 500),
    comfy: { instances, activeId },
    videoUpscalers: normalizeVideoUpscalers(raw?.videoUpscalers),
  };
}
// The History card's ⇧ Upscale: which upscalers it offers, and the one its button runs.
// Each is "kie:<tier>" (kie.ai's Video Upscaler at 1080P / 2K / 4K) or "comfy:<file>"
// (a workflow in workflows/, its video field given the card's video). Never set, it's
// the three kie.ai tiers with 2K the default — what the card offered before there was
// a choice. An empty list takes the control off the cards.
const KIE_UPSCALE_TIERS = ["1080P", "2K", "4K"];
const DEFAULT_VIDEO_UPSCALERS = {
  ids: KIE_UPSCALE_TIERS.map((t) => `kie:${t}`),
  defaultId: "kie:2K",
};
function normalizeVideoUpscalers(raw) {
  if (!raw || !Array.isArray(raw.ids)) return { ...DEFAULT_VIDEO_UPSCALERS };
  const ids = [];
  for (const x of raw.ids) {
    const id = String(x || "").slice(0, 400);
    const ok =
      (id.startsWith("kie:") && KIE_UPSCALE_TIERS.includes(id.slice(4))) ||
      (id.startsWith("comfy:") && id.length > 6);
    if (ok && !ids.includes(id) && ids.length < 50) ids.push(id);
  }
  const defaultId = ids.includes(raw.defaultId) ? raw.defaultId : ids[0] || null;
  return { ids, defaultId };
}
let genSettingsCache = null;
function readGenSettings() {
  if (genSettingsCache) return genSettingsCache;
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(GEN_SETTINGS_FILE, "utf8"));
  } catch {
    /* first run */
  }
  if (!raw) {
    const envKey = (process.env.KIE_API_KEY || "").trim();
    const envUrl = cleanComfyUrl(process.env.COMFYUI_URL);
    const kieApiKey = /^(|your_api_key_here)$/.test(envKey) ? "" : envKey;
    raw = {
      kieApiKey,
      comfy: { instances: envUrl ? [{ id: "local", name: "ComfyUI", url: envUrl }] : [] },
    };
    if (kieApiKey || envUrl) {
      try {
        writeGenSettings(raw);
        console.log(
          "  Copied the kie.ai key / ComfyUI address from .env into settings/generation.json —\n" +
            "  change them in the app from now on (⚙ Image/Video settings); .env is no longer read for them.\n",
        );
      } catch (err) {
        console.error("Couldn't save settings/generation.json:", err.message);
      }
    }
  }
  return (genSettingsCache = normalizeGenSettings(raw));
}
function writeGenSettings(s) {
  const clean = normalizeGenSettings(s);
  fs.mkdirSync(path.dirname(GEN_SETTINGS_FILE), { recursive: true });
  fs.writeFileSync(GEN_SETTINGS_FILE, JSON.stringify(clean, null, 2));
  genSettingsCache = clean;
  return clean;
}
const comfyInstances = () => readGenSettings().comfy.instances;
// The server with this id; without one (or once it's been removed), the active one.
function comfyInstance(id) {
  const c = readGenSettings().comfy;
  return (
    (id && c.instances.find((i) => i.id === id)) ||
    c.instances.find((i) => i.id === c.activeId) ||
    c.instances[0]
  );
}
const activeComfyUrl = () => comfyInstance().url;
// The sign-in a server asks for, as request headers ({} for an open one).
function comfyAuthHeaders(inst) {
  const a = inst?.auth;
  if (a?.type === "bearer") return { Authorization: `Bearer ${a.secret}` };
  if (a?.type === "basic")
    return {
      Authorization: `Basic ${Buffer.from(`${a.username}:${a.secret}`).toString("base64")}`,
    };
  return {};
}
// fetch() for anything on a ComfyUI server: finds whose address the URL is under (the
// longest, should one sit under another) and adds that server's sign-in. Any other URL
// — a kie.ai result link, say — goes out untouched.
function comfyFetch(url, opts = {}) {
  const u = String(url);
  let inst = null;
  for (const i of comfyInstances())
    if ((u === i.url || u.startsWith(`${i.url}/`)) && i.url.length > (inst?.url.length || 0)) inst = i;
  const auth = comfyAuthHeaders(inst);
  if (!auth.Authorization) return fetch(url, opts);
  return fetch(url, { ...opts, headers: { ...auth, ...(opts.headers || {}) } });
}
// Which server a queued prompt went to: remembered when it's queued, and on its History
// entry (`comfyInstanceId`) for after a restart. Entries from before there were several
// have none and fall to the active one.
const comfyPromptInstance = new Map(); // promptId → instance id | null
function comfyForPrompt(promptId) {
  let id = comfyPromptInstance.get(promptId);
  if (id === undefined) {
    try {
      id = readJson(HISTORY_FILE).find((e) => e.taskId === promptId)?.comfyInstanceId || null;
    } catch {
      id = null;
    }
    if (comfyPromptInstance.size > 500) comfyPromptInstance.clear(); // bounded; history keeps it
    comfyPromptInstance.set(promptId, id);
  }
  return comfyInstance(id);
}
// The ComfyUI that shares this PC's GPU with a local LLM (see llm.js): the first one on
// a loopback address — or, with a single server set up, that one, as it always was. A
// second server elsewhere (RunPod) never makes the LLM wait or unload.
const isLoopbackUrl = (u) => /^https?:\/\/(localhost|127\.|\[::1\])/i.test(u);
function gpuComfyUrl() {
  const all = comfyInstances();
  return all.find((i) => isLoopbackUrl(i.url))?.url || (all.length === 1 ? all[0].url : null);
}
// The kie.ai key: the one in ⚙ Image/Video settings, else a kie.ai LLM server's own —
// entering it in either place switches the cloud models on.
function kieKey() {
  return readGenSettings().kieApiKey || llm.kieSourceKey();
}

// Data-driven node recognition library. Each node_types/*.json describes which of a
// node's inputs become form controls, so a raw ComfyUI export drives the form.
// See comfy-recognize.js and node_types/README.md.
const NODE_TYPES_DIR = path.resolve(
  __dirname,
  process.env.NODE_TYPES_DIR || "node_types",
);
// Live latent previews. ComfyUI honors extra_data.preview_method per prompt, so
// previews work on any workflow with no workflow-JSON edits and no ComfyUI launch
// flags. COMFY_PREVIEW_METHOD=off is a hard kill switch whatever a browser asks for.
const COMFY_PREVIEW_METHOD = (
  process.env.COMFY_PREVIEW_METHOD || "auto"
).toLowerCase();
const PREVIEW_METHODS = new Set(["none", "auto", "latent2rgb", "taesd"]);

// "Preview: HQ" (👁 "kj") on a video run: KJNodes' Model Preview Override goes on the
// model wire into every sampler / guider (one per distinct model source), so the run
// card shows its preview — larger, true-colour with a tiny VAE, and a looping clip —
// even though the workflow doesn't carry the node. Only for a graph that saves a video
// and has a sampler, without an override of its own, and only when ComfyUI has
// KJNodes; otherwise nothing changes and the stock preview is used.
// Its settings are the form's "Live Preview (HQ)" section (kjPreviewTokens), which
// shows while HQ is picked; anything not set falls back: the tiny VAE to taeh3 for
// MiniMax H3 (the one video tiny VAE that matches a model GENie runs) else none, and
// frames / fps (0) to the 👁 frames menu beside Generate.
const KJ_SAMPLER_CLASSES = /^(KSampler|KSamplerAdvanced|SamplerCustom)$|Guider$/;
const KJ_VIDEO_OUTPUTS = new Set([
  "SaveVideo",
  "CreateVideo",
  "VHS_VideoCombine",
  "SaveWEBM",
  "SaveAnimatedWEBP",
  "SaveAnimatedPNG",
]);
// Whether HQ would add the override to this (untouched) workflow.
function kjPreviewApplies(workflow) {
  const nodes = Object.values(workflow || {});
  if (nodes.some((n) => n?.class_type === "ModelPreviewOverrideKJ")) return false; // it has its own
  if (!nodes.some((n) => KJ_VIDEO_OUTPUTS.has(n?.class_type))) return false;
  return nodes.some(
    (n) =>
      KJ_SAMPLER_CLASSES.test(n?.class_type || "") &&
      Array.isArray(n.inputs?.model) &&
      n.inputs.model.length === 2,
  );
}
function kjTinyVaeDefault(workflow, spec) {
  const choices = spec?.input?.optional?.tiny_vae?.[1]?.options || [];
  const isH3 = Object.values(workflow || {}).some((n) => /minimax_?h3/i.test(n?.class_type || ""));
  return isH3 && choices.includes("taeh3.safetensors") ? "taeh3.safetensors" : "none";
}
// The "Live Preview (HQ)" section's controls, named like the section a workflow with
// its own override shows (node_types/minimax_h3_upscale.json), so the saved values and
// the form code are shared. `nodeMap` gets where /object_info describes each, for the
// usual enrichment; frames and fps point nowhere so 0 ("follow the 👁 menu") isn't
// held to the node's minimum of 1.
const KJ_PREVIEW_GROUP = {
  key: "__kjpreview",
  label: "Live Preview (HQ)",
  collapsed: true,
  note:
    "Added on the fly by Preview: HQ. This workflow doesn't have KJNodes' Model Preview Override, so GENie adds it to each run while HQ is picked. The workflow file itself isn't changed.",
};
function kjPreviewTokens(workflow, spec, nodeMap) {
  const t = (name, input, label, control, width, order, def) => {
    nodeMap.set(name, { id: "__kjpreview", classType: "ModelPreviewOverrideKJ", input });
    return {
      name,
      default: String(def),
      options: [],
      width,
      order,
      role: null,
      type: null,
      pin: false,
      label,
      control,
      recommended: def,
      group: KJ_PREVIEW_GROUP,
      recognized: true,
      inputKey: input,
      nodeId: "__kjpreview",
    };
  };
  return [
    t("kjpreview_tiny_vae", "tiny_vae", "Tiny VAE (true-colour decode)", "combo", "full", 65.01, kjTinyVaeDefault(workflow, spec)),
    t("kjpreview_max_resolution", "max_resolution", "Max size (px, 0 = full)", "number", "1/3", 65.02, 1024),
    t("kjpreview_jpeg_quality", "jpeg_quality", "JPEG quality", "number", "1/3", 65.03, 80),
    t("kjpreview_fps", "__menu_fps", "Clip fps (0 = 👁 menu)", "number", "1/3", 65.04, 0),
    t("kjpreview_frames", "__menu_frames", "Frames per preview (1 = still, 0 = 👁 menu)", "number", "1/2", 65.05, 0),
    t("kjpreview_suppress", "suppress_default_preview", "Hide the stock preview", "toggle", "1/2", 65.06, true),
  ];
}
async function injectKjPreview(workflow, comfyUrl, { animated = false, fps = 12, values = {} } = {}) {
  if (!kjPreviewApplies(workflow)) return false;
  let info = null;
  try {
    info = await getObjectInfo(false, comfyUrl);
  } catch {
    return false; // unreachable — queueing reports that itself
  }
  const spec = info?.ModelPreviewOverrideKJ;
  if (!spec) return false;
  const v = values || {};
  const num = (x, lo, hi, dflt) => {
    const n = Math.round(Number(x));
    return Number.isFinite(n) && n >= lo ? Math.min(hi, n) : dflt;
  };
  const tinyChoices = spec.input?.optional?.tiny_vae?.[1]?.options || [];
  const tinyVae =
    tinyChoices.includes(v.kjpreview_tiny_vae) ? v.kjpreview_tiny_vae : kjTinyVaeDefault(workflow, spec);
  const frames = num(v.kjpreview_frames, 1, 1024, animated ? 1024 : 1); // it spreads them over the latent's frames
  const clipFps = num(v.kjpreview_fps, 1, 60, Math.min(60, Math.max(1, Math.round(fps) || 12)));
  const suppress =
    v.kjpreview_suppress === undefined ? true : v.kjpreview_suppress === true || v.kjpreview_suppress === "true";
  let next = Math.max(0, ...Object.keys(workflow).map(Number).filter(Number.isFinite)) + 1;
  const bySource = new Map(); // "id:slot" of the model feeding a sampler → override id
  for (const n of Object.values(workflow)) {
    if (!KJ_SAMPLER_CLASSES.test(n?.class_type || "")) continue;
    const m = n.inputs?.model;
    if (!Array.isArray(m) || m.length !== 2) continue;
    const key = `${m[0]}:${m[1]}`;
    let id = bySource.get(key);
    if (!id) {
      while (workflow[String(next)]) next++;
      id = String(next++);
      workflow[id] = {
        class_type: "ModelPreviewOverrideKJ",
        inputs: {
          model: [m[0], m[1]],
          max_resolution: num(v.kjpreview_max_resolution, 0, 8192, 1024),
          jpeg_quality: num(v.kjpreview_jpeg_quality, 30, 100, 80),
          suppress_default_preview: suppress,
          preview_frames: frames,
          preview_fps: clipFps,
          tiny_vae: tinyVae,
        },
        _meta: { title: "Model Preview Override (GENie HQ preview)" },
      };
      bySource.set(key, id);
    }
    n.inputs.model = [id, 0];
  }
  return bySource.size > 0;
}

function comfyPreviewMethod(requested) {
  if (COMFY_PREVIEW_METHOD === "off" || COMFY_PREVIEW_METHOD === "none")
    return "none";
  const want = String(requested || "").toLowerCase();
  if (want === "off") return "none";
  if (PREVIEW_METHODS.has(want)) return want;
  return PREVIEW_METHODS.has(COMFY_PREVIEW_METHOD) ? COMFY_PREVIEW_METHOD : (
      "auto"
    );
}

// Guard for routes that call kie.ai: without a key they'd only bounce off its auth.
function requireKieKey(req, res, next) {
  if (kieKey()) return next();
  res
    .status(400)
    .json({
      code: 400,
      msg: "No kie.ai API key yet — add one in ⚙ Image/Video settings to use the kie.ai models.",
    });
}

fs.mkdirSync(OUTPUT_DIR, { recursive: true });
fs.mkdirSync(INPUT_DIR, { recursive: true });
fs.mkdirSync(WORKFLOWS_DIR, { recursive: true });

// Last-resort safety net: this is a local, single-user tool, so a stray error in one
// request (a Windows EPERM on a file move, a flaky fetch) should be logged, not allowed
// to crash the whole server and drop every in-flight generation. Individual handlers
// still do their own error handling; this only stops an escaped async error from
// killing the process.
process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection (kept the server alive):", reason);
});
process.on("uncaughtException", (err) => {
  console.error("Uncaught exception (kept the server alive):", err);
});

// --- json file helpers ----------------------------------------------------
function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return [];
  }
}
function writeJson(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

// Persist a single history entry without clobbering concurrent changes to OTHER
// entries: re-read the file and replace just this one by id, rather than writing back
// a whole-array snapshot that may be stale. `fallback` is the caller's snapshot, used
// only if the entry has somehow vanished from the file (it's written as-is then).
function saveHistoryEntry(entry, fallback) {
  const latest = readJson(HISTORY_FILE);
  const idx = latest.findIndex((e) => e.id === entry.id);
  if (idx >= 0) {
    latest[idx] = entry;
    writeJson(HISTORY_FILE, latest);
  } else if (fallback) {
    writeJson(HISTORY_FILE, fallback);
  }
}

// --- projects ---------------------------------------------------------------
function ensureDefaultProject() {
  const projects = readJson(PROJECTS_FILE);
  if (!projects.some((p) => p.id === "default")) {
    projects.unshift({
      id: "default",
      name: "Default",
      slug: "default",
      createdAt: new Date().toISOString(),
    });
    writeJson(PROJECTS_FILE, projects);
  }
  return projects;
}

// Resolve a projectId to a project, falling back to Default.
function resolveProject(projectId) {
  const projects = ensureDefaultProject();
  return (
    projects.find((p) => p.id === projectId) ||
    projects.find((p) => p.id === "default")
  );
}

// Delete a folder if nothing but empty folders is inside it. Best-effort: anything
// that can't be read or removed is left alone.
function removeEmptyDirs(dir) {
  let names;
  try {
    names = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const d of names) if (d.isDirectory()) removeEmptyDirs(path.join(dir, d.name));
  try {
    fs.rmdirSync(dir); // fails (and is skipped) unless it's empty now
  } catch {}
}

function slugify(name, projects) {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "project";
  let slug = base;
  let n = 2;
  while (projects.some((p) => p.slug === slug)) slug = `${base}-${n++}`;
  return slug;
}

// Move a gallery entry's file into another project's subfolder and fix its paths.
function moveGalleryEntry(entry, targetSlug) {
  const fileName = path.basename(entry.storedName);
  const from = path.join(INPUT_DIR, entry.storedName);
  const newStored = `${targetSlug}/${fileName}`;
  const to = path.join(INPUT_DIR, newStored);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  if (fs.existsSync(from)) fs.renameSync(from, to);
  entry.storedName = newStored;
  entry.localUrl = `/input/${newStored}`;
}

// Where an entry's saved output file(s) live inside their project folder:
//   favorites      -> favorites/ (always wins, image or video)
//   image outputs  -> images/    (images have no draft split)
//   draft videos   -> draft/
//   other videos   -> the project root
// Returned as a leading-slash path fragment ("" for the project root).
function outputSubfolder(entry) {
  if (entry.favorite) return "/favorites";
  if (entryIsImage(entry)) return "/images";
  return entry.draft ? "/draft" : "";
}

// Move a history entry's saved output file(s) into the target project's subfolder,
// nesting images under images/ and draft videos under draft/ (so they stay out of
// the way of the hi-def videos on disk). Handles batch runs (several outputs) and
// keeps the mirrored entry.localVideo pointing at the first. Idempotent in place.
function moveHistoryVideo(entry, targetSlug) {
  const sub = outputSubfolder(entry);
  const moveOne = (url) => {
    if (!url?.startsWith("/output/")) return url;
    const fileName = path.basename(url);
    const from = path.join(OUTPUT_DIR, url.slice("/output/".length));
    const to = path.join(OUTPUT_DIR, targetSlug + sub, fileName);
    const movedUrl = `/output/${targetSlug}${sub}/${fileName}`;
    if (from === to) return url;
    if (!fs.existsSync(from)) {
      // Source already gone — a prior move likely landed it; otherwise keep the url as-is.
      return fs.existsSync(to) ? movedUrl : url;
    }
    try {
      fs.mkdirSync(path.dirname(to), { recursive: true });
    } catch {
      /* dir may already exist */
    }
    // Windows can throw EPERM/EBUSY on rename when a virus scanner or another process
    // holds the freshly-written file for a moment. Retry briefly, then fall back to
    // copy + best-effort delete. If even that fails, leave the file where it is and
    // keep the entry pointing at it — the subfolder nesting is only cosmetic, and a
    // failed move must never crash the run.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        fs.renameSync(from, to);
        return movedUrl;
      } catch (err) {
        if (attempt === 2) break;
        const until = Date.now() + 80; // short synchronous backoff to let a scanner's lock clear
        while (Date.now() < until) {} // moveHistoryVideo is sync; the spin only runs on the rare retry path
      }
    }
    try {
      fs.copyFileSync(from, to);
      try {
        fs.rmSync(from, { force: true });
      } catch {
        /* copy landed; leaving the original is harmless */
      }
      return movedUrl;
    } catch (err) {
      console.error(
        `moveHistoryVideo: could not move ${from} -> ${to}: ${err.message || err}`,
      );
      return url; // keep the original, valid location
    }
  };
  if (Array.isArray(entry.outputs) && entry.outputs.length) {
    for (const o of entry.outputs) o.localVideo = moveOne(o.localVideo);
    entry.localVideo = entry.outputs[0]?.localVideo || null;
  } else {
    entry.localVideo = moveOne(entry.localVideo);
  }
}

// One-time migration: stamp pre-project data with the Default project and move
// flat files into default/ subfolders. Idempotent — skips already-stamped entries.
function migrateToProjects() {
  ensureDefaultProject();
  fs.mkdirSync(path.join(INPUT_DIR, "default"), { recursive: true });
  fs.mkdirSync(path.join(OUTPUT_DIR, "default"), { recursive: true });

  const images = readJson(IMAGES_FILE);
  let changed = false;
  for (const entry of images) {
    if (entry.projectId) continue;
    try {
      moveGalleryEntry(entry, "default");
    } catch (err) {
      console.error(
        `Migration: failed to move ${entry.storedName}:`,
        err.message,
      );
      continue;
    }
    entry.projectId = "default";
    changed = true;
  }
  if (changed) writeJson(IMAGES_FILE, images);

  const history = readJson(HISTORY_FILE);
  changed = false;
  for (const entry of history) {
    if (entry.projectId) continue;
    entry.projectId = "default";
    try {
      moveHistoryVideo(entry, "default");
    } catch (err) {
      console.error(
        `Migration: failed to move ${entry.localVideo}:`,
        err.message,
      );
    }
    changed = true;
  }
  if (changed) writeJson(HISTORY_FILE, history);
}

// Startup sweep: ensure each history entry's saved video lives in its project's
// folder. Entries reassigned under the old restamp-only behavior can have their
// video left in another project's folder. Idempotent, best-effort.
function reconcileVideoLocations() {
  const projects = ensureDefaultProject();
  const history = readJson(HISTORY_FILE);
  let changed = false;
  for (const entry of history) {
    if (!entry.localVideo?.startsWith("/output/")) continue;
    const proj =
      projects.find((p) => p.id === (entry.projectId || "default")) ||
      projects.find((p) => p.id === "default");
    if (entry.localVideo.startsWith(`/output/${proj.slug}/`)) continue;
    const before = entry.localVideo;
    try {
      moveHistoryVideo(entry, proj.slug);
      changed = true;
      console.log(`Reconciled video into ${proj.slug}/: ${before}`);
    } catch (err) {
      console.error(`Failed to reconcile ${before}:`, err.message);
    }
  }
  if (changed) writeJson(HISTORY_FILE, history);
}

// Same sweep for gallery media (images/videos/audio): move any file whose
// on-disk location doesn't match its entry's project into images/<slug>/.
// Entries stamped with a no-longer-existing project fall back to Default.
function reconcileGalleryLocations() {
  const projects = ensureDefaultProject();
  const images = readJson(IMAGES_FILE);
  let changed = false;
  for (const entry of images) {
    const proj =
      projects.find((p) => p.id === (entry.projectId || "default")) ||
      projects.find((p) => p.id === "default");
    if (entry.storedName?.startsWith(`${proj.slug}/`)) continue;
    const before = entry.storedName;
    try {
      moveGalleryEntry(entry, proj.slug);
      entry.projectId = proj.id; // re-stamp in case the old project no longer exists
      changed = true;
      console.log(`Reconciled media into ${proj.slug}/: ${before}`);
    } catch (err) {
      console.error(`Failed to reconcile ${before}:`, err.message);
    }
  }
  if (changed) writeJson(IMAGES_FILE, images);
}

migrateToProjects();
reconcileVideoLocations();
reconcileGalleryLocations();

const app = express();
app.use(express.json({ limit: "120mb" })); // base64 video can approach ~67MB for a 50MB file

// --- optional password gate (active only when APP_PASSWORD is set) ----------
const AUTH_COOKIE = "seedance_auth";
// A stable, non-reversible token derived from the password: what we store in the
// cookie and re-check on every request (survives restarts, reveals no plaintext).
const AUTH_TOKEN =
  AUTH_ENABLED ?
    createHash("sha256").update(`seedance-auth:${APP_PASSWORD}`).digest("hex")
  : "";

function tokenFor(password) {
  return createHash("sha256").update(`seedance-auth:${password}`).digest("hex");
}
function tokenValid(token) {
  if (!token || token.length !== AUTH_TOKEN.length) return false;
  try {
    return timingSafeEqual(Buffer.from(token), Buffer.from(AUTH_TOKEN));
  } catch {
    return false;
  }
}
function readCookie(req, name) {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name)
      return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return null;
}

// Minimal dark-themed sign-in page (self-contained — served before static, so it
// can't rely on /style.css).
function loginPage(error = false) {
  return `<!doctype html>
<html lang="en"><head><meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>GENie — Sign in</title>
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
    background:#0f1115;color:#e6e8ec;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
  form{background:#181b22;border:1px solid #2a2f3a;border-radius:12px;padding:1.75rem;width:min(340px,90vw);
    display:flex;flex-direction:column;gap:0.85rem}
  h1{margin:0;font-size:1.15rem}
  p{margin:0;color:#8a92a3;font-size:0.85rem}
  input{background:#0f1115;border:1px solid #2a2f3a;border-radius:8px;color:#e6e8ec;
    padding:0.6rem 0.7rem;font-size:1rem}
  button{background:#6c8cff;border:none;border-radius:8px;color:#fff;padding:0.6rem;
    font-size:1rem;font-weight:600;cursor:pointer}
  button:hover{background:#5577ff}
  .err{color:#ff6b6b;font-size:0.85rem;${error ? "" : "display:none"}}
</style></head><body>
<form id="f">
  <h1>GENie</h1>
  <p>Enter the password to continue.</p>
  <input id="pw" type="password" autocomplete="current-password" autofocus placeholder="Password" />
  <div class="err" id="err">Incorrect password.</div>
  <button type="submit">Sign in</button>
</form>
<script>
  const f=document.getElementById("f"),err=document.getElementById("err");
  f.addEventListener("submit",async(e)=>{
    e.preventDefault();err.style.display="none";
    const r=await fetch("/api/login",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({password:document.getElementById("pw").value})});
    if(r.ok){location.reload();}else{err.style.display="block";document.getElementById("pw").select();}
  });
</script></body></html>`;
}

if (AUTH_ENABLED) {
  // Reachable while signed out so a user can authenticate.
  app.post("/api/login", (req, res) => {
    const password = String(req.body?.password ?? "");
    if (tokenValid(tokenFor(password))) {
      res.cookie(AUTH_COOKIE, AUTH_TOKEN, {
        httpOnly: true,
        sameSite: "lax",
        maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
        path: "/",
      });
      return res.json({ code: 200, msg: "ok" });
    }
    res.status(401).json({ code: 401, msg: "Incorrect password" });
  });
  app.post("/api/logout", (req, res) => {
    res.clearCookie(AUTH_COOKIE, { path: "/" });
    res.json({ code: 200, msg: "ok" });
  });

  // Gate everything else: valid cookie → continue; browser navigation → login
  // page; any other request → 401.
  app.use((req, res, next) => {
    if (tokenValid(readCookie(req, AUTH_COOKIE))) return next();
    if (
      req.method === "GET" &&
      (req.headers.accept || "").includes("text/html")
    ) {
      return res.status(200).type("html").send(loginPage());
    }
    res.status(401).json({ code: 401, msg: "Authentication required" });
  });
}

// The shared settings as a script the page loads before app.js, so they're there
// from the first line (no flash of defaults while a fetch is in flight).
app.get("/settings.js", (req, res) => {
  res
    .type("js")
    .set("Cache-Control", "no-store")
    .send(
      `window.GENIE_SETTINGS = ${JSON.stringify({ ...publicAppSettings(readAppSettings()), generation: publicGenSettings() }).replace(/</g, "\\u003c")};\n`,
    );
});

app.use(express.static(path.join(__dirname, "public")));
app.use("/output", express.static(OUTPUT_DIR)); // generated results (per-project subfolders)
app.use("/input", express.static(INPUT_DIR)); // saved reference media (per-project subfolders)

// Upload raw file bytes to kie.ai's file host (multipart stream — no base64
// inflation, ~25% less upstream bandwidth than the old base64 endpoint).
// Returns downloadUrl.
async function uploadToKie(buf, mime, fileName) {
  // kie.ai hosts the file under this name verbatim: a space (or other URL-unsafe
  // character) in it gives a URL the models' fetchers can't load ("Image fetch
  // failed"), and a repeated name overwrites the earlier file. So upload under a
  // safe, unique name.
  if (fileName) {
    const ext = (path.extname(fileName).match(/^\.[A-Za-z0-9]{1,5}$/) || [""])[0];
    const stem = path.basename(fileName, path.extname(fileName))
      .replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 60) || "file";
    fileName = `${stem}-${Date.now().toString(36)}${randomBytes(3).toString("hex")}${ext.toLowerCase()}`;
  }
  const form = new FormData();
  form.append("file", new Blob([buf], { type: mime }), fileName || "file");
  form.append("uploadPath", "seedance-app/references");
  if (fileName) form.append("fileName", fileName);
  const up = await fetch(UPLOAD_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${kieKey()}` },
    body: form,
  });
  const body = await up.json().catch(() => ({}));
  return { ok: up.ok, downloadUrl: body?.data?.downloadUrl, body };
}

// Shared helper to call the upstream API and forward the result/status.
async function forward(res, upstreamPromise) {
  try {
    const upstream = await upstreamPromise;
    const body = await upstream.json().catch(() => ({}));
    res.status(upstream.status).json(body);
  } catch (err) {
    console.error("Upstream error:", err);
    res.status(502).json({ code: 502, msg: "Failed to reach kie.ai API" });
  }
}

// --- create generation task ---------------------------------------------
const ALLOWED_MODELS = new Set([
  "bytedance/seedance-2-5",
  // finalizes a 2.5 draft (draft: true) at 1080p from its draft_task_id
  "bytedance/seedance-2-5-draft",
  "bytedance/seedance-2",
  "bytedance/seedance-2-fast",
  "bytedance/seedance-2-mini",
  "seedream/5-lite-image-to-image",
  "seedream/5-lite-text-to-image",
  "seedream/5-pro-image-to-image",
  "seedream/5-pro-text-to-image",
  "seedream/5-5-image-to-image",
  "seedream/5-5-text-to-image",
  "minimax-h3/text-to-video",
  "minimax-h3/image-to-video",
  "minimax-h3/reference-to-video",
  "kling-4.0/reference-to-video",
  "kling-4.0/keyframe-to-video",
  "kling-4.5-preview/text-to-video",
  "kling-4.5-preview/image-to-video",
  "wan/3-0-video",
  "wan/3-0-video-prime",
  "happywan/video",
  "happywan/video-prime",
  "video/upscale", // kie.ai Video Upscaler (History card "⇧ Upscale")
]);

// Known models kie.ai has taken down for now (gone from its docs, market and pricing
// pages as of 2026-12-18). Refused here, and data-unavailable in public/index.html;
// take them out of both to bring them back.
const UNAVAILABLE_MODELS = new Set([
  "bytedance/seedance-2-5",
  "bytedance/seedance-2-5-draft",
  "bytedance/seedance-2",
  "bytedance/seedance-2-fast",
  "bytedance/seedance-2-mini",
]);

app.post("/api/create", requireKieKey, (req, res) => {
  // `generatePreview` is a UI-only flag (stored in History, honored by the client);
  // strip it so it isn't forwarded to the kie.ai API as an unknown input field.
  const { model, generatePreview, ...input } = req.body || {};
  // Never substitute another model: a page newer than this server (server.js edited but
  // not restarted) once sent Seedream 5.5 runs here and they went out as Seedance 2.
  if (!ALLOWED_MODELS.has(model))
    return res.status(400).json({
      code: 400,
      msg: model ?
          `This server doesn't know the model "${model}". If GENie was just updated, restart the server and try again.`
        : "No model was given.",
    });
  if (UNAVAILABLE_MODELS.has(model))
    return res.status(400).json({
      code: 400,
      msg: `kie.ai doesn't offer "${model}" right now.`,
    });
  const clean = {};
  for (const [k, v] of Object.entries(input)) {
    if (v === "" || v === null || v === undefined) continue;
    if (Array.isArray(v) && v.length === 0) continue;
    clean[k] = v;
  }
  forward(
    res,
    fetch(`${API_BASE}/createTask`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${kieKey()}`,
      },
      body: JSON.stringify({ model, input: clean }),
    }),
  );
});

// --- poll task status / result ------------------------------------------
app.get("/api/status", requireKieKey, (req, res) => {
  const taskId = req.query.taskId;
  if (!taskId)
    return res.status(400).json({ code: 400, msg: "taskId is required" });
  forward(
    res,
    fetch(`${API_BASE}/recordInfo?taskId=${encodeURIComponent(taskId)}`, {
      headers: { Authorization: `Bearer ${kieKey()}` },
    }),
  );
});

// =========================================================================
// ComfyUI: run local API-format workflows from the UI. Workflows live in
// WORKFLOWS_DIR as raw ComfyUI exports; the UI renders a control per recognized
// node input (see node_types/) and posts back {file, values}. We patch the
// recognized inputs, forward to ComfyUI /prompt, and normalize /history polling
// into the same shape the kie.ai path uses so the frontend job flow is shared.
//
// One {{token}} use survives: the continuation role tokens (; continue.in/out),
// which carry per-run state integers GENie fills. parseTokenSpec + substituteWorkflow
// exist only to serve that; there is no longer any {{token}} form-control authoring.
// =========================================================================

// Parse a single {{ }} body. General {{token}} form authoring is retired, so the
// only field that still matters here is the continuation role hint ("; continue.in"
// / "; continue.out"); the name/default/width/order/type/pin parsing is retained
// harmlessly so a role token written in the old full grammar still parses.
const WIDTH_RE = /^(full|1|1\/2|1\/3|1\/4|2\/3|3\/4)$/;
// A token may carry this run's continuation state. GENie assigns the integers and
// never interprets them — the workflow supplies the meaning.
const ROLE_RE = /^continue\.(in|out)$/;
// "; str" keeps a value a string. ComfyUI matches a COMBO by identity, so a node whose
// choices are the strings ["22","5",…] rejects the number 22.
const TYPE_RE = /^str(ing)?$/i;
function parseTokenSpec(inner) {
  inner = String(inner);
  let width = null;
  let order = null;
  let role = null;
  let type = null;
  let pin = false;
  // Strip trailing "; <hint>" segments (a width like "1/4", an order "#8", a role, a
  // type, or "pin"). An unrecognised hint stops the scan, so it stays part of the
  // value rather than being silently dropped.
  for (;;) {
    const semi = inner.lastIndexOf(";");
    if (semi < 0) break;
    const h = inner.slice(semi + 1).trim();
    const orderMatch = h.match(/^#(\d+)$/);
    if (WIDTH_RE.test(h)) width = h;
    else if (orderMatch) order = Number(orderMatch[1]);
    else if (ROLE_RE.test(h)) role = h;
    else if (TYPE_RE.test(h)) type = "str";
    else if (h === "pin") pin = true;
    else break;
    inner = inner.slice(0, semi);
  }
  const parts = inner.split("|");
  const head = parts[0] || "";
  const options = parts
    .slice(1)
    .map((s) => s.trim())
    .filter((s) => s.length);
  const eq = head.indexOf("=");
  const name = (eq >= 0 ? head.slice(0, eq) : head).trim();
  const def = eq >= 0 ? head.slice(eq + 1).trim() : "";
  return { name, default: def, options, width, order, role, type, pin };
}

// Token names a workflow has tagged with a continuation role. `{}` for every workflow
// that doesn't opt in — which is what keeps the whole feature inert.
function continuationRoles(workflow) {
  const roles = {};
  for (const node of Object.values(workflow || {})) {
    for (const v of Object.values(node?.inputs || {})) {
      if (typeof v !== "string") continue;
      const re = /\{\{([\s\S]*?)\}\}/g;
      let m;
      while ((m = re.exec(v)) !== null) {
        const spec = parseTokenSpec(m[1]);
        if (spec.role && spec.name && !roles[spec.role])
          roles[spec.role] = spec.name;
      }
    }
  }
  return roles; // e.g. { "continue.in": "prev_state", "continue.out": "this_state" }
}

// The controls a workflow offers, derived entirely from data-driven node
// recognition (comfy-recognize.js): drop a raw ComfyUI API export in and GENie
// turns its recognized nodes into form controls. Returns the control list plus the
// name→node map used for /object_info enrichment (recognized owners included, so
// their combos/number ranges get the installed-file lists and real min/max).
// `text` is unused now that {{token}} authoring is gone, but kept in the signature
// so callers (which have the raw text handy) don't need to change.
function controlModel(workflow, text) {
  const nodeMap = mapTokenNodes(workflow);
  const nodeTypes = loadNodeTypes(NODE_TYPES_DIR);
  let recognized = [];
  let handledNodeIds = new Set();
  let references = [];
  let bypassable = [];
  try {
    ({
      controls: recognized,
      handledNodeIds,
      references,
      bypassable,
    } = recognizeWorkflow(workflow, nodeTypes));
  } catch (err) {
    console.error("Node recognition failed:", err.message);
  }
  // Node types GENie doesn't customize — they run exactly as saved. Value-provider
  // primitives are plumbing, not "run as-is" content, so they're left off the list.
  // `unhandledNodes` lists them one by one, so each can get a Bypass box in the form
  // (two samplers wired side by side, one switched off).
  const unknownTypes = [];
  const unhandledNodes = [];
  const seenTypes = new Set();
  for (const [id, node] of Object.entries(workflow)) {
    const cls = node?.class_type;
    if (!cls || handledNodeIds.has(String(id))) continue;
    if (nodeTypes.get(cls)?.value_source) continue;
    unhandledNodes.push({ id: String(id), classType: cls, title: node._meta?.title || cls });
    if (seenTypes.has(cls)) continue;
    seenTypes.add(cls);
    unknownTypes.push(cls);
  }
  unknownTypes.sort();
  const recTokens = [];
  for (const c of recognized) {
    recTokens.push({
      name: c.name,
      default: c.default,
      options: c.options || [],
      width: c.width || null,
      order: c.order ?? null,
      role: null,
      type: null,
      pin: false,
      label: c.label || null,
      control: c.control || null,
      multiline: c.multiline || undefined,
      recommended: c.recommended,
      group: c.group || null,
      swap: c.swap || undefined, // loader swap: base / alt control, or its toggle
      recognized: true,
    });
    if (!nodeMap.has(c.name) && c.owner) {
      nodeMap.set(c.name, {
        id: c.owner.id,
        classType: c.owner.classType,
        input: c.owner.input,
      });
    }
  }
  return {
    tokens: recTokens,
    nodeMap,
    unknownTypes,
    unhandledNodes,
    references,
    bypassable: bypassable || [],
  };
}

// Replace tokens in a string. If the whole string is a single token, return the
// raw value (preserving number/boolean type); otherwise interpolate as text.
function resolveTokenString(str, values) {
  const whole = str.match(/^\s*\{\{([\s\S]*)\}\}\s*$/);
  if (whole) {
    const spec = parseTokenSpec(whole[1]);
    const v = values[spec.name];
    return v !== undefined && v !== null ? v : spec.default;
  }
  return str.replace(/\{\{([\s\S]*?)\}\}/g, (_, inner) => {
    const spec = parseTokenSpec(inner);
    const v = values[spec.name];
    return String(v !== undefined && v !== null ? v : spec.default);
  });
}

// Deep-clone a parsed workflow, substituting tokens in every string leaf.
function substituteWorkflow(node, values) {
  if (typeof node === "string") return resolveTokenString(node, values);
  if (Array.isArray(node))
    return node.map((n) => substituteWorkflow(n, values));
  if (node && typeof node === "object") {
    const out = {};
    for (const [k, v] of Object.entries(node))
      out[k] = substituteWorkflow(v, values);
    return out;
  }
  return node;
}

// Split a workflow id into path segments, or null if it isn't a usable id. Ids are
// POSIX-separated and relative to WORKFLOWS_DIR. This is a sanity filter, not the
// security boundary — that's the containment check below, which also catches a
// Windows-separated "..\..\x.json" that this segment test never sees.
function workflowIdSegments(file) {
  if (!file || typeof file !== "string") return null;
  if (!file.toLowerCase().endsWith(".json")) return null;
  if (file.startsWith("/") || /^[a-zA-Z]:/.test(file)) return null; // absolute
  if (file.includes("\\")) return null; // ids are POSIX-separated; "..\..\x.json" is not one
  const segs = file.split("/");
  if (segs.some((s) => !s || s === "." || s === "..")) return null;
  return segs;
}

// True when `p` is an existing file whose *real* path sits inside WORKFLOWS_DIR.
// realpath rather than the lexical path, so neither "../" nor a symlink planted in a
// cloned workflow repo can point out of the folder.
function insideWorkflowsDir(p) {
  try {
    const real = fs.realpathSync(p);
    const rel = path.relative(fs.realpathSync(WORKFLOWS_DIR), real);
    if (
      !rel ||
      rel === ".." ||
      rel.startsWith(`..${path.sep}`) ||
      path.isAbsolute(rel)
    )
      return false;
    return fs.statSync(real).isFile();
  } catch {
    return false; // missing, unreadable, or a bad path
  }
}

// Resolve a workflow id to its file path. A bare filename means a workflow directly in
// WORKFLOWS_DIR, falling back to the shipped copy in `default/` — the pre-subfolder
// form, and the only form any saved history entry uses. An id containing "/" is a path
// relative to WORKFLOWS_DIR (a workflow in a subfolder, e.g. a cloned repo).
function workflowPath(file) {
  if (!file || typeof file !== "string") return null;
  if (!file.toLowerCase().endsWith(".json")) return null;
  if (file === path.basename(file)) {
    // Bare name — unchanged since before subfolders; cannot traverse by construction.
    const custom = path.join(WORKFLOWS_DIR, file);
    if (fs.existsSync(custom)) return custom;
    const shipped = path.join(WORKFLOWS_DEFAULT_DIR, file);
    if (fs.existsSync(shipped)) return shipped;
    return null;
  }
  const segs = workflowIdSegments(file);
  if (!segs) return null;
  const p = path.join(WORKFLOWS_DIR, ...segs);
  return insideWorkflowsDir(p) ? p : null; // must land inside workflows/, symlinks included
}

// Directories the workflow walk never descends into. Dot-dirs cover the .git a cloned
// workflow repo brings with it (plus .github, .venv, …) in one rule.
const WORKFLOW_SKIP_DIRS = new Set(["node_modules", "__pycache__", "venv"]);
const WORKFLOW_MAX_DEPTH = 5; // deep enough for any sane repo layout, still bounded

// Every .json under `dir`, as POSIX-separated paths relative to it. Recursive, so a
// workflow repo cloned into workflows/<repo>/ is picked up whole. Symlinks are not
// followed — no cycles, and nothing outside the folder. depth 0 = flat, as before.
function jsonUnder(dir, { skipTop = [], depth = WORKFLOW_MAX_DEPTH } = {}) {
  const out = [];
  const walk = (abs, rel, left) => {
    let entries;
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      return; // dir missing — treated as empty
    }
    for (const d of entries) {
      if (d.isSymbolicLink()) continue;
      if (d.isDirectory()) {
        if (
          left <= 0 ||
          d.name.startsWith(".") ||
          WORKFLOW_SKIP_DIRS.has(d.name)
        )
          continue;
        if (!rel && skipTop.includes(d.name)) continue; // `default/` is listed separately
        walk(
          path.join(abs, d.name),
          rel ? `${rel}/${d.name}` : d.name,
          left - 1,
        );
      } else if (d.isFile() && d.name.toLowerCase().endsWith(".json")) {
        out.push(rel ? `${rel}/${d.name}` : d.name);
      }
    }
  };
  walk(dir, "", depth);
  return out;
}

// The .json workflows available. Each entry is { file, label }: `file` is the identity
// used everywhere (workflowPath resolves it), `label` is the display path. A workflow
// directly in WORKFLOWS_DIR keeps its bare filename; one in a subfolder is identified
// and shown by its relative path ("my-repo/Cool Thing.json"); a shipped one keeps its
// bare filename but is shown folder-qualified ("default/…") to make its source clear.
// Only a top-level custom overrides a shipped default of the same name — a nested id is
// a distinct path and can't collide with the bare-name space history entries use.
// `default/` itself is listed flat: a nested shipped file would get a path id, which
// workflowPath resolves against WORKFLOWS_DIR rather than `default/`.
function listWorkflowFiles() {
  const custom = jsonUnder(WORKFLOWS_DIR, { skipTop: ["default"] }).map(
    (file) => ({ file, label: file }),
  );
  const taken = new Set(
    custom
      .filter((e) => !e.file.includes("/"))
      .map((e) => e.file.toLowerCase()),
  );
  const shipped = jsonUnder(WORKFLOWS_DEFAULT_DIR, { depth: 0 })
    .filter((f) => !taken.has(f.toLowerCase()))
    .map((file) => ({ file, label: `default/${file}` }));
  return [...custom, ...shipped].sort((a, b) => a.label.localeCompare(b.label));
}

// List workflows + their tokens (so the UI can render controls) and their
// continuation roles (so it knows which runs can be continued).
app.get("/api/workflows", (req, res) => {
  const list = listWorkflowFiles().map(({ file, label }) => {
    const name = label.replace(/\.json$/i, "");
    try {
      const text = fs.readFileSync(workflowPath(file), "utf8");
      const workflow = JSON.parse(text); // also validates it's JSON
      // `roles` is what tells the UI a workflow can be continued. It has to be read
      // from the workflow itself rather than picked out of the token list: since
      // {{token}} authoring was retired that list holds only *recognized* controls,
      // which never carry a role, and the Continue/Re-roll buttons silently vanished.
      return {
        file,
        name,
        tokens: controlModel(workflow, text).tokens,
        roles: continuationRoles(workflow),
      };
    } catch (err) {
      return { file, name, tokens: [], roles: {}, error: err.message };
    }
  });
  res.json({ code: 200, msg: "success", data: list });
});

// --- Importing workflows saved in ComfyUI --------------------------------------
// ComfyUI keeps the workflows you save in its editor under its own user folder, in
// the editor's graph format. These two routes list them and copy one into GENie:
// the graph is fetched over ComfyUI's HTTP API, converted to API format
// (comfy-graph.js) and written to workflows/comfyui/. It is strictly one-way and
// read-only on ComfyUI's side — nothing is ever written back, and the copy doesn't
// follow later edits made in ComfyUI (import again to refresh it).
const COMFY_IMPORT_DIR = "comfyui";

// A saved workflow's path inside ComfyUI's workflows folder → the GENie workflow id
// and file it imports to, or null if the path isn't usable. Subfolders are kept.
function comfyImportTarget(savedPath) {
  if (typeof savedPath !== "string" || !savedPath.toLowerCase().endsWith(".json"))
    return null;
  const raw = savedPath.split(/[\\/]/);
  if (raw.some((s) => !s || s === "." || s === "..")) return null;
  // Names ComfyUI accepts can still hold characters a Windows filename can't.
  const segs = raw.map((s) =>
    s.replace(/[<>:"|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/, "") || "_",
  );
  const file = [COMFY_IMPORT_DIR, ...segs].join("/");
  if (!workflowIdSegments(file)) return null;
  return {
    file,
    abs: path.join(WORKFLOWS_DIR, ...file.split("/")),
    source: raw.join("/"),
  };
}

async function comfyUserdata(query) {
  const r = await comfyFetch(`${activeComfyUrl()}/userdata${query}`);
  if (!r.ok) {
    const err = new Error(`ComfyUI answered ${r.status}`);
    err.status = r.status;
    throw err;
  }
  return r;
}

// The workflows saved in ComfyUI, each flagged with whether GENie already holds an
// imported copy and whether ComfyUI's has been saved again since.
app.get("/api/comfy/saved-workflows", async (req, res) => {
  let entries;
  try {
    const r = await comfyUserdata("?dir=workflows&recurse=true&full_info=true");
    entries = await r.json();
  } catch (err) {
    // ComfyUI answers 404 when nothing has ever been saved there.
    if (err.status === 404) return res.json({ code: 200, msg: "success", data: [] });
    return res.status(502).json({
      code: 502,
      offline: true,
      msg: `Couldn't reach ComfyUI at ${activeComfyUrl()} — is it running?`,
    });
  }
  const data = [];
  for (const e of Array.isArray(entries) ? entries : []) {
    const p = typeof e === "string" ? e : e?.path;
    const target = comfyImportTarget(p);
    if (!target) continue;
    let importedAt = null;
    try {
      importedAt = fs.statSync(target.abs).mtimeMs;
    } catch {
      /* not imported */
    }
    const modified = Number(e?.modified) || null;
    data.push({
      path: target.source,
      name: target.source.replace(/\.json$/i, ""),
      modified,
      imported: importedAt != null,
      importedAt,
      file: target.file,
      // Saved again in ComfyUI after GENie took its copy.
      changed: importedAt != null && modified != null && modified > importedAt,
    });
  }
  data.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  res.json({ code: 200, msg: "success", data });
});

// Copy one saved workflow into GENie. Body: { path, overwrite? }. Refuses (422) when
// the workflow can't be converted faithfully, and (409) rather than silently replace
// an earlier import.
app.post("/api/comfy/import-workflow", async (req, res) => {
  const target = comfyImportTarget(req.body?.path);
  if (!target)
    return res.status(400).json({ code: 400, msg: "Not a workflow path" });
  if (fs.existsSync(target.abs) && !req.body?.overwrite)
    return res.status(409).json({
      code: 409,
      exists: true,
      msg: "Already imported — import again to replace GENie's copy.",
    });

  let graph, objectInfo;
  try {
    const r = await comfyUserdata(`/${encodeURIComponent(`workflows/${target.source}`)}`);
    graph = await r.json();
    objectInfo = await getObjectInfo();
  } catch (err) {
    const gone = err.status === 404;
    return res.status(gone ? 404 : 502).json({
      code: gone ? 404 : 502,
      msg: gone
        ? "That workflow is no longer in ComfyUI."
        : `Couldn't read the workflow from ComfyUI (${err.message}).`,
    });
  }

  let result;
  try {
    result = graphToApi(graph, objectInfo);
  } catch (err) {
    console.error("Workflow import failed:", err);
    result = { prompt: {}, warnings: [], errors: [`Couldn't convert it (${err.message}).`] };
  }
  if (result.errors.length)
    return res.status(422).json({
      code: 422,
      msg: "This workflow can't be imported.",
      errors: result.errors,
      warnings: result.warnings,
    });

  // `blank`: start the copy clean — no media file names, prompt text or LoRA picks
  // from the last run in ComfyUI (see comfy-blank.js).
  let cleared = null;
  if (req.body?.blank === true)
    cleared = blankPersonalContent(result.prompt, loadNodeTypes(NODE_TYPES_DIR));

  try {
    const dir = path.dirname(target.abs);
    fs.mkdirSync(dir, { recursive: true });
    // The folder must really be inside workflows/ (a symlinked comfyui/ could point out).
    const rel = path.relative(fs.realpathSync(WORKFLOWS_DIR), fs.realpathSync(dir));
    if (rel.startsWith("..") || path.isAbsolute(rel))
      return res.status(400).json({ code: 400, msg: "Import folder is outside workflows/" });
    fs.writeFileSync(target.abs, JSON.stringify(result.prompt, null, 2));
  } catch (err) {
    console.error("Failed to save imported workflow:", err);
    return res.status(500).json({ code: 500, msg: "Couldn't save the imported workflow" });
  }
  res.json({
    code: 200,
    msg: "imported",
    data: {
      file: target.file,
      name: target.file.replace(/\.json$/i, ""),
      nodes: Object.keys(result.prompt).length,
      warnings: result.warnings,
      cleared,
    },
  });
});

// --- Managing workflows and folders --------------------------------------------
// Create / rename / delete folders under workflows/, and move / copy / rename /
// delete the workflows in them, from the Model picker. Two rules hold throughout:
//   - `default/` is GENie's. Nothing is created, renamed, moved or deleted there; a
//     shipped workflow can only be *copied* out.
//   - Nothing is ever overwritten, and "delete" moves to workflows/.trash/ (a dot
//     folder, so the listing skips it) rather than destroying the file.
// A moved or renamed workflow takes its saved settings, model type and History
// references with it, so its past runs still re-import.
const WF_TRASH_DIR = ".trash";
const WF_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

// One folder or file name, as given — rejected rather than silently altered.
function validWfSegment(s) {
  return (
    typeof s === "string" &&
    s.length > 0 &&
    s.length <= 120 &&
    s === s.trim() &&
    !/[\\/<>:"|?*\u0000-\u001f]/.test(s) &&
    !s.startsWith(".") &&
    !s.endsWith(".") &&
    !WORKFLOW_SKIP_DIRS.has(s) &&
    !WF_RESERVED.test(s)
  );
}
// "a/b" → ["a","b"]; "" → [] (the top level); null if any part is unusable.
function wfFolderSegs(p) {
  if (typeof p !== "string") return null;
  if (p === "") return [];
  const segs = p.split("/");
  if (segs.length > WORKFLOW_MAX_DEPTH || !segs.every(validWfSegment)) return null;
  return segs;
}
// A workflow id ("a/b/Name.json") → its segments, or null.
function wfFileSegs(id) {
  if (typeof id !== "string" || !/\.json$/i.test(id)) return null;
  const segs = id.split("/");
  const name = segs.pop();
  if (!validWfSegment(name) || !name.replace(/\.json$/i, "")) return null;
  const folder = wfFolderSegs(segs.join("/"));
  return folder ? [...folder, name] : null;
}
const inDefaultFolder = (segs) => segs[0]?.toLowerCase() === "default";
const wfAbs = (segs) => path.join(WORKFLOWS_DIR, ...segs);
// True when `dir` (existing) really sits inside workflows/, symlinks resolved.
function insideWorkflowsReal(dir) {
  try {
    const rel = path.relative(fs.realpathSync(WORKFLOWS_DIR), fs.realpathSync(dir));
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  } catch {
    return false;
  }
}
const shippedDefaultNames = () =>
  new Set(jsonUnder(WORKFLOWS_DEFAULT_DIR, { depth: 0 }).map((f) => f.toLowerCase()));

class WfError extends Error {
  constructor(status, msg) {
    super(msg);
    this.status = status;
  }
}

// Where a workflow may be written: never into default/, never over anything, and
// not at the top level under a shipped default's name (which would hide the default).
function wfWritableTarget(id) {
  const segs = wfFileSegs(id);
  if (!segs) throw new WfError(400, "That isn't a usable workflow name.");
  if (inDefaultFolder(segs))
    throw new WfError(403, "The default folder is GENie's — nothing can be put there.");
  const abs = wfAbs(segs);
  if (fs.existsSync(abs)) throw new WfError(409, "A workflow with that name is already there.");
  if (segs.length === 1 && shippedDefaultNames().has(segs[0].toLowerCase()))
    throw new WfError(
      409,
      "A shipped default has that name, and a top-level workflow would hide it — pick another name or a folder.",
    );
  const dir = path.dirname(abs);
  fs.mkdirSync(dir, { recursive: true });
  if (!insideWorkflowsReal(dir)) throw new WfError(400, "That folder is outside workflows/.");
  return { id: segs.join("/"), abs };
}

// An existing workflow by id → { id, abs, shipped }.
function wfSource(id) {
  const abs = workflowPath(id);
  if (!abs) throw new WfError(404, "That workflow doesn't exist.");
  const rel = path.relative(WORKFLOWS_DEFAULT_DIR, abs);
  const shipped = !rel.startsWith("..") && !path.isAbsolute(rel);
  return { id, abs, shipped };
}

// An existing, user-owned folder → { segs, abs }.
function wfOwnFolder(p) {
  const segs = wfFolderSegs(p);
  if (!segs || !segs.length) throw new WfError(400, "That isn't a usable folder name.");
  if (inDefaultFolder(segs))
    throw new WfError(403, "The default folder is GENie's and can't be changed.");
  const abs = wfAbs(segs);
  let st;
  try {
    st = fs.lstatSync(abs);
  } catch {
    throw new WfError(404, "That folder doesn't exist.");
  }
  if (!st.isDirectory() || !insideWorkflowsReal(abs))
    throw new WfError(400, "That isn't a folder inside workflows/.");
  return { segs, abs };
}

function wfTrash(abs) {
  const trash = path.join(WORKFLOWS_DIR, WF_TRASH_DIR);
  fs.mkdirSync(trash, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "");
  let dest = path.join(trash, `${stamp}-${path.basename(abs)}`);
  for (let i = 2; fs.existsSync(dest); i++)
    dest = path.join(trash, `${stamp}-${i}-${path.basename(abs)}`);
  fs.renameSync(abs, dest);
  return path.relative(WORKFLOWS_DIR, dest).split(path.sep).join("/");
}

// Point everything that names a workflow by id at its new id. `remap(id)` returns
// the new id, or null to leave that one alone.
function wfRetarget(remap) {
  const mapModel = (model) => {
    if (typeof model !== "string" || !model.startsWith("comfy:")) return null;
    const to = remap(model.slice("comfy:".length));
    return to ? `comfy:${to}` : null;
  };
  try {
    const types = readModelTypes();
    let changed = false;
    for (const key of Object.keys(types)) {
      const to = mapModel(key);
      if (!to) continue;
      if (!(to in types)) types[to] = types[key];
      delete types[key];
      changed = true;
    }
    if (changed) writeJson(MODEL_TYPES_FILE, types);
  } catch (err) {
    console.error("Workflow move: couldn't update model types:", err);
  }
  try {
    const history = readJson(HISTORY_FILE);
    let changed = false;
    for (const e of Array.isArray(history) ? history : []) {
      const to = mapModel(e?.input?.model);
      if (!to) continue;
      e.input.model = to;
      e.input.workflow = to.slice("comfy:".length).replace(/\.json$/i, "");
      changed = true;
    }
    if (changed) writeJson(HISTORY_FILE, history);
  } catch (err) {
    console.error("Workflow move: couldn't update history:", err);
  }
}

// Move (or copy) a workflow's saved settings to follow it. Never overwrites.
function wfCarrySettings(fromId, toId, copy) {
  try {
    const from = comfySettingsPath(fromId);
    const to = comfySettingsPath(toId);
    if (!from || !to || !fs.existsSync(from) || fs.existsSync(to)) return;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (copy) fs.copyFileSync(from, to);
    else fs.renameSync(from, to);
  } catch (err) {
    console.error("Workflow move: couldn't carry settings:", err);
  }
}

// The user's folders (default/ excluded), empty ones included — the workflow list
// alone can't show a folder with nothing in it yet.
app.get("/api/workflows/folders", (req, res) => {
  const out = [];
  const walk = (abs, rel, left) => {
    let entries;
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of entries) {
      if (!d.isDirectory() || d.isSymbolicLink()) continue;
      if (d.name.startsWith(".") || WORKFLOW_SKIP_DIRS.has(d.name)) continue;
      if (!rel && d.name.toLowerCase() === "default") continue;
      const p = rel ? `${rel}/${d.name}` : d.name;
      out.push(p);
      if (left > 1) walk(path.join(abs, d.name), p, left - 1);
    }
  };
  walk(WORKFLOWS_DIR, "", WORKFLOW_MAX_DEPTH);
  out.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }));
  res.json({ code: 200, msg: "success", data: out });
});

// Body: { op, … } —
//   mkdir         { path }            create a folder
//   rename-folder { path, to }        rename (or re-home) a folder
//   delete-folder { path }            folder and contents → workflows/.trash/
//   move          { file, to }        move or rename a workflow (to = its new id)
//   copy          { file, to }        copy a workflow (the only way out of default/)
//   delete        { file }            workflow → workflows/.trash/
app.post("/api/workflows/manage", (req, res) => {
  const b = req.body || {};
  try {
    let data = {};
    switch (b.op) {
      case "mkdir": {
        const segs = wfFolderSegs(b.path);
        if (!segs || !segs.length) throw new WfError(400, "That isn't a usable folder name.");
        if (inDefaultFolder(segs))
          throw new WfError(403, "The default folder is GENie's — nothing can be created there.");
        const abs = wfAbs(segs);
        if (fs.existsSync(abs)) throw new WfError(409, "A folder with that name already exists.");
        fs.mkdirSync(abs, { recursive: true });
        if (!insideWorkflowsReal(abs)) throw new WfError(400, "That folder is outside workflows/.");
        data = { folder: segs.join("/") };
        break;
      }
      case "rename-folder": {
        const src = wfOwnFolder(b.path);
        const segs = wfFolderSegs(b.to);
        if (!segs || !segs.length) throw new WfError(400, "That isn't a usable folder name.");
        if (inDefaultFolder(segs))
          throw new WfError(403, "The default folder is GENie's — nothing can be moved there.");
        const from = src.segs.join("/");
        const to = segs.join("/");
        if (`${to}/`.toLowerCase().startsWith(`${from}/`.toLowerCase()) && to.toLowerCase() !== from.toLowerCase())
          throw new WfError(400, "A folder can't be moved inside itself.");
        const abs = wfAbs(segs);
        // A case-only rename ("wk09" → "Wk09") finds itself on Windows; that's fine.
        if (fs.existsSync(abs) && to.toLowerCase() !== from.toLowerCase())
          throw new WfError(409, "A folder with that name already exists.");
        if (to === from) break;
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        if (!insideWorkflowsReal(path.dirname(abs)))
          throw new WfError(400, "That folder is outside workflows/.");
        const ids = jsonUnder(src.abs).map((f) => `${from}/${f}`);
        fs.renameSync(src.abs, abs);
        for (const id of ids) wfCarrySettings(id, `${to}${id.slice(from.length)}`, false);
        wfRetarget((id) => (id.startsWith(`${from}/`) ? `${to}${id.slice(from.length)}` : null));
        data = { folder: to };
        break;
      }
      case "delete-folder": {
        const src = wfOwnFolder(b.path);
        data = { trashed: wfTrash(src.abs) };
        break;
      }
      case "move": {
        const src = wfSource(b.file);
        if (src.shipped)
          throw new WfError(403, "Shipped defaults can't be moved or renamed — copy it instead.");
        const dest = wfWritableTarget(b.to);
        fs.renameSync(src.abs, dest.abs);
        wfCarrySettings(src.id, dest.id, false);
        wfRetarget((id) => (id === src.id ? dest.id : null));
        data = { file: dest.id };
        break;
      }
      case "copy": {
        const src = wfSource(b.file);
        const dest = wfWritableTarget(b.to);
        fs.copyFileSync(src.abs, dest.abs, fs.constants.COPYFILE_EXCL);
        wfCarrySettings(src.id, dest.id, true);
        data = { file: dest.id };
        break;
      }
      case "delete": {
        const src = wfSource(b.file);
        if (src.shipped) throw new WfError(403, "Shipped defaults can't be deleted.");
        data = { trashed: wfTrash(src.abs) };
        break;
      }
      default:
        throw new WfError(400, "Unknown operation.");
    }
    res.json({ code: 200, msg: "done", data });
  } catch (err) {
    if (err instanceof WfError)
      return res.status(err.status).json({ code: err.status, msg: err.message });
    console.error("Workflow manage failed:", err);
    res.status(500).json({ code: 500, msg: "Couldn't complete that." });
  }
});

// Enriched token metadata for one workflow: combo tokens get their installed-file
// options and numeric tokens get min/max/step, both from ComfyUI's /object_info.
// Also returns the installed LoRA list for the dynamic-LoRA picker. `offline: true`
// when ComfyUI is unreachable (the client then locks the picker controls).
app.get("/api/comfy/workflow-meta", async (req, res) => {
  const wfPath = workflowPath(req.query.file);
  if (!wfPath || !fs.existsSync(wfPath))
    return res.status(400).json({ code: 400, msg: "Unknown workflow file" });
  let workflow, tokens, nodeMap, unknownTypes, unhandledNodes, references, libraryBypassable;
  try {
    const text = fs.readFileSync(wfPath, "utf8");
    workflow = JSON.parse(text);
    ({
      tokens,
      nodeMap,
      unknownTypes,
      unhandledNodes,
      references,
      bypassable: libraryBypassable,
    } = controlModel(workflow, text));
  } catch (err) {
    return res
      .status(400)
      .json({ code: 400, msg: `Workflow is not valid JSON: ${err.message}` });
  }
  // Attach each token's node input key (e.g. `vae_name`, `image`) — available even
  // offline, and used to tell a model-file selector from a media-upload field.
  const withKeys = tokens.map((t) => ({
    ...t,
    inputKey: nodeMap.get(t.name)?.input || null,
    nodeId: nodeMap.get(t.name)?.id || null,
  }));
  // Enable/disable toggles (offline-safe): nodes the workflow marks `_meta.bypassable`,
  // plus patch nodes the node_types library marks bypassable. The workflow's own flag
  // wins for a node both name, so an author can still ship one switched off.
  const bypassable = bypassableNodes(workflow);
  for (const b of libraryBypassable || []) {
    if (!bypassable.some((x) => String(x.id) === b.id)) bypassable.push(b);
  }
  // Nodes that go with a toggle (`_meta.bypass_with`): the UI hides their sections too.
  for (const b of bypassable) b.dependents = bypassDependents(workflow, [b.id]);
  // Video references whose loader can skip frames get a per-file "use the last N
  // seconds" control (see tailSupport).
  const withTail = (list) =>
    list.map((t) =>
      t.inputKey === "video" && t.nodeId ?
        {
          ...t,
          tail: tailSupport(workflow, t.nodeId),
          soundtrack: videoHasSoundtrack(workflow, t.nodeId),
        }
      : t,
    );
  const scheme = refLabelScheme(workflow);
  let objectInfo;
  try {
    objectInfo = await getObjectInfo();
  } catch {
    return res.json({
      code: 200,
      msg: "success",
      data: {
        offline: true,
        tokens: withTail(withKeys),
        loraOptions: [],
        workflowLoras: workflowLoras(workflow),
        workflowMedia: workflowMedia(workflow, references),
        mediaOptions: { image: [], audio: [], video: [] },
        bypassable,
        passable: passableIds(workflow, bypassable),
        refLabelScheme: scheme,
        unknownTypes: unknownTypes || [],
        unhandledNodes: unhandledNodes || [],
        references: references || [],
      },
    });
  }
  // Loader swaps (Load Diffusion Model ↔ Unet Loader GGUF) need the other class
  // installed in ComfyUI. When it isn't, the toggle is shown disabled with the custom
  // node to install, and the swap's own pickers (which would be empty) are left out.
  const missingSwap = new Set();
  for (const t of withKeys)
    if (t.swap?.side === "toggle" && !objectInfo?.[t.swap.to])
      missingSwap.add(t.swap.node);
  // "Preview: HQ" picked (?hq=1) and this run would get the override added: its
  // settings join the form as their own section.
  if (req.query.hq === "1" && objectInfo?.ModelPreviewOverrideKJ && kjPreviewApplies(workflow))
    withKeys.push(...kjPreviewTokens(workflow, objectInfo.ModelPreviewOverrideKJ, nodeMap));
  const enriched = withKeys
    .filter((t) => !(t.swap?.side === "alt" && missingSwap.has(t.swap.node)))
    .map((t) =>
      t.swap?.side === "toggle" ?
        { ...t, swap: { ...t.swap, available: !missingSwap.has(t.swap.node) } }
      : enrichToken(t, nodeMap, objectInfo, workflow),
    );
  res.json({
    code: 200,
    msg: "success",
    data: {
      offline: false,
      tokens: withTail(enriched),
      loraOptions: loraOptionsFrom(objectInfo),
      workflowLoras: workflowLoras(workflow),
      workflowMedia: workflowMedia(workflow, references),
      mediaOptions: mediaOptionsFrom(objectInfo),
      bypassable,
      passable: passableIds(workflow, bypassable),
      refLabelScheme: scheme,
      unknownTypes: unknownTypes || [],
      unhandledNodes: unhandledNodes || [],
      references: references || [],
    },
  });
});

// Per-workflow saved config (chosen values + LoRA list), stored server-side so
// it's shared across devices. Read {} when nothing saved yet.
// The key mirrors the workflow's own path: a top-level or shipped workflow is one
// segment and keeps the exact settings/comfy/<name>.json file it has always had, while
// one in a subfolder gets settings/comfy/<repo>/<name>.json — so two repos can ship a
// same-named workflow without treading on each other. Every segment is sanitized to
// [A-Za-z0-9._-], so no separator survives and the result can't leave the folder.
function comfySettingsPath(file) {
  const segs = workflowIdSegments(file);
  if (!segs) return null;
  const parts = segs.map((s, i) =>
    (i === segs.length - 1 ? s.replace(/\.json$/i, "") : s).replace(
      /[^a-zA-Z0-9._-]/g,
      "_",
    ),
  );
  return parts[parts.length - 1] ?
      `${path.join(COMFY_SETTINGS_DIR, ...parts)}.json`
    : null;
}
app.get("/api/comfy/settings", (req, res) => {
  const p = comfySettingsPath(req.query.file);
  if (!p) return res.status(400).json({ code: 400, msg: "file is required" });
  let data = {};
  if (fs.existsSync(p)) {
    try {
      data = JSON.parse(fs.readFileSync(p, "utf8"));
    } catch {
      data = {};
    }
  }
  res.json({ code: 200, msg: "success", data });
});
app.put("/api/comfy/settings", (req, res) => {
  const p = comfySettingsPath(req.query.file);
  if (!p) return res.status(400).json({ code: 400, msg: "file is required" });
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const data = req.body && typeof req.body === "object" ? req.body : {};
    // The form saves its whole state on every run; the auto-tag list is edited on its
    // own (PUT /api/comfy/auto-tags), so a form save that doesn't name it keeps it.
    const prev = readComfySettings(req.query.file);
    if (!("autoTags" in data) && Array.isArray(prev.autoTags)) data.autoTags = prev.autoTags;
    // The Live Preview (HQ) section is only in the form while HQ is picked, so a save
    // made without it keeps what it last had.
    for (const [k, v] of Object.entries(prev))
      if (k.startsWith("kjpreview_") && !(k in data)) data[k] = v;
    writeJson(p, data);
    res.json({ code: 200, msg: "saved" });
  } catch (err) {
    console.error("Failed to save comfy settings:", err);
    res.status(500).json({ code: 500, msg: "Failed to save settings" });
  }
});

function readComfySettings(file) {
  const p = comfySettingsPath(file);
  if (!p || !fs.existsSync(p)) return {};
  try {
    return plainObject(JSON.parse(fs.readFileSync(p, "utf8")));
  } catch {
    return {};
  }
}

// A workflow's auto-tags: your own labels ("upscaled", …) that every run of it gets on
// its History entry when it finishes. Trimmed, deduplicated ignoring case, capped.
function cleanTags(list) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const t = String(raw ?? "").trim().replace(/\s+/g, " ").slice(0, 32);
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
    if (out.length >= 20) break;
  }
  return out;
}
app.put("/api/comfy/auto-tags", (req, res) => {
  const p = comfySettingsPath(req.query.file);
  if (!p) return res.status(400).json({ code: 400, msg: "file is required" });
  try {
    const data = readComfySettings(req.query.file);
    data.autoTags = cleanTags(req.body?.tags);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    writeJson(p, data);
    res.json({ code: 200, msg: "saved", data: data.autoTags });
  } catch (err) {
    console.error("Failed to save auto-tags:", err);
    res.status(500).json({ code: 500, msg: "Failed to save auto-tags" });
  }
});

// Your notes on each LoRA (display name, description, url, trigger phrases), keyed by
// its filename as ComfyUI lists it. One file for all of them, in the git-ignored
// settings/ folder so phone and desktop see the same notes.
const LORA_INFO_FILE = path.join(COMFY_SETTINGS_DIR, "..", "loras.json");
function readLoraInfo() {
  try {
    return plainObject(JSON.parse(fs.readFileSync(LORA_INFO_FILE, "utf8")));
  } catch {
    return {};
  }
}
const loraInfoKey = (name) => String(name ?? "").trim().replace(/\\/g, "/");
app.get("/api/lora-info", (req, res) => {
  res.json({ code: 200, msg: "success", data: readLoraInfo() });
});
app.put("/api/lora-info", (req, res) => {
  const key = loraInfoKey(req.query.name);
  if (!key) return res.status(400).json({ code: 400, msg: "name is required" });
  try {
    const all = readLoraInfo();
    const b = req.body || {};
    const field = (v, max) => String(v ?? "").trim().slice(0, max);
    const info = {
      displayName: field(b.displayName, 200),
      modelType: cleanModelType(b.modelType),
      description: field(b.description, 10000),
      url: field(b.url, 2000),
      triggers: field(b.triggers, 10000),
    };
    // All blank = nothing worth keeping, so the entry goes rather than lingering empty.
    if (Object.values(info).some(Boolean)) all[key] = info;
    else delete all[key];
    fs.mkdirSync(path.dirname(LORA_INFO_FILE), { recursive: true });
    writeJson(LORA_INFO_FILE, all);
    res.json({ code: 200, msg: "saved", data: all[key] || null });
  } catch (err) {
    console.error("Failed to save LoRA info:", err);
    res.status(500).json({ code: 500, msg: "Failed to save LoRA info" });
  }
});

// Model types: your own label for what a model is ("MiniMax H3", "Flux", …), set on
// any entry of the Model picker (ComfyUI workflow or API model) and on each LoRA, so
// the LoRA browser can offer only the LoRAs made for the selected model. Keyed by the
// picker's value (e.g. "comfy:Krea2.json", "minimax-h3/text-to-video").
const MODEL_TYPES_FILE = path.join(COMFY_SETTINGS_DIR, "..", "model-types.json");
const cleanModelType = (v) =>
  String(v ?? "").trim().replace(/\s+/g, " ").slice(0, 60);
function readModelTypes() {
  try {
    return plainObject(JSON.parse(fs.readFileSync(MODEL_TYPES_FILE, "utf8")));
  } catch {
    return {};
  }
}
// { byModel: { model: type }, types: every type in use (models + LoRAs), sorted }
app.get("/api/model-types", (req, res) => {
  const byModel = readModelTypes();
  const seen = new Map(); // lowercased → first spelling, so "flux" and "Flux" are one
  for (const t of [
    ...Object.values(byModel),
    ...Object.values(readLoraInfo()).map((i) => i?.modelType),
  ]) {
    const c = cleanModelType(t);
    if (c && !seen.has(c.toLowerCase())) seen.set(c.toLowerCase(), c);
  }
  const types = [...seen.values()].sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base" }),
  );
  res.json({ code: 200, msg: "success", data: { byModel, types } });
});
app.put("/api/model-types", (req, res) => {
  const model = String(req.query.model ?? "").trim();
  if (!model) return res.status(400).json({ code: 400, msg: "model is required" });
  try {
    const all = readModelTypes();
    const type = cleanModelType(req.body?.type);
    if (type) all[model] = type;
    else delete all[model];
    fs.mkdirSync(path.dirname(MODEL_TYPES_FILE), { recursive: true });
    writeJson(MODEL_TYPES_FILE, all);
    res.json({ code: 200, msg: "saved", data: type });
  } catch (err) {
    console.error("Failed to save model type:", err);
    res.status(500).json({ code: 500, msg: "Failed to save model type" });
  }
});

// Stamp a finished ComfyUI run with its workflow's auto-tags, as they are when it ends.
function applyAutoTags(entry) {
  const model = entry?.input?.model || "";
  if (!model.startsWith("comfy:")) return;
  const auto = cleanTags(readComfySettings(model.slice("comfy:".length)).autoTags);
  if (auto.length) entry.tags = cleanTags([...(entry.tags || []), ...auto]);
}

// Upload one image into ComfyUI's input folder; returns the LoadImage-ready name.
// Source is either a base64 data URL or a saved gallery item `id` (so ComfyUI
// inputs are the same locally-stored files the API side uses).
// A History output's file on disk from its `/output/<slug>/…` URL, or null when the
// URL is anything else, points outside the output folder, or the file is gone. Lets
// a card's image go straight into a reference field without a gallery copy.
function outputFileFromUrl(url) {
  if (typeof url !== "string" || !url.startsWith("/output/")) return null;
  let rel;
  try {
    rel = decodeURIComponent(url.slice("/output/".length).split("?")[0]);
  } catch {
    return null;
  }
  const file = path.resolve(OUTPUT_DIR, rel);
  if (!file.startsWith(path.resolve(OUTPUT_DIR) + path.sep)) return null;
  return fs.existsSync(file) ? file : null;
}

app.post("/api/comfy/upload", async (req, res) => {
  const { base64Data, fileName, id, outputUrl } = req.body || {};
  const comfyUrl = comfyInstance(req.body?.comfyInstanceId).url;
  let buf, name;
  try {
    if (outputUrl) {
      const file = outputFileFromUrl(outputUrl);
      if (!file)
        return res.status(404).json({ code: 404, msg: "That output file is no longer there" });
      buf = fs.readFileSync(file);
      name = path.basename(file);
    } else if (id) {
      const entry = readJson(IMAGES_FILE).find((i) => i.id === id);
      if (!entry)
        return res
          .status(404)
          .json({ code: 404, msg: "gallery item not found" });
      buf = fs.readFileSync(path.join(INPUT_DIR, entry.storedName));
      name = entry.name || fileName || "image.png";
    } else if (base64Data) {
      buf = Buffer.from(String(base64Data).split(",").pop(), "base64");
      name = fileName || "image.png";
    } else {
      return res
        .status(400)
        .json({ code: 400, msg: "base64Data or id is required" });
    }
    const form = new FormData();
    form.append("image", new Blob([buf]), name);
    form.append("overwrite", "true");
    const r = await comfyFetch(`${comfyUrl}/upload/image`, {
      method: "POST",
      body: form,
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok || !body.name) {
      return res
        .status(502)
        .json({ code: 502, msg: "ComfyUI rejected the image upload" });
    }
    const ref = body.subfolder ? `${body.subfolder}/${body.name}` : body.name;
    res.json({ code: 200, msg: "success", data: { filename: ref } });
  } catch (err) {
    console.error("ComfyUI upload error:", err);
    res
      .status(502)
      .json({ code: 502, msg: `Could not reach ComfyUI at ${comfyUrl}` });
  }
});

// Length of a saved gallery video (frames + fps), so a reference-video field can
// show how many frames a "use the last N seconds" tail actually keeps before the
// run is queued.
app.get("/api/comfy/probe", async (req, res) => {
  const entry = readJson(IMAGES_FILE).find((i) => i.id === req.query.id);
  if (!entry)
    return res.status(404).json({ code: 404, msg: "gallery item not found" });
  const probe = await probeVideo(path.join(INPUT_DIR, entry.storedName));
  if (!probe) {
    return res
      .status(422)
      .json({
        code: 422,
        msg:
          ffprobeMissing ?
            "ffprobe was not found on PATH"
          : "Could not read the video's length",
      });
  }
  res.json({ code: 200, msg: "success", data: probe });
});

// True if any of a node's input strings contains a token with the given name.
function nodeHasToken(node, name) {
  for (const v of Object.values(node?.inputs || {})) {
    if (typeof v !== "string") continue;
    const re = /\{\{([\s\S]*?)\}\}/g;
    let m;
    while ((m = re.exec(v)) !== null)
      if (parseTokenSpec(m[1]).name === name) return true;
  }
  return false;
}

// Remove loader nodes whose (optional) media token was left empty, plus any
// now-dangling `[nodeId, idx]` connections that referenced them. Lets a workflow
// wire many reference slots while the user fills only the ones they have.
function pruneWorkflow(workflow, pruneNames) {
  if (!Array.isArray(pruneNames) || !pruneNames.length) return workflow;
  const removed = new Set();
  for (const name of pruneNames) {
    for (const [id, node] of Object.entries(workflow)) {
      if (nodeHasToken(node, name)) removed.add(id);
    }
  }
  for (const id of removed) delete workflow[id];
  for (const node of Object.values(workflow)) {
    if (!node?.inputs) continue;
    for (const [k, v] of Object.entries(node.inputs)) {
      if (Array.isArray(v) && v.length === 2 && removed.has(String(v[0])))
        delete node.inputs[k];
    }
  }
  return workflow;
}

// --- ComfyUI /object_info: available files + input metadata -------------------
// Cached briefly so the workflow-meta endpoint and lora injection don't hammer it.
// Per server: two ComfyUIs rarely have the same models and custom nodes installed.
const objectInfoCache = new Map(); // server URL → { data, at }
const OBJECT_INFO_TTL_MS = 30000;
async function getObjectInfo(force = false, comfyUrl = activeComfyUrl()) {
  const hit = objectInfoCache.get(comfyUrl);
  if (!force && hit && Date.now() - hit.at < OBJECT_INFO_TTL_MS) return hit.data;
  const r = await comfyFetch(`${comfyUrl}/object_info`);
  if (!r.ok) throw new Error(`object_info ${r.status}`);
  const data = await r.json();
  objectInfoCache.set(comfyUrl, { data, at: Date.now() });
  return data;
}

// Map each token name → the node id + class_type + input key it first appears in,
// so we can look its allowed values / numeric range up in /object_info and group it
// under its node's enable/disable toggle.
function mapTokenNodes(workflow) {
  const map = new Map();
  for (const [id, node] of Object.entries(workflow || {})) {
    const cls = node?.class_type;
    if (!cls || !node.inputs) continue;
    for (const [k, v] of Object.entries(node.inputs)) {
      if (typeof v !== "string") continue;
      const re = /\{\{([\s\S]*?)\}\}/g;
      let m;
      while ((m = re.exec(v)) !== null) {
        const name = parseTokenSpec(m[1]).name;
        if (name && !map.has(name))
          map.set(name, { id, classType: cls, input: k });
      }
    }
  }
  return map;
}

// Attach /object_info metadata to a token: a combo (enum) becomes a dropdown of the
// installed files/choices; a FLOAT/INT gets its min/max/step. Author-supplied
// inline options (|a|b) always win. A combo that's an *uploadable* media input
// (LoadImage.image, VHS_LoadVideo.video, …) carries `uploadKind` so the UI shows an
// upload dropzone instead of a file dropdown — distinguishing e.g. `video`
// (uploadable) from `vae_name` (a model-file picker whose token happens to be named
// "video_vae").
function enrichToken(token, nodeMap, objectInfo, workflow = null) {
  const loc = nodeMap.get(token.name);
  if (!loc) return token;
  const info = objectInfo?.[loc.classType];
  const spec =
    info?.input?.required?.[loc.input] ||
    info?.input?.optional?.[loc.input] ||
    formatWidgetSpec(info, loc, workflow) ||
    dynamicComboSpec(info, loc, workflow);
  if (!Array.isArray(spec)) return token;
  const [type, cfg] = spec;
  // ComfyUI's own default for the input — what a section's Reset falls back to when
  // the node_types entry doesn't name a recommended value.
  if (cfg && cfg.default !== undefined)
    token = { ...token, nodeDefault: cfg.default };
  if (token.options && token.options.length) return token;
  if (type === "BOOLEAN") return { ...token, bool: true };
  // A combo (enum) is reported one of two ways: legacy nodes put the choices array
  // directly in `type` (e.g. VAELoader.vae_name); newer-schema nodes report the
  // string "COMBO" with the choices in cfg.options (e.g. KSamplerSelect.sampler_name).
  // A DynamicCombo (SaveVideo's `format`, its nested `format.codec`) lists its choices
  // as option objects, each keyed by the choice.
  const comboOptions =
    Array.isArray(type) ? type
    : type === "COMBO" ? cfg?.options
    : type === "COMFY_DYNAMICCOMBO_V3" && Array.isArray(cfg?.options) ?
      cfg.options.map((o) => o?.key).filter((k) => k != null)
    : null;
  if (Array.isArray(comboOptions)) {
    const key = (loc.input || "").toLowerCase();
    let uploadKind = null;
    if (cfg?.image_upload || key === "image") uploadKind = "image";
    else if (cfg?.video_upload || key === "video") uploadKind = "video";
    else if (cfg?.audio_upload || key === "audio") uploadKind = "audio";
    return { ...token, combo: true, comboOptions, uploadKind };
  }
  if (type === "FLOAT" || type === "INT") {
    // ComfyUI reports "unbounded" fields with sentinel bounds (±sys.maxsize,
    // ±float_max). Passed to <input min/max>, those break the spinner: the browser
    // uses `min` as the stepping base and at ~1e18+ magnitude can't represent normal
    // values, so the arrows do nothing. Drop bounds beyond the safe-integer range so
    // the field is treated as unbounded (arrows work) instead.
    const sane = (v) =>
      Number.isFinite(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER ? v : null;
    return {
      ...token,
      num: type === "INT" ? "int" : "float",
      min: sane(cfg?.min),
      max: sane(cfg?.max),
      step: sane(cfg?.step) ?? (type === "INT" ? 1 : null),
    };
  }
  return token;
}

// Some nodes grow widgets per choice of a combo — VHS_VideoCombine's `crf` / `pix_fmt`
// exist only for the video formats that take them — so /object_info doesn't list them
// as inputs. It describes them in that combo's `cfg.formats`: { choice: [[name, type,
// cfg?], …] }. Resolve an input from there, preferring the choice the node is set to
// in the workflow, and return it in the ordinary [type, cfg] input-spec shape.
function formatWidgetSpec(info, loc, workflow) {
  const inputs = {
    ...(info?.input?.required || {}),
    ...(info?.input?.optional || {}),
  };
  for (const [comboKey, spec] of Object.entries(inputs)) {
    const formats = Array.isArray(spec) ? spec[1]?.formats : null;
    if (!formats || typeof formats !== "object") continue;
    const current = workflow?.[loc.id]?.inputs?.[comboKey];
    const lists = [formats[current], ...Object.values(formats)].filter(
      Array.isArray,
    );
    for (const widgets of lists) {
      const w = widgets.find((x) => Array.isArray(x) && x[0] === loc.input);
      if (w) return [w[1], w[2] || {}];
    }
  }
  return null;
}

// A DynamicCombo input (COMFY_DYNAMICCOMBO_V3 — e.g. BlockSparseAttention's `method`)
// grows per-choice inputs that the API export stores as dotted keys (`selection.tau`)
// and /object_info nests under the combo's `options[].inputs`. Resolve such a key from
// the option the node is set to, in the ordinary [type, cfg] input-spec shape.
function dynamicComboSpec(info, loc, workflow) {
  const dot = (loc.input || "").lastIndexOf(".");
  if (dot <= 0) return null;
  const comboKey = loc.input.slice(0, dot);
  const childKey = loc.input.slice(dot + 1);
  const spec =
    info?.input?.required?.[comboKey] || info?.input?.optional?.[comboKey];
  if (!Array.isArray(spec) || spec[0] !== "COMFY_DYNAMICCOMBO_V3") return null;
  const current = workflow?.[loc.id]?.inputs?.[comboKey];
  const options = Array.isArray(spec[1]?.options) ? spec[1].options : [];
  for (const option of [options.find((o) => o?.key === current), ...options]) {
    const inputs = option?.inputs;
    const child = inputs?.required?.[childKey] || inputs?.optional?.[childKey];
    if (Array.isArray(child)) return child;
  }
  return null;
}

// The installed LoRA file list (for the dynamic-LoRA picker).
function loraOptionsFrom(objectInfo) {
  return (
    objectInfo?.LoraLoader?.input?.required?.lora_name?.[0] ||
    objectInfo?.LoraLoaderModelOnly?.input?.required?.lora_name?.[0] ||
    []
  );
}

// --- dynamic LoRA injection --------------------------------------------------
const clampStrength = (v) => Math.max(-5, Math.min(5, Number(v) || 0));
const linkEq = (a, b) =>
  Array.isArray(a) &&
  a.length === 2 &&
  Array.isArray(b) &&
  String(a[0]) === String(b[0]) &&
  a[1] === b[1];

// The MODEL link extra LoRAs splice onto: the model loader's output, or the last
// LoRA already stacked directly on it — so they land ahead of MODEL patches
// (attention backends, sparse attention, Spectrum, …) rather than between those and the
// sampler. Found by walking the `model` chain up from the node that samples with it
// (a sampler, else a guider — SamplerCustomAdvanced takes its model via the guider).
function loraModelSource(workflow) {
  const modelLink = (node) =>
    Array.isArray(node?.inputs?.model) && node.inputs.model.length === 2 ?
      node.inputs.model
    : null;
  const samplerClasses = new Set([
    "KSampler",
    "KSamplerAdvanced",
    "SamplerCustom",
    "SamplerCustomAdvanced",
  ]);
  const nodes = Object.values(workflow);
  const start =
    nodes.find((n) => samplerClasses.has(n?.class_type) && modelLink(n)) ||
    nodes.find((n) => /guider/i.test(n?.class_type || "") && modelLink(n)) ||
    nodes.find((n) => modelLink(n));
  if (!start) return null;

  // Upstream links, nearest the sampler first; the last is the loader's output.
  const chain = [];
  const seen = new Set();
  for (
    let link = modelLink(start);
    link && !seen.has(String(link[0]));
    link = modelLink(workflow[link[0]])
  ) {
    seen.add(String(link[0]));
    chain.push(link);
  }
  let source = chain[chain.length - 1];
  for (
    let i = chain.length - 2;
    i >= 0 && /lora/i.test(workflow[chain[i][0]]?.class_type || "");
    i--
  ) {
    source = chain[i];
  }
  return source;
}

// The media a workflow loads by itself: LoadImage/LoadAudio/LoadVideo nodes carrying a
// filename from the author's ComfyUI input folder. Like a baked LoRA, these would feed
// every run with nothing on screen to say so — and a file you don't have fails the run —
// so they're listed in the UI, where each can be pointed at another of your input files
// or left out of the run entirely.
const MEDIA_LOADER_INPUTS = [
  ["image", "image"],
  ["audio", "audio"],
  ["video", "video"],
];

// The loader's filename input, e.g. ["image", "she-hulk.webp"] — null for anything else.
// Core LoadVideo names its input `file`, not `video`.
function mediaLoaderInput(node) {
  if (!/load/i.test(node?.class_type || "")) return null;
  const inputs =
    node.class_type === "LoadVideo" ?
      [["file", "video"], ...MEDIA_LOADER_INPUTS]
    : MEDIA_LOADER_INPUTS;
  for (const [input, kind] of inputs) {
    const v = node.inputs?.[input];
    if (typeof v === "string" && v.trim()) return { input, kind, file: v };
  }
  return null;
}

function workflowMedia(workflow, references = []) {
  // Loaders a reference collection already wires: they're shown on that reference field,
  // and adding your own files there replaces them (applyReferenceCollections).
  const inReference = new Map();
  for (const ref of references || []) {
    const target = workflow[ref.targetNodeId];
    for (const w of ref.wires || []) {
      for (const [k, v] of Object.entries(target?.inputs || {})) {
        if (k.startsWith(w.prefix) && Array.isArray(v) && v.length === 2)
          inReference.set(String(v[0]), ref.label || ref.name);
      }
    }
  }
  return Object.entries(workflow || {})
    .map(([id, n]) => ({ id, n, m: mediaLoaderInput(n) }))
    .filter((x) => x.m)
    .map(({ id, n, m }) => ({
      nodeId: String(id),
      input: m.input,
      kind: m.kind,
      file: m.file,
      title: n._meta?.title || n.class_type,
      reference: inReference.get(String(id)) || null,
    }))
    .sort((a, b) => Number(a.nodeId) - Number(b.nodeId));
}

// Take a loader out of the graph, dropping the inputs that pointed at it (a reference
// slot, or an optional input). What's left is a run without that media.
function removeMediaNode(workflow, id) {
  for (const n of Object.values(workflow)) {
    for (const [k, v] of Object.entries(n.inputs || {})) {
      if (Array.isArray(v) && v.length === 2 && String(v[0]) === String(id))
        delete n.inputs[k];
    }
  }
  delete workflow[String(id)];
}

// The UI's state for those loaders: a different file is written into the node, and one
// switched off is removed.
function applyWorkflowMedia(workflow, media) {
  for (const m of Array.isArray(media) ? media : []) {
    const node = workflow[String(m?.nodeId)];
    if (!node) continue;
    if (m.enabled === false) {
      removeMediaNode(workflow, m.nodeId);
      continue;
    }
    const cur = mediaLoaderInput(node);
    if (cur && m.file) node.inputs[cur.input] = String(m.file);
  }
  return workflow;
}

// The files in ComfyUI's input folder, per kind — what those loaders can be pointed at.
function mediaOptionsFrom(objectInfo) {
  // Legacy nodes put the file list in the spec's first slot; newer-schema ones (core
  // LoadVideo) report "COMBO" there with the list in cfg.options.
  const opts = (cls, input) => {
    const spec = objectInfo?.[cls]?.input?.required?.[input];
    if (!Array.isArray(spec)) return null;
    return Array.isArray(spec[0]) ? spec[0]
      : spec[0] === "COMBO" ? spec[1]?.options
      : null;
  };
  const list = (v) =>
    Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  return {
    image: list(opts("LoadImage", "image")),
    audio: list(opts("LoadAudio", "audio")),
    video: list(opts("LoadVideo", "file") || opts("VHS_LoadVideo", "video")),
  };
}

// The LoRA loaders a workflow already carries. A workflow exported straight from
// ComfyUI keeps its LoRAs baked into the graph, where they'd apply to every run without
// showing up anywhere in the UI — so they're listed in the LoRA panel alongside the ones
// you add, and can be re-pointed, re-weighted or switched off.
function workflowLoras(workflow) {
  return Object.entries(workflow || {})
    .filter(
      ([, n]) =>
        /lora/i.test(n?.class_type || "") &&
        typeof n?.inputs?.lora_name === "string",
    )
    .map(([id, n]) => ({
      nodeId: String(id),
      name: n.inputs.lora_name,
      strength: clampStrength(
        n.inputs.strength_model ?? n.inputs.strength ?? 1,
      ),
      title: n._meta?.title || n.class_type,
      modelOnly: !Array.isArray(n.inputs.clip),
    }))
    .sort((a, b) => Number(a.nodeId) - Number(b.nodeId));
}

// Take one of those nodes out of the graph, closing the chain: each output is
// reconnected to the input it patched (MODEL→model, CLIP→clip), so what came before the
// LoRA now feeds whatever came after it.
function removeLoraNode(workflow, id) {
  const node = workflow[String(id)];
  if (!node) return;
  const asLink = (v) => (Array.isArray(v) && v.length === 2 ? v : null);
  const bySlot = [asLink(node.inputs?.model), asLink(node.inputs?.clip)];
  for (const n of Object.values(workflow)) {
    for (const [k, v] of Object.entries(n.inputs || {})) {
      if (!asLink(v) || String(v[0]) !== String(id)) continue;
      const src = bySlot[v[1]] || bySlot[0];
      if (src) n.inputs[k] = src;
      else delete n.inputs[k];
    }
  }
  delete workflow[String(id)];
}

// Write the LoRA panel's state back onto the workflow's own LoRA nodes: an edited file
// or strength goes into the node, and one switched off is removed. Rows without a
// nodeId are the LoRAs added in the UI — injectLoras splices those in.
function applyWorkflowLoras(workflow, loras) {
  for (const l of Array.isArray(loras) ? loras : []) {
    if (!l?.nodeId || !workflow[String(l.nodeId)]) continue;
    if (l.enabled === false || !l.name) {
      removeLoraNode(workflow, l.nodeId);
      continue;
    }
    const inputs = workflow[String(l.nodeId)].inputs;
    inputs.lora_name = String(l.name);
    const s = clampStrength(l.strength);
    for (const k of ["strength_model", "strength_clip", "strength"])
      if (k in inputs) inputs[k] = s;
  }
  return workflow;
}

// Splice a chain of LoraLoader nodes between the workflow's MODEL/CLIP source and
// everything that consumes them — so any workflow gets extra LoRAs without being
// pre-wired. `loras` is [{name, strength}]. Throws if no MODEL source is found.
function injectLoras(workflow, loras) {
  const enabled = (Array.isArray(loras) ? loras : []).filter(
    (l) => l && l.name,
  );
  if (!enabled.length) return workflow;

  const modelSource = loraModelSource(workflow);
  if (!modelSource)
    throw new Error(
      "Couldn't find a MODEL input to attach LoRAs to (is this a checkpoint workflow?).",
    );

  let clipSource = null;
  for (const node of Object.values(workflow)) {
    // Any CLIP text encoder (CLIPTextEncode, CLIPTextEncodeSDXL, …) with a clip link.
    if (
      /cliptextencode/i.test(node.class_type || "") &&
      Array.isArray(node.inputs?.clip)
    ) {
      clipSource = node.inputs.clip;
      break;
    }
  }
  const useClip = !!clipSource;

  // Capture consumers of the original sources BEFORE adding the lora nodes.
  const modelConsumers = [];
  const clipConsumers = [];
  for (const [id, node] of Object.entries(workflow)) {
    for (const [k, v] of Object.entries(node.inputs || {})) {
      if (linkEq(v, modelSource)) modelConsumers.push([id, k]);
      if (useClip && linkEq(v, clipSource)) clipConsumers.push([id, k]);
    }
  }

  let nextId =
    1 +
    Math.max(
      0,
      ...Object.keys(workflow)
        .map((k) => Number(k))
        .filter(Number.isFinite),
    );
  let prevModel = modelSource;
  let prevClip = clipSource;
  for (const l of enabled) {
    const id = String(nextId++);
    const s = clampStrength(l.strength);
    if (useClip) {
      workflow[id] = {
        class_type: "LoraLoader",
        inputs: {
          lora_name: l.name,
          strength_model: s,
          strength_clip: s,
          model: prevModel,
          clip: prevClip,
        },
      };
      prevModel = [id, 0];
      prevClip = [id, 1];
    } else {
      workflow[id] = {
        class_type: "LoraLoaderModelOnly",
        inputs: { lora_name: l.name, strength_model: s, model: prevModel },
      };
      prevModel = [id, 0];
    }
  }
  for (const [id, k] of modelConsumers) workflow[id].inputs[k] = prevModel;
  if (useClip)
    for (const [id, k] of clipConsumers) workflow[id].inputs[k] = prevClip;
  return workflow;
}

// Remove an optional "patch" node (e.g. Sage Attention) and reconnect its
// passthrough, so it can be disabled for users who don't have that custom node
// installed. The passthrough source is the node's `model` link input (or its sole
// link input); consumers of the node's output are rewired to that source.
function bypassNode(workflow, id, objectInfo = null) {
  const node = workflow[id];
  if (!node) return;
  const linkInputs = Object.entries(node.inputs || {}).filter(
    ([, v]) => Array.isArray(v) && v.length === 2,
  );
  // Which input carries the signal that should survive the node's removal. Inferring it
  // works for single-in/single-out patches (a `model` input, or the only link input), but
  // a node with several link inputs has to name it: `_meta.bypass_passthrough: "positive"`.
  // Without a name, /object_info's types settle it per output, as ComfyUI's own bypass
  // does (a Bypass box on any section — see passthroughPlan).
  const libEntry = loadNodeTypes(NODE_TYPES_DIR).get(node.class_type);
  applyBypassSets(workflow, id, libEntry?.bypass_sets);
  const named = node._meta?.bypass_passthrough || libEntry?.bypass_passthrough;
  const plan = named ? null : passthroughPlan(workflow, id, objectInfo);
  const src =
    (named && Array.isArray(node.inputs?.[named]) && node.inputs[named]) ||
    (Array.isArray(node.inputs?.model) && node.inputs.model) ||
    (linkInputs.length === 1 ? linkInputs[0][1] : null);
  for (const n of Object.values(workflow)) {
    for (const [k, v] of Object.entries(n.inputs || {})) {
      if (Array.isArray(v) && v.length === 2 && String(v[0]) === String(id)) {
        // Known types decide per output (unmatched → disconnected); else the guess.
        const via = plan ? plan.get(Number(v[1])) : src;
        if (via) n.inputs[k] = via;
        else delete n.inputs[k];
      }
    }
  }
  delete workflow[id];
}

// Every node's section gets a "Bypass" box in the form, except the patch nodes that
// already have their own enable/disable toggle.
function passableIds(workflow, bypassable) {
  const own = new Set((bypassable || []).map((b) => String(b.id)));
  return Object.keys(workflow || {}).filter((id) => !own.has(id));
}

// How a bypassed node is wired around, by ComfyUI's bypass rule: each of its outputs
// the workflow uses is fed instead from one of the node's own link inputs of the same
// type ("*" matches anything). Returns Map(output slot → that input's link); an output
// with no such input is left out, so whatever it fed is disconnected (a bypassed
// loader or sampler has nothing to pass on — ComfyUI then reports what's missing).
// null when the node's types aren't known (ComfyUI offline): the caller guesses.
function passthroughPlan(workflow, id, objectInfo) {
  const node = workflow?.[id];
  const info = objectInfo?.[node?.class_type];
  if (!node || !info) return null;
  const outTypes = Array.isArray(info.output) ? info.output : [];
  const declared = { ...(info.input?.required || {}), ...(info.input?.optional || {}) };
  const order = [
    ...(info.input_order?.required || []),
    ...(info.input_order?.optional || []),
    ...Object.keys(declared),
  ];
  const links = [...new Set(order)]
    .filter((k) => Array.isArray(node.inputs?.[k]) && node.inputs[k].length === 2)
    .map((k) => ({ type: declared[k]?.[0], link: node.inputs[k] }))
    .filter((l) => typeof l.type === "string");
  const used = new Set();
  for (const n of Object.values(workflow))
    for (const v of Object.values(n?.inputs || {}))
      if (Array.isArray(v) && v.length === 2 && String(v[0]) === String(id))
        used.add(Number(v[1]));
  const plan = new Map();
  for (const slot of used) {
    const t = outTypes[slot];
    if (typeof t !== "string") continue;
    const match = links.find((l) => l.type === t || l.type === "*" || t === "*");
    if (match) plan.set(slot, match.link);
  }
  return plan;
}

// What a node's removal changes further down the graph: `bypass_sets` in its node_types
// entry maps "Class.input" → value, written on every node of that class the removed
// node fed, directly or not. Video HDR's sets Create Video's color space to sRGB, since
// without it the frames reaching Create Video are SDR.
function applyBypassSets(workflow, id, sets) {
  if (!sets || typeof sets !== "object") return;
  const fed = new Set();
  const stack = [String(id)];
  while (stack.length) {
    const cur = stack.pop();
    for (const [nid, n] of Object.entries(workflow)) {
      if (fed.has(nid)) continue;
      const linked = Object.values(n?.inputs || {}).some(
        (v) => Array.isArray(v) && v.length === 2 && String(v[0]) === cur,
      );
      if (linked) {
        fed.add(nid);
        stack.push(nid);
      }
    }
  }
  for (const [target, value] of Object.entries(sets)) {
    const dot = target.indexOf(".");
    if (dot <= 0) continue;
    const cls = target.slice(0, dot);
    const input = target.slice(dot + 1);
    for (const nid of fed)
      if (workflow[nid]?.class_type === cls) workflow[nid].inputs[input] = value;
  }
}

// Nodes that only make sense alongside a bypassable one name it with
// `_meta.bypass_with: "<id>"` (the Math Expression scaling Create Video's fps by the frame
// generation multiplier) — disabling that node removes them as well, each reconnecting
// its own passthrough (`_meta.bypass_passthrough`).
function bypassDependents(workflow, ids) {
  const off = new Set((ids || []).map(String));
  return Object.entries(workflow || {})
    .filter(([id, n]) => !off.has(id) && off.has(String(n?._meta?.bypass_with ?? "")))
    .map(([id]) => id);
}

// Nodes an author marked `_meta.bypassable` — the UI offers an enable/disable toggle
// for each (so an optional custom node can be turned off). `_meta.bypassed_by_default`
// ships the toggle *off*, for a node that shouldn't impose anything until asked for;
// saved settings still win once the workflow has been run.
function bypassableNodes(workflow) {
  return Object.entries(workflow || {})
    .filter(([, n]) => n?._meta?.bypassable)
    .map(([id, n]) => ({
      id,
      title: n._meta.title || `Node ${id}`,
      off: !!n._meta.bypassed_by_default,
    }));
}

// --- reference-video tails ----------------------------------------------------
// "Use only the last N seconds of this reference." Reference frames ride through
// every sampling step, so trimming a reference to the part that matters (the tail,
// when continuing a shot) is the cheapest way to cut a run's cost.
//
// Implemented as `skip_first_frames` on the reference's own loader rather than by
// re-encoding a trimmed file: it's frame-exact, instant, and VHS_LoadVideo derives
// the audio start from the same input, so the reference keeps its soundtrack in sync.
const DEFAULT_TAIL_INPUT = "skip_first_frames";

// A video loader supports tailing if it has the skip input. `grid: [k, r]` comes
// from the node's `_meta.tail_frame_grid` and snaps the kept frame count down to
// `n % k === r`: MiniMax H3 truncates reference frames *from the end* to reach its
// 17k+5 grid, which on a continuation would throw away the newest frames — exactly
// the ones being continued from.
function tailSupport(workflow, nodeId) {
  const node = workflow?.[nodeId];
  const input = node?._meta?.tail_input || DEFAULT_TAIL_INPUT;
  if (!node?.inputs || !(input in node.inputs)) return null;
  const g = node._meta?.tail_frame_grid;
  const grid =
    (
      Array.isArray(g) &&
      g.length === 2 &&
      g.every((n) => Number.isInteger(n) && n > 0)
    ) ?
      g
    : null;
  return { input, grid };
}

// --- reference labels -------------------------------------------------------
// MiniMaxH3ReferenceToVideo presents its references to the text encoder in a fixed
// order — images, then for each video its soundtrack's <Audio j> label immediately
// before that video's <Video k>, then standalone audio. So a wired soundtrack
// *claims an audio number*, and a separately attached audio file becomes <Audio 2>.
// The UI can only show the real tags if it knows which video loaders have their
// soundtrack connected, which is per-workflow: report it per video token.
function videoHasSoundtrack(workflow, nodeId) {
  for (const node of Object.values(workflow || {})) {
    for (const [k, v] of Object.entries(node?.inputs || {})) {
      if (
        k.startsWith("ref_video_audios.") &&
        Array.isArray(v) &&
        String(v[0]) === String(nodeId)
      )
        return true;
    }
  }
  return false;
}

// Which label scheme the client should apply, or null to leave its own numbering
// alone. Node-specific by nature, so it's named rather than assumed.
function refLabelScheme(workflow) {
  const has = (cls) =>
    Object.values(workflow || {}).some((n) => n?.class_type === cls);
  if (has("MiniMaxH3ReferenceToVideo")) return "minimax_h3";
  if (has("TextEncodeQwenImage21")) return "qwen_image"; // <image1>, <image2>, …
  return null;
}

// Frame count / fps of a local video, for turning seconds-of-tail into an exact
// frame offset. `nb_frames` is missing from some containers, so fall back to a
// packet count and finally to duration × fps.
let ffprobeMissing = false;
function probeVideo(file) {
  if (ffprobeMissing) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-count_packets",
        "-show_entries",
        "stream=nb_frames,nb_read_packets,r_frame_rate,duration",
        "-of",
        "json",
        file,
      ],
      { timeout: 30000, windowsHide: true },
      (err, stdout) => {
        if (err) {
          if (err.code === "ENOENT") ffprobeMissing = true;
          return resolve(null);
        }
        let s;
        try {
          s = JSON.parse(stdout)?.streams?.[0];
        } catch {
          return resolve(null);
        }
        const [num, den] = String(s?.r_frame_rate || "").split("/");
        const fps = Number(num) / (Number(den) || 1);
        const duration = Number(s?.duration);
        const frames =
          Number(s?.nb_frames) ||
          Number(s?.nb_read_packets) ||
          (Number.isFinite(fps) && Number.isFinite(duration) ?
            Math.round(fps * duration)
          : 0);
        if (!Number.isFinite(fps) || fps <= 0 || !frames) return resolve(null);
        resolve({
          fps,
          frames,
          duration: Number.isFinite(duration) ? duration : frames / fps,
        });
      },
    );
  });
}

// Largest frame count ≤ `keep` that lands on the loader's grid (see tailSupport).
function snapTailFrames(keep, grid) {
  if (!grid) return keep;
  const [k, r] = grid;
  const rem = ((r % k) + k) % k;
  const snapped = keep - (((keep % k) - rem + k) % k);
  return snapped >= rem && snapped > 0 ? snapped : rem || k;
}

// Apply the UI's per-reference tails to their loader nodes. `tails` is
// { tokenName: { seconds, id } } (id = gallery item, so the file can be probed).
// Returns { effective, warnings }: what was actually applied (recorded on the
// History entry) and anything that couldn't be, so the client can say so.
async function applyTails(workflow, nodeMap, tails) {
  const effective = {};
  const warnings = [];
  for (const [name, spec] of Object.entries(tails || {})) {
    const seconds = Number(spec?.seconds);
    if (!(seconds > 0)) continue; // 0 / blank = whole clip
    const loc = nodeMap.get(name);
    const support = loc && tailSupport(workflow, loc.id);
    if (!support) continue; // slot pruned, or its loader can't skip frames
    const entry =
      spec?.id ? readJson(IMAGES_FILE).find((i) => i.id === spec.id) : null;
    const probe =
      entry ? await probeVideo(path.join(INPUT_DIR, entry.storedName)) : null;
    if (!probe) {
      warnings.push(
        `Couldn't read the length of ${entry?.name || name}${ffprobeMissing ? " (ffprobe not found on PATH)" : ""} — ` +
          "used the whole clip.",
      );
      continue;
    }
    const keep = snapTailFrames(
      Math.min(probe.frames, Math.max(1, Math.round(seconds * probe.fps))),
      support.grid,
    );
    workflow[loc.id].inputs[support.input] = Math.max(0, probe.frames - keep);
    effective[name] = {
      seconds: Math.round((keep / probe.fps) * 100) / 100,
      frames: keep,
      sourceFrames: probe.frames,
      skipped: Math.max(0, probe.frames - keep),
    };
  }
  return { effective, warnings };
}

// --- ComfyUI errors → friendly text ------------------------------------------
// Turn a /prompt validation rejection (node_errors) into readable lines instead
// of dumping raw JSON on the job card. A missing model reads as e.g.
// "CheckpointLoaderSimple (node 12): Value not in list — ckpt_name: 'x' not in […]".
function formatComfyPromptError(body) {
  const lines = [];
  if (body?.error) {
    const e = body.error;
    const base = e.message || (typeof e === "string" ? e : "");
    if (base) lines.push(e.details ? `${base}: ${e.details}` : base);
  }
  for (const [nodeId, info] of Object.entries(body?.node_errors || {})) {
    const where =
      info.class_type ?
        `${info.class_type} (node ${nodeId})`
      : `node ${nodeId}`;
    for (const e of info.errors || []) {
      let detail = e.details || "";
      if (detail.length > 300) detail = detail.slice(0, 297) + "…";
      lines.push(
        detail ?
          `${where}: ${e.message} — ${detail}`
        : `${where}: ${e.message}`,
      );
    }
  }
  return lines.length ? lines.join("\n") : "ComfyUI rejected the workflow.";
}

// Turn a /history execution_error into a readable one-liner. Common failures
// (out of VRAM, model mismatch, missing file) get a short plain-English headline
// instead of the raw traceback message.
function formatComfyExecError(entry) {
  const m = (entry.status?.messages || []).find(
    (x) => x[0] === "execution_error",
  );
  const info = m?.[1] || {};
  const raw = info.exception_message || "";
  const where = info.node_type ? `${info.node_type}: ` : "";
  const hay = `${info.exception_type || ""} ${raw}`.toLowerCase();
  if (
    hay.includes("out of memory") ||
    hay.includes("outofmemory") ||
    hay.includes("cuda oom")
  ) {
    return `${where}Out of VRAM — the GPU ran out of memory. Try a lower resolution, fewer frames/steps, or a lighter model.`;
  }
  if (
    hay.includes("error(s) in loading state_dict") ||
    hay.includes("size mismatch")
  ) {
    return `${where}Model mismatch — a loaded checkpoint/LoRA doesn't fit this workflow's nodes.`;
  }
  if (
    hay.includes("no such file") ||
    hay.includes("filenotfounderror") ||
    hay.includes("cannot find")
  ) {
    return `${where}Missing file — a model or input the workflow needs isn't where ComfyUI expects it.`;
  }
  if (!raw) return "ComfyUI reported an execution error.";
  return `${where}${raw}`;
}

// --- live progress via the ComfyUI websocket ---------------------------------
// ComfyUI broadcasts run progress (sampler steps, etc.) over /ws. We keep one
// connection per ComfyUI server in use and remember the latest {value,max} per prompt so /api/comfy/status
// can report a % while a run is in flight. The socket is opened lazily when a run
// is generated/polled, and the next poll reconnects it if it dropped.
const COMFY_CLIENT_ID = "kie-seedance-ui";
// server URL → { ws, connecting, currentPrompt }. `currentPrompt` is the prompt that
// server is executing — each runs one at a time, so it's per connection.
const comfySockets = new Map();
// Servers that were removed or re-addressed in the settings: hang up on them.
function closeStaleComfySockets() {
  const live = new Map(comfyInstances().map((i) => [i.url, comfyAuthHeaders(i).Authorization || ""]));
  for (const [url, conn] of comfySockets) {
    if (live.get(url) === conn.auth) continue; // same address, same sign-in
    comfySockets.delete(url);
    try {
      conn.ws?.close();
    } catch {
      /* already closed */
    }
  }
}
const comfyProgress = new Map(); // promptId -> { value, max, updatedAt }

// When ComfyUI actually began executing each prompt (epoch ms) — distinct from the
// History entry's createdAt, which is when it was submitted and may have sat in the
// queue behind earlier runs. Kept here for live polls and written onto the pending
// History entry as `execStartedAt`. `exact` marks ComfyUI's own timestamp; a guess
// (first seen running after a server restart) is replaced by the exact one later.
const comfyExecStart = new Map(); // promptId -> { at, exact }
function recordComfyExecStart(promptId, at, exact = true) {
  if (!promptId || !Number.isFinite(at)) return;
  const prev = comfyExecStart.get(promptId);
  if (prev && (prev.exact || !exact)) return;
  if (comfyExecStart.size > 500) comfyExecStart.clear(); // bounded; history keeps the value
  comfyExecStart.set(promptId, { at, exact });
  try {
    const entries = readJson(HISTORY_FILE);
    const entry = entries.find((e) => e.taskId === promptId);
    if (!entry || entry.status !== "pending") return;
    if (entry.execStartedAt && !(exact && !entry.execStartedAtExact)) return;
    entry.execStartedAt = at;
    if (exact) delete entry.execStartedAtExact;
    else entry.execStartedAtExact = false;
    writeJson(HISTORY_FILE, entries);
  } catch {
    /* unreadable history — the in-memory value still drives live polls */
  }
}
function comfyExecStartFor(promptId) {
  const known = comfyExecStart.get(promptId);
  if (known) return known.at;
  try {
    const e = readJson(HISTORY_FILE).find((x) => x.taskId === promptId);
    if (Number.isFinite(e?.execStartedAt)) {
      comfyExecStart.set(promptId, {
        at: e.execStartedAt,
        exact: e.execStartedAtExact !== false,
      });
      return e.execStartedAt;
    }
  } catch {
    /* unreadable history */
  }
  return null;
}

// Latent preview frames. ComfyUI's binary frame is [4B big-endian event type]
// [4B big-endian image type][image bytes] and names no prompt — but the JSON
// `progress` message naming one is broadcast immediately before it, and ComfyUI
// executes one prompt at a time, so the frame belongs to its connection's currentPrompt.
// Only the newest frame per prompt is kept.
const PREVIEW_EVENT_IMAGE = 1;
const PREVIEW_MIME = { 1: "image/jpeg", 2: "image/png" };
const PREVIEW_MAX_PROMPTS = 8; // ~30-80 KB each — a hard ceiling on this cache
// promptId -> { buf, mime, seq, updatedAt, anim? }. `anim` exists only on an animated
// run: { length, frames: Map(index -> { buf, seq }) }.
const comfyPreview = new Map();
let previewSeq = 0;

// Animated previews (video runs). VideoHelperSuite, when the prompt asks for it (see
// vhsPreviewExtra), replaces the single first-frame preview with one JPEG per latent
// frame: a JSON `VHS_latentpreview` { length, rate } event, then binary frames laid
// out [4B type=1][4B 1][4B 1][4B frame index][16B node id][JPEG] (ComfyUI prepends
// the event type to VHS's own two-word header). A plain ComfyUI frame has its JPEG
// at byte 8, so the two are told apart by where the image starts.
// Every frame is kept here; which of them a tab shows (every nth) and how fast it
// loops them are that tab's own settings, so nothing about a run's preview is lost
// when this server restarts mid-run.
const VHS_FRAME_INDEX = 12;
const VHS_FRAME_HEADER = 32;
const PREVIEW_MAX_FRAMES = 512; // per prompt — far above any real latent frame count

// extra_data that switches VideoHelperSuite's animated previews on for one prompt. It
// only reads these two keys; rate 0 = its own per-model default (real-time playback).
function vhsPreviewExtra() {
  return {
    workflow: { extra: { VHS_latentpreview: true, VHS_latentpreviewrate: 0 } },
  };
}

function previewAnim(pid) {
  let entry = comfyPreview.get(pid);
  if (!entry) {
    entry = { buf: null, mime: "image/jpeg", seq: 0, updatedAt: Date.now() };
    comfyPreview.set(pid, entry);
    if (comfyPreview.size > PREVIEW_MAX_PROMPTS) pruneComfyPreview(true);
  }
  entry.anim ||= { length: 0, frames: new Map() };
  return entry;
}

// A sampler announcing its animated preview. A second sampler in the same run (Wan
// 2.2's high/low pair) announces again: its frames overwrite the first's in place.
function beginPreviewAnim(pid, data) {
  const { anim } = previewAnim(pid);
  const length = Math.floor(Number(data?.length));
  if (Number.isFinite(length) && length > 0) anim.length = length;
  for (const i of anim.frames.keys())
    if (anim.length && i >= anim.length) anim.frames.delete(i);
}

const isJpegAt = (view, at) =>
  view.byteLength > at + 1 && view.getUint16(at) === 0xffd8;

function capturePreview(data, conn) {
  if (!(data instanceof ArrayBuffer) || data.byteLength < 8) return;
  const view = new DataView(data);
  if (view.getUint32(0) !== PREVIEW_EVENT_IMAGE) return; // some other binary event
  const mime = PREVIEW_MIME[view.getUint32(4)];
  const pid = conn.currentPrompt;
  if (!mime || !pid) return;
  if (!isJpegAt(view, 8) && isJpegAt(view, VHS_FRAME_HEADER)) {
    const index = view.getUint32(VHS_FRAME_INDEX);
    if (index >= PREVIEW_MAX_FRAMES) return;
    const entry = previewAnim(pid);
    const { anim } = entry;
    const buf = Buffer.from(data, VHS_FRAME_HEADER);
    anim.frames.set(index, { buf, seq: ++previewSeq });
    // The newest frame doubles as the still, for a client that asks without an index.
    Object.assign(entry, { buf, mime, seq: previewSeq, updatedAt: Date.now() });
    broadcastPreview(pid, previewSeq, index);
    return;
  }
  // Buffer.from(arrayBuffer, 8) is a view, not a copy — the socket hands us a fresh
  // buffer per message, so there's nothing to clone.
  comfyPreview.set(pid, {
    buf: Buffer.from(data, 8),
    mime,
    seq: ++previewSeq,
    updatedAt: Date.now(),
  });
  if (comfyPreview.size > PREVIEW_MAX_PROMPTS) pruneComfyPreview(true);
  broadcastPreview(pid, previewSeq);
}

// KJNodes' Model Preview Override (ModelPreviewOverrideKJ) draws its own preview —
// optionally decoded with a tiny VAE, at a higher resolution, and with preview_frames
// > 1 as a whole looping clip (MP4 when NVENC is there, else animated WebP) — and, with
// suppress_default_preview, silences the stock frames while its model samples. It sends
// each one as a JSON `kj_preview_override` event with the image base64-encoded. Like
// the binary frames it names no prompt, and it goes to the prompt's client_id — none
// for an ordinary GENie run, so it's broadcast and reaches this socket. Each replaces
// the prompt's still (a clip is one still to us); a later stock or VHS frame (a second
// sampler without the override) takes over again.
const KJ_PREVIEW_MIME = new Set(["image/jpeg", "image/png", "image/webp", "video/mp4"]);
const KJ_PREVIEW_MAX_B64 = 48 * 1024 * 1024; // ~36 MB decoded — a sanity ceiling
function captureKjPreview(data, conn) {
  const pid = conn.currentPrompt;
  const b64 = data?.image;
  if (!pid || typeof b64 !== "string" || !b64 || b64.length > KJ_PREVIEW_MAX_B64)
    return;
  // The step-0 noise frame names no mime; it's always a JPEG.
  const mime = KJ_PREVIEW_MIME.has(data.mime) ? data.mime : "image/jpeg";
  const buf = Buffer.from(b64, "base64");
  if (!buf.length) return;
  comfyPreview.set(pid, { buf, mime, seq: ++previewSeq, updatedAt: Date.now() });
  if (comfyPreview.size > PREVIEW_MAX_PROMPTS) pruneComfyPreview(true);
  broadcastPreview(pid, previewSeq);
}

// Frames go stale far faster than progress, hence the shorter TTL. `force` also
// evicts the oldest prompt so a burst of abandoned runs can't pile up.
function pruneComfyPreview(force) {
  const cutoff = Date.now() - 2 * 60 * 1000;
  for (const [pid, f] of comfyPreview)
    if (f.updatedAt < cutoff) comfyPreview.delete(pid);
  while (force && comfyPreview.size > PREVIEW_MAX_PROMPTS)
    comfyPreview.delete(comfyPreview.keys().next().value);
}

function ensureComfyWs(inst = comfyInstance()) {
  const url = inst?.url;
  if (!url) return;
  let conn = comfySockets.get(url);
  if (!conn)
    comfySockets.set(
      url,
      (conn = {
        ws: null,
        connecting: false,
        currentPrompt: null,
        auth: comfyAuthHeaders(inst).Authorization || "",
      }),
    );
  if (conn.ws || conn.connecting) return;
  conn.connecting = true;
  let ws;
  try {
    // The `ws` package, not Node's built-in WebSocket: that one always negotiates
    // permessage-deflate and drops the connection on any message over 4 MB
    // decompressed — and Model Preview Override sends each preview clip as one
    // base64 JSON message of several MB. Without compression `maxPayload` is the only
    // cap. Request headers are an option here (browsers can't send them); a login
    // node such as ComfyUI-Login also reads the token from the address, for sockets.
    const auth = comfyAuthHeaders(inst);
    const token = inst.auth?.type === "bearer" ? `&token=${encodeURIComponent(inst.auth.secret)}` : "";
    ws = new WebSocket(
      url.replace(/^http/i, "ws") + `/ws?clientId=${COMFY_CLIENT_ID}${token}`,
      {
        perMessageDeflate: false,
        maxPayload: 256 * 1024 * 1024,
        ...(auth.Authorization ? { headers: auth } : {}),
      },
    );
    // Preview frames then arrive as ArrayBuffers, in order. The default ("blob")
    // would force an await per frame and let two frames land out of order.
    ws.binaryType = "arraybuffer";
  } catch {
    conn.connecting = false;
    return;
  }
  const drop = () => {
    if (conn.ws === ws) conn.ws = null;
    conn.connecting = false;
    conn.currentPrompt = null; // stale after a reconnect — don't misattribute frames
  };
  ws.addEventListener("open", () => {
    conn.ws = ws;
    conn.connecting = false;
  });
  ws.addEventListener("close", drop);
  ws.addEventListener("error", drop);
  ws.addEventListener("message", (ev) => {
    if (typeof ev.data !== "string") {
      // Binary = a latent preview frame. binaryType is "arraybuffer" above; the Blob
      // branch only guards against that ever not being honored.
      if (ev.data instanceof ArrayBuffer) capturePreview(ev.data, conn);
      else
        ev.data
          ?.arrayBuffer?.()
          .then((buf) => capturePreview(buf, conn))
          .catch(() => {});
      return;
    }
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    const { type, data } = msg || {};
    // A run started elsewhere takes the GPU back from the LLM — when it's this PC's GPU.
    if (url === gpuComfyUrl()) llm.onComfyEvent(type);
    if (type === "execution_start" || type === "executing") {
      if (data?.prompt_id) conn.currentPrompt = data.prompt_id;
      if (type === "execution_start" && data?.prompt_id) {
        const ts = Number(data.timestamp);
        recordComfyExecStart(
          data.prompt_id,
          Number.isFinite(ts) && ts > 0 ? ts : Date.now(),
        );
      }
    } else if (type === "VHS_latentpreview") {
      // Names no prompt, like the frames that follow it.
      if (conn.currentPrompt) beginPreviewAnim(conn.currentPrompt, data);
    } else if (type === "kj_preview_override") {
      captureKjPreview(data, conn);
    } else if (type === "progress") {
      const pid = data?.prompt_id || conn.currentPrompt;
      if (pid) conn.currentPrompt = pid; // the preview frame that follows belongs to this prompt
      if (pid && Number.isFinite(data?.value) && Number.isFinite(data?.max)) {
        comfyProgress.set(pid, {
          value: data.value,
          max: data.max,
          updatedAt: Date.now(),
        });
      }
    } else if (
      type === "executed" ||
      type === "execution_success" ||
      type === "execution_error" ||
      type === "execution_interrupted"
    ) {
      if (data?.prompt_id) comfyProgress.delete(data.prompt_id);
      // Previews survive `executed` (that fires per output node) — only a finished
      // or failed run drops one.
      if (data?.prompt_id && type !== "executed") {
        comfyPreview.delete(data.prompt_id);
      }
    }
  });
}

// Sampler passes behind each prompt's progress bar, recorded when it's queued. Falls
// back to the run's History entry after a server restart, then caches the answer.
const comfyProgressPasses = new Map(); // promptId → passes
function progressPassesFor(promptId) {
  if (!comfyProgressPasses.has(promptId)) {
    let passes = 1;
    try {
      passes =
        readJson(HISTORY_FILE).find((e) => e.taskId === promptId)
          ?.progressPasses || 1;
    } catch {
      /* unreadable history — assume a single pass */
    }
    if (comfyProgressPasses.size > 500) comfyProgressPasses.clear(); // bounded; entries re-derive
    comfyProgressPasses.set(promptId, passes);
  }
  return comfyProgressPasses.get(promptId);
}

// Drop progress we haven't heard about in 10 min (finished/abandoned prompts).
function pruneComfyProgress() {
  const cutoff = Date.now() - 10 * 60 * 1000;
  for (const [pid, p] of comfyProgress)
    if (p.updatedAt < cutoff) comfyProgress.delete(pid);
}

// --- system stats (CPU / RAM / GPU / VRAM) -----------------------------------
// CPU % is derived from host cpu-time deltas between calls (non-blocking). GPU
// utilization + VRAM come from `nvidia-smi` when present; if it isn't (no NVIDIA
// GPU / not on PATH), VRAM falls back to ComfyUI's /system_stats and GPU % is null.
function cpuSnapshot() {
  let idle = 0;
  let total = 0;
  for (const c of os.cpus()) {
    for (const t of Object.values(c.times)) total += t;
    idle += c.times.idle;
  }
  return { idle, total };
}
let lastCpuSnap = null;
function cpuPercent() {
  const now = cpuSnapshot();
  const prev = lastCpuSnap;
  lastCpuSnap = now;
  if (!prev) return null; // need two samples; first call primes it
  const idleD = now.idle - prev.idle;
  const totalD = now.total - prev.total;
  if (totalD <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((1 - idleD / totalD) * 100)));
}

let nvidiaSmiMissing = false; // stop shelling out once we know it's not there
function nvidiaSmi() {
  if (nvidiaSmiMissing) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      "nvidia-smi",
      [
        "--query-gpu=utilization.gpu,memory.used,memory.total,name",
        "--format=csv,noheader,nounits",
      ],
      { timeout: 2500, windowsHide: true },
      (err, stdout) => {
        if (err) {
          if (err.code === "ENOENT") nvidiaSmiMissing = true;
          return resolve(null);
        }
        const gpus = stdout
          .trim()
          .split("\n")
          .map((line) => {
            const [util, memUsed, memTotal, ...name] = line
              .split(",")
              .map((s) => s.trim());
            return {
              util: Number(util),
              memUsed: Number(memUsed),
              memTotal: Number(memTotal),
              name: name.join(","),
            };
          })
          .filter(
            (g) =>
              Number.isFinite(g.util) &&
              Number.isFinite(g.memTotal) &&
              g.memTotal > 0,
          );
        resolve(gpus.length ? gpus : null);
      },
    );
  });
}

// VRAM (in MiB) from ComfyUI when nvidia-smi is unavailable.
async function comfyVram(comfyUrl = activeComfyUrl()) {
  try {
    const r = await comfyFetch(`${comfyUrl}/system_stats`, { signal: AbortSignal.timeout(4000) });
    const s = await r.json();
    const dev =
      (s.devices || []).find((d) => d.type !== "cpu" && d.vram_total) ||
      (s.devices || [])[0];
    if (!dev || !dev.vram_total) return null;
    const used = dev.vram_total - (dev.vram_free ?? 0);
    return {
      used: Math.round(used / 1048576),
      total: Math.round(dev.vram_total / 1048576),
      pct: Math.round((used / dev.vram_total) * 100),
    };
  } catch {
    return null;
  }
}

// Substitute a workflow's tokens and queue it on ComfyUI. Returns the promptId and
// a server-created pending History id (created atomically with queueing, so a flaky
// client — especially mobile — can't drop between queue and history-create and
// orphan the run).
app.post("/api/comfy/generate", async (req, res) => {
  // The server picked next to Generate (the active one when the browser names none).
  const comfy = comfyInstance(req.body?.comfyInstanceId);
  const COMFYUI_URL = comfy.url;
  ensureComfyWs(comfy); // start listening for progress before the run begins
  const {
    file,
    values,
    prune,
    loras,
    bypass,
    tails,
    input,
    mediaLocalIds,
    projectId,
    refVideoSeconds,
    previewMethod,
    previewEvery: previewEveryReq,
    previewFps: previewFpsReq,
    continueFrom,
    references: providedRefs,
    workflowMedia: mediaState,
  } = req.body || {};
  const wfPath = workflowPath(file);
  if (!wfPath || !fs.existsSync(wfPath)) {
    return res.status(400).json({ code: 400, msg: "Unknown workflow file" });
  }
  let workflow, tailResult;
  let passes = 1; // sampler passes behind one progress bar (see progressPasses)
  let continuation = null; // null unless this workflow declares the continuation tokens
  let continuationValues = null; // just the role tokens GENie filled, for the record
  let runValues = values || {};
  let promptEcho = null; // the node that reports the prompt as used (see comfyEnhancedPrompt)
  let kjInjected = false; // "Preview: HQ" added a Model Preview Override (injectKjPreview)
  try {
    const wfText = fs.readFileSync(wfPath, "utf8");
    workflow = JSON.parse(wfText);
    // Decided on the untouched workflow: one with its own override keeps it (and its
    // on/off box), even when that box is off.
    const kjApplies = kjPreviewApplies(workflow);
    // Token → node map from the untouched workflow: substitution erases the tokens,
    // and reference-video tails are addressed by token name.
    const tokenNodes = mapTokenNodes(workflow);
    // Data-driven recognition of the untouched workflow: the controls it offers
    // (seed, prompt, resolution, …) and where to write them. This is the only source
    // of form controls now — {{token}} authoring has been retired.
    let recognizedControls = [];
    let recognizedRefs = [];
    try {
      ({
        controls: recognizedControls,
        references: recognizedRefs,
        promptEcho,
      } = recognizeWorkflow(workflow, loadNodeTypes(NODE_TYPES_DIR)));
    } catch (err) {
      console.error("Node recognition failed:", err.message);
    }
    workflow = pruneWorkflow(workflow, prune); // drop empty optional reference loaders
    // Continuation: the workflow says which tokens carry the state integers, GENie
    // fills them and records what it gave. A caller-supplied slot is a deliberate
    // redo of an existing run into its own slot; otherwise allocate a fresh one.
    const roles = continuationRoles(workflow);
    if (roles["continue.out"]) {
      const c =
        continueFrom && typeof continueFrom === "object" ? continueFrom : {};
      const slot =
        Number.isInteger(c.slot) && c.slot > 0 ?
          c.slot
        : allocateContinuationSlot();
      const from = Number.isInteger(c.from) && c.from > 0 ? c.from : null;
      // Always fill both, as numbers: 0 is the no-parent case. Leaving continue.in to
      // its token default would substitute the literal string "0" into what is almost
      // certainly an INT input, since the role tokens are never form controls.
      continuationValues = { [roles["continue.out"]]: slot };
      if (roles["continue.in"])
        continuationValues[roles["continue.in"]] = from || 0;
      runValues = { ...runValues, ...continuationValues };
      continuation = {
        parentId: c.parentId ? String(c.parentId) : null,
        from,
        slot,
      };
    }
    // Token substitution is now confined to the continuation role tokens — the one
    // remaining {{token}} use (see continuationRoles). All form values are written by
    // applyRecognizedValues below, never by substitution. A raw export with no
    // continuation tokens leaves this an inert deep-clone.
    workflow = substituteWorkflow(workflow, continuationValues || {});
    // Loader swaps first: a switched node takes its new class, and only the controls
    // for the class it ends up as get written.
    const { controls: activeControls, swapped } = applySwaps(
      workflow,
      recognizedControls,
      runValues,
    );
    if (swapped.size) {
      let info = null;
      try {
        info = await getObjectInfo(false, COMFYUI_URL);
      } catch {
        /* ComfyUI unreachable — queueing will report that itself */
      }
      for (const to of new Set(swapped.values())) {
        if (info && !info[to]) {
          const pkg = recognizedControls.find(
            (c) => c.swap?.side === "toggle" && c.swap.to === to,
          )?.swap.package;
          throw new Error(
            `${to} isn't installed in ComfyUI${pkg ? ` — install the ${pkg} custom node` : ""}, or turn the GGUF toggle off.`,
          );
        }
      }
      for (const c of activeControls)
        if (c.swap?.side === "alt" && !String(runValues[c.name] ?? "").trim())
          throw new Error(`Pick a ${c.label || c.name} — none is selected.`);
    }
    applyRecognizedValues(workflow, activeControls, runValues); // patch recognized node inputs
    // Inject dynamic ref media loaders; their slot names ("ref_video_1") join the token
    // map so per-file tails reach the injected loaders too.
    const injected = applyReferenceCollections(workflow, recognizedRefs, providedRefs);
    for (const [slot, id] of Object.entries(injected)) tokenNodes.set(slot, { id });
    tailResult = await applyTails(workflow, tokenNodes, tails); // trim references to their last N seconds
    const bypassIds = (Array.isArray(bypass) ? bypass : []).map(String);
    // Types for the per-output rewiring of a bypassed node (cached; none when offline,
    // and the old single-passthrough guess is used).
    const bypassInfo =
      bypassIds.length ? await getObjectInfo(false, COMFYUI_URL).catch(() => null) : null;
    for (const id of [...bypassIds, ...bypassDependents(workflow, bypassIds)])
      bypassNode(workflow, id, bypassInfo); // disabled patch nodes, and the nodes that go with them
    applyWorkflowMedia(workflow, mediaState); // the workflow's own media loaders: re-pointed, or removed when off
    applyWorkflowLoras(workflow, loras); // the workflow's own LoRA nodes: edited, or removed when off
    workflow = injectLoras(
      workflow,
      (Array.isArray(loras) ? loras : []).filter(
        (l) => !l?.nodeId && l?.enabled !== false,
      ),
    );
    if (String(previewMethod || "").toLowerCase() === "kj" && kjApplies)
      kjInjected = await injectKjPreview(workflow, COMFYUI_URL, {
        animated: Number(previewEveryReq) > 0,
        fps: Number(previewFpsReq),
        values: runValues, // the form's Live Preview (HQ) section
      });
    passes = progressPasses(workflow, loadNodeTypes(NODE_TYPES_DIR)); // after values + bypass
  } catch (err) {
    return res
      .status(400)
      .json({
        code: 400,
        msg: err.message || "Workflow could not be prepared",
      });
  }
  // A prompt-building LLM on the GPU steps aside first (unloads), so the video
  // model has the room. Bounded: a stuck LLM server never blocks a generation. A run
  // on a ComfyUI elsewhere doesn't touch this PC's GPU, and leaves the LLM alone.
  if (COMFYUI_URL === gpuComfyUrl())
    await Promise.race([
      llm.yieldForGeneration("a generation started").catch(() => {}),
      new Promise((r) => setTimeout(r, 30000)),
    ]);
  // Animated preview: any `previewEvery` above 0 asks for one (0 = the usual single
  // frame; which frames a tab shows is its own business). It always samples with
  // latent2rgb — VideoHelperSuite decodes every frame on each step, and its TAESD
  // path isn't written for ComfyUI's video TAEs.
  const method = comfyPreviewMethod(previewMethod);
  const every = method !== "none" && !kjInjected && Number(previewEveryReq) > 0; // HQ sends its own clip
  try {
    const r = await comfyFetch(`${COMFYUI_URL}/prompt`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // Ask for latent previews on this prompt. We deliberately send no client_id:
      // that would make ComfyUI unicast this run's messages to us and hide it from
      // ComfyUI's own web UI. Without one, preview frames are broadcast to every
      // socket — ours included. (ComfyUI applies the method to a process-global
      // setting, so it persists until the next prompt sets its own. Harmless.)
      // An animated run is the exception and must name us: ComfyUI only tracks the
      // executing node for a prompt that has a client_id, and VideoHelperSuite stamps
      // that node on every frame — without one the sampler dies on a None node id.
      // The cost is that ComfyUI's own web UI shows no progress for such a run.
      body: JSON.stringify({
        prompt: workflow,
        extra_data:
          every ?
            {
              preview_method: "latent2rgb",
              extra_pnginfo: vhsPreviewExtra(),
              client_id: COMFY_CLIENT_ID,
            }
          : { preview_method: method },
      }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok || !body.prompt_id) {
      return res
        .status(r.status || 502)
        .json({ code: r.status || 502, msg: formatComfyPromptError(body) });
    }
    comfyProgressPasses.set(body.prompt_id, passes);
    comfyPromptInstance.set(body.prompt_id, comfy.id);
    // Create the pending History entry now, so the server-side sweep can finish the
    // run even if the client never makes a second call.
    let historyId = null;
    try {
      const proj = resolveProject(projectId);
      const baseInput = input || { model: `comfy:${file}`, values: runValues };
      // Record the slots that actually ran, not the placeholders the client sent —
      // that's what re-import reads back.
      if (continuationValues && baseInput.values) {
        baseInput.values = { ...baseInput.values, ...continuationValues };
      }
      const entry = makeHistoryEntry({
        id: `${Date.now()}`,
        taskId: body.prompt_id,
        projectId: proj.id,
        // Record the tails actually applied (frame-exact, grid-snapped), not what
        // was asked for — that's what re-import should restore.
        input:
          Object.keys(tailResult.effective).length ?
            { ...baseInput, tails: tailResult.effective }
          : baseInput,
        mediaLocalIds,
        refVideoSeconds,
        imageLocalIds: mediaLocalIds?.image || [],
        continuation,
        status: "pending",
      });
      entry.comfyInstanceId = comfy.id; // which server to poll, cancel and fetch the output from
      if (passes > 1) entry.progressPasses = passes; // so a server restart mid-run still knows
      if (promptEcho && workflow[promptEcho]) entry.promptEchoNode = promptEcho;
      homeEntryRefs(entry, proj);
      const entries = readJson(HISTORY_FILE);
      entries.unshift(entry);
      writeJson(HISTORY_FILE, entries);
      historyId = entry.id;
    } catch (err) {
      console.error("Failed to create pending history entry:", err);
    }
    res.json({
      code: 200,
      msg: "success",
      data: {
        promptId: body.prompt_id,
        historyId,
        continuation,
        warnings: tailResult.warnings,
      },
    });
  } catch (err) {
    console.error("ComfyUI generate error:", err);
    res
      .status(502)
      .json({ code: 502, msg: `Could not reach ComfyUI at ${COMFYUI_URL}` });
  }
});

// Collect a ComfyUI history entry's output files as viewable /view URLs (video/
// animation first, then stills).
function collectComfyOutputs(entry, comfyUrl) {
  // Moving/still outputs are collected separately so a workflow that also saves a still
  // (e.g. a final-frame PNG for chaining) still reports the video as its result.
  const moving = [];
  const stills = [];
  for (const out of Object.values(entry.outputs || {})) {
    for (const key of ["videos", "gifs", "images"]) {
      for (const f of out[key] || []) {
        // Core LoadVideo reports the file it loaded (type "input") as a UI preview —
        // that's the source, not something the run made.
        if (f.type === "input") continue;
        (key === "images" ? stills : moving).push(
          `${comfyUrl}/view?filename=${encodeURIComponent(f.filename)}` +
            `&subfolder=${encodeURIComponent(f.subfolder || "")}&type=${encodeURIComponent(f.type || "output")}`,
        );
      }
    }
  }
  return moving.concat(stills);
}

// The prompt as the run actually used it, when that differs from what was typed — a
// workflow with a prompt enhancer has an LLM rewrite the text first. The pending entry
// names the text-preview node the prompt passes through (`promptEchoNode`, from
// recognition); ComfyUI's history carries that node's text. null when the workflow has
// no such node, the enhancer was off (the text is the prompt itself), or it's missing.
// An empty string is a real answer and is kept: the enhancer ran and returned nothing
// (an LLM that spent its whole token limit thinking), so the model got a blank prompt.
function comfyEnhancedPrompt(h, entry) {
  const text = entry?.promptEchoNode && h?.outputs?.[entry.promptEchoNode]?.text;
  if (text === undefined || text === null || text === false) return null;
  const out = (Array.isArray(text) ? text.join("\n") : String(text)).trim();
  const raw = String(entry?.input?.prompt || "").trim();
  return out === raw ? null : out;
}

// Actual execution time for a finished prompt, from ComfyUI's own timestamps in
// `status.messages` (execution_start → execution_success/error, epoch ms). This is
// the per-prompt run time — unlike now-minus-createdAt, it excludes time the prompt
// spent waiting behind earlier items when several are queued at once. Returns ms, or
// null if the timestamps aren't present.
function comfyExecRuntime(entry) {
  const messages = entry?.status?.messages;
  if (!Array.isArray(messages)) return null;
  let start = null;
  let end = null;
  for (const m of messages) {
    const [type, data] = m || [];
    const ts = Number(data?.timestamp);
    if (!Number.isFinite(ts)) continue;
    if (type === "execution_start")
      start = start == null ? ts : Math.min(start, ts);
    else if (
      type === "execution_success" ||
      type === "execution_error" ||
      type === "execution_interrupted"
    )
      end = end == null ? ts : Math.max(end, ts);
  }
  return start != null && end != null && end >= start ? end - start : null;
}

// When ComfyUI began executing a finished prompt (epoch ms), from the same
// `status.messages` timestamps, or null.
function comfyExecStartTs(entry) {
  const messages = entry?.status?.messages;
  if (!Array.isArray(messages)) return null;
  let start = null;
  for (const [type, data] of messages.map((m) => m || [])) {
    const ts = Number(data?.timestamp);
    if (type === "execution_start" && Number.isFinite(ts))
      start = start == null ? ts : Math.min(start, ts);
  }
  return start;
}

// Where a prompt is on ComfyUI: "running", "pending" (waiting behind others), false
// (in neither list), or null if unknown (ComfyUI unreachable).
async function comfyPromptQueueState(promptId, comfyUrl) {
  try {
    const q = await comfyFetch(`${comfyUrl}/queue`).then((r) => r.json());
    const inList = (list) => (list || []).some((it) => it[1] === promptId);
    if (inList(q.queue_running)) return "running";
    if (inList(q.queue_pending)) return "pending";
    return false;
  } catch {
    return null;
  }
}

// Poll a ComfyUI job; normalize to the kie.ai status shape the frontend expects.
app.get("/api/comfy/status", async (req, res) => {
  const promptId = req.query.promptId;
  if (!promptId)
    return res.status(400).json({ code: 400, msg: "promptId is required" });
  const comfy = comfyForPrompt(promptId);
  const COMFYUI_URL = comfy.url;
  ensureComfyWs(comfy); // keep the progress socket alive while a run is polled
  pruneComfyProgress();
  const prog = comfyProgress.get(promptId);
  const progress =
    prog ?
      { value: prog.value, max: prog.max, passes: progressPassesFor(promptId) }
    : undefined;
  try {
    const r = await comfyFetch(
      `${COMFYUI_URL}/history/${encodeURIComponent(promptId)}`,
    );
    const hist = await r.json().catch(() => ({}));
    const entry = hist?.[promptId];
    if (!entry) {
      // Not in history. Still queued/running → keep waiting; otherwise ComfyUI has
      // no record of it (usually it was restarted) → "lost", so the UI can stop
      // polling forever instead of spinning on "Generating…".
      const where = await comfyPromptQueueState(promptId, COMFYUI_URL);
      const state = where === false ? "lost" : "waiting";
      if (state === "lost") comfyProgress.delete(promptId);
      // Running but its execution_start went unheard (server restarted mid-run, or
      // the socket was down): stamp it now as a best guess until the exact time is
      // read from ComfyUI's history when it finishes.
      if (where === "running" && comfyExecStartFor(promptId) == null)
        recordComfyExecStart(promptId, Date.now(), false);
      return res.json({
        code: 200,
        msg: "success",
        data: {
          state,
          progress,
          queued: where === "pending",
          execStartedAt: comfyExecStartFor(promptId),
        },
      });
    }

    // ComfyUI's own start stamp — written to the pending entry before the client
    // posts the result, so the finished (or failed) card keeps it.
    recordComfyExecStart(promptId, comfyExecStartTs(entry));
    if (entry.status?.status_str === "error") {
      comfyProgress.delete(promptId);
      return res.json({
        code: 200,
        msg: "success",
        data: { state: "fail", failMsg: formatComfyExecError(entry) },
      });
    }

    const urls = collectComfyOutputs(entry, COMFYUI_URL);
    if (!urls.length)
      return res.json({
        code: 200,
        msg: "success",
        data: {
          state: "waiting",
          progress,
          execStartedAt: comfyExecStartFor(promptId),
        },
      });
    res.json({
      code: 200,
      msg: "success",
      // runtimeMs is ComfyUI's own per-prompt execution time so the client can store
      // the actual run time, not now-minus-created (which over-counts queued items).
      data: {
        state: "success",
        resultJson: JSON.stringify({ resultUrls: urls }),
        runtimeMs: comfyExecRuntime(entry),
      },
    });
  } catch (err) {
    console.error("ComfyUI status error:", err);
    res
      .status(502)
      .json({ code: 502, msg: `Could not reach ComfyUI at ${COMFYUI_URL}` });
  }
});

// Cancel one ComfyUI job without stopping ComfyUI: drop it from the queue if it's
// still pending, or interrupt it if it's the one currently running — unless
// `onlyQueued`, which leaves a running job alone.
app.post("/api/comfy/cancel", async (req, res) => {
  const promptId = req.body?.promptId;
  if (!promptId)
    return res.status(400).json({ code: 400, msg: "promptId is required" });
  const COMFYUI_URL = comfyForPrompt(promptId).url;
  try {
    const queue = await comfyFetch(`${COMFYUI_URL}/queue`)
      .then((r) => r.json())
      .catch(() => ({}));
    const inList = (list) => (list || []).some((item) => item[1] === promptId);
    const running = inList(queue.queue_running);
    const pending = inList(queue.queue_pending);
    if (pending) {
      await comfyFetch(`${COMFYUI_URL}/queue`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ delete: [promptId] }),
      });
    }
    if (running && !req.body?.onlyQueued)
      await comfyFetch(`${COMFYUI_URL}/interrupt`, { method: "POST" });
    res.json({ code: 200, msg: "cancelled", data: { running, pending } });
  } catch (err) {
    console.error("ComfyUI cancel error:", err);
    res
      .status(502)
      .json({ code: 502, msg: `Could not reach ComfyUI at ${COMFYUI_URL}` });
  }
});

// Free ComfyUI's VRAM: unload every model and drop its execution cache (ComfyUI's
// POST /free). ComfyUI applies it between jobs — right away when idle, or once the
// running job finishes — and the next run reloads its models from disk.
app.post("/api/comfy/free", async (req, res) => {
  const COMFYUI_URL = activeComfyUrl();
  try {
    const r = await comfyFetch(`${COMFYUI_URL}/free`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ unload_models: true, free_memory: true }),
    });
    if (!r.ok)
      return res
        .status(502)
        .json({
          code: 502,
          msg: `ComfyUI refused to free memory (HTTP ${r.status})`,
        });
    res.json({ code: 200, msg: "freeing" });
  } catch (err) {
    console.error("ComfyUI free error:", err);
    res
      .status(502)
      .json({ code: 502, msg: `Could not reach ComfyUI at ${COMFYUI_URL}` });
  }
});

// --- server-side completion watcher ------------------------------------------
// A pending ComfyUI run is finished by whichever poller sees it done first: the
// browser, OR this background sweep. The sweep is the safety net — it copies the
// output and marks the entry done even if the browser was closed/tabbed away when
// the run finished (as long as this server + ComfyUI stay up). The watch list is
// just the pending comfy entries in history.json, so it survives a server restart.
const COMFY_WATCH_INTERVAL_MS = 15000;
const COMFY_LOST_GRACE_MS = 30000; // don't declare a prompt "lost" younger than this
let comfyWatchBusy = false;

// Finish one pending entry: download its output (→ done) or mark it failed. Re-reads
// history so it no-ops if the browser already finished the same entry.
async function finalizePendingComfy(
  id,
  { resultUrls, resultUrl, fail, runtimeMs, enhancedPrompt, execStartedAt },
) {
  const entries = readJson(HISTORY_FILE);
  const entry = entries.find((e) => e.id === id);
  if (!entry || entry.status !== "pending") return; // already finished elsewhere
  const urls = (
    resultUrls && resultUrls.length ? resultUrls
    : resultUrl ? [resultUrl]
    : []).filter(Boolean);
  if (urls.length) {
    await attachOutputs(entry, urls); // downloads every output (a batch can be several)
    entry.status = "done";
    applyAutoTags(entry);
    if (typeof enhancedPrompt === "string") entry.enhancedPrompt = enhancedPrompt;
    if (Number.isFinite(execStartedAt)) {
      entry.execStartedAt = execStartedAt;
      delete entry.execStartedAtExact;
    }
    // Prefer ComfyUI's own per-prompt execution time; fall back to since-created only
    // when it's unavailable (older ComfyUI / missing timestamps).
    entry.runtimeMs =
      typeof runtimeMs === "number" ? runtimeMs : (
        Date.now() - new Date(entry.createdAt).getTime()
      );
  } else {
    entry.status = "failed";
    if (fail) entry.error = fail;
  }
  // Re-read once more so a concurrent write (client result endpoint) isn't clobbered.
  const latest = readJson(HISTORY_FILE);
  const idx = latest.findIndex((e) => e.id === id);
  if (idx >= 0 && latest[idx].status === "pending") {
    latest[idx] = entry;
    writeJson(HISTORY_FILE, latest);
  }
}

async function sweepPendingComfy() {
  if (comfyWatchBusy) return;
  comfyWatchBusy = true;
  try {
    const pending = readJson(HISTORY_FILE).filter(
      (e) =>
        e.status === "pending" &&
        e.taskId &&
        (e.input?.model || "").startsWith("comfy:"),
    );
    if (!pending.length) return;
    const queueSnapshots = new Map(); // per server: fetched once, lazily, only if a prompt is missing
    const down = new Set(); // servers that didn't answer this sweep
    for (const entry of pending) {
      const COMFYUI_URL = comfyInstance(entry.comfyInstanceId).url;
      if (down.has(COMFYUI_URL)) continue;
      let hist;
      try {
        hist = await comfyFetch(
          `${COMFYUI_URL}/history/${encodeURIComponent(entry.taskId)}`,
          { signal: AbortSignal.timeout(10000) },
        ).then((r) => r.json());
      } catch {
        down.add(COMFYUI_URL); // unreachable — leave its entries pending, retry next sweep
        continue;
      }
      const h = hist?.[entry.taskId];
      if (h) {
        if (h.status?.status_str === "error") {
          await finalizePendingComfy(entry.id, {
            fail: formatComfyExecError(h),
          });
        } else {
          const urls = collectComfyOutputs(h, COMFYUI_URL);
          if (urls.length)
            await finalizePendingComfy(entry.id, {
              resultUrls: urls,
              runtimeMs: comfyExecRuntime(h),
              enhancedPrompt: comfyEnhancedPrompt(h, entry),
              execStartedAt: comfyExecStartTs(h),
            });
          // in history but no outputs yet → still running; leave pending
        }
        continue;
      }
      // Not in history: give young prompts grace (submit→queue race), then decide.
      if (
        Date.now() - new Date(entry.createdAt).getTime() <
        COMFY_LOST_GRACE_MS
      )
        continue;
      let queueSnapshot = queueSnapshots.get(COMFYUI_URL);
      if (queueSnapshot === undefined) {
        try {
          queueSnapshot = await comfyFetch(`${COMFYUI_URL}/queue`, {
            signal: AbortSignal.timeout(10000),
          }).then((r) => r.json());
          queueSnapshots.set(COMFYUI_URL, queueSnapshot);
        } catch {
          down.add(COMFYUI_URL); // can't tell — leave pending
          continue;
        }
      }
      const inQ = (list) => (list || []).some((it) => it[1] === entry.taskId);
      if (inQ(queueSnapshot.queue_running) || inQ(queueSnapshot.queue_pending))
        continue; // still queued
      await finalizePendingComfy(entry.id, {
        fail:
          "ComfyUI has no record of this run (it was likely restarted after it finished). " +
          "Any output stays in ComfyUI's output folder; re-run to regenerate into the app.",
      });
    }
  } catch (err) {
    console.error("ComfyUI sweep error:", err);
  } finally {
    comfyWatchBusy = false;
  }
}
setInterval(sweepPendingComfy, COMFY_WATCH_INTERVAL_MS);
setTimeout(sweepPendingComfy, 4000); // an early pass shortly after startup

// A pending kie.ai run is finished by whichever poller sees it done first: the
// browser, OR this background sweep. The sweep is the safety net — it downloads the
// output and marks the entry done even if the tab that started the run was closed,
// backgrounded, or is on another device when kie.ai finishes. The watch list is just
// the pending non-comfy entries in history.json that carry a taskId, so it survives a
// server restart. (Entries created before the taskId was persisted have none and are
// skipped — there's nothing to poll.)
const KIE_WATCH_INTERVAL_MS = 10000;
const KIE_MAX_AGE_MS = 24 * 60 * 60 * 1000; // give up on a task kie.ai never reports done
let kieWatchBusy = false;

// Finish one pending kie.ai entry: download its output (→ done) or mark it failed.
// Re-reads history so it no-ops if the browser already finished the same entry.
async function finalizePendingKie(
  id,
  { resultUrls, fail, costCredits, runtimeMs },
) {
  const entries = readJson(HISTORY_FILE);
  const entry = entries.find((e) => e.id === id);
  if (!entry || entry.status !== "pending") return; // already finished elsewhere
  const urls = (resultUrls || []).filter(Boolean);
  if (urls.length) {
    await attachOutputs(entry, urls); // also applies server-side auto-draft
    entry.status = "done";
    if (typeof costCredits === "number") entry.costCredits = costCredits;
    entry.runtimeMs =
      typeof runtimeMs === "number" ? runtimeMs : (
        Date.now() - new Date(entry.createdAt).getTime()
      );
  } else {
    entry.status = "failed";
    if (fail) entry.error = fail;
  }
  // Re-read once more so a concurrent write (client result endpoint) isn't clobbered.
  const latest = readJson(HISTORY_FILE);
  const idx = latest.findIndex((e) => e.id === id);
  if (idx >= 0 && latest[idx].status === "pending") {
    latest[idx] = entry;
    writeJson(HISTORY_FILE, latest);
  }
}

async function sweepPendingKie() {
  if (kieWatchBusy || !kieKey()) return;
  kieWatchBusy = true;
  try {
    const pending = readJson(HISTORY_FILE).filter(
      (e) =>
        e.status === "pending" &&
        e.taskId &&
        !(e.input?.model || "").startsWith("comfy:"),
    );
    for (const entry of pending) {
      let body;
      try {
        const r = await fetch(
          `${API_BASE}/recordInfo?taskId=${encodeURIComponent(entry.taskId)}`,
          {
            headers: { Authorization: `Bearer ${kieKey()}` },
          },
        );
        body = await r.json().catch(() => ({}));
        if (!r.ok || body?.code !== 200) {
          // 404 means kie.ai has no such task; only give up once it's clearly not
          // coming back. Everything else (5xx, rate limit) is transient — retry next sweep.
          if (
            r.status === 404 &&
            Date.now() - new Date(entry.createdAt).getTime() > KIE_MAX_AGE_MS
          ) {
            await finalizePendingKie(entry.id, {
              fail: "kie.ai has no record of this task.",
            });
          }
          continue;
        }
      } catch {
        break; // kie.ai unreachable — leave every entry pending, retry next sweep
      }
      const d = body.data || {};
      if (d.state === "success") {
        let urls = [];
        try {
          urls = JSON.parse(d.resultJson || "{}").resultUrls || [];
        } catch {
          /* malformed resultJson — treat as no output below */
        }
        if (urls.length) {
          const cost = Number(d.creditsConsumed);
          // recordInfo's costTime is in SECONDS (despite older docs); prefer the exact
          // wall-clock span when both timestamps are present.
          const wallMs =
            Number(d.completeTime) && Number(d.createTime) ?
              Number(d.completeTime) - Number(d.createTime)
            : Number(d.costTime) ? Number(d.costTime) * 1000
            : undefined;
          await finalizePendingKie(entry.id, {
            resultUrls: urls,
            costCredits: Number.isFinite(cost) && cost > 0 ? cost : undefined,
            runtimeMs: wallMs,
          });
        } else {
          await finalizePendingKie(entry.id, {
            fail: "Task succeeded but returned no result URL.",
          });
        }
      } else if (d.state === "fail") {
        await finalizePendingKie(entry.id, {
          fail: d.failMsg || `Generation failed (code ${d.failCode ?? "?"}).`,
        });
      } else if (
        Date.now() - new Date(entry.createdAt).getTime() >
        KIE_MAX_AGE_MS
      ) {
        // Stuck "waiting" for over a day — kie.ai almost certainly dropped it.
        await finalizePendingKie(entry.id, {
          fail: "Timed out — kie.ai never reported completion.",
        });
      }
      // else still waiting → leave pending, check again next sweep
    }
  } catch (err) {
    console.error("kie.ai sweep error:", err);
  } finally {
    kieWatchBusy = false;
  }
}
setInterval(sweepPendingKie, KIE_WATCH_INTERVAL_MS);
setTimeout(sweepPendingKie, 4000); // an early pass shortly after startup

// A pending entry that never got a taskId (its create call failed, or the tab closed
// before recording it) can't be polled by anyone, so it would stay pending forever —
// and pending cards show in every project. Fail it once it's clearly orphaned.
const ORPHAN_PENDING_MS = 30 * 60 * 1000;
function failOrphanedPending() {
  const entries = readJson(HISTORY_FILE);
  let changed = false;
  for (const e of entries) {
    if (
      e.status === "pending" &&
      !e.taskId &&
      Date.now() - new Date(e.createdAt).getTime() > ORPHAN_PENDING_MS
    ) {
      e.status = "failed";
      e.error = "Never started — no task was recorded for this run.";
      changed = true;
    }
  }
  if (changed) writeJson(HISTORY_FILE, entries);
}
setInterval(failOrphanedPending, 5 * 60 * 1000);
setTimeout(failOrphanedPending, 5000);

// Host CPU % + system RAM + GPU util % + VRAM usage, for the live readout during local runs.
app.get("/api/comfy/stats", async (req, res) => {
  const cpu = cpuPercent();
  // System RAM usage, in MiB to match the vram shape (used/total/pct).
  const ramTotal = os.totalmem();
  const ramUsed = ramTotal - os.freemem();
  const ram = {
    used: Math.round(ramUsed / 1048576),
    total: Math.round(ramTotal / 1048576),
    pct: Math.round((ramUsed / ramTotal) * 100),
  };
  let gpu = null;
  let vram = null;
  const COMFYUI_URL = activeComfyUrl();
  // nvidia-smi reads this PC's GPU: with a ComfyUI elsewhere picked, ask that one instead.
  const gpus = COMFYUI_URL === gpuComfyUrl() ? await nvidiaSmi() : null;
  if (gpus) {
    const g = gpus[0]; // primary GPU
    gpu = g.util;
    vram = {
      used: g.memUsed,
      total: g.memTotal,
      pct: Math.round((g.memUsed / g.memTotal) * 100),
    };
  } else {
    vram = await comfyVram(); // GPU % unavailable without nvidia-smi
  }
  // The prompts waiting in ComfyUI's queue (not the running one), for Cancel all queued.
  const queued = await comfyFetch(`${COMFYUI_URL}/queue`, { signal: AbortSignal.timeout(4000) })
    .then((r) => r.json())
    .then((q) => (q.queue_pending || []).map((it) => it[1]))
    .catch(() => []);
  res.json({ code: 200, msg: "success", data: { cpu, gpu, vram, ram, queued } });
});

// --- live preview frames to the browser ---------------------------------------
// One shared SSE stream per tab: every ping carries a promptId, so however many runs
// are queued they share one connection. The frame itself is a normal GET (raw JPEG —
// no base64 inflation, and paid for only by the tab that owns the run). The password
// gate above covers both routes; EventSource is same-origin and sends the cookie.
const previewClients = new Set();
const PREVIEW_CLIENT_MAX = 20; // a runaway tab/proxy can't grow this without bound

// What a tab is told about one frame. An animated run's ping also carries the frame's
// index and the clip's shape, so a tab that joins mid-run needs nothing else. A still
// that is really a clip (Model Preview Override's MP4) says so, for a <video>.
function previewPing(promptId, seq, index) {
  const entry = comfyPreview.get(promptId);
  const anim = index == null ? null : entry?.anim;
  const video = index == null && /^video\//.test(entry?.mime || "");
  return `data: ${JSON.stringify(
    anim ? { promptId, seq, index, length: anim.length }
    : video ? { promptId, seq, video: true }
    : { promptId, seq },
  )}\n\n`;
}

function broadcastPreview(promptId, seq, index) {
  const line = previewPing(promptId, seq, index);
  for (const res of previewClients) {
    try {
      res.write(line);
    } catch {
      previewClients.delete(res);
    }
  }
}

app.get("/api/comfy/preview-stream", (req, res) => {
  if (previewClients.size >= PREVIEW_CLIENT_MAX) return res.status(503).end();
  ensureComfyWs(); // someone is watching a run — make sure we're listening for frames
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no", // stop a reverse proxy buffering the stream
  });
  res.flushHeaders();
  res.write("retry: 3000\n\n");
  previewClients.add(res);
  // Catch a late joiner up (a reload mid-run): without this the card stays blank
  // until the next sampler step, which on a video workflow is a long time.
  pruneComfyPreview();
  for (const [pid, f] of comfyPreview) {
    if (f.anim)
      for (const [index, fr] of f.anim.frames)
        res.write(previewPing(pid, fr.seq, index));
    else if (f.buf) res.write(previewPing(pid, f.seq));
  }
  // Comment heartbeat: keeps idle proxies and socket timeouts from closing the stream.
  const beat = setInterval(() => {
    try {
      res.write(": ping\n\n");
    } catch {
      /* the close handler below cleans up */
    }
  }, 20000);
  req.on("close", () => {
    clearInterval(beat);
    previewClients.delete(res);
  });
});

// The newest frame for a prompt. `seq` in the query is only a cache-buster — we always
// answer with the latest frame we have, so a client that raced a newer ping still gets
// a valid (slightly newer) image instead of a 404.
app.get("/api/comfy/preview", (req, res) => {
  const frame = comfyPreview.get(String(req.query.promptId || ""));
  // `index` picks one frame of an animated preview.
  const buf =
    req.query.index == null ?
      frame?.buf
    : frame?.anim?.frames.get(Number(req.query.index))?.buf;
  if (!buf) return res.status(404).end();
  res.set("Cache-Control", "no-store").type(frame.mime).send(buf);
});

// --- open the output folder in the OS file explorer -----------------------
// Only ever opens OUTPUT_DIR or one of its project subfolders — no arbitrary paths.
app.post("/api/open-folder", (req, res) => {
  const { projectId } = req.body || {};
  let dir = OUTPUT_DIR;
  if (projectId && projectId !== "all") {
    dir = path.join(OUTPUT_DIR, resolveProject(projectId).slug);
  }
  fs.mkdirSync(dir, { recursive: true });
  const cmd =
    process.platform === "win32" ? "explorer"
    : process.platform === "darwin" ? "open"
    : "xdg-open";
  try {
    spawn(cmd, [dir], { detached: true, stdio: "ignore" }).unref();
    res.json({ code: 200, msg: "opened" });
  } catch (err) {
    console.error("Failed to open folder:", err);
    res.status(500).json({ code: 500, msg: "Failed to open folder" });
  }
});

// --- export the visible history to a shareable, self-contained folder ------
// Declared, not a const arrow: the startup reconcile sweep reaches this through
// outputSubfolder -> entryIsImage long before this line is evaluated, and a const
// would still be in its temporal dead zone there.
function isImageOutputModel(model) {
  return (model || "").includes("-to-image");
}

// Whether a finished entry's output is an image (vs video). ComfyUI output type
// isn't in the model id, so read it off the saved file's extension.
function entryIsImage(entry) {
  const input = entry.input || {};
  if ((input.model || "").startsWith("comfy:")) {
    const out = (entry.localVideo || entry.resultUrl || "").split("?")[0];
    const fromQuery = /[?&]filename=[^&]*\.(png|jpe?g|webp|gif|bmp)/i.test(
      entry.resultUrl || "",
    );
    return fromQuery || /\.(png|jpe?g|webp|gif|bmp)$/i.test(out);
  }
  return isImageOutputModel(input.model);
}

// The tag set for an entry: derived kind (image/video) + the stored
// favorite/draft/hidden.
function entryTagSet(entry) {
  const tags = new Set([entryIsImage(entry) ? "image" : "video"]);
  if (entry.favorite) tags.add("favorite");
  if (entry.draft) tags.add("draft");
  if (entry.hidden) tags.add("hidden");
  for (const t of Array.isArray(entry.tags) ? entry.tags : []) tags.add(t); // auto-tags
  return tags;
}

// Output size of a generation in megapixels, best-effort from its inputs: ComfyUI
// width×height, else a ComfyUI megapixels token (already MP), else an approximate
// value for a kie.ai resolution tier (16:9 nominal). null when unknown.
// MiniMax H3 names its two tiers 768P / 2K instead of the Seedance ladder; both
// are nominal 16:9 areas (1366x768 and 2560x1440). Wan 3.0 spells the ladder in
// capitals (480P / 720P / 1080P).
const KIE_RES_MP = {
  "480p": 0.41,
  "720p": 0.92,
  "1080p": 2.07,
  "4k": 8.29,
  "480P": 0.41,
  "720P": 0.92,
  "1080P": 2.07,
  "768P": 1.05,
  "2K": 3.69,
};
function entryMegapixels(input) {
  const v = (input && input.values) || {};
  const w = Number(v.width);
  const h = Number(v.height);
  if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0)
    return (w * h) / 1e6;
  const mp = Number(v.megapixels);
  if (Number.isFinite(mp) && mp > 0) return mp;
  const r = input && input.resolution;
  return r && KIE_RES_MP[r] != null ? KIE_RES_MP[r] : null;
}

// Global app settings (currently just the auto-draft MP threshold), stored in the
// git-ignored settings/ folder so it's shared across devices like the comfy config.
const APP_SETTINGS_FILE = path.join(COMFY_SETTINGS_DIR, "..", "app.json");
function readAppSettings() {
  try {
    return JSON.parse(fs.readFileSync(APP_SETTINGS_FILE, "utf8")) || {};
  } catch {
    return {};
  }
}
function writeAppSettings(s) {
  fs.mkdirSync(path.dirname(APP_SETTINGS_FILE), { recursive: true });
  fs.writeFileSync(APP_SETTINGS_FILE, JSON.stringify(s, null, 2));
}

// An opaque per-run integer for a workflow that declares a `continue.out` token.
// Monotonic, starts at 1, never reused: gaps are free (a rejected /prompt burns one),
// while re-issuing a number would silently repoint an older run's continuation at new
// data. Only the workflow knows what the number means. The read-modify-write has no
// await in it, so on Node's single thread it can't interleave with another request.
let slotFloorChecked = false;
function allocateContinuationSlot() {
  const s = readAppSettings();
  let next = Math.floor(Number(s.continuationSlot)) || 0;
  if (!slotFloorChecked) {
    // settings/ is gitignored and hand-editable; never re-issue a number history
    // already records. One scan per process.
    for (const e of readJson(HISTORY_FILE)) {
      const v = e?.continuation?.slot;
      if (Number.isInteger(v) && v > next) next = v;
    }
    slotFloorChecked = true;
  }
  next += 1;
  s.continuationSlot = next;
  writeAppSettings(s);
  return next;
}
// Auto-draft decision (server-side so the sweep and the client path agree): true
// when a finished generation's megapixels are at or below the configured threshold.
function computeAutoDraft(input) {
  const maxMP = Number(readAppSettings().autoDraftMaxMP) || 0;
  if (maxMP <= 0) return false;
  const mp = entryMegapixels(input);
  return mp != null && mp <= maxMP;
}

function escapeHtml(s) {
  return String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
}

function modelLabel(model) {
  const m = model || "bytedance/seedance-2";
  if (m === "bytedance/seedance-2-5") return "Seedance 2.5";
  if (m === "bytedance/seedance-2-5-draft") return "Seedance 2.5 (from draft)";
  if (m === "bytedance/seedance-2") return "Seedance 2";
  if (m === "bytedance/seedance-2-fast") return "Seedance 2 Fast";
  if (m === "bytedance/seedance-2-mini") return "Seedance 2 Mini";
  if (m.startsWith("minimax-h3/")) {
    const mode = m.slice("minimax-h3/".length);
    return `MiniMax H3 (${mode})`;
  }
  if (m.startsWith("kling-4.0/"))
    return `Kling 4.0 (${m.slice("kling-4.0/".length)})`;
  if (m.startsWith("kling-4.5-preview/"))
    return `Kling 4.5 (${m.slice("kling-4.5-preview/".length)})`;
  if (m === "wan/3-0-video") return "Wan 3.0";
  if (m === "wan/3-0-video-prime") return "Wan 3.0 Prime";
  if (m === "happywan/video") return "HappyWan";
  if (m === "happywan/video-prime") return "HappyWan Prime";
  if (m.startsWith("magi-2/")) return `Magi 2 (${m.slice("magi-2/".length)})`;
  if (m === "video/upscale") return "Video Upscaler";
  const family =
    m.includes("5-5-") ? "Seedream 5.5"
    : m.includes("5-pro") ? "Seedream 5.0 Pro"
    : "Seedream 5.0 Lite";
  if (m.includes("text-to-image")) return `${family} (text-to-image)`;
  if (m.includes("image-to-image")) return `${family} (image-to-image)`;
  return m;
}

// Ordered [label, value] rows shown under each entry's prompt.
function entryMetaRows(entry) {
  const input = entry.input || {};
  const rows = [["Model", modelLabel(input.model)]];
  if (isImageOutputModel(input.model)) {
    if (input.quality) rows.push(["Quality", input.quality]);
    if (input.size) rows.push(["Size", input.size]);
    if (input.background && input.background !== "auto")
      rows.push(["Background", input.background]);
  } else {
    if (input.resolution) rows.push(["Resolution", input.resolution]);
    if (input.duration) rows.push(["Duration", input.duration === -1 ? "auto" : `${input.duration}s`]);
  }
  if (input.aspect_ratio) rows.push(["Aspect ratio", input.aspect_ratio]);
  if (typeof entry.costCredits === "number")
    rows.push(["Cost", `${entry.costCredits.toLocaleString()} credits`]);
  if (entry.createdAt)
    rows.push(["Date", new Date(entry.createdAt).toLocaleString()]);
  return rows;
}

// A click-to-enlarge thumbnail (src is our own controlled relative path).
function exportThumb(kind, src, name) {
  const s = escapeHtml(src);
  if (kind === "video") {
    return `<button class="thumb" onclick="openLb('video','${s}')"><video src="${s}#t=0.1" muted preload="metadata"></video><span class="play">▶</span></button>`;
  }
  if (kind === "audio") {
    return `<button class="thumb audio" onclick="openLb('audio','${s}')"><span class="ico">♪</span><span class="nm">${escapeHtml(name || "audio")}</span></button>`;
  }
  return `<button class="thumb" onclick="openLb('image','${s}')"><img src="${s}" loading="lazy" alt="${escapeHtml(name || "")}"></button>`;
}

function buildExportHtml(view, meta) {
  const cards = view
    .map(({ entry, inputs, output }) => {
      const input = entry.input || {};
      const metaRows = entryMetaRows(entry)
        .map(
          ([k, v]) =>
            `<div class="mrow"><span class="mk">${escapeHtml(k)}</span><span class="mv">${escapeHtml(v)}</span></div>`,
        )
        .join("");
      const inputThumbs = inputs
        .map((i) => exportThumb(i.kind, i.src, i.name))
        .join("");
      return `<section class="card">
  <div class="col left">
    <div class="prompt">${escapeHtml(input.prompt || "(no prompt)")}</div>${
      entry.enhancedPrompt ?
        `\n    <div class="lbl">Enhanced prompt</div><div class="prompt">${escapeHtml(entry.enhancedPrompt)}</div>`
      : ""
    }
    <div class="meta">${metaRows}</div>
    ${
      inputs.length ?
        `<div class="lbl">Inputs (${inputs.length})</div><div class="thumbs">${inputThumbs}</div>`
      : `<div class="lbl">Inputs</div><div class="muted">None</div>`
    }
  </div>
  <div class="col right">
    <div class="lbl">Output</div>
    ${output ? exportThumb(output.kind, output.src, "") : `<div class="muted">Output not saved locally.</div>`}
  </div>
</section>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="en"><head><meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>GENie export — ${escapeHtml(meta.scopeLabel)}</title>
<style>
  :root{color-scheme:dark}
  *{box-sizing:border-box}
  body{margin:0;background:#0f1115;color:#e6e8ec;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;line-height:1.5}
  header{padding:1.5rem 1.25rem;border-bottom:1px solid #2a2f3a}
  h1{margin:0 0 .25rem;font-size:1.3rem}
  header p{margin:0;color:#8a92a3;font-size:.85rem}
  main{max-width:1100px;margin:0 auto;padding:1.25rem}
  .card{display:flex;gap:1rem;background:#181b22;border:1px solid #2a2f3a;border-radius:12px;padding:1rem;margin-bottom:1rem}
  .col{min-width:0}
  .left{flex:1.2}
  .right{flex:1;display:flex;flex-direction:column;align-items:flex-start}
  .prompt{white-space:pre-wrap;word-break:break-word;margin-bottom:.6rem}
  .meta{display:flex;flex-wrap:wrap;gap:.35rem .9rem;margin-bottom:.7rem}
  .mrow{font-size:.78rem}
  .mk{color:#8a92a3}
  .mv{color:#e6e8ec;margin-left:.3rem}
  .lbl{font-size:.72rem;text-transform:uppercase;letter-spacing:.04em;color:#8a92a3;margin:.4rem 0 .35rem}
  .thumbs{display:flex;flex-wrap:wrap;gap:.5rem}
  .muted{color:#8a92a3;font-size:.85rem}
  .thumb{position:relative;padding:0;border:1px solid #2a2f3a;border-radius:8px;overflow:hidden;background:#0f1115;cursor:zoom-in;width:120px;height:120px;display:flex;align-items:center;justify-content:center}
  .right .thumb{width:100%;height:auto;min-height:160px;max-height:420px}
  .thumb img,.thumb video{width:100%;height:100%;object-fit:contain;display:block}
  .right .thumb img,.right .thumb video{max-height:420px}
  .thumb .play{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:1.6rem;color:#fff;text-shadow:0 1px 4px #000;pointer-events:none}
  .thumb.audio{flex-direction:column;gap:.25rem;color:#e6e8ec}
  .thumb.audio .ico{font-size:1.6rem}
  .thumb.audio .nm{font-size:.65rem;color:#8a92a3;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:0 .3rem}
  #lb{display:none;position:fixed;inset:0;z-index:100;background:rgba(0,0,0,.88);align-items:center;justify-content:center;padding:2rem}
  #lb img,#lb video{max-width:92vw;max-height:92vh;border-radius:8px}
  #lb audio{width:min(480px,92vw)}
  .lb-x{position:fixed;top:16px;right:20px;width:38px;height:38px;border-radius:50%;background:rgba(255,255,255,.14);color:#fff;font-size:22px;display:flex;align-items:center;justify-content:center;cursor:pointer}
  @media(max-width:640px){.card{flex-direction:column}}
</style></head><body>
<header>
  <h1>GENie export</h1>
  <p>${escapeHtml(meta.scopeLabel)} &middot; ${meta.count} generation${meta.count === 1 ? "" : "s"} &middot; <b>${meta.totalCredits.toLocaleString()} credits total</b> &middot; exported ${escapeHtml(new Date().toLocaleString())}</p>
</header>
<main>
${cards}
</main>
<div id="lb" onclick="closeLb(event)"><span class="lb-x">&times;</span><div id="lb-c"></div></div>
<script>
  function openLb(kind, src){
    var c=document.getElementById('lb-c'); c.innerHTML='';
    var el;
    if(kind==='video'){el=document.createElement('video');el.src=src;el.controls=true;el.autoplay=true;}
    else if(kind==='audio'){el=document.createElement('audio');el.src=src;el.controls=true;el.autoplay=true;}
    else{el=document.createElement('img');el.src=src;}
    c.appendChild(el);
    document.getElementById('lb').style.display='flex';
  }
  function closeLb(e){
    if(e.target.id==='lb' || (e.target.className && e.target.className.indexOf('lb-x')>-1)){
      document.getElementById('lb').style.display='none';
      document.getElementById('lb-c').innerHTML='';
    }
  }
  document.addEventListener('keydown',function(e){
    if(e.key==='Escape'){document.getElementById('lb').style.display='none';document.getElementById('lb-c').innerHTML='';}
  });
</script>
</body></html>`;
}

app.post("/api/export", (req, res) => {
  const { projectId, excludeTags } = req.body || {};
  // Export is always scoped to a single project — there is no all-projects export.
  if (!projectId || projectId === "all") {
    return res
      .status(400)
      .json({ code: 400, msg: "Choose a specific project to export." });
  }
  const scope = resolveProject(projectId);

  // Tags to exclude; defaults to hidden. Only finished entries are exportable.
  const exclude = new Set(
    Array.isArray(excludeTags) ? excludeTags : ["hidden"],
  );
  const allHistory = readJson(HISTORY_FILE);
  const entries = allHistory.filter((e) => {
    if ((e.projectId || "default") !== scope.id) return false;
    if (!(e.localVideo || e.resultUrl)) return false; // skip pending/failed
    const tags = entryTagSet(e);
    return ![...exclude].some((t) => tags.has(t)); // drop entries carrying an excluded tag
  });
  if (!entries.length) {
    return res
      .status(400)
      .json({
        code: 400,
        msg: "No history to export for this project (after tag filters).",
      });
  }

  const imgById = new Map(readJson(IMAGES_FILE).map((i) => [i.id, i]));

  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19); // 2026-07-30T12-34-56
  const folderName = `export-${scope.slug}-${stamp}`;
  const outDir = path.join(EXPORTS_DIR, folderName);

  try {
    fs.mkdirSync(path.join(outDir, "input"), { recursive: true });
    fs.mkdirSync(path.join(outDir, "output"), { recursive: true });
  } catch (err) {
    console.error("Export: failed to create folder:", err);
    return res
      .status(500)
      .json({ code: 500, msg: "Failed to create export folder." });
  }

  let copied = 0;
  // Copy a source file into the given subfolder (input/ or output/) under
  // destName; returns the relative href or null.
  const copyInto = (srcAbs, subdir, destName) => {
    try {
      if (!srcAbs || !fs.existsSync(srcAbs)) return null;
      fs.copyFileSync(srcAbs, path.join(outDir, subdir, destName));
      copied++;
      return `${subdir}/${destName}`;
    } catch (err) {
      console.error("Export copy failed:", srcAbs, err.message);
      return null;
    }
  };

  const view = entries.map((entry) => {
    const media = entry.mediaLocalIds || { image: entry.imageLocalIds || [] };
    const inputs = [];
    for (const kind of ["image", "video", "audio"]) {
      const ids = Array.isArray(media[kind]) ? media[kind] : [];
      ids.forEach((id, idx) => {
        const g = imgById.get(id);
        if (!g) return; // gallery item was deleted — nothing local to copy
        const ext = path.extname(g.storedName) || "";
        const href = copyInto(
          path.join(INPUT_DIR, g.storedName),
          "input",
          `${entry.id}-${kind}-${idx}${ext}`,
        );
        if (href) inputs.push({ kind, src: href, name: g.name || "" });
      });
    }

    let output = null;
    if (entry.localVideo?.startsWith("/output/")) {
      const rel = entry.localVideo.slice("/output/".length);
      const ext = path.extname(rel) || "";
      const href = copyInto(
        path.join(OUTPUT_DIR, rel),
        "output",
        `${entry.id}${ext}`,
      );
      // Kind from the model, or from the file extension (ComfyUI outputs aren't
      // typed by the model id and may be images or video).
      const isImg =
        isImageOutputModel(entry.input?.model) ||
        /\.(png|jpe?g|webp|gif|bmp)$/i.test(rel);
      if (href) output = { kind: isImg ? "image" : "video", src: href };
    }
    return { entry, inputs, output };
  });

  try {
    const totalCredits = entries.reduce(
      (sum, e) => sum + (typeof e.costCredits === "number" ? e.costCredits : 0),
      0,
    );
    const html = buildExportHtml(view, {
      scopeLabel: scope.name,
      count: entries.length,
      totalCredits,
    });
    fs.writeFileSync(path.join(outDir, "index.html"), html);
  } catch (err) {
    console.error("Export: failed to write index.html:", err);
    return res
      .status(500)
      .json({ code: 500, msg: "Failed to write export page." });
  }

  // Best-effort: reveal the finished export in the OS file browser.
  try {
    const cmd =
      process.platform === "win32" ? "explorer"
      : process.platform === "darwin" ? "open"
      : "xdg-open";
    spawn(cmd, [outDir], { detached: true, stdio: "ignore" }).unref();
  } catch {}

  res.json({
    code: 200,
    msg: "exported",
    data: {
      folder: folderName,
      path: outDir,
      entries: entries.length,
      filesCopied: copied,
    },
  });
});

// --- health check (used by the client's server-down banner) ---------------
app.get("/api/ping", (req, res) => {
  res.json({ ok: true, version: APP_VERSION });
});

// --- account credit balance ---------------------------------------------
app.get("/api/credits", (req, res) => {
  // No key: report "not configured" (the header hides the balance) instead of an error.
  if (!kieKey())
    return res.json({
      code: 200,
      msg: "no api key",
      data: null,
      configured: false,
    });
  forward(
    res,
    fetch(CREDITS_URL, { headers: { Authorization: `Bearer ${kieKey()}` } }),
  );
});

// --- projects CRUD --------------------------------------------------------
app.get("/api/projects", (req, res) => {
  res.json({ code: 200, msg: "success", data: ensureDefaultProject() });
});

// A name with slashes is a path: "Clients/Acme/Spot 1" files Spot 1 under Acme under
// Clients (starting from folderId), creating whichever of those folders don't exist.
app.post("/api/projects", (req, res) => {
  const name = (req.body?.name || "").trim();
  if (!name)
    return res.status(400).json({ code: 400, msg: "name is required" });
  const proj = createProjectAt(name, validFolderId(req.body?.folderId));
  if (!proj)
    return res.status(400).json({ code: 400, msg: "name is required" });
  res.json({ code: 200, msg: "created", data: proj });
});

function createProjectRecord(name, folderId) {
  const projects = ensureDefaultProject();
  const proj = {
    id: randomUUID(),
    name,
    slug: slugify(name, projects),
    createdAt: new Date().toISOString(),
    ...(folderId ? { folderId } : {}),
  };
  projects.push(proj);
  writeJson(PROJECTS_FILE, projects);
  fs.mkdirSync(path.join(INPUT_DIR, proj.slug), { recursive: true });
  fs.mkdirSync(path.join(OUTPUT_DIR, proj.slug), { recursive: true });
  return proj;
}

// Resolve "Folder/Sub/Project" below folderId: folders are matched by name (any
// case) or created; so is the project — an existing one of that name in that
// folder is reused. Returns the project, or null for an empty path.
function createProjectAt(pathStr, folderId = null) {
  const parts = String(pathStr)
    .split("/")
    .map((x) => x.trim())
    .filter(Boolean);
  const name = parts.pop();
  if (!name) return null;
  const same = (a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }) === 0;
  let folders = readFolders();
  let at = folderId || null;
  for (const part of parts) {
    let f = folders.find((x) => (x.parentId || null) === at && same(x.name, part));
    if (!f) {
      f = { id: randomUUID(), name: part, parentId: at, createdAt: new Date().toISOString() };
      folders.push(f);
      writeJson(PROJECT_FOLDERS_FILE, folders);
    }
    at = f.id;
  }
  const existing = ensureDefaultProject().find(
    (p) => (validFolderId(p.folderId) || null) === at && same(p.name, name),
  );
  return existing || createProjectRecord(name, at);
}

// Rename ({ name }) and/or move into a folder ({ folderId }, null = top level).
const PROJECT_COLORS = ["red", "orange", "yellow", "green", "blue", "purple", "gray"];
app.put("/api/projects/:id", (req, res) => {
  const body = req.body || {};
  const name = typeof body.name === "string" ? body.name.trim() : undefined;
  if (name === "" || (name === undefined && !("folderId" in body) && !("color" in body)))
    return res.status(400).json({ code: 400, msg: "name is required" });
  const projects = ensureDefaultProject();
  const proj = projects.find((p) => p.id === req.params.id);
  if (!proj)
    return res.status(404).json({ code: 404, msg: "project not found" });
  if (name) proj.name = name; // slug (and folders) intentionally stay put on rename
  if ("folderId" in body) {
    const folderId = validFolderId(body.folderId);
    if (body.folderId && !folderId)
      return res.status(404).json({ code: 404, msg: "folder not found" });
    if (folderId) proj.folderId = folderId;
    else delete proj.folderId;
  }
  // Row colour (a status marker in the project browser): one of a fixed set, or
  // empty / null to clear it.
  if ("color" in body) {
    if (PROJECT_COLORS.includes(body.color)) proj.color = body.color;
    else if (!body.color) delete proj.color;
    else return res.status(400).json({ code: 400, msg: "unknown color" });
  }
  writeJson(PROJECTS_FILE, projects);
  res.json({ code: 200, msg: "updated", data: proj });
});

// --- project folders ------------------------------------------------------
const readFolders = () => readJson(PROJECT_FOLDERS_FILE);
// The id if it names an existing folder, else null (top level).
function validFolderId(id) {
  return id && readFolders().some((f) => f.id === id) ? id : null;
}

app.get("/api/project-folders", (req, res) => {
  res.json({ code: 200, msg: "success", data: readFolders() });
});

app.post("/api/project-folders", (req, res) => {
  const name = (req.body?.name || "").trim();
  if (!name)
    return res.status(400).json({ code: 400, msg: "name is required" });
  const folders = readFolders();
  const folder = {
    id: randomUUID(),
    name,
    parentId: validFolderId(req.body?.parentId),
    createdAt: new Date().toISOString(),
  };
  folders.push(folder);
  writeJson(PROJECT_FOLDERS_FILE, folders);
  res.json({ code: 200, msg: "created", data: folder });
});

// Rename ({ name }) and/or move ({ parentId }, null = top level). A folder can't
// move into itself or one of its own sub-folders.
app.put("/api/project-folders/:id", (req, res) => {
  const body = req.body || {};
  const folders = readFolders();
  const folder = folders.find((f) => f.id === req.params.id);
  if (!folder)
    return res.status(404).json({ code: 404, msg: "folder not found" });
  if (typeof body.name === "string") {
    const name = body.name.trim();
    if (!name)
      return res.status(400).json({ code: 400, msg: "name is required" });
    folder.name = name;
  }
  if ("parentId" in body) {
    const parentId = validFolderId(body.parentId);
    if (body.parentId && !parentId)
      return res.status(404).json({ code: 404, msg: "folder not found" });
    for (let at = parentId; at; at = folders.find((f) => f.id === at)?.parentId) {
      if (at === folder.id)
        return res.status(400).json({
          code: 400,
          msg: "A folder can't go inside itself or one of its sub-folders",
        });
    }
    folder.parentId = parentId;
  }
  writeJson(PROJECT_FOLDERS_FILE, folders);
  res.json({ code: 200, msg: "updated", data: folder });
});

// Delete a folder: its projects and sub-folders move up into its parent.
app.delete("/api/project-folders/:id", (req, res) => {
  const folders = readFolders();
  const folder = folders.find((f) => f.id === req.params.id);
  if (!folder)
    return res.status(404).json({ code: 404, msg: "folder not found" });
  for (const f of folders) if (f.parentId === folder.id) f.parentId = folder.parentId;
  writeJson(
    PROJECT_FOLDERS_FILE,
    folders.filter((f) => f.id !== folder.id),
  );
  const projects = ensureDefaultProject();
  for (const p of projects) {
    if (p.folderId !== folder.id) continue;
    if (folder.parentId) p.folderId = folder.parentId;
    else delete p.folderId;
  }
  writeJson(PROJECTS_FILE, projects);
  res.json({ code: 200, msg: "deleted; contents moved up" });
});

// Delete a project: its gallery media and history move to Default (or, with
// ?content=delete, are deleted along with its folders).
app.delete("/api/projects/:id", (req, res) => {
  if (req.params.id === "default") {
    return res
      .status(403)
      .json({ code: 403, msg: "The Default project cannot be deleted" });
  }
  const projects = ensureDefaultProject();
  const proj = projects.find((p) => p.id === req.params.id);
  if (!proj)
    return res.status(404).json({ code: 404, msg: "project not found" });

  // `?content=delete` deletes the project's media instead of moving it to Default:
  // its gallery and history entries, and everything left in its input/ and output/
  // folders (edited videos, untracked files…). Saved prompts and variables still
  // move to Default — they're text, not media.
  if (req.query.content === "delete") {
    const gallery = readJson(IMAGES_FILE);
    for (const e of gallery) {
      if (e.projectId !== proj.id || !e.storedName) continue;
      try {
        fs.rmSync(path.join(INPUT_DIR, e.storedName), { force: true });
      } catch {}
    }
    writeJson(
      IMAGES_FILE,
      gallery.filter((e) => e.projectId !== proj.id),
    );
    const hist = readJson(HISTORY_FILE);
    for (const e of hist) if (e.projectId === proj.id) deleteHistoryFiles(e);
    writeJson(
      HISTORY_FILE,
      hist.filter((e) => e.projectId !== proj.id),
    );
    for (const root of [INPUT_DIR, OUTPUT_DIR]) {
      const dir = path.resolve(root, proj.slug);
      // only ever a direct child of the media root (never the root itself)
      if (!proj.slug || path.dirname(dir) !== path.resolve(root)) continue;
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch (err) {
        console.error(`Failed to delete ${dir}:`, err.message);
      }
    }
  }

  const images = readJson(IMAGES_FILE);
  for (const entry of images) {
    if (entry.projectId !== proj.id) continue;
    try {
      moveGalleryEntry(entry, "default");
    } catch (err) {
      console.error(
        `Failed to move ${entry.storedName} to default:`,
        err.message,
      );
    }
    entry.projectId = "default";
  }
  writeJson(IMAGES_FILE, images);

  const history = readJson(HISTORY_FILE);
  for (const entry of history) {
    if (entry.projectId !== proj.id) continue;
    entry.projectId = "default";
    try {
      moveHistoryVideo(entry, "default");
    } catch (err) {
      console.error(
        `Failed to move ${entry.localVideo} to default:`,
        err.message,
      );
    }
  }
  writeJson(HISTORY_FILE, history);

  // Saved prompts follow the media to Default (appended, so Default's own stay first).
  const prompts = readPrompts(proj);
  if (prompts.length) {
    const def = resolveProject("default");
    writePrompts(def, [...readPrompts(def), ...prompts]);
  }
  try {
    fs.rmSync(promptsFile(proj), { force: true });
  } catch {}

  // So do its variables, except names Default already has.
  const vars = readVariables(proj);
  if (vars.length) {
    const def = resolveProject("default");
    const have = new Set(readVariables(def).map((v) => v.name));
    writeVariables(def, [
      ...readVariables(def),
      ...vars.filter((v) => !have.has(v.name)),
    ]);
  }
  try {
    fs.rmSync(variablesFile(proj), { force: true });
  } catch {}

  writeJson(
    PROJECTS_FILE,
    projects.filter((p) => p.id !== proj.id),
  );
  // remove the now-empty project folders (best-effort) — empty sub-folders too
  // (favorites/, drafts/, edited_videos/…), but never one with a file left in it
  for (const dir of [
    path.join(INPUT_DIR, proj.slug),
    path.join(OUTPUT_DIR, proj.slug),
    path.join(PROJECT_DATA_DIR, proj.slug),
  ])
    removeEmptyDirs(dir);
  res.json({
    code: 200,
    msg:
      req.query.content === "delete" ?
        "deleted with its media"
      : "deleted; contents moved to Default",
  });
});

// mime subtype → file extension for stored media
const EXT_MAP = {
  jpeg: "jpg",
  quicktime: "mov",
  "x-matroska": "mkv",
  "x-wav": "wav",
  mpeg: "mp3",
};

// --- save dropped media locally (NO API call — happens at generate time) ---
app.post("/api/upload", (req, res) => {
  const { base64Data, fileName, projectId } = req.body || {};
  if (!base64Data)
    return res.status(400).json({ code: 400, msg: "base64Data is required" });

  const proj = resolveProject(projectId);
  const m = /^data:([^;]+);base64,(.+)$/s.exec(base64Data);
  const mime = m ? m[1] : "image/png";
  const rawB64 = m ? m[2] : base64Data;
  const kind =
    mime.startsWith("video/") ? "video"
    : mime.startsWith("audio/") ? "audio"
    : "image";
  const sub = mime.split("/")[1] || "png";
  // audio/mp4 needs to be distinguished from video/mp4
  const ext = kind === "audio" && sub === "mp4" ? "m4a" : EXT_MAP[sub] || sub;
  const id = randomUUID();
  const storedName = `${proj.slug}/${id}.${ext}`;

  try {
    fs.mkdirSync(path.join(INPUT_DIR, proj.slug), { recursive: true });
    fs.writeFileSync(
      path.join(INPUT_DIR, storedName),
      Buffer.from(rawB64, "base64"),
    );
  } catch (err) {
    console.error("Failed to save file:", err);
    return res.status(500).json({ code: 500, msg: "Failed to save file" });
  }

  const entry = {
    id,
    kind, // image | video | audio (older entries without this field are images)
    projectId: proj.id,
    storedName,
    name: fileName || storedName,
    mime,
    localUrl: `/input/${storedName}`,
    createdAt: new Date().toISOString(),
  };
  const images = readJson(IMAGES_FILE);
  images.unshift(entry);
  writeJson(IMAGES_FILE, images);

  res.json({ code: 200, msg: "ok", image: entry });
});

// The last `seconds` of a video, re-encoded to a temp .mp4 (frame-exact, unlike a
// stream copy, which can only start on a keyframe) → its path, or throws. The
// caller deletes it. With `probe` ({ fps, frames }) it starts on an exact frame and
// keeps one frame more than asked: seeking back from the end (-sseof) lands a frame
// late, so "last 2 sec" came out 1.958s and kie.ai's 2s minimum refused it.
async function trimVideoTail(src, seconds, probe = null) {
  const out = path.join(os.tmpdir(), `genie-tail-${randomUUID()}.mp4`);
  let seek;
  if (probe?.fps > 0 && probe.frames > 0) {
    const keep = Math.min(probe.frames, Math.ceil(seconds * probe.fps) + 1);
    // Half a frame early, so rounding the time can't drop the first frame kept.
    seek = ["-ss", Math.max(0, (probe.frames - keep - 0.5) / probe.fps).toFixed(6)];
  } else {
    seek = ["-sseof", `-${seconds + 0.1}`]; // length unknown: a little extra instead
  }
  const r = await videoEditor.ffmpeg([
    "-hide_banner", "-y", "-v", "error",
    ...seek, "-i", src,
    "-map", "0:v:0", "-map", "0:a:0?",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k",
    "-movflags", "+faststart", out,
  ]);
  if (r.code !== 0) {
    fs.rmSync(out, { force: true });
    throw new Error(
      r.missing ? "ffmpeg isn't installed, so the clip can't be trimmed"
      : `Trimming failed: ${r.tail.trim().split(/\r?\n/).pop() || "ffmpeg error"}`,
    );
  }
  return out;
}

// --- host a saved local file on kie.ai, return a fresh URL (at generate) ---
// `tailSec` (videos only) hosts just the clip's last N seconds instead of all of it.
// `outputUrl` (in place of `id`) hosts a History output file as it is.
app.post("/api/reupload", requireKieKey, async (req, res) => {
  const { id, outputUrl } = req.body || {};
  if (outputUrl) {
    const file = outputFileFromUrl(outputUrl);
    if (!file)
      return res.status(404).json({ code: 404, msg: "That output file is no longer there" });
    try {
      const ext = path.extname(file).slice(1).toLowerCase();
      const up = await uploadToKie(fs.readFileSync(file), MIME_BY_EXT[ext] || "image/png", path.basename(file));
      if (!up.downloadUrl) throw new Error(up.body?.msg || "upload failed");
      return res.json({ code: 200, msg: "ok", hostedUrl: up.downloadUrl });
    } catch (err) {
      console.error("Re-upload of output failed:", err);
      return res.status(502).json({ code: 502, msg: "Failed to re-host file" });
    }
  }
  const tailSec = Number(req.body?.tailSec) || 0;
  const images = readJson(IMAGES_FILE);
  const entry = images.find((i) => i.id === id);
  if (!entry) return res.status(404).json({ code: 404, msg: "file not found" });

  let trimmed = null;
  try {
    const src = path.join(INPUT_DIR, entry.storedName);
    let file = src;
    let mime = entry.mime;
    let name = entry.name;
    if (tailSec > 0 && (entry.kind === "video" || entry.mime?.startsWith("video/"))) {
      const probe = await probeVideo(src);
      // A tail as long as the clip (or an unreadable length) sends the whole file.
      if (!probe || tailSec < probe.duration - 0.05) {
        trimmed = await trimVideoTail(src, tailSec, probe);
        file = trimmed;
        mime = "video/mp4";
        name = `${String(entry.name || "video").replace(/\.[^.]+$/, "")}-last${tailSec}s.mp4`;
      }
    }
    const buf = fs.readFileSync(file);
    const up = await uploadToKie(buf, mime, name);
    if (!up.downloadUrl) throw new Error(up.body?.msg || "upload failed");
    res.json({ code: 200, msg: "ok", hostedUrl: up.downloadUrl, trimmed: !!trimmed });
  } catch (err) {
    console.error("Re-upload failed:", err);
    res.status(502).json({ code: 502, msg: err.message?.startsWith("Trim") || err.message?.startsWith("ffmpeg") ? err.message : "Failed to re-host file" });
  } finally {
    if (trimmed) fs.rmSync(trimmed, { force: true });
  }
});

// --- host a History video for the kie.ai Video Upscaler -------------------
// Checks kie.ai's input limits first (MP4/MOV/MKV, ≤50 MB, ≤60 s) — it would
// otherwise accept the task and fail it later. Returns the hosted URL and the
// clip's length (the upscaler bills per second of input).
const UPSCALE_MAX_BYTES = 50 * 1024 * 1024;
const UPSCALE_MAX_SEC = 60;
app.post("/api/upscale/host", requireKieKey, async (req, res) => {
  // The video is a History output (`outputUrl`) or a Gallery file (`id`, optionally
  // trimmed to its last `tailSec` seconds like a reference video).
  const { outputUrl, id } = req.body || {};
  let file = null;
  let name = null;
  if (outputUrl) file = outputFileFromUrl(outputUrl);
  else if (id) {
    const g = readJson(IMAGES_FILE).find((i) => i.id === id);
    if (g) {
      const f = path.join(INPUT_DIR, g.storedName);
      if (fs.existsSync(f)) {
        file = f;
        name = g.name;
      }
    }
  }
  if (!file)
    return res.status(404).json({ code: 404, msg: "That video file is no longer there" });
  let trimmed = null;
  try {
    const tailSec = id ? Number(req.body?.tailSec) || 0 : 0;
    if (tailSec > 0) {
      const probe = await probeVideo(file);
      if (!probe || tailSec < probe.duration - 0.05) {
        trimmed = await trimVideoTail(file, tailSec, probe);
        file = trimmed;
      }
    }
    const ext = path.extname(file).slice(1).toLowerCase();
    if (!["mp4", "mov", "mkv"].includes(ext))
      return res.status(400).json({ code: 400, msg: `The upscaler takes MP4, MOV or MKV — this is .${ext}.` });
    const size = fs.statSync(file).size;
    if (size > UPSCALE_MAX_BYTES)
      return res.status(400).json({
        code: 400,
        msg: `This video is ${(size / 1048576).toFixed(1)} MB — the upscaler takes at most 50 MB.`,
      });
    const probe = await probeVideo(file);
    const duration = probe?.duration || null;
    if (duration && duration > UPSCALE_MAX_SEC + 0.05)
      return res.status(400).json({
        code: 400,
        msg: `This video is ${duration.toFixed(1)} s long — the upscaler takes at most 60 s.`,
      });
    const mime = { mp4: "video/mp4", mov: "video/quicktime", mkv: "video/x-matroska" }[ext];
    const upName = trimmed ?
        `${String(name || "video").replace(/\.[^.]+$/, "")}-last${tailSec}s.mp4`
      : name || path.basename(file);
    const up = await uploadToKie(fs.readFileSync(file), mime, upName);
    if (!up.downloadUrl) throw new Error(up.body?.msg || "upload failed");
    res.json({ code: 200, msg: "ok", hostedUrl: up.downloadUrl, duration });
  } catch (err) {
    console.error("Upscale upload failed:", err);
    res.status(502).json({
      code: 502,
      msg: /^(Trim|ffmpeg)/.test(err.message || "") ? err.message : "Failed to upload the video to kie.ai",
    });
  } finally {
    if (trimmed) fs.rmSync(trimmed, { force: true });
  }
});

// --- gallery: list / delete saved media -----------------------------------
app.get("/api/images", (req, res) => {
  res.json({ code: 200, msg: "success", data: readJson(IMAGES_FILE) });
});

// A subject key ("stub") for a gallery item: how a prompt (and later the LLM) refers
// to what the image shows, e.g. "genie" for @genie. One lowercase word — letters,
// digits, _ and - — with any leading @ or <> dropped, so "GENie" and "genie" match.
function normalizeMediaKey(key) {
  return String(key ?? "")
    .trim()
    .replace(/^@+/, "")
    .replace(/^<|>$/g, "")
    .replace(/\s+/g, "_")
    .replace(/[^\p{L}\p{N}_-]/gu, "")
    .toLowerCase()
    .slice(0, 40);
}

// --- update a gallery item: move it to another project (file physically moves)
// and/or set its subject key + definition. Each field is optional.
app.put("/api/images/:id", (req, res) => {
  const { projectId, key, definition } = req.body || {};
  const images = readJson(IMAGES_FILE);
  const entry = images.find((i) => i.id === req.params.id);
  if (!entry) return res.status(404).json({ code: 404, msg: "file not found" });

  let changed = false;
  if (key !== undefined) {
    entry.key = normalizeMediaKey(key);
    changed = true;
  }
  if (definition !== undefined) {
    entry.definition = String(definition ?? "")
      .trim()
      .slice(0, 4000);
    changed = true;
  }
  if (projectId !== undefined) {
    const proj = ensureDefaultProject().find((p) => p.id === projectId);
    if (!proj)
      return res.status(400).json({ code: 400, msg: "unknown projectId" });
    if ((entry.projectId || "default") !== proj.id) {
      try {
        moveGalleryEntry(entry, proj.slug);
      } catch (err) {
        console.error("Failed to move file:", err);
        return res
          .status(409)
          .json({
            code: 409,
            msg: "Failed to move the file (is it open elsewhere?)",
          });
      }
      entry.projectId = proj.id;
      changed = true;
    }
  }
  if (changed) writeJson(IMAGES_FILE, images);
  res.json({ code: 200, msg: "updated", data: entry });
});

app.delete("/api/images/:id", (req, res) => {
  const images = readJson(IMAGES_FILE);
  const entry = images.find((i) => i.id === req.params.id);
  if (!entry) return res.status(404).json({ code: 404, msg: "file not found" });
  try {
    fs.rmSync(path.join(INPUT_DIR, entry.storedName), { force: true });
  } catch (err) {
    console.error("Failed to delete file:", err);
  }
  writeJson(
    IMAGES_FILE,
    images.filter((i) => i.id !== req.params.id),
  );
  res.json({ code: 200, msg: "deleted" });
});

// --- saved prompts (per project) -------------------------------------------
// <PROJECT_DATA_DIR>/<slug>/prompts.json:
//   { id, title, type, prompt, minimax?, duration|null, weight, refs: [{ id, kind, name, tail? }],
//     historyId|null, createdAt, updatedAt }
// `type` picks the prompt's format: "default" keeps its text in `prompt`; "minimax"
// keeps structured fields in `minimax` (see sanitizeMinimax) and the UI compiles them
// into MiniMax H3's sectioned prompt when it's used — the text isn't stored.
// "minimax_t2v" keeps the same fields but compiles to the text-to-video format
// (VIDEO_PROMPT_WRITING_GUIDE_base_en: shots, soundscape and music; no references).
// `historyId` links the prompt to one History entry — the take that represents it —
// whose output becomes the card's thumbnail (POST /api/prompts/link sets it).
// Ordered Drupal-style by `weight`, an integer (default 0): lighter floats to the top,
// heavier sinks. Equal weights keep their stored order (a new prompt goes first among
// its weight). Dragging in the UI rewrites the weights (POST /api/prompts/reorder).
// A ref's `id` is a gallery (images.json) id, so the file itself stays where the
// gallery keeps it; its url, subject key and definition are looked up on read.
// `global: true` lists the prompt in every project too (GET /api/prompts appends other
// projects' global prompts after the project's own); it stays stored in its home
// project, which every prompt in a listing names as `projectId`.
const PROMPT_REF_KINDS = new Set(["image", "video", "audio"]);
const PROMPT_TYPES = new Set(["default", "minimax", "minimax_t2v"]);
// The types whose text is compiled from `minimax` fields.
const STRUCTURED_PROMPT_TYPES = new Set(["minimax", "minimax_t2v"]);

// The fields of a "minimax" prompt, validated and capped. A shot keeps how long it
// lasts (`len`); earlier prompts kept each cut's start time (`at`), which becomes
// lengths here — a shot lasts until the next one starts.
function sanitizeMinimax(mm) {
  const o = mm && typeof mm === "object" ? mm : {};
  const str = (v, n = 20000) => String(v ?? "").slice(0, n);
  const time = (v) => {
    const n = Number(v);
    return v === null || v === "" || v === undefined || !Number.isFinite(n) ?
        null
      : Math.max(0, n);
  };
  const shots =
    Array.isArray(o.shots) && o.shots.length ? o.shots.slice(0, 100) : [{}];
  const fromStarts =
    shots.some((s) => s?.at != null) && !shots.some((s) => s?.len != null);
  const starts = shots.map((s, i) => (i === 0 ? 0 : time(s?.at)));
  const retention =
    o.retention && typeof o.retention === "object" ? o.retention : {};
  // Earlier prompts kept the summary's task types as a list — fold them into the text.
  const types = (Array.isArray(o.summaryTypes) ? o.summaryTypes : [])
    .map((t) => str(t, 40))
    .filter(Boolean)
    .slice(0, 6);
  let summary = str(o.summary, 4000);
  if (types.length && !summary.trimStart().startsWith("["))
    summary = `[${types.join(" + ")}] ${summary}`.trim();
  return {
    summary,
    style: str(o.style, 4000),
    shots: shots.map((s, i) => ({
      len:
        !fromStarts ? time(s?.len)
        : starts[i] == null || starts[i + 1] == null ? null
        : Math.max(0, Math.round((starts[i + 1] - starts[i]) * 1000) / 1000),
      text: str(s?.text),
    })),
    subjects: (Array.isArray(o.subjects) ? o.subjects : [])
      .slice(0, 50)
      .map((s) => ({
        key: normalizeMediaKey(s?.key),
        definition: str(s?.definition, 4000),
        // "Previous scene": the gallery image keyed as this subject on this prompt only.
        ...(s?.scene ? { scene: true, sceneId: str(s.sceneId, 100) } : {}),
      })),
    retention: Object.fromEntries(
      Object.entries(retention)
        .slice(0, 100)
        // Written by the author ("fully_preserved - …"); earlier prompts stored { marker, note }.
        .map(([k, v]) => [
          str(k, 60),
          typeof v === "string" ?
            str(v, 4000)
          : `${str(v?.marker, 40)}${v?.note ? ` - ${str(v.note, 2000)}` : ""}`.trim(),
        ]),
    ),
    soundscape: str(o.soundscape, 4000),
    music: str(o.music, 4000),
  };
}
const PROMPT_MAX_REFS = 50;

function promptsFile(proj) {
  return path.join(PROJECT_DATA_DIR, proj.slug, "prompts.json");
}
const promptWeight = (p) => (Number.isFinite(p.weight) ? p.weight : 0);
// Stable, so ties keep their stored order.
const byPromptWeight = (list) =>
  [...list].sort((a, b) => promptWeight(a) - promptWeight(b));

function readPrompts(proj) {
  const raw = readJson(promptsFile(proj));
  if (!Array.isArray(raw)) return [];
  const { list, changed } = splitSectionedPrompts(byPromptWeight(raw));
  // Prompt groups are gone: their prompts stay, in place, on their own.
  const ungrouped = list.filter((p) => "group" in p);
  for (const p of ungrouped) delete p.group;
  if (changed || ungrouped.length) {
    writePrompts(proj, list);
    if (changed)
      console.log(`Split ${changed} sectioned saved prompt(s) in "${proj.name || proj.slug}" into separate prompts.`);
  }
  return list;
}
function writePrompts(proj, list) {
  fs.mkdirSync(path.dirname(promptsFile(proj)), { recursive: true });
  writeJson(promptsFile(proj), byPromptWeight(list));
}

// Shots could once be split into sections inside one prompt, each generated as its own
// clip. Every clip needs its own summary and references, so a sectioned prompt becomes
// separate prompts instead, one after another: one per section, each starting as a full copy of the
// original (subjects, summary, retention, references…) with only that section's shots.
// The first keeps the original's id and History link.
const SPLIT_OPEN_SECTION_SECONDS = 15; // a section whose last shot had no length ran a full clip
function splitSectionedPrompts(list) {
  let changed = 0;
  const out = [];
  for (const p of list) {
    const shots = Array.isArray(p.minimax?.shots) ? p.minimax.shots : [];
    if (!shots.some((s, i) => i > 0 && s?.brk)) {
      out.push(p);
      continue;
    }
    changed++;
    const sections = [];
    shots.forEach((s, i) => {
      if (i === 0 || s?.brk) sections.push([]);
      const { brk, ...shot } = s || {};
      sections[sections.length - 1].push(shot);
    });
    const now = new Date().toISOString();
    sections.forEach((secShots, k) => {
      const open = secShots.some((x) => x.len == null);
      const sum = secShots.reduce((a, x) => a + (Number(x.len) || 0), 0);
      const seconds =
        open ? Math.max(sum, SPLIT_OPEN_SECTION_SECONDS) : Math.round(sum * 1000) / 1000;
      out.push({
        ...p,
        id: k === 0 ? p.id : randomUUID(),
        title: `${p.title} — ${k + 1}/${sections.length}`.slice(0, 200),
        minimax: { ...p.minimax, shots: secShots },
        duration: seconds > 0 ? seconds : p.duration ?? null,
        refs: (p.refs || []).map((r) => ({ ...r })),
        historyId: k === 0 ? p.historyId ?? null : null,
        updatedAt: now,
      });
    });
  }
  return { list: out, changed };
}

// Strict lookup (no fallback to Default): a typo'd id must not write into Default.
function findProject(projectId) {
  return (
    ensureDefaultProject().find((p) => p.id === (projectId || "default")) ||
    null
  );
}

// Validate/trim a client-sent prompt body. Fields left undefined stay unchanged on update.
function sanitizePromptFields(body = {}) {
  const out = {};
  if (body.title !== undefined)
    out.title = String(body.title ?? "")
      .trim()
      .slice(0, 200);
  if (body.type !== undefined)
    out.type = PROMPT_TYPES.has(body.type) ? body.type : "default";
  if (body.minimax !== undefined)
    out.minimax = body.minimax === null ? null : sanitizeMinimax(body.minimax);
  if (body.prompt !== undefined)
    out.prompt = String(body.prompt ?? "").slice(0, 50000);
  if (body.duration !== undefined) {
    const d = Number(body.duration);
    out.duration =
      (
        body.duration === null ||
        body.duration === "" ||
        !Number.isFinite(d) ||
        d <= 0
      ) ?
        null
      : d;
  }
  if (body.historyId !== undefined) {
    out.historyId =
      typeof body.historyId === "string" && body.historyId ?
        body.historyId.slice(0, 100)
      : null;
  }
  if (body.global !== undefined) out.global = body.global === true;
  if (body.weight !== undefined) {
    const w = Number(body.weight);
    out.weight =
      body.weight === null || body.weight === "" || !Number.isFinite(w) ?
        0
      : Math.round(w);
  }
  if (body.refs !== undefined) {
    out.refs = (Array.isArray(body.refs) ? body.refs : [])
      .filter((r) => r && typeof r.id === "string" && r.id)
      .slice(0, PROMPT_MAX_REFS)
      .map((r) => {
        const ref = {
          id: r.id,
          kind: PROMPT_REF_KINDS.has(r.kind) ? r.kind : "image",
          name: String(r.name ?? "").slice(0, 300),
        };
        if (Number(r.tail) > 0) ref.tail = Number(r.tail);
        return ref;
      });
  }
  return out;
}

// Attach each ref's live gallery data. A ref whose file was deleted from the gallery
// comes back `missing` (its saved name is kept so the card can still say what it was).
// Also resolves a linked History entry to its first output: `output` is
// { kind, url, historyId } — { pending: true } while it's still generating, or
// { missing: true } once that entry is deleted or has no file.
function withRefDetails(prompts) {
  const byId = new Map(readJson(IMAGES_FILE).map((i) => [i.id, i]));
  const history =
    prompts.some((p) => p.historyId) ?
      new Map(readJson(HISTORY_FILE).map((e) => [e.id, e]))
    : null;
  const outputOf = (historyId) => {
    const e = history.get(historyId);
    const o = e && ((e.outputs || [])[0] || e);
    const url = o && (o.localVideo || o.resultUrl);
    if (!url)
      return e?.status === "pending" ?
          { historyId, pending: true }
        : { historyId, missing: true };
    const isImg =
      /\.(png|jpe?g|webp|gif|bmp)$/i.test(url.split("?")[0]) || entryIsImage(e);
    return { historyId, kind: isImg ? "image" : "video", url };
  };
  return prompts.map((p) => ({
    ...p,
    weight: promptWeight(p), // saved before weights existed → 0
    type: p.type || "default", // saved before formats existed
    output: p.historyId ? outputOf(p.historyId) : null,
    refs: (p.refs || []).map((r) => {
      const g = byId.get(r.id);
      if (!g) return { ...r, missing: true };
      return {
        ...r,
        kind: g.kind || r.kind || "image",
        name: g.name || r.name,
        url: g.localUrl,
        projectId: g.projectId || "default",
        key: g.key || "",
        definition: g.definition || "",
      };
    }),
  }));
}

// A copy starts unlinked: the History entry stays with the original.
function copyOfPrompt(p) {
  const now = new Date().toISOString();
  return {
    ...p,
    id: randomUUID(),
    refs: (p.refs || []).map((r) => ({ ...r })),
    historyId: null,
    createdAt: now,
    updatedAt: now,
  };
}

// --- wildcards (global) ----------------------------------------------------
// wildcards.json: [{ id, category, key, values: ["crop top", …], createdAt, updatedAt }]
// A prompt writes %category:key% and the UI swaps in one of the values, picked at
// random for each run. Category and key are one lowercase word each (so the token's
// case never matters); a category + key pair is unique.
const WILDCARD_MAX_VALUES = 2000;

// First run: start from the example lists shipped in the repo (default.wildcards.json).
// wildcards.json itself is git-ignored, so your own lists never end up in a commit.
const DEFAULT_WILDCARDS_FILE = path.join(__dirname, "default.wildcards.json");
if (!fs.existsSync(WILDCARDS_FILE) && fs.existsSync(DEFAULT_WILDCARDS_FILE)) {
  try {
    fs.copyFileSync(DEFAULT_WILDCARDS_FILE, WILDCARDS_FILE);
    console.log("Created wildcards.json from default.wildcards.json");
  } catch (err) {
    console.error(
      "Couldn't create wildcards.json from the defaults:",
      err.message,
    );
  }
}

function normalizeWildcardName(v) {
  return String(v ?? "")
    .trim()
    .replace(/%/g, "")
    .replace(/\s+/g, "_")
    .replace(/[^\p{L}\p{N}_-]/gu, "")
    .toLowerCase()
    .slice(0, 60);
}

// Values from an array or one-per-line text: trimmed, blanks dropped.
function sanitizeWildcardValues(v) {
  const list = Array.isArray(v) ? v : String(v ?? "").split(/\r?\n/);
  return list
    .map((x) =>
      String(x ?? "")
        .trim()
        .slice(0, 2000),
    )
    .filter(Boolean)
    .slice(0, WILDCARD_MAX_VALUES);
}

function readWildcards() {
  const list = readJson(WILDCARDS_FILE);
  return Array.isArray(list) ? list : [];
}

// A name problem for `fields` (null if fine): both parts set, and not already taken.
function wildcardConflict(list, fields, selfId = null) {
  if (!fields.category || !fields.key)
    return "category and key are required (letters, numbers, _ or -)";
  const dup = list.find(
    (w) =>
      w.id !== selfId && w.category === fields.category && w.key === fields.key,
  );
  return dup ? `%${fields.category}:${fields.key}% already exists` : null;
}

app.get("/api/wildcards", (req, res) => {
  res.json({ code: 200, msg: "success", data: readWildcards() });
});

app.post("/api/wildcards", (req, res) => {
  const list = readWildcards();
  const fields = {
    category: normalizeWildcardName(req.body?.category),
    key: normalizeWildcardName(req.body?.key),
    values: sanitizeWildcardValues(req.body?.values),
  };
  const problem = wildcardConflict(list, fields);
  if (problem) return res.status(400).json({ code: 400, msg: problem });
  const now = new Date().toISOString();
  const entry = { id: randomUUID(), ...fields, createdAt: now, updatedAt: now };
  writeJson(WILDCARDS_FILE, [...list, entry]);
  res.json({ code: 200, msg: "saved", data: entry });
});

app.put("/api/wildcards/:id", (req, res) => {
  const list = readWildcards();
  const entry = list.find((w) => w.id === req.params.id);
  if (!entry)
    return res.status(404).json({ code: 404, msg: "wildcard not found" });
  const b = req.body || {};
  const fields = {
    category:
      b.category !== undefined ?
        normalizeWildcardName(b.category)
      : entry.category,
    key: b.key !== undefined ? normalizeWildcardName(b.key) : entry.key,
    values:
      b.values !== undefined ? sanitizeWildcardValues(b.values) : entry.values,
  };
  const problem = wildcardConflict(list, fields, entry.id);
  if (problem) return res.status(400).json({ code: 400, msg: problem });
  Object.assign(entry, fields, { updatedAt: new Date().toISOString() });
  writeJson(WILDCARDS_FILE, list);
  res.json({ code: 200, msg: "updated", data: entry });
});

app.delete("/api/wildcards/:id", (req, res) => {
  const list = readWildcards();
  if (!list.some((w) => w.id === req.params.id)) {
    return res.status(404).json({ code: 404, msg: "wildcard not found" });
  }
  writeJson(
    WILDCARDS_FILE,
    list.filter((w) => w.id !== req.params.id),
  );
  res.json({ code: 200, msg: "deleted" });
});

// --- variables (per project, or global) -------------------------------------
// A prompt writes $name and the UI swaps in that variable's text at Generate. Each
// project keeps its own (<PROJECT_DATA_DIR>/<slug>/variables.json); ones marked
// global live in variables.json and apply to every project. A project variable wins
// over a global one of the same name. Entries: { id, name, value, createdAt, updatedAt }
// — `global` is added on the way out, from the file it came from.
const VARIABLE_MAX_VALUE = 20000;

function variablesFile(proj) {
  return proj ?
      path.join(PROJECT_DATA_DIR, proj.slug, "variables.json")
    : VARIABLES_FILE;
}
function readVariables(proj) {
  const list = readJson(variablesFile(proj));
  return Array.isArray(list) ? list : [];
}
function writeVariables(proj, list) {
  const file = variablesFile(proj);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJson(file, list);
}

// Starts with a letter or _, then letters, digits or _ — so "$5" in a prompt is money,
// and a hyphen or apostrophe after a name ends it.
function normalizeVariableName(v) {
  return String(v ?? "")
    .trim()
    .replace(/^\$+/, "")
    .replace(/\s+/g, "_")
    .replace(/[^\p{L}\p{N}_]/gu, "")
    .replace(/^\p{N}+/u, "")
    .toLowerCase()
    .slice(0, 60);
}

function variableConflict(list, name, selfId = null) {
  if (!name) return "a name is required (letters, numbers or _)";
  return list.some((v) => v.id !== selfId && v.name === name) ?
      `$${name} already exists here`
    : null;
}

const variableOut = (v, global) => ({ ...v, global });

// Both scopes; the client decides precedence (project first).
app.get("/api/variables", (req, res) => {
  const proj = findProject(req.query.projectId);
  if (!proj)
    return res.status(400).json({ code: 400, msg: "unknown projectId" });
  res.json({
    code: 200,
    msg: "success",
    data: [
      ...readVariables(proj).map((v) => variableOut(v, false)),
      ...readVariables(null).map((v) => variableOut(v, true)),
    ],
  });
});

app.post("/api/variables", (req, res) => {
  const b = req.body || {};
  const proj = findProject(b.projectId);
  if (!proj)
    return res.status(400).json({ code: 400, msg: "unknown projectId" });
  const scope = b.global ? null : proj;
  const list = readVariables(scope);
  const name = normalizeVariableName(b.name);
  const problem = variableConflict(list, name);
  if (problem) return res.status(400).json({ code: 400, msg: problem });
  const now = new Date().toISOString();
  const entry = {
    id: randomUUID(),
    name,
    value: String(b.value ?? "").slice(0, VARIABLE_MAX_VALUE),
    createdAt: now,
    updatedAt: now,
  };
  writeVariables(scope, [...list, entry]);
  res.json({ code: 200, msg: "saved", data: variableOut(entry, !scope) });
});

// Updates in place; `global` flipping moves the entry to the other file.
app.put("/api/variables/:id", (req, res) => {
  const b = req.body || {};
  const proj = findProject(b.projectId);
  if (!proj)
    return res.status(400).json({ code: 400, msg: "unknown projectId" });
  let from = proj;
  let list = readVariables(proj);
  let entry = list.find((v) => v.id === req.params.id);
  if (!entry) {
    from = null;
    list = readVariables(null);
    entry = list.find((v) => v.id === req.params.id);
  }
  if (!entry)
    return res.status(404).json({ code: 404, msg: "variable not found" });
  const to = b.global === undefined ? from : b.global ? null : proj;
  const name = b.name !== undefined ? normalizeVariableName(b.name) : entry.name;
  const updated = {
    ...entry,
    name,
    value:
      b.value !== undefined ?
        String(b.value ?? "").slice(0, VARIABLE_MAX_VALUE)
      : entry.value,
    updatedAt: new Date().toISOString(),
  };
  if (to === from) {
    const problem = variableConflict(list, name, entry.id);
    if (problem) return res.status(400).json({ code: 400, msg: problem });
    writeVariables(
      from,
      list.map((v) => (v.id === entry.id ? updated : v)),
    );
  } else {
    const dest = readVariables(to);
    const problem = variableConflict(dest, name);
    if (problem)
      return res.status(400).json({
        code: 400,
        msg: `${problem} (${to ? "in this project" : "as a global"})`,
      });
    writeVariables(to, [...dest, updated]);
    writeVariables(
      from,
      list.filter((v) => v.id !== entry.id),
    );
  }
  res.json({ code: 200, msg: "updated", data: variableOut(updated, !to) });
});

app.delete("/api/variables/:id", (req, res) => {
  const proj = findProject(req.query.projectId);
  if (!proj)
    return res.status(400).json({ code: 400, msg: "unknown projectId" });
  for (const scope of [proj, null]) {
    const list = readVariables(scope);
    if (list.some((v) => v.id === req.params.id)) {
      writeVariables(
        scope,
        list.filter((v) => v.id !== req.params.id),
      );
      return res.json({ code: 200, msg: "deleted" });
    }
  }
  res.status(404).json({ code: 404, msg: "variable not found" });
});

// The other projects' global prompts, each with its home `projectId` and `projectName`.
function foreignGlobalPrompts(proj) {
  return ensureDefaultProject()
    .filter((o) => o.id !== proj.id)
    .flatMap((o) =>
      readPrompts(o)
        .filter((p) => p.global)
        .map((p) => ({ ...p, projectId: o.id, projectName: o.name || o.slug })),
    );
}

// The project a prompt listed in `proj` lives in: `proj` itself, or the project whose
// global prompt it is. Null if it's neither.
function promptHome(proj, promptId) {
  if (readPrompts(proj).some((p) => p.id === promptId)) return proj;
  const g = foreignGlobalPrompts(proj).find((p) => p.id === promptId);
  return g ? findProject(g.projectId) : null;
}

app.get("/api/prompts", (req, res) => {
  const proj = findProject(req.query.projectId);
  if (!proj)
    return res.status(400).json({ code: 400, msg: "unknown projectId" });
  const own = readPrompts(proj).map((p) => ({ ...p, projectId: proj.id }));
  res.json({
    code: 200,
    msg: "success",
    data: withRefDetails([...own, ...foreignGlobalPrompts(proj)]),
  });
});

app.post("/api/prompts", (req, res) => {
  const proj = findProject(req.body?.projectId);
  if (!proj)
    return res.status(400).json({ code: 400, msg: "unknown projectId" });
  const fields = sanitizePromptFields({
    type: "default",
    duration: null,
    weight: 0,
    refs: [],
    ...req.body,
  });
  if (!fields.title)
    return res.status(400).json({ code: 400, msg: "title is required" });
  if (STRUCTURED_PROMPT_TYPES.has(fields.type))
    fields.minimax ||= sanitizeMinimax(null); // a new one may start blank
  else if (!fields.prompt?.trim() && !fields.refs.length) {
    return res
      .status(400)
      .json({ code: 400, msg: "nothing to save — the prompt is empty" });
  }
  const now = new Date().toISOString();
  const entry = { id: randomUUID(), ...fields, createdAt: now, updatedAt: now };
  writePrompts(proj, [entry, ...readPrompts(proj)]);
  res.json({
    code: 200,
    msg: "saved",
    data: withRefDetails([{ ...entry, projectId: proj.id }])[0],
  });
});

// A drag in the UI: renumber the listed prompts' weights 0, 1, 2… in `ids` order (as
// Drupal's tabledrag does). A prompt not listed (e.g. saved from another tab meanwhile)
// keeps its weight.
app.post("/api/prompts/reorder", (req, res) => {
  const proj = findProject(req.body?.projectId);
  if (!proj)
    return res.status(400).json({ code: 400, msg: "unknown projectId" });
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
  const rank = new Map(ids.map((id, i) => [id, i]));
  const list = readPrompts(proj);
  for (const p of list) if (rank.has(p.id)) p.weight = rank.get(p.id);
  writePrompts(proj, list);
  res.json({
    code: 200,
    msg: "reordered",
    data: withRefDetails(readPrompts(proj)),
  });
});

// Point `promptId` (null = none) at `historyId`, clearing that entry from any other
// prompt in the project (and in the prompt's home project, when it's another project's
// global prompt). Returns false if the prompt doesn't exist.
function linkPromptToHistory(proj, promptId, historyId) {
  const home = promptId ? promptHome(proj, promptId) : proj;
  if (!home) return false;
  const now = new Date().toISOString();
  for (const pr of home.id === proj.id ? [proj] : [proj, home]) {
    const list = readPrompts(pr);
    for (const p of list) {
      if (p.id === promptId) {
        p.historyId = historyId;
        p.updatedAt = now;
      } else if (p.historyId === historyId) {
        p.historyId = null;
        p.updatedAt = now;
      }
    }
    writePrompts(pr, list);
  }
  return true;
}

// Link a History entry to a saved prompt (its output becomes the card's thumbnail), or
// unlink it with promptId null. One entry represents at most one prompt per project, so
// linking clears the entry from whichever prompt had it; a prompt's previous entry is
// simply replaced.
app.post("/api/prompts/link", (req, res) => {
  const { projectId, historyId, promptId } = req.body || {};
  const proj = findProject(projectId);
  if (!proj)
    return res.status(400).json({ code: 400, msg: "unknown projectId" });
  if (typeof historyId !== "string" || !historyId) {
    return res.status(400).json({ code: 400, msg: "historyId is required" });
  }
  if (!readJson(HISTORY_FILE).some((e) => e.id === historyId)) {
    return res.status(404).json({ code: 404, msg: "history entry not found" });
  }
  if (!linkPromptToHistory(proj, promptId || null, historyId)) {
    return res.status(404).json({ code: 404, msg: "prompt not found" });
  }
  res.json({
    code: 200,
    msg: promptId ? "linked" : "unlinked",
    data: withRefDetails(readPrompts(proj)),
  });
});

// The edit/delete/duplicate/transfer routes act on the prompt where it's stored — a
// global prompt shown in another project is found in its home project.
app.put("/api/prompts/:id", (req, res) => {
  const listed = findProject(req.body?.projectId);
  if (!listed)
    return res.status(400).json({ code: 400, msg: "unknown projectId" });
  const proj = promptHome(listed, req.params.id) || listed;
  const list = readPrompts(proj);
  const entry = list.find((p) => p.id === req.params.id);
  if (!entry)
    return res.status(404).json({ code: 404, msg: "prompt not found" });
  const fields = sanitizePromptFields(req.body);
  if (fields.title !== undefined && !fields.title) {
    return res.status(400).json({ code: 400, msg: "title can't be empty" });
  }
  if (STRUCTURED_PROMPT_TYPES.has(fields.type)) fields.prompt = ""; // its text is compiled from the fields
  if (fields.type === "default") fields.minimax = null; // converted back to plain text
  Object.assign(entry, fields, { updatedAt: new Date().toISOString() });
  writePrompts(proj, list);
  res.json({
    code: 200,
    msg: "updated",
    data: withRefDetails([{ ...entry, projectId: proj.id }])[0],
  });
});

app.delete("/api/prompts/:id", (req, res) => {
  const listed = findProject(req.query.projectId);
  if (!listed)
    return res.status(400).json({ code: 400, msg: "unknown projectId" });
  const proj = promptHome(listed, req.params.id) || listed;
  const list = readPrompts(proj);
  if (!list.some((p) => p.id === req.params.id)) {
    return res.status(404).json({ code: 404, msg: "prompt not found" });
  }
  writePrompts(
    proj,
    list.filter((p) => p.id !== req.params.id),
  );
  res.json({ code: 200, msg: "deleted" });
});

// Duplicate within the same project; the copy lands right below the original.
app.post("/api/prompts/:id/duplicate", (req, res) => {
  const listed = findProject(req.body?.projectId);
  if (!listed)
    return res.status(400).json({ code: 400, msg: "unknown projectId" });
  const proj = promptHome(listed, req.params.id) || listed;
  const list = readPrompts(proj);
  const idx = list.findIndex((p) => p.id === req.params.id);
  if (idx < 0)
    return res.status(404).json({ code: 404, msg: "prompt not found" });
  const copy = copyOfPrompt(list[idx]);
  copy.title = `${list[idx].title} (copy)`.slice(0, 200);
  list.splice(idx + 1, 0, copy);
  writePrompts(proj, list);
  res.json({
    code: 200,
    msg: "duplicated",
    data: withRefDetails([{ ...copy, projectId: proj.id }])[0],
  });
});

// Copy or move a prompt to another project. Its refs keep pointing at the same
// gallery files (they aren't duplicated or moved), so the prompt imports the same
// media from either project.
app.post("/api/prompts/:id/transfer", (req, res) => {
  const { projectId, toProjectId, mode } = req.body || {};
  const listed = findProject(projectId);
  const from = listed && (promptHome(listed, req.params.id) || listed);
  const to = findProject(toProjectId);
  if (!from || !to)
    return res.status(400).json({ code: 400, msg: "unknown projectId" });
  if (mode !== "copy" && mode !== "move") {
    return res
      .status(400)
      .json({ code: 400, msg: 'mode must be "copy" or "move"' });
  }
  if (from.id === to.id)
    return res.status(400).json({ code: 400, msg: "pick a different project" });
  const src = readPrompts(from);
  const entry = src.find((p) => p.id === req.params.id);
  if (!entry)
    return res.status(404).json({ code: 404, msg: "prompt not found" });
  const moved =
    mode === "move" ?
      { ...entry, updatedAt: new Date().toISOString() }
    : copyOfPrompt(entry);
  writePrompts(to, [
    moved,
    ...readPrompts(to).filter((p) => p.id !== moved.id),
  ]);
  if (mode === "move")
    writePrompts(
      from,
      src.filter((p) => p.id !== entry.id),
    );
  res.json({
    code: 200,
    msg: mode === "move" ? "moved" : "copied",
    data: withRefDetails([{ ...moved, projectId: to.id }])[0],
  });
});

// Download a finished result into a project's video folder; returns the served
// /video/... path, or null on failure.
async function downloadOutput(resultUrl, proj, id, suffix = "") {
  // Extension from the path, or from a ?filename= query (ComfyUI /view uses that).
  let fnameHint = resultUrl.split("?")[0];
  try {
    const q = new URL(resultUrl, "http://localhost").searchParams.get(
      "filename",
    );
    if (q) fnameHint = q;
  } catch {
    /* non-URL resultUrl — fall back to the path */
  }
  const ext = (fnameHint.match(/\.(\w+)$/)?.[1] || "mp4").toLowerCase();
  const fileName = `${id}${suffix}.${ext}`;
  // Retry a few times: a transient network hiccup (common when two large outputs
  // download at once) used to leave the run marked done with no local file.
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await comfyFetch(resultUrl);
      if (!r.ok) {
        lastErr = new Error(`HTTP ${r.status}`);
      } else {
        const buf = Buffer.from(await r.arrayBuffer());
        fs.mkdirSync(path.join(OUTPUT_DIR, proj.slug), { recursive: true });
        fs.writeFileSync(path.join(OUTPUT_DIR, proj.slug, fileName), buf);
        return `/output/${proj.slug}/${fileName}`;
      }
    } catch (err) {
      lastErr = err;
    }
    if (attempt < 2)
      await new Promise((res) => setTimeout(res, 500 * (attempt + 1)));
  }
  console.error(
    `Failed to download output from ${resultUrl}:`,
    lastErr?.message || lastErr,
  );
  return null;
}

// Download every output of a finished run and attach them to the entry. A run can
// produce several files (e.g. a batch of images), so we keep them all in `outputs`
// [{ resultUrl, localVideo }]; resultUrl/localVideo mirror the first for back-compat
// (exports, older single-output entries, and the kie.ai path all read those).
async function attachOutputs(entry, urls) {
  const proj = resolveProject(entry.projectId);
  const outputs = [];
  for (let i = 0; i < urls.length; i++) {
    const suffix = urls.length > 1 ? `-${i}` : ""; // single output keeps the plain <id>.<ext>
    const localVideo = await downloadOutput(urls[i], proj, entry.id, suffix);
    outputs.push({ resultUrl: urls[i], localVideo: localVideo || null });
  }
  entry.outputs = outputs;
  entry.resultUrl = urls[0] || null;
  entry.localVideo = outputs[0]?.localVideo || null;
  // Auto-draft low-megapixel runs (once, at finish) — server-side so the sweep and
  // the client finalize path agree. A manual toggle can change it afterward.
  if (!entry.draft && computeAutoDraft(entry.input)) entry.draft = true;
  // Place the saved file(s) under draft/ or the project root to match the flag.
  moveHistoryVideo(entry, proj.slug);
  autoLinkSavedPrompt(entry);
}

// A run generated from a saved prompt (input.savedPrompt, set by the UI when that
// prompt was the active one) becomes the prompt's linked take once it has an output
// — so a failed or cancelled run never replaces a good thumbnail. Once per entry:
// a later re-download or a manual re-link elsewhere isn't undone.
function autoLinkSavedPrompt(entry) {
  const sp = entry.input?.savedPrompt;
  if (!sp?.id || entry.savedPromptLinked || !entry.localVideo) return;
  entry.savedPromptLinked = true;
  const proj = findProject(sp.projectId);
  if (!proj) return;
  try {
    linkPromptToHistory(proj, sp.id, entry.id);
  } catch (err) {
    console.error(
      `Couldn't link entry ${entry.id} to saved prompt ${sp.id}:`,
      err.message,
    );
  }
}

// Build a history entry object (output fields may be null for a pending entry).
// A card's references live in its own project's Gallery. One picked from another
// project's Gallery (the picker's project switch) is copied in, and the card points
// at the copy — same as when a card moves (gallery-refs.js).
function homeEntryRefs(entry, proj) {
  try {
    const images = readJson(IMAGES_FILE);
    if (rehomeEntryRefs(entry, proj, images, INPUT_DIR)) writeJson(IMAGES_FILE, images);
  } catch (err) {
    console.error("Failed to copy references into the project:", err);
  }
}

function makeHistoryEntry({
  id,
  taskId,
  projectId,
  input,
  resultUrl,
  localVideo,
  costCredits,
  refVideoSeconds,
  imageLocalIds,
  mediaLocalIds,
  status,
  runtimeMs,
  draft,
  hidden,
  favorite,
  continuation,
}) {
  return {
    id,
    createdAt: new Date().toISOString(),
    taskId: taskId || null,
    projectId,
    input: input || {},
    resultUrl: resultUrl || null,
    localVideo: localVideo || null,
    // All outputs of the run [{ resultUrl, localVideo }] — a batch yields several;
    // resultUrl/localVideo above mirror the first. Empty until the run finishes.
    outputs: resultUrl ? [{ resultUrl, localVideo: localVideo || null }] : [],
    costCredits: typeof costCredits === "number" ? costCredits : null,
    status: status || "done",
    // wall time from submit to finished output (ms); null until done
    runtimeMs: typeof runtimeMs === "number" ? runtimeMs : null,
    // user tags: hidden (excluded from the list + export by default), draft
    // (auto-set at creation for low-res video, then toggleable), favorite
    // (starred; its file lives under favorites/). image/video are derived from
    // the output, not stored.
    hidden: hidden === true,
    draft: draft === true,
    favorite: favorite === true,
    // total seconds of reference video inputs (video refs bill by combined duration)
    refVideoSeconds: typeof refVideoSeconds === "number" ? refVideoSeconds : 0,
    imageLocalIds: Array.isArray(imageLocalIds) ? imageLocalIds : [],
    // per-kind local ids: { image: [], video: [], audio: [] }
    mediaLocalIds:
      mediaLocalIds && typeof mediaLocalIds === "object" ? mediaLocalIds : null,
    // Links this run to the one it continues, for a workflow that declares the
    // continuation tokens: `from` is the opaque integer it was given to read, `slot`
    // the one it was given to write. null for every ordinary run — nothing else about
    // a normal generation changes shape.
    continuation:
      continuation && typeof continuation === "object" ? continuation : null,
  };
}

// --- save a finished generation to history (+ download the video) -------
app.post("/api/save", async (req, res) => {
  const {
    input,
    taskId,
    resultUrl,
    costCredits,
    imageLocalIds,
    mediaLocalIds,
    projectId,
    refVideoSeconds,
    startedAt,
  } = req.body || {};
  if (!resultUrl)
    return res.status(400).json({ code: 400, msg: "resultUrl is required" });

  const proj = resolveProject(projectId);
  const id = `${Date.now()}`;
  const localVideo = await downloadOutput(resultUrl, proj, id);
  // No pending entry existed, so runtime comes from the client's job start time.
  const runtimeMs =
    typeof startedAt === "number" ? Date.now() - startedAt : null;
  const entry = makeHistoryEntry({
    id,
    taskId,
    projectId: proj.id,
    input,
    resultUrl,
    localVideo,
    costCredits,
    refVideoSeconds,
    imageLocalIds,
    mediaLocalIds,
    runtimeMs,
    draft: computeAutoDraft(input),
  });
  homeEntryRefs(entry, proj);
  const entries = readJson(HISTORY_FILE);
  entries.unshift(entry);
  writeJson(HISTORY_FILE, entries);
  res.json({ code: 200, msg: "saved", data: entry });
});

// --- create a PENDING history entry at submit time (prompt saved immediately,
// before the generation succeeds, so a failed/stopped run doesn't lose it) ----
app.post("/api/history", (req, res) => {
  const {
    input,
    taskId,
    mediaLocalIds,
    projectId,
    refVideoSeconds,
    imageLocalIds,
  } = req.body || {};
  const proj = resolveProject(projectId);
  const entry = makeHistoryEntry({
    id: `${Date.now()}`,
    taskId,
    projectId: proj.id,
    input,
    mediaLocalIds,
    refVideoSeconds,
    imageLocalIds,
    status: "pending",
  });
  homeEntryRefs(entry, proj);
  const entries = readJson(HISTORY_FILE);
  entries.unshift(entry);
  writeJson(HISTORY_FILE, entries);
  res.json({ code: 200, msg: "created", data: entry });
});

// --- attach the finished output to a pending entry (downloads the file) -------
app.post("/api/history/:id/result", async (req, res) => {
  const { resultUrl, resultUrls, costCredits, runtimeMs } = req.body || {};
  const entries = readJson(HISTORY_FILE);
  const entry = entries.find((e) => e.id === req.params.id);
  if (!entry)
    return res.status(404).json({ code: 404, msg: "history entry not found" });

  // Idempotent: if the server-side sweep already finished this entry, don't
  // re-download or recompute the run-time.
  if (entry.status === "done" && entry.localVideo) {
    return res.json({ code: 200, msg: "already-done", data: entry });
  }

  // A ComfyUI batch can return several files; kie.ai always one.
  const urls = (
    resultUrls && resultUrls.length ? resultUrls
    : resultUrl ? [resultUrl]
    : []).filter(Boolean);
  try {
    if (urls.length) await attachOutputs(entry, urls); // also applies server-side auto-draft
  } catch (err) {
    console.error(`attachOutputs failed for entry ${entry.id}:`, err);
    return res
      .status(502)
      .json({
        code: 502,
        msg: `Failed to save the output: ${err.message || err}`,
      });
  }
  if (typeof costCredits === "number") entry.costCredits = costCredits;
  entry.status = "done";
  if (urls.length) applyAutoTags(entry);
  // A run whose prompt went through an enhancer: read the rewritten text back.
  if (entry.promptEchoNode && entry.taskId) {
    try {
      const hist = await comfyFetch(
        `${comfyInstance(entry.comfyInstanceId).url}/history/${encodeURIComponent(entry.taskId)}`,
      ).then((r) => r.json());
      const enhanced = comfyEnhancedPrompt(hist?.[entry.taskId], entry);
      if (typeof enhanced === "string") entry.enhancedPrompt = enhanced;
    } catch {
      // ComfyUI unreachable — the run is still saved, just without the rewrite
    }
  }
  // Prefer a caller-supplied run time (ComfyUI's real per-prompt execution time);
  // fall back to since-created for kie.ai jobs, which are submitted one at a time.
  entry.runtimeMs =
    typeof runtimeMs === "number" ? runtimeMs : (
      Date.now() - new Date(entry.createdAt).getTime()
    );
  // Re-read + merge just this entry: two runs finishing at nearly the same instant
  // (common now that the sweep, client, and other tabs can all finalize) each held a
  // full-array snapshot, so a plain writeJson(entries) would clobber the other's
  // result. Replacing only this entry in the latest file avoids that.
  saveHistoryEntry(entry, entries);
  res.json({ code: 200, msg: "updated", data: entry });
});

// Re-download an entry's output(s) from the stored source URL(s) — a manual recovery
// for a run whose local file failed to save or went missing. Re-runs the same
// download+place path the result endpoint and sweeps use. The source URLs are kie.ai
// temp links that eventually expire, so this can legitimately fail for old runs.
app.post("/api/history/:id/redownload", async (req, res) => {
  const entries = readJson(HISTORY_FILE);
  const entry = entries.find((e) => e.id === req.params.id);
  if (!entry)
    return res.status(404).json({ code: 404, msg: "history entry not found" });
  const urls = (
    Array.isArray(entry.outputs) && entry.outputs.length ?
      entry.outputs.map((o) => o.resultUrl)
    : [entry.resultUrl]).filter(Boolean);
  if (!urls.length) {
    return res
      .status(400)
      .json({
        code: 400,
        msg: "This entry has no source URL to re-download from.",
      });
  }
  // Videos the editor added to the card have no source link; keep them after the
  // re-downloaded ones.
  const edits = (entry.outputs || []).filter((o) => !o.resultUrl && o.localVideo);
  // An edit saved over a generated video is replaced by the fresh download.
  const replaced = (entry.outputs || [])
    .filter((o) => o.resultUrl && o.edited && o.localVideo?.startsWith("/output/"))
    .map((o) => o.localVideo);
  try {
    await attachOutputs(entry, urls);
    if (edits.length) entry.outputs = [...entry.outputs, ...edits];
    for (const url of replaced)
      if (!entry.outputs.some((o) => o.localVideo === url))
        fs.rmSync(path.join(OUTPUT_DIR, url.slice("/output/".length)), { force: true });
  } catch (err) {
    console.error(`redownload failed for entry ${entry.id}:`, err);
    return res
      .status(502)
      .json({ code: 502, msg: `Re-download failed: ${err.message || err}` });
  }
  if (!entry.localVideo) {
    return res
      .status(502)
      .json({
        code: 502,
        msg: "Re-download failed — the source link may have expired.",
      });
  }
  entry.status = "done";
  saveHistoryEntry(entry, entries);
  res.json({ code: 200, msg: "redownloaded", data: entry });
});

// Record the kie.ai taskId (plus the cost/timing baseline) on a pending entry as
// soon as the task is created. Without this the entry sits in history.json with a
// null taskId until it finishes, so the server-side sweep can't find it — and a run
// whose tab is closed before it completes would never be finalized. Guarded on
// `pending` so a late call can't disturb a finished entry.
app.post("/api/history/:id/task", (req, res) => {
  const { taskId, balanceBefore, startedAt } = req.body || {};
  if (!taskId)
    return res.status(400).json({ code: 400, msg: "taskId is required" });
  const entries = readJson(HISTORY_FILE);
  const entry = entries.find((e) => e.id === req.params.id);
  if (!entry)
    return res.status(404).json({ code: 404, msg: "history entry not found" });
  if (entry.status === "pending") {
    entry.taskId = taskId;
    if (typeof balanceBefore === "number") entry.balanceBefore = balanceBefore;
    if (typeof startedAt === "number") entry.startedAt = startedAt;
    writeJson(HISTORY_FILE, entries);
  }
  res.json({ code: 200, msg: "updated", data: entry });
});

// Mark a still-pending entry failed (definitive failure or user cancel). Guarded on
// `pending` so it never clobbers a finished entry (e.g. one the sweep completed).
app.post("/api/history/:id/fail", (req, res) => {
  const entries = readJson(HISTORY_FILE);
  const entry = entries.find((e) => e.id === req.params.id);
  if (!entry)
    return res.status(404).json({ code: 404, msg: "history entry not found" });
  if (entry.status === "pending") {
    entry.status = "failed";
    entry.error = String(req.body?.error || "Generation failed.");
    writeJson(HISTORY_FILE, entries);
  }
  res.json({ code: 200, msg: "ok", data: entry });
});

app.get("/api/history", (req, res) => {
  res.json({ code: 200, msg: "success", data: readJson(HISTORY_FILE) });
});

// Just the runs still pending — a small payload an open tab polls to reconcile:
// attach a live poller to a run started on another device, and notice a run the
// server-side sweep finished. Far cheaper than refetching the whole history.
app.get("/api/history/pending", (req, res) => {
  res.json({
    code: 200,
    msg: "success",
    data: readJson(HISTORY_FILE).filter((e) => e.status === "pending"),
  });
});

// --- reassign a history entry to another project (video file moves too) ---
app.put("/api/history/:id", (req, res) => {
  const { projectId } = req.body || {};
  const projects = ensureDefaultProject();
  const proj = projects.find((p) => p.id === projectId);
  if (!proj)
    return res.status(400).json({ code: 400, msg: "unknown projectId" });

  const entries = readJson(HISTORY_FILE);
  const entry = entries.find((e) => e.id === req.params.id);
  if (!entry)
    return res.status(404).json({ code: 404, msg: "history entry not found" });

  if ((entry.projectId || "default") !== proj.id) {
    try {
      moveHistoryVideo(entry, proj.slug);
    } catch (err) {
      console.error("Failed to move video:", err);
      return res
        .status(409)
        .json({
          code: 409,
          msg: "Failed to move the video file (is it playing?)",
        });
    }
    entry.projectId = proj.id;
    // Its reference media comes along (copied into this project's Gallery).
    const images = readJson(IMAGES_FILE);
    if (rehomeEntryRefs(entry, proj, images, INPUT_DIR)) writeJson(IMAGES_FILE, images);
    writeJson(HISTORY_FILE, entries);
  }
  res.json({ code: 200, msg: "updated", data: entry });
});

// Move many entries to one project at once: { ids: [...], projectId } — or
// { ids, newProject: "Folder/Sub/Name" } to make that project first. Each card's
// saved files move like a single reassign, and its reference media is copied over;
// one that can't move (a file in use) is reported in `failed` and left where it was.
app.post("/api/history/move", (req, res) => {
  const { ids, projectId, newProject } = req.body || {};
  if (!Array.isArray(ids) || !ids.length)
    return res.status(400).json({ code: 400, msg: "ids is required" });
  // newProject: a "Folder/Sub/Project" path to create (or reuse) and move into.
  const proj =
    typeof newProject === "string" && newProject.trim() ?
      createProjectAt(newProject)
    : ensureDefaultProject().find((p) => p.id === projectId);
  if (!proj)
    return res.status(400).json({ code: 400, msg: "unknown projectId" });

  const want = new Set(ids.map(String));
  const entries = readJson(HISTORY_FILE);
  const images = readJson(IMAGES_FILE);
  let moved = 0;
  let refsCopied = false;
  const failed = [];
  for (const entry of entries) {
    if (!want.has(entry.id) || (entry.projectId || "default") === proj.id) continue;
    try {
      moveHistoryVideo(entry, proj.slug);
      entry.projectId = proj.id;
      moved++;
    } catch (err) {
      console.error(`Failed to move ${entry.id}:`, err);
      failed.push(entry.id);
      continue;
    }
    // Its reference media comes along (copied into this project's Gallery).
    try {
      if (rehomeEntryRefs(entry, proj, images, INPUT_DIR)) refsCopied = true;
    } catch (err) {
      console.error(`Failed to copy references of ${entry.id}:`, err);
    }
  }
  if (refsCopied) writeJson(IMAGES_FILE, images);
  writeJson(HISTORY_FILE, entries);
  res.json({ code: 200, msg: "moved", data: { moved, failed, project: proj } });
});

// --- global app settings ---------------------------------------------------
// Shared by every browser that opens this server (settings/app.json):
//   autoDraftMaxMP — the auto-draft megapixel threshold
//   kieForm        — the kie.ai form's choices per model: { model: { field: value } }
//   prefs          — the UI's other remembered choices (active project, last model,
//                    prompt tab, active saved prompts, hidden History tags, preview
//                    method, carry lock): { key: string }
function plainObject(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}
function publicAppSettings(s) {
  return {
    autoDraftMaxMP: Number(s.autoDraftMaxMP) || 0,
    kieForm: plainObject(s.kieForm),
    prefs: plainObject(s.prefs),
  };
}
app.get("/api/settings", (req, res) => {
  res.json({ code: 200, msg: "success", data: publicAppSettings(readAppSettings()) });
});
// A PUT merges: only the models / prompts it names are replaced.
app.put("/api/settings", (req, res) => {
  const s = readAppSettings();
  if (req.body?.autoDraftMaxMP != null)
    s.autoDraftMaxMP = Math.max(0, Number(req.body.autoDraftMaxMP) || 0);
  const kieForm = plainObject(req.body?.kieForm);
  for (const [model, fields] of Object.entries(kieForm).slice(0, 50)) {
    s.kieForm = plainObject(s.kieForm);
    s.kieForm[String(model).slice(0, 100)] = Object.fromEntries(
      Object.entries(plainObject(fields))
        .slice(0, 20)
        .map(([k, v]) => [String(k).slice(0, 40), String(v ?? "").slice(0, 40)]),
    );
  }
  delete s.runSections; // the shot sections it chose between are gone
  delete s.groupRender; // so are the prompt groups that replaced them
  const prefs = plainObject(req.body?.prefs);
  for (const [k, v] of Object.entries(prefs).slice(0, 50)) {
    s.prefs = plainObject(s.prefs);
    const key = String(k).slice(0, 60);
    if (v === null) delete s.prefs[key];
    else s.prefs[key] = String(v).slice(0, 20000);
  }
  writeAppSettings(s);
  res.json({ code: 200, msg: "updated", data: publicAppSettings(s) });
});

// --- image/video generation settings ----------------------------------------
// The ComfyUI servers and the kie.ai key (settings/generation.json). The key itself
// never goes to the browser — only whether there is one, and where it comes from.
function publicGenSettings() {
  const s = readGenSettings();
  return {
    comfy: {
      activeId: s.comfy.activeId,
      instances: s.comfy.instances.map(({ auth, ...rest }) => ({
        ...rest,
        auth: { type: auth?.type || "none", username: auth?.username || "", hasSecret: !!auth?.secret },
      })),
    },
    kie: {
      hasKey: !!s.kieApiKey,
      viaLlm: !s.kieApiKey && !!llm.kieSourceKey(), // borrowed from a kie.ai LLM server
    },
    videoUpscalers: s.videoUpscalers,
  };
}
app.get("/api/generation/settings", (req, res) => {
  res.json({ code: 200, msg: "success", data: publicGenSettings() });
});
// A PUT merges: `comfy.instances` replaces the list, `comfy.activeId` picks one, and
// the key changes only when `kieApiKey` is sent non-empty (or `clearKieKey` is true).
// A server's token / password likewise: sent blank, the saved one stays.
function mergeComfyAuth(incoming, saved) {
  const type = incoming?.auth?.type;
  if (type !== "bearer" && type !== "basic") return undefined;
  const typed = String(incoming.auth.secret || "");
  const secret = typed || (saved?.auth?.type === type ? saved.auth.secret : "");
  return { type, username: incoming.auth.username || "", secret };
}
app.put("/api/generation/settings", (req, res) => {
  const cur = readGenSettings();
  const next = {
    kieApiKey: cur.kieApiKey,
    comfy: { ...cur.comfy },
    videoUpscalers: cur.videoUpscalers,
  };
  const b = req.body || {};
  if (b.videoUpscalers && typeof b.videoUpscalers === "object")
    next.videoUpscalers = b.videoUpscalers; // normalized on write
  if (Array.isArray(b.comfy?.instances)) {
    const bad = b.comfy.instances.find((i) => !cleanComfyUrl(i?.url));
    if (bad || !b.comfy.instances.length)
      return res.status(400).json({
        code: 400,
        msg: bad ? `"${bad.name || "ComfyUI"}" needs an address.` : "Keep at least one ComfyUI server.",
      });
    next.comfy.instances = b.comfy.instances.map((i) => ({
      ...i,
      auth: mergeComfyAuth(i, cur.comfy.instances.find((x) => x.id === i?.id)),
    }));
  }
  if (b.comfy?.activeId !== undefined) next.comfy.activeId = String(b.comfy.activeId);
  if (b.clearKieKey) next.kieApiKey = "";
  else if (typeof b.kieApiKey === "string" && b.kieApiKey.trim()) next.kieApiKey = b.kieApiKey.trim();
  try {
    writeGenSettings(next);
  } catch (err) {
    console.error("Failed to save generation settings:", err);
    return res.status(500).json({ code: 500, msg: "Failed to save settings" });
  }
  closeStaleComfySockets();
  res.json({ code: 200, msg: "saved", data: publicGenSettings() });
});
// The settings window's "Test": is there a ComfyUI at this address?
app.post("/api/generation/test-comfy", async (req, res) => {
  const url = cleanComfyUrl(req.body?.url);
  if (!url) return res.status(400).json({ code: 400, msg: "Enter an address first." });
  // The sign-in as it stands in the form — not saved yet, perhaps; a blank token or
  // password means the saved one.
  const auth = mergeComfyAuth(
    req.body,
    readGenSettings().comfy.instances.find((x) => x.id === req.body?.id),
  );
  const signedIn = !!auth?.secret || !!auth?.username;
  try {
    const r = await fetch(`${url}/system_stats`, {
      headers: comfyAuthHeaders({ auth }),
      signal: AbortSignal.timeout(8000),
    });
    const s = await r.json().catch(() => null);
    if (r.status === 401 || r.status === 403)
      return res.status(502).json({
        code: 502,
        msg:
          signedIn ?
            `${url} refused that sign-in (HTTP ${r.status}) — check the token or the username and password.`
          : `${url} asks for a sign-in (HTTP ${r.status}) — choose one under "Sign-in" and enter it.`,
      });
    if (!r.ok || !s?.system)
      return res.status(502).json({
        code: 502,
        msg: `Something answered at ${url}, but it isn't ComfyUI (HTTP ${r.status}).`,
      });
    const dev = (s.devices || []).find((d) => d.type !== "cpu") || (s.devices || [])[0];
    res.json({
      code: 200,
      msg: "success",
      data: {
        version: s.system.comfyui_version || "",
        device: String(dev?.name || "").replace(/^cuda:\d+\s*/i, "").replace(/\s*:\s*\w+$/, ""),
        vramGb: dev?.vram_total ? +(dev.vram_total / 1024 ** 3).toFixed(1) : null,
      },
    });
  } catch (err) {
    res.status(502).json({
      code: 502,
      msg: `Couldn't reach ComfyUI at ${url} (${err.cause?.code || err.name || err.message}) — is it running?`,
    });
  }
});

// --- toggle an entry's tags (hidden / draft / favorite) -------------------
app.post("/api/history/:id/tags", (req, res) => {
  const { hidden, draft, favorite, tag, on } = req.body || {};
  const entries = readJson(HISTORY_FILE);
  const entry = entries.find((e) => e.id === req.params.id);
  if (!entry)
    return res.status(404).json({ code: 404, msg: "history entry not found" });
  if (typeof hidden === "boolean") entry.hidden = hidden;
  // One of your own tags (see /api/tags), switched on or off on this card. They sit
  // in `tags` beside the workflow's auto-tags.
  const [name] = cleanTags([tag]);
  if (name && typeof on === "boolean") {
    const rest = (Array.isArray(entry.tags) ? entry.tags : []).filter(
      (t) => String(t).toLowerCase() !== name.toLowerCase(),
    );
    entry.tags = cleanTags(on ? [...rest, name] : rest);
    if (!entry.tags.length) delete entry.tags;
  }
  // draft and favorite both change where the file lives (see outputSubfolder), so
  // relocate whenever either flips.
  const relocates =
    (typeof draft === "boolean" && draft !== entry.draft) ||
    (typeof favorite === "boolean" && favorite !== entry.favorite);
  if (typeof draft === "boolean") entry.draft = draft;
  if (typeof favorite === "boolean") entry.favorite = favorite;
  if (relocates) {
    // Relocate the saved file(s) into / out of the project's subfolder.
    try {
      moveHistoryVideo(entry, resolveProject(entry.projectId).slug);
    } catch (err) {
      console.error("Failed to move output for tag toggle:", err);
      return res
        .status(409)
        .json({
          code: 409,
          msg: "Failed to move the output file (is it playing?)",
        });
    }
  }
  writeJson(HISTORY_FILE, entries);
  res.json({ code: 200, msg: "updated", data: entry });
});

// A card's note: one line of your own, up to 255 characters.
const HISTORY_NOTE_MAX = 255;
app.post("/api/history/:id/notes", (req, res) => {
  const entries = readJson(HISTORY_FILE);
  const entry = entries.find((e) => e.id === req.params.id);
  if (!entry)
    return res.status(404).json({ code: 404, msg: "history entry not found" });
  const notes = String(req.body?.notes ?? "")
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, HISTORY_NOTE_MAX);
  if (notes) entry.notes = notes;
  else delete entry.notes;
  saveHistoryEntry(entry, entries);
  res.json({ code: 200, msg: "updated", data: { id: entry.id, notes: entry.notes || "" } });
});

// --- your own History tags (per project, or global) --------------------------
// Tags you make up ("keeper", "client A", "needs redo"): each one shows as a switch on
// the History cards and as a Filter chip. A project keeps its own
// (<PROJECT_DATA_DIR>/<slug>/tags.json); ones marked global live in tags.json and show
// in every project. Entries: { id, name, createdAt }. Which cards carry a tag is on the
// cards themselves (`tags`, beside the workflow auto-tags), so removing a tag here
// takes it off the cards it covered too.
const TAGS_FILE = path.join(__dirname, "tags.json");
const RESERVED_TAGS = new Set(["video", "image", "draft", "favorite", "cancelled", "hidden"]);
function tagsFile(proj) {
  return proj ? path.join(PROJECT_DATA_DIR, proj.slug, "tags.json") : TAGS_FILE;
}
function readTagDefs(proj) {
  const list = readJson(tagsFile(proj));
  return Array.isArray(list) ? list : [];
}
function writeTagDefs(proj, list) {
  const file = tagsFile(proj);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJson(file, list);
}
function allTagDefs() {
  const projects = {};
  for (const proj of ensureDefaultProject()) {
    const list = readTagDefs(proj);
    if (list.length) projects[proj.id] = list;
  }
  return { global: readTagDefs(null), projects };
}
app.get("/api/tags", (req, res) => {
  res.json({ code: 200, msg: "success", data: allTagDefs() });
});
app.post("/api/tags", (req, res) => {
  const global = !!req.body?.global;
  const proj = global ? null : findProject(req.body?.projectId);
  if (!global && !proj)
    return res.status(400).json({ code: 400, msg: "unknown projectId" });
  const [name] = cleanTags([req.body?.name]);
  if (!name) return res.status(400).json({ code: 400, msg: "Give the tag a name." });
  const key = name.toLowerCase();
  if (RESERVED_TAGS.has(key))
    return res.status(400).json({ code: 400, msg: `"${name}" is one of the built-in tags.` });
  const list = readTagDefs(proj);
  const same = (t) => String(t.name).toLowerCase() === key;
  if (list.some(same) || (!global && readTagDefs(null).some(same)))
    return res.status(400).json({ code: 400, msg: `There's already a tag called "${name}".` });
  if (list.length >= 50)
    return res.status(400).json({ code: 400, msg: "That's the limit of 50 tags here." });
  list.push({ id: randomUUID(), name, createdAt: new Date().toISOString() });
  writeTagDefs(proj, list);
  res.json({ code: 200, msg: "created", data: allTagDefs() });
});
app.delete("/api/tags/:id", (req, res) => {
  const global = req.query.global === "1";
  const proj = global ? null : findProject(req.query.projectId);
  if (!global && !proj)
    return res.status(400).json({ code: 400, msg: "unknown projectId" });
  const list = readTagDefs(proj);
  const def = list.find((t) => t.id === req.params.id);
  if (!def) return res.status(404).json({ code: 404, msg: "tag not found" });
  writeTagDefs(proj, list.filter((t) => t !== def));
  // Off the cards it covered: this project's, or everyone's for a global tag — except
  // where a project has a tag of its own by that name.
  const key = String(def.name).toLowerCase();
  const keeps = new Set();
  if (global)
    for (const p of ensureDefaultProject())
      if (readTagDefs(p).some((t) => String(t.name).toLowerCase() === key)) keeps.add(p.id);
  const entries = readJson(HISTORY_FILE);
  let cleared = 0;
  for (const e of entries) {
    const pid = e.projectId || "default";
    if (global ? keeps.has(pid) : pid !== proj.id) continue;
    if (!Array.isArray(e.tags)) continue;
    const rest = e.tags.filter((t) => String(t).toLowerCase() !== key);
    if (rest.length === e.tags.length) continue;
    if (rest.length) e.tags = rest;
    else delete e.tags;
    cleared++;
  }
  if (cleared) writeJson(HISTORY_FILE, entries);
  res.json({ code: 200, msg: "deleted", data: { ...allTagDefs(), cleared } });
});

// --- ✨ Revise with AI: what was asked, and what came of it (per project) ------
// Each revision of a prompt box: the text before, the request, and — once a suggestion
// comes back — the text after and whether it was applied. Newest first, in
// <PROJECT_DATA_DIR>/<slug>/revisions.json. The browser writes it as a revision moves
// along (asked → suggested → applied / discarded / failed).
const REVISIONS_KEEP = 200;
const REVISION_TEXT_MAX = 60000;
const REVISION_STATES = new Set(["asked", "suggested", "applied", "discarded", "failed", "stopped"]);
function revisionsFile(proj) {
  return path.join(PROJECT_DATA_DIR, proj.slug, "revisions.json");
}
function readRevisions(proj) {
  const list = readJson(revisionsFile(proj));
  return Array.isArray(list) ? list : [];
}
function writeRevisions(proj, list) {
  const file = revisionsFile(proj);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJson(file, list.slice(0, REVISIONS_KEEP));
}
const revText = (v) => String(v ?? "").slice(0, REVISION_TEXT_MAX);
app.get("/api/llm/revisions", (req, res) => {
  const proj = findProject(req.query.projectId);
  if (!proj) return res.status(400).json({ code: 400, msg: "unknown projectId" });
  res.json({ code: 200, msg: "success", data: readRevisions(proj) });
});
app.post("/api/llm/revisions", (req, res) => {
  const proj = findProject(req.body?.projectId);
  if (!proj) return res.status(400).json({ code: 400, msg: "unknown projectId" });
  const b = req.body || {};
  const dur = Number(b.duration);
  const entry = {
    id: randomUUID(),
    at: new Date().toISOString(),
    status: "asked",
    before: revText(b.before),
    instruction: String(b.instruction ?? "").slice(0, 4000),
    guide: String(b.guide ?? "").slice(0, 40),
    duration: Number.isFinite(dur) && dur > 0 ? dur : null,
    model: String(b.model ?? "").slice(0, 300),
  };
  const list = readRevisions(proj);
  list.unshift(entry);
  writeRevisions(proj, list);
  res.json({ code: 200, msg: "created", data: entry });
});
app.put("/api/llm/revisions/:id", (req, res) => {
  const proj = findProject(req.body?.projectId);
  if (!proj) return res.status(400).json({ code: 400, msg: "unknown projectId" });
  const list = readRevisions(proj);
  const entry = list.find((r) => r.id === req.params.id);
  if (!entry) return res.status(404).json({ code: 404, msg: "revision not found" });
  const b = req.body || {};
  if (REVISION_STATES.has(b.status)) entry.status = b.status;
  if (b.after !== undefined) entry.after = revText(b.after);
  if (b.error !== undefined) entry.error = String(b.error ?? "").slice(0, 500);
  // The tokens the request used, as the LLM server counted them (llm.js addUsage).
  if (b.usage && typeof b.usage === "object") {
    const usage = {};
    for (const k of ["requests", "input", "output", "reasoning", "cached", "imageInput", "textChars", "images"]) {
      const n = Number(b.usage[k]);
      if (b.usage[k] != null && Number.isFinite(n) && n >= 0) usage[k] = Math.round(n);
    }
    if (usage.input != null || usage.output != null) entry.usage = usage;
  }
  entry.updatedAt = new Date().toISOString();
  writeRevisions(proj, list);
  res.json({ code: 200, msg: "updated", data: entry });
});
// One revision, or — with id "all" — the project's whole list.
app.delete("/api/llm/revisions/:id", (req, res) => {
  const proj = findProject(req.query.projectId);
  if (!proj) return res.status(400).json({ code: 400, msg: "unknown projectId" });
  const list = readRevisions(proj);
  writeRevisions(proj, req.params.id === "all" ? [] : list.filter((r) => r.id !== req.params.id));
  res.json({ code: 200, msg: "deleted", data: readRevisions(proj) });
});

// --- delete a history entry (and its saved output file) -------------------
// Best-effort removal of an entry's saved output files — every one of a batch or of
// the video editor's additions (input gallery media is shared, so it's left alone).
function deleteHistoryFiles(entry) {
  const files = new Set(
    [entry.localVideo, ...(entry.outputs || []).map((o) => o.localVideo)].filter((u) =>
      u?.startsWith("/output/"),
    ),
  );
  for (const url of files) {
    try {
      fs.unlinkSync(path.join(OUTPUT_DIR, url.slice("/output/".length)));
    } catch (err) {
      if (err.code !== "ENOENT")
        console.error("Failed to delete output file:", err.message);
    }
  }
}

app.delete("/api/history/:id", (req, res) => {
  const entries = readJson(HISTORY_FILE);
  const idx = entries.findIndex((e) => e.id === req.params.id);
  if (idx < 0)
    return res.status(404).json({ code: 404, msg: "history entry not found" });

  deleteHistoryFiles(entries[idx]);
  entries.splice(idx, 1);
  writeJson(HISTORY_FILE, entries);
  res.json({ code: 200, msg: "deleted" });
});

// Delete many at once (History's ☑ Select bar): one write, however many are picked.
app.post("/api/history/delete", (req, res) => {
  const { ids } = req.body || {};
  if (!Array.isArray(ids) || !ids.length)
    return res.status(400).json({ code: 400, msg: "ids is required" });
  const want = new Set(ids.map(String));
  const entries = readJson(HISTORY_FILE);
  const keep = entries.filter((e) => !want.has(e.id));
  for (const entry of entries) if (want.has(entry.id)) deleteHistoryFiles(entry);
  writeJson(HISTORY_FILE, keep);
  res.json({
    code: 200,
    msg: "deleted",
    data: { deleted: entries.length - keep.length },
  });
});

// extension → mime for adding a generated output into the gallery
const MIME_BY_EXT = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  webm: "video/webm",
};

// --- copy a generation's saved output into the gallery (same project) -----
// Body `{ index }` picks one of a multi-output card's files (default the first). An
// output already copied in (and still there) is returned as it is, not copied again.
app.post("/api/history/:id/to-gallery", (req, res) => {
  const entries = readJson(HISTORY_FILE);
  const entry = entries.find((e) => e.id === req.params.id);
  if (!entry)
    return res.status(404).json({ code: 404, msg: "history entry not found" });
  const index = Number.isInteger(req.body?.index) ? req.body.index : 0;
  const outUrl =
    entry.outputs?.length ? entry.outputs[index]?.localVideo
    : index === 0 ? entry.localVideo
    : null;
  if (!outUrl?.startsWith("/output/")) {
    return res
      .status(400)
      .json({ code: 400, msg: "no saved output file for this entry" });
  }
  const already = readJson(IMAGES_FILE).find(
    (i) =>
      i.fromOutput === outUrl &&
      fs.existsSync(path.join(INPUT_DIR, i.storedName || "")),
  );
  if (already) return res.json({ code: 200, msg: "already in gallery", image: already });

  const rel = outUrl.slice("/output/".length); // <slug>/<file>
  const src = path.join(OUTPUT_DIR, rel);
  if (!fs.existsSync(src)) {
    return res
      .status(404)
      .json({ code: 404, msg: "saved output file is missing on disk" });
  }

  const ext = (path.extname(src).slice(1) || "png").toLowerCase();
  const mime = MIME_BY_EXT[ext] || "image/png";
  const kind =
    mime.startsWith("video/") ? "video"
    : mime.startsWith("audio/") ? "audio"
    : "image";
  const proj = resolveProject(entry.projectId);
  const id = randomUUID();
  const storedName = `${proj.slug}/${id}.${ext}`;

  try {
    fs.mkdirSync(path.join(INPUT_DIR, proj.slug), { recursive: true });
    fs.copyFileSync(src, path.join(INPUT_DIR, storedName));
  } catch (err) {
    console.error("Failed to copy output into gallery:", err);
    return res.status(500).json({ code: 500, msg: "Failed to add to gallery" });
  }

  const galleryEntry = {
    id,
    kind,
    projectId: proj.id,
    storedName,
    name: `generated-${entry.id}${index > 0 ? `-${index + 1}` : ""}.${ext}`,
    mime,
    localUrl: `/input/${storedName}`,
    fromOutput: outUrl, // the History output it was copied from (see `already`)
    createdAt: new Date().toISOString(),
  };
  const images = readJson(IMAGES_FILE);
  images.unshift(galleryEntry);
  writeJson(IMAGES_FILE, images);

  res.json({ code: 200, msg: "added", image: galleryEntry });
});

// --- local LLM: vision prompt builder (see llm.js) -------------------------
// Free/total VRAM in MiB for the LLM's fit check: nvidia-smi, else ComfyUI's view.
async function gpuMemory() {
  const gpus = await nvidiaSmi();
  if (gpus) {
    const g = gpus[0];
    return { freeMiB: g.memTotal - g.memUsed, totalMiB: g.memTotal };
  }
  const url = gpuComfyUrl();
  const v = url ? await comfyVram(url) : null;
  return v ? { freeMiB: v.total - v.used, totalMiB: v.total } : null;
}

const llm = createLlm({
  settingsFile: path.join(path.dirname(APP_SETTINGS_FILE), "llm.json"),
  comfyUrl: gpuComfyUrl, // the ComfyUI sharing this PC's GPU, or null
  comfyFetch,
  inputDir: INPUT_DIR,
  imagesFile: IMAGES_FILE,
  readJson,
  findProject,
  readPrompts,
  writePrompts,
  sanitizePromptFields,
  withRefDetails,
  gpuMemory,
  ensureComfyWs: () => {
    const url = gpuComfyUrl();
    if (url) ensureComfyWs(comfyInstances().find((i) => i.url === url));
  },
  kieApiKey: () => readGenSettings().kieApiKey, // a kie.ai server with no key of its own uses it
  builderFile: (proj) =>
    path.join(PROJECT_DATA_DIR, proj.slug, "llm-builder.json"),
  chatsDir: path.join(path.dirname(APP_SETTINGS_FILE), "chats"),
});

const llmFail = (res, err, code = 400) =>
  res.status(code).json({ code, msg: err.message || String(err) });

app.get("/api/llm/settings", (req, res) => {
  res.json({ code: 200, msg: "success", data: llm.publicSettings() });
});
app.put("/api/llm/settings", (req, res) => {
  try {
    const s = llm.updateSettings(req.body || {});
    res.json({ code: 200, msg: "saved", data: llm.publicSettings(s) });
  } catch (err) {
    llmFail(res, err);
  }
});

// The models a source offers (also the settings' "Test" button). `source` may be an
// unsaved draft from the settings form; its key falls back to the saved one.
app.post("/api/llm/models", async (req, res) => {
  const { sourceId, source } = req.body || {};
  let src = llm.getSource(sourceId || source?.id);
  if (source) {
    src = {
      ...(src || {}),
      ...source,
      apiKey: source.apiKey?.trim() || (source.clearApiKey ? "" : src?.apiKey || ""),
    };
    src.baseUrl = String(src.baseUrl || "").trim().replace(/\/+$/, "");
    src.name ||= "LLM server";
  }
  if (!src) return llmFail(res, new Error("unknown source"));
  try {
    const [models, gpu] = await Promise.all([llm.listModels(src), gpuMemory()]);
    res.json({ code: 200, msg: "success", data: { models, gpu } });
  } catch (err) {
    llmFail(res, err, 502);
  }
});

app.get("/api/llm/status", async (req, res) => {
  res.json({
    code: 200,
    msg: "success",
    data: { ...llm.status(), gpu: await gpuMemory() },
  });
});

// The ✨ Build form as last left in this project, its recent builds' inputs, and the
// shot list being worked on. PUT saves `draft`, `shotList` (null clears it), or both.
app.get("/api/llm/builder", (req, res) => {
  try {
    res.json({ code: 200, msg: "success", data: llm.readBuilder(req.query.projectId) });
  } catch (err) {
    llmFail(res, err);
  }
});
app.put("/api/llm/builder", (req, res) => {
  try {
    const saved = llm.saveBuilder(req.body?.projectId, req.body || {});
    res.json({ code: 200, msg: "saved", data: saved });
  } catch (err) {
    llmFail(res, err);
  }
});

// ✏️ Revise one saved prompt as the editor has it. The result waits on the job
// (GET /api/llm/jobs/:id → data.result); nothing is saved until the user applies it.
app.post("/api/llm/revise", (req, res) => {
  try {
    res.json({ code: 200, msg: "queued", data: llm.startRevise(req.body || {}) });
  } catch (err) {
    llmFail(res, err);
  }
});

// ✨ Analyze: describe each subject's reference image(s). The results build up on the
// job (data.result.subjects) as each one is done; the editor fills them in.
app.post("/api/llm/analyze", (req, res) => {
  try {
    res.json({ code: 200, msg: "queued", data: llm.startAnalyze(req.body || {}) });
  } catch (err) {
    llmFail(res, err);
  }
});

// A build, step 1: the shot list alone. It lands in the project's builder data
// (GET /api/llm/builder → data.shotList) when the job is done.
app.post("/api/llm/shots", (req, res) => {
  try {
    res.json({ code: 200, msg: "queued", data: llm.startShots(req.body || {}) });
  } catch (err) {
    llmFail(res, err);
  }
});

// Step 2: the prompts around that shot list (`shots`, with the user's edits and
// breaks) — one saved prompt per run of shots between breaks.
app.post("/api/llm/build", (req, res) => {
  try {
    res.json({ code: 200, msg: "queued", data: llm.startBuild(req.body || {}) });
  } catch (err) {
    llmFail(res, err);
  }
});

// 💬 Chat with the LLM chosen in ⚙ LLM settings. Chats live on the server (so every
// device sees them); POST …/send adds the message and starts the reply, which is
// polled like any job (GET /api/llm/jobs/:id → data.partial while it streams).
app.get("/api/llm/chats", (req, res) => {
  res.json({ code: 200, msg: "success", data: llm.listChats() });
});
app.post("/api/llm/chats/send", (req, res) => {
  try {
    res.json({ code: 200, msg: "queued", data: llm.sendChat(req.body || {}) });
  } catch (err) {
    llmFail(res, err);
  }
});
app.get("/api/llm/chats/:id", (req, res) => {
  try {
    res.json({ code: 200, msg: "success", data: llm.getChat(req.params.id) });
  } catch (err) {
    llmFail(res, err, 404);
  }
});
app.put("/api/llm/chats/:id", (req, res) => {
  try {
    res.json({ code: 200, msg: "saved", data: llm.updateChat(req.params.id, req.body || {}) });
  } catch (err) {
    llmFail(res, err);
  }
});
app.delete("/api/llm/chats/:id", (req, res) => {
  try {
    llm.deleteChat(req.params.id);
    res.json({ code: 200, msg: "deleted" });
  } catch (err) {
    llmFail(res, err, 404);
  }
});
app.get("/api/llm/chats/:id/media/:file", (req, res) => {
  let file = null;
  try {
    file = llm.chatMediaFile(req.params.id, req.params.file);
  } catch {
    /* unknown chat */
  }
  if (!file) return res.status(404).end();
  res.sendFile(file, { maxAge: "30d", immutable: true });
});

app.get("/api/llm/jobs/:id", (req, res) => {
  const job = llm.getJob(req.params.id);
  if (!job) return res.status(404).json({ code: 404, msg: "no such build" });
  res.json({ code: 200, msg: "success", data: job });
});

app.post("/api/llm/jobs/:id/cancel", (req, res) => {
  const job = llm.cancelJob(req.params.id);
  if (!job) return res.status(404).json({ code: 404, msg: "no such build" });
  res.json({ code: 200, msg: "cancelled", data: job });
});

app.post("/api/llm/unload", async (req, res) => {
  try {
    // With a sourceId: that "CPU only" server's model. Without: the build's.
    const id = req.body?.sourceId;
    const did = await (id ? llm.unloadCpu(String(id)) : llm.unloadNow());
    res.json({ code: 200, msg: did ? "unloaded" : "nothing loaded", data: { unloaded: did } });
  } catch (err) {
    llmFail(res, err, 409);
  }
});

// IPv4 addresses of this machine on the local network (for the startup hint).
function lanUrls(port) {
  const urls = [];
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const i of ifaces || []) {
      if (i.family === "IPv4" && !i.internal)
        urls.push(`http://${i.address}:${port}`);
    }
  }
  return urls;
}

// Copy `src` into `dir` as <base>.<ext>, or <base>-2.<ext>, … — whichever name is
// free. COPYFILE_EXCL fails rather than replace a file, so nothing is written over.
function copyToFreeName(src, dir, base, ext) {
  fs.mkdirSync(dir, { recursive: true });
  for (let n = 1; ; n++) {
    const name = `${base}${n > 1 ? `-${n}` : ""}.${ext}`;
    try {
      fs.copyFileSync(src, path.join(dir, name), fs.constants.COPYFILE_EXCL);
      return name;
    } catch (err) {
      if (err.code !== "EEXIST" || n >= 10000) throw err;
    }
  }
}

const httpError = (status, msg) => Object.assign(new Error(msg), { status });

// The ✂ Video editor or the 🖼 Image editor saving an edit back to where it was opened
// from. `file` is the finished export; it is copied in under a new name. With
// `overwrite` the copy takes the old one's place and the old file is deleted;
// otherwise it is added — as one more output on the History card, or as a new Gallery
// item beside the original. `media` says what it is: { kind, ext, mime }.
const EDITED_VIDEO = { kind: "video", ext: "mp4", mime: "video/mp4" };
function saveEditedVideo(target, file, name) {
  return saveEditedMedia(target, file, name, EDITED_VIDEO);
}
function saveEditedMedia({ kind, id, index = 0, overwrite = false, projectId }, file, name, media) {
  const { ext, mime } = media;
  const what = media.kind; // "video" | "image", for messages
  // A new Gallery item in `projectId`, not tied to an existing one (the editor's
  // "Save to Gallery" for an edit that wasn't opened from the Gallery).
  if (kind === "gallery-new") {
    const proj = resolveProject(projectId);
    const newId = randomUUID();
    copyToFreeName(file, path.join(INPUT_DIR, proj.slug), newId, ext);
    const storedName = `${proj.slug}/${newId}.${ext}`;
    const base =
      String(name || what)
        .replace(/[\\/:*?"<>|\x00-\x1f]/g, "_")
        .replace(/\.[^.]+$/, "")
        .slice(0, 150) || what;
    const added = {
      id: newId,
      kind: what,
      projectId: proj.id,
      storedName,
      name: `${base}.${ext}`,
      mime,
      localUrl: `/input/${storedName}`,
      createdAt: new Date().toISOString(),
    };
    const images = readJson(IMAGES_FILE);
    images.unshift(added);
    writeJson(IMAGES_FILE, images);
    return { kind: "gallery", id: added.id, url: added.localUrl, name: added.name };
  }
  if (kind === "history") {
    const entries = readJson(HISTORY_FILE);
    const entry = entries.find((e) => e.id === id);
    if (!entry) throw httpError(404, "That History card no longer exists");
    const outs =
      entry.outputs?.length ? entry.outputs
      : entry.localVideo || entry.resultUrl ?
        [{ resultUrl: entry.resultUrl || null, localVideo: entry.localVideo || null }]
      : [];
    if (overwrite && !outs[index]) throw httpError(404, `That ${what} is no longer on the card`);
    const proj = resolveProject(entry.projectId);
    const sub = outputSubfolder(entry);
    const saved = copyToFreeName(file, path.join(OUTPUT_DIR, proj.slug + sub), `${entry.id}-edit`, ext);
    const url = `/output/${proj.slug}${sub}/${saved}`;
    let at = index;
    if (overwrite) {
      const old = outs[index].localVideo;
      // The source stays on the output as resultUrl, so ⟳ Refresh can still bring
      // a generated original back while its link lasts.
      outs[index] = { ...outs[index], localVideo: url, edited: true };
      if (old?.startsWith("/output/") && !outs.some((o) => o.localVideo === old))
        fs.rmSync(path.join(OUTPUT_DIR, old.slice("/output/".length)), { force: true });
    } else {
      outs.push({ resultUrl: null, localVideo: url, edited: true });
      at = outs.length - 1;
    }
    entry.outputs = outs;
    entry.localVideo = outs[0].localVideo;
    saveHistoryEntry(entry, entries);
    return { kind, id, index: at, url, name: saved, count: outs.length };
  }
  if (kind === "gallery") {
    const images = readJson(IMAGES_FILE);
    const item = images.find((i) => i.id === id);
    if (!item) throw httpError(404, `That Gallery ${what} no longer exists`);
    const proj = resolveProject(item.projectId);
    const newId = randomUUID();
    copyToFreeName(file, path.join(INPUT_DIR, proj.slug), newId, ext);
    const storedName = `${proj.slug}/${newId}.${ext}`;
    const base = String(item.name || what).replace(/\.[^.]+$/, "");
    if (overwrite) {
      // The entry keeps its id, so saved prompts using it now get the edit.
      const old = item.storedName;
      Object.assign(item, {
        storedName,
        localUrl: `/input/${storedName}`,
        mime,
        name: `${base}.${ext}`,
      });
      if (old && old !== storedName) fs.rmSync(path.join(INPUT_DIR, old), { force: true });
      writeJson(IMAGES_FILE, images);
      return { kind, id: item.id, url: item.localUrl, name: item.name };
    }
    const added = {
      id: newId,
      kind: what,
      projectId: proj.id,
      storedName,
      name: `${base}-edited.${ext}`,
      mime,
      localUrl: `/input/${storedName}`,
      createdAt: new Date().toISOString(),
    };
    images.unshift(added);
    writeJson(IMAGES_FILE, images);
    return { kind, id: added.id, url: added.localUrl, name: added.name };
  }
  throw httpError(400, "Unknown place to save to");
}

const videoEditor = registerVideoEditor(app, {
  outputDir: OUTPUT_DIR,
  inputDir: INPUT_DIR,
  resolveProject,
  projects: ensureDefaultProject,
  history: () => readJson(HISTORY_FILE),
  gallery: () => readJson(IMAGES_FILE),
  saveToCard: saveEditedVideo,
  editsFile: path.join(__dirname, "video-edits.json"),
});

registerImageEditor(app, {
  outputDir: OUTPUT_DIR,
  inputDir: INPUT_DIR,
  resolveProject,
  projects: ensureDefaultProject,
  history: () => readJson(HISTORY_FILE),
  gallery: () => readJson(IMAGES_FILE),
  saveToCard: saveEditedMedia,
});

// Personal additions from plugins/ (git-ignored) — see plugins.js.
await loadPlugins(
  app,
  {
    outputDir: OUTPUT_DIR,
    inputDir: INPUT_DIR,
    resolveProject,
    projects: ensureDefaultProject,
    history: () => readJson(HISTORY_FILE),
    gallery: () => readJson(IMAGES_FILE),
    videoEditor,
  },
  path.resolve(__dirname, (process.env.PLUGINS_DIR || "").trim() || "plugins"),
);

app.listen(PORT, HOST, () => {
  const loopback =
    HOST === "127.0.0.1" || HOST === "localhost" || HOST === "::1";
  console.log(
    `\n  GENie${APP_VERSION ? ` v${APP_VERSION}` : ""} running:  http://localhost:${PORT}`,
  );
  console.log(
    `  Password protection:   ${AUTH_ENABLED ? "ON" : "OFF (set APP_PASSWORD in .env to enable)"}`,
  );

  if (!loopback) {
    const urls = lanUrls(PORT);
    if (urls.length) {
      console.log(
        "\n  On your home network (other devices on the same Wi-Fi/LAN):",
      );
      for (const u of urls) console.log(`    ${u}`);
    }
    const noLogin =
      "\n  ⚠ LAN access is ON (HOST=" +
      HOST +
      "). There is no login: anyone on your network who\n" +
      "    opens this URL can use the app and spend your kie.ai credits. Consider\n" +
      "    setting APP_PASSWORD in .env. Only enable LAN access on a network you trust,\n" +
      "    and never port-forward it to the internet.\n" +
      "    (Windows may also prompt to allow Node through the firewall the first time.)";
    const withLogin =
      "\n  ⚠ LAN access is ON (HOST=" +
      HOST +
      "). The app is password-protected, but still: only enable\n" +
      "    LAN access on a network you trust, and never port-forward it to the internet.\n" +
      "    (Windows may also prompt to allow Node through the firewall the first time.)";
    console.log(AUTH_ENABLED ? withLogin : noLogin);
  }
  console.log("");
});
