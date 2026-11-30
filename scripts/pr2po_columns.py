"""Columns of the SAP PR -> PO service (/sap/zpr2po, class ZCL_PR2PO_JSON_HANDLER).

COLUMNS = [(SAP JSON field, friendly Excel heading, kind, original SAP field, meaning)]
kind: t text, n number, i whole number, d date (YYYY-MM-DD, '0000-00-00' = blank)

Used by build_pr2po_excel.py (JSON -> Excel with friendly headings) and pr2po_from_sap.py
(API rows / that Excel -> src/data/pr2poSap.json), so both always agree on names.
"""

COLUMNS = [
    # journey
    ("STAGE_NO", "Stage No", "i", "Calculated", "1 PR approval, 2 PO creation, 3 PO approval, 4 delivery, 5 invoice, 6 completed, 90-95 exceptions"),
    ("STAGE", "Current Stage", "t", "Calculated", "Stage name"),
    ("PENDING_WITH", "Pending With", "t", "T16FD-FRGCT / T024-EKNAM / LFA1-NAME1 / ADRP-NAME_TEXT", "Approver, purchasing group, vendor, Accounts, or creator if rejected"),
    ("PENDING_SINCE", "Pending Since", "d", "CDHDR-UDATE / EBAN-ERDAT / EKKO-BEDAT / EKBE-BUDAT", "Date it reached the current stage"),
    ("DAYS_PENDING", "Days Pending", "i", "Calculated", "Today minus Pending Since (stages 1-5)"),
    ("IS_DELETED", "Deleted", "t", "EBAN-LOEKZ / EKPO-LOEKZ", "X = PR line, PO line or whole PO deleted"),
    ("PO_CANCELLED", "PO Cancelled", "t", "All EKPO-LOEKZ of the PO", "X = every line of the PO deleted"),
    # PR
    ("BANFN", "PR Number", "t", "EBAN-BANFN", "Purchase requisition number"),
    ("BNFPO", "PR Item", "t", "EBAN-BNFPO", "PR line item"),
    ("PR_TYPE", "PR Type", "t", "EBAN-BSART", "PR document type"),
    ("PR_DATE", "PR Date", "d", "EBAN-BADAT", "Requisition date"),
    ("PR_CREATED_ON", "PR Created On", "d", "EBAN-ERDAT", "Created on"),
    ("PR_CREATED_BY", "PR Created By", "t", "EBAN-ERNAM -> ADRP-NAME_TEXT", "Creator's full name"),
    ("AFNAM", "Requisitioner", "t", "EBAN-AFNAM", "Requisitioner"),
    ("WERKS", "Plant", "t", "EBAN-WERKS / EKPO-WERKS", "Plant"),
    ("PLANT_DESC", "Plant Name", "t", "T001W-NAME1", "Plant name"),
    ("EKGRP", "Purchasing Group", "t", "EBAN-EKGRP / EKKO-EKGRP", "Purchasing group"),
    ("EKNAM", "Purchasing Group Name", "t", "T024-EKNAM", "Purchasing group name"),
    ("KNTTP", "Account Assignment", "t", "EBAN-KNTTP", "P / Q = project, K / A / others = non-project"),
    ("MATNR", "Material", "t", "EBAN-MATNR", "Material number"),
    ("TXZ01", "Item Description", "t", "EBAN-TXZ01", "Short text"),
    ("PR_QTY", "PR Quantity", "n", "EBAN-MENGE", "PR quantity"),
    ("MEINS", "Unit", "t", "EBAN-MEINS", "Unit of measure"),
    ("PR_PRICE", "PR Price", "n", "EBAN-PREIS", "Valuation price"),
    ("PR_VALUE", "PR Value", "n", "EBAN-PREIS x MENGE / PEINH", "PR line value"),
    ("BEDNR", "Tracking No", "t", "EBAN-BEDNR", "Requirement tracking number"),
    ("PR_LOEKZ", "PR Line Deleted", "t", "EBAN-LOEKZ", "PR line deletion indicator"),
    ("EBAKZ", "PR Closed", "t", "EBAN-EBAKZ", "PR closed"),
    ("BANPR", "PR Status Code", "t", "EBAN-BANPR", "03 in release, 05 released, 08 rejected"),
    ("PR_STATUS", "PR Status", "t", "Calculated", "Pending / Released / Rejected"),
    ("PR_FRGGR", "PR Release Group", "t", "EBAN-FRGGR", "Release group"),
    ("PR_FRGST", "PR Release Strategy", "t", "EBAN-FRGST", "Release strategy"),
    ("PR_FRGZU", "PR Release State", "t", "EBAN-FRGZU", "X per level released"),
    ("PR_LEVELS", "PR Approval Levels", "i", "T16FS-FRGC1..8", "Total PR approval levels"),
    ("PR_LEVELS_DONE", "PR Levels Approved", "i", "EBAN-FRGZU", "PR levels released"),
    ("PR_PENDING_WITH", "PR Pending With", "t", "T16FD-FRGCT", "Next PR approver"),
    ("PR_REL_DATE", "PR Approved On", "d", "CDHDR-UDATE (BANF / EBAN / FRGZU)", "Final PR release date"),
    ("PR_REJ_DATE", "PR Rejected On", "d", "CDHDR-UDATE (BANF / EBAN / BANPR = 08)", "PR rejection date"),
    ("PR_REJECTION", "PR Rejection Reason", "t", "READ_TEXT B02 / EBANH", "Rejection reason (first line)"),
    *[(f"PR_APPR{i}", f"PR Approver L{i}", "t", "T16FD-FRGCT + CDHDR-UDATE", f"PR approval level {i}: name | date | status")
      for i in range(1, 9)],
    # PO
    ("EBELN", "PO Number", "t", "EKPO-EBELN", "Purchase order number"),
    ("EBELP", "PO Item", "t", "EKPO-EBELP", "PO line item"),
    ("PO_TYPE", "PO Type", "t", "EKKO-BSART", "PO document type"),
    ("PO_DATE", "PO Date", "d", "EKKO-BEDAT", "PO date"),
    ("PO_CREATED_BY", "PO Created By", "t", "EKKO-ERNAM -> ADRP-NAME_TEXT", "PO creator's name"),
    ("LIFNR", "Vendor Code", "t", "EKKO-LIFNR", "Vendor code"),
    ("VENDOR", "Vendor Name", "t", "LFA1-NAME1", "Vendor name"),
    ("PO_LOEKZ", "PO Line Deleted", "t", "EKPO-LOEKZ", "PO line deletion indicator"),
    ("ELIKZ", "Delivery Completed", "t", "EKPO-ELIKZ", "Delivery completed indicator"),
    ("PO_QTY", "PO Quantity", "n", "EKPO-MENGE", "PO quantity"),
    ("PO_PRICE", "PO Price", "n", "EKPO-NETPR", "Net price"),
    ("PO_VALUE", "PO Line Value", "n", "EKPO-NETWR", "PO line net value"),
    ("PO_TOTAL_VALUE", "PO Total Value", "n", "Sum of EKPO-NETWR (not deleted)", "Whole PO value"),
    ("WAERS", "Currency", "t", "EKKO-WAERS", "Currency"),
    ("PROCSTAT", "PO Status Code", "t", "EKKO-PROCSTAT", "03 in release, 05 released, 08 rejected"),
    ("PO_STATUS", "PO Status", "t", "Calculated", "Pending / Released / Rejected"),
    ("PO_FRGGR", "PO Release Group", "t", "EKKO-FRGGR", "Release group"),
    ("PO_FRGSX", "PO Release Strategy", "t", "EKKO-FRGSX", "Release strategy"),
    ("PO_FRGZU", "PO Release State", "t", "EKKO-FRGZU", "X per level released"),
    ("PO_LEVELS", "PO Approval Levels", "i", "T16FS-FRGC1..8", "Total PO approval levels"),
    ("PO_LEVELS_DONE", "PO Levels Approved", "i", "EKKO-FRGZU", "PO levels released"),
    ("PO_PENDING_WITH", "PO Pending With", "t", "T16FD-FRGCT", "Next PO approver"),
    ("PO_REL_DATE", "PO Approved On", "d", "CDHDR-UDATE (EINKBELEG / EKKO / FRGZU)", "Final PO release date"),
    ("PO_REJ_DATE", "PO Rejected On", "d", "CDHDR-UDATE (EINKBELEG / EKKO / PROCSTAT = 08)", "PO rejection date"),
    ("PO_REJECTION", "PO Rejection Reason", "t", "READ_TEXT F21 / EKKO", "Rejection reason (first line)"),
    *[(f"PO_APPR{i}", f"PO Approver L{i}", "t", "T16FD-FRGCT + CDHDR-UDATE", f"PO approval level {i}: name | date | status")
      for i in range(1, 9)],
    ("QMS_PR_NO", "QMS PR No", "t", "EKKO-ZZQMS_PR_NO", "QMS PR number"),
    ("ENFA_NO", "e-NFA No", "t", "EKKO-ZZENFA_NO", "e-NFA number"),
    # after the PO
    ("GR_QTY", "GR Quantity", "n", "EKBE-MENGE (VGABE 1)", "Goods receipt quantity"),
    ("GR_VALUE", "GR Value", "n", "EKBE-DMBTR (VGABE 1)", "Goods receipt value"),
    ("GR_LAST_DATE", "Last GR Date", "d", "EKBE-BUDAT (VGABE 1)", "Last goods receipt date"),
    ("IR_QTY", "Invoice Quantity", "n", "EKBE-MENGE (VGABE 2)", "Invoiced quantity"),
    ("IR_VALUE", "Invoice Value", "n", "EKBE-DMBTR (VGABE 2)", "Invoiced value"),
    ("IR_LAST_DATE", "Last Invoice Date", "d", "EKBE-BUDAT (VGABE 2)", "Last invoice date"),
    # links
    ("PRS_IN_PO", "PRs in this PO", "i", "Distinct EKPO-BANFN per PO", "How many PRs are in this PO"),
    ("PR_LIST_IN_PO", "PR Numbers in this PO", "t", "Calculated", "Those PR numbers"),
    ("POS_FOR_PR", "POs for this PR", "i", "Distinct EKPO-EBELN per PR", "How many POs this PR went into"),
    ("PO_LIST_FOR_PR", "PO Numbers for this PR", "t", "Calculated", "Those PO numbers"),
]

