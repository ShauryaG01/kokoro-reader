// ============================================================
// Kokoro Reader — content script
// ============================================================

// ---------- Widget (slim pill at bottom-center) ----------
let widgetEl = null;
let widgetTextEl = null;
let widgetMetaEl = null;
let widgetPauseBtn = null;
let widgetIsPaused = false;

function ensureWidget() {
  if (widgetEl) return widgetEl;
  widgetEl = document.createElement("div");
  widgetEl.id = "__kokoro_widget__";
  widgetEl.style.cssText = `
    all: initial;
    position: fixed; left: 50%; bottom: 28px; transform: translate(-50%, 20px);
    max-width: min(720px, 92vw); min-width: 360px;
    display: none; align-items: center; gap: 8px;
    padding: 6px 8px 6px 14px; border-radius: 999px;
    background: rgba(15, 23, 42, 0.93); color: #f1f5f9;
    font: 13.5px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    box-shadow: 0 12px 32px rgba(0,0,0,0.32), 0 0 0 1px rgba(255,255,255,0.06);
    z-index: 2147483646; backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
    opacity: 0; transition: opacity .18s ease, transform .18s ease;
  `;
  const btn = (id, label, title, color) => `<button id="${id}" type="button" title="${title}" style="all:initial;cursor:pointer;width:26px;height:26px;border-radius:50%;background:${color};display:inline-flex;align-items:center;justify-content:center;color:#f1f5f9;font:12px/1 -apple-system,system-ui,sans-serif;flex-shrink:0;">${label}</button>`;
  widgetEl.innerHTML = `
    <span id="__kkr_meta__" style="all:initial;font:600 10px/1 -apple-system,system-ui,sans-serif;color:#94a3b8;text-transform:uppercase;letter-spacing:0.06em;white-space:nowrap;flex-shrink:0;"></span>
    <span id="__kkr_text__" style="all:initial;font:13.5px/1.4 -apple-system,system-ui,sans-serif;color:#f1f5f9;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer;"></span>
    ${btn("__kkr_prev__","⏮","Previous sentence","rgba(255,255,255,0.08)")}
    ${btn("__kkr_pause__","⏸","Pause/Resume","rgba(255,255,255,0.08)")}
    ${btn("__kkr_next__","⏭","Next sentence","rgba(255,255,255,0.08)")}
    ${btn("__kkr_stop__","✕","Stop","rgba(239,68,68,0.85)")}
  `;
  document.documentElement.appendChild(widgetEl);

  widgetTextEl = widgetEl.querySelector("#__kkr_text__");
  widgetMetaEl = widgetEl.querySelector("#__kkr_meta__");
  widgetPauseBtn = widgetEl.querySelector("#__kkr_pause__");

  widgetPauseBtn.addEventListener("click", () => {
    // Route through background so it can update its own state + badge.
    chrome.runtime.sendMessage({ target: "background", type: "toggle-pause" }).catch(() => {});
    // Optimistic UI; will be re-confirmed by the paused/resumed broadcast.
    widgetIsPaused = !widgetIsPaused;
    widgetPauseBtn.textContent = widgetIsPaused ? "▶" : "⏸";
  });
  widgetEl.querySelector("#__kkr_prev__").addEventListener("click", () => {
    chrome.runtime.sendMessage({ target: "background", type: "skip", payload: { delta: -1 } }).catch(() => {});
  });
  widgetEl.querySelector("#__kkr_next__").addEventListener("click", () => {
    chrome.runtime.sendMessage({ target: "background", type: "skip", payload: { delta: 1 } }).catch(() => {});
  });
  widgetEl.querySelector("#__kkr_stop__").addEventListener("click", () => {
    chrome.runtime.sendMessage({ target: "background", type: "stop" }).catch(() => {});
    continuousMode = false;
  });
  // Click the sentence text to skip to next
  widgetTextEl.title = "Click to skip to next sentence";
  widgetTextEl.addEventListener("mouseenter", () => { widgetTextEl.style.opacity = "0.75"; });
  widgetTextEl.addEventListener("mouseleave", () => { widgetTextEl.style.opacity = "1"; });
  widgetTextEl.addEventListener("click", () => {
    chrome.runtime.sendMessage({ target: "background", type: "skip", payload: { delta: 1 } }).catch(() => {});
  });
  return widgetEl;
}

