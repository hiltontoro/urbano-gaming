/* URBANO club crests — the ONE place that knows which crest file belongs to which club and where each file came from.
 *
 * Every page that shows a team asks this module (UrbanoClubCrests.element(teamName)); no page names a crest file itself. To REPLACE a
 * crest, change `src` here (and the file under /assets/clubs). To REMOVE them all, set ENABLED to false, or delete this script and its
 * <script> tags: every page keeps working, because the team's NAME is always written in text next to where the crest would be and is the
 * accessible name; a crest is only ever an addition to it, never the way a team is identified.
 *
 * What these files are: the clubs' marks. FC Barcelona's was copied from the club's own web site and Real Madrid's from a third-party image
 * site; the other eight come from UEFA (img.uefa.com) and Concacaf (media-sdp.concacaf.com) image servers. Provenance, hashes and the terms that
 * apply are in each entry below. Club crests are trademarks of their clubs. They are shown here only to identify the teams. Nothing in URBANO implies
 * a licence from, or any sponsorship, partnership or affiliation with, any club, league or competition.
 *
 * Full cartelera coverage was requested on 2026-12-16; later entries record ESPN and club/encyclopedia sources individually.
 * The thirty NBA team logos were added at Founder request on 2026-12-28, from ESPN, resized to 160 px. Same terms: trademarks of the
 * teams, no licence on record.
 * Marathón was added at Founder request on 2026-12-16 from the Liga Nacional club page.
 * Only crests: no photograph of a player, no kit, no other club asset is used anywhere.
 *
 * STATUS OF EACH CREST (USE, NOT LICENCE — no status below means that a licence exists: no licence is on record for any of the ten).
 *   (no status)         already in use in production, the base of this prototype (FC Barcelona, Real Madrid). Not formally cleared either (see their notes).
 *   "founder-directed"  drawn because the Founder decided on 2026-10-29 that the crests of ALL TEN teams must be kept in the design of Home. The
 *                       decision is visual: it does not establish a licence, and the provenance below is kept so that each file can be replaced
 *                       or removed. Until the publication of that design is approved, these files exist only in the prototype.
 *   "preview-only"      NOT drawn unless the page that is drawing a preview sets window.URBANO_CRESTS_PREVIEW = true before this script runs; no
 *                       shipped page sets it, so in production the team is shown by its name alone. Nothing uses it today: it is the way to hold
 *                       back a crest again (change its status to "preview-only" and it disappears from every page at once).
 * To take back the eight "founder-directed" crests, set their status to "preview-only" (or ENABLED to false for all of them): the teams are then
 * named in text, which is always the accessible name.
 */
