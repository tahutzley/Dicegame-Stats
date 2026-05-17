import { useState, useCallback, useEffect } from "react";
import defaultCSV from "../beer_die.games.csv?raw";
import VisualizationsTab from "./Visualizations";

// ─── CSV PARSER ──────────────────────────────────────────────────────────────
// Handles quoted fields (including embedded JSON objects in history columns).
function parseCSVToRows(text) {
  const rows = [];
  let i = 0;
  const n = text.length;

  while (i < n) {
    const row = [];
    // Parse one full row
    while (i < n && text[i] !== "\n") {
      if (text[i] === '"') {
        // Quoted field — consume until closing unescaped quote
        i++;
        let field = "";
        while (i < n) {
          if (text[i] === '"') {
            if (i + 1 < n && text[i + 1] === '"') {
              field += '"';
              i += 2;
            } else {
              i++;
              break;
            }
          } else {
            field += text[i++];
          }
        }
        row.push(field);
        if (i < n && text[i] === ",") i++;
      } else {
        let field = "";
        while (i < n && text[i] !== "," && text[i] !== "\n") field += text[i++];
        row.push(field.replace(/\r$/, ""));
        if (i < n && text[i] === ",") i++;
      }
    }
    if (i < n && text[i] === "\n") i++;
    if (row.length > 1 || (row.length === 1 && row[0] !== "")) rows.push(row);
  }
  return rows;
}

function num(val) {
  const n = parseFloat(val);
  return isNaN(n) ? 0 : n;
}

// Debounced so 500 table cells don't thrash on every resize pixel
function useWindowWidth() {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    let t;
    const on = () => { clearTimeout(t); t = setTimeout(() => setWidth(window.innerWidth), 80); };
    window.addEventListener("resize", on);
    return () => { window.removeEventListener("resize", on); clearTimeout(t); };
  }, []);
  return width;
}

