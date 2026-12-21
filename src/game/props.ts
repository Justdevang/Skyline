/**
 * Mission props: the cargo you actually pick up and carry, and the set dressing at pickup and
 * drop-off spots (a loading bay outside Ferro Works, a garage forecourt, a noodle-bar counter on a
 * roof, a clinic trolley, a rooftop stair hut), plus the parcels scattered for "collect" steps and
 * the floating arrow that marks where to walk.
 *
 * Look: the same photo-scanned PBR sets as the city (painted plate, rust, cladding, precast) with
 * chipped paint, grime and rust from noise; procedural wood grain and cardboard; bevelled edges so
 * corners catch the light; a soft contact shadow under every piece; and warm light pools on the
 * ground under lamps that switch on with the street lights at dusk.
 *
 * All materials sample in OBJECT space (positionLocal / normalLocal), so one set serves both static
 * dressing and carried items (world-space projection would swim on a moving object). They are built
 * once, shared, and warmed with the other mission objects at load.
 *
 * Site frame: origin = the objective spot on the ground, +Z = "back" (away from the road, or away
 * from the landing pad on a roof), X = along the kerb, Y = up. The sidewalk runs from z = -1.2
 * (kerb edge) to z = +1.8 (shop fronts). Nothing stands between the road / pad and the spot, and
 * nothing solid sits within 2 m of it unless it is behind it.
 */
import * as THREE from 'three/webgpu';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { positionLocal, normalLocal, transformNormalToView, color, float, vec3, vec4, mix, smoothstep, sin, texture, uv, normalize, length, time } from 'three/tsl';
import { emissiveMaterial, fbm, noise01, bumpNormal } from '../materials/common';
import { TEX, sampleTriplanar } from '../materials/textures';
import { todU } from '../world/tod';

export type ItemKind = 'noodles' | 'coupling' | 'medcase' | 'folio' | 'drive' | 'logs';
export type SiteKind = 'industrial' | 'garage' | 'kitchen' | 'office' | 'clinic';

/** A carried object: `grip` = height of the handle above the base (where the hand holds it). */
export interface Item { obj: THREE.Group; grip: number }
/** A dressed spot: pieces (direct children of `group`) and where cargo rests (`spot`, child of a piece). */
export interface Site { group: THREE.Group; spot: THREE.Object3D }

// ------------------------------------------------------------------ materials (shared, built once)

const P = positionLocal, N = normalLocal;
type Node = any;
/** An sRGB hex colour as a (linear) shader colour. */
const hex = ( h: number ): Node => color( new THREE.Color( h ) );
/** Measured mean linear luminance of each scanned albedo map (so a scan can act as a brightness / detail mask around 1). */
const SCAN_MEAN: Record<string, number> = { metal: 0.031, rust: 0.271, cladding: 0.04, precast: 0.364 };
/** A scan's albedo as a scalar detail mask with mean ~1 (hue comes from the paint / tint). */
const detail = ( col: Node, set: string, contrast = 1 ): Node => mix( float( 1 ), col.dot( vec3( 1 / 3 ) ).div( SCAN_MEAN[ set ] ?? 0.3 ), contrast ).clamp( 0.35, 1.8 );

/**
 * Painted / bare steel: smooth paint with chipped edges showing bare metal, orange-peel and wipe
 * marks in the roughness, grime, and photo-scanned rust creeping in where the noise says so.
 * (The scanned "metal" set is diamond tread plate: right for a deck, wrong for a drum or a cylinder.)
 */
function paint( c: THREE.ColorRepresentation, o: { rough?: number; metal?: number; wear?: number; rust?: number } = {} ) {

	const m = new THREE.MeshStandardNodeMaterial();
	const wear: Node = smoothstep( 0.66, 0.82, fbm( P.mul( 2.4 ), 4 ) ).mul( o.wear ?? 0.45 );
	const grime: Node = mix( float( 0.74 ), float( 1.0 ), fbm( P.mul( 0.9 ).add( 7.3 ), 3 ) );
	const peel: Node = noise01( P.mul( 38 ) ); // orange-peel / brushing
	const wipe: Node = fbm( vec3( P.x.mul( 1.5 ), P.y.mul( 9 ), P.z.mul( 1.5 ) ).add( 4.4 ), 3 ); // streaks
	const rustAmt = o.rust ?? 0.25;
	const rust: Node = smoothstep( float( 1 - rustAmt ), float( 1.12 - rustAmt ), fbm( P.mul( 1.3 ).add( 3.1 ), 5 ) );
	let col: Node = mix( color( new THREE.Color( c ) ), hex( 0x8c8e90 ), wear ).mul( grime ).mul( mix( 0.94, 1.03, peel ) );
	let rough: Node = mix( float( o.rough ?? 0.45 ), float( 0.3 ), wear ).add( peel.mul( 0.06 ) ).add( wipe.sub( 0.5 ).mul( 0.16 ) );
	let metal: Node = mix( float( o.metal ?? 0.25 ), float( 1 ), wear );
	let nrm: Node = bumpNormal( peel.mul( 0.15 ).add( wear.mul( 0.5 ) ), 0.25 );
	if ( TEX.rust && rustAmt > 0 ) {

		const R = sampleTriplanar( TEX.rust, P, N, 0.7 );
		col = mix( col, R.col, rust ); rough = mix( rough, R.rough, rust ); metal = mix( metal, float( 0.1 ), rust );
		nrm = normalize( mix( nrm, transformNormalToView( R.nrmWorld ), rust ) );

	}
	m.colorNode = col;
	m.roughnessNode = rough.clamp( 0.06, 1 );
	m.metalnessNode = metal;
	m.normalNode = nrm;
	return m;

}

