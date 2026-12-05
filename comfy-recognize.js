// =========================================================================
// Data-driven ComfyUI node recognition.
//
// GENie's original path needs a workflow's values hand-tokenized ({{name=…}}).
// This module lets a *raw* ComfyUI API-format export drive the form instead: it
// walks the graph, matches each node by class_type against the library in
// node_types/*.json, and emits the same control list the token path produces —
// so the frontend renders it with no changes.
//
// The library is the brain. Adding support for a new node type is a new JSON
// file under node_types/ (or a new entry in an existing one); the only code that
// grows is the small closed set of *primitives* below — control kinds, match
// predicates, and value coercion — which node entries reference but never extend.
//
// A node entry describes ONLY the inputs worth exposing, each as a control. When
// an exposed input is wired from another node (a link [id, slot]) rather than a
// literal, we follow it back to the node that actually holds the editable value
// (a Primitive* provider), so e.g. a KSampler-fed CLIPTextEncode whose text comes
// from a PrimitiveStringMultiline exposes that primitive's string.
// =========================================================================
import fs from "fs";
import path from "path";

// --- Library loading ---------------------------------------------------------

// A node entry may live in any node_types/*.json, one file holding one or more
// entries under `nodes` (so related nodes — LoraLoader variants, say — can share
// a file). The map is class_type → entry; a later file wins a duplicate, with a
// warning, so a user drop-in can override a shipped entry the way workflows do.
function readNodeTypeDir(dir) {
  const map = new Map();
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return map; // no node_types/ dir — recognition simply finds nothing
  }
  for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!ent.isFile() || !ent.name.toLowerCase().endsWith(".json")) continue;
    if (ent.name.toLowerCase().endsWith(".readme.json")) continue;
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(path.join(dir, ent.name), "utf8"));
    } catch (err) {
      console.error(`node_types/${ent.name}: not valid JSON — skipped (${err.message})`);
      continue;
    }
    const nodes = doc?.nodes || {};
    for (const [classType, entry] of Object.entries(nodes)) {
      if (map.has(classType)) {
        console.warn(`node_types: duplicate class_type "${classType}" (${ent.name} overrides an earlier file)`);
      }
      map.set(classType, entry);
    }
  }
  return map;
}

// Cache the library, invalidating when any file in the dir changes (mtime/size),
// so a contributor dropping a new node_types/*.json is picked up without a
// restart — matching how the workflows dir hot-loads.
let _cache = { dir: null, sig: null, map: new Map() };
function dirSignature(dir) {
  try {
    const files = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith(".json")).sort();
    return files
      .map((f) => {
        const st = fs.statSync(path.join(dir, f));
        return `${f}:${st.mtimeMs}:${st.size}`;
      })
      .join("|");
  } catch {
    return "";
  }
}
export function loadNodeTypes(dir) {
  const sig = dirSignature(dir);
  if (_cache.dir === dir && _cache.sig === sig) return _cache.map;
  _cache = { dir, sig, map: readNodeTypeDir(dir) };
  return _cache.map;
}

// --- Graph helpers -----------------------------------------------------------

// A ComfyUI input value is a link when it's a [sourceNodeId, outputSlot] pair.
function asLink(v) {
  return Array.isArray(v) && v.length === 2 && (typeof v[0] === "string" || typeof v[0] === "number") ? v : null;
}

// Forward edges: producerId → [consumerId, …]. The graph stores links on the
// consumer (input → producer), so we invert once to answer "what does this feed?".
function forwardIndex(workflow) {
  const fwd = new Map();
  for (const [consumerId, node] of Object.entries(workflow || {})) {
    for (const v of Object.values(node?.inputs || {})) {
      const link = asLink(v);
      if (!link) continue;
      const src = String(link[0]);
      if (!fwd.has(src)) fwd.set(src, []);
      fwd.get(src).push(consumerId);
    }
  }
  return fwd;
}

