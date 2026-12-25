import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { JSDOM } from './helpers/authBrowser';

const source = readFileSync('public/urbanoAuth.js', 'utf8');
const language = readFileSync('public/urbanoI18n.js', 'utf8');
const close: Array<() => void> = [];
afterEach(() => close.splice(0).forEach(f => f()));
const tick = async () => { for (let i=0; i<20; i++) await new Promise(r => setTimeout(r, 0)); };
const PASSWORD = 'synthetic-password-12'; // 12+ characters: the minimum the panel enforces
const defer = () => { let resolve!: () => void; const promise = new Promise<void>(r => resolve = r); return { promise, resolve }; };
function harness(initial: string | null = null, member: string | null = null, override = source, url = 'https://gaming.example.test/', first: Record<string,unknown> = {}) {
  const dom = new JSDOM('<header><button id="enter">Enter</button><span id="status"></span></header>', { url, runScripts:'outside-only', pretendToBeVisual:true });
  close.push(() => dom.window.close());
  const w=dom.window as any;
  const session = (id:string) => ({access_token:`synthetic-${id}`,user:{id,email:`${id.toLowerCase()}@example.test`}});
  let current=initial ? session(initial):null;
  const members=new Map<string,string>(); if(initial && member) members.set(initial,member);
  const listeners:Array<(event:string,session:any)=>void>=[];
  const calls={post:[] as Array<{id:string,name:string}>,otp:0,verify:0,reads:0,signIn:[] as Array<{email:string,password:string}>,signUp:0,update:[] as Array<{id:string|null,password:string}>};
  // updateMode: ok | weak (refused as too weak) | session (401) | unavailable (503, nothing changed) | lostReply (the change LANDED but the answer
  // never came back) | otherUser (the service's answer names somebody else). memberGate holds back the GET of the member.
  const state={postMode:'ok',rejectStatus:400,readFail:false,readStatus:503,verifyGate:null as Promise<void>|null,signOutNoop:false,sendGate:null as Promise<void>|null,postGate:null as Promise<void>|null,sessionError:false,signOutError:false,passwordGate:null as Promise<void>|null,passwordRejected:false,updateMode:'ok',sameStatus:422,memberGate:null as Promise<void>|null};
  Object.assign(state,first);
  const passwords=new Map<string,string>(); // the password each account has NOW: the service refuses to "change" it to the same one
  const change=(id:string|null,event='SIGNED_IN')=>{current=id?session(id):null;listeners.forEach(f=>f(event,current));};
  w.supabase={createClient:(_url:string,_key:string,options:any)=>((state as any).options??=options,{auth:{
    onAuthStateChange:(f:any)=>{listeners.push(f);return{data:{subscription:{unsubscribe(){}}}};},
    getSession:async()=>({data:{session:current},error:state.sessionError?{status:503}:null}),
    signInWithOtp:async()=>{calls.otp++;if(state.sendGate)await state.sendGate;return{data:{},error:null};},
    verifyOtp:async({email}:any)=>{calls.verify++;const id=email[0].toUpperCase();change(id);const verified=current;if(state.verifyGate)await state.verifyGate;return{data:{session:verified},error:null};},
    // Log in is by email and password. Like verifyOtp, the account is the first letter of the address (a@ -> A).
    signInWithPassword:async({email,password}:any)=>{calls.signIn.push({email,password});if(state.passwordGate)await state.passwordGate;if(state.passwordRejected||password!==PASSWORD)return{data:{},error:{status:400,message:'invalid login credentials'}};change(email[0].toUpperCase());return{data:{session:current},error:null};},
    // The password of a person who has just verified a code is set on that verified session (registration). Like the pinned SDK, a
    // successful update announces USER_UPDATED to the page's own subscribers BEFORE it resolves, and the service answers an
    // unchanged password with 422 same_password.
    updateUser:async({password}:any)=>{
      const id=current?current.user.id:null;calls.update.push({id,password});
      const refuse=(status:number,code?:string)=>({data:{},error:{status,code,message:'PRIVATE PROVIDER DETAIL'}});
      const mode=state.updateMode;
      if(mode==='weak')return refuse(422,'weak_password');
      if(mode==='session')return refuse(401,'session_not_found');
      if(mode==='unavailable')return refuse(503);
      if(id&&passwords.get(id)===password)return refuse(state.sameStatus,'same_password');
      if(id)passwords.set(id,password); // from here on the account HAS this password
      if(mode==='lostReply')return refuse(503);
      listeners.forEach(f=>f('USER_UPDATED',current));
      if(mode==='otherUser')return{data:{user:{id:'someone-else'}},error:null};
      return{data:{user:current?current.user:null},error:null};
    },
    signUp:async()=>{calls.signUp++;throw Error('Forbidden signUp');},
    signOut:async()=>{if((state as any).signOutErrorGone){change(null,'SIGNED_OUT');return{error:{status:503}};}if(state.signOutError)return{error:{status:503}};if(state.signOutNoop)return{error:null};change(null,'SIGNED_OUT');return{error:null};},
  }})};
  w.fetch=async(url:string,init:any={})=>{
    if(url==='/api/gaming/config'&&(state as any).configFail){(state as any).configFail=false;return{ok:false,json:async()=>({})};}
    if(url==='/api/gaming/config')return{ok:true,json:async()=>({supabaseUrl:'http://127.0.0.1:1',supabaseAnonKey:'synthetic-anon'})};
    if(url==='/api/gaming/auth-methods')return{ok:true,json:async()=>({email:true,phone:false})};
    if(url!=='/api/gaming/member')throw Error('Unexpected network');
    const id=init.headers.Authorization.replace('Bearer synthetic-','');
    if(init.method==='POST'){
      const name=JSON.parse(init.body).displayName;calls.post.push({id,name});
      if(state.postGate)await state.postGate;
      if(state.postMode==='offline')throw TypeError('synthetic lost response');
      if(state.postMode==='lost'){members.set(id,name);throw TypeError('synthetic lost response');}
      if(state.postMode==='html')return{ok:false,status:500,json:async()=>{throw SyntaxError('synthetic HTML');}};
      if(state.postMode==='rejected')return{ok:false,status:state.rejectStatus,json:async()=>({error:'PRIVATE SERVER DETAIL'})};
      if(state.postMode==='malformed')return{ok:true,status:200,json:async()=>({})};
      members.set(id,name);return{ok:true,status:201,json:async()=>({gamingMember:{gamingMemberId:`gm-${id}`,displayName:name}})};
    }
    calls.reads++;
    if(state.memberGate)await state.memberGate;
    return{ok:!state.readFail,status:state.readFail?state.readStatus:200,json:async()=>({gamingMember:members.has(id)?{gamingMemberId:`gm-${id}`,displayName:members.get(id)}:null})};
  };
  w.eval(language);w.UrbanoI18n.setLang('en');w.eval(override+'\nwindow.testAuth=UrbanoAuth;window.fallbackForTest=IDENTITY_FALLBACK_ES;');
  const api=w.testAuth,doc=w.document;
  api.attachSignInButton(doc.getElementById('enter'),doc.getElementById('status'));
  const q=(s:string)=>doc.querySelector(s) as any;
  const click=async(s:string)=>{expect(q(s),s).not.toBeNull();q(s).click();await tick();};
  const type=(s:string,value:string)=>{q(s).value=value;q(s).dispatchEvent(new w.Event('input',{bubbles:true}));};
  // The window opens on the Log in form (there is no screen that asks which of the two first); «Create account» is the link under it.
  const openRegister=async()=>{await click('#enter');expect(q('[data-password]'),'the window opens on Log in').not.toBeNull();await click('[data-switch-mode]');expect(q('[data-send]'),'the Create account screen').not.toBeNull();};
  // Create account: email -> verification code sent. (A code only ever verifies an address: it is not how a person logs in.)
  const begin=async(id='a')=>{await tick();await openRegister();type('[data-contact]',`${id}@example.test`);await click('[data-send]');};
  // Log in: the password screen is the first screen, with no code anywhere in the journey.
  const openLogin=async(id='a')=>{await tick();await click('#enter');type('[data-contact]',`${id}@example.test`);};
  const logIn=async(id='a',password=PASSWORD)=>{await openLogin(id);type('[data-password]',password);await click('[data-password-submit]');};
  // A new person's name step also asks for the password they will log in with.
  const fillPassword=(password=PASSWORD,again=password)=>{type('[data-new-password]',password);type('[data-new-password-confirm]',again);};
  const nameStep=async()=>{await begin();type('[data-code]','123456');await click('[data-verify]');expect(q('[data-display-name]')).not.toBeNull();};
  // A session that changes without any event (the page was not told), as another tab can do.
  const changeSilently=(id:string)=>{current=session(id);};
  // The SDK repeats events for the SAME person (a tab coming back to the front, a token refresh, an update of the user).
  const emitSame=async(event='SIGNED_IN')=>{listeners.forEach(f=>f(event,current));await tick();};
  const panel=()=>doc.querySelector('[data-urbano-signin-panel]') as any;
  const backdrop=()=>doc.querySelector('[data-urbano-signin-backdrop]') as any;
  // For what only a real timer can change (the resend countdown): wait for it, never longer than the deadline.
  const until=async(predicate:()=>boolean,label:string)=>{const deadline=Date.now()+4000;while(!predicate()){if(Date.now()>deadline)throw Error('timed out waiting for '+label);await new Promise(r=>setTimeout(r,10));}};
  return{w,doc,api,q,click,type,change,changeSilently,emitSame,panel,backdrop,until,state,calls,members,passwords,openRegister,begin,openLogin,logIn,fillPassword,nameStep};
}

