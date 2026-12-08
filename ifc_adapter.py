from __future__ import annotations

import re
from typing import Any


try:
    import ifcopenshell
    import ifcopenshell.geom
    import ifcopenshell.util.element as element_util
    import ifcopenshell.util.placement as placement_util
    import ifcopenshell.util.unit as unit_util
    _test_file = ifcopenshell.file(schema="IFC4")
    del _test_file
    HAS_IFCOPENSHALL = True
except ImportError:
    HAS_IFCOPENSHALL = False


IFC_CLASS_MAP: dict[str, tuple[str, str]] = {
    "IFCPIPESEGMENT": ("Piping", "pipe"),
    "IFCFLOWSEGMENT": ("Piping", "pipe"),
    "IFCPIPEFITTING": ("Piping", "pipe"),
    "IFCFLOWFITTING": ("Piping", "pipe"),
    "IFCVALVE": ("Piping", "valve"),
    "IFCFLOWCONTROLLER": ("Piping", "valve"),
    "IFCPUMP": ("Mechanical", "pump"),
    "IFCFLOWMOVINGDEVICE": ("Mechanical", "pump"),
    "IFCTANK": ("Mechanical", "tank"),
    "IFCFLOWSTORAGEDEVICE": ("Mechanical", "tank"),
    "IFCBOILER": ("Mechanical", "tank"),
    "IFCHEATEXCHANGER": ("Mechanical", "tank"),
    "IFCUNITARYEQUIPMENT": ("Mechanical", "tank"),
    "IFCBEAM": ("Structural", "beam"),
    "IFCCOLUMN": ("Structural", "beam"),
    "IFCMEMBER": ("Structural", "beam"),
    "IFCPLATE": ("Structural", "beam"),
    "IFCFOOTING": ("Structural", "beam"),
    "IFCSLAB": ("Structural", "beam"),
}


def _parse_numeric(value: Any) -> int | float | Any:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return int(value) if float(value).is_integer() else round(float(value), 3)
    if isinstance(value, str):
        cleaned = value.strip().lower().replace("bar", "").strip()
        try:
            num = float(cleaned)
            return int(num) if num.is_integer() else round(num, 3)
        except ValueError:
            return value.strip()
    return value


def _build_connectivity(assets: list[dict[str, Any]], port_edges: list[tuple[str, str]]) -> None:
    asset_map = {a["id"]: a for a in assets}

    for src, dst in port_edges:
        if src in asset_map and dst in asset_map and src != dst:
            if dst not in asset_map[src]["connected_to"]:
                asset_map[src]["connected_to"].append(dst)

    if any(a["connected_to"] for a in assets):
        return

    flow_assets = [a for a in assets if a["discipline"] in {"Piping", "Mechanical"}]
    tolerance = 0.25
    for i, first in enumerate(flow_assets):
        for second in flow_assets[i + 1 :]:
            touching = all(
                abs(first["position"][axis] - second["position"][axis])
                <= (first["size"][axis] + second["size"][axis]) / 2.0 + tolerance
                for axis in range(3)
            )
            if not touching:
                continue
            priority = {"tank": 0, "pump": 1, "pipe": 2, "valve": 2}
            first_key = (priority.get(first["type"], 3), first["position"][0], first["position"][1])
            second_key = (priority.get(second["type"], 3), second["position"][0], second["position"][1])
            upstream, downstream = (first, second) if first_key <= second_key else (second, first)
            if downstream["id"] not in upstream["connected_to"]:
                upstream["connected_to"].append(downstream["id"])


# ---------------------------------------------------------------------------
# Primary Engine: IfcOpenShell
# ---------------------------------------------------------------------------

def _extract_material_ifc(elem: Any) -> str | None:
    mat = element_util.get_material(elem)
    if not mat:
        return None
    if hasattr(mat, "Name") and mat.Name:
        return str(mat.Name)
    if hasattr(mat, "ForLayerSet") and mat.ForLayerSet:
        layers = getattr(mat.ForLayerSet, "MaterialLayers", []) or []
        names = [l.Material.Name for l in layers if getattr(l, "Material", None) and l.Material.Name]
        if names:
            return " / ".join(names)
    if hasattr(mat, "MaterialConstituents") and mat.MaterialConstituents:
        names = [c.Material.Name for c in mat.MaterialConstituents if getattr(c, "Material", None) and c.Material.Name]
        if names:
            return " / ".join(names)
    return None


