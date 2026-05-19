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
  console.log("[bg] readActiveTabSelection called");
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  console.log("[bg] active tab:", tab?.id, tab?.url?.slice(0, 60));
  if (!tab?.id) { console.warn("[bg] no active tab"); return; }
  let text = await getSelectionFromTab(tab.id);
  console.log("[bg] selection length:", text.length);
  if (!text) {
    try {
      const [{ result } = {}] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => document.body?.innerText?.slice(0, 5000) ?? "",
      });
      text = (result || "").trim();
      console.log("[bg] body fallback length:", text.length);
    } catch (e) { console.warn("[bg] executeScript fallback failed:", e); return; }
  }
  if (!text) { console.warn("[bg] no text to read"); return; }
  const { voice = "af_heart", speed = 1.0 } = await chrome.storage.local.get(["voice", "speed"]);
  activeTabId = tab.id;
  console.log(`[bg] sending speak (${text.length} chars, voice=${voice})`);
  const result = await send("speak", { text, voice, speed });
  console.log("[bg] speak result:", result);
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
  const { voice = "af_heart", speed = 1.0 } = await chrome.storage.local.get(["voice", "speed"]);
  activeTabId = tab?.id ?? null;
  await send("speak", { text: info.selectionText, voice, speed });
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
      chrome.storage.local.get(["voice", "speed"]).then(({ voice = "af_heart", speed = 1.0 }) => {
        send("speak", { text: msg.text, voice, speed });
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
    if (msg.type === "broadcast" && msg.evt) {
      const { type, payload } = msg.evt;
      if (["chunk", "start", "done", "stopped", "paused", "resumed"].includes(type)) {
        chrome.tabs.query({}).then((tabs) => {
          console.log(`[bg] forwarding ${type} to ${tabs.length} tabs (idx=${payload?.index ?? "-"})`);
          for (const t of tabs) {
            if (t.id != null) chrome.tabs.sendMessage(t.id, { target: "any", type, payload }).catch(() => {});
          }
        });
      }
    }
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

// BroadcastChannel coordinates between offscreen, PiP, and background
const bc = new BroadcastChannel("kokoro");
bc.onmessage = (ev) => {
  const { type, payload } = ev.data || {};
  if (!type) return;

  // Commands from PiP window → forward to offscreen
  if (type === "command" && payload?.action) {
    if (payload.action === "pause") { isPaused = true; send("pause"); }
    if (payload.action === "resume") { isPaused = false; send("resume"); }
    if (payload.action === "stop") { isPaused = false; send("stop"); }
    return;
  }

  // State sync for keyboard toggle
  if (type === "paused") isPaused = true;
  if (type === "resumed") isPaused = false;
  if (type === "done" || type === "stopped") isPaused = false;

  // Forward chunk/start/done/etc. to ALL tabs (PiP may be on a different tab
  // than the active one; cheap to broadcast — tabs without a listener just no-op)
  if (["chunk", "start", "done", "stopped", "paused", "resumed"].includes(type)) {
    chrome.tabs.query({}).then((tabs) => {
      console.log(`[bg] forwarding ${type} to ${tabs.length} tabs (idx=${payload?.index ?? "-"})`);
      for (const t of tabs) {
        if (t.id != null) {
          chrome.tabs.sendMessage(t.id, { target: "any", type, payload }).catch((e) => {
            // expected for tabs without content script (chrome://, etc)
          });
        }
      }
    }).catch((e) => console.error("[bg] tabs.query failed:", e));
  }
};
