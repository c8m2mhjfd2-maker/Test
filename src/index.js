import { SCHEMA_STATEMENTS } from "./schema.js";

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };

function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), { status, headers: JSON_HEADERS });
}

function apiError(message, status = 400) {
  return json({ error: message }, status);
}

const ROUTES = {
  "GET /": "Statische Startseite aus public/",
  "GET /api": "Diese Übersicht",
  "GET /api/health": "Status von D1 (DB) und R2 (FILES)",
  "GET /api/messages?limit=50": "Nachrichten aus D1 lesen",
  'POST /api/messages': 'Nachricht in D1 anlegen, Body: { "name": "...", "text": "..." }',
  "GET /api/files?prefix=&limit=": "Objekte in R2 auflisten",
  "PUT /api/files/<key>": "Objekt in R2 speichern (Body = Dateiinhalt)",
  "GET /api/files/<key>": "Objekt aus R2 laden",
  "DELETE /api/files/<key>": "Objekt aus R2 löschen",
};

let schemaReady;

// Legt Tabelle und Index einmal pro Isolate an (CREATE ... IF NOT EXISTS).
async function ensureSchema(env) {
  if (!schemaReady) {
    schemaReady = env.DB.batch(SCHEMA_STATEMENTS.map((statement) => env.DB.prepare(statement))).catch(
      (error) => {
        schemaReady = undefined;
        throw error;
      }
    );
  }
  return schemaReady;
}

async function handleMessages(request, env, url) {
  await ensureSchema(env);

  if (request.method === "GET") {
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 50, 1), 200);
    const { results } = await env.DB.prepare(
      "SELECT id, name, text, created_at FROM messages ORDER BY id DESC LIMIT ?"
    )
      .bind(limit)
      .all();
    return json({ messages: results });
  }

  if (request.method !== "POST") return apiError("Methode nicht erlaubt.", 405);

  let body;
  try {
    body = await request.json();
  } catch {
    return apiError("Ungültiges JSON im Request-Body.");
  }

  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (!name || !text) return apiError('Felder "name" und "text" sind erforderlich.');
  if (name.length > 80) return apiError("Name darf höchstens 80 Zeichen enthalten.");
  if (text.length > 2000) return apiError("Text darf höchstens 2000 Zeichen enthalten.");

  const message = await env.DB.prepare(
    "INSERT INTO messages (name, text) VALUES (?, ?) RETURNING id, name, text, created_at"
  )
    .bind(name, text)
    .first();

  return json({ message }, 201);
}

async function handleFileList(request, env, url) {
  if (request.method !== "GET") return apiError("Methode nicht erlaubt.", 405);

  const prefix = url.searchParams.get("prefix") ?? "";
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 50, 1), 1000);
  const listed = await env.FILES.list({ prefix, limit });

  return json({
    objects: listed.objects.map((object) => ({
      key: object.key,
      size: object.size,
      uploaded: object.uploaded,
    })),
    truncated: listed.truncated,
  });
}

async function handleFile(request, env, pathname) {
  const key = decodeURIComponent(pathname.slice("/api/files/".length));
  if (!key) return apiError("Dateiname fehlt.");

  if (request.method === "GET") {
    const object = await env.FILES.get(key);
    if (!object) return apiError(`Objekt "${key}" nicht gefunden.`, 404);

    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set("etag", object.httpEtag);
    return new Response(object.body, { headers });
  }

  if (request.method === "PUT") {
    const object = await env.FILES.put(key, request.body, {
      httpMetadata: {
        contentType: request.headers.get("content-type") ?? "application/octet-stream",
      },
    });
    return json({ key: object.key, size: object.size, etag: object.httpEtag }, 201);
  }

  if (request.method === "DELETE") {
    await env.FILES.delete(key);
    return new Response(null, { status: 204 });
  }

  return apiError("Methode nicht erlaubt.", 405);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    const { method } = request;

    if (!env.DB || !env.FILES) {
      return apiError("Bindings DB (D1) und FILES (R2) sind nicht konfiguriert.", 500);
    }

    try {
      if (method === "GET" && pathname === "/api") {
        return json({ name: "schach-arena", routes: ROUTES });
      }

      if (method === "GET" && pathname === "/api/health") {
        const db = await env.DB.prepare("SELECT 1 AS ok").first();
        const files = await env.FILES.list({ limit: 1 });
        return json({ ok: true, d1: db?.ok === 1, r2: Array.isArray(files.objects) });
      }

      if (pathname === "/api/messages") return handleMessages(request, env, url);
      if (pathname === "/api/files") return handleFileList(request, env, url);
      if (pathname.startsWith("/api/files/")) return handleFile(request, env, pathname);

      return apiError("Nicht gefunden.", 404);
    } catch (error) {
      console.error(error);
      return apiError(error instanceof Error ? error.message : "Unbekannter Fehler.", 500);
    }
  },
};
