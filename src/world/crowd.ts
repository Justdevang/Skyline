/**
 * Street crowds: hundreds of pedestrians for a handful of draw calls.
 *
 * Build (once, at load, from the player's own character):
 *  - Hair, eyes, brows, teeth and backpack are dropped; everyone gets a knitted cap instead
 *    (hair cards don't survive simplification).
 *  - Each part is simplified with meshoptimizer into two levels of detail (~3.5k and ~900 vertices).
 *  - The texture colour under every kept vertex becomes a vertex colour, so one material covers the
 *    whole body; a part id lets each pedestrian recolour jacket, trousers, shoes and cap.
 *  - The Walk and Idle clips are played on a hidden clone and every vertex position / normal is
 *    baked into float textures (vertex animation textures, one row per frame).
 * Draw: one instanced mesh per LOD. The vertex shader reads the baked pose for its frame (blending
 * two frames), turns it to the pedestrian's heading and moves it to their spot.
 * Simulate (CPU, per frame): walkers follow the sidewalks of the road grid, cross or turn at
 * intersections, step aside for the player and the car; idle groups stand at the club queue,
 * the fountain and the arena gates. Walkers far from the player are recycled near them.
 */
import * as THREE from 'three/webgpu';
import {
	attribute, vertexIndex, textureLoad, ivec2, int, float, vec3, fract, floor, mod, mix, cos, sin, step, abs, dot,
	varying, transformNormalToView, normalize, smoothstep
} from 'three/tsl';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { MeshoptSimplifier } from 'meshoptimizer';
import { STREET_Y } from './layout';
import { ROAD_X, ROAD_Z } from './streets';
import { todU } from './tod';
import { mulberry } from '../materials/hologram';

type Hotspot = { x: number; y: number; z: number; r: number; rMin: number; n: number; w?: number; d?: number };

/** kept parts → part id used for recolouring (0 skin, 1 jacket, 2 trousers, 3 shoes, 4 gloves, 5 cap) */
const PARTS: Record<string, number> = { M_Skin1001: 0, M_Skin1002: 0, M_Skin1003: 0, M_Jacket: 1, M_Jeans: 2, M_Shoes: 3, M_Gloves: 4 };
const LODS = [ 0.16, 0.045 ]; // fraction of each part's triangles kept
const FW = 24, FI = 32, FR = 20; // baked frames: walk cycle, idle cycle, run cycle
// texture rows: walk [0, FW) · idle [FW, FW+FI) · run [FW+FI, FW+FI+FR) · mean walk pose · mean run pose
const R_IDLE = FW, R_RUN = FW + FI, R_MEAN = FW + FI + FR;
const STRIDE = 1.45; // metres per walk cycle at normal pace
const RUN_STRIDE = 2.5; // metres per run cycle
const _v = new THREE.Vector3();

// neutral, believable city clothing (dark-heavy for a night city)
const JACKETS = [ 0x111214, 0x1d1f22, 0x2b2d30, 0x3a3833, 0x4a4136, 0x202833, 0x2c3324, 0x5c5a55, 0x6b1f22, 0x14181f, 0x7a7266 ].map( ( c ) => new THREE.Color( c ) );
const PANTS = [ 0x16181c, 0x1f2a3a, 0x2c2f33, 0x3b3428, 0x0f1012, 0x4a4a48 ].map( ( c ) => new THREE.Color( c ) );
const SKIN = [ 0.55, 0.7, 0.85, 1.0, 1.1 ];
const HAIR = [ 0x0b0908, 0x0b0908, 0x1c130d, 0x2a1b12, 0x3d2818, 0x4f2c1a, 0x6e6a66, 0x9a9792, 0x8a6a40 ].map( ( c ) => new THREE.Color( c ) );
const CAPS = [ 0x111214, 0x1b1d20, 0x2b2d30, 0x5c5a55, 0x8b8a86, 0x6b1f22, 0x1f2a3a, 0x3a3833 ].map( ( c ) => new THREE.Color( c ) );

/**
 * Walk styles. amp* scale how far the pose swings from the cycle's average pose (arms = upper body,
 * stride = lower body), lean tips the body forward, speed in m/s.
 */
const STYLES = [
	{ w: 0.38, ampU: [ 0.8, 1.0 ], ampL: [ 0.92, 1.05 ], lean: [ 0, 0.03 ], speed: [ 1.15, 1.45 ], pause: 1 }, // casual
	{ w: 0.24, ampU: [ 1.05, 1.25 ], ampL: [ 1.05, 1.18 ], lean: [ 0.03, 0.06 ], speed: [ 1.45, 1.8 ], pause: 0.3 }, // brisk commuter
	{ w: 0.2, ampU: [ 0.22, 0.42 ], ampL: [ 0.82, 0.95 ], lean: [ - 0.015, 0.02 ], speed: [ 0.95, 1.2 ], pause: 1.6 }, // hands in pockets, strolling
	{ w: 0.11, ampU: [ 0.45, 0.65 ], ampL: [ 0.62, 0.78 ], lean: [ 0.06, 0.1 ], speed: [ 0.75, 0.98 ], pause: 1.3 }, // older, short steps
	{ w: 0.07, ampU: [ 0.9, 1.05 ], ampL: [ 0.9, 1.05 ], lean: [ 0.02, 0.05 ], speed: [ 2.8, 3.6 ], pause: 0, run: true } // jogger
];

