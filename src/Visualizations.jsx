import { useState, useMemo, useCallback } from "react";
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip,
  Legend, ResponsiveContainer, RadarChart, Radar, PolarGrid,
  PolarAngleAxis, PolarRadiusAxis, BarChart, Bar, Cell, ReferenceLine,
} from "recharts";

const C = {
  bg:      "#0c0f14",
  surface: "#141920",
  border:  "#1e2936",
  accent:  "#f0b429",
  green:   "#38c96e",
  red:     "#f05a5a",
  blue:    "#4f9de0",
  indigo:  "#818cf8",
  purple:  "#a78bfa",
  muted:   "#4b5a6d",
  text:    "#d4dce9",
  subtext: "#6b7e94",
};

const LINE_COLORS = [
  "#f0b429", // gold
  "#3b82f6", // blue
  "#ef4444", // red
  "#22c55e", // green
  "#a855f7", // purple
  "#f97316", // orange
  "#06b6d4", // cyan
  "#ec4899", // hot pink
  "#84cc16", // lime
  "#14b8a6", // teal
  "#fb7185", // rose
  "#8b5cf6", // violet
  "#0ea5e9", // sky
  "#d946ef", // fuchsia
  "#f59e0b", // amber
];

// ─── COMPUTATION ─────────────────────────────────────────────────────────────

function extractBaselines(playerAggs) {
  const qualified = playerAggs.filter(a => a.gamesPlayed >= 5);
  const nQ = qualified.length || 1;
  const lgTotalPts = playerAggs.reduce((s, a) => s + a.totalPoints, 0);
  const lgTotalPlunkPts = playerAggs.reduce((s, a) => s + a.plunk * 3, 0);
  const lgTotalFailWhiff = playerAggs.reduce((s, a) => s + a.fail + a.whiff, 0);
  const lgSlugPct = qualified.reduce((s, a) =>
    s + (a.totalThrows > 0 ? a.totalPoints / a.totalThrows : 0), 0) / nQ;
  const lgDefEff = qualified.reduce((s, a) => {
    const wf = a.catch + a.fail * 2 + a.whiff;
    return s + (wf > 0 ? a.catch / wf : 0);
  }, 0) / nQ;
  const lgFifaKickRate = qualified.reduce((s, a) =>
    s + (a.gamesPlayed > 0 ? a.fifaKicks / a.gamesPlayed : 0), 0) / nQ;
  const lgFifaCatchRate = qualified.reduce((s, a) =>
    s + (a.gamesPlayed > 0 ? a.fifaCatches / a.gamesPlayed : 0), 0) / nQ;
  const lgPtsPerFailWhiff = lgTotalFailWhiff > 0
    ? (lgTotalPts - lgTotalPlunkPts) / lgTotalFailWhiff : 1;
  return { lgSlugPct, lgDefEff, lgFifaKickRate, lgFifaCatchRate, lgPtsPerFailWhiff };
}

function buildPerGameSeries(games, baselines) {
  const { lgSlugPct, lgDefEff, lgFifaKickRate, lgFifaCatchRate, lgPtsPerFailWhiff } = baselines;
  const map = new Map();

  const sorted = [...games]
    .filter(g => g.timestamp)
    .sort((a, b) => a.timestamp - b.timestamp);

  for (const game of sorted) {
    for (const p of [...game.teamA, ...game.teamB]) {
      const s = p.stats;
      const throws = s.miss + s.validHit + s.plunk;
      const wf = s.catch + s.fail * 2 + s.whiff;
      const offAboveAvg = ((throws > 0 ? s.pts / throws : 0) - lgSlugPct) * throws;
      const defAboveAvg = ((wf > 0 ? s.catch / wf : 0) - lgDefEff) * wf * lgPtsPerFailWhiff;
      const fifaAboveAvg = (s.fifaKicks - lgFifaKickRate) * (2 / 3)
                         + (s.fifaCatches - lgFifaCatchRate) * (1 / 3);
      const bdv = offAboveAvg + defAboveAvg + fifaAboveAvg;
      if (!map.has(p.key)) map.set(p.key, { display: p.display, games: [] });
      map.get(p.key).games.push({ date: game.timestamp, bdv });
    }
  }
  return map;
}


function computeIntradayData(perGameSeries) {
  const result = new Map();

  for (const [key, { display, games }] of perGameSeries) {
    // Group this player's games by calendar day (local date string)
    const byDay = new Map();
    for (const g of games) {
      const dayStr = `${g.date.getFullYear()}-${g.date.getMonth()}-${g.date.getDate()}`;
      if (!byDay.has(dayStr)) byDay.set(dayStr, []);
      byDay.get(dayStr).push(g);
    }

    // For each day, sort by timestamp and assign intra-day position
    const posMap = new Map(); // position (1-based) -> [bdv, ...]
    for (const dayGames of byDay.values()) {
      const sorted = [...dayGames].sort((a, b) => a.date - b.date);
      sorted.forEach((g, i) => {
        const pos = i + 1;
        if (!posMap.has(pos)) posMap.set(pos, []);
        posMap.get(pos).push(g.bdv);
      });
    }

    const points = [...posMap.entries()]
      .sort(([a], [b]) => a - b)
      .map(([pos, bdvs]) => ({
        position: pos,
        avgBDV: +(bdvs.reduce((s, v) => s + v, 0) / bdvs.length).toFixed(2),
        count: bdvs.length,
      }));

    // Only include players who have at least some multi-game days (pos 2 exists)
    if (points.length >= 2) result.set(key, { display, points });
  }

  return result;
}

