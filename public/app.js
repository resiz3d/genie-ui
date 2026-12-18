const form = document.getElementById("genForm");
const submitBtn = document.getElementById("submitBtn");

// A second Generate bar right under the prompt, so a long form needn't be scrolled to
// its end to run: a live copy of the real one (Generate, ×count, preview mode, the
// estimate) and of the ComfyUI stats line. The real controls stay the only ones the
// code knows: the copy shows whatever they show, and what's done to the copy — a
// click, a new count, another preview mode — is done to them. syncPromptTabs keeps it
// at the bottom of whichever prompt field is on screen.
const quickGenerate = document.createElement("div");
quickGenerate.className = "quick-generate";
{
  const pairs = []; // [real, copy], walked in step when the copy is made
  const mirror = (real) => {
    const copy = real.cloneNode(true);
    const walk = (a, b) => {
      pairs.push([a, b]);
      if (b.id) b.removeAttribute("id"); // getElementById keeps finding the real one
      // Text-like elements are copied whole on each sync; recurse into the rest.
      if (a.matches("button, span, option")) return;
      [...a.children].forEach((child, i) => walk(child, b.children[i]));
    };
    walk(real, copy);
    return copy;
  };
  const realRow = submitBtn.closest(".submit-row");
  const realStats = document.getElementById("comfyStats");
  quickGenerate.append(mirror(realRow), mirror(realStats));

  const sync = () => {
    for (const [a, b] of pairs) {
      if (b.className !== a.className) b.className = a.className;
      b.title = a.title;
      if ("disabled" in a) b.disabled = a.disabled;
      if (a.matches("button, span") && b.innerHTML !== a.innerHTML) b.innerHTML = a.innerHTML;
      if (a.matches("input, select") && document.activeElement !== b) b.value = a.value;
    }
  };
  let queued = false;
  const later = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      sync();
    });
  };
  for (const real of [realRow, realStats]) {
    new MutationObserver(later).observe(real, {
      attributes: true,
      childList: true,
      characterData: true,
      subtree: true,
    });
    real.addEventListener("input", later);
    real.addEventListener("change", later);
  }

  for (const [a, b] of pairs) {
    if (a.matches("input, select"))
      for (const type of ["input", "change"])
        b.addEventListener(type, () => {
          a.value = b.value;
          a.dispatchEvent(new Event(type, { bubbles: true }));
        });
    if (a.matches("button")) {
      b.type = "button"; // the real Generate is the form's own submit button
      b.addEventListener("click", (e) => {
        e.preventDefault();
        a.click();
      });
    }
  }
  quickGenerate.sync = sync;
}

const errorEl = document.getElementById("error");

// Gallery
const galleryEl = document.getElementById("gallery");
const galleryCount = document.getElementById("galleryCount");
const galleryEmpty = document.getElementById("galleryEmpty");

// Credits + estimate
const creditsValue = document.getElementById("creditsValue");
const refreshCredits = document.getElementById("refreshCredits");
const estimateEl = document.getElementById("estimate");
const projectCreditsTotal = document.getElementById("projectCreditsTotal");
const projectCreditsBreakdown = document.getElementById(
  "projectCreditsBreakdown",
);

// History
const historyEl = document.getElementById("history");
const historyPager = document.getElementById("historyPager");
const historyEmpty = document.getElementById("historyEmpty");
const historyFilter = document.getElementById("historyFilter");

// Projects
const newProjectBtn = document.getElementById("newProject");
const renameProjectBtn = document.getElementById("renameProject");
const deleteProjectBtn = document.getElementById("deleteProject");

// --- shared settings ---
// Every remembered choice lives on the server (settings/app.json), shared by all the
// browsers that open it — phone and desktop pick up where the other left off. The
// page loads them as settings.js before this script; changes go back through
// /api/settings. A value an older version kept in this browser's localStorage is
// moved up the first time it's read.
const serverSettings = window.GENIE_SETTINGS || {};
const prefs = serverSettings.prefs || {}; // key → string
function getPref(key, fallback = null) {
  if (key in prefs) return prefs[key];
  let legacy = null;
  try {
    legacy = localStorage.getItem(key);
  } catch {
    /* storage blocked */
  }
  if (legacy == null) return fallback;
  setPref(key, legacy);
  return legacy;
}
function setPref(key, value) {
  prefs[key] = String(value);
  fetch("/api/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prefs: { [key]: String(value) } }),
  }).catch(() => {});
}

// ⚙ Settings › Display: History cards always laid out as on a phone — media on top,
// details below — however wide the window. A class on <html>, so it applies before
// the first card is drawn.
const HIST_STACKED_KEY = "genie_hist_stacked";
document.documentElement.classList.toggle("hist-stacked", getPref(HIST_STACKED_KEY) === "1");

// Where generations run (settings/generation.json, edited in ⚙ Settings): the ComfyUI
// servers, which of them is picked, and whether there's a kie.ai key.
let genSettings = serverSettings.generation || {
  comfy: { instances: [], activeId: null },
  kie: { hasKey: false },
};
const comfyInstanceId = () => genSettings.comfy.activeId || null;

const PROJECT_KEY = "seedance_project";
let projects = [];
let activeProjectId = getPref(PROJECT_KEY) || "default";

// History's tag filter chips: { tag: "in" | "out" } — "in" shows only cards with
// that tag, "out" hides them. Tags are "video"/"image"/"draft"/"favorite"/
// "cancelled" plus any workflow auto-tag. The auto-draft MP threshold is a server
// setting too (so the server-side sweep applies the same rule as the client).
// The old "Hide:" checkboxes (HIDE_TAGS_KEY, a list) carry over as "out" chips.
const HIST_TAG_FILTER_KEY = "genie_hist_tag_filter";
const HIDE_TAGS_KEY = "genie_hist_hide_tags";
let histTagFilter = (() => {
  try {
    const saved = getPref(HIST_TAG_FILTER_KEY);
    if (saved != null) return { ...JSON.parse(saved) };
    return Object.fromEntries(
      JSON.parse(getPref(HIDE_TAGS_KEY, "[]")).map((t) => [t, "out"]),
    );
  } catch {
    return {};
  }
})();
// History's minimum-megapixels filter: cards below it are hidden (0 = off).
const HIST_MIN_MP_KEY = "genie_hist_min_mp";
let histMinMp = Math.max(0, Number(getPref(HIST_MIN_MP_KEY, "0")) || 0);

// Live latent previews during a local ComfyUI run. "off" also skips opening the
// preview stream entirely.
const PREVIEW_KEY = "genie_preview_method";
let previewMethod = getPref(PREVIEW_KEY) || "auto";
// Animated preview for video runs: loop every nth preview frame (0 = first frame
// only, 1 = all of them) at previewFps. Both apply in this tab as they change, mid-run
// included; only whether a run is animated at all is fixed when it's queued.
// "All" is not every frame of the finished video: the sampler works on a
// time-compressed clip, about one frame per 4 of the video's (60 for a 240-frame
// video), and the rest only exist once it's decoded at the end.
const PREVIEW_EVERY_KEY = "genie_preview_every";
let previewEvery = Number(getPref(PREVIEW_EVERY_KEY)) || 0;
const PREVIEW_FPS_KEY = "genie_preview_fps";
let previewFps = Number(getPref(PREVIEW_FPS_KEY)) || 6;

const POLL_INTERVAL_MS = 5000;

// In-flight runs are tracked server-side: every run has a pending entry in
// history.json (the durable source of truth), and background sweeps in server.js
// finish it even if this tab is closed. The client just persists the kie.ai taskId
// onto that entry as soon as it's known (see persistEntryTask) so the sweep can poll
// it, and re-attaches a live status to any pending entry on load (see
// resumeFromHistory). No localStorage — a reload, or another device, picks the run
// back up from server history.

// Record the kie.ai taskId on the run's pending History entry the moment it's known,
// so the server-side sweep can finish the run even if this tab goes away first.
// (ComfyUI runs already store their taskId server-side at queue time.)
async function persistEntryTask(job) {
  if (!job.historyId || !job.taskId) return;
  try {
    await fetch(`/api/history/${job.historyId}/task`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        taskId: job.taskId,
        balanceBefore: job.balanceBefore,
        startedAt: job.startedAt,
      }),
    });
  } catch (err) {
    console.error("Failed to persist taskId:", err);
  }
}

let currentCredits = null;
let historyEntries = [];
const HISTORY_PAGE_SIZE = 20; // history cards per page
let historyPage = 1; // 1-based; clamped to the available page count on render
let galleryItems = [];

function show(el) {
  el.classList.remove("hidden");
}
function hide(el) {
  el.classList.add("hidden");
}

// --- lightbox (full-size media overlay) --------------------------------------
const lightbox = document.getElementById("lightbox");
const lightboxContent = document.getElementById("lightboxContent");
const lightboxPrev = document.getElementById("lightboxPrev");
const lightboxNext = document.getElementById("lightboxNext");

// When opened from History, holds the list being browsed + current position, so
// the ‹ › arrows (and ←/→ keys) can step through it. Null for single-item opens.
let lightboxNav = null;

function renderLightboxMedia(kind, src, name) {
  lightboxContent.innerHTML = "";
  let el;
  if (kind === "video") {
    el = document.createElement("video");
    el.src = src;
    el.controls = true;
    el.autoplay = true;
  } else if (kind === "audio") {
    el = document.createElement("audio");
    el.src = src;
    el.controls = true;
  } else {
    el = document.createElement("img");
    el.src = src;
    el.alt = name || "";
  }
  lightboxContent.appendChild(el);
}

function openLightbox(kind, src, name, nav = null) {
  lightboxNav = nav?.items?.length ? nav : null;
  renderLightboxMedia(kind, src, name);
  updateLightboxNav();
  show(lightbox);
}

// Show the arrows only while browsing a list, and hide each at its end.
function updateLightboxNav() {
  const active = !!lightboxNav;
  lightboxPrev.classList.toggle("hidden", !active || lightboxNav.index <= 0);
  lightboxNext.classList.toggle(
    "hidden",
    !active || lightboxNav.index >= lightboxNav.items.length - 1,
  );
}

function stepLightbox(delta) {
  if (!lightboxNav) return;
  const i = lightboxNav.index + delta;
  if (i < 0 || i >= lightboxNav.items.length) return;
  lightboxNav.index = i;
  const m = lightboxNav.items[i]; // {kind, src, name} — one output
  renderLightboxMedia(m.kind, m.src, m.name);
  updateLightboxNav();
}

function closeLightbox() {
  hide(lightbox);
  lightboxContent.innerHTML = ""; // drops the element so playback stops
  lightboxNav = null;
  updateLightboxNav();
}

lightbox.addEventListener("click", (e) => {
  // close on backdrop or the × — but not on the media itself
  if (e.target === lightbox || e.target.id === "lightboxClose") closeLightbox();
});
lightboxPrev.addEventListener("click", (e) => {
  e.stopPropagation();
  stepLightbox(-1);
});
lightboxNext.addEventListener("click", (e) => {
  e.stopPropagation();
  stepLightbox(1);
});
document.addEventListener("keydown", (e) => {
  if (lightbox.classList.contains("hidden")) return;
  if (e.key === "Escape") closeLightbox();
  else if (e.key === "ArrowLeft") stepLightbox(-1);
  else if (e.key === "ArrowRight") stepLightbox(1);
});

// Small corner button that opens a thumb's media full-size.
function makeZoomButton(kind, src, name) {
  const zoom = document.createElement("button");
  zoom.type = "button";
  zoom.className = "zoom";
  zoom.textContent = "⤢";
  zoom.title = "View full size";
  zoom.addEventListener("click", (e) => {
    e.stopPropagation();
    openLightbox(kind, src, name);
  });
  return zoom;
}

// Which project's Gallery the reference pickers ("Pick from gallery", the prompt
// editor's "＋ Add media") show: "" = the project you're working in, a project id,
// or "all". One choice shared by every picker; switching projects resets it. A card
// generated with media from another project gets its own copy (server-side).
let galleryPickScope = "";
document.addEventListener("projectchange", () => (galleryPickScope = ""));
function galleryPickShows(item, homeId = activeProjectId) {
  const scope = galleryPickScope || homeId;
  return scope === "all" || (item.projectId || "default") === scope;
}
// The picker's project dropdown. `homeId()` is the project the picker belongs to;
// call `.refresh()` before each render (the project list can change).
function makeGalleryScopeSelect(onChange, homeId = () => activeProjectId) {
  const sel = document.createElement("select");
  sel.className = "gallery-scope";
  sel.title = "Show another project's gallery (or all of them) — switches without leaving this project";
  sel.refresh = () => {
    const home = homeId();
    sel.innerHTML = "";
    sel.appendChild(new Option(`This project (${projectName(home)})`, ""));
    sel.appendChild(new Option("All projects", "all"));
    fillProjectOptions(sel, { exclude: home });
    if (galleryPickScope === home) galleryPickScope = "";
    if (![...sel.options].some((o) => o.value === galleryPickScope)) galleryPickScope = "";
    sel.value = galleryPickScope;
  };
  sel.addEventListener("change", () => {
    galleryPickScope = sel.value;
    document.dispatchEvent(new CustomEvent("gallerypickscope"));
  });
  // Every open picker follows (the choice is shared).
  document.addEventListener("gallerypickscope", () => {
    if (sel.closest("details")?.open) onChange();
  });
  return sel;
}
// A picker thumb's tooltip, naming the project when it isn't the picker's own.
function galleryPickTitle(item, action, homeId = activeProjectId) {
  const pid = item.projectId || "default";
  return `${item.name}${pid !== homeId ? ` (${projectName(pid)})` : ""} — ${action}`;
}

// Build a "managed" gallery thumbnail: the media preview plus the same view (⤢),
// move (⇄) and remove (×) controls the main gallery uses. Shared by the main
// gallery and the per-field pickers (kie.ai + ComfyUI) so every gallery view
// offers the same actions. `onPick(item)` runs on a body click (add-to-list or
// add-to-field, per caller); `refresh()` re-renders the caller's own view after a
// move/delete; `title` overrides the hover hint.
// Deleting a Gallery file is for good, and History cards that used it as a reference
// lose it — so say how many before asking.
function confirmGalleryDelete(item) {
  const uses = historyEntries.filter((e) => {
    const m = e.mediaLocalIds || { image: e.imageLocalIds || [] };
    return Object.values(m).some((ids) => Array.isArray(ids) && ids.includes(item.id));
  }).length;
  return confirm(
    `Delete "${item.name}" from the gallery?` +
      (uses ?
        `\n\n${uses} History card${uses === 1 ? " uses" : "s use"} it as a reference and will lose it.`
      : ""),
  );
}

function makeGalleryThumb(item, { onPick, refresh, title } = {}) {
  const kind = item.kind || "image"; // older entries predate the kind field
  const div = document.createElement("div");
  div.className = `thumb ready${kind === "audio" ? " audio-thumb" : ""}`;
  div.title = title || `${item.name} — click to add`;
  div.appendChild(
    makeThumbContent(kind, { thumb: item.localUrl, name: item.name }),
  );

  if (kind !== "image") {
    const badge = document.createElement("span");
    badge.className = "img-label kind-badge";
    badge.textContent = kind;
    div.appendChild(badge);
  }

  if (onPick) div.addEventListener("click", () => onPick(item));

  // After a move/delete: reload the shared gallery data, then re-render this
  // caller's own view (the main gallery re-renders via loadGallery itself).
  const afterChange = async () => {
    await loadGallery();
    refresh?.();
  };

  // move to another project (file physically moves)
  const mv = document.createElement("button");
  mv.type = "button";
  mv.className = "mv";
  mv.textContent = "⇄";
  mv.title = "Move to another project";
  mv.addEventListener("click", (e) => {
    e.stopPropagation();
    if (div.querySelector(".mv-select")) return;
    const sel = document.createElement("select");
    sel.className = "mv-select";
    const ph = new Option("Move to…", "", true, true);
    ph.disabled = true;
    sel.appendChild(ph);
    fillProjectOptions(sel, { exclude: item.projectId || "default" });
    sel.addEventListener("click", (ev) => ev.stopPropagation());
    sel.addEventListener("change", async () => {
      try {
        const res = await fetch(`/api/images/${item.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId: sel.value }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.msg || "Move failed");
        afterChange();
      } catch (err) {
        alert(err.message || String(err));
        sel.remove();
      }
    });
    sel.addEventListener("blur", () => sel.remove());
    div.appendChild(sel);
    sel.focus();
  });
  div.appendChild(mv);

  const del = document.createElement("button");
  del.type = "button";
  del.className = "del";
  del.textContent = "×";
  del.title = "Delete from gallery";
  del.addEventListener("click", async (e) => {
    e.stopPropagation();
    if (!confirmGalleryDelete(item)) return;
    try {
      await fetch(`/api/images/${item.id}`, { method: "DELETE" });
      afterChange();
    } catch (err) {
      console.error(err);
    }
  });
  div.appendChild(del);

  div.appendChild(makeZoomButton(kind, item.localUrl, item.name));
  return div;
}

// ===========================================================================
// Media lists (images / videos / audio) — one factory drives all three.
// Items: { uid, localId, remoteUrl, thumb, name, status }
//   localId   — id of a locally-saved file (hosted on kie.ai at generate time)
//   remoteUrl — a URL dropped directly (used as-is, no upload)
// Dropping a file only saves it locally; nothing goes to the kie.ai API
// until Generate is clicked.
// ===========================================================================

const REORDER_TYPE = "application/x-seedance-reorder";
let nextUid = 1;

const KIND_LABEL = { image: "Image", video: "Video", audio: "Audio" };

function fmtBytes(b) {
  if (b >= 1048576) return `${(b / 1048576).toFixed(b >= 10485760 ? 0 : 1)} MB`;
  return `${Math.max(1, Math.round(b / 1024))} KB`;
}

// `kind` is the list's DOM/id namespace (image/video/audio/firstFrame/lastFrame).
// opts.mediaType is the actual media family for rendering + file-type filtering
// (defaults to kind); opts.single caps the list at one item (first/last frame).
// opts.max caps a multi list at N items. opts.build creates the field DOM (with a
// per-field gallery picker) instead of binding to fixed ids in index.html — used
// by ComfyUI workflow controls, so they get the same reorder/zoom/gallery UI.
// opts.label / opts.labelSep set the numbered badge text (e.g. "Picture 1").
function makeMediaList(kind, opts = {}) {
  const mediaType = opts.mediaType || kind;
  const single = !!opts.single;
  const max = single ? 1 : opts.max || Infinity;
  const numLabel = opts.label || KIND_LABEL[mediaType];
  const numSep = opts.labelSep ?? "";

  // Per-file "use last N sec" rows, for video fields whose loader can skip frames.
  const tailGrid = opts.tail ? opts.tailGrid || null : null;
  let dropzone,
    thumbs,
    fileInput,
    clearBtn,
    galleryWrap,
    galleryThumbs,
    galleryEmptyEl,
    fieldEl,
    tailsEl;
  if (opts.build) {
    // Build the field ourselves (ComfyUI controls have no static markup).
    const noun = mediaType === "audio" ? "audio files" : `${mediaType}s`;
    fieldEl = document.createElement("div");
    fieldEl.className = "field";
    fieldEl.innerHTML =
      `<div class="field-head"><span>${escapeHtmlJs(opts.title || numLabel)} ` +
      `<span class="hint">${escapeHtmlJs(opts.hint || "")}</span></span>` +
      `<button type="button" class="link-btn hidden">Clear all</button></div>` +
      `<div class="dropzone"><div class="thumbs"></div>` +
      `<p class="dz-hint">Drop ${noun} here or <span class="browse">browse</span></p>` +
      `<input type="file" accept="${mediaType}/*" multiple hidden /></div>` +
      `<div class="media-tails"></div>` +
      `<details class="gallery-wrap comfy-gallery"><summary>Pick from gallery</summary>` +
      `<p class="dz-hint gallery-empty">No saved ${mediaType}s here yet.</p>` +
      `<div class="thumbs gallery"></div></details>`;
    dropzone = fieldEl.querySelector(".dropzone");
    tailsEl = fieldEl.querySelector(".media-tails");
    thumbs = fieldEl.querySelector(".dropzone .thumbs");
    fileInput = fieldEl.querySelector("input[type=file]");
    clearBtn = fieldEl.querySelector(".link-btn");
    galleryWrap = fieldEl.querySelector(".comfy-gallery");
    galleryThumbs = fieldEl.querySelector(".gallery");
    galleryEmptyEl = fieldEl.querySelector(".gallery-empty");
  } else {
    dropzone = document.getElementById(`dz-${kind}`);
    thumbs = document.getElementById(`thumbs-${kind}`);
    fileInput = document.getElementById(`file-${kind}`);
    clearBtn = document.getElementById(`clear-${kind}`);
    if (opts.tail) {
      // The kie.ai Reference videos list: its "use last N sec" rows go under the dropzone.
      tailsEl = document.createElement("div");
      tailsEl.className = "media-tails";
      dropzone.after(tailsEl);
    }
  }
  // "3 files · 1.4 MB total · largest 512 KB" under the dropzone.
  const sizeEl = document.createElement("p");
  sizeEl.className = "dz-hint ref-size hidden";
  (tailsEl || dropzone).after(sizeEl);
  const reorderType = `${REORDER_TYPE}-${kind}`; // reorder stays within one list
  const roomFor = (n = 1) => list.items.length + n <= max;

  const list = {
    kind,
    el: fieldEl, // set when opts.build
    items: [],

    render() {
      thumbs.innerHTML = "";
      let n = 0; // numbers only "ready" items, matching the URL order sent
      for (const item of list.items) {
        const div = document.createElement("div");
        div.className = `thumb ${item.status}${mediaType === "audio" ? " audio-thumb" : ""}`;
        div.title = item.name || item.remoteUrl || "";
        div.draggable = !single; // single-item frames don't reorder

        div.appendChild(makeThumbContent(mediaType, item));

        if (item.status === "ready" && !single) {
          n++;
          const label = document.createElement("span");
          label.className = "img-label";
          label.textContent = `${numLabel}${numSep}${n}`;
          div.appendChild(label);
        }

        const x = document.createElement("button");
        x.type = "button";
        x.className = "x";
        x.textContent = "×";
        x.title = "Remove";
        x.addEventListener("click", (e) => {
          e.stopPropagation();
          list.items = list.items.filter((i) => i.uid !== item.uid);
          list.render();
        });
        div.appendChild(x);

        const zoomSrc = item.thumb || item.remoteUrl;
        if (zoomSrc)
          div.appendChild(makeZoomButton(mediaType, zoomSrc, item.name));

        // drag-to-reorder within this list
        div.addEventListener("dragstart", (e) => {
          e.dataTransfer.setData(reorderType, String(item.uid));
          e.dataTransfer.effectAllowed = "move";
          div.classList.add("dragging");
        });
        div.addEventListener("dragend", () => {
          div.classList.remove("dragging");
          thumbs
            .querySelectorAll(".drop-target")
            .forEach((t) => t.classList.remove("drop-target"));
        });
        div.addEventListener("dragover", (e) => {
          if (![...e.dataTransfer.types].includes(reorderType)) return;
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = "move";
          div.classList.add("drop-target");
        });
        div.addEventListener("dragleave", () =>
          div.classList.remove("drop-target"),
        );
        div.addEventListener("drop", (e) => {
          if (![...e.dataTransfer.types].includes(reorderType)) return;
          e.preventDefault();
          e.stopPropagation();
          div.classList.remove("drop-target");
          list.reorder(Number(e.dataTransfer.getData(reorderType)), item.uid);
        });

        thumbs.appendChild(div);
      }
      clearBtn.classList.toggle("hidden", list.items.length === 0);
      list.renderSize();
      list.renderTails();
      updateEstimate();
      opts.onChange?.(); // reference labels depend on what's filled across all fields
    },

    // File count, total and largest size of the ready files. Local files' sizes come
    // from a HEAD request (once per item); a pasted URL's size isn't known.
    renderSize() {
      const ready = list.items.filter((i) => i.status === "ready");
      if (!ready.length) {
        sizeEl.classList.add("hidden");
        return;
      }
      for (const item of ready) {
        if (item.bytes !== undefined) continue;
        const src = item.localId || item.outputUrl ? item.thumb : null;
        if (!src || !src.startsWith("/")) {
          item.bytes = null;
          continue;
        }
        item.bytes = null; // asked once; null until it lands
        fetch(src, { method: "HEAD" })
          .then((r) => Number(r.headers.get("content-length")) || null)
          .catch(() => null)
          .then((b) => {
            item.bytes = b;
            if (b) list.renderSize();
          });
      }
      const known = ready.map((i) => i.bytes).filter((b) => b > 0);
      const total = known.reduce((a, b) => a + b, 0);
      const largest = known.length ? Math.max(...known) : 0;
      const unknown = ready.length - known.length;
      // kie.ai's image models take at most 10 MB per image (a per-file limit, not a total).
      const perFileMax =
        mediaType === "image" && typeof isSeedream === "function" && isSeedream() ? 10 * 1048576 : 0;
      const over = perFileMax && largest > perFileMax;
      const n = ready.length;
      sizeEl.textContent =
        `${n} file${n > 1 ? "s" : ""}` +
        (known.length ? ` · ${fmtBytes(total)} total` : "") +
        (known.length > 1 ? ` · largest ${fmtBytes(largest)}` : "") +
        (unknown && known.length ? ` (${unknown} URL${unknown > 1 ? "s" : ""} not counted)` : "") +
        (over ? " — over the 10 MB per-image limit" : "");
      sizeEl.classList.toggle("over-limit", !!over);
      sizeEl.title = perFileMax ? "Seedream takes at most 10 MB per image; there's no limit on the total." : "";
      sizeEl.classList.remove("hidden");
    },

    // One tail row per ready file, numbered like its thumbnail. Lengths are probed
    // lazily (server-side ffprobe) and re-rendered when they arrive.
    renderTails() {
      if (!tailsEl) return;
      const ready = list.items.filter((i) => i.status === "ready");
      tailsEl.innerHTML = "";
      if (!opts.tail || !ready.length) return;
      ready.forEach((item, i) => {
        if (!item.localId) return; // a hosted URL can't be trimmed (numbering still counts it)
        if (item.probe === undefined) {
          item.probe = null; // probe once per file; null until it lands
          probeGalleryVideo(item.localId).then((p) => {
            item.probe = p;
            list.renderTails();
          });
        }
        tailsEl.appendChild(
          makeTailRow({
            label: `${numLabel}${numSep}${i + 1}`,
            seconds: item.tailSec || 0,
            probe: item.probe || null,
            grid: tailGrid,
            onInput: (v) => {
              item.tailSec = v;
              opts.onTail?.(); // e.g. the kie.ai cost estimate and length checks
            },
          }),
        );
      });
    },

    // Per-file tails for the ready files, in slot order: [{seconds, id}].
    tails() {
      return list.items
        .filter((i) => i.status === "ready")
        .map((i) => ({ seconds: i.tailSec || 0, id: i.localId || null }));
    },

    reorder(fromUid, toUid) {
      if (fromUid === toUid) return;
      const from = list.items.findIndex((i) => i.uid === fromUid);
      const to = list.items.findIndex((i) => i.uid === toUid);
      if (from < 0 || to < 0) return;
      const [moved] = list.items.splice(from, 1);
      list.items.splice(to, 0, moved);
      list.render();
    },

    addUrl(url) {
      if (!url) return;
      if (single) list.items = [];
      else if (!roomFor()) return;
      const entry = {
        uid: nextUid++,
        localId: null,
        remoteUrl: url,
        thumb: url,
        name: url,
        status: "ready",
      };
      list.items.push(entry);
      list.render();
      if (mediaType === "video" || mediaType === "audio")
        probeRefMedia(entry, url);
    },

    // Read a local file, show a thumbnail, and save it locally only.
    addFile(file) {
      if (single) list.items = [];
      else if (!roomFor()) return;
      const reader = new FileReader();
      reader.onload = async () => {
        const entry = {
          uid: nextUid++,
          localId: null,
          remoteUrl: null,
          thumb: reader.result,
          name: file.name,
          bytes: file.size || undefined,
          status: "saving",
        };
        list.items.push(entry);
        list.render();

        try {
          const res = await fetch("/api/upload", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              base64Data: reader.result,
              fileName: file.name,
              projectId: activeProjectId,
            }),
          });
          const data = await res.json();
          if (!res.ok || !data.image?.id)
            throw new Error(data.msg || "Save failed");
          entry.localId = data.image.id;
          entry.thumb = data.image.localUrl || entry.thumb;
          entry.status = "ready";
          if (mediaType === "video" || mediaType === "audio")
            probeRefMedia(entry, entry.thumb, file.size);
          loadGallery();
        } catch (err) {
          console.error(err);
          entry.status = "error";
        }
        list.render();
      };
      reader.readAsDataURL(file);
    },

    addFromGallery(item) {
      if (single) list.items = [];
      else if (!roomFor()) return;
      const entry = {
        uid: nextUid++,
        localId: item.id,
        remoteUrl: null,
        thumb: item.localUrl,
        name: item.name,
        status: "ready",
        tailSec: Number(item.tail) || 0, // remembered per-file reference tail, if any
      };
      list.items.push(entry);
      list.render();
      if (mediaType === "video" || mediaType === "audio")
        probeRefMedia(entry, item.localUrl);
    },

    // A History card's saved output (`/output/…`), used where it is — no gallery copy.
    // Hosted on kie.ai / uploaded to ComfyUI from that file at generate time.
    addOutput({ url, name }) {
      if (!url) return false;
      if (list.items.some((i) => i.outputUrl === url)) return true; // already here
      if (single) list.items = [];
      else if (!roomFor()) return false;
      list.items.push({
        uid: nextUid++,
        localId: null,
        remoteUrl: null,
        outputUrl: url,
        thumb: url,
        name: name || urlBasename(url),
        status: "ready",
      });
      list.render();
      return true;
    },

    addFiles(fileList) {
      let files = single ? [...fileList].slice(0, 1) : [...fileList];
      if (Number.isFinite(max))
        files = files.slice(0, Math.max(0, max - list.items.length));
      for (const file of files) {
        if (file.type.startsWith(`${mediaType}/`)) list.addFile(file);
      }
    },

    // Host any local items on kie.ai now, returning the ordered URL list.
    // `ready` is the items to upload — the caller's click-time snapshot, by default
    // whatever is ready now.
    async resolve(ready = list.items.filter((i) => i.status === "ready")) {
      // Sequential on purpose: parallel uploads saturate the (usually much
      // smaller) upstream link and stall everything else on the connection.
      const urls = [];
      for (const item of ready) {
        if (item.remoteUrl) {
          urls.push(item.remoteUrl);
          continue;
        }
        if (item.outputUrl) {
          const res = await fetch("/api/reupload", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ outputUrl: item.outputUrl }),
          });
          const data = await res.json();
          if (!res.ok || !data.hostedUrl)
            throw new Error(`${item.name || kind}: ${data.msg || "upload failed"}`);
          urls.push(data.hostedUrl);
          continue;
        }
        if (!item.localId)
          throw new Error(`${item.name || kind}: missing source`);
        const res = await fetch("/api/reupload", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // A video with "use last N sec" is trimmed on the server before hosting.
          body: JSON.stringify({
            id: item.localId,
            ...(opts.tail && item.tailSec > 0 ? { tailSec: item.tailSec } : {}),
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.hostedUrl)
          throw new Error(`${item.name || kind}: ${data.msg || "upload failed"}`);
        urls.push(data.hostedUrl);
      }
      return urls;
    },

    localIds() {
      return list.items
        .filter((i) => i.status === "ready" && i.localId)
        .map((i) => i.localId);
    },

    clear() {
      list.items = [];
      list.render();
    },
  };

  // --- dropzone interactions ---
  dropzone.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    list.addFiles(fileInput.files);
    fileInput.value = "";
  });

  ["dragenter", "dragover"].forEach((evt) =>
    dropzone.addEventListener(evt, (e) => {
      if ([...e.dataTransfer.types].includes(reorderType)) return; // internal reorder, not a file drop
      e.preventDefault();
      dropzone.classList.add("dragover");
    }),
  );
  ["dragleave", "drop"].forEach((evt) =>
    dropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      if (evt === "dragleave" && dropzone.contains(e.relatedTarget)) return;
      dropzone.classList.remove("dragover");
    }),
  );
  dropzone.addEventListener("drop", (e) => {
    if ([...e.dataTransfer.types].includes(reorderType)) return;
    if (e.dataTransfer.files?.length) {
      list.addFiles(e.dataTransfer.files);
      return;
    }
    if (opts.localOnly) return; // ComfyUI needs a real file, not a hosted URL
    const url =
      e.dataTransfer.getData("text/uri-list") ||
      e.dataTransfer.getData("text/plain");
    if (url && /^https?:\/\//i.test(url.trim())) list.addUrl(url.trim());
  });

  clearBtn.addEventListener("click", () => list.clear());

  // Per-field gallery picker (built lists only): reuse this project's saved media.
  if (galleryWrap) {
    const scopeSel = makeGalleryScopeSelect(() => renderPicker());
    galleryEmptyEl.before(scopeSel);
    const renderPicker = () => {
      scopeSel.refresh();
      galleryThumbs.innerHTML = "";
      const gitems = galleryItems.filter(
        (i) => (i.kind || "image") === mediaType && galleryPickShows(i),
      );
      galleryEmptyEl.classList.toggle("hidden", gitems.length > 0);
      for (const item of gitems) {
        galleryThumbs.appendChild(
          makeGalleryThumb(item, {
            title: galleryPickTitle(item, "click to use"),
            onPick: (it) => list.addFromGallery(it),
            refresh: renderPicker,
          }),
        );
      }
    };
    galleryWrap.addEventListener("toggle", () => {
      if (galleryWrap.open) renderPicker();
    });
  }

  return list;
}

// Read a media file's duration (seconds) and, for video, its frame size from its
// metadata; nulls where unreadable.
function probeMedia(src) {
  return new Promise((resolve) => {
    const v = document.createElement("video");
    v.preload = "metadata";
    v.onloadedmetadata = () =>
      resolve({
        duration: Number.isFinite(v.duration) ? v.duration : null,
        width: v.videoWidth || null,
        height: v.videoHeight || null,
      });
    v.onerror = () => resolve({ duration: null, width: null, height: null });
    v.src = src;
  });
}

// A file's size in bytes from a HEAD request (null when the server won't say, e.g.
// a cross-origin URL).
async function probeBytes(src) {
  try {
    const res = await fetch(src, { method: "HEAD" });
    const n = Number(res.headers.get("content-length"));
    return res.ok && n > 0 ? n : null;
  } catch {
    return null;
  }
}

// Fill a reference video/audio entry's durationSec, width/height and bytes (for the
// per-file limit checks), then refresh the estimate. Returns the promise, which is
// also kept on the entry so a submit can wait for it.
function probeRefMedia(entry, src, knownBytes = null) {
  entry.probed = Promise.all([
    probeMedia(src),
    knownBytes ?? probeBytes(src),
  ]).then(([m, bytes]) => {
    entry.durationSec = m.duration;
    entry.width = m.width;
    entry.height = m.height;
    entry.bytes = bytes;
    updateEstimate();
  });
  return entry.probed;
}

// Total seconds of ready reference videos (video refs bill by combined
// input + output duration, per seedance2.ai — unconfirmed by kie.ai docs).
function refVideoSeconds() {
  return lists.video.items
    .filter((i) => i.status === "ready")
    .reduce((sum, i) => sum + (sentSeconds(i) || 0), 0);
}

// How long a reference clip is as sent: its "use last N sec" trim when that's
// shorter than the clip, else the whole clip (null while its length is unknown).
function sentSeconds(i) {
  const d = i.durationSec;
  if (!(i.tailSec > 0) || !i.localId) return d ?? null;
  return d > 0 ? Math.min(d, i.tailSec) : i.tailSec;
}

// Build the preview element for a thumb by kind.
function makeThumbContent(kind, item) {
  const src = item.thumb || item.remoteUrl || (item.localUrl ?? "");
  if (kind === "video") {
    const v = document.createElement("video");
    v.src = src;
    v.muted = true;
    v.preload = "metadata";
    v.draggable = false;
    return v;
  }
  if (kind === "audio") {
    const wrap = document.createElement("div");
    wrap.className = "audio-tile";
    wrap.draggable = false;
    const icon = document.createElement("span");
    icon.className = "audio-icon";
    icon.textContent = "♪";
    const name = document.createElement("span");
    name.className = "audio-name";
    name.textContent = item.name || "audio";
    wrap.append(icon, name);
    return wrap;
  }
  const el = document.createElement("img");
  el.src = src;
  el.draggable = false;
  return el;
}

const lists = {
  image: makeMediaList("image"),
  // Reference videos can be trimmed to their last N seconds (cut on the server
  // before they're hosted on kie.ai).
  video: makeMediaList("video", { tail: true, onTail: () => updateEstimate() }),
  audio: makeMediaList("audio"),
  // Seedance 2.5 start/end keyframes — single image each, rendered like images.
  firstFrame: makeMediaList("firstFrame", { mediaType: "image", single: true }),
  lastFrame: makeMediaList("lastFrame", { mediaType: "image", single: true }),
};
const allItems = () => Object.values(lists).flatMap((l) => l.items);

// --- projects ----------------------------------------------------------------
function projectName(id) {
  return projects.find((p) => p.id === id)?.name || "Default";
}

async function loadProjects() {
  try {
    const [res, fres] = await Promise.all([
      fetch("/api/projects"),
      fetch("/api/project-folders"),
    ]);
    projects = (await res.json()).data || [];
    projectFolders = (await fres.json().catch(() => ({}))).data || [];
  } catch (err) {
    console.error("Failed to load projects:", err);
    projects = [{ id: "default", name: "Default" }];
  }
  // Alphabetical (case-insensitive) everywhere the list is shown — the project pill,
  // the history filter, and the "move to project" dropdown all iterate `projects`.
  // Default stays pinned first as the system catch-all.
  projects.sort((a, b) => {
    if (a.id === "default") return -1;
    if (b.id === "default") return 1;
    return (a.name || "").localeCompare(b.name || "", undefined, {
      sensitivity: "base",
    });
  });
  if (!projects.some((p) => p.id === activeProjectId))
    activeProjectId = "default";
  renderProjectControls();
  loadSavedPrompts(); // project names in the cards (and a vanished active project) changed
  loadVariables();
}

// --- project folders: a tree (parentId) that the project list is filed into -----
let projectFolders = [];
const FOLDERS_OPEN_KEY = "genie_project_folders_open";
const openFolders = new Set(
  (() => {
    try {
      return JSON.parse(getPref(FOLDERS_OPEN_KEY, "[]"));
    } catch {
      return [];
    }
  })(),
);
const byName = (a, b) =>
  (a.name || "").localeCompare(b.name || "", undefined, { sensitivity: "base" });
const folderById = (id) => projectFolders.find((f) => f.id === id);
// A project's folder, or null when it's at the top level (or its folder is gone).
const projectFolderId = (p) => (folderById(p.folderId) ? p.folderId : null);
const childFolders = (parentId) =>
  projectFolders.filter((f) => (f.parentId || null) === parentId).sort(byName);
const folderProjects = (folderId) =>
  projects.filter((p) => projectFolderId(p) === folderId); // already sorted
// Folder names from the top down to (and including) folderId.
function folderPath(folderId) {
  const names = [];
  for (let f = folderById(folderId); f; f = folderById(f.parentId))
    names.unshift(f.name);
  return names;
}
function rememberOpenFolders() {
  setPref(FOLDERS_OPEN_KEY, JSON.stringify([...openFolders]));
}

// Fill a <select> with projects, top-level ones first, then one <optgroup> per
// folder (labelled with its full path) — a long list stays scannable.
function fillProjectOptions(sel, { exclude, label = (p) => p.name } = {}) {
  const add = (parent, list) => {
    for (const p of list)
      if (p.id !== exclude) parent.appendChild(new Option(label(p), p.id));
  };
  add(sel, folderProjects(null));
  const walk = (parentId) => {
    for (const f of childFolders(parentId)) {
      const list = folderProjects(f.id).filter((p) => p.id !== exclude);
      if (list.length) {
        const g = document.createElement("optgroup");
        g.label = folderPath(f.id).join(" / ");
        add(g, list);
        sel.appendChild(g);
      }
      walk(f.id);
    }
  };
  walk(null);
}

const projectPickerBtn = document.getElementById("projectPickerBtn");
function renderProjectControls() {
  const active = projects.find((p) => p.id === activeProjectId);
  const path = folderPath(active && projectFolderId(active));
  document.getElementById("projectPickerPath").textContent =
    path.length ? `${path.join(" › ")} › ` : "";
  document.getElementById("projectPickerName").textContent =
    active?.name || "Default";
  projectPickerBtn.title = `Active project: ${[...path, active?.name || "Default"].join(" › ")} — click to browse`;

  // history filter: All + each project; keep the current choice if still valid
  const prev = historyFilter.value || activeProjectId;
  historyFilter.innerHTML = "";
  historyFilter.appendChild(new Option("All projects", "all"));
  fillProjectOptions(historyFilter);
  historyFilter.value =
    [...historyFilter.options].some((o) => o.value === prev) ? prev : (
      activeProjectId
    );

  renderGallery(galleryItems);
  renderHistory(historyEntries);
  if (!projectBrowser.classList.contains("hidden")) renderProjectBrowser();
}

// Switch projects. Other modules follow via the "projectchange" event on document.
function setActiveProject(id) {
  const changed = id !== activeProjectId;
  activeProjectId = id;
  setPref(PROJECT_KEY, id);
  historyFilter.value = id;
  historyPage = 1; // changing the filtered set starts back at the first page
  renderProjectControls();
  loadSavedPrompts();
  loadVariables();
  if (changed) document.dispatchEvent(new CustomEvent("projectchange"));
}

// --- project browser: folders and sub-folders of projects -----------------------
const projectBrowser = document.getElementById("projectBrowser");
const pbTree = document.getElementById("pbTree");
const pbSearch = document.getElementById("pbSearch");
let pbMenuFor = null; // "f:<id>" / "p:<id>" — the row whose actions are showing

async function projectApi(url, method, body) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.msg || "Request failed");
  return data.data;
}
// Run an action; report a failure and refresh the list either way.
async function pbDo(fn) {
  pbMenuFor = null;
  let out;
  try {
    out = await fn();
  } catch (err) {
    alert(err.message || String(err));
  }
  await loadProjects();
  return out;
}
function openFolder(id) {
  if (!id || openFolders.has(id)) return;
  openFolders.add(id);
  rememberOpenFolders();
}

// Opened with `pick`, the window chooses a destination instead of switching
// projects: a project's click (or one made with ＋ Project) is handed to pick(id).
let pbPick = null;
const PB_TIP = document.getElementById("pbTip").textContent;
function openProjectBrowser(pick, title) {
  pbPick = typeof pick === "function" ? pick : null;
  projectBrowser.classList.toggle("pb-picking", !!pbPick);
  document.getElementById("pbHeading").textContent = pbPick ? title : "Projects";
  document.getElementById("pbTip").textContent = pbPick ?
      "Pick a project — or make one with ＋ Project (a / makes folders)"
    : PB_TIP;
  // Show the active project: open every folder above it.
  const active = projects.find((p) => p.id === activeProjectId);
  for (let f = folderById(active && projectFolderId(active)); f; f = folderById(f.parentId))
    openFolder(f.id);
  pbSearch.value = "";
  pbMenuFor = null;
  show(projectBrowser);
  renderProjectBrowser();
  pbTree.querySelector(".pb-row.active")?.scrollIntoView({ block: "nearest" });
  if (matchMedia("(hover: hover)").matches) pbSearch.focus();
}
function closeProjectBrowser() {
  hide(projectBrowser);
  pbPick = null;
  endPbCreate();
}

// New project form, at the top of the window: a name, and where it goes — picked by
// tapping a folder in the tree below (or ⌂ Top level). ＋ Folder makes a sub-folder
// of that choice and picks it. Made while picking a destination, the new project is
// the destination (its cards move in); otherwise it becomes the active project.
const pbCreate = document.getElementById("pbCreate");
const pbCreateName = document.getElementById("pbCreateName");
let pbCreating = false;
let pbCreateFolder = null; // where the new project goes (null = top level)
// n: how many cards a picker will move into it (default: the History selection).
function startPbCreate(folderId = null, n = histSelected.size) {
  if (projectBrowser.classList.contains("hidden")) openProjectBrowser();
  pbCreating = true;
  pbCreateFolder = folderById(folderId) ? folderId : null;
  for (let f = folderById(pbCreateFolder); f; f = folderById(f.parentId)) openFolder(f.id);
  pbCreateName.value = "";
  pbSearch.value = "";
  pbMenuFor = null;
  document.getElementById("pbCreateGo").textContent =
    pbPick ? `Create & move ${n} card${n === 1 ? "" : "s"}` : "Create";
  projectBrowser.classList.add("pb-creating");
  show(pbCreate);
  renderProjectBrowser();
  pbTree.querySelector(".pb-target")?.scrollIntoView({ block: "nearest" });
  pbCreateName.focus();
}
function endPbCreate() {
  pbCreating = false;
  projectBrowser.classList.remove("pb-creating");
  hide(pbCreate);
}
function pbSetCreateFolder(folderId) {
  pbCreateFolder = folderId;
  renderProjectBrowser();
}
// "Goes in …": the chosen folder, plus any folders a / in the name will add.
function renderPbCreateWhere() {
  const extra = pbCreateName.value.split("/").map((x) => x.trim()).filter(Boolean);
  extra.pop();
  const path = [...folderPath(pbCreateFolder), ...extra];
  document.getElementById("pbCreateWhere").textContent =
    path.length ? `📁 ${path.join(" › ")}` : "⌂ Top level";
}
pbCreateName.addEventListener("input", renderPbCreateWhere);
document.getElementById("pbCreateCancel").addEventListener("click", () => {
  endPbCreate();
  renderProjectBrowser();
});
pbCreate.addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = pbCreateName.value.trim();
  if (!name || name.endsWith("/")) return pbCreateName.focus();
  const folderId = pbCreateFolder;
  const go = document.getElementById("pbCreateGo");
  go.disabled = true;
  try {
    const created = await pbDo(() =>
      projectApi("/api/projects", "POST", { name, folderId }),
    );
    if (created?.id) pbChoose(created.id);
  } finally {
    go.disabled = false;
  }
});
// A project was chosen: switch to it, or hand it to the picker that opened us.
function pbChoose(id) {
  const pick = pbPick;
  closeProjectBrowser();
  if (pick) pick(id);
  else setActiveProject(id);
}

projectPickerBtn.addEventListener("click", () => openProjectBrowser());
document.getElementById("pbClose").addEventListener("click", closeProjectBrowser);
projectBrowser.addEventListener("click", (e) => {
  if (e.target === projectBrowser) closeProjectBrowser();
});
projectBrowser.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeProjectBrowser();
});
pbSearch.addEventListener("input", renderProjectBrowser);
pbSearch.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  const first = pbTree.querySelector(".pb-row[data-project]");
  if (first) pbChoose(first.dataset.project);
});
document
  .getElementById("pbNewProject")
  .addEventListener("click", () => createProject(null));
document
  .getElementById("pbNewFolder")
  .addEventListener("click", () => createFolder(pbCreating ? pbCreateFolder : null));

function renderProjectBrowser() {
  pbTree.innerHTML = "";
  if (pbCreating) {
    if (!folderById(pbCreateFolder)) pbCreateFolder = null; // deleted meanwhile
    renderPbCreateWhere();
    // Top level is a place to put it too.
    const top = document.createElement("div");
    top.className = "pb-item";
    const row = document.createElement("div");
    row.className = "pb-row pb-folder";
    row.classList.toggle("pb-target", pbCreateFolder === null);
    const main = document.createElement("button");
    main.type = "button";
    main.className = "pb-main";
    main.innerHTML = `<span class="pb-caret"></span><span class="pb-icon">⌂</span><span class="pb-name">Top level</span>`;
    main.addEventListener("click", () => pbSetCreateFolder(null));
    row.appendChild(main);
    top.appendChild(row);
    pbTree.appendChild(top);
  }
  const q = pbCreating ? "" : pbSearch.value.trim().toLowerCase();
  if (q) {
    // Searching: a flat list of matching projects, each with its folder path.
    const hits = projects.filter((p) =>
      [...folderPath(projectFolderId(p)), p.name].join(" ").toLowerCase().includes(q),
    );
    for (const p of hits) pbTree.appendChild(projectRow(p, 0, true));
    if (!hits.length) {
      const none = document.createElement("p");
      none.className = "muted pb-empty";
      none.textContent = "No projects match.";
      pbTree.appendChild(none);
    }
    return;
  }
  const walk = (parentId, depth) => {
    for (const f of childFolders(parentId)) {
      pbTree.appendChild(folderRow(f, depth));
      if (openFolders.has(f.id)) walk(f.id, depth + 1);
    }
    for (const p of folderProjects(parentId)) pbTree.appendChild(projectRow(p, depth));
  };
  walk(null, 0);
}

// How many projects are anywhere under a folder.
function folderCount(folderId) {
  return (
    folderProjects(folderId).length +
    childFolders(folderId).reduce((n, f) => n + folderCount(f.id), 0)
  );
}

// One row of the tree: its main button, a ⋯ that shows its actions underneath.
function pbRowBase(depth, key) {
  const wrap = document.createElement("div");
  wrap.className = "pb-item";
  const row = document.createElement("div");
  row.className = "pb-row";
  row.style.setProperty("--depth", depth);
  row.draggable = true;
  row.addEventListener("dragstart", (e) => e.dataTransfer.setData(PB_DRAG, key));
  const main = document.createElement("button");
  main.type = "button";
  main.className = "pb-main";
  const more = document.createElement("button");
  more.type = "button";
  more.className = "pb-more link-btn";
  more.textContent = "⋯";
  more.title = "Rename, move, delete…";
  more.addEventListener("click", () => {
    pbMenuFor = pbMenuFor === key ? null : key;
    renderProjectBrowser();
  });
  row.append(main, more);
  wrap.appendChild(row);
  let menu = null;
  if (pbMenuFor === key) {
    menu = document.createElement("div");
    menu.className = "pb-menu";
    menu.style.setProperty("--depth", depth);
    wrap.appendChild(menu);
  }
  return { wrap, row, main, menu };
}
function pbAction(menu, text, fn) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "btn-secondary";
  b.textContent = text;
  b.addEventListener("click", fn);
  menu.appendChild(b);
}
// A "⇄ Move to…" dropdown of folders (Top level first); `skip` leaves out a folder
// and everything under it (a folder can't go inside itself).
function pbMoveSelect(menu, current, skip, onPick) {
  const sel = document.createElement("select");
  const ph = new Option("⇄ Move to…", "", true, true);
  ph.disabled = true;
  sel.appendChild(ph);
  if (current) sel.appendChild(new Option("⌂ Top level", "__top"));
  const walk = (parentId, depth) => {
    for (const f of childFolders(parentId)) {
      if (f.id === skip) continue;
      const opt = new Option(`${"\u00a0\u00a0\u00a0".repeat(depth)}📁 ${f.name}`, f.id);
      opt.disabled = f.id === current;
      sel.appendChild(opt);
      walk(f.id, depth + 1);
    }
  };
  walk(null, 0);
  if (sel.options.length < 2) return;
  sel.addEventListener("change", () => onPick(sel.value === "__top" ? null : sel.value));
  menu.appendChild(sel);
}

// Drag a row onto a folder, or onto the list's empty space for the top level.
const PB_DRAG = "application/x-genie-project";
function pbDropTarget(el, folderId) {
  el.addEventListener("dragover", (e) => {
    if (!e.dataTransfer.types.includes(PB_DRAG)) return;
    e.preventDefault();
    e.stopPropagation();
    el.classList.add("pb-drop");
  });
  el.addEventListener("dragleave", () => el.classList.remove("pb-drop"));
  el.addEventListener("drop", (e) => {
    el.classList.remove("pb-drop");
    const raw = e.dataTransfer.getData(PB_DRAG);
    if (!raw) return;
    e.preventDefault();
    e.stopPropagation();
    const [kind, id] = raw.split(":");
    if (kind === "p") moveProject(id, folderId);
    else if (id !== folderId) moveFolder(id, folderId);
  });
}
pbDropTarget(pbTree, null);

function folderRow(f, depth) {
  const { wrap, row, main, menu } = pbRowBase(depth, `f:${f.id}`);
  const open = openFolders.has(f.id);
  row.classList.add("pb-folder");
  pbDropTarget(row, f.id);
  main.innerHTML = `<span class="pb-caret">${open ? "▾" : "▸"}</span><span class="pb-icon">${open ? "📂" : "📁"}</span>`;
  const name = document.createElement("span");
  name.className = "pb-name";
  name.textContent = f.name;
  const count = document.createElement("span");
  count.className = "pb-count";
  count.textContent = folderCount(f.id);
  main.append(name, count);
  main.title = open ? "Close folder" : "Open folder";
  if (pbCreating) {
    row.classList.toggle("pb-target", pbCreateFolder === f.id);
    main.title = "Put the new project here";
  }
  main.addEventListener("click", () => {
    // Making a project: the first tap picks the folder (and opens it); a tap on
    // the picked one opens / closes it as usual.
    if (pbCreating && pbCreateFolder !== f.id) {
      pbCreateFolder = f.id;
      openFolder(f.id);
      renderProjectBrowser();
      return;
    }
    if (open) openFolders.delete(f.id);
    else openFolders.add(f.id);
    rememberOpenFolders();
    renderProjectBrowser();
  });
  if (menu) {
    pbAction(menu, "＋ Project here", () => createProject(f.id));
    pbAction(menu, "＋ Sub-folder", () => createFolder(f.id));
    pbAction(menu, "✎ Rename", () => renameFolder(f));
    pbMoveSelect(menu, f.parentId || null, f.id, (to) => moveFolder(f.id, to));
    pbAction(menu, "🗑 Delete", () => deleteFolder(f));
  }
  return wrap;
}

function projectRow(p, depth, withPath = false) {
  const { wrap, row, main, menu } = pbRowBase(depth, `p:${p.id}`);
  row.dataset.project = p.id;
  row.classList.toggle("active", p.id === activeProjectId);
  if (p.color) row.dataset.color = p.color;
  main.innerHTML = `<span class="pb-caret"></span><span class="pb-icon">🎬</span>`;
  const name = document.createElement("span");
  name.className = "pb-name";
  name.textContent = p.name;
  main.appendChild(name);
  const path = folderPath(projectFolderId(p));
  if (withPath && path.length) {
    const where = document.createElement("span");
    where.className = "pb-where";
    where.textContent = path.join(" › ");
    main.appendChild(where);
  }
  main.title = pbPick ? "Move them here" : "Switch to this project";
  main.addEventListener("click", () => pbChoose(p.id));
  if (menu) {
    pbAction(menu, "✎ Rename", () => renameProject(p.id));
    pbMoveSelect(menu, projectFolderId(p), null, (to) => moveProject(p.id, to));
    pbColorPicker(menu, p);
    if (p.id !== "default") pbAction(menu, "🗑 Delete", () => deleteProject(p.id));
  }
  return wrap;
}

// Row colours — a status marker you choose (e.g. not started / in progress / done).
// Saved on the project server-side, so it shows on every device.
const PB_COLORS = ["red", "orange", "yellow", "green", "blue", "purple", "gray"];
function pbColorPicker(menu, p) {
  const box = document.createElement("div");
  box.className = "pb-colors";
  box.title = "Row colour";
  for (const c of ["", ...PB_COLORS]) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "pb-swatch";
    b.dataset.color = c || "none";
    b.classList.toggle("on", (p.color || "") === c);
    b.title = c ? c[0].toUpperCase() + c.slice(1) : "No colour";
    b.setAttribute("aria-label", b.title);
    b.addEventListener("click", () =>
      pbDo(() => projectApi(`/api/projects/${p.id}`, "PUT", { color: c || null })),
    );
    box.appendChild(b);
  }
  menu.appendChild(box);
}

// Every "new project" button opens the form above (the window too, if it's shut).
const createProject = (folderId) => startPbCreate(folderId);
async function createFolder(parentId) {
  const where = folderPath(parentId).join(" › ");
  const name = prompt(where ? `New folder in "${where}":` : "New folder name:");
  if (!name?.trim()) return;
  openFolder(parentId);
  const made = await pbDo(() =>
    projectApi("/api/project-folders", "POST", { name: name.trim(), parentId }),
  );
  // Making a project: the new folder is where it goes.
  if (made?.id && pbCreating) pbSetCreateFolder(made.id);
}
async function renameFolder(f) {
  const name = prompt(`Rename folder "${f.name}" to:`, f.name);
  if (!name?.trim() || name.trim() === f.name) return;
  await pbDo(() => projectApi(`/api/project-folders/${f.id}`, "PUT", { name: name.trim() }));
}
async function moveFolder(id, parentId) {
  openFolder(parentId);
  await pbDo(() => projectApi(`/api/project-folders/${id}`, "PUT", { parentId }));
}
async function deleteFolder(f) {
  const up = folderPath(f.parentId).join(" › ") || "the top level";
  if (
    !confirm(
      `Delete folder "${f.name}"?\n\nIts projects and sub-folders move up to ${up}. No project is deleted.`,
    )
  )
    return;
  await pbDo(() => projectApi(`/api/project-folders/${f.id}`, "DELETE"));
}
async function moveProject(id, folderId) {
  openFolder(folderId);
  await pbDo(() => projectApi(`/api/projects/${id}`, "PUT", { folderId }));
}

historyFilter.addEventListener("change", () => {
  historyPage = 1; // new filter → back to page 1
  renderHistory(historyEntries);
});

const histMinMpEl = document.getElementById("histMinMp");
histMinMpEl.value = histMinMp || "";
histMinMpEl.addEventListener("input", () => {
  histMinMp = Math.max(0, Number(histMinMpEl.value) || 0);
  setPref(HIST_MIN_MP_KEY, String(histMinMp));
  historyPage = 1;
  renderHistory(historyEntries);
});

// History tag controls: the "Filter:" chips, and the auto-draft MP threshold (a
// server setting — the sweep applies it too, so it's fetched/saved server-side).
// One chip per built-in tag, then every auto-tag on the project's cards, plus any
// set chip whose tag isn't among them (so it can still be cleared). Click:
// off → + (only these) → − (all but these) → off; right-click: straight to −.
const histTagChipsEl = document.getElementById("histTagChips");
const HIST_BASE_TAGS = ["video", "image", "draft", "favorite", "cancelled"];
const tagLabel = (t) => (HIST_BASE_TAGS.includes(t) ? t[0].toUpperCase() + t.slice(1) : t);
function renderHistTagChips() {
  const tags = new Map(HIST_BASE_TAGS.map((t) => [t, t])); // lowercase → shown
  const custom = new Map();
  for (const e of historyOfProject(historyEntries))
    for (const t of Array.isArray(e.tags) ? e.tags : []) {
      const k = String(t).toLowerCase();
      if (!tags.has(k) && !custom.has(k)) custom.set(k, String(t));
    }
  // Your own tags (＋) have a chip from the moment they exist, cards or not.
  for (const d of shownTagDefs()) {
    const k = d.name.toLowerCase();
    if (!tags.has(k) && !custom.has(k)) custom.set(k, d.name);
  }
  for (const [k, t] of [...custom].sort((a, b) => a[1].localeCompare(b[1]))) tags.set(k, t);
  for (const t of Object.keys(histTagFilter))
    if (!tags.has(t.toLowerCase())) tags.set(t.toLowerCase(), t);
  histTagChipsEl.innerHTML = "";
  for (const [k, t] of tags) {
    const key = Object.keys(histTagFilter).find((x) => x.toLowerCase() === k) || t;
    const state = histTagFilter[key] || "";
    const label = tagLabel(t);
    const b = document.createElement("button");
    b.type = "button";
    b.className = `ve-lib-chip${HIST_BASE_TAGS.includes(k) ? " src" : ""}`;
    b.dataset.state = state;
    b.textContent = `${state === "in" ? "+ " : state === "out" ? "− " : ""}${label}`;
    b.title =
      state === "in" ? `Only ${label} cards — click to hide them instead`
      : state === "out" ? `Hiding ${label} cards — click to clear`
      : `Click to show only ${label} cards; right-click to hide them`;
    const set = (next) => {
      if (next) histTagFilter[key] = next;
      else delete histTagFilter[key];
      setPref(HIST_TAG_FILTER_KEY, JSON.stringify(histTagFilter));
      historyPage = 1;
      renderHistory(historyEntries);
    };
    b.addEventListener("click", () => set(state === "" ? "in" : state === "in" ? "out" : ""));
    b.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      set(state === "out" ? "" : "out");
    });
    histTagChipsEl.appendChild(b);
  }
  const add = document.createElement("button");
  add.type = "button";
  add.className = "ve-lib-chip hist-tag-add";
  add.textContent = "＋";
  add.title = "Your own tags — add one (for this project, or everywhere) or remove one";
  add.setAttribute("aria-label", "Add or remove your own tags");
  add.addEventListener("click", openTagManager);
  histTagChipsEl.appendChild(add);
}

// --- your own tags ---------------------------------------------------------------
// Tags you make up, beside the built-in ones: each is a switch on the History cards
// and a Filter chip. A tag belongs to one project, or — marked global — shows in every
// project. The definitions live on the server (/api/tags); which cards carry a tag is
// on the cards (entry.tags, with the workflow auto-tags).
let tagDefs = { global: [], projects: {} };
const tagDefsFor = (projectId) => [
  ...(tagDefs.projects[projectId || "default"] || []),
  ...tagDefs.global,
];
// The ones the History list is showing cards for: one project's, or everyone's.
function shownTagDefs() {
  const filter = historyFilter.value || "all";
  if (filter !== "all") return tagDefsFor(filter);
  return [...Object.values(tagDefs.projects).flat(), ...tagDefs.global];
}
async function loadTagDefs() {
  try {
    const d = await (await fetch("/api/tags")).json();
    if (d?.data) tagDefs = { global: d.data.global || [], projects: d.data.projects || {} };
  } catch {
    /* offline — the cards still show the tags they carry */
  }
  renderHistory(historyEntries);
}
async function toggleCustomTag(entry, name, on) {
  try {
    const res = await fetch(`/api/history/${entry.id}/tags`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tag: name, on }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.msg || "Update failed");
    if (body.data) Object.assign(entry, { tags: body.data.tags });
    renderHistory(historyEntries);
  } catch (err) {
    alert(err.message || String(err));
  }
}

// The ＋ chip's window: the tags there are, and a line to add another.
const tagModal = document.createElement("div");
tagModal.className = "modal hidden";
tagModal.innerHTML = `
  <div class="modal-box tag-box" role="dialog" aria-labelledby="tagHeading">
    <div class="pe-head">
      <h3 id="tagHeading">Your tags</h3>
      <button type="button" class="link-btn pe-close tag-close" title="Close (Esc)">×</button>
    </div>
    <p class="muted tag-intro">A tag you add shows as a switch on every History card, and as a Filter chip.</p>
    <div class="tag-list"></div>
    <form class="tag-form">
      <label>New tag
        <input type="text" class="tag-name" maxlength="32" autocomplete="off" placeholder="e.g. keeper" />
      </label>
      <label class="inline" title="Off: only the project named here gets the tag. On: every project does.">
        <input type="checkbox" class="tag-global" /> Global <span class="hint tag-scope"></span>
      </label>
      <p class="sp-save-warn hidden tag-err"></p>
      <div class="modal-actions">
        <button type="button" class="btn-secondary tag-close">Done</button>
        <button type="submit">＋ Add tag</button>
      </div>
    </form>
  </div>`;
document.body.appendChild(tagModal);
// A new tag goes to the project History is showing, or the active one under "All".
const tagProjectId = () =>
  historyFilter.value && historyFilter.value !== "all" ? historyFilter.value : activeProjectId;
function renderTagManager() {
  const pid = tagProjectId();
  const pname = projects.find((p) => p.id === pid)?.name || "this project";
  const globalOn = tagModal.querySelector(".tag-global").checked;
  tagModal.querySelector(".tag-scope").textContent =
    globalOn ? "— shows in every project" : `— off: only in “${pname}”`;
  const list = tagModal.querySelector(".tag-list");
  list.innerHTML = "";
  const rows = [
    ...(tagDefs.projects[pid] || []).map((d) => ({ d, global: false })),
    ...tagDefs.global.map((d) => ({ d, global: true })),
  ];
  if (!rows.length) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "No tags of your own yet.";
    list.appendChild(p);
  }
  for (const { d, global } of rows) {
    const row = document.createElement("div");
    row.className = "tag-row";
    const chip = document.createElement("span");
    chip.className = "hist-tag hist-tag-auto";
    chip.textContent = d.name;
    const scope = document.createElement("span");
    scope.className = "hint";
    scope.textContent = global ? "🌐 global" : pname;
    const del = document.createElement("button");
    del.type = "button";
    del.className = "link-btn";
    del.textContent = "🗑";
    del.title = `Remove “${d.name}”`;
    del.addEventListener("click", async () => {
      const where = global ? "every project's cards" : `the cards in “${pname}”`;
      if (!confirm(`Remove the tag “${d.name}”? It also comes off ${where} that have it.`)) return;
      const q = global ? "global=1" : `projectId=${encodeURIComponent(pid)}`;
      const res = await fetch(`/api/tags/${d.id}?${q}`, { method: "DELETE" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) return alert(body.msg || "Couldn't remove the tag");
      tagDefs = { global: body.data.global, projects: body.data.projects };
      renderTagManager();
      loadHistory(); // the cards it came off
    });
    row.append(chip, scope, del);
    list.appendChild(row);
  }
}
function openTagManager() {
  tagModal.querySelector(".tag-err").classList.add("hidden");
  tagModal.querySelector(".tag-name").value = "";
  tagModal.querySelector(".tag-global").checked = false;
  renderTagManager();
  tagModal.classList.remove("hidden");
  tagModal.querySelector(".tag-name").focus();
}
const closeTagManager = () => tagModal.classList.add("hidden");
tagModal.querySelector(".tag-global").addEventListener("change", renderTagManager);
tagModal.querySelector(".tag-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = tagModal.querySelector(".tag-err");
  const nameEl = tagModal.querySelector(".tag-name");
  err.classList.add("hidden");
  try {
    const res = await fetch("/api/tags", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: nameEl.value,
        global: tagModal.querySelector(".tag-global").checked,
        projectId: tagProjectId(),
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.msg || "Couldn't add the tag");
    tagDefs = { global: body.data.global, projects: body.data.projects };
    nameEl.value = "";
    renderTagManager();
    renderHistory(historyEntries);
    nameEl.focus();
  } catch (ex) {
    err.textContent = ex.message;
    err.classList.remove("hidden");
  }
});
tagModal.addEventListener("click", (e) => {
  if (e.target === tagModal || e.target.closest(".tag-close")) closeTagManager();
});
tagModal.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.stopPropagation();
    closeTagManager();
  }
});

// A History card's note: saved a moment after typing stops, and when the box is left.
const histNoteTimers = new Map(); // entry id → timer
async function saveHistoryNote(entry, input) {
  clearTimeout(histNoteTimers.get(entry.id));
  histNoteTimers.delete(entry.id);
  const notes = input.value.trim();
  if (notes === (entry.notes || "")) return;
  try {
    const res = await fetch(`/api/history/${entry.id}/notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ notes }),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).msg || "Save failed");
    entry.notes = notes;
    input.classList.remove("unsaved");
  } catch (err) {
    input.classList.add("unsaved");
    input.title = `Not saved: ${err.message || err}`;
  }
}
function makeHistoryNote(entry, typing) {
  const input = document.createElement("input");
  input.type = "text";
  input.className = "hist-note";
  input.maxLength = 255;
  input.placeholder = "Add a note…";
  input.setAttribute("aria-label", "Note for this card");
  input.dataset.noteFor = entry.id;
  // A re-render mid-sentence (a run finishing, another card's tag) keeps what's typed.
  input.value = typing ? typing.value : entry.notes || "";
  input.addEventListener("input", () => {
    clearTimeout(histNoteTimers.get(entry.id));
    histNoteTimers.set(entry.id, setTimeout(() => saveHistoryNote(entry, input), 900));
  });
  input.addEventListener("change", () => saveHistoryNote(entry, input));
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") input.blur();
    e.stopPropagation(); // the page's shortcuts aren't for a text box
  });
  input.addEventListener("click", (e) => e.stopPropagation()); // not a card pick in ☑ Select
  return input;
}
const autoDraftMaxEl = document.getElementById("autoDraftMax");
fetch("/api/settings")
  .then((r) => r.json())
  .then((d) => {
    autoDraftMaxEl.value = Number(d.data?.autoDraftMaxMP) || 0;
  })
  .catch(() => {});
autoDraftMaxEl.addEventListener("change", () => {
  const autoDraftMaxMP = Math.max(0, Number(autoDraftMaxEl.value) || 0);
  autoDraftMaxEl.value = autoDraftMaxMP;
  fetch("/api/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ autoDraftMaxMP }),
  }).catch(() => {});
});

// Generate's ▾ half (ComfyUI workflows): a menu of other things to do with the form.
// "💾 Save settings" stores the form as this workflow's settings — what Generate saves
// after queueing, and what a History card's ⇧ Upscale and the next visit start from —
// without running anything. Not while the form was drawn with ComfyUI offline: its
// empty pickers would overwrite the choices. The copy of this bar under the prompt
// (quickGenerate) clicks these same buttons and shows the menu with them.
const genSplit = document.getElementById("genSplit");
const genMoreBtn = document.getElementById("genMoreBtn");
const genMoreMenu = document.getElementById("genMoreMenu");
const genMoreStatus = document.getElementById("genMoreStatus");
let genMoreTimer = null;
const setGenMenu = (open) => {
  genMoreMenu.classList.toggle("hidden", !open);
  genSplit.classList.toggle("open", open);
  genMoreBtn.setAttribute("aria-expanded", String(open));
};
genMoreBtn.addEventListener("click", () => setGenMenu(genMoreMenu.classList.contains("hidden")));
// A click anywhere but a split button (this one or its copy), or Esc, closes it.
document.addEventListener("click", (e) => {
  if (!e.target.closest?.(".gen-split")) setGenMenu(false);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !genMoreMenu.classList.contains("hidden")) setGenMenu(false);
});
const sayGenMore = (text) => {
  clearTimeout(genMoreTimer);
  genMoreStatus.textContent = text;
  genMoreTimer = setTimeout(() => (genMoreStatus.textContent = ""), 2500);
};
genMoreMenu.addEventListener("click", async (e) => {
  const item = e.target.closest("[data-action]");
  if (!item) return;
  setGenMenu(false);
  if (item.dataset.action !== "save" || !isComfy()) return;
  if (comfyMetaOffline || !comfyFields.length)
    return sayGenMore("Can't save while ComfyUI is offline");
  genMoreBtn.disabled = true;
  try {
    sayGenMore(
      (await saveComfySettings(comfyFile())) ? "✓ Settings saved" : "Couldn't save the settings",
    );
  } finally {
    genMoreBtn.disabled = false;
  }
});

// Live preview method for local runs — sent with each queued prompt.
const previewMethodEl = document.getElementById("previewMethod");
previewMethodEl.value = previewMethod;
previewMethodEl.addEventListener("change", () => {
  const wasHq = previewMethod === "kj";
  previewMethod = previewMethodEl.value;
  setPref(PREVIEW_KEY, previewMethod);
  if (previewMethod === "off") closePreviewStream();
  syncPreviewAnimControls();
  // Preview: HQ brings its Live Preview section into a workflow that lacks the node
  // (and takes it away again): redraw the form, keeping what's in it.
  if (wasHq !== (previewMethod === "kj") && isComfy()) reloadComfyFormAfter(async () => {});
});
// The workflow-meta query: with Preview: HQ picked, ask for its Live Preview (HQ)
// section too (the server adds it only where the run would get the node added).
function comfyMetaQuery() {
  return previewMethod === "kj" ? "&hq=1" : "";
}
const previewEveryEl = document.getElementById("previewEvery");
const previewFpsEl = document.getElementById("previewFps");
function syncPreviewAnimControls() {
  previewEveryEl.disabled = previewMethod === "off";
  previewFpsEl.disabled = previewMethod === "off" || !previewEvery;
}
previewEveryEl.value = String(previewEvery);
// A value from an earlier version of this selector: still animated, so all frames.
if (previewEveryEl.selectedIndex < 0) previewEveryEl.value = String((previewEvery = 1));
previewFpsEl.value = String(previewFps);
if (previewFpsEl.selectedIndex < 0) previewFpsEl.value = String((previewFps = 6));
syncPreviewAnimControls();
previewEveryEl.addEventListener("change", () => {
  previewEvery = Number(previewEveryEl.value) || 0;
  setPref(PREVIEW_EVERY_KEY, previewEvery);
  syncPreviewAnimControls();
});
previewFpsEl.addEventListener("change", () => {
  previewFps = Number(previewFpsEl.value) || 6;
  setPref(PREVIEW_FPS_KEY, previewFps);
});

// Above the cards: ⏹ Cancel all queued (the runs still waiting in ComfyUI's queue —
// the one generating keeps going) and 🧹 Clear all cancelled (every cancelled/failed
// card of the History filter's project, hidden ones too — they have no files).
const cancelQueuedBtn = document.getElementById("cancelQueued");
const clearCancelledBtn = document.getElementById("clearCancelled");
let comfyQueued = new Set(); // promptIds pending in ComfyUI, from the stats poll
const queuedLive = () =>
  [...liveStatus.values()].filter((l) => l.cancel && comfyQueued.has(l.promptId));
function renderHistoryBulk() {
  const queued = queuedLive().length;
  cancelQueuedBtn.classList.toggle("hidden", !queued);
  cancelQueuedBtn.textContent = `⏹ Cancel all queued (${queued})`;
  const dead = historyOfProject(historyEntries).filter(isUnfinished).length;
  clearCancelledBtn.classList.toggle("hidden", !dead);
  clearCancelledBtn.textContent = `🧹 Clear all cancelled (${dead})`;
}
cancelQueuedBtn.addEventListener("click", async () => {
  cancelQueuedBtn.disabled = true;
  try {
    await Promise.all(queuedLive().map((l) => l.cancel({ onlyQueued: true })));
  } finally {
    cancelQueuedBtn.disabled = false;
  }
});
clearCancelledBtn.addEventListener("click", async () => {
  clearCancelledBtn.disabled = true;
  try {
    for (const e of historyOfProject(historyEntries).filter(isUnfinished)) {
      const res = await fetch(`/api/history/${e.id}`, { method: "DELETE" });
      if (!res.ok && res.status !== 404)
        throw new Error((await res.json().catch(() => ({}))).msg || "Delete failed");
    }
  } catch (err) {
    alert(err.message || String(err));
  } finally {
    clearCancelledBtn.disabled = false;
    historySlideNext = true;
    loadHistory();
  }
});

// Bring the form into view after a card fills it (Re-import, Re-run, Continue…). Two
// columns (a wide screen): the form's own column scrolls to its top and History stays
// where it is. One column: the page goes back to the top.
const composeCol = document.getElementById("composeCol");
const twoColumns = window.matchMedia("(min-width: 1200px)");
function showForm() {
  if (twoColumns.matches) composeCol.scrollTo({ top: 0, behavior: "smooth" });
  else window.scrollTo({ top: 0, behavior: "smooth" });
}

// Toggle a history entry's tag (draft/favorite) and refresh.
async function toggleHistoryTag(entry, tag) {
  const next = !entry[tag];
  try {
    const res = await fetch(`/api/history/${entry.id}/tags`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [tag]: next }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.msg || "Update failed");
    // draft/favorite relocate the file server-side, so the entry's saved paths
    // change. Sync them from the response (not just the tag flag) so the re-render
    // points the <video>/<img> at the new URL instead of the now-moved old one.
    Object.assign(entry, body.data || { [tag]: next });
    renderHistory(historyEntries);
  } catch (err) {
    alert(err.message || String(err));
  }
}

// open the output folder matching the history filter (all → video/ root)
document.getElementById("openFolder").addEventListener("click", async () => {
  try {
    const res = await fetch("/api/open-folder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: historyFilter.value || "all" }),
    });
    if (!res.ok)
      throw new Error((await res.json()).msg || "Failed to open folder");
  } catch (err) {
    alert(err.message || String(err));
  }
});

// Export opens a modal to choose which tags exclude a card (hidden pre-checked).
const exportModal = document.getElementById("exportModal");
const exportExcludeTags = document.getElementById("exportExcludeTags");
document.getElementById("exportHistory").addEventListener("click", () => {
  // Export is per-project — the History filter must be on a specific project.
  const projectId = historyFilter.value;
  if (!projectId || projectId === "all") {
    alert(
      'Pick a specific project in the History filter to export (the "All projects" view can\'t be exported).',
    );
    return;
  }
  const opts = [
    { tag: "hidden", label: "Hidden", checked: true },
    { tag: "favorite", label: "Favorites", checked: false },
    { tag: "draft", label: "Draft", checked: false },
    { tag: "video", label: "Videos", checked: false },
    { tag: "image", label: "Images", checked: false },
  ];
  exportExcludeTags.innerHTML = "";
  for (const o of opts) {
    const lbl = document.createElement("label");
    lbl.className = "inline";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.value = o.tag;
    cb.checked = o.checked;
    lbl.append(cb, document.createTextNode(` ${o.label}`));
    exportExcludeTags.appendChild(lbl);
  }
  show(exportModal);
});
document
  .getElementById("exportCancel")
  .addEventListener("click", () => hide(exportModal));
exportModal.addEventListener("click", (e) => {
  if (e.target === exportModal) hide(exportModal);
});
document.getElementById("exportConfirm").addEventListener("click", async () => {
  const projectId = historyFilter.value;
  const excludeTags = [
    ...exportExcludeTags.querySelectorAll("input:checked"),
  ].map((c) => c.value);
  const btn = document.getElementById("exportConfirm");
  const original = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = "Exporting…";
  try {
    const res = await fetch("/api/export", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, excludeTags }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.msg || "Export failed");
    hide(exportModal);
    alert(
      `Exported ${data.data.entries} generation(s) (${data.data.filesCopied} files) to:\n\n` +
        `${data.data.path}\n\n` +
        `It opened in your file browser. Open index.html to view it, or zip the folder to share.`,
    );
  } catch (err) {
    alert(err.message || String(err));
  } finally {
    btn.disabled = false;
    btn.innerHTML = original;
  }
});

// The pill's ＋ makes a project beside the active one (in the same folder).
newProjectBtn.addEventListener("click", () => {
  const active = projects.find((p) => p.id === activeProjectId);
  createProject(active ? projectFolderId(active) : null);
});
renameProjectBtn.addEventListener("click", () => renameProject(activeProjectId));
deleteProjectBtn.addEventListener("click", () => deleteProject(activeProjectId));

async function renameProject(id) {
  const current = projectName(id);
  const name = prompt(`Rename project "${current}" to:`, current);
  if (!name?.trim() || name.trim() === current) return;
  await pbDo(() => projectApi(`/api/projects/${id}`, "PUT", { name: name.trim() }));
}

// The delete-project confirm, with a box to delete its media instead of moving it to
// Default. Resolves { deleteContent } on Delete, null on Cancel / Esc / backdrop.
function confirmDeleteProject(name) {
  return new Promise((resolve) => {
    const modal = document.createElement("div");
    modal.className = "modal";
    modal.innerHTML = `
      <div class="modal-box del-proj-box" role="dialog" aria-labelledby="delProjHeading">
        <h3 id="delProjHeading"></h3>
        <p class="muted del-proj-note"></p>
        <label class="del-proj-check">
          <input type="checkbox" />
          <span>Also delete its gallery media, history and output folder</span>
        </label>
        <p class="sp-save-warn hidden">Everything in the project's output folder is deleted for good — this can't be undone. Saved prompts and variables still move to Default.</p>
        <div class="modal-actions">
          <button type="button" class="btn-secondary" data-act="cancel">Cancel</button>
          <button type="button" data-act="ok">🗑 Delete</button>
        </div>
      </div>`;
    modal.querySelector("h3").textContent = `Delete project "${name}"?`;
    const note = modal.querySelector(".del-proj-note");
    const box = modal.querySelector("input");
    const warn = modal.querySelector(".sp-save-warn");
    const sync = () => {
      note.textContent =
        box.checked ?
          "Its gallery media and history will be deleted."
        : "Its gallery media and history will move to Default.";
      warn.classList.toggle("hidden", !box.checked);
    };
    sync();
    box.addEventListener("change", sync);
    const done = (val) => {
      modal.remove();
      document.removeEventListener("keydown", onKey, true);
      resolve(val);
    };
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        done(null);
      }
    };
    document.addEventListener("keydown", onKey, true);
    modal.addEventListener("click", (e) => {
      if (e.target === modal) done(null);
      const act = e.target.closest("[data-act]")?.dataset.act;
      if (act === "cancel") done(null);
      if (act === "ok") done({ deleteContent: box.checked });
    });
    document.body.appendChild(modal);
    modal.querySelector('[data-act="ok"]').focus();
  });
}

async function deleteProject(id) {
  if (id === "default") {
    alert("The Default project cannot be deleted.");
    return;
  }
  const choice = await confirmDeleteProject(projectName(id));
  if (!choice) return;
  try {
    await projectApi(
      `/api/projects/${id}${choice.deleteContent ? "?content=delete" : ""}`,
      "DELETE",
    );
  } catch (err) {
    alert(err.message || String(err));
    return;
  }
  pbMenuFor = null;
  await loadProjects();
  if (id === activeProjectId) setActiveProject("default");
  loadGallery();
  loadHistory();
}

// --- gallery ---------------------------------------------------------------
// Save files to a project's gallery (what a dropped reference does behind the scenes).
// Returns the created gallery entries; anything that fails is reported and skipped.
async function uploadToGallery(files, projectId = activeProjectId) {
  const saved = [];
  for (const file of [...files].filter((f) =>
    /^(image|video|audio)\//.test(f.type),
  )) {
    try {
      const base64Data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      const res = await fetch("/api/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ base64Data, fileName: file.name, projectId }),
      });
      const data = await res.json();
      if (!res.ok || !data.image?.id)
        throw new Error(data.msg || "Save failed");
      saved.push(data.image);
    } catch (err) {
      alert(`Couldn't save ${file.name}: ${err.message || err}`);
    }
  }
  await loadGallery();
  return saved;
}

// The Gallery panel's own drop zone: add media without going through a reference field.
const galleryDrop = document.getElementById("dz-gallery");
const galleryFileInput = document.getElementById("file-gallery");
const galleryDropHint = galleryDrop.querySelector(".dz-hint");
const GALLERY_DROP_HINT = galleryDropHint.innerHTML;

async function addFilesToGallery(files) {
  const list = [...files].filter((f) => /^(image|video|audio)\//.test(f.type));
  if (!list.length) return;
  galleryDropHint.textContent = `Saving ${plural(list.length, "file")}…`;
  const saved = await uploadToGallery(list);
  galleryDropHint.textContent =
    saved.length ?
      `Added ${plural(saved.length, "file")} to ${projectName(activeProjectId)}.`
    : "";
  setTimeout(() => {
    galleryDropHint.innerHTML = GALLERY_DROP_HINT;
  }, 2000);
}

galleryDrop.addEventListener("click", () => galleryFileInput.click());
galleryFileInput.addEventListener("change", () => {
  addFilesToGallery(galleryFileInput.files);
  galleryFileInput.value = "";
});
["dragenter", "dragover"].forEach((evt) =>
  galleryDrop.addEventListener(evt, (e) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    galleryDrop.classList.add("dragover");
  }),
);
["dragleave", "drop"].forEach((evt) =>
  galleryDrop.addEventListener(evt, (e) => {
    if (evt === "dragleave" && galleryDrop.contains(e.relatedTarget)) return;
    galleryDrop.classList.remove("dragover");
  }),
);
galleryDrop.addEventListener("drop", (e) => {
  if (!e.dataTransfer?.files?.length) return;
  e.preventDefault();
  addFilesToGallery(e.dataTransfer.files);
});

async function loadGallery() {
  try {
    const res = await fetch("/api/images");
    const data = await res.json();
    galleryItems = data.data || [];
    renderGallery(galleryItems);
  } catch (err) {
    console.error("Failed to load gallery:", err);
  }
}

function renderGallery(items) {
  galleryEl.innerHTML = "";
  // strict per-project scoping (entries predating projects belong to Default)
  const visible = items.filter(
    (i) => (i.projectId || "default") === activeProjectId,
  );
  galleryCount.textContent = visible.length ? `(${visible.length})` : "";
  galleryEmpty.classList.toggle("hidden", visible.length > 0);

  for (const item of visible) galleryEl.appendChild(makeGalleryCard(item));
}

// "✂ Edit video": opens the video editor on one video of a History card or on a
// Gallery video. Saving there adds the edit to the card (or replaces its video), and
// its Frames row saves stills — e.g. the last frame — to the gallery. `videos` lists
// the card's videos as { url, index }; with several, the control is a menu.
function makeEditVideoControl(videos, { name, projectId, kind, id }, { iconOnly = false } = {}) {
  if (!videos.length || typeof openVideoEditor !== "function") return null;
  const open = ({ url, index }) =>
    openVideoEditor({
      url,
      name: videos.length > 1 && index ? `${name}-${index + 1}` : name,
      projectId,
      card: { kind, id, index },
    });
  const title =
    "Trim or cut this video, join others to it, or pick frames from it (e.g. the last frame) for the gallery";
  if (videos.length === 1) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn-secondary";
    btn.innerHTML = iconOnly ? "✂" : '<span class="btn-ico">✂</span> Edit video';
    btn.title = title;
    btn.addEventListener("click", () => open(videos[0]));
    return btn;
  }
  const sel = document.createElement("select");
  sel.className = "hist-project";
  sel.title = title;
  const ph = new Option("✂ Edit video…", "", true, true);
  ph.disabled = true;
  sel.appendChild(ph);
  videos.forEach((vid, i) => sel.appendChild(new Option(`Video ${vid.index + 1}`, String(i))));
  sel.addEventListener("change", () => {
    const vid = videos[Number(sel.value)];
    sel.value = "";
    if (vid) open(vid);
  });
  return sel;
}

// "＋ Video ref": puts one of a History card's videos into the form's reference-video
// field — or, in a ComfyUI workflow without one, its single video field (a Source
// Video), replacing what was there. The field takes gallery files, so the video is copied into the card's
// project gallery first (once — a second click reuses that copy). `videos` lists the
// card's videos as { url, index }; with several, the control is a menu.
function makeVideoRefControl(entry, videos) {
  return makeCardRefControl(videos, {
    label: '<span class="btn-ico">＋</span> Video ref',
    menuLabel: "＋ Video ref…",
    noun: "Video",
    title: "Add this video to the form's reference-video field, or its Source Video (it's saved to the gallery too)",
    async add({ index }) {
      const res = await fetch(`/api/history/${entry.id}/to-gallery`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ index }),
      });
      const data = await res.json();
      if (!res.ok || !data.image) throw new Error(data.msg || "Couldn't add it to the gallery");
      await loadGallery();
      return addVideoToRefField(data.image);
    },
  });
}

// "＋ Img ref": puts one of a History card's images into the form's picture field,
// using the card's own file — nothing is added to the gallery.
function makeImageRefControl(entry, images) {
  return makeCardRefControl(images, {
    label: '<span class="btn-ico">＋</span> Img ref',
    menuLabel: "＋ Img ref…",
    noun: "Image",
    title: "Add this image to the form's reference images (not saved to the gallery)",
    add: async ({ url, index }) =>
      addOutputToPictureField({
        url,
        name: `generated-${entry.id}${index > 0 ? `-${index + 1}` : ""}${(url.match(/\.[a-z0-9]+$/i) || [""])[0]}`,
      }),
  });
}

// Where a History image goes: the workflow's first image field in ComfyUI mode, the
// first frame for H3 image-to-video, else the Reference images list when the model
// takes them. Returns "" on success, or why it couldn't.
function addOutputToPictureField(o) {
  if (isComfy()) {
    const f = comfyFields.find(
      (x) => x.mediaKind === "image" && typeof x.addOutput === "function",
    );
    if (!f) return "This workflow has no reference-image field.";
    return f.addOutput(o) ? "" : `The reference-image field is full (${f.capacity}).`;
  }
  if (isH3I2V()) return lists.firstFrame.addOutput(o) ? "" : "Couldn't set the first frame.";
  if (noModel()) return "Choose a model first.";
  if (!usesRefImages())
    return `${videoModelLabel(modelSelect.value)} doesn't take reference images here.`;
  return lists.image.addOutput(o) ? "" : "The Reference images list is full.";
}

// The button (one item) or menu (several) behind ＋ Video ref / ＋ Img ref. `add`
// resolves to "" when it worked, or a reason to show.
function makeCardRefControl(items, { label, menuLabel, noun, title, add: addOne }) {
  if (!items.length) return null;
  const add = async (item, el) => {
    el.disabled = true;
    try {
      const why = await addOne(item);
      if (why) throw new Error(why);
      if (el.tagName === "BUTTON") {
        el.innerHTML = "Added!";
        setTimeout(() => (el.innerHTML = label), 1200);
      }
    } catch (err) {
      alert(err.message || String(err));
    } finally {
      el.disabled = false;
    }
  };
  if (items.length === 1) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn-secondary";
    btn.innerHTML = label;
    btn.title = title;
    btn.addEventListener("click", () => add(items[0], btn));
    return btn;
  }
  const sel = document.createElement("select");
  sel.className = "hist-project";
  sel.title = title;
  const ph = new Option(menuLabel, "", true, true);
  ph.disabled = true;
  sel.appendChild(ph);
  items.forEach((it, i) => sel.appendChild(new Option(`${noun} ${it.index + 1}`, String(i))));
  sel.addEventListener("change", () => {
    const it = items[Number(sel.value)];
    sel.value = "";
    if (it) add(it, sel);
  });
  return sel;
}

// "⇧ Upscale": a menu of the kie.ai Video Upscaler's resolution tiers for a History
// card's videos (Video N → tier when the card has several).
// "⇧ Upscale" on a History card: the button runs the default video upscaler (⚙ Settings
// → Video Upscalers) on the card's video — the first, when it has several — and the
// menu beside it holds every other choice: the other upscalers, and on a card with
// several videos, each video with each upscaler. No upscalers chosen, no control.
function makeUpscaleControl(entry, videos) {
  const ups = videoUpscalers();
  if (!videos.length || !ups.length) return null;
  const def = ups.find((u) => u.isDefault) || ups[0];
  const wrap = document.createElement("span");
  wrap.className = "hist-upscale";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn-secondary";
  btn.innerHTML = '<span class="btn-ico">⇧</span> Upscale';
  btn.title =
    `Upscale ${videos.length > 1 ? "video 1" : "this video"} with ${def.label}` +
    (def.hint ? ` (${def.hint})` : "") +
    " — the default in ⚙ Settings → Video Upscalers";
  btn.addEventListener("click", () => runVideoUpscaler(entry, videos[0], def, btn));
  wrap.appendChild(btn);

  const choices = [];
  videos.forEach((vid, i) =>
    ups.forEach((u) => {
      if (i === 0 && u === def) return; // that's the button
      choices.push({ vid, u });
    }),
  );
  if (choices.length) {
    const sel = document.createElement("select");
    sel.className = "hist-project";
    sel.title = "Upscale with another of your video upscalers";
    const ph = new Option("Other…", "", true, true);
    ph.disabled = true;
    sel.appendChild(ph);
    choices.forEach(({ vid, u }, k) =>
      sel.appendChild(
        new Option(
          `${videos.length > 1 ? `Video ${vid.index + 1} → ` : ""}${u.label}${u.hint ? ` (${u.hint})` : ""}`,
          String(k),
        ),
      ),
    );
    sel.addEventListener("change", () => {
      const c = choices[Number(sel.value)];
      sel.value = "";
      if (c) runVideoUpscaler(entry, c.vid, c.u, sel);
    });
    wrap.appendChild(sel);
  }
  return wrap;
}

// Every upscaler ⚙ Settings → Video Upscalers can offer: kie.ai's Video Upscaler at each
// tier, and each ComfyUI workflow. { id, label, hint, cloud, tier | file }.
function videoUpscalerCatalog() {
  return [
    ...UPSCALE_TIERS.map((t) => ({
      id: `kie:${t.value}`,
      label: `kie.ai Video Upscaler · ${t.label}`,
      hint: `${t.perSec} cr/s`,
      cloud: true,
      tier: t.value,
    })),
    ...comfyWorkflows
      .filter((w) => !w.error)
      .map((w) => ({ id: `comfy:${w.file}`, label: w.name, hint: "ComfyUI", cloud: false, file: w.file })),
  ];
}

// The upscalers chosen in Settings, in the order saved, each with `isDefault`. A
// workflow that's since gone from workflows/ drops out.
function videoUpscalers() {
  const saved = genSettings.videoUpscalers || {
    ids: UPSCALE_TIERS.map((t) => `kie:${t.value}`),
    defaultId: "kie:2K",
  };
  const byId = new Map(videoUpscalerCatalog().map((u) => [u.id, u]));
  return (saved.ids || [])
    .map((id) => byId.get(id))
    .filter(Boolean)
    .map((u) => ({ ...u, isDefault: u.id === saved.defaultId }));
}

function runVideoUpscaler(entry, vid, u, el = null) {
  if (u.cloud) return upscaleVideo(entry, vid, u.tier);
  return upscaleWithWorkflow(entry, vid, u, el);
}

// A ComfyUI workflow as the upscaler, queued in the background: the form isn't touched.
// The run is built from the workflow's saved settings (settings/comfy/<file>.json —
// what the form last ran it with) the way submitComfy builds one from the form: saved
// control values (anything not saved keeps the workflow's own), its LoRAs, bypassed
// nodes and media, with the card's video uploaded straight into its first video field.
async function upscaleWithWorkflow(entry, { url, index }, u, btn = null) {
  const wf = comfyWorkflows.find((w) => w.file === u.file);
  if (!wf) return alert(`The workflow ${u.label} isn't in workflows/ any more.`);
  if (!confirm(`Upscale this video with ${u.label}?

It's queued on ComfyUI with that workflow's saved settings.`))
    return;
  if (btn) btn.disabled = true;
  try {
    await queueSavedComfyRun(wf, {
      video: { outputUrl: url },
      extra: { upscaleOf: entry.id, upscaleOfOutput: index },
      projectId: entry.projectId || activeProjectId,
    });
    if (btn?.tagName === "BUTTON") {
      const was = btn.innerHTML;
      btn.innerHTML = "Queued!";
      setTimeout(() => (btn.innerHTML = was), 1500);
    }
  } catch (err) {
    alert(err.message || String(err));
  } finally {
    if (btn) btn.disabled = false;
  }
}

// Queue one run of a workflow from its saved settings, without drawing its form.
// `video` ({ outputUrl } or { id }) goes into the first video field, in the form's own
// field order; every other media field gets its saved files, or is pruned when empty.
async function queueSavedComfyRun(wf, { video, extra = {}, projectId }) {
  const getJson = async (u) => {
    const r = await fetch(u);
    const d = await r.json().catch(() => ({}));
    return r.ok && d.code === 200 ? d.data : null;
  };
  const [meta, saved] = await Promise.all([
    getJson(`/api/comfy/workflow-meta?file=${encodeURIComponent(wf.file)}${comfyMetaQuery()}`),
    getJson(`/api/comfy/settings?file=${encodeURIComponent(wf.file)}`),
  ]);
  const s = saved || {};
  const savedMedia = s.__media || {};
  const tokens = meta?.tokens || wf.tokens;
  const upload = async (src) => {
    const res = await fetch("/api/comfy/upload", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(src.outputUrl ? { outputUrl: src.outputUrl } : { id: src.id }),
        comfyInstanceId: comfyInstanceId(),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.data?.filename) throw new Error(data.msg || "Couldn't upload the video to ComfyUI");
    return data.data.filename;
  };

  // The form's fields, in the form's order (see renderComfyControls): numbered media
  // tokens make one series, a lone one is a single field, references come from meta.
  const items = [];
  const series = new Map();
  tokens.forEach((token, scanIndex) => {
    if (token.role) return;
    const type = comfyControlType(token);
    if (!MEDIA_TYPES.has(type)) return items.push({ kind: "scalar", token });
    const m = token.name.match(/^(.*?)(\d+)$/);
    if (!m) return items.push({ kind: "single", type, token, order: token.order, scanIndex });
    const key = `${type}:${m[1]}`;
    let it = series.get(key);
    if (!it) {
      it = { kind: "series", type, base: m[1], entries: [], order: undefined, scanIndex };
      series.set(key, it);
      items.push(it);
    }
    it.entries.push({ token, index: Number(m[2]) });
    if (token.order != null && (it.order == null || token.order < it.order)) it.order = token.order;
  });
  for (const it of items)
    if (it.kind === "series" && it.entries.length === 1) Object.assign(it, { kind: "single", token: it.entries[0].token });
  (meta?.references || []).forEach((ref, i) =>
    items.push({ kind: "reference", type: ref.kind, ref, order: ref.order, scanIndex: 900 + i }),
  );
  items.sort((a, b) => (a.order ?? 1000 + (a.scanIndex ?? 0)) - (b.order ?? 1000 + (b.scanIndex ?? 0)));

  const values = {};
  const prune = [];
  const references = {};
  const mediaIds = { image: [], video: [], audio: [] };
  let placed = false;
  // The files a media field runs with: the card's video for the first video field,
  // else what the form last had there.
  const filesFor = (type, key) => {
    if (type === "video" && !placed) {
      placed = true;
      return [video];
    }
    return (savedMedia[key] || []).filter((m) => m?.id);
  };
  const noteIds = (type, files) => {
    for (const f of files) if (f.id) mediaIds[type]?.push(f.id);
  };
  for (const it of items) {
    if (it.kind === "scalar") {
      const t = it.token;
      if (!(t.name in s)) continue; // never saved: the workflow's own value stands
      values[t.name] =
        s.__after?.[t.name] === "randomize" ? randomSeed() : s[t.name];
    } else if (it.kind === "reference") {
      const files = filesFor(it.type, it.ref.name).slice(0, it.ref.max || 9);
      noteIds(it.type, files);
      references[it.ref.name] = [];
      for (const f of files) references[it.ref.name].push(await upload(f));
    } else if (it.kind === "series") {
      const names = it.entries.sort((a, b) => a.index - b.index).map((e) => e.token.name);
      const files = filesFor(it.type, it.base);
      noteIds(it.type, files);
      for (let i = 0; i < names.length; i++) {
        if (files[i]) values[names[i]] = await upload(files[i]);
        else prune.push(names[i]);
      }
    } else {
      const files = filesFor(it.type, it.token.name).slice(0, 1);
      noteIds(it.type, files);
      if (files[0]) values[it.token.name] = await upload(files[0]);
      else if (it.token.default !== "") values[it.token.name] = it.token.default;
      else prune.push(it.token.name);
    }
  }
  if (!placed) throw new Error(`${wf.name} has no video field to put the video in.`);

  // Wildcards in saved text get fresh picks, as a form run's do.
  const memo = new Map();
  for (const [k, v] of Object.entries(values))
    if (typeof v === "string" && hasPromptTokens(v)) values[k] = resolveWildcards(v, memo);

  const loras = Array.isArray(s.loras) ? s.loras : [];
  const wfMedia = Array.isArray(s.workflowMedia) ? s.workflowMedia : [];
  const bypass = Array.isArray(s.bypass) ? s.bypass : [];
  const input = { model: `comfy:${wf.file}`, workflow: wf.name, values, ...extra };
  if (loras.length) input.loras = loras;
  if (wfMedia.length) input.workflowMedia = wfMedia;
  if (bypass.length) input.bypass = bypass;
  if (typeof values.prompt === "string" && values.prompt.trim()) input.prompt = values.prompt.trim();
  await queueComfyRun(wf, values, prune, mediaIds, input, loras, bypass, {}, null, references, wfMedia, {
    projectId,
    throwErrors: true,
  });
}

// "✂ Crop": opens the image editor on one image of a History card or on a Gallery
// image; saving there adds the crop to the card (or replaces its image). `images` lists
// the card's images as { url, index }; with several, the control is a menu.
function makeCropImageControl(images, { name, projectId, kind, id }, { iconOnly = false } = {}) {
  if (!images.length || typeof openImageEditor !== "function") return null;
  const open = ({ url, index }) =>
    openImageEditor({
      url,
      name: images.length > 1 && index ? `${name}-${index + 1}` : name,
      projectId,
      card: { kind, id, index },
    });
  const title = "Crop this image to a common shape — 1:1, 16:9, 9:16 and more";
  if (images.length === 1) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn-secondary";
    btn.innerHTML = iconOnly ? "✂" : '<span class="btn-ico">✂</span> Crop';
    btn.title = title;
    btn.addEventListener("click", () => open(images[0]));
    return btn;
  }
  const sel = document.createElement("select");
  sel.className = "hist-project";
  sel.title = title;
  const ph = new Option("✂ Crop…", "", true, true);
  ph.disabled = true;
  sel.appendChild(ph);
  images.forEach((img, i) => sel.appendChild(new Option(`Image ${img.index + 1}`, String(i))));
  sel.addEventListener("change", () => {
    const img = images[Number(sel.value)];
    sel.value = "";
    if (img) open(img);
  });
  return sel;
}

// One card of the main Gallery panel: the preview and its details side by side,
// with a row of icon-only actions underneath.
function makeGalleryCard(item) {
  const kind = item.kind || "image"; // older entries predate the kind field
  const card = document.createElement("div");
  card.className = "hist-card gallery-card";

  const thumb = document.createElement("div");
  thumb.className = `hist-thumb gallery-card-thumb${kind === "audio" ? " audio-thumb" : ""}`;
  const media = makeThumbContent(kind, {
    thumb: item.localUrl,
    name: item.name,
  });
  if (kind === "image") media.loading = "lazy";
  thumb.appendChild(media);
  thumb.title = "View full size";
  thumb.addEventListener("click", () =>
    openLightbox(kind, item.localUrl, item.name),
  );

  const top = document.createElement("div");
  top.className = "gallery-card-top";

  // Kind, subject key and date now; size and length are filled in once the media
  // has loaded. (The filename lives in the Edit modal.)
  const meta = document.createElement("div");
  meta.className = "hist-meta";
  const facts = [
    kind[0].toUpperCase() + kind.slice(1),
    item.key ? `@${item.key}` : null,
    item.createdAt ? new Date(item.createdAt).toLocaleDateString() : null,
  ];
  const showFacts = () => (meta.textContent = facts.filter(Boolean).join(" · "));
  showFacts();
  if (kind === "image") {
    media.addEventListener("load", () => {
      facts.push(`${media.naturalWidth}×${media.naturalHeight}`);
      showFacts();
    });
  } else if (kind === "video") {
    media.addEventListener("loadedmetadata", () => {
      facts.push(`${media.videoWidth}×${media.videoHeight}`);
      if (Number.isFinite(media.duration))
        facts.push(`${media.duration.toFixed(1)}s`);
      showFacts();
    });
  }

  const actions = document.createElement("div");
  actions.className = "hist-actions";
  const button = (html, title, onClick) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn-secondary";
    b.innerHTML = html;
    b.title = title;
    b.addEventListener("click", onClick);
    actions.appendChild(b);
    return b;
  };
  button(
    "＋",
    "Use — add to this form's references",
    () => lists[kind].addFromGallery(item),
  );
  button(
    "✎",
    "Edit — filename, subject key and definition",
    () => openGalleryEdit(item),
  );
  if (kind === "video") {
    const edit = makeEditVideoControl(
      [{ url: item.localUrl, index: 0 }],
      { name: item.name, projectId: item.projectId || "default", kind: "gallery", id: item.id },
      { iconOnly: true },
    );
    if (edit) actions.appendChild(edit);
  }
  if (kind === "image" && /\.(png|jpe?g|webp)$/i.test(item.localUrl || "")) {
    const crop = makeCropImageControl(
      [{ url: item.localUrl, index: 0 }],
      { name: item.name, projectId: item.projectId || "default", kind: "gallery", id: item.id },
      { iconOnly: true },
    );
    if (crop) actions.appendChild(crop);
  }

  // move to another project (file physically moves)
  const mv = document.createElement("select");
  mv.className = "hist-project";
  mv.title = "Move to another project";
  const ph = new Option("Move to…", "", true, true);
  ph.disabled = true;
  mv.appendChild(ph);
  fillProjectOptions(mv, { exclude: item.projectId || "default" });
  mv.addEventListener("change", async () => {
    try {
      const res = await fetch(`/api/images/${item.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: mv.value }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.msg || "Move failed");
      loadGallery();
    } catch (err) {
      alert(err.message || String(err));
      mv.value = "";
    }
  });
  actions.appendChild(mv);

  const del = button(
    "🗑",
    "Delete this file from the gallery",
    async () => {
      if (!confirmGalleryDelete(item)) return;
      try {
        await fetch(`/api/images/${item.id}`, { method: "DELETE" });
        loadGallery();
      } catch (err) {
        console.error(err);
      }
    },
  );
  del.classList.add("hist-delete");

  top.append(thumb, meta);
  card.append(top, actions);
  return card;
}

// The gallery Edit modal: shows a file's name and edits its subject key + definition.
// Those live on the gallery file (every prompt using it shares them) — the same pair
// the saved-prompt editor edits.
const galleryEditModal = document.getElementById("galleryEditModal");
const galleryEditKey = document.getElementById("galleryEditKey");
const galleryEditDef = document.getElementById("galleryEditDef");
const galleryEditPreview = document.getElementById("galleryEditPreview");
let galleryEditing = null; // the gallery item open in the modal

function openGalleryEdit(item) {
  galleryEditing = item;
  document.getElementById("galleryEditName").textContent =
    item.name || "(unnamed)";
  // A playable preview: the image itself, or the video/audio with its controls.
  const kind = item.kind || "image";
  const media = document.createElement(kind === "image" ? "img" : kind);
  media.src = item.localUrl;
  if (kind !== "image") media.controls = true;
  galleryEditPreview.replaceChildren(media);
  galleryEditKey.value = item.key ? `@${item.key}` : "";
  galleryEditDef.value = item.definition || "";
  show(galleryEditModal);
  galleryEditKey.focus();
}

function closeGalleryEdit() {
  galleryEditing = null;
  galleryEditPreview.replaceChildren(); // also stops a playing video/audio
  hide(galleryEditModal);
}

async function saveGalleryEdit() {
  if (!galleryEditing) return;
  try {
    const res = await fetch(`/api/images/${galleryEditing.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        key: galleryEditKey.value,
        definition: galleryEditDef.value,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.msg || "Save failed");
    closeGalleryEdit();
    loadGallery();
  } catch (err) {
    alert(err.message || String(err));
  }
}

document
  .getElementById("galleryEditCancel")
  .addEventListener("click", closeGalleryEdit);
document
  .getElementById("galleryEditSave")
  .addEventListener("click", saveGalleryEdit);
galleryEditModal.addEventListener("click", (e) => {
  if (e.target === galleryEditModal) closeGalleryEdit();
});
galleryEditModal.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeGalleryEdit();
  if (e.key === "Enter" && (e.ctrlKey || e.target === galleryEditKey)) {
    e.preventDefault();
    saveGalleryEdit();
  }
});

// --- credits + estimate ------------------------------------------------------
async function loadCredits() {
  try {
    const res = await fetch("/api/credits");
    const data = await res.json();
    // No kie.ai key configured: there's no balance to show, so hide the pill. A real
    // key that fails to load still shows "—", so a broken key stays noticeable.
    kieConfigured = data.configured !== false;
    document
      .getElementById("credits")
      .classList.toggle("hidden", !kieConfigured);
    syncKieAvailability();
    if (typeof data.data === "number") {
      currentCredits = data.data;
      creditsValue.textContent = currentCredits.toLocaleString();
    } else {
      creditsValue.textContent = "—";
    }
  } catch {
    creditsValue.textContent = "—";
  }
  return currentCredits;
}
refreshCredits.addEventListener("click", loadCredits);

// Without a kie.ai key GENie is a ComfyUI-only front-end: the kie.ai models stay listed
// (so it's clear they exist) but disabled, the per-project credit spend is hidden, and
// a selected kie.ai model is dropped, leaving nothing picked.
// Runs once the key status is known and again whenever the workflow list loads.
let kieConfigured = null; // null until /api/credits answers
let kieLocked = false; // the kie.ai models are currently disabled for want of a key
function syncKieAvailability() {
  if (kieConfigured && kieLocked) {
    // A key was just added in ⚙ Settings: switch the models back on, no reload needed.
    kieLocked = false;
    const group = modelSelect.querySelector("optgroup[data-kie]");
    if (group) {
      group.label = "kie.ai API";
      for (const o of group.querySelectorAll("option"))
        o.disabled = isUnavailableModel(o.value);
    }
    document.getElementById("projectCredits").classList.remove("hidden");
    return;
  }
  if (kieConfigured !== false) return;
  kieLocked = true;
  const group = modelSelect.querySelector("optgroup[data-kie]");
  if (group) {
    group.label = "kie.ai API — add a key in ⚙ Settings → Online providers";
    for (const o of group.querySelectorAll("option")) o.disabled = true;
  }
  document.getElementById("projectCredits").classList.add("hidden");
  if (!noModel() && !isComfy()) {
    modelSelect.value = "";
    applyModelUI();
    scheduleComfyStats(0);
  }
}

// --- which ComfyUI server ------------------------------------------------------
// With more than one set up in ⚙ Settings, a picker next to Generate (and its copy in
// the quick bar) chooses where the next run goes. The choice is saved on the server, so
// it's the last one used on every device; the form's model / LoRA lists are re-read
// from the newly picked server, since two ComfyUIs rarely have the same files.
function renderComfyInstancePick() {
  const { instances, activeId } = genSettings.comfy;
  for (const sel of document.querySelectorAll(".comfy-instance-pick")) {
    sel.innerHTML = "";
    for (const i of instances) sel.appendChild(new Option(i.name, i.id));
    sel.value = activeId;
  }
  document
    .getElementById("comfyInstanceField")
    .classList.toggle("hidden", !(isComfy() && instances.length > 1));
}
document.getElementById("comfyInstance").addEventListener("change", async (e) => {
  const id = e.target.value;
  if (!id || id === genSettings.comfy.activeId) return;
  await reloadComfyFormAfter(async () => {
    genSettings.comfy.activeId = id;
    try {
      const res = await fetch("/api/generation/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ comfy: { activeId: id } }),
      });
      const d = await res.json();
      if (res.ok && d.data) genSettings = d.data;
    } catch {
      /* offline — this tab still sends its pick with each run */
    }
  });
});
// Switch servers and redraw the workflow form from the new one. What's in the form is
// saved first, so the redraw doesn't lose unsent edits — except when it was drawn with
// ComfyUI offline: its empty pickers would overwrite the saved choices.
async function reloadComfyFormAfter(change) {
  if (isComfy() && comfyFields.length && !comfyMetaOffline)
    await saveComfySettings(comfyFile());
  await change();
  renderComfyInstancePick();
  if (isComfy()) applyModelUI();
  scheduleComfyStats(0);
}
// ⚙ Settings saved a change (settings-ui.js): new servers, another address, a key.
// `reload`: the picked server's sign-in changed, so its option lists are worth re-asking.
function applyGenSettings(next, reload = false) {
  const was = genSettings.comfy.instances.find((i) => i.id === genSettings.comfy.activeId);
  const now = next.comfy.instances.find((i) => i.id === next.comfy.activeId);
  const moved = reload || was?.url !== now?.url;
  if (moved) return reloadComfyFormAfter(async () => void (genSettings = next)).then(loadCredits);
  genSettings = next;
  renderComfyInstancePick();
  return loadCredits();
}

// How many of the most-recent matching runs feed a price estimate. Estimates are
// built from the LATEST runs (not an all-time average) so they track price
// changes — sales starting or ending — in both directions with no manual reset;
// taking the median of a few shrugs off the billing noise of overlapping runs.
const RECENT_RATE_SAMPLES = 3;

function median(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// The matching history entries, newest first (defensive re-sort — don't rely on
// stored order). `extra` narrows further (e.g. seedream quality tier).
function recentMatches(model, extra = () => true) {
  return historyEntries
    .filter(
      (e) =>
        (e.input?.model || "bytedance/seedance-2") === model &&
        typeof e.costCredits === "number" &&
        e.costCredits > 0 &&
        extra(e),
    )
    .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
}

// credits/sec from the most recent matching runs (video), using effective seconds
// (output duration + reference-video seconds, since video refs appear to bill by
// combined input+output duration). Null until at least one matching run exists.
function ratePerSec(model, resolution, audioOn) {
  const rates = recentMatches(
    model,
    (e) =>
      e.input?.resolution === resolution &&
      // H3 has no generate_audio param, so every run of it is an audio run. Wan
      // 3.0 names the switch `audio`.
      (audioOn === null ||
        ((e.input?.generate_audio ?? e.input?.audio) !== false) === audioOn) &&
      // a 2.5 draft is priced apart from a plain 480p run
      !!e.input?.draft === seedanceDraft() &&
      e.input?.duration > 0,
  )
    .slice(0, RECENT_RATE_SAMPLES)
    .map((e) => e.costCredits / (e.input.duration + (e.refVideoSeconds || 0)));
  return rates.length ? { rate: median(rates), n: rates.length } : null;
}

function updateEstimate() {
  if (noModel()) return; // the estimate is hidden
  const model = modelSelect.value;

  // Video Upscaler: a fixed rate per second of the input video.
  if (isUpscale()) {
    const t =
      UPSCALE_TIERS.find((x) => x.value === resolutionSelect.value) || UPSCALE_TIERS[1];
    const item = lists.video.items.find((i) => i.status === "ready");
    const secs = item ? sentSeconds(item) : null;
    estimateEl.innerHTML =
      secs ?
        `Est. cost: ~<b>${Math.round(secs * t.perSec * 10) / 10}</b> credits (${secs.toFixed(1)} s × ${t.perSec}/s)`
      : `Cost: ${t.perSec} credits per second of video`;
    estimateEl.title = "kie.ai Video Upscaler pricing, billed on the exact clip length";
    return;
  }

  // Image models: flat per-generation cost, learned per model + quality tier.
  if (isSeedream()) {
    const quality = qualitySelect.value;
    const costs = recentMatches(model, (e) => imageTier(e.input) === quality)
      .slice(0, RECENT_RATE_SAMPLES)
      .map((e) => e.costCredits);
    if (!costs.length) {
      estimateEl.textContent = `No estimate yet for ${seedreamLabel(model)} (${quality}) — will measure after a run.`;
      estimateEl.title = "";
      return;
    }
    const est = Math.round(median(costs));
    estimateEl.innerHTML = `Est. cost: ~<b>${est.toLocaleString()}</b> credits${batchCostNote(est)}`;
    estimateEl.title = `Median of your ${costs.length} most recent ${seedreamLabel(model)} run${costs.length > 1 ? "s" : ""} at this quality.`;
    return;
  }

  const resolution = document.getElementById("resolution").value;
  // Kling 4.5: kie.ai publishes a flat rate per second at each resolution.
  if (isKling45()) {
    const rate = KLING45_CREDITS_PER_SEC[resolution];
    const secs = Number(document.getElementById("duration").value) || 0;
    const est = Math.round(rate * secs);
    estimateEl.innerHTML =
      secs > 0 ?
        `Est. cost: ~<b>${est.toLocaleString()}</b> credits (${secs} s × ${rate}/s)${batchCostNote(est)}`
      : `Cost: ${rate} credits per second of video`;
    estimateEl.title = "kie.ai's published Kling 4.5 price (audio included; promotional, may change)";
    return;
  }
  // A HappyWan edit comes out about as long as its reference video.
  const duration =
    happyWanTask() === "edit" ? refVideoSeconds() : (
      Number(document.getElementById("duration").value) || 0
    );
  const audioOn =
    isH3() || isKling() ? null : (
      document.getElementById("generate_audio").checked
    );
  const r = ratePerSec(model, resolution, audioOn);
  if (!r || !(duration > 0)) {
    const label = `${videoModelLabel(model)} at ${resolution}`;
    estimateEl.textContent = `No estimate yet for ${label} — will measure after a run.`;
    estimateEl.title = "";
    return;
  }
  const refSecs = usesRefMedia() ? refVideoSeconds() : 0;
  // (a reference video is billed on every run it's sent with)
  const est = Math.round(r.rate * (duration + refSecs));
  const refNote =
    refSecs > 0 ? ` (incl. ~${Math.round(refSecs)}s video ref)` : "";
  const fileProblems = refFileProblems();
  const overLimit =
    refSecs > refLimits().secs ?
      ` ⚠ video refs exceed the ${refLimits().secs}s total limit`
    : fileProblems.length ? ` ⚠ ${escapeHtmlJs(fileProblems[0])}`
    : "";
  estimateEl.innerHTML = `Est. cost: ~<b>${est.toLocaleString()}</b> credits${refNote}${batchCostNote(est)}${overLimit}`;
  estimateEl.title = `Based on your ${r.n} most recent run${r.n > 1 ? "s" : ""} at this resolution/audio setting (median).`;
}

// " × 4 = ~56" when the ×N counter queues a batch; nothing for a single run.
function batchCostNote(each) {
  const n = queueCount();
  return n > 1 ? ` × ${n} = ~<b>${(each * n).toLocaleString()}</b>` : "";
}

["resolution", "duration"].forEach((id) =>
  document.getElementById(id).addEventListener("input", updateEstimate),
);
document
  .getElementById("generate_audio")
  .addEventListener("change", updateEstimate);
document.getElementById("queueCount").addEventListener("input", updateEstimate);

// Per-model form shaping: Seedance 2 Fast and Mini cap resolution at 720p;
// Seedream 5.0 Lite is image-to-image (no duration/resolution/audio/video, has
// quality, different aspect ratios).
const modelSelect = document.getElementById("model");
// GENie has no default model: nothing is picked until you pick one.
const noModel = () => !modelSelect.value;
// Models kie.ai doesn't offer right now (data-unavailable in index.html). Their code
// stays, so old runs still read properly and they're easy to switch back on.
const isUnavailableModel = (model) =>
  [...modelSelect.options].some(
    (o) => o.value === model && o.hasAttribute("data-unavailable"),
  );

// Model type: your label for the selected model (ComfyUI workflow or API model), and
// the same label on a LoRA marks what it's made for — the LoRA browser matches on it.
// Saved per model server-side (settings/model-types.json); the suggestion list is every
// type in use on models and LoRAs.
const modelTypeInput = document.getElementById("modelType");
const modelTypeStatus = document.getElementById("modelTypeStatus");
let modelTypes = { byModel: {}, types: [] };
async function loadModelTypes() {
  try {
    const r = await fetch("/api/model-types").then((x) => x.json());
    modelTypes = r.data || modelTypes;
  } catch {
    /* offline — the field just starts empty */
  }
  syncModelTypeField();
}

// Suggestions for a model-type box: the types in use, filtered as you type, in the
// same dropdown the app's other pickers use (a native <datalist> renders unstyled).
// Free text stays allowed — a type that isn't listed yet is how a new one starts.
// Picking one sets the box and fires "change" on it.
function attachModelTypeSuggest(input) {
  const root = document.createElement("div");
  root.className = "combo-search";
  input.replaceWith(root);
  input.classList.add("combo-search-input");
  const list = document.createElement("div");
  list.className = "combo-search-list hidden";
  root.append(input, list);
  let matches = [];
  let highlight = -1;
  const isOpen = () => !list.classList.contains("hidden");
  const close = () => list.classList.add("hidden");
  const pick = (t) => {
    input.value = t;
    close();
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };
  function paint(filterText) {
    const f = (filterText || "").trim().toLowerCase();
    matches = modelTypes.types.filter((t) => t.toLowerCase().includes(f));
    if (!modelTypes.types.length) return close(); // nothing to suggest yet
    list.replaceChildren();
    if (!matches.length) {
      const none = document.createElement("div");
      none.className = "combo-search-empty";
      none.textContent = "New type — saved as typed";
      list.appendChild(none);
    }
    matches.forEach((t, i) => {
      const item = document.createElement("div");
      item.className = "combo-search-item";
      if (sameModelType(t, input.value)) item.classList.add("selected");
      if (i === highlight) item.classList.add("active");
      item.textContent = t;
      item.addEventListener("mousedown", (e) => {
        e.preventDefault(); // keep focus, beat the blur
        pick(t);
      });
      list.appendChild(item);
    });
    list.classList.remove("hidden");
    if (highlight >= 0)
      list.children[highlight]?.scrollIntoView({ block: "nearest" });
  }
  // On open, list everything; typing narrows it.
  const open = () => {
    highlight = -1;
    paint("");
  };
  input.addEventListener("focus", open);
  input.addEventListener("click", () => isOpen() || open());
  input.addEventListener("input", () => {
    highlight = -1;
    paint(input.value);
  });
  input.addEventListener("blur", () => setTimeout(close, 100));
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!isOpen()) return open();
      highlight = Math.min(highlight + 1, matches.length - 1);
      paint(input.value);
    } else if (e.key === "ArrowUp" && isOpen()) {
      e.preventDefault();
      highlight = Math.max(highlight - 1, 0);
      paint(input.value);
    } else if (e.key === "Enter" && isOpen() && highlight >= 0) {
      e.preventDefault();
      e.stopImmediatePropagation(); // picking isn't the box's own Enter (save/submit)
      pick(matches[highlight]);
    } else if (e.key === "Escape" && isOpen()) {
      e.preventDefault();
      e.stopPropagation(); // close the list, not the modal around it
      close();
    }
  });
}
const currentModelType = () => modelTypes.byModel[modelSelect.value] || "";
// Same label regardless of case/spacing, so "minimax h3" matches "MiniMax H3".
const sameModelType = (a, b) =>
  !!a &&
  String(a).trim().toLowerCase() === String(b ?? "").trim().toLowerCase();
function syncModelTypeField() {
  if (document.activeElement !== modelTypeInput)
    modelTypeInput.value = currentModelType();
}
async function saveModelType() {
  const model = modelSelect.value;
  const type = modelTypeInput.value.trim().replace(/\s+/g, " ");
  if (type === currentModelType()) return;
  // Reuse an existing spelling, so one type isn't split across "Flux" and "flux".
  const known = modelTypes.types.find((t) => sameModelType(t, type));
  try {
    const r = await fetch(
      `/api/model-types?model=${encodeURIComponent(model)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: known || type }),
      },
    ).then((x) => x.json());
    if (r.code !== 200) throw new Error(r.msg || "save failed");
    modelTypeStatus.textContent = "saved";
    setTimeout(() => (modelTypeStatus.textContent = ""), 1500);
    await loadModelTypes();
    modelTypeInput.value = currentModelType();
  } catch (err) {
    modelTypeStatus.textContent = `not saved: ${err.message || err}`;
  }
}
attachModelTypeSuggest(modelTypeInput);
attachModelTypeSuggest(document.getElementById("loraInfoType"));
modelTypeInput.addEventListener("change", saveModelType);
modelTypeInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    modelTypeInput.blur(); // fires "change" → saves
  }
});
loadModelTypes();

const resolutionSelect = document.getElementById("resolution");
const qualitySelect = document.getElementById("quality");
const aspectSelect = document.getElementById("aspect_ratio");

const VIDEO_ASPECTS = ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9"];
// The Seedance video models and H3 reference-to-video add an "adaptive" ratio.
const VIDEO_ASPECTS_ADAPTIVE = [
  "adaptive",
  "16:9",
  "4:3",
  "1:1",
  "3:4",
  "9:16",
  "21:9",
];
const IMAGE_ASPECTS = [
  "1:1",
  "4:3",
  "3:4",
  "16:9",
  "9:16",
  "2:3",
  "3:2",
  "21:9",
];

// Output-format options by output medium: [value, label].
const IMAGE_FORMATS = [
  ["png", "PNG"],
  ["jpeg", "JPEG"],
];
const VIDEO_FORMATS = [
  ["mp4", "mp4"],
  ["mov", "mov"],
];

// Resolution options by model family: [value, label]. Seedance uses the familiar
// ladder; MiniMax H3 has its own two-tier naming and rejects anything else.
const SEEDANCE_RESOLUTIONS = [
  ["480p", "480p"],
  ["720p", "720p"],
  ["1080p", "1080p"],
  ["4k", "4K"],
];
const H3_RESOLUTIONS = [
  ["768P", "768p"],
  ["2K", "2K"],
];
const KLING_RESOLUTIONS = [
  ["720p", "720p"],
  ["1080p", "1080p"],
];
// Kling 4.5 Preview: 480p or 1080p (its default).
const KLING45_RESOLUTIONS = [
  ["480p", "480p"],
  ["1080p", "1080p"],
];
// Wan 3.0's enum is the same ladder in capitals.
const WAN_RESOLUTIONS = [
  ["480P", "480p"],
  ["720P", "720p"],
  ["1080P", "1080p"],
];

const isSeedream = () => modelSelect.value.startsWith("seedream/");
const is25 = () => modelSelect.value === "bytedance/seedance-2-5";
// MiniMax H3 (Hailuo 03) — kie.ai splits it into one model id per generation mode,
// so the mode is the model choice rather than a toggle inside one model.
const isH3 = () => modelSelect.value.startsWith("minimax-h3/");
const isH3T2V = () => modelSelect.value === "minimax-h3/text-to-video";
const isH3I2V = () => modelSelect.value === "minimax-h3/image-to-video";
const isH3Ref = () => modelSelect.value === "minimax-h3/reference-to-video";
// Kling 4.0 — also one model id per mode. Reference-to-video takes images, videos and
// voices (sent from the reference audio list); keyframe-to-video takes a first frame,
// middle keyframes (sent from the reference image list, in order) and a last frame.
const isKling = () => modelSelect.value.startsWith("kling-4.0/");
const isKlingRef = () => modelSelect.value === "kling-4.0/reference-to-video";
const isKlingKey = () => modelSelect.value === "kling-4.0/keyframe-to-video";
// Kling 4.5 Preview — a separate family from 4.0 with a much plainer form:
// text-to-video (prompt only) and image-to-video (a required first frame, optional
// last frame, no aspect_ratio). No references, no @ mentions, audio always on.
const isKling45 = () => modelSelect.value.startsWith("kling-4.5-preview/");
const isKling45T2V = () => modelSelect.value === "kling-4.5-preview/text-to-video";
const isKling45I2V = () => modelSelect.value === "kling-4.5-preview/image-to-video";
// kie.ai's published Kling 4.5 price per second of output, by resolution (audio included).
const KLING45_CREDITS_PER_SEC = { "480p": 8.8, "1080p": 35.4 };
// Wan 3.0 (standard and the faster Prime) — one model id for every mode, Seedance-style
// field names, and the same references-or-frames choice as Seedance 2.5.
const isWan = () => modelSelect.value.startsWith("wan/3-0-video");
// HappyWan (standard and Prime) — Wan 3.0's form with roomier limits (45s, 50 images),
// a 21:9 ratio, mp4/mov output, and a "task" for its reference video: edit or extend it.
const isHappyWan = () => modelSelect.value.startsWith("happywan/");
const isWanFamily = () => isWan() || isHappyWan();
const happyWanTaskSelect = document.getElementById("reference_task_type");
// The task as it's sent: only reference mode has one ("auto" lets the model decide).
const happyWanTask = () =>
  isHappyWan() && !usesFrames() ? happyWanTaskSelect.value : "auto";
// kie.ai Video Upscaler — the form shrinks to one video plus a resolution tier.
const isUpscale = () => modelSelect.value === UPSCALE_MODEL;
// Local ComfyUI workflows are selected as `comfy:<file.json>`.
const isComfy = () => modelSelect.value.startsWith("comfy:");
const comfyFile = () => modelSelect.value.slice("comfy:".length);
// Every Seedance video model (2.5 / 2 / Fast / Mini) exposes first/last-frame
// inputs; 2.5-only extras (mp4/mov, adaptive, 30s, return_last_frame) stay on is25.
const isSeedanceVideo = () =>
  modelSelect.value.startsWith("bytedance/seedance-");

// Seedance makes reference images and first/last frames mutually exclusive (the
// API rejects mixing them), so a toggle picks which set is active. Only the active
// set is shown and sent. `frameMode()` is the raw toggle; `usesFrames()` is true
// only when a Seedance video model is active AND the toggle is on frames.
function frameMode() {
  return (
    document.querySelector('input[name="imageSource"]:checked')?.value || "refs"
  );
}
// H3 image-to-video has no reference-image alternative — it is always the frame form.
const usesFrames = () =>
  isH3I2V() ||
  isKling45I2V() ||
  isKlingKey() ||
  ((isSeedanceVideo() || isWanFamily()) && frameMode() === "frames");
// Models whose first/last-frame mode shuts out every reference (video and audio too)
// and (HappyWan aside, which takes a last frame alone) needs a first frame for any
// last frame.
const framesExcludeAllRefs = () => is25() || isWanFamily();
// Which reference fields the active model+mode actually sends. Image models take
// neither; H3 takes video/audio only in reference-to-video, and takes reference
// images in that mode alone too.
// Seedance 2.5 (and Wan 3.0) go further than the other Seedance models: their
// first/last-frame mode excludes reference video and audio too, not just images.
const usesRefMedia = () =>
  !isSeedream() &&
  (!isH3() || isH3Ref()) &&
  !isKling45() &&
  !isKlingKey() &&
  !(framesExcludeAllRefs() && usesFrames());
// Kling keyframe-to-video uses the image list for its middle keyframes.
const usesRefImages = () =>
  !isT2I() && !isH3T2V() && !isKling45() && (isKlingKey() || !usesFrames());
const isI2I = () =>
  isSeedream() && modelSelect.value.endsWith("-image-to-image");
const isT2I = () =>
  isSeedream() && modelSelect.value.endsWith("-text-to-image");
// all seedream variants end in "-to-image"; video models never do
const isImageOutput = (model) => (model || "").includes("-to-image");

// Highest resolution each video model supports. The dropdown lists 480p/720p/
// 1080p/4k; options above a model's ceiling are disabled. Seedance 2.5 tops out
// at 1080p (kie.ai's "4K" is marketing — the API's resolution enum stops at
// 1080p); Fast and Mini cap at 720p; the standard model reaches 4k. Anything not
// listed is treated as uncapped (4k).
const RESOLUTION_ORDER = ["480p", "720p", "1080p", "4k"];
const MAX_RESOLUTION = {
  "bytedance/seedance-2-5": "1080p",
  "bytedance/seedance-2-fast": "720p",
  "bytedance/seedance-2-mini": "720p",
};

// Models whose aspect_ratio list includes "adaptive": every Seedance video model per
// the kie.ai docs, and H3 reference-to-video (which defaults to it); H3
// text-to-video does not offer it.
const hasAdaptiveAspect = () => isSeedanceVideo() || isH3Ref();
// Kling 4.0 has its own short list, with "auto" (follow the references/frames).
const KLING_ASPECTS = ["auto", "16:9", "9:16", "1:1", "21:9"];
// Kling 4.5 text-to-video: "auto" (a ratio named in the prompt, else 16:9) plus six.
const KLING45_ASPECTS = ["auto", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"];
// Wan 3.0: adaptive (its default) plus five fixed ratios — no 21:9.
const WAN_ASPECTS = ["adaptive", "16:9", "4:3", "1:1", "3:4", "9:16"];
// HappyWan: the same, plus 21:9.
const HAPPYWAN_ASPECTS = ["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"];

// Reference-media limits per model: how many of each kind, the total seconds of
// reference video (and of audio), and the per-video size. Seedance 2.5 is far
// roomier than the rest, which all share the 2.0 numbers (H3 reference-to-video too).
// Per file: `clipSecs` is each video/audio clip's [min, max] length, `audioMB` the
// audio size cap, and (where the docs give them) `side` the video's [min, max] pixel
// side and `aspect` its [min, max] width/height ratio.
const REF_LIMITS_25 = {
  image: 30, video: 10, audio: 10, secs: 30, videoMB: 200, audioMB: 15,
  clipSecs: [2, 30],
};
const REF_LIMITS = {
  image: 9, video: 3, audio: 3, secs: 15, videoMB: 50, audioMB: 15,
  clipSecs: [2, 15],
};
// MiniMax H3 reference-to-video: the 2.0 numbers plus a frame-size range.
const REF_LIMITS_H3 = { ...REF_LIMITS, side: [256, 5760], aspect: [0.4, 2.5] };
// Kling 4.0: 10 images, 5 videos (10MB each, 2–30s each, 30s total), 3 voices;
// keyframe-to-video takes up to 8 middle keyframes.
const REF_LIMITS_KLING = {
  image: 10, video: 5, audio: 3, secs: 30, videoMB: 10, audioMB: 15,
  clipSecs: [2, 30],
};
const REF_LIMITS_KLING_KEY = { ...REF_LIMITS_KLING, image: 8 };
// Wan 3.0: 10 images, 5 videos (100MB each) and 5 audio clips, each 1–15s and each
// kind ≤ 15s total; video sides 240–4096px.
const REF_LIMITS_WAN = {
  image: 10, video: 5, audio: 5, secs: 15, videoMB: 100, audioMB: 15,
  clipSecs: [1, 15], side: [240, 4096],
};
// HappyWan: 50 images, 10 videos (100MB each) and 10 audio clips, each 2–45s and each
// kind ≤ 45s total; video sides 240–4096px.
const REF_LIMITS_HAPPYWAN = {
  image: 50, video: 10, audio: 10, secs: 45, videoMB: 100, audioMB: 15,
  clipSecs: [2, 45], side: [240, 4096],
};
const refLimits = () =>
  is25() ? REF_LIMITS_25
  : isKlingRef() ? REF_LIMITS_KLING
  : isKlingKey() ? REF_LIMITS_KLING_KEY
  : isHappyWan() ? REF_LIMITS_HAPPYWAN
  : isWan() ? REF_LIMITS_WAN
  : isH3Ref() ? REF_LIMITS_H3
  : REF_LIMITS;

// Each ready reference video/audio file that breaks the model's per-file limits
// (length, size, frame size), as one message per file. Files not yet probed, or
// whose metadata couldn't be read, pass — kie.ai will say if they're wrong.
function refFileProblems() {
  if (!usesRefMedia()) return [];
  const lim = refLimits();
  const out = [];
  const fmtSecs = (s) => String(Number(s.toFixed(1))); // 15.08 → "15.1", not "15"
  // Kling's audio list is voices, whose limits aren't documented — videos only there.
  for (const kind of isKling() ? ["video"] : ["video", "audio"]) {
    lists[kind].items
      .filter((i) => i.status === "ready")
      .forEach((i, n) => {
        const name = `${kind === "video" ? "Video" : "Audio"} ${n + 1}${i.name && !/^https?:/.test(i.name) ? ` (${i.name})` : ""}`;
        // A trimmed video is judged by the part that's sent.
        const s = kind === "video" ? sentSeconds(i) : i.durationSec;
        const trimmed = kind === "video" && i.durationSec > 0 && s < i.durationSec;
        if (lim.clipSecs && s > 0) {
          const [lo, hi] = lim.clipSecs;
          if (s < lo || s > hi)
            out.push(
              trimmed ?
                `${name} is trimmed to its last ${fmtSecs(s)}s — this model takes ${lo}–${hi}s per clip.`
              : `${name} is ${fmtSecs(s)}s long — this model takes ${lo}–${hi}s per clip.`,
            );
        }
        const capMB = kind === "video" ? lim.videoMB : lim.audioMB;
        // A trimmed clip is re-encoded, so its size is only known after the cut — skip it.
        if (capMB && !trimmed && i.bytes > capMB * 1024 * 1024)
          out.push(`${name} is ${(i.bytes / 1024 / 1024).toFixed(1)}MB — this model takes at most ${capMB}MB per file.`);
        if (kind === "video" && i.width > 0 && i.height > 0) {
          const dims = `${i.width}×${i.height}`;
          if (lim.side) {
            const [lo, hi] = lim.side;
            if (Math.min(i.width, i.height) < lo || Math.max(i.width, i.height) > hi)
              out.push(`${name} is ${dims} — each side must be ${lo}–${hi}px.`);
          }
          if (lim.aspect) {
            const [lo, hi] = lim.aspect;
            const r = i.width / i.height;
            if (r < lo || r > hi)
              out.push(`${name} is ${dims} (aspect ${r.toFixed(2)}) — this model takes ${lo}–${hi}.`);
          }
        }
      });
  }
  return out;
}

// Seedance 2.5 draft mode: a 480p preview whose task id can be finalized at 1080p
// (bytedance/seedance-2-5-draft) within 7 days. Not the History "draft" tag.
const seedanceDraftEl = document.getElementById("seedance_draft");
const seedanceDraft = () => is25() && seedanceDraftEl.checked;
const DRAFT_FINAL_MODEL = "bytedance/seedance-2-5-draft";
// kie.ai Video Upscaler: one video in, the same clip out at a target resolution box
// (1080P / 2K / 4K; aspect, fps and length kept). Billed per second of input.
const UPSCALE_MODEL = "video/upscale";
const UPSCALE_TIERS = [
  { value: "1080P", label: "1080p", perSec: 1.5 },
  { value: "2K", label: "2K", perSec: 3 },
  { value: "4K", label: "4K", perSec: 6 },
];
const DRAFT_VALID_MS = 7 * 24 * 60 * 60 * 1000;

// Seedance 2 Fast and Mini only accept web_search for text-to-video, so it is left
// off a run that carries any reference or keyframe.
const webSearchT2VOnly = () =>
  modelSelect.value === "bytedance/seedance-2-fast" ||
  modelSelect.value === "bytedance/seedance-2-mini";
function hasActiveMedia() {
  const ready = (kind) => lists[kind].items.some((i) => i.status === "ready");
  return (
    (usesRefImages() && ready("image")) ||
    (usesRefMedia() && (ready("video") || ready("audio"))) ||
    (usesFrames() && (ready("firstFrame") || ready("lastFrame")))
  );
}
// Index into RESOLUTION_ORDER of the current model's ceiling (default: 4k).
const maxResolutionIndex = () =>
  RESOLUTION_ORDER.indexOf(MAX_RESOLUTION[modelSelect.value] || "4k");

// Short suffix distinguishing the non-standard video variants in labels.
const VIDEO_VARIANT_LABEL = {
  "bytedance/seedance-2-5": "2.5",
  "bytedance/seedance-2-fast": "Fast",
  "bytedance/seedance-2-mini": "Mini",
  "minimax-h3/text-to-video": "H3 t2v",
  "minimax-h3/image-to-video": "H3 i2v",
  "minimax-h3/reference-to-video": "H3 ref2v",
  "kling-4.0/reference-to-video": "Kling 4 ref2v",
  "kling-4.0/keyframe-to-video": "Kling 4 keyframes",
  "kling-4.5-preview/text-to-video": "Kling 4.5 t2v",
  "kling-4.5-preview/image-to-video": "Kling 4.5 i2v",
  "wan/3-0-video": "Wan 3",
  "wan/3-0-video-prime": "Wan 3 Prime",
  "happywan/video": "HappyWan",
  "happywan/video-prime": "HappyWan Prime",
  "magi-2/text-to-video": "Magi 2 t2v",
  "magi-2/image-to-video": "Magi 2 i2v",
  "magi-2/reference-to-video": "Magi 2 ref2v",
  "bytedance/seedance-2-5-draft": "2.5 from draft",
  "video/upscale": "Upscaled",
};

// Full display name for a video model id.
function videoModelLabel(model) {
  if ((model || "").startsWith("minimax-h3/")) {
    return `MiniMax H3 (${model.slice("minimax-h3/".length)})`;
  }
  if ((model || "").startsWith("kling-4.0/")) {
    return `Kling 4.0 (${model.slice("kling-4.0/".length)})`;
  }
  if ((model || "").startsWith("kling-4.5-preview/")) {
    return `Kling 4.5 (${model.slice("kling-4.5-preview/".length)})`;
  }
  if (model === "wan/3-0-video") return "Wan 3.0";
  if (model === "wan/3-0-video-prime") return "Wan 3.0 Prime";
  if (model === "happywan/video") return "HappyWan";
  if (model === "happywan/video-prime") return "HappyWan Prime";
  // Magi 2 was withdrawn from kie.ai; kept so past runs still show their model.
  if ((model || "").startsWith("magi-2/")) {
    return `Magi 2 (${model.slice("magi-2/".length)})`;
  }
  if (model === "bytedance/seedance-2-5") return "Seedance 2.5";
  if (model === DRAFT_FINAL_MODEL) return "Seedance 2.5 (from draft)";
  if (model === UPSCALE_MODEL) return "Video Upscaler";
  if (model === "bytedance/seedance-2-fast") return "Seedance 2 Fast";
  if (model === "bytedance/seedance-2-mini") return "Seedance 2 Mini";
  return "Seedance 2";
}

// Short display name for a seedream model id, e.g. "Seedream Pro".
function seedreamLabel(model) {
  const m = model || "";
  return (
    m.includes("5-5-") ? "Seedream 5.5"
    : m.includes("5-pro") ? "Seedream Pro"
    : "Seedream Lite"
  );
}

// Only the Pro variants document the output_format parameter.
const isSeedreamPro = () => isSeedream() && modelSelect.value.includes("5-pro");
// Seedream 5.5 swaps the basic/high quality for a `size` tier (1K-3K, default 2K)
// and adds `background` (auto / transparent / opaque); its image-to-image also takes
// an `auto` aspect ratio (the default), which 3K doesn't allow.
const isSeedream55 = () => modelSelect.value.startsWith("seedream/5-5-");
const hasImageFormat = () => isSeedreamPro() || isSeedream55();
const SEEDREAM55_SIZES = [
  ["1K", "1K"],
  ["1.5K", "1.5K"],
  ["2K", "2K"],
  ["3K", "3K (~8 MP)"],
];
// A Seedream run's quality/size tier as the form shows it (5.5 sends `size`).
function imageTier(input) {
  return (
    input?.size ||
    input?.quality ||
    (String(input?.model || "").includes("5-5-") ? "2K" : "basic")
  );
}

// Quality tiers resolve to different output sizes per family:
// Lite: basic=2K, high=4K.  Pro: basic=1K, high=2K.
const QUALITY_LABELS = {
  lite: { basic: "Basic (2K)", high: "High (4K)" },
  pro: { basic: "Basic (1K)", high: "High (2K)" },
};

// Fill the quality select for the active Seedream family: basic/high (Lite, Pro)
// or the 5.5 size tiers. Keeps the current choice when the new set has it.
function setQualityLabels() {
  const s55 = isSeedream55();
  document.getElementById("qualityLabel").textContent = s55 ? "Size" : "Quality";
  const tier = modelSelect.value.includes("5-pro") ? "pro" : "lite";
  const values =
    s55 ? SEEDREAM55_SIZES : (
      ["basic", "high"].map((v) => [v, QUALITY_LABELS[tier][v]])
    );
  const cur = qualitySelect.value;
  qualitySelect.innerHTML = "";
  for (const [v, label] of values) qualitySelect.appendChild(new Option(label, v));
  qualitySelect.value =
    values.some(([v]) => v === cur) ? cur
    : s55 ? "2K"
    : "basic";
}

function setAspectOptions(values, preferred = "16:9") {
  const cur = aspectSelect.value;
  aspectSelect.innerHTML = "";
  for (const v of values) aspectSelect.appendChild(new Option(v, v));
  aspectSelect.value =
    values.includes(cur) ? cur
    : values.includes(preferred) ? preferred
    : values[0];
}

// Repopulate the resolution select for the active model family. Keeps the current
// choice when the new family still offers it, otherwise falls back to `def`.
function setResolutionOptions(values, def) {
  const cur = resolutionSelect.value;
  resolutionSelect.innerHTML = "";
  for (const [v, label] of values)
    resolutionSelect.appendChild(new Option(label, v));
  resolutionSelect.value = values.some(([v]) => v === cur) ? cur : def;
}

// Repopulate the output-format select for the active output medium.
const outputFormatSelect = document.getElementById("output_format");
function setFormatOptions(values, def) {
  const cur = outputFormatSelect.value;
  outputFormatSelect.innerHTML = "";
  for (const [v, label] of values)
    outputFormatSelect.appendChild(new Option(label, v));
  outputFormatSelect.value = values.some(([v]) => v === cur) ? cur : def;
}

// kie.ai form fields hidden entirely when a local ComfyUI workflow is selected.
const KIE_FIELDS = [
  "promptField",
  "imageSourceField",
  "imageField",
  "firstFrameField",
  "lastFrameField",
  "videoField",
  "audioField",
  "optionsRow",
  "checksRow",
];

// The kie.ai form's choices, remembered per model. Each model family has its own
// resolutions and aspect ratios, so without this a reload — or a trip to another model
// and back — puts them back to the defaults. Kept on the server (/api/settings), so
// the phone and every other browser open the form as it was left.
const KIE_FORM_FIELDS = [
  "reference_task_type",
  "resolution",
  "aspect_ratio",
  "quality",
  "output_format",
  "background",
  "duration",
];
let kieForm = serverSettings.kieForm || {}; // model id → { field id: value }
let kieFormModel = null; // the model the form was last restored for
function putAppSettings(body) {
  fetch("/api/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => {});
}
function saveKieForm() {
  if (isComfy() || noModel()) return;
  const values = Object.fromEntries(
    KIE_FORM_FIELDS.map((id) => [id, document.getElementById(id).value]),
  );
  if (JSON.stringify(kieForm[modelSelect.value]) === JSON.stringify(values))
    return;
  kieForm[modelSelect.value] = values;
  putAppSettings({ kieForm: { [modelSelect.value]: values } });
}
// The server's copy of the shared settings, again, whenever this tab is looked at
// (settings.js gave the first) — they may have been changed from another device
// meanwhile. The form is refilled only if the current model's choices changed there.
async function loadAppSettings() {
  let d;
  try {
    d = (await (await fetch("/api/settings")).json()).data || {};
  } catch {
    return; // offline or signed out — keep what we have
  }
  const model = modelSelect.value;
  const changed =
    JSON.stringify(d.kieForm?.[model]) !== JSON.stringify(kieForm[model]);
  kieForm = d.kieForm || {};
  Object.assign(prefs, d.prefs || {}); // read on the next load (the open tab keeps its own view)
  if (changed && !isComfy()) {
    kieFormModel = null;
    applyModelUI();
  }
  updateEstimate();
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) loadAppSettings();
});
// On arriving at a model: its remembered choices, where the model still offers them.
function restoreKieForm() {
  if (kieFormModel === modelSelect.value) return;
  kieFormModel = modelSelect.value;
  const saved = kieForm[modelSelect.value];
  if (!saved) return;
  for (const id of KIE_FORM_FIELDS) {
    const el = document.getElementById(id);
    const v = saved[id];
    if (v == null || v === "") continue;
    if (
      el.tagName === "SELECT" &&
      ![...el.options].some((o) => o.value === v && !o.disabled)
    )
      continue;
    el.value = v;
  }
}
for (const id of KIE_FORM_FIELDS)
  document.getElementById(id).addEventListener("change", saveKieForm);

function applyModelUI() {
  const comfy = isComfy();
  syncModelTypeField();
  document.getElementById("modelTypeField").classList.toggle("hidden", noModel());
  const cc = document.getElementById("comfyControls");
  cc.classList.toggle("hidden", !comfy);
  cc.classList.toggle("comfy-grid", comfy);
  document
    .getElementById("previewMethodField")
    .classList.toggle("hidden", !comfy);
  // Generate's ▾ half is for ComfyUI workflows (Save settings).
  document.getElementById("genMoreBtn").classList.toggle("hidden", !comfy);
  document.getElementById("genSplit").classList.toggle("has-menu", comfy);
  if (!comfy) document.getElementById("genMoreMenu").classList.add("hidden");
  renderComfyInstancePick();
  // One video in, one out — a batch count means nothing to the upscaler.
  document.getElementById("queueCountField").classList.toggle("hidden", isUpscale());
  document.getElementById("videoLabel").textContent =
    isUpscale() ? "Video to upscale" : "Reference videos";
  if (comfy) {
    // Swap the whole kie.ai form for the recognized workflow controls.
    for (const id of KIE_FIELDS)
      document.getElementById(id).classList.add("hidden");
    estimateEl.classList.add("hidden");
    kieFormModel = null; // coming back to a kie.ai model restores its choices
    comfyRenderPromise = renderComfyControls(); // async (fetches ComfyUI options); awaited on re-import
    comfyRenderPromise.then(syncPromptTabs, () => {}); // saved-prompts panel → the workflow's prompt
    syncPromptTabs(); // meanwhile, off the (now hidden) kie.ai prompt
    updateModelChrome();
    return;
  }
  // Nothing picked yet: just the Model picker, until there's a form to shape.
  for (const id of KIE_FIELDS)
    document.getElementById(id).classList.toggle("hidden", noModel());
  estimateEl.classList.toggle("hidden", noModel());
  if (noModel()) {
    kieFormModel = null;
    updateModelChrome();
    syncPromptTabs();
    return;
  }

  if (isUpscale()) {
    for (const id of KIE_FIELDS)
      document
        .getElementById(id)
        .classList.toggle("hidden", id !== "videoField" && id !== "optionsRow");
    for (const id of ["qualityField", "formatField", "aspectField", "durationField"])
      document.getElementById(id).classList.add("hidden");
    document.getElementById("resolutionField").classList.remove("hidden");
    document.getElementById("videoHint").textContent =
      "(one video — MP4, MOV or MKV, ≤ 50MB, ≤ 60s; aspect, fps and length are kept)";
    setResolutionOptions(
      UPSCALE_TIERS.map((t) => [t.value, `${t.label} (${t.perSec} credits/s)`]),
      "2K",
    );
    resolutionSelect.disabled = false;
    restoreKieForm();
    updateEstimate();
    updateModelChrome();
    syncPromptTabs();
    return;
  }

  const seedream = isSeedream();
  const maxResIdx = maxResolutionIndex();
  const frames = is25();
  const h3 = isH3();
  const kling = isKling();
  const kling45 = isKling45();
  const wan = isWanFamily();
  const happy = isHappyWan();
  // Reference video/audio belong to Seedance and to H3's reference-to-video only.
  for (const id of ["videoField", "audioField"]) {
    document.getElementById(id).classList.toggle("hidden", !usesRefMedia());
  }
  for (const id of ["resolutionField", "durationField"]) {
    document.getElementById(id).classList.toggle("hidden", seedream);
  }
  // H3 and Kling generate audio natively and document neither web_search nor
  // nsfw_checker. Wan 3.0 has an audio switch and the checker, but no web_search.
  document
    .getElementById("genAudioField")
    .classList.toggle("hidden", seedream || h3 || kling || kling45);
  document
    .getElementById("webSearchField")
    .classList.toggle("hidden", seedream || h3 || kling || kling45 || wan);
  document
    .getElementById("nsfwField")
    .classList.toggle("hidden", h3 || kling || kling45);
  document
    .getElementById("keepSoundField")
    .classList.toggle("hidden", !isKlingRef());
  document
    .getElementById("seedanceDraftField")
    .classList.toggle("hidden", !frames);
  document.getElementById("webSearchField").title =
    webSearchT2VOnly() ?
      "Text-to-video only on this model — left off when references or frames are attached"
    : "";
  // The reference limits and the exclusivity rule differ by model (2.5 vs the rest).
  const lim = refLimits();
  document.getElementById("imageSourceHint").textContent =
    framesExcludeAllRefs() ?
      "(references — images, video, audio — and first/last frames can't be combined)"
    : "(reference images and first/last frames can't be combined)";
  document.getElementById("videoHint").textContent =
    `(up to ${lim.video}, total ≤ ${lim.secs}s, ≤ ${lim.videoMB}MB each)`;
  document.getElementById("audioHint").textContent =
    isKlingRef() ?
      `(up to ${lim.audio}, sent as voices — mention as @voice_1, @voice_2 …)`
    : `(up to ${lim.audio}, total ≤ ${lim.secs}s, ≤ 15MB each)`;
  document.getElementById("audioLabel").textContent =
    isKlingRef() ? "Voices" : "Reference audio";
  document.getElementById("imageLabel").textContent =
    isKlingKey() ? "Middle keyframes" : "Reference images";
  // ...and sits between the first and last frame there.
  document
    .getElementById(isKlingKey() ? "lastFrameField" : "firstFrameField")
    .before(document.getElementById("imageField"));
  document.getElementById("imageHint").textContent =
    isKlingKey() ?
      `(in order, up to ${lim.image} — mention as @keyframe_1 …; the frames are @first_frame / @last_frame)`
    : isKlingRef() ?
      `(up to ${lim.image} — mention as @image_1, @image_2 …; videos as @video_1 …)`
    : is25() ?
      `(up to ${lim.image} — mention as @Image1, @Image2 …; videos @Video1 …, audio @Audio1 …)`
    : wan ?
      `(up to ${lim.image} — mention as Image1, Image2 …; videos Video1 …, audio Audio1 …)`
    : "(drag files or URLs in, or click to browse)";
  // H3 and Kling 4.5 image-to-video take no aspect_ratio — the frames decide it.
  document
    .getElementById("aspectField")
    .classList.toggle("hidden", isH3I2V() || isKling45I2V());
  // Seedance video models make reference images and first/last frames mutually
  // exclusive, so a toggle chooses which set is shown. `refsHidden` hides
  // reference images (text-to-image, or any Seedance model in frames mode); the
  // frame dropzones show only in that mode. "return last frame" is a 2.5-only
  // output option. H3 needs no toggle: its mode is the model id.
  const seedanceVideo = isSeedanceVideo();
  const framesMode = usesFrames();
  const refsHidden = !usesRefImages();
  document
    .getElementById("imageSourceField")
    .classList.toggle("hidden", !seedanceVideo && !wan);
  document.getElementById("imageField").classList.toggle("hidden", refsHidden);
  document.getElementById("qualityField").classList.toggle("hidden", !seedream);
  for (const id of ["firstFrameField", "lastFrameField"]) {
    document.getElementById(id).classList.toggle("hidden", !framesMode);
  }
  document
    .getElementById("returnLastFrameField")
    .classList.toggle("hidden", !frames);
  document
    .getElementById("backgroundField")
    .classList.toggle("hidden", !isSeedream55());
  // Output format applies to Seedream Pro / 5.5 (png/jpeg) and to Seedance 2.5 and
  // HappyWan (mp4/mov).
  const showFormat = hasImageFormat() || frames || happy;
  document
    .getElementById("formatField")
    .classList.toggle("hidden", !showFormat);
  // HappyWan's task belongs to its reference mode (frames have none).
  document
    .getElementById("happyWanTaskField")
    .classList.toggle("hidden", !happy || framesMode);
  if (frames || happy) setFormatOptions(VIDEO_FORMATS, "mp4");
  else if (hasImageFormat()) setFormatOptions(IMAGE_FORMATS, "png");
  if (seedream) setQualityLabels();
  const s55i2i = isSeedream55() && isI2I();
  setAspectOptions(
    s55i2i ? ["auto", ...IMAGE_ASPECTS]
    : seedream ? IMAGE_ASPECTS
    : kling ? KLING_ASPECTS
    : kling45 ? KLING45_ASPECTS
    : happy ? HAPPYWAN_ASPECTS
    : wan ? WAN_ASPECTS
    : hasAdaptiveAspect() ? VIDEO_ASPECTS_ADAPTIVE
    : VIDEO_ASPECTS,
    // 2.5, H3 reference-to-video and Wan 3.0 document adaptive as the default
    frames || isH3Ref() || wan ? "adaptive"
    : kling || kling45 || s55i2i ? "auto"
    : "16:9",
  );
  if (h3) {
    setResolutionOptions(H3_RESOLUTIONS, "2K");
  } else if (kling) {
    setResolutionOptions(KLING_RESOLUTIONS, "720p");
  } else if (kling45) {
    setResolutionOptions(KLING45_RESOLUTIONS, "1080p");
  } else if (wan) {
    setResolutionOptions(WAN_RESOLUTIONS, "720P");
  } else {
    setResolutionOptions(SEEDANCE_RESOLUTIONS, "720p");
    // Disable any resolution above this model's ceiling; if the current selection
    // is now disabled, drop to the highest allowed option.
    for (const opt of resolutionSelect.options) {
      opt.disabled = RESOLUTION_ORDER.indexOf(opt.value) > maxResIdx;
    }
    if (RESOLUTION_ORDER.indexOf(resolutionSelect.value) > maxResIdx) {
      resolutionSelect.value = RESOLUTION_ORDER[maxResIdx];
    }
  }
  restoreKieForm();
  // A 2.5 draft is 480p only, and can't return its last frame.
  const draft = seedanceDraft();
  if (draft) resolutionSelect.value = "480p";
  resolutionSelect.disabled = draft;
  document.getElementById("return_last_frame").disabled = draft;
  // Seedance 2.5, Kling 4.0 and Wan 3.0 allow up to 30s (Kling from 3s, Wan from
  // 2s); the other video models cap at 15s.
  const durInput = document.getElementById("duration");
  // HappyWan and Kling 4.5 go to 45s (Kling 4.5 from 3s).
  durInput.min = wan ? 2 : kling || kling45 ? 3 : 4;
  durInput.max = happy || kling45 ? 45 : frames || kling || wan ? 30 : 15;
  if (Number(durInput.value) > Number(durInput.max))
    durInput.value = durInput.max;
  syncHappyWanTask();
  updatePromptCount(); // the cap depends on the selected model
  updateEstimate();
  updateModelChrome();
  syncPromptTabs(); // saved-prompts panel → the kie.ai prompt
}

// HappyWan's edit and extend keep the source video's shape (aspect_ratio must be
// adaptive), and an edit keeps its length too (duration is sent as -1): show both as
// fixed while such a task is picked.
function syncHappyWanTask() {
  const task = happyWanTask();
  const fixedShape = task === "edit" || task === "extend";
  if (fixedShape) aspectSelect.value = "adaptive";
  aspectSelect.disabled = fixedShape;
  aspectSelect.title = fixedShape ? "Edit and extend follow the reference video's aspect ratio" : "";
  const durInput = document.getElementById("duration");
  durInput.disabled = task === "edit";
  durInput.title = task === "edit" ? "An edit comes out about as long as the reference video" : "";
}
happyWanTaskSelect.addEventListener("change", () => {
  syncHappyWanTask();
  updateEstimate();
});

// Retitle the page and the Generate button for the selected model.
function updateModelChrome() {
  if (noModel()) {
    document.getElementById("pageTitle").textContent = "GENie";
    document.getElementById("pageSub").textContent = "Choose a model to start";
    document.title = "GENie";
    submitBtn.textContent = "Generate";
    return;
  }
  const label = modelSelect.options[modelSelect.selectedIndex].textContent
    .replace(/\s*\(.*\)$/, "")
    .trim();
  if (isComfy()) {
    setBreakableText(document.getElementById("pageTitle"), label);
    document.getElementById("pageSub").textContent =
      `Run ${label} on your local ComfyUI`;
    document.title = `GENie — ${label}`;
    submitBtn.textContent = "Generate";
    return;
  }
  if (isUpscale()) {
    document.getElementById("pageTitle").textContent = "Video Upscaler";
    document.getElementById("pageSub").textContent =
      "Upscale a video to 1080p, 2K or 4K with kie.ai";
    document.title = "GENie — Video Upscaler";
    submitBtn.textContent = "Upscale Video";
    return;
  }
  const image = isSeedream();
  const medium = image ? "image" : "video";
  document.getElementById("pageTitle").textContent = label;
  document.getElementById("pageSub").textContent =
    `Generate ${medium} with the ${label} model`;
  document.title = `GENie — ${label}`;
  submitBtn.textContent = image ? "Generate Image" : "Generate Video";
}

// Set `el`'s text with a line-break opportunity after each _ - / . so a workflow name
// like "MiniMax_H3_Ref2Video_Custom" wraps between its parts on a narrow screen
// rather than mid-word.
function setBreakableText(el, text) {
  el.textContent = "";
  for (const part of String(text).split(/(?<=[_\-/.])/)) {
    if (el.childNodes.length) el.appendChild(document.createElement("wbr"));
    el.appendChild(document.createTextNode(part));
  }
}
const MODEL_KEY = "seedance_last_model";
// --- continuation --------------------------------------------------------------
// A workflow can tag two tokens `; continue.in` / `; continue.out`; the server then
// hands each run an opaque integer and records which run it continued. GENie never
// learns what the number means — that's the workflow's business.
//
// `armedContinuation` is the intent for the *next* Generate, set by a history card's
// Continue or Re-roll. Cleared whenever the form is repopulated from elsewhere, so a
// plain Re-import can't leave one attached to an unrelated run.
const continueBanner = document.getElementById("continueBanner");
let armedContinuation = null; // { parentId, from, into|null, file, label }

function renderContinueBanner() {
  if (!armedContinuation) return hide(continueBanner);
  continueBanner.textContent =
    armedContinuation.into ?
      `↻ Redoing ${armedContinuation.label} in place — a new seed was rolled. `
    : `⛓ Continuing from ${armedContinuation.label} — a new seed was rolled. `;
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "btn-secondary";
  cancel.textContent = "Cancel";
  cancel.addEventListener("click", disarmContinuation);
  continueBanner.appendChild(cancel);
  show(continueBanner);
}

function disarmContinuation() {
  if (!armedContinuation) return;
  armedContinuation = null;
  for (const f of comfyFields) f.lock?.(false);
  renderContinueBanner();
}

// Arm after the form has been repopulated: reroll the seed (reusing it under
// near-identical conditioning just reproduces the parent), then lock any pinned
// values the parent recorded so they can't drift between the two runs.
function armContinuation(state, parentValues) {
  armedContinuation = state;
  for (const f of comfyFields) {
    if (typeof f.advance === "function" && typeof f.set === "function")
      f.set(randomSeed());
  }
  for (const f of comfyFields) {
    if (f.pin && f.name in (parentValues || {})) f.lock?.(true);
  }
  renderContinueBanner();
}

// --- carry prompt + references across model switches ------------------------------
// The kie.ai form and each ComfyUI workflow's controls are separate forms, so switching
// models (e.g. a low-res local MiniMax H3 draft → the H3 API for the final) would
// otherwise leave the prompt and references behind. While the prompt's lock is on
// (the default), a switch copies them into the newly shown form. Only these travel:
// resolution, duration, etc. mean different things per model/workflow.
const CARRY_KEY = "genie_carry_on_switch";
let carryOnSwitch = getPref(CARRY_KEY) !== "0";
const CARRY_KINDS = ["image", "video", "audio"];
let carrySeq = 0; // the latest switch; an older one's late ComfyUI render doesn't apply

// A ComfyUI text token that is the positive prompt (tokenized workflows name it freely).
function isCarryPromptName(name) {
  return /prompt|positive/i.test(name) && !/negative/i.test(name);
}

function paintCarryLock(btn) {
  btn.textContent = carryOnSwitch ? "🔒" : "🔓";
  btn.classList.toggle("on", carryOnSwitch);
  btn.setAttribute("aria-pressed", String(carryOnSwitch));
  btn.title =
    carryOnSwitch ?
      "Locked: the prompt and reference media come with you when you switch models. Click to unlock."
    : "Unlocked: switching models leaves the prompt and reference media behind. Click to lock.";
}

function makeCarryLock(btn = document.createElement("button")) {
  btn.type = "button";
  btn.classList.add("link-btn", "carry-lock");
  paintCarryLock(btn);
  btn.addEventListener("click", () => {
    carryOnSwitch = !carryOnSwitch;
    setPref(CARRY_KEY, carryOnSwitch ? "1" : "0");
    document.querySelectorAll(".carry-lock").forEach(paintCarryLock);
  });
  return btn;
}
makeCarryLock(document.getElementById("carryLock"));

// Read the prompt + references from the form currently on screen. Called before the
// switch re-shapes anything, so the DOM still reflects the model being left (which is
// why this goes by what's shown rather than by modelSelect, already the new value).
// `media[kind]` is present only when the form had files of that kind, so an empty (or
// missing) field never wipes the destination's — the same rule as an empty prompt.
function snapshotCarry() {
  const media = {};
  if (!comfyControlsEl.classList.contains("hidden")) {
    for (const f of comfyFields) {
      if (
        !CARRY_KINDS.includes(f.mediaKind) ||
        typeof f.peekMedia !== "function"
      )
        continue;
      const peek = f.peekMedia();
      // In field order, History outputs (＋ Img ref) included — peekMedia has gallery files only.
      const files =
        typeof f.sources === "function" ?
          f.sources()
            .map((s) => (s.outputUrl ? s : peek.find((m) => m.id === s.id)))
            .filter(Boolean)
        : peek;
      if (files.length) (media[f.mediaKind] ||= []).push(...files);
    }
    const p = comfyFields.find((f) => f.isPrompt);
    return { prompt: p ? String(p.peek() ?? "") : null, media, urlOnly: 0 };
  }
  // A list this model hides (e.g. reference images in Seedance frames mode) isn't in use.
  const fieldFor = {
    image: "imageField",
    video: "videoField",
    audio: "audioField",
  };
  let urlOnly = 0; // hosted-URL references with no saved file (a local run can't use them)
  for (const kind of CARRY_KINDS) {
    if (document.getElementById(fieldFor[kind]).classList.contains("hidden"))
      continue;
    const ready = lists[kind].items.filter((i) => i.status === "ready");
    urlOnly += ready.filter((i) => !i.localId && !i.outputUrl).length;
    const files = ready
      .filter((i) => i.localId || i.outputUrl)
      .map((i) =>
        i.outputUrl ?
          { outputUrl: i.outputUrl, url: i.thumb, name: i.name } // a History output (＋ Img ref)
        : { id: i.localId, url: i.thumb, name: i.name, tail: i.tailSec || 0 },
      );
    if (files.length) media[kind] = files;
  }
  return { prompt: promptEl.value, media, urlOnly };
}

// Write a snapshot into the form now on screen (after any saved workflow settings, so
// what you carried wins). An empty prompt never overwrites one that's there.
function applyCarry(snap) {
  const prompt = snap.prompt?.trim() ? snap.prompt : null;
  if (isComfy()) {
    const p = comfyFields.find((f) => f.isPrompt);
    if (p && prompt != null) p.set(prompt);
    for (const kind of CARRY_KINDS) {
      if (!snap.media[kind]) continue;
      // Spread across this workflow's fields of the kind, in order (like a re-import).
      let queue = snap.media[kind];
      for (const f of comfyFields) {
        if (f.mediaKind !== kind || typeof f.setMedia !== "function") continue;
        f.setMedia(queue.slice(0, f.capacity || 1));
        queue = queue.slice(f.capacity || 1);
      }
    }
    refreshComfyRefTags();
    if (snap.urlOnly) {
      setError(
        `${snap.urlOnly} URL reference${snap.urlOnly === 1 ? " wasn't" : "s weren't"} carried over — ` +
          `local workflows need a saved file.`,
      );
    }
    return;
  }
  if (prompt != null) {
    promptEl.value = prompt;
    updatePromptCount();
  }
  // Loaded even into a list this model hides (e.g. H3 text-to-video): the kie.ai form
  // keeps it for the next model that takes references, and hidden lists aren't sent.
  for (const kind of CARRY_KINDS) {
    if (!snap.media[kind]) continue;
    lists[kind].items = [];
    for (const m of snap.media[kind]) {
      if (m.outputUrl) lists[kind].addOutput({ url: m.outputUrl, name: m.name });
      else
        lists[kind].addFromGallery({
          id: m.id,
          localUrl: m.url,
          name: m.name,
          tail: m.tail,
        });
    }
    lists[kind].render();
  }
  updateEstimate();
}

modelSelect.addEventListener("change", async () => {
  disarmContinuation(); // the controls it referred to are about to be rebuilt
  // kie.ai → kie.ai shares one form, so there's nothing to carry.
  const leavingComfy = !comfyControlsEl.classList.contains("hidden");
  const snap =
    carryOnSwitch && (leavingComfy || isComfy()) ? snapshotCarry() : null;
  const seq = ++carrySeq;
  applyModelUI();
  if (snap) {
    if (isComfy()) await comfyRenderPromise; // controls + saved settings first
    if (seq === carrySeq) applyCarry(snap);
  }
  scheduleComfyStats(0); // show/hide the host-stats strip promptly on model switch
  syncPromptTabs(); // e.g. the MiniMax template button
  setPref(MODEL_KEY, modelSelect.value);
});
qualitySelect.addEventListener("change", updateEstimate);

// Switching the 2.5 image-source toggle re-shapes which reference set is shown.
document
  .querySelectorAll('input[name="imageSource"]')
  .forEach((r) =>
    r.addEventListener("change", () => {
      applyModelUI();
      syncPromptTabs(); // the Seedance template follows the mode
    }),
  );
// The 2.5 draft switch pins the resolution to 480p (and back).
seedanceDraftEl.addEventListener("change", applyModelUI);

// =========================================================================
// ComfyUI: local workflows chosen from the model dropdown. Each workflow's
// recognized nodes become form controls (see node_types/); on Generate we upload
// any image inputs, post to the server, and reuse the job-card + history flow.
// See docs/COMFYUI.md.
// =========================================================================
let comfyWorkflows = [];
const comfyControlsEl = document.getElementById("comfyControls");
let comfyFields = []; // [{ name, getValue() }] for the active workflow
let comfyMetaOffline = false; // the form was drawn without ComfyUI's option lists
let comfyLoraControl = null; // the dynamic-LoRA section for the active workflow
let comfyBypassControl = null; // enable/disable toggles for bypassable patch nodes
let comfyRenderPromise = null; // resolves when the active workflow's controls are built

const escapeHtmlJs = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );

// Load the workflow list and (re)build the "Local · ComfyUI" dropdown group.
async function loadWorkflows() {
  try {
    const res = await fetch("/api/workflows");
    comfyWorkflows = (await res.json()).data || [];
  } catch {
    comfyWorkflows = [];
  }
  // Removing the picked workflow's option would make the browser pick some other model.
  const hadComfy = isComfy();
  if (hadComfy) modelSelect.value = "";
  modelSelect.querySelector("optgroup[data-comfy]")?.remove();
  if (comfyWorkflows.length) {
    const group = document.createElement("optgroup");
    group.label = "Local · ComfyUI";
    group.setAttribute("data-comfy", "");
    for (const w of comfyWorkflows) {
      const opt = new Option(
        w.error ? `${w.name} (invalid JSON)` : w.name,
        `comfy:${w.file}`,
      );
      opt.disabled = !!w.error;
      group.appendChild(opt);
    }
    modelSelect.prepend(group); // local workflows list first, above the kie.ai API group
  }
  restoreLastModel(); // now that comfy options exist, reselect the last-used model
  if (hadComfy && noModel()) applyModelUI(); // its workflow is gone: clear its form
  syncKieAvailability(); // no kie.ai key: fall back to a ComfyUI workflow if needed
  // History cards read `comfyWorkflows` to decide whether a run can be continued, and
  // this fetch races the history one at startup. Lose that race and every card renders
  // against an empty list, so the Continue / Re-roll buttons are missing until
  // something else happens to re-render — the chain tag still shows, which makes it
  // look like the run is chained but uncontinuable. Re-render once the list is in.
  if (historyEntries.length) renderHistory(historyEntries);
}

// Reselect the last-used model (base or comfy:) if it's still a valid option.
function restoreLastModel() {
  const last = getPref(MODEL_KEY);
  if (!last || last === modelSelect.value) return;
  const opt = [...modelSelect.options].find(
    (o) => o.value === last && !o.disabled,
  );
  if (!opt) return;
  modelSelect.value = last;
  applyModelUI();
}

// A combo is a "file picker" (checkpoint/VAE/CLIP/LoRA selector) when its choices
// are model filenames — those belong in the ComfyUI Settings drawer. Plain enum
// combos (sampler_name, scheduler) have no file extension and stay in the main form.
function isFilePickerCombo(token) {
  return (token.comboOptions || []).some((o) =>
    /\.(safetensors|ckpt|pt|pth|bin|gguf|onnx|sft)$/i.test(String(o)),
  );
}

// Choose a control type from a token's name/options. Media checks are ordered
// audio → video → image so "ref_video_audio" (a video's audio track) reads as audio.
function comfyControlType(token) {
  if (token.options?.length) return "select";
  const n = token.name.toLowerCase();
  const key = (token.inputKey || "").toLowerCase();
  // A BOOLEAN input (from /object_info), or one the node_types entry declares a toggle.
  if (token.bool || token.control === "toggle") return "toggle";
  if (/prompt/.test(n)) return "textarea";
  // Online, /object_info is authoritative. A combo is a dropdown of installed
  // choices (checkpoints, LoRAs, VAEs, samplers, schedulers) — UNLESS it's an
  // uploadable media input (LoadImage.image, VHS_LoadVideo.video), which carries
  // `uploadKind` and gets the upload dropzone instead.
  if (token.combo) return token.uploadKind || "select";
  if (token.num) return "number";
  // A recognized control's declared kind beats guessing from its name, which misfires
  // on names like "spectrum_audio_blend_weight" (not an audio upload).
  if (token.control === "number") return "number";
  if (token.control === "text") return token.multiline ? "textarea" : "text";
  if (token.control === "combo") return "text"; // choices unavailable (offline / node not installed)
  // Offline / non-combo fallback by name. A model-file selector input (vae_name,
  // ckpt_name, unet_name, lora_name, clip_name, …) is never a media upload even if
  // its token name contains "video"/"audio" (e.g. `video_vae`).
  const isModelField =
    /_name$/.test(key) ||
    /^(ckpt|unet|vae|lora|clip|model|control_net|style_model|gligen)/.test(key);
  if (!isModelField) {
    if (/audio/.test(n)) return "audio";
    if (/video/.test(n)) return "video";
    if (/(image|img|frame|photo|picture)/.test(n)) return "image";
  }
  if (
    /(seed|steps|cfg|width|height|length|duration|fps|frames|count|denoise|strength|scale|megapixel|batch)/.test(
      n,
    ) ||
    (token.default !== "" && !Number.isNaN(Number(token.default)))
  )
    return "number";
  return "text";
}

// Media control types share one factory (image/video/audio).
const MEDIA_TYPES = new Set(["image", "video", "audio"]);

// Token width hint → columns of a 12-col grid. Prompt always spans full; media and
// scalars default to full unless the token declares a width (e.g. "; 1/4").
const WIDTH_SPAN = {
  "1/2": 6,
  "1/3": 4,
  "1/4": 3,
  "2/3": 8,
  "3/4": 9,
  full: 12,
  1: 12,
};
function comfySpan(token, type) {
  if (type === "textarea") return 12;
  return WIDTH_SPAN[token.width] || 12;
}

const prettyLabel = (name) =>
  name.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
const randomSeed = () => Math.floor(Math.random() * 2 ** 31);

// A single-media (image/video/audio) control. Dropped files are saved to the
// project gallery (same store the kie.ai side uses) so they're reusable and
// included in exports; you can also pick an existing gallery item of that kind.
// At generate time the chosen file is pushed into ComfyUI's input folder by id.
const MEDIA_ARTICLE = {
  image: "an image",
  video: "a video",
  audio: "an audio file",
};
// --- reference labels --------------------------------------------------------
// MiniMax H3 labels references by *presentation* order, not by field: images, then
// for each reference video its soundtrack's <Audio j> (only when that loader's
// soundtrack is wired) immediately before its <Video k>, then standalone audio. So a
// wired soundtrack claims an audio number and a separately attached audio file is
// <Audio 2> — which is invisible in the form unless we show it. Server sends
// `refLabelScheme` so this node-specific rule is only applied where it holds.
let comfyRefLabelScheme = null;

// The per-slot tag for each media field, in presentation order. A wired soundtrack
// takes an audio number without a thumbnail of its own.
function comfyRefTags() {
  const counts = { picture: 0, video: 0, audio: 0 };
  const perField = new Map(); // field -> [tag, …] aligned with its filled slots
  const fieldsOfKind = (kind) =>
    comfyFields.filter((f) => f.mediaKind === kind && f.filledMedia);

  // Qwen Image numbers its pictures <image1>, <image2>, …; it takes nothing else.
  const pictureTag =
    comfyRefLabelScheme === "qwen_image" ?
      (n) => `<image${n}>`
    : (n) => `<Picture ${n}>`;
  for (const f of fieldsOfKind("image")) {
    perField.set(
      f,
      f.filledMedia().map(() => pictureTag(++counts.picture)),
    );
  }
  for (const f of fieldsOfKind("video")) {
    const tags = [];
    f.filledMedia().forEach((item, i) => {
      if (f.soundtrackAt?.(i)) counts.audio++; // the soundtrack's <Audio j> comes first
      tags.push(`<Video ${++counts.video}>`);
    });
    perField.set(f, tags);
  }
  for (const f of fieldsOfKind("audio")) {
    perField.set(
      f,
      f.filledMedia().map(() => `<Audio ${++counts.audio}>`),
    );
  }
  return perField;
}

// Write the real tags onto the thumbnails. Called from every media field's render, so
// it must not itself trigger a re-render.
function refreshComfyRefTags() {
  syncComfyDefaultNotes(); // what the run falls back to depends on what's filled
  for (const update of comfyPreviewUpdaters) update(); // a size read from the source file
  if (!comfyRefLabelScheme) return;
  for (const [f, tags] of comfyRefTags()) {
    const labels = f.el.querySelectorAll(".dropzone .thumb.ready .img-label");
    tags.forEach((t, i) => {
      if (labels[i]) labels[i].textContent = t;
    });
  }
}

// --- reference-video tails ---------------------------------------------------
// "Use only the last N seconds of this reference." Reference frames are re-injected
// on every sampling step, so trimming a reference to the part that matters (its tail,
// when continuing a shot) is the cheapest way to shorten a run. The server turns the
// seconds into a frame-exact skip on that reference's loader; here we preview what
// the model will actually see, because the kept frame count snaps *down* to the
// loader's grid — MiniMax H3 drops reference frames from the end to reach its 17k+5
// grid, which on a continuation would discard the newest frames.
const videoProbeCache = new Map(); // gallery id → {fps, frames, duration} | null

async function probeGalleryVideo(id) {
  if (!id) return null;
  if (videoProbeCache.has(id)) return videoProbeCache.get(id);
  let probe = null;
  try {
    const res = await fetch(`/api/comfy/probe?id=${encodeURIComponent(id)}`);
    const data = await res.json();
    if (res.ok && data.data?.frames) probe = data.data;
  } catch {
    /* leave null — the server falls back to the whole clip and says so */
  }
  videoProbeCache.set(id, probe);
  return probe;
}

// Largest frame count ≤ keep that lands on the loader's grid (mirrors the server).
function snapTailFrames(keep, grid) {
  if (!Array.isArray(grid) || grid.length !== 2) return keep;
  const [k, r] = grid;
  const rem = ((r % k) + k) % k;
  const snapped = keep - (((keep % k) - rem + k) % k);
  return snapped >= rem && snapped > 0 ? snapped : rem || k;
}

// What the model sees for a given tail request, as text for the row's hint.
function tailHint(seconds, probe, grid) {
  if (!probe) return "length unknown — the whole clip will be used";
  const total = `of ${probe.duration.toFixed(1)}s`;
  if (!(seconds > 0)) return `${total} · whole clip (${probe.frames} frames)`;
  const keep = snapTailFrames(
    Math.min(probe.frames, Math.max(1, Math.round(seconds * probe.fps))),
    grid,
  );
  if (keep >= probe.frames)
    return `${total} · whole clip (${probe.frames} frames)`;
  return `${total} → last ${keep} frames (${(keep / probe.fps).toFixed(1)}s)`;
}

// One "use last N sec" row for a reference video. Updates its own hint as you type
// and reports the value back through onInput.
function makeTailRow({ label, seconds, probe, grid, onInput }) {
  const row = document.createElement("div");
  row.className = "tail-row";
  const name = document.createElement("span");
  name.className = "tail-name";
  name.textContent = label;
  const wrap = document.createElement("label");
  wrap.className = "inline tail-input";
  const input = document.createElement("input");
  input.type = "number";
  input.min = "0";
  input.step = "0.5";
  input.placeholder = "0";
  input.title =
    "Seconds from the end of the clip to use as the reference. 0 or blank = the whole clip.";
  if (seconds > 0) input.value = String(seconds);
  wrap.append(
    document.createTextNode("use last "),
    input,
    document.createTextNode(" sec"),
  );
  const hint = document.createElement("span");
  hint.className = "hint";
  hint.textContent = tailHint(seconds, probe, grid);
  input.addEventListener("input", () => {
    const v = Number(input.value) || 0;
    hint.textContent = tailHint(v, probe, grid);
    onInput(v);
  });
  row.append(name, wrap, hint);
  return row;
}

function makeComfyMedia(token, mediaKind) {
  const field = document.createElement("div");
  field.className = "field";
  field.innerHTML =
    `<div class="field-head"><span>${escapeHtmlJs(prettyLabel(token.name))}</span>` +
    `<button type="button" class="link-btn hidden">Clear</button></div>` +
    `<div class="dropzone"><div class="thumbs"></div>` +
    `<p class="dz-hint">Drop ${MEDIA_ARTICLE[mediaKind]} here or <span class="browse">browse</span></p>` +
    `<input type="file" accept="${mediaKind}/*" hidden /></div>` +
    `<div class="media-tails"></div>` +
    `<details class="gallery-wrap comfy-gallery"><summary>Pick from gallery</summary>` +
    `<p class="dz-hint gallery-empty">No saved ${mediaKind}s here yet.</p>` +
    `<div class="thumbs gallery"></div></details>`;
  const dz = field.querySelector(".dropzone");
  const thumbs = field.querySelector(".thumbs");
  const clearBtn = field.querySelector(".link-btn");
  const fileInput = field.querySelector("input[type=file]");
  const galleryWrap = field.querySelector(".comfy-gallery");
  const galleryThumbs = field.querySelector(".gallery");
  const galleryEmptyEl = field.querySelector(".gallery-empty");

  // source: { id, url, name } from a saved gallery item (dropped files get saved
  // there first). uploadedRef caches the ComfyUI filename after one upload.
  let source = null,
    uploadedRef = null;

  const previewThumb = (url, name, withLabel = false) => {
    const div = document.createElement("div");
    div.className = `thumb ready${mediaKind === "audio" ? " audio-thumb" : ""}`;
    div.appendChild(makeThumbContent(mediaKind, { thumb: url, name }));
    if (withLabel) {
      // filled by refreshComfyRefTags when the workflow uses a known label scheme
      const lab = document.createElement("span");
      lab.className = "img-label";
      div.appendChild(lab);
    }
    return div;
  };
  // Per-file "use last N sec", when this reference's loader can skip frames.
  const tailsEl = field.querySelector(".media-tails");
  let tailSec = 0,
    probe;
  const renderTail = () => {
    tailsEl.innerHTML = "";
    if (!token.tail || !source) return;
    if (source.id && probe === undefined) {
      probe = null; // probe once per file; null until it lands
      probeGalleryVideo(source.id).then((p) => {
        probe = p;
        renderTail();
      });
    }
    tailsEl.appendChild(
      makeTailRow({
        label: prettyLabel(token.name),
        seconds: tailSec,
        probe: probe || null,
        grid: token.tail.grid || null,
        onInput: (v) => {
          tailSec = v;
        },
      }),
    );
  };
  const render = () => {
    thumbs.innerHTML = "";
    clearBtn.classList.toggle("hidden", !source);
    if (source) thumbs.appendChild(previewThumb(source.url, source.name, true));
    renderTail();
    refreshComfyRefTags();
  };
  const setSource = (s) => {
    source = s;
    uploadedRef = null;
    probe = undefined;
    render();
  };

  // Save a dropped/browsed file into the project gallery, then use it.
  const take = (file) => {
    if (!file || !file.type.startsWith(`${mediaKind}/`)) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const res = await fetch("/api/upload", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            base64Data: reader.result,
            fileName: file.name,
            projectId: activeProjectId,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.image?.id)
          throw new Error(data.msg || "Save failed");
        setSource({
          id: data.image.id,
          url: data.image.localUrl || reader.result,
          name: data.image.name,
        });
        loadGallery(); // refresh the shared + per-control galleries
      } catch (err) {
        console.error(err);
        setError(`Couldn't save ${file.name}: ${err.message || err}`);
      }
    };
    reader.readAsDataURL(file);
  };

  // Populate the picker with this project's saved media of this kind when opened.
  const scopeSel = makeGalleryScopeSelect(() => renderGalleryPicker());
  galleryEmptyEl.before(scopeSel);
  const renderGalleryPicker = () => {
    scopeSel.refresh();
    galleryThumbs.innerHTML = "";
    const items = galleryItems.filter(
      (i) => (i.kind || "image") === mediaKind && galleryPickShows(i),
    );
    galleryEmptyEl.classList.toggle("hidden", items.length > 0);
    for (const item of items) {
      galleryThumbs.appendChild(
        makeGalleryThumb(item, {
          title: galleryPickTitle(item, "click to use"),
          onPick: (it) => {
            setSource({ id: it.id, url: it.localUrl, name: it.name });
            galleryWrap.open = false;
          },
          refresh: renderGalleryPicker,
        }),
      );
    }
  };

  dz.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    take(fileInput.files[0]);
    fileInput.value = "";
  });
  ["dragenter", "dragover"].forEach((e) =>
    dz.addEventListener(e, (ev) => {
      ev.preventDefault();
      dz.classList.add("dragover");
    }),
  );
  ["dragleave", "drop"].forEach((e) =>
    dz.addEventListener(e, (ev) => {
      ev.preventDefault();
      dz.classList.remove("dragover");
    }),
  );
  dz.addEventListener("drop", (ev) => {
    if (ev.dataTransfer.files?.length) take(ev.dataTransfer.files[0]);
  });
  clearBtn.addEventListener("click", () => setSource(null));
  galleryWrap.addEventListener("toggle", () => {
    if (galleryWrap.open) renderGalleryPicker();
  });

  return {
    el: field,
    name: token.name,
    isMedia: true,
    mediaKind,
    mediaKey: token.name,
    filledMedia: () => (source ? [{ name: source.name }] : []),
    soundtrackAt: () => !!token.soundtrack,
    capacity: 1,
    hasDefault: token.default !== "",
    set() {}, // a scalar value can't fill a media control — skip on scalar prefill
    // Restore a previously-used file (last-used defaults, or history re-import).
    setMedia(arr) {
      const it = (arr || [])[0];
      setSource(it && it.id ? { id: it.id, url: it.url, name: it.name } : null);
      tailSec = Number(it?.tail) || 0;
      renderTail();
    },
    // One saved file from History's "＋ Video ref", in place of whatever the field held
    // (a workflow's Source Video). Reference lists take theirs through addMedia instead.
    replaceMedia(item) {
      if (!item?.id) return false;
      setSource({ id: item.id, url: item.url, name: item.name });
      tailSec = 0;
      renderTail();
      return true;
    },
    setTails(byToken) {
      const seconds = Number(byToken?.[token.name]?.seconds);
      if (seconds > 0) {
        tailSec = seconds;
        renderTail();
      }
    },
    peekMedia: () => {
      if (!source) return [];
      const m = { id: source.id, url: source.url, name: source.name };
      if (tailSec > 0) m.tail = tailSec; // remembered per-file reference tail
      return [m];
    },
    tailSpec: () =>
      tailSec > 0 && source?.id ?
        { [token.name]: { seconds: tailSec, id: source.id } }
      : {},
    localId: () => source?.id || null,
    async getValue() {
      if (!source) return token.default || "";
      if (uploadedRef) return uploadedRef;
      const res = await fetch("/api/comfy/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: source.id, comfyInstanceId: comfyInstanceId() }),
      });
      const data = await res.json();
      if (!res.ok || !data.data?.filename)
        throw new Error(data.msg || `Failed to upload ${token.name}`);
      uploadedRef = data.data.filename;
      return uploadedRef;
    },
  };
}

// Live readouts a node section's `preview` asks for (node_types: group.preview), worked
// out from that section's own controls and redrawn as they change; shown in the
// section and beside its title (so it reads while collapsed). Kinds:
// - "resolution": the width × height a Resolution Selector outputs.
// - "scale_total_pixels": the size Scale Image to Total Pixels resizes the source to —
//   which depends on the source's own size, read from the form's first video (else
//   image) field, so it says so until one is added.
function attachComfyPreviews(tokens) {
  const specs = new Map(); // group key → { spec, names: { inputKey → control name } }
  for (const t of tokens) {
    const spec = t.group?.preview;
    if (!spec) continue;
    const key = String(t.group.key);
    const s = specs.get(key) || { spec, names: {} };
    if (t.inputKey) s.names[t.inputKey] = t.name;
    specs.set(key, s);
  }
  for (const [key, { spec, names }] of specs) {
    const details = comfyControlsEl.querySelector(`details[data-group-key="${CSS.escape(key)}"]`);
    const body = details?.querySelector(".comfy-node-group-body");
    const compute = COMFY_PREVIEWS[spec.kind];
    // Offline tokens carry no input keys, so there's nothing to compute from.
    if (!body || !compute || !names[spec.megapixels]) continue;
    const read = (input, fallback) => {
      const f = comfyFields.find((x) => x.name === names[spec[input]]);
      const v = f && typeof f.peek === "function" ? f.peek() : undefined;
      return v === undefined || v === "" ? fallback : v;
    };
    const line = document.createElement("p");
    line.className = "comfy-preview";
    line.style.gridColumn = "span 12";
    body.appendChild(line);
    const badge = document.createElement("span");
    badge.className = "comfy-preview-badge";
    details.querySelector("summary")?.firstChild?.after(badge);
    let seq = 0;
    const update = async () => {
      const mine = ++seq;
      const r = await compute(read);
      if (mine !== seq || !line.isConnected) return; // a newer change, or the form was redrawn
      line.textContent = r.text;
      badge.textContent = r.size ? ` · ${r.size.width} × ${r.size.height}` : "";
    };
    body.addEventListener("input", update);
    body.addEventListener("change", update);
    details.addEventListener("click", (e) => {
      if (e.target.closest(".comfy-group-reset")) setTimeout(update, 0); // Reset rewrites the fields
    });
    update();
    comfyPreviewUpdaters.push(update);
  }
}
// Redrawn after saved settings fill the fields (prefillComfyControls) and when a media
// field's files change (refreshComfyRefTags).
let comfyPreviewUpdaters = [];

const mpText = (sz) =>
  `${sz.width} × ${sz.height} (${((sz.width * sz.height) / 1048576).toFixed(2)} MP)`;
const COMFY_PREVIEWS = {
  resolution: async (read) => {
    const size = resolutionSelectorSize(
      read("aspect_ratio", "1:1"),
      Number(read("megapixels", 1)),
      Number(read("multiple", 8)),
    );
    return {
      size,
      text: size ? `Output: ${mpText(size)}` : "Output: pick an aspect ratio and megapixels",
    };
  },
  scale_total_pixels: async (read) => {
    const src = comfySourceMedia();
    if (!src)
      return {
        size: null,
        text: `Size: add a source ${comfyHasMedia("video") ? "video" : "image"} to see it`,
      };
    const from = await mediaPixelSize(src.url, src.kind);
    if (!from) return { size: null, text: "Size: couldn't read the source's size" };
    const size = scaleToTotalPixelsSize(
      from,
      Number(read("megapixels", 1)),
      Number(read("resolution_steps", 1)),
    );
    return {
      size,
      text: size ?
          `Size: ${mpText(size)} — from the ${src.kind}'s ${from.width} × ${from.height}`
        : "Size: set the megapixels",
    };
  },
};

const comfyHasMedia = (kind) => comfyFields.some((f) => f.mediaKind === kind);
// The first file in the form's first video field (else image field): { url, kind }.
function comfySourceMedia() {
  for (const kind of ["video", "image"]) {
    for (const f of comfyFields) {
      if (f.mediaKind !== kind) continue;
      const url =
        (typeof f.peekMedia === "function" && f.peekMedia()[0]?.url) ||
        (typeof f.sources === "function" && f.sources()[0]?.outputUrl) ||
        null;
      if (url) return { url, kind };
    }
    if (comfyHasMedia(kind)) return null; // the source field is there, just empty
  }
  return null;
}

// A video's or image's pixel size from its metadata, cached per URL (null if unreadable).
const mediaPixelSizes = new Map();
function mediaPixelSize(url, kind) {
  if (!mediaPixelSizes.has(url))
    mediaPixelSizes.set(
      url,
      new Promise((resolve) => {
        const done = (w, h) => resolve(w > 0 && h > 0 ? { width: w, height: h } : null);
        if (kind === "image") {
          const img = new Image();
          img.onload = () => done(img.naturalWidth, img.naturalHeight);
          img.onerror = () => done(0, 0);
          img.src = url;
          return;
        }
        const v = document.createElement("video");
        v.preload = "metadata";
        v.muted = true;
        v.onloadedmetadata = () => {
          done(v.videoWidth, v.videoHeight);
          v.removeAttribute("src");
          v.load();
        };
        v.onerror = () => done(0, 0);
        setTimeout(() => done(0, 0), 15000); // a stalled load can't hold the readout forever
        v.src = url;
      }),
    );
  return mediaPixelSizes.get(url);
}

// ComfyUI's Scale Image to Total Pixels (comfy_extras/nodes_post_processing.py): the
// source scaled to `megapixels` × 1024², keeping its aspect, each side rounded to the
// nearest `steps` with Python's round.
function scaleToTotalPixelsSize(from, megapixels, steps) {
  if (!(megapixels > 0)) return null;
  const step = steps > 0 ? steps : 1;
  const scale = Math.sqrt((megapixels * 1024 * 1024) / (from.width * from.height));
  return {
    width: pyRound((from.width * scale) / step) * step,
    height: pyRound((from.height * scale) / step) * step,
  };
}
// Python's round(): halves go to the even number.
function pyRound(x) {
  const f = Math.floor(x);
  if (Math.abs(x - f - 0.5) < 1e-9) return f % 2 === 0 ? f : f + 1;
  return Math.round(x);
}

// ComfyUI's Resolution Selector (comfy_extras/nodes_resolution.py): the ratio scaled
// to `megapixels` × 1024², each side rounded to the nearest `multiple` with Python's
// round (halves go to the even number). null when the ratio can't be read.
function resolutionSelectorSize(aspect, megapixels, multiple) {
  const m = String(aspect).match(/(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)/);
  if (!m || !(megapixels > 0)) return null;
  const w = Number(m[1]);
  const h = Number(m[2]);
  const step = multiple > 0 ? multiple : 8;
  const scale = Math.sqrt((megapixels * 1024 * 1024) / (w * h));
  return {
    width: pyRound((w * scale) / step) * step,
    height: pyRound((h * scale) / step) * step,
  };
}

// Render the controls for the selected workflow.
let comfyRenderSeq = 0;
async function renderComfyControls() {
  const seq = ++comfyRenderSeq;
  comfyControlsEl.innerHTML = "";
  comfyFields = [];
  comfyPreviewUpdaters = [];
  comfyDefaultNotes.clear();
  comfyLoraControl = null;
  comfyMediaControl = null;
  comfyBypassControl = null;
  comfyRefLabelScheme = null;
  const wf = comfyWorkflows.find((w) => w.file === comfyFile());
  if (!wf) {
    comfyControlsEl.innerHTML = `<p class="muted">Workflow not found — try reloading.</p>`;
    return;
  }
  if (wf.error) {
    comfyControlsEl.innerHTML = `<p class="muted">This workflow isn't valid JSON: ${escapeHtmlJs(wf.error)}</p>`;
    return;
  }
  if (!wf.tokens.length) {
    comfyControlsEl.innerHTML =
      `<p class="muted">No editable controls recognized in <b>${escapeHtmlJs(wf.name)}</b>. ` +
      `It will run exactly as saved. Support for a node type is a small file in ` +
      `<code>node_types/</code> — see its README.</p>`;
    return;
  }

  comfyControlsEl.innerHTML = `<p class="muted">Loading options from ComfyUI…</p>`;
  // Enriched tokens (combo file lists + numeric ranges) + installed LoRAs, from
  // ComfyUI's /object_info. Falls back to the raw tokens (offline) — the picker
  // controls then can't populate, and we show an offline notice.
  let meta = {
    offline: true,
    tokens: wf.tokens,
    loraOptions: [],
    bypassable: [],
  };
  try {
    const r = await fetch(
      `/api/comfy/workflow-meta?file=${encodeURIComponent(wf.file)}${comfyMetaQuery()}`,
    );
    const d = await r.json().catch(() => ({}));
    if (r.ok && d.code === 200 && d.data) meta = d.data;
  } catch {
    /* offline — meta stays with raw tokens */
  }
  if (seq !== comfyRenderSeq) return; // a newer workflow was selected meanwhile
  comfyControlsEl.innerHTML = "";
  comfyMetaOffline = !!meta.offline;
  if (meta.offline) {
    const note = document.createElement("p");
    note.className = "muted comfy-offline";
    note.textContent =
      "⚠ ComfyUI is offline — start it to choose models / LoRAs / VAEs / samplers.";
    comfyControlsEl.appendChild(note);
  }
  const tokens = meta.tokens || wf.tokens;

  // Build render items, grouping numbered media tokens (picture1, picture2, …)
  // into one multi-upload control per series — like the kie.ai reference fields.
  const items = [];
  const seriesByKey = new Map();
  tokens.forEach((token, scanIndex) => {
    if (token.role) return; // continuation state — the server fills it; not a control
    const type = comfyControlType(token);
    if (MEDIA_TYPES.has(type)) {
      const m = token.name.match(/^(.*?)(\d+)$/);
      if (m) {
        const key = `${type}:${m[1]}`;
        let it = seriesByKey.get(key);
        if (!it) {
          it = {
            kind: "series",
            type,
            base: m[1],
            entries: [],
            order: undefined,
            scanIndex,
          };
          seriesByKey.set(key, it);
          items.push(it);
        }
        it.entries.push({ token, index: Number(m[2]) });
        if (token.order != null && (it.order == null || token.order < it.order))
          it.order = token.order;
        return;
      }
      items.push({
        kind: "single-media",
        type,
        token,
        order: token.order,
        scanIndex,
      });
      return;
    }
    items.push({ kind: "scalar", type, token, order: token.order, scanIndex });
  });
  // A one-entry "series" is just a single control.
  for (const it of items) {
    if (it.kind === "series" && it.entries.length === 1) {
      it.kind = "single-media";
      it.token = it.entries[0].token;
    }
  }
  // Dynamic reference collections (recognized nodes) render as multi-upload controls,
  // ordered in among the rest by their `order`.
  (meta.references || []).forEach((ref, i) => {
    items.push({
      kind: "reference",
      ref,
      order: ref.order,
      scanIndex: 900 + i,
    });
  });
  // Order by the "; #N" hint; items without one keep scan order, after ordered ones.
  items.sort(
    (a, b) => (a.order ?? 1000 + a.scanIndex) - (b.order ?? 1000 + b.scanIndex),
  );

  // The "ComfyUI Settings" drawer is for installed-model-file pickers (checkpoints,
  // VAEs, CLIPs — big `.safetensors` lists) and the toggles for optional patch nodes
  // (e.g. Sage Attention). Plain enum combos like sampler_name / scheduler are
  // generation params and stay in the main form next to steps/seed/duration.
  const bypassIds = new Set((meta.bypassable || []).map((b) => String(b.id)));
  comfyRefLabelScheme = meta.refLabelScheme || null; // null → keep each field's own numbering

  // Recognized controls carry a `group` per source node, so the main form is
  // rendered as one collapsible section per node type — Prompt, KSampler, Latent
  // Image, … — instead of a flat grid. A control without a group (or a workflow
  // with none) falls back to the flat grid. `mainContainer(token)` returns where a
  // control mounts: its group's <details> body in grouped mode, or the flat grid.
  const grouped = tokens.some((t) => t.group);
  const groupBodies = new Map(); // group key → body element (created lazily, in order)
  const groupResets = new Map(); // group key → its summary's Reset button
  // Mark a section's only control, whose label can defer to the section's summary.
  const groupSizes = new Map();
  for (const t of tokens)
    if (t.group)
      groupSizes.set(t.group.key, (groupSizes.get(t.group.key) || 0) + 1);
  for (const t of tokens)
    if (t.group && groupSizes.get(t.group.key) === 1) t.soleInGroup = true;
  // Enable/disable toggles for optional patch nodes (e.g. Sage Attention). A
  // recognized node's toggle sits at the top of its own section, above the controls it
  // hides; the rest land in the Settings drawer below.
  // Sections whose node can be passed through (meta.passable) get a "Bypass" box in
  // their header, held by the same control so it saves, restores and runs alike.
  const passableIds = new Set((meta.passable || []).map(String));
  comfyBypassControl =
    (meta.bypassable || []).length || passableIds.size ?
      makeComfyBypassControl(meta.bypassable || [])
    : null;
  // Loader swaps (Load Diffusion Model ↔ Unet Loader GGUF): each side's controls get
  // their own slot in the section, and the section's toggle shows one or the other.
  const swapSlots = new Map(); // `${node}:${side}` → slot element
  const mainContainer = (token) => {
    const side = token.swap?.side;
    if (side === "base" || side === "alt") {
      const k = `${token.swap.node}:${side}`;
      let slot = swapSlots.get(k);
      if (!slot) {
        slot = document.createElement("div");
        slot.className = "comfy-swap-slot comfy-grid";
        slot.style.gridColumn = "span 12";
        slot.classList.toggle("hidden", side === "alt"); // the workflow's own loader until the toggle says otherwise
        mainContainerOf(token).appendChild(slot);
        swapSlots.set(k, slot);
      }
      return slot;
    }
    return mainContainerOf(token);
  };
  const mainContainerOf = (token) => {
    if (!grouped || !token.group) return comfyControlsEl;
    let body = groupBodies.get(token.group.key);
    if (!body) {
      const details = document.createElement("details");
      details.className = "comfy-node-group";
      details.open = !token.group.collapsed; // loaders / save node start closed
      details.style.gridColumn = "span 12";
      const summary = document.createElement("summary");
      const label = token.group.label || "Options";
      summary.textContent = label;
      // Reset this node's controls to recommended values (see comfyResetValue). A
      // button inside <summary> would also toggle the section, so the click stops here.
      const reset = document.createElement("button");
      reset.type = "button";
      reset.className = "link-btn comfy-group-reset";
      reset.textContent = "Reset";
      reset.title = "Reset to recommended values (not the workflow's)";
      const key = token.group.key;
      reset.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        resetComfyGroup(key, label);
      });
      summary.appendChild(reset);
      groupResets.set(key, reset);
      body = document.createElement("div");
      body.className = "comfy-node-group-body comfy-grid";
      // A section can say where it comes from (Preview: HQ's, added to the run).
      if (token.group.note) {
        const note = document.createElement("p");
        note.className = "muted comfy-group-note";
        note.style.gridColumn = "span 12";
        note.textContent = token.group.note;
        body.appendChild(note);
      }
      if (passableIds.has(String(key)) && !bypassIds.has(String(key)))
        summary.appendChild(
          comfyBypassControl.headerToggle(key, (off) => {
            details.classList.toggle("comfy-bypassed", off);
          }),
        );
      details.append(summary, body);
      details.dataset.groupKey = String(key);
      comfyControlsEl.appendChild(details);
      if (comfyBypassControl && bypassIds.has(String(token.group.key))) {
        body = comfyBypassControl.mountGroup(body, token.group.key);
      }
      groupBodies.set(token.group.key, body);
    }
    return body;
  };

  const settingsScalars = [];
  for (const it of items) {
    if (it.kind === "reference") {
      const ctrl = makeComfyReference(
        it.ref,
        // Only files that are really in ComfyUI's input folder: one that isn't can't be
        // what the run falls back to, and the media panel already shows it as missing.
        (meta.workflowMedia || []).filter(
          (m) =>
            m.reference === (it.ref.label || it.ref.name) &&
            (meta.mediaOptions?.[m.kind] || []).includes(m.file),
        ),
      );
      ctrl.el.style.gridColumn = "span 12";
      comfyControlsEl.appendChild(ctrl.el);
      comfyFields.push(ctrl);
      continue;
    }
    if (it.kind === "series") {
      const entries = it.entries.sort((a, b) => a.index - b.index);
      const ctrl = makeComfyMediaMulti(
        it.base,
        it.type,
        entries.map((e) => e.token.name),
        entries[0].token.tail,
        entries.map((e) => e.token.soundtrack),
      );
      ctrl.el.style.gridColumn = `span ${WIDTH_SPAN[entries[0].token.width] || 12}`;
      mainContainer(entries[0].token).appendChild(ctrl.el);
      comfyFields.push(ctrl);
    } else if (it.kind === "single-media") {
      const ctrl = makeComfyMedia(it.token, it.type);
      ctrl.el.style.gridColumn = `span ${comfySpan(it.token, it.type)}`;
      mainContainer(it.token).appendChild(ctrl.el);
      comfyFields.push(ctrl);
    } else if (
      !it.token.group &&
      it.token.combo &&
      (isFilePickerCombo(it.token) ||
        bypassIds.has(String(it.token.nodeId ?? "")))
    ) {
      // Tokenized workflows funnel installed-file pickers + patch-node toggles into the
      // Settings drawer. Recognized controls carry a group and render in their own
      // (collapsed) node section instead, so they skip the drawer.
      settingsScalars.push(it);
    } else {
      // numbers, text, inline-option selects, and non-file object_info combos (sampler)
      renderScalarControl(it.token, it.type, mainContainer(it.token));
    }
  }
  // Wire each loader-swap toggle to the two slots it chooses between. When ComfyUI
  // doesn't have the other loader installed, the toggle stays off and disabled, and
  // says which custom node would add it.
  for (const t of tokens) {
    if (t.swap?.side !== "toggle") continue;
    const ctrl = comfyFields.find((f) => f.name === t.name);
    if (!ctrl?.input) continue;
    const base = swapSlots.get(`${t.swap.node}:base`);
    const alt = swapSlots.get(`${t.swap.node}:alt`);
    const missing = t.swap.available === false;
    if (missing) {
      ctrl.input.disabled = true;
      const note = document.createElement("div");
      note.className = "field-missing-note";
      note.textContent =
        `Not installed in ComfyUI` +
        (t.swap.package ? ` — add the ${t.swap.package} custom node to use it` : "");
      ctrl.el.appendChild(note);
    }
    ctrl.onChange = () => {
      if (missing) ctrl.input.checked = false;
      const on = ctrl.input.checked;
      base?.classList.toggle("hidden", on);
      alt?.classList.toggle("hidden", !on);
    };
    ctrl.onChange();
  }
  // A section with nothing to reset (only media, or numbers with no known default)
  // keeps a plain header.
  for (const [key, btn] of groupResets) {
    btn.hidden = !comfyFields.some((f) => f.groupKey === key && f.reset);
  }
  attachComfyPreviews(tokens);

  // "ComfyUI Settings" drawer (collapsed): the installed-file/choice pickers from
  // /object_info (model, VAE, CLIP, sampler…) plus the dynamic LoRA section — kept
  // out of the main form so a pile of loader dropdowns doesn't clutter it.
  const details = document.createElement("details");
  details.className = "comfy-settings";
  details.style.gridColumn = "span 12";
  const summary = document.createElement("summary");
  summary.textContent = "ComfyUI Settings";
  details.appendChild(summary);
  const body = document.createElement("div");
  body.className = "comfy-settings-body comfy-grid";
  details.appendChild(body);
  // Settings-drawer controls of a bypassable node render inside its toggle's group
  // (hidden when disabled); the checkbox sits directly above them.
  for (const it of settingsScalars) {
    const nid = String(it.token.nodeId ?? "");
    if (comfyBypassControl && bypassIds.has(nid)) {
      renderScalarControl(
        it.token,
        it.type,
        comfyBypassControl.mountGroup(body, nid),
      );
    } else {
      renderScalarControl(it.token, it.type, body);
    }
  }
  if (comfyBypassControl) comfyBypassControl.mountRemaining(body); // toggles with no controls
  // LoRAs are always offered, so they live in the main form (not tucked inside the
  // "ComfyUI Settings" drawer). The drawer holds only installed-file pickers and
  // patch-node toggles now, and isn't rendered at all when it has neither.
  if ((meta.workflowMedia || []).length) {
    comfyMediaControl = makeComfyMediaControl(
      meta.workflowMedia,
      meta.mediaOptions,
      !!meta.offline,
    );
    comfyControlsEl.appendChild(comfyMediaControl.el);
  }
  comfyLoraControl = makeComfyLoraControl(
    meta.loraOptions || [],
    !!meta.offline,
    meta.workflowLoras || [],
  );
  comfyLoraControl.setLoras([]); // the workflow's own LoRAs, before any saved loadout
  comfyControlsEl.appendChild(comfyLoraControl.el);
  const autoTagsControl = makeComfyAutoTagsControl(wf.file);
  comfyControlsEl.appendChild(autoTagsControl.el);
  if (body.childElementCount) comfyControlsEl.appendChild(details);

  // Transparency: nodes GENie has no controls for. They run exactly as saved in the
  // export — or, each with its own Bypass box, not at all (two samplers side by side,
  // one switched off). Collapsed by default; recognized (raw) workflows only. An older
  // server sends only the type names.
  const unhandled = meta.unhandledNodes || [];
  const unknownTypes = meta.unknownTypes || [];
  if (unhandled.length || unknownTypes.length) {
    const info = document.createElement("details");
    info.className = "comfy-node-group comfy-unknown";
    info.style.gridColumn = "span 12";
    const sum = document.createElement("summary");
    sum.textContent = `Other nodes — run as-is (${unhandled.length || unknownTypes.length})`;
    const b = document.createElement("div");
    b.className = "comfy-node-group-body";
    b.innerHTML =
      `<p class="muted">GENie has no editable controls for these nodes, so they run ` +
      `exactly as saved in the workflow's JSON export. Bypass one to skip it.</p>`;
    const ul = document.createElement("ul");
    ul.className = "comfy-unknown-list";
    const canBypass = (id) =>
      comfyBypassControl && passableIds.has(String(id)) && !bypassIds.has(String(id));
    for (const n of unhandled.length ? unhandled : unknownTypes.map((t) => ({ classType: t }))) {
      const li = document.createElement("li");
      const name = document.createElement("span");
      name.textContent =
        n.id == null ? n.classType
        : n.title && n.title !== n.classType ? `${n.title} (${n.classType}, #${n.id})`
        : `${n.classType} #${n.id}`;
      li.appendChild(name);
      if (n.id != null && canBypass(n.id))
        li.appendChild(
          comfyBypassControl.headerToggle(n.id, (off) =>
            li.classList.toggle("comfy-bypassed", off),
          ),
        );
      ul.appendChild(li);
    }
    b.appendChild(ul);
    info.append(sum, b);
    comfyControlsEl.appendChild(info);
  }

  // Overlay this workflow's saved config (server-side settings file) so the form
  // reopens with what you last ran — values, media, seed mode, and LoRAs.
  try {
    const s = await fetch(
      `/api/comfy/settings?file=${encodeURIComponent(wf.file)}`,
    ).then((r) => r.json());
    if (seq !== comfyRenderSeq) return;
    const settings = s?.data || {};
    prefillComfyControls(settings);
    refreshComfyRefTags();
    if (comfyLoraControl && Array.isArray(settings.loras))
      comfyLoraControl.setLoras(settings.loras);
    if (comfyMediaControl && Array.isArray(settings.workflowMedia))
      comfyMediaControl.setMedia(settings.workflowMedia);
    if (comfyBypassControl && Array.isArray(settings.bypass))
      comfyBypassControl.setDisabled(settings.bypass);
    autoTagsControl.setTags(settings.autoTags);
  } catch {
    /* no saved settings — token defaults stand */
  }
}

// A node section's Reset: every control in it goes to its recommended value (the
// node_types entry's, else ComfyUI's node default; prompts and other text clear). Locked
// controls (pinned for an armed continuation) are left alone, and so is the section's
// enable/disable checkbox. Asks first if a typed prompt would be wiped.
function resetComfyGroup(key, label) {
  const fields = comfyFields.filter(
    (f) => f.groupKey === key && f.reset && !f.locked,
  );
  if (!fields.length) return;
  if (
    fields.some((f) => f.wouldClear?.()) &&
    !confirm(`Reset "${label}"?\n\nThis clears the prompt text you've entered.`)
  )
    return;
  for (const f of fields) f.reset();
}

// Enable/disable for the workflow's bypassable patch nodes. Each node gets a
// checkbox that sits directly above that node's controls; unchecking it hides those
// controls and removes the node server-side (its passthrough reconnected), so an
// optional custom node (e.g. Sage Attention) can be turned off if you don't have it.
function makeComfyBypassControl(bypassable) {
  const nodes = new Map(); // nodeId -> { checkbox, controlsEl, wrapper, mounted }
  const headers = new Map(); // nodeId -> { checkbox, sync } for sections' Bypass boxes
  for (const b of bypassable) {
    const wrapper = document.createElement("div");
    wrapper.className = "comfy-bypass-group";
    wrapper.style.gridColumn = "span 12";
    const label = document.createElement("label");
    label.className = "inline bypass-toggle";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = !b.off; // enabled unless the workflow ships this node switched off
    label.append(cb, document.createTextNode(` ${b.title}`));
    const controlsEl = document.createElement("div");
    controlsEl.className = "bypass-controls comfy-grid";
    wrapper.append(label, controlsEl);
    // Nodes removed along with this one (`_meta.bypass_with`) hide their whole section.
    const sync = () => {
      controlsEl.classList.toggle("hidden", !cb.checked);
      for (const dep of b.dependents || [])
        comfyControlsEl
          .querySelector(`[data-group-key="${CSS.escape(String(dep))}"]`)
          ?.classList.toggle("hidden", !cb.checked);
    };
    cb.addEventListener("change", sync);
    sync();
    nodes.set(String(b.id), {
      checkbox: cb,
      controlsEl,
      wrapper,
      mounted: false,
      sync,
    });
  }
  return {
    // Append the node's group to `container` (once) and return its controls slot.
    mountGroup(container, id) {
      const n = nodes.get(String(id));
      if (!n) return container;
      if (!n.mounted) {
        container.appendChild(n.wrapper);
        n.mounted = true;
      }
      return n.controlsEl;
    },
    // Append any toggles that had no controls to render (bare enable/disable).
    mountRemaining(container) {
      for (const n of nodes.values()) {
        if (!n.mounted) {
          container.appendChild(n.wrapper);
          n.mounted = true;
        }
        n.sync(); // the dependents' sections exist now
      }
    },
    // A "Bypass" box for a section's header: checked skips the node for the run, its
    // input handed straight on to whatever came after it. `onChange(off)` restyles the
    // section. A checkbox inside <summary> would also open/close the section, so the
    // click is handled here and the box flipped by hand.
    headerToggle(id, onChange) {
      const label = document.createElement("label");
      label.className = "comfy-group-bypass";
      label.title =
        "Skip this node for the run: what goes into it is handed straight to whatever comes after it.";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      label.append(cb, document.createTextNode(" Bypass"));
      const sync = () => onChange(cb.checked);
      label.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        cb.checked = !cb.checked;
        sync();
      });
      headers.set(String(id), { checkbox: cb, sync });
      return label;
    },
    // Ids of nodes to bypass: unchecked patch toggles and checked header boxes.
    getDisabled: () => [
      ...[...nodes].filter(([, n]) => !n.checkbox.checked).map(([id]) => id),
      ...[...headers].filter(([, h]) => h.checkbox.checked).map(([id]) => id),
    ],
    setDisabled: (ids) => {
      const off = new Set((ids || []).map(String));
      for (const [id, n] of nodes) {
        n.checkbox.checked = !off.has(id);
        n.sync();
      }
      for (const [id, h] of headers) {
        h.checkbox.checked = off.has(id);
        h.sync();
      }
    },
  };
}

// The dynamic-LoRA section: rows of {file dropdown, strength (keyboard, −5..5)}
// plus an "Add LoRA" button. LoRAs are spliced into the graph server-side.
// `workflowLoras` are the LoRA nodes the workflow itself carries (see workflowLoras()
// server-side). They're listed first, marked, and are the workflow's own: unchecking one
// takes it out of the graph for the run, and editing its file or strength rewrites that
// node — so nothing loads that you can't see here.
// The media the workflow loads by itself (see workflowMedia() server-side): a LoadImage
// and friends with a filename baked in. They'd otherwise feed every run invisibly, so
// each is listed with its file — pointable at another file in ComfyUI's input folder,
// or unchecked to leave it out of the run. A loader a reference field already covers
// says so, since dropping your own files there replaces it anyway.
let comfyMediaControl = null;

function makeComfyMediaControl(workflowMedia, mediaOptions, offline) {
  const field = document.createElement("div");
  field.className = "field comfy-wfmedia";
  field.style.gridColumn = "span 12";
  field.innerHTML =
    `<div class="field-head"><span>Media in this workflow ` +
    `<span class="hint">(loaded by the workflow itself — uncheck to leave one out of the run)</span></span></div>` +
    `<div class="wfmedia-rows"></div>`;
  const rowsEl = field.querySelector(".wfmedia-rows");
  const rows = [];

  for (const m of workflowMedia) {
    const row = document.createElement("div");
    row.className = "lora-row wfmedia-row";
    row.dataset.nodeId = m.nodeId;
    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.className = "lora-enabled";
    chk.checked = true;
    chk.title = `From the workflow (${m.title}) — unchecked takes it out of the graph for the run`;
    const options = (mediaOptions?.[m.kind] || []).map((o) => ({
      label: o,
      value: o,
    }));
    let sel;
    if (options.length) {
      if (!options.some((o) => o.value === m.file))
        options.unshift({
          label: `${m.file} (not in ComfyUI's input folder)`,
          value: m.file,
        });
      sel = makeSearchableSelect(options, m.file, "Type to filter files…");
      sel.classList.add("lora-name");
    } else {
      // Offline: no file list to choose from, so just show what the workflow carries.
      sel = document.createElement("div");
      sel.className = "lora-name wfmedia-file";
      sel.textContent = m.file;
      sel.value = m.file;
    }
    const where = document.createElement("span");
    where.className = "lora-from";
    const syncWhere = () => {
      const differs = String(sel.value) !== String(m.file);
      where.textContent =
        differs ? "overriding"
        : m.reference ? `${m.reference} reference`
        : m.kind;
      where.classList.toggle("lora-overridden", differs);
      where.title =
        differs ?
          `The workflow loads “${m.file}” here (${m.title}, node ${m.nodeId})`
        : m.reference ?
          `Wired into the ${m.reference} reference — your own files there replace it`
        : `${m.title}, node ${m.nodeId}`;
    };
    syncWhere();
    sel.addEventListener?.("change", syncWhere);
    const syncDim = () => {
      row.classList.toggle("lora-off", !chk.checked);
      syncComfyDefaultNotes(); // an unchecked loader is no longer the fallback
    };
    chk.addEventListener("change", syncDim);
    row.append(chk, sel, where);
    rowsEl.appendChild(row);
    rows.push({ m, chk, sel });
  }

  return {
    el: field,
    // [{ nodeId, file, enabled }] — the server writes these onto the workflow's loaders.
    getMedia: () =>
      rows.map(({ m, chk, sel }) => ({
        nodeId: m.nodeId,
        file: sel.value || m.file,
        enabled: chk.checked,
      })),
    setMedia: (arr) => {
      for (const saved of Array.isArray(arr) ? arr : []) {
        const row = rows.find(
          (r) => String(r.m.nodeId) === String(saved.nodeId),
        );
        if (!row) continue;
        if (saved.file) row.sel.value = saved.file;
        row.chk.checked = saved.enabled !== false;
        row.chk.dispatchEvent(new Event("change"));
        row.sel.dispatchEvent?.(new Event("change", { bubbles: false })); // "overriding" tag
      }
    },
  };
}

// This workflow's auto-tags: your own labels, added to a run's History entry when it
// finishes (server-side, so a run finished by the background sweep gets them too). Kept
// in the workflow's server-side settings file — not with the form values, so the list
// saves as you edit it rather than on the next run.
function makeComfyAutoTagsControl(file) {
  const field = document.createElement("div");
  field.className = "field comfy-autotags";
  field.style.gridColumn = "span 12";
  field.innerHTML =
    `<label class="field-head" for="comfyAutoTags"><span>Auto-tags ` +
    `<span class="hint">(added to every run of this workflow in History when it finishes — comma-separated)</span></span>` +
    `<span class="autotags-status hint" aria-live="polite"></span></label>` +
    `<input id="comfyAutoTags" type="text" placeholder="e.g. upscaled, video" autocomplete="off" />`;
  const input = field.querySelector("input");
  const status = field.querySelector(".autotags-status");
  const parse = () =>
    input.value
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
  let saved = "";
  const save = async () => {
    const tags = parse();
    if (tags.join(",") === saved) return;
    try {
      const r = await fetch(
        `/api/comfy/auto-tags?file=${encodeURIComponent(file)}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tags }),
        },
      ).then((x) => x.json());
      if (r.code !== 200) throw new Error(r.msg || "save failed");
      saved = (r.data || []).join(",");
      input.value = (r.data || []).join(", ");
      status.textContent = "saved";
      setTimeout(() => (status.textContent = ""), 1500);
    } catch (err) {
      status.textContent = `not saved: ${err.message || err}`;
    }
  };
  input.addEventListener("change", save);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      save();
    }
  });
  return {
    el: field,
    setTags: (tags) => {
      const list = Array.isArray(tags) ? tags : [];
      saved = list.join(",");
      input.value = list.join(", ");
    },
  };
}

// Your notes on each LoRA — display name, description, url, trigger phrases — kept
// server-side (settings/loras.json) and keyed by the LoRA's filename. Fetched once and
// cached; the ⓘ button on a row opens them for whichever file that row has selected.
let loraInfoMap = null;
let loraInfoLoading = null;
const loraInfoKey = (name) => String(name ?? "").trim().replace(/\\/g, "/");
function loadLoraInfo() {
  if (loraInfoMap) return Promise.resolve(loraInfoMap);
  loraInfoLoading ||= fetch("/api/lora-info")
    .then((r) => r.json())
    .then((r) => (loraInfoMap = r.data || {}))
    .catch(() => ({}))
    .finally(() => (loraInfoLoading = null));
  return loraInfoLoading;
}

const LORA_INFO_ICON =
  `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">` +
  `<circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.4"/>` +
  `<rect x="7.25" y="7" width="1.5" height="4.5" rx=".5" fill="currentColor"/>` +
  `<circle cx="8" cy="4.9" r=".95" fill="currentColor"/></svg>`;

// The ⓘ button for a LoRA row: lit when the selected file has notes saved, and the
// tooltip shows its display name.
function makeLoraInfoButton(sel) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "x lora-info";
  btn.innerHTML = LORA_INFO_ICON;
  const sync = () => {
    const e = loraInfoMap?.[loraInfoKey(sel.value)];
    btn.classList.toggle("has-info", !!e);
    btn.title =
      e?.displayName ? `${e.displayName} — LoRA info`
      : e ? "LoRA info"
      : "LoRA info (none saved yet)";
    btn.disabled = !sel.value;
  };
  btn._syncLoraInfo = sync;
  sync();
  loadLoraInfo().then(sync);
  sel.addEventListener("change", sync);
  btn.addEventListener("click", () => sel.value && openLoraInfo(sel.value));
  return btn;
}

const loraInfoModal = document.getElementById("loraInfoModal");
const loraInfoFields = {
  displayName: document.getElementById("loraInfoName"),
  modelType: document.getElementById("loraInfoType"),
  description: document.getElementById("loraInfoDesc"),
  url: document.getElementById("loraInfoUrl"),
  triggers: document.getElementById("loraInfoTriggers"),
};
const loraInfoOpen = document.getElementById("loraInfoOpen");
let loraInfoEditing = null; // the LoRA filename open in the modal

function syncLoraInfoLink() {
  const url = loraInfoFields.url.value.trim();
  const ok = /^https?:\/\//i.test(url);
  loraInfoOpen.setAttribute("aria-disabled", String(!ok));
  loraInfoOpen.title = ok ? `Open ${url}` : "No URL to open";
  if (ok) loraInfoOpen.href = url;
  else loraInfoOpen.removeAttribute("href");
}
loraInfoFields.url.addEventListener("input", syncLoraInfoLink);

async function openLoraInfo(name) {
  loraInfoEditing = loraInfoKey(name);
  document.getElementById("loraInfoFile").textContent = loraInfoEditing;
  const e = (await loadLoraInfo())[loraInfoEditing] || {};
  for (const [k, el] of Object.entries(loraInfoFields)) el.value = e[k] || "";
  // A LoRA with no notes yet is most likely for the model you're using it with.
  if (!loraInfoMap?.[loraInfoEditing])
    loraInfoFields.modelType.value = currentModelType();
  syncLoraInfoLink();
  show(loraInfoModal);
  loraInfoFields.displayName.focus();
}

function closeLoraInfo() {
  loraInfoEditing = null;
  hide(loraInfoModal);
}

async function saveLoraInfo() {
  if (!loraInfoEditing) return;
  const body = {};
  for (const [k, el] of Object.entries(loraInfoFields)) body[k] = el.value;
  const known = modelTypes.types.find((t) => sameModelType(t, body.modelType));
  if (known) body.modelType = known; // one spelling per type
  try {
    const res = await fetch(
      `/api/lora-info?name=${encodeURIComponent(loraInfoEditing)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    const data = await res.json();
    if (!res.ok) throw new Error(data.msg || "Save failed");
    loraInfoMap ||= {};
    if (data.data) loraInfoMap[loraInfoEditing] = data.data;
    else delete loraInfoMap[loraInfoEditing];
    for (const b of document.querySelectorAll(".lora-info"))
      b._syncLoraInfo?.();
    loadModelTypes(); // a new type joins the suggestions
    closeLoraInfo();
    if (!loraBrowserModal.classList.contains("hidden")) renderLoraBrowser();
  } catch (err) {
    alert(err.message || String(err));
  }
}

document
  .getElementById("loraInfoCancel")
  .addEventListener("click", closeLoraInfo);
document.getElementById("loraInfoSave").addEventListener("click", saveLoraInfo);
loraInfoModal.addEventListener("click", (e) => {
  if (e.target === loraInfoModal) closeLoraInfo();
});
loraInfoModal.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeLoraInfo();
  if (e.key === "Enter" && (e.ctrlKey || e.target.tagName === "INPUT")) {
    e.preventDefault();
    saveLoraInfo();
  }
});

// The LoRA browser: the installed LoRAs whose notes give the selected model's type,
// listed by display name with their description and triggers; Add puts one in the
// loadout. "All installed LoRAs" widens it to every file (those without notes too).
const loraBrowserModal = document.getElementById("loraBrowserModal");
const loraBrowserList = document.getElementById("loraBrowserList");
const loraBrowserSearch = document.getElementById("loraBrowserSearch");
const loraBrowserAll = document.getElementById("loraBrowserAll");

async function openLoraBrowser() {
  if (!comfyLoraControl) return;
  await loadLoraInfo();
  loraBrowserSearch.value = "";
  loraBrowserAll.checked = !currentModelType(); // nothing to match on → show all
  renderLoraBrowser();
  show(loraBrowserModal);
  loraBrowserSearch.focus();
}

function renderLoraBrowser() {
  const type = currentModelType();
  const all = loraBrowserAll.checked;
  document.getElementById("loraBrowserScope").textContent =
    all ? "Every installed LoRA."
    : `LoRAs marked for “${type}” — this model's type.`;
  const q = loraBrowserSearch.value.trim().toLowerCase();
  const inLoadout = new Set(comfyLoraControl.getLoras().map((l) => l.name));
  const items = comfyLoraControl.options
    .map((file) => ({ file, info: loraInfoMap?.[loraInfoKey(file)] || null }))
    .filter(({ info }) => all || sameModelType(type, info?.modelType))
    .filter(
      ({ file, info }) =>
        !q ||
        [file, info?.displayName, info?.description, info?.triggers]
          .join("\n")
          .toLowerCase()
          .includes(q),
    )
    .sort((a, b) =>
      (a.info?.displayName || a.file).localeCompare(
        b.info?.displayName || b.file,
        undefined,
        { sensitivity: "base" },
      ),
    );

  if (!items.length) {
    const p = document.createElement("p");
    p.className = "muted lora-browser-empty";
    p.textContent =
      q ? "Nothing matches that filter."
      : !type ?
        "This model has no type yet — set one under the Model picker, then mark LoRAs with it in their ⓘ info."
      : `No LoRAs are marked “${type}” yet — open a LoRA's ⓘ info and pick that model type, or tick “All installed LoRAs”.`;
    loraBrowserList.replaceChildren(p);
    return;
  }

  loraBrowserList.replaceChildren(
    ...items.map(({ file, info }) => {
      const card = document.createElement("div");
      card.className = "lora-card";
      const head = document.createElement("div");
      head.className = "lora-card-head";
      const title = document.createElement("div");
      title.className = "lora-card-title";
      const name = document.createElement("strong");
      name.textContent = info?.displayName || file;
      title.appendChild(name);
      if (info?.modelType) {
        const chip = document.createElement("span");
        chip.className = "lora-from";
        chip.textContent = info.modelType;
        title.appendChild(chip);
      }
      const actions = document.createElement("div");
      actions.className = "lora-card-actions";
      if (info?.url && /^https?:\/\//i.test(info.url)) {
        const a = document.createElement("a");
        a.href = info.url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.textContent = "open ↗";
        actions.appendChild(a);
      }
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "btn-secondary";
      edit.textContent = "Edit info";
      edit.addEventListener("click", () => openLoraInfo(file));
      const add = document.createElement("button");
      add.type = "button";
      const added = inLoadout.has(file);
      add.textContent = added ? "✓ Added" : "+ Add";
      add.disabled = added;
      add.addEventListener("click", () => {
        comfyLoraControl.addLora(file);
        add.textContent = "✓ Added";
        add.disabled = true;
      });
      actions.append(edit, add);
      head.append(title, actions);
      card.appendChild(head);
      if (info?.displayName) {
        const f = document.createElement("div");
        f.className = "muted lora-card-file";
        f.textContent = file;
        card.appendChild(f);
      }
      if (info?.description) {
        const d = document.createElement("div");
        d.className = "lora-card-desc";
        d.textContent = info.description;
        card.appendChild(d);
      }
      if (info?.triggers) {
        const t = document.createElement("div");
        t.className = "lora-card-triggers";
        t.textContent = `Triggers: ${info.triggers.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).join(" · ")}`;
        card.appendChild(t);
      }
      return card;
    }),
  );
}

function closeLoraBrowser() {
  hide(loraBrowserModal);
}
loraBrowserSearch.addEventListener("input", renderLoraBrowser);
loraBrowserAll.addEventListener("change", renderLoraBrowser);
document
  .getElementById("loraBrowserClose")
  .addEventListener("click", closeLoraBrowser);
loraBrowserModal.addEventListener("click", (e) => {
  if (e.target === loraBrowserModal) closeLoraBrowser();
});
loraBrowserModal.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeLoraBrowser();
});

// --- Import from ComfyUI -------------------------------------------------------
// Lists the workflows saved in ComfyUI's own editor and copies a chosen one into
// GENie (the server converts it — see /api/comfy/import-workflow). One-way: nothing
// is written back to ComfyUI, and an imported copy doesn't track later edits there.
const comfyImportModal = document.getElementById("comfyImportModal");
const comfyImportList = document.getElementById("comfyImportList");
const comfyImportSearch = document.getElementById("comfyImportSearch");
// Clear the copy's media file names, prompt text and LoRA picks. On unless turned off;
// remembered (server-side, like every other choice).
const COMFY_IMPORT_BLANK_KEY = "genie_import_blank";
const comfyImportBlank = document.getElementById("comfyImportBlank");
comfyImportBlank.checked = getPref(COMFY_IMPORT_BLANK_KEY, "1") !== "0";
comfyImportBlank.addEventListener("change", () =>
  setPref(COMFY_IMPORT_BLANK_KEY, comfyImportBlank.checked ? "1" : "0"),
);
let comfySavedWorkflows = [];
// path → { ok, lines[] } from this session's import attempts, so a re-render (typing
// in the filter) keeps each row's outcome on screen.
const comfyImportResults = new Map();
// Folder paths ("Adoptables/", "A/B/") the user has expanded in the tree.
const comfyImportOpenFolders = new Set();

function comfyImportMessage(text, isError = false) {
  const p = document.createElement("p");
  p.className = isError ? "comfy-import-empty comfy-import-error" : "muted comfy-import-empty";
  p.textContent = text;
  comfyImportList.replaceChildren(p);
}

async function openComfyImport() {
  comfyImportSearch.value = "";
  comfyImportResults.clear();
  comfyImportMessage("Asking ComfyUI for its saved workflows…");
  show(comfyImportModal);
  comfyImportSearch.focus();
  await loadComfySavedWorkflows();
}

async function loadComfySavedWorkflows() {
  try {
    const res = await fetch("/api/comfy/saved-workflows");
    const json = await res.json();
    if (!res.ok) return comfyImportMessage(json.msg || "Couldn't list ComfyUI's workflows.", true);
    comfySavedWorkflows = json.data || [];
  } catch {
    return comfyImportMessage("Couldn't reach the GENie server.", true);
  }
  renderComfyImport();
}

function renderComfyImport() {
  if (!comfySavedWorkflows.length)
    return comfyImportMessage(
      "ComfyUI has no saved workflows yet — save one in its editor and it will show up here.",
    );
  const q = comfyImportSearch.value.trim().toLowerCase();
  const items = comfySavedWorkflows.filter((w) => !q || w.name.toLowerCase().includes(q));
  if (!items.length) return comfyImportMessage("Nothing matches that filter.");

  const makeCard = (w) => {
      const card = document.createElement("div");
      card.className = "lora-card";
      const head = document.createElement("div");
      head.className = "lora-card-head";
      const title = document.createElement("div");
      title.className = "lora-card-title";
      const name = document.createElement("strong");
      name.textContent = w.name.split("/").pop(); // its folder is the tree above it
      title.appendChild(name);
      if (w.imported) {
        const chip = document.createElement("span");
        chip.className = w.changed ? "lora-from lora-overridden" : "lora-from";
        chip.textContent = w.changed ? "Changed in ComfyUI since import" : "Imported";
        title.appendChild(chip);
      }
      const actions = document.createElement("div");
      actions.className = "lora-card-actions";
      if (w.imported) {
        const use = document.createElement("button");
        use.type = "button";
        use.className = "btn-secondary";
        use.textContent = "Use";
        use.title = "Select GENie's copy in the Model picker";
        use.addEventListener("click", () => useImportedWorkflow(w.file));
        actions.appendChild(use);
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = w.imported ? "Import again" : "Import";
      btn.addEventListener("click", () => importComfyWorkflow(w, btn));
      actions.appendChild(btn);
      head.append(title, actions);
      card.appendChild(head);

      const result = comfyImportResults.get(w.path);
      if (result) {
        const box = document.createElement("div");
        box.className = result.ok ? "comfy-import-result" : "comfy-import-result comfy-import-error";
        const lead = document.createElement("div");
        lead.textContent = result.lead;
        box.appendChild(lead);
        if (result.lines.length) {
          const ul = document.createElement("ul");
          for (const line of result.lines) {
            const li = document.createElement("li");
            li.textContent = line;
            ul.appendChild(li);
          }
          box.appendChild(ul);
        }
        card.appendChild(box);
      }
      return card;
  };

  // Laid out as ComfyUI's own Workflows panel: folders first, then loose workflows.
  comfyImportList.replaceChildren(
    ...renderFolderTree(items, {
      nameOf: (w) => w.name,
      forceOpen: !!q, // a filter shows its matches wherever they are
      openSet: comfyImportOpenFolders,
      leaf: makeCard,
    }),
  );
}

// A collapsible folder tree from a flat list whose names are "/"-separated paths:
// folders first (each with a count of what's inside), then the loose items, both
// sorted by name. `leaf(item)` builds an item's element. `openSet` holds the folder
// paths ("A/", "A/B/") the user has expanded and is kept up to date; `forceOpen`
// expands everything without touching it (used while a filter is active).
// `folders` lists folder paths to show even when empty; `folderExtra(summary, path)`
// may add controls to a folder's header.
function renderFolderTree(
  items,
  { nameOf, leaf, openSet, forceOpen = false, folders = [], folderExtra },
) {
  const root = { path: "", dirs: new Map(), files: [] };
  const dirFor = (segs) => {
    let node = root;
    for (const seg of segs) {
      if (!node.dirs.has(seg))
        node.dirs.set(seg, { path: `${node.path}${seg}/`, dirs: new Map(), files: [] });
      node = node.dirs.get(seg);
    }
    return node;
  };
  for (const item of items) dirFor(nameOf(item).split("/").slice(0, -1)).files.push(item);
  for (const f of folders) dirFor(f.split("/"));
  const countIn = (node) =>
    node.files.length + [...node.dirs.values()].reduce((n, d) => n + countIn(d), 0);
  const byName = (a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true });
  const renderNode = (node) => [
    ...[...node.dirs.entries()]
      .sort((a, b) => byName(a[0], b[0]))
      .map(([name, dir]) => {
        const folder = document.createElement("details");
        folder.className = "tree-folder";
        folder.open = forceOpen || openSet.has(dir.path);
        const summary = document.createElement("summary");
        const label = document.createElement("span");
        label.className = "tree-folder-name";
        label.textContent = name;
        const count = document.createElement("span");
        count.className = "lora-from";
        count.textContent = countIn(dir);
        summary.append(label, count);
        folderExtra?.(summary, dir.path.slice(0, -1));
        const children = document.createElement("div");
        children.className = "tree-children";
        children.append(...renderNode(dir));
        folder.append(summary, children);
        folder.addEventListener("toggle", () => {
          if (forceOpen) return; // opened by the filter, not the user
          if (folder.open) openSet.add(dir.path);
          else openSet.delete(dir.path);
        });
        return folder;
      }),
    ...node.files.sort((a, b) => byName(nameOf(a), nameOf(b))).map(leaf),
  ];
  return renderNode(root);
}

// --- Model picker --------------------------------------------------------------
// The Model control is a button that opens a searchable list, with ComfyUI workflows
// laid out as a folder tree. The hidden <select id="model"> stays the source of truth
// — everything else still reads and sets it — so this only mirrors it: the list is
// built from its options, and picking one sets its value and fires "change".
const modelPickerBtn = document.getElementById("modelPickerBtn");
const modelPickerLabel = document.getElementById("modelPickerLabel");
const modelPickerModal = document.getElementById("modelPickerModal");
const modelPickerList = document.getElementById("modelPickerList");
const modelPickerSearch = document.getElementById("modelPickerSearch");
const modelPickerOpenFolders = new Set();

function syncModelPickerLabel() {
  const opt = modelSelect.options[modelSelect.selectedIndex];
  modelPickerLabel.textContent = opt ? opt.textContent : "Choose a model…";
}

// Code all over sets `modelSelect.value` directly, which fires no event, so the
// button's label hooks the setter itself; option changes come via the observer.
{
  const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
  Object.defineProperty(modelSelect, "value", {
    configurable: true,
    get() {
      return desc.get.call(this);
    },
    set(v) {
      desc.set.call(this, v);
      syncModelPickerLabel();
    },
  });
  new MutationObserver(() => {
    syncModelPickerLabel();
    if (!modelPickerModal.classList.contains("hidden")) renderModelPicker();
  }).observe(modelSelect, { childList: true, subtree: true, attributes: true, characterData: true });
  modelSelect.addEventListener("change", syncModelPickerLabel);
  syncModelPickerLabel();
}

function pickModel(value) {
  hide(modelPickerModal);
  modelPickerBtn.focus();
  if (value === modelSelect.value) return;
  modelSelect.value = value;
  modelSelect.dispatchEvent(new Event("change", { bubbles: true }));
}

function renderModelPicker() {
  const q = modelPickerSearch.value.trim().toLowerCase();
  const terms = q.split(/\s+/).filter(Boolean);
  const current = modelSelect.value;
  const leaf = (isTree) => (opt) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "model-picker-item";
    b.dataset.value = opt.value;
    // Inside the tree a workflow shows its own name; its folders are above it.
    b.textContent = isTree ? opt.textContent.split("/").pop() : opt.textContent;
    b.disabled = opt.disabled;
    if (opt.value === current) b.setAttribute("aria-current", "true");
    b.addEventListener("click", () => pickModel(opt.value));
    if (!isTree) return b;
    // A workflow also gets a ⋯ for rename / move / copy / delete.
    const row = document.createElement("div");
    row.className = "model-picker-row";
    row.append(b, wfMoreButton(`Manage ${b.textContent}`, () => openWorkflowMenu(opt)));
    return row;
  };
  const sections = [];
  for (const group of modelSelect.querySelectorAll("optgroup")) {
    const opts = [...group.querySelectorAll("option")].filter((o) => {
      const hay = o.textContent.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
    if (!opts.length) continue;
    const heading = document.createElement("div");
    heading.className = "model-picker-group";
    heading.textContent = group.label;
    sections.push(heading);
    // Only workflow names are paths; an API model's "480p/720p" is not a folder.
    if (group.hasAttribute("data-comfy"))
      sections.push(
        ...renderFolderTree(opts, {
          nameOf: (o) => o.textContent,
          forceOpen: !!q,
          openSet: modelPickerOpenFolders,
          leaf: leaf(true),
          folders: q ? [] : wfFolders, // empty folders too, unless searching
          // default/ is GENie's own, so it offers nothing to manage.
          folderExtra: (summary, path) => {
            if (path.split("/")[0].toLowerCase() === "default") return;
            summary.appendChild(wfMoreButton(`Manage folder ${path}`, () => openFolderMenu(path)));
          },
        }),
      );
    else sections.push(...opts.map(leaf(false)));
  }
  if (!sections.length) {
    const p = document.createElement("p");
    p.className = "muted comfy-import-empty";
    p.textContent = "Nothing matches that search.";
    sections.push(p);
  }
  modelPickerList.replaceChildren(...sections);
}

function openModelPicker() {
  modelPickerSearch.value = "";
  // Start with the selected workflow's folders open, so it's visible straight away.
  const opt = modelSelect.options[modelSelect.selectedIndex];
  if (opt?.value.startsWith("comfy:")) {
    const segs = opt.textContent.split("/").slice(0, -1);
    segs.forEach((_, i) => modelPickerOpenFolders.add(`${segs.slice(0, i + 1).join("/")}/`));
  }
  renderModelPicker();
  show(modelPickerModal);
  loadWfFolders().then(renderModelPicker); // adds any empty folders once known
  modelPickerList.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "center" });
  // A phone would pop its keyboard over the list; there the search waits for a tap.
  if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) modelPickerSearch.focus();
  else modelPickerModal.querySelector(".modal-box").focus();
}

// --- Managing workflows and folders (from the Model picker) ----------------------
// Each workflow and folder in the picker has a ⋯ menu; the server enforces the rules
// (/api/workflows/manage): default/ can't be changed and its workflows can only be
// copied out, nothing is overwritten, and deletes go to workflows/.trash/.
const wfManageModal = document.getElementById("wfManageModal");
const wfManageBody = document.getElementById("wfManageBody");
let wfFolders = []; // the user's folders, empty ones included

async function loadWfFolders() {
  try {
    wfFolders = (await (await fetch("/api/workflows/folders")).json()).data || [];
  } catch {
    wfFolders = [];
  }
}

function wfMoreButton(label, onClick) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "model-picker-more";
  b.textContent = "⋯";
  b.title = label;
  b.setAttribute("aria-label", label);
  b.addEventListener("click", (e) => {
    e.preventDefault(); // inside a <summary> this would toggle the folder
    e.stopPropagation();
    onClick();
  });
  return b;
}

async function wfManage(body) {
  let res, json;
  try {
    res = await fetch("/api/workflows/manage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    json = await res.json();
  } catch {
    throw new Error("Couldn't reach the GENie server.");
  }
  if (!res.ok) throw new Error(json?.msg || "That didn't work.");
  return json.data;
}

// Reload the lists after a change. `remap(value)` says where the selected model went
// (a moved workflow's new value), so the form follows it instead of falling back.
async function afterWfChange(remap) {
  const before = modelSelect.value;
  await Promise.all([loadWorkflows(), loadWfFolders()]);
  const want = remap?.(before);
  if (want && [...modelSelect.options].some((o) => o.value === want && !o.disabled))
    modelSelect.value = want;
  if (modelSelect.value !== before)
    modelSelect.dispatchEvent(new Event("change", { bubbles: true }));
  renderModelPicker();
}

const closeWfManage = () => hide(wfManageModal);
const wfEl = (tag, className, text) => {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text != null) el.textContent = text;
  return el;
};

// A list of actions for one workflow or folder.
function wfMenu(title, actions) {
  const list = wfEl("div", "wf-manage-actions");
  for (const a of actions) {
    const b = wfEl("button", a.danger ? "btn-secondary wf-danger" : "btn-secondary", a.label);
    b.type = "button";
    b.addEventListener("click", a.run);
    list.appendChild(b);
  }
  const foot = wfEl("div", "modal-actions");
  const cancel = wfEl("button", "btn-secondary", "Cancel");
  cancel.type = "button";
  cancel.addEventListener("click", closeWfManage);
  foot.appendChild(cancel);
  wfManageBody.replaceChildren(wfEl("h3", "wf-manage-title", title), list, foot);
  show(wfManageModal);
}

// One step: an optional name box and/or folder choice, then confirm. `run` gets
// { name, folder } and throws an Error whose message is shown in place.
function wfForm({ title, message, name, folder, confirmLabel, danger, run }) {
  const parts = [wfEl("h3", "wf-manage-title", title)];
  if (message) parts.push(wfEl("p", "muted wf-manage-msg", message));
  let nameInput, folderSelect;
  if (folder !== undefined) {
    const label = wfEl("label", "wf-manage-field", "Folder");
    folderSelect = document.createElement("select");
    folderSelect.appendChild(new Option("(top level)", ""));
    for (const f of wfFolders) folderSelect.appendChild(new Option(f, f));
    folderSelect.value = wfFolders.includes(folder) ? folder : "";
    label.appendChild(folderSelect);
    parts.push(label);
  }
  if (name !== undefined) {
    const label = wfEl("label", "wf-manage-field", "Name");
    nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.maxLength = 110;
    nameInput.autocomplete = "off";
    nameInput.value = name;
    label.appendChild(nameInput);
    parts.push(label);
  }
  const error = wfEl("p", "comfy-import-error wf-manage-msg");
  const foot = wfEl("div", "modal-actions");
  const cancel = wfEl("button", "btn-secondary", "Cancel");
  cancel.type = "button";
  cancel.addEventListener("click", closeWfManage);
  const ok = wfEl("button", danger ? "wf-danger" : "", confirmLabel);
  ok.type = "button";
  const submit = async () => {
    const value = nameInput ? nameInput.value.trim() : undefined;
    if (nameInput && !value) return (error.textContent = "Give it a name.");
    ok.disabled = true;
    error.textContent = "";
    try {
      await run({ name: value, folder: folderSelect ? folderSelect.value : undefined });
      closeWfManage();
    } catch (err) {
      error.textContent = err.message;
      ok.disabled = false;
    }
  };
  ok.addEventListener("click", submit);
  nameInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      submit();
    }
  });
  foot.append(cancel, ok);
  wfManageBody.replaceChildren(...parts, error, foot);
  show(wfManageModal);
  if (nameInput) {
    nameInput.focus();
    nameInput.select();
  }
}

const wfJoin = (folder, name) => (folder ? `${folder}/${name}` : name);

function openWorkflowMenu(opt) {
  const file = opt.value.slice("comfy:".length);
  const label = opt.textContent.replace(/\s*\(invalid JSON\)$/, "");
  const base = label.split("/").pop();
  // A shipped default's id is a bare filename though it's shown under default/.
  const shipped = label.startsWith("default/") && !file.includes("/");
  const folder = shipped ? "" : file.split("/").slice(0, -1).join("/");
  const follow = (to) => (v) => (v === opt.value ? `comfy:${to}` : null);

  const copy = {
    label: "Copy to…",
    run: () =>
      wfForm({
        title: `Copy “${base}”`,
        message: shipped
          ? "Shipped defaults stay where they are — this makes your own copy to change."
          : undefined,
        folder,
        name: shipped ? base : `${base} copy`,
        confirmLabel: "Copy",
        run: async ({ name, folder: dest }) => {
          await wfManage({ op: "copy", file, to: `${wfJoin(dest, name)}.json` });
          await afterWfChange();
        },
      }),
  };
  if (shipped) return wfMenu(label, [copy]);

  wfMenu(label, [
    {
      label: "Rename…",
      run: () =>
        wfForm({
          title: `Rename “${base}”`,
          name: base,
          confirmLabel: "Rename",
          run: async ({ name }) => {
            const to = `${wfJoin(folder, name)}.json`;
            if (to === file) return;
            await wfManage({ op: "move", file, to });
            await afterWfChange(follow(to));
          },
        }),
    },
    {
      label: "Move to…",
      run: () =>
        wfForm({
          title: `Move “${base}”`,
          message: "Its saved settings and History runs move with it.",
          folder,
          confirmLabel: "Move",
          run: async ({ folder: dest }) => {
            const to = `${wfJoin(dest, base)}.json`;
            if (to === file) return;
            await wfManage({ op: "move", file, to });
            await afterWfChange(follow(to));
          },
        }),
    },
    copy,
    {
      label: "Delete…",
      danger: true,
      run: () =>
        wfForm({
          title: `Delete “${base}”?`,
          message:
            "It leaves the Model list and goes to workflows/.trash/ on disk, where you can still get it back. Past runs stay in History but can't be re-imported.",
          confirmLabel: "Delete",
          danger: true,
          run: async () => {
            await wfManage({ op: "delete", file });
            await afterWfChange();
          },
        }),
    },
  ]);
}

function openFolderMenu(path) {
  const name = path.split("/").pop();
  const parent = path.split("/").slice(0, -1).join("/");
  const inside = [...modelSelect.options].filter((o) =>
    o.value.startsWith(`comfy:${path}/`),
  ).length;
  wfMenu(`${path}/`, [
    { label: "New folder inside…", run: () => openNewFolder(path) },
    {
      label: "Rename…",
      run: () =>
        wfForm({
          title: `Rename folder “${name}”`,
          message: inside ? "The workflows inside keep their settings and History runs." : undefined,
          name,
          confirmLabel: "Rename",
          run: async ({ name: next }) => {
            const to = wfJoin(parent, next);
            if (to === path) return;
            await wfManage({ op: "rename-folder", path, to });
            if (modelPickerOpenFolders.delete(`${path}/`)) modelPickerOpenFolders.add(`${to}/`);
            await afterWfChange((v) =>
              v.startsWith(`comfy:${path}/`) ? `comfy:${to}${v.slice(`comfy:${path}`.length)}` : null,
            );
          },
        }),
    },
    {
      label: "Delete…",
      danger: true,
      run: () =>
        wfForm({
          title: `Delete folder “${name}”?`,
          message:
            (inside
              ? `The ${inside === 1 ? "workflow" : `${inside} workflows`} inside ${inside === 1 ? "goes" : "go"} with it. `
              : "It's empty. ") +
            "The folder goes to workflows/.trash/ on disk, where you can still get it back.",
          confirmLabel: "Delete",
          danger: true,
          run: async () => {
            await wfManage({ op: "delete-folder", path });
            await afterWfChange();
          },
        }),
    },
  ]);
}

function openNewFolder(parent = "") {
  wfForm({
    title: parent ? `New folder in “${parent}”` : "New folder",
    name: "",
    confirmLabel: "Create",
    run: async ({ name }) => {
      const path = wfJoin(parent, name);
      await wfManage({ op: "mkdir", path });
      if (parent) modelPickerOpenFolders.add(`${parent}/`);
      await afterWfChange();
    },
  });
}

document.getElementById("modelPickerNewFolder").addEventListener("click", () => openNewFolder());
wfManageModal.addEventListener("click", (e) => {
  if (e.target === wfManageModal) closeWfManage();
});
wfManageModal.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.stopPropagation();
    closeWfManage();
  }
});

modelPickerBtn.addEventListener("click", openModelPicker);
modelPickerSearch.addEventListener("input", renderModelPicker);
modelPickerSearch.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  // Enter takes the first match.
  modelPickerList.querySelector(".model-picker-item:not(:disabled)")?.click();
});
document
  .getElementById("modelPickerClose")
  .addEventListener("click", () => hide(modelPickerModal));
modelPickerModal.addEventListener("click", (e) => {
  if (e.target === modelPickerModal) hide(modelPickerModal);
});
modelPickerModal.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    hide(modelPickerModal);
    modelPickerBtn.focus();
  }
});

async function importComfyWorkflow(w, btn) {
  if (
    w.imported &&
    !confirm(
      `Replace GENie's copy of “${w.name}” with the version saved in ComfyUI now?\n\n` +
        "Your ComfyUI workflow isn't touched. Settings you've already picked for it in GENie are kept.",
    )
  )
    return;
  btn.disabled = true;
  btn.textContent = "Importing…";
  let result;
  try {
    const res = await fetch("/api/comfy/import-workflow", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: w.path,
        overwrite: !!w.imported,
        blank: comfyImportBlank.checked,
      }),
    });
    const json = await res.json();
    if (res.ok) {
      const warnings = json.data.warnings || [];
      const c = json.data.cleared;
      const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
      const clearedParts =
        c ?
          [
            c.media && plural(c.media, "media file"),
            c.prompt && "the prompt",
            c.loras && plural(c.loras, "LoRA"),
          ].filter(Boolean)
        : [];
      result = {
        ok: true,
        lead:
          `Imported as “${json.data.name}” (${json.data.nodes} nodes).` +
          (clearedParts.length ? ` Cleared ${clearedParts.join(", ")}.` : "") +
          (warnings.length ? " Worth checking before you run it:" : ""),
        lines: warnings,
      };
      w.imported = true;
      w.changed = false;
      w.file = json.data.file;
    } else {
      result = { ok: false, lead: json.msg || "Import failed.", lines: json.errors || [] };
    }
  } catch {
    result = { ok: false, lead: "Couldn't reach the GENie server.", lines: [] };
  }
  comfyImportResults.set(w.path, result);
  if (result.ok) await loadWorkflows(); // the copy is now a pickable model
  renderComfyImport();
}

function useImportedWorkflow(file) {
  const value = `comfy:${file}`;
  if (![...modelSelect.options].some((o) => o.value === value && !o.disabled)) return;
  modelSelect.value = value;
  modelSelect.dispatchEvent(new Event("change", { bubbles: true }));
  hide(comfyImportModal);
}

document.getElementById("comfyImportOpen").addEventListener("click", openComfyImport);
comfyImportSearch.addEventListener("input", renderComfyImport);
document
  .getElementById("comfyImportClose")
  .addEventListener("click", () => hide(comfyImportModal));
comfyImportModal.addEventListener("click", (e) => {
  if (e.target === comfyImportModal) hide(comfyImportModal);
});
comfyImportModal.addEventListener("keydown", (e) => {
  if (e.key === "Escape") hide(comfyImportModal);
});

function makeComfyLoraControl(loraOptions, offline, workflowLoras = []) {
  const field = document.createElement("div");
  field.className = "field comfy-loras";
  field.style.gridColumn = "span 12";
  field.innerHTML =
    `<div class="field-head"><span>LoRAs <span class="hint">` +
    (workflowLoras.length ?
      `(${workflowLoras.length} already in this workflow, listed first — uncheck to leave one out · strength −5 to 5)`
    : `(added on top of the workflow · strength −5 to 5)`) +
    `</span></span></div>` +
    `<div class="lora-rows"></div>`;
  const rowsEl = field.querySelector(".lora-rows");
  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.className = "btn-secondary lora-add";
  addBtn.textContent = "+ Add LoRA";
  const browseBtn = document.createElement("button");
  browseBtn.type = "button";
  browseBtn.className = "btn-secondary lora-add";
  browseBtn.textContent = "📚 Browse LoRAs";
  browseBtn.title = "Pick from the LoRAs marked with this model's type";
  browseBtn.addEventListener("click", openLoraBrowser);
  const btns = document.createElement("div");
  btns.className = "lora-buttons";
  btns.append(addBtn, browseBtn);
  field.appendChild(btns);

  if (offline) {
    const n = document.createElement("p");
    n.className = "muted";
    n.textContent = "Start ComfyUI to add LoRAs.";
    field.appendChild(n);
    addBtn.disabled = true;
    browseBtn.disabled = true;
  }

  // `from` set = one of the workflow's own LoRA nodes: tagged, and kept in the list
  // (unchecking is what switches it off, so it can always be put back).
  const addRow = (name = "", strength = 1, enabled = true, from = null) => {
    const row = document.createElement("div");
    row.className = "lora-row";
    if (from) {
      row.dataset.nodeId = from.nodeId;
      row.classList.add("lora-baked");
    }
    // A disabled LoRA stays in the loadout (and is saved) but isn't injected — which
    // is different from a strength of 0.
    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.className = "lora-enabled";
    chk.checked = enabled !== false;
    chk.title =
      from ?
        `From the workflow (${from.title}) — unchecked takes it out of the graph for the run`
      : "Enable this LoRA — unchecked keeps it in the loadout but doesn't apply it";
    const loraOpts = loraOptions.map((o) => ({ label: o, value: o }));
    if (name && !loraOptions.includes(name))
      loraOpts.push({ label: `${name} (not installed)`, value: name });
    const sel = makeSearchableSelect(
      loraOpts,
      name || "",
      "Type to filter LoRAs…",
    );
    sel.classList.add("lora-name");
    const str = document.createElement("input");
    str.type = "number";
    str.className = "lora-strength";
    str.min = -5;
    str.max = 5;
    str.step = 0.01;
    str.value = strength;
    str.title = "Strength (−5 to 5)";
    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "x";
    rm.textContent = "×";
    if (from) {
      // The workflow owns this one — it goes back if you re-check it, so it isn't dropped
      // from the list; the checkbox is what leaves it out of a run.
      rm.disabled = true;
      rm.title = "From the workflow — uncheck it to leave it out";
    } else {
      rm.title = "Remove LoRA";
      rm.addEventListener("click", () => row.remove());
    }
    const info = makeLoraInfoButton(sel);
    const syncDim = () => row.classList.toggle("lora-off", !chk.checked);
    chk.addEventListener("change", syncDim);
    syncDim();
    row.append(chk, sel, str);
    if (from) {
      const tag = document.createElement("span");
      tag.className = "lora-from";
      const syncTag = () => {
        const differs = String(sel.value) !== String(from.name);
        tag.textContent = differs ? "overriding" : "in workflow";
        tag.classList.toggle("lora-overridden", differs);
        tag.title =
          differs ?
            `The workflow loads “${from.name}” here (${from.title}, node ${from.nodeId})`
          : `This LoRA is part of the workflow file (${from.title}, node ${from.nodeId})`;
      };
      syncTag();
      sel.addEventListener("change", syncTag);
      row.appendChild(tag);
    }
    row.append(info, rm);
    rowsEl.appendChild(row);
  };
  addBtn.addEventListener("click", () => addRow(loraOptions[0] || "", 1, true));

  return {
    el: field,
    options: loraOptions, // installed LoRA files
    addLora: (name) => addRow(name, 1, true),
    // All rows (incl. disabled) with their on/off state — for saving the loadout.
    getLoras: () =>
      [...rowsEl.querySelectorAll(".lora-row")]
        .map((r) => ({
          name: r.querySelector(".lora-name").value,
          strength: Number(r.querySelector(".lora-strength").value),
          enabled: r.querySelector(".lora-enabled").checked,
          ...(r.dataset.nodeId ? { nodeId: r.dataset.nodeId } : {}),
        }))
        .filter((l) => l.name),
    // The workflow's own LoRAs always head the list; `arr` (saved settings, or a
    // re-imported run) supplies their state by nodeId, then the added ones follow.
    setLoras: (arr) => {
      const saved = Array.isArray(arr) ? arr : [];
      rowsEl.innerHTML = "";
      for (const w of workflowLoras) {
        const s = saved.find((x) => String(x.nodeId) === String(w.nodeId));
        addRow(
          s?.name || w.name,
          typeof s?.strength === "number" ? s.strength : w.strength,
          s?.enabled !== false,
          w,
        );
      }
      for (const l of saved.filter((x) => !x.nodeId && x.name))
        addRow(
          l.name,
          typeof l.strength === "number" ? l.strength : 1,
          l.enabled !== false,
        );
    },
  };
}

// A type-to-filter single-select for long option lists (models, LoRAs, samplers…).
// Behaves like a <select> for callers: exposes a `.value` property (get/set) and
// fires "change", so it drops in wherever a native select's `.value` was read.
// `options` are strings or { label, value }.
function makeSearchableSelect(
  options,
  initialValue = "",
  placeholder = "Type to filter…",
) {
  const opts = (options || []).map((o) =>
    typeof o === "string" ? { label: o, value: o } : o,
  );
  const root = document.createElement("div");
  root.className = "combo-search";
  const input = document.createElement("input");
  input.type = "text";
  input.className = "combo-search-input";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.placeholder = placeholder;
  const list = document.createElement("div");
  list.className = "combo-search-list hidden";
  root.append(input, list);

  let current = initialValue || "";
  let matches = [];
  let highlight = -1;
  const labelFor = (v) => opts.find((o) => o.value === v)?.label ?? v ?? "";
  const isOpen = () => !list.classList.contains("hidden");

  function paint() {
    list.innerHTML = "";
    if (!matches.length) {
      const none = document.createElement("div");
      none.className = "combo-search-empty";
      none.textContent = "No matches";
      list.appendChild(none);
      return;
    }
    matches.forEach((o, i) => {
      const item = document.createElement("div");
      item.className = "combo-search-item";
      if (o.value === current) item.classList.add("selected");
      if (i === highlight) item.classList.add("active");
      item.textContent = o.label;
      item.title = o.label; // full path on hover when the row is truncated
      item.addEventListener("mousedown", (e) => {
        e.preventDefault(); // keep input focus, beat the blur
        pick(o.value);
      });
      list.appendChild(item);
    });
    if (highlight >= 0)
      list.children[highlight]?.scrollIntoView({ block: "nearest" });
  }

  function filter(text) {
    const f = (text || "").trim().toLowerCase();
    matches =
      f ? opts.filter((o) => o.label.toLowerCase().includes(f)) : opts.slice();
    highlight = -1;
    paint();
  }
  function open() {
    filter("");
    list.classList.remove("hidden");
    input.select();
  }
  function close() {
    list.classList.add("hidden");
    input.value = labelFor(current); // always fall back to a valid selection
  }
  function pick(v) {
    current = v;
    input.value = labelFor(v);
    close();
    root.dispatchEvent(new Event("change", { bubbles: true }));
  }

  input.addEventListener("focus", open);
  input.addEventListener("click", () => {
    if (!isOpen()) open();
  });
  input.addEventListener("input", () => filter(input.value));
  input.addEventListener("blur", () =>
    setTimeout(() => {
      if (isOpen()) close();
    }, 100),
  );
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!isOpen()) return open();
      highlight = Math.min(highlight + 1, matches.length - 1);
      paint();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      highlight = Math.max(highlight - 1, 0);
      paint();
    } else if (e.key === "Enter") {
      if (isOpen()) {
        e.preventDefault();
        // The top match only once you've typed a filter — Enter on a freshly opened
        // (unfiltered) list keeps the current pick rather than taking the first entry.
        const typed = input.value.trim() && input.value !== labelFor(current);
        const o = matches[highlight] || (typed ? matches[0] : null);
        if (o) pick(o.value);
        else close();
      }
    } else if (e.key === "Escape") {
      if (isOpen()) {
        e.preventDefault();
        close();
        input.blur();
      }
    }
  });

  input.value = labelFor(current);
  Object.defineProperty(root, "value", {
    get: () => current,
    set: (v) => {
      current = v ?? "";
      input.value = labelFor(current);
    },
    configurable: true,
  });
  return root;
}

// What a node section's Reset puts back in one control — never the workflow's own
// value: the node_types entry's `recommended` value, else ComfyUI's node default
// (steps 20, a filename prefix), else blank for text (a prompt) or the first choice
// for a dropdown (ComfyUI's implicit default, e.g. the first installed model).
// `undefined` means nothing to reset to — a number with no default keeps its value.
function comfyResetValue(token, type, choices) {
  const known = (v) =>
    v !== undefined &&
    v !== null &&
    (type !== "select" || choices.some((o) => o.value === String(v)));
  if (known(token.recommended)) return token.recommended;
  if (known(token.nodeDefault)) return token.nodeDefault;
  if (type === "select") return choices[0]?.value;
  if (type === "text" || type === "textarea") return "";
  return undefined;
}

// A workflow's nodes are the workflow; the files named in them are only a starting
// point, and a name you don't have is quietly replaced by your own selection — no
// warning, nothing to answer. The one thing worth saying is where the UI looks empty
// but the workflow's own file would still be loaded: an untouched reference field (see
// comfyDefaultNotes), which the run silently inherits from the export.
const comfyDefaultNotes = new Set(); // sync() per reference field that can fall back

function syncComfyDefaultNotes() {
  for (const sync of comfyDefaultNotes) sync();
}

// Build one scalar control (select / number / text / textarea) and register it,
// appending it to `container` (the main grid, or the ComfyUI Settings drawer).
function renderScalarControl(token, type, container = comfyControlsEl) {
  const field = document.createElement("div");
  field.className = "field";
  field.style.gridColumn = `span ${comfySpan(token, type)}`;
  const head = document.createElement("div");
  head.className = "field-head";
  const labelText = token.label || prettyLabel(token.name);
  // A control named the same as its section ("Prompt" inside Prompt) needs no label of
  // its own — the section's summary already says it. The head stays for a seed's
  // after-generate/dice controls; otherwise it's removed below.
  // Only for a section's sole control, so a multi-control section keeps every label.
  const echoesGroup =
    !!token.soleInGroup &&
    !!token.group?.label &&
    labelText.trim().toLowerCase() === token.group.label.trim().toLowerCase();
  if (!echoesGroup) head.innerHTML = `<span>${escapeHtmlJs(labelText)}</span>`;
  field.appendChild(head);
  let afterMode = null; // seed "control after generate" <select>, if present

  // A combo token's options come from ComfyUI (plain installed-file names); an
  // author's inline options are "value" or "Label=value" (e.g. Enabled=1|Disabled=0)
  // so the dropdown can show a friendly label while writing a different value.
  const parsedOptions =
    type === "select" ?
      (token.combo ? token.comboOptions || [] : token.options || []).map(
        (o) => {
          if (token.combo) return { label: String(o), value: String(o) };
          const i = String(o).indexOf("=");
          return i >= 0 ?
              { label: o.slice(0, i).trim(), value: o.slice(i + 1).trim() }
            : { label: o, value: o };
        },
      )
    : [];
  // A dropdown whose option values are all numbers should send a number (never for
  // a combo, whose values are filenames/choices).
  const numericSelect =
    token.type !== "str" &&
    type === "select" &&
    !token.combo &&
    parsedOptions.length > 0 &&
    parsedOptions.every(
      (o) => o.value !== "" && !Number.isNaN(Number(o.value)),
    );

  let input;
  if (type === "toggle") {
    // A checkbox, labeled beside it rather than above (no field-head).
    const asBool = (v) => v === true || v === "true" || v === 1 || v === "1";
    input = document.createElement("input");
    input.type = "checkbox";
    input.checked = asBool(token.default);
    const label = document.createElement("label");
    label.className = "inline";
    label.append(
      input,
      document.createTextNode(` ${token.label || prettyLabel(token.name)}`),
    );
    head.remove();
    field.classList.add("field-toggle");
    field.appendChild(label);
    container.appendChild(field);
    const resetTo = comfyResetValue(token, type, []);
    const toggleCtrl = {
      name: token.name,
      el: field,
      input,
      onChange: null, // set by whoever needs to follow it (a loader swap's sections)
      getValue: async () => input.checked,
      peek: () => input.checked,
      set: (v) => {
        input.checked = asBool(v);
        toggleCtrl.onChange?.();
      },
      pin: !!token.pin,
      lock: (on) => {
        input.disabled = !!on;
        toggleCtrl.locked = !!on;
        field.classList.toggle("locked", !!on);
      },
      groupKey: token.group?.key ?? null,
      reset:
        resetTo === undefined ? null : (
          () => {
            input.checked = asBool(resetTo);
            toggleCtrl.onChange?.();
          }
        ),
    };
    input.addEventListener("change", () => toggleCtrl.onChange?.());
    comfyFields.push(toggleCtrl);
    return;
  }
  // ComfyUI lists a model by its path inside the folder ("Minimax\h3.safetensors"), so a
  // workflow that names the bare file (or was exported with it in another subfolder)
  // matches nothing. The same filename elsewhere in the tree is the file it meant —
  // taken when it's unambiguous, rather than silently falling back to the first entry.
  const baseName = (v) =>
    String(v ?? "")
      .split(/[\\/]/)
      .pop()
      .toLowerCase();
  const sameFileElsewhere = (v) => {
    if (!token.combo || !v) return null;
    const hits = parsedOptions.filter((o) => baseName(o.value) === baseName(v));
    return hits.length === 1 ? hits[0].value : null;
  };
  if (type === "select") {
    const initial =
      parsedOptions.some((o) => o.value === token.default) ?
        token.default
      : (sameFileElsewhere(token.default) ?? parsedOptions[0]?.value ?? "");
    if (parsedOptions.length > 10) {
      // Long lists (models, samplers, …) get a type-to-filter dropdown.
      input = makeSearchableSelect(parsedOptions, initial);
    } else {
      input = document.createElement("select");
      for (const o of parsedOptions)
        input.appendChild(new Option(o.label, o.value));
      input.value = initial;
    }
  } else if (type === "textarea") {
    input = document.createElement("textarea");
    // Prompts get room to write in; negative prompts are usually short.
    input.rows = /prompt/i.test(token.name) && !/negative/i.test(token.name) ? 15 : 4;
    input.value = token.default || "";
  } else {
    input = document.createElement("input");
    input.type = type === "number" ? "number" : "text";
    input.value = token.default || "";
    // Numeric range/step from /object_info, when the field carried it.
    if (type === "number") {
      if (token.min != null) input.min = token.min;
      if (token.max != null) input.max = token.max;
      // No step known (offline, or an input /object_info doesn't describe): allow any
      // value, or the browser's default step of 1 rejects decimals like 1.5.
      input.step = token.step != null ? token.step : "any";
    }
    if (type === "number" && token.name.toLowerCase().includes("seed")) {
      // "Control after generate" mirrors ComfyUI's seed widget: how the seed
      // changes for the next run after you queue one.
      afterMode = document.createElement("select");
      afterMode.className = "seed-after";
      afterMode.title = "Control after generate";
      for (const m of ["fixed", "increment", "decrement", "randomize"])
        afterMode.appendChild(new Option(m, m));
      afterMode.value = "fixed";
      const dice = document.createElement("button");
      dice.type = "button";
      dice.className = "link-btn";
      dice.textContent = "🎲";
      dice.title = "Randomize now";
      dice.addEventListener("click", () => {
        input.value = randomSeed();
      });
      head.appendChild(afterMode);
      head.appendChild(dice);
    }
  }
  // The workflow's main prompt (the first one, if a workflow tokenizes several) is
  // what a model switch carries over, so it wears the lock — see carryOnSwitch.
  const isPrompt =
    type === "textarea" &&
    isCarryPromptName(token.name) &&
    !comfyFields.some((f) => f.isPrompt);
  if (isPrompt) {
    const tools = document.createElement("span");
    tools.className = "field-head-tools";
    tools.appendChild(makeCarryLock());
    head.appendChild(tools);
  }
  if (!head.childElementCount) head.remove(); // label suppressed and nothing else in the head
  field.appendChild(input);
  container.appendChild(field);
  if (isPrompt) {
    // Prompt / Saved Prompts tabs + Save, like the kie.ai prompt.
    installPromptTools({
      field,
      head,
      textarea: input,
      labelEl: echoesGroup ? null : head.firstElementChild,
      labelText: echoesGroup ? "Prompt" : labelText,
    });
  }
  const readValue = () =>
    type === "number" || numericSelect ? Number(input.value) : input.value;
  // A saved model pick ComfyUI doesn't list right now (file moved or renamed, or the
  // list read mid-restart) is kept as-is and flagged, never swapped for the first
  // installed entry — that swap would be saved and quietly break every later run.
  const isListed = (v) =>
    input.tagName === "SELECT" ?
      [...input.options].some((o) => !o.dataset.missing && o.value === String(v))
    : parsedOptions.some((o) => o.value === String(v));
  let missingNote = null;
  const flagMissing = () => {
    const v = String(input.value ?? "");
    const missing = token.combo && v !== "" && !isListed(v);
    field.classList.toggle("value-missing", missing);
    if (missing && !missingNote) {
      missingNote = document.createElement("div");
      missingNote.className = "field-missing-note";
      field.appendChild(missingNote);
    }
    if (missingNote) {
      missingNote.textContent =
        missing ? "Not in ComfyUI's list — refresh, or pick another" : "";
      missingNote.hidden = !missing;
    }
  };
  if (type === "select" && token.combo) input.addEventListener("change", flagMissing);
  const resetTo = comfyResetValue(token, type, parsedOptions);
  const ctrl = {
    name: token.name,
    isPrompt,
    getValue: async () => readValue(),
    peek: readValue, // sync read, for saving last-used defaults
    set: (v) => {
      if (type === "select" && token.combo && input.tagName === "SELECT") {
        input.querySelector("option[data-missing]")?.remove();
        if (v != null && v !== "" && !isListed(v)) {
          const o = new Option(`⚠ ${v}`, String(v));
          o.dataset.missing = "1";
          input.prepend(o);
        }
      }
      input.value = v;
      if (type === "select") flagMissing();
    },
    // Declared "; pin": must not drift between a run and its continuation, so the
    // form locks it while one is armed.
    pin: !!token.pin,
    lock: (on) => {
      input.disabled = !!on;
      ctrl.locked = !!on;
      field.classList.toggle("locked", !!on);
    },
    // The node section's Reset (see resetComfyGroup).
    groupKey: token.group?.key ?? null,
    reset:
      resetTo === undefined ? null : (
        () => {
          input.value = type === "select" ? String(resetTo) : resetTo;
          if (type === "select") flagMissing();
        }
      ),
    // True when Reset would blank a typed multi-line text (a prompt), so it asks first.
    wouldClear: () =>
      type === "textarea" &&
      resetTo === "" &&
      String(input.value).trim() !== "",
  };
  if (afterMode) {
    ctrl.advance = () => {
      const cur = Number(input.value) || 0;
      if (afterMode.value === "increment") input.value = cur + 1;
      else if (afterMode.value === "decrement") input.value = cur - 1;
      else if (afterMode.value === "randomize") input.value = randomSeed();
    };
    // Remember the fixed/increment/decrement/randomize choice in last-used settings.
    ctrl.peekAfter = () => afterMode.value;
    ctrl.setAfter = (v) => {
      if (v) afterMode.value = v;
    };
  }
  comfyFields.push(ctrl);
}

// A multi-file control for a numbered token series (picture1, picture2, …). Built
// on the same reference-list component as the kie.ai fields — so it gets drag-to-
// reorder, "view full size", and the gallery picker for free — with numbered
// badges ("Picture 1, 2…"). The Nth file fills the Nth token; unfilled tokens are
// pruned at submit.
let comfyListSeq = 0;
function makeComfyMediaMulti(
  base,
  mediaKind,
  tokenNames,
  tail = null,
  soundtracks = [],
  labelText = null,
) {
  const label = labelText || prettyLabel(base);
  const max = tokenNames.length;
  const list = makeMediaList(`comfy-${base}-${comfyListSeq++}`, {
    mediaType: mediaKind,
    build: true, // create our own field DOM (no static markup)
    gallery: true, // per-field "Pick from gallery"
    localOnly: true, // ComfyUI needs a saved file, not a hosted URL
    max,
    title: label,
    label,
    labelSep: " ", // "Picture 1" rather than "Picture1"
    hint:
      max > 1 ?
        `(up to ${max}, in order — drag to reorder)`
      : "(one file)",
    tail: !!tail, // loader can skip frames → offer a per-file "use last N sec"
    tailGrid: tail?.grid || null,
    onChange: refreshComfyRefTags, // reference tags depend on what's filled
  });

  const ready = () => list.items.filter((i) => i.status === "ready");

  return {
    el: list.el,
    isMultiMedia: true,
    mediaKind,
    // Filled slots in order, and whether slot i's loader carries its own soundtrack
    // (which claims an <Audio j> label ahead of that video's <Video k>).
    filledMedia: () => ready().map((i) => ({ name: i.name })),
    soundtrackAt: (i) => !!soundtracks[i],
    mediaKey: base,
    capacity: max,
    // Restore previously-used files (last-used defaults, or history re-import).
    setMedia(arr) {
      list.items = [];
      for (const it of (arr || []).slice(0, max)) {
        if (it?.id)
          list.addFromGallery({
            id: it.id,
            localUrl: it.url,
            name: it.name,
            tail: it.tail,
          });
        else if (it?.outputUrl) list.addOutput({ url: it.outputUrl, name: it.name });
      }
      list.render();
    },
    // Re-apply per-file tails from a History entry, which keys them by token name
    // (older entries have none — the files then keep whatever the field restored).
    setTails(byToken) {
      if (!byToken) return;
      const filled = list.items.filter((i) => i.status === "ready");
      tokenNames.forEach((name, i) => {
        const seconds = Number(byToken[name]?.seconds);
        if (filled[i] && seconds > 0) filled[i].tailSec = seconds;
      });
      list.renderTails();
    },
    // Append one saved file (from a history card's reference thumbnail). Respects
    // the field's capacity; returns false if it's full or the item has no local id.
    addMedia(item) {
      if (!item?.id) return false;
      if (ready().length >= max) return false;
      list.addFromGallery({ id: item.id, localUrl: item.url, name: item.name });
      return true;
    },
    // A History card's output file, used in place (see makeMediaList's addOutput).
    addOutput: (o) => list.addOutput(o),
    // The filled files in order, gallery ones by id and History outputs by URL — what a
    // run records when it has any of the latter (they aren't in its gallery ids).
    sources: () =>
      ready()
        .map((i) =>
          i.outputUrl ? { outputUrl: i.outputUrl, name: i.name }
          : i.localId ? { id: i.localId, name: i.name }
          : null,
        )
        .filter(Boolean),
    peekMedia: () =>
      ready()
        .filter((i) => i.localId)
        .map((i) => {
          const m = { id: i.localId, url: i.thumb, name: i.name };
          if (i.tailSec > 0) m.tail = i.tailSec; // remembered per-file reference tail
          return m;
        }),
    localIds: () => list.localIds(),
    // { tokenName: {seconds, id} } for the filled slots that asked for a tail.
    tailSpec() {
      const spec = {};
      list.tails().forEach((t, i) => {
        if (t.seconds > 0 && tokenNames[i]) spec[tokenNames[i]] = t;
      });
      return spec;
    },
    async resolve() {
      const values = {};
      const prune = [];
      const filled = ready();
      for (let i = 0; i < tokenNames.length; i++) {
        const it = filled[i];
        if (!it) {
          prune.push(tokenNames[i]);
          continue;
        }
        if (!it.localId && !it.outputUrl)
          throw new Error(
            `${label}: drop a file (URL inputs aren't supported for local workflows).`,
          );
        if (!it.comfyRef) {
          const res = await fetch("/api/comfy/upload", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...(it.outputUrl ? { outputUrl: it.outputUrl } : { id: it.localId }),
              comfyInstanceId: comfyInstanceId(),
            }),
          });
          const data = await res.json();
          if (!res.ok || !data.data?.filename)
            throw new Error(data.msg || `Failed to upload ${tokenNames[i]}`);
          it.comfyRef = data.data.filename;
        }
        values[tokenNames[i]] = it.comfyRef;
      }
      return { values, prune };
    },
  };
}

// A dynamic reference collection (1+ images / videos / audio) for a recognized node
// like MiniMax H3. Reuses the multi-upload component; the difference from a token
// series is submit-side: filled files are uploaded, gathered in order, and the
// server injects one loader node per file wired into the target node (no pre-wired
// slots to prune). `ref` is a descriptor from workflow-meta's `references`.
function makeComfyReference(ref, baked = []) {
  const max = ref.max || 9;
  const slotNames = Array.from(
    { length: max },
    (_, i) => `${ref.name}_${i + 1}`,
  );
  const ctrl = makeComfyMediaMulti(
    ref.name,
    ref.kind,
    slotNames,
    ref.tail || null, // per-file "use last N sec" where the loader can skip frames
    [],
    ref.label,
  );
  ctrl.isMultiMedia = false; // not a token series — don't route through values/prune
  ctrl.isReferenceCollection = true;
  ctrl.collectionName = ref.name;
  // The workflow's own files wired into this reference. While you add none of your
  // own, they're what the run uses — which the field looks empty for, so it says so.
  // (Unchecking one in "Media in this workflow" takes it out, and the note with it.)
  if (baked.length) {
    const note = document.createElement("p");
    note.className = "comfy-missing hidden";
    ctrl.el.appendChild(note);
    const sync = () => {
      const live =
        comfyMediaControl ?
          comfyMediaControl
            .getMedia()
            .filter(
              (m) =>
                baked.some((b) => String(b.nodeId) === String(m.nodeId)) &&
                m.enabled !== false,
            )
        : baked.map((b) => ({ file: b.file }));
      const show = live.length > 0 && ctrl.filledMedia().length === 0;
      note.classList.toggle("hidden", !show);
      if (show) {
        note.textContent =
          `⚠ Nothing loaded here — the run uses what the workflow already has: ` +
          `${live.map((m) => `“${m.file}”`).join(", ")}.`;
      }
    };
    comfyDefaultNotes.add(sync);
  }

  // Uploaded ComfyUI filenames for the filled slots, in order — what the server
  // injects loaders for.
  ctrl.resolveOrdered = async () => {
    const { values } = await ctrl.resolve();
    return slotNames.map((n) => values[n]).filter(Boolean);
  };
  return ctrl;
}

// Prefill the active workflow's controls from a saved values blob. Scalar values
// live at the top level; last-used media files (if any) live under `__media`,
// keyed by control (media can't be restored from a saved values blob otherwise).
function prefillComfyControls(values) {
  const media = values.__media || null;
  const after = values.__after || null;
  for (const f of comfyFields) {
    if (media && typeof f.setMedia === "function" && f.mediaKey in media) {
      f.setMedia(media[f.mediaKey]);
    } else if (f.name in values && typeof f.set === "function") {
      f.set(values[f.name]);
    }
    if (after && typeof f.setAfter === "function" && f.name in after)
      f.setAfter(after[f.name]);
  }
  for (const update of comfyPreviewUpdaters) update(); // the values just changed under them
}

// Re-populate a ComfyUI workflow's media fields from a saved History entry's
// gallery ids. Ids are resolved to the saved files and distributed across the
// media controls of each kind in order (each takes up to its capacity).
async function restoreComfyMedia(entry) {
  const localIds = entry.mediaLocalIds || { image: entry.imageLocalIds || [] };
  const kinds = ["image", "video", "audio"];
  const refSources = entry.input?.refSources || null; // fields that held History outputs
  if (!kinds.some((k) => (localIds[k] || []).length) && !refSources) return;
  let saved = [];
  try {
    saved = await fetch("/api/images")
      .then((r) => r.json())
      .then((d) => d.data || []);
  } catch {
    return;
  }
  const byId = new Map(saved.map((i) => [i.id, i]));
  for (const kind of kinds) {
    const items = (localIds[kind] || [])
      .map((id) => byId.get(id))
      .filter(Boolean)
      .map((i) => ({ id: i.id, url: i.localUrl, name: i.name }));
    let queue = items;
    for (const f of comfyFields) {
      if (f.mediaKind !== kind || typeof f.setMedia !== "function") continue;
      f.setMedia(queue.slice(0, f.capacity || 1));
      queue = queue.slice(f.capacity || 1);
    }
  }
  // A field that held History outputs gets its exact files back, in order.
  if (refSources) {
    for (const f of comfyFields) {
      if (typeof f.setMedia !== "function" || !(f.mediaKey in refSources)) continue;
      f.setMedia(
        refSources[f.mediaKey]
          .map((s) => {
            if (s.outputUrl) return s;
            const g = byId.get(s.id);
            return g ? { id: g.id, url: g.localUrl, name: g.name } : null;
          })
          .filter(Boolean),
      );
    }
  }
  // Re-apply the run's per-reference tails (absent on entries from before the
  // feature, and on runs that used whole clips).
  if (entry.input?.tails) {
    for (const f of comfyFields)
      if (typeof f.setTails === "function") f.setTails(entry.input.tails);
  }
}

// Per-workflow config, saved server-side (settings/comfy/<file>.json) so it's
// shared across devices: control values, media picks (by gallery id/url under
// `__media`), seed modes (`__after`), and the dynamic LoRA list. Loaded in
// renderComfyControls; token `=default`s are the base and these override them.
async function saveComfySettings(file) {
  const data = { __media: {}, __after: {} };
  for (const f of comfyFields) {
    if (typeof f.peekMedia === "function")
      data.__media[f.mediaKey] = f.peekMedia();
    else if (typeof f.peek === "function") data[f.name] = f.peek();
    if (typeof f.peekAfter === "function") data.__after[f.name] = f.peekAfter();
  }
  if (comfyLoraControl) data.loras = comfyLoraControl.getLoras();
  if (comfyMediaControl) data.workflowMedia = comfyMediaControl.getMedia();
  if (comfyBypassControl) data.bypass = comfyBypassControl.getDisabled();
  try {
    const res = await fetch(`/api/comfy/settings?file=${encodeURIComponent(file)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    return res.ok; // whether it was stored (the ⋯ menu's Save settings says so)
  } catch (err) {
    console.error("Failed to save comfy settings:", err);
    return false;
  }
}

// Gather token values (uploading media to ComfyUI as needed). Empty optional media
// controls are returned in `prune` so the server can drop their loader nodes.
// `promptOverride` (an active saved prompt's export) replaces the main prompt field's value.
async function collectComfyValues(promptOverride = null) {
  const values = {};
  const prune = [];
  const references = {}; // { collectionName: [comfyFilename, …] } for injected ref media
  const tails = {}; // per-reference "use last N sec" (the server turns it into frames)
  for (const f of comfyFields) {
    if (typeof f.tailSpec === "function") Object.assign(tails, f.tailSpec());
    if (f.isReferenceCollection) {
      references[f.collectionName] = await f.resolveOrdered();
      continue;
    }
    if (f.isMultiMedia) {
      const r = await f.resolve(); // fills the filled slots, prunes the empty ones
      Object.assign(values, r.values);
      prune.push(...r.prune);
      continue;
    }
    if (f.isMedia && !f.hasDefault && !f.localId()) {
      prune.push(f.name); // nothing selected — prune this reference loader
      continue;
    }
    values[f.name] =
      f.isPrompt && promptOverride != null ?
        promptOverride
      : await f.getValue();
  }
  // Wildcards: fresh picks per call (each queued run), one memo across the fields so a
  // :1 pick in the prompt carries into, say, the negative prompt. `templates` keeps the
  // unresolved text of each field that had tokens (for Re-import).
  const templates = {};
  const memo = new Map();
  for (const [name, v] of Object.entries(values)) {
    if (typeof v !== "string" || !hasPromptTokens(v)) continue;
    templates[name] = v;
    values[name] = resolveWildcards(v, memo);
  }
  return { values, prune, tails, references, templates };
}

// How many generations to queue (the ×N counter beside Generate). Capped at 20, which
// is also kie.ai's limit on new requests per 10 seconds.
function queueCount() {
  const n = Math.floor(
    Number(document.getElementById("queueCount").value) || 1,
  );
  return Math.min(20, Math.max(1, n));
}

// Submit a ComfyUI workflow. Queues `count` runs back-to-back; between runs the
// seed advances (control-after-generate), so with a randomize/increment seed each
// queued run differs. Media uploads are cached, so only the first run uploads.
async function submitComfy() {
  const wf = comfyWorkflows.find((w) => w.file === comfyFile());
  if (!wf) return setError("Workflow not found — try reloading.");
  hide(errorEl);
  submitBtn.disabled = true;
  if (armedContinuation && armedContinuation.file !== wf.file)
    disarmContinuation();
  const cont = armedContinuation;
  // Redoing a run in place writes one fixed slot; queueing several would stamp the
  // same one N times.
  const count = cont?.into ? 1 : queueCount();
  // Every row goes to the server: an added LoRA that's off is skipped there, and one of
  // the workflow's own that's off is removed from the graph.
  const allLoras = comfyLoraControl ? comfyLoraControl.getLoras() : [];
  const wfMedia = comfyMediaControl ? comfyMediaControl.getMedia() : [];
  const bypass = comfyBypassControl ? comfyBypassControl.getDisabled() : [];
  // The Prompt tab's text, or the active saved prompt's (with its references).
  const plan = (comfyFields.some((f) => f.isPrompt) && savedRunPlan()) || [
    { prompt: null, text: null, duration: null },
  ];
  const mediaNotes = [];
  try {
    for (const run of plan) {
    const fromSaved = run.prompt;
    // This prompt's references go into the form's fields before they're read below.
    for (const note of loadPlanRunMedia(run))
      mediaNotes.push(plan.length > 1 ? `${fromSaved.title}: ${note}` : note);
    if (mediaNotes.length) setError(mediaNotes.join("\n"));
    const promptOverride = run.text;
    for (let i = 0; i < count; i++) {
      const { values, prune, tails, references, templates } =
        await collectComfyValues(promptOverride);
      const mediaIds = { image: [], video: [], audio: [] };
      for (const f of comfyFields) {
        if (f.isMultiMedia || f.isReferenceCollection)
          mediaIds[f.mediaKind]?.push(...f.localIds());
        else if (f.isMedia) {
          const localId = f.localId();
          if (localId) mediaIds[f.mediaKind]?.push(localId);
        }
      }
      const input = { model: `comfy:${wf.file}`, workflow: wf.name, values };
      if (allLoras.length) input.loras = allLoras; // store the full loadout (incl. disabled) for re-import
      if (wfMedia.length) input.workflowMedia = wfMedia; // the workflow's own media, as this run had it
      if (bypass.length) input.bypass = bypass;
      // Fields holding a History output (＋ Img ref) record their files in order, since
      // those aren't among the gallery ids Re-run / Re-import restore from.
      const refSources = {};
      for (const f of comfyFields) {
        const s = typeof f.sources === "function" ? f.sources() : [];
        if (s.some((x) => x.outputUrl)) refSources[f.mediaKey] = s;
      }
      if (Object.keys(refSources).length) input.refSources = refSources;
      if (Object.keys(templates).length) input.valueTemplates = templates; // Re-import restores the %tokens%
      if (typeof values.prompt === "string" && values.prompt.trim())
        input.prompt = values.prompt.trim();
      if (fromSaved) {
        if (!input.prompt && promptOverride.trim())
          input.prompt = resolveWildcards(promptOverride).trim();
        input.savedPrompt = savedPromptStamp(fromSaved); // History only, not sent to ComfyUI
      }
      await queueComfyRun(
        wf,
        values,
        prune,
        mediaIds,
        input,
        allLoras,
        bypass,
        tails,
        cont,
        references,
        wfMedia,
      );
      // Advance seeds for the next queued run (no-op when the mode is "fixed").
      for (const f of comfyFields)
        if (typeof f.advance === "function") f.advance();
    }
    }
    saveComfySettings(wf.file); // remember the final values + LoRAs (server-side)
    disarmContinuation(); // one arm, one submit
  } catch (err) {
    setError(err.message || String(err)); // e.g. an unknown %wildcard%
  } finally {
    submitBtn.disabled = false;
  }
}

// Queue one ComfyUI run: one request queues it AND creates the pending History
// entry server-side (so a dropped connection can't orphan it — the sweep finishes
// it). Then attach a live status to that pending card, wire Cancel, and poll.
async function queueComfyRun(
  wf,
  values,
  prune,
  mediaIds,
  input,
  loras,
  bypass,
  tails,
  cont,
  references,
  workflowMedia = [],
  { projectId = activeProjectId, throwErrors = false } = {},
) {
  const job = {
    jobId: nextJobId++,
    taskId: null,
    input,
    mediaLocalIds: mediaIds,
    projectId,
    startedAt: Date.now(),
  };
  try {
    const res = await fetch("/api/comfy/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        file: wf.file,
        comfyInstanceId: comfyInstanceId(),
        values,
        prune,
        references: references || {},
        workflowMedia: workflowMedia || [],
        loras: loras || [],
        bypass: bypass || [],
        tails: tails || {},
        input: job.input,
        mediaLocalIds: job.mediaLocalIds,
        projectId: job.projectId,
        refVideoSeconds: 0,
        previewMethod,
        previewEvery,
        previewFps, // "Preview: HQ" plays its clip at this rate
        ...(cont ?
          {
            continueFrom: {
              parentId: cont.parentId,
              from: cont.from,
              slot: cont.into,
            },
          }
        : {}),
      }),
    });
    const data = await res.json();
    if (!res.ok || data.code !== 200 || !data.data?.promptId) {
      throw new Error(data.msg || "ComfyUI rejected the workflow.");
    }
    job.taskId = data.data.promptId;
    job.historyId = data.data.historyId || null;
    // Queued, but something the run asked for couldn't be honored (e.g. a reference
    // tail the server couldn't measure) — say so rather than silently ignoring it.
    if (data.data.warnings?.length)
      setError(`Queued, but: ${data.data.warnings.join(" ")}`);
    const live = createLiveStatus(job);
    live.setStatus("Generating on ComfyUI… this can take a while.");
    if (job.historyId) liveStatus.set(job.historyId, live);
    wireComfyCancel(job);
    ensurePreviewStream(); // start listening for this run's preview frames
    loadHistory(); // renders the pending entry with the live status inside
    pollComfyJob(job);
  } catch (err) {
    // Couldn't queue (e.g. missing node) — no History entry was created; surface it.
    // A caller away from the form (a History card's ⇧ Upscale) shows it itself.
    if (throwErrors) throw err;
    setError(err.message || String(err));
  }
}

// Poll a ComfyUI job (server normalizes /history into the kie.ai status shape).
async function pollComfyJob(job) {
  if (job.cancelled) return; // stopped by the user
  const live = liveOf(job);
  let data;
  try {
    const res = await fetch(
      `/api/comfy/status?promptId=${encodeURIComponent(job.taskId)}`,
    );
    if (job.cancelled) return; // cancelled while this poll was in flight
    data = await res.json();
    if (res.status >= 400 && res.status < 500) {
      // Definitive client error — the task is gone/invalid.
      await failJob(job, data.msg || `Status check failed (${res.status})`);
      return;
    }
    if (!res.ok || data.code !== 200)
      throw new Error(data.msg || `Status check failed (${res.status})`);
  } catch {
    // Transient (network / 5xx) — leave the entry pending and retry.
    if (job.cancelled) return;
    if (live) live.setStatus("Reconnecting to ComfyUI…");
    setTimeout(() => pollComfyJob(job), POLL_INTERVAL_MS);
    return;
  }

  const state = data.data?.state;
  if (state === "success") {
    finishLive(job, { hold: true }); // keep the last preview frame up while we save
    const urls = JSON.parse(data.data.resultJson || "{}").resultUrls || [];
    if (!urls.length) {
      releaseLive(job);
      return failJob(job, "Finished, but ComfyUI returned no output file.");
    }
    // Pass every output (a batch can be several) and ComfyUI's real per-prompt run time.
    await attachHistoryResult(job, urls, null, data.data.runtimeMs); // downloads, marks done, refreshes History
    releaseLive(job); // the card now renders the real output — drop the held frame
    return;
  }
  if (state === "fail") {
    await failJob(job, data.data?.failMsg || "ComfyUI generation failed.");
    return;
  }
  if (state === "lost") {
    // ComfyUI has no record of this prompt (usually it was restarted). A couple of
    // polls of grace for the brief submit→queue race, then stop.
    job.lostCount = (job.lostCount || 0) + 1;
    if (job.lostCount < 3) {
      setTimeout(() => pollComfyJob(job), POLL_INTERVAL_MS);
      return;
    }
    await failJob(
      job,
      "ComfyUI has no record of this run — it was likely restarted. If its output is in " +
        "ComfyUI's output folder it couldn't be copied automatically; re-run to regenerate.",
    );
    return;
  }
  // Still running — surface live step progress (drives the elapsed/ETA clock).
  const prog = data.data?.progress;
  if (live) {
    live.setQueued(!!data.data?.queued);
    live.setExecStart(data.data?.execStartedAt);
  }
  if (live && prog && prog.max > 0)
    live.setProgress(prog.value, prog.max, prog.passes);
  setTimeout(() => pollComfyJob(job), POLL_INTERVAL_MS);
}

// --- prompt length counter -----------------------------------------------
// Caps per the model docs: Seedance 20,000 (2.5: 20,480); Seedream Lite 3,000; Pro
// and 5.5 5,000; MiniMax H3 7,000; Kling 4.0 8,000; Kling 4.5 52,000 (all-English
// text — see kling45PromptLoad for mixed scripts).
const promptEl = document.getElementById("prompt");
const promptCount = document.getElementById("promptCount");
const promptCapHint = document.getElementById("promptCapHint");

function promptCap() {
  if (isH3()) return 7000;
  if (isKling()) return 8000;
  if (isKling45()) return 52000;
  if (is25()) return 20480;
  if (!isSeedream()) return 20000;
  return isSeedreamPro() || isSeedream55() ? 5000 : 3000;
}

// Kling 4.5's length rule: English characters ÷ 52,000 + other characters ÷ 22,000
// must be ≤ 1. ASCII counts as English.
function kling45PromptLoad(text) {
  let ascii = 0;
  let other = 0;
  for (const ch of text) ch.codePointAt(0) < 128 ? ascii++ : other++;
  return ascii / 52000 + other / 22000;
}

function updatePromptCount() {
  const cap = promptCap();
  const len = promptEl.value.length;
  promptCapHint.textContent = `(max ${cap.toLocaleString()} characters)`;
  promptCount.textContent = `${len.toLocaleString()} / ${cap.toLocaleString()}`;
  promptCount.classList.toggle("over", len > cap);
}
promptEl.addEventListener("input", updatePromptCount);
updatePromptCount();

// --- saved prompts ----------------------------------------------------------------
// Each project keeps a list of titled prompts (text + reference media + duration) on
// the server (projects/<slug>/prompts.json). The Prompt field gets two tabs: "Prompt"
// (the textarea) and "Saved Prompts" (cards). Both the kie.ai prompt and a ComfyUI
// workflow's main prompt get the tabs; one shared cards panel moves into whichever is
// on screen. Saving and importing go through snapshotCarry()/applyCarry(), so a saved
// prompt means the same thing to a kie.ai model and a ComfyUI workflow.
let savedPrompts = []; // the active project's, by weight, then other projects' global ones
// A global prompt from another project: listed here, stored (and ordered) there.
const isForeignPrompt = (p) => !!p.projectId && p.projectId !== activeProjectId;
const ownSavedCount = () => savedPrompts.filter((p) => !isForeignPrompt(p)).length;
let savedPromptsSeq = 0; // the latest load; a slower earlier one doesn't overwrite it
// "prompt" | "saved" | "wildcards" | "variables", shared by every prompt field;
// remembered per browser across reloads. `promptSource` is the last of "prompt"/"saved"
// that was open: what Generate uses — the Wildcards and Variables tabs are reference
// views and don't change it.
const PROMPT_TAB_KEY = "genie_prompt_tab";
const PROMPT_SOURCE_KEY = "genie_prompt_source";
let promptTab = "prompt";
let promptSource = "prompt";
{
  const t = getPref(PROMPT_TAB_KEY);
  if (t === "saved" || t === "wildcards" || t === "variables") promptTab = t;
  promptSource =
    (
      t === "saved" ||
      ((t === "wildcards" || t === "variables") &&
        getPref(PROMPT_SOURCE_KEY) === "saved")
    ) ?
      "saved"
    : "prompt";
}
let savedPromptsFilter = "";
const promptHosts = []; // [{ field, textarea, tabs: { prompt, saved } }]

// --- the active saved prompt ---
// One saved prompt per project can be made "active" (▶ on its card). While the Saved
// Prompts tab is showing, Generate sends that prompt's exported text in place of the
// textarea's — nothing else in the form changes, and the textarea keeps your draft —
// and the run records it (input.savedPrompt), so the server links the new History
// card to the prompt once it has an output. Remembered per project (a shared setting).
const ACTIVE_PROMPT_KEY = "genie_active_saved_prompt";
let activeSavedPromptIds = {}; // projectId → saved prompt id
try {
  activeSavedPromptIds = JSON.parse(getPref(ACTIVE_PROMPT_KEY, "{}")) || {};
} catch {
  /* corrupt — start empty */
}

function setActiveSavedPrompt(id) {
  if (id) activeSavedPromptIds[activeProjectId] = id;
  else delete activeSavedPromptIds[activeProjectId];
  setPref(ACTIVE_PROMPT_KEY, JSON.stringify(activeSavedPromptIds));
  renderSavedPrompts();
}

// The active project's active saved prompt (whether or not its tab is showing).
function activeSavedPrompt() {
  const id = activeSavedPromptIds[activeProjectId];
  return (id && savedPrompts.find((p) => p.id === id)) || null;
}

// What a saved prompt contributes to a run's prompt field: its text, or — for a
// structured format — the text compiled from its fields. The one place every run,
// import and preview gets a saved prompt's text from.
function exportSavedPromptText(p) {
  if (p.type === "minimax") return compileMinimax(p.minimax, p.refs || []);
  if (p.type === "minimax_t2v") return compileMinimaxT2V(p.minimax);
  return p.prompt || "";
}

// The run Generate makes from the Saved Prompts tab right now, as a one-item list
// [{ prompt, text, duration }] — or null when it uses the Prompt tab's text. It runs
// at the form's duration (null).
function savedRunPlan() {
  if (promptSource !== "saved" || !activePromptHost()) return null;
  const p = activeSavedPrompt();
  return p ? [{ prompt: p, text: exportSavedPromptText(p), duration: null }] : null;
}

// The structured formats: both keep their fields in p.minimax (the same shape), and
// differ only in what's compiled from them and which parts the form shows.
const isMmType = (t) => t === "minimax" || t === "minimax_t2v";
const MM_TYPE_LABEL = { minimax: "MiniMax H3", minimax_t2v: "MiniMax T2V" };

// --- MiniMax H3 prompt format ---------------------------------------------------
// A saved prompt of type "minimax" stores fields, not text, and is compiled into the
// six sections of MiniMax's full-reference rewrite format (VIDEO_PROMPT_WRITING_GUIDE_ref_en):
//   subject_definitions  — from the references' gallery key + definition (so a subject
//                          is described once, on its image), plus extra subjects that
//                          have no image
//   summary              — free text (the author writes the "[task type] …" prefix)
//   retention_analysis   — one line per subject, written under that subject in the
//                          form; "(appears in [Shot N])" is added from which shots
//                          mention the subject's <label>
//   detailed_description — a style opening, then [Shot 1] and each cut as
//                          "[Shot N] At MM:SS.mmm, …" — the time is worked out from
//                          the order and how long the shots before it last
//   overall_soundscape, non_diegetic_music
// Stored shape (p.minimax):
//   { summary, style, shots: [{ len: seconds|null, text }],
//     subjects: [{ key, definition }], retention: { "<label>": "fully_preserved - …" },
//     soundscape, music }
const MM_SECTIONS = [
  "subject_definitions",
  "summary",
  "retention_analysis",
  "detailed_description",
  "integrated_multimodal_description",
  "overall_soundscape",
  "non_diegetic_music",
];
const MM_REF_LABEL = { image: "Picture", video: "Video", audio: "Audio" };

// "＋ MiniMax template" on the prompt box: a blank Ref2Video prompt in the layout
// compileMinimax writes (and parseMinimax reads), [bracketed] notes to write over.
const MM_R2V_TEMPLATE = `subject_definitions:
<subject_1> is [who or what it is], seen in <Picture 1>.
<Audio 1> is the conversation between them: [whose voices, language].

summary:
[reference generation] The target video shows <subject_1> [what happens].

retention_analysis:
<subject_1> (appears in [Shot 1]): fully_preserved - [what must stay the same: face, hair, outfit].

detailed_description:
[Style: look, lighting, camera and lens.]
[Shot 1] [Opening shot: framing, action, dialogue.]
[Shot 2] At 00:03.000, the shot cuts to [the next framing and subject]. <subject_1> (S1) says, <d>[English] [the line, word for word]</d>
[Shot 3] At 00:06.000, the shot cuts to [the next framing and subject].

overall_soundscape:
[Ambient sound and effects.]

non_diegetic_music:
N/A`;

// Text-to-video and image-to-video take MiniMax's base format instead
// (VIDEO_PROMPT_WRITING_GUIDE_base_en): three one-paragraph "name: text" fields, the
// shots inline; image-to-video opens with the line pinning its first frame.
const MM_T2V_TEMPLATE = `integrated_multimodal_description: [Shot 1] [Style, e.g. Live-action, cinematic], [opening framing: a medium-wide shot frames who, where]. [The action; camera motion in words, e.g. The camera pushes in with small amplitude at slow speed.] (S1) [who] says [how], <d>[English] [the line, word for word]</d> [Shot 2] At 00:03.000, the camera cuts to [something new].

overall_soundscape: [1–4 sentences: ambience, action sounds, breaths — no dialogue or music.]

non_diegetic_music: N/A`;

const MM_I2V_TEMPLATE = `For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.

integrated_multimodal_description: [Shot 1] [Style as in the image, e.g. Live-action, cinematic], [what the first frame shows: subjects, composition, setting]. [The action starting, how it develops, how it ends.] (S1) [who] says [how], <d>[English] [the line, word for word]</d>

overall_soundscape: [1–4 sentences: ambience, action sounds, breaths — no dialogue or music.]

non_diegetic_music: N/A`;

// Kling 4.0 templates, in the layout docs/KLING-PROMPTING.md describes: kie.ai's
// @image_1 / @first_frame names (not kling.ai's @Image1), a role for every reference,
// timed beats, and the audio last.
const KLING_REF_TEMPLATE = `[Asset roles]
@image_1 is [who or what]; keep its [face, hair, outfit].
@video_1 sets the [camera movement / action timing / composition].
@voice_1 is the voice of [who].

[Overall settings]
Scene and texture: [place, materials, time of day]. Visual style: [e.g. live-action, 35mm film]. Camera tone: [e.g. handheld, close and intimate].

[Sequence of events]
0–3s: [What we see, the action, the emotion.]
3–7s: [The camera move and what develops.]
7s–end: [The closing shot.]

[Audio]
[Who] says in [English], [how]: "[the line, word for word]". [Ambience and effects.] [Music, or: No background music.] No subtitles.`;

const KLING_KEY_TEMPLATE = `@first_frame: [what it shows].
@last_frame: [what it shows].
Overall: [style, lighting, camera tone]. Keep the same people, clothing, props and positions throughout.

0–3s | @first_frame to @keyframe_1: [What happens, and how the camera reaches @keyframe_1.]
3–7s | @keyframe_1 to @last_frame: [What happens, and how the shot settles on @last_frame.]

Audio: [ambience, effects, music or none, any dialogue in quotes]. No subtitles.`;

// Seedance 2.5 templates, in the layout docs/SEEDANCE-PROMPTING.md describes: kie.ai's
// @Image1 / @Video1 / @Audio1 names (not Runway's @Image 1), each bound to one role,
// a one-sentence summary, gapless beats, and a consistency line.
const SEEDANCE_REF_TEMPLATE = `@Image1: [who or what] ([role: main character / product / setting]) — [two or three fixed traits].
@Video1: [role: camera movement / choreography / timing].
@Audio1: [role: voice of who / music bed].

Summary: [One sentence: subject, location, event, genre or style, camera movement.]

BEAT 1 (0s-6s): [Visuals, camera move, action.] Dialogue ([who]): "[the line, word for word]". SFX: [sounds].
BEAT 2 (6s-12s): [What develops; restate the subject's fixed traits; the camera move.] SFX: [sounds].
BEAT 3 (12s-15s): [The closing beat.]

Consistency: [camera feel, lighting, environment, recurring elements that stay constant].
No subtitles. [Music, or: No background music, environmental sounds only.]`;

const SEEDANCE_FRAMES_TEMPLATE = `Summary: [One sentence: subject, location, event, genre or style, camera movement.]
First frame: [what it shows]. Last frame: [what it shows].

BEAT 1 (0s-4s): [What happens from the first frame; the camera move.] SFX: [sounds].
BEAT 2 (4s-8s): [How the shot settles on the last frame.]

Consistency: Keep the same people, clothing, props, lighting and positions throughout.
No subtitles. [Music, or: No background music, environmental sounds only.]`;

// The template for the model picked now, or null where none fits.
function mmTemplateFor() {
  if (isComfy()) return comfyRefLabelScheme === "minimax_h3" ? MM_R2V_TEMPLATE : null;
  if (isH3Ref()) return MM_R2V_TEMPLATE;
  if (isH3T2V()) return MM_T2V_TEMPLATE;
  if (isH3I2V()) return MM_I2V_TEMPLATE;
  if (isKlingRef()) return KLING_REF_TEMPLATE;
  if (isKlingKey()) return KLING_KEY_TEMPLATE;
  if (is25()) return usesFrames() ? SEEDANCE_FRAMES_TEMPLATE : SEEDANCE_REF_TEMPLATE;
  return null;
}

function blankMinimax() {
  return {
    summary: "",
    style: "",
    shots: [{ len: null, text: "" }],
    subjects: [],
    retention: {},
    soundscape: "",
    music: "",
  };
}

// A MiniMax prompt in the current shape. Earlier ones kept the summary's task types as
// checkboxes (summaryTypes) and retention as { marker, note }; both fold into text.
// Earlier shots held their start time (`at`) rather than their length.
function normalizeMinimax(mmIn) {
  const mm = { ...blankMinimax(), ...(mmIn || {}) };
  const list = Array.isArray(mm.shots) && mm.shots.length ? mm.shots : [{}];
  mm.shots =
    list.some((s) => s?.at != null) && !list.some((s) => s?.len != null) ?
      shotsFromStarts(list)
    : list.map((s, i) => ({
        len: s?.len ?? null,
        text: s?.text || "",
      }));
  const types =
    Array.isArray(mm.summaryTypes) ? mm.summaryTypes.filter(Boolean) : [];
  if (
    types.length &&
    !String(mm.summary || "")
      .trimStart()
      .startsWith("[")
  ) {
    mm.summary = `[${types.join(" + ")}] ${mm.summary || ""}`.trim();
  }
  delete mm.summaryTypes;
  mm.retention = Object.fromEntries(
    Object.entries(mm.retention || {}).map(([k, v]) => [
      k,
      typeof v === "string" ? v : (
        `${v?.marker || ""}${v?.note ? ` - ${v.note}` : ""}`.trim()
      ),
    ]),
  );
  return mm;
}

// A subject key as the server stores it (see normalizeMediaKey): one lowercase word, no
// @ or <>. Lowercase so "GENie" on an image and "genie" in a prompt are one subject.
function normKey(k) {
  return String(k ?? "")
    .trim()
    .replace(/^@+/, "")
    .replace(/^<|>$/g, "")
    .replace(/\s+/g, "_")
    .replace(/[^\p{L}\p{N}_-]/gu, "")
    .toLowerCase()
    .slice(0, 40);
}

// 5 → "00:05.000", 62.5 → "01:02.500".
function fmtShotTime(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, "0")}:${(s - m * 60).toFixed(3).padStart(6, "0")}`;
}

// "5", "5.5", "00:05.000", "1:02.5" → seconds; null if unreadable.
function parseShotTime(v) {
  const t = String(v ?? "").trim();
  if (!t) return null;
  const m = /^(?:(\d+):)?(\d+(?:\.\d+)?)$/.exec(t);
  if (!m) return null;
  return Number(m[1] || 0) * 60 + Number(m[2]);
}

// Shots that carry start times (`at` — an earlier prompt, or pasted text) as shots
// with lengths. Shot 1 stays first and the rest go in time order (untimed ones last,
// ties keeping their order); a shot lasts until the next one starts, and the last
// one's length isn't known.
function shotsFromStarts(shots) {
  const [first, ...cuts] = shots || [];
  if (!first) return [];
  const key = (s) => (s.at == null ? Infinity : s.at);
  const sorted = [
    first,
    ...cuts
      .map((s, i) => [s, i])
      .sort((a, b) => key(a[0]) - key(b[0]) || a[1] - b[1])
      .map((x) => x[0]),
  ];
  return sorted.map((s, i) => {
    const from = i === 0 ? 0 : s.at;
    const to = sorted[i + 1]?.at;
    return {
      len:
        from == null || to == null ?
          null
        : Math.max(0, Math.round((to - from) * 1000) / 1000),
      text: s.text || "",
    };
  });
}

// How long a run of shots lasts, or null when one of them has no length.
function shotsSeconds(shots) {
  return shots.some((s) => s.len == null) ? null : (
      Math.round(shots.reduce((a, s) => a + s.len, 0) * 1000) / 1000
    );
}

// A structured prompt's length, from its shots. One whose last shot is left open has
// no length of its own — `fallback` then.
function minimaxDuration(mm, fallback = null) {
  return shotsSeconds(normalizeMinimax(mm).shots) || fallback || null;
}

// When each shot starts, in seconds: the lengths of the shots before it, added up.
function shotStarts(shots) {
  let t = 0;
  return (shots || []).map((s) => {
    const at = t;
    t += Number(s.len) || 0;
    return at;
  });
}

const joinList = (a) =>
  a.length < 2 ?
    a.join("")
  : `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}`;

// --- Previous scene -------------------------------------------------------------
// A typed subject marked "Previous scene" holds `sceneId`: a gallery image (usually the
// last frame of the clip before) that is a reference for the staging and the set, not a
// first frame. On this prompt only, that image is keyed as the subject (default
// <previous_scene>) — its gallery key and definition are left alone, so a frame keyed
// for something else elsewhere doesn't turn into a second subject here.
const PREV_SCENE_KEY = "previous_scene";
const PREV_SCENE_DEF =
  "the scene at the end of the previous clip: where everyone is in the room, the room's layout and furnishings, and the lighting";
const PREV_SCENE_RET = "partially_preserved - keep the staging and the set: ";
const prevSceneShotLead = (key = PREV_SCENE_KEY) =>
  `Continuing from the staging in <${key}>: `;

const sceneSubject = (mm) => (mm?.subjects || []).find((s) => s?.scene);

// `refs` with the previous-scene image keyed as its subject for this prompt.
function withSceneRefs(mm, refs) {
  const s = sceneSubject(mm);
  if (!s?.sceneId) return refs;
  const key = normKey(s.key) || PREV_SCENE_KEY;
  return refs.map((r) =>
    r.id === s.sceneId ? { ...r, key, definition: "", scene: true } : r,
  );
}

// The subjects the prompt defines, in order: references first (grouped by key, so one
// subject can come from several files), then the extra subjects typed on the prompt.
// Each: { label, sources: ["<Picture 1>", …], definition, audio, fromRefs }.
// A reference with neither key nor definition defines nothing (it's still sent as media).
function minimaxSubjects(mm, refs) {
  const n = { image: 0, video: 0, audio: 0 };
  let anon = 0;
  const out = [];
  const byLabel = new Map();
  for (const r of refs) {
    if (r.missing) continue; // skipped on import too, so it takes no <Picture N> number
    const src = `<${MM_REF_LABEL[r.kind] || "Picture"} ${++n[r.kind]}>`;
    const key = normKey(r.key);
    const def = String(r.definition || "").trim();
    if (!key && !def) continue;
    if (!key && r.kind === "audio") {
      out.push({
        label: src,
        sources: [],
        definition: def,
        audio: true,
        fromRefs: true,
      });
      continue;
    }
    const label = key ? `<${key}>` : `<Subject ${++anon}>`;
    let s = byLabel.get(label);
    if (!s) {
      s = { label, sources: [], definition: "", audio: true, fromRefs: true };
      byLabel.set(label, s);
      out.push(s);
    }
    s.sources.push(src);
    if (r.kind !== "audio") s.audio = false;
    if (!s.definition && def) s.definition = def;
  }
  for (const x of mm.subjects || []) {
    const key = normKey(x.key);
    const def = String(x.definition || "").trim();
    if (!key && !def) continue;
    const label = key ? `<${key}>` : null;
    const existing = label && byLabel.get(label);
    if (existing) {
      // The same subject as a reference: a definition typed on this prompt wins over the
      // gallery file's (which stays the fallback for prompts that don't override it).
      if (def) existing.definition = def;
      existing.typed = true;
      continue;
    }
    const s = {
      label,
      sources: [],
      definition: def,
      audio: false,
      fromRefs: false,
    };
    if (label) byLabel.set(label, s);
    out.push(s);
  }
  // Only what's defined becomes a subject. A reference whose key has no definition
  // anywhere (e.g. a second image of a subject, cited as @manuela_sheet inside another
  // subject's definition) is just an @key token — it gets no line of its own.
  return out.filter((s) => String(s.definition || "").trim());
}

// A definition as the end of a sentence: closed with a full stop unless it already is.
const endSentence = (t) => (/[.!?…"”')\]]$/.test(t) ? t : `${t}.`);

// @key tokens: writing @genie anywhere in a MiniMax prompt refers to the reference
// file(s) with that key, and compiles to their current labels ("<Picture 1>", or
// "<Picture 1> and <Picture 2>" for a key on several files). Numbered like
// minimaxSubjects, so re-ordering the references keeps every @key on the right file.
function minimaxMediaTokens(refs) {
  const n = { image: 0, video: 0, audio: 0 };
  const map = new Map(); // key → ["<Picture 1>", …]
  for (const r of refs) {
    if (r.missing) continue;
    const src = `<${MM_REF_LABEL[r.kind] || "Picture"} ${++n[r.kind]}>`;
    const key = normKey(r.key);
    if (key) (map.get(key) || map.set(key, []).get(key)).push(src);
  }
  return map;
}

const MEDIA_TOKEN_RE = /(?<![\p{L}\p{N}_@])@([\p{L}\p{N}_-]+)/gu;
function resolveMediaTokens(text, tokens) {
  if (!tokens?.size) return String(text || "");
  return String(text || "").replace(MEDIA_TOKEN_RE, (m, k) => {
    const src = tokens.get(k.toLowerCase());
    return src ? joinList(src) : m; // an @word that isn't a reference key stays as written
  });
}

// A definition without a lead-in the line adds itself: "<label> is …", "<label>, seen in
// <Picture 1>, is …" or a bare "is …" (common when a whole line was pasted in).
function definitionBody(label, def) {
  let d = String(def || "").trim();
  if (label) {
    const esc = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    d = d.replace(
      new RegExp(`^${esc}\\s*(?:,[^,]*,\\s*)?(?:is\\b)?\\s*`, "i"),
      "",
    );
  }
  return d.replace(/^is\s+/i, "").trim();
}

function minimaxSubjectLine(s, tokens = null) {
  if (!s.label) return resolveMediaTokens(s.definition, tokens); // typed without a key: written as-is
  const def = resolveMediaTokens(definitionBody(s.label, s.definition), tokens);
  if (!s.sources.length) return `${s.label} is ${endSentence(def)}`;
  // A definition that already names its files ("… seen in <Picture 1> …") is used as written.
  if (def && s.sources.every((x) => def.includes(x)))
    return `${s.label} is ${endSentence(def)}`;
  const verb =
    s.audio ? "heard in"
    : s.sources.some((x) => x.startsWith("<Audio")) ? "from"
    : "seen in";
  return def ?
      `${s.label}, ${verb} ${joinList(s.sources)}, is ${endSentence(def)}`
    : `${s.label} is ${verb} ${joinList(s.sources)}.`;
}

// The shots (1-based) that mention a subject — by its <label>, or by @key for a keyed
// subject (the reference token) — in any case: <GENie> is <genie>.
function minimaxAppearances(mm, label) {
  const l = label.toLowerCase();
  const key = /^<([\p{L}\p{N}_-]+)>$/u.exec(l)?.[1];
  const at =
    key ?
      new RegExp(`(?<![\\p{L}\\p{N}_@])@${key}(?![\\p{L}\\p{N}_-])`, "u")
    : null;
  return (mm.shots || []).flatMap((s, i) => {
    const t = String(s.text || "").toLowerCase();
    return t.includes(l) || (at && at.test(t)) ? [i + 1] : [];
  });
}

// One retention row per labelled subject: { label, audio, shots, text, line }. The
// author writes the text ("fully_preserved - …"); a subject with none is left out.
// @shots in a retention text: that subject's shots, "[Shot 1], [Shot 3]".
const SHOTS_TOKEN_RE = /(?<![\p{L}\p{N}_@])@shots(?![\p{L}\p{N}_-])/giu;

function minimaxRetention(mm, subjects, tokens = null) {
  return subjects
    .filter((s) => s.label)
    .map((s) => {
      const shots = s.audio ? [] : minimaxAppearances(mm, s.label);
      const list = shots.map((i) => `[Shot ${i}]`).join(", ");
      const raw = String(mm.retention?.[s.label] || "")
        .trim()
        .replace(SHOTS_TOKEN_RE, list || "no shots yet");
      const text = resolveMediaTokens(raw, tokens);
      const where = list ? ` (appears in ${list})` : "";
      return {
        label: s.label,
        audio: s.audio,
        shots,
        text,
        line: text ? `${s.label}${where}: ${text}` : null,
      };
    });
}

// "appears in [Shot 1], [Shot 3]" for the form.
function appearsText(r) {
  if (r.audio) return "audio";
  return r.shots.length ?
      `appears in ${r.shots.map((i) => `[Shot ${i}]`).join(", ")}`
    : "not in any shot yet";
}

// A cut's text after "At MM:SS.mmm, ": MiniMax follows cuts more reliably when each
// one says "the shot cuts to …" (the guide's wording), so it's added unless the text
// already says it (parseMinimax strips it back off, so the form keeps just the shot).
const MM_CUT_RE = /^(?:the (?:shot|camera)\s+)?cuts?\s+to\b/i;
const MM_CUT_STRIP = /^(?:the shot cuts|cut)\s+to\s+/i;
function cutText(text) {
  if (!text || MM_CUT_RE.test(text)) return text;
  // "A man walks" → "the shot cuts to a man walks"; names ("Sarah") and "AI" keep their capital.
  const lead = text.replace(
    /^(A|An|The|This|That|Her|His|Their|Its|Our|My|She|He|They|It|We)\b/,
    (w) => w.toLowerCase(),
  );
  return `the shot cuts to ${lead}`;
}

function compileMinimax(mmIn, refsIn) {
  const mm = normalizeMinimax(mmIn);
  const refs = withSceneRefs(mm, refsIn);
  const subjects = minimaxSubjects(mm, refs);
  const tokens = minimaxMediaTokens(refs);
  const tok = (t) => resolveMediaTokens(String(t || "").trim(), tokens);
  const starts = shotStarts(mm.shots);
  const shots = mm.shots.map((s, i) => {
    const text = tok(s.text);
    return i === 0 ?
        `[Shot 1] ${text}`
      : `[Shot ${i + 1}] At ${fmtShotTime(starts[i])}, ${cutText(text)}`;
  });
  const section = (name, body) =>
    `${name}:\n${String(body || "").trim() || "N/A"}`;
  return [
    section(
      "subject_definitions",
      subjects.map((s) => minimaxSubjectLine(s, tokens)).join("\n"),
    ),
    section("summary", tok(mm.summary)),
    section(
      "retention_analysis",
      minimaxRetention(mm, subjects, tokens)
        .filter((r) => r.line)
        .map((r) => r.line)
        .join("\n"),
    ),
    section(
      "detailed_description",
      [tok(mm.style), ...shots].filter(Boolean).join("\n"),
    ),
    section("overall_soundscape", tok(mm.soundscape)),
    section("non_diegetic_music", tok(mm.music)),
  ].join("\n\n");
}

// A saved prompt of type "minimax_t2v" uses the same fields for MiniMax's text-to-video
// format (VIDEO_PROMPT_WRITING_GUIDE_base_en) — no references, so no subjects, summary
// or retention; just three fields, each "name: text", one paragraph apiece:
//   integrated_multimodal_description — "[Shot 1] <style> <opening>" then each cut as
//                                       "[Shot N] At MM:SS.mmm, …", all in one run
//   overall_soundscape, non_diegetic_music ("N/A" when empty)
function compileMinimaxT2V(mmIn) {
  const mm = normalizeMinimax(mmIn);
  const t = (x) => String(x || "").trim();
  const starts = shotStarts(mm.shots);
  const shots = mm.shots.map((s, i) =>
    i === 0 ?
      ["[Shot 1]", t(mm.style), t(s.text)].filter(Boolean).join(" ")
    : `[Shot ${i + 1}] At ${fmtShotTime(starts[i])}, ${cutText(t(s.text))}`,
  );
  const field = (name, body) => `${name}: ${t(body) || "N/A"}`;
  return [
    field("integrated_multimodal_description", shots.join(" ")),
    field("overall_soundscape", mm.soundscape),
    field("non_diegetic_music", mm.music),
  ].join("\n\n");
}

// Best-effort: plain prompt text → MiniMax fields (for "Convert to MiniMax" and saving
// in that format). Understands the section headers, [Shot N] At MM:SS.mmm markers,
// "[task + type] summary" and retention lines. A subject line whose key already has a
// definition on a reference's gallery file isn't copied (the gallery one is used).
function parseMinimax(text, refs = []) {
  const mm = blankMinimax();
  text = String(text || "").replace(/\r\n/g, "\n");
  const na = (s) =>
    /^n\/?a$/i.test(String(s || "").trim()) ? "" : String(s || "").trim();

  const re = new RegExp(`^(${MM_SECTIONS.join("|")}):[ \\t]*`, "gm");
  const marks = [];
  let m;
  while ((m = re.exec(text)))
    marks.push({ name: m[1], start: m.index, body: re.lastIndex });
  const parts = {};
  marks.forEach((x, i) => {
    parts[x.name] = text
      .slice(x.body, i + 1 < marks.length ? marks[i + 1].start : text.length)
      .trim();
  });
  if (!marks.length) parts.detailed_description = text.trim();

  const refKeys = new Set(
    refs
      .filter((r) => normKey(r.key) && String(r.definition || "").trim())
      .map((r) => normKey(r.key)),
  );
  for (const line of na(parts.subject_definitions)
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)) {
    const lm = /^<([^>]+)>\s*(?:,[^,]*,\s*)?is\s+([\s\S]*)$/i.exec(line);
    if (!lm) {
      mm.subjects.push({ key: "", definition: line });
      continue;
    }
    if (/^(Picture|Video|Audio) \d+$/i.test(lm[1])) {
      mm.subjects.push({ key: "", definition: line });
      continue;
    }
    const key = normKey(lm[1]);
    if (!refKeys.has(key)) mm.subjects.push({ key, definition: lm[2].trim() });
  }

  mm.summary = na(parts.summary);

  // "<label> (appears in …): text" — the "appears in" part is regenerated, so it's dropped.
  for (const line of na(parts.retention_analysis)
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)) {
    const rm = /^(<[^>]+>)\s*(?:\([^)]*\))?\s*:\s*([\s\S]*)$/.exec(line);
    if (rm) mm.retention[rm[1]] = rm[2].trim();
  }

  const desc = na(
    parts.detailed_description || parts.integrated_multimodal_description,
  );
  const shotRe = /\[Shot (\d+)\]/g;
  const hits = [];
  while ((m = shotRe.exec(desc)))
    hits.push({ start: m.index, body: shotRe.lastIndex });
  if (hits.length) {
    mm.style = desc.slice(0, hits[0].start).trim();
    mm.shots = hits.map((h, i) => {
      let body = desc
        .slice(h.body, i + 1 < hits.length ? hits[i + 1].start : desc.length)
        .trim();
      let at = null;
      const tm = /^At\s+(\d+:\d+(?:\.\d+)?|\d+(?:\.\d+)?)\s*,\s*/i.exec(body);
      if (tm) {
        at = parseShotTime(tm[1]);
        body = body.slice(tm[0].length);
      }
      if (i > 0) body = body.replace(MM_CUT_STRIP, ""); // compileMinimax re-adds it
      return { at: i === 0 ? null : (at ?? 0), text: body.trim() };
    });
  } else {
    // No shot markers: a first paragraph is the style opening, the rest is Shot 1 —
    // except that a paragraph opening "At MM:SS.mmm" starts a new shot (a cut).
    const paras = desc
      .split(/\n\s*\n/)
      .map((x) => x.trim())
      .filter(Boolean);
    if (paras.length > 1) mm.style = paras.shift();
    mm.shots = [{ at: null, text: "" }];
    for (const para of paras) {
      const tm = /^At\s+(\d+:\d+(?:\.\d+)?)\s*,?\s*/i.exec(para);
      if (tm) {
        mm.shots.push({
          at: parseShotTime(tm[1]),
          text: para.slice(tm[0].length).replace(MM_CUT_STRIP, "").trim(),
        });
      } else {
        const cur = mm.shots[mm.shots.length - 1];
        cur.text = cur.text ? `${cur.text}\n\n${para}` : para;
      }
    }
  }
  mm.soundscape = na(parts.overall_soundscape);
  mm.music = na(parts.non_diegetic_music);
  mm.shots = shotsFromStarts(mm.shots); // the text gave start times; the fields keep lengths
  return mm;
}

// The saved prompt Generate will use right now: only while the Saved Prompts tab is
// the one showing on the prompt field on screen. Null means "use the textarea".
function runSavedPrompt() {
  if (promptSource !== "saved" || !activePromptHost()) return null;
  return activeSavedPrompt();
}

// Stamped on the stored History input (never sent to a model) — what the server's
// auto-link reads.
function savedPromptStamp(p) {
  return { id: p.id, projectId: activeProjectId, title: p.title };
}

const savedPanel = document.createElement("div");
savedPanel.className = "saved-prompts hidden";
savedPanel.innerHTML =
  `<input type="search" class="sp-filter" placeholder="Filter saved prompts…" aria-label="Filter saved prompts" />` +
  `<div class="sp-toolbar"><button type="button" class="link-btn sp-new-mm">＋ New MiniMax prompt</button>` +
  `<button type="button" class="link-btn sp-new-t2v">＋ New MiniMax T2V prompt</button></div>` +
  `<p class="sp-run-note"></p>` +
  `<p class="dz-hint sp-empty"></p>` +
  `<div class="sp-list"></div>`;
const savedFilterEl = savedPanel.querySelector(".sp-filter");
const savedEmptyEl = savedPanel.querySelector(".sp-empty");
const savedRunNoteEl = savedPanel.querySelector(".sp-run-note");
// A blank MiniMax prompt with the form's current references and duration, opened for editing.
savedPanel.querySelector(".sp-new-mm").addEventListener("click", async () => {
  try {
    const draft = currentPromptDraft();
    const created = await promptsApi("/api/prompts", "POST", {
      projectId: activeProjectId,
      title: "New MiniMax prompt",
      type: "minimax",
      prompt: "",
      minimax: blankMinimax(),
      refs: draft.refs,
      duration: draft.duration,
    });
    await loadSavedPrompts();
    openPromptEditor(savedPrompts.find((p) => p.id === created.id) || created);
    peTitle.select();
  } catch (err) {
    alert(err.message || String(err));
  }
});
// A blank MiniMax text-to-video prompt (no references), with the form's duration.
savedPanel.querySelector(".sp-new-t2v").addEventListener("click", async () => {
  try {
    const created = await promptsApi("/api/prompts", "POST", {
      projectId: activeProjectId,
      title: "New MiniMax T2V prompt",
      type: "minimax_t2v",
      prompt: "",
      minimax: blankMinimax(),
      refs: [],
      duration: currentPromptDraft().duration,
    });
    await loadSavedPrompts();
    openPromptEditor(savedPrompts.find((p) => p.id === created.id) || created);
    peTitle.select();
  } catch (err) {
    alert(err.message || String(err));
  }
});
const savedListEl = savedPanel.querySelector(".sp-list");
savedFilterEl.addEventListener("input", () => {
  savedPromptsFilter = savedFilterEl.value.trim().toLowerCase();
  renderSavedPrompts();
});

// --- wildcards ----------------------------------------------------------------------
// Named lists shared by every project (wildcards.json on the server), grouped by
// category: { id, category, key, values: [...] }. A prompt writes %category:key% and
// each run gets one of the values at random — resolveWildcards, applied at Generate, so
// the prompt keeps its tokens and History records both the picks and the template.
// %category:key:1% also remembers its pick for the rest of that run: a later
// %category:key% reuses it (":0", the default, picks afresh every time — never a value
// that list already gave in the run, until they've all been used). Array wildcards
// (wildcardArrayRows) read that third part as :all or an item index instead.
// Managed on the prompt field's third tab.
let wildcards = [];
let wildcardsFilter = "";
const WILDCARD_RE =
  /%([\p{L}\p{N}_-]+):([\p{L}\p{N}_-]+)(?::(true|false|all|\d{1,3}))?%/gu;
// A token whose category and/or key is itself a token — %%genre:name:1%:clothing% —
// resolved to a plain token first (resolveDynamicNames), so with :1 on the inner one
// every token naming it follows the same pick.
const WILDCARD_DYNAMIC_RE = (() => {
  const name = String.raw`[\p{L}\p{N}_-]+`;
  // The third part: :1/:0 (keep the pick, or not) on a plain list; :all or an index
  // on an array wildcard (resolveArrayToken).
  const flag = String.raw`true|false|all|\d{1,3}`;
  const part = `(%${name}:${name}(?::(?:${flag}))?%|${name})`;
  return new RegExp(`%${part}:${part}(?::(${flag}))?%`, "gu");
})();
const isDynamicWildcard = (c, k) => c.startsWith("%") || k.startsWith("%");
const wildcardToken = (w) => `%${w.category}:${w.key}%`;

// As the server stores a category or key (normalizeWildcardName).
function wildcardName(v) {
  return String(v ?? "")
    .trim()
    .replace(/%/g, "")
    .replace(/\s+/g, "_")
    .replace(/[^\p{L}\p{N}_-]/gu, "")
    .toLowerCase()
    .slice(0, 60);
}

function findWildcard(category, key) {
  const c = String(category).toLowerCase();
  const k = String(key).toLowerCase();
  return wildcards.find((w) => w.category === c && w.key === k) || null;
}

const hasWildcards = (text) =>
  [...String(text ?? "").matchAll(WILDCARD_RE)].length > 0;
// Whether any of a list's values holds a token of its own.
const wildcardNests = (w) => (w.values || []).some(hasWildcards);

// A random value from the list, avoiding ones already drawn from it in this run (the
// same `memo`), so a token used twice gives two different values; once every value has
// been drawn, the whole list is back in play.
const wcDrawn = new WeakMap(); // memo → Map(id → Set of values drawn)
function wildcardPick(w, id, memo) {
  if (!wcDrawn.has(memo)) wcDrawn.set(memo, new Map());
  const drawn = wcDrawn.get(memo);
  if (!drawn.has(id)) drawn.set(id, new Set());
  const used = drawn.get(id);
  let pool = w.values.filter((v) => !used.has(v));
  if (!pool.length) {
    used.clear();
    pool = w.values;
  }
  const v = pool[Math.floor(Math.random() * pool.length)];
  used.add(v);
  return v;
}

// An array wildcard: every value is a JSON array of strings, one per line —
//   ["indoor", "indoors-modifier", "8 ft"]
//   ["outdoor", "outdoors-modifier", "25 ft"]
// Its first use in a run picks one row at random; that run then stays on the row, and
// each use gives the row's next element, in the order the tokens sit in the text
// (after the last element it starts over). Returns the rows, or null for a plain list.
const wcArrayRows = new WeakMap(); // wildcard → parsed rows | null (values never mutate in place)
function wildcardArrayRows(w) {
  if (wcArrayRows.has(w)) return wcArrayRows.get(w);
  let rows = null;
  const vals = w?.values || [];
  if (vals.length && vals.every((v) => /^\s*\[/.test(v))) {
    try {
      rows = vals.map((v) => {
        const a = JSON.parse(v);
        if (!Array.isArray(a) || !a.length) throw new Error();
        return a.map((x) => String(x ?? ""));
      });
    } catch {
      rows = null;
    }
  }
  if (w) wcArrayRows.set(w, rows);
  return rows;
}
const wildcardArrayLineError = (v) => {
  try {
    const a = JSON.parse(v);
    return Array.isArray(a) && a.length ? "" : "isn't a non-empty array";
  } catch {
    return "isn't valid JSON";
  }
};

// This run's row of an array wildcard ({ row, i }), picked at random on first use.
const wcArrayState = new WeakMap(); // memo → Map(id → { row, i })
function wildcardArrayState(w, rows, memo) {
  if (!wcArrayState.has(memo)) wcArrayState.set(memo, new Map());
  const state = wcArrayState.get(memo);
  const id = `${w.category}:${w.key}`;
  if (!state.has(id)) state.set(id, { row: rows[Math.floor(Math.random() * rows.length)], i: 0 });
  return state.get(id);
}

// Whether a token's third part is an array selector (:all or an index) rather than :1/:0.
const isArraySelector = (flag) => flag === "all" || /^\d+$/.test(flag || "");

// One array-token's value, its own tokens resolved like any list value's. The third
// part of the token picks what it gives:
//   %c:k%      the row's next element (the only form that moves the counter)
//   %c:k:all%  every element, comma separated
//   %c:k:2%    element 2, counting from 0
function resolveArrayToken(w, rows, m, memo, parent, flag) {
  if (parent && wildcardNests(w)) {
    throw new Error(
      `${parent} uses ${m}, which holds wildcards of its own — wildcards can only be nested one level deep.`,
    );
  }
  const s = wildcardArrayState(w, rows, memo);
  const fill = (raw) => (parent ? raw : resolveWildcards(raw, memo, wildcardToken(w)));
  if (flag === "all") return s.row.map(fill).join(", ");
  if (/^\d+$/.test(flag || "")) {
    const i = Number(flag);
    if (i >= s.row.length) {
      throw new Error(
        `${m}: this run's row of ${wildcardToken(w)} has ${s.row.length} item${s.row.length === 1 ? "" : "s"} (0–${s.row.length - 1}), so there's no item ${i}.`,
      );
    }
    return fill(s.row[i]);
  }
  const raw = s.row[s.i % s.row.length];
  s.i++;
  return fill(raw);
}

// Array tokens, left to right, before anything else — so a use inside a dynamic name
// (%%genre:name:1%:%setting:scale%%) counts in its place in the text, not ahead of the
// plain tokens before it.
function resolveArrayTokens(s, memo, parent) {
  if (!s.includes("%")) return s;
  // WILDCARD_DYNAMIC_RE matches plain tokens too, so one left-to-right pass sees both.
  return s.replace(WILDCARD_DYNAMIC_RE, (m, c, k, flag) => {
    if (!isDynamicWildcard(c, k)) {
      const w = findWildcard(c, k);
      const rows = wildcardArrayRows(w);
      return rows ? resolveArrayToken(w, rows, m, memo, parent, flag) : m;
    }
    // An array inside a dynamic name gives that name; other inner tokens wait for
    // resolveDynamicNames.
    const name = (part) => {
      const [, ic, ik, iflag] = part.match(/^%([^:%]+):([^:%]+)(?::([^:%]+))?%$/) || [];
      const w = ic ? findWildcard(ic, ik) : null;
      const rows = wildcardArrayRows(w);
      if (!rows) return part;
      const v = resolveArrayToken(w, rows, part, memo, m, iflag);
      const n = wildcardName(v);
      if (!n) throw new Error(`${m}: ${part} gave “${v}”, which isn't a wildcard name.`);
      return n;
    };
    return `%${name(c)}:${name(k)}${flag ? `:${flag}` : ""}%`;
  });
}

// Swap every %category:key% for a random value from that list. `memo` holds the picks
// a :1 token asked to keep — share one Map across everything in a single run (every
// text field of a workflow). Values may hold tokens of their own, one level deep: a
// wildcard used inside another can't hold tokens itself (`parent` is the outer token),
// which also rules out loops. Throws on a token with no list, an empty one, or one
// nested too deep, so a run never sends a literal %…% to the model. $variables are
// filled in first (expandVariables), so this is the one call that readies a prompt.
function resolveWildcards(text, memo = new Map(), parent = null) {
  // $variables first: their text may hold wildcards. Then array tokens, in text order.
  const s = resolveDynamicNames(resolveArrayTokens(expandVariables(text), memo, parent), memo);
  if (!s.includes("%")) return s;
  const missing = new Set();
  const out = s.replace(WILDCARD_RE, (m, c, k, flag) => {
    const w = findWildcard(c, k);
    if (!w || !w.values?.length) {
      missing.add(m);
      return m;
    }
    // An array token only reaches here when its name came from a dynamic one.
    const rows = wildcardArrayRows(w);
    if (rows) return resolveArrayToken(w, rows, m, memo, parent, flag);
    if (isArraySelector(flag) && flag !== "0" && flag !== "1") {
      throw new Error(`${m}: :${flag} only works on array wildcards, and ${wildcardToken(w)} is a plain list.`);
    }
    // Every value checked, not just the pick, so the error doesn't come and go at random.
    if (parent && wildcardNests(w)) {
      throw new Error(
        `${parent} uses ${m}, which holds wildcards of its own — wildcards can only be nested one level deep.`,
      );
    }
    const id = `${w.category}:${w.key}`;
    if (memo.has(id)) return memo.get(id);
    const raw = wildcardPick(w, id, memo);
    const v = parent ? raw : resolveWildcards(raw, memo, wildcardToken(w));
    if (flag === "1" || flag === "true") memo.set(id, v);
    return v;
  });
  if (missing.size) {
    const list = [...missing].join(", ");
    throw new Error(
      `Unknown or empty wildcard${missing.size > 1 ? "s" : ""}: ${list} — add ${missing.size > 1 ? "them" : "it"} on the Wildcards tab.`,
    );
  }
  return out;
}

// Turn %%genre:name:1%:clothing% into %modern:clothing% (keeping the outer flag) for
// resolveWildcards' main pass. The inner list's values must be plain names — it's
// resolved as a nested wildcard, so one holding tokens is refused.
function resolveDynamicNames(s, memo) {
  if (!s.includes("%%") && !s.includes(":%")) return s;
  return s.replace(WILDCARD_DYNAMIC_RE, (m, c, k, flag) => {
    if (!isDynamicWildcard(c, k)) return m;
    const name = (part) => {
      if (!part.startsWith("%")) return part;
      const v = resolveWildcards(part, memo, m);
      const n = wildcardName(v);
      if (!n) throw new Error(`${m}: ${part} gave “${v}”, which isn't a wildcard name.`);
      return n;
    };
    return `%${name(c)}:${name(k)}${flag ? `:${flag}` : ""}%`;
  });
}

async function loadWildcards() {
  try {
    const res = await fetch("/api/wildcards");
    const data = await res.json();
    if (!res.ok) throw new Error(data.msg || "Failed to load wildcards");
    wildcards = data.data || [];
  } catch (err) {
    console.error("Failed to load wildcards:", err);
  }
  renderWildcards();
  wcHlSyncAll(true);
}

const wildcardsPanel = document.createElement("div");
wildcardsPanel.className = "saved-prompts wildcards hidden";
wildcardsPanel.innerHTML =
  `<input type="search" class="sp-filter" placeholder="Filter wildcards…" aria-label="Filter wildcards" />` +
  `<div class="sp-toolbar"><button type="button" class="link-btn wc-new">＋ New wildcard</button></div>` +
  `<p class="sp-run-note wc-note">Write <code>%category:key%</code> in a prompt and each run picks one of its values at random. ` +
  `<code>%category:key:1%</code> keeps its pick: a later <code>%category:key%</code> in the same prompt reuses it. ` +
  `A token can name the list too: <code>%%genre:name:1%:clothing%</code> picks a genre, then that genre's clothing. ` +
  `Click a key to copy its token; ＋ puts it in the Prompt tab's text.</p>` +
  `<p class="sp-run-note wc-source"></p>` +
  `<p class="dz-hint sp-empty wc-empty"></p>` +
  `<div class="wc-list"></div>`;
const wcFilterEl = wildcardsPanel.querySelector(".sp-filter");
const wcListEl = wildcardsPanel.querySelector(".wc-list");
const wcEmptyEl = wildcardsPanel.querySelector(".wc-empty");
wcFilterEl.addEventListener("input", () => {
  wildcardsFilter = wcFilterEl.value.trim().toLowerCase();
  renderWildcards();
});
wildcardsPanel
  .querySelector(".wc-new")
  .addEventListener("click", () => openWildcardEditor(null));

// Briefly swap a button's text (Copied / Inserted).
function flashText(el, text) {
  const was = el.dataset.label || el.textContent;
  el.dataset.label = was;
  el.textContent = text;
  clearTimeout(el._flash);
  el._flash = setTimeout(() => {
    el.textContent = was;
  }, 1200);
}

// Put text into the Prompt tab's textarea at its caret (the textarea keeps its caret
// while the tab is hidden), with a space before it when it would touch a word.
function insertIntoPrompt(text) {
  const ta = activePromptHost()?.textarea;
  if (!ta) return false;
  const a = ta.selectionStart ?? ta.value.length;
  const b = ta.selectionEnd ?? a;
  const before = ta.value.slice(0, a);
  const pad = before && !/\s$/.test(before) ? " " : "";
  ta.value = before + pad + text + ta.value.slice(b);
  const pos = (before + pad + text).length;
  ta.setSelectionRange(pos, pos);
  ta.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
}

// Grouped by category (A–Z), keys A–Z within each.
function renderWildcards() {
  syncPromptTabs(); // the tab's count
  const q = wildcardsFilter;
  const shown = wildcards
    .filter(
      (w) =>
        !q ||
        `${w.category}:${w.key}\n${(w.values || []).join("\n")}`
          .toLowerCase()
          .includes(q),
    )
    .sort(
      (a, b) =>
        a.category.localeCompare(b.category) || a.key.localeCompare(b.key),
    );
  wcFilterEl.classList.toggle("hidden", wildcards.length < 2 && !q);
  wcEmptyEl.textContent =
    wildcards.length ?
      "No wildcards match."
    : "No wildcards yet — ＋ New wildcard to make a list.";
  wcEmptyEl.classList.toggle("hidden", shown.length > 0);
  wcListEl.innerHTML = "";
  const groups = new Map();
  for (const w of shown)
    (groups.get(w.category) || groups.set(w.category, []).get(w.category)).push(
      w,
    );
  for (const [category, list] of groups) {
    const sec = document.createElement("section");
    sec.className = "wc-cat";
    const head = document.createElement("div");
    head.className = "wc-cat-head";
    const name = document.createElement("span");
    name.className = "wc-cat-name";
    name.textContent = category;
    const count = document.createElement("span");
    count.className = "hint";
    count.textContent = plural(list.length, "list");
    const add = document.createElement("button");
    add.type = "button";
    add.className = "link-btn wc-cat-add";
    add.textContent = "＋ Add to " + category;
    add.addEventListener("click", () => openWildcardEditor(null, category));
    head.append(name, count, add);
    const grid = document.createElement("div");
    grid.className = "wc-grid";
    for (const w of list) grid.appendChild(makeWildcardRow(w));
    sec.append(head, grid);
    wcListEl.appendChild(sec);
  }
  syncWildcardSource();
}

// A compact list cell: its key (click to copy the full token) and ＋ Insert — the
// category heading above names the rest. Clicking anywhere else opens the editor.
function makeWildcardRow(w) {
  const row = document.createElement("div");
  row.className = "sp-card wc-row";
  row.tabIndex = 0;
  row.title =
    `Edit ${wildcardToken(w)} — ${plural((w.values || []).length, "value")}`;
  row.addEventListener("click", () => openWildcardEditor(w));
  row.addEventListener("keydown", (e) => {
    if (e.target === row && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      openWildcardEditor(w);
    }
  });
  const head = document.createElement("div");
  head.className = "wc-row-head";
  const token = document.createElement("button");
  token.type = "button";
  token.className = "wc-token";
  token.textContent = w.key;
  token.title = `Copy ${wildcardToken(w)}`;
  token.addEventListener("click", async (e) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(wildcardToken(w));
      flashText(token, "✓ Copied");
    } catch {
      flashText(token, "Copy failed");
    }
  });
  const ins = document.createElement("button");
  ins.type = "button";
  ins.className = "link-btn wc-insert";
  ins.textContent = "＋";
  ins.title = "Put the token in the Prompt tab's text, at the cursor";
  ins.addEventListener("click", (e) => {
    e.stopPropagation();
    flashText(
      ins,
      insertIntoPrompt(wildcardToken(w)) ? "✓" : "✗",
    );
  });
  head.append(token, ins);
  row.append(head);
  return row;
}

// Which text Generate uses, since the Wildcards and Variables tabs hide both the
// Prompt and the Saved Prompts view.
function syncWildcardSource() {
  const p = activeSavedPrompt();
  for (const panel of [wildcardsPanel, variablesPanel])
    panel.querySelector(".wc-source").textContent =
      promptSource === "saved" && p ?
        `▶ Generate uses the saved prompt “${p.title}”.`
      : "▶ Generate uses the Prompt tab's text.";
}

// --- wildcard editor ---
const wildcardModal = document.getElementById("wildcardModal");
const wcCategory = document.getElementById("wcCategory");
const wcKey = document.getElementById("wcKey");
const wcValues = document.getElementById("wcValues");
const wcTokenPreview = document.getElementById("wcTokenPreview");
const wcError = document.getElementById("wcError");
const wcTryOut = document.getElementById("wcTryOut");
let wcEditing = null; // { w: wildcard|null (new), start: "category|key|values" }

const wcFormState = () =>
  `${wcCategory.value}\n${wcKey.value}\n${wcValues.value}`;
const wcLines = () =>
  wcValues.value
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);

function openWildcardEditor(w, category = "") {
  wcCategory.value = w?.category || category;
  wcKey.value = w?.key || "";
  wcValues.value = (w?.values || []).join("\n");
  document.getElementById("wcHeading").textContent =
    w ? "Edit wildcard" : "New wildcard";
  document.getElementById("wcDelete").classList.toggle("hidden", !w);
  document.getElementById("wcCategoryList").innerHTML = [
    ...new Set(wildcards.map((x) => x.category)),
  ]
    .sort()
    .map((c) => `<option value="${escapeHtmlJs(c)}"></option>`)
    .join("");
  wcEditing = { w, start: wcFormState() };
  hide(wcError);
  wcTryOut.textContent = "";
  syncWildcardPreview();
  show(wildcardModal);
  (w ? wcValues
  : category ? wcKey
  : wcCategory
  ).focus();
}

function syncWildcardPreview() {
  const c = wildcardName(wcCategory.value) || "category";
  const k = wildcardName(wcKey.value) || "key";
  const lines = wcLines();
  const isArray = !!wildcardArrayRows({ values: lines });
  wcTokenPreview.innerHTML = `<code>%${escapeHtmlJs(c)}:${escapeHtmlJs(k)}%</code> · ${plural(lines.length, isArray ? "array" : "value")}`;
}
[wcCategory, wcKey, wcValues].forEach((el) =>
  el.addEventListener("input", syncWildcardPreview),
);

function closeWildcardEditor({ force = false } = {}) {
  if (!wcEditing) return;
  if (
    !force &&
    wcFormState() !== wcEditing.start &&
    !confirm("Discard your changes to this wildcard?")
  )
    return;
  wcEditing = null;
  hide(wildcardModal);
}

// Why saving this list would nest wildcards more than one level deep, or "" if it wouldn't.
function wildcardNestProblem(category, key, values) {
  const self = `%${category}:${key}%`;
  const refs = (vals) => vals.flatMap((v) => [...v.matchAll(WILDCARD_RE)]);
  const refName = ([, c, k]) => `%${wildcardName(c)}:${wildcardName(k)}%`;
  const tokens = refs(values);
  for (const t of tokens) {
    if (refName(t) === self) return `${self} can't use itself.`;
    const w = findWildcard(t[1], t[2]);
    if (w && wildcardNests(w)) {
      return `${t[0]} holds wildcards of its own, so it can't be used here — wildcards can only be nested one level deep.`;
    }
  }
  if (!tokens.length) return "";
  // This list now holds tokens, so no other list may use it.
  const user = wildcards.find(
    (w) =>
      w.id !== wcEditing?.w?.id &&
      refs(w.values || []).some((t) => refName(t) === self),
  );
  return user ?
      `${wildcardToken(user)} uses ${self}, so ${self} can't hold wildcards — they can only be nested one level deep.`
    : "";
}

async function saveWildcard() {
  if (!wcEditing) return;
  const body = {
    category: wcCategory.value,
    key: wcKey.value,
    values: wcLines(),
  };
  // A list that's meant to be arrays (its first line is one) needs every line to be one.
  const badLine =
    /^\s*\[/.test(body.values[0] || "") ?
      body.values.findIndex((v) => wildcardArrayLineError(v))
    : -1;
  const problem =
    badLine >= 0 ?
      `Line ${badLine + 1} ${wildcardArrayLineError(body.values[badLine])} — in an array wildcard every line is a JSON array like ["indoor", "8 ft"].`
    : wildcardNestProblem(
    wildcardName(body.category),
    wildcardName(body.key),
    body.values,
  );
  if (problem) {
    wcError.textContent = problem;
    show(wcError);
    return;
  }
  const btn = document.getElementById("wcSave");
  btn.disabled = true;
  try {
    const w = wcEditing.w;
    await promptsApi(
      w ? `/api/wildcards/${encodeURIComponent(w.id)}` : "/api/wildcards",
      w ? "PUT" : "POST",
      body,
    );
    closeWildcardEditor({ force: true });
    await loadWildcards();
  } catch (err) {
    wcError.textContent = err.message || String(err);
    show(wcError);
  } finally {
    btn.disabled = false;
  }
}

document.getElementById("wcSave").addEventListener("click", saveWildcard);
document
  .getElementById("wcCancel")
  .addEventListener("click", () => closeWildcardEditor());
document.getElementById("wcDelete").addEventListener("click", async () => {
  const w = wcEditing?.w;
  if (
    !w ||
    !confirm(
      `Delete ${wildcardToken(w)}?\n\nPrompts that use it will stop at Generate until it's back.`,
    )
  )
    return;
  try {
    await promptsApi(`/api/wildcards/${encodeURIComponent(w.id)}`, "DELETE");
    closeWildcardEditor({ force: true });
    await loadWildcards();
  } catch (err) {
    wcError.textContent = err.message || String(err);
    show(wcError);
  }
});
// A sample pick from the values as typed (their own tokens resolved against the saved lists).
document.getElementById("wcTry").addEventListener("click", () => {
  const lines = wcLines();
  if (!lines.length) {
    wcTryOut.textContent = "No values yet.";
    return;
  }
  try {
    const self = `%${wildcardName(wcCategory.value) || "category"}:${wildcardName(wcKey.value) || "key"}%`;
    const rows = wildcardArrayRows({ values: lines });
    if (rows) {
      // An array's pick is the whole row; its uses walk through it in order.
      const row = rows[Math.floor(Math.random() * rows.length)];
      wcTryOut.textContent = `→ ${row.map((v, i) => `${i + 1}. ${resolveWildcards(v, new Map(), self)}`).join("  ·  ")}`;
      return;
    }
    wcTryOut.textContent = `→ ${resolveWildcards(lines[Math.floor(Math.random() * lines.length)], new Map(), self)}`;
  } catch (err) {
    wcTryOut.textContent = err.message;
  }
});
wildcardModal.addEventListener("click", (e) => {
  if (e.target === wildcardModal) closeWildcardEditor();
});
wildcardModal.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeWildcardEditor();
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    saveWildcard();
  }
  if (e.key === "Enter" && e.target.tagName === "INPUT") {
    e.preventDefault();
    saveWildcard();
  }
});

// --- variables ----------------------------------------------------------------------
// Named blocks of text: a prompt writes $name and Generate swaps in the text (see
// expandVariables, called from resolveWildcards, so every place a run resolves its
// wildcards fills its variables too). Each project has its own; one marked global
// (variables.json on the server) applies to every project, and a project variable
// wins over a global of the same name. A value may hold wildcards and other
// variables. Managed on the prompt field's fourth tab, edited in place.
let variables = []; // the active project's and the globals: { id, name, value, global }
let variablesFilter = "";
let variablesSeq = 0;
// "$5" is money, not a variable: a name starts with a letter or _.
const VARIABLE_RE = /(?<![\p{L}\p{N}_$])\$([\p{L}_][\p{L}\p{N}_]*)/gu;
const VARIABLE_MAX_DEPTH = 8;

// As the server stores a name (normalizeVariableName).
function variableName(v) {
  return String(v ?? "")
    .trim()
    .replace(/^\$+/, "")
    .replace(/\s+/g, "_")
    .replace(/[^\p{L}\p{N}_]/gu, "")
    .replace(/^\p{N}+/u, "")
    .toLowerCase()
    .slice(0, 60);
}

function findVariable(name) {
  const n = String(name).toLowerCase();
  return (
    variables.find((v) => v.id && !v.global && v.name === n) ||
    variables.find((v) => v.id && v.global && v.name === n) ||
    null
  );
}

const hasVariables = (text) =>
  [...String(text ?? "").matchAll(VARIABLE_RE)].length > 0;
// Anything Generate would fill in: a %wildcard% or a $variable.
const hasPromptTokens = (text) => hasWildcards(text) || hasVariables(text);

// Swap every $name for its text, including variables inside variables. Throws on an
// unknown one, or a loop, so a run never sends a literal $name to the model.
function expandVariables(text, stack = []) {
  const s = String(text ?? "");
  if (!s.includes("$")) return s;
  const missing = new Set();
  const out = s.replace(VARIABLE_RE, (m, name) => {
    const v = findVariable(name);
    if (!v) {
      missing.add(m);
      return m;
    }
    if (stack.includes(v.name) || stack.length >= VARIABLE_MAX_DEPTH) {
      throw new Error(
        `$${[...stack, v.name].join(" → $")} — a variable can't use itself.`,
      );
    }
    return expandVariables(v.value, [...stack, v.name]);
  });
  if (missing.size) {
    throw new Error(
      `Unknown variable${missing.size > 1 ? "s" : ""}: ${[...missing].join(", ")} — add ${missing.size > 1 ? "them" : "it"} on the Variables tab.`,
    );
  }
  return out;
}

async function loadVariables() {
  const seq = ++variablesSeq;
  await flushVariableSaves();
  try {
    const res = await fetch(
      `/api/variables?projectId=${encodeURIComponent(activeProjectId)}`,
    );
    const data = await res.json();
    if (!res.ok) throw new Error(data.msg || "Failed to load variables");
    if (seq !== variablesSeq) return;
    variables = data.data || [];
  } catch (err) {
    console.error("Failed to load variables:", err);
    if (seq !== variablesSeq) return;
    variables = [];
  }
  renderVariables();
  wcHlSyncAll(true);
}

const variablesPanel = document.createElement("div");
variablesPanel.className = "saved-prompts variables hidden";
variablesPanel.innerHTML =
  `<input type="search" class="sp-filter" placeholder="Filter variables…" aria-label="Filter variables" />` +
  `<div class="sp-toolbar"><button type="button" class="link-btn var-new">＋ New variable</button></div>` +
  `<p class="sp-run-note wc-note">Write <code>$name</code> in a prompt and Generate swaps in its text. ` +
  `Variables belong to this project; tick <b>Global</b> to share one with every project ` +
  `(this project's own wins over a global of the same name). Changes save as you type.</p>` +
  `<p class="sp-run-note wc-source"></p>` +
  `<p class="dz-hint sp-empty var-empty"></p>` +
  `<div class="var-list"></div>`;
const varFilterEl = variablesPanel.querySelector(".sp-filter");
const varListEl = variablesPanel.querySelector(".var-list");
const varEmptyEl = variablesPanel.querySelector(".var-empty");
varFilterEl.addEventListener("input", () => {
  variablesFilter = varFilterEl.value.trim().toLowerCase();
  renderVariables();
});
variablesPanel.querySelector(".var-new").addEventListener("click", () => {
  variables.unshift({ id: null, name: "", value: "", global: false });
  renderVariables();
  varListEl.querySelector(".var-name")?.focus();
});

// This project's first, then the globals; A–Z by name, unsaved drafts on top.
function renderVariables() {
  syncPromptTabs(); // the tab's count
  const q = variablesFilter;
  const shown = variables
    .filter(
      (v) => !v.id || !q || `$${v.name}\n${v.value}`.toLowerCase().includes(q),
    )
    .sort(
      (a, b) =>
        !!a.id - !!b.id ||
        a.global - b.global ||
        a.name.localeCompare(b.name),
    );
  varFilterEl.classList.toggle("hidden", variables.length < 4 && !q);
  varEmptyEl.textContent =
    variables.length ?
      "No variables match."
    : "No variables yet — ＋ New variable to make one.";
  varEmptyEl.classList.toggle("hidden", shown.length > 0);
  varListEl.innerHTML = "";
  for (const v of shown) varListEl.appendChild(makeVariableRow(v));
  syncVariableShadows();
  syncWildcardSource();
}

// Flag a global that this project's own variable of the same name hides.
function syncVariableShadows() {
  for (const row of varListEl.querySelectorAll(".var-row")) {
    const v = row._variable;
    const hidden =
      v.global &&
      variables.some((x) => x.id && !x.global && x.name === v.name);
    row.classList.toggle("shadowed", !!hidden);
    row.querySelector(".var-shadow").classList.toggle("hidden", !hidden);
  }
}

// Saves waiting on the typing pause, so a project switch (or a rename) doesn't race them.
const varPending = new Map(); // row → { timer, run }
async function flushVariableSaves() {
  const runs = [...varPending.values()];
  for (const p of runs) {
    clearTimeout(p.timer);
    await p.run();
  }
}

// One variable, edited in place: name, Global, and its text.
function makeVariableRow(v) {
  const projectId = activeProjectId; // pinned: a save lands in the project it was made in
  const row = document.createElement("div");
  row.className = "sp-card var-row" + (v.global ? " global" : "");
  row._variable = v;
  row.innerHTML =
    `<div class="var-head">` +
    `<label class="var-name-wrap"><span class="var-dollar">$</span>` +
    `<input type="text" class="var-name" placeholder="name" spellcheck="false" autocomplete="off" aria-label="Variable name" /></label>` +
    `<label class="var-global" title="Share this variable with every project"><input type="checkbox" /> Global</label>` +
    `<span class="hint var-status"></span>` +
    `<button type="button" class="link-btn wc-insert var-insert" title="Put the variable in the Prompt tab's text, at the cursor">＋ Insert</button>` +
    `<button type="button" class="link-btn var-delete" title="Delete this variable" aria-label="Delete this variable">✕</button>` +
    `</div>` +
    `<p class="hint var-shadow hidden">This project has its own $${escapeHtmlJs(v.name)}, which is used instead.</p>` +
    `<textarea class="var-value" rows="3" placeholder="The text this variable stands for…"></textarea>`;
  const nameEl = row.querySelector(".var-name");
  const globalEl = row.querySelector(".var-global input");
  const valueEl = row.querySelector(".var-value");
  const statusEl = row.querySelector(".var-status");
  nameEl.value = v.name;
  globalEl.checked = !!v.global;
  valueEl.value = v.value || "";

  const status = (text, bad = false) => {
    statusEl.textContent = text;
    statusEl.classList.toggle("var-status-bad", bad);
  };

  // A new variable is created once it has a name; after that, just what changed.
  const save = async (fields) => {
    const name = variableName(nameEl.value);
    if (!v.id && !name) return false; // a draft waits for its name
    status("Saving…");
    try {
      const saved = await promptsApi(
        v.id ? `/api/variables/${encodeURIComponent(v.id)}` : "/api/variables",
        v.id ? "PUT" : "POST",
        v.id ?
          { projectId, ...fields }
        : { projectId, name, value: valueEl.value, global: globalEl.checked },
      );
      Object.assign(v, saved);
      if (document.activeElement !== nameEl) nameEl.value = v.name;
      row.classList.toggle("global", v.global);
      status("✓ Saved");
      syncPromptTabs();
      syncVariableShadows();
      wcHlSyncAll(true);
      return true;
    } catch (err) {
      status(err.message || String(err), true);
      return false;
    }
  };
  const saveValueSoon = () => {
    clearTimeout(varPending.get(row)?.timer);
    const p = {
      run: () => {
        varPending.delete(row);
        return save({ value: valueEl.value });
      },
    };
    p.timer = setTimeout(p.run, 700);
    varPending.set(row, p);
  };

  nameEl.addEventListener("change", async () => {
    await flushVariableSaves();
    nameEl.value = variableName(nameEl.value);
    save({ name: nameEl.value });
  });
  valueEl.addEventListener("input", () => {
    status("");
    saveValueSoon();
  });
  valueEl.addEventListener("blur", () => {
    const p = varPending.get(row);
    if (p) {
      clearTimeout(p.timer);
      p.run();
    }
  });
  globalEl.addEventListener("change", async () => {
    await flushVariableSaves();
    if (!v.id) return; // a draft is created with the box as it stands
    if (await save({ global: globalEl.checked }))
      renderVariables(); // it moves to the other group
    else globalEl.checked = !!v.global;
  });
  row.querySelector(".var-insert").addEventListener("click", (e) => {
    const btn = e.currentTarget;
    const name = variableName(nameEl.value);
    if (!name) return flashText(btn, "Name it first");
    flashText(
      btn,
      insertIntoPrompt(`$${name}`) ? "✓ Inserted" : "No prompt field",
    );
  });
  row.querySelector(".var-delete").addEventListener("click", async () => {
    if (
      v.id &&
      !confirm(
        `Delete ${v.global ? "the global " : ""}$${v.name}?\n\nPrompts that use it will stop at Generate until it's back.`,
      )
    )
      return;
    clearTimeout(varPending.get(row)?.timer);
    varPending.delete(row);
    try {
      if (v.id)
        await promptsApi(
          `/api/variables/${encodeURIComponent(v.id)}?projectId=${encodeURIComponent(projectId)}`,
          "DELETE",
        );
      variables = variables.filter((x) => x !== v);
      renderVariables();
      wcHlSyncAll(true);
    } catch (err) {
      status(err.message || String(err), true);
    }
  });
  return row;
}

// --- wildcard autocomplete ---
// In any textarea, typing % (not straight after a letter or digit, so "50%" and a
// token's closing % don't count) opens a list of wildcards: categories first while
// there's no colon ("modern:" → keep typing), then category:key matches, prefix
// matches first. ↑/↓ move, Enter or Tab takes one, Esc closes. Taking a list writes
// the whole %category:key%, replacing what was typed of it. The same list serves
// $variables and <tags> (see varAcItems, tagAcItems).
const wcAc = { el: null, ta: null, start: 0, items: [], index: 0 };
const WC_AC_FRAGMENT =
  /(^|[^\p{L}\p{N}_%])%([\p{L}\p{N}_-]*)(?::([\p{L}\p{N}_-]*))?$/u;

function wcAcEl() {
  if (!wcAc.el) {
    wcAc.el = document.createElement("div");
    wcAc.el.className = "wc-ac hidden";
    wcAc.el.setAttribute("role", "listbox");
    // mousedown, not click: the textarea keeps focus (and its caret).
    wcAc.el.addEventListener("mousedown", (e) => {
      const opt = e.target.closest(".wc-ac-item");
      if (!opt) return;
      e.preventDefault();
      wcAcAccept(Number(opt.dataset.i));
    });
    document.body.appendChild(wcAc.el);
  }
  return wcAc.el;
}

function wcAcClose() {
  wcAc.ta = null;
  wcAc.items = [];
  wcAc.el?.classList.add("hidden");
}

// What to offer for the fragment before the caret, or [] for nothing.
function wcAcItems(cat, key) {
  const rank = (name, q) =>
    !q ? 0
    : name.startsWith(q) ? 0
    : name.includes(q) ? 1
    : -1;
  const byRank = (a, b) => a.r - b.r || a.label.localeCompare(b.label);
  const lists = (w) => ({
    label: wildcardToken(w),
    insert: wildcardToken(w),
    hint: (w.values || []).slice(0, 4).join(" · "),
  });
  if (key == null) {
    // No colon yet: matching categories, then lists whose key (or category) matches.
    const q = cat.toLowerCase();
    const cats = [...new Set(wildcards.map((w) => w.category))]
      .map((c) => ({ c, r: rank(c, q) }))
      .filter((x) => x.r >= 0)
      .map((x) => ({
        r: x.r,
        label: `%${x.c}:`,
        insert: `%${x.c}:`,
        hint: plural(
          wildcards.filter((w) => w.category === x.c).length,
          "list",
        ),
        more: true,
      }))
      .sort(byRank);
    const keys =
      q ?
        wildcards
          .map((w) => ({
            w,
            r: Math.min(
              ...[rank(w.key, q), rank(w.category, q)].map((r) =>
                r < 0 ? 9 : r,
              ),
            ),
          }))
          .filter((x) => x.r < 9)
          .map((x) => ({ r: x.r, ...lists(x.w) }))
          .sort(byRank)
      : [];
    return [...cats, ...keys].slice(0, 12);
  }
  const c = cat.toLowerCase();
  const q = key.toLowerCase();
  return wildcards
    .filter((w) => w.category === c)
    .map((w) => ({ w, r: rank(w.key, q) }))
    .filter((x) => x.r >= 0)
    .map((x) => ({ r: x.r, ...lists(x.w) }))
    .sort(byRank)
    .slice(0, 12);
}

// $name: the variables in play (this project's, then globals it doesn't hide).
const VAR_AC_FRAGMENT = /(^|[^\p{L}\p{N}_$])\$([\p{L}_][\p{L}\p{N}_]*)?$/u;
function varAcItems(q = "") {
  q = q.toLowerCase();
  const rank = (name) =>
    name.startsWith(q) ? 0
    : name.includes(q) ? 1
    : -1;
  return [...new Set(variables.filter((v) => v.id).map((v) => v.name))]
    .map((name) => ({ v: findVariable(name), r: rank(name) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.v.name.localeCompare(b.v.name))
    .slice(0, 12)
    .map(({ v }) => ({
      label: `$${v.name}`,
      insert: `$${v.name}`,
      hint:
        (v.global ? "global · " : "") +
        v.value.replace(/\s+/g, " ").slice(0, 80),
      rest: /^[\p{L}\p{N}_]*/u,
    }));
}

// <…: the subjects and reference labels the prompt can name — <witch>, <Picture 1> —
// from the references beside the textarea (the saved-prompt editor's, or the form's),
// and "dialogue", which writes <d>[English] </d> with the caret inside it.
const TAG_AC_FRAGMENT = /()<([\p{L}\p{N}_ -]{0,24})$/u;
function tagAcItems(ta, q) {
  q = q.toLowerCase();
  const inEditor = !!editing && promptEditModal.contains(ta);
  const refs =
    inEditor ?
      editing.type === "minimax_t2v" ?
        [] // text-to-video takes no references
      : editorLiveRefs()
    : currentPromptDraft().refs.map((r) => {
        const g = galleryItems.find((x) => x.id === r.id);
        return { ...r, key: g?.key, definition: g?.definition };
      });
  const mm = inEditor && isMmType(editing.type) ? editing.mm : blankMinimax();
  const items = [];
  const seen = new Set();
  const add = (label, hint) => {
    if (!label || seen.has(label)) return;
    seen.add(label);
    items.push({ label, insert: label, hint, name: label.slice(1, -1).toLowerCase() });
  };
  const brief = (t) => String(t || "").replace(/\s+/g, " ").slice(0, 80);
  for (const s of minimaxSubjects(mm, refs))
    if (!/^<(Picture|Video|Audio|Subject) \d+>$/.test(s.label || ""))
      add(s.label, brief(s.definition));
  for (const [key, src] of minimaxMediaTokens(refs))
    add(`<${key}>`, joinList(src)); // a keyed reference without a definition
  const n = { image: 0, video: 0, audio: 0 };
  for (const r of refs) {
    if (r.missing) continue;
    const key = normKey(r.key);
    add(
      `<${MM_REF_LABEL[r.kind] || "Picture"} ${++n[r.kind]}>`,
      brief([key && `<${key}>`, r.name].filter(Boolean).join(" · ")),
    );
  }
  items.push({
    label: "<d>[English] </d>",
    insert: "<d>[English] </d>",
    hint: "dialogue — a spoken line",
    name: "dialogue",
    back: "</d>".length, // the caret goes before the closing tag
  });
  const rank = (name) =>
    name.startsWith(q) ? 0
    : name.includes(q) ? 1
    : -1;
  return items
    .map((it, i) => ({ ...it, r: rank(it.name), i, rest: /^[\p{L}\p{N}_-]*>?/u }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .slice(0, 12);
}

function wcAcUpdate(ta) {
  if (ta.selectionStart !== ta.selectionEnd) return wcAcClose();
  const before = ta.value.slice(0, ta.selectionStart);
  const tm = TAG_AC_FRAGMENT.exec(before);
  const vm = tm ? null : VAR_AC_FRAGMENT.exec(before);
  const m = tm || vm || WC_AC_FRAGMENT.exec(before);
  if (!m) return wcAcClose();
  const items =
    tm ? tagAcItems(ta, tm[2])
    : vm ? varAcItems(vm[2])
    : wcAcItems(m[2], m[3]);
  if (!items.length) return wcAcClose();
  const same =
    wcAc.ta === ta &&
    wcAc.items.map((x) => x.label).join() === items.map((x) => x.label).join();
  wcAc.ta = ta;
  wcAc.start = before.length - m[0].length + m[1].length; // the % (or $) itself
  wcAc.items = items;
  if (!same) wcAc.index = 0;
  wcAcRender();
}

function wcAcRender() {
  const el = wcAcEl();
  el.innerHTML = "";
  wcAc.items.forEach((it, i) => {
    const opt = document.createElement("div");
    opt.className = "wc-ac-item" + (i === wcAc.index ? " on" : "");
    opt.dataset.i = String(i);
    opt.setAttribute("role", "option");
    const label = document.createElement("code");
    label.textContent = it.label;
    const hint = document.createElement("span");
    hint.className = "wc-ac-hint";
    hint.textContent = it.hint;
    opt.append(label, hint);
    el.appendChild(opt);
  });
  el.classList.remove("hidden");
  // Just under the caret, kept on screen.
  const { left, top, height } = caretRect(wcAc.ta, wcAc.ta.selectionStart);
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const x = Math.max(8, Math.min(left, innerWidth - w - 8));
  const y = top + height + 4 + h > innerHeight ? top - h - 4 : top + height + 4;
  el.style.left = `${x}px`;
  el.style.top = `${Math.max(8, y)}px`;
  el.querySelector(".on")?.scrollIntoView({ block: "nearest" });
}

// Replace the typed fragment (and any rest of the same token after the caret) with
// the choice. execCommand keeps the textarea's undo history and fires "input".
function wcAcAccept(i) {
  const it = wcAc.items[i];
  const ta = wcAc.ta;
  if (!it || !ta) return;
  const rest = (it.rest || /^[\p{L}\p{N}_:-]*%?/u).exec(
    ta.value.slice(ta.selectionStart),
  )[0];
  ta.focus();
  ta.setSelectionRange(
    wcAc.start,
    ta.selectionStart + (it.more ? 0 : rest.length),
  );
  if (!document.execCommand("insertText", false, it.insert)) {
    ta.setRangeText(it.insert, ta.selectionStart, ta.selectionEnd, "end");
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  }
  if (it.back)
    ta.setSelectionRange(ta.selectionStart - it.back, ta.selectionStart - it.back);
  if (it.more)
    wcAcUpdate(ta); // a category: go on to its lists
  else wcAcClose();
}

// The caret's box in viewport coordinates, measured on a hidden copy of the textarea.
function caretRect(ta, pos) {
  const cs = getComputedStyle(ta);
  const div = document.createElement("div");
  for (const p of [
    "boxSizing",
    "width",
    "paddingTop",
    "paddingRight",
    "paddingBottom",
    "paddingLeft",
    "borderTopWidth",
    "borderRightWidth",
    "borderBottomWidth",
    "borderLeftWidth",
    "fontFamily",
    "fontSize",
    "fontWeight",
    "fontStyle",
    "letterSpacing",
    "lineHeight",
    "textTransform",
    "wordSpacing",
    "tabSize",
  ])
    div.style[p] = cs[p];
  Object.assign(div.style, {
    position: "absolute",
    visibility: "hidden",
    top: "0",
    left: "-9999px",
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
    borderStyle: "solid",
  });
  // As wide as the text area really is — fractional, and without a scrollbar's width —
  // or long text wraps differently from the textarea.
  div.style.boxSizing = "border-box";
  const borders =
    parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
  div.style.width = `${ta.getBoundingClientRect().width - (ta.offsetWidth - ta.clientWidth) + borders}px`;
  div.textContent = ta.value.slice(0, pos);
  const mark = document.createElement("span");
  mark.textContent = "\u200b";
  div.appendChild(mark);
  document.body.appendChild(div);
  const r = ta.getBoundingClientRect();
  const out = {
    left: r.left + mark.offsetLeft - ta.scrollLeft,
    top: r.top + mark.offsetTop - ta.scrollTop,
    height: mark.offsetHeight || parseFloat(cs.lineHeight) || 16,
  };
  div.remove();
  return out;
}

document.addEventListener("input", (e) => {
  if (e.target instanceof HTMLTextAreaElement) wcAcUpdate(e.target);
});
document.addEventListener(
  "keydown",
  (e) => {
    if (!wcAc.ta || e.target !== wcAc.ta) return;
    const n = wcAc.items.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      wcAc.index = (wcAc.index + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
      wcAcRender();
    } else if (
      (e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.shiftKey) ||
      e.key === "Tab"
    ) {
      wcAcAccept(wcAc.index);
    } else if (e.key === "Escape") {
      wcAcClose();
    } else {
      return;
    }
    // Handled here: not a newline, focus move, or a modal's Esc.
    e.preventDefault();
    e.stopPropagation();
  },
  true,
);
document.addEventListener("focusout", (e) => {
  if (e.target === wcAc.ta) wcAcClose();
});
document.addEventListener("click", (e) => {
  if (wcAc.ta && e.target !== wcAc.ta && !wcAc.el?.contains(e.target))
    wcAcClose();
});
window.addEventListener(
  "scroll",
  (e) => {
    if (!wcAc.el?.contains(e.target)) wcAcClose();
  },
  true,
);
window.addEventListener("resize", () => wcAcClose());

// --- wildcard highlighting ---
// A textarea can't colour words, so each one gets a backdrop: an absolutely placed
// sibling, lined up on the textarea's text box, that repeats the text invisibly with
// every %category:key% wrapped in a <mark> (tinted if the list exists, red if not).
// The textarea turns see-through (the backdrop carries its background) only while its
// text has a token, so an ordinary textarea is untouched. Sibling, not a wrapper:
// several rules style `… > textarea`. Kept in step on input, scroll, resize, and a
// light poll that catches code setting .value and fields being shown or hidden.
const wcHl = new Map(); // textarea → { back, inner, text, geo }
// iOS Safari insets a textarea's text 3px each side, beyond its padding (and it can't
// be styled away), so the backdrop adds the same or its lines wrap differently.
const IS_IOS =
  /iP(hone|ad|od)/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const WC_HL_IOS_INSET = IS_IOS ? 3 : 0;

// iOS zooms in on any field whose text is under 16px when it's tapped, and stays zoomed.
// maximum-scale stops that; iOS still lets the user pinch-zoom regardless.
if (IS_IOS) {
  document
    .querySelector('meta[name="viewport"]')
    ?.setAttribute(
      "content",
      "width=device-width, initial-scale=1.0, maximum-scale=1.0",
    );
}

function wcHlAttach(ta) {
  if (wcHl.has(ta) || ta.closest(".wc-ac")) return;
  const back = document.createElement("div");
  back.className = "wc-hl hidden";
  back.setAttribute("aria-hidden", "true");
  const inner = document.createElement("div");
  inner.className = "wc-hl-text";
  back.appendChild(inner);
  wcHl.set(ta, { back, inner, text: null, geo: "" });
  ta.addEventListener("input", () => wcHlSync(ta));
  ta.addEventListener("scroll", () => wcHlScroll(ta));
  wcHlSync(ta);
}

function dynamicWildcardOk(c, k) {
  const names = (part) => {
    if (!part.startsWith("%")) return [part];
    const [, ic, ik] = part.match(/^%([^:%]+):([^:%]+)/) || [];
    const w = findWildcard(ic, ik);
    // Which element an array gives depends on where it sits in the run, so any
    // element that names a list counts.
    const rows = wildcardArrayRows(w);
    if (rows) return { any: rows.flat().map(wildcardName).filter(Boolean) };
    return (w?.values || []).map(wildcardName);
  };
  const cs = names(c);
  const ks = names(k);
  if (cs.any || ks.any) {
    const list = (x) => (x.any ? x.any : x);
    return list(cs).some((cn) => list(ks).some((kn) => findWildcard(cn, kn)?.values?.length));
  }
  return (
    cs.length > 0 &&
    ks.length > 0 &&
    cs.every((cn) => ks.every((kn) => findWildcard(cn, kn)?.values?.length))
  );
}

function wcHlHtml(text) {
  let html = "";
  let last = 0;
  const marks = [
    // Whole %%genre:name%:clothing% tokens: ok when every name the inner list can give
    // makes a list that exists. They start before the inner token, so they win its spot.
    ...[...text.matchAll(WILDCARD_DYNAMIC_RE)]
      .filter((m) => isDynamicWildcard(m[1], m[2]))
      .map((m) => ({ m, cls: dynamicWildcardOk(m[1], m[2]) ? "ok" : "bad" })),
    ...[...text.matchAll(WILDCARD_RE)].map((m) => {
      const w = findWildcard(m[1], m[2]);
      // :all / :2 only mean something on an array wildcard.
      const badSelector =
        isArraySelector(m[3]) && m[3] !== "0" && m[3] !== "1" && !wildcardArrayRows(w);
      return { m, cls: w?.values?.length && !badSelector ? "ok" : "bad" };
    }),
    ...[...text.matchAll(VARIABLE_RE)].map((m) => ({
      m,
      cls: findVariable(m[1]) ? "var ok" : "var bad",
    })),
  ].sort((a, b) => a.m.index - b.m.index);
  for (const { m, cls } of marks) {
    if (m.index < last) continue;
    html += escapeHtmlJs(text.slice(last, m.index));
    html += `<mark class="${cls}">${escapeHtmlJs(m[0])}</mark>`;
    last = m.index + m[0].length;
  }
  // A trailing newline needs something after it to take up its line.
  return html + escapeHtmlJs(text.slice(last)) + "\u200b";
}

function wcHlSync(ta, force = false) {
  const st = wcHl.get(ta);
  if (!st) return;
  if (!ta.isConnected) {
    st.back.remove();
    wcHl.delete(ta);
    return;
  }
  const on = hasPromptTokens(ta.value) && ta.offsetParent !== null;
  ta.classList.toggle("wc-hl-on", on);
  st.back.classList.toggle("hidden", !on);
  if (!on) return;
  if (st.back.nextSibling !== ta) ta.before(st.back);
  if (force || st.text !== ta.value) {
    st.text = ta.value;
    st.inner.innerHTML = wcHlHtml(ta.value);
  }
  // Lined up on the textarea: the backdrop covers its border box (with its background
  // and corners); the text box sits inside the border, as wide as the text area
  // (clientWidth leaves out a scrollbar), with the same padding and font.
  // Exact (fractional) width: a rounded one can wrap a long line differently.
  const exactW = ta.getBoundingClientRect().width;
  const geo = [exactW, ta.offsetHeight, ta.clientWidth].join();
  if (force || st.geo !== geo) {
    st.geo = geo;
    const cs = getComputedStyle(ta);
    Object.assign(st.back.style, {
      width: `${exactW}px`,
      height: `${ta.offsetHeight}px`,
      borderRadius: cs.borderRadius,
      background: ta.dataset.wcBg || cs.backgroundColor,
    });
    const s = st.inner.style;
    s.left = `${ta.clientLeft}px`;
    s.top = `${ta.clientTop}px`;
    s.width = `${exactW - (ta.offsetWidth - ta.clientWidth)}px`; // less borders and scrollbar
    for (const p of [
      "paddingTop",
      "paddingRight",
      "paddingBottom",
      "paddingLeft",
      "fontFamily",
      "fontSize",
      "fontWeight",
      "fontStyle",
      "letterSpacing",
      "lineHeight",
      "textTransform",
      "textIndent",
      "wordSpacing",
      "tabSize",
      "wordBreak",
    ])
      s[p] = cs[p];
    if (WC_HL_IOS_INSET) {
      s.paddingLeft = `${parseFloat(cs.paddingLeft) + WC_HL_IOS_INSET}px`;
      s.paddingRight = `${parseFloat(cs.paddingRight) + WC_HL_IOS_INSET}px`;
    }
  }
  // Placed by where both are on screen, not by offsetLeft/Top: in a scrolling box (the
  // editor modal) the backdrop's containing block isn't the textarea's offsetParent.
  const tr = ta.getBoundingClientRect();
  const br = st.back.getBoundingClientRect();
  const dx = tr.left - br.left;
  const dy = tr.top - br.top;
  if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
    st.back.style.left = `${(parseFloat(st.back.style.left) || 0) + dx}px`;
    st.back.style.top = `${(parseFloat(st.back.style.top) || 0) + dy}px`;
  }
  wcHlScroll(ta);
}

function wcHlScroll(ta) {
  const st = wcHl.get(ta);
  if (st)
    st.inner.style.transform = `translate(${-ta.scrollLeft}px, ${-ta.scrollTop}px)`;
}

// Remember each textarea's own background before it's made see-through.
function wcHlRemember(ta) {
  if (!ta.dataset.wcBg) ta.dataset.wcBg = getComputedStyle(ta).backgroundColor;
}

function wcHlSyncAll(force = false) {
  for (const ta of [...wcHl.keys()]) wcHlSync(ta, force);
}

function wcHlScan(root) {
  if (root instanceof HTMLTextAreaElement) {
    wcHlRemember(root);
    wcHlAttach(root);
  } else
    root.querySelectorAll?.("textarea").forEach((ta) => {
      wcHlRemember(ta);
      wcHlAttach(ta);
    });
}
wcHlScan(document.body);
new MutationObserver((muts) => {
  for (const m of muts)
    for (const n of m.addedNodes) if (n.nodeType === 1) wcHlScan(n);
}).observe(document.body, { childList: true, subtree: true });
new ResizeObserver(() => wcHlSyncAll()).observe(document.body);
window.addEventListener("resize", () => wcHlSyncAll());
// Any scroll (the page, a modal) can move a textarea against its backdrop's frame.
let wcHlFrame = 0;
window.addEventListener(
  "scroll",
  () => {
    if (!wcHlFrame)
      wcHlFrame = requestAnimationFrame(() => {
        wcHlFrame = 0;
        wcHlSyncAll();
      });
  },
  true,
);
setInterval(() => wcHlSyncAll(), 400);

// Turn a prompt field's head into Prompt / Saved Prompts / Wildcards tabs and add the Save button.
// `labelEl` (the field's label, if it has one) becomes the first tab; `keep` are nodes
// from the old label that stay beside the tabs (the kie.ai character-cap hint).
function installPromptTools({
  field,
  head,
  textarea,
  labelEl = null,
  labelText = "Prompt",
  keep = [],
}) {
  const tabsEl = document.createElement("span");
  tabsEl.className = "prompt-tabs";
  tabsEl.setAttribute("role", "tablist");
  const mkTab = (tab, text) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "prompt-tab";
    b.setAttribute("role", "tab");
    b.dataset.tab = tab;
    b.textContent = text;
    b.addEventListener("click", () => setPromptTab(tab));
    tabsEl.appendChild(b);
    return b;
  };
  const tabs = {
    prompt: mkTab("prompt", labelText),
    saved: mkTab("saved", "Saved Prompts"),
    wildcards: mkTab("wildcards", "Wildcards"),
    variables: mkTab("variables", "Variables"),
  };
  for (const n of keep) tabsEl.appendChild(n);
  if (labelEl) labelEl.replaceWith(tabsEl);
  else head.prepend(tabsEl);

  let tools = head.querySelector(".field-head-tools");
  if (!tools) {
    tools = document.createElement("span");
    tools.className = "field-head-tools";
    head.appendChild(tools);
  }
  const save = document.createElement("button");
  save.type = "button";
  save.className = "link-btn save-prompt-btn";
  save.textContent = "💾 Save prompt";
  save.title =
    "Save this prompt, its reference media and duration to the project's Saved Prompts";
  save.addEventListener("click", openSavePrompt);
  tools.prepend(save);
  const revise = document.createElement("button");
  revise.type = "button";
  revise.className = "link-btn revise-prompt-btn";
  revise.textContent = "✨ Revise with AI";
  revise.title = "Tell the LLM what to change in this prompt; review the result before applying it";
  revise.addEventListener("click", () => {
    if (promptTab !== "prompt") setPromptTab("prompt");
    window.genieQuickRevise?.(textarea);
  });
  tools.prepend(revise);
  const tpl = document.createElement("button");
  tpl.type = "button";
  tpl.className = "link-btn mm-template-btn";
  tpl.textContent = "＋ MiniMax template";
  tpl.addEventListener("click", () => {
    const template = mmTemplateFor();
    if (!template) return;
    if (promptTab !== "prompt") setPromptTab("prompt");
    textarea.focus();
    const before = textarea.value.slice(0, textarea.selectionStart);
    const after = textarea.value.slice(textarea.selectionEnd);
    const text =
      (before.trim() && !before.endsWith("\n\n") ? (before.endsWith("\n") ? "\n" : "\n\n") : "") +
      template +
      (after.trim() && !after.startsWith("\n") ? "\n\n" : "");
    // insertText keeps the browser's undo; setRangeText where it isn't supported.
    if (!document.execCommand("insertText", false, text)) {
      textarea.setRangeText(text, textarea.selectionStart, textarea.selectionEnd, "end");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
  tools.prepend(tpl); // shown only for MiniMax H3 and Kling 4.0 (syncPromptTabs)

  // Drop hosts whose field a workflow re-render threw away.
  for (let i = promptHosts.length - 1; i >= 0; i--) {
    if (!promptHosts[i].field.isConnected) promptHosts.splice(i, 1);
  }
  promptHosts.push({ field, textarea, tabs, mmTemplate: tpl });
  syncPromptTabs();
}

// The prompt field on screen: the kie.ai one, or the active workflow's main prompt.
function activePromptHost() {
  return (
    promptHosts.find(
      (h) => h.field.isConnected && !h.field.closest(".hidden"),
    ) || null
  );
}

function setPromptTab(tab) {
  promptTab = tab;
  if (tab === "prompt" || tab === "saved") promptSource = tab;
  setPref(PROMPT_TAB_KEY, tab);
  setPref(PROMPT_SOURCE_KEY, promptSource);
  syncPromptTabs();
  if (tab === "saved") loadSavedPrompts(); // pick up gallery moves/renames since the last load
  if (tab === "wildcards") loadWildcards();
  if (tab === "variables") loadVariables();
}

// Paint every prompt field's tabs and put the cards panel in the one on screen.
function syncPromptTabs() {
  const label = `Saved Prompts${savedPrompts.length ? ` (${savedPrompts.length})` : ""}`;
  const nVars = variables.filter((v) => v.id).length;
  // The model template: kie.ai's MiniMax H3 and Kling 4.0 models, or a local workflow
  // with the MiniMaxH3ReferenceToVideo node (the shipped Basic / Advanced).
  const mmTpl = mmTemplateFor();
  const kling = mmTpl === KLING_REF_TEMPLATE || mmTpl === KLING_KEY_TEMPLATE;
  const seedance = mmTpl === SEEDANCE_REF_TEMPLATE || mmTpl === SEEDANCE_FRAMES_TEMPLATE;
  const mmKind =
    mmTpl === MM_T2V_TEMPLATE ? "MiniMax Text2Video"
    : mmTpl === MM_I2V_TEMPLATE ? "MiniMax Image2Video"
    : mmTpl === KLING_REF_TEMPLATE ? "Kling 4.0 reference-to-video"
    : mmTpl === KLING_KEY_TEMPLATE ? "Kling 4.0 keyframe-to-video"
    : mmTpl === SEEDANCE_REF_TEMPLATE ? "Seedance 2.5 reference"
    : mmTpl === SEEDANCE_FRAMES_TEMPLATE ? "Seedance 2.5 first/last-frame"
    : "MiniMax Ref2Video";
  for (const h of promptHosts) {
    h.mmTemplate.classList.toggle("hidden", !mmTpl);
    h.mmTemplate.textContent =
      kling ? "＋ Kling template"
      : seedance ? "＋ Seedance template"
      : "＋ MiniMax template";
    h.mmTemplate.title = `Insert a blank ${mmKind} prompt at the cursor (Ctrl+Z takes it out)`;
    for (const [tab, btn] of Object.entries(h.tabs)) {
      btn.classList.toggle("active", tab === promptTab);
      btn.setAttribute("aria-selected", String(tab === promptTab));
    }
    h.tabs.saved.textContent = label;
    h.tabs.wildcards.textContent = `Wildcards${wildcards.length ? ` (${wildcards.length})` : ""}`;
    h.tabs.variables.textContent = `Variables${nVars ? ` (${nVars})` : ""}`;
    h.textarea.classList.toggle("hidden", promptTab !== "prompt");
  }
  const host = activePromptHost();
  if (host && savedPanel.parentElement !== host.field)
    host.field.appendChild(savedPanel);
  if (host && wildcardsPanel.parentElement !== host.field)
    host.field.appendChild(wildcardsPanel);
  savedPanel.classList.toggle("hidden", promptTab !== "saved" || !host);
  if (host && variablesPanel.parentElement !== host.field)
    host.field.appendChild(variablesPanel);
  wildcardsPanel.classList.toggle("hidden", promptTab !== "wildcards" || !host);
  variablesPanel.classList.toggle("hidden", promptTab !== "variables" || !host);
  // The quick Generate goes last, under whichever tab is showing.
  if (host && host.field.lastElementChild !== quickGenerate)
    host.field.appendChild(quickGenerate);
  quickGenerate.classList.toggle("hidden", !host);
  quickGenerate.sync();
  syncGenerateLabel();
}

installPromptTools({
  field: document.getElementById("promptField"),
  head: document.querySelector("#promptField .field-head"),
  textarea: promptEl,
  labelEl: document.getElementById("promptLabel"),
  keep: [promptCapHint],
});

loadWildcards();
loadVariables();

async function loadSavedPrompts() {
  const seq = ++savedPromptsSeq;
  const projectId = activeProjectId;
  try {
    const res = await fetch(
      `/api/prompts?projectId=${encodeURIComponent(projectId)}`,
    );
    const data = await res.json();
    if (!res.ok) throw new Error(data.msg || "Failed to load saved prompts");
    if (seq !== savedPromptsSeq) return;
    savedPrompts = data.data || [];
  } catch (err) {
    console.error("Failed to load saved prompts:", err);
    if (seq !== savedPromptsSeq) return;
    savedPrompts = [];
  }
  // Other projects' lists may have changed too (a move/copy lands there).
  projectPromptsCache.clear();
  projectPromptsCache.set(projectId, Promise.resolve(savedPrompts));
  renderSavedPrompts();
  refreshHistoryPromptLinks();
}

// Saved prompts of any project (History can show other projects' cards), fetched once
// and cached until the next loadSavedPrompts.
const projectPromptsCache = new Map(); // projectId → Promise<prompt[]>
function getProjectPrompts(projectId) {
  if (!projectPromptsCache.has(projectId)) {
    projectPromptsCache.set(
      projectId,
      fetch(`/api/prompts?projectId=${encodeURIComponent(projectId)}`)
        .then((r) => r.json())
        .then((d) => d.data || [])
        .catch(() => []),
    );
  }
  return projectPromptsCache.get(projectId);
}

// --- History ↔ saved prompt ---
// A History card's 📌 dropdown links its output to one of its project's saved prompts
// (the output becomes that prompt card's thumbnail). One card per prompt: linking a new
// take replaces the prompt's old one, which is why every dropdown refreshes after a change.
// `onLinked(prompt|null)` runs after every refresh, so the card can show or hide what
// depends on the link (Edit prompt, and what Re-import uses).
function makeHistoryPromptLink(entry, onLinked = () => {}) {
  const projectId = entry.projectId || "default";
  const sel = document.createElement("select");
  sel.className = "hist-project hist-prompt-link";
  sel.appendChild(new Option("📌 Saved prompt…", ""));
  sel.disabled = true;
  sel.refill = async () => {
    const list = await getProjectPrompts(projectId);
    const linked = list.find((p) => p.historyId === entry.id);
    sel.innerHTML = "";
    const first = new Option(
      linked ? "✕ Unlink saved prompt"
      : list.length ? "📌 Link to saved prompt…"
      : "📌 No saved prompts",
      "",
    );
    sel.appendChild(first);
    for (const p of list) sel.appendChild(new Option(`📌 ${p.title}`, p.id));
    sel.value = linked?.id || "";
    sel.disabled = !list.length;
    sel.classList.toggle("linked", !!linked);
    sel.title =
      linked ?
        `Linked to saved prompt "${linked.title}" — this output is its thumbnail`
      : "Link this output to a saved prompt — it becomes that prompt card's thumbnail";
    onLinked(linked || null);
  };
  sel.addEventListener("change", async () => {
    sel.disabled = true;
    try {
      await promptsApi("/api/prompts/link", "POST", {
        projectId,
        historyId: entry.id,
        promptId: sel.value || null,
      });
      // A global prompt lives in another project's list, so any cached list may be stale.
      projectPromptsCache.clear();
      await loadSavedPrompts(); // refreshes the dropdowns too
    } catch (err) {
      alert(err.message || String(err));
      sel.refill();
    }
  });
  sel.refill();
  return sel;
}

function refreshHistoryPromptLinks() {
  historyEl.querySelectorAll(".hist-prompt-link").forEach((s) => s.refill?.());
}

// JSON request helper for the prompts API: throws the server's message on failure.
async function promptsApi(url, method, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.msg || `Request failed (${res.status})`);
  return data.data;
}

// The duration the form would generate: the kie.ai field, or a ComfyUI workflow's
// duration/seconds control. Null when the model has none (e.g. Seedream images).
function currentDuration() {
  if (isComfy()) {
    const f = comfyFields.find(
      (c) =>
        /duration|seconds/i.test(c.name || "") && typeof c.peek === "function",
    );
    const v = f ? Number(f.peek()) : NaN;
    return Number.isFinite(v) && v > 0 ? v : null;
  }
  if (document.getElementById("durationField").classList.contains("hidden"))
    return null;
  const v = Number(document.getElementById("duration").value);
  return Number.isFinite(v) && v > 0 ? v : null;
}

function setCurrentDuration(seconds) {
  if (!(seconds > 0)) return;
  if (isComfy()) {
    comfyFields
      .find(
        (c) =>
          /duration|seconds/i.test(c.name || "") && typeof c.set === "function",
      )
      ?.set(seconds);
    return;
  }
  const el = document.getElementById("duration");
  el.value = Math.min(
    Math.max(seconds, Number(el.min) || 1),
    Number(el.max) || seconds,
  );
  updateEstimate();
}

// What Save would store, read from the form on screen.
function currentPromptDraft() {
  const snap = snapshotCarry();
  // (A saved prompt keeps gallery files only — not History outputs used in place.)
  const refs = CARRY_KINDS.flatMap((kind) =>
    (snap.media[kind] || []).filter((m) => m.id).map((m) => ({
      id: m.id,
      kind,
      name: m.name,
      tail: m.tail || 0,
    })),
  );
  return {
    prompt: String(snap.prompt ?? ""),
    refs,
    duration: currentDuration(),
    urlOnly: snap.urlOnly,
  };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function refSummary(refs) {
  const counts = { image: 0, video: 0, audio: 0 };
  for (const r of refs) counts[r.kind] = (counts[r.kind] || 0) + 1;
  const parts = [];
  if (counts.image) parts.push(plural(counts.image, "image"));
  if (counts.video) parts.push(plural(counts.video, "video"));
  if (counts.audio) parts.push(`${counts.audio} audio`);
  return parts.join(", ");
}

// --- save dialog ---
const savePromptModal = document.getElementById("savePromptModal");
const savePromptTitle = document.getElementById("savePromptTitle");
const savePromptSummary = document.getElementById("savePromptSummary");
const savePromptWarn = document.getElementById("savePromptWarn");
const savePromptConfirm = document.getElementById("savePromptConfirm");
const savePromptFormat = document.getElementById("savePromptFormat");
let pendingSave = null;

function openSavePrompt() {
  const draft = currentPromptDraft();
  if (!draft.prompt.trim() && !draft.refs.length) {
    setError("Nothing to save yet — write a prompt first.");
    return;
  }
  pendingSave = draft;
  // Text already laid out in MiniMax's sections is offered as a MiniMax prompt.
  savePromptFormat.value =
    /^(subject_definitions|detailed_description):/m.test(draft.prompt) ?
      "minimax"
    : /^integrated_multimodal_description:/m.test(draft.prompt) ? "minimax_t2v"
    : "default";
  const firstLine = draft.prompt.trim().split(/\n/)[0].replace(/\s+/g, " ");
  savePromptTitle.value =
    firstLine.length > 60 ? `${firstLine.slice(0, 57).trimEnd()}…` : firstLine;
  const bits = [
    `${draft.prompt.length.toLocaleString()} characters`,
    refSummary(draft.refs) || "no references",
    draft.duration ? `${draft.duration}s` : null,
  ].filter(Boolean);
  savePromptSummary.textContent = `${projectName(activeProjectId)} · ${bits.join(" · ")}`;
  savePromptWarn.textContent =
    draft.urlOnly ?
      `${plural(draft.urlOnly, "URL reference")} can't be saved (only files saved in the gallery can).`
    : "";
  savePromptWarn.classList.toggle("hidden", !draft.urlOnly);
  show(savePromptModal);
  savePromptTitle.focus();
  savePromptTitle.select();
}

function closeSavePrompt() {
  pendingSave = null;
  hide(savePromptModal);
}

async function confirmSavePrompt() {
  if (!pendingSave) return;
  const title = savePromptTitle.value.trim();
  if (!title) {
    savePromptTitle.focus();
    return;
  }
  savePromptConfirm.disabled = true;
  try {
    const { prompt, refs, duration } = pendingSave;
    const body = {
      projectId: activeProjectId,
      title,
      prompt,
      refs,
      duration,
      type: "default",
    };
    if (savePromptFormat.value === "minimax") {
      // Split the text into MiniMax's fields; subject lines for references that already
      // have a gallery definition aren't copied (that definition is used instead).
      const byId = new Map(galleryItems.map((g) => [g.id, g]));
      const withSubjects = refs.map((r) => ({
        ...r,
        key: byId.get(r.id)?.key || "",
        definition: byId.get(r.id)?.definition || "",
      }));
      Object.assign(body, {
        type: "minimax",
        prompt: "",
        minimax: parseMinimax(prompt, withSubjects),
      });
    } else if (savePromptFormat.value === "minimax_t2v") {
      Object.assign(body, {
        type: "minimax_t2v",
        prompt: "",
        refs: [],
        minimax: parseMinimax(prompt),
      });
    }
    await promptsApi("/api/prompts", "POST", body);
    closeSavePrompt();
    await loadSavedPrompts();
    flashSaveButton();
  } catch (err) {
    alert(err.message || String(err));
  } finally {
    savePromptConfirm.disabled = false;
  }
}

function flashSaveButton() {
  const btn = activePromptHost()?.field.querySelector(".save-prompt-btn");
  if (!btn) return;
  btn.textContent = "✓ Saved";
  setTimeout(() => {
    btn.textContent = "💾 Save prompt";
  }, 1500);
}

savePromptConfirm.addEventListener("click", confirmSavePrompt);
document
  .getElementById("savePromptCancel")
  .addEventListener("click", closeSavePrompt);
savePromptModal.addEventListener("click", (e) => {
  if (e.target === savePromptModal) closeSavePrompt();
});
savePromptModal.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    confirmSavePrompt();
  }
  if (e.key === "Escape") closeSavePrompt();
});

// --- import ---
// Replace the form's prompt, reference media and duration with a saved prompt's.
// Put a saved prompt's references into the form's reference fields, in its order —
// replacing what's there (every kind is listed, empty ones too). `promptText`, when
// given, goes into the prompt field as well. Returns notes on anything that couldn't
// be placed (files gone from the gallery, or more files than the workflow has slots).
function loadSavedPromptMedia(p, promptText = null) {
  const media = { image: [], video: [], audio: [] };
  for (const r of p.refs || []) {
    if (!r.missing)
      media[r.kind]?.push({
        id: r.id,
        url: r.url,
        name: r.name,
        tail: r.tail || 0,
      });
  }
  applyCarry({ prompt: promptText, media, urlOnly: 0 });

  const notes = [];
  const missing = (p.refs || []).filter((r) => r.missing).length;
  if (missing)
    notes.push(
      `${plural(missing, "reference")} no longer in the gallery and ${missing === 1 ? "was" : "were"} skipped.`,
    );
  if (isComfy()) {
    for (const kind of CARRY_KINDS) {
      const room = comfyFields
        .filter((f) => f.mediaKind === kind && typeof f.setMedia === "function")
        .reduce((n, f) => n + (f.capacity || 1), 0);
      if (media[kind].length > room) {
        notes.push(
          `This workflow takes ${room} ${kind} reference${room === 1 ? "" : "s"}; ${media[kind].length - room} didn't fit.`,
        );
      }
    }
  }
  return notes;
}

// A MiniMax prompt's text numbers its <Picture N> labels from its own reference list,
// so generating from one sends those files, in that order: they're loaded into the
// form's reference fields first. A Default prompt with references of its own sends
// them the same way (its <Picture N> tags point at them too); one with none stays
// text-only and leaves the form's references alone. T2V takes no references.
function savedPromptSendsRefs(p) {
  if (!p || p.type === "minimax_t2v") return false;
  return p.type === "minimax" || (p.refs || []).length > 0;
}
function loadRunMedia(p) {
  return savedPromptSendsRefs(p) ? loadSavedPromptMedia(p) : [];
}
// One run of a plan (see savedRunPlan).
function loadPlanRunMedia(run) {
  return loadRunMedia(run.prompt);
}

// `confirmReplace: false` skips the unsaved-prompt check (a History Re-import, which
// has already replaced the form).
async function importSavedPrompt(p, { confirmReplace = true } = {}) {
  const draft = currentPromptDraft();
  const text = exportSavedPromptText(p);
  const unsaved =
    draft.prompt.trim() &&
    draft.prompt !== text &&
    !savedPrompts.some((s) => exportSavedPromptText(s) === draft.prompt);
  if (
    confirmReplace &&
    unsaved &&
    !confirm(
      `Import "${p.title}"?\n\nThis replaces the prompt you have now (it isn't saved).`,
    )
  )
    return;
  hide(errorEl);
  disarmContinuation(); // the form no longer holds what the armed run was built from
  if (isComfy()) await comfyRenderPromise; // controls must exist before they're filled

  const notes = loadSavedPromptMedia(p, text);
  setCurrentDuration(Number(p.duration));
  if (notes.length) setError(notes.join("\n"));
  setPromptTab("prompt");
  activePromptHost()?.field.scrollIntoView({
    behavior: "smooth",
    block: "start",
  });
}

// --- cards ---
// Cards are compact and never expand; clicking one opens the edit modal.
function renderSavedPrompts() {
  syncPromptTabs(); // the tab's count
  const q = savedPromptsFilter;
  const shown =
    q ?
      savedPrompts.filter((p) =>
        `${p.title}\n${exportSavedPromptText(p)}`.toLowerCase().includes(q),
      )
    : savedPrompts;
  savedFilterEl.classList.toggle("hidden", savedPrompts.length < 2 && !q);
  savedEmptyEl.textContent =
    savedPrompts.length ?
      "No saved prompts match."
    : `No saved prompts in ${projectName(activeProjectId)} yet — write one and click 💾 Save prompt.`;
  savedEmptyEl.classList.toggle("hidden", shown.length > 0);
  savedListEl.innerHTML = "";
  for (const p of shown) savedListEl.appendChild(makeSavedPromptCard(p));
  const active = activeSavedPrompt();
  savedRunNoteEl.classList.toggle("on", !!active);
  savedRunNoteEl.textContent =
    !savedPrompts.length ? ""
    : active ?
      `▶ Generate uses “${active.title}” (${savedPromptSendsRefs(active) ? "its prompt and its references, in order" : "its prompt text only"}) while this tab is open, and links the new History card to it.`
    : "Press ▶ on a card to generate from it while this tab is open. Otherwise Generate uses the Prompt tab's text.";
  savedRunNoteEl.classList.toggle("hidden", !savedPrompts.length);
  syncWildcardSource();
  syncGenerateLabel();
}

// Say on the Generate button when a saved prompt will be used.
function syncGenerateLabel() {
  const plan = savedRunPlan();
  submitBtn.classList.toggle("from-saved", !!plan);
  submitBtn.title =
    !plan ? "" : `Generate from the saved prompt “${plan[0].prompt.title}”`;
  updateEstimate();
}

// --- manual order ---
// The list is ordered by weight, Drupal-style: lighter on top, heavier sinks. Drag a
// card onto another to put it there, or use its ▲ ▼ buttons (or Alt+↑/↓ on a focused
// card); like Drupal's tabledrag, that renumbers the weights 0, 1, 2… in the new order.
// It's shown at once and saved in the background.
const SP_REORDER_TYPE = "application/x-genie-saved-prompt";

async function moveSavedPrompt(id, toIndex) {
  const from = savedPrompts.findIndex((p) => p.id === id);
  if (from < 0 || isForeignPrompt(savedPrompts[from])) return;
  toIndex = Math.max(0, Math.min(ownSavedCount() - 1, toIndex));
  if (from === toIndex) return;
  const [moved] = savedPrompts.splice(from, 1);
  savedPrompts.splice(toIndex, 0, moved);
  await saveSavedOrder(`[data-id="${CSS.escape(id)}"]`);
}

// The list's current order as the weights 0, 1, 2…, drawn at once and saved in the
// background. `focus`: a selector to focus afterwards.
async function saveSavedOrder(focus = null) {
  const own = savedPrompts.filter((p) => !isForeignPrompt(p));
  own.forEach((p, i) => {
    p.weight = i;
  });
  renderSavedPrompts();
  if (focus) savedListEl.querySelector(focus)?.focus();
  try {
    await promptsApi("/api/prompts/reorder", "POST", {
      projectId: activeProjectId,
      ids: own.map((p) => p.id),
    });
  } catch (err) {
    alert(`Couldn't save the new order: ${err.message || err}`);
    loadSavedPrompts(); // back to what the server has
  }
}

function wireCardReorder(card, p) {
  card.draggable = true;
  card.addEventListener("keydown", (e) => {
    if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    stepSavedCard(p, e.key === "ArrowUp" ? -1 : 1);
  });
  card.addEventListener("dragstart", (e) => {
    e.dataTransfer.setData(SP_REORDER_TYPE, p.id);
    e.dataTransfer.effectAllowed = "move";
    card.classList.add("dragging");
  });
  card.addEventListener("dragend", () => {
    card.classList.remove("dragging");
    savedListEl
      .querySelectorAll(".drop-before, .drop-after")
      .forEach((c) => c.classList.remove("drop-before", "drop-after"));
  });
  // Dropping on the top half of a card puts the dragged one above it, bottom half below.
  const lowerHalf = (e) => {
    const r = card.getBoundingClientRect();
    return e.clientY > r.top + r.height / 2;
  };
  card.addEventListener("dragover", (e) => {
    if (![...e.dataTransfer.types].includes(SP_REORDER_TYPE)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const after = lowerHalf(e);
    card.classList.toggle("drop-after", after);
    card.classList.toggle("drop-before", !after);
  });
  card.addEventListener("dragleave", () =>
    card.classList.remove("drop-before", "drop-after"),
  );
  card.addEventListener("drop", (e) => {
    if (![...e.dataTransfer.types].includes(SP_REORDER_TYPE)) return;
    e.preventDefault();
    card.classList.remove("drop-before", "drop-after");
    const id = e.dataTransfer.getData(SP_REORDER_TYPE);
    if (id === p.id || isForeignPrompt(p)) return;
    const from = savedPrompts.findIndex((x) => x.id === id);
    let to =
      savedPrompts.findIndex((x) => x.id === p.id) + (lowerHalf(e) ? 1 : 0);
    if (from < to) to--; // removing the dragged card first shifts everything after it up
    moveSavedPrompt(id, to);
  });
}

// ▲ ▼ / Alt+↑↓ on a card: one place up or down.
function stepSavedCard(p, delta) {
  const j = savedPrompts.indexOf(p) + delta;
  if (j < 0 || j >= ownSavedCount()) return;
  moveSavedPrompt(p.id, j);
}

// ▲ ▼ for a card.
function makeCardMoveButtons(p) {
  const wrap = document.createElement("span");
  wrap.className = "sp-move";
  const i = savedPrompts.indexOf(p);
  const n = ownSavedCount();
  for (const [text, delta, title] of [
    ["▲", -1, "Move up (Alt+↑)"],
    ["▼", 1, "Move down (Alt+↓)"],
  ]) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "link-btn";
    b.textContent = text;
    b.title = title;
    b.disabled = i + delta < 0 || i + delta >= n;
    b.addEventListener("click", (e) => {
      e.stopPropagation(); // not a click on the card (which opens the editor)
      stepSavedCard(p, delta);
    });
    wrap.appendChild(b);
  }
  return wrap;
}

function makeSavedPromptCard(p) {
  const refs = p.refs || [];
  const card = document.createElement("div");
  card.className = "sp-card";
  card.dataset.id = p.id;
  card.tabIndex = 0;
  card.setAttribute("role", "button");
  card.title = "Click to view, edit or import";
  card.addEventListener("click", () => openPromptEditor(p));
  card.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openPromptEditor(p);
    }
  });

  const head = document.createElement("div");
  head.className = "sp-head";
  const title = document.createElement("span");
  title.className = "sp-title";
  title.textContent = p.title;
  const meta = document.createElement("span");
  meta.className = "sp-meta";
  const foreign = isForeignPrompt(p);
  meta.textContent = [
    foreign ? `from ${p.projectName || projectName(p.projectId)}` : null,
    p.duration ? `${p.duration}s` : null,
    refSummary(refs) || null,
    foreign ? null : `weight ${p.weight ?? 0}`,
    new Date(p.updatedAt || p.createdAt).toLocaleDateString(),
  ]
    .filter(Boolean)
    .join(" · ");
  // ▶ makes this the prompt Generate uses (while this tab is open); again to stop.
  const isActive = activeSavedPrompt()?.id === p.id;
  card.classList.toggle("run-active", isActive);
  const use = document.createElement("button");
  use.type = "button";
  use.className = "sp-use" + (isActive ? " on" : "");
  use.textContent = isActive ? "▶ Active" : "▶";
  use.title =
    isActive ?
      "Generate uses this prompt while the Saved Prompts tab is open — click to stop"
    : "Use this prompt for Generate (while the Saved Prompts tab is open)";
  use.addEventListener("click", (e) => {
    e.stopPropagation(); // not a click on the card (which opens the editor)
    setActiveSavedPrompt(isActive ? null : p.id);
  });
  // ⧉ copies the prompt as Generate would send it — compiled, $variables filled in
  // and each %wildcard% picked afresh — for pasting somewhere else.
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "sp-use sp-copy";
  copy.textContent = "⧉ Copy";
  copy.title =
    "Copy this prompt to the clipboard as Generate would send it: wildcards picked (new ones every time) and variables filled in";
  copy.addEventListener("click", async (e) => {
    e.stopPropagation();
    let done = "Copy failed";
    try {
      const text = resolveWildcards(exportSavedPromptText(p)).trim();
      hide(errorEl);
      if (await copyText(text)) done = "Copied!";
    } catch (err) {
      setError(err.message || String(err)); // e.g. an unknown %wildcard%
    }
    copy.textContent = done;
    setTimeout(() => (copy.textContent = "⧉ Copy"), 1200);
  });
  head.prepend(use, copy);
  if (isMmType(p.type)) {
    const badge = document.createElement("span");
    badge.className = "sp-type";
    badge.textContent = p.type === "minimax_t2v" ? "MiniMax T2V" : "MiniMax";
    badge.title =
      p.type === "minimax_t2v" ?
        "MiniMax H3 text-to-video format — compiled into its three fields when used"
      : "MiniMax H3 format — compiled into its six sections when used";
    title.prepend(badge);
  }
  if (p.global) {
    const badge = document.createElement("span");
    badge.className = "sp-type sp-global";
    badge.textContent = "🌐 Global";
    badge.title =
      foreign ?
        `Global prompt from ${p.projectName || projectName(p.projectId)} — listed in every project; edits change it everywhere`
      : "Global — listed in every project";
    title.prepend(badge);
  }
  head.append(title, meta);
  if (!savedPromptsFilter && !foreign) {
    // Manual order (off while filtering, when neighbours on screen aren't real neighbours).
    wireCardReorder(card, p);
    head.appendChild(makeCardMoveButtons(p));
  }
  const snippet = document.createElement("div");
  snippet.className = "sp-snippet";
  snippet.textContent = savedPromptSnippet(p) || "(no prompt text)";
  // Text and reference thumbnails; the linked History output (if any) sits to the left.
  const main = document.createElement("div");
  main.className = "sp-card-main";
  main.append(head, snippet);
  if (refs.length) {
    const mini = document.createElement("div");
    mini.className = "sp-mini";
    for (const r of refs.slice(0, 8))
      mini.appendChild(makeRefPreview(r, "sp-mini-thumb"));
    if (refs.length > 8) {
      const more = document.createElement("span");
      more.className = "sp-mini-more";
      more.textContent = `+${refs.length - 8}`;
      mini.appendChild(more);
    }
    main.appendChild(mini);
  }
  if (p.output?.pending) {
    card.classList.add("has-output");
    const ph = document.createElement("div");
    ph.className = "sp-output sp-output-pending";
    ph.textContent = "⏳";
    ph.title = "The linked run is still generating";
    card.appendChild(ph);
  } else if (p.output && !p.output.missing) {
    card.classList.add("has-output");
    card.appendChild(makeOutputPreview(p.output, "sp-output"));
  }
  card.appendChild(main);
  return card;
}

// The linked History output as a still (a video shows its first frame, and plays with
// sound while hovered).
function makeOutputPreview(out, className) {
  const box = document.createElement("div");
  box.className = className;
  box.title = "Output from the linked History card";
  if (out.kind === "image") {
    const im = document.createElement("img");
    im.src = out.url;
    im.loading = "lazy";
    box.appendChild(im);
  } else {
    const v = document.createElement("video");
    v.src = out.url;
    v.muted = true;
    v.loop = true;
    v.playsInline = true;
    v.preload = "metadata";
    // Browsers block sound until the page has had a click; until then, play muted.
    box.addEventListener("mouseenter", () => {
      v.muted = false;
      v.play().catch(() => {
        v.muted = true;
        v.play().catch(() => {});
      });
    });
    box.addEventListener("mouseleave", () => {
      v.pause();
      v.currentTime = 0;
    });
    box.appendChild(v);
  }
  return box;
}

// A card's one- or two-line teaser: the text, or a MiniMax prompt's opening and first shot.
function savedPromptSnippet(p) {
  if (!isMmType(p.type)) return p.prompt || "";
  const mm = p.minimax || {};
  const shots = mm.shots || [];
  return [
    mm.style,
    shots[0]?.text,
    shots.length > 1 ?
      `(+${shots.length - 1} cut${shots.length > 2 ? "s" : ""})`
    : "",
  ]
    .filter((x) => String(x || "").trim())
    .join(" ");
}

// A small preview of a saved reference (or a "missing" placeholder if its gallery
// file was deleted).
function makeRefPreview(r, className) {
  const box = document.createElement("div");
  box.className = `${className}${r.missing ? " missing" : ""}`;
  box.title =
    r.missing ? `${r.name || "file"} — no longer in the gallery` : r.name || "";
  if (r.missing) box.textContent = "?";
  else
    box.appendChild(makeThumbContent(r.kind, { thumb: r.url, name: r.name }));
  return box;
}

// --- edit modal ---
// Title, prompt text, duration, weight, the reference list and each reference's key +
// definition are edited here and written back together by Save changes. The key and
// definition belong to the gallery file (every prompt using it shares them), so Save
// writes those to the gallery; the rest goes to the saved prompt.
const promptEditModal = document.getElementById("promptEditModal");
const peTitle = document.getElementById("peTitle");
const pePrompt = document.getElementById("pePrompt");
const peDuration = document.getElementById("peDuration");
const peWeight = document.getElementById("peWeight");
const peGlobal = document.getElementById("peGlobal");
const peRefs = document.getElementById("peRefs");
const peRefsEmpty = document.getElementById("peRefsEmpty");
const peMeta = document.getElementById("peMeta");
const peActions = document.getElementById("peActions");
const peSave = document.getElementById("peSave");
const pePicker = document.getElementById("pePicker");
const peOutput = document.getElementById("peOutput");
const pePickerGrid = document.getElementById("pePickerGrid");
const pePickerEmpty = document.getElementById("pePickerEmpty");
const pePickerFile = document.getElementById("pePickerFile");
// editing: { p, projectId, refs, subjects, historyId }
//   historyId — the linked History entry (Unlink clears it; Save writes it)
//   refs     — the working reference list (the picker adds, × removes)
//   subjects — gallery id → { key, definition, origKey, origDefinition }, the working
//              copy of each referenced file's key + definition
let editing = null;
let pickerKind = "all";

const subjectOf = (r) => {
  let s = editing.subjects.get(r.id);
  if (!s) {
    s = {
      key: r.key || "",
      definition: r.definition || "",
      origKey: r.key || "",
      origDefinition: r.definition || "",
    };
    editing.subjects.set(r.id, s);
  }
  return s;
};
const subjectChanged = (s) =>
  s.key !== s.origKey || s.definition !== s.origDefinition;

// `projectId`: the project the prompt belongs to — the active one from the Saved
// Prompts tab, or a History card's (which may be another project's). A listed prompt
// names its own (a global one's home project), which wins.
function openPromptEditor(p, projectId = activeProjectId) {
  editing = {
    p,
    projectId: p.projectId || projectId,
    type: p.type || "default",
    mm: normalizeMinimax(structuredClone(p.minimax || null)), // the MiniMax fields being edited
    refs: (p.refs || []).map((r) => ({ ...r })),
    subjects: new Map(),
    historyId: p.historyId || null,
  };
  scenePickerOpen = false;
  peTitle.value = p.title;
  pePrompt.value = p.prompt || "";
  peDuration.value = p.duration || "";
  peWeight.value = p.weight ?? 0;
  peGlobal.checked = !!p.global;
  peMeta.textContent =
    (isForeignPrompt(p) ?
      `Global prompt from ${p.projectName || projectName(p.projectId)} · `
    : "") +
    `Saved ${new Date(p.createdAt).toLocaleString()}` +
    (p.updatedAt && p.updatedAt !== p.createdAt ?
      ` · edited ${new Date(p.updatedAt).toLocaleString()}`
    : "");
  pePicker.open = false;
  renderEditorOutput();
  renderEditorBody();
  show(promptEditModal);
  promptEditModal.querySelector(".modal-box").scrollTop = 0;
  peTitle.focus();
}

// Show the edit form for the prompt's format (plain textarea, or the MiniMax sections).
function renderEditorBody() {
  const mm = isMmType(editing.type);
  document.getElementById("peDefault").classList.toggle("hidden", mm);
  peMinimax.classList.toggle("hidden", !mm);
  // A MiniMax prompt's length comes from its shots (see minimaxDuration).
  document.getElementById("peDurationField").classList.toggle("hidden", mm);
  // Text-to-video takes no references, so the reference list and picker are hidden.
  document
    .getElementById("peRefsHome")
    .classList.toggle("hidden", editing.type === "minimax_t2v");
  const badge = document.getElementById("peType");
  badge.textContent = MM_TYPE_LABEL[editing.type] || "Default";
  badge.classList.toggle("mm", mm);
  // The reference list lives in its home spot unless the MiniMax ref form takes it —
  // moved back before that form is rebuilt, so clearing the form never drops it.
  if (editing.type !== "minimax")
    document.getElementById("peRefsHome").appendChild(peRefsBlock);
  if (mm) renderMinimaxForm();
  else peMinimax.innerHTML = "";
  renderEditorRefs(); // reference labels follow the format (<Picture 1> vs Image 1)
  renderEditorActions();
}

// The modal's values, shaped like a saved prompt.
function editorValues() {
  const d = Number(peDuration.value);
  const w = Number(peWeight.value);
  return {
    title: peTitle.value.trim(),
    type: editing.type,
    // Left out for MiniMax: the server clears the old text when it stores the type, so a
    // server that doesn't know the format yet keeps the text rather than blanking it.
    prompt: isMmType(editing.type) ? undefined : pePrompt.value,
    minimax: isMmType(editing.type) ? editing.mm : null,
    duration:
      isMmType(editing.type) ? minimaxDuration(editing.mm, editing.p.duration)
      : Number.isFinite(d) && d > 0 ? d
      : null,
    weight:
      peWeight.value.trim() !== "" && Number.isFinite(w) ? Math.round(w) : 0,
    global: peGlobal.checked,
    historyId: editing.historyId,
    refs: editorLiveRefs(), // with unsaved key/definition edits, for Import's compile
  };
}

function editorDirty() {
  if (!editing) return false;
  const v = editorValues();
  const p = editing.p;
  return (
    v.title !== p.title ||
    v.type !== (p.type || "default") ||
    (isMmType(v.type) ?
      JSON.stringify(v.minimax) !==
      JSON.stringify(p.minimax ? normalizeMinimax(p.minimax) : null)
    : v.prompt !== (p.prompt || "")) ||
    // (a MiniMax prompt's duration follows its shots, which are compared above)
    (!isMmType(v.type) && v.duration !== (p.duration || null)) ||
    v.weight !== (p.weight ?? 0) ||
    v.global !== !!p.global ||
    v.historyId !== (p.historyId || null) ||
    v.refs.map((r) => r.id).join() !== (p.refs || []).map((r) => r.id).join() ||
    [...editing.subjects.values()].some(subjectChanged)
  );
}

function closePromptEditor({ force = false } = {}) {
  if (!editing) return;
  if (
    !force &&
    editorDirty() &&
    !confirm("Discard your changes to this saved prompt?")
  )
    return;
  editing = null;
  hide(promptEditModal);
}

async function saveEditor() {
  const v = editorValues();
  if (!v.title) {
    peTitle.focus();
    throw new Error("The title can't be empty.");
  }
  // Key + definition edits for files still in the list go to the gallery first, so
  // the prompt reloads with them.
  const inList = new Set(v.refs.map((r) => r.id));
  let galleryChanged = false;
  for (const [id, s] of editing.subjects) {
    if (!inList.has(id) || !subjectChanged(s)) continue;
    const g = await promptsApi(`/api/images/${encodeURIComponent(id)}`, "PUT", {
      key: s.key,
      definition: s.definition,
    });
    Object.assign(s, { key: g.key || "", definition: g.definition || "" });
    Object.assign(s, { origKey: s.key, origDefinition: s.definition });
    galleryChanged = true;
  }
  const saved = await promptsApi(
    `/api/prompts/${encodeURIComponent(editing.p.id)}`,
    "PUT",
    {
      projectId: editing.projectId,
      ...v,
      refs: v.refs.map(({ id, kind, name, tail }) => ({
        id,
        kind,
        name,
        tail,
      })),
    },
  );
  editing.p = saved;
  editing.mm = normalizeMinimax(structuredClone(saved.minimax || null)); // as the server normalized it
  if (galleryChanged) loadGallery();
  await loadSavedPrompts();
  return saved;
}

// The linked History output: a preview (click for full size) and Unlink, or a hint on
// how to link one.
function renderEditorOutput() {
  peOutput.innerHTML = "";
  const out =
    editing.historyId && editing.historyId === editing.p.historyId ?
      editing.p.output
    : null;
  if (out && !out.missing) {
    const prev = makeOutputPreview(out, "pe-output-thumb");
    prev.title = "Open full size";
    prev.addEventListener("click", () =>
      openLightbox(out.kind, out.url, editing.p.title),
    );
    const unlink = document.createElement("button");
    unlink.type = "button";
    unlink.className = "link-btn";
    unlink.textContent = "✕ Unlink";
    unlink.title =
      "Stop using this History output as the card's thumbnail (on Save)";
    unlink.addEventListener("click", () => {
      editing.historyId = null;
      renderEditorOutput();
    });
    peOutput.append(prev, unlink);
    return;
  }
  const hint = document.createElement("span");
  hint.className = "hint";
  hint.textContent =
    editing.p.output?.pending && editing.historyId === editing.p.historyId ?
      "⏳ The linked run is still generating."
    : editing.historyId ?
      "The linked History card is gone (deleted, or its output is missing). Save to clear the link."
    : editing.p.historyId ? "Unlinked — Save to confirm."
    : "None — use the 📌 dropdown on a History card to link its output here.";
  peOutput.appendChild(hint);
  if (editing.historyId) {
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "link-btn";
    clear.textContent = "✕ Clear link";
    clear.addEventListener("click", () => {
      editing.historyId = null;
      renderEditorOutput();
    });
    peOutput.appendChild(clear);
  }
}

function renderEditorRefs() {
  peRefs.innerHTML = "";
  const seen = { image: 0, video: 0, audio: 0 };
  for (const r of editing.refs) {
    const n = ++seen[r.kind];
    const label =
      editing.type === "minimax" ?
        `<${MM_REF_LABEL[r.kind] || "Picture"} ${n}>`
      : `${KIND_LABEL[r.kind] || "Image"} ${n}`;
    peRefs.appendChild(makeRefTile(r, label));
  }
  peRefsEmpty.classList.toggle("hidden", editing.refs.length > 0);
  if (pePicker.open) renderEditorPicker(); // keep its "added" marks in step
  refreshMinimaxDerived(); // subjects come from the references
}

// A reference in the editor: preview, label and file name, × to drop it from this
// prompt (the file stays in the gallery), and the file's key + definition.
function makeRefTile(r, label) {
  const tile = document.createElement("div");
  tile.className = "sp-ref";
  const prev = makeRefPreview(
    r,
    `thumb sp-ref-thumb${r.kind === "audio" ? " audio-thumb" : ""}`,
  );
  if (!r.missing && r.url)
    prev.appendChild(makeZoomButton(r.kind, r.url, r.name));
  tile.appendChild(prev);

  const info = document.createElement("div");
  info.className = "sp-ref-info";
  const top = document.createElement("div");
  top.className = "sp-ref-top";
  const lab = document.createElement("span");
  lab.className = "sp-ref-label";
  lab.textContent = label;
  const rm = document.createElement("button");
  rm.type = "button";
  rm.className = "link-btn sp-ref-remove";
  rm.textContent = "×";
  rm.title = "Remove from this prompt (the file stays in the gallery)";
  rm.addEventListener("click", () => {
    editing.refs = editing.refs.filter((x) => x !== r);
    renderEditorRefs();
  });
  top.append(lab, rm);
  info.appendChild(top);
  const name = document.createElement("div");
  name.className = "sp-ref-name";
  name.textContent = r.missing ? `${r.name || "file"} (missing)` : r.name;
  name.title = name.textContent;
  info.appendChild(name);

  const scene = editing.type === "minimax" && sceneSubject(editing.mm);
  if (!r.missing && scene?.sceneId === r.id) {
    // Keyed by the Previous scene subject on this prompt only (see withSceneRefs).
    info.appendChild(
      mmEl(
        "div",
        "hint sp-ref-scene",
        `🎬 Previous scene — <${normKey(scene.key) || PREV_SCENE_KEY}> on this prompt (defined in subject_definitions)`,
      ),
    );
  } else if (!r.missing) {
    // The same file can be listed twice; both tiles edit one shared subject.
    const s = subjectOf(r);
    const key = document.createElement("input");
    key.type = "text";
    key.className = "sp-ref-key-input";
    key.placeholder = "@key, e.g. genie";
    key.maxLength = 41;
    key.value = s.key ? `@${s.key}` : "";
    key.dataset.subject = r.id;
    key.title = "What a prompt calls this subject. Saved on the gallery file.";
    key.addEventListener("input", () => {
      s.key = key.value.trim().replace(/^@+/, "");
      peRefs
        .querySelectorAll(
          `.sp-ref-key-input[data-subject="${CSS.escape(r.id)}"]`,
        )
        .forEach((el) => {
          if (el !== key) el.value = key.value;
        });
      refreshMinimaxDerived();
    });
    const def = document.createElement("textarea");
    def.className = "sp-ref-def-input";
    def.rows = 3;
    def.placeholder =
      "Definition — who or what this is, e.g. “a red-haired woman in her 30s, green raincoat”";
    def.value = s.definition;
    def.dataset.subject = r.id;
    def.title =
      "Saved on the gallery file, so every prompt using it shares this.";
    def.addEventListener("input", () => {
      s.definition = def.value;
      peRefs
        .querySelectorAll(
          `.sp-ref-def-input[data-subject="${CSS.escape(r.id)}"]`,
        )
        .forEach((el) => {
          if (el !== def) el.value = def.value;
        });
      refreshMinimaxDerived();
    });
    info.append(key, def);
  }
  tile.appendChild(info);
  return tile;
}

// --- media picker (in the edit modal) ---
// This project's gallery: click a file to add it to the prompt (again to take it out).
// Upload adds new files to the gallery and straight into the prompt.
function addEditorRef(item) {
  editing.refs.push({
    id: item.id,
    kind: item.kind || "image",
    name: item.name,
    url: item.localUrl,
    projectId: item.projectId || "default",
    key: item.key || "",
    definition: item.definition || "",
  });
}

function renderEditorPicker() {
  if (!editing) return;
  pePicker
    .querySelectorAll(".pe-kind")
    .forEach((b) =>
      b.classList.toggle("active", b.dataset.kind === pickerKind),
    );
  pePickerScope.refresh();
  const inPrompt = new Set(editing.refs.map((r) => r.id));
  const items = galleryItems.filter(
    (i) =>
      galleryPickShows(i, editing.projectId) &&
      (pickerKind === "all" || (i.kind || "image") === pickerKind),
  );
  pePickerGrid.innerHTML = "";
  pePickerEmpty.classList.toggle("hidden", items.length > 0);
  for (const item of items) {
    const added = inPrompt.has(item.id);
    const thumb = makeGalleryThumb(item, {
      title: galleryPickTitle(
        item,
        `click to ${added ? "remove from" : "add to"} this prompt`,
        editing.projectId,
      ),
      onPick: (it) => {
        if (editing.refs.some((r) => r.id === it.id))
          editing.refs = editing.refs.filter((r) => r.id !== it.id);
        else addEditorRef(it);
        renderEditorRefs();
      },
      refresh: renderEditorPicker,
    });
    thumb.classList.toggle("picked", added);
    pePickerGrid.appendChild(thumb);
  }
}

// Save dropped/browsed files to this project's gallery, then add them to the prompt.
async function uploadEditorMedia(files) {
  const saved = await uploadToGallery(
    files,
    editing?.projectId || activeProjectId,
  );
  if (!editing) return;
  for (const image of saved) addEditorRef(image);
  renderEditorRefs();
}

const pePickerScope = makeGalleryScopeSelect(
  () => renderEditorPicker(),
  () => editing?.projectId || activeProjectId,
);
document.getElementById("pePickerUpload").before(pePickerScope);
pePicker.addEventListener("toggle", () => {
  if (pePicker.open) renderEditorPicker();
});
pePicker.querySelectorAll(".pe-kind").forEach((b) =>
  b.addEventListener("click", () => {
    pickerKind = b.dataset.kind;
    renderEditorPicker();
  }),
);
document
  .getElementById("pePickerUpload")
  .addEventListener("click", () => pePickerFile.click());
pePickerFile.addEventListener("change", () => {
  uploadEditorMedia(pePickerFile.files);
  pePickerFile.value = "";
});
["dragenter", "dragover"].forEach((evt) =>
  pePicker.addEventListener(evt, (e) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    pePicker.classList.add("dragover");
  }),
);
["dragleave", "drop"].forEach((evt) =>
  pePicker.addEventListener(evt, (e) => {
    if (evt === "dragleave" && pePicker.contains(e.relatedTarget)) return;
    pePicker.classList.remove("dragover");
  }),
);
pePicker.addEventListener("drop", (e) => {
  if (!e.dataTransfer?.files?.length) return;
  e.preventDefault();
  pePicker.open = true;
  uploadEditorMedia(e.dataTransfer.files);
});

// --- MiniMax edit form (in the saved-prompt editor) ---
// Edits editing.mm in place. Typing only refreshes what's derived from it (the subject
// lines, "appears in", warnings and the compiled preview) so the field keeps focus;
// adding/removing a subject or cut rebuilds the form.
const peMinimax = document.getElementById("peMinimax");
const peRefsBlock = document.getElementById("peRefsBlock");

// The editor's references as the compiler sees them: each with its working key +
// definition (unsaved edits in the reference tiles included).
function editorLiveRefs() {
  return withSceneRefs(
    editing.type === "minimax" ? editing.mm : null,
    editing.refs.map((r) => {
      const s = editing.subjects.get(r.id);
      return s ? { ...r, key: normKey(s.key), definition: s.definition } : r;
    }),
  );
}

function mmEl(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  return el;
}

function mmSection(name, hint) {
  const sec = mmEl("section", "pe-mm-sec");
  const h = mmEl("div", "pe-mm-name", name);
  if (hint) h.appendChild(mmEl("span", "hint", ` ${hint}`));
  sec.appendChild(h);
  return sec;
}

// A textarea bound to editing.mm[prop] (or to obj[prop] when given).
function mmText(obj, prop, { rows = 3, placeholder = "", cls = "" } = {}) {
  const ta = mmEl("textarea", cls);
  ta.rows = rows;
  ta.placeholder = placeholder;
  ta.value = obj[prop] || "";
  ta.addEventListener("input", () => {
    obj[prop] = ta.value;
    refreshMinimaxDerived();
  });
  return ta;
}

// A subject's retention_analysis line: "(appears in [Shot N])" is shown and compiled
// automatically; the author writes the relationship and note. `getLabel()` is the
// subject's current <label> (null while it has no key — no line then).
function mmRetentionField(getLabel) {
  const mm = editing.mm;
  const wrap = mmEl("div", "pe-mm-retfield");
  wrap.getLabel = getLabel;
  const head = mmEl("div", "pe-mm-rethead");
  head.append(
    mmEl("span", "pe-mm-retname", "retention_analysis"),
    mmEl("span", "pe-mm-appears"),
  );
  const ta = mmEl("textarea", "pe-mm-rettext");
  ta.rows = 2;
  ta.placeholder =
    "e.g. fully_preserved - her face, hair and outfit are kept. (partially_preserved, attribute_transfer, weak_reference; audio: fully_copy, partially_copy, reference) — @shots becomes this subject's shot list";
  ta.value = (getLabel() && mm.retention[getLabel()]) || "";
  ta.addEventListener("input", () => {
    const label = getLabel();
    if (!label) return;
    mm.retention[label] = ta.value;
    refreshMinimaxDerived();
  });
  wrap.append(head, ta);
  return wrap;
}

// Turn a typed subject into the prompt's previous scene (or back). On: the key,
// definition and retention are filled in where empty, and Shot 1 gets the
// "Continuing from the staging in <key>:" lead. Off: the picked frame leaves the
// references, and the lead and an untouched retention line come off again.
let scenePickerOpen = false;
function setPrevScene(s, on) {
  const mm = editing.mm;
  const label = () => `<${s.key}>`;
  const shot1 = mm.shots[0];
  if (on) {
    s.scene = true;
    if (!s.key) s.key = PREV_SCENE_KEY;
    if (!String(s.definition || "").trim()) s.definition = PREV_SCENE_DEF;
    if (!String(mm.retention[label()] || "").trim())
      mm.retention[label()] = PREV_SCENE_RET;
    const lead = prevSceneShotLead(s.key);
    if (shot1 && !String(shot1.text || "").startsWith(lead.trim()))
      shot1.text = lead + String(shot1.text || "").trimStart();
    scenePickerOpen = !s.sceneId;
    return;
  }
  if (s.sceneId) editing.refs = editing.refs.filter((r) => r.id !== s.sceneId);
  if (s.key) {
    const lead = prevSceneShotLead(s.key).trim();
    if (shot1 && String(shot1.text || "").startsWith(lead))
      shot1.text = String(shot1.text).slice(lead.length).trimStart();
    if (String(mm.retention[label()] || "").trim() === PREV_SCENE_RET.trim())
      delete mm.retention[label()];
  }
  delete s.scene;
  delete s.sceneId;
  scenePickerOpen = false;
}

// The previous scene's frame: replaces the one picked before in the references.
function pickPrevScene(s, item) {
  if (s.sceneId && s.sceneId !== item.id)
    editing.refs = editing.refs.filter((r) => r.id !== s.sceneId);
  if (!editing.refs.some((r) => r.id === item.id)) addEditorRef(item);
  s.sceneId = item.id;
  scenePickerOpen = false;
  renderEditorRefs();
  renderMinimaxForm();
}

// Under a previous-scene subject: its frame (or a gallery grid to pick one), Change,
// and ✨ Analyze scene. Frame grabs (the video editor's -last-frame / -f0001 PNGs) are
// listed first.
function mmScenePanel(s) {
  const panel = mmEl("div", "pe-mm-scene");
  const ref = s.sceneId && editing.refs.find((r) => r.id === s.sceneId);
  if (ref && !ref.missing) {
    const cur = mmEl("div", "pe-mm-scene-cur");
    const img = mmEl("img", "pe-mm-scene-img");
    img.src = ref.url;
    img.alt = "";
    img.title = "Open full size";
    img.addEventListener("click", () => openLightbox("image", ref.url, ref.name));
    const side = mmEl("div", "pe-mm-scene-side");
    side.appendChild(mmEl("div", "sp-ref-name", ref.name));
    const tools = mmEl("div", "pe-mm-scene-tools");
    const change = mmEl(
      "button",
      "btn-secondary",
      scenePickerOpen ? "Close" : "Change image",
    );
    change.type = "button";
    change.addEventListener("click", () => {
      scenePickerOpen = !scenePickerOpen;
      renderMinimaxForm();
    });
    tools.appendChild(change);
    if (window.genieAnalyze) {
      const an = mmEl("button", "btn-secondary", "✨ Analyze scene");
      an.type = "button";
      an.title =
        "A vision LLM looks at this frame and writes where each subject is and what the room holds — into the definition, the retention line and Shot 1's lead. Pick the server in ⚙ LLM settings.";
      an.addEventListener("click", () => window.genieAnalyze(normKey(s.key)));
      tools.appendChild(an);
    }
    side.appendChild(tools);
    cur.append(img, side);
    panel.appendChild(cur);
  } else {
    panel.appendChild(
      mmEl(
        "div",
        "hint",
        "Pick the frame where the last clip left off (grab it with ✂ Edit video → ⇥ Last frame on a video).",
      ),
    );
  }
  if (scenePickerOpen || !ref || ref.missing) {
    const items = galleryItems
      .filter(
        (g) =>
          (g.projectId || "default") === editing.projectId &&
          (g.kind || "image") === "image",
      )
      .map((g, i) => [g, i])
      .sort(
        ([a, i], [b, j]) =>
          /-last-frame|-f\d{4}\./.test(b.name) -
            /-last-frame|-f\d{4}\./.test(a.name) || i - j,
      )
      .map(([g]) => g);
    const grid = mmEl("div", "thumbs gallery pe-mm-scene-grid");
    for (const item of items) {
      const t = makeGalleryThumb(item, {
        title: `${item.name} — use as the previous scene`,
        onPick: (it) => pickPrevScene(s, it),
        refresh: renderMinimaxForm,
      });
      t.classList.toggle("picked", item.id === s.sceneId);
      grid.appendChild(t);
    }
    if (!items.length)
      panel.appendChild(
        mmEl("div", "hint", "No images in this project's gallery yet."),
      );
    panel.appendChild(grid);
  }
  return panel;
}

function renderMinimaxForm() {
  const mm = editing.mm;
  const t2v = editing.type === "minimax_t2v";
  peMinimax.innerHTML = "";

  if (!t2v) renderMinimaxRefParts(mm);

  // detailed_description (integrated_multimodal_description for text-to-video)
  const desc =
    t2v ?
      mmSection(
        "integrated_multimodal_description",
        "— [Shot 1] opens with the style, then each cut in playback order",
      )
    : mmSection(
        "detailed_description",
        "— a style opening, then each shot in playback order",
      );
  desc.appendChild(
    mmText(mm, "style", {
      rows: 2,
      placeholder:
        t2v ?
          "Live-action, cinematic, … (the style — written right after [Shot 1])"
        : "The target video uses a … style. (the opening, before [Shot 1])",
    }),
  );
  renderMinimaxShots(mm, desc, t2v);
  peMinimax.appendChild(desc);

  const snd = mmSection(
    "overall_soundscape",
    "— ambience and physical sounds across the whole video",
  );
  snd.appendChild(
    mmText(mm, "soundscape", {
      rows: 2,
      placeholder: "e.g. Quiet library room tone; pages rustle.",
    }),
  );
  peMinimax.appendChild(snd);
  const mus = mmSection(
    "non_diegetic_music",
    "— music only the audience hears (empty = N/A)",
  );
  mus.appendChild(
    mmText(mm, "music", {
      rows: 2,
      placeholder: "e.g. Heavy metal rock and roll, fast tempo.",
    }),
  );
  peMinimax.appendChild(mus);

  // compiled preview
  const prev = mmEl("details", "pe-mm-preview");
  prev.appendChild(mmEl("summary", null, "Compiled prompt"));
  const pre = mmEl("pre", "pe-mm-compiled");
  pre.id = "mmCompiled";
  prev.appendChild(pre);
  peMinimax.appendChild(prev);

  refreshMinimaxDerived();
}

// The reference format's own sections: subjects (with retention), the reference media
// and the summary — everything above detailed_description.
function renderMinimaxRefParts(mm) {
  // subject_definitions — each subject with its retention_analysis line under it
  const subj = mmSection(
    "subject_definitions",
    "— each subject, with its retention_analysis below it",
  );
  const fromRefs = mmEl("div", "pe-mm-derived");
  fromRefs.id = "mmRefSubjects"; // rows built by refreshMinimaxDerived (they follow the references)
  subj.appendChild(fromRefs);
  const extras = mmEl("div", "pe-mm-list");
  const scene = sceneSubject(mm);
  mm.subjects.forEach((s, i) => {
    const row = mmEl("div", "pe-mm-subject");
    if (s.scene) row.classList.add("pe-mm-scene-row");
    const keyCol = mmEl("div", "pe-mm-keycol");
    const key = mmEl("input", "pe-mm-key");
    key.type = "text";
    key.placeholder = "key, e.g. new";
    key.value = s.key ? `<${s.key}>` : "";
    key.title = "The subject's label — written as <key> in the shots";
    key.addEventListener("input", () => {
      // Renaming carries the subject's retention text over to the new label.
      const before = s.key ? `<${s.key}>` : null;
      s.key = normKey(key.value);
      const after = s.key ? `<${s.key}>` : null;
      if (
        before &&
        after &&
        before !== after &&
        mm.retention[before] != null &&
        mm.retention[after] == null
      ) {
        mm.retention[after] = mm.retention[before];
        delete mm.retention[before];
      }
      refreshMinimaxDerived();
    });
    key.addEventListener("change", () => {
      key.value = s.key ? `<${s.key}>` : "";
    });
    const def = mmText(s, "definition", {
      rows: 5,
      placeholder:
        "who or what it is — e.g. a 20-year-old devil girl with red skin and short black horns.",
    });
    const rm = mmEl("button", "link-btn pe-mm-remove", "×");
    rm.type = "button";
    rm.title = "Remove this subject";
    rm.addEventListener("click", () => {
      if (s.scene) setPrevScene(s, false);
      mm.subjects.splice(i, 1);
      renderEditorRefs();
      renderMinimaxForm();
    });
    const sceneBox = mmEl("label", "pe-mm-scene-check");
    const cb = mmEl("input");
    cb.type = "checkbox";
    cb.checked = !!s.scene;
    cb.disabled = !!scene && scene !== s; // one previous scene per prompt
    sceneBox.title =
      cb.disabled ?
        `${scene.key ? `<${scene.key}>` : "Another subject"} is already this prompt's previous scene`
      : "A frame from where the last clip left off — a reference for who stands where and what the room looks like when planning Shot 1 (not a first frame)";
    cb.addEventListener("change", () => {
      setPrevScene(s, cb.checked);
      renderEditorRefs();
      renderMinimaxForm();
    });
    sceneBox.append(cb, document.createTextNode(" Previous scene"));
    keyCol.append(key, sceneBox);
    row.append(
      keyCol,
      def,
      rm,
      ...(s.scene ? [mmScenePanel(s)] : []),
      mmRetentionField(() => (s.key ? `<${s.key}>` : null)),
    );
    extras.appendChild(row);
  });
  subj.appendChild(extras);
  const addSubj = mmEl(
    "button",
    "link-btn",
    "＋ Add a subject without an image",
  );
  addSubj.type = "button";
  addSubj.addEventListener("click", () => {
    mm.subjects.push({ key: "", definition: "" });
    renderMinimaxForm();
    peMinimax
      .querySelectorAll(".pe-mm-key")
      .item(mm.subjects.length - 1)
      ?.focus();
  });
  subj.appendChild(addSubj);
  if (!scene) {
    const addScene = mmEl("button", "link-btn", "＋ Add previous scene");
    addScene.type = "button";
    addScene.title =
      "Pick the frame where the last clip left off — a reference for staging and the set when planning Shot 1";
    addScene.addEventListener("click", () => {
      const s = { key: "", definition: "" };
      mm.subjects.push(s);
      setPrevScene(s, true);
      renderMinimaxForm();
      peMinimax.querySelector(".pe-mm-scene")?.scrollIntoView({ block: "nearest" });
    });
    subj.appendChild(addScene);
  }
  // ✨ Analyze images (llm.js): a vision LLM writes the definitions and retention lines.
  const analyze = window.genieAnalyzeBar?.();
  if (analyze) subj.appendChild(analyze);
  peMinimax.appendChild(subj);

  // The references, right under the subjects they define — you look at the images while
  // writing the definitions. (The block itself moves here; see renderEditorBody.)
  const refsSec = mmSection(
    "reference media",
    "— key and definition are saved on the gallery file and feed subject_definitions above. Write @key anywhere in this prompt to refer to a file: it compiles to its <Picture N>, so re-ordering keeps it right.",
  );
  refsSec.classList.add("pe-mm-refs");
  refsSec.appendChild(peRefsBlock);
  peMinimax.appendChild(refsSec);

  // summary
  const sum = mmSection("summary");
  sum.appendChild(
    mmText(mm, "summary", {
      rows: 5,
      placeholder:
        "[reference generation] The target video shows <genie> … — the task type in brackets, then one short paragraph on the video and what each reference is for.",
    }),
  );
  peMinimax.appendChild(sum);
}

// The shot cards and ＋ Add cut, into `desc`. A shot holds how long it lasts; its start
// time comes from the order, which the grip (drag) and ▲ ▼ change.
const MM_SHOT_TYPE = "application/x-genie-shot";
function renderMinimaxShots(mm, desc, t2v) {
  const shots = mmEl("div", "pe-mm-shots");
  const items = () => mm.shots;
  // The new order, then redraw and show where `s` went.
  const apply = (list, s) => {
    mm.shots = list;
    renderMinimaxForm();
    if (!s) return;
    const moved =
      peMinimax.querySelectorAll(".pe-mm-shot")[mm.shots.indexOf(s)];
    moved?.classList.add("pe-mm-moved");
    moved?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };
  const step = (s, delta) => {
    const list = items();
    const a = list.indexOf(s);
    if (a + delta < 0 || a + delta >= list.length) return;
    [list[a], list[a + delta]] = [list[a + delta], list[a]];
    apply(list, s);
  };
  mm.shots.forEach((s, i) => {
    const isLast = i === mm.shots.length - 1;
    const pos = i;
    const card = mmEl("div", "pe-mm-shot");
    const head = mmEl("div", "pe-mm-shot-head");
    const grip = mmEl("span", "pe-mm-grip", "⠿");
    grip.title = "Drag to re-order";
    grip.draggable = true;
    grip.addEventListener("dragstart", (e) => {
      e.dataTransfer.setData(MM_SHOT_TYPE, String(i));
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setDragImage(card, 12, 12);
      card.classList.add("dragging");
    });
    grip.addEventListener("dragend", () => {
      card.classList.remove("dragging");
      shots
        .querySelectorAll(".drop-before, .drop-after")
        .forEach((c) => c.classList.remove("drop-before", "drop-after"));
    });
    // Dropping on the top half of a card puts the dragged one above it, bottom half below.
    const lowerHalf = (e) => {
      const r = card.getBoundingClientRect();
      return e.clientY > r.top + r.height / 2;
    };
    card.addEventListener("dragover", (e) => {
      if (![...e.dataTransfer.types].includes(MM_SHOT_TYPE)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      const after = lowerHalf(e);
      card.classList.toggle("drop-after", after);
      card.classList.toggle("drop-before", !after);
    });
    card.addEventListener("dragleave", (e) => {
      if (!card.contains(e.relatedTarget))
        card.classList.remove("drop-before", "drop-after");
    });
    card.addEventListener("drop", (e) => {
      if (![...e.dataTransfer.types].includes(MM_SHOT_TYPE)) return;
      e.preventDefault();
      const moved = mm.shots[Number(e.dataTransfer.getData(MM_SHOT_TYPE))];
      if (!moved || moved === s) return;
      const list = items().filter((x) => x !== moved);
      list.splice(list.indexOf(s) + (lowerHalf(e) ? 1 : 0), 0, moved);
      apply(list, moved);
    });

    head.append(
      grip,
      mmEl("span", "pe-mm-shot-name", `[Shot ${i + 1}]`),
      mmEl("span", "hint", "Length"),
    );
    const len = mmEl("input", "pe-mm-at");
    len.type = "text";
    len.inputMode = "decimal";
    len.value = s.len == null ? "" : String(s.len);
    len.placeholder = isLast ? "rest" : "5";
    len.title =
      "How long this shot lasts — seconds (5) or MM:SS (00:05.5). Its start time is worked out from the shots before it. The last shot can be left empty: it runs to the end.";
    len.addEventListener("input", () => {
      s.len = parseShotTime(len.value);
      refreshMinimaxDerived();
    });
    len.addEventListener("change", () => {
      if (s.len != null) len.value = String(s.len);
    });
    const start = mmEl("span", "hint pe-mm-start");
    const warn = mmEl("span", "pe-mm-warn");
    warn.dataset.shot = String(i);
    const tools = mmEl("span", "pe-mm-shot-tools");
    for (const [text, delta, title] of [
      ["▲", -1, "Move up"],
      ["▼", 1, "Move down"],
    ]) {
      const b = mmEl("button", "link-btn", text);
      b.type = "button";
      b.title = title;
      b.disabled = pos + delta < 0 || pos + delta >= items().length;
      b.addEventListener("click", () => step(s, delta));
      tools.appendChild(b);
    }
    if (mm.shots.length > 1) {
      const rm = mmEl("button", "link-btn pe-mm-remove", "×");
      rm.type = "button";
      rm.title = "Remove this shot";
      rm.addEventListener("click", () =>
        apply(items().filter((x) => x !== s)),
      );
      tools.appendChild(rm);
    }
    head.append(len, mmEl("span", "hint", "s"), start, warn, tools);
    card.append(
      head,
      mmText(s, "text", {
        rows: i === 0 ? 5 : 3,
        placeholder:
          t2v ?
            i === 0 ?
              "a medium-wide shot frames … The camera pushes in slowly as the baker (S1) says: <d>[English] First batch of the morning.</d>"
            : "the camera cuts to a close-up of … (a speaker keeps their (S1) id; lines go in <d>[Language] …</d>)"
          : i === 0 ?
            "What the opening shot shows: composition, who's where (by <key>), action, camera, sound."
          : "e.g. the shot cuts to a low angle shot of <new> laughing.",
      }),
    );
    shots.appendChild(card);
  });
  desc.appendChild(shots);
  const addCut = mmEl("button", "btn-secondary pe-mm-add-cut", "＋ Add cut");
  addCut.type = "button";
  addCut.addEventListener("click", () => {
    // The shot that was running to the end now needs a length; the new one runs on.
    const prev = mm.shots[mm.shots.length - 1];
    if (prev && prev.len == null) prev.len = 5;
    mm.shots.push({ len: null, text: "" });
    renderMinimaxForm();
    const tas = peMinimax.querySelectorAll(".pe-mm-shot textarea");
    tas[tas.length - 1]?.focus();
  });
  const foot = mmEl("div", "pe-mm-shots-foot");
  const total = mmEl("span", "hint");
  total.id = "mmShotTotal";
  foot.append(addCut, total);
  desc.appendChild(foot);
}

// Everything computed from the fields: the reference subject lines, retention rows,
// cut-time warnings and the compiled text.
function refreshMinimaxDerived() {
  if (!editing || !isMmType(editing.type)) return;
  const mm = editing.mm;
  const refs = editorLiveRefs();
  const subjects = minimaxSubjects(mm, refs);

  const rows = new Map(minimaxRetention(mm, subjects).map((r) => [r.label, r]));
  const fromRefs = document.getElementById("mmRefSubjects");
  if (fromRefs) {
    // Subjects defined only on their image (its definition box in reference media) have
    // no row below, so they get a slim one here — just to hold their retention box. A
    // subject also typed below keeps its retention there. Rebuilt only when that set
    // changes, so a retention box keeps focus while typing.
    const typed = new Set(
      mm.subjects.filter((x) => x.key).map((x) => `<${x.key}>`),
    );
    const lines = subjects.filter((x) => x.fromRefs && !typed.has(x.label));
    const sig = lines.map((x) => x.label).join();
    if (fromRefs.dataset.sig !== sig) {
      fromRefs.dataset.sig = sig;
      fromRefs.innerHTML = "";
      for (const x of lines) {
        const row = mmEl("div", "pe-mm-refsubj");
        row.dataset.label = x.label;
        const head = mmEl("div", "pe-mm-refsubj-head");
        head.append(
          mmEl("code", "pe-mm-refsubj-label", x.label),
          mmEl(
            "span",
            "hint",
            "— defined on its image in reference media below",
          ),
        );
        row.append(
          head,
          mmRetentionField(() => x.label),
        );
        fromRefs.appendChild(row);
      }
    }
  }
  // Every retention box's "appears in", from its subject's current label.
  peMinimax.querySelectorAll(".pe-mm-retfield").forEach((w) => {
    const label = w.getLabel?.();
    const r = label && rows.get(label);
    const el = w.querySelector(".pe-mm-appears");
    el.textContent =
      r ? appearsText(r)
      : label ? "add a definition to include it"
      : "give the subject a key first";
    el.classList.toggle("none", !r || (!r.audio && !r.shots.length));
    w.querySelector("textarea").disabled = !label;
  });

  // Each shot's start time, a note on a missing length (only the last shot may leave
  // it empty), and the shots' total.
  const secs = (n) => `${+n.toFixed(3)}s`;
  const lastShot = mm.shots.length - 1;
  const starts = shotStarts(mm.shots);
  peMinimax.querySelectorAll(".pe-mm-shot .pe-mm-warn").forEach((w) => {
    const i = Number(w.dataset.shot);
    const len = mm.shots[i]?.len;
    w.textContent =
      len == null && i < lastShot ? "⚠ needs a length"
      : len === 0 ? "⚠ no length"
      : "";
    w.previousElementSibling.textContent =
      i === 0 ? "opening shot" : `starts ${fmtShotTime(starts[i])}`;
  });
  const totalEl = document.getElementById("mmShotTotal");
  if (totalEl) {
    const sum = mm.shots.reduce((a, s) => a + (Number(s.len) || 0), 0);
    totalEl.textContent =
      mm.shots[lastShot].len == null ?
        `${secs(sum)} of shots, then the last runs to the end`
      : `Shots total ${secs(sum)}`;
  }

  const out = document.getElementById("mmCompiled");
  if (out) {
    const text =
      editing.type === "minimax_t2v" ?
        compileMinimaxT2V(mm)
      : compileMinimax(mm, refs);
    out.textContent = text;
    const sum = out.parentElement.querySelector("summary");
    if (sum)
      sum.textContent = `Compiled prompt (${text.length.toLocaleString()} characters)`;
  }
}

// Import / Duplicate / Move / Copy / Delete. Import uses what the modal shows (and
// offers to save edits first); the others act on the saved prompt.
function renderEditorActions() {
  peActions.innerHTML = "";
  const btn = (text, title, onClick, cls = "btn-secondary") => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    b.textContent = text;
    b.title = title;
    b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        await onClick();
      } catch (err) {
        alert(err.message || String(err));
      } finally {
        b.disabled = false;
      }
    });
    peActions.appendChild(b);
    return b;
  };
  const base = () => `/api/prompts/${encodeURIComponent(editing.p.id)}`;
  const projectId = editing.projectId;
  // The project-level actions work on the saved version — check before dropping edits.
  const okToLeaveEdits = () =>
    !editorDirty() ||
    confirm("You have unsaved changes. Continue without saving them?");

  btn(
    "⤓ Import",
    "Load this prompt, its references and duration into the form",
    async () => {
      let p = { ...editing.p, ...editorValues() };
      if (
        editorDirty() &&
        confirm("Save your changes to this prompt before importing?")
      )
        p = await saveEditor();
      closePromptEditor({ force: true });
      await importSavedPrompt(p);
    },
    "sp-import",
  );
  // Converting between the two MiniMax formats keeps the shared fields (style, cuts,
  // soundscape, music); the reference format's subjects/summary/retention stay stored
  // but unused by text-to-video, so switching back restores them.
  const toT2V = () => {
    if (
      editing.refs.length &&
      !confirm(
        `Convert to MiniMax text-to-video?\n\nIt takes no references — the ${plural(editing.refs.length, "reference")} on this prompt will be removed when you save (the files stay in the gallery).`,
      )
    )
      return false;
    editing.refs = [];
    editing.type = "minimax_t2v";
    renderEditorBody();
    return true;
  };
  if (isMmType(editing.type)) {
    btn(
      "⇄ To plain text",
      "Turn this into a default prompt holding the compiled text (on Save)",
      async () => {
        if (
          !confirm(
            "Convert to a plain-text prompt?\n\nThe compiled MiniMax text becomes the prompt; the fields and cuts are dropped when you save.",
          )
        )
          return;
        pePrompt.value =
          editing.type === "minimax_t2v" ?
            compileMinimaxT2V(editing.mm)
          : compileMinimax(editing.mm, editorLiveRefs());
        editing.type = "default";
        renderEditorBody();
      },
    );
    if (editing.type === "minimax") {
      btn(
        "⇄ To T2V",
        "Switch to MiniMax's text-to-video format — same cuts, soundscape and music, no references (on Save)",
        async () => {
          toT2V();
        },
      );
    } else {
      btn(
        "⇄ To MiniMax ref",
        "Switch to MiniMax's reference format — adds subjects, summary, retention and reference media (on Save)",
        async () => {
          editing.type = "minimax";
          renderEditorBody();
        },
      );
    }
  } else {
    btn(
      "⇄ To MiniMax",
      "Split this prompt into MiniMax H3's fields, shots and subjects (on Save)",
      async () => {
        editing.mm = parseMinimax(pePrompt.value, editorLiveRefs());
        editing.type = "minimax";
        renderEditorBody();
      },
    );
    btn(
      "⇄ To T2V",
      "Split this prompt into MiniMax's text-to-video fields — cuts, soundscape and music, no references (on Save)",
      async () => {
        const before = editing.mm;
        editing.mm = parseMinimax(pePrompt.value);
        if (!toT2V()) editing.mm = before;
      },
    );
  }
  btn(
    "⧉ Duplicate",
    "Make a copy of the saved prompt in this project and open it",
    async () => {
      if (!okToLeaveEdits()) return;
      const copy = await promptsApi(`${base()}/duplicate`, "POST", {
        projectId,
      });
      await loadSavedPrompts();
      const fresh = (await getProjectPrompts(projectId)).find(
        (x) => x.id === copy.id,
      );
      openPromptEditor(fresh || copy, projectId);
    },
  );

  // Move / copy to another project: a dropdown of the other projects, like the gallery's ⇄.
  const others = projects.filter((x) => x.id !== projectId);
  for (const mode of others.length ? ["move", "copy"] : []) {
    const sel = document.createElement("select");
    sel.className = "sp-transfer";
    sel.title =
      mode === "move" ? "Move to another project" : "Copy to another project";
    const ph = new Option(
      mode === "move" ? "⇄ Move to…" : "⎘ Copy to…",
      "",
      true,
      true,
    );
    ph.disabled = true;
    sel.appendChild(ph);
    fillProjectOptions(sel, { exclude: projectId });
    sel.addEventListener("change", async () => {
      const to = sel.value;
      sel.selectedIndex = 0;
      if (!okToLeaveEdits()) return;
      sel.disabled = true;
      try {
        await promptsApi(`${base()}/transfer`, "POST", {
          projectId,
          toProjectId: to,
          mode,
        });
        await loadSavedPrompts();
        if (mode === "move") closePromptEditor({ force: true });
        else alert(`Copied "${editing.p.title}" to ${projectName(to)}.`);
      } catch (err) {
        alert(err.message || String(err));
      } finally {
        sel.disabled = false;
      }
    });
    peActions.appendChild(sel);
  }

  btn(
    "🗑 Delete",
    "Delete this saved prompt (reference files stay in the gallery)",
    async () => {
      if (!confirm(`Delete saved prompt "${editing.p.title}"?`)) return;
      await promptsApi(
        `${base()}?projectId=${encodeURIComponent(projectId)}`,
        "DELETE",
      );
      closePromptEditor({ force: true });
      await loadSavedPrompts();
    },
    "btn-secondary sp-delete",
  );
}

peSave.addEventListener("click", async () => {
  peSave.disabled = true;
  try {
    await saveEditor();
    closePromptEditor({ force: true });
  } catch (err) {
    alert(err.message || String(err));
  } finally {
    peSave.disabled = false;
  }
});
document
  .getElementById("peCancel")
  .addEventListener("click", () => closePromptEditor());
document
  .getElementById("peClose")
  .addEventListener("click", () => closePromptEditor());
promptEditModal.addEventListener("mousedown", (e) => {
  if (e.target === promptEditModal) closePromptEditor();
});
promptEditModal.addEventListener("keydown", (e) => {
  // Esc over a full-size view (opened from a thumbnail here) closes just that view.
  if (e.key === "Escape" && lightbox.classList.contains("hidden"))
    closePromptEditor();
});

// --- helpers ----------------------------------------------------------------
// Form-level error (validation / pre-submit failures). Per-run failures are
// persisted onto the run's History entry instead — see failJob().
function setError(msg) {
  errorEl.textContent = msg;
  show(errorEl);
}

// Copy text to the clipboard. The async Clipboard API needs a secure context, so it's
// unavailable when the app is opened over http://<LAN-IP> (a common phone/PC setup);
// fall back to a hidden-textarea execCommand there. Returns whether the copy landed.
async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* blocked or unavailable — fall through to the legacy path */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

// --- live status (in the pending History card) --------------------------------
// A generation's live status/progress lives on its (up-front) pending History
// card, so there's no separate "job card". `liveStatus` maps a pending entry's id
// to a controller that owns a status element; renderHistory drops that element into
// the pending card and re-parents it across re-renders, so the poller's reference
// stays valid.
let nextJobId = 1;
const liveStatus = new Map(); // historyId -> controller

// Human-readable elapsed/ETA, e.g. "8s", "2m 05s", "1h 03m".
function fmtDuration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${String(m % 60).padStart(2, "0")}m`;
}

function createLiveStatus(job) {
  const el = document.createElement("div");
  el.className = "hist-live";
  const line = document.createElement("div");
  line.className = "status-line";
  const spin = document.createElement("span");
  spin.className = "spinner";
  const statusText = document.createElement("span");
  statusText.className = "job-status";
  statusText.textContent = "Starting…";
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "job-cancel hidden";
  cancelBtn.textContent = "Cancel";
  line.append(spin, statusText, cancelBtn);
  const progressWrap = document.createElement("div");
  progressWrap.className = "job-progress hidden";
  const progressBar = document.createElement("div");
  progressBar.className = "job-progress-bar";
  progressWrap.appendChild(progressBar);
  // The status/progress column is wrapped so a live preview frame can sit beside it
  // in a 200px thumb, matching the layout of a finished card.
  const col = document.createElement("div");
  col.className = "hist-live-col";
  col.append(line, progressWrap);
  el.appendChild(col);

  let previewImg = null;
  let previewToken = 0;
  // A preview that arrives as a whole clip (Model Preview Override's MP4) plays in a
  // <video> beside the <img>; only one of the two shows at a time.
  let previewVid = null;
  let previewVidBlob = null;
  // Animated preview: decoded frames by latent-frame index, looped by a timer.
  const animFrames = new Map(); // index -> { img, seq }
  let animTimer = null;
  let animFps = 0;
  let animAt = -1; // index of the frame on screen
  let animGone = 0; // ticks since the card left the page
  const dropAnim = () => {
    clearInterval(animTimer);
    animTimer = null;
    for (const f of animFrames.values()) URL.revokeObjectURL(f.img.src);
    animFrames.clear();
  };
  const animStart = () => {
    clearInterval(animTimer);
    animFps = previewFps;
    animTimer = setInterval(animTick, 1000 / animFps);
  };
  const animTick = () => {
    // The card is re-parented on every History refresh, so only a card that stays
    // off the page (the run finished and was re-rendered) ends the loop.
    if (!previewImg?.isConnected) {
      if (++animGone * (1000 / animFps) > 5000) dropAnim();
      return;
    }
    animGone = 0;
    if (animFps !== previewFps) animStart(); // the fps selector moved
    // Every nth frame, by the selector as it stands now. A run queued as animated
    // while the selector has since gone back to "First frame" shows them all.
    const every = Math.max(1, previewEvery);
    const order = [...animFrames.keys()]
      .filter((i) => i % every === 0)
      .sort((a, b) => a - b);
    if (!order.length) return;
    animAt = order.find((i) => i > animAt) ?? order[0];
    showPreviewKind("img");
    previewImg.src = animFrames.get(animAt).img.src;
  };
  const showPreviewKind = (kind) => {
    previewImg?.classList.toggle("hidden", kind !== "img");
    if (previewVid) {
      previewVid.classList.toggle("hidden", kind !== "video");
      if (kind !== "video") previewVid.pause();
    }
  };
  let baseStatus = "Generating…";
  let progInfo = null; // { value, max, pass, passes, perPass, stepInPass, anchorT, anchorValue }
  // The elapsed clock counts from when ComfyUI actually began this run (setExecStart),
  // not from submission — a run queued behind others hasn't started yet. Until that
  // is known it falls back to the job's own start.
  let progStartedAt = job.execStartedAt || job.startedAt || Date.now();
  let queuedInComfy = false;
  let progTicker = null;
  // A run whose sampler goes over the steps more than once (Spectrum's capture +
  // replay) reports one combined count, e.g. 8/50 for step 8 of 25 in pass 1. Split it
  // back into passes. The passes can run at very different speeds, so the bar, the
  // percentage and the time left all describe the current pass only.
  const splitPasses = (value, max, passes) => {
    const n =
      Number.isInteger(passes) && passes > 1 && max % passes === 0 ? passes : 1;
    const perPass = max / n;
    const pass = Math.min(n, Math.max(1, Math.ceil(value / perPass)));
    return {
      passes: n,
      perPass,
      pass,
      stepInPass: value - (pass - 1) * perPass,
    };
  };
  const paint = () => {
    if (!progInfo) {
      statusText.textContent =
        queuedInComfy ? "Waiting in the ComfyUI queue…" : baseStatus;
      return;
    }
    const { value, passes, perPass, pass, stepInPass, anchorT, anchorValue } =
      progInfo;
    const now = Date.now();
    const pct = Math.max(
      0,
      Math.min(100, Math.round((stepInPass / perPass) * 100)),
    );
    const elapsed = fmtDuration(now - progStartedAt);
    let eta = "";
    const dv = value - anchorValue;
    const dt = now - anchorT;
    if (stepInPass < perPass && dv > 0 && dt > 0) {
      const left = fmtDuration((perPass - stepInPass) * (dt / dv));
      eta =
        passes > 1 && pass < passes ?
          ` · ~${left} left in this pass`
        : ` · ~${left} left`;
    }
    const passLabel = passes > 1 ? `pass ${pass} of ${passes} · ` : "";
    statusText.textContent = `${baseStatus} ${passLabel}step ${stepInPass}/${perPass} (${pct}%) · ${elapsed} elapsed${eta}`;
  };

  return {
    el,
    running: true,
    isComfy: (job.input?.model || "").startsWith("comfy:"),
    promptId: job.taskId || null,
    setStatus(text) {
      baseStatus = text;
      paint();
    },
    // When ComfyUI began executing (epoch ms) and whether it's still waiting in its
    // queue, from each status poll.
    setExecStart(at) {
      if (Number.isFinite(at) && at !== progStartedAt) {
        progStartedAt = at;
        paint();
      }
    },
    setQueued(q) {
      if (q !== queuedInComfy) {
        queuedInComfy = q;
        paint();
      }
    },
    setProgress(value, max, passes = 1) {
      if (!max || max <= 0) return;
      const split = splitPasses(value, max, passes);
      // Restart the rate clock on a new run or a new pass, so each pass's time left
      // comes from its own speed.
      const restart =
        !progInfo || value < progInfo.value || split.pass !== progInfo.pass;
      progInfo =
        restart ?
          { value, max, ...split, anchorT: Date.now(), anchorValue: value }
        : {
            value,
            max,
            ...split,
            anchorT: progInfo.anchorT,
            anchorValue: progInfo.anchorValue,
          };
      progressBar.style.width = `${Math.max(0, Math.min(100, Math.round((split.stepInPass / split.perPass) * 100)))}%`;
      progressWrap.classList.remove("hidden");
      paint();
      if (!progTicker) progTicker = setInterval(paint, 1000);
    },
    // Latest latent-preview frame. The <img> hangs off this controller's element, so
    // renderHistory's re-parenting keeps it on screen across refreshes.
    // One frame of an animated preview (a video run). Frames are held as blobs — the
    // loop shows each many times, and /api/comfy/preview is no-store — and refreshed
    // in place as later sampler steps resend them.
    async setPreviewFrame(index, seq, url) {
      if (animFrames.get(index)?.seq > seq) return;
      let blobUrl;
      try {
        const res = await fetch(url);
        if (!res.ok) return;
        blobUrl = URL.createObjectURL(await res.blob());
      } catch {
        return;
      }
      const img = new Image();
      img.onerror = () => URL.revokeObjectURL(blobUrl);
      img.onload = () => {
        const old = animFrames.get(index);
        if (old?.seq > seq) return URL.revokeObjectURL(blobUrl);
        animFrames.set(index, { img, seq });
        // The frame on screen keeps its pixels after its URL is revoked.
        if (old) URL.revokeObjectURL(old.img.src);
        if (!previewImg) this.setPreview(blobUrl);
        if (!animTimer) animStart();
      };
      img.src = blobUrl;
    },
    // A preview clip: fetched whole and looped. A newer one replaces it in place.
    async setPreviewVideo(url) {
      const token = ++previewToken;
      let blob;
      try {
        const res = await fetch(url);
        if (!res.ok) return;
        blob = await res.blob();
      } catch {
        return;
      }
      if (token !== previewToken) return; // a newer frame or clip got here first
      if (!previewImg) this.setPreview(null);
      if (!previewVid) {
        previewVid = document.createElement("video");
        previewVid.className = "hist-preview-img zoomable hidden";
        previewVid.muted = true;
        previewVid.loop = true;
        previewVid.autoplay = true;
        previewVid.playsInline = true;
        previewVid.title = "Click to see this preview full size";
        // A fresh URL for the lightbox: the card's own is revoked by the next clip.
        previewVid.addEventListener("click", () => {
          if (previewVidBlob)
            openLightbox("video", URL.createObjectURL(previewVidBlob), "Live preview");
        });
        previewImg.after(previewVid);
      }
      // An animated-frame loop from an earlier sampler stops: this clip replaces it.
      dropAnim();
      const old = previewVid.src;
      previewVidBlob = blob;
      previewVid.src = URL.createObjectURL(blob);
      if (old) URL.revokeObjectURL(old);
      showPreviewKind("video");
      previewVid.play().catch(() => {});
    },
    setPreview(url) {
      if (!previewImg) {
        previewImg = document.createElement("img");
        previewImg.className = "hist-preview-img zoomable";
        previewImg.alt = "";
        previewImg.decoding = "async";
        previewImg.title = "Click to see this preview full size";
        // The card's slot is narrow, so a multi-frame preview is small there. Open the
        // pixels already decoded in this <img> rather than its URL: /api/comfy/preview
        // is served no-store and the server drops the frame when the run ends, so
        // handing the lightbox the URL would refetch and 404 exactly when you want a
        // last look at it.
        previewImg.addEventListener("click", () => {
          let src = previewImg.src;
          try {
            const canvas = document.createElement("canvas");
            canvas.width = previewImg.naturalWidth;
            canvas.height = previewImg.naturalHeight;
            canvas.getContext("2d").drawImage(previewImg, 0, 0);
            src = canvas.toDataURL("image/jpeg", 0.92);
          } catch {
            /* canvas unavailable — fall back to the URL, fine while the run is live */
          }
          openLightbox("image", src, "Live preview");
        });
        const wrap = document.createElement("div");
        wrap.className = "hist-live-thumb";
        wrap.appendChild(previewImg);
        el.prepend(wrap);
        el.classList.add("has-preview");
      }
      if (!url) return; // just mounting the slot (for a clip)
      // Decode off-screen and swap only on load — assigning src directly can blank
      // the card between frames. A frame that lands after a newer one is dropped.
      const token = ++previewToken;
      const pre = new Image();
      pre.onload = () => {
        if (token !== previewToken) return;
        previewImg.src = pre.src;
        showPreviewKind("img");
      };
      pre.src = url;
    },
    // Show a Cancel button; `fn` runs on click, or from `cancel(opts)` (Cancel all
    // queued passes { onlyQueued: true }). `fn` returning false means nothing was
    // cancelled, and the button is live again.
    enableCancel(fn) {
      cancelBtn.classList.remove("hidden");
      this.cancel = async (opts = {}) => {
        if (cancelBtn.disabled) return;
        cancelBtn.disabled = true;
        statusText.textContent = "Cancelling…";
        if ((await fn(opts)) === false) {
          cancelBtn.disabled = false;
          paint();
        }
      };
      cancelBtn.addEventListener("click", () => this.cancel());
    },
    stop() {
      this.running = false;
      clearInterval(progTicker);
      progTicker = null;
      // A preview clip is megabytes: let it go once the finished card replaces it.
      if (previewVid)
        setTimeout(() => {
          if (previewVid.isConnected) return;
          URL.revokeObjectURL(previewVid.src);
          previewVidBlob = null;
        }, 15000);
    },
  };
}

const liveOf = (job) => (job.historyId ? liveStatus.get(job.historyId) : null);
// Stop the clock. With `hold`, the controller stays mounted so the card keeps showing
// its last preview frame until attachHistoryResult re-renders it with the real output
// — dropping it here would flash the ⏳ placeholder in between.
function finishLive(job, { hold = false } = {}) {
  const l = liveOf(job);
  if (!l) return;
  l.stop();
  if (hold) return l.setStatus("Saving output…");
  liveStatus.delete(job.historyId);
}
function releaseLive(job) {
  if (job.historyId) liveStatus.delete(job.historyId);
}
// Persist a definitive failure/cancel to the pending History entry, then refresh.
async function failJob(job, msg) {
  finishLive(job);
  if (job.historyId) {
    try {
      await fetch(`/api/history/${job.historyId}/fail`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ error: msg }),
      });
    } catch (err) {
      console.error("Failed to mark history entry failed:", err);
    }
  }
  loadHistory();
}

// Cancel a ComfyUI run (interrupt if running / drop from queue if pending) without
// stopping ComfyUI. The prompt is in History, so it can be re-run.
function wireComfyCancel(job) {
  const live = liveOf(job);
  if (!live) return;
  live.enableCancel(async ({ onlyQueued = false } = {}) => {
    if (!onlyQueued) job.cancelled = true;
    try {
      const res = await fetch("/api/comfy/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ promptId: job.taskId, onlyQueued }),
      });
      // Already running (or done) — Cancel all queued leaves it be.
      if (onlyQueued && !(await res.json()).data?.pending) return false;
    } catch (err) {
      console.error("Cancel failed:", err);
      if (onlyQueued) return false;
    }
    job.cancelled = true;
    await failJob(job, "Cancelled — re-run from History any time.");
  });
}

// --- live preview frames (ComfyUI latent previews) ------------------------------
// One EventSource for the whole page: the server tags each ping with the promptId, so
// however many runs are queued they share this stream. Only the ping crosses it; the
// frame itself is fetched as a plain JPEG, so a tab that doesn't own the run pays
// nothing for it.
let previewES = null;
let previewDead = false; // 401 / route missing — stop trying for this page load

function ensurePreviewStream() {
  if (previewES || previewDead || previewMethod === "off") return;
  const es = (previewES = new EventSource("/api/comfy/preview-stream"));
  es.addEventListener("message", (ev) => {
    let d;
    try {
      d = JSON.parse(ev.data);
    } catch {
      return;
    }
    // Route by promptId: frames for another tab's run — or for a prompt queued
    // straight from ComfyUI's own UI — simply match nothing here.
    const live = [...liveStatus.values()].find(
      (l) => l.isComfy && l.promptId === d.promptId,
    );
    if (!live) return;
    const url = `/api/comfy/preview?promptId=${encodeURIComponent(d.promptId)}&seq=${d.seq}`;
    // An animated run pings once per preview frame. Every frame is fetched, so
    // moving the nth-frame selector mid-run has them all to choose from.
    if (Number.isInteger(d.index))
      live.setPreviewFrame(d.index, d.seq, `${url}&index=${d.index}`);
    else if (d.video) live.setPreviewVideo(url);
    else live.setPreview(url);
  });
  es.addEventListener("error", () => {
    // Per spec a non-2xx response closes the stream for good (signed out, or a server
    // without the route) — accept that and go quiet. A merely dropped connection
    // reconnects on its own and doesn't land here as CLOSED.
    if (es.readyState === EventSource.CLOSED) {
      previewDead = true;
      previewES = null;
    }
  });
}

function closePreviewStream() {
  if (previewES) {
    previewES.close();
    previewES = null;
  }
}

// `prompt`: the text to send — the textarea's, or an active saved prompt's export.
function collectInput(resolved, prompt = promptEl.value) {
  prompt = String(prompt).trim();
  const durEl = document.getElementById("duration");
  if (isSeedream()) {
    const input = {
      model: modelSelect.value,
      prompt,
      aspect_ratio: aspectSelect.value,
      nsfw_checker: document.getElementById("nsfw_checker").checked,
    };
    if (isSeedream55()) {
      input.size = qualitySelect.value;
      input.background = document.getElementById("background").value;
    } else input.quality = qualitySelect.value;
    if (isI2I()) input.image_urls = resolved.image;
    if (hasImageFormat())
      input.output_format = document.getElementById("output_format").value;
    return input;
  }
  // MiniMax H3: a much smaller parameter set than Seedance — no generate_audio
  // (audio is native), web_search, nsfw_checker, output_format or return_last_frame,
  // and each mode accepts only its own reference fields.
  if (isH3()) {
    const input = {
      model: modelSelect.value,
      prompt,
      duration: Number(durEl.value),
      resolution: resolutionSelect.value,
    };
    if (isH3I2V()) {
      // image-to-video takes a first and/or last frame, and no aspect_ratio.
      if (resolved.firstFrame?.[0])
        input.first_frame_url = resolved.firstFrame[0];
      if (resolved.lastFrame?.[0]) input.last_frame_url = resolved.lastFrame[0];
    } else {
      input.aspect_ratio = aspectSelect.value;
    }
    if (isH3Ref()) {
      input.reference_image_urls = resolved.image;
      input.reference_video_urls = resolved.video;
      input.reference_audio_urls = resolved.audio;
    }
    return input;
  }
  // Kling 4.5: prompt, duration and resolution; text-to-video adds aspect_ratio,
  // image-to-video the frames. Audio is always generated — there's no switch.
  if (isKling45()) {
    const input = {
      model: modelSelect.value,
      prompt,
      duration: Number(durEl.value),
      resolution: resolutionSelect.value,
    };
    if (isKling45I2V()) {
      if (resolved.firstFrame?.[0]) input.first_frame_url = resolved.firstFrame[0];
      if (resolved.lastFrame?.[0]) input.last_frame_url = resolved.lastFrame[0];
    } else {
      input.aspect_ratio = aspectSelect.value;
    }
    return input;
  }
  // Kling 4.0: its own field names, and no audio/web_search/nsfw switches.
  if (isKling()) {
    const input = {
      model: modelSelect.value,
      prompt,
      duration: Number(durEl.value),
      resolution: resolutionSelect.value,
      aspect_ratio: aspectSelect.value,
    };
    if (isKlingKey()) {
      if (resolved.firstFrame?.[0])
        input.first_frame_url = resolved.firstFrame[0];
      input.keyframe_urls = resolved.image;
      if (resolved.lastFrame?.[0]) input.last_frame_url = resolved.lastFrame[0];
    } else {
      input.image_urls = resolved.image;
      input.video_urls = resolved.video;
      // reference audio goes in as named voices (`audio_N` is a reserved name)
      input.voices = (resolved.audio || []).map((audio_url, i) => ({
        name: `voice_${i + 1}`,
        audio_url,
      }));
      if (resolved.video?.length || lists.video.localIds().length)
        input.keep_original_sound =
          document.getElementById("keep_original_sound").checked;
    }
    return input;
  }
  // Wan 3.0: Seedance's reference/frame fields, but `audio` for the soundtrack switch
  // and no web_search. `resolved` is already mode-gated, so frames and references
  // never travel together.
  if (isWanFamily()) {
    const input = {
      model: modelSelect.value,
      prompt,
      reference_image_urls: resolved.image,
      reference_video_urls: resolved.video,
      reference_audio_urls: resolved.audio,
      audio: document.getElementById("generate_audio").checked,
      resolution: resolutionSelect.value,
      aspect_ratio: aspectSelect.value,
      duration: Number(durEl.value),
      nsfw_checker: document.getElementById("nsfw_checker").checked,
    };
    if (resolved.firstFrame?.[0]) input.first_frame_url = resolved.firstFrame[0];
    if (resolved.lastFrame?.[0]) input.last_frame_url = resolved.lastFrame[0];
    // HappyWan adds the output container and, in reference mode, what to do with the
    // references. An edit takes its length from the source video (duration -1), and
    // edit and extend its shape.
    if (isHappyWan()) {
      input.output_format = document.getElementById("output_format").value;
      const task = happyWanTask();
      if (!usesFrames()) input.reference_task_type = task;
      if (task === "edit") input.duration = -1;
      if (task === "edit" || task === "extend") input.aspect_ratio = "adaptive";
    }
    return input;
  }
  const input = {
    model: modelSelect.value,
    prompt,
    reference_image_urls: resolved.image,
    reference_video_urls: resolved.video,
    reference_audio_urls: resolved.audio,
    generate_audio: document.getElementById("generate_audio").checked,
    resolution: document.getElementById("resolution").value,
    aspect_ratio: document.getElementById("aspect_ratio").value,
    duration: Number(durEl.value),
    web_search:
      document.getElementById("web_search").checked &&
      !(webSearchT2VOnly() && hasActiveMedia()),
    nsfw_checker: document.getElementById("nsfw_checker").checked,
  };
  // Start/end keyframes — all Seedance video models. `resolved` is already
  // mode-gated (empty unless the frames toggle is active), so these never coexist
  // with reference_image_urls.
  if (resolved.firstFrame?.[0]) input.first_frame_url = resolved.firstFrame[0];
  if (resolved.lastFrame?.[0]) input.last_frame_url = resolved.lastFrame[0];
  // 2.5-only extras: output format + last-frame return.
  if (is25()) {
    input.output_format = document.getElementById("output_format").value;
    input.return_last_frame =
      document.getElementById("return_last_frame").checked;
    if (seedanceDraft()) {
      input.draft = true;
      input.resolution = "480p";
      input.return_last_frame = false;
    }
  }
  return input;
}

// A reference URL that isn't uploaded yet. The request is built from the form at click
// time with these in place of URLs (REF_TOKEN + "kind:index"), and fillRefs swaps in the
// hosted URLs after the upload — so changing the model or settings while references
// upload can't change what is sent.
const REF_TOKEN = "\u0000ref:";

// `input` with its REF_TOKENs replaced from `urls` ({kind: [url]}). With no `urls`,
// they're dropped instead — the History copy, which keeps no hosted URLs — along with
// any object built around one (e.g. a Kling voice).
function fillRefs(input, urls) {
  const fill = (v) => {
    if (typeof v === "string" && v.startsWith(REF_TOKEN)) {
      const [kind, i] = v.slice(REF_TOKEN.length).split(":");
      return urls ? urls[kind][i] : undefined;
    }
    if (Array.isArray(v)) return v.map(fill).filter((x) => x !== undefined);
    if (v && typeof v === "object") {
      const out = {};
      for (const [k, x] of Object.entries(v)) {
        const f = fill(x);
        if (f === undefined) return undefined;
        out[k] = f;
      }
      return out;
    }
    return v;
  };
  const out = {};
  for (const [k, v] of Object.entries(input)) {
    const f = fill(v);
    if (f !== undefined) out[k] = f;
  }
  return out;
}

// --- submit / generate --------------------------------------------------------
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (noModel()) return setError("Choose a model first.");

  // Local ComfyUI workflows have their own submit path (no kie.ai uploads/credits).
  if (isComfy()) {
    submitComfy();
    return;
  }
  if (isUpscale()) {
    submitUpscaleForm();
    return;
  }
  saveKieForm(); // also what a Re-import or a saved prompt filled in, not just edits
  // Pinned now, so switching tabs (or the active prompt) mid-upload can't change the run.
  const plan = savedRunPlan();
  if (!plan) return submitKieRuns(null, [{ text: promptEl.value, duration: null }]);
  // A saved prompt, with its own references, loaded, checked and uploaded.
  submitKieRuns(plan[0].prompt, plan);
});

// Submit the runs of one prompt to kie.ai (×N each): `fromSaved` is the saved prompt
// they come from (its references are loaded into the form first), or null for the
// Prompt tab's text. Resolves false when the form can't be submitted as it is.
async function submitKieRuns(fromSaved, plan) {
  const notes = loadPlanRunMedia({ ...plan[0], prompt: fromSaved });
  const mediaNotes = notes;
  const fail = (msg) => {
    setError([...notes, msg].join("\n"));
    return false;
  };

  if (allItems().some((i) => i.status === "saving"))
    return fail("Some files are still saving — wait a moment and try again.");
  if (allItems().some((i) => i.status === "error"))
    return fail("Remove the failed file(s) before generating.");
  if (isI2I() && !lists.image.items.some((i) => i.status === "ready"))
    return fail("Seedream image-to-image needs at least one reference image.");
  if (isSeedream55()) {
    if (qualitySelect.value === "3K" && aspectSelect.value === "auto")
      return fail("Seedream 5.5 at 3K needs a fixed aspect ratio — pick one instead of auto.");
    if (
      document.getElementById("background").value === "transparent" &&
      outputFormatSelect.value !== "png"
    )
      return fail("A transparent background needs PNG output — switch Format to PNG.");
    if (isI2I() && lists.image.items.filter((i) => i.status === "ready").length > 10)
      return fail("Seedream 5.5 takes at most 10 input images.");
  }
  const ready = (kind) => lists[kind].items.some((i) => i.status === "ready");
  if (isH3I2V() && !ready("firstFrame") && !ready("lastFrame"))
    return fail("MiniMax H3 image-to-video needs a first frame, a last frame, or both.");
  // The API rejects a reference-to-video run carrying only audio.
  if (isH3Ref() && !ready("image") && !ready("video"))
    return fail("MiniMax H3 reference-to-video needs at least one reference image or video.");
  if (isKling45I2V() && !ready("firstFrame"))
    return fail("Kling 4.5 image-to-video needs a first frame (the last frame is optional).");
  if (isKlingKey()) {
    // Total frames (first + middle + last) are capped by the duration.
    const secs = Number(document.getElementById("duration").value) || 5;
    const cap = secs >= 9 ? 10 : secs + 1;
    const frames = ["firstFrame", "lastFrame", "image"].reduce(
      (n, k) => n + lists[k].items.filter((i) => i.status === "ready").length,
      0,
    );
    if (frames > cap)
      return fail(
        `Kling 4.0 takes at most ${cap} frames in total (first + middle + last) for a ${secs}s video.`,
      );
  }
  if (isKlingRef()) {
    const n = ["image", "video", "audio"].reduce(
      (a, k) => a + lists[k].items.filter((i) => i.status === "ready").length,
      0,
    );
    if (n > 15)
      return fail(
        "Kling 4.0 takes at most 15 references in total (images, videos and voices).",
      );
  }
  if (
    framesExcludeAllRefs() &&
    !isHappyWan() && // takes a last frame on its own
    usesFrames() &&
    ready("lastFrame") &&
    !ready("firstFrame")
  )
    return fail(
      `${videoModelLabel(modelSelect.value)} can't take a last frame on its own — add a first frame too.`,
    );
  // Wan 3.0 caps reference video + output at 30s combined.
  if (isWan() && usesRefMedia()) {
    const secs = Number(document.getElementById("duration").value) || 0;
    if (secs > 0 && refVideoSeconds() + secs > 30)
      return fail(
        `Wan 3.0 caps reference video + output at 30s — ${Math.round(refVideoSeconds())}s of video leaves at most ${Math.max(0, Math.floor(30 - refVideoSeconds()))}s of output.`,
      );
  }
  if (isHappyWan() && usesRefMedia()) {
    const task = happyWanTask();
    const videos = lists.video.items.filter((i) => i.status === "ready").length;
    // Edit and extend work on one video.
    if ((task === "edit" || task === "extend") && videos !== 1)
      return fail(
        `HappyWan's "${task}" works on exactly one reference video — ${videos ? `there are ${videos}` : "add one"}.`,
      );
    // Reference video + output is capped at 90s combined (an edit's output is about
    // as long as its video).
    const secs = task === "edit" ? refVideoSeconds() : Number(document.getElementById("duration").value) || 0;
    if (refVideoSeconds() + secs > 90)
      return fail(
        `HappyWan caps reference video + output at 90s — ${Math.round(refVideoSeconds())}s of video leaves at most ${Math.max(0, Math.floor(90 - refVideoSeconds()))}s of output.`,
      );
  }
  // Too many references, or too much reference video, is rejected by the API.
  if (isSeedanceVideo() || isH3Ref() || isKling() || isWanFamily()) {
    const lim = refLimits();
    const count = (kind) =>
      lists[kind].items.filter((i) => i.status === "ready").length;
    const over = [
      usesRefImages() && count("image") > lim.image && `${lim.image} images`,
      usesRefMedia() && count("video") > lim.video && `${lim.video} videos`,
      usesRefMedia() && count("audio") > lim.audio && `${lim.audio} audio files`,
    ].filter(Boolean);
    if (over.length)
      return fail(`This model takes at most ${over.join(", ")} as references.`);
    // Wait for any still-probing files so lengths/sizes below are known.
    if (usesRefMedia())
      await Promise.all(
        ["video", "audio"].flatMap((k) =>
          lists[k].items.map((i) => i.probed).filter(Boolean),
        ),
      );
    if (usesRefMedia() && refVideoSeconds() > lim.secs)
      return fail(
        `Reference videos total ${Math.round(refVideoSeconds())}s — this model's limit is ${lim.secs}s.`,
      );
    // Per-file length / size / frame size.
    if (usesRefMedia()) {
      const problems = refFileProblems();
      if (problems.length) return fail(problems.join("\n"));
    }
  }
  // Wildcards: each run of a ×N batch gets its own picks.
  let runs;
  try {
    runs = plan.flatMap((r) =>
      Array.from({ length: queueCount() }, () => ({
        ...r,
        prompt: resolveWildcards(r.text),
      })),
    );
  } catch (err) {
    return fail(err.message || String(err));
  }
  // kie.ai's own message for this is just "This field is required".
  if (isKling() && runs.some((r) => !r.prompt.trim()))
    return fail("Kling 4.0 needs a prompt.");
  // Kling 4.5 image-to-video may run without one (it animates the frame).
  if (isKling45T2V() && runs.some((r) => !r.prompt.trim()))
    return fail("Kling 4.5 text-to-video needs a prompt.");
  if (isKling45() && runs.some((r) => kling45PromptLoad(r.prompt) > 1))
    return fail(
      "This prompt is too long for Kling 4.5: it takes 52,000 English characters or 22,000 in other scripts, and mixed text counts both ways.",
    );
  if (isSeedream55() && runs.some((r) => r.prompt.trim().length < 5))
    return fail("Seedream 5.5 needs a prompt of at least 5 characters.");
  const longest = runs.reduce((a, r) => (r.prompt.length > a.prompt.length ? r : a));
  if (longest.prompt.length > promptCap()) {
    setError(
      `${fromSaved ? `Saved prompt “${fromSaved.title}”` : "Prompt"} is ${longest.prompt.length.toLocaleString()} characters` +
        `${longest.prompt.length !== longest.text.length ? " with its wildcards and variables filled in" : ""} — ` +
        `this model's limit is ${promptCap().toLocaleString()}.`,
    );
    return false;
  }

  hide(errorEl);
  if (mediaNotes.length) setError(mediaNotes.join("\n"));
  // Lock only for the upload→create window so a double-click can't double-submit
  // the same form. It re-enables once the task is created, freeing you to queue
  // another generation while this one keeps polling in the background.
  submitBtn.disabled = true;

  // Only the fields the active model actually sends are uploaded.
  const refMedia = usesRefMedia();
  const mediaLocalIds = {
    image: usesRefImages() ? lists.image.localIds() : [],
    video: refMedia ? lists.video.localIds() : [],
    audio: refMedia ? lists.audio.localIds() : [],
    firstFrame: usesFrames() ? lists.firstFrame.localIds() : [],
    lastFrame: usesFrames() ? lists.lastFrame.localIds() : [],
  };

  // The references to upload and every run's request, pinned now: the upload below
  // takes a while, and the form may change under it (a different model, settings or
  // references for the next run). Nothing after this point reads the form.
  const readyItems = (kind) => lists[kind].items.filter((i) => i.status === "ready");
  const refItems = {
    image: usesRefImages() ? readyItems("image") : [],
    video: refMedia ? readyItems("video") : [],
    audio: refMedia ? readyItems("audio") : [],
    firstFrame: usesFrames() ? readyItems("firstFrame") : [],
    lastFrame: usesFrames() ? readyItems("lastFrame") : [],
  };
  const refTokens = Object.fromEntries(
    Object.entries(refItems).map(([kind, items]) => [
      kind,
      items.map((_, i) => `${REF_TOKEN}${kind}:${i}`),
    ]),
  );
  const sends = runs.map((r) => collectInput(refTokens, r.prompt));

  // ×N: one batch of identical requests. Each run gets its own job, History card and
  // kie.ai task, but the reference media is uploaded once and shared by all of them.
  const count = runs.length;
  const storedInputFor = (i) => {
    const s = fillRefs(sends[i], null);
    if (fromSaved) s.savedPrompt = savedPromptStamp(fromSaved); // History only, not sent to kie.ai
    if (hasPromptTokens(runs[i].text)) s.promptTemplate = runs[i].text; // History only: Re-import restores the %tokens%
    // History only: each reference video's "use last N sec" (0 = whole clip), in order.
    const vt = refItems.video.map((it) => (it.localId && it.tailSec > 0 ? it.tailSec : 0));
    if (vt.some((t) => t > 0)) s.videoTails = vt;
    // History only: a list holding a History output (＋ Img ref) records its files in
    // order — those aren't among the gallery ids Re-run / Re-import restore from.
    const srcs = {};
    for (const [kind, items] of Object.entries(refItems)) {
      if (!items.some((it) => it.outputUrl)) continue;
      srcs[kind] = items.map((it) =>
        it.outputUrl ? { outputUrl: it.outputUrl, name: it.name }
        : it.localId ? { id: it.localId }
        : { url: it.remoteUrl },
      );
    }
    if (Object.keys(srcs).length) s.refSources = srcs;
    return s;
  };
  const projectId = activeProjectId; // pin now so a mid-run project switch can't misfile it
  const refSecs = refMedia ? refVideoSeconds() : 0;
  const jobs = [];

  // Create the pending History entries up front (before the upload), so every run has
  // a live card from the start. Their stored input has no hosted URLs yet — reference
  // counts come from mediaLocalIds — and the real (resolved) input is sent to the API.
  for (let i = 0; i < count; i++) {
    const job = {
      jobId: nextJobId++,
      taskId: null,
      input: storedInputFor(i),
      mediaLocalIds,
      balanceBefore: null,
      projectId,
      refSecs,
      startedAt: Date.now(),
    };
    job.historyId = await createHistoryEntry(
      job.input,
      null,
      job.mediaLocalIds,
      job.projectId,
      job.refSecs,
    );
    job.live = createLiveStatus(job);
    if (count > 1) job.live.setStatus(`Waiting (${i + 1} of ${count})…`);
    if (job.historyId) liveStatus.set(job.historyId, job.live);
    jobs.push(job);
  }
  loadHistory();
  const setAllStatus = (text) => jobs.forEach((j) => j.live.setStatus(text));

  // Host reference media on kie.ai now — nothing was sent when they were dropped.
  let resolved;
  try {
    if (Object.values(refItems).some((items) => items.length)) {
      setAllStatus(
        count > 1 ?
          `Uploading reference media (shared by ${count} runs)…`
        : "Uploading reference media…",
      );
    }
    // only the reference kinds the selected model+mode actually uses (2.5 forbids
    // mixing reference images with first/last frames), as pinned above
    resolved = {};
    for (const [kind, items] of Object.entries(refItems))
      resolved[kind] = items.length ? await lists[kind].resolve(items) : [];
  } catch (err) {
    const msg = err.message || "Failed to upload reference media.";
    for (const job of jobs) await failJob(job, msg);
    submitBtn.disabled = false;
    return false;
  }

  // Snapshot the balance so we can measure actual cost on completion. (With
  // overlapping runs this delta is unreliable; the per-task creditsConsumed
  // reported on completion is the primary source and stays accurate.)
  const balanceBefore = await loadCredits();

  try {
    // Create the tasks one after another, lightly spaced: kie.ai allows 20 new
    // requests per 10s and drops (doesn't queue) the rest; createTask also retries
    // on a 429. One task failing to create doesn't stop the rest of the batch.
    for (const [i, job] of jobs.entries()) {
      if (i > 0) await sleep(BATCH_CREATE_SPACING_MS);
      job.balanceBefore = balanceBefore;
      job.live.setStatus("Submitting…");
      try {
        // The real input (hosted URLs, this run's wildcard picks) for the API call.
        job.taskId = await createTask(fillRefs(sends[i], resolved), job.live);
        job.live.setStatus("Generating… this can take a few minutes.");
        await persistEntryTask(job); // let the server-side sweep finish it if this tab goes away
        pollJob(job);
      } catch (err) {
        await failJob(job, err.message || String(err));
      }
    }
  } finally {
    submitBtn.disabled = false;
  }
  return true;
}

// Turn a finished Seedance 2.5 draft into the final 1080p video. kie.ai takes only the
// draft's task id (plus format/checker); History keeps the draft's prompt and settings
// beside it so the new card reads like the run it came from.
async function finalizeSeedanceDraft(entry) {
  const src = entry.input || {};
  const send = {
    model: DRAFT_FINAL_MODEL,
    draft_task_id: entry.taskId,
    resolution: "1080p",
    output_format: src.output_format || "mp4",
    nsfw_checker: !!src.nsfw_checker,
  };
  const { draft, return_last_frame, ...rest } = src;
  const job = {
    jobId: nextJobId++,
    taskId: null,
    input: { ...rest, ...send, draftOf: entry.id },
    mediaLocalIds: entry.mediaLocalIds || { image: entry.imageLocalIds || [] },
    balanceBefore: null,
    projectId: entry.projectId || activeProjectId,
    refSecs: 0,
    startedAt: Date.now(),
  };
  job.historyId = await createHistoryEntry(
    job.input,
    null,
    job.mediaLocalIds,
    job.projectId,
    0,
  );
  job.live = createLiveStatus(job);
  if (job.historyId) liveStatus.set(job.historyId, job.live);
  loadHistory();
  try {
    job.balanceBefore = await loadCredits();
    job.live.setStatus("Submitting…");
    job.taskId = await createTask(send, job.live);
    job.live.setStatus("Finalizing the draft at 1080p… this can take a few minutes.");
    await persistEntryTask(job);
    pollJob(job);
  } catch (err) {
    await failJob(job, err.message || String(err));
  }
}

// Upscale one of a History card's videos with kie.ai's Video Upscaler. The result is
// a new card beside the source, keeping its prompt and settings (input.sourceInput
// is the source's own input, which Re-import / Re-run use).
async function upscaleVideo(entry, { url, index }, tier) {
  const t = UPSCALE_TIERS.find((x) => x.value === tier);
  if (!t) return;
  const secs = await mediaDuration(url);
  if (
    !confirm(
      `Upscale this video to ${t.label} with kie.ai's Video Upscaler?\n\nCost: ${upscaleCostText(secs, t)}.`,
    )
  )
    return;
  const src = entry.input || {};
  const { sourceInput: _nested, ...sourceInput } =
    src.model === UPSCALE_MODEL ? src.sourceInput || {} : src;
  await runUpscaleJob({
    input: {
      ...sourceInput,
      model: UPSCALE_MODEL,
      resolution: t.value,
      upscaleOf: entry.id,
      upscaleOfOutput: index,
      sourceInput,
    },
    mediaLocalIds: entry.mediaLocalIds || { image: entry.imageLocalIds || [] },
    projectId: entry.projectId || activeProjectId,
    tier: t,
    source: { outputUrl: url },
  });
}

// "about 45 credits (15.1 s × 3/s)", or the per-second rate when the length is unknown.
function upscaleCostText(secs, t) {
  return secs ?
      `about ${Math.round(secs * t.perSec * 10) / 10} credits (${secs.toFixed(1)} s × ${t.perSec}/s)`
    : `${t.perSec} credits per second of video`;
}

// The Video Upscaler picked in the model list: upscale the form's one video (the
// video field, which takes uploads, Gallery picks and History "＋ Video ref").
async function submitUpscaleForm() {
  const items = lists.video.items;
  if (items.some((i) => i.status === "saving"))
    return setError("The video is still saving — wait a moment and try again.");
  if (items.some((i) => i.status === "error"))
    return setError("Remove the failed file before upscaling.");
  const ready = items.filter((i) => i.status === "ready");
  if (ready.length !== 1)
    return setError(
      ready.length ?
        "The upscaler takes one video at a time — remove the others."
      : "Add a video to upscale.",
    );
  hide(errorEl);
  saveKieForm();
  const item = ready[0];
  const t =
    UPSCALE_TIERS.find((x) => x.value === resolutionSelect.value) || UPSCALE_TIERS[1];
  const tail = item.localId && item.tailSec > 0 ? item.tailSec : 0;
  const source =
    item.remoteUrl ? { remoteUrl: item.remoteUrl }
    : item.outputUrl ? { outputUrl: item.outputUrl }
    : { id: item.localId, ...(tail ? { tailSec: tail } : {}) };
  const name = item.name && !/^https?:/.test(item.name) ? item.name : "video";
  submitBtn.disabled = true;
  try {
    await runUpscaleJob({
      input: {
        model: UPSCALE_MODEL,
        resolution: t.value,
        prompt: `Upscale ${name}${tail ? ` (last ${tail}s)` : ""} to ${t.label}`,
      },
      mediaLocalIds: { video: item.localId ? [item.localId] : [] },
      projectId: activeProjectId,
      tier: t,
      source,
    });
  } finally {
    submitBtn.disabled = false;
  }
}

// Create the pending History entry, host the video on kie.ai (a public URL goes as
// is), and start the upscale task. `source` is { outputUrl } | { id, tailSec? } |
// { remoteUrl }.
async function runUpscaleJob({ input, mediaLocalIds, projectId, tier, source }) {
  const job = {
    jobId: nextJobId++,
    taskId: null,
    input,
    mediaLocalIds,
    balanceBefore: null,
    projectId,
    refSecs: 0,
    startedAt: Date.now(),
  };
  job.historyId = await createHistoryEntry(input, null, mediaLocalIds, projectId, 0);
  job.live = createLiveStatus(job);
  if (job.historyId) liveStatus.set(job.historyId, job.live);
  loadHistory();
  try {
    let videoUrl = source.remoteUrl;
    if (!videoUrl) {
      job.live.setStatus("Uploading the video to kie.ai…");
      const res = await fetch("/api/upscale/host", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(source),
      });
      const host = await res.json().catch(() => ({}));
      if (!res.ok || !host.hostedUrl)
        throw new Error(host.msg || `Upload failed (${res.status})`);
      videoUrl = host.hostedUrl;
    }
    job.balanceBefore = await loadCredits();
    job.live.setStatus("Submitting…");
    job.taskId = await createTask(
      { model: UPSCALE_MODEL, video_url: videoUrl, resolution: tier.value },
      job.live,
    );
    job.live.setStatus(`Upscaling to ${tier.label}… this can take several minutes.`);
    await persistEntryTask(job);
    pollJob(job);
  } catch (err) {
    await failJob(job, err.message || String(err));
  }
}

// A video file's length in seconds from its metadata (null if it can't be read).
function mediaDuration(url) {
  return new Promise((resolve) => {
    const v = document.createElement("video");
    v.preload = "metadata";
    let settled = false;
    const done = (d) => {
      if (settled) return;
      settled = true;
      v.removeAttribute("src");
      v.load();
      resolve(d);
    };
    v.onloadedmetadata = () => done(Number.isFinite(v.duration) ? v.duration : null);
    v.onerror = () => done(null);
    setTimeout(() => done(null), 8000);
    v.src = url;
  });
}

const BATCH_CREATE_SPACING_MS = 400; // ~2.5 creates/s — well inside 20 per 10s

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// POST /api/create, retrying on HTTP 429 — kie.ai's one hard limit is 20 new
// requests / 10s, and rejected requests are NOT queued, so we back off and retry.
const RATE_LIMIT_RETRIES = 5;
const RATE_LIMIT_BACKOFF_MS = 6000;
async function createTask(input, live) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch("/api/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    const data = await res.json().catch(() => ({}));

    if (res.status === 429 && attempt < RATE_LIMIT_RETRIES) {
      live.setStatus(
        `Rate-limited — retrying (${attempt + 1}/${RATE_LIMIT_RETRIES})…`,
      );
      await sleep(RATE_LIMIT_BACKOFF_MS);
      continue;
    }
    if (!res.ok || data.code !== 200 || !data.data?.taskId) {
      throw new Error(data.msg || `Request failed (${res.status})`);
    }
    return data.data.taskId;
  }
}

async function pollJob(job) {
  const { taskId, balanceBefore } = job;
  let data;
  try {
    const res = await fetch(`/api/status?taskId=${encodeURIComponent(taskId)}`);
    data = await res.json();
    if (res.status >= 400 && res.status < 500) {
      // 4xx means the task is gone/invalid — terminal.
      await failJob(job, data.msg || `Status check failed (${res.status})`);
      return;
    }
    if (!res.ok || data.code !== 200)
      throw new Error(data.msg || `Status check failed (${res.status})`);
  } catch {
    // Transient (network / 5xx) — leave the entry pending and retry.
    setTimeout(() => pollJob(job), POLL_INTERVAL_MS);
    return;
  }

  const state = data.data?.state;
  if (state === "success") {
    finishLive(job);
    const url = JSON.parse(data.data.resultJson || "{}").resultUrls?.[0];
    if (!url)
      return failJob(job, "Task succeeded but no result URL was returned.");

    // Prefer the API's exact per-task cost (creditsConsumed on recordInfo); fall
    // back to the balance delta for older responses (unreliable when runs overlap).
    const balanceAfter = await loadCredits(); // also refreshes the header balance
    let cost = null;
    const reported = Number(data.data.creditsConsumed);
    if (Number.isFinite(reported) && reported > 0) cost = reported;
    else if (
      typeof balanceBefore === "number" &&
      typeof balanceAfter === "number"
    ) {
      const delta = balanceBefore - balanceAfter;
      if (delta > 0) cost = delta;
    }
    await attachHistoryResult(job, url, cost); // downloads, marks done, refreshes History
    return;
  }
  if (state === "fail") {
    await failJob(
      job,
      data.data?.failMsg ||
        `Generation failed (code ${data.data?.failCode ?? "?"}).`,
    );
    return;
  }
  setTimeout(() => pollJob(job), POLL_INTERVAL_MS);
}

// --- history -------------------------------------------------------------------
// Create a PENDING history entry at submit time so the prompt/settings are saved
// immediately — a run that later fails, stalls, or is cancelled won't lose them.
// Returns the new entry's id (to attach the output to on success).
async function createHistoryEntry(
  input,
  taskId,
  mediaLocalIds,
  projectId,
  refSecs,
) {
  try {
    const res = await fetch("/api/history", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        input,
        taskId,
        mediaLocalIds,
        refVideoSeconds: typeof refSecs === "number" ? refSecs : 0,
        projectId: projectId || activeProjectId,
        imageLocalIds: mediaLocalIds?.image || [], // kept for older readers of history.json
      }),
    });
    const data = await res.json();
    loadHistory();
    return data.data?.id || null;
  } catch (err) {
    console.error("Failed to create history entry:", err);
    return null;
  }
}

// Attach the finished output to a pending entry (downloads the file). Falls back
// to a fresh save if there's no pending id (e.g. a job resumed from a reload
// predating the pending entry).
// Returns the saved local file path (/video/…) so callers can preview the
// downloaded copy instead of the source URL (ComfyUI's /view URL doesn't render a
// reliable inline poster; the local file does).
// `result` is one URL (kie.ai) or an array of URLs (a ComfyUI batch can return
// several files). All are downloaded server-side; the first mirrors resultUrl.
async function attachHistoryResult(job, result, costCredits, runtimeMs) {
  const resultUrls = Array.isArray(result) ? result : [result].filter(Boolean);
  const resultUrl = resultUrls[0] || null;
  try {
    let entry = null;
    if (job.historyId) {
      const r = await fetch(`/api/history/${job.historyId}/result`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resultUrls, resultUrl, costCredits, runtimeMs }),
      });
      entry = (await r.json().catch(() => ({})))?.data;
    } else {
      const r = await fetch("/api/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          input: job.input,
          taskId: job.taskId,
          resultUrl,
          costCredits,
          mediaLocalIds: job.mediaLocalIds,
          refVideoSeconds: typeof job.refSecs === "number" ? job.refSecs : 0,
          projectId: job.projectId || activeProjectId,
          imageLocalIds: job.mediaLocalIds?.image || [],
          startedAt: job.startedAt || null,
        }),
      });
      entry = (await r.json().catch(() => ({})))?.data;
    }
    loadHistory();
    return entry?.localVideo || null;
  } catch (err) {
    console.error("Failed to save history result:", err);
    return null;
  }
}

let lastHistoryLinkKey = "";
async function loadHistory() {
  try {
    const res = await fetch("/api/history");
    const data = await res.json();
    historyEntries = data.data || [];
    renderHistory(historyEntries);
    updateEstimate();
    // A run generated from a saved prompt links itself when its output lands — or a
    // linked run just finished — so the saved-prompt cards need a fresh look.
    const linkKey = historyEntries
      .filter(
        (e) =>
          e.savedPromptLinked || savedPrompts.some((p) => p.historyId === e.id),
      )
      .map((e) => `${e.id}:${e.status}`)
      .join();
    if (linkKey !== lastHistoryLinkKey) {
      lastHistoryLinkKey = linkKey;
      loadSavedPrompts();
    }
  } catch (err) {
    console.error("Failed to load history:", err);
  }
}

// The entries of the project picked in the History filter (all of them for "all").
function historyOfProject(entries) {
  const filter = historyFilter.value || "all";
  return filter === "all" ? entries : (
      entries.filter((e) => (e.projectId || "default") === filter)
    );
}

// --- History: select many cards to move to another project or delete -----------
// ☑ Select puts a checkbox on each card; a tap anywhere on a card that isn't one of
// its controls toggles it too (Shift-click for a range). The bar under the list
// selects the page or everything the filter shows, and moves or deletes the lot. Runs
// still generating can't be picked — their card is rewritten when they finish.
let histSelecting = false;
const histSelected = new Set();
let histSelAnchor = null;
let histVisibleIds = []; // pickable ids in display order (every page)
let histPageIds = [];
const histSelectToggle = document.getElementById("histSelectToggle");
const histSelectBar = document.getElementById("histSelectBar");
const histSelCount = document.getElementById("histSelCount");
const histSelMove = document.getElementById("histSelMove");
const histSelDelete = document.getElementById("histSelDelete");
const histPickable = (e) => e.status !== "pending";

// Called from renderHistory: drop picks the filter no longer shows, refresh the bar.
function renderHistorySelection(visible) {
  const pickable = visible.filter(histPickable);
  histVisibleIds = pickable.map((e) => e.id);
  const start = (historyPage - 1) * HISTORY_PAGE_SIZE;
  histPageIds = visible
    .slice(start, start + HISTORY_PAGE_SIZE)
    .filter(histPickable)
    .map((e) => e.id);
  const shown = new Set(histVisibleIds);
  for (const id of histSelected) if (!shown.has(id)) histSelected.delete(id);
  histSelectToggle.textContent = histSelecting ? "✓ Done selecting" : "☑ Select";
  histSelectBar.classList.toggle("hidden", !histSelecting);
  document.getElementById("histSelAll").textContent = `All (${histVisibleIds.length})`;
  updateHistSelBar();
}

function updateHistSelBar() {
  const n = histSelected.size;
  histSelCount.textContent = `${n} selected`;
  histSelMove.innerHTML = "";
  const ph = new Option(n ? `⇄ Move ${n} to…` : "⇄ Move to…", "", true, true);
  ph.disabled = true;
  histSelMove.appendChild(ph);
  const filter = historyFilter.value || "all";
  histSelMove.appendChild(new Option("📂 Browse projects…", "__browse"));
  histSelMove.appendChild(new Option("＋ New project…", "__new"));
  fillProjectOptions(histSelMove, {
    exclude: filter === "all" ? undefined : filter,
    label: (p) => `📁 ${p.name}`,
  });
  histSelMove.disabled = !n;
  histSelDelete.textContent = n ? `🗑 Delete ${n}` : "🗑 Delete";
  histSelDelete.disabled = !n;
}

// Reflect the picks on the cards already drawn (no full re-render).
function syncHistPicks() {
  for (const card of historyEl.querySelectorAll(".hist-card.hist-selectable")) {
    const on = histSelected.has(card.dataset.id);
    card.classList.toggle("hist-selected", on);
    const cb = card.querySelector(".hist-pick input");
    if (cb) cb.checked = on;
  }
  updateHistSelBar();
}

function toggleHistPick(id, range) {
  const on = !histSelected.has(id);
  let ids = [id];
  const a = histVisibleIds.indexOf(histSelAnchor);
  const b = histVisibleIds.indexOf(id);
  if (range && a >= 0 && b >= 0)
    ids = histVisibleIds.slice(Math.min(a, b), Math.max(a, b) + 1);
  for (const x of ids) {
    if (on) histSelected.add(x);
    else histSelected.delete(x);
  }
  histSelAnchor = id;
  syncHistPicks();
}

function setHistSelecting(on) {
  histSelecting = on;
  if (!on) histSelected.clear();
  histSelAnchor = null;
  renderHistory(historyEntries);
}
histSelectToggle.addEventListener("click", () => setHistSelecting(!histSelecting));
document
  .getElementById("histSelDone")
  .addEventListener("click", () => setHistSelecting(false));
document.getElementById("histSelPage").addEventListener("click", () => {
  for (const id of histPageIds) histSelected.add(id);
  syncHistPicks();
});
document.getElementById("histSelAll").addEventListener("click", () => {
  for (const id of histVisibleIds) histSelected.add(id);
  syncHistPicks();
});
document.getElementById("histSelNone").addEventListener("click", () => {
  histSelected.clear();
  syncHistPicks();
});

// In select mode a click on a card (but not on one of its controls) picks it.
historyEl.addEventListener(
  "click",
  (e) => {
    if (!histSelecting) return;
    const card = e.target.closest(".hist-card.hist-selectable");
    if (!card) return;
    const onPick = e.target.closest(".hist-pick");
    if (
      !onPick &&
      e.target.closest("button, a, select, input, textarea, summary, label, [contenteditable]")
    )
      return;
    // The checkbox itself must keep its default (cancelling it would undo the tick);
    // anywhere else, cancel it so the label doesn't send a second click to the box.
    if (e.target.type !== "checkbox") e.preventDefault();
    e.stopPropagation();
    toggleHistPick(card.dataset.id, e.shiftKey);
  },
  true,
);

// "📂 Browse projects…" picks the destination in the Projects window; "＋ New
// project…" opens its New project form (a name, and a folder picked in the tree).
histSelMove.addEventListener("change", () => {
  const choice = histSelMove.value;
  const n = histSelected.size;
  if (!choice || !n) return;
  if (choice === "__browse") {
    updateHistSelBar();
    openProjectBrowser(
      (projectId) => moveHistSelection({ projectId }),
      `Move ${n} card${n === 1 ? "" : "s"} to…`,
    );
  } else if (choice === "__new") {
    // The Projects window's New project form, starting in the folder of the project
    // the cards are filtered to (or the active one).
    updateHistSelBar();
    const filter = historyFilter.value || "all";
    const here = projects.find((p) => p.id === (filter === "all" ? activeProjectId : filter));
    openProjectBrowser(
      (projectId) => moveHistSelection({ projectId }),
      `Move ${n} card${n === 1 ? "" : "s"} to a new project`,
    );
    startPbCreate(here && projectFolderId(here));
  } else moveHistSelection({ projectId: choice });
});

async function moveHistSelection({ projectId, newProject }) {
  const ids = [...histSelected];
  if (!ids.length) return;
  histSelMove.disabled = true;
  histSelCount.textContent = `Moving ${ids.length}…`;
  try {
    const res = await fetch("/api/history/move", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids, projectId, newProject }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.msg || "Move failed");
    const { failed = [] } = data.data || {};
    if (newProject || !projects.some((p) => p.id === projectId))
      await loadProjects(); // it (and maybe its folders) is new
    histSelected.clear();
    for (const id of failed) histSelected.add(id); // left picked, to try again
    if (failed.length)
      alert(
        `${failed.length} card(s) couldn't be moved — a file may be in use (playing?). They're still selected; try again.`,
      );
  } catch (err) {
    alert(err.message || String(err));
  }
  await loadHistory();
}

// Same confirmation rules as a card's own 🗑: Ctrl (or ⌘) + click skips it, and so
// does a selection of nothing but cancelled/failed cards (they have no files).
histSelDelete.addEventListener("click", async (e) => {
  const ids = [...histSelected];
  if (!ids.length) return;
  const picked = historyEntries.filter((x) => histSelected.has(x.id));
  const skipConfirm = e.ctrlKey || e.metaKey || picked.every(isUnfinished);
  const what = ids.length === 1 ? "this history item" : `these ${ids.length} history items`;
  if (
    !skipConfirm &&
    !confirm(`Delete ${what}? This also removes their saved output files and can't be undone.`)
  )
    return;
  histSelDelete.disabled = true;
  histSelMove.disabled = true;
  histSelCount.textContent = `Deleting ${ids.length}…`;
  try {
    const res = await fetch("/api/history/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids }),
    });
    if (!res.ok)
      throw new Error((await res.json().catch(() => ({}))).msg || "Delete failed");
    histSelected.clear();
    historySlideNext = true;
  } catch (err) {
    alert(err.message || String(err));
  }
  await loadHistory();
});

// A cancelled or failed run: no output, so nothing but the card goes on delete.
const isUnfinished = (e) =>
  e.status === "failed" && !e.localVideo && !e.resultUrl && !e.outputs?.length;

// The history entries the current filter keeps, in display order — shared by
// the rendered list and the lightbox's ‹ › navigation so they stay in sync.
// Then the "Filter:" chips: no "out" tag may be on a card, and every "in" tag must
// be — except Video/Image, where "in" on both means either. "cancelled" isn't a
// card tag — it matches failed/cancelled runs (both land on status "failed"), so
// it's added here rather than in entryTags.
// Runs still generating or queued stay in view whatever project is picked, so a
// switch of project doesn't hide what's in flight.
const inOtherProject = (e) => {
  const filter = historyFilter.value || "all";
  return filter !== "all" && (e.projectId || "default") !== filter;
};
// Output size in megapixels, best-effort from the inputs — mirrors server.js
// entryMegapixels (width×height, else a megapixels value, else a kie.ai resolution
// tier at its nominal 16:9 area). null when unknown.
const KIE_RES_MP = {
  "480p": 0.41, "720p": 0.92, "1080p": 2.07, "4k": 8.29,
  "480P": 0.41, "720P": 0.92, "1080P": 2.07, "768P": 1.05, "2K": 3.69,
};
function entryMegapixels(input) {
  const v = input?.values || {};
  const w = Number(v.width);
  const h = Number(v.height);
  if (w > 0 && h > 0) return (w * h) / 1e6;
  const mp = Number(v.megapixels);
  if (mp > 0) return mp;
  const r = input?.resolution;
  return r && KIE_RES_MP[r] != null ? KIE_RES_MP[r] : null;
}
function filterHistory(entries) {
  const byProject = entries.filter((e) => {
    if (e.status === "pending") return true;
    if (inOtherProject(e)) return false;
    if (histMinMp > 0) {
      const mp = entryMegapixels(e.input);
      if (mp != null && mp < histMinMp) return false;
    }
    return true;
  });
  const chips = Object.entries(histTagFilter).map(([t, s]) => [t.toLowerCase(), s]);
  if (!chips.length) return byProject;
  const kindsIn = chips.filter(([t, s]) => s === "in" && (t === "video" || t === "image"));
  return byProject.filter((e) => {
    const tags = new Set(entryTags(e).map((t) => t.toLowerCase()));
    if (e.status === "failed") tags.add("cancelled");
    if (kindsIn.length && !kindsIn.some(([t]) => tags.has(t))) return false;
    return chips.every(
      ([t, s]) =>
        s === "out" ? !tags.has(t)
        : t === "video" || t === "image" || tags.has(t),
    );
  });
}

// A history entry's tags: derived kind (image/video, only once there's an output)
// + the stored favorite/draft + the workflow's auto-tags stamped when the run finished.
function entryTags(entry) {
  const tags = [];
  const src = entry.localVideo || entry.resultUrl || "";
  if (src) {
    const input = entry.input || {};
    const isImg =
      (input.model || "").startsWith("comfy:") ?
        isImageFile(src)
      : isImageOutput(input.model);
    tags.push(isImg ? "image" : "video");
  }
  if (entry.favorite) tags.push("favorite");
  if (entry.draft) tags.push("draft");
  for (const t of Array.isArray(entry.tags) ? entry.tags : [])
    if (!tags.some((x) => x.toLowerCase() === String(t).toLowerCase()))
      tags.push(String(t));
  return tags;
}

// True if a saved-output URL/path points at a still image (used for ComfyUI,
// whose output medium isn't derivable from the model id).
const isImageFile = (u) => {
  if (!u) return false;
  let name = u;
  // ComfyUI /view URLs carry the real name in ?filename=…; read that when present.
  try {
    const f = new URL(u, location.origin).searchParams.get("filename");
    if (f) name = f;
  } catch {
    /* not a parseable URL — test the raw string */
  }
  return /\.(png|jpe?g|webp|gif|bmp)(\?|$)/i.test(name);
};

// A history entry's outputs as [{ resultUrl, localVideo }]. Newer entries carry an
// `outputs` array (a batch can be several); older/kie entries have the single
// resultUrl/localVideo, normalized here to a one-item list.
function entryOutputs(entry) {
  if (entry.outputs && entry.outputs.length) return entry.outputs;
  if (entry.localVideo || entry.resultUrl)
    return [{ resultUrl: entry.resultUrl, localVideo: entry.localVideo }];
  return [];
}

// kind/src/name for one output of an entry (for the lightbox / thumbnails).
function outputMedia(entry, out, index, total) {
  const input = entry.input || {};
  const src = out.localVideo || out.resultUrl; // localVideo is the saved output file
  const kind =
    (input.model || "").startsWith("comfy:") ?
      isImageFile(src) ? "image"
      : "video"
    : isImageOutput(input.model) ? "image"
    : "video";
  const name =
    total > 1 ? `${input.prompt || ""} (${index + 1}/${total})` : input.prompt;
  return { kind, src, name };
}

// Every output of every visible history entry, flattened — so the lightbox arrows
// step through all of them (including each image of a batch), not just one per entry.
function flattenHistoryOutputs() {
  const items = [];
  for (const entry of filterHistory(historyEntries)) {
    const outs = entryOutputs(entry);
    outs.forEach((o, i) => {
      const m = outputMedia(entry, o, i, outs.length);
      if (m.src) items.push(m);
    });
  }
  return items;
}

// Open one output full-size, with arrow navigation across every visible output.
function openHistoryLightbox(entry, outIndex = 0) {
  const outs = entryOutputs(entry);
  const target = outs[outIndex] || outs[0];
  if (!target) return;
  const m = outputMedia(entry, target, outIndex, outs.length);
  const items = flattenHistoryOutputs();
  let index = items.findIndex((it) => it.src === m.src);
  if (index < 0) index = 0;
  openLightbox(items[index].kind, items[index].src, items[index].name, {
    items,
    index,
  });
}

// Human-readable spend category for a model id, used in the per-project credit
// breakdown. Entries predating model storage were Seedance 2 (matches the
// estimate code's default), Lite/Pro collapse i2i + t2i into one category.
function creditCategory(model) {
  const m = model || "bytedance/seedance-2";
  if (m.startsWith("comfy:")) return "ComfyUI (local)";
  if (m.startsWith("seedream/")) return seedreamLabel(m);
  if (m.startsWith("minimax-h3/")) return "MiniMax H3";
  if (m.startsWith("kling-4.0/")) return "Kling 4.0";
  if (m.startsWith("kling-4.5-preview/")) return "Kling 4.5";
  if (m === "wan/3-0-video") return "Wan 3.0";
  if (m === "wan/3-0-video-prime") return "Wan 3.0 Prime";
  if (m === "happywan/video") return "HappyWan";
  if (m === "happywan/video-prime") return "HappyWan Prime";
  if (m.startsWith("magi-2/")) return "Magi 2";
  if (m === "bytedance/seedance-2-5" || m === DRAFT_FINAL_MODEL)
    return "Seedance 2.5";
  if (m === UPSCALE_MODEL) return "Video Upscaler";
  if (m === "bytedance/seedance-2-fast") return "Seedance 2 Fast";
  if (m === "bytedance/seedance-2-mini") return "Seedance 2 Mini";
  if (m === "bytedance/seedance-2") return "Seedance 2";
  return "Other";
}

// Total (and per-category) credits spent in the active project, shown in the
// header line below the account balance.
function renderProjectCredits() {
  if (!projectCreditsTotal) return;
  const entries = historyEntries.filter(
    (e) => (e.projectId || "default") === activeProjectId,
  );
  let total = 0;
  const byCat = new Map();
  for (const e of entries) {
    const c = typeof e.costCredits === "number" ? e.costCredits : 0;
    if (!c) continue;
    total += c;
    const cat = creditCategory(e.input?.model);
    byCat.set(cat, (byCat.get(cat) || 0) + c);
  }
  projectCreditsTotal.textContent = `${total.toLocaleString()} credits`;

  projectCreditsBreakdown.innerHTML = "";
  const rows = [...byCat.entries()].sort((a, b) => b[1] - a[1]);
  if (!rows.length) {
    const p = document.createElement("p");
    p.className = "pc-empty";
    p.textContent = "No credits spent in this project yet.";
    projectCreditsBreakdown.appendChild(p);
    return;
  }
  for (const [cat, amt] of rows) {
    const row = document.createElement("div");
    row.className = "pc-row";
    const name = document.createElement("span");
    name.className = "pc-cat";
    name.textContent = cat;
    const val = document.createElement("span");
    val.className = "pc-amt";
    val.textContent = amt.toLocaleString();
    row.append(name, val);
    projectCreditsBreakdown.appendChild(row);
  }
}

// A collapsible <details> holding this run's generation settings and its full,
// untrimmed prompt. Which settings apply depends on the model family: ComfyUI (H3)
// runs use megapixels + sampler/scheduler/steps; Seedance video uses resolution +
// duration; Seedream images use quality + format. Rows with no value are omitted.
function buildHistDetails(entry, input, comfyEntry, isImg) {
  const rows = [];
  const push = (label, val) => {
    if (val === undefined || val === null || val === "") return;
    rows.push([label, String(val)]);
  };
  if (comfyEntry) {
    const v = input.values || {};
    // The model file the workflow's loader ran (a UNET loader, or a checkpoint).
    push("Diffusion model", v.unet_name || v.ckpt_name);
    push("Aspect ratio", v.aspect_ratio);
    push("Size (MP)", v.megapixels);
    push("Sampler", v.sampler);
    push("Scheduler", v.scheduler);
    push("Steps", v.steps);
    push("Seed", v.seed);
    push(
      "Duration",
      v.duration != null && v.duration !== "" ? `${v.duration}s` : v.duration,
    );
    // Chain position in full, next to the settings it has to stay consistent with.
    const chain = entry.continuation;
    if (chain?.slot) {
      push("Chain slot", chain.slot);
      push(
        "Continues from",
        chain.from ? `slot ${chain.from}` : "— chain start",
      );
    }
    // When ComfyUI actually picked the run up, and how long it waited in the queue
    // behind earlier runs (the card's own date is when it was submitted).
    if (Number.isFinite(entry.execStartedAt)) {
      const wait = entry.execStartedAt - new Date(entry.createdAt).getTime();
      push(
        "Started",
        new Date(entry.execStartedAt).toLocaleString() +
          (wait >= 1000 ? ` (queued ${fmtDuration(wait)})` : ""),
      );
    }
  } else if (isImg) {
    push("Aspect ratio", input.aspect_ratio);
    push("Quality", input.quality);
    push("Size", input.size);
    push("Format", input.output_format);
    if (input.background !== "auto") push("Background", input.background);
    push("Seed", input.seed);
  } else {
    push("Resolution", input.resolution);
    push("Aspect ratio", input.aspect_ratio);
    if (input.reference_task_type && input.reference_task_type !== "auto")
      push("References", input.reference_task_type);
    push("Format", input.output_format);
    push(
      "Duration",
      input.duration === -1 ? "auto"
      : input.duration != null && input.duration !== "" ? `${input.duration}s`
      : input.duration,
    );
    push("Seed", input.seed);
  }

  const details = document.createElement("details");
  details.className = "hist-details";
  const summary = document.createElement("summary");
  summary.textContent = "Settings & full prompt";
  details.appendChild(summary);

  const dbody = document.createElement("div");
  dbody.className = "hist-details-body";
  if (rows.length) {
    const dl = document.createElement("dl");
    dl.className = "hist-settings";
    for (const [k, val] of rows) {
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.textContent = val;
      dl.append(dt, dd);
    }
    dbody.appendChild(dl);
  }

  // Thumbnails for any reference media (images, video, audio) used by this run.
  const refs = historyRefMedia(entry);
  if (refs.length) {
    const label = document.createElement("div");
    label.className = "hist-refs-label";
    label.textContent = "Reference media";
    const grid = document.createElement("div");
    grid.className = "hist-refs";
    for (const r of refs) {
      const cell = document.createElement("div");
      // Images are larger and carry action buttons; video/audio stay compact.
      cell.className =
        "hist-ref" +
        (r.kind === "image" ? " hist-ref-lg" : "") +
        (r.kind === "audio" ? " audio-thumb" : "");
      cell.title = r.name || r.kind;
      cell.appendChild(
        makeThumbContent(r.kind, { thumb: r.thumb, name: r.name }),
      );
      if (r.kind === "image") {
        const bar = document.createElement("div");
        bar.className = "hist-ref-bar";
        const openB = document.createElement("button");
        openB.type = "button";
        openB.className = "hist-ref-btn";
        openB.textContent = "⛶";
        openB.title = "Open in a larger view";
        openB.addEventListener("click", (e) => {
          e.stopPropagation();
          openLightbox("image", r.thumb, r.name);
        });
        const addB = document.createElement("button");
        addB.type = "button";
        addB.className = "hist-ref-btn";
        addB.textContent = "＋";
        addB.title = "Add to the current picture field";
        addB.addEventListener("click", (e) => {
          e.stopPropagation();
          const ok = addRefToPictureField(r);
          addB.textContent = ok ? "✓" : "⚠";
          setTimeout(() => (addB.textContent = "＋"), 1000);
        });
        bar.append(openB, addB);
        cell.appendChild(bar);
      } else {
        const badge = document.createElement("span");
        badge.className = "img-label kind-badge";
        badge.textContent = r.kind;
        cell.appendChild(badge);
      }
      grid.appendChild(cell);
    }
    dbody.append(label, grid);
  }

  const fp = document.createElement("div");
  fp.className = "hist-fullprompt";
  fp.textContent = input.prompt || "(no prompt)";
  // A workflow's prompt enhancer rewrote the text before encoding it: show what was
  // typed and what the model was given, each under its own label.
  const promptBlock = (text, el, copy) => {
    const lbl = document.createElement("div");
    lbl.className = "hist-refs-label hist-prompt-head";
    lbl.append(text);
    if (copy) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "link-btn";
      btn.textContent = "⧉ Copy";
      btn.title = "Copy this prompt to the clipboard";
      btn.addEventListener("click", async () => {
        btn.textContent = (await copyText(copy)) ? "Copied!" : "Copy failed";
        setTimeout(() => (btn.textContent = "⧉ Copy"), 1200);
      });
      lbl.appendChild(btn);
    }
    dbody.append(lbl, el);
  };
  if (typeof entry.enhancedPrompt === "string") {
    promptBlock("Prompt", fp, input.prompt);
    const ep = document.createElement("div");
    ep.className = "hist-fullprompt";
    // Blank: the enhancer ran out of tokens before answering, and its (empty) answer
    // is what was encoded — the picture was made without your prompt.
    ep.textContent =
      entry.enhancedPrompt ||
      "⚠ The prompt enhancer returned nothing, so this image was generated from a blank prompt. " +
        "The LLM most likely used its whole token limit before answering — raise Max length " +
        "under Prompt Enhancer — LLM Settings, or switch the enhancer off.";
    if (!entry.enhancedPrompt) ep.classList.add("comfy-missing");
    promptBlock("Enhanced prompt — what the model was given", ep, entry.enhancedPrompt);
  } else promptBlock("Prompt", fp, input.prompt);
  details.appendChild(dbody);
  return details;
}

// The reference media (image/video/audio) used by a history entry, as
// {kind, thumb, name}. Runs store local ids in `mediaLocalIds`, resolved to saved
// files via the cached gallery list; finished kie.ai runs also have hosted URLs in
// `input`. The saved files come first — kie.ai's hosted copies expire after a few
// days — and the URLs stand in only for a kind none of whose files are left.
function historyRefMedia(entry) {
  const input = entry.input || {};
  const mli = entry.mediaLocalIds || {};
  const byId = new Map(galleryItems.map((i) => [i.id, i]));
  const out = [];
  const addUrls = (urls, kind) => {
    for (const u of urls || [])
      if (u) out.push({ kind, id: null, thumb: u, name: urlBasename(u) });
  };
  const addLocal = (ids, kind) => {
    for (const id of ids || []) {
      const m = byId.get(id);
      if (m) out.push({ kind, id: m.id, thumb: m.localUrl, name: m.name });
    }
  };
  const each = (ids, urls, kind) => {
    const n = out.length;
    addLocal(ids, kind);
    if (out.length === n) addUrls(urls, kind);
  };
  each(
    mli.image || entry.imageLocalIds,
    input.reference_image_urls || input.image_urls,
    "image",
  );
  each(mli.video, input.reference_video_urls, "video");
  each(mli.audio, input.reference_audio_urls, "audio");
  // History outputs used in place (＋ Img ref): not among the gallery ids above.
  for (const list of Object.values(input.refSources || {})) {
    for (const s of list || []) {
      if (!s?.outputUrl) continue;
      const kind = /\.(mp4|webm|mov|mkv)$/i.test(s.outputUrl) ? "video" : "image";
      out.push({ kind, id: null, outputUrl: s.outputUrl, thumb: s.outputUrl, name: s.name || urlBasename(s.outputUrl) });
    }
  }
  return out;
}

// Add a reference image to the current form's picture field. In ComfyUI mode this
// is the workflow's first image media field (which needs a local file); otherwise
// it's the kie.ai Reference-images list (which also accepts a hosted URL). Returns
// true on success, false if the field is full or a local file was required but the
// reference is a remote-only URL.
function addRefToPictureField(r) {
  if (r.outputUrl) return !addOutputToPictureField({ url: r.outputUrl, name: r.name });
  const comfyActive =
    comfyControlsEl && !comfyControlsEl.classList.contains("hidden");
  const comfyImg =
    comfyActive ?
      comfyFields.find(
        (f) => f.mediaKind === "image" && typeof f.addMedia === "function",
      )
    : null;
  if (comfyImg) {
    // ComfyUI needs a saved local file; remote-only kie URLs can't be used here.
    return comfyImg.addMedia({ id: r.id, url: r.thumb, name: r.name });
  }
  if (r.id) {
    lists.image.addFromGallery({ id: r.id, localUrl: r.thumb, name: r.name });
  } else {
    lists.image.addUrl(r.thumb);
  }
  return true;
}

// Add a gallery video to the current form's reference-video field: the workflow's
// video field in ComfyUI mode, else the kie.ai Reference videos list when the model
// takes reference videos. Returns "" on success, or why it couldn't.
function addVideoToRefField(g) {
  const item = { id: g.id, localUrl: g.localUrl, name: g.name };
  if (isComfy()) {
    const f = comfyFields.find(
      (x) => x.mediaKind === "video" && typeof x.addMedia === "function",
    );
    if (!f) {
      // No reference-video list: a single video field (a Source Video) takes it instead.
      const single = comfyFields.find(
        (x) => x.mediaKind === "video" && typeof x.replaceMedia === "function",
      );
      if (single)
        return single.replaceMedia({ id: g.id, url: g.localUrl, name: g.name }) ?
            ""
          : "Couldn't set the video.";
      return "This workflow has no video field.";
    }
    if (f.peekMedia().some((m) => m.id === g.id)) return "";
    return f.addMedia({ id: g.id, url: g.localUrl, name: g.name }) ?
        ""
      : `The reference-video field is full (${f.capacity}).`;
  }
  if (noModel()) return "Choose a model first.";
  if (!usesRefMedia())
    return `${videoModelLabel(modelSelect.value)} doesn't take reference videos — pick a reference-to-video model first.`;
  const ready = () => lists.video.items.filter((i) => i.status === "ready");
  if (ready().some((i) => i.localId === g.id)) return "";
  const before = ready().length;
  lists.video.addFromGallery(item);
  return ready().length > before ? "" : "The Reference videos list is full.";
}

// ✨ Revise with AI's reference images (gallery entries; the LLM saw them as <Picture 1>,
// <Picture 2> … in that order) → the form's picture field: each one not already there
// is added, and the revised text's <Picture k> is renumbered to where image k sits in
// the field. H3 image-to-video takes the first only, as its first frame; text-to-video
// takes none. `apply` false works out the same text without touching the form (for the
// diff). Returns { text, added, left } — left: images that didn't fit.
// With kind "audio" it does the same for the reference audio clips and <Audio k>.
function placeRevisePictures(items, text, apply, kind = "image") {
  const ready = (l) => l.items.filter((i) => i.status === "ready");
  let target = null;
  if (kind === "audio") {
    target = placeReviseAudioTarget(ready);
  } else if (isComfy()) {
    const f = comfyFields.find((x) => x.mediaKind === "image" && typeof x.addMedia === "function");
    if (f)
      target = {
        ids: f.peekMedia().map((m) => m.id),
        room: f.capacity,
        add: (g) => f.addMedia({ id: g.id, url: g.localUrl, name: g.name }),
      };
  } else if (isH3I2V()) {
    target = {
      ids: [], // the first frame is replaced
      room: 1,
      add: (g) => (lists.firstFrame.addFromGallery(g), true),
    };
  } else if (!isH3T2V()) {
    const n = () => ready(lists.image).length;
    target = {
      ids: ready(lists.image).map((i) => i.localId || null),
      room: Infinity,
      add: (g) => {
        const before = n();
        lists.image.addFromGallery(g);
        return n() > before;
      },
    };
  }
  const map = new Map();
  const left = [];
  let added = 0;
  items.forEach((g, k) => {
    const at = target ? target.ids.indexOf(g.id) : -1;
    if (at >= 0) return map.set(k + 1, at + 1);
    if (!target || target.ids.length >= target.room || (apply && !target.add(g)))
      return left.push(g);
    target.ids.push(g.id);
    map.set(k + 1, target.ids.length);
    added++;
  });
  const word = kind === "audio" ? "Audio" : "Picture";
  return {
    text: String(text || "").replace(new RegExp(`<${word} (\\d+)>`, "g"), (m, k) =>
      map.has(+k) ? `<${word} ${map.get(+k)}>` : m,
    ),
    added,
    left,
  };
}

// Where a revise's audio clips go: the workflow's audio field in ComfyUI mode, else
// the Reference audio list when the model and mode send it; null when nothing takes audio.
function placeReviseAudioTarget(ready) {
  if (isComfy()) {
    const f = comfyFields.find((x) => x.mediaKind === "audio" && typeof x.addMedia === "function");
    return f ?
        {
          ids: f.peekMedia().map((m) => m.id),
          room: f.capacity,
          add: (g) => f.addMedia({ id: g.id, url: g.localUrl, name: g.name }),
        }
      : null;
  }
  if (!usesRefMedia()) return null;
  const n = () => ready(lists.audio).length;
  return {
    ids: ready(lists.audio).map((i) => i.localId || null),
    room: Infinity,
    add: (g) => {
      const before = n();
      lists.audio.addFromGallery(g);
      return n() > before;
    },
  };
}

// Best-effort human filename from a media URL (handles ComfyUI ?filename= URLs).
function urlBasename(u) {
  try {
    const p = new URL(u, location.origin);
    return (
      p.searchParams.get("filename") ||
      decodeURIComponent(p.pathname.split("/").pop() || "") ||
      u
    );
  } catch {
    return String(u).split("/").pop() || u;
  }
}

// Jump to a history page and re-render (used by the pager buttons).
function goHistoryPage(n) {
  historyPage = n;
  renderHistory(historyEntries);
  historyEl.scrollIntoView({ behavior: "smooth", block: "start" });
}

// The compact page numbers to show: always first & last, the current page ±1, with
// null standing in for an ellipsis gap. e.g. 1 … 4 5 6 … 20.
function historyPageNumbers(current, total) {
  const pages = new Set([1, total, current, current - 1, current + 1]);
  const shown = [...pages]
    .filter((p) => p >= 1 && p <= total)
    .sort((a, b) => a - b);
  const out = [];
  let prev = 0;
  for (const p of shown) {
    if (p - prev > 1) out.push(null); // gap → ellipsis
    out.push(p);
    prev = p;
  }
  return out;
}

// Prev / numbered / Next controls under the history list. Hidden when everything
// fits on one page.
function renderHistoryPager(pageCount) {
  historyPager.innerHTML = "";
  historyPager.classList.toggle("hidden", pageCount <= 1);
  if (pageCount <= 1) return;

  const mkBtn = (label, page, { disabled = false, current = false } = {}) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "hist-page-btn" + (current ? " current" : "");
    b.textContent = label;
    b.disabled = disabled;
    if (!disabled && !current)
      b.addEventListener("click", () => goHistoryPage(page));
    return b;
  };

  historyPager.appendChild(
    mkBtn("‹ Prev", historyPage - 1, { disabled: historyPage <= 1 }),
  );
  for (const p of historyPageNumbers(historyPage, pageCount)) {
    if (p === null) {
      const gap = document.createElement("span");
      gap.className = "hist-page-gap";
      gap.textContent = "…";
      historyPager.appendChild(gap);
    } else {
      historyPager.appendChild(
        mkBtn(String(p), p, { current: p === historyPage }),
      );
    }
  }
  historyPager.appendChild(
    mkBtn("Next ›", historyPage + 1, { disabled: historyPage >= pageCount }),
  );
}

document.addEventListener("click", (e) => {
  for (const m of document.querySelectorAll(".hist-more[open]"))
    if (!m.contains(e.target)) m.open = false;
});

// The element History scrolls in: the History column on a wide screen, else the page.
function historyScroller() {
  for (let el = historyEl.parentElement; el && el !== document.body; el = el.parentElement)
    if (/auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
  return document.scrollingElement;
}

// A re-render rebuilds every card, so the browser loses its scroll anchor. Remember
// the top visible card and the ones after it (in order) with its offset; afterwards
// the first of them still listed goes back to that offset. A deleted top card is
// thus replaced in place by the next one, and a deleted card further down leaves
// everything above it where it was.
function captureHistoryAnchor() {
  const scroller = historyScroller();
  const viewTop =
    scroller === document.scrollingElement ? 0 : scroller.getBoundingClientRect().top;
  const cards = [...historyEl.children];
  const i = cards.findIndex((c) => c.getBoundingClientRect().bottom > viewTop);
  if (i < 0) return null;
  return {
    scroller,
    ids: cards.slice(i).map((c) => c.dataset.id),
    top: cards[i].getBoundingClientRect().top,
    // Every card's place before, for the slide after a delete (see slideHistoryGap).
    tops: new Map(cards.map((c) => [c.dataset.id, c.getBoundingClientRect().top])),
  };
}
function restoreHistoryAnchor(anchor) {
  if (!anchor) return;
  for (const id of anchor.ids) {
    const card = historyEl.querySelector(`:scope > [data-id="${CSS.escape(id)}"]`);
    if (!card) continue;
    const shift = card.getBoundingClientRect().top - anchor.top;
    if (shift) anchor.scroller.scrollTop += shift;
    break;
  }
  if (historySlideNext) slideHistoryGap(anchor);
  historySlideNext = false;
}

// After a delete, the cards that moved to fill the gap slide there from where they
// were (0.2s) instead of jumping. Set by the delete handlers before loadHistory().
let historySlideNext = false;
function slideHistoryGap(anchor) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const viewH = window.innerHeight || Infinity;
  for (const card of historyEl.children) {
    const was = anchor.tops.get(card.dataset.id);
    if (was == null) continue;
    const now = card.getBoundingClientRect().top;
    const dy = was - now;
    if (Math.abs(dy) < 1 || (now > viewH && was > viewH)) continue; // off screen
    card.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], {
      duration: 200,
      easing: "ease-out",
    });
  }
}

// The output's shape as a CSS aspect-ratio ("9 / 16"), from the run's settings, so a
// thumbnail reserves its height before the media loads. null when the run didn't say.
function entryAspect(input) {
  const v = input.values || {};
  const m = String(input.aspect_ratio || v.aspect_ratio || "").match(
    /(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)/,
  );
  if (m) return `${m[1]} / ${m[2]}`;
  if (+v.width > 0 && +v.height > 0) return `${+v.width} / ${+v.height}`;
  return null;
}

function newHistoryVideo(src, key, inGrid) {
  const vid = document.createElement("video");
  vid.src = src;
  vid.preload = "metadata";
  vid.dataset.histKey = key;
  vid.dataset.histSrc = src;
  if (inGrid) {
    // In a grid, each video is a click-to-open thumb (controls live in the lightbox).
    vid.muted = true;
    vid.classList.add("zoomable");
  } else {
    vid.controls = true; // a lone video plays inline as before
  }
  return vid;
}

// A kept thumbnail whose file moved (draft/favorite): load the new address off
// screen and swap it in once its first frame is ready, so the old one stays on
// screen meanwhile instead of going blank. A playing video carries on from where
// it was. Called again for the same move by a later render, it does nothing.
function swapHistoryMedia(el, src) {
  if (el.histSwapTo === src) return;
  el.histSwapTo = src;
  const stale = () => el.histSwapTo !== src; // a newer move, or done
  if (el.tagName === "IMG") {
    const pre = new Image();
    pre.src = src;
    pre.decode().catch(() => {}).finally(() => {
      if (stale()) return;
      el.src = src; // from the cache now: no blank frame
      el.dataset.histSrc = src;
      el.histSwapTo = null;
    });
    return;
  }
  const nv = newHistoryVideo(src, el.dataset.histKey, el.classList.contains("zoomable"));
  nv.onclick = el.onclick;
  let done = false;
  const swap = () => {
    if (done || stale()) return;
    done = true;
    el.histSwapTo = null;
    if (!el.isConnected) return; // its card is gone
    const playing = !el.paused;
    nv.muted = el.muted;
    nv.volume = el.volume;
    if (el.currentTime) nv.currentTime = el.currentTime;
    el.pause();
    el.replaceWith(nv);
    el.removeAttribute("src");
    el.load(); // let go of the old file
    if (playing) nv.play().catch(() => {});
  };
  nv.addEventListener("loadeddata", swap, { once: true });
  nv.addEventListener("error", swap, { once: true });
  setTimeout(swap, 4000); // never leave it on the old address for long
}

function renderHistory(entries) {
  renderProjectCredits();
  renderHistoryBulk();
  renderHistTagChips();
  const anchor = captureHistoryAnchor();
  // Keep the thumbnails' media elements: a new <video> would load its file again
  // (a visible hitch on every delete or update). Moved into the new cards in this
  // same task, a playing video doesn't even pause.
  const oldMedia = new Map();
  for (const m of historyEl.querySelectorAll(".hist-thumb > [data-hist-key]"))
    oldMedia.set(m.dataset.histKey, m);
  // A note being typed survives the redraw: its text, caret and focus.
  const active = document.activeElement;
  const typing =
    active?.classList?.contains("hist-note") && historyEl.contains(active) ?
      {
        id: active.dataset.noteFor,
        value: active.value,
        start: active.selectionStart,
        end: active.selectionEnd,
      }
    : null;
  historyEl.innerHTML = "";
  const filter = historyFilter.value || "all"; // used below for the per-entry project label
  const visible = filterHistory(entries);
  historyEmpty.classList.toggle("hidden", visible.length > 0);
  renderHistorySelection(visible);

  // Paginate: clamp the page to the current count (entries may have been deleted or
  // filtered), then render just this page's slice. The lightbox still walks the full
  // filtered list, so ‹ › navigation isn't interrupted by page boundaries.
  const pageCount = Math.max(1, Math.ceil(visible.length / HISTORY_PAGE_SIZE));
  historyPage = Math.min(Math.max(1, historyPage), pageCount);
  const start = (historyPage - 1) * HISTORY_PAGE_SIZE;
  const pageEntries = visible.slice(start, start + HISTORY_PAGE_SIZE);
  renderHistoryPager(pageCount);

  pageEntries.forEach((entry, pageIndex) => {
    const input = entry.input || {};
    const card = document.createElement("div");
    card.className = "hist-card";
    card.dataset.id = entry.id;
    // Its place in the list as filtered (hidden tags and project included).
    const count = document.createElement("span");
    count.className = "hist-count";
    count.textContent = `${start + pageIndex + 1} / ${visible.length}`;
    card.appendChild(count);
    if (histSelecting && histPickable(entry)) {
      card.classList.add("hist-selectable");
      card.classList.toggle("hist-selected", histSelected.has(entry.id));
      const pick = document.createElement("label");
      pick.className = "hist-pick";
      pick.title = "Select (Shift-click selects a range)";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = histSelected.has(entry.id);
      pick.appendChild(cb);
      card.appendChild(pick);
    }

    // ComfyUI output medium isn't encoded in the model id — read it off the file.
    const comfyEntry = (input.model || "").startsWith("comfy:");
    const output = entry.localVideo || entry.resultUrl;
    const isImg = comfyEntry ? isImageFile(output) : isImageOutput(input.model);
    let liveCol = null; // an in-flight run's status column, which hosts the body too
    if (!output) {
      const live = entry.status === "pending" ? liveStatus.get(entry.id) : null;
      if (live) {
        // In-flight: show this run's live status/progress (+ Cancel) right here. The
        // element is re-parented across re-renders so the poller's ref stays valid.
        card.classList.add("hist-card-live");
        card.appendChild(live.el);
        liveCol = live.el.querySelector(".hist-live-col");
      } else {
        // Pending with no live controller (e.g. before resume polls), or a run that
        // failed/was cancelled. Prompt is preserved; Re-run works.
        const ph = document.createElement("div");
        ph.className = `hist-placeholder ${entry.status === "pending" ? "pending" : "unfinished"}`;
        ph.textContent =
          entry.status === "pending" ?
            "⏳ Generating…"
          : entry.error || "no output — re-run below";
        if (entry.error) ph.title = entry.error;
        card.appendChild(ph);
      }
    } else {
      // History always shows a thumbnail — a <video preload="metadata"> renders the
      // first frame without downloading the whole file. The media is wrapped in a
      // fixed-width thumb so the flex row can't stretch it to the card's height. A
      // run that produced several outputs (a batch) shows them all in a grid — or,
      // when they're videos (e.g. edits the video editor added), stacked one above
      // the other at their own shape.
      const outs = entryOutputs(entry);
      const thumb = document.createElement("div");
      const anyVideo = outs.some((o) => {
        const src = o.localVideo || o.resultUrl;
        return src && !(comfyEntry ? isImageFile(src) : isImageOutput(input.model));
      });
      thumb.className =
        "hist-thumb" +
        (outs.length > 1 ? ` hist-thumb-grid${anyVideo ? " hist-thumb-stack" : ""}` : "");
      // Fixed-size box (see .hist-thumb): its height is known before the media loads,
      // so a re-render can't collapse and regrow the cards around the scroll position.
      const aspect = entryAspect(input);
      if (aspect) thumb.style.setProperty("--hist-ar", aspect);
      outs.forEach((o, i) => {
        const src = o.localVideo || o.resultUrl;
        if (!src) return;
        const oIsImg =
          comfyEntry ? isImageFile(src) : isImageOutput(input.model);
        // Keyed by the card's slot, not the file: draft/favorite move the file, and
        // the moved one is swapped in behind the old one (swapHistoryMedia).
        const key = `${entry.id}|${i}|${outs.length}|${oIsImg ? "img" : "video"}`;
        const kept = oldMedia.get(key);
        oldMedia.delete(key);
        if (oIsImg) {
          const im = kept || document.createElement("img");
          if (!kept) {
            im.src = src;
            im.className = "hist-img zoomable";
            im.loading = "lazy";
            im.dataset.histKey = key;
            im.dataset.histSrc = src;
          } else if (im.dataset.histSrc !== src) swapHistoryMedia(im, src);
          im.onclick = () => openHistoryLightbox(entry, i); // full-size, with ‹ › nav
          thumb.appendChild(im);
        } else {
          const vid = kept || newHistoryVideo(src, key, outs.length > 1);
          if (kept && vid.dataset.histSrc !== src) swapHistoryMedia(vid, src);
          if (outs.length > 1) vid.onclick = () => openHistoryLightbox(entry, i);
          thumb.appendChild(vid);
        }
      });
      card.appendChild(thumb);
    }

    const body = document.createElement("div");
    body.className = "hist-body";

    // Timestamp line (built here, appended last in the column). Seed and reference
    // counts live in the Settings dropdown now, so they're omitted here.
    const meta = document.createElement("div");
    meta.className = "hist-meta";
    const date = new Date(entry.createdAt).toLocaleString();
    const cost =
      typeof entry.costCredits === "number" ?
        ` · ${entry.costCredits.toLocaleString()} credits`
      : "";
    // generation run-time (wall time from submit to finished output)
    const rt = entry.runtimeMs ? ` · ⏱ ${fmtDuration(entry.runtimeMs)}` : "";
    // show which project the entry belongs to when viewing all projects
    const proj =
      filter === "all" || inOtherProject(entry) ?
        ` · ${projectName(entry.projectId || "default")}`
      : "";
    if (comfyEntry) {
      const wfName =
        input.workflow ||
        input.model.slice("comfy:".length).replace(/\.json$/i, "");
      meta.textContent = `${date} · ComfyUI · ${wfName}`;
      // Chain position, for a run that has one. "⛓ 6→9" = read slot 6, wrote slot 9;
      // a bare "⛓ 9" is a chain start. What a slot *holds* is the workflow's business
      // — GENie only allocates the integers — so nothing here names it. They are still
      // the only thing that tells two runs of one chain apart, which is why they
      // belong on the card rather than only in history.json.
      const chain = entry.continuation;
      if (chain?.slot) {
        const tag = document.createElement("span");
        tag.className = "hist-chain";
        tag.textContent = `· ⛓ ${chain.from ? `${chain.from}→` : ""}${chain.slot}`;
        tag.title =
          chain.from ?
            `Continues slot ${chain.from} · this run writes slot ${chain.slot}`
          : `Chain start · this run writes slot ${chain.slot}`;
        meta.append(" ", tag);
      }
      meta.append(`${rt}${proj}`);
    } else if (isImg) {
      meta.textContent =
        `${date} · ${seedreamLabel(input.model)} · ${imageTier(input)} · ${input.aspect_ratio || "?"}` +
        `${cost}${rt}${proj}`;
    } else {
      const variant =
        VIDEO_VARIANT_LABEL[input.model] ?
          ` · ${VIDEO_VARIANT_LABEL[input.model]}${input.draft ? " draft" : ""}`
        : "";
      // H3 image-to-video has no aspect_ratio at all — leave the segment out rather
      // than printing a "?" for a setting the model never had.
      const ratio = input.aspect_ratio ? ` · ${input.aspect_ratio}` : "";
      meta.textContent =
        `${date}${variant} · ${input.resolution || "?"}${ratio} · ` +
        `${input.duration === -1 ? "auto" : `${input.duration || "?"}s`}${cost}${rt}${proj}`;
      if (input.model === UPSCALE_MODEL && !input.duration)
        meta.textContent = `${date}${variant} · ${input.resolution}${ratio}${cost}${rt}${proj}`;
    }

    // Controls, grouped by purpose:
    //   head  — tag chips with the ☆ favorite / 📝 draft toggles, then the date line
    //   main  — what to do with this output (Open, ✂ Edit video, ＋ Gallery; Continue
    //           and Re-roll for a chained workflow), then 🗑 and the ⋯ menu
    //   org   — where it belongs: the linked saved prompt (✎ to edit it) and project
    // Re-run, Re-import and ⟳ Refresh are rarely needed, so they live in ⋯ — except on
    // a run with no output, where re-running is the point. ⧉ Copy is in the details.
    const button = (html, title, onClick, cls = "") => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `btn-secondary${cls ? ` ${cls}` : ""}`;
      b.innerHTML = html;
      if (title) b.title = title;
      if (onClick) b.addEventListener("click", onClick);
      return b;
    };
    const main = document.createElement("div");
    main.className = "hist-actions hist-row";
    const org = document.createElement("div");
    org.className = "hist-actions hist-row hist-org";
    const more = document.createElement("details");
    more.className = "hist-more";
    more.innerHTML =
      '<summary class="btn-secondary" title="More actions">⋯</summary><div class="hist-more-menu"></div>';
    const menu = more.querySelector(".hist-more-menu");
    menu.addEventListener("click", (e) => {
      if (e.target.closest("button")) more.open = false;
    });

    // Linked to a saved prompt (see makeHistoryPromptLink): Re-import still restores the
    // run's model and settings, then takes the prompt text, references and duration
    // from the saved prompt — its current version, edits included.
    let linkedPrompt = null;
    const reimport = button("⤺ Re-import", "", async () => {
      const p = linkedPrompt;
      if ((await applyEntry(entry)) === false) return showForm(); // shows why
      if (p) await importSavedPrompt(p, { confirmReplace: false });
      showForm();
    });
    const editPromptBtn = button("✎", "", () => {
      if (linkedPrompt) openPromptEditor(linkedPrompt, entry.projectId || "default");
    }, "hidden");
    const onLinked = (p) => {
      linkedPrompt = p;
      editPromptBtn.classList.toggle("hidden", !p);
      editPromptBtn.title = p ? `Edit the linked saved prompt "${p.title}"` : "";
      reimport.innerHTML = p ? "📌 Re-import" : "⤺ Re-import";
      reimport.title =
        p ?
          `Load this run's model and settings with the linked saved prompt "${p.title}" (its text, references and duration)`
        : "Load this run's prompt, references and settings into the form";
    };
    onLinked(null);

    // Continue / Re-roll, for a workflow that declares the continuation tokens and a
    // run that carries a slot. The workflow list is already in memory, so this
    // self-heals: drop the tags from the .json and the buttons disappear.
    const cont = entry.continuation;
    const wfMeta =
      comfyEntry ?
        comfyWorkflows.find(
          (w) => w.file === (input.model || "").slice("comfy:".length),
        )
      : null;
    const roles = wfMeta?.roles || {};
    const when = new Date(entry.createdAt || Number(entry.id)).toLocaleString();

    if (cont?.slot && roles["continue.in"] && roles["continue.out"] && output) {
      main.appendChild(
        button(
          '<span class="btn-ico">⛓</span> Continue',
          "Start a new run that continues from this one",
          async () => {
            await applyEntry(entry); // reselects the workflow and prefills everything
            armContinuation(
              {
                parentId: entry.id,
                from: cont.slot,
                into: null,
                file: wfMeta.file,
                label: when,
              },
              input.values || {},
            );
            showForm();
          },
        ),
      );
    }

    if (cont && roles["continue.out"]) {
      // Redo this run in place, keeping its position so anything continuing from it
      // stays valid. Plain Re-run deliberately forks instead — it never overwrites,
      // which keeps the safe default safe.
      main.appendChild(
        button(
          '<span class="btn-ico">↻</span> Re-roll',
          "Regenerate this run in place, keeping its place in the chain",
          async () => {
            await applyEntry(entry);
            armContinuation(
              {
                parentId: cont.parentId,
                from: cont.from,
                into: cont.slot,
                file: wfMeta.file,
                label: when,
              },
              input.values || {},
            );
            showForm();
          },
        ),
      );
    }

    const rerun = button("▶ Re-run", "Generate this run again with the same settings", async () => {
      const entryProject = entry.projectId || "default";
      if (entryProject !== activeProjectId) {
        const ok = confirm(
          `This generation is from project "${projectName(entryProject)}".\n` +
            `The new result will be saved to the active project "${projectName(activeProjectId)}".\n\nContinue?`,
        );
        if (!ok) return;
      }
      const loaded = await applyEntry(entry);
      showForm();
      // Not loaded: the form still holds something else, which mustn't be run instead.
      if (loaded !== false) form.requestSubmit();
    });

    // A finished Seedance 2.5 draft can be rendered at 1080p while its task id is
    // still valid (7 days).
    const draftAge = Date.now() - new Date(entry.createdAt || 0).getTime();
    if (
      output &&
      input.model === "bytedance/seedance-2-5" &&
      input.draft === true &&
      !isUnavailableModel(input.model) &&
      entry.taskId &&
      draftAge < DRAFT_VALID_MS
    ) {
      main.appendChild(
        button(
          '<span class="btn-ico">⇪</span> Finalize 1080p',
          "Render this draft at 1080p (Seedance 2.5 draft → final)",
          () => finalizeSeedanceDraft(entry),
        ),
      );
    }

    if (output) {
      main.appendChild(
        button('<span class="btn-ico">⛶</span> Open', "Open full size", () =>
          openHistoryLightbox(entry),
        ),
      );
      // its saved videos open in the ✂ video editor (trim, join, pick frames — e.g.
      // the last one, as the next clip's starting image)
      const editVideos = entryOutputs(entry)
        .map((o, index) => ({ url: o.localVideo, index }))
        .filter((o) => /^\/output\/.+\.(mp4|webm|mov|mkv)$/i.test(o.url || ""));
      const edit = makeEditVideoControl(editVideos, {
        name: `generated-${entry.id}`,
        projectId: entry.projectId || "default",
        kind: "history",
        id: entry.id,
      });
      if (edit) main.appendChild(edit);
      // …and go into the form's reference-video field (copied to the gallery first)
      const toRef = makeVideoRefControl(entry, editVideos);
      if (toRef) main.appendChild(toRef);
      // …and be upscaled by kie.ai's Video Upscaler (a new card)
      const upscale = makeUpscaleControl(entry, editVideos);
      if (upscale) main.appendChild(upscale);
      // its saved images open in the 🖼 image editor, to crop
      const cropImages = entryOutputs(entry)
        .map((o, index) => ({ url: o.localVideo, index }))
        .filter((o) => /^\/output\/.+\.(png|jpe?g|webp)$/i.test(o.url || ""));
      const crop = makeCropImageControl(cropImages, {
        name: `generated-${entry.id}`,
        projectId: entry.projectId || "default",
        kind: "history",
        id: entry.id,
      });
      if (crop) main.appendChild(crop);
      // …and go into the form's reference images, as the card's own file
      const toImgRef = makeImageRefControl(entry, cropImages);
      if (toImgRef) main.appendChild(toImgRef);
      menu.append(rerun, reimport);
    } else {
      main.append(rerun, reimport); // nothing to open: running it again is the point
    }

    // add the generated image to the gallery for its own project
    if (isImg) {
      const label = '<span class="btn-ico">＋</span> Gallery';
      const galleryBtn = button(label, "Add this image to the gallery", async () => {
        galleryBtn.disabled = true;
        try {
          const res = await fetch(`/api/history/${entry.id}/to-gallery`, {
            method: "POST",
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.msg || "Failed to add to gallery");
          galleryBtn.innerHTML = "Added!";
          loadGallery();
          setTimeout(() => {
            galleryBtn.innerHTML = label;
            galleryBtn.disabled = false;
          }, 1200);
        } catch (err) {
          alert(err.message || String(err));
          galleryBtn.innerHTML = label;
          galleryBtn.disabled = false;
        }
      });
      main.appendChild(galleryBtn);
    }

    // Re-download the saved output from its source URL — recovers a run whose local
    // file failed to save or went missing. Only offered when there's a source to fetch.
    const hasSource = !!(
      entry.resultUrl || (entry.outputs || []).some((o) => o.resultUrl)
    );
    if (hasSource) {
      const label = "⟳ Refresh";
      const refreshBtn = button(
        label,
        "Re-download the output file from the source (fixes a missing or wrong saved file)",
        async () => {
          refreshBtn.disabled = true;
          refreshBtn.innerHTML = "Refreshing…";
          try {
            const res = await fetch(`/api/history/${entry.id}/redownload`, {
              method: "POST",
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.msg || "Re-download failed");
            await loadHistory(); // re-renders the card with the freshly-saved file
          } catch (err) {
            alert(err.message || String(err));
            refreshBtn.innerHTML = label;
            refreshBtn.disabled = false;
          }
        },
      );
      menu.appendChild(refreshBtn);
    }

    // delete this entry (removes the saved output too) — with confirmation, except
    // for a cancelled/failed run, which has no output to lose
    const unfinished = isUnfinished(entry);
    const del = button(
      "🗑",
      unfinished ?
        "Delete this cancelled / failed run"
      : "Delete this history item and its saved files (Ctrl+click to skip confirmation)",
      async (e) => {
        // Ctrl (or ⌘) + click deletes immediately, skipping the confirm prompt.
        const skipConfirm = unfinished || e.ctrlKey || e.metaKey;
        if (
          !skipConfirm &&
          !confirm(
            "Delete this history item? This also removes its saved output file and can't be undone.",
          )
        )
          return;
        del.disabled = true;
        try {
          const res = await fetch(`/api/history/${entry.id}`, {
            method: "DELETE",
          });
          if (!res.ok)
            throw new Error(
              (await res.json().catch(() => ({}))).msg || "Delete failed",
            );
          historySlideNext = true;
          loadHistory();
        } catch (err) {
          alert(err.message || String(err));
          del.disabled = false;
        }
      },
      "hist-delete",
    );
    const end = document.createElement("span");
    end.className = "hist-row-end";
    end.appendChild(del);
    if (menu.childElementCount) end.appendChild(more);
    main.appendChild(end);

    // Where it belongs: the linked saved prompt (✎ edits it), then the project.
    if (output) org.append(makeHistoryPromptLink(entry, onLinked), editPromptBtn);

    // Reassign the entry to another project (its saved files move with it).
    // "📂 Browse projects…" / "＋ New project…" pick it in the Projects window, as
    // the History selection's Move does.
    const projSel = document.createElement("select");
    projSel.className = "hist-project";
    projSel.title = "Project — move this entry (and its saved files) to another project";
    projSel.appendChild(new Option("📂 Browse projects…", "__browse"));
    projSel.appendChild(new Option("＋ New project…", "__new"));
    fillProjectOptions(projSel, { label: (p) => `📁 ${p.name}` });
    const entryProjectId = entry.projectId || "default";
    projSel.value =
      projSel.querySelector(`option[value="${entryProjectId}"]`) ?
        entryProjectId
      : "default";
    const moveEntry = async (projectId) => {
      if (projectId === entryProjectId) return;
      try {
        const res = await fetch(`/api/history/${entry.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.msg || "Reassign failed");
        if (!projects.some((p) => p.id === projectId)) await loadProjects(); // it's new
        loadHistory();
      } catch (err) {
        alert(err.message || String(err));
        projSel.value = entryProjectId;
      }
    };
    projSel.addEventListener("change", () => {
      const choice = projSel.value;
      if (choice !== "__browse" && choice !== "__new") return moveEntry(choice);
      projSel.value = entryProjectId;
      openProjectBrowser(
        moveEntry,
        choice === "__new" ? "Move this card to a new project" : "Move this card to…",
      );
      const here = projects.find((p) => p.id === entryProjectId);
      if (choice === "__new") startPbCreate(here && projectFolderId(here), 1);
    });
    org.appendChild(projSel);

    // Head: the kind and workflow tags, then ☆ favorite / 📝 draft as toggle chips
    // (both also relocate the saved file server-side), then the date line.
    const tagsRow = document.createElement("div");
    tagsRow.className = "hist-tags";
    // Your own tags (＋ beside the Filter chips) are switches too, after those two.
    const ownTags = tagDefsFor(entryProjectId);
    const isOwn = (t) => ownTags.some((d) => d.name.toLowerCase() === String(t).toLowerCase());
    for (const t of entryTags(entry)) {
      if (t === "favorite" || t === "draft" || isOwn(t)) continue; // the toggles below show these
      const chip = document.createElement("span");
      chip.className =
        ["image", "video"].includes(t) ?
          `hist-tag hist-tag-${t}`
        : "hist-tag hist-tag-auto"; // a workflow auto-tag
      chip.textContent = t;
      tagsRow.appendChild(chip);
    }
    const toggle = (tag, on, label, title) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `hist-tag hist-tag-switch${on ? ` active hist-tag-${tag}` : ""}`;
      b.textContent = label;
      b.title = title;
      b.setAttribute("aria-pressed", String(on));
      b.addEventListener("click", () => toggleHistoryTag(entry, tag));
      tagsRow.appendChild(b);
    };
    toggle(
      "favorite",
      !!entry.favorite,
      entry.favorite ? "★ favorite" : "☆ favorite",
      entry.favorite ?
        "Remove from favorites (moves the file out of favorites/)"
      : "Mark as favorite (moves the file into favorites/)",
    );
    toggle(
      "draft",
      !!entry.draft,
      "📝 draft",
      entry.draft ? "Remove the draft tag" : "Tag this as a draft",
    );
    const seenOwn = new Set();
    for (const d of ownTags) {
      const key = d.name.toLowerCase();
      if (seenOwn.has(key)) continue; // a project tag and a global one of the same name
      seenOwn.add(key);
      const on = (entry.tags || []).some((t) => String(t).toLowerCase() === key);
      const b = document.createElement("button");
      b.type = "button";
      b.className = `hist-tag hist-tag-switch${on ? " active hist-tag-auto" : ""}`;
      b.textContent = d.name;
      b.title = on ? `Remove the “${d.name}” tag` : `Tag this “${d.name}”`;
      b.setAttribute("aria-pressed", String(on));
      b.addEventListener("click", () => toggleCustomTag(entry, d.name, !on));
      tagsRow.appendChild(b);
    }
    const head = document.createElement("div");
    head.className = "hist-card-head";
    head.append(tagsRow, meta);

    body.append(head, main);
    if (org.childElementCount) body.appendChild(org);
    body.appendChild(buildHistDetails(entry, input, comfyEntry, isImg));
    const mine = typing?.id === entry.id ? typing : null;
    const note = makeHistoryNote(entry, mine);
    body.appendChild(note);
    if (mine)
      queueMicrotask(() => {
        note.focus({ preventScroll: true });
        note.setSelectionRange(mine.start, mine.end);
      });
    // In flight, the body goes under the status and progress bar, beside the live
    // preview — not wrapped below it. live.el survives re-renders, so drop the body
    // an earlier render put there.
    if (liveCol) {
      liveCol.querySelector(":scope > .hist-body")?.remove();
      liveCol.appendChild(body);
    } else card.appendChild(body);
    historyEl.appendChild(card);
  });
  restoreHistoryAnchor(anchor);
}

// Populate the form from a saved history entry (local files re-host at generate).
// Resolves false, with the reason shown, when its model or workflow can't be picked.
async function applyEntry(entry) {
  disarmContinuation(); // Re-import/Re-run start clean; Continue re-arms after this
  // An upscaled video re-imports as the run it was upscaled from.
  const input =
    entry.input?.model === UPSCALE_MODEL ? entry.input.sourceInput || {} : entry.input || {};

  // ComfyUI entries: reselect the workflow and prefill its controls (images can't
  // be restored from a saved ref, so they're left empty).
  if ((input.model || "").startsWith("comfy:")) {
    if (![...modelSelect.options].some((o) => o.value === input.model)) {
      setError(
        `Workflow "${input.workflow || input.model.slice("comfy:".length)}" isn't loaded — ` +
          `put its .json back in the workflows folder and reload.`,
      );
      return false;
    }
    modelSelect.value = input.model;
    applyModelUI(); // kicks off the async control render (ComfyUI options + settings)
    await comfyRenderPromise; // wait for the controls to exist before filling them
    prefillComfyControls({
      ...(input.values || {}),
      ...(input.valueTemplates || {}),
    });
    if (comfyLoraControl && Array.isArray(input.loras))
      comfyLoraControl.setLoras(input.loras);
    if (comfyMediaControl && Array.isArray(input.workflowMedia))
      comfyMediaControl.setMedia(input.workflowMedia);
    if (comfyBypassControl && Array.isArray(input.bypass))
      comfyBypassControl.setDisabled(input.bypass);
    await restoreComfyMedia(entry); // re-populate the image/video/audio fields
    // "Generate preview" is a persisted global preference — re-import leaves it as-is.
    showForm();
    return;
  }

  // A run finalized from a 2.5 draft re-imports as a plain Seedance 2.5 run.
  const wantModel =
    input.model === DRAFT_FINAL_MODEL ? "bytedance/seedance-2-5" : (
      input.model || "bytedance/seedance-2"
    );
  // A model GENie no longer offers (e.g. Magi 2, gone from kie.ai) can't be re-imported.
  if (
    isUnavailableModel(wantModel) ||
    ![...modelSelect.options].some((o) => o.value === wantModel)
  ) {
    setError(`kie.ai doesn't offer ${videoModelLabel(wantModel)} right now, so this run can't be loaded.`);
    return false;
  }
  modelSelect.value = wantModel;
  seedanceDraftEl.checked = input.draft === true;
  // Restore the 2.5 image-source mode (frames if the entry saved either keyframe).
  const savedMode =
    input.first_frame_url || input.last_frame_url ? "frames" : "refs";
  const modeRadio = document.querySelector(
    `input[name="imageSource"][value="${savedMode}"]`,
  );
  if (modeRadio) modeRadio.checked = true;
  applyModelUI(); // shape the form (and aspect options) before filling values
  syncPromptTabs(); // the model template follows the model and mode
  document.getElementById("prompt").value =
    input.promptTemplate || input.prompt || "";
  // applyModelUI already populated this model family's options and picked a
  // default; only override when the saved entry recorded one.
  if (input.resolution) resolutionSelect.value = input.resolution;
  if (input.aspect_ratio) aspectSelect.value = input.aspect_ratio;
  // applyModelUI filled this family's tiers (basic/high, or 5.5's sizes).
  const tier = imageTier(input);
  if ([...qualitySelect.options].some((o) => o.value === tier))
    qualitySelect.value = tier;
  if (input.background) document.getElementById("background").value = input.background;
  // applyModelUI already set the format options + default for this model; only
  // override when the saved entry recorded one.
  if (input.output_format) outputFormatSelect.value = input.output_format;
  if (input.reference_task_type) {
    happyWanTaskSelect.value = input.reference_task_type;
    syncHappyWanTask();
  }
  updatePromptCount();
  if (input.duration > 0)
    document.getElementById("duration").value = input.duration;
  document.getElementById("generate_audio").checked =
    (input.generate_audio ?? input.audio) !== false;
  document.getElementById("web_search").checked = !!input.web_search;
  document.getElementById("nsfw_checker").checked = !!input.nsfw_checker;
  document.getElementById("return_last_frame").checked =
    !!input.return_last_frame;
  document.getElementById("keep_original_sound").checked =
    !!input.keep_original_sound;
  // "Generate preview" is a persisted global preference — re-import leaves it as-is.

  const saved = await fetch("/api/images")
    .then((r) => r.json())
    .then((d) => d.data || []);
  const localIds = entry.mediaLocalIds || { image: entry.imageLocalIds || [] };
  const urlsByKind = {
    image:
      input.reference_image_urls || input.image_urls || input.keyframe_urls || [],
    video: input.reference_video_urls || input.video_urls || [],
    audio:
      input.reference_audio_urls ||
      (input.voices || []).map((v) => v.audio_url).filter(Boolean),
    firstFrame: input.first_frame_url ? [input.first_frame_url] : [],
    lastFrame: input.last_frame_url ? [input.last_frame_url] : [],
  };

  for (const kind of ["image", "video", "audio", "firstFrame", "lastFrame"]) {
    lists[kind].items = [];
    const ids = localIds[kind] || [];
    const srcs = input.refSources?.[kind]; // the list held History outputs: exact files, in order
    if (srcs) {
      for (const s of srcs) {
        if (s.outputUrl) lists[kind].addOutput({ url: s.outputUrl, name: s.name });
        else if (s.id) {
          const item = saved.find((i) => i.id === s.id);
          if (item) lists[kind].addFromGallery(item);
        } else if (s.url) lists[kind].addUrl(s.url);
      }
    } else if (ids.length) {
      // Prefer locally-saved files (their old hosted URLs may have expired).
      for (const id of ids) {
        const item = saved.find((i) => i.id === id);
        if (item) lists[kind].addFromGallery(item);
        // if the saved file was deleted, silently skip it
      }
    } else {
      for (const url of urlsByKind[kind]) lists[kind].addUrl(url);
    }
    // The run's per-video "use last N sec", by position (see storedInputFor).
    if (kind === "video" && Array.isArray(input.videoTails) && ids.length) {
      const byId = new Map(lists.video.items.map((it) => [it.localId, it]));
      ids.forEach((id, i) => {
        const it = byId.get(id);
        if (it && input.videoTails[i] > 0) it.tailSec = Number(input.videoTails[i]);
      });
    }
    lists[kind].render();
  }

  updateEstimate();
}

// Attach a live status + poller to one pending server-history entry, unless this tab
// is already tracking it. Returns true if it newly attached. Shared by the load-time
// resume and the periodic sync so a run started on another device gets picked up the
// same way. Entries with no taskId (never got one persisted) can't be polled and are
// skipped — their card just shows the pending placeholder.
function trackPendingEntry(entry) {
  if (entry.status !== "pending" || !entry.taskId) return false;
  if (liveStatus.has(entry.id)) return false; // already live in this tab
  const isComfyJob = (entry.input?.model || "").startsWith("comfy:");
  const job = {
    jobId: nextJobId++,
    taskId: entry.taskId,
    historyId: entry.id,
    input: entry.input,
    // older saved state used imageLocalIds (a plain array)
    mediaLocalIds: entry.mediaLocalIds || { image: entry.imageLocalIds || [] },
    balanceBefore: entry.balanceBefore,
    projectId: entry.projectId || activeProjectId,
    refSecs: entry.refVideoSeconds || 0,
    startedAt: entry.startedAt || new Date(entry.createdAt).getTime(),
    execStartedAt: entry.execStartedAt || null,
  };
  const live = createLiveStatus(job);
  live.setStatus("Resuming previous generation…");
  liveStatus.set(job.historyId, live);
  if (isComfyJob) {
    wireComfyCancel(job);
    ensurePreviewStream();
    pollComfyJob(job);
  } else pollJob(job);
  return true;
}

// Re-attach live pollers to every run still pending in server history (the durable
// source of truth) — after a tab reload, or when opening the app on another device
// mid-run. The server-side sweeps finish these regardless; this just keeps the cards
// live while the tab is open. Runs once, right after the first history load.
let resumedOnce = false;
function resumeFromHistory() {
  if (resumedOnce) return;
  resumedOnce = true;
  let attached = false;
  for (const entry of historyEntries)
    attached = trackPendingEntry(entry) || attached;
  if (attached) renderHistory(historyEntries); // drop the freshly-attached live status into the cards
  lastPendingKey = pendingKey(
    historyEntries.filter((e) => e.status === "pending"),
  );
  scheduleSyncPending();
}

// --- periodic pending-run sync --------------------------------------------------
// An open tab attaches its live pollers only at load. This lightweight poll closes
// the two gaps: a run started on ANOTHER device after this tab loaded (attach a
// poller to it), and a run the server-side sweep finished while this tab wasn't
// tracking it (re-render so its card flips to the result). Cheap: it fetches only the
// pending entries, and only refetches the full history when that set changes.
const SYNC_PENDING_ACTIVE_MS = 5000; // something pending — check often
const SYNC_PENDING_IDLE_MS = 20000; // nothing pending — just watch for runs from elsewhere
let syncPendingTimer = null;
let lastPendingKey = "";
const pendingKey = (list) =>
  list
    .map((e) => e.id)
    .sort()
    .join(",");

function scheduleSyncPending(delay) {
  clearTimeout(syncPendingTimer);
  syncPendingTimer = setTimeout(syncPending, delay ?? SYNC_PENDING_IDLE_MS);
}

async function syncPending() {
  let pending = [];
  try {
    const res = await fetch("/api/history/pending");
    const data = await res.json();
    if (!res.ok || data.code !== 200)
      throw new Error(data.msg || "sync failed");
    pending = data.data || [];
  } catch {
    scheduleSyncPending(); // transient — retry next tick
    return;
  }
  let attached = false;
  for (const entry of pending) attached = trackPendingEntry(entry) || attached;
  if (attached) renderHistory(historyEntries);
  // The pending set changed (a run finished, or a new one appeared) — pull the full
  // history once so freshly-finished cards render with their output.
  const key = pendingKey(pending);
  if (key !== lastPendingKey) {
    lastPendingKey = key;
    loadHistory(); // renderHistory re-parents live-status elements, so active cards stay live
  }
  scheduleSyncPending(
    pending.length ? SYNC_PENDING_ACTIVE_MS : SYNC_PENDING_IDLE_MS,
  );
}

// --- server-down banner ----------------------------------------------------------
// Infrequent ping so a dead server (closed terminal, crash) is surfaced instead of
// drops/generates silently failing. Also re-checks when the tab regains focus.
const offlineEl = document.getElementById("offline");
const PING_INTERVAL_MS = 30000;

async function checkServer() {
  try {
    const r = await fetch("/api/ping", { cache: "no-store" });
    offlineEl.classList.toggle("hidden", r.ok);
    // Show the running server's release in the footer (links to the changelog).
    const { version } = await r.json().catch(() => ({}));
    const versionEl = document.getElementById("appVersion");
    if (version && versionEl && !versionEl.childElementCount) {
      const a = document.createElement("a");
      a.href = "https://github.com/resiz3d/genie-ui/blob/main/CHANGELOG.md";
      a.target = "_blank";
      a.rel = "noopener";
      a.textContent = `v${version}`;
      versionEl.append(" · ", a);
    }
  } catch {
    offlineEl.classList.remove("hidden");
  }
}
setInterval(checkServer, PING_INTERVAL_MS);
window.addEventListener("focus", checkServer);
checkServer(); // once at load too, so the footer version shows right away

// --- host stats readout (CPU / RAM / GPU / VRAM) --------------------------------
// Shown whenever a ComfyUI workflow is selected or a local run is in flight:
// polls every 2s during an active run, every 5s while idle. Hidden (and not polled)
// otherwise, so we don't shell out to nvidia-smi when ComfyUI isn't in play.
const comfyStatsEl = document.getElementById("comfyStats");
const comfyStatsTextEl = document.getElementById("comfyStatsText");
const freeVramBtn = document.getElementById("freeVramBtn");
const COMFY_STATS_ACTIVE_MS = 2000;
const COMFY_STATS_IDLE_MS = 5000;
let comfyStatsTimer = null;

function renderComfyStats(d) {
  if (!d) return;
  const pct = (v) => (v == null ? "–" : `${v}%`);
  const gb = (mib) => (mib / 1024).toFixed(1);
  const parts = [`CPU ${pct(d.cpu)}`];
  if (d.ram) {
    parts.push(`RAM ${d.ram.pct}% (${gb(d.ram.used)}/${gb(d.ram.total)} GB)`);
  } else {
    parts.push("RAM –");
  }
  parts.push(`GPU ${pct(d.gpu)}`);
  if (d.vram) {
    parts.push(
      `VRAM ${d.vram.pct}% (${gb(d.vram.used)}/${gb(d.vram.total)} GB)`,
    );
  } else {
    parts.push("VRAM –");
  }
  comfyStatsTextEl.textContent = `⚙ ${parts.join("   ·   ")}`;
}

// "Free VRAM": ComfyUI unloads its models and clears its cache between jobs, so with a
// run in flight it only takes effect once that run finishes. The readout refreshes
// shortly after so the drop shows.
freeVramBtn.addEventListener("click", async () => {
  const label = freeVramBtn.textContent;
  const running = [...liveStatus.values()].some((l) => l.isComfy && l.running);
  freeVramBtn.disabled = true;
  freeVramBtn.textContent = "Freeing…";
  let msg;
  try {
    const d = await fetch("/api/comfy/free", { method: "POST" }).then((r) =>
      r.json(),
    );
    msg =
      d?.code === 200 ?
        running ? "Frees after this run"
        : "Freed"
      : "Couldn't free";
  } catch {
    msg = "Couldn't free";
  }
  freeVramBtn.textContent = msg;
  scheduleComfyStats(1500);
  setTimeout(() => {
    freeVramBtn.textContent = label;
    freeVramBtn.disabled = false;
  }, 3000);
});

function scheduleComfyStats(delay) {
  clearTimeout(comfyStatsTimer);
  comfyStatsTimer = setTimeout(comfyStatsTick, delay);
}

async function comfyStatsTick() {
  const running = [...liveStatus.values()].some((l) => l.isComfy && l.running);
  if (!running) closePreviewStream(); // no run in flight — don't hold an idle stream open
  if (running || isComfy()) {
    try {
      const r = await fetch("/api/comfy/stats");
      const d = (await r.json())?.data;
      renderComfyStats(d);
      comfyQueued = new Set(d?.queued || []);
      renderHistoryBulk();
      comfyStatsEl.classList.remove("hidden");
    } catch {
      /* transient — keep the last reading */
    }
  } else {
    comfyStatsEl.classList.add("hidden");
  }
  scheduleComfyStats(running ? COMFY_STATS_ACTIVE_MS : COMFY_STATS_IDLE_MS);
}
comfyStatsTick();

// --- initial load ---------------------------------------------------------------
applyModelUI(); // sync title, button, and fields (nothing is picked yet)
loadProjects();
loadCredits();
loadGallery();
loadHistory().then(resumeFromHistory); // re-attach live status to any run still pending server-side
loadTagDefs(); // your own tags: the cards' switches and the Filter chips
loadWorkflows(); // add any local ComfyUI workflows to the model dropdown