type Ped = {
	idle: boolean;
	axis: 'x' | 'z'; line: number; side: number; lane: number; s: number; dir: number; // walker: sidewalk state
	speed: number; phase: number; scale: number; seed: number;
	x: number; y: number; z: number; yaw: number; yawT: number; off: number; offV: number;
	tA: THREE.Vector4; tB: THREE.Vector4;
	hot: number; // hotspot index for idlers
	// gait: arm / stride swing, body width, forward lean, jogger, style index
	ampU: number; ampL: number; width: number; lean: number; run: boolean; style: number;
	hair: THREE.Color;
	idlePhase: number; idleW: number; pause: number; // stopped at a shop window: seconds left, blend to the idle pose
	lead: Ped | null; sOff: number; laneD: number; // walking beside a friend: their walker, offsets
};

class LodSet {

	geo = new THREE.InstancedBufferGeometry();
	mesh: THREE.Mesh;
	// all per-walker data in ONE interleaved buffer: WebGPU allows only 8 vertex buffers per draw
	buf: THREE.InstancedInterleavedBuffer; d: Float32Array;
	n = 0;

	constructor( base: THREE.BufferGeometry, pos: THREE.DataTexture, nrm: THREE.DataTexture, cap: number, hip: number ) {

		for ( const k of [ 'position', 'aCol', 'aPart' ] ) this.geo.setAttribute( k, base.getAttribute( k ) );
		this.geo.setIndex( base.getIndex() );
		this.d = new Float32Array( cap * 24 );
		this.buf = new THREE.InstancedInterleavedBuffer( this.d, 24 );
		this.buf.setUsage( THREE.DynamicDrawUsage );
		[ 'aPos', 'aAnim', 'aTA', 'aTB', 'aGait', 'aHead' ].forEach( ( k, i ) => this.geo.setAttribute( k, new THREE.InterleavedBufferAttribute( this.buf, 4, i * 4 ) ) );
		this.geo.instanceCount = 0;
		this.mesh = new THREE.Mesh( this.geo, crowdMaterial( pos, nrm, hip ) );
		this.mesh.frustumCulled = false;
		this.mesh.receiveShadow = true;
		this.mesh.userData.noCollide = true;

	}

	begin() { this.n = 0; }
	push( p: Ped ) {

		const d = this.d, o = ( this.n ++ ) * 24;
		d[ o ] = p.x; d[ o + 1 ] = p.y; d[ o + 2 ] = p.z; d[ o + 3 ] = p.yaw;
		d[ o + 4 ] = p.phase; d[ o + 5 ] = p.idlePhase; d[ o + 6 ] = p.idleW; d[ o + 7 ] = p.run ? 1 : 0;
		d[ o + 8 ] = p.tA.x; d[ o + 9 ] = p.tA.y; d[ o + 10 ] = p.tA.z; d[ o + 11 ] = p.tA.w;
		d[ o + 12 ] = p.tB.x; d[ o + 13 ] = p.tB.y; d[ o + 14 ] = p.tB.z; d[ o + 15 ] = p.tB.w;
		d[ o + 16 ] = p.ampU; d[ o + 17 ] = p.ampL; d[ o + 18 ] = p.width; d[ o + 19 ] = p.scale;
		d[ o + 20 ] = p.hair.r; d[ o + 21 ] = p.hair.g; d[ o + 22 ] = p.hair.b; d[ o + 23 ] = p.lean;

	}
	end() {

		this.geo.instanceCount = this.n;
		this.buf.clearUpdateRanges(); this.buf.addUpdateRange( 0, this.n * 24 ); this.buf.needsUpdate = true;

	}

}

