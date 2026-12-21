/**
 * Landmark districts of Halcyon (all names fictional):
 *
 *  - Halcyon Arena: an oval stadium in one block — stepped seating bowl, floodlit pitch, a scrolling
 *    LED ribbon under the roof ring, four floodlight masts with soft beams.
 *  - Central Plaza (city centre): a stone forecourt in front of the Halcyon Spire (a 600 m tower the
 *    City builds in the same block), a standing halo sculpture, a fountain and two LED screen walls.
 *  - The Strip (club district): a two-block street of 3–7 storey shop-fronts with neon blade signs,
 *    neon tube trims, coloured light pools on the wet street and a club with sweeping searchlights.
 *
 * Cost: every sign shares one canvas atlas and every neon tube one vertex-coloured material, so the
 * whole set is ~15 draw calls; light on the street is faked with additive pools (no real lights, which
 * would add a light to every material's shader and recompile the city).
 */
import * as THREE from 'three/webgpu';
import { uv, vec3, float, color, sin, time, mix, smoothstep, attribute, positionLocal, atan, texture, fract, step, length, vec2, pow, normalView, positionView } from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { todU } from './tod';
import { STREET_Y, GRID, solids, reservedBlocks } from './layout';
import { concreteMaterial, steelMaterial, emissiveMaterial, darkMaterial, scanMaterial } from '../materials/common';
import { towerMaterial } from '../materials/tower';
import { waterMaterial } from '../materials/road';
import { hologramMaterial, faceAd, panelAd, mulberry } from '../materials/hologram';

const P = GRID.pitch, OFF = GRID.offset, Y = STREET_Y;

export interface DistrictPlan { stadium: [ number, number ] | null; plaza: [ number, number ] | null; strip: [ number, number ] | null }

/** Pick clear blocks for the districts and reserve them so the City leaves them empty. Call before `new City`. */
export function planDistricts( highwayPts: THREE.Vector3[] ): DistrictPlan {

	const clear = ( i: number, j: number ) => {

		if ( i < GRID.iMin || i > GRID.iMax || j < GRID.jMin || j > GRID.jMax ) return false;
		if ( i === 0 && j <= 0 ) return false; // hero block + Central Axis park
		if ( Math.abs( i ) === 1 && ( j === - 2 || j === - 3 ) ) return false; // hero towers
		if ( reservedBlocks.has( `${i},${j}` ) ) return false;
		const cx = i * P, cz = j * P;
		return ! highwayPts.some( ( p ) => Math.abs( p.x - cx ) < 80 && Math.abs( p.z - cz ) < 80 && p.y < Y + 140 );

	};
	const pick = ( cands: [ number, number ][], size: [ number, number ], tag: string ): [ number, number ] | null => {

		for ( const [ i, j ] of cands ) {

			let ok = true;
			for ( let a = 0; a < size[ 0 ]; a ++ ) for ( let b = 0; b < size[ 1 ]; b ++ ) ok &&= clear( i + a, j + b );
			if ( ! ok ) continue;
			for ( let a = 0; a < size[ 0 ]; a ++ ) for ( let b = 0; b < size[ 1 ]; b ++ ) reservedBlocks.set( `${i + a},${j + b}`, tag );
			return [ i, j ];

		}

		return null;

	};
	return {
		stadium: pick( [ [ 3, - 1 ], [ - 3, - 1 ], [ 4, 1 ], [ - 4, - 4 ], [ 5, - 3 ] ], [ 1, 1 ], 'stadium' ),
		plaza: pick( [ [ 2, - 6 ], [ - 2, - 6 ], [ 2, - 5 ], [ - 2, - 7 ], [ 3, - 7 ] ], [ 1, 1 ], 'plaza' ),
		strip: pick( [ [ - 3, 1 ], [ 2, 1 ], [ - 4, 2 ], [ 3, 2 ], [ - 5, 0 ] ], [ 2, 2 ], 'strip' )
	};

}

// ------------------------------------------------------------------------------------ neon atlas

const NEON = {
	cyan: new THREE.Color( 0.25, 0.9, 1.0 ),
	pink: new THREE.Color( 1.0, 0.22, 0.62 ),
	amber: new THREE.Color( 1.0, 0.58, 0.18 ),
	white: new THREE.Color( 0.92, 0.95, 1.0 ),
	green: new THREE.Color( 0.3, 1.0, 0.55 ),
	violet: new THREE.Color( 0.62, 0.35, 1.0 )
};
type NeonName = keyof typeof NEON;
const css = ( c: THREE.Color ) => `rgb(${Math.round( c.r * 255 )},${Math.round( c.g * 255 )},${Math.round( c.b * 255 )})`;