def _extract_metadata_ifc(elem: Any) -> dict[str, Any]:
    raw_psets = element_util.get_psets(elem)
    flat_props: dict[str, Any] = {}
    for _, props in raw_psets.items():
        if not isinstance(props, dict):
            continue
        for key, val in props.items():
            if key == "id" or val is None or val == "":
                continue
            flat_props[key] = val

    def pick(*candidates: str) -> Any:
        lower_map = {k.lower(): v for k, v in flat_props.items()}
        for cand in candidates:
            if cand.lower() in lower_map:
                return lower_map[cand.lower()]
        return None

    material = _extract_material_ifc(elem) or pick("material", "mat", "piping_material")
    pressure_raw = pick(
        "pressure_rating_bar",
        "pressurerating",
        "nominalpressure",
        "workingpressure",
        "designpressure",
        "pressure",
    )
    rev_status = pick("rev_status", "revision", "status", "rev", "issue_status")
    vendor = pick("vendor", "manufacturer", "supplier")

    metadata: dict[str, Any] = {
        "material": str(material) if material else "Unspecified",
        "pressure_rating_bar": _parse_numeric(pressure_raw) if pressure_raw is not None else None,
        "rev_status": str(rev_status).strip() if rev_status else None,
        "vendor": str(vendor) if vendor else "Unspecified",
    }

    for extra_key in ("LineNumber", "NominalDiameter", "PipeClass", "SystemName"):
        val = pick(extra_key)
        if val is not None:
            metadata[extra_key.lower()] = val

    return metadata


def _extract_world_aabb_ifc(elem: Any, geom_settings: Any, unit_scale: float) -> tuple[list[float], list[float]]:
    try:
        shape = ifcopenshell.geom.create_shape(geom_settings, elem)
        verts = shape.geometry.verts
        if verts and len(verts) >= 3:
            xs, ys, zs = verts[0::3], verts[1::3], verts[2::3]
            center = [
                round((min(xs) + max(xs)) / 2.0, 3),
                round((min(ys) + max(ys)) / 2.0, 3),
                round((min(zs) + max(zs)) / 2.0, 3),
            ]
            size = [
                round(max(max(xs) - min(xs), 0.08), 3),
                round(max(max(ys) - min(ys), 0.08), 3),
                round(max(max(zs) - min(zs), 0.08), 3),
            ]
            return center, size
    except Exception:
        pass

    coords = [0.0, 0.0, 0.0]
    if getattr(elem, "ObjectPlacement", None):
        try:
            matrix = placement_util.get_local_placement(elem.ObjectPlacement)
            coords = [
                round(float(matrix[0][3]) * unit_scale, 3),
                round(float(matrix[1][3]) * unit_scale, 3),
                round(float(matrix[2][3]) * unit_scale, 3),
            ]
        except Exception:
            pass
    return coords, [0.6, 0.6, 0.6]


