/**
 * Visibility system for the city, using the techniques real engines rely on:
 *
 *  • Spatial chunks: instanced objects are bucketed into a grid of CELL×CELL metre chunks, each its
 *    own InstancedMesh with a tight bounding box, so whole chunks can be skipped at once and three.js
 *    can sort them front-to-back (early-Z rejects hidden fragments).
 *  • Frustum culling per chunk.
 *  • Software occlusion culling (the Frostbite / Intel "masked occlusion" idea, simplified): the
 *    biggest nearby towers are rasterised as boxes into a tiny CPU depth buffer every frame; a chunk
 *    (or a traffic car) whose screen rectangle is entirely behind those occluders isn't drawn.
 *  • Distance LOD: chunks swap to lower-poly geometry with distance, and small detail (roof clutter,
 *    masts) is dropped entirely past a cut-off ("small-object culling").
 *  • Shadow safety: chunks near the camera are never culled, so towers behind you still cast the
 *    shadows you can see.
 */
import * as THREE from 'three/webgpu';
import { DETAIL_RANGE } from '../core/settings';
import { colliderSources } from './layout';

// --------------------------------------------------------------------------- occlusion buffer

const BOX_TRIS = [ 0, 1, 2, 2, 1, 3, 4, 6, 5, 5, 6, 7, 0, 4, 1, 1, 4, 5, 2, 3, 6, 6, 3, 7, 0, 2, 4, 4, 2, 6, 1, 5, 3, 3, 5, 7 ];

export class OcclusionBuffer {

	readonly W = 160;
	readonly H = 90;
	depth = new Float32Array( 160 * 90 );
	private view = new THREE.Matrix4();
	private proj = new THREE.Matrix4();
	private near = 0.5;
	private sx = new Float32Array( 8 );
	private sy = new Float32Array( 8 );
	private sz = new Float32Array( 8 );
	private v = new THREE.Vector4();
	/** occluders rasterised this frame (debug) */
	count = 0;

	begin( camera: THREE.PerspectiveCamera ) {

		this.view.copy( camera.matrixWorldInverse );
		this.proj.copy( camera.projectionMatrix );
		this.near = camera.near;
		this.depth.fill( Infinity );
		this.count = 0;

	}

	/** Project the 8 corners of a box; returns false if any corner is behind the near plane. */
	private project( b: THREE.Box3 ) {

		const { sx, sy, sz, v } = this;
		for ( let i = 0; i < 8; i ++ ) {

			v.set( i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z, 1 ).applyMatrix4( this.view );
			const z = - v.z;
			if ( z < this.near + 0.5 ) return false;
			v.applyMatrix4( this.proj );
			sx[ i ] = ( v.x / v.w * 0.5 + 0.5 ) * this.W;
			sy[ i ] = ( 0.5 - v.y / v.w * 0.5 ) * this.H;
			sz[ i ] = z;

		}

		return true;

	}

	/** Rasterise a solid box (an occluder) into the depth buffer. */
	addOccluder( b: THREE.Box3 ) {

		if ( ! this.project( b ) ) return;
		this.count ++;
		const { sx, sy, sz, W, H, depth } = this;
		// box corner order: bit0 = x, bit1 = y, bit2 = z  (BOX_TRIS matches that layout)
		for ( let t = 0; t < 36; t += 3 ) {

			const a = BOX_TRIS[ t ], b2 = BOX_TRIS[ t + 1 ], c = BOX_TRIS[ t + 2 ];
			const x0 = sx[ a ], y0 = sy[ a ], x1 = sx[ b2 ], y1 = sy[ b2 ], x2 = sx[ c ], y2 = sy[ c ];
			const area = ( x1 - x0 ) * ( y2 - y0 ) - ( x2 - x0 ) * ( y1 - y0 );
			if ( Math.abs( area ) < 1e-6 ) continue;
			const iz0 = 1 / sz[ a ], iz1 = 1 / sz[ b2 ], iz2 = 1 / sz[ c ];
			const minX = Math.max( 0, Math.floor( Math.min( x0, x1, x2 ) ) ), maxX = Math.min( W - 1, Math.ceil( Math.max( x0, x1, x2 ) ) );
			const minY = Math.max( 0, Math.floor( Math.min( y0, y1, y2 ) ) ), maxY = Math.min( H - 1, Math.ceil( Math.max( y0, y1, y2 ) ) );
			for ( let y = minY; y <= maxY; y ++ ) {

				const py = y + 0.5;
				for ( let x = minX; x <= maxX; x ++ ) {

					const px = x + 0.5;
					const w0 = ( ( x1 - px ) * ( y2 - py ) - ( x2 - px ) * ( y1 - py ) ) / area;
					const w1 = ( ( x2 - px ) * ( y0 - py ) - ( x0 - px ) * ( y2 - py ) ) / area;
					const w2 = 1 - w0 - w1;
					if ( w0 < 0 || w1 < 0 || w2 < 0 ) continue;
					const z = 1 / ( w0 * iz0 + w1 * iz1 + w2 * iz2 );
					const k = y * W + x;
					if ( z < depth[ k ] ) depth[ k ] = z;

				}

			}

		}

	}

