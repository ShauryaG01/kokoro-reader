import { chromium } from "playwright";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";
import { createServer } from "http";

const __dirname = dirname(fileURLToPath(import.meta.url));
const EXT = resolve(__dirname, "../dist");
const USER_DATA = resolve(__dirname, ".user-data-pip");

const html = `<!doctype html><html><body style="font:16px sans-serif;padding:40px;">
<h1>PiP test page</h1>
<p id="t">Hello world, testing Kokoro picture in picture. This is sentence two. And sentence three follows.</p>
<button id="b" onclick="document.getElementById('t').focus()">focus</button>
</body></html>`;
const server = createServer((_, res) => { res.writeHead(200,{ "content-type":"text/html" }); res.end(html); });
await new Promise((r) => server.listen(0, r));
const port = server.address().port;

const ctx = await chromium.launchPersistentContext(USER_DATA, {
  headless: false,
  args: [
    `--disable-extensions-except=${EXT}`,
    `--load-extension=${EXT}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--autoplay-policy=no-user-gesture-required",
    "--enable-features=DocumentPictureInPictureAPI",
  ],
});

const logs = [];
const log = (s) => { console.log(s); logs.push(s); };

ctx.on("page", (p) => {
  const tag = p.url().slice(0, 80);
  p.on("console", (m) => log(`[page ${tag} ${m.type()}] ${m.text()}`));
  p.on("pageerror", (e) => log(`[page ${tag} err] ${e.message}`));
});

let sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker");
sw.on("console", (m) => log(`[sw ${m.type()}] ${m.text()}`));

const page = await ctx.newPage();
page.on("console", (m) => log(`[main ${m.type()}] ${m.text()}`));
page.on("pageerror", (e) => log(`[main err] ${e.message}`));
await page.goto(`http://localhost:${port}/`);
await page.waitForLoadState("domcontentloaded");

log("[test] checking initial PiP API support...");
const apis = await page.evaluate(() => ({
  hasVideoPiP: !!document.pictureInPictureEnabled,
  hasDocPiP: "documentPictureInPicture" in window,
}));
log(`[test] APIs: ${JSON.stringify(apis)}`);

log("[test] click page to ensure focus, then press Alt+Shift+M...");
await page.click("body");
await page.waitForTimeout(200);
await page.keyboard.down("Alt");
await page.keyboard.down("Shift");
await page.keyboard.press("M");
await page.keyboard.up("Shift");
await page.keyboard.up("Alt");

await page.waitForTimeout(2000);

log("[test] checking if video PiP opened...");
const pipState = await page.evaluate(() => {
  const v = document.querySelector("video");
  return {
    videoFound: !!v,
    videoSrcObject: !!(v && v.srcObject),
    videoReadyState: v?.readyState,
    videoPaused: v?.paused,
    pipElement: !!document.pictureInPictureElement,
    pipElementIsVideo: document.pictureInPictureElement?.tagName,
    canvasFound: !!document.querySelector("canvas"),
  };
});
log(`[test] PiP state: ${JSON.stringify(pipState, null, 2)}`);

// Now select text and press Alt+Shift+S to start reading
log("[test] selecting text and pressing Alt+Shift+S...");
await page.evaluate(() => {
  const el = document.getElementById("t");
  const sel = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(el);
  sel.removeAllRanges();
  sel.addRange(range);
});
await page.keyboard.down("Alt");
await page.keyboard.down("Shift");
await page.keyboard.press("S");
await page.keyboard.up("Shift");
await page.keyboard.up("Alt");

await page.waitForTimeout(8000);

const finalState = await page.evaluate(() => {
  const v = document.querySelector("video");
  return {
    pipElement: !!document.pictureInPictureElement,
    videoPaused: v?.paused,
    highlightText: document.getElementById("__kokoro_highlight__")?.textContent,
  };
});
log(`[test] final state: ${JSON.stringify(finalState, null, 2)}`);

await page.waitForTimeout(2000);
log("\n=== LOGS (last 60) ===");
for (const l of logs.slice(-60)) console.log(l);

await ctx.close();
server.close();
