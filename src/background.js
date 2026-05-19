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

async function send(type, payload) {
  await ensureOffscreen();
  const msg = { target: "offscreen", type, payload };
  // Retry briefly in case offscreen's listener hasn't registered yet on cold start.
  for (let i = 0; i < 10; i++) {
    try {
      return await chrome.runtime.sendMessage(msg);
    } catch (e) {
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

async function getSelectionFromTab(tabId) {
  try {
    const [{ result } = {}] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => window.getSelection()?.toString() ?? "",
    });
    return (result || "").trim();
  } catch {
    return "";
  }
}

async function readActiveTabSelection() {
  // Try via content-script-relay (works without activeTab grant if content script is loaded)
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  let text = "";
  try {
    text = (await chrome.tabs.sendMessage(tab.id, { target: "content", type: "get-selection" })) || "";
  } catch {}
  if (!text) text = await getSelectionFromTab(tab.id);
  if (!text) {
    try {
      const [{ result } = {}] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => document.body?.innerText?.slice(0, 5000) ?? "",
      });
      text = (result || "").trim();
    } catch { return; }
  }
  if (!text) return;
  const { voice = "af_heart", speed = 1.0 } = await chrome.storage.local.get(["voice", "speed"]);
  activeTabId = tab.id;
  await send("speak", { text, voice, speed });
}

let activeTabId = null;

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: "kokoro-read",
    title: "Read aloud with Kokoro",
    contexts: ["selection"],
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "kokoro-read" || !info.selectionText) return;
  const { voice = "af_heart", speed = 1.0, dialogueVoice = null } = await chrome.storage.local.get(["voice", "speed", "dialogueVoice"]);
  activeTabId = tab?.id ?? null;
  await send("speak", { text: info.selectionText, voice, speed, dialogueVoice });
});

let isPaused = false;
chrome.commands.onCommand.addListener(async (cmd) => {
  if (cmd === "read-selection") await readActiveTabSelection();
  if (cmd === "stop-reading") { isPaused = false; await send("stop"); }
  if (cmd === "toggle-pause") {
    await send(isPaused ? "resume" : "pause");
    isPaused = !isPaused;
  }
});

function setBadge(text, color = "#2563eb") {
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setBadgeText({ text });
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target === "background") {
    if (msg.type === "read-selection") { isPaused = false; readActiveTabSelection(); }
    if (msg.type === "read" && msg.text) {
      isPaused = false;
      activeTabId = _sender.tab?.id ?? null;
      chrome.storage.local.get(["voice", "speed", "dialogueVoice"]).then(({ voice = "af_heart", speed = 1.0, dialogueVoice = null }) => {
        send("speak", { text: msg.text, voice, speed, dialogueVoice });
      });
    }
    if (msg.type === "toggle-pause") { send(isPaused ? "resume" : "pause"); isPaused = !isPaused; }
    if (msg.type === "log") console.log("[offscreen]", msg.msg);
    if (msg.type === "ready") {
      if (prewarmPending) {
        prewarmPending = false;
        chrome.runtime.sendMessage({ target: "offscreen", type: "prewarm" }).catch(() => {});
      }
    }
    if (msg.type === "status") {
      const s = msg.status;
      if (s === "loading") setBadge("DL", "#f59e0b");
      else if (s === "playing") setBadge("▶", "#16a34a");
      else if (s === "error") setBadge("ERR", "#dc2626");
      else setBadge("");
    }
    if (msg.type === "open-pip") openPipWindow();
    if (msg.type === "broadcast" && msg.evt) forwardToTabs(msg.evt.type, msg.evt.payload);
  }
  // sendResponse not needed
});

let pipWindowId = null;
async function openPipWindow() {
  if (pipWindowId != null) {
    try {
      const w = await chrome.windows.get(pipWindowId);
      if (w) { chrome.windows.update(pipWindowId, { focused: true }); return; }
    } catch { pipWindowId = null; }
  }
  const win = await chrome.windows.create({
    url: chrome.runtime.getURL("src/pip.html"),
    type: "popup",
    width: 420,
    height: 260,
    focused: true,
  });
  pipWindowId = win.id;
}
chrome.windows.onRemoved.addListener((id) => { if (id === pipWindowId) pipWindowId = null; });

// De-dupe: same broadcast may arrive via BroadcastChannel (when SW is awake)
// AND via offscreen's chrome.runtime.sendMessage (which always wakes SW).
const recent = new Map();
function forwardToTabs(type, payload) {
  const key = `${type}:${payload?.index ?? "-"}`;
  const now = Date.now();
  for (const [k, t] of recent) if (now - t > 1000) recent.delete(k);
  if (recent.has(key) && now - recent.get(key) < 250) return;
  recent.set(key, now);

  if (type === "paused") isPaused = true;
  if (type === "resumed") isPaused = false;
  if (type === "done" || type === "stopped") isPaused = false;

  if (!["chunk", "start", "done", "stopped", "paused", "resumed"].includes(type)) return;
  chrome.tabs.query({}).then((tabs) => {
    for (const t of tabs) {
      if (t.id != null) chrome.tabs.sendMessage(t.id, { target: "any", type, payload }).catch(() => {});
    }
  });
}

// BroadcastChannel from offscreen (fast path when SW is awake)
const bc = new BroadcastChannel("kokoro");
bc.onmessage = (ev) => {
  const { type, payload } = ev.data || {};
  if (!type) return;
  if (type === "command" && payload?.action) {
    if (payload.action === "pause") { isPaused = true; send("pause"); }
    if (payload.action === "resume") { isPaused = false; send("resume"); }
    if (payload.action === "stop") { isPaused = false; send("stop"); }
    return;
  }
  forwardToTabs(type, payload);
};
