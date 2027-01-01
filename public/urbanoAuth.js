// URBANO Gaming — Application Shell authentication seam.
//
// URBANO Gaming Identity Foundation: this is now the real, canonical
// browser-facing Auth adapter — no page should ever call Supabase Auth
// directly. Responsibilities: initialize the browser Supabase client,
// expose getState/requestOtp/verifyOtp/completeProfile/signOut/
// getAccessToken/onAuthStateChange, and resolve the Gaming Member
// profile through this app's own API (GET/POST /api/gaming/member),
// never directly against the gaming_members table from the browser.
//
// public/*.html pages are raw, unbundled static assets with no
// import/bundler support, so the Supabase client library itself is
// loaded from a CDN UMD build at runtime (window.supabase.createClient),
// not via npm import — and the browser-safe project URL/anon key are
// fetched once from GET /api/gaming/config rather than assumed to be
// available as a Next.js NEXT_PUBLIC_* build-time variable (this repo
// has no next.config.js/bundler step that could ever inline one into a
// static HTML file — see that route's own comment).
//
// Persistence is Supabase Auth's normal browser session (localStorage-
// backed), deliberately explicit here — intentionally different from,
// and never merged with, the existing per-tab Participant/host
// sessionStorage pattern used elsewhere in this shell (see
// participant.html's own comment on why that one deliberately does NOT
// use localStorage). Gaming Member sign-in survives refresh, browser
// reopen, and multiple tabs; a Participant/host token does not, by
// design, on both sides.
//
// Account entry (Enter URBANO -> Log in / Create account -> Email / Phone
// -> Verify -> continue the intended action): Log in never creates an
// account; Create account verifies control of the email or phone number
// before the Gaming Member is created; email and phone are alternative
// methods (neither journey asks for both). A method is offered as
// available only when /api/gaming/auth-methods reports its backend as
// configured — phone defaults to NOT available. Pages that must react to
// signing in/out or to a different person (not to every token refresh)
// use onIdentityChange; onAuthStateChange keeps its original meaning.
//
// Only the anon key is ever used in this file — never service_role.
//
// Language: every user-facing string goes through urbanoAuthText(key, englishFallback, vars). When a page loads /urbanoI18n.js the
// text follows the page's chosen language (Spanish by default); on a page that does not load it (for example the administrative
// portal) the English fallback below is used, exactly as before. Results returned to callers keep their English `message` meaning and
// gain an additive `messageKey` (+ `messageVars`) so a caller can re-translate them.
//
// Sign-in link problems: when Auth sends a person back with an error (an invalid, used or expired link) the error is read from the
// address bar ONCE, the Auth return data is removed from the bar, a clear message with an explicit "request a new code" action is
// shown, and nothing is ever sent automatically. Only a sanitized error code is kept in memory; tokens are never read, stored or logged.

// Additive Identity text for pages whose older Spanish fallback dictionary lacks these namespaces.
const IDENTITY_FALLBACK_ES = Object.freeze({
  "identityRepair.logoutUnavailable": "Este navegador no permite coordinar el cierre de sesión de forma segura. Usá un navegador actualizado e intentá de nuevo.",
  "identityRepair.saveUnconfirmed": "No pudimos confirmar si se guardó. Consultá el estado; no lo envíes de nuevo.",
  "identityRepair.verifySession": "No pudimos verificar tu sesión. Revisá tu acceso antes de continuar.",
  "identityRepair.saveRejected": "Revisá el nombre público e intentá de nuevo.",
  "identityRepair.checkSave": "Consultar perfil guardado",
  "identityRepair.retryAccess": "Reintentar verificación de acceso",
  "verifiedCode.profileUnavailable": "Verificamos tu código, pero no pudimos cargar tu perfil.",
  "verifiedCode.retry": "Reintentar comprobación de acceso",
  "passwordEntry.choose": "Ingresar con correo y contraseña",
  "passwordEntry.label": "Contraseña",
  "passwordEntry.info": "Requisitos de la contraseña",
  "passwordEntry.code": "Usar un código de acceso",
  "passwordEntry.recover": "Establecer o recuperar mi contraseña",
  "passwordEntry.invalid": "No pudimos iniciar sesión. Revisá el correo y la contraseña. Si todavía no tenés una contraseña, usá «Establecer o recuperar mi contraseña».",
  "passwordEntry.verificationEnded": "La verificación terminó. Volvé y pedí un código nuevo.",
  "passwordEntry.codeInvalid": "Ese código de recuperación no es válido o venció. Solicitá otro.",
  "passwordEntry.proof": "Verificá un nuevo código de recuperación antes de establecer tu contraseña.",
  "passwordEntry.policy": "Usá al menos 10 caracteres, con letras y números. La contraseña también debe cumplir los requisitos de seguridad de la cuenta.",
  "passwordEntry.rate": "Demasiados intentos. Esperá un momento e intentá de nuevo.",
  "passwordEntry.incomplete": "Tu acceso está verificado, pero el perfil de Gaming no está listo. Volvé al ingreso de cuentas para continuar.",
  "passwordEntry.home": "← Volver al inicio",
  "passwordEntry.ownership": "Verificá tu correo",
  "passwordEntry.existing": "Si ya ingresaste con un código, tu cuenta puede no tener contraseña. Verificá el mismo correo para establecerla. No se crea otra cuenta.",
  "passwordEntry.request": "Solicitar código de recuperación",
  "passwordEntry.recoveryCode": "Código de recuperación",
  "passwordEntry.new": "Nueva contraseña (mínimo 10, con letras y números)",
  "passwordEntry.confirm": "Confirmar contraseña",
  "passwordEntry.save": "Guardar contraseña",
  "passwordEntry.restart": "Solicitar otro código",
  "passwordEntry.doneLink": "Volver al inicio e ingresar",
  "passwordEntry.sent": "Si existe una cuenta para ese correo, recibirás un código de recuperación. Ingresalo aquí.",
  "passwordEntry.chooseNew": "Correo verificado. Elegí tu nueva contraseña.",
  "passwordEntry.mismatch": "Las contraseñas no coinciden.",
  "passwordEntry.saved": "Contraseña guardada. Ya podés ingresar con tu correo y contraseña.",
  "passwordRecovery.verifyAgain": "Esta verificación ya no permite cambiar tu contraseña. Solicitá un nuevo código de recuperación para continuar.",
  "passwordRecovery.unconfirmed": "No pudimos confirmar el cambio de contraseña. No lo volvás a enviar desde esta pantalla. Probá ingresar con la contraseña elegida o solicitá un nuevo código de recuperación.",
  "signup.note": "Completá estos datos para crear tu cuenta.",
  "signup.name": "Nombre de usuario",
  "signup.nameHint": "Es tu nombre en URBANO Gaming. No puede haber otro igual.",
  "signup.sex": "Género",
  "signup.male": "Hombre",
  "signup.female": "Mujer",
  "signup.noAnswer": "Prefiero no contestar",
  "signup.birthDate": "Fecha de nacimiento",
  "signup.acceptStart": "Acepto los",
  "signup.terms": "Términos de cuenta",
  "signup.acceptMiddle": "y confirmo que leí el",
  "signup.privacy": "Aviso de privacidad",
  "signup.nameMissing": "Elegí un nombre de usuario.",
  "signup.nameInvalid": "Ese nombre de usuario no se puede usar. Probá con otro.",
  "signup.detailsNotSaved": "No pudimos guardar tu género y tu fecha de nacimiento. Agregalos en Mi perfil.",
  "signup.nameTaken": "Ese nombre de usuario ya está en uso. Probá con otro.",
  "signup.nameNotSaved": "No pudimos guardar tu nombre de usuario. Elegilo de nuevo.",
  "signup.sexMissing": "Elegí una opción en «Género».",
  "signup.birthDateMissing": "Poné tu fecha de nacimiento.",
  "signup.birthDateInvalid": "Revisá tu fecha de nacimiento.",
  "signup.acceptMissing": "Para crear la cuenta, aceptá los Términos y el Aviso de privacidad.",
  "signup.termsUnavailable": "No pudimos cargar los términos. Probá de nuevo.",
  "signup.termsChanged": "Los términos cambiaron. Revisalos y volvé a aceptar.",
  "signup.creating": "Creando tu cuenta...",
  "signup.verifyTitle": "Verificá tu correo",
  "signup.verifyNote": "Tu cuenta ya está creada. Te podemos mandar un código a {email}, o lo hacés después.",
  "signup.sendCode": "Enviar código",
  "signup.skip": "Omitir por ahora",
  "signup.nameFormat": "Podés usar letras, números, punto (.) y guion bajo (_), de 3 a 30 en total. No se permiten espacios, tildes, ñ, ü ni otros símbolos. El punto no va al inicio, al final ni dos seguidos.",
  "signup.nameNotAllowed": "Ese nombre de usuario no está permitido. Probá con otro.",
  "signup.nameRule": "Podés usar letras, números, punto (.) y guion bajo (_), de 3 a 30 en total. No se permiten espacios, tildes, ñ, ü ni otros símbolos. El punto no va al inicio, al final ni dos seguidos.",
  "signup.nameRuleInfo": "Reglas del nombre de usuario",
  "signup.codeNote": "Mandamos un código a {email}. Escribilo acá (el enlace de ese correo no verifica). Puede tardar un minuto; revisá también el correo no deseado.",
  "signup.verified": "¡Correo verificado!",
  "signup.verifiedNote": "Ya está todo listo.",
  "signup.askTitle": "Elegí tu nombre de usuario",
  "signup.askNote": "Ahora cada nombre de usuario es único. Podés usar letras, números, punto (.) y guion bajo (_), de 3 a 30 en total; no se permiten espacios, tildes, ñ, ü ni otros símbolos. El tuyo, «{name}», hay que cambiarlo.",
  "signup.askNotAllowed": "Tu nombre de usuario, «{name}», no está permitido. Elegí otro.",
  "signup.askSave": "Guardar",
  "signup.askLater": "Ahora no",
  "signup.askSame": "Ese nombre ya no se puede usar. Escribí uno distinto.",
  "signup.askFailed": "No pudimos guardar tu nombre. Probá de nuevo."
});

// Where an account whose name no longer follows the rules is asked for a new one as soon as it is read: calm pages only, never
// over a game. «Ahora no» keeps it away for this tab; the next visit asks again.
const USERNAME_PAGES = ["/", "/index.html", "/profile.html", "/rewards.html", "/tickets.html", "/leaderboards.html"];
const USERNAME_LATER_KEY = "urbanoUsernameLater";

function urbanoAuthText(key, fallback, vars) {
  const i18n = typeof window !== "undefined" ? window.UrbanoI18n : undefined;
  if (i18n && typeof i18n.has === "function" && i18n.has(key)) return i18n.t(key, vars);
  const lang = i18n && typeof i18n.getLang === "function" ? i18n.getLang() : (typeof document !== "undefined" ? document.documentElement.lang : "en");
  const text = lang === "es" && Object.prototype.hasOwnProperty.call(IDENTITY_FALLBACK_ES, key) ? IDENTITY_FALLBACK_ES[key] : fallback;
  return String(text).replace(/\{(\w+)\}/g, (whole, name) =>
    vars && Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole
  );
}

// ---- fixed sign-in return destinations ---------------------------------------------------------------------------------------------
// The link in a sign-in email returns the person to the Auth service's Site URL (the Home page) unless the request names a destination.
// A page may ask for one of these FIXED destinations by KEY. The address is never built from the address bar, from a query string such
// as ?next=, or from any value a caller supplies, and the Site URL itself is not changed. Auth only honours a destination that is also
// on the project's Redirect URLs list; otherwise it falls back to the Site URL, which is exactly what every page that asks for no
// destination gets today. Only the Score administration portal asks for one.
const SIGN_IN_RETURN_TARGETS = Object.freeze({
  "score-admin": "https://gaming.urbanohn.com/predictions-admin.html",
});

function signInReturnUrl(key) {
  return typeof key === "string" && Object.prototype.hasOwnProperty.call(SIGN_IN_RETURN_TARGETS, key) ? SIGN_IN_RETURN_TARGETS[key] : null;
}

// The project's own Auth rule for new passwords (10 or more, with a letter and a number), checked here so that the person is told
// before anything is sent. Used by the module and by its panel. Never applied to a password someone signs in with.
function meetsPasswordRule(password) {
  return typeof password === "string" && password.length >= 10 && /[a-z]/i.test(password) && /[0-9]/.test(password);
}

