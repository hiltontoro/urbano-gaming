/* Presentation only. Owned achievements come exclusively from the authenticated badge API. */
(function () {
  'use strict';
  var root=document.getElementById('achievements'); if(!root)return;
  var epoch=0,controller=null,model={mode:'loading',badges:[]},active=null,opener=null;
  function en(){return window.UrbanoI18n&&UrbanoI18n.getLang()==='en';}
  function say(es,english){return en()?english:es;}
  function el(tag,text){var n=document.createElement(tag);if(text)n.textContent=text;return n;}
  var catalog={
    'urbano-early-member':{name:'Early Member',art:'/assets/badges/early-member-prisma.webp',description:function(){return say('Insignia obtenida por crear tu cuenta URBANO antes del lanzamiento de URBANO Lifestyle.','Earned for creating your URBANO account before the launch of URBANO Lifestyle.');}},
    'finca8-golazo-2026':{name:'Golazo Finca Ocho',art:'/assets/badges/finca8-golazo-transparent.webp',description:function(){return say('Una insignia conmemorativa de Golazo Finca Ocho: The Final 2026 · Legacy Edition. Un recuerdo que forma parte de tu historia en URBANO.','A commemorative Golazo Finca Ocho badge: The Final 2026 · Legacy Edition. A memory that is part of your URBANO story.');}}
  };
  var dialog=document.createElement('dialog');dialog.className='achievement-dialog';dialog.setAttribute('aria-labelledby','achievement-detail-title');dialog.setAttribute('aria-describedby','achievement-detail-description');
  var close=el('button');close.type='button';close.className='achievement-close';close.autofocus=true;close.addEventListener('click',function(){dialog.close();});
  var detailArt=document.createElement('img');detailArt.alt='';detailArt.width=280;detailArt.height=280;detailArt.decoding='async';
  var title=el('h2');title.id='achievement-detail-title';var description=el('p');description.id='achievement-detail-description';var status=el('span');status.className='achievement-status';var action=el('button');action.type='button';action.className='btn-primary';
  // A guest who presses «Crear mi cuenta» lands on the sign-up screen, not on the log-in one the header button opens. An account that is
  // still incomplete is asked to finish it by the same window, so it keeps going through the header button.
  action.addEventListener('click',function(){
    dialog.close();
    if(model.mode==='guest'&&typeof UrbanoAuth!=='undefined'&&UrbanoAuth.openSignIn&&UrbanoAuth.openSignIn({mode:'register'}))return;
    var signin=document.getElementById('btn-signin');if(signin)signin.click();
  });
  dialog.append(close,detailArt,title,status,description,action);document.body.appendChild(dialog);
  function owned(id){return model.badges.indexOf(id)!==-1;}
  function detail(){if(!active||!catalog[active])return;var badge=catalog[active];detailArt.src=badge.art;title.textContent=badge.name;description.textContent=badge.description();close.textContent=say('Cerrar','Close');status.textContent=owned(active)?say('Obtenida','Earned'):say('Por obtener','Not earned yet');status.dataset.owned=String(owned(active));action.hidden=owned(active)||model.mode==='authenticated';action.textContent=model.mode==='incomplete'?say('Completar mi cuenta','Complete my account'):say('Crear mi cuenta URBANO','Create my URBANO account');}
  function open(id,button){active=id;opener=button;detail();dialog.showModal();}
  dialog.addEventListener('close',function(){var target=opener;if(!target||!target.isConnected)target=root.querySelector('button');if(target)target.focus();active=null;opener=null;});
  dialog.addEventListener('click',function(event){if(event.target!==dialog)return;var r=dialog.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)dialog.close();});
  function render(){
    root.replaceChildren();root.dataset.state=model.mode;
    if(model.mode==='loading'||model.mode==='unavailable'){
      root.appendChild(el('p',model.mode==='loading'?say('Comprobando tus insignias…','Checking your badges…'):say('No pudimos comprobar tus insignias. Intentá de nuevo.','We could not verify your badges. Please try again.')));
      if(model.mode==='unavailable'){var retry=el('button',say('Reintentar','Retry'));retry.type='button';retry.className='btn-secondary';retry.addEventListener('click',refresh);root.appendChild(retry);}return;
    }
    var ids=model.mode==='authenticated'?model.badges:['urbano-early-member'];
    if(!ids.length){root.appendChild(el('p',say('Todavía no tenés insignias. Tus insignias aparecerán acá.','You do not have any badges yet. Your badges will appear here.')));return;}
    var grid=el('div');grid.className='achievement-grid';
    ids.forEach(function(id){var badge=catalog[id];if(!badge)return;var button=el('button');button.type='button';button.className='achievement-tile';button.dataset.badgeId=id;button.dataset.owned=String(owned(id));button.setAttribute('aria-label',badge.name+' — '+(owned(id)?say('Obtenida. Ver detalle','Earned. View details'):say('Ver cómo obtenerla','See how to earn it')));
      var image=document.createElement('img');image.src=badge.art;image.alt='';image.width=160;image.height=160;image.decoding='async';button.appendChild(image);button.appendChild(el('strong',badge.name));button.appendChild(el('span',owned(id)?say('Obtenida','Earned'):say('Por obtener','Not earned yet')));button.addEventListener('click',function(){open(id,button);});grid.appendChild(button);
    });root.appendChild(grid);if(dialog.open)detail();
  }
  function clear(){epoch++;if(controller)controller.abort();controller=null;active=null;opener=null;if(dialog.open)dialog.close();model={mode:'loading',badges:[]};render();}
  async function refresh(){clear();var mine=epoch;
    try{
      if(typeof UrbanoAuth==='undefined')throw new Error('Identity unavailable');
      var state=await UrbanoAuth.getState();if(mine!==epoch)return;
      if(state.status==='unauthenticated'||state.status==='profile_incomplete'){model={mode:state.status==='unauthenticated'?'guest':'incomplete',badges:[]};render();return;}
      if(state.status!=='authenticated')throw new Error('Identity unavailable');
      var token=await UrbanoAuth.getAccessToken();if(mine!==epoch)return;if(!token)throw new Error('Identity unavailable');
      controller=new AbortController();var response=await fetch('/api/gaming/member/badges',{cache:'no-store',headers:{Authorization:'Bearer '+token},signal:controller.signal});if(mine!==epoch)return;if(!response.ok)throw new Error('Unverified achievements');var value=await response.json();if(mine!==epoch)return;if(!Array.isArray(value.badges))throw new Error('Invalid achievements');
      // Fixed catalog/order. Never render server-supplied HTML, paths, names or unknown identifiers.
      var ids=Object.keys(catalog).filter(function(id){return value.badges.some(function(b){return b&&b.id===id;});});model={mode:'authenticated',badges:ids};render();
    }catch(error){if(mine!==epoch)return;model={mode:'unavailable',badges:[]};render();}
  }
  if(window.UrbanoI18n)UrbanoI18n.onChange(function(){render();if(dialog.open)detail();});
  if(typeof UrbanoAuth!=='undefined'){
    Promise.resolve(UrbanoAuth.onIdentityReset(clear)).catch(function(){});Promise.resolve(UrbanoAuth.onIdentityChange(refresh)).catch(function(){});
    if(UrbanoAuth.onIdentityUnavailable)Promise.resolve(UrbanoAuth.onIdentityUnavailable(function(){clear();model={mode:'unavailable',badges:[]};render();})).catch(function(){});
  }
  refresh();
})();
