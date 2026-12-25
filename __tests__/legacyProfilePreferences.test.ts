import {beforeEach,describe,expect,it,vi} from 'vitest';
import {parseProfileInput} from '@/lib/gaming/profile/legacyPreferences';
const h=vi.hoisted(()=>({getUser:vi.fn(),rpc:vi.fn(),create:vi.fn()}));
vi.mock('@supabase/supabase-js',()=>({createClient:(...args:unknown[])=>{h.create(...args);return {auth:{getUser:h.getUser},rpc:h.rpc};}}));
import {GET,PATCH} from '@/app/api/gaming/member/profile/route';
const input={displayName:'Ana',phone:'+504 9999 9999',sex:null,age:28,favoriteTeam:'Team',favoriteFood:'Pizza',musicGenres:['rock'],gameCategories:['trivia'],favoriteGames:'Quiz',revision:0};
const req=(data:unknown=input,token='synthetic')=>new Request('http://local/api/gaming/member/profile',{method:'PATCH',headers:token?{Authorization:'Bearer '+token}:{},body:JSON.stringify(data)});
beforeEach(()=>{vi.clearAllMocks();process.env.SUPABASE_URL='https://synthetic.invalid';process.env.SUPABASE_SERVICE_ROLE_KEY='synthetic';h.getUser.mockResolvedValue({data:{user:{id:'owner-a',is_anonymous:false}},error:null});h.rpc.mockResolvedValue({data:[{display_name:'Ana',phone:'+50499999999',sex:null,age:28,age_reported_at:'2026-12-17',favorite_team:'Team',favorite_food:'Pizza',music_genres:['rock'],game_categories:['trivia'],favorite_games:'Quiz',revision:1}],error:null});});
describe('own profile preferences',()=>{
 it('normalizes phone and retains optional empty fields',()=>{expect(parseProfileInput({...input,phone:'00504 9999-9999',sex:'',age:null,favoriteFood:''})).toMatchObject({phone:'+50499999999',sex:null,age:null,favoriteFood:null});});
 it.each([{displayName:''},{displayName:'a'.repeat(41)},{age:121},{age:1.5},{phone:'99999999'},{musicGenres:['invented']},{gameCategories:['trivia','trivia']},{sex:'unknown'},{authUserId:'someone-else'},{marketingConsent:true}])('rejects invalid or client-selected protected data %j',change=>{expect(()=>parseProfileInput({...input,...change})).toThrow();});
 it('requires all form fields to avoid accidental partial clears',()=>{expect(()=>parseProfileInput({displayName:'Only'})).toThrow();});
 it('rejects absent auth before any provider call',async()=>{const r=await PATCH(req(input,''));expect(r.status).toBe(401);expect(h.create).not.toHaveBeenCalled();expect(h.rpc).not.toHaveBeenCalled();});
 it('rejects refused and anonymous sessions before reading profile data',async()=>{h.getUser.mockResolvedValue({data:{user:null},error:{status:401}});expect((await PATCH(req())).status).toBe(401);expect(h.rpc).not.toHaveBeenCalled();h.getUser.mockResolvedValue({data:{user:{id:'anon',is_anonymous:true}},error:null});expect((await PATCH(req())).status).toBe(401);expect(h.rpc).not.toHaveBeenCalled();});
 it('writes only the verified identity and returns no identity or marketing claim',async()=>{const r=await PATCH(req());expect(r.status).toBe(200);expect(h.rpc).toHaveBeenCalledWith('update_gaming_member_profile_preferences',expect.objectContaining({p_auth_user_id:'owner-a',p_revision:0,p_phone:'+50499999999'}));const b=await r.json();expect(b.profile.phoneVerified).toBe(false);expect(JSON.stringify(b)).not.toMatch(/owner-a|authUserId|marketingConsent/);expect(r.headers.get('cache-control')).toContain('no-store');});
 it('isolates reads to the verified user and strips unknown returned columns',async()=>{h.rpc.mockResolvedValue({data:[{display_name:'A',revision:0,secret:'hidden'}],error:null});const r=await GET(req());expect(h.rpc).toHaveBeenCalledWith('get_gaming_member_profile_preferences',{p_auth_user_id:'owner-a'});expect(JSON.stringify(await r.json())).not.toContain('hidden');});
 it('rejects stale revision and database failure without exposing raw errors',async()=>{h.rpc.mockResolvedValue({data:null,error:{code:'40001',message:'sensitive'}});const r=await PATCH(req());expect(r.status).toBe(409);expect(await r.text()).not.toContain('sensitive');h.rpc.mockResolvedValue({data:null,error:{code:'any'}});expect((await PATCH(req())).status).toBe(503);});
 it('does not send invalid input to the database',async()=>{expect((await PATCH(req({...input,age:-1}))).status).toBe(400);expect(h.rpc).not.toHaveBeenCalled();});
});
it('the older form cleans and refuses names the same way',()=>{
 expect(parseProfileInput({...input,displayName:'\u2068Ana\u2069'}).displayName).toBe('Ana');
 expect(()=>parseProfileInput({...input,displayName:'\u200e'})).toThrow('Invalid displayName');
});