// ─── GAME DATA PARSER ────────────────────────────────────────────────────────
// Reads the flattened CSV export from the beer die app.
// Each row represents one completed game with 4 player stat columns per player.
//
// Stat columns used (taken verbatim from header — no inference):
//   gameState.teamA.players[0|1].stats.{miss,validHit,plunk,whiff,fail,catch}
//   gameState.teamB.players[0|1].stats.{miss,validHit,plunk,whiff,fail,catch}
//   gameState.{teamA,teamB}.score
//   gameState.winner  ("A" | "B" | "")
function parseGameCSV(csvText) {
  const warnings = [];
  const rows = parseCSVToRows(csvText.trim());

  if (rows.length < 2) {
    return { games: [], warnings: ["No data rows found in CSV"], totalRows: 0, validRows: 0, skippedRows: 0 };
  }

  const header = rows[0];
  // Build a lookup map: column name → index
  const idx = {};
  header.forEach((h, i) => { idx[h] = i; });

  // Required columns — if any are missing, warn immediately
  const REQUIRED = [
    "gameState.teamA.players[0].name",
    "gameState.teamA.players[1].name",
    "gameState.teamB.players[0].name",
    "gameState.teamB.players[1].name",
    "gameState.teamA.score",
    "gameState.teamB.score",
    "gameState.winner",
    "status",
  ];
  const missingCols = REQUIRED.filter(c => idx[c] === undefined);
  if (missingCols.length > 0) {
    warnings.push(`Missing required columns: ${missingCols.join(", ")}. Stats may be incomplete.`);
  }

  // Helper to safely read a cell
  const cell = (row, colName) => {
    const i = idx[colName];
    return i !== undefined ? (row[i] ?? "").trim() : "";
  };

  // Helper to read a numeric stat cell, defaulting to 0 if empty/missing
  const statNum = (row, col) => num(cell(row, col));

  // Build sorted list of timeline[X].type column entries once (reused per row)
  const timelineTypeCols = header
    .map((h, i) => ({ h, i }))
    .filter(({ h }) => /^timeline\[\d+\]\.type$/.test(h))
    .map(({ h, i }) => ({ n: parseInt(h.match(/\d+/)[0]), i }))
    .sort((a, b) => a.n - b.n);

  const games = [];
  const dataRows = rows.slice(1);
  let skippedRows = 0;

  dataRows.forEach((row, ri) => {
    const rowNum = ri + 2; // 1-based, accounting for header

    // Only process completed games
    const status = cell(row, "status");
    if (status && status !== "completed") {
      warnings.push(`Row ${rowNum}: status="${status}" — skipping (not completed)`);
      skippedRows++;
      return;
    }

    // Extract player names, normalize: trim whitespace + lowercase for matching key
    const makeName = (raw) => ({ display: raw.trim(), key: raw.trim().toLowerCase() });

    const a0name = makeName(cell(row, "gameState.teamA.players[0].name"));
    const a1name = makeName(cell(row, "gameState.teamA.players[1].name"));
    const b0name = makeName(cell(row, "gameState.teamB.players[0].name"));
    const b1name = makeName(cell(row, "gameState.teamB.players[1].name"));

    if (!a0name.key || !a1name.key || !b0name.key || !b1name.key) {
      warnings.push(`Row ${rowNum}: one or more player names are blank — skipping`);
      skippedRows++;
      return;
    }

    // Read per-player stats directly from the flattened CSV columns.
    // These are the final cumulative totals for the game (not deltas).
    const readStats = (prefix) => ({
      miss:      statNum(row, `${prefix}.stats.miss`),
      validHit:  statNum(row, `${prefix}.stats.validHit`),
      plunk:     statNum(row, `${prefix}.stats.plunk`),
      whiff:     statNum(row, `${prefix}.stats.whiff`),
      fail:      statNum(row, `${prefix}.stats.fail`),
      stay:      statNum(row, `${prefix}.stats.stay`),
      catch:     statNum(row, `${prefix}.stats.catch`),
      beerTotal: statNum(row, `${prefix}.stats.beerTotal`),
    });

    const winnerRaw = cell(row, "gameState.winner");
    // winner is "A" or "B"; empty/other → null (no winner recorded)
    const winner = winnerRaw === "A" ? "A" : winnerRaw === "B" ? "B" : null;

    // Compute per-player points from timeline throwResolution events.
    // Scoring: VALID_HIT uncaught=1, cupHit uncaught=2, PLUNK=3, fifaKick=0.5, fifaCatch=0.5.
    // Undo events are handled with a stack so reversed throws don't count.
    const slotPts = {};
    const fifaKickCounts = {};
    const fifaCatchCounts = {};
    const cupHitCounts = {};
    const undoStack = []; // each entry: { pts, kicks, catches, cupHits }
    for (const { n, i } of timelineTypeCols) {
      const type = row[i] ? row[i].trim() : "";
      if (!type) continue;
      if (type === "undo") {
        const last = undoStack.pop();
        if (last) {
          for (const [slot, pts] of Object.entries(last.pts))    slotPts[slot]        = (slotPts[slot]        || 0) - pts;
          for (const [slot, c] of Object.entries(last.kicks))    fifaKickCounts[slot] = (fifaKickCounts[slot] || 0) - c;
          for (const [slot, c] of Object.entries(last.catches))  fifaCatchCounts[slot]= (fifaCatchCounts[slot]|| 0) - c;
          for (const [slot, c] of Object.entries(last.cupHits))  cupHitCounts[slot]   = (cupHitCounts[slot]   || 0) - c;
        }
        continue;
      }
      if (type !== "throwResolution") continue;
      const offSlot    = cell(row, `timeline[${n}].offenseSlotId`);
      const offPts     = num(cell(row, `timeline[${n}].pointsAwarded.offense`));
      const defPts     = num(cell(row, `timeline[${n}].pointsAwarded.defense`));
      const fifaKicker = cell(row, `timeline[${n}].fifaKickerSlotId`);
      const fifaCatcher= cell(row, `timeline[${n}].fifaCatcherSlotId`);
      const defSlot    = cell(row, `timeline[${n}].defenseSlotId`);
      const cupHit     = cell(row, `timeline[${n}].cupHit`) === "true";
      const delta = { pts: {}, kicks: {}, catches: {}, cupHits: {} };
      if (offSlot && offPts > 0) delta.pts[offSlot] = (delta.pts[offSlot] || 0) + offPts;
      if (defPts > 0) {
        if (fifaKicker) {
          delta.pts[fifaKicker]   = (delta.pts[fifaKicker]   || 0) + defPts / 2;
          delta.kicks[fifaKicker] = (delta.kicks[fifaKicker] || 0) + 1;
        }
        if (fifaCatcher) {
          delta.pts[fifaCatcher]    = (delta.pts[fifaCatcher]    || 0) + defPts / 2;
          delta.catches[fifaCatcher]= (delta.catches[fifaCatcher]|| 0) + 1;
        }
        if (!fifaKicker && !fifaCatcher && defSlot)
          delta.pts[defSlot] = (delta.pts[defSlot] || 0) + defPts;
      }
      if (offSlot && cupHit) delta.cupHits[offSlot] = (delta.cupHits[offSlot] || 0) + 1;
      undoStack.push(delta);
      for (const [slot, pts] of Object.entries(delta.pts))    slotPts[slot]        = (slotPts[slot]        || 0) + pts;
      for (const [slot, c] of Object.entries(delta.kicks))    fifaKickCounts[slot] = (fifaKickCounts[slot] || 0) + c;
      for (const [slot, c] of Object.entries(delta.catches))  fifaCatchCounts[slot]= (fifaCatchCounts[slot]|| 0) + c;
      for (const [slot, c] of Object.entries(delta.cupHits))  cupHitCounts[slot]   = (cupHitCounts[slot]   || 0) + c;
    }

    const tsRaw = cell(row, "startedAt") || cell(row, "createdAt");
    const tsDate = tsRaw ? new Date(tsRaw) : null;

    games.push({
      id: cell(row, "_id") || `row-${rowNum}`,
      timestamp: tsDate && !isNaN(tsDate) ? tsDate : null,
      teamAScore: num(cell(row, "gameState.teamA.score")),
      teamBScore: num(cell(row, "gameState.teamB.score")),
      winner,
      // Each player: display name, normalized key for matching, team label, stats
      teamA: [
        { ...a0name, team: "A", stats: { ...readStats("gameState.teamA.players[0]"), pts: slotPts["A1"] || 0, fifaKicks: fifaKickCounts["A1"] || 0, fifaCatches: fifaCatchCounts["A1"] || 0, cupHits: cupHitCounts["A1"] || 0 } },
        { ...a1name, team: "A", stats: { ...readStats("gameState.teamA.players[1]"), pts: slotPts["A2"] || 0, fifaKicks: fifaKickCounts["A2"] || 0, fifaCatches: fifaCatchCounts["A2"] || 0, cupHits: cupHitCounts["A2"] || 0 } },
      ],
      teamB: [
        { ...b0name, team: "B", stats: { ...readStats("gameState.teamB.players[0]"), pts: slotPts["B1"] || 0, fifaKicks: fifaKickCounts["B1"] || 0, fifaCatches: fifaCatchCounts["B1"] || 0, cupHits: cupHitCounts["B1"] || 0 } },
        { ...b1name, team: "B", stats: { ...readStats("gameState.teamB.players[1]"), pts: slotPts["B2"] || 0, fifaKicks: fifaKickCounts["B2"] || 0, fifaCatches: fifaCatchCounts["B2"] || 0, cupHits: cupHitCounts["B2"] || 0 } },
      ],
    });
  });

  return {
    games,
    warnings,
    totalRows: dataRows.length,
    validRows: games.length,
    skippedRows,
  };
}

