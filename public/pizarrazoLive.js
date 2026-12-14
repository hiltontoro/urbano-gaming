// URBANO Pizarrazo — the live line between the phones of a room (PZ-10): the drawer's strokes reach the others as they are made.
//
// It is Supabase Realtime "broadcast": messages go from phone to phone and are kept nowhere. The topic carries the match id, which
// only members of the room are told. Nothing secret travels on it (never the word), and nothing depends on it: without the line the
// game plays the same, looking at the drawer's phone.
//
// UrbanoLive.open(topic, { message, status }) -> { send(message), close() }
(function (root) {
  "use strict";

  // The same pinned build the sign-in uses, so it is downloaded once.
  var SDK = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.110.7/dist/umd/supabase.js";
  var shared = null; // the one socket of this page

  function loaded() {
    return !!(root.supabase && root.supabase.RealtimeClient);
  }

  function library() {
    if (loaded()) return Promise.resolve();
    return new Promise(function (resolve, reject) {
      var script = root.document.createElement("script");
      script.src = SDK;
      script.onload = function () {
        if (loaded()) resolve();
        else reject(new Error("LIVE_LIBRARY_UNAVAILABLE"));
      };
      script.onerror = function () { reject(new Error("LIVE_LIBRARY_UNAVAILABLE")); };
      root.document.head.appendChild(script);
    });
  }

  /** A client for messages only: it holds no session and never touches the signed-in account. */
  function client() {
    if (!shared) {
      shared = root.fetch("/api/gaming/config").then(function (response) {
        if (!response.ok) throw new Error("LIVE_CONFIG_UNAVAILABLE");
        return response.json();
      }).then(function (config) {
        return library().then(function () {
          return new root.supabase.RealtimeClient(config.supabaseUrl.replace(/^http/, "ws") + "/realtime/v1", {
            params: { apikey: config.supabaseAnonKey }
          });
        });
      });
      shared.catch(function () { shared = null; });
    }
    return shared;
  }

  function open(topic, on) {
    var socket = null;
    var channel = null;
    var up = false;
    var closed = false;

    client().then(function (made) {
      if (closed) return;
      socket = made;
      channel = socket.channel(topic, { config: { broadcast: { self: false, ack: false } } });
      channel.on("broadcast", { event: "d" }, function (event) {
        if (!closed) on.message(event.payload);
      });
      channel.subscribe(function (status) {
        if (closed) return;
        up = status === "SUBSCRIBED";
        on.status(up);
      });
    }).catch(function () {
      if (!closed) on.status(false);
    });

    return {
      /** Dropped while the line is not up: whoever missed something asks for the whole drawing. */
      send: function (message) {
        if (up) channel.send({ type: "broadcast", event: "d", payload: message });
      },
      close: function () {
        closed = true;
        up = false;
        if (channel) socket.removeChannel(channel);
      }
    };
  }

  root.UrbanoLive = { open: open };
})(window);
