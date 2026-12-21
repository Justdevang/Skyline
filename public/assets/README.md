# Assets & licences

Geometry, neon/billboard artwork and audio are generated in code. Surfaces and lighting use
photo-scanned material and sky captures from Poly Haven (https://polyhaven.com), all **CC0**.

## textures/pack.b64.json (Poly Haven, CC0)

asphalt_02, concrete_tiles, concrete_floor_worn_001, concrete_wall_008, rusty_metal_02, metal_plate,
gravel_concrete (built with `tools/build_texpack.py`), plus concrete_slab_wall (precast), concrete_tile_facade
(cladding), granite_tile_03 (granite), dark_brick_wall (brick), painted_metal_shutter (shutter), added with
`tools/add_texsets.cjs`. Each set: albedo + roughness in one RGBA WebP, normal map in another.

## hdri/pack.b64.json (Poly Haven, CC0)

Sky-only ("pure sky") HDRIs, 1K Radiance .hdr, for image-based lighting and reflections:
kloofendal_48d_partly_cloudy_puresky (day), kloppenheim_06_puresky (sunset), kloppenheim_07_puresky
(overcast night). Built with `tools/build_hdripack.cjs`. Pure-sky sets have no ground or landmarks, so no
real place appears in reflections.

## character/survivor.glb

- **Model, rig, textures**: supplied by the project owner (`survivor_character.blend` + its `Textures/`
  folder). Licence as per the owner's source for that character.
- **Conversion**: Blender 4.2 (bpy). Shape keys and geometry-nodes modifiers were removed, and the UDIM
  body tiles (1001–1003) were split into three materials with UVs moved into 0–1. Textures were resized
  (2K head and jacket, 1K others) and the whole file was compressed with gltf-transform (meshopt
  geometry, WebP textures): about 5.5 MB in total, down from 23 MB of .blend plus 590 MB of textures.
- **Animations** (Idle, Walk, Run): retargeted onto the character's UE5-style skeleton from the
  Mixamo-sourced clips in the three.js example `Xbot.glb`. Mixamo animations are free to use in
  projects; check Adobe's Mixamo terms before redistributing them as a standalone asset.
  Retargeting uses world-space rotation deltas with a rest-pose direction calibration, because the
  rigs differ (Mixamo T-pose vs UE5 A-pose); see `tools/retarget_blender.py`. The airborne pose
  is a frozen mid-stride frame of Run.

To replace the animations with your own (for example from Mixamo), export FBX clips for the same
character, import them into the `.blend`, and re-export the GLB with `export_animation_mode='ACTIONS'`.
