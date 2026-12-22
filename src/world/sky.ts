/**
 * Sky, sun, image-based lighting, atmospheric fog and bounce light.
 *
 *  - SkyMesh (physically based Rayleigh/Mie sky with clouds) at golden hour.
 *  - The sky is captured once into a PMREM cube → scene.environment (IBL for diffuse + reflections).
 *  - Directional sun (#FFC98A) with cascaded shadow maps (CSMShadowNode).
 *  - Fog: distance haze + dense height fog below the rooftops, coloured with a forward-scatter
 *    (Henyey-Greenstein-like) term so haze glows gold toward the sun = atmospheric perspective.
 *  - LightProbeGrid around the playable area, baked at startup (direct + 1 bounce) so shaded
 *    surfaces pick up warm bounced light and never go pure black.
 *  - HDRI lighting: once the HDRI pack arrives, three photographed skies (Poly Haven "pure sky" sets,
 *    CC0: day, sunset, overcast night) replace the procedural sky in the IBL bake, blended by time of
 *    day and turned so their sun / moon sits where the game's light comes from. The sun itself is
 *    clamped out of the bake (the directional light already is the sun). At night the overcast sky is
 *    also drawn on the dome as clouds lit from below by the city.
 */
import * as THREE from 'three/webgpu';
import { fetchPack } from '../core/assets';
import {
	Fn, float, vec2, vec3, color, positionWorld, cameraPosition, uniform, smoothstep, mix, exp, max, min, pow, fog, length, clamp, texture, equirectUV, dot
} from 'three/tsl';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { SkyMesh } from 'three/addons/objects/SkyMesh.js';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import { LightProbeGrid } from 'three/addons/lighting/LightProbeGrid.js';
import { sunDirection, SUN_COLOR, SUN_ELEVATION_DEG, STREET_Y } from './layout';
import { todU, type TodState } from './tod';
import { isPhone, type QualityPreset } from '../core/settings';

export const fogParams = {
	density: uniform( 0.00016 ),
	heightDensity: uniform( 0.001 ),
	hazeColor: uniform( new THREE.Color( 0.42, 0.55, 0.78 ) ),
	sunHaze: uniform( new THREE.Color( 0.35, 0.3, 0.24 ) ),
	sunDir: uniform( sunDirection.clone() )
};

export type HdriSet = { day: THREE.DataTexture; sunset: THREE.DataTexture; night: THREE.DataTexture };
/** Where each packed HDRI has its sun / moon (u along the panorama, measured offline from the brightest pixel). */
const HDRI_SUN_U = { day: 0.595, sunset: 0.612, night: 0.599 };
const MOON_DIR = new THREE.Vector3().setFromSphericalCoords( 1, THREE.MathUtils.degToRad( 90 - 36 ), THREE.MathUtils.degToRad( 145 ) );
const dirU = ( d: THREE.Vector3 ) => Math.atan2( d.z, d.x ) / ( 2 * Math.PI ) + 0.5; // same mapping as TSL equirectUV

/** Fetch + decode the HDRI pack (base64 .hdr files in one json). Resolves null if it is missing. */
export async function loadHdriPack( url: string ): Promise<HdriSet | null> {

	try {

		const pack: Record<string, string> = await fetchPack( url );
		const loader = new HDRLoader().setDataType( THREE.HalfFloatType );
		const out: any = {};
		for ( const k of [ 'day', 'sunset', 'night' ] ) {

			const bin = atob( pack[ k ] ), u8 = new Uint8Array( bin.length );
			for ( let i = 0; i < bin.length; i ++ ) u8[ i ] = bin.charCodeAt( i );
			const d: any = loader.parse( u8.buffer );
			// flip rows on the CPU (row 0 of a .hdr is the top) rather than rely on flipY for data textures
			const w = d.width, h = d.height, data = d.data as Uint16Array, row = w * 4, tmp = new Uint16Array( row );
			for ( let y = 0; y < h >> 1; y ++ ) { const a = y * row, b = ( h - 1 - y ) * row; tmp.set( data.subarray( a, a + row ) ); data.copyWithin( a, b, b + row ); data.set( tmp, b ); }
			const t = new THREE.DataTexture( data, w, h, THREE.RGBAFormat, THREE.HalfFloatType );
			t.colorSpace = THREE.LinearSRGBColorSpace;
			t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.ClampToEdgeWrapping;
			t.minFilter = t.magFilter = THREE.LinearFilter;
			t.generateMipmaps = false; t.flipY = false;
			t.needsUpdate = true;
			out[ k ] = t;

		}

		return out as HdriSet;

	} catch ( e ) {

		console.info( '[skyline] no HDRI pack, keeping the procedural sky for lighting', e );
		return null;

	}

}

