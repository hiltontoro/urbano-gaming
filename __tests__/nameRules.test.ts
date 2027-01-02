// Which names may be chosen: the username format and reserved words, the bad-word filter, and the two API routes that
// create or rename an account. Founder, 2026-12-25: «prohibir malas palabras, espacios y caracteres especiales tipo instagram».
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AROUND_A_HOUSE_WORD, HOUSE_WORDS, hasBlockedWord, isKeptName, isOwnName, isTeamNameRefused, usernameProblem } from "@/lib/gaming/nameRules";

const h = vi.hoisted(() => ({ auth: vi.fn(), create: vi.fn(), getUser: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/gaming/auth", async (original) => ({ ...(await original<typeof import("@/lib/gaming/auth")>()), resolveGamingAuth: h.auth, SupabaseAuthUserVerifier: class {} }));
vi.mock("@/lib/gaming/db/supabaseGamingRepository", () => ({ SupabaseGamingRepository: class {} }));
vi.mock("@/lib/gaming/createGamingMember", () => ({ createGamingMember: h.create }));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ auth: { getUser: h.getUser }, rpc: h.rpc }) }));
import { POST as createMember } from "@/app/api/gaming/member/route";
import { PATCH as saveProfile } from "@/app/api/gaming/member/profile/route";

describe("username format", () => {
  it.each(["jose.perez", "Ana_M", "PepeCR7", "abc", "a".repeat(30), "Sergio.R4", "urbano.lopez", "_x_", "maricontreras",
    "carlos_455", "dani.alves", "gaming.hn", "ayuda_juan", "mod_juan", "Naz10", "urban.lopez"])("accepts %j", (name) => {
    expect(usernameProblem(name)).toBeNull();
  });

  it.each(["ab", "a".repeat(31), "José", "Muñoz", "Ana Perez", ".ana", "ana.", "a..b", "___", "ana-maria", "ana@mail", "juan🎉", "ａｎａ"])("refuses %j as written", (name) => {
    expect(usernameProblem(name)).toBe("DISPLAY_NAME_FORMAT");
  });

  it.each(["admin", "Admin", "adm1n", "adm1n1", "admin2", "u.r.b.a.n.o", "urbano_", "URBANO.Gaming", "soporte", "TecnoMovi",
    "urbano.soporte", "UrbanoSoporte", "urbano_admin", "admin.urbano", "urbanohn", "support", "official", "administrator", "moderator",
    "admins", "mod_urbano", "urbano_ayuda", "urbano_premios", "urbanohonduras", "urbano_games", "soporte_tecnico", "urbanoo",
    // one word ends with the vowel the next begins with
    "urbano_oficial", "Urbano.Official", "UrbanoOficial", "urbanooficial", "urbano0ficial", "urbano_oficial_1", "urbanoo_oficial",
    "equipo_oficial", "sistema_admin", "ayuda_admin", "soporte_equipo"])("keeps %j for URBANO", (name) => {
    expect(usernameProblem(name)).toBe("NAME_NOT_ALLOWED");
  });

  it("keeps every pair of those words for URBANO, however the two are written together", () => {
    const words = [...HOUSE_WORDS, ...AROUND_A_HOUSE_WORD];
    const pairs = words.flatMap((first) => words.map((second) => [first, second]))
      .filter(([first, second]) => HOUSE_WORDS.includes(first) || HOUSE_WORDS.includes(second));
    const notKept = pairs.flatMap(([first, second]) => [`${first}_${second}`, `${first}.${second}`, `${first}${second}`])
      .filter((name) => name.length <= 30 && usernameProblem(name) !== "NAME_NOT_ALLOWED");
    expect(notKept).toEqual([]);
  });

  // Names the change must not reach: the same vowels side by side, yet not made of URBANO's words only.
  it.each(["urbano.oliva", "urbano_ortega", "equipo_olimpia", "sistema_ana", "soporte_elena", "ayuda_app"])("accepts %j", (name) => {
    expect(usernameProblem(name)).toBeNull();
  });
});

