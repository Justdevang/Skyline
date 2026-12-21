/**
 * Sphere-vs-AABB collision for the flying car against every building, podium, mast, the
 * rooftop and the street, using a uniform spatial hash (40 m cells) over the XZ plane.
 */
import * as THREE from 'three/webgpu';
import { solidShape } from '../world/layout';

export interface Contact { normal: THREE.Vector3; depth: number; box: THREE.Box3 }

export class SolidWorld {

	private cell = 40;
	private grid = new Map<string, THREE.Box3[]>();
	private big: THREE.Box3[] = []; // huge boxes (ground) skip the hash

	constructor( boxes: THREE.Box3[] ) {

		for ( const b of boxes ) {

			const sx = b.max.x - b.min.x, sz = b.max.z - b.min.z;
			if ( sx > 1000 || sz > 1000 ) { this.big.push( b ); continue; }
			for ( let i = Math.floor( b.min.x / this.cell ); i <= Math.floor( b.max.x / this.cell ); i ++ ) {

				for ( let k = Math.floor( b.min.z / this.cell ); k <= Math.floor( b.max.z / this.cell ); k ++ ) {

					const key = i + ',' + k;
					let list = this.grid.get( key );
					if ( ! list ) this.grid.set( key, list = [] );
					list.push( b );

				}

			}

		}

	}

	/** Boxes whose cells overlap a sphere's XZ footprint. */
	near( p: THREE.Vector3, r: number, out: Set<THREE.Box3> = new Set() ) {

		out.clear();
		for ( const b of this.big ) out.add( b );
		for ( let i = Math.floor( ( p.x - r ) / this.cell ); i <= Math.floor( ( p.x + r ) / this.cell ); i ++ ) {

			for ( let k = Math.floor( ( p.z - r ) / this.cell ); k <= Math.floor( ( p.z + r ) / this.cell ); k ++ ) {

				const list = this.grid.get( i + ',' + k );
				if ( list ) for ( const b of list ) out.add( b );

			}

		}

		return out;

	}

	private set = new Set<THREE.Box3>();
	private q = new THREE.Vector3();

	/** Push a sphere out of all overlapping boxes; returns contacts (normal points away from the box). */
	resolve( center: THREE.Vector3, r: number ): Contact[] {

		const contacts: Contact[] = [];
		for ( const b of this.near( center, r + 1, this.set ) ) {

			const q = this.q.copy( center ).clamp( b.min, b.max );
			const d = q.distanceTo( center );
			if ( d >= r ) continue;
			let n: THREE.Vector3, depth: number;
			if ( d > 1e-4 ) { n = center.clone().sub( q ).divideScalar( d ); depth = r - d; }
			else {

				// centre inside the box: leave through the nearest face (prefer up)
				const pen = [
					[ center.x - b.min.x, new THREE.Vector3( - 1, 0, 0 ) ], [ b.max.x - center.x, new THREE.Vector3( 1, 0, 0 ) ],
					[ ( center.y - b.min.y ) + 1e6 * ( b.min.y < - 160 ? 1 : 0 ), new THREE.Vector3( 0, - 1, 0 ) ], [ ( b.max.y - center.y ) * 0.8, new THREE.Vector3( 0, 1, 0 ) ],
					[ center.z - b.min.z, new THREE.Vector3( 0, 0, - 1 ) ], [ b.max.z - center.z, new THREE.Vector3( 0, 0, 1 ) ]
				] as [ number, THREE.Vector3 ][];
				pen.sort( ( a, c ) => a[ 0 ] - c[ 0 ] );
				n = pen[ 0 ][ 1 ]; depth = pen[ 0 ][ 0 ] + r;

			}

			center.addScaledVector( n, depth );
			contacts.push( { normal: n, depth, box: b } );

		}

		return contacts;

	}

	/** Distance from a point to the closest solid (capped), for near-miss scoring. */
	clearance( p: THREE.Vector3, cap = 30 ) {

		let best = cap;
		for ( const b of this.near( p, cap, this.set ) ) {

			if ( b.max.x - b.min.x > 1000 ) continue;
			const sh = solidShape.get( b );
			if ( sh ) {

				// round / octagonal tower: distance to the real wall, not the bounding box corner
				const r = sh.kind === 'cyl' ? sh.r : sh.r * 0.96;
				const hd = Math.max( 0, Math.hypot( p.x - sh.x, p.z - sh.z ) - r );
				const vd = p.y < b.min.y ? b.min.y - p.y : p.y > b.max.y ? p.y - b.max.y : 0;
				best = Math.min( best, Math.hypot( hd, vd ) );
				continue;

			}

			best = Math.min( best, this.q.copy( p ).clamp( b.min, b.max ).distanceTo( p ) );

		}

		return best;

	}

	/** Ray march against solids (used by the chase camera to avoid walls). */
	raycast( from: THREE.Vector3, dir: THREE.Vector3, far: number ) {

		const ray = new THREE.Ray( from, dir );
		let best = far;
		const tmp = new THREE.Vector3();
		const mid = from.clone().addScaledVector( dir, far / 2 );
		for ( const b of this.near( mid, far / 2 + 2, this.set ) ) {

			if ( b.containsPoint( from ) ) continue;
			const sh = solidShape.get( b );
			if ( sh ) { const t = rayCylinder( from, dir, sh.x, sh.z, sh.kind === 'cyl' ? sh.r : sh.r * 0.96, b.min.y, b.max.y ); if ( t >= 0 ) best = Math.min( best, t ); continue; }
			const hit = ray.intersectBox( b, tmp );
			if ( hit ) best = Math.min( best, hit.distanceTo( from ) );

		}

		return best;

	}

}

/** Distance along a ray to a vertical capped cylinder, or -1. */
function rayCylinder( o: THREE.Vector3, d: THREE.Vector3, cx: number, cz: number, r: number, y0: number, y1: number ) {

	let best = Infinity;
	const ox = o.x - cx, oz = o.z - cz;
	const a = d.x * d.x + d.z * d.z, b = 2 * ( ox * d.x + oz * d.z ), c = ox * ox + oz * oz - r * r;
	if ( a > 1e-8 ) {

		const disc = b * b - 4 * a * c;
		if ( disc >= 0 ) {

			const t = ( - b - Math.sqrt( disc ) ) / ( 2 * a );
			const y = o.y + d.y * t;
			if ( t >= 0 && y >= y0 && y <= y1 ) best = t;

		}

	}

	for ( const yc of [ y0, y1 ] ) { // caps

		if ( Math.abs( d.y ) < 1e-8 ) continue;
		const t = ( yc - o.y ) / d.y;
		if ( t < 0 || t >= best ) continue;
		const x = ox + d.x * t, z = oz + d.z * t;
		if ( x * x + z * z <= r * r ) best = t;

	}

	return best === Infinity ? - 1 : best;

}
