// The QR of a Poker table (every table has one: Founder, 2026-12-27). It is the shared room QR (roomShare.js, which draws it with
// triviaScreenQr.js, so the address of a table never leaves the phone to become a picture), made for the places where the table's
// code is already on the screen in large letters: only the picture and the line under it are kept.
// Load it after /triviaScreenQr.js and /roomShare.js; without them there is simply no QR and the code still works.
(function (root) {
  "use strict";

  /** Where a phone that scans the QR lands: the entry page, with the room code filled in (nobody is entered by opening it). */
  function link(code) {
    return root.location.origin + "/participant.html?code=" + encodeURIComponent(code);
  }

  /** The QR block for this room code, or null when it cannot be drawn. */
  function qr(code) {
    var share = root.RoomShare;
    if (!share || typeof share.invite !== "function" || !code) return null;
    var invite;
    try {
      invite = share.invite(String(code), link(code));
    } catch (error) {
      return null;
    }
    if (!invite || !invite.querySelector(".rs-qr")) return null; // the picture could not be drawn: nothing to show
    var duplicates = invite.querySelectorAll(".rs-label, .rs-code");
    for (var i = 0; i < duplicates.length; i++) duplicates[i].hidden = true;
    invite.classList.add("poker-share");
    return invite;
  }

  root.PokerShare = { qr: qr, link: link };
})(typeof window !== "undefined" ? window : globalThis);