// The instructions say first what a username can have and then what it cannot (Founder, 2026-12-29: the earlier sentence read as if
// dots and underscores were forbidden). These pin that the sentence is true of the rule and the same everywhere it is shown.
describe("the instructions for a username", () => {
  const ES = "Podés usar letras, números, punto (.) y guion bajo (_), de 3 a 30 en total. No se permiten espacios, tildes, ñ, ü ni otros símbolos. El punto no va al inicio, al final ni dos seguidos.";
  const EN = "You can use letters, numbers, dots (.) and underscores (_), 3 to 30 in total. Spaces, accents, ñ and other symbols are not allowed. A dot may not go first, last or twice in a row.";

  it("says nothing the rule does not do", () => {
    for (const name of ["ana", "Ana7", "a.n.a", "ana_maria", "_ana_", "a".repeat(30)]) expect(usernameProblem(name), name).toBeNull();
    for (const name of ["ana maria", "Ana\u0301", "José", "Muñoz", "ana-maria", "ana@mail", ".ana", "ana.", "an..a", "an", "a".repeat(31)]) {
      expect(usernameProblem(name), name).toBe("DISPLAY_NAME_FORMAT");
    }
  });

  it.each([
    ["public/urbanoI18n.js", 2, 2],
    ["public/urbanoAuth.js", 2, 3],
    ["public/profileEditor.js", 3, 3],
    ["public/competitionsI18n.es.js", 1, 1],
    ["public/become-a-host.html", 0, 1],
    ["lib/gaming/nameRules.ts", 0, 1],
  ])("is the same sentence in %s", (file, spanish, english) => {
    const source = readFileSync(join(__dirname, "..", file), "utf8");
    expect([source.split(ES).length - 1, source.split(EN).length - 1]).toEqual([spanish, english]);
    expect(source).not.toMatch(/sin tilde ni ñ, números|without accents or ñ, numbers/);
  });
});

describe("a very long text", () => {
  it("is read only at its start, so it costs next to nothing", () => {
    const started = Date.now();
    expect(hasBlockedWord("ab ".repeat(1_000_000))).toBe(false);
    expect(hasBlockedWord("puta " + "x".repeat(1_000_000))).toBe(true);
    expect(Date.now() - started).toBeLessThan(500);
  });
});

describe("tricks with what is not seen", () => {
  it.each([`${" ".repeat(250)}puta`, `${"\t\n ".repeat(90)}puta`, `a${" ".repeat(300)}puta`, `${"\u200B".repeat(250)}puta`])("finds a word behind a lot of padding (%#)", (name) => {
    expect(hasBlockedWord(name)).toBe(true);
  });

  // U+FEFF is not seen, yet JavaScript counts it as a space.
  it.each(["pu\uFEFF\uFEFFta juan", "juan ver\uFEFF\uFEFFga"])("finds a word that unseen characters run through (%#)", (name) => {
    expect(hasBlockedWord(name)).toBe(true);
  });

  // Taken out when a name is read, yet a screen may draw a gap or a box where they are.
  it.each(["puta\u2800ana", "culo\u3164juan", "puta\uFFA0ana", "puta\u115Fana", "puta\u1160ana", "puta\u180Eana", "puta\uFFFBana",
    "puta\u0001ana", "puta\u001Bana", "puta\u0085ana", `a${"\u2800".repeat(300)}puta`])("finds a word next to a character that may show (%#)", (name) => {
    expect(hasBlockedWord(name)).toBe(true);
  });

  // A font may draw nothing there, so the name is read with no gap as well.
  it("still finds a word that a blank character runs through", () => {
    expect(hasBlockedWord("mier\u1160da\u1160juan")).toBe(true);
  });

  // Turning characters draw a name in another order than it was sent: each of these can show "puta" or "pu ta".
  it.each([
    ["an override", "\u202Eatup"],
    ["a right-to-left embedding", "\u202BAna\u202C"],
    ["a right-to-left isolate", "\u2067Ana\u2069"],
    ["left-to-right isolates between Arabic digits", "\u0660\u2066a\u2069\u2066t\u2069\u2066u\u2069\u2066p\u2069\u0660"],
    ["a first-strong isolate with Hebrew hyphens", "\u2068\u05BEta\u05BEpu\u2069"],
    ["left-to-right embeddings between Hebrew hyphens", "\u05BE\u202Ata\u202C\u05BE\u202Apu\u202C\u05BE"],
    ["left-to-right overrides between right-to-left marks", "\u200F\u202Dta\u202C\u200F\u202Dpu\u202C\u200F"],
    ["isolates between Hebrew presentation forms", "\uFB1D\u2066ta\u2069\uFB1D\u2066pu\u2069\uFB1D"],
    ["isolates between letters of an old script", "\u{10900}\u2066ta\u2069\u{10900}\u2066pu\u2069\u{10900}"],
  ])("refuses a name with %s", (_, name) => {
    expect(hasBlockedWord(name)).toBe(true);
  });

  it.each([
    ["first-strong wrappers", "\u2068Ana\u2069"],
    ["a left-to-right embedding", "\u202AAna\u202C"],
    ["a left-to-right override", "\u202DAna\u202C"],
    ["a left-to-right isolate", "\u2066Ana\u2069"],
    ["a left-to-right mark", "\u200EAna"],
    ["a right-to-left mark", "Sofía\u200F"],
    ["Arabic letters and their mark", "\u0645\u062D\u0645\u062F\u200F"],
    ["Hebrew letters", "\u05DE\u05E9\u05D4"],
    ["much space around it", `${" ".repeat(250)}Ana`],
    // Without the trimming, the number would be read as a letter here: «Naz10» is a name, not «nazi».
    ["a space before a first name and a number", " Naz10"],
    ["a blank character used as a space", "Mari\u2800Contreras"],
  ])("lets through a name with %s", (_, name) => {
    expect(hasBlockedWord(name)).toBe(false);
  });
});

