// Website-Import: liest die Website eines Betriebs und laesst die KI daraus das Wissen fuer den Bot schreiben.
import dns from 'node:dns/promises';
import net from 'node:net';

const MAX_BYTES = 1_500_000;
const MAX_PAGES = 7;
const MAX_TEXT = 24000;
const UA = 'Mozilla/5.0 (compatible; BotkraftImport/1.0; +https://botkraft24.de)';
const BRANCHEN = ['friseur', 'praxis', 'handwerk', 'gastro', 'fitness', 'kfz', 'bau', 'andere'];

// ------------------------------------------------------------------ Schutz: keine internen Adressen abrufen
function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  const s = ip.toLowerCase();
  if (s.startsWith('::ffff:')) return privateIp(s.slice(7));
  return s === '::1' || s === '::' || s.startsWith('fc') || s.startsWith('fd') || s.startsWith('fe8') || s.startsWith('fe9') || s.startsWith('fea') || s.startsWith('feb');
}
async function safeUrl(raw) {
  let u;
  try { u = new URL(raw); } catch (e) { return null; }
  if (process.env.IMPORT_ALLOW_LOCAL === '1' && u.hostname === 'localhost') return u; // nur fuer lokale Tests
  if (!['http:', 'https:'].includes(u.protocol) || (u.port && !['80', '443'].includes(u.port)) || u.username || u.password) return null;
  if (net.isIP(u.hostname)) return null;
  try {
    const addrs = await dns.lookup(u.hostname, { all: true });
    if (!addrs.length || addrs.some(a => privateIp(a.address))) return null;
  } catch (e) { return null; }
  return u;
}

async function fetchPage(raw) {
  let url = raw;
  for (let hop = 0; hop < 4; hop++) {
    const u = await safeUrl(url);
    if (!u) return null;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 9000);
    let res;
    try {
      res = await fetch(u, { redirect: 'manual', signal: ctrl.signal, headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'de-DE,de;q=0.9' } });
    } catch (e) { clearTimeout(timer); return null; }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      clearTimeout(timer); url = new URL(res.headers.get('location'), u).toString(); continue;
    }
    if (!res.ok || !/text\/html|xhtml/.test(res.headers.get('content-type') || '')) { clearTimeout(timer); return null; }
    // Groesse begrenzen
    const reader = res.body.getReader(); const chunks = []; let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length; if (size > MAX_BYTES) { ctrl.abort(); break; }
        chunks.push(value);
      }
    } catch (e) { /* abgebrochen */ }
    clearTimeout(timer);
    return { url: u.toString(), html: Buffer.concat(chunks.map(c => Buffer.from(c))).toString('utf8') };
  }
  return null;
}