function showWidget() {
  const w = ensureWidget();
  w.style.display = "inline-flex";
  requestAnimationFrame(() => { w.style.opacity = "1"; w.style.transform = "translate(-50%, 0)"; });
}
function hideWidget() {
  if (!widgetEl) return;
  widgetEl.style.opacity = "0";
  widgetEl.style.transform = "translate(-50%, 20px)";
  setTimeout(() => { if (widgetEl) widgetEl.style.display = "none"; }, 180);
}
function setWidgetText(text) { ensureWidget(); widgetTextEl.textContent = text || ""; }
function setWidgetMeta(text) { ensureWidget(); widgetMetaEl.textContent = text || ""; }
function setWidgetPaused(paused) { ensureWidget(); widgetIsPaused = paused; widgetPauseBtn.textContent = paused ? "▶" : "⏸"; }

// ---------- CSS Highlight API (sentence + word karaoke) ----------
let sentenceHighlight = null;
let wordHighlight = null;
let karaokeRaf = null;

function initHighlight() {
  if (sentenceHighlight || !CSS.highlights) return;
  try {
    sentenceHighlight = new Highlight();
    wordHighlight = new Highlight();
    // Paint above ::selection — without this, the browser's blue selection
    // covers our yellow highlight until the user clicks elsewhere.
    try { sentenceHighlight.priority = 1; wordHighlight.priority = 2; } catch {}
    CSS.highlights.set("kokoro-sentence", sentenceHighlight);
    CSS.highlights.set("kokoro-word", wordHighlight);
    const style = document.createElement("style");
    style.id = "__kokoro_highlight_css__";
    style.textContent = `
      ::highlight(kokoro-sentence) {
        background-color: rgba(250, 204, 21, 0.25);
        border-radius: 2px;
      }
      ::highlight(kokoro-word) {
        background-color: rgba(250, 204, 21, 0.65);
        color: #0f172a;
        border-radius: 2px;
      }
    `;
    document.documentElement.appendChild(style);
  } catch {}
}
function clearAllHighlights() {
  sentenceHighlight?.clear();
  wordHighlight?.clear();
  if (karaokeRaf) { cancelAnimationFrame(karaokeRaf); karaokeRaf = null; }
}

// Map an absolute character offset (in the normalized concat text) to the
// underlying text node and raw character offset within that node.
function locateOffset(nodes, absIdx) {
  for (let i = 0; i < nodes.length; i++) {
    const m = nodes[i];
    const next = i + 1 < nodes.length ? nodes[i + 1].start : Infinity;
    if (absIdx >= m.start && absIdx <= next) {
      const normOffset = absIdx - m.start;
      const raw = m.raw;
      let normSeen = 0, rawOffset = 0, prev = false;
      for (; rawOffset < raw.length && normSeen < normOffset; rawOffset++) {
        const c = raw[rawOffset];
        if (/\s/.test(c)) { if (!prev) normSeen++; prev = true; }
        else { normSeen++; prev = false; }
      }
      return { node: m.node, offset: Math.min(rawOffset, raw.length) };
    }
  }
  const last = nodes[nodes.length - 1];
  return { node: last.node, offset: last.raw.length };
}

// Normalize text for tolerant matching — must mirror offscreen's cleanText
// well enough that the chunk we receive matches what's in the DOM regardless
// of smart quotes, em-dashes, footnote markers, etc.
function normalizeForMatch(s) {
  return s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[—–]/g, ",")
    .replace(/…/g, ".")
    .replace(/[•·●◦▪►▸→⇒]/g, " ")
    .replace(/\[\d{1,3}\]/g, " ")
    .replace(/\[(?:citation needed|sic|edit|note|ref)\]/gi, " ")
    .replace(/\s+/g, " ")
    .toLowerCase()
    .trim();
}

