/**
 * Rooftop research labs: a detailed sci-fi building model (white hull plating, recessed windows, vents,
 * AC units, a holo panel) set on the flat roofs of mid-height towers, where you see them as you fly over.
 *
 * - Placement is decided as soon as the city exists (deterministic), so the labs' collision boxes go into
 *   `solids` before the physics world and the AI's collision world are built.
 * - The model streams in afterwards and is drawn through its own ChunkGrid: one instanced mesh per
 *   material per chunk, a simplified far version past ~320 m, hidden past 1 km, chunk frustum +
 *   occlusion culling like the towers.
 */
import * as THREE from 'three/webgpu';
import { fetchPack } from '../core/assets';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { ChunkGrid, type OcclusionBuffer } from './chunks';
import { solids, pads, lowPads } from './layout';
import type { Tower } from './city';
import { mulberry } from '../materials/hologram';

/** The model's bounds in its own units (x, y, z), measured from the file. */
const BOUNDS = new THREE.Box3( new THREE.Vector3( - 2.78, 0.03, - 7.74 ), new THREE.Vector3( 5.0, 12.21, 6.7 ) );

export class Labs {

	grid = new ChunkGrid( 420 );
	group = this.grid.group;
	private spots: THREE.Matrix4[] = [];

	constructor( towers: Tower[], seed = 4711 ) {

		const r = mulberry( seed );
		const size = BOUNDS.getSize( new THREE.Vector3() ), centre = BOUNDS.getCenter( new THREE.Vector3() );
		const toOrigin = new THREE.Matrix4().makeTranslation( - centre.x, - BOUNDS.min.y, - centre.z );
		for ( const t of towers ) {

			const h = t.top - t.base;
			if ( t.shape !== 0 || t.hero || h < 25 || h > 250 || Math.min( t.w, t.d ) < 30 ) continue;
			// not under a setback crown, and keep mission landing pads clear
			if ( towers.some( ( o ) => o !== t && o.base >= t.top - 0.5 && Math.abs( o.x - t.x ) < t.w / 2 && Math.abs( o.z - t.z ) < t.d / 2 ) ) continue;
			if ( [ ...pads, ...lowPads ].some( ( p ) => Math.abs( p.pos.x - t.x ) < t.w / 2 + 6 && Math.abs( p.pos.z - t.z ) < t.d / 2 + 6 ) ) continue;
			if ( r() > 0.22 ) continue;
			// big enough to sit comfortably on the roof: 1.3–1.7× (about 16–21 m tall), long side along the roof
			const yaw = ( t.w > t.d ? Math.PI / 2 : 0 ) + ( r() < 0.5 ? Math.PI : 0 );
			const fit = Math.min( ( Math.max( t.w, t.d ) - 8 ) / size.z, ( Math.min( t.w, t.d ) - 8 ) / size.x );
			const s = Math.min( fit, 1.3 + r() * 0.4 );
			if ( s < 1.1 ) continue;
			const off = ( Math.max( t.w, t.d ) - size.z * s ) / 2 - 3; // slide along the long side, off-centre like real plant rooms
			const slide = ( r() - 0.5 ) * 2 * Math.max( 0, off );
			const p = new THREE.Vector3( t.x + ( t.w > t.d ? slide : 0 ), t.top, t.z + ( t.w > t.d ? 0 : slide ) );
			const m = new THREE.Matrix4().compose( p, new THREE.Quaternion().setFromAxisAngle( new THREE.Vector3( 0, 1, 0 ), yaw ), new THREE.Vector3( s, s, s ) ).multiply( toOrigin );
			this.spots.push( m );
			const b = BOUNDS.clone().applyMatrix4( m );
			b.min.y = t.top; // sit flush on the roof
			solids.push( b );

		}

	}

	get count() { return this.spots.length; }

	async load( url: string ) {

		if ( ! this.spots.length ) return;
		const pack = await fetchPack( url );
		const loader = new GLTFLoader();
		loader.setMeshoptDecoder( MeshoptDecoder );
		const parse = ( b64: string ) => loader.parseAsync( Uint8Array.from( atob( b64 ), ( c ) => c.charCodeAt( 0 ) ).buffer, '' );
		const [ full, far ] = await Promise.all( [ parse( pack.glb ), pack.far ? parse( pack.far ) : Promise.resolve( null ) ] ) as any[];
		const parts = ( scene: THREE.Object3D ) => {

			const out = new Map<string, THREE.BufferGeometry>();
			scene.updateMatrixWorld( true );
			scene.traverse( ( o: any ) => {

				if ( ! o.isMesh ) return;
				// meshopt stores positions/normals as normalised 16-bit ints with the scale on the node: baking the node
				// transform into those buffers would clamp every vertex to ±1, so expand them to floats first
				const geo = o.geometry.clone();
				for ( const n of [ 'position', 'normal', 'uv' ] ) {

					const at = geo.getAttribute( n );
					if ( ! at || at.array instanceof Float32Array ) continue;
					const f = new Float32Array( at.count * at.itemSize );
					for ( let i = 0; i < at.count; i ++ ) for ( let k = 0; k < at.itemSize; k ++ ) f[ i * at.itemSize + k ] = at.getComponent( i, k );
					geo.setAttribute( n, new THREE.BufferAttribute( f, at.itemSize ) );

				}
				out.set( o.material.name, geo.applyMatrix4( o.matrixWorld ) ); // one mesh per material in this model
				( ( out as any ).mats ??= new Map() ).set( o.material.name, o.material );

			} );
			return out;

		};
		const A = parts( full.scene ), B = far ? parts( far.scene ) : null;
		const mats: Map<string, any> = ( A as any ).mats;
		const items = this.spots.map( ( m ) => ( { matrix: m, box: BOUNDS.clone().applyMatrix4( m ) } ) );
		for ( const [ name, geo ] of A ) {

			const mat = mats.get( name );
			// the file flags every material as alpha-blended; only the glass really is (blended walls sort wrong
			// and show through each other)
			if ( name !== 'gls' ) { mat.transparent = false; mat.depthWrite = true; mat.opacity = 1; }
			mat.side = THREE.FrontSide;
			if ( name === 'window' ) mat.emissiveIntensity = 0.8;
			const lods = [ geo ];
			const fg = B?.get( name );
			if ( fg ) lods.push( fg );
			this.grid.add( `lab-${name}`, lods, mat, items, { lodDist: [ 320 ], castShadow: name !== 'gls', receiveShadow: true, hideBeyond: name === 'ltr' || name === 'holo' || name === 'lt' ? 600 : 1000, collide: false } );

		}
		this.grid.build();

	}

	update( camera: THREE.PerspectiveCamera, occ: OcclusionBuffer | null ) { if ( this.grid.chunks.length ) this.grid.update( camera, occ ); }

}
