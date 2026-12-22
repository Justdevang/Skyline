# SKYLINE · Sky Runner

A third-person, explorable cyberpunk rooftop at golden hour, rendered in real time in the browser
with **three.js (r187) WebGPURenderer + TSL**, with automatic WebGL2 fallback.

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # static site in dist/
```

## Update: stable edges (no crawling or shimmering while the camera moves)

- **Patched TRAA (`src/post/traa.js`):** three's TRAA jittered in output pixels and only copied the previous-frame depth when the scene and output sizes matched. With temporal upscaling those sizes differ, so history was reprojected against stale depth and edges wobbled as the camera moved. The patched TRAA runs entirely at the scene's internal resolution (beauty buffer, history, jitter and depth history all match), and its result is then upsampled and lightly sharpened.
- **Procedural anti-aliasing:** road markings, kerbs, zebra crossings and window grids use `fwidth`-based filtering. Edges are one pixel soft, and patterns fade to their average when finer than a pixel (the procedural equivalent of mipmaps).
- **Specular anti-aliasing:** mirror glass gets slightly rougher with distance, so sun glints don't sparkle along edges.
- **Internal resolution and other tuning:** the scene now renders at 72 % (Medium), 75 % (High) and 90 % (Ultra) of native. CAS sharpening is gentler, camera motion blur is subtler and only kicks in on fast turns, and the tower LOD switch distances are pushed out (750 / 1500 m) so the switches don't show.

## Update: real physics, culling, LOD and native-resolution output

**Physics:** the car is a Rapier rigid body (Rapier is a WASM physics engine; this is `src/game/physics.ts` plus `vehicle.ts`).
- The body is a 1.5 t rounded-box hull with continuous collision detection.
- It runs at a fixed 120 Hz with an accumulator, and the render interpolates between physics states.
- Forces and torques act on it:
  - anti-grav lift (PD control on climb rate);
  - thrust along the heading, against quadratic air drag (which sets the top speed);
  - side-slip grip;
  - a yaw torque for steering;
  - a PD attitude controller that physically banks the car into turns and rights it after impacts.
- Colliders: every building, roof and walkway is a static cuboid collider, and the 14 nearest traffic cars get kinematic colliders.
- Hull damage comes from the collision impulse (the Δv the solver adds on contact).

**Visibility (`src/world/chunks.ts`):**
- Towers, LED trims, roof detail and street lights are bucketed into 560 m spatial chunks.
- Each chunk is frustum-culled and occlusion-culled. The occlusion uses a CPU software depth buffer (160×90): up to 40 nearby towers are rasterised as occluders each frame. Traffic cars are occlusion-tested too.
- LOD by distance: round towers drop from 32 to 14 to 8 sides; roof clutter is dropped past 800 m, street-light poles past 1 km, and lamp heads past 1.8 km.
- Chunks within 480 m are never culled, so the towers that cast the shadows you see keep casting them.
- A culled render differs from an unculled one in only about 1–2 % of pixels.

**Mipmapping and texture filtering:** every texture is mipmapped. High and Ultra use 16× anisotropic filtering. The procedural window grids are analytically anti-aliased with `fwidth`, fading to their average coverage when a window cell drops below ~2 px, which stops moiré on distant facades.

**Native-resolution output:** the final image is drawn at the display's native resolution, up to 2× on Retina. The scene, AO and SSR render at an internal scale that the frame governor adjusts (Medium and High 62 %, Ultra 80 %). TRAA reconstructs the image, then a contrast-adaptive sharpening pass, clamped so it never rings, restores detail. This is the FSR/DLSS-style temporal-upscaling approach, and the output buffers are never reallocated.

## Update: performance (how real games keep it smooth)

Measured on the same flying shot, before → after: **14.5 M → 1.3 M triangles** and **1,077 → 334 draw calls** per frame, with **616 → 480 MB** of texture memory.

- **Traffic levels of detail and culling:** each traffic design has a near model (~1.3k triangles) and a far one (~150). Every frame, cars are culled against the view frustum and a draw distance, and the survivors are packed into the front of each instance buffer. Only near cars cast shadows. Traffic density went up (840 cars) while the cost went down.
- **Static batching:** ~190 static rooftop props are merged into a handful of meshes, one per material (`src/core/batch.ts`).
- **Shadows:** thin street poles no longer cast shadows. Cascades are now 3 on High and 2 on Medium.
- **Frame governor:** dynamic resolution acts on the 75th-percentile frame time, with hysteresis. It drops fast and rises slowly, so render targets aren't reallocated back and forth. If resolution is already at its floor, the graphics preset steps down once, unless you picked one by hand. Pixel-ratio caps are now retina-aware.
- **Smooth stepping:** the simulation uses lightly filtered frame time, so one late frame doesn't jerk the car and camera. HUD text and the minimap update at 20 Hz.
- **Shader warm-up:** traffic LODs and mission objects are precompiled at load, so nothing compiles mid-flight.
- **Assets:** the character's textures are now 1024 px (the GLB is 3.9 MB).
- **F3** shows fps, frame time, quality, render scale and backend.

## Update: mission start lines and navigation

- Every mission now starts on its own start line. The car is placed there automatically, lined up with the first objective: 90 m behind ring 1, over the nearest intersection to the pickup pad, or just behind the rogue car. It is held for a 3 · 2 · 1 · GO countdown before the clock starts.
- Checkpoints: each ring you pass, or each pickup you complete, becomes your checkpoint. A crash (hull at 0) puts you back at the last checkpoint with a +5 s penalty instead of failing the mission. Press **T** to do it yourself, or **R** to restart the whole mission.
- The minimap now shows the mission route. Your next objective is a numbered, pulsing amber marker (or P/D for pickup and drop, red for the rogue), and later checkpoints are linked by a line. A dashed line runs from you to the target, and a chevron on the rim points to targets that are off the map.
- An on-screen waypoint (a diamond with the distance) sits over the objective and slides to the screen edge when it's behind you. The mission panel shows the distance too.

## Update: light, textures, day/night, electric sound and new UI

- **Time of day:** press **N**, or use the menu's segmented control, to switch between Day (15:00), Sunset (18:25), Night (22:30) and a live 24-minute cycle. One clock drives the sun and moon, the physical sky, fog, exposure, stars and every city light. Code: `src/world/tod.ts`.
- **Lighting:** ACES tone mapping and exposure per time of day. The sun's colour and strength follow its elevation, and softer cascaded shadows go with a sky IBL that re-bakes as the hour changes. The colour grade is restrained, with light vignette and grain.
- **City lights:** street lamps, office windows, LED trims and shop signs switch on through dusk. Lamps throw light pools onto the road, sidewalks and wet patches.
- **Textures:** photo-scanned CC0 PBR sets from Poly Haven (asphalt, concrete tiles, worn concrete, concrete wall, rusty metal, metal plate, gravel roof). They are sampled in world space with de-tiling, and applied to the streets, rooftops, walls, rails and deck. The loader first looks for `public/assets/textures/pack.b64.json`. To build that file, put the 2K JPGs in a folder and run `python3 tools/build_texpack.py <folder> public/assets/textures/pack.b64.json 1024`. If the pack is missing, the loader streams the 1K maps straight from Poly Haven's CDN. If neither works, surfaces fall back to procedural.
- **Electric drive sound:** `src/audio/evEngine.ts` synthesises a motor whine whose pitch follows speed, plus an inverter shimmer, a designed e-tone, a hover thrum when airborne, road roll on the ground, air rush, and power-up, power-down and boost sweeps.
- **Performance:** WebGPU first, falling back to WebGL2 automatically. Quality is benchmarked on first run (tablets are capped at Medium). Phones skip the benchmark: they start on Low with smaller packs (`tools/build_phone_packs.mjs`), no sun shadows and a 30 fps cap (Settings → Battery saver). Dynamic resolution steps the render scale between 55 % and 100 % to hold the frame rate.
- **UI:** bundled Inter typeface with tabular numerals. The palette is ink black, silver, white and one cyan accent. The start menu, HUD, mission panel, mission and garage cards, and result screen are all redesigned.

## The game: SKY RUNNER

Walk to the SkyCar parked on the rooftop and press **E** to board it. Fly anywhere over the grid city.

**Flight controls:** W/S thrust, A/D steer, mouse to look, Space/C to climb or descend, Shift to boost, E to land and leave the car (only when slow over the home roof).

**Menus:** M opens Missions, G the Garage, J Achievements, R retries a mission, P is photo mode.

- **Missions:** 11 missions across 5 chapters. Ring runs fly through glowing gates. Deliveries carry cargo between 18 rooftop pads. Chases follow a rogue car. Each mission pays XP and credits, and earns 1 to 3 stars based on time and damage.
- **Levels:** XP raises your pilot level. Arrow unlocks at level 2, Hauler at 3, Interceptor at 4.
- **Achievements:** 15 of them, including speed, altitude, three-star runs, collecting every car and a clean flight.
- **Garage paint:** the colours are obsidian, liquid silver, pearl white, graphite, gunmetal and titanium, all with metallic flake and clearcoat. The neon belt-line and thrusters are cyan.
- **City:** a 19×18 block street grid with roads, lanes, crossings, sidewalks and streetlights. Towers are dark reflective glass with interior-parallax rooms and lit podium shop-fronts. Rooftops carry clutter, aviation lights and landing pads. Ground and sky-lane traffic run throughout, and a central park has a reflecting pool.
- **Collision:** the car uses sphere-vs-box collision against every building, so hard hits damage the hull. On foot, the character uses a BVH capsule.
- **Save data:** progress is saved in localStorage under the key `skyline-golden-hour:progress:v1`.

Code: `src/game/*` holds the vehicle, camera, missions, progress, collision and procedural car models. The UI lives in `src/ui/gameui.ts`. The city is built in `src/world/city.ts`, `streets.ts` and `layout.ts`. The vehicle asset is `public/assets/vehicles/skycar.glb`, made from your vehicle.glb: wheels pivot into hover mode and the front points down -Z.

## Controls

| Key | Action |
| --- | --- |
| WASD / arrows | Move (camera-relative) |
| Shift | Run (uses stamina) |
| Space | Jump |
| Mouse | Look (click the canvas for pointer lock; click-drag also works) |
| V | Toggle first person |
| F | Shoulder flashlight (cookie-projected spot light with shadows) |
| P | Photo mode: free camera (WASD/QE, Shift = fast), exposure, depth of field, Save PNG |
| Esc | Pause / settings |

Touch devices get a virtual joystick (left), drag-to-look, and Jump/Run buttons.

## Project layout

```
src/
  core/       settings + quality presets, input (keyboard, pointer lock, touch)
  world/      layout constants, sky/sun/fog/IBL/light probes, procedural city, hero rooftop,
              highways + maglev, traffic (drones, hovercars, craft, pod), billboards, steam
  materials/  TSL materials: wet deck + grates + edge paint, tower facades with interior
              parallax, holograms, concrete/steel helpers, procedural bump mapping
  player/     character (capsule vs BVH collision, animation states, flashlight), camera rig
  post/       post-processing graph (RenderPipeline)
  ui/         HUD (compass + vitals), loader, menus, photo mode
  audio/      procedural Web Audio soundscape
public/assets/character/survivor.glb   your character, web-optimised (see assets README)
```

## How the look is built

**Lighting**
- Physically based `SkyMesh` sky (Rayleigh/Mie + clouds), sun 10.5° above the horizon, colour `#FFC98A`.
- The sky is captured once into a PMREM cube map, which drives IBL for diffuse and reflections.
- Directional sun with cascaded shadow maps (`CSMShadowNode`, 2–4 cascades depending on preset, with fade).
- `LightProbeGrid` over the rooftop area, baked on the GPU at startup (direct plus one bounce). Shaded
  surfaces pick up warm bounce light. The bake renders only the rooftop and sky, so it stays cheap.
  The grid is skipped on the WebGL2 fallback; a hemisphere fill and the IBL stand in for it there.
- Fog is distance haze plus exponential height fog toward the streets. Its colour uses a forward-scatter
  term, so the haze glows gold toward the sun (atmospheric perspective).

**Materials (procedural TSL; no textures to download)**
- **Deck**: 1.5 × 3 m plates with seams and rivets in a procedural bump, fbm rust, and a low-frequency
  puddle mask. Puddles drop roughness to 0.04, darken the albedo and add animated rain-ring and wind ripples.
- **Grates**: an alpha-tested diamond mesh, so you see the drop through them. **Edge paint**: worn
  yellow safety paint with chips.
- **Towers**: window grid from world-space facade coordinates, two facade styles, reflective glass,
  and *interior mapping lite*. Each window cell gets a parallax room, and a random few are lit warm or cool.
- **Holograms**: additive or solid screens with scanlines, flicker, RGB split, edge glow and tear
  distortion. The artwork is drawn on canvases (invented brands only).
- **Steam**: camera-facing soft particles, depth-faded, with curl-ish drift. They glow gold when backlit.

**Post (TSL `RenderPipeline`)**: scene MRT (colour, normals, metal/rough, velocity, depth) → GTAO → SSR
(reflects non-metals too, for the puddles) → TRAA → screen-space sun shafts (radial blur of un-occluded
sky) → bloom + lens-flare ghosts → motion blur scaled by turn speed → DOF (photo mode) → **AgX** tone
mapping → filmic grade → chromatic aberration → vignette → animated grain.

**World**: the skyline is about six draw calls (instanced tower shafts and setback crowns, roof clutter,
masts and aviation lights, far "impostor card" skyline), plus hand-built near buildings, swept highway
geometry and instanced pillars.

## Quality presets

`low / medium / high / ultra` scale render resolution, shadow map size and cascades, SSR/GTAO, sun-shaft
samples, steam particles, city density and probe density. On first run a short GPU benchmark picks one
and saves it. Change it any time in Settings; city density and particle counts apply on reload.

## Debug switches (URL query)

`?webgl` forces the WebGL2 backend · `?nopost` renders without post-processing · `?noprobes` skips the
probe bake · `?nosoft` disables soft steam · `?off-ssr&off-ao&off-shafts&off-bloom&off-traa` disables
individual passes · `?q=high` overrides the preset.

## Swapping in Blender-baked lightmaps (for even more realism)

Real-time probes give soft bounce; a **baked lightmap** gives contact-accurate GI and soft shadows,
the trick behind most "photoreal" web scenes:

1. Export the hero area (rooftop, walkway, near buildings) to Blender, or rebuild it there.
2. Add a **second UV map** (`UVMap.001`). Smart UV Project it with an island margin of about 0.003.
3. In Cycles, bake **Diffuse → Direct + Indirect** (colour off), or **Combined**, into a 4K image on
   that second UV set (256–1024 samples, 4–6 bounces, denoise on). Save as EXR or 16-bit PNG.
4. Export as glTF with both UV sets. In three.js load the baked image and set:
   ```ts
   lightmap.channel = 1;            // second UV set
   lightmap.colorSpace = THREE.LinearSRGBColorSpace;
   material.lightMap = lightmap;
   material.lightMapIntensity = 1;
   ```
   Keep the sun for specular and shadows on moving objects. Reduce `scene.environmentIntensity` and
   the hemisphere light so baked bounce isn't counted twice.
5. Optionally bake an **irradiance volume** in Blender and replace `LightProbeGrid.bake()` with data
   loaded from file, so start-up has no bake at all.

## Notes

- The character is the one you supplied (`survivor_character.blend`), converted for the web. See
  `public/assets/README.md`.

## Life mode (day-to-day game)

You live in Halcyon. Each day: wake up (new-day card + ADA's radio), check the **phone** (Tab) for today's jobs and
messages, fly jobs for four companies (Kestrel Courier, Halcyon Cabs, Night League, Halcyon Patrol), follow the
nine-day story, then fly home and press **H** to go inside and **Sleep** (rent is paid overnight).

- Careers: each company has 5 ranks; reputation from jobs promotes you and raises pay.
- Homes: Pod 7B (start), Flat 22 (day 3, 2,500 cr), The Aurelia Penthouse (day 6, 12,000 cr).
- Story: 10 beats across 9 days with Nova, Tomas, Kai, Dr. Sato, ADA and Victor Hale; some are missions staged at sunset or night.
- Save: localStorage `skyline:life:v1` (day, hour, home, rep, story, inbox).
- Code: `src/life/` (life.ts state · cast.ts people · story.ts beats · jobs.ts daily jobs · director.ts loop + screens · art.ts art pack).
- Art: see ASSETS.md.

## Credits

- **AI-generated art:** character portraits, home and story backgrounds, and logos were generated with Google Gemini and edited for the game.
- **Textures and skies:** [Poly Haven](https://polyhaven.com) (CC0).
- **Character animations:** Mixamo, by way of the three.js `Xbot` example.
- **Player character:** [Survival Character](https://www.fab.com/listings/11d20d01-b764-4936-8163-cb20d05c369e) by Arberry, on Fab (Fab Standard License), modified for the game.
- **Bike:** [scifi bike](https://www.fab.com/listings/64d32f3d-e4e6-45a6-a00d-6c00b4bf0341) by Z-TR-ZTR ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)), AI-generated by its author, modified for the game.
- **Backpack:** [SCIFI - Backpack](https://sketchfab.com/3d-models/scifi-backpack-6c061ff1cf454f788e396870a3808be4) by re1monsen ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)), modified for the game.
- **Rooftop labs:** [Scifi building](https://www.fab.com/listings/bd081134-6639-462c-ac34-5711fac7aa5d) by EnnuiShao (Fab Standard License), modified for the game.
- **Car models:** sources being confirmed.

The full list, with licences, is in [ASSETS.md](ASSETS.md).