FIELDS = [c[0] for c in COLUMNS]
BY_FIELD = {c[0]: c for c in COLUMNS}
BY_HEADING = {c[1].lower(): c[0] for c in COLUMNS}

STAGES = {
    1: "PR Release Pending", 2: "PO Creation Pending", 3: "PO Release Pending", 4: "Delivery Pending",
    5: "Invoice Pending", 6: "Completed", 90: "PR Deleted", 91: "PR Rejected", 92: "PR Closed",
    93: "PO Line Deleted", 94: "PO Cancelled", 95: "PO Rejected",
}


def blank_date(v):
    s = str(v or "").strip()
    return "" if not s or s.startswith("0000") else s[:10]


def norm_row(r):
    """One service row (any key case, any value type) -> {FIELD: clean value}."""
    up = {str(k).upper(): v for k, v in r.items()}
    out = {}
    for f, _, kind, _, _ in COLUMNS:
        v = up.get(f)
        if kind == "d":
            if hasattr(v, "strftime"):
                v = v.strftime("%Y-%m-%d")
            out[f] = blank_date(v)
        elif kind in "ni":
            try:
                x = float(str(v).replace(",", "").strip() or 0) if v is not None else 0.0
            except ValueError:
                x = 0.0
            out[f] = int(round(x)) if kind == "i" else x
        else:
            out[f] = "" if v is None else str(v).strip()
    return out


def dedupe(rows):
    """Monthly SAP windows can return the same PR line + PO line twice (an old PR pulled in by a
    new PO); keep one row per (PR, PR item, PO, PO item)."""
    seen, out = set(), []
    for r in rows:
        k = (r["BANFN"], r["BNFPO"], r["EBELN"], r["EBELP"])
        if k in seen:
            continue
        seen.add(k)
        out.append(r)
    return out
