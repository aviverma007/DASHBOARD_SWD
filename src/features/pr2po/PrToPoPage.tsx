import { useEffect, useMemo, useRef, useState } from "react";
import { msToggle, msAllClick, msIsNone, NONE_STR } from "../../utils/multiSelect";
import sapPrStatus from "../../data/sapPrStatus.json";
/** SAP end state per PR from the EBAN export (scripts/build_sap_pr_status.py): [Rejected|Closed|Deleted, changedOn] */
const SAP_PR_END = (sapPrStatus as unknown as { R: Record<string, [string, string]> }).R;
const ebelnsAny = (lines: Record<string, unknown>[]) => lines.some(l => String(l.Ebeln ?? "").trim() !== "");
import { PageBanner, BannerPills, BANNER_LBL, BANNER_CTL } from "../../components/layout/PageBanner";
import { Zoomable } from "../../components/common/Zoomable";
import { showTip, hideTip } from "../../components/common/hoverTip";
import "../../components/inventory/smartworldInventory.css";
import { PrListReport } from "./PrListReports";
import { WHERE, whereOf, exKind, exDetail, reworkWith, isRej, daysOf, ApprovalMatrix, type ExK } from "./prStatus";

/** PR → PO Journey — live from the PR2PO backend on the VendorGlobe
 * API server. One journey per PR number, stitched from three legs:
 *   SAP PR   (SAP_PR mirror: Erdat created → Frgdt released → Ebeln PO)
 *   QMS PR   (VendorGlobe: validators → CP team → assignee, PRH status)
 *   NFA      (VendorGlobe: vendor selection, level 1–8 approvals)
 *   SAP PO   (SAP_PO mirror: BADAT created → FRGZU/FRGKE/PROCSTAT release)
 */

const API_BASE = "http://192.168.66.28:5002"; // VendorGlobe_API service

const NAVY = "#14213D", TEAL = "#0E7490", GOLD = "#B8893C", GREEN = "#1BAF7A", RED = "#c0392b", AMBER = "#EDA100";
const CARD: React.CSSProperties = { background: "#fff", border: "1px solid #eae6da", borderRadius: 12, boxShadow: "0 2px 4px rgba(20,33,61,.05), 0 8px 22px rgba(20,33,61,.07)", padding: "14px 16px", marginBottom: 14 };
const H3: React.CSSProperties = { fontFamily: "Georgia,serif", fontSize: 15.5, fontWeight: 700, color: "var(--ink)", margin: "0 0 2px" };
const CAP: React.CSSProperties = { fontSize: 11, color: "var(--mut)", marginBottom: 10 };
const TH: React.CSSProperties = { fontSize: 10.5, fontWeight: 700, letterSpacing: "1px", textTransform: "uppercase", color: "var(--mut)", padding: "8px 10px", borderBottom: "2px solid #eae6da", whiteSpace: "nowrap", textAlign: "left" };
const TD: React.CSSProperties = { padding: "6px 10px", borderBottom: "1px solid #f0ede5", whiteSpace: "nowrap" };
const fN = (n: number) => Math.round(n).toLocaleString("en-IN");
const fMoney = (v: number) => {
  const a = Math.abs(v);
  if (a >= 1e7) return `₹${(v / 1e7).toFixed(2)} Cr`;
  if (a >= 1e5) return `₹${(v / 1e5).toFixed(1)} L`;
  return `₹${Math.round(v).toLocaleString("en-IN")}`;
};
const GLASS = (c1: string, c2: string): React.CSSProperties => ({
  background: `linear-gradient(150deg, ${c1} 0%, ${c2} 100%)`,
  border: "1px solid rgba(255,255,255,.35)", borderRadius: 14,
  boxShadow: "inset 0 1px 0 rgba(255,255,255,.45), 0 10px 24px rgba(20,33,61,.28), 0 2px 6px rgba(20,33,61,.18)",
  padding: "14px 16px", color: "#fff", position: "relative", overflow: "hidden",
});

/* ---------------- date handling ---------------- */
/** Robust parse for the mixed formats the two systems emit:
 * "2026-07-21", "2026-07-15 15:10:32", "15/07/2026", "" / "NA" /
 * "0000-00-00 00:00:00" / None → null. Returns ms epoch. */
function pDate(v: string | null | undefined): number | null {
  if (!v) return null;
  const s = String(v).trim();
  if (!s || s === "NA" || s === "None" || s.startsWith("0000")) return null;
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) {
    const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
    return Number.isFinite(t) && +m[1] > 2000 ? t : null;
  }
  m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (m) return Date.UTC(+m[3], +m[2] - 1, +m[1]);
  return null;
}
const DAY = 86400000;
const days = (a: number, b: number) => Math.round((b - a) / DAY);
const fD = (t: number | null) =>
  t === null ? "—" : new Date(t).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "2-digit", timeZone: "UTC" });
const todayUtc = () => { const n = new Date(); return Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()); };
/** days idle since t, clamped at 0 — some QMS/NFA dates are future-dated
 *  data-entry artifacts and must not produce negative idle */
export const idleDays = (t: number) => Math.max(0, days(t, todayUtc()));
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

/* ---------------- journey model ---------------- */
export interface Stage { k: string; l: string; short: string; pend: string }
export const STAGES: Stage[] = [
  { k: "sap_created", l: "SAP PR Created", short: "SAP PR", pend: "SAP PR Creation Pending" },
  { k: "sap_released", l: "SAP PR Approved", short: "SAP Appr", pend: "SAP PR Approval Pending" },
  { k: "qms_created", l: "QMS PR Replicated", short: "QMS PR", pend: "QMS Replication Pending" },
  { k: "qms_approved", l: "QMS PR Approved", short: "QMS Appr", pend: "QMS Approval Pending" },
  { k: "nfa_created", l: "NFA / Vendor Selection", short: "NFA", pend: "NFA Creation Pending" },
  { k: "nfa_approved", l: "NFA Approved", short: "NFA Appr", pend: "NFA Approval Pending" },
  { k: "po_created", l: "PO Created", short: "PO", pend: "PO Creation Pending" },
  { k: "po_released", l: "PO Approved", short: "PO Appr", pend: "PO Approval Pending" },
];
const STAGE_COLS = ["#1c3f6e", "#2a5c8f", "#0E7490", "#0f8a7a", "#B8893C", "#c99a3a", "#1BAF7A", "#0f8a5f"];

/** Project / Non-project from SAP account assignment codes (PR lines' Knttp, else QMS Account_Assignment_Id) */
/** Project / Non-project by purchasing group, exactly as SAP's own PR tracker reports split them
 * (ZPR_TRACKER_PROJECT / ZPR_TRACKER_NONPROJECT). Groups in neither list fall back to the
 * account assignment (KNTTP P / Q = project). */
export const PROJECT_EKGRP = new Set(["106", "108", "109", "110", "111", "113", "114", "115", "202"]);
export const NONPROJECT_EKGRP = new Set(["100", "102", "103", "104", "105", "107", "200", "203", "207", "208", "300", "301", "302", "400", "500", "600"]);
const acctByGroup = (...groups: unknown[]): Journey["acct"] => {
  const gs = groups.map(g => String(g ?? "").trim()).filter(Boolean);
  if (gs.some(g => PROJECT_EKGRP.has(g))) return "Project";
  if (gs.some(g => NONPROJECT_EKGRP.has(g))) return "Non-project";
  return "—";
};
const acctOf = (...codes: unknown[]): Journey["acct"] => {
  const cs = codes.map(c => String(c ?? "").trim().toUpperCase()).filter(c => c && c !== "NA" && c !== "NULL");
  if (!cs.length) return "—";
  return cs.some(c => c === "P" || c === "Q") ? "Project" : "Non-project";
};

export interface Journey {
  id: string;                       // PR number (Banfn / EPR_No)
  origin: "sap" | "vg";             // where the journey starts
  desc: string;
  plant: string; project: string; dept: string; vendor: string;
  /** SAP account assignment: P (WBS) / Q (project stock) = Project; K, A, … = Non-project */
  acct: "Project" | "Non-project" | "—";
  value: number;                    // best-known value (PO > VG > PR lines)
  /** ms per stage key; null = not reached (or date unknown but reached) */
  m: Record<string, number | null>;
  reached: Record<string, boolean>;
  exception: string | null;         // Returned / Cancelled / Deleted …
  stageIdx: number;                 // first un-reached stage (= where it sits)
  done: boolean;                    // reached po_released
  pendingWith: string;
  pendingSince: number | null;
  /** exact approval level the PR is sitting at (null = done/exception) */
  pendingLevel: string | null;
  /** SAP release indicator (Frgkz) for the SAP-approval level label */
  relStatus: string;
  vg: Record<string, string | null> | null;
  po: Record<string, string | null> | null;
  poApprox: boolean;                // po_released date approximated by AEDAT
  poItemsGone: number;              // PO items SAP stopped returning (deleted)
  poItemsSeen: number;              // PO items ever synced from the live feed
  skipStages: string[];             // stages not applicable to this journey
  /** live SAP (/sap/zpr2po): first PR line and the PO headers, with approvers L1-L8,
   * who the SAP release is pending with, real release dates, GR / invoice */
  prLine?: Record<string, unknown> | null;
  pos?: Record<string, unknown>[];
}

/* SAP's OData entity silently drops deleted items instead of sending
 * Loekz='X', so cancellation is inferred: every synced item of the PO has
 * vanished from the feed (backend sets CANCELLED), or a real deletion
 * indicator arrives once the entity is fixed. */
const poCancelled = (pos: Rec[]) =>
  pos.length > 0 && pos.every(p =>
    p.CANCELLED === "1" || p.LOEKZ === "L" || p.LOEKZ === "X" || p.LOEKZ === "1" || p.LOEKZ === "True");
/** SAP PR line deletion flag (EBAN-LOEKZ) as the OData / mirror send it */
export const lineDeleted = (l: Record<string, unknown>) =>
  ["x", "l", "1", "true"].includes(String(l.Loekz ?? l.LOEKZ ?? "").trim().toLowerCase());
const goneOf = (pos: Rec[], k: "ITEMS_GONE" | "ITEMS_SEEN") =>
  pos.reduce((s, p) => s + (parseInt(String(p[k] ?? "0"), 10) || 0), 0);

export function buildJourneys(data: { sap_pr: Rec[]; sap_po: Rec[]; vg: Rec[] }): Journey[] {
  type R = Rec;
  const poByNo = new Map<string, R>();
  const poByBanfn = new Map<string, R[]>();
  data.sap_po.forEach(p => {
    if (p.EBELN) poByNo.set(String(p.EBELN), p);
    const bns = Array.isArray((p as unknown as { BANFNS?: string[] }).BANFNS) ? (p as unknown as { BANFNS: string[] }).BANFNS : [String(p.BANFN || "")];
    bns.filter(Boolean).forEach(bn => { if (!poByBanfn.has(bn)) poByBanfn.set(bn, []); poByBanfn.get(bn)!.push(p); });
  });
  const vgByNo = new Map<string, R>();
  const vgByNfa = new Map<string, R>();
  const vgByZ = new Map<string, R>();
  const zs = (x: unknown) => String(x ?? "").trim().replace(/^0+/, "");
  data.vg.forEach(v => {
    /* business rule: a Draft NFA has not been submitted yet, so it sits with
       whoever raised it - QMS still reports the first approval level there */
    if (String(v.NFA_Status_Desc || "").trim().toLowerCase() === "draft") v.NFA_Pending_With = nfaInitiator(v);
    if (v.EPR_No) { vgByNo.set(String(v.EPR_No), v); vgByZ.set(zs(v.EPR_No), v); }
    [v.NFA_No, v.ENFA_No].forEach(n => { const k = zs(n); if (k && !vgByNfa.has(k)) vgByNfa.set(k, v); });
  });
  /* QMS PRs with their own number that name the SAP PR in the Scope ('SAP PR: 8160002814 ...') */
  data.vg.forEach(v => { const k = String(v.SAP_PR_No ?? ""); if (k && !vgByNo.has(k)) vgByNo.set(k, v); });

  // group SAP PR lines to header
  const sapByNo = new Map<string, R[]>();
  data.sap_pr.forEach(l => {
    const k = String(l.Banfn || "");
    if (!k) return;
    if (!sapByNo.has(k)) sapByNo.set(k, []);
    sapByNo.get(k)!.push(l);
  });

  const out: Journey[] = [];
  const seen = new Set<string>();

  const mkFromVg = (v: R, m: Journey["m"], reached: Journey["reached"]) => {
    // QMS PR date = when SAP replicated the PR into QMS (Replication_Date), not the QMS PR creation date
    m.qms_created = pDate(v.Replication_Date) ?? pDate(v.PR_Created_Date) ?? pDate(v.PRN_Date);
    reached.qms_created = m.qms_created !== null;
    const prApproved = v.PRH_Status_Desc === "Approved";
    const qDates = [v.Validator_One_Date, v.Validator_Two_Date, v.CP_Team_Date, v.Assignee_Team_Date]
      .map(pDate).filter((x): x is number => x !== null);
    if (prApproved) { reached.qms_approved = true; m.qms_approved = qDates.length ? Math.max(...qDates) : null; }
    m.nfa_created = pDate(v.NFA_Created_Date) ?? pDate(v.ENFA_Date);
    reached.nfa_created = m.nfa_created !== null;
    const nfaApproved = v.NFA_Status_Desc === "Approved";
    const lDates = [v.Level_One_Date, v.Level_Two_Date, v.Level_Three_Date, v.Level_Four_Date,
      v.Level_Five_Date, v.Level_Six_Date, v.Level_Seven_Date, v.Level_Eight_Date]
      .map(pDate).filter((x): x is number => x !== null);
    if (nfaApproved) { reached.nfa_approved = true; m.nfa_approved = lDates.length ? Math.max(...lDates) : null; }
  };

  /* The exact approval LEVEL a pending journey sits at, derived from the
     per-step/per-level columns of the NFA TAT mirror:
     QMS chain  = Validator 1 → Validator 2 → CP Team → Assignee
     NFA chain  = Level 1 … Level 8 (first level with a team but no date) */
  const has = (x: string | null | undefined) => {
    const t = String(x ?? "").trim();
    return t !== "" && t.toUpperCase() !== "NA" && t.toUpperCase() !== "NONE";
  };
  const pendingLevelOf = (at: string, j: Journey, v: R | null, noNfa: boolean): string => {
    if (at === "nfa_approved" && isDraft(v)) return "NFA · Draft (with initiator)";
    if (at === "sap_created") return "SAP · PR creation";
    if (at === "sap_released") return `SAP · release${j.relStatus ? ` (Frgkz ${j.relStatus})` : ""}`;
    if (at === "qms_created") return "QMS · SAP→QMS hand-over";
    if (at === "qms_approved") {
      const steps: [string, string | null | undefined, string | null | undefined][] = [
        ["Validator 1", v?.Validator_One, v?.Validator_One_Date],
        ["Validator 2", v?.Validator_Two, v?.Validator_Two_Date],
        ["CP Team", v?.CP_Team, v?.CP_Team_Date],
        ["Assignee", v?.PR_Assigners, v?.Assignee_Team_Date],
      ];
      for (const [lbl, team, date] of steps)
        if (has(team) && pDate(date ?? null) === null) return `QMS · ${lbl}`;
      return "QMS · final approval";
    }
    if (at === "nfa_created") return noNfa ? "QMS · NFA to be raised" : "NFA · creation";
    if (at === "nfa_approved") {
      const lv: [string | null | undefined, string | null | undefined][] = [
        [v?.Level_One_Team, v?.Level_One_Date], [v?.Level_Two_Team, v?.Level_Two_Date],
        [v?.Level_Three_Team, v?.Level_Three_Date], [v?.Level_Four_Team, v?.Level_Four_Date],
        [v?.Level_Five_Team, v?.Level_Five_Date], [v?.Level_Six_Team, v?.Level_Six_Date],
        [v?.Level_Seven_Team, v?.Level_Seven_Date], [v?.Level_Eight_Team, v?.Level_Eight_Date],
      ];
      for (let i = 0; i < lv.length; i++)
        if (has(lv[i][0]) && pDate(lv[i][1] ?? null) === null)
          return `NFA · Level ${i + 1} (${String(lv[i][0]).trim()})`;
      return "NFA · final approval";
    }
    if (at === "po_created") return "PO · creation (SAP)";
    if (at === "po_released") return "PO · release (SAP)";
    return at;
  };

  const finish = (j: Journey, v: R | null) => {
    // exception states (terminal): anything Returned / Cancelled / Deleted
    if (v && !j.exception) {
      const pr = String(v.PRH_Status_Desc || "");
      const nf = String(v.NFA_Status_Desc || "");
      if (/Cancel/i.test(pr)) j.exception = "QMS PR Cancelled";
      else if (/Return/i.test(pr)) j.exception = "QMS PR Returned";
      else if (/Cancel/i.test(nf)) j.exception = "NFA Cancelled";
      else if (/Return/i.test(nf)) j.exception = "NFA Returned";
    }
    /* stages that don't apply to this journey:
       - QMS-direct journeys have no SAP PR stages
       - journeys with NO NFA at all (NFA_Status_Desc = 'NA') whose PO is
         released skip the NFA stages (per business rule: some flows go
         to PO without an NFA; while the PO is not yet released they show
         as pending on the QMS side) */
    const noNfa = !v || ((String(v.NFA_Status_Desc || "NA") === "NA") && pDate(v.NFA_Created_Date) === null);
    const skip = new Set<string>();
    if (j.origin === "vg") { skip.add("sap_created"); skip.add("sap_released"); }
    if (noNfa && (j.reached.po_released || (j.origin === "vg" && j.reached.po_created))) { skip.add("nfa_created"); skip.add("nfa_approved"); }
    /* SAP PR that went straight to PO with NO QMS record at all: the QMS
       and NFA legs don't apply (direct SAP procurement) - never show it
       as "awaiting QMS" while its PO already exists */
    if (j.origin === "sap" && !v && j.reached.po_created) {
      skip.add("qms_created"); skip.add("qms_approved");
      skip.add("nfa_created"); skip.add("nfa_approved");
    }
    /* business rule: for QMS-direct PRs the ENFA/final QMS approval IS the
       end of the journey - the SAP PO release is not visible from QMS, so
       their journey completes at PO Created (no PO Approved stage). Real
       linked POs (j.po set) still follow the release stage normally. */
    if (j.origin === "vg" && j.reached.po_created && !j.po) skip.add("po_released");
    j.skipStages = [...skip];
    const applicable = STAGES.filter(s => !skip.has(s.k));
    let idx = applicable.length;
    for (let i = 0; i < applicable.length; i++) {
      if (!j.reached[applicable[i].k]) { idx = i; break; }
    }
    /* business rule: a released PO completes the journey even when some
       intermediate QMS/NFA milestones are missing in the data */
    j.done = j.reached.po_released || applicable.every(s => j.reached[s.k]);
    j.stageIdx = STAGES.findIndex(s => s.k === (applicable[idx]?.k ?? "po_released"));
    if (j.done) j.stageIdx = STAGES.length;

    // pending-with for the stage it sits at
    const at = applicable[idx]?.k;
    // rejected in SAP: back with the creator for rework
    const rw = reworkWith(j);
    if (rw && !j.done) j.pendingWith = rw;
    if (!j.done && !j.exception) {
      const pl = j.prLine, po0 = (j.pos ?? []).find(p => String(p.PO_STATUS ?? "") === "Pending") ?? (j.pos ?? [])[0];
      if (at === "sap_released") j.pendingWith = pl?.PrPendingWith ? String(pl.PrPendingWith) : "PR approver (check ME53N)";
      else if (at === "qms_created") j.pendingWith = "QMS Replication";
      else if (at === "qms_approved") j.pendingWith = (j.vg?.PR_Pending_With && j.vg.PR_Pending_With !== "NA" ? j.vg.PR_Pending_With : "QMS Approval") as string;
      else if (at === "nfa_created") j.pendingWith = noNfa
        ? ((j.vg?.PR_Pending_With && j.vg.PR_Pending_With !== "NA" ? j.vg.PR_Pending_With : "QMS (NFA pending)") as string)
        : "NFA Creation";
      else if (at === "nfa_approved") j.pendingWith = (j.vg?.NFA_Pending_With && j.vg.NFA_Pending_With !== "NA" ? j.vg.NFA_Pending_With : "NFA Approval") as string;
      else if (at === "po_created") j.pendingWith = pl && j.dept !== "—" ? `${j.dept} (PO creation)` : "PO Creation (SAP)";
      else if (at === "po_released") j.pendingWith = po0?.PO_PENDING_WITH ? String(po0.PO_PENDING_WITH) : "PO approver (check ME23N)";
      if (at) j.pendingLevel = pendingLevelOf(at, j, v, noNfa);
      if (at === "sap_released" && pl?.PrLevels) j.pendingLevel = `SAP · PR release level ${Number(pl.PrDone) + 1} of ${pl.PrLevels}`;
      if (at === "po_released" && po0?.PO_LEVELS) j.pendingLevel = `SAP · PO release level ${Number(po0.PO_LEVELS_DONE) + 1} of ${po0.PO_LEVELS}`;
    }
    // pending since = last reached milestone date
    const reachedDates = STAGES.map(s => j.m[s.k]).filter((x): x is number => x !== null);
    j.pendingSince = reachedDates.length ? Math.max(...reachedDates) : null;
    /* live SAP: inside a multi-level release the wait starts at the last level given, not at the step's start */
    if (!j.done && !j.exception && at === "sap_released" && j.prLine && Number(j.prLine.PrDone) > 0) {
      const ap = ((j.prLine.PrAppr as string[] | undefined) ?? []).map(x => x.split("|")[1]?.trim()).filter(Boolean)
        .map(d => pDate(d!.split(".").reverse().join("-"))).filter((x): x is number => x !== null);
      if (ap.length) j.pendingSince = Math.max(j.pendingSince ?? 0, ...ap);
    }
    if (!j.done && !j.exception && at === "po_released") {
      const ps = (j.pos ?? []).filter(p => String(p.PO_STATUS ?? "") === "Pending").map(p => pDate(String(p.PENDING_SINCE ?? ""))).filter((x): x is number => x !== null);
      if (ps.length) j.pendingSince = Math.min(...ps);
    }
    out.push(j);
  };

  sapByNo.forEach((allLines, banfn) => {
    seen.add(banfn);
    /* business rule: deleted line items don't count. A PR whose every line
       is deleted in SAP is dropped completely (no status, no list, not in
       Total PRs); a PR with some lines deleted stays, built from its live
       lines only (value, release, PO links). */
    const lines = allLines.filter(l => !lineDeleted(l));
    if (!lines.length) return;
    if (!ebelnsAny(lines) && SAP_PR_END[banfn]?.[0] === "Deleted") return;
    // Badat is the true requisition date; this extract's Erdat is a
    // refresh date (often later, sometimes after Frgdt).
    const erdats = lines.map(l => pDate(l.Badat) ?? pDate(l.Erdat)).filter((x): x is number => x !== null);
    const first = lines[0];
    /* SAP release refused: processing status 08 on every line (live once PR_DATASet sends BANPR in Procstat) */
    const rejected = lines.every(l => ["8", "08"].includes(String(l.Procstat ?? "").trim()));
    /* SAP's own end state from the EBAN export (rejected / closed / deleted, PRs without a PO) */
    const sapEnd = !ebelnsAny(lines) ? SAP_PR_END[banfn]?.[0] : undefined;
    const live = lines.some(l => l.SRC === "zpr2po");
    const ebelns = [...new Set([
      ...lines.flatMap(l => [String(l.Ebeln || ""), ...((l as unknown as { Ebelns?: string[] }).Ebelns ?? [])]),
      ...(live ? (poByBanfn.get(banfn) ?? []).map(p => String(p.EBELN || "")) : []),
    ].filter(Boolean))];
    const pos = ebelns.map(e => poByNo.get(e)).filter((p): p is R => !!p);
    /* QMS PR / NFA: by the PR number, else by the QMS PR No. / NFA No. SAP keeps on the PO */
    const v = vgByNo.get(banfn)
      ?? pos.map(p => (zs(p.QMS_PR_NO) && vgByZ.get(zs(p.QMS_PR_NO))) || (zs(p.ENFA_NO) && vgByNfa.get(zs(p.ENFA_NO))) || undefined).find(Boolean)
      ?? null;
    if (v?.EPR_No) seen.add(String(v.EPR_No));
    // guard against the OData entity duplicating document totals onto
    // every line: all-identical line values -> count once, not summed
    const lineNet = lines.map(l => parseFloat(String(l.Netwr)) || 0);
    const lineVal = lineNet.length > 1 && new Set(lineNet).size === 1 ? lineNet[0] : lineNet.reduce((s, x) => s + x, 0);
    const poVal = pos.reduce((s, p) => s + (parseFloat(String(p.NETWR)) || 0), 0);

    const m: Journey["m"] = {}; const reached: Journey["reached"] = {};
    STAGES.forEach(s => { m[s.k] = null; reached[s.k] = false; });
    m.sap_created = erdats.length ? Math.min(...erdats) : null;
    reached.sap_created = true;
    /* SAP release: Frgkz = 'R' or '2' means the PR is released (Frgdt is
       the DELIVERY date, not the release date, so no release date exists
       in the data). A QMS record also proves release, since replication
       only happens after it. */
    const sapReleased = lines.some(l => l.Frgkz === "R" || l.Frgkz === "2");
    if (sapReleased || v) { reached.sap_released = true; }
    if (live && sapReleased) {
      // live SAP: the real date the last release level was given (change documents)
      const rel = lines.map(l => pDate(l.PrRelDate ?? l.Frgdt)).filter((x): x is number => x !== null);
      m.sap_released = rel.length ? Math.max(...rel) : null;
    }
    if (v) mkFromVg(v, m, reached);
    if (pos.length) {
      reached.po_created = true;
      const badats = pos.map(p => pDate(p.BADAT)).filter((x): x is number => x !== null);
      m.po_created = badats.length ? Math.min(...badats) : null;
      const released = !poCancelled(pos) && pos.every(p => p.FRGKE === "G" || p.PROCSTAT === "05" || p.PROCSTAT === "5");
      if (released) {
        reached.po_released = true;
        const aedats = pos.map(p => pDate(p.AEDAT)).filter((x): x is number => x !== null);
        m.po_released = aedats.length ? Math.max(...aedats) : null;
      }
    } else if (ebelns.length) {
      // The PR line itself carries the follow-on PO number (Ebeln) even
      // when the PO header wasn't fetched - that alone proves PO Created.
      reached.po_created = true;
    }
    const poFallback = !pos.length && ebelns.length ? ({ EBELN: ebelns[0] } as R) : null;
    const j: Journey = {
      id: banfn, origin: "sap",
      desc: String(v?.Scope || first.Txz01 || "—"),
      plant: String(first.PlantDesc || "—"), project: String(v?.Project_Name || "—"),
      dept: String(first.Eknam || first.Ekgrp || "—"),
      acct: (() => {
        const byGrp = acctByGroup(...lines.map(l => l.Ekgrp), ...pos.map(p => p.EKGRP));
        if (byGrp !== "—") return byGrp;
        const byK = acctOf(...lines.map(l => l.Knttp));
        return byK !== "—" ? byK : acctOf(v?.Account_Assignment_Id);
      })(),
      vendor: String(pos[0]?.NAME1 || v?.Vendor_Name || "—"),
      value: poVal || parseFloat(String(v?.Amount_Including_Tax)) || lineVal,
      m, reached,
      exception: rejected ? "PR Rejected in SAP" : sapEnd ? `PR ${sapEnd} in SAP` : poCancelled(pos) ? "PO Cancelled in SAP"
        : pos.length && pos.every(p => isRej(p as unknown as Record<string, unknown>)) ? "PO Rejected in SAP" : null,
      stageIdx: 0, done: false, pendingWith: "", pendingSince: null,
      pendingLevel: null, relStatus: String(first.Frgkz || ""),
      vg: v, po: pos[0] ?? poFallback,
      poApprox: reached.po_released && !live,
      prLine: live ? (first as unknown as Record<string, unknown>) : null,
      pos: live ? (pos as unknown as Record<string, unknown>[]) : [],
      poItemsGone: goneOf(pos, "ITEMS_GONE"), poItemsSeen: goneOf(pos, "ITEMS_SEEN"), skipStages: [],
    };
    finish(j, v);
  });

  // VendorGlobe-only journeys (created in QMS directly, or SAP PR outside window)
  data.vg.forEach(v => {
    const epr = String(v.EPR_No || "");
    if (!epr || seen.has(epr)) return;
    const m: Journey["m"] = {}; const reached: Journey["reached"] = {};
    STAGES.forEach(s => { m[s.k] = null; reached[s.k] = false; });
    mkFromVg(v, m, reached);
    if (!reached.qms_created) return;
    // Live SAP OData POs carry BANFN, so a QMS journey whose SAP PR is
    // missing from the stale mirror still reaches the PO stages.
    const pos = poByBanfn.get(epr) ?? poByBanfn.get(String(v.SAP_PR_No ?? "")) ?? [];
    if (pos.length) {
      reached.po_created = true;
      const badats = pos.map(p => pDate(p.BADAT)).filter((x): x is number => x !== null);
      m.po_created = badats.length ? Math.min(...badats) : null;
      const released = !poCancelled(pos) && pos.every(p => p.FRGKE === "G" || p.PROCSTAT === "05" || p.PROCSTAT === "5");
      if (released) {
        reached.po_released = true;
        const aedats = pos.map(p => pDate(p.AEDAT)).filter((x): x is number => x !== null);
        m.po_released = aedats.length ? Math.max(...aedats) : null;
      }
    }
    /* business rule (direct PRs only): a QMS-direct PR approved in
       PRH_Status_Desc with no NFA goes straight to PO creation - show
       PO Created even before the live PO feed links up */
    const noNfaV = String(v.NFA_Status_Desc || "NA") === "NA" && pDate(v.NFA_Created_Date) === null;
    /* direct PRs go to PO on final QMS approval: NFA/ENFA approved -> PO
       created; and with no NFA at all, QMS PR approved -> PO created */
    if (!pos.length && (reached.nfa_approved || (reached.qms_approved && noNfaV))) {
      reached.po_created = true;
      m.po_created = (reached.nfa_approved ? (m.nfa_approved ?? m.qms_approved) : m.qms_approved) ?? null;
    }
    const poVal = pos.reduce((s2, p) => s2 + (parseFloat(String(p.NETWR)) || 0), 0);
    const j: Journey = {
      id: epr, origin: "vg",
      desc: String(v.Scope || "—"), plant: String(pos[0]?.PLANT_DESC || "—"), project: String(v.Project_Name || "—"),
      dept: String(pos[0]?.EKNAM || v.PRH_Category_Name || "—"),
      acct: acctByGroup(...pos.map(p => p.EKGRP)) !== "—" ? acctByGroup(...pos.map(p => p.EKGRP)) : acctOf(v.Account_Assignment_Id), vendor: String(pos[0]?.NAME1 || v.Vendor_Name || "—"),
      value: poVal || parseFloat(String(v.Amount_Including_Tax)) || parseFloat(String(v.PR_Budget)) || 0,
      m, reached, exception: poCancelled(pos) ? "PO Cancelled in SAP" : null,
      stageIdx: 0, done: false,
      pendingWith: "", pendingSince: null, pendingLevel: null, relStatus: "",
      vg: v, po: pos[0] ?? null,
      poApprox: reached.po_released && !pos.some(p => p.SRC === "zpr2po"),
      pos: pos as unknown as Record<string, unknown>[],
      poItemsGone: goneOf(pos, "ITEMS_GONE"), poItemsSeen: goneOf(pos, "ITEMS_SEEN"), skipStages: [],
    };
    finish(j, v);
  });

  return out;
}
/** PRs whose every line is deleted in SAP. buildJourneys leaves them out of every count
 * (business rule: they are not PRs any more); the status overview lists them under Deleted. */