describe('Identity reconciliation: account ownership and uncertain writes (synthetic)',()=>{
  const identityText=(full:any)=>Object.fromEntries(Object.entries(full.dictionary().es).filter(([k])=>/^(identityRepair|passwordEntry|passwordRecovery|verifiedCode|signup)\./.test(k)));
  it('the module\'s own Spanish fallback for the Identity text is exactly the dictionary text, so an old page and a new page say the same',async()=>{
    const h=harness();await tick();
    expect(h.w.fallbackForTest).toEqual(identityText(h.w.UrbanoI18n));
  });
  it('additive Identity text remains Spanish with an old page fallback: the log-in screen is in Spanish without the page\'s dictionary having those keys',async()=>{
    const h=harness();await tick();const full=h.w.UrbanoI18n;const expected=identityText(full);
    h.w.UrbanoI18n={...full,getLang:()=> 'es',has:(k:string)=>!(k in expected)&&full.has(k)};
    await h.click('#enter');
    // Log in opens on the password screen straight away; these two labels are Identity text served by the module's fallback.
    expect(h.q('[data-password]').getAttribute('aria-label')).toBe('Contraseña');
    expect(h.q('a[href="/password.html"]').textContent).toBe('Establecer o recuperar mi contraseña');
    expect(h.q('[data-send]')).toBeNull();
  });
  it('on an old page without the Identity keys a refused password is still said in Spanish, in the new words: it does not send the person to a code that the log-in screen no longer has',async()=>{
    const h=harness();await tick();const full=h.w.UrbanoI18n;const expected=identityText(full);
    h.w.UrbanoI18n={...full,getLang:()=> 'es',has:(k:string)=>!(k in expected)&&full.has(k)};
    h.state.passwordRejected=true;await h.logIn('a','a-wrong-password-1');
    const said=h.q('[data-msg]').textContent;
    expect(said).toBe(expected['passwordEntry.invalid']); // the fallback and the dictionary agree
    expect(said).toBe('No pudimos iniciar sesión. Revisá el correo y la contraseña. Si todavía no tenés una contraseña, usá «Establecer o recuperar mi contraseña».');
    expect(said).not.toMatch(/c[óo]digo/i);
  });
  it('on an old page without the Identity keys an ended verification is also said in Spanish (it used to fall back to English)',async()=>{
    const h=harness();await tick();const full=h.w.UrbanoI18n;const expected=identityText(full);
    h.w.UrbanoI18n={...full,getLang:()=> 'es',has:(k:string)=>!(k in expected)&&full.has(k)};
    await h.nameStep();h.type('[data-display-name]','Name from A');h.fillPassword();h.state.updateMode='session';await h.click('[data-continue]');
    expect(h.q('[data-msg]').textContent).toBe(expected['passwordEntry.verificationEnded']);
    expect(h.q('[data-msg]').textContent).toBe('La verificación terminó. Volvé y pedí un código nuevo.');
  });
  it('rejects a stale form owner before POST, even without a session-change event',async()=>{
    const h=harness('B');await tick();
    const r=await h.api.completeProfile('Name from A','A');
    expect(r).toMatchObject({status:'error',kind:'identity_changed'});expect(h.calls.post).toEqual([]);
  });
  it('discards a typed name and a typed password on A-incomplete to B-incomplete and never sends either as B',async()=>{
    const h=harness();await h.nameStep();h.type('[data-display-name]','Name from A');h.fillPassword('password-1-typed-for-A');
    const stale=h.q('[data-continue]');h.change('B');stale.click();await tick();
    expect(h.calls.post).toEqual([]);expect(h.calls.update).toEqual([]);
    expect(h.doc.body.textContent).not.toContain('Name from A');
    await h.click('#enter');expect(h.q('[data-display-name]').value).toBe('');
    expect(h.q('[data-new-password]').value).toBe('');expect(h.q('[data-new-password-confirm]').value).toBe('');
    h.type('[data-display-name]','Name from B');h.fillPassword('password-1-typed-for-B');await h.click('[data-continue]');
    expect(h.calls.update).toEqual([{id:'B',password:'password-1-typed-for-B'}]);
    expect(h.calls.post).toEqual([{id:'B',name:'Name from B'}]);
  });
  it.each(['offline','html','malformed','lost'])('unconfirmed %s never sticks busy or resends a write',async(mode)=>{
    const h=harness();await h.nameStep();h.state.postMode=mode;h.type('[data-display-name]','Synthetic A');h.fillPassword();await h.click('[data-continue]');
    expect(h.q('[data-check-profile]')).not.toBeNull();expect(h.calls.post).toHaveLength(1);expect(h.calls.update).toHaveLength(1);
    await h.click('#enter');await h.click('#enter');expect(h.q('[data-continue]')).toBeNull();expect(h.q('[data-check-profile]')).not.toBeNull();
    h.state.postMode='ok';await h.click('[data-check-profile]');
    expect(h.calls.post).toHaveLength(1);expect(h.calls.update).toHaveLength(1); // the unconfirmed save is checked, never sent again, and neither is the password
    if(mode==='lost'){expect(h.doc.querySelector('[data-urbano-signin-panel]').style.display).toBe('none');expect(h.doc.body.textContent).toContain('Synthetic A');}
    else {
      // Nothing was saved: the form returns with the name, and only the person's own press writes again.
      expect(h.q('[data-check-profile]')).toBeNull();expect(h.q('[data-display-name]').value).toBe('Synthetic A');
      await h.click('[data-continue]');expect(h.calls.post).toHaveLength(2);expect(h.calls.update).toHaveLength(1);
    }
  });
  it.each([400,422])('a definite refusal (%i) of the member write after the password was set: the form is redrawn WITHOUT the password fields, keeps the typed name, shows no provider text, and correcting the name is all that is left',async(status)=>{
    const h=harness();await h.nameStep();h.state.postMode='rejected';h.state.rejectStatus=status;h.type('[data-display-name]','Bad');h.fillPassword();await h.click('[data-continue]');
    expect(h.calls.update).toEqual([{id:'A',password:PASSWORD}]);expect(h.calls.post).toEqual([{id:'A',name:'Bad'}]);
    expect(h.q('[data-new-password]')).toBeNull();expect(h.q('[data-new-password-confirm]')).toBeNull(); // the password is done with: nothing asks for it
    expect(h.q('[data-display-name]').value).toBe('Bad'); // what was typed is kept
    expect(h.q('[data-continue]').disabled).toBe(false);expect(h.panel().style.display).toBe('block');expect(h.doc.body.textContent).not.toContain('PRIVATE SERVER DETAIL');
    h.state.postMode='ok';h.type('[data-display-name]','Corrected');await h.click('[data-continue]'); // no password typed: it is not asked for
    expect(h.doc.body.textContent).not.toContain('at least 10 characters');
    expect(h.calls.post).toEqual([{id:'A',name:'Bad'},{id:'A',name:'Corrected'}]);
    expect(h.calls.update).toHaveLength(1); // and the password is never sent a second time
    expect(h.panel().style.display).toBe('none');expect(h.doc.getElementById('enter').textContent).toBe('Hi, Corrected');
  });
  it('while the name is being saved, the form redrawn after the password was set is still busy: Continue is off and nothing is sent twice',async()=>{
    const h=harness();await h.nameStep();const gate=defer();h.state.postGate=gate.promise;
    h.type('[data-display-name]','Name from A');h.fillPassword();h.q('[data-continue]').click();await tick();
    expect(h.calls.update).toHaveLength(1);expect(h.calls.post).toHaveLength(1); // the password is set and the name is on its way
    expect(h.q('[data-new-password]')).toBeNull();expect(h.q('[data-display-name]').value).toBe('Name from A');
    expect(h.q('[data-continue]').disabled).toBe(true); // the new form is the one that is busy
    h.q('[data-continue]').click();h.q('[data-display-name]').dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await tick();
    expect(h.calls.post).toHaveLength(1);expect(h.calls.update).toHaveLength(1);
    gate.resolve();await tick();
    expect(h.calls.post).toHaveLength(1);expect(h.panel().style.display).toBe('none');expect(h.doc.getElementById('enter').textContent).toBe('Hi, Name from A');
  });
  it('the SDK repeating an event for the SAME person while the name step is up does not rebuild it: what was typed stays and Continue still finishes the account',async()=>{
    const h=harness();await h.nameStep();h.type('[data-display-name]','Name from A');h.fillPassword();
    await h.emitSame('USER_UPDATED');await h.emitSame('SIGNED_IN');await h.emitSame('TOKEN_REFRESHED');
    expect(h.q('[data-display-name]').value).toBe('Name from A');expect(h.q('[data-new-password]').value).toBe(PASSWORD);expect(h.panel().style.display).toBe('block');
    expect(h.doc.getElementById('enter').textContent).toBe('Log in / Create account'); // the header is the panel's to settle: it was not rebuilt as «Finish creating your account» under the person
    await h.click('[data-continue]');
    expect(h.calls.update).toEqual([{id:'A',password:PASSWORD}]);expect(h.calls.post).toEqual([{id:'A',name:'Name from A'}]);
    expect(h.panel().style.display).toBe('none');expect(h.doc.getElementById('enter').textContent).toBe('Hi, Name from A');
  });
  it('the same holds after a password log-in that lands on the name step: the same person\'s repeated events do not rebuild it',async()=>{
    const h=harness();await h.logIn('a'); // A has no member
    h.type('[data-display-name]','Name from A');
    await h.emitSame('SIGNED_IN');await h.emitSame('TOKEN_REFRESHED');
    expect(h.q('[data-display-name]').value).toBe('Name from A');expect(h.panel().style.display).toBe('block');
    await h.click('[data-continue]');
    expect(h.calls.post).toEqual([{id:'A',name:'Name from A'}]);expect(h.calls.update).toEqual([]);
    expect(h.panel().style.display).toBe('none');expect(h.doc.getElementById('enter').textContent).toBe('Hi, Name from A');
  });
  it.each(['unavailable','lostReply','otherUser'])('an unconfirmed password write (%s) is a plain "try again": the form stays as typed, no profile is written, and pressing Continue again finishes the account',async(mode)=>{
    const h=harness();await h.nameStep();h.type('[data-display-name]','Name from A');h.fillPassword();
    h.state.updateMode=mode;await h.click('[data-continue]');
    expect(h.q('[data-msg]').textContent).toBe('Something went wrong. Please try again.');
    expect(h.doc.body.textContent).not.toMatch(/do not send it again/i);expect(h.doc.body.textContent).not.toContain('PRIVATE PROVIDER DETAIL');
    expect(h.calls.post).toEqual([]); // no profile before the password is settled
    expect(h.q('[data-display-name]').value).toBe('Name from A');expect(h.q('[data-new-password]').value).toBe(PASSWORD);expect(h.q('[data-continue]').disabled).toBe(false);
    h.state.updateMode=mode==='unavailable'?'ok':'lostReply'; // for the others the first write did land: the service now says "same password"
    await h.click('[data-continue]');
    expect(h.calls.update).toEqual([{id:'A',password:PASSWORD},{id:'A',password:PASSWORD}]);
    expect(h.calls.post).toEqual([{id:'A',name:'Name from A'}]);
    expect(h.panel().style.display).toBe('none');expect(h.doc.getElementById('enter').textContent).toBe('Hi, Name from A');
  });
  it.each([400,422])('"same password" (%i) from the service means the account already has it: the password step is done and the name is saved',async(status)=>{
    const h=harness();await h.nameStep();h.passwords.set('A',PASSWORD);h.state.sameStatus=status;
    h.type('[data-display-name]','Name from A');h.fillPassword();await h.click('[data-continue]');
    expect(h.calls.update).toEqual([{id:'A',password:PASSWORD}]);expect(h.calls.post).toEqual([{id:'A',name:'Name from A'}]);
    expect(h.doc.body.textContent).not.toContain('at least 10 characters');expect(h.panel().style.display).toBe('none');
  });
  it('a refused session while setting the password says the verification ended; it is not a retry and no profile is written',async()=>{
    const h=harness();await h.nameStep();h.type('[data-display-name]','Name from A');h.fillPassword();h.state.updateMode='session';await h.click('[data-continue]');
    expect(h.q('[data-msg]').textContent).toBe('Your verification ended. Go back and request a new code.');
    expect(h.q('[data-msg]').textContent).not.toContain('Something went wrong');expect(h.calls.post).toEqual([]);expect(h.doc.body.textContent).not.toContain('PRIVATE PROVIDER DETAIL');
  });
  it('after a reload the page cannot know whether this person already has a password, so the name step asks again; typing the one they already have is accepted and the profile is written',async()=>{
    const h=harness('A',null);await tick();h.passwords.set('A',PASSWORD); // a session with no member: the page is fresh, it remembers nothing
    expect(h.doc.getElementById('enter').textContent).toBe('Finish creating your account');
    await h.click('#enter');
    expect(h.q('[data-new-password]')).not.toBeNull();expect(h.q('[data-new-password-confirm]')).not.toBeNull();
    h.type('[data-display-name]','Name from A');h.fillPassword();await h.click('[data-continue]');
    expect(h.calls.update).toEqual([{id:'A',password:PASSWORD}]);expect(h.calls.post).toEqual([{id:'A',name:'Name from A'}]);
    expect(h.doc.body.textContent).not.toContain('at least 10 characters');expect(h.panel().style.display).toBe('none');
  });
  it('a late write response for A does not paint B or release another form',async()=>{
    const h=harness();await h.nameStep();const gate=defer();h.state.postGate=gate.promise;h.type('[data-display-name]','Name from A');h.fillPassword();h.q('[data-continue]').click();await tick();
    h.change('B');await tick();gate.resolve();await tick();
    expect(h.calls.post).toEqual([{id:'A',name:'Name from A'}]);expect(h.doc.body.textContent).not.toContain('Name from A');
  });
  it.each([401,503])('profile HTTP %i offers retry and sign-out without asking to create a profile',async(status)=>{
    const h=harness('A','Already A');h.state.readFail=true;h.state.readStatus=status;await tick();
    expect(h.doc.getElementById('enter').textContent).toBe('Retry access check');expect(h.q('[data-urbano-signout]')).not.toBeNull();
    expect(h.doc.body.textContent).not.toContain('Finish creating');expect(h.calls.post).toEqual([]);
    h.state.readFail=false;await h.click('#enter');expect(h.doc.body.textContent).toContain('Already A');
  });
  it('profile failure can sign out; failure to sign out is not presented as success',async()=>{
    const h=harness('A','Already A');h.state.readFail=true;await tick();h.state.signOutError=true;await h.click('[data-urbano-signout]');
    expect(h.doc.getElementById('enter').textContent).toBe('Retry access check');h.state.signOutError=false;await h.click('[data-urbano-signout]');
    expect(h.doc.getElementById('enter').textContent).toBe('Log in / Create account');expect(h.calls.post).toEqual([]);
  });
  it('slow send of a verification code cannot reopen an obsolete code panel after another tab signs in (create account)',async()=>{
    const h=harness();await tick();await h.openRegister();h.type('[data-contact]','a@example.test');
    const gate=defer();h.state.sendGate=gate.promise;h.q('[data-send]').click();await tick();h.members.set('B','Synthetic B');h.change('B');await tick();gate.resolve();await tick();
    expect(h.doc.querySelector('[data-urbano-signin-panel]').style.display).toBe('none');expect(h.doc.querySelector('[data-urbano-signin-backdrop]').style.display).toBe('none');
    expect(h.doc.body.textContent).toContain('Synthetic B');expect(h.calls.otp).toBe(1);expect(h.q('[data-code]')).toBeNull();
    await h.click('[data-urbano-signout]');await h.openRegister();expect(h.q('[data-contact]').value).toBe('');
  });
  it('another tab signing in closes the log-in panel and leaves nothing typed in it: no field in the hidden panel, and not even the address when the window is opened again before B is resolved',async()=>{
    const h=harness();await h.openLogin('a');const typedPassword=h.q('[data-password]');h.type('[data-password]','password-1-typed-for-A');
    expect(typedPassword.value).toBe('password-1-typed-for-A');
    const resolving=defer();h.state.memberGate=resolving.promise; // B is signed in, but who B is has not been looked up yet
    h.members.set('B','Synthetic B');h.change('B');await tick();
    expect(h.panel().style.display).toBe('none');expect(h.backdrop().style.display).toBe('none');
    expect(Array.from(h.panel().querySelectorAll('input')).map((field:any)=>field.value)).toEqual([]); // right after the close the hidden panel holds no field, so no typed value
    expect(typedPassword.isConnected).toBe(false);expect(h.calls.signIn).toEqual([]);
    // The header still names nobody, so the window can be opened again in that moment: it starts empty (the address typed for A is gone too).
    await h.click('#enter');
    expect(h.q('[data-contact]').value).toBe('');expect(h.q('[data-password]').value).toBe('');
    resolving.resolve();await tick();
    expect(h.panel().style.display).toBe('none');expect(h.backdrop().style.display).toBe('none');
    expect(h.doc.body.textContent).toContain('Synthetic B');expect(h.doc.body.textContent).not.toContain('password-1-typed-for-A');
    await h.click('[data-urbano-signout]');await h.click('#enter');
    expect(h.q('[data-contact]').value).toBe('');expect(h.q('[data-password]').value).toBe('');
  });
  it.each(['Escape','a press outside','the header button','its close button','a press on the dimmed page'])('closing the window with %s leaves no typed password in it; the typed address is kept for the next time',async(how)=>{
    const h=harness();await h.openLogin('a');const typedPassword=h.q('[data-password]');h.type('[data-password]','password-1-typed-for-A');
    if(how==='Escape')h.doc.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    else if(how==='a press outside')h.doc.body.click();
    else if(how==='its close button')h.q('[data-close]').click();
    else if(how==='a press on the dimmed page')h.backdrop().click();
    else h.doc.getElementById('enter').click();
    await tick();
    expect(h.panel().style.display).toBe('none');expect(h.backdrop().style.display).toBe('none');
    expect(typedPassword.isConnected).toBe(true); // the same field, now in a hidden panel...
    expect(typedPassword.value).toBe(''); // ...and the secret is no longer in it
    expect(h.calls.signIn).toEqual([]);
    await h.click('#enter');expect(h.q('[data-contact]').value).toBe('a@example.test');expect(h.q('[data-password]').value).toBe('');
  });
  it('closing the window on the name step leaves neither typed password in it',async()=>{
    const h=harness();await h.nameStep();const first=h.q('[data-new-password]'),again=h.q('[data-new-password-confirm]');
    h.type('[data-display-name]','Name from A');h.fillPassword('password-1-typed-for-A');
    h.doc.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await tick();
    expect(h.panel().style.display).toBe('none');
    expect(first.isConnected&&again.isConnected).toBe(true);expect(first.value).toBe('');expect(again.value).toBe('');
    expect(h.calls.update).toEqual([]);expect(h.calls.post).toEqual([]);
  });
  it('slow verification cannot paint the first account after a different account takes over (create account)',async()=>{
    const h=harness();await h.begin();const gate=defer();h.state.verifyGate=gate.promise;
    h.type('[data-code]','123456');h.q('[data-verify]').click();await tick();h.members.set('B','Synthetic B');h.change('B');gate.resolve();await tick();
    expect(h.calls.verify).toBe(1);expect(h.doc.body.textContent).not.toContain('Synthetic A');expect(h.doc.body.textContent).toContain('Synthetic B');expect(h.calls.post).toEqual([]);
  });
  it('a link error no longer offers login after another tab signs in',async()=>{
    const h=harness(null,null,source,'https://gaming.example.test/#error=access_denied&error_code=otp_expired');await tick();
    expect(h.q('[data-link-error-retry]')).not.toBeNull();h.members.set('B','Synthetic B');h.change('B');await tick();
    const host=h.q('[data-link-error-retry]').closest('[data-urbano-link-error]')||h.doc.getElementById('status');expect(host.style.display).toBe('none');
  });
  it('a successful SDK response with a session still present is not announced as signed out',async()=>{
    const h=harness('A','Synthetic A');await tick();h.state.signOutNoop=true;
    expect(await h.api.signOut()).toMatchObject({status:'error'});expect((await h.api.getState()).authUserId).toBe('A');
  });
  it('welcome-back for A does not survive a change to B',async()=>{
    const h=harness();h.members.set('A','Synthetic A');await h.begin();h.type('[data-code]','123456');await h.click('[data-verify]');expect(h.doc.body.textContent).toContain('Synthetic A');
    h.members.set('B','Synthetic B');h.change('B');await tick();expect(h.doc.body.textContent).not.toContain('Synthetic A');expect(h.doc.body.textContent).toContain('Synthetic B');
  });
  it('a second activation of a double tap cannot request another code (create account)',async()=>{
    const h=harness();await h.begin();await h.click('[data-change]');
    h.q('[data-send]').dispatchEvent(new h.w.MouseEvent('click',{bubbles:true,detail:2}));await tick();expect(h.calls.otp).toBe(1);
  });
  it('a second activation of a double tap on "Create an account instead" cannot send a code from the next screen',async()=>{
    const h=harness();await h.openLogin('a');await h.click('[data-switch-mode]');
    expect(h.q('[data-send]')).not.toBeNull();expect(h.q('[data-contact]').value).toBe('a@example.test'); // the register screen, with the address kept
    h.q('[data-send]').dispatchEvent(new h.w.MouseEvent('click',{bubbles:true,detail:2}));await tick();
    expect(h.calls.otp).toBe(0);expect(h.calls.signIn).toEqual([]);expect(h.q('[data-code]')).toBeNull();
  });
});