// ------------------------------------------------------------------ HTML -> Text
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', euro: '€', ndash: '–', mdash: '—', bdquo: '„', ldquo: '“', rdquo: '”', hellip: '…' };
const decode = s => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
  return ENT[e] != null ? ENT[e] : m;
});
export function htmlToText(html) {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
  const desc = (html.match(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)/i) || [])[1] || '';
  const tels = [...html.matchAll(/href=["']tel:([^"']+)/gi)].map(m => m[1]);
  const mails = [...html.matchAll(/href=["']mailto:([^"'?]+)/gi)].map(m => m[1]);
  let body = html
    .replace(/<(script|style|noscript|svg|template|iframe)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article|\/header|\/footer|\/dt|\/dd)[^>]*>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<[^>]+>/g, ' ');
  body = decode(body).replace(/[ \t\f\v ]+/g, ' ').replace(/\s*\n\s*/g, '\n').replace(/\n{2,}/g, '\n').trim();
  return { title: decode(title).trim(), desc: decode(desc).trim(), tels: [...new Set(tels)], mails: [...new Set(mails)], text: body };
}

function pickLinks(html, base) {
  const host = new URL(base).hostname.replace(/^www\./, '');
  const want = /(leistung|preis|service|angebot|kontakt|ueber|über|about|faq|team|oeffnung|öffnung|zeiten|termin|ablauf|gutacht|behandlung|speise|karte|menu|kurs)/i;
  const skip = /(impressum|datenschutz|privacy|agb|login|warenkorb|cart|\.pdf|\.jpg|\.png|#|mailto:|tel:|javascript:)/i;
  const out = [];
  for (const m of html.matchAll(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let href = m[1]; const label = m[2].replace(/<[^>]+>/g, ' ');
    if (skip.test(href)) continue;
    try { href = new URL(href, base).toString(); } catch (e) { continue; }
    const u = new URL(href);
    if (u.hostname.replace(/^www\./, '') !== host) continue;
    u.hash = '';
    if ((want.test(u.pathname) || want.test(label)) && !out.includes(u.toString()) && u.toString() !== base) out.push(u.toString());
  }
  return out.slice(0, MAX_PAGES - 1);
}

export async function readWebsite(input) {
  let start = String(input || '').trim();
  if (!/^https?:\/\//i.test(start)) start = 'https://' + start;
  const home = await fetchPage(start);
  if (!home) return null;
  const pages = [home];
  for (const link of pickLinks(home.html, home.url)) {
    const p = await fetchPage(link);
    if (p) pages.push(p);
  }
  const parts = pages.map(p => ({ url: p.url, ...htmlToText(p.html) }));
  const tels = [...new Set(parts.flatMap(p => p.tels))].slice(0, 3);
  const mails = [...new Set(parts.flatMap(p => p.mails))].slice(0, 3);
  let text = parts.map(p => `### Seite: ${p.url}\nTitel: ${p.title}\n${p.desc ? 'Beschreibung: ' + p.desc + '\n' : ''}${p.text}`).join('\n\n');
  if (text.length > MAX_TEXT) text = text.slice(0, MAX_TEXT);
  return { url: home.url, pages: parts.length, text, tels, mails, chars: parts.reduce((n, p) => n + p.text.length, 0) };
}

// ------------------------------------------------------------------ KI baut das Bot-Wissen
const PROMPT = `Du richtest einen KI-Kundenassistenten fuer einen kleinen Betrieb ein. Unten steht der Text seiner Website.
Erstelle daraus die Einstellungen fuer den Assistenten. Nutze NUR Informationen, die auf der Website stehen. Erfinde nichts: Wenn etwas fehlt, lass das Feld leer.
Antworte ausschliesslich mit einem JSON-Objekt (kein Text davor oder danach) in genau diesem Format:
{
  "name": "Name des Betriebs",
  "branche": "eine von: ${BRANCHEN.join(', ')}",
  "ort": "Adresse und/oder Einsatzgebiet",
  "zeiten": "Oeffnungszeiten bzw. Erreichbarkeit, kurz",
  "telefon": "Telefonnummer",
  "services": [["Leistung", "Preis wie auf der Website, sonst leer"]],
  "wissen": "Ausfuehrliches Wissen fuer den Assistenten in kurzen Absaetzen bzw. Stichpunkten: was der Betrieb genau macht, Details zu den Leistungen, Ablauf fuer Kunden, Einsatzgebiet, Besonderheiten, Zahlungsarten, Anfahrt/Parken, haeufige Fragen mit Antworten, wichtige Hinweise. 150 bis 600 Woerter. Keine Werbefloskeln.",
  "nie_sagen": "Was der Assistent nicht zusagen oder beraten darf (z. B. keine Rechtsberatung, keine verbindlichen Preise ohne Besichtigung) – nur wenn es zum Betrieb passt",
  "du": true oder false (true, wenn die Website ihre Kunden duzt),
  "begruessung": "kurze, freundliche Begruessung des Assistenten passend zum Betrieb (in der passenden Du/Sie-Form)"
}
Hoechstens 15 Leistungen. Preise exakt uebernehmen (z. B. "ab 450 €").`;

export async function buildConfig(site, aiComplete) {
  const raw = await aiComplete(PROMPT, `Website-Text:\n\n${site.text}\n\nGefundene Telefonnummern: ${site.tels.join(', ') || '-'}\nGefundene E-Mail-Adressen: ${site.mails.join(', ') || '-'}`, 3500);
  const m = String(raw || '').match(/\{[\s\S]*\}/);
  if (!m) throw new Error('keine JSON-Antwort');
  let j;
  try { j = JSON.parse(m[0]); } catch (e) { throw new Error('JSON kaputt'); }
  const s = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  const wissen = [s(j.wissen, 6000), j.nie_sagen ? 'Nicht zusagen oder beraten: ' + s(j.nie_sagen, 600) : ''].filter(Boolean).join('\n\n');
  return {
    name: s(j.name, 80), branche: BRANCHEN.includes(j.branche) ? j.branche : 'andere', ort: s(j.ort, 160), zeiten: s(j.zeiten, 200),
    telefon: s(j.telefon || site.tels[0], 40),
    services: (Array.isArray(j.services) ? j.services : []).slice(0, 15).map(x => Array.isArray(x) ? [s(x[0], 80), s(x[1], 80)] : [s(x && (x.name || x.leistung), 80), s(x && (x.preis || x.price), 80)]).filter(x => x[0]),
    extra: wissen.slice(0, 7500), du: j.du === true, begruessung: s(j.begruessung, 300)
  };
}

export function registerImport(app, { rateLimited, aiComplete }) {
  app.post('/import', async (req, res) => {
    if (rateLimited('import:' + req.ip, 6, 36e5)) return res.status(429).json({ error: 'Zu viele Versuche. Bitte in einer Stunde noch einmal oder trag die Infos selbst ein.' });
    const url = String((req.body && req.body.url) || '').trim().slice(0, 300);
    if (!url || /\s/.test(url)) return res.status(400).json({ error: 'Bitte gib die Adresse deiner Website ein, z. B. mein-salon.de' });
    try {
      const site = await readWebsite(url);
      if (!site) return res.status(422).json({ error: 'Die Website konnte nicht geöffnet werden. Stimmt die Adresse?' });
      if (site.chars < 300) return res.status(422).json({ error: 'Auf der Website steht zu wenig lesbarer Text. Trag die Infos bitte selbst ein.' });
      const config = await buildConfig(site, aiComplete);
      res.json({ ok: true, pages: site.pages, config });
    } catch (err) {
      console.error('Import:', err.message);
      res.status(502).json({ error: 'Das Einlesen hat nicht geklappt. Versuch es gleich noch einmal oder trag die Infos selbst ein.' });
    }
  });
}
