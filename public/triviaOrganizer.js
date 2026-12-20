/* Account-owned requests; only the server may approve an organizer. No email, grant or role is accepted from the browser. */
(() => {
  const content = document.getElementById('content');
  const el = (tag, text) => { const n = document.createElement(tag); if (text) n.textContent = text; return n; };
  let generation = 0;
  async function call(path, body) {
    const token = await UrbanoAuth.getAccessToken();
    return fetch(path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token || ''}` }, ...(body ? { body: JSON.stringify(body) } : {}), cache: 'no-store' });
  }
  async function refresh() {
    const turn = ++generation;
    content.replaceChildren(); document.getElementById('requests').replaceChildren(); document.getElementById('review').hidden = true;
    const state = await UrbanoAuth.getState();
    if (turn !== generation) return;
    if (state.status !== 'authenticated') { content.append(el('p', 'Iniciá sesión o creá tu cuenta para solicitar acceso.')); return; }
    const response = await call('/api/gaming/trivia/organizer');
    if (turn !== generation) return;
    if (!response.ok) { content.append(el('p', 'No pudimos consultar el acceso. Intentá nuevamente.')); return; }
    const status = await response.json();
    if (turn !== generation) return;
    if (status.authorized) { const link = el('a', 'Abrir una sala de Trivia'); link.href='/host.html?experience=trivia'; content.append(link); }
    else if (status.requestState) content.append(el('p', ({PENDING:'Tu solicitud está pendiente de revisión.',REJECTED:'Tu solicitud no fue aprobada. Contactá a URBANO para consultar.',REVOKED:'Tu autorización fue revocada.'})[status.requestState] || 'Tu solicitud fue revisada.'));
    else {
      const form=el('form'), label=el('label','Nombre del local o evento'), input=el('input'); input.required=true;input.maxLength=160;input.name='venueName';label.append(input);
      const button=el('button','Enviar solicitud'), result=el('p');form.append(label,button,result);content.append(form);
      form.addEventListener('submit',async e=>{e.preventDefault();button.disabled=true;try{const r=await call('/api/gaming/trivia/organizer',{venueName:input.value});if(turn!==generation)return;if(r.ok)await refresh();else result.textContent='No se pudo confirmar el envío. Consultá el estado antes de repetir.';}catch(_){if(turn===generation)result.textContent='No se pudo confirmar el envío. Consultá el estado antes de repetir.';}finally{button.disabled=false;}});
    }
    const verification=el('a','Verificar mi correo');verification.href='/verificar-correo.html';content.append(el('p','Organizar requiere autorización y correo verificado. Participar no exige verificar el correo.'),verification);
    // The review route itself decides whether the current account has governance authority.
    const access=await call('/api/gaming/trivia/organizer/review');
    if(turn!==generation)return;
    if(access.ok)document.getElementById('review').hidden=false;
  }
  document.getElementById('load-review').onclick=async()=>{
    const turn=generation, list=document.getElementById('requests');list.replaceChildren();
    const response=await call('/api/gaming/trivia/organizer/review');if(turn!==generation)return;
    if(!response.ok){list.textContent='No tenés acceso a estas solicitudes.';return;}
    for(const r of (await response.json()).requests){
      const section=el('section');section.append(el('h3',r.venue_name),el('p',r.state),el('p',r.applicant_name || 'Cuenta sin perfil'),el('p',r.applicant_email || 'Correo no disponible'),el('p',r.applicant_email_verified ? 'Correo verificado' : 'Correo pendiente de verificación'));
      for(const [decision,label] of (r.state==='PENDING'?[['APPROVE','Autorizar organizador'],['REJECT','Rechazar']]:r.state==='APPROVED'?[['REVOKE','Revocar autorización']]:[])){
        const button=el('button',label);section.append(button);button.onclick=async()=>{if(!confirm(`${label}: ${r.venue_name} — ${r.applicant_email || 'correo no disponible'}?`))return;button.disabled=true;try{const result=await call('/api/gaming/trivia/organizer/review',{requestId:r.request_id,decision});if(turn!==generation)return;section.append(el('p',result.ok?'Decisión registrada.':'No se pudo confirmar la decisión. Consultá el estado.'));}catch(_){if(turn===generation)section.append(el('p','No se pudo confirmar la decisión. Consultá el estado.'));}};
      }list.append(section);
    }
  };
  UrbanoAuth.attachSignInButton(document.getElementById('signin'),document.getElementById('signin-status'));
  UrbanoAuth.onIdentityReset(()=>{generation++;content.replaceChildren();document.getElementById('review').hidden=true;document.getElementById('requests').replaceChildren();});
  UrbanoAuth.onIdentityChange(refresh);refresh().catch(()=>{content.textContent='No pudimos consultar tu cuenta.';});
})();
