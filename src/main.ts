/**
 * SKYLINE // GOLDEN HOUR — flying-car game entry point.
 * Boot order: renderer → world (highways, grid city, streets + traffic, hero roof, billboards,
 * steam) → collision world → sky IBL → character + car → light-probe bake → shader compile →
 * quality benchmark → start overlay → 3 s cinematic intro → play.
 *
 * Modes: on foot (third-person character on the home roof) and in the car (chase camera, arcade
 * flight). Missions, XP levels, unlockable cars and achievements live in src/game/.
 */
import * as THREE from 'three/webgpu';
import { settings, PRESETS, isPhone, type QualityName, setSetting, onSettingsChange } from './core/settings';
import { initInput, input, onKeyDown, isTouch } from './core/input';
import { TodClock, evalTod, applyTodGlobals, TOD_LABEL, type TodMode } from './world/tod';
import { upgradeTextures, loadTexturePack } from './materials/textures';
import { staticBatch } from './core/batch';
import { Districts, planDistricts } from './world/districts';
import { Physics, GROUP_CAR, GROUP_TRAFFIC, groups } from './game/physics';
import { LifeDirector } from './life/director';
import { ArcadeUI } from './game/arcade';
import { Gamepads } from './core/gamepad';
import { loadArtPack, artUrl } from './life/art';
import { Atmosphere, loadHdriPack } from './world/sky';
import { Crowd } from './world/crowd';
import { Multiplayer, ANIMS } from './net/multiplayer';
import { initNetMenu } from './ui/netmenu';
import { City } from './world/city';
import { Labs } from './world/labs';
import { HeroArea } from './world/hero';
import { Highways } from './world/highways';
import { Traffic } from './world/traffic';
import { Billboards } from './world/billboards';
import { Steam } from './world/steam';
import { steamVents, solids, CAR_SPAWN, highwayPts, colliderSources } from './world/layout';
import { StreetLights, CityTraffic } from './world/streets';
import { Breakables } from './world/breakables';
import { SolidWorld } from './game/collision';
import { Vehicle, PAINT_SWATCHES, CARS, type CarId } from './game/vehicle';
import { ChaseCamera } from './game/vehicleCamera';
import { MissionRunner, MISSIONS, arcadeDef, type MissionDef } from './game/missions';
import { progress, save, reward, unlock, onAchievement, level } from './game/progress';
import { Police } from './game/police';
import { Race } from './game/race';
import { GameUI } from './ui/gameui';
import { Player } from './player/player';
import { CameraRig } from './player/camera';
import { Post } from './post/pipeline';
import { Hud } from './ui/hud';
import { prefetchPacks } from './core/assets';
import { loader, initMenus, ui, showError } from './ui/menus';
import { Soundscape } from './audio/audio';
// The hosted build sets VITE_CHARACTER to a JSON (.gltf) copy because some hosts will not serve .glb
const characterUrl = `${import.meta.env.BASE_URL}${import.meta.env.VITE_CHARACTER ?? "assets/character/survivor.glb"}`;
const texUrl = `${import.meta.env.BASE_URL}${import.meta.env.VITE_TEXTURES ?? 'assets/textures/pack.b64.json'}`;
const skycarUrl = `${import.meta.env.BASE_URL}${import.meta.env.VITE_SKYCAR ?? "assets/vehicles/skycar.glb"}`;

// let the loader paint between heavy steps (rAF + a macrotask so the compositor really presents)
// a hidden page gets no animation frames, so a timer keeps loading going there
const nextFrame = () => new Promise( ( r ) => { requestAnimationFrame( () => setTimeout( () => r( null ), 16 ) ); setTimeout( () => r( null ), 300 ); } );

