# Agent Instructions

1. **Always update the plugin version when updating the code**: Whenever you modify `super_snap.js`, bump the `version` field in `Plugin.register('super_snap', { ... })` accordingly.
2. **Always make sure all operations are reversible and non-destructive**: Wrap all model/scene mutations in Blockbench `Undo.initEdit(...)` / `Undo.finishEdit(...)` (or `Undo.cancelEdit()` on failure/abort) and ensure every action can be cleanly undone without leaving residual state or geometry corruption.
