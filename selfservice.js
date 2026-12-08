// Self-Service: Kunden legen ihren Bot selbst an, bestaetigen per E-Mail-Link und verwalten ihn im Kundenbereich.
import crypto from 'node:crypto';
import * as store from './store.js';

const SITE = (process.env.SITE_URL || 'https://botkraft24.de').replace(/\/$/, '');
const API = (process.env.PUBLIC_API_URL || 'https://tamim-chatbot-proxy-1.onrender.com').replace(/\/$/, '');
const TRIAL_DAYS = Number(process.env.TRIAL_DAYS || 14);
const CAP_TRIAL = Number(process.env.DAILY_CAP_TRIAL || 100);
const CAP_ACTIVE = Number(process.env.DAILY_CAP_ACTIVE || 400);
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || '';
const SECRET = process.env.AUTH_SECRET || (() => {
  console.warn('WARNUNG: AUTH_SECRET fehlt – Anmelde-Links gelten nur bis zum naechsten Neustart.');
  return crypto.randomBytes(32).toString('hex');
})();

const COLORS = { teal: '#2dd4bf', green: '#4ade80', blue: '#38bdf8', violet: '#a78bfa', orange: '#fb923c', rose: '#fb7185' };
const BRANCHEN = { friseur: 'Friseur & Kosmetik', praxis: 'Praxis & Therapie', handwerk: 'Handwerk', gastro: 'Restaurant & Café',
  fitness: 'Fitness & Studio', kfz: 'Kfz & Gutachter', bau: 'Bau & Rohbau', andere: '' };

// ------------------------------------------------------------------ Hilfen
const b64 = s => Buffer.from(s).toString('base64url');
const sign = s => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
export function makeToken(payload, hours) {
  const body = b64(JSON.stringify({ ...payload, x: Date.now() + hours * 36e5 }));
  return body + '.' + sign(body);
}
export function readToken(tok, purpose) {
  if (typeof tok !== 'string' || !tok.includes('.')) return null;
  const [body, sig] = tok.split('.');
  const good = sign(body);
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (p.x < Date.now() || (purpose && p.p !== purpose)) return null;
    return p;
  } catch (e) { return null; }
}

