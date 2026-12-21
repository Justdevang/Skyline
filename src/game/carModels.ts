/**
 * Procedural sci-fi cars.
 *
 * Hulls are lofted: a series of super-elliptic cross-sections along the car's length, smoothly
 * interpolated (Catmull-Rom), so silhouettes read like real automotive surfacing rather than
 * boxes. Each design is split into material groups so traffic can render as instanced meshes:
 *   paint (clear-coat car paint, coloured per instance) · glass · trim (dark metal / rubber)
 *   · lightsFront · lightsRear · thrust (cyan thruster glow)
 * Forward is -Z, ground contact at y = 0, sizes in metres.
 */
import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { float, positionLocal, vec3, mix, color, uniform } from 'three/tsl';
import { noise01 } from '../materials/common';

export type CarPart = 'paint' | 'glass' | 'trim' | 'lightsFront' | 'lightsRear' | 'thrust';
export type CarParts = Record<CarPart, THREE.BufferGeometry>;

interface Section { t: number; w: number; top: number; bot: number; e?: number }

/** Mesh detail multiplier (1 = hero car; traffic LODs build with less). */
let DETAIL = 1;
const seg = ( n: number, min = 4 ) => Math.max( min, Math.round( n * DETAIL ) );

/** Super-ellipse loft along -Z (t = 0 rear → t = 1 nose). */
function loft( L: number, secs: Section[], rings = 48, around = 28, open = false ) {

	rings = seg( rings, 6 ); around = seg( around, 6 ) & ~ 1; // keep "around" even for symmetry

	const pos: number[] = [];
	const idx: number[] = [];
	const S = ( k: number ) => secs[ Math.max( 0, Math.min( secs.length - 1, k ) ) ];
	const cr = ( a: number, b: number, c: number, d: number, u: number ) => 0.5 * ( 2 * b + ( - a + c ) * u + ( 2 * a - 5 * b + 4 * c - d ) * u * u + ( - a + 3 * b - 3 * c + d ) * u * u * u );
	const sample = ( t: number ) => {

		let k = 0;
		while ( k < secs.length - 2 && secs[ k + 1 ].t < t ) k ++;
		const a = S( k - 1 ), b = S( k ), c = S( k + 1 ), d = S( k + 2 );
		const u = ( t - b.t ) / Math.max( 1e-5, c.t - b.t );
		const f = ( key: 'w' | 'top' | 'bot' ) => cr( a[ key ], b[ key ], c[ key ], d[ key ], u );
		return { w: Math.max( 0.01, f( 'w' ) ), top: f( 'top' ), bot: f( 'bot' ), e: ( b.e ?? 2.6 ) * ( 1 - u ) + ( c.e ?? 2.6 ) * u };

	};

	for ( let i = 0; i <= rings; i ++ ) {

		const t = secs[ 0 ].t + ( secs[ secs.length - 1 ].t - secs[ 0 ].t ) * ( i / rings );
		const s = sample( t );
		const z = L / 2 - t * L;
		const cy = ( s.top + s.bot ) / 2, hh = Math.max( 0.01, ( s.top - s.bot ) / 2 );
		for ( let j = 0; j < around; j ++ ) {

			const th = ( j / around ) * Math.PI * 2;
			const c = Math.cos( th ), sn = Math.sin( th );
			const x = s.w * Math.sign( c ) * Math.pow( Math.abs( c ), 2 / s.e );
			const y = cy + hh * Math.sign( sn ) * Math.pow( Math.abs( sn ), 2 / s.e );
			pos.push( x, y, z );

		}

	}

	for ( let i = 0; i < rings; i ++ ) for ( let j = 0; j < around; j ++ ) {

		const a = i * around + j, b = i * around + ( j + 1 ) % around, c = ( i + 1 ) * around + j, d = ( i + 1 ) * around + ( j + 1 ) % around;
		idx.push( a, c, b, b, c, d );

	}

	if ( ! open ) {

		// end caps
		for ( const [ ring, flip ] of [ [ 0, true ], [ rings, false ] ] as [ number, boolean ][] ) {

			const centre = pos.length / 3;
			let cx = 0, cy = 0, cz = 0;
			for ( let j = 0; j < around; j ++ ) { cx += pos[ ( ring * around + j ) * 3 ]; cy += pos[ ( ring * around + j ) * 3 + 1 ]; cz += pos[ ( ring * around + j ) * 3 + 2 ]; }
			pos.push( cx / around, cy / around, cz / around );
			for ( let j = 0; j < around; j ++ ) {

				const a = ring * around + j, b = ring * around + ( j + 1 ) % around;
				if ( flip ) idx.push( centre, a, b ); else idx.push( centre, b, a );

			}

		}

	}

	const g = new THREE.BufferGeometry();
	g.setAttribute( 'position', new THREE.Float32BufferAttribute( pos, 3 ) );
	g.setIndex( idx );
	g.computeVertexNormals();
	return g;

}

