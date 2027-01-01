from datetime import date, timedelta
from decimal import Decimal
from urllib.parse import quote

from fastapi import APIRouter, File, HTTPException, Query, Response, UploadFile
from sqlalchemy import exists, func, or_, select
from sqlalchemy.exc import IntegrityError

from app.models import (
    AccountKind,
    BalanceSnapshot,
    Category,
    CategoryKind,
    Transaction,
    Vehicle,
    VehicleAttachment,
    VehicleEntry,
    VehicleEntryKind,
    VehicleRenewal,
)
from app.months import format_month
from app.routers.balance_sheet import get_account
from app.schemas import (
    PossibleDuplicate,
    VehicleAttachmentOut,
    VehicleEntryOut,
    VehicleEntrySave,
    VehicleIn,
    VehicleOut,
    VehicleRenewalIn,
    VehicleRenewalOut,
)
from app.services import attachments, vehicle_history
from app.tenancy import HouseholdCtx, HouseholdDep

router = APIRouter(prefix="/api/vehicles", tags=["vehicles"])

# A household's photos and PDFs together. Its export must stay small enough to import again (see backup.py).
MAX_TOTAL = 300 * 1024 * 1024
MAX_PER_ENTRY = 10
# How far apart a payment's date here and on the Income Statement may be and still look like the same one.
NEAR = timedelta(days=7)


def get_vehicle(ctx: HouseholdCtx, vehicle_id: int) -> Vehicle:
    vehicle = ctx.db.get(Vehicle, vehicle_id)
    if vehicle is None or vehicle.household_id != ctx.household_id:
        raise HTTPException(404, "Vehicle not found")
    return vehicle


def get_entry(ctx: HouseholdCtx, vehicle_id: int, entry_id: int) -> VehicleEntry:
    entry = ctx.db.get(VehicleEntry, entry_id)
    if entry is None or entry.household_id != ctx.household_id or entry.vehicle_id != vehicle_id:
        raise HTTPException(404, "Record not found")
    return entry


def get_attachment(ctx: HouseholdCtx, vehicle_id: int, attachment_id: int) -> VehicleAttachment:
    attachment = ctx.db.get(VehicleAttachment, attachment_id)
    if attachment is None or attachment.household_id != ctx.household_id:
        raise HTTPException(404, "File not found")
    get_entry(ctx, vehicle_id, attachment.entry_id)
    return attachment


def entries_of(ctx: HouseholdCtx, vehicle_id: int | None = None) -> list[VehicleEntry]:
    """Oldest first, one vehicle's or all of the household's."""
    query = select(VehicleEntry).where(VehicleEntry.household_id == ctx.household_id)
    if vehicle_id is not None:
        query = query.where(VehicleEntry.vehicle_id == vehicle_id)
    return list(ctx.db.scalars(query.order_by(VehicleEntry.date, VehicleEntry.id)))


def latest_reading(vehicle: Vehicle, entries: list[VehicleEntry]) -> tuple[date, int] | None:
    readings = [(e.date, e.mileage) for e in entries if e.mileage is not None]
    if vehicle.purchase_date and vehicle.purchase_mileage is not None:
        readings.append((vehicle.purchase_date, vehicle.purchase_mileage))
    if vehicle.sold_date and vehicle.sold_mileage is not None:
        readings.append((vehicle.sold_date, vehicle.sold_mileage))
    return max(readings, default=None)


def to_out(ctx: HouseholdCtx, vehicle: Vehicle, entries: list[VehicleEntry]) -> VehicleOut:
    out = VehicleOut.model_validate(vehicle)
    reading = latest_reading(vehicle, entries)
    if reading:
        out.mileage_date, out.mileage = reading
    year = ctx.today().year
    out.spent_total = sum((e.amount or Decimal(0) for e in entries), Decimal(0))
    out.spent_this_year = sum((e.amount or Decimal(0) for e in entries if e.date.year == year), Decimal(0))
    services = [e for e in entries if e.kind == VehicleEntryKind.service]
    if services:
        out.last_service_date, out.last_service = services[-1].date, services[-1].description
    if vehicle.account_id is not None:
        snapshot = ctx.db.scalar(
            select(BalanceSnapshot)
            .where(BalanceSnapshot.account_id == vehicle.account_id, BalanceSnapshot.month <= ctx.current_month())
            .order_by(BalanceSnapshot.month.desc())
            .limit(1)
        )
        if snapshot:
            out.value, out.value_month = snapshot.balance, format_month(snapshot.month)
    if vehicle.sold_price is not None and vehicle.purchase_price is not None:
        out.net_cost = vehicle.purchase_price + out.spent_total - vehicle.sold_price
    return out


