// Speicher fuer Self-Service-Bots und Anfragen.
// Live: Supabase (SUPABASE_URL + SUPABASE_SERVICE_KEY). Lokal zum Testen: eine JSON-Datei.
import fs from 'node:fs';
import path from 'node:path';

const URL_ = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const KEY = process.env.SUPABASE_SERVICE_KEY || '';
export const STORE_KIND = URL_ && KEY ? 'supabase' : 'datei';

// ------------------------------------------------------------------ Supabase (PostgREST)
async function sb(method, table, { query = '', body, prefer } = {}) {
  const res = await fetch(`${URL_}/rest/v1/${table}${query ? '?' + query : ''}`, {
    method,
    headers: {
      // Neue Supabase-Schluessel (sb_secret_...) nur im apikey-Header, alte JWT-Schluessel zusaetzlich als Bearer
      apikey: KEY, ...(KEY.startsWith('eyJ') ? { Authorization: `Bearer ${KEY}` } : {}), 'Content-Type': 'application/json',
      ...(prefer ? { Prefer: prefer } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Supabase ${table} ${res.status}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}
const enc = encodeURIComponent;

// ------------------------------------------------------------------ Datei (nur lokal)
const FILE = process.env.STORE_FILE || path.join(process.cwd(), 'data', 'store.json');
function readFile() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { return { bots: [], leads: [] }; }
}
function writeFile(d) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(d, null, 2));
}

// ------------------------------------------------------------------ API
export async function listBots() {
  if (STORE_KIND === 'supabase') return sb('GET', 'bk_bots', { query: 'select=*&status=neq.deleted' });
  return readFile().bots.filter(b => b.status !== 'deleted');
}

export async function getBot(id) {
  if (STORE_KIND === 'supabase') return (await sb('GET', 'bk_bots', { query: `select=*&id=eq.${enc(id)}` }))[0] || null;
  return readFile().bots.find(b => b.id === id) || null;
}

export async function botsByEmail(email) {
  if (STORE_KIND === 'supabase') return sb('GET', 'bk_bots', { query: `select=*&owner_email=eq.${enc(email)}&status=neq.deleted&order=created_at.desc` });
  return readFile().bots.filter(b => b.owner_email === email && b.status !== 'deleted').reverse();
}

export async function insertBot(row) {
  const full = { created_at: new Date().toISOString(), ...row };
  if (STORE_KIND === 'supabase') return (await sb('POST', 'bk_bots', { body: full, prefer: 'return=representation' }))[0];
  const d = readFile(); d.bots.push(full); writeFile(d); return full;
}

export async function updateBot(id, patch) {
  if (STORE_KIND === 'supabase') return (await sb('PATCH', 'bk_bots', { query: `id=eq.${enc(id)}`, body: patch, prefer: 'return=representation' }))[0] || null;
  const d = readFile(); const b = d.bots.find(x => x.id === id); if (!b) return null;
  Object.assign(b, patch); writeFile(d); return b;
}

export async function insertLead(botId, data) {
  const row = { bot_id: botId, data, created_at: new Date().toISOString() };
  if (STORE_KIND === 'supabase') return sb('POST', 'bk_leads', { body: row });
  const d = readFile(); d.leads.push({ id: d.leads.length + 1, ...row }); writeFile(d);
}

export async function leadsFor(botId, limit = 100) {
  if (STORE_KIND === 'supabase') return sb('GET', 'bk_leads', { query: `select=id,created_at,data&bot_id=eq.${enc(botId)}&order=created_at.desc&limit=${limit}` });
  return readFile().leads.filter(l => l.bot_id === botId).reverse().slice(0, limit);
}

// Anfragen nach X Tagen loeschen (Datensparsamkeit)
export async function purgeOldLeads(days = 90) {
  const cut = new Date(Date.now() - days * 864e5).toISOString();
  if (STORE_KIND === 'supabase') return sb('DELETE', 'bk_leads', { query: `created_at=lt.${enc(cut)}` });
  const d = readFile(); d.leads = d.leads.filter(l => l.created_at >= cut); writeFile(d);
}

export async function deleteLeads(botId) {
  if (STORE_KIND === 'supabase') return sb('DELETE', 'bk_leads', { query: `bot_id=eq.${enc(botId)}` });
  const d = readFile(); d.leads = d.leads.filter(l => l.bot_id !== botId); writeFile(d);
}
