# Módulo de fidelización · Barbería Fausto

Solo D1 + Worker. Sin servicios externos. Código: `loyalty.js` (Worker), `public/tarjeta/` (cliente), `public/gestion/fidelizacion.js` (panel).

## Regla acordada
- **1 punto cada $1.000** de lo cobrado (servicio + productos del turno). Se redondea hacia abajo por consumo (14.500 = 14 puntos).
- **50 puntos → 20% de descuento · 100 puntos → corte gratis.** Los niveles y el valor del punto se editan en Gestión → Fidelidad.
- Canjear **descuenta** los puntos del nivel (50 o 100).
- Los puntos se acreditan solos al tocar **Hecho**, o al registrar una **venta de mostrador eligiendo el cliente** (campo opcional nuevo en "Venta de producto"). Una venta sin cliente no suma.
- Si se corrige o se borra un turno hecho, o se anula una venta, los puntos se ajustan solos (se calculan del monto real).

## Cómo abre el cliente su tarjeta
1. Escanea el QR fijo del mostrador (`/tarjeta/`; el QR para imprimir está en Gestión → Fidelidad → "Ver QR de la tarjeta").
2. También encuentra el acceso "Mi tarjeta de puntos" en Reservar y en Mis turnos (solo se muestra si la tarjeta está activa).
3. Escribe su WhatsApp. Si el número está cargado como cliente, aparece su tarjeta, sin códigos ni pasos extra. Queda guardada en ese teléfono (cookie HttpOnly; en la base solo se guarda un hash).
4. Si dos contactos comparten el número (por ejemplo padre e hijo), elige cuál es.
5. Si el número no está cargado, ve un aviso: tiene que ser el WhatsApp con el que reserva.
- Ojo: quien conozca el WhatsApp de un cliente puede ver su tarjeta (nombre, puntos y últimos consumos). No puede canjear nada: el canje lo hace solo el dueño.
- Hay un tope amplio de intentos por conexión (60 cada 10 min) solo para frenar a quien pruebe números en masa; el wifi del local es una sola conexión, por eso es alto.
- Si usa el navegador y después instala la app en iPhone, son dos "teléfonos" distintos: vuelve a escribir el número.

## Notificaciones
- Automática al sumar puntos (se puede apagar en Fidelidad).
- 5 plantillas editables (Promoción especial, Volvé a visitarnos, Beneficio disponible, Recordatorio de fidelidad, Mensaje personalizado). El envío pide confirmación (también la exige el servidor).
- Historial con fecha, quién envió, enviados/total, fallidos y suscripciones dadas de baja (las vencidas se borran solas).
- Los envíos salen en tandas de 40; si hay más suscriptos, el resto sale en el cron (cada 10 min).
- Requiere los secrets VAPID ya descriptos en `DEPLOY.md`. En iPhone el cliente debe instalar la app (Compartir → Agregar a inicio).

## Al publicar
Copiar todo sobre el repo y hacer push. El Worker crea las tablas nuevas solo (`bp_loy_*`) y no toca las existentes. La tarjeta arranca **inactiva**: activarla en Gestión → Fidelidad. Los puntos cuentan desde el día de la primera activación.