const VERT_SIGNS: [ string, NeonName ][] = [ [ 'HOTEL', 'white' ], [ 'BAR', 'pink' ], [ 'NOODLE', 'amber' ], [ 'CLUB', 'violet' ], [ 'RAMEN', 'cyan' ], [ 'KARAOKE', 'pink' ], [ 'DINER', 'green' ], [ 'TATTOO', 'cyan' ] ];
const WIDE_SIGNS: [ string, NeonName ][] = [ [ 'NOCTURNE', 'violet' ], [ 'AFTERGLOW', 'pink' ], [ 'LUMEN BAR', 'cyan' ], [ 'NEON KOI', 'amber' ], [ 'VOLTAGE', 'cyan' ], [ 'MIDNIGHT DINER', 'green' ], [ 'STATIC', 'white' ], [ 'HALCYON ARENA', 'white' ] ];

/** One 2048² canvas: 8 vertical blade signs (256×1024) on top, 8 wide signs (1024×256) below. */
function neonAtlas() {

	const S = 2048;
	const cv = document.createElement( 'canvas' ); cv.width = cv.height = S;
	const g = cv.getContext( '2d' )!;
	g.fillStyle = '#000'; g.fillRect( 0, 0, S, S );
	const tube = ( text: string, x: number, y: number, size: number, c: THREE.Color ) => {

		g.font = `700 ${size}px "Helvetica Neue", Arial, sans-serif`;
		g.textAlign = 'center'; g.textBaseline = 'middle';
		g.shadowColor = css( c ); g.shadowBlur = size * 0.35;
		g.strokeStyle = css( c ); g.lineWidth = size * 0.11; g.strokeText( text, x, y );
		g.shadowBlur = 0; g.lineWidth = size * 0.035; g.strokeStyle = 'rgba(255,255,255,0.9)'; g.strokeText( text, x, y ); // hot tube core

	};
	const frame = ( x: number, y: number, w: number, h: number, c: THREE.Color ) => {

		g.fillStyle = 'rgb(8,9,11)'; g.fillRect( x + 6, y + 6, w - 12, h - 12 );
		g.shadowColor = css( c ); g.shadowBlur = 18; g.strokeStyle = css( c ); g.lineWidth = 7;
		g.strokeRect( x + 16, y + 16, w - 32, h - 32 ); g.shadowBlur = 0;

	};
	VERT_SIGNS.forEach( ( [ t, c ], k ) => {

		const x = k * 256, col = NEON[ c ];
		frame( x, 0, 256, 1024, col );
		const n = t.length, step = Math.min( 150, 900 / n );
		for ( let q = 0; q < n; q ++ ) tube( t[ q ], x + 128, 512 + ( q - ( n - 1 ) / 2 ) * step, step * 0.82, col );

	} );
	WIDE_SIGNS.forEach( ( [ t, c ], k ) => {

		const x = ( k % 2 ) * 1024, y = 1024 + Math.floor( k / 2 ) * 256, col = NEON[ c ];
		frame( x, y, 1024, 256, col );
		tube( t, x + 512, y + 132, Math.min( 150, 1500 / t.length ), col );

	} );
	const tex = new THREE.CanvasTexture( cv );
	tex.colorSpace = THREE.SRGBColorSpace;
	tex.anisotropy = 8;
	tex.generateMipmaps = true;
	tex.minFilter = THREE.LinearMipmapLinearFilter;
	return tex;

}

/** UV rect of an atlas cell (v measured from the bottom, as three's UVs are). */
const vertCell = ( k: number ) => [ k * 256 / 2048, 1 - 1024 / 2048, ( k + 1 ) * 256 / 2048, 1 ] as const;
const wideCell = ( k: number ) => { const x = ( k % 2 ) * 0.5, y0 = 1 - ( 1024 + ( Math.floor( k / 2 ) + 1 ) * 256 ) / 2048; return [ x, y0, x + 0.5, y0 + 256 / 2048 ] as const; };

// ------------------------------------------------------------------------------------ builders

class Bucket {

