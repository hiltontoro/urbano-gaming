import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
const HTML = readFileSync("public/soccer-predictions.html", "utf8");
const I18N = readFileSync("public/urbanoI18n.js", "utf8");
const contract = "SCORE_SCORER_MINUTE_V1";
async function load(opts: { denied?: boolean; pending?: boolean; unpublished?: boolean; closed?: boolean; won?: number; mineFailed?: boolean; badLegalHash?: boolean; slot?: { changeable: boolean } } = {}) {
  const calls: any[] = []; let accepted = !opts.pending;
  const prediction = { predictionId:"p", matchId:"m", venueActivationId:"a", predictionContract:contract, attemptedLevel:3, scoreline:{home:2,away:1}, goalscorer:{kind:"PICKED",playerId:"p1"}, goalMinute:{kind:"PICKED",regulation:90,stoppage:3} };
  const match = { matchId:"m", predictionContract:contract, competition:"Test", kickoffAt:new Date(Date.now()+(opts.closed?-3600000:3600000)).toISOString(), finalized:opts.won !== undefined, finalResult:{homeScore:2,awayScore:1}, homeTeam:{name:"Home", players:[{playerId:"p1",name:"Player One"}]}, awayTeam:{name:"Away",players:[{playerId:"p2",name:"Player Two"}]}, venueActivations:[{venueActivationId:"a",enabled:true,venue:{name:"Venue",active:true},offer:{available:true,maxLevel:3,digest:"a".repeat(64),levels:[1,2,3].map(level=>({level,label:"Prize "+level}))}}] };
  const legal = () => ({published:!opts.unpublished, documents:[{key:"EVENT_RULES",version:"v",sha256:"a".repeat(64),title:"Rules",scope:{kind:"EVENT",kickoffAt:match.kickoffAt},needsAgeDeclaration:true,accepted}]});
  const dom = new JSDOM(HTML, {url:"http://localhost/soccer-predictions.html",runScripts:"dangerously",pretendToBeVisual:true,beforeParse(window) {
    const w=window as any; window.eval(I18N);
    w.UrbanoAuth={attachSignInButton:()=>{},getState:async()=>({status:"authenticated",gamingMemberId:"member"}),getAccessToken:async()=>"stub",onAuthStateChange:async()=>()=>{},onIdentityReset:async()=>()=>{},onIdentityChange:async()=>()=>{}};
    Object.defineProperty(window.navigator,"geolocation",{value:{getCurrentPosition:(ok:any,fail:any)=>{calls.push({url:"gps"});opts.denied?fail({code:1}):ok({coords:{latitude:14,longitude:-87,accuracy:5}});}}});
    w.fetch=async(url:string,init:any={})=>{ const call={url:String(url),method:init.method||"GET",body:init.body?JSON.parse(init.body):null};calls.push(call);let status=200,json:any={};
      if(call.url==="/api/gaming/predictions/matches")json={matches:[match]};
      else if(call.url.endsWith("/mine")&&call.method==="DELETE"){json={released:true};opts.slot=undefined;}
      else if(call.url.endsWith("/mine")&&opts.slot){json={prediction:null,evaluation:null,qualification:null,slot:{minutes:120,taken:[{venueActivationId:"a",matchId:"other",homeTeam:"Roma",awayTeam:"Milan",kickoffAt:match.kickoffAt,changeable:opts.slot.changeable}]}};}
      else if(call.url.endsWith("/mine")){status=opts.mineFailed?500:200;json={prediction:opts.closed||opts.won!==undefined?prediction:null,evaluation:opts.won!==undefined?{ladderLevel:opts.won}:null};}
      else if(call.url.includes("/legal/documents/")){json={document:{...legal().documents[0],sha256:opts.badLegalHash?"wrong":"a".repeat(64),blocks:[{kind:"paragraph",text:"Full rules text shown before acceptance."}]}};}
      else if(call.url.includes("/legal/acceptances")){if(call.method==="POST")accepted=true;json=legal();}
      else if(call.url.endsWith("/predict")){status=400;json={error:"Failed to submit prediction."};}
      else status=404;
      return {status,ok:status>=200&&status<300,json:async()=>json};};
  }});
  await new Promise(r=>setTimeout(r,50));
  const w=dom.window as any,doc=w.document;
  const field=(name:string)=>doc.querySelector(`[name="${name}"]`);
  const fill=()=>{field("home").value="2";field("away").value="1";field("goalscorer").value="p1";field("minute").value="90";field("stoppage").value="3";};
  const select=(n:number)=>{field("attemptedLevel").value=String(n);field("attemptedLevel").dispatchEvent(new w.Event("change"));};
  const send=async()=>{doc.querySelector("[data-three-question-form]").dispatchEvent(new w.Event("submit",{bubbles:true,cancelable:true}));await new Promise(r=>setTimeout(r,40));};
  return {w,doc,calls,field,fill,select,send,close:()=>w.close(),posts:()=>calls.filter(c=>c.url.endsWith("/predict"))};
}
describe("three-question member flow",()=>{
  it.each([1,2,3])("sends precisely level %s, never a first-team answer",async level=>{const p=await load();try{p.fill();p.select(level);await p.send();const b=p.posts()[0].body;expect(b.attemptedLevel).toBe(level);expect(b.firstTeam).toBeUndefined();expect(!!b.goalscorer).toBe(level>=2);expect(!!b.goalMinute).toBe(level>=3);expect(b.latitude).toBe(14);}finally{p.close();}});
  it("accepts only level1 with zero goals",async()=>{const p=await load();try{p.fill();p.field("home").value="0";p.field("away").value="0";p.select(2);await p.send();expect(p.posts()).toHaveLength(0);p.select(1);await p.send();expect(p.posts()).toHaveLength(1);}finally{p.close();}});
  it("requires explicit rules and adult ticks before GPS or prediction",async()=>{const p=await load({pending:true});try{p.fill();await p.send();expect(p.posts()).toHaveLength(0);expect(p.calls.some(c=>c.url==="gps")).toBe(false);for(const box of p.doc.querySelectorAll('input[type="checkbox"]')){box.checked=true;box.dispatchEvent(new p.w.Event("change"));}await p.send();const order=p.calls.filter(c=>c.method==="POST"||c.url==="gps").map(c=>c.url);expect(order).toEqual(["/api/gaming/legal/acceptances","gps","/api/gaming/predictions/matches/m/predict"]);}finally{p.close();}});
  it("shows full matched legal text before acceptance",async()=>{const p=await load({pending:true});try{expect(p.doc.querySelector("[data-three-legal-document]").textContent).toContain("Full rules text");}finally{p.close();}});
  it("blocks acceptance when full legal text hash mismatches",async()=>{const p=await load({badLegalHash:true});try{p.fill();await p.send();expect(p.posts()).toHaveLength(0);expect(p.doc.querySelector('button[type="submit"]').disabled).toBe(true);}finally{p.close();}});
  it("sends nothing with denied location",async()=>{const p=await load({denied:true});try{p.fill();await p.send();expect(p.posts()).toHaveLength(0);}finally{p.close();}});
  it("blocks unpublished rules",async()=>{const p=await load({unpublished:true});try{p.fill();await p.send();expect(p.posts()).toHaveLength(0);}finally{p.close();}});
  it("preserves inputs when switching language",async()=>{const p=await load();try{p.fill();p.w.UrbanoI18n.setLang("en");expect(p.field("home").value).toBe("2");expect(p.field("goalscorer").value).toBe("p1");expect(p.doc.querySelector('[data-three-question-form]').textContent).toContain("Highest level");}finally{p.close();}});
  it("does not show a form after kickoff",async()=>{const p=await load({closed:true});try{expect(p.doc.querySelector('[data-three-question-form]')).toBeNull();expect(p.doc.body.textContent).toContain("90+3");}finally{p.close();}});
  it("calls level1 raffle eligibility, not a won bucket",async()=>{const p=await load({won:1});try{expect(p.doc.body.textContent).toContain("Clasificaste para la rifa");expect(p.doc.body.textContent).toContain("no significa que ya ganaste");}finally{p.close();}});
  it("does not open editing when mine failed",async()=>{const p=await load({mineFailed:true});try{expect(p.doc.querySelector('[data-three-question-form]')).toBeNull();}finally{p.close();}});
});