const UrbanoAuth = (() => {
  const SUPABASE_JS_CDN_URL =
    "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.110.7/dist/umd/supabase.js";
  const INTENT_KEY = "urbano.auth.intent";
  const INTENT_MAX_AGE_MS = 30 * 60 * 1000;

  let clientPromise = null;
  let browserConfig = null;
  let lastSessionFence;
  let signOutInFlight = null;
  const INTERACTIVE_SESSION_LOCK = "urbano.gaming.auth.interactive.v1";
  const SDK_SESSION_LOCK = "urbano.gaming.auth.sdk.v1";

  async function withBrowserSessionLock(name, action, required = false) {
    const locks = window.navigator && window.navigator.locks;
    if (!locks || typeof locks.request !== "function") {
      if (required) throw new Error("SESSION_LOCK_UNAVAILABLE");
      return action();
    }
    return locks.request(name, { mode: "exclusive" }, action);
  }

  // Preserve the pinned SDK's acquisition contract. Never steal a held lock or impose this timer on an acquired operation.
  async function acquireSdkSessionLock(acquireTimeout, action) {
    const locks = window.navigator && window.navigator.locks;
    if (!locks || typeof locks.request !== "function") throw new Error("SESSION_LOCK_UNAVAILABLE");
    const timeoutError = () => {
      const ErrorType = window.supabase && window.supabase.NavigatorLockAcquireTimeoutError;
      if (typeof ErrorType !== "function") return new Error("SDK_LOCK_ERROR_TYPE_UNAVAILABLE");
      return new ErrorType("Gaming session lock acquisition timed out.");
    };
    if (acquireTimeout === 0) {
      return locks.request(SDK_SESSION_LOCK, { mode: "exclusive", ifAvailable: true }, (lock) => {
        if (!lock) throw timeoutError();
        return action();
      });
    }
    const controller = new AbortController();
    let acquired = false;
    const timer = acquireTimeout > 0 ? setTimeout(() => controller.abort(), acquireTimeout) : null;
    try {
      return await locks.request(SDK_SESSION_LOCK, { mode: "exclusive", signal: controller.signal }, async (lock) => {
        if (!lock) throw timeoutError();
        acquired = true;
        if (timer !== null) clearTimeout(timer); // acquisition complete: action retains exclusion until it really settles
        return await action();
      });
    } catch (err) {
      if (!acquired && controller.signal.aborted && err && err.name === "AbortError") throw timeoutError();
      throw err;
    } finally { if (timer !== null) clearTimeout(timer); }
  }

  // Only a local intent fence. These claims NEVER authenticate a user or grant authority; protected reads still use server Auth.
  function sessionFence(session) {
    const userId = userIdOf(session);
    if (!userId) return null;
    let sessionId = null;
    try {
      const piece = session.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      const id = JSON.parse(window.atob(piece)).session_id;
      if (typeof id === "string" && id) sessionId = id;
    } catch (_) { /* opaque tokens are compared exactly, only in memory */ }
    return { userId, sessionId, accessToken: session.access_token };
  }

  function sameSessionFence(a, b) {
    if (!a || !b) return a === b;
    return a.userId === b.userId && (a.sessionId && b.sessionId ? a.sessionId === b.sessionId : a.accessToken === b.accessToken);
  }

  // A hung Auth request must settle before its fence is released. Abort the actual fetch, never race an unfinished SDK cleanup.
  async function boundedAuthFetch(input, init = {}) {
    const controller = new AbortController();
    const original = init.signal;
    const abort = () => controller.abort();
    if (original) {
      if (original.aborted) abort();
      else original.addEventListener("abort", abort, { once: true });
    }
    const timer = setTimeout(abort, 15000);
    try {
      const response = await window.fetch(input, { ...init, signal: controller.signal });
      // fetch resolves at headers. Buffer Auth's finite response under the SAME deadline so SDK json/error parsing cannot
      // wait forever on a truncated live body. The SDK receives only a fully read response; no deferred body read escapes.
      const body = await response.arrayBuffer();
      return new Response([204, 205, 304].includes(response.status) ? null : body, {
        status: response.status, statusText: response.statusText, headers: response.headers,
      });
    } finally { clearTimeout(timer); if (original) original.removeEventListener("abort", abort); }
  }

  // Pinned SDK 2.110.7 password and OTP methods do not acquire its custom lock. The two-lock ordering is always interactive -> SDK.
  function commitInteractiveSession(action) {
    return withBrowserSessionLock(INTERACTIVE_SESSION_LOCK, () => withBrowserSessionLock(SDK_SESSION_LOCK, action));
  }
  const uncertainProfileWrites = new Set();
  // What the server says about a username it will not take, in the words of the two forms that send one.
  const NAME_REFUSALS = {
    DISPLAY_NAME_FORMAT: ["signup.nameFormat", "You can use letters, numbers, dots (.) and underscores (_), 3 to 30 in total. Spaces, accents, ñ and other symbols are not allowed. A dot may not go first, last or twice in a row."],
    NAME_NOT_ALLOWED: ["signup.nameNotAllowed", "That username isn't allowed. Try another."],
  };
  // Recovery never replaces the persisted Gaming session, including in other tabs.
  // Only the SDK holds its proof; we store no password, code or recovery token.
  let passwordRecovery = null;
  let passwordRecoverySequence = 0;

  // The Gaming Member of the person who is signed in NOW, and of nobody else. A lookup (finished or still in flight) belongs to ONE
  // authenticated person for life: it is keyed by that person's Auth user id, it is created synchronously and never reassigned
  // after an `await`, and a read only ever combines a session with the lookup made for that same user id. So an answer that arrives
  // late (another person signed in meanwhile, or the session ended) can only settle the promise of the person it was asked for and
  // can never be mistaken for the member of whoever is signed in now. { userId, promise, abort, settled } or null.
  let memberEntry = null;
  // The address of a sign-up whose end was never seen: no answer came, or the account was made and signing in failed.
  let unansweredRegistration = null;
  // Every lookup still in flight, wherever the stored entry points now, so work for a person who is gone can always be cancelled.
  const memberLookups = new Set();
  // A read that finds the signed-in person changed while it was waiting starts again; this bounds that (it only happens if the
  // person changes again and again during every single attempt).
  const MAX_IDENTITY_ATTEMPTS = 4;

  // The member's id and name as last read in THIS TAB, so that the next page can show its buttons without waiting for /member
  // again. Only getState() answers from it, only until this page's own lookup has answered, and only for the very person the stored
  // session is for. The lookup is still made, and the pages are told if it says otherwise. It grants nothing: the server checks
  // every action. sessionStorage, so it ends with the tab and never sits next to the session in localStorage.
  const REMEMBERED_MEMBER_KEY = "urbano.gaming.auth.member.v1";
  let memberAnswered = false; // this page's own lookup has answered (either way)
  let rememberedChecked = false;
  const rememberedWrongCallbacks = [];

  function rememberMember(userId, member) {
    try {
      // Somebody who still has a username to choose is always asked from a fresh read.
      if (!member || member.usernameRequired) window.sessionStorage.removeItem(REMEMBERED_MEMBER_KEY);
      else window.sessionStorage.setItem(REMEMBERED_MEMBER_KEY, JSON.stringify({ authUserId: userId, gamingMemberId: member.gamingMemberId, displayName: member.displayName }));
    } catch (_) { /* no storage: the next page asks first, as before */ }
  }

  function forgetMember() {
    try { window.sessionStorage.removeItem(REMEMBERED_MEMBER_KEY); } catch (_) { /* nothing was kept */ }
  }

  function anyRememberedMember() {
    try { return window.sessionStorage.getItem(REMEMBERED_MEMBER_KEY) !== null; } catch (_) { return false; }
  }

  function rememberedMember(userId) {
    try {
      const seen = JSON.parse(window.sessionStorage.getItem(REMEMBERED_MEMBER_KEY));
      return userId && seen && seen.authUserId === userId && typeof seen.gamingMemberId === "string" && seen.gamingMemberId !== ""
        && typeof seen.displayName === "string" ? seen : null;
    } catch (_) { return null; }
  }

  let authChangeCallbacks = [];
  let identityCallbacks = [];
  let identityResetCallbacks = [];
  let lastIdentityKey = null;
  let publishSequence = 0;
  // Who the pages were last told about (undefined until the first Auth event of the page load), and whether the pages have been told
  // that the person changed and are still owed the new state (so a change that ends on the same person is still reported).
  let announcedUserId;
  let resetOwed = false;
  // Pages that were left without an answer (the account could not be read) are told as soon as a later read works.
  let identityUnavailableCallbacks = [];
  let publishOwed = false;

  // Which entry methods the deployment DECLARES, as reported by
  // GET /api/gaming/auth-methods. A declaration is not evidence of delivery:
  // nothing here knows whether a code will arrive, so no screen may promise
  // one. Unknown means unavailable for phone: a method nobody has switched on
  // is never offered.
  let authMethods = { email: true, phone: false };
  // Its read in this page. Nothing a page shows at first depends on it, so it does not hold up the client: whoever needs it waits.
  let authMethodsRead = Promise.resolve();

  // Best effort and fail-closed: if this cannot be read, phone stays unavailable. Never rejects.
  async function readAuthMethods() {
    try {
      const methodsResponse = await fetch("/api/gaming/auth-methods");
      if (methodsResponse.ok) {
        const methods = await methodsResponse.json();
        authMethods = {
          email: methods.email !== false,
          phone: methods.phone === true,
        };
      }
    } catch (err) {
      /* keep the defaults: email available, phone not */
    }
  }

  async function readBrowserConfig() {
    const configResponse = await fetch("/api/gaming/config");
    if (!configResponse.ok) {
      throw new Error("Failed to load browser Supabase configuration.");
    }
    return configResponse.json();
  }

  // Registered by the sign-in panel so a page can open it with an intent.
  let signInOpener = null;
  let memoryIntent = null;

  // ---- sign-in link return data (address bar) -------------------------
  // After a person opens the link in an email, Supabase Auth returns them to the site with either a session (implicit flow: tokens
  // in the address-bar fragment, read by the Supabase client itself) or an error (an invalid, used or expired link). Both are
  // Auth return data and none of it should stay in the address bar. Tokens are never read here: the client reads them, and this
  // code only removes what is left once it has finished. Only an error code, sanitized to lowercase letters, digits and
  // underscores, is ever kept (in memory, for the message).
  const AUTH_RETURN_PARAMS = [
    "access_token", "refresh_token", "expires_in", "expires_at", "token_type", "type",
    "provider_token", "provider_refresh_token", "error", "error_code", "error_description", "sb",
  ];
  const AUTH_ERROR_PARAMS = ["error", "error_code", "error_description"];
  let linkErrorRead = false;
  let pendingLinkError = null; // { code } or null
  const linkErrorCallbacks = []; // headers to repaint when the error is only learnt once the client reads the address

  function splitParams(text) {
    return String(text || "").replace(/^[#?]/, "").split("&").filter((piece) => piece !== "");
  }

  function paramName(piece) {
    const raw = piece.split("=")[0];
    try {
      return decodeURIComponent(raw.replace(/\+/g, " "));
    } catch (err) {
      return raw;
    }
  }

  function paramValue(piece) {
    const at = piece.indexOf("=");
    if (at < 0) return "";
    try {
      return decodeURIComponent(piece.slice(at + 1).replace(/\+/g, " "));
    } catch (err) {
      return "";
    }
  }

  // Removes the named parameters from the fragment (hashNames) and from the query string (queryNames), keeping every other character
  // of the address (path, other query values, an in-page anchor such as #play) exactly as it was. The query list is deliberately
  // short: a generic name such as "type" may belong to the page itself, so only Auth's own error parameters are removed there.
  function stripAddressParams(hashNames, queryNames) {
    try {
      const loc = window.location;
      const hashPieces = splitParams(loc.hash);
      const searchPieces = splitParams(loc.search);
      // Only an address that actually carries Auth return data is touched: a session (tokens) or an Auth error. A fragment or query that
      // merely happens to contain one of these generic names is the page's own business and is left exactly as it is.
      const hashIsAuthReturn = hashPieces.some((piece) => ["access_token", "refresh_token", "error", "error_code"].includes(paramName(piece)));
      const queryIsAuthReturn = searchPieces.some((piece) => paramName(piece) === "error_code");
      const keepHash = hashIsAuthReturn ? hashPieces.filter((piece) => !hashNames.includes(paramName(piece))) : hashPieces;
      const keepSearch = queryIsAuthReturn ? searchPieces.filter((piece) => !queryNames.includes(paramName(piece))) : searchPieces;
      if (keepHash.length === hashPieces.length && keepSearch.length === searchPieces.length) return;
      const next = loc.pathname + (keepSearch.length ? "?" + keepSearch.join("&") : "") + (keepHash.length ? "#" + keepHash.join("&") : "");
      window.history.replaceState(window.history.state, "", next);
    } catch (err) {
      /* history unavailable: leave the address as it is */
    }
  }

  // Reads (once per page load) whether Auth sent the person back with an error, then removes the error data from the address bar.
  function readLinkErrorOnce() {
    if (linkErrorRead) return pendingLinkError;
    linkErrorRead = true;
    try {
      const hashPieces = splitParams(window.location.hash);
      const searchPieces = splitParams(window.location.search);
      const hashHasError = hashPieces.some((piece) => ["error", "error_code"].includes(paramName(piece)));
      const queryHasError = searchPieces.some((piece) => paramName(piece) === "error_code");
      if (hashHasError || queryHasError) {
        const source = hashHasError ? hashPieces : searchPieces;
        const codePiece = source.find((piece) => paramName(piece) === "error_code");
        const code = codePiece ? paramValue(codePiece).toLowerCase() : "";
        pendingLinkError = { code: /^[a-z0-9_]{1,64}$/.test(code) ? code : "unknown" };
        stripAddressParams(AUTH_ERROR_PARAMS, AUTH_ERROR_PARAMS);
      }
    } catch (err) {
      pendingLinkError = null;
    }
    return pendingLinkError;
  }

  function loadSupabaseScript() {
    if (window.supabase && window.supabase.createClient) {
      return Promise.resolve();
    }

    const existing = document.querySelector(
      `script[src="${SUPABASE_JS_CDN_URL}"]`
    );
    if (existing) {
      return new Promise((resolve, reject) => {
        existing.addEventListener("load", () => resolve());
        existing.addEventListener("error", () => {
          existing.remove();
          reject(new Error("Failed to load the Supabase client library."));
        });
      });
    }

    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = SUPABASE_JS_CDN_URL;
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => {
        script.remove();
        reject(new Error("Failed to load the Supabase client library."));
      };
      document.head.appendChild(script);
    });
  }

  async function getClient() {
    if (!clientPromise) {
      clientPromise = (async () => {
        // All three are asked for at once: none needs another, and each used to wait for the one before.
        authMethodsRead = readAuthMethods();
        const [config] = await Promise.all([readBrowserConfig(), loadSupabaseScript()]);
        browserConfig = config;

        return withBrowserSessionLock(INTERACTIVE_SESSION_LOCK, async () => {
        const client = window.supabase.createClient(
          config.supabaseUrl,
          config.supabaseAnonKey,
          {
            global: { fetch: boundedAuthFetch },
            auth: {
              ...(window.navigator && window.navigator.locks ? { lock: (_name, acquireTimeout, action) => acquireSdkSessionLock(acquireTimeout, action) } : {}),
              // The SDK has already parsed params when it calls this hook. Replace the current history entry BEFORE its hash-clear
              // can create a second entry. No token is copied by this adapter. Recovery links must not replace the Gaming session.
              detectSessionInUrl: (_url, params) => {
                const callback = !!(params.access_token || params.error || params.error_code || params.error_description);
                if (!callback) return false;
                stripAddressParams(AUTH_RETURN_PARAMS, AUTH_ERROR_PARAMS);
                if (params.type === "recovery") {
                  pendingLinkError = { code: "recovery_requires_code" };
                  linkErrorCallbacks.slice().forEach((callback) => callback());
                  return false;
                }
                return true;
              },
              persistSession: true,
              autoRefreshToken: true,
              storage: window.localStorage,
            },
          }
        );

        client.auth.onAuthStateChange((_event, session) => {
          lastSessionFence = sessionFence(session);
          // Every Auth event forgets the stored lookup (a fresh sign-in / sign-out always re-resolves). When the person is no longer
          // the one the lookup was for (a different person, or nobody), the lookup still in flight is cancelled too.
          dropMember(userIdOf(session));
          announceIdentity(userIdOf(session));
          if (!rememberedMember(userIdOf(session))) forgetMember(); // somebody else, or nobody: the remembered name goes too
          authChangeCallbacks.forEach((callback) => {
            try {
              callback();
            } catch (err) {
              console.error(
                "UrbanoAuth: onAuthStateChange listener failed:",
                err
              );
            }
          });
          // Fire-and-forget: awaiting other Supabase calls inside this
          // listener can deadlock the client's own lock.
          publishIdentity();
        });

        // By the time getSession() settles, the client has finished reading any sign-in return data from the address bar. Remove
        // whatever Auth left there, so a person's tokens do not stay in the address bar, the history or a shared screenshot. This
        // runs outside the listener above (no lock is held) and a failure here never affects sign-in.
        if (client.auth && typeof client.auth.getSession === "function") {
          await Promise.resolve(client.auth.getSession())
            .then((result) => { lastSessionFence = sessionFence(result && result.data && result.data.session); stripAddressParams(AUTH_RETURN_PARAMS, AUTH_ERROR_PARAMS); })
            .catch(() => {});
        }

        return client;
        });
      })().catch((err) => {
        clientPromise = null; // transient initialization failures must be retryable
        throw err;
      });
    }
    return clientPromise;
  }

  async function fetchGamingMemberProfile(accessToken, signal) {
    // no-store: without it the browser makes identical requests wait for each other, and every other open tab of the site
    // asks this again when a page loads.
    const response = await fetch("/api/gaming/member", {
      cache: "no-store",
      headers: { Authorization: `Bearer ${accessToken}` },
      ...(signal ? { signal } : {}),
    });
    // A missing profile is a successful { gamingMember: null }, not a 401 or 503.
    if (!response.ok) throw new Error("Gaming profile unavailable; retry the request.");
    const body = await response.json();
    return body.gamingMember ?? null;
  }

  // The Auth user id of a session, or null. A session with no user id has no identity a member can be bound to, so it is treated as
  // no session at all (fail closed) rather than guessed at.
  function userIdOf(session) {
    const id = session && session.user && session.user.id;
    return typeof id === "string" && id !== "" ? id : null;
  }

  // What an Auth event does to the stored lookups. A FINISHED lookup is forgotten (a fresh sign-in or sign-out always re-resolves, as
  // before); one still in flight for the same person is kept, because asking again would only duplicate the request. Every lookup in
  // flight for a person other than `currentUserId` (a different person, or null = nobody) is cancelled: its answer is no longer wanted.
  function dropMember(currentUserId) {
    if (memberEntry && (memberEntry.settled || memberEntry.userId !== currentUserId)) memberEntry = null;
    memberLookups.forEach((lookup) => {
      if (lookup.userId !== currentUserId && typeof lookup.abort === "function") lookup.abort();
    });
  }

  // Tells pages, synchronously and before anything is looked up, that the signed-in person is no longer the one they were showing
  // (a different person, or nobody): the moment to drop whatever belonged to the previous person. Token refreshes and repeated
  // events for the same person are not changes.
  function announceIdentity(userId) {
    if (announcedUserId === undefined) {
      announcedUserId = userId; // the first event of the page load: nothing was shown for anyone else yet
      return;
    }
    if (userId === announcedUserId) return;
    announcedUserId = userId;
    resetOwed = true;
    identityResetCallbacks.slice().forEach((callback) => {
      try {
        callback({ userId });
      } catch (err) {
        console.error("UrbanoAuth: onIdentityReset listener failed:", err);
      }
    });
  }

  // The member lookup for this session's person (see memberEntry). Never cached on failure.
  function memberFor(session) {
    const userId = userIdOf(session);
    if (memberEntry && memberEntry.userId === userId) return memberEntry.promise;
    if (memberEntry) dropMember(userId);
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const entry = { userId, promise: null, abort: controller ? () => controller.abort() : null, settled: false };
    const read = () => fetchGamingMemberProfile(session.access_token, controller ? controller.signal : undefined);
    // While the pages may be showing this person from memory, one failed read is not news: ask once more before anyone who is
    // waiting is told it cannot be read.
    const lookup = !memberAnswered && rememberedMember(userId)
      ? read().catch((err) => { if (err && err.name === "AbortError") throw err; return read(); })
      : read();
    entry.promise = lookup.then(
      (member) => {
        entry.settled = true;
        memberLookups.delete(entry);
        memberAnswered = true;
        if (memberEntry === entry) rememberMember(userId, member);
        return member;
      },
      (err) => {
        entry.settled = true;
        memberLookups.delete(entry);
        memberAnswered = true;
        if (memberEntry === entry) { memberEntry = null; forgetMember(); }
        throw err;
      }
    );
    entry.promise.catch(() => {}); // callers that are still waiting see the failure; one nobody waits for any more is not an unhandled error
    memberEntry = entry;
    memberLookups.add(entry);
    return entry.promise;
  }

  // Is `userId` still the person the Auth client says is signed in? (The authoritative check after any wait.)
  async function stillSignedInAs(client, userId) {
    const { data } = await readSession(client);
    return userIdOf(data && data.session) === userId;
  }

  // ONE consistent read of "who is signed in and who is their member": { session, member } of the same person, or { session: null }.
  // If the person changes while the member is being looked up (another person signed in, or the session ended) the answer is
  // discarded and the read starts again for whoever is signed in now, so no caller is ever handed the previous person's data.
  async function resolveIdentity() {
    for (let attempt = 0; attempt < MAX_IDENTITY_ATTEMPTS; attempt += 1) {
      const client = await getClient();
      const { data } = await readSession(client);
      const session = data && data.session;
      const userId = userIdOf(session);
      if (announcedUserId === undefined) announcedUserId = userId; // what pages are about to be shown: the baseline a later change is measured against
      if (!userId) { forgetMember(); return { session: null, member: null }; }
      let member;
      try {
        member = await memberFor(session);
      } catch (err) {
        if (!(await stillSignedInAs(client, userId))) continue; // the lookup was cancelled or failed for a person who is gone
        if (err && err.name === "AbortError") continue; // cancelled while the person changed and then changed back: ask again
        throw err;
      }
      if (!(await stillSignedInAs(client, userId))) continue;
      return { session, member };
    }
    throw new Error("The signed-in person kept changing; try again.");
  }

  function identityKey(state) {
    return [state.status, state.authUserId || "", state.gamingMemberId || ""].join("|");
  }

  // Tells identity listeners that WHO is signed in (or how far their
  // account is) changed. Token refreshes, tab refocus events and repeated
  // sign-in events for the same person produce the same key and are
  // ignored, so a page is never rebuilt under someone who is typing. The
  // newest evaluation wins if two overlap.
  async function publishIdentity() {
    const sequence = ++publishSequence;
    let state;
    try {
      state = await resolveState();
    } catch (err) {
      if (sequence !== publishSequence) return;
      publishOwed = true;
      resetOwed = true;
      identityUnavailableCallbacks.slice().forEach((callback) => {
        try {
          callback();
        } catch (listenerError) {
          console.error("UrbanoAuth: onIdentityUnavailable listener failed:", listenerError);
        }
      });
      return;
    }
    if (sequence !== publishSequence) return;
    publishOwed = false;
    const key = identityKey(state);
    if (key === lastIdentityKey && !resetOwed) return;
    resetOwed = false; // pages that were told the person changed are always told who is signed in now
    lastIdentityKey = key;
    identityCallbacks.slice().forEach((callback) => {
      try {
        callback(state);
      } catch (err) {
        console.error("UrbanoAuth: onIdentityChange listener failed:", err);
      }
    });
  }

  async function resolveState() {
    const { session, member } = await resolveIdentity();

    if (!session) {
      return { status: "unauthenticated" };
    }

    if (!member) {
      return {
        status: "profile_incomplete",
        email: session.user.email,
        authUserId: session.user.id,
      };
    }

    return {
      status: "authenticated",
      email: session.user.email,
      authUserId: session.user.id,
      gamingMemberId: member.gamingMemberId,
      displayName: member.displayName,
      ...usernameAsk(member),
    };
  }

  // What the server says about an older account's username, if anything: it is only passed along to the sign-in window.
  function usernameAsk(member) {
    if (!member.usernameRequired) return {};
    return { usernameRequired: member.usernameRequired, ...(member.repeatedNameKey ? { repeatedNameKey: member.repeatedNameKey } : {}) };
  }

  // The answer getState({ remembered: true }) may give in the first moments of a page: the stored session plus the member
  // remembered in this tab. Null when there is nothing to answer from, and then everything is read as always.
  async function rememberedState() {
    if (memberAnswered || !anyRememberedMember()) return null;
    const client = await getClient();
    const { data } = await readSession(client);
    const session = data && data.session;
    const userId = userIdOf(session);
    const seen = rememberedMember(userId);
    if (!seen || memberAnswered) return null;
    if (announcedUserId === undefined) announcedUserId = userId;
    const state = {
      status: "authenticated",
      email: session.user.email,
      authUserId: userId,
      gamingMemberId: seen.gamingMemberId,
      displayName: seen.displayName,
    };
    if (lastIdentityKey === null) lastIdentityKey = identityKey(state);
    confirmRemembered(session, seen);
    return state;
  }

  // The real lookup behind an answer given from memory. The pages were shown the remembered member, so they are told when the
  // server says something else (another name, no member any more, a username to choose) or cannot be read.
  function confirmRemembered(session, seen) {
    if (rememberedChecked) return;
    rememberedChecked = true;
    const same = (member) => !!member && !member.usernameRequired && member.gamingMemberId === seen.gamingMemberId
      && member.displayName === seen.displayName;
    const tellWrong = () => rememberedWrongCallbacks.slice().forEach((callback) => callback());
    memberFor(session).then(
      (member) => {
        if (same(member)) return;
        resetOwed = true; // the server says something else: the pages are told even if who is signed in is the same
        publishIdentity();
        tellWrong();
      },
      (err) => {
        if (err && err.name === "AbortError") return; // another person: the reset and the publish that follow say so
        publishIdentity(); // says it cannot be read; it does not force a redraw by itself
        tellWrong();
      }
    );
  }

  // ---- phone numbers -------------------------------------------------

  /**
   * Normalizes a phone number to E.164 (+ country code, digits only).
   * It never guesses a country: a number without a country code is
   * refused with an example, because sending a code to a wrong guess both
   * fails the person and spends money. "00" is accepted as "+".
   */
  function normalizePhone(input) {
    let value = String(input === null || input === undefined ? "" : input).trim();
    if (!value) return { ok: false, messageKey: "auth.msg.phoneEmpty", message: urbanoAuthText("auth.msg.phoneEmpty", "Enter your phone number with its country code, for example +504 9999 9999.") };
    value = value.replace(/[\s().-]/g, "");
    if (value.startsWith("00")) value = "+" + value.slice(2);
    if (!value.startsWith("+")) {
      return { ok: false, messageKey: "auth.msg.phoneNoCountry", message: urbanoAuthText("auth.msg.phoneNoCountry", "Start with the country code, for example +504 9999 9999 for Honduras.") };
    }
    if (!/^\+[1-9]\d{6,14}$/.test(value)) {
      return { ok: false, messageKey: "auth.msg.phoneInvalid", message: urbanoAuthText("auth.msg.phoneInvalid", "That doesn't look like a valid phone number. Use the country code followed by the number, for example +504 9999 9999.") };
    }
    return { ok: true, e164: value };
  }

  function isPlausibleEmail(value) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
  }

  async function readSession(client) {
    const result = await client.auth.getSession();
    if (result.error) throw new Error("Auth session unavailable; retry the request.");
    lastSessionFence = sessionFence(result && result.data && result.data.session);
    return result;
  }

  function passwordFailure(kind) {
    const messages = {
      credentials: ["passwordEntry.invalid", "Couldn't sign in. Check your email and password. If you haven't set a password yet, use \u201cSet or recover my password\u201d."],
      network: ["auth.err.network", "Couldn't reach the server. Check your connection and try again."],
      recovery: ["passwordEntry.codeInvalid", "That recovery code isn't valid or has expired. Request a new one."],
      proof: ["passwordEntry.proof", "Verify a new recovery code before setting your password."],
      policy: ["passwordEntry.policy", "Use at least 10 characters, with letters and numbers. Your password must also meet the account's security requirements."],
      rate: ["passwordEntry.rate", "Too many attempts. Wait a moment and try again."],
      verification: ["passwordEntry.verificationEnded", "Your verification ended. Go back and request a new code."],
      retry: ["auth.err.unknown", "Something went wrong. Please try again."],
      session: ["passwordRecovery.verifyAgain", "This verification can no longer change your password. Request a new recovery code to continue."],
      uncertain: ["passwordRecovery.unconfirmed", "We couldn't confirm the password change. Do not send it again from this screen. Try logging in with your chosen password, or request a new recovery code."],
    };
    const [messageKey, fallback] = messages[kind] || messages.credentials;
    return { status: "error", kind, messageKey, message: urbanoAuthText(messageKey, fallback) };
  }

  function passwordErrorKind(error, fallback) {
    if (error && (error.status === 429 || String(error.code || "").includes("rate_limit"))) return "rate";
    if (error && (error.status >= 500 || error.name === "AuthRetryableFetchError" || error instanceof TypeError)) return "network";
    return fallback;
  }

  // Only an explicit password-policy rejection is safe to correct with the same proof.
  // Never infer policy from a generic 4xx or from provider message text.
  function passwordUpdateErrorKind(error) {
    const code = error && error.code;
    const status = error && error.status;
    if ((status === 400 || status === 422) && (code === "weak_password" || code === "same_password")) return "policy";
    if (status === 401 || status === 403 || (error && error.name === "AuthSessionMissingError") || [
      "session_not_found", "session_expired", "bad_jwt", "no_authorization", "refresh_token_not_found",
      "refresh_token_already_used", "reauthentication_needed", "reauthentication_not_valid", "reauth_nonce_missing",
    ].includes(code)) return "session";
    return "uncertain";
  }

  // ---- error classification -------------------------------------------

  /**
   * Turns a Supabase Auth error into something a person can act on.
   * phase: "request" (sending a code) or "verify" (checking one);
   * mode: "login" | "register".
   */
  function classifyAuthError(error, phase, mode, channel) {
    const text = String((error && (error.message || error.msg)) || "").toLowerCase();
    const code = String((error && (error.code || error.error_code)) || "").toLowerCase();
    const status = Number(error && error.status);
    const noun = channel === "phone" ? "phone number" : "email";

    const retryMatch = text.match(/after (\d+) second/);
    if (
      code.includes("rate_limit") ||
      status === 429 ||
      text.includes("rate limit") ||
      text.includes("only request this after")
    ) {
      const seconds = retryMatch ? Number(retryMatch[1]) : null;
      return Number.isSafeInteger(seconds) && seconds > 0
        ? {
            kind: "rate_limited",
            retryAfterSeconds: seconds,
            messageKey: "auth.err.rateLimited",
            messageVars: { seconds },
            message: urbanoAuthText("auth.err.rateLimited", "Too many requests. Please wait {seconds} seconds and try again.", { seconds }),
          }
        : {
            kind: "rate_limited",
            messageKey: "auth.err.rateLimitedUnknown",
            message: urbanoAuthText("auth.err.rateLimitedUnknown", "Too many sign-in requests right now. Try again later; you do not need to change your details."),
          };
    }

    if (phase === "verify") {
      if (code === "otp_expired" || code === "otp_invalid" || status === 403 || status === 400 || text.includes("expired") || text.includes("invalid")) {
        return {
          kind: "code_invalid",
          messageKey: "auth.err.codeInvalid",
          message: urbanoAuthText("auth.err.codeInvalid", "That code isn't valid or has expired. Check the code, or send a new one."),
        };
      }
    }

    if (phase === "request") {
      if (code === "otp_disabled" || code === "signup_disabled" || text.includes("signups not allowed")) {
        if (mode === "login") {
          // Internal classification only: requestCode turns this into the same
          // { status: "sent" } a known contact gets, so no screen ever shows it.
          return {
            kind: "no_account",
            message: `If an account exists for that ${noun}, a code is on its way. If nothing arrives, create an account instead.`,
          };
        }
        return { kind: "signup_closed", messageKey: "auth.err.signupClosed", message: urbanoAuthText("auth.err.signupClosed", "New accounts can't be created right now.") };
      }
      if (channel === "phone" && (code.includes("sms") || code.includes("provider") || text.includes("sms") || text.includes("phone provider"))) {
        return { kind: "unavailable", messageKey: "auth.err.phoneUnavailable", message: urbanoAuthText("auth.err.phoneUnavailable", "Phone sign-in isn't available right now.") };
      }
      if (code === "validation_failed" || code === "email_address_invalid" || code === "phone_number_invalid") {
        return channel === "phone"
          ? { kind: "invalid_input", messageKey: "auth.err.invalidPhone", message: urbanoAuthText("auth.err.invalidPhone", "That phone number can't be used.") }
          : { kind: "invalid_input", messageKey: "auth.err.invalidEmail", message: urbanoAuthText("auth.err.invalidEmail", "That email address can't be used.") };
      }
    }

    if (
      (error && error.name === "AuthRetryableFetchError") ||
      text.includes("failed to fetch") ||
      text.includes("networkerror") ||
      text.includes("network request failed") ||
      text.includes("load failed")
    ) {
      return { kind: "network", messageKey: "auth.err.network", message: urbanoAuthText("auth.err.network", "Couldn't reach the server. Check your connection and try again.") };
    }

    return { kind: "unknown", messageKey: "auth.err.unknown", message: urbanoAuthText("auth.err.unknown", "Something went wrong. Please try again.") };
  }

  function publicAuthFailure(result) {
    const failure = { status: "error", message: result.message };
    // Carry only classified, user-facing fields across the legacy adapters.
    // Provider detail is diagnostic data, never display copy.
    for (const key of ["kind", "messageKey", "messageVars", "retryAfterSeconds"]) {
      if (result[key] !== undefined) failure[key] = result[key];
    }
    return failure;
  }

  // ---- intended action ---------------------------------------------------

  function storeIntent(intent) {
    const record = Object.assign({}, intent, { savedAt: Date.now() });
    memoryIntent = record;
    try {
      window.sessionStorage.setItem(INTENT_KEY, JSON.stringify(record));
    } catch (err) {
      /* sessionStorage unavailable: the in-memory copy still serves this page */
    }
  }

  function readIntent() {
    let record = memoryIntent;
    if (!record) {
      try {
        const raw = window.sessionStorage.getItem(INTENT_KEY);
        record = raw ? JSON.parse(raw) : null;
      } catch (err) {
        record = null;
      }
    }
    if (!record || typeof record !== "object") return null;
    if (typeof record.savedAt !== "number" || Date.now() - record.savedAt > INTENT_MAX_AGE_MS) {
      removeIntent();
      return null;
    }
    return record;
  }

  function removeIntent() {
    memoryIntent = null;
    try {
      window.sessionStorage.removeItem(INTENT_KEY);
    } catch (err) {
      /* nothing to clear */
    }
  }

  // What a call that was started for one person reports when a different person (or nobody) is signed in by the time it finishes.
  function identityChangedResult() {
    return {
      status: "error",
      kind: "identity_changed",
      messageKey: "auth.err.identityChanged",
      message: urbanoAuthText("auth.err.identityChanged", "Your session changed. Please try again."),
    };
  }

  async function resolveVerifiedCodeSession(client, verifiedUserId, identifier) {
    if (!verifiedUserId) return identityChangedResult();
    try {
      const { data } = await readSession(client);
      const session = data && data.session;
      if (userIdOf(session) !== verifiedUserId) return identityChangedResult();
      const member = await memberFor(session);
      if (!(await stillSignedInAs(client, verifiedUserId))) return identityChangedResult();
      if (!member) return { status: "profile_incomplete", email: identifier, authUserId: verifiedUserId };
      return { status: "authenticated", email: identifier, gamingMemberId: member.gamingMemberId, displayName: member.displayName,
        ...usernameAsk(member) };
    } catch (_) {
      try {
        if (!(await stillSignedInAs(client, verifiedUserId))) return identityChangedResult();
      } catch (_) { /* the next identity read must still confirm the same user */ }
      return { status: "profile_unavailable", authUserId: verifiedUserId };
    }
  }

  function profileWriteFailure(kind) {
    const key = kind === "uncertain" ? "identityRepair.saveUnconfirmed" : kind === "session" ? "identityRepair.verifySession" : "auth.err.profileFailed";
    const fallback = kind === "uncertain" ? "We couldn't confirm the save. Check its status; don't submit it again." : kind === "session" ? "We couldn't verify your session. Check your access before continuing." : "Failed to complete profile.";
    return { status: "error", kind, messageKey: key, message: urbanoAuthText(key, fallback) };
  }

  const api = {
    /**
     * Resolves the current Gaming Auth state:
     *   { status: "unauthenticated" }
     *   { status: "profile_incomplete", email, authUserId }
     *   { status: "authenticated", email, authUserId, gamingMemberId, displayName }
     */
    async getState(options) {
      let state;
      try {
        // { remembered: true } may answer from this tab's memory while the server is asked behind it. Only for a caller that draws
        // with it and draws again when told (onIdentityChange, onRememberedMemberWrong): never for one that sends the name somewhere.
        state = (options && options.remembered && (await rememberedState())) || (await resolveState());
      } catch (err) {
        publishOwed = true; // whoever asked got no answer: the pages are told as soon as one can be had
        resetOwed = true;
        throw err;
      }
      if (publishOwed) { publishOwed = false; publishIdentity(); }
      else if (lastIdentityKey === null) lastIdentityKey = identityKey(state);
      return state;
    },

    async isAuthenticated() {
      const state = await this.getState();
      return state.status === "authenticated";
    },

    /** Which entry methods the backend reports as available: { email, phone }. */
    async getAuthMethods() {
      await getClient();
      await authMethodsRead;
      return { email: authMethods.email, phone: authMethods.phone, ...(browserConfig?.quickRegistration === true ? { quickRegistration: true } : {}) };
    },

    /**
     * Read-only profile facts for the signed-in person, from what Auth and this app's own member route ALREADY return:
     *   { status: "unauthenticated" }
     *   { status: "profile_incomplete", email, emailVerified }
     *   { status: "authenticated", email, emailVerified, displayName, gamingMemberId, memberSince }
     * emailVerified is true only when Auth explicitly reports email_confirmed_at, false only when Auth explicitly reports it as
     * null, and null when Auth does not say: having a session never counts as verification. memberSince is the Gaming Member's own
     * createdAt when the member route returns it, otherwise null (it is never inferred from the Auth account).
     */
    async getProfile() {
      // The session and the member come from the same single read (resolveIdentity): the email, the verification state, the name,
      // the id and the date always belong to the same person, whatever happened to the Auth session while the lookup was running.
      const { session, member } = await resolveIdentity();
      if (!session) return { status: "unauthenticated" };
      const user = session.user || {};
      const confirmedAt = user.email_confirmed_at;
      let emailVerified = typeof confirmedAt === "string" && confirmedAt !== "" ? true : confirmedAt === null ? false : null;
      if (user.app_metadata && user.app_metadata.urbano_quick_entry === true) {
        emailVerified = null;
        try {
          const proof = await fetch("/api/gaming/email-ownership", { headers: { Authorization: `Bearer ${session.access_token}` }, cache: "no-store" });
          if (proof.ok) emailVerified = (await proof.json()).emailVerified === true;
        } catch (_) { /* no ownership claim on a failed read */ }
        if (!(await stillSignedInAs(await getClient(), user.id))) return { status: "unauthenticated" };
      }
      if (!member) {
        return { status: "profile_incomplete", email: user.email || null, emailVerified };
      }
      const created = member.createdAt;
      return {
        status: "authenticated",
        email: user.email || null,
        emailVerified,
        displayName: member.displayName,
        gamingMemberId: member.gamingMemberId,
        memberSince: typeof created === "string" && Number.isFinite(Date.parse(created)) ? created : null,
      };
    },

    normalizePhone,
    classifyAuthError,

    /**
     * Quick registration creates one canonical account with the name the person chose. Email proof is deferred.
     * details: { displayName, sex, birthDate, acceptances: [{ documentKey, documentVersion, contentSha256 }] }
     */
    async registerWithPassword(email, password, details) {
      if (!isPlausibleEmail(String(email || "").trim()) || !meetsPasswordRule(password)) return passwordFailure("policy");
      const refused = (kind, messageKey, fallback) => ({ status: "error", kind, messageKey, message: urbanoAuthText(messageKey, fallback) });
      const address = email.trim().toLowerCase();
      const enter = async () => {
        const state = await this.signInWithPassword(email, password);
        unansweredRegistration = state.status === "error" ? address : null;
        return state;
      };
      try {
        const response = await fetch("/api/gaming/quick-registration", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: email.trim(), password, ...(details || {}) }) });
        if (!response.ok) {
          let code = null;
          try { code = (await response.json()).code; } catch (_) { /* an answer without a body says nothing more */ }
          // An earlier try may have made this account: its own name then reads as taken, and its address as in use.
          if (unansweredRegistration === address && (code === "DISPLAY_NAME_TAKEN" || code === "REGISTRATION_NOT_COMPLETED")) {
            const state = await enter();
            // Only a refused password says the account is not this person's. Any other failure is reported as what it is.
            if (state.status !== "error" || state.kind !== "credentials") return state;
          }
          if (response.status >= 500) unansweredRegistration = address; // it may have failed after making the account
          if (code === "DISPLAY_NAME_TAKEN") return refused("name_taken", "signup.nameTaken", "That username is already taken. Try another.");
          if (code === "INVALID_NAME") return refused("name_invalid", "signup.nameInvalid", "That username can't be used. Try another.");
          if (NAME_REFUSALS[code]) return refused("name_invalid", ...NAME_REFUSALS[code]);
          if (code === "LEGAL_DOCUMENT_STALE") return refused("terms_changed", "signup.termsChanged", "The terms changed. Review them and accept again.");
          if (code === "TRY_LATER") return passwordFailure("rate");
          return refused("refused", "quickEntry.failed", "We could not create the account. If you already have one, log in or recover your password.");
        }
        let created = null;
        try { created = await response.json(); } catch (_) { /* the account was made; there is just nothing to read */ }
        const state = await enter();
        // The account exists but the gender and date of birth could not be saved: the person is told, not left to think they were.
        const detailsNotSaved = state.status === "authenticated" && Array.isArray(created && created.pending) && created.pending.includes("profile");
        return detailsNotSaved ? { ...state, detailsNotSaved: true } : state;
      } catch (_) {
        unansweredRegistration = address;
        return passwordFailure("network");
      }
    },

    /** Existing identities only. No signUp, profile creation or protected writes. */
    async signInWithPassword(email, password) {
      if (!isPlausibleEmail(String(email || "").trim()) || typeof password !== "string" || !password) return passwordFailure("credentials");
      try {
        const client = await getClient();
        const { data, error } = await commitInteractiveSession(() => client.auth.signInWithPassword({ email: email.trim(), password }));
        if (error || !userIdOf(data && data.session)) return passwordFailure(passwordErrorKind(error, "credentials"));
        if (!(await stillSignedInAs(client, data.session.user.id))) return identityChangedResult();
        const state = await resolveState();
        return state.authUserId === data.session.user.id ? state : identityChangedResult();
      } catch (_) { return passwordFailure("network"); }
    },

    /**
     * Sets the password of the person who has just verified a code (creating an account). It needs a live session of exactly that person
     * and writes nothing else: no profile, no second session.
     */
    async setPassword(password, expectedAuthUserId) {
      if (!meetsPasswordRule(password)) return passwordFailure("policy");
      let client;
      try { client = await getClient(); } catch (_) { return passwordFailure("network"); }
      try {
        // The SDK takes its own lock inside updateUser: only the interactive one is held here (interactive -> SDK, never the other way).
        return await withBrowserSessionLock(INTERACTIVE_SESSION_LOCK, async () => {
          const { data } = await readSession(client);
          const userId = userIdOf(data && data.session);
          if (!userId || (expectedAuthUserId && userId !== expectedAuthUserId)) return identityChangedResult();
          const result = await client.auth.updateUser({ password });
          if (result && result.error) {
            const failure = result.error;
            // "Same as the current password" means the account already has exactly this one (an earlier attempt landed, or it was
            // set before): the goal is reached, and trying again can never do harm. That is what makes any retry here safe.
            if ((failure.status === 400 || failure.status === 422) && failure.code === "same_password") return { status: "updated" };
            const kind = passwordUpdateErrorKind(failure);
            return passwordFailure(kind === "session" ? "verification" : kind === "uncertain" ? "retry" : kind);
          }
          const user = result && result.data && result.data.user;
          if (!user || user.id !== userId) return passwordFailure("retry");
          return { status: "updated" };
        });
      } catch (error) {
        return passwordFailure(passwordErrorKind(error, "network"));
      }
    },

    /** Requires Reset Password mail to deliver .Token; never creates an account or follows a return URL. */
    async requestPasswordRecovery(email) {
      const target = String(email || "").trim().toLowerCase();
      if (!isPlausibleEmail(target)) return passwordFailure("credentials");
      const sequence = ++passwordRecoverySequence;
      passwordRecovery = null;
      try {
        await getClient();
        const client = window.supabase.createClient(browserConfig.supabaseUrl, browserConfig.supabaseAnonKey, {
          auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: "urbano-password-recovery" },
        });
        const entry = { client, email: target, sequence, userId: null, verifiedAt: null, busy: false };
        const { error } = await client.auth.resetPasswordForEmail(target);
        if (sequence !== passwordRecoverySequence) return passwordFailure("proof");
        const kind = passwordErrorKind(error, "credentials");
        if (error && (kind === "network" || kind === "rate")) return passwordFailure(kind);
        // Mask account-existence responses, including provider 4xx for an unknown address.
        passwordRecovery = entry;
        return { status: "sent" };
      } catch (_) { return passwordFailure("network"); }
    },

    cancelPasswordRecovery() {
      passwordRecoverySequence += 1;
      passwordRecovery = null;
    },

    async verifyPasswordRecovery(code) {
      const entry = passwordRecovery;
      if (!entry || entry.busy) return passwordFailure("proof");
      entry.busy = true;
      entry.userId = null;
      entry.verifiedAt = null;
      try {
        const { data, error } = await entry.client.auth.verifyOtp({ email: entry.email, token: String(code || "").trim(), type: "recovery" });
        if (passwordRecovery !== entry) return passwordFailure("proof");
        const user = data && data.user;
        if (error || !user || !user.id || String(user.email || "").toLowerCase() !== entry.email || userIdOf(data.session) !== user.id) return passwordFailure(passwordErrorKind(error, "recovery"));
        entry.userId = user.id;
        entry.verifiedAt = Date.now();
        return { status: "verified" };
      } catch (_) { return passwordFailure("network"); }
      finally { entry.busy = false; }
    },

    async setRecoveredPassword(password) {
      const entry = passwordRecovery;
      if (!entry || !entry.userId || entry.busy || Date.now() - entry.verifiedAt >= 10 * 60 * 1000) return passwordFailure("proof");
      if (!meetsPasswordRule(password)) return passwordFailure("policy");
      entry.busy = true;
      let writeStarted = false;
      try {
        // Auth verifies the isolated recovery session now. Shared Gaming session cannot redirect this write.
        const { data, error } = await entry.client.auth.getUser();
        if (passwordRecovery !== entry || Date.now() - entry.verifiedAt >= 10 * 60 * 1000 || !data || !data.user || data.user.id !== entry.userId || error) {
          if (passwordRecovery === entry) this.cancelPasswordRecovery();
          return passwordFailure("session");
        }
        writeStarted = true;
        const result = await entry.client.auth.updateUser({ password });
        if (result && result.error) {
          const kind = passwordUpdateErrorKind(result.error);
          if (kind !== "policy" && passwordRecovery === entry) this.cancelPasswordRecovery();
          return passwordFailure(kind);
        }
        const updatedUser = result && result.data && result.data.user;
        if (!result || result.error !== null || !updatedUser || typeof updatedUser.id !== "string" || !updatedUser.id.trim() || updatedUser.id !== entry.userId) {
          if (passwordRecovery === entry) this.cancelPasswordRecovery();
          return passwordFailure("uncertain");
        }
        if (passwordRecovery === entry) this.cancelPasswordRecovery();
        try { await entry.client.auth.signOut({ scope: "local" }); } catch (_) { /* no global revocation claim */ }
        return { status: "updated" };
      } catch (error) {
        // The write may have reached Auth: never blindly reuse proof after a lost response.
        const kind = writeStarted ? passwordUpdateErrorKind(error) : "session";
        if (kind !== "policy" && passwordRecovery === entry) this.cancelPasswordRecovery();
        return passwordFailure(kind);
      } finally { entry.busy = false; }
    },

    /**
     * Sends a one-time code. mode "login" never creates an account, and an
     * unknown contact gets the same { status: "sent" } as a known one: the
     * result must not tell the caller whether an account exists. (That
     * covers this component only; a caller going straight to Supabase Auth
     * with shouldCreateUser:false still sees the backend's own answer.)
     * "sent" means the backend accepted the request, never that anything was
     * delivered. mode "register" may create the auth identity, but no Gaming
     * Member exists until the code has been verified and the display name
     * chosen.
     * { channel: "email" | "phone", identifier, mode, returnTo }
     * returnTo is a KEY into SIGN_IN_RETURN_TARGETS (never an address). It only shapes the email link; an unknown key is ignored.
     */
    async requestCode(options) {
      const channel = options && options.channel === "phone" ? "phone" : "email";
      const mode = options && options.mode === "login" ? "login" : "register";
      const identifier = options && options.identifier;
      if (channel === "phone" && !authMethods.phone) {
        // Fail closed without calling the backend: never simulate a send.
        await getClient().catch(() => null);
        await authMethodsRead;
        if (!authMethods.phone) {
          return { status: "error", kind: "unavailable", messageKey: "auth.err.phoneUnavailableYet", message: urbanoAuthText("auth.err.phoneUnavailableYet", "Phone sign-in isn't available yet.") };
        }
      }
      let client;
      try {
        client = await getClient();
      } catch (err) {
        return { status: "error", kind: "network", messageKey: "auth.err.network", message: urbanoAuthText("auth.err.network", "Couldn't reach the server. Check your connection and try again.") };
      }
      const requestOptions = { shouldCreateUser: mode !== "login" };
      const returnUrl = channel === "email" ? signInReturnUrl(options && options.returnTo) : null;
      if (returnUrl) requestOptions.emailRedirectTo = returnUrl;
      const payload = channel === "phone"
        ? { phone: identifier, options: requestOptions }
        : { email: identifier, options: requestOptions };
      let result;
      try {
        result = await client.auth.signInWithOtp(payload);
      } catch (err) {
        const failure = classifyAuthError(err, "request", mode, channel);
        if (failure.kind === "no_account") return { status: "sent" };
        return Object.assign({ status: "error", detail: err && err.message }, failure);
      }
      if (result && result.error) {
        const failure = classifyAuthError(result.error, "request", mode, channel);
        if (failure.kind === "no_account") return { status: "sent" };
        return Object.assign({ status: "error", detail: result.error.message }, failure);
      }
      return { status: "sent" };
    },

    /**
     * Verifies a one-time code. On success, resolves the Gaming Member
     * profile through this app's own API and reports whether it is
     * already complete (returning member) or still needs display_name
     * collection (first-time member) — never creates a Gaming Member
     * itself.
     * { channel, identifier, code }
     */
    async verifyCode(options) {
      const channel = options && options.channel === "phone" ? "phone" : "email";
      const identifier = options && options.identifier;
      const code = options && options.code;
      let client;
      try {
        client = await getClient();
      } catch (err) {
        return { status: "error", kind: "network", messageKey: "auth.err.network", message: urbanoAuthText("auth.err.network", "Couldn't reach the server. Check your connection and try again.") };
      }
      let outcome;
      try {
        // The interactive lock covers the whole step. The SDK takes its own lock to read or to install a session, so the page
        // holds that one only around verifyOtp, which does not take it: holding it around the others waits on itself for ever.
        outcome = await withBrowserSessionLock(INTERACTIVE_SESSION_LOCK, async () => {
          const verify = (proof) => withBrowserSessionLock(SDK_SESSION_LOCK, () => client.auth.verifyOtp(proof));
          if (channel === "phone") return verify({ phone: identifier, token: code, type: "sms" });
          const current = (await readSession(client)).data?.session;
          if (!current?.user?.app_metadata?.urbano_quick_entry) return verify({ email: identifier, token: code, type: "email" });
          const response = await fetch("/api/gaming/email-ownership", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: identifier, code }) });
          const body = await response.json();
          if (!response.ok || !body.session) return { data: null, error: { code: "otp_invalid" } };
          return client.auth.setSession({ access_token: body.session.access_token, refresh_token: body.session.refresh_token });
        });
      } catch (err) {
        const failure = classifyAuthError(err, "verify", "login", channel);
        return Object.assign({ status: "error", detail: err && err.message }, failure);
      }
      const data = outcome && outcome.data;
      const error = outcome && outcome.error;

      if (error || !data || !data.session) {
        const failure = classifyAuthError(error || { code: "otp_invalid" }, "verify", "login", channel);
        return Object.assign({ status: "error", detail: error ? error.message : "Verification failed." }, failure);
      }

      return resolveVerifiedCodeSession(client, userIdOf(data.session), identifier);
    },

    async retryVerifiedCode(authUserId, identifier) {
      const result = await resolveVerifiedCodeSession(await getClient(), authUserId, identifier);
      // The sign-in event's own read is what failed: pages have not heard who is here yet.
      if (result.status === "authenticated" || result.status === "profile_incomplete") publishIdentity();
      return result;
    },

    /** Original email-only entry points, unchanged in meaning for existing callers. */
    async requestOtp(email) {
      const result = await this.requestCode({ channel: "email", identifier: email, mode: "register" });
      if (result.status === "error") {
        return publicAuthFailure(result);
      }
      return { status: "sent" };
    },

    async verifyOtp(email, code) {
      const result = await this.verifyCode({ channel: "email", identifier: email, code });
      if (result.status === "profile_unavailable") {
        return { status: "error", kind: "profile_unavailable", message: urbanoAuthText("verifiedCode.profileUnavailable", "Your code was verified. We couldn't load your profile.") };
      }
      if (result.status === "error") {
        return publicAuthFailure(result);
      }
      return result;
    },

    /**
     * Completes a first-time Gaming Member's profile. Only meaningful
     * immediately after verifyOtp returns "profile_incomplete" — the
     * server independently re-derives the auth identity from the
     * current session's own bearer token, never from a client-supplied
     * id.
     */
    async profilePhoto(method, file, expectedMemberId) {
      if (!["GET","PUT","DELETE"].includes(method)) throw new Error("Unsupported photo method");
      const client=await getClient();
      return withBrowserSessionLock(INTERACTIVE_SESSION_LOCK,async()=>{
        const session=(await readSession(client)).data?.session;const userId=userIdOf(session);
        if (!userId||!expectedMemberId) return {ok:false,status:401};
        const member=await memberFor(session);
        if(!member||member.gamingMemberId!==expectedMemberId||!(await stillSignedInAs(client,userId)))return {ok:false,status:401};
        const response=await fetch("/api/gaming/member/profile/photo",{method,cache:"no-store",headers:{Authorization:`Bearer ${session.access_token}`,...(method==="PUT"?{"Content-Type":file.type}:{})},...(method==="PUT"?{body:file}:{})});
        if(!(await stillSignedInAs(client,userId)))return {ok:false,status:401};
        if(!response.ok)return {ok:false,status:response.status};
        return {ok:true,status:response.status,...(method==="GET"?{blob:await response.blob()}:{})};
      });
    },

    // Own-profile editing: capture the bearer and member together under the existing session lock.
    // Never switch a pending form to a newly signed-in account.
    async profilePreferences(method, payload, expectedMemberId) {
      if (method !== "GET" && method !== "PATCH") throw new Error("Unsupported profile method");
      const client = await getClient();
      return withBrowserSessionLock(INTERACTIVE_SESSION_LOCK, async () => {
        const session = (await readSession(client)).data?.session;
        const userId = userIdOf(session);
        if (!userId || !expectedMemberId) return { ok: false, status: 401 };
        const member = await memberFor(session);
        if (!member || member.gamingMemberId !== expectedMemberId || !(await stillSignedInAs(client,userId))) return { ok:false,status:401 };
        // A save declares schema 3 only when it carries the food ranking, so an older cached editor keeps saving.
        const response = await fetch("/api/gaming/member/profile", {
          method, cache:"no-store",
          headers: { Authorization: `Bearer ${session.access_token}`, "X-Profile-Schema": method === "PATCH" && !(payload && payload.favoriteFoods) ? "2" : "3", ...(method === "PATCH" ? {"Content-Type":"application/json"} : {}) },
          ...(method === "PATCH" ? {body:JSON.stringify(payload)} : {})
        });
        if (!(await stillSignedInAs(client,userId))) return {ok:false,status:401};
        if (!response.ok) {
          let code = null;
          try { code = (await response.json()).code || null; } catch (_) { /* no body */ }
          return {ok:false,status:response.status,...(code?{code}:{})};
        }
        const body = await response.json();
        const p = body && body.profile;
        if (!p || typeof p.displayName !== "string" || !Number.isInteger(p.revision)) throw new Error("Invalid profile response");
        if (method === "PATCH") {
          const { usernameRequired, repeatedNameKey, ...kept } = member; // a new name is no longer asked about
          const saved = {...(p.displayName === member.displayName ? member : kept),displayName:p.displayName};
          memberEntry = { userId, promise:Promise.resolve(saved),abort:null,settled:true };
          rememberMember(userId, saved);
        }
        return {ok:true,status:response.status,profile:p};
      });
    },

    async completeProfile(displayName, expectedAuthUserId) {
      let client, session;
      try {
        client = await getClient();
        session = (await readSession(client)).data?.session;
      } catch (_) { return profileWriteFailure("session"); }
      const userId = userIdOf(session);
      if (!userId) return { status: "error", kind: "session", messageKey: "auth.err.notSignedIn", message: urbanoAuthText("auth.err.notSignedIn", "Not signed in.") };
      // Optional for legacy callers; the shared panel MUST supply the identity which opened its name form.
      if (expectedAuthUserId !== undefined && userId !== expectedAuthUserId) return identityChangedResult();
      if (uncertainProfileWrites.has(userId)) return profileWriteFailure("uncertain");
      // Before sending: block concurrent/repeated submissions, including another panel in this page.
      uncertainProfileWrites.add(userId);
      let response, body;
      try {
        response = await fetch("/api/gaming/member", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
          body: JSON.stringify({ displayName }),
        });
        body = await response.json();
      } catch (_) { return profileWriteFailure("uncertain"); }
      if (!response.ok) {
        if (response.status === 409 && body && body.code === "DISPLAY_NAME_TAKEN") {
          uncertainProfileWrites.delete(userId); // nothing was saved: another name may be sent
          return { status: "error", kind: "name_taken", messageKey: "signup.nameTaken", message: urbanoAuthText("signup.nameTaken", "That username is already taken. Try another.") };
        }
        if (response.status === 400 && body && NAME_REFUSALS[body.code]) {
          uncertainProfileWrites.delete(userId); // nothing was saved: another name may be sent
          const [messageKey, fallback] = NAME_REFUSALS[body.code];
          return { status: "error", kind: "name_invalid", messageKey, message: urbanoAuthText(messageKey, fallback) };
        }
        if (response.status === 400 || response.status === 422 || response.status === 500) {
          uncertainProfileWrites.delete(userId); // the route answered that it did not save; never echo server text
          return profileWriteFailure("rejected");
        }
        if (response.status === 401 || response.status === 403) {
          uncertainProfileWrites.delete(userId); // refused before anything was written
          return profileWriteFailure("session");
        }
        return profileWriteFailure("uncertain");
      }
      const member = body && body.gamingMember;
      if (!member || typeof member.gamingMemberId !== "string" || !member.gamingMemberId || typeof member.displayName !== "string") return profileWriteFailure("uncertain");
      try {
        if (!userId || !(await stillSignedInAs(client, userId))) return identityChangedResult();
      } catch (_) { return profileWriteFailure("uncertain"); }
      uncertainProfileWrites.delete(userId);
      memberEntry = { userId, promise: Promise.resolve(member), abort: null, settled: true };
      memberAnswered = true;
      rememberMember(userId, member);
      publishIdentity();
      return { status: "authenticated", authUserId: userId, email: session.user.email, gamingMemberId: member.gamingMemberId, displayName: member.displayName };
    },

    // Read-only reconciliation after a response was lost. Never resends the profile write.
    async recheckProfileWrite(expectedAuthUserId) {
      const client = await getClient();
      const session = (await readSession(client)).data?.session;
      if (!expectedAuthUserId || userIdOf(session) !== expectedAuthUserId) return identityChangedResult();
      dropMember(expectedAuthUserId);
      const member = await memberFor(session);
      if (!(await stillSignedInAs(client, expectedAuthUserId))) return identityChangedResult();
      // Nothing was saved: the form comes back and the person may send it again (the create route is idempotent).
      uncertainProfileWrites.delete(expectedAuthUserId);
      if (!member) return profileWriteFailure("rejected");
      return { status: "authenticated", authUserId: expectedAuthUserId, email: session.user.email, gamingMemberId: member.gamingMemberId, displayName: member.displayName };
    },

    async signOut() {
      if (signOutInFlight) return signOutInFlight;
      const clickedSession = lastSessionFence;
      const recoverySequence = passwordRecoverySequence;
      const operation = (async () => {
        try {
          const client = await getClient();
          const seen = sessionFence((await readSession(client)).data?.session);
          const target = clickedSession === undefined ? seen : clickedSession;
          return await withBrowserSessionLock(INTERACTIVE_SESSION_LOCK, async () => {
            const current = sessionFence((await readSession(client)).data?.session);
            if (!sameSessionFence(target, current)) return identityChangedResult();
            // Keep global scope. The SDK's own lock protects its full sign-out/refresh transaction, including cleanup.
            const result = await client.auth.signOut();
            // What counts is whether the session is still here: a failed answer with the session already gone is a sign-out.
            const { data } = await readSession(client);
            if (data && data.session) return passwordFailure("network");
            if (result && result.error) console.warn("UrbanoAuth: signed out on this device; other devices may stay signed in.");
            if (passwordRecoverySequence === recoverySequence) this.cancelPasswordRecovery();
            dropMember(null);
            forgetMember();
            removeIntent();
            return { status: "unauthenticated" };
          }, true);
        } catch (err) {
          if (err && err.message === "SESSION_LOCK_UNAVAILABLE") return { status: "error", kind: "session_lock_unavailable", messageKey: "identityRepair.logoutUnavailable", message: urbanoAuthText("identityRepair.logoutUnavailable", "This browser cannot safely coordinate sign-out. Use a current browser and try again.") };
          return passwordFailure("network");
        }
      })();
      signOutInFlight = operation;
      try { return await operation; }
      finally { if (signOutInFlight === operation) signOutInFlight = null; }
    },

    /** Returns the current Supabase access token, or null if signed out. */
    async getAccessToken() {
      const client = await getClient();
      const { data } = await readSession(client);
      return (data && data.session && data.session.access_token) || null;
    },

    /**
     * Registers a callback fired on every Auth state change (sign in,
     * sign out, token refresh). Returns an unsubscribe function.
     */
    async onAuthStateChange(callback) {
      authChangeCallbacks.push(callback); // before the client: a first load that fails must not lose the subscription
      await getClient();
      return () => {
        authChangeCallbacks = authChangeCallbacks.filter(
          (cb) => cb !== callback
        );
      };
    },

    /**
     * Registers a callback fired SYNCHRONOUSLY, before anything is looked up, the moment the signed-in person changes or signs out
     * (never for a token refresh or a repeated event for the same person). It receives { userId } only (no personal data). Use it to
     * drop whatever on screen belonged to the previous person at once; onIdentityChange follows with the new state. Returns an
     * unsubscribe function.
     */
    async onIdentityReset(callback) {
      identityResetCallbacks.push(callback); // before the client: a first load that fails must not lose the subscription
      await getClient();
      return () => {
        identityResetCallbacks = identityResetCallbacks.filter((cb) => cb !== callback);
      };
    },

    /**
     * Registers a callback fired only when WHO is signed in, or how far
     * their account is, changes: signing in, signing out, a different
     * person, or a first-time member finishing their profile. It is NOT
     * fired for token refreshes or repeated events for the same person,
     * so it is safe for a page to rebuild itself from it. The callback
     * receives the new state. Returns an unsubscribe function.
     */
    async onIdentityChange(callback) {
      identityCallbacks.push(callback); // before the client: a first load that fails must not lose the subscription
      await getClient();
      return () => {
        identityCallbacks = identityCallbacks.filter((cb) => cb !== callback);
      };
    },

    /** Fired when what getState() answered from this tab's memory turned out wrong, or could not be confirmed. */
    onRememberedMemberWrong(callback) {
      rememberedWrongCallbacks.push(callback);
    },

    /** Fired if the client finds, after the page has painted, that the link in the address did not work here. */
    onLinkError(callback) {
      linkErrorCallbacks.push(() => callback(pendingLinkError));
    },

    /** Fired when who is signed in could not be read; onIdentityChange follows once a later read works. */
    async onIdentityUnavailable(callback) {
      identityUnavailableCallbacks.push(callback);
      await getClient();
      return () => {
        identityUnavailableCallbacks = identityUnavailableCallbacks.filter((cb) => cb !== callback);
      };
    },

    /**
     * Opens the sign-in panel on this page. An intent (for example
     * { kind: "predict", matchId }) is remembered until it is consumed
     * after sign-in, cleared on sign-out, or 30 minutes pass.
     * Returns false if this page has no sign-in panel.
     */
    openSignIn(options) {
      if (options && options.intent) storeIntent(options.intent);
      if (!signInOpener) return false;
      signInOpener({ mode: options && options.mode });
      return true;
    },

    /** The remembered intended action, without clearing it. */
    peekIntent() {
      return readIntent();
    },

    /** The remembered intended action, cleared as it is returned (null if none). */
    consumeIntent() {
      const intent = readIntent();
      removeIntent();
      return intent;
    },

    clearIntent() {
      removeIntent();
    },

    /**
     * Wires a "Sign in with URBANO" button to the real sign-in flow.
     * Deliberately builds its own minimal inline panel rather than
     * requiring each of the pages that call this to carry their
     * own sign-in markup — "use the existing shell seam," not a
     * redesign of any page.
     *
     * options (all optional; omitting them keeps the original behavior exactly):
     *   accountLink  an <a hidden> the page owns. When a person is signed in it shows "Hi, {name}" (a real link, to the page's own
     *                profile address) in place of the button; signed out, it is hidden again and the button returns.
     */
    attachSignInButton(buttonEl, statusEl, options) {
      if (!buttonEl) return;
      // An invalid, used or expired sign-in link is read (and removed from the address bar) once per page load.
      const linkError = readLinkErrorOnce();
      createSignInPanel(this, buttonEl, statusEl, (opener) => {
        signInOpener = opener;
      }, options || {}, linkError);
    },
  };

  return api;
})();