	/** True if the whole box is hidden behind already-rasterised occluders. */
	occluded( b: THREE.Box3 ) {

		if ( this.count === 0 || ! this.project( b ) ) return false;
		const { sx, sy, sz, W, H, depth } = this;
		let minX = Infinity, maxX = - Infinity, minY = Infinity, maxY = - Infinity, minZ = Infinity;
		for ( let i = 0; i < 8; i ++ ) {

			minX = Math.min( minX, sx[ i ] ); maxX = Math.max( maxX, sx[ i ] );
			minY = Math.min( minY, sy[ i ] ); maxY = Math.max( maxY, sy[ i ] );
			minZ = Math.min( minZ, sz[ i ] );

		}

		// off-screen parts count as visible-unknown → only test what's on screen, conservatively
		if ( maxX < 0 || maxY < 0 || minX >= W || minY >= H ) return false;
		const x0 = Math.max( 0, Math.floor( minX ) - 1 ), x1 = Math.min( W - 1, Math.ceil( maxX ) + 1 );
		const y0 = Math.max( 0, Math.floor( minY ) - 1 ), y1 = Math.min( H - 1, Math.ceil( maxY ) + 1 );
		if ( minX < 0 || maxX >= W || minY < 0 || maxY >= H ) {

			// partly off-screen: the off-screen part can't be proven hidden
			return false;

		}

		for ( let y = y0; y <= y1; y ++ ) for ( let x = x0; x <= x1; x ++ ) if ( depth[ y * W + x ] >= minZ ) return false;
		return true;

	}

}

// --------------------------------------------------------------------------- chunked instancing

type Item = { matrix: THREE.Matrix4; box: THREE.Box3; attrs?: number[]; color?: THREE.Color };
type Kind = {
	lods: THREE.BufferGeometry[]; // lod 0 = full detail
	lodDist: number[]; // switch distance for lod i+1
	material: THREE.Material;
	attrNames: string[];
	castShadow: boolean;
	receiveShadow: boolean;
	hideBeyond: number; // small-object culling distance
	items: Item[];
	colored: boolean;
	name: string;
};
type ChunkMesh = { kind: Kind; mesh: THREE.InstancedMesh; geos: THREE.BufferGeometry[]; lod: number };
type Chunk = { box: THREE.Box3; meshes: ChunkMesh[]; visible: boolean };

export class ChunkGrid {

	group = new THREE.Group();
	chunks: Chunk[] = [];
	private kinds: Kind[] = [];
	private frustum = new THREE.Frustum();
	private pv = new THREE.Matrix4();
	private tmp = new THREE.Box3();
	/** chunks closer than this are never culled (they may be casting visible shadows) */
	shadowSafe = 480;
	occlusion = true;
	stats = { chunks: 0, drawn: 0, frustum: 0, occluded: 0, distance: 0 };
	/** where each item's matrix ended up (every kind that used that Matrix4 object) */
	private where = new Map<THREE.Matrix4, { mesh: THREE.InstancedMesh; i: number }[]>();
	private static ZERO = new THREE.Matrix4().makeScale( 0, 0, 0 );

	constructor( public cell = 420 ) {}

	/** Hide (or show again) every instance placed with this matrix, e.g. a lamp post knocked over. */
	setItemVisible( m: THREE.Matrix4, on: boolean ) {

		for ( const w of this.where.get( m ) ?? [] ) { w.mesh.setMatrixAt( w.i, on ? m : ChunkGrid.ZERO ); w.mesh.instanceMatrix.needsUpdate = true; }

	}

	/** Register a set of instances; geometry LODs share one instanced-attribute layout. */
	add( name: string, lods: THREE.BufferGeometry[], material: THREE.Material, items: Item[], opts: { lodDist?: number[]; attrNames?: string[]; castShadow?: boolean; receiveShadow?: boolean; hideBeyond?: number; collide?: boolean } = {} ) {

		// everything solid you can see is something you can hit (towers register exact shapes instead)
		if ( opts.collide !== false ) colliderSources.push( { name, geo: lods[ 0 ], matrices: items.map( ( i ) => i.matrix ) } );

		this.kinds.push( {
			name, lods, material, items,
			lodDist: opts.lodDist ?? [],
			attrNames: opts.attrNames ?? [],
			castShadow: opts.castShadow ?? false,
			receiveShadow: opts.receiveShadow ?? false,
			hideBeyond: ( opts.hideBeyond ?? Infinity ) * DETAIL_RANGE,
			colored: items.some( ( i ) => i.color )
		} );

	}

