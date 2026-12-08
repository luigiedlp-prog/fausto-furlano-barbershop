// Módulo de fidelización + avisos push a clientes · Barbería Fausto · Modus Grid
// Solo D1. Reutiliza clientes, turnos, "Hecho" y el push (VAPID) que ya tiene el Worker.
// worker.js lo importa y le pasa sus utilidades (H) para no duplicar código.

export const LOY_SCHEMA = [
  // Registro de consumos acreditados (turno hecho o venta de mostrador con cliente). appt_id es PRIMARY KEY: un mismo consumo nunca acredita dos veces.
  // Los puntos no se guardan: se calculan del monto real del turno, así si se corrige o se borra, la tarjeta se ajusta sola.
  `CREATE TABLE IF NOT EXISTS bp_loy_pts (appt_id TEXT PRIMARY KEY,client_id TEXT NOT NULL,date TEXT NOT NULL,at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE INDEX IF NOT EXISTS bp_loy_pts_c ON bp_loy_pts(client_id)`,
  `CREATE TABLE IF NOT EXISTS bp_loy_redeem (id TEXT PRIMARY KEY,client_id TEXT NOT NULL,staff_name TEXT,reward TEXT,cost INTEGER NOT NULL DEFAULT 0,at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE INDEX IF NOT EXISTS bp_loy_redeem_c ON bp_loy_redeem(client_id)`,
  // Teléfonos vinculados a un cliente (se vincula con el WhatsApp). Solo se guarda el hash del token (el token vive en una cookie HttpOnly).
  `CREATE TABLE IF NOT EXISTS bp_loy_dev (token_hash TEXT PRIMARY KEY,client_id TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE INDEX IF NOT EXISTS bp_loy_dev_c ON bp_loy_dev(client_id)`,
  `CREATE TABLE IF NOT EXISTS bp_loy_tpl (id TEXT PRIMARY KEY,pos INTEGER NOT NULL,name TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS bp_loy_log (id TEXT PRIMARY KEY,at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,staff_name TEXT,tpl TEXT,title TEXT NOT NULL,body TEXT NOT NULL,total INTEGER NOT NULL DEFAULT 0,sent INTEGER NOT NULL DEFAULT 0,failed INTEGER NOT NULL DEFAULT 0,removed INTEGER NOT NULL DEFAULT 0,state TEXT NOT NULL DEFAULT 'enviando')`,
  // Bandeja de envíos masivos: st 0 pendiente · 2 enviándose · 1 enviado · 3 suscripción vencida (se borra) · 4 falló
  `CREATE TABLE IF NOT EXISTS bp_loy_out (id TEXT PRIMARY KEY,log_id TEXT NOT NULL,sub_id TEXT NOT NULL,st INTEGER NOT NULL DEFAULT 0,t INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS bp_loy_out_st ON bp_loy_out(st)`,
  // Las 5 plantillas iniciales. Textos neutros: no inventan precios, descuentos ni cantidades. Fausto los edita desde Gestión.
  `INSERT OR IGNORE INTO bp_loy_tpl(id,pos,name,title,body) VALUES('t1',1,'Promoción especial','Promoción especial','Tenemos una promoción para vos. Reservá tu turno y aprovechala.')`,
  `INSERT OR IGNORE INTO bp_loy_tpl(id,pos,name,title,body) VALUES('t2',2,'Volvé a visitarnos','¡Te esperamos!','Hace un tiempo que no nos visitás. Reservá tu próximo turno cuando quieras.')`,
  `INSERT OR IGNORE INTO bp_loy_tpl(id,pos,name,title,body) VALUES('t3',3,'Beneficio disponible','Tenés un beneficio disponible','Ya podés usar tu beneficio de fidelidad. Mostrá tu tarjeta en tu próxima visita.')`,
  `INSERT OR IGNORE INTO bp_loy_tpl(id,pos,name,title,body) VALUES('t4',4,'Recordatorio de fidelidad','Tu tarjeta de fidelidad','Seguí sumando visitas: mirá tu progreso en tu tarjeta.')`,
  `INSERT OR IGNORE INTO bp_loy_tpl(id,pos,name,title,body) VALUES('t5',5,'Mensaje personalizado','Novedades','Escribí acá tu mensaje.')`,
];