const ni = ( g: THREE.BufferGeometry ) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute( 'uv' ); if ( ! n.getAttribute( 'normal' ) ) n.computeVertexNormals(); return n; };
const merge = ( gs: THREE.BufferGeometry[] ) => mergeGeometries( gs.map( ni ) );

/** Dark lower sill (two-tone body) following the hull. */
function skirt( L: number, secs: Section[], h = 0.2 ) {

	return loft( L, secs.map( ( c ) => ( { ...c, w: c.w * 1.012, top: c.bot + h, bot: c.bot - 0.005 } ) ), 40, 28 );

}

/** Thin neon belt line wrapped around the hull at height y. */
function belt( L: number, secs: Section[], y: number, t0 = 0.08, t1 = 0.9 ) {

	const inner = secs.filter( ( c ) => c.t >= t0 && c.t <= t1 );
	return loft( L, inner.map( ( c ) => ( { ...c, w: c.w * 1.006, top: y + 0.016, bot: y - 0.016, e: c.e } ) ), 30, 28, true );

}

/** A thruster nacelle: capsule body + glowing intake ring underneath. */
function nacelle( x: number, y: number, z: number, r: number, len: number ) {

	r *= 0.82; len *= 0.85;
	// flattened aero pod rather than a round capsule
	const body = new THREE.CapsuleGeometry( r, len, seg( 6, 2 ), seg( 16, 6 ) ).rotateX( Math.PI / 2 ).scale( 0.78, 0.5, 1 ).translate( x, y, z );
	const glow = new THREE.TorusGeometry( r * 0.72, r * 0.12, seg( 8, 3 ), seg( 24, 8 ) ).rotateX( Math.PI / 2 ).translate( x, y - r * 0.47, z );
	const disc = new THREE.CircleGeometry( r * 0.6, seg( 20, 6 ) ).rotateX( Math.PI / 2 ).translate( x, y - r * 0.5, z );
	return { body, glow, disc };

}

function lightStrip( w: number, h: number, d: number, x: number, y: number, z: number ) {

	return new THREE.BoxGeometry( w, h, d ).translate( x, y, z );

}

// ------------------------------------------------------------------ surface helpers

const crs = ( a: number, b: number, c: number, d: number, u: number ) => 0.5 * ( 2 * b + ( - a + c ) * u + ( 2 * a - 5 * b + 4 * c - d ) * u * u + ( - a + 3 * b - 3 * c + d ) * u * u * u );

/** The interpolated cross-section at t (same spline the loft uses). */
function secAt( secs: Section[], t: number ) {

	const S = ( k: number ) => secs[ Math.max( 0, Math.min( secs.length - 1, k ) ) ];
	let k = 0;
	while ( k < secs.length - 2 && secs[ k + 1 ].t < t ) k ++;
	const a = S( k - 1 ), b = S( k ), c = S( k + 1 ), d = S( k + 2 );
	const u = THREE.MathUtils.clamp( ( t - b.t ) / Math.max( 1e-5, c.t - b.t ), 0, 1 );
	const f = ( key: 'w' | 'top' | 'bot' ) => crs( a[ key ], b[ key ], c[ key ], d[ key ], u );
	return { t, w: Math.max( 0.01, f( 'w' ) ), top: f( 'top' ), bot: f( 'bot' ), e: ( b.e ?? 2.6 ) * ( 1 - u ) + ( c.e ?? 2.6 ) * u };

}

/** Half-width of the hull at (t, y): where a horizontal line at height y meets the side. */
function surfX( secs: Section[], t: number, y: number ) {

	const s = secAt( secs, t );
	const cy = ( s.top + s.bot ) / 2, hh = Math.max( 0.01, ( s.top - s.bot ) / 2 );
	const u = Math.min( 0.999, Math.abs( ( y - cy ) / hh ) );
	return s.w * Math.pow( 1 - Math.pow( u, s.e ), 1 / s.e );

}

/**
 * A thin band lying on both flanks of the hull at height y, from t0 to t1, `out` metres proud of the
 * paint: shut lines, LED light strips, side intakes. Facing outward (single-sided).
 */
