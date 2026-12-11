const DB_NAME = "pirated-web-video-cache-v1";
const DB_VERSION = 1;
const DEFAULT_PIECE_BYTES = 4 * 1024 * 1024;
const PREFETCH_CONCURRENCY = 3;
const STALE_MS = 24 * 60 * 60 * 1000;
const TICKET_REFRESH_MARGIN_MS = 30 * 1000;
const VIRTUAL_PREFIX = "/__pw_video__/";
const activePrefetches = new Map();
let dbPromise = null;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("sessions")) {
        const sessions = db.createObjectStore("sessions", { keyPath: "cacheKey" });
        sessions.createIndex("ownerKey", "ownerKey", { unique: false });
      }
      if (!db.objectStoreNames.contains("pieces")) {
        const pieces = db.createObjectStore("pieces", { keyPath: ["cacheKey", "start"] });
        pieces.createIndex("cacheKey", "cacheKey", { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Video cache database could not be opened."));
  });
  return dbPromise;
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Video cache database request failed."));
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("Video cache transaction failed."));
    transaction.onabort = () => reject(transaction.error || new Error("Video cache transaction was aborted."));
  });
}

async function getSession(cacheKey) {
  const db = await openDb();
  const tx = db.transaction("sessions", "readonly");
  return requestResult(tx.objectStore("sessions").get(cacheKey));
}

async function putSession(session) {
  const db = await openDb();
  const tx = db.transaction("sessions", "readwrite");
  tx.objectStore("sessions").put(session);
  await transactionDone(tx);
}

async function getPiece(cacheKey, start) {
  const db = await openDb();
  const tx = db.transaction("pieces", "readonly");
  return requestResult(tx.objectStore("pieces").get([cacheKey, start]));
}

async function putPiece(piece) {
  const db = await openDb();
  const tx = db.transaction("pieces", "readwrite");
  tx.objectStore("pieces").put(piece);
  await transactionDone(tx);
}

async function pieceKeys(cacheKey) {
  const db = await openDb();
  const tx = db.transaction("pieces", "readonly");
  return requestResult(tx.objectStore("pieces").index("cacheKey").getAllKeys(IDBKeyRange.only(cacheKey)));
}

async function deleteRange(cacheKey, start, end) {
  const keys = await pieceKeys(cacheKey);
  if (!keys.length) return 0;
  const db = await openDb();
  const tx = db.transaction("pieces", "readwrite");
  const store = tx.objectStore("pieces");
  let deleted = 0;
  for (const key of keys) {
    const pieceStart = Number(key?.[1]);
    if (Number.isFinite(pieceStart) && pieceStart >= start && pieceStart <= end) {
      store.delete(key);
      deleted += 1;
    }
  }
  await transactionDone(tx);
  return deleted;
}

async function clearSession(cacheKey) {
  const keys = await pieceKeys(cacheKey);
  const db = await openDb();
  const tx = db.transaction(["pieces", "sessions"], "readwrite");
  const pieces = tx.objectStore("pieces");
  for (const key of keys) pieces.delete(key);
  tx.objectStore("sessions").delete(cacheKey);
  await transactionDone(tx);
}

async function clearAll() {
  const db = await openDb();
  const tx = db.transaction(["pieces", "sessions"], "readwrite");
  tx.objectStore("pieces").clear();
  tx.objectStore("sessions").clear();
  await transactionDone(tx);
}

async function cleanupStale(ownerKey, fileId, currentCacheKey) {
  const db = await openDb();
  const tx = db.transaction("sessions", "readonly");
  const sessions = await requestResult(tx.objectStore("sessions").getAll());
  const now = Date.now();
  for (const session of sessions) {
    const stale = now - Number(session.updatedAt || 0) > STALE_MS;
    const replaced = session.ownerKey === ownerKey && session.fileId === fileId && session.cacheKey !== currentCacheKey;
    if (stale || replaced) await clearSession(session.cacheKey);
  }
}

function rangeLength(range) {
  return range && range.end >= range.start ? range.end - range.start + 1 : 0;
}

function splitRange(start, end, pieceBytes) {
  const result = [];
  const chunk = Math.max(64 * 1024, Number(pieceBytes || DEFAULT_PIECE_BYTES));
  let cursor = start;
  while (cursor <= end) {
    const pieceEnd = Math.min(end, cursor + chunk - 1);
    result.push({ start: cursor, end: pieceEnd });
    cursor = pieceEnd + 1;
  }
  return result;
}

