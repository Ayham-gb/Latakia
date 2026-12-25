import admin from "firebase-admin";

const TZ = "Asia/Damascus";

function getDayKey(tz = TZ) {
  return new Date().toLocaleDateString("en-CA", { timeZone: tz });
}

function classifyGroup(league = "", a = "", b = "") {
  const text = `${league} ${a} ${b}`.toLowerCase();
  if (/champions league|ucl|أبطال أوروبا/.test(text)) return "champions";
  if (/premier league|la liga|serie a|bundesliga|ligue 1/.test(text)) return "top5";
  if (/afc|saudi|arab|syrian|روشن|آسيا|عربي|السوري/.test(text)) return "arab_asia";
  if (/world cup|euro|copa|caf|friendly|international|منتخب|أمم/.test(text)) return "national";
  return "top5";
}

function toUtcIso(ev) {
  if (ev.strTimestamp) {
    const d = new Date(ev.strTimestamp);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  if (ev.dateEvent && ev.strTime) {
    const d = new Date(`${ev.dateEvent}T${ev.strTime}Z`);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return "";
}

async function fetchEventsForDay(day) {
  const headers = {
    "User-Agent": "Mozilla/5.0 (compatible; LatakiaMatchSync/1.0)",
    "Accept": "application/json,text/plain,*/*",
  };

  const urls = [
    `https://www.thesportsdb.com/api/v1/json/3/eventsday.php?d=${day}&s=Soccer`,
    `https://www.thesportsdb.com/api/v1/json/2/eventsday.php?d=${day}&s=Soccer`,
  ];

  let lastStatus = null;

  for (const url of urls) {
    try {
      const res = await fetch(url, { headers });
      lastStatus = res.status;
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.events)) {
          return { events: data.events, sourceUrl: url };
        }
      }
    } catch {
      // جرّب الرابط التالي
    }
  }

  return { events: null, lastStatus };
}

async function main() {
  const rawCreds = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!rawCreds) {
    throw new Error("Missing FIREBASE_SERVICE_ACCOUNT_JSON secret");
  }

  const serviceAccount = JSON.parse(rawCreds);
  if (!admin.apps.length) {
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
    });
  }

  const db = admin.firestore();
  const day = getDayKey(TZ);

  const { events, lastStatus, sourceUrl } = await fetchEventsForDay(day);

  if (!Array.isArray(events)) {
    console.warn(`Upstream blocked/unavailable (status: ${lastStatus}) for ${day}. Skipping overwrite.`);
    return;
  }

  const matches = events.map((ev, i) => {
    const hasScore =
      ev.intHomeScore !== null &&
      ev.intHomeScore !== undefined &&
      ev.intAwayScore !== null &&
      ev.intAwayScore !== undefined &&
      String(ev.intHomeScore) !== "" &&
      String(ev.intAwayScore) !== "";

    const teamA = String(ev.strHomeTeam || "").trim();
    const teamB = String(ev.strAwayTeam || "").trim();
    const league = String(ev.strLeague || "بطولة كرة قدم").trim();

    return {
      fixture_id: String(ev.idEvent || `${day}-${i}`),
      match_id: String(ev.idEvent || `${day}-${i}`),
      team_a: teamA,
      team_b: teamB,
      league,
      league_group: classifyGroup(league, teamA, teamB),
      kickoff_utc: toUtcIso(ev),
      time: String(ev.strTime || "").slice(0, 5),
      status: hasScore ? "finished" : "upcoming",
      score: hasScore ? `${ev.intHomeScore} - ${ev.intAwayScore}` : "",
    };
  });

  await db.collection("matches_schedule").doc(day).set(
    {
      day_key: day,
      source: sourceUrl || "thesportsdb-github-action",
      matches,
      updated_at: admin.firestore.FieldValue.serverTimestamp(),
    },
    { merge: true }
  );

  console.log(`Synced ${matches.length} matches to matches_schedule/${day}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