# ---------- Vehicles ----------

@router.get("", response_model=list[VehicleOut])
def list_vehicles(ctx: HouseholdDep):
    vehicles = ctx.db.scalars(
        select(Vehicle).where(Vehicle.household_id == ctx.household_id).order_by(func.lower(Vehicle.name), Vehicle.id)
    ).all()
    entries: dict[int, list[VehicleEntry]] = {}
    for e in entries_of(ctx):
        entries.setdefault(e.vehicle_id, []).append(e)
    return [to_out(ctx, v, entries.get(v.id, [])) for v in vehicles]


def _save_vehicle(ctx: HouseholdCtx, vehicle: Vehicle) -> VehicleOut:
    if vehicle.purchase_date and vehicle.purchase_date > ctx.today():
        raise HTTPException(400, "The purchase date can't be in the future")
    if vehicle.sold_date and vehicle.sold_date > ctx.today():
        raise HTTPException(400, "The sale date can't be in the future")
    if vehicle.account_id is not None and get_account(ctx, vehicle.account_id).kind != AccountKind.asset:
        raise HTTPException(400, "A vehicle's value is an asset account on the Balance Sheet")
    try:
        ctx.db.commit()
    except IntegrityError:
        ctx.db.rollback()
        raise HTTPException(409, "You already have a vehicle with that name")
    ctx.db.refresh(vehicle)
    return to_out(ctx, vehicle, entries_of(ctx, vehicle.id))


@router.post("", response_model=VehicleOut, status_code=201)
def create_vehicle(body: VehicleIn, ctx: HouseholdDep):
    vehicle = Vehicle(household_id=ctx.household_id, **body.model_dump())
    ctx.db.add(vehicle)
    return _save_vehicle(ctx, vehicle)


@router.get("/possible-duplicates", response_model=list[PossibleDuplicate])
def possible_duplicates(
    ctx: HouseholdDep, date: date, amount: Decimal = Query(gt=0), entry_id: int | None = None
):
    """Expenses already on the Income Statement that look like this payment, so adding it would count it
    twice. Statement lines count only when they're flagged unexpected: otherwise the statement is the
    month's total and an unexpected item just explains part of it."""
    rows = ctx.db.scalars(
        select(Transaction)
        .join(Category, Category.id == Transaction.category_id)
        .where(
            Transaction.household_id == ctx.household_id,
            Category.kind == CategoryKind.expense,
            Transaction.amount == amount,
            Transaction.date.between(date - NEAR, date + NEAR),
            or_(Transaction.source == "manual", Transaction.is_unexpected),
            # This entry's own transaction isn't a duplicate of it.
            ~exists().where(VehicleEntry.transaction_id == Transaction.id, VehicleEntry.id == entry_id),
        )
        .order_by(Transaction.date, Transaction.id)
        .limit(3)
    ).unique()
    return [PossibleDuplicate(date=t.date, description=t.description) for t in rows]


@router.get("/{vehicle_id}", response_model=VehicleOut)
def read_vehicle(vehicle_id: int, ctx: HouseholdDep):
    return to_out(ctx, get_vehicle(ctx, vehicle_id), entries_of(ctx, vehicle_id))


@router.put("/{vehicle_id}", response_model=VehicleOut)
def update_vehicle(vehicle_id: int, body: VehicleIn, ctx: HouseholdDep):
    vehicle = get_vehicle(ctx, vehicle_id)
    for key, value in body.model_dump().items():
        setattr(vehicle, key, value)
    return _save_vehicle(ctx, vehicle)


@router.delete("/{vehicle_id}", status_code=204)
def delete_vehicle(vehicle_id: int, ctx: HouseholdDep):
    """Its records and files go with it. What it added to the Income Statement stays: the money was spent."""
    ctx.db.delete(get_vehicle(ctx, vehicle_id))
    ctx.db.commit()


@router.get("/{vehicle_id}/service-history")
def service_history(vehicle_id: int, ctx: HouseholdDep, costs: bool = True, receipts: bool = True):
    vehicle = get_vehicle(ctx, vehicle_id)
    entries = entries_of(ctx, vehicle_id)

    def load(attachment: VehicleAttachment) -> bytes:
        # Read on its own rather than through the object, which would keep every file in memory.
        return ctx.db.scalar(select(VehicleAttachment.data).where(VehicleAttachment.id == attachment.id))

    try:
        content = vehicle_history.render_pdf(
            vehicle, [e for e in entries if e.kind == VehicleEntryKind.service], latest_reading(vehicle, entries),
            costs=costs, load=load if receipts else None, generated=ctx.today(),
        )
    except vehicle_history.TooManyReceipts:
        raise HTTPException(400, "There are too many receipts for one PDF. Export it without them.")
    name = vehicle_history.file_name(vehicle)
    return Response(content, media_type="application/pdf", headers={"Content-Disposition": f'attachment; filename="{name}"'})