describe('A late answer of a journey the person gave up changes nothing on screen (synthetic)',()=>{
  // The answers used here are REFUSALS (a wrong password): painting one on the wrong screen would be visible as an error message.
  const refusal=/Couldn't sign in|Check your email and password/;
  it('a wrong-password reply that arrives after the person left Log in and came back to it paints nothing on the first screen',async()=>{
    const h=harness();await h.openLogin('a');h.type('[data-password]','a-wrong-password-1');
    const gate=defer();h.state.passwordGate=gate.promise;h.q('[data-password-submit]').click();await tick();
    expect(h.calls.signIn).toHaveLength(1);
    await h.click('[data-switch-mode]');await h.click('[data-switch-mode]'); // «Create account», then «I already have an account»: the first screen again, as a new journey
    expect(h.q('[data-password]')).not.toBeNull();expect(h.q('[data-send]')).toBeNull();
    gate.resolve();await tick();
    expect(h.q('[data-password]').value).toBe('');expect(h.q('[data-password-submit]').disabled).toBe(false);expect(h.q('[data-send]')).toBeNull();
    expect(h.q('[data-msg]').textContent).toBe('');expect(h.panel().textContent).not.toMatch(refusal);
    expect(h.calls.otp).toBe(0);expect(h.calls.signUp).toBe(0);expect(h.doc.getElementById('enter').textContent).toBe('Log in / Create account');
  });
  it('a wrong-password reply that arrives after "Create an account instead" paints nothing on the new screen and does not free it to send twice',async()=>{
    const h=harness();await h.openLogin('a');h.type('[data-password]','a-wrong-password-1');
    const gate=defer();h.state.passwordGate=gate.promise;h.q('[data-password-submit]').click();await tick();
    await h.click('[data-switch-mode]');
    expect(h.q('[data-send]')).not.toBeNull();expect(h.q('[data-contact]').value).toBe('a@example.test');
    const sending=defer();h.state.sendGate=sending.promise;h.q('[data-send]').click();await tick(); // the NEW journey now has a request of its own in flight
    expect(h.calls.otp).toBe(1);expect(h.q('[data-send]').disabled).toBe(true);
    gate.resolve();await tick(); // the answer of the log-in the person gave up
    expect(h.panel().textContent).not.toMatch(refusal);
    expect(h.q('[data-send]').disabled).toBe(true); // it must not switch the new journey's buttons back on...
    h.q('[data-contact]').dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await tick();
    expect(h.calls.otp).toBe(1); // ...nor let Enter send a second code
    sending.resolve();await tick();
    expect(h.q('[data-code]')).not.toBeNull();expect(h.calls.otp).toBe(1);
  });
  it('asking for the other journey while a password request is pending abandons it: the new screen is free to send, and the late reply paints nothing on it',async()=>{
    const h=harness();await h.openLogin('a');h.type('[data-password]','a-wrong-password-1');
    const gate=defer();h.state.passwordGate=gate.promise;h.q('[data-password-submit]').click();await tick();
    h.api.openSignIn({mode:'register'});await tick();
    expect(h.q('[data-send]')).not.toBeNull();expect(h.q('[data-send]').disabled).toBe(false);expect(h.q('[data-password]')).toBeNull();
    await h.click('[data-send]'); // the abandoned request must not still hold the panel busy
    expect(h.calls.otp).toBe(1);expect(h.q('[data-code]')).not.toBeNull();
    gate.resolve();await tick();
    expect(h.q('[data-code]')).not.toBeNull();expect(h.panel().textContent).not.toMatch(refusal);expect(h.calls.otp).toBe(1);
  });
  it('the late answer of a code that was being sent for a journey given up does not switch the next journey\'s buttons back on',async()=>{
    const h=harness();await h.openLogin('a');await h.click('[data-switch-mode]'); // the register screen, address kept
    const sending=defer();h.state.sendGate=sending.promise;h.q('[data-send]').click();await tick();expect(h.calls.otp).toBe(1);
    await h.click('[data-switch-mode]');expect(h.q('[data-password]')).not.toBeNull(); // «I already have an account»: given up, the log-in is a new journey
    h.type('[data-contact]','a@example.test');h.type('[data-password]',PASSWORD);
    const signing=defer();h.state.passwordGate=signing.promise;h.q('[data-password-submit]').click();await tick();
    expect(h.calls.signIn).toHaveLength(1);expect(h.q('[data-password-submit]').disabled).toBe(true);
    sending.resolve();await tick(); // the answer of the code request that was given up
    expect(h.q('[data-password-submit]').disabled).toBe(true);
    h.q('[data-password]').dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await tick();
    expect(h.calls.signIn).toHaveLength(1); // Enter cannot send a second sign-in
    expect(h.q('[data-code]')).toBeNull();expect(h.q('[data-password]')).not.toBeNull(); // and it did not open a code screen over the log-in
    signing.resolve();await tick();
  });
  it('the late answer of a resend that was given up does not switch the next journey\'s buttons back on',async()=>{
    const h=harness();await h.begin();expect(h.calls.otp).toBe(1);
    const real=h.w.Date.now.bind(h.w.Date);h.w.Date.now=()=>real()+61_000; // the resend cooldown (60 s) is over
    await h.until(()=>!h.q('[data-resend]').disabled,'the resend button');
    const resending=defer();h.state.sendGate=resending.promise;h.q('[data-resend]').click();await tick();expect(h.calls.otp).toBe(2);
    await h.click('[data-change]'); // "use a different email": the resend is given up
    h.type('[data-contact]','a@example.test');
    const sending=defer();h.state.sendGate=sending.promise;h.q('[data-send]').click();await tick();expect(h.calls.otp).toBe(3);expect(h.q('[data-send]').disabled).toBe(true);
    resending.resolve();await tick(); // the answer of the resend that was given up
    expect(h.q('[data-send]').disabled).toBe(true);
    h.q('[data-contact]').dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await tick();
    expect(h.calls.otp).toBe(3);
    sending.resolve();await tick();expect(h.q('[data-code]')).not.toBeNull();expect(h.calls.otp).toBe(3);
  });
});

