"""Vehicles: service records, expenses, mileage, files, and the Income Statement link."""

import io
from datetime import date, timedelta

import pdfplumber
import pytest
from PIL import Image
from reportlab.pdfgen import canvas


def add_vehicle(client, **fields) -> int:
    response = client.post("/api/vehicles", json={"name": "Civic", **fields})
    assert response.status_code == 201, response.text
    return response.json()["id"]


def add_entry(client, vehicle_id: int, status=201, **fields) -> dict:
    body = {"kind": "service", "date": "2026-03-10", **fields}
    if body["kind"] != "mileage":
        body = {"description": "Oil change", **body}
    response = client.post(f"/api/vehicles/{vehicle_id}/entries", json=body)
    assert response.status_code == status, response.text
    return response.json()


def photo(size=(600, 800), fmt="JPEG", mode="RGB", **save) -> bytes:
    out = io.BytesIO()
    Image.new(mode, size, "white").save(out, fmt, **save)
    return out.getvalue()


def pdf(pages=2, text="Brake invoice") -> bytes:
    out = io.BytesIO()
    c = canvas.Canvas(out)
    for n in range(pages):
        c.drawString(72, 700, f"{text} {n + 1}")
        c.showPage()
    c.save()
    return out.getvalue()


def upload_file(client, vehicle_id: int, entry_id: int, data: bytes, name: str, status=201) -> dict:
    r = client.post(f"/api/vehicles/{vehicle_id}/entries/{entry_id}/attachments", files={"file": (name, data)})
    assert r.status_code == status, r.text
    return r.json()


def transactions(client, month="2026-03") -> list[dict]:
    return client.get("/api/transactions", params={"month": month}).json()


def test_vehicles_and_their_figures(client):
    car = add_vehicle(client, name=" Civic ", year=2019, make="Honda", model="Civic", vin="2hgfc2f59-kh500001",
                      purchase_date="2024-05-01", purchase_price=18500, purchase_mileage=42000)
    v = client.get(f"/api/vehicles/{car}").json()
    assert v["name"] == "Civic" and v["vin"] == "2HGFC2F59KH500001"
    assert (v["mileage"], v["mileage_date"]) == (42000, "2024-05-01")
    assert v["spent_total"] == 0  # the purchase price isn't upkeep

    today = date.today().isoformat()
    add_entry(client, car, date="2025-06-01", mileage=50000, amount=80, description="Tires")
    add_entry(client, car, kind="expense", date=today, amount=45.5, description="Gas")
    add_entry(client, car, kind="mileage", date=today, mileage=61000)
    v = client.get("/api/vehicles").json()[0]
    assert (v["mileage"], v["mileage_date"]) == (61000, today)
    assert (v["spent_this_year"], v["spent_total"]) == (45.5, 125.5)
    assert (v["last_service"], v["last_service_date"]) == ("Tires", "2025-06-01")

    assert client.post("/api/vehicles", json={"name": "Civic"}).status_code == 409
    assert client.post("/api/vehicles", json={"name": "B", "vin": "not a vin!"}).status_code == 422
    tomorrow = (date.today() + timedelta(days=2)).isoformat()
    assert client.post("/api/vehicles", json={"name": "B", "purchase_date": tomorrow}).status_code == 400
    assert client.put(f"/api/vehicles/{car}", json={"name": "Old Civic"}).json()["mileage"] == 61000


def test_entry_rules(client):
    car = add_vehicle(client)
    for bad in [
        {"kind": "mileage"}, {"kind": "expense"}, {"description": " "}, {"amount": 0}, {"mileage": -1},
    ]:
        add_entry(client, car, status=422, **bad)
    add_entry(client, car, status=400, date=(date.today() + timedelta(days=2)).isoformat())
    # An odometer reading keeps only its date, mileage and notes.
    reading = add_entry(client, car, kind="mileage", mileage=100, amount=5, description="x", vendor="y")
    assert reading["amount"] is None and reading["description"] is None and reading["vendor"] is None


