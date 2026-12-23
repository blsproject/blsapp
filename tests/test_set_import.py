from __future__ import annotations

import gzip

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import set_import


def _gz(path, text: str) -> None:
    with gzip.open(path, "wt", encoding="utf-8", newline="") as handle:
        handle.write(text)


PARTS = "part_num,name,part_cat_id,part_material\n3001,Brick 2 x 4,11,Plastic\n3024,Plate 1 x 1,14,Plastic\n3020,Plate 2 x 4,14,Plastic\n"
MAPPINGS = (
    "part_num,ext_system,ext_id,is_export_id,is_import_id\n"
    "3001,BL,3001,True,True\n"
    "3024,BL,3024,True,True\n"
    "3020,BL,3020a,True,True\n"
    "3020,BL,3020b,False,False\n"  # unflagged sibling; the flagged 3020a must win
    "3024,BL,ambig,False,False\n"  # ambig has two unflagged candidates -> unmatched
    "3020,BL,ambig,False,False\n"
    "3001,BO,555,True,True\n"  # non-BrickLink systems are ignored
)
ELEMENTS = "element_id,part_num,color_id,design_id\n6317345,3001,4,\n6210269,3024,5,\n6210270,3024,,\n"
COLORS = "id,name,rgb,is_trans\n4,Red,C91A09,f\n5,Dark Tan,958A73,f\n"


@pytest.fixture
def client(tmp_path, monkeypatch):
    parts = tmp_path / "parts.csv.gz"
    mappings = tmp_path / "mappings.csv.gz"
    elements = tmp_path / "elements.csv.gz"
    colors = tmp_path / "colors.csv.gz"
    _gz(parts, PARTS)
    _gz(mappings, MAPPINGS)
    _gz(elements, ELEMENTS)
    _gz(colors, COLORS)
    monkeypatch.setattr(set_import, "REBRICKABLE_PARTS", parts)
    monkeypatch.setattr(set_import, "REBRICKABLE_PART_MAPPINGS", mappings)
    monkeypatch.setattr(set_import, "REBRICKABLE_ELEMENTS", elements)
    monkeypatch.setattr(set_import, "REBRICKABLE_COLORS", colors)
    monkeypatch.setattr(set_import, "optional_member", lambda request: {"id": "member-1"})
    set_import._bricklink_map.cache_clear()
    set_import._element_map.cache_clear()
    set_import._part_names.cache_clear()
    set_import._color_map.cache_clear()
    app = FastAPI()
    app.include_router(set_import.router)
    return TestClient(app)


def _upload(client, name: str, body: str | bytes):
    data = body.encode("utf-8") if isinstance(body, str) else body
    return client.post("/api/sets/import", files={"file": (name, data, "application/octet-stream")})


BL_XML = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    "<INVENTORY>"
    "<ITEM><ITEMTYPE>P</ITEMTYPE><ITEMID>3001</ITEMID><COLOR>1</COLOR><MINQTY>40</MINQTY></ITEM>"
    "<ITEM><ITEMTYPE>P</ITEMTYPE><ITEMID>3001</ITEMID><COLOR>86</COLOR><MINQTY>19</MINQTY></ITEM>"
    "<ITEM><ITEMTYPE>P</ITEMTYPE><ITEMID>3020a</ITEMID><COLOR>4</COLOR><MINQTY>2</MINQTY></ITEM>"
    "<ITEM><ITEMTYPE>P</ITEMTYPE><ITEMID>3024</ITEMID><COLOR>3</COLOR><MINQTY>5</MINQTY><EXTRA>Y</EXTRA></ITEM>"
    "<ITEM><ITEMTYPE>P</ITEMTYPE><ITEMID>3024</ITEMID><COLOR>3</COLOR><MINQTY>1</MINQTY><ALTERNATE>Y</ALTERNATE></ITEM>"
    "<ITEM><ITEMTYPE>M</ITEMTYPE><ITEMID>sw0001</ITEMID><COLOR>0</COLOR><MINQTY>1</MINQTY></ITEM>"
    "<ITEM><ITEMTYPE>P</ITEMTYPE><ITEMID>ambig</ITEMID><COLOR>0</COLOR><MINQTY>1</MINQTY></ITEM>"
    "<ITEM><ITEMTYPE>P</ITEMTYPE><ITEMID>nope</ITEMID><COLOR>0</COLOR><MINQTY>1</MINQTY></ITEM>"
    "<ITEM><ITEMTYPE>P</ITEMTYPE><ITEMID>3024</ITEMID><COLOR>0</COLOR><MINQTY>abc</MINQTY></ITEM>"
    "</INVENTORY>"
)