// ─── SHARED FILTER LEGEND ────────────────────────────────────────────────────
// Click a player to isolate; click again to add/remove; RESET to show all.

function FilterLegend({ payload, activeNames, onToggle, onReset }) {
  const allShown = activeNames.size === 0;
  return (
    <div style={{
      display: "flex", flexWrap: "wrap", gap: "4px",
      alignItems: "center", justifyContent: "center",
      paddingBottom: "10px",
    }}>
      {payload?.map(entry => {
        const isActive = allShown || activeNames.has(entry.value);
        return (
          <div
            key={entry.value}
            onClick={() => onToggle(entry.value)}
            style={{
              display: "flex", alignItems: "center", gap: "6px",
              cursor: "pointer",
              opacity: isActive ? 1 : 0.28,
              padding: "3px 9px",
              borderRadius: "4px",
              border: `1px solid ${isActive ? "rgba(255,255,255,0.12)" : "transparent"}`,
              background: isActive ? "rgba(255,255,255,0.05)" : "transparent",
              transition: "opacity 0.15s",
              userSelect: "none",
            }}
          >
            <svg width="18" height="10" style={{ flexShrink: 0 }}>
              <line x1="0" y1="5" x2="18" y2="5" stroke={entry.color} strokeWidth="2.5" strokeLinecap="round" />
              <circle cx="9" cy="5" r="3.5" fill={entry.color} />
            </svg>
            <span style={{ fontSize: "11px", color: C.text }}>{entry.value}</span>
          </div>
        );
      })}
      {!allShown && (
        <div
          onClick={onReset}
          style={{
            cursor: "pointer", padding: "3px 9px", borderRadius: "4px",
            border: `1px solid ${C.border}`, color: C.subtext,
            fontSize: "10px", letterSpacing: "0.08em", userSelect: "none",
          }}
        >
          RESET
        </div>
      )}
    </div>
  );
}

// ─── INTRA-DAY PERFORMANCE CURVE ─────────────────────────────────────────────

function IntradayChart({ perGameSeries, qualifiedKeys }) {
  const intradayData = useMemo(
    () => computeIntradayData(perGameSeries),
    [perGameSeries],
  );

  const lines = qualifiedKeys
    .map((key, i) => {
      const series = intradayData.get(key);
      if (!series) return null;
      return { key, display: series.display, points: series.points, color: LINE_COLORS[i % LINE_COLORS.length] };
    })
    .filter(Boolean);

  const [activeNames, setActiveNames] = useState(new Set());
  const handleToggle = useCallback(name => {
    setActiveNames(prev => {
      if (prev.size === 0) return new Set([name]);
      const next = new Set(prev);
      next.has(name) ? next.delete(name) : next.add(name);
      return next.size === 0 ? new Set() : next;
    });
  }, []);
  const handleReset = useCallback(() => setActiveNames(new Set()), []);

  const maxPos = Math.max(...lines.flatMap(l => l.points.map(p => p.position)), 2);

  const IntradayTooltip = ({ active, payload, label }) => {
    if (!active || !payload?.length) return null;
    return (
      <ChartTooltip>
        <div style={{ color: C.subtext, marginBottom: "4px" }}>Game #{label} of the day</div>
        {payload.map(e => (
          <div key={e.name} style={{ color: e.stroke }}>
            {e.name}: {e.value >= 0 ? "+" : ""}{e.value}
            <span style={{ color: C.muted, fontSize: "10px" }}> (n={e.payload.count})</span>
          </div>
        ))}
      </ChartTooltip>
    );
  };

  if (lines.length === 0) {
    return <div style={{ color: C.subtext, fontSize: "12px" }}>No players have enough multi-game day data yet.</div>;
  }

  return (
    <ResponsiveContainer width="100%" height={360}>
      <LineChart data={[]} margin={{ top: 8, right: 24, bottom: 20, left: 10 }}>
        <CartesianGrid strokeDasharray="3 3" stroke={C.border} />
        <XAxis
          dataKey="position"
          type="number"
          domain={[1, maxPos]}
          allowDuplicatedCategory={false}
          ticks={Array.from({ length: maxPos }, (_, i) => i + 1)}
          stroke={C.subtext}
          tick={{ fill: C.subtext, fontSize: 10 }}
          label={{ value: "Game # within same day", position: "insideBottom", offset: -8, fill: C.muted, fontSize: 9 }}
        />
        <YAxis
          stroke={C.subtext}
          tick={{ fill: C.subtext, fontSize: 10 }}
          tickFormatter={v => v >= 0 ? `+${v}` : `${v}`}
        />
        <ReferenceLine y={0} stroke={C.muted} strokeDasharray="4 4" />
        <Tooltip content={<IntradayTooltip />} />
        <Legend
          verticalAlign="top"
          payload={lines.map(l => ({ value: l.display, color: l.color, type: "line" }))}
          content={({ payload }) => (
            <FilterLegend payload={payload} activeNames={activeNames} onToggle={handleToggle} onReset={handleReset} />
          )}
        />
        {lines.map(l => (
          <Line
            key={l.key}
            hide={activeNames.size > 0 && !activeNames.has(l.display)}
            data={l.points}
            dataKey="avgBDV"
            name={l.display}
            stroke={l.color}
            dot={{ r: 3.5, fill: l.color, strokeWidth: 0 }}
            strokeWidth={2.5}
            type="monotone"
            isAnimationActive={false}
          />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}

// ─── SHARED UI ───────────────────────────────────────────────────────────────

function SectionHeader({ title }) {
  return (
    <div style={{
      fontSize: "11px", fontWeight: 700, letterSpacing: "0.15em",
      color: C.accent, borderBottom: `1px solid ${C.border}`,
      paddingBottom: "8px", marginBottom: "16px", marginTop: "36px",
    }}>
      {title}
    </div>
  );
}

function WindowSelector({ value, onChange }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "12px" }}>
      <span style={{ fontSize: "10px", color: C.subtext, letterSpacing: "0.1em" }}>WINDOW</span>
      {[5, 10, 15, 20].map(n => (
        <button key={n} onClick={() => onChange(n)} style={{
          padding: "3px 9px",
          border: `1px solid ${value === n ? C.accent : C.border}`,
          borderRadius: "4px",
          background: value === n ? "rgba(240,180,41,0.12)" : "transparent",
          color: value === n ? C.accent : C.subtext,
          fontFamily: "inherit", fontSize: "11px",
          fontWeight: value === n ? 700 : 400, cursor: "pointer",
        }}>{n}G</button>
      ))}
    </div>
  );
}

function PlayerSelect({ label, value, onChange, players, exclude }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
      {label && <span style={{ fontSize: "10px", color: C.subtext, letterSpacing: "0.1em" }}>{label}</span>}
      <select
        value={value}
        onChange={e => onChange(e.target.value)}
        style={{
          background: C.surface, color: C.text,
          border: `1px solid ${C.border}`, borderRadius: "4px",
          padding: "5px 8px", fontFamily: "inherit", fontSize: "12px", cursor: "pointer",
        }}
      >
        {players.filter(p => p.display !== exclude).map(p => (
          <option key={p.display} value={p.display}>{p.display}</option>
        ))}
      </select>
    </div>
  );
}