// ─── STATS AGGREGATION ───────────────────────────────────────────────────────

function computePlayerAggregates(games) {
  const map = new Map();

  const get = (player) => {
    if (!map.has(player.key)) {
      map.set(player.key, {
        display: player.display,
        gamesPlayed: 0, wins: 0, losses: 0,
        miss: 0, validHit: 0, plunk: 0, whiff: 0, fail: 0, catch: 0,
        beerTotal: 0, totalPoints: 0, fifaKicks: 0, fifaCatches: 0, cupHits: 0, stays: 0,
      });
    }
    return map.get(player.key);
  };

  for (const game of games) {
    for (const p of [...game.teamA, ...game.teamB]) {
      const agg = get(p);
      agg.gamesPlayed++;
      if (game.winner === p.team) agg.wins++;
      else if (game.winner !== null) agg.losses++;
      agg.miss      += p.stats.miss;
      agg.validHit  += p.stats.validHit;
      agg.plunk     += p.stats.plunk;
      agg.whiff     += p.stats.whiff;
      agg.fail      += p.stats.fail;
      agg.catch     += p.stats.catch;
      agg.beerTotal   += isNaN(p.stats.beerTotal) ? 0 : p.stats.beerTotal;
      agg.totalPoints += p.stats.pts;
      agg.fifaKicks   += p.stats.fifaKicks;
      agg.fifaCatches += p.stats.fifaCatches;
      agg.cupHits     += p.stats.cupHits;
      agg.stays       += p.stats.stay;
    }
  }

  // League-wide baselines for BDV
  const allAggs = [...map.values()];
  const lgTotalPts       = allAggs.reduce((s, a) => s + a.totalPoints, 0);
  const lgTotalFailWhiff = allAggs.reduce((s, a) => s + a.fail + a.whiff, 0);
  const lgTotalPlunkPts  = allAggs.reduce((s, a) => s + a.plunk * 3, 0);
  // Equal-weight average across players with 5+ games (prevents volume outliers skewing the baseline)
  const qualified = allAggs.filter(a => a.gamesPlayed >= 5);
  const nQ = qualified.length || 1;
  const lgSlugPct = qualified.reduce((s, a) => {
    const throws = a.miss + a.validHit + a.plunk;
    return s + (throws > 0 ? a.totalPoints / throws : 0);
  }, 0) / nQ;
  // Weighted defensive efficiency: fail counts 2x (touched + dropped > no-touch whiff)
  const lgDefEff = qualified.reduce((s, a) => {
    const wf = a.catch + a.fail * 2 + a.whiff;
    return s + (wf > 0 ? a.catch / wf : 0);
  }, 0) / nQ;
  // FIFA rates per game — kick is 2x more valuable than catch in BDV (kick enables the play)
  const lgFifaKickRate  = qualified.reduce((s, a) => s + (a.gamesPlayed > 0 ? a.fifaKicks  / a.gamesPlayed : 0), 0) / nQ;
  const lgFifaCatchRate = qualified.reduce((s, a) => s + (a.gamesPlayed > 0 ? a.fifaCatches / a.gamesPlayed : 0), 0) / nQ;
  // Avg pts per uncaught non-plunk throw — slightly above 1.0 due to cup touches (worth 2 pts)
  const lgPtsPerFailWhiff = lgTotalFailWhiff > 0
    ? (lgTotalPts - lgTotalPlunkPts) / lgTotalFailWhiff
    : 1;

  return allAggs.map(a => {
    const totalThrows    = a.miss + a.validHit + a.plunk;
    const totalFieldable = a.catch + a.fail + a.whiff;
    const weightedFieldable = a.catch + a.fail * 2 + a.whiff; // fails count 2x
    const slugPct = totalThrows       > 0 ? a.totalPoints / totalThrows       : 0;
    const defEff  = weightedFieldable > 0 ? a.catch       / weightedFieldable : 0;

    const offAboveAvg = (slugPct - lgSlugPct) * totalThrows;
    const defAboveAvg = (defEff  - lgDefEff)  * weightedFieldable * lgPtsPerFailWhiff;
    // FIFA: each play worth 1 pt of defensive credit; kick gets 2/3, catch gets 1/3
    const playerKickRate  = a.gamesPlayed > 0 ? a.fifaKicks  / a.gamesPlayed : 0;
    const playerCatchRate = a.gamesPlayed > 0 ? a.fifaCatches / a.gamesPlayed : 0;
    const fifaAboveAvg = ((playerKickRate - lgFifaKickRate) * (2 / 3)
                        + (playerCatchRate - lgFifaCatchRate) * (1 / 3)) * a.gamesPlayed;
    const bdv = offAboveAvg + defAboveAvg + fifaAboveAvg;

    return {
      ...a,
      totalThrows,
      ptsPerGame:  a.gamesPlayed > 0 ? a.totalPoints / a.gamesPlayed : null,
      bdv,
      bdvPerGame:  a.gamesPlayed > 0 ? bdv / a.gamesPlayed : null,
      winRate:  (a.wins + a.losses) > 0 ? a.wins / (a.wins + a.losses) : null,
      hitPct: totalThrows > 0 ? a.validHit / totalThrows : null,
      slugPct:     totalThrows    > 0 ? a.totalPoints       / totalThrows    : null,
      catchPct:    totalFieldable > 0 ? a.catch / totalFieldable : null,
      failPct:     totalFieldable > 0 ? a.fail  / totalFieldable : null,
      whiffPct:    totalFieldable > 0 ? a.whiff / totalFieldable : null,
    };
  });
}

