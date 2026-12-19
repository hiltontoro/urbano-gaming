import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { JSDOM } from 'jsdom';
const read=(name:string)=>readFileSync('public/'+name,'utf8');
const pages=readdirSync('public').filter(x=>x.endsWith('.html'));
const shell=read('siteShell.js');
describe('shared presentation across all published pages',()=>{
  it.each(pages)('%s preserves existing controls and IDs while adding one header',name=>{
    const dom=new JSDOM(read(name),{url:'http://127.0.0.1/'+name,runScripts:'outside-only'});
    const w=dom.window,d=w.document;
    const ids=[...d.querySelectorAll('[id]')].map(e=>[e.id,e] as const);
    const buttons=[...d.querySelectorAll('button,input,select,textarea')];
    w.eval(shell);
    expect(d.querySelectorAll('.ug-site-header')).toHaveLength(1);
    for(const [id,node] of ids) expect(d.getElementById(id),id).toBe(node);
    for(const node of buttons) expect(node.isConnected).toBe(true);
    const html=d.documentElement.outerHTML;
    w.eval(shell);expect(d.documentElement.outerHTML).toBe(html);
    expect(d.querySelector('link[data-urbano-menu-css]')).not.toBeNull();
    expect(d.querySelector('script[src^="/siteShell.js"]')).not.toBeNull();
    expect(d.querySelector('script[src^="/urbanoMenu.js"]')).not.toBeNull();
    dom.window.close();
  });
  it('does not issue requests, bind sign-in, mutate storage or submit forms',()=>{
    expect(shell).not.toMatch(/fetch\(|XMLHttpRequest|localStorage|sessionStorage|\.submit\(|getAccessToken|attachSignInButton/);
  });
  it('strict-CSP pages use external menu styles without changing their policies',()=>{
    for(const name of ['pantalla.html','canje-the-pub.html']) {
      expect(read(name)).toContain('data-urbano-menu-css');
    }
    expect(read('urbanoMenu.js')).toContain('if (!document.querySelector("link[data-urbano-menu-css]"))');
  });
  it.each(['participant.html','poker-host.html','poker-table.html'])('%s retains its language dialog and button handlers',name=>{
    const dom=new JSDOM(read(name),{url:'http://127.0.0.1/'+name,runScripts:'outside-only'});
    const w=dom.window as any,d=w.document;
    w.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','');};
    w.HTMLDialogElement.prototype.close=function(){this.removeAttribute('open');};
    w.eval(read('sessionSpanish.js'));
    const open=d.querySelector('.brand .session-menu-btn');
    expect(open).not.toBeNull();
    w.eval(shell);w.eval(read('urbanoMenu.js'));
    expect(d.querySelector('.ug-site-header .menu-btn')).toBe(open);
    open.click();expect(d.querySelector('.ug-drawer[open]')).not.toBeNull();
    d.querySelector('[data-session-lang="en"]').click();
    expect(d.querySelector('.ug-drawer a[href="/leaderboards.html"]')).toBeNull();
    expect(d.querySelector('.ug-drawer a[href="/rewards.html"]').textContent).toBe('Rewards');
    dom.window.close();
  });

});
