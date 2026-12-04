# PIN de Finanzas (segunda capa de seguridad)

Pensado para la PC del local, que queda con la sesión de Fausto abierta. Código: `finpin.js` (Worker) y `public/gestion/finpin.js` (pantalla).

## PIN temporal: 3001
Desde el primer ingreso, Finanzas pide el PIN **3001**. Conviene cambiarlo apenas se publique (botón **Cambiar PIN** dentro de Finanzas): se escribe 3001 como PIN actual y el nuevo (4 a 6 números). Una vez cambiado, 3001 deja de servir.

## Cómo funciona
- La pestaña **Finanzas** pide el PIN cada vez que se abre.
- **Lo exige el servidor**, no solo la pantalla: sin el PIN, el Worker no devuelve caja, ganancias, gastos, gastos fijos, historial, pagos a barberos, resumen del día, exportación ni copias de seguridad, ni siquiera llamando a la API directamente.
- **Se vuelve a bloquear sola a los 3 minutos sin usar Finanzas** (tocar la pantalla dentro de Finanzas lo alarga). También hay un botón **Bloquear ahora**.
- El desbloqueo es por sesión: si Fausto entra desde su celular, ese celular pide el PIN por separado. Cerrar sesión lo bloquea.
- **Los errores no bloquean por tiempo:** se puede volver a intentar sin límite.

## Cambiar u olvidarse el PIN
- Cambiar: **Cambiar PIN** (pide el actual, o 3001 si todavía no se cambió).
- Olvidado: **Me olvidé el PIN** → se restablece con el PIN de ingreso de Fausto. Cambiar el PIN cierra el desbloqueo de las demás sesiones abiertas.
- El nuevo no puede ser igual al PIN de ingreso, ni 3001, ni uno fácil (1234, 0000, 1111…).

## Dónde se guarda
Hasheado en `bp_settings` (clave `sec_fin_pin`, no entra en las copias de seguridad ni se pisa al restaurar). Mientras esa clave no exista rige el temporal. El estado de desbloqueo está en `bp_sessions.fin_until` (tabla que tampoco entra en las copias).

## Qué NO queda detrás del PIN (a propósito)
Pestañas **Equipo** (muestra lo ganado por cada barbero), **Clientes**, **Ajustes** y **Mi día**.