function sideBand( L: number, secs: Section[], y: number, h: number, t0: number, t1: number, out = 0.006, sides = [ - 1, 1 ], n = 18 ) {

	const pos: number[] = [];
	n = seg( n, 3 );
	for ( const sd of sides ) for ( let i = 0; i < n; i ++ ) {

		const ta = t0 + ( t1 - t0 ) * i / n, tb = t0 + ( t1 - t0 ) * ( i + 1 ) / n;
		const xa = ( surfX( secs, ta, y ) + out ) * sd, xb = ( surfX( secs, tb, y ) + out ) * sd;
		const za = L / 2 - ta * L, zb = L / 2 - tb * L;
		const A = [ xa, y - h / 2, za ], B = [ xa, y + h / 2, za ], C = [ xb, y - h / 2, zb ], D = [ xb, y + h / 2, zb ];
		// wind so the face points away from the centre line
		const nx = ( B[ 1 ] - A[ 1 ] ) * ( C[ 2 ] - A[ 2 ] ) - ( B[ 2 ] - A[ 2 ] ) * ( C[ 1 ] - A[ 1 ] );
		if ( nx * sd > 0 ) pos.push( ...A, ...B, ...C, ...C, ...B, ...D ); else pos.push( ...A, ...C, ...B, ...B, ...C, ...D );

	}
	const g = new THREE.BufferGeometry();
	g.setAttribute( 'position', new THREE.Float32BufferAttribute( pos, 3 ) );
	g.computeVertexNormals();
	return g;

}

/** A panel shut line: a hair-thin dark ring around the hull at t (below the glasshouse). */
function seam( L: number, secs: Section[], t: number, w = 0.006 ) {

	const a = secAt( secs, t - w / L ), b = secAt( secs, t + w / L );
	const grow = ( s: ReturnType<typeof secAt> ) => ( { ...s, w: s.w * 1.004 + 0.002, top: s.top + 0.003, bot: s.bot - 0.003 } );
	return loft( L, [ grow( a ), grow( b ) ], 1, 32, true );

}

/** Width of the flat end face at height y (t = 0 rear, t = 1 nose). */
const faceW = ( secs: Section[], t: number, y: number ) => surfX( secs, t, y ) * 2;

/**
 * A detailed lamp unit on an end face: a dark recessed housing, a thin full-width light bar,
 * and a row of separate LED segments under it (the layered look of a real lamp cluster).
 */
function lampCluster( secs: Section[], L: number, end: 'rear' | 'front', y: number, opts: { bar?: number; segs?: number; segH?: number; wrap?: number; housingH?: number; scale?: number } = {} ) {

	const t = end === 'rear' ? 0 : 1, sgn = end === 'rear' ? 1 : - 1, z = sgn * L / 2;
	const W = faceW( secs, t, y ) * ( opts.scale ?? 0.98 );
	const housing = new THREE.BoxGeometry( W, opts.housingH ?? 0.15, 0.03 ).translate( 0, y - 0.03, z + sgn * 0.006 );
	const lights: THREE.BufferGeometry[] = [ new THREE.BoxGeometry( W * 0.99, opts.bar ?? 0.03, 0.02 ).translate( 0, y, z + sgn * 0.02 ) ];
	const n = opts.segs ?? 0, gap = 0.035, segW = n ? ( W * 0.92 - gap * ( n - 1 ) ) / n : 0;
	for ( let i = 0; i < n; i ++ ) lights.push( new THREE.BoxGeometry( segW, opts.segH ?? 0.022, 0.02 ).translate( - W * 0.46 + segW / 2 + i * ( segW + gap ), y - 0.065, z + sgn * 0.02 ) );
	// wrap round the corners and a little way down the flanks
	if ( opts.wrap ) lights.push( sideBand( L, secs, y, opts.bar ?? 0.03, end === 'rear' ? 0.002 : 1 - opts.wrap, end === 'rear' ? opts.wrap : 0.998, 0.008 ) );
	return { housing, lights };

}

/** Projector headlamps: a row of small round lenses with chrome bezels. */
function projectors( secs: Section[], L: number, t: number, y: number, xs: number[], r = 0.045 ) {

	const lens: THREE.BufferGeometry[] = [], bezel: THREE.BufferGeometry[] = [];
	for ( const x of xs ) for ( const sd of [ - 1, 1 ] ) {

		const zt = Math.min( t, 0.995 );
		const z = L / 2 - zt * L - 0.01;
		const sx = Math.min( Math.abs( x ), surfX( secs, zt, y ) - r * 1.2 ) * sd;
		lens.push( new THREE.CylinderGeometry( r, r, 0.03, seg( 14, 6 ) ).rotateX( Math.PI / 2 ).translate( sx, y, z - 0.012 ) );
		bezel.push( new THREE.TorusGeometry( r * 1.15, r * 0.22, seg( 6, 3 ), seg( 16, 6 ) ).translate( sx, y, z - 0.008 ) );

	}
	return { lens, bezel };

}

