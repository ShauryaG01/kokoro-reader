const OFFSCREEN_URL = "src/offscreen.html";

async function ensureOffscreen() {
  const has = await chrome.offscreen.hasDocument?.();
  if (has) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ["AUDIO_PLAYBACK"],
    justification: "Run Kokoro TTS model and play synthesized audio.",
  });
}

let prewarmPending = false;
let activeTabId = null;
let isPaused = false;
const pipTabs = new Set();
const recent = new Map();

async function send(type, payload) {
  await ensureOffscreen();
  const msg = { target: "offscreen", type, payload };
  // Retry only on "Receiving end does not exist" (offscreen JS still booting).
  for (let i = 0; i < 10; i++) {
    try {
      return await chrome.runtime.sendMessage(msg);
    } catch (e) {
      if (!/Receiving end|not exist|message port closed/i.test(String(e))) {
        console.warn("[bg] send error:", type, e);
        return;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  console.warn("[bg] send failed after retries:", type);
}

async function prewarm() {
  prewarmPending = true;
  await ensureOffscreen();
}
chrome.runtime.onInstalled.addListener(prewarm);
chrome.runtime.onStartup.addListener(prewarm);

// Re-inject content script into existing tabs on startup/install
async function reinjectContentScript() {
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  for (const tab of tabs) {
    if (!tab.id || tab.url?.startsWith("chrome://")) continue;
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["content.js"],
      });
    } catch {}
  }
}
chrome.runtime.onInstalled.addListener(reinjectContentScript);
chrome.runtime.onStartup.addListener(reinjectContentScript);

// Context menu — recreate idempotently on install/update
chrome.runtime.onInstalled.addListener(async () => {
  try { await chrome.contextMenus.removeAll(); } catch {}
  try {
    chrome.contextMenus.create({
      id: "kokoro-read",
      title: "Read aloud with Kokoro",
      contexts: ["selection"],
    });
  } catch {}
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "kokoro-read" || !info.selectionText) return;
  const { voice = "af_heart", speed = 1.0, dialogueVoice = null } =
    await chrome.storage.local.get(["voice", "speed", "dialogueVoice"]);
  activeTabId = tab?.id ?? null;
  isPaused = false;
  await send("speak", { text: info.selectionText, voice, speed, dialogueVoice });
});

function setBadge(text, color = "#2563eb") {
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setBadgeText({ text });
}

async function speakFromMessage(text, senderTabId) {
  const { voice = "af_heart", speed = 1.0, dialogueVoice = null } =
    await chrome.storage.local.get(["voice", "speed", "dialogueVoice"]);
  if (senderTabId != null) activeTabId = senderTabId;
  isPaused = false;
  await send("speak", { text, voice, speed, dialogueVoice });
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.target !== "background") return;
  switch (msg.type) {
    case "read":
      if (msg.text) speakFromMessage(msg.text, sender.tab?.id ?? null);
      break;
    case "stop":
      isPaused = false;
      send("stop");
      break;
    case "skip":
      send("skip", msg.payload);
      break;
    case "toggle-pause":
      send(isPaused ? "resume" : "pause");
      // Don't optimistically flip isPaused; rely on the paused/resumed broadcast.
      break;
    case "log":
      console.log("[offscreen]", msg.msg);
      break;
    case "ready":
      if (prewarmPending) {
        prewarmPending = false;
        chrome.runtime.sendMessage({ target: "offscreen", type: "prewarm" }).catch(() => {});
      }
      break;
    case "status": {
      const s = msg.status;
      if (s === "loading") setBadge("DL", "#f59e0b");
      else if (s === "playing") setBadge("▶", "#16a34a");
      else if (s === "error") setBadge("ERR", "#dc2626");
      else setBadge("");
      break;
    }
    case "broadcast":
      if (msg.evt) forwardToTabs(msg.evt.type, msg.evt.payload);
      break;
    case "pip-opened":
      if (sender.tab?.id != null) pipTabs.add(sender.tab.id);
      break;
    case "pip-closed":
      if (sender.tab?.id != null) pipTabs.delete(sender.tab.id);
      break;
  }
});

function forwardToTabs(type, payload) {
  const key = `${type}:${payload?.index ?? "-"}`;
  const now = Date.now();
  // Always purge stale entries; keeps Map bounded.
  for (const [k, t] of recent) if (now - t > 1500) recent.delete(k);
  if (recent.has(key) && now - recent.get(key) < 250) return;
  recent.set(key, now);

  // State sync (no side-effects beyond background's own tracking)
  if (type === "paused") isPaused = true;
  else if (type === "resumed") isPaused = false;
  else if (type === "done" || type === "stopped") isPaused = false;
  // Note: we do NOT clear pipTabs here — PiP windows persist across read sessions.

  if (!["chunk", "start", "done", "stopped", "paused", "resumed"].includes(type)) return;

  const targets = new Set();
  if (activeTabId != null) targets.add(activeTabId);
  for (const id of pipTabs) targets.add(id);
  for (const id of targets) {
    chrome.tabs.sendMessage(id, { target: "any", type, payload }).catch(() => {});
  }
}

// BroadcastChannel from offscreen (fast path when SW is awake)
const bc = new BroadcastChannel("kokoro");
bc.onmessage = (ev) => {
  const { type, payload } = ev.data || {};
  if (type) forwardToTabs(type, payload);
};
