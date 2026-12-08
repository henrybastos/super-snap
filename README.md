# Super Snap

**Super Snap** is a Blockbench plugin that provides guided edge midpoint, face center, and vertex snapping designed to make precision alignment easier without disrupting the regular Blockbench workflow.

<p align="center">
  <img src="super-snap-logo.png" alt="Super Snap Logo" width="222" />
</p>

> [!WARNING]
> This plugin was vibe coded with AI and may present unknown instabilities (which is why it has not been published as an official Blockbench plugin). Always make backups of your projects and use it at your own risk.

## Showcase

<video src="https://github-production-user-asset-6210df.s3.amazonaws.com/52334388/734252722-570463ba-158b-4916-9add-e57c846583a8.mp4?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAVCODYLSA53PQK4ZA%2F20261208%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20261208T172249Z&X-Amz-Expires=300&X-Amz-Signature=a75b91b9fbc70a5592131d60eaa196ee6bccdfd20fc918d44d5b5623f3ffffcf&X-Amz-SignedHeaders=host&response-content-type=video%2Fmp4" controls muted width="100%">
  Your browser does not support embedded video. <a href="super-snap-showcase-video.mp4">Watch the showcase video</a>.
</video>

## Snap Modes

Activate either mode from the **Snap Tools** panel or the **Edit** mode toolbar:

- **Edge Midpoint Snap**: Hover and click any edge on a Cube or Mesh, then pick an endpoint vertex or the edge midpoint.
- **Face Center Snap**: Hover and click any face on a Cube or Mesh, then pick a corner vertex or the face center.

## Operations & Scopes

Choose **Snap** (4-click: pick reference and exact vertex/midpoint) or **Align** (2-click: align edge midpoints or face centers along selected **X / Y / Z** axes) in the **Snap Tools** panel:

- **Snap → Object**: Translates (and optionally rotates) the selected element(s) so the picked origin point aligns with the picked target point. If nothing is selected beforehand, clicking an origin edge or face selects that element automatically.
- **Snap → Edge / Face**: Moves (and optionally rotates) only the vertices of the picked origin edge or face on a **Mesh**, leaving the rest of the mesh untouched.
- **Snap → Pivot**: Moves the selected element(s)' pivot point (`origin` / `position`) to any target vertex, edge midpoint, or face center while keeping all geometry fixed in world space.
- **Align → Object / Edge / Face** (with **Axis: X / Y / Z**): Aligns the origin edge midpoint or face center to the target edge midpoint or face center along only the checked **X**, **Y**, and/or **Z** axes.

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

## Installation

Because this plugin is not published in the official Blockbench Plugin Store, you can load it directly from its URL:

1. Open **Blockbench**.
2. Go to **File** → **Plugins...** to open the Plugins window.
3. Click the **Load Plugin from URL** button (the globe/link icon in the top-right corner of the Plugins window).
4. Paste the following URL and confirm:
   ```text
   https://raw.githubusercontent.com/henrybastos/super-snap/main/super_snap.js
   ```

## Requirements

- Blockbench `5.0.0` or higher (Desktop & Web).