def _parse_with_ifcopenshell(ifc_bytes: bytes) -> dict[str, Any]:
    text = ifc_bytes.decode("utf-8", errors="ignore")
    model = ifcopenshell.file.from_string(text)

    try:
        unit_scale = float(unit_util.calculate_unit_scale(model))
    except Exception:
        unit_scale = 1.0

    geom_settings = ifcopenshell.geom.settings()
    try:
        geom_settings.set("use-world-coords", True)
    except Exception:
        geom_settings.set(geom_settings.USE_WORLD_COORDS, True)

    assets: list[dict[str, Any]] = []
    guid_to_asset_id: dict[str, str] = {}
    used_ids: set[str] = set()

    for ifc_class, (discipline, asset_type) in IFC_CLASS_MAP.items():
        try:
            elements = model.by_type(ifc_class, include_subtypes=False)
        except RuntimeError:
            continue

        for elem in elements:
            raw_tag = getattr(elem, "Tag", None) or getattr(elem, "Name", None) or elem.GlobalId[:8]
            clean_id = str(raw_tag).strip().upper().replace(" ", "-")
            if clean_id in used_ids:
                clean_id = f"{clean_id}-{elem.GlobalId[:4].upper()}"
            used_ids.add(clean_id)
            guid_to_asset_id[elem.GlobalId] = clean_id

            position, size = _extract_world_aabb_ifc(elem, geom_settings, unit_scale)
            metadata = _extract_metadata_ifc(elem)

            assets.append(
                {
                    "id": clean_id,
                    "ifc_guid": elem.GlobalId,
                    "ifc_class": elem.is_a(),
                    "name": str(elem.Name) if getattr(elem, "Name", None) else f"{ifc_class} ({clean_id})",
                    "discipline": discipline,
                    "type": asset_type,
                    "position": position,
                    "size": size,
                    "bim_metadata": metadata,
                    "connected_to": [],
                }
            )

    port_edges: list[tuple[str, str]] = []
    try:
        for rel in model.by_type("IfcRelConnectsPorts"):
            p1 = getattr(rel, "RelatingPort", None)
            p2 = getattr(rel, "RelatedPort", None)
            e1 = getattr(p1, "ContainedIn", None)
            e2 = getattr(p2, "ContainedIn", None)
            if e1 and e2:
                obj1 = getattr(e1, "RelatedElement", None) or getattr(e1, "RelatingObject", None)
                obj2 = getattr(e2, "RelatedElement", None) or getattr(e2, "RelatingObject", None)
                if obj1 and obj2 and obj1.GlobalId in guid_to_asset_id and obj2.GlobalId in guid_to_asset_id:
                    port_edges.append((guid_to_asset_id[obj1.GlobalId], guid_to_asset_id[obj2.GlobalId]))
    except Exception:
        pass

    _build_connectivity(assets, port_edges)
    return {"schema": model.schema, "unit_scale_to_m": unit_scale, "assets": assets}


# ---------------------------------------------------------------------------
# Fallback Engine: Pure-Python STEP Text Parser (when native DLLs are blocked)
# ---------------------------------------------------------------------------

_STEP_ENTITY_RE = re.compile(r"(?:^|(?<=;))\s*#(\d+)\s*=\s*([A-Z0-9_]+)\s*\((.*?)\)\s*;", re.DOTALL)
_STEP_STR_RE = re.compile(r"'((?:[^']|'')*)'")
_STEP_REF_RE = re.compile(r"#(\d+)")


def _split_top_level_args(raw: str) -> list[str]:
    args: list[str] = []
    buf: list[str] = []
    depth = 0
    in_str = False
    i = 0
    while i < len(raw):
        ch = raw[i]
        if ch == "'" and (i == 0 or raw[i - 1] != "\\"):
            if in_str and i + 1 < len(raw) and raw[i + 1] == "'":
                buf.append("''")
                i += 2
                continue
            in_str = not in_str
        elif not in_str:
            if ch in "([":
                depth += 1
            elif ch in ")]":
                depth -= 1
            elif ch == "," and depth == 0:
                args.append("".join(buf).strip())
                buf = []
                i += 1
                continue
        buf.append(ch)
        i += 1
    if buf:
        args.append("".join(buf).strip())
    return args


def _unquote(val: str) -> str | None:
    val = val.strip()
    if not val or val == "$" or val == "*":
        return None
    if val.startswith("'") and val.endswith("'") and len(val) >= 2:
        return val[1:-1].replace("''", "'")
    return val


