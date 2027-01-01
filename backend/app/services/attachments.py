"""Photos and PDFs of service records: checking and shrinking uploads, and turning them into pages.

Photos are re-encoded as JPEG at a size that keeps a full-page receipt readable. That takes a phone photo
from several MB to a few hundred KB, and drops what the phone recorded with it, such as where it was taken.
"""

import io
import threading

MAX_UPLOAD = 20 * 1024 * 1024
MAX_PDF_PAGES = 30
PHOTO_SIDE = 2000  # longest side, in pixels
PAGE_SIDE = 1600  # the same, as a page of a document
JPEG = "image/jpeg"
PDF = "application/pdf"

# PDFium isn't thread-safe, and decoding one large photo at a time keeps memory use bounded.
_lock = threading.Lock()


class AttachmentError(ValueError):
    pass


def sniff(data: bytes) -> str | None:
    """What a stored file is, from its contents (never from its name)."""
    if data.startswith(b"\xff\xd8\xff"):
        return JPEG
    if data.startswith(b"%PDF-"):
        return PDF
    return None


def _jpeg(image, side: int) -> bytes:
    image.thumbnail((side, side))
    out = io.BytesIO()
    image.save(out, "JPEG", quality=80, optimize=True)
    return out.getvalue()


def _shrink_photo(data: bytes) -> bytes:
    from PIL import Image, ImageOps

    try:
        image = Image.open(io.BytesIO(data), formats=("JPEG", "PNG", "WEBP"))
    except Exception:
        raise AttachmentError("That file isn't a photo (JPEG, PNG or WebP) or a PDF")
    # A JPEG can be decoded at a fraction of its size; the others are always decoded whole.
    if image.width * image.height > (120_000_000 if image.format == "JPEG" else 30_000_000):
        raise AttachmentError("That photo's resolution is too high")
    try:
        image.draft("RGB", (PHOTO_SIDE, PHOTO_SIDE))
        image = ImageOps.exif_transpose(image)
        if image.mode != "RGB":
            # Transparent parts become white paper rather than black.
            image = image.convert("RGBA")
            page = Image.new("RGB", image.size, "white")
            page.paste(image, mask=image.getchannel("A"))
            image = page
        # Saving a fresh copy leaves the metadata behind.
        clean = Image.new("RGB", image.size)
        clean.paste(image)
        return _jpeg(clean, PHOTO_SIDE)
    except Exception:
        raise AttachmentError("That photo is damaged and can't be read")


def _check_pdf(data: bytes) -> None:
    import pypdfium2

    try:
        pdf = pypdfium2.PdfDocument(data)
    except pypdfium2.PdfiumError:
        raise AttachmentError("That PDF is damaged or has a password")
    try:
        if len(pdf) > MAX_PDF_PAGES:
            raise AttachmentError(f"That PDF has {len(pdf)} pages; the most is {MAX_PDF_PAGES}")
    finally:
        pdf.close()


def prepare(data: bytes) -> tuple[str, bytes]:
    """An upload as it will be stored: (content type, bytes). Raises AttachmentError."""
    with _lock:
        if sniff(data) == PDF:
            _check_pdf(data)
            return PDF, data
        return JPEG, _shrink_photo(data)


def pages(content_type: str, data: bytes) -> list[bytes]:
    """A stored file as JPEG pages, for putting in a document. Empty if it can't be read."""
    from PIL import Image

    if content_type == JPEG:
        try:
            with _lock:
                return [_jpeg(Image.open(io.BytesIO(data), formats=("JPEG",)).convert("RGB"), PAGE_SIDE)]
        except Exception:
            return []
    import pypdfium2

    with _lock:
        try:
            pdf = pypdfium2.PdfDocument(data)
        except pypdfium2.PdfiumError:
            return []
        try:
            out = []
            for i in range(min(len(pdf), MAX_PDF_PAGES)):
                page = pdf[i]
                image = page.render(scale=PAGE_SIDE / max(*page.get_size(), 1)).to_pil().convert("RGB")
                out.append(_jpeg(image, PAGE_SIDE))
                page.close()
            return out
        except pypdfium2.PdfiumError:
            return []
        finally:
            pdf.close()


def page_count(pdf: bytes) -> int:
    import pypdfium2

    with _lock:
        doc = pypdfium2.PdfDocument(pdf)
        try:
            return len(doc)
        finally:
            doc.close()


def join_pdfs(parts: list[bytes]) -> bytes:
    """All the parts' pages added to the first, which keeps its title. Empties `parts` as it goes, to save memory."""
    import pypdfium2

    with _lock:
        parts.reverse()
        joined = pypdfium2.PdfDocument(parts.pop())
        try:
            while parts:
                part = pypdfium2.PdfDocument(parts.pop())
                joined.import_pages(part)
                part.close()
            out = io.BytesIO()
            joined.save(out)
            return out.getvalue()
        finally:
            joined.close()