/**
 * Builds and wires the inline account-entry panel:
 *   Enter URBANO -> Log in | Create account -> Email | Phone -> code ->
 *   (first-time only) display name -> signed in.
 * Kept as a plain function outside the UrbanoAuth object (rather than a
 * method) so it can freely close over its own panel-local DOM state
 * without polluting the public API surface. All user-supplied text is
 * placed with textContent, never parsed as HTML.
 */
// The window's look. Its identity is the parent brand, URBANO: charcoal and ivory, gold only on the field being typed in, no purple.
// (The Founder's choice of 2026-12-11.) Everything is scoped to the window, and specific enough that a page's own button, input and
// heading rules do not reach inside it.
const SIGNIN_SCOPE = '[data-urbano-signin-panel][role="dialog"]';
const SIGNIN_MESSAGE_COLOR = "#b9b4a9";
const SIGNIN_ERROR_COLOR = "#ff9d94";
const SIGNIN_STYLE = [
  "*{box-sizing:border-box}",
  ".us-close{position:absolute;top:16px;left:16px;width:36px;height:36px;min-height:0;margin:0;padding:0;display:flex;align-items:center;justify-content:center;background:#1a1a1a;border:1px solid #2a2a2a;border-radius:99px;color:#f5f1e8;cursor:pointer}",
  ".us-close[hidden]{display:none}",
  ".us-lockup{display:flex;justify-content:center;margin:30px 0 28px}",
  ".us-lockup img{display:block;width:168px;height:auto;max-width:70%;margin:0;padding:0;border:0;border-radius:0}",
  ".us-title{margin:0 0 6px;padding:0;font-family:inherit;font-size:25px;font-weight:700;line-height:1.2;text-align:left;color:#f5f1e8;letter-spacing:-.022em;text-transform:none}",
  ".us-sub{margin:0 0 22px;padding:0;font-size:14px;line-height:1.45;text-align:left;color:#98948b;overflow-wrap:anywhere}",
  ".us-field{display:block;position:relative;margin:0 0 18px;text-align:left}",
  ".us-label{display:block;margin:0 0 8px;padding:0;font-size:11px;font-weight:600;line-height:1.3;color:#98948b;text-align:left;letter-spacing:.2em;text-transform:uppercase}",
  // 16px keeps a phone from zooming the page when a field takes the focus.
  ".us-input{display:block;width:100%;height:52px;margin:0;padding:0 16px;border-radius:14px;border:1px solid #2a2a2a;background:#1a1a1a;color:#f5f1e8;font-family:inherit;font-size:16px;line-height:normal;box-shadow:none}",
  ".us-input::placeholder{color:#77736a;opacity:1}",
  ".us-input:focus{outline:none;border-color:rgba(212,175,55,.55);box-shadow:none}",
  // A password manager repaints a filled field light; this keeps it as drawn.
  ".us-input:-webkit-autofill{-webkit-box-shadow:0 0 0 1000px #1a1a1a inset;-webkit-text-fill-color:#f5f1e8;caret-color:#f5f1e8}",
  ".us-input.us-with-icon{padding-left:46px}",
  ".us-secret .us-input{padding-right:48px}",
  ".us-box{position:relative}",
  ".us-icon{position:absolute;top:50%;left:16px;width:19px;height:19px;margin-top:-9.5px;color:#77736a;pointer-events:none}",
  ".us-eye{position:absolute;top:10px;right:10px;width:32px;height:32px;min-height:0;margin:0;padding:0;display:flex;align-items:center;justify-content:center;background:none;border:0;border-radius:8px;color:#77736a;cursor:pointer}",
  ".us-eye[aria-pressed=true]{color:#f5f1e8}",
  ".us-btn{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;min-height:52px;margin:0;padding:8px 16px;border-radius:14px;font-family:inherit;font-size:15px;font-weight:700;line-height:1.3;letter-spacing:normal;text-transform:none;cursor:pointer;box-shadow:none}",
  ".us-btn:disabled{opacity:.55;cursor:default}",
  ".us-primary{background:#d4af37;border:0;color:#0a0a0a}",
  ".us-ghost{background:transparent;border:1px solid #4a4a4a;color:#f5f1e8}",
  ".us-link{display:inline;width:auto;margin:0;padding:0;background:none;border:0;font-family:inherit;font-size:13px;font-weight:600;line-height:1.5;color:#d4af37;text-decoration:none;cursor:pointer;letter-spacing:normal;text-transform:none}",
  ".us-center{margin:14px 0 0;text-align:center}",
  ".us-forgot{margin:-6px 0 18px;text-align:right}",
  ".us-new{margin:22px 0 0;font-size:14px;line-height:1.5;text-align:center;color:#a5a198}",
  ".us-new .us-link{margin-left:6px;font-size:14px;font-weight:700}",
  ".us-row{display:flex;justify-content:space-between;gap:12px;margin:12px 0 0}",
  ".us-toggles{display:flex;gap:8px;margin:0 0 14px}",
  ".us-toggle{flex:1;min-height:40px;margin:0;padding:6px 10px;border-radius:12px;border:1px solid #2a2a2a;background:#1a1a1a;color:#f5f1e8;font-family:inherit;font-size:12.5px;font-weight:600;cursor:pointer}",
  ".us-toggle[aria-pressed=true]{background:rgba(212,175,55,.12);border-color:#d4af37;color:#d4af37}",
  ".us-toggle[aria-disabled=true]{border-color:#333;color:#77736a;cursor:default}",
  ".us-msg{margin:10px 0 0;padding:0;min-height:16px;font-size:12.5px;line-height:1.45;text-align:center}",
  ".us-msg:empty{margin:0;min-height:0}",
  ".us-hint{margin:-10px 0 18px;padding:0;font-size:12px;line-height:1.45;text-align:left;color:#807b71}",
  ".us-labelrow{display:flex;align-items:center;gap:2px;margin:0 0 8px}",
  ".us-labelrow .us-label{margin:0}",
  ".us-info{display:flex;align-items:center;justify-content:center;width:28px;height:28px;min-height:0;margin:-7px 0;padding:0;background:none;border:0;border-radius:99px;color:#807b71;cursor:pointer}",
  ".us-info svg{width:16px;height:16px}",
  ".us-info[aria-expanded=true]{color:#d4af37}",
  ".us-tip{position:absolute;left:0;right:0;bottom:calc(100% + 6px);z-index:3;margin:0;padding:10px 12px;border-radius:12px;border:1px solid #3a3a3a;background:#1c1c1c;box-shadow:0 10px 26px rgba(0,0,0,.55);font-size:12px;line-height:1.45;text-align:left;color:#cfcac0;pointer-events:none}",
  ".us-tip[hidden]{display:none}",
  ".us-input[type=date]{-webkit-appearance:none;appearance:none;min-width:0;text-align:left;color-scheme:dark}",
  ".us-check{display:flex;align-items:flex-start;gap:10px;margin:0 0 18px;font-size:13px;line-height:1.5;text-align:left;color:#a5a198}",
  ".us-check input{flex:0 0 auto;width:20px;height:20px;margin:0;accent-color:#d4af37}",
  ".us-admin{display:block;margin:22px 0 0;padding:14px 0 2px;border-top:1px solid #1f1f1f;font-size:12px;font-weight:500;text-align:center;color:#807b71;text-decoration:none}",
  ".us-admin:hover,.us-admin:focus-visible{color:#f5f1e8;text-decoration:underline}",
  ".us-close:focus-visible,.us-eye:focus-visible,.us-btn:focus-visible,.us-link:focus-visible,.us-toggle:focus-visible,.us-info:focus-visible,.us-admin:focus-visible{outline:2px solid #f5f1e8;outline-offset:2px}",
].map((rule) => rule.split("}").filter(Boolean).map((part) => {
  const [selectors, body] = part.split("{");
  return selectors.split(",").map((selector) => SIGNIN_SCOPE + " " + selector).join(",") + "{" + body + "}";
}).join("")).join("\n");

