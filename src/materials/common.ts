/**
 * Shared TSL helpers: noise, procedural bump mapping and a few generic PBR materials
 * (concrete, painted/raw steel, dark rubber, emissive strips).
 *
 * Everything is procedural so the project needs no texture downloads; detail comes from
 * 3D noise evaluated in world space (equivalent to triplanar projection, without seams).
 */
import * as THREE from 'three/webgpu';
import { todU } from '../world/tod';
import { TEX, sampleTriplanar } from './textures';
import { isPhone } from '../core/settings';
import {
	Fn, float, vec2, vec3, color, positionWorld, positionView, normalView, faceDirection,
	dFdx, dFdy, mx_fractal_noise_float, mx_noise_float, mix, smoothstep, uniform, abs, normalWorld, cameraViewMatrix, vec4, normalize
} from 'three/tsl';

/** World-space normal → view-space normalNode. */
export const worldToViewNormal = ( n: any ) => normalize( cameraViewMatrix.mul( vec4( n, 0 ) ).xyz );

/** Fractal noise remapped to ~[0,1]. */
export const fbm = ( p: any, octaves = 4 ) => mx_fractal_noise_float( p, isPhone ? Math.min( octaves, 2 ) : octaves, 2.0, 0.5, 1.0 ).mul( 0.5 ).add( 0.5 );
export const noise01 = ( p: any ) => mx_noise_float( p ).mul( 0.5 ).add( 0.5 );

/**
 * Bump mapping from an arbitrary procedural height node (screen-space derivatives).
 * Returns a perturbed view-space normal for `material.normalNode`.
 * `h` should be roughly 0..1; `scale` controls strength.
 */
export const bumpNormal = ( h: any, scale: any = 1 ) => Fn( () => {

	const dHx = dFdx( h ).mul( scale );
	const dHy = dFdy( h ).mul( scale );
	const sx = dFdx( positionView ).normalize();
	const sy = dFdy( positionView ).normalize();
	const n = normalView;
	const r1 = sy.cross( n );
	const r2 = n.cross( sx );
	const det = sx.dot( r1 ).mul( faceDirection );
	const grad = det.sign().mul( dHx.mul( r1 ).add( dHy.mul( r2 ) ) );
	return det.abs().mul( n ).sub( grad ).normalize();

} )();

/** Weathered concrete: large-scale stains + fine grain + vertical rain streaks. */
export function concreteMaterial( tint = new THREE.Color( 0.42, 0.40, 0.37 ), opts: { rough?: number } = {} ) {

	const m = new THREE.MeshStandardNodeMaterial();
	const p = positionWorld;
	const stains = fbm( p.mul( 0.08 ), 4 );
	const grain = noise01( p.mul( 3.0 ) );
	const streaks = noise01( vec3( p.x.mul( 1.7 ), p.y.mul( 0.06 ), p.z.mul( 1.7 ) ) );
	if ( TEX.wall ) {

		// photo-scanned concrete, triplanar in world space, tinted toward the requested colour
		const T = sampleTriplanar( TEX.wall, p, normalWorld, 2.6 );
		const tintN = color( tint ).div( float( ( tint.r + tint.g + tint.b ) / 3 ).max( 0.05 ) );
		m.colorNode = T.col.mul( tintN ).mul( ( tint.r + tint.g + tint.b ) / 3 / 0.45 ).mul( mix( 0.7, 1.1, stains ) ).mul( mix( 0.8, 1.0, smoothstep( 0.35, 0.7, streaks ) ) );
		m.roughnessNode = T.rough.mul( opts.rough ? opts.rough / 0.86 : 1 ).clamp( 0.3, 1 );
		m.metalnessNode = float( 0 );
		m.normalNode = worldToViewNormal( T.nrmWorld );
		return m;

	}

	const base = color( tint ).mul( mix( 0.55, 1.15, stains ) ).mul( mix( 0.9, 1.05, grain ) ).mul( mix( 0.75, 1.0, smoothstep( 0.35, 0.7, streaks ) ) );
	m.colorNode = base;
	m.roughnessNode = float( opts.rough ?? 0.86 ).sub( stains.mul( 0.12 ) );
	m.metalnessNode = float( 0 );
	m.normalNode = bumpNormal( grain.mul( 0.6 ).add( stains.mul( 0.4 ) ), 0.35 );
	return m;

}

