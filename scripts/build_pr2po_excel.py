"""SAP PR -> PO service output (JSON saved from /sap/zpr2po) -> Excel with friendly column names.

    python scripts/build_pr2po_excel.py zpr2po.json "PR to PO - SAP.xlsx"

Sheets: Read Me · Action List (open items, oldest first) · By Pending With · By Stage ·
All Lines (every column, friendly headings) · Column Guide.
The All Lines sheet is also what pr2po_from_sap.py --excel reads back for the dashboard.
"""
import datetime
import json
import os
import sys

from openpyxl import Workbook
from openpyxl.formatting.rule import CellIsRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pr2po_columns import BY_FIELD, COLUMNS, STAGES, dedupe, norm_row  # noqa: E402

F = "Arial"
NAVY = "1F3A5F"
HEAD = Font(name=F, bold=True, color="FFFFFF", size=10)
HFILL = PatternFill("solid", fgColor=NAVY)
BODY = Font(name=F, size=10)
BOLD = Font(name=F, size=10, bold=True)
THIN = Side(style="thin", color="D9D9D9")
BOX = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
RED = PatternFill("solid", fgColor="F8CBAD")
AMBER = PatternFill("solid", fgColor="FFE699")
GREEN = PatternFill("solid", fgColor="E2EFDA")
DATE_FMT = "dd-mmm-yy"
MONEY = '#,##0;(#,##0);"-"'
QTY = '#,##0.###;(#,##0.###);"-"'


def val(r, f):
    kind = BY_FIELD[f][2]
    v = r[f]
    if kind == "d":
        return datetime.datetime.strptime(v, "%Y-%m-%d") if v else None
    if kind in "ni":
        return v
    return v or None


def header(ws, heads, widths=None):
    ws.append(heads)
    for i, h in enumerate(heads, 1):
        c = ws.cell(row=1, column=i)
        c.font, c.fill, c.border = HEAD, HFILL, BOX
        c.alignment = Alignment(wrap_text=True, vertical="center")
        ws.column_dimensions[get_column_letter(i)].width = (widths or {}).get(h, max(11, min(34, len(h) + 4)))
    ws.row_dimensions[1].height = 30
    ws.freeze_panes = "A2"


def style_body(ws, kinds, first=2):
    for row in ws.iter_rows(min_row=first, max_row=ws.max_row):
        for c, k in zip(row, kinds):
            c.font, c.border = BODY, BOX
            if k == "d":
                c.number_format = DATE_FMT
            elif k == "n":
                c.number_format = MONEY
            elif k == "q":
                c.number_format = QTY
            elif k == "i":
                c.number_format = "0"