const COOKIE = 'bp_l';
const IP_MAX = 60, IP_WIN = 10 * 60000; // tope amplio por conexión (el wifi del local es una sola IP): solo frena a quien prueba números en masa
const DRAIN = 40;               // envíos por tanda (mantiene el Worker bajo el límite de subrequests del plan Free)
const digits10 = v => String(v || '').replace(/\D/g, '').slice(-10);
const clip = (s, n) => String(s || '').replace(/\s+\n/g, '\n').trim().slice(0, n);

// INTERRUPTOR: mientras sea true, Fidelidad se muestra como "Próximamente" en Gestión y NADA del módulo funciona
// (no se puede activar, no suma puntos, no aparece el enlace en Reservar, la tarjeta dice "Muy pronto").
// Para lanzarlo: cambiar a false y volver a subir. Es el único lugar que hay que tocar.
export const LOY_PROXIMAMENTE = false;
async function cfgOf(db) { const cf = Object.fromEntries((await db.prepare("SELECT k,v FROM bp_settings WHERE k LIKE 'loy\\_%' ESCAPE '\\'").all()).results.map(r => [r.k, r.v])); if (LOY_PROXIMAMENTE) cf.loy_on = '0'; return cf; }
// Regla acordada: 1 punto cada $1.000 (servicios + productos). Niveles de canje iniciales: 50 pts = 20% de descuento · 100 pts = corte gratis. Editables desde Gestión.
const DEF_TIERS = [{ pts: 50, name: '20% de descuento', pct: 20 }, { pts: 100, name: 'Corte gratis', pct: 100 }];
// % de descuento que se precarga en /cargar al canjear. Si el nivel no lo trae (configuración vieja): se lee del nombre ("20% de descuento"), "gratis" = 100 y si no, 0 (sin descuento de precio).
const pctOf = x => { const v = parseInt(x?.pct, 10); if (v >= 0 && v <= 100) return v; const n = String(x?.name || ''), m = n.match(/(\d{1,3})\s*%/); if (m && +m[1] <= 100) return +m[1]; return /gratis/i.test(n) ? 100 : 0; };
export const perOf = cf => { const v = parseInt(cf.loy_per, 10); return v >= 100 ? v : 1000; };
export function tiersOf(cf) {
  let t; try { t = JSON.parse(cf.loy_tiers); } catch { t = null; }
  if (!Array.isArray(t)) return DEF_TIERS;
  return t.map(x => ({ pts: parseInt(x?.pts, 10), name: clip(x?.name, 60), pct: pctOf(x) })).filter(x => x.pts >= 1 && x.pts <= 100000 && x.name).sort((a, b) => a.pts - b.pts).slice(0, 6);
}

// Tarjeta de un cliente. Puntos = suma de (monto cobrado + productos) / valor del punto, por cada consumo hecho (división entera).
// Para una venta de mostrador el cliente es el que quedó anotado en el registro; para un turno, el del turno.
export async function cardOf(db, clientId, cf) {
  cf = cf || await cfgOf(db);
  const per = perOf(cf), tiers = tiersOf(cf);
  const [pt, rd, cl] = await db.batch([
    db.prepare("SELECT a.date,a.kind,a.service_name,CAST((a.amount+a.prod_total)/? AS INTEGER) pts FROM bp_loy_pts v JOIN bp_appts a ON a.id=v.appt_id WHERE a.status='done' AND ((a.kind!='venta' AND a.client_id=?) OR (a.kind='venta' AND v.client_id=?)) ORDER BY a.date DESC,a.rowid DESC").bind(per, clientId, clientId),
    db.prepare('SELECT COALESCE(SUM(cost),0) c FROM bp_loy_redeem WHERE client_id=?').bind(clientId),
    db.prepare('SELECT name FROM bp_clients WHERE id=?').bind(clientId),
  ]);
  const earned = pt.results.reduce((s, r) => s + r.pts, 0), spent = rd.results[0].c, balance = Math.max(0, earned - spent);
  const lv = tiers.map(t => ({ ...t, ok: balance >= t.pts, left: Math.max(0, t.pts - balance) }));
  const next = lv.find(t => !t.ok) || null;
  return { name: cl.results[0]?.name || '', per, earned, spent, balance, tiers: lv, next, avail: lv.filter(t => t.ok).length,
    recent: pt.results.slice(0, 8).map(r => ({ date: r.date, pts: r.pts, what: r.kind === 'venta' ? 'Productos' : r.service_name })) };
}

