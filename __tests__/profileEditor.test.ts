import {describe,it,expect} from 'vitest';
import {JSDOM} from 'jsdom';
import {readFileSync} from 'node:fs';
const js=readFileSync('public/profileEditor.js','utf8');
const initial={displayName:'Synthetic',phone:null,sex:null,birthDate:'1998-02-28',favoriteTeams:['Olimpia'],favoriteFoods:['pizza'],otherFood:null,orderSaved:true,favoriteFood:'pizza',musicGenres:['rock'],gameCategories:['trivia'],favoriteGames:'Quiz',revision:0};
const tick=()=>new Promise(r=>setTimeout(r,15));
async function boot(opts:{gate?:Promise<unknown>,status?:number,profile?:any,html?:string}={}){let lang='es';const langs:Function[]=[];const d=new JSDOM(opts.html||'<body><details open><summary>Mi perfil</summary><div id="host"></div></details></body>',{url:'http://local/profile.html',runScripts:'outside-only'});const w=d.window as any;const calls:any[]=[];const resets:Function[]=[];w.UrbanoI18n={getLang:()=>lang,onChange:(fn:Function)=>{langs.push(fn);return ()=>{};}};w.UrbanoAuth={profilePreferences:async(method:string,payload:any,id:string)=>{calls.push({method,payload,id});if(method==='GET')return opts.gate?await opts.gate:{ok:true,profile:opts.profile??initial};return opts.status?{ok:false,status:opts.status}:{ok:true,profile:{...payload,orderSaved:payload.orderConfirmed||(opts.profile??initial).orderSaved,revision:1}};},profilePhoto:async()=>({ok:false,status:404}),onIdentityReset:async(fn:Function)=>{resets.push(fn);return ()=>{};},onIdentityUnavailable:async()=>()=>{}};w.eval(js);w.UrbanoProfileEditor.mount(w.document.querySelector('#host'),{gamingMemberId:'synthetic-member'});await tick();const switchLang=(next:string)=>{lang=next;langs.forEach(fn=>fn());};return {d,w,calls,resets,switchLang};}
const tap=(w:any,name:string,...values:string[])=>values.forEach(value=>w.document.querySelector(`input[name=${name}][value=${value}]`).click());
const ranks=(w:any,name:string)=>Object.fromEntries([...w.document.querySelectorAll(`input[name=${name}]`)].filter((x:any)=>x.checked).map((x:any)=>[x.value,x.nextSibling.textContent]));
const orderCheck=(w:any)=>w.document.querySelector('.profile-order-check');
const savePreferences=async(p:any)=>{p.w.document.querySelector('form.profile-card-inside').dispatchEvent(new p.w.Event('submit',{cancelable:true}));await tick();return p.calls.at(-1).payload;};
describe('profile editor',()=>{
 it('leaves «Mis participaciones» as the page set it (open for #poker, closed otherwise) and describes all of the member\'s activity, not only Score',async()=>{
  const card=(open:boolean)=>'<body><details open><summary>Mi perfil</summary><div id="host"></div></details><details class="card"'+(open?' open':'')+'><summary>Mis participaciones</summary><div data-participations><h2>Mis participaciones</h2></div></details></body>';
  for(const open of [true,false]){const p=await boot({html:card(open)});const details=p.w.document.querySelector('[data-participations]').closest('details');expect(details.open,String(open)).toBe(open);const summary=details.querySelector('summary').textContent;expect(summary).toContain('Mis participaciones');expect(summary).toContain('Tu actividad en URBANO.');expect(summary).not.toContain('Score');}
 });
 it('keeps «Prefiero no contestar» when another detail is saved, and tells it apart from no answer',async()=>{
  const p=await boot({profile:{...initial,sex:'prefer_not_to_say'}});const doc=p.w.document;
  expect(doc.querySelector('#profile-edit-sex').value).toBe('prefer_not_to_say');
  doc.querySelector('#profile-edit-phone').value='+50499990000';doc.querySelector('form').dispatchEvent(new p.w.Event('submit',{cancelable:true}));await tick();
  expect(p.calls.at(-1).payload.sex).toBe('prefer_not_to_say');p.d.window.close();
  const unanswered=await boot();const select=unanswered.w.document.querySelector('#profile-edit-sex');
  expect(select.value).toBe('');expect(select.selectedOptions[0].textContent).toBe('Sin respuesta');
  expect(unanswered.w.document.querySelector('.profile-data').textContent).toContain('Sin respuesta');unanswered.d.window.close();
 });
 it('groups private account fields and optional preferences, separating photo from avatar',async()=>{const p=await boot();const doc=p.w.document;expect([...doc.querySelectorAll('summary strong')].map((x:any)=>x.textContent)).toEqual(['Mis preferencias','Configuración']);expect(doc.querySelector('.profile-account')).not.toBeNull();expect(doc.querySelector('#profile-edit-form').hidden).toBe(true);expect(doc.querySelector('details').open).toBe(true);expect(doc.querySelectorAll('details')[1].open).toBe(false);expect(doc.querySelector('#profile-edit-birthDate').value).toBe('1998-02-28');expect(doc.querySelector('#profile-edit-phone').type).toBe('tel');expect([...doc.querySelector('#profile-edit-sex').options].map((x:any)=>x.textContent)).toEqual(['Sin respuesta','Hombre','Mujer','Prefiero no contestar']);expect(doc.querySelector('#profile-edit-favoriteTeams').value).toBe('Olimpia');expect(doc.querySelector('a[href="/password.html"]').getAttribute('href')).toBe('/password.html');expect(doc.querySelector('#profile-photo-file').accept).not.toContain('svg');expect(doc.body.textContent).toContain('distinta del avatar');expect(doc.querySelector('[name=marketingConsent]')).toBeNull();p.d.window.close();});
 it('submits the same own-profile form from the preferences card, including clearing optional fields',async()=>{const p=await boot();p.w.document.querySelector('#profile-edit-birthDate').value='';p.w.document.querySelector('#profile-edit-phone').value='';p.w.document.querySelector('form').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));await tick();expect(p.calls[1]).toMatchObject({method:'PATCH',id:'synthetic-member',payload:{birthDate:'',phone:'',musicGenres:['rock'],gameCategories:['trivia'],revision:0}});expect(p.w.document.body.textContent).toContain('Cambios guardados');p.d.window.close();});
 it('clears drafts synchronously and ignores a previous identity reply',async()=>{let answer:any;const gate=new Promise(r=>answer=r);const p=await boot({gate});p.w.document.querySelector('#profile-edit-phone').value='private synthetic draft';p.resets[0]();expect(p.w.document.querySelector('#profile-edit-phone').value).toBe('');answer({ok:true,profile:initial});await tick();expect(p.w.document.querySelector('#profile-edit-birthDate').value).toBe('');expect(p.w.document.querySelector('button[type=submit]').disabled).toBe(true);p.d.window.close();});
 it('does not resend after an uncertain or conflicting save',async()=>{const p=await boot({status:409});const f=p.w.document.querySelector('form');f.dispatchEvent(new p.w.Event('submit',{cancelable:true}));await tick();expect(p.w.document.body.textContent).toContain('otra pestaña');expect(p.w.document.querySelector('button[type=submit]').disabled).toBe(true);expect(p.calls.filter(x=>x.method==='PATCH')).toHaveLength(1);p.d.window.close();});
 it('saving preferences does not submit an unsaved account edit',async()=>{const p=await boot();p.w.document.querySelector('#profile-edit-phone').value='+50499990000';p.w.document.querySelector('#profile-edit-favoriteGames').value='New game';p.w.document.querySelector('form.profile-card-inside').dispatchEvent(new p.w.Event('submit',{cancelable:true}));await tick();expect(p.calls[1].payload).toMatchObject({displayName:'Synthetic',phone:null,favoriteGames:'New game'});expect(p.w.document.querySelector('#profile-edit-phone').value).toBe('+50499990000');p.d.window.close();});
 it('saving account details preserves a preference draft without submitting it',async()=>{const p=await boot();p.w.document.querySelector('#profile-edit-favoriteGames').value='Unsaved preference';p.w.document.querySelector('#profile-edit-phone').value='+50499990000';p.w.document.querySelector('#profile-edit-form').dispatchEvent(new p.w.Event('submit',{cancelable:true}));await tick();expect(p.calls[1].payload).toMatchObject({displayName:'Synthetic',phone:'+50499990000',favoriteGames:'Quiz'});expect(p.w.document.querySelector('#profile-edit-favoriteGames').value).toBe('Unsaved preference');p.d.window.close();});
 it('numbers food, music and games in the saved order, the first one being the favourite',async()=>{
  const p=await boot({profile:{...initial,favoriteFoods:['grill','pizza'],musicGenres:['reggaeton','latin','salsa_bachata'],gameCategories:['party','trivia']}});
  expect(ranks(p.w,'foodChoice')).toEqual({grill:'1º',pizza:'2º'});
  expect(ranks(p.w,'musicGenres')).toEqual({reggaeton:'1º',latin:'2º',salsa_bachata:'3º'});
  expect(ranks(p.w,'gameCategories')).toEqual({party:'1º',trivia:'2º'});
  expect(p.w.document.body.textContent).not.toContain('Sin preferencia');
  expect(orderCheck(p.w).hidden).toBe(true);
  p.d.window.close();
 });
 it('sends each group in the order it was tapped, and closes the gap when one is removed',async()=>{
  const p=await boot({profile:{...initial,favoriteFoods:[],favoriteFood:null,musicGenres:[],gameCategories:[]}});
  tap(p.w,'foodChoice','grill','burgers','pizza');tap(p.w,'musicGenres','salsa_bachata','reggaeton','pop');tap(p.w,'gameCategories','cards','trivia');
  expect(ranks(p.w,'foodChoice')).toEqual({grill:'1º',burgers:'2º',pizza:'3º'});
  tap(p.w,'foodChoice','burgers');
  expect(ranks(p.w,'foodChoice')).toEqual({grill:'1º',pizza:'2º'});
  const sent=await savePreferences(p);
  expect(sent).toMatchObject({favoriteFoods:['grill','pizza'],otherFood:null,orderConfirmed:true,musicGenres:['salsa_bachata','reggaeton','pop'],gameCategories:['cards','trivia']});
  expect(sent).not.toHaveProperty('favoriteFood');
  expect(ranks(p.w,'musicGenres')).toEqual({salsa_bachata:'1º',reggaeton:'2º',pop:'3º'});
  p.d.window.close();
 });
 it('lets every option be picked, numbered to the last one, in both languages',async()=>{
  const p=await boot({profile:{...initial,favoriteFoods:[],favoriteFood:null,musicGenres:[],gameCategories:[]}});
  const all=(name:string)=>[...p.w.document.querySelectorAll(`input[name=${name}]`)].map((x:any)=>x.value);
  const music=all('musicGenres'),games=all('gameCategories'),foods=all('foodChoice');
  expect([music.length,games.length,foods.length]).toEqual([9,9,6]);
  tap(p.w,'musicGenres',...music);tap(p.w,'gameCategories',...games);tap(p.w,'foodChoice',...foods);
  expect(Object.values(ranks(p.w,'musicGenres'))).toEqual(['1º','2º','3º','4º','5º','6º','7º','8º','9º']);
  p.switchLang('en');
  expect(Object.values(ranks(p.w,'musicGenres'))).toEqual(['1st','2nd','3rd','4th','5th','6th','7th','8th','9th']);
  expect(await savePreferences(p)).toMatchObject({musicGenres:music,gameCategories:games,favoriteFoods:foods});
  expect(p.w.document.body.textContent).toContain('as many as you like');
  p.d.window.close();
 });
 it('keeps «Otra» in its place with the typed food, and drops the text when it is removed',async()=>{
  const p=await boot({profile:{...initial,favoriteFoods:['other'],otherFood:'Baleadas',favoriteFood:'Baleadas'}});
  const own=p.w.document.querySelector('#profile-edit-favoriteFood');
  expect(own.value).toBe('Baleadas');expect(own.parentNode.hidden).toBe(false);
  tap(p.w,'foodChoice','pizza');
  expect(await savePreferences(p)).toMatchObject({favoriteFoods:['other','pizza'],otherFood:'Baleadas'});
  tap(p.w,'foodChoice','other');
  expect(own.parentNode.hidden).toBe(true);
  expect(await savePreferences(p)).toMatchObject({favoriteFoods:['pizza'],otherFood:null});
  p.d.window.close();
 });
 it('keeps a typed «Otra» food even when it is also the name of a chip',async()=>{
  const p=await boot({profile:{...initial,favoriteFoods:['other'],otherFood:'Sushi',favoriteFood:'Sushi'}});
  expect(p.w.document.querySelector('#profile-edit-favoriteFood').value).toBe('Sushi');
  expect(await savePreferences(p)).toMatchObject({favoriteFoods:['other'],otherFood:'Sushi'});
  p.d.window.close();
 });
 it('asks to check an order the person never chose, until they save their preferences',async()=>{
  const p=await boot({profile:{...initial,musicGenres:['pop','rock'],orderSaved:false}});
  expect(orderCheck(p.w).hidden).toBe(false);expect(orderCheck(p.w).textContent).toContain('revisá el orden');
  p.w.document.querySelector('#profile-edit-form').dispatchEvent(new p.w.Event('submit',{cancelable:true}));await tick();
  expect(p.calls[1].payload.orderConfirmed).toBe(false);expect(orderCheck(p.w).hidden).toBe(false);
  expect((await savePreferences(p)).orderConfirmed).toBe(true);
  expect(orderCheck(p.w).hidden).toBe(true);
  p.d.window.close();
 });
 it('has nothing to check when no group has two picks',async()=>{
  const p=await boot({profile:{...initial,orderSaved:false}});
  expect(orderCheck(p.w).hidden).toBe(true);
  p.d.window.close();
 });
 it('sends the saved ranking, not the draft, when only the account is saved',async()=>{
  const p=await boot({profile:{...initial,favoriteFoods:['sushi','pizza'],favoriteFood:'sushi'}});
  tap(p.w,'foodChoice','grill');
  p.w.document.querySelector('#profile-edit-form').dispatchEvent(new p.w.Event('submit',{cancelable:true}));await tick();
  expect(p.calls[1].payload).toMatchObject({favoriteFoods:['sushi','pizza'],otherFood:null,orderConfirmed:false});
  expect(p.calls[1].payload).not.toHaveProperty('favoriteFood');
  expect(ranks(p.w,'foodChoice')).toEqual({sushi:'1º',pizza:'2º',grill:'3º'});
  p.d.window.close();
 });
 it('renumbers in English, and forgets the picks when the identity is reset',async()=>{
  const p=await boot({profile:{...initial,favoriteFoods:['pizza','sushi'],orderSaved:false}});
  p.switchLang('en');
  expect(ranks(p.w,'foodChoice')).toEqual({pizza:'1st',sushi:'2nd'});
  expect(orderCheck(p.w).textContent).toContain('check the order');
  p.resets[0]();
  expect(ranks(p.w,'foodChoice')).toEqual({});expect(orderCheck(p.w).hidden).toBe(true);
  p.d.window.close();
 });
});
// The username is changed in a step of its own, never with the rest of the form.
describe('changing the username',()=>{
 const soon=()=>new Date(Date.now()+20*24*60*60*1000).toISOString();
 const open={...initial,usernameChange:{availableAt:null,counts:true}};
 const q=(p:any,selector:string)=>p.w.document.querySelector(selector);
 const byText=(p:any,label:string)=>[...p.w.document.querySelectorAll('button')].find((b:any)=>b.textContent===label) as any;
 const start=async(opts:any={profile:open})=>{const p=await boot(opts);byText(p,'Editar perfil ↗').click();return p;};
 const patches=(p:any)=>p.calls.filter((c:any)=>c.method==='PATCH');
 const change=async(p:any,name:string)=>{byText(p,'Cambiar usuario').click();q(p,'#profile-new-username').value=name;byText(p,'Sí, cambiar usuario').click();await tick();};

 it('is not a field of the general form, which sends the name as it was',async()=>{const p=await start();
  expect(q(p,'#profile-edit-displayName')).toBeNull();expect(q(p,'#profile-edit-form').textContent).not.toContain('Nombre para mostrar');
  q(p,'#profile-edit-form').dispatchEvent(new p.w.Event('submit',{cancelable:true}));await tick();expect(patches(p)[0].payload.displayName).toBe('Synthetic');p.d.window.close();});
 it('shows only in the edit view, and asks for the new name only after its own button',async()=>{const p=await boot({profile:open});
  expect(q(p,'.profile-username').hidden).toBe(true);byText(p,'Editar perfil ↗').click();
  expect(q(p,'.profile-username').hidden).toBe(false);expect(q(p,'.profile-username-value').textContent).toBe('Synthetic');expect(q(p,'.profile-username-panel').hidden).toBe(true);
  byText(p,'Cambiar usuario').click();expect(q(p,'.profile-username-panel').hidden).toBe(false);expect(byText(p,'Cambiar usuario').hidden).toBe(true);
  q(p,'#profile-new-username').value='a.medias';q(p,'.profile-edit-footer .profile-quiet-button').click();expect(q(p,'.profile-username').hidden).toBe(true);expect(q(p,'.profile-username-panel').hidden).toBe(true);expect(q(p,'#profile-new-username').value).toBe('');p.d.window.close();});
 it('says what will happen before anything is saved',async()=>{const p=await start();byText(p,'Cambiar usuario').click();const warning=q(p,'.profile-username-warning').textContent;
  expect(warning).toContain('pueden seguir mostrando el anterior');expect(warning).toContain('los torneos a los que ya te inscribiste');expect(warning).toContain('«Synthetic» queda reservado 30 días');expect(warning).toContain('No vas a poder cambiarlo otra vez hasta el');expect(patches(p)).toHaveLength(0);p.d.window.close();});
 it('promises nothing about 30 days when the server says nothing, or when this change does not count',async()=>{
  for(const profile of [initial,{...initial,usernameChange:{availableAt:null,counts:false}}]){const p=await start({profile});byText(p,'Cambiar usuario').click();
   expect(q(p,'.profile-username-warning').textContent).toContain('pueden seguir mostrando el anterior');expect(q(p,'.profile-username-warning').textContent).not.toContain('30');p.d.window.close();}
 });
 it('offers no change before the date, and says which one',async()=>{const p=await start({profile:{...initial,usernameChange:{availableAt:soon(),counts:true}}});
  expect(byText(p,'Cambiar usuario').hidden).toBe(true);expect(q(p,'.profile-username-locked').hidden).toBe(false);expect(q(p,'.profile-username-locked').textContent).toContain('Podrás cambiarlo otra vez el ');p.d.window.close();});
 it('saves only the new name, leaving what is typed elsewhere unsaved and in place',async()=>{const p=await start();q(p,'#profile-edit-phone').value='+50499990000';await change(p,'  nuevo.nombre ');
  expect(patches(p)).toHaveLength(1);expect(patches(p)[0]).toMatchObject({id:'synthetic-member',payload:{displayName:'nuevo.nombre',phone:null,revision:0,orderConfirmed:false,musicGenres:['rock']}});
  expect(q(p,'#profile-edit-phone').value).toBe('+50499990000');expect(q(p,'.profile-identity h2').textContent).toBe('nuevo.nombre');expect(q(p,'.profile-username-value').textContent).toBe('nuevo.nombre');
  expect(q(p,'.profile-username-panel').hidden).toBe(true);expect(q(p,'.profile-username-status').textContent).toContain('Listo: tu usuario ahora es nuevo.nombre.');p.d.window.close();});
 it('sends nothing for an empty or unchanged name, nor on Enter',async()=>{const p=await start();byText(p,'Cambiar usuario').click();
  for(const value of ['','   ','Synthetic']){q(p,'#profile-new-username').value=value;byText(p,'Sí, cambiar usuario').click();await tick();}
  expect(q(p,'#profile-new-username').closest('form')).toBeNull();q(p,'#profile-new-username').dispatchEvent(new p.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await tick();
  expect(patches(p)).toHaveLength(0);p.d.window.close();});
 it('closes without saving on Cancelar, and forgets what was typed',async()=>{const p=await start();byText(p,'Cambiar usuario').click();q(p,'#profile-new-username').value='otro';
  q(p,'.profile-username-panel .profile-quiet-button').click();expect(q(p,'.profile-username-panel').hidden).toBe(true);expect(q(p,'#profile-new-username').value).toBe('');expect(byText(p,'Cambiar usuario').hidden).toBe(false);expect(patches(p)).toHaveLength(0);p.d.window.close();});
 it('keeps the step open for another try when the name is taken',async()=>{const p=await start();p.w.UrbanoAuth.profilePreferences=async(method:string,payload:any)=>{p.calls.push({method,payload});return {ok:false,status:409,code:'DISPLAY_NAME_TAKEN'};};
  await change(p,'ocupado');expect(q(p,'.profile-username-status').textContent).toContain('Ese nombre de usuario ya está en uso');expect(q(p,'.profile-username-status').textContent).not.toContain('otra pestaña');expect(q(p,'.profile-username-panel').hidden).toBe(false);
  byText(p,'Sí, cambiar usuario').click();await tick();expect(patches(p)).toHaveLength(2);
  q(p,'.profile-username-panel .profile-quiet-button').click();expect(q(p,'.profile-username-status').textContent).toBe('');p.d.window.close();});
 it('says it is too soon when the database says so, and offers to reload',async()=>{const p=await start();p.w.UrbanoAuth.profilePreferences=async(method:string,payload:any)=>{p.calls.push({method,payload});return {ok:false,status:409,code:'DISPLAY_NAME_TOO_SOON'};};
  await change(p,'otro.mas');expect(q(p,'.profile-username-status').textContent).toContain('Todavía no podés cambiarlo');expect(q(p,'.profile-username-panel').hidden).toBe(true);expect(byText(p,'Recargar perfil')).toBeTruthy();p.d.window.close();});
 it('does not resend after a change it could not confirm',async()=>{const p=await start({profile:open,status:409});await change(p,'otro.mas');
  expect(q(p,'.profile-username-status').textContent).toContain('otra pestaña');expect(byText(p,'Sí, cambiar usuario').disabled).toBe(true);byText(p,'Sí, cambiar usuario').click();await tick();expect(patches(p)).toHaveLength(1);p.d.window.close();});
 it('clears the name and what was typed when the person changes',async()=>{const p=await start();byText(p,'Cambiar usuario').click();q(p,'#profile-new-username').value='secreto';p.resets[0]();
  expect(q(p,'#profile-new-username').value).toBe('');expect(q(p,'.profile-username-value').textContent).toBe('');expect(q(p,'.profile-username-warning').textContent).toBe('');p.d.window.close();});
 it('keeps a typed username when the rest of the account is saved, and says it has not changed',async()=>{const p=await start();byText(p,'Cambiar usuario').click();q(p,'#profile-new-username').value='carlos';
  q(p,'#profile-edit-form').dispatchEvent(new p.w.Event('submit',{cancelable:true}));await tick();
  expect(patches(p)[0].payload.displayName).toBe('Synthetic');expect(q(p,'#profile-new-username').value).toBe('carlos');expect(q(p,'.profile-username-panel').hidden).toBe(false);expect(q(p,'#profile-edit-form').hidden).toBe(false);
  expect(q(p,'.profile-username-status').textContent).toContain('todavía no ha cambiado');byText(p,'Sí, cambiar usuario').click();await tick();expect(patches(p)[1].payload.displayName).toBe('carlos');p.d.window.close();});
 it('closes the edit view after saving the account when no other username was typed',async()=>{
  for(const value of ['','Synthetic']){const p=await start();byText(p,'Cambiar usuario').click();q(p,'#profile-new-username').value=value;q(p,'#profile-edit-form').dispatchEvent(new p.w.Event('submit',{cancelable:true}));await tick();
   expect(q(p,'#profile-edit-form').hidden).toBe(true);expect(q(p,'.profile-username').hidden).toBe(true);p.d.window.close();}
 });
 it('keeps saying that a change could not be confirmed, with its reload button, after either Cancelar',async()=>{
  for(const selector of ['.profile-username-panel .profile-quiet-button','.profile-edit-footer .profile-quiet-button']){const p=await start({profile:open,status:409});await change(p,'otro.mas');q(p,selector).click();
   const status=q(p,'.profile-username-status');expect(status.textContent).toContain('otra pestaña');expect(byText(p,'Recargar perfil')).toBeTruthy();expect(status.closest('[hidden]')).toBeNull();p.d.window.close();}
 });
 it('keeps the new name in the header when the language changes after a rename',async()=>{const p=await start();const link=p.w.document.createElement('a');link.id='account-link';p.w.document.body.appendChild(link);p.w.UrbanoI18n.t=(_key:string,values:any)=>'Hola, '+values.name;
  await change(p,'carlos.hn');expect(link.textContent).toBe('Hola, carlos.hn');link.textContent='Hi, Synthetic';p.switchLang('en');expect(link.textContent).toBe('Hola, carlos.hn');p.d.window.close();});
 it('says that changing only capitals costs nothing, instead of promising a reservation',async()=>{const p=await start();byText(p,'Cambiar usuario').click();const input=q(p,'#profile-new-username'),warning=q(p,'.profile-username-warning');
  const write=(value:string)=>{input.value=value;input.dispatchEvent(new p.w.Event('input'));};
  write('synthetic');expect(warning.textContent).toContain('Solo cambian las mayúsculas');expect(warning.textContent).not.toContain('30');
  write('synthetic2');expect(warning.textContent).toContain('«Synthetic» queda reservado 30 días');expect(warning.textContent).not.toContain('mayúsculas');p.d.window.close();});
 it('asks to check the phone and the rest, not a name that is no longer in the form',async()=>{const p=await start({profile:open,status:400});q(p,'#profile-edit-form').dispatchEvent(new p.w.Event('submit',{cancelable:true}));await tick();
  const said=q(p,'.profile-account-status:not(.profile-username-status)').textContent;expect(said).toContain('teléfono internacional');expect(said).not.toContain('nombre');p.d.window.close();});
 it('does not rewrite the warning while what it says is the same',async()=>{const p=await start();byText(p,'Cambiar usuario').click();const input=q(p,'#profile-new-username'),warning=q(p,'.profile-username-warning'),first=warning.firstChild,name=q(p,'.profile-username-value').firstChild;
  for(const value of ['c','ca','car']){input.value=value;input.dispatchEvent(new p.w.Event('input'));}
  expect(warning.firstChild).toBe(first);expect(q(p,'.profile-username-value').firstChild).toBe(name);p.d.window.close();});
 it('drops an earlier message on either Cancelar even after another save could not be confirmed',async()=>{for(const selector of ['.profile-username-panel .profile-quiet-button','.profile-edit-footer .profile-quiet-button']){const p=await start();byText(p,'Cambiar usuario').click();q(p,'#profile-new-username').value='carlos';
  q(p,'#profile-edit-form').dispatchEvent(new p.w.Event('submit',{cancelable:true}));await tick();expect(q(p,'.profile-username-status').textContent).toContain('todavía no ha cambiado');
  p.w.UrbanoAuth.profilePreferences=async()=>({ok:false,status:503});await savePreferences(p);
  q(p,selector).click();expect(q(p,'.profile-username-status').textContent).toBe('');p.d.window.close();}});
 it('says it in English too, after the language changes',async()=>{const p=await start();byText(p,'Cambiar usuario').click();p.switchLang('en');
  expect(q(p,'.profile-username-warning').textContent).toContain('stays reserved for 30 days');expect(byText(p,'Yes, change username')).toBeTruthy();expect(q(p,'.profile-username .profile-data-label').textContent).toBe('Username');p.d.window.close();});
});