/** Door mirror on a short stalk. */
function mirror( x: number, y: number, z: number, sd: number ) {

	const head = new THREE.CapsuleGeometry( 0.06, 0.12, seg( 3, 2 ), seg( 10, 6 ) ).rotateZ( Math.PI / 2 ).scale( 1, 0.9, 1.4 ).translate( x + sd * 0.13, y + 0.04, z );
	const stalk = new THREE.BoxGeometry( 0.14, 0.025, 0.05 ).translate( x + sd * 0.05, y, z );
	return { head, stalk };

}

/** Thruster pod with a visible turbine: shroud, inner duct, stator blades, chrome lip and glowing core. */
function turbine( x: number, y: number, z: number, r: number, len: number ) {

	const n = nacelle( x, y, z, r, len );
	r *= 0.82;
	const blades: THREE.BufferGeometry[] = [];
	const nb = seg( 9, 5 );
	for ( let i = 0; i < nb; i ++ ) blades.push( new THREE.BoxGeometry( r * 1.1, 0.012, 0.05 ).rotateZ( 0.35 ).rotateY( i / nb * Math.PI ).translate( x, y - r * 0.38, z ) );
	const lip = new THREE.TorusGeometry( r * 0.8, r * 0.06, seg( 6, 3 ), seg( 24, 8 ) ).rotateX( Math.PI / 2 ).translate( x, y - r * 0.42, z );
	const hub = new THREE.SphereGeometry( r * 0.16, seg( 10, 5 ), seg( 6, 3 ) ).translate( x, y - r * 0.4, z );
	return { body: n.body, glow: n.glow, disc: n.disc, blades: [ ...blades, hub ], lip };

}

/** Horizontal slats (vents / grilles), `n` of them over height h. */
function slats( w: number, h: number, n: number, x: number, y: number, z: number, d = 0.05, tilt = 0 ) {

	const out: THREE.BufferGeometry[] = [];
	for ( let i = 0; i < n; i ++ ) out.push( new THREE.BoxGeometry( w, 0.014, d ).rotateX( tilt ).translate( x, y - h / 2 + ( i + 0.5 ) * h / n, z ) );
	return out;

}

