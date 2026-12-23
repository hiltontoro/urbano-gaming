/*
 * Opens a Halloween photograph over the gallery, with a way back.
 *
 * The photos are plain links to the JPG, so without this script they still work; with it, a tap shows the photo on top of the page and
 * «Cerrar», a tap outside it, Escape or the phone's back button return to the same place in the gallery.
 */
(function () {
  "use strict";

  var FILE = /^\/halloween-2026-fotos\/[a-z0-9-]+\.jpg$/;
  var viewer = null;
  var opener = null;
  var leaving = false;

  function open(link) {
    var thumb = link.querySelector("img");
    var label = (thumb && thumb.getAttribute("alt")) || (link.getAttribute("aria-label") || "Foto").replace(/^Ver (la )?/, "").replace(/ en tamaño completo$/, "");

    viewer = document.createElement("div");
    viewer.className = "photo-viewer";
    viewer.setAttribute("role", "dialog");
    viewer.setAttribute("aria-modal", "true");
    viewer.setAttribute("aria-label", label);

    var close = document.createElement("button");
    close.type = "button";
    close.className = "photo-viewer-close";
    close.textContent = "✕ Cerrar";
    close.addEventListener("click", dismiss);

    var image = document.createElement("img");
    image.alt = label;
    image.addEventListener("error", function () {
      var message = document.createElement("p");
      message.textContent = "No se pudo cargar la foto.";
      image.replaceWith(message);
    });
    image.setAttribute("src", link.getAttribute("href"));

    viewer.appendChild(close);
    viewer.appendChild(image);
    viewer.addEventListener("click", function (event) {
      if (event.target === viewer) dismiss();
    });

    opener = link;
    leaving = false;
    document.body.appendChild(viewer);
    document.documentElement.classList.add("photo-viewer-open");
    // one history step of its own, so that "back" closes the photo instead of leaving the page
    window.history.pushState({ photoViewer: true }, "");
    close.focus();
  }

  // every way of closing goes through the history, so the step added above never stays behind
  function dismiss() {
    if (!viewer || leaving) return;
    leaving = true;
    window.history.back();
  }

  function remove() {
    if (!viewer) return;
    viewer.remove();
    viewer = null;
    document.documentElement.classList.remove("photo-viewer-open");
    if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    opener = null;
  }

  window.addEventListener("popstate", remove);

  document.addEventListener("keydown", function (event) {
    if (!viewer) return;
    if (event.key === "Escape") dismiss();
    if (event.key === "Tab") {
      event.preventDefault(); // «Cerrar» is the only control in the viewer
      viewer.querySelector("button").focus();
    }
  });

  document.addEventListener("click", function (event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    var link = event.target.closest ? event.target.closest("a[href]") : null;
    if (!link || !FILE.test(link.getAttribute("href"))) return;
    event.preventDefault();
    if (!viewer) open(link);
  });
})();