describe('Log in by password, and the password step of creating an account (synthetic)',()=>{
  it('log in by password signs in an existing account and never requests a code, creates an account or writes a profile',async()=>{
    const h=harness();h.members.set('A','Synthetic A');await h.logIn('a');
    expect(h.calls.signIn).toEqual([{email:'a@example.test',password:PASSWORD}]);
    expect(h.calls.otp).toBe(0);expect(h.calls.signUp).toBe(0);expect(h.calls.verify).toBe(0);expect(h.calls.post).toEqual([]);expect(h.calls.update).toEqual([]);
    expect(h.doc.querySelector('[data-urbano-signin-panel]').style.display).toBe('none'); // closes itself once the sign-in is approved
    expect(h.doc.querySelector('[data-urbano-signin-backdrop]').style.display).toBe('none');
    expect(h.doc.getElementById('enter').textContent).toBe('Hi, Synthetic A');
  });
  it('the log-in journey has no code step at all: not on its first screen, not after a wrong password',async()=>{
    const h=harness();h.state.passwordRejected=true;await h.openLogin('a');
    for(const gone of ['[data-send]','[data-code]','[data-verify]','[data-resend]','[data-choose-password]'])expect(h.q(gone),gone).toBeNull();
    h.type('[data-password]','a-wrong-password-1');await h.click('[data-password-submit]');
    for(const gone of ['[data-send]','[data-code]','[data-verify]','[data-resend]'])expect(h.q(gone),gone).toBeNull();
    expect(h.q('[data-password]')).not.toBeNull();expect(h.calls.otp).toBe(0);expect(h.calls.signUp).toBe(0);expect(h.calls.post).toEqual([]);
  });
  it('a wrong password keeps the panel open, clears the password, shows one plain message and signs nobody in',async()=>{
    const h=harness();h.members.set('A','Synthetic A');h.state.passwordRejected=true;await h.logIn('a');
    expect(h.calls.signIn).toHaveLength(1);
    expect(h.doc.querySelector('[data-urbano-signin-panel]').style.display).toBe('block');
    expect(h.q('[data-password]').value).toBe('');expect(h.q('[data-contact]').value).toBe('a@example.test'); // the address is kept, the secret is not
    expect(h.q('[data-msg]').textContent).toContain('Check your email and password');expect(h.q('[data-msg]').textContent).toContain('Set or recover my password');
    expect(h.q('[data-msg]').textContent).not.toMatch(/code/i);expect(h.doc.body.textContent).not.toContain('invalid login credentials');
    expect(h.doc.getElementById('enter').textContent).toBe('Log in / Create account');expect(h.calls.otp).toBe(0);
  });
  it('a double press of Log in (button, Enter, button again) sends one password request',async()=>{
    const h=harness();h.members.set('A','Synthetic A');await h.openLogin('a');h.type('[data-password]',PASSWORD);
    const gate=defer();h.state.passwordGate=gate.promise;
    h.q('[data-password-submit]').click();await tick();
    h.q('[data-password]').dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await tick();
    h.q('[data-password-submit]').click();await tick();
    expect(h.calls.signIn).toHaveLength(1);
    gate.resolve();await tick();expect(h.calls.signIn).toHaveLength(1);expect(h.doc.getElementById('enter').textContent).toBe('Hi, Synthetic A');
  });
  it('a person whose profile is not finished goes to a name-only step after a password sign-in: no password fields, and the name is the only write',async()=>{
    const h=harness();await h.logIn('a'); // A has no member
    expect(h.q('[data-display-name]')).not.toBeNull();expect(h.q('[data-new-password]')).toBeNull();expect(h.q('[data-new-password-confirm]')).toBeNull();
    expect(h.calls.post).toEqual([]);expect(h.calls.update).toEqual([]); // nothing is written until the person presses Continue
    h.type('[data-display-name]','Name from A');await h.click('[data-continue]');
    expect(h.calls.post).toEqual([{id:'A',name:'Name from A'}]);expect(h.calls.update).toEqual([]);expect(h.calls.signUp).toBe(0);expect(h.calls.otp).toBe(0);
  });
  it('creating an account: the name step also asks for a password, and nothing is written before Continue',async()=>{
    const h=harness();await h.nameStep();
    expect(h.q('[data-new-password]').type).toBe('password');expect(h.q('[data-new-password]').autocomplete).toBe('new-password');
    expect(h.q('[data-new-password-confirm]').type).toBe('password');
    expect(h.calls.update).toEqual([]);expect(h.calls.post).toEqual([]);expect(h.calls.signIn).toEqual([]);
    h.type('[data-display-name]','Name from A');h.fillPassword();await h.click('[data-continue]');
    expect(h.calls.update).toEqual([{id:'A',password:PASSWORD}]); // set on the verified session of that person
    expect(h.calls.post).toEqual([{id:'A',name:'Name from A'}]);
    expect(h.doc.querySelector('[data-urbano-signin-panel]').style.display).toBe('none');expect(h.doc.getElementById('enter').textContent).toBe('Hi, Name from A');
  });
  it('a short or a mismatched password is refused on this screen before anything is sent, and what was typed stays',async()=>{
    const h=harness();await h.nameStep();h.type('[data-display-name]','Name from A');
    h.fillPassword('short-1');await h.click('[data-continue]');
    expect(h.q('[data-msg]').textContent).toContain('at least 10 characters');
    h.fillPassword(PASSWORD,PASSWORD+'-different');await h.click('[data-continue]');
    expect(h.q('[data-msg]').textContent).toBe('Passwords do not match.');
    expect(h.calls.update).toEqual([]);expect(h.calls.post).toEqual([]);expect(h.q('[data-display-name]').value).toBe('Name from A');
  });
  it('a password the service refuses saves nothing: the name step stays, no provider text shows, and a corrected password then goes through',async()=>{
    const h=harness();await h.nameStep();h.type('[data-display-name]','Name from A');h.state.updateMode='weak';h.fillPassword();await h.click('[data-continue]');
    expect(h.calls.update).toHaveLength(1);expect(h.calls.post).toEqual([]);expect(h.q('[data-display-name]')).not.toBeNull();expect(h.q('[data-continue]').disabled).toBe(false);
    expect(h.doc.body.textContent).not.toContain('PRIVATE PROVIDER DETAIL');
    h.state.updateMode='ok';h.fillPassword('a-stronger-synthetic-password-1');await h.click('[data-continue]');
    expect(h.calls.update).toHaveLength(2);expect(h.calls.post).toEqual([{id:'A',name:'Name from A'}]);
  });
  it('the password is only ever set for the person who verified: a session that changed without any event sends neither the password nor the name',async()=>{
    const h=harness();await h.nameStep();h.type('[data-display-name]','Name from A');h.fillPassword();
    h.changeSilently('B');await h.click('[data-continue]');
    expect(h.calls.update).toEqual([]);expect(h.calls.post).toEqual([]);
    expect(h.doc.querySelector('[data-urbano-signin-panel]').style.display).toBe('none');
  });
  it('setPassword refuses a stale owner before sending anything, and a short password locally',async()=>{
    const h=harness('B');await tick();
    expect(await h.api.setPassword(PASSWORD,'A')).toMatchObject({status:'error',kind:'identity_changed'});expect(h.calls.update).toEqual([]);
    expect(await h.api.setPassword('too-short','B')).toMatchObject({status:'error',kind:'policy'});expect(h.calls.update).toEqual([]);
    expect(await h.api.setPassword(PASSWORD,'B')).toEqual({status:'updated'});expect(h.calls.update).toEqual([{id:'B',password:PASSWORD}]);
  });
  it('setPassword is safe to repeat: an unconfirmed outcome is a "retry" (never "do not send it again"), and once it has landed the same password is simply done',async()=>{
    const h=harness('B');await tick();
    for(const mode of ['unavailable','otherUser']){
      h.state.updateMode=mode;
      const refused=await h.api.setPassword(PASSWORD,'B');
      expect(refused).toMatchObject({status:'error',kind:'retry',messageKey:'auth.err.unknown',message:'Something went wrong. Please try again.'});
      expect(JSON.stringify(refused)).not.toMatch(/do not send it again|PRIVATE PROVIDER/i);
    }
    h.state.updateMode='ok';expect(await h.api.setPassword(PASSWORD,'B')).toEqual({status:'updated'});
    expect(await h.api.setPassword(PASSWORD,'B')).toEqual({status:'updated'}); // the account already has it: the service says "same password", and that is success
    expect(h.calls.update).toHaveLength(4);
  });
  it('setPassword keeps its other kinds: an ended session is "verification", a refused password is "policy"',async()=>{
    const h=harness('B');await tick();
    h.state.updateMode='session';expect(await h.api.setPassword(PASSWORD,'B')).toMatchObject({status:'error',kind:'verification',messageKey:'passwordEntry.verificationEnded'});
    h.state.updateMode='weak';expect(await h.api.setPassword(PASSWORD,'B')).toMatchObject({status:'error',kind:'policy',messageKey:'passwordEntry.policy'});
    expect(h.calls.update).toHaveLength(2);
  });
});

