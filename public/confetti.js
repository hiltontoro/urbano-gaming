/*
 * URBANO Gaming — the winner's confetti. One short burst over the whole screen that removes itself. It says nothing (the
 * winner is written on the card), it takes no tap, and it does not run for whoever asked the system for less motion.
 * Styled in /glow.css. A page calls window.ugConfetti() when it announces a winner for the first time.
 */
(function () {
  "use strict";

  var COLOURS = ["#7c3aed", "#b57cff", "#d4af37", "#f5f1e8"]; // purple and gold
  var PIECES = 140;
  var DONE_MS = 6200; // the last piece has landed by 5.8 s
  var timer = null;

  window.ugConfetti = function () {
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    var layer = document.getElementById("ugConfetti");
    if (!layer) {
      layer = document.createElement("div");
      layer.id = "ugConfetti";
      layer.setAttribute("aria-hidden", "true");
      document.body.appendChild(layer);
    }
    layer.textContent = "";
    for (var i = 0; i < PIECES; i++) {
      var piece = document.createElement("span");
      piece.style.left = Math.random() * 100 + "%";
      piece.style.backgroundColor = COLOURS[i % COLOURS.length];
      piece.style.animationDelay = (Math.random() * 1.6).toFixed(2) + "s";
      piece.style.animationDuration = (2.6 + Math.random() * 1.6).toFixed(2) + "s";
      layer.appendChild(piece);
    }
    window.clearTimeout(timer);
    timer = window.setTimeout(function () { layer.remove(); }, DONE_MS);
  };
})();
