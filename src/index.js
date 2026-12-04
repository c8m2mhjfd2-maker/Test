import { SCHEMA_STATEMENTS } from "./schema.js";

// Architektur 768 → 128 → 64 → 1, daher genau 106.753 Float32-Werte.
const MODEL_BYTES = 16 + 106753 * 4;
const MODEL_MAGIC = 0x43484149; // "CHAI"
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function apiError(message, status = 400) {
  return json({ error: message }, status);
}

let schemaReady;

async function ensureSchema(env) {
  if (!schemaReady) {
    schemaReady = env.DB.batch(SCHEMA_STATEMENTS.map((statement) => env.DB.prepare(statement))).catch((error) => {
      schemaReady = undefined;
      throw error;
    });
  }
  await schemaReady;
}

async function stats(env) {
  await ensureSchema(env);
  const model = await env.DB.prepare("SELECT * FROM shared_model WHERE id = 1").first();
  const since = Date.now() - 150_000;
  const online = await env.DB.prepare("SELECT COUNT(*) AS n FROM devices WHERE last_seen >= ?").bind(since).first();
  const contributors = await env.DB.prepare("SELECT COUNT(*) AS n FROM devices").first();
  return {
    version: model?.version ?? 0,
    steps: model?.steps ?? 0,
    samples: model?.samples ?? 0,
    updatedAt: model?.updated_at ?? null,
    updatedBy: model?.updated_by ?? null,
    devicesOnline: online?.n ?? 0,
    contributors: contributors?.n ?? 0,
  };
}

async function handleHeartbeat(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return apiError("Ungültiges JSON");
  }
  const deviceId = typeof body?.deviceId === "string" ? body.deviceId.slice(0, 80) : "";
  if (!deviceId) return apiError("deviceId fehlt");
  const now = Date.now();
  await ensureSchema(env);
  await env.DB.prepare(
    `INSERT INTO devices (id, last_seen, boards, steps) VALUES (?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET last_seen = excluded.last_seen, boards = excluded.boards,
       steps = MAX(devices.steps, excluded.steps)`,
  )
    .bind(deviceId, now, Math.max(0, Number(body.boards) || 0), Math.max(0, Number(body.steps) || 0))
    .run();
  await env.DB.prepare("DELETE FROM devices WHERE last_seen < ?").bind(now - 7 * 24 * 3600 * 1000).run();
  return json(await stats(env));
}

async function handleUpload(request, env) {
  await ensureSchema(env);
  const declared = Number(request.headers.get("content-length")) || 0;
  if (declared > MODEL_BYTES) return apiError("Modell zu groß", 413);
  const body = await request.arrayBuffer();
  if (body.byteLength !== MODEL_BYTES) return apiError("Modellgröße ungültig", 413);
  if (new DataView(body).getUint32(0, false) !== MODEL_MAGIC) return apiError("Modellformat ungültig", 400);

  const parent = Number(request.headers.get("x-parent-version"));
  const current = await env.DB.prepare("SELECT * FROM shared_model WHERE id = 1").first();
  if (parent !== (current?.version ?? 0)) {
    return json({ conflict: true, ...(await stats(env)) }, 409);
  }
  const version = (current?.version ?? 0) + 1;
  const steps = Math.max(current?.steps ?? 0, Number(request.headers.get("x-model-steps")) || 0);
  const samples = Math.max(current?.samples ?? 0, Number(request.headers.get("x-model-samples")) || 0);
  const deviceId = (request.headers.get("x-device-id") || "").slice(0, 80) || null;

  // Erst den Versionswechsel beanspruchen, dann schreiben: so kann kein
  // langsamer Upload einen neueren Stand überschreiben.
  const updated = await env.DB.prepare(
    "UPDATE shared_model SET version = ?, steps = ?, samples = ?, updated_at = ?, updated_by = ? WHERE id = 1 AND version = ?",
  )
    .bind(version, steps, samples, Date.now(), deviceId, parent)
    .run();
  if (!updated.meta?.changes) return json({ conflict: true, ...(await stats(env)) }, 409);

  await env.FILES.put("model.bin", body, { httpMetadata: { contentType: "application/octet-stream" } });
  await env.FILES.put(`versions/v${version}.bin`, body, {
    httpMetadata: { contentType: "application/octet-stream" },
  });
  return json(await stats(env));
}

async function handleModel(env) {
  await ensureSchema(env);
  const object = await env.FILES.get("model.bin");
  if (!object) return apiError("Noch kein gemeinsames Modell", 404);
  const s = await stats(env);
  return new Response(object.body, {
    headers: {
      "content-type": "application/octet-stream",
      "cache-control": "no-store",
      "x-model-version": String(s.version),
      "x-model-steps": String(s.steps),
      "x-model-samples": String(s.samples),
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname.startsWith("/api/")) {
      if (!env.DB || !env.FILES) return apiError("Bindings DB (D1) und FILES (R2) fehlen", 500);
      try {
        if (pathname === "/api/health") {
          const db = await env.DB.prepare("SELECT 1 AS ok").first();
          const files = await env.FILES.list({ limit: 1 });
          return json({ ok: db?.ok === 1, d1: db?.ok === 1, r2: Array.isArray(files.objects) });
        }
        if (pathname === "/api" && request.method === "GET") {
          return json({
            routes: [
              "GET /api/shared",
              "GET /api/shared/model",
              "POST /api/shared/model",
              "POST /api/shared/heartbeat",
            ],
          });
        }
        if (pathname === "/api/shared" && request.method === "GET") return json(await stats(env));
        if (pathname === "/api/shared/model" && request.method === "GET") return await handleModel(env);
        if (pathname === "/api/shared/model" && request.method === "POST") return await handleUpload(request, env);
        if (pathname === "/api/shared/heartbeat" && request.method === "POST") return await handleHeartbeat(request, env);
        return apiError("Nicht gefunden", 404);
      } catch (error) {
        console.error(error);
        return apiError(error instanceof Error ? error.message : "Unbekannter Fehler", 500);
      }
    }

    // Auf der Wurzel liegt die Mint-Oberfläche als Server-App – hier geht es
    // zur Cloudflare-Version, die im Browser trainiert.
    if (pathname === "/" || pathname === "/index.html") {
      return Response.redirect(new URL("/cloud/", url).toString(), 302);
    }

    if (env.ASSETS) return env.ASSETS.fetch(request);
    return apiError("Nicht gefunden", 404);
  },
};