export class Atmosphere {

	sky: SkyMesh;
	sun: THREE.DirectionalLight;
	csm: any;
	hemi: THREE.HemisphereLight;
	probes: LightProbeGrid | null = null;
	stars: THREE.Points;
	dome: THREE.Mesh;
	private pmrem: THREE.PMREMGenerator | null = null;
	private envRT: THREE.RenderTarget | null = null;
	private envScene: THREE.Scene | null = null;
	private envSky: SkyMesh | null = null;
	private envGround: THREE.Mesh | null = null;
	private bakedHour = - 99;
	private state: TodState | null = null;
	private hdri: HdriSet | null = null;
	private envHdri: THREE.Mesh | null = null;
	private hdriU = {
		w: uniform( new THREE.Vector3( 1, 0, 0 ) ), // day, sunset, night weights
		off: uniform( new THREE.Vector3() ), // u offsets that line each sky's sun / moon up with the game's
		night: uniform( new THREE.Color( 0.55, 0.72, 1.2 ) ), // city glow under the night clouds
	};

	constructor( private scene: THREE.Scene, private camera: THREE.PerspectiveCamera, quality: QualityPreset ) {

		// --- sky ---
		const sky = new SkyMesh();
		sky.scale.setScalar( 9000 );
		// three r188 deprecated turbidity: haze scales with turbidity × mieCoefficient, so the old
		// turbidity (3.2 here) folds into mieCoefficient as mie × turbidity / 2 and turbidity stays at 2
		sky.rayleigh.value = 2.6;
		sky.mieCoefficient.value = 0.004 * 3.2 / 2;
		sky.mieDirectionalG.value = 0.93;
		( sky as any ).cloudCoverage && ( ( sky as any ).cloudCoverage.value = 0.42 );
		( sky as any ).cloudDensity && ( ( sky as any ).cloudDensity.value = 0.55 );
		( sky as any ).cloudElevation && ( ( sky as any ).cloudElevation.value = 0.42 );
		( sky as any ).showSunDisc && ( ( sky as any ).showSunDisc.value = true );
		sky.sunPosition.value.copy( sunDirection );
		( sky.material as any ).fog = false;
		sky.frustumCulled = false;
		scene.add( sky );
		this.sky = sky;

		// --- sun with cascaded shadows ---
		const sun = new THREE.DirectionalLight( SUN_COLOR, 4.5 );
		// Phones: no sun shadows or light probes. Both add code to every material (slow to compile), and drawing the
		// shadow maps would double the draw calls.
		sun.castShadow = ! isPhone;
		sun.shadow.mapSize.set( quality.shadowMapSize, quality.shadowMapSize );
		sun.shadow.bias = - 0.0002;
		sun.shadow.normalBias = 0.03;
		sun.shadow.radius = 2;
		sun.shadow.camera.near = 1;
		sun.shadow.camera.far = 2000;
		const ext = 600;
		Object.assign( sun.shadow.camera, { left: - ext, right: ext, top: ext, bottom: - ext } );
		sun.position.copy( sunDirection ).multiplyScalar( 500 );
		const csm = new CSMShadowNode( sun, { cascades: quality.cascades, maxFar: 450, mode: 'practical', lightMargin: 250 } );
		csm.fade = true;
		sun.shadow.shadowNode = csm;
		scene.add( sun );
		scene.add( sun.target );
		this.sun = sun;
		this.csm = csm;

		// Soft sky/ground fill so nothing is ever pitch black (probes add the real bounce).
		this.hemi = new THREE.HemisphereLight( new THREE.Color( 0.55, 0.62, 0.75 ), new THREE.Color( 0.32, 0.25, 0.2 ), 0.22 );
		scene.add( this.hemi );

		// --- stars (fade in at night) ---
		const N = 2600, pos = new Float32Array( N * 3 ), col = new Float32Array( N * 3 );
		let seed = 7;
		const rnd = () => ( seed = ( seed * 16807 ) % 2147483647 ) / 2147483647;
		for ( let i = 0; i < N; i ++ ) {

			const u = rnd(), v = rnd() * 0.92 + 0.08; // upper hemisphere only
			const th = u * Math.PI * 2, y = v, r = Math.sqrt( 1 - y * y );
			pos.set( [ Math.cos( th ) * r * 7000, y * 7000, Math.sin( th ) * r * 7000 ], i * 3 );
			const b = Math.pow( rnd(), 3 ) * 2.2 + 0.25, w = rnd();
			col.set( [ b * ( 0.8 + w * 0.2 ), b * 0.9, b * ( 1.0 - w * 0.15 ) ], i * 3 );

		}

		const sg = new THREE.BufferGeometry();
		sg.setAttribute( 'position', new THREE.BufferAttribute( pos, 3 ) );
		sg.setAttribute( 'color', new THREE.BufferAttribute( col, 3 ) );
		const sm = new THREE.PointsNodeMaterial( { vertexColors: true, sizeAttenuation: false, size: 1.6, transparent: true, depthWrite: false, fog: false } as any );
		( sm as any ).opacityNode = todU.night.mul( todU.night );
		this.stars = new THREE.Points( sg, sm );
		this.stars.frustumCulled = false;
		this.stars.renderOrder = - 1;
		scene.add( this.stars );

		// --- night sky: deep navy dome with warm light-pollution glow along the horizon ---
		const dome = new THREE.Mesh( new THREE.SphereGeometry( 8000, 32, 16 ), new THREE.MeshBasicNodeMaterial( { side: THREE.BackSide, transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending } as any ) );
		{

			const dy = positionWorld.sub( cameraPosition ).normalize().y;
			const zenith = vec3( 0.004, 0.007, 0.018 );
			const horizon = vec3( 0.018, 0.026, 0.05 );
			const glow = vec3( 0.03, 0.045, 0.1 ).mul( smoothstep( 0.25, - 0.02, dy ) ); // light pollution: cold blue over the city
			( dome.material as any ).colorNode = mix( horizon, zenith, smoothstep( 0.0, 0.6, dy ) ).add( glow ).mul( todU.night );

		}

		dome.frustumCulled = false; dome.renderOrder = - 2;
		this.dome = dome;
		scene.add( dome );

		// --- atmospheric fog ---
		scene.fogNode = fog( this.fogColor(), this.fogFactor() );

	}