function parseRangeHeader(value, size) {
  const text = String(value || "").trim();
  if (!text) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(text);
  if (!match || (!match[1] && !match[2])) return { invalid: true };
  let start;
  let end;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isFinite(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, size - Math.floor(suffix));
    end = size - 1;
  } else {
    start = Math.floor(Number(match[1]));
    if (!Number.isFinite(start) || start < 0) return { invalid: true };
    if (start >= size) return { unsatisfiable: true };
    end = match[2] ? Math.floor(Number(match[2])) : size - 1;
    if (!Number.isFinite(end) || end < start) return { invalid: true };
    end = Math.min(end, size - 1);
  }
  return { start, end };
}

function stageForPosition(session, position) {
  const plan = session.plan;
  for (const range of [plan.first40, plan.next40, plan.last20]) {
    if (position >= range.start && position <= range.end) return range;
  }
  return { start: 0, end: session.size - 1 };
}

function pieceForPosition(session, position) {
  const stage = stageForPosition(session, position);
  const pieceBytes = Math.max(64 * 1024, Number(session.pieceBytes || DEFAULT_PIECE_BYTES));
  const offset = position - stage.start;
  const pieceStart = stage.start + Math.floor(offset / pieceBytes) * pieceBytes;
  return { start: pieceStart, end: Math.min(stage.end, pieceStart + pieceBytes - 1) };
}

async function askClientForTicket(session, preferredClientId = "") {
  const clients = [];
  if (preferredClientId) {
    const preferred = await self.clients.get(preferredClientId).catch(() => null);
    if (preferred) clients.push(preferred);
  }
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  for (const client of windows) if (!clients.some((entry) => entry.id === client.id)) clients.push(client);

  for (const client of clients) {
    try {
      const ticket = await new Promise((resolve, reject) => {
        const channel = new MessageChannel();
        const timer = setTimeout(() => reject(new Error("Ticket refresh timed out.")), 10000);
        channel.port1.onmessage = (event) => {
          clearTimeout(timer);
          const data = event.data || {};
          if (data.ok === false) reject(new Error(data.error || "Ticket refresh failed."));
          else resolve(data);
        };
        client.postMessage({ type: "PW_VIDEO_NEED_TICKET", cacheKey: session.cacheKey }, [channel.port2]);
      });
      if (ticket?.ticketUrl) {
        const updated = {
          ...session,
          ticketUrl: ticket.ticketUrl,
          ticketExpiresAt: Date.now() + Math.max(60, Number(ticket.expiresIn || 300)) * 1000,
          updatedAt: Date.now()
        };
        await putSession(updated);
        return updated;
      }
    } catch {
      // Try another controlled window if one exists.
    }
  }
  throw new Error("The secure video session expired and could not be refreshed.");
}

async function ensureFreshSession(session, preferredClientId = "") {
  if (Number(session.ticketExpiresAt || 0) - Date.now() > TICKET_REFRESH_MARGIN_MS) return session;
  return askClientForTicket(session, preferredClientId);
}

function parseContentRange(value) {
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(String(value || "").trim());
  if (!match) return null;
  return { start: Number(match[1]), end: Number(match[2]), size: match[3] === "*" ? null : Number(match[3]) };
}

async function fetchDriveRange(session, start, end, { signal, preferredClientId = "", retry = true } = {}) {
  const reqEnd = Math.min(end, start + DEFAULT_PIECE_BYTES - 1);
  let current = await ensureFreshSession(session, preferredClientId);
  const request = () => fetch(current.ticketUrl, {
    method: "GET",
    headers: { Range: `bytes=${start}-${reqEnd}` },
    cache: "no-store",
    credentials: "same-origin",
    signal
  });
  let response = await request();
  if ((response.status === 401 || response.status === 403) && retry) {
    current = await askClientForTicket(current, preferredClientId);
    response = await fetch(current.ticketUrl, {
      method: "GET",
      headers: { Range: `bytes=${start}-${reqEnd}` },
      cache: "no-store",
      credentials: "same-origin",
      signal
    });
  }
  if (response.status !== 206) throw new Error(`Secure Drive range request failed (${response.status}).`);
  const contentRange = parseContentRange(response.headers.get("content-range"));
  if (!contentRange || contentRange.start !== start || contentRange.end < start || contentRange.end > reqEnd) {
    throw new Error("Secure Drive returned an unexpected byte range.");
  }
  const data = await response.arrayBuffer();
  const expectedLen = contentRange.end - contentRange.start + 1;
  if (data.byteLength !== expectedLen) throw new Error("Secure Drive returned an incomplete byte range.");
  return { data, session: current };
}