/** Any scanned set, tinted (cladding, precast concrete). */
function scan( set: string, tint: THREE.ColorRepresentation, o: { tile?: number; rough?: number; metal?: number; level?: number } = {} ) {

	const T = TEX[ set ];
	if ( ! T ) return paint( tint, { wear: 0, rust: 0, rough: o.rough ?? 0.7, metal: o.metal ?? 0 } );
	const m = new THREE.MeshStandardNodeMaterial();
	const S = sampleTriplanar( T, P, N, o.tile ?? 1.5 );
	m.colorNode = color( new THREE.Color( tint ) ).mul( detail( S.col, set, 0.8 ) ).mul( o.level ?? 1 ).mul( mix( 0.8, 1.05, fbm( P.mul( 0.5 ), 3 ) ) );
	m.roughnessNode = S.rough.mul( o.rough ?? 1 ).clamp( 0.05, 1 );
	m.metalnessNode = float( o.metal ?? 0 );
	m.normalNode = transformNormalToView( S.nrmWorld );
	return m;

}

/** Sawn timber, grain running along the board's local `axis`; weathered grey in patches. */
function wood( axis: 'x' | 'z' ) {

	const m = new THREE.MeshStandardNodeMaterial();
	const along = axis === 'x' ? P.x : P.z, across = axis === 'x' ? P.z.add( P.y.mul( 0.7 ) ) : P.x.add( P.y.mul( 0.7 ) );
	const warp = fbm( vec3( along.mul( 0.5 ), across.mul( 6 ), 0.3 ), 4 ).mul( 7 );
	const grain = sin( across.mul( 95 ).add( warp ) ).mul( 0.5 ).add( 0.5 ).pow( 3 );
	const fibre = noise01( vec3( along.mul( 2 ), across.mul( 160 ), 1.7 ) );
	const board = noise01( P.mul( 0.7 ).add( 11 ) ); // board-to-board tone
	let col: Node = mix( hex( 0x9a7148 ), hex( 0x5c3f25 ), grain.mul( 0.7 ).add( fibre.mul( 0.25 ) ) ).mul( mix( 0.8, 1.1, board ) );
	col = mix( col, hex( 0x7a746b ), smoothstep( 0.6, 0.85, fbm( P.mul( 0.8 ).add( 5 ), 3 ) ).mul( 0.45 ) ); // sun-greyed
	m.colorNode = col;
	m.roughnessNode = float( 0.78 ).add( grain.mul( 0.12 ) );
	m.metalnessNode = float( 0 );
	m.normalNode = bumpNormal( grain.mul( 0.5 ).add( fibre.mul( 0.5 ) ), 0.35 );
	return m;

}

/** Corrugated board: tone blotches, a faint flute ripple, scuffs. */
function cardboard() {

	const m = new THREE.MeshStandardNodeMaterial();
	const blot = fbm( P.mul( 3 ), 4 );
	m.colorNode = hex( 0xa47c4f ).mul( mix( 0.78, 1.06, blot ) );
	m.roughnessNode = float( 0.9 );
	m.metalnessNode = float( 0 );
	m.normalNode = bumpNormal( sin( P.x.add( P.z ).mul( 140 ) ).mul( 0.15 ).add( noise01( P.mul( 50 ) ).mul( 0.3 ) ), 0.2 );
	return m;

}

/** A printed label / decal (canvas texture) with print grain and dirt. */
function printed( tex: THREE.Texture, rough = 0.6, metal = 0 ) {

	const m = new THREE.MeshStandardNodeMaterial();
	const dirt = mix( float( 0.8 ), float( 1.02 ), fbm( P.mul( 3.5 ), 4 ) );
	m.colorNode = texture( tex, uv() ).rgb.mul( dirt );
	m.roughnessNode = float( rough ).add( noise01( P.mul( 25 ) ).mul( 0.1 ) );
	m.metalnessNode = float( metal );
	m.normalNode = bumpNormal( noise01( P.mul( 60 ) ).mul( 0.25 ), 0.15 );
	return m;

}

/** Moulded plastic / rubber: colour with grime and a fine texture. */
function plastic( c: THREE.ColorRepresentation, rough: number, fine = 0.2 ) {

	const m = new THREE.MeshStandardNodeMaterial();
	m.colorNode = color( new THREE.Color( c ) ).mul( mix( 0.78, 1.02, fbm( P.mul( 2 ).add( 2.2 ), 3 ) ) );
	m.roughnessNode = float( rough ).add( noise01( P.mul( 20 ) ).mul( 0.08 ) );
	m.metalnessNode = float( 0 );
	m.normalNode = bumpNormal( noise01( P.mul( 70 ) ).mul( fine ), 0.2 );
	return m;

}

/** Soft dark ellipse on the ground under a piece (grounds it where the shadow map is too coarse). */
function contactMat() {

	const m = new THREE.MeshBasicNodeMaterial( { transparent: true, depthWrite: false } );
	const d = length( uv().sub( 0.5 ) );
	m.colorNode = vec4( 0, 0, 0, smoothstep( 0.5, 0.12, d ).mul( 0.55 ) );
	m.polygonOffset = true; m.polygonOffsetFactor = - 2; m.polygonOffsetUnits = - 2;
	return m;

}