# ---------- Registration, insurance and warranties ----------

def get_renewal(ctx: HouseholdCtx, vehicle_id: int, renewal_id: int) -> VehicleRenewal:
    renewal = ctx.db.get(VehicleRenewal, renewal_id)
    if renewal is None or renewal.household_id != ctx.household_id or renewal.vehicle_id != vehicle_id:
        raise HTTPException(404, "Not found")
    return renewal


@router.post("/{vehicle_id}/renewals", response_model=VehicleRenewalOut, status_code=201)
def create_renewal(vehicle_id: int, body: VehicleRenewalIn, ctx: HouseholdDep):
    get_vehicle(ctx, vehicle_id)
    renewal = VehicleRenewal(household_id=ctx.household_id, vehicle_id=vehicle_id, **body.model_dump())
    ctx.db.add(renewal)
    ctx.db.commit()
    return renewal


@router.put("/{vehicle_id}/renewals/{renewal_id}", response_model=VehicleRenewalOut)
def update_renewal(vehicle_id: int, renewal_id: int, body: VehicleRenewalIn, ctx: HouseholdDep):
    renewal = get_renewal(ctx, vehicle_id, renewal_id)
    for key, value in body.model_dump().items():
        setattr(renewal, key, value)
    ctx.db.commit()
    return renewal


@router.delete("/{vehicle_id}/renewals/{renewal_id}", status_code=204)
def delete_renewal(vehicle_id: int, renewal_id: int, ctx: HouseholdDep):
    ctx.db.delete(get_renewal(ctx, vehicle_id, renewal_id))
    ctx.db.commit()


# ---------- Service records, expenses and mileage ----------

def _check(ctx: HouseholdCtx, vehicle: Vehicle, body: VehicleEntrySave, entry_id: int | None) -> None:
    if body.date > ctx.today():
        raise HTTPException(400, "The date can't be in the future")
    if body.mileage is None:
        return
    # An odometer only goes up, so a reading out of order is a typo in it or in the other one.
    for e in entries_of(ctx, vehicle.id):
        if e.mileage is None or e.id == entry_id:
            continue
        if (e.date < body.date and e.mileage > body.mileage) or (e.date > body.date and e.mileage < body.mileage):
            word = "lower" if e.date < body.date else "higher"
            raise HTTPException(
                400,
                f"{body.mileage:,} miles is {word} than the {e.mileage:,} recorded on "
                f"{e.date:%b} {e.date.day}, {e.date.year}. Check both readings.",
            )


def _expense_category(ctx: HouseholdCtx) -> Category:
    """Where the Income Statement's own unexpected expenses start: Miscellaneous, or else the first one."""
    category = ctx.db.scalar(
        select(Category)
        .where(
            Category.household_id == ctx.household_id,
            Category.kind == CategoryKind.expense,
            Category.is_card_payments.is_(False),
            Category.is_archived.is_(False),
        )
        .order_by(Category.name != "Miscellaneous", Category.id)
        .limit(1)
    )
    if category is None:
        raise HTTPException(400, "Add an expense category first, for the Income Statement")
    return category


def _save_entry(ctx: HouseholdCtx, vehicle: Vehicle, entry: VehicleEntry, body: VehicleEntrySave) -> VehicleEntry:
    """Apply the form, and add, update or remove the entry's unexpected expense to match."""
    db = ctx.db
    before = (entry.date, entry.amount, entry.description)
    for key, value in body.model_dump(exclude={"on_income_statement"}).items():
        setattr(entry, key, value)
    txn = db.get(Transaction, entry.transaction_id) if entry.transaction_id else None
    if not (body.on_income_statement and entry.amount is not None):
        entry.transaction_id = None
        if txn is not None:
            db.flush()
            db.delete(txn)
    elif txn is None:
        txn = Transaction(
            household_id=ctx.household_id, date=entry.date, amount=entry.amount, is_unexpected=True,
            description=f"{vehicle.name}: {entry.description}"[:255], category_id=_expense_category(ctx).id,
        )
        db.add(txn)
        db.flush()
        entry.transaction_id = txn.id
    elif before != (entry.date, entry.amount, entry.description):
        # Its category, and a description reworded there, are left alone unless this entry's changed.
        txn.date, txn.amount = entry.date, entry.amount
        if before[2] != entry.description:
            txn.description = f"{vehicle.name}: {entry.description}"[:255]
    db.commit()
    return entry


