import { idleDays, type Journey } from "./PrToPoPage";

/** PR → PO status helpers: where a pending PR sits (sub-status), what kind of exception it is
 * (Rejected / Deleted / Cancelled) with reason, who and when, and the approval matrix of one PR
 * (SAP PR release levels → QMS steps → NFA levels → SAP PO release levels). */

const ORANGE = "#e8890c", GREEN = "#17a06b", RED = "#d23c2e", GREY = "#8a8f98", PURPLE = "#7b5ea7";
function pd(v: unknown): number | null {
  const s = String(v ?? "").trim();
  if (!s || s.startsWith("0000") || s === "NA" || s === "None") return null;
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return +m[1] > 2000 ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : null;
  m = s.match(/^(\d{2})[./](\d{2})[./](\d{4})/);
  if (m) return Date.UTC(+m[3], +m[2] - 1, +m[1]);
  return null;
}


/* ---------- where a pending PR sits ---------- */
export const WHERE = [
  { k: "sap", l: "SAP approval", idx: [0, 1], c: "#5b4fc4", icon: "🗂" },
  { k: "qms", l: "QMS approval", idx: [2, 3], c: "#0e7490", icon: "🧾" },
  { k: "nfa", l: "NFA approval", idx: [4, 5], c: "#b8893c", icon: "🤝" },
  { k: "poc", l: "PO creation", idx: [6], c: "#2f7d6d", icon: "📝" },
  { k: "poa", l: "PO approval", idx: [7], c: "#1f5fbf", icon: "✅" },
] as const;
export type WhereK = typeof WHERE[number]["k"];
export const whereOf = (j: Journey): WhereK => (WHERE.find(w => (w.idx as readonly number[]).includes(Math.min(j.stageIdx, 7)))?.k ?? "poa");
export const AGES = [[0, 7, "0–7 days"], [8, 15, "8–15 days"], [16, 30, "16–30 days"], [31, 1e9, "> 30 days"]] as const;
export const daysOf = (j: Journey) => (j.pendingSince !== null ? idleDays(j.pendingSince) : 0);