/** A pool of lamp light on the ground: additive, on only after dusk (with the street lights). */
function poolMat( c: THREE.ColorRepresentation, strength: number ) {

	const m = new THREE.MeshBasicNodeMaterial( { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending } );
	const d = length( uv().sub( 0.5 ) );
	const fall = smoothstep( 0.5, 0.0, d ).pow( 1.8 );
	m.colorNode = vec4( color( new THREE.Color( c ) ).mul( fall ).mul( strength ).mul( todU.lamps ), 1 );
	m.polygonOffset = true; m.polygonOffsetFactor = - 3; m.polygonOffsetUnits = - 3;
	return m;

}

/** A small canvas texture (labels, stencils, hazard stripes). */
function canvasTex( w: number, h: number, draw: ( g: CanvasRenderingContext2D, w: number, h: number ) => void ) {

	const c = document.createElement( 'canvas' );
	c.width = w; c.height = h;
	draw( c.getContext( '2d' )!, w, h );
	const t = new THREE.CanvasTexture( c );
	t.colorSpace = THREE.SRGBColorSpace;
	t.anisotropy = 8;
	return t;

}

let M: ReturnType<typeof makeMaterials> | null = null;
const mats = () => M ??= makeMaterials();

function makeMaterials() {

	const hazard = canvasTex( 512, 128, ( g, w, h ) => {

		g.fillStyle = '#d9a114'; g.fillRect( 0, 0, w, h );
		g.fillStyle = '#151515';
		for ( let x = - h; x < w + h; x += 96 ) { g.beginPath(); g.moveTo( x, h ); g.lineTo( x + 48, h ); g.lineTo( x + 48 + h, 0 ); g.lineTo( x + h, 0 ); g.fill(); }

	} );
	const cross = canvasTex( 256, 256, ( g, w, h ) => {

		g.fillStyle = '#eceff1'; g.fillRect( 0, 0, w, h );
		g.fillStyle = '#c8202a'; g.fillRect( w * 0.38, h * 0.16, w * 0.24, h * 0.68 ); g.fillRect( w * 0.16, h * 0.38, w * 0.68, h * 0.24 );

	} );
	const label = ( bg: string, fg: string, text: string, sub = '' ) => canvasTex( 512, 256, ( g, w, h ) => {

		g.fillStyle = bg; g.fillRect( 0, 0, w, h );
		g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle';
		// shrink each line until it fits with a margin (stencils sit on faces narrower than the canvas aspect)
		const fit = ( t: string, px: number, weight: number, y: number ) => {

			let f = px;
			do { g.font = `${weight} ${f}px Inter, Arial, sans-serif`; f -= 4; } while ( g.measureText( t ).width > w * 0.84 && f > 12 );
			g.fillText( t, w / 2, y );

		};
		fit( text, sub ? 92 : 108, 700, sub ? h * 0.4 : h / 2 );
		if ( sub ) fit( sub, 46, 600, h * 0.76 );

	} );
	const parcel = canvasTex( 256, 256, ( g, w, h ) => {

		g.fillStyle = '#a7804f'; g.fillRect( 0, 0, w, h );
		g.fillStyle = '#c7a878'; g.fillRect( w * 0.42, 0, w * 0.16, h ); // tape
		g.fillStyle = '#f0f0ea'; g.fillRect( w * 0.08, h * 0.6, w * 0.3, h * 0.28 ); // shipping label
		g.fillStyle = '#222'; for ( let k = 0; k < 5; k ++ ) g.fillRect( w * 0.1, h * ( 0.63 + k * 0.045 ), w * ( 0.24 - k * 0.025 ), 4 );
		for ( let k = 0; k < 18; k ++ ) g.fillRect( w * ( 0.1 + k * 0.012 ), h * 0.83, 2 + ( k % 3 ), h * 0.04 ); // barcode

	} );

	return {
		woodX: wood( 'x' ), woodZ: wood( 'z' ),
		cardboard: cardboard(),
		parcel: printed( parcel, 0.88 ),
		yellow: paint( 0xc9930f, { wear: 0.6, rust: 0.18 } ),
		blue: paint( 0x1f4a78, { wear: 0.4, rust: 0.3 } ),
		red: paint( 0x8f211b, { wear: 0.35, rust: 0.12, rough: 0.35 } ),
		steel: paint( 0x5c6168, { metal: 0.85, rough: 0.38, wear: 0.2, rust: 0.15 } ),
		stainless: paint( 0xb9bdc2, { metal: 1, rough: 0.2, wear: 0, rust: 0 } ),
		rubber: plastic( 0x121314, 0.88, 0.35 ),
		orange: plastic( 0xd44f17, 0.55 ),
		crate: plastic( 0x24508a, 0.5, 0.3 ),
		white: plastic( 0xdfe3e6, 0.38, 0.1 ),
		cladding: scan( 'cladding', 0x9aa0a8, { tile: 2, metal: 0.35, rough: 0.8 } ),
		precast: scan( 'precast', 0xb4b0a8, { tile: 1.2 } ),
		glass: new THREE.MeshStandardNodeMaterial( { color: 0x0a0d10, roughness: 0.04, metalness: 0.3 } ),
		green: paint( 0x2a6236, { wear: 0.3, rust: 0, rough: 0.4 } ),
		leaf: plastic( 0x2f5a2a, 0.75, 0.5 ),
		leather: plastic( 0x1c1916, 0.5, 0.45 ),
		gold: paint( 0xc9a046, { metal: 1, rough: 0.28, wear: 0, rust: 0 } ),
		hazard: printed( hazard, 0.5, 0.2 ),
		cross: printed( cross, 0.4 ),
		bag: printed( label( '#a9241d', '#fff1e2', 'DOCKSIDE', 'NOODLE BAR · HOT' ), 0.72 ),
		ferro: printed( label( '#93704a', '#24180c', 'FERRO WORKS', 'HANDLE WITH CARE' ), 0.88 ),
		saltline: printed( label( '#1c3c62', '#f1f4f7', 'SALTLINE', 'GARAGE · DELIVERIES' ), 0.45 ),
		takeaway: printed( label( '#efeae0', '#a9241d', 'NOODLES' ), 0.6 ),
		lamp: emissiveMaterial( 0xfff0d2, 16, 0.15 ),
		lantern: emissiveMaterial( 0xff4a26, 6, 0.35 ),
		led: emissiveMaterial( 0x37e8ff, 8, 1 ),
		ledGreen: emissiveMaterial( 0x38ff86, 8, 1 ),
		screen: emissiveMaterial( 0x4fd4ff, 2.2, 1 ),
		contact: contactMat(),
		poolWarm: poolMat( 0xffd9a0, 0.55 ),
		poolRed: poolMat( 0xff5a30, 0.35 ),
		poolCool: poolMat( 0xbfe8ff, 0.3 ),
		// white-cyan: reads against the amber objective beam it floats in
		arrow: ( () => { const a = new THREE.MeshBasicNodeMaterial(); a.colorNode = color( 0.75, 0.95, 1.0 ).mul( sin( time.mul( 4 ) ).mul( 0.3 ).add( 2.2 ) ); return a; } )()
	};

}