	geos: THREE.BufferGeometry[] = [];
	add( g: THREE.BufferGeometry, m: THREE.Matrix4, c?: THREE.Color ) {

		const q = ( g.index ? g.toNonIndexed() : g.clone() ).applyMatrix4( m );
		for ( const k of Object.keys( q.attributes ) ) if ( k !== 'position' && k !== 'normal' && k !== 'uv' ) q.deleteAttribute( k );
		if ( ! q.attributes.uv ) q.setAttribute( 'uv', new THREE.Float32BufferAttribute( new Float32Array( q.attributes.position.count * 2 ), 2 ) );
		const n = q.attributes.position.count, col = new Float32Array( n * 3 );
		const cc = c ?? new THREE.Color( 1, 1, 1 );
		for ( let i = 0; i < n; i ++ ) { col[ i * 3 ] = cc.r; col[ i * 3 + 1 ] = cc.g; col[ i * 3 + 2 ] = cc.b; }
		q.setAttribute( 'color', new THREE.Float32BufferAttribute( col, 3 ) );
		this.geos.push( q );

	}
	mesh( mat: THREE.Material ) { return this.geos.length ? new THREE.Mesh( mergeGeometries( this.geos ), mat ) : null; }

}

const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(), V = new THREE.Vector3(), Sx = new THREE.Vector3();
const mat4 = ( x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1 ) => M.compose( V.set( x, y, z ), Q.setFromEuler( E.set( rx, ry, rz ) ), Sx.set( sx, sy, sz ) ).clone();

export class Districts {

	group = new THREE.Group();
	/** where street crowds gather and stand around (club queue, fountain, arena gates) */
	hotspots: { x: number; y: number; z: number; r: number; rMin: number; n: number; w?: number; d?: number }[] = [];
	private beams: { mesh: THREE.Mesh; phase: number; base: THREE.Euler }[] = [];
	private rnd = mulberry( 4242 );

	// shared pieces
	private signs = new Bucket();
	private housings = new Bucket(); // painted-steel sign cabinets behind every neon face
	private tubes = new Bucket();
	private pools = new Bucket();
	private beamGeo = new THREE.CylinderGeometry( 0.6, 7, 1, 24, 1, true ).translate( 0, - 0.5, 0 ); // apex at the origin, opens downward (−Y)
	private beamMat = Districts.beamMaterial();
	private buildings: { x: number; z: number; w: number; d: number; h: number; seed: number }[] = [];

	constructor( plan: DistrictPlan ) {

		if ( plan.stadium ) this.stadium( plan.stadium[ 0 ] * P, plan.stadium[ 1 ] * P );
		if ( plan.plaza ) this.plaza( plan.plaza[ 0 ] * P, plan.plaza[ 1 ] * P );
		if ( plan.strip ) this.strip( plan.strip[ 0 ], plan.strip[ 1 ] );
		this.finish();

	}

	// ---------------------------------------------------------------- materials

	private static signMaterial( tex: THREE.Texture ) {

		const m = new THREE.MeshBasicNodeMaterial();
		// neon reads dim by day and saturates into the bloom after dusk
		m.colorNode = texture( tex, uv() ).rgb.mul( mix( float( 1.1 ), float( 5.5 ), todU.lamps ) );
		return m;

	}

	private static tubeMaterial() {

		const m = new THREE.MeshBasicNodeMaterial();
		m.colorNode = attribute( 'color', 'vec3' ).mul( mix( float( 1.5 ), float( 9 ), todU.lamps ) );
		return m;

	}

	/** Coloured light on wet ground: additive radial falloff, strongest at night. */
	private static poolMaterial() {

		const m = new THREE.MeshBasicNodeMaterial( { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending } );
		const d = length( uv().sub( 0.5 ) ).mul( 2 );
		const fall = pow( smoothstep( 1, 0, d ), float( 2.2 ) );
		m.colorNode = attribute( 'color', 'vec3' ).mul( fall ).mul( mix( float( 0.02 ), float( 0.55 ), todU.lamps ) );
		return m;

	}

	/** Soft volumetric-looking beam: additive cone, bright at the source, fading out and at the rim. */
	private static beamMaterial() {

		const m = new THREE.MeshBasicNodeMaterial( { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide } );
		const along = uv().y; // 1 at the apex (top of the cylinder) → 0 at the far end
		const facing = normalView.dot( positionView.normalize() ).abs(); // 1 through the middle of the cone → 0 at its silhouette
		m.colorNode = color( 0.75, 0.85, 1.0 ).mul( pow( along, float( 2.0 ) ) ).mul( pow( facing, float( 1.6 ) ) ).mul( mix( float( 0.0 ), float( 0.035 ), todU.lamps ) );
		return m;

	}