export function buildDeletedPrs(data: { sap_pr: Rec[] }): Journey[] {
  const by = new Map<string, Rec[]>();
  data.sap_pr.forEach(l => { const k = String(l.Banfn || ""); if (k) { if (!by.has(k)) by.set(k, []); by.get(k)!.push(l); } });
  const out: Journey[] = [];
  by.forEach((lines, banfn) => {
    const allDel = lines.every(l => lineDeleted(l));
    if (!allDel && !(!ebelnsAny(lines) && SAP_PR_END[banfn]?.[0] === "Deleted")) return;
    const first = lines[0];
    const m: Journey["m"] = {}; const reached: Journey["reached"] = {};
    STAGES.forEach(s => { m[s.k] = null; reached[s.k] = false; });
    m.sap_created = pDate(first.Badat) ?? pDate(first.Erdat);
    reached.sap_created = true;
    const byGrp = acctByGroup(...lines.map(l => l.Ekgrp));
    out.push({
      id: banfn, origin: "sap", desc: String(first.Txz01 || "—"), plant: String(first.PlantDesc || "—"), project: "—",
      dept: String(first.Eknam || first.Ekgrp || "—"), vendor: "—",
      acct: byGrp !== "—" ? byGrp : acctOf(...lines.map(l => l.Knttp)),
      value: lines.reduce((s, l) => s + (parseFloat(String(l.Netwr)) || 0), 0),
      m, reached, exception: "PR Deleted in SAP", stageIdx: 0, done: false, pendingWith: "", pendingSince: null,
      pendingLevel: null, relStatus: String(first.Frgkz || ""), vg: null, po: null, poApprox: false,
      poItemsGone: 0, poItemsSeen: 0, skipStages: ["qms_created", "qms_approved", "nfa_created", "nfa_approved", "po_created", "po_released"],
      prLine: first.SRC === "zpr2po" ? (first as unknown as Record<string, unknown>) : null, pos: [],
    });
  });
  return out;
}
type Rec = Record<string, string | null>;