/* ---------- rejected / deleted / cancelled ---------- */
export type ExK = "rej" | "del" | "can";
export const exKind = (j: Journey): ExK => {
  const e = j.exception ?? "";
  if (/Delet/i.test(e)) return "del";
  if (/Reject|Return/i.test(e)) return "rej";
  return "can";
};
const apprWho = (list: unknown, st: string) => {
  const hit = ((list as string[] | undefined) ?? []).find(a => a.toUpperCase().includes(st));
  return hit ? hit.split("|")[0].trim() : null;
};
/** who a rejected PR / PO sits with now: its creator, for rework */
export function reworkWith(j: Journey): string | null {
  const e = j.exception ?? "";
  if (/PO Rejected/i.test(e)) {
    const po = (j.pos ?? []).find(p => isRej(p)) ?? (j.pos ?? [])[0];
    return po?.PO_CREATED_BY ? `${String(po.PO_CREATED_BY)} (PO creator · rework)` : "PO creator (rework)";
  }
  if (/PR Rejected/i.test(e)) return j.prLine?.Ernam ? `${String(j.prLine.Ernam)} (PR creator · rework)` : "PR creator (rework)";
  return null;
}
export const isRej = (p: Record<string, unknown>) => ["8", "08"].includes(String(p.PROCSTAT ?? "").trim()) || String(p.PO_STATUS ?? "") === "Rejected";
export function exDetail(j: Journey): { reason: string; by: string; date: number | null } {
  const e = j.exception ?? "";
  const pl = j.prLine ?? null;
  const po = (j.pos ?? []).find(p => isRej(p)) ?? (j.pos ?? [])[0];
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
export type St = "done" | "now" | "rej" | "wait";
export interface Step { group: string; label: string; who: string; date: number | null; st: St }
const has = (x: unknown) => { const t = String(x ?? "").trim(); return t !== "" && t.toUpperCase() !== "NA" && t.toUpperCase() !== "NONE"; };
function apprSteps(group: string, list: string[], startTitle: string): Step[] {
  return list.map((a, i) => {
    const p = a.split("|").map(x => x.trim());
    const st = (p[p.length - 1] || "").toUpperCase();
    return { group, label: `${startTitle} L${i + 1}`, who: p[0], date: p.length > 2 ? pd(p[1]) : null, st: st === "RELEASED" ? "done" : st === "REJECTED" ? "rej" : "wait" } as Step;
  });
}
export function buildMatrix(j: Journey): Step[] {
  const skip = new Set(j.skipStages);
  const out: Step[] = [];
  const v = j.vg, pl = j.prLine ?? null;
  const NO_LIVE = "approvers not in the live SAP feed (older PR) — see ME53N";
  if (!skip.has("sap_created")) {
    const strat = pl?.PrFrgst ? ` · release strategy ${String(pl.PrFrggr || "")}/${String(pl.PrFrgst)} · ${String(pl.PrLevels)} level${Number(pl.PrLevels) === 1 ? "" : "s"}` : "";
    const G = `SAP PR${strat}`;
    out.push({ group: G, label: "PR created", who: String(pl?.Ernam || pl?.Afnam || "—"), date: j.m.sap_created, st: "done" });
    const ap = ((pl?.PrAppr as string[] | undefined) ?? []);
    if (ap.length) out.push(...apprSteps(G, ap, "Release"));
    else if (pl && Number(pl.PrLevels) === 0) out.push({ group: G, label: "PR release", who: "no release strategy — released on creation", date: j.m.sap_created, st: "done" });
    else out.push({ group: G, label: "PR release", who: pl ? "SAP release strategy" : NO_LIVE, date: j.m.sap_released, st: j.reached.sap_released ? "done" : "wait" });
  }
  if (!skip.has("qms_created")) {
    out.push({ group: "QMS PR", label: "QMS PR replicated", who: String(v?.EPR_No ? `QMS ${v.EPR_No}` : "QMS"), date: j.m.qms_created, st: j.reached.qms_created ? "done" : "wait" });
    const qs: [string, unknown, unknown][] = [["Validator 1", v?.Validator_One, v?.Validator_One_Date], ["Validator 2", v?.Validator_Two, v?.Validator_Two_Date],
      ["CP team", v?.CP_Team, v?.CP_Team_Date], ["Assignee", v?.PR_Assigners ?? v?.assignee_name, v?.Assignee_Team_Date]];
    qs.forEach(([l, who, d]) => { if (has(who) || pd(d) !== null) out.push({ group: "QMS PR", label: l, who: has(who) ? String(who) : "—", date: pd(d), st: pd(d) !== null ? "done" : "wait" }); });
    if (j.reached.qms_approved) out.push({ group: "QMS PR", label: "QMS PR approved", who: String(v?.final_approver_name || "QMS"), date: j.m.qms_approved, st: "done" });
  }
  if (!skip.has("nfa_created") && (v?.NFA_No || v?.ENFA_No || j.reached.nfa_created || j.stageIdx >= 4)) {
    const draft = String(v?.NFA_Status_Desc ?? "").trim().toLowerCase() === "draft";
    out.push({ group: "NFA", label: draft ? "NFA draft" : "NFA created", who: `${String(v?.ENFA_No || v?.NFA_No || "NFA")}${draft ? " · not submitted yet" : ""}`, date: j.m.nfa_created, st: j.reached.nfa_created ? "done" : "wait" });
    // a Draft sits with whoever raised it: submitting it is the open step, the levels haven't started
    if (draft) out.push({ group: "NFA", label: "Submit NFA", who: String(v?.NFA_Pending_With || "NFA initiator"), date: null, st: "wait" });
    ["One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight"].forEach((w, i) => {
      const team = v?.[`Level_${w}_Team`], d = pd(v?.[`Level_${w}_Date`]);
      if (has(team) || d !== null) out.push({ group: "NFA", label: `Level ${i + 1}`, who: has(team) ? String(team) : "—", date: d, st: d !== null ? "done" : "wait" });
    });
  }
  const pos = j.pos ?? [];
  if (pos.length) {
    pos.forEach(p => {
      const live = p.SRC === "zpr2po";
      const G = `PO ${p.EBELN}${p.FRGSX ? ` · release strategy ${String(p.FRGGR || "")}/${String(p.FRGSX)} · ${String(p.PO_LEVELS ?? "")} levels` : ""}`;
      out.push({ group: G, label: "PO created", who: String(p.PO_CREATED_BY || p.NAME1 || "—"), date: pd(p.BADAT), st: "done" });
      const ap = (p.PO_APPR as string[] | undefined) ?? [];
      if (ap.length) out.push(...apprSteps(G, ap, "Release"));
      else out.push({ group: G, label: "PO release", who: live ? "no release strategy" : NO_LIVE, date: pd(p.AEDAT), st: p.FRGKE === "G" ? "done" : "wait" });
    });
  } else if (j.po?.EBELN) {
    out.push({ group: `PO ${j.po.EBELN}`, label: "PO created", who: String(j.po.NAME1 || "—"), date: j.m.po_created, st: "done" });
    out.push({ group: `PO ${j.po.EBELN}`, label: "PO release", who: NO_LIVE, date: j.m.po_released, st: j.reached.po_released ? "done" : "wait" });
  } else if (!j.exception) {
    out.push({ group: "PO", label: "PO creation", who: j.dept !== "—" ? j.dept : "Purchase", date: null, st: "wait" });
  }
  /* a rejected release level stops that document: the levels after it never ran (Not started)
     and it goes back to whoever created it for rework */
  const rejGroups = new Set(out.filter(s => s.st === "rej").map(s => s.group));
  const afterRej = new Set<number>();
  rejGroups.forEach(g => {
    const r = out.findIndex(s => s.group === g && s.st === "rej");
    out.forEach((s, i) => { if (i > r && s.group === g) afterRej.add(i); });
  });
  // a step of a stage the journey has already passed is done even when its date is missing
  // (e.g. QMS assignee without a date while the PO already exists)
  const stageOfGroup = (g: string) => (g.startsWith("SAP PR") ? 1 : g.startsWith("QMS") ? 3 : g === "NFA" ? 5 : 7);
  out.forEach((s, i) => {
    if (s.st === "wait" && !afterRej.has(i) && !rejGroups.has(s.group) && (j.done || stageOfGroup(s.group) < j.stageIdx)) out[i] = { ...s, st: "done" };
  });
  // rejection reason next to who rejected
  out.forEach((s, i) => {
    if (s.st !== "rej") return;
    const po = s.group.startsWith("PO") ? pos.find(p => s.group.startsWith(`PO ${p.EBELN}`)) : null;
    const why = String((po ? po.PO_REJECTION : pl?.PrRejection) || "").trim();
    out[i] = { ...s, who: `${s.who} — reason: ${why || "not entered in SAP"}` };
  });
  // rework step right after the levels of each rejected document
  [...rejGroups].reverse().forEach(g => {
    const last = out.map(s => s.group).lastIndexOf(g);
    const rej = out.find(s => s.group === g && s.st === "rej")!;
    const isPo = g.startsWith("PO");
    const po = isPo ? pos.find(p => g.startsWith(`PO ${p.EBELN}`)) : null;
    const creator = String((isPo ? po?.PO_CREATED_BY : pl?.Ernam) || (isPo ? "PO creator" : "PR creator"));
    out.splice(last + 1, 0, { group: g, label: "Rework", who: `${creator} (${isPo ? "PO" : "PR"} creator) — change & resubmit`, date: rej.date, st: "now" });
  });
  // the first open step of a live journey is where it sits now
  if (!j.done && !j.exception && !rejGroups.size) {
    const i = out.findIndex((s, k) => s.st === "wait" && !afterRej.has(k));
    if (i >= 0) out[i] = { ...out[i], st: "now", who: out[i].who !== "—" ? out[i].who : j.pendingWith || "—" };
  }
  return out;
}


/** Approval matrix of one PR, every step in order with who, when and status. */
export function ApprovalMatrix({ j }: { j: Journey }) {
  const steps = buildMatrix(j);
  return (
    <div>
      {steps.map((s, i) => {
        const newGroup = i === 0 || steps[i - 1].group !== s.group;
        const c = s.st === "done" ? GREEN : s.st === "now" ? ORANGE : s.st === "rej" ? RED : "#b9bec7";
        const lbl = s.st === "done" ? "Approved" : s.st === "now" ? "Pending" : s.st === "rej" ? "Rejected" : "Not started";
        return (
          <div key={i}>
            {newGroup && <div style={{ fontSize: 10, fontWeight: 800, letterSpacing: "1px", textTransform: "uppercase", color: PURPLE, margin: i ? "9px 0 3px" : "0 0 3px" }}>{s.group}</div>}
            <div style={{ display: "grid", gridTemplateColumns: "18px 86px minmax(0,1fr) 76px 74px", gap: 6, alignItems: "center", padding: "4px 0", borderBottom: "1px solid #f3f0e8", fontSize: 12 }}>
              <span style={{ width: 16, height: 16, borderRadius: 8, border: `2px solid ${c}`, background: s.st === "done" || s.st === "rej" ? c : "#fff", color: "#fff", display: "grid", placeItems: "center", fontSize: 9, fontWeight: 900 }}>{s.st === "done" ? "✓" : s.st === "rej" ? "✕" : ""}</span>
              <span style={{ fontWeight: 700, color: "#1d2433" }}>{s.label}</span>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "#374151" }} title={s.who}>{s.who}</span>
              <span style={{ color: "#6b7280", fontSize: 11.5 }}>{s.date === null ? "—" : new Date(s.date).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "2-digit", timeZone: "UTC" })}</span>
              <span style={{ display: "inline-block", textAlign: "center", padding: "1px 6px", borderRadius: 9, fontSize: 10.5, fontWeight: 700, color: c === "#b9bec7" ? GREY : c, background: s.st === "wait" ? "#f1f2f4" : `${c}1a` }}>{lbl}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