	private beam( apex: THREE.Vector3, target: THREE.Vector3, sweep: number ) {

		const mesh = new THREE.Mesh( this.beamGeo, this.beamMat );
		mesh.position.copy( apex );
		const dir = target.clone().sub( apex );
		mesh.scale.set( 1, dir.length(), 1 );
		mesh.quaternion.setFromUnitVectors( new THREE.Vector3( 0, - 1, 0 ), dir.normalize() );
		mesh.userData.noCollide = true;
		mesh.renderOrder = 5;
		this.group.add( mesh );
		if ( sweep ) this.beams.push( { mesh, phase: this.rnd() * 10, base: new THREE.Euler().setFromQuaternion( mesh.quaternion ) } );

	}

	private pool( x: number, z: number, w: number, d: number, c: THREE.Color, y = Y + 0.07 ) {

		this.pools.add( new THREE.PlaneGeometry( w, d ), mat4( x, y, z, - Math.PI / 2 ), c );

	}

	private sign( kind: 'vert' | 'wide', k: number, x: number, y: number, z: number, ry: number, w: number, h: number ) {

		const g = new THREE.PlaneGeometry( w, h );
		const [ u0, v0, u1, v1 ] = kind === 'vert' ? vertCell( k ) : wideCell( k );
		const a = g.attributes.uv as THREE.BufferAttribute;
		for ( let i = 0; i < a.count; i ++ ) a.setXY( i, a.getX( i ) ? u1 : u0, a.getY( i ) ? v1 : v0 );
		const dx = Math.sin( ry ), dz = Math.cos( ry ); // the sign's facing direction
		if ( kind === 'vert' ) {

			// blade sign: a 0.36 m cabinet with a face on each side (seen from both ways along the street)
			this.housings.add( new THREE.BoxGeometry( w + 0.24, h + 0.24, 0.34 ), mat4( x, y, z, 0, ry ) );
			this.signs.add( g, mat4( x + dx * 0.18, y, z + dz * 0.18, 0, ry ) );
			this.signs.add( g, mat4( x - dx * 0.18, y, z - dz * 0.18, 0, ry + Math.PI ) );

		} else {

			this.housings.add( new THREE.BoxGeometry( w + 0.3, h + 0.3, 0.26 ), mat4( x - dx * 0.14, y, z - dz * 0.14, 0, ry ) );
			this.signs.add( g, mat4( x, y, z, 0, ry ) );

		}

	}

	private tube( x: number, y: number, z: number, lx: number, ly: number, lz: number, c: THREE.Color ) {

		this.tubes.add( new THREE.BoxGeometry( lx, ly, lz ), mat4( x, y, z ), c );

	}

	// ---------------------------------------------------------------- Halcyon Arena