	/** Overcast night HDRI as seen from the street: clouds lit from below by the city (blue-tinted, moon glow kept soft). */
	private nightClouds( dir: any ) {

		if ( ! this.hdri ) throw new Error( 'nightClouds before setHdri' );

		const uv = equirectUV( dir );
		const c = min( texture( this.hdri.night, vec2( uv.x.add( this.hdriU.off.z ), uv.y ) ).rgb, vec3( 2.5 ) );
		return c.mul( this.hdriU.night ).mul( 0.03 );

	}

	/** Install the photographed skies: rebuild the dome / star materials that sample them, add the IBL sphere. */
	setHdri( h: HdriSet ) {

		this.hdri = h;
		this.hdriU.off.value.z = HDRI_SUN_U.night - dirU( MOON_DIR );
		const U = this.hdriU;
		// dome + stars: same node graphs as the constructor, now with clouds
		{

			const dy = positionWorld.sub( cameraPosition ).normalize().y;
			const zenith = vec3( 0.004, 0.007, 0.018 ), horizon = vec3( 0.018, 0.026, 0.05 );
			const glow = vec3( 0.03, 0.045, 0.1 ).mul( smoothstep( 0.25, - 0.02, dy ) );
			const clouds = this.nightClouds( positionWorld.sub( cameraPosition ).normalize() ).mul( smoothstep( - 0.05, 0.08, dy ) );
			const dm: any = this.dome.material;
			dm.colorNode = mix( horizon, zenith, smoothstep( 0.0, 0.6, dy ) ).add( glow ).add( clouds ).mul( todU.night );
			dm.needsUpdate = true;
			const sm: any = this.stars.material;
			const cl = dot( this.nightClouds( positionWorld.sub( cameraPosition ).normalize() ), vec3( 0.33 ) );
			sm.opacityNode = todU.night.mul( todU.night ).mul( cl.smoothstep( 0.004, 0.03 ).oneMinus() );
			sm.needsUpdate = true;

		}

		// IBL sphere for the environment bake
		const m = new THREE.MeshBasicNodeMaterial( { side: THREE.BackSide, fog: false } as any );
		const uv = equirectUV( positionWorld.normalize() );
		const at = ( t: THREE.Texture, off: any ) => texture( t, vec2( uv.x.add( off ), uv.y ) ).rgb;
		// levels matched by eye to the procedural sky the city was tuned under (glass and wet-road reflections)
		const sky = at( h.day, U.off.x ).mul( U.w.x ).mul( 1.7 )
			.add( at( h.sunset, U.off.y ).mul( U.w.y ).mul( 1.8 ) )
			.add( at( h.night, U.off.z ).mul( U.w.z ).mul( U.night ).mul( 0.06 ) );
		m.colorNode = min( sky, vec3( 12 ) ); // sun clamped: the directional light is the sun
		this.envHdri = new THREE.Mesh( new THREE.SphereGeometry( 900, 64, 32 ), m );
		this.envHdri.frustumCulled = false;

	}