// Cache the normalized DOM map per session so we don't rebuild it for every chunk.
// Invalidated when the root changes or a MutationObserver fires.
let docCache = null;
let docCacheRoot = null;
let docCacheMutObs = null;

function buildDocCache(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      if (!n.nodeValue || !n.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      const p = n.parentElement;
      if (!p) return NodeFilter.FILTER_REJECT;
      const tag = p.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT") return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes = [];
  let concat = "";
  let n;
  while ((n = walker.nextNode())) {
    nodes.push({ node: n, start: concat.length, raw: n.nodeValue });
    let v = n.nodeValue.replace(/\s+/g, " ");
    v = v.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[—–]/g, ",").replace(/…/g, ".");
    v = v.replace(/[•·●◦▪►▸→⇒]/g, " ");
    v = v.toLowerCase();
    concat += v;
  }
  return { nodes, concat };
}

function ensureDocCache(root) {
  if (docCache && docCacheRoot === root) return docCache;
  docCache = buildDocCache(root);
  docCacheRoot = root;
  // Invalidate on DOM changes inside the tracked root
  try { docCacheMutObs?.disconnect(); } catch {}
  docCacheMutObs = new MutationObserver(() => { docCache = null; });
  docCacheMutObs.observe(root, { childList: true, subtree: true, characterData: true });
  return docCache;
}

// Score how well a candidate position in the doc matches the chunk's
// prefix/suffix anchors (W3C TextQuoteSelector style).
function anchorScore(concat, idx, len, normPrefix, normSuffix) {
  let s = 0;
  if (normPrefix) {
    const want = normPrefix.slice(-24);
    const have = concat.slice(Math.max(0, idx - want.length), idx);
    s += commonTailLen(have, want);
  }
  if (normSuffix) {
    const want = normSuffix.slice(0, 24);
    const have = concat.slice(idx + len, idx + len + want.length);
    s += commonHeadLen(have, want);
  }
  return s;
}
function commonTailLen(a, b) {
  let n = 0;
  for (let i = 1; i <= Math.min(a.length, b.length); i++) {
    if (a[a.length - i] === b[b.length - i]) n++; else break;
  }
  return n;
}
function commonHeadLen(a, b) {
  let n = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] === b[i]) n++; else break;
  }
  return n;
}

function findRangeForText(needle, root = document.body, opts = {}) {
  if (!needle || !root) return null;
  const target = normalizeForMatch(needle);
  if (!target) return null;
  const { prefix = "", suffix = "" } = opts;
  const normPrefix = prefix ? normalizeForMatch(prefix) : "";
  const normSuffix = suffix ? normalizeForMatch(suffix) : "";

  const { nodes, concat } = ensureDocCache(root);

  // Find ALL occurrences, then pick the one whose prefix/suffix best matches.
  const positions = [];
  let from = 0;
  while (positions.length < 32) {
    const j = concat.indexOf(target, from);
    if (j < 0) break;
    positions.push(j);
    from = j + Math.max(1, target.length);
  }
  let chosen = -1;
  if (positions.length === 1) {
    chosen = positions[0];
  } else if (positions.length > 1) {
    let best = -1, bestScore = -1;
    for (const p of positions) {
      const sc = anchorScore(concat, p, target.length, normPrefix, normSuffix);
      if (sc > bestScore) { bestScore = sc; best = p; }
    }
    chosen = best;
  }
  if (chosen >= 0) {
    try {
      const s = locateOffset(nodes, chosen);
      const e = locateOffset(nodes, chosen + target.length);
      const r = document.createRange();
      r.setStart(s.node, s.offset);
      r.setEnd(e.node, e.offset);
      return { range: r, nodes, textStart: chosen, textEnd: chosen + target.length };
    } catch { return null; }
  }
  // Fallback: prefix-only matching (chunk tail mangled or out-of-DOM).
  for (const len of [target.length - 8, Math.floor(target.length * 0.8), 40]) {
    if (len < 24) break;
    const slice = target.slice(0, len);
    // Pick the occurrence whose left context matches prefix best.
    const candidates = [];
    let from2 = 0;
    while (candidates.length < 16) {
      const j = concat.indexOf(slice, from2);
      if (j < 0) break;
      candidates.push(j);
      from2 = j + Math.max(1, slice.length);
    }
    if (!candidates.length) continue;
    let best = candidates[0], bestScore = -1;
    for (const p of candidates) {
      const sc = anchorScore(concat, p, slice.length, normPrefix, normSuffix);
      if (sc > bestScore) { bestScore = sc; best = p; }
    }
    try {
      const s = locateOffset(nodes, best);
      const e = locateOffset(nodes, best + slice.length);
      const r = document.createRange();
      r.setStart(s.node, s.offset);
      r.setEnd(e.node, e.offset);
      return { range: r, nodes, textStart: best, textEnd: best + slice.length };
    } catch {}
  }
  return null;
}