function crowdMaterial( posTex: THREE.DataTexture, nrmTex: THREE.DataTexture, hip: number ) {

	const m = new THREE.MeshStandardNodeMaterial();
	const P = attribute( 'aPos', 'vec4' ), A = attribute( 'aAnim', 'vec4' );
	const TA = attribute( 'aTA', 'vec4' ), TB = attribute( 'aTB', 'vec4' );
	const G = attribute( 'aGait', 'vec4' ), H = attribute( 'aHead', 'vec4' );
	const col = int( vertexIndex );
	const at = ( tex: THREE.DataTexture, row: any ) => textureLoad( tex, ivec2( col, int( row ) ) ).xyz;
	// moving clip (walk or run, A.w), two frames blended
	const run = A.w, nF = mix( float( FW ), float( FR ), run ), base = run.mul( R_RUN );
	const f = fract( A.x ).mul( nF ), f0 = floor( f ), f1 = mod( f0.add( 1 ), nF ), t = fract( f );
	const rm = float( R_MEAN ).add( run );
	const meanP = at( posTex, rm ), meanN = at( nrmTex, rm );
	// this walker's swing: arms (above the hips) and stride (below) scaled around the cycle's average pose
	const amp = mix( G.y, G.x, smoothstep( hip * 0.92, hip * 1.12, meanP.y ) );
	const mvP = meanP.add( mix( at( posTex, base.add( f0 ) ), at( posTex, base.add( f1 ) ), t ).sub( meanP ).mul( amp ) );
	const mvN = meanN.add( mix( at( nrmTex, base.add( f0 ) ), at( nrmTex, base.add( f1 ) ), t ).sub( meanN ).mul( amp ) );
	// idle clip, cross-faded in when a walker stops (A.z)
	const g = fract( A.y ).mul( FI ), g0 = floor( g ), g1 = mod( g0.add( 1 ), FI ), u = fract( g );
	const idP = mix( at( posTex, g0.add( R_IDLE ) ), at( posTex, g1.add( R_IDLE ) ), u );
	const idN = mix( at( nrmTex, g0.add( R_IDLE ) ), at( nrmTex, g1.add( R_IDLE ) ), u );
	const q = mix( mvP, idP, A.z );
	// build (width) and posture (forward lean, feet stay put), then height
	const p = vec3( q.x.mul( G.z ), q.y, q.z.mul( G.z.mul( 0.5 ).add( 0.5 ) ).add( q.y.mul( H.w ) ) ).mul( G.w );
	const n = normalize( mix( mvN, idN, A.z ) );
	const c = cos( P.w ), s = sin( P.w );
	const turn = ( v: any ) => vec3( v.x.mul( c ).add( v.z.mul( s ) ), v.y, v.z.mul( c ).sub( v.x.mul( s ) ) );
	m.positionNode = turn( p ).add( P.xyz );
	m.normalNode = normalize( transformNormalToView( varying( turn( n ), 'vCrowdN' ) ) );

	// recolour: luminance of the scanned clothing × this pedestrian's colours
	const albedo = attribute( 'aCol', 'vec3' ), part = attribute( 'aPart', 'float' );
	const lum = dot( albedo, vec3( 0.3, 0.59, 0.11 ) ).mul( 2.4 );
	const is = ( k: number ) => step( abs( part.sub( k ) ), 0.5 );
	let colr: any = albedo.mul( TA.w ); // skin tone
	colr = mix( colr, lum.mul( TA.xyz ), is( 1 ) );
	colr = mix( colr, lum.mul( TB.xyz ), is( 2 ) );
	colr = mix( colr, albedo.mul( TB.w ), is( 3 ) );
	colr = mix( colr, albedo.mul( 0.6 ), is( 4 ) );
	colr = mix( colr, H.xyz, is( 5 ) ); // hair or a knitted cap
	m.colorNode = colr;
	m.roughnessNode = mix( mix( float( 0.75 ), float( 0.5 ), is( 1 ) ), float( 0.55 ), is( 5 ) );
	m.metalnessNode = float( 0 );
	// light from shop windows, signs and lamps at street level (the city's lights are emissive, not real lights)
	m.emissiveNode = colr.mul( vec3( 0.95, 0.8, 0.9 ) ).mul( todU.lamps ).mul( 0.45 );
	return m;

}

export class Crowd {

	group = new THREE.Group();
	peds: Ped[] = [];
	ready = false;
	private lods: LodSet[] = [];
	private r = mulberry( 777 );
	private hot: Hotspot[] = [];
	private walkers = 0;
	private last = new THREE.Vector3( 1e9, 0, 0 );
	private frustum = new THREE.Frustum();
	private pv = new THREE.Matrix4();
	private camPos = new THREE.Vector3();
	/** active radius around the player (m) and LOD switch distance */
	radius = 210;
	lodNear = 45;

	constructor( private count: number ) {}