/** "Arrow": low sleek sports coupe with four slim thruster pods. */
function arrow(): CarParts {

	const L = 4.9;
	const S: Section[] = [
		{ t: 0, w: 0.76, top: 0.74, bot: 0.4, e: 3.4 },
		{ t: 0.1, w: 1.0, top: 0.9, bot: 0.3, e: 3.1 },
		{ t: 0.24, w: 1.05, top: 0.93, bot: 0.27, e: 3.0 }, // rear haunches
		{ t: 0.45, w: 1.0, top: 0.94, bot: 0.26, e: 2.9 },
		{ t: 0.62, w: 0.97, top: 0.86, bot: 0.27, e: 2.8 },
		{ t: 0.78, w: 0.94, top: 0.73, bot: 0.3, e: 2.7 }, // front fenders
		{ t: 0.93, w: 0.66, top: 0.57, bot: 0.33, e: 2.5 },
		{ t: 1, w: 0.34, top: 0.48, bot: 0.4, e: 2.3 }
	];
	const body = loft( L, S, 64, 36 );
	const glassS: Section[] = [
		{ t: 0.27, w: 0.44, top: 0.9, bot: 0.86, e: 2.4 },
		{ t: 0.36, w: 0.66, top: 1.22, bot: 0.84, e: 2.6 },
		{ t: 0.55, w: 0.69, top: 1.29, bot: 0.84, e: 2.6 },
		{ t: 0.7, w: 0.62, top: 1.06, bot: 0.82, e: 2.4 },
		{ t: 0.77, w: 0.38, top: 0.86, bot: 0.8, e: 2.2 }
	];
	const glass = loft( L, glassS, 32, 28 );
	// window frame: a dark rim just under the glasshouse + B-pillar
	const frame = loft( L, glassS.map( ( c ) => ( { ...c, w: c.w * 1.015, top: c.bot + 0.05, bot: c.bot - 0.01 } ) ), 24, 28, true );
	const bpillar = [ - 1, 1 ].map( ( sd ) => new THREE.BoxGeometry( 0.03, 0.34, 0.1 ).rotateZ( sd * 0.32 ).translate( sd * 0.62, 1.04, L / 2 - 0.47 * L ) );
	const ns = [ [ - 1.05, 0.42, - 1.55 ], [ 1.05, 0.42, - 1.55 ], [ - 1.1, 0.45, 1.5 ], [ 1.1, 0.45, 1.5 ] ].map( ( [ x, y, z ] ) => turbine( x, y, z, 0.27, 0.75 ) );
	// rear wing on swan-neck struts, with endplates
	const wing = new THREE.BoxGeometry( 1.9, 0.04, 0.36 ).rotateX( - 0.08 ).translate( 0, 1.03, 2.22 );
	const plates = [ - 1, 1 ].map( ( sd ) => new THREE.BoxGeometry( 0.025, 0.16, 0.42 ).translate( sd * 0.95, 1.0, 2.22 ) );
	const struts = [ - 0.55, 0.55 ].map( ( x ) => new THREE.BoxGeometry( 0.04, 0.24, 0.1 ).rotateX( 0.3 ).translate( x, 0.9, 2.16 ) );
	const mirrors = [ - 1, 1 ].map( ( sd ) => mirror( sd * secAt( glassS, 0.68 ).w * 1.02, 0.86, L / 2 - 0.68 * L, sd ) );
	// aero: front splitter, side skirts, rear diffuser with fins, side intakes, hood vents
	const splitter = new THREE.BoxGeometry( 0.9, 0.025, 0.12 ).translate( 0, 0.39, - 2.42 );
	const diffuser = [ new THREE.BoxGeometry( 1.3, 0.025, 0.35 ).rotateX( 0.25 ).translate( 0, 0.36, 2.3 ), ...[ - 0.45, - 0.15, 0.15, 0.45 ].map( ( x ) => new THREE.BoxGeometry( 0.02, 0.12, 0.32 ).translate( x, 0.39, 2.3 ) ) ];
	const intakes = [ 0, 1, 2 ].map( ( i ) => sideBand( L, S, 0.56 + i * 0.045, 0.018, 0.27 + i * 0.006, 0.34 + i * 0.006, 0.005 ) );
	const seams = [ seam( L, S, 0.36 ), seam( L, S, 0.62 ), seam( L, S, 0.8 ), seam( L, S, 0.13 ) ];
	const handles = sideBand( L, S, 0.78, 0.025, 0.42, 0.46, 0.008 );
	// lamps
	const rear = lampCluster( S, L, 'rear', 0.74, { bar: 0.026, segs: 10, segH: 0.02, wrap: 0.07, housingH: 0.14 } );
	const reverse = [ - 0.2, 0.2 ].map( ( x ) => new THREE.BoxGeometry( 0.16, 0.03, 0.02 ).translate( x, 0.62, L / 2 + 0.018 ) );
	const drl = sideBand( L, S, 0.56, 0.022, 0.9, 0.985, 0.008 );
	const pj = projectors( S, L, 0.955, 0.5, [ 0.48, 0.34 ], 0.04 );
	const lampHousing = sideBand( L, S, 0.5, 0.11, 0.91, 0.99, 0.003 );
	return {
		paint: merge( [ body, wing, ...mirrors.map( ( m ) => m.head ) ] ),
		glass: merge( [ glass ] ),
		trim: merge( [ frame, ...bpillar, ...ns.map( ( n ) => n.body ), ...ns.flatMap( ( n ) => n.blades ), ...ns.map( ( n ) => n.lip ), ...plates, ...struts, ...mirrors.map( ( m ) => m.stalk ), splitter, ...diffuser, ...intakes, ...seams, handles, skirt( L, S, 0.17 ), rear.housing, lampHousing, ...pj.bezel ] ),
		lightsFront: merge( [ drl, ...pj.lens, ...reverse, lightStrip( 0.55, 0.018, 0.02, 0, 0.45, - L / 2 - 0.012 ) ] ),
		lightsRear: merge( rear.lights ),
		thrust: merge( [ ...ns.map( ( n ) => n.glow ), ...ns.map( ( n ) => n.disc ), belt( L, S, 0.5, 0.14, 0.86 ) ] )
	};

}

