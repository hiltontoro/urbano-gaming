(() => {
  const container=document.getElementById('verification'), result=document.getElementById('result');let generation=0;
  async function refresh(){const turn=++generation;container.replaceChildren();result.textContent='';const profile=await UrbanoAuth.getProfile();if(turn!==generation)return;
    if(profile.status!=='authenticated'&&profile.status!=='profile_incomplete'){result.textContent='Iniciá sesión con la cuenta que querés verificar.';return;}
    if(profile.emailVerified===true){result.textContent='Tu correo está verificado.';return;}
    const address=document.createElement('p');address.textContent=profile.email;
    const send=document.createElement('button');send.textContent='Enviar código';const form=document.createElement('form');form.hidden=true;
    const label=document.createElement('label');label.textContent='Código recibido';const code=document.createElement('input');code.inputMode='numeric';code.autocomplete='one-time-code';code.required=true;label.append(code);
    const verify=document.createElement('button');verify.textContent='Verificar correo';form.append(label,verify);container.append(address,send,form);
    send.onclick=async()=>{send.disabled=true;try{const r=await UrbanoAuth.requestCode({channel:'email',identifier:profile.email,mode:'login'});if(turn!==generation)return;form.hidden=r.status!=='sent';result.textContent=r.status==='sent'?'Solicitud aceptada. Revisá tu correo.':'No pudimos solicitar el código.';}finally{send.disabled=false;}};
    form.onsubmit=async e=>{e.preventDefault();verify.disabled=true;try{const r=await UrbanoAuth.verifyCode({channel:'email',identifier:profile.email,code:code.value.trim()});if(turn!==generation)return;result.textContent=r.status==='authenticated'||r.status==='profile_incomplete'?'Código verificado. Consultá nuevamente el estado de tu cuenta.':'No pudimos verificar el código.';if(r.status==='authenticated')await refresh();}finally{code.value='';verify.disabled=false;}};
  }
  UrbanoAuth.attachSignInButton(document.getElementById('signin'),document.getElementById('signin-status'));
  UrbanoAuth.onIdentityReset(()=>{generation++;container.replaceChildren();result.textContent='Iniciá sesión con tu cuenta.';});UrbanoAuth.onIdentityChange(refresh);window.addEventListener('urbano:email-verified',()=>refresh().catch(()=>{}));refresh().catch(()=>{result.textContent='No pudimos consultar tu cuenta.';});
})();