describe('Negative controls: surgical mutations in memory only',()=>{
  it('removing the expected-owner guard exposes the wrong-account POST',async()=>{
    const guard='if (expectedAuthUserId !== undefined && userId !== expectedAuthUserId) return identityChangedResult();';
    expect(source.split(guard)).toHaveLength(2);
    const h=harness('B',null,source.replace(guard,''));await tick();
    await h.api.completeProfile('Name from A','A');expect(h.calls.post).toEqual([{id:'B',name:'Name from A'}]);
  });
  it('removing the in-flight guard of the log-in submit lets Enter send a second password request',async()=>{
    const guard='const submit = async () => {\n      if (busy) return;\n      const myFlow = flowId;';
    expect(source.split(guard)).toHaveLength(2);
    const h=harness(null,null,source.replace(guard,'const submit = async () => {\n      const myFlow = flowId;'));h.members.set('A','Synthetic A');await h.openLogin('a');h.type('[data-password]',PASSWORD);
    const gate=defer();h.state.passwordGate=gate.promise;h.q('[data-password-submit]').click();await tick();
    h.q('[data-password]').dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await tick();
    gate.resolve();await tick(); // the browser lock only queues the second request behind the first; it does not drop it
    expect(h.calls.signIn).toHaveLength(2);
  });
  it('removing the owner from the password step lets a session that changed silently receive the password',async()=>{
    const call='auth.setPassword(password, owner)';
    expect(source.split(call)).toHaveLength(2);
    const h=harness(null,null,source.replace(call,'auth.setPassword(password)'));await h.nameStep();h.type('[data-display-name]','Name from A');h.fillPassword();
    h.changeSilently('B');await h.click('[data-continue]');
    expect(h.calls.update).toEqual([{id:'B',password:PASSWORD}]);
  });
  it('removing the uncertain-write guard permits an unwanted second POST',async()=>{
    const guard='if (uncertainProfileWrites.has(userId)) return profileWriteFailure("uncertain");';
    expect(source.split(guard)).toHaveLength(2);
    const h=harness('A',null,source.replace(guard,''));await tick();h.state.postMode='lost';
    await h.api.completeProfile('Name A','A');h.state.postMode='ok';await h.api.completeProfile('Name A','A');
    expect(h.calls.post).toHaveLength(2);
  });
});

