import { describe,it,expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
const source=readFileSync('public/memberBadges.js','utf8');
const tick=()=>new Promise(r=>setTimeout(r,20));
async function boot(status='authenticated',deferred=false,eventMode='none',profileOnly=false){
 const dom=new JSDOM('<button id="btn-signin"></button>'+(!profileOnly?'<div id="early-member"></div>':'')+'<section id="event-badges" hidden></section>',{url:'http://127.0.0.1/rewards.html',runScripts:'outside-only'});const w=dom.window as any;let reset=()=>{},change=()=>{};let answer:(value:unknown)=>void=()=>{};const pending=new Promise(r=>answer=r);let calls=0;
 w.syntheticAuth={getState:async()=>({status}),getAccessToken:async()=>'synthetic',onIdentityReset:(fn:any)=>{reset=fn;return Promise.resolve();},onIdentityChange:(fn:any)=>{change=fn;return Promise.resolve();}};
 let owned=eventMode==='owned',posts=0;w.fetch=async(_url:string,init:any)=>{calls++;if(init?.method==='POST'){posts++;owned=true;return {ok:true,json:async()=>({awarded:true})};}return deferred?pending:{ok:true,json:async()=>({badges:[{id:'urbano-early-member'},...(owned?[{id:'finca8-golazo-2026'}]:[])],canClaimFinca8:eventMode==='authorized'&&!owned})};};w.eval('const UrbanoAuth = window.syntheticAuth;\n'+source);expect(w.UrbanoAuth).toBeUndefined();await tick();return {dom,w,reset,change,answer,calls:()=>calls,posts:()=>posts};
}
describe('badge UI identity boundary',()=>{
 it('does not claim a guest owns a badge and makes no badge request',async()=>{const p=await boot('unauthenticated');expect(p.w.document.querySelector('#early-member').dataset.badgeState).toBe('guest');expect(p.calls()).toBe(0);p.dom.window.close();});
 it('shows only a server-confirmed earned badge',async()=>{const p=await boot();expect(p.w.document.querySelector('#early-member').dataset.badgeState).toBe('owned');expect(p.calls()).toBe(1);p.dom.window.close();});
 it('clears immediately on identity reset and ignores a late previous-account response',async()=>{const p=await boot('authenticated',true);p.reset();expect(p.w.document.querySelector('#early-member').dataset.badgeState).toBe('loading');p.answer({ok:true,json:async()=>({badges:[{id:'urbano-early-member'}]})});await tick();expect(p.w.document.querySelector('#early-member').dataset.badgeState).not.toBe('owned');p.dom.window.close();});
 it('does not label a generic link to admin as proof of permission',async()=>{const dom=new JSDOM('<header class="shell-header ug-site-header"><a data-admin-access>Acceso admin</a><a class="ug-admin-pill" hidden></a></header>',{url:'http://127.0.0.1/',runScripts:'outside-only'});dom.window.eval(readFileSync('public/siteShell.js','utf8'));await tick();const hint=dom.window.document.querySelector('.ug-admin-indicator') as HTMLElement;expect(hint.hidden).toBe(true);const pill=dom.window.document.querySelector('.ug-admin-pill') as HTMLElement;pill.hidden=false;await tick();expect(hint.hidden).toBe(false);pill.hidden=true;await tick();expect(hint.hidden).toBe(true);dom.window.close();});
});

describe('event badge UI',()=>{
 it('never awards on page load; only an authorized explicit action submits',async()=>{const p=await boot('authenticated',false,'authorized');expect(p.posts()).toBe(0);expect(p.w.document.querySelector('#event-badges').dataset.finca8State).toBe('authorized');p.w.document.querySelector('#event-badges button').click();await tick();expect(p.posts()).toBe(1);expect(p.w.document.querySelector('#event-badges').dataset.finca8State).toBe('owned');expect(p.w.document.querySelector('#event-badges button')).toBeNull();p.dom.window.close();});
 it('works on Profile without an Early Member container and clears on identity reset',async()=>{const p=await boot('authenticated',false,'owned',true);expect(p.w.document.querySelector('#event-badges').dataset.finca8State).toBe('owned');p.reset();expect(p.w.document.querySelector('#event-badges').hidden).toBe(true);p.dom.window.close();});
 it('does not show F8 to unawarded accounts or guests',async()=>{for(const status of ['authenticated','unauthenticated']){const p=await boot(status);expect(p.w.document.querySelector('#event-badges').hidden).toBe(true);expect(p.posts()).toBe(0);p.dom.window.close();}});
});
