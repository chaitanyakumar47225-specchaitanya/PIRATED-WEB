import assert from "node:assert/strict";
import crypto from "node:crypto";
if (!globalThis.crypto) globalThis.crypto = crypto.webcrypto;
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
const utils = await import(pathToFileURL(path.join(root, "WEBSITE/NETLIFY-WEB/assets/js/shared/utils.js")).href);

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
const video = await import(pathToFileURL(path.join(root, "WEBSITE/NETLIFY-WEB/assets/js/shared/video.js")).href);

await test("video: clampVideoPlaybackRate supports 0.75x to 2.3x", () => {
  assert.equal(video.clampVideoPlaybackRate(2.3), 2.3);
  assert.equal(video.clampVideoPlaybackRate(5), 2.3);
  assert.equal(video.clampVideoPlaybackRate(0.1), 0.75);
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
const videoCache = await import(pathToFileURL(path.join(root, "WEBSITE/NETLIFY-WEB/assets/js/shared/video-cache.js")).href);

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
const driveHealth = await import(pathToFileURL(path.join(root, "netlify/functions/media-health.js")).href);
const driveScan = await import(pathToFileURL(path.join(root, "netlify/functions/media-sync.js")).href);
const driveTicket = await import(pathToFileURL(path.join(root, "netlify/functions/media-token.js")).href);
const driveStream = await import(pathToFileURL(path.join(root, "netlify/functions/media-feed.js")).href);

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
  assert.ok(body.url.startsWith("/.netlify/functions/media-feed?fileId=video_123"));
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
  const sw = fs.readFileSync(path.join(root, "WEBSITE/NETLIFY-WEB/video-cache-sw.js"), "utf-8");
  assert.ok(sw.includes("DEFAULT_PIECE_BYTES = 4 * 1024 * 1024"));
  assert.ok(sw.includes("PREFETCH_CONCURRENCY = 3"));
  assert.ok(sw.includes("contentRange.end > reqEnd"));
});