	/** Build the crowd meshes from the loaded character (gltf scene + clips). */
	async build( source: THREE.Object3D, clips: THREE.AnimationClip[], hotspots: Hotspot[] ) {

		await MeshoptSimplifier.ready;
		const walk = clips.find( ( c ) => c.name === 'Walk' ), idle = clips.find( ( c ) => c.name === 'Idle' );
		if ( ! walk || ! idle ) return;
		const runClip = clips.find( ( c ) => c.name === 'Run' ) ?? walk;
		const rig = SkeletonUtils.clone( source );
		const root = new THREE.Group(); root.add( rig );
		// baked as exported, facing +Z: the shader turns +Z to each walker's yaw (atan2(dx, dz) of their heading).
		// Baking it turned round (the player's -Z forward) made every walker face the way they came from.
		rig.rotation.set( 0, 0, 0 ); rig.position.set( 0, 0, 0 ); rig.scale.copy( source.scale );
		root.updateMatrixWorld( true );
		const skinned: THREE.SkinnedMesh[] = [];
		rig.traverse( ( o: any ) => { if ( o.isSkinnedMesh && PARTS[ o.material?.name ] !== undefined ) skinned.push( o ); } );
		const head = rig.getObjectByName( 'head' );
		const mixer = new THREE.AnimationMixer( rig );
		const pose = ( clip: THREE.AnimationClip, t: number ) => { mixer.stopAllAction(); const a = mixer.clipAction( clip ); a.reset().play(); mixer.setTime( t ); root.updateMatrixWorld( true ); };

		// texture colour lookup (glTF UVs: origin top-left)
		const pixels = new Map<THREE.Texture, { d: Uint8ClampedArray; w: number; h: number }>();
		const sample = ( tex: THREE.Texture | null, u: number, v: number, out: THREE.Color ) => {

			if ( ! tex?.image ) return out.setRGB( 0.3, 0.3, 0.3 );
			let px = pixels.get( tex );
			if ( ! px ) {

				const img: any = tex.image, w = Math.min( 256, img.width ), h = Math.min( 256, img.height );
				const cv = document.createElement( 'canvas' ); cv.width = w; cv.height = h;
				const cx = cv.getContext( '2d', { willReadFrequently: true } )!; cx.drawImage( img, 0, 0, w, h );
				px = { d: cx.getImageData( 0, 0, w, h ).data, w, h }; pixels.set( tex, px );

			}
			const x = Math.min( px.w - 1, Math.max( 0, Math.floor( ( ( u % 1 ) + 1 ) % 1 * px.w ) ) ), y = Math.min( px.h - 1, Math.max( 0, Math.floor( ( ( v % 1 ) + 1 ) % 1 * px.h ) ) );
			const i = ( y * px.w + x ) * 4;
			return out.setRGB( px.d[ i ] / 255, px.d[ i + 1 ] / 255, px.d[ i + 2 ] / 255, THREE.SRGBColorSpace );

		};

		// rest pose (idle frame 0): head size for the cap
		pose( idle, 0 );
		const v = new THREE.Vector3(), headBox = new THREE.Box3();
		let top = - Infinity;
		for ( const m of skinned ) for ( let i = 0; i < m.geometry.attributes.position.count; i += 3 ) { m.getVertexPosition( i, v ).applyMatrix4( m.matrixWorld ); top = Math.max( top, v.y ); }
		for ( const m of skinned ) for ( let i = 0; i < m.geometry.attributes.position.count; i ++ ) { m.getVertexPosition( i, v ).applyMatrix4( m.matrixWorld ); if ( v.y > top - 0.26 && PARTS[ ( m.material as any ).name ] === 0 ) headBox.expandByPoint( v ); }
		const hs = headBox.getSize( new THREE.Vector3() ), hc = headBox.getCenter( new THREE.Vector3() );
		const hipY = top * 0.53; // where arm swing stops and stride starts (rest pose, feet at 0)
		const capR = Math.max( hs.x, hs.z ) * 0.56;
		const capGeo = new THREE.SphereGeometry( capR, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.56 ).scale( 1, 0.95, 1.06 ).translate( hc.x, top - capR * 0.78, hc.z );
		const headInv = head ? head.matrixWorld.clone().invert() : new THREE.Matrix4();
		const capLocal = capGeo.attributes.position.clone().applyMatrix4( headInv ); // rides the head bone

		for ( const frac of LODS ) {

			// --- simplify each part, collect kept vertices ---
			type Src = { mesh: THREE.SkinnedMesh | null; idx: number[]; part: number; tex: THREE.Texture | null; uv: THREE.BufferAttribute | null };
			const srcs: Src[] = [];
			const indices: number[] = [];
			let vBase = 0;
			for ( const m of skinned ) {

				const g = m.geometry, pa = g.attributes.position, n = pa.count;
				const posF = new Float32Array( n * 3 );
				for ( let i = 0; i < n; i ++ ) { posF[ i * 3 ] = pa.getX( i ); posF[ i * 3 + 1 ] = pa.getY( i ); posF[ i * 3 + 2 ] = pa.getZ( i ); }
				const src = g.index ? new Uint32Array( g.index.array ) : new Uint32Array( n ).map( ( _, i ) => i );
				const target = Math.max( 36, Math.floor( src.length * frac / 3 ) * 3 );
				const [ simp ] = MeshoptSimplifier.simplify( src, posF, 3, target, 0.05, [ 'Prune' ] );
				const remap = new Map<number, number>(), kept: number[] = [];
				for ( const i of simp ) { if ( ! remap.has( i ) ) { remap.set( i, kept.length ); kept.push( i ); } indices.push( vBase + remap.get( i )! ); }
				srcs.push( { mesh: m, idx: kept, part: PARTS[ ( m.material as any ).name ], tex: ( m.material as any ).map ?? null, uv: g.attributes.uv as THREE.BufferAttribute } );
				vBase += kept.length;

			}

			// cap (kept whole: 14×8 segments is already low)
			const capIdx = capGeo.index!.array;
			for ( let k = 0; k < capIdx.length; k ++ ) indices.push( vBase + capIdx[ k ] );
			srcs.push( { mesh: null, idx: Array.from( { length: capLocal.count }, ( _, i ) => i ), part: 5, tex: null, uv: null } );
			vBase += capLocal.count;
			const V = vBase;

			// --- static attributes: colour + part ---
			const aCol = new Float32Array( V * 3 ), aPart = new Float32Array( V ), position = new Float32Array( V * 3 );
			const c = new THREE.Color();
			let o = 0;
			for ( const s of srcs ) for ( const i of s.idx ) {

				if ( s.uv ) sample( s.tex, s.uv.getX( i ), s.uv.getY( i ), c ); else c.setRGB( 0.1, 0.1, 0.1 );
				aCol.set( [ c.r, c.g, c.b ], o * 3 ); aPart[ o ] = s.part; o ++;

			}

			// --- bake frames ---
			const rows = R_MEAN + 2;
			const pos = new Float32Array( V * rows * 4 ), nrm = new Float32Array( V * rows * 4 );
			const tmp = new THREE.BufferGeometry();
			const tp = new Float32Array( V * 3 );
			tmp.setAttribute( 'position', new THREE.BufferAttribute( tp, 3 ) );
			tmp.setIndex( indices );
			for ( let row = 0; row < R_MEAN; row ++ ) {

				const isIdle = row >= R_IDLE && row < R_RUN, isRun = row >= R_RUN;
				const clip = isRun ? runClip : isIdle ? idle : walk, k = isRun ? row - R_RUN : isIdle ? row - R_IDLE : row, nF = isRun ? FR : isIdle ? FI : FW;
				pose( clip, clip.duration * k / nF );
				let w = 0;
				for ( const s of srcs ) {

					if ( s.mesh ) for ( const i of s.idx ) { s.mesh.getVertexPosition( i, v ).applyMatrix4( s.mesh.matrixWorld ); tp[ w * 3 ] = v.x; tp[ w * 3 + 1 ] = v.y; tp[ w * 3 + 2 ] = v.z; w ++; }
					else for ( const i of s.idx ) { v.fromBufferAttribute( capLocal, i ).applyMatrix4( head ? head.matrixWorld : new THREE.Matrix4() ); tp[ w * 3 ] = v.x; tp[ w * 3 + 1 ] = v.y; tp[ w * 3 + 2 ] = v.z; w ++; }

				}
				tmp.attributes.position.needsUpdate = true;
				tmp.computeVertexNormals();
				const tn = tmp.attributes.normal.array as Float32Array;
				for ( let i = 0; i < V; i ++ ) {

					const q = ( row * V + i ) * 4;
					pos[ q ] = tp[ i * 3 ]; pos[ q + 1 ] = tp[ i * 3 + 1 ]; pos[ q + 2 ] = tp[ i * 3 + 2 ]; pos[ q + 3 ] = 1;
					nrm[ q ] = tn[ i * 3 ]; nrm[ q + 1 ] = tn[ i * 3 + 1 ]; nrm[ q + 2 ] = tn[ i * 3 + 2 ]; nrm[ q + 3 ] = 0;
					if ( row === 0 ) position.set( [ tp[ i * 3 ], tp[ i * 3 + 1 ], tp[ i * 3 + 2 ] ], i * 3 );

				}

			}

			// average pose of each moving cycle (walkers swing more or less around it)
			for ( const [ out, from, nF ] of [ [ R_MEAN, 0, FW ], [ R_MEAN + 1, R_RUN, FR ] ] ) for ( let i = 0; i < V; i ++ ) for ( let k = 0; k < 4; k ++ ) {

				let a = 0, b = 0;
				for ( let r = from; r < from + nF; r ++ ) { a += pos[ ( r * V + i ) * 4 + k ]; b += nrm[ ( r * V + i ) * 4 + k ]; }
				pos[ ( out * V + i ) * 4 + k ] = a / nF; nrm[ ( out * V + i ) * 4 + k ] = b / nF;

			}

			const dt = ( d: Float32Array ) => { const t = new THREE.DataTexture( d, V, rows, THREE.RGBAFormat, THREE.FloatType ); t.minFilter = t.magFilter = THREE.NearestFilter; t.generateMipmaps = false; t.needsUpdate = true; return t; };
			const base = new THREE.BufferGeometry();
			base.setAttribute( 'position', new THREE.BufferAttribute( position, 3 ) ); // rest pose (bounds / fallback)
			base.setAttribute( 'aCol', new THREE.BufferAttribute( aCol, 3 ) );
			base.setAttribute( 'aPart', new THREE.BufferAttribute( aPart, 1 ) );
			base.setIndex( indices );
			const set = new LodSet( base, dt( pos ), dt( nrm ), this.count + hotspots.reduce( ( a, h ) => a + h.n, 0 ), hipY );
			this.lods.push( set );
			this.group.add( set.mesh );

		}

		mixer.stopAllAction();
		this.hot = hotspots;
		this.spawnAll();
		this.ready = true;

	}

