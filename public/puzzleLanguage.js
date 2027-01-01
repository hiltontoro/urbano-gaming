/* Presentation-only translation. API messages, IDs and game state are never rewritten. */
(function () {
  'use strict';
  var es = {
    // The solo games go back «al inicio», as every other page does; the race screen still names the product.
    '← Back to home':'← Volver al inicio','← Back to URBANO Gaming':'← Volver a URBANO Gaming','Live':'En tiempo real',
    'Slide pieces to their matching exit.':'Deslizá las piezas hasta su salida.',
    'Ruby':'Rubí','Sapphire':'Zafiro','Emerald':'Esmeralda','Amber':'Ámbar','Amethyst':'Amatista','Topaz':'Topacio',
    'Time:':'Tiempo:','Moves:':'Movimientos:','Your moves:':'Tus movimientos:','Time left:':'Tiempo restante:',
    'Undo':'Deshacer','Restart':'Reiniciar','Solved! 🎉':'¡Resuelto! 🎉',
    // The level list of Rutas and Towers (public/puzzleLevels.js) and what their pages say around a level.
    'All levels':'Niveles','Next level':'Siguiente nivel','Loading levels…':'Cargando niveles…','Could not load the levels.':'No se pudieron cargar los niveles.','Try again':'Reintentar','Sign in':'Iniciar sesión',
    'Your progress is saved in your profile.':'Tu progreso se guarda en tu perfil.',
    'To play you need your URBANO account. Your progress is kept in your profile.':'Para jugar necesitás tu cuenta URBANO. Tu progreso queda en tu perfil.',
    'Finish your profile to play.':'Terminá tu perfil para jugar.','Sign in or create account':'Iniciar sesión o crear cuenta','Finish my profile':'Terminar mi perfil',
    'We could not save to your profile yet. It stays on this device and we will try again.':'Todavía no pudimos guardar en tu perfil. Queda en este teléfono y lo volvemos a intentar.',
    'Your progress stays on this device. Sign in to keep it in your profile.':'Tu progreso queda en este teléfono. Iniciá sesión para guardarlo en tu perfil.',
    'Your progress stays on this device. Finish your profile to keep it there.':'Tu progreso queda en este teléfono. Terminá tu perfil para guardarlo ahí.',
    'You solved every level! More are on the way.':'¡Completaste todos los niveles! Pronto agregamos más.',
    '★ Solved in the fewest moves possible.':'★ Resuelto en el mínimo de movimientos.',
    'Could not start the level. Check your connection and try again.':'No se pudo empezar el nivel. Revisá tu conexión e intentá de nuevo.',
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
    'Undos:':'Deshechos:','Solved!':'¡Resuelto!',
    'No such tower exists in this scenario.':'Esa torre no existe en este escenario.','Source and destination towers must be different.':'Elegí dos torres distintas.',
    'The source tower is empty.':'Esa torre está vacía.','Cannot place a larger piece on top of a smaller piece.':'Una pieza grande no puede ir sobre una más chica.',
    'This Towers move is not legal.':'Ese movimiento no se puede hacer.',
    // URBANO Sumazo for one player (public/sumazo.html).
    'Join equal numbers until you reach the target.':'Juntá números iguales hasta llegar a la meta.',
    'Endless mode':'Modo sin fin','Play until no pairs are left.':'Jugás hasta que no queden parejas.',
    'Play endless':'Jugar sin fin','Continue your game':'Seguir tu partida','Endless':'Sin fin',
    'Target':'Meta','Score':'Puntos','Moves':'Movimientos','Biggest':'Mayor','Best':'Récord','Sumazo board':'Tablero de Sumazo',
    'Tap a number, then an equal one right beside it.':'Tocá un número y después uno igual que esté al lado.',
    '★ You beat our best mark!':'★ ¡Superaste nuestra mejor marca!','★ You matched our best mark!':'★ ¡Igualaste nuestra mejor marca!',
    'Out of moves.':'Se acabaron los movimientos.','No pairs left.':'No quedan parejas.','Try again, or undo a move.':'Probá de nuevo o deshacé un movimiento.',
    'New record!':'¡Nuevo récord!','New game':'Nueva partida','Tap again to start over':'Tocá otra vez para empezar de nuevo',
    // URBANO Sudoku (public/sudoku.html).
    'Fill the board so every row, column and box has 1 to 9.':'Completá el tablero: cada fila, columna y caja lleva del 1 al 9.',
    'Sudoku board':'Tablero de Sudoku','Numbers':'Números','Notes':'Notas','Erase':'Borrar','Mistakes':'Errores',
    'Easy':'Fácil','Medium':'Intermedio','Hard':'Difícil','Expert':'Experto','Master':'Maestro',
    'Tap a square, then a number. Finish in time to win the star ★.':'Tocá una casilla y después un número. Terminá a tiempo para ganar la estrella ★.',
    'Notes on: numbers are written small.':'Notas activadas: los números se anotan en chiquito.','That number does not go there. +30 seconds.':'Ese número no va ahí. +30 segundos.',
    'Clock':'Reloj','Hide the clock':'Ocultar el reloj','Show the clock':'Mostrar el reloj',
    'Tap a square, then a number.':'Tocá una casilla y después un número.','That number does not go there.':'Ese número no va ahí.',
    'No ★':'Sin ★','★★ Two stars: in time and with no mistakes.':'★★ ¡Dos estrellas! A tiempo y sin errores.',
    '★ One star. With no mistakes you get two.':'★ ¡Una estrella! Sin errores son dos.'
  };
  var records = new WeakMap(), attrs = new WeakMap();
  function english() { return window.UrbanoI18n && UrbanoI18n.getLang() === 'en'; }
  function translate(value) {
    if (Object.prototype.hasOwnProperty.call(es, value)) return es[value];
    return value.replace(/^Tower (T[123]), (\d+) pieces?$/,function(_,tower,n){return 'Torre '+tower+', '+n+' piezas';}).replace(/^Competitor ([AB]) — (waiting|joined)$/,function(_,slot,status){return 'Jugador '+slot+' — '+(status==='joined'?'ya entró':'esperando');})
      .replace(/^Competitor ([AB]) won\.$/,'Ganó el jugador $1.')
      .replace(/^(\d+) pieces(?: · optimal (\d+) moves)?$/,function(_,n,m){return n+' piezas'+(m?' · mínimo '+m+' movimientos':'');})
      .replace(/^in (\d+) moves?\.$/,function(_,n){return 'en '+n+(n==='1'?' movimiento.':' movimientos.');}).replace(/^It can be done in (\d+) moves?\.$/,function(_,n){return 'Se puede en '+n+(n==='1'?' movimiento.':' movimientos.');})
      .replace(/^Level (\d+)$/,'Nivel $1').replace(/^Play level (\d+)$/,'Jugar nivel $1').replace(/^Levels (\d+)–(\d+)$/,'Niveles $1–$2').replace(/^(\d+) of (\d+) levels solved$/,'$1 de $2 niveles resueltos')
      .replace(/^Level (\d+), (solved in the fewest moves|two stars|one star|solved|next|locked)$/,function(_,n,state){return 'Nivel '+n+', '+{'solved in the fewest moves':'resuelto en el mínimo','two stars':'dos estrellas','one star':'una estrella',solved:'resuelto',next:'el siguiente',locked:'bloqueado'}[state];})
      .replace(/^Row (\d), column (\d): (\d|empty)(, wrong)?$/,function(_,row,column,value,no){return 'Fila '+row+', columna '+column+': '+(value==='empty'?'vacía':value)+(no?', incorrecto':'');})
      .replace(/^Number (\d), (\d) left$/,function(_,digit,left){return 'Número '+digit+', '+(left==='1'?'queda 1':'quedan '+left);})
      .replace(/^in (\d+:\d\d)\.$/,'en $1.').replace(/^No star this time: finish within (\d+:\d\d)\.$/,'Esta vez sin estrella: hay que terminar en $1.')
      .replace(/^(Ruby|Sapphire|Emerald|Amber|Amethyst|Topaz) exit$/,function(_,gem){return 'Salida '+es[gem];})
      .replace(/^Move failed: [\s\S]*$/,'No se pudo hacer el movimiento. Intentá de nuevo.')
      .replace(/^★ in (\d+) moves or fewer\.$/,'★ con $1 movimientos o menos.').replace(/^You reached (\d+)!$/,'¡Llegaste a $1!')
      .replace(/^No pairs left: (\d+) points\.$/,'No quedan parejas: $1 puntos.').replace(/^Your best: (\d+)$/,'Tu récord: $1')
      .replace(/^(\d+), row (\d+), column (\d+)$/,'$1, fila $2, columna $3');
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