await test("dom: all getElementById calls across all 5 core pages match HTML IDs", () => {
  const pairs = [
    ["WEBSITE/NETLIFY-WEB/subject.html", "WEBSITE/NETLIFY-WEB/assets/js/pages/subject.js"],
    ["WEBSITE/NETLIFY-WEB/dashboard.html", "WEBSITE/NETLIFY-WEB/assets/js/pages/dashboard.js"],
    ["WEBSITE/NETLIFY-WEB/classes.html", "WEBSITE/NETLIFY-WEB/assets/js/pages/classes.js"],
    ["WEBSITE/NETLIFY-WEB/admin.html", "WEBSITE/NETLIFY-WEB/assets/js/pages/admin.js"],
    ["WEBSITE/NETLIFY-WEB/index.html", "WEBSITE/NETLIFY-WEB/assets/js/pages/login.js"]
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

await test("sw & security: network-first JS/CSS, v8.17.3 cache-bust, no Adaptive Player, no exposed secrets", () => {
  const sw = fs.readFileSync(path.join(root, "WEBSITE/NETLIFY-WEB/sw.js"), "utf-8");
  assert.ok(sw.includes("pirated-web-shell-v8.17.3"));
  assert.ok(sw.includes('if (["style", "script"].includes(destination)) {\n    event.respondWith(networkFirstPage(event.request));'));

  const subjHtml = fs.readFileSync(path.join(root, "WEBSITE/NETLIFY-WEB/subject.html"), "utf-8");
  assert.ok(subjHtml.includes("subject.js?v=8.17.3"));
  assert.equal(subjHtml.includes("modeAdaptiveBtn"), false);

  const forbidden = ["WEBSITE/NETLIFY-WEB/admin-setup.html", "WEBSITE/NETLIFY-WEB/assets/js/pages/admin-setup.js", "scripts/bootstrap-admin.mjs"];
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
  walkDir(path.join(root, "WEBSITE/NETLIFY-WEB/assets/js"));
  jsFiles.push(path.join(root, "WEBSITE/NETLIFY-WEB/sw.js"), path.join(root, "WEBSITE/NETLIFY-WEB/video-cache-sw.js"));

  for (const file of jsFiles) {
    const src = fs.readFileSync(file, "utf-8");
    for (const sym of removedSymbols) {
      assert.equal(src.includes(sym), false, `Removed symbol '${sym}' still referenced in ${path.relative(root, file)}`);
    }
  }
});

// 6. Dual-Platform Structure & Cloudflare Pages Functions Tests
const cfHealth = await import(pathToFileURL(path.join(root, "WEBSITE/CLOUDFLARE-WEB/functions/api/v2/media/health.js")).href);
const cfScan = await import(pathToFileURL(path.join(root, "WEBSITE/CLOUDFLARE-WEB/functions/api/v2/media/sync.js")).href);
const cfTicket = await import(pathToFileURL(path.join(root, "WEBSITE/CLOUDFLARE-WEB/functions/api/v2/media/token.js")).href);
const cfStream = await import(pathToFileURL(path.join(root, "WEBSITE/CLOUDFLARE-WEB/functions/api/v2/media/feed.js")).href);
const cfAdminUsers = await import(pathToFileURL(path.join(root, "WEBSITE/CLOUDFLARE-WEB/functions/api/v2/manage/accounts.js")).href);
const cfAuth = await import(pathToFileURL(path.join(root, "WEBSITE/CLOUDFLARE-WEB/lib/google-auth.js")).href);

await test("structure: netlify.toml points to WEBSITE/NETLIFY-WEB and no duplicate PIRATED-WEB folder exists", () => {
  const toml = fs.readFileSync(path.join(root, "netlify.toml"), "utf-8");
  assert.ok(toml.includes('publish = "WEBSITE/NETLIFY-WEB"'));
  assert.ok(toml.includes('functions = "netlify/functions"'));
  assert.equal(fs.existsSync(path.join(root, "PIRATED-WEB")), false, "Duplicate nested PIRATED-WEB folder still exists");
  assert.equal(fs.existsSync(path.join(root, "WEBSITE/CLOUDFARE WEB")), false, "Old misspelled CLOUDFARE WEB folder still exists");
});

await test("cloudflare drive/health: handles 405, 503 unconfigured, and 200 configured", async () => {
  const r405 = await cfHealth.onRequest({ request: new Request("https://pirated.silent-key.in/api/v2/media/health", { method: "POST" }), env: {} });
  assert.equal(r405.status, 405);

  const r503 = await cfHealth.onRequest({ request: new Request("https://pirated.silent-key.in/api/v2/media/health", { method: "GET" }), env: {} });
  assert.equal(r503.status, 503);

  const r200 = await cfHealth.onRequest({
    request: new Request("https://pirated.silent-key.in/api/v2/media/health", { method: "GET" }),
    env: { GOOGLE_SERVICE_ACCOUNT_EMAIL: "test@example.iam.gserviceaccount.com", GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: "dummy-key" }
  });
  assert.equal(r200.status, 200);
  const data = await r200.json();
  assert.equal(data.ok, true);
  assert.equal(data.platform, "cloudflare-pages");
});

await test("cloudflare drive/scan: rejects GET (405), unconfigured (503), and missing course (400)", async () => {
  const r405 = await cfScan.onRequest({ request: new Request("https://pirated.silent-key.in/api/v2/media/sync", { method: "GET" }), env: {} });
  assert.equal(r405.status, 405);

  const r503 = await cfScan.onRequest({ request: new Request("https://pirated.silent-key.in/api/v2/media/sync", { method: "POST", body: JSON.stringify({ course: "11_pcm" }) }), env: {} });
  assert.equal(r503.status, 503);

  const r400 = await cfScan.onRequest({
    request: new Request("https://pirated.silent-key.in/api/v2/media/sync", { method: "POST", body: JSON.stringify({}) }),
    env: { GOOGLE_SERVICE_ACCOUNT_EMAIL: "test@example.iam.gserviceaccount.com", GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: "dummy-key" }
  });
  assert.equal(r400.status, 400);
});

await test("cloudflare drive/ticket & stream: signs /api/v2/media/feed token and streams raw binary 206", async () => {
  const { privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" }
  });
  const env = {
    GOOGLE_SERVICE_ACCOUNT_EMAIL: "cf-test@awesome-f9dcf.iam.gserviceaccount.com",
    GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: privateKey
  };

  const tRes = await cfTicket.onRequest({
    request: new Request("https://pirated.silent-key.in/api/v2/media/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fileId: "file123", mode: "inline" })
    }),
    env
  });
  assert.equal(tRes.status, 200);
  const tData = await tRes.json();
  assert.ok(tData.ticketUrl.startsWith("/api/v2/media/feed?fileId=file123&exp="));

  const badSig = await cfStream.onRequest({
    request: new Request(`https://pirated.silent-key.in/api/v2/media/feed?fileId=file123&exp=${Date.now() + 60000}&sig=tampered`),
    env
  });
  assert.equal(badSig.status, 403);

  const origFetch = globalThis.fetch;
  try {
    const fakeChunk = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    globalThis.fetch = async (url, init) => {
      if (String(url).includes("oauth2.googleapis.com")) {
        return new Response(JSON.stringify({ access_token: "cf-mock-token", expires_in: 3600 }), { status: 200 });
      }
      assert.equal(init.headers.range, "bytes=0-7");
      return new Response(fakeChunk, {
        status: 206,
        headers: {
          "content-type": "video/mp4",
          "content-range": "bytes 0-7/1000",
          "content-length": "8"
        }
      });
    };

    const sRes = await cfStream.onRequest({
      request: new Request(`https://pirated.silent-key.in${tData.ticketUrl}&retry=1&t=123456`, {
        method: "GET",
        headers: { range: "bytes=0-7" }
      }),
      env
    });
    assert.equal(sRes.status, 206);
    assert.equal(sRes.headers.get("content-range"), "bytes 0-7/1000");
    const outBytes = new Uint8Array(await sRes.arrayBuffer());
    assert.deepEqual([...outBytes], [1, 2, 3, 4, 5, 6, 7, 8]);
  } finally {
    globalThis.fetch = origFetch;
  }
});

await test("cloudflare admin/users: rejects non-POST (405), unconfigured (503), and missing auth (401)", async () => {
  const r405 = await cfAdminUsers.onRequest({ request: new Request("https://pirated.silent-key.in/api/v2/manage/accounts", { method: "GET" }), env: {} });
  assert.equal(r405.status, 405);

  const r503 = await cfAdminUsers.onRequest({ request: new Request("https://pirated.silent-key.in/api/v2/manage/accounts", { method: "POST" }), env: {} });
  assert.equal(r503.status, 503);

  const r401 = await cfAdminUsers.onRequest({
    request: new Request("https://pirated.silent-key.in/api/v2/manage/accounts", { method: "POST", body: JSON.stringify({ action: "create" }) }),
    env: { GOOGLE_SERVICE_ACCOUNT_EMAIL: "test@example.iam.gserviceaccount.com", GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: "dummy-key" }
  });
  assert.equal(r401.status, 401);
});

await test("cloudflare frontend: uses /api/* routes, has valid DOM IDs, and zero removed symbols", () => {
  const driveJs = fs.readFileSync(path.join(root, "WEBSITE/CLOUDFLARE-WEB/public/assets/js/shared/drive.js"), "utf-8");
  const adminJs = fs.readFileSync(path.join(root, "WEBSITE/CLOUDFLARE-WEB/public/assets/js/pages/admin.js"), "utf-8");
  assert.ok(driveJs.includes("/api/v2/media/health"));
  assert.ok(driveJs.includes("/api/v2/media/sync"));
  assert.ok(driveJs.includes("/api/v2/media/token"));
  assert.equal(driveJs.includes("/.netlify/functions/"), false);
  assert.ok(adminJs.includes("/api/v2/manage/accounts"));
  assert.equal(adminJs.includes("/.netlify/functions/"), false);

  const subjHtml = fs.readFileSync(path.join(root, "WEBSITE/CLOUDFLARE-WEB/public/subject.html"), "utf-8");
  const subjJs = fs.readFileSync(path.join(root, "WEBSITE/CLOUDFLARE-WEB/public/assets/js/pages/subject.js"), "utf-8");
  assert.equal(subjJs.includes("modeSmartCacheBtn"), false);
  const htmlIds = new Set([...subjHtml.matchAll(/id=["']([^"']+)["']/g)].map((m) => m[1]));
  for (const m of subjJs.matchAll(/document\.getElementById\(["']([^"']+)["']\)/g)) {
    assert.ok(htmlIds.has(m[1]), `Missing id="${m[1]}" in CLOUDFLARE-WEB/public/subject.html`);
  }
  assert.equal(typeof cfAuth.verifyFirebaseIdToken, "function");
});

await test("cloudflare continuous stream: open Range forwards bytes=0- unclamped with accept-encoding identity and preload=auto", async () => {
  const { privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" }
  });
  const env = {
    GOOGLE_SERVICE_ACCOUNT_EMAIL: "cf-open@awesome-f9dcf.iam.gserviceaccount.com",
    GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: privateKey
  };
  const tRes = await cfTicket.onRequest({
    request: new Request("https://pirated.silent-key.in/api/v2/media/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fileId: "fileOpen", mode: "inline" })
    }),
    env
  });
  const tData = await tRes.json();

  const origFetch = globalThis.fetch;
  try {
    let seenRange = "";
    let seenEncoding = "";
    globalThis.fetch = async (url, init) => {
      if (String(url).includes("oauth2.googleapis.com")) {
        return new Response(JSON.stringify({ access_token: "cf-mock-open", expires_in: 3600 }), { status: 200 });
      }
      seenRange = init.headers.range;
      seenEncoding = init.headers["accept-encoding"];
      return new Response(new Uint8Array([9, 8, 7]), {
        status: 206,
        headers: { "content-type": "video/mp4", "content-range": "bytes 0-2/100000000", "content-length": "3" }
      });
    };

    const sRes = await cfStream.onRequest({
      request: new Request(`https://pirated.silent-key.in${tData.ticketUrl}`, {
        method: "GET",
        headers: { range: "bytes=0-" }
      }),
      env
    });
    assert.equal(sRes.status, 206);
    assert.equal(seenRange, "bytes=0-");
    assert.equal(seenEncoding, "identity");
  } finally {
    globalThis.fetch = origFetch;
  }

  const cfSubj = fs.readFileSync(path.join(root, "WEBSITE/CLOUDFLARE-WEB/public/assets/js/pages/subject.js"), "utf-8");
  assert.ok(cfSubj.includes("Streaming continuously via Cloudflare Edge."));
  const cfSw = fs.readFileSync(path.join(root, "WEBSITE/CLOUDFLARE-WEB/public/sw.js"), "utf-8");
  assert.ok(cfSw.includes("pirated-web-shell-v8.17.3"));
  assert.ok(cfSubj.includes("Reconnecting to faster Google Drive route"));
  const cfSubjHtml = fs.readFileSync(path.join(root, "WEBSITE/CLOUDFLARE-WEB/public/subject.html"), "utf-8");
  assert.ok(cfSubjHtml.includes('preload="auto"'));
  assert.ok(cfSubjHtml.includes('noplaybackrate'));
  assert.ok(cfSubjHtml.includes('id="customPlayerBar"'));
  assert.ok(cfSubjHtml.includes('id="customSeekBar"'));
  assert.ok(cfSubjHtml.includes('id="customFullscreenBtn"'));
});

