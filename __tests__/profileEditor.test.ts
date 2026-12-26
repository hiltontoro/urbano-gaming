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
 it('says a username is taken and leaves the form open for another one',async()=>{const p=await boot();p.w.UrbanoAuth.profilePreferences=async(method:string,payload:any)=>{p.calls.push({method,payload});return {ok:false,status:409,code:'DISPLAY_NAME_TAKEN'};};const f=p.w.document.querySelector('#profile-edit-form');f.dispatchEvent(new p.w.Event('submit',{cancelable:true}));await tick();expect(p.w.document.body.textContent).toContain('Ese nombre de usuario ya está en uso');expect(p.w.document.body.textContent).not.toContain('otra pestaña');expect(p.w.document.querySelector('button[type=submit]').disabled).toBe(false);f.dispatchEvent(new p.w.Event('submit',{cancelable:true}));await tick();expect(p.calls.filter((x:any)=>x.method==='PATCH')).toHaveLength(2);p.d.window.close();});
 it('saving preferences does not submit an unsaved account edit',async()=>{const p=await boot();p.w.document.querySelector('#profile-edit-displayName').value='Unsaved name';p.w.document.querySelector('#profile-edit-favoriteGames').value='New game';p.w.document.querySelector('form.profile-card-inside').dispatchEvent(new p.w.Event('submit',{cancelable:true}));await tick();expect(p.calls[1].payload).toMatchObject({displayName:'Synthetic',favoriteGames:'New game'});expect(p.w.document.querySelector('#profile-edit-displayName').value).toBe('Unsaved name');p.d.window.close();});
 it('saving account details preserves a preference draft without submitting it',async()=>{const p=await boot();p.w.document.querySelector('#profile-edit-favoriteGames').value='Unsaved preference';p.w.document.querySelector('#profile-edit-displayName').value='New name';p.w.document.querySelector('#profile-edit-form').dispatchEvent(new p.w.Event('submit',{cancelable:true}));await tick();expect(p.calls[1].payload).toMatchObject({displayName:'New name',favoriteGames:'Quiz'});expect(p.w.document.querySelector('#profile-edit-favoriteGames').value).toBe('Unsaved preference');expect(p.w.document.querySelector('.profile-identity h2').textContent).toBe('New name');p.d.window.close();});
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