	/** Bucket every registered instance into chunks and create the meshes. */
	build() {

		const cells = new Map<string, Chunk>();
		const key = ( b: THREE.Box3 ) => {

			const cx = ( b.min.x + b.max.x ) / 2, cz = ( b.min.z + b.max.z ) / 2;
			return `${Math.floor( cx / this.cell )},${Math.floor( cz / this.cell )}`;

		};

		for ( const kind of this.kinds ) {

			const byCell = new Map<string, Item[]>();
			for ( const it of kind.items ) { const k = key( it.box ); ( byCell.get( k ) ?? byCell.set( k, [] ).get( k )! ).push( it ); }
			for ( const [ k, list ] of byCell ) {

				let chunk = cells.get( k );
				if ( ! chunk ) cells.set( k, chunk = { box: new THREE.Box3(), meshes: [], visible: true } );
				// per-chunk geometries: shared vertex data, own instanced attributes
				const inst = kind.attrNames.map( ( n, ai ) => new THREE.InstancedBufferAttribute( new Float32Array( list.map( ( it ) => it.attrs![ ai ] ) ), 1 ) );
				const geos = kind.lods.map( ( base ) => {

					const g = new THREE.BufferGeometry();
					g.setIndex( base.index );
					for ( const n of Object.keys( base.attributes ) ) g.setAttribute( n, base.attributes[ n ] );
					kind.attrNames.forEach( ( n, ai ) => g.setAttribute( n, inst[ ai ] ) );
					return g;

				} );
				const mesh = new THREE.InstancedMesh( geos[ 0 ], kind.material, list.length ); mesh.name = kind.name;
				const cb = new THREE.Box3();
				list.forEach( ( it, i ) => { mesh.setMatrixAt( i, it.matrix ); ( this.where.get( it.matrix ) ?? this.where.set( it.matrix, [] ).get( it.matrix )! ).push( { mesh, i } ); if ( kind.colored ) mesh.setColorAt( i, it.color ?? new THREE.Color( 1, 1, 1 ) ); cb.union( it.box ); } );
				mesh.castShadow = kind.castShadow; mesh.receiveShadow = kind.receiveShadow;
				// keep three's own frustum culling on (with a tight per-chunk bound) so each shadow
				// cascade only renders the chunks inside it
				mesh.frustumCulled = true;
				mesh.computeBoundingBox(); mesh.computeBoundingSphere();
				mesh.name = `chunk:${kind.name}:${k}`;
				chunk.box.union( cb );
				chunk.meshes.push( { kind, mesh, geos, lod: 0 } );
				this.group.add( mesh );

			}

		}

		this.chunks = [ ...cells.values() ];
		this.stats.chunks = this.chunks.length;

	}

	/** Per-frame visibility + LOD. `occluders` are big boxes near the camera (already filtered). */
	update( camera: THREE.PerspectiveCamera, occ: OcclusionBuffer | null ) {

		this.pv.multiplyMatrices( camera.projectionMatrix, camera.matrixWorldInverse );
		this.frustum.setFromProjectionMatrix( this.pv );
		const cam = camera.position;
		const s = this.stats;
		s.drawn = s.frustum = s.occluded = s.distance = 0;
		for ( const c of this.chunks ) {

			const d = c.box.distanceToPoint( cam );
			let vis = true;
			if ( d > this.shadowSafe ) {

				if ( ! this.frustum.intersectsBox( c.box ) ) { vis = false; s.frustum ++; } else if ( this.occlusion && occ && occ.occluded( c.box ) ) { vis = false; s.occluded ++; }

			}

			c.visible = vis;
			for ( const cm of c.meshes ) {

				const show = vis && d < cm.kind.hideBeyond;
				if ( vis && ! show ) s.distance ++;
				cm.mesh.visible = show;
				if ( ! show ) continue;
				// distance LOD: centre-of-chunk distance picks the geometry
				let lod = 0;
				for ( let i = 0; i < cm.kind.lodDist.length; i ++ ) if ( d > cm.kind.lodDist[ i ] ) lod = i + 1;
				lod = Math.min( lod, cm.geos.length - 1 );
				if ( lod !== cm.lod ) { cm.lod = lod; cm.mesh.geometry = cm.geos[ lod ]; }

			}

			if ( vis ) s.drawn ++;

		}

	}

}

/** World AABB of a unit-box-ish geometry instance (geometry bounding box × matrix). */
export function instanceBox( geo: THREE.BufferGeometry, m: THREE.Matrix4 ) {

	if ( ! geo.boundingBox ) geo.computeBoundingBox();
	return geo.boundingBox!.clone().applyMatrix4( m );

}
