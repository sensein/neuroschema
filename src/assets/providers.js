// Bring-your-own-key answer writers for the chat: OpenAI-compatible APIs (OpenAI, Mistral, OpenRouter, or any
// compatible server such as a local Ollama or LM Studio) and Anthropic. Requests go straight from this browser to the
// chosen provider; the key never leaves the browser otherwise and is never put in a URL or a log.
//
// Keys are kept in sessionStorage only (gone when the tab closes); never in localStorage, URLs or logs.
// "Forget key" removes it. Keys left in localStorage by older versions are deleted on load.

export const PROVIDERS = {
  openai: { label: "OpenAI", kind: "openai", base: "https://api.openai.com/v1", model: "gpt-4.1-mini", keyRequired: true, terms: "https://openai.com/policies/", keys: "https://platform.openai.com/api-keys" },
  anthropic: { label: "Anthropic", kind: "anthropic", base: "https://api.anthropic.com/v1", model: "claude-haiku-5-5", keyRequired: true, terms: "https://www.anthropic.com/legal", keys: "https://console.anthropic.com/settings/keys" },
  mistral: { label: "Mistral", kind: "openai", base: "https://api.mistral.ai/v1", model: "mistral-small-latest", keyRequired: true, terms: "https://mistral.ai/terms", keys: "https://console.mistral.ai/api-keys" },
  openrouter: { label: "OpenRouter", kind: "openai", base: "https://openrouter.ai/api/v1", model: "openai/gpt-4.1-mini", keyRequired: true, terms: "https://openrouter.ai/terms", keys: "https://openrouter.ai/settings/keys" },
  custom: { label: "Custom (OpenAI-compatible)", kind: "openai", base: "", model: "llama3.2:1b", keyRequired: false, terms: null, keys: null },
};
// Curated, inexpensive picks per preset; the first is the default. Filled out from the provider's /models once a key
// is set (OpenRouter's list is public). "custom" has no curated list: its models come from the server's /models.
export const CURATED = {
  openai: ["gpt-4.1-mini", "gpt-4.1-nano", "gpt-4o-mini", "gpt-5.4-mini", "gpt-5-mini"],
  anthropic: ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"],
  mistral: ["mistral-small-latest", "ministral-8b-latest", "ministral-3b-latest", "mistral-medium-latest"],
  openrouter: ["openai/gpt-4.1-mini", "anthropic/claude-haiku-5.5", "google/gemini-3.5-flash-lite", "mistralai/mistral-small-2603", "deepseek/deepseek-v3.2", "meta-llama/llama-3.3-70b-instruct"],
  custom: [],
};
const SETTINGS = "answer-writer";
const KEY_PREFIX = "answer-writer-key:";
const MAX_TOKENS = 180;

// ---------- settings and keys ----------
const read = (s, k) => { try { return s.getItem(k); } catch { return null; } };
const write = (s, k, v) => { try { v == null ? s.removeItem(k) : s.setItem(k, v); } catch {} };
export function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS) || "{}");
    const mode = { device: "webgpu", api: "byot" }[s.mode] || s.mode;
    return { mode: MODES.includes(mode) ? mode : "rules", provider: PROVIDERS[s.provider] ? s.provider : "openai",
      models: s.models || {}, baseUrl: s.baseUrl || "" };
  } catch {
    return { mode: "rules", provider: "openai", models: {}, baseUrl: "" };
  }
}
export const saveSettings = (s) => write(localStorage, SETTINGS, JSON.stringify({ mode: s.mode, provider: s.provider, models: s.models || {}, baseUrl: s.baseUrl || "" }));
export const MODES = ["rules", "webgpu", "byot"];
// Secrets never persist: purge any key an older version left in localStorage.
for (const id of Object.keys(PROVIDERS)) write(globalThis.localStorage, KEY_PREFIX + id, null);
export const getKey = (provider) => read(sessionStorage, KEY_PREFIX + provider) || "";
export function setKey(provider, key) {
  write(sessionStorage, KEY_PREFIX + provider, null);
  if (key) write(sessionStorage, KEY_PREFIX + provider, key);
}
export function forgetKey(provider) {
  write(sessionStorage, KEY_PREFIX + provider, null);
  write(localStorage, KEY_PREFIX + provider, null);
}
export const modelOf = (s) => (s.models?.[s.provider] || PROVIDERS[s.provider].model);
export const baseOf = (s) => (s.provider === "custom" ? String(s.baseUrl || "").trim() : PROVIDERS[s.provider].base).replace(/\/+$/, "");
export const labelOf = (s) => `${PROVIDERS[s.provider].label.replace(/ \(.*\)$/, "")} · ${modelOf(s)}`;