/** "Hauler": a tall, rounded-box sky taxi / delivery van with a roof sign. */
function hauler(): CarParts {

	const L = 5.4;
	const S: Section[] = [
		{ t: 0, w: 0.96, top: 1.56, bot: 0.36, e: 5 },
		{ t: 0.08, w: 1.05, top: 1.7, bot: 0.32, e: 5 },
		{ t: 0.6, w: 1.06, top: 1.73, bot: 0.3, e: 5 },
		{ t: 0.82, w: 1.02, top: 1.42, bot: 0.31, e: 4.4 },
		{ t: 0.94, w: 0.9, top: 1.0, bot: 0.34, e: 3.8 },
		{ t: 1, w: 0.74, top: 0.8, bot: 0.38, e: 3.3 }
	];
	const body = loft( L, S, 56, 36 );
	const glassS: Section[] = [
		{ t: 0.06, w: 1.062, top: 1.6, bot: 1.08, e: 5 },
		{ t: 0.6, w: 1.075, top: 1.63, bot: 1.05, e: 5 },
		{ t: 0.8, w: 1.035, top: 1.44, bot: 1.0, e: 4.4 },
		{ t: 0.9, w: 0.88, top: 1.14, bot: 0.93, e: 3.8 }
	];
	const glass = loft( L, glassS, 28, 32 );
	// pillars split the glass band into real windows; roof rails; rubbing strip; bumpers
	const pillars = [ 0.18, 0.42, 0.66 ].flatMap( ( t ) => [ - 1, 1 ].map( ( sd ) => new THREE.BoxGeometry( 0.03, 0.56, 0.09 ).translate( sd * ( secAt( glassS, t ).w + 0.012 ), 1.34, L / 2 - t * L ) ) );
	const rails = [ - 1, 1 ].map( ( sd ) => new THREE.BoxGeometry( 0.05, 0.05, 3.2 ).translate( sd * 0.82, 1.76, 0.45 ) );
	const rub = sideBand( L, S, 0.72, 0.07, 0.04, 0.9, 0.01 );
	const bumperF = new THREE.BoxGeometry( 1.9, 0.2, 0.18 ).translate( 0, 0.46, - L / 2 - 0.04 );
	const bumperR = new THREE.BoxGeometry( 1.9, 0.2, 0.16 ).translate( 0, 0.48, L / 2 + 0.03 );
	const grille = slats( 1.0, 0.2, 5, 0, 0.66, - L / 2 - 0.006, 0.02 );
	const ns = [ [ - 1.18, 0.4, - 1.7 ], [ 1.18, 0.4, - 1.7 ], [ - 1.18, 0.4, 1.7 ], [ 1.18, 0.4, 1.7 ] ].map( ( [ x, y, z ] ) => turbine( x, y, z, 0.3, 0.6 ) );
	const mirrors = [ - 1, 1 ].map( ( sd ) => mirror( sd * 0.98, 1.15, - 1.95, sd ) );
	const seams = [ seam( L, S, 0.36 ), seam( L, S, 0.62 ), seam( L, S, 0.04 ) ];
	const handles = sideBand( L, S, 0.98, 0.03, 0.4, 0.44, 0.01 );
	const sign = new THREE.BoxGeometry( 0.9, 0.22, 0.32 ).translate( 0, 1.86, 0.2 );
	// lamps: tall segmented columns at the rear corners, a high-level brake bar, LED headlight bar + projectors
	const cols: THREE.BufferGeometry[] = [], colHousing: THREE.BufferGeometry[] = [];
	for ( const sd of [ - 1, 1 ] ) {

		colHousing.push( new THREE.BoxGeometry( 0.16, 0.92, 0.03 ).translate( sd * 0.8, 1.06, L / 2 + 0.005 ) );
		for ( let i = 0; i < 8; i ++ ) cols.push( new THREE.BoxGeometry( 0.11, 0.07, 0.02 ).translate( sd * 0.8, 0.68 + i * 0.105, L / 2 + 0.02 ) );
		cols.push( new THREE.BoxGeometry( 0.025, 0.86, 0.02 ).translate( sd * 0.88, 1.06, L / 2 + 0.02 ) );

	}
	const highBrake = new THREE.BoxGeometry( 0.9, 0.035, 0.02 ).translate( 0, 1.62, L / 2 + 0.02 );
	const front = lampCluster( S, L, 'front', 0.86, { bar: 0.03, segs: 0, housingH: 0.12, wrap: 0.05, scale: 0.92 } );
	const pj = projectors( S, L, 1, 0.8, [ 0.52, 0.38 ], 0.05 );
	return {
		paint: merge( [ body, ...mirrors.map( ( m ) => m.head ) ] ),
		glass: merge( [ glass ] ),
		trim: merge( [ ...pillars, ...rails, rub, bumperF, bumperR, ...grille, ...ns.map( ( n ) => n.body ), ...ns.flatMap( ( n ) => n.blades ), ...ns.map( ( n ) => n.lip ), ...mirrors.map( ( m ) => m.stalk ), ...seams, handles, skirt( L, S, 0.24 ), ...colHousing, front.housing, ...pj.bezel ] ),
		lightsFront: merge( [ ...front.lights, ...pj.lens, sign ] ),
		lightsRear: merge( [ ...cols, highBrake ] ),
		thrust: merge( [ ...ns.map( ( n ) => n.glow ), ...ns.map( ( n ) => n.disc ), belt( L, S, 0.58, 0.1, 0.88 ) ] )
	};

}