	// ------------------------------------------------------------------ population

	private dress( p: Ped, walker = true ) {

		const r = this.r, pick = <T>( a: T[] ) => a[ Math.floor( r() * a.length ) ], rr = ( a: number[] ) => a[ 0 ] + r() * ( a[ 1 ] - a[ 0 ] );
		const j = pick( JACKETS ), t = pick( PANTS );
		p.tA = new THREE.Vector4( j.r, j.g, j.b, pick( SKIN ) );
		p.tB = new THREE.Vector4( t.r, t.g, t.b, 0.35 + r() * 0.9 );
		p.seed = r();
		p.phase = r(); p.idlePhase = r();
		// style of walking (idlers keep a style for their posture)
		let x = r() * STYLES.reduce( ( a, st ) => a + st.w, 0 ), si = 0;
		while ( si < STYLES.length - 1 && ( x -= STYLES[ si ].w ) > 0 ) si ++;
		if ( ! walker && STYLES[ si ].run ) si = 0;
		const st = STYLES[ si ];
		p.style = si; p.run = !! st.run;
		p.ampU = rr( st.ampU ); p.ampL = rr( st.ampL ); p.lean = rr( st.lean ); p.speed = rr( st.speed );
		// body: height and build vary independently; older walkers a touch shorter
		p.scale = ( 0.9 + r() * 0.18 ) * ( si === 3 ? 0.97 : 1 );
		p.width = 0.9 + r() * 0.24;
		// head: hair (most), a knitted cap, or a hood in the jacket colour
		const h = r();
		p.hair = h < 0.58 ? ( si === 3 && r() < 0.7 ? HAIR[ 6 + Math.floor( r() * 2 ) ] : pick( HAIR.slice( 0, 6 ).concat( HAIR[ 8 ] ) ) ).clone()
			: h < 0.86 ? pick( CAPS ).clone() : new THREE.Color( j.r * 0.8, j.g * 0.8, j.b * 0.8 );

	}

