"""A vehicle's service history as a PDF, to give to a buyer.

Holds only what a buyer needs: the vehicle, its mileage, and its service records. Never the household's
name, the purchase price, other expenses, or any notes.
"""

import gc
import io
import re
from collections.abc import Callable
from datetime import date
from decimal import Decimal

from app.models import Vehicle, VehicleAttachment, VehicleEntry
from app.services import attachments
from app.services.documents import PdfKit, money
from app.services.revenue_shares import long_date


# The receipts' images together. The PDF is put together in memory, which the server has little of.
MAX_RECEIPTS = 50 * 1024 * 1024


class TooManyReceipts(Exception):
    pass


def vehicle_title(v: Vehicle) -> str:
    """ "2019 Honda Civic", or its name when none of that is filled in."""
    return " ".join(str(p) for p in (v.year, v.make, v.model) if p) or v.name


def file_name(v: Vehicle) -> str:
    safe = re.sub(r"[^A-Za-z0-9 ._,&()'-]+", "", vehicle_title(v)).strip() or "Vehicle"
    return f"{safe} service history.pdf"


def miles(n: int) -> str:
    return f"{n:,} miles"


def render_pdf(
    vehicle: Vehicle, services: list[VehicleEntry], reading: tuple[date, int] | None, *, costs: bool,
    load: Callable[[VehicleAttachment], bytes] | None, generated: date,
) -> bytes:
    """`services` oldest first. `load` fetches an attachment's bytes; None leaves the attachments out."""
    from reportlab.platypus import Image, KeepTogether, Spacer

    k = PdfKit()
    title = vehicle_title(vehicle)
    story = [k.p(title, k.title), k.p("Service history", k.subtitle), Spacer(1, 8)]
    if vehicle.vin:
        story.append(k.p(f"VIN: {vehicle.vin}", k.subtitle))
    if vehicle.purchase_date:
        bought = f"Owned since: {long_date(vehicle.purchase_date)}"
        if vehicle.purchase_mileage is not None:
            bought += f", at {miles(vehicle.purchase_mileage)}"
        story.append(k.p(bought, k.subtitle))
    if reading:
        story.append(k.p(f"Latest mileage: {miles(reading[1])}, recorded {long_date(reading[0])}", k.subtitle))
    story += [Spacer(1, 4), k.p(f"Prepared {long_date(generated)} from the owner's records.", k.small), Spacer(1, 14)]

    numbers: dict[int, int] = {}  # entry id -> the receipt number its pages are labeled with
    if load:
        for e in services:
            if e.attachments:
                numbers[e.id] = len(numbers) + 1
    head = ["Date", "Service", "Mileage"] + (["Cost"] if costs else [])
    rows = [head]
    for e in services:
        what = [k.p(e.description or "")]
        small = " · ".join(p for p in (e.vendor, f"Receipt {numbers[e.id]}" if e.id in numbers else None) if p)
        if small:
            what.append(k.p(small, k.small))
        row = [f"{e.date:%b} {e.date.day}, {e.date.year}", what, "–" if e.mileage is None else f"{e.mileage:,}"]
        rows.append(row + ([("–" if e.amount is None else money(e.amount))] if costs else []))
    if costs and services:
        rows.append(["Total", "", "", money(sum((e.amount or Decimal(0) for e in services), Decimal(0)))])
    widths = [0.17, 0.51, 0.16, 0.16] if costs else [0.18, 0.64, 0.18]
    if services:
        table = k.table(rows, [k.width * w for w in widths], grand=[len(rows) - 1] if costs else ())
        from reportlab.platypus import TableStyle

        table.setStyle(TableStyle([("ALIGN", (1, 0), (1, -1), "LEFT")]))
        story.append(table)
    else:
        story.append(k.p("No service records yet."))

    footer, name = f"{title} · Service history", f"{title} service history"
    report = k.build(story, footer, name)
    if not numbers:
        return report

    # Each receipt's page is its own small PDF, joined at the end: reportlab keeps every image of a document
    # decoded until it's finished, and then in reference cycles until they're collected, which for a few dozen
    # photos is more memory than the server has.
    parts = [report]
    page = attachments.page_count(report)
    total = 0
    max_height = k.page[1] - 2.3 * k.inch
    for e in services:
        for a in e.attachments:
            label = f"Receipt {numbers[e.id]}: {e.description}, {long_date(e.date)}"
            images = attachments.pages(a.content_type, load(a))
            total += sum(len(i) for i in images)
            if total > MAX_RECEIPTS:
                raise TooManyReceipts
            contents = [[k.p(label, k.subtitle), k.p(f"{a.name} couldn't be read.", k.small)]] if not images else []
            for n, data in enumerate(images):
                image = Image(io.BytesIO(data))
                scale = min(k.width / image.imageWidth, max_height / image.imageHeight)
                image.drawWidth, image.drawHeight = image.imageWidth * scale, image.imageHeight * scale
                image.hAlign = "LEFT"
                part = f" (page {n + 1} of {len(images)})" if len(images) > 1 else ""
                contents.append([KeepTogether([k.p(label + part, k.subtitle), Spacer(1, 8), image])])
            for content in contents:
                page += 1
                parts.append(k.build(content, footer, name, first_page=page))
                gc.collect()
    return attachments.join_pdfs(parts)