// ------------------------------------------------------------------ geometry helpers

type Mat = THREE.Material;
const shadow = ( m: THREE.Mesh ) => { m.castShadow = true; m.receiveShadow = true; return m; };

/** Box with its base at y (centre x, z). Bevelled edges unless it carries a per-face material array. */
function box( w: number, h: number, d: number, m: Mat | Mat[], x = 0, y = 0, z = 0 ) {

	const r = Math.min( 0.025, Math.min( w, h, d ) * 0.18 );
	const geo = Array.isArray( m ) || r < 0.004 ? new THREE.BoxGeometry( w, h, d ) : new RoundedBoxGeometry( w, h, d, 2, r );
	const o = shadow( new THREE.Mesh( geo, m ) );
	o.position.set( x, y + h / 2, z );
	return o;

}

/** Upright cylinder with its base at y. */
function cyl( r: number, h: number, m: Mat, x = 0, y = 0, z = 0, seg = 20, rTop = r ) {

	const o = shadow( new THREE.Mesh( new THREE.CylinderGeometry( rTop, r, h, seg ), m ) );
	o.position.set( x, y + h / 2, z );
	return o;

}

/** Bar from a to b (thin frames, handles, legs). */
function bar( a: THREE.Vector3, b: THREE.Vector3, r: number, m: Mat ) {

	const d = b.clone().sub( a );
	const o = shadow( new THREE.Mesh( new THREE.CylinderGeometry( r, r, d.length(), 10 ), m ) );
	o.position.copy( a ).addScaledVector( d, 0.5 );
	o.quaternion.setFromUnitVectors( new THREE.Vector3( 0, 1, 0 ), d.normalize() );
	return o;

}

const V = ( x: number, y: number, z: number ) => new THREE.Vector3( x, y, z );

/** A carry handle: an arch over the top, `w` wide, at height y. */
function handle( w: number, y: number, m: Mat, rise = 0.07 ) {

	const g = new THREE.Group();
	g.add( bar( V( - w / 2, y, 0 ), V( - w / 2, y + rise, 0 ), 0.012, m ), bar( V( w / 2, y, 0 ), V( w / 2, y + rise, 0 ), 0.012, m ), bar( V( - w / 2, y + rise, 0 ), V( w / 2, y + rise, 0 ), 0.016, m ) );
	return g;

}

/** A flat ground decal in the xz plane (contact shadow, light pool), y just above the base. */
function decal( m: Mat, w: number, d: number, x = 0, z = 0, y = 0.012 ) {

	const o = new THREE.Mesh( new THREE.PlaneGeometry( w, d ).rotateX( - Math.PI / 2 ), m );
	o.position.set( x, y, z ); o.renderOrder = 1;
	o.userData.decal = true;
	return o;

}

/** World bounds of a piece's real geometry (ground decals left out). */
export function solidBox( o: THREE.Object3D, out = new THREE.Box3() ) {

	out.makeEmpty();
	o.updateWorldMatrix( true, true );
	o.traverse( ( k ) => {

		const mesh = k as THREE.Mesh;
		if ( ! mesh.isMesh || mesh.userData.decal ) return;
		mesh.geometry.computeBoundingBox();
		out.union( _bb.copy( mesh.geometry.boundingBox! ).applyMatrix4( mesh.matrixWorld ) );

	} );
	return out;

}
const _bb = new THREE.Box3();

/** One piece of a site: `solid` pieces get a collider (unless it would block the spot). */
function piece( o: THREE.Object3D, solid = true ) { o.userData.solid = solid; return o; }
const group = ( ...kids: THREE.Object3D[] ) => { const g = new THREE.Group(); kids.forEach( ( k ) => g.add( k ) ); return g; };

/** Put a soft contact shadow under each piece of `g` (in the piece's own frame, so it follows it). */
function addContactShadows( g: THREE.Group ) {

	const m = mats();
	g.updateMatrixWorld( true );
	const b = new THREE.Box3(), c = new THREE.Vector3(), s = new THREE.Vector3();
	for ( const p of g.children ) {

		solidBox( p, b ); b.getCenter( c ); b.getSize( s );
		if ( s.x * s.z < 0.02 ) continue;
		const sh = decal( m.contact, s.x * 1.35 + 0.2, s.z * 1.35 + 0.2 );
		// the box is in the site frame: undo the piece's own yaw so the decal lines up with it
		const local = p.worldToLocal( c.clone().setY( 0 ) );
		sh.position.set( local.x, 0.008 - p.position.y, local.z );
		sh.rotation.y = - p.rotation.y; // decal sized in the site frame, so cancel the piece's yaw
		p.add( sh );

	}

}

