// Barbería Pergamino · Cloudflare Worker + D1 (solo D1: sin KV ni R2)
import { FIN_GATED, finGuard, finRoute, finState, finStrip } from './finpin.js';
import { LOY_SCHEMA, loyCredit, loyReconcile, loyDrain, loyRoute } from './loyalty.js';
const TZ = 'America/Argentina/Buenos_Aires';
const J = (s, d, h = {}) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...h } });
const err = (s, m) => Object.assign(new Error(m), { status: s });
const uid = p => p + '_' + crypto.randomUUID().slice(0, 8);
const hm = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const tm = t => +t.slice(0, 2) * 60 + +t.slice(3, 5);
const now = () => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, min: +p.hour * 60 + +p.minute };
};
const rng = d => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() - (x.getUTCDay() + 6) % 7); return { w: x.toISOString().slice(0, 10), m: d.slice(0, 8) + '01' }; };
async function hash(s) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('bp|' + s)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''); }

const SCHEMA = [
`CREATE TABLE IF NOT EXISTS bp_fees (id TEXT PRIMARY KEY,client_id TEXT NOT NULL,appt_id TEXT,amount INTEGER NOT NULL,date TEXT NOT NULL,paid INTEGER NOT NULL DEFAULT 0,paid_date TEXT)`,
`CREATE TABLE IF NOT EXISTS bp_products (id TEXT PRIMARY KEY,name TEXT NOT NULL,description TEXT,price INTEGER NOT NULL,stock INTEGER NOT NULL DEFAULT 0,track INTEGER NOT NULL DEFAULT 1,low INTEGER NOT NULL DEFAULT 3,comm_pct INTEGER NOT NULL DEFAULT 0,photo TEXT,active INTEGER NOT NULL DEFAULT 1)`,
`CREATE TABLE IF NOT EXISTS bp_items (id TEXT PRIMARY KEY,appt_id TEXT NOT NULL,product_id TEXT NOT NULL,name TEXT NOT NULL,qty INTEGER NOT NULL,price INTEGER NOT NULL,comm_pct INTEGER NOT NULL DEFAULT 0,held INTEGER NOT NULL DEFAULT 0)`,
`CREATE INDEX IF NOT EXISTS bp_items_a ON bp_items(appt_id)`,
`CREATE TABLE IF NOT EXISTS bp_images (id TEXT PRIMARY KEY,mime TEXT NOT NULL,data TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
`CREATE TABLE IF NOT EXISTS bp_notif (id TEXT PRIMARY KEY,staff_id TEXT NOT NULL,kind TEXT NOT NULL DEFAULT 'turno',body TEXT NOT NULL,seen INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,pushed INTEGER NOT NULL DEFAULT 0,title TEXT)`,
`CREATE INDEX IF NOT EXISTS bp_notif_s ON bp_notif(staff_id,seen)`,
`CREATE TABLE IF NOT EXISTS bp_blocks (id TEXT PRIMARY KEY,staff_id TEXT,d1 TEXT NOT NULL,d2 TEXT NOT NULL,t1 TEXT,t2 TEXT,note TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
`CREATE TABLE IF NOT EXISTS bp_limits (k TEXT PRIMARY KEY,n INTEGER NOT NULL DEFAULT 0,t INTEGER NOT NULL)`,
`CREATE TABLE IF NOT EXISTS bp_settings (k TEXT PRIMARY KEY,v TEXT NOT NULL)`,
`CREATE TABLE IF NOT EXISTS bp_staff (id TEXT PRIMARY KEY,name TEXT NOT NULL,role TEXT NOT NULL,pin_hash TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1)`,
`CREATE TABLE IF NOT EXISTS bp_services (id TEXT PRIMARY KEY,name TEXT NOT NULL,price INTEGER NOT NULL,duration INTEGER NOT NULL)`,
`CREATE TABLE IF NOT EXISTS bp_clients (id TEXT PRIMARY KEY,name TEXT NOT NULL,whatsapp TEXT NOT NULL,birthday TEXT,visits INTEGER NOT NULL DEFAULT 0,no_shows INTEGER NOT NULL DEFAULT 0,total_spent INTEGER NOT NULL DEFAULT 0,last_visit TEXT)`,
`CREATE TABLE IF NOT EXISTS bp_appts (id TEXT PRIMARY KEY,client_id TEXT NOT NULL,staff_id TEXT NOT NULL,service_id TEXT NOT NULL,service_name TEXT NOT NULL,price INTEGER NOT NULL,duration INTEGER NOT NULL,date TEXT NOT NULL,time TEXT NOT NULL DEFAULT '',kind TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',pay TEXT,amount INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
`CREATE TABLE IF NOT EXISTS bp_expenses (id TEXT PRIMARY KEY,date TEXT NOT NULL,concept TEXT NOT NULL,amount INTEGER NOT NULL)`,
`CREATE TABLE IF NOT EXISTS bp_payouts (id TEXT PRIMARY KEY,staff_id TEXT NOT NULL,date TEXT NOT NULL,amount INTEGER NOT NULL)`,
`CREATE TABLE IF NOT EXISTS bp_promos (id TEXT PRIMARY KEY,title TEXT NOT NULL,pct INTEGER NOT NULL,service_id TEXT,start TEXT NOT NULL,end TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1,kind TEXT NOT NULL DEFAULT 'pct')`,
`CREATE TABLE IF NOT EXISTS bp_subs (id TEXT PRIMARY KEY,role TEXT NOT NULL,ref TEXT NOT NULL,endpoint TEXT NOT NULL,p256dh TEXT NOT NULL,auth TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE(endpoint,role,ref))`,
`CREATE INDEX IF NOT EXISTS bp_subs_r ON bp_subs(role,ref)`,
`CREATE TABLE IF NOT EXISTS bp_recurring (id TEXT PRIMARY KEY,concept TEXT NOT NULL,category TEXT,amount INTEGER NOT NULL,day INTEGER NOT NULL,pay TEXT,active INTEGER NOT NULL DEFAULT 1,last_month TEXT)`,
`CREATE TABLE IF NOT EXISTS bp_audit (id TEXT PRIMARY KEY,at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,staff_id TEXT,staff_name TEXT,action TEXT NOT NULL,detail TEXT)`,
`CREATE TABLE IF NOT EXISTS bp_cash (date TEXT PRIMARY KEY,expected INTEGER NOT NULL,counted INTEGER NOT NULL,diff INTEGER NOT NULL,staff_id TEXT,staff_name TEXT,at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
`CREATE TABLE IF NOT EXISTS bp_sessions (token TEXT PRIMARY KEY,staff_id TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
`CREATE INDEX IF NOT EXISTS bp_appts_ds ON bp_appts(date,status)`,
`CREATE INDEX IF NOT EXISTS bp_appts_sd ON bp_appts(staff_id,date)`,
`CREATE INDEX IF NOT EXISTS bp_appts_c ON bp_appts(client_id)`,
`CREATE INDEX IF NOT EXISTS bp_appts_pend ON bp_appts(date) WHERE status='pending'`,
`CREATE INDEX IF NOT EXISTS bp_items_held ON bp_items(appt_id) WHERE held=1`,
`CREATE INDEX IF NOT EXISTS bp_items_p ON bp_items(product_id)`,
`CREATE INDEX IF NOT EXISTS bp_fees_c ON bp_fees(client_id,paid)`,
`CREATE INDEX IF NOT EXISTS bp_fees_pd ON bp_fees(paid_date)`,
`CREATE INDEX IF NOT EXISTS bp_exp_d ON bp_expenses(date)`,
`CREATE INDEX IF NOT EXISTS bp_pay_d ON bp_payouts(date)`,
];
SCHEMA.push(...LOY_SCHEMA); // módulo de fidelización (loyalty.js)

const NEW_SERVICES = [['s1', 'Corte de cabello', 15000, 20, 'Corte a tu estilo', 'corte', 0], ['s2', 'Barba', 15000, 15, 'Afeitado contemporáneo', 'barba', 0], ['s3', 'Corte y barba', 17000, 20, 'Corte a tu estilo + afeitado contemporáneo', 'barba', 0], ['s4', 'Corte, barba y lavado', 22000, 30, 'Corte + afeitado contemporáneo + lavado', 'lavado', 0], ['s5', 'Servicio completo', 28000, 40, 'Corte, afeitado tradicional con toallas al vapor y lavado', 'afeitado', 0], ['s6', 'Tratamiento facial', 18000, 20, 'Mascarilla con vapor', 'facial', 1]]; // Precios de ejemplo: se cambian desde Gestión
// Subí este valor cada vez que agregues una tabla, columna, índice o dato inicial en init(): así se vuelve a correr una vez.
const SCHEMA_V = 'v11-finpin';
let ready = false;
async function init(db) {
  if (ready) return;
  // Camino rápido: si la base ya está al día, una sola consulta alcanza (antes eran ~35 en cada arranque en frío).
  if (await db.prepare("SELECT v FROM bp_settings WHERE k='schema_v'").first().then(r => !!r && r.v === SCHEMA_V, () => false)) { ready = true; return; }
  await db.batch(SCHEMA.map(s => db.prepare(s)));
  // v9: varios contactos pueden compartir WhatsApp (padre e hijo). SQLite no permite sacar un UNIQUE: se rearma la tabla (todo en una sola transacción) y antes queda una copia.
  const cdef = await db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='bp_clients'").first();
  if (cdef && /whatsapp\s+TEXT\s+UNIQUE/i.test(cdef.sql)) {
    const ddl = cdef.sql.replace(/whatsapp\s+TEXT\s+UNIQUE\s+NOT\s+NULL/i, 'whatsapp TEXT NOT NULL').replace(/CREATE TABLE\s+"?bp_clients"?/i, 'CREATE TABLE bp_clients_n');
    await db.batch([db.prepare('CREATE TABLE IF NOT EXISTS bk_20261028_clients AS SELECT * FROM bp_clients'), db.prepare('DROP TABLE IF EXISTS bp_clients_n'), db.prepare(ddl), db.prepare('INSERT INTO bp_clients_n SELECT * FROM bp_clients'), db.prepare('DROP TABLE bp_clients'), db.prepare('ALTER TABLE bp_clients_n RENAME TO bp_clients')]);
  }
  await db.prepare('CREATE INDEX IF NOT EXISTS bp_clients_w ON bp_clients(substr(whatsapp,-10))').run().catch(() => {});
  await db.prepare("INSERT OR IGNORE INTO bp_clients(id,name,whatsapp) VALUES('c_mostrador','Venta en mostrador','mostrador')").run();
  await db.prepare('ALTER TABLE bp_appts ADD COLUMN reminded INTEGER NOT NULL DEFAULT 0').run().catch(() => {});
  await db.prepare('ALTER TABLE bp_sessions ADD COLUMN fin_until INTEGER NOT NULL DEFAULT 0').run().catch(() => {}); // PIN de Finanzas: hasta cuándo está desbloqueada esta sesión
  // Sincronización con el sistema de Santi: de dónde viene el turno y su id/versión allá.
  await db.prepare('ALTER TABLE bp_appts ADD COLUMN ext_src TEXT').run().catch(() => {});
  await db.prepare('ALTER TABLE bp_appts ADD COLUMN ext_id TEXT').run().catch(() => {});
  await db.prepare('ALTER TABLE bp_appts ADD COLUMN ext_rev INTEGER').run().catch(() => {});
  await db.prepare('CREATE UNIQUE INDEX IF NOT EXISTS bp_appts_ext ON bp_appts(ext_src,ext_id) WHERE ext_src IS NOT NULL').run().catch(() => {});
  await db.prepare('CREATE TABLE IF NOT EXISTS bp_tomb (ext_id TEXT PRIMARY KEY,t INTEGER NOT NULL)').run().catch(() => {});
  // Un mismo cliente no puede tener dos turnos con el mismo barbero, día y hora (pendientes o hechos): cierra los duplicados por pedidos simultáneos. Si hubiera duplicados viejos, no se crea hasta borrarlos.
  await db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS bp_appts_uq ON bp_appts(client_id,staff_id,date,time) WHERE kind='turno' AND status IN ('pending','done') AND ext_src IS NULL").run().catch(() => {});
  // Cola de salida hacia el sistema de Santi: todo turno nuevo (o reasignado a alguien) del local; al enviar solo pasan los de Santi.
  await db.prepare("CREATE TABLE IF NOT EXISTS bp_sync_out (appt_id TEXT PRIMARY KEY,estado TEXT NOT NULL DEFAULT 'pendiente',intentos INTEGER NOT NULL DEFAULT 0,proximo INTEGER NOT NULL DEFAULT 0,ultimo_error TEXT,t INTEGER NOT NULL DEFAULT 0)").run();
  await db.prepare("CREATE TRIGGER IF NOT EXISTS bp_sync_ai AFTER INSERT ON bp_appts WHEN NEW.kind='turno' AND NEW.ext_src IS NULL AND NEW.staff_id<>'' BEGIN INSERT INTO bp_sync_out(appt_id,t) VALUES(NEW.id,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)) ON CONFLICT(appt_id) DO UPDATE SET estado='pendiente',intentos=0,proximo=0,ultimo_error=NULL,t=excluded.t; END").run().catch(() => {});
  await db.prepare("CREATE TRIGGER IF NOT EXISTS bp_sync_au AFTER UPDATE OF staff_id ON bp_appts WHEN NEW.kind='turno' AND NEW.ext_src IS NULL AND NEW.staff_id<>'' AND NEW.staff_id IS NOT OLD.staff_id BEGIN INSERT INTO bp_sync_out(appt_id,t) VALUES(NEW.id,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)) ON CONFLICT(appt_id) DO UPDATE SET estado='pendiente',intentos=0,proximo=0,ultimo_error=NULL,t=excluded.t; END").run().catch(() => {});
  // Avisos push: los avisos que ya existían se marcan como enviados para no mandar de golpe el historial viejo.
  if (await db.prepare('ALTER TABLE bp_notif ADD COLUMN pushed INTEGER NOT NULL DEFAULT 0').run().then(() => true, () => false)) await db.prepare('UPDATE bp_notif SET pushed=1').run();
  await db.prepare('ALTER TABLE bp_notif ADD COLUMN title TEXT').run().catch(() => {});
  await db.prepare('DROP TABLE IF EXISTS bp_push').run().catch(() => {});
  await db.prepare('ALTER TABLE bp_promos ADD COLUMN message TEXT').run().catch(() => {});
  await db.prepare('ALTER TABLE bp_clients ADD COLUMN notes TEXT').run().catch(() => {});
  await db.prepare('ALTER TABLE bp_services ADD COLUMN description TEXT').run().catch(() => {});
  await db.prepare('ALTER TABLE bp_services ADD COLUMN photo TEXT').run().catch(() => {});
  await db.prepare('ALTER TABLE bp_services ADD COLUMN online INTEGER NOT NULL DEFAULT 1').run().catch(() => {});
  await db.prepare('ALTER TABLE bp_services ADD COLUMN addon INTEGER NOT NULL DEFAULT 0').run().catch(() => {});
  await db.prepare('ALTER TABLE bp_services ADD COLUMN addon_to TEXT').run().catch(() => {});
  await db.prepare('ALTER TABLE bp_appts ADD COLUMN extras TEXT').run().catch(() => {});
  await db.prepare('ALTER TABLE bp_appts ADD COLUMN prod_total INTEGER NOT NULL DEFAULT 0').run().catch(() => {});
  await db.prepare('ALTER TABLE bp_appts ADD COLUMN prod_comm INTEGER NOT NULL DEFAULT 0').run().catch(() => {});
  await db.prepare('ALTER TABLE bp_expenses ADD COLUMN category TEXT').run().catch(() => {});
  await db.prepare('ALTER TABLE bp_staff ADD COLUMN comm INTEGER').run().catch(() => {});
  await db.prepare('ALTER TABLE bp_fees ADD COLUMN pay TEXT').run().catch(() => {});
  await db.prepare('ALTER TABLE bp_expenses ADD COLUMN pay TEXT').run().catch(() => {});
  await db.prepare('ALTER TABLE bp_products ADD COLUMN cost INTEGER NOT NULL DEFAULT 0').run().catch(() => {});
  await db.prepare('ALTER TABLE bp_items ADD COLUMN cost INTEGER NOT NULL DEFAULT 0').run().catch(() => {});
  await db.prepare("ALTER TABLE bp_promos ADD COLUMN kind TEXT NOT NULL DEFAULT 'pct'").run().catch(() => {});
  const n = await db.prepare('SELECT COUNT(*) n FROM bp_staff').first();
  if (!n.n) { // Datos de ejemplo: se cambian desde la app cuando lleguen los reales
    const q = [];
    for (const [id, name, role, pin] of [['t_owner', 'Fausto', 'owner', '1234'], ['t_b1', 'Eric', 'barber', '1111'], ['t_b2', 'Santino', 'barber', '2222'], ['t_b3', 'Santino E.', 'barber', '3333'], ['t_b4', 'Ale', 'barber', '4444']])
      q.push(db.prepare('INSERT INTO bp_staff(id,name,role,pin_hash) VALUES(?,?,?,?)').bind(id, name, role, await hash(pin)));
    for (const [id, name, price, dur, desc, ph, add] of NEW_SERVICES)
      q.push(db.prepare('INSERT INTO bp_services(id,name,price,duration,description,photo,addon) VALUES(?,?,?,?,?,?,?)').bind(id, name, price, dur, desc, 'static-' + ph, add));
    const day = [['08:00', '21:00']];
    q.push(db.prepare('INSERT INTO bp_settings(k,v) VALUES(?,?),(?,?),(?,?),(?,?),(?,?),(?,?),(?,?)').bind('name', 'Fausto Furlano Buti Barber Shop', 'commission', '50', 'schedule', JSON.stringify({ 1: day, 2: day, 3: day, 4: day, 5: day, 6: day }), 'address', 'Av. de Mayo 545, Pergamino', 'instagram', 'fausto_furlano', 'phone', '+54 9 2477 581140', 'book_days', '3'));
    await db.batch(q);
  }
  if (!(await db.prepare("SELECT v FROM bp_settings WHERE k='seed_media'").first())) { // Fotos de servicios y productos de Fausto (una sola vez)
    const q = [];
    for (const [id, , , , , f] of NEW_SERVICES)
      q.push(db.prepare("UPDATE bp_services SET photo=? WHERE id=? AND (photo IS NULL OR photo='')").bind('static-' + f, id));
    if (!(await db.prepare('SELECT COUNT(*) n FROM bp_products').first()).n)
      for (const [id, name, desc, f] of [['pr_balsamo', 'Bálsamo para barba', 'Hidratación profunda y fijación ligera · 100 ml', 'balsamo'], ['pr_cera', 'Cera pomada mate', 'Fijación fuerte, acabado natural · 100 ml', 'cera'], ['pr_gel', 'Gel estilizador', 'Fijación extra fuerte, efecto mojado · 100 ml', 'gel']]) // Inactivos hasta cargar precio y stock
        q.push(db.prepare('INSERT INTO bp_products(id,name,description,price,stock,track,low,comm_pct,photo,active) VALUES(?,?,?,?,?,?,?,?,?,?)').bind(id, name, desc, 0, 0, 1, 3, 0, 'static-' + f, 0));
    q.push(db.prepare("INSERT OR REPLACE INTO bp_settings(k,v) VALUES('seed_media','1')"));
    await db.batch(q);
  }
  if (!(await db.prepare("SELECT v FROM bp_settings WHERE k='svc_v3'").first())) { // Servicios reales de Fausto: solo si siguen siendo los de ejemplo sin tocar y no hay turnos
    const SETS = [{ s1: 'Barba', s2: 'Corte de cabello + barba', s3: 'Corte de cabello + barba + lavado', s4: 'Corte de cabello + barba + afeitado tradicional + lavado', s5: 'Tratamiento facial' }, { s1: 'Corte de cabello', s2: 'Corte + barba + lavado', s3: 'Corte + afeitado tradicional + lavado', s4: 'Barba contemporánea', s5: 'Barba tradicional' }];
    const cur = (await db.prepare('SELECT id,name FROM bp_services').all()).results;
    const used = (await db.prepare('SELECT COUNT(*) n FROM bp_appts').first()).n;
    const q = [];
    if (!used && cur.length === 5 && SETS.some(o => cur.every(r => o[r.id] === r.name))) {
      q.push(db.prepare('DELETE FROM bp_services'));
      for (const [id, name, price, dur, desc, ph, add] of NEW_SERVICES)
        q.push(db.prepare('INSERT INTO bp_services(id,name,price,duration,description,photo,addon) VALUES(?,?,?,?,?,?,?)').bind(id, name, price, dur, desc, 'static-' + ph, add));
    }
    q.push(db.prepare("INSERT OR REPLACE INTO bp_settings(k,v) VALUES('svc_v3','1')"));
    await db.batch(q);
  }
  if (!(await db.prepare("SELECT v FROM bp_settings WHERE k='svc_v4'").first())) { // Reparación única: falta "Corte de cabello", o servicios sin descripción / con foto de otro servicio (bases creadas con versiones anteriores)
    const norm = x => String(x || '').trim().toLowerCase();
    const MEDIA = {};
    for (const [, name, , , desc, ph] of NEW_SERVICES) MEDIA[norm(name)] = [desc, ph];
    Object.assign(MEDIA, { 'corte de cabello + barba': MEDIA['corte y barba'], 'corte de cabello + barba + lavado': MEDIA['corte, barba y lavado'], 'corte + barba + lavado': MEDIA['corte, barba y lavado'], 'corte de cabello + barba + afeitado tradicional + lavado': MEDIA['servicio completo'], 'corte + afeitado tradicional + lavado': MEDIA['servicio completo'], 'barba contemporánea': MEDIA['barba'] });
    const q = [], rows = (await db.prepare('SELECT id,name,description,photo FROM bp_services').all()).results;
    if (!rows.some(r => norm(r.name) === 'corte de cabello')) {
      const [, name, price, dur, desc, ph] = NEW_SERVICES[0];
      q.push(db.prepare('INSERT INTO bp_services(id,name,price,duration,description,photo,online,addon) VALUES(?,?,?,?,?,?,1,0)').bind(uid('s'), name, price, dur, desc, 'static-' + ph));
    }
    for (const r of rows) {
      const m = MEDIA[norm(r.name)];
      if (!m) continue;
      const desc = r.description || m[0], photo = !r.photo || /^static-/.test(r.photo) ? 'static-' + m[1] : r.photo; // las fotos subidas por el dueño no se tocan
      if (desc !== r.description || photo !== r.photo) q.push(db.prepare('UPDATE bp_services SET description=?,photo=? WHERE id=?').bind(desc, photo, r.id));
    }
    q.push(db.prepare("INSERT OR REPLACE INTO bp_settings(k,v) VALUES('svc_v4','1')"));
    await db.batch(q);
  }
  await db.prepare("INSERT OR REPLACE INTO bp_settings(k,v) VALUES('schema_v',?)").bind(SCHEMA_V).run();
  ready = true;
}

const cfg = async db => Object.fromEntries((await db.prepare('SELECT k,v FROM bp_settings').all()).results.map(r => [r.k, r.v]));
const who = async (req, db) => { const t = (req.headers.get('cookie') || '').match(/bp_s=([\w-]+)/)?.[1]; return t ? db.prepare('SELECT s.id,s.name,s.role FROM bp_sessions x JOIN bp_staff s ON s.id=x.staff_id WHERE x.token=? AND s.active=1').bind(t).first() : null; };

const MIN = 60000, DN = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const ipOf = req => req.headers.get('cf-connecting-ip') || 'x';
const norm = s => String(s || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');
const WEAK = ['0000', '1111', '2222', '3333', '4444', '5555', '6666', '7777', '8888', '9999', '1234', '4321', '1212'];
const pinRule = p => { if (!/^\d{4}$/.test(p)) throw err(400, 'El PIN tiene que ser de 4 números'); };
const delApptRow = async (db, me, a) => { // borra un turno de cualquier estado y deja todo en orden (stock, caja del cliente, contadores)
    const its = (await db.prepare('SELECT product_id,qty,held FROM bp_items WHERE appt_id=?').bind(a.id).all()).results, done = a.status === 'done';
    await db.batch([
      ...its.filter(i => i.held).map(i => db.prepare('UPDATE bp_products SET stock=stock+? WHERE id=?').bind(i.qty, i.product_id)),
      db.prepare('DELETE FROM bp_items WHERE appt_id=?').bind(a.id),
      db.prepare('DELETE FROM bp_sync_out WHERE appt_id=?').bind(a.id),
      db.prepare('DELETE FROM bp_appts WHERE id=?').bind(a.id),
      ...(done ? [db.prepare("UPDATE bp_clients SET visits=MAX(visits-1,0),total_spent=MAX(total_spent-?,0),last_visit=(SELECT MAX(date) FROM bp_appts WHERE client_id=? AND status='done' AND kind IN('turno','fila')) WHERE id=?").bind((a.amount || 0) + (a.prod_total || 0), a.client_id, a.client_id)] : []),
      ...(a.status === 'no_show' ? [db.prepare('UPDATE bp_clients SET no_shows=MAX(no_shows-1,0) WHERE id=?').bind(a.client_id)] : [])]);
    await audit(db, me, 'Borró un turno', `${a.cname} · ${fd(a.date)} ${a.time || ''} · ${a.service_name} · ${a.status}`);
};
const weakPin = async (db, id) => { const s = await db.prepare('SELECT pin_hash FROM bp_staff WHERE id=?').bind(id).first(); for (const p of ['1234', '1111', '2222', '3333', '4444']) if (s && s.pin_hash === await hash(p)) return true; return false; };
// Límite de intentos: lockCheck corta si ya se llegó al máximo dentro de la ventana; lockHit suma un intento; lockClear lo borra.
const LIMITS = false; // false = límite de intentos DESACTIVADO (PIN, recuperación, cambio de PIN y anti-spam de reservas). Poné true para reactivarlo. (PIN, recuperación, cambio de PIN y anti-spam de reservas). Poné true para reactivarlo.
async function lockCheck(db, k, max, win) { if (!LIMITS) return; const r = await db.prepare('SELECT n,t FROM bp_limits WHERE k=?').bind(k).first(), left = r ? r.t + win - Date.now() : 0; if (r && left > 0 && r.n >= max) throw err(429, `Demasiados intentos. Probá de nuevo en ${Math.ceil(left / MIN)} min.`); }
async function lockHit(db, k, win) { if (!LIMITS) return; const r = await db.prepare('SELECT n,t FROM bp_limits WHERE k=?').bind(k).first(); if (!r || Date.now() - r.t >= win) await db.prepare('INSERT OR REPLACE INTO bp_limits(k,n,t) VALUES(?,1,?)').bind(k, Date.now()).run(); else await db.prepare('UPDATE bp_limits SET n=n+1 WHERE k=?').bind(k).run(); }
const lockClear = (db, k) => db.prepare('DELETE FROM bp_limits WHERE k=?').bind(k).run();
async function spamCheck(req, db, B, kind) {
  // campo trampa: si el autocompletado lo llena con nombre/teléfono/mail se ignora; solo se rechaza si parece un link
  const hpv = String(B.website || '').trim();
  if (hpv && (/https?:\/\/|www\./i.test(hpv) || !hpv.includes('@') && /\.[a-z]{2,}(\/|\?|$)/i.test(hpv))) throw err(400, 'Solicitud inválida');
  const k = 'book|' + await hash(ipOf(req));
  await lockCheck(db, k, 15, 10 * MIN); await lockHit(db, k, 10 * MIN);
  const w = String(B.whatsapp || '').replace(/\D/g, '').slice(-10);
  if (kind === 'turno' && w.length >= 8) {
    const pend = (await db.prepare("SELECT c.name n FROM bp_appts a JOIN bp_clients c ON c.id=a.client_id WHERE substr(c.whatsapp,-10)=? AND a.kind='turno' AND a.status='pending' AND a.date>=?").bind(w, now().date).all()).results; // el tope de 3 es por persona (mismo nombre): un papá puede sacar turnos para su hijo con el mismo número
    if (pend.filter(r => sameName(r.n, B.name)).length >= 3) throw err(429, 'Ya tenés 3 turnos reservados. Cancelá uno para sacar otro.');
  }
}
async function dateOk(db, d) {
  const n = now(), days = +(await cfg(db)).book_days || 3, max = new Date(n.date + 'T12:00:00Z'); max.setUTCDate(max.getUTCDate() + days - 1);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d || '') || d < n.date || d > max.toISOString().slice(0, 10)) throw err(400, 'Fecha inválida');
}

const isDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
const dateAdd = (d, k) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + k); return x.toISOString().slice(0, 10); };
// Efectivo que debería haber en la caja un día cualquiera (turnos hechos en efectivo + cobros de cancelaciones − gastos en efectivo) y su cierre si ya existe.
const cashDay = async (db, date) => {
  const [a, f, o, c] = await db.batch([
    db.prepare("SELECT COALESCE(SUM(amount+prod_total),0) t FROM bp_appts WHERE status='done' AND pay='efectivo' AND date=?").bind(date),
    db.prepare("SELECT COALESCE(SUM(amount),0) t FROM bp_fees WHERE paid=1 AND COALESCE(pay,'efectivo')='efectivo' AND paid_date=?").bind(date),
    db.prepare("SELECT COALESCE(SUM(amount),0) t FROM bp_expenses WHERE date=? AND pay='efectivo'").bind(date),
    db.prepare('SELECT * FROM bp_cash WHERE date=?').bind(date)]);
  const inn = a.results[0].t + f.results[0].t, out = o.results[0].t;
  return { date, in: inn, out, expected: inn - out, closed: c.results[0] || null };
};
const cashDate = (B, n) => { const d = B.date ? String(B.date) : n.date; if (!isDate(d)) throw err(400, 'Elegí un día válido'); if (d > n.date) throw err(400, 'No se puede cerrar la caja de un día que todavía no llegó'); if (d < dateAdd(n.date, -90)) throw err(400, 'Solo se puede cerrar la caja de los últimos 90 días'); return d; };
const isTime = t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t || '');
const addD = (d, k) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + k); return x.toISOString().slice(0, 10); };
const fd = d => d.slice(8) + '/' + d.slice(5, 7);
// Los turnos que quedaron pendientes de días anteriores pasan a "No se registró" (no cuentan como cobro ni como falta del cliente).

const blocksFor = async (db, date, staff) => (await db.prepare('SELECT * FROM bp_blocks WHERE d1<=? AND d2>=? AND (staff_id IS NULL OR staff_id=?)').bind(date, date, staff).all()).results;
const hits = (b, m, dur) => !b.t1 || (m < tm(b.t2) && tm(b.t1) < m + dur);
async function conflicts(db, staff, date, time, dur, exclude) {
  const m = tm(time), sch = JSON.parse((await cfg(db)).schedule), dow = new Date(date + 'T12:00:00Z').getUTCDay();
  const busy = (await db.prepare("SELECT time,duration FROM bp_appts WHERE staff_id=? AND date=? AND kind='turno' AND status IN('pending','done') AND id!=?").bind(staff, date, exclude || '').all()).results;
  return { overlap: busy.some(x => m < tm(x.time) + x.duration && tm(x.time) < m + dur), blocked: (await blocksFor(db, date, staff)).some(b => hits(b, m, dur)), outside: !(sch[dow] || []).some(([a, b]) => m >= tm(a) && m + dur <= tm(b)) };
}
// Choque con otro turno: siempre error. Bloqueo u horario fuera de atención: error "blando" que el panel puede confirmar con force.
function slotRules(c, force) {
  if (c.overlap) throw err(409, 'Ese barbero ya tiene un turno en ese horario');
  if (!force && c.blocked) throw Object.assign(err(409, 'Ese horario está bloqueado.'), { soft: true });
  if (!force && c.outside) throw Object.assign(err(409, 'Ese horario está fuera del horario de atención.'), { soft: true });
}
const notifyClient = async (env, db, wa, title, body) => { const w = String(wa || '').replace(/\D/g, '').slice(-10); if (w.length < 8) return; return pushToRef(env, db, 'client', w, { title, body, url: '/reservar/mis-turnos.html', tag: 'c' + Date.now() }); };

const money = n => '$' + new Intl.NumberFormat('es-AR').format(Math.round(n || 0));
async function summaryData(db, date) {
  const one = (sql, ...a) => db.prepare(sql).bind(...a).first();
  const d = await one("SELECT COUNT(CASE WHEN kind!='venta' THEN 1 END) n,COALESCE(SUM(amount+prod_total),0) t,COALESCE(SUM(CASE WHEN pay='efectivo' THEN amount+prod_total ELSE 0 END),0) ef,COALESCE(SUM(CASE WHEN pay='transferencia' THEN amount+prod_total ELSE 0 END),0) tr FROM bp_appts WHERE status='done' AND date=?", date);
  const cnt = async st => (await one('SELECT COUNT(*) n FROM bp_appts WHERE status=? AND date=?', st, date)).n;
  const open = (await one("SELECT COUNT(*) n FROM bp_appts WHERE status='pending' AND date=?", date)).n, tom = (await one("SELECT COUNT(*) n FROM bp_appts WHERE status='pending' AND kind='turno' AND date=?", addD(date, 1))).n;
  const by = (await db.prepare("SELECT s.name,COUNT(CASE WHEN a.kind!='venta' THEN 1 END) n,SUM(a.amount+a.prod_total) t FROM bp_appts a JOIN bp_staff s ON s.id=a.staff_id WHERE a.status='done' AND a.date=? GROUP BY s.id ORDER BY t DESC").bind(date).all()).results;
  const pu = await one("SELECT COALESCE(SUM(i.qty),0) u,COALESCE(SUM(i.qty*i.price),0) t FROM bp_items i JOIN bp_appts a ON a.id=i.appt_id WHERE a.status='done' AND a.date=?", date);
  return { date, n: d.n, total: d.t, ef: d.ef, tr: d.tr, by, products: { u: pu.u, t: pu.t }, cancelled: await cnt('cancelled'), noShow: await cnt('no_show'), open, tomorrow: tom };
}
function summaryText(s) {
  const L = [`Resumen del ${fd(s.date)}`, s.n ? `${s.n} servicio${s.n === 1 ? '' : 's'} · ${money(s.total)}` : 'Hoy no se registraron servicios'];
  if (s.n) L.push(`Efectivo ${money(s.ef)} · Transferencia ${money(s.tr)}`);
  if (s.by.length) L.push(s.by.map(x => `${x.name} ${x.n} (${money(x.t)})`).join(' · '));
  if (s.products.u) L.push(`Productos: ${s.products.u} unidad${s.products.u === 1 ? '' : 'es'} · ${money(s.products.t)}`);
  L.push(`Cancelados ${s.cancelled} · No asistió ${s.noShow} · Sin cerrar ${s.open}`);
  L.push(`Mañana: ${s.tomorrow} turno${s.tomorrow === 1 ? '' : 's'}`);
  return L.join('\n');
}

// Adicionales (ej. Tratamiento facial): se suman al servicio elegido, con su precio y su duración. Online solo los marcados como reservables.
async function withExtras(db, s, ids, mainId, staff) {
  ids = [...new Set(Array.isArray(ids) ? ids.filter(x => typeof x === 'string' && /^\w+$/.test(x)) : [])].slice(0, 5);
  if (!ids.length) return { ...s, extras: [] };
  const rows = (await db.prepare(`SELECT * FROM bp_services WHERE addon=1 ${staff ? '' : 'AND online=1'} AND id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all()).results;
  if (rows.length !== ids.length) throw err(400, 'Adicional inválido');
  for (const r of rows) if (r.addon_to && !r.addon_to.split(',').includes(mainId)) throw err(400, `${r.name} no se puede sumar a ese servicio`);
  return { ...s, name: s.name + ' + ' + rows.map(r => r.name).join(' + '), price: s.price + rows.reduce((t, r) => t + r.price, 0), duration: s.duration + rows.reduce((t, r) => t + r.duration, 0), extras: rows.map(r => ({ id: r.id, name: r.name, price: r.price, duration: r.duration })) };
}
const exJson = s => s.extras && s.extras.length ? JSON.stringify(s.extras) : null;
async function pubSvc(db, id, guest, extras) { const s0 = await svcOf(db, id); return withExtras(db, two(s0, { guest }), extras, s0.id); }

// ---- Productos y stock: el stock se descuenta al reservar y vuelve si el turno se cancela, el cliente no viene o queda "No se registró".
const DEAD = "('cancelled','no_show','unrecorded')";
const releaseDeadStmts = db => [
  db.prepare(`UPDATE bp_products SET stock=stock+COALESCE((SELECT SUM(i.qty) FROM bp_items i JOIN bp_appts a ON a.id=i.appt_id WHERE i.product_id=bp_products.id AND i.held=1 AND a.status IN ${DEAD}),0) WHERE id IN (SELECT i.product_id FROM bp_items i JOIN bp_appts a ON a.id=i.appt_id WHERE i.held=1 AND a.status IN ${DEAD})`),
  db.prepare(`UPDATE bp_items SET held=0 WHERE held=1 AND appt_id IN (SELECT id FROM bp_appts WHERE status IN ${DEAD})`)];
const releaseDead = db => db.batch(releaseDeadStmts(db));
const closeOldStmts = db => [db.prepare("UPDATE bp_appts SET status='unrecorded' WHERE status='pending' AND date<?").bind(now().date), ...releaseDeadStmts(db)];
const closeOld = db => db.batch(closeOldStmts(db));
// Lecturas (/boot, /agenda): el cierre pesado corre como mucho 1 vez cada 10 min por instancia (el cron ya lo hace igual).
// Devuelve siempre 3 sentencias para no mover los índices de resultados; las "livianas" no leen filas.
let lastClose = 0;
const closeOldRead = db => { const t = Date.now(); if (t - lastClose < 600000) return [db.prepare('SELECT 1'), db.prepare('SELECT 1'), db.prepare('SELECT 1')]; lastClose = t; return closeOldStmts(db); };
async function holdBack(db, apptId) { // un turno "No se registró" que en realidad se hizo: vuelve a descontar
  const its = (await db.prepare('SELECT i.id,i.product_id,i.qty,p.track FROM bp_items i JOIN bp_products p ON p.id=i.product_id WHERE i.appt_id=? AND i.held=0').bind(apptId).all()).results;
  for (const i of its) if (i.track) { await db.prepare('UPDATE bp_products SET stock=MAX(stock-?,0) WHERE id=?').bind(i.qty, i.product_id).run(); await db.prepare('UPDATE bp_items SET held=1 WHERE id=?').bind(i.id).run(); }
}
const prodSum = rows => rows.reduce((t, r) => t + r.qty * r.price, 0);
const itemsText = rows => rows.map(r => `${r.qty} × ${r.name}`).join(', ');
const itemStmts = (db, apptId, rows) => rows.map(r => db.prepare('INSERT INTO bp_items(id,appt_id,product_id,name,qty,price,comm_pct,held,cost) VALUES(?,?,?,?,?,?,?,?,?)').bind(uid('i'), apptId, r.product_id, r.name, r.qty, r.price, r.comm_pct, r.held, r.cost || 0));
// Anti-duplicados: si el mismo pedido llega dos veces seguidas (doble toque, reintento, dos pestañas) devuelve el turno ya cargado en vez de crear otro.
const dupAppt = async (db, wa, where, binds, secs, sts = "'pending'") => { const nm = wa && typeof wa === 'object' ? wa.name : null, w = wa && typeof wa === 'object' ? wa.wa : wa; const rows = (await db.prepare(`SELECT a.id,a.status,c.name cname FROM bp_appts a JOIN bp_clients c ON c.id=a.client_id WHERE substr(c.whatsapp,-10)=? AND a.status IN (${sts}) ${secs ? "AND a.created_at >= datetime('now', ?)" : ''} AND ${where} LIMIT 20`).bind(String(w || '').replace(/\D/g, '').slice(-10), ...(secs ? [`-${secs} seconds`] : []), ...binds).all()).results; return (nm == null ? rows[0] : rows.find(r => sameName(r.cname, nm))) || null; }; // secs=0 → sin ventana de tiempo (cualquier turno ya cargado cuenta)
const giveBack = async (db, rows) => { for (const r of rows) if (r.held) await db.prepare('UPDATE bp_products SET stock=stock+? WHERE id=?').bind(r.qty, r.product_id).run(); };
const lowNotify = (ctx, env, db, low) => { for (const l of low) ctx.waitUntil(notifyStaff(env, db, null, `Quedan ${l.left} de ${l.name}`, 'stock')); };
// Compara lo pedido contra lo que el turno ya tenía: reserva (o devuelve) solo la diferencia, y se deshace todo si algo falla.
async function planItems(db, wanted, old, counter = false) {
  const list = [], seen = new Set();
  for (const x of Array.isArray(wanted) ? wanted : []) {
    const id = String((x && x.id) || ''), q = Math.round(+(x && x.qty) || 0);
    if (!id || q <= 0 || seen.has(id)) continue;
    if (q > 10) throw err(400, 'Máximo 10 unidades por producto');
    seen.add(id); list.push({ id, q });
  }
  if (list.length > 6) throw err(400, 'Demasiados productos distintos');
  if (!list.length && !old.length) return { rows: [], low: [] };
  const ids = [...new Set([...list.map(x => x.id), ...old.map(o => o.product_id)])];
  const prods = Object.fromEntries((await db.prepare(`SELECT * FROM bp_products WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all()).results.map(p => [p.id, p]));
  const oldBy = Object.fromEntries(old.map(o => [o.product_id, o])), applied = [], give = [], rows = [], low = [];
  try {
    for (const { id, q } of list) {
      const p = prods[id], o = oldBy[id];
      if (!p || (!p.active && !o && !counter)) throw err(400, 'Producto inválido');
      if (counter && !o && !(p.price > 0)) throw err(400, `${p.name}: todavía no tiene precio. Cargalo en Ajustes → Productos`);
      const held = o && o.held ? o.qty : 0, need = p.track ? q - held : 0;
      if (need > 0) {
        const r = await db.prepare('UPDATE bp_products SET stock=stock-? WHERE id=? AND stock>=?').bind(need, id, need).run();
        if (!r.meta.changes) throw err(409, p.stock + held > 0 ? `Quedan solo ${p.stock + held} de ${p.name}` : `${p.name}: sin stock`);
        applied.push([id, need]);
        if (p.stock - need <= p.low && p.stock > p.low) low.push({ name: p.name, left: p.stock - need });
      } else if (need < 0) give.push([id, -need]);
      rows.push({ product_id: id, name: o ? o.name : p.name, qty: q, price: o ? o.price : p.price, comm_pct: o ? o.comm_pct : p.comm_pct, cost: o ? (o.cost || 0) : (p.cost || 0), held: p.track ? 1 : 0 });
    }
    for (const o of old) if (!seen.has(o.product_id) && o.held) give.push([o.product_id, o.qty]);
    for (const [pid, d] of give) await db.prepare('UPDATE bp_products SET stock=stock+? WHERE id=?').bind(d, pid).run();
  } catch (e) { for (const [pid, d] of applied) await db.prepare('UPDATE bp_products SET stock=stock+? WHERE id=?').bind(d, pid).run(); throw e; }
  return { rows, low };
}
async function attachItems(db, appts) {
  appts.forEach(a => { a.items = []; });
  if (!appts.length) return;
  const by = Object.fromEntries(appts.map(a => [a.id, a]));
  for (const r of (await db.prepare(`SELECT appt_id,product_id,name,qty,price FROM bp_items WHERE appt_id IN (${appts.map(() => '?').join(',')})`).bind(...appts.map(a => a.id)).all()).results) by[r.appt_id].items.push({ product_id: r.product_id, name: r.name, qty: r.qty, price: r.price });
}

async function slots(db, date, svc, staff, extra = []) {
  const cf0 = await cfg(db), sch = JSON.parse(cf0.schedule), step = [5, 10, 15, 20, 30, 60].includes(+cf0.slot_step) ? +cf0.slot_step : 15, n = now(), dow = new Date(date + 'T12:00:00Z').getUTCDay();
  const busy = (await db.prepare("SELECT time,duration FROM bp_appts WHERE staff_id=? AND date=? AND kind='turno' AND status IN('pending','done')").bind(staff, date).all()).results;
  const out = [], bl = await blocksFor(db, date, staff);
  for (const [a, b] of sch[dow] || []) for (let m = tm(a); m + svc.duration <= tm(b); m += step) {
    if (date === n.date && m <= n.min) continue;
    if (busy.some(x => m < tm(x.time) + x.duration && tm(x.time) < m + svc.duration)) continue;
    if (bl.some(b => hits(b, m, svc.duration))) continue;
    if (extra.some(c => c < m + svc.duration && c + 15 > m)) continue;
    out.push(hm(m));
  }
  return out;
}
// Contactos libres: un número puede tener todos los contactos que quieran (padre, hijo, etc.). Solo se reutiliza un contacto si se lo elige de la lista, o si se escribe exactamente el mismo nombre (sin importar mayúsculas, tildes ni espacios). Cualquier otro nombre crea un contacto nuevo, y "Es otra persona" lo fuerza aunque el nombre sea igual.
const nrm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const sameName = (a, b) => { a = nrm(a); b = nrm(b); return !a || !b || a === b; };
const canonWa = d => { d = String(d || '').replace(/\D/g, '').replace(/^00/, ''); if (d.length === 11 && d[0] === '0') d = d.slice(1); if (d.length === 10) return '549' + d; if (d.length === 12 && d.startsWith('54') && d[2] !== '9') return '549' + d.slice(2); if (d.length === 11 && d[0] === '9') return '54' + d; return d; };
async function client(db, name, wa, bd, opts = {}) {
  wa = canonWa(wa); name = String(name || '').trim().slice(0, 80);
  if (!name) throw err(400, 'Ingresá tu nombre');
  if (wa.length < 8) throw err(400, 'Ingresá un WhatsApp válido');
  bd = /^\d{4}-\d{2}-\d{2}$/.test(bd || '') ? bd : null;
  const rows = (await db.prepare('SELECT id,name FROM bp_clients WHERE substr(whatsapp,-10)=? ORDER BY visits DESC,rowid').bind(wa.slice(-10)).all()).results;
  const c = (opts.id && rows.find(r => r.id === String(opts.id))) || (opts.fresh ? null : rows.find(r => sameName(r.name, name)));
  if (c) { if (bd) await db.prepare('UPDATE bp_clients SET birthday=? WHERE id=?').bind(bd, c.id).run(); return c.id; }
  const id = uid('c'); await db.prepare('INSERT INTO bp_clients(id,name,whatsapp,birthday) VALUES(?,?,?,?)').bind(id, name, wa, bd).run(); return id;
}
const promosNow = async db => { const n = now(), t = n.date + 'T' + hm(n.min); return (await db.prepare('SELECT * FROM bp_promos WHERE active=1 AND start<=? AND end>?').bind(t, t).all()).results; };
const withPromo = (pr, s) => { const f = pr.filter(x => !x.service_id || x.service_id.split(',').includes(s.id)), m = Math.max(0, ...f.filter(x => x.kind !== '2x1').map(x => x.pct)); return { ...s, ...(m ? { orig: s.price, price: Math.round(s.price * (100 - m) / 100) } : {}), twofor: f.some(x => x.kind === '2x1') }; };
const two = (s, B) => B.guest && s.twofor ? { ...s, name: s.name + ' (2x1 · 2 personas)', duration: s.duration * 2 } : s;
const svcOf = async (db, id, promo = true) => { const s = await db.prepare('SELECT * FROM bp_services WHERE id=?').bind(id).first(); if (!s) throw err(400, 'Servicio inválido'); if (promo && (!s.online || s.addon)) throw err(400, 'Ese servicio no se puede reservar online'); return promo ? withPromo(await promosNow(db), s) : s; };
const staffOk = async (db, id) => { const s = await db.prepare('SELECT id,name FROM bp_staff WHERE id=? AND active=1').bind(id).first(); if (!s) throw err(400, 'Barbero inválido'); return s; };
// Fila general: no es de ningún barbero (staff_id vacío). Al cerrar el corte se indica de quién fue y recién ahí cuenta como un turno de ese barbero.
async function queueInfo(db) {
  const ahead = (await db.prepare("SELECT COUNT(*) n FROM bp_appts WHERE date=? AND kind='fila' AND status='pending'").bind(now().date).first()).n;
  return { ahead, position: ahead + 1 };
}
const per = async (db, a, b) => Object.fromEntries((await db.prepare("SELECT staff_id s,COUNT(CASE WHEN kind!='venta' THEN 1 END) n,COALESCE(SUM(amount),0) sv,COALESCE(SUM(prod_total),0) p,COALESCE(SUM(prod_comm),0) pc FROM bp_appts WHERE status='done' AND date BETWEEN ? AND ? GROUP BY staff_id").bind(a, b).all()).results.map(r => [r.s, r]));
const periods = async db => { const d = now().date, r = rng(d); return Promise.all([per(db, d, d), per(db, r.w, d), per(db, r.m, d)]); };
const pack = (role, pct, rows, id) => Object.fromEntries(['today', 'week', 'month'].map((k, i) => { const x = rows[i][id] || { n: 0, sv: 0, p: 0, pc: 0 }; return [k, { n: x.n, t: x.sv + x.p, s: x.sv, p: x.p, c: role === 'owner' ? 0 : Math.round(x.sv * pct / 100) + x.pc }]; }));
const PER_SQL = "SELECT staff_id s,COUNT(CASE WHEN kind!='venta' THEN 1 END) n,COALESCE(SUM(amount),0) sv,COALESCE(SUM(prod_total),0) p,COALESCE(SUM(prod_comm),0) pc FROM bp_appts WHERE status='done' AND date BETWEEN ? AND ? GROUP BY staff_id";
const periodStmts = db => { const d = now().date, r = rng(d); return [[d, d], [r.w, d], [r.m, d]].map(x => db.prepare(PER_SQL).bind(...x)); };
const perMap = r => Object.fromEntries(r.results.map(x => [x.s, x]));
const WEAK_PINS = ['1234', '1111', '2222', '3333', '4444'];
let weakH = null;
const weakHashes = () => weakH || (weakH = Promise.all(WEAK_PINS.map(hash)));
const ITEM_COLS = 'i.appt_id,i.product_id,i.name,i.qty,i.price';
function attachRows(appts, rows) { // mismo resultado que attachItems pero con las filas ya leídas en el mismo viaje a D1
  appts.forEach(a => { a.items = []; });
  const by = Object.fromEntries(appts.map(a => [a.id, a]));
  for (const r of rows) if (by[r.appt_id]) by[r.appt_id].items.push({ product_id: r.product_id, name: r.name, qty: r.qty, price: r.price });
}
// Sesión + ajustes en un solo viaje a D1.
async function whoCfg(req, db) {
  const t = (req.headers.get('cookie') || '').match(/bp_s=([\w-]+)/)?.[1];
  if (!t) return [null, null];
  const [a, b] = await db.batch([db.prepare('SELECT s.id,s.name,s.role FROM bp_sessions x JOIN bp_staff s ON s.id=x.staff_id WHERE x.token=? AND s.active=1').bind(t), db.prepare('SELECT k,v FROM bp_settings')]);
  return [a.results[0] || null, Object.fromEntries(b.results.map(r => [r.k, r.v]))];
}
async function meData(db, me, st, n) {
  const owner = me.role === 'owner', dayQ = "FROM bp_appts a JOIN bp_clients c ON c.id=a.client_id WHERE (a.staff_id=? OR (a.kind='fila' AND a.staff_id='')) AND a.date=? AND a.status!='cancelled'";
  const r = await db.batch([
    ...closeOldRead(db),
    db.prepare("SELECT COUNT(*) n,MAX(date) d FROM bp_appts WHERE status='unrecorded' AND date>=?" + (owner ? '' : ' AND staff_id=?')).bind(...(owner ? [addD(n.date, -14)] : [addD(n.date, -14), me.id])),
    db.prepare("SELECT a.id,a.kind,a.staff_id,a.time,a.service_id,a.service_name,a.price,a.amount,a.status,a.created_at,a.extras,a.pay,c.id client_id,c.notes,(SELECT COALESCE(SUM(f.amount),0) FROM bp_fees f WHERE f.client_id=c.id AND f.paid=0) debt,c.name cname,c.whatsapp,c.birthday,c.last_visit,c.visits,(SELECT p.service_name FROM bp_appts p WHERE p.client_id=a.client_id AND p.status='done' ORDER BY p.date DESC,p.rowid DESC LIMIT 1) last_service " + dayQ + ' ORDER BY a.created_at').bind(me.id, n.date),
    db.prepare(`SELECT ${ITEM_COLS} FROM bp_items i WHERE i.appt_id IN (SELECT a.id ${dayQ}) ORDER BY i.rowid`).bind(me.id, n.date),
    db.prepare('SELECT id,name,description,price,stock,track,active' + (owner ? ',low,comm_pct,photo,cost' : '') + ' FROM bp_products ORDER BY active DESC,name'),
    db.prepare('SELECT COUNT(*) n FROM bp_notif WHERE staff_id=? AND seen=0').bind(me.id),
    db.prepare('SELECT pin_hash,comm FROM bp_staff WHERE id=?').bind(me.id),
    db.prepare('SELECT * FROM bp_services ORDER BY price'),
    ...periodStmts(db)]);
  const day = r[4].results; day.forEach(a => { a.cumple = !!a.birthday && a.birthday.slice(5) === n.date.slice(5); }); attachRows(day, r[5].results);
  const sr = r[8].results[0], weak = !!sr && (await weakHashes()).includes(sr.pin_hash);
  return { me, products: r[6].results, notif: r[7].results[0].n, unrec: r[3].results[0], weak, today: n.date, day, earn: pack(me.role, (sr && sr.comm) ?? +st.commission, [perMap(r[10]), perMap(r[11]), perMap(r[12])], me.id), logo: st.logo || null, services: r[9].results };
}

async function mine(db, me, id) {
  const a = await db.prepare('SELECT * FROM bp_appts WHERE id=?').bind(id).first();
  if (!a || (me.role !== 'owner' && a.staff_id !== me.id && !(a.kind === 'fila' && !a.staff_id))) throw err(404, 'Turno no encontrado');
  if (!['pending', 'unrecorded'].includes(a.status)) throw err(409, 'Ese turno ya fue cerrado');
  return a;
}

// ═══════════════ Avisos push (Web Push: VAPID + cifrado aes128gcm, RFC 8291/8292) ═══════════════
// Mismo sistema que Melly Barber y BarberFlowBR. Secrets: VAPID_PUBLIC, VAPID_PRIVATE (JWK en una línea) y VAPID_SUBJECT.
// Cada aviso del equipo se guarda en bp_notif con UNA fila por destinatario (el barbero del turno + los dueños) y pushed=0;
// la bandeja de salida (flushPush) lo manda solo a los celulares de ese destinatario, una sola vez.
const PUSH_HOSTS = /^(fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9.-]+\.push\.services\.mozilla\.com|updates-autopush\.(prod|stage)\.mozaws\.net|web\.push\.apple\.com|[a-z0-9.-]+\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)$/i;
const pushEnc = s => new TextEncoder().encode(s);
const b64u = {
  enc(buf) { const b = new Uint8Array(buf); let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); },
  dec(str) { let s = String(str).replace(/-/g, '+').replace(/_/g, '/'); s += '='.repeat((4 - s.length % 4) % 4); const bin = atob(s), out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; },
};
const concatBytes = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}
async function pushEncrypt(sub, payloadBytes) {
  const uaPublic = b64u.dec(sub.p256dh), authSecret = b64u.dec(sub.auth);
  const as = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const ikm = await hkdf(authSecret, shared, concatBytes(pushEnc('WebPush: info\0'), uaPublic, asPublic), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, pushEnc('Content-Encoding: aes128gcm\0'), 16), nonce = await hkdf(salt, ikm, pushEnc('Content-Encoding: nonce\0'), 12);
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, concatBytes(payloadBytes, new Uint8Array([2]))));
  return concatBytes(salt, new Uint8Array([0, 0, 0x10, 0]), new Uint8Array([asPublic.length]), asPublic, cipher);
}
const vapidCache = { keyFor: null, key: null, jwt: new Map() };
async function vapidPrivateKey(env) {
  if (vapidCache.key && vapidCache.keyFor === env.VAPID_PRIVATE) return vapidCache.key;
  const raw = String(env.VAPID_PRIVATE).trim(), pub = b64u.dec(env.VAPID_PUBLIC);
  const jwk = raw.startsWith('{') ? JSON.parse(raw) : { kty: 'EC', crv: 'P-256', d: raw, x: b64u.enc(pub.slice(1, 33)), y: b64u.enc(pub.slice(33, 65)), ext: true };
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  vapidCache.key = key; vapidCache.keyFor = env.VAPID_PRIVATE; vapidCache.jwt.clear();
  return key;
}
async function vapidJWT(env, audience) {
  const t = Math.floor(Date.now() / 1000), hit = vapidCache.jwt.get(audience);
  if (hit && hit.exp - t > 3600) return hit.jwt;
  const exp = t + 12 * 3600, head = b64u.enc(pushEnc(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))), claims = b64u.enc(pushEnc(JSON.stringify({ aud: audience, exp, sub: env.VAPID_SUBJECT || 'mailto:admin@example.com' })));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, await vapidPrivateKey(env), pushEnc(`${head}.${claims}`)));
  const jwt = `${head}.${claims}.${b64u.enc(sig)}`;
  vapidCache.jwt.set(audience, { jwt, exp });
  return jwt;
}
const pushReady = env => !!(env && env.DB && env.VAPID_PUBLIC && env.VAPID_PRIVATE);
async function sendWebPush(env, sub, payload, ttl = 86400) {
  const body = await pushEncrypt(sub, pushEnc(JSON.stringify(payload)));
  const res = await fetch(sub.endpoint, { method: 'POST', headers: { Authorization: `vapid t=${await vapidJWT(env, new URL(sub.endpoint).origin)}, k=${env.VAPID_PUBLIC}`, 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(ttl), Urgency: 'high' }, body });
  return res.status;
}
function cleanSub(s) {
  const endpoint = String(s?.endpoint || ''), p256dh = String(s?.keys?.p256dh || ''), auth = String(s?.keys?.auth || '');
  let u; try { u = new URL(endpoint); } catch { return null; }
  if (u.protocol !== 'https:' || !PUSH_HOSTS.test(u.hostname) || endpoint.length > 700) return null;
  try { if (b64u.dec(p256dh).length !== 65 || b64u.dec(auth).length < 16) return null; } catch { return null; }
  return { endpoint, p256dh, auth };
}
// role 'staff' (ref = id del barbero/dueño) o 'client' (ref = últimos 10 dígitos del WhatsApp).
// Un celular le pertenece a UNA sola persona de equipo a la vez: si otro entra y activa los avisos, se los quita al anterior.
async function saveSub(db, role, ref, sub) {
  const q = [];
  if (role === 'staff') q.push(db.prepare("DELETE FROM bp_subs WHERE endpoint=? AND role='staff' AND ref!=?").bind(sub.endpoint, ref));
  else q.push(db.prepare("DELETE FROM bp_subs WHERE endpoint=? AND role='client' AND ref!=?").bind(sub.endpoint, ref));
  q.push(db.prepare('INSERT INTO bp_subs(id,role,ref,endpoint,p256dh,auth) VALUES(?,?,?,?,?,?) ON CONFLICT(endpoint,role,ref) DO UPDATE SET p256dh=excluded.p256dh,auth=excluded.auth').bind(uid('ps'), role, ref, sub.endpoint, sub.p256dh, sub.auth));
  await db.batch(q);
}
async function pushToRef(env, db, role, ref, payload, ttl = 86400) {
  if (!pushReady(env) || !ref) return 0;
  const subs = (await db.prepare('SELECT id,endpoint,p256dh,auth FROM bp_subs WHERE role=? AND ref=?').bind(role, ref).all()).results || [];
  let ok = 0;
  await Promise.all(subs.map(async s => {
    try {
      const st = await sendWebPush(env, s, payload, ttl);
      if (st >= 200 && st < 300) ok++;
      else if (st === 404 || st === 410) await db.prepare('DELETE FROM bp_subs WHERE id=?').bind(s.id).run();
      else console.error('PUSH_STATUS', st, new URL(s.endpoint).hostname);
    } catch (e) { console.error('PUSH_SEND_ERROR', String(e?.message || e)); }
  }));
  return ok;
}
const PUSH_TITLE = { turno: 'Turno nuevo', cancel: 'Turno cancelado', stock: 'Poco stock', resumen: 'Resumen del día' };
// Bandeja de salida (pushed: 0 pendiente · 2 enviándose · 1 listo). El reclamo es atómico: dos ejecuciones a la vez no duplican el aviso.
async function flushPush(env) {
  if (!pushReady(env)) return 0;
  const db = env.DB; let sent = 0;
  await db.batch([
    db.prepare("UPDATE bp_notif SET pushed=1 WHERE pushed=0 AND created_at<datetime('now','-2 hours')"),
    db.prepare("UPDATE bp_notif SET pushed=0 WHERE pushed=2 AND created_at<datetime('now','-5 minutes') AND created_at>=datetime('now','-2 hours')"),
  ]);
  const list = (await db.prepare('SELECT id,staff_id,kind,body,title FROM bp_notif WHERE pushed=0 ORDER BY created_at LIMIT 20').all()).results || [];
  for (const n of list) {
    const claim = await db.prepare('UPDATE bp_notif SET pushed=2 WHERE id=? AND pushed=0').bind(n.id).run();
    if (Number(claim?.meta?.changes || 0) !== 1) continue;
    try {
      const body = n.kind === 'resumen' ? n.body.replace(/\n/g, ' · ').slice(0, 140) : n.body;
      sent += await pushToRef(env, db, 'staff', n.staff_id, { title: n.title || PUSH_TITLE[n.kind] || 'Fausto Furlano Buti Barber Shop', body, url: '/gestion/', tag: n.id }, n.kind === 'reminder' ? 1800 : 86400);
    } catch (e) { console.error('PUSH_STAFF_ERROR', String(e?.message || e)); }
    await db.prepare('UPDATE bp_notif SET pushed=1 WHERE id=?').bind(n.id).run();
  }
  return sent;
}
// Un aviso del equipo = una fila por destinatario: el barbero indicado (si hay) y todos los dueños. Ningún barbero recibe lo de otro.
const notifyStaff = async (env, db, staffId, body, kind = 'turno') => {
  const owners = (await db.prepare("SELECT id FROM bp_staff WHERE role='owner' AND active=1").all()).results.map(x => x.id);
  await db.batch([...new Set([staffId, ...owners].filter(Boolean))].map(id => db.prepare('INSERT INTO bp_notif(id,staff_id,kind,body) VALUES(?,?,?,?)').bind(uid('n'), id, kind, body)));
  return flushPush(env);
};

const notifyAll = async (env, db, body, kind = 'turno') => { // avisos de la fila general: le llegan a todo el equipo activo
  const ids = (await db.prepare('SELECT id FROM bp_staff WHERE active=1').all()).results.map(x => x.id);
  if (ids.length) await db.batch(ids.map(id => db.prepare('INSERT INTO bp_notif(id,staff_id,kind,body) VALUES(?,?,?,?)').bind(uid('n'), id, kind, body)));
  return flushPush(env);
};

const ymAdd = (ym, k) => { let y = +ym.slice(0, 4), m = +ym.slice(5, 7) - 1 + k; y += Math.floor(m / 12); m = ((m % 12) + 12) % 12; return y + '-' + String(m + 1).padStart(2, '0'); };
const audit = (db, me, action, detail) => db.prepare('INSERT INTO bp_audit(id,staff_id,staff_name,action,detail) VALUES(?,?,?,?,?)').bind(uid('au'), me ? me.id : null, me ? me.name : 'Sistema', action, String(detail || '').slice(0, 300)).run();
// Gastos fijos: el día indicado de cada mes se carga solo el gasto (una vez por mes, aunque lo disparen dos pedidos a la vez)
async function runRecurring(db, n) {
  const ym = n.date.slice(0, 7), dd = +n.date.slice(8);
  const rows = (await db.prepare('SELECT * FROM bp_recurring WHERE active=1 AND day<=? AND (last_month IS NULL OR last_month<?)').bind(dd, ym).all()).results;
  for (const r of rows) {
    const c = await db.prepare('UPDATE bp_recurring SET last_month=? WHERE id=? AND (last_month IS NULL OR last_month<?)').bind(ym, r.id, ym).run();
    if (!c.meta.changes) continue;
    await db.batch([
      db.prepare('INSERT INTO bp_expenses(id,date,concept,amount,category,pay) VALUES(?,?,?,?,?,?)').bind(uid('e'), ym + '-' + String(r.day).padStart(2, '0'), r.concept, r.amount, r.category || 'Otros', r.pay || null),
      db.prepare('INSERT INTO bp_audit(id,staff_name,action,detail) VALUES(?,?,?,?)').bind(uid('au'), 'Sistema', 'Gasto fijo cargado', `${r.concept} · ${money(r.amount)}`)
    ]);
  }
}
// Avisos para el dueño: envíos fallidos a Santi, WhatsApp repetidos y antigüedad de la última copia de seguridad.
const dupGroups = async db => {
  const rows = (await db.prepare("SELECT id,name,whatsapp,visits,total_spent,last_visit FROM bp_clients WHERE length(whatsapp)>=8 AND substr(whatsapp,-10) IN (SELECT substr(whatsapp,-10) FROM bp_clients WHERE length(whatsapp)>=8 GROUP BY substr(whatsapp,-10) HAVING COUNT(*)>1) ORDER BY substr(whatsapp,-10)").all()).results, g = {};
  for (const r of rows) (g[r.whatsapp.slice(-10)] ||= []).push(r);
  return Object.entries(g).map(([key, all]) => ({ key, items: all.filter((x, i) => all.some((y, j) => j !== i && sameName(x.name, y.name))).sort((x, y) => (y.visits - x.visits) || ((y.whatsapp.startsWith('549') ? 1 : 0) - (x.whatsapp.startsWith('549') ? 1 : 0)) || (y.whatsapp.length - x.whatsapp.length)) })).filter(g => g.items.length > 1);
};
let dupC = { t: 0, n: 0 }; // el aviso de contactos repetidos no necesita recalcularse en cada /boot: se guarda 10 min (y se borra al editar clientes)
const dupCount = async db => { if (Date.now() - dupC.t < 600000) return dupC.n; const n = (await dupGroups(db)).length; dupC = { t: Date.now(), n }; return n; };
async function maintInfo(db) {
  const sync = (await db.prepare("SELECT o.appt_id id,o.intentos,o.ultimo_error err,a.date,a.time,a.status,a.service_name service,c.name cname FROM bp_sync_out o LEFT JOIN bp_appts a ON a.id=o.appt_id LEFT JOIN bp_clients c ON c.id=a.client_id WHERE o.estado='error' ORDER BY o.t DESC LIMIT 20").all()).results.map(r => ({ ...r, retry: r.status === 'pending' }));
  const bk = await db.prepare("SELECT v FROM bp_settings WHERE k='last_backup'").first(), days = bk ? Math.floor((Date.now() - Date.parse(bk.v)) / 864e5) : null;
  return { sync, dups: await dupCount(db), backupDays: Number.isFinite(days) ? days : null };
}
async function adminData(db, st, n) {
  await runRecurring(db, n);
  const R0 = rng(n.date), pct = +st.commission, m = R0.m, wk = R0.w, Q = [], ix = {};
  const add = (k, sql, ...a) => { ix[k] = Q.length; Q.push(db.prepare(sql).bind(...a)); };
  const PAY = "SELECT pay,COALESCE(SUM(amount+prod_total),0) t FROM bp_appts WHERE status='done' AND date BETWEEN ? AND ? GROUP BY pay";
  periodStmts(db).forEach((s, k) => { ix['per' + k] = Q.length; Q.push(s); });
  add('staff', "SELECT id,name,role,active,comm FROM bp_staff WHERE active=1 OR id IN (SELECT staff_id FROM bp_appts WHERE status='done' AND date>=?) OR id IN (SELECT staff_id FROM bp_payouts WHERE date>=?) ORDER BY role DESC,active DESC,name", m, m);
  add('paid', 'SELECT staff_id s,SUM(amount) t FROM bp_payouts WHERE date>=? GROUP BY staff_id', m);
  add('cashIn', "SELECT COALESCE(SUM(amount+prod_total),0) t FROM bp_appts WHERE status='done' AND pay='efectivo' AND date=?", n.date);
  add('cashFees', "SELECT COALESCE(SUM(amount),0) t FROM bp_fees WHERE paid=1 AND COALESCE(pay,'efectivo')='efectivo' AND paid_date=?", n.date);
  add('cashOut', "SELECT COALESCE(SUM(amount),0) t FROM bp_expenses WHERE date=? AND pay='efectivo'", n.date);
  add('cashClosed', 'SELECT * FROM bp_cash WHERE date=?', n.date);
  add('cashHist', 'SELECT * FROM bp_cash ORDER BY date DESC LIMIT 10');
  add('feesM', 'SELECT COALESCE(SUM(amount),0) t FROM bp_fees WHERE paid=1 AND paid_date>=?', m);
  add('expList', 'SELECT * FROM bp_expenses WHERE date>=? ORDER BY date DESC,rowid DESC', wk < m ? wk : m);
  add('byPayM', "SELECT pay,COALESCE(SUM(amount+prod_total),0) t FROM bp_appts WHERE status='done' AND date>=? GROUP BY pay", m);
  add('dm14', "SELECT date d,COALESCE(SUM(amount+prod_total),0) t FROM bp_appts WHERE status='done' AND date>=? GROUP BY date", addD(n.date, -13));
  add('sAll', 'SELECT id,role,comm FROM bp_staff');
  const RG = { day: [n.date, n.date, 'today'], week: [wk, n.date, 'week'], month: [m, n.date, 'month'] };
  for (const [k, [a, b]] of Object.entries(RG)) {
    add('fFees' + k, 'SELECT COALESCE(SUM(amount),0) t FROM bp_fees WHERE paid=1 AND paid_date BETWEEN ? AND ?', a, b);
    add('fExp' + k, 'SELECT category,amount FROM bp_expenses WHERE date BETWEEN ? AND ?', a, b);
    add('fPay' + k, PAY, a, b);
    add('fPayF' + k, "SELECT COALESCE(pay,'efectivo') pay,COALESCE(SUM(amount),0) t FROM bp_fees WHERE paid=1 AND paid_date BETWEEN ? AND ? GROUP BY 1", a, b);
    add('fPaid' + k, 'SELECT COALESCE(SUM(amount),0) t FROM bp_payouts WHERE date BETWEEN ? AND ?', a, b);
    add('fCogs' + k, "SELECT COALESCE(SUM(i.qty*i.cost),0) t FROM bp_items i JOIN bp_appts a ON a.id=i.appt_id WHERE a.status='done' AND a.date BETWEEN ? AND ?", a, b);
    add('fSales' + k, "SELECT i.name,SUM(i.qty) u,SUM(i.qty*i.price) t FROM bp_items i JOIN bp_appts a ON a.id=i.appt_id WHERE a.status='done' AND a.date BETWEEN ? AND ? GROUP BY i.product_id,i.name ORDER BY t DESC", a, b);
  }
  add('clients', "SELECT * FROM bp_clients WHERE id!='c_mostrador' ORDER BY last_visit IS NULL,last_visit DESC LIMIT 5000");
  add('debts', 'SELECT client_id c,SUM(amount) t FROM bp_fees WHERE paid=0 GROUP BY client_id');
  add('promos', 'SELECT * FROM bp_promos ORDER BY start DESC LIMIT 50');
  add('sales', "SELECT i.name,SUM(i.qty) u,SUM(i.qty*i.price) t FROM bp_items i JOIN bp_appts a ON a.id=i.appt_id WHERE a.status='done' AND a.date>=? GROUP BY i.product_id,i.name ORDER BY t DESC", m);
  add('staffAll', 'SELECT id,name,role,active,comm FROM bp_staff ORDER BY role DESC,active DESC,name');
  add('recurring', 'SELECT * FROM bp_recurring ORDER BY day,concept');
  const res = await db.batch(Q), rw = k => res[ix[k]].results, one = k => rw(k)[0];   // todo lo anterior: UN solo viaje a D1
  const rows = [perMap(res[ix.per0]), perMap(res[ix.per1]), perMap(res[ix.per2])], staff = rw('staff');
  const paid = Object.fromEntries(rw('paid').map(r => [r.s, r.t]));
  const cashIn = one('cashIn').t + one('cashFees').t, cashOut = one('cashOut').t, cash = cashIn;
  const caja = { in: cashIn, out: cashOut, expected: cashIn - cashOut, closed: one('cashClosed') || null, history: rw('cashHist') };
  const team = staff.map(s => ({ id: s.id, name: s.name, role: s.role, active: !!s.active, paid: paid[s.id] || 0, comm: s.comm, ...pack(s.role, s.comm ?? pct, rows, s.id) }));
  const fees = one('feesM').t;
  const month = { income: team.reduce((t, x) => t + x.month.t, 0) + fees, fees, products: team.reduce((t, x) => t + x.month.p, 0), commissions: team.reduce((t, x) => t + x.month.c, 0) };
  const expList = rw('expList'), exp = expList.filter(e => e.date >= m);
  month.byCat = {}; for (const e of exp) { const k = e.category || 'Otros'; month.byCat[k] = (month.byCat[k] || 0) + e.amount; }
  month.byPay = { efectivo: 0, transferencia: 0 }; for (const r of rw('byPayM')) month.byPay[r.pay === 'transferencia' ? 'transferencia' : 'efectivo'] += r.t;
  const dm14 = Object.fromEntries(rw('dm14').map(r => [r.d, r.t]));
  const daily = Array.from({ length: 14 }, (_, i) => { const d = addD(n.date, i - 13); return { d, t: dm14[d] || 0 }; });
  month.expenses = exp.reduce((t, x) => t + x.amount, 0); month.net = month.income - month.commissions - month.expenses;
  const sAll = rw('sAll'), fin = {};
  for (const [k, [a, b, pk]] of Object.entries(RG)) {
    const pc = sAll.map(s => pack(s.role, s.comm ?? pct, rows, s.id)[pk]);
    const f = { from: a, to: b, products: pc.reduce((t, x) => t + x.p, 0), commissions: pc.reduce((t, x) => t + x.c, 0) };
    f.fees = one('fFees' + k).t;
    f.income = pc.reduce((t, x) => t + x.t, 0) + f.fees;
    const ex = rw('fExp' + k);
    f.byCat = {}; for (const e of ex) { const c = e.category || 'Otros'; f.byCat[c] = (f.byCat[c] || 0) + e.amount; }
    f.expenses = ex.reduce((t, x) => t + x.amount, 0); f.net = f.income - f.commissions - f.expenses;
    f.byPay = { efectivo: 0, transferencia: 0 };
    for (const r of rw('fPay' + k)) f.byPay[r.pay === 'transferencia' ? 'transferencia' : 'efectivo'] += r.t;
    for (const r of rw('fPayF' + k)) f.byPay[r.pay === 'transferencia' ? 'transferencia' : 'efectivo'] += r.t;
    f.paid = one('fPaid' + k).t; f.cogs = one('fCogs' + k).t; f.sales = rw('fSales' + k);
    fin[k] = f;
  }
  const clients = rw('clients'), debts = Object.fromEntries(rw('debts').map(r => [r.c, r.t]));
  clients.forEach(c => { c.debt = debts[c.id] || 0; });
  const staff_all = rw('staffAll').map(s => ({ ...s, active: !!s.active }));
  return { maint: await maintInfo(db), daily, sales: rw('sales'), staff_all, promos: rw('promos'), cash, caja, recurring: rw('recurring'), team, month, fin, expenses: expList, clients, settings: { name: st.name, commission: +st.commission, address: st.address || '', phone: st.phone || '', instagram: st.instagram || '', schedule: JSON.parse(st.schedule || '{}'), book_days: +st.book_days || 3, slot_step: +st.slot_step || 15, logo: st.logo || null, late_mode: ['off', 'fee'].includes(st.late_mode) ? st.late_mode : 'warn', late_hours: +st.late_hours || 1, late_pct: +st.late_pct || 50, pin_max: +st.pin_max || 5, pin_lock: +st.pin_lock || 15, security: { question: st.sec_q || '', set: !!st.sec_a } }, today: n.date, now: n.date + 'T' + hm(n.min) };
}


// ═══════════════ Sincronización con el sistema de Santi (Worker ↔ Worker) ═══════════════
// Secrets: SYNC_KEY (clave compartida), SYNC_STAFF_ID (id de Santi en bp_staff), SYNC_URL (https://... del Worker de Santi, para avisarle
// cuando acá se cancela/mueve/cierra un turno suyo). Opcional: SYNC_CONTAR_INGRESOS=1 (los cortes de Santi cuentan como ingreso de la barbería).
// Sin SYNC_KEY todo esto queda apagado. Para cortar el vínculo: borrar SYNC_KEY o poner SYNC_ACTIVO=0.
const SYNC_SRC = 'santi';
const syncOn = env => !!(env && env.SYNC_KEY && String(env.SYNC_KEY).length >= 16 && String(env.SYNC_ACTIVO ?? '1') !== '0');
async function syncAuth(req, env) { if (!syncOn(env)) return false; const k = req.headers.get('x-sync-key') || ''; return (await hash(k)) === (await hash(String(env.SYNC_KEY))); }
const slug = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
async function syncStaff(db, env) {
  const s = env.SYNC_STAFF_ID ? await db.prepare('SELECT id,name FROM bp_staff WHERE id=?').bind(env.SYNC_STAFF_ID).first() : null;
  if (!s) throw err(503, 'Falta SYNC_STAFF_ID o no existe ese barbero');
  return s;
}
async function syncClient(db, name, wa) {
  wa = String(wa || '').replace(/\D/g, ''); name = String(name || '').trim().slice(0, 80);
  if (!name || wa.length < 8) throw err(400, 'Cliente inválido');
  const c = (await db.prepare('SELECT id,name FROM bp_clients WHERE substr(whatsapp,-10)=? ORDER BY visits DESC,rowid').bind(wa.slice(-10)).all()).results.find(r => sameName(r.name, name));
  if (c) return c.id;
  const id = uid('c'); await db.prepare('INSERT INTO bp_clients(id,name,whatsapp) VALUES(?,?,?)').bind(id, name, wa).run(); return id;
}
async function syncService(db, t) {
  const nm = slug(t.service_name), all = (await db.prepare('SELECT id,name FROM bp_services').all()).results;
  const hit = all.find(x => slug(x.name) === nm); if (hit) return hit.id;
  const id = 'sync_' + String(t.service_id || nm).replace(/[^\w-]/g, '').slice(0, 30);
  await db.prepare('INSERT OR IGNORE INTO bp_services(id,name,price,duration,online,addon) VALUES(?,?,?,?,0,0)').bind(id, String(t.service_name).slice(0, 80), t.price, t.duration).run();
  return id;
}
async function syncUpsert(db, env, ctx, B) {
  const t = B.turno || {}, c = B.cliente || {}, eid = String(B.external_id || ''), rev = Math.floor(+B.rev);
  if (!/^[\w-]{1,64}$/.test(eid) || !Number.isFinite(rev)) throw err(400, 'external_id o rev inválido');
  if (!isDate(t.date) || !isTime(t.time)) throw err(400, 'Fecha u hora inválida');
  const dur = Math.round(+t.duration), price = Math.round(+t.price);
  if (!(dur >= 5 && dur <= 600) || !(price >= 0) || !String(t.service_name || '').trim()) throw err(400, 'Servicio inválido');
  if (!['pending', 'cancelled', 'no_show', 'done'].includes(t.status)) throw err(400, 'Estado inválido');
  t.duration = dur; t.price = price;
  if (await db.prepare('SELECT 1 x FROM bp_tomb WHERE ext_id=?').bind(eid).first()) return { ok: true, id: eid, ignored: true }; // turno borrado a propósito acá: no se vuelve a crear
  const staff = await syncStaff(db, env); let ex = await db.prepare('SELECT * FROM bp_appts WHERE ext_src=? AND ext_id=?').bind(SYNC_SRC, eid).first();
  if (!ex && B.fausto_id) { // turno cargado acá que Santi acaba de copiar y todavía no quedó vinculado: se vincula, no se duplica
    ex = await db.prepare('SELECT * FROM bp_appts WHERE id=? AND ext_src IS NULL AND staff_id=?').bind(String(B.fausto_id), staff.id).first();
    if (ex) await db.prepare('UPDATE bp_appts SET ext_src=?,ext_id=?,ext_rev=NULL WHERE id=?').bind(SYNC_SRC, eid, ex.id).run();
  }
  const open = x => ['pending', 'unrecorded'].includes(x);
  const cname = String(c.name || '').slice(0, 30), fd2 = `${t.date.slice(8)}/${t.date.slice(5, 7)} ${t.time}`;
  if (!ex) {
    // Sin bloqueos: se carga aunque el horario ya tenga otro turno (sobreturno).
    const cid = await syncClient(db, c.name, c.whatsapp), sid = await syncService(db, t), id = uid('a');
    const done = t.status === 'done', amt = done && (env.SYNC_CONTAR_INGRESOS === '1' || t.source === 'barberia') ? price : 0;
    await db.batch([
      db.prepare("INSERT INTO bp_appts(id,client_id,staff_id,service_id,service_name,price,duration,date,time,kind,status,pay,amount,ext_src,ext_id,ext_rev) VALUES(?,?,?,?,?,?,?,?,?,'turno',?,?,?,?,?,?)")
        .bind(id, cid, staff.id, sid, String(t.service_name).slice(0, 80), price, dur, t.date, t.time, t.status, done && amt ? 'efectivo' : null, amt, SYNC_SRC, eid, rev),
      ...(done ? [db.prepare('UPDATE bp_clients SET visits=visits+1,total_spent=total_spent+?,last_visit=? WHERE id=?').bind(amt, t.date, cid)] : []),
      ...(t.status === 'no_show' ? [db.prepare('UPDATE bp_clients SET no_shows=no_shows+1 WHERE id=?').bind(cid)] : [])]);
    if (t.status === 'pending') ctx.waitUntil(notifyStaff(env, db, staff.id, `Turno nuevo (web de Santi): ${cname} · ${fd2}`));
    return { ok: true, id, created: true };
  }
  if (ex.ext_rev != null && ex.ext_rev >= rev) return { ok: true, skipped: 'version vieja' };
  const bump = () => db.prepare('UPDATE bp_appts SET ext_rev=? WHERE id=?').bind(rev, ex.id);
  if (!open(ex.status)) { await bump().run(); return { ok: true, skipped: 'turno ya cerrado' }; }
  if (t.status === 'pending') {
    const changed = ex.date !== t.date || ex.time !== t.time || ex.duration !== dur;
    await db.prepare("UPDATE bp_appts SET date=?,time=?,duration=?,price=?,service_name=?,status='pending',reminded=CASE WHEN ?=1 THEN 0 ELSE reminded END,ext_rev=? WHERE id=?")
      .bind(t.date, t.time, dur, price, String(t.service_name).slice(0, 80), changed ? 1 : 0, rev, ex.id).run();
    if (changed) ctx.waitUntil(notifyStaff(env, db, ex.staff_id, `Turno de Santi reprogramado: ${cname} · ${fd2}`));
    return { ok: true, updated: true };
  }
  if (t.status === 'cancelled') {
    await db.batch([db.prepare("UPDATE bp_appts SET status='cancelled',ext_rev=? WHERE id=?").bind(rev, ex.id), ...releaseDeadStmts(db)]);
    ctx.waitUntil(notifyStaff(env, db, ex.staff_id, `Turno de Santi cancelado: ${cname} · ${fd2}`, 'cancel'));
    return { ok: true, cancelled: true };
  }
  if (t.status === 'no_show') {
    await db.batch([db.prepare("UPDATE bp_appts SET status='no_show',ext_rev=? WHERE id=?").bind(rev, ex.id), db.prepare('UPDATE bp_clients SET no_shows=no_shows+1 WHERE id=?').bind(ex.client_id), ...releaseDeadStmts(db)]);
    return { ok: true, no_show: true };
  }
  const amt = env.SYNC_CONTAR_INGRESOS === '1' || t.source === 'barberia' ? price : 0;
  await db.batch([db.prepare("UPDATE bp_appts SET status='done',pay=?,amount=?,price=?,ext_rev=? WHERE id=?").bind(amt ? 'efectivo' : null, amt, price, rev, ex.id),
    db.prepare('UPDATE bp_clients SET visits=visits+1,total_spent=total_spent+?,last_visit=? WHERE id=?').bind(amt, ex.date, ex.client_id)]);
  return { ok: true, done: true };
}
async function syncBusy(db, env, u, n) {
  const staff = await syncStaff(db, env), from = isDate(u.searchParams.get('from')) ? u.searchParams.get('from') : n.date;
  const lim = new Date(from + 'T12:00:00Z'); lim.setUTCDate(lim.getUTCDate() + 31);
  let to = isDate(u.searchParams.get('to')) ? u.searchParams.get('to') : from; if (to > lim.toISOString().slice(0, 10)) to = lim.toISOString().slice(0, 10);
  const busy = [];
  for (const r of (await db.prepare("SELECT date,time,duration FROM bp_appts WHERE staff_id=? AND kind='turno' AND status IN('pending','done') AND date BETWEEN ? AND ? AND (ext_src IS NULL OR ext_src!=?)").bind(staff.id, from, to, SYNC_SRC).all()).results)
    busy.push({ date: r.date, start: r.time, end: hm(Math.min(1440, tm(r.time) + r.duration)), kind: 'turno' });
  for (const b of (await db.prepare('SELECT d1,d2,t1,t2 FROM bp_blocks WHERE d2>=? AND d1<=? AND (staff_id IS NULL OR staff_id=?)').bind(from, to, staff.id).all()).results)
    for (let d = new Date((b.d1 > from ? b.d1 : from) + 'T12:00:00Z'), e = b.d2 < to ? b.d2 : to; d.toISOString().slice(0, 10) <= e; d.setUTCDate(d.getUTCDate() + 1))
      busy.push({ date: d.toISOString().slice(0, 10), start: b.t1 || '00:00', end: b.t1 ? b.t2 : '24:00', kind: 'bloqueo' });
  return { ok: true, busy };
}
async function syncRoute(req, db, env, ctx, u, p, B, n) {
  if (!(await syncAuth(req, env))) throw err(401, 'Clave de sincronización inválida o sync apagado');
  if (p === '/api/sync/ping') { const s = await syncStaff(db, env); return J(200, { ok: true, staff: s }); }
  if (p === '/api/sync/ocupado' && req.method === 'GET') return J(200, await syncBusy(db, env, u, n));
  if (p === '/api/sync/turno' && req.method === 'POST') return J(200, await syncUpsert(db, env, ctx, B));
  throw err(404, 'No encontrado');
}

// Turnos cargados en la barbería (web o panel) para Santi → se copian a su sistema (cliente, precio, horario, aviso). Se envía el turno
// COMPLETO; si el sistema de Santi no responde queda en bp_sync_out y se reintenta (cron + cada movimiento).
async function syncSendOut(env, db, r) {
  const ok = () => db.prepare("UPDATE bp_sync_out SET estado='ok',ultimo_error=NULL WHERE appt_id=?").bind(r.appt_id).run();
  const a = await db.prepare('SELECT a.*,c.name cname,c.whatsapp cwa FROM bp_appts a JOIN bp_clients c ON c.id=a.client_id WHERE a.id=?').bind(r.appt_id).first();
  if (!a || a.kind !== 'turno' || a.ext_src || a.staff_id !== env.SYNC_STAFF_ID || a.status !== 'pending') return ok();
  const items = (await db.prepare('SELECT name,qty FROM bp_items WHERE appt_id=?').bind(a.id).all()).results;
  const body = { op: 'create', fausto_id: a.id, cliente: { name: a.cname, whatsapp: a.cwa },
    turno: { date: a.date, time: a.time, duration: a.duration, service_id: a.service_id, service_name: a.service_name, price: a.price, notes: items.length ? 'Productos: ' + items.map(i => `${i.name} x${i.qty}`).join(', ') : '', created_at: a.created_at } };
  const fail = async (status, msg, retry) => {
    const n = (r.intentos || 0) + 1, wait = Math.min(30 * 60000, 60000 * 2 ** Math.min(n, 5));
    await db.prepare('UPDATE bp_sync_out SET estado=?,intentos=?,proximo=?,ultimo_error=? WHERE appt_id=?').bind(retry ? 'pendiente' : 'error', n, Date.now() + wait, String(msg).slice(0, 200), r.appt_id).run();
    if (!retry || n === 5) await notifyStaff(env, db, a.staff_id, `No se pudo cargar en el sistema de Santi el turno de ${String(a.cname).slice(0, 30)} (${a.date.slice(8)}/${a.date.slice(5, 7)} ${a.time}): ${String(msg).slice(0, 120)}`, 'cancel');
  };
  let res, j = {};
  try {
    res = await fetch(String(env.SYNC_URL).replace(/\/+$/, '') + '/api/sync/inbound', { method: 'POST', headers: { 'content-type': 'application/json', 'x-sync-key': String(env.SYNC_KEY) }, body: JSON.stringify(body), signal: AbortSignal.timeout(4000) });
    j = await res.json().catch(() => ({}));
  } catch (e) { return fail(0, 'Sin conexión con el sistema de Santi', true); }
  if (res.ok && j.id) { await db.batch([db.prepare('UPDATE bp_appts SET ext_src=?,ext_id=?,ext_rev=0 WHERE id=? AND ext_src IS NULL').bind(SYNC_SRC, String(j.id), a.id), db.prepare("UPDATE bp_sync_out SET estado='ok',ultimo_error=NULL WHERE appt_id=?").bind(r.appt_id)]); return; }
  return fail(res.status, j.error || 'Error ' + res.status, res.status >= 500 || [401, 403, 408, 429].includes(res.status));
}
async function syncFlushOut(env, db, limit = 6) {
  if (!syncOn(env) || !env.SYNC_URL || !env.SYNC_STAFF_ID) return 0;
  const rows = (await db.prepare("SELECT * FROM bp_sync_out WHERE estado='pendiente' AND proximo<=? ORDER BY t LIMIT ?").bind(Date.now(), limit).all()).results;
  for (const r of rows) await syncSendOut(env, db, r).catch(e => console.error('SYNC_OUT_ERROR', String(e?.message || e)));
  await db.prepare("DELETE FROM bp_sync_out WHERE estado='ok' AND t<?").bind(Date.now() - 30 * 864e5).run();
  return rows.length;
}
// Horarios que Santi ya tiene ocupados en su sistema (turnos propios + bloqueos), en minutos del día. Si no responde, no bloquea nada.
const sbCache = new Map();
async function santiExtra(env, date, staffId) {
  if (!syncOn(env) || !env.SYNC_URL || !staffId || staffId !== env.SYNC_STAFF_ID) return [];
  const hit = sbCache.get(date); if (hit && Date.now() - hit.t < 15000) return hit.v;
  try {
    const r = await fetch(`${String(env.SYNC_URL).replace(/\/+$/, '')}/api/sync/ocupado?from=${date}&to=${date}`, { headers: { 'x-sync-key': String(env.SYNC_KEY) }, signal: AbortSignal.timeout(2500) });
    if (!r.ok) return [];
    const v = ((await r.json()).cells || []).filter(c => c.date === date).map(c => tm(c.time)); sbCache.set(date, { t: Date.now(), v }); return v;
  } catch (e) { return []; }
}
// Avisa al sistema de Santi ANTES de cambiar acá un turno que vino de él. Si no hay SYNC_URL (vínculo cortado), el cambio es solo local.
async function guardSanti(env, a, op, data = {}) {
  if (!a || a.ext_src !== SYNC_SRC || !syncOn(env) || !env.SYNC_URL) return;
  let r, j = {};
  try {
    r = await fetch(String(env.SYNC_URL).replace(/\/+$/, '') + '/api/sync/inbound', { method: 'POST', headers: { 'content-type': 'application/json', 'x-sync-key': String(env.SYNC_KEY) }, body: JSON.stringify({ op, external_id: a.ext_id, ...data }), signal: AbortSignal.timeout(4000) });
    j = await r.json().catch(() => ({}));
  } catch (e) { throw err(502, 'No se pudo avisar al sistema de Santi. Probá de nuevo en un momento.'); }
  if (r.ok || r.status === 404) return;
  throw err(r.status === 409 ? 409 : 502, r.status === 409 ? (j.error || 'Ese cambio choca con la agenda de Santi') : 'No se pudo avisar al sistema de Santi. Probá de nuevo en un momento.');
}

async function route(req, db, u, p, env, ctx) {
  const B = req.method === 'POST' ? await req.json().catch(() => ({})) : {}, n = now();
  if (p.startsWith('/api/sync/')) return syncRoute(req, db, env, ctx, u, p, B, n);
  if (p === '/api/public') {
    const t = n.date + 'T' + hm(n.min);
    if (u.searchParams.get('lite')) { // login de Gestión: solo nombre, logo y equipo
      const [a, b] = await db.batch([db.prepare('SELECT k,v FROM bp_settings'), db.prepare('SELECT id,name,role FROM bp_staff WHERE active=1 ORDER BY role DESC,name')]);
      const c = Object.fromEntries(a.results.map(r => [r.k, r.v]));
      return J(200, { name: c.name, logo: c.logo || null, staff: b.results });
    }
    const [a, b, c, d, e] = await db.batch([db.prepare('SELECT k,v FROM bp_settings'), db.prepare('SELECT * FROM bp_services ORDER BY price'), db.prepare('SELECT id,name,role FROM bp_staff WHERE active=1 ORDER BY role DESC,name'), db.prepare('SELECT * FROM bp_promos WHERE active=1 AND start<=? AND end>?').bind(t, t), db.prepare('SELECT id,name,description,price,stock,track,photo FROM bp_products WHERE active=1 ORDER BY name')]);
    const st = Object.fromEntries(a.results.map(r => [r.k, r.v])), sv = b, ss = c, pr = d.results;
    const prods = e.results.map(p => ({ id: p.id, name: p.name, description: p.description || '', price: p.price, photo: p.photo, left: p.track ? Math.max(0, p.stock) : null, soldout: !!p.track && p.stock <= 0 }));
    return J(200, { name: st.name, address: st.address || '', phone: st.phone || '', instagram: st.instagram || '', logo: st.logo || null, late: { mode: ['off', 'fee'].includes(st.late_mode) ? st.late_mode : 'warn', hours: +st.late_hours || 1, pct: +st.late_pct || 50 }, days: +st.book_days || 3, promos: pr, services: sv.results.filter(s => s.online && !s.addon).map(s => withPromo(pr, s)), addons: sv.results.filter(s => s.online && s.addon), products: prods, staff: ss.results, today: n.date });
  }
  if (p.startsWith('/api/img/')) {
    if (/^static-[a-z]+$/.test(p.slice(9))) return Response.redirect(u.origin + '/img/' + p.slice(16) + '.webp', 302);
    const r = await db.prepare('SELECT mime,data FROM bp_images WHERE id=?').bind(p.slice(9)).first();
    if (!r) return new Response('No encontrada', { status: 404 });
    return new Response(Uint8Array.from(atob(r.data), c => c.charCodeAt(0)), { headers: { 'content-type': r.mime, 'cache-control': 'public, max-age=31536000, immutable' } });
  }
  if (p === '/api/availability') {
    const d = u.searchParams.get('date') || ''; await dateOk(db, d);
    return J(200, { times: await slots(db, d, await pubSvc(db, u.searchParams.get('service'), u.searchParams.get('guest') === '1', (u.searchParams.get('extras') || '').split(',').filter(Boolean)), u.searchParams.get('staff'), await santiExtra(env, d, u.searchParams.get('staff'))) });
  }
  if (p === '/api/queue-info') return J(200, await queueInfo(db));
  if (p === '/api/book' && req.method === 'POST') {
    await spamCheck(req, db, B, 'turno'); await dateOk(db, B.date);
    const s = await pubSvc(db, B.service, !!B.guest, B.extras), st = await staffOk(db, B.staff);
    if (await dupAppt(db, { wa: B.whatsapp, name: B.name }, "a.kind='turno' AND a.staff_id=? AND a.date=? AND a.time=?", [st.id, B.date, B.time], 0, "'pending','done'")) return J(200, { ok: true, dup: true, service: s.name, staff: st.name, date: B.date, time: B.time, price: s.price, products: [], total: s.price });
    if (!(await slots(db, B.date, s, st.id, await santiExtra(env, B.date, st.id))).includes(B.time)) throw err(409, 'Ese horario ya no está disponible');
    const cid = await client(db, B.name, B.whatsapp, B.birthday), id = uid('a');
    const pl = await planItems(db, B.products, []);
    try { await db.batch([db.prepare("INSERT INTO bp_appts(id,client_id,staff_id,service_id,service_name,price,duration,date,time,kind,extras) VALUES(?,?,?,?,?,?,?,?,?,'turno',?)").bind(id, cid, st.id, s.id, s.name, s.price, s.duration, B.date, B.time, exJson(s)), ...itemStmts(db, id, pl.rows)]); } catch (e) { await giveBack(db, pl.rows); throw e; }
    ctx.waitUntil(notifyStaff(env, db, st.id, `Turno nuevo: ${String(B.name || '').slice(0, 30)} · ${B.date.slice(8)}/${B.date.slice(5, 7)} ${B.time}${pl.rows.length ? ' · Productos: ' + itemsText(pl.rows) : ''}`));
    lowNotify(ctx, env, db, pl.low);
    return J(200, { ok: true, service: s.name, staff: st.name, date: B.date, time: B.time, price: s.price, products: pl.rows.map(r => ({ name: r.name, qty: r.qty, price: r.price })), total: s.price + prodSum(pl.rows) });
  }
  if (p === '/api/queue' && req.method === 'POST') {
    await spamCheck(req, db, B, 'fila');
    const s = await pubSvc(db, B.service, !!B.guest, B.extras);
    if (await dupAppt(db, { wa: B.whatsapp, name: B.name }, "a.kind='fila' AND a.service_id=? AND a.date=?", [s.id, n.date], 0) || await dupAppt(db, { wa: B.whatsapp, name: B.name }, "a.kind='fila' AND a.service_id=? AND a.date=?", [s.id, n.date], 900, "'done'")) return J(200, { ok: true, dup: true, service: s.name, position: (await queueInfo(db)).position, products: [], total: s.price });
    const cid = await client(db, B.name, B.whatsapp, B.birthday), info = await queueInfo(db);
    const qid = uid('a'), pl = await planItems(db, B.products, []);
    try { await db.batch([db.prepare("INSERT INTO bp_appts(id,client_id,staff_id,service_id,service_name,price,duration,date,kind,extras) VALUES(?,?,'',?,?,?,?,?,'fila',?)").bind(qid, cid, s.id, s.name, s.price, s.duration, n.date, exJson(s)), ...itemStmts(db, qid, pl.rows)]); } catch (e) { await giveBack(db, pl.rows); throw e; }
    ctx.waitUntil(notifyAll(env, db, `Nuevo en la fila: ${String(B.name || '').slice(0, 30)}${pl.rows.length ? ' · Productos: ' + itemsText(pl.rows) : ''}`));
    lowNotify(ctx, env, db, pl.low);
    return J(200, { ok: true, service: s.name, position: info.position, products: pl.rows.map(r => ({ name: r.name, qty: r.qty, price: r.price })), total: s.price + prodSum(pl.rows) });
  }
  if (p === '/api/login' && req.method === 'POST') {
    const cf = await cfg(db), mx = +cf.pin_max || 5, win = (+cf.pin_lock || 15) * MIN, kS = 'login|' + String(B.staff || '').slice(0, 40), kI = 'loginip|' + await hash(ipOf(req));
    await lockCheck(db, kS, mx, win); await lockCheck(db, kI, mx * 4, win);
    const s = await db.prepare('SELECT id,pin_hash FROM bp_staff WHERE id=? AND active=1').bind(B.staff).first();
    if (!s || s.pin_hash !== await hash(String(B.pin || ''))) { await lockHit(db, kS, win); await lockHit(db, kI, win); throw err(401, 'PIN incorrecto'); }
    await lockClear(db, kS);
    const t = crypto.randomUUID();
    await db.prepare('INSERT INTO bp_sessions(token,staff_id) VALUES(?,?)').bind(t, s.id).run();
    return J(200, { ok: true }, { 'set-cookie': `bp_s=${t}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000` });
  }
  if (p === '/api/recover-info') return J(200, { question: (await cfg(db)).sec_q || null });
  if (p === '/api/recover' && req.method === 'POST') {
    const cf = await cfg(db), k = 'recover', np = String(B.pin || '');
    if (!cf.sec_a) throw err(400, 'Todavía no hay una pregunta de seguridad configurada.');
    await lockCheck(db, k, 5, 60 * MIN); pinRule(np);
    if (await hash('ans|' + norm(B.answer)) !== cf.sec_a) { await lockHit(db, k, 60 * MIN); throw err(401, 'La respuesta no coincide'); }
    const o = await db.prepare("SELECT id FROM bp_staff WHERE role='owner' AND active=1").first();
    await db.batch([db.prepare('UPDATE bp_staff SET pin_hash=? WHERE id=?').bind(await hash(np), o.id), db.prepare('DELETE FROM bp_sessions WHERE staff_id=?').bind(o.id)]);
    await lockClear(db, k); await lockClear(db, 'login|' + o.id);
    return J(200, { ok: true });
  }
  if (p === '/api/logout') return J(200, { ok: true }, { 'set-cookie': 'bp_s=; Path=/; Max-Age=0' });

  if (p === '/api/push-key') return J(200, { key: pushReady(env) ? env.VAPID_PUBLIC : null });
  if (p === '/api/push-sub' && req.method === 'POST') {
    if (!pushReady(env)) throw err(503, 'Los avisos todavía no están configurados.');
    const sub = cleanSub(B.sub), m = await who(req, db), w = String(B.wa || '').replace(/\D/g, '').slice(-10);
    if (!sub || (!m && w.length < 8)) throw err(400, 'Suscripción inválida');
    await saveSub(db, m ? 'staff' : 'client', m ? m.id : w, sub);
    return J(200, { ok: true });
  }
  if (p === '/api/push-unsub' && req.method === 'POST') {
    const m = await who(req, db), e = String(B.endpoint || '');
    if (m) await db.prepare("DELETE FROM bp_subs WHERE endpoint=? AND role='staff' AND ref=?").bind(e, m.id).run();
    else await db.prepare("DELETE FROM bp_subs WHERE endpoint=? AND role='client'").bind(e).run();
    return J(200, { ok: true });
  }
  if (p === '/api/push-test' && req.method === 'POST') {
    const m = await who(req, db); if (!m) throw err(401, 'Tenés que iniciar sesión.');
    if (!pushReady(env)) throw err(503, 'Los avisos todavía no están configurados.');
    return J(200, { ok: true, sent: await pushToRef(env, db, 'staff', m.id, { title: 'Prueba de avisos', body: 'Si ves este aviso, las notificaciones funcionan ✅', url: '/gestion/', tag: 'test-' + Date.now() }, 300) });
  }
  if (p === '/api/my-turns') {
    const w = (u.searchParams.get('wa') || '').replace(/\D/g, '').slice(-10);
    if (w.length < 8) throw err(400, 'WhatsApp inválido');
    const r = (await db.prepare("SELECT a.id,a.date,a.time,a.service_name,a.price,s.name staff,c.name cname FROM bp_appts a JOIN bp_clients c ON c.id=a.client_id JOIN bp_staff s ON s.id=a.staff_id WHERE substr(c.whatsapp,-10)=? AND a.kind='turno' AND a.status='pending' AND a.date>=? ORDER BY a.date,a.time").bind(w, n.date).all()).results;
    await attachItems(db, r); r.forEach(t => { t.total = t.price + prodSum(t.items); });
    return J(200, { turns: r });
  }
  if (p === '/api/my-cancel' && req.method === 'POST') {
    const w = String(B.wa || '').replace(/\D/g, '').slice(-10);
    const a = await db.prepare("SELECT a.id,a.staff_id,a.client_id,a.price,a.date,a.time,a.ext_src,a.ext_id FROM bp_appts a JOIN bp_clients c ON c.id=a.client_id WHERE a.id=? AND substr(c.whatsapp,-10)=? AND a.kind='turno' AND a.status='pending'").bind(B.id, w).first();
    if (!a) throw err(404, 'Turno no encontrado');
    const cf = await cfg(db), mode = ['off', 'fee'].includes(cf.late_mode) ? cf.late_mode : 'warn', hrs = +cf.late_hours || 1, pct = +cf.late_pct || 50;
    const mins = (Date.parse(a.date + 'T00:00:00Z') - Date.parse(n.date + 'T00:00:00Z')) / 60000 + tm(a.time) - n.min, late = mode !== 'off' && mins < hrs * 60, fee = late && mode === 'fee' ? Math.round(a.price * pct / 100) : 0;
    if (late && !B.confirm) throw Object.assign(err(409, `${hrs === 1 ? 'Falta menos de 1 hora' : `Faltan menos de ${hrs} horas`} para tu turno. ` + (fee ? `Si lo cancelás ahora se registra una cancelación tardía de ${money(fee)} (${pct}% del servicio), que se cobra en tu próxima visita.` : 'Avisanos con más tiempo la próxima vez.')), { late: true, fee });
    await guardSanti(env, a, 'cancel', { late: late ? 1 : 0 });
    await db.prepare("UPDATE bp_appts SET status='cancelled' WHERE id=?").bind(a.id).run(); await releaseDead(db);
    if (fee) await db.prepare('INSERT INTO bp_fees(id,client_id,appt_id,amount,date) VALUES(?,?,?,?,?)').bind(uid('f'), a.client_id, a.id, fee, n.date).run();
    ctx.waitUntil(notifyStaff(env, db, a.staff_id, `Turno cancelado${late ? ' a último momento' : ''}: ${a.date.slice(8)}/${a.date.slice(5, 7)} ${a.time}${fee ? ' · Cobrar ' + money(fee) : ''}`, 'cancel'));
    return J(200, { ok: true, late, fee });
  }
  if (p === '/api/pulse') { // chequeo barato para el polling: solo cuenta los turnos de hoy y los avisos sin leer
    const m0 = await who(req, db); if (!m0) throw err(401, 'Sesión vencida');
    const [pa, pb] = await db.batch([db.prepare("SELECT COUNT(*) n,COALESCE(SUM(rowid),0) r,COALESCE(SUM(CASE status WHEN 'done' THEN 1 WHEN 'pending' THEN 2 WHEN 'cancelled' THEN 3 ELSE 4 END),0) s FROM bp_appts WHERE date=?").bind(n.date), db.prepare('SELECT COUNT(*) n FROM bp_notif WHERE staff_id=? AND seen=0').bind(m0.id)]);
    const x = pa.results[0];
    return J(200, { sig: x.n + '.' + x.r + '.' + x.s, unread: pb.results[0].n });
  }
  if (p.startsWith('/api/loy/')) return loyRoute(LOYH, req, db, env, ctx, p, B, n);
  const [me, st] = await whoCfg(req, db); if (!me) throw err(401, 'Sesión vencida');
  if (p.startsWith('/api/fin/')) return finRoute(LOYH, req, db, p, B, me); // PIN de Finanzas (finpin.js)
  if (me.role === 'owner' && FIN_GATED.test(p)) await finGuard(LOYH, db, req); // finanzas, caja, pagos, copias: solo con el PIN de Finanzas puesto
  if (p === '/api/me') return J(200, await meData(db, me, st, n));
  if (p === '/api/boot') { // todo lo que Gestión necesita al abrir, en una sola petición
    const [m, a] = await Promise.all([meData(db, me, st, n), me.role === 'owner' ? adminSafe(req, db, st, n) : null]);
    return J(200, { ...m, admin: a });
  }
  if (p === '/api/appt/done' && req.method === 'POST') {
    const a = await mine(db, me, B.id); let { service_id: sid, service_name: sn, price: pr, duration: du } = a;
    let exs = a.extras, who = a.staff_id; // en la fila general se indica acá de quién fue el corte
    if (a.kind === 'fila') { if (me.role === 'owner') { if (B.staff) who = (await staffOk(db, B.staff)).id; } else if (!who) who = me.id; if (!who) throw err(400, 'Elegí de quién fue el corte'); }
    if (B.serviceId && B.serviceId !== sid) { const s = await svcOf(db, B.serviceId, false); sid = s.id; sn = s.name; pr = s.price; du = s.duration; exs = null; }
    const amt = Number.isFinite(+B.amount) && B.amount !== '' && +B.amount >= 0 ? Math.round(+B.amount) : pr;
    await guardSanti(env, a, 'done', { amount: amt });
    const pt = await db.prepare('SELECT COALESCE(SUM(qty*price),0) t,COALESCE(SUM(ROUND(qty*price*comm_pct/100.0)),0) c FROM bp_items WHERE appt_id=?').bind(a.id).first();
    // Solo cierra si el turno sigue pendiente: si llegan dos pedidos juntos, el segundo no cuenta (ni suma visitas ni plata de más).
    const up = await db.prepare("UPDATE bp_appts SET status='done',staff_id=?,service_id=?,service_name=?,price=?,duration=?,pay=?,amount=?,extras=?,prod_total=?,prod_comm=? WHERE id=? AND status IN ('pending','unrecorded')").bind(who, sid, sn, pr, du, B.pay === 'transferencia' ? 'transferencia' : 'efectivo', amt, exs, pt.t, Math.round(pt.c), a.id).run();
    if (!up.meta.changes) throw err(409, 'Ese turno ya fue cerrado');
    if (a.status === 'unrecorded') await holdBack(db, a.id);
    await db.prepare('UPDATE bp_clients SET visits=visits+1,total_spent=total_spent+?,last_visit=? WHERE id=?').bind(amt + pt.t, a.date, a.client_id).run();
    await loyCredit(LOYH, env, db, ctx, a.id); // fidelización: suma la visita (una sola vez por turno) y avisa por push; nunca rompe el cierre del corte
    return J(200, { ok: true });
  }
  if (p === '/api/appt/status' && req.method === 'POST') {
    const a = await mine(db, me, B.id), s = B.status === 'no_show' ? 'no_show' : 'cancelled';
    await guardSanti(env, a, s === 'no_show' ? 'no_show' : 'cancel');
    const up = await db.prepare("UPDATE bp_appts SET status=? WHERE id=? AND status IN ('pending','unrecorded')").bind(s, a.id).run();
    if (!up.meta.changes) throw err(409, 'Ese turno ya fue cerrado');
    if (s === 'no_show') await db.prepare('UPDATE bp_clients SET no_shows=no_shows+1 WHERE id=?').bind(a.client_id).run();
    if (s === 'cancelled' || s === 'no_show') await releaseDead(db);
    if (s === 'cancelled' && a.kind === 'turno') ctx.waitUntil((async () => notifyClient(env, db, (await db.prepare('SELECT whatsapp FROM bp_clients WHERE id=?').bind(a.client_id).first())?.whatsapp, 'Turno cancelado', `Se canceló tu turno del ${fd(a.date)} a las ${a.time}. Escribinos para reprogramarlo.`))());
    return J(200, { ok: true });
  }

  if (p === '/api/appt/fix' && req.method === 'POST') { // solo el dueño: corrige un turno ya marcado como hecho (servicio, barbero y datos del cliente)
    if (me.role !== 'owner') throw err(403, 'Solo el dueño puede corregir un turno hecho');
    const a = await db.prepare("SELECT * FROM bp_appts WHERE id=? AND status='done' AND kind IN('turno','fila')").bind(String(B.id || '')).first();
    if (!a) throw err(404, 'Turno hecho no encontrado');
    const cur = await db.prepare('SELECT * FROM bp_clients WHERE id=?').bind(a.client_id).first(), ch = [];
    let sid = a.staff_id, sv = { id: a.service_id, name: a.service_name, price: a.price, duration: a.duration }, exs = a.extras, amt = a.amount;
    const hasAmt = B.amount !== '' && B.amount != null && Number.isFinite(+B.amount) && +B.amount >= 0;
    if (B.staff && B.staff !== a.staff_id) {
      if (a.ext_src === SYNC_SRC) throw err(409, 'Este turno viene de la agenda de Santi: no se puede pasar a otro barbero.');
      const s = await staffOk(db, B.staff); sid = s.id; ch.push('barbero → ' + s.name);
    }
    if (B.service && B.service !== a.service_id) {
      const s = await svcOf(db, B.service, false); sv = { id: s.id, name: s.name, price: s.price, duration: s.duration }; exs = null;
      amt = hasAmt ? Math.round(+B.amount) : s.price; ch.push('servicio → ' + s.name);
    } else if (hasAmt && Math.round(+B.amount) !== a.amount) amt = Math.round(+B.amount);
    if (amt !== a.amount) ch.push('monto ' + money(a.amount) + ' → ' + money(amt));
    // cliente: si el WhatsApp es de otro contacto, el corte pasa a ese contacto; si no, se corrigen los datos del contacto
    const nm = String(B.name ?? cur.name).trim().slice(0, 80), wa = String(B.whatsapp ?? cur.whatsapp).replace(/\D/g, ''), bd = B.birthday || null;
    const mostr = cur.id === 'c_mostrador', touch = !mostr || (nm && wa.length >= 8);
    if (bd && !isDate(bd)) throw err(400, 'El cumpleaños no es una fecha válida');
    const pt = a.prod_total || 0, st2 = [];
    let cid = cur.id;
    if (touch) {
      if (!nm) throw err(400, 'Ingresá el nombre');
      if (wa.length < 8) throw err(400, 'Ingresá un WhatsApp válido');
      const other = (await db.prepare('SELECT id,name FROM bp_clients WHERE substr(whatsapp,-10)=? AND id!=? ORDER BY visits DESC,rowid').bind(wa.slice(-10), cur.id).all()).results.find(o => sameName(o.name, nm));
      if (other || mostr) {
        cid = other ? other.id : await client(db, nm, wa, bd);
        if (!mostr) st2.push(db.prepare('UPDATE bp_clients SET visits=MAX(visits-1,0),total_spent=MAX(total_spent-?,0) WHERE id=?').bind(a.amount + pt, cur.id));
        st2.push(db.prepare('UPDATE bp_clients SET visits=visits+1,total_spent=total_spent+?,last_visit=CASE WHEN last_visit IS NULL OR last_visit<? THEN ? ELSE last_visit END WHERE id=?').bind(amt + pt, a.date, a.date, cid));
        ch.push('cliente → ' + (other ? other.name : nm));
      } else {
        if (nm !== cur.name || wa !== cur.whatsapp || (bd && bd !== cur.birthday)) {
          st2.push(db.prepare('UPDATE bp_clients SET name=?,whatsapp=?,birthday=COALESCE(?,birthday) WHERE id=?').bind(nm, wa, bd, cur.id));
          ch.push('datos del cliente');
        }
        if (amt !== a.amount) st2.push(db.prepare('UPDATE bp_clients SET total_spent=MAX(total_spent+?,0) WHERE id=?').bind(amt - a.amount, cur.id));
      }
    } else if (amt !== a.amount) st2.push(db.prepare('UPDATE bp_clients SET total_spent=MAX(total_spent+?,0) WHERE id=?').bind(amt - a.amount, cur.id));
    if (!ch.length) return J(200, { ok: true, changed: false });
    await db.batch([db.prepare('UPDATE bp_appts SET staff_id=?,service_id=?,service_name=?,price=?,duration=?,amount=?,extras=?,client_id=? WHERE id=?').bind(sid, sv.id, sv.name, sv.price, sv.duration, amt, exs, cid, a.id), ...st2]);
    await audit(db, me, 'Corrigió un turno hecho', `${cur.name} · ${fd(a.date)} ${a.time || ''}: ${ch.join(' · ')}`);
    return J(200, { ok: true, changed: true });
  }

  if (p === '/api/appt/del-done' && req.method === 'POST') { // solo el dueño: elimina un turno hecho (p. ej. uno cargado dos veces). Sale de la caja y de las visitas del cliente, y los productos vuelven al stock
    if (me.role !== 'owner') throw err(403, 'Solo el dueño puede eliminar un turno hecho');
    const a = await db.prepare("SELECT a.*,c.name cname FROM bp_appts a JOIN bp_clients c ON c.id=a.client_id WHERE a.id=? AND a.status='done' AND a.kind IN('turno','fila')").bind(String(B.id || '')).first();
    if (!a) throw err(404, 'Turno hecho no encontrado (puede que ya lo hayan eliminado)');
    if (a.ext_src === SYNC_SRC) throw err(409, 'Este turno viene de la agenda de Santi: no se puede eliminar desde acá.');
    await delApptRow(db, me, a);
    return J(200, { ok: true });
  }

  if (p === '/api/sale' && req.method === 'POST') {
    const sf = me.role === 'owner' && B.staff ? await staffOk(db, B.staff) : { id: me.id, name: me.name }, pay = B.pay === 'transferencia' ? 'transferencia' : 'efectivo';
    if (!B.force && (await db.prepare("SELECT id FROM bp_appts WHERE kind='venta' AND status='done' AND staff_id=? AND created_at>=datetime('now','-10 seconds')").bind(sf.id).first())) throw Object.assign(err(409, 'Acabás de registrar otra venta hace unos segundos.'), { soft: true });
    const pl = await planItems(db, B.products, [], true);
    if (!pl.rows.length) throw err(400, 'Elegí al menos un producto');
    const id = uid('a'), tot = prodSum(pl.rows), comm = pl.rows.reduce((t, r) => t + Math.round(r.qty * r.price * r.comm_pct / 100), 0);
    try {
      await db.batch([db.prepare("INSERT INTO bp_appts(id,client_id,staff_id,service_id,service_name,price,duration,date,time,kind,status,pay,amount,prod_total,prod_comm) VALUES(?,?,?,?,?,0,0,?,?,'venta','done',?,0,?,?)").bind(id, 'c_mostrador', sf.id, 'venta', 'Venta de productos', n.date, hm(n.min), pay, tot, comm), ...itemStmts(db, id, pl.rows)]);
    } catch (e) { await giveBack(db, pl.rows); throw e; }
    lowNotify(ctx, env, db, pl.low);
    // Fidelización: si se indicó un cliente, la venta le suma puntos (la venta sigue guardada como de mostrador: caja y stock no cambian).
    const lc = B.client ? await db.prepare("SELECT id FROM bp_clients WHERE id=? AND id!='c_mostrador'").bind(String(B.client)).first() : null;
    if (lc) await loyCredit(LOYH, env, db, ctx, id, lc.id);
    return J(200, { ok: true, id, total: tot });
  }
  if (p === '/api/sale/void' && req.method === 'POST') {
    const a = await db.prepare("SELECT id,staff_id,date,prod_total FROM bp_appts WHERE id=? AND kind='venta' AND status='done'").bind(String(B.id || '')).first();
    if (!a || (me.role !== 'owner' && a.staff_id !== me.id)) throw err(404, 'Venta no encontrada');
    if (me.role !== 'owner' && a.date !== n.date) throw err(403, 'Solo se puede anular una venta del día');
    await db.prepare("UPDATE bp_appts SET status='cancelled' WHERE id=?").bind(a.id).run();
    await releaseDead(db);
    await audit(db, me, 'Venta anulada', money(a.prod_total));
    return J(200, { ok: true });
  }
  if (p === '/api/pin/change' && req.method === 'POST') {
    const cf = await cfg(db), mx = +cf.pin_max || 5, win = (+cf.pin_lock || 15) * MIN, k = 'login|' + me.id, np = String(B.pin || '');
    await lockCheck(db, k, mx, win);
    const s = await db.prepare('SELECT pin_hash FROM bp_staff WHERE id=?').bind(me.id).first();
    if (s.pin_hash !== await hash(String(B.current || ''))) { await lockHit(db, k, win); throw err(401, 'El PIN actual no es correcto'); }
    pinRule(np);
    const tk = (req.headers.get('cookie') || '').match(/bp_s=([\w-]+)/)?.[1];
    await db.batch([db.prepare('UPDATE bp_staff SET pin_hash=? WHERE id=?').bind(await hash(np), me.id), db.prepare('DELETE FROM bp_sessions WHERE staff_id=? AND token!=?').bind(me.id, tk)]);
    await lockClear(db, k);
    return J(200, { ok: true });
  }
  if (p === '/api/agenda') {
    const d = u.searchParams.get('date') || n.date; if (!isDate(d)) throw err(400, 'Fecha inválida');
    const sid = me.role === 'owner' ? (u.searchParams.get('staff') || 'all') : me.id, one = sid !== 'all';
    const W = `FROM bp_appts a JOIN bp_clients c ON c.id=a.client_id JOIN bp_staff s ON s.id=a.staff_id WHERE a.kind='turno' AND a.date=? AND a.status!='cancelled' ${one ? 'AND a.staff_id=?' : ''}`, WF = `FROM bp_appts a JOIN bp_clients c ON c.id=a.client_id LEFT JOIN bp_staff s ON s.id=a.staff_id WHERE a.kind='fila' AND a.date=? AND a.status!='cancelled' ${one ? "AND (a.staff_id=? OR a.staff_id='')" : ''}`, wa = one ? [d, sid] : [d];
    const r = await db.batch([...closeOldRead(db),
      db.prepare(`SELECT a.id,a.kind,a.date,a.time,a.duration,a.staff_id,a.service_id,a.service_name,a.price,a.amount,a.status,a.created_at,a.extras,c.id client_id,c.notes,(SELECT COALESCE(SUM(f.amount),0) FROM bp_fees f WHERE f.client_id=c.id AND f.paid=0) debt,c.name cname,c.whatsapp,c.birthday,c.visits,s.name sname ${W} ORDER BY a.time,a.created_at`).bind(...wa),
      db.prepare(`SELECT ${ITEM_COLS} FROM bp_items i WHERE i.appt_id IN (SELECT a.id ${W}) ORDER BY i.rowid`).bind(...wa),
      db.prepare(`SELECT b.*,s.name sname FROM bp_blocks b LEFT JOIN bp_staff s ON s.id=b.staff_id WHERE b.d2>=? ${one ? 'AND (b.staff_id IS NULL OR b.staff_id=?)' : ''} ORDER BY b.d1,b.t1`).bind(...(one ? [n.date, sid] : [n.date])),
      db.prepare(`SELECT a.id,a.kind,a.date,a.time,a.duration,a.staff_id,a.service_id,a.service_name,a.price,a.amount,a.status,a.created_at,a.extras,c.id client_id,c.notes,(SELECT COALESCE(SUM(f.amount),0) FROM bp_fees f WHERE f.client_id=c.id AND f.paid=0) debt,c.name cname,c.whatsapp,c.birthday,c.visits,s.name sname ${WF} ORDER BY a.created_at`).bind(...wa),
      db.prepare(`SELECT ${ITEM_COLS} FROM bp_items i WHERE i.appt_id IN (SELECT a.id ${WF}) ORDER BY i.rowid`).bind(...wa)]);
    const appts = r[3].results; appts.forEach(a => { a.cumple = !!a.birthday && a.birthday.slice(5) === d.slice(5); });
    attachRows(appts, r[4].results);
    const fila = r[6].results; fila.forEach(a => { a.cumple = !!a.birthday && a.birthday.slice(5) === d.slice(5); }); attachRows(fila, r[7].results);
    return J(200, { date: d, today: n.date, appts, fila, blocks: r[5].results });
  }
  if (p === '/api/appt/create' && req.method === 'POST') {
    const sf = me.role === 'owner' ? await staffOk(db, B.staff) : { id: me.id, name: me.name }, s0 = await svcOf(db, B.service, false), s = await withExtras(db, s0, B.extras, s0.id, true);
    // Desde el panel se carga libre: cualquier día y hora, sin chequear choques, bloqueos ni horario de atención (la reserva online sigue con sus reglas).
    if (!isDate(B.date) || !isTime(B.time)) throw err(400, 'Elegí una fecha y una hora válidas');
    const dup = B.fresh ? null : await dupAppt(db, { wa: B.whatsapp, name: B.name }, "a.kind='turno' AND a.staff_id=? AND a.date=? AND a.time=?", [sf.id, B.date, B.time], 0, "'pending','done'");
    if (dup) { await audit(db, me, 'Turno repetido (no se duplicó)', `${String(B.name || '').slice(0, 40)} · ${fd(B.date)} ${B.time} · ${sf.name}`).catch(() => {}); return J(200, { ok: true, id: dup.id, dup: true }); }
    const cid = await client(db, B.name, B.whatsapp, null, { id: B.client_id, fresh: !!B.fresh }), id = uid('a'), pr = B.price !== '' && B.price != null && Number.isFinite(+B.price) && +B.price >= 0 ? Math.round(+B.price) : s.price;
    const pl = await planItems(db, B.products, []);
    try { await db.batch([db.prepare("INSERT INTO bp_appts(id,client_id,staff_id,service_id,service_name,price,duration,date,time,kind,extras) VALUES(?,?,?,?,?,?,?,?,?,'turno',?)").bind(id, cid, sf.id, s.id, s.name, pr, s.duration, B.date, B.time, exJson(s)), ...itemStmts(db, id, pl.rows)]); } catch (e) { await giveBack(db, pl.rows); throw e; }
    await audit(db, me, 'Turno cargado', `${String(B.name || '').slice(0, 40)} · ${fd(B.date)} ${B.time} · ${s.name} · ${sf.name}${B.date < n.date ? ' · ⚠ fecha pasada' : ''}`).catch(() => {});
    lowNotify(ctx, env, db, pl.low);
    if (sf.id !== me.id) ctx.waitUntil(notifyStaff(env, db, sf.id, `Te cargaron un turno: ${String(B.name || '').slice(0, 30)} · ${fd(B.date)} ${B.time}`));
    return J(200, { ok: true, id });
  }
  if (p === '/api/queue/add' && req.method === 'POST') { // se anota en la fila general a quien llegó sin turno; el barbero se indica al cerrar el corte
    const s0 = await svcOf(db, B.service, false), s = await withExtras(db, s0, B.extras, s0.id, true);
    const dup = B.fresh ? null : await dupAppt(db, { wa: B.whatsapp, name: B.name }, "a.kind='fila' AND a.service_id=? AND a.date=?", [s0.id, n.date], 0) || await dupAppt(db, { wa: B.whatsapp, name: B.name }, "a.kind='fila' AND a.service_id=? AND a.date=?", [s0.id, n.date], 900, "'done'");
    if (dup) return J(200, { ok: true, id: dup.id, dup: true, position: (await queueInfo(db)).position });
    const cid = await client(db, B.name, B.whatsapp, null, { id: B.client_id, fresh: !!B.fresh }), id = uid('a'), pr = B.price !== '' && B.price != null && Number.isFinite(+B.price) && +B.price >= 0 ? Math.round(+B.price) : s.price;
    const pos = (await queueInfo(db)).position, pl = await planItems(db, B.products, []);
    try { await db.batch([db.prepare("INSERT INTO bp_appts(id,client_id,staff_id,service_id,service_name,price,duration,date,kind,extras) VALUES(?,?,'',?,?,?,?,?,'fila',?)").bind(id, cid, s.id, s.name, pr, s.duration, n.date, exJson(s)), ...itemStmts(db, id, pl.rows)]); } catch (e) { await giveBack(db, pl.rows); throw e; }
    lowNotify(ctx, env, db, pl.low);
    return J(200, { ok: true, id, position: pos });
  }
  if (p === '/api/appt/move' && req.method === 'POST') {
    const a = await mine(db, me, B.id);
    if (a.status !== 'pending') throw err(409, 'Solo se pueden mover o editar turnos pendientes');
    let sid = a.staff_id, date = a.date, time = a.time, sv = { id: a.service_id, name: a.service_name, price: a.price, duration: a.duration };
    let exs = a.extras;
    if ((B.service && B.service !== a.service_id) || Array.isArray(B.extras)) { const s = await svcOf(db, B.service || a.service_id, false), x = await withExtras(db, { id: s.id, name: s.name, price: s.price, duration: s.duration }, Array.isArray(B.extras) ? B.extras : [], s.id, true); sv = { id: x.id, name: x.name, price: x.price, duration: x.duration }; exs = exJson(x); }
    if (B.price !== '' && B.price != null && Number.isFinite(+B.price) && +B.price >= 0) sv.price = Math.round(+B.price);
    if (a.kind === 'turno') {
      if (B.date) date = B.date; if (B.time) time = B.time;
      if (me.role === 'owner' && B.staff) sid = (await staffOk(db, B.staff)).id;
      if (!isDate(date) || !isTime(time)) throw err(400, 'Elegí una fecha y una hora válidas');
    }
    const moved = a.kind === 'turno' && (date !== a.date || time !== a.time || sid !== a.staff_id);
    if (moved && a.ext_src === SYNC_SRC) {
      if (sid !== a.staff_id) throw err(409, 'Este turno viene de la agenda de Santi: no se puede pasar a otro barbero.');
      await guardSanti(env, a, 'move', { date, time, duration: sv.duration });
    }
    let pl = null;
    if (Array.isArray(B.products)) pl = await planItems(db, B.products, (await db.prepare('SELECT * FROM bp_items WHERE appt_id=?').bind(a.id).all()).results);
    await db.prepare('UPDATE bp_appts SET staff_id=?,service_id=?,service_name=?,price=?,duration=?,date=?,time=?,extras=?,reminded=0 WHERE id=?').bind(sid, sv.id, sv.name, sv.price, sv.duration, date, time, exs, a.id).run();
    if (pl) { await db.batch([db.prepare('DELETE FROM bp_items WHERE appt_id=?').bind(a.id), ...itemStmts(db, a.id, pl.rows)]); lowNotify(ctx, env, db, pl.low); }
    if (moved) {
      const c = await db.prepare('SELECT whatsapp FROM bp_clients WHERE id=?').bind(a.client_id).first();
      ctx.waitUntil(notifyClient(env, db, c?.whatsapp, 'Tu turno cambió', `Tu turno pasó al ${fd(date)} a las ${time}.`));
      if (sid !== a.staff_id) ctx.waitUntil(notifyStaff(env, db, sid, `Te asignaron un turno: ${fd(date)} ${time}`));
    }
    return J(200, { ok: true, moved });
  }
  if (p === '/api/block' && req.method === 'POST') {
    const d1 = B.from, d2 = B.to || B.from, t1 = B.t1 || null, t2 = B.t2 || null, all = me.role === 'owner' && (!B.staff || B.staff === 'all');
    const sid = all ? null : me.role === 'owner' ? (await staffOk(db, B.staff)).id : me.id;
    if (!isDate(d1) || !isDate(d2) || d2 < d1 || d1 < n.date) throw err(400, 'Elegí fechas desde hoy (el "hasta" no puede ser anterior al "desde")');
    if ((t1 || t2) && (!isTime(t1) || !isTime(t2) || t1 >= t2)) throw err(400, 'Revisá las horas: la de fin tiene que ser posterior a la de inicio');
    await db.prepare('INSERT INTO bp_blocks(id,staff_id,d1,d2,t1,t2,note) VALUES(?,?,?,?,?,?,?)').bind(uid('b'), sid, d1, d2, t1, t2, String(B.note || '').trim().slice(0, 80)).run();
    const rows = (await db.prepare(`SELECT a.id,a.date,a.time,a.duration,a.staff_id,a.service_id,a.service_name,a.price,a.kind,a.status,c.name cname,c.whatsapp,s.name sname FROM bp_appts a JOIN bp_clients c ON c.id=a.client_id JOIN bp_staff s ON s.id=a.staff_id WHERE a.kind='turno' AND a.status='pending' AND a.date BETWEEN ? AND ? ${sid ? 'AND a.staff_id=?' : ''} ORDER BY a.date,a.time`).bind(...(sid ? [d1, d2, sid] : [d1, d2])).all()).results;
    return J(200, { ok: true, affected: rows.filter(a => !t1 || (tm(a.time) < tm(t2) && tm(t1) < tm(a.time) + a.duration)) });
  }
  if (p === '/api/block/del' && req.method === 'POST') {
    const b = await db.prepare('SELECT staff_id FROM bp_blocks WHERE id=?').bind(B.id).first();
    if (!b || (me.role !== 'owner' && b.staff_id !== me.id)) throw err(404, 'Bloqueo no encontrado');
    await db.prepare('DELETE FROM bp_blocks WHERE id=?').bind(B.id).run();
    return J(200, { ok: true });
  }
  if (p === '/api/notifs') {
    const cnt = db.prepare('SELECT COUNT(*) n FROM bp_notif WHERE staff_id=? AND seen=0').bind(me.id);
    if (u.searchParams.get('count')) return J(200, { unread: (await cnt.first()).n });
    const [a, b] = await db.batch([db.prepare('SELECT id,kind,body,seen,created_at FROM bp_notif WHERE staff_id=? AND kind!=? ORDER BY rowid DESC LIMIT 50').bind(me.id, 'reminder'), cnt]);
    return J(200, { items: a.results, unread: b.results[0].n });
  }
  if (p === '/api/notifs/read' && req.method === 'POST') {
    if (B.all) await db.prepare('UPDATE bp_notif SET seen=1 WHERE staff_id=?').bind(me.id).run();
    else await db.prepare('UPDATE bp_notif SET seen=1 WHERE id=? AND staff_id=?').bind(String(B.id || ''), me.id).run();
    return J(200, { ok: true });
  }
  if (p === '/api/fees/paid' && req.method === 'POST') {
    const pay = B.pay === 'transferencia' ? 'transferencia' : 'efectivo', tot = (await db.prepare('SELECT COALESCE(SUM(amount),0) t FROM bp_fees WHERE client_id=? AND paid=0').bind(String(B.client || '')).first()).t;
    await db.prepare('UPDATE bp_fees SET paid=1,paid_date=?,pay=? WHERE client_id=? AND paid=0').bind(n.date, pay, String(B.client || '')).run();
    if (tot) await audit(db, me, 'Cobro de cancelación', `${money(tot)} · ${pay}`);
    return J(200, { ok: true });
  }
  if (p === '/api/client/find' && req.method === 'POST') { // sugerencias al cargar un turno (dueño y barberos): busca en TODOS los clientes, sin importar tildes/mayúsculas ni el orden de las palabras
    const raw = String(B.q || '').slice(0, 40), q = nrm(raw), d = raw.replace(/\D/g, '');
    if (q.length < 2 && d.length < 3) return J(200, { clients: [] });
    const all = (await db.prepare("SELECT id,name,whatsapp FROM bp_clients WHERE id!='c_mostrador' ORDER BY last_visit IS NULL,last_visit DESC").all()).results;
    const words = q.split(' ').filter(Boolean);
    const hit = all.filter(c => { const n = nrm(c.name); return (words.length && words.every(x => n.includes(x))) || (d.length > 2 && String(c.whatsapp).includes(d)); });
    return J(200, { clients: hit.slice(0, 8) });
  }
  if (p === '/api/client/note' && req.method === 'POST') {
    if (!(await db.prepare('SELECT id FROM bp_clients WHERE id=?').bind(B.id).first())) throw err(404, 'Cliente no encontrado');
    await db.prepare('UPDATE bp_clients SET notes=? WHERE id=?').bind(String(B.notes || '').trim().slice(0, 300), B.id).run();
    return J(200, { ok: true });
  }
  if (me.role !== 'owner') throw err(403, 'Solo el dueño puede ver esto');
  if (p === '/api/admin') return J(200, await adminSafe(req, db, st, n));
  if (p === '/api/admin/sync/retry' && req.method === 'POST') { // vuelve a mandar a Santi un turno que no pudo cargarse
    const r = await db.prepare("SELECT a.status FROM bp_sync_out o LEFT JOIN bp_appts a ON a.id=o.appt_id WHERE o.appt_id=? AND o.estado='error'").bind(String(B.id || '')).first();
    if (!r) throw err(404, 'Ese aviso ya no existe');
    if (r.status !== 'pending') throw err(409, 'Ese turno ya no está pendiente, no se puede reenviar. Descartá el aviso.');
    await db.prepare("UPDATE bp_sync_out SET estado='pendiente',intentos=0,proximo=0,ultimo_error=NULL WHERE appt_id=?").bind(String(B.id)).run();
    return J(200, { ok: true });
  }
  if (p === '/api/admin/sync/discard' && req.method === 'POST') {
    await db.prepare("UPDATE bp_sync_out SET estado='descartado' WHERE appt_id=? AND estado='error'").bind(String(B.id || '')).run();
    await audit(db, me, 'Descartó un aviso de envío a Santi', String(B.id || '').slice(0, 40));
    return J(200, { ok: true });
  }
  if (p === '/api/admin/clients/dups') return J(200, { groups: await dupGroups(db) });
  if (p === '/api/admin/client/merge' && req.method === 'POST') { // junta dos fichas del mismo cliente (mismo WhatsApp escrito distinto) en una sola
    const keep = String(B.keep || ''), drop = String(B.drop || '');
    if (!keep || keep === drop) throw err(400, 'Elegí dos fichas distintas');
    const k = await db.prepare('SELECT * FROM bp_clients WHERE id=?').bind(keep).first(), d0 = await db.prepare('SELECT * FROM bp_clients WHERE id=?').bind(drop).first();
    if (!k || !d0) throw err(404, 'No se encontró la ficha (puede que ya la hayan unificado)');
    if (k.whatsapp.slice(-10) !== d0.whatsapp.slice(-10)) throw err(409, 'Solo se pueden unificar fichas con el mismo WhatsApp.');
    const clash = (await db.prepare("SELECT a.*,c.name cname FROM bp_appts a JOIN bp_clients c ON c.id=a.client_id WHERE a.client_id=? AND a.kind='turno' AND a.status IN('pending','done') AND a.ext_src IS NULL AND EXISTS (SELECT 1 FROM bp_appts b WHERE b.client_id=? AND b.kind='turno' AND b.status IN('pending','done') AND b.ext_src IS NULL AND b.staff_id=a.staff_id AND b.date=a.date AND b.time=a.time)").bind(d0.id, k.id).all()).results;
    for (const a of clash) await delApptRow(db, me, a); // turnos repetidos entre las dos fichas: queda el de la ficha principal
    const d = await db.prepare('SELECT * FROM bp_clients WHERE id=?').bind(d0.id).first();
    await db.batch([
      db.prepare('UPDATE bp_appts SET client_id=? WHERE client_id=?').bind(k.id, d.id),
      db.prepare('UPDATE bp_fees SET client_id=? WHERE client_id=?').bind(k.id, d.id),
      db.prepare('UPDATE bp_clients SET visits=visits+?,no_shows=no_shows+?,total_spent=total_spent+?,last_visit=CASE WHEN ? IS NOT NULL AND (last_visit IS NULL OR ?>last_visit) THEN ? ELSE last_visit END,birthday=COALESCE(birthday,?),notes=COALESCE(notes,?) WHERE id=?').bind(d.visits || 0, d.no_shows || 0, d.total_spent || 0, d.last_visit, d.last_visit, d.last_visit, d.birthday, d.notes, k.id),
      db.prepare('DELETE FROM bp_clients WHERE id=?').bind(d.id)]);
    await audit(db, me, 'Unificó clientes', `${d.name} (${d.whatsapp}) → ${k.name} (${k.whatsapp})`);
    return J(200, { ok: true });
  }
  if (p === '/api/admin/restore' && req.method === 'POST') { // carga una copia de seguridad: 'merge' = recupera lo que falta (no pisa nada); 'replace' = deja los datos como estaban en la copia
    const d = B.data, mode = B.mode === 'replace' ? 'replace' : 'merge';
    if (!d || d.app !== 'fausto-furlano-barbershop' || !d.tablas || typeof d.tablas !== 'object') throw err(400, 'Ese archivo no es una copia de esta app');
    const SKIP = new Set(['bp_staff', 'bp_sync_out', 'bp_tomb', 'bp_audit', 'bp_sessions', 'bp_limits', 'bp_subs']); // equipo y PINs, cola de Santi, registro y sesiones no se tocan
    const real = (await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND substr(name,1,3)='bp_'").all()).results.map(x => x.name);
    const trg = (await db.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger' AND tbl_name='bp_appts'").all()).results;
    const stm = [], per = {}; let rows = 0;
    for (const t of Object.keys(d.tablas)) {
      const list = d.tablas[t];
      if (SKIP.has(t) || !real.includes(t) || !Array.isArray(list) || (t === 'bp_images' && !d.completa)) continue;
      const cols = (await db.prepare(`SELECT name FROM pragma_table_info('${t}')`).all()).results.map(x => x.name);
      if (mode === 'replace') stm.push(db.prepare(t === 'bp_settings' ? "DELETE FROM bp_settings WHERE substr(k,1,4)<>'sec_' AND k<>'last_backup'" : `DELETE FROM ${t}`));
      for (const r of list) {
        if (!r || typeof r !== 'object') continue;
        if (t === 'bp_settings' && (/^sec_/.test(r.k) || r.k === 'last_backup')) continue;
        const ks = Object.keys(r).filter(k => cols.includes(k)); if (!ks.length) continue;
        stm.push(db.prepare(`INSERT OR ${mode === 'replace' ? 'REPLACE' : 'IGNORE'} INTO ${t}(${ks.join(',')}) VALUES(${ks.map(() => '?').join(',')})`).bind(...ks.map(k => r[k] !== null && typeof r[k] === 'object' ? JSON.stringify(r[k]) : r[k])));
        rows++; per[t] = (per[t] || 0) + 1;
      }
    }
    if (!rows) throw err(400, 'La copia no tiene datos para restaurar');
    if (stm.length > 6000) throw err(413, 'La copia es demasiado grande para cargarla de una vez. Probá con "Recuperar lo que falta".');
    // Los triggers que mandan turnos a Santi se sacan mientras se carga (y se vuelven a crear en la misma operación): restaurar no reenvía nada.
    await db.batch([...trg.map(x => db.prepare(`DROP TRIGGER IF EXISTS ${x.name}`)), ...stm, ...trg.map(x => db.prepare(x.sql))]);
    await audit(db, me, 'Restauró una copia de seguridad', `${mode === 'replace' ? 'Reemplazo total' : 'Recuperó lo que faltaba'} · ${rows} filas · copia del ${String(d.fecha || '').slice(0, 10)}`);
    return J(200, { ok: true, rows, per });
  }
  if (p === '/api/admin/backup') { // copia de seguridad completa para guardar fuera de Cloudflare (sin PINs ni sesiones)
    const full = u.searchParams.get('full') === '1', skip = ['bp_sessions', 'bp_limits', 'bp_subs', ...(full ? [] : ['bp_images'])];
    const tables = (await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND substr(name,1,3)='bp_' ORDER BY name").all()).results.map(x => x.name).filter(t => !skip.includes(t)), out = { app: 'fausto-furlano-barbershop', fecha: new Date().toISOString(), completa: full, tablas: {} };
    for (const t of tables) { let rows = (await db.prepare(`SELECT * FROM ${t}`).all()).results; if (t === 'bp_staff') rows = rows.map(r => ({ ...r, pin_hash: '(reiniciar)' })); if (t === 'bp_settings') rows = rows.filter(r => !/^sec_/.test(r.k)); out.tablas[t] = rows; }
    await db.prepare("INSERT OR REPLACE INTO bp_settings(k,v) VALUES('last_backup',?)").bind(out.fecha).run();
    await audit(db, me, 'Descargó una copia de seguridad', `${tables.length} tablas`);
    return new Response(JSON.stringify(out), { headers: { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="copia-barberia-${n.date}.json"`, 'cache-control': 'no-store' } });
  }
  if (p === '/api/admin/client/appts') { // historial de turnos de un cliente: día, hora, servicio, quién cortó y estado
    const cid = String(u.searchParams.get('id') || '');
    if (!(await db.prepare('SELECT id FROM bp_clients WHERE id=?').bind(cid).first())) throw err(404, 'Cliente no encontrado');
    const rows = (await db.prepare("SELECT a.id,a.kind,a.date,a.time,a.service_name,a.status,a.amount,a.price,a.prod_total,a.ext_src,a.staff_id,s.name sname FROM bp_appts a LEFT JOIN bp_staff s ON s.id=a.staff_id WHERE a.client_id=? AND a.kind IN('turno','fila') ORDER BY a.date DESC,a.time DESC,a.created_at DESC LIMIT 200").bind(cid).all()).results;
    return J(200, { items: rows.map(r => ({ id: r.id, kind: r.kind, date: r.date, time: r.time, service: r.service_name, status: r.status, staff: r.sname || '', amount: (r.status === 'done' ? (r.amount || 0) + (r.prod_total || 0) : r.price || 0), linked: r.ext_src === SYNC_SRC, locked: r.ext_src === SYNC_SRC && !['pending', 'cancelled'].includes(r.status) })) });
  }
  if (p === '/api/admin/client/dedupe' && req.method === 'POST') { // deja un solo turno por (barbero, día, hora): conserva el hecho, o el más antiguo
    const rows = (await db.prepare("SELECT a.*,c.name cname FROM bp_appts a JOIN bp_clients c ON c.id=a.client_id WHERE a.client_id=? AND a.kind='turno' AND a.status IN('pending','done') AND a.ext_src IS NULL ORDER BY (a.status='done') DESC,a.created_at ASC,a.id ASC").bind(String(B.id || '')).all()).results, seen = new Set();
    let removed = 0;
    for (const a of rows) { const k = a.staff_id + '|' + a.date + '|' + a.time; if (!seen.has(k)) { seen.add(k); continue; }
      if (await db.prepare('SELECT id FROM bp_fees WHERE appt_id=?').bind(a.id).first()) continue;
      await delApptRow(db, me, a); removed++; }
    return J(200, { ok: true, removed });
  }
  if (p === '/api/appt/del' && req.method === 'POST') { // solo el dueño: borra un turno de la ficha del cliente (p. ej. uno cargado dos veces), en cualquier estado
    const a = await db.prepare("SELECT a.*,c.name cname FROM bp_appts a JOIN bp_clients c ON c.id=a.client_id WHERE a.id=? AND a.kind IN('turno','fila')").bind(String(B.id || '')).first();
    if (!a) throw err(404, 'Ese turno no existe (puede que ya lo hayan borrado)');
    const linked = a.ext_src === SYNC_SRC;
    if (linked && !['pending', 'cancelled'].includes(a.status)) throw err(409, 'Este turno ya figura como ' + (a.status === 'done' ? 'hecho' : 'cerrado') + ' en el sistema de Santi y no se puede deshacer desde acá. Borralo también en su sistema si hace falta.');
    if (await db.prepare('SELECT id FROM bp_fees WHERE appt_id=?').bind(a.id).first()) throw err(409, 'Tiene una cancelación con cobro asociado, no se puede borrar.');
    if (linked) { // se deja la marca ANTES de avisar a Santi, así su aviso de vuelta no recrea el turno; si Santi no responde, se saca y no se borra nada
      await db.prepare('INSERT OR REPLACE INTO bp_tomb(ext_id,t) VALUES(?,?)').bind(a.ext_id, Date.now()).run();
      if (a.status === 'pending') { try { await guardSanti(env, a, 'remove'); } catch (e) { await db.prepare('DELETE FROM bp_tomb WHERE ext_id=?').bind(a.ext_id).run(); throw e; } }
    }
    await delApptRow(db, me, a);
    return J(200, { ok: true, santi: linked });
  }
  if (p === '/api/admin/expense' && req.method === 'POST') {
    const c = String(B.concept || '').trim().slice(0, 80), a = Math.round(+B.amount), d = B.date ? String(B.date) : n.date, pay = B.cash ? 'efectivo' : null;
    const cat = ['Alquiler', 'Insumos', 'Servicios', 'Publicidad', 'Sueldos', 'Otros'].includes(B.category) ? B.category : 'Otros';
    if (!c || !(a > 0)) throw err(400, 'Completá concepto y monto');
    if (!isDate(d) || d > n.date || d < addD(n.date, -400)) throw err(400, 'Elegí una fecha válida (hoy o anterior)');
    if (B.id) {
      const old = await db.prepare('SELECT * FROM bp_expenses WHERE id=?').bind(B.id).first();
      if (!old) throw err(404, 'Gasto no encontrado');
      await db.prepare('UPDATE bp_expenses SET date=?,concept=?,amount=?,category=?,pay=? WHERE id=?').bind(d, c, a, cat, pay, B.id).run();
      await audit(db, me, 'Gasto editado', `${old.concept} ${money(old.amount)} (${old.date}) → ${c} ${money(a)} (${d})`);
      return J(200, { ok: true });
    }
    // Atómico: si ya hay uno igual (mismo día, concepto y monto) no lo inserta, salvo que venga confirmado (force)
    const r = await db.prepare('INSERT INTO bp_expenses(id,date,concept,amount,category,pay) SELECT ?,?,?,?,?,? WHERE ?=1 OR NOT EXISTS (SELECT 1 FROM bp_expenses WHERE date=? AND LOWER(concept)=LOWER(?) AND amount=?)').bind(uid('e'), d, c, a, cat, pay, B.force ? 1 : 0, d, c, a).run();
    if (!r.meta.changes) throw Object.assign(err(409, 'Ya hay un gasto igual cargado ese día.'), { soft: true });
    await audit(db, me, 'Gasto cargado', `${c} ${money(a)} (${cat}, ${d})`);
    return J(200, { ok: true });
  }
  if (p === '/api/admin/expense/del' && req.method === 'POST') {
    const old = await db.prepare('SELECT * FROM bp_expenses WHERE id=?').bind(String(B.id || '')).first();
    if (!old) throw err(404, 'Gasto no encontrado');
    await db.prepare('DELETE FROM bp_expenses WHERE id=?').bind(old.id).run();
    await audit(db, me, 'Gasto borrado', `${old.concept} ${money(old.amount)} (${old.date})`);
    return J(200, { ok: true });
  }
  if (p === '/api/admin/recurring' && req.method === 'POST') {
    const c = String(B.concept || '').trim().slice(0, 80), a = Math.round(+B.amount), day = Math.round(+B.day), pay = B.cash ? 'efectivo' : null, act = B.active === false ? 0 : 1;
    const cat = ['Alquiler', 'Insumos', 'Servicios', 'Publicidad', 'Sueldos', 'Otros'].includes(B.category) ? B.category : 'Otros';
    if (!c || !(a > 0)) throw err(400, 'Completá concepto y monto');
    if (!(day >= 1 && day <= 28)) throw err(400, 'El día va de 1 a 28');
    if (B.id) {
      if (!(await db.prepare('SELECT id FROM bp_recurring WHERE id=?').bind(B.id).first())) throw err(404, 'Gasto fijo no encontrado');
      await db.prepare('UPDATE bp_recurring SET concept=?,category=?,amount=?,day=?,pay=?,active=? WHERE id=?').bind(c, cat, a, day, pay, act, B.id).run();
      await audit(db, me, 'Gasto fijo editado', `${c} ${money(a)} · día ${day}${act ? '' : ' (pausado)'}`);
    } else {
      const ym = n.date.slice(0, 7), last = day >= +n.date.slice(8) ? ymAdd(ym, -1) : ym;
      await db.prepare('INSERT INTO bp_recurring(id,concept,category,amount,day,pay,active,last_month) VALUES(?,?,?,?,?,?,?,?)').bind(uid('rc'), c, cat, a, day, pay, act, last).run();
      await audit(db, me, 'Gasto fijo creado', `${c} ${money(a)} · día ${day}`);
      await runRecurring(db, n);
    }
    return J(200, { ok: true });
  }
  if (p === '/api/admin/recurring/del' && req.method === 'POST') {
    const old = await db.prepare('SELECT * FROM bp_recurring WHERE id=?').bind(String(B.id || '')).first();
    if (!old) throw err(404, 'Gasto fijo no encontrado');
    await db.prepare('DELETE FROM bp_recurring WHERE id=?').bind(old.id).run();
    await audit(db, me, 'Gasto fijo borrado', `${old.concept} ${money(old.amount)}`);
    return J(200, { ok: true });
  }
  if (p === '/api/admin/cash/day' && req.method === 'POST') return J(200, await cashDay(db, cashDate(B, n))); // para el selector de día del cierre de caja
  if (p === '/api/admin/cash' && req.method === 'POST') { // cierra la caja de hoy o de un día anterior (B.date)
    const counted = Math.round(+B.counted);
    if (!(counted >= 0) || B.counted === '' || B.counted == null) throw err(400, 'Ingresá cuánto hay en la caja');
    const day = cashDate(B, n), exp = (await cashDay(db, day)).expected;
    await db.prepare('INSERT OR REPLACE INTO bp_cash(date,expected,counted,diff,staff_id,staff_name) VALUES(?,?,?,?,?,?)').bind(day, exp, counted, counted - exp, me.id, me.name).run();
    await audit(db, me, 'Cierre de caja', `${day !== n.date ? fd(day) + ' · ' : ''}Esperado ${money(exp)} · contado ${money(counted)} · diferencia ${money(counted - exp)}`);
    return J(200, { ok: true, expected: exp, diff: counted - exp, date: day });
  }
  if (p === '/api/admin/history') {
    const cur = n.date.slice(0, 7), first = ymAdd(cur, -11) + '-01', pct = +st.commission;
    const sta = (await db.prepare('SELECT id,name,role,comm FROM bp_staff').all()).results, by = Object.fromEntries(sta.map(x => [x.id, x]));
    const M = Object.fromEntries(Array.from({ length: 12 }, (_, i) => ymAdd(cur, -i)).map(m => [m, { m, income: 0, commissions: 0, expenses: 0, n: 0, staff: [] }]));
    for (const r of (await db.prepare("SELECT substr(date,1,7) m,staff_id,COALESCE(SUM(amount),0) sv,COALESCE(SUM(prod_total),0) p,COALESCE(SUM(prod_comm),0) pc,COUNT(CASE WHEN kind!='venta' THEN 1 END) n FROM bp_appts WHERE status='done' AND date>=? GROUP BY 1,2").bind(first).all()).results) {
      const x = M[r.m], s2 = by[r.staff_id]; if (!x) continue;
      const cm = s2 && s2.role === 'owner' ? 0 : Math.round(r.sv * ((s2 && s2.comm) ?? pct) / 100) + r.pc;
      x.income += r.sv + r.p; x.n += r.n; x.commissions += cm;
      x.staff.push({ id: r.staff_id, name: s2 ? s2.name : 'Mostrador', role: s2 ? s2.role : '', n: r.n, t: r.sv + r.p, s: r.sv, p: r.p, c: cm }); // t = servicios + productos (para el ingreso del local); s = solo servicios, p = productos aparte
    }
    for (const r of (await db.prepare('SELECT substr(paid_date,1,7) m,SUM(amount) t FROM bp_fees WHERE paid=1 AND paid_date>=? GROUP BY 1').bind(first).all()).results) if (M[r.m]) M[r.m].income += r.t;
    for (const r of (await db.prepare('SELECT substr(date,1,7) m,SUM(amount) t FROM bp_expenses WHERE date>=? GROUP BY 1').bind(first).all()).results) if (M[r.m]) M[r.m].expenses += r.t;
    return J(200, { months: Object.values(M).map(x => ({ ...x, staff: x.staff.sort((p, q) => q.t - p.t), net: x.income - x.commissions - x.expenses })) });
  }
  if (p === '/api/admin/audit') return J(200, { items: (await db.prepare('SELECT at,staff_name,action,detail FROM bp_audit ORDER BY at DESC,rowid DESC LIMIT 100').all()).results });
  if (p === '/api/admin/export') {
    const a = u.searchParams.get('from'), b = u.searchParams.get('to');
    if (!isDate(a) || !isDate(b) || b < a || addD(a, 400) < b) throw err(400, 'Rango de fechas inválido');
    const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"', L = [['Fecha', 'Tipo', 'Concepto', 'Categoría', 'Barbero', 'Medio de pago', 'Importe'].join(';')];
    const items = {};
    for (const r of (await db.prepare("SELECT i.appt_id,i.name,i.qty FROM bp_items i JOIN bp_appts a ON a.id=i.appt_id WHERE a.status='done' AND a.date BETWEEN ? AND ?").bind(a, b).all()).results) (items[r.appt_id] ||= []).push(r.qty + ' x ' + r.name);
    for (const r of (await db.prepare("SELECT a.id,a.date,a.service_name,a.kind,a.pay,a.amount,a.prod_total,s.name staff FROM bp_appts a JOIN bp_staff s ON s.id=a.staff_id WHERE a.status='done' AND a.date BETWEEN ? AND ? ORDER BY a.date,a.rowid").bind(a, b).all()).results) {
      if (r.amount > 0) L.push([r.date, 'Ingreso', q(r.service_name), 'Servicio', q(r.staff), r.pay || '', r.amount].join(';'));
      if (r.prod_total > 0) L.push([r.date, 'Ingreso', q((items[r.id] || []).join(', ')), 'Productos', q(r.staff), r.pay || '', r.prod_total].join(';'));
    }
    for (const r of (await db.prepare('SELECT f.paid_date d,f.amount,COALESCE(f.pay,\'efectivo\') pay,c.name FROM bp_fees f JOIN bp_clients c ON c.id=f.client_id WHERE f.paid=1 AND f.paid_date BETWEEN ? AND ? ORDER BY f.paid_date').bind(a, b).all()).results) L.push([r.d, 'Ingreso', q('Cancelación de ' + r.name), 'Cancelaciones', '', r.pay, r.amount].join(';'));
    for (const r of (await db.prepare('SELECT date,concept,category,amount,pay FROM bp_expenses WHERE date BETWEEN ? AND ? ORDER BY date,rowid').bind(a, b).all()).results) L.push([r.date, 'Gasto', q(r.concept), q(r.category || 'Otros'), '', r.pay === 'efectivo' ? 'efectivo' : '', -r.amount].join(';'));
    return new Response('\ufeff' + L.join('\r\n'), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="movimientos-${a}-${b}.csv"`, 'cache-control': 'no-store' } });
  }
  if (p === '/api/admin/payout' && req.method === 'POST') {
    const a = Math.round(+B.amount), s = await staffOk(db, B.staff);
    if (!(a > 0)) throw err(400, 'Ingresá un monto');
    await db.prepare('INSERT INTO bp_payouts(id,staff_id,date,amount) VALUES(?,?,?,?)').bind(uid('p'), s.id, n.date, a).run();
    await audit(db, me, 'Pago a barbero', `${s.name} · ${money(a)}`);
    return J(200, { ok: true });
  }
  if (p === '/api/admin/promo' && req.method === 'POST') {
    const t = String(B.title || '').trim().slice(0, 60), k = B.kind === '2x1' ? '2x1' : 'pct', c = k === '2x1' ? 0 : Math.round(+B.pct), d = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, sv = (Array.isArray(B.services) ? B.services.filter(x => /^\w+$/.test(x)) : []).join(','), msg = String(B.message || '').trim().slice(0, 140);
    if (!t || (k === 'pct' && !(c >= 1 && c <= 100)) || !d.test(B.start) || !d.test(B.end) || B.end <= B.start) throw err(400, 'Revisá el nombre, el porcentaje (1 a 100) y las fechas (el fin debe ser posterior al inicio)');
    if (!sv) throw err(400, 'Elegí al menos un servicio');
    if (B.id) await db.prepare('UPDATE bp_promos SET title=?,pct=?,service_id=?,start=?,end=?,kind=?,message=? WHERE id=?').bind(t, c, sv, B.start, B.end, k, msg, B.id).run();
    else await db.prepare('INSERT INTO bp_promos(id,title,pct,service_id,start,end,kind,message) VALUES(?,?,?,?,?,?,?,?)').bind(uid('pm'), t, c, sv, B.start, B.end, k, msg).run();
    return J(200, { ok: true });
  }
  if (p === '/api/admin/promo/toggle' && req.method === 'POST') { await db.prepare('UPDATE bp_promos SET active=1-active WHERE id=?').bind(B.id).run(); return J(200, { ok: true }); }
  if (p === '/api/admin/image' && req.method === 'POST') {
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(B.data || ''));
    if (!m) throw err(400, 'La foto tiene que ser JPG, PNG o WebP');
    if (m[2].length > 700000) throw err(400, 'La foto pesa demasiado (máximo 500 KB)');
    const id = uid('im'); await db.prepare('INSERT INTO bp_images(id,mime,data) VALUES(?,?,?)').bind(id, m[1], m[2]).run();
    return J(200, { id });
  }
  if (p === '/api/admin/product' && req.method === 'POST') {
    const nm = String(B.name || '').trim().slice(0, 80), pr = Math.round(+B.price), low = Math.round(+B.low || 0), cp = Math.round(+B.comm_pct || 0), cost = Math.round(+B.cost || 0), desc = String(B.description || '').trim().slice(0, 200), track = B.track === false ? 0 : 1, active = B.active === false ? 0 : 1;
    if (!nm || !(pr >= 0)) throw err(400, 'Completá el nombre y el precio');
    if (!(low >= 0 && low <= 999)) throw err(400, 'El aviso de pocas unidades va de 0 a 999');
    if (!(cp >= 0 && cp <= 100)) throw err(400, 'La comisión va de 0 a 100');
    if (!(cost >= 0)) throw err(400, 'El costo no puede ser negativo');
    const cur = B.id ? await db.prepare('SELECT photo,price,cost FROM bp_products WHERE id=?').bind(B.id).first() : null;
    if (B.id && !cur) throw err(404, 'Producto no encontrado');
    let photo = cur ? cur.photo : null;
    if (B.photo !== undefined) { photo = B.photo || null; if (photo && !(await db.prepare('SELECT id FROM bp_images WHERE id=?').bind(photo).first())) throw err(400, 'Foto inválida'); }
    let id = B.id;
    if (id) await db.prepare('UPDATE bp_products SET name=?,description=?,price=?,track=?,low=?,comm_pct=?,photo=?,active=?,cost=? WHERE id=?').bind(nm, desc, pr, track, low, cp, photo, active, cost, id).run();
    if (id && cur && (cur.price !== pr || cur.cost !== cost)) await audit(db, me, 'Producto modificado', `${nm}: precio ${money(cur.price)} → ${money(pr)}, costo ${money(cur.cost)} → ${money(cost)}`);
    else { id = uid('pr'); await db.prepare('INSERT INTO bp_products(id,name,description,price,stock,track,low,comm_pct,photo,active,cost) VALUES(?,?,?,?,?,?,?,?,?,?,?)').bind(id, nm, desc, pr, Math.max(0, Math.round(+B.stock || 0)), track, low, cp, photo, active, cost).run(); }
    if (cur && cur.photo && cur.photo !== photo) await db.prepare('DELETE FROM bp_images WHERE id=?').bind(cur.photo).run();
    return J(200, { ok: true, id });
  }
  if (p === '/api/admin/product/stock' && req.method === 'POST') {
    const q = Math.round(+B.qty);
    if (!(q >= 0 && q <= 100000) || !['add', 'sub', 'set'].includes(B.op)) throw err(400, 'Ingresá una cantidad válida');
    if (!(await db.prepare('SELECT id FROM bp_products WHERE id=?').bind(B.id).first())) throw err(404, 'Producto no encontrado');
    await db.prepare(B.op === 'add' ? 'UPDATE bp_products SET stock=stock+? WHERE id=?' : B.op === 'sub' ? 'UPDATE bp_products SET stock=MAX(stock-?,0) WHERE id=?' : 'UPDATE bp_products SET stock=? WHERE id=?').bind(q, B.id).run();
    return J(200, { ok: true, stock: (await db.prepare('SELECT stock FROM bp_products WHERE id=?').bind(B.id).first()).stock });
  }
  if (p === '/api/admin/product/del' && req.method === 'POST') {
    const cur = await db.prepare('SELECT photo FROM bp_products WHERE id=?').bind(B.id).first();
    if (!cur) throw err(404, 'Producto no encontrado');
    await db.prepare('DELETE FROM bp_products WHERE id=?').bind(B.id).run();
    if (cur.photo) await db.prepare('DELETE FROM bp_images WHERE id=?').bind(cur.photo).run();
    return J(200, { ok: true });
  }
  if (p === '/api/admin/service' && req.method === 'POST') {
    const nm = String(B.name || '').trim().slice(0, 80), pr = Math.round(+B.price), du = Math.round(+B.duration);
    if (!nm || !(pr >= 0) || !(du >= 5 && du <= 480)) throw err(400, 'Completá nombre, precio y duración (5 a 480 min)');
    const desc = String(B.description || '').trim().slice(0, 200), online = B.online === false ? 0 : 1, addon = B.addon ? 1 : 0;
    const cur = B.id ? await db.prepare('SELECT photo FROM bp_services WHERE id=?').bind(B.id).first() : null;
    if (B.id && !cur) throw err(404, 'Servicio no encontrado');
    if (addon && (await db.prepare('SELECT COUNT(*) n FROM bp_services WHERE addon=0 AND id!=?').bind(B.id || '').first()).n < 1) throw err(400, 'Tiene que quedar al menos un servicio principal');
    let at = '';
    if (addon && Array.isArray(B.addon_to)) { const mains = (await db.prepare('SELECT id FROM bp_services WHERE addon=0').all()).results.map(r => r.id); at = B.addon_to.filter(x => mains.includes(x)).join(','); }
    let photo = cur ? cur.photo : null;
    if (B.photo !== undefined) { photo = B.photo || null; if (photo && !(await db.prepare('SELECT id FROM bp_images WHERE id=?').bind(photo).first())) throw err(400, 'Foto inválida'); }
    if (B.id) await db.prepare('UPDATE bp_services SET name=?,price=?,duration=?,description=?,photo=?,online=?,addon=?,addon_to=? WHERE id=?').bind(nm, pr, du, desc, photo, online, addon, at, B.id).run();
    else await db.prepare('INSERT INTO bp_services(id,name,price,duration,description,photo,online,addon,addon_to) VALUES(?,?,?,?,?,?,?,?,?)').bind(uid('s'), nm, pr, du, desc, photo, online, addon, at).run();
    if (cur && cur.photo && cur.photo !== photo) await db.prepare('DELETE FROM bp_images WHERE id=?').bind(cur.photo).run();
    return J(200, { ok: true });
  }
  if (p === '/api/admin/service/del' && req.method === 'POST') {
    if ((await db.prepare('SELECT COUNT(*) n FROM bp_services WHERE addon=0 AND id!=?').bind(B.id || '').first()).n < 1) throw err(400, 'Tiene que quedar al menos un servicio principal');
    const cur = await db.prepare('SELECT photo FROM bp_services WHERE id=?').bind(B.id).first();
    await db.prepare('DELETE FROM bp_services WHERE id=?').bind(B.id).run();
    if (cur && cur.photo) await db.prepare('DELETE FROM bp_images WHERE id=?').bind(cur.photo).run();
    return J(200, { ok: true });
  }
  if (p === '/api/admin/promo/del' && req.method === 'POST') { await db.prepare('DELETE FROM bp_promos WHERE id=?').bind(B.id).run(); return J(200, { ok: true }); }
  if (p === '/api/admin/settings' && req.method === 'POST') {
    const c = Math.round(+B.commission), nm = String(B.name || '').trim().slice(0, 60);
    if (!(c >= 0 && c <= 100) || !nm) throw err(400, 'Revisá el nombre y el porcentaje (0 a 100)');
    const put = (k, v) => db.prepare('INSERT OR REPLACE INTO bp_settings(k,v) VALUES(?,?)').bind(k, v);
    if (c !== +st.commission) await audit(db, me, 'Comisión general cambiada', `${st.commission}% → ${c}%`);
    await db.batch([put('commission', String(c)), put('name', nm), put('address', String(B.address || '').trim().slice(0, 120)), put('phone', String(B.phone || '').trim().slice(0, 30)), put('instagram', String(B.instagram || '').trim().replace(/^@/, '').slice(0, 40))]);
    return J(200, { ok: true });
  }
  if (p === '/api/admin/schedule' && req.method === 'POST') {
    const sch = {}, T = /^([01]\d|2[0-3]):[0-5]\d$/;
    for (let d = 0; d < 7; d++) {
      const r = (B.schedule && B.schedule[d]) || [];
      if (!Array.isArray(r) || r.length > 3) throw err(400, 'Horarios inválidos');
      let last = '';
      for (const x of r) { const [a, b] = Array.isArray(x) ? x : []; if (!T.test(a) || !T.test(b) || a >= b || a < last) throw err(400, `Revisá el ${DN[d]}: cada franja debe terminar después de empezar y no pisarse con la otra`); last = b; }
      if (r.length) sch[d] = r.map(([a, b]) => [a, b]);
    }
    const bd = Math.round(+B.book_days), stp = B.step == null ? 15 : Math.round(+B.step);
    if (!(bd >= 1 && bd <= 30)) throw err(400, 'Los días para reservar van de 1 a 30');
    if (![5, 10, 15, 20, 30, 60].includes(stp)) throw err(400, 'Los turnos pueden ofrecerse cada 5, 10, 15, 20, 30 o 60 minutos');
    const put = (k, v) => db.prepare('INSERT OR REPLACE INTO bp_settings(k,v) VALUES(?,?)').bind(k, v);
    await db.batch([put('schedule', JSON.stringify(sch)), put('book_days', String(bd)), put('slot_step', String(stp))]);
    const fut = (await db.prepare("SELECT date,time,duration FROM bp_appts WHERE kind='turno' AND status='pending' AND date>=?").bind(n.date).all()).results;
    const outside = fut.filter(a => !(sch[new Date(a.date + 'T12:00:00Z').getUTCDay()] || []).some(([x, y]) => tm(a.time) >= tm(x) && tm(a.time) + a.duration <= tm(y))).length;
    return J(200, { ok: true, outside });
  }
  if (p === '/api/admin/security' && req.method === 'POST') {
    const q = String(B.question || '').trim().slice(0, 100), a = norm(B.answer), keep = !a && !!st.sec_a, mx = Math.round(+B.pin_max), lk = Math.round(+B.pin_lock);
    if (q.length < 5 || (!keep && a.length < 2)) throw err(400, 'Escribí la pregunta y su respuesta');
    if (!(mx >= 3 && mx <= 10) || !(lk >= 5 && lk <= 120)) throw err(400, 'Intentos: de 3 a 10. Bloqueo: de 5 a 120 minutos');
    const put = (k, v) => db.prepare('INSERT OR REPLACE INTO bp_settings(k,v) VALUES(?,?)').bind(k, v);
    await db.batch([put('sec_q', q), put('pin_max', String(mx)), put('pin_lock', String(lk)), ...(keep ? [] : [put('sec_a', await hash('ans|' + a))])]);
    return J(200, { ok: true });
  }
  if (p === '/api/admin/logo' && req.method === 'POST') {
    const img = B.image || null;
    if (img && !(await db.prepare('SELECT id FROM bp_images WHERE id=?').bind(img).first())) throw err(400, 'Imagen inválida');
    const old = st.logo;
    await db.prepare('INSERT OR REPLACE INTO bp_settings(k,v) VALUES(?,?)').bind('logo', img || '').run();
    if (old && old !== img) await db.prepare('DELETE FROM bp_images WHERE id=?').bind(old).run();
    return J(200, { ok: true });
  }
  if (p === '/api/admin/late' && req.method === 'POST') {
    const hrs = Math.round(+B.hours), pct = Math.round(+B.pct);
    if (!['off', 'warn', 'fee'].includes(B.mode)) throw err(400, 'Elegí una opción');
    if (!(hrs >= 1 && hrs <= 48)) throw err(400, 'Las horas van de 1 a 48');
    if (!(pct >= 1 && pct <= 100)) throw err(400, 'El porcentaje va de 1 a 100');
    const put = (k, v) => db.prepare('INSERT OR REPLACE INTO bp_settings(k,v) VALUES(?,?)').bind(k, v);
    await db.batch([put('late_mode', B.mode), put('late_hours', String(hrs)), put('late_pct', String(pct))]);
    return J(200, { ok: true });
  }
  if (p === '/api/admin/staff' && req.method === 'POST') {
    const nm = String(B.name || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    if (nm.length < 2) throw err(400, 'Escribí el nombre');
    const cm = B.comm === '' || B.comm == null ? null : Math.round(+B.comm);
    if (cm !== null && !(cm >= 0 && cm <= 100)) throw err(400, 'La comisión va de 0 a 100');
    if (await db.prepare('SELECT id FROM bp_staff WHERE active=1 AND LOWER(name)=LOWER(?) AND id!=?').bind(nm, B.id || '').first()) throw err(409, 'Ya hay alguien con ese nombre');
    if (B.id) {
      if (!(await db.prepare('SELECT id FROM bp_staff WHERE id=?').bind(B.id).first())) throw err(404, 'Persona no encontrada');
      await db.prepare('UPDATE bp_staff SET name=?,comm=? WHERE id=?').bind(nm, cm, B.id).run();
      return J(200, { ok: true, id: B.id });
    }
    const np = String(B.pin || ''); pinRule(np);
    if ((await db.prepare('SELECT COUNT(*) n FROM bp_staff WHERE active=1').first()).n >= 20) throw err(400, 'Llegaste al máximo de 20 personas');
    const id = uid('t');
    await db.prepare("INSERT INTO bp_staff(id,name,role,pin_hash,comm) VALUES(?,?,'barber',?,?)").bind(id, nm, await hash(np), cm).run();
    return J(200, { ok: true, id });
  }
  if (p === '/api/admin/staff/active' && req.method === 'POST') {
    const s = await db.prepare('SELECT id,name,role FROM bp_staff WHERE id=?').bind(B.id).first();
    if (!s) throw err(404, 'Persona no encontrada');
    if (s.role === 'owner') throw err(400, 'No se puede dar de baja al dueño');
    if (B.active) {
      if (await db.prepare('SELECT id FROM bp_staff WHERE active=1 AND LOWER(name)=LOWER(?)').bind(s.name).first()) throw err(409, 'Ya hay alguien activo con ese nombre');
      await db.prepare('UPDATE bp_staff SET active=1 WHERE id=?').bind(s.id).run();
      return J(200, { ok: true });
    }
    const pend = (await db.prepare("SELECT COUNT(*) n FROM bp_appts WHERE staff_id=? AND status='pending' AND date>=?").bind(s.id, n.date).first()).n;
    if (pend) throw err(409, `${s.name} tiene ${pend} turno${pend === 1 ? '' : 's'} pendiente${pend === 1 ? '' : 's'}. Movelos o cancelalos antes de darlo de baja.`);
    await db.batch([db.prepare('UPDATE bp_staff SET active=0 WHERE id=?').bind(s.id), db.prepare('DELETE FROM bp_sessions WHERE staff_id=?').bind(s.id), db.prepare("DELETE FROM bp_subs WHERE role='staff' AND ref=?").bind(s.id)]);
    return J(200, { ok: true });
  }
  if (p === '/api/admin/staff-pin' && req.method === 'POST') {
    const s = await staffOk(db, B.staff), np = String(B.pin || ''); pinRule(np);
    await db.batch([db.prepare('UPDATE bp_staff SET pin_hash=? WHERE id=?').bind(await hash(np), s.id), db.prepare('DELETE FROM bp_sessions WHERE staff_id=?').bind(s.id)]);
    await lockClear(db, 'login|' + s.id);
    await audit(db, me, 'PIN restablecido', s.name);
    return J(200, { ok: true });
  }
  if (p === '/api/admin/client' && req.method === 'POST') {
    const c = await db.prepare('SELECT id FROM bp_clients WHERE id=?').bind(B.id).first();
    if (!c) throw err(404, 'Cliente no encontrado');
    const nm = String(B.name || '').trim().slice(0, 80), wa = String(B.whatsapp || '').replace(/\D/g, ''), bd = B.birthday || null;
    if (!nm) throw err(400, 'Ingresá el nombre');
    if (wa.length < 8) throw err(400, 'Ingresá un WhatsApp válido');
    if (bd && !isDate(bd)) throw err(400, 'El cumpleaños no es una fecha válida');
    await db.prepare('UPDATE bp_clients SET name=?,whatsapp=?,birthday=?,notes=? WHERE id=?').bind(nm, wa, bd, String(B.notes || '').trim().slice(0, 300), c.id).run();
    return J(200, { ok: true });
  }
  if (p === '/api/admin/client/del' && req.method === 'POST') { // borra el contacto; sus cortes pasados quedan en la caja como ventas del mostrador
    const c = await db.prepare("SELECT id,name FROM bp_clients WHERE id=? AND id!='c_mostrador'").bind(String(B.id || '')).first();
    if (!c) throw err(404, 'Cliente no encontrado');
    if ((await db.prepare("SELECT COUNT(*) n FROM bp_appts WHERE client_id=? AND status='pending'").bind(c.id).first()).n) throw err(409, 'Tiene un turno o está en la fila. Cancelalo primero.');
    const debt = (await db.prepare('SELECT COALESCE(SUM(amount),0) n FROM bp_fees WHERE client_id=? AND paid=0').bind(c.id).first()).n;
    if (debt) throw err(409, `Debe ${money(debt)}. Registrá el cobro antes de borrarlo.`);
    await db.batch([db.prepare("UPDATE bp_appts SET client_id='c_mostrador' WHERE client_id=?").bind(c.id), db.prepare("UPDATE bp_fees SET client_id='c_mostrador' WHERE client_id=?").bind(c.id), db.prepare('DELETE FROM bp_clients WHERE id=?').bind(c.id)]);
    await audit(db, me, 'Borró un contacto', c.name);
    return J(200, { ok: true });
  }
  if (p === '/api/admin/summary') { const s = await summaryData(db, n.date); return J(200, { ...s, text: summaryText(s) }); }
  throw err(404, 'No encontrado');
}

// Utilidades que se le pasan al módulo de fidelización.
// adminData sin lo financiero mientras el PIN de Finanzas no esté puesto.
const adminSafe = async (req, db, st, n) => finStrip(await adminData(db, st, n), await finState(db, req));
const LOYH = { J, err, uid, hash, who, pushReady, sendWebPush, pushToRef, cleanSub, audit };

export default {
  async fetch(req, env, ctx) {
    const u = new URL(req.url), p = u.pathname;
    if (!p.startsWith('/api/')) return env.ASSETS.fetch(req);
    if (/^\/api\/img\/static-[a-z]+$/.test(p)) return new Response(null, { status: 302, headers: { location: u.origin + '/img/' + p.slice(16) + '.webp', 'cache-control': 'public, max-age=86400' } });
    if (!env.DB) return J(500, { error: 'Falta el binding D1 llamado DB.' });
    if (req.method === 'POST' && p.startsWith('/api/admin/client')) dupC.t = 0;
    try { await init(env.DB); const res = await route(req, env.DB, u, p, env, ctx); if (req.method === 'POST' && p !== '/api/sync/turno' && syncOn(env) && env.SYNC_URL) ctx.waitUntil(syncFlushOut(env, env.DB).catch(e => console.error('SYNC_OUT_ERROR', String(e?.message || e)))); return res; }
    catch (e) { if (/UNIQUE constraint failed/i.test(String(e && e.message))) return J(409, { error: 'Ese cliente ya tiene un turno con ese barbero a esa misma hora.' }); return J(e.status || 400, { error: e.message, ...(e.soft ? { soft: true } : {}), ...(e.late ? { late: true, fee: e.fee } : {}), ...(e.locked ? { locked: true, setup: !!e.setup } : {}) }); }
  },
  // Cron (wrangler.toml): recuerda por push los turnos de la próxima hora (al cliente, a su barbero y a los dueños) y reintenta los avisos pendientes.
  async scheduled(event, env, ctx) {
    if (!env.DB) return;
    ctx.waitUntil((async () => {
      await init(env.DB); const n = now();
      // Cada 10 min: solo recordatorios y avisos. La limpieza pesada (que recorre tablas enteras) corre una vez por hora (cuando el cron cae en el minuto 00).
      const hourly = !event || !event.scheduledTime || new Date(event.scheduledTime).getUTCMinutes() < 10;
      if (hourly) {
        for (const q of ["CREATE INDEX IF NOT EXISTS bp_appts_pend ON bp_appts(date) WHERE status='pending'", 'CREATE INDEX IF NOT EXISTS bp_items_held ON bp_items(appt_id) WHERE held=1', 'CREATE INDEX IF NOT EXISTS bp_notif_pushed ON bp_notif(pushed)', 'CREATE INDEX IF NOT EXISTS bp_sync_et ON bp_sync_out(estado,t)']) await env.DB.prepare(q).run().catch(() => {});
        await runRecurring(env.DB, n);
        await env.DB.prepare("DELETE FROM bp_audit WHERE at<datetime('now','-400 day')").run();
        await env.DB.prepare('DELETE FROM bp_tomb WHERE t<?').bind(Date.now() - 120 * 864e5).run().catch(() => {});
        await env.DB.prepare('DELETE FROM bp_limits WHERE t<?').bind(Date.now() - 86400000).run();
        await closeOld(env.DB);
        await loyReconcile(env.DB).catch(e => console.error('LOY_RECONCILE', String(e?.message || e)));
        await env.DB.prepare("DELETE FROM bp_images WHERE created_at<datetime('now','-1 day') AND id NOT IN (SELECT photo FROM bp_services WHERE photo IS NOT NULL) AND id NOT IN (SELECT photo FROM bp_products WHERE photo IS NOT NULL) AND id NOT IN (SELECT v FROM bp_settings WHERE k='logo')").run();
        await env.DB.prepare("DELETE FROM bp_notif WHERE created_at<datetime('now','-60 day')").run();
      }
      const rows = (await env.DB.prepare("SELECT a.id,a.time,a.staff_id,a.service_name sname,c.name cname,s.name staff,substr(c.whatsapp,-10) w FROM bp_appts a JOIN bp_clients c ON c.id=a.client_id JOIN bp_staff s ON s.id=a.staff_id WHERE a.kind='turno' AND a.status='pending' AND a.reminded=0 AND a.date=?").bind(n.date).all()).results.filter(a => tm(a.time) > n.min && tm(a.time) - n.min <= 60);
      const owners = rows.length ? (await env.DB.prepare("SELECT id FROM bp_staff WHERE role='owner' AND active=1").all()).results.map(x => x.id) : [];
      for (const a of rows) {
        const left = tm(a.time) - n.min, cuando = left >= 55 ? 'en 1 hora' : `en ${left} min`;
        // Recordatorio para el barbero del turno y para los dueños (y solo ellos). Id fijo por turno y persona: se crea una sola vez.
        await env.DB.batch([...new Set([a.staff_id, ...owners])].map(id => env.DB.prepare("INSERT OR IGNORE INTO bp_notif(id,staff_id,kind,title,body,seen,pushed) VALUES(?,?,'reminder',?,?,1,0)").bind('nrem_' + a.id + '_' + id, id, `Turno ${cuando}`, `${a.cname} · ${a.sname} · ${a.time}`)));
        await pushToRef(env, env.DB, 'client', a.w, { title: 'Tu turno', body: `Hoy a las ${a.time} con ${a.staff}. Si no podés venir, cancelalo desde la app.`, url: '/reservar/mis-turnos.html', tag: 'cr_' + a.id }, 1800);
        await env.DB.prepare('UPDATE bp_appts SET reminded=1 WHERE id=?').bind(a.id).run();
      }
      await syncFlushOut(env, env.DB).catch(e => console.error('SYNC_OUT_ERROR', String(e?.message || e)));
      await loyDrain(LOYH, env, env.DB).catch(e => console.error('LOY_DRAIN', String(e?.message || e)));
      await flushPush(env);
    })());
  },
};
