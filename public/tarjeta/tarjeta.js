/* Tarjeta de fidelidad del cliente. Se abre con el WhatsApp con el que está cargado (una vez por teléfono). */
(function(){
'use strict';
const $=id=>document.getElementById(id),A=$('app');
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[c]));
async function api(u,body){
  const r=await fetch('/api'+u,body===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  let j={};try{j=await r.json()}catch(e){}
  if(!r.ok)throw Object.assign(new Error(j.error||'Error'),{status:r.status});return j;
}
function toast(t){const el=$('toast');el.textContent=t;el.classList.add('show');clearTimeout(toast.t);toast.t=setTimeout(()=>el.classList.remove('show'),2600)}
const pts=n=>n+' punto'+(n===1?'':'s');
const dm=d=>d?d.slice(8)+'/'+d.slice(5,7):'';

/* ---- Avisos push ---- */
const ua=navigator.userAgent||'',isIOS=/iphone|ipad|ipod/i.test(ua)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
const standalone=(matchMedia&&matchMedia('(display-mode: standalone)').matches)||navigator.standalone===true;
const b64=s=>{s=String(s).replace(/-/g,'+').replace(/_/g,'/');s+='='.repeat((4-s.length%4)%4);const r=atob(s),u=new Uint8Array(r.length);for(let i=0;i<r.length;i++)u[i]=r.charCodeAt(i);return u};
async function pushState(){
  if(!('serviceWorker'in navigator)||!('PushManager'in window)||!('Notification'in window))return isIOS&&!standalone?'ios-install':'unsupported';
  try{const k=(await api('/push-key')).key;if(!k)return 'off-server';
    if(Notification.permission==='denied')return 'denied';
    const sub=await(await navigator.serviceWorker.ready).pushManager.getSubscription();
    return sub&&Notification.permission==='granted'?'on':'off'}catch(e){return 'unsupported'}
}
async function pushOn(){
  const key=(await api('/push-key')).key;if(!key)throw new Error('Los avisos todavía no están disponibles.');
  if(await Notification.requestPermission()!=='granted')throw new Error('No diste permiso para recibir avisos.');
  const reg=await navigator.serviceWorker.ready;let sub=await reg.pushManager.getSubscription();
  if(!sub)sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:b64(key)});
  await api('/loy/push-sub',{sub:sub.toJSON()});
}
async function pushOff(){const reg=await navigator.serviceWorker.ready,sub=await reg.pushManager.getSubscription();if(sub){await api('/loy/push-unsub',{endpoint:sub.endpoint});await sub.unsubscribe()}}
const pushBox=st=>({
  'on':`<div class="row"><span>Avisos activados<small>Te avisamos cuando sumás puntos y con novedades.</small></span><span class="pill ok">Activos</span></div><button class="btn link" id="poff">Dejar de recibir avisos</button>`,
  'off':`<p class="sub">Recibí un aviso cuando sumás puntos y cuando haya novedades o promociones.</p><button class="btn primary" id="pon">Activar avisos</button>`,
  'ios-install':`<p class="sub">En iPhone los avisos funcionan desde la pantalla de inicio: tocá <b>Compartir</b> → <b>Agregar a inicio</b> y abrí la app desde ahí.</p>`,
  'denied':`<p class="sub">Los avisos están bloqueados. Activalos desde los ajustes del teléfono o del navegador para este sitio.</p>`,
  'off-server':`<p class="sub">Los avisos todavía no están disponibles.</p>`,
  'unsupported':`<p class="sub">Este navegador no permite recibir avisos.</p>`})[st]||'';