// Pre-compute every word's Range up-front, then swap by index via rAF.
function startKaraoke(found, words, durationMs) {
  if (!found || !words?.length || !wordHighlight) return;
  if (karaokeRaf) { cancelAnimationFrame(karaokeRaf); karaokeRaf = null; }

  // Build cumulative word offsets in the normalized text
  const wordSpans = [];
  let offset = 0;
  for (const w of words) {
    wordSpans.push({ start: offset, end: offset + w.length });
    offset += w.length + 1;
  }

  const ranges = wordSpans.map(({ start, end }) => {
    try {
      const s = locateOffset(found.nodes, found.textStart + start);
      const e = locateOffset(found.nodes, found.textStart + end);
      const r = document.createRange();
      r.setStart(s.node, s.offset); r.setEnd(e.node, e.offset);
      return r;
    } catch { return null; }
  });

  const perWord = Math.max(60, durationMs / words.length);
  const startMs = performance.now();
  let lastIdx = -1;

  const tick = () => {
    const elapsed = performance.now() - startMs;
    const idx = Math.min(words.length - 1, Math.floor(elapsed / perWord));
    if (idx !== lastIdx) {
      lastIdx = idx;
      const r = ranges[idx];
      if (r) { wordHighlight.clear(); wordHighlight.add(r); }
    }
    if (elapsed < durationMs + 80) karaokeRaf = requestAnimationFrame(tick);
    else karaokeRaf = null;
  };
  karaokeRaf = requestAnimationFrame(tick);
}

// ---------- Smart scroll-into-view ----------
let userScrollUntil = 0;
let programmaticScrollUntil = 0;
let lastActiveParagraph = null;

function blockAncestor(node) {
  let el = node?.nodeType === 1 ? node : node?.parentElement;
  while (el && el !== document.body) {
    const tag = el.tagName;
    if (tag === "P" || tag === "LI" || tag === "BLOCKQUOTE" || tag === "H1" ||
        tag === "H2" || tag === "H3" || tag === "H4" || tag === "DIV") {
      return el;
    }
    el = el.parentElement;
  }
  return el;
}

function maybeScrollTo(range) {
  if (!range) return;
  const now = performance.now();
  // Suppress auto-scroll for ~1.6s after any user interaction.
  if (now < userScrollUntil) return;

  let rect;
  try { rect = range.getBoundingClientRect(); } catch { return; }
  if (!rect.width && !rect.height) return;

  const vh = window.innerHeight;
  const topDead = vh * 0.20;
  const botDead = vh * 0.80;
  const inDeadZone = rect.top >= topDead && rect.bottom <= botDead;

  // Auto-scroll only when sentence is outside the middle band AND the
  // active paragraph has changed (avoids per-sentence jumps).
  const para = blockAncestor(range.startContainer);
  const paragraphChanged = para !== lastActiveParagraph;
  lastActiveParagraph = para;
  if (inDeadZone && !paragraphChanged) return;
  if (inDeadZone) return;

  // Distance check: jumps > 1.5 viewports use instant to avoid long animations
  const targetCenter = rect.top + rect.height / 2;
  const dist = Math.abs(targetCenter - vh / 2);
  const behavior = dist > vh * 1.5 ? "instant" : "smooth";

  // Anchor to top-third for a more readable position.
  const offsetFromTop = vh * 0.30;
  const y = window.scrollY + rect.top - offsetFromTop;

  programmaticScrollUntil = now + 400;
  window.scrollTo({ top: y, behavior });
}

