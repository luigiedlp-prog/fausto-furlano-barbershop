// PIN de Finanzas · segunda capa de seguridad para la sesión del dueño. Solo D1.
// Pensado para una PC que queda con la sesión de Fausto abierta: el desbloqueo vive en la sesión (bp_sessions.fin_until),
// vence solo por inactividad y lo exige el SERVIDOR: sin PIN, los datos de finanzas no salen ni por pantalla ni llamando a la API.
// El PIN se guarda hasheado en bp_settings (clave sec_fin_pin: las claves sec_* no entran en las copias de seguridad).
// Mientras nadie lo cambie rige el PIN temporal (DEFAULT_PIN). Los errores NO bloquean por tiempo: se puede reintentar sin límite.

const IDLE = 3 * 60000;          // se bloquea solo tras 3 minutos sin usar Finanzas
const DEFAULT_PIN = '3001';      // PIN temporal de Finanzas hasta que el dueño lo cambie
const WEAK = new Set(['0000', '1111', '2222', '3333', '4444', '5555', '6666', '7777', '8888', '9999', '1234', '4321', '123456', '111111', '000000', '654321']);
const KEY = 'sec_fin_pin';

// Rutas que solo se atienden con Finanzas desbloqueada.
export const FIN_GATED = /^\/api\/admin\/(expense|recurring|cash|history|export|payout|summary|backup|restore)/;
// Campos de adminData que son de Finanzas: si está bloqueada, ni se envían.
const FIN_FIELDS = ['daily', 'sales', 'cash', 'caja', 'recurring', 'month', 'fin', 'expenses'];

const tokOf = req => (req.headers.get('cookie') || '').match(/bp_s=([\w-]+)/)?.[1] || '';

export async function finState(db, req) {
  const [s, p] = await db.batch([db.prepare('SELECT fin_until u FROM bp_sessions WHERE token=?').bind(tokOf(req)), db.prepare('SELECT v FROM bp_settings WHERE k=?').bind(KEY)]);
  const set = true, until = s.results[0]?.u || 0, left = Math.max(0, until - Date.now());
  return { set, ok: set && left > 0, left };
}
const extend = (db, req) => db.prepare('UPDATE bp_sessions SET fin_until=? WHERE token=?').bind(Date.now() + IDLE, tokOf(req)).run();

export async function finGuard(H, db, req) {
  const st = await finState(db, req);
  if (!st.ok) throw Object.assign(H.err(403, st.set ? 'Finanzas está bloqueada. Ingresá el PIN de Finanzas.' : 'Primero creá el PIN de Finanzas.'), { locked: true, setup: !st.set });
  await extend(db, req);
}
// Saca de adminData todo lo financiero cuando Finanzas está bloqueada.
export function finStrip(d, st) {
  if (!st.ok) for (const k of FIN_FIELDS) delete d[k];
  d.finLocked = !st.ok; d.finSet = st.set;
  return d;
}

// Compara un PIN. Un error solo avisa: no hay bloqueo por tiempo ni tope de intentos.
async function check(H, ok) { if (!ok) throw H.err(401, 'El PIN no es correcto.'); }

export async function finRoute(H, req, db, p, B, me) {
  const { J, err } = H;
  if (me.role !== 'owner') throw err(403, 'Solo el dueño puede hacer esto.');
  const hf = async pin => H.hash('fin|' + pin);
  const custom = async () => (await db.prepare('SELECT v FROM bp_settings WHERE k=?').bind(KEY).first())?.v || null; // null = todavía rige el PIN temporal
  const current = async () => (await custom()) || await hf(DEFAULT_PIN);

  if (p === '/api/fin/status') {
    const st = await finState(db, req);
    if (st.ok && new URL(req.url).searchParams.get('touch') === '1') await extend(db, req); // actividad en Finanzas: alarga el desbloqueo
    return J(200, { set: st.set, unlocked: st.ok, left: st.left });
  }
  if (p === '/api/fin/unlock' && req.method === 'POST') {
    await check(H, await current() === await hf(String(B.pin || '')));
    await extend(db, req);
    return J(200, { ok: true });
  }
  if (p === '/api/fin/lock' && req.method === 'POST') {
    await db.prepare('UPDATE bp_sessions SET fin_until=0 WHERE token=?').bind(tokOf(req)).run();
    return J(200, { ok: true });
  }
  if (p === '/api/fin/set' && req.method === 'POST') {
    // Cambiar el PIN (o poner el definitivo en lugar del temporal). Se acredita con el PIN actual de Finanzas o, si no se acuerda,
    // con el PIN de ingreso del dueño: alguien sentado frente a la PC con la sesión abierta no lo conoce.
    const pin = String(B.pin || ''), had = await custom(), staff = await db.prepare('SELECT pin_hash FROM bp_staff WHERE id=?').bind(me.id).first();
    if (!/^\d{4,6}$/.test(pin)) throw err(400, 'El PIN de Finanzas tiene que tener entre 4 y 6 números.');
    if (WEAK.has(pin) || pin === DEFAULT_PIN) throw err(400, 'Ese PIN es muy fácil de adivinar. Elegí otro.');
    if (staff && staff.pin_hash === await H.hash(pin)) throw err(400, 'Tiene que ser distinto del PIN con el que entrás a Gestión.');
    if (B.current) await check(H, await current() === await hf(String(B.current)));
    else {
      if (!B.login_pin) throw err(400, 'Escribí tu PIN actual de Finanzas o tu PIN de ingreso.');
      await check(H, !!staff && staff.pin_hash === await H.hash(String(B.login_pin)));
    }
    await db.batch([
      db.prepare('INSERT INTO bp_settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').bind(KEY, await hf(pin)),
      db.prepare('UPDATE bp_sessions SET fin_until=0 WHERE token!=?').bind(tokOf(req)), // cualquier otra sesión abierta vuelve a pedir el PIN nuevo
    ]);
    await extend(db, req);
    await H.audit(db, me, had ? 'Cambió el PIN de Finanzas' : 'Cambió el PIN temporal de Finanzas', '');
    return J(200, { ok: true });
  }
  throw err(404, 'No encontrado');
}