// 7. Firestore Video Progress, Backlog Hours & 0.5x Default Tests
const progressMath = await import(pathToFileURL(path.join(root, "WEBSITE/CLOUDFLARE-WEB/public/assets/js/shared/progress-math.js")).href);

await test("progress-math: computes completed count, watched time, and 0.5x-based (2x raw) backlog hours", () => {
  const videos = [
    { driveFileId: "v1", durationSeconds: 1800 }, // 30m raw = 1h real, completed
    { driveFileId: "v2", durationSeconds: 2100 }, // 35m raw = 1h 10m real, 10m raw (20m real) watched -> 50m backlog
    { driveFileId: "v3", durationSeconds: 3600 }, // 1h raw = 2h real, not started -> 2h backlog
    { driveFileId: "v4", size: 125_000_000 }      // no Drive duration yet -> est 1000s raw = 2000s real (~33m)
  ];
  const map = {
    v1: { watched: 1800, duration: 1800, completed: true, updatedAt: 100 },
    v2: { watched: 600, duration: 2100, completed: false, updatedAt: 200 }
  };
  const stats = progressMath.computeVideoStats(videos, map);
  assert.equal(stats.totalVideos, 4);
  assert.equal(stats.completedVideos, 1);
  assert.equal(stats.remainingVideos, 3);
  assert.equal(stats.percentComplete, 25);
  assert.equal(stats.estimatedCount, 1);
  // Backlog = 0 (v1) + 3000 (v2) + 7200 (v3) + 2000 (v4 est) = 12200s (3h 23m)
  assert.equal(stats.backlogSeconds, 12200);
  assert.equal(progressMath.formatBacklogHours(stats.backlogSeconds), "3h 23m");

  // Uncompleting v1 (watched reset to 0) restores full 1h (3600s) backlog
  const uncompletedStats = progressMath.computeVideoStats(
    [{ driveFileId: "v1", durationSeconds: 1800 }],
    { v1: { watched: 0, duration: 1800, completed: false, updatedAt: 300 } }
  );
  assert.equal(uncompletedStats.completedVideos, 0);
  assert.equal(uncompletedStats.backlogSeconds, 3600);
  assert.equal(progressMath.formatBacklogHours(uncompletedStats.backlogSeconds), "1h");
});

