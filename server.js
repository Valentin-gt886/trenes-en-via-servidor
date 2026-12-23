// ───────────────────────────────────────────────────────────────────────────
//  Servidor de contactos de «Trenes en Vía»
//  Cuentas, contactos, compartir el viaje y chat.
//  Hecho para la app Trenes en Vía 2.3.0 (paquete viajeros.al.tren).
//  No guarda historial de posiciones: solo la última, y se borra al terminar.
// ───────────────────────────────────────────────────────────────────────────

import express from 'express';
import Database from 'better-sqlite3';
import crypto from 'node:crypto';

const PUERTO       = process.env.PORT || 3000;
const BD           = process.env.DB_FILE || 'trenes.db';
const STALE_SECONDS = 90;          // debe coincidir con STALE_S de la app
const DIAS_SESION   = 30;
const HORAS_OK      = [2, 4, 6, 12];
const MIN_MS_POSICION = 2000;      // no se admite una posición más a menudo que esto

const ahora = () => Date.now();
const db = new Database(BD);
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, name_lower TEXT NOT NULL UNIQUE,
  pass TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tokens (
  token TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS contacts (
  owner_id TEXT NOT NULL, other_id TEXT NOT NULL,
  share INTEGER NOT NULL DEFAULT 1, blocked INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL, PRIMARY KEY (owner_id, other_id));
CREATE TABLE IF NOT EXISTS invites (
  code TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS shares (
  user_id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL,
  train_id TEXT, train_label TEXT);
CREATE TABLE IF NOT EXISTS positions (
  user_id TEXT PRIMARY KEY, lat REAL NOT NULL, lon REAL NOT NULL,
  speed_kmh REAL, accuracy REAL, ts INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, from_id TEXT NOT NULL, to_id TEXT NOT NULL,
  text TEXT NOT NULL, ts INTEGER NOT NULL, leido INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS push_tokens (
  token TEXT PRIMARY KEY, user_id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT, reporter TEXT, reported TEXT,
  reason TEXT, text TEXT, ts INTEGER);
CREATE INDEX IF NOT EXISTS idx_msg ON messages (to_id, from_id, ts);
`);

// ─── utilidades ──────────────────────────────────────────────────────────────
const id12 = () => crypto.randomBytes(9).toString('base64url');
const ALFA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';          // sin O/0 ni I/1
const codigo8 = () => Array.from(crypto.randomBytes(8)).map(b => ALFA[b % ALFA.length]).join('');

function cifrar(clave) {
  const sal = crypto.randomBytes(16);
  const h = crypto.scryptSync(clave, sal, 64);
  return sal.toString('hex') + ':' + h.toString('hex');
}
function comprobar(clave, guardado) {
  try {
    const [s, h] = guardado.split(':');
    const calc = crypto.scryptSync(clave, Buffer.from(s, 'hex'), 64);
    return crypto.timingSafeEqual(calc, Buffer.from(h, 'hex'));
  } catch { return false; }
}

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '32kb' }));

// La app es Capacitor: su origen es https://localhost. No se usan cookies,
// la sesión va en la cabecera Authorization, así que se admite cualquier origen.
app.use((req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Headers', 'content-type, authorization');
  res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.set('Access-Control-Max-Age', '86400');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

const mal = (res, cod, texto) => res.status(cod).json({ error: texto });

function sesion(req, res, next) {
  const h = req.get('authorization') || '';
  const t = h.startsWith('Bearer ') ? h.slice(7) : '';
  const fila = t && db.prepare('SELECT * FROM tokens WHERE token = ?').get(t);
  if (!fila || fila.expires < ahora()) return mal(res, 401, 'Sesión caducada');
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(fila.user_id);
  if (!u) return mal(res, 401, 'Sesión caducada');
  req.yo = u; req.token = t;
  next();
}

function nuevoToken(userId) {
  const t = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO tokens (token, user_id, expires) VALUES (?,?,?)')
    .run(t, userId, ahora() + DIAS_SESION * 864e5);
  return t;
}

const compartiendo = (uid) => {
  const s = db.prepare('SELECT * FROM shares WHERE user_id = ?').get(uid);
  return s && s.expires_at > ahora() ? s : null;
};

function fichaUsuario(u) {
  const s = compartiendo(u.id);
  return {
    id: u.id, name: u.name,
    sharing: s ? { expiresAt: s.expires_at, trainId: s.train_id, trainLabel: s.train_label } : null,
  };
}

// ─── salud ───────────────────────────────────────────────────────────────────
app.get('/api/health', (_req, res) =>
  res.json({ ok: true, service: 'trenes-en-via-contactos', version: 1, staleSeconds: STALE_SECONDS }));

// ─── cuentas ─────────────────────────────────────────────────────────────────
app.post('/api/auth/register', (req, res) => {
  const name = String(req.body?.name ?? '').trim();
  const password = String(req.body?.password ?? '');
  if (name.length < 3 || name.length > 24) return mal(res, 400, 'El nombre debe tener de 3 a 24 caracteres');
  if (!/^[\p{L}\p{N} ._-]+$/u.test(name))   return mal(res, 400, 'El nombre tiene caracteres no permitidos');
  if (password.length < 6)                  return mal(res, 400, 'La contraseña debe tener 6 caracteres o más');
  if (req.body?.acceptTerms !== true)       return mal(res, 400, 'Hay que aceptar las condiciones');
  if (db.prepare('SELECT 1 FROM users WHERE name_lower = ?').get(name.toLowerCase()))
    return mal(res, 409, 'Ese nombre ya está cogido');

  const u = { id: id12(), name, name_lower: name.toLowerCase(), pass: cifrar(password), created: ahora() };
  db.prepare('INSERT INTO users (id,name,name_lower,pass,created) VALUES (@id,@name,@name_lower,@pass,@created)').run(u);
  res.json({ token: nuevoToken(u.id), user: fichaUsuario(u) });
});

app.post('/api/auth/login', (req, res) => {
  const name = String(req.body?.name ?? '').trim().toLowerCase();
  const u = db.prepare('SELECT * FROM users WHERE name_lower = ?').get(name);
  if (!u || !comprobar(String(req.body?.password ?? ''), u.pass))
    return mal(res, 401, 'Nombre o contraseña incorrectos');
  res.json({ token: nuevoToken(u.id), user: fichaUsuario(u) });
});

app.post('/api/auth/logout', sesion, (req, res) => {
  db.prepare('DELETE FROM tokens WHERE token = ?').run(req.token);
  res.json({ ok: true });
});

app.get('/api/me', sesion, (req, res) => res.json({ user: fichaUsuario(req.yo) }));

app.delete('/api/me', sesion, (req, res) => {
  if (!comprobar(String(req.body?.password ?? ''), req.yo.pass)) return mal(res, 403, 'Contraseña incorrecta');
  const i = req.yo.id;
  db.transaction(() => {
    for (const t of ['tokens', 'invites', 'push_tokens']) db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).run(i);
    db.prepare('DELETE FROM shares WHERE user_id = ?').run(i);
    db.prepare('DELETE FROM positions WHERE user_id = ?').run(i);
    db.prepare('DELETE FROM contacts WHERE owner_id = ? OR other_id = ?').run(i, i);
    db.prepare('DELETE FROM messages WHERE from_id = ? OR to_id = ?').run(i, i);
    db.prepare('DELETE FROM users WHERE id = ?').run(i);
  })();
  res.json({ ok: true });
});

// ─── contactos ───────────────────────────────────────────────────────────────
app.post('/api/contacts/invite', sesion, (req, res) => {
  db.prepare('DELETE FROM invites WHERE user_id = ? OR expires < ?').run(req.yo.id, ahora());
  const code = codigo8();
  const expires = ahora() + 24 * 3600e3;
  db.prepare('INSERT INTO invites (code,user_id,expires) VALUES (?,?,?)').run(code, req.yo.id, expires);
  res.json({ code, expiresAt: expires });
});

app.post('/api/contacts/accept', sesion, (req, res) => {
  const code = String(req.body?.code ?? '').trim().toUpperCase();
  const inv = db.prepare('SELECT * FROM invites WHERE code = ?').get(code);
  if (!inv || inv.expires < ahora()) return mal(res, 404, 'Ese código no vale o ha caducado');
  if (inv.user_id === req.yo.id)     return mal(res, 400, 'Es tu propio código');

  const yo = req.yo.id, otro = inv.user_id, t = ahora();
  const ins = db.prepare('INSERT OR IGNORE INTO contacts (owner_id,other_id,share,blocked,created) VALUES (?,?,1,0,?)');
  db.transaction(() => {
    ins.run(yo, otro, t); ins.run(otro, yo, t);
    db.prepare('DELETE FROM invites WHERE code = ?').run(code);
  })();
  const o = db.prepare('SELECT * FROM users WHERE id = ?').get(otro);
  res.json({ ok: true, contact: { id: o.id, name: o.name } });
});

app.get('/api/contacts', sesion, (req, res) => {
  const yo = req.yo.id;
  const filas = db.prepare(`
    SELECT c.other_id AS id, u.name AS name, c.share AS mi_share, c.blocked AS mi_block
    FROM contacts c JOIN users u ON u.id = c.other_id
    WHERE c.owner_id = ? ORDER BY u.name COLLATE NOCASE`).all(yo);

  const contacts = filas.map(f => {
    const suyo = db.prepare('SELECT share, blocked FROM contacts WHERE owner_id = ? AND other_id = ?').get(f.id, yo);
    const bloqueado = !!f.mi_block || !!(suyo && suyo.blocked);
    const unread = db.prepare('SELECT COUNT(*) n FROM messages WHERE to_id = ? AND from_id = ? AND leido = 0').get(yo, f.id).n;
    return {
      id: f.id, name: f.name,
      youShare: !!f.mi_share && !bloqueado,
      theyShare: !!(suyo && suyo.share) && !bloqueado,
      live: !!compartiendo(f.id) && !bloqueado,
      blockedByYou: !!f.mi_block,
      unread,
    };
  });
  res.json({ contacts });
});

app.put('/api/contacts/:id', sesion, (req, res) => {
  const r = db.prepare('UPDATE contacts SET share = ? WHERE owner_id = ? AND other_id = ?')
    .run(req.body?.share ? 1 : 0, req.yo.id, req.params.id);
  if (!r.changes) return mal(res, 404, 'Ese contacto no está en tu lista');
  res.json({ ok: true });
});

app.post('/api/contacts/:id/block', sesion, (req, res) => {
  const r = db.prepare('UPDATE contacts SET blocked = ? WHERE owner_id = ? AND other_id = ?')
    .run(req.body?.blocked ? 1 : 0, req.yo.id, req.params.id);
  if (!r.changes) return mal(res, 404, 'Ese contacto no está en tu lista');
  res.json({ ok: true });
});

app.delete('/api/contacts/:id', sesion, (req, res) => {
  const yo = req.yo.id, otro = req.params.id;
  db.transaction(() => {
    db.prepare('DELETE FROM contacts WHERE (owner_id=? AND other_id=?) OR (owner_id=? AND other_id=?)').run(yo, otro, otro, yo);
    db.prepare('DELETE FROM messages WHERE (from_id=? AND to_id=?) OR (from_id=? AND to_id=?)').run(yo, otro, otro, yo);
  })();
  res.json({ ok: true });
});

app.post('/api/contacts/:id/report', sesion, (req, res) => {
  db.prepare('INSERT INTO reports (reporter,reported,reason,text,ts) VALUES (?,?,?,?,?)')
    .run(req.yo.id, req.params.id, String(req.body?.reason ?? '').slice(0, 60), String(req.body?.text ?? '').slice(0, 1000), ahora());
  res.json({ ok: true });
});

// ─── compartir el viaje ──────────────────────────────────────────────────────
app.post('/api/share/start', sesion, (req, res) => {
  if (req.body?.consent !== true) return mal(res, 400, 'Falta el consentimiento para compartir');
  const h = HORAS_OK.includes(Number(req.body?.hours)) ? Number(req.body.hours) : HORAS_OK[0];
  const expiresAt = ahora() + h * 3600e3;
  db.prepare(`INSERT INTO shares (user_id,expires_at,train_id,train_label) VALUES (?,?,?,?)
              ON CONFLICT(user_id) DO UPDATE SET expires_at=excluded.expires_at,
              train_id=excluded.train_id, train_label=excluded.train_label`)
    .run(req.yo.id, expiresAt, req.body?.trainId ?? null, req.body?.trainLabel ?? null);
  res.json({ sharing: { expiresAt, trainId: req.body?.trainId ?? null, trainLabel: req.body?.trainLabel ?? null } });
});

app.put('/api/share/train', sesion, (req, res) => {
  const s = compartiendo(req.yo.id);
  if (!s) return mal(res, 409, 'No estás compartiendo tu viaje');
  db.prepare('UPDATE shares SET train_id = ?, train_label = ? WHERE user_id = ?')
    .run(req.body?.trainId ?? null, req.body?.trainLabel ?? null, req.yo.id);
  res.json({ sharing: { expiresAt: s.expires_at, trainId: req.body?.trainId ?? null, trainLabel: req.body?.trainLabel ?? null } });
});

app.post('/api/share/stop', sesion, (req, res) => {
  db.prepare('DELETE FROM shares WHERE user_id = ?').run(req.yo.id);
  db.prepare('DELETE FROM positions WHERE user_id = ?').run(req.yo.id);   // no se guarda historial
  res.json({ ok: true });
});

app.post('/api/me/position', sesion, (req, res) => {
  if (!compartiendo(req.yo.id)) return mal(res, 409, 'No estás compartiendo tu viaje');
  const lat = Number(req.body?.lat), lon = Number(req.body?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180)
    return mal(res, 400, 'Posición no válida');

  const prev = db.prepare('SELECT ts FROM positions WHERE user_id = ?').get(req.yo.id);
  if (prev && ahora() - prev.ts < MIN_MS_POSICION) return mal(res, 429, 'Posición demasiado frecuente');

  const vel = Number(req.body?.speed);            // la app la manda en m/s
  db.prepare(`INSERT INTO positions (user_id,lat,lon,speed_kmh,accuracy,ts) VALUES (?,?,?,?,?,?)
              ON CONFLICT(user_id) DO UPDATE SET lat=excluded.lat, lon=excluded.lon,
              speed_kmh=excluded.speed_kmh, accuracy=excluded.accuracy, ts=excluded.ts`)
    .run(req.yo.id, lat, lon, Number.isFinite(vel) ? vel * 3.6 : null,
         Number.isFinite(Number(req.body?.accuracy)) ? Number(req.body.accuracy) : null, ahora());
  res.json({ ok: true });
});

// ─── quién me comparte su viaje ─────────────────────────────────────────────
app.get('/api/friends', sesion, (req, res) => {
  const yo = req.yo.id, t = ahora();
  const filas = db.prepare(`
    SELECT c.owner_id AS id, u.name AS name
    FROM contacts c JOIN users u ON u.id = c.owner_id
    WHERE c.other_id = ? AND c.share = 1 AND c.blocked = 0`).all(yo);

  const mios = new Map(db.prepare('SELECT other_id, blocked FROM contacts WHERE owner_id = ?')
    .all(yo).map(r => [r.other_id, r.blocked]));

  const friends = [];
  for (const f of filas) {
    if (mios.get(f.id)) continue;                        // lo tengo bloqueado
    const s = compartiendo(f.id);
    if (!s) continue;
    const p = db.prepare('SELECT * FROM positions WHERE user_id = ?').get(f.id);
    const ageSec = p ? Math.round((t - p.ts) / 1000) : null;
    friends.push({
      id: f.id, linkId: f.id, name: f.name,
      trainId: s.train_id, trainLabel: s.train_label,
      sharing: { expiresAt: s.expires_at },
      pos: p ? { lat: p.lat, lon: p.lon, ts: p.ts, ageSec, stale: ageSec > STALE_SECONDS,
                 speedKmh: p.speed_kmh, accuracy: p.accuracy } : null,
    });
  }
  res.json({ friends });
});

// ─── chat ────────────────────────────────────────────────────────────────────
const sonContactos = (a, b) =>
  !!db.prepare('SELECT 1 FROM contacts WHERE owner_id=? AND other_id=? AND blocked=0').get(a, b) &&
  !!db.prepare('SELECT 1 FROM contacts WHERE owner_id=? AND other_id=? AND blocked=0').get(b, a);

app.get('/api/chat/:id', sesion, (req, res) => {
  const yo = req.yo.id, otro = req.params.id;
  if (!sonContactos(yo, otro)) return mal(res, 403, 'No es un contacto tuyo');
  const desde = Number(req.query.since) || 0;
  const messages = db.prepare(`
    SELECT id, from_id AS "from", to_id AS "to", text, ts FROM messages
    WHERE ((from_id=? AND to_id=?) OR (from_id=? AND to_id=?)) AND ts > ?
    ORDER BY ts ASC, id ASC LIMIT 300`).all(yo, otro, otro, yo, desde);
  res.json({ messages });
});

app.post('/api/chat/:id', sesion, (req, res) => {
  const yo = req.yo.id, otro = req.params.id;
  if (!sonContactos(yo, otro)) return mal(res, 403, 'No es un contacto tuyo');
  const text = String(req.body?.text ?? '').trim().slice(0, 500);
  if (!text) return mal(res, 400, 'El mensaje está vacío');
  const ts = ahora();
  const r = db.prepare('INSERT INTO messages (from_id,to_id,text,ts,leido) VALUES (?,?,?,?,0)').run(yo, otro, text, ts);
  res.json({ message: { id: r.lastInsertRowid, from: yo, to: otro, text, ts } });
});

app.post('/api/chat/:id/read', sesion, (req, res) => {
  db.prepare('UPDATE messages SET leido = 1 WHERE to_id = ? AND from_id = ?').run(req.yo.id, req.params.id);
  res.json({ ok: true });
});

// ─── avisos al móvil ─────────────────────────────────────────────────────────
app.post('/api/push/register', sesion, (req, res) => {
  const t = String(req.body?.token ?? '').trim();
  if (t) db.prepare('INSERT OR REPLACE INTO push_tokens (token,user_id) VALUES (?,?)').run(t, req.yo.id);
  res.json({ ok: true });
});
app.post('/api/push/unregister', sesion, (req, res) => {
  db.prepare('DELETE FROM push_tokens WHERE token = ?').run(String(req.body?.token ?? '').trim());
  res.json({ ok: true });
});

app.use((_req, res) => mal(res, 404, 'Ruta desconocida'));

// ─── limpieza: nada se queda guardado de más ─────────────────────────────────
setInterval(() => {
  const t = ahora();
  db.prepare('DELETE FROM tokens  WHERE expires < ?').run(t);
  db.prepare('DELETE FROM invites WHERE expires < ?').run(t);
  const caducados = db.prepare('SELECT user_id FROM shares WHERE expires_at < ?').all(t);
  for (const c of caducados) db.prepare('DELETE FROM positions WHERE user_id = ?').run(c.user_id);
  db.prepare('DELETE FROM shares   WHERE expires_at < ?').run(t);
  db.prepare('DELETE FROM messages WHERE ts < ?').run(t - 30 * 864e5);
}, 60_000).unref?.();

app.listen(PUERTO, () => console.log('Servidor de contactos escuchando en el puerto ' + PUERTO));