/** "Interceptor": wide, aggressive, with wing-mounted pods and a light bar. */
function interceptor(): CarParts {

	const L = 5.2;
	const S: Section[] = [
		{ t: 0, w: 0.82, top: 0.84, bot: 0.4, e: 2.6 },
		{ t: 0.16, w: 0.97, top: 1.0, bot: 0.32, e: 2.8 },
		{ t: 0.5, w: 0.9, top: 1.03, bot: 0.3, e: 2.7 },
		{ t: 0.8, w: 0.74, top: 0.72, bot: 0.33, e: 2.5 },
		{ t: 0.94, w: 0.48, top: 0.56, bot: 0.4, e: 2.2 },
		{ t: 1, w: 0.24, top: 0.5, bot: 0.44, e: 2.0 }
	];
	const body = loft( L, S, 60, 36 );
	const glassS: Section[] = [
		{ t: 0.3, w: 0.42, top: 0.98, bot: 0.93, e: 2.2 },
		{ t: 0.4, w: 0.6, top: 1.29, bot: 0.9, e: 2.4 },
		{ t: 0.62, w: 0.57, top: 1.23, bot: 0.88, e: 2.4 },
		{ t: 0.74, w: 0.32, top: 0.94, bot: 0.86, e: 2.2 }
	];
	const glass = loft( L, glassS, 28, 28 );
	const frame = loft( L, glassS.map( ( c ) => ( { ...c, w: c.w * 1.015, top: c.bot + 0.05, bot: c.bot - 0.01 } ) ), 20, 28, true );
	const wings = [ - 1, 1 ].map( ( s ) => new THREE.BoxGeometry( 0.8, 0.05, 1.2 ).translate( s * 1.18, 0.6, 0.55 ).rotateZ( s * - 0.1 ) );
	const wingEdge = [ - 1, 1 ].map( ( s ) => new THREE.BoxGeometry( 0.82, 0.02, 0.04 ).translate( s * 1.18, 0.6, - 0.06 ).rotateZ( s * - 0.1 ) );
	const fins = [ - 1, 1 ].map( ( s ) => new THREE.BoxGeometry( 0.04, 0.26, 0.6 ).translate( s * 0.5, 0.98, 2.15 ).rotateZ( s * 0.3 ) );
	const ns = [ [ - 1.65, 0.62, 0.5 ], [ 1.65, 0.62, 0.5 ], [ - 0.75, 0.4, - 1.6 ], [ 0.75, 0.4, - 1.6 ] ].map( ( [ x, y, z ], i ) => turbine( x, y, z, i < 2 ? 0.36 : 0.22, i < 2 ? 1.1 : 0.5 ) );
	const mirrors = [ - 1, 1 ].map( ( sd ) => mirror( sd * secAt( glassS, 0.68 ).w * 1.02, 0.9, L / 2 - 0.68 * L, sd ) );
	const splitter = [ new THREE.BoxGeometry( 0.7, 0.025, 0.12 ).translate( 0, 0.42, - 2.56 ), ...[ - 1, 1 ].map( ( sd ) => new THREE.BoxGeometry( 0.16, 0.015, 0.08 ).rotateY( sd * 0.4 ).translate( sd * surfX( S, 0.9, 0.5 ), 0.5, L / 2 - 0.9 * L ) ) ];
	const gills = [ 0, 1, 2 ].map( ( i ) => sideBand( L, S, 0.56 + i * 0.07, 0.025, 0.7 - i * 0.012, 0.76 - i * 0.012, 0.006 ) );
	const diffuser = [ new THREE.BoxGeometry( 1.2, 0.025, 0.3 ).rotateX( 0.25 ).translate( 0, 0.4, 2.45 ), ...[ - 0.4, 0, 0.4 ].map( ( x ) => new THREE.BoxGeometry( 0.02, 0.12, 0.28 ).translate( x, 0.43, 2.45 ) ) ];
	const seams = [ seam( L, S, 0.38 ), seam( L, S, 0.64 ), seam( L, S, 0.83 ) ];
	const bar = new THREE.BoxGeometry( 0.8, 0.08, 0.16 ).translate( 0, 1.32, - 0.05 );
	// lamps: split angular tail units with segments, wrap-around; slim LED brows + quad projectors up front
	const rear = lampCluster( S, L, 'rear', 0.8, { bar: 0.03, segs: 8, segH: 0.024, wrap: 0.06, housingH: 0.16 } );
	const brake3 = new THREE.BoxGeometry( 0.5, 0.025, 0.02 ).translate( 0, 0.99, 2.2 );
	const brow = sideBand( L, S, 0.6, 0.02, 0.86, 0.975, 0.008 );
	const pj = projectors( S, L, 0.94, 0.53, [ 0.36, 0.24 ], 0.035 );
	const browHousing = sideBand( L, S, 0.55, 0.09, 0.87, 0.98, 0.003 );
	return {
		paint: merge( [ body, ...wings, ...fins, ...mirrors.map( ( m ) => m.head ) ] ),
		glass: merge( [ glass ] ),
		trim: merge( [ frame, ...wingEdge, ...ns.map( ( n ) => n.body ), ...ns.flatMap( ( n ) => n.blades ), ...ns.map( ( n ) => n.lip ), ...mirrors.map( ( m ) => m.stalk ), ...splitter, ...gills, ...diffuser, ...seams, skirt( L, S, 0.16 ), rear.housing, browHousing, ...pj.bezel ] ),
		lightsFront: merge( [ brow, ...pj.lens, bar ] ),
		lightsRear: merge( [ ...rear.lights, brake3 ] ),
		thrust: merge( [ ...ns.map( ( n ) => n.glow ), ...ns.map( ( n ) => n.disc ), belt( L, S, 0.56, 0.12, 0.84 ) ] )
	};

}

