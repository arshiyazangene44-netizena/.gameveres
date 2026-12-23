const SITE_ORIGIN = "https://arshiyazangene44-netizena.github.io";

function json(data, status = 200, origin = "") {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "vary": "Origin"
  };
  if (origin === SITE_ORIGIN) headers["access-control-allow-origin"] = SITE_ORIGIN;
  return new Response(JSON.stringify(data), { status, headers });
}

function allowedOrigin(request) {
  const origin = request.headers.get("Origin") || "";
  return origin === SITE_ORIGIN ? origin : "";
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = allowedOrigin(request);

    if (request.method === "OPTIONS") {
      if (!origin) return new Response(null, { status: 403 });
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": origin,
          "access-control-allow-methods": "GET, OPTIONS",
          "access-control-allow-headers": "content-type",
          "access-control-max-age": "86400",
          "vary": "Origin"
        }
      });
    }

    if (request.method !== "GET") {
      return json({ error: "method_not_allowed" }, 405, origin);
    }

    if (url.pathname === "/api/health") {
      if (!env.DB) return json({ ok: false, database: "not_configured" }, 503, origin);
      try {
        await env.DB.prepare("SELECT 1 AS ok").first();
        return json({ ok: true, service: "gameverse-api", database: "connected" }, 200, origin);
      } catch {
        return json({ ok: false, database: "unavailable" }, 503, origin);
      }
    }

    if (!env.DB) return json({ error: "database_not_configured" }, 503, origin);

    if (url.pathname === "/api/games") {
      try {
        const result = await env.DB.prepare(
          "SELECT slug, title, description, platforms_json, official_url, updated_at FROM games WHERE is_published = 1 ORDER BY title COLLATE NOCASE LIMIT 200"
        ).all();
        const games = (result.results || []).map((game) => ({
          slug: game.slug,
          title: game.title,
          description: game.description,
          platforms: safeJsonArray(game.platforms_json),
          officialUrl: game.official_url,
          updatedAt: game.updated_at
        }));
        return json({ games, count: games.length }, 200, origin);
      } catch {
        return json({ error: "database_query_failed" }, 500, origin);
      }
    }

    const downloadMatch = url.pathname.match(/^\/api\/download\/([a-z0-9-]+)\/([A-Za-z0-9_-]+)$/);
    if (downloadMatch) {
      if (!env.DB) return json({ error: "database_not_configured" }, 503, origin);
      const [, slug, platform] = downloadMatch;
      try {
        const asset = await env.DB.prepare(
          "SELECT a.object_key, a.file_name, a.sha256, a.file_size_bytes FROM download_assets a JOIN games g ON g.id = a.game_id WHERE g.slug = ? AND a.platform = ? AND a.is_approved = 1 AND a.is_active = 1 AND a.redistribution_allowed = 1 AND length(a.permission_reference) > 0 AND length(a.license_name) > 0 AND length(a.file_name) > 0 AND length(a.object_key) > 0 AND length(a.sha256) = 64 AND a.sha256 NOT GLOB '*[^0-9a-fA-F]*' AND a.file_size_bytes > 0 LIMIT 1"
        ).bind(slug, platform).first();
        if (!asset) return json({ error: "no_approved_direct_download", message: "No approved redistributable file is available for this title and platform." }, 404, origin);
        if (!env.DOWNLOADS) return json({ error: "download_storage_not_configured" }, 503, origin);
        const object = await env.DOWNLOADS.get(asset.object_key);
        if (!object) return json({ error: "download_file_missing" }, 404, origin);
        const storedHash = (object.customMetadata && object.customMetadata.sha256) || "";
        if (object.size !== asset.file_size_bytes || storedHash.toLowerCase() !== asset.sha256.toLowerCase()) {
          return json({ error: "download_file_integrity_mismatch" }, 409, origin);
        }
        const safeName = asset.file_name.replace(/[\\r\\n"\\\\]/g, "_").slice(0, 180) || "download";
        const headers = new Headers({
          "content-type": (object.httpMetadata && object.httpMetadata.contentType) || "application/octet-stream",
          "content-disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(safeName),
          "content-length": String(object.size),
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
          "x-download-options": "noopen"
        });
        return new Response(object.body, { status: 200, headers });
      } catch {
        return json({ error: "download_lookup_failed" }, 500, origin);
      }
    }

    return json({ error: "not_found" }, 404, origin);
  },

  async scheduled(controller, env, ctx) {
    if (!env.DB) return;
    ctx.waitUntil(
      env.DB.prepare(
        "INSERT INTO automation_runs (task_name, status, details) VALUES (?, ?, ?)"
      ).bind("scheduled-heartbeat", "completed", "Scheduled worker executed; no external sources were modified.").run()
    );
  }
};

function safeJsonArray(value) {
  try {
    const parsed = JSON.parse(value || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