// Build teammate pairing aggregates.
// A pairing = two players who were on the same team in a game.
function computePairingAggregates(games) {
  const map = new Map(); // sorted "a|b" key → aggregate

  for (const game of games) {
    const processPair = (p1, p2, team) => {
      const sorted = [p1.key, p2.key].sort();
      const key = sorted.join("|");
      if (!map.has(key)) {
        // Display names in same sorted order as key
        const names = p1.key <= p2.key
          ? [p1.display, p2.display]
          : [p2.display, p1.display];
        map.set(key, { names, gamesTogether: 0, winsTogether: 0, lossesTogether: 0 });
      }
      const agg = map.get(key);
      agg.gamesTogether++;
      // Both players on same team → same win/loss outcome
      if (game.winner === team) agg.winsTogether++;
      else if (game.winner !== null) agg.lossesTogether++;
    };
    processPair(game.teamA[0], game.teamA[1], "A");
    processPair(game.teamB[0], game.teamB[1], "B");
  }

  return [...map.values()].map(p => {
    const decided = p.winsTogether + p.lossesTogether;
    return {
      ...p,
      winRate:    decided > 0 ? p.winsTogether / decided : null,
      undefeated: decided > 0 && p.lossesTogether === 0,
      winless:    decided > 0 && p.winsTogether  === 0,
    };
  });
}

// ─── DISPLAY HELPERS ─────────────────────────────────────────────────────────
const pctStr  = (r) => r === null || isNaN(r) ? "—" : `${(r * 100).toFixed(1)}%`;
const slugStr = (r) => r === null || isNaN(r) ? "—" : r.toFixed(3);

// ─── COLOURS ─────────────────────────────────────────────────────────────────
const C = {
  bg:       "#0c0f14",
  surface:  "#141920",
  border:   "#1e2936",
  accent:   "#f0b429",   // amber/beer gold
  green:    "#38c96e",
  red:      "#f05a5a",
  blue:     "#4f9de0",
  indigo:   "#818cf8",
  purple:   "#a78bfa",
  muted:    "#4b5a6d",
  text:     "#d4dce9",
  subtext:  "#6b7e94",
};

const STYLES = {
  root: {
    minHeight: "100vh",
    background: C.bg,
    color: C.text,
    fontFamily: '"JetBrains Mono", "IBM Plex Mono", "Courier New", monospace',
    fontSize: "13px",
  },
  header: {
    background: `linear-gradient(180deg, #161d28 0%, #0c0f14 100%)`,
    borderBottom: `3px solid ${C.accent}`,
    padding: "18px 32px",
    display: "flex",
    alignItems: "center",
    gap: "14px",
  },
};

