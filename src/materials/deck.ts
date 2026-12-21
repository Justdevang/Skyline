/**
 * Wet, rusted steel rooftop deck + open diamond-grate panels + worn yellow edge paint.
 *
 * Deck: plate seams + rivets in the bump channel, rust from fbm, a low-frequency puddle mask
 * that drops roughness to ~0.04, darkens albedo and adds an animated ripple normal — puddles
 * are what make SSR show the sun, towers and the player.
 */
import * as THREE from 'three/webgpu';
import {
	float, vec2, vec3, color, positionWorld, mix, smoothstep, fract, abs, min, max, time, length, step, sin
} from 'three/tsl';
import { fbm, noise01, bumpNormal, worldToViewNormal } from './common';
import { TEX, samplePlanar } from './textures';

export function deckMaterial() {

	const m = new THREE.MeshStandardNodeMaterial();
	const p = positionWorld.xz;

	// --- plate layout: 1.5 m x 3 m plates ---
	const plate = vec2( 1.5, 3.0 );
	const g = fract( p.div( plate ) );
	const edge = min( min( g.x, g.x.oneMinus() ).mul( plate.x ), min( g.y, g.y.oneMinus() ).mul( plate.y ) );
	const seam = smoothstep( 0.022, 0.006, edge );

	// rivets: row 6 cm inside each seam, every 25 cm
	const along = fract( p.div( 0.25 ) ).sub( 0.5 ).mul( 0.25 );
	const nearSeam = smoothstep( 0.035, 0.06, edge ).mul( smoothstep( 0.09, 0.065, edge ) );
	const rivet = smoothstep( 0.014, 0.007, length( along ) ).mul( nearSeam );

	// --- weathering ---
	const n = fbm( vec3( p.x, 0, p.y ).mul( 0.55 ), 5 );
	const rust = smoothstep( 0.48, 0.78, n.add( seam.mul( 0.25 ) ) );
	const puddleField = fbm( vec3( p.x, 13.7, p.y ).mul( 0.11 ), 4 );
	const puddle = smoothstep( 0.56, 0.62, puddleField );
	const damp = smoothstep( 0.46, 0.58, puddleField ); // dark wet halo around puddles
	const oil = smoothstep( 0.7, 0.76, noise01( vec3( p.x, 41, p.y ).mul( 0.35 ) ) );
	const scuff = noise01( vec3( p.x.mul( 9 ), 2, p.y.mul( 2.2 ) ) );

	const S = TEX.metal ? samplePlanar( TEX.metal, p, 1.5 ) : null;
	const R = TEX.rust ? samplePlanar( TEX.rust, p, 1.2 ) : null;
	const steel = S ? S.col.mul( 0.85 ) : color( 0.30, 0.29, 0.27 ).mul( mix( 0.8, 1.1, scuff ) );
	const rustCol = R ? R.col : mix( color( 0.36, 0.17, 0.07 ), color( 0.17, 0.085, 0.045 ), noise01( vec3( p.x, 7, p.y ).mul( 6 ) ) );
	let albedo: any = mix( steel, rustCol, rust );
	albedo = albedo.mul( seam.mul( 0.65 ).oneMinus() ).add( rivet.mul( 0.08 ) );
	albedo = albedo.mul( mix( 1.0, 0.45, damp ) ).mul( oil.mul( 0.55 ).oneMinus() );

	m.colorNode = albedo;
	m.roughnessNode = mix( mix( float( 0.42 ), float( 0.85 ), rust ), float( 0.04 ), puddle ).mul( mix( 1.0, 0.7, damp ) ).add( seam.mul( 0.2 ) );
	m.metalnessNode = mix( mix( float( 0.85 ), float( 0.25 ), rust ), float( 0.0 ), puddle );

	// ripples: expanding rings from random drops + wind ripples, only inside puddles
	const cell = p.mul( 1.3 );
	const ci = cell.floor();
	const cf = fract( cell ).sub( 0.5 );
	const phase = fract( time.mul( 0.6 ).add( noise01( vec3( ci.x, ci.y, 3 ).mul( 1.7 ) ).mul( 4 ) ) );
	const ring = sin( length( cf ).sub( phase.mul( 0.6 ) ).mul( 60 ) ).mul( smoothstep( 0.6, 0.0, length( cf ) ) ).mul( phase.oneMinus() );
	const wind = noise01( vec3( p.x.mul( 4 ), time.mul( 0.8 ), p.y.mul( 4 ) ) );
	const height = seam.oneMinus().mul( 0.6 ).add( rivet.mul( 0.5 ) ).add( rust.mul( noise01( vec3( p.x, 0, p.y ).mul( 14 ) ) ).mul( 0.25 ) )
		.add( ring.mul( 0.04 ).add( wind.mul( 0.05 ) ).mul( puddle ) );
	if ( S && R ) {

		// scanned plate/rust detail, flattened inside puddles, plus the procedural seams + ripples as bump
		const tn = mix( S.nrm, R.nrm, rust ).mul( 2 ).sub( 1 );
		const flat = mix( tn, vec3( 0, 0, 1 ), puddle );
		const wn = vec3( flat.x, flat.z, flat.y ).normalize();
		m.normalNode = bumpNormal( height, 0.9 ).add( worldToViewNormal( wn ) ).normalize();

	} else m.normalNode = bumpNormal( height, 0.9 );
	return m;

}

/** Open diamond-mesh grate (alpha-tested so you see the city through it). */
export function grateMaterial() {

	const m = new THREE.MeshStandardNodeMaterial( { side: THREE.DoubleSide } );
	const p = positionWorld.xz;
	// rotate 45° and tile → diamond holes
	const q = vec2( p.x.add( p.y ), p.x.sub( p.y ) ).mul( 0.7071 ).div( 0.055 );
	const c = fract( q ).sub( 0.5 );
	const d = abs( c.x ).add( abs( c.y ) );
	const hole = step( d, 0.36 );
	const rust = smoothstep( 0.5, 0.8, fbm( vec3( p.x, 3, p.y ).mul( 0.8 ), 4 ) );
	m.colorNode = mix( color( 0.2, 0.2, 0.2 ), color( 0.28, 0.13, 0.06 ), rust );
	m.roughnessNode = mix( float( 0.4 ), float( 0.85 ), rust );
	m.metalnessNode = mix( float( 0.9 ), float( 0.3 ), rust );
	m.opacityNode = hole.oneMinus();
	m.alphaTest = 0.5;
	m.normalNode = bumpNormal( smoothstep( 0.5, 0.36, d ), 0.6 );
	return m;

}

/** Worn yellow safety paint along deck edges. */
export function edgePaintMaterial() {

	const m = new THREE.MeshStandardNodeMaterial();
	const p = positionWorld;
	const wear = smoothstep( 0.45, 0.7, fbm( p.mul( vec3( 2.2, 6, 2.2 ) ), 4 ) );
	const chips = smoothstep( 0.62, 0.66, fbm( p.mul( 9 ), 3 ) );
	const paint = color( 0.75, 0.55, 0.08 );
	const metal = color( 0.22, 0.18, 0.14 );
	const lost = max( wear, chips );
	m.colorNode = mix( paint, metal, lost );
	m.roughnessNode = mix( float( 0.55 ), float( 0.75 ), lost );
	m.metalnessNode = mix( float( 0.0 ), float( 0.7 ), lost );
	return m;

}
