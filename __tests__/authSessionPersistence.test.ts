import { afterEach, describe, expect, it } from "vitest";
import { createClient, NavigatorLockAcquireTimeoutError } from "@supabase/supabase-js";
import { JSDOM } from "./helpers/authBrowser";
import { readFileSync } from "node:fs";

// The installed real SDK, actual Web Storage and application adapter. Every HTTP request is a synthetic fetch double.
// Closing/reopening is simulated by a new DOM+SDK with the previous origin's synthetic storage snapshot.
const source = readFileSync("public/urbanoAuth.js", "utf8");
const cleanup: Array<() => void> = [];
afterEach(() => cleanup.splice(0).forEach((f) => f()));
const uid = '00000000-0000-4000-8000-000000000001';
const account = { id: uid, email: 'synthetic@example.test', aud: 'authenticated', role: 'authenticated', email_confirmed_at: '2026-01-01T00:00:00Z', app_metadata: {}, user_metadata: {}, identities: [], created_at: '2026-01-01T00:00:00Z' };
const jwt = () => [Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'), Buffer.from(JSON.stringify({ sub: uid, exp: Math.floor(Date.now() / 1000) + 3600, role: 'authenticated' })).toString('base64url'), 'synthetic-signature'].join('.');
const origins = new Map<string, Record<string, string>>();

async function browser(origin: string, snapshot: Record<string, string> = {}, updateResponse?: { status: number; body: unknown }) {
  const dom = new JSDOM('<body></body>', { url: origin, runScripts: 'outside-only' });
  const w = dom.window as any;
  Object.entries(snapshot).forEach(([k, v]) => w.localStorage.setItem(k, v));
  const clients: any[] = [];
  const hits = { password: 0, refresh: 0, member: 0, writes: 0, recover: 0, verifyRecovery: 0, passwordUpdate: 0 };
  let rejectRefresh = false;
  const fakeFetch = async (input: any, init: any = {}) => {
    const u = new URL(typeof input === 'string' ? input : input.url);
    const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (u.pathname === '/auth/v1/token') {
      const grant = u.searchParams.get('grant_type');
      if (grant === 'refresh_token') { hits.refresh++; if (rejectRefresh) return response({ error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' }, 400); }
      else if (grant === 'password') hits.password++;
      else throw new Error('Unexpected grant');
      return response({ access_token: jwt(), token_type: 'bearer', expires_in: 3600, refresh_token: 'synthetic-refresh-' + hits.refresh, user: account });
    }
    if (u.pathname === '/auth/v1/logout') return response({});
    if (u.pathname === '/auth/v1/recover') { hits.recover++; expect(JSON.parse(init.body)).toEqual({ email: account.email, code_challenge: null, code_challenge_method: null, gotrue_meta_security: {} }); return response({}); }
    if (u.pathname === '/auth/v1/verify') {
      hits.verifyRecovery++;
      expect(JSON.parse(init.body)).toMatchObject({ type: 'recovery', email: account.email, token: '654321' });
      return response({ access_token: jwt(), token_type: 'bearer', expires_in: 3600, refresh_token: 'synthetic-recovery', user: account });
    }
    if (u.pathname === '/auth/v1/user') {
      if (init.method === 'PUT') {
        hits.passwordUpdate++; expect(JSON.parse(init.body)).toMatchObject({ password: 'new-synthetic-password-1' });
        if (updateResponse) return response(updateResponse.body, updateResponse.status);
      }
      return response(account);
    }
    hits.writes++; throw new Error('Unexpected SDK HTTP request');
  };
  w.supabase = { NavigatorLockAcquireTimeoutError, createClient(url: string, key: string, options: any) {
    const client = createClient(url, key, { ...options, global: { fetch: fakeFetch as typeof fetch } });
    clients.push(client); return client;
  } };
  w.fetch = async (url: string, init: any = {}) => {
    if (url === '/api/gaming/config') return { ok: true, json: async () => ({ supabaseUrl: 'http://127.0.0.1:1', supabaseAnonKey: 'synthetic-key' }) };
    if (url === '/api/gaming/auth-methods') return { ok: true, json: async () => ({ email: true, phone: false }) };
    if (url === '/api/gaming/member' && !init.method) { hits.member++; return { ok: true, json: async () => ({ gamingMember: { gamingMemberId: 'synthetic-gm', displayName: 'Synthetic' } }) }; }
    hits.writes++; throw new Error('Unexpected application HTTP request');
  };
  w.eval(source + '\nwindow.testAuth = UrbanoAuth;');
  const save = () => Object.fromEntries(Array.from({ length: w.localStorage.length }, (_, i) => { const k = w.localStorage.key(i); return [k, w.localStorage.getItem(k)]; })) as Record<string, string>;
  const stop = () => { clients.forEach((c) => { c.auth.stopAutoRefresh(); c.auth.subscription?.unsubscribe?.(); }); dom.window.close(); };
  cleanup.push(stop);
  return { api: w.testAuth, hits, clients, save, stop, set rejectRefresh(v: boolean) { rejectRefresh = v; } };
}

describe('real SDK browser session persistence against synthetic transport', () => {
  it.each([
    { name: 'incomplete success', status: 200, body: {}, kind: 'uncertain' },
    { name: 'different identity', status: 200, body: { ...account, id: '00000000-0000-4000-8000-000000000002' }, kind: 'uncertain' },
    { name: 'invalid session', status: 401, body: { error_code: 'bad_jwt', message: 'private provider detail' }, kind: 'session' },
    { name: 'reauthentication required', status: 400, body: { error_code: 'reauthentication_needed', message: 'private provider detail' }, kind: 'session' },
    { name: 'uncertain server failure', status: 503, body: { message: 'private provider detail' }, kind: 'uncertain' },
    { name: 'generic validation failure', status: 422, body: { error_code: 'validation_failed', message: 'private provider detail' }, kind: 'uncertain' },
    { name: 'explicit weak password', status: 422, body: { error_code: 'weak_password', message: 'private provider detail' }, kind: 'policy' },
    { name: 'explicit same password', status: 422, body: { error_code: 'same_password', message: 'private provider detail' }, kind: 'policy' },
  ])('real SDK update response classification: $name', async ({ status, body, kind }) => {
    const h = await browser('https://public.example.test', {}, { status, body });
    await h.api.requestPasswordRecovery(account.email); await h.api.verifyPasswordRecovery('654321');
    const result = await h.api.setRecoveredPassword('new-synthetic-password-1');
    expect(result).toMatchObject({ status: 'error', kind });
    expect(result.message).not.toContain('private provider');
    expect(h.hits.passwordUpdate).toBe(1); expect(h.save()).toEqual({});
    expect((await h.api.setRecoveredPassword('new-synthetic-password-1')).kind).toBe(kind === 'policy' ? 'policy' : 'proof');
    expect(h.hits.passwordUpdate).toBe(kind === 'policy' ? 2 : 1);
    expect(h.hits).toMatchObject({ member: 0, writes: 0 });
  });
  it('retains a session across page reload and browser reopen on the same origin; singleton per page', async () => {
    const first = await browser('https://public.example.test');
    await Promise.all([first.api.getState(), first.api.getState()]);
    expect(first.clients).toHaveLength(1);
    expect((await first.api.signInWithPassword(account.email, 'synthetic-password-1')).status).toBe('authenticated');
    const stored = first.save(); expect(Object.keys(stored)).toHaveLength(1);
    origins.set('public', stored); first.stop();
    const reload = await browser('https://public.example.test', origins.get('public'));
    expect((await reload.api.getState()).authUserId).toBe(uid); expect(reload.hits.password).toBe(0);
    const reopened = await browser('https://public.example.test', reload.save());
    expect((await reopened.api.getState()).authUserId).toBe(uid); expect(reopened.hits.password).toBe(0);
    expect(reopened.hits.writes).toBe(0);
  });
  it('different deployment origins cannot see the public origin session', async () => {
    const publicPage = await browser('https://public.example.test'); await publicPage.api.signInWithPassword(account.email, 'synthetic-password-1');
    expect(Object.keys(publicPage.save())).toHaveLength(1);
    const protectedPage = await browser('https://unique-deployment.example.test');
    expect(await protectedPage.api.getState()).toEqual({ status: 'unauthenticated' });
    expect(protectedPage.hits.member).toBe(0);
    expect((await publicPage.api.getState()).authUserId).toBe(uid);
  });
  it('renews an expired stored session with the real SDK and no new password/code; signOut clears durable access', async () => {
    const first = await browser('https://public.example.test'); await first.api.signInWithPassword(account.email, 'synthetic-password-1');
    const storage = first.save(); first.stop();
    const key = Object.keys(storage)[0]; const value = JSON.parse(storage[key]); value.expires_at = Math.floor(Date.now() / 1000) - 60; storage[key] = JSON.stringify(value);
    const expired = await browser('https://public.example.test', storage);
    expect((await expired.api.getState()).status).toBe('authenticated'); expect(expired.hits.refresh).toBe(1); expect(expired.hits.password).toBe(0);
    await expired.api.signOut(); expect(await expired.api.getState()).toEqual({ status: 'unauthenticated' });
    const reopened = await browser('https://public.example.test', expired.save());
    expect(await reopened.api.getState()).toEqual({ status: 'unauthenticated' });
  });
  it('invalid refresh credentials are rejected, not bypassed or sent to protected member reads', async () => {
    const first = await browser('https://public.example.test'); await first.api.signInWithPassword(account.email, 'synthetic-password-1');
    const storage = first.save(); first.stop();
    const key = Object.keys(storage)[0]; const value = JSON.parse(storage[key]); value.expires_at = Math.floor(Date.now() / 1000) - 60; storage[key] = JSON.stringify(value);
    const expired = await browser('https://public.example.test', storage); expired.rejectRefresh = true;
    expect(await expired.api.getState()).toEqual({ status: 'unauthenticated' }); expect(expired.hits.refresh).toBe(1); expect(expired.hits.member).toBe(0); expect(expired.hits.writes).toBe(0);
  });
  it('actual SDK uses recover → recovery verification → getUser/updateUser, without persisting the proof or creating a Gaming profile', async () => {
    const h = await browser('https://public.example.test');
    expect(await h.api.requestPasswordRecovery(account.email)).toEqual({ status: 'sent' });
    expect(await h.api.verifyPasswordRecovery('654321')).toEqual({ status: 'verified' });
    expect(await h.api.setRecoveredPassword('new-synthetic-password-1')).toEqual({ status: 'updated' });
    expect(h.save()).toEqual({});
    expect(h.hits).toMatchObject({ recover: 1, verifyRecovery: 1, passwordUpdate: 1, member: 0, writes: 0 });
    expect(await h.api.getState()).toEqual({ status: 'unauthenticated' });
  });
});
