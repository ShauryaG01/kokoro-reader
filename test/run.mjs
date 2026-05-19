import { chromium } from "playwright";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";
import { createWriteStream } from "fs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const EXT = resolve(__dirname, "../dist");
const USER_DATA = resolve(__dirname, ".user-data");

const ctx = await chromium.launchPersistentContext(USER_DATA, {
  headless: false,
  args: [
    `--disable-extensions-except=${EXT}`,
    `--load-extension=${EXT}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--autoplay-policy=no-user-gesture-required",
  ],
});

const logs = [];
const log = (s) => { console.log(s); logs.push(s); };

ctx.on("page", (p) => {
  p.on("console", (m) => log(`[page ${m.type()}] ${m.text()}`));
  p.on("pageerror", (e) => log(`[page err] ${e.message}`));
});

let sw = ctx.serviceWorkers()[0];
if (!sw) sw = await ctx.waitForEvent("serviceworker");
const extId = sw.url().split("/")[2];
log(`extension id: ${extId}`);
sw.on("console", (m) => log(`[sw ${m.type()}] ${m.text()}`));

// Hook into any page the offscreen doc creates
ctx.on("page", (p) => {
  if (p.url().includes("offscreen.html")) {
    log(`[offscreen page opened: ${p.url()}]`);
    p.on("console", (m) => log(`[offscreen ${m.type()}] ${m.text()}`));
    p.on("pageerror", (e) => log(`[offscreen err] ${e.message}`));
  }
});

log("creating offscreen doc + sending speak from SW...");
const result = await sw.evaluate(async () => {
  try {
    if (!(await chrome.offscreen.hasDocument?.())) {
      try {
        await chrome.offscreen.createDocument({
          url: "src/offscreen.html",
          reasons: ["AUDIO_PLAYBACK"],
          justification: "tts",
        });
      } catch (e) {
        if (String(e).includes("Only a single offscreen document may be created")) {
          // already exists, ignore
        } else {
          throw e;
        }
      }
    }
    const resp = await chrome.runtime.sendMessage({
      target: "offscreen",
      type: "speak",
      payload: { text: "Hello world, testing Kokoro TTS.", voice: "af_heart" },
    });
    return { ok: true, resp };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
});
log(`speak result: ${JSON.stringify(result)}`);

// Poll for completion / errors. First-run model download is ~90s.
log("waiting for model load + synthesis (up to 240s)...");
let done = false;
let timeout = false;
const deadline = Date.now() + 240000;
while (Date.now() < deadline && !done) {
  await new Promise((r) => setTimeout(r, 2000));
  // Check last few logs for completion indicators
  const recent = logs.slice(-20).join(" ");
  if (recent.includes("[kokoro] model ready") || recent.includes("[kokoro] chunks=")) {
    // model loaded, now wait for audio to finish or error
  }
  if (recent.includes("[kokoro] speak failed") || recent.includes("[fallback]") || recent.includes("[kokoro] chunks=")) {
    // synthesis started or failed
  }
  // If we see model ready and no error for 10s, or done/fallback, we can finish earlier
  if (recent.includes("done") || recent.includes("[fallback]") || recent.includes("speak failed")) {
    await new Promise((r) => setTimeout(r, 5000));
    done = true;
  }
}
if (!done) {
  log("NOTE: reached polling timeout — model may still be downloading.");
  timeout = true;
}

log("\n=== FINAL LOGS ===");
for (const l of logs) log(l);
log(`\n=== timeout=${timeout}, done=${done} ===`);

await ctx.close();