// ------------------------------------------------------------------ cargo items (origin = base centre, X = long side)

export function buildItem( kind: ItemKind ): Item {

	const m = mats();
	const g = new THREE.Group();
	let grip = 0.3;
	switch ( kind ) {

		case 'noodles': { // insulated delivery bag, strap handles

			g.add( box( 0.44, 0.34, 0.32, [ m.bag, m.bag, m.rubber, m.rubber, m.bag, m.bag ] ) );
			g.add( box( 0.45, 0.03, 0.33, m.rubber, 0, 0.33 ) ); // zip lid
			g.add( handle( 0.2, 0.36, m.rubber, 0.09 ) );
			grip = 0.45;
			break;

		}
		case 'coupling': { // steel coupling in a yellow carry cage

			const can = shadow( new THREE.Mesh( new THREE.CylinderGeometry( 0.13, 0.13, 0.42, 28 ).rotateZ( Math.PI / 2 ), m.steel ) );
			can.position.y = 0.24; g.add( can );
			for ( const x of [ - 0.2, 0.2 ] ) {

				const f = shadow( new THREE.Mesh( new THREE.CylinderGeometry( 0.17, 0.17, 0.04, 28 ).rotateZ( Math.PI / 2 ), m.stainless ) ); f.position.set( x, 0.24, 0 ); g.add( f );
				for ( let k = 0; k < 6; k ++ ) { const a = k / 6 * Math.PI * 2; const bolt = shadow( new THREE.Mesh( new THREE.CylinderGeometry( 0.012, 0.012, 0.05, 6 ).rotateZ( Math.PI / 2 ), m.steel ) ); bolt.position.set( x, 0.24 + Math.cos( a ) * 0.145, Math.sin( a ) * 0.145 ); g.add( bolt ); }

			}
			const band = shadow( new THREE.Mesh( new THREE.CylinderGeometry( 0.135, 0.135, 0.12, 28 ).rotateZ( Math.PI / 2 ), m.hazard ) ); band.position.y = 0.24; g.add( band );
			for ( const x of [ - 0.24, 0.24 ] ) for ( const z of [ - 0.19, 0.19 ] ) g.add( bar( V( x, 0, z ), V( x, 0.46, z ), 0.016, m.yellow ) );
			for ( const z of [ - 0.19, 0.19 ] ) { g.add( bar( V( - 0.26, 0.02, z ), V( 0.26, 0.02, z ), 0.02, m.yellow ) ); g.add( bar( V( - 0.24, 0.46, z ), V( 0.24, 0.46, z ), 0.016, m.yellow ) ); }
			for ( const x of [ - 0.24, 0.24 ] ) g.add( bar( V( x, 0.46, - 0.19 ), V( x, 0.46, 0.19 ), 0.016, m.yellow ) );
			g.add( handle( 0.22, 0.46, m.rubber, 0.08 ) );
			g.add( box( 0.06, 0.03, 0.01, m.ledGreen, 0, 0.3, 0.192 ) ); // status lamp
			grip = 0.55;
			break;

		}
		case 'medcase': { // organ transport case

			g.add( box( 0.5, 0.34, 0.2, m.white ) );
			for ( const z of [ - 0.101, 0.101 ] ) { const c = new THREE.Mesh( new THREE.PlaneGeometry( 0.14, 0.14 ), m.cross ); c.position.set( - 0.1, 0.18, z ); if ( z < 0 ) c.rotation.y = Math.PI; g.add( c ); }
			g.add( box( 0.12, 0.025, 0.01, m.led, 0.13, 0.22, 0.101 ) ); // cooling status
			g.add( box( 0.51, 0.02, 0.21, m.rubber, 0, 0.165 ) ); // seal line
			for ( const x of [ - 0.2, 0.2 ] ) g.add( box( 0.05, 0.04, 0.012, m.stainless, x, 0.3, 0.104 ) ); // latches
			g.add( handle( 0.18, 0.34, m.rubber, 0.07 ) );
			grip = 0.42;
			break;

		}
		case 'folio': { // sealed bid portfolio

			g.add( box( 0.38, 0.28, 0.05, m.leather ) );
			const seal = shadow( new THREE.Mesh( new THREE.CylinderGeometry( 0.03, 0.03, 0.008, 20 ).rotateX( Math.PI / 2 ), m.gold ) );
			seal.position.set( 0, 0.15, 0.028 ); g.add( seal );
			g.add( handle( 0.12, 0.28, m.leather, 0.05 ) );
			grip = 0.33;
			break;

		}
		case 'drive': {

			g.add( box( 0.13, 0.08, 0.035, m.steel ) );
			g.add( box( 0.03, 0.012, 0.005, m.ledGreen, 0.035, 0.055, 0.019 ) );
			grip = 0.04;
			break;

		}
		case 'logs': { // rugged data slate

			g.add( box( 0.28, 0.2, 0.03, m.rubber ) );
			const s = new THREE.Mesh( new THREE.PlaneGeometry( 0.22, 0.14 ), m.screen ); s.position.set( 0, 0.1, 0.0155 ); g.add( s );
			grip = 0.1;
			break;

		}

	}
	return { obj: g, grip };

}

