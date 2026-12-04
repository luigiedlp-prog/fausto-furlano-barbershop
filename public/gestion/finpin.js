/* Gestión · PIN de Finanzas (segunda capa). El servidor es quien bloquea: acá solo se muestra el candado y se pide el PIN. */
(function(W){
'use strict';
const IDLE_CHECK=20000;let lastTouch=0,busy=false;

/* Si el servidor dice "bloqueada" (venció el tiempo, se cambió el PIN en otra sesión…), se vuelve a la pantalla del PIN. */
const _api=W.api;
W.api=async function(u,o){
  try{return await _api(u,o)}
  catch(e){
    if(e&&e.data&&e.data.locked&&typeof A!=='undefined'){
      A=A||{};A.finLocked=true;A.finSet=!e.data.setup;
      try{closeSheet()}catch(x){}
      load().then(()=>{if(tab!=='fin')go('fin');else draw()}).catch(()=>{});
    }
    throw e;
  }
};

W.finNeed=function(){ // para acciones que salen del flujo normal (copia, exportar, restaurar)
  if(A&&A.finLocked){toast('Ingresá el PIN de Finanzas');closeSheet();go('fin');return true}
  return false;
};
async function refresh(){await load();if(tab==='fin')draw()}
W.finEnter=async function(){ // al entrar a Finanzas: confirma con el servidor que sigue desbloqueada
  if(!A||A.finLocked)return;
  try{const s=await api('/fin/status');if(!s.unlocked)await refresh()}catch(e){}
};

/* Pantalla de bloqueo */
const pinInput=(id,ph)=>`<input id="${id}" class="pin" type="password" inputmode="numeric" autocomplete="off" maxlength="6" placeholder="${ph||''}" style="text-align:center;letter-spacing:.4em">`;
W.finLockView=function(){
  if(!A.finSet)return `<h1 class="title">Finanzas</h1><div class="group pad">
    <div style="text-align:center;font-size:34px">${ico('lock')}</div><h3 style="text-align:center;margin:8px 0 4px">Creá el PIN de Finanzas</h3>
    <p class="hint" style="text-align:center">Es una segunda clave, aparte de la de ingreso. Se va a pedir cada vez que se abra Finanzas, y se vuelve a bloquear sola a los 3 minutos sin usar.</p>
    <div class="field"><label for="fl">Tu PIN de ingreso a Gestión (para confirmar que sos vos)</label>${pinInput('fl')}</div>
    <div class="field"><label for="fn">Nuevo PIN de Finanzas (4 a 6 números)</label>${pinInput('fn')}</div>
    <div class="field"><label for="fn2">Repetilo</label>${pinInput('fn2')}</div>
    <p class="err" id="fe"></p><button class="btn primary" style="width:100%" onclick="finSetup()">Crear PIN</button></div>`;
  return `<h1 class="title">Finanzas</h1><div class="group pad">
    <div style="text-align:center;font-size:34px">${ico('lock')}</div><h3 style="text-align:center;margin:8px 0 4px">Finanzas bloqueada</h3>
    <p class="hint" style="text-align:center">Ingresá el PIN de Finanzas para ver caja, ganancias y gastos.</p>
    <div class="field">${pinInput('fp','PIN')}</div>
    <p class="err" id="fe"></p><button class="btn primary" style="width:100%" onclick="finUnlock()">Desbloquear</button>
    <button class="linkbtn" style="display:block;margin:12px auto 0" onclick="finSheet('reset')">Me olvidé el PIN</button></div>`;
};
setTimeout(()=>{document.addEventListener('keydown',e=>{if(e.key==='Enter'&&$('fp'))finUnlock()})},0);
const pinOk=p=>/^\d{4,6}$/.test(p);
W.finUnlock=async function(){
  if(busy)return;const p=$('fp').value;if(!pinOk(p)){$('fe').textContent='El PIN tiene entre 4 y 6 números.';return}
  busy=true;try{await post('/fin/unlock',{pin:p});await load();draw()}catch(e){const x=$('fe');if(x){x.textContent=e.message;$('fp').value=''}}finally{busy=false}
};
W.finSetup=async function(){
  const n=$('fn').value;if(!pinOk(n)){$('fe').textContent='El PIN de Finanzas tiene que tener entre 4 y 6 números.';return}
  if(n!==$('fn2').value){$('fe').textContent='Los dos PIN no coinciden.';return}
  try{await post('/fin/set',{pin:n,login_pin:$('fl').value});await load();draw();toast('PIN de Finanzas creado')}catch(e){$('fe').textContent=e.message}
};

/* Barra con "Bloquear ahora" y "Cambiar PIN" (arriba de Finanzas ya desbloqueada) */
W.finBar=function(){return `<div style="display:flex;gap:16px;justify-content:flex-end;margin:0 0 6px"><button class="linkbtn" onclick="finLockNow()">${ico('lock')} Bloquear ahora</button><button class="linkbtn" onclick="finSheet('change')">Cambiar PIN</button></div>`};
W.finLockNow=async function(){try{await post('/fin/lock');await load();draw();toast('Finanzas bloqueada')}catch(e){alertD(e.message)}};
W.finSheet=function(mode){
  const reset=mode==='reset';
  sheet(`<h2>${reset?'Restablecer el PIN de Finanzas':'Cambiar el PIN de Finanzas'}</h2>
  <div class="field"><label for="fc">${reset?'Tu PIN de ingreso a Gestión':'PIN actual de Finanzas'}</label>${pinInput('fc')}</div>
  <div class="field"><label for="fn">Nuevo PIN (4 a 6 números)</label>${pinInput('fn')}</div>
  <div class="field"><label for="fn2">Repetilo</label>${pinInput('fn2')}</div>
  ${reset?'':`<button class="linkbtn" onclick="finSheet('reset')">Me olvidé el PIN actual</button>`}
  <p class="err" id="fe2"></p><button class="btn primary" style="width:100%" onclick="finChange(${reset})">Guardar PIN</button>`);
};
W.finChange=async function(reset){
  const n=$('fn').value,e=$('fe2');if(!pinOk(n)){e.textContent='El PIN de Finanzas tiene que tener entre 4 y 6 números.';return}
  if(n!==$('fn2').value){e.textContent='Los dos PIN no coinciden.';return}
  try{await post('/fin/set',reset?{pin:n,login_pin:$('fc').value}:{pin:n,current:$('fc').value});closeSheet();await load();draw();toast('PIN cambiado')}catch(x){e.textContent=x.message}
};

/* Se vuelve a bloquear sola: el servidor vence a los 3 minutos sin uso; acá se chequea cada tanto y al volver a la pestaña del navegador. */
async function watch(){
  if(typeof M==='undefined'||!M||!M.me||M.me.role!=='owner'||!A||A.finLocked||!A.finSet)return;
  try{const s=await api('/fin/status');if(!s.unlocked)await refresh()}catch(e){}
}
setInterval(watch,IDLE_CHECK);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)watch()});
/* Usar Finanzas (tocar la pantalla) alarga el desbloqueo */
document.addEventListener('pointerdown',()=>{
  if(tab!=='fin'||!A||A.finLocked||Date.now()-lastTouch<20000)return;
  lastTouch=Date.now();api('/fin/status?touch=1').catch(()=>{});
},{passive:true});
})(window);
