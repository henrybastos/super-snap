(function() {
  let edgeSnapTool, faceSnapTool, snapPanel;
  let snapGroup;
  let activeMode = null; // 'edge' | 'face' | null
  let lastNonSnapTool = null;

  const settings = {
    operation: 'snap',   // 'snap' | 'align'
    scope: 'object',     // 'object' | 'subelement' | 'pivot' ('pivot' only for 'snap')
    alignAxes: { x: true, y: true, z: true },
    preserveNormals: false,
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

  function setStatusPrompt(msg) {
    if (typeof Blockbench !== 'undefined' && typeof Blockbench.setStatusBarText === 'function') {
      Blockbench.setStatusBarText(msg || '');
    }
  }

  function showBottomStatus(msg, duration = 2000) {
    if (typeof Blockbench !== 'undefined' && typeof Blockbench.showStatusMessage === 'function') {
      Blockbench.showStatusMessage(msg, duration);
    }
  }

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

  function applyAxisMask(vec, axes) {
    if (!axes) return vec;
    if (!axes.x) vec.x = 0;
    if (!axes.y) vec.y = 0;
    if (!axes.z) vec.z = 0;
    return vec;
  }

  function getVertexSlideDirection(el, vertKey, vertWorld, selectedSet, mat, refDir) {
    if (!el || !el.faces || !el.vertices) return null;
    const seenNeighbors = new Set();
    const sumDir = new THREE.Vector3();
    let count = 0;

    Object.values(el.faces).forEach(face => {
      const rawKeys = typeof face.getSortedVertices === 'function'
        ? face.getSortedVertices()
        : (face.vertices || []);
      const idx = rawKeys.indexOf(vertKey);
      if (idx === -1 || rawKeys.length < 2) return;

      const n = rawKeys.length;
      const neighbors = [rawKeys[(idx - 1 + n) % n], rawKeys[(idx + 1) % n]];
      neighbors.forEach(nKey => {
        if (!nKey || selectedSet.has(nKey) || seenNeighbors.has(nKey)) return;
        seenNeighbors.add(nKey);
        const localN = toVec3(el.vertices[nKey]);
        if (!localN) return;
        const neighborWorld = localN.applyMatrix4(mat);
        const dir = new THREE.Vector3().subVectors(vertWorld, neighborWorld);
        if (dir.lengthSq() < 1e-12) return;
        dir.normalize();
        if (refDir && dir.dot(refDir) < 0) dir.negate();
        sumDir.add(dir);
        count++;
      });
    });

    return (count > 0 && sumDir.lengthSq() > 1e-10) ? sumDir.normalize() : null;
  }

  function computeTargetPlaneNormal(targetNormalWorld, isFace, alignAxes, delta) {
    if (isFace && targetNormalWorld) {
      const masked = applyAxisMask(targetNormalWorld.clone(), alignAxes);
      if (masked.lengthSq() > 1e-8) return masked.normalize();
    }
    if (delta && delta.lengthSq() > 1e-10) {
      return delta.clone().normalize();
    }
    return null;
  }

  function transformSubElementVertices(ref, sourcePtWorld, targetPtWorld, targetNormalWorld, isFace, matchNormal, flipState, alignAxes = null, preserveNormals = false) {
    const el = ref.element;
    if (!el || !el.vertices || !ref.vertexKeys || ref.vertexKeys.length === 0) {
      showBottomStatus('Edge/Face-only snap requires a Mesh (convert Cube to Mesh first)', 2500);
      return false;
    }

    el.mesh.updateWorldMatrix(true, false);
    const mat = el.mesh.matrixWorld.clone();
    const invMat = mat.clone().invert();

    const uniqueKeys = Array.from(new Set(ref.vertexKeys));
    const selectedSet = new Set(uniqueKeys);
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

    const delta = applyAxisMask(
      new THREE.Vector3().subVectors(targetPtWorld, effectiveSourcePt),
      alignAxes
    );
    const planeNormal = preserveNormals
      ? computeTargetPlaneNormal(targetNormalWorld, isFace, alignAxes, delta)
      : null;

    uniqueKeys.forEach(k => {
      if (worldVerts[k]) {
        let moved = false;
        if (preserveNormals && planeNormal) {
          const slideDir = getVertexSlideDirection(el, k, worldVerts[k], selectedSet, mat, planeNormal);
          if (slideDir) {
            const denom = slideDir.dot(planeNormal);
            if (Math.abs(denom) > 1e-4) {
              const t = new THREE.Vector3().subVectors(targetPtWorld, worldVerts[k]).dot(planeNormal) / denom;
              worldVerts[k].addScaledVector(slideDir, t);
              moved = true;
            }
          }
        }
        if (!moved) {
          worldVerts[k].add(delta);
        }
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
      returnToPreviousTool();
      showBottomStatus('Snap cancelled', 1200);
    }
  }

  function returnToPreviousTool() {
    deactivateMode();
    const fallback = (typeof BarItems !== 'undefined' && BarItems.move_tool) ? BarItems.move_tool : null;
    const targetTool = (
      lastNonSnapTool &&
      lastNonSnapTool !== edgeSnapTool &&
      lastNonSnapTool !== faceSnapTool &&
      typeof lastNonSnapTool.select === 'function'
    )
      ? lastNonSnapTool
      : fallback;

    if (targetTool && Toolbox.selected !== targetTool) {
      targetTool.select();
    }
  }

  function getRefCenterPoint(ref) {
    if (!ref || !ref.vertices || ref.vertices.length === 0) return null;
    const center = new THREE.Vector3();
    ref.vertices.forEach(v => center.add(v));
    return center.divideScalar(ref.vertices.length);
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
      matchNormal,
      alignAxes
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

      elements.forEach(el => {
        if (!el || !el.mesh) return;
        el.mesh.updateWorldMatrix(true, false);
        const pivotWorld = new THREE.Vector3();
        el.mesh.getWorldPosition(pivotWorld);

        applyWorldRotationToElement(el, qDelta);

        const rotatedPivotWorld = pivotWorld.clone()
          .sub(sourcePointWorld)
          .applyQuaternion(qDelta)
          .add(sourcePointWorld);
        const pivotOrbitDelta = rotatedPivotWorld.sub(pivotWorld);
        if (pivotOrbitDelta.lengthSq() > 1e-12) {
          translateElementsWorld([el], pivotOrbitDelta);
        }
      });

      if (primaryElement && primaryElement.mesh && sourcePointLocal) {
        primaryElement.mesh.updateWorldMatrix(true, false);
        effectiveSourcePoint = sourcePointLocal.clone().applyMatrix4(primaryElement.mesh.matrixWorld);
      }
    }

    const deltaWorld = applyAxisMask(
      new THREE.Vector3().subVectors(targetPointWorld, effectiveSourcePoint),
      alignAxes
    );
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

  function executeCompletedTransform(targetPoint) {
    // 1. Pivot Point scope (Snap only)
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
    const isAlign = settings.operation === 'align';
    const alignAxes = isAlign ? { ...settings.alignAxes } : null;
    const opLabel = isAlign ? 'Align' : 'Snap';

    // 2. Edge / Face Sub-Element scope
    if (settings.scope === 'subelement') {
      const usePreserveNormals = isAlign && settings.preserveNormals;
      Undo.initEdit({ elements: [primaryEl] });
      const ok = transformSubElementVertices(
        originRef,
        sourcePoint,
        targetPoint,
        targetRef.normal ? targetRef.normal.clone() : null,
        activeMode === 'face',
        settings.matchNormal,
        settings.flipNormal,
        alignAxes,
        usePreserveNormals
      );
      if (ok) {
        Undo.finishEdit(
          (activeMode === 'edge' ? `${opLabel} Edge Vertices` : `${opLabel} Face Vertices`) +
          (settings.matchNormal ? ' (Match Normal)' : '') +
          (usePreserveNormals ? ' (Preserve Normals)' : '')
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
      matchNormal: settings.matchNormal,
      alignAxes
    };

    Undo.initEdit({ elements: opData.elements });
    executeObjectSnapTransform(opData, settings.flipNormal);
    Undo.finishEdit(
      (activeMode === 'edge' ? `Edge Midpoint ${opLabel}` : `Face Center ${opLabel}`) +
      (settings.matchNormal ? ' (Match Normal)' : '')
    );
    Canvas.updateAllPositions();
    updateSelection();

    lastSnapOp = opData;
    returnToPreviousTool();
  }

  function onCanvasClick(data) {
    const preview = Preview.selected;
    if (!preview) return;
    const label = activeMode === 'edge' ? 'edge' : 'face';
    const isAlign = settings.operation === 'align';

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

      if (isAlign) {
        sourcePoint = getRefCenterPoint(originRef);
        currentCandidates = [];
        hoveredCandidateIdx = -1;
        step = 'pick_target_ref';
        setStatusPrompt(`Origin ${label} locked — hover and click a target ${label} to align`);
      } else {
        currentCandidates = getRefSnapPoints(originRef);
        hoveredCandidateIdx = -1;
        step = 'pick_origin_point';
        setStatusPrompt(`Origin ${label} locked — click a vertex or midpoint`);
      }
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
      setStatusPrompt(`Origin point set — hover and click a target ${label}`);
      renderOverlay();
      return;
    }

    if (step === 'pick_target_ref') {
      const excluded = settings.scope === 'pivot' ? null : sourceElements;
      const ref = hoveredRef || findHoveredRef(data.event, preview, null, excluded);
      if (!ref) return;
      targetRef = ref;
      hoveredRef = null;

      if (isAlign) {
        const targetPoint = getRefCenterPoint(targetRef);
        if (targetPoint) executeCompletedTransform(targetPoint);
        return;
      }

      currentCandidates = getRefSnapPoints(targetRef);
      hoveredCandidateIdx = -1;
      step = 'pick_target_point';
      setStatusPrompt(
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
      executeCompletedTransform(targetPoint);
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
      if (activeMode) {
        deactivateMode();
      }
    }
  }

  function onModeSelected(data) {
    if (activeMode && data && data.mode && data.mode.id !== 'edit') {
      deactivateMode();
    }
  }

  function onProjectSelected() {
    lastSnapOp = null;
    if (activeMode) {
      returnToPreviousTool();
    } else {
      resetState();
    }
    const sc = getScene();
    if (snapGroup && sc && snapGroup.parent !== sc) {
      sc.add(snapGroup);
    }
  }

  function onSelectionUpdated() {
    if (!activeMode) return;
    if (step === 'pick_origin_ref' || settings.scope === 'pivot') {
      sourceElements = Outliner.selected.slice();
      hoveredRef = null;
      renderOverlay();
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
      setTimeout(() => {
        returnToPreviousTool();
        showBottomStatus('Select an object first to move its Pivot Point', 2500);
      }, 0);
      return;
    }

    deactivateMode();

    const sc = getScene();
    if (snapGroup && sc && snapGroup.parent !== sc) {
      sc.add(snapGroup);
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

    setStatusPrompt(promptMsg);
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
    setStatusPrompt('');
  }

  Plugin.register('super_snap', {
    title: 'Super Snap',
    author: 'Henry Bastos da Silva',
    icon: 'data:image/svg+xml;base64,PD94bWwgdmVyc2lvbj0iMS4wIiBlbmNvZGluZz0iVVRGLTgiIHN0YW5kYWxvbmU9Im5vIj8+CjwhRE9DVFlQRSBzdmcgUFVCTElDICItLy9XM0MvL0RURCBTVkcgMS4xLy9FTiIgImh0dHA6Ly93d3cudzMub3JnL0dyYXBoaWNzL1NWRy8xLjEvRFREL3N2ZzExLmR0ZCI+Cjxzdmcgd2lkdGg9IjEwMCUiIGhlaWdodD0iMTAwJSIgdmlld0JveD0iMCAwIDUxMiA1MTIiIHZlcnNpb249IjEuMSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIiB4bWxuczp4bGluaz0iaHR0cDovL3d3dy53My5vcmcvMTk5OS94bGluayIgeG1sOnNwYWNlPSJwcmVzZXJ2ZSIgeG1sbnM6YWZmaW5pdHk9Imh0dHBzOi8vd3d3LmFmZmluaXR5LnN0dWRpby8iIHN0eWxlPSJmaWxsLXJ1bGU6ZXZlbm9kZDtjbGlwLXJ1bGU6ZXZlbm9kZDtzdHJva2UtbGluZWpvaW46cm91bmQ7c3Ryb2tlLW1pdGVybGltaXQ6MjsiPgogICAgPGcgaWQ9IkJhY2tncm91bmQiIHRyYW5zZm9ybT0ibWF0cml4KDAuODkxNTg2LDAsMCwwLjg5MTU4Niw1OC40NjI4OTMsOC41NTkwMzkpIj4KICAgICAgICA8cGF0aCBkPSJNMTAuMDU2LDE1OC41MTFDNy4zMDEsMTEyLjExIDkuNDE1LDEwNC40NTUgNS41NCwxMDQuMDg2QzEuMDQ2LDEwMy42NTcgMi4xNzQsMTAxLjk0NSAyLjE1Niw5Ny41QzIuMTMsOTEuMSAxLjU5LDgzLjkyNyAzLjQ2Myw4My4zODVDNC4yODEsODMuMTQ4IDIxLjI2OCw4My4yNzggMjEuNTQ0LDgzLjM1NkMyMy42OTcsODMuOTcgMjIuODE0LDg2LjQ2NSAyNi41NTgsODUuNzI0QzM5LjM1Niw4My4xOSAxMjQuNSw2OS42NTIgMjA4LjMxMiwxNS4yMTJDMjExLjgzOSwxMi45MjEgMjEwLjI1MiwxMS45NjIgMjEwLjc5Nyw0LjU0OUMyMTAuOTAxLDMuMTMgMjExLjQ2NCwyLjc4OCAyMjguNDk3LDIuOTAyQzIzNC4zNjksMi45NDIgMjI4LjA4NywxMS41NDUgMjMzLjY4LDE1LjIyOEMyODguOTM2LDUxLjYxOSAzNDguMjg4LDY5LjA3NyAzNTAuNDE0LDY5Ljc2NEMzNzAuNjcyLDc2LjMxMyA0MTcuMTQ2LDg3Ljg4MyA0MTkuMDA2LDg1LjE4MkM0MjEuMTI0LDgyLjEwOCA0MjEuNzk0LDgzLjI1OSA0MjUuNDk5LDgzLjI1N0M0MzIuNDE3LDgzLjI1NCA0MzkuNzY2LDgyLjExMyA0MzkuODUyLDg1LjQ3M0M0NDAuMzAxLDEwMy4yMDQgNDM5Ljg2NCwxMDMuNjk3IDQzOC40MTEsMTA0LjAxOEM0MzUuNzg5LDEwNC41OTcgNDM0LjE3LDEwMy43MjcgNDMzLjk5NSwxMDguNTFDNDMzLjgzMiwxMTIuOTkxIDQzMi4yMjksMTU2LjggNDMxLjc2MiwxNjQuNTE3QzQzMS40OTEsMTY4Ljk5NCA0MjkuODMzLDE5Ni40MDQgNDI4Ljk5MiwyMjAuNTEzQzQyNy4wMTYsMjc3LjA4NyA0MjUuOTI3LDI3Ni45MzkgNDIzLjk0MiwzMzMuNTEzQzQyMi4wMzUsMzg3Ljg1MSAzOTMuMTU5LDQzMC4wMyAzNTguNzgxLDQ1My45MDJDMzQ4Ljk1Niw0NjAuNzI0IDI5NS40MjgsNDk3Ljg5MyAyMzUuMjAyLDUzOC4wNTZDMjMwLjE0LDU0MS40MzEgMjMxLjI0OCw1NDIuNDQxIDIzMS42MTksNTQ4LjQ5N0MyMzEuNzczLDU1MS4wMDQgMjMwLjUyOCw1NTEuNjM5IDIyOS41MDYsNTUxLjYzOUMyMTEuOTE2LDU1MS42NCAyMTEuNDgzLDU1MS43NTQgMjEwLjkwMyw1NTAuMzc5QzIxMC43OTUsNTUwLjEyMyAyMTAuNzU4LDU0Mi41MiAyMTAuNzUzLDU0Mi40NzVDMjEwLjMyMSw1MzguNzQxIDE5My4wNDcsNTI5LjMzOCAxNjUuMjczLDUwOS44MjFDMTA5LjA0MSw0NzAuMzA3IDc4LjcxNiw0NTUuODMgNTMuMzk4LDQyNi41ODVDNDAuMjMsNDExLjM3NiAxOS42MSwzNzcuOTg0IDE3Ljk5NCwzMzQuNDg2QzE3LjUyLDMyMS43NDUgMTAuMTEyLDE2MC43OTQgMTAuMDU2LDE1OC41MTFaTTQxNS4wNDQsMjkyLjQ4OEM0MTUuMDkxLDI5MC4zMjYgNDE1LjIwOSwyODQuOTIyIDQxNi4xNzMsMjY1LjQ4M0M0MTYuNjY1LDI1NS41NjQgNDIxLjYxLDE1NS44NDcgNDIyLjAwMywxNDEuNDlDNDIyLjk2LDEwNi41NTUgNDI1LjE0OSwxMDQuNTE4IDQyMS40NTYsMTA0QzQxNi44MzgsMTAzLjM1MSA0MjAuMDE4LDk5LjEyNSA0MTguNDAzLDk3LjU5M0M0MTYuMDk4LDk1LjQwNyAzMjkuNzg3LDg3LjA2MiAyMzYuNzk5LDMwLjAwOEMyMzEuMzg1LDI2LjY4NiAyMjIuNjI4LDE4LjYgMjA5Ljc3LDI2LjkxOEMxMjIuNTA4LDgzLjM2NyAyNS42NDEsOTYuNjg0IDI0LjI5OCw5Ny4wMzZDMjIuNDU3LDk3LjUxOCAyMy4xMzYsMTAxLjQyNSAyMi45MTksMTAyLjYxOEMyMi4zNzYsMTA1LjYwNCAxOS4xNzUsMTAyLjU0MiAxOC40MTEsMTA1LjQ3NEMxOC4zMjQsMTA1LjgwNiAxOS45NjQsMTM5LjU2MyAyMC4xMDgsMTQyLjUyN0MyMC41MDEsMTUwLjYwMyAyNC41NzcsMjM0LjQ5OCAyNC44MDEsMjQzLjQ5QzI1LjI1MSwyNjEuNTIzIDI2Ljk0MiwyOTQuMTI0IDI3LjE3MSwyOTguNTI1QzI4Ljg2OSwzMzEuMjU1IDIzLjY5MywzOTkuMzI2IDkwLjc2Miw0NDYuMTI2Qzk0LjAxMSw0NDguMzkzIDE4MS42NjcsNTA4LjEwNyAxODEuNzMyLDUwOC4xNDlDMjExLjY5Nyw1MjcuMzgxIDIxMC41ODcsNTMyLjI5OCAyMjUuNTM5LDUzMC43OTVDMjI4LjgwOCw1MzAuNDY2IDMxOS4yOTcsNDY3LjQ4OSAzNDYuNDI3LDQ0OS4zOUM0MTkuMTk1LDQwMC44NDYgNDEyLjUyMiwzMzYuMDY5IDQxNS4wNDQsMjkyLjQ4OFpNMzM2Ljk5NCwzNzYuNUMzMzcuMDY5LDM4My42NDUgMzM4LjM0OCwzODkuODU0IDMzNC41MDgsMzg5Ljg3M0MzMjMuMjA5LDM4OS45MjggMzIyLjc0MiwzODguNTI2IDMxMi43NTYsMzkzLjk3MUMyNTQuNzEzLDQyNS42MTYgMjMwLjUzMSw0MzcuNDI3IDIzMC4xMjQsNDM5LjM4MUMyMjkuNjM5LDQ0MS43MSAyMzEuMTcxLDQ0Ny42NTcgMjI3LjUwOSw0NDcuNjk4QzIxNS45NDcsNDQ3LjgzIDIxMi4yMDQsNDQ4LjA2OCAyMTIuMDg5LDQ0NS41NTdDMjExLjg2NCw0NDAuNjE4IDIxMy41OSw0MzkuNjc4IDIxMC4zMjMsNDM3Ljc5QzIwNy41NDYsNDM2LjE4NiAxNDQuMjcxLDQwMi4zMTcgMTI3LjI0MiwzOTIuOTUyQzExMy4wMzEsMzg1LjEzNiAxMDUuMDUsMzkzLjk5NiAxMDQuOTIyLDM4Ny40OTVDMTA0LjYzMSwzNzIuNjk2IDEwNS4xNzksMzcyLjMxNyAxMDYuMzk0LDM3Mi4wNjlDMTExLjc1OSwzNzAuOTcxIDEwOS44MTcsMzY4LjkyMSAxMDkuNzk5LDM2My40OTlDMTA5LjcxMSwzMzcuNTcyIDExMC40NDEsMzM2LjA5NSAxMDcuNDksMzM1Ljc4NUMxMDMuNDIsMzM1LjM1OSAxMDUuMDE0LDMyOS40MjQgMTA1LjAxMywzMjQuNTAyQzEwNS4wMTMsMzIwLjExNyAxMDMuMTM0LDMxOC4wMTQgMTA3LjUxLDMxNy45MjdDMTIyLjEzNywzMTcuNjM3IDEyMi41NDcsMzE4LjEyNyAxMjIuNzcyLDMxOS40NDJDMTIzLjcxNSwzMjQuOTU2IDEyNS45MDEsMzIyLjgxOCAxMzEuNTAxLDMyMi44MDVDMTYxLjg0NCwzMjIuNzM0IDE2Mi43MTYsMzIzLjIzNyAxNjMuMTc5LDMyMS40MjRDMTYzLjc5OCwzMTkuMDAzIDE2My4wMzMsMzE3Ljk5OSAxNjUuNTE4LDMxNy45MkMxODAuNjA2LDMxNy40MzUgMTgwLjg1MiwzMTguMzM3IDE4MS4xODQsMzE5LjU1M0MxODEuNDc4LDMyMC42MjkgMTgxLjE4MSwzMjAuNTczIDE4MS4yNTMsMzMzLjQ5MkMxODEuMjc0LDMzNy4xMSAxNzYuNjY2LDMzNC43NzggMTc2LjI1OCwzMzcuNDQ3QzE3NS4yNDQsMzQ0LjA4OSAxODAuMDE3LDM0MS40MjQgMTgxLjAxOSwzNDMuNjQ3QzE4Mi4wNzgsMzQ1Ljk5NiAxNzcuNzcxLDM0OS44MjcgMTg1LjY4NCwzNTQuMTdDMjExLjg4NywzNjguNTU1IDIxMS44OSwzNjguNzc5IDIxNC40NzUsMzY4Ljg0M0MyMjYuOTM0LDM2OS4xNTMgMjI3LjM1NiwzNzAuMDczIDIzOC4yMzYsMzY0LjAxMUMyNTkuNjIxLDM1Mi4wOTUgMjYwLjg2OCwzNTIuNTQ0IDI2MC45MTEsMzQ5LjUxN0MyNjAuOTE4LDM0OS4wNDUgMjU5LjQzOCwzNDIuNzQ1IDI2My40OTYsMzQyLjQzOUMyNjQuNzUzLDM0Mi4zNDUgMjY5LjcwOCwzMzYuNTMgMjYyLjQwNCwzMzQuODk0QzI1Ny45OTEsMzMzLjkwNiAyNjUuMTU3LDMyOC4wMTYgMjU3LjI4MiwzMjMuOTIzQzI0Ni42NzksMzE4LjQxMiAxNzguNTE4LDI4Mi45ODYgMTI0LjMwMSwyNTUuOTA0QzExOC4wODEsMjUyLjc5NiAxMDUuMTQ1LDI1Ny4xNTEgMTA1LjAxOCwyNTIuNTU3QzEwNC41OSwyMzcuMTU5IDEwNS4yMzQsMjM2LjcxNCAxMDYuNTEyLDIzNi42MDVDMTExLjgyMSwyMzYuMTUxIDEwOS44MDMsMjMzLjc5NyAxMDkuODEyLDIyOC40OTlDMTA5LjgxOSwyMjMuOTM2IDEwOS45MDQsMTcyLjIgMTA5LjgyNCwxNzEuNDY2QzEwOS40MDIsMTY3LjYyMiAxMDUuMDU5LDE3MC44MTQgMTA0LjkwNSwxNjcuNDZDMTA0LjE4NSwxNTEuODA3IDEwNS4xODcsMTUxLjM5MyAxMDYuNDgsMTUxLjM2MUMxMDcuNDQyLDE1MS4zMzcgMTA3LjM1OSwxNTEuNTg0IDExOC41LDE1MS41QzEyMi40ODgsMTUxLjQ3IDEyMi4zMjEsMTUwLjU1OSAxOTIuMzE0LDExMy4xNDdDMjExLjAyMywxMDMuMTQ2IDIxMS45MDcsMTAzLjA5OCAyMTIuMDczLDk5LjQ5NEMyMTIuMjEzLDk2LjQ1NCAyMTAuMTYsOTMuMzQ1IDIxNi40OTEsOTMuNjg1QzIyMy4xNDMsOTQuMDQyIDIyOS43MzEsOTIuNDAyIDIyOS44OTgsOTUuNDMyQzIzMC4wNiw5OC4zNDcgMjI3LjcyOCwxMDEuMjI0IDIzNC43LDEwNS4xNTdDMjM2LjEzMywxMDUuOTY2IDI4NC4yMDYsMTMxLjkyOCAzMTguMjI4LDE0OS45OTdDMzI1LjIyNiwxNTMuNzEzIDMzNi44OCwxNDguODY1IDMzNi45ODEsMTUzLjQ1QzMzNy4yOSwxNjcuNTQgMzM3LjQzMSwxNjcuNzExIDMzNi41ODksMTY4LjU4MUMzMzUuMzIyLDE2OS44ODkgMzMyLjEwNCwxNjcuNjQgMzMyLjE5NywxNzIuNTA4QzMzMi43NSwyMDEuNTg4IDMyOS44OSwyMDQuNDA2IDMzNS41MzgsMjA1LjI5OUMzMzguMTMxLDIwNS43MDkgMzM3LjI1MywyMjIuNTM1IDMzNi4yNDcsMjIzLjA3NkMzMzYuMTgsMjIzLjExMiAzMjAuNjY5LDIyMy44MzYgMzE5LjUxMywyMjIuNDkxQzMxOS4yMDUsMjIyLjEzMiAzMTkuNDA0LDIxOC43MDcgMzE3LjQ4LDIxOC42NDJDMzE0LjUyMSwyMTguNTQyIDI5Ni4xMTEsMjE3LjkxOSAyODAuNDc4LDIxOC4zMDJDMjc3LjYwOSwyMTguMzcyIDI4MC4xMSwyMjMuNDMyIDI3Ni40OTcsMjIzLjQwNEMyNjIuMjQ3LDIyMy4yOTMgMjYxLjkyNSwyMjMuNzA0IDI2MS4zMzYsMjIyLjY0MkMyNjEuMDQyLDIyMi4xMTEgMjU5LjE5NCwyMDUuOTU5IDI2Mi40NzMsMjA1LjM1MUMyNjIuOTc5LDIwNS4yNTcgMjY3LjczMywyMDQuMzc1IDI2NS4zMzEsMTk5LjU4NkMyNjQuNjQ5LDE5OC4yMjYgMjYwLjgxNCwxOTkuNDE0IDI2MC43NzcsMTk2LjQ4MUMyNjAuNzMzLDE5My4wMSAyNjIuOTQ3LDE5MC41NDYgMjU2LjI2LDE4Ni45MzdDMjI4LjQ2LDE3MS45MzEgMjI4LjI0NywxNzIuMjEyIDIyNS41MDQsMTcyLjE3M0MyMTMuNDQ0LDE3Mi4wMDQgMjEzLjIxMiwxNzEuOTE1IDIwMi42NTksMTc3Ljc3OUMxODIuOSwxODguNzU3IDE4MS4xNTUsMTg4LjQ5OCAxODEuMTAxLDE5MS40ODNDMTgxLjAxNiwxOTYuMTU4IDE4My4xNywxOTguMzY1IDE3OC41MTQsMTk4LjY3OEMxNzUuMjY4LDE5OC44OTcgMTc0Ljg0OCwyMDUuNTc4IDE3OC41MzMsMjA2LjA3NkMxODMuNjU5LDIwNi43NjkgMTc5LjIwMSwyMTQuMDA5IDE4Mi43NDQsMjE2LjEwM0MxODUuNzQyLDIxNy44NzQgMjk5LjI3OSwyNzUuNTMxIDMwOC41MzQsMjgwLjQzNkMzMjEuNjcsMjg3LjM5OCAzMjIuMDg3LDI4Ni4xODkgMzI4LjUwMSwyODYuMTk4QzMyOS4xNzcsMjg2LjE5OSAzMzYuNjE0LDI4Ni4yMDkgMzM2Ljg3LDI4Ny4zNDRDMzM2Ljk2NiwyODcuNzY5IDMzNy41MTksMzAyLjY0MiAzMzYuNTk5LDMwMy41OUMzMzUuNzgyLDMwNC40MzIgMzMyLjI3OSwzMDMuNDkyIDMzMi4yMTEsMzA2LjQ3OEMzMzIuMDk3LDMxMS41MTkgMzMyLjQyMiwzMTEuNDQxIDMzMi4zMTYsMzY5LjUwMUMzMzIuMzEzLDM3MS4zODMgMzMzLjA0NSwzNzEuODA3IDMzNC40NSwzNzEuOTQ4QzMzNy42MjUsMzcyLjI2OCAzMzYuOTYxLDM3My4zNTcgMzM2Ljk5NCwzNzYuNVpNMTE3Ljk0NSwzMzkuNTAzQzExOC4yMDIsMzY5LjcwNSAxMTcuMDAyLDM3MS41MjkgMTIwLjQ2NSwzNzEuOTUyQzEyNi4zODEsMzcyLjY3NiAxMTkuMTgsMzc5LjE1NCAxMjYuMjM4LDM4Mi45ODlDMTMxLjI3LDM4NS43MjQgMTMxLjIwOCwzODUuNjIgMTg5LjI1Niw0MTYuOTVDMTk4LjUyNyw0MjEuOTU0IDE5OC40LDQyMi4wMjUgMjA3Ljc1OCw0MjcuMDIyQzIxNC44OTIsNDMwLjgzMiAyMjcuNjQ4LDQzMC43MyAyMzQuMjUyLDQyNy4wNTFDMjYzLjc4Myw0MTAuNjAyIDMxNy45NDMsMzgyLjcxOCAzMTguODM3LDM4MC42NzlDMzIwLjM0NCwzNzcuMjQzIDMxNi4xODksMzczLjMxOSAzMjIuNTk5LDM3MS44NzdDMzI0LjI0MSwzNzEuNTA4IDMyMy45ODQsMzcwLjY3MiAzMjMuOTkzLDMyMS40OTlDMzIzLjk5NSwzMTAuMTY0IDMyNC43MDUsMzA0LjU3MiAzMjIuNTU3LDMwNC4yMzlDMzE3LjYyNywzMDMuNDczIDMxOS40ODIsMzAxLjQ3IDMxOS4xMTksMjk2LjU1N0MzMTkuMDAzLDI5NC45NzkgMzE4LjIzMiwyOTUuMjUgMjM0LjMyMiwyNTEuODQ1QzE4MS42NTYsMjI0LjYwMiAxODEuNjM2LDIyMy45NzYgMTc2LjUwMSwyMjMuOTY1QzE3MS41NjUsMjIzLjk1NCAxNjMuMjI1LDIyNS4zMjMgMTYzLjE3NSwyMjEuNTE2QzE2My4wMDUsMjA4Ljc1MiAxNjIuODQxLDIwNi4zNjMgMTY1LjQ0OCwyMDYuMDc3QzE2OS4xODcsMjA1LjY2NyAxNjkuNjE0LDE5OS4xNjUgMTY1LjQ3NywxOTguNzM5QzE2Mi4zNzYsMTk4LjQxOSAxNjMuMTExLDE5My42MTMgMTYzLjE4OSwxODMuNDlDMTYzLjI0MiwxNzYuNjEyIDE3MS4zMzUsMTg1LjE1NSAxODQuMzc4LDE3OC4yNzNDMjExLjEwNSwxNjQuMTczIDIxMS42MzYsMTY0LjEwNiAyMTEuOTgsMTYxLjU0N0MyMTIuMTc3LDE2MC4wODYgMjExLjAxNiwxNTQuMjk1IDIxNC40ODksMTU0LjI2MUMyMjcuNTc5LDE1NC4xMzEgMjI5LjgwOCwxNTQuMDM3IDIyOS44OTksMTU2LjQ1OEMyMzAuMDk4LDE2MS43MzQgMjI5LjA5NSwxNjIuNjUxIDIzMy42MzEsMTY1LjI3NUMyMzUuOTYxLDE2Ni42MjMgMjU5Ljg3NiwxODAuNDU4IDI2My40NzMsMTgwLjgxOEMyNjguMjI3LDE4MS4yOTMgMjc4Ljc1MywxNzguODI0IDI3OC43ODUsMTgzLjQ5MkMyNzguODY5LDE5NS43ODIgMjc5LjkwOSwxOTguMDE3IDI3NS41NDEsMTk4LjcyN0MyNzMuMDYzLDE5OS4xMyAyNzMuMjIsMjA1LjEwOSAyNzUuNTIsMjA1LjM3NkMyNzguMTIxLDIwNS42NzggMjc4LjE5NSwyMDUuOTgxIDI3OC44NDMsMjA4LjQ1N0MyNzkuNDIsMjEwLjY2IDI4MC40MjUsMjEwLjEzMiAzMDUuNDk5LDIxMC4xMjlDMzEwLjA1MiwyMTAuMTI4IDMxOC40MzksMjEwLjgxMyAzMTguOTQ5LDIwOC42NDNDMzE5LjU4OSwyMDUuOTE1IDMxOS42NDQsMjA1LjUgMzIyLjQ2MSwyMDUuMjQ0QzMyNC43NjEsMjA1LjAzNCAzMjMuODI5LDIwMC4yNzcgMzI0LjA2NSwxNzEuNTExQzMyNC4wOTYsMTY3LjgxNiAzMTkuMzQ1LDE3MC4xNTQgMzE5LjE5OCwxNjcuNTU3QzMxOC44NjYsMTYxLjY4MiAzMjAuNDI0LDE2MC43OTMgMzE3LjIyNSwxNTguOTlDMjk0LjcyNCwxNDYuMzA4IDI0MS44NjcsMTE4LjM4MyAyMzUuMjg1LDExNC45MDVDMjMxLjY1LDExMi45ODUgMjMxLjYzMiwxMTEuMjYyIDIxNC41MTEsMTExLjc3NkMyMTAuNzA2LDExMS44OSAyMTAuMzIzLDExMy4zMjIgMTM1Ljc1MywxNTIuOTlDMTIyLjg4MywxNTkuODM2IDEyMi45NDUsMTYwLjMwNiAxMjIuODY2LDE2MS41NEMxMjIuNTI2LDE2Ni44NyAxMjQuNDU5LDE2OC42NDYgMTIwLjQ3NiwxNjkuMTY1QzExNi40MzksMTY5LjY5MSAxMTguNDQ5LDE3MS45NTcgMTE3Ljk0NywyMjYuNDk5QzExNy45NDEsMjI3LjEzNSAxMTcuMjEsMjM2LjI2OSAxMTkuNDU2LDIzNi42NzlDMTI0LjM0NSwyMzcuNTcyIDEyMi41MDYsMjM5LjUwNyAxMjIuODUzLDI0NC40NTRDMTIzLjA3NCwyNDcuNjE2IDEyNC42NjQsMjQ2Ljc2IDE4Ny4zMTMsMjc4Ljg2NEMyNDAuNjE0LDMwNi4xNzggMjQ4Ljg4NiwzMTAuMjcxIDI1NC4yNzMsMzEyLjkzNkMyNTQuNzg2LDMxMy4xOSAyNTQuNjg1LDMxMy4yNDQgMjYwLjYzMSwzMTYuMjI5QzI2NS4zMzEsMzE4LjU5IDI3OC43MjQsMzE0Ljc1OCAyNzguODA5LDMxOS40ODFDMjc5LjA3OCwzMzQuNTkyIDI3OC4yMzIsMzM0LjcwNyAyNzcuNjQzLDMzNC44NTJDMjczLjE0OCwzMzUuOTU5IDI3Mi43NCwzMzYuOTE1IDI3My45NzQsMzQxLjM3M0MyNzQuNzMyLDM0NC4xMTMgMjc4LjgwNiwzNDEuMTA2IDI3OC44MTUsMzQ1LjQ5NkMyNzguODMsMzUzLjI3OCAyNzkuNzE0LDM2MC4zMDggMjc2LjQ5MiwzNjAuMzM5QzI2NS40ODEsMzYwLjQ0NyAyNjQuOTc5LDM1OC44MTUgMjU1LjI3NiwzNjQuMDk2QzIzNi44MTYsMzc0LjE0MiAyMzAuMDM0LDM3Ni42NyAyMjkuOTI2LDM3OS41MkMyMjkuNzE0LDM4NS4xNDkgMjMwLjkxNCwzODYuMTA0IDIyOC41NjMsMzg2LjcyNEMyMjguMDk3LDM4Ni44NDcgMjE0LjAxMiwzODYuODcyIDIxMy40MzcsMzg2LjcxNEMyMDkuODM4LDM4NS43MjcgMjE1LjYyOSwzNzkuNzUyIDIwOC43NDgsMzc2LjA0NkMxODMuNjM4LDM2Mi41MjIgMTgwLjc3NSwzNjAuMjQgMTc3LjQ5OSwzNjAuMjU3QzE3MS45MTUsMzYwLjI4NiAxNjMuMzM4LDM2MS4zOTEgMTYzLjIxMSwzNTguNTQ3QzE2Mi41MiwzNDMuMTQgMTYzLjIzNiwzNDIuNzM1IDE2NC41MDQsMzQyLjUxMUMxNjguMTY3LDM0MS44NjMgMTY4LjYzMiwzNDEuMjYzIDE2OC4wNjksMzM3LjU0M0MxNjcuNjgxLDMzNC45ODEgMTYzLjY2MywzMzYuNDI5IDE2My4yOTYsMzM0LjU3MUMxNjIuMjA3LDMyOS4wNTcgMTYwLjE1NiwzMzAuOTMxIDE1NC40OTksMzMwLjkzM0wxMzIuNSwzMzAuOTIxQzEzMi4zNjEsMzMwLjkyMSAxMjMuMzg4LDMzMC4wNiAxMjIuODU4LDMzMi41NTFDMTIyLjMwNiwzMzUuMTQ2IDEyMi43MzQsMzM1LjUzNyAxMjEuNTg3LDMzNS43NThDMTE4Ljc1MiwzMzYuMzA1IDExOC43MDYsMzM2LjIzMyAxMTguNDY5LDMzNi40NzJDMTE4LjI5NiwzMzYuNjQ3IDExOC40MywzMzYuNjk0IDExNy45NDUsMzM5LjUwM1oiIHN0eWxlPSJmaWxsOnJnYigyNDksMjYsMTM4KTtmaWxsLW9wYWNpdHk6MTsiLz4KICAgIDwvZz4KPC9zdmc+Cg==',
    description: 'Guided edge midpoint and face center snapping for objects, edges/faces, or pivot points.',
    tags: ['Tools', 'Modeling', 'Workflow'],
    version: '1.1.2',
    min_version: '5.0.0',
    variant: 'both',
    onload() {
      snapGroup = new THREE.Group();
      snapGroup.name = 'midpoint_snap_overlay';
      getScene().add(snapGroup);

      if (Toolbox.selected) lastNonSnapTool = Toolbox.selected;

      Blockbench.on('select_tool', onToolSelected);
      Blockbench.on('select_mode', onModeSelected);
      Blockbench.on('select_project', onProjectSelected);
      Blockbench.on('update_selection', onSelectionUpdated);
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
          float_size: [260, 230],
          height: 215
        },
        component: {
          data() {
            return {
              mode: activeMode,
              snapObject: settings.operation === 'snap' && settings.scope === 'object',
              snapSubElement: settings.operation === 'snap' && settings.scope === 'subelement',
              snapPivot: settings.operation === 'snap' && settings.scope === 'pivot',
              alignObject: settings.operation === 'align' && settings.scope === 'object',
              alignSubElement: settings.operation === 'align' && settings.scope === 'subelement',
              alignX: settings.alignAxes.x,
              alignY: settings.alignAxes.y,
              alignZ: settings.alignAxes.z,
              preserveNormals: settings.preserveNormals,
              matchNormal: settings.matchNormal,
              flipNormal: settings.flipNormal
            };
          },
          computed: {
            isAlign() {
              return this.alignObject || this.alignSubElement;
            }
          },
          methods: {
            selectEdge() {
              if (this.mode === 'edge') {
                returnToPreviousTool();
              } else if (edgeSnapTool) {
                edgeSnapTool.select();
              }
            },
            selectFace() {
              if (this.mode === 'face') {
                returnToPreviousTool();
              } else if (faceSnapTool) {
                faceSnapTool.select();
              }
            },
            setExclusiveMode(nextOperation, nextScope) {
              settings.operation = nextOperation;
              settings.scope = nextScope;
              this.snapObject = nextOperation === 'snap' && nextScope === 'object';
              this.snapSubElement = nextOperation === 'snap' && nextScope === 'subelement';
              this.snapPivot = nextOperation === 'snap' && nextScope === 'pivot';
              this.alignObject = nextOperation === 'align' && nextScope === 'object';
              this.alignSubElement = nextOperation === 'align' && nextScope === 'subelement';
              if (activeMode) {
                if (nextOperation === 'snap' && nextScope === 'pivot' && Outliner.selected.length === 0) {
                  returnToPreviousTool();
                  showBottomStatus('Select an object first to move its Pivot Point', 2500);
                } else {
                  resetState();
                }
              }
            },
            onAlignAxisChange() {
              settings.alignAxes.x = this.alignX;
              settings.alignAxes.y = this.alignY;
              settings.alignAxes.z = this.alignZ;
            },
            onPreserveNormalsChange() {
              settings.preserveNormals = this.preserveNormals;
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
              <div style="display: flex; gap: 6px; width: 100%;">
                <button
                  class="tool"
                  :class="{ selected: mode === 'edge' }"
                  @click="selectEdge"
                  title="Edge Midpoint Snap / Align"
                  :style="{
                    flex: 1,
                    height: '30px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                    margin: 0,
                    border: mode === 'edge' ? '2px solid var(--color-accent)' : '1px solid var(--color-border)',
                    borderRadius: '4px'
                  }"
                >
                  <i class="material-icons" style="font-size: 16px;">linear_scale</i>
                  <span>Edge</span>
                </button>
                <button
                  class="tool"
                  :class="{ selected: mode === 'face' }"
                  @click="selectFace"
                  title="Face Center Snap / Align"
                  :style="{
                    flex: 1,
                    height: '30px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                    margin: 0,
                    border: mode === 'face' ? '2px solid var(--color-accent)' : '1px solid var(--color-border)',
                    borderRadius: '4px'
                  }"
                >
                  <i class="material-icons" style="font-size: 16px;">center_focus_strong</i>
                  <span>Face</span>
                </button>
              </div>
              <div style="display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 0 2px;">
                <span style="color: var(--color-subtle_text); font-size: 1em; white-space: nowrap;">Snap:</span>
                <label style="display: flex; align-items: center; gap: 4px; cursor: pointer; font-size: 1em;">
                  <input type="checkbox" v-model="snapObject" @change="setExclusiveMode('snap', 'object')" />
                  <span>Object</span>
                </label>
                <label style="display: flex; align-items: center; gap: 4px; cursor: pointer; font-size: 1em;">
                  <input type="checkbox" v-model="snapSubElement" @change="setExclusiveMode('snap', 'subelement')" />
                  <span>Edge / Face</span>
                </label>
                <label style="display: flex; align-items: center; gap: 4px; cursor: pointer; font-size: 1em;">
                  <input type="checkbox" v-model="snapPivot" @change="setExclusiveMode('snap', 'pivot')" />
                  <span>Pivot</span>
                </label>
              </div>
              <div style="display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 0 2px;">
                <span style="color: var(--color-subtle_text); font-size: 1em; white-space: nowrap;">Align:</span>
                <label style="display: flex; align-items: center; gap: 4px; cursor: pointer; font-size: 1em;">
                  <input type="checkbox" v-model="alignObject" @change="setExclusiveMode('align', 'object')" />
                  <span>Object</span>
                </label>
                <label style="display: flex; align-items: center; gap: 4px; cursor: pointer; font-size: 1em;">
                  <input type="checkbox" v-model="alignSubElement" @change="setExclusiveMode('align', 'subelement')" />
                  <span>Edge / Face</span>
                </label>
              </div>
              <div
                v-if="isAlign"
                style="display: flex; align-items: center; gap: 10px; padding: 0 2px;"
              >
                <span style="color: var(--color-subtle_text); font-size: 1em; white-space: nowrap;">Axis:</span>
                <label style="display: flex; align-items: center; gap: 4px; cursor: pointer; font-size: 1em;">
                  <input type="checkbox" v-model="alignX" @change="onAlignAxisChange" />
                  <span>X</span>
                </label>
                <label style="display: flex; align-items: center; gap: 4px; cursor: pointer; font-size: 1em;">
                  <input type="checkbox" v-model="alignY" @change="onAlignAxisChange" />
                  <span>Y</span>
                </label>
                <label style="display: flex; align-items: center; gap: 4px; cursor: pointer; font-size: 1em;">
                  <input type="checkbox" v-model="alignZ" @change="onAlignAxisChange" />
                  <span>Z</span>
                </label>
              </div>
              <div
                v-if="alignSubElement"
                style="display: flex; align-items: center; padding: 0 2px;"
                title="Project vertices along their connected non-selected edges onto the target plane (keeps tapered shapes coplanar)"
              >
                <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; font-size: 1em;">
                  <input type="checkbox" v-model="preserveNormals" @change="onPreserveNormalsChange" />
                  <span>Preserve Normals</span>
                </label>
              </div>
              <div
                v-if="!snapPivot"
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
      Blockbench.removeListener('select_mode', onModeSelected);
      Blockbench.removeListener('select_project', onProjectSelected);
      Blockbench.removeListener('update_selection', onSelectionUpdated);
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