def test_mileage_only_goes_up(client):
    car = add_vehicle(client)
    first = add_entry(client, car, date="2026-01-10", mileage=50000)
    add_entry(client, car, date="2026-05-10", mileage=55000)
    assert "50,000 recorded on Jan 10, 2026" in add_entry(client, car, status=400, mileage=49000)["detail"]
    assert "higher" in add_entry(client, car, status=400, mileage=56000)["detail"]
    add_entry(client, car, mileage=52000)
    # Correcting a reading doesn't compare it with itself.
    fixed = client.put(f"/api/vehicles/{car}/entries/{first['id']}", json={
        "kind": "service", "date": "2026-01-10", "description": "Oil change", "mileage": 51000,
    })
    assert fixed.status_code == 200 and fixed.json()["mileage"] == 51000


def test_income_statement_link(client, category_id):
    car = add_vehicle(client)
    body = {"kind": "service", "date": "2026-03-10", "description": "Brakes", "amount": 400, "on_income_statement": True}
    entry = add_entry(client, car, **body)
    url = f"/api/vehicles/{car}/entries/{entry['id']}"
    [t] = transactions(client)
    assert t["id"] == entry["transaction_id"] and t["is_unexpected"] and t["source"] == "manual"
    assert (t["description"], t["amount"], t["category"]["name"]) == ("Civic: Brakes", 400, "Miscellaneous")
    assert client.get("/api/income-statement", params={"month": "2026-03"}).json()["unexpected_expenses"] == 400

    # Saving again updates the same one, and keeps its category.
    edit = {"date": t["date"], "description": "Civic: Brakes", "amount": 410, "is_unexpected": True,
            "category_id": category_id("Transportation")}
    assert client.put(f"/api/transactions/{t['id']}", json=edit).status_code == 200
    assert client.get(f"/api/vehicles/{car}/entries").json()[0]["amount"] == 410  # corrected there, corrected here
    client.put(url, json={**body, "amount": 425, "description": "Brake pads"})
    [t] = transactions(client)
    assert (t["description"], t["amount"], t["category"]["name"]) == ("Civic: Brake pads", 425, "Transportation")

    # Switched off, it's removed; deleted there, the record stays and is unlinked.
    assert client.put(url, json={**body, "on_income_statement": False}).json()["transaction_id"] is None
    assert transactions(client) == []
    again = client.put(url, json=body).json()["transaction_id"]
    client.delete(f"/api/transactions/{again}")
    assert client.get(f"/api/vehicles/{car}/entries").json()[0]["transaction_id"] is None

    # Deleting the record removes its expense; deleting the vehicle keeps what was spent.
    client.put(url, json=body)
    add_entry(client, car, **{**body, "description": "Tires"})
    assert client.delete(url).status_code == 204
    assert [t["description"] for t in transactions(client)] == ["Civic: Tires"]
    assert client.delete(f"/api/vehicles/{car}").status_code == 204
    assert [t["description"] for t in transactions(client)] == ["Civic: Tires"]


def test_possible_duplicates(client, category_id):
    car = add_vehicle(client)
    client.post("/api/transactions", json={
        "date": "2026-03-08", "description": "Mechanic", "amount": 400, "category_id": category_id("Transportation"),
    })

    def find(**params):
        r = client.get("/api/vehicles/possible-duplicates", params={"date": "2026-03-10", "amount": 400, **params})
        return [d["description"] for d in r.json()]

    assert find() == ["Mechanic"]
    assert find(amount=401) == [] and find(date="2026-03-20") == []
    entry = add_entry(client, car, amount=400, on_income_statement=True)
    assert find() == ["Mechanic", "Civic: Oil change"]
    assert find(entry_id=entry["id"]) == ["Mechanic"]  # its own isn't a duplicate