// Detect manual scrolling so we can freeze auto-scroll
function noteUserScroll() {
  userScrollUntil = performance.now() + 1600;
}
window.addEventListener("wheel", noteUserScroll, { passive: true });
window.addEventListener("touchmove", noteUserScroll, { passive: true });
window.addEventListener("keydown", (e) => {
  // Treat scroll-affecting keys as user intent
  if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Space", "Home", "End"].includes(e.code)) {
    noteUserScroll();
  }
});
window.addEventListener("scroll", () => {
  // If a scroll event arrives outside our programmatic window, treat as user.
  if (performance.now() > programmaticScrollUntil) noteUserScroll();
}, { passive: true });

function highlightSentence(text, durationMs = 0, prefix = "", suffix = "") {
  initHighlight();
  if (!sentenceHighlight) return;
  sentenceHighlight.clear();
  wordHighlight?.clear();
  if (karaokeRaf) { cancelAnimationFrame(karaokeRaf); karaokeRaf = null; }
  const found = findRangeForText(text, lastReadRoot || document.body, { prefix, suffix });
  if (!found) return;
  sentenceHighlight.add(found.range);
  maybeScrollTo(found.range);
  const words = text.split(/\s+/).filter(Boolean);
  if (durationMs > 0 && words.length > 1) startKaraoke(found, words, durationMs);
}

// ---------- Video PiP ----------
let canvas = null, ctx = null, video = null, stream = null, drawTimer = null;
let currentText = "Loading…", currentMeta = "Kokoro Reader";
let currentIndex = 0, currentTotal = 0, isPipPaused = false, pulsePhase = 0;

function ensureVideoStack() {
  if (canvas) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas = document.createElement("canvas");
  canvas.width = 720 * dpr; canvas.height = 420 * dpr;
  ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  // Logical dimensions used by drawFrame
  canvas._logicalW = 720;
  canvas._logicalH = 420;
  video = document.createElement("video");
  video.muted = true; video.playsInline = true;
  video.style.cssText = "position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;opacity:0;pointer-events:none;";
  document.documentElement.appendChild(video);
  stream = canvas.captureStream(15);
  video.srcObject = stream;
}
function roundedRect(c,x,y,w,h,r){c.beginPath();c.moveTo(x+r,y);c.arcTo(x+w,y,x+w,y+h,r);c.arcTo(x+w,y+h,x,y+h,r);c.arcTo(x,y+h,x,y,r);c.arcTo(x,y,x+w,y,r);c.closePath();}

