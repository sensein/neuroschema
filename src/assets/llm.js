// Optional on-device answers: a small open instruction model run in the browser with WebGPU (WebLLM), never a server.
//
// Strictly opt-in: nothing is downloaded until the person turns it on. Model weights come from Hugging Face, the
// WebGPU library (.wasm) from raw.githubusercontent.com (mlc-ai/binary-mlc-llm-libs) and the WebLLM runtime from
// jsDelivr (esm.run). The browser caches them after the first download. Without WebGPU, or if loading or generating
// fails, the chat answers with the ranked matches instead (engine.js).
const WEBLLM = "https://esm.run/@mlc-ai/web-llm@0.2.89";
export const RUNTIME_URL = WEBLLM;
// Copied from web-llm 0.2.89's prebuiltAppConfig (src/config.ts): `model` and `model_lib` of each id. Once the
// runtime is loaded, its own prebuiltAppConfig is used instead, so these only label the choice before any download.
const HF = "https://huggingface.co/mlc-ai/";
const LIB = "https://raw.githubusercontent.com/mlc-ai/binary-mlc-llm-libs/main/web-llm-models/v0_2_87/base/";
const v = (id, lib, vram, features = []) => ({ id, model: HF + id, lib: `${LIB}${lib}-webgpu.wasm`, vram, features });
// Small instruction models, smallest first. f16 needs the GPU's shader-f16 feature; f32 works wherever WebGPU does.
export const MODELS = [
  { key: "llama-1b", label: "Llama 3.2 1B", note: "fastest", size: "about 0.9 GB",
    f16: v("Llama-3.2-1B-Instruct-q4f16_1-MLC", "Llama-3.2-1B-Instruct-q4f16_1_cs1k", 879), f32: v("Llama-3.2-1B-Instruct-q4f32_1-MLC", "Llama-3.2-1B-Instruct-q4f32_1_cs1k", 1129) },
  { key: "qwen-1.5b", label: "Qwen2.5 1.5B", note: "fast, follows instructions well", size: "about 1 GB",
    f16: v("Qwen2.5-1.5B-Instruct-q4f16_1-MLC", "Qwen2-1.5B-Instruct-q4f16_1_cs1k", 1630), f32: v("Qwen2.5-1.5B-Instruct-q4f32_1-MLC", "Qwen2-1.5B-Instruct-q4f32_1_cs1k", 1889) },
  { key: "smollm2-1.7b", label: "SmolLM2 1.7B", note: "small", size: "about 1 GB",
    f16: v("SmolLM2-1.7B-Instruct-q4f16_1-MLC", "SmolLM2-1.7B-Instruct-q4f16_1_cs1k", 1774, ["shader-f16"]), f32: v("SmolLM2-1.7B-Instruct-q4f32_1-MLC", "SmolLM2-1.7B-Instruct-q4f32_1_cs1k", 2692) },
  { key: "gemma-2b", label: "Gemma 2 2B", note: "better answers", size: "about 1.5 GB",
    f16: v("gemma-2-2b-it-q4f16_1-MLC", "gemma-2-2b-it-q4f16_1_cs1k", 1895, ["shader-f16"]), f32: v("gemma-2-2b-it-q4f32_1-MLC", "gemma-2-2b-it-q4f32_1_cs1k", 2509) },
  { key: "llama-3b", label: "Llama 3.2 3B", note: "better answers, larger", size: "about 1.8 GB",
    f16: v("Llama-3.2-3B-Instruct-q4f16_1-MLC", "Llama-3.2-3B-Instruct-q4f16_1_cs1k", 2264), f32: v("Llama-3.2-3B-Instruct-q4f32_1-MLC", "Llama-3.2-3B-Instruct-q4f32_1_cs1k", 2952) },
  { key: "phi-3.5-mini", label: "Phi-3.5 mini", note: "largest, slowest", size: "about 2.2 GB",
    f16: v("Phi-3.5-mini-instruct-q4f16_1-MLC", "Phi-3.5-mini-instruct-q4f16_1_cs1k", 3672), f32: v("Phi-3.5-mini-instruct-q4f32_1-MLC", "Phi-3.5-mini-instruct-q4f32_1_cs1k", 5483) },
];
export const DEFAULT_MODEL = MODELS[0].key;
const KEY = "ondevice-ai";
const MODEL_KEY = "ondevice-model";

let state = { status: "off", progress: 0, text: "", model: null };
const listeners = new Set();
const set = (patch) => { state = { ...state, ...patch }; for (const f of listeners) f(state); };
export const getState = () => state;
export const onChange = (f) => { listeners.add(f); f(state); return () => listeners.delete(f); };
export const wanted = () => { try { return localStorage.getItem(KEY) === "on"; } catch { return false; } };
const remember = (on) => { try { on ? localStorage.setItem(KEY, "on") : localStorage.removeItem(KEY); } catch {} };
export const chosen = () => { let k = null; try { k = localStorage.getItem(MODEL_KEY); } catch {} return MODELS.find((m) => m.key === k) || MODELS[0]; };
const choose = (key) => { try { localStorage.setItem(MODEL_KEY, key); } catch {} };
export const label = (m = chosen()) => `${m.label} (on this device)`;
// Models under 3B parameters get a shorter planner prompt (acronyms only); under 1.5B the planner can be turned off.
export const isSmall = (m = chosen()) => ["llama-1b", "qwen-1.5b", "smollm2-1.7b", "gemma-2b"].includes(m.key);
export const isTiny = (m = chosen()) => ["llama-1b"].includes(m.key);