	private stadium( cx: number, cz: number ) {

		const g = new THREE.Group(); g.position.set( cx, Y, cz ); this.group.add( g );
		const SX = 1.22; // oval: 1.22 × wider along x
		// seating bowl: stepped lathe profile (radius, height)
		const pts: THREE.Vector2[] = [ new THREE.Vector2( 25, 0 ), new THREE.Vector2( 25, 1.2 ) ];
		for ( let k = 0; k < 11; k ++ ) { const r = 25.5 + k * 1.75, y = 1.2 + k * 2.3; pts.push( new THREE.Vector2( r, y + 2.3 ), new THREE.Vector2( r + 1.75, y + 2.3 ) ); }
		pts.push( new THREE.Vector2( 45.5, 28.6 ), new THREE.Vector2( 46.5, 30 ), new THREE.Vector2( 47, 30 ), new THREE.Vector2( 47, 0 ) );
		const bowlGeo = new THREE.LatheGeometry( pts, 72 ).scale( SX, 1, 1 );
		const bowl = new THREE.Mesh( bowlGeo, scanMaterial( 'precast', { tile: 3, level: 0.32 } ) ); // seat tiers
		bowl.material.side = THREE.DoubleSide;
		bowl.castShadow = true; bowl.receiveShadow = true;
		g.add( bowl );

		// outer facade: dark metal fins band
		const shell = new THREE.Mesh( new THREE.CylinderGeometry( 47.6, 48.6, 30, 72, 1, true ).translate( 0, 15, 0 ).scale( SX, 1, 1 ), scanMaterial( 'cladding', { tile: 4, level: 1.1, rough: 0.6, metal: 0.55 } ) );
		shell.castShadow = true; shell.receiveShadow = true;
		g.add( shell );

		// LED ribbon round the top of the facade (scrolling cyan → violet)
		const ribbonMat = new THREE.MeshBasicNodeMaterial();
		const ang = atan( positionLocal.z, positionLocal.x );
		const wave = sin( ang.mul( 14 ).sub( time.mul( 1.6 ) ) ).mul( 0.5 ).add( 0.5 );
		const rows = step( 0.35, fract( positionLocal.y.mul( 0.9 ) ) );
		ribbonMat.colorNode = mix( color( NEON.cyan ), color( NEON.violet ), wave ).mul( mix( 0.6, 1.0, rows ) ).mul( mix( float( 1.2 ), float( 6.5 ), todU.lamps ) );
		const ribbon = new THREE.Mesh( new THREE.CylinderGeometry( 48.9, 48.9, 4.5, 96, 1, true ).translate( 0, 25, 0 ).scale( SX, 1, 1 ), ribbonMat );
		ribbon.userData.noCollide = true;
		g.add( ribbon );

		// roof ring (canopy over the upper tiers) + bright inner rim
		const roof = new THREE.Mesh( new THREE.RingGeometry( 36, 48.6, 96, 1 ).rotateX( - Math.PI / 2 ).translate( 0, 34, 0 ).scale( SX, 1, 1 ), steelMaterial( new THREE.Color( 0.09, 0.095, 0.1 ), { rough: 0.5, metal: 0.6, rust: 0 } ) );
		roof.material.side = THREE.DoubleSide; roof.castShadow = true;
		g.add( roof );
		for ( let k = 0; k < 36; k ++ ) { // canopy struts
			const a = k / 36 * Math.PI * 2;
			this.tubes.add( new THREE.BoxGeometry( 0.5, 4, 0.5 ), mat4( cx + Math.cos( a ) * 48 * SX, Y + 32, cz + Math.sin( a ) * 48, 0, 0, 0 ), new THREE.Color( 0.02, 0.02, 0.025 ) );
		}
		const rim = new THREE.Mesh( new THREE.TorusGeometry( 36, 0.35, 6, 120 ).rotateX( Math.PI / 2 ).translate( 0, 33.8, 0 ).scale( SX, 1, 1 ), emissiveMaterial( 0xeaf6ff, 10, 0.2 ) );
		rim.userData.noCollide = true;
		g.add( rim );

		// pitch: mown stripes, lit by the floodlights
		const pitchMat = new THREE.MeshStandardNodeMaterial( { roughness: 0.85 } );
		const stripe = step( 0.5, fract( uv().x.mul( 9 ) ) );
		const grass = mix( color( 0.035, 0.1, 0.04 ), color( 0.05, 0.13, 0.05 ), stripe );
		const lines = step( 0.985, fract( uv().x ) ).max( step( uv().x, 0.012 ) ).max( step( 0.985, uv().y ) ).max( step( uv().y, 0.015 ) )
			.max( step( abs01( uv().x.sub( 0.5 ) ), 0.003 ) ).max( step( abs01( length( uv().sub( 0.5 ).mul( vec2( 1.53, 1 ) ) ).sub( 0.14 ) ), 0.006 ) );
		pitchMat.colorNode = mix( grass, color( 0.8, 0.8, 0.8 ), lines );
		pitchMat.emissiveNode = mix( grass.mul( 1.6 ), color( 0.9, 0.9, 0.9 ), lines ).mul( mix( float( 0 ), float( 0.9 ), todU.lamps ) );
		const pitch = new THREE.Mesh( new THREE.PlaneGeometry( 52, 34 ).rotateX( - Math.PI / 2 ).translate( 0, 0.35, 0 ), pitchMat );
		pitch.receiveShadow = true;
		g.add( pitch );

		// floodlight masts on the diagonals, aimed at the centre spot
		const mastMat = steelMaterial( new THREE.Color( 0.12, 0.12, 0.13 ), { rough: 0.5, metal: 0.8, rust: 0 } );
		const lampMat = emissiveMaterial( 0xf2f7ff, 22, 0.05 );
		for ( let k = 0; k < 4; k ++ ) {

			const a = Math.PI / 4 + k * Math.PI / 2;
			const mx = Math.cos( a ) * 47 * SX, mz = Math.sin( a ) * 47;
			const mast = new THREE.Mesh( new THREE.BoxGeometry( 1.6, 52, 1.6 ).translate( 0, 26, 0 ), mastMat );
			mast.position.set( mx, 0, mz ); mast.castShadow = true;
			g.add( mast );
			const head = new THREE.Group(); head.position.set( mx, 52, mz ); // local +Z will face the pitch
			g.add( head );
			head.lookAt( new THREE.Vector3( cx, Y - 20, cz ) );
			const frame = new THREE.Mesh( new THREE.BoxGeometry( 11, 6, 0.8 ), mastMat ); head.add( frame );
			const face = new THREE.Mesh( new THREE.PlaneGeometry( 10, 5 ), lampMat ); face.position.z = 0.45; face.userData.noCollide = true; head.add( face );
			this.beam( new THREE.Vector3( cx + mx, Y + 52, cz + mz ), new THREE.Vector3( cx + mx * 0.15, Y, cz + mz * 0.15 ), 0 );

		}

		// name over the south gate + light spill on the forecourt
		this.sign( 'wide', 7, cx, Y + 13, cz + 48.9 + 0.3, 0, 30, 7.5 );
		this.sign( 'wide', 7, cx, Y + 13, cz - 48.9 - 0.3, Math.PI, 30, 7.5 );
		this.pool( cx, cz + 55, 60, 14, NEON.cyan.clone().multiplyScalar( 0.6 ) );
		this.hotspots.push( { x: cx, y: Y, z: cz + 56, r: 14, rMin: 2, n: 14 }, { x: cx, y: Y, z: cz - 56, r: 14, rMin: 2, n: 10 } );
		this.pool( cx, cz - 55, 60, 14, NEON.violet.clone().multiplyScalar( 0.6 ) );

		// flying-car collision: four slabs round the oval (the bowl stays open to fly into)
		const ox = 48.6 * SX, oz = 48.6, t = 16;
		for ( const [ x0, z0, x1, z1 ] of [ [ - ox, - oz, ox, - oz + t ], [ - ox, oz - t, ox, oz ], [ - ox, - oz, - ox + t, oz ], [ ox - t, - oz, ox, oz ] ] )
			solids.push( new THREE.Box3( new THREE.Vector3( cx + x0, Y, cz + z0 ), new THREE.Vector3( cx + x1, Y + 34, cz + z1 ) ) );
		for ( let k = 0; k < 4; k ++ ) { const a = Math.PI / 4 + k * Math.PI / 2, x = cx + Math.cos( a ) * 47 * SX, z = cz + Math.sin( a ) * 47; solids.push( new THREE.Box3( new THREE.Vector3( x - 6, Y, z - 6 ), new THREE.Vector3( x + 6, Y + 56, z + 6 ) ) ); }

	}