async function boot() {

	// ---------------------------------------------------------------- renderer
	// `?q=low|medium|high|ultra` overrides the saved / benchmarked preset
	const qParam = new URLSearchParams( location.search ).get( 'q' ) as QualityName | null;
	if ( qParam && qParam in PRESETS ) settings.quality = qParam;
	// Start at the best preset this kind of device may keep: starting a phone at High compiled every shader for it,
	// benchmarked, then rebuilt for a lower preset. Phones skip the benchmark: it can't see the heat build up.
	const topAuto: QualityName = isPhone ? 'low' : isTouch ? 'medium' : 'high';
	let quality: QualityName = settings.quality ?? topAuto;
	let preset = PRESETS[ quality ];
	// WebGPU when available; automatic WebGL2 fallback otherwise. `?webgl` forces the fallback (testing).
	const dbg = new URLSearchParams( location.search );
	const forceWebGL = dbg.has( 'webgl' );
	const renderer = new THREE.WebGPURenderer( { antialias: false, powerPreference: 'high-performance', forceWebGL } );
	// M4 measurement (free roam, 1440×900): output pixel ratio is the dominant GPU cost — the post chain runs at
	// output size. 1.5× ≈ 43 fps, 1.25× ≈ 57 fps, 1.0× locked 60 on both High and Medium. The benchmark stores a cap.
	const prCap = () => Number( localStorage.getItem( 'skyline:prCap' ) ) || 4;
	renderer.setPixelRatio( Math.min( window.devicePixelRatio, preset.maxPixelRatio, prCap() ) ); // native output; the scene renders at preset.renderScale
	const res = { scale: 1 }; // dynamic-resolution factor (frame governor)
	renderer.setSize( window.innerWidth, window.innerHeight );
	renderer.toneMapping = THREE.ACESFilmicToneMapping;
	renderer.toneMappingExposure = 1.0;
	renderer.shadowMap.enabled = true;
	renderer.shadowMap.type = THREE.PCFShadowMap;
	document.getElementById( 'app' )!.appendChild( renderer.domElement );
	await renderer.init();
	// diagnostics: window.__loadTimes = [ label, ms since boot ] for each loading phase
	const bootT0 = performance.now();
	const loadTimes: [ string, number ][] = [];
	( window as any ).__loadTimes = loadTimes;
	const mark = ( label: string ) => { loadTimes.push( [ label, Math.round( performance.now() - bootT0 ) ] ); };
	const pipeCount = () => ( renderer as any )._pipelines?.caches.size ?? 0;
	const loaderSet = loader.set.bind( loader );
	const DL = 0.55; // share of the bar for downloads; the steps after them fill the rest
	loader.set = ( p: number, status?: string ) => { if ( status ) mark( status ); loaderSet( DL + p * ( 1 - DL ), status ); };
	const backend = ( renderer.backend as any ).isWebGPUBackend ? 'WebGPU' : 'WebGL2';
	console.info( `[skyline] backend: ${backend}` );

	const scene = new THREE.Scene();
	const camera = new THREE.PerspectiveCamera( settings.fov, window.innerWidth / window.innerHeight, 0.1, 12000 );
	initInput( renderer.domElement );

	// ---------------------------------------------------------------- textures (photo-scanned PBR sets)
	const base = import.meta.env.BASE_URL;
	const artPackUrl = `${base}${import.meta.env.VITE_ART ?? 'assets/art/pack.b64.json'}`, hdriUrl = `${base}assets/hdri/pack.b64.json`;
	const tourerUrl = skycarUrl.replace( /skycar(\.b64\.json|\.glb)$/, 'tourer$1' );
	mark( 'Downloading' );
	loaderSet( 0, 'Downloading the city… 0%' );
	let shown = 0;
	await prefetchPacks( [
		artPackUrl, ...( dbg.has( 'nohdri' ) ? [] : [ hdriUrl ] ), ...( dbg.has( 'notex' ) ? [] : [ texUrl ] ), characterUrl, skycarUrl, tourerUrl,
		`${base}assets/vehicles/bike.b64.json`, `${base}assets/character/backpack.b64.json`, `${base}assets/props/lab.b64.json`
	].filter( ( u ) => u.endsWith( '.json' ) ), ( p ) => { // (.glb copies, used by the dev server, load where they're needed)

		const pc = Math.floor( p * 100 );
		if ( pc !== shown ) { shown = pc; loaderSet( p * DL, `Downloading the city… ${pc}%` ); }

	} );
	loader.set( 0.02, 'Loading surfaces…' );
	await loadArtPack( artPackUrl ); // portraits, homes, scenes (optional)
	{ // title art on the loading screen, if made

		const k = artUrl( 'keyart' ), l = artUrl( 'logo_game' ), el = document.getElementById( 'loader' );
		if ( el && k ) { el.style.backgroundImage = `linear-gradient(90deg, rgba(5,6,8,.92) 0%, rgba(5,6,8,.55) 45%, rgba(5,6,8,.15) 100%), url(${k})`; el.classList.add( 'has-art' ); }
		if ( el && l ) { el.querySelector( '.wordmark' )?.remove(); el.querySelector( '.loader-inner' )?.insertAdjacentHTML( 'afterbegin', `<img class="loader-logo" src="${l}" alt="Sky Runner">` ); }

	}
	// HDRI skies (image-based lighting) download alongside the texture pack; installed before the first bake
	const hdriP = dbg.has( 'nohdri' ) ? Promise.resolve( null ) : loadHdriPack( hdriUrl );
	if ( ! dbg.has( 'notex' ) ) {

		const aniso = quality === 'low' ? 4 : quality === 'medium' ? 8 : 16;
		await loadTexturePack( texUrl, aniso, ( p ) => loader.set( 0.02 + p * 0.03 ) );

	}
	// 2K walls, road and sidewalk on High / Ultra when the device has the memory for them (+~360 MB of GPU
	// textures); phones and small-memory machines keep the 1K pack. 24 MB, so it streams in after the menu is up.
	let hdAllowed = false;
	const sharpen = async () => {

		const mem = ( navigator as any ).deviceMemory ?? 8, phone = matchMedia( '(pointer: coarse)' ).matches && Math.min( screen.width, screen.height ) < 820;
		if ( ! hdAllowed || ( quality !== 'high' && quality !== 'ultra' ) || mem < 8 || phone || dbg.has( 'sdtex' ) || dbg.has( 'notex' ) ) return;
		hdAllowed = false; // once
		const pause = () => new Promise( ( r ) => setTimeout( r, 250 ) );
		// split in two halves: static hosts such as Cloudflare Pages cap a file at 25 MiB
		for ( const n of [ 1, 2 ] ) await upgradeTextures( `${import.meta.env.BASE_URL}assets/textures/hd-${n}.b64.json`, pause ).catch( ( e ) => console.warn( '[skyline] sharp textures skipped', e ) );
		mark( 'sharp textures in' );

	};

	// ---------------------------------------------------------------- world
	loader.set( 0.05, 'Raising the skyline…' );
	await nextFrame();
	const atmosphere = new Atmosphere( scene, camera, preset );
	const hero = new HeroArea();
	const hb = staticBatch( hero.group, [ 'blinker' ] ); // ~190 static props → a handful of draw calls
	console.info( `[skyline] rooftop batched: ${hb.before} meshes → ${hb.after} batches` );
	scene.add( hero.group );
	const highways = new Highways();
	scene.add( highways.group );
	const districtPlan = planDistricts( highwayPts ); // reserves blocks before the City fills the grid
	const city = new City( preset, highwayPts );
	scene.add( city.group );
	const labs = new Labs( city.towers ); // rooftop research labs: collision boxes now, the model streams in below
	scene.add( labs.group );
	console.info( `[skyline] rooftop labs: ${labs.count}` );
	const districts = new Districts( districtPlan );
	scene.add( districts.group );
	console.info( '[skyline] districts', JSON.stringify( districtPlan ) );
	const streets = new StreetLights( quality === 'low' ? 700 : 1000 );
	scene.add( streets.group );
	const tcount = { low: [ 220, 110 ], medium: [ 330, 170 ], high: [ 420, 220 ], ultra: [ 520, 280 ] }[ quality ]; // kept dense around the player (see CityTraffic.focus) // ground, sky (culled per frame, so density is cheap)
	const cityTraffic = new CityTraffic( tcount[ 0 ], tcount[ 1 ] );
	cityTraffic.far = quality === 'low' ? 800 : 1300;
	scene.add( cityTraffic.group );
	const traffic = new Traffic( highways.curves.rail );
	scene.add( traffic.group );
	const billboards = new Billboards( city.towers );
	scene.add( billboards.group );
	const world = new SolidWorld( solids );
	const steam = new Steam( preset.steamPerVent, ! dbg.has( 'nosoft' ) );
	scene.add( steam.mesh );
	loader.set( 0.2, 'Capturing the sky…' );
	await nextFrame();
	const clock = new TodClock( settings.timeMode ?? 'day' );
	let tod = evalTod( clock.hour );
	applyTodGlobals( tod );
	{ const h = await hdriP; if ( h ) atmosphere.setHdri( h ); }
	atmosphere.applyTod( tod, renderer, true );

	// ---------------------------------------------------------------- player
	loader.set( 0.25, 'Loading character…' );
	const player = new Player( scene );
	await player.load( characterUrl, ( p ) => loader.set( 0.25 + p * 0.35 ) );
	// street crowds: simplified + animation-baked copies of the character (built before the shader precompile)
	const crowd = new Crowd( Math.round( 240 * preset.cityDensity ) );
	const dropFocus = new THREE.Vector3();
	cityTraffic.onDropOff = ( x, z ) => { if ( Math.hypot( x - dropFocus.x, z - dropFocus.z ) < crowd.radius ) crowd.dropOff( x, z ); }; // cab passengers join the crowd
	if ( ! dbg.has( 'nocrowd' ) ) {

		loader.set( 0.6, 'Filling the streets…' );
		const tc = performance.now();
		try { await crowd.build( player.model, player.clips, districts.hotspots ); scene.add( crowd.group ); } catch ( e ) { console.warn( '[skyline] crowd skipped', e ); }
		( window as any ).__loadTimes?.push( [ 'crowd build ms', Math.round( performance.now() - tc ) ] );

	}
	player.surfaceAt = ( p ) => {

		for ( const z of hero.grateZones ) {

			const d = p.clone().sub( z.center );
			const c = Math.cos( z.rotY ), s = Math.sin( z.rotY );
			const lx = d.x * c - d.z * s, lz = d.x * s + d.z * c;
			if ( Math.abs( lx ) < z.half.x && Math.abs( lz ) < z.half.y ) return 'grate';

		}

		return 'metal';

	};

	const rig = new CameraRig( camera, player );
	rig.snap();

	loader.set( 0.58, 'Fuelling the car…' );
	const car = new Vehicle( scene, world );
	await Promise.all( [
		car.loadSkycar( skycarUrl ),
		car.loadGlbCar( 'tourer', tourerUrl ).catch( ( e ) => console.warn( '[skyline] tourer skipped', e ) ),
		car.loadGlbCar( 'bike', `${base}assets/vehicles/bike.b64.json` ).catch( ( e ) => console.warn( '[skyline] bike skipped', e ) ),
		// the backpack goes on after the crowd is built from the bare character, so passers-by don't all wear it
		player.wear( `${base}assets/character/backpack.b64.json` ).catch( ( e ) => console.warn( '[skyline] backpack skipped', e ) ),
		labs.load( `${base}assets/props/lab.b64.json` ).catch( ( e ) => console.warn( '[skyline] labs skipped', e ) ),
	] );
	car.setRider( player.makeRider( Vehicle.BIKE_RIG ) );
	loader.set( 0.6, 'Starting physics…' );
	const phys = await Physics.create( solids ); // Rapier: every building is a collider (round towers as cylinders)
	{ // ...and every other solid thing you can see: props, lamp posts, highways, pillars, the hero block
		const t0 = performance.now();
		phys.addSources( colliderSources );
		for ( const g of [ highways.group, city.group, hero.group, districts.group ] ) phys.addObject( g );
		( window as any ).__colliders = { ...phys.stats, ms: Math.round( performance.now() - t0 ) };
	}
	car.attachPhysics( phys );
	player.attachPhysics( phys, world );
	const police = new Police( scene, phys, world );
	const race = new Race( scene, phys, world );
	const unlockedCar = level() >= CARS[ progress.car ].unlock ? progress.car : 'skycar';
	if ( ! PAINT_SWATCHES.includes( progress.paint ) ) progress.paint = PAINT_SWATCHES[ 0 ]; // migrate old funky paints
	car.setCar( unlockedCar, progress.paint );
	car.update( 0, 0, true );
	const chase = new ChaseCamera( camera, car, world );
	// lamp posts snap off when you drive or fly into them fast enough
	const breakables = new Breakables( phys, streets );
	scene.add( breakables.group );
	breakables.onBreak = ( s, at ) => { chase.kick( s * 0.35 ); audio.impact( Math.min( 14, s * 0.45 ) ); missions.noteBreak( at ); };
	const missions = new MissionRunner( scene );
	const _ro = new THREE.Vector3(), _hand = new THREE.Vector3();
	let handBone: THREE.Object3D | null = null;
	missions.ctx = {
		mode: () => mode,
		foot: () => player.root.position,
		camera,
		wanted: ( add, min, why ) => wanted( add, min, why ),
		stars: () => police.stars,
		// line of sight for scans and "were you seen": a ray through the world, ignoring our own car
		los: ( a, b ) => {

			const d = _ro.copy( b ).sub( a ), len = d.length();
			if ( len < 1 ) return true;
			d.divideScalar( len );
			const hit = phys.world.castRay( new phys.R.Ray( { x: a.x, y: a.y, z: a.z }, { x: d.x, y: d.y, z: d.z } ), len - 1.5, true, undefined, undefined, undefined, car.rb ?? undefined );
			return ! hit;

		},
		ahead: ( from, dir, max ) => phys.world.castRay( new phys.R.Ray( { x: from.x, y: from.y, z: from.z }, { x: dir.x, y: dir.y, z: dir.z } ), max, true, undefined, undefined, undefined, car.rb ?? undefined )?.timeOfImpact ?? max,
		say: ( who, text ) => { gameUI.toast( who, text ); audio.chime(); },
		hand: () => {

			handBone ??= player.model?.getObjectByName( 'hand_r' ) ?? null;
			return handBone ? handBone.getWorldPosition( _hand ) : null;

		},
		yaw: () => player.root.rotation.y,
		// static world only (buildings, roofs, streets): not cars, not the walker
		ground: ( x, z, y ) => {

			phys.syncQueries();
			const hit = phys.world.castRay( new phys.R.Ray( { x, y: y + 3, z }, { x: 0, y: - 1, z: 0 } ), 6, true, undefined, undefined, undefined, undefined, ( c ) => !! c.parent()?.isFixed() );
			return hit ? y + 3 - hit.timeOfImpact : null;

		},
		solid: ( b ) => phys.addTempBox( b )
	};

	// ---------------------------------------------------------------- light
	loader.set( 0.62, 'Calibrating light…' );
	await nextFrame();
	atmosphere.update( player.root.position );
	// The GPU probe baker needs the WebGPU backend; the WebGL2 fallback relies on IBL + hemisphere fill.
	if ( backend === 'WebGPU' && ! isPhone && ! dbg.has( 'noprobes' ) ) atmosphere.bakeProbes( renderer, preset, [ hero.group, player.root, car.root ] );
	loader.set( 0.7, 'Compiling shaders…' );
	const post = new Post( renderer, scene, camera, preset );
	post.exposure.value = tod.exposure; post.shaftStrength.value = tod.shafts; post.setBloom( tod.bloom );
	post.setInternalScale( preset.renderScale );
	if ( dbg.has( 'nopost' ) ) { ( post as any ).render = () => renderer.render( scene, camera ); }
	// precompile every scene pipeline through the post's scene pass (the exact render target + MRT the game
	// draws with), with traffic and mission props forced visible, so nothing compiles mid-flight
	const precompile = async () => {

		cityTraffic.warmup( true ); missions.warmup( true ); police.warmup( true, camera.position.clone().add( new THREE.Vector3( 0, 0, - 12 ).applyQuaternion( camera.quaternion ) ) );
		if ( dbg.has( 'nopost' ) ) await renderer.compileAsync( scene, camera ); else await post.compileAsync();
		cityTraffic.warmup( false ); missions.warmup( false ); police.warmup( false, camera.position );

	};
	await precompile();
	mark( `pipes after precompile ${pipeCount()}` );

	// ---------------------------------------------------------------- quality benchmark (first run only)
	if ( settings.quality === null && ! isPhone ) {

		loader.set( 0.8, 'Measuring your GPU…' );
		// Real frame pacing at High: plain rAF intervals (the old version added a 16 ms timeout per frame, i.e.
		// ~33 ms on any GPU; a GPU-fence version under-counted because three.js renders a pass once per
		// animation frame). If frames run late, lower the output pixel ratio first: it is the main cost.
		const frame = () => { post.update( 1 / 60, 0 ); post.render(); };
		const raf = () => new Promise<number>( ( r ) => requestAnimationFrame( r ) );
		// a hidden tab pauses rAF (or runs it at ~1 fps): timing it would save "low" for good on a fast GPU.
		// Wait until the page is visible, and start over if it is hidden mid-measurement.
		const visible = () => document.visibilityState === 'visible' ? Promise.resolve() : new Promise<void>( ( r ) => {

			loader.set( 0.8, 'Measuring your GPU… (waiting for this tab to be visible)' );
			const on = () => { if ( document.visibilityState === 'visible' ) { document.removeEventListener( 'visibilitychange', on ); loader.set( 0.8, 'Measuring your GPU…' ); r(); } };
			document.addEventListener( 'visibilitychange', on );

		} );
		const p90 = async (): Promise<number> => {

			await visible();
			let last = performance.now(), slow = 0;
			for ( let i = 0; i < 12; i ++ ) { // settle (first frames compile / resize)

				frame(); await raf(); const n = performance.now();
				slow = n - last > 700 ? slow + 1 : 0; last = n;
				if ( slow >= 4 ) return 1000; // a covered window runs at ~1 fps: no point sitting through 50 such frames

			}
			const d: number[] = []; last = performance.now();
			for ( let i = 0; i < 40; i ++ ) {

				frame(); await raf(); const n = performance.now();
				if ( document.visibilityState !== 'visible' ) return p90();
				d.push( n - last ); last = n;

			}
			d.sort( ( a, b ) => a - b );
			return d[ Math.floor( d.length * 0.9 ) ];

		};
		let med = await p90();
		// > 150 ms a frame is a throttled page (covered / background window), not a GPU: don't save anything from it
		const THROTTLED = 150;
		while ( med > 18.5 && med < THROTTLED && renderer.getPixelRatio() > 1 ) {

			renderer.setPixelRatio( Math.max( 1, renderer.getPixelRatio() - 0.25 ) );
			renderer.setSize( window.innerWidth, window.innerHeight );
			localStorage.setItem( 'skyline:prCap', String( renderer.getPixelRatio() ) );
			med = await p90();

		}
		mark( `benchmark p90 ${med.toFixed( 1 )} ms at pr ${renderer.getPixelRatio()}` );
		quality = med < 18.5 ? 'high' : med < 26 ? 'medium' : 'low';
		if ( isTouch && quality === 'high' ) quality = 'medium'; // tablets: thermals + battery
		console.info( `[skyline] benchmark p90 ${med.toFixed( 1 )} ms → ${quality}` );
		// (nor a low score from a window that isn't in front: it may be partly covered and slowed down)
		if ( med < THROTTLED && ( quality === topAuto || document.hasFocus() ) ) setSetting( 'quality', quality );
		else console.warn( '[skyline] page was throttled while measuring: low quality for this session, measuring again next launch' );
		if ( quality !== topAuto ) {

			// a different preset builds a new post graph: compile it now, behind the loading screen
			loader.set( 0.9, 'Tuning for your device…' );
			applyQuality( quality );
			await precompile();

		}

	}

	// warm frames: the post passes' own pipelines and the shadow maps compile on their first render
	for ( let i = 0; i < 3; i ++ ) { post.update( 1 / 60, 0 ); post.render(); await nextFrame(); }
	mark( `pipes after warm frames ${pipeCount()}` );

	function applyQuality( q: QualityName ) {

		quality = q; preset = PRESETS[ q ];
		renderer.setPixelRatio( Math.min( window.devicePixelRatio, preset.maxPixelRatio, prCap() ) ); // native output
		post.setInternalScale( preset.renderScale * res.scale );
		post.setQuality( preset );
		ui.setQualityLabel( q );
		void sharpen();

	}

	// ---------------------------------------------------------------- UI / audio / game state
	const hud = new Hud();
	const audio = new Soundscape();
	const gameUI = new GameUI( city.towers );
	player.onStep = ( s, run ) => audio.step( s, run );

	let state: 'menu' | 'intro' | 'play' | 'paused' | 'photo' = 'menu';
	let mode: 'foot' | 'car' = 'foot';
	let capture = false;
	let currentMission: MissionDef | null = null;
	let lastPos = car.root.position.clone();
	let axisStartZ: number | null = null;
	let lastNearMiss = 0;

	const lockPointer = () => {

		if ( isTouch ) return;
		try { const r: any = renderer.domElement.requestPointerLock(); r?.catch?.( () => {} ); } catch ( e ) { /* sandboxed: drag-to-look fallback */ }

	};

	const startPlaying = () => {

		ui.overlay( false ); ui.settings( false ); gameUI.closeMenu(); gameUI.hideResult();
		audio.start( traffic.audioSources, steamVents );
		if ( state === 'menu' ) { state = 'intro'; rig.startIntro(); ui.hud( true ); gameUI.show( true ); ui.hint( '' ); }
		else { state = 'play'; if ( ! missions.active && ! race.active ) beginLife(); } // resuming a run started from the title menu: the story waits
		if ( isTouch ) ui.touch( true );
		lockPointer();

	};

	// ---------------------------------------------------------------- multiplayer (relay server, see server/)
	const CAR_IDS = Object.keys( CARS ) as CarId[];
	const net = new Multiplayer( scene, () => player.model, () => player.clips, ( c, k ) => car.makeModel( CAR_IDS[ c ] ?? 'skycar', k ) );
	const netMenu = initNetMenu( net, () => { if ( state === 'menu' || state === 'paused' ) startPlaying(); } );

	const pause = () => {

		if ( state !== 'play' ) return;
		state = 'paused';
		ui.overlay( true );
		document.getElementById( 'btn-play' )!.textContent = 'Resume';
		if ( document.pointerLockElement ) document.exitPointerLock();

	};

	const enterPhoto = () => {

		state = 'photo';
		rig.enterPhoto();
		ui.hud( false ); gameUI.show( false ); ui.photo( true ); ui.touch( false );
		if ( document.pointerLockElement ) document.exitPointerLock();

	};

	const exitPhoto = () => {

		rig.exitPhoto();
		post.exposureMul.value = 1;
		if ( post.dofEnabled ) { post.dofEnabled = false; post.build(); }
		ui.photo( false ); ui.hud( true ); gameUI.show( true );
		state = 'play';
		if ( isTouch ) ui.touch( true );
		lockPointer();
		if ( mode === 'car' ) chase.snap();

	};

	// ---- boarding ----
	const onHomeRoof = ( p: THREE.Vector3 ) => p.x > - 2.5 && p.x < 15.5 && p.z > - 2 && p.z < 21.5 && Math.abs( p.y ) < 1.5;

	// ---------------------------------------------------------------- daily life (jobs, story, home)
	const atHome = () => ( mode === 'foot' ? onHomeRoof( player.root.position.clone().setY( 0 ) ) : car.landed && onHomeRoof( car.root.position ) );
	let lifeStarted = false;
	const lifeDir = new LifeDirector( {
		startJob: ( def ) => startMission( def ),
		setHour: ( h ) => { clock.mode = 'cycle'; clock.hour = h; ( clock as any ).target = null; tod = evalTod( h, tod ); applyTodGlobals( tod ); atmosphere.applyTod( tod, renderer, true ); post.exposure.value = tod.exposure; post.shaftStrength.value = tod.shafts; post.setBloom( tod.bloom ); ui.setTimeLabel( 'cycle' ); },
		getHour: () => clock.hour,
		atHome,
		pause: ( on ) => {

			if ( on ) { if ( state === 'play' ) state = 'paused'; if ( document.pointerLockElement ) document.exitPointerLock(); }
			else if ( state === 'paused' && ! gameUI.menuOpen ) { ui.overlay( false ); state = 'play'; lockPointer(); }

		},
		toast: ( a, b, k ) => gameUI.toast( a, b, k === 'ach' ? 'ach' : '' ),
		sound: ( k ) => { if ( k === 'chime' ) audio.chime(); else if ( k === 'success' ) audio.success(); else if ( k === 'fail' ) audio.fail(); else audio.unlockSfx(); },
		openGarage: () => openGameMenu( 'garage' ),
		onPilotChange: () => gameUI.updatePilot()
	} );
	const beginLife = () => { if ( lifeStarted ) return; lifeStarted = true; lifeDir.begin(); };

	// ---------------------------------------------------------------- arcade mode
	const arcadeUI = new ArcadeUI();
	const refreshBoard = () => { const el = document.getElementById( 'menu-board' ); if ( el ) { const h = ArcadeUI.boardHtml(); el.innerHTML = h ? `<div class="field-label">Arcade high scores</div>${h}` : ''; } };
	refreshBoard();
	const startArcade = () => {

		lifeDir.closeAll();
		gameUI.closeMenu(); gameUI.hideResult(); ui.overlay( false );
		if ( state === 'menu' ) { ui.hud( true ); gameUI.show( true ); }
		audio.start( traffic.audioSources, steamVents );
		arcadeUI.showHud( true );
		startMission( arcadeDef() );

	};
	const arcadeToMenu = () => {

		missions.clear(); arcadeUI.showHud( false ); refreshBoard();
		state = 'paused'; ui.overlay( true );
		document.getElementById( 'btn-play' )!.textContent = 'Resume';
		if ( document.pointerLockElement ) document.exitPointerLock();

	};
	arcadeUI.onAgain = () => { refreshBoard(); startArcade(); };
	arcadeUI.onMenu = arcadeToMenu;
	document.getElementById( 'btn-arcade' )!.addEventListener( 'click', startArcade );
	document.getElementById( 'btn-race' )!.addEventListener( 'click', () => raceFromMenu() );

	// ---------------------------------------------------------------- gamepad, fullscreen, tab focus
	const resultOpen = () => { const r = document.getElementById( 'result' ); return !! r && ! r.classList.contains( 'hidden' ); };
	const gamepads = new Gamepads(
		() => state === 'menu' || state === 'paused' || gameUI.menuOpen || lifeDir.open || arcadeUI.open || resultOpen(),
		( name ) => gameUI.toast( 'Controller connected', name.replace( /\(.*\)/, '' ).trim().slice( 0, 40 ) )
	);
	const toggleFullscreen = () => { try { if ( document.fullscreenElement ) document.exitFullscreen(); else document.documentElement.requestFullscreen( { navigationUI: 'hide' } as FullscreenOptions ); } catch { /* not allowed here */ } };
	document.getElementById( 'btn-fullscreen' )!.addEventListener( 'click', toggleFullscreen );
	if ( ! document.fullscreenEnabled ) document.getElementById( 'btn-fullscreen' )!.style.display = 'none';
	// hidden tab / minimised window: pause the game and silence it (portals require this)
	document.addEventListener( 'visibilitychange', () => {

		if ( document.hidden ) { if ( state === 'play' ) pause(); audio.ctx?.suspend(); }
		else if ( state !== 'menu' ) audio.ctx?.resume();

	} );
	( window as any ).__life = lifeDir;
	/** Raise the wanted level (and say why). */
	const wanted = ( add: number, min: number, why: string ) => {

		const before = police.stars;
		police.crime( add, min, why );
		if ( police.stars > before ) gameUI.toast( `Wanted ${'★'.repeat( police.stars )}`, why );

	};
	police.onStars = ( n, searching ) => gameUI.wanted( n, searching );
	police.onBusted = ( fine ) => {

		const f = Math.max( 0, Math.min( progress.credits, fine || 0 ) );
		progress.credits -= f; save(); gameUI.updatePilot();
		audio.busted();
		missions.abort( 'Busted by the police' );
		gameUI.toast( 'Busted', f ? `Fined ${f} cr. Your record is clean again.` : 'Your record is clean again.' );

	};
	police.onEvaded = ( s ) => { audio.evaded(); reward( 25 * s, 10 * s ); gameUI.updatePilot(); gameUI.toast( 'Lost the police', `+${25 * s} XP · +${10 * s} cr` ); };
	const _zero = new THREE.Vector3();

	/** On foot next to a street car: pull the driver out and take it (a crime). */
	const stealable = () => {

		if ( mode !== 'foot' || missions.active ) return - 1;
		return cityTraffic.nearestGround( player.root.position, 4.2 );

	};
	const carjack = ( i: number ) => {

		const P = cityTraffic.positions[ i ].clone(), yaw = cityTraffic.yawOf( i );
		const design = ( [ 'arrow', 'hauler', 'interceptor' ] as const )[ cityTraffic.cars[ i ].design ];
		cityTraffic.take( i );
		car.setCar( design, [ 0x0b0c0e, 0xb7bcc2, 0xe6e8eb, 0x3a3e44 ][ i % 4 ] );
		car.hold( P.setY( P.y + 0.2 ), yaw );
		board();
		wanted( 1, 1, 'Stole a car' );
		gameUI.toast( `Took the ${car.stats.name}`, 'G in the garage swaps back to your own car.' );

	};
	// ---- street races (K) ----
	let raceGrid: { pos: THREE.Vector3; yaw: number } | null = null;
	let raceFrom: { pos: THREE.Vector3; yaw: number } | null = null;
	const startRace = ( same = false ) => {

		if ( missions.active ) { gameUI.toast( 'Mission in progress', 'Finish the mission first.' ); return; }
		if ( mode !== 'car' ) { gameUI.toast( 'Get in a car to race', 'Walk up to your car (or take one off the street) and press K.' ); return; }
		if ( police.stars > 0 ) { gameUI.toast( 'You\'re wanted', 'Lose the police before you start a race.' ); return; }
		// R restarts the same course from the same grid
		if ( ! race.active || ! raceFrom ) raceFrom = { pos: car.root.position.clone(), yaw: car.yaw };
		raceGrid = race.start( raceFrom.pos, raceFrom.yaw, same );
		car.hold( raceGrid.pos, raceGrid.yaw );
		chase.snap();
		gameUI.toast( race.title, isTouch ? 'Hit every ring.' : 'Hit every ring. K starts a new course · R restarts · T last checkpoint.' );

	};
	/** The menu's Street race: puts you in your car and on the grid, wherever you are (K in play needs you in a car). */
	const raceFromMenu = () => {

		if ( missions.active || police.stars > 0 ) { startPlaying(); startRace(); return; } // says why not
		ui.overlay( false ); ui.settings( false ); gameUI.closeMenu(); gameUI.hideResult();
		if ( state === 'menu' ) { ui.hud( true ); gameUI.show( true ); }
		audio.start( traffic.audioSources, steamVents );
		if ( mode === 'foot' ) { player.root.position.copy( car.root.position ); board(); }
		state = 'play';
		if ( isTouch ) ui.touch( true );
		lockPointer();
		startRace();

	};
	race.onCount = ( n ) => { gameUI.countdown( n ); if ( n > 0 ) audio.chime(); else audio.board(); };
	race.onCheckpoint = () => audio.chime();
	race.onMiss = () => { audio.board(); gameUI.toast( 'Missed checkpoint', '+3 s · the race goes on' ); };
	missions.onMiss = () => { audio.board(); gameUI.toast( 'Missed ring', missions.state?.def.arcade ? '−2 s · combo lost' : '+3 s' ); };
	race.onFinish = ( r ) => {

		reward( r.xp, r.credits ); gameUI.updatePilot();
		if ( r.place === 1 ) audio.evaded(); else audio.board();
		gameUI.toast( `Finished ${[ '1st', '2nd', '3rd', '4th' ][ r.place - 1 ]}`, `${Math.floor( r.time / 60 )}:${( r.time % 60 ).toFixed( 1 ).padStart( 4, '0' )} · +${r.xp} XP${r.credits ? ` · +${r.credits} cr` : ''}` );
		raceFrom = null;

	};
	let autoLand = false; // E pressed in the air: descend and brake until landed, then step out
	let wrecked = false; // free roam / street race at 0 % hull: forced landing, step out, car towed home
	// vehicle damage alert: last hull seen, its band (0 fine, 1 ≤ 50 %, 2 ≤ 25 %, 3 wrecked) and the critical-alarm timer
	let hullSeen = 1, hullBand = 0, alarmT = 0;
	const bandOf = ( h: number ) => h <= 0 ? 3 : h <= 0.25 ? 2 : h <= 0.5 ? 1 : 0;
	const nearCar = () => mode === 'foot' && player.root.position.distanceTo( car.root.position ) < 4.5;

	const board = () => {

		mode = 'car';
		car.piloted = true;
		player.hideBody();
		player.root.visible = false;
		player.flashlight.intensity = 0;
		chase.orbitYaw = 0;
		chase.snap();
		audio.board();
		gameUI.prompt( '' );
		ui.hint( isTouch ? '' : 'W/S thrust · A/D steer · Q/E up/down · X boost · Space brake · V camera · F to step out anywhere' );
		setTimeout( () => ui.hint( '' ), 7000 );

	};

	/** Step out anywhere: the driver's side if it's clear, else the other side, behind, in front, or on the roof. */
	const exitSpot = () => {

		const right = new THREE.Vector3( Math.cos( car.yaw ), 0, - Math.sin( car.yaw ) ), fwd = car.forward.clone().setY( 0 ).normalize();
		const c = car.root.position;
		const carCol = car.rb ? car.rb.collider( 0 ) : undefined;
		const ignore = carCol;
		for ( const off of [ right.clone().multiplyScalar( - 2.4 ), right.clone().multiplyScalar( 2.4 ), fwd.clone().multiplyScalar( - 3.6 ), fwd.clone().multiplyScalar( 3.6 ) ] ) {

			const p = c.clone().add( off ).setY( c.y + 1.2 );
			const g = player.groundBelow( p, 3.5, ignore );
			if ( g === null ) continue;
			p.y = g + 0.05;
			if ( player.fits( p, ignore ) ) return p;

		}
		return c.clone().setY( c.y + 1.6 ); // squeezed in: climb out onto the roof of the car

	};

	const leaveCar = () => {

		mode = 'foot';
		car.piloted = false;
		autoLand = false;
		const spot = onHomeRoof( car.root.position ) ? car.root.position.clone().addScaledVector( new THREE.Vector3( Math.cos( car.yaw ), 0, - Math.sin( car.yaw ) ), - 2.6 ).setY( 0.05 ) : exitSpot();
		player.placeAt( spot );
		player.root.visible = true;
		rig.yaw = car.yaw; rig.pitch = 0.05;
		rig.snap();
		camera.fov = settings.fov; camera.updateProjectionMatrix();
		if ( wrecked ) { wrecked = false; car.reset(); } // towed home and repaired (reset parks it on the home pad at full hull)

	};

	// ---- missions ----
	const startMission = ( m: MissionDef ) => {

		currentMission = m;
		race.stop();
		gameUI.hideResult();
		if ( mode === 'foot' ) {

			// warp back to the car and take off
			player.root.position.copy( car.root.position );
			board();

		}

		// every mission begins on its own start line (car placed, lined up, 3-2-1)
		missions.start( m, car, ( p ) => world.clearance( p, 40 ) );
		chase.snap();
		gameUI.toast( m.title, m.brief );
		state = 'play';
		if ( isTouch ) ui.touch( true ); // runs started straight from the title menu need the buttons too
		lockPointer();

	};

	const nextMission = () => {

		if ( currentMission?.job || currentMission?.story ) { gameUI.hideResult(); missions.clear(); lifeDir.togglePhone( 'jobs' ); return; }

		const i = MISSIONS.findIndex( ( m ) => m.id === currentMission?.id );
		const n = MISSIONS[ i + 1 ];
		if ( n && n.chapter <= level() ) startMission( n ); else { gameUI.hideResult(); gameUI.openMenu( 'missions' ); }

	};

	const finish = () => { if ( document.pointerLockElement ) document.exitPointerLock(); };

	missions.onCheckpoint = () => audio.chime();
	missions.onComplete = ( s, stars ) => {

		const m = s.def;
		if ( m.arcade ) {

			audio.success();
			state = 'paused';
			finish();
			arcadeUI.finish( s );
			return;

		}

		if ( m.job || m.story ) {

			audio.success();
			const r = lifeDir.complete( s, stars );
			gameUI.updatePilot();
			if ( unlock ) { unlock( 'mission1' ); if ( stars === 3 ) unlock( 'gold' ); if ( m.type === 'chase' ) unlock( 'chase' ); }
			state = 'paused'; // the result card or the story outro takes over; no pause menu behind it
			finish();
			if ( r ) {

				const t = `${Math.floor( s.elapsed / 60 )}:${String( Math.floor( s.elapsed % 60 ) ).padStart( 2, '0' )}`;
				setTimeout( () => { gameUI.result( true, s, stars, [ `Time: ${t}`, `Paid: +${r.credits.toLocaleString()} cr`, `XP: +${r.xp}`, ...r.lines ], true ); document.getElementById( 'r-next' )!.textContent = 'Job board'; }, 900 );

			}

			return;

		}

		const fragileBonus = m.fragile && ! s.damaged;
		const xp = Math.round( m.xp * ( 1 + ( stars - 1 ) * 0.25 ) );
		const credits = Math.round( m.credits * ( m.fragile && s.damaged ? 0.5 : 1 ) * ( 1 + ( stars - 1 ) * 0.2 ) );
		const prev = progress.results[ m.id ];
		const firstTime = ! prev;
		if ( ! prev || stars > prev.stars || ( stars === prev.stars && s.elapsed < prev.time ) ) progress.results[ m.id ] = { stars, time: s.elapsed };
		progress.stats.missions ++;
		const levelsGained = reward( firstTime ? xp : Math.round( xp * 0.4 ), credits );
		unlock( 'mission1' );
		if ( stars === 3 ) unlock( 'gold' );
		if ( m.type === 'delivery' && car.hull > 0.999 ) unlock( 'careful' );
		if ( m.type === 'chase' ) unlock( 'chase' );
		audio.success();
		gameUI.updatePilot();
		const t = `${Math.floor( s.elapsed / 60 )}:${String( Math.floor( s.elapsed % 60 ) ).padStart( 2, '0' )}`;
		const lines = [ `Time: ${t}`, `Gold time: ${Math.floor( m.gold / 60 )}:${String( m.gold % 60 ).padStart( 2, '0' )}`,
			`XP: +${firstTime ? xp : Math.round( xp * 0.4 )}${firstTime ? '' : ' (replay)'}`, `Credits: +${credits.toLocaleString()}` ];
		if ( m.fragile ) lines.push( fragileBonus ? 'Cargo intact, full pay.' : 'Cargo damaged, half pay.' );
		if ( levelsGained ) {

			const newCar = ( Object.keys( CARS ) as CarId[] ).find( ( id ) => CARS[ id ].unlock === level() );
			lines.push( `Pilot level ${level()} reached. Chapter ${Math.min( 5, level() )} missions are open.${newCar ? ` New car unlocked: ${CARS[ newCar ].name}.` : ''}` );

		}

		save( true );
		setTimeout( () => { gameUI.result( true, s, stars, lines, true ); document.getElementById( 'r-next' )!.textContent = 'Next mission'; finish(); }, 900 );

	};

	missions.onFail = ( s, why ) => {

		lifeDir.failed( s );

		audio.fail();
		gameUI.result( false, s, 0, [ `${why}${/[.!?]$/.test( why ) ? '' : '.'} Retry, or pick another mission.` ], false );
		finish();
		if ( car.hull <= 0 ) { car.reset(); chase.snap(); }

	};

	missions.onCountdown = ( n ) => { gameUI.countdown( n ); if ( n > 0 ) audio.chime(); else audio.success(); };
	missions.onRespawn = () => { chase.snap(); gameUI.toast( 'Back to checkpoint', '+5 s penalty' ); gameUI.countdown( 1 ); audio.chime(); };

	gameUI.onStartMission = startMission;
	gameUI.onRetry = () => currentMission && startMission( currentMission );
	gameUI.onNext = nextMission;
	gameUI.onFree = () => { missions.clear(); gameUI.hideResult(); state = 'play'; lockPointer(); };
	gameUI.onClose = () => { if ( state === 'paused' ) startPlaying(); };
	gameUI.onSelectCar = ( id ) => { progress.car = id; car.setCar( id, progress.paint ); save(); };
	gameUI.onPaint = ( c ) => { progress.paint = c; car.setPaint( c ); save(); };

	onAchievement( ( a ) => { gameUI.toast( `Achievement · ${a.title}`, a.text, 'ach' ); audio.unlockSfx(); } );
	car.onImpact = ( s ) => {

		chase.kick( s ); audio.impact( s );
		// crimes: crashing into traffic, ramming a police cruiser
		if ( s < 7 || mode !== 'car' || missions.active ) return;
		const p = car.root.position;
		if ( police.stars === 0 && police.near( p, 7 ) && car.speed > 8 ) wanted( 0, 2, 'Rammed a police cruiser' );
		else if ( cityTraffic.nearestDist( p ) < 7 ) wanted( 1, 1, 'Crashed into a car' );

	};

	const openGameMenu = ( tab: 'missions' | 'garage' | 'achievements' ) => {

		if ( state === 'play' ) state = 'paused';
		ui.overlay( false );
		gameUI.openMenu( tab );
		if ( document.pointerLockElement ) document.exitPointerLock();

	};

	document.getElementById( 'btn-missions' )!.addEventListener( 'click', () => { audio.start( traffic.audioSources, steamVents ); if ( state === 'menu' ) { state = 'paused'; ui.hud( true ); gameUI.show( true ); } openGameMenu( 'missions' ); } );
	document.getElementById( 'btn-garage' )!.addEventListener( 'click', () => { if ( state === 'menu' ) { state = 'paused'; ui.hud( true ); gameUI.show( true ); } openGameMenu( 'garage' ); } );
	document.getElementById( 'btn-achievements' )!.addEventListener( 'click', () => { if ( state === 'menu' ) { state = 'paused'; ui.hud( true ); gameUI.show( true ); } openGameMenu( 'achievements' ); } );

	initMenus( {
		onPlay: startPlaying,
		onQuality: ( q ) => { setSetting( 'qualityAuto', false ); applyQuality( q ); },
		onFov: ( v ) => { camera.fov = v; camera.updateProjectionMatrix(); },
		onPost: () => post.build(),
		onGrain: ( on ) => post.setGrain( on ),
		onVolume: ( v ) => audio.setVolume( v ),
		onPhotoClose: exitPhoto,
		onPhotoSave: () => { capture = true; },
		onExposure: ( v ) => { post.exposureMul.value = v / 0.85; },
		onDof: ( on, f, a ) => {

			post.focus.value = f; post.aperture.value = a;
			if ( on !== post.dofEnabled ) { post.dofEnabled = on; post.build(); }

		}
	}, quality );

	renderer.domElement.addEventListener( 'click', () => { if ( state === 'play' && ! document.pointerLockElement ) lockPointer(); } );
	document.addEventListener( 'pointerlockchange', () => {

		if ( ! document.pointerLockElement && state === 'play' ) pause();
		ui.hint( state === 'play' && ! document.pointerLockElement && ! isTouch ? 'Click to look around · drag also works' : '' );

	} );

	onKeyDown( ( code ) => {

		if ( arcadeUI.open ) { if ( code === 'Escape' ) { arcadeUI.close(); arcadeToMenu(); } return; }
		// a panel over the menu: only Esc (printed on it) does anything
		const panel = [ 'settings', 'online', 'credits' ].find( ( id ) => ! document.getElementById( id )!.classList.contains( 'hidden' ) );
		if ( panel ) { if ( code === 'Escape' ) document.getElementById( `${panel}-close` )!.click(); return; }
		if ( code === 'KeyQ' && ( state === 'paused' || state === 'menu' ) && ! gameUI.menuOpen && ! lifeDir.open ) { startArcade(); return; }
		if ( code === 'KeyO' && ( state === 'paused' || state === 'menu' ) && ! gameUI.menuOpen && ! lifeDir.open ) { netMenu.open( true ); return; }

		if ( lifeDir.key( code ) ) return; // phone / home / dialogue screens eat keys while open
		// keys printed on the start / pause menu (Enter on a focused button already clicks it)
		if ( ( state === 'menu' || state === 'paused' ) && ! document.getElementById( 'overlay' )!.classList.contains( 'hidden' ) ) {

			if ( ( code === 'Enter' || code === 'NumpadEnter' ) && ! ( document.activeElement instanceof HTMLButtonElement ) ) { startPlaying(); return; }
			if ( code === 'KeyK' ) { raceFromMenu(); return; }
			const btn = state === 'menu' ? ( { KeyM: 'btn-missions', KeyG: 'btn-garage', KeyJ: 'btn-achievements' } as Record<string, string> )[ code ] : undefined;
			if ( btn ) { document.getElementById( btn )!.click(); return; }

		}
		const inArcade = !! missions.state?.def.arcade && missions.active;
		if ( ( state === 'play' || state === 'paused' ) && ! gameUI.menuOpen && code === 'Tab' && ! inArcade ) { lifeDir.togglePhone(); return; }
		if ( state === 'play' && code === 'KeyH' && ! inArcade ) { lifeDir.openHome(); return; }

		if ( code === 'Escape' ) {

			if ( gameUI.menuOpen ) { gameUI.closeMenu(); startPlaying(); return; }
			if ( state === 'photo' ) exitPhoto();
			else if ( state === 'play' ) pause();
			else if ( state === 'paused' ) startPlaying();
			return;

		}

		if ( state !== 'play' && state !== 'paused' ) { if ( state === 'photo' && code === 'KeyP' ) exitPhoto(); return; }
		if ( code === 'KeyM' ) { gameUI.menuOpen ? ( gameUI.closeMenu(), startPlaying() ) : openGameMenu( 'missions' ); return; }
		if ( code === 'KeyG' ) { gameUI.menuOpen ? ( gameUI.closeMenu(), startPlaying() ) : openGameMenu( 'garage' ); return; }
		if ( code === 'KeyJ' ) { gameUI.menuOpen ? ( gameUI.closeMenu(), startPlaying() ) : openGameMenu( 'achievements' ); return; }
		if ( state !== 'play' ) return;

		// F gets in / out / takes a car (E too on foot; in the car E is descend)
		if ( code === 'KeyF' || ( code === 'KeyE' && mode === 'foot' ) ) {

			if ( mode === 'foot' && nearCar() ) board();
			else if ( mode === 'foot' && stealable() >= 0 ) carjack( stealable() );
			else if ( mode === 'car' ) {

				// step out anywhere; in the air the car first sets down on whatever is below (street or roof)
				if ( missions.active && ! missions.allowFoot ) gameUI.toast( 'Mission in progress', isTouch ? 'Finish the mission to step out.' : 'Finish or quit the mission (R restarts) to step out.' );
				else if ( car.landed && car.speed < 4 ) leaveCar();
				else if ( autoLand && ! wrecked ) { autoLand = false; input.keys.delete( 'KeyC' ); input.keys.delete( 'KeyB' ); gameUI.toast( 'Landing cancelled', '' ); }
				else { autoLand = true; gameUI.toast( 'Setting down', 'The car lands on the surface below, then you step out. ' + ( isTouch ? 'Exit' : 'F' ) + ' cancels.' ); }

			}

		}

		if ( code === 'KeyK' ) startRace();
		if ( code === 'KeyR' && race.active ) { startRace( true ); return; }
		if ( code === 'KeyT' && race.active && mode === 'car' && ! race.frozen ) { const c = race.lastCheckpoint(); car.hold( c.pos, c.yaw ); }
		// R restarts the mission you're in (or just finished / failed), not one you quit long ago
		if ( code === 'KeyR' && currentMission && ( missions.active || gameUI.resultOpen ) ) startMission( currentMission );
		if ( code === 'KeyP' ) enterPhoto();
		if ( code === 'KeyN' ) cycleTime();
		if ( code === 'F3' ) setSetting( 'showFps', ! settings.showFps );
		if ( code === 'KeyT' && missions.active && mode === 'car' ) missions.respawn( car );
		if ( code === 'KeyV' ) gameUI.toast( mode === 'car' ? chase.cycleView() : rig.cycleView(), isTouch ? 'Camera' : 'Camera · V to change' );
		if ( mode === 'foot' ) {

			if ( code === 'KeyL' ) player.toggleFlashlight();

		}

	} );

	const TIME_ORDER: TodMode[] = [ 'day', 'sunset', 'night', 'cycle' ];
	const setTime = ( m: TodMode ) => {

		clock.setMode( m );
		if ( settings.timeMode !== m ) setSetting( 'timeMode', m );
		gameUI.toast( TOD_LABEL[ m ], m === 'cycle' ? 'A full day passes in 24 minutes.' : isTouch ? '' : 'Press N to change the time of day.' );

	};
	const cycleTime = () => setTime( TIME_ORDER[ ( TIME_ORDER.indexOf( clock.mode ) + 1 ) % TIME_ORDER.length ] );
	( window as any ).__setTime = setTime;
	ui.onTime = ( m ) => setTime( m as TodMode );
	ui.setTimeLabel?.( clock.mode );

	onSettingsChange( ( k ) => { if ( k === 'volume' ) audio.setVolume( settings.volume ); if ( k === 'timeMode' ) ui.setTimeLabel?.( settings.timeMode ); } );

	window.addEventListener( 'resize', () => {

		camera.aspect = window.innerWidth / window.innerHeight;
		camera.updateProjectionMatrix();
		renderer.setSize( window.innerWidth, window.innerHeight );

	} );

	// ---------------------------------------------------------------- frame governor
	// How console/PC games keep a steady frame rate:
	//  1. dynamic resolution: drop the internal render scale fast when frames run long (≥ 2 slow
	//     windows in a row), raise it slowly and only after sustained headroom (hysteresis), so the
	//     render targets aren't reallocated back and forth (that reallocation itself stutters);
	//  2. output resolution: if the scene scale is at the floor and it's still slow, lower the native
	//     output pixel ratio (shafts, bloom, flare, motion blur and CAS run at output resolution);
	//  3. adaptive quality: only then step the graphics preset down, for this session only
	//     (unless the player picked a preset by hand).
	// Frames that compiled a pipeline, and the first seconds after entering play, are not GPU load:
	// counting them made the governor drop High → Medium on an M4 that holds 60 fps at High.
	const drs = {
		get scale() { return res.scale; }, set scale( v: number ) { res.scale = v; },
		win: [] as number[], slow: 0, fast: 0, cool: 4, lastDrop: - 99, lastUp: - 99, upLock: 0, age: 0, pipes: 0, goal: 1000 / 60, refresh: 1000 / 60,
		tick( realDt: number, now: number ) {

			// the frame time we aim for: 33 ms when capped, or a capped game would always look slow
			const goal = settings.cap30 ? 1000 / 30 : 1000 / 60;
			if ( goal !== this.goal ) { this.goal = this.refresh = goal; this.win.length = 0; this.slow = this.fast = 0; }
			if ( state !== 'play' && state !== 'intro' ) { this.win.length = 0; this.age = 0; return; }
			const pipes = pipeCount();
			const compiled = pipes !== this.pipes;
			this.pipes = pipes;
			this.age += realDt;
			if ( compiled || this.age < 4 ) { this.win.length = 0; return; } // warm-up or a shader compile, not GPU load
			this.win.push( realDt * 1000 ); this.cool -= realDt;
			if ( this.win.length < 60 ) return;
			// rAF intervals are vsync-quantised: a GPU frame of ~20 ms shows up as two 16.7 ms frames and one
			// 33 ms frame, which a 75th percentile never sees (measured on an M4 in free roam: p75 16.7 ms
			// while 1 frame in 7 missed). So: slow = the 90th percentile misses the refresh (up to 5 one-off
			// hitches per window are ignored); fast = 90% of frames land on the refresh, held for ~15 s.
			const sorted = [ ...this.win ].sort( ( x, y ) => x - y );
			const p50 = sorted[ Math.floor( sorted.length * 0.5 ) ], p90 = sorted[ Math.floor( sorted.length * 0.9 ) ];
			this.refresh = Math.min( this.refresh, p50 ); // learns 120 Hz screens; stays 16.7 ms on 60 Hz
			this.win.length = 0;
			const slowMs = Math.max( goal * 1.17, this.refresh * 1.2 );
			const late = this.win.length ? 0 : sorted.filter( ( x ) => x > slowMs ).length / sorted.length; // >6% missed frames reads as stutter
			this.slow = p90 > slowMs || late > 0.06 ? this.slow + 1 : 0;
			this.fast = p90 < this.refresh * 1.06 ? this.fast + 1 : 0;
			this.upLock -= 1;
			// a step up that made it slow again within ~10 s: undo it and stop stepping up for ~a minute
			if ( this.slow >= 1 && now - this.lastUp < 10 ) { this.lastUp = - 99; this.upLock = 60; this.slow = 2; this.cool = 0; }
			if ( this.cool > 0 ) return;
			let next = this.scale;
			const prStep = this.slow >= 2 && this.scale <= 0.81 && renderer.getPixelRatio() > 1 && now - this.lastDrop > 8;
			if ( this.slow >= 2 && ! prStep ) next = Math.max( 0.6, this.scale - ( p90 > goal * 1.8 ? 0.15 : 0.1 ) );
			else if ( this.fast >= 15 && this.upLock <= 0 ) next = Math.min( 1, this.scale + 0.05 );
			if ( Math.abs( next - this.scale ) > 0.01 ) {

				if ( next > this.scale ) this.lastUp = now;
				this.cool = next < this.scale ? 2 : 6; this.scale = next; this.slow = this.fast = 0;
				post.setInternalScale( preset.renderScale * this.scale ); // only the scene resolution changes; output stays native

			} else if ( prStep ) {

				// cheaper than a preset change and compiles nothing: lower the output pixel ratio one step
				this.lastDrop = now; this.slow = 0; this.cool = 3; this.scale = 1;
				renderer.setPixelRatio( Math.max( 1, renderer.getPixelRatio() - 0.25 ) );
				renderer.setSize( window.innerWidth, window.innerHeight );
				localStorage.setItem( 'skyline:prCap', String( renderer.getPixelRatio() ) ); // next visit starts there
				post.setInternalScale( preset.renderScale * this.scale );

			} else if ( this.scale <= 0.61 && this.slow >= 3 && settings.qualityAuto !== false && quality !== 'low' && now - this.lastDrop > 20 ) {

				const order: QualityName[] = [ 'low', 'medium', 'high', 'ultra' ];
				const q = order[ order.indexOf( quality ) - 1 ];
				this.lastDrop = now; this.slow = 0; this.cool = 4; this.scale = 0.85;
				applyQuality( q ); // this session only: the saved preset stays, so one bad minute can't lower it for good
				gameUI.toast( `Graphics: ${q[ 0 ].toUpperCase() + q.slice( 1 )}`, 'Lowered automatically for a smoother frame rate. You can change it in Settings.' );

			}

		}
	};
	( window as any ).__drs = drs;

	// ---------------------------------------------------------------- loop
	const timer = new THREE.Timer();
	timer.connect?.( document );
	let worldTime = 0;
	let smoothDt = 1 / 60;
	let hudClock = 0;
	let hitchClock = 0, hitchPipes = pipeCount();
	const hitches: { t: number; ms: number; newPipelines: number; res: number; pixelRatio: number; quality: QualityName }[] = [];
	( window as any ).__hitches = hitches;
	const blinker = hero.group.getObjectByName( 'blinker' );
	const tmpF = new THREE.Vector3(), tmpT = new THREE.Vector3();
	const nearTraffic: number[] = [], kq = new THREE.Quaternion(), UPV = new THREE.Vector3( 0, 1, 0 );
	const proxyOf: number[] = []; // traffic collider k → traffic car index (-1 = parked)

	let coverCheck = 0, covered = false, idleAcc = 0;
	let lastTick = 0;
	renderer.setAnimationLoop( () => {

		// 30 fps cap: skip the whole frame (simulation too), not just the drawing. Half a 120 Hz frame of slack,
		// so a slightly early screen refresh isn't missed.
		const tickAt = performance.now();
		if ( settings.cap30 && tickAt - lastTick < 1000 / 30 - 4 ) return;
		lastTick = tickAt;

		timer.update();
		gamepads.poll( Math.min( timer.getDelta(), 0.1 ) );
		// frame-time smoothing: the simulation steps with a lightly filtered dt so one late frame
		// doesn't jerk the car and camera (the clock still catches up over the next frames)
		const realDt = Math.min( timer.getDelta(), 1 / 15 );
		smoothDt += ( realDt - smoothDt ) * 0.3;
		const dt = Math.min( smoothDt, 1 / 20 );
		const live = state === 'play' || state === 'intro' || state === 'menu';
		const wdt = state === 'photo' || state === 'paused' ? 0 : dt; // photo mode / menus freeze the world
		worldTime += wdt;

		// --- time of day ---
		if ( clock.tick( state === 'photo' ? 0 : dt ) ) {

			tod = evalTod( clock.hour, tod );
			applyTodGlobals( tod );
			atmosphere.applyTod( tod, renderer );
			post.exposure.value = tod.exposure;
			post.shaftStrength.value = tod.shafts;
			post.setBloom( tod.bloom );

		}

		// --- simulation ---
		player.update( mode === 'foot' ? wdt : 0, rig.yaw, state !== 'play' || mode !== 'foot' );
		// kinematic proxies for the traffic cars closest to you (so you can actually hit them), in the car AND on
		// foot: they used to stop following their cars when you stepped out, leaving car-sized invisible walls
		// wherever the traffic had been (running on the spot against nothing)
		if ( state === 'play' ) {

			const kin = phys.ensureKinematic( 14 );
			while ( proxyOf.length < kin.length ) proxyOf.push( - 1 );
			const cp = mode === 'car' ? car.root.position : player.root.position;
			// on foot the traffic blocks you but drives through your parked car, as it always has (no shunting, no damage)
			const tg = groups( GROUP_TRAFFIC, mode === 'car' ? 0xffff : 0xffff & ~ GROUP_CAR );
			if ( kin[ 0 ] && kin[ 0 ].collider( 0 ).collisionGroups() !== tg ) for ( const b of kin ) b.collider( 0 ).setCollisionGroups( tg );
			const near = nearTraffic;
			near.length = 0;
			const P = cityTraffic.positions;
			for ( let i = 0; i < P.length; i ++ ) { const d = P[ i ].distanceToSquared( cp ); if ( d < 160 * 160 ) near.push( i ); }
			near.sort( ( a, b ) => P[ a ].distanceToSquared( cp ) - P[ b ].distanceToSquared( cp ) );
			near.length = Math.min( near.length, kin.length );
			// Stable assignment: a collider stays with its car while that car is near. Switching cars (or a
			// car wrapping round its lane) TELEPORTS the collider; moving it with setNextKinematic would sweep
			// it through space at huge speed and hit the player out of nowhere.
			const wanted = new Set( near );
			for ( let k = 0; k < kin.length; k ++ ) if ( proxyOf[ k ] >= 0 && ! wanted.has( proxyOf[ k ] ) ) proxyOf[ k ] = - 1;
			for ( const k of proxyOf ) if ( k >= 0 ) wanted.delete( k );
			const fresh = [ ...wanted ];
			kin.forEach( ( b, k ) => {

				let teleport = false;
				if ( proxyOf[ k ] < 0 && fresh.length ) { proxyOf[ k ] = fresh.pop()!; teleport = true; }
				const i = proxyOf[ k ];
				if ( i < 0 ) {

					if ( b.translation().y > - 4000 ) { const park = { x: 0, y: - 5000 - k * 10, z: 0 }; b.setTranslation( park, false ); b.setNextKinematicTranslation( park ); }
					return;

				}

				const t = b.translation();
				if ( ( t.x - P[ i ].x ) ** 2 + ( t.y - P[ i ].y ) ** 2 + ( t.z - P[ i ].z ) ** 2 > 64 ) teleport = true; // > 8 m in a frame
				kq.setFromAxisAngle( UPV, cityTraffic.yawOf( i ) );
				if ( teleport ) { b.setTranslation( P[ i ], true ); b.setRotation( kq, true ); }
				b.setNextKinematicTranslation( P[ i ] );
				b.setNextKinematicRotation( kq );

			} );

		}

		// a wreck outside missions (missions respawn you themselves): the thrusters give out and it sets down
		if ( ! wrecked && mode === 'car' && state === 'play' && ! missions.active && car.hull <= 0 ) {

			wrecked = true; autoLand = true;
			gameUI.hullAlert( 'Vehicle wrecked', 'Thrusters failing: setting down. It gets towed home for repair; take a car off the street meanwhile.', true, 7 );

		}
		// ---- vehicle damage alert ----
		{

			const h = car.hull, band = bandOf( h );
			if ( h > hullSeen + 1e-3 ) { hullBand = band; if ( band === 0 ) gameUI.clearHullAlert(); } // repaired / mission reset
			else if ( h < hullSeen - 3e-3 ) {

				gameUI.damageHit( hullSeen - h );
				if ( band > hullBand ) {

					hullBand = band;
					const where = missions.active ? 'Avoid hard hits.' : 'Avoid hard hits; land on your home pad to repair.';
					if ( band === 1 ) { gameUI.hullAlert( 'Vehicle damaged', `Condition ${Math.ceil( h * 100 )}%. ${where}`, false ); audio.alarm( false ); }
					else if ( band === 2 ) { gameUI.hullAlert( 'Vehicle critical', `Condition ${Math.ceil( h * 100 )}%. One more hard hit could wreck it. Land now.`, true, 5 ); audio.alarm( true ); alarmT = 2.5; }
					else if ( missions.active ) gameUI.hullAlert( 'Vehicle wrecked', 'Back to the last checkpoint, repaired.', true, 4 );

				}

			}
			hullSeen = h;
			const crit = mode === 'car' && state === 'play' && h > 0 && h <= 0.25;
			gameUI.hullCritical( crit );
			if ( crit ) { alarmT -= dt; if ( alarmT <= 0 ) { audio.alarm( true ); alarmT = 2.5; } } else alarmT = 0;
			// set down on the home pad outside a mission: the crew patches it up
			if ( ! missions.active && ! wrecked && mode === 'car' && car.landed && h < 1 && onHomeRoof( car.root.position ) ) {

				car.hull = 1; car.repair();
				gameUI.toast( 'Repaired', 'Your car is back to full condition.' );

			}

		}
		if ( wrecked && missions.active ) { wrecked = false; autoLand = false; } // a mission took over (it repairs the car)
		if ( wrecked ) { input.keys.delete( 'KeyQ' ); input.touchUp = false; } // no climbing on dead thrusters
		if ( autoLand ) {

			if ( mode !== 'car' || state !== 'play' ) autoLand = false;
			else if ( car.landed && car.speed < 4 ) { input.keys.delete( 'KeyC' ); input.keys.delete( 'KeyB' ); leaveCar(); }
			else { input.keys.add( 'KeyC' ); input.keys.add( 'KeyB' ); }
			if ( ! autoLand ) { input.keys.delete( 'KeyC' ); input.keys.delete( 'KeyB' ); }

		}
		car.landAssist = autoLand;
		if ( race.frozen && raceGrid ) car.hold( raceGrid.pos, raceGrid.yaw );
		// the physics world runs whenever the game does (on foot too: the parked car settles, cruisers and
		// rivals move their bodies, the walking capsule sees fresh collision); the car only takes input when piloted
		car.update( wdt, worldTime, state !== 'play' || missions.frozen || race.frozen );
		breakables.update( wdt, car, mode === 'car' ? car.root.position : player.root.position, camera );
		race.update( wdt, car.root.position, car.stats.maxSpeed );
		if ( race.active && mode !== 'car' ) { race.stop(); gameUI.toast( 'Race abandoned', 'You left the car.' ); }
		if ( state === 'play' && ( mode === 'car' || missions.op ) ) missions.update( wdt, car );
		// the fly-in runs on the on-foot camera; in a car (chase camera) there is nothing to wait for
		if ( state === 'intro' && ( ! rig.introPlaying || mode === 'car' ) ) {

			rig.endIntro();
			state = 'play';
			ui.hint( isTouch ? '' : 'Walk to your car and press F · Tab phone · H home' );
			beginLife();
			setTimeout( () => state === 'play' && mode === 'foot' && ui.hint( '' ), 8000 );

		}

		// --- cameras ---
		// the rider shows on the bike from outside; in the cockpit / bonnet views you are the rider
		car.showRider( mode === 'car' && ( state === 'photo' || chase.view < 3 ) );
		if ( state === 'photo' ) rig.update( dt, worldTime );
		else if ( mode === 'car' && ( live || state === 'paused' ) ) chase.update( dt, worldTime );
		else if ( live ) rig.update( dt, worldTime );
		else takeLookReset();

		// --- world ---
		traffic.update( wdt, worldTime );
		camera.updateMatrixWorld();
		const occ = city.updateVisibility( camera ); // chunk frustum + occlusion culling + LOD
		streets.grid.update( camera, occ );
		labs.update( camera, occ );
		cityTraffic.focus.copy( mode === 'car' ? car.root.position : player.root.position );
		cityTraffic.blocker = mode === 'foot' ? player.root.position : null;
		cityTraffic.update( wdt, worldTime, camera, occ );
		police.update( wdt, mode === 'car' ? car.root.position : player.root.position, mode === 'car' ? car.velocity : _zero, mode === 'foot', mode === 'foot' || car.speed < 4, camera, ( ! missions.active || missions.policeOn ) && ! race.active );
		audio.siren( state === 'play' ? police.siren : 0 );
		gameUI.blips = police.positions();
		gameUI.raceBlips = race.positions();
		steam.update( wdt, camera, worldTime );
		billboards.update( worldTime );
		districts.update( worldTime );
		const focus = mode === 'car' ? car.root.position : player.root.position;
		dropFocus.copy( focus );
		// multiplayer: send our state, move everyone else
		const me = mode === 'car' ? car.root.position : player.root.position;
		net.send( dt, { p: [ me.x, me.y, me.z ], r: mode === 'car' ? car.root.rotation.y : player.root.rotation.y, m: mode === 'car' ? 1 : 0,
			a: Math.max( 0, ANIMS.indexOf( player.current ) ), c: Math.max( 0, CAR_IDS.indexOf( car.id ) ), k: progress.paint, v: mode === 'car' ? car.speed ?? 0 : player.speed } );
		net.update( dt, camera );
		crowd.update( wdt, focus, camera, net.avoiders( [ ...( mode === 'car' ? [ { p: car.root.position, r: 2.6 } ] : [ { p: player.root.position, r: 0.4 } ] ), ...police.positions().map( ( p ) => ( { p, r: 3 } ) ) ] ) );
		atmosphere.update( focus );
		if ( mode === 'foot' ) player.updateFlashlight( camera );
		if ( blinker ) blinker.visible = ( worldTime % 1.6 ) < 0.18;
		post.update( dt, state === 'photo' ? 0 : mode === 'car' ? chase.angularSpeed : rig.angularSpeed );

		// --- stats + achievements (while flying) ---
		if ( mode === 'car' && state === 'play' ) {

			const p = car.root.position;
			const moved = p.distanceTo( lastPos );
			if ( moved < 50 ) progress.stats.distance += moved;
			lastPos.copy( p );
			const kmh = car.kmh;
			progress.stats.topSpeed = Math.max( progress.stats.topSpeed, kmh );
			progress.stats.maxAlt = Math.max( progress.stats.maxAlt, car.altitude );
			if ( car.airborne > 1 ) unlock( 'liftoff' );
			if ( kmh > 300 ) unlock( 'v300' );
			if ( kmh > 420 ) unlock( 'v420' );
			if ( car.altitude > 500 ) unlock( 'alt500' );
			if ( car.altitude < 15 && kmh > 120 ) unlock( 'canyon' );
			if ( progress.stats.distance > 50000 ) unlock( 'long' );
			// Sunchaser: continuous run north along the Central Axis
			if ( Math.abs( p.x ) < 60 && car.velocity.z < - 5 ) { if ( axisStartZ === null ) axisStartZ = p.z; if ( axisStartZ - p.z > 1500 ) unlock( 'axis' ); } else axisStartZ = null;
			// Close shave: skim a building at speed without hitting it
			if ( kmh > 200 && worldTime - car.lastImpact > 1.5 && worldTime - lastNearMiss > 2 ) {

				const c = world.clearance( p.clone().add( new THREE.Vector3( 0, 1.1, 0 ) ), 6 );
				if ( c < 4 + 2.1 && c > 2.15 ) { lastNearMiss = worldTime; progress.stats.nearMisses ++; unlock( 'nearmiss' ); gameUI.toast( 'Close shave!', `${Math.round( c - 2.1 )} m from the wall at ${Math.round( kmh )} km/h` ); }

			}

			save();

		} else lastPos.copy( car.root.position );

		// --- HUD ---
		const ms = missions.state && ! missions.state.done && ! missions.state.failed ? missions.state : race.state;
		lifeDir.update( dt, state === 'play' );
		if ( ms?.def.arcade && ms.def.id !== 'race' ) arcadeUI.updateHud( ms );
		if ( lifeDir.homeTarget && atHome() ) lifeDir.homeTarget = false;
		const waypoint = ms ? ms.target : mode === 'car' ? CAR_SPAWN : car.root.position;
		hud.update( camera, waypoint, mode === 'car' ? car.hull : player.health, mode === 'car' ? car.boost : player.stamina, dt, settings.showFps );
		const f = tmpF.set( 0, 0, - 1 ).applyQuaternion( camera.quaternion );
		hudClock += dt;
		if ( hudClock > 1 / 20 ) {

			// text + minimap at 20 Hz: DOM/canvas work every frame costs layout time for no visible gain
			hudClock = 0;
			gameUI.flight( mode === 'car', car.kmh, car.altitude, car.boost, car.hull );
			gameUI.mission( ms );
			gameUI.minimap( mode === 'car' ? car.root.position : player.root.position, Math.atan2( - f.x, - f.z ), ms );

		}
		// on-screen waypoint: diamond + distance over the objective, pinned to the screen edge when off-screen
		if ( ms && state === 'play' ) {

			const behind = tmpT.copy( ms.target ).sub( camera.position ).dot( f ) < 0;
			const v = tmpT.copy( ms.target ).project( camera );
			let x = v.x, y = v.y;
			if ( behind ) { x = - x; y = - y; }
			const off = behind || Math.abs( x ) > 0.92 || Math.abs( y ) > 0.88;
			if ( off ) { const k = Math.max( Math.abs( x ) / 0.92, Math.abs( y ) / 0.88, 1e-3 ); x /= k; y /= k; }
			gameUI.waypoint( ( x * 0.5 + 0.5 ) * innerWidth, ( - y * 0.5 + 0.5 ) * innerHeight, ms.distance, off, ms.kind ?? ms.def.type );

		} else if ( lifeDir.homeTarget && state === 'play' ) {

			const behind = tmpT.copy( CAR_SPAWN ).sub( camera.position ).dot( f ) < 0;
			const v = tmpT.copy( CAR_SPAWN ).project( camera );
			let x = behind ? - v.x : v.x, y = behind ? - v.y : v.y;
			const off = behind || Math.abs( x ) > 0.92 || Math.abs( y ) > 0.88;
			if ( off ) { const k = Math.max( Math.abs( x ) / 0.92, Math.abs( y ) / 0.88, 1e-3 ); x /= k; y /= k; }
			gameUI.waypoint( ( x * 0.5 + 0.5 ) * innerWidth, ( - y * 0.5 + 0.5 ) * innerHeight, camera.position.distanceTo( CAR_SPAWN ), off, 'home' );

		} else gameUI.waypoint( 0, 0, 0, false, null );
		if ( state === 'play' ) {

			if ( mode === 'foot' && nearCar() ) gameUI.prompt( `F · Board the ${car.stats.name}` );
			else if ( stealable() >= 0 ) gameUI.prompt( 'F · Take this car' );
			else if ( mode === 'car' && ! ms && ! autoLand ) gameUI.prompt( car.landed && car.speed < 4 ? 'F · Step out' : car.speed < 8 ? 'F · Land and step out' : '' );
			else gameUI.prompt( mode === 'car' && ms?.tip && ms.countdown <= 0 ? ms.tip : '' );

		}

		audio.engine( mode === 'car' && ( state === 'play' || state === 'intro' ), Math.min( 1, car.speed / car.stats.boostSpeed ), car.throttle, car.boosting, ! car.landed, Math.max( dt, 1e-3 ) );
		audio.update( camera, Math.max( wdt, 1e-3 ), worldTime );

		// Idle frame pacing (fanless laptops and phones throttle under sustained GPU load): skip the render while an
		// opaque full-screen life screen (home / dialogue art) hides the city, render ~10 fps while paused behind a
		// menu (the world is frozen, frames are near-identical) and ~30 fps behind the title menu. The canvas keeps
		// showing the last frame. Play, intro and photo mode always render every frame.
		if ( -- coverCheck <= 0 ) { coverCheck = 12; covered = !! document.querySelector( '.home:not(.hidden), .dialog:not(.hidden)' )?.getClientRects().length; }
		const idleHz = state === 'paused' ? 10 : state === 'menu' ? 30 : 0;
		idleAcc += realDt;
		const skipRender = covered && state !== 'photo' ? true : idleHz > 0 && idleAcc < 1 / idleHz - 0.004;
		if ( ! skipRender ) { idleAcc = 0; post.render(); }
		// diagnostics: window.__hitches logs frames over 45 ms in the first 60 s of play
		if ( ( state === 'play' || state === 'intro' ) && hitchClock < 60 ) {

			const rawDt = timer.getDelta(), pipes = pipeCount();
			hitchClock += rawDt;
			if ( rawDt > 0.045 ) hitches.push( { t: + hitchClock.toFixed( 1 ), ms: Math.round( rawDt * 1000 ), newPipelines: pipes - hitchPipes, res: Math.round( drs.scale * 100 ), pixelRatio: renderer.getPixelRatio(), quality } );
			hitchPipes = pipes;

		}
		drs.tick( realDt, performance.now() / 1000 );
		if ( settings.showFps ) hud.extra = `${quality} · ${Math.round( drs.scale * 100 )}% res · ${backend}`;

		if ( capture ) {

			capture = false;
			renderer.domElement.toBlob( ( b ) => {

				if ( ! b ) return;
				const a = document.createElement( 'a' );
				a.href = URL.createObjectURL( b );
				a.download = `skyline-${Date.now()}.png`;
				a.click();
				setTimeout( () => URL.revokeObjectURL( a.href ), 2000 );

			}, 'image/png' );

		}

	} );

	function takeLookReset() { input.lookDX = 0; input.lookDY = 0; }

	// ---------------------------------------------------------------- ready
	loader.set( 1, 'Ready' );
	await nextFrame();
	loader.hide();
	hdAllowed = true; void sharpen();
	ui.overlay( true );
	( window as any ).__skyline = { renderer, scene, camera, player, rig, post, atmosphere, settings, backend, input, car, chase, missions, world, city, get state() { return state; }, get mode() { return mode; },
		debug: { phys, highways, hero, gamepads, arcadeUI, startArcade, Raycaster: THREE.Raycaster, streetsGroup: streets.group, setHour: ( h: number ) => { clock.mode = 'day'; clock.hour = h; ( clock as any ).target = null; tod = evalTod( h, tod ); applyTodGlobals( tod ); atmosphere.applyTod( tod, renderer, true ); post.exposure.value = tod.exposure; post.shaftStrength.value = tod.shafts; post.setBloom( tod.bloom ); }, board, leaveCar, startMission, setState: ( v: typeof state ) => { state = v; }, cityTraffic, traffic, steam, billboards, gameUI, hud, drs, districtPlan, districts, crowd, net, MISSIONS, police, race, startRace, carjack, stealable, exitSpot, breakables } };

}

boot().catch( ( e ) => {

	console.error( e );
	showError( `Couldn't start the renderer.\n\n${e?.message ?? e}\n\nTry a recent Chrome / Edge / Safari with WebGPU, or any browser with WebGL2.` );

} );