function ChartTooltip({ children }) {
  return (
    <div style={{
      background: C.surface, border: `1px solid ${C.border}`,
      borderRadius: "6px", padding: "8px 12px", fontSize: "11px",
    }}>
      {children}
    </div>
  );
}

// ─── ROLLING BDV CHART ───────────────────────────────────────────────────────

function RecentBDVChart({ perGameSeries, qualifiedKeys }) {
  const [window, setWindow] = useState(5);

  const lines = useMemo(() => (
    qualifiedKeys
      .map((key, i) => {
        const series = perGameSeries.get(key);
        if (!series || series.games.length === 0) return null;
        const lastN = series.games.slice(-window);
        return {
          key,
          display: series.display,
          points: lastN.map((g, j) => ({ gameNum: j + 1, bdvG: +g.bdv.toFixed(2) })),
          color: LINE_COLORS[i % LINE_COLORS.length],
        };
      })
      .filter(Boolean)
  ), [perGameSeries, qualifiedKeys, window]);

  const [activeNames, setActiveNames] = useState(new Set());
  const handleToggle = useCallback(name => {
    setActiveNames(prev => {
      if (prev.size === 0) return new Set([name]);
      const next = new Set(prev);
      next.has(name) ? next.delete(name) : next.add(name);
      return next.size === 0 ? new Set() : next;
    });
  }, []);
  const handleReset = useCallback(() => setActiveNames(new Set()), []);

  const RecentTooltip = ({ active, payload, label }) => {
    if (!active || !payload?.length) return null;
    return (
      <ChartTooltip>
        <div style={{ color: C.subtext, marginBottom: "4px" }}>Game {label} of last {window}</div>
        {payload.map(e => (
          <div key={e.name} style={{ color: e.stroke }}>
            {e.name}: {e.value >= 0 ? "+" : ""}{e.value}
          </div>
        ))}
      </ChartTooltip>
    );
  };

  if (lines.length === 0) {
    return <div style={{ color: C.subtext, fontSize: "12px" }}>No timestamp data available.</div>;
  }

  return (
    <div>
      <WindowSelector value={window} onChange={setWindow} />
      <ResponsiveContainer width="100%" height={360}>
        <LineChart data={[]} margin={{ top: 8, right: 24, bottom: 20, left: 10 }}>
          <CartesianGrid strokeDasharray="3 3" stroke={C.border} />
          <XAxis
            dataKey="gameNum"
            type="number"
            domain={[1, window]}
            allowDuplicatedCategory={false}
            stroke={C.subtext}
            tick={{ fill: C.subtext, fontSize: 10 }}
            tickCount={window}
            label={{ value: "← older    newer →", position: "insideBottom", offset: -8, fill: C.muted, fontSize: 9 }}
          />
          <YAxis
            stroke={C.subtext}
            tick={{ fill: C.subtext, fontSize: 10 }}
            tickFormatter={v => v >= 0 ? `+${v}` : `${v}`}
          />
          <ReferenceLine y={0} stroke={C.muted} strokeDasharray="4 4" />
          <Tooltip content={<RecentTooltip />} />
          <Legend
            verticalAlign="top"
            payload={lines.map(l => ({ value: l.display, color: l.color, type: "line" }))}
            content={({ payload }) => (
              <FilterLegend payload={payload} activeNames={activeNames} onToggle={handleToggle} onReset={handleReset} />
            )}
          />
          {lines.map(l => (
            <Line
              key={l.key}
              hide={activeNames.size > 0 && !activeNames.has(l.display)}
              data={l.points}
              dataKey="bdvG"
              name={l.display}
              stroke={l.color}
              dot={{ r: 3.5, fill: l.color, strokeWidth: 0 }}
              strokeWidth={2.5}
              type="monotone"
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

// ─── BDV BAR CHART ───────────────────────────────────────────────────────────

function BDVBarChart({ players }) {
  const [mode, setMode] = useState("bdv");

  const data = [...players]
    .sort((a, b) => (b[mode] ?? 0) - (a[mode] ?? 0))
    .map(p => ({
      display: p.display,
      value: +(p[mode] ?? 0).toFixed(mode === "bdv" ? 1 : 2),
    }));

  // Symmetric domain keeps x=0 at the same visual position in both modes
  const maxAbs = Math.max(...data.map(d => Math.abs(d.value)), 0.1);
  const pad = maxAbs * 0.12;
  const domain = [-(maxAbs + pad), maxAbs + pad];

  const modeLabel = mode === "bdv" ? "BDV" : "BDV/G";

  const BDVTooltip = ({ active, payload }) => {
    if (!active || !payload?.length) return null;
    const v = payload[0].value;
    return (
      <ChartTooltip>
        <div style={{ color: C.text, fontWeight: 700, marginBottom: "2px" }}>
          {payload[0].payload.display}
        </div>
        <div style={{ color: v >= 0 ? C.green : C.red }}>
          {modeLabel}: {v >= 0 ? "+" : ""}{v}
        </div>
      </ChartTooltip>
    );
  };

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "12px" }}>
        {["bdv", "bdvPerGame"].map(m => (
          <button key={m} onClick={() => setMode(m)} style={{
            padding: "3px 10px",
            border: `1px solid ${mode === m ? C.accent : C.border}`,
            borderRadius: "4px",
            background: mode === m ? "rgba(240,180,41,0.12)" : "transparent",
            color: mode === m ? C.accent : C.subtext,
            fontFamily: "inherit", fontSize: "11px",
            fontWeight: mode === m ? 700 : 400, cursor: "pointer",
          }}>{m === "bdv" ? "BDV" : "BDV/G"}</button>
        ))}
      </div>
      <ResponsiveContainer width="100%" height={Math.max(180, data.length * 28 + 20)}>
        <BarChart data={data} layout="vertical" margin={{ top: 4, right: 40, bottom: 4, left: 64 }}>
          <CartesianGrid strokeDasharray="3 3" stroke={C.border} horizontal={false} />
          <XAxis
            type="number"
            domain={domain}
            stroke={C.subtext}
            tick={{ fill: C.subtext, fontSize: 10 }}
            tickFormatter={v => v >= 0 ? `+${v.toFixed(mode === "bdv" ? 0 : 1)}` : v.toFixed(mode === "bdv" ? 0 : 1)}
          />
          <YAxis
            type="category"
            dataKey="display"
            stroke={C.subtext}
            tick={{ fill: C.text, fontSize: 11 }}
            width={60}
          />
          <ReferenceLine x={0} stroke={C.muted} />
          <Tooltip content={<BDVTooltip />} cursor={{ fill: "rgba(255,255,255,0.04)" }} />
          <Bar dataKey="value" radius={[0, 3, 3, 0]} maxBarSize={20}>
            {data.map((entry, i) => (
              <Cell key={i} fill={entry.value >= 0 ? C.green : C.red} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

// ─── HOT HAND LEADERBOARD ────────────────────────────────────────────────────

function HotHandLeaderboard({ perGameSeries, qualifiedKeys }) {
  const [window, setWindow] = useState(5);

  const ranked = useMemo(() => (
    qualifiedKeys
      .map(key => {
        const series = perGameSeries.get(key);
        if (!series || series.games.length === 0) return null;
        const last = series.games.slice(-window);
        const bdvG = last.length > 0
          ? +(last.reduce((s, g) => s + g.bdv, 0) / last.length).toFixed(2) : 0;
        return { key, display: series.display, bdvG, lastN: last.length };
      })
      .filter(Boolean)
      .sort((a, b) => b.bdvG - a.bdvG)
  ), [perGameSeries, qualifiedKeys, window]);

  // Scale bar width: find max abs value for proportional display
  const maxAbs = Math.max(...ranked.map(r => Math.abs(r.bdvG)), 0.01);

  return (
    <div>
      <WindowSelector value={window} onChange={setWindow} />
      <div style={{ display: "flex", flexDirection: "column", gap: "5px", maxWidth: "560px" }}>
        {ranked.map((p, i) => {
          const hot = p.bdvG >= 0;
          const barPct = Math.min(45, (Math.abs(p.bdvG) / maxAbs) * 45);
          return (
            <div key={p.key} style={{
              display: "flex", alignItems: "center", gap: "10px",
              background: C.surface, border: `1px solid ${C.border}`,
              borderRadius: "6px", padding: "7px 12px",
            }}>
              <span style={{ width: "22px", color: C.muted, fontSize: "11px", flexShrink: 0 }}>
                #{i + 1}
              </span>
              <span style={{ flex: 1, color: C.text, fontSize: "12px", fontWeight: 600, minWidth: "70px" }}>
                {p.display}
              </span>
              <span style={{ fontSize: "10px", color: C.subtext, flexShrink: 0 }}>
                last {p.lastN}g
              </span>
              {/* Diverging mini bar */}
              <div style={{ position: "relative", width: "100px", height: "14px", flexShrink: 0 }}>
                <div style={{
                  position: "absolute", left: "50%", top: 0,
                  width: "1px", height: "100%", background: C.muted,
                }} />
                <div style={{
                  position: "absolute",
                  top: "2px", height: "10px",
                  borderRadius: "2px",
                  background: hot ? C.green : C.red,
                  opacity: 0.8,
                  ...(hot
                    ? { left: "50%", width: `${barPct}%` }
                    : { right: "50%", width: `${barPct}%` }),
                }} />
              </div>
              <span style={{
                width: "50px", textAlign: "right", flexShrink: 0,
                color: hot ? C.green : C.red,
                fontSize: "12px", fontWeight: 700,
              }}>
                {p.bdvG >= 0 ? "+" : ""}{p.bdvG}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── PLAYER RADAR ────────────────────────────────────────────────────────────

function PlayerRadarChart({ players }) {
  const [selected, setSelected] = useState(players[0]?.display ?? "");
  const player = players.find(p => p.display === selected);

  const { radarData, leagueAvgs } = useMemo(() => {
    const withFifa = players.map(p => ({
      ...p,
      fifaPerGame: p.gamesPlayed > 0 ? (p.fifaKicks + p.fifaCatches) / p.gamesPlayed : 0,
    }));
    const METRICS = [
      { key: "slugPct",    label: "Offense",  fmt: v => v.toFixed(3) },
      { key: "hitPct",     label: "Hit%",     fmt: v => (v * 100).toFixed(1) + "%" },
      { key: "catchPct",   label: "Defense",  fmt: v => (v * 100).toFixed(1) + "%" },
      { key: "winRate",    label: "Win%",     fmt: v => (v * 100).toFixed(1) + "%" },
      { key: "fifaPerGame",label: "FIFA/G",   fmt: v => v.toFixed(2) },
      { key: "bdvPerGame", label: "BDV/G",    fmt: v => (v >= 0 ? "+" : "") + v.toFixed(2) },
    ];

    const playerWithFifa = player
      ? { ...player, fifaPerGame: player.gamesPlayed > 0 ? (player.fifaKicks + player.fifaCatches) / player.gamesPlayed : 0 }
      : null;

    const data = METRICS.map(({ key, label, fmt }) => {
      const vals = withFifa.map(p => p[key] ?? 0).filter(v => v !== null).sort((a, b) => a - b);
      const pVal = playerWithFifa?.[key] ?? 0;
      const rank = vals.filter(v => v < pVal).length;
      const pct = vals.length > 1 ? Math.round((rank / (vals.length - 1)) * 100) : 50;
      return { metric: label, value: pct, raw: fmt(pVal) };
    });

    // League averages for sidebar
    const avgs = METRICS.map(({ key, label, fmt }) => {
      const vals = withFifa.map(p => p[key] ?? 0).filter(v => v !== null);
      const avg = vals.length > 0 ? vals.reduce((s, v) => s + v, 0) / vals.length : 0;
      return { label, avg: fmt(avg) };
    });

    return { radarData: data, leagueAvgs: avgs };
  }, [player, players]);

  const RadarTooltip = ({ active, payload }) => {
    if (!active || !payload?.length) return null;
    const d = payload[0].payload;
    return (
      <ChartTooltip>
        <div style={{ color: C.text, fontWeight: 700 }}>{d.metric}</div>
        <div style={{ color: C.accent }}>{d.value}th percentile</div>
        <div style={{ color: C.subtext }}>{d.raw}</div>
      </ChartTooltip>
    );
  };

  return (
    <div>
      <div style={{ marginBottom: "16px" }}>
        <PlayerSelect label="PLAYER" value={selected} onChange={setSelected} players={players} />
      </div>
      {player && (
        <div style={{ display: "flex", gap: "32px", flexWrap: "wrap", alignItems: "flex-start" }}>
          <div style={{ width: "300px", flexShrink: 0 }}>
            <ResponsiveContainer width="100%" height={260}>
              <RadarChart data={radarData} cx="50%" cy="50%" outerRadius="72%">
                <PolarGrid stroke={C.border} />
                <PolarAngleAxis
                  dataKey="metric"
                  tick={{ fill: C.subtext, fontSize: 10, fontFamily: "inherit" }}
                />
                <PolarRadiusAxis domain={[0, 100]} tick={false} axisLine={false} />
                <Radar
                  dataKey="value"
                  fill={C.accent}
                  fillOpacity={0.22}
                  stroke={C.accent}
                  strokeWidth={2}
                />
                <Tooltip content={<RadarTooltip />} />
              </RadarChart>
            </ResponsiveContainer>
          </div>
          {/* Percentile bars + league avg */}
          <div style={{ flex: 1, minWidth: "200px", display: "flex", flexDirection: "column", gap: "10px" }}>
            {radarData.map((d, i) => (
              <div key={d.metric}>
                <div style={{
                  display: "flex", justifyContent: "space-between",
                  fontSize: "11px", marginBottom: "4px",
                }}>
                  <span style={{ color: C.subtext }}>{d.metric}</span>
                  <div style={{ display: "flex", gap: "12px" }}>
                    <span style={{ color: C.muted, fontSize: "10px" }}>
                      lg avg {leagueAvgs[i]?.avg}
                    </span>
                    <span style={{ color: C.text, fontWeight: 600 }}>{d.raw}</span>
                    <span style={{ color: C.accent, minWidth: "32px", textAlign: "right" }}>
                      {d.value}th
                    </span>
                  </div>
                </div>
                <div style={{ height: "5px", background: C.border, borderRadius: "3px" }}>
                  <div style={{
                    height: "100%",
                    width: `${d.value}%`,
                    background: d.value >= 70 ? C.green : d.value >= 35 ? C.accent : C.red,
                    borderRadius: "3px",
                    transition: "width 0.35s",
                  }} />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── HEAD-TO-HEAD ─────────────────────────────────────────────────────────────

function H2HPanel({ games, players, pairings }) {
  const [nameA, setNameA] = useState(players[0]?.display ?? "");
  const [nameB, setNameB] = useState(players[1]?.display ?? "");

  const { h2hStats, teammateRecord, careerComp, h2hComp } = useMemo(() => {
    if (!nameA || !nameB || nameA === nameB)
      return { h2hStats: null, teammateRecord: null, careerComp: null, h2hComp: null };

    const keyA = nameA.toLowerCase();
    const keyB = nameB.toLowerCase();
    const pA = players.find(p => p.display === nameA);
    const pB = players.find(p => p.display === nameB);
    if (!pA || !pB) return { h2hStats: null, teammateRecord: null, careerComp: null, h2hComp: null };

    let winsA = 0, winsB = 0, ties = 0, count = 0;
    let ptsA = 0, ptsB = 0;
    // raw stat totals for H2H-only rates
    let hitsA = 0, missA = 0, plunkA = 0, catchA = 0, failA = 0, whiffA = 0;
    let hitsB = 0, missB = 0, plunkB = 0, catchB = 0, failB = 0, whiffB = 0;

    for (const game of games) {
      const aTeam = game.teamA.some(p => p.key === keyA) ? "A"
                  : game.teamB.some(p => p.key === keyA) ? "B" : null;
      const bTeam = game.teamA.some(p => p.key === keyB) ? "A"
                  : game.teamB.some(p => p.key === keyB) ? "B" : null;
      if (!aTeam || !bTeam || aTeam === bTeam) continue;

      const gA = [...game.teamA, ...game.teamB].find(p => p.key === keyA);
      const gB = [...game.teamA, ...game.teamB].find(p => p.key === keyB);
      if (!gA || !gB) continue;

      count++;
      if (game.winner === aTeam) winsA++;
      else if (game.winner === bTeam) winsB++;
      else ties++;

      ptsA += gA.stats.pts;   ptsB += gB.stats.pts;
      hitsA += gA.stats.validHit; missA += gA.stats.miss; plunkA += gA.stats.plunk;
      catchA += gA.stats.catch;   failA += gA.stats.fail;  whiffA += gA.stats.whiff;
      hitsB += gB.stats.validHit; missB += gB.stats.miss; plunkB += gB.stats.plunk;
      catchB += gB.stats.catch;   failB += gB.stats.fail;  whiffB += gB.stats.whiff;
    }

    const throwsA = hitsA + missA + plunkA;
    const throwsB = hitsB + missB + plunkB;
    const fieldA  = catchA + failA + whiffA;
    const fieldB  = catchB + failB + whiffB;

    const avgPtsA = count > 0 ? +(ptsA / count).toFixed(1) : 0;
    const avgPtsB = count > 0 ? +(ptsB / count).toFixed(1) : 0;

    // Teammate record from pairings
    const pairKey = [keyA, keyB].sort().join("|");
    const tm = pairings.find(p => {
      const k = [p.names[0].toLowerCase(), p.names[1].toLowerCase()].sort().join("|");
      return k === pairKey;
    });

    const careerComp = [
      { label: "BDV",    a: pA.bdv,        b: pB.bdv,        fmt: v => (v >= 0 ? "+" : "") + v.toFixed(1) },
      { label: "BDV/G",  a: pA.bdvPerGame, b: pB.bdvPerGame, fmt: v => v === null ? "—" : (v >= 0 ? "+" : "") + v.toFixed(2) },
      { label: "SLUG",   a: pA.slugPct,    b: pB.slugPct,    fmt: v => v === null ? "—" : v.toFixed(3) },
      { label: "CATCH%", a: pA.catchPct,   b: pB.catchPct,   fmt: v => v === null ? "—" : (v * 100).toFixed(1) + "%" },
      { label: "HIT%",   a: pA.hitPct,     b: pB.hitPct,     fmt: v => v === null ? "—" : (v * 100).toFixed(1) + "%" },
    ];

    const h2hComp = count > 0 ? [
      { label: "AVG PTS", a: avgPtsA,                                      b: avgPtsB,                                      fmt: v => v.toFixed(1) },
      { label: "SLUG",    a: throwsA > 0 ? ptsA / throwsA : null,          b: throwsB > 0 ? ptsB / throwsB : null,          fmt: v => v === null ? "—" : v.toFixed(3) },
      { label: "HIT%",    a: throwsA > 0 ? hitsA / throwsA : null,         b: throwsB > 0 ? hitsB / throwsB : null,         fmt: v => v === null ? "—" : (v * 100).toFixed(1) + "%" },
      { label: "CATCH%",  a: fieldA  > 0 ? catchA / fieldA : null,         b: fieldB  > 0 ? catchB / fieldB : null,         fmt: v => v === null ? "—" : (v * 100).toFixed(1) + "%" },
    ] : null;

    return {
      h2hStats: { count, winsA, winsB, ties, avgPtsA, avgPtsB },
      teammateRecord: tm || null,
      careerComp,
      h2hComp,
    };
  }, [nameA, nameB, games, players, pairings]);

  return (
    <div>
      <div style={{ display: "flex", gap: "16px", marginBottom: "24px", flexWrap: "wrap", alignItems: "center" }}>
        <PlayerSelect label="PLAYER A" value={nameA} onChange={setNameA} players={players} exclude={nameB} />
        <span style={{ color: C.muted, fontSize: "13px" }}>vs</span>
        <PlayerSelect label="PLAYER B" value={nameB} onChange={setNameB} players={players} exclude={nameA} />
      </div>

      {nameA === nameB && (
        <div style={{ color: C.subtext, fontSize: "12px" }}>Select two different players.</div>
      )}

      {h2hStats && (
        <>
          {/* Stat cards */}
          <div style={{ display: "flex", gap: "10px", marginBottom: "18px", flexWrap: "wrap" }}>
            {[
              { label: "H2H GAMES",       value: h2hStats.count,   color: C.text    },
              { label: `${nameA} WINS`,   value: h2hStats.winsA,   color: C.green   },
              { label: `${nameB} WINS`,   value: h2hStats.winsB,   color: C.red     },
              { label: `${nameA} AVG PTS`,value: h2hStats.avgPtsA, color: C.accent  },
              { label: `${nameB} AVG PTS`,value: h2hStats.avgPtsB, color: C.accent  },
              ...(teammateRecord ? [{
                label: "AS TEAMMATES",
                value: `${teammateRecord.winsTogether}-${teammateRecord.lossesTogether}`,
                color: C.blue,
              }] : []),
            ].map(c => (
              <div key={c.label} style={{
                background: C.surface, border: `1px solid ${C.border}`,
                borderRadius: "8px", padding: "10px 14px", minWidth: "80px",
              }}>
                <div style={{ fontSize: "18px", fontWeight: 800, color: c.color }}>{c.value}</div>
                <div style={{ fontSize: "9px", color: C.subtext, letterSpacing: "0.1em", marginTop: "2px" }}>
                  {c.label}
                </div>
              </div>
            ))}
          </div>

          {/* Win distribution bar */}
          {h2hStats.count > 0 && (h2hStats.winsA + h2hStats.winsB + h2hStats.ties) > 0 && (
            <div style={{ marginBottom: "24px" }}>
              <div style={{ fontSize: "10px", color: C.subtext, letterSpacing: "0.1em", marginBottom: "6px" }}>
                H2H WIN DISTRIBUTION
              </div>
              <div style={{ display: "flex", height: "26px", borderRadius: "4px", overflow: "hidden", gap: "1px" }}>
                {h2hStats.winsA > 0 && (
                  <div style={{
                    flex: h2hStats.winsA, background: C.green,
                    display: "flex", alignItems: "center", justifyContent: "center",
                    fontSize: "10px", color: "#000", fontWeight: 700, minWidth: "30px",
                  }}>{nameA} {h2hStats.winsA}</div>
                )}
                {h2hStats.ties > 0 && (
                  <div style={{
                    flex: h2hStats.ties, background: C.muted,
                    display: "flex", alignItems: "center", justifyContent: "center",
                    fontSize: "10px", color: C.text, fontWeight: 700, minWidth: "24px",
                  }}>T {h2hStats.ties}</div>
                )}
                {h2hStats.winsB > 0 && (
                  <div style={{
                    flex: h2hStats.winsB, background: C.red,
                    display: "flex", alignItems: "center", justifyContent: "center",
                    fontSize: "10px", color: "#fff", fontWeight: 700, minWidth: "30px",
                  }}>{h2hStats.winsB} {nameB}</div>
                )}
              </div>
            </div>
          )}

          {/* Stat comparisons — career alongside H2H-only */}
          {(() => {
            const CompColumn = ({ title, rows }) => (
              <div style={{ flex: 1, minWidth: "220px" }}>
                <div style={{ fontSize: "10px", color: C.subtext, letterSpacing: "0.1em", marginBottom: "12px" }}>
                  {title}
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                  {rows.map(s => {
                    const aWins = s.a !== null && s.b !== null && s.a > s.b;
                    const bWins = s.a !== null && s.b !== null && s.b > s.a;
                    const aAbs  = Math.max(0, s.a ?? 0);
                    const bAbs  = Math.max(0, s.b ?? 0);
                    const total = aAbs + bAbs;
                    return (
                      <div key={s.label}>
                        <div style={{
                          display: "flex", justifyContent: "space-between",
                          alignItems: "center", fontSize: "11px", marginBottom: "5px",
                        }}>
                          <span style={{ color: aWins ? C.green : C.text, fontWeight: aWins ? 700 : 400 }}>
                            {s.fmt(s.a ?? 0)}
                          </span>
                          <span style={{ color: C.subtext, fontSize: "10px", letterSpacing: "0.1em" }}>
                            {s.label}
                          </span>
                          <span style={{ color: bWins ? C.red : C.text, fontWeight: bWins ? 700 : 400 }}>
                            {s.fmt(s.b ?? 0)}
                          </span>
                        </div>
                        {total > 0 && (
                          <div style={{ position: "relative", height: "5px", borderRadius: "3px", background: C.border }}>
                            <div style={{
                              position: "absolute", left: 0, top: 0, bottom: 0,
                              width: `${(aAbs / total) * 100}%`,
                              background: C.green, opacity: aWins ? 1 : 0.45,
                              borderRadius: "3px 0 0 3px",
                            }} />
                            <div style={{
                              position: "absolute", right: 0, top: 0, bottom: 0,
                              width: `${(bAbs / total) * 100}%`,
                              background: C.red, opacity: bWins ? 1 : 0.45,
                              borderRadius: "0 3px 3px 0",
                            }} />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );

            return (
              <div style={{ display: "flex", gap: "40px", flexWrap: "wrap", alignItems: "flex-start" }}>
                <CompColumn title="CAREER STATS" rows={careerComp} />
                {h2hComp && (
                  <>
                    <div style={{ width: "1px", background: C.border, alignSelf: "stretch", flexShrink: 0 }} />
                    <CompColumn title={`H2H STATS  (${h2hStats.count} game${h2hStats.count !== 1 ? "s" : ""})`} rows={h2hComp} />
                  </>
                )}
              </div>
            );
          })()}
        </>
      )}
    </div>
  );
}

// ─── VISUALIZATIONS TAB ──────────────────────────────────────────────────────

export default function VisualizationsTab({ games, players, pairings }) {
  const qualifiedPlayers = players.filter(p => p.gamesPlayed >= 20);
  const qualifiedKeys    = qualifiedPlayers.map(p => p.display.toLowerCase());

  const baselines     = useMemo(() => extractBaselines(players),               [players]);
  const perGameSeries = useMemo(() => buildPerGameSeries(games, baselines),    [games, baselines]);

  const hasTimestampData = [...perGameSeries.values()].some(s => s.games.length > 0);

  return (
    <div>
      {qualifiedPlayers.length > 0 && hasTimestampData && (
        <>
          <SectionHeader title="SAME-DAY PERFORMANCE CURVE  (20+ GAME PLAYERS)" />
          <div style={{ fontSize: "11px", color: C.subtext, marginBottom: "12px" }}>
            Avg BDV/G by game number within a day session — positive slope = warms up, negative = fatigues.
          </div>
          <IntradayChart perGameSeries={perGameSeries} qualifiedKeys={qualifiedKeys} />

          <SectionHeader title="RECENT BDV/G  (20+ GAME PLAYERS)" />
          <RecentBDVChart perGameSeries={perGameSeries} qualifiedKeys={qualifiedKeys} />
        </>
      )}

      {qualifiedPlayers.length > 0 && (
        <>
          <SectionHeader title="BDV LEADERBOARD  (20+ GAMES)" />
          <BDVBarChart players={qualifiedPlayers} />

          {hasTimestampData && (
            <>
              <SectionHeader title="HOT HAND LEADERBOARD  (20+ GAMES)" />
              <HotHandLeaderboard perGameSeries={perGameSeries} qualifiedKeys={qualifiedKeys} />
            </>
          )}

          <SectionHeader title="PLAYER PROFILE" />
          <PlayerRadarChart players={qualifiedPlayers} />
        </>
      )}

      <SectionHeader title="HEAD-TO-HEAD" />
      {players.length >= 2
        ? <H2HPanel games={games} players={players} pairings={pairings} />
        : <div style={{ color: C.subtext, fontSize: "12px" }}>Need at least 2 players.</div>
      }

      {qualifiedPlayers.length === 0 && (
        <div style={{ color: C.subtext, fontSize: "12px", marginTop: "8px" }}>
          Rolling BDV, BDV leaderboard, hot hand, and radar charts require players with 20+ games.
        </div>
      )}
    </div>
  );
}