def test_bricklink_xml_sums_by_part_skips_spares_and_non_parts(client):
    response = _upload(client, "bricklink.xml", BL_XML)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["source"] == "File import"
    assert body["set"]["name"] == "bricklink.xml"
    report = body["report"]
    assert report["format"] == "BrickLink XML"
    assert report["rowCount"] == 9
    assert report["spareRowsSkipped"] == 2
    assert report["nonPartRowsSkipped"] == 1
    assert report["invalidRows"] == 1
    assert report["unmatchedCount"] == 2
    assert set(report["unmatchedIds"]) == {"ambig", "nope"}
    by_id = {p["partId"]: p for p in body["parts"]}
    assert set(by_id) == {"3001", "3020"}
    assert by_id["3001"]["quantity"] == 59
    assert by_id["3001"]["name"] == "Brick 2 x 4"
    assert by_id["3020"]["quantity"] == 2
    assert by_id["3020"]["colors"] == [
        {"colorId": None, "colorName": "Unmapped BrickLink color 4", "rgb": None, "quantity": 2, "unresolved": True, "externalId": "4"}
    ]
    assert report["unresolvedColorRows"] == 3
    # BrickLink color IDs are never mapped to Rebrickable palette IDs: no resolved variants exist.
    assert all(c["colorId"] is None and c["unresolved"] for p in body["parts"] for c in p["colors"])
    assert [(c["externalId"], c["quantity"]) for c in by_id["3001"]["colors"]] == [("1", 40), ("86", 19)]