describe("one match per time slot",()=>{
  it("shows the chosen match instead of the form, and changing removes that prediction and opens the form",async()=>{const p=await load({slot:{changeable:true}});try{
    expect(p.doc.querySelector("[data-three-question-form]")).toBeNull();
    expect(p.doc.querySelector("[data-slot-taken]").textContent).toContain("Ya elegiste Roma vs Milan");
    expect(p.doc.querySelector("[data-slot-rule]").textContent).toContain("menos de 2 horas");
    p.doc.querySelector("[data-slot-taken] button").click();await new Promise(r=>setTimeout(r,80));
    expect(p.calls.filter(c=>c.method==="DELETE").map(c=>c.url)).toEqual(["/api/gaming/predictions/matches/other/mine"]);
    expect(p.doc.querySelector("[data-three-question-form]")).not.toBeNull();
  }finally{p.close();}});
  it("offers no change once the chosen match has started",async()=>{const p=await load({slot:{changeable:false}});try{
    expect(p.doc.querySelector("[data-slot-taken] button")).toBeNull();
    expect(p.doc.querySelector("[data-slot-taken]").textContent).toContain("ya no se puede cambiar");
    expect(p.doc.querySelector("[data-three-question-form]")).toBeNull();
  }finally{p.close();}});
});

describe("three-question admin controls",()=>{
  it("offers exactly three ladder keys and restores historical four-level controls",()=>{
    const source=readFileSync("public/predictions-admin.html","utf8");
    const fragment=source.slice(source.indexOf("const LADDER_NAMES ="),source.indexOf("function prizeTierWarning("));
    const dom=new JSDOM('<select id="pt-activation"><option value="three">three</option><option value="four">four</option></select><select id="pt-level"></select><select id="pt-count"></select><p id="note-tier">Original four-level explanation</p>',{runScripts:"dangerously"});
    const w=dom.window as any;
    w.eval('const cachedActivations=[{venueActivationId:"three",predictionContract:"SCORE_SCORER_MINUTE_V1"},{venueActivationId:"four",predictionContract:"PROGRESSIVE_LADDER_V1"}];'+fragment);
    w.syncTierKeyControls();
    expect([...w.document.getElementById("pt-level").options].map((o:any)=>o.value)).toEqual(["1","2","3"]);
    expect(w.document.getElementById("pt-count").hidden).toBe(true);
    expect(w.document.getElementById("note-tier").textContent).toContain("NO es un cubetazo ganado automáticamente");
    w.document.getElementById("pt-activation").value="four";w.syncTierKeyControls();
    expect([...w.document.getElementById("pt-level").options].map((o:any)=>o.value)).toEqual(["1","2","3","4"]);
    expect(w.document.getElementById("note-tier").textContent).toBe("Original four-level explanation");dom.window.close();
  });
  it("recognizes raffle entries from exact contract and tier, not prize wording",()=>{
    const source=readFileSync("public/predictions-admin.html","utf8");
    const helper=source.slice(source.indexOf("function isRaffleEntry("),source.indexOf("function buildQualificationRow("));
    const dom=new JSDOM('',{runScripts:"dangerously"});const w=dom.window as any;
    w.eval('function isThreeQuestion(a){return a&&a.predictionContract==="SCORE_SCORER_MINUTE_V1";} const cachedActivations=[{venueActivationId:"a",predictionContract:"SCORE_SCORER_MINUTE_V1",prizeTiers:[{prizeTierId:"r",ladderLevel:1},{prizeTierId:"p",ladderLevel:2}]},{venueActivationId:"old",predictionContract:"PROGRESSIVE_LADDER_V1",prizeTiers:[{prizeTierId:"r",ladderLevel:1}]}];'+helper);
    expect(w.isRaffleEntry({venueActivationId:"a",prizeTierId:"r"})).toBe(true);
    expect(w.isRaffleEntry({venueActivationId:"a",prizeTierId:"p"})).toBe(false);
    expect(w.isRaffleEntry({venueActivationId:"old",prizeTierId:"r"})).toBe(false);dom.window.close();
  });
});