(function (w) {
  "use strict";

  var ENABLED = true;

  /* names: the exact (normalised) team names this crest belongs to. A name that merely contains a club's word (for example a test fixture
     called "Barcelona 4f2a9c") is NOT that club. */
  var CRESTS = [
    {
      key: "afc-bournemouth",
      status: "founder-directed",
      names: [
        "afc bournemouth"
      ],
      src: "/assets/clubs/afc-bournemouth.png",
      provenance: {
        club: "AFC Bournemouth",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/349.png",
        page: "https://www.espn.com/soccer/club/_/id/349/afc-bournemouth",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "0383002b303b31fd4672b7823672c472660be4f2175d84ac480a26e1a06e61bb",
        fileSha256: "ef9f309aede6539ce7b76e2c86349fc5db12a4528d983912ad7dff5e1e8e98f0",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "ararat-armenia",
      status: "founder-directed",
      names: [
        "ararat armenia"
      ],
      src: "/assets/clubs/ararat-armenia.png",
      provenance: {
        club: "Ararat-Armenia",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/20024.png",
        page: "https://www.espn.com/soccer/club/_/id/20024/ararat-armenia",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "c685db9a8d743becce59cde0c0e35dcebfa37fa3d1b3ccad02f06e550f965b57",
        fileSha256: "1e1d7ee469c589f7a204cd7b3ccd555bc687a33160bc830de0133fc80e91bd2c",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "arosa-sc",
      status: "founder-directed",
      names: [
        "arosa sc",
        "arosa"
      ],
      src: "/assets/clubs/arosa-sc.png",
      provenance: {
        club: "Arosa SC",
        from: "https://arosasc.net/views/layouts/plantilla/img/icon-180x180.png",
        page: "https://arosasc.net/",
        what: "Unmodified club crest as served by Arosa SC website; licence NOT established; drawn by decision of the Founder (2026-12-16)",
        sourceSha256: "3b9ef60b98453f341d57b67d34099641a2eedc15288bf23c7d820f9440850fb6",
        fileSha256: "3b9ef60b98453f341d57b67d34099641a2eedc15288bf23c7d820f9440850fb6",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "aston-villa",
      status: "founder-directed",
      names: [
        "aston villa"
      ],
      src: "/assets/clubs/aston-villa.png",
      provenance: {
        club: "Aston Villa",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/362.png",
        page: "https://www.espn.com/soccer/club/_/id/362/aston-villa",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "aad2e636ade60b485855deacfe74f831c8dcae46de72079c7f521b06c1b5865b",
        fileSha256: "e80b0b00b56a9d93ce81bbf5425f41e7248ec4714c27a410a6cd766cb563cbab",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "atalanta",
      status: "founder-directed",
      names: [
        "atalanta"
      ],
      src: "/assets/clubs/atalanta.png",
      provenance: {
        club: "Atalanta",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/105.png",
        page: "https://www.espn.com/soccer/club/_/id/105/atalanta",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "d3626b9d4f0fd313cc101ab5013c4d872713786d1ece24361329059ea37134f6",
        fileSha256: "e30526db7f3d5b96fce905253a60d10aacc5eda694ffb0050b2030aeb2db26b6",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "bodo-glimt",
      status: "founder-directed",
      names: [
        "bod glimt",
        "bodo glimt"
      ],
      src: "/assets/clubs/bodo-glimt.png",
      provenance: {
        club: "Bodø/Glimt",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/2980.png",
        page: "https://www.espn.com/soccer/club/_/id/2980/bodoglimt",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "0f1cbbe6cdcb0c3b670c806bc7e1b9f72f4ee00e0e89f9c4ce802600a6d4e6ae",
        fileSha256: "0bf9ca7733b79dc83e189b06e254deca85e74c6a2d274b4b137f2e8bb53cfb28",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "bologna",
      status: "founder-directed",
      names: [
        "bologna"
      ],
      src: "/assets/clubs/bologna.png",
      provenance: {
        club: "Bologna",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/107.png",
        page: "https://www.espn.com/soccer/club/_/id/107/bologna",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "b7e9f6c4b3bec908c40315995fcf54dcc2d61997dd1daa2cc1263259f3aa231e",
        fileSha256: "435d02c7f2dcde11aede35c5b8d25dcdb7380314d5f86f738a886686eb4c2c7a",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "bradford-city",
      status: "founder-directed",
      names: [
        "bradford city"
      ],
      src: "/assets/clubs/bradford-city.png",
      provenance: {
        club: "Bradford City",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/387.png",
        page: "https://www.espn.com/soccer/club/_/id/387/bradford-city",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "977d279d78255b2a669671c2eb62194370f934c3dc01c50d930a1d48a15e35e8",
        fileSha256: "68acfe5b5e03413cfca93ea2b0dc51b5337c91f170e23e05956cf050089b1c22",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "brentford",
      status: "founder-directed",
      names: [
        "brentford"
      ],
      src: "/assets/clubs/brentford.png",
      provenance: {
        club: "Brentford",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/337.png",
        page: "https://www.espn.com/soccer/club/_/id/337/brentford",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "7104e162e0e5158336ac94dd895435c66f9c4cbf1a66719b6d1948eb11c2fbb3",
        fileSha256: "e109d1430d6b81a49c0c28580bac4bd521c2c27410daa1ea13a61da382c33408",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "brighton-hove-albion",
      status: "founder-directed",
      names: [
        "brighton hove albion"
      ],
      src: "/assets/clubs/brighton-hove-albion.png",
      provenance: {
        club: "Brighton & Hove Albion",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/331.png",
        page: "https://www.espn.com/soccer/club/_/id/331/brighton-hove-albion",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "b1a7041908644caca2c328a329aa8494d6c531cc32f4b11b7fceba43bc93e484",
        fileSha256: "974ea758f2983c3b546db4ff5d7ffa650a27675c45b6fdbdc8d9f1c5be7cb433",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "ca-osasuna",
      status: "founder-directed",
      names: [
        "ca osasuna",
        "osasuna"
      ],
      src: "/assets/clubs/ca-osasuna.png",
      provenance: {
        club: "CA Osasuna",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/97.png",
        page: "https://www.espn.com/soccer/club/_/id/97/osasuna",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "e1d53ac19501c51bad348bce766cfa42d4f0660ca7d14ae972ca9cc0bff4de6c",
        fileSha256: "469a26d7aff8363d4bc62af8b96e62d3060de33c752ed4ec924bb3bb118ba75d",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "cagliari",
      status: "founder-directed",
      names: [
        "cagliari"
      ],
      src: "/assets/clubs/cagliari.png",
      provenance: {
        club: "Cagliari",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/2925.png",
        page: "https://www.espn.com/soccer/club/_/id/2925/cagliari",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "29153286c972211ea64319d226a169774cd9f6f24692dbb6ee59015855a3accc",
        fileSha256: "cfd50d4eb2754dca3ba5cd004e523f184b10759a3d1c4e42182ec0a47b965793",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "celta-de-vigo",
      status: "founder-directed",
      names: [
        "celta de vigo",
        "celta vigo"
      ],
      src: "/assets/clubs/celta-de-vigo.png",
      provenance: {
        club: "Celta de Vigo",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/85.png",
        page: "https://www.espn.com/soccer/club/_/id/85/celta-vigo",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "3b539c13d57dd1e21c1c2c7f7347e5b3433cb03ed966eceec381ff4c1ff1e434",
        fileSha256: "a487870d91e9d465b6417a4a669a690cd9eec9601aae150861de1ee52777a763",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "como",
      status: "founder-directed",
      names: [
        "como"
      ],
      src: "/assets/clubs/como.png",
      provenance: {
        club: "Como",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/2572.png",
        page: "https://www.espn.com/soccer/club/_/id/2572/como",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "5dd64170e48010d6a4089175e4391a86e86d6479eb188e86d3442cf0ef14b08f",
        fileSha256: "d453982167132c189f0949f36e24d553c82602b70502715b2387755cd5f9c34d",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "coventry-city",
      status: "founder-directed",
      names: [
        "coventry city"
      ],
      src: "/assets/clubs/coventry-city.png",
      provenance: {
        club: "Coventry City",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/388.png",
        page: "https://www.espn.com/soccer/club/_/id/388/coventry-city",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "6959102823b1b8e3bad688a23bc24efed5cc02c606ff65a66a10c6ec15aa9b57",
        fileSha256: "29d5e77eeaaa9444efd772b2f7fbccc2715632abee0d037f7c2d8259f8a9daaf",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "crystal-palace",
      status: "founder-directed",
      names: [
        "crystal palace"
      ],
      src: "/assets/clubs/crystal-palace.png",
      provenance: {
        club: "Crystal Palace",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/384.png",
        page: "https://www.espn.com/soccer/club/_/id/384/crystal-palace",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "bc829f12cbd54aa1116888d68fda2cfe8bf4c16adea80033af748ca54a153920",
        fileSha256: "006613315d33c6610573b7ecd25e6ea077720bf976802f09c0ddc5c0322870fe",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "deportivo-alaves",
      status: "founder-directed",
      names: [
        "deportivo alaves",
        "alaves"
      ],
      src: "/assets/clubs/deportivo-alaves.png",
      provenance: {
        club: "Deportivo Alavés",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/96.png",
        page: "https://www.espn.com/soccer/club/_/id/96/alaves",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "0aff431593b58fbf7b7bb5da90be267dbe211e4e68db1f5a1a11e262685db1e7",
        fileSha256: "da3ec74aac09edfe840c870acd5bbe84b26d33d70f6aa97b806c2f9263f38b6a",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "elche-cf",
      status: "founder-directed",
      names: [
        "elche cf",
        "elche"
      ],
      src: "/assets/clubs/elche-cf.png",
      provenance: {
        club: "Elche CF",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/3751.png",
        page: "https://www.espn.com/soccer/club/_/id/3751/elche",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "2712d99239ae99768630326e29998ed57da381cc4e2c4acb25cde8d1d7299f8a",
        fileSha256: "d0eaa70742bcab4830a4345c6ee79479152c4327e3ebc417d80263a657b243c4",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "everton",
      status: "founder-directed",
      names: [
        "everton"
      ],
      src: "/assets/clubs/everton.png",
      provenance: {
        club: "Everton",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/368.png",
        page: "https://www.espn.com/soccer/club/_/id/368/everton",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "eaedbe5e3b18ddef08c09d07fdca62bcac65165b7bb9af4780acce36841aee20",
        fileSha256: "c6ab0b3c03f575f0ccc5d1ad75a018f5e9b76472a4d7bebee5f41c07289b88a6",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "exeter-city",
      status: "founder-directed",
      names: [
        "exeter city"
      ],
      src: "/assets/clubs/exeter-city.png",
      provenance: {
        club: "Exeter City",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/324.png",
        page: "https://www.espn.com/soccer/club/_/id/324/exeter-city",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "0831691cdfe0b56b15a729434a7fd04fc11dd26f7df9b4442aee6bb4d81b05e0",
        fileSha256: "66c481651bc3924f77580370bbcc087531ce9e63556e5ab47d66db8f4328b757",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "fenerbahce",
      status: "founder-directed",
      names: [
        "fenerbahce"
      ],
      src: "/assets/clubs/fenerbahce.png",
      provenance: {
        club: "Fenerbahçe",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/436.png",
        page: "https://www.espn.com/soccer/club/_/id/436/fenerbahce",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "a623d5d01f6edb1319536be793617ac6d7d4a9a2aa37acf3f3428afb9e6d5fa4",
        fileSha256: "1a55f3729e34baf11376b367af08df1a204c855e6eb357e4d4ed44efd4c44b48",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "ferencvaros",
      status: "founder-directed",
      names: [
        "ferencvaros"
      ],
      src: "/assets/clubs/ferencvaros.png",
      provenance: {
        club: "Ferencváros",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/622.png",
        page: "https://www.espn.com/soccer/club/_/id/622/ferencvaros",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "9fd25e65620012226183737ee8470b2a53c1d5d5abf4249eecb6d1d51dce235e",
        fileSha256: "37263fdb1b306ddd4b70b5c11586c7ffd75a2865a98dd30e409d17f7e1fe3b21",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "fiorentina",
      status: "founder-directed",
      names: [
        "fiorentina"
      ],
      src: "/assets/clubs/fiorentina.png",
      provenance: {
        club: "Fiorentina",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/109.png",
        page: "https://www.espn.com/soccer/club/_/id/109/fiorentina",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "df0a545d8a7a51b6a8f7377c9fee771aea608ca0a98cad5fda114c2043a36b85",
        fileSha256: "fe469ff6e33d07d50c3b9b314482b8cc02906d72c680dc30e0cd9f2ffc20a4c0",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "frosinone",
      status: "founder-directed",
      names: [
        "frosinone"
      ],
      src: "/assets/clubs/frosinone.png",
      provenance: {
        club: "Frosinone",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/4057.png",
        page: "https://www.espn.com/soccer/club/_/id/4057/frosinone",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "2db80a1a58ec56eca422f861b1be12d1c6fc3f89da4a987f20aef6c048aeb669",
        fileSha256: "be8bac95abd26c8b867995171a899050ac9b0a2b7ba3b476ae867766dd43b9fb",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "fulham",
      status: "founder-directed",
      names: [
        "fulham"
      ],
      src: "/assets/clubs/fulham.png",
      provenance: {
        club: "Fulham",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/370.png",
        page: "https://www.espn.com/soccer/club/_/id/370/fulham",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "b9148eac6e2150c0498eca2924e755ae710d04d3fce66993050cf45942ca4a19",
        fileSha256: "8d43c1e42b88f9947e601e7a5d3f64e40cee4c50fdc023095e6257cd11522765",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "genoa",
      status: "founder-directed",
      names: [
        "genoa"
      ],
      src: "/assets/clubs/genoa.png",
      provenance: {
        club: "Genoa",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/3263.png",
        page: "https://www.espn.com/soccer/club/_/id/3263/genoa",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "a696eac5d0cb3de16effd38280997078876fd5a563b767838f88b983e70bcc27",
        fileSha256: "877e4095960ff8b64af3641642bb0ed7943e14bf5199a40cc42ed407b419ba36",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "getafe-cf",
      status: "founder-directed",
      names: [
        "getafe cf",
        "getafe"
      ],
      src: "/assets/clubs/getafe-cf.png",
      provenance: {
        club: "Getafe CF",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/2922.png",
        page: "https://www.espn.com/soccer/club/_/id/2922/getafe",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "24aa11bf23482930aa446cc8a60961dc2fa1a8efb21c89f51b0b866c6bd68ff8",
        fileSha256: "83ae5b9e5ad01127a6d02e5176236a081832788a6632ed0882aa98f21c244740",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "hull-city",
      status: "founder-directed",
      names: [
        "hull city"
      ],
      src: "/assets/clubs/hull-city.png",
      provenance: {
        club: "Hull City",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/306.png",
        page: "https://www.espn.com/soccer/club/_/id/306/hull-city",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "8147c0d4c418e56f133dcc79e38120cd742aab84e7ce72fa3c873f872100ab65",
        fileSha256: "a7b85fb9b6f8b044c5106393d0161ee99872908064f9aac91e9cc96c3dd9ecd6",
        retrievedAtUtc: "2026-12-17T02:29:40Z"
      }
    },
    {
      key: "ipswich-town",
      status: "founder-directed",
      names: [
        "ipswich town"
      ],
      src: "/assets/clubs/ipswich-town.png",
      provenance: {
        club: "Ipswich Town",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/373.png",
        page: "https://www.espn.com/soccer/club/_/id/373/ipswich-town",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "e253aeaf39ff7c9d19f91ce78464de947b275fdbea4bf595e602d42367cea1b7",
        fileSha256: "ac534881443a59e71ce8d590569befa3972d0907dad3ac69bcaacaaad4af9ef0",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "lask",
      status: "founder-directed",
      names: [
        "lask",
        "lask linz"
      ],
      src: "/assets/clubs/lask.png",
      provenance: {
        club: "LASK",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/4411.png",
        page: "https://www.espn.com/soccer/club/_/id/4411/lask-linz",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "c828f6585ea31fbe024a7e9e6038b77fec71e9280e02749fd62eb841a18517c0",
        fileSha256: "334dde6eab6ae4ba81caab17143c3283f6136fbaf2e88475dba36b15d23a620b",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "lazio",
      status: "founder-directed",
      names: [
        "lazio"
      ],
      src: "/assets/clubs/lazio.png",
      provenance: {
        club: "Lazio",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/112.png",
        page: "https://www.espn.com/soccer/club/_/id/112/lazio",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "774df8a00d798e0647dd8198ab0bdc27fda7daf3ca5ffbea0870f2b653d3cfe1",
        fileSha256: "c09c94e6faa8d7c204df81fb48ccda2006cf8f7834ba41715d3dc43c8fb1ce68",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "lecce",
      status: "founder-directed",
      names: [
        "lecce"
      ],
      src: "/assets/clubs/lecce.png",
      provenance: {
        club: "Lecce",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/113.png",
        page: "https://www.espn.com/soccer/club/_/id/113/lecce",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "17e9596761336c277f9f78253ae7b0ac2cdc324715a61ed53d12650b123bf8a6",
        fileSha256: "05d88836d9773a0550183e2d1b9d2b62936fef0b2b28bcd1f8c3000e93eb8463",
        retrievedAtUtc: "2026-12-17T02:29:39Z"
      }
    },
    {
      key: "leeds-united",
      status: "founder-directed",
      names: [
        "leeds united"
      ],
      src: "/assets/clubs/leeds-united.png",
      provenance: {
        club: "Leeds United",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/357.png",
        page: "https://www.espn.com/soccer/club/_/id/357/leeds-united",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "69d5d4251e740fc8d525c3c967e817575b0ac2e2af7be03f23e40d494c383790",
        fileSha256: "4b775c99d3be183c7e266af974aa0e704ea8c914eda9a250b864da7bc30f1190",
        retrievedAtUtc: "2026-12-17T02:29:40Z"
      }
    },
    {
      key: "lens",
      status: "founder-directed",
      names: [
        "lens"
      ],
      src: "/assets/clubs/lens.png",
      provenance: {
        club: "Lens",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/175.png",
        page: "https://www.espn.com/soccer/club/_/id/175/lens",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "4f4ba6f0e63826c16f62a4753e0874e54cc30077c62b8c19790cd4f4d01e0e20",
        fileSha256: "ca3e9424d989cdb6feae40b44037c0d7036e62e642e5d11869b1da0003bb4e7d",
        retrievedAtUtc: "2026-12-17T02:29:40Z"
      }
    },
    {
      key: "levante-ud",
      status: "founder-directed",
      names: [
        "levante ud",
        "levante"
      ],
      src: "/assets/clubs/levante-ud.png",
      provenance: {
        club: "Levante UD",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/1538.png",
        page: "https://www.espn.com/soccer/club/_/id/1538/levante",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "2e50213517306c537d11929055c7bd01eb8d809854a63f78e0a29a0d09ae8de8",
        fileSha256: "a1686b8f4ae909cf9b4330e61824e513f97d82ff85a5ee8a3a1b72cd2189fa3a",
        retrievedAtUtc: "2026-12-17T02:29:40Z"
      }
    },
    {
      key: "levski-sofia",
      status: "founder-directed",
      names: [
        "levski sofia"
      ],
      src: "/assets/clubs/levski-sofia.png",
      provenance: {
        club: "Levski Sofia",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/490.png",
        page: "https://www.espn.com/soccer/club/_/id/490/levski-sofia",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "7b844e2b7d69b8fcc4adb1238c9b81121d53ca28edb5d887ce907a8dd051cadc",
        fileSha256: "663c4c20b56c9f1086079454c70d11b5c7d00e91014f80ca192ca4c5a860f144",
        retrievedAtUtc: "2026-12-17T02:29:40Z"
      }
    },
    {
      key: "monza",
      status: "founder-directed",
      names: [
        "monza"
      ],
      src: "/assets/clubs/monza.png",
      provenance: {
        club: "Monza",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/4007.png",
        page: "https://www.espn.com/soccer/club/_/id/4007/monza",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "f7cf3e763787e4a3ca8d5d0dda906ec72f37adcfe2c28b23a5f751425b20ff00",
        fileSha256: "45c045ecb8a1d7e656d173fb819aa1cb50f3e13e42413edccb1c2117f75b0b81",
        retrievedAtUtc: "2026-12-17T02:29:40Z"
      }
    },
    {
      key: "malaga-cf",
      status: "founder-directed",
      names: [
        "malaga cf",
        "malaga"
      ],
      src: "/assets/clubs/malaga-cf.png",
      provenance: {
        club: "Málaga CF",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/99.png",
        page: "https://www.espn.com/soccer/club/_/id/99/malaga",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "70c57c651fd431e97019c1c65234ce15e28a52a25abf9d11516eede56bb450a4",
        fileSha256: "c71f60a51fe2f1ff48b69a205321045bbd08898f442bc2e22065013a3049032f",
        retrievedAtUtc: "2026-12-17T02:29:40Z"
      }
    },
    {
      key: "newcastle-united",
      status: "founder-directed",
      names: [
        "newcastle united"
      ],
      src: "/assets/clubs/newcastle-united.png",
      provenance: {
        club: "Newcastle United",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/361.png",
        page: "https://www.espn.com/soccer/club/_/id/361/newcastle-united",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "5e926d9f8c18b1b20e2e86a830ad56d4a9094673f172c0f8fabf617917e1910d",
        fileSha256: "41ff78caca80dc63cb811f01f01eb4a474eea689586d1ffc6423ceacdbf2acf0",
        retrievedAtUtc: "2026-12-17T02:29:40Z"
      }
    },
    {
      key: "nottingham-forest",
      status: "founder-directed",
      names: [
        "nottingham forest"
      ],
      src: "/assets/clubs/nottingham-forest.png",
      provenance: {
        club: "Nottingham Forest",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/393.png",
        page: "https://www.espn.com/soccer/club/_/id/393/nottingham-forest",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "766868d667069609a8904ba1ec6a66f09fccfe9fbad21300791bf778dd9ddaae",
        fileSha256: "8a364d3fed5027db795b6ec8f8897c48d4101282391c54eb79567f6f72d61007",
        retrievedAtUtc: "2026-12-17T02:29:40Z"
      }
    },
    {
      key: "parma",
      status: "founder-directed",
      names: [
        "parma"
      ],
      src: "/assets/clubs/parma.png",
      provenance: {
        club: "Parma",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/115.png",
        page: "https://www.espn.com/soccer/club/_/id/115/parma",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "844f97f605c596103b56b9734b5c932b2f1598b82bd2023e1d50e721a34cb744",
        fileSha256: "e79053a2d1cac5be5e4934ec88247cc83d2dab1e96e0ab9aa8ae5e6521f5d545",
        retrievedAtUtc: "2026-12-17T02:29:40Z"
      }
    },
    {
      key: "rc-deportivo",
      status: "founder-directed",
      names: [
        "rc deportivo",
        "deportivo"
      ],
      src: "/assets/clubs/rc-deportivo.png",
      provenance: {
        club: "RC Deportivo",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/90.png",
        page: "https://www.espn.com/soccer/club/_/id/90/deportivo",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "5f4255c6a0e0773c29fe1291390bb4ed4548f67e5f3fa249340d87af49967ccb",
        fileSha256: "8ee36b8a2eca02b6eee4abc81ecfe8618fe9e66686c4d8e425155928cec8fdf4",
        retrievedAtUtc: "2026-12-17T02:29:40Z"
      }
    },
    {
      key: "rcd-espanyol",
      status: "founder-directed",
      names: [
        "rcd espanyol",
        "espanyol"
      ],
      src: "/assets/clubs/rcd-espanyol.png",
      provenance: {
        club: "RCD Espanyol",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/88.png",
        page: "https://www.espn.com/soccer/club/_/id/88/espanyol",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "1b176c3f83401de41dc550160132b4cc777f9b5d74e68b52cd23e487277f5349",
        fileSha256: "dfa991695af96ff63dcb6415ff3be8dfe531d7e673d9b3524c8f1c405e5e0e86",
        retrievedAtUtc: "2026-12-17T02:29:40Z"
      }
    },
    {
      key: "racing-de-santander",
      status: "founder-directed",
      names: [
        "racing de santander",
        "racing santander"
      ],
      src: "/assets/clubs/racing-de-santander.png",
      provenance: {
        club: "Racing de Santander",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/87.png",
        page: "https://www.espn.com/soccer/club/_/id/87/racing-santander",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "52370c21a13a57593801b63c3aa23e826b2b3a397130a270479b2b5ca52b83cb",
        fileSha256: "77062f5f70c11206bcca45cc890c5f7c4788d1db8c0fe2f110eaa0cfab00f3ba",
        retrievedAtUtc: "2026-12-17T02:29:40Z"
      }
    },
    {
      key: "rayo-vallecano",
      status: "founder-directed",
      names: [
        "rayo vallecano"
      ],
      src: "/assets/clubs/rayo-vallecano.png",
      provenance: {
        club: "Rayo Vallecano",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/101.png",
        page: "https://www.espn.com/soccer/club/_/id/101/rayo-vallecano",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "66aee2a6712de83310002c53c7b361a816b0d325f3944bbf3b9d728d6ed04251",
        fileSha256: "0f769a50e7690b0f6fbc32a9cc24a46adf82c51a812fbb8d1a4c5dcf3230ea25",
        retrievedAtUtc: "2026-12-17T02:29:40Z"
      }
    },
    {
      key: "real-betis",
      status: "founder-directed",
      names: [
        "real betis"
      ],
      src: "/assets/clubs/real-betis.png",
      provenance: {
        club: "Real Betis",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/244.png",
        page: "https://www.espn.com/soccer/club/_/id/244/real-betis",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "8a2e9a3db45280f3aa8be1737e140333493828c94c98283a5bcad458529369a6",
        fileSha256: "f4db50f853d8aaabe07b95b2ee9d03a873929d47663a16cc8b06b378cbdc028e",
        retrievedAtUtc: "2026-12-17T02:29:40Z"
      }
    },
    {
      key: "real-sociedad",
      status: "founder-directed",
      names: [
        "real sociedad"
      ],
      src: "/assets/clubs/real-sociedad.png",
      provenance: {
        club: "Real Sociedad",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/89.png",
        page: "https://www.espn.com/soccer/club/_/id/89/real-sociedad",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "87b985ea790b3155b84fd5f09fdbc38b0da7853c4c61942eeaadbe2aa1db2d9c",
        fileSha256: "3402df216f5ba40dfec21a1c03bf8cf230c41d163bb8c7856f71a97accb8dd62",
        retrievedAtUtc: "2026-12-17T02:29:40Z"
      }
    },
    {
      key: "real-zaragoza",
      status: "founder-directed",
      names: [
        "real zaragoza"
      ],
      src: "/assets/clubs/real-zaragoza.png",
      provenance: {
        club: "Real Zaragoza",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/91.png",
        page: "https://www.espn.com/soccer/club/_/id/91/real-zaragoza",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "ce0eaefd13d0240a09fda14ef7d9322ac69a7d53701fb8db546379e2bb5e100f",
        fileSha256: "8d6af1a435a90e18614f2aaae028217f3de4a9292e6290cad44f770f470ca609",
        retrievedAtUtc: "2026-12-17T02:29:40Z"
      }
    },
    {
      key: "real-avila-cf",
      status: "founder-directed",
      names: [
        "real avila cf",
        "real avila"
      ],
      src: "/assets/clubs/real-avila-cf.png",
      provenance: {
        club: "Real Ávila CF",
        from: "https://thumb.wikimedia.org/wikipedia/en/thumb/3/3a/Real_%C3%81vila_CF_logo.svg/250px-Real_%C3%81vila_CF_logo.svg.png?utm_source=en.wikipedia.org&utm_campaign=parser&utm_content=thumbnail",
        page: "https://en.wikipedia.org/wiki/Real_%C3%81vila_CF",
        what: "Club crest as served by Wikimedia; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "a0249ad0f1b0320df908010a5a668ece104c7d65965293cd3c454f3416320965",
        fileSha256: "b40cbdeb738db10b9c75a27a432fe30200af03d0288b5fc2c2173b95f534130a",
        retrievedAtUtc: "2026-12-17T02:29:41Z"
      }
    },
    {
      key: "sabah",
      status: "founder-directed",
      names: [
        "sabah",
        "sabah fk"
      ],
      src: "/assets/clubs/sabah.png",
      provenance: {
        club: "Sabah",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/21922.png",
        page: "https://www.espn.com/soccer/club/_/id/21922/sabah-fk",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "da8be4bf65f591463dd892aaf3e6761925a77b4f33b90010c20636e47b98b9c4",
        fileSha256: "5ca89167edd9157770530a2347142a6c1d71fa1c27396d9d1a54bb3a0489f630",
        retrievedAtUtc: "2026-12-17T02:29:41Z"
      }
    },
    {
      key: "sassuolo",
      status: "founder-directed",
      names: [
        "sassuolo"
      ],
      src: "/assets/clubs/sassuolo.png",
      provenance: {
        club: "Sassuolo",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/3997.png",
        page: "https://www.espn.com/soccer/club/_/id/3997/sassuolo",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "8b941afda4d138ffcc751c3cac8ac568c82430b7a880968dda0dc92b02428121",
        fileSha256: "bc7074a2e9842d3a2f1e86cff98462afaf7bf6ecf5ddb0f31514f6e6ea2e7df4",
        retrievedAtUtc: "2026-12-17T02:29:40Z"
      }
    },
    {
      key: "shakhtar-donetsk",
      status: "founder-directed",
      names: [
        "shakhtar donetsk"
      ],
      src: "/assets/clubs/shakhtar-donetsk.png",
      provenance: {
        club: "Shakhtar Donetsk",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/493.png",
        page: "https://www.espn.com/soccer/club/_/id/493/shakhtar-donetsk",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "9107eb55861559eee0b065d7727bb3b712ee182122c6f1924845229190ed1949",
        fileSha256: "3b5d40f8b2d6ef8ebe71a101143a55aed007568d03268e50690258dffae62b01",
        retrievedAtUtc: "2026-12-17T02:29:41Z"
      }
    },
    {
      key: "slovan-bratislava",
      status: "founder-directed",
      names: [
        "slovan bratislava"
      ],
      src: "/assets/clubs/slovan-bratislava.png",
      provenance: {
        club: "Slovan Bratislava",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/521.png",
        page: "https://www.espn.com/soccer/club/_/id/521/slovan-bratislava",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "7f56b2dc3d801914d94bbe30bf310a31e7fdae76505714fc0b386f8e24c2db2d",
        fileSha256: "e2801fb847c7e4ebb7324d02c81cd184c90c6ef690df4fa5f5680b3c2879174f",
        retrievedAtUtc: "2026-12-17T02:29:40Z"
      }
    },
    {
      key: "sporting-cp",
      status: "founder-directed",
      names: [
        "sporting cp"
      ],
      src: "/assets/clubs/sporting-cp.png",
      provenance: {
        club: "Sporting CP",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/2250.png",
        page: "https://www.espn.com/soccer/club/_/id/2250/sporting-cp",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "86fe536a68f5f6aecf29bd039af1319562fbb7a9b574b64c1269ac28449626bb",
        fileSha256: "2bc5dccfa54ebd07c2e531b1e7313a3809fb1c9ac97d89fffeaf28ecce70e0fa",
        retrievedAtUtc: "2026-12-17T02:29:41Z"
      }
    },
    {
      key: "sunderland",
      status: "founder-directed",
      names: [
        "sunderland"
      ],
      src: "/assets/clubs/sunderland.png",
      provenance: {
        club: "Sunderland",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/366.png",
        page: "https://www.espn.com/soccer/club/_/id/366/sunderland",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "aee718a79be592a8bb36ab68b0960a1dbb5763692f4d91c3f4249f95edbf19af",
        fileSha256: "53110fcc65094c9a7753e45137ff90c8dd1169698df4b748db79e7e811c0d19b",
        retrievedAtUtc: "2026-12-17T02:29:41Z"
      }
    },
    {
      key: "torino",
      status: "founder-directed",
      names: [
        "torino"
      ],
      src: "/assets/clubs/torino.png",
      provenance: {
        club: "Torino",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/239.png",
        page: "https://www.espn.com/soccer/club/_/id/239/torino",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "24bacdd110ee8a4a3599c120e81db8b002c375c5c08c95cd3d7bd41e93f84046",
        fileSha256: "baeccf745727bc5c422d8332987128b50123e0ef5f2be397fbc487386964684d",
        retrievedAtUtc: "2026-12-17T02:29:41Z"
      }
    },
    {
      key: "udinese",
      status: "founder-directed",
      names: [
        "udinese"
      ],
      src: "/assets/clubs/udinese.png",
      provenance: {
        club: "Udinese",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/118.png",
        page: "https://www.espn.com/soccer/club/_/id/118/udinese",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "f9acfd56f4ffb566c583319cd9e2cfd0d66d2c77fa5a8cbfd96f1301b4a29ce7",
        fileSha256: "3458c51982691ee05386c9b0065669c8940a4513dda977d3de6b467b10e7c7f7",
        retrievedAtUtc: "2026-12-17T02:29:41Z"
      }
    },
    {
      key: "valencia",
      status: "founder-directed",
      names: [
        "valencia",
        "valencia cf"
      ],
      src: "/assets/clubs/valencia.png",
      provenance: {
        club: "Valencia",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/94.png",
        page: "https://www.espn.com/soccer/club/_/id/94/valencia",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "4961f443b5d247b7a1ba5e2cc51bdea51633c4c0fe50a78f260e6f03b438b134",
        fileSha256: "1f325c9b0e7a34e3b3a9a3c6a0e8ae360b81b4d5ac0db04d9791427c26285a37",
        retrievedAtUtc: "2026-12-17T02:29:41Z"
      }
    },
    {
      key: "venezia",
      status: "founder-directed",
      names: [
        "venezia"
      ],
      src: "/assets/clubs/venezia.png",
      provenance: {
        club: "Venezia",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/17530.png",
        page: "https://www.espn.com/soccer/club/_/id/17530/venezia",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "0607a31c4b325feb0f07ae7b6067c4bcccb902643141f026f3626b539ea99b7a",
        fileSha256: "b1e0e0b512a55565325fbefa6ece7e908dc9364bf4f084c3f16c6e5d0e0aab31",
        retrievedAtUtc: "2026-12-17T02:29:41Z"
      }
    },
    {
      key: "viking",
      status: "founder-directed",
      names: [
        "viking",
        "viking fk"
      ],
      src: "/assets/clubs/viking.png",
      provenance: {
        club: "Viking",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/510.png",
        page: "https://www.espn.com/soccer/club/_/id/510/viking-fk",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "6326c43acbf2af6d4ecb19e7e15165cef0210b36dc6811f1844c3e9932638cf5",
        fileSha256: "6f7d7f3a3bc03d938ff60d04656ffe46c0474a9122a6ddaa6d671261cb553210",
        retrievedAtUtc: "2026-12-17T02:29:41Z"
      }
    },
    {
      key: "villarreal",
      status: "founder-directed",
      names: [
        "villarreal"
      ],
      src: "/assets/clubs/villarreal.png",
      provenance: {
        club: "Villarreal",
        from: "https://a.espncdn.com/i/teamlogos/soccer/500/102.png",
        page: "https://www.espn.com/soccer/club/_/id/102/villarreal",
        what: "Club crest as served by ESPN; licence NOT established; drawn by decision of the Founder (2026-12-16); resized to fit 128 px on 2026-12-28",
        sourceSha256: "69c1768ac26ad66621c5133c1ad5788cec94fc3ab7ad5645c23db16c37617539",
        fileSha256: "24c4259a6a29ae2d6deb4a9113e9486e492385b23d60e91b8cac5a411302044a",
        retrievedAtUtc: "2026-12-17T02:29:41Z"
      }
    },
    {
      key: "ac-milan",
      status: "founder-directed",
      names: [
        "ac milan",
        "a c milan",
        "milan"
      ],
      src: "/assets/clubs/ac-milan.png",
      provenance: {
        club: "AC Milan",
        what: "Unmodified club crest as served by UEFA (img.uefa.com), team 50058; licence NOT established; drawn by decision of the Founder (2026-12-16)",
        sourceSha256: "915c5e239ea77a2011519358583e5215e0c9ec2dc0853e11701414d7aa4f772e",
        fileSha256: "915c5e239ea77a2011519358583e5215e0c9ec2dc0853e11701414d7aa4f772e",
        retrievedAtUtc: "2026-12-16T21:29:20Z",
        from: "https://img.uefa.com/imgml/TP/teams/logos/140x140/50058.png"
      }
    },
    {
      key: "liverpool",
      status: "founder-directed",
      names: [
        "liverpool",
        "liverpool fc"
      ],
      src: "/assets/clubs/liverpool.png",
      provenance: {
        club: "Liverpool",
        what: "Unmodified club crest as served by UEFA (img.uefa.com), team 7889; licence NOT established; drawn by decision of the Founder (2026-12-16)",
        sourceSha256: "03749f8b86abb6b9e3115142e817181f51dff408a24e3bdde944b3f775dc1dfc",
        fileSha256: "03749f8b86abb6b9e3115142e817181f51dff408a24e3bdde944b3f775dc1dfc",
        retrievedAtUtc: "2026-12-16T21:29:20Z",
        from: "https://img.uefa.com/imgml/TP/teams/logos/140x140/7889.png"
      }
    },
    {
      key: "tottenham",
      status: "founder-directed",
      names: [
        "tottenham",
        "tottenham hotspur",
        "tottenham hotspur fc"
      ],
      src: "/assets/clubs/tottenham.png",
      provenance: {
        club: "Tottenham Hotspur",
        what: "Unmodified club crest as served by UEFA (img.uefa.com), team 1652; licence NOT established; drawn by decision of the Founder (2026-12-16)",
        sourceSha256: "150e75e9319196b7c55b1765731aead39df42d77714621f653749df4a7a7a69c",
        fileSha256: "150e75e9319196b7c55b1765731aead39df42d77714621f653749df4a7a7a69c",
        retrievedAtUtc: "2026-12-16T21:29:20Z",
        from: "https://img.uefa.com/imgml/TP/teams/logos/140x140/1652.png"
      }
    },
    {
      key: "roma",
      status: "founder-directed",
      names: [
        "roma",
        "as roma",
        "a s roma"
      ],
      src: "/assets/clubs/roma.png",
      provenance: {
        club: "Roma",
        what: "Unmodified club crest as served by UEFA (img.uefa.com), team 50137; licence NOT established; drawn by decision of the Founder (2026-12-16)",
        sourceSha256: "375d402623db380cb3809c6582b5919dc9f35047737777abc6d29b393fa8ff0b",
        fileSha256: "375d402623db380cb3809c6582b5919dc9f35047737777abc6d29b393fa8ff0b",
        retrievedAtUtc: "2026-12-16T21:29:20Z",
        from: "https://img.uefa.com/imgml/TP/teams/logos/140x140/50137.png"
      }
    },
    {
      key: "juventus",
      status: "founder-directed",
      names: [
        "juventus",
        "juventus fc"
      ],
      src: "/assets/clubs/juventus.png",
      provenance: {
        club: "Juventus",
        what: "Unmodified club crest as served by UEFA (img.uefa.com), team 50139; licence NOT established; drawn by decision of the Founder (2026-12-16)",
        sourceSha256: "04f32cc06a3943dc961c23d75571236a75b48cf3c55b991b4a91fee797a6f011",
        fileSha256: "04f32cc06a3943dc961c23d75571236a75b48cf3c55b991b4a91fee797a6f011",
        retrievedAtUtc: "2026-12-16T21:29:21Z",
        from: "https://img.uefa.com/imgml/TP/teams/logos/140x140/50139.png"
      }
    },
    {
      key: "atletico-madrid",
      status: "founder-directed",
      names: [
        "atletico de madrid",
        "atletico madrid",
        "club atletico de madrid"
      ],
      src: "/assets/clubs/atletico-madrid.png",
      provenance: {
        club: "Atlético de Madrid",
        what: "Unmodified club crest as served by UEFA (img.uefa.com), team 50124; licence NOT established; drawn by decision of the Founder (2026-12-16)",
        sourceSha256: "9b2f5cd30a78bd1504dcb09fc79c0e900ebd808a4b8867ea07ca6482f93e06ee",
        fileSha256: "9b2f5cd30a78bd1504dcb09fc79c0e900ebd808a4b8867ea07ca6482f93e06ee",
        retrievedAtUtc: "2026-12-16T21:29:21Z",
        from: "https://img.uefa.com/imgml/TP/teams/logos/140x140/50124.png"
      }
    },
    {
      key: "napoli",
      status: "founder-directed",
      names: [
        "napoli",
        "ssc napoli",
        "s s c napoli"
      ],
      src: "/assets/clubs/napoli.png",
      provenance: {
        club: "Napoli",
        what: "Unmodified club crest as served by UEFA (img.uefa.com), team 50136; licence NOT established; drawn by decision of the Founder (2026-12-16)",
        sourceSha256: "ddc9e14a81fdd6fe06b2e321799583c0642d9ec1fb70e3bb179bd4a2723da0df",
        fileSha256: "ddc9e14a81fdd6fe06b2e321799583c0642d9ec1fb70e3bb179bd4a2723da0df",
        retrievedAtUtc: "2026-12-16T21:29:21Z",
        from: "https://img.uefa.com/imgml/TP/teams/logos/140x140/50136.png"
      }
    },
    {
      key: "chelsea",
      status: "founder-directed",
      names: [
        "chelsea",
        "chelsea fc"
      ],
      src: "/assets/clubs/chelsea.png",
      provenance: {
        club: "Chelsea",
        what: "Unmodified club crest as served by UEFA (img.uefa.com), team 52914; licence NOT established; drawn by decision of the Founder (2026-12-16)",
        sourceSha256: "2103aaed89ea5529b001279e72b30b40509f035873420698fc4f217ce70b77b0",
        fileSha256: "2103aaed89ea5529b001279e72b30b40509f035873420698fc4f217ce70b77b0",
        retrievedAtUtc: "2026-12-16T21:29:21Z",
        from: "https://img.uefa.com/imgml/TP/teams/logos/140x140/52914.png"
      }
    },
    {
      key: "marathon",
      status: "founder-directed",
      names: ["marathon", "cd marathon", "c d marathon", "club deportivo marathon"],
      src: "/assets/clubs/marathon.png",
      provenance: {
        club: "Marathón",
        from: "https://cdn.pixeles.club/geniuswebs/media/__sized__/honduras/league/honduras/clubs/crest-800-4832-thumbnail-200x200.png",
        page: "https://www.lnphn.com/club/4832/club-deportivo-marathon",
        what: "Unmodified PNG crest served by the official Liga Nacional club page; licence NOT established; drawn by decision of the Founder (2026-12-16). Club mark, no affiliation implied.",
        sourceSha256: "84d293cf4056b064163f0dafc7858dcca06d2cd53d64dc4f7cb47559b4b140ae",
        fileSha256: "84d293cf4056b064163f0dafc7858dcca06d2cd53d64dc4f7cb47559b4b140ae",
        retrievedAtUtc: "2026-12-16T20:42:16.576262+00:00"
      }
    },
    {
      key: "fc-barcelona",
      names: ["fc barcelona", "barcelona"],
      src: "/assets/clubs/fc-barcelona.svg",
      provenance: {
        club: "FC Barcelona",
        from: "https://www.fcbarcelona.es/resources/v13.12.2-9251/i/svg-output/icn.svg",
        what: "symbol id=\"fc-barcelona\" of the club's own icon sprite (full-colour crest); the symbol's content is copied unchanged into a standalone SVG",
        sourceLastModified: "2026-10-09",
        sourceSha256: "41affce992f6ddc35c1792d17b28ec795c2dcea172e38850f5f214a79559b38c",
        fileSha256: "c7ff1e9fcb2b7f1f5c0e8832458075efef7a5b24308593da39b7ee21d1639858",
        retrievedAtUtc: "2026-10-25T05:43:48Z"
      }
    },
    {
      key: "real-madrid-cf",
      names: ["real madrid cf", "real madrid"],
      src: "/assets/clubs/real-madrid-cf.png",
      provenance: {
        club: "Real Madrid CF",
        from: "https://pngdownload.io/download/1260/?tmstv=1702371724",
        page: "https://pngdownload.io/png-image/real-madrid-logo-iconic-football-club-emblem-png-transparent-symbol-of-excellence/",
        what: "the full-colour crest (crown, circle, band and letters) as a transparent PNG, 1600x1900 RGBA, from a third-party image site that the Founder named, because the club's own sites offered no full-colour file with transparency (the only full-colour crest there sits on a white background); the file used is that PNG with its empty transparent margin cropped and reduced to 256 px high, nothing retouched",
        siteTerms: "the site labels the image 'Creative Commons 4.0 BY-NC' and asks for attribution by a link to its page; that label is the site's own and cannot grant rights over the club's mark, and its non-commercial condition does not fit the commercial setting of the restaurant",
        sourceLastModified: "not stated by the site",
        sourceSha256: "c253e59f64d3769500d50d1fee8194cf84d38438cf71cf5dfc403d27f1796a06",
        fileSha256: "942d1bd606cfbf208595e6dfcd8c712a75c8ee91c58d56fe939d38148e6d17f1",
        retrievedAtUtc: "2026-10-25T07:20:00Z"
      }
    },
    {
      key: "manchester-city",
      status: "founder-directed",
      names: ["manchester city", "man city"],
      src: "/assets/clubs/manchester-city.png",
      provenance: {
        club: "Manchester City",
        from: "https://img.uefa.com/imgml/TP/teams/logos/140x140/52919.png",
        what: "club crest as served by UEFA (img.uefa.com), team 52919, converted to a 160 px square PNG with transparency (trimmed and centred); licence NOT established; drawn by decision of the Founder (2026-10-29)",
        sourceSha256: "9f900034303696b94274eb9995750d6c0b9dff7134e0b502f83a9a2ad6c18c14",
        fileSha256: "352f2ea6a20bb099e45192afe24cf27f8f057d307e8ae804ec0d7a99d3f73454",
        retrievedAtUtc: "2026-10-29T03:00:00Z"
      }
    },
    {
      key: "manchester-united",
      status: "founder-directed",
      names: ["manchester united", "man united"],
      src: "/assets/clubs/manchester-united.png",
      provenance: {
        club: "Manchester United",
        from: "https://img.uefa.com/imgml/TP/teams/logos/140x140/52682.png",
        what: "club crest as served by UEFA (img.uefa.com), team 52682, converted to a 160 px square PNG with transparency (trimmed and centred); licence NOT established; drawn by decision of the Founder (2026-10-29)",
        sourceSha256: "3effeadd6a62a047a7cd323e827a8b486f13e8ea2e0de9c9888d242c7d94ae2f",
        fileSha256: "44f1c5c3722984a0b10ece89f34b4fb5bf6a452bca5fcdb86f67555dc7af8707",
        retrievedAtUtc: "2026-10-29T03:00:00Z"
      }
    },
    {
      key: "arsenal",
      status: "founder-directed",
      names: ["arsenal"],
      src: "/assets/clubs/arsenal.png",
      provenance: {
        club: "Arsenal",
        from: "https://img.uefa.com/imgml/TP/teams/logos/140x140/52280.png",
        what: "club crest as served by UEFA (img.uefa.com), team 52280, converted to a 160 px square PNG with transparency (trimmed and centred); licence NOT established; drawn by decision of the Founder (2026-10-29)",
        sourceSha256: "850bad79785beb640c65f2c11113f39a00f256f51ab856fd65e99b803f3e6591",
        fileSha256: "66620767f6e36525e5dc6b4b5b13f6d80d18b84ed140151ec325a285ef23ad67",
        retrievedAtUtc: "2026-10-29T03:00:00Z"
      }
    },
    {
      key: "bayern-munchen",
      status: "founder-directed",
      names: ["bayern munchen", "bayern munich", "bayern"],
      src: "/assets/clubs/bayern-munchen.png",
      provenance: {
        club: "Bayern München",
        from: "https://img.uefa.com/imgml/TP/teams/logos/140x140/50037.png",
        what: "club crest as served by UEFA (img.uefa.com), team 50037, converted to a 160 px square PNG with transparency (trimmed and centred); licence NOT established; drawn by decision of the Founder (2026-10-29)",
        sourceSha256: "a408a6244509a793b82d1caf53f519c6fcced9c0a769c96a9d0e1d6cfd122bd0",
        fileSha256: "fdce9ce48b8e5fba5ede865ebde1df2519abc2142281fad5808c7e0aff4e2855",
        retrievedAtUtc: "2026-10-29T03:00:00Z"
      }
    },
    {
      key: "paris-saint-germain",
      status: "founder-directed",
      names: ["paris saint germain", "psg"],
      src: "/assets/clubs/paris-saint-germain.png",
      provenance: {
        club: "Paris Saint-Germain",
        from: "https://img.uefa.com/imgml/TP/teams/logos/140x140/52747.png",
        what: "club crest as served by UEFA (img.uefa.com), team 52747, converted to a 160 px square PNG with transparency (trimmed and centred); licence NOT established; drawn by decision of the Founder (2026-10-29)",
        sourceSha256: "2dfc738445fdce6ea2ec87ee9eb10222060898231916bd10a34b7bd66bf9051d",
        fileSha256: "68317ca842ec63e7a5aa43ef392ff1b7a9f6d0f85558a031ec44cc20d7a8940c",
        retrievedAtUtc: "2026-10-29T03:00:00Z"
      }
    },
    {
      key: "inter",
      status: "founder-directed",
      names: ["inter", "inter milan", "inter de milan"],
      src: "/assets/clubs/inter.png",
      provenance: {
        club: "Inter",
        from: "https://img.uefa.com/imgml/TP/teams/logos/140x140/50138.png",
        what: "club crest as served by UEFA (img.uefa.com), team 50138, converted to a 160 px square PNG with transparency (trimmed and centred); licence NOT established; drawn by decision of the Founder (2026-10-29)",
        sourceSha256: "a33b2f15f9ca40cb52ca8d9400b7ca62a3dd429c33eff2ac47f6302e3963836d",
        fileSha256: "164eafc271337d1263f0216baeefd6233cd8b7a6448829a9c52e53cf0cf3852b",
        retrievedAtUtc: "2026-10-29T03:00:00Z"
      }
    },
    {
      key: "olimpia",
      status: "founder-directed",
      names: ["olimpia", "cd olimpia"],
      src: "/assets/clubs/olimpia.png",
      provenance: {
        club: "Olimpia",
        from: "https://media-sdp.concacaf.com/clubLogos/b6dfe29337d7464aa49420eb14137461.webp",
        what: "club crest as served by Concacaf (media-sdp.concacaf.com), Central American Cup club logos, converted to a 160 px square PNG with transparency (trimmed and centred); licence NOT established; drawn by decision of the Founder (2026-10-29)",
        sourceSha256: "7bad072ce1567e242dabb0c8ed6e730bc004471915c1abd08e63505c7078adcd",
        fileSha256: "7060fabf018ffbecae10e17edd0f47577c1d1780ee89d042412275e8d26dc84d",
        retrievedAtUtc: "2026-10-29T03:00:00Z"
      }
    },
    {
      key: "motagua",
      status: "founder-directed",
      names: ["motagua", "fc motagua"],
      src: "/assets/clubs/motagua.png",
      provenance: {
        club: "Motagua",
        from: "https://media-sdp.concacaf.com/clubLogos/81105d6963164c6d9304db308ae41d36.webp",
        what: "club crest as served by Concacaf (media-sdp.concacaf.com), Central American Cup club logos, converted to a 160 px square PNG with transparency (trimmed and centred); licence NOT established; drawn by decision of the Founder (2026-10-29)",
        sourceSha256: "a73a541183594f8b8176154e86ce697220d023bd0a943a23477e23f02eb4b2d3",
        fileSha256: "f4651591cb3fd290b0024333cc280c397b0c96f2a85caff10ccafafdbb30b1e5",
        retrievedAtUtc: "2026-10-29T03:00:00Z"
      }
    },
    {
      key: "nba-atlanta-hawks",
      status: "founder-directed",
      names: [
        "atlanta hawks",
        "hawks"
      ],
      src: "/assets/clubs/nba-atlanta-hawks.png",
      provenance: {
        club: "Atlanta Hawks",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/atl.png",
        page: "https://www.espn.com/nba/team/_/name/atl",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "aacfe9bb2e3f69321bcd0b415a72d860fc97609c6c1f25985c6e70b78bd7f3cc",
        fileSha256: "90a058218405bca6fdfaaf40a7774681669a9f63c788fb4f8929cd2329854aed",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-boston-celtics",
      status: "founder-directed",
      names: [
        "boston celtics",
        "celtics"
      ],
      src: "/assets/clubs/nba-boston-celtics.png",
      provenance: {
        club: "Boston Celtics",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/bos.png",
        page: "https://www.espn.com/nba/team/_/name/bos",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "0d0d6b85971b1d18428ba1161772b8c2f7e3ee103846ec4b4763bf0cc849ece0",
        fileSha256: "f8519be8b9aef4ec782ff35fdb76d15dba13c4f89701b77a83f009b97273df81",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-brooklyn-nets",
      status: "founder-directed",
      names: [
        "brooklyn nets",
        "nets"
      ],
      src: "/assets/clubs/nba-brooklyn-nets.png",
      provenance: {
        club: "Brooklyn Nets",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/bkn.png",
        page: "https://www.espn.com/nba/team/_/name/bkn",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "a407016d7c6a93b8b7b580b0de3f76caf80801bfd4fa66dc5badecc031164779",
        fileSha256: "12d0a1ee0139c876ce44393b8496ea416f4b5b5a5a3d7a9c825b8d302b7f42f5",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-charlotte-hornets",
      status: "founder-directed",
      names: [
        "charlotte hornets",
        "hornets"
      ],
      src: "/assets/clubs/nba-charlotte-hornets.png",
      provenance: {
        club: "Charlotte Hornets",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/cha.png",
        page: "https://www.espn.com/nba/team/_/name/cha",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "95b3fe42c24e262fb5ce4f52c50f634ba9b7daeae88d090555f1ef301aa0a451",
        fileSha256: "9ebbc552d8fecfa8f68fa31057f5a0337bb9331ad6952bf335c491a9f1e00e5a",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-chicago-bulls",
      status: "founder-directed",
      names: [
        "chicago bulls",
        "bulls"
      ],
      src: "/assets/clubs/nba-chicago-bulls.png",
      provenance: {
        club: "Chicago Bulls",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/chi.png",
        page: "https://www.espn.com/nba/team/_/name/chi",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "3d70e58419859b30a8f2599f930ca502b175f9110c7cc1b2ab496787b8d445c2",
        fileSha256: "1accacb340d8aa040069a7375f88dd38405f4315ae3172a372100feb03b01dba",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-cleveland-cavaliers",
      status: "founder-directed",
      names: [
        "cleveland cavaliers",
        "cavaliers"
      ],
      src: "/assets/clubs/nba-cleveland-cavaliers.png",
      provenance: {
        club: "Cleveland Cavaliers",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/cle.png",
        page: "https://www.espn.com/nba/team/_/name/cle",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "f6eeede7fb286c450b80436ad8c21e430ff1eec73adb187d285cb2b8f681e063",
        fileSha256: "7b264169da38318643e418875848af2283631f4b6144aac8f676aa351e713cb4",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-dallas-mavericks",
      status: "founder-directed",
      names: [
        "dallas mavericks",
        "mavericks"
      ],
      src: "/assets/clubs/nba-dallas-mavericks.png",
      provenance: {
        club: "Dallas Mavericks",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/dal.png",
        page: "https://www.espn.com/nba/team/_/name/dal",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "d0d526f5400b7266883476071df0d24cdea0655a1641f0e5a2ea212e6c1b2b09",
        fileSha256: "739e6ba0cacb155e041ab2a2b05c182976f1f89351b8a1059556120ad3b88af5",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-denver-nuggets",
      status: "founder-directed",
      names: [
        "denver nuggets",
        "nuggets"
      ],
      src: "/assets/clubs/nba-denver-nuggets.png",
      provenance: {
        club: "Denver Nuggets",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/den.png",
        page: "https://www.espn.com/nba/team/_/name/den",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "33f295fabf1bc3ddb60dfcbefb35ab9a3a91c865752e4539778495aab27f535d",
        fileSha256: "d70a0b22483a675f9eb5723b826e1b8b9901308818882d7f43e6f9119dbeb86b",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-detroit-pistons",
      status: "founder-directed",
      names: [
        "detroit pistons",
        "pistons"
      ],
      src: "/assets/clubs/nba-detroit-pistons.png",
      provenance: {
        club: "Detroit Pistons",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/det.png",
        page: "https://www.espn.com/nba/team/_/name/det",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "e5bcfd905add9ef97e06a9cc6bfdde49864fe91731625501c14bf861e84b8853",
        fileSha256: "2ac63cc0e6a6d373d7f2e77ad409c68a95f9350a5140fec2d36dbdb95d319f6e",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-golden-state-warriors",
      status: "founder-directed",
      names: [
        "golden state warriors",
        "warriors"
      ],
      src: "/assets/clubs/nba-golden-state-warriors.png",
      provenance: {
        club: "Golden State Warriors",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/gs.png",
        page: "https://www.espn.com/nba/team/_/name/gs",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "b623681ece167224ad4f51aef1ffa5a6f9e072af1cf1d6a6c158fd796e8d33ab",
        fileSha256: "afab918536b5e9ccfb42bc84c842f8b8649d9961987ede15ae8f8b1db13788d5",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-houston-rockets",
      status: "founder-directed",
      names: [
        "houston rockets",
        "rockets"
      ],
      src: "/assets/clubs/nba-houston-rockets.png",
      provenance: {
        club: "Houston Rockets",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/hou.png",
        page: "https://www.espn.com/nba/team/_/name/hou",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "720e35c0d3b39af8d57ae66f00ae1058bd0f32b41fba1137f779af5bc439e011",
        fileSha256: "ba272464ab20c9c54359bde52699708f827619240c01e03bc63dfd9e56b8f700",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-indiana-pacers",
      status: "founder-directed",
      names: [
        "indiana pacers",
        "pacers"
      ],
      src: "/assets/clubs/nba-indiana-pacers.png",
      provenance: {
        club: "Indiana Pacers",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/ind.png",
        page: "https://www.espn.com/nba/team/_/name/ind",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "8dc8165d842c4b0d3b6f607ac9494a68189b2b06f48a3d820cd5b3997ae7c9da",
        fileSha256: "f8a61d2e5b0c9615b9b66ee3128a62ac0760d1445412dd6fa434d409c1270a1d",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-la-clippers",
      status: "founder-directed",
      names: [
        "la clippers",
        "clippers",
        "los angeles clippers"
      ],
      src: "/assets/clubs/nba-la-clippers.png",
      provenance: {
        club: "LA Clippers",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/lac.png",
        page: "https://www.espn.com/nba/team/_/name/lac",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "d43253c0630f0d3d3a4c3c50ce92c9dbe8d5bf21e3bfd5326920c9487b26dbec",
        fileSha256: "fec981a20ca7c6ee2e83e711849ed4473706e985ef672ca2e5623baf8a1fa77c",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-los-angeles-lakers",
      status: "founder-directed",
      names: [
        "los angeles lakers",
        "lakers"
      ],
      src: "/assets/clubs/nba-los-angeles-lakers.png",
      provenance: {
        club: "Los Angeles Lakers",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/lal.png",
        page: "https://www.espn.com/nba/team/_/name/lal",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "82fda3df51058c5aad8a52123868f43959017be0c39c886e9aefbb77e6c69c89",
        fileSha256: "3d4954969c0ae462eadd99a96a5a6ade30a37f278bd68e2c9b8f030edd02147c",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-memphis-grizzlies",
      status: "founder-directed",
      names: [
        "memphis grizzlies",
        "grizzlies"
      ],
      src: "/assets/clubs/nba-memphis-grizzlies.png",
      provenance: {
        club: "Memphis Grizzlies",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/mem.png",
        page: "https://www.espn.com/nba/team/_/name/mem",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "eb3f14246f67bccd4d8dd44be2f431992115beac8837c4b1be51d098b0a388bd",
        fileSha256: "6e848b9f2e27d09bf5a0c4bf990cefd9551cd9adc407f405900ebba37eb83945",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-miami-heat",
      status: "founder-directed",
      names: [
        "miami heat",
        "heat"
      ],
      src: "/assets/clubs/nba-miami-heat.png",
      provenance: {
        club: "Miami Heat",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/mia.png",
        page: "https://www.espn.com/nba/team/_/name/mia",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "3ba9ff33e65ea12cef33cbf445163a8ec4063b4cbd42c6d2c63109b6d438575f",
        fileSha256: "e82c3f395eb81e54f6431c4425571dd689cedc2964befa7952a8b530e0a994c5",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-milwaukee-bucks",
      status: "founder-directed",
      names: [
        "milwaukee bucks",
        "bucks"
      ],
      src: "/assets/clubs/nba-milwaukee-bucks.png",
      provenance: {
        club: "Milwaukee Bucks",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/mil.png",
        page: "https://www.espn.com/nba/team/_/name/mil",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "84fbddec67f59fa143f4fde9c2745ca15f3ad03594da4e677a4a1034aefa6f33",
        fileSha256: "8e764640223d62dee8275a86cbad7a3fc653d4222a71c499845e21a790cb558d",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-minnesota-timberwolves",
      status: "founder-directed",
      names: [
        "minnesota timberwolves",
        "timberwolves"
      ],
      src: "/assets/clubs/nba-minnesota-timberwolves.png",
      provenance: {
        club: "Minnesota Timberwolves",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/min.png",
        page: "https://www.espn.com/nba/team/_/name/min",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "ff53859dd29fb795e2f9c0a7fbaf808548731526d3fbcbb2fdfb842224c36979",
        fileSha256: "4eaec6d58c826ad5639f03e897d4a34a2a53431ef2fdd3eb3a01f52aae2c5682",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-new-orleans-pelicans",
      status: "founder-directed",
      names: [
        "new orleans pelicans",
        "pelicans"
      ],
      src: "/assets/clubs/nba-new-orleans-pelicans.png",
      provenance: {
        club: "New Orleans Pelicans",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/no.png",
        page: "https://www.espn.com/nba/team/_/name/no",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "2c2bf09a59358e024c442d80f16707cd8b705863df9b6aa0ee478346561dc18a",
        fileSha256: "475fce02da127612de4e0e311e14e14a74ae255141ee32c2ab678eeda970f1b0",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-new-york-knicks",
      status: "founder-directed",
      names: [
        "new york knicks",
        "knicks"
      ],
      src: "/assets/clubs/nba-new-york-knicks.png",
      provenance: {
        club: "New York Knicks",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/ny.png",
        page: "https://www.espn.com/nba/team/_/name/ny",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "35d2cc3780d172d427ed9bec8300bdcb91dd1065a3e1b6b015d46bb065ea35f5",
        fileSha256: "1623869455c42aa07d8f94535b7d585d3e7e68771b30f81108f8eec8d11c97ad",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-oklahoma-city-thunder",
      status: "founder-directed",
      names: [
        "oklahoma city thunder",
        "thunder"
      ],
      src: "/assets/clubs/nba-oklahoma-city-thunder.png",
      provenance: {
        club: "Oklahoma City Thunder",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/okc.png",
        page: "https://www.espn.com/nba/team/_/name/okc",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "6b4801ae99c7dac7240d3b6ab3fbd4249a371473fc06517384e891834164a76e",
        fileSha256: "467c059ee94512608aede053a542d6cd53183a8a463dc3b94ef8818a03b2d8c4",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-orlando-magic",
      status: "founder-directed",
      names: [
        "orlando magic",
        "magic"
      ],
      src: "/assets/clubs/nba-orlando-magic.png",
      provenance: {
        club: "Orlando Magic",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/orl.png",
        page: "https://www.espn.com/nba/team/_/name/orl",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "ccb08b4b69603f4d41e6494b4a35dba8fd2e6a2a75012559d6844c2fc93e0963",
        fileSha256: "6eb43987122d2b5becd34e8803ecfe745403ed75518c7907a8f1a4f875f96456",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-philadelphia-sixers",
      status: "founder-directed",
      names: [
        "philadelphia 76ers",
        "76ers"
      ],
      src: "/assets/clubs/nba-philadelphia-sixers.png",
      provenance: {
        club: "Philadelphia 76ers",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/phi.png",
        page: "https://www.espn.com/nba/team/_/name/phi",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "3b96bf98838e3ea9e5d4fcccda3a98b69636346d2e50aabf1a5a4ba5aad7585e",
        fileSha256: "93d4e2fd2a2034ec559ce18f08f169a61ac23e04ac498101bde00a425c8a0ff6",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-phoenix-suns",
      status: "founder-directed",
      names: [
        "phoenix suns",
        "suns"
      ],
      src: "/assets/clubs/nba-phoenix-suns.png",
      provenance: {
        club: "Phoenix Suns",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/phx.png",
        page: "https://www.espn.com/nba/team/_/name/phx",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "5f8932efdb7595069610b11ec2f417d78a9213691c2ba21e2bd491c172397ead",
        fileSha256: "fff4b81acdf40b2d515254c12245a15fe293a9f053e3c1d36e8cd1923b342c1d",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-portland-trail-blazers",
      status: "founder-directed",
      names: [
        "portland trail blazers",
        "trail blazers"
      ],
      src: "/assets/clubs/nba-portland-trail-blazers.png",
      provenance: {
        club: "Portland Trail Blazers",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/por.png",
        page: "https://www.espn.com/nba/team/_/name/por",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "635515bc924cef7432e9b362da558c41032daf6f4c41be2e1dc80a34360b6f18",
        fileSha256: "eb327a7fc4c3272e666a253b92de36ab1bc13fcdaa32df5c99f17ce37cc4c172",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-sacramento-kings",
      status: "founder-directed",
      names: [
        "sacramento kings",
        "kings"
      ],
      src: "/assets/clubs/nba-sacramento-kings.png",
      provenance: {
        club: "Sacramento Kings",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/sac.png",
        page: "https://www.espn.com/nba/team/_/name/sac",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "38728eaaf98d73d00363ee570601d64a4caa7fe2590fb0df5afb1b9129d6e20b",
        fileSha256: "ed1db9e83babe3e1a25d8c9541d842b28020b5554c0309242191bbcc585597f7",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-san-antonio-spurs",
      status: "founder-directed",
      names: [
        "san antonio spurs",
        "spurs"
      ],
      src: "/assets/clubs/nba-san-antonio-spurs.png",
      provenance: {
        club: "San Antonio Spurs",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/sa.png",
        page: "https://www.espn.com/nba/team/_/name/sa",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "cc3d33fa8faf34874258b10a8e0377d70b80c7900b4d90698f35edba9952fa1c",
        fileSha256: "bc0f5e8e98b55551b6e9d7f9d88f6e71743f996e61a4d9586bed825181cea87a",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-toronto-raptors",
      status: "founder-directed",
      names: [
        "toronto raptors",
        "raptors"
      ],
      src: "/assets/clubs/nba-toronto-raptors.png",
      provenance: {
        club: "Toronto Raptors",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/tor.png",
        page: "https://www.espn.com/nba/team/_/name/tor",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "9b466dfc1c47b22d6692569ea7f6cb1075a5bb3a35296b5053d6562842850b13",
        fileSha256: "169afddf94f9eb70a73369bf83c87f71866fce6d5e12e2333db272203959e823",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-utah-jazz",
      status: "founder-directed",
      names: [
        "utah jazz",
        "jazz"
      ],
      src: "/assets/clubs/nba-utah-jazz.png",
      provenance: {
        club: "Utah Jazz",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/utah.png",
        page: "https://www.espn.com/nba/team/_/name/utah",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "eb20ed36a17b49f65fa30627a2ab2aae5c6e3ee31ab9f03983c15c05270016e1",
        fileSha256: "e4d6f53257b17d03d5b1906ec8c799f8fd680fe455a64fcc59174c63a183b46a",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    },
    {
      key: "nba-washington-wizards",
      status: "founder-directed",
      names: [
        "washington wizards",
        "wizards"
      ],
      src: "/assets/clubs/nba-washington-wizards.png",
      provenance: {
        club: "Washington Wizards",
        from: "https://a.espncdn.com/i/teamlogos/nba/500/wsh.png",
        page: "https://www.espn.com/nba/team/_/name/wsh",
        what: "Team logo as served by ESPN, resized to 160 px; licence NOT established; drawn by decision of the Founder (2026-12-28)",
        sourceSha256: "33977129ba2139eaee1611f55570c347c9ce4223fbeef413294cbdf66497bc55",
        fileSha256: "e79c69eeb466ef464688cea5c387a44714778855e86087914273cb9d91b3f5ab",
        retrievedAtUtc: "2026-12-28T08:26:05Z"
      }
    }
  ];

  function normalize(name) {
    return String(name == null ? "" : name)
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  /* The crest entry for a team name, or null (no crest known, or crests switched off). */
  function forTeam(teamName) {
    if (!ENABLED) return null;
    var wanted = normalize(teamName);
    if (!wanted) return null;
    var preview = w.URBANO_CRESTS_PREVIEW === true;
    for (var i = 0; i < CRESTS.length; i++) {
      if (CRESTS[i].names.indexOf(wanted) === -1) continue;
      // a crest that has not been cleared is only ever drawn by a page that says it is drawing a preview
      if (CRESTS[i].status === "preview-only" && !preview) return null;
      return CRESTS[i];
    }
    return null;
  }

  /* A decorative <img> for the team, or null. It carries no alternative text of its own (the team's name is written beside it, as text),
     is hidden from assistive technology, and removes itself if its file cannot be loaded — leaving only the name, which is the fallback. */
  function element(teamName, doc) {
    var entry = forTeam(teamName);
    if (!entry) return null;
    var d = doc || w.document;
    var img = d.createElement("img");
    img.className = "club-crest";
    img.setAttribute("src", entry.src);
    img.setAttribute("alt", "");
    img.setAttribute("aria-hidden", "true");
    img.setAttribute("width", "24");
    img.setAttribute("height", "24");
    img.setAttribute("decoding", "async");
    img.setAttribute("loading", "lazy"); // a crest inside a closed part, or far down the list, is not downloaded until it is near the screen
    img.setAttribute("data-crest", entry.key);
    img.addEventListener("error", function () {
      if (img.parentNode) img.parentNode.removeChild(img);
    });
    return img;
  }

  /* Puts the crest in front of every [data-club] element under `root` (the element's data-club is the team name). Safe to call again: an
     element is decorated once. An element whose team has no crest is left exactly as it is. */
  function decorate(root) {
    var scope = root || w.document;
    if (!scope || typeof scope.querySelectorAll !== "function") return 0;
    var nodes = scope.querySelectorAll("[data-club]");
    var added = 0;
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (node.getAttribute("data-crest-done") === "1") continue;
      node.setAttribute("data-crest-done", "1");
      var img = element(node.getAttribute("data-club"), node.ownerDocument);
      if (img) { node.insertBefore(img, node.firstChild); added++; }
    }
    return added;
  }

  w.UrbanoClubCrests = { forTeam: forTeam, element: element, decorate: decorate, normalize: normalize, all: function () { return CRESTS.slice(); }, enabled: function () { return ENABLED; } };
})(typeof window !== "undefined" ? window : this);