function installSignInStyle() {
  if (document.querySelector("style[data-urbano-signin-style]")) return;
  const style = document.createElement("style");
  style.setAttribute("data-urbano-signin-style", "");
  style.textContent = SIGNIN_STYLE;
  (document.head || document.documentElement).appendChild(style);
}

let signInPanelCount = 0;

function createSignInPanel(auth, buttonEl, statusEl, registerOpener, options, linkError) {
  installSignInStyle();
  const panelNumber = ++signInPanelCount;
  const tr = urbanoAuthText;
  const accountLink = (options && options.accountLink) || null;
  // Opt-in (the administration portal): this panel can only LOG IN. It never offers "Create account", never asks for a code in
  // register mode (shouldCreateUser is always false) and never asks for a display name or creates a Gaming Member: an identity that
  // has no finished profile simply stays signed out of anything administrative. Omitting the option keeps every other page exactly
  // as it was. This shapes what THIS panel does; it is not a security boundary (the server checks authority on every request).
  const loginOnly = !!(options && options.accountEntry === "login-only");
  // The page is told too: the menu (urbanoMenu.js) has its own ways in, and must not offer there what this panel cannot do.
  if (loginOnly) document.documentElement.setAttribute("data-urbano-login-only", "");
  // Opt-in, independent of the entry mode: the KEY of a fixed return destination for the sign-in email link (see SIGN_IN_RETURN_TARGETS).
  // The panel never interprets it; requestCode resolves it, and a key that is not in the table changes nothing.
  const returnTo = options && typeof options.returnTo === "string" ? options.returnTo : null;
  // The wording of this mode is plain English of its own. Where the language module is loaded and set to Spanish, the same words come
  // from its table, under keys the ordinary window already uses: a new key would change the generated Spanish blocks of the public
  // pages. A page without the module reads as it always has.
  const portalText = (english, key) => {
    const i18n = typeof window !== "undefined" ? window.UrbanoI18n : undefined;
    return i18n && typeof i18n.getLang === "function" && i18n.getLang() === "es" && typeof i18n.has === "function" && i18n.has(key) ? i18n.t(key) : english;
  };
  const signedOutLabel = () => (loginOnly ? portalText("Sign in", "auth.login") : tr("auth.btn.signedOut", "Log in / Create account"));
  // The server will not send a second code to the same address inside its
  // per-user window (60 s on the production project as inspected on
  // 2026-10-22), so a shorter wait here would only turn a legitimate resend
  // into a rate-limit error, one an unknown address would never produce.
  const RESEND_COOLDOWN_SECONDS = 60;
  // A panel message is either a plain string (already final text, for example a message a server sent) or a descriptor
  // { key, fallback, vars } that is translated at the moment it is drawn, so changing language re-translates what is on screen.
  const msg = (key, fallback, vars) => ({ key, fallback, vars });
  function resolveMessage(message) {
    return message && typeof message === "object" ? tr(message.key, message.fallback, message.vars) : message || "";
  }
  // A server message is translated only when it is an exact, known one (see UrbanoI18n.serverMessageKey); otherwise it is shown as received.
  function serverMessage(text) {
    const i18n = typeof window !== "undefined" ? window.UrbanoI18n : undefined;
    const key = i18n && typeof i18n.serverMessageKey === "function" ? i18n.serverMessageKey(text) : null;
    return key ? msg(key, text) : text;
  }
  // The message of a result returned by the shared component: its key when it carries one.
  function resultMessage(result) {
    if (result.messageKey) return msg(result.messageKey, result.message, result.messageVars);
    return serverMessage(result.message);
  }

  // Resolving the real Auth state takes two network round-trips
  // (GET /api/gaming/config, then loading the Supabase client from its
  // CDN) before getState() can even check the — otherwise instant —
  // local session. Rather than let the button sit on its static HTML
  // default for that whole window only to flip
  // to "Hi, {name}" once resolved, hide it immediately and reveal the
  // correct state once known. visibility (not display) keeps its
  // layout space reserved, so nothing else in the header reflows when
  // it reappears.
  buttonEl.style.visibility = "hidden";

  const panel = document.createElement("div");
  panel.setAttribute("data-urbano-signin-panel", "");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", loginOnly ? portalText("Sign in", "auth.login") : tr("auth.panel.aria", "Log in or create an account"));
  panel.style.cssText = [
    "display:none",
    // A window in the middle of the screen over a dimmed page, not a box that hangs from the header: it is the same on every page
    // and on every screen size, and what is behind it is out of reach until it is closed.
    "position:fixed",
    "top:50%",
    "left:50%",
    "transform:translate(-50%, -50%)",
    "margin:0",
    "z-index:1000",
    "padding:20px 28px 18px",
    "width:min(400px, calc(100vw - 32px))",
    "max-height:calc(100vh - 32px)",
    "max-height:calc(100dvh - 32px)",
    "overflow-y:auto",
    "overscroll-behavior:contain",
    "box-sizing:border-box",
    "border-radius:24px",
    "border:1px solid rgba(124,58,237,0.3)",
    // The same purple glow as the cards of the site (public/glow.css); gold stays on what signs in.
    "background:radial-gradient(130% 60% at 100% 0%,rgba(124,58,237,0.17),transparent 64%) #0a0a0a",
    "color:#f5f1e8",
    // The window is dark on every page, whatever the page is.
    "color-scheme:dark",
    "box-shadow:0 30px 80px rgba(0,0,0,0.65),0 0 44px -8px rgba(124,58,237,0.4)",
    "text-align:left",
    "font-family:-apple-system,BlinkMacSystemFont,\"SF Pro Text\",\"Segoe UI\",Roboto,sans-serif",
    "font-size:14px",
  ].join(";");

  // What dims the page behind the window. A press on it is a press outside the window (see the document listener below).
  const backdrop = document.createElement("div");
  backdrop.setAttribute("data-urbano-signin-backdrop", "");
  backdrop.setAttribute("aria-hidden", "true");
  backdrop.style.cssText = "display:none;position:fixed;top:0;right:0;bottom:0;left:0;z-index:999;background:rgba(6,6,8,0.68);-webkit-backdrop-filter:blur(5px);backdrop-filter:blur(5px);cursor:pointer;";
  // A listener of its own (and the pointer cursor): without one, iOS Safari sends no click for a tap on the dimmed area.
  // The second tap of a double tap on the button that opens the window lands here: it must not close what the first one opened.
  let backdropQuietUntil = 0;
  backdrop.addEventListener("click", (event) => {
    if (event.detail > 1 || (event.isTrusted && Date.now() < backdropQuietUntil)) { event.stopPropagation(); return; }
    if (step === "username") return; // that window opened by itself: a stray tap outside does not count as «Ahora no»
    if (panelOpen) closePanel();
  });

  let navigationQuietUntil = 0;
  panel.addEventListener("click", (event) => {
    if (event.detail > 1 || (event.isTrusted && Date.now() < navigationQuietUntil)) {
      event.preventDefault(); event.stopImmediatePropagation(); return;
    }
    if (event.target.closest("[data-change], [data-back], [data-switch-mode], [data-create-instead]")) navigationQuietUntil = Date.now() + 350;
  }, true);
  buttonEl.insertAdjacentElement("afterend", panel);
  panel.insertAdjacentElement("afterend", backdrop);

  let mode = loginOnly ? "login" : null; // "login" | "register"
  let channel = "email"; // "email" | "phone"
  let identifier = ""; // the email address, or the E.164 number, a code was sent to
  let typedIdentifier = ""; // what the person typed (kept when they go back)
  let step = loginOnly ? "password" : "entry"; // entry | method | password | registerPassword | code | codeProfile | displayName | welcomeBack | verifyOffer | verifyCode | verifyDone
  let panelOpen = false;
  let phoneAvailable = false;
  let quickRegistration = false;
  let incompleteProfile = false;
  // Bumped whenever the journey is restarted, abandoned or signed out. A
  // reply that arrives for an older flow is ignored, never applied.
  let flowId = 0;
  let busy = false; // one request at a time per panel: a double click is one request
  let verifiedCodeUserId = null;
  let formOwner = null;
  let shownAuthUserId = null;
  let profileWriteUncertain = false;
  let typedName = ""; // the name last sent, so a check that finds nothing gives it back
  let accessNotice = false; // the header's "could not verify" line is up
  let accessUnverified = false; // ...and there IS a session it could not verify
  let panelStateSequence = 0;
  let checkingCodeFlow = null;
  let resendReadyAt = 0;
  let resendTimer = null;
  let lastMessage = { message: "", error: false };
  let shownDisplayName = ""; // the name the signed-in header shows (kept so a language change can redraw it)
  let welcomeState = null; // what the "welcome back" screen shows (kept for the same reason)
  let shownStatus = "unauthenticated"; // what the header currently shows: unauthenticated | profile_incomplete | authenticated
  let justOpened = false; // the click that opened the panel must not also count as an outside click
  // Whose password this panel has just proved (signed in with it) or just set (right after the code that verified the address). Only a
  // user id, never a password. The name step asks for a password only for a person this panel has not already done either for.
  let passwordKnownFor = null;
  // Creating an account: what has been filled in (kept while the window is redrawn; never the password), the two texts shown, and,
  // once the account exists, whose address the window is offering to verify.
  let signupDraft = emptySignupDraft();
  let signupDocs = null; // [{ key, version, sha256 }] as the site publishes them
  let signupEmail = "";
  let signupOwner = null;
  let rename = null; // the account being asked for a new username: { memberId, current, reason, repeatedKey }

  function emptySignupDraft() {
    return { name: "", sex: "", birthDate: "", accepted: false };
  }

  function node(tag, options, children) {
    const element = document.createElement(tag);
    const opts = options || {};
    if (opts.style) element.style.cssText = opts.style;
    if (opts.className) element.className = opts.className;
    if (opts.text !== undefined) element.textContent = opts.text;
    if (opts.attrs) {
      Object.keys(opts.attrs).forEach((name) => element.setAttribute(name, opts.attrs[name]));
    }
    (children || []).forEach((child) => child && element.appendChild(child));
    return element;
  }

  function title(text) {
    return node("h2", { text, className: "us-title" });
  }

  function note(text) {
    return node("div", { text, className: "us-sub" });
  }

  function button(label, dataAttr, secondary) {
    const element = node("button", {
      text: label,
      attrs: { type: "button", [dataAttr]: "" },
      className: "us-btn " + (secondary ? "us-ghost" : "us-primary"),
    });
    return secondary ? element : arrowed(element);
  }

  function arrowed(element) {
    element.appendChild(icon([["path", { d: "M4 12h15" }], ["path", { d: "m13 6 6 6-6 6" }]]));
    return element;
  }

  function linkButton(label, dataAttr) {
    return node("button", { text: label, attrs: { type: "button", [dataAttr]: "" }, className: "us-link" });
  }

  function centered(child) {
    return node("div", { className: "us-center" }, [child]);
  }

  // Line icons are built as nodes: no markup string is ever parsed here.
  function icon(shapes) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    Object.entries({ width: "20", height: "20", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.8", "aria-hidden": "true", focusable: "false" })
      .forEach(([name, value]) => svg.setAttribute(name, value));
    shapes.forEach(([tag, attrs]) => {
      const shape = document.createElementNS("http://www.w3.org/2000/svg", tag);
      Object.entries(attrs).forEach(([name, value]) => shape.setAttribute(name, value));
      svg.appendChild(shape);
    });
    return svg;
  }

  function field(labelText, name, input) {
    input.id = "urbano-signin-" + panelNumber + "-" + name;
    input.className = "us-input";
    const label = node("label", { text: labelText, className: "us-label", attrs: { for: input.id } });
    const box = node("div", { className: "us-box" }, [input]);
    const shapes = input.type === "email" ? [["rect", { x: "3", y: "5", width: "18", height: "14", rx: "2" }], ["path", { d: "m3.5 7 8.5 6 8.5-6" }]]
      : input.type === "password" ? [["rect", { x: "5", y: "10.5", width: "14", height: "10", rx: "2" }], ["path", { d: "M8 10.5V8a4 4 0 0 1 8 0v2.5" }]] : null;
    if (shapes) {
      const mark = icon(shapes);
      mark.setAttribute("class", "us-icon");
      input.className = "us-input us-with-icon";
      box.appendChild(mark);
    }
    return node("div", { className: "us-field" }, [label, box]);
  }

  // A password field with a control that shows what is being typed. Nothing is remembered: a redrawn screen hides it again.
  function secretField(labelText, name, input) {
    const wrapper = field(labelText, name, input);
    wrapper.className = "us-field us-secret";
    const showLabel = () => (loginOnly ? portalText("Show password", "auth.password.show") : tr("auth.password.show", "Show password"));
    const hideLabel = () => (loginOnly ? portalText("Hide password", "auth.password.hide") : tr("auth.password.hide", "Hide password"));
    const eye = node("button", { className: "us-eye", attrs: { type: "button", "data-reveal": "", "aria-pressed": "false", "aria-label": showLabel() } });
    eye.appendChild(icon([["path", { d: "M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7z" }], ["circle", { cx: "12", cy: "12", r: "3" }]]));
    eye.addEventListener("click", () => {
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      eye.setAttribute("aria-pressed", String(show));
      eye.setAttribute("aria-label", show ? hideLabel() : showLabel());
    });
    wrapper.querySelector(".us-box").appendChild(eye);
    return wrapper;
  }

  // A field's rule waits behind an «i» beside its name: a mouse over it shows it and a press keeps it (a phone has no mouse).
  // It floats over the window, so showing it moves nothing, and the field still points at it for a screen reader.
  let fieldRules = []; // the rules on the screen: a press elsewhere or Escape puts an open one away
  const liveFieldRules = () => (fieldRules = fieldRules.filter((each) => each.info.isConnected));
  const withPasswordRule = (wrapper, input) => withRule(wrapper, input, "password",
    tr("passwordEntry.policy", "Use at least 10 characters, with letters and numbers. Your password must also meet the account's security requirements."),
    tr("passwordEntry.info", "Password requirements"));
  const withNameRule = (wrapper, input) => withRule(wrapper, input, "name",
    tr("signup.nameRule", "You can use letters, numbers, dots (.) and underscores (_), 3 to 30 in total. Spaces, accents, ñ and other symbols are not allowed. A dot may not go first, last or twice in a row."), tr("signup.nameRuleInfo", "Username rules"));
  function withRule(wrapper, input, kind, text, about) {
    const rule = node("div", { text, className: "us-tip", attrs: { id: input.id + "-rule", ["data-" + kind + "-rule"]: "" } });
    const info = node("button", { className: "us-info", attrs: { type: "button", ["data-" + kind + "-info"]: "", "aria-label": about, "aria-expanded": "false", "aria-controls": rule.id } });
    info.appendChild(icon([["circle", { cx: "12", cy: "12", r: "9" }], ["path", { d: "M12 11v5.5M12 7.5h.01" }]]));
    input.setAttribute("aria-describedby", rule.id);
    const label = wrapper.querySelector(".us-label");
    const heading = node("div", { className: "us-labelrow" });
    wrapper.insertBefore(heading, label);
    heading.appendChild(label);
    heading.appendChild(info);
    wrapper.insertBefore(rule, wrapper.querySelector(".us-box"));
    let pinned = false, hovered = false;
    const draw = () => { rule.hidden = !(pinned || hovered); info.setAttribute("aria-expanded", String(!rule.hidden)); };
    const close = () => { const open = !rule.hidden; pinned = hovered = false; draw(); return open; };
    info.addEventListener("click", () => { if (pinned) close(); else { pinned = true; draw(); } });
    info.addEventListener("pointerenter", (event) => { if (event.pointerType === "mouse") { hovered = true; draw(); } });
    info.addEventListener("pointerleave", (event) => { if (event.pointerType === "mouse") { hovered = false; draw(); } });
    info.addEventListener("blur", () => { pinned = false; draw(); });
    draw();
    fieldRules.push({ rule, info, close });
    return wrapper;
  }

  // Every screen of the window: the close control, the URBANO lockup, then the screen's own content.
  let closeControl = null;
  let lockup = null;
  function show(...children) {
    if (!closeControl) {
      closeControl = node("button", { className: "us-close", attrs: { type: "button", "data-close": "" } });
      closeControl.appendChild(icon([["path", { d: "M6 6l12 12M18 6L6 18" }]]));
      closeControl.addEventListener("click", dismissPanel);
      // Made on the first draw, not with the window: a page nobody signs in on never asks for the picture.
      lockup = node("div", { className: "us-lockup" }, [node("img", { attrs: { src: "/assets/brand/urbano-horizontal.png", alt: "URBANO", width: "172", height: "41" } })]);
    }
    closeControl.setAttribute("aria-label", loginOnly ? portalText("Close", "auth.close") : tr("auth.close", "Close"));
    closeControl.hidden = step === "welcomeBack"; // that screen is left with its own button
    panel.replaceChildren(closeControl, lockup, ...children.filter(Boolean));
  }

  // The close control does what Escape does. In the login-only window it also gives the attempt up, as its "Close" link did.
  function dismissPanel() {
    if (loginOnly) abandonFlow();
    closePanel();
    if (typeof buttonEl.focus === "function" && buttonEl.style.display !== "none" && buttonEl.style.visibility !== "hidden") buttonEl.focus({ preventScroll: true });
  }

  function messageLine() {
    const line = node("p", { className: "us-msg", attrs: { "data-msg": "", role: "status", "aria-live": "polite" } });
    line.textContent = resolveMessage(lastMessage.message);
    line.style.color = lastMessage.error ? SIGNIN_ERROR_COLOR : SIGNIN_MESSAGE_COLOR;
    return line;
  }

  function setPanelMessage(message, isError) {
    lastMessage = { message: message || "", error: !!isError };
    const el = panel.querySelector("[data-msg]");
    if (!el) return;
    el.textContent = resolveMessage(lastMessage.message);
    el.style.color = isError ? SIGNIN_ERROR_COLOR : SIGNIN_MESSAGE_COLOR;
  }

  // While a request is in flight the action buttons are off (a double click is one request), but Back, "different
  // email/number" and the mode switch stay usable: the person can always leave a slow request, and its late answer is ignored.
  function setBusy(value) {
    busy = value;
    panel.querySelectorAll("[data-send], [data-verify], [data-continue], [data-password-submit], [data-retry-code-profile], [data-register-password], [data-signup-send], [data-signup-verify], [data-username-save]").forEach((b) => {
      b.disabled = value;
    });
    refreshResendLabel();
  }

  function abandonFlow() {
    flowId += 1;
    verifiedCodeUserId = null;
    checkingCodeFlow = null;
    setBusy(false);
    stopResendTimer();
  }

  function goTo(nextStep, message, isError) {
    step = nextStep;
    lastMessage = { message: message || "", error: !!isError };
    renderStep();
  }

  function openPanel(options) {
    if (shownStatus === "authenticated") return; // signed in: there is nothing to log in to
    if (accessUnverified) {
      auth.getState().then((state) => {
        applyState(state);
        if (state.status !== "authenticated") openPanel(options);
      }).catch(() => { renderUnavailable(); showUnverified(); });
      return;
    }
    panelOpen = true;
    justOpened = true;
    backdropQuietUntil = Date.now() + 350;
    setTimeout(() => {
      justOpened = false;
    }, 0);
    setPanelVisible(true);
    const requestedMode = options && options.mode;
    if (incompleteProfile) {
      goTo("displayName", msg("auth.msg.lastStep", "One last step to finish creating your account."));
      setBusy(busy); // a request that is still out keeps its button off on the redrawn screen
      return;
    }
    if (requestedMode === "login" || requestedMode === "register") {
      const next = loginOnly ? "login" : requestedMode;
      // Asking for the other journey (Log in -> Create account) starts it; asking for the one already on screen leaves it as it is.
      if (mode !== null && mode !== next) { abandonFlow(); step = "entry"; lastMessage = { message: "", error: false }; }
      mode = next;
      if (step === "entry") step = firstStepFor(next);
    }
    renderStep();
    setBusy(busy); // pressing "Log in" again while a request is out redraws the screen: its button must still be off until the answer
    auth
      .getAuthMethods()
      .then((methods) => {
        const registrationChanged = quickRegistration !== (methods.quickRegistration === true);
        quickRegistration = methods.quickRegistration === true;
        if (registrationChanged && panelOpen && mode === "register" && step === "method") renderStep();
        if (phoneAvailable !== methods.phone) {
          phoneAvailable = methods.phone;
          if (panelOpen && step === "method") renderStep();
        }
      })
      .catch(() => {});
  }

  function closePanel() {
    // Put away while asking for a new username: not asked again in this tab.
    if (step === "username" && rename) {
      try { window.sessionStorage.setItem(USERNAME_LATER_KEY, rename.memberId); } catch (_) { /* no storage: ask again */ }
    }
    // Hiding a busy panel is not abandoning the request. Explicit back/change-address actions invalidate it; a hidden
    // verification still resolves against its original identity. Preserve Home's in-flight journey when its menu opens.
    panelOpen = false;
    panel.querySelectorAll("[data-password], [data-new-password], [data-new-password-confirm]").forEach((field) => { field.value = ""; });
    // The next person to open the window on this device starts with nobody's gender, birth date or acceptance.
    signupDraft = { ...emptySignupDraft(), name: signupDraft.name };
    setPanelVisible(false);
    stopResendTimer();
  }

  // The window and the dimming behind it come and go together. (The page watches this window's own style attribute.)
  function setPanelVisible(visible) {
    panel.style.display = visible ? "block" : "none";
    backdrop.style.display = visible ? "block" : "none";
  }

  // Log in is by email and password; a code is only for verifying an address (creating an account, or setting a password).
  function firstStepFor(journey) {
    if (journey !== "login" && quickRegistration) return "registerPassword";
    return journey === "login" ? "password" : "method";
  }

  // What sits at the very bottom of the first screens: quiet, so that nobody who is not looking for it finds it in the way.
  function adminAccessLink() {
    if (loginOnly) return document.createDocumentFragment();
    return node("a", { text: tr("auth.adminAccess", "Admin access"), attrs: { href: "/admin.html", "data-admin-access": "" }, className: "us-admin" });
  }

  // ---- resend countdown ------------------------------------------------

  function stopResendTimer() {
    if (resendTimer) {
      clearInterval(resendTimer);
      resendTimer = null;
    }
  }

  function secondsUntilResend() {
    return Math.max(0, Math.ceil((resendReadyAt - Date.now()) / 1000));
  }

  function refreshResendLabel() {
    const resend = panel.querySelector("[data-resend]");
    if (!resend) return;
    const seconds = secondsUntilResend();
    resend.textContent = seconds > 0 ? tr("auth.code.resendIn", "Resend code in {s}s", { s: seconds }) : tr("auth.code.resend", "Resend code");
    resend.disabled = busy || seconds > 0;
    resend.style.opacity = resend.disabled ? "0.5" : "1";
    resend.style.cursor = resend.disabled ? "default" : "pointer";
  }

  function startResendCountdown(seconds) {
    resendReadyAt = Date.now() + seconds * 1000;
    stopResendTimer();
    resendTimer = setInterval(() => {
      refreshResendLabel();
      if (secondsUntilResend() <= 0) stopResendTimer();
    }, 1000);
    refreshResendLabel();
  }

  // ---- screens ------------------------------------------------------------

  function renderMethod() {
    if (channel === "phone" && !phoneAvailable) channel = "email";
    const isLogin = mode === "login";
    const emailActive = channel === "email";
    const emailToggle = node("button", {
      text: tr("auth.method.email", "Email"),
      attrs: { type: "button", "data-method-email": "", "aria-pressed": String(emailActive) },
      className: "us-toggle",
    });
    const phoneActive = channel === "phone" && phoneAvailable;
    const phoneToggle = node("button", {
      text: phoneAvailable ? tr("auth.method.phone", "Phone") : tr("auth.method.phoneSoon", "Phone — not available yet"),
      attrs: { type: "button", "data-method-phone": "", "aria-pressed": String(phoneActive) },
      className: "us-toggle",
    });
    if (!phoneAvailable) {
      phoneToggle.setAttribute("aria-disabled", "true");
      phoneToggle.title = tr("auth.method.phoneSoonTitle", "Phone sign-in isn't available yet.");
    }
    const input = node("input", {
      attrs: emailActive
        ? { "data-contact": "", type: "email", placeholder: tr("auth.input.emailPlaceholder", "you@example.com"), autocomplete: "email", "aria-label": tr("auth.input.emailAria", "Email address") }
        : { "data-contact": "", type: "tel", placeholder: "+504 9999 9999", autocomplete: "tel", "aria-label": tr("auth.input.phoneAria", "Phone number") },
    });
    input.value = typedIdentifier;
    show(
      title(loginOnly ? portalText("Sign in", "auth.login") : isLogin ? tr("auth.login", "Log in") : tr("auth.register", "Create account")),
      note(isLogin ? tr("auth.method.loginNote", "Choose how to get your code.") : tr("auth.method.registerNote", "We'll send a code to confirm it's really you.")),
      node("div", { className: "us-toggles" }, [emailToggle, phoneToggle]),
      field(emailActive ? tr("auth.input.emailAria", "Email address") : tr("auth.input.phoneAria", "Phone number"), "contact", input),
      button(isLogin ? tr("auth.sendLogin", "Send login code") : tr("auth.sendVerification", "Send verification code"), "data-send"),
      emailActive ? null : note(tr("auth.phoneHint", "Use the country code, for example +504 9999 9999.")),
      messageLine(),
      loginOnly ? null : centered(linkButton(isLogin ? tr("auth.switch.toRegister", "Create an account instead") : tr("auth.switch.toLogin", "I already have an account"), "data-switch-mode")),
      adminAccessLink()
    );

    emailToggle.addEventListener("click", () => {
      if (channel === "email") return;
      channel = "email";
      typedIdentifier = "";
      goTo("method");
    });
    phoneToggle.addEventListener("click", () => {
      if (!phoneAvailable) {
        setPanelMessage(msg("auth.method.phoneSoonMsg", "Phone sign-in isn't available yet. Please use your email."), true);
        return;
      }
      if (channel === "phone") return;
      channel = "phone";
      typedIdentifier = "";
      goTo("method");
    });
    input.addEventListener("input", () => {
      typedIdentifier = input.value;
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        sendCode();
      }
    });
    panel.querySelector("[data-send]").addEventListener("click", sendCode);
    const switchMode = panel.querySelector("[data-switch-mode]");
    if (switchMode) {
      switchMode.addEventListener("click", () => {
        abandonFlow();
        mode = mode === "login" ? "register" : "login";
        goTo("method");
      });
    }
    input.focus();
  }

  // ---- creating an account ------------------------------------------------

  // The two texts an account is opened under, as the site publishes them now. Null when they cannot be read.
  async function loadSignupDocuments() {
    if (signupDocs) return signupDocs;
    try {
      const response = await fetch("/api/gaming/legal/documents", { cache: "no-store" });
      const body = response.ok ? await response.json() : null;
      const found = ["ACCOUNT_TERMS", "PRIVACY_NOTICE"].map((key) => ((body && body.documents) || []).find((entry) => entry.key === key && entry.current && entry.scope && entry.scope.kind === "GLOBAL"));
      if (!found.every(Boolean)) return null;
      signupDocs = found.map((entry) => ({ key: entry.key, version: entry.version, sha256: entry.sha256 }));
    } catch (_) { return null; }
    return signupDocs;
  }

  function documentAddress(key) {
    const entry = (signupDocs || []).find((item) => item.key === key);
    return "/legal.html?doc=" + key + (entry ? "&version=" + encodeURIComponent(entry.version) : "");
  }

  // Each link names the very version that will be recorded as accepted.
  function linkSignupDocuments() {
    panel.querySelectorAll("[data-signup-doc]").forEach((link) => link.setAttribute("href", documentAddress(link.getAttribute("data-signup-doc"))));
  }

  // The day it is in Honduras, which is what the server compares a date of birth with.
  function todayInHonduras() {
    try { return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Tegucigalpa", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()); }
    catch (_) { return new Date().toISOString().slice(0, 10); }
  }

  function renderRegisterPassword() {
    const email = node("input", { attrs: { type: "email", "data-contact": "", autocomplete: "username", "aria-label": tr("auth.input.emailAria", "Email address") } });
    email.value = typedIdentifier;
    const password = node("input", { attrs: { autocomplete: "new-password", type: "password", "data-password": "", "aria-label": tr("passwordEntry.label", "Password"), minlength: "10", maxlength: "128" } });
    const name = node("input", { attrs: { type: "text", "data-signup-name": "", autocomplete: "nickname", maxlength: "30", "aria-label": tr("signup.name", "Username") } });
    name.value = signupDraft.name;
    const birthDate = node("input", { attrs: { type: "date", "data-signup-birthdate": "", autocomplete: "bday", min: "1900-01-01", max: todayInHonduras(), "aria-label": tr("signup.birthDate", "Date of birth") } });
    birthDate.value = signupDraft.birthDate;
    const sexes = [["male", tr("signup.male", "Man")], ["female", tr("signup.female", "Woman")], ["prefer_not_to_say", tr("signup.noAnswer", "Prefer not to say")]];
    const sexChoices = sexes.map(([value, text]) => node("button", { text, className: "us-toggle", attrs: { type: "button", "data-signup-sex": value, "aria-pressed": String(signupDraft.sex === value) } }));
    const accept = node("input", { attrs: { type: "checkbox", "data-signup-accept": "", id: "urbano-signin-" + panelNumber + "-accept" } });
    accept.checked = signupDraft.accepted;
    const documentLink = (key, text) => node("a", { text, className: "us-link", attrs: { href: documentAddress(key), target: "_blank", rel: "noopener", "data-signup-doc": key } });
    show(
      title(tr("auth.register", "Create account")),
      note(tr("signup.note", "Fill in these details to create your account.")),
      field(tr("auth.input.emailAria", "Email address"), "email", email),
      withPasswordRule(secretField(tr("passwordEntry.label", "Password"), "password", password), password),
      withNameRule(field(tr("signup.name", "Username"), "username", name), name),
      node("p", { className: "us-hint", text: tr("signup.nameHint", "Your name on URBANO Gaming. No one else can have it.") }),
      node("div", { className: "us-field" }, [
        node("span", { className: "us-label", text: tr("signup.sex", "Gender") }),
        node("div", { className: "us-toggles", attrs: { role: "group", "aria-label": tr("signup.sex", "Gender") } }, sexChoices),
      ]),
      field(tr("signup.birthDate", "Date of birth"), "birthdate", birthDate),
      node("div", { className: "us-check" }, [
        accept,
        node("label", { attrs: { for: accept.id } }, [
          node("span", { text: tr("signup.acceptStart", "I accept the") + " " }),
          documentLink("ACCOUNT_TERMS", tr("signup.terms", "Account Terms")),
          node("span", { text: " " + tr("signup.acceptMiddle", "and confirm I have read the") + " " }),
          documentLink("PRIVACY_NOTICE", tr("signup.privacy", "Privacy Notice")),
          node("span", { text: "." }),
        ]),
      ]),
      button(tr("auth.register", "Create account"), "data-register-password"),
      messageLine(),
      centered(linkButton(tr("auth.login", "Log in"), "data-switch-mode"))
    );
    email.addEventListener("input", () => { typedIdentifier = email.value; });
    name.addEventListener("input", () => { signupDraft.name = name.value; });
    ["input", "change"].forEach((kind) => birthDate.addEventListener(kind, () => { signupDraft.birthDate = birthDate.value; }));
    accept.addEventListener("change", () => { signupDraft.accepted = accept.checked; });
    sexChoices.forEach((choice) => choice.addEventListener("click", () => {
      signupDraft.sex = choice.getAttribute("data-signup-sex");
      sexChoices.forEach((other) => other.setAttribute("aria-pressed", String(other === choice)));
    }));
    const submit = async () => {
      if (busy) return;
      const address = email.value.trim();
      const displayName = name.value.trim();
      const day = birthDate.value;
      // Read now: closing the window while this is being sent empties the password and forgets the gender.
      const sex = signupDraft.sex;
      const secret = password.value;
      // A name made only of characters nobody sees is no name. The server has the full rule.
      const seen = displayName.replace(/[\p{Cc}\p{Cf}\u115F\u1160\u2800\u3164\uFFA0\s]/gu, "");
      const missing = !address ? msg("auth.msg.emailEmpty", "Enter your email address.")
        : !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) ? msg("auth.msg.emailInvalid", "That doesn't look like an email address. Check it and try again.")
        : !meetsPasswordRule(password.value) ? msg("passwordEntry.policy", "Use at least 10 characters, with letters and numbers. Your password must also meet the account's security requirements.")
        : !seen ? msg("signup.nameMissing", "Choose a username.")
        : !sex ? msg("signup.sexMissing", "Choose an option under Gender.")
        : !day ? msg("signup.birthDateMissing", "Enter your date of birth.")
        : day < "1900-01-01" || day > todayInHonduras() ? msg("signup.birthDateInvalid", "Check your date of birth.")
        : !accept.checked ? msg("signup.acceptMissing", "To create the account, accept the Terms and the Privacy Notice.")
        : null;
      if (missing) { setPanelMessage(missing, true); return; }
      const myFlow = flowId;
      typedIdentifier = address;
      setBusy(true);
      setPanelMessage(msg("signup.creating", "Creating your account..."));
      let result;
      try {
        const documents = await loadSignupDocuments();
        result = documents
          ? await auth.registerWithPassword(address, secret, { displayName, sex, birthDate: day,
              acceptances: documents.map((entry) => ({ documentKey: entry.key, documentVersion: entry.version, contentSha256: entry.sha256 })) })
          : { status: "error", messageKey: "signup.termsUnavailable", message: "We couldn't load the terms. Try again." };
      } catch (_) {
        result = { status: "error", messageKey: "auth.err.network", message: "Couldn't reach the server. Check your connection and try again." };
      } finally { if (myFlow === flowId) setBusy(false); }
      if (myFlow !== flowId) { password.value = ""; return; }
      if (result.status === "authenticated") {
        password.value = "";
        passwordKnownFor = result.authUserId || null;
        signupDraft = emptySignupDraft();
        signupEmail = address;
        signupOwner = result.authUserId || null;
        renderSignedIn(result);
        identityChangedUnderHeader = false;
        const unsaved = result.detailsNotSaved ? msg("signup.detailsNotSaved", "We couldn't save your gender and date of birth. Add them in My profile.") : "";
        if (panelOpen) goTo("verifyOffer", unsaved, Boolean(unsaved));
      } else if (result.status === "profile_incomplete") {
        // The account exists and is signed in, but its name was not saved: only the name is asked for again.
        password.value = "";
        passwordKnownFor = result.authUserId || null;
        incompleteProfile = true;
        formOwner = result.authUserId;
        shownAuthUserId = result.authUserId;
        shownStatus = "profile_incomplete";
        buttonEl.setAttribute("data-urbano-state", shownStatus);
        identityChangedUnderHeader = false;
        goTo("displayName", msg("signup.nameNotSaved", "We couldn't save your username. Choose it again."), true);
      } else if (result.kind === "identity_changed") {
        password.value = "";
        abandonFlow();
        goTo("password", resultMessage(result), true);
        auth.getState().then(applyState).catch(renderUnavailable);
      } else {
        if (result.kind === "terms_changed") {
          signupDocs = null;
          signupDraft.accepted = false;
          accept.checked = false;
          loadSignupDocuments().then(linkSignupDocuments);
        }
        setPanelMessage(resultMessage(result), true);
        if (result.kind === "name_taken" || result.kind === "name_invalid") name.focus();
      }
    };
    panel.querySelector("[data-register-password]").addEventListener("click", submit);
    [email, password, name, birthDate].forEach((input) => input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } }));
    panel.querySelector("[data-switch-mode]").addEventListener("click", () => { password.value = ""; abandonFlow(); mode = "login"; goTo("password"); });
    loadSignupDocuments().then(linkSignupDocuments);
    email.focus();
  }

  // ---- right after creating an account: verify the address now, or later --------------------

  function signupVerifying() {
    return step === "verifyOffer" || step === "verifyCode" || step === "verifyDone";
  }

  function renderVerifyOffer() {
    const send = button(tr("signup.sendCode", "Send code"), "data-signup-send");
    send.setAttribute("data-signup-step", "");
    show(
      title(tr("signup.verifyTitle", "Verify your email")),
      note(tr("signup.verifyNote", "Your account is ready. We can send a code to {email}, or you can do it later.", { email: signupEmail })),
      send,
      messageLine(),
      centered(linkButton(tr("signup.skip", "Skip for now"), "data-signup-skip"))
    );
    send.addEventListener("click", sendSignupCode);
    panel.querySelector("[data-signup-skip]").addEventListener("click", closePanel);
    send.focus();
  }

  function renderVerifyCode() {
    const input = node("input", { attrs: { type: "text", "data-signup-code": "", inputmode: "numeric", autocomplete: "one-time-code", "aria-label": tr("auth.code.placeholder", "Verification code") } });
    const verify = button(tr("auth.code.verify", "Verify"), "data-signup-verify");
    verify.setAttribute("data-signup-step", "");
    const resend = linkButton(tr("auth.code.resend", "Resend code"), "data-resend");
    show(
      title(tr("auth.code.title", "Enter your code")),
      note(tr("signup.codeNote", "We sent a code to {email}. Type it here (the link in that email does not verify). It can take a minute; check spam too.", { email: signupEmail })),
      field(tr("auth.code.placeholder", "Verification code"), "signup-code", input),
      verify,
      node("div", { className: "us-row" }, [resend, linkButton(tr("signup.skip", "Skip for now"), "data-signup-skip")]),
      messageLine()
    );
    verify.addEventListener("click", verifySignupCode);
    input.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); verifySignupCode(); } });
    resend.addEventListener("click", sendSignupCode);
    panel.querySelector("[data-signup-skip]").addEventListener("click", closePanel);
    refreshResendLabel();
    if (secondsUntilResend() > 0 && !resendTimer) startResendCountdown(secondsUntilResend());
    input.focus();
  }

  function renderVerifyDone() {
    const done = button(tr("auth.continue", "Continue"), "data-signup-skip");
    done.setAttribute("data-signup-step", "");
    show(title(tr("signup.verified", "Email verified!")), note(tr("signup.verifiedNote", "You're all set.")), done);
    done.addEventListener("click", closePanel);
    done.focus();
  }

  // Sends the first code, or another one. The account is signed in already: a code here only proves the address.
  async function sendSignupCode() {
    const again = step === "verifyCode";
    if (busy || (again && secondsUntilResend() > 0)) return;
    const myFlow = flowId;
    setBusy(true);
    setPanelMessage(again ? msg("auth.msg.sendingNew", "Sending a new code...") : msg("auth.msg.sendingVerification", "Sending your verification code..."));
    let result;
    try { result = await auth.requestCode({ channel: "email", identifier: signupEmail, mode: "login" }); }
    catch (_) { result = { status: "error", messageKey: "auth.err.network", message: "Couldn't reach the server. Check your connection and try again." }; }
    finally { if (myFlow === flowId) setBusy(false); }
    if (myFlow !== flowId) return;
    if (result.status === "error") {
      setPanelMessage(resultMessage(result), true);
      if (result.kind === "rate_limited") startResendCountdown(result.retryAfterSeconds || 60);
      return;
    }
    startResendCountdown(RESEND_COOLDOWN_SECONDS);
    if (again) setPanelMessage(msg("auth.msg.resentRegister", "A new code is on its way. Older codes no longer work."));
    else goTo("verifyCode", "");
  }

  async function verifySignupCode() {
    if (busy || step !== "verifyCode") return;
    const input = panel.querySelector("[data-signup-code]");
    const code = ((input && input.value) || "").replace(/\s+/g, "");
    if (!code) { setPanelMessage(msg("auth.msg.codeEmptyEmail", "Enter the code from your email."), true); return; }
    const myFlow = flowId;
    checkingCodeFlow = myFlow;
    setBusy(true);
    setPanelMessage(msg("auth.msg.verifying", "Verifying..."));
    let result;
    try { result = await auth.verifyCode({ channel: "email", identifier: signupEmail, code }); }
    catch (_) { result = { status: "error", messageKey: "auth.err.network", message: "Couldn't reach the server. Check your connection and try again." }; }
    finally { if (myFlow === flowId) { checkingCodeFlow = null; setBusy(false); } }
    if (myFlow !== flowId) return;
    if (result.kind === "identity_changed") {
      abandonFlow();
      closePanel();
      auth.getState().then(applyState).catch(renderUnavailable);
      return;
    }
    if (result.status === "error") {
      setPanelMessage(resultMessage(result), true);
      if (result.kind === "code_invalid" && input) { input.value = ""; input.focus(); }
      return;
    }
    stopResendTimer();
    goTo("verifyDone", "");
    window.dispatchEvent(new window.CustomEvent("urbano:email-verified")); // a page showing «sin verificar» reads again
  }

  function renderPassword() {
    const email = node("input", { attrs: { type: "email", "data-contact": "", autocomplete: "username", placeholder: tr("auth.input.emailPlaceholder", "you@example.com"), "aria-label": tr("auth.input.emailAria", "Email address") } });
    email.value = typedIdentifier;
    const password = node("input", { attrs: { type: "password", "data-password": "", autocomplete: "current-password", "aria-label": tr("passwordEntry.label", "Password") } });
    const recovery = node("a", { text: loginOnly ? portalText("Set or recover my password", "passwordEntry.recover") : tr("passwordEntry.recover", "Set or recover my password"), attrs: { href: "/password.html" }, className: "us-link" });
    show(
      title(loginOnly ? portalText("Sign in", "auth.login") : tr("auth.login", "Log in")),
      note(loginOnly ? portalText("Sign in with your email and password.", "auth.login.note") : tr("auth.login.note", "Sign in with your email and password.")),
      field(loginOnly ? portalText("Email address", "auth.input.emailAria") : tr("auth.input.emailAria", "Email address"), "email", email),
      secretField(loginOnly ? portalText("Password", "passwordEntry.label") : tr("passwordEntry.label", "Password"), "password", password),
      node("div", { className: "us-forgot" }, [recovery]),
      button(loginOnly ? portalText("Sign in", "auth.login") : tr("auth.login", "Log in"), "data-password-submit"),
      messageLine(),
      loginOnly ? null : node("div", { className: "us-new" }, [
        node("span", { text: tr("auth.login.firstTime", "First time here?") }),
        linkButton(tr("auth.register", "Create account"), "data-switch-mode"),
      ]),
      adminAccessLink()
    );
    email.addEventListener("input", () => { typedIdentifier = email.value; });
    const submit = async () => {
      if (busy) return;
      const myFlow = flowId;
      setBusy(true);
      let result;
      try { result = await auth.signInWithPassword(email.value, password.value); }
      finally { password.value = ""; if (myFlow === flowId) { panel.querySelectorAll("[data-password]").forEach((input) => { input.value = ""; }); setBusy(false); } }
      if (myFlow !== flowId) return;
      if (result.status === "authenticated") { passwordKnownFor = result.authUserId || null; closePanel(); renderSignedIn(result); }
      else if (result.status === "profile_incomplete" && !loginOnly) {
        // Signed in, but no Gaming Member yet: the last step is the name, and this person has just proved a password.
        passwordKnownFor = result.authUserId || null;
        incompleteProfile = true;
        formOwner = result.authUserId;
        shownAuthUserId = result.authUserId;
        shownStatus = "profile_incomplete";
        buttonEl.setAttribute("data-urbano-state", shownStatus);
        identityChangedUnderHeader = false;
        goTo("displayName", msg("auth.msg.incompleteLogin", "We found your sign-in but no finished account. Choose a display name to finish."));
      }
      else if (result.status === "profile_incomplete") { closePanel(); renderSignedOut(true); } // the portal creates nobody: its page says what is missing
      else setPanelMessage(resultMessage(result), true);
    };
    panel.querySelector("[data-password-submit]").addEventListener("click", submit);
    password.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); submit(); } });
    email.addEventListener("keydown", (event) => { if (event.key === "Enter" && email.value.trim()) { event.preventDefault(); password.focus(); } });
    const switchMode = panel.querySelector("[data-switch-mode]");
    if (switchMode) switchMode.addEventListener("click", () => {
      typedIdentifier = email.value;
      password.value = "";
      abandonFlow();
      mode = "register";
      goTo("method");
    });
    (email.value ? password : email).focus();
  }

  function renderCode() {
    // Log in shows the same screen whether or not the address has an account,
    // so its wording is conditional and never claims a code was delivered.
    // The code length is the project's choice (8 digits in production, 6
    // locally): the screen never states it.
    const isPhone = channel === "phone";
    const intro = mode === "login"
      ? (isPhone
          ? tr("auth.code.introLoginPhone", "If {id} has an account, a text message with a code is on its way. It can take a minute to arrive.", { id: identifier })
          : tr("auth.code.introLoginEmail", "If {id} has an account, a code is on its way. It can take a minute to arrive; check your spam folder if you don't see it.", { id: identifier }))
      : (isPhone
          ? tr("auth.code.introRegisterPhone", "We sent a text message with a code to {id}. It can take a minute to arrive.", { id: identifier })
          : tr("auth.code.introRegisterEmail", "We sent a code to {id}. It can take a minute to arrive; check your spam folder if you don't see it.", { id: identifier }));
    const input = node("input", {
      attrs: {
        "data-code": "", type: "text", inputmode: "numeric", autocomplete: "one-time-code",
        placeholder: isPhone ? tr("auth.code.placeholder", "Verification code") : tr("auth.code.hint", "The one that reached your email"),
        "aria-label": tr("auth.code.placeholder", "Verification code"),
      },
    });
    const resend = node("button", {
      text: tr("auth.code.resend", "Resend code"),
      attrs: { type: "button", "data-resend": "" },
      className: "us-link",
    });
    show(
      title(tr("auth.code.title", "Enter your code")),
      note(intro),
      field(tr("auth.code.placeholder", "Verification code"), "code", input),
      button(tr("auth.code.verify", "Verify"), "data-verify"),
      node("div", { className: "us-row" }, [
        resend,
        linkButton(isPhone ? tr("auth.code.otherNumber", "Use a different number") : tr("auth.code.otherEmail", "Use a different email"), "data-change"),
      ]),
      mode === "login" && !loginOnly
        ? node("div", { className: "us-center" }, [
            node("span", { text: isPhone ? tr("auth.code.noCodePhone", "No code from your text message? ") : tr("auth.code.noCodeEmail", "No code from your email? "), className: "us-sub" }),
            linkButton(tr("auth.switch.toRegister", "Create an account instead"), "data-create-instead"),
          ])
        : null,
      messageLine()
    );
    panel.querySelector("[data-verify]").addEventListener("click", verifyCode);
    const createInstead = panel.querySelector("[data-create-instead]");
    if (createInstead) {
      createInstead.addEventListener("click", () => {
        // Creating an account is its own explicit choice; what was typed is kept.
        abandonFlow();
        mode = "register";
        goTo("method");
      });
    }
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        verifyCode();
      }
    });
    resend.addEventListener("click", resendCode);
    panel.querySelector("[data-change]").addEventListener("click", () => {
      abandonFlow();
      goTo("method");
    });
    refreshResendLabel();
    if (secondsUntilResend() > 0 && !resendTimer) {
      resendTimer = setInterval(() => {
        refreshResendLabel();
        if (secondsUntilResend() <= 0) stopResendTimer();
      }, 1000);
    }
    input.focus();
  }

  function renderCodeProfileRetry() {
    const retry = button(tr("verifiedCode.retry", "Retry sign-in check"), "data-retry-code-profile", true);
    const change = linkButton(
      channel === "phone" ? tr("auth.code.otherNumber", "Use a different number") : tr("auth.code.otherEmail", "Use a different email"),
      "data-change"
    );
    show(retry, centered(change), messageLine());
    retry.addEventListener("click", () => checkCodeSession(null));
    change.addEventListener("click", () => {
      abandonFlow();
      goTo("method");
    });
    retry.disabled = busy;
    retry.focus();
  }

  function renderDisplayName() {
    if (profileWriteUncertain) {
      const check = button(tr("identityRepair.checkSave", "Check saved profile"), "data-check-profile");
      show(note(tr("identityRepair.saveUnconfirmed", "We couldn't confirm the save. Check its status; don't submit it again.")), check, messageLine());
      check.addEventListener("click", () => saveDisplayName(null));
      return;
    }
    const input = node("input", {
      attrs: { "data-display-name": "", type: "text", maxlength: "30", placeholder: tr("auth.name.placeholder", "How you'll appear in games"), "aria-label": tr("auth.name.aria", "Display name") },
    });
    const fields = [input];
    const children = [
      title(tr("auth.name.title", "Choose your display name")),
      note(tr("auth.name.note", "This is how you'll appear in games.")),
      withNameRule(field(tr("auth.name.aria", "Display name"), "name", input), input),
    ];
    const settingPassword = passwordPending();
    if (settingPassword) {
      // The address has just been verified with a code; this is what the person logs in with from now on.
      const first = node("input", { attrs: { type: "password", "data-new-password": "", autocomplete: "new-password", "aria-label": tr("passwordEntry.new", "New password (at least 10, with letters and numbers)") } });
      const again = node("input", { attrs: { type: "password", "data-new-password-confirm": "", autocomplete: "new-password", placeholder: tr("auth.name.again", "Once more"), "aria-label": tr("passwordEntry.confirm", "Confirm password") } });
      children.push(note(tr("auth.name.passwordNote", "Choose a password to log in with next time.")),
        withPasswordRule(secretField(tr("passwordEntry.label", "Password"), "new-password", first), first),
        secretField(tr("passwordEntry.confirm", "Confirm password"), "new-password-confirm", again));
      fields.push(first, again);
    }
    children.push(button(settingPassword ? tr("auth.name.save", "Save and enter") : tr("auth.continue", "Continue"), "data-continue"), messageLine());
    show(...children);
    fields.forEach((field) => field.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        saveDisplayName(input);
      }
    }));
    panel.querySelector("[data-continue]").addEventListener("click", () => saveDisplayName(input));
    input.focus();
  }

  // When the password is refused there must be a way out: leave this session and verify the address again with a new code.
  function offerRestart() {
    if (panel.querySelector("[data-restart]")) return;
    const restart = linkButton(tr("auth.name.restart", "Start again with a new code"), "data-restart");
    panel.querySelector("[data-continue]").insertAdjacentElement("afterend", centered(restart));
    restart.addEventListener("click", async () => {
      if (busy) return;
      setBusy(true);
      const contact = identifier || typedIdentifier; // signing out forgets it
      const result = await auth.signOut();
      setBusy(false);
      if (result.status !== "unauthenticated") { setPanelMessage(resultMessage(result), true); return; }
      renderSignedOut(false);
      typedIdentifier = contact;
      openPanel({ mode: "register" });
    });
  }

  // A person who gets here through a code has no password yet: it is asked for together with the name. (Not in the portal, which never
  // creates anyone, nor for a phone number, which has none, nor for someone who has just signed in with theirs.)
  function passwordPending() {
    return !loginOnly && channel === "email" && !!formOwner && passwordKnownFor !== formOwner;
  }

  function renderWelcomeBack(state) {
    welcomeState = state;
    show(
      title(tr("auth.welcome.title", "Welcome back")),
      note(
        channel === "phone"
          ? tr("auth.welcome.phone", "This phone number already has an account, so we signed you in as {name}.", { name: state.displayName })
          : tr("auth.welcome.email", "This email already has an account, so we signed you in as {name}.", { name: state.displayName })
      ),
      button(tr("auth.continue", "Continue"), "data-welcome-continue")
    );
    panel.querySelector("[data-welcome-continue]").addEventListener("click", () => {
      closePanel();
      step = "entry";
      // After this press is over: on the Home, Escape presses this button and the same key would put the question away at once.
      setTimeout(() => offerUsername(state), 0);
    });
  }

  // ---- an older account whose username no longer follows the rules -----------------

  // Their name as it could be written under the rules: no accents or spaces. Only a starting point; the server decides.
  const suggestedUsername = (name) => String(name || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().replace(/\s+/g, ".")
    .replace(/[^A-Za-z0-9._]/g, "").replace(/\.{2,}/g, ".").replace(/^\.+/, "").slice(0, 30).replace(/\.+$/, "");

  function offerUsername(state) {
    const reason = state && state.usernameRequired;
    if (!reason || loginOnly || !state.gamingMemberId || !USERNAME_PAGES.includes(window.location.pathname)) return;
    if (signupVerifying() || step === "welcomeBack" || (panelOpen && step === "username")) return;
    try { if (window.sessionStorage.getItem(USERNAME_LATER_KEY) === state.gamingMemberId) return; } catch (_) { /* no storage: ask */ }
    rename = { memberId: state.gamingMemberId, current: state.displayName, reason, repeatedKey: state.repeatedNameKey };
    panelOpen = true;
    justOpened = true;
    backdropQuietUntil = Date.now() + 350;
    setTimeout(() => { justOpened = false; }, 0);
    setPanelVisible(true);
    goTo("username");
  }

  function renderUsername() {
    const input = node("input", { attrs: { "data-username": "", type: "text", maxlength: "30", autocomplete: "nickname", autocapitalize: "none", spellcheck: "false", "aria-label": tr("signup.name", "Username") } });
    const proposed = suggestedUsername(rename.current);
    input.value = rename.reason === "RULE" && proposed !== rename.current && proposed.length >= 3 ? proposed : "";
    const save = button(tr("signup.askSave", "Save"), "data-username-save");
    save.setAttribute("data-signup-step", ""); // the Home leaves this window open for someone who is signed in
    show(
      title(tr("signup.askTitle", "Choose your username")),
      note(rename.reason === "NOT_ALLOWED"
        ? tr("signup.askNotAllowed", "Your username, “{name}”, isn't allowed. Choose another one.", { name: rename.current })
        : tr("signup.askNote", "Usernames are now unique. You can use letters, numbers, dots (.) and underscores (_), 3 to 30 in total; spaces, accents, ñ and other symbols are not allowed. Yours, “{name}”, needs to change.", { name: rename.current })),
      withNameRule(field(tr("signup.name", "Username"), "username", input), input),
      save,
      centered(linkButton(tr("signup.askLater", "Not now"), "data-signup-skip")),
      messageLine()
    );
    save.addEventListener("click", () => saveUsername(input));
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        saveUsername(input);
      }
    });
    panel.querySelector("[data-signup-skip]").addEventListener("click", closePanel);
    input.focus();
  }

  async function saveUsername(input) {
    if (busy || !rename) return;
    const asked = rename;
    const name = input.value.trim();
    if (!name) { setPanelMessage(msg("auth.msg.nameEmpty", "Enter a display name."), true); return; }
    // A repeated name may not come back with other capitals: the database would take it and leave it repeated.
    if (name === asked.current || name.toLowerCase() === asked.repeatedKey) {
      setPanelMessage(msg("signup.askSame", "That name can't be used any more. Type a different one."), true);
      return;
    }
    const myFlow = flowId;
    setBusy(true);
    setPanelMessage(msg("auth.msg.saving", "Saving..."));
    let result;
    try {
      result = await auth.profilePreferences("GET", null, asked.memberId);
      // Changed meanwhile in another tab or on another device: nothing is saved over it.
      if (result.ok && result.profile.displayName === asked.current) {
        const p = result.profile; // saved back as it was read, with only the name changed (as the profile page saves)
        result = await auth.profilePreferences("PATCH", { displayName: name, phone: p.phone, sex: p.sex, birthDate: p.birthDate,
          favoriteTeams: p.favoriteTeams || [], favoriteFoods: p.favoriteFoods || [], otherFood: p.otherFood, orderConfirmed: false,
          musicGenres: p.musicGenres || [], gameCategories: p.gameCategories || [], favoriteGames: p.favoriteGames, revision: p.revision }, asked.memberId);
      }
    } catch (_) {
      result = { ok: false };
    }
    if (myFlow !== flowId || rename !== asked) return;
    setBusy(false);
    if (result.ok) {
      rename = null;
      closePanel();
      shownDisplayName = result.profile.displayName;
      paintSignedInLabel();
      window.location.reload(); // every place on the page that shows the name
      return;
    }
    const refusals = {
      DISPLAY_NAME_TAKEN: ["signup.nameTaken", "That username is already taken. Try another."],
      DISPLAY_NAME_FORMAT: ["signup.nameFormat", "You can use letters, numbers, dots (.) and underscores (_), 3 to 30 in total. Spaces, accents, ñ and other symbols are not allowed. A dot may not go first, last or twice in a row."],
      NAME_NOT_ALLOWED: ["signup.nameNotAllowed", "That username isn't allowed. Try another."],
    };
    setPanelMessage(msg(...(refusals[result.code] || ["signup.askFailed", "We couldn't save your name. Try again."])), true);
  }

  function renderStep() {
    if (step === "entry") { mode = mode || "login"; step = firstStepFor(mode); } // no chooser: the window opens on Log in
    if (loginOnly) {
      mode = "login";
      if (step === "displayName" || step === "method") step = "password";
    }
    // Logging in with an email is by password; the code screens belong to creating an account and to a phone number.
    if (step === "method" && mode === "register" && channel === "email" && quickRegistration) step = "registerPassword";
    if (step === "method" && mode === "login" && channel === "email") step = "password";
    if (step === "unverified") renderUnverified();
    else if (step === "method") renderMethod();
    else if (step === "password") renderPassword();
    else if (step === "registerPassword") renderRegisterPassword();
    else if (step === "code") renderCode();
    else if (step === "codeProfile") renderCodeProfileRetry();
    else if (step === "displayName") renderDisplayName();
    else if (step === "verifyOffer") renderVerifyOffer();
    else if (step === "verifyCode") renderVerifyCode();
    else if (step === "verifyDone") renderVerifyDone();
    else if (step === "username" && rename) renderUsername();
  }

  // ---- actions --------------------------------------------------------------

  async function sendCode() {
    if (busy) return;
    const raw = (panel.querySelector("[data-contact]") || {}).value || typedIdentifier;
    typedIdentifier = raw;
    let target;
    if (channel === "phone") {
      const phone = auth.normalizePhone(raw);
      if (!phone.ok) {
        setPanelMessage(resultMessage(phone), true);
        return;
      }
      target = phone.e164;
    } else {
      target = String(raw).trim();
      if (!target) {
        setPanelMessage(msg("auth.msg.emailEmpty", "Enter your email address."), true);
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) {
        setPanelMessage(msg("auth.msg.emailInvalid", "That doesn't look like an email address. Check it and try again."), true);
        return;
      }
    }
    const myFlow = flowId;
    setBusy(true);
    setPanelMessage(mode === "login" ? msg("auth.msg.requestingLogin", "Requesting your login code...") : msg("auth.msg.sendingVerification", "Sending your verification code..."));
    const result = await auth.requestCode({ channel, identifier: target, mode: loginOnly ? "login" : mode, returnTo });
    if (myFlow !== flowId) return; // a given-up request's late answer must not switch the buttons of the journey that replaced it
    setBusy(false);
    if (result.status === "error") {
      setPanelMessage(resultMessage(result), true);
      if (result.kind === "rate_limited" && Number.isSafeInteger(result.retryAfterSeconds) && result.retryAfterSeconds > 0) startResendCountdown(result.retryAfterSeconds);
      return;
    }
    identifier = target;
    startResendCountdown(RESEND_COOLDOWN_SECONDS);
    goTo("code", "");
  }

  async function resendCode() {
    if (busy || secondsUntilResend() > 0) return;
    const myFlow = flowId;
    setBusy(true);
    setPanelMessage(msg("auth.msg.sendingNew", "Sending a new code..."));
    const result = await auth.requestCode({ channel, identifier, mode: loginOnly ? "login" : mode, returnTo });
    if (myFlow !== flowId) return;
    setBusy(false);
    if (result.status === "error") {
      setPanelMessage(resultMessage(result), true);
      if (result.kind === "rate_limited" && Number.isSafeInteger(result.retryAfterSeconds) && result.retryAfterSeconds > 0) startResendCountdown(result.retryAfterSeconds);
      return;
    }
    startResendCountdown(RESEND_COOLDOWN_SECONDS);
    setPanelMessage(
      mode === "login"
        ? msg("auth.msg.resentLogin", "If an account exists, a new code is on its way. Older codes no longer work.")
        : msg("auth.msg.resentRegister", "A new code is on its way. Older codes no longer work.")
    );
  }

  async function verifyCode() {
    if (busy || step !== "code") return;
    const input = panel.querySelector("[data-code]");
    const code = ((input && input.value) || "").replace(/\s+/g, "");
    if (!code) {
      setPanelMessage(channel === "phone" ? msg("auth.msg.codeEmptyPhone", "Enter the code from your text message.") : msg("auth.msg.codeEmptyEmail", "Enter the code from your email."), true);
      return;
    }
    await checkCodeSession(code, input);
  }

  async function checkCodeSession(code, input) {
    if (busy || (code === null && (step !== "codeProfile" || !verifiedCodeUserId))) return;
    const myFlow = flowId;
    checkingCodeFlow = myFlow;
    setBusy(true);
    setPanelMessage(msg("auth.msg.verifying", "Verifying..."));
    let result;
    try {
      result = code === null
        ? await auth.retryVerifiedCode(verifiedCodeUserId, identifier)
        : await auth.verifyCode({ channel, identifier, code });
    } catch (_) {
      if (myFlow === flowId) setPanelMessage(msg("auth.err.network", "Couldn't reach the server. Check your connection and try again."), true);
      return;
    } finally {
      if (myFlow === flowId) {
        checkingCodeFlow = null;
        setBusy(false);
      }
    }
    if (myFlow !== flowId) return;

    if (result.status === "profile_unavailable") {
      verifiedCodeUserId = result.authUserId;
      if (input) input.value = "";
      goTo("codeProfile", msg("verifiedCode.profileUnavailable", "Your code was verified. We couldn't load your profile."), true);
      return;
    }
    verifiedCodeUserId = null;
    if (result.kind === "identity_changed") {
      abandonFlow();
      goTo("method", resultMessage(result), true);
      // Verification belongs to the old account; reconcile the header with the current one without resending the code.
      if (code !== null) auth.getState().then(applyState).catch(renderUnavailable);
      return;
    }
    if (result.status === "error") {
      setPanelMessage(resultMessage(result), true);
      if (result.kind === "code_invalid" && input) {
        input.value = "";
        input.focus();
      }
      return;
    }
    if (result.status === "profile_incomplete" && loginOnly) {
      // A verified identity with no Gaming Member. Nothing is created from here: the page decides what a session without a member may do.
      closePanel();
      renderSignedOut(true);
      return;
    }
    if (result.status === "profile_incomplete") {
      incompleteProfile = true;
      formOwner = result.authUserId;
      shownAuthUserId = result.authUserId;
      shownStatus = "profile_incomplete";
      buttonEl.setAttribute("data-urbano-state", shownStatus);
      // The panel has just taken this identity in. A later auth event of the SAME person (updateUser reports USER_UPDATED) must not be
      // read as "somebody else signed in", which would rebuild the name step under their hands and drop the save that is in flight.
      identityChangedUnderHeader = false;
      goTo("displayName", mode === "login" ? msg("auth.msg.incompleteLogin", "We found your sign-in but no finished account. Choose a display name to finish.") : "");
      return;
    }
    if (mode === "register") {
      // A registration for a contact that already had an account is a
      // login: say so instead of pretending a new account was made.
      shownStatus = "authenticated";
      step = "welcomeBack"; // set first: nothing else may take the window while it is up
      renderSignedIn(result);
      renderWelcomeBack(result);
      return;
    }
    closePanel();
    renderSignedIn(result);
  }

  async function saveDisplayName(input) {
    if (busy || loginOnly || !formOwner) return;
    const name = input ? input.value.trim() : null;
    if (input && !name) {
      setPanelMessage(msg("auth.msg.nameEmpty", "Enter a display name."), true);
      return;
    }
    const newPassword = panel.querySelector("[data-new-password]");
    const newPasswordConfirm = panel.querySelector("[data-new-password-confirm]");
    const password = newPassword && passwordPending() ? newPassword.value : null;
    if (password !== null) {
      if (!meetsPasswordRule(password)) { setPanelMessage(msg("passwordEntry.policy", "Use at least 10 characters, with letters and numbers. Your password must also meet the account's security requirements."), true); return; }
      if (password !== (newPasswordConfirm ? newPasswordConfirm.value : "")) { setPanelMessage(msg("passwordEntry.mismatch", "Passwords do not match."), true); return; }
    }
    const myFlow = flowId;
    const owner = formOwner;
    setBusy(true);
    setPanelMessage(msg("auth.msg.saving", "Saving..."));
    let result;
    try {
      if (password !== null) {
        const set = await auth.setPassword(password, owner);
        if (myFlow !== flowId || formOwner !== owner) return;
        if (set.kind === "identity_changed") {
          abandonFlow();
          formOwner = null;
          closePanel();
          return;
        }
        if (set.status !== "updated") { setPanelMessage(resultMessage(set), true); offerRestart(); return; }
        // Done once for this person: a retry of the name must not send the same password again (the service refuses an unchanged one).
        passwordKnownFor = owner;
        panel.querySelectorAll("[data-new-password], [data-new-password-confirm]").forEach((field) => { field.value = ""; });
        if (panelOpen && input) {
          // The password fields are done with: draw the name form without them (keeping the typed name) so a correction of the name
          // is one press away, and the password is never asked for, or sent, a second time.
          renderDisplayName();
          const nameField = panel.querySelector("[data-display-name]");
          if (nameField) nameField.value = input.value;
          setBusy(true);
        }
      }
      if (name !== null) typedName = name;
      result = profileWriteUncertain ? await auth.recheckProfileWrite(owner) : await auth.completeProfile(name, owner);
    } catch (_) {
      result = { status: "error", kind: "uncertain", messageKey: "identityRepair.saveUnconfirmed" };
    } finally {
      if (myFlow === flowId) setBusy(false);
    }
    if (myFlow !== flowId || formOwner !== owner) return;
    if (result.kind === "identity_changed") {
      abandonFlow();
      formOwner = null;
      closePanel();
      return;
    }
    if (result.status === "error") {
      const wasChecking = profileWriteUncertain;
      profileWriteUncertain = result.kind === "uncertain";
      if (profileWriteUncertain || wasChecking) {
        renderDisplayName();
        const nameField = panel.querySelector("[data-display-name]");
        if (nameField) nameField.value = typedName;
      }
      setPanelMessage(resultMessage(result), true);
      return;
    }
    profileWriteUncertain = false;
    incompleteProfile = false;
    closePanel();
    renderSignedIn(result);
  }

  // ---- header ------------------------------------------------------------------

  function paintSignedInLabel() {
    const hi = tr("auth.btn.hi", "Hi, {name}", { name: shownDisplayName });
    if (accountLink) {
      // A real link to the page's own profile address replaces the button while someone is signed in.
      accountLink.textContent = hi;
      accountLink.setAttribute("title", tr("auth.profile.title", "View my profile"));
      accountLink.hidden = false;
      buttonEl.style.display = "none";
    } else {
      buttonEl.textContent = hi;
    }
    buttonEl.style.visibility = "";
    // What the header shows, for the stylesheet that draws this control as an icon on a phone (public/urbanoMenu.js).
    buttonEl.setAttribute("data-urbano-state", "authenticated");
  }

  function leaveUnverified() {
    accessUnverified = false;
    if (step === "unverified") step = "entry";
    if (!accessNotice) return;
    accessNotice = false;
    if (statusEl && !linkErrorVisible) statusEl.style.display = "none";
  }

  function renderSignedIn(state) {
    leaveUnverified();
    shownAuthUserId = state.authUserId || null;
    typedIdentifier = "";
    identifier = "";
    shownStatus = "authenticated";
    shownDisplayName = state.displayName;
    paintSignedInLabel();
    buttonEl.onclick = null;
    let signOutLink = buttonEl.parentElement.querySelector(
      "[data-urbano-signout]"
    );
    if (!signOutLink) {
      signOutLink = document.createElement("a");
      signOutLink.setAttribute("data-urbano-signout", "");
      signOutLink.href = "#";
      signOutLink.textContent = tr("auth.signOut", "Sign out");
      signOutLink.style.cssText =
        "margin-left:8px;font-size:12px;color:inherit;";
      buttonEl.insertAdjacentElement("afterend", signOutLink);
    }
    signOutLink.textContent = tr("auth.signOut", "Sign out");
    signOutLink.style.display = "inline";
    signOutLink.onclick = async (e) => {
      e.preventDefault();
      const result = await auth.signOut();
      if (result && result.status === "error") {
        if (statusEl) { statusEl.textContent = result.message; statusEl.style.display = "block"; }
        return;
      }
      renderSignedOut();
    };
    if (statusEl) {
      statusEl.style.display = "none";
    }
    hideLinkError(); // a signed-in person has no use for a message about a link that did not work
    offerUsername(state);
  }

  function renderSignedOut(profileIncomplete, authUserId) {
    leaveUnverified();
    rename = null;
    shownAuthUserId = authUserId || null;
    formOwner = profileIncomplete ? authUserId || null : null;
    profileWriteUncertain = false;
    shownStatus = profileIncomplete ? "profile_incomplete" : "unauthenticated";
    buttonEl.setAttribute("data-urbano-state", shownStatus);
    abandonFlow();
    if (accountLink) {
      accountLink.hidden = true;
      buttonEl.style.display = "";
    }
    buttonEl.textContent = profileIncomplete && !loginOnly
      ? tr("auth.btn.finish", "Finish creating your account")
      : signedOutLabel();
    buttonEl.style.visibility = "";
    const signOutLink = buttonEl.parentElement.querySelector(
      "[data-urbano-signout]"
    );
    if (signOutLink) signOutLink.style.display = "none";
    incompleteProfile = !!profileIncomplete && !loginOnly;
    step = loginOnly ? "password" : profileIncomplete ? "displayName" : "entry";
    mode = loginOnly ? "login" : null;
    channel = "email";
    identifier = "";
    typedIdentifier = "";
    lastMessage = { message: "", error: false };
    welcomeState = null;
    if (panelOpen) renderStep();
  }

  buttonEl.addEventListener("click", () => {
    if (shownStatus === "unavailable") {
      auth.getState().then(applyState).catch(renderUnavailable);
      return;
    }
    if (shownStatus === "authenticated") return; // a profile view is a later feature; never show log-in options to a signed-in person
    if (panelOpen) {
      closePanel();
    } else {
      openPanel();
    }
  });

  document.addEventListener("click", (e) => {
    if (justOpened) return;
    // The panel rebuilds itself when a button inside it is pressed, which
    // detaches the pressed button before this listener runs, so "was the
    // click inside the panel" is answered from the path the event took, not
    // from where the target is now.
    const path = typeof e.composedPath === "function" ? e.composedPath() : [];
    const inside = path.includes(panel) || panel.contains(e.target);
    const onLanguageSelector = !!(e.target && typeof e.target.closest === "function" && e.target.closest("[data-lang]"));
    if (panelOpen && step !== "username" && !inside && e.target !== buttonEl && !onLanguageSelector) {
      closePanel();
    }
  });

  // A press anywhere else puts a field's rule away; blur alone would not (Safari gives a pressed button no focus).
  document.addEventListener("pointerdown", (e) => { liveFieldRules().forEach((each) => { if (!each.info.contains(e.target)) each.close(); }); }, true);
  // Escape puts an open rule away and does nothing else. It is taken on the way down because a page may close the whole
  // window with its own Escape handler (the Home does), and the key can come from anywhere (Safari leaves the focus in the field).
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !panelOpen || !liveFieldRules().filter((each) => panel.contains(each.rule)).map((each) => each.close()).some(Boolean)) return;
    e.preventDefault();
    e.stopPropagation();
  }, true);

  document.addEventListener("keydown", (e) => {
    if (!panelOpen) return;
    if (e.key === "Escape") {
      if (e.defaultPrevented) return; // something on top of the panel (a menu) already took this press
      // The "welcome back" screen is left with its own button, as before.
      if (step === "welcomeBack") return;
      e.preventDefault();
      closePanel();
      if (typeof buttonEl.focus === "function" && buttonEl.style.display !== "none" && buttonEl.style.visibility !== "hidden") buttonEl.focus({ preventScroll: true });
      return;
    }
    if (e.key !== "Tab") return;
    const items = Array.from(panel.querySelectorAll("a[href], button:not([disabled]), input:not([disabled])")).filter((item) => !item.hidden);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (!panel.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });

  registerOpener((options) => {
    openPanel(options);
  });

  // ---- a sign-in link that did not work ----------------------------------------
  // Shown in the page's own status line (or, if the page has none, a line at the top of the page). It says what happened in plain
  // words and offers ONE explicit action: open the verification screen to request a new code. Nothing is sent until the person asks.
  let linkErrorHost = null;
  let linkErrorVisible = false;

  function paintLinkError() {
    if (!linkError) return;
    if (!linkErrorHost) {
      linkErrorHost = statusEl || document.createElement("p");
      if (!statusEl) {
        linkErrorHost.style.cssText = "margin:10px 20px 0;font-size:12.5px;line-height:1.5;";
        document.body.insertBefore(linkErrorHost, document.body.firstChild);
      }
      linkErrorHost.setAttribute("role", "alert");
      linkErrorHost.setAttribute("data-urbano-link-error", "");
    }
    const text = document.createElement("span");
    text.setAttribute("data-link-error-text", "");
    const recovery = linkError.code === "recovery_requires_code";
    text.textContent = recovery ? tr("auth.link.recovery", "That link was for password recovery and doesn't work this way. Request a recovery code.") : tr("auth.link.error", "This sign-in link isn't valid, was already used, or has expired. Log in with your password.");
    const retry = node("button", {
      text: tr("auth.link.retry", "Log in"),
      attrs: { type: "button", "data-link-error-retry": "" },
      style: "font:inherit;color:inherit;cursor:pointer;text-decoration:underline;background:none;border:none;padding:10px 6px;margin-left:4px;",
    });
    retry.addEventListener("click", () => {
      // Log in: the password, with the way to set or recover one and, below, Create account for a sign-up that never finished.
      openPanel({ mode: "login" });
    });
    const action = recovery
      ? node("a", { text: tr("passwordEntry.recover", "Set or recover my password"), attrs: { href: "/password.html", "data-link-recovery": "" }, style: "color:inherit;text-decoration:underline;padding:10px 6px;margin-left:4px;" })
      : retry;
    linkErrorHost.replaceChildren(text, action);
    linkErrorHost.style.display = "block";
    linkErrorVisible = true;
  }

  function hideLinkError() {
    // A recovery link pressed by someone who is signed in still needs its answer.
    if (linkError && linkError.code === "recovery_requires_code") return;
    if (linkErrorHost && linkErrorVisible) linkErrorHost.style.display = "none";
    linkErrorVisible = false;
  }

  // ---- language change -----------------------------------------------------------
  // Redraws what is on screen in the new language without losing what the person already typed or where they are in the journey.
  function redrawPanel() {
    const codeEl = panel.querySelector("[data-code]");
    const nameEl = panel.querySelector("[data-display-name]");
    const contactEl = panel.querySelector("[data-contact]");
    const signupCodeEl = panel.querySelector("[data-signup-code]");
    const usernameEl = panel.querySelector("[data-username]");
    const typed = { code: codeEl ? codeEl.value : "", name: nameEl ? nameEl.value : "", signupCode: signupCodeEl ? signupCodeEl.value : "" };
    const secrets = ["[data-password]", "[data-new-password]", "[data-new-password-confirm]"].map((selector) => [selector, (panel.querySelector(selector) || {}).value || ""]);
    if (contactEl) typedIdentifier = contactEl.value;
    if (step === "welcomeBack" && welcomeState) renderWelcomeBack(welcomeState);
    else renderStep();
    const codeNow = panel.querySelector("[data-code]");
    if (codeNow && typed.code) codeNow.value = typed.code;
    const nameNow = panel.querySelector("[data-display-name]");
    if (nameNow && typed.name) nameNow.value = typed.name;
    const signupCodeNow = panel.querySelector("[data-signup-code]");
    if (signupCodeNow && typed.signupCode) signupCodeNow.value = typed.signupCode;
    const usernameNow = panel.querySelector("[data-username]");
    if (usernameNow && usernameEl) usernameNow.value = usernameEl.value;
    secrets.forEach(([selector, value]) => { const field = panel.querySelector(selector); if (field && value) field.value = value; });
    setBusy(busy);
  }

  function relabel() {
    panel.setAttribute("aria-label", loginOnly ? portalText("Sign in", "auth.login") : tr("auth.panel.aria", "Log in or create an account"));
    if (shownStatus === "authenticated") {
      paintSignedInLabel();
      const signOutLink = buttonEl.parentElement.querySelector("[data-urbano-signout]");
      if (signOutLink) signOutLink.textContent = tr("auth.signOut", "Sign out");
    } else {
      buttonEl.textContent = shownStatus === "profile_incomplete" && !loginOnly
        ? tr("auth.btn.finish", "Finish creating your account")
        : signedOutLabel();
    }
    if (panelOpen) redrawPanel();
    if (linkErrorVisible) paintLinkError();
  }

  const pageI18n = typeof window !== "undefined" ? window.UrbanoI18n : undefined;
  if (pageI18n && typeof pageI18n.onChange === "function") pageI18n.onChange(relabel);

  if (typeof auth.onLinkError === "function") auth.onLinkError((found) => { linkError = found; paintLinkError(); });
  if (linkError) paintLinkError();

  // Instead of log-in forms for someone who may well be signed in: check again, or leave.
  function showUnverified() {
    step = "unverified";
    panelOpen = true;
    justOpened = true;
    setTimeout(() => { justOpened = false; }, 0);
    setPanelVisible(true);
    renderStep();
  }

  function renderUnverified() {
    const retry = button(tr("identityRepair.retryAccess", "Retry access check"), "data-retry-access", true);
    const leave = linkButton(tr("auth.signOut", "Sign out"), "data-access-signout");
    show(note(tr("identityRepair.verifySession", "We couldn't verify your session. Check your access before continuing.")), retry, centered(leave), messageLine());
    retry.addEventListener("click", () => openPanel());
    leave.addEventListener("click", async () => {
      const result = await auth.signOut();
      if (result.status === "unauthenticated") renderSignedOut(false);
      else setPanelMessage(resultMessage(result), true);
    });
  }

  function renderUnavailable() {
    accessNotice = true;
    // With no session to protect (or no way to tell, the client never loaded) the log-in forms stay as they were.
    Promise.resolve()
      .then(() => auth.getAccessToken())
      .then((token) => { if (accessNotice && token) accessUnverified = true; })
      .catch(() => {});
    abandonFlow();
    formOwner = null;
    shownAuthUserId = null;
    shownStatus = "unavailable";
    buttonEl.setAttribute("data-urbano-state", "unavailable");
    buttonEl.style.visibility = "";
    buttonEl.style.display = "";
    if (accountLink) accountLink.hidden = true;
    buttonEl.textContent = tr("identityRepair.retryAccess", "Retry access check");
    if (statusEl && !linkErrorVisible) {
      statusEl.textContent = tr("identityRepair.verifySession", "We couldn't verify your session. Check your access before continuing.");
      statusEl.style.display = "block";
    }
    let exit = buttonEl.parentElement.querySelector("[data-urbano-signout]");
    if (!exit) {
      exit = document.createElement("button");
      exit.type = "button";
      exit.setAttribute("data-urbano-signout", "");
      buttonEl.parentElement.appendChild(exit);
    }
    exit.textContent = tr("auth.signOut", "Sign out");
    exit.style.display = "";
    exit.onclick = async (event) => {
      event.preventDefault();
      const result = await auth.signOut();
      if (result.status === "unauthenticated") renderSignedOut(false);
      else if (statusEl) statusEl.textContent = result.message;
    };
    rename = null; // closing it here is not the person putting it off
    closePanel();
  }

  function applyState(state) {
    // The account just created is being offered to verify its address: that window stays, for that same person only.
    if (state.status === "authenticated" && panelOpen && signupVerifying() && state.authUserId === signupOwner) {
      renderSignedIn(state);
      return;
    }
    // The same person read again while they are being asked for a new username: the window stays as it is.
    if (state.status === "authenticated" && panelOpen && step === "username" && rename && state.gamingMemberId === rename.memberId && state.usernameRequired) {
      renderSignedIn(state);
      return;
    }
    if (state.status === "authenticated") {
      // A different person than the one the panel was serving: end any
      // half-finished journey rather than let it finish under the wrong name.
      abandonFlow();
      incompleteProfile = false;
      rename = null; // closing it here is not the person putting it off
      if (panelOpen && step !== "welcomeBack") closePanel();
      renderSignedIn(state);
    } else if (state.status === "profile_incomplete") {
      renderSignedOut(true, state.authUserId);
    } else {
      renderSignedOut(false);
    }
  }

  auth
    .getState({ remembered: true })
    .then((state) => {
      applyState(state);
    })
    .catch((err) => {
      console.error("UrbanoAuth: failed to resolve initial state:", err);
      // Fail open to the signed-out control rather than leaving the
      // button permanently hidden if state resolution itself errors.
      renderUnavailable();
    });

  // The signed-in person changed under a header that was naming someone (another tab signed in as somebody else, or the session
  // ended): the old name must not stay on screen while the new person is resolved, and the resolved state is applied even if it is
  // the same KIND of state (authenticated -> authenticated is a different person).
  let identityChangedUnderHeader = false;
  if (typeof auth.onIdentityReset === "function") {
    auth
      .onIdentityReset(({ userId }) => {
        panelStateSequence += 1;
        if (checkingCodeFlow === null && !(busy && (step === "password" || step === "registerPassword"))) {
          signupDraft = emptySignupDraft();
          signupEmail = "";
          signupOwner = null;
          abandonFlow();
          formOwner = null;
          profileWriteUncertain = false;
          typedIdentifier = "";
          identifier = "";
          welcomeState = null;
          verifiedCodeUserId = null;
          typedName = "";
          rename = null;
          step = "entry";
          mode = null;
          panel.replaceChildren();
          closePanel();
        }
        identityChangedUnderHeader = true;
        if (shownStatus !== "authenticated") return;
        identityChangedUnderHeader = true;
        shownDisplayName = "…";
        paintSignedInLabel();
      })
      .catch(() => {});
  }

  // Keep the header truthful when the session changes elsewhere (another
  // tab signs out, the session expires): signed out stays signed out.
  auth
    .onAuthStateChange(() => {
      if (checkingCodeFlow !== null || step === "codeProfile") return;
      const sequence = ++panelStateSequence;
      auth.getState().then((state) => {
        if (sequence !== panelStateSequence || (busy && (step === "password" || step === "registerPassword")) || checkingCodeFlow !== null || step === "codeProfile") return;
        const changed = identityChangedUnderHeader || state.status !== shownStatus || (state.authUserId || null) !== shownAuthUserId;
        identityChangedUnderHeader = false;
        if (changed) applyState(state);
        if (state.status === "authenticated") hideLinkError();
      }).catch(() => { if (sequence === panelStateSequence) renderUnavailable(); });
    })
    // If the Auth client cannot be loaded at all (the library's CDN is unreachable), registering fails; the header already fails open
    // to the signed-out control above, so this is not an error worth an unhandled rejection.
    .catch(() => {});

  // The name shown at first may come from this tab's memory. When the server says otherwise, or cannot be asked, read it again and
  // show what is true.
  if (typeof auth.onRememberedMemberWrong === "function") {
    auth.onRememberedMemberWrong(() => {
      if (checkingCodeFlow !== null || step === "codeProfile") return;
      const sequence = ++panelStateSequence;
      identityChangedUnderHeader = true; // if an Auth event takes over this read, it still has to draw what it finds
      auth.getState()
        .then((state) => {
          if (sequence !== panelStateSequence) return;
          identityChangedUnderHeader = false;
          applyState(state);
        })
        .catch(() => {
          if (sequence !== panelStateSequence) return;
          identityChangedUnderHeader = false; // "unavailable" differs from any later state, so that one is drawn anyway
          renderUnavailable();
        });
    });
  }
  // A page's own form can finish this person's profile (writing the member record is not an Auth event): the header follows it,
  // so that it stops asking to finish an account that is already complete. The window's own journey applies its state itself.
  if (typeof auth.onIdentityChange === "function") {
    auth
      .onIdentityChange((state) => {
        if (shownStatus !== "profile_incomplete" || state.status !== "authenticated" || panelOpen || checkingCodeFlow !== null) return;
        panelStateSequence += 1;
        applyState(state);
      })
      .catch(() => {});
  }
}