let engine = null, loading = null, loadedKey = null, webllm = null, f16 = null;

// WebGPU and shader-f16 support, without downloading anything.
async function gpuInfo() {
  if (!("gpu" in navigator)) return null;
  const adapter = await navigator.gpu.requestAdapter().catch(() => null);
  if (!adapter) return null;
  f16 = !!adapter.features?.has?.("shader-f16");
  return { f16 };
}
export async function supported() { return !!(await gpuInfo()); }
export const hasF16 = () => f16;
// The variant this device runs: q4f16 with shader-f16, otherwise q4f32.
export const variant = (m = chosen()) => (f16 ? m.f16 : m.f32);
// Where the files come from: the runtime's own prebuiltAppConfig once it is loaded, the copy above before that.
export function sources(m = chosen()) {
  const vr = variant(m);
  const live = webllm?.prebuiltAppConfig?.model_list?.find((x) => x.model_id === vr.id);
  return { id: vr.id, model: live?.model || vr.model, lib: live?.model_lib || vr.lib, vram: live?.vram_required_MB ?? vr.vram, runtime: WEBLLM };
}

// Whether a model's weights are already in the browser's cache. Uses WebLLM's own check once the runtime is loaded;
// before that, looks in the Cache Storage WebLLM writes to, so nothing is downloaded just to find out.
export async function isDownloaded(m) {
  const id = variant(m).id;
  try {
    if (webllm?.hasModelInCache) return await webllm.hasModelInCache(id);
    if (!("caches" in globalThis) || !(await caches.has("webllm/model"))) return false;
    const c = await caches.open("webllm/model");
    const prefix = sources(m).model.replace(/\/$/, "") + "/";
    return (await c.keys()).some((r) => r.url.startsWith(prefix));
  } catch {
    return false;
  }
}
export async function deleteDownloaded(m) {
  const id = variant(m).id;
  if (loadedKey === m.key) await disable(true);
  if (webllm?.deleteModelAllInfoInCache) return webllm.deleteModelAllInfoInCache(id);
  const { model, lib } = sources(m);
  const prefix = model.replace(/\/$/, "") + "/";
  for (const name of ["webllm/model", "webllm/config", "webllm/wasm"]) {
    if (!(await caches.has(name))) continue;
    const c = await caches.open(name);
    for (const r of await c.keys()) if (r.url.startsWith(prefix) || r.url === lib) await c.delete(r);
  }
}

// Turn the on-device AI on with a model (the saved one by default). Switching models unloads the current engine first.
export async function enable(key = chosen().key) {
  const m = MODELS.find((x) => x.key === key) || MODELS[0];
  choose(m.key);
  remember(true);
  if (engine && loadedKey === m.key) return engine;
  if (loading && loading.key === m.key) return loading.promise;
  if (engine || loading) await disable(true);
  const promise = (async () => {
    if (!(await gpuInfo())) {
      set({ status: "unsupported", text: "This browser or device doesn't support WebGPU." });
      throw new Error("WebGPU unavailable");
    }
    set({ status: "loading", progress: 0, text: "Starting…", model: label(m) });
    webllm ||= await import(WEBLLM);
    const e = await webllm.CreateMLCEngine(variant(m).id, {
      initProgressCallback: (p) => { if (loading?.key === m.key) set({ status: "loading", progress: Math.round((p.progress || 0) * 100), text: p.text || "" }); },
    });
    if (loading?.key !== m.key) { try { await e.unload?.(); } catch {} throw new Error("switched model"); }
    engine = e;
    loadedKey = m.key;
    loading = null;
    set({ status: "ready", progress: 100, text: "", model: label(m) });
    return engine;
  })().catch((err) => {
    if (loading?.key === m.key) {
      engine = null;
      loading = null;
      if (state.status !== "unsupported") set({ status: "error", text: String(err?.message || err) });
    }
    throw err;
  });
  loading = { key: m.key, promise };
  return promise;
}

// Turn it off. `keepWanted` unloads without forgetting the opt-in (used when switching or deleting a model).
export async function disable(keepWanted = false) {
  if (!keepWanted) remember(false);
  const e = engine;
  engine = null;
  loading = null;
  loadedKey = null;
  set({ status: "off", progress: 0, text: "", model: null });
  try { await e?.unload?.(); } catch {}
}

// The engine's `generate`: text pieces for chat messages, or nothing when the model isn't ready.
export function generator() {
  if (!engine || state.status !== "ready") return null;
  const e = engine;
  return async function* generate(messages, call = {}) {
    // Structured output is grammar-constrained in WebLLM: a JSON object that follows the schema.
    const format = call.json ? { response_format: { type: "json_object", schema: JSON.stringify(call.json.schema) } } : {};
    call.signal?.addEventListener("abort", () => { try { e.interruptGenerate(); } catch {} }, { once: true });
    const chunks = await e.chat.completions.create({ messages, stream: true, temperature: call.temperature ?? 0.2, max_tokens: call.maxTokens || 180, ...format });
    for await (const c of chunks) {
      const t = c.choices?.[0]?.delta?.content;
      if (t) yield t;
    }
  };
}