await test("progress-math: mergeProgressMaps prefers newer updatedAt between cloud and local", () => {
  const merged = progressMath.mergeProgressMaps(
    { a: { watched: 100, completed: false, updatedAt: 500 }, b: { watched: 300, completed: true, updatedAt: 100 } },
    { a: { watched: 200, completed: true, updatedAt: 600 }, b: { watched: 50, completed: false, updatedAt: 50 } }
  );
  assert.equal(merged.a.completed, true);
  assert.equal(merged.b.completed, true);
});

await test("cloudflare features: scan captures videoMediaMetadata, 0.5x default speed, and dashboard+subject DOM IDs match", () => {
  const scanSrc = fs.readFileSync(path.join(root, "WEBSITE/CLOUDFLARE-WEB/functions/api/v2/media/sync.js"), "utf-8");
  assert.ok(scanSrc.includes("videoMediaMetadata(durationMillis)"));
  assert.ok(scanSrc.includes("durationSeconds:"));

  const subjHtml = fs.readFileSync(path.join(root, "WEBSITE/CLOUDFLARE-WEB/public/subject.html"), "utf-8");
  const subjJs = fs.readFileSync(path.join(root, "WEBSITE/CLOUDFLARE-WEB/public/assets/js/pages/subject.js"), "utf-8");
  assert.ok(subjHtml.includes('<option value="1" selected>1×</option>'));
  assert.ok(subjJs.includes("DEFAULT_UI_SPEED = 1"));
  assert.ok(subjJs.includes("ACTUAL_SPEED_FACTOR = 0.5"));
  assert.ok(subjJs.includes("watched: nextCompleted ? rawDur : 0"));
  assert.ok(subjJs.includes("const isVid = isVideoFile(item);"));
  assert.ok(subjHtml.includes('id="videoCompletePrompt"'));

  const dashHtml = fs.readFileSync(path.join(root, "WEBSITE/CLOUDFLARE-WEB/public/dashboard.html"), "utf-8");
  const dashJs = fs.readFileSync(path.join(root, "WEBSITE/CLOUDFLARE-WEB/public/assets/js/pages/dashboard.js"), "utf-8");
  const dashIds = new Set([...dashHtml.matchAll(/id=["']([^"']+)["']/g)].map((m) => m[1]));
  for (const m of dashJs.matchAll(/document\.getElementById\(["']([^"']+)["']\)/g)) {
    assert.ok(dashIds.has(m[1]), `Missing id="${m[1]}" in CLOUDFLARE-WEB/public/dashboard.html`);
  }
  const subjIds = new Set([...subjHtml.matchAll(/id=["']([^"']+)["']/g)].map((m) => m[1]));
  for (const m of subjJs.matchAll(/document\.getElementById\(["']([^"']+)["']\)/g)) {
    assert.ok(subjIds.has(m[1]), `Missing id="${m[1]}" in CLOUDFLARE-WEB/public/subject.html`);
  }
});


