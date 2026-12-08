import csv
import io
import json
import re
from pathlib import Path
from typing import Any

import networkx as nx
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from starlette.datastructures import UploadFile


app = FastAPI(
    title="BIM Coordination, QA/QC Validator & Engineering Copilot",
    description="Mock multidisciplinary plant model, spatial checks, and engineering document validation.",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


ASSETS: list[dict[str, Any]] = [
    {
        "id": "TANK-101",
        "name": "Feedwater Storage Tank",
        "discipline": "Mechanical",
        "type": "tank",
        "position": [0.0, 0.0, 2.0],
        "size": [4.0, 4.0, 4.0],
        "bim_metadata": {
            "material": "Carbon Steel",
            "pressure_rating_bar": 10,
            "rev_status": "IFC",
            "vendor": "Northstar Vessels",
        },
        "connected_to": ["PUMP-102"],
    },
    {
        "id": "PUMP-102",
        "name": "Feedwater Transfer Pump",
        "discipline": "Mechanical",
        "type": "pump",
        "position": [5.0, 5.0, 1.0],
        "size": [2.0, 2.0, 2.0],
        "bim_metadata": {
            "material": "Carbon Steel",
            "pressure_rating_bar": 16,
            "rev_status": "IFC",
            "vendor": "Acme Process",
        },
        "connected_to": ["PIPE-201"],
    },
    {
        "id": "PIPE-201",
        "name": "Pump Discharge Line",
        "discipline": "Piping",
        "type": "pipe",
        "position": [7.0, 5.0, 1.0],
        "size": [2.0, 0.3, 0.3],
        "bim_metadata": {
            "material": "SS316 Stainless Steel",
            "pressure_rating_bar": 16,
            "rev_status": "IFC",
            "vendor": "Alloy Pipe Co",
        },
        "connected_to": ["VALVE-203"],
    },
    {
        "id": "PIPE-202",
        "name": "North Utility Header",
        "discipline": "Piping",
        "type": "pipe",
        "position": [10.0, 0.0, 1.0],
        "size": [4.0, 0.4, 0.4],
        "bim_metadata": {
            "material": "Carbon Steel",
            "pressure_rating_bar": 12,
            "rev_status": "IFC",
            "vendor": "Alloy Pipe Co",
        },
        "connected_to": ["PUMP-103"],
    },
    {
        "id": "BEAM-104",
        "name": "Pipe Rack Cross Beam",
        "discipline": "Structural",
        "type": "beam",
        "position": [10.0, 0.0, 1.0],
        "size": [0.5, 6.0, 0.5],
        "bim_metadata": {
            "material": "Structural Steel",
            "pressure_rating_bar": None,
            "rev_status": "IFC",
            "vendor": "Metro Structures",
        },
        "connected_to": [],
    },
    {
        "id": "VALVE-203",
        "name": "Discharge Isolation Valve",
        "discipline": "Piping",
        "type": "valve",
        "position": [8.5, 5.0, 1.0],
        "size": [0.8, 0.8, 0.8],
        "bim_metadata": {
            "material": "SS316 Stainless Steel",
            "pressure_rating_bar": 16,
            "rev_status": "IFC",
            "vendor": "FlowSafe",
        },
        "connected_to": ["PIPE-202"],
    },
    {
        "id": "BEAM-105",
        "name": "Pipe Rack Longitudinal Beam",
        "discipline": "Structural",
        "type": "beam",
        "position": [15.0, 8.0, 3.0],
        "size": [8.0, 0.4, 0.5],
        "bim_metadata": {
            "material": "Structural Steel",
            "pressure_rating_bar": None,
            "rev_status": "IFC",
            "vendor": "Metro Structures",
        },
        "connected_to": [],
    },
    {
        "id": "PUMP-103",
        "name": "Utility Booster Pump",
        "discipline": "Mechanical",
        "type": "pump",
        "position": [14.0, 0.0, 1.0],
        "size": [2.0, 2.0, 2.0],
        "bim_metadata": {
            "material": "Ductile Iron",
            "pressure_rating_bar": 12,
            "rev_status": "IFC",
            "vendor": "Acme Process",
        },
        "connected_to": ["TANK-106"],
    },
    {
        "id": "TANK-106",
        "name": "Utility Surge Vessel",
        "discipline": "Mechanical",
        "type": "tank",
        "position": [19.0, 0.0, 2.0],
        "size": [3.0, 3.0, 4.0],
        "bim_metadata": {
            "material": "Carbon Steel",
            "pressure_rating_bar": 12,
            "rev_status": "IFC",
            "vendor": "Northstar Vessels",
        },
        "connected_to": ["PIPE-204"],
    },
    {
        "id": "PIPE-204",
        "name": "Surge Vessel Return Line",
        "discipline": "Piping",
        "type": "pipe",
        "position": [23.0, 0.0, 1.0],
        "size": [3.0, 0.3, 0.3],
        "bim_metadata": {
            "material": "Carbon Steel",
            "pressure_rating_bar": 12,
            "rev_status": "IFC",
            "vendor": "Alloy Pipe Co",
        },
        "connected_to": [],
    },
]

ASSET_BY_ID = {asset["id"]: asset for asset in ASSETS}

ENGINEERING_SPECS: dict[str, dict[str, Any]] = {
    "PUMP-102": {
        "material": "SS316 Stainless Steel",
        "pressure_rating_bar": 16,
        "rev_status": "IFC",
        "vendor": "Acme Process",
    }
}

MAX_DOCUMENT_BYTES = 2 * 1024 * 1024
TAG_PATTERN = re.compile(r"\b[A-Z][A-Z0-9]*-\d+\b", re.IGNORECASE)
SPEC_PATTERN = re.compile(
    r"\b(material|pressure_rating_bar|rev_status|vendor)\b\s*[:=]\s*([^,;\r\n]+)",
    re.IGNORECASE,
)


class CopilotRequest(BaseModel):
    asset_id: str = Field(min_length=1)
    question: str = Field(min_length=1)


def get_asset(asset_id: str) -> dict[str, Any]:
    asset = ASSET_BY_ID.get(asset_id.upper())
    if asset is None:
        raise HTTPException(status_code=404, detail=f"Unknown BIM asset: {asset_id}")
    return asset


def detect_clashes() -> list[dict[str, Any]]:
    clashes = []
    for index, first in enumerate(ASSETS):
        for second in ASSETS[index + 1 :]:
            if first["discipline"] == second["discipline"]:
                continue
            overlaps = [
                (first["size"][axis] + second["size"][axis]) / 2
                - abs(first["position"][axis] - second["position"][axis])
                for axis in range(3)
            ]
            if all(overlap > 0 for overlap in overlaps):
                overlap_volume = overlaps[0] * overlaps[1] * overlaps[2]
                smaller_volume = min(
                    first["size"][0] * first["size"][1] * first["size"][2],
                    second["size"][0] * second["size"][1] * second["size"][2],
                )
                clashes.append(
                    {
                        "asset_ids": [first["id"], second["id"]],
                        "assets": [
                            {"id": first["id"], "name": first["name"]},
                            {"id": second["id"], "name": second["name"]},
                        ],
                        "disciplines": [first["discipline"], second["discipline"]],
                        "severity": "High"
                        if overlap_volume / smaller_volume >= 0.2
                        else "Medium",
                        "overlap_dimensions": [round(value, 3) for value in overlaps],
                    }
                )
    return clashes


def validate_asset_metadata() -> list[dict[str, Any]]:
    issues = []
    for asset in ASSETS:
        asset_id = asset["id"]
        metadata = asset["bim_metadata"]
        specification = ENGINEERING_SPECS.get(asset_id, {})
        for field, expected_value in specification.items():
            actual_value = metadata.get(field)
            if actual_value != expected_value:
                issues.append(
                    {
                        "asset_id": asset_id,
                        "field": field,
                        "issue": "metadata_mismatch",
                        "model_value": actual_value,
                        "spec_value": expected_value,
                    }
                )
        if not str(metadata.get("rev_status") or "").strip():
            issues.append(
                {
                    "asset_id": asset_id,
                    "field": "rev_status",
                    "issue": "missing_revision_tag",
                    "model_value": metadata.get("rev_status"),
                    "spec_value": specification.get("rev_status"),
                }
            )
    return issues


def build_dependency_graph() -> nx.DiGraph:
    graph = nx.DiGraph()
    graph.add_nodes_from(ASSET_BY_ID)
    for asset in ASSETS:
        for downstream_id in asset["connected_to"]:
            graph.add_edge(asset["id"], downstream_id)
    return graph


def parse_document_text(text: str) -> dict[str, dict[str, Any]]:
    extracted: dict[str, dict[str, Any]] = {}

    def add_specs(asset_id: str, values: dict[str, Any]) -> None:
        entry = extracted.setdefault(asset_id.upper(), {})
        entry.update({key: value for key, value in values.items() if value != ""})

    rows = iter(csv.reader(text.splitlines()))
    for row in rows:
        if not row:
            continue
        cells = [cell.strip() for cell in row]
        first_cell = cells[0].upper()
        if first_cell in {"ASSET_ID", "EQUIPMENT_TAG", "TAG", "ID"}:
            headers = [cell.lower() for cell in cells]
            for data_row in rows:
                if data_row and data_row[0].strip().upper() in ASSET_BY_ID:
                    add_specs(
                        data_row[0].strip(),
                        {
                            headers[index]: value.strip()
                            for index, value in enumerate(data_row[1:], start=1)
                            if index < len(headers)
                            and headers[index]
                            in {"material", "pressure_rating_bar", "rev_status", "vendor"}
                        },
                    )
            break
        tags = TAG_PATTERN.findall(" ".join(cells))
        if not tags:
            continue
        asset_id = tags[0].upper()
        values: dict[str, Any] = {}
        if len(cells) >= 3 and cells[1].lower() in {
            "material",
            "pressure_rating_bar",
            "rev_status",
            "vendor",
        }:
            values[cells[1].lower()] = cells[2]
        for key, value in SPEC_PATTERN.findall(" ".join(cells)):
            normalized_key = key.lower()
            normalized_value: Any = value.strip()
            if normalized_key == "pressure_rating_bar":
                try:
                    normalized_value = float(normalized_value)
                    if normalized_value.is_integer():
                        normalized_value = int(normalized_value)
                except ValueError:
                    pass
            values[normalized_key] = normalized_value
        add_specs(asset_id, values)
    return extracted


def validate_extracted_specs(
    extracted: dict[str, dict[str, Any]],
) -> list[dict[str, Any]]:
    results = []
    for asset_id, specs in extracted.items():
        asset = ASSET_BY_ID.get(asset_id)
        if asset is None:
            results.append(
                {
                    "asset_id": asset_id,
                    "specs": specs,
                    "found_in_model": False,
                    "status": "unknown_asset",
                    "mismatches": [],
                }
            )
            continue
        metadata = asset["bim_metadata"]
        mismatches = [
            {
                "field": field,
                "model_value": metadata.get(field),
                "document_value": value,
            }
            for field, value in specs.items()
            if metadata.get(field) != value
        ]
        results.append(
            {
                "asset_id": asset_id,
                "specs": specs,
                "found_in_model": True,
                "status": "mismatch" if mismatches else "match",
                "mismatches": mismatches,
            }
        )
    return results


async def read_document(request: Request) -> str:
    content_type = request.headers.get("content-type", "").lower()
    if "application/json" in content_type:
        try:
            payload = await request.json()
        except (json.JSONDecodeError, UnicodeDecodeError):
            raise HTTPException(status_code=400, detail="Request body is not valid JSON")
        if not isinstance(payload, dict):
            raise HTTPException(status_code=400, detail="JSON body must be an object")
        if payload.get("demo"):
            return "PUMP-102, material, SS316 Stainless Steel"
        text = payload.get("text")
        if not isinstance(text, str):
            raise HTTPException(
                status_code=400,
                detail='Provide JSON {"demo": true} or a string "text" field',
            )
        document = text.encode("utf-8")
    elif "multipart/form-data" in content_type:
        form = await request.form()
        if str(form.get("demo", "")).lower() in {"1", "true", "yes"}:
            return "PUMP-102, material, SS316 Stainless Steel"
        uploaded_file = form.get("file")
        if not isinstance(uploaded_file, UploadFile):
            raise HTTPException(
                status_code=400,
                detail="Upload a file field or provide the demo=true form field",
            )
        document = await uploaded_file.read(MAX_DOCUMENT_BYTES + 1)
    else:
        document = await request.body()

    if len(document) > MAX_DOCUMENT_BYTES:
        raise HTTPException(status_code=413, detail="Document exceeds the 2 MB limit")
    try:
        return document.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise HTTPException(status_code=400, detail="Document must be UTF-8 encoded")


@app.get("/")
def read_index():
    return FileResponse("index.html")

@app.get("/app.js")
def get_app_js():
    return FileResponse("app.js", media_type="application/javascript")



@app.get("/api/plant")
def get_plant() -> dict[str, Any]:
    return {"count": len(ASSETS), "elements": ASSETS}


@app.get("/api/clashes")
def get_clashes() -> dict[str, Any]:
    clashes = detect_clashes()
    return {"count": len(clashes), "clashes": clashes}


@app.get("/api/qa-check")
def get_qa_check() -> dict[str, Any]:
    issues = validate_asset_metadata()
    return {
        "status": "issues_found" if issues else "passed",
        "issue_count": len(issues),
        "checked_assets": len(ASSETS),
        "issues": issues,
    }


@app.get("/api/downstream/{asset_id}")
def get_downstream(asset_id: str) -> dict[str, Any]:
    asset = get_asset(asset_id)
    graph = build_dependency_graph()
    downstream_ids = list(nx.descendants(graph, asset["id"]))
    ordered_ids = [
        node for node in nx.topological_sort(graph) if node in downstream_ids
    ]
    return {
        "asset_id": asset["id"],
        "impacted_count": len(ordered_ids),
        "downstream": [ASSET_BY_ID[node] for node in ordered_ids],
    }


@app.post("/api/extract-doc")
async def extract_document(request: Request) -> dict[str, Any]:
    text = await read_document(request)
    extracted = parse_document_text(text)
    results = validate_extracted_specs(extracted)
    return {
        "equipment_count": len(results),
        "mismatch_count": sum(result["status"] == "mismatch" for result in results),
        "unknown_asset_count": sum(
            result["status"] == "unknown_asset" for result in results
        ),
        "results": results,
    }


@app.post("/api/copilot")
def ask_copilot(payload: CopilotRequest) -> dict[str, Any]:
    asset = get_asset(payload.asset_id)
    asset_id = asset["id"]
    clashes = [
        clash for clash in detect_clashes() if asset_id in clash["asset_ids"]
    ]
    qa_issues = [
        issue for issue in validate_asset_metadata() if issue["asset_id"] == asset_id
    ]
    metadata = asset["bim_metadata"]
    details = (
        f"{asset['name']} ({asset_id}) is a {asset['discipline'].lower()} "
        f"{asset['type']}. BIM material: {metadata.get('material')}; "
        f"pressure rating: {metadata.get('pressure_rating_bar')} bar; "
        f"revision: {metadata.get('rev_status')}; vendor: {metadata.get('vendor')}."
    )
    if clashes:
        clash_summary = "; ".join(
            f"{', '.join(clash['asset_ids'])} ({clash['severity']} severity)"
            for clash in clashes
        )
    else:
        clash_summary = "No cross-discipline AABB clashes are detected for this asset."
    qa_summary = (
        "; ".join(
            f"{issue['field']}: model={issue['model_value']!r}, "
            f"spec={issue['spec_value']!r}"
            for issue in qa_issues
        )
        if qa_issues
        else "No metadata or revision-tag QA/QC issues are recorded for this asset."
    )
    question = payload.question.strip().lower()
    if any(word in question for word in ("downstream", "dependent", "isolate", "close")):
        graph = build_dependency_graph()
        impacted = [
            node
            for node in nx.topological_sort(graph)
            if node in nx.descendants(graph, asset_id)
        ]
        answer = (
            f"{details} Isolating it impacts {len(impacted)} downstream asset(s): "
            f"{', '.join(impacted) if impacted else 'none'}. "
            f"Clash status: {clash_summary} QA/QC: {qa_summary}"
        )
    elif any(word in question for word in ("clash", "collision", "interference")):
        answer = f"{details} {clash_summary} QA/QC: {qa_summary}"
    elif any(word in question for word in ("qa", "quality", "spec", "revision", "material")):
        answer = f"{details} QA/QC: {qa_summary} Clash status: {clash_summary}"
    else:
        answer = f"{details} {clash_summary} QA/QC: {qa_summary}"
    return {
        "asset_id": asset_id,
        "question": payload.question,
        "answer": answer,
        "context": {
            "bim_metadata": metadata,
            "clashes": clashes,
            "qa_issues": qa_issues,
        },
    }
