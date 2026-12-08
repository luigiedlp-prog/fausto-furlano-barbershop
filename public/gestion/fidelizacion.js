/* Gestión · Fidelidad (tarjeta de puntos + avisos push a clientes). Solo dueño. Se carga antes de gestion.js. */
let FID=null,FIDT=[],fidTm=null;
window.FID_VC=null;
const fidWhen=s=>s?new Date(s.replace(' ','T')+'Z').toLocaleString('es-AR',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false,timeZone:'America/Argentina/Buenos_Aires'}):'';
const fidErr=e=>`<div class="group pad"><p class="err">${esc(e.message||e)}</p></div>`;

/* Módulo todavía no lanzado (interruptor LOY_PROXIMAMENTE en loyalty.js): pantalla "Próximamente" sobre un fondo desenfocado y sin nada tocable */
function fidSoon(){
  const f=(l,v)=>`<div class="field"><label>${l}</label><input disabled tabindex="-1" value="${v}"></div>`;
  return `<h1 class="title">Fidelidad</h1><div class="fid-soon">
    <div class="fid-soon-bg" aria-hidden="true" inert>
      ${sec('Tarjeta de puntos','Activa',`<div class="group pad">${f('Estado','Activa: los consumos suman puntos')}${f('Cada cuántos $ se suma 1 punto','1000')}${f('Beneficios que se pueden canjear','50 · 20% de descuento')}${f('','100 · Corte gratis')}</div>`)}
      ${sec('Clientes','12 con la tarjeta en su teléfono',`<div class="group pad">${f('Buscar cliente','Nombre o WhatsApp')}</div>`)}
      ${sec('Notificaciones','8 clientes con avisos activos',`<div class="group pad"><div class="hrow"><span><b>Promoción especial</b><small>Promoción especial</small></span></div><div class="hrow"><span><b>Volvé a visitarnos</b><small>¡Te esperamos!</small></span></div></div>`)}
    </div>
    <div class="fid-soon-card" role="status"><span class="fid-soon-ico">${ico('spark')}</span><b>Próximamente</b><p>Muy pronto vas a poder premiar a tus clientes con puntos y beneficios.</p></div>
  </div>`;
}
function vFid(){
  if(!FID){fidLoad();return `<h1 class="title">Fidelidad</h1><div class="skel"><i></i><i></i></div>`}
  if(FID.proximamente)return fidSoon();
  const c=FID.cfg;
  return `<h1 class="title">Fidelidad</h1>
  ${sec('Tarjeta de puntos',c.on?'Activa':'Inactiva',`<div class="group pad">
    <div class="field" style="margin-top:0"><label for="fo">Estado</label><select id="fo"><option value="1" ${c.on?'selected':''}>Activa: los consumos suman puntos</option><option value="0" ${c.on?'':'selected'}>Inactiva</option></select></div>
    <div class="field"><label for="fp">Cada cuántos $ se suma 1 punto</label><input id="fp" type="number" inputmode="numeric" min="100" step="100" value="${c.per}"></div>
    <div class="field"><label>Beneficios que se pueden canjear</label><div id="ft">${fidTierRows()}</div><button class="linkbtn" onclick="fidTierAdd()">+ Agregar nivel</button><p class="hint">Puntos · premio · % de descuento. Al canjear, se abre la carga del turno con ese % ya aplicado al precio (100 = gratis; 0 o vacío = sin descuento).</p></div>
    <label class="hint" style="display:flex;gap:8px;align-items:center;margin:10px 0"><input type="checkbox" id="fpu" ${c.push?'checked':''}> Avisar al cliente por notificación cuando suma puntos</label>
    <p class="err" id="fe"></p><button class="btn primary" style="width:100%" onclick="fidSave()">Guardar</button>
    <p class="hint">Suman los servicios y los productos del turno (lo que realmente se cobró) y las ventas de mostrador si se elige el cliente. Los puntos se acreditan solos al tocar <b>Hecho</b>.${c.start?' Cuentan los consumos desde el '+esc(c.start.slice(8)+'/'+c.start.slice(5,7))+'.':''}</p>
  </div>`)}
  ${sec('Clientes',FID.linked+' con la tarjeta en su teléfono',`<div class="group pad"><div class="field" style="margin-top:0"><label for="fq">Buscar cliente</label><input id="fq" placeholder="Nombre o WhatsApp" autocomplete="off" oninput="fidSearch()"></div><div id="fres"></div>
    <a class="btn" style="display:block;text-align:center;margin-top:10px" href="/gestion/qr.html?t=tarjeta" target="_blank" rel="noopener">${ico('link')} Ver QR de la tarjeta (mostrador)</a>
    <p class="hint">El cliente escanea el QR y escribe su WhatsApp: ahí aparece su tarjeta. Tiene que ser el número con el que está cargado como cliente.</p></div>`)}
  ${sec('Notificaciones',FID.subs+' cliente'+(FID.subs===1?'':'s')+' con avisos activos',`<div class="group pad">
    ${FID.pushReady?'':'<p class="err">Las notificaciones todavía no están configuradas en Cloudflare (faltan las claves VAPID). Ver DEPLOY.md.</p>'}
    ${FID.tpls.map(t=>`<div class="hrow" style="cursor:pointer" onclick="fidTpl('${t.id}')"><span><b>${esc(t.name)}</b><small>${esc(t.title)}</small></span>${ico('chev')}</div>`).join('')}
    <p class="hint">Tocá una plantilla para editarla y enviarla. Antes de enviar te pido confirmación.</p></div>`)}
  ${sec('Historial de envíos','Últimos 30',FID.log.length?`<div class="group pad">${FID.log.map(l=>`<div class="hrow"><span><b>${esc(l.title)}</b><small>${fidWhen(l.at)} · ${esc(l.staff_name||'')} · ${l.state==='enviando'?'enviando…':'listo'}</small></span><span style="text-align:right"><b>${l.sent}/${l.total}</b><small>${l.failed?l.failed+' fallaron':''}${l.failed&&l.removed?' · ':''}${l.removed?l.removed+' dados de baja':''}</small></span></div>`).join('')}</div>`:`<div class="group"><div class="empty"><b>Todavía no se envió ninguna notificación</b></div></div>`)}`;
}
async function fidLoad(){
  try{FID=await api('/loy/admin');FIDT=FID.proximamente?[]:FID.cfg.tiers.map(t=>({...t}))}catch(e){if(tab==='fid')$('app').innerHTML=`<h1 class="title">Fidelidad</h1>`+fidErr(e);return}
  if(tab==='fid')$('app').innerHTML=vFid();
}
const fidTierRows=()=>FIDT.map((t,i)=>`<div class="hrow" style="gap:8px;margin:6px 0"><input class="tp" type="number" inputmode="numeric" min="1" placeholder="Puntos" value="${esc(t.pts)}" style="width:72px"><input class="tn" maxlength="60" placeholder="Ej.: Corte gratis" value="${esc(t.name)}" style="flex:1;min-width:0"><input class="tc" type="number" inputmode="numeric" min="0" max="100" placeholder="% desc." aria-label="Porcentaje de descuento" value="${esc(t.pct)}" style="width:66px"><button class="linkbtn" aria-label="Quitar" onclick="fidTierDel(${i})">${ico('x')}</button></div>`).join('');
function fidTierRead(){const p=[...document.querySelectorAll('#ft .tp')],n=[...document.querySelectorAll('#ft .tn')],c=[...document.querySelectorAll('#ft .tc')];return p.map((x,i)=>({pts:x.value,name:n[i].value,pct:c[i].value}))}
function fidTierAdd(){FIDT=fidTierRead();FIDT.push({pts:'',name:'',pct:''});$('ft').innerHTML=fidTierRows()}
function fidTierDel(i){FIDT=fidTierRead();FIDT.splice(i,1);$('ft').innerHTML=fidTierRows()}
async function fidSave(){
  const t=fidTierRead().filter(x=>String(x.pts).trim()||x.name.trim());
  try{await post('/loy/config',{on:$('fo').value==='1',per:$('fp').value,tiers:t,push:$('fpu').checked});FID=null;await fidLoad();toast('Guardado')}
  catch(e){$('fe').textContent=e.message}
}
function fidSearch(){
  clearTimeout(fidTm);const q=$('fq').value.trim();
  if(q.length<3){$('fres').innerHTML='';return}
  fidTm=setTimeout(async()=>{try{const r=await post('/client/find',{q});$('fres').innerHTML=r.clients.length?r.clients.map(c=>`<div class="hrow" style="cursor:pointer" onclick="fidClient('${c.id}')"><span><b>${esc(c.name)}</b><small>${esc(displayWA(c.whatsapp))}</small></span>${ico('chev')}</div>`).join(''):'<p class="hint">No encontré a nadie con ese dato.</p>'}catch(e){$('fres').innerHTML=fidErr(e)}},250);
}
async function fidClient(id){
  try{
    const r=await post('/loy/lookup',{client:id}),c=r.card,pt=n=>n+' punto'+(n===1?'':'s');
    sheet(`<h2>${esc(r.client.name)}</h2><p class="sub">${esc(displayWA(r.client.whatsapp))}</p>
    <div class="group pad" style="text-align:center"><div style="font-size:42px;font-weight:700;line-height:1.1">${c.balance}</div><div class="hint">${c.balance===1?'punto disponible':'puntos disponibles'}</div><p class="hint">${pt(c.earned)} sumados${c.spent?' · '+pt(c.spent)+' canjeados':''}</p></div>
    ${c.tiers.map((t,i)=>`<div class="hrow" style="gap:8px"><span><b>${esc(t.name)}</b><small>${t.pts} puntos${t.pct?' · '+t.pct+'%':''}${t.ok?' · disponible':' · faltan '+t.left}</small></span>${t.ok?`<button class="btn primary" onclick="fidRedeem('${id}',${i})">Canjear</button>`:''}</div>`).join('')}
    ${c.recent.length?`<h3 style="margin:16px 0 4px">Últimos consumos</h3>${c.recent.map(x=>`<div class="hrow"><span>${esc(x.what)}<small>${dm(x.date)}</small></span><b>+${x.pts}</b></div>`).join('')}`:''}
    <p class="hint" style="margin-top:12px">${r.devices?'Tarjeta abierta en '+r.devices+' teléfono'+(r.devices===1?'':'s')+(r.push?' · con avisos activados':' · sin avisos'):'Todavía no abrió su tarjeta en el teléfono.'}</p>
    <button class="btn" style="width:100%;margin-top:8px" onclick="closeSheet()">Cerrar</button>`);
  }catch(e){alertD(e.message)}
}
const fidDisc=(price,pct)=>Math.round(price*(100-(pct||0))/100);
async function fidRedeem(id,i){
  const t=(await post('/loy/lookup',{client:id})).card.tiers[i];if(!t)return;
  let tr=[];try{tr=(await post('/loy/turnos',{client:id})).turnos||[]}catch(e){}
  if(tr.length)return fidRedeemPick(id,i,t,tr); // ya tiene turno hoy: se aplica a ese turno (no se carga otro)
  if(!await confirmD(`¿Canjear "${t.name}"? Se descuentan ${t.pts} puntos y se abre la carga del turno${t.pct?' con el '+t.pct+'% de descuento ya aplicado':''}.`,'Canjear'))return;
  fidRedeemGo(id,i,t,null);
}
function fidRedeemPick(id,i,t,tr){
  sheet(`<h2>Canjear "${esc(t.name)}"</h2><p class="sub">Este cliente <b>ya tiene turno hoy</b>. Elegí dónde aplicar el beneficio así no se carga dos veces. Se descuentan ${t.pts} puntos.</p>
  ${tr.map(a=>`<button class="btn primary" style="display:block;width:100%;text-align:left;margin-top:8px" onclick="fidRedeemGo('${id}',${i},null,'${a.id}')"><b>${esc(a.time)} · ${esc(a.service_name)}</b><br><small>${esc(a.staff_name)}${a.staff_name?' · ':''}${fmt(a.price)}${t.pct?' → '+fmt(fidDisc(a.price,t.pct)):''}</small></button>`).join('')}
  <button class="btn" style="display:block;width:100%;margin-top:8px" onclick="fidRedeemGo('${id}',${i},null,null)">Es otro turno: cargar uno nuevo</button>
  <button class="btn" style="display:block;width:100%;margin-top:8px" onclick="closeSheet()">Cancelar</button>`);
}
async function fidRedeemGo(id,i,t0,appt){
  try{
    const t=t0||(await post('/loy/lookup',{client:id})).card.tiers[i];
    const r=await post('/loy/redeem',{client:id,tier:i,appt:appt||undefined});
    closeSheet();
    if(appt){
      toast(r.applied?`Canjeado. Turno de las ${r.applied.time}: ${fmt(r.applied.from)} → ${fmt(r.applied.to)}`:'Canjeado, pero el turno ya no estaba pendiente: revisalo en Mi día.');
      setTimeout(()=>{location.href='/gestion/'},1400);return;
    }
    toast('Canjeado. Abriendo la carga del turno…');
    const q=new URLSearchParams({cliente:id,desc:String(t.pct||0),beneficio:t.name});
    setTimeout(()=>{location.href='/cargar/?'+q},700);
  }catch(e){closeSheet();alertD(e.message)}
}
function fidTpl(id){
  const t=FID.tpls.find(x=>x.id===id);if(!t)return;
  sheet(`<h2>${esc(t.name)}</h2><p class="sub">Editá el texto y guardalo, o enviálo a los clientes con avisos activos.</p>
  <div class="field"><label for="ftt">Título</label><input id="ftt" maxlength="60" value="${esc(t.title)}"></div>
  <div class="field"><label for="ftb">Mensaje</label><textarea id="ftb" rows="4" maxlength="180">${esc(t.body)}</textarea></div>
  <p class="err" id="fte"></p>
  <button class="btn" style="width:100%" onclick="fidTplSave('${id}')">Guardar cambios</button>
  <button class="btn primary" style="width:100%;margin-top:8px" onclick="fidSend('${id}')" ${FID.subs&&FID.pushReady?'':'disabled'}>Enviar a ${FID.subs} cliente${FID.subs===1?'':'s'}</button>`);
}
async function fidTplSave(id,quiet){
  try{await post('/loy/tpl',{id,title:$('ftt').value,body:$('ftb').value});const t=FID.tpls.find(x=>x.id===id);t.title=$('ftt').value.trim();t.body=$('ftb').value.trim();if(!quiet){toast('Guardado');closeSheet();$('app').innerHTML=vFid()}return true}
  catch(e){$('fte').textContent=e.message;return false}
}
async function fidSend(id){
  const title=$('ftt').value.trim(),body=$('ftb').value.trim();
  if(!await confirmD(`Se va a enviar "${title}" a ${FID.subs} cliente${FID.subs===1?'':'s'}. No se puede deshacer. ¿Enviar?`,'Enviar'))return;
  try{const r=await post('/loy/send',{tpl:id,title,body,confirm:true});closeSheet();FID=null;await fidLoad();toast(`Enviando a ${r.total} cliente${r.total===1?'':'s'}`)}
  catch(e){$('fte').textContent=e.message}
}

