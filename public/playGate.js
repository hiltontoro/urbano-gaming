// Nobody plays without an account (Founder, 2026-12-27).
//
// Where a game used to ask for a name, this block says who you play as, or takes you through the sign-in window that
// urbanoAuth.js draws. The server asks for the same account and uses its name, so what is shown here is what the rival
// sees. Load it after /urbanoAuth.js and before the page's own script; its style is /playGate.css.
//
// It speaks the language chosen on the site (urbanoI18n.js), and Spanish on a page that does not load it.
(function (root) {
  "use strict";

  var TOKEN_TIMEOUT_MS = 8000;
  var WORDS = {
    es: {
      checking: "Comprobando tu cuenta…",
      playingAs: "Jugás como ",
      unread: "No pudimos comprobar tu cuenta. Revisá tu conexión.",
      retry: "Reintentar",
      needed: "Para jugar necesitás tu cuenta URBANO.",
      finish: "Terminar de crear mi cuenta",
      signIn: "Iniciar sesión o crear cuenta",
    },
    en: {
      checking: "Checking your account…",
      playingAs: "Playing as ",
      unread: "We couldn't check your account. Check your connection.",
      retry: "Try again",
      needed: "You need your URBANO account to play.",
      finish: "Finish creating my account",
      signIn: "Sign in or create an account",
    },
  };
  var doc = root.document;
  var who = null; // null until it is read; then { signedIn, name } or { signedIn: false, incomplete, unavailable }
  var boxes = []; // { box, paint }
  var started = false;

  function auth() {
    return typeof UrbanoAuth === "undefined" ? null : UrbanoAuth;
  }

  /** The site's language module, or null when the page has none that can tell the language. */
  function i18n() {
    return typeof UrbanoI18n !== "undefined" && UrbanoI18n && typeof UrbanoI18n.getLang === "function" ? UrbanoI18n : null;
  }

  function words() {
    var module = i18n();
    return (module && WORDS[module.getLang()]) || WORDS.es;
  }

  function el(tag, className, text) {
    var node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(className, text, press) {
    var node = el("button", className, text);
    node.type = "button";
    node.addEventListener("click", press);
    return node;
  }

  function of(state) {
    if (state && state.status === "authenticated") return { signedIn: true, name: state.displayName || "" };
    return { signedIn: false, incomplete: !!state && state.status === "profile_incomplete" };
  }

  /** `wordsOnly`: the account is the same, so what a page did with its own button is left as it is. */
  function repaint(wordsOnly) {
    boxes.forEach(function (one) {
      one.paint(wordsOnly);
    });
  }

  function set(next) {
    who = next;
    repaint();
  }

  function read() {
    var a = auth();
    if (!a) return set({ signedIn: false, unavailable: true });
    a.getState({ remembered: true }).then(
      function (state) {
        set(of(state));
      },
      function () {
        set({ signedIn: false, unavailable: true });
      }
    );
  }

  /** The sign-in window hangs from a button urbanoAuth.js owns: ours stays out of sight and only opens it. */
  function start() {
    if (started) return;
    started = true;
    var a = auth();
    if (a) {
      var holder = el("div", "pg-holder");
      var own = el("button", "pg-own", "URBANO");
      own.type = "button";
      var status = el("p", "pg-status");
      status.setAttribute("role", "status");
      holder.appendChild(own);
      holder.appendChild(status);
      doc.body.appendChild(holder);
      try {
        a.attachSignInButton(own, status);
        Promise.resolve(
          a.onIdentityChange(function (state) {
            set(of(state));
          })
        ).catch(function () {});
        // What was answered from this tab's memory did not hold: ask again, so a failure shows «Reintentar» here too.
        if (a.onRememberedMemberWrong) a.onRememberedMemberWrong(read);
      } catch (err) {
        if (root.console) root.console.warn("PlayGate: sign-in is not available");
      }
    }
    read();
  }

  function open() {
    var a = auth();
    if (a && typeof a.openSignIn === "function") a.openSignIn();
    else read();
  }

  function draw(box, action) {
    var w = words();
    box.textContent = "";
    if (action) action.hidden = !(who && who.signedIn);
    if (!who) {
      box.appendChild(el("p", "pg-text", w.checking));
    } else if (who.signedIn) {
      var line = el("p", "pg-who", w.playingAs);
      line.appendChild(el("strong", "", who.name));
      box.appendChild(line);
    } else if (who.unavailable) {
      box.appendChild(el("p", "pg-text", w.unread));
      box.appendChild(button("btn-ghost wide", w.retry, read));
    } else {
      box.appendChild(el("p", "pg-text", w.needed));
      box.appendChild(button("btn-primary wide", who.incomplete ? w.finish : w.signIn, open));
    }
  }

  /**
   * Stands where a name used to be asked. `action` (the button that creates or joins, or the bar that holds it) is in
   * sight only when there is an account to do it with.
   */
  function block(action) {
    boxes = boxes.filter(function (one) {
      return one.box.isConnected;
    });
    var box = el("div", "pg-box");
    var paint = function (wordsOnly) {
      draw(box, wordsOnly ? null : action);
    };
    boxes.push({ box: box, paint: paint });
    start();
    paint();
    return box;
  }

  /** The account's token, for creating and joining, or null. A sign-in that is stuck does not hold the game forever. */
  function token() {
    var a = auth();
    if (!a) return Promise.resolve(null);
    var slow = new Promise(function (resolve) {
      root.setTimeout(function () {
        resolve(null);
      }, TOKEN_TIMEOUT_MS);
    });
    var value = Promise.resolve()
      .then(function () {
        return a.getAccessToken();
      })
      .then(
        function (t) {
          return t || null;
        },
        function () {
          return null;
        }
      );
    return Promise.race([value, slow]);
  }

  // What is on screen is said again when the language changes.
  if (i18n() && i18n().onChange) {
    i18n().onChange(function () {
      repaint(true);
    });
  }

  root.PlayGate = {
    block: block,
    signedIn: function () {
      return !!who && who.signedIn;
    },
    token: token,
    open: open,
    refresh: read,
  };
})(window);
