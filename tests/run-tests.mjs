import assert from "node:assert/strict";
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

// 1. Unit tests for WEBSITE/assets/js/shared/utils.js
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

// 2. Unit tests for WEBSITE/assets/js/shared/video.js
const video = await import(pathToFileURL(path.join(root, "WEBSITE/assets/js/shared/video.js")).href);

await test("video: clampVideoPlaybackRate supports 0.5x to 2x", () => {
  assert.equal(video.clampVideoPlaybackRate(2), 2);
  assert.equal(video.clampVideoPlaybackRate(5), 1.5 <= 2 ? 2 : 1.5);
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

// 3. Serverless Function Handler Tests
const driveHealth = await import(pathToFileURL(path.join(root, "netlify/functions/drive-health.js")).href);
const driveScan = await import(pathToFileURL(path.join(root, "netlify/functions/drive-scan.js")).href);
const driveTicket = await import(pathToFileURL(path.join(root, "netlify/functions/drive-ticket.js")).href);

await test("drive-health: rejects non-GET with 405", async () => {
  const res = await driveHealth.handler({ httpMethod: "POST" });
  assert.equal(res.statusCode, 405);
});

await test("drive-health: returns 503 when env vars missing and 200 when configured", async () => {
  const prevEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const prevKey = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;
  delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  delete process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;
  const res503 = await driveHealth.handler({ httpMethod: "GET" });
  assert.equal(res503.statusCode, 503);

  process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = "test@example.iam.gserviceaccount.com";
  process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY = "dummy";
  const res200 = await driveHealth.handler({ httpMethod: "GET" });
  assert.equal(res200.statusCode, 200);
  const body = JSON.parse(res200.body);
  assert.equal(body.ok, true);

  if (prevEmail !== undefined) process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = prevEmail;
  else delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  if (prevKey !== undefined) process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY = prevKey;
  else delete process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;
});

await test("drive-scan: rejects GET with 405 and missing course with 400", async () => {
  assert.equal((await driveScan.handler({ httpMethod: "GET" })).statusCode, 405);
  process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = "test@example.iam.gserviceaccount.com";
  process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY = "dummy";
  const res400 = await driveScan.handler({ httpMethod: "POST", body: JSON.stringify({}) });
  assert.equal(res400.statusCode, 400);
  delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  delete process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;
});

await test("drive-ticket: validates fileId and returns preview/download URLs", async () => {
  assert.equal((await driveTicket.handler({ httpMethod: "GET" })).statusCode, 405);
  assert.equal((await driveTicket.handler({ httpMethod: "POST", body: "{}" })).statusCode, 400);
  const res = await driveTicket.handler({
    httpMethod: "POST",
    body: JSON.stringify({ fileId: "abc123", mode: "inline" })
  });
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.ok, true);
  assert.ok(body.previewUrl.includes("abc123"));
  assert.ok(body.downloadUrl.includes("abc123"));
});

// 4. Security & Configuration Integrity Checks
await test("security: no admin-setup or raw service-account JSONs in repo", () => {
  const forbidden = ["WEBSITE/admin-setup.html", "WEBSITE/assets/js/pages/admin-setup.js", "scripts/bootstrap-admin.mjs"];
  for (const rel of forbidden) {
    assert.equal(fs.existsSync(path.join(root, rel)), false, `Forbidden file exists: ${rel}`);
  }
});

await test("headers: CSP allows inline styles, Drive iframes, and googleapis media", () => {
  const headers = fs.readFileSync(path.join(root, "WEBSITE/_headers"), "utf-8");
  assert.ok(headers.includes("style-src 'self' 'unsafe-inline'"));
  assert.ok(headers.includes("https://drive.google.com"));
  assert.ok(headers.includes("https://*.googleapis.com"));
});

console.log(`\nTests complete: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);

// 5. drive-stream & 3MB chunk tests
const driveStream = await import(pathToFileURL(path.join(root, "netlify/functions/drive-stream.js")).href);
const videoCache = await import(pathToFileURL(path.join(root, "WEBSITE/assets/js/shared/video-cache.js")).href);

await test("video-cache: piece size is 3 MB (under Netlify 6 MB limit)", () => {
  assert.equal(videoCache.VIDEO_CACHE_PIECE_BYTES, 3 * 1024 * 1024);
});

await test("drive-stream: rejects POST (405), missing fileId (400), and bad signature (403)", async () => {
  process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = "test@example.iam.gserviceaccount.com";
  process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY = "test-secret";

  assert.equal((await driveStream.handler({ httpMethod: "POST" })).statusCode, 405);
  assert.equal((await driveStream.handler({ httpMethod: "GET", queryStringParameters: {} })).statusCode, 400);
  assert.equal((await driveStream.handler({
    httpMethod: "GET",
    queryStringParameters: { fileId: "abc", exp: String(Date.now() + 60000), sig: "bad" }
  })).statusCode, 403);

  delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  delete process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;
});

// 6. HTML <-> JS DOM ID integrity & cache-bust checks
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

await test("sw: uses networkFirst for JS/CSS and cache-busted v8.2.0 assets", () => {
  const sw = fs.readFileSync(path.join(root, "WEBSITE/sw.js"), "utf-8");
  assert.ok(sw.includes("pirated-web-shell-v8.2.0"));
  assert.ok(sw.includes('if (["style", "script"].includes(destination)) {\n    event.respondWith(networkFirstPage(event.request));'));
  const subjHtml = fs.readFileSync(path.join(root, "WEBSITE/subject.html"), "utf-8");
  assert.ok(subjHtml.includes("subject.js?v=8.2.0"));
});
