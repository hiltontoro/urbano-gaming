import { afterEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "./helpers/authBrowser";
import { readFileSync } from "node:fs";

const authSource = readFileSync("public/urbanoAuth.js", "utf8");
const page = readFileSync("public/password.html", "utf8");
const pageSource = readFileSync("public/urbanoPassword.js", "utf8");
const i18n = readFileSync("public/urbanoI18n.js", "utf8");
const close: Array<() => void> = [];
afterEach(() => { close.splice(0).forEach((f) => f()); vi.restoreAllMocks(); });
const tick = async () => { for (let i = 0; i < 15; i++) await new Promise((r) => setTimeout(r, 0)); };

function harness(recoveryPage = false) {
  const dom = new JSDOM(recoveryPage ? page : '<header><button id="enter">Enter</button><span id="status"></span></header>', { url: "https://gaming.example.test/", runScripts: "outside-only" });
  close.push(() => dom.window.close());
  const w = dom.window as any;
  const accounts = new Map([['a@example.test', { id: 'A', password: 'synthetic-password-A1' }], ['b@example.test', { id: 'B', password: null as string | null }]]);
  const calls = { password: 0, otp: 0, create: 0, writes: 0, memberGet: 0, update: [] as string[], recovery: 0 };
  let normal: any = null;
  let profileStatus = 200;
  let profileMissing = false;
  let sessionError = false;
  let signOutError = false;
  let configError = false;
  let authError: any = null;
  let updateThrow = false;
  let updateError: any = null;
  let updateReply: any = undefined;
  let now = Date.now();
  let getUserGate: Promise<void> | null = null;
  const clients: Array<{ opts: any; state: any; emit: (e: string) => void }> = [];
  const user = (email: string) => ({ id: accounts.get(email)!.id, email });
  const session = (email: string) => ({ access_token: `synthetic-${accounts.get(email)!.id}`, user: user(email) });
  w.supabase = { createClient(_url: string, _key: string, opts: any) {
    const isolated = opts.auth.persistSession === false;
    const state = { session: isolated ? null : normal };
    const listeners: Array<(event: string, session: any) => void> = [];
    const emit = (event: string) => { if (!isolated) normal = state.session; listeners.forEach((f) => f(event, state.session)); };
    clients.push({ opts, state, emit });
    return { auth: {
      onAuthStateChange: (cb: any) => { listeners.push(cb); return { data: { subscription: { unsubscribe() {} } } }; },
      getSession: async () => ({ data: { session: state.session }, error: sessionError ? { status: 503 } : null }),
      signInWithPassword: async ({ email, password }: any) => {
        calls.password++;
        if (authError) return { data: {}, error: authError };
        if (!accounts.has(email) || !accounts.get(email)!.password || accounts.get(email)!.password !== password) return { data: {}, error: { status: 400, message: 'invalid credentials' } };
        state.session = session(email); emit('SIGNED_IN'); return { data: { session: state.session }, error: null };
      },
      signInWithOtp: async () => { calls.otp++; return { data: {}, error: null }; },
      resetPasswordForEmail: async () => { calls.recovery++; return { error: authError }; },
      verifyOtp: async ({ email, token, type }: any) => {
        if (!isolated || type !== 'recovery' || token !== '654321' || !accounts.has(email)) return { data: {}, error: { status: 403, message: 'expired' } };
        state.session = session(email); emit('PASSWORD_RECOVERY'); return { data: { session: state.session, user: state.session.user }, error: null };
      },
      getUser: async () => { if (getUserGate) await getUserGate; return { data: { user: state.session?.user ?? null }, error: null }; },
      updateUser: async ({ password }: any) => { calls.update.push(state.session?.user.id); if (updateThrow) throw new TypeError('synthetic lost response'); if (updateError) return { error: updateError }; accounts.get(state.session.user.email)!.password = password; return updateReply === undefined ? { data: { user: state.session.user }, error: null } : updateReply; },
      signOut: async () => { if (signOutError && !isolated) return { error: { status: 503 } }; state.session = null; emit('SIGNED_OUT'); return { error: null }; },
      signUp: async () => { calls.create++; throw new Error('Forbidden signUp'); },
    } };
  } };
  w.Date.now = () => now;
  w.fetch = async (url: string, init: any = {}) => {
    if (url === '/api/gaming/config') {
      if (configError) throw new TypeError('synthetic disconnected');
      return { ok: true, json: async () => ({ supabaseUrl: 'http://127.0.0.1:1', supabaseAnonKey: 'synthetic-anon' }) };
    }
    if (url === '/api/gaming/auth-methods') return { ok: true, json: async () => ({ email: true, phone: false }) };
    if (url === '/api/gaming/member' && (!init.method || init.method === 'GET')) {
      calls.memberGet++; return { ok: profileStatus === 200, status: profileStatus, json: async () => ({ gamingMember: profileMissing ? null : { gamingMemberId: init.headers.Authorization.endsWith('A') ? 'gm-A' : 'gm-B', displayName: 'Synthetic' } }) };
    }
    calls.writes++; throw new Error('Forbidden protected write');
  };
  w.eval(i18n);
  w.eval(authSource + '\nwindow.testAuth = window.UrbanoAuth = UrbanoAuth;');
  if (recoveryPage) w.eval(pageSource);
  const api = w.testAuth;
  return { w, api, clients, calls, accounts,
    set profileStatus(v: number) { profileStatus = v; }, set profileMissing(v: boolean) { profileMissing = v; }, set configError(v: boolean) { configError = v; },
    set sessionError(v: boolean) { sessionError = v; }, set signOutError(v: boolean) { signOutError = v; },
    set authError(v: any) { authError = v; }, set updateThrow(v: boolean) { updateThrow = v; }, set updateError(v: any) { updateError = v; },
    set updateReply(v: any) { updateReply = v; },
    set now(v: number) { now = v; }, set getUserGate(v: Promise<void> | null) { getUserGate = v; },
    change(email: string | null) { clients[0].state.session = email ? session(email) : null; clients[0].emit(email ? 'SIGNED_IN' : 'SIGNED_OUT'); },
  };
}

describe('password entry and ownership, synthetic only', () => {
  it.each([
    ['missing result', null], ['missing data', { error: null }], ['missing user', { data: {}, error: null }],
    ['missing error disposition', { data: { user: { id: 'B' } } }],
    ['blank identity', { data: { user: { id: ' ' } }, error: null }],
    ['non-string identity', { data: { user: { id: 7 } }, error: null }],
    ['different identity', { data: { user: { id: 'A' } }, error: null }],
  ])('does not confirm an incomplete or mismatched update response: %s', async (_name, reply) => {
    const h = harness(); await h.api.requestPasswordRecovery('b@example.test'); await h.api.verifyPasswordRecovery('654321');
    h.updateReply = reply;
    const answer = await h.api.setRecoveredPassword('new-synthetic-password-1');
    expect(answer).toMatchObject({ status: 'error', kind: 'uncertain', messageKey: 'passwordRecovery.unconfirmed' });
    expect(answer.message).toContain('No lo vuelvas a enviar');
    expect((await h.api.setRecoveredPassword('new-synthetic-password-1')).kind).toBe('proof');
    expect(h.calls.update).toEqual(['B']);
    expect(h.w.localStorage.length).toBe(0); expect(h.w.sessionStorage.length).toBe(0);
  });
  it.each([
    { status: 401 }, { status: 403 }, { status: 400, code: 'session_not_found' },
    { status: 422, code: 'reauthentication_needed' }, { status: 422, code: 'reauth_nonce_missing' },
    { status: 422, code: 'reauthentication_not_valid' },
  ])('consumes recovery proof after an invalid session or reauthentication response: %j', async (error) => {
    const h = harness(); await h.api.requestPasswordRecovery('b@example.test'); await h.api.verifyPasswordRecovery('654321');
    h.updateError = { ...error, message: 'private provider detail' };
    const answer = await h.api.setRecoveredPassword('new-synthetic-password-1');
    expect(answer).toMatchObject({ status: 'error', kind: 'session', messageKey: 'passwordRecovery.verifyAgain' });
    expect(answer.message).not.toContain('private provider');
    h.updateError = null;
    expect((await h.api.setRecoveredPassword('new-synthetic-password-1')).kind).toBe('proof');
    expect(h.calls.update).toEqual(['B']);
  });
  it.each(['weak_password', 'same_password'])('only an explicit policy rejection allows correcting the same verified attempt: %s', async (code) => {
    const h = harness(); await h.api.requestPasswordRecovery('b@example.test'); await h.api.verifyPasswordRecovery('654321');
    h.updateError = { status: 422, code, message: 'private policy detail' };
    expect((await h.api.setRecoveredPassword('new-synthetic-password-1')).kind).toBe('policy');
    h.updateError = null;
    expect(await h.api.setRecoveredPassword('new-synthetic-password-1')).toEqual({ status: 'updated' });
    expect(h.calls.update).toEqual(['B', 'B']); // second send is explicit and follows a definite rejection
  });
  it('does not reinterpret a generic validation error as password policy', async () => {
    const h = harness(); await h.api.requestPasswordRecovery('b@example.test'); await h.api.verifyPasswordRecovery('654321');
    h.updateError = { status: 422, code: 'validation_failed', message: 'private detail' };
    expect((await h.api.setRecoveredPassword('new-synthetic-password-1')).kind).toBe('uncertain');
    expect((await h.api.setRecoveredPassword('new-synthetic-password-1')).kind).toBe('proof');
    expect(h.calls.update).toEqual(['B']);
  });
  it('does not send updateUser when the isolated recovery identity is no longer valid', async () => {
    const h = harness(); await h.api.requestPasswordRecovery('b@example.test'); await h.api.verifyPasswordRecovery('654321');
    h.clients[1].state.session = null;
    expect((await h.api.setRecoveredPassword('new-synthetic-password-1')).kind).toBe('session');
    expect((await h.api.setRecoveredPassword('new-synthetic-password-1')).kind).toBe('proof');
    expect(h.calls.update).toEqual([]);
  });
  it('logs in an existing account; wrong, missing-password and unknown accounts have identical errors and no writes', async () => {
    const h = harness();
    const incorrect = await h.api.signInWithPassword('a@example.test', 'wrong');
    expect(await h.api.signInWithPassword('b@example.test', 'wrong')).toEqual(incorrect);
    expect(await h.api.signInWithPassword('unknown@example.test', 'wrong')).toEqual(incorrect);
    expect(await h.api.signInWithPassword('a@example.test', 'synthetic-password-A1')).toMatchObject({ status: 'authenticated', authUserId: 'A' });
    expect(h.calls).toMatchObject({ create: 0, writes: 0, update: [] });
  });
  it('log in opens on the password screen straight away; the registration form never shows the log-in password field; no code is offered to log in', async () => {
    const h = harness(); const d = h.w.document;
    h.api.attachSignInButton(d.getElementById('enter'), d.getElementById('status'));
    await tick(); h.api.openSignIn({ mode: 'register' });
    // Create account: an email and a code that verifies it. No password yet (it is asked for after the code), and no old chooser.
    expect(d.querySelector('[data-send]')).not.toBeNull();
    expect(d.querySelector('[data-password]')).toBeNull(); expect(d.querySelector('[data-choose-password]')).toBeNull();
    d.querySelector('[data-switch-mode]').click();
    // "I already have an account": the password screen at once, with no step in between and no way to ask for a code.
    const pwd = d.querySelector('[data-password]');
    expect(pwd.type).toBe('password'); expect(pwd.autocomplete).toBe('current-password');
    expect(d.querySelector('[data-contact]')).not.toBeNull(); expect(d.querySelector('[data-password-submit]')).not.toBeNull();
    expect(d.querySelector('a[href="/password.html"]')).not.toBeNull();
    for (const gone of ['[data-choose-password]', '[data-password-back]', '[data-send]', '[data-code]', '[data-verify]']) expect(d.querySelector(gone), gone).toBeNull();
    // Create account again, and back: the password screen is not part of the registration form.
    d.querySelector('[data-switch-mode]').click();
    expect(d.querySelector('[data-password]')).toBeNull(); expect(d.querySelector('[data-send]')).not.toBeNull();
    expect(h.calls).toMatchObject({ otp: 0, create: 0, password: 0 });
  });
  it('the code API for log-in still exists and works, even though the panel no longer offers it; it never creates an account', async () => {
    const h = harness();
    expect(await h.api.requestCode({ channel: 'email', identifier: 'a@example.test', mode: 'login' })).toEqual({ status: 'sent' });
    expect(h.calls.otp).toBe(1); expect(h.calls.create).toBe(0);
  });
  it('logging in through the panel is a password sign-in: one request, no code, no account created, and the panel closes when it is approved', async () => {
    const h = harness(); const d = h.w.document;
    h.api.attachSignInButton(d.getElementById('enter'), d.getElementById('status'));
    await tick(); h.api.openSignIn({ mode: 'login' });
    d.querySelector('[data-contact]').value = 'a@example.test';
    d.querySelector('[data-password]').value = 'synthetic-password-A1';
    d.querySelector('[data-password-submit]').click(); await tick();
    expect(h.calls).toMatchObject({ password: 1, otp: 0, create: 0, writes: 0, update: [] });
    expect(d.querySelector('[data-urbano-signin-panel]').style.display).toBe('none');
    expect(d.querySelector('[data-urbano-signin-backdrop]').style.display).toBe('none');
    expect(d.getElementById('enter').textContent).toContain('Synthetic');
  });
  it('opening the other journey abandons the old one and starts the requested one at its first screen, keeping the typed address; asking for the one on screen leaves it as it is', async () => {
    const h = harness(); const d = h.w.document;
    h.api.attachSignInButton(d.getElementById('enter'), d.getElementById('status'));
    await tick(); h.api.openSignIn({ mode: 'login' });
    d.querySelector('[data-contact]').value = 'a@example.test'; d.querySelector('[data-contact]').dispatchEvent(new h.w.Event('input', { bubbles: true }));
    h.api.openSignIn({ mode: 'login' }); // already on screen: the journey is not abandoned and not sent back to the first choice
    expect(d.querySelector('[data-password]')).not.toBeNull(); expect(d.querySelector('[data-choose-login]')).toBeNull();
    expect(d.querySelector('[data-contact]').value).toBe('a@example.test');
    d.querySelector('[data-password]').value = 'half-typed-password'; d.querySelector('[data-password]').dispatchEvent(new h.w.Event('input', { bubbles: true }));
    h.api.openSignIn({ mode: 'register' });
    expect(d.querySelector('[data-send]')).not.toBeNull(); expect(d.querySelector('[data-password]')).toBeNull();
    expect(d.querySelector('[data-contact]').value).toBe('a@example.test');
    h.api.openSignIn({ mode: 'login' });
    expect(d.querySelector('[data-password]').value).toBe(''); // the secret never travels between journeys
    expect(d.querySelector('[data-contact]').value).toBe('a@example.test');
    expect(h.calls).toMatchObject({ otp: 0, create: 0, password: 0, writes: 0 });
  });
  it('sets a first password and later recovers it using verified recovery codes; cannot reuse proof', async () => {
    const h = harness();
    expect((await h.api.setRecoveredPassword('new-synthetic-password-1')).kind).toBe('proof');
    expect(await h.api.requestPasswordRecovery('b@example.test')).toEqual({ status: 'sent' });
    expect((await h.api.verifyPasswordRecovery('bad')).status).toBe('error');
    expect((await h.api.setRecoveredPassword('new-synthetic-password-1')).status).toBe('error');
    expect(await h.api.verifyPasswordRecovery('654321')).toEqual({ status: 'verified' });
    expect((await h.api.setRecoveredPassword('short')).kind).toBe('policy');
    expect(await h.api.setRecoveredPassword('new-synthetic-password-1')).toEqual({ status: 'updated' });
    expect((await h.api.setRecoveredPassword('other-synthetic-password-3')).kind).toBe('proof');
    expect((await h.api.signInWithPassword('b@example.test', 'new-synthetic-password-1')).status).toBe('authenticated');
    await h.api.requestPasswordRecovery('b@example.test'); await h.api.verifyPasswordRecovery('654321');
    expect(await h.api.setRecoveredPassword('second-synthetic-password-3')).toEqual({ status: 'updated' });
    expect(h.calls).toMatchObject({ create: 0, writes: 0, update: ['B', 'B'] });
  });
  it('password entry with a missing profile offers only a name step, with no password fields, and creates and writes nothing until the person presses Continue', async () => {
    const h = harness(); h.profileMissing = true; const d = h.w.document;
    h.api.attachSignInButton(d.getElementById('enter'), d.getElementById('status'));
    await tick(); h.api.openSignIn({ mode: 'login' });
    d.querySelector('[data-contact]').value = 'a@example.test';
    d.querySelector('[data-password]').value = 'synthetic-password-A1';
    d.querySelector('[data-password-submit]').click(); await tick();
    // This person has just proved their password: a name is the only thing missing.
    expect(d.querySelector('[data-display-name]')).not.toBeNull();
    for (const gone of ['[data-new-password]', '[data-new-password-confirm]', '[data-password]', '[data-send]', '[data-code]']) expect(d.querySelector(gone), gone).toBeNull();
    expect(h.calls).toMatchObject({ create: 0, writes: 0, otp: 0, update: [] });
    expect(d.querySelector('[data-urbano-signin-panel]').style.display).toBe('block'); // still open: the name is still to be asked
  });
  it('the administration portal panel (log-in only) with a missing profile closes so the page can explain: no name step, no creation, no write', async () => {
    const h = harness(); h.profileMissing = true; const d = h.w.document;
    h.api.attachSignInButton(d.getElementById('enter'), d.getElementById('status'), { accountEntry: 'login-only' });
    await tick(); d.getElementById('enter').click(); await tick();
    expect(d.querySelector('[data-switch-mode]')).toBeNull(); expect(d.querySelector('[data-admin-access]')).toBeNull();
    d.querySelector('[data-contact]').value = 'a@example.test';
    d.querySelector('[data-password]').value = 'synthetic-password-A1';
    d.querySelector('[data-password-submit]').click(); await tick();
    expect(d.querySelector('[data-display-name]')).toBeNull(); expect(d.querySelector('[data-new-password]')).toBeNull();
    // an approved password closes the window; the portal page's own gate says that the profile is missing
    expect(d.querySelector('[data-urbano-signin-panel]').style.display).toBe('none');
    expect((await h.api.getState()).status).toBe('profile_incomplete');
    expect(h.calls).toMatchObject({ create: 0, writes: 0, otp: 0, update: [] });
  });
  it('recovery for B cannot switch, sign out or update the persisted A account', async () => {
    const h = harness(); await h.api.signInWithPassword('a@example.test', 'synthetic-password-A1');
    await h.api.requestPasswordRecovery('b@example.test'); await h.api.verifyPasswordRecovery('654321');
    expect(h.clients[1].opts.auth).toMatchObject({ persistSession: false, autoRefreshToken: false, detectSessionInUrl: false });
    expect((await h.api.getState()).authUserId).toBe('A');
    await h.api.setRecoveredPassword('new-synthetic-password-1');
    expect(h.calls.update).toEqual(['B']); expect((await h.api.getState()).authUserId).toBe('A');
  });
  it('denies cancelled, expired and stale recovery flows; no write after cancellation during getUser', async () => {
    const h = harness(); await h.api.requestPasswordRecovery('b@example.test'); await h.api.verifyPasswordRecovery('654321');
    h.now = Date.now() + 600_000;
    expect((await h.api.setRecoveredPassword('new-synthetic-password-1')).kind).toBe('proof');
    await h.api.requestPasswordRecovery('b@example.test'); await h.api.verifyPasswordRecovery('654321');
    let release!: () => void; h.getUserGate = new Promise<void>((r) => { release = r; });
    const pending = h.api.setRecoveredPassword('new-synthetic-password-1'); await tick();
    h.api.cancelPasswordRecovery(); release();
    expect((await pending).kind).toBe('session'); expect(h.calls.update).toEqual([]);
  });
  it('unknown recovery accounts get the same response; provider errors and lost update responses never leak raw messages', async () => {
    const h = harness(); const known = await h.api.requestPasswordRecovery('b@example.test');
    h.authError = { status: 422, message: 'sensitive provider detail' };
    expect(await h.api.requestPasswordRecovery('unknown@example.test')).toEqual(known);
    h.authError = { status: 429, message: 'sensitive provider detail' };
    expect((await h.api.requestPasswordRecovery('b@example.test')).kind).toBe('rate');
    h.authError = null; await h.api.requestPasswordRecovery('b@example.test'); await h.api.verifyPasswordRecovery('654321'); h.updateThrow = true;
    expect((await h.api.setRecoveredPassword('new-synthetic-password-1')).kind).toBe('uncertain');
    expect((await h.api.setRecoveredPassword('new-synthetic-password-1')).kind).toBe('proof');
    h.updateThrow = false; await h.api.requestPasswordRecovery('b@example.test'); await h.api.verifyPasswordRecovery('654321');
    h.updateError = { status: 503, message: 'sensitive provider detail' };
    expect((await h.api.setRecoveredPassword('new-synthetic-password-1')).kind).toBe('uncertain');
    expect((await h.api.setRecoveredPassword('new-synthetic-password-1')).kind).toBe('proof');
    expect(h.w.document.body.textContent).not.toContain('sensitive provider');
  });
  it('profile 401/503 and session read errors never become profile_incomplete or destroy session', async () => {
    const h = harness(); await h.api.signInWithPassword('a@example.test', 'synthetic-password-A1');
    h.change('a@example.test'); h.profileStatus = 503;
    await expect(h.api.getState()).rejects.toThrow('profile unavailable');
    h.profileStatus = 401; await expect(h.api.getState()).rejects.toThrow('profile unavailable');
    h.profileStatus = 200; expect((await h.api.getState()).authUserId).toBe('A');
    h.sessionError = true; await expect(h.api.getState()).rejects.toThrow('session unavailable');
    h.sessionError = false; expect((await h.api.getState()).authUserId).toBe('A');
    expect(h.calls).toMatchObject({ create: 0, writes: 0 });
  });
  it('retries initialization after a transient failure and does not report a failed signOut as success', async () => {
    const h = harness(); h.configError = true;
    await expect(h.api.getState()).rejects.toThrow(); h.configError = false;
    await h.api.signInWithPassword('a@example.test', 'synthetic-password-A1');
    h.signOutError = true; expect((await h.api.signOut()).status).toBe('error');
    expect((await h.api.getState()).authUserId).toBe('A');
    h.signOutError = false; expect(await h.api.signOut()).toEqual({ status: 'unauthenticated' });
    expect(await h.api.getState()).toEqual({ status: 'unauthenticated' });
  });
  it('recovery page verifies before showing password, clears input, saves no password/code in storage', async () => {
    const h = harness(true); const d = h.w.document;
    const submit = async (id: string) => { d.getElementById(id).dispatchEvent(new h.w.Event('submit', { bubbles: true, cancelable: true })); await tick(); };
    d.getElementById('recovery-email').value = 'b@example.test'; await submit('password-request');
    expect(d.getElementById('password-save').hidden).toBe(true);
    d.getElementById('recovery-code').value = '654321'; await submit('password-verify');
    expect(d.getElementById('password-save').hidden).toBe(false);
    d.getElementById('new-password').value = 'new-synthetic-password-1'; d.getElementById('confirm-password').value = 'new-synthetic-password-1';
    await submit('password-save');
    expect(d.getElementById('password-done').hidden).toBe(false);
    expect(d.getElementById('new-password').value).toBe(''); expect(d.getElementById('recovery-code').value).toBe('');
    expect(h.w.localStorage.length).toBe(0); expect(h.w.sessionStorage.length).toBe(0);
    expect(h.calls).toMatchObject({ writes: 0, create: 0, update: ['B'] });
  });
  it('the page never displays success or sends a second write after an unconfirmed result', async () => {
    const h = harness(true); const d = h.w.document;
    const submit = async (id: string) => { d.getElementById(id).dispatchEvent(new h.w.Event('submit', { bubbles: true, cancelable: true })); await tick(); };
    d.getElementById('recovery-email').value = 'b@example.test'; await submit('password-request');
    d.getElementById('recovery-code').value = '654321'; await submit('password-verify');
    h.updateReply = { data: { user: { id: 'A' } }, error: null };
    for (let i = 0; i < 2; i++) {
      d.getElementById('new-password').value = 'new-synthetic-password-1'; d.getElementById('confirm-password').value = 'new-synthetic-password-1';
      await submit('password-save');
      expect(d.getElementById('password-done').hidden).toBe(true);
      if (i === 0) expect(d.getElementById('password-status').textContent).toContain('No pudimos confirmar');
    }
    expect(h.calls.update).toEqual(['B']); expect(h.w.localStorage.length).toBe(0);
  });
});