export const CAR_DESIGNS = { arrow, hauler, interceptor };
export type DesignName = keyof typeof CAR_DESIGNS;

const cache: Partial<Record<DesignName, CarParts>> = {};
export function carParts( name: DesignName ) { return cache[ name ] ??= CAR_DESIGNS[ name ](); }

/** Traffic levels of detail: 0 = near (~1/4 the triangles of the hero car), 1 = far (~1/30). */
const lodCache: Record<string, CarParts> = {};
export function carPartsLOD( name: DesignName, lod: 0 | 1 ) {

	return lodCache[ `${name}:${lod}` ] ??= ( () => {

		DETAIL = lod === 0 ? 0.42 : 0.14;
		try { return CAR_DESIGNS[ name ](); } finally { DETAIL = 1; }

	} )();

}

// ------------------------------------------------------------------ materials

/** Clear-coat car paint with fine metallic flake (colour from instanceColor or `tint`). */
export function carPaint( tint?: THREE.ColorRepresentation ) {

	const m = new THREE.MeshPhysicalNodeMaterial( { color: tint ?? 0xffffff, metalness: 0.6, roughness: 0.26, clearcoat: 1, clearcoatRoughness: 0.03 } );
	m.roughnessNode = float( 0.22 ).add( noise01( positionLocal.mul( 260 ) ).mul( 0.1 ) ); // metallic flake
	return m;

}

export function carGlass() {

	return new THREE.MeshPhysicalNodeMaterial( { color: 0x05080a, metalness: 0.1, roughness: 0.03, clearcoat: 1, clearcoatRoughness: 0.02, envMapIntensity: 1.6 } );

}

export function carTrim() { return new THREE.MeshStandardNodeMaterial( { color: 0x2a2d31, metalness: 0.85, roughness: 0.3 } ); } // gunmetal

export function carLight( c: THREE.ColorRepresentation, intensity: number, level?: any ) {

	const m = new THREE.MeshBasicNodeMaterial();
	m.colorNode = color( new THREE.Color( c ) ).mul( intensity ).mul( level ?? float( 1 ) );
	return m;

}

export const thrustGlow = uniform( 1 );
export function carThrust() {

	const m = new THREE.MeshBasicNodeMaterial();
	m.colorNode = mix( color( 0.2, 0.9, 1.0 ), vec3( 1.0 ), 0.1 ).mul( thrustGlow.mul( 8 ) );
	return m;

}

/** Shared materials so all traffic + player cars cost one material each. */
export const CAR_MATS = {
	paint: carPaint(),
	glass: carGlass(),
	trim: carTrim(),
	lightsFront: carLight( 0xeaf6ff, 12 ),
	lightsRear: carLight( 0xff2a20, 10 ),
	thrust: carThrust()
};

/** Build a normal (non-instanced) Group for a design, e.g. for the player or the garage. */
export function buildCarGroup( name: DesignName, paint: THREE.ColorRepresentation, brake?: any ) {

	const parts = carParts( name );
	const g = new THREE.Group();
	( Object.keys( parts ) as CarPart[] ).forEach( ( k ) => {

		// the player's car gets its own tail-light material so the brake (B) / reverse can brighten it
		const mat = k === 'paint' ? carPaint( paint ) : k === 'lightsRear' && brake ? carLight( 0xff2a20, 10, brake ) : CAR_MATS[ k ];
		const mesh = new THREE.Mesh( parts[ k ], mat );
		mesh.castShadow = k === 'paint' || k === 'trim' || k === 'glass';
		mesh.receiveShadow = true;
		mesh.name = k;
		g.add( mesh );

	} );
	return g;

}
