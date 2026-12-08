// Kaufen mit Stripe: Checkout, Webhook (automatische Freischaltung) und Abo-Verwaltung.
import crypto from 'node:crypto';
import express from 'express';
import * as store from './store.js';
import { cleanConfig, parseWebsite, makeToken, readToken } from './selfservice.js';

const SITE = (process.env.SITE_URL || 'https://botkraft24.de').replace(/\/$/, '');
const KEY = () => process.env.STRIPE_SECRET_KEY || '';
const ADMIN = () => process.env.ADMIN_EMAIL || '';

// Pakete: Preise legst du in Stripe an und traegst die price-IDs bei Render ein
export const PLANS = {
  monat: { label: 'Monatlich', price: '39 € / Monat', env: ['STRIPE_PRICE_MONAT'] },
  jahr: { label: 'Jährlich', price: '349 € / Jahr', env: ['STRIPE_PRICE_JAHR'] },
  einmal: { label: 'Einmalig', price: '299 € einmalig, danach 9 € / Monat', env: ['STRIPE_PRICE_EINMAL', 'STRIPE_PRICE_BETRIEB'] }
};
export const stripeReady = () => !!KEY() && Object.values(PLANS).every(p => p.env.every(e => process.env[e])) && (store.STORE_KIND === 'supabase' || process.env.ALLOW_FILE_STORE === '1');

// ------------------------------------------------------------------ Stripe-API (ohne Zusatzpaket)
function form(obj, prefix = '', out = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') form(v, key, out);
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
  }
  return out.join('&');
}
async function stripe(method, path, body) {
  const res = await fetch(`${process.env.STRIPE_API_BASE || 'https://api.stripe.com'}/v1/${path}`, {
    method, headers: { Authorization: `Bearer ${KEY()}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body ? form(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Stripe ${path}: ${(data.error && data.error.message) || res.status}`);
  return data;
}

function verifySignature(raw, header, secret) {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(header.split(',').map(p => p.split('=')).filter(p => p.length === 2).map(([k, v]) => [k, v]));
  const sigs = header.split(',').filter(p => p.startsWith('v1=')).map(p => p.slice(3));
  const t = Number(parts.t);
  if (!t || Math.abs(Date.now() / 1000 - t) > 600) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
  return sigs.some(s => s.length === expected.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expected)));
}