	private blank(): Ped {

		return { idle: false, axis: 'x', line: 0, side: 1, lane: 9, s: 0, dir: 1, speed: 1.3, phase: 0, scale: 1, seed: 0, x: 0, y: STREET_Y, z: 0, yaw: 0, yawT: 0, off: 0, offV: 0,
			tA: new THREE.Vector4(), tB: new THREE.Vector4(), hot: - 1,
			ampU: 1, ampL: 1, width: 1, lean: 0, run: false, style: 0, hair: new THREE.Color(), idlePhase: 0, idleW: 0, pause: 0, lead: null, sOff: 0, laneD: 0 };

	}

	private spawnAll() {

		for ( let i = 0; i < this.count; i ++ ) {

			const p = this.blank(); this.dress( p );
			// about one in six walks beside a friend: same route and pace, half a step apart
			const prev = this.peds[ this.peds.length - 1 ];
			if ( prev && ! prev.lead && ! prev.run && ! p.run && this.r() < 0.17 ) {

				p.lead = prev; p.sOff = ( this.r() - 0.5 ) * 0.6; p.laneD = this.r() < 0.5 ? - 0.75 : 0.75;
				p.style = prev.style; p.speed = prev.speed; p.ampL = prev.ampL * ( 0.95 + this.r() * 0.1 ); p.phase = ( prev.phase + 0.25 + this.r() * 0.5 ) % 1;
				this.peds.push( p ); this.follow( p, 0 );
				continue;

			}
			this.peds.push( p ); this.placeWalker( p, 0, 0, this.radius );

		}
		this.walkers = this.count;
		this.hot.forEach( ( h, hi ) => {

			for ( let k = 0; k < h.n; k ++ ) {

				const p = this.blank(); this.dress( p, false ); p.idle = true; p.idleW = 1; p.hot = hi;
				if ( h.w ) { p.x = h.x + ( this.r() - 0.5 ) * h.w; p.z = h.z + ( this.r() - 0.5 ) * ( h.d ?? h.w ); }
				else { const a = this.r() * Math.PI * 2, d = h.rMin + Math.sqrt( this.r() ) * ( h.r - h.rMin ); p.x = h.x + Math.cos( a ) * d; p.z = h.z + Math.sin( a ) * d; }
				p.y = h.y;
				// face the middle of the group, with some turned to a neighbour
				p.yaw = p.yawT = Math.atan2( h.x - p.x, h.z - p.z ) + ( this.r() - 0.5 ) * 2.4;
				this.peds.push( p );

			}

		} );

	}

