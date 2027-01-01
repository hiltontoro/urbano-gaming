/*
 * URBANO Gaming — Spanish for the host screen (host.html) and the join-with-a-code screen (participant.html).
 * Founder, 2026-12-13: Spanish by default, with words people already say in English left in English, and the menu to switch
 * the whole screen to English.
 *
 * The pages keep writing English; this file changes only what is SHOWN, after the fact, and can put the English back. It never
 * changes a request, a stored value or an option's value. If it does not load, the pages work in English as before.
 * What people type (names, questions, answers) stays as typed.
 */
(function () {
  "use strict";
  var KEY = "urbano.lang";

  var ES = {
    // ---- shared and host ------------------------------------------------------------------------------------------------------
    "Guest": "Invitado", "URBANO Gaming — Host": "URBANO Gaming — Anfitrión",
    "Host — drives the session forward, does not participate": "Anfitrión: dirige la sesión y no participa",
    "Drives the session forward; does not participate.": "Dirige la sesión y no participa.",
    "Duel": "Duelo",
    "← Change Game": "← Cambiar de juego", "Start a session": "Empezar una sesión",
    "Starting stack": "Stack inicial", "Small blind": "Small blind", "Big blind": "Big blind", "Create": "Crear",
    "Create Trivia Session": "Crear sala de Trivia", "Create Quiz Session": "Crear sala de Quiz",
    "Create Duel Session": "Crear sala de Duelo", "Create Poker Table": "Crear mesa de Poker", "Create Session": "Crear sala",
    "Host Trivia": "Organizar Trivia", "Host Quiz": "Organizar Quiz", "Host Duel": "Organizar Duelo", "Host Poker": "Organizar Poker",
    "Whoever joins needs their URBANO account too.": "Quienes entran a jugar también necesitan su cuenta URBANO.",
    "Sign in to open a room.": "Iniciá sesión para abrir una sala.",
    "Room Code": "Código de la sala", "Share this with participants at": "Compartí el código para que entren en",
    "Have them scan this QR with their phone camera.": "Que escanee este QR con la cámara de su teléfono.", "QR code to join the room": "Código QR para entrar a la sala",
    "Big screen": "Pantalla grande", "Not everyone answered: tap again": "Faltan respuestas: tocá otra vez",
    "Pick a category (10 questions)": "Elegí una categoría (10 preguntas)", "Time per question": "Tiempo por pregunta", "No clock": "Sin reloj",
    "Pause": "Pausar", "Resume": "Seguir",
    "The podium plays on the big screen. For another round pick a category, or end the session.": "El podio sale en la pantalla grande. Para otra ronda elegí una categoría, o terminá la sesión.",
    "For another round pick a category, or end the session.": "Para otra ronda elegí una categoría, o terminá la sesión.", "Show Answer": "Mostrar respuesta", "For a TV: drag the new window there and choose full screen.": "Para un televisor: arrastrá la ventana nueva y ponela en pantalla completa.",
    "Your browser blocked the new window. Allow pop-ups for this site and try again.": "El navegador bloqueó la ventana. Permití las ventanas emergentes de este sitio y probá de nuevo.",
    "Table Ended": "Mesa cerrada", "Create New Table": "Crear mesa nueva", "Start Hand": "Repartir mano", "End Table": "Cerrar mesa", "Seat": "Asiento", "Player": "Jugador",
    "In hand": "En la mano", "Host controls": "Controles del anfitrión", "Submission Progress": "Respuestas recibidas",
    "Lock Lobby": "Cerrar lobby", "Final Results — Trivia complete. See Standings.": "Resultados finales: Trivia terminada. Mirá las posiciones.",
    "Final Results — Quiz complete. See Standings.": "Resultados finales: Quiz terminado. Mirá las posiciones.",
    "Choose Turn Type": "Elegí el tipo de turno", "Open Response": "Respuesta abierta", "Voting": "Votación",
    "Multiple Choice": "Opción múltiple", "🧠 Multiple Choice": "🧠 Opción múltiple", "🔢 Math Duel": "🔢 Math Duel", "🎯 Pulse": "🎯 Pulse",
    "Duration (minutes)": "Duración (minutos)", "Enter options manually": "Escribir las opciones",
    "Responses from the previous interaction": "Respuestas de la ronda anterior", "People in this session": "Personas en la sala",
    "Quiz in progress": "Quiz en curso", "Close Quiz": "Cerrar Quiz", "Start Duel": "Empezar Duelo", "Resolve Duel": "Resolver Duelo",
    "Create Rematch": "Crear revancha", "Create New Session": "Crear sala nueva", "End Session": "Terminar sesión",
    "Standings": "Posiciones", "View Standings": "Ver posiciones", "Session (dev info)": "Sesión (datos técnicos)",
    "Select two competitors from this session's roster.": "Elegí dos competidores de la sala.",
    "Home": "Lado A", "Away": "Lado B", "+ Add option": "+ Agregar opción",
    "5 challenges, automatically selected — no authoring needed. If tied after 5, sudden death continues one challenge at a time until decided.": "5 retos elegidos automáticamente, sin preparar nada. Si hay empate, sigue muerte súbita reto por reto.",
    "Each competitor privately places 4 forms (lengths 2, 2, 3, 4) on an 8×8 board after the Duel starts — no authoring needed here. A server coin flip picks who targets first; each turn has a 60-second deadline.": "Cada competidor coloca en privado 4 figuras (de 2, 2, 3 y 4 casillas) en un tablero 8×8 cuando empieza el Duelo. Una moneda decide quién dispara primero; cada turno dura 60 segundos.",
    "Winner: +10 points": "El ganador suma 10 puntos", "Current Turn": "Turno actual", "Results": "Resultados", "Voting Results": "Resultados de la votación",
    "Participants (": "Participantes (", "Authoring Workspace": "Preparar preguntas", "Manage Content": "Manejar contenido",
    "Import Many Items": "Importar varias", "Parse & Add to Queue": "Leer y agregar a la cola", "Copy AI Prompt": "Copiar prompt para IA",
    "Rows separated by tabs (pasted straight from a spreadsheet) or by | (including the AI prompt below) both work.": "Sirven las filas separadas por tabulador (pegadas desde una hoja de cálculo) o por | (incluido el prompt para IA de abajo).",
    "Create New Item": "Crear una pregunta", "Add to Queue": "Agregar a la cola", "Review Queue": "Revisar la cola", "Save Items": "Guardar preguntas",
    "Debug: last raw response": "Debug: última respuesta", "(nothing yet)": "(nada todavía)", "Session progress": "Progreso de la sesión",
    "Ask an ad-hoc open-response question…": "Hacé una pregunta de respuesta abierta…",
    "Vote prompt, e.g. \"Vote for the funniest!\"": "Qué se vota, p. ej. «¡Votá por el más gracioso!»",
    "One candidate per line (at least two)": "Un candidato por línea (mínimo dos)", "Duel question…": "Pregunta del duelo…",
    "Filter items…": "Filtrar preguntas…", "Vote for your favorite!": "¡Votá por tu favorito!",
    "Paste rows copied from a spreadsheet (Excel, Google Sheets, Notion, Airtable) or generated by an AI assistant: What's the best pizza topping? Pepperoni Mushroom Pineapple Mushroom 15 Which planet is closest to the sun? Mercury Venus Earth Mercury": "Pegá filas copiadas de una hoja de cálculo (Excel, Google Sheets, Notion, Airtable) o generadas con IA: ¿Cuál es el mejor topping de pizza? Pepperoni Hongos Piña Hongos 15",
    "Lobby Open": "Lobby abierto", "Lobby Locked": "Lobby cerrado", "Turn Active": "Turno activo", "Submissions Closed": "Respuestas cerradas",
    "Complete": "Terminado", "Table": "Mesa", "Session": "Sesión",
    "No active session found.": "No hay ninguna sesión activa.", "This session could not be found.": "No encontramos esta sesión.",
    "This host token doesn't match this session.": "Este acceso de anfitrión no corresponde a la sesión.",
    "The lobby is no longer open — it may already be locked.": "El lobby ya no está abierto; puede que ya esté cerrado.",
    "The lobby isn't locked yet, or the session has already moved past that stage.": "El lobby todavía no está cerrado, o la sesión ya pasó esa etapa.",
    "Submissions can only be closed while a prompt is active.": "Las respuestas solo se cierran mientras hay una pregunta activa.",
    "Results can only be revealed after submissions are closed.": "Los resultados se revelan después de cerrar las respuestas.",
    "You can start a new interaction once the current one's results have been revealed.": "Podés empezar otra ronda cuando ya se revelaron los resultados de esta.",
    "This session has already ended.": "Esta sesión ya terminó.", "Enter a prompt before starting the interaction.": "Escribí una pregunta antes de empezar.",
    "Prompt is too long — please shorten it to 1000 characters or fewer.": "La pregunta es muy larga: máximo 1000 caracteres.",
    "Points can only be awarded for the current, revealed interaction — check for updates and try again.": "Solo se dan puntos en la ronda actual ya revelada. Actualizá e intentá de nuevo.",
    "This participant isn't part of this session.": "Esta persona no está en la sala.",
    "Enter a whole number of points from 1 to 10000.": "Escribí un número entero de puntos, de 1 a 10000.",
    "Each question needs at least two distinct, non-empty options.": "Cada pregunta necesita al menos dos opciones distintas.",
    "Select a valid correct answer for this question.": "Marcá la respuesta correcta de esta pregunta.",
    "That question isn't part of this session's queue — try refreshing.": "Esa pregunta no está en la cola de esta sesión. Actualizá.",
    "That question was already asked — refreshing the queue.": "Esa pregunta ya se hizo; actualizando la cola.",
    "This session hasn't ended yet — end it before creating a rematch.": "La sesión no terminó; terminala antes de crear la revancha.",
    "A new session was already created from this one.": "Ya se creó una sala nueva desde esta.",
    "Select two different competitors.": "Elegí dos competidores distintos.", "Both competitors must be part of this session.": "Los dos competidores tienen que estar en la sala.",
    "A Duel is already in progress for this session.": "Ya hay un Duelo en curso en esta sesión.",
    "Enter at least two distinct answer options and mark the correct one.": "Escribí al menos dos opciones distintas y marcá la correcta.",
    "That Duel could not be found — try refreshing.": "No encontramos ese Duelo. Actualizá.", "That Duel has already been resolved.": "Ese Duelo ya se resolvió.",
    "That resolution isn't recognized — try refreshing.": "No reconocemos esa resolución. Actualizá.",
    "Enter a reason before resolving a forfeit.": "Escribí el motivo antes de declarar el abandono.",
    "Something went wrong selecting Math Duel challenges — try again.": "No se pudieron elegir los retos de Math Duel. Intentá de nuevo.",
    "This token does not grant access to this session.": "Este acceso no sirve para esta sesión.",
    "Could not reach the server. Check your connection and try again.": "No pudimos llegar al servidor. Revisá tu conexión e intentá de nuevo.",
    "Something went wrong. Please try again.": "Algo salió mal. Intentá de nuevo.",
    "Question text is required.": "Falta el texto de la pregunta.", "Every option needs text, and at least two are required.": "Cada opción necesita texto, y se requieren al menos dos.",
    "Options must be distinct.": "Las opciones tienen que ser distintas.", "Select a valid correct answer.": "Marcá la respuesta correcta.",
    "(no question text yet)": "(sin pregunta todavía)", "Question text (e.g. What's the best pizza topping?)": "Pregunta (p. ej. ¿Cuál es el mejor topping de pizza?)",
    "Correct answer": "Respuesta correcta", "10 pts": "10 pts", "invalid": "inválida", "Done": "Listo", "Edit": "Editar", "Remove": "Quitar",
    "Needs a question and at least two options.": "Necesita una pregunta y al menos dos opciones.",
    "Paste one or more rows before adding.": "Pegá al menos una fila antes de agregar.",
    "Copied!": "¡Copiado!", "Copy failed — select manually": "No se pudo copiar: seleccionalo a mano",
    "Fix this item before saving — the rest of the queue is untouched.": "Corregí esta pregunta antes de guardar; el resto de la cola no cambió.",
    "Question Queue": "Cola de preguntas", "consumed": "usada", "Asked": "Ya salió", "Waiting": "Esperando",
    "Hide Content": "Ocultar contenido", "Next Question": "Siguiente pregunta", "Close Submissions": "Cerrar respuestas", "Reveal Results": "Revelar resultados",
    "No prepared questions remain in the queue.": "No quedan preguntas preparadas en la cola.",
    "Only available right after an Open Response Turn's results are revealed.": "Solo disponible justo después de revelar un turno de respuesta abierta.",
    "Needs at least two participants in the session.": "Se necesitan al menos dos personas en la sala.",
    "Candidates are each participant's response from the previous interaction. This continues the current Turn rather than starting a new one.": "Los candidatos son las respuestas de la ronda anterior. Sigue en el mismo turno.",
    "Every participant currently in the session becomes a Candidate.": "Todas las personas en la sala son candidatas.",
    "Start Quiz": "Empezar Quiz", "Start Trivia": "Empezar Trivia", "✓ Correct": "✓ Correcta", "No votes were cast.": "Nadie votó.",
    "No responses were submitted.": "Nadie respondió.", "Awarding…": "Dando puntos…", "No winner determined — no points were awarded.": "No hubo ganador: no se dieron puntos.",
    "No winner determined": "No hubo ganador", "Retry": "Reintentar", "unknown error": "error desconocido",
    "No hand in progress.": "No hay ninguna mano en curso.", "No hand in progress": "Sin mano en curso", "Start Next Hand": "Repartir otra mano",
    "Dealer": "Dealer", "Acting": "Turno", "All-in": "All-in", "Folded": "Fold", "Yes": "Sí", "Starting…": "Empezando…",
    "A hand is already in progress.": "Ya hay una mano en curso.", "Hand started — cards are private to each player's own device.": "Mano repartida: cada quien ve sus cartas en su celular.",
    "Failed to start hand.": "No se pudo repartir la mano.", "Ending table…": "Cerrando mesa…", "This table is already ended.": "Esta mesa ya está cerrada.",
    "Table ended.": "Mesa cerrada.", "Table ended": "Mesa cerrada", "Failed to end table.": "No se pudo cerrar la mesa.",
    "End this table? Players will no longer be able to join or start a new hand. This cannot be undone.": "¿Cerrar esta mesa? Nadie más podrá entrar ni repartir otra mano. No se puede deshacer.",
    "A hand is being played. If you end the table now, that hand is cancelled and its chips are not counted. End the table?": "Hay una mano en juego. Si cerrás la mesa ahora, esa mano se cancela y sus fichas no cuentan. ¿Cerrar la mesa?",
    "A hand is in progress. The next one can be dealt when it ends; you can end the table at any time.": "Hay una mano en juego. La próxima se reparte cuando termina; podés cerrar la mesa cuando quieras.",
    "A hand is in progress. Continue works when it ends; you can end the table at any time.": "Hay una mano en juego. «Continuar» funciona cuando termina; podés cerrar la mesa cuando quieras.",
    "10 seconds left to act.": "Te quedan 10 segundos para jugar.",
    "You're sitting out.": "Estás ausente.", "Sitting out": "Ausente", "I'm back": "Volví",
    "You're sitting out because your time ran out. Tap I'm back to be dealt into the next hand.": "Estás ausente porque se te acabó el tiempo. Tocá «Volví» para que te repartan en la próxima mano.",
    "Not enough players are ready. The others are away until they tap I'm back.": "Faltan jugadores listos. Los demás están ausentes hasta que toquen «Volví».",
    "Unknown participant": "Participante desconocido", "Select…": "Elegí…", "Select both competitors.": "Elegí los dos competidores.",
    "Competitors must be two different people.": "Tienen que ser dos personas distintas.", "Enter a question.": "Escribí una pregunta.",
    "Enter at least two answer options.": "Escribí al menos dos opciones.", "Mark the correct answer.": "Marcá la respuesta correcta.",
    "Waiting for responses — resolve whenever you're ready.": "Esperando respuestas: resolvé cuando quieras.",
    "Exceptional resolution": "Resolución especial", "Reason (required for forfeit)": "Motivo (obligatorio si es abandono)",
    "Cancel Duel": "Cancelar Duelo", "Void Duel": "Anular Duelo", "Sudden Death": "Muerte súbita", "Standard": "Normal",
    "Resolves automatically once both competitors answer.": "Se resuelve solo cuando ambos responden.",
    "Both competitors are privately setting up their boards. Activates automatically once both have committed.": "Ambos están armando su tablero en privado. Empieza solo cuando los dos confirman.",
    "Resolves automatically — a completing hit, a timeout claim, or exceptional resolution in Host controls.": "Se resuelve solo: con el último acierto, por tiempo o desde los controles del anfitrión.",

    // ---- join with a code -------------------------------------------------------------------------------------------------------
    "URBANO Gaming — Play": "URBANO Gaming — Jugar", "Plays the game; does not control the session.": "Juega; no controla la sesión.",
    "← Back to home": "← Volver al inicio",
    "Join the game": "Entrá al juego", "Enter the room or table code your host gave you.": "Escribí el código de la sala o mesa que te dio tu anfitrión.",
    "Enter the room code from your host and pick a name.": "Escribí el código de la sala o mesa que te dio tu anfitrión y elegí un nombre.",
    "To join you need your URBANO account.": "Para entrar necesitás tu cuenta URBANO.", "Log in / Create account": "Iniciar sesión / Crear cuenta",
    "Room or table code": "Código de la sala o mesa", "Enter the room or table code.": "Escribí el código de la sala o mesa.",
    "Sign in with your URBANO account and tap Join again.": "Iniciá sesión con tu cuenta URBANO y volvé a tocar Entrar.",
    "Finish creating your URBANO account and tap Join again.": "Terminá de crear tu cuenta URBANO y volvé a tocar Entrar.",
    "Room code": "Código de la sala", "Your name": "Tu nombre", "Join": "Entrar", "Next": "Siguiente",
    "You've answered all questions. Waiting for the Quiz to close…": "Ya respondiste todo. Esperando que se cierre el Quiz…",
    "Quiz Complete": "Quiz terminado", "Response submitted — you can revise it until submissions close.": "Respuesta enviada: podés cambiarla hasta que se cierren las respuestas.",
    "Your response": "Tu respuesta", "Submit / Revise Response": "Enviar o cambiar respuesta",
    "Answer locked in — tap another option to change it until submissions close.": "Respuesta guardada: tocá otra opción para cambiarla antes del cierre.",
    // the other things the answer's status line says (participant.html paintAnswerNote)
    "Sending your answer…": "Enviando tu respuesta…",
    "Checking whether your answer was saved…": "Verificando si tu respuesta se guardó…",
    "Not confirmed — we couldn't tell if it was saved. Tap an option to send it again.": "Sin confirmar: no sabemos si se guardó. Tocá una opción para enviarla de nuevo.",
    "Closed. Your last tap wasn't confirmed; results will show what was saved.": "Cerrado. Tu último toque quedó sin confirmar: el resultado muestra cuál se guardó.",
    "Closed. An earlier tap wasn't confirmed; results will show what was saved.": "Cerrado. Quedó un toque sin confirmar: el resultado muestra cuál se guardó.",
    "Too late — submissions closed before your answer arrived.": "Tarde: las respuestas se cerraron antes de que llegara la tuya.",
    "Too late — submissions closed first. The highlighted answer is the one saved.": "Tarde: ya se habían cerrado las respuestas. Vale la que está marcada.",
    "Not saved. Tap an option to try again.": "No se guardó. Tocá una opción para probar de nuevo.",
    "Not saved. Submissions are closed.": "No se guardó. Las respuestas ya están cerradas.",
    "A late tap was saved on this question. Tap another option to change it.": "Un toque tardío quedó en esta pregunta. Tocá otra opción para cambiarlo.",
    "A late tap was saved on this question.": "Un toque tardío quedó guardado en esta pregunta.",
    "That question had ended — your tap was saved on the next one.": "Esa pregunta ya había terminado: tu toque quedó en la siguiente.",
    "Vote locked in — tap another candidate to change it until submissions close.": "Voto guardado: tocá otro candidato para cambiarlo antes del cierre.",
    "Join Next Session": "Entrar a la siguiente", "A new game is available.": "Hay un juego nuevo.", "Join Another Session": "Entrar a otra sala",
    "← Leave the table": "← Salir de la mesa",
    "The first hand has been dealt, so this seat can no longer be left.": "Ya se repartió la primera mano, así que no podés dejar este asiento.",
    "Failed to leave the table.": "No se pudo salir de la mesa.",
    "The first hand has been dealt, so you can no longer leave this table.": "Ya se repartió la primera mano, así que no podés salir de esta mesa.",
    "Leaving a table is not available yet.": "Salir de una mesa todavía no está disponible.",
    "Could not leave the table. Please try again.": "No se pudo salir de la mesa. Probá de nuevo.",
    "This table has ended.": "Esta mesa terminó.",
    "← Join a different room": "← Entrar a otra sala", "e.g. AB23CD": "p. ej. AB23CD", "e.g. Alex": "p. ej. Alex", "Type your answer…": "Escribí tu respuesta…",
    "We couldn't find that session. Check the room code and try again.": "No encontramos esa sala. Revisá el código e intentá de nuevo.",
    "This session is no longer accepting participants.": "Esta sala ya no admite participantes.",
    "That name is already taken in this session — try a different one.": "Ese nombre ya está en la sala; probá con otro.",
    "Please enter a display name.": "Escribí un nombre.", "That name is too long — please use 40 characters or fewer.": "El nombre es muy largo: máximo 40 caracteres.",
    "That name isn't allowed — try a different one.": "Ese nombre no está permitido; probá con otro.",
    "Submissions have already closed.": "Las respuestas ya se cerraron.", "Please enter a response before submitting.": "Escribí una respuesta antes de enviar.",
    "That response is too long — please shorten it.": "La respuesta es muy larga; acortala.", "You don't have access to this session.": "No tenés acceso a esta sesión.",
    "That option isn't valid for this question — try refreshing.": "Esa opción no sirve para esta pregunta. Actualizá.",
    "You're not a competitor in this Duel.": "No sos competidor en este Duelo.", "That option isn't valid for this Duel — try refreshing.": "Esa opción no sirve para este Duelo. Actualizá.",
    "This Duel is no longer active — try refreshing.": "Este Duelo ya no está activo. Actualizá.", "That challenge isn't available yet — try refreshing.": "Ese reto todavía no está disponible. Actualizá.",
    "Enter a whole, non-negative number.": "Escribí un número entero, cero o más.", "This Duel has run out of challenges — ask the Host to resolve it.": "El Duelo se quedó sin retos; pedile al anfitrión que lo resuelva.",
    "We couldn't find that Poker table. Check the room code and try again.": "No encontramos esa mesa de Poker. Revisá el código e intentá de nuevo.",
    "This Poker table is closed.": "Esta mesa de Poker está cerrada.", "This Poker table is full.": "Esta mesa de Poker está llena.",
    "That name is already seated at this table — try a different one.": "Ese nombre ya está en la mesa; probá con otro.",
    "Lobby locked. Waiting for the host to start the game…": "Lobby cerrado. Esperando que el anfitrión empiece el juego…",
    "Submissions closed. Waiting for the host to reveal results…": "Respuestas cerradas. Esperando que el anfitrión revele los resultados…",
    ". Waiting for the host to lock the lobby…": ". Esperando que el anfitrión cierre el lobby…",
    "This session has ended. Thanks for playing!": "La sesión terminó. ¡Gracias por jugar!", "You're in as": "Entraste como", "selected": "elegida",
    "(your vote)": "(tu voto)", "Finish": "Terminar", "Waiting for the host to start the next activity…": "Esperando que el anfitrión empiece la siguiente actividad…",
    "✓ Correct!": "✓ ¡Correcto!", "✗ Not quite — the correct answer is highlighted below.": "✗ Casi: la respuesta correcta está marcada abajo.",
    "YOU WON": "GANASTE", "+10 points": "+10 puntos", "YOU LOST": "PERDISTE", "+10 points — opponent forfeited": "+10 puntos: tu rival abandonó",
    "YOU FORFEITED": "ABANDONASTE", "DUEL CANCELLED": "DUELO CANCELADO", "DUEL VOIDED": "DUELO ANULADO",
    "Answer submitted — tap another option to change it until the Duel is resolved.": "Respuesta enviada: tocá otra opción para cambiarla antes de que se resuelva.",
    "Watching — waiting for the Duel to resolve…": "Mirando: esperando que se resuelva el Duelo…", "— Finished": "— Terminó", "You": "Vos",
    "Your answer": "Tu respuesta", "Enter a whole number": "Escribí un número entero", "Submit Answer": "Enviar respuesta",
    "Waiting for the next challenge…": "Esperando el siguiente reto…", "no answer": "sin respuesta", "(sudden death)": "(muerte súbita)", "(you)": "(vos)",
    "View Duel Results": "Ver resultados del Duelo", "Horizontal ↔": "Horizontal ↔", "Vertical ↕": "Vertical ↕",
    "Place your 4 forms privately — tap a slot below, then tap the grid to place it.": "Colocá tus 4 figuras en privado: tocá una abajo y después el tablero.",
    "🎲 Auto-Arrange": "🎲 Acomodar solo", "Commit Setup": "Confirmar tablero",
    "That placement goes off the board — try a different cell or rotate.": "Se sale del tablero: probá otra casilla o rotala.",
    "That overlaps another form — try a different cell.": "Choca con otra figura: probá otra casilla.",
    "That layout is invalid — adjust it and try again.": "Ese acomodo no es válido; ajustalo e intentá de nuevo.",
    "Setup submitted — waiting for your opponent…": "Tablero enviado: esperando a tu rival…", "🎯 You sank a form!": "🎯 ¡Hundiste una figura!",
    "Confirm": "Confirmar", "Cancel": "Cancelar", "Your turn — tap a cell, then confirm": "Tu turno: tocá una casilla y confirmá",
    "Opponent's turn — waiting…": "Turno del rival: esperando…", "Your Board": "Tu tablero", "Your turn.": "Tu turno.", "You sank a form!": "¡Hundiste una figura!",
    "Hit!": "¡Acierto!", "Miss.": "Agua.", "Time's up": "Se acabó el tiempo", "Claim Timeout Win": "Reclamar victoria por tiempo",
    "+10 points — opponent's turn expired": "+10 puntos: a tu rival se le acabó el tiempo", "Your turn expired": "Se te acabó el tiempo",
    "Both competitors are setting up their boards…": "Los dos están armando su tablero…", "Room code and display name are required.": "Faltan el código de la sala o mesa y tu nombre.",
    "No active room found for this code.": "No hay ninguna sala ni mesa activa con ese código.",
    "This room code can't be resolved right now — check it or ask the host for a new one.": "No podemos abrir ese código ahora. Revisalo o pedile otro al anfitrión.",

    // ---- the poker table --------------------------------------------------------------------------------------------------------
    "Unknown card": "Carta desconocida", "Turn": "Turn", "Hand complete": "Mano terminada", "No community cards yet": "Todavía no hay cartas comunitarias",
    "3 community cards": "3 cartas comunitarias", "4 community cards": "4 cartas comunitarias", "5 community cards": "5 cartas comunitarias",
    "This table has ended. Thanks for playing.": "Esta mesa terminó. Gracias por jugar.", "Waiting for the host to deal.": "Esperando que el anfitrión reparta.",
    "Table full": "Mesa llena", "1 free seat": "1 asiento libre",
    "You'll join the next hand.": "Entrás en la siguiente mano.", "Hand complete. Waiting for the host to deal the next hand.": "Mano terminada. Esperando que el anfitrión reparta otra.",
    "Showdown. Waiting for the result.": "Showdown. Esperando el resultado.", "Your turn": "Tu turno", "Waiting for the table to continue.": "Esperando que la mesa siga.",
    "You folded. Waiting for the table to continue.": "Hiciste fold. Esperando que la mesa siga.", "You're all-in. Waiting for the table to continue.": "Estás all-in. Esperando que la mesa siga.",
    "You won — everyone else in the hand folded": "Ganaste: todos los demás hicieron fold", "You received no chips this hand.": "No recibiste fichas en esta mano.",
    "Hand result": "Resultado de la mano", "Joins next hand": "Entra en la siguiente", "chips left": "fichas libres", "chips": "fichas", "Players": "Jugadores",
    "Whose turn": "De quién es el turno", "Pot": "Pot", "Final pot": "Pot final", "All the chips bet this hand, already paid out.": "Todas las fichas apostadas en la mano, ya repartidas.",
    "Community cards": "Cartas comunitarias", "Community cards: none yet": "Cartas comunitarias: ninguna todavía", "Only you can see these": "Solo vos las ves",
    "Tournament table": "Mesa de torneo",
    "This tournament table is for other players.": "Esta mesa del torneo es de otros jugadores. Mirá tu mesa en la página del torneo.",
    "Multi-table tournament": "Torneo con varias mesas",
    "Back to my seat": "Volver a mi asiento",
    "Failed to allocate a unique tournament code.": "No se pudo crear el código del torneo. Intentá de nuevo.",
    "Sign in to take part.": "Iniciá sesión para participar.",
    "Something went wrong with the tournament.": "Algo salió mal con el torneo.",
    "No tournament has that code.": "No hay un torneo con ese código.",
    "This tournament is full.": "El torneo ya está lleno.",
    "Registration for this tournament is closed.": "La inscripción de este torneo ya está cerrada.",
    "Only the organizer of this tournament may do that.": "Eso solo lo puede hacer quien organiza el torneo.",
    "At least 2 registered players are needed to draw the tables.": "Hacen falta al menos 2 inscritos para armar las mesas.",
    "Finish creating your account to sign up.": "Terminá de crear tu cuenta para inscribirte.",
    "Tournament tables are for competition organizers.": "Las mesas de torneo son para quienes organizan una competencia.",
    "Tournament tables are not available right now.": "Las mesas de torneo no están disponibles por ahora.",
    "The blinds rise on a clock, nobody sits out, and the table ends by itself. It also keeps each player's history.": "Los blinds suben con un reloj, nadie se queda afuera y la mesa termina sola. También guarda el historial de cada jugador.",
    "Blinds rise every": "Los blinds suben cada", "10 minutes": "10 minutos", "15 minutes": "15 minutos", "20 minutes": "20 minutos",
    "Players who advance": "Jugadores que avanzan", "Time limit in minutes": "Límite de tiempo en minutos", "No limit": "Sin límite",
    "The blinds start at 5 / 10 and go up every level. With 1 advancing, the last player with chips wins; with more, the table ends when that many are left or the time limit runs out.": "Los blinds empiezan en 5 / 10 y suben en cada nivel. Con 1 que avanza, gana el último jugador con fichas; con más, la mesa termina cuando quedan esos o se acaba el tiempo.",
    "Tournament": "Torneo", "Time left": "Tiempo restante", "The clock starts with the first hand.": "El reloj empieza con la primera mano.",
    "The last player with chips wins.": "Gana el último jugador con fichas.", "Players who stop playing still pay the blinds.": "Quien deja de jugar sigue pagando los blinds.",
    "The tournament is over.": "El torneo terminó.", "You won the tournament!": "¡Ganaste el torneo!",
    "Your cards": "Tus cartas", "Out of date": "Desactualizada", "Table details": "Datos de la mesa", "Table code": "Código de la mesa", "Table information": "Información de la mesa",
    "Poker table": "Mesa de Poker", "Actions are paused until the table refreshes.": "Las acciones esperan a que la mesa se actualice.",
    "Connection problem. This table may be out of date.": "Problema de conexión. La mesa puede estar desactualizada.", "Couldn't load the table.": "No se pudo cargar la mesa.",
    "Failed to load table.": "No se pudo cargar la mesa.", "Fold": "Fold", "Check": "Check", "Bet": "Bet", "Raise": "Raise", "Raise to": "Raise a",
    "(all-in)": "(all-in)", "Choose an action": "Elegí tu jugada", "Your actions": "Tus jugadas", "Nothing to call": "No hay call",
    "Enter a whole number.": "Escribí un número entero.", "Sending…": "Enviando…", "Action failed.": "No se pudo hacer la jugada.",
    "Payout is the number of chips a player received this hand. \"Put in\" is the chips that player bet.": "«Cobró» son las fichas que recibió en la mano; «puso», las que apostó.",
    "Chips are paid out in separate parts. A hand can be paid from a part that a stronger hand could not take part in.": "Las fichas se pagan por partes: una mano puede cobrar una parte en la que una mano más fuerte no participaba.",
    "Couldn't reach the table. Your action may not have been received — check the table before trying again.": "No pudimos llegar a la mesa. Puede que tu jugada no haya llegado: revisá la mesa antes de intentar de nuevo.",

    // what the server says when it refuses a player or a host at the table
    "No poker table exists for this id.": "No encontramos esa mesa de Poker.",
    "This poker table is closed.": "Esta mesa de Poker está cerrada.",
    "This poker table already has the maximum number of seats filled.": "Esta mesa de Poker está llena.",
    "This display name is already seated at this table.": "Ese nombre ya está en la mesa; probá con otro.",
    "Display name cannot be empty.": "El nombre no puede estar vacío.",
    "Display name cannot exceed 40 characters.": "El nombre no puede pasar de 40 caracteres.",
    "That name is not allowed. Choose another.": "Ese nombre no está permitido; probá con otro.",
    "This token does not grant access to this poker table.": "Este acceso no sirve para esta mesa.",
    "At least two seated players are required to deal a hand.": "Se necesitan al menos dos jugadores sentados para repartir.",
    "No poker hand exists for this id.": "No encontramos esa mano.",
    "This poker table has a hand in progress and cannot be closed until it finishes.": "Hay una mano en juego. La mesa se puede cerrar cuando termine.",
    "Poker table starting stack must be a positive integer.": "El stack inicial tiene que ser un número entero mayor que cero.",
    "Poker table tournament level length must be a whole number of minutes between 1 and 120.": "Los minutos de cada nivel tienen que ser un número entero entre 1 y 120.",
    "Poker table tournament time limit must be a whole number of minutes between 1 and 720.": "El límite de tiempo tiene que ser un número entero de minutos entre 1 y 720.",
    "Poker table tournament speed must be quick, standard or slow.": "La velocidad del torneo tiene que ser rápida, normal o lenta.",
    "Poker table tournament settings must be an object.": "Los datos del torneo no son válidos.",
    "Poker table tournament blind levels must be a list of 1 to 40 levels.": "Los niveles de blinds tienen que ser una lista de 1 a 40 niveles.",
    "Poker table tournament each blind level needs a whole small blind above zero and a bigger whole big blind.": "Cada nivel necesita un small blind entero mayor que cero y un big blind entero más grande.",
    "Poker table tournament blind levels must rise: each level needs bigger blinds than the one before.": "Los blinds tienen que subir: cada nivel necesita blinds más grandes que el anterior.",
    "Poker table small blind must be a positive integer.": "El small blind tiene que ser un número entero mayor que cero.",
    "Poker table big blind must be a positive integer greater than the small blind.": "El big blind tiene que ser un número entero mayor que el small blind.",
    "Failed to create poker table.": "No se pudo crear la mesa.", "Failed to create table.": "No se pudo crear la mesa.",
    "Failed to close poker table.": "No se pudo cerrar la mesa.", "Failed to time out the turn.": "No se pudo pasar el turno.", "Failed to sit back in.": "No se pudo volver a la mesa.",
    "Players who are away must tap I'm back before the next hand can be dealt.": "Los jugadores ausentes tienen que tocar «Volví» antes de repartir la próxima mano.", "This table has ended.": "Esta mesa ya terminó.", "Failed to deal poker hand.": "No se pudo repartir la mano.",
    "Failed to start poker hand.": "No se pudo repartir la mano.", "Failed to retrieve poker table state.": "No se pudo cargar la mesa.",
    "Failed to join poker table.": "No se pudo entrar a la mesa.", "Failed to join table.": "No se pudo entrar a la mesa.",
    "Failed to apply player action.": "No se pudo hacer la jugada.", "Invalid action payload.": "La jugada no es válida.",
    "This hand is no longer accepting actions.": "Esta mano ya no acepta jugadas.", "It is not this seat's turn to act.": "No es tu turno.",
    "This seat is not part of this hand.": "No estás en esta mano.", "This seat has already folded or is already all-in.": "Ya hiciste fold o estás all-in.",
    "CHECK is not legal — an amount is owed": "No podés hacer Check: hay una apuesta por pagar.",
    "CALL is not legal — nothing is owed, use CHECK": "No podés hacer Call: no hay nada que pagar. Usá Check.",
    "BET is not legal — a bet already exists this street, use RAISE": "No podés hacer Bet: ya hay una apuesta en esta ronda. Usá Raise.",
    "BET is not legal — a bet already exists, use RAISE": "No podés hacer Bet: ya hay una apuesta en esta ronda. Usá Raise.",
    "RAISE is not legal — no bet exists yet this street, use BET": "No podés hacer Raise: todavía no hay apuesta en esta ronda. Usá Bet.",
    "RAISE is not legal — no bet yet, use BET": "No podés hacer Raise: todavía no hay apuesta en esta ronda. Usá Bet.",
    "no chips remaining to bet": "No te quedan fichas para apostar.", "no chips remaining to push all-in": "No te quedan fichas para ir all-in.",
    "bet amount must be positive": "La apuesta tiene que ser mayor que cero.",
    "bet must be at least the big blind unless going all-in for less": "La apuesta mínima es el big blind, salvo que vayas all-in por menos.",
    "raise-to amount is required": "Escribí a cuánto querés hacer Raise.", "raise-to amount must exceed the current bet": "El Raise tiene que superar la apuesta actual.",
    "raise is below the minimum legal raise": "El Raise es menor que el mínimo permitido.",

    // the seats around the table, choosing one, and the host who sits down to play
    "Seats at the table": "Asientos de la mesa", "Empty": "Libre", "Winner": "Ganador", "Dealer button": "Botón de dealer",
    "Choose your seat": "Elegí tu asiento", "Sit": "Sentate", "Sit at the table": "Sentate en la mesa", "Loading seats…": "Cargando asientos…",
    "Couldn't load the seats.": "No se pudieron cargar los asientos.", "Try again": "Probar de nuevo",
    "That seat was just taken. Pick another one.": "Ese asiento se acaba de ocupar. Elegí otro.",
    "That seat is already taken.": "Ese asiento ya está ocupado.", "That seat does not exist at this table.": "Ese asiento no existe en esta mesa.",
    "You are the host": "Sos el anfitrión",
    "Host — runs the table and can play at it": "Anfitrión: maneja la mesa y también puede jugar",
    "Runs the table and can play at it.": "Maneja la mesa y también puede jugar.",

    // the creator's buttons under the table, and dealing for a host who is late
    "Start game": "Empezar juego", "Continue": "Continuar", "Who deals first?": "¿Quién reparte primero?", "Automatic": "Automático",
    "The host hasn't continued. Anyone at the table can deal.": "El anfitrión no siguió. Cualquiera de la mesa puede repartir.",
    "The host can still deal the next hand.": "El anfitrión todavía puede repartir la siguiente mano.",
    "Pick a seated player to deal first.": "Elegí a alguien sentado para que reparta primero.",
    "Tap Start game below.": "Tocá «Empezar juego» abajo.",
    "Hand complete. Tap Continue below.": "Mano terminada. Tocá «Continuar» abajo.",
    "Out of chips": "Sin fichas", "Out of chips. Tap Continue below.": "Sin fichas. Tocá «Continuar» abajo.",
    "Game over. You have all the chips.": "Fin del juego. Tenés todas las fichas.",
    "Back to the table": "Volver a la mesa",
    "Is this your table? Open it from Host": "¿Es tu mesa? Abrila desde la pantalla del anfitrión",
    "You join with your account's name.": "Entrás con el nombre de tu cuenta.",

    // the host screen: playing or only hosting, and taking a table over from another phone
    "I'm playing too": "Yo también juego",
    "Unchecked, this screen shows the table without cards, so it can go on a TV.": "Sin marcar, esta pantalla muestra la mesa sin cartas y se puede poner en un televisor.",
    "Open the table": "Abrir la mesa", "Your open tables": "Tus mesas abiertas", "Open my table": "Abrir mi mesa",
    "You have no open table with that id.": "No tenés ninguna mesa abierta con ese identificador.",

    // setup and request faults, rare but shown as the server sends them
    "Poker table max seats must be an integer between 2 and 5.": "La mesa tiene que ser de 2 a 5 asientos.",
    "Server misconfiguration: Supabase credentials not set.": "El servicio no está disponible en este momento.",
    "Request body must be valid JSON.": "La solicitud no es válida.", "displayName is required and must be a string.": "Falta tu nombre.", "displayName must be a string.": "El nombre tiene que ser texto.",
    "A Bearer token is required in the Authorization header.": "Falta tu acceso a la mesa.",

    // the two older Poker pages that stand on their own (poker-table.html, poker-host.html)
    "← Back to URBANO Gaming": "← Volver a URBANO Gaming", "🃏 Poker Table": "🃏 Mesa de Poker", "🃏 Poker Table — Host": "🃏 Mesa de Poker — Anfitrión",
    "Non-wagering — free chips only.": "Sin apuestas con dinero: las fichas son gratis.", "Join Table": "Entrar a la mesa",
    "Configure the table, then start each Hand. Cards stay private to each player's own device.": "Configurá la mesa y repartí cada mano. Cada quien ve sus cartas en su celular.",
    "Players join at": "Los jugadores entran en", "with this code.": "con este código.",
    "Joining…": "Entrando…", "Room code and name are required.": "Faltan el código de la sala y tu nombre.",
    "Poker Table — URBANO Gaming": "Mesa de Poker — URBANO Gaming", "Poker Host — URBANO Gaming": "Anfitrión de Poker — URBANO Gaming",
    // a table that keeps each player's history: it seats signed-in URBANO accounts only
    "This table keeps each player's history, so you need your URBANO account to sit down.": "Esta mesa guarda el historial de cada jugador: necesitás tu cuenta URBANO para sentarte.",
    "This table keeps each player's history. You will sit as": "Esta mesa guarda el historial de cada jugador. Te sentás como",
    // every table needs an account: nobody sits down without one
    "You will sit as": "Te sentás como",
    "You need your URBANO account to sit down.": "Necesitás tu cuenta URBANO para sentarte.",
    "This game has already started. If you were playing, sign in and tap any free seat to come back to yours.": "Esta partida ya empezó. Si estabas jugando, iniciá sesión y tocá cualquier lugar libre para volver al tuyo.",
    "Sign in with your URBANO account": "Iniciar sesión con tu cuenta URBANO",
    "Sign in with your URBANO account to sit at this table.": "Iniciá sesión con tu cuenta URBANO para sentarte en esta mesa.",
    "Finish your URBANO profile first, then try again.": "Primero completá tu perfil de URBANO y probá de nuevo.",
    "This game has already started, so no new players can sit down.": "Esta partida ya empezó: no se pueden sumar jugadores nuevos.",
    "Sign in with your URBANO Gaming account to sit at this table.": "Iniciá sesión con tu cuenta de URBANO Gaming para sentarte en esta mesa.",
    "Finish your URBANO Gaming profile before taking a seat at this table.": "Completá tu perfil de URBANO Gaming antes de sentarte en esta mesa.",
    "This table keeps a record and its game has already started: no new players can sit down.": "Esta mesa guarda el registro y su partida ya empezó: no se pueden sumar jugadores nuevos.",
    "This table keeps each player's history. Join it from the main page with your URBANO account.": "Esta mesa guarda el historial de cada jugador. Entrá desde la página principal con tu cuenta URBANO.",
    "Join with your URBANO account": "Entrar con tu cuenta URBANO",
    "My poker history": "Mi historial de póker",
    "Sign in with your URBANO Gaming account to see your poker history.": "Iniciá sesión con tu cuenta de URBANO Gaming para ver tu historial de póker.",
    "Finish your URBANO Gaming profile to see your poker history.": "Completá tu perfil de URBANO Gaming para ver tu historial de póker.",
    "Failed to read poker history.": "No se pudo leer tu historial de póker.",
    "Keep each player's history": "Guardar el historial de cada jugador",
    "Players sit down with their URBANO account and where each one finishes is kept. Nobody new can sit once the first hand is dealt.": "Los jugadores se sientan con su cuenta URBANO y se guarda en qué puesto termina cada uno. Cuando se reparte la primera mano, no entra nadie nuevo."
  };

  // ---- cards, hands and result lines at the poker table ---------------------------------------------------------------------------
  var RANK = "(Ace|King|Queen|Jack|Ten|Nine|Eight|Seven|Six|Five|Four|Three|Two|10|[2-9AKQJT])";
  var ONE = {
    A: "As", Ace: "As", K: "Rey", King: "Rey", Q: "Reina", Queen: "Reina", J: "Jota", Jack: "Jota", T: "Diez", Ten: "Diez", "10": "Diez",
    "9": "Nueve", Nine: "Nueve", "8": "Ocho", Eight: "Ocho", "7": "Siete", Seven: "Siete", "6": "Seis", Six: "Seis",
    "5": "Cinco", Five: "Cinco", "4": "Cuatro", Four: "Cuatro", "3": "Tres", Three: "Tres", "2": "Dos", Two: "Dos"
  };
  var MANY = {
    As: "ases", Rey: "reyes", Reina: "reinas", Jota: "jotas", Diez: "dieces", Nueve: "nueves", Ocho: "ochos", Siete: "sietes",
    Seis: "seises", Cinco: "cincos", Cuatro: "cuatros", Tres: "treses", Dos: "doses"
  };
  var SUITS = { clubs: "tréboles", diamonds: "diamantes", hearts: "corazones", spades: "picas" };
  var CATEGORIES = {
    "High Card": "Carta alta", "Pair": "Par", "Two Pair": "Doble par", "Three of a Kind": "Trío", "Straight": "Escalera", "Flush": "Color",
    "Full House": "Full", "Four of a Kind": "Póker", "Straight Flush": "Escalera de color", "Royal Flush": "Escalera real"
  };
  // In each shape a lone capital R stands for a rank.
  function shape(text) { return new RegExp("^" + text.replace(/R/g, RANK) + "$"); }
  var HANDS = [
    [shape("R High"), function (a) { return "Carta alta: " + a; }],
    [shape("Pair, R's"), function (a) { return "Par de " + MANY[a]; }],
    [shape("Two Pair, R's & R's"), function (a, b) { return "Doble par: " + MANY[a] + " y " + MANY[b]; }],
    [shape("Three of a Kind, R's"), function (a) { return "Trío de " + MANY[a]; }],
    [shape("Straight, R High"), function (a) { return "Escalera al " + a; }],
    [/^Straight, Wheel$/, function () { return "Escalera al Cinco"; }],
    [shape("Flush, R High"), function (a) { return "Color al " + a; }],
    [shape("Full House, R's over R's"), function (a, b) { return "Full de " + MANY[a] + " con " + MANY[b]; }],
    [shape("Four of a Kind, R's"), function (a) { return "Póker de " + MANY[a]; }],
    [shape("Straight Flush, R High"), function (a) { return "Escalera de color al " + a; }],
    [/^Straight Flush, Wheel$/, function () { return "Escalera de color al Cinco"; }]
  ];
  // The hand as the server described it, said in Spanish. A description in a shape not listed is shown as it came.
  function handWords(descr) {
    if (Object.prototype.hasOwnProperty.call(CATEGORIES, descr)) return CATEGORIES[descr];
    for (var i = 0; i < HANDS.length; i++) {
      var m = HANDS[i][0].exec(descr);
      if (m) return HANDS[i][1](ONE[m[1]], ONE[m[2]]);
    }
    return descr;
  }
  var STREETS = { PRE_FLOP: "Pre-flop", FLOP: "Flop", TURN: "Turn", RIVER: "River", SHOWDOWN: "Showdown", COMPLETE: "Terminada" };
  var VERBS = { "won": ["Ganaste", "ganó"], "lost": ["Perdiste", "perdió"], "showed": ["Mostraste", "mostró"], "shared the pot": ["Repartiste el pot", "repartió el pot"] };

  // Sentences with something variable inside. $1… is copied as written (a name, a number).
  var PATTERNS = [
    [/^1 votes?$/, "1 voto"],
    [/^1 questions? ready\.$/, "1 pregunta lista."],
    [/^(\d+) — (\d+) options?, correct: “(.*)”, (\d+) pts$/, "$1 — $2 opciones, correcta: «$3», $4 pts"],
    [/^(.*) — (\d+) options?, correct: “(.*)”, (\d+) pts$/, "$1 — $2 opciones, correcta: «$3», $4 pts"],
    [/^Option (\d+)$/, "Opción $1"],
    [/^(\d+) items? in the queue$/, "$1 en la cola"],
    [/^— (\d+) needs? attention$/, "— $1 por revisar"],
    [/^Correct answer "(.*)" doesn't match any option\.$/, "La respuesta correcta «$1» no coincide con ninguna opción."],
    [/^Added (\d+) items? — (\d+) needs? attention before saving\.$/, "Se agregaron $1; $2 por revisar antes de guardar."],
    [/^Added (\d+) items? to the queue\.$/, "Se agregaron $1 a la cola."],
    [/^Saved (\d+) items? — see the Question Queue below\.$/, "Se guardaron $1; están abajo en la cola de preguntas."],
    [/^\(correct: “(.*)”, (\d+) pts\)$/, "(correcta: «$1», $2 pts)"],
    [/^Question (\d+) of (\d+)$/, "Pregunta $1 de $2"],
    [/^Turn (\d+)$/, "Turno $1"],
    [/^(\d+) free seats$/, "$1 asientos libres"],
    [/^Start Turn (\d+)$/, "Empezar turno $1"],
    [/^A rematch was already created from this session — room code (\w+)\.$/, "Ya hay una revancha de esta sesión: código $1."],
    [/^Next question: “(.*)”$/, "Siguiente pregunta: «$1»"],
    [/^(\d+) questions? ready\.$/, "$1 preguntas listas."],
    [/^(\d+) of (\d+) submitted$/, "$1 de $2 respondieron"],
    [/^(\d+) of (\d+) submitted — waiting for (.*)…$/, "$1 de $2 respondieron; falta $3…"],
    [/^(\d+) votes?$/, "$1 votos"],
    [/^Joint winners: (.*) \((\d+) pts\)$/, "Ganadores: $1 ($2 pts)"],
    [/^Winner: (.*) \((\d+) pts\)$/, "Ganador: $1 ($2 pts)"],
    [/^The session was created, but its capability could not be declared yet: (.*)$/, "La sala se creó, pero falta activar el juego: $1"],
    [/^Hand #(\d+) — (.*) — Pot: (\d+) chips$/, function (m) { return "Mano #" + m[1] + " — " + (STREETS[m[2]] || m[2]) + " — Pot: " + m[3] + " fichas"; }],
    [/^Time remaining: (.*)$/, "Tiempo restante: $1"],
    [/^Last Duel: (.*)$/, "Último Duelo: $1"],
    [/^(.*) won by forfeit \((.*) vs (.*)\)\.$/, "$1 ganó por abandono ($2 vs $3)."],
    [/^(.*) won \((.*) vs (.*)\)\.$/, "$1 ganó ($2 vs $3)."],
    [/^Draw \((.*) vs (.*)\)\.$/, "Empate ($1 vs $2)."],
    [/^Void — no result \((.*) vs (.*)\)\.$/, "Anulado, sin resultado ($1 vs $2)."],
    [/^Cancelled \((.*) vs (.*)\)\.$/, "Cancelado ($1 vs $2)."],
    [/^Forfeit (.*)$/, "Abandono de $1"],
    [/^(Standard|Sudden Death) phase$/, "Fase $1"],
    [/^(.*): (\d+) answered$/, "$1: $2 respondidas"],
    [/^Current turn: (.*)$/, "Turno de: $1"],
    [/^Your result: (\d+) \/ (\d+) correct$/, "Tu resultado: $1 / $2 correctas"],
    [/^Gaming points earned: (.*)$/, "Puntos Gaming ganados: $1"],
    [/^Placement: (.*)$/, "Puesto: $1"],
    [/^You're a joint winner! \((\d+) pts\)$/, "¡Ganaste en empate! ($1 pts)"],
    [/^You won! \((\d+) pts\)$/, "¡Ganaste! ($1 pts)"],
    [/^Sudden Death — Round (\d+)$/, "Muerte súbita — ronda $1"],
    [/^Sudden Death — waiting for (.*)…$/, "Muerte súbita: esperando a $1…"],
    [/^Challenge (\d+) of (\d+)$/, "Reto $1 de $2"],
    [/^Challenge (\S+) — (.*)$/, "Reto $1 — $2"],
    [/^(\d+) answered — correctness revealed once the Duel resolves\.$/, "$1 respondidas; se sabe cuál acertó al resolver el Duelo."],
    [/^(.*): (\d+) of 5 challenges submitted$/, "$1: $2 de 5 retos enviados"],
    [/^Waiting for (.*) to answer this round…$/, "Esperando que $1 responda esta ronda…"],
    [/^You've finished the standard phase — waiting for (.*) to finish…$/, "Terminaste la fase normal: esperando a $1…"],
    [/^Standard phase: (.*)$/, "Fase normal: $1"],
    [/^Form (.*)$/, "Figura $1"],
    [/^(.*) \(tap to rotate\)$/, "$1 (tocá para rotar)"],
    [/^Target (\S+)\?$/, "¿Disparar a $1?"],
    [/^You vs (.*)$/, "Vos vs $1"],
    [/^Target Board \((.*)\)$/, "Tablero de $1"],
    [/^(.*)'s turn\.$/, "Turno de $1."],
    [/^(.*)'s turn — watching…$/, "Turno de $1: mirando…"],
    [/^(.*)'s Board$/, "Tablero de $1"],
    [/^You folded\. Waiting for (.*) to act$/, "Hiciste fold. Esperando a $1"],
    [/^You're all-in\. Waiting for (.*) to act$/, "Estás all-in. Esperando a $1"],
    [/^Waiting for (.*) to act$/, "Esperando a $1"],
    [/^(Out of chips\. )?Game over\. (.*) has all the chips\.$/, function (m) {
      return (m[1] ? "Sin fichas. " : "") + "Fin del juego. " + m[2].replace(/ \(another player\)$/, " (otro jugador)") + " tiene todas las fichas.";
    }],
    [/^Poker table tournament players who advance must be a whole number between 1 and (\d+)\.$/, "Los jugadores que avanzan tienen que ser un número entero entre 1 y $1."],
    [/^Level (\d+)$/, "Nivel $1"],
    [/^Blinds (\d+) \/ (\d+)$/, "Blinds $1 / $2"],
    [/^Next level (\d+) \/ (\d+) in$/, "Siguiente nivel $1 / $2 en"],
    [/^The blinds rise to (\d+) \/ (\d+) with the next hand\.$/, "Los blinds suben a $1 / $2 en la próxima mano."],
    [/^The table ends when (\d+) players are left\.$/, "La mesa termina cuando quedan $1 jugadores."],
    [/^You finished in place (\d+)\.$/, "Terminaste en el puesto $1."],
    [/^Seat (\d+): empty$/, "Asiento $1: libre"],
    [/^Seat (\d+): (.*) \(you\)$/, function (m) { return "Asiento " + m[1] + ": " + m[2] + " (vos)"; }],
    [/^Seat (\d+): (.*)$/, function (m) { return "Asiento " + m[1] + ": " + m[2]; }],
    [/^Sit in seat (\d+)$/, "Sentate en el asiento $1"],
    [/^(.*) \(another player\)$/, "$1 (otro jugador)"],
    [/^(.*) \(you\)$/, "$1 (vos)"],
    [/^Seat (\d+)$/, "Asiento $1"],
    [/^Room (\w+)$/, "Sala $1"],
    [/^Table ([A-Z0-9]{4,8})$/, "Mesa $1"], // a Poker table's code, never a sentence such as "Table full"
    [/^Hand (\d+) · Showdown$/, "Mano $1 · Showdown"],
    [/^Hand (\d+) · Ended without a showdown$/, "Mano $1 · Terminó sin showdown"],
    [/^Hand (\d+)$/, "Mano $1"],
    [/^Payout (\S+) chips · put in (\S+)$/, "Cobró $1 fichas · puso $2"],
    [/^Payout (\S+) chips$/, "Cobró $1 fichas"],
    [/^Your payout: (\S+) chips \(you put in (\S+)\)$/, "Cobraste $1 fichas (pusiste $2)"],
    [/^Your payout: (\S+) chips$/, "Cobraste $1 fichas"],
    [/^(.*) won — everyone else in the hand folded$/, "$1 ganó: todos los demás hicieron fold"],
    [/^You received (\S+) chips \(put in (\S+)\)$/, "Recibiste $1 fichas (pusiste $2)"],
    [/^You received (\S+) chips$/, "Recibiste $1 fichas"],
    [/^(.*) received (\S+) chips \(put in (\S+)\)$/, "$1 recibió $2 fichas (puso $3)"],
    [/^(.*) received (\S+) chips$/, "$1 recibió $2 fichas"],
    [/^(.*) (won|lost|showed|shared the pot) — (.*)$/, function (m) {
      var who = m[1] === "You" ? "" : m[1].replace(/ \(another player\)$/, " (otro jugador)") + " ";
      return who + VERBS[m[2]][who ? 1 : 0] + " — " + handWords(m[3]);
    }],
    [/^(\S+) in the pot$/, "$1 en el pot"],
    [/^(\d+) of 5$/, "$1 de 5"],
    [/^All-in (\S+)$/, "All-in $1"],
    [/^To call (\S+) · Pot (\S+)$/, "Para el call: $1 · Pot $2"],
    [/^Nothing to call · Pot (\S+)$/, "No hay call · Pot $1"],
    [/^The most you can (?:bet|raise to) is (\S+) \(all-in\)\.$/, "Lo máximo es $1 (all-in)."],
    [/^The minimum is (\S+)\.$/, "El mínimo es $1."],
    [/^You would put in (\S+) chips\.$/, "Pondrías $1 fichas."],
    [/^Your total bet this round would be (\S+) \((\S+) more chips\)\.$/, "Tu apuesta en esta ronda quedaría en $1 ($2 fichas más)."],
    [/^Your total bet this round would be (\S+)\.$/, "Tu apuesta en esta ronda quedaría en $1."],
    [/^Showing the table as of (.*)\. Actions are paused until the table refreshes\.$/, "Mesa de las $1. Las acciones esperan a que se actualice."],
    [/^The server said: (.*)$/, function (m) { return "El servidor dijo: " + (translate(m[1]) || m[1]); }],
    [/^Min (\S+) · Max (\S+) \(all-in\)\.(.*)$/, function (m) {
      var rest = m[3].trim();
      return "Mín. " + m[1] + " · Máx. " + m[2] + " (all-in)." + (rest ? " " + (translate(rest) || rest) : "");
    }],
    [new RegExp("^" + RANK + " of (clubs|diamonds|hearts|spades)$"), function (m) { return ONE[m[1]] + " de " + SUITS[m[2]]; }],
    [/^Community cards: (.+)$/, function (m) {
      return "Cartas comunitarias: " + m[1].split(", ").map(function (card) { return translate(card) || card; }).join(", ");
    }]
  ];

  function translate(text) {
    if (Object.prototype.hasOwnProperty.call(ES, text)) return ES[text];
    // A square of the Pulse board, as a screen reader hears it: "B3, your form, hit".
    var cell = /^([A-H]\d)((?:, (?:your form|hit|miss|selected))+)$/.exec(text);
    if (cell) return cell[1] + cell[2].replace("your form", "tu figura").replace("hit", "acierto").replace("miss", "agua").replace("selected", "elegida");
    for (var i = 0; i < PATTERNS.length; i++) {
      var match = PATTERNS[i][0].exec(text);
      if (!match) continue;
      if (typeof PATTERNS[i][1] === "function") return PATTERNS[i][1](match);
      return PATTERNS[i][1].replace(/\$(\d)/g, function (_, n) {
        var part = match[Number(n)];
        return part === "Standard" || part === "Sudden Death" ? ES[part].toLowerCase() : part;
      });
    }
    return null;
  }

  var lang = "es";
  try { if (window.localStorage.getItem(KEY) === "en") lang = "en"; } catch (error) { /* storage blocked: Spanish */ }

  // Where people's own words are shown. There, only whole sentences and the page's own buttons are translated.
  var THEIRS = ".prompt-text, .option-list, .option-btn-list, .participant-list, .draft-question-text, .seat-name, .pk-spot-name, .pk-spot-initial, .duel-side, #standingsList, #quizCompleteStandingsList, #resultsList, #votingResultsList, #itemQueueList, #preparedQueueList";
  var NEVER = "script, style, textarea, #output, #syncDebugPanel, .option-btn, .session-menu, .pk-choice-name";
  var ATTRS = ["placeholder", "aria-label", "title"];
  var texts = new WeakMap();
  var attrs = new WeakMap();

  function shown(source, element) {
    var trimmed = source.replace(/\s+/g, " ").trim();
    if (lang !== "es" || !trimmed) return source;
    // The page's own «(you)» and «(your vote)» marks and vote counts sit inside those lists, each in its own element.
    var pagesOwn = element && (element.classList.contains("you") || element.classList.contains("vote-count"));
    if (element && element.closest(THEIRS) && !pagesOwn && !element.closest("button") && trimmed.split(" ").length < 3 && !/^(✓ Correct|\S+ \(you\))$/.test(trimmed)) return source;
    var result = translate(trimmed);
    if (result === null) return source;
    return /^\s*/.exec(source)[0] + result + /\s*$/.exec(source)[0];
  }

  function doText(node) {
    var element = node.parentElement;
    if (!element || element.closest(NEVER)) return;
    // An option without a value sends its text: pin the English one before changing what is read.
    if (element.tagName === "OPTION" && !element.hasAttribute("value")) element.setAttribute("value", element.textContent);
    var known = texts.get(node);
    var source = known && known.shown === node.data ? known.source : node.data;
    var out = shown(source, element);
    texts.set(node, { source: source, shown: out });
    if (out !== node.data) node.data = out;
  }

  function doAttrs(element) {
    ATTRS.forEach(function (name) {
      var value = element.getAttribute(name);
      if (value === null) return;
      var all = attrs.get(element) || {};
      var source = all[name] && all[name].shown === value ? all[name].source : value;
      var out = shown(source, null);
      all[name] = { source: source, shown: out };
      attrs.set(element, all);
      if (out !== value) element.setAttribute(name, out);
    });
  }

  function walk(root) {
    if (root.nodeType === 3) return doText(root);
    if (root.nodeType !== 1 || root.closest(".session-menu")) return;
    doAttrs(root);
    for (var child = root.firstChild; child; child = child.nextSibling) walk(child);
  }

  var title = document.title;
  function all() {
    document.documentElement.setAttribute("lang", lang);
    document.title = shown(title, null);
    if (document.body) walk(document.body);
  }

  // The page's own confirmation dialog.
  var ask = window.confirm;
  window.confirm = function (message) { return ask.call(window, shown(String(message), null)); };
  var tell = window.alert;
  window.alert = function (message) { tell.call(window, shown(String(message), null)); };

  // ---- the menu: home and language ----------------------------------------------------------------------------------------------

  function menu() {
    var brand = document.querySelector(".brand");
    if (!brand || !window.HTMLDialogElement || !HTMLDialogElement.prototype.showModal) return;
    var style = document.createElement("style");
    style.textContent = [
      ".session-menu-btn{display:inline-flex;flex:none;align-items:center;justify-content:center;width:44px;height:44px;min-height:0;margin:0;padding:0;border-radius:99px;border:1px solid rgba(245,241,232,.22);background:transparent;color:#f5f1e8;cursor:pointer}",
      "dialog.session-menu:not(.ug-drawer){position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;margin:0;padding:16px;border:0;background:#0a0a0a;color:#f5f1e8;overflow-y:auto}",
      ".session-menu:not(.ug-drawer) .session-menu-inner{max-width:560px;margin:0 auto}",
      ".session-menu:not(.ug-drawer) a{display:flex;align-items:center;min-height:56px;font-size:22px;font-weight:700;color:#f5f1e8;text-decoration:none;border-bottom:1px solid #1f1f1f}",
      ".session-menu:not(.ug-drawer) .session-langs{display:flex;gap:8px;margin-top:24px}",
      ".session-menu:not(.ug-drawer) .session-langs button{flex:1;min-height:44px;margin:0;border-radius:12px;border:1px solid #2a2a2a;background:transparent;color:#98948b;font-family:inherit;font-size:14px;font-weight:600;cursor:pointer}",
      ".session-menu:not(.ug-drawer) .session-langs button[aria-pressed=true]{color:#f5f1e8;border-color:#7c3aed}"
    ].join("\n");
    document.head.appendChild(style);

    var lines = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';
    var cross = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    var open = document.createElement("button");
    open.type = "button";
    open.className = "session-menu session-menu-btn";
    open.innerHTML = lines;
    var drawer = document.createElement("dialog");
    drawer.className = "session-menu";
    drawer.innerHTML = '<div class="session-menu-inner"><button type="button" class="session-menu-btn" data-close>' + cross +
      '</button><a href="/" data-home></a><a href="/#experiences" data-experiences></a><div class="session-langs" role="group">' +
      '<button type="button" data-session-lang="es" lang="es">Español</button><button type="button" data-session-lang="en" lang="en">English</button></div></div>';
    // Whoever came from the administration portal gets the way back. The link grants nothing: the portal asks the server again.
    var back = null;
    if (new URLSearchParams(window.location.search).get("from") === "admin") {
      back = document.createElement("a");
      back.setAttribute("href", "/admin.html");
      drawer.querySelector("[data-close]").insertAdjacentElement("afterend", back);
    }
    brand.insertBefore(open, brand.firstChild);
    document.body.appendChild(drawer);

    // The shared shell (siteShell.js) puts an arrow beside a link's words: only the words change.
    function say(link, words) { (link.querySelector("span") || link).textContent = words; }

    function label() {
      var es = lang === "es";
      open.setAttribute("aria-label", es ? "Menú" : "Menu");
      drawer.setAttribute("aria-label", es ? "Menú" : "Menu");
      drawer.querySelector("[data-close]").setAttribute("aria-label", es ? "Cerrar menú" : "Close menu");
      if (back) say(back, es ? "← Administración" : "← Admin");
      say(drawer.querySelector("[data-home]"), es ? "Inicio" : "Home");
      say(drawer.querySelector("[data-experiences]"), es ? "Experiencias" : "Experiences");
      Array.prototype.forEach.call(drawer.querySelectorAll("[data-session-lang]"), function (button) {
        button.setAttribute("aria-pressed", String(button.getAttribute("data-session-lang") === lang));
      });
    }
    open.addEventListener("click", function () { drawer.showModal(); });
    drawer.querySelector("[data-close]").addEventListener("click", function () { drawer.close(); });
    drawer.querySelector(".session-langs").addEventListener("click", function (event) {
      var picked = event.target.getAttribute("data-session-lang");
      if (!picked) return;
      lang = picked;
      try { window.localStorage.setItem(KEY, lang); } catch (error) { /* the choice lasts for this page */ }
      // the pieces that take their words from urbanoI18n.js (the account window, for one) follow this menu too
      if (window.UrbanoI18n && typeof window.UrbanoI18n.setLang === "function") window.UrbanoI18n.setLang(lang);
      label();
      all();
    });
    label();
  }

  menu();
  all();
  new MutationObserver(function (records) {
    records.forEach(function (record) {
      if (record.type === "characterData") doText(record.target);
      else if (record.type === "attributes") doAttrs(record.target);
      else Array.prototype.forEach.call(record.addedNodes, walk);
    });
  }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
})();