// ---------- requests ----------
// Failures carry a category (auth, rate_limit, timeout, invalid_output, unavailable, config) and a short reason of
// our own. Provider error text is never shown or logged: it can echo the key or the prompt.
export const ERROR_TEXT = {
  auth: "the key was not accepted, or it has no access to this model",
  rate_limit: "the rate limit or quota was reached",
  timeout: "it took too long to answer",
  invalid_output: "its answer could not be used",
  unavailable: "the service could not be reached or is unavailable",
  config: "this model rejected a setting",
};
// detail narrows a category for the person: "no_key", "model" (unknown model or URL), "network" (unreachable).
export function providerError(category, message, detail = null) {
  const e = new Error(message || ERROR_TEXT[category] || "error");
  e.category = category;
  if (detail) e.detail = detail;
  return e;
}
function reasonFor(status, body, label) {
  if (status === 401 || status === 403) return providerError("auth", `${label}: key not accepted or no access to this model`);
  if (status === 429) return providerError("rate_limit", `${label}'s rate limit or quota was reached`);
  if (status === 404) return providerError("unavailable", `${label} doesn't know this model or URL`, "model");
  void body;
  return providerError("unavailable", `${label} returned an error (HTTP ${status})`);
}

// The request for one chat turn: OpenAI-compatible or Anthropic Messages, streamed.
export function buildRequest(s, key, messages, { maxTokens = MAX_TOKENS, temperature = 0.2, siteUrl = "", siteName = "", json = null } = {}) {
  const p = PROVIDERS[s.provider];
  const base = baseOf(s);
  if (!base) throw new Error("Enter the server's base URL");
  if (p.kind === "anthropic") {
    const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
    return {
      url: `${base}/messages`,
      init: {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" },
        body: JSON.stringify({ model: modelOf(s), max_tokens: maxTokens, stream: true, ...(system ? { system } : {}), messages: messages.filter((m) => m.role !== "system"),
          // Structured output: one tool whose input is the JSON, and the model is made to call it.
          ...(json ? { tools: [{ name: json.name, description: "Return the result as this JSON object.", input_schema: json.schema }], tool_choice: { type: "tool", name: json.name } } : {}) }),
      },
    };
  }
  const headers = { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) };
  if (s.provider === "openrouter") Object.assign(headers, { "HTTP-Referer": siteUrl, "X-Title": siteName });
  const model = modelOf(s);
  // OpenAI: always max_completion_tokens (every current chat model accepts it), with room for models that reason first.
  const tuning = s.provider === "openai" ? { temperature, max_completion_tokens: Math.max(maxTokens * 6, 256) } : { temperature, max_tokens: maxTokens };
  const body = { model, messages, stream: true, ...tuning };
  if (json) {
    // Structured output: OpenAI takes a strict JSON schema; Mistral and OpenRouter a JSON object (the schema is in the prompt);
    // other servers try the schema, then a JSON object, then nothing (remembered per model).
    const level = s.provider === "openai" ? "schema" : s.provider === "custom" ? loadFix(s).json || "schema" : "object";
    if (level === "schema") body.response_format = { type: "json_schema", json_schema: { name: json.name, strict: true, schema: json.schema } };
    else if (level === "object") body.response_format = { type: "json_object" };
  }
  applyFix(body, loadFix(s));
  return { url: `${base}/chat/completions`, init: { method: "POST", headers, body: JSON.stringify(body) } };
}