// ─── SORT HOOK ───────────────────────────────────────────────────────────────
function useSort(defaultField, defaultDir = "desc") {
  const [field, setField] = useState(defaultField);
  const [dir, setDir] = useState(defaultDir);
  const toggle = (f) => {
    if (f === field) setDir(d => d === "desc" ? "asc" : "desc");
    else { setField(f); setDir("desc"); }
  };
  const sort = (arr) => [...arr].sort((a, b) => {
    const av = a[field], bv = b[field];
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    const cmp = typeof av === "number" ? av - bv : String(av).localeCompare(String(bv));
    return dir === "desc" ? -cmp : cmp;
  });
  return { field, dir, toggle, sort };
}

// ─── REUSABLE TABLE HEADER CELL ──────────────────────────────────────────────
function TH({ label, field, sortState, align = "right", width }) {
  const mobile = useWindowWidth() < 640;
  const active = sortState.field === field;
  return (
    <th
      onClick={() => sortState.toggle(field)}
      style={{
        padding: mobile ? "5px 5px" : "6px 9px",
        textAlign: align,
        color: active ? C.accent : C.subtext,
        fontSize: mobile ? "9px" : "10px",
        letterSpacing: "0.12em",
        cursor: "pointer",
        userSelect: "none",
        whiteSpace: "nowrap",
        width,
        borderBottom: `2px solid ${active ? C.accent : C.border}`,
        background: "transparent",
      }}
    >
      {label}{active ? (sortState.dir === "desc" ? " ↓" : " ↑") : ""}
    </th>
  );
}

function TD({ value, color, bold, align = "right" }) {
  const mobile = useWindowWidth() < 640;
  return (
    <td style={{
      padding: mobile ? "5px 5px" : "6px 9px",
      textAlign: align,
      color: color || C.text,
      fontWeight: bold ? 700 : 400,
      whiteSpace: "nowrap",
      fontSize: mobile ? "12px" : "13px",
    }}>
      {value}
    </td>
  );
}

// ─── UPLOAD ZONE ─────────────────────────────────────────────────────────────
function UploadZone({ onFile, hasData }) {
  const mobile = useWindowWidth() < 640;
  const [dragging, setDragging] = useState(false);

  const handle = (file) => {
    if (file && file.name.endsWith(".csv")) {
      const r = new FileReader();
      r.onload = (e) => onFile(e.target.result);
      r.readAsText(file);
    }
  };

  return (
    <div
      onClick={() => document.getElementById("_bds_file")?.click()}
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => { e.preventDefault(); setDragging(false); handle(e.dataTransfer.files[0]); }}
      style={{
        border: `2px dashed ${dragging ? C.accent : C.border}`,
        borderRadius: "10px",
        padding: mobile ? "16px 14px" : "28px 24px",
        textAlign: "center",
        cursor: "pointer",
        background: dragging ? "rgba(240,180,41,0.04)" : "rgba(255,255,255,0.015)",
        transition: "all 0.18s",
        marginBottom: "20px",
      }}
    >
      <input
        id="_bds_file" type="file" accept=".csv"
        style={{ display: "none" }}
        onChange={(e) => handle(e.target.files?.[0])}
      />
      <div style={{ fontSize: "30px", marginBottom: "6px" }}>🍺</div>
      <div style={{ color: C.subtext, fontSize: "12px" }}>
        {hasData
          ? "✅ CSV loaded — click or drop to reload"
          : "Drop your beer die CSV here, or click to browse"}
      </div>
    </div>
  );
}

// ─── STAT CARDS ROW ──────────────────────────────────────────────────────────
function StatCards({ result, playerCount, pairingCount }) {
  const mobile = useWindowWidth() < 640;
  const cards = [
    { label: "TOTAL ROWS",   value: result.totalRows,  },
    { label: "VALID GAMES",  value: result.validRows,   accent: true },
    { label: "SKIPPED",      value: result.skippedRows, warn: result.skippedRows > 0 },
    { label: "PLAYERS",      value: playerCount         },
    { label: "PAIRINGS",     value: pairingCount        },
  ];
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginBottom: "16px" }}>
      {cards.map(c => (
        <div key={c.label} style={{
          background: C.surface,
          border: `1px solid ${c.accent ? C.accent : c.warn && c.value > 0 ? C.red : C.border}`,
          borderRadius: "8px",
          padding: mobile ? "8px 12px" : "12px 18px",
          minWidth: mobile ? "80px" : "100px",
          flex: mobile ? "1 1 0" : "0 0 auto",
        }}>
          <div style={{
            fontSize: mobile ? "20px" : "24px", fontWeight: 800,
            color: c.accent ? C.accent : c.warn && c.value > 0 ? C.red : C.text,
          }}>
            {c.value}
          </div>
          <div style={{ fontSize: "9px", color: C.subtext, letterSpacing: "0.12em", marginTop: "2px" }}>
            {c.label}
          </div>
        </div>
      ))}
    </div>
  );
}

