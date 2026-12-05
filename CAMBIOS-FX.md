# Cambios: estilo visual (FX) + página "Cargar turno"

Base: repo actualizado del 27/10/2026 (worker.js, gestion.js y sw.js con el arreglo del cambio de día y la auditoría).

## Qué se agregó
- `public/fx-base.css` y `public/fx-base.js`: fondo animado, vidrio estilo iOS, botones, esqueleto de carga, reflejo con el giroscopio y cinta dorada. Los usan gestión, reservar, mis-turnos y cargar.
- `public/gestion/gestion-fx.css` y `gestion-fx.js`: poste de barbero, animación de pestañas, números que suben, login.
- `public/reservar/reservar-fx.css` y `reservar-fx.js`: vidrio para servicios, horarios, precio y comprobante; esqueleto de la primera carga; cinta dorada al confirmar el turno. Se conserva la foto del local y las animaciones propias de la página.
- `public/cargar/` (nueva página, link aparte: `/cargar/`): carga rápida de turnos o fila, con estado Pendiente / Hecho / No asistió / Cancelado. Usa la misma sesión de gestión y los mismos pedidos del Worker (`/boot`, `/appt/create`, `/queue/add`, `/appt/done`, `/appt/status`). Instalable como app aparte.

## Qué se modificó (mínimo)
- `public/gestion/gestion.js`: UNA línea, el botón "Agenda rápida" arriba de "+ Turno" en la pestaña Agenda (lleva a `/cargar/`). No se toca nada más de la lógica.
- `public/gestion/index.html`, `public/reservar/index.html`, `public/reservar/mis-turnos.html`: links a los archivos FX nuevos.
- `public/sw.js`: caché `bp15` -> `bp16` para que los celulares tomen los archivos nuevos.
- `worker.js`, base de datos (D1): SIN CAMBIOS.

## Rendimiento
- El desenfoque del vidrio solo se usa donde flota sobre contenido que se mueve (barra de pestañas, hojas, avisos, barra del precio). Las tarjetas usan vidrio sin desenfoque.
- Equipos con pocos núcleos o poca memoria, o con "reducir movimiento" activado, pasan solos a modo liviano.

## Ahorro de lecturas D1 (13/11/2026)
Causa: Gestión pedía `/api/boot` cada 15 s por dispositivo (35–60 consultas a D1) y cada `/boot` repetía la limpieza de turnos/stock, que recorre todo el historial. El cron cada 10 min también hacía limpieza pesada 144 veces por día.
- Nuevo `/api/pulse`: chequeo liviano (~33 filas). Gestión lo usa cada 20 s y solo llama a `/api/boot` si algo cambió (o cada 5 min de respaldo). Reemplaza los polls de `/boot` (15 s) y `/notifs` (30 s).
- `closeOldStmts` ya no corre en cada `/boot` ni `/agenda`: como mucho 1 vez cada 10 min por instancia.
- Cron: cada 10 min solo recordatorios y avisos; la limpieza pesada (auditoría, avisos viejos, imágenes huérfanas, cierre de turnos, gastos fijos) corre 1 vez por hora (minuto :00).
- Índices nuevos (se crean solos en el primer cron de las :00): `bp_appts_pend`, `bp_items_held`, `bp_notif_pushed`, `bp_sync_et`.
- El aviso de contactos repetidos se calcula como mucho cada 10 min (y al editar clientes).
- `sw.js`: cache `bp26` para que los celulares tomen el JS nuevo.

## Sin brillo del mouse, menú lateral compacto y más contraste (04/12/2026)
- **Brillo que seguía al mouse**: quitado en todas las páginas (`fx-base.js` ya no escucha el mouse; el reflejo `--spec` solo se aplica en pantallas táctiles, donde sigue la inclinación del celular). Archivos: `fx-base.js`, `fx-base.css`, `reservar/reservar-fx.css`.
- **Gestión en PC (mouse)**: el menú lateral muestra solo iconos (76px) y se despliega con los textos al pasar el mouse o al navegar con el teclado, por encima del contenido (que no se mueve). En celular y en tablets sin mouse no cambia nada. Archivo: `desktop.css`.
- **Contraste**: fondos más oscuros, textos secundarios más claros, bordes y vidrio más marcados, botones secundarios con borde visible, foco con aro dorado. Archivos: `app.css`, `fx-base.css`, `tarjeta/tarjeta.css`.
- `sw.js`: caché `bp31` para que los celulares tomen los estilos nuevos. Worker y D1: sin cambios.

## Gestión en PC: layout y aprovechamiento del ancho (04/12/2026)
- `public/desktop.css` (solo desde 820px y solo `/gestion`): contenido hasta 1320px (1560px en pantallas de 1700px+), tarjetas de turnos en grilla que se adapta (hora arriba de cada tarjeta, mismo alto, botón de WhatsApp sin cortarse), Mi día con "hoy" y "próximo turno" lado a lado, Agenda con barra de herramientas en una fila, Equipo en tarjetas alineadas, Clientes en 2-3 columnas con filtros y buscador en una fila, Finanzas con resumen en tres columnas y secciones en pares, Fidelidad en dos columnas, Ajustes en columnas, y ventanas emergentes más anchas con campos en dos columnas (horarios, ficha del cliente, formularios).
- `public/gestion/gestion-fx.js`: una línea que pone `data-v` en `#app` según la pestaña, para que el CSS sepa en qué sección está. No toca la lógica.
- En celular no cambia nada (todo está bajo `min-width:820px`). `sw.js`: caché `bp32`.

## Mi día: Turnos, Fila y Productos en una fila (05/12/2026)
- `public/gestion/gestion.js`: en `vDia()` las tres secciones quedaron dentro de un `<div class="trio">` (solo agrupa el HTML, no cambia datos ni funciones).
- `public/desktop.css`: en PC van una al lado de la otra; las que no tienen nada ocupan poco lugar y las que tienen datos se reparten el resto. Con 3 o más turnos pendientes, Turnos ocupa todo el ancho en su propia fila. En celular no cambia nada.
- `sw.js`: caché `bp33`.

## Avisos solo en Ajustes, con globito rojo (05/12/2026)
- `public/gestion/gestion.js`: se sacó el banner "Activá los avisos" de Mi día. La tarjeta de avisos queda solo en Ajustes (en barberos, en Cuenta). Cuando faltan activar (o en iPhone falta instalar la app) aparece un globito rojo con un 1 en esa pestaña del menú, igual al de las notificaciones; se va solo al activarlos.
- `public/gestion/gestion.css` y `public/desktop.css`: estilo/posición del globito (celular y PC).
- `sw.js`: caché `bp34`.