def _parse_with_step_fallback(ifc_bytes: bytes) -> dict[str, Any]:
    text = ifc_bytes.decode("utf-8", errors="ignore")
    schema_match = re.search(r"FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'", text)
    schema = schema_match.group(1) if schema_match else "IFC4-STEP-Fallback"

    entities: dict[str, tuple[str, str]] = {}
    for match in _STEP_ENTITY_RE.finditer(text):
        eid, etype, body = match.group(1), match.group(2).upper(), match.group(3)
        entities[eid] = (etype, body)

    # Map CartesianPoint -> (x, y, z)
    points: dict[str, list[float]] = {}
    for eid, (etype, body) in entities.items():
        if etype == "IFCCARTESIANPOINT":
            coords_match = re.search(r"\(\s*([^)]+)\s*\)", body)
            if coords_match:
                nums: list[float] = []
                for token in coords_match.group(1).split(","):
                    try:
                        nums.append(float(token.strip()))
                    except ValueError:
                        pass
                while len(nums) < 3:
                    nums.append(0.0)
                points[eid] = nums[:3]

    # Map Axis2Placement3D -> location [x, y, z]
    placements: dict[str, list[float]] = {}
    for eid, (etype, body) in entities.items():
        if etype == "IFCAXIS2PLACEMENT3D":
            args = _split_top_level_args(body)
            if args:
                pt_ref = _STEP_REF_RE.search(args[0])
                if pt_ref and pt_ref.group(1) in points:
                    placements[eid] = list(points[pt_ref.group(1)])

    # Map RectangleProfileDef -> (xdim, ydim)
    profiles: dict[str, tuple[float, float]] = {}
    for eid, (etype, body) in entities.items():
        if etype == "IFCRECTANGLEPROFILEDEF":
            args = _split_top_level_args(body)
            if len(args) >= 4:
                try:
                    profiles[eid] = (float(args[2].strip()), float(args[3].strip()))
                except ValueError:
                    pass

    # Map ExtrudedAreaSolid -> (center_xyz, size_xyz)
    solids: dict[str, tuple[list[float], list[float]]] = {}
    for eid, (etype, body) in entities.items():
        if etype == "IFCEXTRUDEDAREASOLID":
            args = _split_top_level_args(body)
            if len(args) >= 4:
                prof_m = _STEP_REF_RE.search(args[0])
                pos_m = _STEP_REF_RE.search(args[1])
                try:
                    depth = float(args[3].strip())
                except ValueError:
                    depth = 0.6
                dx, dy = profiles.get(prof_m.group(1), (0.6, 0.6)) if prof_m else (0.6, 0.6)
                lx, ly, lz = placements.get(pos_m.group(1), [0.0, 0.0, 0.0]) if pos_m else [0.0, 0.0, 0.0]
                solids[eid] = (
                    [round(lx, 3), round(ly, 3), round(lz + depth / 2.0, 3)],
                    [round(max(dx, 0.08), 3), round(max(dy, 0.08), 3), round(max(depth, 0.08), 3)],
                )

    # Map ShapeRepresentation -> (center_xyz, size_xyz)
    shape_reps: dict[str, tuple[list[float], list[float]]] = {}
    for eid, (etype, body) in entities.items():
        if etype == "IFCSHAPEREPRESENTATION":
            args = _split_top_level_args(body)
            if len(args) >= 4:
                for ref in _STEP_REF_RE.findall(args[3]):
                    if ref in solids:
                        shape_reps[eid] = solids[ref]
                        break

    # Map ProductDefinitionShape -> (center_xyz, size_xyz)
    prod_shapes: dict[str, tuple[list[float], list[float]]] = {}
    for eid, (etype, body) in entities.items():
        if etype == "IFCPRODUCTDEFINITIONSHAPE":
            args = _split_top_level_args(body)
            if len(args) >= 3:
                for ref in _STEP_REF_RE.findall(args[2]):
                    if ref in shape_reps:
                        prod_shapes[eid] = shape_reps[ref]
                        break

    # Parse PropertyValues & PropertySets
    prop_values: dict[str, tuple[str, Any]] = {}
    for eid, (etype, body) in entities.items():
        if etype == "IFCPROPERTYSINGLEVALUE":
            args = _split_top_level_args(body)
            if len(args) >= 3:
                pname = _unquote(args[0])
                raw_val = args[2].strip()
                pval: Any = _unquote(raw_val)
                if pval is None and raw_val not in ("$", "*"):
                    inner = re.search(r"\(\s*([^)]+)\s*\)", raw_val)
                    pval = _parse_numeric(_unquote(inner.group(1)) if inner else raw_val)
                else:
                    pval = _parse_numeric(pval)
                if pname:
                    prop_values[eid] = (pname, pval)

    psets_by_eid: dict[str, dict[str, Any]] = {}
    for eid, (etype, body) in entities.items():
        if etype == "IFCPROPERTYSET":
            args = _split_top_level_args(body)
            if len(args) >= 5:
                merged: dict[str, Any] = {}
                for ref in _STEP_REF_RE.findall(args[4]):
                    if ref in prop_values:
                        k, v = prop_values[ref]
                        merged[k] = v
                psets_by_eid[eid] = merged

    # Parse Material names
    materials_by_eid: dict[str, str] = {}
    for eid, (etype, body) in entities.items():
        if etype == "IFCMATERIAL":
            args = _split_top_level_args(body)
            if args:
                mname = _unquote(args[0])
                if mname:
                    materials_by_eid[eid] = mname

    # Map relationships: RelDefinesByProperties, RelAssociatesMaterial
    product_props: dict[str, dict[str, Any]] = {}
    product_mats: dict[str, str] = {}
    for _, (etype, body) in entities.items():
        args = _split_top_level_args(body)
        if etype == "IFCRELDEFINESBYPROPERTIES" and len(args) >= 6:
            related_objs = _STEP_REF_RE.findall(args[4])
            pset_m = _STEP_REF_RE.search(args[5])
            if pset_m and pset_m.group(1) in psets_by_eid:
                for obj_eid in related_objs:
                    product_props.setdefault(obj_eid, {}).update(psets_by_eid[pset_m.group(1)])
        elif etype == "IFCRELASSOCIATESMATERIAL" and len(args) >= 6:
            related_objs = _STEP_REF_RE.findall(args[4])
            mat_refs = _STEP_REF_RE.findall(args[5])
            mat_name = next((materials_by_eid[r] for r in mat_refs if r in materials_by_eid), None)
            if mat_name:
                for obj_eid in related_objs:
                    product_mats[obj_eid] = mat_name

    assets: list[dict[str, Any]] = []
    used_ids: set[str] = set()

    for eid, (etype, body) in entities.items():
        if etype not in IFC_CLASS_MAP:
            continue
        discipline, asset_type = IFC_CLASS_MAP[etype]
        args = _split_top_level_args(body)

        guid = _unquote(args[0]) if len(args) > 0 else f"STEP-{eid}"
        name = _unquote(args[2]) if len(args) > 2 else f"{etype} #{eid}"
        rep_ref = _STEP_REF_RE.search(args[6]) if len(args) > 6 else None
        tag_val = _unquote(args[7]) if len(args) > 7 else None

        raw_tag = tag_val or name or guid or eid
        clean_id = str(raw_tag).strip().upper().replace(" ", "-")
        if clean_id in used_ids:
            clean_id = f"{clean_id}-{eid}"
        used_ids.add(clean_id)

        position, size = prod_shapes.get(rep_ref.group(1), ([0.0, 0.0, 0.0], [0.6, 0.6, 0.6])) if rep_ref else ([0.0, 0.0, 0.0], [0.6, 0.6, 0.6])

        raw_p = product_props.get(eid, {})
        lower_p = {k.lower(): v for k, v in raw_p.items()}

        def pick(*keys: str) -> Any:
            for k in keys:
                if k.lower() in lower_p:
                    return lower_p[k.lower()]
            return None

        material = product_mats.get(eid) or pick("material", "mat", "piping_material")
        pressure_raw = pick("pressure_rating_bar", "pressurerating", "nominalpressure", "pressure")
        rev_status = pick("rev_status", "revision", "status", "rev")
        vendor = pick("vendor", "manufacturer", "supplier")

        metadata: dict[str, Any] = {
            "material": str(material) if material else "Unspecified",
            "pressure_rating_bar": _parse_numeric(pressure_raw) if pressure_raw is not None else None,
            "rev_status": str(rev_status).strip() if rev_status else None,
            "vendor": str(vendor) if vendor else "Unspecified",
        }
        for extra_key in ("LineNumber", "NominalDiameter", "PipeClass", "SystemName"):
            val = pick(extra_key)
            if val is not None:
                metadata[extra_key.lower()] = val

        assets.append(
            {
                "id": clean_id,
                "ifc_guid": guid or f"STEP-{eid}",
                "ifc_class": etype,
                "name": name or f"{etype} ({clean_id})",
                "discipline": discipline,
                "type": asset_type,
                "position": position,
                "size": size,
                "bim_metadata": metadata,
                "connected_to": [],
            }
        )

    _build_connectivity(assets, [])
    return {"schema": schema, "unit_scale_to_m": 1.0, "assets": assets}


def parse_ifc_bytes(ifc_bytes: bytes) -> dict[str, Any]:
    if HAS_IFCOPENSHALL:
        try:
            return _parse_with_ifcopenshell(ifc_bytes)
        except Exception:
            pass
    return _parse_with_step_fallback(ifc_bytes)