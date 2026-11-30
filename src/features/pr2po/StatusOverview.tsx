import { useEffect, useMemo, useState } from "react";
import { STAGES, idleDays, plantOf, type Journey } from "./PrToPoPage";

/** PR → PO Status Overview — the simple view: Total / Pending / Completed, then where each pending
 * PR sits, with whom and for how long, the completed ones, every Rejected / Deleted / Cancelled PR
 * with its reason, and the full approval matrix (SAP PR → QMS → NFA → SAP PO) of the selected PR. */

const NAVY = "#14213D", BLUE = "#1f5fbf", ORANGE = "#e8890c", GREEN = "#17a06b", RED = "#d23c2e", GREY = "#8a8f98", PURPLE = "#7b5ea7";
const fN = (n: number) => Math.round(n).toLocaleString("en-IN");
const fMoney = (v: number) => {
  const a = Math.abs(v);
  if (a >= 1e7) return `₹${(v / 1e7).toFixed(2)} Cr`;
  if (a >= 1e5) return `₹${(v / 1e5).toFixed(1)} L`;
  return `₹${Math.round(v).toLocaleString("en-IN")}`;
};
const DAY = 86400000;
function pd(v: unknown): number | null {
  const s = String(v ?? "").trim();
  if (!s || s.startsWith("0000") || s === "NA" || s === "None") return null;
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return +m[1] > 2000 ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : null;
  m = s.match(/^(\d{2})[./](\d{2})[./](\d{4})/);
  if (m) return Date.UTC(+m[3], +m[2] - 1, +m[1]);
  return null;
}
const fD = (t: number | null) => t === null ? "—" : new Date(t).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)}%` : "0%");
const ageColor = (d: number) => (d > 30 ? RED : d > 15 ? "#e0573a" : d > 7 ? ORANGE : GREEN);

const CARD: React.CSSProperties = { background: "#fff", border: "1px solid #e6e2d8", borderRadius: 14, boxShadow: "0 2px 6px rgba(20,33,61,.05), 0 10px 26px rgba(20,33,61,.06)", padding: "16px 18px" };
const TH: React.CSSProperties = { fontSize: 11, fontWeight: 700, color: "#5b6170", padding: "9px 10px", borderBottom: "1px solid #ebe7dd", textAlign: "left", whiteSpace: "nowrap", position: "sticky", top: 0, background: "#f7f6f2", zIndex: 1 };
const TD: React.CSSProperties = { padding: "8px 10px", borderBottom: "1px solid #f1eee6", fontSize: 12.5, whiteSpace: "nowrap", color: "#1d2433" };
const ELL: React.CSSProperties = { overflow: "hidden", textOverflow: "ellipsis", maxWidth: 190 };

/* ---------- where a pending PR sits ---------- */
const WHERE = [
  { k: "sap", l: "SAP approval", idx: [0, 1], c: "#5b4fc4", icon: "🗂" },
  { k: "qms", l: "QMS approval", idx: [2, 3], c: "#0e7490", icon: "🧾" },
  { k: "nfa", l: "NFA approval", idx: [4, 5], c: "#b8893c", icon: "🤝" },
  { k: "poc", l: "PO creation", idx: [6], c: "#2f7d6d", icon: "📝" },
  { k: "poa", l: "PO approval", idx: [7], c: BLUE, icon: "✅" },
] as const;
type WhereK = typeof WHERE[number]["k"];
const whereOf = (j: Journey): WhereK => (WHERE.find(w => (w.idx as readonly number[]).includes(Math.min(j.stageIdx, 7)))?.k ?? "poa");
const AGES = [[0, 7, "0–7 days"], [8, 15, "8–15 days"], [16, 30, "16–30 days"], [31, 1e9, "> 30 days"]] as const;
const daysOf = (j: Journey) => (j.pendingSince !== null ? idleDays(j.pendingSince) : 0);

/* ---------- rejected / deleted / cancelled ---------- */
type ExK = "rej" | "del" | "can";
const exKind = (j: Journey): ExK => {
  const e = j.exception ?? "";
  if (/Delet/i.test(e)) return "del";
  if (/Reject|Return/i.test(e)) return "rej";
  return "can";
};
const apprWho = (list: unknown, st: string) => {
  const hit = ((list as string[] | undefined) ?? []).find(a => a.toUpperCase().includes(st));
  return hit ? hit.split("|")[0].trim() : null;
};
function exDetail(j: Journey): { reason: string; by: string; date: number | null } {
  const e = j.exception ?? "";
  const pl = j.prLine ?? null;
  const po = (j.pos ?? []).find(p => ["8", "08"].includes(String(p.PROCSTAT ?? "").trim())) ?? (j.pos ?? [])[0];
  const v = j.vg;
  if (/PR Rejected/i.test(e)) return { reason: String(pl?.PrRejection || "Rejected in the SAP PR release"), by: apprWho(pl?.PrAppr, "REJECTED") ?? "SAP approver", date: pd(pl?.PrRejDate) };
  if (/PO Rejected/i.test(e)) return { reason: String(po?.PO_REJECTION || "Rejected in the SAP PO release"), by: apprWho(po?.PO_APPR, "REJECTED") ?? "PO approver", date: pd(po?.PO_REJ_DATE) };
  if (/QMS/i.test(e)) return { reason: String(v?.Assignee_Team_Msg || v?.CP_Team_Msg || e), by: String(v?.PR_Pending_With && v.PR_Pending_With !== "NA" ? v.PR_Pending_With : "QMS"), date: pd(v?.PR_Pending_Since) };
  if (/NFA/i.test(e)) return { reason: e, by: String(v?.NFA_Pending_With && v.NFA_Pending_With !== "NA" ? v.NFA_Pending_With : "NFA"), date: pd(v?.NFA_Pending_Since) };
  if (/PO Cancel/i.test(e)) return { reason: "All lines of the PO deleted in SAP", by: String(po?.PO_CREATED_BY || "Purchase"), date: null };
  if (/Delet/i.test(e)) return { reason: "All PR lines deleted in SAP", by: String(pl?.Ernam || "SAP"), date: j.m.sap_created };
  return { reason: e, by: "SAP", date: null };
}

/* ---------- approval matrix ---------- */
type St = "done" | "now" | "rej" | "wait";
interface Step { group: string; label: string; who: string; date: number | null; st: St }
const has = (x: unknown) => { const t = String(x ?? "").trim(); return t !== "" && t.toUpperCase() !== "NA" && t.toUpperCase() !== "NONE"; };
function apprSteps(group: string, list: string[], startTitle: string): Step[] {
  return list.map((a, i) => {
    const p = a.split("|").map(x => x.trim());
    const st = (p[p.length - 1] || "").toUpperCase();
    return { group, label: `${startTitle} L${i + 1}`, who: p[0], date: p.length > 2 ? pd(p[1]) : null, st: st === "RELEASED" ? "done" : st === "REJECTED" ? "rej" : "wait" } as Step;
  });
}
function buildMatrix(j: Journey): Step[] {
  const skip = new Set(j.skipStages);
  const out: Step[] = [];
  const v = j.vg, pl = j.prLine ?? null;
  if (!skip.has("sap_created")) {
    out.push({ group: "SAP PR", label: "PR created", who: String(pl?.Ernam || pl?.Afnam || "—"), date: j.m.sap_created, st: "done" });
    const ap = ((pl?.PrAppr as string[] | undefined) ?? []);
    if (ap.length) out.push(...apprSteps("SAP PR", ap, "Release"));
    else out.push({ group: "SAP PR", label: "PR release", who: "SAP release strategy", date: j.m.sap_released, st: j.reached.sap_released ? "done" : "wait" });
  }
  if (!skip.has("qms_created")) {
    out.push({ group: "QMS PR", label: "QMS PR created", who: String(v?.EPR_No ? `QMS ${v.EPR_No}` : "QMS"), date: j.m.qms_created, st: j.reached.qms_created ? "done" : "wait" });
    const qs: [string, unknown, unknown][] = [["Validator 1", v?.Validator_One, v?.Validator_One_Date], ["Validator 2", v?.Validator_Two, v?.Validator_Two_Date],
      ["CP team", v?.CP_Team, v?.CP_Team_Date], ["Assignee", v?.PR_Assigners ?? v?.assignee_name, v?.Assignee_Team_Date]];
    qs.forEach(([l, who, d]) => { if (has(who) || pd(d) !== null) out.push({ group: "QMS PR", label: l, who: has(who) ? String(who) : "—", date: pd(d), st: pd(d) !== null ? "done" : "wait" }); });
    if (j.reached.qms_approved) out.push({ group: "QMS PR", label: "QMS PR approved", who: String(v?.final_approver_name || "QMS"), date: j.m.qms_approved, st: "done" });
  }
  if (!skip.has("nfa_created") && (v?.NFA_No || v?.ENFA_No || j.reached.nfa_created || j.stageIdx >= 4)) {
    out.push({ group: "NFA", label: "NFA created", who: String(v?.ENFA_No || v?.NFA_No || "NFA"), date: j.m.nfa_created, st: j.reached.nfa_created ? "done" : "wait" });
    ["One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight"].forEach((w, i) => {
      const team = v?.[`Level_${w}_Team`], d = pd(v?.[`Level_${w}_Date`]);
      if (has(team) || d !== null) out.push({ group: "NFA", label: `Level ${i + 1}`, who: has(team) ? String(team) : "—", date: d, st: d !== null ? "done" : "wait" });
    });
  }
  const pos = j.pos ?? [];
  if (pos.length) {
    pos.forEach(p => {
      out.push({ group: `PO ${p.EBELN}`, label: "PO created", who: String(p.PO_CREATED_BY || p.NAME1 || "—"), date: pd(p.BADAT), st: "done" });
      const ap = (p.PO_APPR as string[] | undefined) ?? [];
      if (ap.length) out.push(...apprSteps(`PO ${p.EBELN}`, ap, "Release"));
      else out.push({ group: `PO ${p.EBELN}`, label: "PO release", who: "SAP release strategy", date: pd(p.AEDAT), st: p.FRGKE === "G" ? "done" : "wait" });
    });
  } else if (j.po?.EBELN) {
    out.push({ group: `PO ${j.po.EBELN}`, label: "PO created", who: String(j.po.NAME1 || "—"), date: j.m.po_created, st: "done" });
    out.push({ group: `PO ${j.po.EBELN}`, label: "PO release", who: "SAP release strategy", date: j.m.po_released, st: j.reached.po_released ? "done" : "wait" });
  } else if (!j.exception) {
    out.push({ group: "PO", label: "PO creation", who: j.dept !== "—" ? j.dept : "Purchase", date: null, st: "wait" });
  }
  // the first open step of a live journey is where it sits now
  if (!j.done && !j.exception) {
    const i = out.findIndex(s => s.st === "wait");
    if (i >= 0) out[i] = { ...out[i], st: "now", who: out[i].who !== "—" ? out[i].who : j.pendingWith || "—" };
  }
  return out;
}

/* ---------- small pieces ---------- */
function Pill({ t, c, bg }: { t: string; c: string; bg: string }) {
  return <span style={{ display: "inline-block", padding: "2px 9px", borderRadius: 10, fontSize: 11, fontWeight: 700, color: c, background: bg, whiteSpace: "nowrap" }}>{t}</span>;
}
function Days({ d }: { d: number }) {
  return <span style={{ display: "inline-block", minWidth: 38, textAlign: "center", padding: "2px 7px", borderRadius: 8, fontSize: 11.5, fontWeight: 800, color: "#fff", background: ageColor(d) }}>{d}d</span>;
}
function Tile({ icon, label, n, sub, c, on, onClick }: { icon: string; label: string; n: number; sub: string; c: string; on: boolean; onClick: () => void }) {
  return (
    <div onClick={onClick} style={{ cursor: "pointer", flex: 1, minWidth: 0, display: "flex", gap: 10, alignItems: "center", padding: "10px 12px", borderRadius: 12,
      background: on ? `${c}14` : "#f6f8fb", border: `1.5px solid ${on ? c : "transparent"}` }}>
      <span style={{ width: 30, height: 30, borderRadius: 15, background: `${c}1f`, display: "grid", placeItems: "center", fontSize: 15, flex: "none" }}>{icon}</span>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 11.5, fontWeight: 700, color: "#3b4252", lineHeight: 1.2 }}>{label}</div>
        <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
          <span style={{ fontSize: 20, fontWeight: 800, color: c }}>{fN(n)}</span>
          <span style={{ fontSize: 11, color: "#6b7280" }}>{sub}</span>
        </div>
      </div>
    </div>
  );
}
function PanelHead({ icon, title, n, c, onAll }: { icon: string; title: string; n: number; c: string; onAll: () => void }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
      <span style={{ width: 28, height: 28, borderRadius: 14, background: c, color: "#fff", display: "grid", placeItems: "center", fontSize: 14 }}>{icon}</span>
      <span style={{ fontSize: 17, fontWeight: 800, color: NAVY }}>{title}</span>
      <Pill t={fN(n)} c={c} bg={`${c}1c`} />
      <span style={{ flex: 1 }} />
      <button onClick={onAll} style={{ background: "none", border: "none", color: BLUE, fontWeight: 700, fontSize: 12.5, cursor: "pointer" }}>View all →</button>
    </div>
  );
}

/* ---------- the view ---------- */
export function StatusOverview({ rows, deleted, onOpen, openList }: {
  rows: Journey[]; deleted: Journey[];
  onOpen: (j: Journey) => void;
  openList: (title: string, js: Journey[], sub?: string) => void;
}) {
  const pending = useMemo(() => rows.filter(j => !j.done && !j.exception).sort((a, b) => daysOf(b) - daysOf(a)), [rows]);
  const completed = useMemo(() => rows.filter(j => j.done).sort((a, b) => (b.m.po_released ?? b.m.po_created ?? 0) - (a.m.po_released ?? a.m.po_created ?? 0)), [rows]);
  const excs = useMemo(() => [...rows.filter(j => j.exception && !j.done), ...deleted], [rows, deleted]);
  const total = rows.length;

  const [whereF, setWhereF] = useState<WhereK | null>(null);
  const [ageF, setAgeF] = useState<number | null>(null);
  const [doneF, setDoneF] = useState<"all" | "cycle" | "direct">("all");
  const [exF, setExF] = useState<ExK | null>(null);
  const [sel, setSel] = useState<Journey | null>(null);

  const pendView = pending.filter(j => (whereF === null || whereOf(j) === whereF) && (ageF === null || (daysOf(j) >= AGES[ageF][0] && daysOf(j) <= AGES[ageF][1])));
  const direct = (j: Journey) => j.skipStages.includes("qms_created");
  const doneView = completed.filter(j => doneF === "all" || (doneF === "direct" ? direct(j) : !direct(j)));
  const exView = excs.filter(j => exF === null || exKind(j) === exF);
  const tat = (j: Journey) => { const a = j.m.sap_created ?? j.m.qms_created, b = j.m.po_released ?? j.m.po_created; return a !== null && b !== null ? Math.max(0, Math.round((b - a) / DAY)) : null; };
  const tats = completed.map(tat).filter((x): x is number => x !== null);

  // the approval matrix follows the selected PR; by default the longest-waiting pending PR
  useEffect(() => { if (!sel || !rows.includes(sel) && !deleted.includes(sel)) setSel(pending[0] ?? completed[0] ?? null); }, [rows, deleted, pending, completed, sel]);
  const matrix = sel ? buildMatrix(sel) : [];

  const big = (icon: string, label: string, n: number, sub: string, c: string, bg: string, onClick: () => void) => (
    <div onClick={onClick} style={{ ...CARD, cursor: "pointer", display: "flex", alignItems: "center", gap: 18, background: bg, borderColor: `${c}40`, padding: "18px 22px" }}>
      <span style={{ width: 58, height: 58, borderRadius: 14, background: c, color: "#fff", display: "grid", placeItems: "center", fontSize: 28, flex: "none", boxShadow: `0 6px 14px ${c}55` }}>{icon}</span>
      <div style={{ flex: 1 }}>
        <div style={{ fontSize: 16, fontWeight: 800, color: NAVY }}>{label}</div>
        <div style={{ fontSize: 36, fontWeight: 800, color: label === "Total PRs" ? NAVY : c, lineHeight: 1.1 }}>{fN(n)}</div>
        <div style={{ fontSize: 13, color: "#4b5563" }}>{sub}</div>
      </div>
      <span style={{ fontSize: 20, color: "#9aa1ad" }}>›</span>
    </div>
  );

  const exMeta: Record<ExK, { l: string; icon: string; c: string; bg: string }> = {
    rej: { l: "Rejected / Returned", icon: "✖", c: RED, bg: "#fdecea" },
    del: { l: "Deleted", icon: "🗑", c: "#6b7280", bg: "#f1f2f4" },
    can: { l: "Cancelled / Closed", icon: "⊘", c: ORANGE, bg: "#fdf1e3" },
  };

  return (
    <div>
      {/* 1. three statuses */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0,1fr))", gap: 16, marginBottom: 16 }}>
        {big("📄", "Total PRs", total, `${fMoney(rows.reduce((s, j) => s + j.value, 0))} · ${fN(excs.length)} rejected / deleted / cancelled`, BLUE, "#eef4fd", () => openList("All PRs", rows))}
        {big("⏳", "Pending", pending.length, `${pct(pending.length, total)} of total · ${fN(pending.filter(j => daysOf(j) > 15).length)} waiting over 15 days`, ORANGE, "#fff6ea", () => { setWhereF(null); setAgeF(null); openList("Pending PRs", pending); })}
        {big("✔", "Completed", completed.length, `${pct(completed.length, total)} of total · avg ${tats.length ? Math.round(tats.reduce((a, b) => a + b, 0) / tats.length) : 0} days PR → PO`, GREEN, "#ecf8f2", () => openList("Completed PRs", completed))}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1.45fr) minmax(0,1fr)", gap: 16, marginBottom: 16 }}>
        {/* 2. pending: where, how long, with whom */}
        <div style={CARD}>
          <PanelHead icon="⏳" title="Pending PRs" n={pending.length} c={ORANGE} onAll={() => openList("Pending PRs" + (whereF ? ` · ${WHERE.find(w => w.k === whereF)!.l}` : ""), pendView)} />
          <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
            {WHERE.map(w => {
              const n = pending.filter(j => whereOf(j) === w.k).length;
              return <Tile key={w.k} icon={w.icon} label={w.l} n={n} sub={pct(n, pending.length)} c={w.c} on={whereF === w.k} onClick={() => setWhereF(whereF === w.k ? null : w.k)} />;
            })}
          </div>
          <div style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 10, fontSize: 12 }}>
            <span style={{ color: "#6b7280", fontWeight: 700 }}>Waiting:</span>
            {AGES.map(([, , l], i) => {
              const n = pending.filter(j => (whereF === null || whereOf(j) === whereF) && daysOf(j) >= AGES[i][0] && daysOf(j) <= AGES[i][1]).length;
              const on = ageF === i, c = [GREEN, ORANGE, "#e0573a", RED][i];
              return <button key={l} onClick={() => setAgeF(on ? null : i)} style={{ border: `1.5px solid ${on ? c : "#e2ded4"}`, background: on ? `${c}18` : "#fff", color: c, fontWeight: 700, fontSize: 12, borderRadius: 14, padding: "3px 10px", cursor: "pointer" }}>{l} · {fN(n)}</button>;
            })}
            {(whereF || ageF !== null) && <button onClick={() => { setWhereF(null); setAgeF(null); }} style={{ border: "none", background: "none", color: BLUE, fontWeight: 700, cursor: "pointer" }}>clear</button>}
          </div>
          <div style={{ maxHeight: 330, overflow: "auto", border: "1px solid #efece4", borderRadius: 10 }}>
            <table style={{ borderCollapse: "collapse", width: "100%" }}>
              <thead><tr>{["PR No.", "Days", "Pending at", "With whom", "Since", "Title", "Department", "Requested by"].map(h => <th key={h} style={TH}>{h}</th>)}</tr></thead>
              <tbody>
                {pendView.slice(0, 200).map(j => (
                  <tr key={j.id} onClick={() => setSel(j)} onDoubleClick={() => onOpen(j)} style={{ cursor: "pointer", background: sel === j ? "#fff4e2" : undefined }}>
                    <td style={{ ...TD, fontWeight: 700, color: BLUE }}>{j.id}</td>
                    <td style={TD}><Days d={daysOf(j)} /></td>
                    <td style={TD}><Pill t={WHERE.find(w => w.k === whereOf(j))!.l} c={WHERE.find(w => w.k === whereOf(j))!.c} bg={`${WHERE.find(w => w.k === whereOf(j))!.c}16`} /></td>
                    <td style={{ ...TD, ...ELL, maxWidth: 150, fontWeight: 700 }} title={`${j.pendingWith} · ${j.pendingLevel ?? ""}`}>{j.pendingWith || "—"}</td>
                    <td style={TD}>{fD(j.pendingSince)}</td>
                    <td style={{ ...TD, ...ELL, maxWidth: 150 }} title={j.desc}>{j.desc}</td>
                    <td style={{ ...TD, ...ELL, maxWidth: 110 }}>{j.dept}</td>
                    <td style={{ ...TD, ...ELL, maxWidth: 110 }}>{String(j.prLine?.Ernam || j.vg?.recomender_name || "—")}</td>
                  </tr>
                ))}
                {!pendView.length && <tr><td colSpan={8} style={{ ...TD, textAlign: "center", color: "#6b7280", padding: 20 }}>Nothing pending for these filters</td></tr>}
              </tbody>
            </table>
          </div>
          <div style={{ fontSize: 11, color: "#6b7280", marginTop: 6 }}>click a row → approval matrix below · double-click → full journey · longest waiting first</div>
        </div>

        {/* 3. completed */}
        <div style={CARD}>
          <PanelHead icon="✔" title="Completed PRs" n={completed.length} c={GREEN} onAll={() => openList("Completed PRs", doneView)} />
          <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
            <Tile icon="🔁" label="Full cycle (QMS / NFA)" n={completed.filter(j => !direct(j)).length} sub={pct(completed.filter(j => !direct(j)).length, completed.length)} c={GREEN} on={doneF === "cycle"} onClick={() => setDoneF(doneF === "cycle" ? "all" : "cycle")} />
            <Tile icon="⚡" label="Direct SAP → PO" n={completed.filter(direct).length} sub={pct(completed.filter(direct).length, completed.length)} c={ORANGE} on={doneF === "direct"} onClick={() => setDoneF(doneF === "direct" ? "all" : "direct")} />
          </div>
          <div style={{ maxHeight: 382, overflow: "auto", border: "1px solid #efece4", borderRadius: 10 }}>
            <table style={{ borderCollapse: "collapse", width: "100%" }}>
              <thead><tr>{["PR No.", "Title", "PO", "PO approved", "Vendor", "Days"].map(h => <th key={h} style={TH}>{h}</th>)}</tr></thead>
              <tbody>
                {doneView.slice(0, 200).map(j => (
                  <tr key={j.id} onClick={() => setSel(j)} onDoubleClick={() => onOpen(j)} style={{ cursor: "pointer", background: sel === j ? "#eaf7f0" : undefined }}>
                    <td style={{ ...TD, fontWeight: 700, color: BLUE }}>{j.id}</td>
                    <td style={{ ...TD, ...ELL, maxWidth: 150 }} title={j.desc}>{j.desc}</td>
                    <td style={TD}>{j.po?.EBELN ?? "—"}</td>
                    <td style={TD}>{fD(j.m.po_released ?? j.m.po_created)}</td>
                    <td style={{ ...TD, ...ELL, maxWidth: 130 }}>{j.vendor}</td>
                    <td style={TD}><Pill t={tat(j) !== null ? `${tat(j)}d` : "—"} c={GREEN} bg="#e3f5ec" /></td>
                  </tr>
                ))}
                {!doneView.length && <tr><td colSpan={6} style={{ ...TD, textAlign: "center", color: "#6b7280", padding: 20 }}>No completed PRs for these filters</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) minmax(0,1.25fr)", gap: 16 }}>
        {/* 4. rejected / deleted / cancelled */}
        <div style={{ ...CARD, borderColor: "#f3c9c4" }}>
          <PanelHead icon="⚠" title="Rejected / Deleted / Cancelled" n={excs.length} c={RED} onAll={() => openList("Rejected / Deleted / Cancelled", exView)} />
          <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
            {(Object.keys(exMeta) as ExK[]).map(k => {
              const n = excs.filter(j => exKind(j) === k).length;
              return (
                <div key={k} onClick={() => setExF(exF === k ? null : k)} style={{ flex: 1, cursor: "pointer", borderRadius: 12, padding: "10px 12px", background: exMeta[k].bg, border: `1.5px solid ${exF === k ? exMeta[k].c : "transparent"}`, display: "flex", gap: 10, alignItems: "center" }}>
                  <span style={{ fontSize: 22, color: exMeta[k].c, width: 26, textAlign: "center" }}>{exMeta[k].icon}</span>
                  <div><div style={{ fontSize: 12, fontWeight: 700, color: "#3b4252" }}>{exMeta[k].l}</div>
                    <div style={{ display: "flex", gap: 6, alignItems: "baseline" }}><span style={{ fontSize: 20, fontWeight: 800, color: NAVY }}>{fN(n)}</span><span style={{ fontSize: 11, color: "#6b7280" }}>{pct(n, excs.length)}</span></div></div>
                </div>
              );
            })}
          </div>
          <div style={{ maxHeight: 300, overflow: "auto", border: "1px solid #efece4", borderRadius: 10 }}>
            <table style={{ borderCollapse: "collapse", width: "100%" }}>
              <thead><tr>{["PR No.", "Status", "Reason", "Action by", "Date", "Title"].map(h => <th key={h} style={TH}>{h}</th>)}</tr></thead>
              <tbody>
                {exView.slice(0, 200).map(j => {
                  const k = exKind(j), d = exDetail(j);
                  return (
                    <tr key={j.id + (j.exception ?? "")} onClick={() => setSel(j)} onDoubleClick={() => onOpen(j)} style={{ cursor: "pointer", background: sel === j ? "#fdecea" : undefined }}>
                      <td style={{ ...TD, fontWeight: 700, color: BLUE }}>{j.id}</td>
                      <td style={TD}><Pill t={j.exception ?? exMeta[k].l} c={exMeta[k].c} bg={exMeta[k].bg} /></td>
                      <td style={{ ...TD, ...ELL, maxWidth: 140 }} title={d.reason}>{d.reason}</td>
                      <td style={{ ...TD, ...ELL, maxWidth: 100 }} title={d.by}>{d.by}</td>
                      <td style={TD}>{fD(d.date)}</td>
                      <td style={{ ...TD, ...ELL, maxWidth: 120 }} title={j.desc}>{j.desc}</td>
                    </tr>
                  );
                })}
                {!exView.length && <tr><td colSpan={6} style={{ ...TD, textAlign: "center", color: "#6b7280", padding: 20 }}>None for these filters</td></tr>}
              </tbody>
            </table>
          </div>
        </div>

        {/* 5. approval matrix of the selected PR */}
        <div style={{ ...CARD, padding: 0, overflow: "hidden" }}>
          <div style={{ background: NAVY, color: "#fff", padding: "12px 18px", display: "flex", alignItems: "center", gap: 10 }}>
            <span style={{ fontSize: 16 }}>👥</span>
            <span style={{ fontSize: 16, fontWeight: 800 }}>Approval Matrix</span>
            <span style={{ fontSize: 12.5, opacity: 0.75 }}>{sel ? `PR ${sel.id}` : "select a PR"}</span>
            <span style={{ flex: 1 }} />
            {sel && <button onClick={() => onOpen(sel)} style={{ background: "rgba(255,255,255,.14)", border: "none", color: "#fff", borderRadius: 8, padding: "5px 11px", fontWeight: 700, fontSize: 12, cursor: "pointer" }}>Full journey ›</button>}
          </div>
          {sel ? (
            <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1.6fr) minmax(0,1fr)", gap: 14, padding: "12px 16px 16px" }}>
              <div style={{ maxHeight: 370, overflow: "auto" }}>
                {matrix.map((s, i) => {
                  const newGroup = i === 0 || matrix[i - 1].group !== s.group;
                  const c = s.st === "done" ? GREEN : s.st === "now" ? ORANGE : s.st === "rej" ? RED : "#b9bec7";
                  return (
                    <div key={i}>
                      {newGroup && <div style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: "1px", textTransform: "uppercase", color: PURPLE, margin: i ? "10px 0 4px" : "0 0 4px" }}>{s.group}</div>}
                      <div style={{ display: "grid", gridTemplateColumns: "22px 110px minmax(0,1fr) 92px 86px", gap: 8, alignItems: "center", padding: "5px 0", borderBottom: "1px solid #f3f0e8", fontSize: 12.5 }}>
                        <span style={{ width: 18, height: 18, borderRadius: 9, border: `2px solid ${c}`, background: s.st === "done" || s.st === "rej" ? c : "#fff", color: "#fff", display: "grid", placeItems: "center", fontSize: 10, fontWeight: 900 }}>{s.st === "done" ? "✓" : s.st === "rej" ? "✕" : ""}</span>
                        <span style={{ fontWeight: 700, color: "#1d2433" }}>{s.label}</span>
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "#374151" }} title={s.who}>{s.who}</span>
                        <span style={{ color: "#6b7280", fontSize: 12 }}>{fD(s.date)}</span>
                        <Pill t={s.st === "done" ? "Approved" : s.st === "now" ? "Pending" : s.st === "rej" ? "Rejected" : "Not started"} c={c === "#b9bec7" ? GREY : c} bg={s.st === "wait" ? "#f1f2f4" : `${c}1a`} />
                      </div>
                    </div>
                  );
                })}
              </div>
              <div style={{ background: "#f4f7fb", borderRadius: 12, padding: "12px 14px", fontSize: 12.5, alignSelf: "start" }}>
                <div style={{ fontSize: 15, fontWeight: 800, color: NAVY, marginBottom: 8 }}>PR Details</div>
                {([
                  ["PR No.", sel.id],
                  ["Title", sel.desc],
                  ["Status", sel.done ? "Completed" : sel.exception ?? "Pending"],
                  ["Pending with", !sel.done && !sel.exception ? `${sel.pendingWith || "—"} · ${daysOf(sel)} days` : "—"],
                  ["Plant", plantOf(sel) ?? "—"],
                  ["Department", sel.dept],
                  ["Type", sel.acct],
                  ["Requested by", String(sel.prLine?.Ernam || "—")],
                  ["Requested on", fD(sel.m.sap_created ?? sel.m.qms_created)],
                  ["Value", sel.value ? fMoney(sel.value) : "—"],
                  ["Vendor", sel.vendor],
                  ["PO", sel.po?.EBELN ?? "—"],
                  ["Stage", sel.done ? "PO approved" : STAGES[Math.min(sel.stageIdx, 7)]?.pend ?? "—"],
                ] as [string, string][]).map(([k, v]) => (
                  <div key={k} style={{ display: "grid", gridTemplateColumns: "96px 1fr", gap: 6, padding: "3px 0" }}>
                    <span style={{ color: "#6b7280" }}>{k}</span>
                    <span style={{ fontWeight: 600, color: "#1d2433", overflow: "hidden", textOverflow: "ellipsis" }} title={v}>: {v}</span>
                  </div>
                ))}
              </div>
            </div>
          ) : <div style={{ padding: 30, textAlign: "center", color: "#6b7280" }}>Click any PR on the left to see who approved it and who it is waiting for.</div>}
        </div>
      </div>
    </div>
  );
}