/** A small heap of fallen parcels (a "collect" pickup), base at y = 0. */
export function buildParcels( seed: number ): THREE.Group {

	const m = mats();
	const g = new THREE.Group();
	let s = seed * 9301 + 49297;
	const r = () => ( ( s = ( s * 9301 + 49297 ) % 233280 ) / 233280 );
	const n = 3 + Math.floor( r() * 2 );
	for ( let k = 0; k < n; k ++ ) {

		const w = 0.35 + r() * 0.3, h = 0.2 + r() * 0.25, d = 0.3 + r() * 0.25;
		const b = box( w, h, d, [ m.cardboard, m.cardboard, m.parcel, m.cardboard, m.parcel, m.cardboard ], ( r() - 0.5 ) * 1.6, 0, ( r() - 0.5 ) * 1.6 );
		b.rotation.y = r() * Math.PI;
		if ( r() < 0.4 ) { b.rotation.z = ( r() - 0.5 ) * 0.5; b.position.y += 0.03; } // landed askew
		g.add( b );

	}
	g.add( decal( m.contact, 2.6, 2.6 ) );
	return g;

}

/** The "walk here" marker: a slowly turning arrow pointing down (bobbing is done by the caller). */
export function buildArrow(): THREE.Group {

	const m = mats();
	const head = new THREE.Mesh( new THREE.ConeGeometry( 0.26, 0.42, 24 ).rotateX( Math.PI ), m.arrow );
	const shaft = new THREE.Mesh( new THREE.CylinderGeometry( 0.08, 0.08, 0.38, 16 ), m.arrow );
	head.position.y = 0.21; shaft.position.y = 0.6;
	const g = group( head, shaft );
	g.traverse( ( o ) => { o.castShadow = false; } );
	return g;

}

// ------------------------------------------------------------------ sites

function pallet() {

	const m = mats();
	const g = new THREE.Group();
	for ( const z of [ - 0.45, 0, 0.45 ] ) g.add( box( 1.2, 0.1, 0.1, m.woodX, 0, 0, z ) ); // runners
	for ( let k = 0; k < 7; k ++ ) g.add( box( 0.14, 0.025, 1.0, m.woodZ, - 0.51 + k * 0.17, 0.1 ) ); // deck boards
	return g;

}

function drum( m: Mat, x: number, z: number ) {

	const mm = mats();
	const g = group( cyl( 0.29, 0.88, m, 0, 0, 0, 28 ) );
	for ( const y of [ 0.29, 0.59 ] ) g.add( cyl( 0.3, 0.025, mm.steel, 0, y, 0, 28 ) ); // rolling hoops
	g.add( cyl( 0.296, 0.03, mm.steel, 0, 0.86, 0, 28 ) ); // top rim
	g.add( cyl( 0.04, 0.02, mm.steel, 0.15, 0.88, 0.05, 10 ) ); // bung
	g.position.set( x, 0, z );
	return piece( g );

}

function cone( x: number, z: number ) {

	const m = mats();
	const g = group( box( 0.36, 0.03, 0.36, m.rubber ), cyl( 0.15, 0.68, m.orange, 0, 0.03, 0, 20, 0.025 ), cyl( 0.112, 0.1, m.white, 0, 0.3, 0, 20, 0.09 ) );
	g.position.set( x, 0, z );
	return piece( g, false );

}

function tyres( n: number, x: number, z: number ) {

	const m = mats();
	const g = new THREE.Group();
	for ( let k = 0; k < n; k ++ ) {

		const t = shadow( new THREE.Mesh( new THREE.TorusGeometry( 0.27, 0.11, 14, 32 ).rotateX( Math.PI / 2 ), m.rubber ) );
		t.position.set( ( k % 2 ) * 0.03, 0.11 + k * 0.22, 0 ); t.rotation.y = k;
		g.add( t );

	}
	g.position.set( x, 0, z );
	return piece( g );

}

/** Work light on a tripod, head tilted toward the spot, with its pool of light on the ground. */
function workLight( x: number, z: number ) {

	const m = mats();
	const g = new THREE.Group();
	for ( let k = 0; k < 3; k ++ ) { const a = k * Math.PI * 2 / 3; g.add( bar( V( Math.cos( a ) * 0.35, 0, Math.sin( a ) * 0.35 ), V( 0, 1.0, 0 ), 0.014, m.rubber ) ); }
	g.add( bar( V( 0, 1.0, 0 ), V( 0, 1.75, 0 ), 0.018, m.steel ) );
	const head = group( box( 0.32, 0.22, 0.1, m.yellow ), box( 0.27, 0.17, 0.01, m.lamp, 0, 0.025, - 0.05 ) );
	head.position.set( 0, 1.66, 0 ); head.rotation.x = 0.45; head.rotation.y = Math.PI;
	g.add( head );
	g.add( decal( m.poolWarm, 3.4, 4.6, 0, 1.9, 0.02 ) ); // lit patch reaching the spot
	g.position.set( x, 0, z );
	g.lookAt( 0, 0, 0 ); g.rotation.x = 0; g.rotation.z = 0; // face the spot
	return piece( g, false );

}

/** A-frame sign / barrier: a panel with material `face` on two splayed legs. */
function aFrame( face: Mat, w: number, h: number, x: number, z: number, rotY = 0 ) {

	const m = mats();
	const g = new THREE.Group();
	for ( const s of [ - 1, 1 ] ) {

		const p = new THREE.Group();
		const panel = shadow( new THREE.Mesh( new THREE.BoxGeometry( w, h, 0.03 ), [ m.rubber, m.rubber, m.rubber, m.rubber, face, face ] ) );
		panel.position.y = h / 2;
		p.add( panel );
		p.rotation.x = s * 0.2; p.position.z = s * Math.sin( 0.2 ) * h / 2;
		g.add( p );

	}
	g.position.set( x, 0, z ); g.rotation.y = rotY;
	return piece( g );

}

