/*
 * URBANO Gaming — ready-made Trivia questions a host can load with one touch. Each row is the question, then its four
 * options with the right one FIRST; the host page shuffles them before saving.
 */
(function (root) {
  "use strict";
  root.TriviaCategories = [
    { id: "general", name: "Cultura general", questions: [
      ["¿Cuántos colores tiene el arcoíris?", "7", "5", "6", "8"],
      ["¿Quién pintó la Mona Lisa?", "Leonardo da Vinci", "Miguel Ángel", "Pablo Picasso", "Salvador Dalí"],
      ["¿Cuál es el idioma con más hablantes nativos?", "Chino mandarín", "Inglés", "Español", "Hindi"],
      ["¿Cuántos lados tiene un hexágono?", "6", "5", "7", "8"],
      ["¿Quién escribió «Don Quijote de la Mancha»?", "Miguel de Cervantes", "Gabriel García Márquez", "William Shakespeare", "Lope de Vega"],
      ["¿En qué año llegó el ser humano a la Luna?", "1969", "1959", "1975", "1981"],
      ["¿Qué metal es líquido a temperatura ambiente?", "Mercurio", "Hierro", "Aluminio", "Plomo"],
      ["¿En qué país nació la pizza?", "Italia", "Estados Unidos", "Francia", "Grecia"],
      ["¿Cuántos minutos tiene un día?", "1440", "1200", "1640", "2400"],
      ["¿Cuál es la moneda de Japón?", "Yen", "Yuan", "Won", "Peso"]
    ] },
    { id: "honduras", name: "Honduras", questions: [
      ["¿Cuál es la capital de Honduras?", "Tegucigalpa", "San Pedro Sula", "La Ceiba", "Comayagua"],
      ["¿Cómo se llama la moneda de Honduras?", "Lempira", "Quetzal", "Córdoba", "Colón"],
      ["¿Cuál es el sitio maya más famoso de Honduras?", "Copán", "Tikal", "Chichén Itzá", "Palenque"],
      ["¿Cuántos departamentos tiene Honduras?", "18", "14", "16", "22"],
      ["¿En qué año se independizó Honduras de España?", "1821", "1810", "1838", "1903"],
      ["¿Cuál es el ave nacional de Honduras?", "La guara roja", "El tucán", "El quetzal", "El águila"],
      ["¿Cuál es la flor nacional de Honduras?", "La orquídea", "La rosa", "El girasol", "El lirio"],
      ["¿Cuál es la isla más grande de Islas de la Bahía?", "Roatán", "Utila", "Guanaja", "Cayos Cochinos"],
      ["¿Cuál es el lago natural más grande de Honduras?", "Lago de Yojoa", "Lago de Atitlán", "Lago de Ilopango", "Lago Cocibolca"],
      ["¿Qué ciudad fue capital de Honduras antes que Tegucigalpa?", "Comayagua", "La Ceiba", "Choluteca", "Danlí"]
    ] },
    { id: "futbol", name: "Fútbol", questions: [
      ["¿Cuántos jugadores por equipo hay en la cancha?", "11", "9", "10", "12"],
      ["¿Cuántos minutos dura un partido, sin contar la reposición?", "90", "80", "100", "120"],
      ["¿Qué selección masculina tiene más Copas del Mundo?", "Brasil", "Alemania", "Italia", "Argentina"],
      ["¿En qué país se jugó el Mundial de 2022?", "Catar", "Rusia", "Emiratos Árabes", "Arabia Saudita"],
      ["¿Quién ganó el Mundial de 2022?", "Argentina", "Francia", "Brasil", "Croacia"],
      ["¿Dónde se jugó el primer Mundial, en 1930?", "Uruguay", "Italia", "Brasil", "Inglaterra"],
      ["¿Contra quién juega Olimpia el clásico capitalino?", "Motagua", "Marathón", "Real España", "Victoria"],
      ["¿En qué año jugó Honduras su primer Mundial?", "1982", "1970", "1998", "2010"],
      ["¿Qué tarjeta expulsa a un jugador?", "Roja", "Amarilla", "Azul", "Verde"],
      ["¿A cuántos metros de la línea de gol se cobra un penal?", "11", "9", "13", "16"]
    ] },
    { id: "ciencia", name: "Ciencia", questions: [
      ["¿Cuál es el planeta más cercano al Sol?", "Mercurio", "Venus", "Marte", "Tierra"],
      ["¿Cuál es el planeta más grande del sistema solar?", "Júpiter", "Saturno", "Neptuno", "Urano"],
      ["¿Cuál es la fórmula del agua?", "H₂O", "CO₂", "O₂", "NaCl"],
      ["¿Qué gas toman las plantas para hacer la fotosíntesis?", "Dióxido de carbono", "Oxígeno", "Nitrógeno", "Hidrógeno"],
      ["¿Qué órgano bombea la sangre?", "El corazón", "El hígado", "El pulmón", "El riñón"],
      ["¿Cuál es el animal más grande que existe?", "La ballena azul", "El elefante africano", "La jirafa", "El tiburón ballena"],
      ["¿Cuántos huesos tiene normalmente un adulto?", "206", "106", "306", "256"],
      ["¿A cuántos grados Celsius hierve el agua a nivel del mar?", "100", "90", "120", "80"],
      ["¿Cuál es el animal terrestre más rápido?", "El guepardo", "El león", "El caballo", "El avestruz"],
      ["¿Cuál es el símbolo químico del oro?", "Au", "Ag", "Or", "Fe"]
    ] },
    { id: "geografia", name: "Geografía", questions: [
      ["¿Cuál es el país más grande del mundo?", "Rusia", "Canadá", "China", "Estados Unidos"],
      ["¿Cuál es el océano más grande?", "Pacífico", "Atlántico", "Índico", "Ártico"],
      ["¿En qué continente está la mayor parte de Egipto?", "África", "Asia", "Europa", "Oceanía"],
      ["¿Cuál es la capital de Australia?", "Canberra", "Sídney", "Melbourne", "Perth"],
      ["¿Cuál es la capital de Canadá?", "Ottawa", "Toronto", "Vancouver", "Montreal"],
      ["¿Cuál es la montaña más alta sobre el nivel del mar?", "Everest", "K2", "Aconcagua", "Kilimanjaro"],
      ["¿Qué país tiene forma de bota?", "Italia", "Grecia", "Portugal", "España"],
      ["¿Qué canal une el Atlántico y el Pacífico en Centroamérica?", "Canal de Panamá", "Canal de Suez", "Canal de Nicaragua", "Canal de la Mancha"],
      ["¿Cuál es la capital de Brasil?", "Brasilia", "Río de Janeiro", "São Paulo", "Salvador"],
      ["¿Qué país de Centroamérica no tiene costa en el Caribe?", "El Salvador", "Belice", "Honduras", "Costa Rica"]
    ] }
  ];
})(typeof window !== "undefined" ? window : globalThis);
