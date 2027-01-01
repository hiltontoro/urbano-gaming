(() => {
  const container=document.getElementById('verification'), result=document.getElementById('result'), enter=document.getElementById('signin');let generation=0;
  // Each string carries both languages with it, so a change of language rewrites it where it is and keeps what was typed.
  const english=()=>!!(window.UrbanoI18n&&window.UrbanoI18n.getLang&&window.UrbanoI18n.getLang()==='en');
  const paint=node=>{node.textContent=english()?node.dataset.en:node.dataset.es;};
  const write=(node,es,en)=>{node.dataset.es=es;node.dataset.en=en;paint(node);return node;};
  const clear=node=>{delete node.dataset.es;delete node.dataset.en;node.textContent='';};
  const repaint=()=>{document.querySelectorAll('[data-en]').forEach(paint);document.title=english()?'Verify email — URBANO Gaming':'Verificar correo — URBANO Gaming';};
  document.querySelectorAll('[data-en]').forEach(node=>{node.dataset.es=node.textContent;});
  repaint();if(window.UrbanoI18n&&window.UrbanoI18n.onChange)window.UrbanoI18n.onChange(repaint);

  async function refresh(){const turn=++generation;container.replaceChildren();enter.hidden=true;write(result,'Consultando tu cuenta…','Checking your account…');const profile=await UrbanoAuth.getProfile();if(turn!==generation)return;
    if(profile.status!=='authenticated'&&profile.status!=='profile_incomplete'){enter.hidden=false;write(result,'Iniciá sesión con la cuenta que querés verificar.','Log in with the account you want to verify.');return;}
    if(profile.emailVerified===true){write(result,'Tu correo está verificado.','Your email is verified.');return;}
    clear(result);
    const address=document.createElement('p');address.textContent=profile.email;
    const send=write(document.createElement('button'),'Enviar código','Send code');send.type='button';send.className='btn-primary';const form=document.createElement('form');form.hidden=true;
    const label=document.createElement('label');const code=document.createElement('input');code.inputMode='numeric';code.autocomplete='one-time-code';code.required=true;label.append(write(document.createElement('span'),'Código recibido','Code received'),code);
    const verify=write(document.createElement('button'),'Verificar correo','Verify email');verify.className='btn-primary';form.append(label,verify);container.append(address,send,form);
    send.onclick=async()=>{send.disabled=true;try{const r=await UrbanoAuth.requestCode({channel:'email',identifier:profile.email,mode:'login'});if(turn!==generation)return;form.hidden=r.status!=='sent';if(r.status==='sent')write(result,'Solicitud aceptada. Revisá tu correo.','Request accepted. Check your email.');else write(result,'No pudimos solicitar el código.','We could not request the code.');}finally{send.disabled=false;}};
    form.onsubmit=async e=>{e.preventDefault();verify.disabled=true;try{const r=await UrbanoAuth.verifyCode({channel:'email',identifier:profile.email,code:code.value.trim()});if(turn!==generation)return;if(r.status==='authenticated'||r.status==='profile_incomplete')write(result,'Código verificado. Consultá nuevamente el estado de tu cuenta.','Code verified. Check the status of your account again.');else write(result,'No pudimos verificar el código.','We could not verify the code.');if(r.status==='authenticated')await refresh();}finally{code.value='';verify.disabled=false;}};
  }
  const failed=()=>{write(result,'No pudimos consultar tu cuenta.','We could not check your account.');};
  // The header holds the account (a link to the profile once someone is signed in); the button of the page only opens the same window,
  // and is shown only while nobody is signed in.
  const headerButton=document.getElementById('btn-signin');
  if(headerButton)UrbanoAuth.attachSignInButton(headerButton,document.getElementById('signin-status'),{accountLink:document.getElementById('account-link')});
  enter.addEventListener('click',()=>{UrbanoAuth.openSignIn();});
  UrbanoAuth.onIdentityReset(()=>{generation++;container.replaceChildren();enter.hidden=false;write(result,'Iniciá sesión con tu cuenta.','Log in with your account.');});UrbanoAuth.onIdentityChange(()=>refresh().catch(failed));window.addEventListener('urbano:email-verified',()=>refresh().catch(()=>{}));refresh().catch(failed);
})();