def test_bricklink_color_zero_or_missing_is_no_color(client):
    response = _upload(
        client,
        "nocolor.xml",
        "<INVENTORY><ITEM><ITEMTYPE>P</ITEMTYPE><ITEMID>3001</ITEMID><COLOR>0</COLOR><MINQTY>2</MINQTY></ITEM>"
        "<ITEM><ITEMTYPE>P</ITEMTYPE><ITEMID>3001</ITEMID><MINQTY>3</MINQTY></ITEM></INVENTORY>",
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["parts"][0]["quantity"] == 5
    assert body["parts"][0]["colors"] == []
    assert body["report"]["unresolvedColorRows"] == 0


def test_bricklink_resolution_rules(client):
    assert set_import._resolve_bricklink("3020a") == "3020"  # flagged import ID
    assert set_import._resolve_bricklink("3020b") == "3020"  # single unflagged mapping
    assert set_import._resolve_bricklink("ambig") is None  # two unflagged candidates
    assert set_import._resolve_bricklink("3001") == "3001"
    assert set_import._resolve_bricklink("missing") is None


def test_bricklink_xml_with_bsx_style_fields(client):
    bsx = (
        "<BrickStoreXML><Inventory>"
        "<Item><ItemTypeID>P</ItemTypeID><ItemID>3024</ItemID><ColorID>5</ColorID><Qty>3</Qty></Item>"
        "<Item><ItemTypeID>P</ItemTypeID><ItemID>3024</ItemID><ColorID>5</ColorID><Qty>2</Qty><Extra>Y</Extra></Item>"
        "</Inventory></BrickStoreXML>"
    )
    response = _upload(client, "brickstore.bsx", bsx)
    assert response.status_code == 200, response.text
    report = response.json()["report"]
    assert report["format"] == "BrickStore BSX"
    assert report["spareRowsSkipped"] == 1
    assert [(p["partId"], p["quantity"]) for p in response.json()["parts"]] == [("3024", 3)]
    assert response.json()["parts"][0]["colors"][0]["externalId"] == "5"
    assert response.json()["parts"][0]["colors"][0]["quantity"] == 3


def test_pick_a_brick_csv_resolves_elements(client):
    csv_text = "elementId,quantity\n6317345,40\n6210269,5\n6210269,2\n1234567,1\nabc,1\n"
    response = _upload(client, "lego_pab.csv", csv_text)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["report"]["format"] == "LEGO Pick-a-Brick CSV"
    assert body["report"]["unmatchedIds"] == ["1234567"]
    assert body["report"]["invalidRows"] == 1
    assert [(p["partId"], p["quantity"]) for p in body["parts"]] == [("3001", 40), ("3024", 7)]
    by_part = {p["partId"]: p for p in body["parts"]}
    assert [(c["colorId"], c["colorName"], c["rgb"], c["quantity"]) for c in by_part["3001"]["colors"]] == [
        (4, "Red", "C91A09", 40)
    ]
    assert [(c["colorId"], c["quantity"]) for c in by_part["3024"]["colors"]] == [(5, 7)]
    assert by_part["3024"]["colors"][0]["colorName"] == "Dark Tan"
    assert body["report"]["unresolvedColorRows"] == 0


def test_pick_a_brick_element_without_color_keeps_total_but_no_variant(client):
    response = _upload(client, "pab.csv", "elementId,quantity\n6210270,4\n6210269,1\n")
    assert response.status_code == 200, response.text
    part = response.json()["parts"][0]
    assert (part["partId"], part["quantity"]) == ("3024", 5)
    assert [(c["colorId"], c["quantity"]) for c in part["colors"]] == [(5, 1)]


def test_pick_a_brick_csv_header_is_case_insensitive(client):
    response = _upload(client, "pab.csv", "ElementID,Quantity\r\n6210269,1\r\n")
    assert response.status_code == 200, response.text
    assert response.json()["parts"][0]["partId"] == "3024"


def test_rebrickable_csv_is_rejected_with_guidance(client):
    response = _upload(client, "inv.csv", "Part,Color,Quantity\n3001,4,1\n")
    assert response.status_code == 422
    assert "browser" in response.json()["detail"]


def test_unknown_xml_and_csv_are_rejected(client):
    assert _upload(client, "x.xml", "<html><body/></html>").status_code == 422
    assert _upload(client, "x.csv", "foo,bar\n1,2\n").status_code == 422


def test_doctype_is_rejected(client):
    payload = '<!DOCTYPE INVENTORY [<!ENTITY a "aaaa">]><INVENTORY><ITEM><ITEMTYPE>P</ITEMTYPE><ITEMID>&a;</ITEMID></ITEM></INVENTORY>'
    response = _upload(client, "bomb.xml", payload)
    assert response.status_code == 422
    assert "DOCTYPE" in response.json()["detail"]


def test_empty_and_oversize_files(client, monkeypatch):
    assert _upload(client, "empty.csv", "   \n").status_code == 422
    monkeypatch.setattr(set_import, "MAX_IMPORT_BYTES", 16)
    response = _upload(client, "big.csv", "elementId,quantity\n" + "6210269,1\n" * 4)
    assert response.status_code == 413


def test_requires_member(client, monkeypatch):
    monkeypatch.setattr(set_import, "optional_member", lambda request: None)
    response = _upload(client, "pab.csv", "elementId,quantity\n6210269,1\n")
    assert response.status_code == 401


def test_missing_data_files_return_503(client, monkeypatch, tmp_path):
    monkeypatch.setattr(set_import, "REBRICKABLE_ELEMENTS", tmp_path / "absent.csv.gz")
    set_import._element_map.cache_clear()
    response = _upload(client, "pab.csv", "elementId,quantity\n6210269,1\n")
    assert response.status_code == 503
    set_import._element_map.cache_clear()


def test_zero_rows_is_a_format_error(client):
    response = _upload(client, "empty.bsx", "<BrickStoreXML><Inventory></Inventory></BrickStoreXML>")
    assert response.status_code == 422