	/** Haze colour: neutral warm haze that blooms to gold looking toward the sun. */
	fogColor() {

		return Fn( () => {

			const V = positionWorld.sub( cameraPosition ).normalize();
			const mu = max( V.dot( fogParams.sunDir ), 0 );
			const forward = pow( mu, 6 ).mul( 0.55 ).add( pow( mu, 60 ).mul( 1.4 ) );
			const lowSky = smoothstep( 0.35, - 0.2, V.y ); // looking down into the smog → a little darker/warmer
			const haze: any = fogParams.hazeColor;
			const smog = mix( vec3( 0.82, 0.8, 0.78 ), vec3( 0.022, 0.04, 0.085 ).div( haze.add( 0.02 ) ).clamp( 0, 3.5 ), todU.night ); // night: blue LED city glow in the mist below
			const base = mix( haze, haze.mul( smog ), lowSky );
			return base.add( fogParams.sunHaze.mul( forward ) );

		} )();

	}

	/** Distance fog + exponential height fog thickening toward the streets. */
	fogFactor() {

		return Fn( () => {

			const d = length( positionWorld.sub( cameraPosition ) );
			const h = smoothstep( - 30, STREET_Y + 20, positionWorld.y ); // 0 at rooftops → 1 near street
			const dens = fogParams.density.add( fogParams.heightDensity.mul( h.mul( h ) ) );
			return clamp( exp( d.mul( dens ).negate() ).oneMinus(), 0, 0.985 );

		} )();

	}

	/** Bake (or re-bake) the image-based lighting from the current sky + city-glow ground. */
	bakeEnvironment( renderer: THREE.WebGPURenderer ) {

		if ( ! this.envScene ) {

			this.envScene = new THREE.Scene();
			this.envSky = new SkyMesh();
			this.envSky.scale.setScalar( 1000 );
			if ( ( this.envSky as any ).showSunDisc ) ( this.envSky as any ).showSunDisc.value = false; // keep IBL from getting a hot spot
			this.envScene.add( this.envSky );
			this.envGround = new THREE.Mesh( new THREE.PlaneGeometry( 4000, 4000 ), new THREE.MeshBasicNodeMaterial( { color: new THREE.Color( 0.16, 0.13, 0.11 ) } ) );
			this.envGround.rotation.x = - Math.PI / 2; this.envGround.position.y = - 40;
			this.envScene.add( this.envGround );
			this.pmrem = new THREE.PMREMGenerator( renderer );

		}

		for ( const k of [ 'rayleigh', 'mieCoefficient', 'mieDirectionalG', 'cloudCoverage', 'cloudDensity', 'cloudElevation' ] ) {

			if ( ( this.envSky as any )[ k ] && ( this.sky as any )[ k ] ) ( this.envSky as any )[ k ].value = ( this.sky as any )[ k ].value;

		}

		this.envSky!.sunPosition.value.copy( this.state ? this.state.sunDir : sunDirection );
		if ( this.envHdri ) {

			if ( ! this.envHdri.parent ) this.envScene!.add( this.envHdri );
			this.envSky!.visible = false;
			const s = this.state, night = s ? s.night : 0, elev = s ? s.sunElev : 30;
			const sunset = ( 1 - night ) * ( 1 - THREE.MathUtils.smoothstep( elev, 6, 22 ) );
			this.hdriU.w.value.set( Math.max( 0, 1 - night - sunset ), sunset, night );
			const sd = s ? s.sunDir : sunDirection;
			this.hdriU.off.value.x = HDRI_SUN_U.day - dirU( sd );
			this.hdriU.off.value.y = HDRI_SUN_U.sunset - dirU( sd );

		}
		if ( this.state ) ( this.envGround!.material as any ).color.copy( this.state.groundGlow );
		// Re-bake into the same render target: scene.environment stays the same texture object, so materials
		// keep their compiled shaders. A new target per bake changed every material's environment cache key,
		// and the whole city rebuilt its node shaders (~500 ms per bake on an M4).
		const first = ! this.envRT;
		this.envRT = ( this.pmrem as any ).fromScene( this.envScene, 0, 0.1, 3000, first ? {} : { renderTarget: this.envRT } );
		if ( first ) this.scene.environment = this.envRT!.texture;
		this.scene.environmentIntensity = this.state ? this.state.envIntensity : 0.8;
		this.bakedHour = this.state ? this.state.hour : 0;

	}