	/** Put a walker on a random sidewalk within [rMin, rMax] of (cx, cz); `hidden`: never in view closer than 120 m. */
	private placeWalker( p: Ped, cx: number, cz: number, rMax: number, rMin = 0, hidden = false ) {

		const r = this.r;
		for ( let tries = 0; tries < 12; tries ++ ) {

			p.axis = r() < 0.5 ? 'x' : 'z';
			const lines = p.axis === 'x' ? ROAD_Z : ROAD_X; // walking along x happens beside an E-W road (fixed z)
			const near = lines.filter( ( l ) => Math.abs( l - ( p.axis === 'x' ? cz : cx ) ) < rMax );
			if ( ! near.length ) continue;
			p.line = near[ Math.floor( r() * near.length ) ];
			p.side = r() < 0.5 ? - 1 : 1;
			p.lane = 8.7 + r() * 2.0; // sidewalk spans 8–11 m from the road centre; lamp poles stand at 10
			if ( Math.abs( p.lane - 10 ) < 0.35 ) p.lane += 0.5;
			const c = p.axis === 'x' ? cx : cz;
			p.s = c + ( r() * 2 - 1 ) * rMax;
			p.dir = r() < 0.5 ? - 1 : 1;
			p.pause = 0; p.idleW = 0;
			this.updateWalkerPos( p ); p.yaw = p.yawT;
			const d = Math.hypot( p.x - cx, p.z - cz );
			if ( d > rMax || d < rMin ) continue;
			if ( hidden && Math.hypot( p.x - this.camPos.x, p.z - this.camPos.z ) < 120 && this.frustum.containsPoint( _v.set( p.x, p.y + 1, p.z ) ) ) continue;
			return;

		}

	}

	private updateWalkerPos( p: Ped ) {

		const lat = p.line + p.side * ( p.lane + p.off );
		if ( p.axis === 'x' ) { p.x = p.s; p.z = lat; p.yawT = p.dir > 0 ? Math.PI / 2 : - Math.PI / 2; }
		else { p.z = p.s; p.x = lat; p.yawT = p.dir > 0 ? 0 : Math.PI; }
		// stopped at a shop window: face the building side of the sidewalk
		if ( p.pause > 0 ) p.yawT = p.axis === 'x' ? ( p.side > 0 ? 0 : Math.PI ) : ( p.side > 0 ? Math.PI / 2 : - Math.PI / 2 );
		p.y = STREET_Y + 0.02;

	}

	/** A friend's walker: same sidewalk, pace and stops, a little to one side. */
	private follow( p: Ped, dt: number ) {

		const L = p.lead!;
		p.axis = L.axis; p.line = L.line; p.side = L.side; p.dir = L.dir;
		p.s = L.s + p.sOff * L.dir;
		let lane = L.lane + p.laneD;
		if ( lane < 8.5 || lane > 10.9 ) { p.laneD = - p.laneD; lane = L.lane + p.laneD; }
		p.lane = lane; p.pause = L.pause; p.speed = L.speed;
		if ( dt === 0 ) { this.updateWalkerPos( p ); p.yaw = p.yawT; }

	}

	/** Put a pedestrian on the street at (x, z) (a taxi drop-off): they walk off along the nearest sidewalk. */
	dropOff( x: number, z: number ) {

		if ( ! this.ready ) return;
		// recycle the walker furthest from this spot
		let best: Ped | null = null, bd = - 1;
		for ( const p of this.peds ) if ( ! p.idle && ! p.lead ) { const d = ( p.x - x ) ** 2 + ( p.z - z ) ** 2; if ( d > bd ) { bd = d; best = p; } }
		if ( ! best ) return;
		const nx = ROAD_X.reduce( ( a, b ) => Math.abs( b - x ) < Math.abs( a - x ) ? b : a ), nz = ROAD_Z.reduce( ( a, b ) => Math.abs( b - z ) < Math.abs( a - z ) ? b : a );
		const p = best;
		if ( Math.abs( x - nx ) < Math.abs( z - nz ) ) { p.axis = 'z'; p.line = nx; p.side = Math.sign( x - nx ) || 1; p.s = z; }
		else { p.axis = 'x'; p.line = nz; p.side = Math.sign( z - nz ) || 1; p.s = x; }
		p.lane = 8.8; p.dir = this.r() < 0.5 ? - 1 : 1; p.off = - 2.2; p.offV = 0; p.pause = 0; // starts at the kerb edge, steps up onto the sidewalk
		this.updateWalkerPos( p ); p.yaw = p.yawT;

	}