/* ---- Pantallas ---- */
function viewLink(){
  A.innerHTML=`<h1>Tu tarjeta de fidelidad</h1><p class="sub">Sumá puntos en cada visita y canjealos por beneficios.</p>
  <div class="group"><label for="w" style="margin-top:0">Tu WhatsApp (el que usás para reservar)</label><input id="w" type="tel" inputmode="tel" autocomplete="tel" placeholder="Ej.: 2477 12 3456">
  <p class="err" id="e"></p><button class="btn primary" id="go">Ver mi tarjeta</button></div>`;
  const go=async client=>{$('e').textContent='';$('go').disabled=true;
    try{const r=await api('/loy/link',{wa:$('w').value,client});if(r.choose)return viewChoose(r.choose);await load()}
    catch(e){$('e').textContent=e.message;$('go').disabled=false}};
  $('go').onclick=()=>go();$('w').onkeydown=e=>{if(e.key==='Enter')go()};
  viewLink.go=go;
}
function viewChoose(list){ // varios contactos comparten ese número (ej. padre e hijo)
  $('e').textContent='';$('go').style.display='none';
  const g=$('go').closest('.group');
  g.insertAdjacentHTML('beforeend',`<p class="sub" style="margin-top:14px">Hay más de una persona con este número. ¿Quién sos?</p>${list.map(c=>`<button class="btn" data-id="${esc(c.id)}">${esc(c.name)}</button>`).join('')}`);
  g.querySelectorAll('button[data-id]').forEach(b=>b.onclick=()=>viewLink.go(b.dataset.id));
}
async function viewCard(d){
  const c=d.card,n=c.next,pct=n?Math.min(100,Math.round(c.balance/n.pts*100)):100;
  A.innerHTML=`<div class="group hero"><div class="lb">Tus puntos</div><div class="big">${c.balance}</div><div class="nm">${esc(c.name)}</div>
    <div class="bar"><i style="width:${pct}%"></i></div>
    <div class="hint">${n?`Te faltan ${pts(n.left)} para: <b>${esc(n.name)}</b>`:'¡Ya alcanzaste todos los beneficios!'}</div></div>
  <h2>Beneficios</h2><div class="group">${c.tiers.map(t=>`<div class="row"><span>${esc(t.name)}<small>${pts(t.pts)}</small></span>${t.ok?'<span class="pill ok">Disponible</span>':`<span class="pill">Faltan ${t.left}</span>`}</div>`).join('')}
    <p class="hint" style="margin:10px 0 0">Para usar un beneficio, mostrá esta pantalla en el local. Cada $${c.per.toLocaleString('es-AR')} que consumís suma 1 punto (servicios y productos).</p></div>
  ${c.recent.length?`<h2>Últimos puntos</h2><div class="group">${c.recent.map(r=>`<div class="row"><span>${esc(r.what)}<small>${dm(r.date)}</small></span><b>+${r.pts}</b></div>`).join('')}</div>`:''}
  <h2>Avisos</h2><div class="group" id="pb"><p class="hint">Cargando…</p></div>
  <button class="btn link" id="out">Salir de este teléfono</button>`;
  $('out').onclick=async()=>{if(!confirm('¿Salir de este teléfono? Para volver a verla, escribí otra vez tu WhatsApp.'))return;
    let ep;try{ep=(await(await navigator.serviceWorker.ready).pushManager.getSubscription())?.endpoint}catch(e){}
    await api('/loy/logout',{endpoint:ep});load()};
  const draw=async()=>{const st=await pushState();$('pb').innerHTML=pushBox(st);
    const on=$('pon'),off=$('poff');
    if(on)on.onclick=async()=>{on.disabled=true;try{await pushOn();toast('Avisos activados')}catch(e){toast(e.message)}draw()};
    if(off)off.onclick=async()=>{off.disabled=true;try{await pushOff()}catch(e){}draw()}};
  draw();
}
function viewOff(linked){A.innerHTML=`<h1>Tarjeta de fidelidad</h1><div class="group"><p class="sub">Muy pronto vas a poder sumar puntos en cada visita. ¡Gracias por elegirnos!</p></div>`}

async function load(){
  try{const d=await api('/loy/card');
    if(!d.active)return viewOff();
    if(!d.linked)return viewLink();
    viewCard(d)}
  catch(e){A.innerHTML=`<div class="group"><p class="err">${esc(e.message)}</p><button class="btn" onclick="location.reload()">Reintentar</button></div>`}
}
load();
})();
