**Super Snap** provides guided edge midpoint, face center, and vertex snapping designed to make precision alignment easier without disrupting the regular Blockbench workflow (which differs from traditional 3D modeling software such as Blender).

## Snap Modes
Activate either mode from the **Snap Tools** panel or the **Edit** mode toolbar:
- **Edge Midpoint Snap**: Hover and click any edge on a Cube or Mesh, then pick an endpoint vertex or the edge midpoint.
- **Face Center Snap**: Hover and click any face on a Cube or Mesh, then pick a corner vertex or the face center.

## Operations & Scopes
Choose **Snap** (4-click: pick reference and exact vertex/midpoint) or **Align** (2-click: align edge midpoints or face centers along selected **X / Y / Z** axes) in the **Snap Tools** panel:
- **Snap → Object / Edge / Face / Pivot**:
  - **Object**: Translates (and optionally rotates) the selected element(s) so the picked origin point aligns with the picked target point. If nothing is selected beforehand, clicking an origin edge or face selects that element automatically.
  - **Edge / Face**: Moves (and optionally rotates) only the vertices of the picked origin edge or face on a **Mesh**, leaving the rest of the mesh untouched.
  - **Pivot**: Moves the selected element(s)' pivot point (`origin` / `position`) to any target vertex, edge midpoint, or face center while keeping all geometry fixed in world space.
- **Align → Object / Edge / Face** (with **Axis: X / Y / Z**):
  - Aligns the origin edge midpoint or face center to the target edge midpoint or face center along only the checked **X**, **Y**, and/or **Z** axes.

## Alignment Options
Available for **Object** and **Edge / Face** scopes (in both **Snap** and **Align**):
- **Match Normal**: Rotates the snapped element or sub-element vertices to align the origin edge direction or face normal with the target.
- **Flip**: Inverts the target normal/direction alignment by 180°. In **Object** scope, toggling **Flip** right after snapping flips the last snapped orientation with Undo support.
- **Preserve Normals** (**Align → Edge / Face** only): Projects each vertex along its connected non-selected edges onto the target plane, keeping tapered shapes coplanar instead of shearing them.

## Workflow
1. Select your **Snap** or **Align** scope (and **X / Y / Z** axes if using **Align**), plus optional **Match Normal** / **Flip** settings.
2. Click **Edge** or **Face** in **Snap Tools** (or select the tool from the Edit toolbar). Click an active button again to cancel.
3. Follow the on-screen prompts to pick your origin and target references (and vertices/midpoints when using **Snap**).
4. Press `Esc` at any time to cancel and return to your previous tool.
