/*
 * Halloween 2026 photo gallery (public/halloween-2026.html).
 *
 * The photographs show people and this repository is public, so they are not part of it: they are published next to the site, in
 * /halloween-2026-fotos/, together with a list (galeria.json). To remove a photo: take it out of that list, delete its two files, and
 * publish the site again with the other photos included. Removing it from the list alone does not take the files offline, and an
 * earlier deployment that contained it must not be promoted or rolled back to. The list is asked for again on every visit.
 *
 * Without the list, or with nothing usable in it, the page stays as it is without a gallery.
 */
(function () {
  "use strict";

  var LIST = "/halloween-2026-fotos/galeria.json";
  var FILE = /^\/halloween-2026-fotos\/[a-z0-9-]+\.jpg$/; // nothing outside that folder is ever drawn or linked

  var section = document.querySelector("[data-gallery-section]");
  if (!section) return;
  var grid = section.querySelector("[data-gallery]");

  function isFile(value) {
    return typeof value === "string" && FILE.test(value);
  }

  function isSize(value) {
    return Number.isInteger(value) && value > 0 && value <= 4000;
  }

  function isPhoto(photo) {
    return !!photo && isFile(photo.full) && isFile(photo.thumb) && isSize(photo.width) && isSize(photo.height);
  }

  function show(photos) {
    photos.forEach(function (photo, index) {
      var item = document.createElement("li");
      var link = document.createElement("a");
      link.setAttribute("href", photo.full);
      link.setAttribute("aria-label", "Ver la foto " + (index + 1) + " de " + photos.length + " en tamaño completo");
      var image = document.createElement("img");
      image.alt = ""; // the link already names it
      image.setAttribute("loading", "lazy");
      image.setAttribute("decoding", "async");
      image.width = photo.width;
      image.height = photo.height;
      image.addEventListener("error", function () {
        item.remove();
        if (!grid.children.length) section.hidden = true;
      });
      image.setAttribute("src", photo.thumb);
      link.appendChild(image);
      item.appendChild(link);
      grid.appendChild(item);
    });
    section.hidden = photos.length === 0;
  }

  fetch(LIST, { cache: "no-cache" })
    .then(function (response) {
      if (!response.ok) throw new Error("no gallery list");
      return response.json();
    })
    .then(function (list) {
      show(list && Array.isArray(list.photos) ? list.photos.filter(isPhoto) : []);
    })
    .catch(function () {
      section.hidden = true;
    });
})();
