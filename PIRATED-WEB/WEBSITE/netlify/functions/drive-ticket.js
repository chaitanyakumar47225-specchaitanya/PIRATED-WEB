export async function handler(event) {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: JSON.stringify({ error: "Method not allowed" }) };
  }

  let body = {};
  try {
    body = JSON.parse(event.body || "{}");
  } catch {
    return { statusCode: 400, body: JSON.stringify({ error: "Invalid JSON body" }) };
  }

  const { fileId, mode = "inline" } = body;
  if (!fileId) {
    return { statusCode: 400, body: JSON.stringify({ error: "fileId required" }) };
  }

  const ticketUrl = mode === "download"
    ? `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`
    : `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/preview`;

  return {
    statusCode: 200,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ok: true,
      url: ticketUrl,
      ticketUrl: ticketUrl,
      fileId,
      expiresAt: Date.now() + 3600 * 1000
    })
  };
}
