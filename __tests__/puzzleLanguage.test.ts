import {describe,it,expect} from 'vitest';
import {JSDOM} from 'jsdom';
import {readFileSync} from 'node:fs';
const tick=()=>new Promise(r=>setTimeout(r,10));
it('translates visible puzzle controls both ways without rewriting identifiers or code',async()=>{
 const d=new JSDOM('<header class="shell-header"></header><p id="copy">Create a Race</p><button aria-label="Tower T1, 3 pieces">Undo</button><code>Create a Race</code>  ',{runScripts:'outside-only'});let lang='es',changed=()=>{};const w=d.window as any;
 w.UrbanoI18n={getLang:()=>lang,onChange:(fn:any)=>changed=fn};w.eval(readFileSync('public/puzzleLanguage.js','utf8'));await tick();expect(w.document.querySelector('#copy').textContent).toBe('Crear carrera');expect(w.document.querySelector('button[aria-label]').getAttribute('aria-label')).toBe('Torre T1, 3 piezas');expect(w.document.querySelector('code').textContent).toBe('Create a Race');
 lang='en';changed();await tick();expect(w.document.querySelector('#copy').textContent).toBe('Create a Race');expect(w.document.querySelector('button[aria-label]').getAttribute('aria-label')).toBe('Tower T1, 3 pieces');
 lang='es';changed();w.document.querySelector('#copy').textContent='You won!';await tick();expect(w.document.querySelector('#copy').textContent).toBe('¡Ganaste!');d.window.close();
});