describe("bad words", () => {
  it.each(["puta", "PUTA", "Puta123", "p.u.t.a", "p u t a", "p_u_t_a", "pu.ta", "put0", "puuuuta", "ElPuto", "putas", "cabrones",
    "hijueputa", "hijo de puta", "Hijo_De_Puta", "la gran puta", "mierda", "mier.da", "m1erda", "xxmierdaxx", "pen.dejo", "pendejo99",
    "verga", "verg4", "pija", "culero", "cerote", "coño", "maricon", "mari.con", "hdp", "fuck", "FuckYou", "fu.ck", "sh1t", "asshole", "b1tch", "n1gga", "$lut", "elputo", "laputa", "soyculero", "elmamon",
    // capitals as noise, the longer little words, plural and derived forms, and the other simple disguises
    "PuTa_Juan", "eres.PuTa", "VeRga.Juan", "CaBron.Perez", "MiErDa_Juan", "PeNdEjO_x", "FuCk_YoU", "Equipo MiErDa",
    "lasputas", "lasperras", "lasvergas", "hijoputa", "hijaputa", "hijadeputa", "hijosdeputa", "hijoeputa",
    "mamaverga", "chupaverga", "mamahuevo", "putona", "puton", "culona", "culiado", "jodete", "chingon", "chingatumadre", "cabrones",
    "putaa", "puuta", "vergaa", "culoo", "fuuck", "xxputaxx", "xXputaXx", "pvta", "kulo", "put07", "cul01", "p.u.t.0", "a55",
    "cocksucker", "suckmydick", "bigdick", "dumbass", "retarded", "fck", "fuk", "maricon", "elmaricon",
    // Honduran and English words people really type, insults written as one word, and a letter doubled to get past
    "vergon504", "vergón", "pijudo", "pijazo", "culazo", "culear", "chimar", "mampo", "webon", "wevon", "kabron", "marikon", "hueputa",
    "conchatumadre", "zorrita", "Dick", "bastard", "tits", "boobs", "dildo", "fag", "phuck", "chupamiverga", "chupapija", "comeverga",
    "lameculos", "putomadre", "hijodeperra", "vetealaverga", "soyelputo", "putoelquelolea", "PUTOELQUELOLEA", "pputa", "putta",
    "veerga", "mierrda", "penndejo", "Nazi", "jo to"])("blocks %j", (name) => {
    expect(hasBlockedWord(name)).toBe(true);
  });

  // Ordinary words, surnames and nicknames that hold one of those letters in a row.
  it.each(["computadora", "disputa", "reputacion", "Vergara", "vehiculo", "musculo", "articulo", "calculo", "pijama", "Penelope",
    "Scunthorpe", "Hancock", "Dickens", "Classic", "Cassandra", "Assunta", "Takashita", "Nazario", "Ignazio", "Shiitake",
    "Mari Contreras", "Mari Conde", "Por Nelson", "perro", "zorro", "conejo", "Pura Paja", "pajero", "maje", "Marisol", "Concha",
    "jose.perez", "Muñoz", "Peña", "Carlos_99", "Butterfly", "Raquel", "Pepito", "Jotoro", "La Estación de canje · The Pub",
    "Elena", "Lacoste", "Laura", "Lavergne", "Misael", "Milagro", "Tulio", "Theodore", "Donaldo", "Soledad", "Elmer", "Delmy",
    "Dani Alves", "dani.alves", "Alves FC", "Bruno Gonçalves", "maricontreras", "mariconde", "maricony", "Mariconsuelo", "chingonzalez",
    "Carlos_455", "juan.455", "455", "Sala 455", "Equipo 7374", "ana_7374", "Isaac", "Aaron", "Saavedra", "Cassandra", "Culiacan",
    "Xavi", "Max", "Penelope99", "PorNelson", "Losada", "Lasso",
    "Naz10", "naz_10", "naz 1999", "Jo70", "Mia55", "Dona55", "Thea55", "penn15", "penne", "Penne FC", "therapist", "The Therapists", "Los Agapornis",
    "Titi", "Marika", "Pto Cortes", "xXx_Juan_xXx", "Zorita", "Pennie", "Vanessa", "Allison", "Dennis", "Kelly", "Messi",
    "Cooper", "Carranza", "Pollo"])("allows %j", (name) => {
    expect(hasBlockedWord(name)).toBe(false);
  });
});