// ─── PLAYERS TAB ─────────────────────────────────────────────────────────────
function PlayersTab({ players }) {
  const mobile = useWindowWidth() < 640;
  const [minGP, setMinGP] = useState(1);
  const sort = useSort("gamesPlayed");
  const GP_PRESETS = [1, 3, 5, 10, 20];
  const sorted = sort.sort(players.filter(p => p.gamesPlayed >= minGP));

  const cols = [
    // Identity
    { key: "display",     label: "PLAYER",  align: "left", width: mobile ? "90px" : "110px" },
    // Record
    { key: "gamesPlayed", label: "GP",      },
    { key: "wins",        label: "W",       },
    { key: "losses",      label: "L",       },
    { key: "winRate",     label: "WIN%",    },
    // Advanced composite (like +/- near top in NBA / WAR near top in MLB)
    { key: "bdv",         label: "BDV",     },
    { key: "bdvPerGame",  label: "BDV/G",   },
    // Offensive value
    { key: "totalPoints", label: "PTS",     },
    { key: "ptsPerGame",  label: "PTS/G",   },
    // Offensive counting
    { key: "totalThrows", label: "THROWS",  },
    { key: "validHit",    label: "HITS",    },
    { key: "cupHits",     label: "CUP",     },
    { key: "plunk",       label: "PLUNK",   },
    { key: "miss",        label: "MISS",    },
    { key: "stays",       label: "STAY",    },
    // Offensive rate
    { key: "hitPct",      label: "HIT%",    },
    { key: "slugPct",     label: "SLUG",    },
    // Defensive counting
    { key: "catch",       label: "CATCH",   },
    { key: "fail",        label: "FAIL",    },
    { key: "whiff",       label: "WHIFF",   },
    // Defensive rate
    { key: "catchPct",    label: "CATCH%",  },
    { key: "failPct",     label: "FAIL%",   },
    { key: "whiffPct",    label: "WHIFF%",  },
    // Misc
    { key: "beerTotal",   label: "BEERS",   },
    { key: "fifaKicks",   label: "FK",      },
    { key: "fifaCatches", label: "FC",      },
  ];

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "12px", flexWrap: "wrap" }}>
        <span style={{ fontSize: "10px", color: C.subtext, letterSpacing: "0.12em" }}>MIN GP</span>
        {GP_PRESETS.map(n => (
          <button
            key={n}
            onClick={() => setMinGP(n)}
            style={{
              padding: mobile ? "8px 14px" : "4px 10px",
              border: `1px solid ${minGP === n ? C.accent : C.border}`,
              borderRadius: "4px",
              background: minGP === n ? "rgba(240,180,41,0.12)" : "transparent",
              color: minGP === n ? C.accent : C.subtext,
              fontFamily: "inherit",
              fontSize: mobile ? "13px" : "11px",
              fontWeight: minGP === n ? 700 : 400,
              cursor: "pointer",
              letterSpacing: "0.05em",
              minHeight: mobile ? "44px" : "auto",
            }}
          >
            {n === 1 ? "ALL" : `${n}+`}
          </button>
        ))}
        <span style={{ fontSize: "10px", color: C.muted, marginLeft: "4px" }}>
          {sorted.length} player{sorted.length !== 1 ? "s" : ""}
        </span>
      </div>
      <div style={{ overflowX: "auto" }}>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead>
          <tr>
            {cols.map(c => (
              <TH key={c.key} field={c.key} label={c.label}
                align={c.align} width={c.width} sortState={sort} />
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((p, i) => (
            <tr key={p.display} style={{
              background: i % 2 === 0 ? "rgba(255,255,255,0.018)" : "transparent",
              borderBottom: `1px solid ${C.border}`,
            }}>
              {/* Identity */}
              <TD value={p.display} bold align="left" color={C.text} />
              {/* Record */}
              <TD value={p.gamesPlayed} color={C.subtext} />
              <TD value={p.wins}   color={C.green} />
              <TD value={p.losses} color={C.red}   />
              <TD value={pctStr(p.winRate)} color={C.accent} bold />
              {/* Advanced */}
              <TD value={p.bdv >= 0 ? "+" + p.bdv.toFixed(1) : p.bdv.toFixed(1)} color={p.bdv > 0 ? C.green : p.bdv < 0 ? C.red : C.subtext} bold />
              <TD value={p.bdvPerGame >= 0 ? "+" + p.bdvPerGame.toFixed(2) : p.bdvPerGame.toFixed(2)} color={p.bdvPerGame > 0 ? C.green : p.bdvPerGame < 0 ? C.red : C.subtext} />
              {/* Offensive value */}
              <TD value={Number.isInteger(p.totalPoints) ? p.totalPoints : p.totalPoints.toFixed(1)} color={C.accent} />
              <TD value={p.ptsPerGame === null ? "—" : (Number.isInteger(p.ptsPerGame) ? p.ptsPerGame : p.ptsPerGame.toFixed(1))} color={C.accent} />
              {/* Offensive counting */}
              <TD value={p.totalThrows} color={C.subtext} />
              <TD value={p.validHit}    color={C.blue}    />
              <TD value={p.cupHits}  color={C.indigo}  />
              <TD value={p.plunk}    color={C.purple}  />
              <TD value={p.miss}     color={C.subtext} />
              <TD value={p.stays}    color={C.subtext} />
              {/* Offensive rate */}
              <TD value={pctStr(p.hitPct)}   color={C.blue} bold />
              <TD value={slugStr(p.slugPct)} color={C.blue} bold />
              {/* Defensive counting */}
              <TD value={p.catch} color={C.green}   />
              <TD value={p.fail}  color={C.red}     />
              <TD value={p.whiff} color={C.subtext} />
              {/* Defensive rate */}
              <TD value={pctStr(p.catchPct)} color={C.green}   bold />
              <TD value={pctStr(p.failPct)}  color={C.red}          />
              <TD value={pctStr(p.whiffPct)} color={C.subtext}      />
              {/* Misc */}
              <TD value={isNaN(p.beerTotal) || p.beerTotal === 0 ? "0.0" : p.beerTotal.toFixed(1)} color={C.subtext} />
              {/* FIFA */}
              <TD value={p.fifaKicks}   color={C.accent} />
              <TD value={p.fifaCatches} color={C.green}  />
            </tr>
          ))}
        </tbody>
      </table>
      <Legend items={[
        { label: "BDV (Beer Die Value) = points above league average across offense, defense, and FIFA plays" },
        { label: "Offense: (your pts/throw − avg pts/throw) × throws   |   Defense: (your catch rate − avg catch rate) × opportunities, with fails penalized 2× over whiffs" },
        { label: "FIFA: (your kick rate − avg) × 2/3 pt + (your catch rate − avg) × 1/3 pt per game   |   BDV/G = BDV ÷ games played" },
      ]} />
      </div>
    </div>
  );
}

