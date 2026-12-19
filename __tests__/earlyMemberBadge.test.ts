import { describe, it, expect, vi, beforeEach } from 'vitest';
import { earlyMemberEligibility } from '../lib/gaming/badges/earlyMember';
const calls=vi.hoisted(()=>({getUser:vi.fn(),create:vi.fn(),from:vi.fn()}));
vi.mock('@supabase/supabase-js',()=>({createClient:(...args:unknown[])=>{calls.create(...args);return {auth:{getUser:calls.getUser},from:calls.from};}}));
import {GET} from '../app/api/gaming/member/badges/route';
beforeEach(()=>{vi.clearAllMocks();vi.stubEnv('SUPABASE_URL','http://127.0.0.1:47902');vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY','synthetic');vi.stubEnv('URBANO_EARLY_MEMBER_CUTOFF_AT','');vi.stubEnv('GAMING_ADMIN_PORTAL_OWNER_AUTH_USER_ID','synthetic-owner');calls.from.mockReturnValue({select:()=>({eq:async()=>({data:[],error:null})})});});
const verified=(created='2026-01-01T00:00:00Z')=>({data:{user:{id:'synthetic-user',created_at:created,email_confirmed_at:'2026-01-01T00:00:01Z',is_anonymous:false}},error:null});
describe('Early Member eligibility',()=>{
 it('includes existing and newly created accounts while enrollment is open',()=>{
  for(const date of ['2020-01-01T00:00:00Z','2026-12-17T00:00:00Z'])expect(earlyMemberEligibility(date,undefined,Date.parse('2026-12-18')).eligible).toBe(true);
 });
 it('retains earlier badges after the launch cutoff and excludes later signups',()=>{
  expect(earlyMemberEligibility('2026-01-01','2027-01-01',Date.parse('2027-02-01'))).toMatchObject({eligible:true,enrollmentOpen:false});
  expect(earlyMemberEligibility('2027-01-01','2027-01-01',Date.parse('2027-02-01')).eligible).toBe(false);
 });
 it('does not award from malformed dates, future creation dates or invalid configuration',()=>{
  expect(()=>earlyMemberEligibility('bad',undefined)).toThrow();expect(()=>earlyMemberEligibility('2099-01-01',undefined)).toThrow();expect(()=>earlyMemberEligibility('2026-01-01','bad')).toThrow();
 });
});
describe('private badge route',()=>{
 it('rejects missing/malformed authentication before constructing a client',async()=>{
  for(const header of ['', 'Basic abc', 'Bearer a b']){const response=await GET(new Request('http://local/api',{headers:header?{authorization:header}:{}}));expect(response.status).toBe(401);expect(response.headers.get('cache-control')).toContain('no-store');}
  expect(calls.create).not.toHaveBeenCalled();
 });
 it('asks Auth afresh and never returns a badge for a rejected session',async()=>{
  calls.getUser.mockResolvedValue({data:{user:null},error:new Error('rejected')});
  const response=await GET(new Request('http://local/api',{headers:{authorization:'Bearer synthetic-invalid'}}));expect(response.status).toBe(401);expect(calls.getUser).toHaveBeenCalledTimes(1);
 });
 it('returns only the authenticated account badge; no XP, role or Lifestyle card',async()=>{
  calls.getUser.mockResolvedValue(verified());const response=await GET(new Request('http://local/api?auth_user_id=someone-else',{headers:{authorization:'Bearer synthetic'}}));const body=await response.json();
  expect(response.status).toBe(200);expect(body.badges).toEqual([{id:'urbano-early-member',name:'Early Member'}]);expect(JSON.stringify(body)).not.toMatch(/synthetic-user|someone-else|role|globalXp/);expect(response.headers.get('vary')).toBe('Authorization');
  const options=calls.create.mock.calls[0][2] as any;const original=global.fetch;global.fetch=vi.fn().mockResolvedValue(new Response('{}'));await options.global.fetch('http://127.0.0.1/auth',{});expect(global.fetch).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({cache:'no-store'}));global.fetch=original;
 });
 it('does not award anonymous or unconfirmed identities',async()=>{
  for(const user of [{...verified().data.user,is_anonymous:true},{...verified().data.user,email_confirmed_at:null}]){calls.getUser.mockResolvedValue({data:{user},error:null});expect((await GET(new Request('http://local/api',{headers:{authorization:'Bearer synthetic'}}))).status).toBe(401);}
 });
 it('fails closed on unavailable Auth or invalid campaign configuration',async()=>{
  calls.getUser.mockRejectedValueOnce(new Error('offline'));expect((await GET(new Request('http://local/api',{headers:{authorization:'Bearer synthetic'}}))).status).toBe(503);
  calls.getUser.mockResolvedValue(verified());vi.stubEnv('URBANO_EARLY_MEMBER_CUTOFF_AT','invalid');expect((await GET(new Request('http://local/api',{headers:{authorization:'Bearer synthetic'}}))).status).toBe(503);
 });
});
