# PlantOps — 3D BIM Coordination & Engineering QA/QC Platform

> **Live Interactive Demo:** **https://plantops-bim-coordination.onrender.com/**  
> *(Note: Hosted on Render free tier — please allow ~30 seconds for initial server wake-up on first visit.)*


**Tech Stack:** `Python 3.10+` · `FastAPI` · `Three.js (WebGL)` · `NetworkX` · `NumPy` · `Tailwind CSS`

![PlantOps 3D BIM Coordination Viewport](preview.png)

**PlantOps** is a browser-based Digital Engineering prototype built to streamline multidisciplinary 3D spatial coordination, automated engineering specification validation, and downstream process-line impact analysis.

---

## Problem Statement
In large-scale industrial and EPC (Engineering, Procurement, and Construction) workflows, multidisciplinary 3D models (Piping, Mechanical, Structural) and engineering specification sheets are often managed across disconnected tools. Manual cross-checking leads to late-stage spatial clashes, material specification mismatches, and slow impact assessments during line isolations.

## System Architecture

```text
+-----------------------------------+       REST / JSON       +---------------------------------------+

|      3D WebGL CAD Viewport        | <---------------------> |         FastAPI Digital Twin          |
|  (Three.js + Tailwind HUD)        |                         |               Engine                  |
+-----------------------------------+                         +---------------------------------------+

  |                                                             |
  |-- Procedural Multi-Discipline Assemblies                    |-- 3D AABB Spatial Clash Detector
  |-- Raycast Inspection & Camera Fly-To                        |-- Spec-to-BIM QA/QC Diff Engine
  |-- Collision Volume Wireframe Overlay                        |-- NetworkX Directed Impact Graph
  |-- One-Click QA/QC CSV Audit Export                          |-- Context-Aware Engineering Copilot
```

## Core Engineering Capabilities

1. **Multidisciplinary 3D Spatial Clash Detection (AABB)**
   * Evaluates 3D Axis-Aligned Bounding Boxes (`[x, y, z]` extents) across Mechanical, Piping, and Structural assemblies to detect physical hard clashes (`PIPE-202` vs. `BEAM-104`) and renders the exact intersection volume in 3D space.
2. **Automated Spec-to-Model QA/QC Validation**
   * Parses engineering specification documents (`CSV` / raw text) and cross-validates attributes (`material`, `pressure_rating_bar`, `rev_status`) against 3D BIM metadata—flagging discrepancies such as `Carbon Steel` vs. `SS316 Stainless Steel` on `PUMP-102` and exporting audit-ready CSV reports.
3. **Downstream Process Isolation Tracing (`NetworkX`)**
   * Models plant topology as a Directed Acyclic Graph (`DiGraph`), allowing engineers to isolate any upstream tank, pump, or valve and immediately highlight all downstream starved assets in the 3D scene.
4. **Context-Aware Engineering AI Copilot**
   * Grounds natural-language engineering queries in live BIM metadata, active clash diagnostics, and QA/QC validation states for the currently inspected 3D component.

---

## Local Setup & Execution

```bash
git clone https://github.com/PranavMMohite/plantops-bim-coordination
cd plantops-bim-coordination

# Create and activate virtual environment
python -m venv venv
venv\Scripts\activate      # Windows
# source venv/bin/activate # macOS / Linux

# Install dependencies and start server
pip install -r requirements.txt
python -m uvicorn main:app --reload
```

Open **`http://127.0.0.1:8000`** in any modern browser.
