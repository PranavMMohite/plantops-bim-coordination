(() => {
        const palette = {
          Mechanical: 0x38bdf8,
          Piping: 0x34d399,
          Structural: 0x94a3b8,
          selected: 0x10b981,
          clash: 0xef4444,
          qa: 0xa855f7,
          downstream: 0xf59e0b
        };
        const state = {
          assets: [],
          assetById: new Map(),
          rootById: new Map(),
          labelById: new Map(),
          pickMeshes: [],
          selectedId: null,
          highlightMode: null,
          highlightedIds: new Set(),
          clashes: [],
          qaIssues: [],
          downstreamAssets: [],
          extractResults: [],
          renderer: null,
          scene: null,
          camera: null,
          controls: null,
          raycaster: null,
          pointer: null,
          defaultCamera: null,
          flyTarget: null,
          dragOrigin: null,
          clashOverlay: null,
          frameNumber: 0,
          activeTab: "coordination"
        };
        const viewport = document.querySelector("#viewport");
        const labelLayer = document.querySelector("#labels");
        const tooltip = document.querySelector("#hover-tip");
        const issueList = document.querySelector("#issue-list");
        const toast = document.querySelector("#toast");
        let toastTimer;

        async function api(path, options = {}) {
          const response = await fetch(path, options);
          let data;
          try {
            data = await response.json();
          } catch {
            throw new Error(`The API returned an unreadable response (${response.status}).`);
          }
          if (!response.ok) {
            throw new Error(typeof data.detail === "string" ? data.detail : response.statusText || `Request failed (${response.status}).`);
          }
          return data;
        }

        function notify(message, error = false) {
          toast.textContent = message;
          toast.className = `pointer-events-none fixed bottom-4 right-4 z-50 max-w-sm rounded-lg border px-3 py-2 text-[10px] shadow-2xl ${error ? "border-red-500/40 bg-red-950 text-red-200" : "border-slate-700 bg-slate-900 text-slate-200"}`;
          clearTimeout(toastTimer);
          toastTimer = setTimeout(() => { toast.classList.add("hidden"); }, 3500);
        }

        function setConnection(ok, message) {
          const el = document.querySelector("#connection-status");
          el.replaceChildren();
          const dot = document.createElement("span");
          dot.className = `h-1.5 w-1.5 rounded-full ${ok ? "bg-emerald-400" : "bg-red-400"}`;
          el.append(dot, document.createTextNode(message));
          el.className = `flex items-center gap-1.5 rounded-full border px-2 py-1 text-[9px] font-medium ${ok ? "border-emerald-500/20 bg-emerald-500/10 text-emerald-300" : "border-red-500/20 bg-red-500/10 text-red-300"}`;
        }

        function showError(title, error) {
          notify(`${title}: ${error.message || error}`, true);
        }

        function addCadMaterial(asset, colorOverride) {
          const color = colorOverride ?? palette[asset.discipline] ?? 0x94a3b8;
          return new THREE.MeshStandardMaterial({
            color,
            metalness: asset.discipline === "Piping" ? 0.7 : 0.58,
            roughness: asset.discipline === "Piping" ? 0.3 : 0.38,
            envMapIntensity: 0.72
          });
        }

        function addPart(root, asset, geometry, material = addCadMaterial(asset), outlined = true) {
          const mesh = new THREE.Mesh(geometry, material);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          mesh.userData.assetId = asset.id;
          mesh.userData.baseColor = material.color.getHex();
          root.add(mesh);
          state.pickMeshes.push(mesh);
          if (outlined) {
            const edgeGeometry = new THREE.EdgesGeometry(geometry, 28);
            const edgeMaterial = new THREE.LineBasicMaterial({
              color: asset.discipline === "Structural" ? 0xdbeafe : 0xcbd5e1,
              transparent: true,
              opacity: 0.42,
              depthWrite: false
            });
            const edges = new THREE.LineSegments(edgeGeometry, edgeMaterial);
            edges.renderOrder = 3;
            root.add(edges);
          }
          return mesh;
        }

        function orientCylinderToAxis(geometry, axis) {
          if (axis === 0) geometry.rotateZ(Math.PI / 2);
          if (axis === 2) geometry.rotateX(Math.PI / 2);
          return geometry;
        }

        function boxPart(root, asset, size, position, color) {
          const mesh = addPart(root, asset, new THREE.BoxGeometry(size[0], size[1], size[2]), addCadMaterial(asset, color));
          mesh.position.set(position[0], position[1], position[2]);
          return mesh;
        }

        function cylinderPart(root, asset, radiusTop, radiusBottom, length, axis, position, color, segments = 24) {
          const geometry = orientCylinderToAxis(
            new THREE.CylinderGeometry(radiusTop, radiusBottom, length, segments, 1),
            axis
          );
          const mesh = addPart(root, asset, geometry, addCadMaterial(asset, color));
          mesh.position.set(position[0], position[1], position[2]);
          return mesh;
        }

        function createTank(root, asset) {
          const [width, depth, height] = asset.size;
          const radiusX = width * 0.5;
          const radiusY = depth * 0.5;
          const capHeight = Math.min(height * 0.17, Math.min(width, depth) * 0.34);
          const shellHeight = height - capHeight * 2;
          const shell = new THREE.CylinderGeometry(1, 1, shellHeight, 32, 1);
          shell.rotateX(Math.PI / 2);
          shell.scale(radiusX, radiusY, 1);
          addPart(root, asset, shell, addCadMaterial(asset, 0x7d9baa));

          const capShape = new THREE.SphereGeometry(1, 28, 14, 0, Math.PI * 2, 0, Math.PI / 2);
          const topCap = capShape.clone();
          topCap.rotateX(Math.PI / 2);
          topCap.scale(radiusX, radiusY, capHeight);
          const topMesh = addPart(root, asset, topCap, addCadMaterial(asset, 0x95acb8));
          topMesh.position.z = shellHeight / 2;

          const bottomCap = capShape.clone();
          bottomCap.rotateX(-Math.PI / 2);
          bottomCap.scale(radiusX, radiusY, capHeight);
          const bottomMesh = addPart(root, asset, bottomCap, addCadMaterial(asset, 0x738a98));
          bottomMesh.position.z = -shellHeight / 2;
          capShape.dispose();

          const legRadius = Math.max(Math.min(width, depth) * 0.045, 0.055);
          const legHeight = Math.min(height * 0.2, height * 0.28);
          for (const xSign of [-1, 1]) {
            for (const ySign of [-1, 1]) {
              const x = xSign * width * 0.34;
              const y = ySign * depth * 0.34;
              cylinderPart(root, asset, legRadius, legRadius, legHeight, 2, [x, y, -height / 2 + legHeight / 2], 0x596c78, 12);
              boxPart(root, asset, [legRadius * 3, legRadius * 3, legRadius * 0.55], [x, y, -height / 2 + legRadius * 0.25], 0x43535d);
            }
          }
          const nozzleRadius = Math.max(Math.min(width, depth) * 0.075, 0.08);
          cylinderPart(root, asset, nozzleRadius, nozzleRadius, height * 0.12, 2, [0, 0, height * 0.45], 0x475e6c, 18);
        }

        function createPipe(root, asset) {
          const dimensions = asset.size;
          const axis = dimensions.indexOf(Math.max(...dimensions));
          const length = dimensions[axis];
          const minor = Math.min(...dimensions.filter((_, index) => index !== axis));
          const pipeRadius = minor * 0.34;
          const flangeRadius = minor * 0.5;
          const flangeThickness = Math.min(length * 0.055, minor * 0.24);
          const bodyLength = Math.max(length - flangeThickness * 2, length * 0.72);
          cylinderPart(root, asset, pipeRadius, pipeRadius, bodyLength, axis, [0, 0, 0], 0x91a7b5, 24);
          const perpendicular = [0, 1, 2].filter(index => index !== axis);
          for (const sign of [-1, 1]) {
            const center = [0, 0, 0];
            center[axis] = sign * (length / 2 - flangeThickness / 2);
            cylinderPart(root, asset, flangeRadius, flangeRadius, flangeThickness, axis, center, 0xb8c5cc, 24);
            const ringGeometry = new THREE.TorusGeometry(flangeRadius * 0.74, Math.max(minor * 0.055, 0.018), 8, 24);
            if (axis === 0) ringGeometry.rotateY(Math.PI / 2);
            if (axis === 1) ringGeometry.rotateX(Math.PI / 2);
            const ring = addPart(root, asset, ringGeometry, new THREE.MeshStandardMaterial({ color: 0x475866, metalness: 0.75, roughness: 0.28 }));
            ring.position.set(center[0], center[1], center[2]);
            for (let bolt = 0; bolt < 6; bolt += 1) {
              const angle = (Math.PI * 2 * bolt) / 6;
              const boltPosition = [...center];
              boltPosition[perpendicular[0]] += Math.cos(angle) * flangeRadius * 0.78;
              boltPosition[perpendicular[1]] += Math.sin(angle) * flangeRadius * 0.78;
              cylinderPart(root, asset, minor * 0.035, minor * 0.035, flangeThickness * 0.58, axis, boltPosition, 0xd5dee3, 8);
            }
          }
          const band = cylinderPart(root, asset, pipeRadius * 1.17, pipeRadius * 1.17, Math.min(length * 0.025, minor * 0.14), axis, [0, 0, 0], 0xcbd5dc, 20);
          band.material.metalness = 0.82;
          band.material.roughness = 0.24;
        }

        function createBeam(root, asset) {
          const dimensions = asset.size;
          const axis = dimensions.indexOf(Math.max(...dimensions));
          const crossAxes = [0, 1, 2].filter(index => index !== axis);
          const flangeAxis = crossAxes[1];
          const webAxis = crossAxes[0];
          const flangeThickness = dimensions[flangeAxis] * 0.2;
          const webThickness = dimensions[webAxis] * 0.16;
          const flangeSize = [...dimensions];
          flangeSize[flangeAxis] = flangeThickness;
          const webSize = [...dimensions];
          webSize[webAxis] = webThickness;
          const flangeOffset = dimensions[flangeAxis] / 2 - flangeThickness / 2;
          const topPosition = [0, 0, 0];
          const bottomPosition = [0, 0, 0];
          topPosition[flangeAxis] = flangeOffset;
          bottomPosition[flangeAxis] = -flangeOffset;
          boxPart(root, asset, flangeSize, topPosition, 0x9aa8b2);
          boxPart(root, asset, flangeSize, bottomPosition, 0x9aa8b2);
          boxPart(root, asset, webSize, [0, 0, 0], 0x7d8d98);
        }

        function createPump(root, asset) {
          const [width, depth, height] = asset.size;
          const baseHeight = height * 0.12;
          const baseZ = -height / 2 + baseHeight / 2;
          boxPart(root, asset, [width * 0.9, depth * 0.78, baseHeight], [0, 0, baseZ], 0x52636e);
          const bodySize = [width * 0.48, depth * 0.68, height * 0.58];
          boxPart(root, asset, bodySize, [width * 0.19, 0, -height * 0.03], 0x678796);
          const motorRadius = Math.min(depth, height) * 0.29;
          cylinderPart(root, asset, motorRadius, motorRadius, width * 0.43, 0, [-width * 0.23, 0, height * 0.05], 0x94a8b3, 22);
          cylinderPart(root, asset, motorRadius * 0.62, motorRadius * 0.62, width * 0.12, 0, [width * 0.03, 0, height * 0.05], 0xc0cbd1, 18);
          cylinderPart(root, asset, Math.min(depth, height) * 0.09, Math.min(depth, height) * 0.09, width * 0.13, 0, [width * 0.42, 0, height * 0.05], 0xd0d9de, 12);
          boxPart(root, asset, [width * 0.1, depth * 0.52, height * 0.2], [width * 0.37, 0, -height * 0.17], 0x566a75);
        }

        function createValve(root, asset) {
          const [width, depth, height] = asset.size;
          const body = new THREE.SphereGeometry(0.5, 24, 18);
          body.scale(width * 0.88, depth * 0.88, height * 0.72);
          addPart(root, asset, body, addCadMaterial(asset, 0x8298a7));
          const stemRadius = Math.min(width, depth) * 0.065;
          const stemLength = height * 0.28;
          cylinderPart(root, asset, stemRadius, stemRadius, stemLength, 2, [0, 0, height * 0.34], 0xb7c4cc, 12);
          const wheelRadius = Math.min(width, depth) * 0.39;
          const wheelGeometry = new THREE.TorusGeometry(wheelRadius, Math.max(wheelRadius * 0.11, 0.025), 9, 28);
          wheelGeometry.rotateX(Math.PI / 2);
          const wheel = addPart(root, asset, wheelGeometry, new THREE.MeshStandardMaterial({ color: 0xd3a848, metalness: 0.72, roughness: 0.3 }));
          wheel.position.z = Math.min(height * 0.47, height / 2);
          for (let spoke = 0; spoke < 4; spoke += 1) {
            const angle = Math.PI * spoke / 4;
            const spokeMesh = boxPart(root, asset, [wheelRadius * 1.75, Math.max(wheelRadius * 0.08, 0.025), Math.max(wheelRadius * 0.08, 0.025)], [0, 0, wheel.position.z], 0xd4b15d);
            spokeMesh.rotation.z = angle;
          }
        }

        function createAssembly(asset) {
          const root = new THREE.Group();
          root.position.set(asset.position[0], asset.position[1], asset.position[2]);
          root.userData.assetId = asset.id;
          if (asset.type === "tank") createTank(root, asset);
          else if (asset.type === "pipe") createPipe(root, asset);
          else if (asset.type === "beam") createBeam(root, asset);
          else if (asset.type === "valve") createValve(root, asset);
          else if (asset.type === "pump") createPump(root, asset);
          else boxPart(root, asset, asset.size, [0, 0, 0]);
          state.scene.add(root);
          state.rootById.set(asset.id, root);

          const label = document.createElement("div");
          label.className = "asset-label";
          label.textContent = asset.id;
          state.labelById.set(asset.id, label);
          document.querySelector("#labels").appendChild(label);
        }

        function makeRenderer() {
          if (!window.THREE || !THREE.OrbitControls) throw new Error("Three.js or OrbitControls did not load. Check the CDN connection and reload.");
          state.scene = new THREE.Scene();
          state.scene.background = new THREE.Color("#0f172a");
          state.camera = new THREE.PerspectiveCamera(48, 1, 0.1, 1500);
          state.camera.up.set(0, 0, 1);
          state.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
          state.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
          state.renderer.setSize(viewport.clientWidth, viewport.clientHeight);
          state.renderer.outputEncoding = THREE.sRGBEncoding;
          state.renderer.toneMapping = THREE.ACESFilmicToneMapping;
          state.renderer.toneMappingExposure = 1.12;
          state.renderer.shadowMap.enabled = true;
          state.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
          viewport.appendChild(state.renderer.domElement);

          const ambient = new THREE.AmbientLight(0xb9d4ea, 0.7);
          const key = new THREE.DirectionalLight(0xffffff, 1.35);
          key.position.set(12, -9, 24);
          key.castShadow = true;
          key.shadow.mapSize.set(1024, 1024);
          const fill = new THREE.DirectionalLight(0x54a8d7, 0.42);
          fill.position.set(-14, 12, 16);
          state.scene.add(ambient, key, fill);

          const grid = new THREE.GridHelper(80, 80, 0x42546c, 0x223146);
          grid.rotation.x = Math.PI / 2;
          grid.position.z = -0.02;
          state.scene.add(grid);
          const axes = new THREE.AxesHelper(2.4);
          axes.position.set(0, 0, 0.02);
          state.scene.add(axes);

          state.controls = new THREE.OrbitControls(state.camera, state.renderer.domElement);
          state.controls.enableDamping = true;
          state.controls.dampingFactor = 0.075;
          state.controls.screenSpacePanning = false;
          state.controls.minDistance = 3;
          state.controls.maxDistance = 180;
          state.controls.maxPolarAngle = Math.PI * 0.49;
          state.controls.target.set(11, 3, 1.5);
          state.raycaster = new THREE.Raycaster();
          state.pointer = new THREE.Vector2();

          state.renderer.domElement.addEventListener("pointerdown", onPointerDown);
          state.renderer.domElement.addEventListener("pointerup", onPointerUp);
          state.renderer.domElement.addEventListener("pointermove", onPointerMove);
          state.renderer.domElement.addEventListener("pointerleave", () => { tooltip.style.display = "none"; });
          window.addEventListener("resize", resizeRenderer);
          animate();
        }

        function resizeRenderer() {
          if (!state.renderer || !state.camera) return;
          const width = Math.max(1, viewport.clientWidth);
          const height = Math.max(1, viewport.clientHeight);
          state.renderer.setSize(width, height);
          state.camera.aspect = width / height;
          state.camera.updateProjectionMatrix();
          updateLabels();
        }

        function frameModel() {
          if (!state.assets.length) return;
          const minimum = [Infinity, Infinity, Infinity];
          const maximum = [-Infinity, -Infinity, -Infinity];
          for (const asset of state.assets) {
            for (let axis = 0; axis < 3; axis += 1) {
              minimum[axis] = Math.min(minimum[axis], asset.position[axis] - asset.size[axis] / 2);
              maximum[axis] = Math.max(maximum[axis], asset.position[axis] + asset.size[axis] / 2);
            }
          }
          const center = minimum.map((value, axis) => (value + maximum[axis]) / 2);
          const span = Math.max(...maximum.map((value, axis) => value - minimum[axis]));
          const distance = Math.max(span * 1.12, 16);
          state.controls.target.set(center[0], center[1], center[2]);
          state.camera.position.set(center[0] + distance * 0.72, center[1] - distance * 1.05, center[2] + distance * 0.78);
          state.camera.near = Math.max(0.1, distance / 700);
          state.camera.far = distance * 20;
          state.camera.up.set(0, 0, 1);
          state.camera.updateProjectionMatrix();
          state.controls.update();
          state.defaultCamera = {
            position: state.camera.position.clone(),
            target: new THREE.Vector3(center[0], center[1], center[2]),
            up: new THREE.Vector3(0, 0, 1)
          };
        }

        function updateLabels() {
          if (!state.camera || !state.assets.length) return;
          const width = viewport.clientWidth;
          const height = viewport.clientHeight;
          for (const asset of state.assets) {
            const label = state.labelById.get(asset.id);
            if (!label) continue;
            const point = new THREE.Vector3(
              asset.position[0],
              asset.position[1],
              asset.position[2] + asset.size[2] / 2 + 0.2
            ).project(state.camera);
            const visible = point.z > -1 && point.z < 1 && Math.abs(point.x) < 1.12 && Math.abs(point.y) < 1.12;
            label.style.display = visible ? "block" : "none";
            if (visible) {
              label.style.left = `${(point.x * 0.5 + 0.5) * width}px`;
              label.style.top = `${(-point.y * 0.5 + 0.5) * height}px`;
            }
          }
        }

        function updateCameraHud() {
          if (!state.camera) return;
          const position = state.camera.position;
          document.querySelector("#camera-position").textContent = `X ${position.x.toFixed(1)} · Y ${position.y.toFixed(1)} · Z ${position.z.toFixed(1)}`;
          document.querySelector("#hud-asset").textContent = state.selectedId || "—";
        }

        function animate() {
          requestAnimationFrame(animate);
          if (state.flyTarget) {
            state.camera.position.lerp(state.flyTarget.position, 0.085);
            state.controls.target.lerp(state.flyTarget.target, 0.085);
            if (state.camera.position.distanceTo(state.flyTarget.position) < 0.035 && state.controls.target.distanceTo(state.flyTarget.target) < 0.035) {
              state.camera.position.copy(state.flyTarget.position);
              state.controls.target.copy(state.flyTarget.target);
              state.flyTarget = null;
            }
          }
          state.controls?.update();
          if (state.clashOverlay) {
            const pulse = 0.5 + Math.sin(performance.now() * 0.004) * 0.5;
            state.clashOverlay.userData.fillMaterials.forEach(material => { material.opacity = 0.1 + pulse * 0.13; });
            state.clashOverlay.userData.edgeMaterials.forEach(material => { material.opacity = 0.6 + pulse * 0.35; });
          }
          state.renderer?.render(state.scene, state.camera);
          updateLabels();
          state.frameNumber += 1;
          if (state.frameNumber % 8 === 0) updateCameraHud();
        }

        function setRootColor(assetId, color) {
          const root = state.rootById.get(assetId);
          if (!root) return;
          root.traverse(object => {
            if (!object.isMesh || !object.material?.color) return;
            object.material.color.setHex(color);
            object.material.emissive?.setHex(color);
            if (object.material.emissiveIntensity !== undefined) object.material.emissiveIntensity = color === (palette[state.assetById.get(assetId)?.discipline] ?? 0x94a3b8) ? 0.015 : 0.24;
          });
        }

        function applyColors() {
          for (const asset of state.assets) {
            let color = palette[asset.discipline] ?? 0x94a3b8;
            if (state.highlightMode === "overview") {
              if (state.clashes.some(clash => clash.asset_ids.includes(asset.id))) color = palette.clash;
              if (state.qaIssues.some(issue => issue.asset_id === asset.id)) color = palette.qa;
            } else if (state.highlightMode && state.highlightedIds.has(asset.id)) {
              color = palette[state.highlightMode];
            }
                       if (state.selectedId === asset.id && (!state.highlightMode || state.highlightMode === "overview" || !state.highlightedIds.has(asset.id))) {
              color = palette.selected;
            }
            setRootColor(asset.id, color);

          }
        }

        function activateHighlights(mode, ids) {
          state.highlightMode = mode;
          state.highlightedIds = new Set(ids);
          applyColors();
        }

        function flyTo(target, distanceOverride) {
          if (!state.camera || !state.controls) return;
          const targetVector = target.isVector3 ? target.clone() : new THREE.Vector3(target[0], target[1], target[2]);
          const offset = state.camera.position.clone().sub(state.controls.target);
          if (offset.length() < 0.1) offset.set(9, -14, 11);
          const distance = distanceOverride || Math.max(10, Math.min(offset.length() * 0.58, 34));
          offset.normalize().multiplyScalar(distance);
          state.flyTarget = {
            target: targetVector,
            position: targetVector.clone().add(offset)
          };
        }

        function flyToAsset(assetId) {
          const asset = state.assetById.get(assetId);
          if (!asset) return;
          selectAsset(assetId, false);
          flyTo(asset.position, Math.max(Math.max(...asset.size) * 5, 11));
        }

        function selectAsset(assetId, fly = true) {
          const asset = state.assetById.get(assetId);
          if (!asset) return;
          state.selectedId = assetId;
          document.querySelector("#isolation-asset").value = assetId;
          document.querySelector("#copilot-asset").value = assetId;
          document.querySelector("#hud-asset").textContent = assetId;
          renderInspector(asset);
          renderAssetList();
          applyColors();
          if (fly) flyTo(asset.position, Math.max(Math.max(...asset.size) * 5, 11));
        }

        function renderInspector(asset) {
          const inspector = document.querySelector("#selected-inspector");
          document.querySelector("#inspector-asset-tag").textContent = asset.id;
          inspector.replaceChildren();
          const heading = document.createElement("div");
          heading.className = "flex items-start justify-between gap-2 border-b border-slate-800 pb-2";
          const name = document.createElement("div");
          const title = document.createElement("p");
          title.className = "text-[11px] font-semibold text-slate-100";
          title.textContent = asset.name;
          const type = document.createElement("p");
          type.className = "mt-0.5 text-[9px] text-slate-500";
          type.textContent = `${asset.discipline} · ${asset.type}`;
          name.append(title, type);
          const tag = document.createElement("span");
          tag.className = "rounded bg-cyan-500/10 px-1.5 py-1 font-mono text-[9px] text-cyan-200";
          tag.textContent = asset.id;
          heading.append(name, tag);
          const grid = document.createElement("dl");
          grid.className = "mt-2 grid grid-cols-2 gap-x-2 gap-y-2";
          const values = {
            Position: `[${asset.position.join(", ")}]`,
            Size: `[${asset.size.join(", ")}]`,
            Material: asset.bim_metadata.material ?? "—",
            "Pressure rating": asset.bim_metadata.pressure_rating_bar == null ? "—" : `${asset.bim_metadata.pressure_rating_bar} bar`,
            Revision: asset.bim_metadata.rev_status || "Missing",
            Vendor: asset.bim_metadata.vendor ?? "—",
            "Connected to": asset.connected_to.length ? asset.connected_to.join(", ") : "None"
          };
          for (const [label, value] of Object.entries(values)) {
            const cell = document.createElement("div");
            const term = document.createElement("dt");
            term.className = "text-[8px] uppercase tracking-wider text-slate-600";
            term.textContent = label;
            const description = document.createElement("dd");
            description.className = "mt-0.5 break-words text-[9px] text-slate-300";
            description.textContent = String(value);
            cell.append(term, description);
            grid.appendChild(cell);
          }
          inspector.append(heading, grid);
        }

        function hitTest(event) {
          const bounds = state.renderer.domElement.getBoundingClientRect();
          state.pointer.x = ((event.clientX - bounds.left) / bounds.width) * 2 - 1;
          state.pointer.y = -((event.clientY - bounds.top) / bounds.height) * 2 + 1;
          state.raycaster.setFromCamera(state.pointer, state.camera);
          const hits = state.raycaster.intersectObjects(state.pickMeshes, false);
          return hits.length ? state.assetById.get(hits[0].object.userData.assetId) : null;
        }

        function showTooltip(asset, x, y) {
          tooltip.replaceChildren();
          const tag = document.createElement("strong");
          tag.className = "font-mono text-cyan-200";
          tag.textContent = asset.id;
          const name = document.createElement("div");
          name.className = "mt-1 text-slate-200";
          name.textContent = asset.name;
          const detail = document.createElement("div");
          detail.className = "mt-1 text-[9px] text-slate-500";
          detail.textContent = `${asset.discipline} · ${asset.type} · ${asset.bim_metadata.material}`;
          tooltip.append(tag, name, detail);
          tooltip.style.left = `${Math.min(x + 14, window.innerWidth - 225)}px`;
          tooltip.style.top = `${Math.min(y + 14, window.innerHeight - 80)}px`;
          tooltip.style.display = "block";
        }

        function onPointerDown(event) {
          state.dragOrigin = { x: event.clientX, y: event.clientY };
        }

        function onPointerUp(event) {
          if (!state.dragOrigin) return;
          const moved = Math.hypot(event.clientX - state.dragOrigin.x, event.clientY - state.dragOrigin.y);
          state.dragOrigin = null;
          if (moved > 5) return;
          const asset = hitTest(event);
          if (asset) flyToAsset(asset.id);
        }

        function onPointerMove(event) {
          const asset = hitTest(event);
          if (!asset) {
            tooltip.style.display = "none";
            state.renderer.domElement.style.cursor = "grab";
            return;
          }
          state.renderer.domElement.style.cursor = "pointer";
          showTooltip(asset, event.clientX, event.clientY);
        }

        function renderAssetList() {
          const list = document.querySelector("#asset-list");
          list.replaceChildren();
          for (const asset of state.assets) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = `asset-tree-row flex w-full items-center gap-2 rounded px-2 py-1.5 text-left transition ${state.selectedId === asset.id ? "bg-cyan-500/10" : ""}`;
            button.addEventListener("click", () => flyToAsset(asset.id));
            const dot = document.createElement("span");
            const dotColor = asset.discipline === "Piping" ? "bg-emerald-400" : asset.discipline === "Mechanical" ? "bg-sky-400" : "bg-slate-400";
            dot.className = `h-1.5 w-1.5 shrink-0 rounded-full ${dotColor}`;
            const tag = document.createElement("span");
            tag.className = `w-[76px] shrink-0 font-mono text-[9px] ${state.selectedId === asset.id ? "text-cyan-200" : "text-slate-400"}`;
            tag.textContent = asset.id;
            const name = document.createElement("span");
            name.className = "min-w-0 flex-1 truncate text-[9px] text-slate-500";
            name.textContent = asset.name;
            button.append(dot, tag, name);
            list.appendChild(button);
          }
        }

        function addIssueItem({ type, title, detail, assetIds, badge }) {
          const card = document.createElement("article");
          card.className = "issue-row rounded-md border border-slate-800/90 bg-slate-950/45 p-2 transition";
          const top = document.createElement("div");
          top.className = "flex items-start justify-between gap-2";
          const titleEl = document.createElement("p");
          titleEl.className = "text-[9px] font-semibold text-slate-200";
          titleEl.textContent = title;
          const badgeEl = document.createElement("span");
          const badgeClass = type === "clash" ? "bg-red-500/10 text-red-300" : type === "qa" ? "bg-purple-500/10 text-purple-300" : "bg-amber-500/10 text-amber-300";
          badgeEl.className = `shrink-0 rounded px-1.5 py-0.5 text-[8px] font-bold uppercase ${badgeClass}`;
          badgeEl.textContent = badge;
          top.append(titleEl, badgeEl);
          const detailEl = document.createElement("p");
          detailEl.className = "mt-1 text-[9px] leading-relaxed text-slate-500";
          detailEl.textContent = detail;
          const tags = document.createElement("div");
          tags.className = "mt-1.5 flex flex-wrap gap-1";
          for (const assetId of assetIds) {
            const focus = document.createElement("button");
            focus.type = "button";
            focus.className = "rounded border border-slate-700/80 bg-slate-900 px-1.5 py-0.5 font-mono text-[8px] text-cyan-300 hover:border-cyan-500/60 hover:bg-cyan-500/10";
            focus.textContent = assetId;
            focus.addEventListener("click", () => flyToAsset(assetId));
            tags.appendChild(focus);
          }
          card.append(top, detailEl, tags);
          issueList.appendChild(card);
        }

        function renderIssues() {
          issueList.replaceChildren();
          let count = 0;
          for (const clash of state.clashes) {
            count += 1;
            addIssueItem({
              type: "clash",
              title: `${clash.severity} multidisciplinary clash`,
              detail: `${clash.disciplines.join(" / ")} components intersect in 3D space.`,
              assetIds: clash.asset_ids,
              badge: "Clash"
            });
          }
          for (const issue of state.qaIssues) {
            count += 1;
            addIssueItem({
              type: "qa",
              title: `${issue.asset_id} · ${issue.field.replace(/_/g, " ")}`,
              detail: issue.issue === "metadata_mismatch"
                ? `Model: ${issue.model_value ?? "—"} · Spec: ${issue.spec_value ?? "—"}`
                : "Required revision tag is missing from this BIM asset.",
              assetIds: [issue.asset_id],
              badge: "QA/QC"
            });
          }
          for (const asset of state.downstreamAssets) {
            count += 1;
            addIssueItem({
              type: "impact",
              title: `${asset.id} · downstream impact`,
              detail: `${asset.name} may be affected by the simulated isolation.`,
              assetIds: [asset.id],
              badge: "Impact"
            });
          }
          document.querySelector("#issue-count-label").textContent = `${count} FINDING${count === 1 ? "" : "S"}`;
          if (!count) {
            const empty = document.createElement("p");
            empty.className = "rounded-lg border border-slate-800 bg-slate-950/50 p-3 text-[10px] text-slate-500";
            empty.textContent = "No coordination issues are currently recorded.";
            issueList.appendChild(empty);
          }
        }

        function renderCounts() {
          document.querySelector("#asset-count").textContent = state.assets.length;
          document.querySelector("#clash-count").textContent = state.clashes.length;
          document.querySelector("#qa-count").textContent = state.qaIssues.length;
          document.querySelector("#tree-count").textContent = `${state.assets.length} ELEMENTS`;
          renderTelemetry();
        }

        function renderTelemetry() {
          const disciplines = {};
          for (const asset of state.assets) disciplines[asset.discipline] = (disciplines[asset.discipline] || 0) + 1;
          const bars = document.querySelector("#discipline-telemetry");
          if (!bars) return;
          bars.replaceChildren();
          const barColors = { Mechanical: "bg-sky-400", Piping: "bg-emerald-400", Structural: "bg-slate-400" };
          for (const [discipline, count] of Object.entries(disciplines)) {
            const row = document.createElement("div");
            row.className = "grid grid-cols-[62px_1fr_16px] items-center gap-1.5";
            const name = document.createElement("span");
            name.className = "truncate text-[8px] text-slate-500";
            name.textContent = discipline;
            const track = document.createElement("span");
            track.className = "h-1 overflow-hidden rounded bg-slate-800";
            const fill = document.createElement("span");
            fill.className = `block h-full rounded ${barColors[discipline] || "bg-slate-400"}`;
            fill.style.width = `${(count / Math.max(state.assets.length, 1)) * 100}%`;
            track.appendChild(fill);
            const number = document.createElement("span");
            number.className = "text-right font-mono text-[8px] text-slate-400";
            number.textContent = count;
            row.append(name, track, number);
            bars.appendChild(row);
          }
          const validation = document.querySelector("#validation-telemetry");
          validation.replaceChildren();
          const metrics = [
            ["AABB clash pairs", state.clashes.length, "text-red-300"],
            ["Metadata / revision issues", state.qaIssues.length, "text-purple-300"],
            ["Isolation impacts", state.downstreamAssets.length, "text-amber-300"]
          ];
          for (const [label, value, color] of metrics) {
            const row = document.createElement("div");
            row.className = "flex items-center justify-between gap-2";
            const text = document.createElement("span");
            text.className = "text-[8px] text-slate-500";
            text.textContent = label;
            const number = document.createElement("span");
            number.className = `font-mono text-[10px] font-semibold ${color}`;
            number.textContent = value;
            row.append(text, number);
            validation.appendChild(row);
          }
        }

        function makeClashOverlay() {
          if (state.clashOverlay) {
            state.scene.remove(state.clashOverlay);
            state.clashOverlay.traverse(object => {
              object.geometry?.dispose();
              if (Array.isArray(object.material)) object.material.forEach(material => material.dispose());
              else object.material?.dispose();
            });
          }
          const overlay = new THREE.Group();
          const fillMaterials = [];
          const edgeMaterials = [];
          for (const clash of state.clashes) {
            const first = state.assetById.get(clash.asset_ids[0]);
            const second = state.assetById.get(clash.asset_ids[1]);
            if (!first || !second) continue;
            const low = [0, 1, 2].map(axis => Math.max(
              first.position[axis] - first.size[axis] / 2,
              second.position[axis] - second.size[axis] / 2
            ));
            const high = [0, 1, 2].map(axis => Math.min(
              first.position[axis] + first.size[axis] / 2,
              second.position[axis] + second.size[axis] / 2
            ));
            const dimensions = high.map((value, axis) => value - low[axis]);
            if (dimensions.some(value => value <= 0)) continue;
            const center = low.map((value, axis) => (value + high[axis]) / 2);
            const fill = new THREE.MeshBasicMaterial({
              color: palette.clash,
              wireframe: true,
              transparent: true,
              opacity: 0.16,
              depthWrite: false
            });
            const volume = new THREE.Mesh(new THREE.BoxGeometry(dimensions[0], dimensions[1], dimensions[2]), fill);
            volume.position.set(center[0], center[1], center[2]);
            volume.renderOrder = 8;
            overlay.add(volume);
            fillMaterials.push(fill);
            const edgeMaterial = new THREE.LineBasicMaterial({
              color: 0xff6277,
              transparent: true,
              opacity: 0.9,
              depthWrite: false,
              blending: THREE.AdditiveBlending
            });
            const edges = new THREE.LineSegments(new THREE.EdgesGeometry(volume.geometry), edgeMaterial);
            edges.position.copy(volume.position);
            edges.renderOrder = 9;
            overlay.add(edges);
            edgeMaterials.push(edgeMaterial);
          }
          overlay.userData.fillMaterials = fillMaterials;
          overlay.userData.edgeMaterials = edgeMaterials;
          state.scene.add(overlay);
          state.clashOverlay = overlay;
        }

        function addIssueCard(kind, data, detail) {
          if (kind === "clashes") state.clashes = data.clashes;
          if (kind === "qa") state.qaIssues = data.issues;
          makeClashOverlay();
          renderCounts();
          renderIssues();
          if (kind === "clashes") activateHighlights("clash", state.clashes.flatMap(item => item.asset_ids));
          if (kind === "qa") activateHighlights("qa", state.qaIssues.map(item => item.asset_id));
          if (detail) notify(detail);
        }

        async function runClashCheck() {
          const button = document.querySelector("#run-clashes");
          button.disabled = true;
          try {
            const data = await api("/api/clashes");
            addIssueCard("clashes", data);
            notify(`${data.count} multidisciplinary clash${data.count === 1 ? "" : "es"} found.`);
          } finally {
            button.disabled = false;
          }
        }

        async function runQaCheck() {
          const button = document.querySelector("#run-qa");
          button.disabled = true;
          try {
            const data = await api("/api/qa-check");
            addIssueCard("qa", data);
            notify(`${data.issue_count} QA/QC issue${data.issue_count === 1 ? "" : "s"} found.`);
          } finally {
            button.disabled = false;
          }
        }

        async function runIsolation() {
          const assetId = document.querySelector("#isolation-asset").value || state.selectedId;
          if (!assetId) throw new Error("Select an asset to simulate line isolation.");
          const data = await api(`/api/downstream/${encodeURIComponent(assetId)}`);
          state.downstreamAssets = data.downstream;
          activateHighlights("downstream", data.downstream.map(asset => asset.id));
          renderCounts();
          renderIssues();
          if (data.downstream.length) notify(`${data.impacted_count} downstream asset${data.impacted_count === 1 ? "" : "s"} highlighted.`);
          else notify(`No downstream assets depend on ${data.asset_id}.`);
        }

        function renderDiff(results) {
          const body = document.querySelector("#diff-body");
          body.replaceChildren();
          let rowCount = 0;
          let failCount = 0;
          for (const result of results) {
            const entries = Object.entries(result.specs || {});
            if (!entries.length) {
              const row = document.createElement("tr");
              row.className = "border-t border-slate-800/70";
              const tag = document.createElement("td");
              tag.className = "px-2 py-2 font-mono text-[9px] text-cyan-200";
              tag.textContent = result.asset_id;
              const message = document.createElement("td");
              message.colSpan = 2;
              message.className = "px-2 py-2 text-[9px] text-slate-500";
              message.textContent = result.status === "unknown_asset" ? "Equipment tag is not present in the BIM model." : "No specification values were extracted.";
              const status = document.createElement("td");
              status.className = "px-2 py-2";
              status.appendChild(statusBadge(result.status === "unknown_asset" ? "UNKNOWN" : "NO DATA", result.status === "unknown_asset" ? "unknown" : "pending"));
              row.append(tag, message, status);
              body.appendChild(row);
              rowCount += 1;
              if (result.status === "unknown_asset") failCount += 1;
              continue;
            }
            for (const [field, docValue] of entries) {
              const mismatch = (result.mismatches || []).find(item => item.field === field);
              const failed = result.status === "unknown_asset" || Boolean(mismatch);
              const row = document.createElement("tr");
              row.className = "border-t border-slate-800/70 hover:bg-slate-800/30";
              const tag = document.createElement("td");
              tag.className = "px-2 py-2 align-top text-[9px]";
              const tagText = document.createElement("span");
              tagText.className = "block font-mono text-cyan-200";
              tagText.textContent = result.asset_id;
              const fieldText = document.createElement("span");
              fieldText.className = "mt-0.5 block text-[8px] text-slate-500";
              fieldText.textContent = field.replace(/_/g, " ");
              tag.append(tagText, fieldText);
              const model = document.createElement("td");
              model.className = "max-w-[130px] break-words px-2 py-2 align-top text-[9px] text-slate-300";
              model.textContent = result.found_in_model ? String(mismatch?.model_value ?? state.assetById.get(result.asset_id)?.bim_metadata?.[field] ?? "—") : "—";
              const documentValue = document.createElement("td");
              documentValue.className = "max-w-[130px] break-words px-2 py-2 align-top text-[9px] text-slate-300";
              documentValue.textContent = String(mismatch?.document_value ?? docValue ?? "—");
              const status = document.createElement("td");
              status.className = "px-2 py-2 align-top";
              status.appendChild(statusBadge(failed ? "FAIL" : "PASS", failed ? "fail" : "pass"));
              row.append(tag, model, documentValue, status);
              body.appendChild(row);
              rowCount += 1;
              if (failed) failCount += 1;
            }
          }
          if (!rowCount) {
            const row = document.createElement("tr");
            const cell = document.createElement("td");
            cell.colSpan = 4;
            cell.className = "px-3 py-6 text-center text-[10px] text-slate-600";
            cell.textContent = "No equipment tags or specification values were extracted.";
            row.appendChild(cell);
            body.appendChild(row);
          }
          document.querySelector("#diff-caption").textContent = `${rowCount} comparison${rowCount === 1 ? "" : "s"} · ${failCount} failure${failCount === 1 ? "" : "s"}`;
          const overall = document.querySelector("#diff-status");
          overall.textContent = failCount ? `${failCount} FAIL` : rowCount ? "ALL PASS" : "NO DATA";
          overall.className = `rounded-full px-2 py-1 text-[8px] font-bold uppercase tracking-wider ${failCount ? "bg-red-500/10 text-red-300" : rowCount ? "bg-emerald-500/10 text-emerald-300" : "bg-slate-700/60 text-slate-400"}`;
        }

        function statusBadge(text, status) {
          const badge = document.createElement("span");
          const style = status === "pass" ? "bg-emerald-500/10 text-emerald-300" : status === "fail" ? "bg-red-500/10 text-red-300" : status === "unknown" ? "bg-amber-500/10 text-amber-300" : "bg-slate-700/60 text-slate-400";
          badge.className = `inline-flex rounded px-1.5 py-1 text-[8px] font-bold ${style}`;
          badge.textContent = text;
          return badge;
        }

        async function runExtractor() {
          const file = document.querySelector("#document-file").files[0];
          const text = document.querySelector("#spec-text").value;
          let options;
          if (file) {
            const form = new FormData();
            form.append("file", file);
            options = { method: "POST", body: form };
          } else {
            options = {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(text.trim() ? { text } : { demo: true })
            };
          }
          const button = document.querySelector("#run-extractor");
          button.disabled = true;
          button.textContent = "Extracting…";
          try {
            const data = await api("/api/extract-doc", options);
            state.extractResults = data.results;
            renderDiff(data.results);
            const mismatchIds = data.results.filter(item => item.status === "mismatch").map(item => item.asset_id);
            activateHighlights("qa", mismatchIds);
            notify(`${data.equipment_count} equipment tag${data.equipment_count === 1 ? "" : "s"} extracted · ${data.mismatch_count} mismatch${data.mismatch_count === 1 ? "" : "es"}.`);
          } finally {
            button.disabled = false;
            button.textContent = "Extract & Compare";
          }
        }

        function csvEscape(value) {
          return `"${String(value ?? "").replace(/"/g, '""')}"`;
        }

        async function exportQaCsv() {
          if (!state.qaIssues.length) {
            const data = await api("/api/qa-check");
            state.qaIssues = data.issues;
            renderCounts();
            renderIssues();
          }
          const header = ["asset_id", "field", "issue", "model_value", "spec_value"];
          const lines = [header.map(csvEscape).join(",")];
          for (const issue of state.qaIssues) {
            lines.push([issue.asset_id, issue.field, issue.issue, issue.model_value, issue.spec_value].map(csvEscape).join(","));
          }
          const blob = new Blob(["\uFEFF", lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
          const url = URL.createObjectURL(blob);
          const link = document.createElement("a");
          link.href = url;
          link.download = `bim-qa-qc-report-${new Date().toISOString().slice(0, 10)}.csv`;
          document.body.appendChild(link);
          link.click();
          link.remove();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          notify(`QA/QC CSV exported with ${state.qaIssues.length} issue${state.qaIssues.length === 1 ? "" : "s"}.`);
        }

        function addChatMessage(role, text, failed = false) {
          const messages = document.querySelector("#chat-messages");
          const placeholder = messages.querySelector("[data-empty-message]");
          if (placeholder) placeholder.remove();
          const message = document.createElement("div");
          message.className = `max-w-[96%] whitespace-pre-wrap rounded-lg border px-3 py-2.5 text-[10px] leading-relaxed ${role === "user" ? "self-end border-cyan-500/20 bg-cyan-500/10 text-cyan-100" : failed ? "self-start border-red-500/20 bg-red-500/10 text-red-200" : "self-start border-slate-700/70 bg-slate-800/70 text-slate-300"}`;
          message.textContent = text;
          messages.appendChild(message);
          messages.scrollTop = messages.scrollHeight;
        }

        async function sendCopilot(question, assetId, summarizeAll = false) {
          const input = document.querySelector("#chat-input");
          const selectedAsset = assetId || state.selectedId || document.querySelector("#copilot-asset").value || state.assets[0]?.id;
          if (!selectedAsset) throw new Error("The BIM model has no equipment to query.");
          if (state.assetById.has(selectedAsset)) selectAsset(selectedAsset, false);
          addChatMessage("user", `${selectedAsset} · ${question}`);
          const send = document.querySelector("#send-chat");
          send.disabled = true;
          send.textContent = "…";
          try {
            let allClashesSummary = "";
            if (summarizeAll) {
              const clashData = await api("/api/clashes");
              state.clashes = clashData.clashes;
              makeClashOverlay();
              activateHighlights("clash", state.clashes.flatMap(item => item.asset_ids));
              renderCounts();
              renderIssues();
              allClashesSummary = clashData.clashes.length
                ? `All model clashes (${clashData.count}): ${clashData.clashes.map(item => `${item.asset_ids.join(" ↔ ")} [${item.disciplines.join(" / ")}, ${item.severity}]`).join("; ")}.\n\n`
                : "The model currently reports no multidisciplinary clashes.\n\n";
            }
            const data = await api("/api/copilot", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ asset_id: selectedAsset, question })
            });
            addChatMessage("assistant", `${allClashesSummary}${data.answer}`);
          } catch (error) {
            addChatMessage("assistant", error.message, true);
          } finally {
            send.disabled = false;
            send.textContent = "Send";
            input.focus();
          }
        }

        function setActiveTab(tabId) {
          state.activeTab = tabId;
          document.querySelectorAll(".tab-button").forEach(button => {
            const selected = button.dataset.tab === tabId;
            button.setAttribute("aria-selected", String(selected));
            button.tabIndex = selected ? 0 : -1;
          });
          document.querySelectorAll(".tab-panel").forEach(panel => {
            panel.classList.toggle("hidden", panel.id !== `panel-${tabId}`);
          });
          document.querySelector("#sidebar").scrollTop = 0;
          resizeRenderer();
        }

        function setView(view) {
          if (!state.defaultCamera || !state.controls) return;
          if (view === "reset") {
            state.camera.up.copy(state.defaultCamera.up);
            state.flyTarget = {
              position: state.defaultCamera.position.clone(),
              target: state.defaultCamera.target.clone()
            };
          } else if (view === "top") {
            state.camera.up.set(0, 1, 0);
            const center = state.controls.target.clone();
            const distance = Math.max(state.camera.position.distanceTo(center), 18);
            state.flyTarget = {
              target: center,
              position: center.clone().add(new THREE.Vector3(0, 0, distance))
            };
          } else {
            state.camera.up.set(0, 0, 1);
            const center = state.controls.target.clone();
            const distance = Math.max(state.camera.position.distanceTo(center) * 0.82, 18);
            state.flyTarget = {
              target: center,
              position: center.clone().add(new THREE.Vector3(distance * 0.72, -distance, distance * 0.78))
            };
          }
        }

        function buildAssetSelectors() {
          for (const selectorId of ["#isolation-asset", "#copilot-asset"]) {
            const select = document.querySelector(selectorId);
            select.replaceChildren();
            for (const asset of state.assets) {
              const option = document.createElement("option");
              option.value = asset.id;
              option.textContent = `${asset.id} · ${asset.name}`;
              select.appendChild(option);
            }
          }
          
        }

        async function initialize() {
          try {
            const [plant, clashes, qa] = await Promise.all([
              api("/api/plant"),
              api("/api/clashes"),
              api("/api/qa-check")
            ]);
            state.assets = plant.elements;
            state.assetById = new Map(state.assets.map(asset => [asset.id, asset]));
            state.clashes = clashes.clashes;
            state.qaIssues = qa.issues;
            makeRenderer();
            for (const asset of state.assets) createAssembly(asset);
            frameModel();
            makeClashOverlay();
            buildAssetSelectors();
            renderAssetList();
            renderCounts();
            renderIssues();
                        state.highlightMode = null;
            state.highlightedIds.clear();
            applyColors();

            document.querySelector("#model-caption").textContent = `${plant.count} components · ${clashes.count} clash${clashes.count === 1 ? "" : "es"} · ${qa.issue_count} QA/QC issue${qa.issue_count === 1 ? "" : "s"}`;
            setConnection(true, "API connected");
            updateCameraHud();
          } catch (error) {
            setConnection(false, "API unavailable");
            document.querySelector("#model-caption").textContent = "Unable to initialize coordination model";
            const panel = document.querySelector("#scene-error");
            panel.textContent = error.message;
            panel.classList.remove("hidden");
            panel.classList.add("flex");
            notify(error.message, true);
          }
        }
         async function reloadSceneData() {
          for (const root of state.rootById.values()) {
            state.scene.remove(root);
          }
          document.querySelector("#labels").replaceChildren();
          state.rootById.clear();
          state.labelById.clear();
          state.pickMeshes = [];
          state.selectedId = null;
          state.highlightMode = null;
          state.highlightedIds.clear();
          state.downstreamAssets = [];

          const [plant, clashes, qa] = await Promise.all([
            api("/api/plant"),
            api("/api/clashes"),
            api("/api/qa-check")
          ]);
          state.assets = plant.elements;
          state.assetById = new Map(state.assets.map(asset => [asset.id, asset]));
          state.clashes = clashes.clashes;
          state.qaIssues = qa.issues;

          for (const asset of state.assets) createAssembly(asset);
          frameModel();
          makeClashOverlay();
          buildAssetSelectors();
          renderAssetList();
          renderCounts();
          renderIssues();
          applyColors();

          document.querySelector("#inspector-asset-tag").textContent = "—";
          document.querySelector("#selected-inspector").innerHTML =
            '<p class="py-4 text-center text-[9px] text-slate-600">Select an asset in the model or model browser to inspect BIM metadata.</p>';
          document.querySelector("#model-caption").textContent =
            `${plant.model_name} (${plant.schema}) · ${plant.count} components · ${clashes.count} clash${clashes.count === 1 ? "" : "es"} · ${qa.issue_count} QA/QC issue${qa.issue_count === 1 ? "" : "s"}`;
          updateCameraHud();
        }
        document.querySelectorAll(".tab-button").forEach(button => {
          button.addEventListener("click", () => setActiveTab(button.dataset.tab));
          button.addEventListener("keydown", event => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            const tabs = Array.from(document.querySelectorAll(".tab-button"));
            const current = tabs.indexOf(button);
            const next = (current + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length;
            tabs[next].focus();
            setActiveTab(tabs[next].dataset.tab);
          });
        });
        document.querySelector("#run-clashes").addEventListener("click", () => runClashCheck().catch(error => showError("Clash check failed", error)));
        document.querySelector("#run-qa").addEventListener("click", () => runQaCheck().catch(error => showError("QA/QC check failed", error)));
        document.querySelector("#run-isolation").addEventListener("click", () => runIsolation().catch(error => showError("Isolation simulation failed", error)));
        document.querySelector("#run-extractor").addEventListener("click", () => runExtractor().catch(error => showError("Document extraction failed", error)));
        document.querySelector("#export-qa").addEventListener("click", () => exportQaCsv().catch(error => showError("CSV export failed", error)));
        document.querySelector("#document-file").addEventListener("change", event => {
          const file = event.target.files[0];
          document.querySelector("#file-name").textContent = file ? file.name : "Choose a specification file";
          if (file) document.querySelector("#spec-text").value = "";
        });
        document.querySelector("#chat-form").addEventListener("submit", event => {
          event.preventDefault();
          const input = document.querySelector("#chat-input");
          const question = input.value.trim();
          if (!question) return;
          input.value = "";
          sendCopilot(question).catch(error => addChatMessage("assistant", error.message, true));
        });
        document.querySelectorAll(".prompt-chip").forEach(button => {
          button.addEventListener("click", () => {
            setActiveTab("copilot");
            sendCopilot(button.dataset.prompt, button.dataset.asset, button.dataset.allClashes === "true");
          });
        });
        document.querySelectorAll(".view-button").forEach(button => button.addEventListener("click", () => setView(button.dataset.view)));
        document.querySelector("#clear-highlights")?.addEventListener("click", () => {
  state.selectedId = null;
  state.highlightMode = null;
  state.highlightedIds.clear();
  applyColors();
});
document.querySelector("#isolation-asset").addEventListener("change", event => {
            const asset = state.assetById.get(event.target.value);
            if (asset) selectAsset(asset.id);
          });
          document.querySelector("#copilot-asset").addEventListener("change", event => {
            state.selectedId = event.target.value || null;
            document.querySelector("#hud-asset").textContent = state.selectedId || "—";
            applyColors();
          });
          document.querySelector("#ifc-upload-input")?.addEventListener("change", async event => {
          const file = event.target.files[0];
          if (!file) return;
          const form = new FormData();
          form.append("file", file);
          notify(`Parsing ${file.name}…`);
          try {
            const res = await api("/api/upload-ifc", { method: "POST", body: form });
            await reloadSceneData();
            notify(`Loaded ${res.model_name} (${res.element_count} BIM elements${res.cached ? ", cached" : ""}).`);
          } catch (error) {
            showError("IFC upload failed", error);
          } finally {
            event.target.value = "";
          }
        });
        document.querySelector("#reset-demo-model")?.addEventListener("click", async () => {
          try {
            await api("/api/reset-model", { method: "POST" });
            await reloadSceneData();
            notify("Restored default demo plant.");
          } catch (error) {
            showError("Reset failed", error);
          }
        });
          
        initialize();
      })();