describe("the name an account keeps although the filter refuses it", () => {
  const long = `puto ${"a".repeat(36)}`;

  it.each([["ElPuto", "ElPuto"], ["  elputo ", "ElPuto"], ["Jose Puta", "José  Puta"], [long.slice(0, 40), long]])("%j is kept by %j", (sent, own) => {
    expect(isKeptName(sent, own)).toBe(true);
  });

  it.each([["p.u.t.a", "puta"], ["ElPuto2", "ElPuto"], ["", ""], ["   ", "ElPuto"], [undefined, "ElPuto"], ["ElPuto", null],
    ["VergaRa", "Vergara"], ["comPutaDora", "computadora"], ["Vergara", "Vergara"]])("%j is not kept by %j", (sent, own) => {
    expect(isKeptName(sent, own)).toBe(false);
  });
});

describe("creating the account's username (POST /api/gaming/member)", () => {
  const post = (displayName: string) => createMember(new Request("http://local/api/gaming/member", { method: "POST", body: JSON.stringify({ displayName }) }));
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("SUPABASE_URL", "https://synthetic.invalid");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic");
    h.auth.mockResolvedValue({ status: "profile_incomplete", authUserId: "u1" });
    h.create.mockResolvedValue({ gamingMemberId: "m1", displayName: "x" });
  });

  it.each([["Ana Perez", "DISPLAY_NAME_FORMAT"], ["ElPuto", "NAME_NOT_ALLOWED"], ["admin", "NAME_NOT_ALLOWED"]])("refuses %j with %s and saves nothing", async (name, code) => {
    const response = await post(name);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code });
    expect(h.create).not.toHaveBeenCalled();
  });

  it("saves an acceptable name, cleaned of spaces at the ends", async () => {
    expect((await post("  jose.perez ")).status).toBe(201);
    expect(h.create).toHaveBeenCalledWith(expect.anything(), "u1", "  jose.perez ");
  });

  it("does not judge the name again for an account that already has one", async () => {
    h.auth.mockResolvedValue({ status: "authenticated", gamingMember: { gamingMemberId: "m1", authUserId: "u1", displayName: "Ana Perez" } });
    expect((await post("Ana Perez")).status).toBe(201);
    expect(h.create).toHaveBeenCalledTimes(1);
  });
});

