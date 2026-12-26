import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { hasVerifiedEmail } from '../lib/gaming/emailOwnership';
import { validRegistration, limitedIdentityBody, registerQuickAccount, verifyEmailOwnership } from '../lib/gaming/quickEntry';
import { publishedEntry } from '../lib/gaming/legal/documents';
import { currentLegalRegistry } from '../lib/gaming/legal/httpLegal';
import { GamingDisplayNameTakenError } from '../lib/gaming/types';
import { triviaHostAccess, guardTriviaPlayer } from '../lib/gaming/triviaAccess';
const m=vi.hoisted(()=>({ user: null as any, tables: {} as Record<string, any>, quota:true, create:vi.fn(), verify:vi.fn(), update:vi.fn(), profile:vi.fn(), accept:vi.fn(), rpc:vi.fn(), remove:vi.fn() }));
vi.mock('../lib/gaming/legal/httpLegal',async(original)=>({...await original<typeof import('../lib/gaming/legal/httpLegal')>(),buildLegalRepo:()=>({recordAcceptance:(...args: unknown[])=>m.accept(...args)})}));
vi.mock('../lib/gaming/createGamingMember',()=>({createGamingMember:(...args: unknown[])=>m.profile(...args)}));
vi.mock('@supabase/supabase-js',()=>({createClient:()=>({
 auth:{getUser:async()=>({data:{user:m.user},error:null}),admin:{createUser:(...a:unknown[])=>m.create(...a),updateUserById:(...a:unknown[])=>m.update(...a),deleteUser:(...a:unknown[])=>m.remove(...a)},verifyOtp:(...a:unknown[])=>m.verify(...a)},
 rpc:(...a:unknown[])=>m.rpc(...a),
 from:(name:string)=>{const q:any={};for(const op of ['select','eq','is','limit'])q[op]=()=>q;q.maybeSingle=async()=>m.tables[name]??{data:null,error:null};return q;}
})}));
const req=(body:unknown,headers:Record<string,string>={})=>new Request('http://localhost/api/test',{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
const legacy={id:'u1',email:'one@example.test',email_confirmed_at:'2026-12-16',app_metadata:{}};
beforeEach(()=>{vi.clearAllMocks();m.remove.mockResolvedValue({data:{},error:null});vi.stubEnv('SUPABASE_URL','http://127.0.0.1:1234');vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','synthetic-test-key');vi.stubEnv('URBANO_QUICK_ENTRY','enabled');m.user=legacy;m.tables={};m.quota=true;m.create.mockResolvedValue({data:{user:legacy},error:null});m.profile.mockResolvedValue({gamingMemberId:'m1',displayName:'Ana.Lopez'});m.accept.mockResolvedValue({});m.rpc.mockImplementation(async(name:string)=>({data:name==='consume_urbano_identity_quota'?m.quota:true,error:null}));});
afterEach(()=>{vi.unstubAllEnvs();});
describe('email ownership is separate from quick-entry Auth confirmation',()=>{
 it('preserves confirmation evidence of legacy accounts',()=>expect(hasVerifiedEmail(legacy)).toBe(true));
 it('does not treat an admin-confirmed quick account as verified',()=>expect(hasVerifiedEmail({...legacy,app_metadata:{urbano_quick_entry:true}})).toBe(false));
 it('accepts server proof only for the current exact email',()=>{expect(hasVerifiedEmail({...legacy,app_metadata:{urbano_quick_entry:true,urbano_verified_email:'one@example.test'}})).toBe(true);expect(hasVerifiedEmail({...legacy,email:'changed@example.test',app_metadata:{urbano_quick_entry:true,urbano_verified_email:'one@example.test'}})).toBe(false);});
 it('does not accept editable user_metadata as proof',()=>expect(hasVerifiedEmail({...legacy,app_metadata:{urbano_quick_entry:true},user_metadata:{urbano_verified_email:'one@example.test'}} as any)).toBe(false));
});
const current=(key:'ACCOUNT_TERMS'|'PRIVACY_NOTICE')=>publishedEntry(currentLegalRegistry(),key,{kind:'GLOBAL'})!;
const accepted=()=>(['ACCOUNT_TERMS','PRIVACY_NOTICE'] as const).map(key=>({documentKey:key,documentVersion:current(key).version,contentSha256:current(key).sha256}));
const signup=(over:Record<string,unknown>={})=>({email:'ONE@example.test',password:'Password1234',displayName:'  Ana.Lopez ',sex:'female',birthDate:'1995-03-09',acceptances:accepted(),...over});
const register=(over:Record<string,unknown>={})=>registerQuickAccount(req(signup(over)));
const called=(name:string)=>m.rpc.mock.calls.filter(call=>call[0]===name).map(call=>call[1]);
describe('registration',()=>{
 it.each([['bad','Password1234'],['a@b.test','short1'],['a@b.test','lettersOnlyLong'],['a@b.test','1'.repeat(140)]])('rejects invalid email/password', (email,password)=>expect(validRegistration(email,password)).toBe(false));
 it('rejects cross-origin writes before parsing',async()=>expect(limitedIdentityBody(req({}, {origin:'https://other.test'}))).rejects.toThrow('INVALID_REQUEST'));
 it('rejects oversized bodies',async()=>expect(limitedIdentityBody(req({x:'a'.repeat(9000)}))).rejects.toThrow());
 it('rate limits before calling privileged Auth',async()=>{m.quota=false;expect((await register()).status).toBe(429);expect(m.create).not.toHaveBeenCalled();});
 it('creates the canonical Auth identity with server-controlled unverified evidence',async()=>{expect((await register({verified:true,role:'admin'})).status).toBe(201);expect(m.create).toHaveBeenCalledWith({email:'one@example.test',password:'Password1234',email_confirm:true,app_metadata:{urbano_quick_entry:true,urbano_verified_email:null}});expect(m.profile).toHaveBeenCalledTimes(1);});
 it('never updates existing identities or passwords when creation is rejected',async()=>{m.create.mockResolvedValue({data:{user:null},error:{message:'already exists'}});expect((await register()).status).toBe(400);expect(m.create).toHaveBeenCalledTimes(1);expect(m.update).not.toHaveBeenCalled();expect(m.profile).not.toHaveBeenCalled();});
 it('keeps registration unavailable until explicitly enabled',async()=>{delete process.env.URBANO_QUICK_ENTRY;expect((await registerQuickAccount(req({}))).status).toBe(503);expect(m.create).not.toHaveBeenCalled();});
 it('does not record ownership from a bad one-time code',async()=>{m.verify.mockResolvedValue({data:{},error:{}});expect((await verifyEmailOwnership(req({email:'one@example.test',code:'123456'}))).status).toBe(400);expect(m.update).not.toHaveBeenCalled();});
 it('records ownership after the provider proves possession',async()=>{const user={...legacy,app_metadata:{urbano_quick_entry:true}};m.verify.mockResolvedValue({data:{user,session:{access_token:'own',refresh_token:'own-refresh'}},error:null});m.update.mockResolvedValue({error:null});expect((await verifyEmailOwnership(req({email:'one@example.test',code:'123456'}))).status).toBe(200);expect(m.update).toHaveBeenCalledWith('u1',{app_metadata:{urbano_quick_entry:true,urbano_verified_email:'one@example.test'}});});
});
describe('what the sign-up form asks',()=>{
 it('saves the chosen name, both acceptances and the two personal details',async()=>{
  const response=await register();expect(response.status).toBe(201);expect(await response.json()).toEqual({created:true,pending:[]});
  expect(m.profile.mock.calls[0].slice(1)).toEqual(['u1','Ana.Lopez']);
  expect(m.accept.mock.calls.map(call=>call[0])).toEqual((['ACCOUNT_TERMS','PRIVACY_NOTICE'] as const).map(key=>({gamingMemberId:'m1',documentKey:key,documentVersion:current(key).version,contentSha256:current(key).sha256,actType:key==='ACCOUNT_TERMS'?'ACCEPTANCE':'READ_ACKNOWLEDGMENT',scopeMatchId:null,ageDeclared18:null,locale:current(key).locale,source:'PRE_PARTICIPATION'})));
  expect(called('update_gaming_member_profile_preferences_v2')).toEqual([{p_auth_user_id:'u1',p_display_name:'Ana.Lopez',p_phone:null,p_favorite_teams:[],p_favorite_food:null,p_sex:'female',p_birth_date:'1995-03-09',p_music_genres:[],p_game_categories:[],p_favorite_games:null,p_revision:0}]);
  expect(called('is_gaming_display_name_available')).toEqual([{p_display_name:'Ana.Lopez'}]);
 });
 it.each([['no name',{displayName:'   '}],['a name nobody can see',{displayName:'\u200e\u00ad'}],['a name of 41',{displayName:'a'.repeat(41)}]])('refuses %s, naming the name, before anything is created or counted',async(_,change)=>{
  const response=await register(change);expect(response.status).toBe(400);expect(await response.json()).toEqual({code:'INVALID_NAME'});
  expect(m.create).not.toHaveBeenCalled();expect(m.rpc).not.toHaveBeenCalled();
 });
 it.each([['no gender',{sex:''}],['a gender the form does not offer',{sex:'other'}],['no date',{birthDate:''}],['a date that has not come',{birthDate:'2999-01-01'}],['a date that does not exist',{birthDate:'2001-02-30'}],['nothing accepted',{acceptances:[]}],['only the terms',{acceptances:'terms only'}]])('refuses %s before anything is created or counted',async(_,change)=>{
  const over=change as Record<string,unknown>,body=over.acceptances==='terms only'?{acceptances:accepted().slice(0,1)}:over;
  const response=await register(body);expect(response.status).toBe(400);expect(await response.json()).toEqual({code:'INVALID_REGISTRATION'});
  expect(m.create).not.toHaveBeenCalled();expect(m.rpc).not.toHaveBeenCalled();
 });
 it('refuses an acceptance of a text that is no longer the current one',async()=>{
  const response=await register({acceptances:accepted().map(entry=>({...entry,documentVersion:'2000-01-01.1'}))});
  expect(response.status).toBe(409);expect(await response.json()).toEqual({code:'LEGAL_DOCUMENT_STALE'});expect(m.create).not.toHaveBeenCalled();
 });
 it.each([['Ana López','DISPLAY_NAME_FORMAT'],['ElPuto','NAME_NOT_ALLOWED'],['admin','NAME_NOT_ALLOWED']])('refuses the username %j with %s before anything is created or counted',async(displayName,code)=>{
  const response=await register({displayName});
  expect(response.status).toBe(400);expect(await response.json()).toEqual({code});expect(m.create).not.toHaveBeenCalled();expect(m.rpc).not.toHaveBeenCalled();
 });
 it('refuses a name that is taken without creating an account or using up a sign-up attempt',async()=>{
  m.rpc.mockImplementation(async(name:string)=>({data:name==='is_gaming_display_name_available'?false:true,error:null}));
  const response=await register();expect(response.status).toBe(409);expect(await response.json()).toEqual({code:'DISPLAY_NAME_TAKEN'});
  expect(m.create).not.toHaveBeenCalled();expect(called('consume_urbano_identity_quota')).toHaveLength(2);
 });
 it('registers while the database has no name check yet, and stops when the check itself fails',async()=>{
  const answer=(error:unknown)=>m.rpc.mockImplementation(async(name:string)=>name==='is_gaming_display_name_available'?{data:null,error}:{data:true,error:null});
  answer({code:'PGRST202'});expect((await register()).status).toBe(201);
  m.create.mockClear();answer({code:'57014'});expect((await register()).status).toBe(503);expect(m.create).not.toHaveBeenCalled();
 });
 it('takes the new account back when the name is lost at the last moment, so the same form can be sent again',async()=>{
  const log=vi.spyOn(console,'error').mockImplementation(()=>{});m.profile.mockRejectedValue(new GamingDisplayNameTakenError());
  const response=await register();expect(response.status).toBe(409);expect(await response.json()).toEqual({code:'DISPLAY_NAME_TAKEN'});
  expect(m.remove.mock.calls).toEqual([['u1']]);expect(m.accept).not.toHaveBeenCalled();expect(log.mock.calls.flat().join(' ')).not.toMatch(/example|Ana/);log.mockRestore();
 });
 it('does the same when the name cannot be saved, and keeps the account only if it cannot be taken back',async()=>{
  const log=vi.spyOn(console,'error').mockImplementation(()=>{});m.profile.mockRejectedValue(new Error('down'));
  const failed=await register();expect(failed.status).toBe(503);expect(m.remove.mock.calls).toEqual([['u1']]);
  m.remove.mockResolvedValue({data:null,error:{message:'down'}});
  const kept=await register();expect(kept.status).toBe(201);expect(await kept.json()).toEqual({created:true,pending:['displayName','acceptances','profile']});log.mockRestore();
 });
 it('takes out what is not part of the name before asking whether it is free',async()=>{
  expect((await register({displayName:'\u202eanul'})).status).toBe(201);
  expect(m.rpc).toHaveBeenCalledWith('is_gaming_display_name_available',{p_display_name:'anul'});
 });
 it('saves on a second try after a passing failure, and takes a revision conflict there as already saved',async()=>{
  const log=vi.spyOn(console,'error').mockImplementation(()=>{});
  for(const second of [null,{code:'40001'}]){
   let writes=0;m.accept.mockRejectedValueOnce(new Error('down'));
   m.rpc.mockImplementation(async(name:string)=>({data:true,error:name==='update_gaming_member_profile_preferences_v2'?(writes++===0?{code:'08006'}:second):null}));
   expect(await (await register()).json()).toEqual({created:true,pending:[]});expect(writes).toBe(2);
  }
  log.mockRestore();
 });
 it('keeps the account when an acceptance or the details cannot be saved, and says which',async()=>{
  const log=vi.spyOn(console,'error').mockImplementation(()=>{});m.accept.mockRejectedValue(new Error('down'));
  expect(await (await register()).json()).toEqual({created:true,pending:['acceptances']});
  m.accept.mockResolvedValue({});m.rpc.mockImplementation(async(name:string)=>({data:true,error:name==='update_gaming_member_profile_preferences_v2'?{code:'P0001'}:null}));
  expect(await (await register()).json()).toEqual({created:true,pending:['profile']});log.mockRestore();
 });
});
describe('Trivia authority and account-owned seats',()=>{
 it('rejects unauthenticated organizers',async()=>expect((await triviaHostAccess(req({})))?.status).toBe(401));
 it('a new authenticated account has no hosting permission',async()=>{m.tables.gaming_members={data:{gaming_member_id:'m1'},error:null};expect((await triviaHostAccess(req({}, {authorization:'Bearer valid'})))?.status).toBe(403);});
 it('a grant is insufficient without verified email',async()=>{m.user={...legacy,app_metadata:{urbano_quick_entry:true}};expect((await triviaHostAccess(req({}, {authorization:'Bearer valid'})))?.status).toBe(403);});
 it('allows an approved organizer only for their own room',async()=>{m.tables={gaming_members:{data:{gaming_member_id:'m1'}},trivia_host_authorizations:{data:{expires_at:null}},gaming_room_owners:{data:{auth_user_id:'u1'}}};expect(await triviaHostAccess(req({}, {authorization:'Bearer valid'}),'s1')).toBeNull();m.tables.gaming_room_owners.data.auth_user_id='other';expect((await triviaHostAccess(req({}, {authorization:'Bearer valid'}),'s1'))?.status).toBe(403);});
 it('rejects an expired grant',async()=>{m.tables={gaming_members:{data:{gaming_member_id:'m1'}},trivia_host_authorizations:{data:{expires_at:'2000-01-01'}}};expect((await triviaHostAccess(req({}, {authorization:'Bearer valid'})))?.status).toBe(403);});
 it('refuses Guest answers in Trivia',async()=>{m.tables.sessions={data:{declared_capabilities:['TRIVIA']}};expect((await guardTriviaPlayer(req({}),'s1','seat'))?.status).toBe(401);});
 it('accepts an unverified account only on its own seat',async()=>{m.user={...legacy,app_metadata:{urbano_quick_entry:true}};m.tables={sessions:{data:{declared_capabilities:['TRIVIA']}},gaming_members:{data:{gaming_member_id:'m1'}},participants:{data:{gaming_member_id:'m1'}}};expect(await guardTriviaPlayer(req({}, {'x-urbano-authorization':'Bearer valid'}),'s1','seat')).toBeNull();m.tables.participants.data.gaming_member_id='other';expect((await guardTriviaPlayer(req({}, {'x-urbano-authorization':'Bearer valid'}),'s1','seat'))?.status).toBe(403);});
 it('preserves Guest rules of unrelated Session games',async()=>{m.tables.sessions={data:{declared_capabilities:['DUEL']}};expect(await guardTriviaPlayer(req({}),'s1','seat')).toBeNull();});
 it('fails closed when the authorization table cannot be read',async()=>{m.tables.gaming_members={error:{code:'unavailable'}};expect((await triviaHostAccess(req({}, {authorization:'Bearer valid'})))?.status).toBe(503);});
});
