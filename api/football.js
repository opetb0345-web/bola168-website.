// Vercel Serverless Function for KickoffAPI v2.
// Keep KICKOFF_API_KEY in Vercel Environment Variables; never expose it to the browser.
module.exports = async (req, res) => {
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  const q = req.query || {};
  const isLive = q.live === "all";
  const isTeams = Boolean(q.teams);
  const isH2H = Boolean(q.h2h || q.team1 || q.team2);
  const cacheSeconds = isTeams || isH2H ? 86400 : isLive ? 120 : q.next ? 900 : 1800;
  res.setHeader("Cache-Control", `public, s-maxage=${cacheSeconds}, stale-while-revalidate=${cacheSeconds * 2}`);

  const key = process.env.KICKOFF_API_KEY;
  if (!key) {
    return res.status(503).json({ error: "KICKOFF_API_KEY belum dipasang di Vercel." });
  }

  const API_BASE = "https://api.kickoffapi.com/api/v2";

  async function requestData(endpoint, params = {}) {
    const url = new URL(API_BASE + endpoint);
    for (const [name, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== "") {
        url.searchParams.set(name, String(value));
      }
    }

    const response = await fetch(url, {
      headers: { "x-api-key": key, "Accept": "application/json" }
    });
    const body = await response.json().catch(() => ({}));

    if (!response.ok) {
      const error = new Error(body.error || `KickoffAPI menolak permintaan (HTTP ${response.status}).`);
      error.status = response.status;
      error.code = body.code;
      throw error;
    }
    return body;
  }

  function getRows(body) {
    if (Array.isArray(body?.data)) return body.data;
    if (Array.isArray(body?.response)) return body.response;
    return [];
  }

  function normalizeFixture(item) {
    // KickoffAPI v2 may return the fixture in a nested shape:
    // { fixture, teams, goals, league }. Keep compatibility with flat v1-style rows.
    const fixture = item.fixture || {};
    const teams = item.teams || {};
    const home = teams.home || item.home || item.homeTeam || {};
    const away = teams.away || item.away || item.awayTeam || {};
    const score = item.goals || item.score || {};
    const status = fixture.status || item.status || {};
    const date = fixture.date || item.date || null;
    const fixtureId = fixture.id ?? item.id ?? null;
    const homeName = typeof home === "string" ? home : (home.name || "Home");
    const awayName = typeof away === "string" ? away : (away.name || "Away");
    return {
      fixture: {
        id: fixtureId,
        date,
        timestamp: date ? Math.floor(new Date(date).getTime() / 1000) : null,
        status: {
          long: status.long || status.name || status.short || "",
          short: status.short || status.code || item.statusShort || "NS",
          elapsed: status.elapsed ?? item.elapsed ?? null
        }
      },
      league: item.league || {},
      teams: {
        home: { id: typeof home === "object" ? home.id : null, name: homeName, logo: typeof home === "object" ? (home.logo || null) : null },
        away: { id: typeof away === "object" ? away.id : null, name: awayName, logo: typeof away === "object" ? (away.logo || null) : null }
      },
      goals: {
        home: score.home ?? item.goalsHome ?? null,
        away: score.away ?? item.goalsAway ?? null
      },
      score
    };
  }

  try {
    // The existing browser expects the legacy response envelope. Normalize
    // KickoffAPI v2 rows here so index.html does not need to be changed.
    if (isTeams) {
      const term = String(q.teams).trim().slice(0, 80).toLocaleLowerCase();
      if (term.length < 2) return res.status(200).json({ results: 0, response: [] });

      // v2 /teams supports pagination but not a name-search parameter.
      // Fetch one cached catalogue page, then filter locally.
      const body = await requestData("/teams", { limit: 2000 });
      const teams = getRows(body)
        .filter(team => String(team.name || "").toLocaleLowerCase().includes(term))
        .slice(0, 12)
        .map(team => ({
          team: { id: team.id, name: team.name, country: team.country || "", logo: team.logo || null }
        }));
      return res.status(200).json({ results: teams.length, response: teams });
    }

    if (isH2H) {
      // Prefer separate team1/team2 parameters so IDs are never split on a delimiter.
      // Accept KickoffAPI native team IDs and legacy numeric IDs.
      const validId = id => /^(?:tm_[A-Za-z0-9_-]+|[0-9]+)$/.test(String(id || ""));
      const team1 = String(q.team1 || "").trim();
      const team2 = String(q.team2 || "").trim();
      let params;
      if (team1 || team2) {
        if (!validId(team1) || !validId(team2) || team1 === team2) {
          return res.status(400).json({ error: "ID tim tidak valid. Pilih kedua klub dari hasil pencarian." });
        }
        params = { team1, team2, limit: 5 };
      } else {
        const ids = String(q.h2h || "").split("-");
        if (ids.length !== 2 || !ids.every(validId) || ids[0] === ids[1]) {
          return res.status(400).json({ error: "Format H2H tidak valid. Pilih kedua klub dari hasil pencarian." });
        }
        params = { h2h: ids.join("-"), limit: 5 };
      }
      const body = await requestData("/headtohead", params);
      const rows = getRows(body).map(normalizeFixture);
      return res.status(200).json({ results: rows.length, response: rows });
    }

    if (isLive) {
      const body = await requestData("/fixtures", { live: "all", limit: 200 });
      const rows = getRows(body).map(normalizeFixture);
      return res.status(200).json({ results: rows.length, response: rows, meta: body.meta || {} });
    }

    if (q.next) {
      const jakartaDate = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit"
      }).format(new Date());
      const start = new Date(jakartaDate + "T00:00:00Z");
      const from = new Date(start);
      from.setUTCDate(from.getUTCDate() + 1);
      const to = new Date(start);
      to.setUTCDate(to.getUTCDate() + 3);
      const body = await requestData("/fixtures", {
        from: from.toISOString().slice(0, 10),
        to: to.toISOString().slice(0, 10),
        limit: 200
      });
      const rows = getRows(body)
        .filter(item => ["NS", "TBD"].includes(item.status?.short))
        .map(normalizeFixture);
      return res.status(200).json({ get: "fixtures", results: rows.length, response: rows });
    }

    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(q.date || ""))
      ? String(q.date)
      : new Intl.DateTimeFormat("en-CA", {
          timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit"
        }).format(new Date());
    const body = await requestData("/fixtures", { date, limit: 200 });
    const rows = getRows(body).map(normalizeFixture);
    return res.status(200).json({ results: rows.length, response: rows, meta: body.meta || {} });
  } catch (error) {
    console.error("SPORT168 KickoffAPI error:", error.message, error.code || "");
    const status = error.status && error.status >= 400 && error.status < 600 ? error.status : 502;
    return res.status(status).json({
      error: error.message || "Gagal mengambil data pertandingan dari KickoffAPI.",
      code: error.code || undefined
    });
  }
};