function drawFrame() {
  if (!ctx) return;
  const W = canvas._logicalW, H = canvas._logicalH;
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, "#0b1220"); grad.addColorStop(1, "#1e293b");
  ctx.fillStyle = grad; ctx.fillRect(0, 0, W, H);

  const accent = ctx.createLinearGradient(0, 0, W, 0);
  accent.addColorStop(0, "rgba(37,99,235,0)");
  accent.addColorStop(0.5, "rgba(124,58,237,0.4)");
  accent.addColorStop(1, "rgba(37,99,235,0)");
  ctx.fillStyle = accent; ctx.fillRect(0, 0, W, 2);

  pulsePhase = (pulsePhase + 0.04) % (Math.PI * 2);
  const pulseAlpha = isPipPaused ? 0.4 : 0.5 + 0.5 * Math.sin(pulsePhase);
  ctx.fillStyle = isPipPaused ? "#f59e0b" : `rgba(34, 197, 94, ${pulseAlpha})`;
  ctx.beginPath(); ctx.arc(36, 36, 6, 0, Math.PI * 2); ctx.fill();

  ctx.fillStyle = "#cbd5e1";
  ctx.font = "600 13px -apple-system, system-ui, sans-serif";
  ctx.textBaseline = "middle"; ctx.textAlign = "left";
  const status = isPipPaused ? "PAUSED" : (currentTotal ? "READING" : "STANDBY");
  ctx.fillText(status, 52, 36);

  if (currentTotal) {
    ctx.textAlign = "right"; ctx.fillStyle = "#94a3b8";
    ctx.fillText(`${currentIndex + 1} / ${currentTotal}`, W - 32, 36);
  }

  ctx.fillStyle = "rgba(255,255,255,0.06)"; ctx.fillRect(32, 60, W - 64, 1);

  ctx.fillStyle = "#f8fafc";
  ctx.font = "500 30px -apple-system, system-ui, sans-serif";
  ctx.textAlign = "left"; ctx.textBaseline = "top";

  const padding = 36, maxWidth = W - padding * 2, lineHeight = 42;
  const words = (currentText || "").split(/\s+/);
  const lines = [];
  let line = "";
  for (const w of words) {
    const test = line ? line + " " + w : w;
    if (ctx.measureText(test).width > maxWidth && line) { lines.push(line); line = w; }
    else line = test;
  }
  if (line) lines.push(line);
  const maxLines = 6;
  const visible = lines.slice(0, maxLines);
  if (lines.length > maxLines) visible[maxLines - 1] += "…";

  const blockHeight = visible.length * lineHeight;
  const bodyTop = 80, bodyBottom = H - 40;
  const startY = bodyTop + Math.max(0, ((bodyBottom - bodyTop) - blockHeight) / 2);
  for (let i = 0; i < visible.length; i++) ctx.fillText(visible[i], padding, startY + i * lineHeight);

  if (currentTotal) {
    const barY = H - 16, barH = 4;
    ctx.fillStyle = "rgba(255,255,255,0.08)";
    roundedRect(ctx, 32, barY, W - 64, barH, 2); ctx.fill();
    const pct = (currentIndex + 1) / currentTotal;
    const fillW = (W - 64) * pct;
    const barGrad = ctx.createLinearGradient(32, 0, 32 + fillW, 0);
    barGrad.addColorStop(0, "#2563eb"); barGrad.addColorStop(1, "#7c3aed");
    ctx.fillStyle = barGrad;
    roundedRect(ctx, 32, barY, fillW, barH, 2); ctx.fill();
  }
}

function startDrawLoop() { if (!drawTimer) drawTimer = setInterval(drawFrame, 100); }
function stopDrawLoop() { if (drawTimer) { clearInterval(drawTimer); drawTimer = null; } }

async function openMiniPlayer() {
  ensureVideoStack(); drawFrame(); startDrawLoop();
  try { await video.play(); } catch {}
  if (document.pictureInPictureElement === video) return;
  try {
    await video.requestPictureInPicture();
    chrome.runtime.sendMessage({ target: "background", type: "pip-opened" }).catch(() => {});
    if ("mediaSession" in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: "Kokoro Reader", artist: "Reading aloud" });
      navigator.mediaSession.setActionHandler("pause", () => chrome.runtime.sendMessage({ target: "background", type: "toggle-pause" }).catch(()=>{}));
      navigator.mediaSession.setActionHandler("play", () => chrome.runtime.sendMessage({ target: "background", type: "toggle-pause" }).catch(()=>{}));
      navigator.mediaSession.setActionHandler("stop", () => chrome.runtime.sendMessage({ target: "background", type: "stop" }).catch(()=>{}));
      navigator.mediaSession.setActionHandler("previoustrack", () => chrome.runtime.sendMessage({ target: "background", type: "skip", payload: { delta: -1 } }).catch(()=>{}));
      navigator.mediaSession.setActionHandler("nexttrack", () => chrome.runtime.sendMessage({ target: "background", type: "skip", payload: { delta: 1 } }).catch(()=>{}));
    }
    video.addEventListener("leavepictureinpicture", () => {
      stopDrawLoop();
      // Free the MediaStream tracks and video element so the page doesn't keep
      // emitting frames in the background.
      try { stream?.getTracks().forEach((t) => t.stop()); } catch {}
      try { video.srcObject = null; } catch {}
      try { video.remove(); } catch {}
      canvas = null; ctx = null; video = null; stream = null;
      chrome.runtime.sendMessage({ target: "background", type: "pip-closed" }).catch(() => {});
    }, { once: true });
  } catch (e) {
    console.warn("[kokoro] PiP failed:", e?.message || e);
    setWidgetMeta("PiP unavailable");
    setWidgetText("Click the page first, then press ⌥⇧M");
    showWidget();
    setTimeout(() => hideWidget(), 3500);
  }
}