// ---------- adapting to models that reject a parameter ----------
// A 400 such as "Unsupported parameter: 'max_tokens' … Use 'max_completion_tokens' instead" or "Unsupported value:
// 'temperature'" names what to drop or rename. The fix is kept per provider and model for this tab (sessionStorage).
const FIX_PREFIX = "answer-writer-fix:";
const fixes = new Map();
const fixKey = (s) => `${s.provider}:${modelOf(s)}`;
function loadFix(s) {
  const k = fixKey(s);
  if (!fixes.has(k)) {
    let f = null;
    try { f = JSON.parse(sessionStorage.getItem(FIX_PREFIX + k)); } catch {}
    fixes.set(k, f && typeof f === "object" ? { drop: f.drop || [], rename: f.rename || {}, ...(f.json ? { json: f.json } : {}) } : { drop: [], rename: {} });
  }
  return fixes.get(k);
}
function saveFix(s, f) {
  fixes.set(fixKey(s), f);
  try { sessionStorage.setItem(FIX_PREFIX + fixKey(s), JSON.stringify(f)); } catch {}
}
function applyFix(body, f) {
  if (f.json === "none") delete body.response_format;
  for (const [from, to] of Object.entries(f.rename)) if (from in body) { body[to] = body[from]; delete body[from]; }
  for (const d of f.drop) delete body[d];
}
// The parameter a 400 complains about, and its suggested replacement, if the message says so.
export function paramProblem(msg) {
  const m = String(msg || "");
  const param = m.match(/Unsupported (?:parameter|value):\s*'([\w.]+)'/i)?.[1] || m.match(/'([\w.]+)' (?:is|are) not supported/i)?.[1]
    || m.match(/(?:parameter|argument)\s+'?([\w.]+)'?\s+(?:is\s+)?(?:not supported|unsupported|not allowed)/i)?.[1];
  if (!param) return null;
  const use = m.match(/Use '([\w.]+)' instead/i)?.[1] || null;
  return { param, use: use && use !== param ? use : null };
}
const errorMessage = (body) => body?.error?.message || body?.message || (typeof body?.error === "string" ? body.error : "");

// ---------- model lists ----------
const headersFor = (s, key) => (PROVIDERS[s.provider].kind === "anthropic"
  ? { "x-api-key": key, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" }
  : key ? { authorization: `Bearer ${key}` } : {});
export function modelsRequest(s, key) {
  const base = baseOf(s);
  if (!base) throw new Error("Enter the server's base URL");
  return { url: `${base}/models${PROVIDERS[s.provider].kind === "anthropic" ? "?limit=1000" : ""}`, init: { method: "GET", headers: headersFor(s, key) } };
}
// Which listed models can write a chat answer. Conservative where the provider says little.
const NOT_CHAT = /(embed|moderation|whisper|tts|transcribe|audio|realtime|image|dall-e|davinci|babbage|search|ocr|computer-use|deep-research|codex)/i;
function chatOnly(provider, m) {
  const id = String(m.id || "");
  if (!id || NOT_CHAT.test(id)) return false;
  if (provider === "openai") return /^(gpt-|chatgpt-|o\d)/.test(id) && !/instruct/.test(id) && !/-\d{4}-\d{2}-\d{2}$/.test(id) && !/-pro\b/.test(id);
  if (provider === "anthropic") return id.startsWith("claude-");
  if (provider === "mistral") return m.capabilities ? m.capabilities.completion_chat !== false && !m.deprecation : true;
  if (provider === "openrouter") {
    const out = m.architecture?.output_modalities;
    return !id.endsWith(":batch") && (!out || (out.length === 1 && out[0] === "text"));
  }
  return true;
}
const byName = (a, b) => a.localeCompare(b, "en", { numeric: true });
// The provider's chat models, sorted; rejects with a short reason (never the key).
export async function listModels(s, key, { fetchImpl = globalThis.fetch?.bind(globalThis) } = {}) {
  const label = PROVIDERS[s.provider].label.replace(/ \(.*\)$/, "");
  const { url, init } = modelsRequest(s, key);
  let res;
  try { res = await fetchImpl(url, init); } catch { throw providerError("unavailable", `couldn't reach ${label}`, "network"); }
  if (!res.ok) throw reasonFor(res.status, await res.json().catch(() => null), label);
  const body = await res.json().catch(() => null);
  const list = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : Array.isArray(body) ? body : [];
  return [...new Set(list.filter((m) => chatOnly(s.provider, m)).map((m) => String(m.id)))].sort(byName);
}
// The dropdown for a provider: curated picks first (only those the account has, once the list is known), then the rest.
export function modelChoices(provider, fetched = null, current = "") {
  const curated = CURATED[provider] || [];
  let suggested = fetched ? curated.filter((m) => fetched.includes(m)) : curated.slice();
  const more = fetched ? fetched.filter((m) => !suggested.includes(m)) : [];
  if (current && !suggested.includes(current) && !more.includes(current)) suggested.unshift(current);
  return { suggested, more };
}

// Server-sent events: yields each `data:` payload (parsed JSON), stopping at [DONE].
async function* sse(res) {
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, "");
      buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data) continue;
      if (data === "[DONE]") return;
      try { yield JSON.parse(data); } catch {}
    }
  }
}