/* ---------------- banner multi-select ---------------- */
function MultiSel({ label, options, value, onChange }: { label: string; options: string[]; value: string[]; onChange: (v: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", h); return () => document.removeEventListener("mousedown", h);
  }, []);
  const toggle = (o: string) => onChange(msToggle(value, o, options, NONE_STR));
  return (
    <div ref={ref} style={{ position: "relative" }}>
      <div style={BANNER_LBL}>{label}</div>
      <button onClick={() => setOpen(v => !v)}
        style={{ ...BANNER_CTL, width: 170, cursor: "pointer", textAlign: "left", color: "#14213d", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } as React.CSSProperties}>
        {msIsNone(value, NONE_STR) ? "None" : value.length === 0 ? "All" : value.length === 1 ? value[0] : `${value.length} selected`} ▾
      </button>
      {open && (
        <div style={{ position: "absolute", top: "100%", left: 0, marginTop: 4, zIndex: 50, background: "#fff", border: "1px solid #d8d2c4", borderRadius: 10, boxShadow: "0 10px 30px rgba(20,33,61,.25)", minWidth: 240, maxHeight: 300, overflowY: "auto", padding: 6 }}>
          <label style={{ display: "flex", gap: 8, alignItems: "center", padding: "6px 10px", fontSize: 12, fontWeight: 800, color: "#14213d", cursor: "pointer", borderRadius: 6, borderBottom: "1px solid #eee7d8", marginBottom: 3 }}>
            <input type="checkbox" checked={value.length === 0} onChange={() => onChange(msAllClick(value, NONE_STR))} style={{ accentColor: "#B8893C" }} />
            All ({options.length})
          </label>
          {options.map(o => (
            <label key={o} style={{ display: "flex", gap: 8, alignItems: "center", padding: "5px 10px", fontSize: 12, fontWeight: 600, color: "#14213d", cursor: "pointer", borderRadius: 6, background: value.includes(o) ? "#faf3e3" : "transparent" }}>
              <input type="checkbox" checked={value.length === 0 || value.includes(o)} onChange={() => toggle(o)} style={{ accentColor: "#B8893C" }} />
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{o}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

/** plant / project of a journey (VG project name, else SAP plant) */
/** SAP plant (T001W-NAME1, as the SAP PR tracker reports show it); QMS project name only when there is no SAP plant */
export const plantOf = (j: Journey): string | null => (j.plant !== "—" ? j.plant : j.project !== "—" ? j.project : null);

/* ---------------- drill list drawer (click any chart segment) ---------------- */
export interface ListSel { title: string; sub?: string; rows: { j: Journey; note?: string }[] }

/* which system a pending PR sits in: SAP PR (stages 0-1), QMS PR (2-3), NFA (4-5), PO (6-7) */
const SYSTEMS = ["SAP PR", "QMS PR", "NFA", "PO", "Closed"] as const;
const sysOf = (j: Journey): typeof SYSTEMS[number] =>
  j.done || j.exception ? "Closed" : (["SAP PR", "SAP PR", "QMS PR", "QMS PR", "NFA", "NFA", "PO", "PO"] as const)[Math.min(j.stageIdx, 7)];

/** every value, grouped under SAP PR / QMS PR / NFA / PO headers with the group total; click any row to drill */
function GroupBars({ title, js, labelOf, color = TEAL, onPick }: {
  title: string; js: Journey[]; labelOf: (j: Journey) => string | null; color?: string;
  onPick: (sys: string, label: string) => void;
}) {
  const by = new Map<string, Map<string, number>>();
  js.forEach(j => {
    const l = labelOf(j); if (!l) return;
    const g = sysOf(j);
    if (!by.has(g)) by.set(g, new Map());
    by.get(g)!.set(l, (by.get(g)!.get(l) ?? 0) + 1);
  });
  if (!by.size) return null;
  const mx = Math.max(1, ...[...by.values()].flatMap(m => [...m.values()]));
  const SYS_C: Record<string, string> = { "SAP PR": "#5b4fc4", "QMS PR": "#0e7490", NFA: "#b8893c", PO: "#1f5fbf", Closed: "#8a8f98" };
  return (
    <div style={{ background: "#fff", border: "1px solid #eae6da", borderRadius: 10, padding: "10px 13px", marginBottom: 10 }}>
      <div style={{ fontFamily: "Georgia,serif", fontSize: 13.5, fontWeight: 700, color: "var(--ink)", marginBottom: 5 }}>{title}<span style={{ fontSize: 9.5, color: "var(--mut)", fontWeight: 600 }}> · click a row to drill</span></div>
      <div style={{ maxHeight: 460, overflowY: "auto" }}>
        {SYSTEMS.filter(g => by.has(g)).map(g => {
          const rows = [...by.get(g)!.entries()].sort((a, b) => processRank(a[0]) - processRank(b[0]) || b[1] - a[1]);
          const tot = rows.reduce((a, r) => a + r[1], 0);
          return (
            <div key={g} style={{ marginBottom: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, fontWeight: 800, letterSpacing: "1px", textTransform: "uppercase", color: SYS_C[g], borderBottom: `2px solid ${SYS_C[g]}33`, padding: "4px 0 2px", position: "sticky", top: 0, background: "#fff" }}>
                <span>{g}</span><span>{fN(tot)}</span>
              </div>
              {rows.map(([l, n]) => (
                <div key={l} style={{ padding: "3px 0 3px 8px", cursor: "pointer", borderRadius: 6 }} onClick={() => onPick(g, l)}
                  onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = "#faf6ec"; }}
                  onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = ""; }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, gap: 8 }}>
                    <span style={{ fontWeight: 700, color: "var(--ink)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={l}>{l}</span>
                    <span style={{ fontWeight: 800, color: "var(--mut)", whiteSpace: "nowrap" }}>{fN(n)}</span>
                  </div>
                  <div style={{ height: 6, background: "#f0ede5", borderRadius: 4, overflow: "hidden", marginTop: 2 }}>
                    <div style={{ height: "100%", width: `${(n / mx) * 100}%`, background: g === "Closed" ? SYS_C.Closed : color, borderRadius: 4 }} />
                  </div>
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function MiniBars({ title, data, color = TEAL, max = 10, onPick }: { title: string; data: [string, number][]; color?: string; max?: number; onPick?: (label: string) => void }) {
  const bars = data.filter(([, n]) => n > 0).slice(0, max);
  if (!bars.length) return null;
  const mx = Math.max(...bars.map(b => b[1]), 1);
  return (
    <div style={{ background: "#fff", border: "1px solid #eae6da", borderRadius: 10, padding: "10px 13px", marginBottom: 10 }}>
      <div style={{ fontFamily: "Georgia,serif", fontSize: 13.5, fontWeight: 700, color: "var(--ink)", marginBottom: 5 }}>{title}{onPick ? <span style={{ fontSize: 9.5, color: "var(--mut)", fontWeight: 600 }}> · click a bar to drill</span> : null}</div>
      {bars.map(([l, n]) => (
        <div key={l} style={{ padding: "3px 0", cursor: onPick ? "pointer" : "default", borderRadius: 6 }} onClick={() => onPick?.(l)}
          onMouseEnter={e => { if (onPick) (e.currentTarget as HTMLElement).style.background = "#faf6ec"; }}
          onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = ""; }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, gap: 8 }}>
            <span style={{ fontWeight: 700, color: "var(--ink)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{l}</span>
            <span style={{ fontWeight: 800, color: "var(--mut)", whiteSpace: "nowrap" }}>{fN(n)}</span>
          </div>
          <div style={{ height: 7, background: "#f0ede5", borderRadius: 4, overflow: "hidden", marginTop: 2 }}>
            <div style={{ height: "100%", width: `${(n / mx) * 100}%`, background: color, borderRadius: 4 }} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** end-to-end completion days for a done journey, else null */
const tatOf = (j: Journey): number | null => {
  if (!j.done) return null;
  const a = j.m.sap_created ?? j.m.qms_created, b = j.m.po_released ?? j.m.po_created;
  return a !== null && b !== null && b >= a ? days(a, b) : null;
};

/** "Pending at which level" — in-flight PRs grouped stage → exact
 * approval level, from the per-level columns of the NFA TAT mirror.
 * Click any level bar → list of those PRs. */
function StuckLevels({ rows, onPick }: { rows: Journey[]; onPick: (title: string, js: Journey[]) => void }) {
  const inflight = rows.filter(j => !j.done && !j.exception && j.pendingLevel);
  const byStage = new Map<number, Map<string, Journey[]>>();
  inflight.forEach(j => {
    const si = Math.min(j.stageIdx, STAGES.length - 1);
    if (!byStage.has(si)) byStage.set(si, new Map());
    const lv = byStage.get(si)!;
    const k = j.pendingLevel as string;
    if (!lv.has(k)) lv.set(k, []);
    lv.get(k)!.push(j);
  });
  const stages = [...byStage.entries()].sort((a, b) => a[0] - b[0]);
  const mx = Math.max(...inflight.length ? [...byStage.values()].flatMap(m => [...m.values()].map(v => v.length)) : [1], 1);
  if (!inflight.length) return <div style={{ color: "var(--mut)", fontSize: 12 }}>no in-flight PRs in this selection</div>;
  return (<>
    {stages.map(([si, levels]) => {
      const col = STAGE_COLS[si];
      const total = [...levels.values()].reduce((s, v) => s + v.length, 0);
      const ents = [...levels.entries()].sort((a, b) => processRank(a[0]) - processRank(b[0]));
      return (
        <div key={si} style={{ marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 5 }}>
            <span style={{ width: 10, height: 10, borderRadius: 3, background: col }} />
            <span style={{ fontSize: 11.5, fontWeight: 800, letterSpacing: "0.8px", textTransform: "uppercase", color: "var(--ink)" }}>{STAGES[si].pend}</span>
            <span style={{ fontSize: 11, color: "var(--mut)", fontWeight: 700 }}>· {fN(total)} PRs · {fMoney(ents.reduce((s, [, v]) => s + v.reduce((x, j) => x + j.value, 0), 0))}</span>
          </div>
          {ents.map(([lvl, js]) => {
            const val = js.reduce((s, j) => s + j.value, 0);
            const worst = Math.max(...js.map(j => (j.pendingSince !== null ? idleDays(j.pendingSince) : 0)));
            return (
              <div key={lvl} onClick={() => onPick(`${lvl} — pending PRs`, [...js])}
                style={{ display: "flex", alignItems: "center", gap: 10, padding: "3.5px 0 3.5px 18px", cursor: "pointer", borderRadius: 6 }}
                onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = "#faf8f2"; showTip(e, `<b>${lvl}</b><br/>${fN(js.length)} PRs · ${fMoney(val)}<br/>longest wait ${worst} d<br/>click → list`); }}
                onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = ""; hideTip(); }}>
                <div style={{ width: 210, fontSize: 11.5, fontWeight: 700, color: "var(--ink)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{lvl}</div>
                <div style={{ flex: 1, height: 13, background: "#f0ede5", borderRadius: 4, overflow: "hidden" }}>
                  <div style={{ height: "100%", width: `${(js.length / mx) * 100}%`, background: col, borderRadius: "0 4px 4px 0", minWidth: 2 }} />
                </div>
                <div style={{ width: 44, textAlign: "right", fontSize: 11.5, fontWeight: 800, color: "var(--ink)" }}>{fN(js.length)}</div>
                <div style={{ width: 78, textAlign: "right", fontSize: 11, fontWeight: 700, color: "var(--mut)" }}>{fMoney(val)}</div>
              </div>
            );
          })}
        </div>
      );
    })}
  </>);
}

function count<T>(items: T[], key: (t: T) => string | null): [string, number][] {
  const m = new Map<string, number>();
  items.forEach(t => { const k = key(t); if (k) m.set(k, (m.get(k) ?? 0) + 1); });
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}
/** Process-order rank for stage/level labels: SAP → QMS → NFA → PO,
 * with the QMS validator chain and NFA levels 1-8 in sequence. */
function processRank(label: string): number {
  const si = STAGES.findIndex(s => s.pend === label);
  if (si >= 0) return si * 100;                       // stage labels
  const order = [
    "SAP · PR creation", "SAP · release", "QMS · SAP→QMS hand-over",
    "QMS · Validator 1", "QMS · Validator 2", "QMS · CP Team", "QMS · Assignee",
    "QMS · final approval", "QMS · NFA to be raised", "NFA · creation",
  ];
  for (let i = 0; i < order.length; i++) if (label.startsWith(order[i])) return i * 10;
  const m = label.match(/^NFA · Level (\d)/);
  if (m) return 200 + parseInt(m[1], 10);
  if (label.startsWith("NFA · final")) return 220;
  if (label.startsWith("SAP · PR release level")) return 15;
  if (label.startsWith("SAP · PO release level")) return 310;
  if (label.startsWith("PO · creation")) return 300;
  if (label.startsWith("PO · release")) return 310;
  if (label === "Completed") return 900;
  return 500;                                          // exceptions etc.
}

function ListDrawer({ sel, onPick, onClose, refine }: { sel: ListSel | null; onPick: (j: Journey) => void; onClose: () => void; refine?: (sel: ListSel) => void }) {
  if (!sel) return null;
  const totVal = sel.rows.reduce((s, r) => s + r.j.value, 0);
  return (
    <>
      <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(15,28,54,.30)", zIndex: 60 }} />
      <div style={{ position: "fixed", top: 0, right: 0, height: "100%", width: "min(480px, 92vw)", zIndex: 61, background: "#f6f4ef", boxShadow: "-14px 0 46px rgba(20,33,61,.35)", display: "flex", flexDirection: "column" }}>
        <div style={{ background: NAVY, padding: "14px 18px", borderBottom: "3px solid var(--gold)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
            <div>
              <div style={{ fontSize: 10, fontWeight: 800, letterSpacing: "1.5px", color: "#c9b27c" }}>DRILL-DOWN</div>
              <div style={{ fontFamily: "Georgia,serif", fontSize: 16.5, fontWeight: 700, color: "#fff", marginTop: 2 }}>
                {(() => { const p = sel.title.split(" › "); return p.length > 3 ? `${p[0]} › … › ${p.slice(-2).join(" › ")}` : sel.title; })()}
              </div>
            </div>
            <button onClick={onClose} aria-label="Close" style={{ background: "rgba(255,255,255,.12)", border: "none", color: "#fff", width: 32, height: 32, borderRadius: 8, fontSize: 15, cursor: "pointer" }}>✕</button>
          </div>
          <div style={{ color: "rgba(255,255,255,.8)", fontSize: 12, marginTop: 6 }}>
            {fN(sel.rows.length)} PR{sel.rows.length === 1 ? "" : "s"}{totVal ? ` · ${fMoney(totVal)}` : ""}{sel.sub ? ` · ${sel.sub}` : ""}
          </div>
        </div>
        <div style={{ flex: 1, overflowY: "auto", padding: "10px 12px" }}>
          {sel.rows.length === 0 && <div style={{ textAlign: "center", color: "var(--mut)", fontWeight: 600, padding: 30 }}>No journeys in this segment.</div>}
          {sel.rows.length > 0 && (() => {
            const js = sel.rows.map(r => r.j);
            const noteOf = new Map(sel.rows.map(r => [r.j.id, r.note]));
            /** nested drill: open a refined panel keeping context in the title.
                No-op when the click wouldn't narrow anything (all rows match)
                or the same crumb is already applied — stops title loops. */
            const drill = (label: string, keep: (j: Journey) => boolean) => {
              if (!refine) return;
              const subset = js.filter(keep);
              if (!subset.length || sel.title.endsWith(`› ${label}`)) return;
              refine({ title: `${sel.title} › ${label}`, sub: sel.sub, rows: subset.map(j => ({ j, note: noteOf.get(j.id) })) });
            };
            const doneJs = js.filter(j => j.done);
            const excJs = js.filter(j => j.exception && !j.done);
            const fl = js.filter(j => !j.done && !j.exception);
            const idles = fl.map(j => (j.pendingSince !== null ? idleDays(j.pendingSince) : null)).filter((x): x is number => x !== null);
            const tats = doneJs.map(tatOf).filter((x): x is number => x !== null);
            const tiles: [string, string, string, (() => void) | null][] = [
              ["PRs", fN(js.length), TEAL, null],
              ["Value", fMoney(js.reduce((s, j) => s + j.value, 0)), NAVY, null],
              ["In-flight", fN(fl.length), "#1a7f9c", () => drill("In-flight", j => !j.done && !j.exception)],
              ["Completed", fN(doneJs.length), GREEN, () => drill("Completed", j => j.done)],
              ["Exceptions", fN(excJs.length), RED, () => drill("Exceptions", j => !!j.exception && !j.done)],
              ["Avg idle", idles.length ? `${(idles.reduce((a, b) => a + b, 0) / idles.length).toFixed(0)} d` : "—", AMBER, null],
              ...(tats.length ? [
                ["Avg TAT", `${(tats.reduce((a, b) => a + b, 0) / tats.length).toFixed(0)} d`, GREEN, null],
                ["Min TAT", `${Math.min(...tats)} d`, "#0f8a7a", null],
                ["Max TAT", `${Math.max(...tats)} d`, RED, null],
              ] as [string, string, string, (() => void) | null][] : []),
            ];
            const monthOf = (j: Journey) => { const c = j.m.sap_created ?? j.m.qms_created; return c !== null ? new Date(c).toLocaleDateString("en-IN", { month: "short", year: "2-digit", timeZone: "UTC" }) : null; };
            const monthKey = (j: Journey) => { const c = j.m.sap_created ?? j.m.qms_created; return c !== null ? iso(c).slice(0, 7) : ""; };
            const mm = new Map<string, number>();
            js.slice().sort((a, b) => monthKey(a).localeCompare(monthKey(b))).forEach(j => {
              const l = monthOf(j); if (l) mm.set(l, (mm.get(l) ?? 0) + 1);
            });
            const months: [string, number][] = [...mm.entries()];
            const stageOf = (j: Journey) => j.exception && !j.done ? j.exception : j.done ? "Completed" : STAGES[Math.min(j.stageIdx, 7)].pend;
            const projOf = plantOf;
            const IDLE_BANDS = [["0–7 d", 0, 7], ["8–15 d", 8, 15], ["16–30 d", 16, 30], ["31–60 d", 31, 60], ["> 60 d", 61, 1e9]] as const;
            const idleOf = (j: Journey) => (!j.done && !j.exception && j.pendingSince !== null ? idleDays(j.pendingSince) : null);
            const TAT_BANDS = [["0–7 d", 0, 7], ["8–15 d", 8, 15], ["16–30 d", 16, 30], ["31–60 d", 31, 60], ["> 60 d", 61, 1e9]] as const;
            return (
              <>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8, marginBottom: 10 }}>
                  {tiles.map(([k, v, c, pick]) => (
                    <div key={k} onClick={() => pick?.()} style={{ background: "#fff", border: "1px solid #eae6da", borderLeft: `4px solid ${c}`, borderRadius: 10, padding: "7px 10px", cursor: pick ? "pointer" : "default" }}>
                      <div style={{ fontSize: 8.5, fontWeight: 800, letterSpacing: "1px", textTransform: "uppercase", color: "var(--mut)" }}>{k}</div>
                      <div style={{ fontFamily: "Georgia,serif", fontSize: 16, fontWeight: 700, color: "var(--ink)", marginTop: 1, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{v}</div>
                    </div>
                  ))}
                </div>
                <GroupBars title="By stage" color={TEAL} js={js} labelOf={stageOf}
                  onPick={(g, l) => drill(l, j => sysOf(j) === g && stageOf(j) === l)} />
                <GroupBars title="Pending level" color="#c0533f" js={fl} labelOf={j => j.pendingLevel}
                  onPick={(g, l) => drill(`${g} · ${l}`, j => sysOf(j) === g && j.pendingLevel === l)} />
                <GroupBars title="Pending with" color={GOLD} js={fl} labelOf={j => j.pendingWith || "—"}
                  onPick={(g, l) => drill(`${g} · with ${l}`, j => sysOf(j) === g && (j.pendingWith || "—") === l)} />
                <MiniBars title="By project / plant" color={NAVY} data={count(js, projOf)}
                  onPick={l => drill(l, j => projOf(j) === l)} />
                <MiniBars title="By department" color="#0f8a7a" data={count(js, j => (j.dept !== "—" ? j.dept : null))}
                  onPick={l => drill(l, j => j.dept === l)} />
                <MiniBars title="By vendor" color="#7e5aa2" data={count(js, j => (j.vendor !== "—" ? j.vendor : null))}
                  onPick={l => drill(l, j => j.vendor === l)} />
                <MiniBars title="Idle ageing (in-flight)" color={RED}
                  data={IDLE_BANDS.map(([l, lo, hi]) => [l, fl.filter(j => { const d = idleOf(j); return d !== null && d >= lo && d <= hi; }).length] as [string, number])}
                  onPick={l => { const [, lo, hi] = IDLE_BANDS.find(b => b[0] === l)!; drill(`Idle ${l}`, j => { const d = idleOf(j); return d !== null && d >= lo && d <= hi; }); }} />
                {tats.length > 0 && (
                  <MiniBars title="Completion TAT distribution" color={GREEN}
                    data={TAT_BANDS.map(([l, lo, hi]) => [l, doneJs.filter(j => { const d = tatOf(j); return d !== null && d >= lo && d <= hi; }).length] as [string, number])}
                    onPick={l => { const [, lo, hi] = TAT_BANDS.find(b => b[0] === l)!; drill(`TAT ${l}`, j => { const d = tatOf(j); return d !== null && d >= lo && d <= hi; }); }} />
                )}
                <MiniBars title="Created by month" color="#2a5c8f" max={12} data={months}
                  onPick={l => drill(l, j => monthOf(j) === l)} />
                <div style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: "1px", textTransform: "uppercase", color: "var(--mut)", margin: "12px 2px 6px" }}>PR list · {fN(js.length)}</div>
              </>
            );
          })()}
          {sel.rows.map(({ j, note }) => {
            const stageLbl = (j.exception && !j.done ? j.exception : null) ?? (j.done ? "Completed" : STAGES[Math.min(j.stageIdx, 7)].pend);
            const stageCol = j.exception && !j.done ? RED : j.done ? GREEN : STAGE_COLS[Math.min(j.stageIdx, 7)];
            const idle = !j.done && !j.exception && j.pendingSince !== null ? idleDays(j.pendingSince) : null;
            return (
              <div key={j.id} onClick={() => onPick(j)}
                style={{ background: "#fff", border: "1px solid #eae6da", borderRadius: 10, padding: "9px 12px", marginBottom: 8, cursor: "pointer" }}
                onMouseEnter={e => { (e.currentTarget as HTMLElement).style.borderColor = GOLD; }}
                onMouseLeave={e => { (e.currentTarget as HTMLElement).style.borderColor = "#eae6da"; }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <span style={{ fontWeight: 800, fontSize: 13, color: "var(--ink)" }}>{j.id}</span>
                  <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    {note && <span style={{ background: `${GOLD}22`, color: "#96691c", fontWeight: 800, fontSize: 10.5, borderRadius: 999, padding: "2px 8px", whiteSpace: "nowrap" }}>{note}</span>}
                    <span style={{ background: `${stageCol}1c`, color: stageCol, fontWeight: 800, fontSize: 10, borderRadius: 999, padding: "2px 8px", whiteSpace: "nowrap" }}>{stageLbl}</span>
                  </span>
                </div>
                <div style={{ fontSize: 11.5, color: "var(--mut)", marginTop: 3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{j.desc}</div>
                {!j.done && !j.exception && (
                  <div style={{ fontSize: 11.5, marginTop: 4, color: "var(--ink)" }}>
                    <b>{WHERE.find(w => w.k === whereOf(j))?.l}</b>{j.pendingLevel ? <span style={{ color: "var(--mut)" }}> · {j.pendingLevel}</span> : null}
                    <div>with <b style={{ color: "#a9680f" }}>{j.pendingWith || "—"}</b> since {fD(j.pendingSince)} · <b style={{ color: idle !== null && idle > 15 ? RED : "var(--ink)" }}>{idle ?? 0} days</b></div>
                  </div>
                )}
                {j.exception && !j.done && (() => { const d = exDetail(j); return (
                  <div style={{ fontSize: 11.5, marginTop: 4, color: "var(--ink)" }}>
                    <span style={{ color: RED, fontWeight: 700 }}>{d.reason}</span>
                    <div style={{ color: "var(--mut)" }}>by <b style={{ color: "var(--ink)" }}>{d.by}</b>{d.date !== null ? ` on ${fD(d.date)}` : ""}</div>
                    {reworkWith(j) && <div>now with <b style={{ color: "#a9680f" }}>{reworkWith(j)}</b>{d.date !== null ? ` · ${idleDays(d.date)} days` : ""}</div>}
                  </div>
                ); })()}
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "var(--mut)", marginTop: 3, fontWeight: 600 }}>
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {[plantOf(j), j.dept !== "—" ? j.dept : null, j.po?.EBELN ? `PO ${j.po.EBELN}` : null].filter(Boolean).join(" · ")}
                  </span>
                  <span style={{ whiteSpace: "nowrap" }}>{idle !== null ? `idle ${idle} d · ` : ""}{j.done && tatOf(j) !== null ? `TAT ${tatOf(j)} d · ` : ""}{j.value ? fMoney(j.value) : ""}</span>
                </div>
              </div>
            );
          })}
        </div>
        <div style={{ padding: "8px 14px", borderTop: "1px solid #e5e0d2", fontSize: 11, color: "var(--mut)", fontWeight: 600 }}>Click a PR for its full milestone timeline</div>
      </div>
    </>
  );
}

/* ---------------- small chart: monthly created vs PO ---------------- */
function TrendChart({ rows, onPick }: { rows: Journey[]; onPick?: (monthKey: string, label: string) => void }) {
  const data = useMemo(() => {
    const m = new Map<string, { c: number; p: number }>();
    rows.forEach(j => {
      const c = j.m.sap_created ?? j.m.qms_created;
      if (c !== null) { const k = iso(c).slice(0, 7); if (!m.has(k)) m.set(k, { c: 0, p: 0 }); m.get(k)!.c++; }
      if (j.m.po_created !== null) { const k = iso(j.m.po_created).slice(0, 7); if (!m.has(k)) m.set(k, { c: 0, p: 0 }); m.get(k)!.p++; }
    });
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [rows]);
  const mx = Math.max(...data.map(([, e]) => Math.max(e.c, e.p)), 1);
  const lbl = (k: string) => new Date(`${k}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "short", year: "2-digit", timeZone: "UTC" });
  return (
    <div style={{ display: "flex", alignItems: "flex-end", gap: 6, height: 190, overflow: "hidden", paddingTop: 6 }}>
      {data.map(([k, e]) => (
        <div key={k} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 4, height: "100%", justifyContent: "flex-end", cursor: onPick ? "pointer" : "default" }}
          onClick={() => onPick?.(k, lbl(k))}
          onMouseEnter={ev => showTip(ev, `<b>${lbl(k)}</b><br/>PRs created — ${fN(e.c)}<br/>POs created — ${fN(e.p)}<br/>click → list`)}
          onMouseMove={ev => showTip(ev, `<b>${lbl(k)}</b> ${fN(e.c)} / ${fN(e.p)}`)} onMouseLeave={hideTip}>
          <div style={{ width: "70%", display: "flex", gap: 2, alignItems: "flex-end", height: "82%" }}>
            <div style={{ flex: 1, height: `${(e.c / mx) * 100}%`, background: NAVY, borderRadius: "3px 3px 0 0", minHeight: e.c ? 2 : 0 }} />
            <div style={{ flex: 1, height: `${(e.p / mx) * 100}%`, background: GREEN, borderRadius: "3px 3px 0 0", minHeight: e.p ? 2 : 0 }} />
          </div>
          <span style={{ fontSize: 9.5, fontWeight: 700, color: "var(--mut)", whiteSpace: "nowrap" }}>{lbl(k)}</span>
        </div>
      ))}
    </div>
  );
}

/* ---------------- journey drawer ---------------- */
/** SAP release levels from /sap/zpr2po: "Name | 03.11.2026 | RELEASED" / "Name | PENDING" */
/* NFA initiator = assignee_name (the QMS assignee raises the NFA).
   QMS itself reports a Draft NFA as pending with Level 1, which it isn't yet. */
const isDraft = (v: Record<string, unknown> | null | undefined) => String(v?.NFA_Status_Desc ?? "").trim().toLowerCase() === "draft";
function nfaInitiator(v: Record<string, unknown> | null | undefined): string {
  const n = [v?.assignee_name].map(x => String(x ?? "").trim()).find(x => x && !/^(na|none|null)$/i.test(x));
  return n ? `${n} (NFA initiator)` : "NFA initiator";
}

function ApprList({ items, creator, doc, reason }: { items: string[]; creator?: string; doc?: "PR" | "PO"; reason?: string }) {
  /* a rejection stops the release: later levels never ran (not started) and the document
     goes back to its creator for rework */
  const rejAt = items.findIndex(a => (a.split("|").pop() || "").trim() === "REJECTED");
  const rejDate = rejAt >= 0 ? (items[rejAt].split("|").map(x => x.trim())[1] || "").replace(/\./g, "-") : "";
  return (
    <div>
      {items.map((a, i) => {
        const p = a.split("|").map(x => x.trim());
        const raw = p[p.length - 1] || "";
        const st = rejAt >= 0 && i > rejAt && raw !== "RELEASED" ? "NOT STARTED" : raw;
        const c = st === "RELEASED" ? GREEN : st === "REJECTED" ? RED : st === "NOT STARTED" ? "#b9bec7" : "#d68910";
        return (
          <div key={i}>
            <div style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12, padding: "3px 0" }}>
              <span style={{ width: 22, height: 22, borderRadius: 11, background: c, color: "#fff", display: "grid", placeItems: "center", fontSize: 10.5, fontWeight: 800, flex: "none" }}>L{i + 1}</span>
              <span style={{ fontWeight: 700, color: st === "NOT STARTED" ? "var(--mut)" : undefined }}>{p[0]}</span>
              <span style={{ color: st === "NOT STARTED" ? "#8a8f99" : c, fontWeight: 700 }}>{st.toLowerCase()}</span>
              {p.length > 2 && <span style={{ color: "var(--mut)" }}>{p[1].replace(/\./g, "-")}</span>}
            </div>
            {i === rejAt && (
              <div style={{ margin: "2px 0 4px 30px", padding: "6px 9px", borderRadius: 8, background: "#fdecea", border: "1px solid #f0b7b0", fontSize: 12 }}>
                <div><b style={{ color: RED }}>Rejection reason:</b>{" "}
                  {reason ? <span style={{ color: "var(--ink)" }}>{reason}</span>
                    : <span style={{ color: "var(--mut)" }}>not entered in SAP (no rejection text on the {doc ?? "document"})</span>}</div>
              </div>
            )}
          </div>
        );
      })}
      {rejAt >= 0 && (
        <div style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12, padding: "4px 0", borderTop: "1px dashed #eadfca", marginTop: 3 }}>
          <span style={{ width: 22, height: 22, borderRadius: 11, background: "#d68910", color: "#fff", display: "grid", placeItems: "center", fontSize: 10, fontWeight: 800, flex: "none" }}>↺</span>
          <span style={{ fontWeight: 700 }}>{creator || `${doc ?? "Document"} creator`}</span>
          <span style={{ color: "#d68910", fontWeight: 700 }}>pending · rework</span>
          <span style={{ color: "var(--mut)" }}>({doc ?? "document"} creator — change &amp; resubmit{rejDate ? ` · since ${rejDate}` : ""})</span>
        </div>
      )}
    </div>
  );
}

function JourneyDrawer({ j, onClose }: { j: Journey | null; onClose: () => void }) {
  if (!j) return null;
  const applicable = STAGES.filter(s => !j.skipStages.includes(s.k));  // skips: SAP stages (QMS-direct), QMS/NFA (direct SAP→PO), NFA (no-NFA flows)
  let prev: number | null = null;
  return (
    <>
      <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(15,28,54,.35)", zIndex: 70 }} />
      <div style={{ position: "fixed", top: 0, right: 0, height: "100%", width: "min(560px, 95vw)", zIndex: 71, background: "#f6f4ef", boxShadow: "-14px 0 46px rgba(20,33,61,.35)", display: "flex", flexDirection: "column" }}>
        <div style={{ background: NAVY, padding: "14px 18px", borderBottom: "3px solid var(--gold)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
            <div>
              <div style={{ fontSize: 10, fontWeight: 800, letterSpacing: "1.5px", color: "#c9b27c" }}>
                PR JOURNEY {j.exception ? `· ${j.exception.toUpperCase()}` : j.done ? "· COMPLETED" : `· ${STAGES[Math.min(j.stageIdx, 7)].pend.toUpperCase()}`}
              </div>
              <div style={{ fontFamily: "Georgia,serif", fontSize: 17, fontWeight: 700, color: "#fff", marginTop: 2 }}>PR {j.id}</div>
            </div>
            <button onClick={onClose} aria-label="Close" style={{ background: "rgba(255,255,255,.12)", border: "none", color: "#fff", width: 32, height: 32, borderRadius: 8, fontSize: 15, cursor: "pointer" }}>✕</button>
          </div>
          <div style={{ color: "rgba(255,255,255,.8)", fontSize: 12, marginTop: 6, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{j.desc}</div>
        </div>
        <div style={{ flex: 1, overflowY: "auto", padding: "14px 16px" }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 14, fontSize: 12 }}>
            {[["Project / Plant", j.project !== "—" ? j.project : j.plant], ["Department", j.dept], ["Vendor", j.vendor], ["Value", j.value ? fMoney(j.value) : "—"]].map(([k, v]) => (
              <div key={k} style={{ background: "#fff", border: "1px solid #eae6da", borderRadius: 10, padding: "8px 11px" }}>
                <div style={{ fontSize: 9, fontWeight: 800, letterSpacing: "1px", textTransform: "uppercase", color: "var(--mut)" }}>{k}</div>
                <div style={{ fontWeight: 700, color: "var(--ink)", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{v}</div>
              </div>
            ))}
          </div>
          {!j.done && !j.exception && j.pendingLevel && (
            <div style={{ background: "#fff7ea", border: "1.5px solid #e4c788", borderRadius: 10, padding: "10px 13px", marginBottom: 14 }}>
              <div style={{ fontSize: 9, fontWeight: 800, letterSpacing: "1px", textTransform: "uppercase", color: "#9a7230" }}>Currently pending at</div>
              <div style={{ fontWeight: 800, color: "var(--ink)", fontSize: 13.5, marginTop: 2 }}>{j.pendingLevel}</div>
              <div style={{ fontSize: 12, color: "var(--mut)", marginTop: 2 }}>
                with <b style={{ color: "var(--ink)" }}>{j.pendingWith || "—"}</b>
                {j.pendingSince !== null && <> · since {fD(j.pendingSince)} · <b style={{ color: idleDays(j.pendingSince) > 15 ? RED : "var(--ink)" }}>{idleDays(j.pendingSince)} days</b> waiting</>}
              </div>
            </div>
          )}
          <div style={CARD}>
            <h3 style={H3}>Milestone timeline</h3>
            <div style={CAP}>gap = days from the previous milestone{j.poApprox ? " · PO-approved date approximated by last change date" : ""}{j.prLine ? " · SAP dates live from SAP release change documents" : ""}</div>
            {applicable.map((s, i) => {
              const t = j.m[s.k]; const hit = j.reached[s.k];
              const gap = hit && t !== null && prev !== null ? days(prev, t) : null;
              if (t !== null) prev = t;
              const col = hit ? STAGE_COLS[STAGES.findIndex(x => x.k === s.k)] : "#c9c2b2";
              return (
                <div key={s.k} style={{ display: "flex", gap: 12, alignItems: "flex-start", position: "relative", paddingBottom: i === applicable.length - 1 ? 0 : 18 }}>
                  {i < applicable.length - 1 && <div style={{ position: "absolute", left: 7, top: 18, bottom: 0, width: 2, background: hit ? "#d8d2c4" : "#eee9dd" }} />}
                  <div style={{ width: 16, height: 16, borderRadius: "50%", background: hit ? col : "#fff", border: `3px solid ${col}`, flexShrink: 0, marginTop: 1 }} />
                  <div style={{ flex: 1 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                      <span style={{ fontSize: 13, fontWeight: hit ? 800 : 600, color: hit ? "var(--ink)" : "var(--mut)" }}>{s.l}</span>
                      <span style={{ fontSize: 12.5, fontWeight: 700, color: hit ? "var(--ink)" : "var(--mut)", whiteSpace: "nowrap" }}>{hit ? (t !== null ? fD(t) : "done · date n/a") : "pending"}</span>
                    </div>
                    {gap !== null && gap >= 0 && <div style={{ fontSize: 11, color: gap > 15 ? RED : "var(--mut)", fontWeight: gap > 15 ? 800 : 600 }}>+{gap} days</div>}
                  </div>
                </div>
              );
            })}
          </div>
          {j.exception && !j.done && (() => { const d = exDetail(j); return (
            <div style={{ background: "#fdecea", border: "1.5px solid #f0b7b0", borderRadius: 10, padding: "10px 13px", marginBottom: 14 }}>
              <div style={{ fontSize: 9, fontWeight: 800, letterSpacing: "1px", textTransform: "uppercase", color: RED }}>{j.exception}</div>
              <div style={{ fontWeight: 700, color: "var(--ink)", fontSize: 13, marginTop: 2 }}>{d.reason}</div>
              <div style={{ fontSize: 12, color: "var(--mut)", marginTop: 2 }}>by <b style={{ color: "var(--ink)" }}>{d.by}</b>{d.date !== null ? ` on ${fD(d.date)}` : ""}</div>
              {reworkWith(j) && <div style={{ fontSize: 12, color: "var(--ink)", marginTop: 2 }}>now with <b style={{ color: "#a9680f" }}>{reworkWith(j)}</b>{d.date !== null ? ` · ${idleDays(d.date)} days` : ""}</div>}
            </div>
          ); })()}
          <div style={CARD}>
            <h3 style={H3}>Approval matrix</h3>
            <div style={CAP}>every approval in order — SAP PR release levels → QMS → NFA levels → PO release levels</div>
            <ApprovalMatrix j={j} />
          </div>
          {j.vg && (
            <div style={CARD}>
              <h3 style={H3}>QMS / NFA detail</h3>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                <tbody>
                  {[
                    ["QMS PR status", j.vg.PRH_Status_Desc], ["PR pending with", j.vg.PR_Pending_With],
                    ["QMS assignee", j.vg.assignee_name], ["CP (buyer)", j.vg.cp_name],
                    ["Recommender", j.vg.recomender_name], ["Final approver", j.vg.final_approver_name],
                    ["Return note", j.vg.Assignee_Team_Msg || j.vg.CP_Team_Msg],
                    ["Validator 1", j.vg.Validator_One && `${j.vg.Validator_One} · ${fD(pDate(j.vg.Validator_One_Date))}`],
                    ["Validator 2", j.vg.Validator_Two && `${j.vg.Validator_Two} · ${fD(pDate(j.vg.Validator_Two_Date))}`],
                    ["CP team", j.vg.CP_Team && `${j.vg.CP_Team} · ${fD(pDate(j.vg.CP_Team_Date))}`],
                    ["NFA no.", j.vg.NFA_No], ["NFA status", j.vg.NFA_Status_Desc], ["NFA pending with", j.vg.NFA_Pending_With],
                    ...[1, 2, 3, 4, 5, 6, 7, 8].map(n => {
                      const w = ["One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight"][n - 1];
                      const team = j.vg![`Level_${w}_Team`]; const dt = pDate(j.vg![`Level_${w}_Date`]);
                      return team || dt ? [`NFA level ${n}`, `${team ?? "—"} · ${fD(dt)}`] : null;
                    }).filter((x): x is string[] => !!x),
                  ].filter(([, v]) => v && v !== "NA").map(([k, v]) => (
                    <tr key={k as string}><td style={{ ...TD, color: "var(--mut)", width: 130 }}>{k}</td><td style={{ ...TD, fontWeight: 600, whiteSpace: "normal" }}>{v}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {j.prLine && ((j.prLine.PrAppr as string[] | undefined) ?? []).length > 0 && (
            <div style={CARD}>
              <h3 style={H3}>SAP PR approvers</h3>
              <div style={CAP}>PR release strategy · {String(j.prLine.PrDone)} of {String(j.prLine.PrLevels)} levels released</div>
              <ApprList items={(j.prLine.PrAppr as string[]) ?? []} doc="PR" creator={String(j.prLine.Ernam || "")} reason={String(j.prLine.PrRejection || "")} />
            </div>
          )}
          {(j.pos ?? []).filter(p => ((p.PO_APPR as string[] | undefined) ?? []).length > 0).map(p => (
            <div key={String(p.EBELN)} style={CARD}>
              <h3 style={H3}>SAP PO {String(p.EBELN)} approvers</h3>
              <div style={CAP}>{String(p.NAME1 || "")} · {String(p.PO_LEVELS_DONE)} of {String(p.PO_LEVELS)} levels released
                {(p.BANFNS as string[] | undefined)?.length ? ` · ${(p.BANFNS as string[]).length} PR${(p.BANFNS as string[]).length > 1 ? "s" : ""} in this PO (${(p.BANFNS as string[]).join(", ")})` : " · no PR"}
                {p.ENFA_NO ? ` · e-NFA ${String(p.ENFA_NO)}` : ""}{Number(p.GR_VALUE) ? ` · received ${fMoney(Number(p.GR_VALUE))}` : ""}</div>
              <ApprList items={(p.PO_APPR as string[]) ?? []} doc="PO" creator={String(p.PO_CREATED_BY || "")} reason={String(p.PO_REJECTION || "")} />
            </div>
          ))}
          {j.po && (
            <div style={CARD}>
              <h3 style={H3}>PO detail</h3>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                <tbody>
                  {[["PO number", j.po.EBELN], ["PO date", fD(pDate(j.po.BADAT))], ["Vendor", j.po.NAME1],
                    ["Release levels granted", j.po.FRGZU || "none"], ["Release indicator", j.po.FRGKE === "G" ? "G — released" : `${j.po.FRGKE} — blocked/in release`],
                    ["Value", fMoney(parseFloat(String(j.po.NETWR)) || 0)], ["Invoiced", fMoney(parseFloat(String(j.po.NETWR_INV)) || 0)]]
                    .filter(([, v]) => v).map(([k, v]) => (
                      <tr key={k as string}><td style={{ ...TD, color: "var(--mut)", width: 150 }}>{k}</td><td style={{ ...TD, fontWeight: 600 }}>{v}</td></tr>
                    ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

/* ---------------- SAP PR reference tracker ---------------- */
/** normalise a document number: "", "NA", "None", "0" → null */
function refNum(v: string | null | undefined): string | null {
  const s = String(v ?? "").trim();
  return !s || s === "NA" || s === "None" || s === "0" ? null : s;
}

/** One row per PR with every cross-system number (PR ⟷ QMS ⟷ NFA ⟷ PO),
 *  where it sits (stage n of N), and how long it has waited there.
 *  Own search + sortable date columns + top-20 paging. */
function RefTracker({ rows, onPick }: { rows: Journey[]; onPick: (j: Journey) => void }) {
  const [rq, setRq] = useState("");
  const [sort, setSort] = useState<{ k: "created" | "since" | "days"; d: 1 | -1 }>({ k: "days", d: -1 });
  const [limit, setLimit] = useState(20);

  const recs = useMemo(() => rows.map(j => {
    const applicable = STAGES.filter(s => !j.skipStages.includes(s.k));
    const total = applicable.length;
    const curK = STAGES[Math.min(j.stageIdx, 7)]?.k;
    const posIdx = j.done ? total : Math.max(0, applicable.findIndex(s => s.k === curK));
    const qms = refNum(j.vg?.EPR_No);
    const nfa = refNum(j.vg?.NFA_No) ?? refNum(j.vg?.ENFA_No);
    const po = refNum(j.po?.EBELN);
    const created = j.m.sap_created ?? j.m.qms_created;
    const pendDays = !j.done && !j.exception && j.pendingSince !== null ? idleDays(j.pendingSince) : null;
    const stageLbl = (j.exception && !j.done ? j.exception : null) ?? (j.done ? "Completed" : STAGES[Math.min(j.stageIdx, 7)].pend);
    const stageCol = j.exception && !j.done ? RED : j.done ? GREEN : STAGE_COLS[Math.min(j.stageIdx, 7)];
    const nfaSkipped = j.skipStages.includes("nfa_created");
    const qmsSkipped = j.skipStages.includes("qms_created");
    return { j, qms, nfa, po, created, pendDays, stageLbl, stageCol, total, posIdx, nfaSkipped, qmsSkipped };
  }), [rows]);

  const filtered = useMemo(() => {
    const s = rq.trim().toLowerCase();
    const f = !s ? recs : recs.filter(r =>
      r.j.id.toLowerCase().includes(s) ||
      (r.qms ?? "").toLowerCase().includes(s) ||
      (r.nfa ?? "").toLowerCase().includes(s) ||
      (r.po ?? "").toLowerCase().includes(s) ||
      r.j.desc.toLowerCase().includes(s) ||
      r.j.vendor.toLowerCase().includes(s) ||
      r.j.dept.toLowerCase().includes(s) ||
      (plantOf(r.j) ?? "").toLowerCase().includes(s));
    const val = (r: typeof recs[number]) =>
      sort.k === "created" ? r.created : sort.k === "since" ? r.j.pendingSince : r.pendDays;
    return [...f].sort((a, b) => {
      const va = val(a), vb = val(b);
      if (va === null && vb === null) return 0;
      if (va === null) return 1;           // blanks always sink to the bottom
      if (vb === null) return -1;
      return (va - vb) * sort.d;
    });
  }, [recs, rq, sort]);

  const shown = filtered.slice(0, limit);
  const withQms = filtered.filter(r => r.qms).length;
  const withNfa = filtered.filter(r => r.nfa).length;
  const withPo = filtered.filter(r => r.po).length;

  const sortTh = (label: string, k: typeof sort.k) => (
    <th
      onClick={() => { setSort(s => s.k === k ? { k, d: s.d === 1 ? -1 : 1 } : { k, d: -1 }); setLimit(20); }}
      style={{ ...TH, textAlign: "right", cursor: "pointer", userSelect: "none", whiteSpace: "nowrap", color: sort.k === k ? "var(--ink)" : undefined }}
      title="Click to sort ascending / descending"
    >
      {label} <span style={{ fontSize: 9, opacity: sort.k === k ? 1 : 0.35 }}>{sort.k === k ? (sort.d === 1 ? "▲" : "▼") : "▲▼"}</span>
    </th>
  );

  const chip = (label: string, n: number, col: string) => (
    <span key={label} style={{ background: `${col}14`, color: col, border: `1px solid ${col}33`, fontWeight: 800, fontSize: 11, borderRadius: 999, padding: "3px 11px" }}>
      {label}: {fN(n)} <span style={{ opacity: 0.65, fontWeight: 700 }}>/ {fN(filtered.length)}</span>
    </span>
  );

  return (
    <div style={CARD}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 10 }}>
        <div>
          <h3 style={H3}>PR Reference Tracker — PR ⟷ QMS ⟷ NFA ⟷ PO</h3>
          <div style={CAP}>every number a PR picks up on its journey, where it sits now, and how long it has waited there · click a row → full timeline</div>
        </div>
        <input
          value={rq}
          onChange={e => { setRq(e.target.value); setLimit(20); }}
          placeholder="Search PR / QMS / NFA / PO no., vendor, dept…"
          style={{ width: 300, maxWidth: "100%", padding: "8px 13px", borderRadius: 9, border: "1px solid #d8d2c4", background: "#fff", fontFamily: "inherit", fontSize: 12.5, outline: "none" }}
        />
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "10px 0 12px" }}>
        {chip("Has QMS no.", withQms, TEAL)}
        {chip("Has NFA no.", withNfa, AMBER)}
        {chip("Has PO no.", withPo, GREEN)}
      </div>
      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12, minWidth: 1080 }}>
          <thead><tr style={{ position: "sticky", top: 0, background: "#faf9f6", zIndex: 1 }}>
            <th style={TH}>PR No. (SAP)</th>
            {sortTh("PR Date", "created")}
            <th style={TH}>QMS No.</th>
            <th style={TH}>NFA No.</th>
            <th style={TH}>PO No.</th>
            <th style={TH}>Stage</th>
            <th style={TH}>Status</th>
            {sortTh("Pending days", "days")}
            {sortTh("Pending since", "since")}
          </tr></thead>
          <tbody>
            {shown.map(r => (
              <tr key={r.j.id} onClick={() => onPick(r.j)} style={{ cursor: "pointer" }}
                onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = "#faf8f2"; }}
                onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = ""; }}>
                <td style={{ ...TD, fontWeight: 800, color: "var(--ink)", whiteSpace: "nowrap" }}>{r.j.id}</td>
                <td style={{ ...TD, textAlign: "right", color: "var(--mut)", whiteSpace: "nowrap" }}>{fD(r.created)}</td>
                <td style={{ ...TD, whiteSpace: "nowrap" }}>
                  {r.qms
                    ? <span style={{ fontWeight: 700, color: TEAL }}>{r.qms}</span>
                    : r.qmsSkipped
                      ? <span style={{ color: "#b0a890", fontSize: 11 }}>Not required</span>
                      : <span style={{ color: RED, fontSize: 11, fontWeight: 700 }}>Not replicated</span>}
                </td>
                <td style={{ ...TD, whiteSpace: "nowrap" }}>
                  {r.nfa
                    ? <span style={{ fontWeight: 700, color: "#96691c" }}>{r.nfa}</span>
                    : r.nfaSkipped
                      ? <span style={{ color: "#b0a890", fontSize: 11 }}>Not required</span>
                      : <span style={{ color: "var(--mut)" }}>—</span>}
                </td>
                <td style={{ ...TD, whiteSpace: "nowrap" }}>
                  {r.po ? <span style={{ fontWeight: 700, color: GREEN }}>{r.po}</span> : <span style={{ color: "var(--mut)" }}>—</span>}
                </td>
                <td style={{ ...TD, whiteSpace: "nowrap", minWidth: 110 }}>
                  <div style={{ fontWeight: 800, fontSize: 11, color: r.stageCol }}>
                    {r.j.done ? `${r.total} / ${r.total}` : `${Math.min(r.posIdx + 1, r.total)} / ${r.total}`}
                    <span style={{ color: "#b0a890", fontWeight: 600, marginLeft: 5 }}>steps</span>
                  </div>
                  <div style={{ height: 5, width: 86, background: "#f0ede5", borderRadius: 3, overflow: "hidden", marginTop: 3 }}>
                    <div style={{ height: "100%", width: `${((r.j.done ? r.total : r.posIdx) / r.total) * 100}%`, background: r.stageCol }} />
                  </div>
                </td>
                <td style={TD}>
                  <span style={{ background: `${r.stageCol}1c`, color: r.stageCol, fontWeight: 800, fontSize: 10.5, borderRadius: 999, padding: "2px 9px", whiteSpace: "nowrap" }}>{r.stageLbl}</span>
                </td>
                <td style={{ ...TD, textAlign: "right", whiteSpace: "nowrap", fontWeight: r.pendDays !== null && r.pendDays > 30 ? 800 : 600, color: r.pendDays === null ? "var(--mut)" : r.pendDays > 30 ? RED : r.pendDays > 10 ? "#96691c" : "var(--mut)" }}>
                  {r.pendDays !== null ? `${r.pendDays} d` : "—"}
                </td>
                <td style={{ ...TD, textAlign: "right", color: "var(--mut)", whiteSpace: "nowrap" }}>{fD(r.j.pendingSince)}</td>
              </tr>
            ))}
            {!shown.length && (
              <tr><td colSpan={9} style={{ ...TD, textAlign: "center", color: "var(--mut)", padding: 24 }}>No PRs match “{rq}”</td></tr>
            )}
          </tbody>
        </table>
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 12, fontSize: 12 }}>
        <span style={{ color: "var(--mut)" }}>Showing {fN(shown.length)} of {fN(filtered.length)} PRs</span>
        {limit < filtered.length && (
          <div style={{ display: "flex", gap: 6 }}>
            <button onClick={() => setLimit(l => l + 20)}
              style={{ padding: "6px 16px", borderRadius: 8, border: "1px solid #d8d2c4", background: "#fff", cursor: "pointer", fontFamily: "inherit", fontWeight: 700 }}>
              Show next 20 ›
            </button>
            <button onClick={() => setLimit(filtered.length)}
              style={{ padding: "6px 16px", borderRadius: 8, border: "1px solid #d8d2c4", background: "#fff", cursor: "pointer", fontFamily: "inherit", fontWeight: 700, color: "var(--mut)" }}>
              Show all {fN(filtered.length)}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------------- page ---------------- */
/* ---------------- Monthly PR to PO Progress (dual-axis) ----------------
 * Pixel-exact SVG (no viewBox scaling → text never shrinks). Each month
 * gets a fixed minimum slot; when the card is too narrow the plot scrolls
 * horizontally instead of squeezing. X labels are thinned to fit and never
 * overlap; every month still has its bars, marker and tooltip. */
function MonthlyChart({ data, onPick }: { data: [string, { c: number; p: number }][]; onPick: (mk: string, label: string) => void }) {
  const wrap = useRef<HTMLDivElement>(null);
  const scr = useRef<HTMLDivElement>(null);
  const [cw, setCw] = useState(560);
  const [hi, setHi] = useState<number | null>(null);
  useEffect(() => {
    const el = wrap.current; if (!el) return;
    const ro = new ResizeObserver(() => setCw(Math.max(240, Math.floor(el.clientWidth))));
    ro.observe(el); setCw(Math.max(240, Math.floor(el.clientWidth)));
    return () => ro.disconnect();
  }, []);
  const n = data.length;
  const narrow = cw < 460;
  const SLOT = narrow ? 58 : 64, PL = 42, PR = 46, PT = 14, PB = 32, H = narrow ? 250 : 270;
  const IP = 8, mw = cw - PL - PR;
  const W = Math.max(mw, n * SLOT + 2 * IP);
  const slot = (W - 2 * IP) / Math.max(n, 1);
  useEffect(() => { const e = scr.current; if (e) e.scrollLeft = e.scrollWidth; }, [n, W]);
  const mx = Math.max(...data.map(([, e]) => e.c), 1);
  const step = mx <= 5 ? 1 : mx <= 10 ? 2 : mx <= 25 ? 5 : mx <= 50 ? 10 : mx <= 100 ? 20 : mx <= 250 ? 50 : mx <= 500 ? 100 : mx <= 1000 ? 200 : 500;
  const top = Math.max(Math.ceil(mx / step) * step, step);
  const ticks: number[] = []; for (let v = 0; v <= top; v += step) ticks.push(v);
  const ph = H - PT - PB;
  const yv = (v: number) => PT + ph * (1 - v / top);
  const yp = (p: number) => PT + ph * (1 - p / 100);
  const xc = (i: number) => IP + slot * i + slot / 2;
  const bw = Math.max(10, Math.min(24, slot * 0.28));
  const pc = data.map(([, e]) => (e.c ? (e.p / e.c) * 100 : 0));
  /* monotone cubic (Fritsch–Carlson): smooth, but never overshoots the data */
  const pts = pc.map((p, i) => [xc(i), yp(p)] as [number, number]);
  const path = (() => {
    if (n === 0) return "";
    if (n === 1) return `M${pts[0][0]},${pts[0][1]}`;
    const dx = pts.slice(1).map((p, i) => p[0] - pts[i][0]);
    const m = pts.slice(1).map((p, i) => (p[1] - pts[i][1]) / dx[i]);
    const t = [m[0]];
    for (let i = 1; i < n - 1; i++) t.push(m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2);
    t.push(m[n - 2]);
    for (let i = 0; i < n - 1; i++) {
      if (m[i] === 0) { t[i] = 0; t[i + 1] = 0; continue; }
      const a = t[i] / m[i], b = t[i + 1] / m[i], s = a * a + b * b;
      if (s > 9) { const k = 3 / Math.sqrt(s); t[i] = k * a * m[i]; t[i + 1] = k * b * m[i]; }
    }
    let d = `M${pts[0][0]},${pts[0][1]}`;
    for (let i = 0; i < n - 1; i++) { const h = dx[i] / 3; d += ` C${pts[i][0] + h},${pts[i][1] + t[i] * h} ${pts[i + 1][0] - h},${pts[i + 1][1] - t[i + 1] * h} ${pts[i + 1][0]},${pts[i + 1][1]}`; }
    return d;
  })();
  const mon = (k: string, long?: boolean) => {
    const d = new Date(`${k}-01T00:00:00Z`);
    const m = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()];
    return long ? `${m} ${d.getUTCFullYear()}` : `${m} '${String(d.getUTCFullYear()).slice(2)}`;
  };
  const every = Math.max(1, Math.ceil(52 / slot));          // label ≈ 52px wide
  const showLbl = (i: number) => (n - 1 - i) % every === 0;   // always label the latest month
  const first = pc[0] ?? 0, last = pc[n - 1] ?? 0;
  const trend = n < 2 ? null : last - first;
  const tip = hi !== null ? { i: hi, e: data[hi][1], k: data[hi][0], p: pc[hi] } : null;
  const tipW = 150;
  const tipX = tip ? Math.min(Math.max(xc(tip.i) - tipW / 2, 4), Math.max(W - tipW - 4, 4)) : 0;

  return (
    <div style={{ ...CARD, marginBottom: 0 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8, flexWrap: "wrap" }}>
        <div>
          <h3 style={H3}>Monthly PR to PO Progress</h3>
          <div style={{ ...CAP, marginBottom: 6 }}>PR Creation, PO Release &amp; Conversion Trend</div>
        </div>
        {trend !== null && (
          <span style={{ fontSize: 11, fontWeight: 800, borderRadius: 999, padding: "3px 10px", whiteSpace: "nowrap",
            background: trend >= 0 ? "#d6f3e6" : "#fbdcd8", color: trend >= 0 ? "#0f6647" : "#7e1f14" }}>
            {trend >= 0 ? "▲" : "▼"} {Math.abs(trend).toFixed(1)} pts since {mon(data[0][0])}
          </span>
        )}
      </div>
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap", fontSize: 11.5, fontWeight: 700, color: "var(--ink)", marginBottom: 8 }}>
        <span><i style={{ display: "inline-block", width: 10, height: 10, borderRadius: 3, background: "#2a6fd0", marginRight: 6 }} />PR Created</span>
        <span><i style={{ display: "inline-block", width: 10, height: 10, borderRadius: 3, background: GREEN, marginRight: 6 }} />PO Released</span>
        <span><i style={{ display: "inline-block", width: 16, height: 3, borderRadius: 2, background: AMBER, marginRight: 6, verticalAlign: "middle" }} />Conversion %</span>
      </div>
      {n === 0 ? <div style={{ color: "var(--mut)", fontSize: 12, padding: "30px 0" }}>No PRs in this window.</div> : (
        <div ref={wrap} style={{ display: "flex", alignItems: "flex-start" }}>
          <svg width={PL} height={H} style={{ flexShrink: 0, display: "block" }}>
            {ticks.map(v => <text key={v} x={PL - 8} y={yv(v) + 4} fontSize={11} textAnchor="end" fill="#6b7080">{v}</text>)}
          </svg>
          <div ref={scr} style={{ flex: 1, minWidth: 0, overflowX: "auto", overflowY: "hidden", WebkitOverflowScrolling: "touch", position: "relative" }}>
            <div style={{ position: "relative", width: W, height: H }}>
              <svg width={W} height={H} style={{ display: "block" }} onMouseLeave={() => setHi(null)}>
                {ticks.map(v => <line key={v} x1={0} x2={W} y1={yv(v)} y2={yv(v)} stroke={v === 0 ? "#cfc8b6" : "#eee9dd"} />)}
                {data.map(([k, e], i) => (
                  <g key={k} style={{ cursor: "pointer" }} onClick={() => { setHi(i); onPick(k, mon(k, true)); }}
                    onMouseEnter={() => setHi(i)} onTouchStart={() => setHi(i)}>
                    <rect x={IP + slot * i} y={PT} width={slot} height={ph} fill={hi === i ? "rgba(20,33,61,.045)" : "transparent"} />
                    <rect x={xc(i) - bw - 2} y={yv(e.c)} width={bw} height={Math.max(0, yv(0) - yv(e.c))} fill="#2a6fd0" fillOpacity={0.92} rx={3} />
                    <rect x={xc(i) + 2} y={yv(e.p)} width={bw} height={Math.max(0, yv(0) - yv(e.p))} fill={GREEN} fillOpacity={0.92} rx={3} />
                    {showLbl(i) && <text x={xc(i)} y={H - 10} fontSize={11.5} fontWeight={hi === i ? 800 : 600} textAnchor="middle" fill={hi === i ? "#14213d" : "#5b6070"}>{mon(k)}</text>}
                  </g>
                ))}
                <path d={path} fill="none" stroke={AMBER} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" pointerEvents="none" />
                {pts.map(([x, y], i) => <circle key={i} cx={x} cy={y} r={hi === i ? 4.5 : 2.6} fill={hi === i ? AMBER : "#fff"} stroke={AMBER} strokeWidth={1.6} pointerEvents="none" />)}
              </svg>
              {tip && (
                <div style={{ position: "absolute", left: tipX, top: 4, width: tipW, pointerEvents: "none", background: "#14213d", color: "#fff", borderRadius: 9, padding: "8px 11px", fontSize: 11.5, lineHeight: 1.55, boxShadow: "0 8px 22px rgba(20,33,61,.35)", zIndex: 3 }}>
                  <div style={{ fontWeight: 800, marginBottom: 2 }}>{mon(tip.k, true)}</div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}><span style={{ color: "#9cc0f5" }}>PR Created</span><b>{fN(tip.e.c)}</b></div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}><span style={{ color: "#8be0bb" }}>PO Released</span><b>{fN(tip.e.p)}</b></div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}><span style={{ color: "#f5cd6e" }}>Conversion</span><b>{tip.p.toFixed(1)}%</b></div>
                </div>
              )}
            </div>
          </div>
          <svg width={PR} height={H} style={{ flexShrink: 0, display: "block" }}>
            {[0, 25, 50, 75, 100].map(q => <text key={q} x={8} y={yp(q) + 4} fontSize={11} fill="#b07a00">{q}%</text>)}
          </svg>
        </div>
      )}
      {n > 0 && W > mw && <div style={{ fontSize: 10.5, color: "var(--mut)", marginTop: 4 }}>← swipe to see all months →</div>}
    </div>
  );
}

/* ---------------- executive scorecard (top of page) ----------------
 * Five headline KPIs → 5-step journey strip → stage / monthly / ageing
 * charts → project- and department-wise summary. Everything is derived
 * from the same filtered `rows`, so it always agrees with the sections
 * below it. Click any tile / bar / row → the exact PR list. */
const SC_STEPS: { k: string; l: string; c: string; test: (j: Journey) => boolean }[] = [
  { k: "created", l: "PR Created", c: "#1c3f6e", test: () => true },
  { k: "sap", l: "SAP Approval", c: "#7a4bb8", test: j => j.reached.sap_released || j.reached.qms_created || j.reached.po_created },
  { k: "qms", l: "QMS Approval", c: "#c0392b", test: j => j.reached.qms_approved || j.reached.po_created },
  { k: "nfa", l: "Vendor Selection (NFA)", c: "#c99a3a", test: j => j.reached.nfa_approved || j.reached.po_created },
  { k: "po", l: "PO Released", c: "#1BAF7A", test: j => j.done },
];
const createdOf = (j: Journey) => j.m.sap_created ?? j.m.qms_created;
const pct1 = (a: number, b: number) => (b ? ((a / b) * 100).toFixed(1) : "0.0") + "%";

function Scorecard({ rows, deleted, flow, from, to, openList, onMonth, afterMonthly }: {
  rows: Journey[]; deleted: Journey[]; flow: "sap" | "qms"; from: string; to: string;
  openList: (title: string, js: Journey[], sub?: string) => void;
  onMonth: (mk: string, label: string) => void;
  /** rendered right under the Monthly PR to PO Progress chart */
  afterMonthly?: React.ReactNode;
}) {
  const [stageMode, setStageMode] = useState<"count" | "value">("count");
  const [viewBy, setViewBy] = useState<"project" | "dept">("project");
  const tot = rows.length;
  const done = rows.filter(j => j.done);
  const exc = rows.filter(j => j.exception && !j.done);
  const pend = rows.filter(j => !j.done && !j.exception);
  const sum = (js: Journey[]) => js.reduce((s, j) => s + j.value, 0);
  const tats = done.map(tatOf).filter((x): x is number => x !== null);
  const avgTat = tats.length ? tats.reduce((a, b) => a + b, 0) / tats.length : null;


  /* journey strip */
  const steps = SC_STEPS.map(s => { const js = rows.filter(s.test); return { ...s, js, n: js.length, val: sum(js) }; });

  /* stage-wise progress bars */
  const stageMax = Math.max(...steps.map(s => (stageMode === "count" ? s.n : s.val)), 1);

  /* monthly cohort: PRs created in month vs those whose PO is released */
  const monthly = useMemo(() => {
    const m = new Map<string, { c: number; p: number }>();
    rows.forEach(j => {
      const c = createdOf(j); if (c === null) return;
      const k = iso(c).slice(0, 7);
      if (!m.has(k)) m.set(k, { c: 0, p: 0 });
      const e = m.get(k)!; e.c++; if (j.done) e.p++;
    });
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [rows]);

  /* pending ageing (since PR creation) */
  const BANDS: [string, number, number, string][] = [["0–15 days", 0, 15, "#1BAF7A"], ["16–30 days", 16, 30, "#2a7fd4"], ["31–60 days", 31, 60, "#EDA100"], ["> 60 days", 61, 1e9, "#c0392b"]];
  const today = todayUtc();
  const ageOf = (j: Journey) => { const c = createdOf(j) ?? j.pendingSince; return c === null ? null : Math.max(0, days(c, today)); };
  const bands = BANDS.map(([l, lo, hi, c]) => ({ l, c, js: pend.filter(j => { const a = ageOf(j); return a !== null && a >= lo && a <= hi; }) }));
  const bandTot = Math.max(bands.reduce((s, b) => s + b.js.length, 0), 1);

  /* group tables */
  const groups = useMemo(() => {
    const keyOf = (j: Journey) => (viewBy === "project" ? plantOf(j) : (j.dept !== "—" ? j.dept : null));
    const m = new Map<string, Journey[]>();
    rows.forEach(j => { const k = keyOf(j); if (k) { if (!m.has(k)) m.set(k, []); m.get(k)!.push(j); } });
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [rows, viewBy]);
  const heat = (p: number) => (p >= 65 ? "#d6f3e6" : p >= 55 ? "#fdf0cf" : "#fbdcd8");
  const gStats = (js: Journey[]) => {
    const d = js.filter(j => j.done), p = js.filter(j => !j.done && !j.exception), x = js.filter(j => j.exception && !j.done);
    const t = d.map(tatOf).filter((v): v is number => v !== null);
    return { d, p, x, val: sum(d), conv: js.length ? (d.length / js.length) * 100 : 0, tat: t.length ? t.reduce((a, b) => a + b, 0) / t.length : null };
  };
  const grandStats = gStats(rows);
  const hov = (e: React.MouseEvent<HTMLElement>, on: boolean) => { e.currentTarget.style.background = on ? "#faf8f2" : ""; };

  const SecTitle = ({ t, s }: { t: string; s?: string }) => (
    <div style={{ display: "flex", alignItems: "baseline", gap: 10, margin: "4px 2px 8px" }}>
      <span style={{ fontFamily: "Georgia,serif", fontSize: 17, fontWeight: 700, color: "var(--ink)" }}>{t}</span>
      {s && <span style={{ fontSize: 11, color: "var(--mut)" }}>{s}</span>}
    </div>
  );

  /* donut */
  const R = 62, CIR = 2 * Math.PI * R; let acc = 0;

  return (
    <div style={{ marginBottom: 6 }}>
      <SecTitle t="Executive scorecard" s={`${from} → ${to} · click any tile, bar or row → the exact PRs`} />
      {/* 1 · the three statuses and their sub-statuses (each line → drill-down) */}
      {(() => {
        const excAll = [...exc, ...deleted];
        const direct = (j: Journey) => j.skipStages.includes("qms_created");
        const over15 = pend.filter(j => daysOf(j) > 15);
        const exMeta: [ExK, string][] = [["rej", "Rejected / Returned"], ["del", "Deleted"], ["can", "Cancelled / Closed"]];
        type Sub = { l: string; js: Journey[]; c: string; sub?: string; extra?: string };
        const cards: { k: string; v: string; l1: string; c: [string, string]; ic: string; js: Journey[]; subs: Sub[] }[] = [
          { k: flow === "sap" ? "Total PRs" : "QMS-direct PRs", v: fN(tot), l1: fMoney(sum(rows)), c: ["#1c3f6e", "#0f2547"], ic: "📄", js: rows, subs: [
            { l: "Pending", js: pend, c: "#ffd27a" }, { l: "Completed", js: done, c: "#8be3b8" }, { l: "Rejected / Deleted / Cancelled", js: excAll, c: "#ffb4a8" },
          ] },
          { k: "Pending", v: fN(pend.length), l1: `${pct1(pend.length, tot)} of total · ${fMoney(sum(pend))}`, c: ["#d9962a", "#a9680f"], ic: "⏳", js: pend, subs: [
            ...WHERE.map(w => { const js = pend.filter(j => whereOf(j) === w.k); const o = Math.max(0, ...js.map(daysOf)); return { l: `At ${w.l}`, js, c: "#fff", sub: "longest waiting first", extra: js.length ? `oldest ${o} d` : "" }; }),
            { l: "Waiting over 15 days", js: over15, c: "#ffe0d6", sub: "longest waiting first" },
          ] },
          { k: "Completed", v: fN(done.length), l1: `${pct1(done.length, tot)} of total · avg ${avgTat !== null ? avgTat.toFixed(0) : "—"} days PR → PO`, c: ["#1e9a6c", "#0f6647"], ic: "✔", js: done, subs: [
            { l: "Full cycle (SAP → QMS → NFA → PO)", js: done.filter(j => !direct(j)), c: "#fff" },
            { l: "Direct SAP → PO (no QMS)", js: done.filter(direct), c: "#fff" },
            { l: "Took over 30 days", js: done.filter(j => (tatOf(j) ?? 0) > 30), c: "#fff" },
          ] },
          { k: "Rejected / Deleted / Cancelled", v: fN(excAll.length), l1: `${pct1(excAll.length, tot + deleted.length)} of all PRs`, c: ["#c0392b", "#7e1f14"], ic: "✕", js: excAll, subs:
            exMeta.map(([kk, l]) => ({ l, js: excAll.filter(j => exKind(j) === kk), c: "#fff", sub: "reason, who and when on each PR" })) },
        ];
        const pickSub = (card: string, s: Sub) => openList(`${card} › ${s.l}`, [...s.js].sort((a, b) => daysOf(b) - daysOf(a)), s.sub);
        return (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(250px, 1fr))", gap: 12, marginBottom: 14 }}>
            {cards.map(cd => (
              <div key={cd.k} className="g3d" style={{ ...GLASS(cd.c[0], cd.c[1]), display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ position: "absolute", top: -30, right: -30, width: 110, height: 110, borderRadius: "50%", background: "rgba(255,255,255,.10)" }} />
                <div style={{ display: "flex", gap: 12, alignItems: "center", cursor: "pointer" }} onClick={() => openList(cd.k, [...cd.js].sort((a, b) => daysOf(b) - daysOf(a)))}>
                  <div style={{ width: 42, height: 42, borderRadius: 12, background: "rgba(255,255,255,.2)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20, flexShrink: 0, border: "1px solid rgba(255,255,255,.3)" }}>{cd.ic}</div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 10, fontWeight: 800, letterSpacing: "1.2px", textTransform: "uppercase", color: "rgba(255,255,255,.88)" }}>{cd.k}</div>
                    <div style={{ fontFamily: "Georgia,serif", fontSize: 26, fontWeight: 700, lineHeight: 1.1, marginTop: 2, textShadow: "0 2px 4px rgba(0,0,0,.25)" }}>{cd.v}</div>
                    <div style={{ fontSize: 10.5, fontWeight: 600, color: "rgba(255,255,255,.85)", marginTop: 2 }}>{cd.l1}</div>
                  </div>
                </div>
                <div style={{ borderTop: "1px solid rgba(255,255,255,.22)", paddingTop: 6, position: "relative" }}>
                  {cd.subs.map(s => (
                    <div key={s.l} onClick={() => pickSub(cd.k, s)}
                      style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 11.5, padding: "3px 6px", margin: "0 -6px", borderRadius: 6, cursor: "pointer", color: "rgba(255,255,255,.92)" }}
                      onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = "rgba(255,255,255,.14)"; }}
                      onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = ""; }}>
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.l}</span>
                      <span style={{ whiteSpace: "nowrap", fontWeight: 800, color: s.c }}>{fN(s.js.length)}{s.extra ? <span style={{ fontWeight: 600, opacity: 0.8 }}> · {s.extra}</span> : null} ›</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        );
      })()}

      {/* 3 · charts */}
      <div style={{ marginBottom: 14 }}><MonthlyChart data={monthly} onPick={onMonth} /></div>
      {afterMonthly}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: 14, marginBottom: 14 }}>
        <div style={{ ...CARD, marginBottom: 0 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <h3 style={H3}>Stage-wise PR to PO Progress</h3>
            <span style={{ display: "flex", gap: 4 }}>
              {(["count", "value"] as const).map(m => (
                <button key={m} onClick={() => setStageMode(m)}
                  style={{ border: "1px solid #d8d2c4", background: stageMode === m ? NAVY : "#fff", color: stageMode === m ? "#fff" : NAVY, borderRadius: 7, fontSize: 11, fontWeight: 700, padding: "3px 10px", cursor: "pointer" }}>{m === "count" ? "Count" : "Value (₹ Cr)"}</button>
              ))}
            </span>
          </div>
          <div style={CAP}>how many PRs (or how much value) crossed each step</div>
          {steps.map(s => {
            const v = stageMode === "count" ? s.n : s.val;
            return (
              <div key={s.k} onClick={() => openList(`Reached: ${s.l}`, s.js)} style={{ display: "flex", alignItems: "center", gap: 8, margin: "9px 0", cursor: "pointer" }}
                onMouseEnter={e => showTip(e, `<b>${s.l}</b><br/>${fN(s.n)} PRs · ${fMoney(s.val)}<br/>click → list`)} onMouseLeave={hideTip}>
                <span style={{ width: 128, fontSize: 11.5, fontWeight: 700, color: "var(--ink)", textAlign: "right", flexShrink: 0 }}>{s.l}</span>
                <div style={{ flex: 1, height: 20, background: "#f0ede5", borderRadius: 5, overflow: "hidden" }}>
                  <div style={{ height: "100%", width: `${(v / stageMax) * 100}%`, background: s.c, borderRadius: 5, transition: "width .5s" }} />
                </div>
                <span style={{ width: 118, fontSize: 11.5, fontWeight: 800, color: "var(--ink)", flexShrink: 0 }}>
                  {stageMode === "count" ? fN(s.n) : fMoney(s.val)} <span style={{ color: "var(--mut)", fontWeight: 700 }}>({pct1(s.n, tot)})</span>
                </span>
              </div>
            );
          })}
        </div>

        <div style={{ ...CARD, marginBottom: 0 }}>
          <h3 style={H3}>Pending PR Ageing (Conversion)</h3>
          <div style={CAP}>days since the PR was created · click a band → those PRs</div>
          <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
            <svg viewBox="0 0 160 160" style={{ width: 160, height: 160, flexShrink: 0 }}>
              <g transform="rotate(-90 80 80)">
                <circle cx={80} cy={80} r={R} fill="none" stroke="#f0ede5" strokeWidth={26} />
                {bands.map(b => {
                  const len = (b.js.length / bandTot) * CIR; const off = acc; acc += len;
                  return len > 0 ? <circle key={b.l} cx={80} cy={80} r={R} fill="none" stroke={b.c} strokeWidth={26} strokeDasharray={`${len} ${CIR - len}`} strokeDashoffset={-off} style={{ cursor: "pointer" }}
                    onClick={() => openList(`Pending ${b.l}`, b.js, "since PR creation")}
                    onMouseEnter={ev => showTip(ev as unknown as React.MouseEvent, `<b>${b.l}</b><br/>${fN(b.js.length)} PRs · ${pct1(b.js.length, bandTot)}<br/>click → list`)} onMouseLeave={hideTip} /> : null;
                })}
              </g>
              <text x={80} y={78} textAnchor="middle" fontFamily="Georgia,serif" fontSize={26} fontWeight={700} fill="#14213d">{fN(pend.length)}</text>
              <text x={80} y={95} textAnchor="middle" fontSize={10} fill="#7d8190">Pending PRs</text>
            </svg>
            <div style={{ flex: 1, minWidth: 150 }}>
              {bands.map(b => (
                <div key={b.l} onClick={() => openList(`Pending ${b.l}`, b.js, "since PR creation")} style={{ display: "flex", alignItems: "center", gap: 8, padding: "5px 0", cursor: "pointer", fontSize: 12 }}>
                  <span style={{ width: 11, height: 11, borderRadius: "50%", background: b.c, flexShrink: 0 }} />
                  <span style={{ flex: 1, fontWeight: 600, color: "var(--ink)" }}>{b.l}</span>
                  <b style={{ width: 34, textAlign: "right" }}>{fN(b.js.length)}</b>
                  <span style={{ width: 52, textAlign: "center", fontSize: 11, fontWeight: 800, borderRadius: 6, padding: "1px 0", background: `${b.c}22`, color: b.c }}>{pct1(b.js.length, bandTot)}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* 4 · project / department summary */}
      <div style={{ ...CARD, marginBottom: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <h3 style={H3}>{viewBy === "project" ? "Project-wise" : "Department-wise"} PR to PO Summary</h3>
          <span style={{ display: "flex", gap: 4, alignItems: "center", fontSize: 11, color: "var(--mut)" }}>View by:
            {([["project", "Project"], ["dept", "Department"]] as const).map(([k, l]) => (
              <button key={k} onClick={() => setViewBy(k)}
                style={{ border: "1px solid #d8d2c4", background: viewBy === k ? NAVY : "#fff", color: viewBy === k ? "#fff" : NAVY, borderRadius: 7, fontSize: 11, fontWeight: 700, padding: "3px 10px", cursor: "pointer" }}>{l}</button>
            ))}
          </span>
        </div>
        <div style={CAP}>{fN(groups.length)} groups · conversion % = PO released ÷ PRs created · click a row → its PRs</div>
        <div style={{ maxHeight: 380, overflow: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
            <thead><tr style={{ position: "sticky", top: 0, background: "#faf9f6", zIndex: 1 }}>
              <th style={TH}>#</th><th style={TH}>{viewBy === "project" ? "Project" : "Department"}</th>
              {["PR Created", "PO Released", "Pending Conversion", "Returned / Cancelled", "PO Value", "Conversion %", "Avg TAT (days)"].map(h => <th key={h} style={{ ...TH, textAlign: "right" }}>{h}</th>)}
            </tr></thead>
            <tbody>
              {groups.map(([k, js], i) => { const g = gStats(js); return (
                <tr key={k} onClick={() => openList(`${viewBy === "project" ? "Project" : "Dept"}: ${k}`, js)} style={{ cursor: "pointer" }} onMouseEnter={e => hov(e, true)} onMouseLeave={e => hov(e, false)}>
                  <td style={{ ...TD, color: "var(--mut)" }}>{i + 1}</td>
                  <td style={{ ...TD, fontWeight: 700, color: "var(--ink)", maxWidth: 240, overflow: "hidden", textOverflow: "ellipsis" }}>{k}</td>
                  <td style={{ ...TD, textAlign: "right", fontWeight: 800 }}>{fN(js.length)}</td>
                  <td style={{ ...TD, textAlign: "right", fontWeight: 700, color: GREEN }}>{fN(g.d.length)}</td>
                  <td style={{ ...TD, textAlign: "right", fontWeight: 700 }}>{fN(g.p.length)}</td>
                  <td style={{ ...TD, textAlign: "right", fontWeight: 700, color: g.x.length ? RED : "var(--mut)" }}>{fN(g.x.length)}</td>
                  <td style={{ ...TD, textAlign: "right", fontWeight: 700 }}>{g.val ? fMoney(g.val) : "—"}</td>
                  <td style={{ ...TD, textAlign: "right" }}><span style={{ background: heat(g.conv), borderRadius: 6, padding: "2px 10px", fontWeight: 800 }}>{g.conv.toFixed(1)}%</span></td>
                  <td style={{ ...TD, textAlign: "right", fontWeight: 700 }}>{g.tat !== null ? g.tat.toFixed(0) : "—"}</td>
                </tr>); })}
              <tr style={{ position: "sticky", bottom: 0, background: "#faf9f6" }}>
                <td style={{ ...TD, borderTop: "2px solid #eae6da" }} colSpan={2}><b>Total</b></td>
                <td style={{ ...TD, borderTop: "2px solid #eae6da", textAlign: "right", fontWeight: 800 }}>{fN(rows.length)}</td>
                <td style={{ ...TD, borderTop: "2px solid #eae6da", textAlign: "right", fontWeight: 800, color: GREEN }}>{fN(grandStats.d.length)}</td>
                <td style={{ ...TD, borderTop: "2px solid #eae6da", textAlign: "right", fontWeight: 800 }}>{fN(grandStats.p.length)}</td>
                <td style={{ ...TD, borderTop: "2px solid #eae6da", textAlign: "right", fontWeight: 800 }}>{fN(grandStats.x.length)}</td>
                <td style={{ ...TD, borderTop: "2px solid #eae6da", textAlign: "right", fontWeight: 800 }}>{fMoney(grandStats.val)}</td>
                <td style={{ ...TD, borderTop: "2px solid #eae6da", textAlign: "right" }}><span style={{ background: heat(grandStats.conv), borderRadius: 6, padding: "2px 10px", fontWeight: 800 }}>{grandStats.conv.toFixed(1)}%</span></td>
                <td style={{ ...TD, borderTop: "2px solid #eae6da", textAlign: "right", fontWeight: 800 }}>{grandStats.tat !== null ? grandStats.tat.toFixed(0) : "—"}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      <SecTitle t="Detail" s="management snapshot · journey summary · approval levels · records — scroll down" />
    </div>
  );
}

export default function PrToPoPage() {
  // POs + QMS are live from SAP OData / VendorGlobe; only the SAP PR
  // leg still comes from the stale SWDBIDB mirror (PR entity pending).
  const defStart = "2026-05-01";
  const defEnd = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(defStart);
  const [to, setTo] = useState(defEnd);
  const [applied, setApplied] = useState({ from: defStart, to: defEnd });
  const [raw, setRaw] = useState<{ sap_pr: Rec[]; sap_po: Rec[]; vg: Rec[]; meta: Record<string, unknown> } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [statusF, setStatusF] = useState<"all" | "flight" | "done" | "exc">("all");
  /* main view = SAP-origin journeys only (SAP PR → QMS → back to SAP PO);
     PRs created directly in QMS (no SAP twin) live in their own bucket */
  const [flow, setFlow] = useState<"sap" | "qms">("sap");
  const [plantF, setPlantF] = useState<string[]>([]);   // empty = all
  const [deptF, setDeptF] = useState<string[]>([]);     // empty = all
  const [acctF, setAcctF] = useState<"all" | "Project" | "Non-project">("all");
  const [stageF, setStageF] = useState(-1);
  const [drawer, setDrawer] = useState<Journey | null>(null);
  const [list, setList] = useState<ListSel | null>(null);
  const [page, setPage] = useState(1);
  const [showSug, setShowSug] = useState(false);
  const [reportView, setReportView] = useState<null | "openpr" | "unrelpr" | "sappr2po" | "qmsfull" | "qmspr">(null);
  /* reports stay mounted after first open so toggling is instant */
  const [loadedReports, setLoadedReports] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (reportView) setLoadedReports(prev => prev.has(reportView) ? prev : new Set(prev).add(reportView));
  }, [reportView]);
  const sugRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (sugRef.current && !sugRef.current.contains(e.target as Node)) setShowSug(false); };
    document.addEventListener("mousedown", h); return () => document.removeEventListener("mousedown", h);
  }, []);

  /** open the drill list drawer: journeys sorted oldest-movement-first */
  const openList = (title: string, js: Journey[], sub?: string, notes?: Map<string, string>) =>
    setList({
      title, sub,
      rows: [...js].sort((a, b) => (a.pendingSince ?? 9e15) - (b.pendingSince ?? 9e15))
        .map(j => ({ j, note: notes?.get(j.id) })),
    });

  useEffect(() => {
    let alive = true;
    setLoading(true); setError(null);
    /* never wait forever: give up after 2 minutes and show the error with the reload hint */
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 120000);
    fetch(`${API_BASE}/pr2po/data?startdate=${applied.from}&enddate=${applied.to}`, { signal: ctl.signal })
      .then(r => r.json())
      .then(j => { if (!alive) return; if (!j.ok) throw new Error(j.error || "backend error"); setRaw(j); setLoading(false); })
      .catch(e => {
        if (!alive) return;
        setError(e?.name === "AbortError" ? "the API did not answer within 2 minutes (it may be busy or stuck) - press Apply to retry" : String(e.message || e));
        setLoading(false);
      })
      .finally(() => clearTimeout(timer));
    return () => { alive = false; clearTimeout(timer); ctl.abort(); };
  }, [applied]);

  const journeys = useMemo(() => raw ? buildJourneys(raw) : [], [raw]);
  const qmsDirectCount = useMemo(() => journeys.filter(j => j.origin === "vg").length, [journeys]);
  const flowJs = useMemo(() => journeys.filter(j => (flow === "sap" ? j.origin === "sap" : j.origin === "vg")), [journeys, flow]);
  /* search suggestions: PR / PO / vendor / plant / dept / text matches */
  const suggestions = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (s.length < 2) return [];
    const out: { t: string; v: string; j?: Journey }[] = [];
    const seenV = new Set<string>();
    const push = (t: string, v: string, j?: Journey) => {
      const key = `${t}|${v}`;
      if (v && !seenV.has(key) && out.length < 9) { seenV.add(key); out.push({ t, v, j }); }
    };
    for (const j of flowJs) {
      if (out.length >= 9) break;
      if (j.id.toLowerCase().includes(s)) push("PR", j.id, j);
      const po = String(j.po?.EBELN ?? "");
      if (po.toLowerCase().includes(s)) push("PO", po, j);
      if (j.vendor !== "—" && j.vendor.toLowerCase().includes(s)) push("Vendor", j.vendor);
      const pl = plantOf(j) ?? "";
      if (pl.toLowerCase().includes(s)) push("Plant", pl);
      if (j.dept !== "—" && j.dept.toLowerCase().includes(s)) push("Dept", j.dept);
    }
    if (out.length < 9) {
      for (const j of flowJs) {
        if (out.length >= 9) break;
        if (j.desc !== "—" && j.desc.toLowerCase().includes(s)) push("Text", j.desc.slice(0, 60), j);
      }
    }
    return out;
  }, [q, flowJs]);
  /* cascading filters: each list offers only what the OTHER selected filters leave */
  const inPlant = (j: Journey) => !plantF.length || plantF.includes(plantOf(j) ?? "—");
  const inDept = (j: Journey) => !deptF.length || deptF.includes(j.dept);
  const inAcct = (j: Journey) => acctF === "all" || j.acct === acctF;
  const plantOpts = useMemo(() => [...new Set(flowJs.filter(j => inDept(j) && inAcct(j)).map(plantOf).filter((x): x is string => !!x))].sort(),
    [flowJs, deptF, acctF]); // eslint-disable-line react-hooks/exhaustive-deps
  const deptOpts = useMemo(() => [...new Set(flowJs.filter(j => inPlant(j) && inAcct(j)).map(j => j.dept).filter(d => d !== "—"))].sort(),
    [flowJs, plantF, acctF]); // eslint-disable-line react-hooks/exhaustive-deps
  const acctBase = flowJs.filter(j => inPlant(j) && inDept(j));
  const deletedJs = useMemo(() => {
    if (!raw || flow !== "sap") return [];
    const s = q.trim().toLowerCase();
    return buildDeletedPrs(raw).filter(j => inPlant(j) && inDept(j) && inAcct(j)
      && (!s || `${j.id} ${j.desc} ${j.dept} ${plantOf(j) ?? ""}`.toLowerCase().includes(s)));
  }, [raw, flow, plantF, deptF, acctF, q]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = useMemo(() => journeys.filter(j => {
    if (flow === "sap" ? j.origin !== "sap" : j.origin !== "vg") return false;
    if (plantF.length && !plantF.includes(plantOf(j) ?? "—")) return false;
    if (deptF.length && !deptF.includes(j.dept)) return false;
    if (acctF !== "all" && j.acct !== acctF) return false;
    if (q.trim()) {
      const s = q.trim().toLowerCase();
      if (!j.id.toLowerCase().includes(s) && !j.desc.toLowerCase().includes(s) &&
          !j.vendor.toLowerCase().includes(s) && !(j.po?.EBELN ?? "").toLowerCase().includes(s) &&
          !j.dept.toLowerCase().includes(s) && !(plantOf(j) ?? "").toLowerCase().includes(s)) return false;
    }
    if (statusF === "flight" && (j.done || j.exception)) return false;
    if (statusF === "done" && !j.done) return false;
    if (statusF === "exc" && !j.exception) return false;
    if (stageF >= 0 && (j.done || j.exception || j.stageIdx !== stageF)) return false;
    return true;
  }), [journeys, q, statusF, stageF, flow, plantF, deptF, acctF]);

  /* mutually exclusive buckets — a journey whose PO released counts as
     completed even if a QMS status also matched an exception text */
  const completed = rows.filter(j => j.done);
  const exceptions = rows.filter(j => j.exception && !j.done);
  const inFlight = rows.filter(j => !j.done && !j.exception);
  /* POs already created but journey not finished (awaiting PO release) —
     these are IN-FLIGHT, called out in the tile sub-line so "completed +
     in-flight + exceptions = total" stays true. */


  /* avg TAT per consecutive leg */
  const legTats = STAGES.slice(1).map((s, i) => {
    const prevK = STAGES[i].k;
    const ds = rows.map(j => {
      const a = j.m[prevK], b = j.m[s.k];
      return a !== null && b !== null ? days(a, b) : null;
    }).filter((x): x is number => x !== null && x >= 0);
    ds.sort((a, b) => a - b);
    return { from: STAGES[i], to: s, n: ds.length, avg: ds.length ? ds.reduce((x, y) => x + y, 0) / ds.length : null, med: ds.length ? ds[Math.floor(ds.length / 2)] : null };
  });

  /* pending-with table */
  const pendingWith = useMemo(() => {
    const m = new Map<string, { n: number; oldest: number | null; stage: string; sys: string; who: string }>();
    inFlight.forEach(j => {
      const who = j.pendingWith || "—", sys = sysOf(j), k = `${sys}|${who}`;
      if (!m.has(k)) m.set(k, { n: 0, oldest: null, stage: `${sys} · ${STAGES[Math.min(j.stageIdx, 7)].l}`, sys, who });
      const e = m.get(k)!; e.n++;
      if (j.pendingSince !== null && (e.oldest === null || j.pendingSince < e.oldest)) e.oldest = j.pendingSince;
    });
    return [...m.entries()].sort((a, b) =>
      SYSTEMS.indexOf(a[1].sys as typeof SYSTEMS[number]) - SYSTEMS.indexOf(b[1].sys as typeof SYSTEMS[number]) || b[1].n - a[1].n);
  }, [inFlight]);

  /* aging of in-flight (days since last milestone) */
  const AGE_BANDS = [["0–3 d", 0, 3], ["4–7 d", 4, 7], ["8–15 d", 8, 15], ["16–30 d", 16, 30], ["31–60 d", 31, 60], ["> 60 d", 61, 1e9]] as const;
  const aging = AGE_BANDS.map(([l, lo, hi]) => ({
    l, n: inFlight.filter(j => { if (j.pendingSince === null) return false; const a = idleDays(j.pendingSince); return a >= lo && a <= hi; }).length,
  }));

  /* full bifurcation: in-flight by stage, exceptions by type */
  const stageBreak = STAGES.map((s, i) => {
    const js = inFlight.filter(j => j.stageIdx === i);
    const idles = js.map(j => (j.pendingSince !== null ? idleDays(j.pendingSince) : null))
      .filter((x): x is number => x !== null);
    return {
      s, i, js,
      avgIdle: idles.length ? idles.reduce((a, b) => a + b, 0) / idles.length : null,
      maxIdle: idles.length ? Math.max(...idles) : null,
      value: js.reduce((a, j) => a + j.value, 0),
    };
  });
  const excByType = useMemo(() => {
    const m = new Map<string, Journey[]>();
    exceptions.forEach(j => { const k = j.exception!; if (!m.has(k)) m.set(k, []); m.get(k)!.push(j); });
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  /* month → journeys, for trend-chart drill */
  const monthPick = (mk: string, label: string) => {
    const js = rows.filter(j => { const c = j.m.sap_created ?? j.m.qms_created; return c !== null && iso(c).slice(0, 7) === mk; });
    openList(`PRs created in ${label}`, js);
  };

  type SyncMeta = {
    source?: string; pr_live?: boolean;
    SAP_PR?: { last_sync_age_s?: number | null; newest_pr_date?: string | null; newest_pr_age_days?: number | null; newest_pr_from?: string | null };
    loop?: { name?: string; running?: boolean; last_ok_age_s?: number | null; last_error?: string | null; last_error_age_s?: number | null };
  };
  const sync = (raw?.meta as { sync?: SyncMeta } | undefined)?.sync;
  const ago = (s: number) => s < 3600 ? `${Math.max(1, Math.round(s / 60))} min ago` : s < 172800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`;
  /* "synced" = the SAP mirror loop's last successful cycle (API heartbeat); older APIs only report
     the newest changed row, which is labelled as such */
  const loop = sync?.loop, okAge = loop?.last_ok_age_s ?? null, errAge = loop?.last_error_age_s ?? null;
  const failing = !!loop?.last_error && (okAge === null || (errAge !== null && errAge < okAge));
  const changeAge = sync?.SAP_PR?.last_sync_age_s ?? null;
  const newestAge = sync?.SAP_PR?.newest_pr_age_days ?? null;
  /* live SAP source: OData since the SAP BI database (.33) was retired; PR lines only arrive once the
     PR entity set is connected — until then PRs come from the old mirror and stop at its last date */
  const viaOdata = sync?.source === "sap_odata";
  const viaZpr2po = sync?.source === "sap_zpr2po";
  const prNotLive = viaOdata && sync?.pr_live === false;
  const pageSize = 25;
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const pageRows = [...rows].sort((a, b) => (b.pendingSince ?? 0) - (a.pendingSince ?? 0)).slice((page - 1) * pageSize, page * pageSize);

  const tatNotes = new Map(completed.map(j => {
    const a = j.m.sap_created ?? j.m.qms_created, b = j.m.po_released ?? j.m.po_created;
    return [j.id, a !== null && b !== null ? `${days(a, b)} d total` : ""] as [string, string];
  }));
  /* ---------- Reports view: live source tables, embedded ---------- */
  if (reportView) {
    const REPORTS: [typeof reportView & string, string, string][] = [
      ["openpr", "Open PR List", ""],
      ["unrelpr", "Unreleased PR List", ""],
      ["sappr2po", "SAP PR → PO", `${API_BASE}/sappr2po`],
      ["qmsfull", "QMS Full (NFA TAT)", `${API_BASE}/nfatat`],
      ["qmspr", "QMS Replication PR", `${API_BASE}/`],
    ];
    return (
      <div className="sw-inv" style={{ minHeight: "100vh", background: "#f6f4ef", display: "flex", flexDirection: "column" }}>
        <PageBanner bleed title="PR → PO · Live Reports" sub={<>raw source tables, live from the 5-minute syncs · filter, sort and download Excel inside each report</>}>
          <button className="pb-btn" onClick={() => setReportView(null)}>‹ Back to Dashboard</button>
          <div>
            <div style={BANNER_LBL}>Report</div>
            <BannerPills items={REPORTS.map(r => [r[0], r[1]]) as [string, string][]}
              value={reportView} onChange={k => setReportView(k as typeof reportView)} />
          </div>
        </PageBanner>
        {/* all visited reports stay mounted; toggling only flips visibility */}
        {/* Open / Unreleased PR lists are built here (filters + export choice); the rest are API pages */}
        {reportView === "openpr" && <PrListReport kind="open" />}
        {reportView === "unrelpr" && <PrListReport kind="unreleased" />}
        {REPORTS.filter(r => r[2] && loadedReports.has(r[0])).map(([k, t, u]) => (
          <iframe key={k} src={u} title={t}
            style={{ flex: 1, width: "100%", minHeight: "calc(100vh - 150px)", border: "none", background: "#fff",
                     display: k === reportView ? "block" : "none" }} />
        ))}
      </div>
    );
  }

  return (
    <div className="sw-inv" style={{ minHeight: "100vh", background: "#f6f4ef" }}>
      <PageBanner bleed title="PR → PO Journey"
        sub={<>SAP PR → QMS approvals → NFA vendor selection → SAP PO · live
          {viaOdata ? <> · via SAP OData</> : viaZpr2po ? <> · <strong style={{ color: "#8be3b8" }}>● live from SAP</strong> (syncs every 5 min)</> : null}
          {okAge !== null ? <> · synced {ago(okAge)}</> : loop ? null : changeAge !== null ? <> · last SAP change {ago(changeAge)}</> : null}
          {failing ? <> · <strong style={{ color: "#ff9b8f" }} title={loop?.last_error ?? ""}>SAP sync failing{okAge === null ? " — no successful sync since restart" : ""}</strong></> : null}
          {!failing && newestAge !== null && newestAge > 3 ? <> · <strong style={{ color: "#ffd27a" }}>newest SAP PR {sync?.SAP_PR?.newest_pr_date} ({newestAge} days old{prNotLive ? " — SAP PR feed not connected yet, POs are live" : ""})</strong></> : null}
          {raw ? <> · {fN(journeys.length)} journeys in window</> : null}</>}>
        <div>
          <div style={BANNER_LBL}>From (PR created)</div>
          <input type="date" value={from} onChange={e => setFrom(e.target.value)} style={{ ...BANNER_CTL, width: 150, color: "#14213d", colorScheme: "light" } as React.CSSProperties} />
        </div>
        <div>
          <div style={BANNER_LBL}>To</div>
          <input type="date" value={to} onChange={e => setTo(e.target.value)} style={{ ...BANNER_CTL, width: 150, color: "#14213d", colorScheme: "light" } as React.CSSProperties} />
        </div>
        <button className="pb-btn" onClick={() => { setApplied({ from, to }); setPage(1); }}>Apply</button>
        <div ref={sugRef} style={{ position: "relative" }}>
          <div style={BANNER_LBL}>Search</div>
          <input value={q} onChange={e => { setQ(e.target.value); setPage(1); setShowSug(true); }} onFocus={() => setShowSug(true)}
            placeholder="PR / PO / vendor / plant / dept…"
            style={{ ...BANNER_CTL, width: 230, cursor: "text", color: "#14213d" } as React.CSSProperties} />
          {showSug && suggestions.length > 0 && (
            <div style={{ position: "absolute", top: "100%", left: 0, marginTop: 4, zIndex: 50, background: "#fff", border: "1px solid #d8d2c4", borderRadius: 10, boxShadow: "0 10px 30px rgba(20,33,61,.25)", minWidth: 300, maxWidth: 420, overflow: "hidden" }}>
              {suggestions.map(sg => (
                <div key={`${sg.t}|${sg.v}`}
                  onClick={() => {
                    setShowSug(false); setPage(1);
                    if ((sg.t === "PR" || sg.t === "PO") && sg.j) { setQ(sg.j.id); setDrawer(sg.j); }
                    else setQ(sg.v);
                  }}
                  style={{ display: "flex", gap: 8, alignItems: "center", padding: "7px 11px", cursor: "pointer", fontSize: 12.5, borderBottom: "1px solid #f3f0e8" }}
                  onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = "#faf6ec"; }}
                  onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = ""; }}>
                  <span style={{ background: "#14213d", color: "#c9b27c", fontWeight: 800, fontSize: 9, borderRadius: 5, padding: "2px 6px", letterSpacing: ".5px", flexShrink: 0, width: 42, textAlign: "center" }}>{sg.t.toUpperCase()}</span>
                  <span style={{ color: "#14213d", fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{sg.v}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <div>
          <div style={BANNER_LBL}>Flow</div>
          <BannerPills items={[["sap", "SAP → QMS → SAP"], ["qms", `QMS-direct (${fN(qmsDirectCount)})`]] as const}
            value={flow} onChange={k => { setFlow(k); setStageF(-1); setPage(1); }} />
        </div>
        <MultiSel label="Plant / Project" options={plantOpts} value={plantF} onChange={v => { setPlantF(v); setPage(1); }} />
        <MultiSel label="Department" options={deptOpts} value={deptF} onChange={v => { setDeptF(v); setPage(1); }} />
        <div>
          <div style={BANNER_LBL}>Type</div>
          <BannerPills items={[["all", "All"], ["Project", `Project (${fN(acctBase.filter(j => j.acct === "Project").length)})`], ["Non-project", `Non-project (${fN(acctBase.filter(j => j.acct === "Non-project").length)})`]] as const}
            value={acctF} onChange={k => { setAcctF(k); setPage(1); }} />
        </div>
        {<div>
          <div style={BANNER_LBL}>Status</div>
          <BannerPills items={[["all", "All"], ["flight", "Pending"], ["done", "Completed"], ["exc", "Rejected"]] as const}
            value={statusF} onChange={k => { setStatusF(k); setStageF(-1); setPage(1); }} />
        </div>}
        <button className="pb-btn" onClick={() => setReportView("openpr")}>📄 Reports</button>
        <button className="pb-btn" onClick={() => { setQ(""); setStatusF("all"); setStageF(-1); setFlow("sap"); setPlantF([]); setDeptF([]); setAcctF("all"); setFrom(defStart); setTo(defEnd); setApplied({ from: defStart, to: defEnd }); setPage(1); }}>⟲ Reset</button>
      </PageBanner>

      <div style={{ padding: "16px 20px 40px" }}>
        {loading && <div style={{ ...CARD, textAlign: "center", padding: 40, color: "var(--mut)", fontWeight: 600 }}>Loading live journey data…</div>}
        {error && (
          <div style={{ ...CARD, borderLeft: `6px solid ${RED}` }}>
            <h3 style={H3}>Backend unreachable</h3>
            <div style={{ fontSize: 13, color: "var(--ink)", marginTop: 6 }}>
              Could not load <code>{API_BASE}/pr2po/data</code> — {error}.<br />
              Check the VendorGlobeAPI service on 192.168.66.28 (<code>/pr2po/health</code>) and that this machine can reach it.
            </div>
          </div>
        )}
        {!loading && !error && raw && (<>
          {/* Stale-feed notice - computed from the data, disappears when fresh rows arrive */}
          {(() => {
            const mxSap = Math.max(0, ...(raw.sap_pr as Rec[]).map(r => pDate(r.Badat) ?? pDate(r.Erdat) ?? 0));
            const stale = mxSap > 0 && days(mxSap, todayUtc()) > 14;
            return stale ? (
              <div style={{ background: "#fdf6e3", border: `1px solid ${AMBER}`, borderLeft: `6px solid ${AMBER}`, borderRadius: 10, padding: "9px 14px", marginBottom: 12, fontSize: 12.5, color: "var(--ink)", fontWeight: 600 }}>
                ⚠ SAP <b>PR</b> feed: no new SAP PR documents since <b>{fD(mxSap)}</b> — check the SAP sync (<code>/pr2po/live/health</code>).
              </div>
            ) : null;
          })()}

          <Scorecard rows={rows} deleted={statusF === "all" || statusF === "exc" ? deletedJs : []} flow={flow} from={applied.from} to={applied.to}
            openList={(t, js, sub) => openList(t, js, sub, t.startsWith("Average") || t.startsWith("PO Rel") ? tatNotes : undefined)} onMonth={monthPick}
            afterMonthly={<>
          {/* Management snapshot — plain-language cards */}
          <Zoomable title="Status in each system" collapsible>
            <div style={CARD}>
              <h3 style={H3}>Status in each system — original statuses</h3>
              <div style={CAP}>every PR counted once per system, by the status that system itself shows · click a status → those PRs with where, with whom and since when</div>
              {(() => {
                const pick = (title: string, js: Journey[]) => openList(title, [...js].sort((a, b) => (b.pendingSince ?? 0) - (a.pendingSince ?? 0)));
                const cnt = (js: Journey[], key: (j: Journey) => string) => {
                  const m = new Map<string, Journey[]>();
                  js.forEach(j => { const k = key(j); if (!m.has(k)) m.set(k, []); m.get(k)!.push(j); });
                  return [...m.entries()].sort((a, b) => b[1].length - a[1].length);
                };
                const NOTYET = "— not reached yet";
                const SAP_PR_ST: Record<string, string> = { "01": "01 - Version in process", "02": "02 - Active", "03": "03 - In release", "04": "04 - For overall release", "05": "05 - Release completed", "08": "08 - Release refused" };
                const sapPrSt = (j: Journey) => {
                  if (j.origin !== "sap") return NOTYET;
                  const code = String((j.prLine?.Procstat as string | undefined) ?? "").trim().padStart(2, "0");
                  if (SAP_PR_ST[code]) return SAP_PR_ST[code];
                  return j.reached.sap_released ? "05 - Release completed" : "03 - In release";
                };
                const vgSt = (v: string | null | undefined) => { const s = String(v ?? "").trim(); return !s || s === "NA" || s === "None" ? null : s; };
                const qmsSt = (j: Journey) => vgSt(j.vg?.PRH_Status_Desc) ?? (j.reached.qms_created ? "Created" : NOTYET);
                const nfaSt = (j: Journey) => {
                  const s = vgSt(j.vg?.NFA_Status_Desc);
                  if (s) return /draft/i.test(s) ? "Draft (with NFA initiator)" : s;
                  return j.reached.nfa_created ? "Created" : j.skipStages.includes("nfa_created") ? "No NFA needed" : NOTYET;
                };
                const poSt = (j: Journey) => {
                  const ps = (j.pos ?? []) as Record<string, unknown>[];
                  if (!ps.length && !j.po) return NOTYET;
                  if (/PO Cancel/i.test(j.exception ?? "")) return "Cancelled (all lines deleted)";
                  const codes = ps.length ? ps.map(p => String(p.PROCSTAT ?? "").trim()) : [String(j.po?.PROCSTAT ?? "").trim()];
                  if (codes.some(c => c === "08" || c === "8")) return "08 - Rejected";
                  if (j.reached.po_released) return "05 - Released";
                  return "03 - In release";
                };
                const delJs = deletedJs;
                const cols: { t: string; sub: string; c: string; data: [string, Journey[]][] }[] = [
                  { t: "SAP PR", sub: "EBAN processing state (BANPR)", c: "#5b4fc4", data: [...cnt(rows.filter(j => j.origin === "sap"), sapPrSt), ...(delJs.length ? [["Deleted (all lines)", delJs] as [string, Journey[]]] : [])] },
                  { t: "QMS PR", sub: "QMS status (PRH_Status_Desc)", c: TEAL, data: cnt(rows, qmsSt) },
                  { t: "NFA", sub: "NFA status (NFA_Status_Desc)", c: GOLD, data: cnt(rows, nfaSt) },
                  { t: "SAP PO", sub: "EKKO processing state (PROCSTAT)", c: GREEN, data: cnt(rows, poSt) },
                ];
                return (
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(250px, 1fr))", gap: 12 }}>
                    {cols.map(col => {
                      const tot = col.data.reduce((s, [, js]) => s + js.length, 0);
                      return (
                        <div key={col.t} style={{ background: "#fff", border: "1px solid #eae6da", borderTop: `4px solid ${col.c}`, borderRadius: 10, padding: "10px 12px" }}>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                            <span style={{ fontWeight: 800, fontSize: 13.5, color: "var(--ink)" }}>{col.t}</span>
                            <span style={{ fontFamily: "Georgia,serif", fontSize: 20, fontWeight: 700, color: col.c }}>{fN(tot)}</span>
                          </div>
                          <div style={{ fontSize: 10.5, color: "var(--mut)", marginBottom: 6 }}>{col.sub}</div>
                          {col.data.map(([st, js]) => (
                            <div key={st} onClick={() => pick(`${col.t} · ${st}`, js)}
                              style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "5px 6px", margin: "0 -6px", borderRadius: 6, cursor: "pointer", fontSize: 12, borderBottom: "1px solid #f3f0e8" }}
                              onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = "#faf6ec"; }}
                              onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = ""; }}>
                              <span style={{ color: st === NOTYET ? "var(--mut)" : "var(--ink)", fontWeight: st === NOTYET ? 500 : 700 }}>{st}</span>
                              <span style={{ fontWeight: 800, color: col.c, whiteSpace: "nowrap" }}>{fN(js.length)} <span style={{ color: "var(--mut)", fontWeight: 600 }}>({pct1(js.length, tot)})</span> ›</span>
                            </div>
                          ))}
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </div>
          </Zoomable>
            </>} />

          {/* Journey summary — full bifurcation of where every PR stands */}
          <Zoomable title="Journey summary" collapsible>
            <div style={CARD}>
              <h3 style={H3}>Journey Summary — where every PR stands right now</h3>
              <div style={CAP}>{fN(rows.length)} PRs in window · click any row or segment → list of those PRs · click a PR → full timeline</div>
              {/* status split bar */}
              {(() => {
                const segs = [
                  ["Exceptions", exceptions, RED], ["In-flight", inFlight, TEAL], ["Completed", completed, GREEN],
                ] as const;
                const tot = Math.max(rows.length, 1);
                return (
                  <div style={{ display: "flex", height: 26, borderRadius: 8, overflow: "hidden", marginBottom: 12, border: "1px solid #eee9dd" }}>
                    {segs.map(([l, js, c]) => js.length > 0 && (
                      <div key={l} onClick={() => openList(`${l} PRs`, [...js])}
                        style={{ width: `${(js.length / tot) * 100}%`, background: c, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", minWidth: js.length ? 34 : 0 }}
                        onMouseEnter={e => showTip(e, `<b>${l}</b><br/>${fN(js.length)} PRs (${((js.length / tot) * 100).toFixed(1)}%)<br/>click → list`)}
                        onMouseMove={e => showTip(e, `<b>${l}</b> ${fN(js.length)}`)} onMouseLeave={hideTip}>
                        <span style={{ color: "#fff", fontWeight: 800, fontSize: 11.5, textShadow: "0 1px 2px rgba(0,0,0,.35)", whiteSpace: "nowrap" }}>{fN(js.length)}</span>
                      </div>
                    ))}
                  </div>
                );
              })()}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: 14 }}>
                {/* in-flight by stage */}
                <div>
                  <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: "1px", textTransform: "uppercase", color: "var(--mut)", marginBottom: 6 }}>In-flight — sitting at stage</div>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                    <thead><tr>
                      <th style={TH}>Stage</th><th style={{ ...TH, textAlign: "right" }}>PRs</th>
                      <th style={{ ...TH, textAlign: "right" }}>Avg idle</th><th style={{ ...TH, textAlign: "right" }}>Max idle</th><th style={{ ...TH, textAlign: "right" }}>Value</th>
                    </tr></thead>
                    <tbody>
                      {stageBreak.filter(b => b.js.length > 0).map(b => (
                        <tr key={b.s.k} onClick={() => openList(b.s.pend, b.js)} style={{ cursor: "pointer" }}
                          onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = "#faf8f2"; }}
                          onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = ""; }}>
                          <td style={TD}><span style={{ background: `${STAGE_COLS[b.i]}1c`, color: STAGE_COLS[b.i], fontWeight: 800, fontSize: 10.5, borderRadius: 999, padding: "2px 9px", whiteSpace: "nowrap" }}>{b.s.pend}</span></td>
                          <td style={{ ...TD, textAlign: "right", fontWeight: 800 }}>{fN(b.js.length)}</td>
                          <td style={{ ...TD, textAlign: "right", fontWeight: 700, color: (b.avgIdle ?? 0) > 30 ? RED : "var(--mut)" }}>{b.avgIdle !== null ? `${b.avgIdle.toFixed(0)} d` : "—"}</td>
                          <td style={{ ...TD, textAlign: "right", fontWeight: 700, color: (b.maxIdle ?? 0) > 30 ? RED : "var(--mut)" }}>{b.maxIdle !== null ? `${b.maxIdle} d` : "—"}</td>
                          <td style={{ ...TD, textAlign: "right", fontWeight: 700 }}>{b.value ? fMoney(b.value) : "—"}</td>
                        </tr>
                      ))}
                      {inFlight.length === 0 && <tr><td style={{ ...TD, color: "var(--mut)" }} colSpan={5}>Nothing in flight.</td></tr>}
                    </tbody>
                  </table>
                </div>
                {/* completed + exceptions by type */}
                <div>
                  <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: "1px", textTransform: "uppercase", color: "var(--mut)", marginBottom: 6 }}>Completed & exceptions</div>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                    <thead><tr><th style={TH}>Status</th><th style={{ ...TH, textAlign: "right" }}>PRs</th><th style={{ ...TH, textAlign: "right" }}>% of window</th><th style={{ ...TH, textAlign: "right" }}>Value</th></tr></thead>
                    <tbody>
                      <tr onClick={() => openList("Completed journeys — full TAT", completed, "end-to-end days per PR", tatNotes)} style={{ cursor: "pointer" }}
                        onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = "#faf8f2"; }}
                        onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = ""; }}>
                        <td style={TD}><span style={{ background: `${GREEN}1c`, color: GREEN, fontWeight: 800, fontSize: 10.5, borderRadius: 999, padding: "2px 9px" }}>Completed (PO approved)</span></td>
                        <td style={{ ...TD, textAlign: "right", fontWeight: 800 }}>{fN(completed.length)}</td>
                        <td style={{ ...TD, textAlign: "right", fontWeight: 700, color: "var(--mut)" }}>{rows.length ? ((completed.length / rows.length) * 100).toFixed(1) : 0}%</td>
                        <td style={{ ...TD, textAlign: "right", fontWeight: 700 }}>{fMoney(completed.reduce((s, j) => s + j.value, 0))}</td>
                      </tr>
                      {excByType.map(([k, js]) => (
                        <tr key={k} onClick={() => openList(k, [...js])} style={{ cursor: "pointer" }}
                          onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = "#faf8f2"; }}
                          onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = ""; }}>
                          <td style={TD}><span style={{ background: `${RED}1c`, color: RED, fontWeight: 800, fontSize: 10.5, borderRadius: 999, padding: "2px 9px" }}>{k}</span></td>
                          <td style={{ ...TD, textAlign: "right", fontWeight: 800 }}>{fN(js.length)}</td>
                          <td style={{ ...TD, textAlign: "right", fontWeight: 700, color: "var(--mut)" }}>{rows.length ? ((js.length / rows.length) * 100).toFixed(1) : 0}%</td>
                          <td style={{ ...TD, textAlign: "right", fontWeight: 700 }}>{fMoney(js.reduce((s, j) => s + j.value, 0))}</td>
                        </tr>
                      ))}
                      {exceptions.length === 0 && <tr><td style={{ ...TD, color: "var(--mut)" }} colSpan={4}>No returned / cancelled journeys.</td></tr>}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </Zoomable>

          {/* Pending at which level */}
          <Zoomable title="Pending at which approval level">
            <div style={{ ...CARD, marginBottom: 14 }}>
              <h3 style={H3}>Pending at Which Level — exact approval step</h3>
              <div style={CAP}>every in-flight PR placed at the precise step it is waiting on — SAP release · QMS validator chain · NFA level 1-8 · PO — click a bar for the PR list with pending-with and days waiting</div>
              <StuckLevels rows={rows} onPick={(t, js) => openList(t, js)} />
            </div>
          </Zoomable>

          {/* Plant-wise & Department-wise */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(400px, 1fr))", gap: 14, marginBottom: 14 }}>
            {([["Plant / Project wise", plantOf], ["Department wise", (j: Journey) => (j.dept !== "—" ? j.dept : null)]] as [string, (j: Journey) => string | null][]).map(([title, keyOf]) => {
              const m = new Map<string, Journey[]>();
              rows.forEach(j => { const k = keyOf(j); if (k) { if (!m.has(k)) m.set(k, []); m.get(k)!.push(j); } });
              const ents = [...m.entries()].sort((a, b) => b[1].length - a[1].length);
              const mx = Math.max(...ents.map(([, js]) => js.length), 1);
              return (
                <Zoomable key={title} title={title} collapsible>
                  <div style={{ ...CARD, height: "100%", marginBottom: 0 }}>
                    <h3 style={H3}>{title}</h3>
                    <div style={CAP}>{fN(ents.length)} groups · click a row → full drill-down</div>
                    <div style={{ maxHeight: 330, overflowY: "auto" }}>
                      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                        <thead><tr style={{ position: "sticky", top: 0, background: "#faf9f6", zIndex: 1 }}>
                          <th style={TH}>{title.startsWith("Plant") ? "Plant / Project" : "Department"}</th>
                          <th style={{ ...TH, textAlign: "right" }}>PRs</th>
                          <th style={{ ...TH, textAlign: "right" }}>In-flight</th>
                          <th style={{ ...TH, textAlign: "right" }}>Done</th>
                          <th style={{ ...TH, textAlign: "right" }}>Value</th>
                        </tr></thead>
                        <tbody>
                          {ents.map(([k, js]) => (
                            <tr key={k} onClick={() => openList(`${title.startsWith("Plant") ? "Plant" : "Dept"}: ${k}`, js)} style={{ cursor: "pointer" }}
                              onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = "#faf8f2"; }}
                              onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = ""; }}>
                              <td style={{ ...TD, fontWeight: 700, color: "var(--ink)", maxWidth: 200 }}>
                                <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{k}</div>
                                <div style={{ height: 5, background: "#f0ede5", borderRadius: 3, overflow: "hidden", marginTop: 3 }}>
                                  <div style={{ height: "100%", width: `${(js.length / mx) * 100}%`, background: title.startsWith("Plant") ? NAVY : "#0f8a7a", borderRadius: 3 }} />
                                </div>
                              </td>
                              <td style={{ ...TD, textAlign: "right", fontWeight: 800 }}>{fN(js.length)}</td>
                              <td style={{ ...TD, textAlign: "right", fontWeight: 700, color: "var(--mut)" }}>{fN(js.filter(j => !j.done && !j.exception).length)}</td>
                              <td style={{ ...TD, textAlign: "right", fontWeight: 700, color: GREEN }}>{fN(js.filter(j => j.done).length)}</td>
                              <td style={{ ...TD, textAlign: "right", fontWeight: 700 }}>{fMoney(js.reduce((s, j) => s + j.value, 0))}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </Zoomable>
              );
            })}
          </div>

          {/* Funnel */}
          <Zoomable title="Journey funnel" collapsible>
            <div style={CARD}>
              <h3 style={H3}>Journey Flow — step by step, with every PR accounted for</h3>
              <div style={CAP}>each row is one step of the journey · Reached = PRs that finished this step · Waiting here = stuck at it now · Skipped = step doesn't apply to those PRs · click any number → list</div>
              {(() => {
                const DESC: Record<string, string> = {
                  sap_created: "PR raised in SAP",
                  sap_released: "PR approved (released) in SAP",
                  qms_created: "PR replicated / created in QMS",
                  qms_approved: "Approved by QMS (validators, CP, assignee)",
                  nfa_created: "NFA made — vendor selection running",
                  nfa_approved: "NFA approved at all levels",
                  po_created: "Purchase Order created in SAP",
                  po_released: "Purchase Order released — journey complete",
                };
                const SKIP_WHY: Record<string, string> = {
                  sap_created: "QMS-direct PRs have no SAP PR step",
                  sap_released: "QMS-direct PRs have no SAP PR step",
                  qms_created: "direct SAP procurement — PO made without QMS",
                  qms_approved: "direct SAP procurement — PO made without QMS",
                  nfa_created: "these PRs go to PO without an NFA / QMS",
                  nfa_approved: "these PRs go to PO without an NFA / QMS",
                  po_released: "direct PRs complete at PO creation — SAP release not visible from QMS",
                };
                const total = Math.max(rows.length, 1);
                return STAGES.map((s, i) => {
                  const reached = rows.filter(j => j.reached[s.k]);
                  const skipped = rows.filter(j => j.skipStages.includes(s.k));
                  const here = rows.filter(j => !j.done && !j.exception && j.stageIdx === i);
                  const applicableN = Math.max(total - skipped.length, 1);
                  const pct = (reached.length / applicableN) * 100;
                  return (
                    <div key={s.k} style={{ display: "flex", gap: 12, alignItems: "flex-start", padding: "7px 0", borderBottom: i < STAGES.length - 1 ? "1px solid #f0ede5" : "none" }}>
                      <div style={{ width: 26, textAlign: "center", flexShrink: 0 }}>
                        <div style={{ width: 22, height: 22, borderRadius: "50%", background: STAGE_COLS[i], color: "#fff", fontSize: 11, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto" }}>{i + 1}</div>
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                          <span style={{ fontSize: 13, fontWeight: 800, color: "var(--ink)" }}>{s.l}
                            <span style={{ fontWeight: 600, color: "var(--mut)", fontSize: 11.5 }}> — {DESC[s.k]}</span>
                          </span>
                          <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                            <span onClick={() => openList(`Reached: ${s.l}`, reached)}
                              style={{ background: `${STAGE_COLS[i]}18`, color: STAGE_COLS[i], fontWeight: 800, fontSize: 11, borderRadius: 999, padding: "2px 10px", cursor: "pointer", whiteSpace: "nowrap" }}
                              onMouseEnter={e => showTip(e, `<b>${s.l}</b><br/>${fN(reached.length)} PRs finished this step<br/>= ${pct.toFixed(0)}% of the ${fN(applicableN)} PRs this step applies to`)} onMouseLeave={hideTip}>
                              ✓ Reached {fN(reached.length)} ({pct.toFixed(0)}%)
                            </span>
                            {here.length > 0 && (
                              <span onClick={() => openList(`Waiting for: ${s.l}`, here)}
                                style={{ background: `${GOLD}22`, color: "#96691c", fontWeight: 800, fontSize: 11, borderRadius: 999, padding: "2px 10px", cursor: "pointer", whiteSpace: "nowrap" }}
                                onMouseEnter={e => showTip(e, `<b>${fN(here.length)} PRs waiting</b> for ${s.l} right now`)} onMouseLeave={hideTip}>
                                ⏳ Waiting here {fN(here.length)}
                              </span>
                            )}
                            {skipped.length > 0 && (
                              <span onClick={() => openList(`Skipped ${s.l}`, skipped)}
                                style={{ background: "#efece3", color: "var(--mut)", fontWeight: 700, fontSize: 11, borderRadius: 999, padding: "2px 10px", cursor: "pointer", whiteSpace: "nowrap" }}
                                onMouseEnter={e => showTip(e, `<b>${fN(skipped.length)} PRs skip this step</b><br/>${SKIP_WHY[s.k] ?? ""}`)} onMouseLeave={hideTip}>
                                ↷ Skipped {fN(skipped.length)}
                              </span>
                            )}
                          </span>
                        </div>
                        <div style={{ height: 9, background: "#f0ede5", borderRadius: 5, overflow: "hidden", marginTop: 5, display: "flex" }}>
                          <div style={{ height: "100%", width: `${(reached.length / total) * 100}%`, background: STAGE_COLS[i] }} />
                          <div style={{ height: "100%", width: `${(here.length / total) * 100}%`, background: GOLD, opacity: .55 }} />
                          <div style={{ height: "100%", width: `${(skipped.length / total) * 100}%`, background: "#d8d2c4", opacity: .6 }} />
                        </div>
                      </div>
                    </div>
                  );
                });
              })()}
              <div style={{ fontSize: 10.5, color: "var(--mut)", fontWeight: 600, marginTop: 8 }}>
                bar: <span style={{ color: TEAL, fontWeight: 800 }}>■ reached</span> · <span style={{ color: "#96691c", fontWeight: 800 }}>■ waiting here</span> · <span style={{ fontWeight: 800 }}>■ step not applicable</span> — % is out of the PRs the step applies to, so a step some PRs skip (like NFA) no longer looks like a drop
              </div>
            </div>
          </Zoomable>

          {/* Stage TATs + Pending-with */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(380px, 1fr))", gap: 14, marginBottom: 14 }}>
            <Zoomable title="Stage TATs" collapsible>
              <div style={{ ...CARD, height: "100%", marginBottom: 0 }}>
                <h3 style={H3}>Average TAT per Leg</h3>
                <div style={CAP}>days between consecutive milestones · median in grey · computed on journeys with both dates</div>
                {(() => {
                  const mx = Math.max(...legTats.map(t => t.avg ?? 0), 1);
                  return legTats.map(t => (
                    <div key={t.to.k} className="barrow" style={{ padding: "4px 0", cursor: "pointer" }}
                      onClick={() => {
                        const withD = rows.map(j => {
                          const a = j.m[t.from.k], b = j.m[t.to.k];
                          const d = a !== null && b !== null ? days(a, b) : null;
                          return d !== null && d >= 0 ? { j, d } : null;
                        }).filter((x): x is { j: Journey; d: number } => !!x).sort((a, b) => b.d - a.d);
                        setList({
                          title: `TAT: ${t.from.l} → ${t.to.l}`, sub: "slowest first",
                          rows: withD.map(({ j, d }) => ({ j, note: `${d} d` })),
                        });
                      }}
                      onMouseEnter={e => showTip(e, `<b>${t.from.short} → ${t.to.short}</b><br/>avg ${t.avg?.toFixed(1) ?? "—"} d · median ${t.med ?? "—"} d · ${fN(t.n)} journeys<br/>click → list, slowest first`)}
                      onMouseMove={e => showTip(e, `<b>${t.to.short}</b> avg ${t.avg?.toFixed(1) ?? "—"} d`)} onMouseLeave={hideTip}>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 2 }}>
                        <span style={{ color: "var(--ink)", fontWeight: 700 }}>{t.from.short} → {t.to.short}</span>
                        <span style={{ color: "var(--mut)", fontWeight: 700 }}>{t.avg !== null ? `${t.avg.toFixed(1)} d avg` : "—"} <span style={{ color: "#b0a890" }}>· {t.med ?? "—"} med</span></span>
                      </div>
                      <div style={{ height: 9, background: "#f0ede5", borderRadius: 5, overflow: "hidden" }}>
                        <div style={{ height: "100%", width: `${((t.avg ?? 0) / mx) * 100}%`, background: (t.avg ?? 0) > 30 ? RED : (t.avg ?? 0) > 10 ? AMBER : TEAL, borderRadius: 5 }} />
                      </div>
                    </div>
                  ));
                })()}
              </div>
            </Zoomable>
            <Zoomable title="Pending with" collapsible>
              <div style={{ ...CARD, height: "100%", marginBottom: 0 }}>
                <h3 style={H3}>In-flight — Pending With</h3>
                <div style={CAP}>{fN(inFlight.length)} journeys waiting · oldest = earliest last-movement date</div>
                <div style={{ maxHeight: 300, overflowY: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                    <thead><tr style={{ position: "sticky", top: 0, background: "#faf9f6", zIndex: 1 }}>
                      <th style={TH}>Pending with</th><th style={TH}>Stage</th><th style={{ ...TH, textAlign: "right" }}>PRs</th><th style={{ ...TH, textAlign: "right" }}>Oldest</th>
                    </tr></thead>
                    <tbody>
                      {pendingWith.map(([k, e]) => (
                        <tr key={k} onClick={() => openList(`${e.sys} · pending with ${e.who}`, inFlight.filter(j => sysOf(j) === e.sys && (j.pendingWith || "—") === e.who))} style={{ cursor: "pointer" }}
                          onMouseEnter={ev => { (ev.currentTarget as HTMLElement).style.background = "#faf8f2"; }}
                          onMouseLeave={ev => { (ev.currentTarget as HTMLElement).style.background = ""; }}>
                          <td style={{ ...TD, fontWeight: 700, color: "var(--ink)" }}>{e.who}</td>
                          <td style={{ ...TD, color: "var(--mut)" }}>{e.stage}</td>
                          <td style={{ ...TD, textAlign: "right", fontWeight: 800 }}>{fN(e.n)}</td>
                          <td style={{ ...TD, textAlign: "right", color: e.oldest !== null && idleDays(e.oldest) > 30 ? RED : "var(--mut)", fontWeight: 700 }}>
                            {e.oldest !== null ? `${idleDays(e.oldest)} d` : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </Zoomable>
          </div>

          {/* Aging + Trend */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: 14, marginBottom: 14 }}>
            <Zoomable title="In-flight aging" collapsible>
              <div style={{ ...CARD, height: "100%", marginBottom: 0 }}>
                <h3 style={H3}>In-flight Aging</h3>
                <div style={CAP}>days since the journey last moved</div>
                {(() => {
                  const mx = Math.max(...aging.map(a => a.n), 1);
                  return aging.map((a, i) => (
                    <div key={a.l} className="barrow" style={{ padding: "4.5px 0", cursor: "pointer" }}
                      onClick={() => {
                        const [, lo, hi] = AGE_BANDS[i];
                        openList(`In-flight, idle ${a.l}`, inFlight.filter(j => {
                          if (j.pendingSince === null) return false;
                          const d = idleDays(j.pendingSince); return d >= lo && d <= hi;
                        }));
                      }}
                      onMouseEnter={e => showTip(e, `<b>${a.l}</b><br/>${fN(a.n)} journeys<br/>click → list`)} onMouseMove={e => showTip(e, `<b>${a.l}</b> ${fN(a.n)}`)} onMouseLeave={hideTip}>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5, marginBottom: 2 }}>
                        <span style={{ fontWeight: 700, color: "var(--ink)" }}>{a.l}</span>
                        <span style={{ fontWeight: 800, color: "var(--mut)" }}>{fN(a.n)}</span>
                      </div>
                      <div style={{ height: 10, background: "#f0ede5", borderRadius: 5, overflow: "hidden" }}>
                        <div style={{ height: "100%", width: `${(a.n / mx) * 100}%`, background: i >= 4 ? RED : i >= 2 ? AMBER : GREEN, borderRadius: 5 }} />
                      </div>
                    </div>
                  ));
                })()}
              </div>
            </Zoomable>
            <Zoomable title="Monthly trend" collapsible>
              <div style={{ ...CARD, height: "100%", marginBottom: 0 }}>
                <h3 style={H3}>Monthly — PRs Created vs POs Created</h3>
                <div style={CAP}>navy = PRs created · green = POs created</div>
                <TrendChart rows={rows} onPick={monthPick} />
              </div>
            </Zoomable>
          </div>

          {/* Data & join diagnostics — the proof of every connection */}
          <Zoomable title="Data and join diagnostics" collapsible defaultCollapsed>
            <div style={CARD}>
              <h3 style={H3}>Data & Join Diagnostics</h3>
              <div style={CAP}>live counts proving each link · SAP PR ⟷ VendorGlobe joined on Banfn = EPR_No · PR → PO joined on Ebeln = EBELN</div>
              {(() => {
                const sapPrs = new Set((raw.sap_pr as Rec[]).map(r => String(r.Banfn || "")).filter(Boolean));
                const vgPrs = new Set((raw.vg as Rec[]).map(r => String(r.EPR_No || "")).filter(Boolean));
                const both = [...sapPrs].filter(x => vgPrs.has(x)).length;
                const sapWithPoLink = new Set((raw.sap_pr as Rec[]).filter(r => r.Ebeln).map(r => String(r.Banfn))).size;
                const poNos = new Set((raw.sap_po as Rec[]).map(r => String(r.EBELN || "")));
                const linkedFound = new Set((raw.sap_pr as Rec[]).filter(r => r.Ebeln && poNos.has(String(r.Ebeln))).map(r => String(r.Banfn))).size;
                const sapErr = (raw.meta as { sap_error?: string | null }).sap_error;
                const items: [string, string, string][] = [
                  ["SAP PR lines fetched", fN((raw.sap_pr as Rec[]).length), "live SAP PR lines (/sap/zpr2po → SAP_PR2PO, every 5 min) + history from the retired SWDBIDB mirror (SAP_PR)"],
                  ["Distinct SAP PRs", fN(sapPrs.size), "grouped by Banfn — one journey each"],
                  ["VendorGlobe PRs fetched", fN(vgPrs.size), "rows from PRNFATatReportHistory (QMS + NFA legs)"],
                  ["Matched in BOTH systems", fN(both), "Banfn = EPR_No — these journeys carry all legs"],
                  ["SAP-only journeys", fN(sapPrs.size - both), "no QMS record — not yet replicated, or outside VG sync window"],
                  ["VendorGlobe-only journeys", fN(vgPrs.size - both), "created directly in QMS (Is_Sap_Pr = 0) or SAP twin missing"],
                  ["SAP PRs with a PO link", fN(sapWithPoLink), "PR lines carrying Ebeln (follow-on PO number)"],
                  ["PO headers fetched", fN((raw.sap_po as Rec[]).length), "PR2PO.dbo.SAP_PO rows aggregated by EBELN"],
                  ["PRs whose PO was found", fN(linkedFound), "Ebeln resolved in SAP_PO — these reach the PO stage"],
                ];
                return (
                  <>
                    {sapErr && <div style={{ background: "#fdecea", border: `1px solid ${RED}`, color: RED, fontWeight: 700, fontSize: 12.5, borderRadius: 8, padding: "8px 12px", marginBottom: 10 }}>SAP mirror query failed: {String(sapErr)}</div>}
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 8 }}>
                      {items.map(([k, v, sub]) => (
                        <div key={k} style={{ background: "#faf9f6", border: "1px solid #eee9dd", borderRadius: 10, padding: "8px 12px" }}>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                            <span style={{ fontSize: 11.5, fontWeight: 700, color: "var(--ink)" }}>{k}</span>
                            <span style={{ fontFamily: "Georgia,serif", fontSize: 17, fontWeight: 700, color: "var(--ink)" }}>{v}</span>
                          </div>
                          <div style={{ fontSize: 10.5, color: "var(--mut)", marginTop: 2 }}>{sub}</div>
                        </div>
                      ))}
                    </div>
                  </>
                );
              })()}
            </div>
          </Zoomable>

          {/* Records */}
          <Zoomable title="Journey records" collapsible>
            <div style={CARD}>
              <h3 style={H3}>Journey Records</h3>
              <div style={CAP}>{fN(rows.length)} journeys{stageF >= 0 ? ` · filtered: sitting at ${STAGES[stageF].l}` : ""} · click a row → full timeline</div>
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12, minWidth: 980 }}>
                  <thead><tr style={{ position: "sticky", top: 0, background: "#faf9f6", zIndex: 1 }}>
                    {["PR no.", "Created", "Description", "Project / Plant", "Stage", "Pending with", "QMS assignee", "Idle", "PO no.", "Value"].map(h => (
                      <th key={h} style={{ ...TH, textAlign: ["Idle", "Value"].includes(h) ? "right" : "left" }}>{h}</th>
                    ))}
                  </tr></thead>
                  <tbody>
                    {pageRows.map(j => {
                      const idle = !j.done && !j.exception && j.pendingSince !== null ? idleDays(j.pendingSince) : null;
                      const stageLbl = (j.exception && !j.done ? j.exception : null) ?? (j.done ? "Completed" : STAGES[Math.min(j.stageIdx, 7)].pend);
                      const stageCol = j.exception && !j.done ? RED : j.done ? GREEN : STAGE_COLS[Math.min(j.stageIdx, 7)];
                      return (
                        <tr key={j.id} onClick={() => setDrawer(j)} style={{ cursor: "pointer" }}
                          onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = "#faf8f2"; }}
                          onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = ""; }}>
                          <td style={{ ...TD, fontWeight: 800, color: "var(--ink)" }}>{j.id}</td>
                          <td style={{ ...TD, color: "var(--mut)" }}>{fD(j.m.sap_created ?? j.m.qms_created)}</td>
                          <td style={{ ...TD, maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis" }}>{j.desc}</td>
                          <td style={{ ...TD, maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis" }}>{j.project !== "—" ? j.project : j.plant}</td>
                          <td style={TD}><span style={{ background: `${stageCol}1c`, color: stageCol, fontWeight: 800, fontSize: 10.5, borderRadius: 999, padding: "2px 9px" }}>{stageLbl}</span></td>
                          <td style={{ ...TD, maxWidth: 150, overflow: "hidden", textOverflow: "ellipsis" }}>{j.done || j.exception ? "—" : j.pendingWith}</td>
                          <td style={{ ...TD, maxWidth: 140, overflow: "hidden", textOverflow: "ellipsis" }}>{(j.vg?.assignee_name && j.vg.assignee_name !== "NA" ? j.vg.assignee_name : "—")}</td>
                          <td style={{ ...TD, textAlign: "right", color: idle !== null && idle > 30 ? RED : "var(--mut)", fontWeight: idle !== null && idle > 30 ? 800 : 600 }}>{idle !== null ? `${idle} d` : "—"}</td>
                          <td style={{ ...TD, color: "var(--mut)" }}>{j.po?.EBELN ?? "—"}</td>
                          <td style={{ ...TD, textAlign: "right", fontWeight: 700 }}>{j.value ? fMoney(j.value) : "—"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 12, fontSize: 12 }}>
                <span style={{ color: "var(--mut)" }}>Page {page} of {fN(pages)}</span>
                <div style={{ display: "flex", gap: 6 }}>
                  <button disabled={page <= 1} onClick={() => setPage(p => p - 1)} style={{ padding: "5px 14px", borderRadius: 8, border: "1px solid #d8d2c4", background: "#fff", cursor: page > 1 ? "pointer" : "default", opacity: page > 1 ? 1 : 0.5, fontFamily: "inherit", fontWeight: 700 }}>‹ Prev</button>
                  <button disabled={page >= pages} onClick={() => setPage(p => p + 1)} style={{ padding: "5px 14px", borderRadius: 8, border: "1px solid #d8d2c4", background: "#fff", cursor: page < pages ? "pointer" : "default", opacity: page < pages ? 1 : 0.5, fontFamily: "inherit", fontWeight: 700 }}>Next ›</button>
                </div>
              </div>
            </div>
          </Zoomable>

          {/* PR ⟷ QMS ⟷ NFA ⟷ PO cross-reference tracker — last card */}
          <Zoomable title="PR reference tracker" collapsible>
            <RefTracker rows={rows} onPick={j => setDrawer(j)} />
          </Zoomable>
        </>)}
      </div>
      <ListDrawer sel={list} onPick={j => setDrawer(j)} onClose={() => setList(null)} refine={s => setList(s)} />
      <JourneyDrawer j={drawer} onClose={() => setDrawer(null)} />
    </div>
  );
}