export function buildSite( kind: SiteKind ): Site {

	const m = mats();
	const g = new THREE.Group();
	const spot = new THREE.Object3D();
	const add = ( ...o: THREE.Object3D[] ) => o.forEach( ( k ) => g.add( k ) );

	switch ( kind ) {

		case 'industrial': { // loading bay on the sidewalk outside Ferro Works

			const p0 = piece( pallet(), false ); spot.position.y = 0.125; p0.add( spot ); add( p0 );
			// a stacked load: pallets with a stencilled crate on top
			const stack = piece( group( pallet(), ( () => { const p = pallet(); p.position.y = 0.125; return p; } )() ) );
			stack.add( box( 1.0, 0.8, 0.8, [ m.ferro, m.ferro, m.woodX, m.woodX, m.ferro, m.ferro ], 0, 0.25 ) );
			stack.position.set( - 2.7, 0, 1.0 ); stack.rotation.y = Math.PI / 2;
			add( stack );
			const crates = piece( group( box( 0.9, 0.7, 0.9, m.woodX ), box( 0.6, 0.5, 0.6, m.cardboard, 0.05, 0.7, 0 ) ) );
			crates.position.set( 2.6, 0, 1.1 ); add( crates );
			add( drum( m.blue, - 4.3, 1.1 ), drum( m.blue, - 4.95, 0.5 ), drum( m.red, - 4.2, 0.25 ) );
			add( cone( - 3.4, - 0.95 ), cone( 3.4, - 0.95 ) ); // loading-zone ends, clear of the walk-in
			add( aFrame( m.hazard, 1.3, 0.9, 4.5, 0.3, Math.PI / 2 ) );
			add( workLight( - 1.9, 1.6 ) );
			break;

		}
		case 'garage': { // forecourt of Saltline Garage: an empty pallet waits for the delivery

			const p0 = piece( pallet(), false ); spot.position.y = 0.125; p0.add( spot ); add( p0 );
			add( tyres( 4, - 2.5, 1.2 ), tyres( 3, - 3.2, 0.5 ), tyres( 2, - 3.4, 1.4 ) );
			const chest = piece( group( box( 0.75, 1.0, 0.48, m.red ), ...[ 0.2, 0.4, 0.6, 0.8 ].map( ( y ) => box( 0.6, 0.02, 0.012, m.stainless, 0, y, - 0.245 ) ), ...[ 0.08, 0.68 ].map( ( x ) => cyl( 0.04, 0.05, m.rubber, x - 0.37, - 0.01, 0, 10 ) ) ) );
			chest.position.set( 2.5, 0, 1.35 ); add( chest );
			add( drum( m.steel, 3.5, 1.3 ) );
			add( cone( - 3.0, - 0.95 ), cone( 3.0, - 0.95 ) );
			add( aFrame( m.saltline, 0.8, 0.95, - 4.2, - 0.3, 0 ) );
			add( workLight( 1.9, 1.7 ) );
			break;

		}
		case 'kitchen': { // the noodle bar's roof hatch: a steel counter with the order on it

			const counter = piece( group(
				box( 1.8, 0.04, 0.62, m.stainless, 0, 0.88 ),
				box( 1.74, 0.02, 0.56, m.stainless, 0, 0.3 ), // shelf
				...[ [ - 0.85, - 0.27 ], [ 0.85, - 0.27 ], [ - 0.85, 0.27 ], [ 0.85, 0.27 ] ].map( ( [ x, z ] ) => box( 0.04, 0.88, 0.04, m.stainless, x, 0, z ) )
			) );
			counter.position.set( 0, 0, 1.1 );
			spot.position.set( - 0.25, 0.92, 0 ); counter.add( spot );
			// stacks of takeaway boxes, more under the shelf
			for ( const [ x, y, n ] of [ [ 0.45, 0.92, 4 ], [ 0.72, 0.92, 3 ], [ - 0.6, 0.32, 3 ], [ 0.5, 0.32, 2 ] ] ) for ( let k = 0; k < n; k ++ ) {

				const b = box( 0.16, 0.1, 0.16, [ m.takeaway, m.takeaway, m.white, m.white, m.takeaway, m.takeaway ], x, y + k * 0.1, 0.02 * ( k % 2 ) );
				b.rotation.y = 0.15 * ( k % 2 ); counter.add( b );

			}
			add( counter );
			// lantern frame behind the counter
			const frame = piece( group( bar( V( - 1.0, 0, 0 ), V( - 1.0, 2.3, 0 ), 0.03, m.rubber ), bar( V( 1.0, 0, 0 ), V( 1.0, 2.3, 0 ), 0.03, m.rubber ), bar( V( - 1.05, 2.3, 0 ), V( 1.05, 2.3, 0 ), 0.03, m.rubber ) ), false );
			for ( const x of [ - 0.5, 0.15, 0.7 ] ) { frame.add( bar( V( x, 2.3, 0 ), V( x, 2.05, 0 ), 0.006, m.rubber ) ); const l = shadow( new THREE.Mesh( new THREE.SphereGeometry( 0.17, 18, 12 ).scale( 1, 1.25, 1 ), m.lantern ) ); l.position.set( x, 1.86, 0 ); frame.add( l ); }
			frame.add( decal( m.poolRed, 3.4, 2.6, 0, - 0.6, 0.02 ) );
			frame.position.set( 0, 0, 1.6 ); add( frame );
			const gas = piece( group( cyl( 0.16, 0.85, m.stainless, 0, 0, 0, 20 ), cyl( 0.04, 0.12, m.steel, 0, 0.85, 0, 10 ) ) );
			gas.position.set( 1.45, 0, 1.45 ); add( gas );
			const crate = piece( group( box( 0.55, 0.32, 0.4, m.crate ), box( 0.55, 0.32, 0.4, m.crate, 0, 0.32 ) ) );
			crate.position.set( - 1.5, 0, 1.25 ); crate.rotation.y = 0.2; add( crate );
			break;

		}
		case 'office': { // rooftop stair hut: the door the client meets you at

			const hut = piece( group(
				box( 2.8, 2.6, 2.2, m.cladding ),
				box( 2.95, 0.12, 2.35, m.steel, 0, 2.6 ), // roof cap
				box( 1.0, 2.1, 0.03, m.glass, 0, 0, - 1.11 ), // door
				box( 1.08, 0.04, 0.04, m.led, 0, 2.12, - 1.12 ), // lit door head
				box( 0.36, 0.1, 0.14, m.lamp, 0, 2.3, - 1.15 ), // wall lamp
				box( 0.12, 0.18, 0.03, m.steel, 0.68, 1.2, - 1.12 ), // intercom
				box( 0.05, 0.03, 0.01, m.ledGreen, 0.68, 1.25, - 1.14 ),
				decal( m.poolWarm, 3.2, 2.6, 0, - 2.3, 0.02 )
			) );
			hut.position.set( 0, 0, 3.3 ); add( hut );
			const bench = piece( group( box( 0.9, 0.06, 0.42, m.woodX, 0, 0.42 ), box( 0.06, 0.42, 0.38, m.steel, - 0.4 ), box( 0.06, 0.42, 0.38, m.steel, 0.4 ) ) );
			bench.position.set( 1.1, 0, 1.4 );
			spot.position.set( 0, 0.48, 0 ); bench.add( spot );
			add( bench );
			const planter = piece( group( box( 0.95, 0.48, 0.5, m.precast ), ...[ - 0.25, 0.1, 0.3 ].map( ( x, k ) => { const s = shadow( new THREE.Mesh( new THREE.IcosahedronGeometry( 0.26 + k * 0.03, 2 ), m.leaf ) ); s.position.set( x, 0.62 + k * 0.04, 0 ); return s; } ) ) );
			planter.position.set( - 1.2, 0, 1.45 ); add( planter );
			break;

		}
		case 'clinic': { // medical trolley, oxygen bottles and a lit red-cross stand

			const trolley = piece( group(
				box( 0.95, 0.04, 0.58, m.white, 0, 0.86 ),
				box( 0.9, 0.02, 0.52, m.stainless, 0, 0.3 ),
				...[ [ - 0.43, - 0.25 ], [ 0.43, - 0.25 ], [ - 0.43, 0.25 ], [ 0.43, 0.25 ] ].flatMap( ( [ x, z ] ) => [ box( 0.03, 0.78, 0.03, m.stainless, x, 0.08, z ), cyl( 0.05, 0.08, m.rubber, x, 0, z, 12 ) ] ),
				bar( V( - 0.48, 0.9, - 0.25 ), V( - 0.48, 0.9, 0.25 ), 0.015, m.stainless ) // push bar
			) );
			trolley.position.set( 0, 0, 1.0 );
			spot.position.set( 0.05, 0.9, 0 ); trolley.add( spot );
			add( trolley );
			const o2 = piece( group( ...[ - 0.14, 0.14 ].flatMap( ( x ) => [ cyl( 0.11, 1.0, m.green, x, 0, 0, 20 ), cyl( 0.112, 0.14, m.white, x, 0.9, 0, 20, 0.07 ), cyl( 0.025, 0.08, m.steel, x, 1.04, 0, 10 ) ] ), box( 0.5, 0.05, 0.26, m.steel, 0, 0, 0 ) ) );
			o2.position.set( 1.3, 0, 1.4 ); add( o2 );
			const sign = piece( group( bar( V( 0, 0, 0 ), V( 0, 1.5, 0 ), 0.025, m.stainless ), box( 0.5, 0.04, 0.5, m.steel ), box( 0.62, 0.62, 0.05, m.white, 0, 1.45 ) ) );
			const face = new THREE.Mesh( new THREE.PlaneGeometry( 0.56, 0.56 ), m.cross ); face.position.set( 0, 1.76, - 0.03 ); face.rotation.y = Math.PI; sign.add( face );
			sign.add( box( 0.62, 0.03, 0.03, m.led, 0, 2.07, 0 ) );
			sign.add( decal( m.poolCool, 2.2, 2.2, 0, - 0.5, 0.02 ) );
			sign.position.set( - 1.4, 0, 1.45 ); add( sign );
			break;

		}

	}

	addContactShadows( g );
	return { group: g, spot };

}

/** One of everything, for the shader warm-up at load. */
export function propWarmup(): THREE.Object3D[] {

	const items: ItemKind[] = [ 'noodles', 'coupling', 'medcase', 'folio', 'drive', 'logs' ];
	const sites: SiteKind[] = [ 'industrial', 'garage', 'kitchen', 'office', 'clinic' ];
	return [ ...items.map( ( k ) => buildItem( k ).obj ), ...sites.map( ( k ) => buildSite( k ).group ), buildParcels( 1 ), buildArrow() ];

}
