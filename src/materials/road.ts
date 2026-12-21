/**
 * Street-level ground for the whole grid city in ONE draw call.
 * Because the road grid is regular, every marking is computed from world position:
 * asphalt with wear + wet patches, double yellow centre lines, dashed lane lines, stop lines,
 * zebra crossings at every intersection, raised sidewalks (via bump) and paved block interiors.
 */
import * as THREE from 'three/webgpu';
import { float, vec3, vec4, color, positionWorld, mix, smoothstep, step, fract, abs, min, max, uniform, exp, cameraViewMatrix, normalize, fwidth } from 'three/tsl';
import { TEX, samplePlanar } from './textures';
import { todU } from '../world/tod';
import { fbm, noise01, bumpNormal } from './common';
import { GRID } from '../world/layout';
import { ROAD_X, ROAD_Z } from '../world/streets';

export function roadMaterial() {

	const m = new THREE.MeshStandardNodeMaterial();
	const P = uniform( GRID.pitch );
	const O = uniform( GRID.offset );
	const p = positionWorld.xz;
	// distance (m) to nearest road centre-line along each axis
	const rx = abs( fract( p.x.sub( O ).div( P ).add( 0.5 ) ).sub( 0.5 ) ).mul( P );
	const rz = abs( fract( p.y.sub( O ).div( P ).add( 0.5 ) ).sub( 0.5 ) ).mul( P );
	const half = float( GRID.roadHalf );
	const walk = float( GRID.sidewalk );
	// pixel-footprint anti-aliasing (the procedural equivalent of mipmaps): every edge is as soft as
	// one pixel, thin lines fade to their average coverage, so markings don't crawl as you move
	const aa = ( x: any ) => fwidth( x ).mul( 0.75 ).max( 1e-4 );
	const below = ( x: any, edge: any ) => float( 1 ).sub( smoothstep( edge.sub( aa( x ) ), edge.add( aa( x ) ), x ) ); // x < edge
	const line = ( d: any, hw: number ) => { const w = aa( d ); return float( 1 ).sub( smoothstep( float( hw ).sub( w ), float( hw ).add( w ), d ) ).mul( min( float( 1 ), float( hw ).div( w ) ) ); };
	const stripes = ( v: any ) => { const w = fwidth( v ); return mix( below( fract( v ), float( 0.5 ) ), float( 0.5 ), smoothstep( 0.25, 0.6, w ) ); }; // 50 % duty

	const onX = below( rx, half ); // inside a north-south road
	const onZ = below( rz, half ); // inside an east-west road
	const road = max( onX, onZ );
	const asphaltX = below( rx, half.sub( walk ) );
	const asphaltZ = below( rz, half.sub( walk ) );
	const asphalt = max( asphaltX, asphaltZ );
	const intersection = asphaltX.mul( asphaltZ );
	const sidewalk = road.mul( asphalt.oneMinus() );

	// lane markings (suppressed inside intersections)
	const yellowX = line( abs( rx.sub( 0.25 ) ), 0.27 ).mul( onX );
	const yellowZ = line( abs( rz.sub( 0.25 ) ), 0.27 ).mul( onZ );
	const dashX = line( abs( rx.sub( 4.2 ) ), 0.11 ).mul( stripes( p.y.div( 9 ) ) ).mul( asphaltX );
	const dashZ = line( abs( rz.sub( 4.2 ) ), 0.11 ).mul( stripes( p.x.div( 9 ) ) ).mul( asphaltZ );
	const lanes = max( dashX.mul( asphaltZ.oneMinus() ), dashZ.mul( asphaltX.oneMinus() ) );
	const yellow = max( yellowX.mul( asphaltZ.oneMinus() ), yellowZ.mul( asphaltX.oneMinus() ) );
	// zebra crossings just outside each intersection
	const hw = half.sub( walk );
	const zebraBandX = below( hw, rz ).mul( below( rz, hw.add( 4 ) ) ).mul( asphaltX );
	const zebraBandZ = below( hw, rx ).mul( below( rx, hw.add( 4 ) ) ).mul( asphaltZ );
	const zebra = max( zebraBandX.mul( stripes( p.x.div( 1.2 ) ) ), zebraBandZ.mul( stripes( p.y.div( 1.2 ) ) ) );
	const paint = max( max( lanes, zebra ), 0 ).mul( intersection.oneMinus() );

	const n1 = fbm( vec3( p.x, 0, p.y ).mul( 0.08 ), 4 );
	const grain = noise01( vec3( p.x, 5, p.y ).mul( 2.5 ) );
	// puddles spread after dark (the night look is a wet city): the threshold drops with todU.night
	// (patches, not whole streets: at the old thresholds most of the night asphalt turned into a mirror)
	const wet = smoothstep( mix( 0.67, 0.6, todU.night ), mix( 0.75, 0.7, todU.night ), fbm( vec3( p.x, 9, p.y ).mul( 0.03 ), 3 ) ).mul( asphalt );
	const wear = smoothstep( 0.4, 0.75, n1 );
	// tyre tracks: two darker, smoother bands in every lane
	const laneOf = ( r: any ) => abs( fract( r.div( 4.0 ) ).sub( 0.5 ) );
	const tracks = max( smoothstep( 0.22, 0.12, laneOf( rx.add( 1.1 ) ) ).mul( asphaltX ), smoothstep( 0.22, 0.12, laneOf( rz.add( 1.1 ) ) ).mul( asphaltZ ) ).mul( intersection.oneMinus() );

	// --- surfaces: photo-scanned sets if loaded, procedural otherwise ---
	let asphaltCol: any, walkCol: any, plazaCol: any, rAsphalt: any, rWalk: any, nAsphalt: any = null, nWalk: any = null;
	if ( TEX.asphalt && TEX.sidewalk && TEX.plaza ) {

		const A = samplePlanar( TEX.asphalt, p, 3.2 );
		const W = samplePlanar( TEX.sidewalk, p, 2.4 );
		const Z = samplePlanar( TEX.plaza, p, 3.0 );
		asphaltCol = A.col.mul( 0.62 ).mul( mix( 0.9, 1.15, wear ) ).mul( mix( 1.0, 0.8, tracks ) );
		walkCol = W.col.mul( 0.85 );
		plazaCol = Z.col.mul( 0.8 ).mul( mix( 0.85, 1.05, n1 ) );
		rAsphalt = A.rough.mul( mix( 1.0, 0.82, tracks ) );
		rWalk = mix( Z.rough, W.rough, sidewalk );
		nAsphalt = A.nrm; nWalk = mix( Z.nrm, W.nrm, sidewalk );

	} else {

		asphaltCol = color( 0.055, 0.055, 0.06 ).mul( mix( 0.8, 1.25, grain ) ).mul( mix( 1.0, 1.4, wear ) );
		walkCol = color( 0.28, 0.27, 0.26 ).mul( mix( 0.8, 1.1, grain ) );
		const plazaTiles = step( 0.04, fract( p.x.div( 2 ) ) ).mul( step( 0.04, fract( p.y.div( 2 ) ) ) );
		plazaCol = color( 0.22, 0.21, 0.2 ).mul( mix( 0.75, 1.0, plazaTiles ) ).mul( mix( 0.85, 1.1, n1 ) );
		rAsphalt = float( 0.85 ); rWalk = float( 0.85 );

	}

	let col: any = mix( plazaCol, walkCol, sidewalk );
	col = mix( col, asphaltCol, asphalt );
	const paintWear = smoothstep( 0.35, 0.7, noise01( vec3( p.x, 2, p.y ).mul( 0.9 ) ) ).mul( 0.6 ).add( wear.mul( 0.3 ) );
	col = mix( col, color( 0.72, 0.72, 0.7 ), paint.mul( paintWear.oneMinus() ) );
	col = mix( col, color( 0.62, 0.42, 0.06 ), yellow.mul( intersection.oneMinus() ).mul( paintWear.mul( 0.7 ).oneMinus() ) );
	m.colorNode = col.mul( mix( 1.0, 0.6, wet ) );
	const rBase = mix( rWalk, rAsphalt, asphalt );
	m.roughnessNode = mix( mix( rBase, float( 0.6 ), paint ), float( 0.16 ), wet ); // wet asphalt is glossy, not a mirror
	m.metalnessNode = float( 0 );

	// --- street-lamp pools (lamps on both sides, every 34 m, heads overhanging the road by 8.1 m) ---
	const X0 = float( ROAD_X[ 0 ] ), Z0 = float( ROAD_Z[ 0 ] );
	const sx = fract( p.x.sub( O ).div( P ).add( 0.5 ) ).sub( 0.5 ).mul( P ); // signed offset from N-S road centre
	const sz = fract( p.y.sub( O ).div( P ).add( 0.5 ) ).sub( 0.5 ).mul( P );
	const per = ( v: any, o: number ) => fract( v.sub( o ).div( 34 ).add( 0.5 ) ).sub( 0.5 ).mul( 34 );
	const pool = ( dx: any, dz: any ) => exp( dx.mul( dx ).add( dz.mul( dz ) ).div( - 30 ) ).add( exp( dx.mul( dx ).add( dz.mul( dz ) ).div( - 140 ) ).mul( 0.1 ) );
	const nsA = pool( sx.add( 8.1 ), per( p.y.sub( Z0 ), 0 ) ), nsB = pool( sx.sub( 8.1 ), per( p.y.sub( Z0 ), 17 ) );
	const ewA = pool( sz.add( 8.1 ), per( p.x.sub( X0 ), 0 ) ), ewB = pool( sz.sub( 8.1 ), per( p.x.sub( X0 ), 17 ) );
	const nearX = step( abs( sx ), half.add( 2 ) ), nearZ = step( abs( sz ), half.add( 2 ) );
	const lampLight = max( nsA.add( nsB ).mul( nearX ).mul( smoothstep( 12, 18, abs( sz ) ) ), ewA.add( ewB ).mul( nearZ ).mul( smoothstep( 12, 18, abs( sx ) ) ) ).clamp( 0, 1.4 );
	const lampCol = vec3( 1.0, 0.78, 0.52 );
	// diffuse pool on the albedo + a broad specular streak on wet asphalt
	m.emissiveNode = lampCol.mul( lampLight ).mul( todU.lamps ).mul( col.mul( 3.2 ).add( wet.mul( 0.18 ) ) );

	// --- normals: scanned detail + kerb edge ---
	const kerb = smoothstep( 0.0, 0.15, min( abs( rx.sub( half.sub( walk ) ) ), abs( rz.sub( half.sub( walk ) ) ) ) );
	if ( nAsphalt ) {

		const tn = mix( nWalk, nAsphalt, asphalt ).mul( 2 ).sub( 1 );
		const flat = mix( tn, vec3( 0, 0, 1 ), max( wet.mul( 0.85 ), paint.mul( 0.5 ) ) ); // puddles + paint are smoother
		const worldN = normalize( vec3( flat.x, flat.z, flat.y ) );
		m.normalNode = normalize( cameraViewMatrix.mul( vec4( worldN, 0 ) ).xyz );

	} else {

		m.normalNode = bumpNormal( sidewalk.mul( 0.6 ).add( grain.mul( 0.1 ) ).add( kerb.mul( 0.2 ) ), 0.8 );

	}

	return m;

}

/** Calm, mirror-like water for the reflecting pool along the Central Axis. */
export function waterMaterial() {

	const m = new THREE.MeshStandardNodeMaterial();
	const p = positionWorld;
	m.colorNode = color( 0.01, 0.018, 0.022 );
	m.roughnessNode = float( 0.02 ).add( noise01( vec3( p.x.mul( 0.3 ), 0, p.z.mul( 0.3 ) ) ).mul( 0.04 ) );
	m.metalnessNode = float( 0.1 );
	m.normalNode = bumpNormal( noise01( vec3( p.x.mul( 1.5 ), 0, p.z.mul( 1.5 ) ) ), 0.15 );
	return m;

}