// Acredita el consumo de un turno ya cerrado como "Hecho" (o de una venta de mostrador con cliente). Idempotente: repetir no suma otra vez.
// Nunca rompe el cierre del corte ni la venta: si algo falla, el cron lo regulariza (loyReconcile).
export async function loyCredit(H, env, db, ctx, apptId, saleClient) {
  try {
    const cf = await cfgOf(db);
    if (cf.loy_on !== '1') return;
    const a = await db.prepare("SELECT id,client_id,date,kind,amount,prod_total FROM bp_appts WHERE id=? AND status='done'").bind(apptId).first();
    if (!a || a.date < (cf.loy_start || '9999')) return;
    const cid = a.kind === 'venta' ? saleClient : a.client_id;
    if (!cid || cid === 'c_mostrador') return;
    const r = await db.prepare('INSERT OR IGNORE INTO bp_loy_pts(appt_id,client_id,date) VALUES(?,?,?)').bind(a.id, cid, a.date).run();
    if (!r.meta.changes || cf.loy_push === '0' || !H.pushReady(env)) return;
    const pts = Math.floor(((a.amount || 0) + (a.prod_total || 0)) / perOf(cf));
    if (pts < 1) return;
    const c = await cardOf(db, cid, cf), before = c.balance - pts, nw = c.tiers.filter(t => t.pts > before && t.pts <= c.balance);
    const body = `¡Sumaste ${pts} punto${pts === 1 ? '' : 's'}! Tenés ${c.balance} en total.` + (nw.length ? ` Ya podés canjear: ${nw[nw.length - 1].name}.` : c.next ? ` Te faltan ${c.next.left} para: ${c.next.name}.` : '');
    ctx.waitUntil(H.pushToRef(env, db, 'loy', cid, { title: 'Tu tarjeta de fidelidad', body, url: '/tarjeta/', tag: 'loy_' + a.id }, 86400).catch(e => console.error('LOY_PUSH', String(e?.message || e))));
  } catch (e) { console.error('LOY_CREDIT_ERROR', String(e?.message || e)); }
}

// Red de seguridad (cron, cada hora): acredita turnos hechos que por algún error no quedaron registrados (p. ej. los que llegan del sistema de Santi). No manda push.
export async function loyReconcile(db) {
  const cf = await cfgOf(db);
  if (cf.loy_on === '1' && cf.loy_start) {
    await db.prepare("INSERT OR IGNORE INTO bp_loy_pts(appt_id,client_id,date) SELECT id,client_id,date FROM bp_appts WHERE status='done' AND kind IN ('turno','fila') AND client_id!='c_mostrador' AND date>=?").bind(cf.loy_start).run();
  }
  await db.batch([
    db.prepare('DELETE FROM bp_loy_pts WHERE appt_id NOT IN (SELECT id FROM bp_appts)'),
    db.prepare('DELETE FROM bp_loy_out WHERE st IN (1,3,4) AND t<?').bind(Date.now() - 7 * 864e5),
  ]);
}

