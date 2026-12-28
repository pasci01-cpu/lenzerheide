// Cloudflare Worker: live lift status for https://pasci01-cpu.github.io/lenzerheide/
//
// The Arosa Lenzerheide panorama map gets its data from
//   https://apps.lenzerheide.swiss/maps/api/infosnow.php?season=winter&resorts=57,67
// That API sends no CORS header, so the browser can't call it directly. This Worker fetches it,
// reduces it to lifts ("ANLAGE"), ski pistes ("SKIPISTE") and cross-country trails ("LOIPE"), caches for 60 s and adds CORS.
// GET /lifts  → { updated, source, sourceUpdatedAt, lifts: [...], loipen: [...], pisten: [...] }
// GET /loipen → { updated, source, sourceUpdatedAt, loipen: [...] }
// GET /pisten → { updated, source, sourceUpdatedAt, pisten: [...] }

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
  const loipen = [];
  const pisten = [];
  for (const f of data.facilities) {
    if (f.group === 'ANLAGE' && f.name && !seen.has(f.name)) {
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
    } else if (f.group === 'LOIPE' && f.resortId === 57 && f.name) {
      loipen.push({
        id: f.id,
        name: f.name.trim(),
        variant: (f.cartography && f.cartography.variant) || null,
        status: STATUS[f.stateSemantic && f.stateSemantic.category] || 'unknown',
        stateLabel: f.stateLabel || null,
        condition: (f.conditionSemantic && f.conditionSemantic.label) || null,
        lengthTotalM: f.lengthTotalM || 0,
        lengthOpenM: f.lengthOpenM || 0,
        difficulty: f.crossCountryDifficultyId || null,
        lighted: Boolean(f.lighted),
        remarks: f.statusRemarks || null
      });
    } else if (f.group === 'SKIPISTE' && (f.resortId === 57 || f.resortId === 67) && f.name) {
      const diff = (f.cartography && f.cartography.difficulty) || (f.cartography && f.cartography.variant === 'ski_touring' ? 'yellow' : null);
      pisten.push({
        id: f.id,
        r: f.resortId === 67 ? 'a' : 'l',
        num: (f.initial || '').trim(),
        name: f.name.trim(),
        cat: diff || 'blue',
        status: STATUS[f.stateSemantic && f.stateSemantic.category] || 'unknown',
        lenM: f.lengthTotalM || 0,
        openM: f.lengthOpenM || 0
      });
    }
  }
  if (lifts.length < 20) throw new Error(`only ${lifts.length} lifts in upstream data`);
  return { updated: new Date().toISOString(), source: API_URL, sourceUpdatedAt: data.updatedAt || null, lifts, loipen, pisten };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(request) });
    if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405, request);
    if (url.pathname !== '/lifts' && url.pathname !== '/loipen' && url.pathname !== '/pisten') {
      return json({ error: 'not found', hint: 'GET /lifts, /loipen or /pisten' }, 404, request);
    }

    // Edge cache for the reduced response (shared by all visitors)
    const cache = caches.default;
    const cacheKey = new Request(`${url.origin}/lifts`, { method: 'GET' });
    const respond = (payload, cacheStatus) => {
      const out = url.pathname === '/loipen'
        ? { updated: payload.updated, source: payload.source, sourceUpdatedAt: payload.sourceUpdatedAt, loipen: payload.loipen }
        : url.pathname === '/pisten'
        ? { updated: payload.updated, source: payload.source, sourceUpdatedAt: payload.sourceUpdatedAt, pisten: payload.pisten }
        : payload;
      return json(out, 200, request, { 'Cache-Control': `public, max-age=${CACHE_SECONDS}`, 'X-Cache': cacheStatus });
    };
    const hit = await cache.match(cacheKey);
    if (hit) {
      if (url.pathname === '/lifts') {
        const r = new Response(hit.body, hit);
        Object.entries(corsHeaders(request)).forEach(([k, v]) => r.headers.set(k, v));
        r.headers.set('X-Cache', 'HIT');
        return r;
      }
      return respond(await hit.json(), 'HIT');
    }
    try {
      const body = await loadLifts();
      const cached = json(body, 200, request, { 'Cache-Control': `public, max-age=${CACHE_SECONDS}`, 'X-Cache': 'MISS' });
      ctx.waitUntil(cache.put(cacheKey, cached.clone()));
      return url.pathname === '/lifts' ? cached : respond(body, 'MISS');
    } catch (err) {
      return json({ error: String(err.message || err) }, 502, request, { 'Cache-Control': 'no-store' });
    }
  }
};
