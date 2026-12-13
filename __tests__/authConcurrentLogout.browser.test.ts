/** Local-only Chromium integration: real Web Locks, BroadcastChannel, two tabs, pinned UMD. No provider or real account. */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const APP='urbano.gaming.auth.interactive.v1', SDK='urbano.gaming.auth.sdk.v1';
const CHROME=process.env.IDENTITY_CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const source=readFileSync('public/urbanoAuth.js','utf8'), umd=readFileSync('node_modules/@supabase/supabase-js/dist/umd/supabase.js');
const pause=(ms=15)=>new Promise(r=>setTimeout(r,ms));
async function until(test:()=>boolean|Promise<boolean>,ms=8000){const end=Date.now()+ms;while(Date.now()<end){if(await test())return;await pause();}throw Error('Local browser condition timed out');}
class CDP {
  socket:any;targetId='';seq=0;pending=new Map<number,{resolve:(x:any)=>void,reject:(x:any)=>void}>();
  async open(url:string){this.socket=new (globalThis as any).WebSocket(url);await new Promise<void>((resolve,reject)=>{this.socket.onopen=()=>resolve();this.socket.onerror=()=>reject(Error('Local CDP failed'));});this.socket.onmessage=(e:any)=>{const m=JSON.parse(e.data);if(m.method==='Network.requestWillBeSent'){const url=m.params.request.url;if(!url.startsWith('http://127.0.0.1:'+port+'/')&&!url.startsWith('data:')&&!url.startsWith('about:'))external.push(new URL(url).origin);}if(m.id){const p=this.pending.get(m.id);this.pending.delete(m.id);if(m.error)p?.reject(Error(m.error.message));else p?.resolve(m.result);}};return this;}
  send(method:string,params:Record<string,unknown>={}):Promise<any>{const id=++this.seq;return new Promise((resolve,reject)=>{this.pending.set(id,{resolve,reject});this.socket.send(JSON.stringify({id,method,params}));});}
  async eval(expression:string){const r=await this.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error('Synthetic browser evaluation failed: '+r.exceptionDetails.text);return r.result?.value;}
  close(){this.socket?.close();}
}
let server:http.Server,chrome:ChildProcess,browser:CDP,port:number,debugPort:number,profile:string,context:string;
const pages:CDP[]=[];let serial=0,issued=0,mode='gate';let external:string[]=[];let logouts:Array<{actor:string,scope:string|null}>=[],tokens:Array<string>=[],refreshes=0;
let release:(()=>void)|null=null;let gate:Promise<void>;const heldResponses=new Set<http.ServerResponse>();
const user=(id:string)=>({id:id==='A'?'11111111-1111-4111-8111-111111111111':'22222222-2222-4222-8222-222222222222',email:id.toLowerCase()+'@example.test',aud:'authenticated',role:'authenticated',created_at:'2026-01-01T00:00:00Z',app_metadata:{},user_metadata:{}});
const encode=(x:unknown)=>Buffer.from(JSON.stringify(x)).toString('base64url');
function session(id:string,sid?:string){const session_id=sid||`00000000-0000-4000-8000-${String(++serial).padStart(12,'0')}`;return{access_token:encode({alg:'HS256',typ:'JWT'})+'.'+encode({sub:user(id).id,session_id,jti:++issued,exp:Math.floor(Date.now()/1000)+3600,iat:Math.floor(Date.now()/1000)})+'.synthetic',refresh_token:`synthetic-refresh-${id}-${session_id}`,expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,token_type:'bearer',user:user(id)};}
function actor(header:unknown){try{const token=String(header||'').replace('Bearer ','');return JSON.parse(Buffer.from(token.split('.')[1],'base64url').toString()).sub===user('A').id?'A':'B';}catch{return 'NONE';}}
function json(res:http.ServerResponse,body:unknown,status=200){res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(body));}
async function handle(req:http.IncomingMessage,res:http.ServerResponse){let raw='';for await(const c of req)raw+=c;const u=new URL(req.url||'/','http://localhost');
 if(u.pathname==='/sdk.js'){res.writeHead(200,{'content-type':'text/javascript'});res.end(umd);return;}
 if(u.pathname==='/auth.js'){
  let tested=source;
  if(u.searchParams.get('mutant')==='body-timeout'){const marker='const body = await response.arrayBuffer();';tested=source.replace(marker,'clearTimeout(timer); /* negative control: deadline ends at headers */ '+marker);}else if(u.searchParams.get('mutant')==='sdk-timeout'){tested=source.replace('lock: (_name, acquireTimeout, action) => acquireSdkSessionLock(acquireTimeout, action)','lock: (_name, acquireTimeout, action) => withBrowserSessionLock(SDK_SESSION_LOCK, action)');}else if(u.searchParams.get('mutant')==='fence'){const guard='if (!sameSessionFence(target, current)) return identityChangedResult();';tested=source.replace(guard,'/* negative control: target fence removed */');}else if(u.searchParams.has('mutant')){const anchor='async function withBrowserSessionLock(name, action, required = false) {';if(source.includes(anchor))tested=source.replace(anchor,anchor+'\n    return action(); // negative control: bypass both locks\n').replace('async function acquireSdkSessionLock(acquireTimeout, action) {','async function acquireSdkSessionLock(acquireTimeout, action) { return action();');}
  res.writeHead(200,{'content-type':'text/javascript'});res.end(tested);return;
 }
 if(u.pathname==='/api/gaming/config'){json(res,{supabaseUrl:`http://127.0.0.1:${port}`,supabaseAnonKey:'synthetic-anon'});return;}
 if(u.pathname==='/api/gaming/auth-methods'){json(res,{email:true,phone:false});return;}
 if(u.pathname==='/api/gaming/member'){const a=actor(req.headers.authorization);json(res,{gamingMember:{gamingMemberId:'gm-'+a,displayName:'Synthetic '+a}});return;}
 if(u.pathname==='/auth/v1/token'){const body=JSON.parse(raw||'{}');if(u.searchParams.get('grant_type')==='refresh_token'){refreshes++;json(res,session(body.refresh_token.includes('-A-')?'A':'B',body.refresh_token.slice('synthetic-refresh-A-'.length)));}else{const a=body.email?.startsWith('a')?'A':'B';tokens.push(a);json(res,session(a));}return;}
 if(u.pathname==='/auth/v1/verify'){json(res,session(JSON.parse(raw).email.startsWith('a')?'A':'B'));return;}
 if(u.pathname==='/auth/v1/user'){json(res,user(actor(req.headers.authorization)));return;}
 if(u.pathname==='/auth/v1/logout'){
  logouts.push({actor:actor(req.headers.authorization),scope:u.searchParams.get('scope')});
  heldResponses.add(res);res.on('close',()=>heldResponses.delete(res));
  if(mode==='body-error') { res.writeHead(400,{'content-type':'application/json'});res.write('{"message":');res.flushHeaders();await gate;if(!res.destroyed)res.end('"synthetic failure"}');return; }
  if(mode==='no-content') { res.writeHead(204);res.end();return; }
  if(mode==='gate'||mode==='hang')await gate;
  if(!res.destroyed)json(res, mode==='failure'?{message:'synthetic server failure'}:{},mode==='failure'?500:200);
  return;
 }
 if(u.pathname==='/favicon.ico'){res.writeHead(204);res.end();return;}
 res.writeHead(200,{'content-type':'text/html','Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'none'"});
 res.end(`<!doctype html><html lang="en"><header><button id="enter">Enter</button><span id="status"></span></header><script src="/sdk.js"></script><script>${u.searchParams.has('short-deadline')?'const realTimer=window.setTimeout;window.setTimeout=(fn,ms,...args)=>realTimer(fn,ms===15000?1000:ms,...args);':''}const actualFetch=window.fetch.bind(window);window.logoutHeaders=0;window.fetch=async(...args)=>{const response=await actualFetch(...args);if(new URL(args[0],location.origin).pathname==='/auth/v1/logout')window.logoutHeaders++;return response;};const sdk=window.supabase;window.fixtureClients=[];window.supabase={...sdk,createClient(...args){const client=sdk.createClient(...args);window.fixtureClients.push(client);return client;}};</script><script src="/auth.js${u.searchParams.has('mutant')?'?mutant='+encodeURIComponent(u.searchParams.get('mutant')||'locks'):''}"></script><script>window.Auth=UrbanoAuth;Auth.attachSignInButton(document.getElementById('enter'),document.getElementById('status'));window.fixtureReady=true;</script></html>`);
}
beforeAll(async()=>{
 server=http.createServer((req,res)=>{handle(req,res).catch(()=>{if(!res.headersSent)json(res,{error:'fixture error'},500);else res.destroy();});});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));port=(server.address() as any).port;
 profile=mkdtempSync(path.join(tmpdir(),'ug-auth-lock-chrome-'));
 chrome=spawn(CHROME,['--headless=new','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',`--user-data-dir=${profile}`,'--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-update','--disable-sync','--disable-extensions','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost','about:blank'],{stdio:['ignore','ignore','pipe']});
 let debug='';chrome.stderr?.on('data',d=>{debug+=String(d);});await until(()=>/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+[^\s]+)/.test(debug),20000);const url=/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+[^\s]+)/.exec(debug)![1];debugPort=Number(new URL(url).port);browser=await new CDP().open(url);
},30000);
afterEach(async()=>{release?.();heldResponses.forEach(r=>r.destroy());heldResponses.clear();pages.splice(0).forEach(p=>p.close());if(context)await browser.send('Target.disposeBrowserContext',{browserContextId:context});context='';expect(external).toEqual([]);});
afterAll(async()=>{browser?.close();chrome?.kill('SIGTERM');await new Promise<void>(r=>{if(chrome.exitCode!==null)return r();chrome.once('exit',()=>r());});server?.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));if(profile)rmSync(profile,{recursive:true,force:true});},15000);
async function fresh(){serial=0;issued=0;external=[];mode='gate';logouts=[];tokens=[];refreshes=0;gate=new Promise<void>(r=>release=r);context=(await browser.send('Target.createBrowserContext')).browserContextId;}
async function page(query='',hash='',unsupported=false){const target=(await browser.send('Target.createTarget',{url:'about:blank',browserContextId:context})).targetId;const targets=await(await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json() as any[];const p=await new CDP().open(targets.find(t=>t.id===target).webSocketDebuggerUrl);pages.push(p);p.targetId=target;await p.send('Network.enable');await p.send('Page.enable');if(unsupported)await p.send('Page.addScriptToEvaluateOnNewDocument',{source:'Object.defineProperty(navigator,"locks",{value:undefined});'});await p.send('Page.navigate',{url:`http://127.0.0.1:${port}/${query}${hash}`});await until(()=>p.eval('!!window.fixtureReady'));return p;}
async function paired(mutant:boolean|string=false){await fresh();const query=mutant?'?mutant='+encodeURIComponent(typeof mutant==='string'?mutant:'locks'):'';const a=await page(query);await a.eval(`Auth.signInWithPassword('a@example.test','synthetic-password')`);const b=await page(query);await b.eval('Auth.getState()');return{a,b};}
async function start(p:CDP,expression:string){await p.eval(`window.operation=undefined;(${expression}).then(r=>window.operation=r,e=>window.operation={status:'error',fixtureRejected:true});void 0`);}
async function done(p:CDP,ms=8000){await until(()=>p.eval('window.operation !== undefined'),ms);return p.eval('window.operation');}
async function state(p:CDP){return p.eval('Auth.getState()');}

describe('TB-07 — real Chromium, synthetic Auth, no external traffic',()=>{
 it('queues B password login until A global logout settles, preserving B in both tabs and storage',async()=>{
  const {a,b}=await paired();await start(a,'Auth.signOut()');await until(()=>logouts.length===1);await start(b,`Auth.signInWithPassword('b@example.test','synthetic-password')`);await pause(150);expect(tokens).toEqual(['A']);release!();
  expect(await done(a)).toMatchObject({status:'unauthenticated'});expect(await done(b)).toMatchObject({status:'authenticated',authUserId:user('B').id});expect((await state(a)).authUserId).toBe(user('B').id);expect((await state(b)).authUserId).toBe(user('B').id);expect(logouts).toEqual([{actor:'A',scope:'global'}]);const reopened=await page();expect((await state(reopened)).authUserId).toBe(user('B').id);expect(tokens).toEqual(['A','B']);
 });
 it.each(['A','B'])('a queued logout from an earlier session does not revoke or remove the newer %s session',async(id)=>{
  const {a,b}=await paired();await b.eval(`window.held=navigator.locks.request('${APP}',()=>new Promise(r=>window.unlock=r));void 0`);await until(()=>b.eval('typeof window.unlock === "function"'));
  await start(a,'Auth.signOut()');await until(()=>a.eval(`navigator.locks.query().then(s=>s.pending.some(l=>l.name==='${APP}'))`));
  await b.eval(`navigator.locks.request('${SDK}',()=>fixtureClients[0].auth.signInWithPassword({email:'${id.toLowerCase()}@example.test',password:'synthetic-password'}))`);await b.eval('window.unlock();void 0');expect(await done(a)).toMatchObject({status:'error',kind:'identity_changed'});expect(logouts).toEqual([]);expect((await state(a)).authUserId).toBe(user(id).id);
 });
 it('a refresh of the same session while logout waits does not become a different-login false positive',async()=>{
  const {a,b}=await paired();await b.eval(`window.held=navigator.locks.request('${APP}',()=>new Promise(r=>window.unlock=r));void 0`);await until(()=>b.eval('typeof window.unlock === "function"'));
  await start(a,'Auth.signOut()');await until(()=>a.eval(`navigator.locks.query().then(s=>s.pending.some(l=>l.name==='${APP}'))`));
  await b.eval('fixtureClients[0].auth.refreshSession()');await b.eval('window.unlock();void 0');await until(()=>logouts.length===1);release!();expect(await done(a)).toMatchObject({status:'unauthenticated'});expect(refreshes).toBe(1);expect(logouts[0].actor).toBe('A');
 });
 it('closing the logout tab releases its locks and cannot later erase B in the surviving tab',async()=>{
  const {a,b}=await paired();await start(a,'Auth.signOut()');await until(()=>logouts.length===1);await browser.send('Target.closeTarget',{targetId:a.targetId});expect((await b.eval(`Auth.signInWithPassword('b@example.test','synthetic-password')`)).authUserId).toBe(user('B').id);release!();await pause(80);expect((await state(b)).authUserId).toBe(user('B').id);
 });
 it('double activation joins one logout request and has one cleanup',async()=>{
  const {a}=await paired();await start(a,'Promise.all([Auth.signOut(),Auth.signOut()])');await until(()=>logouts.length===1);await pause(100);expect(logouts).toHaveLength(1);release!();const result=await done(a);expect(result.map((r:any)=>r.status)).toEqual(['unauthenticated','unauthenticated']);expect((await state(a)).status).toBe('unauthenticated');
 });
 it('an OTP verification cannot commit B inside A logout',async()=>{
  const {a,b}=await paired();await start(a,'Auth.signOut()');await until(()=>logouts.length===1);await start(b,`Auth.verifyCode({channel:'email',identifier:'b@example.test',code:'123456'})`);await pause(100);release!();await done(a);expect(await done(b)).toMatchObject({status:'authenticated',gamingMemberId:'gm-B'});expect((await state(a)).authUserId).toBe(user('B').id);
 });
 it('URL initialization cannot commit B inside A logout',async()=>{
  const {a}=await paired();await start(a,'Auth.signOut()');await until(()=>logouts.length===1);const s=session('B');const b=await page('',`#access_token=${s.access_token}&refresh_token=${s.refresh_token}&expires_in=3600&token_type=bearer&type=magiclink`);await start(b,'Auth.getState()');await pause(100);release!();await done(a);expect(await done(b)).toMatchObject({status:'authenticated',authUserId:user('B').id});expect((await state(a)).authUserId).toBe(user('B').id);
 });
 it('refresh queued on another client cannot resurrect A after logout or overwrite B',async()=>{
  const {a,b}=await paired();await start(a,'Auth.signOut()');await until(()=>logouts.length===1);await b.eval('window.refresh=fixtureClients[0].auth.refreshSession();void 0');await start(b,`Auth.signInWithPassword('b@example.test','synthetic-password')`);release!();await done(a);await done(b);expect(refreshes).toBe(0);expect((await state(a)).authUserId).toBe(user('B').id);
 });
 it('server error is not reported as confirmed logout and never revokes B',async()=>{
  const {a,b}=await paired();mode='failure';await start(a,'Auth.signOut()');await until(()=>logouts.length===1);expect(await done(a)).toMatchObject({status:'error'});expect((await b.eval(`Auth.signInWithPassword('b@example.test','synthetic-password')`)).authUserId).toBe(user('B').id);expect(logouts.every(x=>x.actor==='A')).toBe(true);
 });
 it('lost response times out without releasing the fence before SDK cleanup; B then logs in safely',async()=>{
  const {a,b}=await paired();mode='hang';await start(a,'Auth.signOut()');await until(()=>logouts.length===1);await start(b,`Auth.signInWithPassword('b@example.test','synthetic-password')`);await pause(150);expect(tokens).toEqual(['A']);expect(await done(a,22000)).toMatchObject({status:'error'});expect(await done(b)).toMatchObject({status:'authenticated',authUserId:user('B').id});expect((await state(a)).authUserId).toBe(user('B').id);
 },30000);
 it('no Web Locks fails closed for logout, without network revocation or removing the local session',async()=>{
  await fresh();const a=await page('','',true);expect(await a.eval('!!navigator.locks')).toBe(false);await a.eval(`Auth.signInWithPassword('a@example.test','synthetic-password')`);expect(await a.eval('Auth.signOut()')).toMatchObject({status:'error',kind:'session_lock_unavailable'});expect(logouts).toEqual([]);expect((await state(a)).authUserId).toBe(user('A').id);
 });
 it('partial error body stays bounded after headers; SDK cleanup completes before B can sign in',async()=>{
  const {a,b}=await paired();mode='body-error';const started=Date.now();await start(a,'Auth.signOut()');await until(()=>a.eval('window.logoutHeaders===1'));
  await start(b,`Auth.signInWithPassword('b@example.test','synthetic-password')`);await pause(150);expect(tokens).toEqual(['A']);
  expect(await done(a,22000)).toMatchObject({status:'error'});expect(Date.now()-started).toBeGreaterThanOrEqual(14000);
  expect(await done(b)).toMatchObject({status:'authenticated',authUserId:user('B').id});release!();await pause(100);expect((await state(a)).authUserId).toBe(user('B').id);expect(logouts).toEqual([{actor:'A',scope:'global'}]);
 },30000);
 it('a 204 response remains valid and does not create a body for logout',async()=>{
  const {a}=await paired();mode='no-content';expect(await a.eval('Auth.signOut()')).toMatchObject({status:'unauthenticated'});expect((await state(a)).status).toBe('unauthenticated');
 });
 it('SDK zero-time acquisition throws its own error class; its real automatic tick skips instead of queueing',async()=>{
  const {a,b}=await paired();await a.eval(`window.held=navigator.locks.request('${SDK}',()=>new Promise(r=>window.unlock=r));void 0`);await until(()=>a.eval('typeof window.unlock === "function"'));
  const zero=await b.eval(`fixtureClients[0].auth.lock('probe',0,()=>({ran:true})).then(()=>({ran:true}),e=>({ran:false,timeout:e.isAcquireTimeout===true,sdkClass:e instanceof supabase.NavigatorLockAcquireTimeoutError}))`);expect(zero).toEqual({ran:false,timeout:true,sdkClass:true});
  await b.eval(`const key='sb-127-auth-token';const value=JSON.parse(localStorage.getItem(key));value.expires_at=Math.floor(Date.now()/1000)+30;localStorage.setItem(key,JSON.stringify(value));void 0`);
  await start(b,'fixtureClients[0].auth._autoRefreshTokenTick().then(()=>({tickDone:true}))');expect(await done(b,1000)).toEqual({tickDone:true});expect(refreshes).toBe(0);
  expect(await b.eval(`navigator.locks.query().then(q=>q.pending.filter(l=>l.name==='${SDK}').length)`)).toBe(0);
  await a.eval('window.unlock();void 0');await b.eval('fixtureClients[0].auth._autoRefreshTokenTick()');expect(refreshes).toBe(1);expect((await state(b)).authUserId).toBe(user('A').id);
 });
 it('positive acquisition timeout expires without stealing or running later',async()=>{
  const {a,b}=await paired();await a.eval(`window.held=navigator.locks.request('${SDK}',()=>new Promise(r=>window.unlock=r));void 0`);await until(()=>a.eval('typeof window.unlock === "function"'));
  const result=await b.eval(`window.bodyRan=false;const start=performance.now();fixtureClients[0].auth.lock('probe',60,()=>{window.bodyRan=true;}).then(()=>({unexpected:true}),e=>({timeout:e instanceof supabase.NavigatorLockAcquireTimeoutError,elapsed:performance.now()-start}))`);
  expect(result.timeout).toBe(true);expect(result.elapsed).toBeGreaterThanOrEqual(45);expect(await b.eval('window.bodyRan')).toBe(false);
  expect(await a.eval(`navigator.locks.query().then(q=>q.held.filter(l=>l.name==='${SDK}').length)`)).toBe(1);
  await a.eval('window.unlock();void 0');await pause(80);expect(await b.eval('window.bodyRan')).toBe(false);
 });
 it('negative acquisition timeout waits, while a granted positive-timeout operation keeps exclusion until completion',async()=>{
  const {a,b}=await paired();await a.eval(`window.held=navigator.locks.request('${SDK}',()=>new Promise(r=>window.unlock=r));void 0`);await until(()=>a.eval('typeof window.unlock === "function"'));
  await start(b,`fixtureClients[0].auth.lock('probe',-1,()=>({acquired:true}))`);await pause(100);expect(await b.eval('window.operation===undefined')).toBe(true);await a.eval('window.unlock();void 0');expect(await done(b)).toEqual({acquired:true});
  await start(b,`fixtureClients[0].auth.lock('probe',40,async()=>{window.bodyEntered=true;await new Promise(r=>setTimeout(r,180));return {completed:true};})`);await until(()=>b.eval('!!window.bodyEntered'));await pause(80);
  expect(await a.eval(`navigator.locks.query().then(q=>q.held.filter(l=>l.name==='${SDK}').length)`)).toBe(1);expect(await b.eval('window.operation===undefined')).toBe(true);expect(await done(b)).toEqual({completed:true});
 });
 it('negative control: clearing the timer at headers leaves an incomplete body holding both fences',async()=>{
  expect(source).toContain('const body = await response.arrayBuffer();');const {a,b}=await paired('body-timeout');
  await a.eval('const originalTimer=window.setTimeout;window.setTimeout=(fn,ms,...args)=>originalTimer(fn,ms===15000?1000:ms,...args);void 0');mode='body-error';await start(a,'Auth.signOut()');await until(()=>a.eval('window.logoutHeaders===1'));
  await start(b,`Auth.signInWithPassword('b@example.test','synthetic-password')`);await pause(1150);expect(await a.eval('window.operation===undefined')).toBe(true);expect(tokens).toEqual(['A']);release!();expect(await done(a)).toMatchObject({status:'error'});expect((await done(b)).authUserId).toBe(user('B').id);
 });
 it('negative control: discarding the SDK timeout queues a tick that should have yielded',async()=>{
  expect(source).toContain('lock: (_name, acquireTimeout, action) => acquireSdkSessionLock(acquireTimeout, action)');const {a,b}=await paired('sdk-timeout');
  await a.eval(`window.held=navigator.locks.request('${SDK}',()=>new Promise(r=>window.unlock=r));void 0`);await until(()=>a.eval('typeof window.unlock === "function"'));
  await start(b,'fixtureClients[0].auth._autoRefreshTokenTick().then(()=>({tickDone:true}))');await pause(120);expect(await b.eval('window.operation===undefined')).toBe(true);
  expect(await b.eval(`navigator.locks.query().then(q=>q.pending.filter(l=>l.name==='${SDK}').length)`)).toBeGreaterThan(0);await a.eval('window.unlock();void 0');expect(await done(b)).toEqual({tickDone:true});
 });
 it('negative control: removing the captured-session check revokes the wrong account after the queue',async()=>{
  expect(source).toContain('if (!sameSessionFence(target, current)) return identityChangedResult();');const {a,b}=await paired('fence');await b.eval(`window.held=navigator.locks.request('${APP}',()=>new Promise(r=>window.unlock=r));void 0`);await until(()=>b.eval('typeof window.unlock === "function"'));
  await start(a,'Auth.signOut()');await until(()=>a.eval(`navigator.locks.query().then(s=>s.pending.some(l=>l.name==='${APP}'))`));
  await b.eval(`navigator.locks.request('${SDK}',()=>fixtureClients[0].auth.signInWithPassword({email:'b@example.test',password:'synthetic-password'}))`);await b.eval('window.unlock();void 0');await until(()=>logouts.length===1);expect(logouts[0].actor).toBe('B');release!();await done(a);expect((await state(b)).status).toBe('unauthenticated');
 });
 it('negative control: bypassing both locks reproduces destruction of the newer B session',async()=>{
  expect(source).toContain('async function withBrowserSessionLock(name, action, required = false) {');const {a,b}=await paired(true);await start(a,'Auth.signOut()');await until(()=>logouts.length===1);expect((await b.eval(`Auth.signInWithPassword('b@example.test','synthetic-password')`)).authUserId).toBe(user('B').id);release!();await done(a);expect((await state(b)).status).toBe('unauthenticated');
 });
});