// Envío masivo en tandas. Cada fila se reclama de forma atómica (no se duplica un envío) y las suscripciones vencidas se borran.
export async function loyDrain(H, env, db, max = DRAIN) {
  if (!H.pushReady(env)) return 0;
  const ms = Date.now();
  await db.prepare('UPDATE bp_loy_out SET st=0 WHERE st=2 AND t<?').bind(ms - 10 * 60000).run();
  const list = (await db.prepare('SELECT o.id,o.log_id,o.sub_id,l.title,l.body FROM bp_loy_out o JOIN bp_loy_log l ON l.id=o.log_id WHERE o.st=0 ORDER BY o.rowid LIMIT ?').bind(max).all()).results || [];
  const logs = new Set(); let sent = 0;
  for (const o of list) {
    const claim = await db.prepare('UPDATE bp_loy_out SET st=2,t=? WHERE id=? AND st=0').bind(Date.now(), o.id).run();
    if (Number(claim?.meta?.changes || 0) !== 1) continue;
    logs.add(o.log_id);
    let st = 4;
    try {
      const sub = await db.prepare("SELECT id,endpoint,p256dh,auth FROM bp_subs WHERE id=? AND role='loy'").bind(o.sub_id).first();
      if (!sub) st = 3;
      else {
        const code = await H.sendWebPush(env, sub, { title: o.title, body: o.body, url: '/tarjeta/', tag: 'loy_' + o.log_id }, 86400);
        if (code >= 200 && code < 300) { st = 1; sent++; }
        else if (code === 404 || code === 410) { st = 3; await db.prepare('DELETE FROM bp_subs WHERE id=?').bind(sub.id).run(); }
      }
    } catch (e) { console.error('LOY_SEND_ERROR', String(e?.message || e)); }
    await db.prepare('UPDATE bp_loy_out SET st=?,t=? WHERE id=?').bind(st, Date.now(), o.id).run();
  }
  for (const id of logs) {
    await db.prepare("UPDATE bp_loy_log SET sent=(SELECT COUNT(*) FROM bp_loy_out WHERE log_id=? AND st=1),failed=(SELECT COUNT(*) FROM bp_loy_out WHERE log_id=? AND st=4),removed=(SELECT COUNT(*) FROM bp_loy_out WHERE log_id=? AND st=3),state=CASE WHEN EXISTS(SELECT 1 FROM bp_loy_out WHERE log_id=? AND st IN (0,2)) THEN 'enviando' ELSE 'listo' END WHERE id=?").bind(id, id, id, id, id).run();
  }
  return sent;
}

const randHex = n => [...crypto.getRandomValues(new Uint8Array(n))].map(b => b.toString(16).padStart(2, '0')).join('');

async function deviceClient(H, req, db) {
  const t = (req.headers.get('cookie') || '').match(/bp_l=([a-f0-9]{64})/)?.[1];
  if (!t) return null;
  return db.prepare("SELECT c.id,c.name FROM bp_loy_dev d JOIN bp_clients c ON c.id=d.client_id WHERE d.token_hash=?").bind(await H.hash('loy|' + t)).first();
}
async function ipGuard(H, req, db) {
  const k = 'loy_' + (req.headers.get('cf-connecting-ip') || 'x'), ms = Date.now();
  const r = await db.prepare('SELECT n,t FROM bp_limits WHERE k=?').bind(k).first();
  if (r && ms - r.t < IP_WIN) {
    if (r.n >= IP_MAX) throw H.err(429, 'Demasiados intentos. Probá de nuevo en unos minutos.');
    await db.prepare('UPDATE bp_limits SET n=n+1 WHERE k=?').bind(k).run();
  } else await db.prepare('INSERT INTO bp_limits(k,n,t) VALUES(?,1,?) ON CONFLICT(k) DO UPDATE SET n=1,t=excluded.t').bind(k, ms).run();
}