@router.get("/{vehicle_id}/entries", response_model=list[VehicleEntryOut])
def list_entries(vehicle_id: int, ctx: HouseholdDep):
    get_vehicle(ctx, vehicle_id)
    return entries_of(ctx, vehicle_id)


@router.post("/{vehicle_id}/entries", response_model=VehicleEntryOut, status_code=201)
def create_entry(vehicle_id: int, body: VehicleEntrySave, ctx: HouseholdDep):
    vehicle = get_vehicle(ctx, vehicle_id)
    _check(ctx, vehicle, body, None)
    entry = VehicleEntry(household_id=ctx.household_id, vehicle_id=vehicle_id)
    ctx.db.add(entry)
    return _save_entry(ctx, vehicle, entry, body)


@router.put("/{vehicle_id}/entries/{entry_id}", response_model=VehicleEntryOut)
def update_entry(vehicle_id: int, entry_id: int, body: VehicleEntrySave, ctx: HouseholdDep):
    vehicle = get_vehicle(ctx, vehicle_id)
    entry = get_entry(ctx, vehicle_id, entry_id)
    if body.kind == VehicleEntryKind.mileage and entry.attachments:
        raise HTTPException(400, "Delete this record's files before making it a mileage reading")
    _check(ctx, vehicle, body, entry_id)
    return _save_entry(ctx, vehicle, entry, body)


@router.delete("/{vehicle_id}/entries/{entry_id}", status_code=204)
def delete_entry(vehicle_id: int, entry_id: int, ctx: HouseholdDep):
    """Also removes the unexpected expense it added to the Income Statement."""
    entry = get_entry(ctx, vehicle_id, entry_id)
    txn = ctx.db.get(Transaction, entry.transaction_id) if entry.transaction_id else None
    ctx.db.delete(entry)
    ctx.db.flush()
    if txn is not None:
        ctx.db.delete(txn)
    ctx.db.commit()


# ---------- Photos and PDFs ----------

@router.post("/{vehicle_id}/entries/{entry_id}/attachments", response_model=VehicleAttachmentOut, status_code=201)
def add_attachment(vehicle_id: int, entry_id: int, ctx: HouseholdDep, file: UploadFile = File(...)):
    entry = get_entry(ctx, vehicle_id, entry_id)
    if entry.kind == VehicleEntryKind.mileage:
        raise HTTPException(400, "Files go with a service record or an expense")
    if len(entry.attachments) >= MAX_PER_ENTRY:
        raise HTTPException(400, f"A record can have up to {MAX_PER_ENTRY} files")
    data = file.file.read(attachments.MAX_UPLOAD + 1)
    if len(data) > attachments.MAX_UPLOAD:
        raise HTTPException(413, "That file is over 20 MB")
    try:
        content_type, data = attachments.prepare(data)
    except attachments.AttachmentError as exc:
        raise HTTPException(400, str(exc))
    used = ctx.db.scalar(
        select(func.coalesce(func.sum(VehicleAttachment.size), 0)).where(
            VehicleAttachment.household_id == ctx.household_id
        )
    )
    if used + len(data) > MAX_TOTAL:
        raise HTTPException(400, "Your vehicle files have reached the 300 MB limit. Delete some to add more.")
    attachment = VehicleAttachment(
        household_id=ctx.household_id, entry_id=entry_id, name=stored_name(file.filename, content_type),
        content_type=content_type, size=len(data), data=data,
    )
    ctx.db.add(attachment)
    ctx.db.commit()
    return attachment


def stored_name(name: str | None, content_type: str) -> str:
    """The upload's name, with the extension of what's stored (a PNG is kept as a JPEG)."""
    stem = "".join(c for c in (name or "").replace("\\", "/").split("/")[-1] if c.isprintable() and c != '"')
    stem = stem.rsplit(".", 1)[0].strip() or "Receipt"
    return stem[:190] + (".pdf" if content_type == attachments.PDF else ".jpg")


@router.get("/{vehicle_id}/attachments/{attachment_id}")
def read_attachment(vehicle_id: int, attachment_id: int, ctx: HouseholdDep):
    a = get_attachment(ctx, vehicle_id, attachment_id)
    # Always a download to the browser, never a page of this site, whatever is in the file.
    return Response(
        a.data, media_type=a.content_type,
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(a.name)}", "X-Content-Type-Options": "nosniff"},
    )


@router.delete("/{vehicle_id}/attachments/{attachment_id}", status_code=204)
def delete_attachment(vehicle_id: int, attachment_id: int, ctx: HouseholdDep):
    ctx.db.delete(get_attachment(ctx, vehicle_id, attachment_id))
    ctx.db.commit()