// ---------- Reader mode / main-content extraction ----------
// Simple Readability-ish heuristic — find the element with the most paragraph text.
function extractMainContent() {
  // Strong hints first
  const hints = [
    "article",
    "main",
    "[role=main]",
    "[role=article]",
    "[itemprop=articleBody]",
  ];
  for (const sel of hints) {
    const el = document.querySelector(sel);
    if (el) {
      const t = (el.textContent || "").trim();
      if (t.length > 300) return { text: t, root: el };
    }
  }
  // Fallback: pick container with most <p> text
  const ps = Array.from(document.querySelectorAll("p"));
  const scores = new Map();
  for (const p of ps) {
    const len = (p.textContent || "").trim().length;
    if (len < 40) continue;
    let parent = p.parentElement;
    if (!parent) continue;
    scores.set(parent, (scores.get(parent) || 0) + len);
  }
  let best = null, bestScore = 0;
  for (const [el, s] of scores) {
    if (s > bestScore) { best = el; bestScore = s; }
  }
  if (best && bestScore > 300) return { text: (best.textContent || "").trim(), root: best };
  return null;
}

// ---------- Continuous reading ----------
let continuousMode = false;
let lastReadRoot = null; // element used for last reading (for highlight scoping & next-paragraph detection)
let lastReadText = "";

function nextParagraphAfter(text, root) {
  // textContent is cheaper than innerText (no layout). Match on a short suffix.
  const tail = text.trim().slice(-60);
  if (!tail) return null;
  const ps = Array.from((root || document.body).querySelectorAll("p, li, h2, h3, blockquote"));
  let anchor = -1;
  for (let i = 0; i < ps.length; i++) {
    if ((ps[i].textContent || "").includes(tail)) { anchor = i; break; }
  }
  if (anchor < 0) return null;
  for (let i = anchor + 1; i < ps.length; i++) {
    const t = (ps[i].textContent || "").trim();
    if (t.length > 20) return t;
  }
  return null;
}

// ---------- Triggers ----------
function startRead(text, opts = {}) {
  if (!text || !text.trim()) return;
  lastReadText = text;
  setWidgetMeta("Generating…");
  setWidgetText("");
  setWidgetPaused(false);
  showWidget();
  chrome.runtime.sendMessage({ target: "background", type: "read", text, opts }).catch(() => {});
}

function readSelectionOrMain() {
  const sel = (window.getSelection()?.toString() || "").trim();
  if (sel) {
    // Determine root for highlight scoping — common ancestor of selection
    try {
      const range = window.getSelection().getRangeAt(0);
      lastReadRoot = range.commonAncestorContainer.nodeType === 1
        ? range.commonAncestorContainer
        : range.commonAncestorContainer.parentElement;
    } catch { lastReadRoot = null; }
    startRead(sel);
    return;
  }
  // No selection — try to auto-extract main content
  const main = extractMainContent();
  if (main) { lastReadRoot = main.root; startRead(main.text); return; }
  // Last fallback: read visible body text
  const body = (document.body?.textContent || "").slice(0, 5000).trim();
  if (body) { lastReadRoot = document.body; startRead(body); }
}