describe('Identity reconciliation: review findings (synthetic)',()=>{
  const listen=async(h:any,name:'onIdentityChange'|'onIdentityUnavailable')=>{const seen:any[]=[];await h.api[name]((state:any)=>seen.push(state??'unavailable'));return seen;};
  it('a profile read that fails after a code: pages hear it is unavailable, and the retry tells them who is here',async()=>{
    const h=harness();await h.begin();const changes=await listen(h,'onIdentityChange');const lost=await listen(h,'onIdentityUnavailable');
    h.members.set('A','Name A');h.state.readFail=true;h.type('[data-code]','123456');await h.click('[data-verify]');
    expect(lost.length).toBeGreaterThan(0);expect(changes).toEqual([]);
    h.state.readFail=false;await h.click('[data-retry-code-profile]');
    expect(changes.at(-1)).toMatchObject({status:'authenticated',displayName:'Name A'});
  });
  it('a signed-in person whose profile cannot be read gets no log-in form: check again, or leave',async()=>{
    const h=harness('A','Name A',source,undefined,{readFail:true});await tick();
    h.api.openSignIn();await tick(); // the way a page's own "Entrar" opens the window
    expect(h.q('[data-password]')).toBeNull();expect(h.q('[data-retry-access]')).not.toBeNull();expect(h.q('[data-access-signout]')).not.toBeNull();
    h.state.readFail=false;await h.click('[data-retry-access]');
    expect(h.doc.getElementById('enter').textContent).toBe('Hi, Name A');expect(h.panel().style.display).toBe('none');
    expect(h.doc.getElementById('status').style.display).toBe('none'); // the warning does not stay after recovery
  });
  it('the retry screen of a session that ended is left behind, and the header hears the next sign-in',async()=>{
    const h=harness();await h.begin();h.members.set('B','Name B');h.state.readFail=true;h.type('[data-code]','123456');await h.click('[data-verify]');
    expect(h.q('[data-retry-code-profile]')).not.toBeNull();
    h.change(null,'SIGNED_OUT');await tick();h.state.readFail=false;h.change('B');await tick();
    expect(h.doc.getElementById('enter').textContent).toBe('Hi, Name B');
  });
  it('a sign-out answered with an error after the session is gone is a sign-out',async()=>{
    const h=harness('A','Name A');await tick();(h.state as any).signOutErrorGone=true;
    expect(await h.api.signOut()).toEqual({status:'unauthenticated'});
  });
  it('a recovery link says what it was, with the way to ask for a code',async()=>{
    const h=harness();await tick();
    (h.state as any).options.auth.detectSessionInUrl(new h.w.URL('https://gaming.example.test/'),{type:'recovery',access_token:'synthetic'});
    expect(h.doc.getElementById('status').style.display).toBe('block');
    expect(h.q('[data-link-recovery]').getAttribute('href')).toBe('/password.html');
    expect(h.q('[data-link-error-retry]')).toBeNull();
  });
  it('a password Auth keeps refusing leaves a way out: sign out and verify the address again',async()=>{
    const h=harness();await h.nameStep();h.state.updateMode='session';h.type('[data-display-name]','Name A');h.fillPassword();await h.click('[data-continue]');
    await h.click('[data-restart]');
    expect(h.q('[data-send]')).not.toBeNull();expect(h.q('[data-contact]').value).toBe('a@example.test');
    expect((await h.api.getState()).status).toBe('unauthenticated');expect(h.calls.post).toEqual([]);
  });
  it('setting a password waits for the interactive lock and writes nothing if the session changed meanwhile',async()=>{
    const h=harness('A','Name A');await tick();
    const queue=new Map<string,Promise<unknown>>();
    Object.defineProperty(h.w.navigator,'locks',{configurable:true,value:{request:(name:string,options:any,action?:any)=>{
      const run=action??options;const next=(queue.get(name)??Promise.resolve()).then(()=>run({name}));queue.set(name,next.catch(()=>{}));return next;}}});
    const gate=defer();h.w.navigator.locks.request('urbano.gaming.auth.interactive.v1',()=>gate.promise);
    const write=h.api.setPassword(PASSWORD,'A');await tick();
    expect(h.calls.update).toEqual([]);
    h.changeSilently('B');gate.resolve();
    expect(await write).toMatchObject({kind:'identity_changed'});expect(h.calls.update).toEqual([]);
  });
  it('a first load that fails does not lose a page\'s subscription',async()=>{
    const h=harness(null,null,source,undefined,{configFail:true});const seen:any[]=[];
    await h.api.onIdentityChange((state:any)=>seen.push(state)).catch(()=>{});await tick();
    await h.api.getAccessToken();h.members.set('A','Name A');h.change('A');await tick();
    expect(seen.at(-1)).toMatchObject({status:'authenticated',displayName:'Name A'});
  });
});

