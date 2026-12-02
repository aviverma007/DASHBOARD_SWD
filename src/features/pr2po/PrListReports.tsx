import { useEffect, useMemo, useState } from "react";
import * as XLSX from "xlsx";
import { PROJECT_EKGRP, NONPROJECT_EKGRP } from "./PrToPoPage";

/** Open PR List + Unreleased PR List — same layout as the manual SAP lists (30-11 Excel files),
 *  live from SAP via the API (/pr2po/openpr). Filters: Project / Non-project, Department, search.
 *  Export asks: full report or only the filtered rows. */

const API_BASE = "http://192.168.66.28:5002";
type Row = Record<string, string | number | null>;
type Kind = "open" | "unreleased";

const COLS: Record<Kind, string[]> = {
  unreleased: ["PURCHASE REQUISITION", "LINE ITEMS", "CREATED BY", "SHORT TEXT", "PLANT DESCRIPTION", "PURCHASING DEPARTMENT",
    "REQUISITIONER", "REQUISITION DATE", "PENDING WITH", "PROCESSING STATE", "DAYS PENDING"],
  open: ["PURCHASE REQUISITION", "ITEM OF REQUISITION", "LINE ITEMS", "REQUISITIONER", "SHORT TEXT", "PLANT DESCRIPTION",
    "PURCHASING DEPARTMENT", "PO NO", "CLOSE STATUS", "REQUISITION DATE", "TRACKING NUMBER", "PROCESSING STATE",
    "CREATED BY", "QMS STATUS", "ASSIGN TO", "NFA STATUS", "DAYS PENDING"],
};
const TITLE: Record<Kind, string> = { open: "Open PR List", unreleased: "Unreleased PR List" };
const typeOf = (r: Row) => {
  const g = String(r.EKGRP ?? "").trim();
  return PROJECT_EKGRP.has(g) ? "Project" : NONPROJECT_EKGRP.has(g) ? "Non-project" : "Other";
};
/** 2026-05-14 -> 14-05-2026, as in the SAP lists */
const showDate = (v: unknown) => {
  const m = String(v ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : String(v ?? "");
};
const cell = (c: string, v: unknown) => (c === "REQUISITION DATE" ? showDate(v) : v === null || v === undefined ? "" : String(v));

let shared: Promise<{ open: Row[]; unreleased: Row[]; as_on?: string }> | null = null;
let sharedAt = 0;
function load(force = false) {
  if (!shared || force || Date.now() - sharedAt > 120000) {
    sharedAt = Date.now();
    shared = fetch(`${API_BASE}/pr2po/openpr`).then(r => r.json()).then(j => {
      if (!j.ok) throw new Error(j.error || "backend error");
      return j;
    });
    shared.catch(() => { shared = null; });
  }
  return shared;
}

const NAVY = "#14213d", GOLD = "#b8893c";
const sel: React.CSSProperties = { height: 32, borderRadius: 8, border: "1px solid #d9d3c3", padding: "0 10px", fontSize: 12.5,
  background: "#fff", color: "#14213d", fontWeight: 600, colorScheme: "light" };
const LBL: React.CSSProperties = { fontSize: 9.5, fontWeight: 800, letterSpacing: "1px", textTransform: "uppercase", color: "rgba(255,255,255,.7)", marginBottom: 3 };
const iso = (v: unknown) => String(v ?? "").slice(0, 10);

export function PrListReport({ kind }: { kind: Kind }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [asOn, setAsOn] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [type, setType] = useState<"All" | "Project" | "Non-project">("All");
  const [dept, setDept] = useState("All");
  const [q, setQ] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [sort, setSort] = useState<{ c: string; asc: boolean } | null>(null);
  const [ask, setAsk] = useState(false);

  const fetchIt = (force = false) => {
    setErr(null);
    load(force).then(j => { setRows(j[kind] ?? []); setAsOn(j.as_on ?? null); })
      .catch(e => setErr(String(e?.message || e)));
  };
  useEffect(() => { fetchIt(); }, [kind]); // eslint-disable-line react-hooks/exhaustive-deps

  const cols = COLS[kind];
  /* custom date range on the Requisition Date */
  const inDates = useMemo(() => (rows ?? []).filter(r => {
    const d = iso(r["REQUISITION DATE"]);
    return (!from || (d && d >= from)) && (!to || (d && d <= to));
  }), [rows, from, to]);
  const byType = useMemo(() => inDates.filter(r => type === "All" || typeOf(r) === type), [inDates, type]);
  const depts = useMemo(() => [...new Set(byType.map(r => String(r["PURCHASING DEPARTMENT"] ?? "")).filter(Boolean))].sort(), [byType]);
  useEffect(() => { if (dept !== "All" && !depts.includes(dept)) setDept("All"); }, [depts, dept]);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    let out = byType.filter(r => (dept === "All" || r["PURCHASING DEPARTMENT"] === dept)
      && (!t || cols.some(c => cell(c, r[c]).toLowerCase().includes(t))));
    if (sort) {
      const { c, asc } = sort;
      out = [...out].sort((a, b) => {
        const x = a[c], y = b[c];
        const n = typeof x === "number" && typeof y === "number" ? x - y : String(x ?? "").localeCompare(String(y ?? ""), undefined, { numeric: true });
        return asc ? n : -n;
      });
    }
    return out;
  }, [byType, dept, q, sort, cols]);

  const exportRows = (which: "full" | "filtered") => {
    const data = (which === "full" ? rows ?? [] : shown).map(r => {
      const o: Record<string, string | number> = { TYPE: typeOf(r) };
      cols.forEach(c => { o[c] = (c === "DAYS PENDING" || c === "LINE ITEMS") && typeof r[c] === "number" ? (r[c] as number) : cell(c, r[c]); });
      return o;
    });
    const ws = XLSX.utils.json_to_sheet(data, { header: ["TYPE", ...cols] });
    ws["!cols"] = ["TYPE", ...cols].map(c => ({ wch: Math.max(12, Math.min(40, c.length + 4)) }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, TITLE[kind].slice(0, 31));
    const d = new Date(), stamp = `${String(d.getDate()).padStart(2, "0")}_${String(d.getMonth() + 1).padStart(2, "0")}`;
    const tag = which === "full" ? "Full" : [type !== "All" ? type : "", dept !== "All" ? dept : "", from ? `from_${showDate(from)}` : "", to ? `to_${showDate(to)}` : "", "Filtered"].filter(Boolean).join("_");
    XLSX.writeFile(wb, `${TITLE[kind].replace(/ /g, "_")}_${tag.replace(/[^\w-]+/g, "_")}_${stamp}.xlsx`);
    setAsk(false);
  };

  return (
    <div style={{ padding: "16px 22px", flex: 1 }}>
      <div style={{ background: "#fff", border: "1px solid #eae6da", borderRadius: 12, overflow: "hidden" }}>
        <div style={{ background: NAVY, color: "#fff", padding: "12px 16px", display: "flex", flexWrap: "wrap", gap: 12, alignItems: "flex-end" }}>
          <div style={{ fontFamily: "Georgia,serif", fontSize: 17, fontWeight: 700, marginRight: 8 }}>{TITLE[kind]}</div>
          <div style={{ display: "flex", background: "rgba(255,255,255,.1)", borderRadius: 18, padding: 3 }}>
            {(["All", "Project", "Non-project"] as const).map(t => (
              <button key={t} onClick={() => setType(t)}
                style={{ border: "none", borderRadius: 15, padding: "5px 13px", fontSize: 12, fontWeight: 700, cursor: "pointer",
                  background: type === t ? GOLD : "transparent", color: "#fff" }}>
                {t} ({inDates.filter(r => t === "All" || typeOf(r) === t).length})
              </button>
            ))}
          </div>
          <div>
            <div style={LBL}>Requisition date from</div>
            <input type="date" value={from} max={to || undefined} onChange={e => setFrom(e.target.value)} style={sel} />
          </div>
          <div>
            <div style={LBL}>To</div>
            <input type="date" value={to} min={from || undefined} onChange={e => setTo(e.target.value)} style={sel} />
          </div>
          <div>
            <div style={LBL}>Department</div>
            <select value={dept} onChange={e => setDept(e.target.value)} style={{ ...sel, minWidth: 190 }} aria-label="Department">
              <option value="All">All departments ({byType.length})</option>
              {depts.map(d => <option key={d} value={d}>{d} ({byType.filter(r => r["PURCHASING DEPARTMENT"] === d).length})</option>)}
            </select>
          </div>
          <div>
            <div style={LBL}>Search</div>
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="PR / text / plant / person…" style={{ ...sel, width: 210 }} />
          </div>
          {(from || to || dept !== "All" || type !== "All" || q) && (
            <button onClick={() => { setFrom(""); setTo(""); setDept("All"); setType("All"); setQ(""); }}
              style={{ ...sel, cursor: "pointer", alignSelf: "flex-end" }}>✕ Clear</button>
          )}
          <div style={{ flex: 1 }} />
          <span style={{ fontSize: 11.5, color: "rgba(255,255,255,.75)" }}>{asOn ? `live from SAP · synced ${asOn.replace("T", " ").slice(0, 16)}` : ""}</span>
          <button onClick={() => fetchIt(true)} style={{ ...sel, cursor: "pointer", fontWeight: 700, alignSelf: "flex-end" }}>↻ Refresh</button>
          <button onClick={() => setAsk(true)} disabled={!rows?.length}
            style={{ ...sel, cursor: "pointer", fontWeight: 800, background: GOLD, color: "#fff", border: "none", alignSelf: "flex-end" }}>⬇ Export Excel</button>
        </div>
        <div style={{ padding: "7px 16px", fontSize: 12, color: "#6b6555", borderBottom: "1px solid #eee7d6" }}>
          showing <b>{shown.length}</b> of {rows?.length ?? 0} PRs (one row per PR) · click a column name to sort
        </div>
        {err && <div style={{ padding: 20, color: "#c0392b", fontWeight: 600 }}>Could not load: {err} <button onClick={() => fetchIt(true)} style={{ marginLeft: 8 }}>Retry</button></div>}
        {!err && rows === null && <div style={{ padding: 30, textAlign: "center", color: "#8a8f98", fontWeight: 600 }}>Loading live data from SAP…</div>}
        {rows !== null && (
          <div style={{ overflow: "auto", maxHeight: "calc(100vh - 290px)" }}>
            <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 12 }}>
              <thead>
                <tr>
                  {["TYPE", ...cols].map(c => (
                    <th key={c} onClick={() => c !== "TYPE" && setSort(s => (s?.c === c ? { c, asc: !s.asc } : { c, asc: true }))}
                      style={{ position: "sticky", top: 0, background: "#1f3a8a", color: "#fff", textAlign: "left", padding: "8px 10px",
                        whiteSpace: "nowrap", cursor: c === "TYPE" ? "default" : "pointer", fontSize: 11, letterSpacing: ".3px" }}>
                      {c}{sort?.c === c ? (sort.asc ? " ▲" : " ▼") : ""}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.slice(0, 2000).map((r, i) => (
                  <tr key={`${r["PURCHASE REQUISITION"]}-${r["ITEM OF REQUISITION"] ?? ""}-${i}`} style={{ background: i % 2 ? "#fbfaf6" : "#fff" }}>
                    <td style={{ padding: "6px 10px", borderBottom: "1px solid #f0ece2", whiteSpace: "nowrap", color: typeOf(r) === "Project" ? "#1f5fbf" : "#0f8a7a", fontWeight: 700 }}>{typeOf(r)}</td>
                    {cols.map(c => (
                      <td key={c} style={{ padding: "6px 10px", borderBottom: "1px solid #f0ece2", whiteSpace: "nowrap", maxWidth: 320, overflow: "hidden", textOverflow: "ellipsis",
                        fontWeight: c === "PURCHASE REQUISITION" ? 700 : 400,
                        color: c === "DAYS PENDING" && Number(r[c]) > 30 ? "#c0392b" : undefined }}
                        title={cell(c, r[c])}>{cell(c, r[c])}</td>
                    ))}
                  </tr>
                ))}
                {!shown.length && <tr><td colSpan={cols.length + 1} style={{ padding: 30, textAlign: "center", color: "#8a8f98" }}>No PRs match these filters.</td></tr>}
              </tbody>
            </table>
            {shown.length > 2000 && <div style={{ padding: 10, fontSize: 12, color: "#8a8f98" }}>showing first 2,000 rows on screen — Export has all {shown.length}</div>}
          </div>
        )}
      </div>

      {ask && (
        <>
          <div onClick={() => setAsk(false)} style={{ position: "fixed", inset: 0, background: "rgba(15,28,54,.35)", zIndex: 80 }} />
          <div role="dialog" aria-label="Export" style={{ position: "fixed", top: "50%", left: "50%", transform: "translate(-50%,-50%)", zIndex: 81,
            background: "#fff", borderRadius: 14, padding: "20px 22px", width: "min(420px, 92vw)", boxShadow: "0 20px 60px rgba(20,33,61,.35)" }}>
            <div style={{ fontFamily: "Georgia,serif", fontSize: 17, fontWeight: 700, color: NAVY }}>Export {TITLE[kind]}</div>
            <div style={{ fontSize: 12.5, color: "#6b6555", margin: "6px 0 14px" }}>Which data do you want to download?</div>
            <button onClick={() => exportRows("full")} style={{ display: "block", width: "100%", textAlign: "left", padding: "11px 14px", marginBottom: 8, borderRadius: 10, border: "1px solid #d9d3c3", background: "#faf8f2", cursor: "pointer" }}>
              <b>Full report</b> <span style={{ color: "#6b6555" }}>· all {rows?.length ?? 0} PRs, every project &amp; department</span>
            </button>
            <button onClick={() => exportRows("filtered")} disabled={!shown.length} style={{ display: "block", width: "100%", textAlign: "left", padding: "11px 14px", borderRadius: 10, border: `1px solid ${GOLD}`, background: "#fdf6e8", cursor: "pointer" }}>
              <b>Filtered data</b> <span style={{ color: "#6b6555" }}>· {shown.length} PRs
                ({[type, dept !== "All" ? dept : "all departments", from || to ? `${from ? showDate(from) : "start"} → ${to ? showDate(to) : "today"}` : "", q.trim() ? `"${q.trim()}"` : ""].filter(Boolean).join(" · ")})</span>
            </button>
            <div style={{ textAlign: "right", marginTop: 12 }}>
              <button onClick={() => setAsk(false)} style={{ border: "none", background: "none", color: "#6b6555", cursor: "pointer", fontWeight: 700 }}>Cancel</button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