/* Venta de mostrador: cliente opcional para sumarle los puntos */
function fidPick(){return `<div class="field" id="fpk" style="display:none"><label for="fpq">Cliente (opcional, para sumarle puntos)</label><input id="fpq" placeholder="Nombre o WhatsApp" autocomplete="off" oninput="fidPickQ()"><div id="fpr"></div></div>`}
function fidPickInit(){window.FID_VC=null;api('/loy/status').then(s=>{if(s.on&&$('fpk'))$('fpk').style.display=''}).catch(()=>{})}
function fidPickQ(){
  window.FID_VC=null;clearTimeout(fidTm);const q=$('fpq').value.trim();
  if(q.length<3){$('fpr').innerHTML='';return}
  fidTm=setTimeout(async()=>{try{const r=await post('/client/find',{q});$('fpr').innerHTML=r.clients.map(c=>`<button class="btn" style="display:block;width:100%;text-align:left;margin-top:6px" data-id="${c.id}" data-n="${esc(c.name)}" onclick="fidPickSet(this)">${esc(c.name)} · ${esc(displayWA(c.whatsapp))}</button>`).join('')}catch(e){}},250);
}
function fidPickSet(b){window.FID_VC=b.dataset.id;$('fpq').value=b.dataset.n;$('fpr').innerHTML='<p class="hint">✓ La venta le suma puntos a este cliente.</p>'}
