import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { hasVerifiedEmail } from '../lib/gaming/emailOwnership';
import { validRegistration, limitedIdentityBody, registerQuickAccount, verifyEmailOwnership } from '../lib/gaming/quickEntry';
import { triviaHostAccess, guardTriviaPlayer } from '../lib/gaming/triviaAccess';
const m=vi.hoisted(()=>({ user: null as any, tables: {} as Record<string, any>, quota:true, create:vi.fn(), verify:vi.fn(), update:vi.fn(), profile:vi.fn() }));
vi.mock('../lib/gaming/createGamingMember',()=>({createGamingMember:(...args: unknown[])=>m.profile(...args)}));
vi.mock('@supabase/supabase-js',()=>({createClient:()=>({
 auth:{getUser:async()=>({data:{user:m.user},error:null}),admin:{createUser:(...a:unknown[])=>m.create(...a),updateUserById:(...a:unknown[])=>m.update(...a)},verifyOtp:(...a:unknown[])=>m.verify(...a)},
 rpc:async()=>({data:m.quota,error:null}),
 from:(name:string)=>{const q:any={};for(const op of ['select','eq','is','limit'])q[op]=()=>q;q.maybeSingle=async()=>m.tables[name]??{data:null,error:null};return q;}
})}));
const req=(body:unknown,headers:Record<string,string>={})=>new Request('http://localhost/api/test',{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
const legacy={id:'u1',email:'one@example.test',email_confirmed_at:'2026-12-16',app_metadata:{}};
beforeEach(()=>{vi.clearAllMocks();vi.stubEnv('SUPABASE_URL','http://127.0.0.1:1234');vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','synthetic-test-key');vi.stubEnv('URBANO_QUICK_ENTRY','enabled');m.user=legacy;m.tables={};m.quota=true;m.create.mockResolvedValue({data:{user:legacy},error:null});m.profile.mockResolvedValue({});});
afterEach(()=>{vi.unstubAllEnvs();});
describe('email ownership is separate from quick-entry Auth confirmation',()=>{
 it('preserves confirmation evidence of legacy accounts',()=>expect(hasVerifiedEmail(legacy)).toBe(true));
 it('does not treat an admin-confirmed quick account as verified',()=>expect(hasVerifiedEmail({...legacy,app_metadata:{urbano_quick_entry:true}})).toBe(false));
 it('accepts server proof only for the current exact email',()=>{expect(hasVerifiedEmail({...legacy,app_metadata:{urbano_quick_entry:true,urbano_verified_email:'one@example.test'}})).toBe(true);expect(hasVerifiedEmail({...legacy,email:'changed@example.test',app_metadata:{urbano_quick_entry:true,urbano_verified_email:'one@example.test'}})).toBe(false);});
 it('does not accept editable user_metadata as proof',()=>expect(hasVerifiedEmail({...legacy,app_metadata:{urbano_quick_entry:true},user_metadata:{urbano_verified_email:'one@example.test'}} as any)).toBe(false));
});
describe('registration',()=>{
 it.each([['bad','Password1234'],['a@b.test','short1'],['a@b.test','lettersOnlyLong'],['a@b.test','1'.repeat(140)]])('rejects invalid email/password', (email,password)=>expect(validRegistration(email,password)).toBe(false));
 it('rejects cross-origin writes before parsing',async()=>expect(limitedIdentityBody(req({}, {origin:'https://other.test'}))).rejects.toThrow('INVALID_REQUEST'));
 it('rejects oversized bodies',async()=>expect(limitedIdentityBody(req({x:'a'.repeat(9000)}))).rejects.toThrow());
 it('rate limits before calling privileged Auth',async()=>{m.quota=false;expect((await registerQuickAccount(req({email:'one@example.test',password:'Password1234'}))).status).toBe(429);expect(m.create).not.toHaveBeenCalled();});
 it('creates the canonical Auth identity with server-controlled unverified evidence',async()=>{expect((await registerQuickAccount(req({email:'ONE@example.test',password:'Password1234',verified:true,role:'admin'}))).status).toBe(201);expect(m.create).toHaveBeenCalledWith({email:'one@example.test',password:'Password1234',email_confirm:true,app_metadata:{urbano_quick_entry:true,urbano_verified_email:null}});expect(m.profile).toHaveBeenCalledTimes(1);});
 it('never updates existing identities or passwords when creation is rejected',async()=>{m.create.mockResolvedValue({data:{user:null},error:{message:'already exists'}});expect((await registerQuickAccount(req({email:'one@example.test',password:'Password1234'}))).status).toBe(400);expect(m.update).not.toHaveBeenCalled();expect(m.profile).not.toHaveBeenCalled();});
 it('keeps registration unavailable until explicitly enabled',async()=>{delete process.env.URBANO_QUICK_ENTRY;expect((await registerQuickAccount(req({}))).status).toBe(503);expect(m.create).not.toHaveBeenCalled();});
 it('does not record ownership from a bad one-time code',async()=>{m.verify.mockResolvedValue({data:{},error:{}});expect((await verifyEmailOwnership(req({email:'one@example.test',code:'123456'}))).status).toBe(400);expect(m.update).not.toHaveBeenCalled();});
 it('records ownership after the provider proves possession',async()=>{const user={...legacy,app_metadata:{urbano_quick_entry:true}};m.verify.mockResolvedValue({data:{user,session:{access_token:'own',refresh_token:'own-refresh'}},error:null});m.update.mockResolvedValue({error:null});expect((await verifyEmailOwnership(req({email:'one@example.test',code:'123456'}))).status).toBe(200);expect(m.update).toHaveBeenCalledWith('u1',{app_metadata:{urbano_quick_entry:true,urbano_verified_email:'one@example.test'}});});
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