	// ---------------------------------------------------------------- Central Plaza

	private plaza( cx: number, cz: number ) {

		// stone forecourt on the south half (the Spire stands on the north half; built by City)
		const z0 = cz + 4, depth = 54;
		const deck = new THREE.Mesh( new THREE.BoxGeometry( 116, 0.6, depth ).translate( cx, Y + 0.3, z0 + depth / 2 ), scanMaterial( 'granite', { tile: 2.4, level: 0.6, rough: 0.55 } ) );
		deck.receiveShadow = true;
		this.group.add( deck );

		// fountain + standing halo sculpture
		const fz = z0 + depth / 2;
		this.hotspots.push( { x: cx, y: Y + 0.6, z: fz, r: 24, rMin: 17, n: 18 } );
		const water = new THREE.Mesh( new THREE.CircleGeometry( 15, 48 ).rotateX( - Math.PI / 2 ).translate( cx, Y + 0.75, fz ), waterMaterial() );
		water.userData.noCollide = true;
		this.group.add( water );
		const rimStone = new THREE.Mesh( new THREE.TorusGeometry( 15.3, 0.7, 8, 64 ).rotateX( Math.PI / 2 ).translate( cx, Y + 0.8, fz ), scanMaterial( 'granite', { tile: 1.6, level: 0.75, rough: 0.5 } ) );
		this.group.add( rimStone );
		const halo = new THREE.Mesh( new THREE.TorusGeometry( 12, 0.75, 16, 128 ).translate( cx, Y + 15, fz ), emissiveMaterial( 0xcff4ff, 9, 0.35 ) );
		halo.userData.noCollide = true; halo.castShadow = false;
		this.group.add( halo );
		const plinth = new THREE.Mesh( new THREE.CylinderGeometry( 1.6, 2.2, 3.4, 16 ).translate( cx, Y + 1.7, fz ), steelMaterial( new THREE.Color( 0.08, 0.08, 0.09 ), { rough: 0.3, metal: 0.9, rust: 0 } ) );
		this.group.add( plinth );
		this.pool( cx, fz, 46, 46, NEON.cyan.clone().multiplyScalar( 0.55 ), Y + 0.66 );

		// two LED screen walls facing the fountain
		for ( const s of [ - 1, 1 ] ) {

			const x = cx + s * 46;
			const pylon = new THREE.Mesh( new THREE.BoxGeometry( 3, 20, 30 ).translate( x + s * 1.6, Y + 10, fz ), scanMaterial( 'cladding', { tile: 3, level: 0.9, rough: 0.7, metal: 0.4 } ) );
			pylon.castShadow = true;
			this.group.add( pylon );
			const scr = new THREE.Mesh( new THREE.PlaneGeometry( 27, 15 ), hologramMaterial( s < 0 ? faceAd( 91, 205 ) : panelAd( 92, 320, true ), { intensity: 3.2, opacity: 1, solid: true, seed: 50 + s } ) );
			scr.position.set( x - s * 0.1, Y + 11, fz ); scr.rotation.y = - s * Math.PI / 2;
			scr.userData.noCollide = true;
			this.group.add( scr );
			this.pool( x - s * 9, fz, 18, 34, ( s < 0 ? NEON.cyan : NEON.pink ).clone().multiplyScalar( 0.5 ), Y + 0.66 );
			solids.push( new THREE.Box3( new THREE.Vector3( x + s * 1.6 - 2, Y, fz - 15 ), new THREE.Vector3( x + s * 1.6 + 2, Y + 20, fz + 15 ) ) );

		}

		// kiosks and lit bollards round the edge
		for ( let k = 0; k < 6; k ++ ) {

			const x = cx - 40 + k * 16, z = z0 + depth - 6;
			this.buildings.push( { x, z, w: 6, d: 4, h: 3.2, seed: this.rnd() } );
			this.tube( x, Y + 3.3, z + 2.05, 6, 0.12, 0.12, k % 2 ? NEON.amber : NEON.white );

		}
		for ( let k = 0; k < 14; k ++ ) this.tube( cx - 52 + k * 8, Y + 1.1, z0 + 1, 0.25, 1.2, 0.25, NEON.white.clone().multiplyScalar( 0.6 ) );

	}