// A stable, form-safe control name from a human label.
function slugify(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

// Coercion type for a literal, so the submitted value can be written back as the
// same JSON type the node originally held (a number stays a number, etc.).
function literalType(v) {
  if (typeof v === "number") return "number";
  if (typeof v === "boolean") return "boolean";
  return "string";
}

// Follow an exposed input to the node(s) that actually hold its editable value.
// A literal is editable in place. A link is followed to its source: a declared
// value-provider (a Primitive*) is followed into its own value input, and a node
// declaring `value_through` (a switch, a text preview, an LLM rewriting its prompt)
// is followed into each input it names — so one control can end in several places.
// A subgraph's prompt, say, is exported as the same literal on both branches of an
// If/Else switch, and both have to be written. A link into anything else is
// graph-driven and contributes nothing. Returns the editable leaves (possibly none);
// `via` collects the ids of the nodes passed through on the way.
function traceEditable(workflow, nodeTypes, nodeId, inputKey, seen = new Set(), via = []) {
  const node = workflow[nodeId];
  if (!node) return [];
  const v = node.inputs?.[inputKey];
  const link = asLink(v);
  if (!link) {
    if (v === undefined && seen.size) return []; // followed here, but the input isn't set
    return [{ id: String(nodeId), input: inputKey, value: v, type: literalType(v) }];
  }
  const srcId = String(link[0]);
  if (seen.has(srcId)) return []; // cycle guard
  seen.add(srcId);
  const srcEntry = workflow[srcId] && nodeTypes.get(workflow[srcId].class_type);
  const inputs =
    srcEntry?.value_source?.input ? [srcEntry.value_source.input]
    : Array.isArray(srcEntry?.value_through?.inputs) ? srcEntry.value_through.inputs
    : null;
  if (!inputs) return []; // link into something we can't edit
  via.push(srcId);
  return inputs.flatMap((k) => traceEditable(workflow, nodeTypes, srcId, k, seen, via));
}

// True when traced leaves are different places holding different numbers — the
// branches of a switch, each with its own value — rather than copies of one value.
function isNumberChoice(leaves) {
  const places = new Set(leaves.map((l) => `${l.id}.${l.input}`));
  if (places.size < 2 || leaves.some((l) => l.type !== "number")) return false;
  return new Set(leaves.map((l) => l.value)).size > 1;
}

// --- Match predicates (closed set) ------------------------------------------
// Each variant's `match` is an array of predicates; the variant claims a node
// when ANY predicate passes (OR). New node entries choose from these; they don't
// invent new ones — a genuinely new predicate is a rare, deliberate code change.
function nodeMatches(pred, ctx) {
  const { workflow, fwd, nodeTypes, nodeId } = ctx;
  switch (pred.when) {
    case "any":
      return true;
    case "only": {
      const cls = workflow[nodeId].class_type;
      let n = 0;
      for (const node of Object.values(workflow)) if (node.class_type === cls) n++;
      return n === 1;
    }
    case "feeds_output":
      return feedsOutput(ctx);
    case "produces":
      return producesTarget(workflow, nodeId, pred.target);
    case "produces_input":
      return producesInput(workflow, nodeId, pred.input);
    case "consumes": {
      // This node's own input (a named one, or any) is wired from a node of that class.
      const inputs = workflow[nodeId]?.inputs || {};
      const keys = pred.input ? [pred.input] : Object.keys(inputs);
      return keys.some((k) => {
        const link = asLink(inputs[k]);
        return !!link && workflow[link[0]]?.class_type === pred.source;
      });
    }
    case "title_matches": {
      const title = workflow[nodeId]?._meta?.title;
      if (typeof title !== "string" || !pred.pattern) return false;
      try {
        return new RegExp(pred.pattern, "i").test(title);
      } catch {
        return false;
      }
    }
    default:
      return false;
  }
}

// True when `nodeId` is the DIRECT upstream producer of `Class.input` on some
// node of that class — e.g. "produces KSampler.positive" is the node wired
// straight into a KSampler's positive input. Direct (not transitive) is what
// separates the real positive prompt from a node that only reaches it through a
// ConditioningZeroOut.
function producesTarget(workflow, nodeId, target) {
  if (!target || !target.includes(".")) return false;
  const dot = target.indexOf(".");
  const cls = target.slice(0, dot);
  const input = target.slice(dot + 1);
  for (const node of Object.values(workflow)) {
    if (node.class_type !== cls) continue;
    const link = asLink(node.inputs?.[input]);
    if (link && String(link[0]) === String(nodeId)) return true;
  }
  return false;
}

// True when `nodeId` is the direct upstream producer of an input named `input` on
// ANY node, whatever its class — e.g. "produces_input audio_vae" distinguishes the
// audio VAE loader from the image one without naming the consuming node type.
function producesInput(workflow, nodeId, input) {
  if (!input) return false;
  for (const node of Object.values(workflow)) {
    const link = asLink(node.inputs?.[input]);
    if (link && String(link[0]) === String(nodeId)) return true;
  }
  return false;
}

function feedsOutput(ctx) {
  const { workflow, fwd, nodeTypes, nodeId } = ctx;
  const stack = [String(nodeId)];
  const visited = new Set();
  while (stack.length) {
    const cur = stack.pop();
    if (visited.has(cur)) continue;
    visited.add(cur);
    const node = workflow[cur];
    if (node && nodeTypes.get(node.class_type)?.output) return true;
    for (const next of fwd.get(cur) || []) stack.push(next);
  }
  return false;
}

// --- Recognition -------------------------------------------------------------

// Normalize an entry's recognize block to a list of variants. Shorthand
// `recognize.inputs` (no gating) becomes a single `any` variant.
function variantsOf(entry) {
  const rec = entry?.recognize;
  if (!rec) return [];
  if (Array.isArray(rec.variants)) return rec.variants;
  if (rec.inputs) return [{ match: [{ when: "any" }], expose: rec.inputs }];
  return [];
}

// Walk the workflow and produce a control per exposed, editable input. Each
// control mirrors the token shape the frontend already renders — {name, default,
// options, width, order} — plus `owner` (the node/input whose /object_info
// describes it, for combo/number enrichment) and `targets` (where the value is
// written at submit). Names are made unique with numeric suffixes.
//
// Returns { controls, references, handledNodeIds, bypassable, promptEcho }. Pure and offline: no
// ComfyUI needed.
export function recognizeWorkflow(workflow, nodeTypes) {
  if (!workflow || typeof workflow !== "object") return { controls: [], references: [], handledNodeIds: new Set(), bypassable: [], promptEcho: null };
  const fwd = forwardIndex(workflow);
  const controls = [];
  // Node ids GENie surfaced a control for (or traced a value out of). Everything
  // else runs exactly as exported — the caller lists those as "unknown" node types.
  const handledNodeIds = new Set();
  const usedNames = new Map(); // base name → count, for de-duping

  // Stable order: by numeric node id when possible, so control order is
  // deterministic before per-control `order` hints re-sort in the UI. Subgraph ids
  // ("23:2", "23:16") compare number-aware too, so they keep the graph's order —
  // as text "23:16" came first, and a re-export with plain ids then swapped which
  // node got `clip_name` vs `clip_name_2` under the same saved settings.
  const ids = Object.keys(workflow).sort((a, b) => {
    const na = Number(a), nb = Number(b);
    return Number.isFinite(na) && Number.isFinite(nb) ?
        na - nb
      : String(a).localeCompare(String(b), undefined, { numeric: true });
  });

  // Pre-pass: dynamic reference collections (1+ images/videos/audio wired into a
  // node's dotted inputs). We describe each collection for the UI + submit-time
  // injection, and mark the loader nodes already wired into one as "consumed" so
  // they don't also render as standalone controls or count as unknown.
  const references = [];
  const consumed = new Set();
  for (const nodeId of ids) {
    const node = workflow[nodeId];
    const entry = nodeTypes.get(node?.class_type);
    if (!entry) continue;
    const ctx = { workflow, fwd, nodeTypes, nodeId };
    const variant = variantsOf(entry).find((v) => (v.match || [{ when: "any" }]).some((p) => nodeMatches(p, ctx)));
    if (!variant?.references) continue;
    for (const rc of variant.references) {
      const loaders = new Set(); // the export's own loaders wired into this collection
      for (const w of rc.wires || []) {
        for (const [k, v] of Object.entries(node.inputs || {})) {
          if (k.startsWith(w.prefix) && asLink(v)) loaders.add(String(v[0]));
        }
      }
      for (const id of loaders) consumed.add(id);
      // `mirrors`: other nodes that take the same files (a Batch Images feeding an LLM
      // the pictures the encoder also gets). Each resolves to the node of that class
      // already sharing one of this collection's loaders — or the only one there is —
      // and becomes one more wire, addressed to that node instead of the target.
      const wires = (rc.wires || []).map((w) => ({ ...w }));
      for (const m of rc.mirrors || []) {
        const ofClass = ids.filter((id) => workflow[id]?.class_type === m.class_type);
        const sharing = ofClass.filter((id) =>
          Object.entries(workflow[id].inputs || {}).some(
            ([k, v]) => k.startsWith(m.prefix) && asLink(v) && loaders.has(String(v[0])),
          ),
        );
        const found = sharing.length ? sharing : ofClass.length === 1 ? ofClass : [];
        for (const id of found) {
          wires.push({ prefix: m.prefix, slot: m.slot || 0, start: m.start, nodeId: String(id), mirror: true });
          handledNodeIds.add(String(id));
        }
      }
      references.push({
        name: rc.name,
        kind: rc.kind,
        label: rc.label || rc.name,
        max: Number.isFinite(rc.max) ? rc.max : 9,
        order: Number.isFinite(rc.order) ? rc.order : null,
        width: rc.width || "full",
        targetNodeId: String(nodeId),
        loader: rc.loader,
        wires,
        // `tail`: each file can be trimmed to its last N seconds by a frame skip on its
        // loader — { input, grid } (see applyReferenceCollections / the server's tails).
        ...(rc.tail ? { tail: { input: rc.tail.input || "skip_first_frames", grid: rc.tail.grid || null } } : {}),
      });
      handledNodeIds.add(String(nodeId));
    }
  }
  for (const id of consumed) handledNodeIds.add(id);

  for (const nodeId of ids) {
    if (consumed.has(String(nodeId))) continue; // managed by a reference collection
    const node = workflow[nodeId];
    const entry = nodeTypes.get(node?.class_type);
    if (!entry) continue;
    const variants = variantsOf(entry);
    if (!variants.length) continue;
    const ctx = { workflow, fwd, nodeTypes, nodeId };
    const variant = variants.find((v) => (v.match || [{ when: "any" }]).some((p) => nodeMatches(p, ctx)));
    if (!variant?.expose) continue;

    // Controls from one node instance share a group, so the UI can render them
    // under one collapsible per-node section. The label comes from the variant, the
    // entry's display_name, the node's own title, then the class_type.
    const group = {
      key: String(nodeId),
      label: variant.group || entry.display_name || node._meta?.title || node.class_type,
      collapsed: variant.collapsed === true, // section starts closed (loaders, save node, …)
      // A live readout the UI computes from this section's controls (the size a
      // Resolution Selector will output) — `{ kind, …input keys }`, see node_types/README.
      ...(variant.preview ? { preview: variant.preview } : {}),
    };

    for (const [inputKey, spec] of Object.entries(variant.expose)) {
      const via = [];
      const leaves = traceEditable(workflow, nodeTypes, nodeId, inputKey, new Set(), via);
      if (!leaves.length) continue; // graph-driven, nothing editable — skip silently
      // A switch between two different numbers (20 steps, or 8 with a Lightning LoRA)
      // is a choice, not copies of one value: one box would overwrite both. The switch's
      // own entry exposes each branch (logic.json); failing that, the primitives behind
      // it get their standalone controls below. Text is left alone — a prompt's copies
      // may differ only because one was left stale.
      if (isNumberChoice(leaves)) continue;
      handledNodeIds.add(String(nodeId)); // exposed a control on this node
      // …and surfaced these nodes' values (a provider, or what the value passed through)
      for (const id of via) handledNodeIds.add(id);
      for (const leaf of leaves) handledNodeIds.add(leaf.id);
      // Several leaves hold copies of one value; show the first that has something.
      const traced = leaves.find((l) => l.value != null && l.value !== "") || leaves[0];
      const base = spec.name || inputKey;
      // De-dupe: first use keeps the bare name; a second node wanting it gets _2.
      const count = usedNames.get(base) || 0;
      usedNames.set(base, count + 1);
      const name = count === 0 ? base : `${base}_${count + 1}`;
      controls.push({
        name,
        label: spec.label || null,
        default: traced.value == null ? "" : String(traced.value),
        control: spec.control || null, // the declared kind — lets the UI pick a widget offline
        options: Array.isArray(spec.options) ? spec.options : [],
        width: spec.width || null,
        order: Number.isFinite(spec.order) ? spec.order : null,
        multiline: spec.control === "text" && spec.multiline === true ? true : undefined,
        recommended: spec.recommended, // what the section's Reset restores, over ComfyUI's node default
        group,
        // The node whose /object_info describes this input's choices/range. For a
        // literal that's the node itself; for a traced value it's still the
        // semantic owner (e.g. KSampler.sampler_name), which is what carries the
        // combo/number metadata.
        owner: { id: String(nodeId), classType: node.class_type, input: inputKey },
        // Where the value is written at submit — the traced editable location.
        targets: leaves.map((l) => ({ id: l.id, input: l.input, type: l.type })),
        via, // the nodes the value passes through on its way to this input
        // On a node with a `swap` entry, these controls belong to its own class and
        // are set aside when the swap's toggle switches it to the other loader.
        swap: entry.swap?.class_type ? { node: String(nodeId), side: "base" } : undefined,
      });
    }

    // `swap`: an interchangeable loader class (UNETLoader ↔ UnetLoaderGGUF — same
    // MODEL output, different file format). The section gets a toggle, plus the other
    // class's own controls; at generate time a checked toggle rewrites the node's
    // class_type and keeps only the swap's inputs (see applySwaps).
    const sw = entry.swap;
    if (sw?.class_type && controls.some((c) => c.swap?.node === String(nodeId))) {
      const uniq = (base) => {
        const count = usedNames.get(base) || 0;
        usedNames.set(base, count + 1);
        return count === 0 ? base : `${base}_${count + 1}`;
      };
      const t = sw.toggle || {};
      controls.push({
        name: uniq(t.name || "use_alternate_loader"),
        label: t.label || `Use ${sw.class_type}`,
        default: "false",
        control: "toggle",
        options: [],
        width: "full",
        order: Number.isFinite(t.order) ? t.order : null,
        recommended: false,
        group,
        owner: null, // no node input of its own — nothing to enrich from /object_info
        targets: [], // applyRecognizedValues writes nothing for it
        swap: { node: String(nodeId), side: "toggle", to: sw.class_type, package: sw.package || null },
      });
      for (const [inputKey, spec] of Object.entries(sw.expose || {})) {
        controls.push({
          name: uniq(spec.name || inputKey),
          label: spec.label || null,
          default: "",
          control: spec.control || null,
          options: Array.isArray(spec.options) ? spec.options : [],
          width: spec.width || null,
          order: Number.isFinite(spec.order) ? spec.order : null,
          recommended: spec.recommended,
          group,
          // /object_info describes this input under the *other* class (its file list).
          owner: { id: String(nodeId), classType: sw.class_type, input: inputKey },
          targets: [{ id: String(nodeId), input: inputKey, type: "string" }],
          swap: { node: String(nodeId), side: "alt" },
        });
      }
    }
  }

  // Standalone primitive value nodes that nothing else surfaced — e.g. a Float wired
  // into a math node we don't model. Expose the value directly, labeled by the node's
  // own title, and let the rest of the graph run as-is. A primitive already traced
  // into another control (a prompt fed from a PrimitiveStringMultiline) is in
  // handledNodeIds, so it isn't doubled. This keeps arbitrary workflows fluid without
  // modelling every intermediate node.
  for (const nodeId of ids) {
    const node = workflow[nodeId];
    const vs = nodeTypes.get(node?.class_type)?.value_source;
    if (!vs?.input || handledNodeIds.has(String(nodeId))) continue;
    // Wired to nothing (a spare value parked in the export) — editing it does nothing.
    if (!(fwd.get(String(nodeId)) || []).length) continue;
    const val = node.inputs?.[vs.input];
    if (val === undefined || asLink(val) || (val && typeof val === "object")) continue; // not an editable literal
    const label = node._meta?.title || node.class_type;
    const base = slugify(label) || `value_${nodeId}`;
    const count = usedNames.get(base) || 0;
    usedNames.set(base, count + 1);
    const name = count === 0 ? base : `${base}_${count + 1}`;
    const type = typeof val === "number" ? "number" : typeof val === "boolean" ? "boolean" : "string";
    controls.push({
      name,
      label,
      default: val == null ? "" : String(val),
      options: [],
      width: "full",
      order: null,
      multiline: /multiline/i.test(node.class_type) || undefined,
      group: { key: String(nodeId), label, collapsed: false },
      owner: { id: String(nodeId), classType: node.class_type, input: vs.input },
      targets: [{ id: String(nodeId), input: vs.input, type }],
    });
    handledNodeIds.add(String(nodeId));
  }

  // Optional model-patch nodes the library marks `bypassable` (Sage Attention, an
  // attention backend, a step-forecasting cache, …) get the same enable/disable toggle
  // a workflow can ask for with `_meta.bypassable`, so a raw export needs no hand edit.
  // The toggle is itself a control, so the node counts as handled.
  const bypassable = [];
  for (const nodeId of ids) {
    const node = workflow[nodeId];
    const entry = nodeTypes.get(node?.class_type);
    if (!entry?.bypassable) continue;
    bypassable.push({
      id: String(nodeId),
      title: entry.bypass_label || node._meta?.title || entry.display_name || node.class_type,
      off: entry.bypassed_by_default === true,
    });
    handledNodeIds.add(String(nodeId));
  }

  // The node that reports the prompt as it was actually used. When the prompt reaches
  // its encoder through a text preview (`reports_text`), that preview's output is the
  // final text — after an LLM enhancer rewrote it, when one is switched on.
  const promptCtrl = controls.find((c) => c.name === "prompt");
  const promptEcho =
    (promptCtrl?.via || []).find((id) => nodeTypes.get(workflow[id]?.class_type)?.reports_text) || null;

  return { controls, references, handledNodeIds, bypassable, promptEcho };
}

// How many sampler passes one run reports as a single progress bar. Some nodes run
// the sampler more than once and scale ComfyUI's progress `max` to match — Spectrum's
// offline smoothing replay reports `2 × steps` for a capture pass plus a replay pass.
// A node_types entry declares that with
//   "progress_passes": { "passes": 2, "when": [{ "input": "…", "equals": true, "default": true }] }
// and it applies when every `when` condition holds on the node's literal input (a
// wired or absent input counts as its `default`). Call this on the prepared workflow
// (values applied, bypassed nodes removed). Returns 1 when nothing multiplies.
export function progressPasses(workflow, nodeTypes) {
  let passes = 1;
  for (const node of Object.values(workflow || {})) {
    const spec = nodeTypes.get(node?.class_type)?.progress_passes;
    if (!spec || !Number.isInteger(spec.passes) || spec.passes < 2) continue;
    const holds = (spec.when || []).every((c) => {
      const raw = node.inputs?.[c.input];
      const v = raw === undefined || asLink(raw) ? c.default : raw;
      return v === c.equals;
    });
    if (holds) passes = Math.max(passes, spec.passes);
  }
  return passes;
}

// Find the largest numeric node id in a workflow (new injected nodes get ids above
// it, so they never collide with the export's own ids).
function maxNumericId(workflow) {
  let max = 0;
  for (const id of Object.keys(workflow)) {
    const n = Number(id);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return max;
}

// True when any node input links to `id` (so we don't prune a still-used node).
function isReferencedBy(workflow, id) {
  for (const node of Object.values(workflow)) {
    for (const v of Object.values(node?.inputs || {})) {
      if (asLink(v) && String(v[0]) === String(id)) return true;
    }
  }
  return false;
}

// Inject the user's reference media into a (clone of a) workflow, in place. For each
// collection with provided files, we clear the target node's existing wiring for it,
// create one media-loader node per file, and wire them into the dotted inputs
// (mirroring the tokenized MiniMax workflow). A collection with no provided files
// keeps the export's baked wiring, except for slots the export ships empty (see
// dropEmptyReferenceSlots). Orphaned original loaders are pruned.
//
// `provided` is { collectionName: [comfyFilename, …] }. `references` comes from
// recognizeWorkflow(workflow).references.
// A reference slot whose loader carries no filename — a workflow shared without its
// author's local file — would make ComfyUI open its input *folder* ("LoadImage:
// [Errno 13] Permission denied: …/input"), so it's unwired and pruned and the run
// simply goes without that reference. Slots with a real filename are left alone.
function dropEmptyReferenceSlots(workflow, ref) {
  const loaders = new Set();
  for (const w of ref.wires || []) {
    const inputs = wireNode(workflow, ref, w)?.inputs;
    if (!inputs) continue;
    for (const k of Object.keys(inputs)) {
      if (!k.startsWith(w.prefix)) continue;
      const link = asLink(inputs[k]);
      const file = link && workflow[link[0]]?.inputs?.[ref.loader.input];
      if (typeof file === "string" && !file.trim()) {
        loaders.add(String(link[0]));
        delete inputs[k];
      }
    }
  }
  for (const id of loaders) if (!isReferencedBy(workflow, id)) delete workflow[id];
  dropEmptyMirrors(workflow, ref);
}

// The node a wire writes to: the collection's target, or the mirror node it names.
function wireNode(workflow, ref, w) {
  return workflow[w.nodeId || ref.targetNodeId];
}

// A mirror node left with no files (a Batch Images with nothing to batch) can't run,
// so it goes too, along with the links into it — what it fed runs without the media.
function dropEmptyMirrors(workflow, ref) {
  for (const w of ref.wires || []) {
    if (!w.mirror) continue;
    const node = workflow[w.nodeId];
    if (!node || Object.keys(node.inputs || {}).some((k) => k.startsWith(w.prefix))) continue;
    for (const n of Object.values(workflow)) {
      for (const [k, v] of Object.entries(n.inputs || {})) {
        if (asLink(v) && String(v[0]) === String(w.nodeId)) delete n.inputs[k];
      }
    }
    delete workflow[w.nodeId];
  }
}

// Returns { "<name>_<n>": loaderId } for each loader injected (n counts from 1, the
// same slot names the form uses), so per-file tails can find their loader.
export function applyReferenceCollections(workflow, references, provided) {
  const injected = {};
  if (!references?.length || !provided) return injected;
  let nextId = maxNumericId(workflow) + 1;
  for (const ref of references) {
    const files = Array.isArray(provided[ref.name]) ? provided[ref.name].filter(Boolean) : null;
    if (!files || !files.length) {
      dropEmptyReferenceSlots(workflow, ref); // keep baked files, drop blank slots
      continue;
    }
    if (!workflow[ref.targetNodeId]?.inputs) continue;
    // Clear the collection's current wiring, remembering the loaders it pointed to.
    const oldLoaders = new Set();
    for (const w of ref.wires || []) {
      const inputs = wireNode(workflow, ref, w)?.inputs;
      if (!inputs) continue;
      for (const k of Object.keys(inputs)) {
        if (!k.startsWith(w.prefix)) continue;
        const link = asLink(inputs[k]);
        if (link) oldLoaders.add(String(link[0]));
        delete inputs[k];
      }
    }
    // One loader node per file, wired into slot i of every wire of this collection
    // (counting from the wire's `start` — some nodes number their slots from 1).
    files.slice(0, ref.max).forEach((filename, i) => {
      const loaderId = String(nextId++);
      workflow[loaderId] = {
        inputs: { [ref.loader.input]: filename, ...(ref.loader.defaults || {}) },
        class_type: ref.loader.class_type,
        // The tail settings travel on the loader, where the server's tail code reads them.
        ...(ref.tail ?
          { _meta: { tail_input: ref.tail.input, ...(ref.tail.grid ? { tail_frame_grid: ref.tail.grid } : {}) } }
        : {}),
      };
      injected[`${ref.name}_${i + 1}`] = loaderId;
      for (const w of ref.wires || []) {
        const inputs = wireNode(workflow, ref, w)?.inputs;
        // An `exact` wire is a plain single input (GetVideoComponents.video): the prefix
        // is the whole input name, with no slot number appended.
        const key = w.exact ? w.prefix : `${w.prefix}${i + (w.start || 0)}`;
        if (inputs) inputs[key] = [loaderId, w.slot];
      }
    });
    // Prune the export's original loaders if nothing references them any more.
    for (const id of oldLoaders) if (!isReferencedBy(workflow, id)) delete workflow[id];
  }
  return injected;
}

// Coerce a submitted value to the JSON type the target input originally held, so
// ComfyUI receives a number where it expects one, etc. Empty string on a number
// falls back to leaving the value untouched (handled by the caller).
function coerce(value, type) {
  if (type === "number") {
    const n = Number(value);
    return Number.isFinite(n) ? n : value;
  }
  if (type === "boolean") {
    if (typeof value === "boolean") return value;
    return value === "true" || value === "1" || value === 1;
  }
  return value == null ? "" : String(value);
}

// Write recognized control values into a (clone of a) workflow, in place. Only
// controls the caller actually supplied a value for are applied; the rest keep
// the literals already in the JSON. Mirrors substituteWorkflow for the token
// path, but patches typed node inputs directly instead of string placeholders.
// Loader swaps (an entry's `swap`, e.g. Load Diffusion Model → Unet Loader GGUF).
// Returns the controls whose values should be written: a node's own-class controls
// when its toggle is off, the swap's controls when it's on. A switched node gets its
// new class_type and only the swap's inputs (the GGUF loader has no weight_dtype).
// Call before applyRecognizedValues, with its result in place of the controls.
export function applySwaps(workflow, controls, values) {
  const on = new Map(); // node id → class it switches to
  for (const c of controls || []) {
    if (c.swap?.side !== "toggle") continue;
    const v = values && c.name in values ? values[c.name] : c.default;
    if (coerce(v, "boolean")) on.set(c.swap.node, c.swap.to);
  }
  for (const [id, to] of on) {
    const node = workflow[id];
    if (!node) continue;
    const keep = new Set(
      (controls || []).filter((c) => c.swap?.node === id && c.swap.side === "alt").map((c) => c.owner.input),
    );
    node.class_type = to;
    node.inputs = Object.fromEntries(Object.entries(node.inputs || {}).filter(([k]) => keep.has(k)));
  }
  const kept = (controls || []).filter((c) => {
    if (!c.swap || c.swap.side === "toggle") return true;
    return (c.swap.side === "alt") === on.has(c.swap.node);
  });
  return { controls: kept, swapped: on };
}

export function applyRecognizedValues(workflow, controls, values) {
  if (!controls?.length || !values) return workflow;
  for (const ctrl of controls) {
    if (!(ctrl.name in values)) continue;
    const raw = values[ctrl.name];
    if (raw === undefined || raw === null) continue;
    for (const t of ctrl.targets || []) {
      const node = workflow[t.id];
      if (!node?.inputs) continue;
      node.inputs[t.input] = coerce(raw, t.type);
    }
  }
  return workflow;
}