def main(src, out):
    d = json.load(open(src, encoding="utf-8-sig"))
    rows = dedupe([norm_row(r) for r in d.get("ROWS") or d.get("rows") or []])
    as_on = str(d.get("AS_ON") or d.get("asOn") or "")
    try:
        as_on_t = datetime.datetime.strptime(as_on[:14], "%Y%m%d%H%M%S")
    except ValueError:
        as_on_t = datetime.datetime.now()
    rows.sort(key=lambda r: (r["BANFN"] == "", r["BANFN"], r["BNFPO"], r["EBELN"], r["EBELP"]))
    n = len(rows)
    wb = Workbook()

    # ---------- All Lines (built first so the summaries can point at it) ----------
    al = wb.active
    al.title = "All Lines"
    heads = [c[1] for c in COLUMNS] + ["Open (1 = stage 1-5)", "Line Value", "First Line of PR in Stage", "First Line of PR for Pending With"]
    header(al, heads)
    seen_stage, seen_pw = set(), set()
    col = {c[0]: i + 1 for i, c in enumerate(COLUMNS)}
    L = {f: get_column_letter(i) for f, i in col.items()}
    nc = len(COLUMNS)
    c_open, c_val, c_fst, c_fpw = (get_column_letter(nc + k) for k in (1, 2, 3, 4))
    for i, r in enumerate(rows, 2):
        k1 = (r["BANFN"] or r["EBELN"], r["STAGE_NO"])
        k2 = (r["BANFN"] or r["EBELN"], r["PENDING_WITH"], r["STAGE_NO"])
        f1 = 0 if k1 in seen_stage else 1
        f2 = 0 if (k2 in seen_pw or not (1 <= r["STAGE_NO"] <= 5)) else 1
        seen_stage.add(k1)
        seen_pw.add(k2)
        al.append([val(r, c[0]) for c in COLUMNS] + [
            f"=IF(AND({L['STAGE_NO']}{i}>=1,{L['STAGE_NO']}{i}<=5),1,0)",
            f"=IF({L['PO_VALUE']}{i}<>0,{L['PO_VALUE']}{i},{L['PR_VALUE']}{i})",
            f1, f2])
    kinds = [("q" if c[0] in ("PR_QTY", "PO_QTY", "GR_QTY", "IR_QTY") else c[2]) for c in COLUMNS] + ["i", "n", "i", "i"]
    style_body(al, kinds)
    al.auto_filter.ref = f"A1:{c_fpw}{n + 1}"
    al.freeze_panes = "J2"
    last = n + 1
    rng = lambda f: f"'All Lines'!${L[f]}$2:${L[f]}${last}"  # noqa: E731
    R_OPEN, R_VAL = f"'All Lines'!${c_open}$2:${c_open}${last}", f"'All Lines'!${c_val}$2:${c_val}${last}"
    R_FST, R_FPW = f"'All Lines'!${c_fst}$2:${c_fst}${last}", f"'All Lines'!${c_fpw}$2:${c_fpw}${last}"

    # ---------- Read Me ----------
    rm = wb.create_sheet("Read Me", 0)
    rm.column_dimensions["A"].width = 30
    rm.column_dimensions["B"].width = 95
    info = [
        ("PR to PO - SAP live data", None),
        ("Source", "SAP Production service /sap/zpr2po (class ZCL_PR2PO_JSON_HANDLER), read-only"),
        ("Data as on", as_on_t.strftime("%d %b %Y, %I:%M %p")),
        ("Lines in this file", f"=COUNTA('All Lines'!A2:A{last})"),
        ("Open lines (stages 1-5)", f"=SUM({R_OPEN})"),
        ("One row is", "one PR line together with one PO line. A PR line with no PO yet is 1 row; a PO line without a PR is 1 row with blank PR columns."),
        ("Action List", "Open items only, oldest first. Red = more than 7 days pending, amber = 4 to 7 days."),
        ("By Pending With", "Who holds the open items: lines, PRs, value and the oldest one."),
        ("By Stage", "How many lines and PRs sit at each stage, with their value and age."),
        ("All Lines", "Every row and every column from SAP, with friendly headings. Filter it like any Excel table."),
        ("Column Guide", "What each heading means and which SAP table-field it comes from."),
        ("Value used", "Line Value = PO line value when a PO exists, otherwise the PR line value."),
    ]
    for i, (a, b) in enumerate(info, 1):
        rm.cell(row=i, column=1, value=a).font = Font(name=F, bold=True, size=16 if i == 1 else 10, color=NAVY if i == 1 else "000000")
        if b is not None:
            c = rm.cell(row=i, column=2, value=b)
            c.font = BODY
            c.alignment = Alignment(wrap_text=True, vertical="top")
    rm.cell(row=len(info) + 2, column=1, value="Stages").font = BOLD
    for j, (k, s) in enumerate(STAGES.items(), len(info) + 3):
        rm.cell(row=j, column=1, value=k).font = BODY
        rm.cell(row=j, column=2, value=s).font = BODY

    # ---------- Action List ----------
    ac = wb.create_sheet("Action List", 1)
    act_cols = ["DAYS_PENDING", "STAGE", "PENDING_WITH", "PENDING_SINCE", "BANFN", "BNFPO", "TXZ01", "PLANT_DESC",
                "EKNAM", "PR_CREATED_BY", "PR_DATE", "EBELN", "PO_DATE", "VENDOR"]
    header(ac, [BY_FIELD[f][1] for f in act_cols] + ["Value"], {"Item Description": 40, "Pending With": 26, "Vendor Name": 30})
    open_rows = sorted([r for r in rows if 1 <= r["STAGE_NO"] <= 5], key=lambda r: (-r["DAYS_PENDING"], r["STAGE_NO"], r["BANFN"]))
    for r in open_rows:
        ac.append([val(r, f) for f in act_cols] + [r["PO_VALUE"] or r["PR_VALUE"]])
    style_body(ac, [BY_FIELD[f][2] for f in act_cols] + ["n"])
    if open_rows:
        rg = f"A2:A{len(open_rows) + 1}"
        ac.conditional_formatting.add(rg, CellIsRule(operator="greaterThan", formula=["7"], fill=RED))
        ac.conditional_formatting.add(rg, CellIsRule(operator="between", formula=["4", "7"], fill=AMBER))
        ac.conditional_formatting.add(rg, CellIsRule(operator="lessThan", formula=["4"], fill=GREEN))
        ac.auto_filter.ref = f"A1:O{len(open_rows) + 1}"

    # ---------- By Pending With ----------
    pw = wb.create_sheet("By Pending With", 2)
    header(pw, ["Pending With", "Stage", "Open Lines", "Open PRs / POs", "Value", "Oldest (days)", "Average (days)"],
           {"Pending With": 34, "Stage": 22})
    pairs = {}
    for r in open_rows:
        pairs.setdefault((r["PENDING_WITH"] or "(blank)", r["STAGE"], r["STAGE_NO"]), 0)
        pairs[(r["PENDING_WITH"] or "(blank)", r["STAGE"], r["STAGE_NO"])] += 1
    order = sorted(pairs, key=lambda k: (-pairs[k], k[0]))
    for i, (p, s, _) in enumerate(order, 2):
        crit = f'{rng("PENDING_WITH")},IF($A{i}="(blank)","",$A{i}),{rng("STAGE")},$B{i}'
        pw.append([p, s,
                   f"=COUNTIFS({crit},{R_OPEN},1)",
                   f"=SUMIFS({R_FPW},{crit})",
                   f"=SUMIFS({R_VAL},{crit},{R_OPEN},1)",
                   f"=_xlfn.MAXIFS({rng('DAYS_PENDING')},{crit},{R_OPEN},1)",
                   f"=IFERROR(AVERAGEIFS({rng('DAYS_PENDING')},{crit},{R_OPEN},1),0)"])
    t = len(order) + 2
    pw.append(["Total", None, f"=SUM(C2:C{t - 1})", f"=SUM(D2:D{t - 1})", f"=SUM(E2:E{t - 1})", f"=MAX(F2:F{t - 1})", None])
    style_body(pw, ["t", "t", "i", "i", "n", "i", "i"])
    for c in pw[t]:
        c.font = BOLD
    for row in pw.iter_rows(min_row=2, max_row=t, min_col=7, max_col=7):
        for c in row:
            c.number_format = "0.0"
    if order:
        pw.conditional_formatting.add(f"F2:F{t - 1}", CellIsRule(operator="greaterThan", formula=["7"], fill=RED))
        pw.conditional_formatting.add(f"F2:F{t - 1}", CellIsRule(operator="between", formula=["4", "7"], fill=AMBER))

    # ---------- By Stage ----------
    st = wb.create_sheet("By Stage", 3)
    header(st, ["Stage No", "Stage", "Lines", "PRs / POs", "Value", "Average Days Pending", "Oldest (days)"], {"Stage": 24})
    for i, (k, s) in enumerate(STAGES.items(), 2):
        st.append([k, s,
                   f"=COUNTIFS({rng('STAGE_NO')},A{i})",
                   f"=SUMIFS({R_FST},{rng('STAGE_NO')},A{i})",
                   f"=SUMIFS({R_VAL},{rng('STAGE_NO')},A{i})",
                   f"=IF(AND(A{i}>=1,A{i}<=5),IFERROR(AVERAGEIFS({rng('DAYS_PENDING')},{rng('STAGE_NO')},A{i}),0),\"-\")",
                   f"=IF(AND(A{i}>=1,A{i}<=5),_xlfn.MAXIFS({rng('DAYS_PENDING')},{rng('STAGE_NO')},A{i}),\"-\")"])
    t = len(STAGES) + 2
    st.append([None, "Total", f"=SUM(C2:C{t - 1})", f"=SUM(D2:D{t - 1})", f"=SUM(E2:E{t - 1})", None, None])
    style_body(st, ["i", "t", "i", "i", "n", "i", "i"])
    for row in st.iter_rows(min_row=2, max_row=t, min_col=6, max_col=6):
        for c in row:
            c.number_format = "0.0"
    for c in st[t]:
        c.font = BOLD

    # ---------- Column Guide ----------
    cg = wb.create_sheet("Column Guide")
    header(cg, ["Column (Excel heading)", "SAP service field", "Original SAP table-field", "Meaning"],
           {"Column (Excel heading)": 28, "SAP service field": 20, "Original SAP table-field": 44, "Meaning": 70})
    for f, h, _, src_f, m in COLUMNS:
        cg.append([h, f, src_f, m])
    for h, m in (("Open (1 = stage 1-5)", "1 when the row is still pending (stages 1 to 5)"),
                 ("Line Value", "PO line value when a PO exists, otherwise the PR line value"),
                 ("First Line of PR in Stage", "1 on the first row of each PR (or PO without PR) per stage - used to count PRs"),
                 ("First Line of PR for Pending With", "1 on the first open row of each PR per person and stage - used to count PRs")):
        cg.append([h, "", "Calculated in this file", m])
    style_body(cg, ["t", "t", "t", "t"])

    wb.save(out)
    print(f"{out}: {n} lines, {len(open_rows)} open")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
