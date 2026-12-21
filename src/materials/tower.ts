/**
 * Skyscraper facade material (instanced boxes / octagons / cylinders, or single meshes).
 *
 * - Window grid from facade coordinates: planar (world X/Z) for boxes, angular for round shapes,
 *   so any instance scale works without UVs.
 * - Facade styles per building: glass curtain wall, concrete with ribbon windows, and a
 *   shop-front podium style (lit storefronts + a signage band at street level).
 * - Recessed glass: the mullion/spandrel mask drives a procedural bump so frames catch the sun.
 * - Interior mapping lite: each window cell gets a parallax "room"; a few are lit warm/cool.
 * - Photo-scanned surfaces (Poly Haven, CC0) in facade coordinates: precast concrete on concrete towers,
 *   dark tiled cladding between the glass, granite shop floors, brick flats above, roller shutters on
 *   closed shops. Albedo luminance doubles as the bump height, so no extra normal-map fetches.
 * - Sci-fi hull plating (from the lab building model) clads some towers, seams read through the bump.
 * - Glass panes are each tilted a fraction of a degree, so reflections break up pane by pane as on a
 *   real curtain wall instead of one perfect mirror.
 *
 * Instanced attributes (all optional when `instanced` is false):
 *   aSeed (0..1), aShape (0 = planar box, 1 = radial), aRadius (metres), aStyle (0 tower, 1 podium)
 */
import * as THREE from 'three/webgpu';
import {
	float, vec2, vec3, color, positionWorld, positionLocal, normalWorld, cameraPosition, attribute, time,
	mix, smoothstep, step, fract, floor, abs, max, select, hash, atan, uniform, sin, fwidth, texture, normalize, dot, exp, vec4
} from 'three/tsl';
import { fbm, bumpNormal, worldToViewNormal } from './common';
import { todU } from '../world/tod';
import { TEX, samplePlanar } from './textures';

export interface TowerMatOptions {
	instanced?: boolean;
	cylindrical?: boolean; // non-instanced round building
	radius?: number;
	seed?: number;
	style?: number;
	glassTint?: THREE.Color;
}

/**
 * TSL `hash()` converts its input to an unsigned integer: negative inputs all become 0 and fractions are
 * dropped. Facade cells below the rooftop deck have negative floor indices (the street is at y = -170),
 * so every window there hashed to the same value and lit up — whole towers read as flat beige grids.
 * Scale (keeps fractional seeds distinct) and offset (keeps it positive) before hashing.
 */
const uhash = ( x: any ) => hash( x.mul( 64 ).add( 1048576 ) );