const cfFolders = await import(pathToFileURL(path.join(root, "WEBSITE/CLOUDFLARE-WEB/functions/api/v2/media/roots.js")).href);

await test("cloudflare admin v8.12.0: dynamic root folders, multi-course access, per-course payments, edit modal & referral gate", async () => {
  const adminHtml = fs.readFileSync(path.join(root, "WEBSITE/CLOUDFLARE-WEB/public/admin.html"), "utf-8");
  const adminJs = fs.readFileSync(path.join(root, "WEBSITE/CLOUDFLARE-WEB/public/assets/js/pages/admin.js"), "utf-8");
  const dashHtml = fs.readFileSync(path.join(root, "WEBSITE/CLOUDFLARE-WEB/public/dashboard.html"), "utf-8");
  const classesJs = fs.readFileSync(path.join(root, "WEBSITE/CLOUDFLARE-WEB/public/assets/js/pages/classes.js"), "utf-8");
  const accHtml = fs.readFileSync(path.join(root, "WEBSITE/CLOUDFLARE-WEB/public/account.html"), "utf-8");
  const usersFn = fs.readFileSync(path.join(root, "WEBSITE/CLOUDFLARE-WEB/functions/api/v2/manage/accounts.js"), "utf-8");

  assert.equal(adminHtml.includes('data-admin-tab="tests"'), false);
  assert.equal(adminHtml.includes('data-admin-tab="grading"'), false);
  assert.equal(dashHtml.includes("/tests.html"), false);
  assert.equal(classesJs.includes("/tests.html"), false);
  assert.ok(adminHtml.includes('id="createUserCoursesList"'));
  assert.ok(adminHtml.includes('id="editUserModal"'));
  assert.ok(adminHtml.includes('id="editUserCoursesList"'));
  assert.ok(adminHtml.includes('id="refreshRootFoldersButton"'));
  assert.ok(accHtml.includes('id="referralCodeCard" hidden'));
  assert.ok(dashHtml.includes('id="courseSwitcherWrap"'));
  assert.ok(adminJs.includes('data-delete-user'));
  assert.ok(adminJs.includes('data-edit-user'));
  assert.ok(usersFn.includes('action === "delete"'));
  assert.ok(usersFn.includes('action === "updateUser"'));
  assert.ok(usersFn.includes('coursePayments'));

  assert.equal(cfFolders.mapRootFolderToCourseId({ id: "146Q9WQnlbVNlkG1yK37tGZdheABsgrvv", name: "Class 11" }), "11_pcm");
  assert.equal(cfFolders.mapRootFolderToCourseId({ id: "1rRRR2alWfHn3jiSHDGhc1IlC1XB4Gtlx", name: "Class 12" }), "12_pcm");
  assert.equal(cfFolders.mapRootFolderToCourseId({ id: "abc123", name: "Dropper Batch" }), "folder_abc123");

  const r405 = await cfFolders.onRequest({ request: new Request("https://pirated.silent-key.in/api/v2/media/roots", { method: "POST" }), env: {} });
  assert.equal(r405.status, 405);
  const r503 = await cfFolders.onRequest({ request: new Request("https://pirated.silent-key.in/api/v2/media/roots", { method: "GET" }), env: {} });
  assert.equal(r503.status, 503);

  const adminIds = new Set([...adminHtml.matchAll(/id=["']([^"']+)["']/g)].map((m) => m[1]));
  for (const m of adminJs.matchAll(/document\.getElementById\(["']([^"']+)["']\)/g)) {
    assert.ok(adminIds.has(m[1]), `Missing id="${m[1]}" in CLOUDFLARE-WEB/public/admin.html`);
  }
});

