import { KokoroTTS, env } from "kokoro-js";

env.wasmPaths = chrome.runtime.getURL("ort/");

function _relay(...args) {
  const msg = args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");
  console.log(msg);
  try { chrome.runtime.sendMessage({ target: "background", type: "log", msg }); } catch {}
}
function _status(status) {
  try { chrome.runtime.sendMessage({ target: "background", type: "status", status }); } catch {}
}
const bc = new BroadcastChannel("kokoro");
function _broadcast(type, payload) {
  try { bc.postMessage({ type, payload }); } catch {}
  try { chrome.runtime.sendMessage({ target: "background", type: "broadcast", evt: { type, payload } }); } catch {}
}
window.addEventListener("error", (e) => _relay("[offscreen window error]", e.message));
window.addEventListener("unhandledrejection", (e) => _relay("[offscreen rejection]", String(e.reason)));

// ============================================================
// Model loading
// ============================================================
let ttsPromise = null;
let ttsInstance = null;
let audioCtx = null;
let currentSource = null;

function getCtx() {
  if (!audioCtx || audioCtx.state === "closed") {
    audioCtx = new AudioContext({ sampleRate: 24000 });
  } else if (audioCtx.state === "suspended") {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

async function pickDevice() {
  try {
    if (navigator.gpu && (await navigator.gpu.requestAdapter())) return { device: "webgpu", dtype: "fp32" };
  } catch {}
  return { device: "wasm", dtype: "q8" };
}

async function loadTTS() {
  if (!ttsPromise) {
    const { device, dtype } = await pickDevice();
    _relay(`[kokoro] loading model device=${device} dtype=${dtype}`);
    ttsPromise = KokoroTTS.from_pretrained(
      "onnx-community/Kokoro-82M-v1.0-ONNX",
      {
        dtype, device,
        progress_callback: (p) => {
          if (p?.status) _relay(`[kokoro] ${p.status} ${p.file ?? ""} ${p.progress?.toFixed?.(1) ?? ""}`);
        },
      }
    ).then((m) => { ttsInstance = m; _relay("[kokoro] model ready"); return m; })
     .catch((e) => { _relay("ERROR:", "[kokoro] load failed:", String(e)); ttsPromise = null; throw e; });
  }
  return ttsPromise;
}

// ============================================================
// Text cleaning + chunking + dialogue detection
// ============================================================
function cleanText(raw) {
  return raw
    .replace(/\bhttps?:\/\/\S+/gi, " ")
    .replace(/\bwww\.\S+/gi, " ")
    .replace(/\b[\w.+-]+@[\w.-]+\.\w+/g, " ")
    .replace(/[*_`]{1,3}([^*_`\n]+)[*_`]{1,3}/g, "$1")
    // numeric footnotes like [1], [12], [124] — strip silently
    .replace(/\[\d{1,3}\]/g, " ")
    // common bracketed editorial notes — strip
    .replace(/\[(?:citation needed|sic|edit|note|ref)\]/gi, " ")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s*[—–]\s*/g, ", ")
    .replace(/…/g, ". ")
    .replace(/[•·●◦▪►▸→⇒]/g, " ")
    .replace(/[ \t]+/g, " ")
    // Treat blank-line breaks as paragraph endings only when not already
    // terminated by punctuation, avoiding spurious periods inside poetry/lists.
    .replace(/([^.!?:;])\n{2,}/g, "$1. ")
    .replace(/\n+/g, " ")
    .replace(/\s+\./g, ".")
    .trim();
}

// Split a sentence into segments tagged as "narrator" or "dialogue" by detecting "quoted speech".
// Returns [{ text, role }, ...] for the whole input. Adjacent same-role segments are merged.
function splitByRole(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    const q = text.indexOf('"', i);
    if (q < 0) { out.push({ text: text.slice(i), role: "narrator" }); break; }
    if (q > i) out.push({ text: text.slice(i, q), role: "narrator" });
    const end = text.indexOf('"', q + 1);
    if (end < 0) { out.push({ text: text.slice(q), role: "dialogue" }); break; }
    out.push({ text: text.slice(q + 1, end), role: "dialogue" });
    i = end + 1;
  }
  // merge adjacent same-role and trim
  const merged = [];
  for (const s of out) {
    const t = s.text.replace(/^\s+|\s+$/g, "");
    if (!t) continue;
    const last = merged[merged.length - 1];
    if (last && last.role === s.role) last.text += " " + t;
    else merged.push({ text: t, role: s.role });
  }
  return merged;
}

function chunkText(text, opts = {}) {
  const { narratorVoice, dialogueVoice } = opts;
  const MAX = 320;
  const sentences = text.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
  const out = [];

  const pushSegment = (segText, roleVoice) => {
    if (segText.length <= MAX) { out.push({ text: segText, voice: roleVoice }); return; }
    const parts = segText.split(/(?<=[,;:])\s+/);
    let buf = "";
    for (const p of parts) {
      if ((buf + " " + p).trim().length > MAX && buf) { out.push({ text: buf.trim(), voice: roleVoice }); buf = p; }
      else { buf = buf ? buf + " " + p : p; }
    }
    if (buf.trim()) out.push({ text: buf.trim(), voice: roleVoice });
  };

  for (const s of sentences) {
    if (dialogueVoice && dialogueVoice !== narratorVoice && s.includes('"')) {
      const roles = splitByRole(s);
      for (const r of roles) {
        const v = r.role === "dialogue" ? dialogueVoice : narratorVoice;
        pushSegment(r.text, v);
      }
    } else {
      pushSegment(s, narratorVoice);
    }
  }
  return out;
}

// ============================================================
// Audio playback
// ============================================================
function playFloat32(samples, sampleRate) {
  return new Promise((resolve) => {
    const ctx = getCtx();
    const buf = ctx.createBuffer(1, samples.length, sampleRate);
    buf.copyToChannel(samples, 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.onended = () => { if (currentSource === src) currentSource = null; resolve(); };
    currentSource = src;
    src.start();
  });
}

function pickFallbackVoice() {
  const all = speechSynthesis.getVoices();
  const en = all.filter((v) => v.lang?.toLowerCase().startsWith("en"));
  return (
    en.find((v) => /premium/i.test(v.name)) ||
    en.find((v) => /enhanced|neural|natural/i.test(v.name)) ||
    en.find((v) => v.default) ||
    en[0] || all[0]
  );
}

async function ensureVoicesLoaded() {
  if (speechSynthesis.getVoices().length > 0) return;
  await new Promise((r) => {
    const t = setTimeout(r, 500);
    speechSynthesis.addEventListener("voiceschanged", () => { clearTimeout(t); r(); }, { once: true });
  });
}

async function fallbackSpeak(text) {
  await ensureVoicesLoaded();
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(text);
    const v = pickFallbackVoice();
    if (v) { u.voice = v; u.lang = v.lang; }
    u.onend = resolve;
    u.onerror = resolve;
    speechSynthesis.speak(u);
  });
}

// ============================================================
// Session state — supports skip/jump
// ============================================================
let session = null; // { chunks, speed, idx, generation }
let sessionGen = 0;

function setSession(s) { session = s; }

async function startSession({ text, voice, speed = 1.0, dialogueVoice = null }) {
  await stopSession();
  // Chunk on the RAW text so each chunk's displayText still matches the DOM
  // (used by the content script for sentence highlighting). We only clean
  // the text right before TTS generation.
  const raw = text.trim();
  if (!raw) { _status("idle"); _broadcast("done", {}); return; }

  // Wait briefly for model
  if (!ttsInstance) {
    _status("loading");
    loadTTS().catch(() => {});
    const ready = await new Promise((r) => {
      const t0 = Date.now();
      const i = setInterval(() => {
        if (ttsInstance) { clearInterval(i); r(true); }
        else if (Date.now() - t0 > 3000) { clearInterval(i); r(false); }
      }, 100);
    });
    if (!ready) {
      _relay("[kokoro] still loading — fallback");
      _broadcast("chunk", { text: raw, index: 0, total: 1, durationMs: -1 });
      await fallbackSpeak(cleanText(raw));
      _broadcast("done", {});
      _status("idle");
      return;
    }
  }

  const chunks = chunkText(raw, { narratorVoice: voice, dialogueVoice });
  if (!chunks.length) { _status("idle"); _broadcast("done", {}); return; }

  // Annotate each chunk with prefix/suffix from the raw source so the content
  // script can disambiguate duplicate sentences (TextQuoteSelector style).
  let cursor = 0;
  for (const c of chunks) {
    const i = raw.indexOf(c.text, cursor);
    if (i >= 0) {
      c.prefix = raw.slice(Math.max(0, i - 40), i);
      c.suffix = raw.slice(i + c.text.length, i + c.text.length + 40);
      cursor = i + c.text.length;
    } else {
      c.prefix = "";
      c.suffix = "";
    }
  }

  const gen = ++sessionGen;
  setSession({ chunks, speed, idx: 0, gen });
  _status("playing");
  _broadcast("start", { totalChunks: chunks.length });
  await playLoop(gen);
}

async function playLoop(myGen) {
  const tts = ttsInstance;
  while (session && session.gen === myGen && session.idx < session.chunks.length) {
    const i = session.idx;
    const { text: displayText, voice, prefix = "", suffix = "" } = session.chunks[i];
    const ttsText = cleanText(displayText);
    let audio;
    try {
      audio = await tts.generate(ttsText || displayText, { voice, speed: session.speed });
    } catch (e) {
      _relay("ERROR:", "generate failed:", String(e));
      if (session?.gen === myGen) session.idx++;
      continue;
    }
    if (!session || session.gen !== myGen || session.idx !== i) continue;
    try { await getCtx().resume(); } catch {}
    const durationMs = Math.round((audio.audio.length / audio.sampling_rate) * 1000);
    // Broadcast the raw text plus surrounding context for disambiguation.
    _broadcast("chunk", { text: displayText, prefix, suffix, index: i, total: session.chunks.length, durationMs, voice });
    await playFloat32(audio.audio, audio.sampling_rate);
    if (!session || session.gen !== myGen) return;
    if (session.idx === i) session.idx++;
  }
  if (session && session.gen === myGen) {
    setSession(null);
    _broadcast("done", {});
    _status("idle");
  }
}

async function stopSession() {
  if (session) {
    sessionGen++;
    setSession(null);
    _broadcast("stopped", {});
  }
  if (currentSource) { try { currentSource.stop(); } catch {} currentSource = null; }
  try { speechSynthesis.cancel(); } catch {}
  _status("idle");
}

function skip(delta) {
  if (!session) return;
  const next = Math.max(0, Math.min(session.chunks.length - 1, session.idx + delta));
  if (next === session.idx) return;
  session.idx = next;
  if (currentSource) { try { currentSource.stop(); } catch {} currentSource = null; }
}

function jump(idx) {
  if (!session) return;
  const target = Math.max(0, Math.min(session.chunks.length - 1, idx));
  session.idx = target;
  if (currentSource) { try { currentSource.stop(); } catch {} currentSource = null; }
}

async function pause() {
  try { await getCtx().suspend(); } catch {}
  try { speechSynthesis.pause(); } catch {}
  _broadcast("paused", {});
}
async function resume() {
  try { await getCtx().resume(); } catch {}
  try { speechSynthesis.resume(); } catch {}
  _broadcast("resumed", {});
}

// ============================================================
// Message handling
// ============================================================
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== "offscreen") return;
  switch (msg.type) {
    case "speak":
      startSession(msg.payload).catch((e) => { _status("error"); _relay("ERROR:", "speak failed:", String(e)); });
      sendResponse({ ok: true, started: true });
      return false;
    case "stop": stopSession(); sendResponse({ ok: true }); return false;
    case "pause": pause(); sendResponse({ ok: true }); return false;
    case "resume": resume(); sendResponse({ ok: true }); return false;
    case "skip": skip(msg.payload?.delta ?? 1); sendResponse({ ok: true }); return false;
    case "jump": jump(msg.payload?.index ?? 0); sendResponse({ ok: true }); return false;
    case "prewarm":
      _status("loading");
      loadTTS().then(() => _status("idle")).catch(() => _status("error"));
      sendResponse({ ok: true });
      return false;
  }
});

try { chrome.runtime.sendMessage({ target: "background", type: "ready" }); } catch {}