	/** Apply a time-of-day state to sky, lights and fog. Re-bakes the IBL when the hour has moved enough. */
	applyTod( s: TodState, renderer: THREE.WebGPURenderer | null, forceBake = false ) {

		this.state = s;
		const sky: any = this.sky;
		sky.rayleigh.value = s.rayleigh;
		sky.mieCoefficient.value = s.mie * s.turbidity / 2; // turbidity folded in (deprecated in three r188)
		sky.mieDirectionalG.value = s.mieG;
		sky.sunPosition.value.copy( s.sunDir );
		this.sun.color.copy( s.keyColor );
		this.sun.intensity = s.keyIntensity;
		this.hemi.intensity = s.hemiIntensity;
		this.hemi.color.setRGB( 0.55, 0.65, 0.85 ).lerp( new THREE.Color( 0.25, 0.3, 0.45 ), s.night );
		this.hemi.groundColor.setRGB( 0.3, 0.27, 0.24 ).lerp( new THREE.Color( 0.35, 0.2, 0.1 ), s.night );
		fogParams.density.value = s.fogDensity;
		fogParams.heightDensity.value = s.fogHeight;
		( fogParams.hazeColor.value as THREE.Color ).copy( s.haze );
		( fogParams.sunHaze.value as THREE.Color ).copy( s.sunHaze );
		( fogParams.sunDir.value as THREE.Vector3 ).copy( s.keyDir.y > 0 && s.sunElev > - 3 ? s.sunDir : s.keyDir );
		if ( this.probes ) this.probes.intensity = 0.9 * ( 1 - s.night * 0.85 );
		this.scene.environmentIntensity = s.envIntensity;
		// dh = game hours since the last bake (circular, 0–12). It was tested as `12 - dh > 0.35`, which is
		// true right after a bake, so the cycle clock (which ticks every frame) re-baked every frame.
		const dh = Math.abs( ( ( s.hour - this.bakedHour + 36 ) % 24 ) - 12 );
		if ( renderer && ( forceBake || dh > 0.35 ) ) this.bakeEnvironment( renderer );

	}

	/**
	 * Light-probe grid over the hero area: direct + one bounce, baked on the GPU at startup.
	 * Only the rooftop, walkway and sky are rendered into the probes (`keep`), and the grid is
	 * small, so the bake is a few dozen tiny cube renders rather than the whole city each time.
	 */
	bakeProbes( renderer: THREE.WebGPURenderer, quality: QualityPreset, keep: THREE.Object3D[] ) {

		const r = quality.probeRes;
		const grid = new LightProbeGrid( 44, 10, 56, 2 + r, 2, 3 + r );
		grid.position.set( 12, 3, - 14 );
		grid.intensity = 0.9;
		const hidden: THREE.Object3D[] = [];
		for ( const o of this.scene.children ) {

			if ( ! keep.includes( o ) && o !== this.sky && ! ( o as any ).isLight && o.visible ) { o.visible = false; hidden.push( o ); }

		}

		try {

			grid.bake( renderer, this.scene, { cubemapSize: 8, near: 0.1, far: 120, bounces: 1 } );
			this.scene.add( grid );
			this.probes = grid;

		} catch ( e ) {

			console.warn( 'Light probe bake skipped:', e );

		} finally {

			hidden.forEach( ( o ) => { o.visible = true; } );

		}

	}

	update( focus: THREE.Vector3 ) {

		// keep the shadow frustum centred on the action; CSM updates its own cascades from the camera
		const dir = this.state ? this.state.keyDir : sunDirection;
		this.sun.position.copy( focus ).addScaledVector( dir, 500 );
		this.stars.position.copy( this.camera.position );
		this.dome.position.copy( this.camera.position );
		this.sun.target.position.copy( focus );
		this.sun.target.updateMatrixWorld();

	}

}

export { SUN_ELEVATION_DEG, color, float };