def test_photos_are_shrunk_and_stripped(client):
    car = add_vehicle(client)
    entry = add_entry(client, car)
    exif = Image.Exif()
    exif[0x0112] = 6  # rotated
    exif[0x010F] = "PhoneMaker"
    big = upload_file(client, car, entry["id"], photo((4000, 3000), exif=exif), 'C:\\pics\\IMG 1.JPG')
    assert big["name"] == "IMG 1.jpg" and big["content_type"] == "image/jpeg"
    r = client.get(f"/api/vehicles/{car}/attachments/{big['id']}")
    assert r.headers["content-disposition"].startswith("attachment") and r.headers["content-type"] == "image/jpeg"
    stored = Image.open(io.BytesIO(r.content))
    assert stored.size == (1500, 2000)  # turned upright
    assert not stored.getexif() and b"PhoneMaker" not in r.content

    png = upload_file(client, car, entry["id"], photo(fmt="PNG", mode="RGBA"), "scan.png")
    assert png["name"] == "scan.jpg"
    doc = pdf()
    saved = upload_file(client, car, entry["id"], doc, "invoice.pdf")
    assert client.get(f"/api/vehicles/{car}/attachments/{saved['id']}").content == doc
    assert len(client.get(f"/api/vehicles/{car}/entries").json()[0]["attachments"]) == 3

    for data in (b"<html><script>alert(1)</script>", b"%PDF-1.4 nonsense", photo()[:300], b""):
        upload_file(client, car, entry["id"], data, "x.jpg", status=400)
    upload_file(client, car, entry["id"], pdf(31), "long.pdf", status=400)
    reading = add_entry(client, car, kind="mileage", mileage=5)
    upload_file(client, car, reading["id"], photo(), "x.jpg", status=400)

    assert client.delete(f"/api/vehicles/{car}/attachments/{saved['id']}").status_code == 204
    assert client.get(f"/api/vehicles/{car}/attachments/{saved['id']}").status_code == 404


def test_storage_limit(client, monkeypatch):
    from app.routers import vehicles

    car = add_vehicle(client)
    entry = add_entry(client, car)
    monkeypatch.setattr(vehicles, "MAX_TOTAL", 100)
    assert "limit" in upload_file(client, car, entry["id"], photo(), "a.jpg", status=400)["detail"]


@pytest.mark.parametrize("costs,receipts", [(True, True), (False, False)])
def test_service_history_pdf(client, costs, receipts):
    car = add_vehicle(client, name="Dad's <car>", year=2019, make="Honda", model="Civic", vin="2HGFC2F59KH500001",
                      purchase_date="2024-05-01", purchase_price=18500, purchase_mileage=42000, notes="secret")
    oil = add_entry(client, car, vendor="Jiffy & Sons", mileage=61000, amount=89.5, notes="haggled")
    add_entry(client, car, date="2026-04-02", description="Brakes <front>", amount=400)
    add_entry(client, car, kind="expense", description="Registration", amount=120)
    upload_file(client, car, oil["id"], photo(), "a.jpg")
    upload_file(client, car, oil["id"], pdf(2), "b.pdf")
    r = client.get(f"/api/vehicles/{car}/service-history", params={"costs": costs, "receipts": receipts})
    assert r.status_code == 200 and 'filename="2019 Honda Civic service history.pdf"' in r.headers["content-disposition"]
    with pdfplumber.open(io.BytesIO(r.content)) as doc:
        text = "\n".join(p.extract_text() for p in doc.pages)
        assert len(doc.pages) == (4 if receipts else 1)
        assert doc.metadata["Title"].endswith("service history")
        assert all(f"Page {n}" in p.extract_text() for n, p in enumerate(doc.pages, 1))
        assert sum(len(p.images) for p in doc.pages) == (3 if receipts else 0)
    for shown in ("2019 Honda Civic", "2HGFC2F59KH500001", "Oil change", "Jiffy & Sons", "61,000", "Brakes <front>"):
        assert shown in text
    assert ("$489.50" in text) == costs
    for private in ("18,500", "secret", "haggled", "Registration", "Dad's"):
        assert private not in text


def test_empty_service_history(client):
    car = add_vehicle(client, name="Bike")
    r = client.get(f"/api/vehicles/{car}/service-history")
    assert r.status_code == 200 and "Bike service history.pdf" in r.headers["content-disposition"]


def test_vehicles_belong_to_a_household(client, people):
    car = add_vehicle(client)
    other = add_vehicle(client, name="Truck")
    entry = add_entry(client, car)
    file = upload_file(client, car, entry["id"], photo(), "a.jpg")
    base = f"/api/vehicles/{car}"
    # A record or file is only reachable under its own vehicle.
    assert client.delete(f"/api/vehicles/{other}/entries/{entry['id']}").status_code == 404
    assert client.get(f"/api/vehicles/{other}/attachments/{file['id']}").status_code == 404

    stranger = people.add("stranger@example.com")
    people.act_as(stranger)
    assert client.get("/api/vehicles").json() == []
    for path in (base, f"{base}/entries", f"{base}/service-history", f"{base}/attachments/{file['id']}"):
        assert client.get(path).status_code == 404, path
    add_entry(client, car, status=404)
    upload_file(client, car, entry["id"], photo(), "a.jpg", status=404)
    assert client.delete(base).status_code == 404

    home = people.local["household_id"]
    people.share_household(home, stranger, "viewer")
    shared = {"X-Household-Id": str(home)}
    assert client.get(f"{base}/attachments/{file['id']}", headers=shared).status_code == 200
    assert client.get(f"{base}/service-history", headers=shared).status_code == 200
    assert client.delete(base, headers=shared).status_code == 403