	// ---------------------------------------------------------------- The Strip (club district)

	private strip( i: number, j: number ) {

		const r = this.rnd;
		const rx = OFF + i * P; // the N-S road between block i and i+1
		const z0 = j * P - 59, z1 = ( j + 1 ) * P + 59, cross = j * P + OFF; // E-W road crossing mid-strip
		const palette: NeonName[] = [ 'pink', 'cyan', 'amber', 'violet', 'green', 'white' ];
		let vk = 0, wk = 0, club = false;
		for ( const side of [ - 1, 1 ] ) {

			let z = z0 + 2;
			while ( z < z1 - 6 ) {

				if ( z > cross - 13 && z < cross + 13 ) { z = cross + 13; continue; }
				const isClub = ! club && side === 1 && z > cross;
				const w = isClub ? 34 : Math.min( 12 + r() * 12, ( z < cross ? cross - 13 : z1 ) - z );
				if ( w < 8 ) { z += 4; continue; }
				const h = isClub ? 24 : 10 + Math.floor( r() * 5 ) * 3.4;
				const d = isClub ? 30 : 20 + r() * 6;
				const fx = rx + side * 11.6; // facade line (back of the sidewalk)
				const bx = fx + side * d / 2, bz = z + w / 2;
				this.buildings.push( { x: bx, z: bz, w: d, d: w, h, seed: r() } );
				const face = fx + side * 0.06, ry = side < 0 ? Math.PI / 2 : - Math.PI / 2; // signs face the road
				const col = NEON[ palette[ Math.floor( r() * palette.length ) ] ];

				if ( isClub ) {

					club = true;
					// club: huge animated screen over a neon entrance arch, searchlights on the roof
					const scr = new THREE.Mesh( new THREE.PlaneGeometry( 26, 12 ), hologramMaterial( panelAd( 77, 300, true ), { intensity: 3.6, opacity: 1, solid: true, seed: 77 } ) );
					scr.position.set( face - side * 0.05, Y + 15, bz ); scr.rotation.y = ry;
					scr.userData.noCollide = true;
					this.group.add( scr );
					this.sign( 'wide', 0, face - side * 0.08, Y + 6.6, bz, ry, 16, 4 ); // NOCTURNE
					for ( const dz of [ - 5, 5 ] ) this.tube( face - side * 0.15, Y + 2.6, bz + dz, 0.16, 5.2, 0.16, NEON.violet );
					this.tube( face - side * 0.15, Y + 5.2, bz, 0.16, 0.16, 10.2, NEON.violet );
					this.pool( rx + side * 4, bz, 20, 26, NEON.violet.clone().multiplyScalar( 0.9 ) );
					this.hotspots.push( { x: rx + side * 9.7, y: Y, z: bz, r: 0, rMin: 0, n: 16, w: 2.2, d: 16 } ); // the queue along the sidewalk
					for ( const dz of [ - 10, 10 ] ) this.beam( new THREE.Vector3( bx, Y + h + 1, bz + dz ), new THREE.Vector3( bx + side * 60, Y + h + 260, bz + dz * 6 ), 1 );

				} else {

					// storefront: neon trim over the shop window, a sign, sometimes a vertical blade sign
					this.tube( face - side * 0.12, Y + 4.1, bz, 0.12, 0.12, w - 1.5, col );
					if ( r() < 0.65 ) this.sign( 'wide', 1 + ( wk ++ % 6 ), face - side * 0.18, Y + 5.6, bz, ry, Math.min( w - 2, 10 ), 2.4 );
					if ( r() < 0.6 ) {

						const sh = 6 + r() * 4;
						this.sign( 'vert', vk ++ % VERT_SIGNS.length, face - side * 1.9, Y + 8 + sh / 2, bz + ( r() - 0.5 ) * ( w - 4 ), ry + Math.PI / 2, 2.2, sh );

					}

					if ( r() < 0.5 ) this.tube( face - side * 0.1, Y + h - 0.6, bz, 0.12, 0.12, w - 0.6, NEON[ palette[ Math.floor( r() * palette.length ) ] ] ); // roofline trim
					this.pool( rx + side * 6.5, bz, 9, w * 0.9, col.clone().multiplyScalar( 0.75 ) );
					this.pool( face - side * 2, bz, 4, w * 0.8, col.clone().multiplyScalar( 0.6 ), Y + 0.32 ); // sidewalk

				}

				solids.push( new THREE.Box3( new THREE.Vector3( bx - d / 2, Y, z ), new THREE.Vector3( bx + d / 2, Y + h, z + w ) ) );
				z += w + 0.6;

			}

		}

		// strings of festoon lights across the street
		for ( let k = 0; k < 9; k ++ ) {

			const z = z0 + 14 + k * ( z1 - z0 - 28 ) / 8;
			if ( Math.abs( z - cross ) < 14 ) continue;
			for ( let q = 0; q < 12; q ++ ) {

				const t = q / 11, x = rx - 11 + t * 22, y = Y + 9 - Math.sin( t * Math.PI ) * 1.4;
				this.tube( x, y, z, 0.22, 0.22, 0.22, k % 2 ? NEON.amber : NEON.white );

			}

		}

	}

