-- Esquema completo de la base D1 (generado desde el Worker; incluye todas las tablas y columnas actuales).
-- El Worker también lo crea y actualiza solo al arrancar (función init), y carga los datos iniciales.
-- Si cambiás el esquema en worker.js, volvé a generar este archivo para que no quede desactualizado.

CREATE TABLE IF NOT EXISTS bp_appts (id TEXT PRIMARY KEY,client_id TEXT NOT NULL,staff_id TEXT NOT NULL,service_id TEXT NOT NULL,service_name TEXT NOT NULL,price INTEGER NOT NULL,duration INTEGER NOT NULL,date TEXT NOT NULL,time TEXT NOT NULL DEFAULT '',kind TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',pay TEXT,amount INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, reminded INTEGER NOT NULL DEFAULT 0, extras TEXT, prod_total INTEGER NOT NULL DEFAULT 0, prod_comm INTEGER NOT NULL DEFAULT 0, ext_src TEXT, ext_id TEXT, ext_rev INTEGER);

CREATE TABLE IF NOT EXISTS bp_audit (id TEXT PRIMARY KEY,at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,staff_id TEXT,staff_name TEXT,action TEXT NOT NULL,detail TEXT);

CREATE TABLE IF NOT EXISTS bp_blocks (id TEXT PRIMARY KEY,staff_id TEXT,d1 TEXT NOT NULL,d2 TEXT NOT NULL,t1 TEXT,t2 TEXT,note TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS bp_cash (date TEXT PRIMARY KEY,expected INTEGER NOT NULL,counted INTEGER NOT NULL,diff INTEGER NOT NULL,staff_id TEXT,staff_name TEXT,at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS bp_clients (id TEXT PRIMARY KEY,name TEXT NOT NULL,whatsapp TEXT UNIQUE NOT NULL,birthday TEXT,visits INTEGER NOT NULL DEFAULT 0,no_shows INTEGER NOT NULL DEFAULT 0,total_spent INTEGER NOT NULL DEFAULT 0,last_visit TEXT, notes TEXT);

CREATE TABLE IF NOT EXISTS bp_expenses (id TEXT PRIMARY KEY,date TEXT NOT NULL,concept TEXT NOT NULL,amount INTEGER NOT NULL, category TEXT, pay TEXT);

CREATE TABLE IF NOT EXISTS bp_fees (id TEXT PRIMARY KEY,client_id TEXT NOT NULL,appt_id TEXT,amount INTEGER NOT NULL,date TEXT NOT NULL,paid INTEGER NOT NULL DEFAULT 0,paid_date TEXT, pay TEXT);

CREATE TABLE IF NOT EXISTS bp_images (id TEXT PRIMARY KEY,mime TEXT NOT NULL,data TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS bp_items (id TEXT PRIMARY KEY,appt_id TEXT NOT NULL,product_id TEXT NOT NULL,name TEXT NOT NULL,qty INTEGER NOT NULL,price INTEGER NOT NULL,comm_pct INTEGER NOT NULL DEFAULT 0,held INTEGER NOT NULL DEFAULT 0, cost INTEGER NOT NULL DEFAULT 0);

CREATE TABLE IF NOT EXISTS bp_limits (k TEXT PRIMARY KEY,n INTEGER NOT NULL DEFAULT 0,t INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS bp_notif (id TEXT PRIMARY KEY,staff_id TEXT NOT NULL,kind TEXT NOT NULL DEFAULT 'turno',body TEXT NOT NULL,seen INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,pushed INTEGER NOT NULL DEFAULT 0,title TEXT);

CREATE TABLE IF NOT EXISTS bp_payouts (id TEXT PRIMARY KEY,staff_id TEXT NOT NULL,date TEXT NOT NULL,amount INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS bp_products (id TEXT PRIMARY KEY,name TEXT NOT NULL,description TEXT,price INTEGER NOT NULL,stock INTEGER NOT NULL DEFAULT 0,track INTEGER NOT NULL DEFAULT 1,low INTEGER NOT NULL DEFAULT 3,comm_pct INTEGER NOT NULL DEFAULT 0,photo TEXT,active INTEGER NOT NULL DEFAULT 1, cost INTEGER NOT NULL DEFAULT 0);

CREATE TABLE IF NOT EXISTS bp_promos (id TEXT PRIMARY KEY,title TEXT NOT NULL,pct INTEGER NOT NULL,service_id TEXT,start TEXT NOT NULL,end TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1,kind TEXT NOT NULL DEFAULT 'pct', message TEXT);

CREATE TABLE IF NOT EXISTS bp_recurring (id TEXT PRIMARY KEY,concept TEXT NOT NULL,category TEXT,amount INTEGER NOT NULL,day INTEGER NOT NULL,pay TEXT,active INTEGER NOT NULL DEFAULT 1,last_month TEXT);

CREATE TABLE IF NOT EXISTS bp_services (id TEXT PRIMARY KEY,name TEXT NOT NULL,price INTEGER NOT NULL,duration INTEGER NOT NULL, description TEXT, photo TEXT, online INTEGER NOT NULL DEFAULT 1, addon INTEGER NOT NULL DEFAULT 0, addon_to TEXT);

CREATE TABLE IF NOT EXISTS bp_sessions (token TEXT PRIMARY KEY,staff_id TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, fin_until INTEGER NOT NULL DEFAULT 0);

CREATE TABLE IF NOT EXISTS bp_settings (k TEXT PRIMARY KEY,v TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS bp_staff (id TEXT PRIMARY KEY,name TEXT NOT NULL,role TEXT NOT NULL,pin_hash TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1, comm INTEGER);

CREATE TABLE IF NOT EXISTS bp_subs (id TEXT PRIMARY KEY,role TEXT NOT NULL,ref TEXT NOT NULL,endpoint TEXT NOT NULL,p256dh TEXT NOT NULL,auth TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE(endpoint,role,ref));

CREATE INDEX IF NOT EXISTS bp_items_a ON bp_items(appt_id);

CREATE INDEX IF NOT EXISTS bp_notif_s ON bp_notif(staff_id,seen);

CREATE INDEX IF NOT EXISTS bp_subs_r ON bp_subs(role,ref);

-- Indices de rendimiento (v6-rapido)
CREATE INDEX IF NOT EXISTS bp_appts_ds ON bp_appts(date,status);

CREATE INDEX IF NOT EXISTS bp_appts_sd ON bp_appts(staff_id,date);

CREATE INDEX IF NOT EXISTS bp_appts_c ON bp_appts(client_id);

CREATE INDEX IF NOT EXISTS bp_items_p ON bp_items(product_id);

CREATE INDEX IF NOT EXISTS bp_fees_c ON bp_fees(client_id,paid);

CREATE INDEX IF NOT EXISTS bp_fees_pd ON bp_fees(paid_date);

CREATE INDEX IF NOT EXISTS bp_exp_d ON bp_expenses(date);

CREATE INDEX IF NOT EXISTS bp_pay_d ON bp_payouts(date);

-- Sincronización con el sistema de Santi (v7-sync): un turno externo se identifica por (ext_src, ext_id).
CREATE UNIQUE INDEX IF NOT EXISTS bp_appts_ext ON bp_appts(ext_src,ext_id) WHERE ext_src IS NOT NULL;

-- Cola de salida hacia el sistema de Santi (v8-sync2). Los triggers los crea el Worker al arrancar.
CREATE TABLE IF NOT EXISTS bp_sync_out (appt_id TEXT PRIMARY KEY,estado TEXT NOT NULL DEFAULT 'pendiente',intentos INTEGER NOT NULL DEFAULT 0,proximo INTEGER NOT NULL DEFAULT 0,ultimo_error TEXT,t INTEGER NOT NULL DEFAULT 0);
CREATE UNIQUE INDEX IF NOT EXISTS bp_appts_uq ON bp_appts(client_id,staff_id,date,time) WHERE kind='turno' AND status IN ('pending','done') AND ext_src IS NULL;
CREATE TABLE IF NOT EXISTS bp_tomb (ext_id TEXT PRIMARY KEY,t INTEGER NOT NULL);

-- Fidelización por puntos (v10-fidelizacion · loyalty.js). El Worker también lo crea solo al arrancar.
CREATE TABLE IF NOT EXISTS bp_loy_pts (appt_id TEXT PRIMARY KEY,client_id TEXT NOT NULL,date TEXT NOT NULL,at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS bp_loy_pts_c ON bp_loy_pts(client_id);
CREATE TABLE IF NOT EXISTS bp_loy_redeem (id TEXT PRIMARY KEY,client_id TEXT NOT NULL,staff_name TEXT,reward TEXT,cost INTEGER NOT NULL DEFAULT 0,at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS bp_loy_redeem_c ON bp_loy_redeem(client_id);
CREATE TABLE IF NOT EXISTS bp_loy_dev (token_hash TEXT PRIMARY KEY,client_id TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS bp_loy_dev_c ON bp_loy_dev(client_id);
CREATE TABLE IF NOT EXISTS bp_loy_tpl (id TEXT PRIMARY KEY,pos INTEGER NOT NULL,name TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS bp_loy_log (id TEXT PRIMARY KEY,at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,staff_name TEXT,tpl TEXT,title TEXT NOT NULL,body TEXT NOT NULL,total INTEGER NOT NULL DEFAULT 0,sent INTEGER NOT NULL DEFAULT 0,failed INTEGER NOT NULL DEFAULT 0,removed INTEGER NOT NULL DEFAULT 0,state TEXT NOT NULL DEFAULT 'enviando');
CREATE TABLE IF NOT EXISTS bp_loy_out (id TEXT PRIMARY KEY,log_id TEXT NOT NULL,sub_id TEXT NOT NULL,st INTEGER NOT NULL DEFAULT 0,t INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS bp_loy_out_st ON bp_loy_out(st);
INSERT OR IGNORE INTO bp_loy_tpl(id,pos,name,title,body) VALUES('t1',1,'Promoción especial','Promoción especial','Tenemos una promoción para vos. Reservá tu turno y aprovechala.');
INSERT OR IGNORE INTO bp_loy_tpl(id,pos,name,title,body) VALUES('t2',2,'Volvé a visitarnos','¡Te esperamos!','Hace un tiempo que no nos visitás. Reservá tu próximo turno cuando quieras.');
INSERT OR IGNORE INTO bp_loy_tpl(id,pos,name,title,body) VALUES('t3',3,'Beneficio disponible','Tenés un beneficio disponible','Ya podés usar tu beneficio de fidelidad. Mostrá tu tarjeta en tu próxima visita.');
INSERT OR IGNORE INTO bp_loy_tpl(id,pos,name,title,body) VALUES('t4',4,'Recordatorio de fidelidad','Tu tarjeta de fidelidad','Seguí sumando visitas: mirá tu progreso en tu tarjeta.');
INSERT OR IGNORE INTO bp_loy_tpl(id,pos,name,title,body) VALUES('t5',5,'Mensaje personalizado','Novedades','Escribí acá tu mensaje.');