/** Steel: painted or raw, with rust creeping in from cavities (noise driven). */
export function steelMaterial( paint = new THREE.Color( 0.18, 0.19, 0.2 ), opts: { rust?: number, rough?: number, metal?: number } = {} ) {

	const m = new THREE.MeshStandardNodeMaterial();
	const p = positionWorld;
	const rustAmt = uniform( opts.rust ?? 0.45 );
	const n1 = fbm( p.mul( 0.9 ), 5 );
	const rust = smoothstep( float( 1 ).sub( rustAmt ), float( 1.15 ).sub( rustAmt ), n1 );
	const rustCol = mix( color( 0.34, 0.15, 0.06 ), color( 0.16, 0.08, 0.04 ), noise01( p.mul( 7 ) ) );
	if ( TEX.metal && TEX.rust ) {

		// scanned painted plate + scanned rust, mixed by a world-space rust mask
		const M = sampleTriplanar( TEX.metal, p, normalWorld, 1.6 );
		const R = sampleTriplanar( TEX.rust, p, normalWorld, 1.2 );
		const lum = ( paint.r + paint.g + paint.b ) / 3;
		const paintCol = M.col.mul( color( paint ).div( 0.32 ) ).mul( mix( 0.85, 1.1, noise01( p.mul( 0.7 ) ) ) );
		m.colorNode = mix( paintCol, R.col, rust );
		m.roughnessNode = mix( M.rough.mul( ( opts.rough ?? 0.45 ) / 0.45 ), R.rough, rust ).clamp( 0.12, 1 );
		m.metalnessNode = mix( float( opts.metal ?? ( lum < 0.25 ? 0.8 : 0.6 ) ), float( 0.15 ), rust );
		m.normalNode = worldToViewNormal( normalize( mix( M.nrmWorld, R.nrmWorld, rust ) ) );
		return m;

	}

	m.colorNode = mix( color( paint ), rustCol, rust );
	m.roughnessNode = mix( float( opts.rough ?? 0.45 ), float( 0.9 ), rust );
	m.metalnessNode = mix( float( opts.metal ?? 0.85 ), float( 0.2 ), rust );
	m.normalNode = bumpNormal( rust.mul( 0.5 ).add( noise01( p.mul( 25 ) ).mul( 0.15 ) ), 0.5 );
	return m;

}

/**
 * Any photo-scanned set (see textures.ts) as a world-space triplanar PBR material: albedo × `level`,
 * scanned roughness × `rough`, scanned normals. Falls back to the procedural concrete when the pack is missing.
 */
export function scanMaterial( set: string, opts: { tile?: number, level?: number, tint?: THREE.Color, rough?: number, metal?: number } = {} ) {

	const T = TEX[ set ];
	if ( ! T ) return concreteMaterial( opts.tint ?? new THREE.Color( 0.3, 0.3, 0.3 ) );
	const m = new THREE.MeshStandardNodeMaterial();
	const p = positionWorld;
	const S = sampleTriplanar( T, p, normalWorld, opts.tile ?? 2.5 );
	const tint: any = opts.tint ? color( opts.tint ) : vec3( 1 );
	m.colorNode = S.col.mul( opts.level ?? 1 ).mul( tint ).mul( mix( 0.8, 1.05, fbm( p.mul( 0.06 ), 3 ) ) );
	m.roughnessNode = S.rough.mul( opts.rough ?? 1 ).clamp( 0.05, 1 );
	m.metalnessNode = float( opts.metal ?? 0 );
	m.normalNode = worldToViewNormal( S.nrmWorld );
	return m;

}

/** Self-lit strip / lamp material that feeds bloom. */
export function emissiveMaterial( c: THREE.ColorRepresentation, intensity = 4, dayLevel = 1 ) {

	const m = new THREE.MeshStandardNodeMaterial( { color: 0x050505, roughness: 0.4, metalness: 0 } );
	// dayLevel < 1: the light is (partly) switched off in daylight and comes on at dusk
	m.emissiveNode = color( new THREE.Color( c ) ).mul( intensity ).mul( mix( float( dayLevel ), float( 1 ), todU.lamps ) );
	return m;

}

/** Dark rubber / plastic for cables, hoses, drone bodies. */
export function darkMaterial( c = 0x0b0c0d, rough = 0.6, metal = 0.1 ) {

	return new THREE.MeshStandardNodeMaterial( { color: c, roughness: rough, metalness: metal } );

}

export { vec2, abs };
