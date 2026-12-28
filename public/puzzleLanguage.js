/* Presentation-only translation. API messages, IDs and game state are never rewritten. */
(function () {
  'use strict';
  var es = {
    '← Back to URBANO Gaming':'← Volver a URBANO Gaming','Live':'En tiempo real',
    'Slide pieces to their matching exit. Pick a scenario to begin.':'Deslizá las piezas hasta su salida. Elegí un escenario para empezar.',
    'Scenario 1':'Escenario 1','Scenario 2':'Escenario 2','Scenario 3':'Escenario 3','Core proof':'Primer desafío','Footprint proof':'Más piezas','Accessibility proof':'Otro desafío',
    'Time:':'Tiempo:','Moves:':'Movimientos:','Your moves:':'Tus movimientos:','Time left:':'Tiempo restante:',
    'Undo':'Deshacer','Restart':'Reiniciar','← Change Scenario':'← Cambiar escenario','Solved! 🎉':'¡Resuelto! 🎉',
    'Two competitors, one Towers scenario, one shared countdown. First to solve it wins.':'Dos jugadores, el mismo tablero y una cuenta regresiva compartida. Gana quien lo resuelva primero.',
    'Create a Race':'Crear carrera','Join':'Entrar','Race event created':'Carrera creada','Share this event id with your opponent so they can join.':'Compartí este código con tu oponente para que entre.',
    'Join as a competitor':'Entrar como jugador','Cancel Race':'Cancelar carrera','Waiting for both competitors':'Esperando a los dos jugadores',
    "I'm ready":'Estoy listo','Both ready — starting':'Ambos listos: empezamos','Same start time for both competitors.':'Los dos jugadores comienzan al mismo tiempo.',
    'Opponent: not ready':'Oponente: todavía no está listo','Opponent: playing':'Oponente: jugando','Request cancellation':'Solicitar cancelación',
    'Choose a Towers scenario':'Elegí un tablero de Towers','Paste a Race event id to join':'Pegá el código de la carrera','Race event id to join':'Código de la carrera',
    'First to complete the scenario through the Race.':'Primero en resolver el tablero durante la carrera.','Confirming…':'Confirmando…','Your Towers board':'Tu tablero de Towers','Retry':'Reintentar','Check Again':'Volver a comprobar','Recover':'Recuperar','Working…':'Procesando…','Finishing up…':'Terminando…','Creating…':'Creando…','Joining…':'Entrando…',
    'URBANO Race is temporarily unavailable while its database is being prepared.':'URBANO Race no está disponible en este momento. Intentá de nuevo más tarde.',
    "We couldn't confirm your Race was created. It may already exist — Retry is safe.":'No pudimos confirmar la creación. Puede haberse realizado; podés reintentar sin duplicarla.',
    "We couldn't confirm you joined. It may have worked — Retry is safe.":'No pudimos confirmar tu entrada. Podés reintentar sin duplicarla.',
    "We couldn't confirm your readiness. It may have registered — Retry is safe.":'No pudimos confirmar que estés listo. Podés reintentar.',
    "We couldn't confirm your move. It may have been applied — Retry is safe.":'No pudimos confirmar el movimiento. Podés reintentar sin repetirlo.',
    "We couldn't confirm your undo. It may have been applied — Retry is safe.":'No pudimos confirmar que se deshiciera el movimiento. Podés reintentar.',
    "We couldn't confirm the cancellation. It may have gone through — Retry is safe.":'No pudimos confirmar la cancelación. Podés reintentar.',
    "We couldn't confirm your cancellation request. It may have registered — Retry is safe.":'No pudimos confirmar tu solicitud de cancelación. Podés reintentar.',
    'This action could not be safely confirmed. Please try again.':'No pudimos confirmar la acción. Intentá de nuevo.',"That didn't work.":'La acción no se pudo completar.',
    "Your action was confirmed by the server, but we couldn't finish applying it here. Retry is safe — it will not repeat the action.":'La acción fue confirmada, pero no pudimos actualizar esta pantalla. Reintentá: no se repetirá.',
    "Recovered — you're all set.":'Recuperado: todo listo.',
    'Your last action was confirmed by the server. Recover it to finish — this will not repeat the action.':'Tu última acción fue confirmada. Recuperala para terminar sin repetirla.',
    'Waiting for an opponent to join':'Esperando a tu oponente','Share the Race event id with someone else.':'Compartí el código de la carrera con otra persona.',
    'Waiting for your opponent to ready up':'Esperando a que tu oponente esté listo','Both competitors have joined':'Los dos jugadores ya entraron',
    'The countdown starts automatically once both of you are ready.':'La cuenta regresiva comienza cuando los dos estén listos.',"Confirm when you're ready to play.":'Confirmá cuando estés listo para jugar.',
    'Race over':'Carrera terminada','You won!':'¡Ganaste!','You lost.':'Perdiste.','No contest.':'Sin resultado.','Neither competitor finished in time.':'Ninguno terminó dentro del tiempo.',
    'Race cancelled.':'Carrera cancelada.','TARGET':'META','Left':'Izquierda','Middle':'Centro','Right':'Derecha',
    // URBANO Towers: its page, and the reasons the server gives when a move cannot be made (lib/gaming/towers/moveLogic.ts).
    'Move the whole stack to the target tower. A larger piece can never rest on a smaller one.':'Mové la pila completa a la torre marcada «META». Una pieza grande nunca puede ir sobre una más chica.',
    'Scenario 1 — Classic minimal':'Escenario 1 — Clásico corto','Scenario 2 — Classic deeper':'Escenario 2 — Clásico largo','Scenario 3 — Split start':'Escenario 3 — Salida repartida',
    'Pieces begin on two different towers':'Las piezas empiezan en dos torres distintas',
    'Undos:':'Deshechos:','Change scenario':'Cambiar escenario','Solved!':'¡Resuelto!',
    'No such tower exists in this scenario.':'Esa torre no existe en este escenario.','Source and destination towers must be different.':'Elegí dos torres distintas.',
    'The source tower is empty.':'Esa torre está vacía.','Cannot place a larger piece on top of a smaller piece.':'Una pieza grande no puede ir sobre una más chica.',
    'This Towers move is not legal.':'Ese movimiento no se puede hacer.'
  };
  var records = new WeakMap(), attrs = new WeakMap();
  function english() { return window.UrbanoI18n && UrbanoI18n.getLang() === 'en'; }
  function translate(value) {
    if (Object.prototype.hasOwnProperty.call(es, value)) return es[value];
    return value.replace(/^Tower (T[123]), (\d+) pieces?$/,function(_,tower,n){return 'Torre '+tower+', '+n+' piezas';}).replace(/^Competitor ([AB]) — (waiting|joined)$/,function(_,slot,status){return 'Jugador '+slot+' — '+(status==='joined'?'ya entró':'esperando');})
      .replace(/^Competitor ([AB]) won\.$/,'Ganó el jugador $1.')
      .replace(/^(\d+) pieces(?: · optimal (\d+) moves)?$/,function(_,n,m){return n+' piezas'+(m?' · mínimo '+m+' movimientos':'');})
      .replace(/^in (\d+) moves\.$/,'en $1 movimientos.').replace(/^Optimal for this scenario: (\d+) moves\.$/,'El mínimo de este escenario son $1 movimientos.')
      .replace(/^Move failed: [\s\S]*$/,'No se pudo hacer el movimiento. Intentá de nuevo.');
  }
  function text(node) {
    var value=node.nodeValue, record=records.get(node);
    if (!record || value!==record.last) record={source:value,last:value};
    var leading=record.source.match(/^\s*/)[0],trailing=record.source.match(/\s*$/)[0],raw=record.source.trim();
    if (!raw) return;
    var result=english()?record.source:leading+translate(raw)+trailing;
    record.last=result;records.set(node,record);if(node.nodeValue!==result)node.nodeValue=result;
  }
  function walk(node) {
    if(node.nodeType===3){text(node);return;}
    if(node.nodeType!==1||/^(SCRIPT|STYLE|SVG|CODE|PRE|TEXTAREA)$/.test(node.tagName))return;
    ['placeholder','title','aria-label'].forEach(function(name){if(!node.hasAttribute(name))return;var value=node.getAttribute(name),map=attrs.get(node)||{},record=map[name];if(!record||value!==record.last)record={source:value,last:value};var result=english()?record.source:translate(record.source);record.last=result;map[name]=record;attrs.set(node,map);if(value!==result)node.setAttribute(name,result);});
    Array.from(node.childNodes).forEach(walk);
  }
  var header=document.querySelector('.shell-header');
  if(header&&!header.querySelector('.lang-switch')){
    var tools=document.createElement('div');tools.className='header-tools';tools.innerHTML='<div class="lang-switch" role="group" aria-label="Idioma"><button type="button" data-lang="es">ES</button><button type="button" data-lang="en">EN</button></div>';header.appendChild(tools);
  }
  walk(document.body);
  new MutationObserver(function(changes){changes.forEach(function(change){if(change.type==='characterData')text(change.target);else if(change.type==='attributes')walk(change.target);else Array.from(change.addedNodes).forEach(walk);});}).observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['placeholder','title','aria-label']});
  if(window.UrbanoI18n)UrbanoI18n.onChange(function(){walk(document.body);});
})();