def test_sold_vehicle(client):
    details = {"name": "Civic", "purchase_date": "2024-05-01", "purchase_price": 18500}
    car = add_vehicle(client, **details)
    add_entry(client, car, amount=500, mileage=50000)
    assert client.get(f"/api/vehicles/{car}").json()["net_cost"] is None
    bad = {**details, "sold_date": "2023-01-01", "sold_price": 1}
    assert client.put(f"/api/vehicles/{car}", json=bad).status_code == 422
    sold = client.put(f"/api/vehicles/{car}", json={
        **details, "sold_date": "2026-09-01", "sold_price": 12000, "sold_mileage": 58000,
    }).json()
    assert sold["net_cost"] == 7000 and sold["mileage"] == 58000
    assert len(client.get(f"/api/vehicles/{car}/entries").json()) == 1  # its history stays
    back = client.put(f"/api/vehicles/{car}", json={**details, "sold_price": 12000}).json()
    assert back["sold_price"] is None and back["net_cost"] is None


def test_value_comes_from_the_balance_sheet(client, people):
    def account(name, kind="asset", subtype="vehicle"):
        return client.post("/api/accounts", json={"name": name, "kind": kind, "subtype": subtype}).json()["id"]

    asset, loan = account("Civic value"), account("Car loan", "liability", "auto_loan")
    for month, balance in (("2026-10", 15000), ("2026-11", 14800)):
        client.put("/api/balance-sheet", params={"month": month}, json={"balances": [{"account_id": asset, "balance": balance}]})
    before = client.get("/api/balance-sheet/trend").json()
    car = add_vehicle(client, account_id=asset)
    v = client.get(f"/api/vehicles/{car}").json()
    assert (v["value"], v["value_month"]) == (14800, "2026-11")
    assert client.get("/api/balance-sheet/trend").json() == before  # never counted again
    assert client.post("/api/vehicles", json={"name": "B", "account_id": loan}).status_code == 400
    people.act_as(people.add("stranger@example.com"))
    assert client.post("/api/vehicles", json={"name": "B", "account_id": asset}).status_code == 404


def test_renewals(client, people):
    car = add_vehicle(client)
    url = f"/api/vehicles/{car}/renewals"
    insurance = client.post(url, json={"kind": "insurance", "name": "Geico", "expires_on": "2027-06-01", "cost": 720,
                                       "cost_months": 6, "expires_mileage": 5}).json()
    assert insurance["expires_mileage"] is None  # only warranties end at a mileage
    client.post(url, json={"kind": "warranty", "name": "Powertrain", "expires_mileage": 60000})
    assert client.post(url, json={"kind": "registration"}).status_code == 422
    v = client.get("/api/vehicles").json()[0]
    assert [r["kind"] for r in v["renewals"]] == ["insurance", "warranty"]
    assert v["spent_total"] == 0  # a price isn't a payment
    changed = client.put(f"{url}/{insurance['id']}", json={"kind": "insurance", "expires_on": "2027-12-01"})
    assert changed.json()["expires_on"] == "2027-12-01" and changed.json()["cost"] is None
    other = add_vehicle(client, name="Truck")
    assert client.delete(f"/api/vehicles/{other}/renewals/{insurance['id']}").status_code == 404
    people.act_as(people.add("stranger@example.com"))
    assert client.delete(f"{url}/{insurance['id']}").status_code == 404
    people.act_as(None)
    assert client.delete(f"{url}/{insurance['id']}").status_code == 204


def test_too_many_receipts_for_a_pdf(client, monkeypatch):
    from app.services import vehicle_history

    car = add_vehicle(client)
    upload_file(client, car, add_entry(client, car)["id"], photo(), "a.jpg")
    monkeypatch.setattr(vehicle_history, "MAX_RECEIPTS", 100)
    url = f"/api/vehicles/{car}/service-history"
    assert client.get(url).status_code == 400
    assert client.get(url, params={"receipts": False}).status_code == 200
