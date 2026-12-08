(function() {
  let edgeSnapTool, faceSnapTool, snapPanel;
  let snapGroup;
  let activeMode = null; // 'edge' | 'face' | null
  let lastNonSnapTool = null;

  const settings = {
    scope: 'object',     // 'object' | 'subelement' | 'pivot'
    matchNormal: false,
    flipNormal: false
  };

  // State machine: 'pick_origin_ref' -> 'pick_origin_point' -> 'pick_target_ref' -> 'pick_target_point'
  let step = 'pick_origin_ref';
  let sourceElements = [];
  let hoveredRef = null;
  let originRef = null;
  let sourcePoint = null;
  let targetRef = null;
  let currentCandidates = [];
  let hoveredCandidateIdx = -1;

  // Stored data from the last completed object-level snap so Flip toggles cleanly back and forth
  let lastSnapOp = null;

  // High-contrast flat saturated pink & point palette
  const COLOR_PINK = 0xff1493;
  const COLOR_PINK_FILL = 0xff1493;
  const COLOR_VERTEX = 0xff1493;
  const COLOR_EDGE_MID = 0x00e5ff;
  const COLOR_FACE_MID = 0xffb300;
  const COLOR_HOVER_PT = 0xffee00;
  const COLOR_LOCKED_PT = 0x00ff66;

  function getScene() {
    return typeof scene !== 'undefined' ? scene : Canvas.scene;
  }

  function toVec3(raw) {
    if (Array.isArray(raw)) return new THREE.Vector3(raw[0] || 0, raw[1] || 0, raw[2] || 0);
    if (raw && typeof raw.x === 'number') return new THREE.Vector3(raw.x, raw.y, raw.z);
    return null;
  }

  function writeLocalVertex(el, key, vec3) {
    const raw = el.vertices[key];
    if (Array.isArray(raw)) {
      raw[0] = vec3.x;
      raw[1] = vec3.y;
      raw[2] = vec3.z;
    } else if (raw && typeof raw.set === 'function') {
      raw.set(vec3.x, vec3.y, vec3.z);
    } else if (raw && typeof raw.x === 'number') {
      raw.x = vec3.x;
      raw.y = vec3.y;
      raw.z = vec3.z;
    }
  }

  function captureElementState(el) {
    return {
      el,
      origin: el.origin ? el.origin.slice() : null,
      position: (el.position && el.position !== el.origin) ? el.position.slice() : null,
      rotation: el.rotation ? el.rotation.slice() : null,
      from: el.from ? el.from.slice() : null,
      to: el.to ? el.to.slice() : null
    };
  }

  function restoreElementState(snap) {
    const { el, origin, position, rotation, from, to } = snap;
    if (origin && el.origin) {
      el.origin[0] = origin[0];
      el.origin[1] = origin[1];
      el.origin[2] = origin[2];
    }
    if (position && el.position && el.position !== el.origin) {
      el.position[0] = position[0];
      el.position[1] = position[1];
      el.position[2] = position[2];
    }
    if (rotation && el.rotation) {
      el.rotation[0] = rotation[0];
      el.rotation[1] = rotation[1];
      el.rotation[2] = rotation[2];
    }
    if (from && el.from) {
      el.from[0] = from[0];
      el.from[1] = from[1];
      el.from[2] = from[2];
    }
    if (to && el.to) {
      el.to[0] = to[0];
      el.to[1] = to[1];
      el.to[2] = to[2];
    }
    if (el.preview_controller) el.preview_controller.updateTransform(el);
    if (el.mesh) el.mesh.updateWorldMatrix(true, false);
  }

  function computePolygonNormal(verts) {
    const normal = new THREE.Vector3();
    for (let i = 0; i < verts.length; i++) {
      const curr = verts[i];
      const next = verts[(i + 1) % verts.length];
      normal.x += (curr.y - next.y) * (curr.z + next.z);
      normal.y += (curr.z - next.z) * (curr.x + next.x);
      normal.z += (curr.x - next.x) * (curr.y + next.y);
    }
    return normal.lengthSq() > 1e-10 ? normal.normalize() : new THREE.Vector3(0, 1, 0);
  }

  function getElementWorldFaces(el) {
    const faces = [];
    if (!el || !el.mesh) return faces;
    el.mesh.updateWorldMatrix(true, false);
    const mat = el.mesh.matrixWorld;
    const normalMat = new THREE.Matrix3().getNormalMatrix(mat);

    if (el.vertices && typeof el.vertices === 'object' && el.faces && typeof el.faces === 'object') {
      const worldVerts = {};
      Object.keys(el.vertices).forEach(key => {
        const v = toVec3(el.vertices[key]);
        if (v) worldVerts[key] = v.applyMatrix4(mat);
      });

      Object.entries(el.faces).forEach(([faceKey, face]) => {
        const rawKeys = typeof face.getSortedVertices === 'function'
          ? face.getSortedVertices()
          : (face.vertices || []);
        const validKeys = rawKeys.filter(k => Boolean(worldVerts[k]));
        const pts = validKeys.map(k => worldVerts[k]);
        if (pts.length >= 2) {
          let worldNormal;
          if (typeof face.getNormal === 'function') {
            const localN = toVec3(face.getNormal(true));
            worldNormal = localN ? localN.applyMatrix3(normalMat).normalize() : computePolygonNormal(pts);
          } else {
            worldNormal = computePolygonNormal(pts);
          }
          faces.push({
            key: faceKey,
            element: el,
            vertices: pts,
            vertexKeys: validKeys,
            normal: worldNormal
          });
        }
      });
      return faces;
    }

    if (el.from && el.to) {
      const [x0, y0, z0] = el.from;
      const [x1, y1, z1] = el.to;
      const [ox, oy, oz] = el.origin || [0, 0, 0];
      const corners = [
        [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
        [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]
      ].map(c => new THREE.Vector3(c[0] - ox, c[1] - oy, c[2] - oz).applyMatrix4(mat));

      const cubeFaces = {
        north: { idxs: [0, 1, 2, 3], localNormal: [0, 0, -1] },
        south: { idxs: [4, 5, 6, 7], localNormal: [0, 0, 1] },
        west:  { idxs: [0, 3, 7, 4], localNormal: [-1, 0, 0] },
        east:  { idxs: [1, 2, 6, 5], localNormal: [1, 0, 0] },
        up:    { idxs: [3, 2, 6, 7], localNormal: [0, 1, 0] },
        down:  { idxs: [0, 1, 5, 4], localNormal: [0, -1, 0] }
      };
      Object.entries(cubeFaces).forEach(([faceKey, data]) => {
        const worldNormal = new THREE.Vector3(...data.localNormal).applyMatrix3(normalMat).normalize();
        faces.push({
          key: faceKey,
          element: el,
          vertices: data.idxs.map(i => corners[i]),
          vertexKeys: [],
          normal: worldNormal
        });
      });
    }

    return faces;
  }

  function getElementWorldEdges(el) {
    const faces = getElementWorldFaces(el);
    const edges = [];
    const seen = new Set();
    const keyFor = v => `${v.x.toFixed(4)},${v.y.toFixed(4)},${v.z.toFixed(4)}`;

    faces.forEach(face => {
      const verts = face.vertices;
      const vKeys = face.vertexKeys || [];
      for (let i = 0; i < verts.length; i++) {
        const nextIdx = (i + 1) % verts.length;
        const a = verts[i];
        const b = verts[nextIdx];
        const ka = keyFor(a);
        const kb = keyFor(b);
        const edgeKey = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
        if (seen.has(edgeKey)) continue;
        seen.add(edgeKey);
        const dir = new THREE.Vector3().subVectors(b, a).normalize();
        const edgeVKeys = (vKeys[i] && vKeys[nextIdx]) ? [vKeys[i], vKeys[nextIdx]] : [];
        edges.push({
          type: 'edge',
          element: el,
          vertices: [a, b],
          vertexKeys: edgeVKeys,
          normal: dir
        });
      }
    });

    return edges;
  }

  function projectToScreen(pos, camera, rect) {
    const p = pos.clone().project(camera);
    return {
      x: (p.x * 0.5 + 0.5) * rect.width,
      y: (-p.y * 0.5 + 0.5) * rect.height,
      z: p.z
    };
  }

  function distToSegment2D(px, py, ax, ay, bx, by) {
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return Math.hypot(px - ax, py - ay);
    let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  function getRefSnapPoints(ref) {
    if (!ref || !ref.vertices || ref.vertices.length === 0) return [];
    const pts = ref.vertices.map(v => ({ pos: v.clone(), type: 'vertex' }));

    if (ref.type === 'edge' && ref.vertices.length >= 2) {
      const mid = new THREE.Vector3()
        .addVectors(ref.vertices[0], ref.vertices[1])
        .multiplyScalar(0.5);
      pts.push({ pos: mid, type: 'edge' });
    } else if (ref.type === 'face') {
      const edgeCount = ref.vertices.length === 2 ? 1 : ref.vertices.length;
      for (let i = 0; i < edgeCount; i++) {
        const a = ref.vertices[i];
        const b = ref.vertices[(i + 1) % ref.vertices.length];
        const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
        pts.push({ pos: mid, type: 'edge' });
      }
      const center = new THREE.Vector3();
      ref.vertices.forEach(v => center.add(v));
      center.divideScalar(ref.vertices.length);
      pts.push({ pos: center, type: 'face' });
    }
    return pts;
  }

  function computeWorldDeltaQuaternion(originVec, targetVec, isFace, flip) {
    const fromDir = originVec.clone().normalize();
    let toDir = targetVec.clone().normalize();

    if (isFace) {
      if (!flip) toDir.negate();
    } else {
      const dot = fromDir.dot(toDir);
      if (dot < 0) toDir.negate();
      if (flip) toDir.negate();
    }

    const q = new THREE.Quaternion();
    const dot = fromDir.dot(toDir);
    if (dot < -0.999999) {
      let ortho = new THREE.Vector3(1, 0, 0).cross(fromDir);
      if (ortho.lengthSq() < 1e-6) ortho = new THREE.Vector3(0, 1, 0).cross(fromDir);
      ortho.normalize();
      q.setFromAxisAngle(ortho, Math.PI);
    } else {
      q.setFromUnitVectors(fromDir, toDir);
    }
    return q;
  }

  function applyWorldRotationToElement(el, qDelta) {
    if (!el || !el.mesh || !el.rotation) return;
    el.mesh.updateWorldMatrix(true, false);

    const qWorld = new THREE.Quaternion();
    el.mesh.getWorldQuaternion(qWorld);
    const qNewWorld = qDelta.clone().multiply(qWorld);

    let qNewLocal = qNewWorld.clone();
    if (el.mesh.parent) {
      el.mesh.parent.updateWorldMatrix(true, false);
      const qParent = new THREE.Quaternion();
      el.mesh.parent.getWorldQuaternion(qParent);
      qNewLocal = qParent.invert().multiply(qNewWorld);
    }

    const order = el.mesh.rotation.order || 'ZYX';
    const euler = new THREE.Euler().setFromQuaternion(qNewLocal, order);
    el.rotation[0] = THREE.MathUtils.radToDeg(euler.x);
    el.rotation[1] = THREE.MathUtils.radToDeg(euler.y);
    el.rotation[2] = THREE.MathUtils.radToDeg(euler.z);

    if (el.preview_controller) el.preview_controller.updateTransform(el);
    el.mesh.updateWorldMatrix(true, false);
  }

  function worldDeltaToParentDelta(el, deltaWorld) {
    if (el.mesh && el.mesh.parent) {
      el.mesh.parent.updateWorldMatrix(true, false);
      const parentInv = el.mesh.parent.matrixWorld.clone().invert();
      const p0 = new THREE.Vector3(0, 0, 0).applyMatrix4(parentInv);
      const p1 = deltaWorld.clone().applyMatrix4(parentInv);
      return p1.sub(p0);
    }
    return deltaWorld.clone();
  }

  function translateElementsWorld(elements, deltaWorld) {
    elements.forEach(el => {
      const d = worldDeltaToParentDelta(el, deltaWorld);

      if (el.origin) {
        el.origin[0] += d.x;
        el.origin[1] += d.y;
        el.origin[2] += d.z;
      }
      // Only update el.position if it is a separate array from el.origin (avoids double-adding on Meshes)
      if (el.position && el.position !== el.origin) {
        el.position[0] += d.x;
        el.position[1] += d.y;
        el.position[2] += d.z;
      }
      if (el.from && el.to) {
        el.from[0] += d.x;
        el.from[1] += d.y;
        el.from[2] += d.z;
        el.to[0] += d.x;
        el.to[1] += d.y;
        el.to[2] += d.z;
      }

      if (el.preview_controller) el.preview_controller.updateTransform(el);
      if (el.mesh) el.mesh.updateWorldMatrix(true, false);
    });
  }

  function snapPivotToWorldPoint(elements, targetPointWorld) {
    elements.forEach(el => {
      if (!el) return;

      let targetInParent = targetPointWorld.clone();
      if (el.mesh && el.mesh.parent) {
        el.mesh.parent.updateWorldMatrix(true, false);
        targetInParent.applyMatrix4(el.mesh.parent.matrixWorld.clone().invert());
      }

      // In bone-rig formats, Blockbench stores element origin/position in parent-absolute
      // space (updateTransform subtracts el.parent.origin when computing el.mesh.position).
      if (
        el.parent &&
        el.parent !== 'root' &&
        el.mesh &&
        el.parent.mesh === el.mesh.parent &&
        el.parent.origin &&
        (typeof el.parent.getTypeBehavior !== 'function' || el.parent.getTypeBehavior('use_absolute_position'))
      ) {
        targetInParent.x += el.parent.origin[0] || 0;
        targetInParent.y += el.parent.origin[1] || 0;
        targetInParent.z += el.parent.origin[2] || 0;
      }

      if (el.vertices && typeof el.vertices === 'object' && el.mesh) {
        el.mesh.updateWorldMatrix(true, false);
        const oldMat = el.mesh.matrixWorld.clone();
        const worldVerts = {};

        Object.keys(el.vertices).forEach(k => {
          const v = toVec3(el.vertices[k]);
          if (v) worldVerts[k] = v.applyMatrix4(oldMat);
        });

        if (el.origin) {
          el.origin[0] = targetInParent.x;
          el.origin[1] = targetInParent.y;
          el.origin[2] = targetInParent.z;
        }
        if (el.position && el.position !== el.origin) {
          el.position[0] = targetInParent.x;
          el.position[1] = targetInParent.y;
          el.position[2] = targetInParent.z;
        }

        if (el.preview_controller) el.preview_controller.updateTransform(el);
        el.mesh.updateWorldMatrix(true, false);
        const newInvMat = el.mesh.matrixWorld.clone().invert();

        Object.keys(worldVerts).forEach(k => {
          const newLocal = worldVerts[k].clone().applyMatrix4(newInvMat);
          writeLocalVertex(el, k, newLocal);
        });

        if (el.preview_controller && typeof el.preview_controller.updateGeometry === 'function') {
          el.preview_controller.updateGeometry(el);
        }
        return;
      }

      if (typeof el.transferOrigin === 'function') {
        el.transferOrigin([targetInParent.x, targetInParent.y, targetInParent.z], true);
      } else if (el.origin) {
        el.origin[0] = targetInParent.x;
        el.origin[1] = targetInParent.y;
        el.origin[2] = targetInParent.z;
        if (el.preview_controller) el.preview_controller.updateTransform(el);
      }
    });
  }

  function transformSubElementVertices(ref, sourcePtWorld, targetPtWorld, targetNormalWorld, isFace, matchNormal, flipState) {
    const el = ref.element;
    if (!el || !el.vertices || !ref.vertexKeys || ref.vertexKeys.length === 0) {
      Blockbench.showQuickMessage('Edge/Face-only snap requires a Mesh (convert Cube to Mesh first)');
      return false;
    }

    el.mesh.updateWorldMatrix(true, false);
    const mat = el.mesh.matrixWorld.clone();
    const invMat = mat.clone().invert();

    const uniqueKeys = Array.from(new Set(ref.vertexKeys));
    const worldVerts = {};
    uniqueKeys.forEach(k => {
      const localV = toVec3(el.vertices[k]);
      if (localV) worldVerts[k] = localV.applyMatrix4(mat);
    });

    let effectiveSourcePt = sourcePtWorld.clone();

    if (matchNormal && ref.normal && targetNormalWorld) {
      const qDelta = computeWorldDeltaQuaternion(ref.normal, targetNormalWorld, isFace, flipState);

      uniqueKeys.forEach(k => {
        if (worldVerts[k]) {
          worldVerts[k].sub(sourcePtWorld).applyQuaternion(qDelta).add(sourcePtWorld);
        }
      });
    }

    const delta = new THREE.Vector3().subVectors(targetPtWorld, effectiveSourcePt);

    uniqueKeys.forEach(k => {
      if (worldVerts[k]) {
        worldVerts[k].add(delta);
        const newLocal = worldVerts[k].applyMatrix4(invMat);
        writeLocalVertex(el, k, newLocal);
      }
    });

    if (el.preview_controller && typeof el.preview_controller.updateGeometry === 'function') {
      el.preview_controller.updateGeometry(el);
    } else if (el.preview_controller) {
      el.preview_controller.updateTransform(el);
    }
    return true;
  }

  function clearVisuals() {
    if (!snapGroup) return;
    while (snapGroup.children.length > 0) {
      const child = snapGroup.children[0];
      if (child.geometry) child.geometry.dispose();
      if (child.material) child.material.dispose();
      snapGroup.remove(child);
    }
  }

  function addLineHighlight(verts, closed, colorHex, widthPx = 2) {
    const pts = closed ? [...verts, verts[0]] : verts;
    if (pts.length < 2) return;

    if (typeof THREE.Line2 !== 'undefined' && typeof THREE.LineGeometry !== 'undefined' && typeof THREE.LineMaterial !== 'undefined') {
      const flat = [];
      pts.forEach(p => flat.push(p.x, p.y, p.z));
      const geo = new THREE.LineGeometry();
      geo.setPositions(flat);

      const preview = Preview.selected;
      const w = preview && preview.canvas ? preview.canvas.clientWidth : window.innerWidth;
      const h = preview && preview.canvas ? preview.canvas.clientHeight : window.innerHeight;

      const mat = new THREE.LineMaterial({
        color: colorHex,
        linewidth: widthPx,
        resolution: new THREE.Vector2(w, h),
        depthTest: false,
        depthWrite: false,
        transparent: true
      });
      const line2 = new THREE.Line2(geo, mat);
      line2.renderOrder = 9998;
      snapGroup.add(line2);
      return;
    }

    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({
      color: colorHex,
      linewidth: widthPx,
      depthTest: false,
      depthWrite: false,
      transparent: true
    });
    const line = new THREE.Line(geo, mat);
    line.renderOrder = 9998;
    snapGroup.add(line);
  }

  function addFaceHighlight(verts, colorHex, opacity) {
    if (verts.length >= 3) {
      const triPositions = [];
      for (let i = 1; i < verts.length - 1; i++) {
        triPositions.push(
          verts[0].x, verts[0].y, verts[0].z,
          verts[i].x, verts[i].y, verts[i].z,
          verts[i + 1].x, verts[i + 1].y, verts[i + 1].z
        );
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(triPositions, 3));
      const mat = new THREE.MeshBasicMaterial({
        color: colorHex,
        opacity,
        transparent: true,
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = 9997;
      snapGroup.add(mesh);
    }
    addLineHighlight(verts, true, colorHex, 2);
  }

  function addPointSprite(pos, colorHex, size) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([pos.x, pos.y, pos.z], 3));
    const mat = new THREE.PointsMaterial({
      color: colorHex,
      size,
      sizeAttenuation: false,
      depthTest: false,
      depthWrite: false,
      transparent: true
    });
    const pt = new THREE.Points(geo, mat);
    pt.renderOrder = 9999;
    snapGroup.add(pt);
  }

  function renderOverlay() {
    clearVisuals();
    if (!snapGroup || !activeMode) return;

    if (originRef && step === 'pick_origin_point') {
      if (originRef.type === 'face') addFaceHighlight(originRef.vertices, COLOR_PINK_FILL, 0.24);
      else addLineHighlight(originRef.vertices, false, COLOR_PINK, 2);
    }

    if (targetRef && step === 'pick_target_point') {
      if (targetRef.type === 'face') addFaceHighlight(targetRef.vertices, COLOR_PINK_FILL, 0.24);
      else addLineHighlight(targetRef.vertices, false, COLOR_PINK, 2);
    }

    if (hoveredRef && (step === 'pick_origin_ref' || step === 'pick_target_ref')) {
      if (hoveredRef.type === 'face') addFaceHighlight(hoveredRef.vertices, COLOR_PINK_FILL, 0.22);
      else addLineHighlight(hoveredRef.vertices, false, COLOR_PINK, 2);
    }

    if (sourcePoint && (step === 'pick_target_ref' || step === 'pick_target_point')) {
      addPointSprite(sourcePoint, COLOR_LOCKED_PT, 12);
    }

    if (step === 'pick_origin_point' || step === 'pick_target_point') {
      currentCandidates.forEach((cand, idx) => {
        const isHovered = idx === hoveredCandidateIdx;
        let color = COLOR_VERTEX;
        if (cand.type === 'edge') color = COLOR_EDGE_MID;
        else if (cand.type === 'face') color = COLOR_FACE_MID;
        if (isHovered) color = COLOR_HOVER_PT;
        addPointSprite(cand.pos, color, isHovered ? 14 : 10);
      });
    }
  }

  function findHoveredRef(event, preview, allowedElements, excludedElements) {
    const rect = preview.canvas.getBoundingClientRect();
    const mouseX = event.clientX - rect.left;
    const mouseY = event.clientY - rect.top;

    const hit = preview.raycast(event);
    const hitEl = hit && hit.element ? hit.element : null;

    if (activeMode === 'face') {
      if (!hitEl || !hit.face) return null;
      if (allowedElements && allowedElements.length > 0 && !allowedElements.includes(hitEl)) return null;
      if (excludedElements && excludedElements.includes(hitEl)) return null;

      const faces = getElementWorldFaces(hitEl);
      const match = faces.find(f => String(f.key) === String(hit.face));
      return match
        ? { type: 'face', element: hitEl, vertices: match.vertices, vertexKeys: match.vertexKeys, normal: match.normal }
        : null;
    }

    let targetElements = [];
    if (allowedElements && allowedElements.length > 0) {
      targetElements = allowedElements;
    } else if (hitEl && (!excludedElements || !excludedElements.includes(hitEl))) {
      targetElements = [hitEl];
    }

    let bestEdge = null;
    let bestDist = 20;

    targetElements.forEach(el => {
      getElementWorldEdges(el).forEach(edge => {
        const a = projectToScreen(edge.vertices[0], preview.camera, rect);
        const b = projectToScreen(edge.vertices[1], preview.camera, rect);
        const d = distToSegment2D(mouseX, mouseY, a.x, a.y, b.x, b.y);
        if (d < bestDist) {
          bestDist = d;
          bestEdge = edge;
        }
      });
    });

    return bestEdge;
  }

  function findHoveredCandidateIdx(event, preview, maxPx = 20) {
    if (!preview || !preview.camera || currentCandidates.length === 0) return -1;
    const rect = preview.canvas.getBoundingClientRect();
    const mouseX = event.clientX - rect.left;
    const mouseY = event.clientY - rect.top;

    let bestIdx = -1;
    let bestDist = maxPx;

    currentCandidates.forEach((cand, idx) => {
      const p = projectToScreen(cand.pos, preview.camera, rect);
      const d = Math.hypot(p.x - mouseX, p.y - mouseY);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = idx;
      }
    });

    return bestIdx;
  }

  function onMouseMove(event) {
    if (!activeMode) return;
    const preview = Preview.selected;
    if (!preview) return;

    if (step === 'pick_origin_ref') {
      hoveredRef = findHoveredRef(event, preview, sourceElements.length > 0 ? sourceElements : null, null);
      renderOverlay();
    } else if (step === 'pick_target_ref') {
      const excluded = settings.scope === 'pivot' ? null : sourceElements;
      hoveredRef = findHoveredRef(event, preview, null, excluded);
      renderOverlay();
    } else if (step === 'pick_origin_point' || step === 'pick_target_point') {
      const idx = findHoveredCandidateIdx(event, preview);
      if (idx !== hoveredCandidateIdx) {
        hoveredCandidateIdx = idx;
        renderOverlay();
      }
    }
  }

  function onKeyDown(event) {
    if (!activeMode) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      Blockbench.showQuickMessage('Snap cancelled');
      returnToPreviousTool();
    }
  }

  function returnToPreviousTool() {
    const fallback = (typeof BarItems !== 'undefined' && BarItems.move_tool) ? BarItems.move_tool : null;
    const targetTool = (lastNonSnapTool && typeof lastNonSnapTool.select === 'function')
      ? lastNonSnapTool
      : fallback;

    if (targetTool) {
      targetTool.select();
    } else {
      deactivateMode();
    }
  }

  function executeObjectSnapTransform(opData, flipState) {
    const {
      elements,
      initialStates,
      primaryElement,
      sourcePointLocal,
      sourcePointWorld,
      targetPointWorld,
      originNormalWorld,
      targetNormalWorld,
      isFace,
      matchNormal
    } = opData;

    // Always start from the exact pre-snap transform so Flip toggles deterministically
    initialStates.forEach(restoreElementState);

    let effectiveSourcePoint = sourcePointWorld.clone();

    if (matchNormal && originNormalWorld && targetNormalWorld) {
      const qDelta = computeWorldDeltaQuaternion(
        originNormalWorld,
        targetNormalWorld,
        isFace,
        flipState
      );

      elements.forEach(el => applyWorldRotationToElement(el, qDelta));

      if (primaryElement && primaryElement.mesh && sourcePointLocal) {
        primaryElement.mesh.updateWorldMatrix(true, false);
        effectiveSourcePoint = sourcePointLocal.clone().applyMatrix4(primaryElement.mesh.matrixWorld);
      }
    }

    const deltaWorld = new THREE.Vector3().subVectors(targetPointWorld, effectiveSourcePoint);
    translateElementsWorld(elements, deltaWorld);
  }

  function handlePostSnapFlip() {
    if (!lastSnapOp || !settings.matchNormal || settings.scope !== 'object') return;

    const currentSelected = Outliner.selected;
    const sameSelection =
      lastSnapOp.elements.length > 0 &&
      lastSnapOp.elements.every(el => currentSelected.includes(el));

    if (!sameSelection) return;

    Undo.initEdit({ elements: lastSnapOp.elements });
    executeObjectSnapTransform(lastSnapOp, settings.flipNormal);
    Undo.finishEdit('Flip Snapped Orientation');
    Canvas.updateAllPositions();
    updateSelection();
  }

  function onCanvasClick(data) {
    const preview = Preview.selected;
    if (!preview) return;
    const label = activeMode === 'edge' ? 'edge' : 'face';

    if (step === 'pick_origin_ref') {
      const ref = hoveredRef || findHoveredRef(data.event, preview, sourceElements.length > 0 ? sourceElements : null, null);
      if (!ref) return;

      if (sourceElements.length === 0 && ref.element) {
        if (typeof ref.element.select === 'function') {
          ref.element.select();
        }
        sourceElements = Outliner.selected.length > 0 ? Outliner.selected.slice() : [ref.element];
      }

      originRef = ref;
      hoveredRef = null;
      currentCandidates = getRefSnapPoints(originRef);
      hoveredCandidateIdx = -1;
      step = 'pick_origin_point';
      Blockbench.showQuickMessage(`Origin ${label} locked — click a vertex or midpoint`);
      renderOverlay();
      return;
    }

    if (step === 'pick_origin_point') {
      const idx = hoveredCandidateIdx !== -1
        ? hoveredCandidateIdx
        : findHoveredCandidateIdx(data.event, preview);
      if (idx === -1) return;
      sourcePoint = currentCandidates[idx].pos.clone();
      currentCandidates = [];
      hoveredCandidateIdx = -1;
      step = 'pick_target_ref';
      Blockbench.showQuickMessage(`Origin point set — hover and click a target ${label}`);
      renderOverlay();
      return;
    }

    if (step === 'pick_target_ref') {
      const excluded = settings.scope === 'pivot' ? null : sourceElements;
      const ref = hoveredRef || findHoveredRef(data.event, preview, null, excluded);
      if (!ref) return;
      targetRef = ref;
      hoveredRef = null;
      currentCandidates = getRefSnapPoints(targetRef);
      hoveredCandidateIdx = -1;
      step = 'pick_target_point';
      Blockbench.showQuickMessage(
        settings.scope === 'pivot'
          ? `Target ${label} locked — click where to place the Pivot Point`
          : `Target ${label} locked — click destination vertex or midpoint`
      );
      renderOverlay();
      return;
    }

    if (step === 'pick_target_point') {
      const idx = hoveredCandidateIdx !== -1
        ? hoveredCandidateIdx
        : findHoveredCandidateIdx(data.event, preview);
      if (idx === -1) return;
      const targetPoint = currentCandidates[idx].pos.clone();

      // 1. Pivot Point scope
      if (settings.scope === 'pivot') {
        Undo.initEdit({ elements: sourceElements });
        snapPivotToWorldPoint(sourceElements, targetPoint);
        Undo.finishEdit('Snap Pivot Point');
        Canvas.updateAllPositions();
        updateSelection();
        lastSnapOp = null;
        returnToPreviousTool();
        return;
      }

      const primaryEl = originRef.element;

      // 2. Edge / Face Sub-Element scope
      if (settings.scope === 'subelement') {
        Undo.initEdit({ elements: [primaryEl] });
        const ok = transformSubElementVertices(
          originRef,
          sourcePoint,
          targetPoint,
          targetRef.normal ? targetRef.normal.clone() : null,
          activeMode === 'face',
          settings.matchNormal,
          settings.flipNormal
        );
        if (ok) {
          Undo.finishEdit(
            (activeMode === 'edge' ? 'Snap Edge Vertices' : 'Snap Face Vertices') +
            (settings.matchNormal ? ' (Match Normal)' : '')
          );
          Canvas.updateAllPositions();
          updateSelection();
        } else {
          Undo.cancelEdit();
        }
        lastSnapOp = null;
        returnToPreviousTool();
        return;
      }

      // 3. Whole Object scope
      let sourcePointLocal = null;
      if (primaryEl && primaryEl.mesh) {
        primaryEl.mesh.updateWorldMatrix(true, false);
        const invMat = primaryEl.mesh.matrixWorld.clone().invert();
        sourcePointLocal = sourcePoint.clone().applyMatrix4(invMat);
      }

      const opData = {
        elements: sourceElements.slice(),
        initialStates: sourceElements.map(captureElementState),
        primaryElement: primaryEl,
        sourcePointLocal,
        sourcePointWorld: sourcePoint.clone(),
        targetPointWorld: targetPoint.clone(),
        originNormalWorld: originRef.normal ? originRef.normal.clone() : null,
        targetNormalWorld: targetRef.normal ? targetRef.normal.clone() : null,
        isFace: activeMode === 'face',
        matchNormal: settings.matchNormal
      };

      Undo.initEdit({ elements: opData.elements });
      executeObjectSnapTransform(opData, settings.flipNormal);
      Undo.finishEdit(
        (activeMode === 'edge' ? 'Edge Midpoint Snap' : 'Face Center Snap') +
        (settings.matchNormal ? ' (Match Normal)' : '')
      );
      Canvas.updateAllPositions();
      updateSelection();

      lastSnapOp = opData;
      returnToPreviousTool();
    }
  }

  function resetState() {
    step = settings.scope === 'pivot' ? 'pick_target_ref' : 'pick_origin_ref';
    hoveredRef = null;
    originRef = null;
    sourcePoint = null;
    targetRef = null;
    currentCandidates = [];
    hoveredCandidateIdx = -1;
    clearVisuals();
  }

  function syncPanelMode() {
    if (snapPanel && snapPanel.vue) {
      snapPanel.vue.mode = activeMode;
    }
  }

  function onToolSelected() {
    if (Toolbox.selected && Toolbox.selected !== edgeSnapTool && Toolbox.selected !== faceSnapTool) {
      lastNonSnapTool = Toolbox.selected;
    }
  }

  function onUndoRedo() {
    if (!activeMode) {
      clearVisuals();
      return;
    }
    sourceElements = Outliner.selected.slice();
    resetState();
  }

  function activateMode(mode) {
    const selected = Outliner.selected.slice();
    if (settings.scope === 'pivot' && selected.length === 0) {
      Blockbench.showQuickMessage('Select an object first to move its Pivot Point');
      setTimeout(() => returnToPreviousTool(), 0);
      return;
    }

    activeMode = mode;
    sourceElements = selected;
    resetState();
    syncPanelMode();

    const label = mode === 'edge' ? 'edge' : 'face';
    let promptMsg;
    if (settings.scope === 'pivot') {
      promptMsg = `Hover and click any ${label} to snap Pivot Point to (Esc to cancel)`;
    } else if (sourceElements.length > 0) {
      promptMsg = `Hover and click an origin ${label} on your selected element (Esc to cancel)`;
    } else {
      promptMsg = `Hover and click any origin ${label} to select its object and start (Esc to cancel)`;
    }

    Blockbench.showQuickMessage(promptMsg);
    window.removeEventListener('pointermove', onMouseMove);
    window.removeEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointermove', onMouseMove);
    window.addEventListener('keydown', onKeyDown, true);
  }

  function deactivateMode() {
    window.removeEventListener('pointermove', onMouseMove);
    window.removeEventListener('keydown', onKeyDown, true);
    activeMode = null;
    sourceElements = [];
    resetState();
    syncPanelMode();
  }

  Plugin.register('super_snap', {
    title: 'Super Snap',
    author: 'Henry Bastos da Silva',
    icon: 'https://raw.githubusercontent.com/henrybastos/super-snap/main/super-snap-icon.png',
    description: 'Guided edge midpoint and face center snapping for objects, edges/faces, or pivot points.',
    tags: ['Tools', 'Modeling', 'Workflow'],
    version: '1.0.0',
    min_version: '5.0.0',
    variant: 'both',
    onload() {
      snapGroup = new THREE.Group();
      snapGroup.name = 'midpoint_snap_overlay';
      getScene().add(snapGroup);

      if (Toolbox.selected) lastNonSnapTool = Toolbox.selected;

      Blockbench.on('select_tool', onToolSelected);
      Blockbench.on('undo', onUndoRedo);
      Blockbench.on('redo', onUndoRedo);

      edgeSnapTool = new Tool('edge_midpoint_snap_tool', {
        name: 'Edge Midpoint Snap',
        icon: 'linear_scale',
        category: 'tools',
        toolbar: 'tools',
        modes: ['edit'],
        selectElements: false,
        onSelect: () => activateMode('edge'),
        onUnselect: deactivateMode,
        onCanvasClick
      });

      faceSnapTool = new Tool('face_center_snap_tool', {
        name: 'Face Center Snap',
        icon: 'center_focus_strong',
        category: 'tools',
        toolbar: 'tools',
        modes: ['edit'],
        selectElements: false,
        onSelect: () => activateMode('face'),
        onUnselect: deactivateMode,
        onCanvasClick
      });

      snapPanel = new Panel('midpoint_snap_panel', {
        name: 'Snap Tools',
        icon: 'center_focus_strong',
        default_position: {
          slot: 'right_bar',
          float_position: [0, 0],
          float_size: [260, 165],
          height: 150
        },
        component: {
          data() {
            return {
              mode: activeMode,
              moveObject: settings.scope === 'object',
              moveSubElement: settings.scope === 'subelement',
              movePivot: settings.scope === 'pivot',
              matchNormal: settings.matchNormal,
              flipNormal: settings.flipNormal
            };
          },
          methods: {
            selectEdge() {
              if (edgeSnapTool) edgeSnapTool.select();
            },
            selectFace() {
              if (faceSnapTool) faceSnapTool.select();
            },
            setExclusiveScope(nextScope) {
              settings.scope = nextScope;
              this.moveObject = nextScope === 'object';
              this.moveSubElement = nextScope === 'subelement';
              this.movePivot = nextScope === 'pivot';
              if (activeMode) {
                if (nextScope === 'pivot' && Outliner.selected.length === 0) {
                  Blockbench.showQuickMessage('Select an object first to move its Pivot Point');
                  returnToPreviousTool();
                } else {
                  resetState();
                }
              }
            },
            onMoveObjectChange() {
              this.setExclusiveScope('object');
            },
            onMoveSubElementChange() {
              this.setExclusiveScope('subelement');
            },
            onMovePivotChange() {
              this.setExclusiveScope('pivot');
            },
            onMatchNormalChange() {
              settings.matchNormal = this.matchNormal;
            },
            onFlipChange() {
              settings.flipNormal = this.flipNormal;
              if (!activeMode) {
                handlePostSnapFlip();
              }
            }
          },
          template: `
            <div style="display: flex; flex-direction: column; gap: 8px; padding: 8px;">
              <div style="display: flex; gap: 4px; width: 100%;">
                <button
                  class="tool"
                  :class="{ selected: mode === 'edge' }"
                  @click="selectEdge"
                  title="Edge Midpoint Snap"
                  style="flex: 1; height: 30px; display: flex; align-items: center; justify-content: center; gap: 6px; margin: 0;"
                >
                  <i class="material-icons" style="font-size: 16px;">linear_scale</i>
                  <span>Edge</span>
                </button>
                <button
                  class="tool"
                  :class="{ selected: mode === 'face' }"
                  @click="selectFace"
                  title="Face Center Snap"
                  style="flex: 1; height: 30px; display: flex; align-items: center; justify-content: center; gap: 6px; margin: 0;"
                >
                  <i class="material-icons" style="font-size: 16px;">center_focus_strong</i>
                  <span>Face</span>
                </button>
              </div>
              <div style="display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 0 2px;">
                <span style="color: var(--color-subtle_text); font-size: 1em; white-space: nowrap;">Move:</span>
                <label style="display: flex; align-items: center; gap: 4px; cursor: pointer; font-size: 1em;">
                  <input type="checkbox" v-model="moveObject" @change="onMoveObjectChange" />
                  <span>Object</span>
                </label>
                <label style="display: flex; align-items: center; gap: 4px; cursor: pointer; font-size: 1em;">
                  <input type="checkbox" v-model="moveSubElement" @change="onMoveSubElementChange" />
                  <span>Edge / Face</span>
                </label>
                <label style="display: flex; align-items: center; gap: 4px; cursor: pointer; font-size: 1em;">
                  <input type="checkbox" v-model="movePivot" @change="onMovePivotChange" />
                  <span>Pivot</span>
                </label>
              </div>
              <div
                v-if="!movePivot"
                style="display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 0 2px;"
              >
                <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; font-size: 1em;">
                  <input type="checkbox" v-model="matchNormal" @change="onMatchNormalChange" />
                  <span>Match Normal</span>
                </label>
                <label
                  v-if="matchNormal"
                  style="display: flex; align-items: center; gap: 6px; cursor: pointer; font-size: 1em; color: var(--color-subtle_text);"
                  title="Flip target orientation by 180 degrees (also works immediately after snapping)"
                >
                  <input type="checkbox" v-model="flipNormal" @change="onFlipChange" />
                  <span>Flip</span>
                </label>
              </div>
            </div>
          `
        }
      });
    },
    onunload() {
      Blockbench.removeListener('select_tool', onToolSelected);
      Blockbench.removeListener('undo', onUndoRedo);
      Blockbench.removeListener('redo', onUndoRedo);
      deactivateMode();
      if (snapGroup && snapGroup.parent) snapGroup.parent.remove(snapGroup);
      if (edgeSnapTool) edgeSnapTool.delete();
      if (faceSnapTool) faceSnapTool.delete();
      if (snapPanel) snapPanel.delete();
    }
  });
})();