const embedCode = id => `<script src="${SITE}/chatbot.js" data-bot="${id}" defer></script>`;
const escHtml = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function welcomeMail(row) {
  const login = `${SITE}/konto/?t=${makeToken({ p: 'login', e: row.owner_email }, 72)}`;
  const code = embedCode(row.id);
  const host = ((row.origins || [])[0] || '').replace('https://', '');
  return {
    to: row.owner_email,
    subject: `Dein Bot für ${row.config.name} ist startklar 🎉`,
    text: `Danke für deinen Kauf!\n\nDein Bot für ${row.config.name} ist freigeschaltet. Füge diese Zeile auf deiner Website (${host}) vor </body> ein:\n\n${code}\n\nAnleitungen für WordPress, Wix, Jimdo, Shopify & Co., deine Einstellungen und alle Kundenanfragen findest du im Kundenbereich:\n${login}\n(Der Link meldet dich direkt an und gilt 72 Stunden. Danach kannst du dir unter ${SITE}/konto/ jederzeit einen neuen schicken lassen.)\n\nFragen? Antworte einfach auf diese E-Mail.\n\nBotkraft`,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#1f2937">
      <p style="font-weight:800;font-size:20px;margin:0 0 20px">Botkraft</p>
      <h1 style="font-size:22px;margin:0 0 14px;color:#111827">Dein Bot ist startklar 🎉</h1>
      <p style="font-size:16px;line-height:1.55">Danke für deinen Kauf! Dein Bot für <b>${escHtml(row.config.name)}</b> ist freigeschaltet. Füge diese Zeile auf deiner Website <b>${escHtml(host)}</b> ein, am besten direkt vor <code>&lt;/body&gt;</code>:</p>
      <code style="display:block;background:#f3f4f6;padding:12px;border-radius:8px;font-size:13px;word-break:break-all">${escHtml(code)}</code>
      <p style="font-size:16px;line-height:1.55;margin-top:18px">Schritt-für-Schritt-Anleitungen für WordPress, Wix, Jimdo, Shopify &amp; Co. findest du in deinem Kundenbereich – dort kannst du auch Infos ändern und alle Kundenanfragen sehen.</p>
      <p style="margin:24px 0"><a href="${login}" style="background:#14b8a6;color:#fff;text-decoration:none;font-weight:700;padding:14px 22px;border-radius:10px;display:inline-block">Zum Kundenbereich</a></p>
      <p style="font-size:14px;color:#6b7280">Fragen? Antworte einfach auf diese E-Mail.</p>
      <p style="font-size:13px;color:#6b7280;margin-top:28px">Botkraft · Tamim Raschidi · Hamburg · ${SITE.replace('https://', '')}</p></div>`
  };
}

// ------------------------------------------------------------------ Webhook (muss VOR express.json registriert werden)
export function registerStripeWebhook(app, { sendMail, onChange }) {
  app.post('/stripe/webhook', express.raw({ type: 'application/json', limit: '1mb' }), async (req, res) => {
    const raw = req.body instanceof Buffer ? req.body.toString('utf8') : '';
    if (!verifySignature(raw, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET)) return res.status(400).send('Signatur ungültig');
    let ev; try { ev = JSON.parse(raw); } catch (e) { return res.status(400).send('kaputt'); }
    try {
      const o = ev.data && ev.data.object || {};
      if (ev.type === 'checkout.session.completed' && (o.payment_status === 'paid' || o.payment_status === 'no_payment_required')) {
        const id = o.client_reference_id || (o.metadata && o.metadata.bot);
        const row = id && await store.getBot(id);
        if (row && row.status !== 'active') {
          const upd = await store.updateBot(id, {
            status: 'active', verified_at: new Date().toISOString(), trial_ends: null,
            stripe_customer: o.customer || null, stripe_subscription: o.subscription || null
          });
          onChange(upd);
          await sendMail(welcomeMail(upd));
          if (ADMIN()) sendMail({ to: ADMIN(), subject: `💰 Neuer Kauf: ${upd.config.name} (${(PLANS[upd.plan] || {}).label || upd.plan})`, text: `${upd.config.name}\n${upd.owner_email}\n${(upd.origins || [])[0]}\nPaket: ${upd.plan}\nBot-ID: ${upd.id}` }).catch(() => {});
        }
      }
      if (ev.type === 'customer.subscription.updated' || ev.type === 'customer.subscription.deleted') {
        const id = o.metadata && o.metadata.bot;
        const row = id && await store.getBot(id);
        if (row && row.status !== 'deleted') {
          const live = ev.type === 'customer.subscription.updated' && ['active', 'trialing', 'past_due'].includes(o.status);
          const next = live ? 'active' : 'paused';
          if (row.status !== next) {
            const upd = await store.updateBot(id, { status: next });
            onChange(upd);
            if (next === 'paused') {
              sendMail({ to: row.owner_email, subject: `Dein Bot für ${row.config.name} ist pausiert`, text: `Hallo!\n\nDein Abo für den Bot von ${row.config.name} ist beendet, deshalb ist der Bot jetzt pausiert und erscheint nicht mehr auf deiner Website.\n\nDu kannst ihn jederzeit wieder aktivieren: ${SITE}/konto/\n\nBotkraft` }).catch(() => {});
              if (ADMIN()) sendMail({ to: ADMIN(), subject: `Abo beendet: ${row.config.name}`, text: `${row.id} · ${row.owner_email}` }).catch(() => {});
            }
          }
        }
      }
      res.json({ received: true });
    } catch (err) { console.error('Webhook:', err.message); res.status(500).send('Fehler'); }
  });
}

// ------------------------------------------------------------------ Kaufen + Abo verwalten
export function registerBilling(app, { rateLimited }) {
  app.get('/checkout/status', (req, res) => res.json({ ready: stripeReady(), plans: PLANS }));

  app.post('/checkout', async (req, res) => {
    if (rateLimited('checkout:' + req.ip, 10, 36e5)) return res.status(429).json({ error: 'Zu viele Versuche. Bitte später noch einmal.' });
    if (!stripeReady()) return res.status(503).json({ error: 'Der Online-Kauf startet in Kürze.', fallback: true });
    const b = req.body || {};
    if (b.website2) return res.json({ ok: true });
    const email = String(b.email || '').trim().toLowerCase().slice(0, 200);
    const host = parseWebsite(b.website);
    const plan = PLANS[b.plan] ? b.plan : null;
    const config = cleanConfig(b.config);
    if (!/^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/i.test(email)) return res.status(400).json({ error: 'Bitte gib eine gültige E-Mail-Adresse ein.' });
    if (!host) return res.status(400).json({ error: 'Bitte gib die Adresse deiner Website ein, z. B. mein-salon.de' });
    if (!plan) return res.status(400).json({ error: 'Bitte wähle ein Paket.' });
    if (!config.name) return res.status(400).json({ error: 'Bitte trag im Baukasten den Namen deines Betriebs ein.' });
    if (b.agb !== true) return res.status(400).json({ error: 'Bitte stimme den Nutzungsbedingungen zu.' });
    try {
      const slugBase = config.name.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'bot';
      const row = await store.insertBot({
        id: `${slugBase}-${crypto.randomBytes(3).toString('hex').slice(0, 4)}`, owner_email: email, status: 'pending_payment',
        plan, config, origins: [`https://${host}`, `https://www.${host}`]
      });
      const items = plan === 'einmal'
        ? [{ price: process.env.STRIPE_PRICE_EINMAL, quantity: 1 }, { price: process.env.STRIPE_PRICE_BETRIEB, quantity: 1 }]
        : [{ price: process.env[PLANS[plan].env[0]], quantity: 1 }];
      const session = await stripe('POST', 'checkout/sessions', {
        mode: 'subscription',
        customer_email: email,
        client_reference_id: row.id,
        line_items: items,
        metadata: { bot: row.id, plan },
        subscription_data: { metadata: { bot: row.id, plan }, ...(plan === 'einmal' ? { trial_period_days: 365 } : {}) },
        allow_promotion_codes: true,
        billing_address_collection: 'required',
        tax_id_collection: { enabled: true },
        locale: 'de',
        success_url: `${SITE}/konto/?kauf=ok`,
        cancel_url: `${SITE}/bauen/?kauf=abbruch`
      });
      res.json({ ok: true, url: session.url });
    } catch (err) { console.error('checkout:', err.message); res.status(502).json({ error: 'Die Bezahlseite konnte gerade nicht geöffnet werden. Bitte versuch es noch einmal.' }); }
  });

  // Kundenbereich: Abo verwalten / kuendigen / Rechnungen (Stripe-Kundenportal)
  app.post('/me/billing/:id', async (req, res) => {
    const h = req.headers.authorization || '';
    const s = readToken(h.startsWith('Bearer ') ? h.slice(7) : '', 'session');
    if (!s) return res.status(401).json({ error: 'Bitte melde dich neu an.' });
    try {
      const row = await store.getBot(String(req.params.id));
      if (!row || row.owner_email !== s.e) return res.status(404).json({ error: 'Bot nicht gefunden.' });
      if (!row.stripe_customer || !KEY()) return res.status(400).json({ error: 'Für diesen Bot gibt es kein Online-Abo. Schreib uns einfach.' });
      const p = await stripe('POST', 'billing_portal/sessions', { customer: row.stripe_customer, return_url: `${SITE}/konto/` });
      res.json({ url: p.url });
    } catch (err) { console.error('portal:', err.message); res.status(502).json({ error: 'Die Abo-Verwaltung konnte gerade nicht geöffnet werden.' }); }
  });
}