// ---------- Keyboard ----------
document.addEventListener("keydown", (e) => {
  if (!e.altKey || !e.shiftKey) return;
  if (e.code === "KeyS") { e.preventDefault(); readSelectionOrMain(); }
  else if (e.code === "KeyM") { e.preventDefault(); openMiniPlayer(); }
  else if (e.code === "KeyX") {
    e.preventDefault(); continuousMode = false;
    chrome.runtime.sendMessage({ target: "background", type: "stop" }).catch(() => {});
  } else if (e.code === "KeyP") {
    e.preventDefault();
    chrome.runtime.sendMessage({ target: "background", type: "toggle-pause" }).catch(() => {});
  } else if (e.code === "ArrowRight") {
    e.preventDefault();
    chrome.runtime.sendMessage({ target: "background", type: "skip", payload: { delta: 1 } }).catch(() => {});
  } else if (e.code === "ArrowLeft") {
    e.preventDefault();
    chrome.runtime.sendMessage({ target: "background", type: "skip", payload: { delta: -1 } }).catch(() => {});
  } else if (e.code === "KeyC") {
    e.preventDefault();
    continuousMode = !continuousMode;
    setWidgetMeta(continuousMode ? "Continuous ON" : "Continuous OFF");
    showWidget();
    setTimeout(() => { if (continuousMode) setWidgetMeta("Reading…"); }, 1200);
  }
});

// ---------- Message handlers ----------
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target === "content") {
    if (msg.type === "open-pip-from-popup") { openMiniPlayer().catch(() => {}); return; }
    if (msg.type === "get-selection") { sendResponse((window.getSelection()?.toString() || "").trim()); return; }
    if (msg.type === "read-from-popup") { readSelectionOrMain(); return; }
    return;
  }
  if (msg?.target !== "any") return;
  if (msg.type === "chunk") {
    const { text, index, total, durationMs, prefix, suffix } = msg.payload;
    currentText = text; currentIndex = index; currentTotal = total; isPipPaused = false;
    drawFrame();
    setWidgetMeta(`${index + 1} / ${total}`);
    setWidgetText(text);
    setWidgetPaused(false);
    showWidget();
    highlightSentence(text, durationMs > 0 ? durationMs : 0, prefix, suffix);
  } else if (msg.type === "start") {
    currentTotal = msg.payload.totalChunks; currentIndex = 0; isPipPaused = false;
    drawFrame();
    setWidgetMeta("Reading…");
    showWidget();
    // If lastReadRoot wasn't set by our own keyboard path (e.g. right-click read),
    // derive it from the current selection so highlights search the right subtree.
    try {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        const r = sel.getRangeAt(0);
        const root = r.commonAncestorContainer.nodeType === 1
          ? r.commonAncestorContainer
          : r.commonAncestorContainer.parentElement;
        if (root && root !== document.body) lastReadRoot = root;
      }
    } catch {}
    // Clear the browser's blue selection so it doesn't sit on top of our
    // yellow ::highlight overlay (especially after right-click read aloud).
    try { window.getSelection()?.removeAllRanges(); } catch {}
    // Invalidate cached doc text — selection clearing doesn't change DOM
    // but a fresh session may target a different root.
    docCache = null; docCacheRoot = null;
  } else if (msg.type === "paused") { isPipPaused = true; setWidgetPaused(true); drawFrame(); }
  else if (msg.type === "resumed") { isPipPaused = false; setWidgetPaused(false); drawFrame(); }
  else if (msg.type === "done") {
    currentText = "Done"; currentTotal = 0; isPipPaused = false;
    drawFrame();
    if (!continuousMode) { hideWidget(); clearAllHighlights(); lastActiveParagraph = null; }
    if (continuousMode) {
      const next = nextParagraphAfter(lastReadText, lastReadRoot);
      if (next) {
        lastReadText = next;
        // lastReadRoot stays the same — we continue reading within the same article container.
        setTimeout(() => startRead(next), 250);
      } else {
        continuousMode = false;
      }
    }
  } else if (msg.type === "stopped") {
    currentText = "Stopped"; currentTotal = 0; isPipPaused = false;
    drawFrame(); hideWidget(); clearAllHighlights();
    lastActiveParagraph = null;
    continuousMode = false;
  }
});