// ─── PAIRINGS TAB ────────────────────────────────────────────────────────────
function PairingsTab({ pairings }) {
  const mobile = useWindowWidth() < 640;
  const [minGP, setMinGP] = useState(1);
  const sort = useSort("gamesTogether");
  const GP_PRESETS = [1, 3, 5, 10, 20];
  const sorted = sort.sort(pairings.filter(p => p.gamesTogether >= minGP));

  const cols = [
    { key: "names",          label: "PAIRING",  align: "left" },
    { key: "gamesTogether",  label: "GP",       },
    { key: "winsTogether",   label: "W",        },
    { key: "lossesTogether", label: "L",        },
    { key: "winRate",        label: "WIN%",     },
  ];

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "12px", flexWrap: "wrap" }}>
        <span style={{ fontSize: "10px", color: C.subtext, letterSpacing: "0.12em" }}>MIN GP</span>
        {GP_PRESETS.map(n => (
          <button key={n} onClick={() => setMinGP(n)} style={{
            padding: mobile ? "8px 14px" : "4px 10px",
            border: `1px solid ${minGP === n ? C.accent : C.border}`,
            borderRadius: "4px",
            background: minGP === n ? "rgba(240,180,41,0.12)" : "transparent",
            color: minGP === n ? C.accent : C.subtext,
            fontFamily: "inherit",
            fontSize: mobile ? "13px" : "11px",
            fontWeight: minGP === n ? 700 : 400,
            cursor: "pointer",
            letterSpacing: "0.05em",
            minHeight: mobile ? "44px" : "auto",
          }}>{n === 1 ? "ALL" : `${n}+`}</button>
        ))}
        <span style={{ fontSize: "10px", color: C.muted, marginLeft: "4px" }}>
          {sorted.length} pairing{sorted.length !== 1 ? "s" : ""}
        </span>
      </div>
      <div style={{ overflowX: "auto" }}>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead>
          <tr>
            {cols.map(c => (
              <TH key={c.key} field={c.key} label={c.label}
                align={c.align} sortState={sort} />
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((p, i) => (
            <tr key={p.names.join("|")} style={{
              background: i % 2 === 0 ? "rgba(255,255,255,0.018)" : "transparent",
              borderBottom: `1px solid ${C.border}`,
            }}>
              <TD
                value={
                  <>
                    {p.names[0]} <span style={{ color: C.subtext }}>&</span> {p.names[1]}
                    {p.undefeated && (
                      <span title="Undefeated together" style={{
                        marginLeft: "6px", fontSize: "9px", color: C.accent,
                        fontWeight: 700, letterSpacing: "0.05em", verticalAlign: "middle",
                      }}>★</span>
                    )}
                    {p.winless && (
                      <span title="No wins together" style={{
                        marginLeft: "6px", fontSize: "9px", color: C.muted,
                        fontWeight: 700, letterSpacing: "0.05em", verticalAlign: "middle",
                      }}>✗</span>
                    )}
                  </>
                }
                align="left" bold
              />
              <TD value={p.gamesTogether}  color={C.subtext} />
              <TD value={p.winsTogether}   color={C.green}   />
              <TD value={p.lossesTogether} color={C.red}     />
              <TD value={pctStr(p.winRate)} color={C.accent} bold />
            </tr>
          ))}
        </tbody>
      </table>
      <Legend items={[
        { label: "A pairing = two players who shared the same team in a game" },
        { label: "WIN% = wins ÷ (wins+losses) as teammates" },
        { label: "★ = undefeated together   ✗ = no wins together" },
      ]} />
      </div>
    </div>
  );
}