export function towerMaterial( opts: TowerMatOptions = {} ) {

	const m = new THREE.MeshStandardNodeMaterial();
	const inst = !! opts.instanced;
	const seed: any = inst ? attribute( 'aSeed', 'float' ) : uniform( opts.seed ?? 0.37 );
	const shape: any = inst ? attribute( 'aShape', 'float' ) : uniform( opts.cylindrical ? 1 : 0 );
	const radius: any = inst ? attribute( 'aRadius', 'float' ) : uniform( opts.radius ?? 20 );
	const style: any = inst ? attribute( 'aStyle', 'float' ) : uniform( opts.style ?? 0 );
	const n = normalWorld;
	const pw = positionWorld;
	const radial = step( 0.5, shape );
	const podium = step( 0.5, style );

	// facade coordinates (metres along the wall, metres up)
	const uPlanar = select( abs( n.x ).greaterThan( 0.5 ), pw.z, pw.x );
	const uRadial = atan( positionLocal.z, positionLocal.x ).mul( radius );
	const u: any = mix( uPlanar, uRadial, radial );
	const v: any = pw.y;

	const styleR = uhash( seed.mul( 91.7 ) );
	const isGlass = step( styleR, 0.8 ).mul( podium.oneMinus() );
	const bayW = mix( 2.2, 3.2, uhash( seed.mul( 13.1 ) ) );
	const floorH = mix( mix( 3.4, 4.2, uhash( seed.mul( 5.3 ) ) ), 5.5, podium );
	const cellUV = vec2( u.div( bayW ), v.div( floorH ) );
	const id = floor( cellUV );
	const c = fract( cellUV );

	// window aperture inside each cell
	const mullX = mix( mix( 0.06, 0.16, isGlass.oneMinus() ), 0.04, podium );
	const sillLo = mix( mix( 0.28, 0.06, isGlass ), 0.08, podium );
	const sillHi = mix( mix( 0.78, 0.94, isGlass ), 0.72, podium );
	// analytic anti-aliasing: edge width follows the pixel footprint (fwidth), and once a window cell
	// shrinks below ~2 px the pattern fades to its average coverage, so distant facades don't
	// shimmer or moiré (what a texture's mipmaps would do for a procedural pattern)
	const fw = fwidth( cellUV );
	const ex = max( fw.x, 0.012 ).mul( 0.5 ), ey = max( fw.y, 0.015 ).mul( 0.5 );
	const winX = smoothstep( mullX.sub( ex ), mullX.add( ex ), c.x ).mul( smoothstep( mullX.oneMinus().add( ex ), mullX.oneMinus().sub( ex ), c.x ) );
	const winY = smoothstep( sillLo.sub( ey ), sillLo.add( ey ), c.y ).mul( smoothstep( sillHi.add( ey ), sillHi.sub( ey ), c.y ) );
	const aaFade = smoothstep( 0.28, 0.65, max( fw.x, fw.y ) );
	const win = mix( winX.mul( winY ), mullX.mul( - 2 ).add( 1 ).mul( sillHi.sub( sillLo ) ), aaFade );
	const roof = step( 0.6, n.y );
	const glass = win.mul( roof.oneMinus() );

	// building-level variation
	const tintR = uhash( seed.mul( 33.3 ) );
	const glassTint = opts.glassTint ? color( opts.glassTint ) : mix( mix( color( 0.035, 0.05, 0.065 ), color( 0.05, 0.055, 0.06 ), step( 0.55, tintR ) ), color( 0.06, 0.05, 0.04 ), step( 0.88, tintR ) );
	const frameBase = mix( mix( color( 0.2, 0.2, 0.2 ), color( 0.1, 0.105, 0.11 ), isGlass ), color( 0.14, 0.14, 0.15 ), podium );
	const frameCol = frameBase.mul( mix( 0.75, 1.1, uhash( seed.mul( 7.7 ) ) ) );
	const grime = fbm( pw.mul( vec3( 0.05, 0.02, 0.05 ) ), 3 );
	const streaks = fbm( vec3( u.mul( 0.6 ), v.mul( 0.015 ), seed.mul( 10 ) ), 3 );
	const smog = smoothstep( - 175, - 60, pw.y );

	const panelVar = uhash( id.x.add( id.y.mul( 57 ) ).add( seed.mul( 311 ) ) );

	// --- interior parallax ---
	const tPlanar = select( abs( n.x ).greaterThan( 0.5 ), vec3( 0, 0, 1 ), vec3( 1, 0, 0 ) );
	const tRadial = vec3( positionLocal.z.negate(), 0, positionLocal.x ).normalize();
	const tangent: any = mix( tPlanar, tRadial, radial );
	const V = cameraPosition.sub( pw ).normalize();
	const vt = vec3( V.dot( tangent ), V.y, max( abs( V.dot( n ) ), 0.15 ) );
	const inUV = c.sub( vec2( vt.x, vt.y ).div( vt.z ).mul( 0.32 ) );
	const backWall = step( 0.0, inUV.x ).mul( step( inUV.x, 1.0 ) ).mul( step( 0.0, inUV.y ) ).mul( step( inUV.y, 1.0 ) );
	const room = mix( 0.35, 1.0, backWall ).mul( mix( 0.5, 1.0, smoothstep( 0.0, 0.25, inUV.y ) ) ).add( smoothstep( 0.75, 1.0, c.y ).mul( 0.6 ) );

	const litR = uhash( id.x.mul( 1.31 ).add( id.y.mul( 7.17 ) ).add( seed.mul( 97.0 ) ) );
	const winOn = todU.lamps.mul( todU.lamps ); // offices light up after the street lamps
	// towers: a late-evening share of offices still lit; podiums: shop floor bright, flats above mostly dark
	const towerLit = mix( mix( 0.008, 0.035, uhash( seed.mul( 3.1 ) ) ), mix( 0.07, 0.24, uhash( seed.mul( 5.3 ) ) ), winOn );
	const shopFloor = step( pw.y, - 164 );
	const podLit = mix( mix( 0.85, 0.2, winOn ), 0.92, shopFloor );
	const litFrac = mix( towerLit, podLit, podium );
	// small on screen: switch whole groups of 6 bays on/off instead of painting every window at the average
	// (the average made a 15%-lit tower read as evenly glowing beige bands from the street); very far: average
	// (grouped along the floor, so a facade seen edge-on — bays squeezed, floors still tall — keeps lit floors)
	const coarseLit = step( uhash( floor( id.x.div( 16 ) ).mul( 3.7 ).add( id.y.mul( 7.17 ) ).add( seed.mul( 97.0 ) ) ), litFrac );
	const farFade = smoothstep( 0.9, 2.5, fw.y ); // only when floors themselves shrink below ~1 px
	const lit = mix( step( litR, litFrac ), mix( coarseLit, litFrac, farFade ).mul( 0.6 ), aaFade );
	// colour temperature per office: warm tungsten, neutral LED, the odd cool-blue screen-lit room
	const tempR = uhash( litR.mul( 17 ) );
	const roomCol = mix( mix( color( 1.0, 0.6, 0.28 ), color( 1.0, 0.84, 0.62 ), step( 0.55, tempR ) ), color( 0.55, 0.78, 1.0 ), step( 0.86, tempR ) );
	// some rooms have half-closed blinds (slats), close up only
	const blinds = mix( float( 1 ), step( 0.45, fract( c.y.mul( 16 ) ) ).mul( 0.6 ).add( 0.25 ), step( 0.62, uhash( litR.mul( 23 ) ) ).mul( aaFade.oneMinus() ) );

	// podium: a glowing signage band above the shop-fronts, hue per building
	const bandY = fract( v.div( floorH ) );
	const band = podium.mul( smoothstep( 0.78, 0.8, bandY ) ).mul( smoothstep( 0.95, 0.93, bandY ) ).mul( step( pw.y, - 150 ) );
	const hue = uhash( seed.mul( 51 ) );
	const signCol = mix( mix( color( 0.2, 0.9, 1.0 ), color( 1.0, 0.25, 0.7 ), step( 0.4, hue ) ), color( 1.0, 0.6, 0.15 ), step( 0.75, hue ) );
	const flicker = sin( time.mul( 3 ).add( seed.mul( 40 ) ) ).mul( 0.15 ).add( 0.85 );

	// --- outputs ---
	const roofCol = TEX.roof ? samplePlanar( TEX.roof, pw.xz, 4 ).col.mul( 0.55 ).mul( mix( 0.7, 1.1, grime ) ) : color( 0.16, 0.16, 0.16 ).mul( mix( 0.6, 1.1, grime ) );
	const weather = mix( 0.7, 1.05, grime ).mul( mix( 0.8, 1.0, smoothstep( 0.3, 0.6, streaks ) ) );
	let frame: any = frameCol.mul( weather );
	let frameRough: any = mix( float( 0.75 ), float( 0.4 ), isGlass );
	let texH: any = float( 0 );
	let shut: any = float( 0 ), shutCol: any = color( 0, 0, 0 );
	let plated: any = float( 0 );
	if ( TEX.precast && TEX.cladding && TEX.granite && TEX.brick ) {

		const fuv = vec2( u, v );
		const P = texture( TEX.precast.col, fuv.div( 3.6 ) ), C = texture( TEX.cladding.col, fuv.div( 3.0 ) );
		const G = texture( TEX.granite.col, fuv.div( 2.4 ) ), B = texture( TEX.brick.col, fuv.div( 2.2 ) );
		const brickUp = step( - 164, pw.y ).mul( step( 0.45, uhash( seed.mul( 71 ) ) ) ); // flats above the shops: brick or stone
		const pod = mix( G.mul( 0.55 ), B.mul( 0.8 ), brickUp );
		// sci-fi hull plating (from the lab building model): white panels with recessed seams on half the
		// concrete towers, and between the glass on about a third of the curtain-wall towers
		let tower: any = mix( P.mul( 0.62 ), C.mul( 1.15 ), isGlass );
		if ( TEX.panel ) {

			const H = texture( TEX.panel.col, fuv.div( 6.5 ) );
			plated = mix( step( 0.5, uhash( seed.mul( 83 ) ) ), step( 0.66, uhash( seed.mul( 89 ) ) ), isGlass ).mul( podium.oneMinus() );
			// clean white plating like the model (a little warmer / cooler per building), seams kept dark
			const white = mix( color( 0.86, 0.87, 0.88 ), color( 0.92, 0.9, 0.86 ), uhash( seed.mul( 97 ) ) );
			tower = mix( tower, vec4( H.rgb.mul( white ).mul( 1.05 ), H.a ), plated );

		}
		const T = mix( tower, pod, podium );
		// plating stays clean like the model's hull (much less grime than concrete)
		frame = T.rgb.mul( mix( 0.8, 1.15, uhash( seed.mul( 7.7 ) ) ) ).mul( mix( weather, mix( 0.9, 1.0, grime ), plated ) );
		frameRough = mix( T.a, T.a.mul( 0.8 ), isGlass );
		// plating: its seams are thin dark lines in the albedo, so give them ~3× the relief to read as grooves
		texH = dot( T.rgb, vec3( 0.33 ) ).mul( mix( 0.5, 1.6, plated ) );
		if ( TEX.shutter ) {

			// shops that are shut for the night: roller shutter instead of a dark window (close up only)
			shut = podium.mul( shopFloor ).mul( step( litFrac, litR ) ).mul( aaFade.oneMinus() ).mul( roof.oneMinus() );
			shutCol = texture( TEX.shutter.col, fuv.div( 1.8 ) ).rgb.mul( 0.5 );

		}

	}

	const glassOpen = glass.mul( shut.oneMinus() );
	const facade = mix( mix( frame, glassTint.mul( mix( 0.85, 1.15, panelVar ) ), glassOpen ), shutCol, glass.mul( shut ) );
	m.colorNode = mix( facade, roofCol, roof ).mul( mix( mix( 0.45, 1.0, smog ), mix( 0.8, 1.0, smog ), plated.mul( roof.oneMinus() ) ) );
	m.metalnessNode = mix( mix( float( 0.15 ), float( 0.95 ), glassOpen ), float( 0.5 ), glass.mul( shut ) );
	// specular anti-aliasing: mirror glass gets slightly rougher with distance (and where the pixel
	// footprint is large), so sun glints don't sparkle along edges as the camera moves
	const specAA = smoothstep( 120, 900, cameraPosition.sub( pw ).length() ).mul( 0.1 ).add( aaFade.mul( 0.06 ) );
	m.roughnessNode = mix( mix( frameRough, mix( 0.035, 0.07, panelVar ), glassOpen ), float( 0.45 ), glass.mul( shut ) ).add( specAA );
	const roomDim = mix( 0.25, 1.0, uhash( litR.mul( 41.0 ) ) ); // every office is lit differently
	m.emissiveNode = roomCol.mul( room ).mul( roomDim ).mul( blinds ).mul( lit.mul( mix( 0.45, 0.6, podium ) ).mul( mix( 1.0, 1.1, winOn ) ).add( 0.004 ) ).mul( glassOpen ).mul( mix( 0.5, 1.0, smog ) )
		.add( signCol.mul( band ).mul( mix( 2.5, 7, todU.lamps ) ).mul( flicker ) )
		// light thrown up the walls by street lamps, shop windows and neon (fades over ~15 m): at night the
		// scanned stone / brick / concrete of the lower floors reads instead of a black silhouette
		.add( frame.mul( mix( color( 1.0, 0.72, 0.45 ), signCol, 0.45 ) ).mul( exp( pw.y.add( 170 ).div( - 15 ) ) ).mul( todU.lamps ).mul( 1.1 ).mul( glassOpen.oneMinus() ).mul( roof.oneMinus() ) );
	// recessed glass: frames stand proud of the panes
	// (faded with distance so window edges don't sparkle far away)
	const near = smoothstep( 260, 60, cameraPosition.sub( pw ).length() );
	const bumped = bumpNormal( glassOpen.oneMinus().mul( roof.oneMinus() ).mul( 0.8 ).mul( near ).add( grime.mul( 0.1 ) ).add( texH.mul( near ) ), 0.45 );
	// each pane tilted a little (±0.6°): reflections step from pane to pane like real float glass
	const tilt = vec2( uhash( id.x.mul( 3.1 ).add( id.y.mul( 11.3 ) ).add( seed.mul( 17 ) ) ), uhash( id.x.mul( 5.7 ).add( id.y.mul( 2.9 ) ).add( seed.mul( 23 ) ) ) ).sub( 0.5 ).mul( 0.021 ).mul( aaFade.oneMinus() );
	const paneN = worldToViewNormal( normalize( n.add( tangent.mul( tilt.x ) ).add( vec3( 0, tilt.y, 0 ) ) ) );
	m.normalNode = mix( bumped, paneN, glassOpen.mul( roof.oneMinus() ) );
	return m;

}