export async function loyRoute(H, req, db, env, ctx, p, B, n) {
  const { J, err } = H, M = req.method;

  /* ---------- Cliente (tarjeta) ---------- */
  if (p === '/api/loy/card') {
    const cf = await cfgOf(db), me = await deviceClient(H, req, db);
    if (cf.loy_on !== '1') return J(200, { active: false, linked: !!me });
    if (!me) return J(200, { active: true, linked: false });
    return J(200, { active: true, linked: true, card: await cardOf(db, me.id, cf) });
  }
  if (p === '/api/loy/link' && M === 'POST') { // se vincula con el WhatsApp: si el número es de un cliente, ahí queda su tarjeta
    const cf = await cfgOf(db); if (cf.loy_on !== '1') throw err(400, 'La tarjeta todavía no está activa.');
    await ipGuard(H, req, db);
    const w = digits10(B.wa);
    if (w.length < 8) throw err(400, 'Escribí tu número de WhatsApp completo, con el código de área.');
    const cands = (await db.prepare("SELECT id,name FROM bp_clients WHERE id!='c_mostrador' AND substr(whatsapp,-10)=? ORDER BY name").bind(w).all()).results;
    if (!cands.length) throw err(404, 'No encontramos ese número. Probá con el WhatsApp que usás para reservar, o pedile a Fausto que te cargue.');
    let hit = cands.length === 1 ? cands[0] : cands.find(c => c.id === B.client);
    if (!hit) return J(200, { choose: cands.map(c => ({ id: c.id, name: c.name })) }); // varios contactos con el mismo número (ej. padre e hijo): elige cuál es
    const tok = randHex(32);
    await db.prepare('INSERT INTO bp_loy_dev(token_hash,client_id) VALUES(?,?)').bind(await H.hash('loy|' + tok), hit.id).run();
    return J(200, { ok: true }, { 'set-cookie': `${COOKIE}=${tok}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax` });
  }
  if (p === '/api/loy/logout' && M === 'POST') {
    const t = (req.headers.get('cookie') || '').match(/bp_l=([a-f0-9]{64})/)?.[1];
    if (t) await db.prepare('DELETE FROM bp_loy_dev WHERE token_hash=?').bind(await H.hash('loy|' + t)).run();
    if (B.endpoint) await db.prepare("DELETE FROM bp_subs WHERE role='loy' AND endpoint=?").bind(String(B.endpoint)).run();
    return J(200, { ok: true }, { 'set-cookie': `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax` });
  }
  if (p === '/api/loy/push-sub' && M === 'POST') {
    const me = await deviceClient(H, req, db); if (!me) throw err(401, 'Primero vinculá tu tarjeta.');
    if (!H.pushReady(env)) throw err(503, 'Los avisos todavía no están configurados.');
    const sub = H.cleanSub(B.sub); if (!sub) throw err(400, 'Suscripción inválida');
    await db.batch([
      db.prepare("DELETE FROM bp_subs WHERE endpoint=? AND role='loy' AND ref!=?").bind(sub.endpoint, me.id), // un teléfono = un cliente
      db.prepare("INSERT INTO bp_subs(id,role,ref,endpoint,p256dh,auth) VALUES(?,'loy',?,?,?,?) ON CONFLICT(endpoint,role,ref) DO UPDATE SET p256dh=excluded.p256dh,auth=excluded.auth").bind(H.uid('ps'), me.id, sub.endpoint, sub.p256dh, sub.auth),
    ]);
    return J(200, { ok: true });
  }
  if (p === '/api/loy/push-unsub' && M === 'POST') {
    const me = await deviceClient(H, req, db); if (!me) throw err(401, 'Primero vinculá tu tarjeta.');
    await db.prepare("DELETE FROM bp_subs WHERE role='loy' AND ref=? AND endpoint=?").bind(me.id, String(B.endpoint || '')).run();
    return J(200, { ok: true });
  }

  /* ---------- Equipo (Gestión) ---------- */
  const me = await H.who(req, db); if (!me) throw err(401, 'Sesión vencida');
  const owner = () => { if (me.role !== 'owner') throw err(403, 'Solo el dueño puede hacer esto.'); };

  if (LOY_PROXIMAMENTE && p !== '/api/loy/status') { if (p === '/api/loy/admin') return J(200, { proximamente: true }); throw err(403, 'Fidelidad llega muy pronto.'); }
  if (p === '/api/loy/status') return J(200, { on: (await cfgOf(db)).loy_on === '1' }); // cualquier miembro del equipo: ¿está activa la tarjeta?
  if (p === '/api/loy/admin') {
    owner();
    const cf = await cfgOf(db);
    const [tp, lg, sb, cn] = await db.batch([
      db.prepare('SELECT id,name,title,body FROM bp_loy_tpl ORDER BY pos'),
      db.prepare('SELECT id,at,staff_name,title,body,total,sent,failed,removed,state FROM bp_loy_log ORDER BY at DESC,rowid DESC LIMIT 30'),
      db.prepare("SELECT COUNT(DISTINCT ref) n FROM bp_subs WHERE role='loy'"),
      db.prepare('SELECT COUNT(DISTINCT client_id) n FROM bp_loy_dev'),
    ]);
    return J(200, { cfg: { on: cf.loy_on === '1', per: perOf(cf), tiers: tiersOf(cf), push: cf.loy_push !== '0', start: cf.loy_start || '' }, tpls: tp.results, log: lg.results, subs: sb.results[0].n, linked: cn.results[0].n, pushReady: H.pushReady(env) });
  }
  if (p === '/api/loy/config' && M === 'POST') {
    owner();
    const cf = await cfgOf(db), on = !!B.on, per = parseInt(B.per, 10);
    if (!(per >= 100 && per <= 1000000)) throw err(400, 'El valor de cada punto tiene que estar entre $100 y $1.000.000.');
    const tiers = tiersOf({ loy_tiers: JSON.stringify(Array.isArray(B.tiers) ? B.tiers : []) });
    if (!tiers.length) throw err(400, 'Cargá al menos un nivel de canje (puntos y premio).');
    const set = (k, v) => db.prepare('INSERT INTO bp_settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').bind(k, String(v));
    const q = [set('loy_on', on ? '1' : '0'), set('loy_per', per), set('loy_tiers', JSON.stringify(tiers)), set('loy_push', B.push === false ? '0' : '1')];
    if (on && !cf.loy_start) q.push(set('loy_start', n.date)); // desde cuándo cuentan los puntos (la primera vez que se activa)
    await db.batch(q);
    await H.audit(db, me, 'Ajustó la tarjeta de fidelización', on ? `Activa · 1 punto cada $${per} · ` + tiers.map(t => `${t.pts} pts = ${t.name} (${t.pct}%)`).join(' · ') : 'Desactivada');
    return J(200, { ok: true });
  }
  if (p === '/api/loy/tpl' && M === 'POST') {
    owner();
    const title = clip(B.title, 60), body = clip(B.body, 180);
    if (!title || !body) throw err(400, 'El título y el mensaje no pueden quedar vacíos.');
    const r = await db.prepare('UPDATE bp_loy_tpl SET title=?,body=? WHERE id=?').bind(title, body, String(B.id || '')).run();
    if (!r.meta.changes) throw err(404, 'Plantilla no encontrada');
    return J(200, { ok: true });
  }
  if (p === '/api/loy/send' && M === 'POST') {
    owner();
    if (B.confirm !== true) throw err(400, 'Falta confirmar el envío.'); // el panel pregunta antes; el servidor también lo exige
    if (!H.pushReady(env)) throw err(503, 'Los avisos todavía no están configurados (faltan las claves VAPID en Cloudflare).');
    const title = clip(B.title, 60), body = clip(B.body, 180);
    if (!title || !body) throw err(400, 'El título y el mensaje no pueden quedar vacíos.');
    const id = H.uid('lg'), total = (await db.prepare("SELECT COUNT(*) n FROM bp_subs WHERE role='loy'").first()).n;
    if (!total) throw err(400, 'Todavía no hay clientes con avisos activos.');
    await db.batch([
      db.prepare('INSERT INTO bp_loy_log(id,staff_name,tpl,title,body,total) VALUES(?,?,?,?,?,?)').bind(id, me.name, String(B.tpl || '') || null, title, body, total),
      db.prepare("INSERT INTO bp_loy_out(id,log_id,sub_id,st,t) SELECT lower(hex(randomblob(8))),?,id,0,0 FROM bp_subs WHERE role='loy'").bind(id),
    ]);
    await H.audit(db, me, 'Envió una notificación a clientes', `${title} · ${total} suscripciones`);
    ctx.waitUntil(loyDrain(H, env, db).catch(e => console.error('LOY_DRAIN', String(e?.message || e)))); // el resto sale en el cron (cada 10 min)
    return J(200, { ok: true, total });
  }
  if (p === '/api/loy/lookup' && M === 'POST') {
    owner();
    const c = await db.prepare("SELECT id,name,whatsapp FROM bp_clients WHERE id=? AND id!='c_mostrador'").bind(String(B.client || '')).first();
    if (!c) throw err(404, 'Cliente no encontrado');
    const [dv, sb] = await db.batch([db.prepare('SELECT COUNT(*) n FROM bp_loy_dev WHERE client_id=?').bind(c.id), db.prepare("SELECT COUNT(*) n FROM bp_subs WHERE role='loy' AND ref=?").bind(c.id)]);
    return J(200, { client: c, card: await cardOf(db, c.id), devices: dv.results[0].n, push: sb.results[0].n });
  }
  if (p === '/api/loy/turnos' && M === 'POST') { // turnos pendientes de HOY de un cliente: el canje se puede aplicar a uno de esos en vez de cargar un turno nuevo (evita duplicados)
    owner();
    const r = await db.prepare("SELECT a.id,a.time,a.service_name,a.price,COALESCE(s.name,'') staff_name FROM bp_appts a LEFT JOIN bp_staff s ON s.id=a.staff_id WHERE a.client_id=? AND a.kind='turno' AND a.status='pending' AND a.date=? ORDER BY a.time").bind(String(B.client || ''), n.date).all();
    return J(200, { turnos: r.results });
  }
  if (p === '/api/loy/redeem' && M === 'POST') {
    owner();
    const cf = await cfgOf(db), cid = String(B.client || ''), c = await cardOf(db, cid, cf), t = c.tiers[parseInt(B.tier, 10)];
    if (!t) throw err(400, 'Elegí qué beneficio canjear.');
    if (!t.ok) throw err(409, `Todavía faltan ${t.left} puntos para este beneficio.`);
    // Si se canjea sobre un turno que ya está cargado hoy (B.appt), se valida ANTES de descontar puntos
    let ap = null;
    if (B.appt) { ap = await db.prepare("SELECT id,price,time,service_name FROM bp_appts WHERE id=? AND client_id=? AND kind='turno' AND status='pending' AND date=?").bind(String(B.appt), cid, n.date).first(); if (!ap) throw err(409, 'Ese turno ya no está pendiente para hoy. Revisá Mi día e intentá de nuevo.'); }
    // El canje descuenta los puntos del nivel. La condición del WHERE evita canjear dos veces con el mismo saldo si llegan dos pedidos juntos.
    const r = await db.prepare("INSERT INTO bp_loy_redeem(id,client_id,staff_name,reward,cost) SELECT ?,?,?,?,? WHERE (SELECT COALESCE(SUM(CAST((a.amount+a.prod_total)/? AS INTEGER)),0) FROM bp_loy_pts v JOIN bp_appts a ON a.id=v.appt_id WHERE a.status='done' AND ((a.kind!='venta' AND a.client_id=?) OR (a.kind='venta' AND v.client_id=?))) - (SELECT COALESCE(SUM(cost),0) FROM bp_loy_redeem WHERE client_id=?) >= ?")
      .bind(H.uid('rd'), cid, me.name, t.name, t.pts, perOf(cf), cid, cid, cid, t.pts).run();
    if (!r.meta.changes) throw err(409, 'El saldo de puntos cambió. Revisá la tarjeta e intentá de nuevo.');
    let applied = null;
    if (ap) { const np = Math.round(ap.price * (100 - t.pct) / 100), u = await db.prepare("UPDATE bp_appts SET price=? WHERE id=? AND status='pending'").bind(np, ap.id).run(); if (u.meta.changes) applied = { id: ap.id, from: ap.price, to: np, time: ap.time, service: ap.service_name }; }
    await H.audit(db, me, 'Canjeó un beneficio de fidelidad', `${c.name} · ${t.name} (-${t.pts} pts)` + (applied ? ` · aplicado al turno de las ${applied.time}: $${applied.from} → $${applied.to}` : ''));
    return J(200, { ok: true, applied, card: await cardOf(db, cid, cf) });
  }
  throw err(404, 'No encontrado');
}