async function prefetchRange(session, start, end, requestId, port, preferredClientId = "") {
  const controller = new AbortController();
  activePrefetches.set(requestId, controller);
  const pieces = splitRange(start, end, Math.min(Number(session.pieceBytes) || DEFAULT_PIECE_BYTES, DEFAULT_PIECE_BYTES));
  const totalBytes = end - start + 1;
  let completedBytes = 0;
  let current = session;
  let nextIndex = 0;

  async function processPiece(target) {
    if (controller.signal.aborted) throw new DOMException("Video caching cancelled.", "AbortError");
    const existing = await getPiece(session.cacheKey, target.start);
    const targetBytes = target.end - target.start + 1;
    const existingBytes = existing && existing.end >= target.start
      ? Math.min(targetBytes, existing.end - target.start + 1, Number(existing.data?.byteLength || 0))
      : 0;

    if (existingBytes > 0) {
      completedBytes += existingBytes;
      port?.postMessage({
        type: "progress",
        requestId,
        cacheKey: session.cacheKey,
        completedBytes,
        totalBytes,
        start,
        end,
        percent: totalBytes ? completedBytes / totalBytes : 1
      });
    }

    if (existingBytes < targetBytes) {
      const missingStart = target.start + existingBytes;
      const result = await fetchDriveRange(current, missingStart, target.end, {
        signal: controller.signal,
        preferredClientId
      });
      current = result.session;
      let data = result.data;
      if (existingBytes > 0) {
        const combined = new Uint8Array(targetBytes);
        combined.set(new Uint8Array(existing.data, 0, existingBytes), 0);
        combined.set(new Uint8Array(result.data), existingBytes);
        data = combined.buffer;
      }
      await putPiece({
        cacheKey: session.cacheKey,
        start: target.start,
        end: target.end,
        data,
        createdAt: Date.now()
      });
      completedBytes += targetBytes - existingBytes;
      port?.postMessage({
        type: "progress",
        requestId,
        cacheKey: session.cacheKey,
        completedBytes,
        totalBytes,
        start,
        end,
        percent: totalBytes ? completedBytes / totalBytes : 1
      });
    }
  }

  async function worker() {
    while (nextIndex < pieces.length) {
      if (controller.signal.aborted) throw new DOMException("Video caching cancelled.", "AbortError");
      const target = pieces[nextIndex++];
      await processPiece(target);
    }
  }

  try {
    const workerCount = Math.min(PREFETCH_CONCURRENCY, Math.max(1, pieces.length));
    await Promise.all(Array.from({ length: workerCount }, () => worker())).catch((err) => {
      controller.abort();
      throw err;
    });
    const updated = { ...current, updatedAt: Date.now() };
    await putSession(updated);
    port?.postMessage({ ok: true, requestId, completedBytes, totalBytes });
  } catch (error) {
    port?.postMessage({
      ok: false,
      requestId,
      error: error?.name === "AbortError" ? "Video caching was cancelled." : (error.message || "Video caching failed.")
    });
  } finally {
    activePrefetches.delete(requestId);
  }
}

async function getCachedOrLivePiece(session, target, preferredClientId = "") {
  const existing = await getPiece(session.cacheKey, target.start);
  if (existing && existing.end >= target.end && existing.data?.byteLength >= target.end - target.start + 1) {
    return { data: existing.data.slice(0, target.end - target.start + 1), session };
  }
  return fetchDriveRange(session, target.start, target.end, { preferredClientId });
}

function streamVideoRange(session, start, end, preferredClientId = "") {
  let cursor = start;
  let currentSession = session;
  let cancelled = false;
  return new ReadableStream({
    async pull(controller) {
      if (cancelled) return;
      if (cursor > end) {
        controller.close();
        return;
      }
      try {
        const target = pieceForPosition(currentSession, cursor);
        const result = await getCachedOrLivePiece(currentSession, target, preferredClientId);
        currentSession = result.session;
        const from = cursor - target.start;
        const through = Math.min(target.end, end) - target.start + 1;
        const slice = new Uint8Array(result.data, from, through - from);
        cursor += slice.byteLength;
        controller.enqueue(slice);
        if (cursor > end) controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
    cancel() {
      cancelled = true;
    }
  });
}

async function handleVirtualVideo(request, cacheKey, clientId) {
  const session = await getSession(cacheKey);
  if (!session) return new Response("Video cache session not found.", { status: 404 });
  const size = Number(session.size || 0);
  if (!size) return new Response("Video size unavailable.", { status: 500 });

  const baseHeaders = {
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store, max-age=0",
    "Content-Type": session.mimeType || "video/mp4",
    "X-Content-Type-Options": "nosniff"
  };

  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers: { ...baseHeaders, "Content-Length": String(size) } });
  }

  let range = parseRangeHeader(request.headers.get("range"), size);
  if (range?.invalid || range?.unsatisfiable) {
    return new Response(null, { status: 416, headers: { ...baseHeaders, "Content-Range": `bytes */${size}` } });
  }
  if (!range) range = { start: 0, end: Math.min(size - 1, DEFAULT_PIECE_BYTES - 1) };

  const headers = {
    ...baseHeaders,
    "Content-Length": String(range.end - range.start + 1),
    "Content-Range": `bytes ${range.start}-${range.end}/${size}`
  };
  return new Response(streamVideoRange(session, range.start, range.end, clientId), { status: 206, headers });
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(VIRTUAL_PREFIX)) return;
  const cacheKey = url.pathname.slice(VIRTUAL_PREFIX.length).split("/")[0];
  if (!/^[a-f0-9]{64}$/i.test(cacheKey)) {
    event.respondWith(new Response("Invalid video cache key.", { status: 400 }));
    return;
  }
  event.respondWith(handleVirtualVideo(event.request, cacheKey, event.clientId).catch((error) => {
    return new Response(error.message || "Video cache playback failed.", { status: 502 });
  }));
});

