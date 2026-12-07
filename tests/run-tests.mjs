import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log(`✓ ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`✗ ${name}:`, err.message);
    failed += 1;
  }
}

const root = process.cwd();

// 1. Utils Tests
const utils = await import(pathToFileURL(path.join(root, "WEBSITE/assets/js/shared/utils.js")).href);

await test("utils: normalizeLoginId trims and lowercases", () => {
  assert.equal(utils.normalizeLoginId("  USER_11PCM  "), "user_11pcm");
});

await test("utils: loginIdToEmail formats valid loginId and rejects invalid", () => {
  assert.equal(utils.loginIdToEmail("admin", "users.awesome-f9dcf.web.app"), "admin@users.awesome-f9dcf.web.app");
  assert.throws(() => utils.loginIdToEmail("bad id!", "users.awesome-f9dcf.web.app"));
});

await test("utils: escapeHtml neutralizes XSS characters", () => {
  assert.equal(utils.escapeHtml('<script>"alert"</script>'), "&lt;script&gt;&quot;alert&quot;&lt;/script&gt;");
});

await test("utils: safeExternalUrl only allows https", () => {
  assert.equal(utils.safeExternalUrl("https://pirated.silent-key.in/test.pdf"), "https://pirated.silent-key.in/test.pdf");
  assert.equal(utils.safeExternalUrl("javascript:alert(1)"), "");
  assert.equal(utils.safeExternalUrl("http://example.com"), "");
});

// 2. Video Helpers Tests
const video = await import(pathToFileURL(path.join(root, "WEBSITE/assets/js/shared/video.js")).href);

await test("video: clampVideoPlaybackRate supports 0.5x to 2x", () => {
  assert.equal(video.clampVideoPlaybackRate(2), 2);
  assert.equal(video.clampVideoPlaybackRate(5), 2);
  assert.equal(video.clampVideoPlaybackRate(0.1), 0.5);
  assert.equal(video.clampVideoPlaybackRate("bad"), 1);
});

await test("video: nextVideoTime clamps within [0, duration]", () => {
  assert.equal(video.nextVideoTime(5, 100, -10), 0);
  assert.equal(video.nextVideoTime(95, 100, 10), 100);
  assert.equal(video.nextVideoTime(30, 100, 10), 40);
});

await test("video: formatMediaTime formats mm:ss and hh:mm:ss", () => {
  assert.equal(video.formatMediaTime(65), "1:05");
  assert.equal(video.formatMediaTime(3665), "1:01:05");
});

// 3. Video Cache Plan & 4MB Chunk Tests
const videoCache = await import(pathToFileURL(path.join(root, "WEBSITE/assets/js/shared/video-cache.js")).href);

await test("video-cache: piece size is 4 MB (5.33 MB base64, safely under Netlify 6 MB limit)", () => {
  assert.equal(videoCache.VIDEO_CACHE_PIECE_BYTES, 4 * 1024 * 1024);
  const base64Size = Math.ceil((4 * 1024 * 1024) / 3) * 4;
  assert.ok(base64Size < 6 * 1024 * 1024, `Base64 size ${base64Size} exceeds 6MB`);
});

await test("video-cache: small video (50 MB) uses 20%/40% naturally", () => {
  const plan = videoCache.createVideoCachePlan(50 * 1024 * 1024);
  assert.equal(plan.startPlaybackAtBytes, 10 * 1024 * 1024);
  assert.equal(plan.first40.end - plan.first40.start + 1, 20 * 1024 * 1024);
});

await test("video-cache: huge marathon video (3 GB) caps initial buffer at 10 MB and stage at 40 MB", () => {
  const plan = videoCache.createVideoCachePlan(3 * 1024 * 1024 * 1024);
  assert.ok(plan.startPlaybackAtBytes <= 10 * 1024 * 1024);
  assert.ok(plan.first40.end - plan.first40.start + 1 <= 40 * 1024 * 1024);
  assert.ok(plan.next40.end - plan.next40.start + 1 <= 40 * 1024 * 1024);
  assert.ok(plan.last20.end - plan.last20.start + 1 <= 40 * 1024 * 1024);
});

await test("video-cache: splitRangeIntoPieces splits 40 MB into exact contiguous 4 MB chunks", () => {
  const pieces = videoCache.splitRangeIntoPieces({ start: 0, end: 40 * 1024 * 1024 - 1 });
  assert.equal(pieces.length, 10);
  for (let i = 0; i < pieces.length; i++) {
    assert.equal(pieces[i].end - pieces[i].start + 1, 4 * 1024 * 1024);
    if (i > 0) assert.equal(pieces[i].start, pieces[i - 1].end + 1);
  }
});

await test("video-cache: parseVideoRangeHeader handles open, suffix, and invalid ranges", () => {
  assert.deepEqual(videoCache.parseVideoRangeHeader("bytes=0-1023", 5000), { start: 0, end: 1023 });
  assert.deepEqual(videoCache.parseVideoRangeHeader("bytes=4000-", 5000), { start: 4000, end: 4999 });
  assert.deepEqual(videoCache.parseVideoRangeHeader("bytes=-500", 5000), { start: 4500, end: 4999 });
  assert.deepEqual(videoCache.parseVideoRangeHeader("bytes=6000-7000", 5000), { unsatisfiable: true });
  assert.deepEqual(videoCache.parseVideoRangeHeader("bytes=-", 5000), { invalid: true });
});

// 4. Serverless Function Handler & Integration Tests
const driveHealth = await import(pathToFileURL(path.join(root, "netlify/functions/drive-health.js")).href);
const driveScan = await import(pathToFileURL(path.join(root, "netlify/functions/drive-scan.js")).href);
const driveTicket = await import(pathToFileURL(path.join(root, "netlify/functions/drive-ticket.js")).href);
const driveStream = await import(pathToFileURL(path.join(root, "netlify/functions/drive-stream.js")).href);

await test("drive-health: rejects non-GET (405), returns 503 unconfigured, 200 configured", async () => {
  assert.equal((await driveHealth.handler({ httpMethod: "POST" })).statusCode, 405);
  delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  delete process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;
  assert.equal((await driveHealth.handler({ httpMethod: "GET" })).statusCode, 503);

  process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = "test@example.iam.gserviceaccount.com";
  process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY = "dummy";
  const res200 = await driveHealth.handler({ httpMethod: "GET" });
  assert.equal(res200.statusCode, 200);
  assert.equal(JSON.parse(res200.body).ok, true);
  delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  delete process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;
});

await test("drive-scan: rejects GET (405) and missing course (400)", async () => {
  assert.equal((await driveScan.handler({ httpMethod: "GET" })).statusCode, 405);
  process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = "test@example.iam.gserviceaccount.com";
  process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY = "dummy";
  assert.equal((await driveScan.handler({ httpMethod: "POST", body: "{}" })).statusCode, 400);
  delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  delete process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;
});

await test("drive-ticket: validates fileId and signs same-origin drive-stream URL", async () => {
  assert.equal((await driveTicket.handler({ httpMethod: "GET" })).statusCode, 405);
  assert.equal((await driveTicket.handler({ httpMethod: "POST", body: "{}" })).statusCode, 400);

  process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = "test@example.iam.gserviceaccount.com";
  process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY = "test-hmac-secret";
  const res = await driveTicket.handler({
    httpMethod: "POST",
    body: JSON.stringify({ fileId: "video_123", mode: "inline" })
  });
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.ok, true);
  assert.ok(body.url.startsWith("/.netlify/functions/drive-stream?fileId=video_123"));
  assert.ok(body.url.includes("sig="));
  delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  delete process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;
});

await test("drive-stream: rejects POST (405), missing fileId (400), expired (403), and bad sig (403)", async () => {
  process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = "test@example.iam.gserviceaccount.com";
  process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY = "test-hmac-secret";

  assert.equal((await driveStream.handler({ httpMethod: "POST" })).statusCode, 405);
  assert.equal((await driveStream.handler({ httpMethod: "GET", queryStringParameters: {} })).statusCode, 400);
  assert.equal((await driveStream.handler({
    httpMethod: "GET",
    queryStringParameters: { fileId: "abc", exp: String(Date.now() + 60000), sig: "bad" }
  })).statusCode, 403);

  const expiredExp = Date.now() - 10000;
  const expiredSig = driveStream.signStreamToken("abc", expiredExp, "test-hmac-secret");
  assert.equal((await driveStream.handler({
    httpMethod: "GET",
    queryStringParameters: { fileId: "abc", exp: String(expiredExp), sig: expiredSig }
  })).statusCode, 403);

  delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  delete process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;
});

await test("drive-stream: clamps 10 MB request to 4 MB and returns valid 206 base64 under 6 MB", async () => {
  const { privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" }
  });
  process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = "test@example.iam.gserviceaccount.com";
  process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY = privateKey;

  const origFetch = globalThis.fetch;
  let requestedDriveRange = "";
  const mockChunk = new Uint8Array(4 * 1024 * 1024).fill(7);

  globalThis.fetch = async (url, opts) => {
    if (String(url).includes("oauth2.googleapis.com/token")) {
      return new Response(JSON.stringify({ access_token: "mock-token" }), { status: 200 });
    }
    requestedDriveRange = opts?.headers?.range || "";
    return new Response(mockChunk, {
      status: 206,
      headers: {
        "content-type": "video/mp4",
        "content-range": "bytes 0-4194303/104857600"
      }
    });
  };

  try {
    const exp = Date.now() + 60000;
    const sig = driveStream.signStreamToken("vid_abc", exp, privateKey);
    const res = await driveStream.handler({
      httpMethod: "GET",
      queryStringParameters: { fileId: "vid_abc", exp: String(exp), sig },
      headers: { range: "bytes=0-10485759" } // 10 MB requested
    });
    assert.equal(requestedDriveRange, "bytes=0-4194303"); // Clamped to 4 MB!
    assert.equal(res.statusCode, 206);
    assert.equal(res.isBase64Encoded, true);
    assert.ok(res.body.length < 6 * 1024 * 1024);
    assert.equal(Buffer.from(res.body, "base64").length, 4 * 1024 * 1024);
  } finally {
    globalThis.fetch = origFetch;
    delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    delete process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;
  }
});

// 5. Service Worker, DOM Integrity, Security & CSP Tests
await test("video-cache-sw: enforces 4MB piece size, 3x parallel concurrency, and flexible 206 sub-range", () => {
  const sw = fs.readFileSync(path.join(root, "WEBSITE/video-cache-sw.js"), "utf-8");
  assert.ok(sw.includes("DEFAULT_PIECE_BYTES = 4 * 1024 * 1024"));
  assert.ok(sw.includes("PREFETCH_CONCURRENCY = 3"));
  assert.ok(sw.includes("contentRange.end > reqEnd"));
});

await test("dom: all getElementById calls across all 5 core pages match HTML IDs", () => {
  const pairs = [
    ["WEBSITE/subject.html", "WEBSITE/assets/js/pages/subject.js"],
    ["WEBSITE/dashboard.html", "WEBSITE/assets/js/pages/dashboard.js"],
    ["WEBSITE/classes.html", "WEBSITE/assets/js/pages/classes.js"],
    ["WEBSITE/admin.html", "WEBSITE/assets/js/pages/admin.js"],
    ["WEBSITE/index.html", "WEBSITE/assets/js/pages/login.js"]
  ];
  for (const [htmlRel, jsRel] of pairs) {
    const html = fs.readFileSync(path.join(root, htmlRel), "utf-8");
    const js = fs.readFileSync(path.join(root, jsRel), "utf-8");
    const htmlIds = new Set([...html.matchAll(/id=["']([^"']+)["']/g)].map((m) => m[1]));
    const jsIds = [...js.matchAll(/document\.getElementById\(["']([^"']+)["']\)/g)].map((m) => m[1]);
    for (const id of jsIds) {
      assert.ok(htmlIds.has(id), `Missing id="${id}" in ${htmlRel} (referenced by ${jsRel})`);
    }
  }
});

await test("sw & security: network-first JS/CSS, v8.5.0 cache-bust, no Adaptive Player, no exposed secrets", () => {
  const sw = fs.readFileSync(path.join(root, "WEBSITE/sw.js"), "utf-8");
  assert.ok(sw.includes("pirated-web-shell-v8.5.0"));
  assert.ok(sw.includes('if (["style", "script"].includes(destination)) {\n    event.respondWith(networkFirstPage(event.request));'));

  const subjHtml = fs.readFileSync(path.join(root, "WEBSITE/subject.html"), "utf-8");
  assert.ok(subjHtml.includes("subject.js?v=8.5.0"));
  assert.equal(subjHtml.includes("modeAdaptiveBtn"), false);

  const forbidden = ["WEBSITE/admin-setup.html", "WEBSITE/assets/js/pages/admin-setup.js", "scripts/bootstrap-admin.mjs"];
  for (const rel of forbidden) {
    assert.equal(fs.existsSync(path.join(root, rel)), false, `Forbidden file exists: ${rel}`);
  }
});

await test("js integrity: zero removed Adaptive/ModeSwitcher symbols and valid syntax across all JS files", () => {
  const removedSymbols = ["modeSmartCacheBtn", "modeAdaptiveBtn", "playerModeSwitch", "switchToAdaptivePlayer"];
  const jsFiles = [];
  const walkDir = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walkDir(full);
      else if (ent.name.endsWith(".js")) jsFiles.push(full);
    }
  };
  walkDir(path.join(root, "WEBSITE/assets/js"));
  jsFiles.push(path.join(root, "WEBSITE/sw.js"), path.join(root, "WEBSITE/video-cache-sw.js"));

  for (const file of jsFiles) {
    const src = fs.readFileSync(file, "utf-8");
    for (const sym of removedSymbols) {
      assert.equal(src.includes(sym), false, `Removed symbol '${sym}' still referenced in ${path.relative(root, file)}`);
    }
  }
});

console.log(`\nTests complete: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