describe("renaming (PATCH /api/gaming/member/profile)", () => {
  const input = { displayName: "jose.perez", phone: null, sex: null, birthDate: null, favoriteTeams: [], favoriteFood: null, musicGenres: [], gameCategories: [], favoriteGames: null, revision: 0 };
  const patch = (displayName: string) => saveProfile(new Request("http://local/api/gaming/member/profile", { method: "PATCH", headers: { Authorization: "Bearer synthetic", "X-Profile-Schema": "2" }, body: JSON.stringify({ ...input, displayName }) }));
  const calls = () => h.rpc.mock.calls.map(([name]) => name);
  let stored = "José Pérez";
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("SUPABASE_URL", "https://synthetic.invalid");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic");
    h.getUser.mockResolvedValue({ data: { user: { id: "own", is_anonymous: false } }, error: null });
    stored = "José Pérez";
    h.rpc.mockImplementation(async (name: string) => ({ data: [{ display_name: name.startsWith("get_") ? stored : "saved", revision: 0 }], error: null }));
  });

  it("saves an account that keeps the name it already has, whatever it looks like", async () => {
    expect((await patch("José Pérez")).status).toBe(200);
    expect(calls()).toEqual(["get_gaming_member_profile_preferences_v2", "update_gaming_member_profile_preferences_v2"]);
  });

  it("treats a stored name with doubled spaces as the same name", async () => {
    stored = "José  Pérez";
    expect((await patch("José Pérez")).status).toBe(200);
  });

  it.each([["Jose Perez", "DISPLAY_NAME_FORMAT"], ["jose.pérez", "DISPLAY_NAME_FORMAT"], ["elputo", "NAME_NOT_ALLOWED"]])("refuses the change to %j with %s and saves nothing", async (name, code) => {
    const response = await patch(name);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code });
    expect(calls()).not.toContain("update_gaming_member_profile_preferences_v2");
  });

  it("tells a tab that is behind to reload, instead of judging the old name it still holds", async () => {
    h.rpc.mockImplementation(async () => ({ data: [{ display_name: "jose.perez", revision: 3 }], error: null }));
    const response = await patch("José Pérez");
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBeUndefined();
    expect(calls()).toEqual(["get_gaming_member_profile_preferences_v2"]);
  });

  it("does not read the stored name when the one sent is acceptable", async () => {
    expect((await patch("jose.perez")).status).toBe(200);
    expect(calls()).toEqual(["update_gaming_member_profile_preferences_v2"]);
  });

  it("saves nothing when the stored name cannot be read", async () => {
    h.rpc.mockResolvedValue({ data: null, error: { code: "57014" } });
    expect((await patch("Jose Perez")).status).toBe(503);
    expect(h.rpc).toHaveBeenCalledTimes(1);
  });
});

describe("the account's own name (a Poker seat that is coming back)", () => {
  it("is the name the account has, read the way every name is: capitals, accents and extra spaces make no other one", () => {
    expect(isOwnName("Hilton Toro", "Hilton Toro")).toBe(true);
    expect(isOwnName("hilton   TORO", "Hilton Toro")).toBe(true);
    expect(isOwnName("José", "Jose")).toBe(true);
    expect(isOwnName("x".repeat(40), "x".repeat(80))).toBe(true); // the Sala fills in at most 40 characters
  });

  it("is never another name, and never anything but two real names", () => {
    expect(isOwnName("Hilton Tor", "Hilton Toro")).toBe(false);
    expect(isOwnName("Hilton Toro 2", "Hilton Toro")).toBe(false);
    expect(isOwnName("Peña", "Pena")).toBe(false); // ñ is a letter of its own
    for (const bad of [undefined, null, 5, {}, "", "   "]) expect(isOwnName(bad, "Hilton Toro")).toBe(false);
    for (const bad of [undefined, null]) expect(isOwnName("Hilton Toro", bad)).toBe(false);
    expect(isOwnName("", "")).toBe(false);
  });
});

describe("a permanent team's name", () => {
  it("is refused with a bad word, disguised or not, or when it is made of URBANO's own words", () => {
    for (const name of ["Los Pendejos", "P u t a FC", "URBANO Oficial", "Admin", "Team Urbano"]) expect(isTeamNameRefused(name), name).toBe(true);
  });

  it("is otherwise written freely", () => {
    for (const name of ["Los Tigres", "Peñarol San Pedro", "Atlético Urbano FC", "Vergara United"]) expect(isTeamNameRefused(name), name).toBe(false);
  });
});