self.addEventListener("message", (event) => {
  const data = event.data || {};
  const port = event.ports?.[0];
  const reply = (payload) => port?.postMessage(payload);

  if (data.type === "PW_VIDEO_CANCEL") {
    activePrefetches.get(String(data.requestId || ""))?.abort();
    return;
  }

  if (data.type === "PW_VIDEO_INIT") {
    event.waitUntil((async () => {
      try {
        const now = Date.now();
        const session = {
          cacheKey: String(data.cacheKey || ""),
          ownerKey: String(data.ownerKey || ""),
          fileId: String(data.fileId || ""),
          size: Math.max(0, Math.floor(Number(data.size) || 0)),
          mimeType: String(data.mimeType || "video/mp4"),
          modifiedTime: data.modifiedTime || null,
          ticketUrl: String(data.ticketUrl || ""),
          ticketExpiresAt: now + Math.max(60, Number(data.expiresIn || 300)) * 1000,
          pieceBytes: Math.max(64 * 1024, Number(data.pieceBytes || DEFAULT_PIECE_BYTES)),
          plan: data.plan,
          createdAt: now,
          updatedAt: now
        };
        if (!/^[a-f0-9]{64}$/i.test(session.cacheKey) || !session.ownerKey || !session.fileId || !session.size || !session.ticketUrl) {
          throw new Error("Video cache session is incomplete.");
        }
        const previous = await getSession(session.cacheKey);
        await putSession({
          ...session,
          createdAt: previous?.createdAt || now
        });
        await cleanupStale(session.ownerKey, session.fileId, session.cacheKey);
        reply({ ok: true });
      } catch (error) {
        reply({ ok: false, error: error.message || "Video cache could not be initialized." });
      }
    })());
    return;
  }

  if (data.type === "PW_VIDEO_PREFETCH") {
    event.waitUntil((async () => {
      try {
        const session = await getSession(String(data.cacheKey || ""));
        if (!session) throw new Error("Video cache session was not found.");
        const start = Math.max(0, Math.floor(Number(data.start) || 0));
        const end = Math.min(session.size - 1, Math.floor(Number(data.end)));
        if (!Number.isFinite(end) || end < start) throw new Error("Invalid video cache range.");
        await prefetchRange(session, start, end, String(data.requestId || ""), port, event.source?.id || "");
      } catch (error) {
        reply({ ok: false, error: error.message || "Video prefetch failed." });
      }
    })());
    return;
  }

  if (data.type === "PW_VIDEO_DELETE_RANGE") {
    event.waitUntil((async () => {
      try {
        const start = Math.max(0, Math.floor(Number(data.start) || 0));
        const end = Math.max(start, Math.floor(Number(data.end) || start));
        const deleted = await deleteRange(String(data.cacheKey || ""), start, end);
        reply({ ok: true, deleted });
      } catch (error) {
        reply({ ok: false, error: error.message || "Old video cache could not be released." });
      }
    })());
    return;
  }

  if (data.type === "PW_VIDEO_CLEAR_SESSION") {
    event.waitUntil(clearSession(String(data.cacheKey || "")).then(
      () => reply({ ok: true }),
      (error) => reply({ ok: false, error: error.message || "Video cache session could not be cleared." })
    ));
    return;
  }

  if (data.type === "PW_VIDEO_CLEAR_ALL") {
    for (const controller of activePrefetches.values()) controller.abort();
    activePrefetches.clear();
    event.waitUntil(clearAll().then(
      () => reply({ ok: true }),
      (error) => reply({ ok: false, error: error.message || "Private video cache could not be cleared." })
    ));
  }
});