	// ---------------------------------------------------------------- finish

	private finish() {

		// district buildings: one instanced box set sharing the city facade material (shop-front style)
		const n = this.buildings.length;
		if ( n ) {

			const box = new THREE.BoxGeometry( 1, 1, 1 ).translate( 0, 0.5, 0 );
			const a = { seed: new Float32Array( n ), shape: new Float32Array( n ), rad: new Float32Array( n ).fill( 1 ), style: new Float32Array( n ).fill( 1 ) };
			const mesh = new THREE.InstancedMesh( box, towerMaterial( { instanced: true } ), n );
			this.buildings.forEach( ( b, k ) => { mesh.setMatrixAt( k, mat4( b.x, Y, b.z, 0, 0, 0, b.w, b.h, b.d ) ); a.seed[ k ] = b.seed; } );
			box.setAttribute( 'aSeed', new THREE.InstancedBufferAttribute( a.seed, 1 ) );
			box.setAttribute( 'aShape', new THREE.InstancedBufferAttribute( a.shape, 1 ) );
			box.setAttribute( 'aRadius', new THREE.InstancedBufferAttribute( a.rad, 1 ) );
			box.setAttribute( 'aStyle', new THREE.InstancedBufferAttribute( a.style, 1 ) );
			mesh.castShadow = true; mesh.receiveShadow = true;
			mesh.computeBoundingSphere();
			this.group.add( mesh );

		}

		const add = ( m: THREE.Mesh | null, order = 0 ) => { if ( ! m ) return; m.userData.noCollide = true; m.renderOrder = order; this.group.add( m ); };
		add( this.signs.mesh( Districts.signMaterial( neonAtlas() ) ) );
		add( this.housings.mesh( steelMaterial( new THREE.Color( 0.07, 0.072, 0.075 ), { rust: 0.12, rough: 0.4, metal: 0.75 } ) ) );
		add( this.tubes.mesh( Districts.tubeMaterial() ) );
		add( this.pools.mesh( Districts.poolMaterial() ), 4 );

	}

	update( t: number ) {

		for ( const b of this.beams ) {

			b.mesh.rotation.set( b.base.x + Math.sin( t * 0.35 + b.phase ) * 0.35, b.base.y, b.base.z + Math.cos( t * 0.27 + b.phase ) * 0.3 );

		}

	}

}

/** |x| for TSL nodes without importing abs twice under another name. */
function abs01( x: any ) { return x.abs(); }