const str = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, max);
const isEmail = e => /^[^\s@<>"']{1,64}@[^\s@<>"']{1,200}\.[a-z]{2,}$/i.test(e);
export function parseWebsite(input) {
  let s = str(input, 200).toLowerCase();
  if (!s) return null;
  if (!/^https?:\/\//.test(s)) s = 'https://' + s;
  let host;
  try { host = new URL(s).hostname; } catch (e) { return null; }
  host = host.replace(/^www\./, '');
  if (!/^[a-z0-9äöüß-]+(\.[a-z0-9äöüß-]+)+$/.test(host) || host.length > 120) return null;
  return host;
}
const originsFor = host => [`https://${host}`, `https://www.${host}`];

function slug(name) {
  const base = str(name, 60).toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'bot';
  return `${base}-${crypto.randomBytes(3).toString('hex').slice(0, 4)}`;
}

// Eingaben aus dem Baukasten pruefen und kuerzen
export function cleanConfig(c = {}) {
  const services = Array.isArray(c.services) ? c.services.slice(0, 30)
    .map(s => [str(s && s[0], 80), str(s && s[1], 80)]).filter(s => s[0]) : [];
  const f = c.features || {};
  return {
    branche: BRANCHEN[c.branche] !== undefined ? c.branche : 'andere',
    name: str(c.name, 80), ort: str(c.ort, 160), zeiten: str(c.zeiten, 200), telefon: str(c.telefon, 40),
    services,
    features: { termine: !!f.termine, rueckruf: !!f.rueckruf, link: !!f.link, sprachen: !!f.sprachen },
    buchungslink: /^https:\/\/\S+$/i.test(str(c.buchungslink, 300)) ? str(c.buchungslink, 300) : '',
    farbe: COLORS[c.farbe] ? c.farbe : 'teal', du: c.du !== false,
    botname: str(c.botname, 40), begruessung: str(c.begruessung, 300), extra: str(c.extra, 7500),
    leadEmail: isEmail(str(c.leadEmail, 200)) ? str(c.leadEmail, 200) : ''
  };
}

// Datenbank-Zeile -> Bot wie die Dateien in /bots
export function botFromRow(row) {
  const c = row.config || {};
  const du = c.du !== false;
  const T = (a, b) => (du ? a : b);
  const label = BRANCHEN[c.branche] || '';
  const color = COLORS[c.farbe] || COLORS.teal;
  const svc = (c.services || []).map(s => `- ${s[0]}: ${s[1] || 'Preis auf Anfrage'}`).join('\n');
  const f = c.features || {};
  const wissen = [
    `${c.name}${label ? ` (${label})` : ''}.`,
    c.ort && `Adresse / Einsatzgebiet: ${c.ort}`,
    c.zeiten && `Öffnungszeiten: ${c.zeiten}`,
    c.telefon && `Telefon: ${c.telefon}`,
    svc && `Leistungen und Preise:\n${svc}`,
    f.link && c.buchungslink && `Online-Buchung: ${c.buchungslink} (bei Terminwünschen zuerst diesen Link nennen)`,
    c.extra && `Weitere Informationen:\n${c.extra}`,
    !f.termine && !f.rueckruf && 'Dieser Betrieb nimmt über den Chat keine Termin- oder Rückrufwünsche auf. Verweise dafür auf den direkten Kontakt.',
    !f.termine && f.rueckruf && 'Termine werden nicht im Chat aufgenommen, aber Rückrufwünsche schon.',
    !f.sprachen && 'Antworte auf Deutsch.'
  ].filter(Boolean).join('\n');
  const first = (c.services || [])[0];
  const quickReplies = [
    { label: T('Öffnungszeiten', 'Öffnungszeiten'), message: T('Wann habt ihr geöffnet?', 'Wann haben Sie geöffnet?') },
    first && { label: `Preis ${first[0]}`.slice(0, 32), message: `Was kostet ${first[0]}?` },
    (f.termine || (f.link && c.buchungslink)) && { label: 'Termin anfragen', message: 'Ich hätte gern einen Termin.' }
  ].filter(Boolean);
  const botName = c.botname || 'der digitale Assistent';
  return {
    id: row.id, source: 'db', status: row.status, ownerEmail: row.owner_email,
    name: c.name || 'Betrieb', botName, du,
    greeting: c.begruessung || T(`Hi! Ich bin ${botName} von ${c.name}. Wie kann ich dir helfen?`, `Guten Tag! Ich bin ${botName} von ${c.name}. Wie kann ich Ihnen helfen?`),
    subtitle: 'KI-Assistent · online', launcherText: T('Fragen? Schreib uns!', 'Fragen? Schreiben Sie uns!'),
    quickReplies, colors: { primary: color, primaryDark: '#0b1220', accent: color },
    telefon: c.telefon || '', leadEmail: c.leadEmail || row.owner_email, wissen,
    allowedOrigins: [...(row.origins || []), SITE, SITE.replace('://', '://www.')]
  };
}

// Ist der Bot gerade nutzbar?
export function availability(row) {
  if (!row) return 'fehlt';
  if (row.status === 'active') return 'ok';
  if (row.status === 'trial') return new Date(row.trial_ends) > new Date() ? 'ok' : 'abgelaufen';
  return row.status; // pending, paused, deleted
}

// ------------------------------------------------------------------ Cache der Datenbank-Bots
export const dbRows = new Map();   // id -> Zeile
export const dbOrigins = new Set();
export async function refreshBots() {
  try {
    const rows = await store.listBots();
    dbRows.clear(); dbOrigins.clear();
    for (const r of rows) { dbRows.set(r.id, r); if (availability(r) === 'ok') (r.origins || []).forEach(o => dbOrigins.add(o)); }
  } catch (err) { console.error('Bots aus der Datenbank laden fehlgeschlagen:', err.message); }
}
export function cacheRow(r) {
  if (!r) return;
  dbRows.set(r.id, r);
  if (availability(r) === 'ok') (r.origins || []).forEach(o => dbOrigins.add(o));
}

// Kostenbremse: Nachrichten pro Bot und Tag
const usage = new Map();
export function overDailyCap(row) {
  const key = `${row.id}:${new Date().toISOString().slice(0, 10)}`;
  const n = (usage.get(key) || 0) + 1;
  usage.set(key, n);
  if (usage.size > 5000) usage.clear();
  return n > (row.status === 'active' ? CAP_ACTIVE : CAP_TRIAL);
}

// ------------------------------------------------------------------ E-Mails
const embedCode = id => `<script src="${SITE}/chatbot.js" data-bot="${id}" defer></script>`;
function mailHtml(title, paragraphs, button) {
  const p = paragraphs.map(t => `<p style="margin:0 0 14px;font-size:16px;line-height:1.55;color:#1f2937">${t}</p>`).join('');
  const btn = button ? `<p style="margin:24px 0"><a href="${button.href}" style="background:#14b8a6;color:#fff;text-decoration:none;font-weight:700;padding:14px 22px;border-radius:10px;display:inline-block">${button.label}</a></p>
    <p style="font-size:13px;color:#6b7280;word-break:break-all">Falls der Knopf nicht geht: ${button.href}</p>` : '';
  return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;padding:24px">
    <p style="font-weight:800;font-size:20px;margin:0 0 20px">Botkraft</p><h1 style="font-size:22px;margin:0 0 16px;color:#111827">${title}</h1>${p}${btn}
    <p style="font-size:13px;color:#6b7280;margin-top:28px">Botkraft · Tamim Raschidi · Hamburg · ${SITE.replace('https://', '')}</p></div>`;
}
const escHtml = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

// ------------------------------------------------------------------ Routen
export function registerSelfService(app, { sendMail, rateLimited }) {
  const fail = (res, code, msg) => res.status(code).json({ error: msg });
  const session = req => {
    const h = req.headers.authorization || '';
    return readToken(h.startsWith('Bearer ') ? h.slice(7) : '', 'session');
  };
  const view = row => ({
    id: row.id, status: row.status, availability: availability(row), trialEnds: row.trial_ends, plan: row.plan || null, hasBilling: !!row.stripe_customer,
    website: (row.origins || [])[0] ? (row.origins[0]).replace('https://', '') : '',
    config: row.config, embed: embedCode(row.id),
    payLink: process.env.STRIPE_PAYMENT_LINK
      ? `${process.env.STRIPE_PAYMENT_LINK}?prefilled_email=${encodeURIComponent(row.owner_email)}&client_reference_id=${encodeURIComponent(row.id)}` : null
  });

  // 1) Bot anlegen -> Bestaetigungs-Mail
  app.post('/signup', async (req, res) => {
    if (rateLimited('signup:' + req.ip, 5, 36e5)) return fail(res, 429, 'Zu viele Versuche. Bitte später noch einmal.');
    if (store.STORE_KIND !== 'supabase' && process.env.ALLOW_FILE_STORE !== '1') return fail(res, 503, 'Die Selbst-Einrichtung startet in Kürze. Schreib uns gern über das Kontaktformular.');
    if (req.body && req.body.website2) return res.json({ ok: true }); // Honigtopf gegen Spam-Bots
    const email = str(req.body && req.body.email, 200).toLowerCase();
    const host = parseWebsite(req.body && req.body.website);
    const config = cleanConfig(req.body && req.body.config);
    if (!isEmail(email)) return fail(res, 400, 'Bitte gib eine gültige E-Mail-Adresse ein.');
    if (!host) return fail(res, 400, 'Bitte gib die Adresse deiner Website ein, z. B. mein-salon.de');
    if (!config.name) return fail(res, 400, 'Bitte trag im Baukasten den Namen deines Betriebs ein.');
    if (!(req.body && req.body.agb === true)) return fail(res, 400, 'Bitte stimme den Nutzungsbedingungen zu.');
    try {
      const existing = await store.botsByEmail(email);
      if (existing.filter(b => b.status === 'pending').length >= 3) return fail(res, 429, 'Bitte bestätige zuerst die E-Mail, die wir dir geschickt haben.');
      const row = await store.insertBot({ id: slug(config.name), owner_email: email, status: 'pending', config, origins: originsFor(host) });
      const link = `${SITE}/konto/?t=${makeToken({ p: 'verify', b: row.id, e: email }, 48)}`;
      const sent = await sendMail({
        to: email, subject: `Bestätige deinen Bot für ${config.name}`,
        text: `Hallo!\n\nDein Bot für ${config.name} ist fast fertig. Bestätige deine E-Mail-Adresse, dann bekommst du sofort deinen Code für ${host}:\n\n${link}\n\nDer Link gilt 48 Stunden. Wenn du das nicht warst, ignoriere diese E-Mail einfach.\n\nBotkraft`,
        html: mailHtml('Fast geschafft!', [`Dein Bot für <b>${escHtml(config.name)}</b> ist fertig. Bestätige deine E-Mail-Adresse, dann bekommst du sofort deinen Code für <b>${escHtml(host)}</b> und kannst ${TRIAL_DAYS} Tage kostenlos testen.`, 'Der Link gilt 48 Stunden. Wenn du das nicht warst, ignoriere diese E-Mail einfach.'], { href: link, label: 'E-Mail bestätigen' })
      });
      if (!sent) return fail(res, 502, 'Die Bestätigungs-E-Mail konnte gerade nicht verschickt werden. Bitte versuch es gleich noch einmal.');
      res.json({ ok: true });
    } catch (err) { console.error('signup:', err.message); fail(res, 500, 'Da ist etwas schiefgelaufen. Bitte versuch es noch einmal.'); }
  });

  // 2) Link aus der E-Mail -> Bot freischalten bzw. anmelden
  app.post('/auth/verify', async (req, res) => {
    if (rateLimited('verify:' + req.ip, 30, 36e5)) return fail(res, 429, 'Zu viele Versuche.');
    const tok = str(req.body && req.body.token, 2000);
    const p = readToken(tok, 'verify') || readToken(tok, 'login');
    if (!p) return fail(res, 400, 'Der Link ist abgelaufen oder ungültig. Fordere einfach einen neuen an.');
    try {
      if (p.p === 'verify') {
        const row = await store.getBot(p.b);
        if (!row || row.owner_email !== p.e || row.status === 'deleted') return fail(res, 404, 'Diesen Bot gibt es nicht mehr.');
        if (row.status === 'pending') {
          const upd = await store.updateBot(row.id, { status: 'trial', verified_at: new Date().toISOString(), trial_ends: new Date(Date.now() + TRIAL_DAYS * 864e5).toISOString() });
          cacheRow(upd);
          if (ADMIN_EMAIL) sendMail({ to: ADMIN_EMAIL, subject: `Neuer Self-Service-Bot: ${row.config.name}`, text: `${row.config.name}\nE-Mail: ${row.owner_email}\nWebsite: ${(row.origins || [])[0]}\nBot-ID: ${row.id}\nTestphase bis: ${upd.trial_ends}` }).catch(() => {});
          sendMail({
            to: row.owner_email, subject: `Dein Bot für ${row.config.name} ist startklar`,
            text: `Dein Bot ist freigeschaltet. Füge diese Zeile auf deiner Website vor </body> ein:\n\n${embedCode(row.id)}\n\nDeinen Kundenbereich findest du hier: ${SITE}/konto/\n\nBotkraft`,
            html: mailHtml('Dein Bot ist startklar 🎉', [`Füge diese Zeile auf deiner Website ein, am besten vor <code>&lt;/body&gt;</code>:`, `<code style="display:block;background:#f3f4f6;padding:12px;border-radius:8px;font-size:13px;word-break:break-all">${escHtml(embedCode(row.id))}</code>`, `Anleitungen für WordPress, Wix & Co. und alle Einstellungen findest du im Kundenbereich.`], { href: `${SITE}/konto/`, label: 'Zum Kundenbereich' })
          }).catch(() => {});
        }
      }
      res.json({ ok: true, session: makeToken({ p: 'session', e: p.e }, 24 * 30), email: p.e, bot: p.b || null });
    } catch (err) { console.error('verify:', err.message); fail(res, 500, 'Da ist etwas schiefgelaufen.'); }
  });

  // 3) Anmelden: Link per E-Mail (Antwort immer gleich, damit niemand Adressen ausprobieren kann)
  app.post('/auth/login', async (req, res) => {
    if (rateLimited('login:' + req.ip, 5, 36e5)) return fail(res, 429, 'Zu viele Versuche. Bitte später noch einmal.');
    const email = str(req.body && req.body.email, 200).toLowerCase();
    if (!isEmail(email)) return fail(res, 400, 'Bitte gib eine gültige E-Mail-Adresse ein.');
    try {
      const bots = await store.botsByEmail(email);
      if (bots.length) {
        const link = `${SITE}/konto/?t=${makeToken({ p: 'login', e: email }, 1)}`;
        await sendMail({
          to: email, subject: 'Dein Anmelde-Link für Botkraft',
          text: `Hier ist dein Anmelde-Link (1 Stunde gültig):\n\n${link}\n\nWenn du das nicht warst, ignoriere diese E-Mail.`,
          html: mailHtml('Anmelden bei Botkraft', ['Klick auf den Knopf, um dich anzumelden. Der Link gilt 1 Stunde.'], { href: link, label: 'Jetzt anmelden' })
        });
      }
      res.json({ ok: true });
    } catch (err) { console.error('login:', err.message); res.json({ ok: true }); }
  });

  // 4) Kundenbereich
  app.get('/me', async (req, res) => {
    const s = session(req); if (!s) return fail(res, 401, 'Bitte melde dich neu an.');
    try { res.json({ email: s.e, bots: (await store.botsByEmail(s.e)).map(view) }); }
    catch (err) { console.error('me:', err.message); fail(res, 500, 'Laden fehlgeschlagen.'); }
  });

  const ownBot = async (req, res) => {
    const s = session(req); if (!s) { fail(res, 401, 'Bitte melde dich neu an.'); return null; }
    const row = await store.getBot(String(req.params.id));
    if (!row || row.owner_email !== s.e || row.status === 'deleted') { fail(res, 404, 'Bot nicht gefunden.'); return null; }
    return row;
  };

  app.put('/me/bots/:id', async (req, res) => {
    if (rateLimited('edit:' + req.ip, 60, 36e5)) return fail(res, 429, 'Zu viele Änderungen. Bitte kurz warten.');
    try {
      const row = await ownBot(req, res); if (!row) return;
      const patch = {};
      if (req.body.config) { const c = cleanConfig(req.body.config); if (!c.name) return fail(res, 400, 'Der Name darf nicht leer sein.'); patch.config = c; }
      if (req.body.website !== undefined) { const h = parseWebsite(req.body.website); if (!h) return fail(res, 400, 'Diese Website-Adresse sieht nicht richtig aus.'); patch.origins = originsFor(h); }
      const upd = await store.updateBot(row.id, patch);
      cacheRow(upd);
      res.json({ ok: true, bot: view(upd) });
    } catch (err) { console.error('edit:', err.message); fail(res, 500, 'Speichern fehlgeschlagen.'); }
  });

  app.get('/me/bots/:id/leads', async (req, res) => {
    try {
      const row = await ownBot(req, res); if (!row) return;
      res.json({ leads: await store.leadsFor(row.id) });
    } catch (err) { console.error('leads:', err.message); fail(res, 500, 'Laden fehlgeschlagen.'); }
  });

  app.delete('/me/bots/:id', async (req, res) => {
    try {
      const row = await ownBot(req, res); if (!row) return;
      await store.updateBot(row.id, { status: 'deleted', config: { name: row.config.name }, origins: [] });
      await store.deleteLeads(row.id);
      dbRows.delete(row.id);
      if (ADMIN_EMAIL) sendMail({ to: ADMIN_EMAIL, subject: `Bot gelöscht: ${row.config.name}`, text: `${row.id} von ${row.owner_email}` }).catch(() => {});
      res.json({ ok: true });
    } catch (err) { console.error('delete:', err.message); fail(res, 500, 'Löschen fehlgeschlagen.'); }
  });
}

export { API, SITE };
