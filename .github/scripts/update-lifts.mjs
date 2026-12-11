// Reads the lift status from the Arosa Lenzerheide winter sports report and writes lifts.json.
// The page is server-rendered: each lift is a "facilities-arrange" block with a status class
// (anlagen-status--open / --closed / --vorbereitung), the name (facilities__name) and the opening hours.
import fs from 'node:fs';

const URL = 'https://arosalenzerheide.swiss/de/Skigebiet/Bergbahnen/Wintersportbericht';
const STATUS = { open: 'open', closed: 'closed', vorbereitung: 'standby' };

const res = await fetch(URL, {
  headers: { 'User-Agent': 'Mozilla/5.0 (lift-status bot)', 'Accept-Language': 'de' }
});
if (!res.ok) throw new Error(`HTTP ${res.status}`);
const html = await res.text();

const decode = s => s.replace(/&amp;/g, '&').replace(/&#039;|&apos;/g, "'").replace(/&quot;/g, '"').trim();
const lifts = [];
const seen = new Set();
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

// Guard against layout changes: don't overwrite good data with an empty or tiny result.
if (lifts.length < 20) throw new Error(`Only ${lifts.length} lifts parsed – page layout may have changed`);

fs.writeFileSync('lifts.json', JSON.stringify({ updated: new Date().toISOString(), source: URL, lifts }, null, 2) + '\n');
console.log(`${lifts.length} lifts, ${lifts.filter(l => l.status === 'open').length} open`);