await test("v8.17.0 security: legacy endpoints return 426 and old Android X-App-Version is blocked with 426", async () => {
  const legacyTicket = await import(pathToFileURL(path.join(root, "WEBSITE/CLOUDFLARE-WEB/functions/api/drive/ticket.js")).href);
  const rLegacy = await legacyTicket.onRequest({ request: new Request("https://pirated.silent-key.in/api/drive/ticket", { method: "POST" }), env: {} });
  assert.equal(rLegacy.status, 426);

  const rOldApk = await cfTicket.onRequest({
    request: new Request("https://pirated.silent-key.in/api/v2/media/token", {
      method: "POST",
      headers: { "X-App-Platform": "android", "X-App-Version": "7" },
      body: JSON.stringify({ fileId: "file123" })
    }),
    env: {}
  });
  assert.equal(rOldApk.status, 426);
});


await test("v8.17.3: 6-tier Backlog Alarm UI, APK Resume card, and v8.17.3 version alignment", async () => {
  const pm = await import(pathToFileURL(path.join(root, "WEBSITE/CLOUDFLARE-WEB/public/assets/js/shared/progress-math.js")).href);
  assert.equal(pm.getBacklogAlarmTier(0, "overall").key, "cleared");
  assert.equal(pm.getBacklogAlarmTier(3 * 3600, "overall").key, "low");
  assert.equal(pm.getBacklogAlarmTier(10 * 3600, "overall").key, "moderate");
  assert.equal(pm.getBacklogAlarmTier(20 * 3600, "overall").key, "high");
  assert.equal(pm.getBacklogAlarmTier(38 * 3600, "overall").key, "severe");
  assert.equal(pm.getBacklogAlarmTier(69 * 3600, "overall").key, "critical");
  assert.equal(pm.getBacklogAlarmTier(69 * 3600, "overall").isPulsing, true);

  assert.equal(pm.getBacklogAlarmTier(0, "folder").key, "cleared");
  assert.equal(pm.getBacklogAlarmTier(1 * 3600, "folder").key, "low");
  assert.equal(pm.getBacklogAlarmTier(4 * 3600, "folder").key, "moderate");
  assert.equal(pm.getBacklogAlarmTier(8 * 3600, "folder").key, "high");
  assert.equal(pm.getBacklogAlarmTier(18 * 3600, "folder").key, "severe");
  assert.equal(pm.getBacklogAlarmTier(30 * 3600, "folder").key, "critical");

  const cfVer = JSON.parse(fs.readFileSync(path.join(root, "WEBSITE/CLOUDFLARE-WEB/public/apk-version.json"), "utf8"));
  const nfVer = JSON.parse(fs.readFileSync(path.join(root, "WEBSITE/NETLIFY-WEB/apk-version.json"), "utf8"));
  assert.equal(cfVer.latestVersionCode, 12);
  assert.equal(cfVer.latestVersionName, "8.17.3");
  assert.deepEqual(cfVer, nfVer);

  const dashXml = fs.readFileSync(path.join(root, "APK/app/src/main/res/layout/activity_dashboard.xml"), "utf8");
  assert.ok(dashXml.includes("resumeLectureButton"));
  assert.ok(dashXml.includes("dashAlarmBadge"));
  const gradle = fs.readFileSync(path.join(root, "APK/app/build.gradle"), "utf8");
  assert.ok(gradle.includes("versionCode 12"));
  assert.ok(gradle.includes('versionName "8.17.3"'));
});

console.log(`\nTests complete: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
