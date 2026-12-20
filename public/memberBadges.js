/* Own-account, read-only badge display. No award is inferred in the browser. */
(function () {
  'use strict';
  var box = document.getElementById('early-member'), events = document.getElementById('event-badges');
  if (!box && !events) return;
  var epoch = 0, controller = null, model = { mode: 'loading' };
  function en() { return window.UrbanoI18n && UrbanoI18n.getLang() === 'en'; }
  function say(es, english) { return en() ? english : es; }
  function node(tag, text) { var e = document.createElement(tag); if (text) e.textContent = text; return e; }
  function render() {
    renderEvents();
    if (!box) return;
    box.replaceChildren();
    var image = document.createElement('img'); image.src = '/assets/badges/early-member-prisma.webp'; image.alt = ''; image.width = 180; image.height = 180; image.decoding = 'async';
    box.appendChild(image);
    var copy = node('div'); copy.appendChild(node('h3', 'Early Member'));
    var message = model.mode === 'owned' ? say('Insignia obtenida por crear tu cuenta URBANO antes del lanzamiento de Lifestyle.', 'Earned for creating your URBANO account before the Lifestyle launch.')
      : model.mode === 'guest' ? say('Creá tu cuenta URBANO antes del lanzamiento de Lifestyle para recibir esta insignia.', 'Create your URBANO account before Lifestyle launches to receive this badge.')
      : model.mode === 'incomplete' ? say('Completá tu cuenta para consultar tu insignia.', 'Complete your account to view your badge.')
      : model.mode === 'unavailable' ? say('No pudimos comprobar tu insignia. Intentá de nuevo.', 'We could not verify your badge. Please try again.')
      : model.mode === 'not-eligible' ? say('La etapa Early Member ya cerró. Más logros se anunciarán aquí.', 'Early Member enrollment has closed. More achievements will be announced here.')
      : say('Comprobando tu insignia…', 'Checking your badge…');
    copy.appendChild(node('p', message));
    if (model.mode === 'owned') { var status = node('span', say('Obtenida', 'Earned')); status.className = 'early-earned'; copy.appendChild(status); }
    if (model.mode === 'guest' || model.mode === 'incomplete') {
      var action = node('button', model.mode === 'guest' ? say('Crear mi cuenta URBANO', 'Create my URBANO account') : say('Completar mi cuenta', 'Complete my account')); action.type = 'button'; action.className = 'btn-primary';
      action.addEventListener('click', function () { var signIn = document.getElementById('btn-signin'); if (signIn) signIn.click(); }); copy.appendChild(action);
    }
    if (model.mode === 'unavailable') { var retry = node('button', say('Reintentar', 'Retry')); retry.type = 'button'; retry.className = 'btn-secondary'; retry.addEventListener('click', refresh); copy.appendChild(retry); }
    copy.appendChild(node('p', say('Es un reconocimiento de tu cuenta; no activa una Lifestyle Member Card.', 'This recognizes your account; it does not activate a Lifestyle Member Card.')));
    box.appendChild(copy); box.dataset.badgeState = model.mode;
  }
  function renderEvents() {
    if (!events) return;
    events.replaceChildren();
    events.hidden = !model.finca8 && !model.canClaimFinca8;
    events.dataset.finca8State = model.finca8 ? 'owned' : model.canClaimFinca8 ? 'authorized' : 'hidden';
    if (events.hidden) return;
    var card = node('article'); card.className = 'event-badge-card soft-card';
    var art = node('a'); art.href = '/assets/badges/finca8-golazo-transparent.webp'; art.target = '_blank'; art.rel = 'noopener'; art.setAttribute('aria-label', say('Ver insignia Golazo Finca Ocho', 'View Golazo Finca Ocho badge'));
    var image = document.createElement('img'); image.src = art.href; image.alt = 'Golazo Finca Ocho · Legacy Edition · The Final 2026'; image.width = 180; image.height = 180; art.appendChild(image); card.appendChild(art);
    var copy = node('div'); copy.appendChild(node('h3', 'Golazo Finca Ocho')); copy.appendChild(node('p', 'Legacy Edition · The Final 2026'));
    if (model.finca8) {
      var earned = node('span',say('Obtenida','Earned')); earned.className='early-earned'; copy.appendChild(earned);
      copy.appendChild(node('p',say('Tu insignia conmemorativa de Golazo Finca Ocho forma parte de tu colección URBANO.','Your commemorative Golazo Finca Ocho badge is part of your URBANO collection.')));
    } else {
      copy.appendChild(node('p',say('Asignación individual autorizada para tu cuenta.','An individual assignment has been authorized for your account.')));
      var claim = node('button',model.assigning ? say('Asignando…','Assigning…') : say('Asignar F8 a mi cuenta','Assign F8 to my account')); claim.type='button'; claim.className='btn-primary'; claim.disabled=!!model.assigning; claim.addEventListener('click',claimFinca8); copy.appendChild(claim);
      if(model.claimError) { copy.appendChild(node('p',say('No pudimos confirmar la asignación. Consultá tu colección antes de volver a intentarlo.','We could not confirm the assignment. Check your collection before trying again.'))); claim.disabled=true; var check=node('button',say('Consultar colección','Check collection'));check.type='button';check.addEventListener('click',refresh);copy.appendChild(check); }
    }
    card.appendChild(copy); events.appendChild(card);
  }
  async function claimFinca8() {
    if (!model.canClaimFinca8 || model.assigning) return;
    model.assigning=true; render(); var mine=epoch;
    try {
      var token=await UrbanoAuth.getAccessToken(); if(mine!==epoch)return; if(!token)throw new Error('Identity unavailable');
      controller=new AbortController();
      var response=await fetch('/api/gaming/member/badges/finca8/claim',{method:'POST',cache:'no-store',headers:{Authorization:'Bearer '+token},signal:controller.signal});
      if(mine!==epoch)return; if(!response.ok)throw new Error('Unconfirmed assignment');
      var result=await response.json();if(mine!==epoch)return;if(result.awarded!==true)throw new Error('Unconfirmed assignment');
      await refresh();
    } catch(error) { if(mine!==epoch)return;model.assigning=false;model.claimError=true;render(); }
  }
  function clear() { epoch += 1; if (controller) controller.abort(); controller = null; model = { mode: 'loading' }; render(); }
  async function refresh() {
    clear(); var mine = epoch;
    try {
      if (typeof UrbanoAuth === 'undefined') throw new Error('Auth unavailable');
      var state = await UrbanoAuth.getState(); if (mine !== epoch) return;
      if (state.status === 'unauthenticated') { model = { mode: 'guest' }; render(); return; }
      if (state.status === 'profile_incomplete') { model = { mode: 'incomplete' }; render(); return; }
      if (state.status !== 'authenticated') throw new Error('Identity unverified');
      var token = await UrbanoAuth.getAccessToken(); if (mine !== epoch) return; if (!token) throw new Error('No verified token');
      controller = new AbortController();
      var response = await fetch('/api/gaming/member/badges', { cache: 'no-store', headers: { Authorization: 'Bearer ' + token }, signal: controller.signal });
      if (mine !== epoch) return; if (!response.ok) throw new Error('Badge lookup rejected');
      var value = await response.json(); if (mine !== epoch) return;
      if (!Array.isArray(value.badges)) throw new Error('Invalid response');
      model = { mode: value.badges.some(function (b) { return b.id === 'urbano-early-member'; }) ? 'owned' : 'not-eligible', finca8: value.badges.some(function (b) { return b.id === 'finca8-golazo-2026'; }), canClaimFinca8: value.canClaimFinca8 === true }; render();
    } catch (error) { if (mine !== epoch) return; model = { mode: 'unavailable' }; render(); }
  }
  render();
  if (window.UrbanoI18n && UrbanoI18n.onChange) UrbanoI18n.onChange(render);
  if (typeof UrbanoAuth !== 'undefined') {
    Promise.resolve(UrbanoAuth.onIdentityReset(clear)).catch(function () {});
    Promise.resolve(UrbanoAuth.onIdentityChange(refresh)).catch(function () {});
  }
  refresh();
})();
