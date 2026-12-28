// Writes lifts.json with the live status of all Arosa Lenzerheide lifts.
//
// Source 1 (primary): the JSON API behind the panorama map
//   https://arosalenzerheide.swiss/de/Skigebiet/Skifahren-Snowboarden/Pistenplan/Panoramakarte
//   → https://apps.lenzerheide.swiss/maps/api/infosnow.php?season=winter&resorts=57,67
//   (57 = Lenzerheide, 67 = Arosa; group "ANLAGE" = lifts). No CORS header, so only usable server-side.
// Source 2 (fallback): the server-rendered winter sports report
//   https://arosalenzerheide.swiss/de/Skigebiet/Bergbahnen/Wintersportbericht
import fs from 'node:fs';

const API_URL = 'https://apps.lenzerheide.swiss/maps/api/infosnow.php?season=winter&resorts=57,67';
const PAGE_URL = 'https://arosalenzerheide.swiss/de/Skigebiet/Bergbahnen/Wintersportbericht';
const HEADERS = { 'User-Agent': 'Mozilla/5.0 (lift-status bot)', 'Accept-Language': 'de' };
const MIN_LIFTS = 20; // guard against layout/API changes

const todayZurich = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Zurich' }).format(new Date()); // YYYY-MM-DD
const weekdayZurich = (() => { // 1 = Monday … 7 = Sunday
  const d = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Zurich', weekday: 'short' }).format(new Date());
  return { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[d];
})();

function hoursFromApi(f) {
  if (f.operationTime && f.operationTime.start && f.operationTime.end) return `${f.operationTime.start}-${f.operationTime.end}`;
  // Closed lifts have no operationTime; fall back to today's scheduled period, if any.
  const p = (f.operatingPeriods || []).find(p =>
    p.from <= todayZurich && todayZurich <= p.to && (!p.weekdays || p.weekdays.includes(weekdayZurich)));
  return p ? `${p.start}-${p.end}` : null;
}

async function fromApi() {
  const res = await fetch(API_URL, { headers: { ...HEADERS, Accept: 'application/json' } });
  if (!res.ok) throw new Error(`API HTTP ${res.status}`);
  const data = await res.json();
  if (data.ok !== true || !Array.isArray(data.facilities)) throw new Error('API: unexpected response');
  const STATUS = { open: 'open', closed: 'closed', preparation: 'standby' };
  const seen = new Set();
  const lifts = [];
  const loipen = [];
  const pisten = [];
  for (const f of data.facilities) {
    if (f.group === 'ANLAGE' && f.name && !seen.has(f.name)) {
      seen.add(f.name);
      const category = f.stateSemantic && f.stateSemantic.category;
      lifts.push({
        name: f.name.trim(),
        status: STATUS[category] || 'unknown',
        stateLabel: f.stateLabel || null,
        hours: hoursFromApi(f),
        lastUp: (f.operationTime && f.operationTime.lastUp) || null,
        resort: f.resortId === 57 ? 'Lenzerheide' : f.resortId === 67 ? 'Arosa' : String(f.resortId)
      });
    } else if (f.group === 'LOIPE' && f.resortId === 57 && f.name) {
      const category = f.stateSemantic && f.stateSemantic.category;
      loipen.push({
        id: f.id,
        name: f.name.trim(),
        variant: (f.cartography && f.cartography.variant) || null,
        status: STATUS[category] || 'unknown',
        stateLabel: f.stateLabel || null,
        condition: (f.conditionSemantic && f.conditionSemantic.label) || null,
        lengthTotalM: f.lengthTotalM || 0,
        lengthOpenM: f.lengthOpenM || 0,
        difficulty: f.crossCountryDifficultyId || null,
        lighted: Boolean(f.lighted),
        remarks: f.statusRemarks || null
      });
    } else if (f.group === 'SKIPISTE' && (f.resortId === 57 || f.resortId === 67) && f.name) {
      const category = f.stateSemantic && f.stateSemantic.category;
      const diff = (f.cartography && f.cartography.difficulty) || (f.cartography && f.cartography.variant === 'ski_touring' ? 'yellow' : null);
      pisten.push({
        id: f.id,
        r: f.resortId === 67 ? 'a' : 'l',
        num: (f.initial || '').trim(),
        name: f.name.trim(),
        cat: diff || 'blue',
        status: STATUS[category] || 'unknown',
        lenM: f.lengthTotalM || 0,
        openM: f.lengthOpenM || 0
      });
    }
  }
  return { lifts, loipen, pisten, source: API_URL, sourceUpdatedAt: data.updatedAt || null, stale: data.stale === true };
}

async function fromPage() {
  const res = await fetch(PAGE_URL, { headers: HEADERS });
  if (!res.ok) throw new Error(`Page HTTP ${res.status}`);
  const html = await res.text();
  const STATUS = { open: 'open', closed: 'closed', vorbereitung: 'standby' };
  const decode = s => s.replace(/&amp;/g, '&').replace(/&#039;|&apos;/g, "'").replace(/&quot;/g, '"').trim();
  const seen = new Set();
  const lifts = [];
  for (const block of html.split('<div class="facilities-arrange arrange--middle">').slice(1)) {
    const head = block.slice(0, 3000);
    const name = head.match(/facilities__name">([^<]+)</);
    const status = head.match(/anlagen-status--([a-z-]+)/);
    if (!name || !status || status.index > name.index) continue;
    const n = decode(name[1]);
    if (seen.has(n)) continue;
    seen.add(n);
    const hours = head.match(/Betriebszeiten:\s*([0-9]{2}:[0-9]{2}\s*-\s*[0-9]{2}:[0-9]{2})/);
    lifts.push({ name: n, status: STATUS[status[1]] || 'unknown', hours: hours ? hours[1].replace(/\s+/g, '') : null });
  }
  return { lifts, source: PAGE_URL, sourceUpdatedAt: null, stale: false };
}

let result = null;
for (const [label, fn] of [['api', fromApi], ['page', fromPage]]) {
  try {
    const r = await fn();
    if (r.lifts.length < MIN_LIFTS) throw new Error(`only ${r.lifts.length} lifts`);
    if (r.stale) console.warn(`${label}: source reports stale data`);
    result = r;
    console.log(`${label}: ${r.lifts.length} lifts, ${r.lifts.filter(l => l.status === 'open').length} open`);
    break;
  } catch (err) {
    console.warn(`${label} failed: ${err.message}`);
  }
}
// Keep the last good lifts.json if both sources fail.
if (!result) throw new Error('No source delivered lift data');

// Keep previous loipen/pisten if fallback page scrape had to be used.
let prevLoipen = [], prevPisten = [];
try {
  const prev = JSON.parse(fs.readFileSync('lifts.json', 'utf8'));
  if (Array.isArray(prev.loipen)) prevLoipen = prev.loipen;
  if (Array.isArray(prev.pisten)) prevPisten = prev.pisten;
} catch (_) {}

fs.writeFileSync('lifts.json', JSON.stringify({
  updated: new Date().toISOString(),
  source: result.source,
  sourceUpdatedAt: result.sourceUpdatedAt,
  lifts: result.lifts,
  loipen: Array.isArray(result.loipen) && result.loipen.length ? result.loipen : prevLoipen,
  pisten: Array.isArray(result.pisten) && result.pisten.length ? result.pisten : prevPisten
}, null, 2) + '\n');
