// ============================================================
// Kokoro Reader — content script
// ============================================================

// ---------- In-page widget (slim pill at bottom-center) ----------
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
    max-width: min(680px, 90vw); min-width: 320px;
    display: none; align-items: center; gap: 10px;
    padding: 8px 10px 8px 14px; border-radius: 999px;
    background: rgba(15, 23, 42, 0.92); color: #f1f5f9;
    font: 13.5px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    box-shadow: 0 12px 32px rgba(0,0,0,0.32), 0 0 0 1px rgba(255,255,255,0.06);
    z-index: 2147483646; backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
    opacity: 0; transition: opacity .18s ease, transform .18s ease;
  `;
  widgetEl.innerHTML = `
    <span id="__kkr_meta__" style="all:initial;font:600 10px/1 -apple-system,system-ui,sans-serif;color:#94a3b8;text-transform:uppercase;letter-spacing:0.06em;white-space:nowrap;flex-shrink:0;"></span>
    <span id="__kkr_text__" style="all:initial;font:13.5px/1.4 -apple-system,system-ui,sans-serif;color:#f1f5f9;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"></span>
    <button id="__kkr_pause__" type="button" title="Pause/Resume" style="all:initial;cursor:pointer;width:28px;height:28px;border-radius:50%;background:rgba(255,255,255,0.08);display:inline-flex;align-items:center;justify-content:center;color:#f1f5f9;font:13px/1 -apple-system,system-ui,sans-serif;flex-shrink:0;">⏸</button>
    <button id="__kkr_stop__" type="button" title="Stop" style="all:initial;cursor:pointer;width:28px;height:28px;border-radius:50%;background:rgba(239,68,68,0.85);display:inline-flex;align-items:center;justify-content:center;color:#fff;font:11px/1 -apple-system,system-ui,sans-serif;flex-shrink:0;">✕</button>
  `;
  document.documentElement.appendChild(widgetEl);

  widgetTextEl = widgetEl.querySelector("#__kkr_text__");
  widgetMetaEl = widgetEl.querySelector("#__kkr_meta__");
  widgetPauseBtn = widgetEl.querySelector("#__kkr_pause__");

  widgetPauseBtn.addEventListener("click", () => {
    chrome.runtime.sendMessage({ target: "offscreen", type: widgetIsPaused ? "resume" : "pause" }).catch(() => {});
    widgetIsPaused = !widgetIsPaused;
    widgetPauseBtn.textContent = widgetIsPaused ? "▶" : "⏸";
  });
  widgetEl.querySelector("#__kkr_stop__").addEventListener("click", () => {
    chrome.runtime.sendMessage({ target: "offscreen", type: "stop" }).catch(() => {});
  });
  return widgetEl;
}

function showWidget() {
  const w = ensureWidget();
  w.style.display = "inline-flex";
  requestAnimationFrame(() => {
    w.style.opacity = "1";
    w.style.transform = "translate(-50%, 0)";
  });
}
function hideWidget() {
  if (!widgetEl) return;
  widgetEl.style.opacity = "0";
  widgetEl.style.transform = "translate(-50%, 20px)";
  setTimeout(() => { if (widgetEl) widgetEl.style.display = "none"; }, 180);
}
function setWidgetText(text) { ensureWidget(); widgetTextEl.textContent = text || ""; }
function setWidgetMeta(text) { ensureWidget(); widgetMetaEl.textContent = text || ""; }
function setWidgetPaused(paused) {
  ensureWidget();
  widgetIsPaused = paused;
  widgetPauseBtn.textContent = paused ? "▶" : "⏸";
}

// ---------- Floating "Read" button next to selection ----------
let readBtnEl = null;
function ensureReadBtn() {
  if (readBtnEl) return readBtnEl;
  readBtnEl = document.createElement("button");
  readBtnEl.id = "__kokoro_readbtn__";
  readBtnEl.type = "button";
  readBtnEl.style.cssText = `
    all: initial;
    position: absolute; z-index: 2147483647;
    display: none; align-items: center; gap: 6px;
    padding: 6px 10px; border-radius: 999px; cursor: pointer;
    background: linear-gradient(135deg,#2563eb,#7c3aed); color: #fff;
    font: 600 12px/1 -apple-system, system-ui, sans-serif;
    box-shadow: 0 8px 20px rgba(37,99,235,.35), 0 0 0 1px rgba(255,255,255,.1);
    user-select: none; -webkit-user-select: none;
    transform: translate(-50%, 8px); opacity: 0;
    transition: opacity .15s ease, transform .15s ease;
  `;
  readBtnEl.innerHTML = `<span style="font-size:13px;">▶</span><span>Read</span>`;
  document.documentElement.appendChild(readBtnEl);
  readBtnEl.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  readBtnEl.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const text = (window.getSelection()?.toString() || "").trim();
    if (!text) return;
    hideReadBtn();
    setWidgetMeta("Generating…");
    setWidgetText("");
    setWidgetPaused(false);
    showWidget();
    chrome.runtime.sendMessage({ target: "background", type: "read", text }).catch(() => {});
  });
  return readBtnEl;
}
function showReadBtn(x, y) {
  const b = ensureReadBtn();
  b.style.left = `${x}px`;
  b.style.top = `${y}px`;
  b.style.display = "inline-flex";
  requestAnimationFrame(() => {
    b.style.opacity = "1";
    b.style.transform = "translate(-50%, 0)";
  });
}
function hideReadBtn() {
  if (!readBtnEl) return;
  readBtnEl.style.opacity = "0";
  readBtnEl.style.transform = "translate(-50%, 8px)";
  setTimeout(() => { if (readBtnEl) readBtnEl.style.display = "none"; }, 150);
}

function isWithinOurUI(node) {
  while (node) {
    if (node.id === "__kokoro_widget__" || node.id === "__kokoro_readbtn__") return true;
    node = node.parentNode;
  }
  return false;
}

document.addEventListener("mouseup", (e) => {
  // Tiny delay so selection settles
  setTimeout(() => {
    const sel = window.getSelection();
    const text = sel?.toString().trim() || "";
    if (text.length < 5) { hideReadBtn(); return; }
    if (e.target && isWithinOurUI(e.target)) return;
    const range = sel.getRangeAt(sel.rangeCount - 1);
    const rect = range.getBoundingClientRect();
    if (!rect.width && !rect.height) { hideReadBtn(); return; }
    const x = rect.left + window.scrollX + rect.width / 2;
    const y = rect.bottom + window.scrollY + 10;
    showReadBtn(x, y);
  }, 0);
});
document.addEventListener("mousedown", (e) => {
  if (e.target && isWithinOurUI(e.target)) return;
  hideReadBtn();
});
document.addEventListener("scroll", () => hideReadBtn(), { passive: true });

// ---------- CSS Highlight API: highlight current sentence in page ----------
let chunkHighlight = null;
let savedSelectionText = "";
function initHighlight() {
  if (chunkHighlight || !CSS.highlights) return;
  try {
    chunkHighlight = new Highlight();
    CSS.highlights.set("kokoro-current", chunkHighlight);
    const style = document.createElement("style");
    style.id = "__kokoro_highlight_css__";
    style.textContent = `::highlight(kokoro-current) {
      background-color: rgba(250, 204, 21, 0.45);
      color: inherit;
      box-shadow: 0 0 0 2px rgba(250, 204, 21, 0.25);
      border-radius: 2px;
    }`;
    document.documentElement.appendChild(style);
  } catch {}
}
function clearChunkHighlight() {
  if (chunkHighlight) chunkHighlight.clear();
}

// Walk text nodes, find substring, build a Range
function findRangeForText(needle) {
  if (!needle || !document.body) return null;
  const target = needle.replace(/\s+/g, " ").trim();
  if (!target) return null;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      if (!n.nodeValue || !n.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      const p = n.parentElement;
      if (!p) return NodeFilter.FILTER_REJECT;
      const tag = p.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT") return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  // Concatenate text with index map
  const parts = [];
  const map = []; // { node, start (in concat) }
  let concat = "";
  let n;
  while ((n = walker.nextNode())) {
    const v = n.nodeValue.replace(/\s+/g, " ");
    map.push({ node: n, start: concat.length, raw: n.nodeValue });
    concat += v;
  }
  const idx = concat.indexOf(target);
  if (idx < 0) return null;
  const endIdx = idx + target.length;

  function locate(absIdx) {
    for (let i = 0; i < map.length; i++) {
      const m = map[i];
      const next = i + 1 < map.length ? map[i + 1].start : Infinity;
      if (absIdx >= m.start && absIdx <= next) {
        // Map normalized offset to raw offset (best effort)
        const normOffset = absIdx - m.start;
        const raw = m.raw;
        let normSeen = 0;
        let rawOffset = 0;
        let prevWasSpace = false;
        for (; rawOffset < raw.length && normSeen < normOffset; rawOffset++) {
          const c = raw[rawOffset];
          if (/\s/.test(c)) {
            if (!prevWasSpace) { normSeen++; }
            prevWasSpace = true;
          } else {
            normSeen++;
            prevWasSpace = false;
          }
        }
        return { node: m.node, offset: Math.min(rawOffset, raw.length) };
      }
    }
    const last = map[map.length - 1];
    return { node: last.node, offset: last.raw.length };
  }
  try {
    const s = locate(idx);
    const e = locate(endIdx);
    const r = document.createRange();
    r.setStart(s.node, s.offset);
    r.setEnd(e.node, e.offset);
    return r;
  } catch {
    return null;
  }
}

function highlightChunk(text) {
  initHighlight();
  if (!chunkHighlight) return;
  chunkHighlight.clear();
  const r = findRangeForText(text);
  if (r) {
    chunkHighlight.add(r);
    // Scroll into view smoothly
    try {
      const rect = r.getBoundingClientRect();
      if (rect.top < 80 || rect.bottom > window.innerHeight - 120) {
        r.startContainer.parentElement?.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    } catch {}
  }
}

// ---------- Video PiP (true OS-level floating window) ----------
let canvas = null;
let ctx = null;
let video = null;
let stream = null;
let currentText = "Loading…";
let currentMeta = "Kokoro Reader";
let currentIndex = 0;
let currentTotal = 0;
let isPipPaused = false;
let drawTimer = null;
let pulsePhase = 0;

function ensureVideoStack() {
  if (canvas) return;
  canvas = document.createElement("canvas");
  canvas.width = 720;
  canvas.height = 420;
  ctx = canvas.getContext("2d");
  video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.style.cssText = "position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;opacity:0;pointer-events:none;";
  document.documentElement.appendChild(video);
  stream = canvas.captureStream(15);
  video.srcObject = stream;
}

function roundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawFrame() {
  if (!ctx) return;
  const W = canvas.width, H = canvas.height;

  // Background
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, "#0b1220");
  grad.addColorStop(1, "#1e293b");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // Subtle top accent
  const accent = ctx.createLinearGradient(0, 0, W, 0);
  accent.addColorStop(0, "rgba(37,99,235,0)");
  accent.addColorStop(0.5, "rgba(124,58,237,0.4)");
  accent.addColorStop(1, "rgba(37,99,235,0)");
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, W, 2);

  // Header bar: pulsing dot + status + counter
  pulsePhase = (pulsePhase + 0.04) % (Math.PI * 2);
  const pulseAlpha = isPipPaused ? 0.4 : 0.5 + 0.5 * Math.sin(pulsePhase);
  ctx.fillStyle = isPipPaused ? "#f59e0b" : `rgba(34, 197, 94, ${pulseAlpha})`;
  ctx.beginPath();
  ctx.arc(36, 36, 6, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#cbd5e1";
  ctx.font = "600 13px -apple-system, system-ui, sans-serif";
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  const status = isPipPaused ? "PAUSED" : (currentTotal ? "READING" : "STANDBY");
  ctx.fillText(status, 52, 36);

  if (currentTotal) {
    ctx.textAlign = "right";
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(`${currentIndex + 1} / ${currentTotal}`, W - 32, 36);
  }

  // Divider
  ctx.fillStyle = "rgba(255,255,255,0.06)";
  ctx.fillRect(32, 60, W - 64, 1);

  // Main text — larger, centered vertically in body
  ctx.fillStyle = "#f8fafc";
  ctx.font = "500 30px -apple-system, system-ui, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";

  const padding = 36;
  const maxWidth = W - padding * 2;
  const lineHeight = 42;
  const words = (currentText || "").split(/\s+/);
  const lines = [];
  let line = "";
  for (const w of words) {
    const test = line ? line + " " + w : w;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = w;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  const maxLines = 6;
  const visible = lines.slice(0, maxLines);
  if (lines.length > maxLines) visible[maxLines - 1] += "…";

  const blockHeight = visible.length * lineHeight;
  const bodyTop = 80;
  const bodyBottom = H - 40;
  const bodyHeight = bodyBottom - bodyTop;
  const startY = bodyTop + Math.max(0, (bodyHeight - blockHeight) / 2);

  for (let i = 0; i < visible.length; i++) {
    ctx.fillText(visible[i], padding, startY + i * lineHeight);
  }

  // Progress bar at the very bottom
  if (currentTotal) {
    const barY = H - 16;
    const barH = 4;
    ctx.fillStyle = "rgba(255,255,255,0.08)";
    roundedRect(ctx, 32, barY, W - 64, barH, 2);
    ctx.fill();
    const pct = currentTotal ? (currentIndex + 1) / currentTotal : 0;
    const fillW = (W - 64) * pct;
    const barGrad = ctx.createLinearGradient(32, 0, 32 + fillW, 0);
    barGrad.addColorStop(0, "#2563eb");
    barGrad.addColorStop(1, "#7c3aed");
    ctx.fillStyle = barGrad;
    roundedRect(ctx, 32, barY, fillW, barH, 2);
    ctx.fill();
  }
}

function startDrawLoop() {
  if (drawTimer) return;
  drawTimer = setInterval(drawFrame, 100); // ~10fps; pulsing dot needs more than 1Hz
}
function stopDrawLoop() {
  if (drawTimer) { clearInterval(drawTimer); drawTimer = null; }
}

async function openMiniPlayer() {
  ensureVideoStack();
  drawFrame();
  startDrawLoop();
  try { await video.play(); } catch {}
  if (document.pictureInPictureElement === video) return;
  try {
    await video.requestPictureInPicture();
    if ("mediaSession" in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: "Kokoro Reader", artist: "Reading aloud" });
      navigator.mediaSession.setActionHandler("pause", () => {
        chrome.runtime.sendMessage({ target: "offscreen", type: "pause" }).catch(() => {});
      });
      navigator.mediaSession.setActionHandler("play", () => {
        chrome.runtime.sendMessage({ target: "offscreen", type: "resume" }).catch(() => {});
      });
      navigator.mediaSession.setActionHandler("stop", () => {
        chrome.runtime.sendMessage({ target: "offscreen", type: "stop" }).catch(() => {});
      });
    }
    video.addEventListener("leavepictureinpicture", () => stopDrawLoop(), { once: true });
  } catch (e) {
    alert("Couldn't open mini player: " + e.message);
  }
}

// ---------- Keyboard shortcuts ----------
function startRead() {
  const text = (window.getSelection()?.toString() || document.body?.innerText?.slice(0, 5000) || "").trim();
  if (!text) return;
  savedSelectionText = window.getSelection()?.toString().trim() || "";
  setWidgetMeta("Generating…");
  setWidgetText("");
  setWidgetPaused(false);
  showWidget();
  hideReadBtn();
  chrome.runtime.sendMessage({ target: "background", type: "read", text }).catch(() => {});
}

document.addEventListener("keydown", (e) => {
  if (!e.altKey || !e.shiftKey) return;
  if (e.code === "KeyS") { e.preventDefault(); startRead(); }
  else if (e.code === "KeyM") { e.preventDefault(); openMiniPlayer(); }
  else if (e.code === "KeyX") {
    e.preventDefault();
    chrome.runtime.sendMessage({ target: "offscreen", type: "stop" }).catch(() => {});
  } else if (e.code === "KeyP") {
    e.preventDefault();
    chrome.runtime.sendMessage({ target: "background", type: "toggle-pause" }).catch(() => {});
  }
});

// ---------- Broadcast handling ----------
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target === "content" && msg.type === "open-pip-from-popup") {
    openMiniPlayer().catch(() => {
      alert("Could not open Picture-in-Picture. Try pressing ⌥⇧M on the page directly.");
    });
    return;
  }
  if (msg?.target === "content" && msg.type === "get-selection") {
    sendResponse((window.getSelection()?.toString() || "").trim());
    return;
  }
  if (msg?.target === "content" && msg.type === "read-from-popup") {
    startRead();
    return;
  }
  if (msg?.target !== "any") return;
  if (msg.type === "chunk") {
    const { text, index, total } = msg.payload;
    currentText = text;
    currentIndex = index;
    currentTotal = total;
    isPipPaused = false;
    drawFrame();
    setWidgetMeta(`${index + 1} / ${total}`);
    setWidgetText(text);
    setWidgetPaused(false);
    showWidget();
    highlightChunk(text);
  } else if (msg.type === "start") {
    currentTotal = msg.payload.totalChunks;
    currentIndex = 0;
    isPipPaused = false;
    drawFrame();
    setWidgetMeta("Reading…");
    showWidget();
  } else if (msg.type === "paused") {
    isPipPaused = true;
    setWidgetPaused(true);
    drawFrame();
  } else if (msg.type === "resumed") {
    isPipPaused = false;
    setWidgetPaused(false);
    drawFrame();
  } else if (msg.type === "done" || msg.type === "stopped") {
    currentText = msg.type === "stopped" ? "Stopped" : "Done";
    currentTotal = 0;
    isPipPaused = false;
    drawFrame();
    hideWidget();
    clearChunkHighlight();
  }
});
