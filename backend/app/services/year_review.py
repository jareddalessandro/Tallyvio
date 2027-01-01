"""The year in review as a PDF."""

import re
from datetime import date
from decimal import Decimal

from app.months import parse_month
from app.schemas import YearReview
from app.services.documents import PdfKit, money
from app.services.revenue_shares import long_date

ZERO = Decimal(0)


def file_name(review: YearReview, household: str) -> str:
    safe = re.sub(r"[^A-Za-z0-9 ._,&()'-]+", "", household).strip() or "Household"
    period = review.year if review.is_complete else f"{review.year} YTD"
    return f"{safe} {period} year in review.pdf"


def _rate(rate: Decimal | None) -> str:
    return "n/a" if rate is None else f"{rate * 100:.1f}%"


def render_pdf(review: YearReview, household: str, generated: date) -> bytes:
    from reportlab.platypus import KeepTogether, Paragraph, Spacer

    k = PdfKit()
    width = k.width
    period = (
        f"January 1 through December 31, {review.year}" if review.is_complete
        else f"Year to date, January 1 through {long_date(review.through)}"
    )
    story = [
        k.p(household, k.title),
        k.p(f"{review.year} year in review", k.subtitle),
        k.p(period, k.subtitle),
        Spacer(1, 4),
        k.p(f"Prepared {long_date(generated)} from the household's records in Tallyvio.", k.small),
    ]

    def month_name(value: str, with_year: bool = False) -> str:
        return parse_month(value).strftime("%B %Y" if with_year else "%B")

    def section(title: str, table, notes: list[str]):
        block = [Paragraph(title, k.heading), table]
        if notes:
            block += [Spacer(1, 4)] + [k.p(n, k.small) for n in notes]
        story.append(KeepTogether(block))

    # Income and expenses
    t = review.totals
    rows = [["Month", "Income", "Expenses", "Net"]] + [
        [month_name(m.month)] + ([money(m.income), money(m.expenses), money(m.net)] if m.recorded else ["–"] * 3)
        for m in review.months
    ]
    rows.append(["Total", money(t.income), money(t.expenses), money(t.net)])
    grand = [len(rows) - 1]
    if review.previous:
        p = review.previous
        rows.append([str(review.year - 1), money(p.income), money(p.expenses), money(p.net)])
    notes = [f"Savings rate: {_rate(t.savings_rate)} (net as a share of income)"
             + (f", compared with {_rate(review.previous.savings_rate)} in {review.year - 1}." if review.previous else ".")]
    if any(not m.recorded for m in review.months):
        notes.append("Months marked – have nothing recorded and aren't part of the totals.")
    section("Income and expenses", k.table(rows, [width * 0.28] + [width * 0.24] * 3, grand=grand), notes)

    # Net worth
    nw = review.net_worth
    if nw:
        one_month = nw.start_month == nw.end_month  # nothing to compare yet

        def line(name: str, start: Decimal, end: Decimal) -> list[str]:
            # A percentage only means something from a positive start.
            change = f"{(end - start) / start * 100:+.1f}%" if start > 0 else "–"
            return [name, money(start), money(end), money(end - start), change]

        rows = [["", month_name(nw.start_month, True), month_name(nw.end_month, True), "Change", "% change"]]
        rows += [line(g.name, g.start, g.end) for g in nw.groups] + [line("Net worth", nw.start, nw.end)]
        widths = [width * 0.24] + [width * 0.21] * 3 + [width * 0.13]
        notes = ["Net worth is assets minus liabilities, from month-end balances."]
        if one_month:
            rows, widths = [[r[0], r[2]] for r in rows], [width * 0.7, width * 0.3]
        else:
            notes[0] += " Changes include both money added and investment growth."
        if nw.new_accounts:
            notes.append(f"Accounts with no balance in {month_name(nw.start_month, True)} count in full as a change: "
                         f"{', '.join(nw.new_accounts)}.")
        if nw.missing_accounts:
            notes.append(f"Balances for {month_name(nw.latest_month, True)} are still missing for "
                         f"{', '.join(nw.missing_accounts)}.")
        section("Net worth", k.table(rows, widths, grand=[len(rows) - 1]), notes)

    # Account balances at the end of the year
    end = review.year_end
    if end:
        month = month_name(end.month, True)
        rows, sections, indent, totals = [["Account", "Balance"]], [], [], []
        for g in end.groups:
            if g.name == "Liabilities" and len(end.groups) > 2:
                totals.append(len(rows))
                rows.append(["Total assets", money(end.assets)])
            sections.append(len(rows))
            rows.append([g.name, ""])
            for a in g.accounts:
                indent.append(len(rows))
                rows.append([k.p(a.name), "Not entered" if a.balance is None else money(a.balance)])
            totals.append(len(rows))
            rows.append([f"Total {g.name.lower()}", money(g.total)])
        if len(end.groups) > 1 and end.groups[-1].name != "Liabilities":
            totals.append(len(rows))
            rows.append(["Total assets", money(end.assets)])
        rows.append(["Net worth", money(end.net_worth)])
        notes = [f"The balances recorded for {month}. Liabilities are amounts owed."]
        if any(a.balance is None for g in end.groups for a in g.accounts):
            notes.append(f"Accounts marked \"Not entered\" have no balance for {month} and aren't part of the totals.")
        section(f"Account balances as of {long_date(end.as_of)}",
                k.table(rows, [width * 0.7, width * 0.3], totals=totals, sections=sections, indent=indent,
                        grand=[len(rows) - 1]), notes)

    # Largest unexpected items
    for title, items in (("Largest unexpected expenses", review.largest_expenses),
                         ("Largest unexpected income", review.largest_income)):
        if items:
            rows = [["Item", "Category", "Month", "Amount"]] + [
                [k.p(i.description), k.p(i.category, k.cell_right), f"{i.date:%B}", money(i.amount)] for i in items
            ]
            section(title, k.table(rows, [width * 0.4, width * 0.26, width * 0.16, width * 0.18]), [])

    # Dividends and sales
    if review.investments:
        def gain(value: Decimal | None) -> str:
            return "–" if value is None else money(value)

        rows = [["Holding", "Dividends", "Sale proceeds", "Realized gain"]] + [
            [k.p(i.ticker), money(i.dividends), money(i.sales), gain(i.realized_gain)] for i in review.investments
        ]
        rows.append(["Total", money(review.dividends), money(sum((i.sales for i in review.investments), ZERO)),
                     gain(review.realized_gain)])
        notes = ["Realized gains use each holding's average cost, so they can differ from the tax forms your "
                 "brokerage sends."]
        without_cost = sum(i.sales_without_cost for i in review.investments)
        if without_cost:
            notes.append(f"{without_cost} {'sale has' if without_cost == 1 else 'sales have'} no gain because the "
                         "holding had no cost recorded.")
        if review.dividends_since:
            notes.append(f"Dividends are counted from {long_date(review.dividends_since)}.")
        if review.ledger_since:
            notes.append(f"Sales are counted from the first ledger entry, {long_date(review.ledger_since)}.")
        section("Dividends and sales", k.table(rows, [width * 0.28] + [width * 0.24] * 3, grand=[len(rows) - 1]), notes)

    if review.notes:
        story.append(Paragraph("Notes", k.heading))
        story += [k.p(line) if line.strip() else Spacer(1, 6) for line in review.notes.splitlines()]

    return k.build(story, f"{household} · {review.year} year in review", f"{household} {review.year} year in review")