	// ------------------------------------------------------------------ per frame

	update( dt: number, focus: THREE.Vector3, camera: THREE.Camera, avoid: { p: THREE.Vector3; r: number }[] ) {

		if ( ! this.ready ) return;
		dt = Math.min( dt, 0.1 );
		const cam = camera.position;
		const high = cam.y - STREET_Y > 320; // flying high: the street is a carpet of lights, skip the crowd
		this.group.visible = ! high;
		if ( high ) return;
		const R = this.radius, R2 = R * R;
		this.camPos.copy( cam );
		this.pv.multiplyMatrices( camera.projectionMatrix, camera.matrixWorldInverse );
		this.frustum.setFromProjectionMatrix( this.pv );
		// a big jump (teleport, fast flight): spread the walkers over the new area at once
		if ( Math.hypot( focus.x - this.last.x, focus.z - this.last.z ) > R * 0.5 ) for ( const p of this.peds ) if ( ! p.idle && ! p.lead ) this.placeWalker( p, focus.x, focus.z, R );
		this.last.copy( focus );
		const [ L0, L1 ] = this.lods;
		L0.begin(); L1.begin();
		for ( const p of this.peds ) {

			p.idlePhase = ( p.idlePhase + dt / 3.2 ) % 1;
			if ( ! p.idle ) {

				// now and then stop at a shop window for a few seconds (strollers more often, joggers never)
				if ( p.lead ) this.follow( p, dt );
				else if ( p.pause > 0 ) p.pause = Math.max( 0, p.pause - dt );
				else if ( STYLES[ p.style ].pause > 0 && this.r() < dt * STYLES[ p.style ].pause / 45 ) p.pause = 3 + this.r() * 7;
				p.idleW += ( ( p.pause > 0 ? 1 : 0 ) - p.idleW ) * Math.min( 1, dt * 3.5 );
				// walk; at a crossing road turn the corner (friends copy their lead's route)
				const prev = p.s;
				const pace = p.speed * ( 1 - p.idleW );
				if ( ! p.lead ) p.s += p.dir * pace * dt;
				const cross = p.lead ? [] : p.axis === 'x' ? ROAD_X : ROAD_Z;
				for ( const c of cross ) {

					// the corner square where this sidewalk meets the crossing road's sidewalk
					const turnAt = c - p.dir * p.lane;
					// always turn: walkers keep to their block instead of stepping out in front of traffic
					if ( ( prev - turnAt ) * ( p.s - turnAt ) <= 0 ) {

						const lat = p.line + p.side * p.lane, oldSide = p.side;
						p.axis = p.axis === 'x' ? 'z' : 'x';
						p.side = - p.dir; p.line = c; p.s = lat;
						p.dir = oldSide; // head away from the road we were walking beside
						break;

					}

				}
				p.phase = ( p.phase + dt * pace / ( ( p.run ? RUN_STRIDE : STRIDE * p.ampL ) * p.scale ) ) % 1;
				// step aside for the player / car, then drift back to the lane
				let push = 0;
				const lx = p.axis === 'x' ? 0 : 1;
				for ( const a of avoid ) {

					if ( Math.abs( a.p.y - STREET_Y ) > 4 ) continue;
					const dx = p.x - a.p.x, dz = p.z - a.p.z, d2 = dx * dx + dz * dz, rr = a.r + 1.4;
					if ( d2 < rr * rr ) { const lat = lx ? dx : dz; push += ( Math.sign( lat * p.side ) || 1 ) * ( rr - Math.sqrt( d2 ) ) * 2.2; }

				}
				p.offV += ( push - p.off * 1.4 - p.offV * 2.2 ) * dt * 4;
				p.off = Math.max( - 2.4, Math.min( 1.6, p.off + p.offV * dt ) );
				this.updateWalkerPos( p );
				// turn smoothly (corners, stopping at a window)
				const dy = Math.atan2( Math.sin( p.yawT - p.yaw ), Math.cos( p.yawT - p.yaw ) );
				p.yaw += dy * Math.min( 1, dt * 7 );
				if ( ! p.lead && ( p.x - focus.x ) ** 2 + ( p.z - focus.z ) ** 2 > R2 ) this.placeWalker( p, focus.x, focus.z, R, 0, true );

			}

			const d2 = ( p.x - cam.x ) ** 2 + ( p.y - cam.y ) ** 2 + ( p.z - cam.z ) ** 2;
			if ( d2 > ( R + 60 ) ** 2 ) continue;
			( d2 < this.lodNear * this.lodNear ? L0 : L1 ).push( p );

		}
		L0.end(); L1.end();

	}

}
