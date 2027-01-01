import zipfile

from fastapi import APIRouter, File, HTTPException, Response, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import ValidationError
from sqlalchemy import select

from app.models import AccessRole, Company, CompanyAccess
from app.services.backup import EXPORT_NAME, ExportFile, ImportResult, build_export, import_file, zip_export
from app.tenancy import CompanyDep, HouseholdCtx, HouseholdDep

router = APIRouter(prefix="/api", tags=["export and import"])

MAX_BYTES = 50 * 1024 * 1024  # the JSON
# With vehicle photos and PDFs (at most 300 MB, see vehicles.py). The Caddyfile allows a little more.
MAX_ZIP_BYTES = 360 * 1024 * 1024


def _download(file: ExportFile, name: str) -> Response:
    return Response(
        file.model_dump_json(indent=1),
        media_type="application/json",
        headers={"Content-Disposition": f'attachment; filename="{name}"'},
    )


def _download_household(ctx: HouseholdCtx, file: ExportFile, name: str) -> Response:
    """A zip when the household has vehicle files, otherwise just the JSON."""
    archive = zip_export(ctx.db, ctx.household, file)
    if archive is None:
        return _download(file, f"{name}.json")

    def chunks():
        with archive:
            while chunk := archive.read(1024 * 1024):
                yield chunk

    return StreamingResponse(
        chunks(), media_type="application/zip", headers={"Content-Disposition": f'attachment; filename="{name}.zip"'}
    )


def _owned_companies(ctx: HouseholdCtx) -> list[Company]:
    return list(
        ctx.db.scalars(
            select(Company)
            .join(CompanyAccess, CompanyAccess.company_id == Company.id)
            .where(CompanyAccess.user_id == ctx.user.id, CompanyAccess.role == AccessRole.owner)
            .order_by(Company.name, Company.id)
        )
    )


@router.get("/export")
def export_everything(ctx: HouseholdDep):
    """This household and every company you own, in one file (for moving to another Tallyvio, or a copy)."""
    file = build_export(ctx.db, ctx.household, _owned_companies(ctx))
    return _download_household(ctx, file, f"tallyvio-export-{ctx.today().isoformat()}")


@router.get("/export/household")
def export_household(ctx: HouseholdDep):
    file = build_export(ctx.db, ctx.household, [])
    return _download_household(ctx, file, f"tallyvio-household-{ctx.today().isoformat()}")


@router.get("/companies/{company_id}/export")
def export_company(company_id: int, ctx: CompanyDep):
    file = build_export(ctx.db, None, [ctx.company])
    safe = "".join(ch if ch.isalnum() else "-" for ch in ctx.company.name).strip("-") or "company"
    return _download(file, f"tallyvio-{safe}.json")


@router.post("/import", response_model=ImportResult)
def import_export(ctx: HouseholdDep, file: UploadFile = File(...)):
    """Import a Tallyvio export: its household into this one (which must be empty; owners only), and each
    of its companies as a new company you own. All or nothing."""
    if not zipfile.is_zipfile(file.file):
        file.file.seek(0)
        return _import(ctx, file.file.read(MAX_BYTES + 1), None)
    if (file.size or 0) > MAX_ZIP_BYTES:
        raise HTTPException(413, "That file is too large")
    not_ours = HTTPException(400, "That isn't a Tallyvio export file")
    try:
        archive = zipfile.ZipFile(file.file)
    except zipfile.BadZipFile:
        raise not_ours
    with archive:
        try:
            info = archive.getinfo(EXPORT_NAME)
            # Checked before reading, and the read stops there too, so a small zip can't unpack to a huge one.
            if info.file_size > MAX_BYTES:
                raise HTTPException(413, "That file is too large")
            data = archive.read(info)
        except (KeyError, zipfile.BadZipFile, RuntimeError, NotImplementedError):
            raise not_ours
        return _import(ctx, data, archive)


def _import(ctx: HouseholdCtx, data: bytes, archive: zipfile.ZipFile | None) -> ImportResult:
    if len(data) > MAX_BYTES:
        raise HTTPException(413, "That file is too large")
    try:
        parsed = ExportFile.model_validate_json(data)
    except ValidationError as exc:
        first = exc.errors()[0]
        if first["loc"][:1] in (("format",), ("version",)) or first["type"] == "json_invalid":
            raise HTTPException(400, "That isn't a Tallyvio export file")
        where = " → ".join(str(p) for p in first["loc"])
        raise HTTPException(400, f"The file has a problem at {where}: {first['msg']}")
    household = ctx.household if ctx.role == AccessRole.owner else None
    return import_file(ctx.db, ctx.user, household, parsed, archive)