function Legend({ items }) {
  const mobile = useWindowWidth() < 640;
  return (
    <div style={{ marginTop: "12px", display: "flex", flexDirection: "column", gap: "6px" }}>
      {items.map(it => (
        <span key={it.label} style={{ fontSize: mobile ? "11px" : "10px", color: C.subtext, letterSpacing: "0.03em", lineHeight: "1.5" }}>
          ✦ {it.label}
        </span>
      ))}
    </div>
  );
}

// ─── TAB BAR ─────────────────────────────────────────────────────────────────
function TabBar({ active, onChange, tabs }) {
  const mobile = useWindowWidth() < 640;
  return (
    <div style={{ display: "flex", gap: "4px", marginBottom: "18px", borderBottom: `1px solid ${C.border}` }}>
      {tabs.map(t => (
        <button
          key={t.id}
          onClick={() => onChange(t.id)}
          style={{
            flex: mobile ? "1 1 0" : "0 0 auto",
            padding: mobile ? "12px 10px 14px" : "8px 18px 10px",
            border: "none",
            borderBottom: active === t.id ? `3px solid ${C.accent}` : "3px solid transparent",
            background: "transparent",
            color: active === t.id ? C.accent : C.subtext,
            fontFamily: "inherit",
            fontSize: mobile ? "12px" : "11px",
            fontWeight: active === t.id ? 700 : 500,
            letterSpacing: "0.1em",
            cursor: "pointer",
            transition: "color 0.15s",
            textAlign: "center",
          }}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

// ─── ROOT APP ────────────────────────────────────────────────────────────────
export default function App() {
  const mobile = useWindowWidth() < 640;
  const [result, setResult]   = useState(() => parseGameCSV(defaultCSV));
  const [tab, setTab]         = useState("players");

  const handleCSV = useCallback((text) => {
    const parsed = parseGameCSV(text);
    setResult(parsed);
    setTab("players");
  }, []);

  // Derive aggregates only once per result
  const playerAggs  = result ? computePlayerAggregates(result.games)  : [];
  const pairingAggs = result ? computePairingAggregates(result.games) : [];

  return (
    <div style={STYLES.root}>
      {/* ── Header ── */}
      <div style={{ ...STYLES.header, padding: mobile ? "10px 14px" : "18px 32px" }}>
        <span style={{ fontSize: mobile ? "20px" : "26px" }}>🎲</span>
        <div>
          <div style={{ fontSize: mobile ? "15px" : "19px", fontWeight: 800, color: C.accent, letterSpacing: "0.08em" }}>
            BEER DIE STATS
          </div>
          <div style={{ fontSize: "10px", color: C.subtext, letterSpacing: "0.15em", marginTop: "1px" }}>
            LIVE STATS • DROP CSV TO RELOAD
          </div>
        </div>
      </div>

      <div style={{ padding: mobile ? "14px 10px" : "24px 32px" }}>

        {/* ── Upload ── */}
        <UploadZone onFile={handleCSV} hasData={!!result} />

        {/* ── Parse Summary ── */}
        {result && (
          <StatCards
            result={result}
            playerCount={playerAggs.length}
            pairingCount={pairingAggs.length}
          />
        )}

        {/* ── Warnings ── */}
        {result && result.warnings.length > 0 && (
          <details style={{ marginBottom: "18px" }}>
            <summary style={{
              cursor: "pointer", color: C.accent, fontSize: "12px",
              userSelect: "none", listStyle: "none",
            }}>
              ⚠️ {result.warnings.length} parsing notice{result.warnings.length > 1 ? "s" : ""} (click to expand)
            </summary>
            <div style={{
              background: "rgba(240,180,41,0.04)",
              border: `1px solid rgba(240,180,41,0.15)`,
              borderRadius: "8px",
              padding: "10px 14px",
              marginTop: "8px",
              maxHeight: "180px",
              overflowY: "auto",
            }}>
              {result.warnings.map((w, i) => (
                <div key={i} style={{ fontSize: "11px", color: C.subtext, padding: "2px 0" }}>→ {w}</div>
              ))}
            </div>
          </details>
        )}

        {/* ── Tabs + Content ── */}
        {result && result.validRows > 0 && (
          <>
            <TabBar
              active={tab}
              onChange={setTab}
              tabs={[
                { id: "players",  label: "PLAYER STATS"      },
                { id: "pairings", label: "TEAMMATE PAIRINGS"  },
                { id: "viz",      label: "VISUALIZATIONS"     },
              ]}
            />

            {tab === "players"  && <PlayersTab  players={playerAggs}   />}
            {tab === "pairings" && <PairingsTab pairings={pairingAggs} />}
            {tab === "viz"      && (
              <VisualizationsTab
                games={result.games}
                players={playerAggs}
                pairings={pairingAggs}
              />
            )}
          </>
        )}

        {/* ── Empty state ── */}
        {!result && (
          <div style={{ textAlign: "center", color: C.subtext, padding: "48px 0", fontSize: "13px" }}>
            Upload a CSV export from your beer die app to see stats.
          </div>
        )}
      </div>
    </div>
  );
}
