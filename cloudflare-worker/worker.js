// Cloudflare Worker: live lift status for https://pasci01-cpu.github.io/lenzerheide/
//
// The Arosa Lenzerheide panorama map gets its data from
//   https://apps.lenzerheide.swiss/maps/api/infosnow.php?season=winter&resorts=57,67
// That API sends no CORS header, so the browser can't call it directly. This Worker fetches it,
// reduces it to the lifts ("ANLAGE"), caches the result for 60 s and adds a CORS header.
// GET /lifts → { updated, source, sourceUpdatedAt, lifts: [{ name, status, stateLabel, hours, lastUp, resort }] }

const API_URL = 'https://apps.lenzerheide.swiss/maps/api/infosnow.php?season=winter&resorts=57,67';
const CACHE_SECONDS = 60;
const ALLOWED_ORIGINS = [
  'https://pasci01-cpu.github.io',
  'http://localhost:8765',
  'http://[::1]:8765'
];
const STATUS = { open: 'open', closed: 'closed', preparation: 'standby' };

function corsHeaders(request) {
  const origin = request.headers.get('Origin');
  return {
    'Access-Control-Allow-Origin': origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Vary': 'Origin'
  };
}

function json(body, status, request, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders(request), ...extra }
  });
}

async function loadLifts() {
  const res = await fetch(API_URL, {
    headers: { 'Accept': 'application/json', 'User-Agent': 'lenzerheide-live-worker' },
    cf: { cacheTtl: CACHE_SECONDS, cacheEverything: true }
  });
  if (!res.ok) throw new Error(`upstream HTTP ${res.status}`);
  const data = await res.json();
  if (data.ok !== true || !Array.isArray(data.facilities)) throw new Error('upstream: unexpected response');
  const seen = new Set();
  const lifts = [];
  for (const f of data.facilities) {
    if (f.group !== 'ANLAGE' || !f.name || seen.has(f.name)) continue;
    seen.add(f.name);
    const t = f.operationTime;
    lifts.push({
      name: f.name.trim(),
      status: STATUS[f.stateSemantic && f.stateSemantic.category] || 'unknown',
      stateLabel: f.stateLabel || null,
      hours: t && t.start && t.end ? `${t.start}-${t.end}` : null,
      lastUp: (t && t.lastUp) || null,
      resort: f.resortId === 57 ? 'Lenzerheide' : f.resortId === 67 ? 'Arosa' : String(f.resortId)
    });
  }
  if (lifts.length < 20) throw new Error(`only ${lifts.length} lifts in upstream data`);
  return { updated: new Date().toISOString(), source: API_URL, sourceUpdatedAt: data.updatedAt || null, lifts };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(request) });
    if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405, request);
    if (url.pathname !== '/lifts') return json({ error: 'not found', hint: 'GET /lifts' }, 404, request);

    // Edge cache for the reduced response (shared by all visitors)
    const cache = caches.default;
    const cacheKey = new Request(`${url.origin}/lifts`, { method: 'GET' });
    const hit = await cache.match(cacheKey);
    if (hit) {
      const r = new Response(hit.body, hit);
      Object.entries(corsHeaders(request)).forEach(([k, v]) => r.headers.set(k, v));
      r.headers.set('X-Cache', 'HIT');
      return r;
    }
    try {
      const body = await loadLifts();
      const res = json(body, 200, request, { 'Cache-Control': `public, max-age=${CACHE_SECONDS}`, 'X-Cache': 'MISS' });
      ctx.waitUntil(cache.put(cacheKey, res.clone()));
      return res;
    } catch (err) {
      return json({ error: String(err.message || err) }, 502, request, { 'Cache-Control': 'no-store' });
    }
  }
};