// The engine's `generate` for a provider: an async iterator of text pieces. Errors carry a short, safe reason.
export function generator(s, key, { fetchImpl = globalThis.fetch?.bind(globalThis), siteUrl = "", siteName = "", maxTokens = MAX_TOKENS } = {}) {
  const p = PROVIDERS[s.provider];
  const label = p.label.replace(/ \(.*\)$/, "");
  return async function* generate(messages, call = {}) {
    if (p.keyRequired && !key) throw providerError("auth", `no ${label} API key is set`, "no_key");
    let res;
    for (let attempt = 0; ; attempt++) {
      const { url, init } = buildRequest(s, key, messages, { siteUrl, siteName, maxTokens: call.maxTokens || maxTokens, temperature: call.temperature ?? 0.2, json: call.json || null });
      if (call.signal) init.signal = call.signal;
      try {
        res = await fetchImpl(url, init);
      } catch (err) {
        if (call.signal?.aborted) throw err; // canceled or timed out by the caller: not a provider failure
        throw providerError("unavailable", `couldn't reach ${label} (offline, or the server doesn't allow requests from this site)`, "network");
      }
      if (res.ok) break;
      const body = await res.json().catch(() => null);
      // A server that doesn't take this kind of structured output: step down (schema → JSON object → none) and retry.
      if (res.status === 400 && call.json && p.kind !== "anthropic" && /response_format|json_schema|json_object|structured/i.test(errorMessage(body)) && attempt < 3) {
        const f = loadFix(s), cur = f.json || (s.provider === "custom" || s.provider === "openai" ? "schema" : "object");
        if (cur !== "none") { saveFix(s, { ...f, json: cur === "schema" ? "object" : "none" }); continue; }
      }
      const prob = res.status === 400 && p.kind !== "anthropic" ? paramProblem(errorMessage(body)) : null;
      if (prob) {
        const f = loadFix(s);
        const known = f.drop.includes(prob.param) || prob.param in f.rename;
        if (attempt < 2 && !known) {
          saveFix(s, prob.use ? { ...f, rename: { ...f.rename, [prob.param]: prob.use } } : { ...f, drop: [...f.drop, prob.param] });
          continue; // retry once with the parameter fixed
        }
        throw providerError("config", `this model rejected a setting (${prob.param}). Try another model, or report it`);
      }
      throw reasonFor(res.status, body, label);
    }
    for await (const d of sse(res)) {
      if (d.error || d.type === "error") throw providerError("unavailable", `${label} stopped before finishing`);
      const text = p.kind === "anthropic" ? (d.type === "content_block_delta" ? d.delta?.text ?? d.delta?.partial_json : null) : d.choices?.[0]?.delta?.content;
      if (text) yield text;
    }
  };
}

// "Test connection": a tiny request; resolves to the reply text or rejects with the reason.
export async function testConnection(s, key, opts = {}) {
  const gen = generator(s, key, { ...opts, maxTokens: 16 });
  let out = "";
  for await (const t of gen([{ role: "system", content: "Reply with the single word OK." }, { role: "user", content: "Say OK." }])) out += t;
  if (!out.trim()) throw providerError("invalid_output", "the provider answered with no text");
  return out.trim();
}