// The pinned UMD itself, not a fake implementation of its callback/history behavior.
describe('Pinned browser SDK with simulated transport',()=>{
  it.each([{type:'magiclink',mutation:false},{type:'recovery',mutation:false},{type:'magiclink',mutation:true}])('SDK callback $type, early-sanitization negative control $mutation',async({type,mutation})=>{
    const token='synthetic-access',refresh='synthetic-refresh';
    const dom=new JSDOM('<header><button id="enter">Enter</button><span id="status"></span></header>',{url:`https://gaming.example.test/?tab=1#access_token=${token}&refresh_token=${refresh}&expires_in=3600&token_type=bearer&type=${type}`,runScripts:'outside-only'});
    close.push(()=>dom.window.close());const w=dom.window as any;
    Object.assign(w,{fetch:async()=>{throw Error('Unexpected network');},Headers,Request,Response,TextEncoder,TextDecoder,AbortController});
    // Prevent refresh timers; production setting remains unchanged.
    w.eval(readFileSync('node_modules/@supabase/supabase-js/dist/umd/supabase.js','utf8'));
    const sdk=w.supabase;let active:any;let authHits=0;
    const existing={access_token:'synthetic-existing',refresh_token:'synthetic-existing-refresh',expires_at:Math.floor(Date.now()/1000)+3600,token_type:'bearer',user:{id:'22222222-2222-4222-8222-222222222222',email:'b@example.test'}};
    if(type==='recovery')w.localStorage.setItem('sb-127-auth-token',JSON.stringify(existing));
    const user={id:'11111111-1111-4111-8111-111111111111',email:'a@example.test',aud:'authenticated',created_at:'2026-01-01T00:00:00Z',app_metadata:{},user_metadata:{}};
    w.supabase={createClient:(url:string,key:string,options:any)=>{
      active=sdk.createClient(url,key,{...options,auth:{...options.auth,autoRefreshToken:false},global:{fetch:async(url:string)=>{expect(String(url)).toContain('/auth/v1/user');authHits++;return new Response(JSON.stringify(user),{status:200,headers:{'Content-Type':'application/json'}});}}});return active;
    }};
    w.fetch=async(url:string)=>{
      if(url==='/api/gaming/config')return{ok:true,json:async()=>({supabaseUrl:'http://127.0.0.1:54321',supabaseAnonKey:'synthetic-anon'})};
      if(url==='/api/gaming/auth-methods')return{ok:true,json:async()=>({email:true,phone:false})};
      if(url==='/api/gaming/member')return{ok:true,json:async()=>({gamingMember:{gamingMemberId:'gm-A',displayName:'Synthetic A'}})};
      throw Error('Unexpected application request');
    };
    const early='stripAddressParams(AUTH_RETURN_PARAMS, AUTH_ERROR_PARAMS);\n                if (params.type';
    if(mutation)expect(source.split(early)).toHaveLength(2);
    const tested=mutation?source.replace(early,'/* early cleanup removed */\n                if (params.type'):source;
    w.eval(tested+'\nwindow.testAuth=UrbanoAuth;');
    const result=await w.testAuth.getState();await tick();
    expect(w.location.href).not.toContain(token);expect(w.location.href).not.toContain(refresh);expect(w.location.search).toBe('?tab=1');
    if(type==='magiclink'){expect(result.status).toBe('authenticated');expect(authHits).toBe(1);}
    else {expect(result).toMatchObject({status:'authenticated',authUserId:existing.user.id});expect(authHits).toBe(0);expect(JSON.parse(w.localStorage.getItem('sb-127-auth-token')).user.id).toBe(existing.user.id);}
    // The SDK's hash-clear may create an entry; neither it nor the preceding entry can contain credentials.
    w.history.back();await tick();
    expect(w.location.href.includes(token)).toBe(mutation);expect(w.location.href.includes(refresh)).toBe(mutation);
    await active.auth.stopAutoRefresh();
  });
});
