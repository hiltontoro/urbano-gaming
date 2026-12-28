import {describe,it,expect} from 'vitest';
import {JSDOM} from 'jsdom';
import {readFileSync} from 'node:fs';
import {validateAndApplyMove} from '../lib/gaming/towers/moveLogic';
import {TOWERS_SCENARIOS} from '../lib/gaming/towers/scenarios';
import {TowersIllegalMoveError} from '../lib/gaming/towers/types';
const tick=()=>new Promise(r=>setTimeout(r,10));
it('translates visible puzzle controls both ways without rewriting identifiers or code',async()=>{
 const d=new JSDOM('<header class="shell-header"></header><p id="copy">Create a Race</p><button aria-label="Tower T1, 3 pieces">Undo</button><code>Create a Race</code>  ',{runScripts:'outside-only'});let lang='es',changed=()=>{};const w=d.window as any;
 w.UrbanoI18n={getLang:()=>lang,onChange:(fn:any)=>changed=fn};w.eval(readFileSync('public/puzzleLanguage.js','utf8'));await tick();expect(w.document.querySelector('#copy').textContent).toBe('Crear carrera');expect(w.document.querySelector('button[aria-label]').getAttribute('aria-label')).toBe('Torre T1, 3 piezas');expect(w.document.querySelector('code').textContent).toBe('Create a Race');
 lang='en';changed();await tick();expect(w.document.querySelector('#copy').textContent).toBe('Create a Race');expect(w.document.querySelector('button[aria-label]').getAttribute('aria-label')).toBe('Tower T1, 3 pieces');
 lang='es';changed();w.document.querySelector('#copy').textContent='You won!';await tick();expect(w.document.querySelector('#copy').textContent).toBe('¡Ganaste!');d.window.close();
});

/** towers.html as shipped, its own script left out, with the real translator run over it. */
async function towers(){
 const html=readFileSync('public/towers.html','utf8');const d=new JSDOM(html,{runScripts:'outside-only'});const w=d.window as any;const lang={now:'es',changed:()=>{}};
 w.UrbanoI18n={getLang:()=>lang.now,onChange:(fn:any)=>lang.changed=fn};w.eval(readFileSync('public/puzzleLanguage.js','utf8'));await tick();
 return {w,d,lang,doc:w.document as Document,html};
}
const words=(doc:Document)=>Array.from(doc.querySelectorAll('.back-link, .card h1, .card .sub, .scenario-btn strong, .scenario-btn span, .hud span, #terminal-banner, .controls button')).map(e=>Array.from(e.childNodes).filter(n=>n.nodeType===3).map(n=>n.nodeValue!.trim()).join(' ').trim()).filter(Boolean);

it('shows the whole Towers page in Spanish, and in English again when that is chosen',async()=>{
 const p=await towers();const spanish=words(p.doc);
 expect(spanish).toEqual(['← Volver a URBANO Gaming','URBANO Towers','Mové la pila completa a la torre marcada «META». Una pieza grande nunca puede ir sobre una más chica.',
  'Escenario 1 — Clásico corto','3 piezas · mínimo 7 movimientos','Escenario 2 — Clásico largo','4 piezas · mínimo 15 movimientos','Escenario 3 — Salida repartida','Las piezas empiezan en dos torres distintas',
  'Movimientos:','Deshechos:','Tiempo:','¡Resuelto!','Deshacer','Reiniciar','Cambiar escenario']);
 p.lang.now='en';p.lang.changed();await tick();
 expect(words(p.doc)).toContain('Change scenario');expect(words(p.doc).join(' ')).not.toMatch(/Escenario|Deshacer|Movimientos/);
 p.d.window.close();
});

it('translates what Towers writes while playing: the target, the ending and every reason a move is refused',async()=>{
 const p=await towers();const banner=p.doc.getElementById('illegal-banner')!;
 const say=async(text:string)=>{banner.textContent=text;await tick();return banner.textContent;};
 const scenario=TOWERS_SCENARIOS[0];
 const refused=[validateAndApplyMove(scenario,{T1:[1],T2:[],T3:[]},'T9','T2'),validateAndApplyMove(scenario,{T1:[1],T2:[],T3:[]},'T1','T1'),
  validateAndApplyMove(scenario,{T1:[1],T2:[],T3:[]},'T2','T3'),validateAndApplyMove(scenario,{T1:[2],T2:[1],T3:[]},'T1','T2')].map(r=>r.reason!);
 refused.push(new TowersIllegalMoveError().message);
 expect(new Set(refused).size).toBe(5);
 for(const reason of refused){const shown=await say(reason);expect(shown,reason).not.toBe(reason);expect(shown,reason).not.toMatch(/tower|piece|move/i);}
 expect(await say('Move failed: Failed to fetch')).toBe('No se pudo hacer el movimiento. Intentá de nuevo.');
 expect(await say('in 9 moves.')).toBe('en 9 movimientos.');
 expect(await say('Optimal for this scenario: 7 moves.')).toBe('El mínimo de este escenario son 7 movimientos.');
 expect(await say('TARGET')).toBe('META');
 // What the page says is what the translator was written for.
 for(const piece of ['`in ${moveCount} moves.`','`Optimal for this scenario: ${scenario.knownMinimumMoves} moves.`','"Move failed: " + err.message','? "TARGET" : ""'])expect(p.html,piece).toContain(piece);
 p.d.window.close();
});

it('loads the translator on the Towers page, and words the two tags its stylesheet draws',()=>{
 const html=readFileSync('public/towers.html','utf8');
 expect(html.indexOf('src="/urbanoI18n.js')).toBeGreaterThan(0);
 expect(html.indexOf('src="/puzzleLanguage.js')).toBeGreaterThan(html.indexOf('src="/urbanoI18n.js'));
 expect(html).toContain('html[lang="es"] .tower.selected .tower-tag::before { content: "▲ ELEGIDA  "; }');
 expect(html).toContain('html[lang="es"] .tower.legal-dest:not(.selected) .tower-tag::before { content: "✓ VÁLIDA  "; }');
});
