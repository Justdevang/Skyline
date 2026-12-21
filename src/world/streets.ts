/**
 * Street furniture + living traffic for the grid city.
 *
 *  - Street lights along every sidewalk near the core (instanced pole + arm + glowing head).
 *  - Ground traffic: cars drive in the right-hand lanes of every road, both directions.
 *  - Sky lanes: flying cars cruise above the avenues at three altitudes (like real air corridors).
 * All cars share the procedural designs from game/carModels.ts: one InstancedMesh per
 * (design × material part) → ~18 draw calls for hundreds of moving cars.
 */
import * as THREE from 'three/webgpu';
import { ChunkGrid } from './chunks';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GRID, STREET_Y } from './layout';
import { carPartsLOD, CAR_MATS, carLight, type CarPart, type DesignName } from '../game/carModels';
import { steelMaterial, emissiveMaterial } from '../materials/common';
import { mulberry } from '../materials/hologram';

const PITCH = GRID.pitch, OFF = GRID.offset;
const roadsX = () => { const a: number[] = []; for ( let k = GRID.iMin - 1; k <= GRID.iMax; k ++ ) a.push( OFF + k * PITCH ); return a; }; // x of N-S roads
const roadsZ = () => { const a: number[] = []; for ( let k = GRID.jMin - 1; k <= GRID.jMax; k ++ ) a.push( OFF + k * PITCH ); return a; }; // z of E-W roads
export const ROAD_X = roadsX();
export const ROAD_Z = roadsZ();
export const X_RANGE: [ number, number ] = [ ROAD_X[ 0 ], ROAD_X[ ROAD_X.length - 1 ] ];
export const Z_RANGE: [ number, number ] = [ ROAD_Z[ 0 ], ROAD_Z[ ROAD_Z.length - 1 ] ];

export class StreetLights {

	group = new THREE.Group();
	grid = new ChunkGrid( 560 );
	/** every post's placement (base on the street), its geometry and materials: Breakables gives each one its own collider */
	posts: THREE.Matrix4[] = [];
	postGeo!: THREE.BufferGeometry;
	headGeo!: THREE.BufferGeometry;
	postMat!: THREE.Material;
	headMat!: THREE.Material;

	constructor( radius = 1000 ) {

		const pole = mergeGeometries( [
			new THREE.CylinderGeometry( 0.12, 0.16, 9, 8 ).translate( 0, 4.5, 0 ),
			new THREE.BoxGeometry( 0.12, 0.12, 2.2 ).translate( 0, 8.9, - 1.0 )
		].map( ( g ) => g.toNonIndexed() ) );
		const head = new THREE.BoxGeometry( 0.35, 0.12, 0.9 ).translate( 0, 8.8, - 1.9 );
		const mats: THREE.Matrix4[] = [];
		const q = new THREE.Quaternion();
		const off = GRID.roadHalf - 1.0;
		const centre = new THREE.Vector2( 0, - 300 );
		const push = ( x: number, z: number, yaw: number ) => {

			if ( Math.hypot( x - centre.x, z - centre.y ) > radius ) return;
			if ( Math.abs( x ) < 60 && z > - 60 && z < 60 ) return; // hero block
			q.setFromAxisAngle( new THREE.Vector3( 0, 1, 0 ), yaw );
			mats.push( new THREE.Matrix4().compose( new THREE.Vector3( x, STREET_Y, z ), q, new THREE.Vector3( 1, 1, 1 ) ) );

		};

		for ( const x of ROAD_X ) for ( let z = Z_RANGE[ 0 ]; z < Z_RANGE[ 1 ]; z += 34 ) {

			if ( ROAD_Z.some( ( rz ) => Math.abs( rz - z ) < 16 ) ) continue; // keep intersections clear
			push( x - off, z, - Math.PI / 2 ); push( x + off, z + 17, Math.PI / 2 );

		}

		for ( const z of ROAD_Z ) for ( let x = X_RANGE[ 0 ]; x < X_RANGE[ 1 ]; x += 34 ) {

			if ( ROAD_X.some( ( rx ) => Math.abs( rx - x ) < 16 ) ) continue;
			push( x, z - off, Math.PI ); push( x + 17, z + off, 0 ); // heads overhang the carriageway

		}

		// chunked: culled per 560 m cell; poles drop out past 1 km, the glowing heads stay to 1.8 km
		const bb = ( g: THREE.BufferGeometry, m: THREE.Matrix4 ) => { if ( ! g.boundingBox ) g.computeBoundingBox(); return g.boundingBox!.clone().applyMatrix4( m ); };
		const poleLo = new THREE.CylinderGeometry( 0.14, 0.14, 9, 4 ).translate( 0, 4.5, 0 );
		this.postMat = steelMaterial( new THREE.Color( 0.12, 0.13, 0.14 ), { rust: 0.15, rough: 0.5 } );
		this.headMat = emissiveMaterial( 0xffd2a0, 22, 0.012 );
		this.posts = mats; this.postGeo = pole; this.headGeo = head;
		// collide: false — each post gets its own breakable collider (world/breakables.ts)
		this.grid.add( 'poles', [ pole, poleLo ], this.postMat, mats.map( ( m ) => ( { matrix: m, box: bb( pole, m ) } ) ), { lodDist: [ 300 ], hideBeyond: 1000, receiveShadow: true, collide: false } );
		this.grid.add( 'heads', [ head ], this.headMat, mats.map( ( m ) => ( { matrix: m, box: bb( head, m ) } ) ), { hideBeyond: 1800, collide: false } );
		this.grid.build();
		this.group.add( this.grid.group );

	}

}

interface Car {
	design: number; axis: 'x' | 'z'; line: number; lane: number; dir: 1 | -1; s: number; speed: number; y: number; bob: number;
	ground: boolean; base: number; cruise: number; laneT: number; // home lane, cruise speed, lane being steered to
	taxi: boolean; st: 0 | 1 | 2 | 3; timer: number; dropped: boolean; // taxi: 0 cruise, 1 pulling over, 2 stopped, 3 pulling out
}

const DESIGNS: DesignName[] = [ 'arrow', 'hauler', 'interceptor' ];
const PARTS: CarPart[] = [ 'paint', 'glass', 'trim', 'lightsFront', 'lightsRear', 'thrust' ];
// modern palette only: obsidian, silver, pearl white, graphite, gunmetal, satin black
const PAINTS = [ 0x0b0c0e, 0xb7bcc2, 0xe6e8eb, 0x3a3e44, 0x6c7178, 0x17191c, 0x9aa0a8, 0xf4f5f6 ];

/**
 * City traffic, drawn the way games do it:
 *  - two levels of detail per design (near ≈ 1.3k tris, far ≈ 150 tris),
 *  - per-car frustum + distance culling every frame, with the survivors packed into the front
 *    of each instance buffer (so the GPU only draws what you can see),
 *  - only near cars cast shadows; nothing past FAR is drawn at all.
 */
export class CityTraffic {

	group = new THREE.Group();
	cars: Car[] = [];
	private meshes: THREE.InstancedMesh[][][] = []; // [lod][design][part]
	private colors: THREE.Color[] = [];
	private rearMat = carLight( 0xff2a20, 10 );
	/** per car: speed last frame and brake-light hold time, for real brake lights on every car */
	private lastSpeed: number[] = [];
	private brakeT: number[] = [];
	private static LAMP_ON = new THREE.Color( 3.2, 3.2, 3.2 );
	private static LAMP_OFF = new THREE.Color( 1, 1, 1 );
	private dummy = new THREE.Object3D();
	private frustum = new THREE.Frustum();
	private pv = new THREE.Matrix4();
	private sphere = new THREE.Sphere( new THREE.Vector3(), 4 );
	/** LOD0 → LOD1 switch and draw cut-off (metres); scaled by the quality preset */
	near = 230;
	far = 900;
	/** world positions of all cars (near-miss checks / audio), refreshed each update */
	positions: THREE.Vector3[] = [];
	/** how many cars were drawn last frame (debug) */
	drawn = 0;
	/**
	 * Where the player is. Traffic stays dense around them, as in open-world games: a car that ends up
	 * further than `groundR` / `skyR` is moved to a road near the player, never where the camera can see it.
	 */
	focus = new THREE.Vector3( 0, 0, - 400 );
	groundR = 650;
	skyR = 1000;
	private r = mulberry( 4242 );
	/** someone standing in the road (the player on foot): cars in that lane stop short of them */
	blocker: THREE.Vector3 | null = null;
	/** cars that won't move (taken out of traffic) */
	private parked = new Set<number>();
	private lanes = new Map<string, number[]>();

	constructor( groundCount: number, skyCount: number ) {

		const r = mulberry( 99 );
		const counts = [ 0, 0, 0 ];
		const make = ( ground: boolean ) => {

			const axis: 'x' | 'z' = r() < 0.5 ? 'x' : 'z';
			const lines = axis === 'x' ? ROAD_Z : ROAD_X; // a car moving along X drives on an E-W road (fixed z)
			const line = lines[ Math.floor( r() * lines.length ) ];
			const dir: 1 | -1 = r() < 0.5 ? 1 : - 1;
			const design = ground ? ( r() < 0.5 ? 0 : r() < 0.6 ? 1 : 2 ) : Math.floor( r() * 3 );
			const alt = ground ? STREET_Y + 0.6 : [ 28, 70, 125 ][ Math.floor( r() * 3 ) ] + ( r() - 0.5 ) * 6;
			const range = axis === 'x' ? X_RANGE : Z_RANGE;
			const lane = ground ? ( r() < 0.5 ? 2.1 : 6.0 ) : 3 + r() * 5, speed = ground ? 9 + r() * 7 : 24 + r() * 22;
			const taxi = ground && r() < 0.14;
			this.cars.push( {
				design: taxi ? 0 : design, axis, line, dir, lane,
				s: range[ 0 ] + r() * ( range[ 1 ] - range[ 0 ] ),
				speed, y: alt, bob: r() * 10,
				ground, base: lane, cruise: speed, laneT: lane,
				taxi, st: 0, timer: 8 + r() * 40, dropped: false
			} );
			counts[ design ] ++;
			this.positions.push( new THREE.Vector3() );

		};

		for ( let i = 0; i < groundCount; i ++ ) make( true );
		for ( let i = 0; i < skyCount; i ++ ) make( false );
		this.cars.forEach( ( c ) => this.colors.push( new THREE.Color( c.taxi ? 0x0d0e10 : PAINTS[ Math.floor( r() * PAINTS.length ) ] ) ) ); // cabs: gloss black + amber roof light

		for ( const lod of [ 0, 1 ] as const ) {

			const byDesign: THREE.InstancedMesh[][] = [];
			DESIGNS.forEach( ( name, d ) => {

				const parts = carPartsLOD( name, lod );
				const row: THREE.InstancedMesh[] = [];
				for ( const p of PARTS ) {

					// far LOD: skip the tiny bits nobody can see at 300 m+
					if ( lod === 1 && ( p === 'trim' || p === 'thrust' ) ) { row.push( null as any ); continue; }
					// tail lights: own material, brightness per car through the instance colour (brake lights)
					const im = new THREE.InstancedMesh( parts[ p ], p === 'lightsRear' ? this.rearMat : CAR_MATS[ p ], Math.max( 1, counts[ d ] ) );
					im.frustumCulled = false; // culled per instance below
					im.castShadow = lod === 0 && p === 'paint';
					im.receiveShadow = lod === 0 && p === 'paint';
					im.count = 0;
					if ( p === 'paint' || p === 'lightsRear' ) im.setColorAt( 0, new THREE.Color() ); // allocate instanceColor
					row.push( im );
					this.group.add( im );

				}

				byDesign.push( row );

			} );
			this.meshes.push( byDesign );

		}

		// drivers (near LOD only): head + shoulders sat at the front-left of each design's canopy
		const body = mergeGeometries( [
			new THREE.SphereGeometry( 0.11, 12, 8 ).scale( 1, 1.12, 1 ).translate( 0, 0.56, 0 ),
			new THREE.CylinderGeometry( 0.05, 0.06, 0.12, 8 ).translate( 0, 0.43, 0 ),
			new THREE.CapsuleGeometry( 0.17, 0.26, 4, 10 ).scale( 1.25, 1, 0.7 ).translate( 0, 0.16, 0 )
		].map( ( g ) => g.toNonIndexed() ) );
		DESIGNS.forEach( ( name, d ) => {

			const g = carPartsLOD( name, 0 ).glass; g.computeBoundingBox();
			const b = g.boundingBox!;
			this.seat.push( new THREE.Vector3( b.min.x + ( b.max.x - b.min.x ) * 0.3, ( b.min.y + b.max.y ) / 2 - 0.62, ( b.min.z + b.max.z ) / 2 - ( b.max.z - b.min.z ) * 0.08 ) ); // head sits mid-canopy
			const im = new THREE.InstancedMesh( body, new THREE.MeshStandardNodeMaterial( { color: 0x0c0d0f, roughness: 0.8 } ), Math.max( 1, counts[ d ] ) );
			im.frustumCulled = false; im.count = 0;
			this.drivers.push( im ); this.group.add( im );

		} );
		const cabs = this.cars.filter( ( c ) => c.taxi ).length;
		this.roofLight = new THREE.InstancedMesh( new THREE.BoxGeometry( 0.9, 0.22, 0.32 ), emissiveMaterial( 0xffa53a, 7, 0.35 ), Math.max( 1, cabs ) );
		this.roofLight.frustumCulled = false; this.roofLight.count = 0;
		this.group.add( this.roofLight );
		{ const g = carPartsLOD( 'arrow', 0 ).glass; g.computeBoundingBox(); this.roofY = g.boundingBox!.max.y + 0.1; }

	}

	private drivers: THREE.InstancedMesh[] = [];
	private seat: THREE.Vector3[] = [];
	private roofLight!: THREE.InstancedMesh;
	private roofY = 1.5;
	private _m = new THREE.Matrix4();
	/** a cab has stopped at the kerb and a passenger gets out at (x, z) */
	onDropOff: ( x: number, z: number ) => void = () => {};

	/** Heading of car i (for its physics proxy). */
	yawOf( i: number ) {

		const c = this.cars[ i ];
		return c.axis === 'x' ? ( c.dir > 0 ? - Math.PI / 2 : Math.PI / 2 ) : ( c.dir > 0 ? Math.PI : 0 );

	}

	/** Shader warm-up: make every LOD/part drawable once so its pipeline compiles at load, not mid-flight. */
	warmup( on: boolean ) {

		for ( const lod of this.meshes ) for ( const row of lod ) for ( const im of row ) if ( im ) im.count = on ? 1 : 0;
		for ( const im of [ ...this.drivers, this.roofLight ] ) im.count = on ? 1 : 0;

	}

	private cbox = new THREE.Box3();
	private visible: [ number, number, THREE.Matrix4 ][] = [];
	private stopped = new Set<number>();

	/** Nearest ground car to p within r (index, or -1). */
	nearestGround( p: THREE.Vector3, r: number ) {

		let best = - 1, bd = r * r;
		this.cars.forEach( ( c, i ) => { if ( ! c.ground ) return; const d = this.positions[ i ].distanceToSquared( p ); if ( d < bd ) { bd = d; best = i; } } );
		return best;

	}

	/** Distance from p to the nearest car (any kind). */
	nearestDist( p: THREE.Vector3 ) {

		let bd = Infinity;
		for ( const q of this.positions ) bd = Math.min( bd, q.distanceToSquared( p ) );
		return Math.sqrt( bd );

	}

	/** Take car i out of the traffic (the player stole it): it reappears later somewhere out of sight. */
	take( i: number ) {

		const c = this.cars[ i ];
		this.respawn( c, i, c.ground ? this.groundR : this.skyR, undefined, true );

	}

	/** Move a car that drifted away onto a road near the player, out of sight. */
	private respawn( c: Car, i: number, R: number, cam?: THREE.Vector3, far = false ) {

		const r = this.r, f = this.focus;
		for ( let tries = 0; tries < 30; tries ++ ) {

			const axis: 'x' | 'z' = r() < 0.5 ? 'x' : 'z';
			const lines = ( axis === 'x' ? ROAD_Z : ROAD_X ).filter( ( l ) => Math.abs( l - ( axis === 'x' ? f.z : f.x ) ) < R * 0.9 );
			if ( ! lines.length ) continue;
			const range = axis === 'x' ? X_RANGE : Z_RANGE, mid = axis === 'x' ? f.x : f.z;
			const sNew = THREE.MathUtils.clamp( mid + ( r() * 2 - 1 ) * R * 0.85, range[ 0 ], range[ 1 ] );
			const line = lines[ Math.floor( r() * lines.length ) ];
			const x = axis === 'x' ? sNew : line, z = axis === 'x' ? line : sNew;
			const d = Math.hypot( x - f.x, z - f.z );
			if ( d > R * 0.95 || ( far && d < 300 ) ) continue;
			if ( cam && d < 450 && this.frustum.containsPoint( this.sphere.center.set( x, c.y, z ) ) ) continue; // never pop in where you can see
			c.axis = axis; c.line = line; c.s = sNew; c.dir = r() < 0.5 ? 1 : - 1;
			if ( c.taxi ) { c.st = 0; c.speed = c.cruise; c.laneT = c.lane = c.base; this.stopped.delete( i ); }
			return;

		}

	}

	/** Ground cars keep their distance from the car ahead in the same lane (no driving through each other). */
	private follow() {

		const L = this.lanes;
		for ( const a of L.values() ) a.length = 0;
		this.cars.forEach( ( c, i ) => {

			if ( ! c.ground ) return;
			const k = `${c.axis}${c.line}${c.dir}${c.laneT > 4 ? 1 : 0}`;
			let a = L.get( k ); if ( ! a ) { a = []; L.set( k, a ); }
			a.push( i );

		} );
		for ( const a of L.values() ) {

			if ( ! a.length ) continue;
			const dir = this.cars[ a[ 0 ] ].dir;
			a.sort( ( p, q ) => ( this.cars[ q ].s - this.cars[ p ].s ) * dir ); // front first
			for ( let n = 0; n < a.length; n ++ ) {

				const c = this.cars[ a[ n ] ];
				if ( c.taxi && c.st !== 0 ) continue;
				const lead = n > 0 ? this.cars[ a[ n - 1 ] ] : null;
				let gap = lead ? ( lead.s - c.s ) * dir : 1e9;
				let leadV = lead ? lead.speed : 0;
				const B = this.blocker;
				if ( B && Math.abs( B.y - STREET_Y ) < 3 ) {

					// a pedestrian in the lane ahead: treat them like a stopped car
					const P = this.positions[ a[ n ] ];
					const along = c.axis === 'x' ? ( B.x - P.x ) * dir : ( B.z - P.z ) * dir;
					const lat = c.axis === 'x' ? Math.abs( B.z - P.z ) : Math.abs( B.x - P.x );
					if ( along > 0 && along < 30 && lat < 2.4 && along + 3 < gap ) { gap = along + 3; leadV = 0; } // (no lead car needed: the walker is the "car" ahead)

				}
				const want = this.parked.has( a[ n ] ) ? 0 : gap < 9 ? 0 : gap < 26 ? Math.min( c.cruise, leadV * ( gap - 9 ) / 17 + 0.5 ) : c.cruise;
				c.speed += ( want - c.speed ) * ( want < c.speed ? 0.25 : 0.04 );

			}

		}

	}

	/** Cab rides: every so often pull over to the kerb, let a passenger out, pull away. */
	private cab( c: Car, i: number, dt: number ) {

		c.timer -= dt;
		if ( c.st === 0 && c.timer < 0 ) { c.st = 1; c.laneT = 7.2; c.dropped = false; }
		if ( c.st === 1 ) {

			c.speed = Math.max( 0, c.speed - 4.5 * dt );
			if ( c.speed === 0 ) { c.st = 2; c.timer = 5 + Math.random() * 3; this.stopped.add( i ); }

		} else if ( c.st === 2 ) {

			if ( ! c.dropped && c.timer < 4 ) {

				c.dropped = true;
				const side = c.lane * c.dir + 1.6 * c.dir; // kerb side of the cab
				if ( c.axis === 'x' ) this.onDropOff( c.s, c.line + side ); else this.onDropOff( c.line - side, c.s );

			}
			if ( c.timer < 0 ) { c.st = 3; c.laneT = c.base; this.stopped.delete( i ); }

		} else if ( c.st === 3 ) {

			c.speed = Math.min( c.cruise, c.speed + 3 * dt );
			if ( c.speed === c.cruise ) { c.st = 0; c.timer = 25 + Math.random() * 50; }

		}

	}

	update( dt: number, t: number, camera?: THREE.Camera, occ?: { occluded( b: THREE.Box3 ): boolean } ) {

		const o = this.dummy;
		if ( camera ) {

			this.pv.multiplyMatrices( camera.projectionMatrix, camera.matrixWorldInverse );
			this.frustum.setFromProjectionMatrix( this.pv );

		}

		const cam = camera?.position;
		const near2 = this.near * this.near, far2 = this.far * this.far;
		const slot = [ [ 0, 0, 0 ], [ 0, 0, 0 ] ];
		this.follow();
		for ( let i = 0; i < this.cars.length; i ++ ) {

			const c = this.cars[ i ];
			const range = c.axis === 'x' ? X_RANGE : Z_RANGE;
			if ( c.taxi ) this.cab( c, i, dt );
			if ( c.ground ) {

				// pass a cab stopped at the kerb ahead: swing out to the inner lane, then back
				let blocked = false;
				if ( c.base > 4 ) for ( const k of this.stopped ) { const o = this.cars[ k ]; if ( o !== c && o.axis === c.axis && o.line === c.line && o.dir === c.dir ) { const ahead = ( o.s - c.s ) * c.dir; if ( ahead > - 8 && ahead < 40 ) blocked = true; } }
				if ( ! c.taxi || c.st === 0 ) c.laneT = blocked ? 2.1 : c.base;
				c.lane += ( c.laneT - c.lane ) * Math.min( 1, dt * 1.2 );

			}
			// brake lights: on while the car sheds speed (following, a pedestrian, a cab pulling over) or waits
			const prev = this.lastSpeed[ i ] ?? c.speed;
			this.lastSpeed[ i ] = c.speed;
			const braking = dt > 0 && ( ( prev - c.speed ) / dt > 1.2 || ( c.speed < 0.5 && c.ground ) );
			this.brakeT[ i ] = braking ? 0.4 : Math.max( 0, ( this.brakeT[ i ] ?? 0 ) - dt );
			c.s += c.speed * c.dir * dt;
			if ( c.s > range[ 1 ] ) c.s = range[ 0 ];
			if ( c.s < range[ 0 ] ) c.s = range[ 1 ];
			// right-hand traffic: offset to the right of travel direction
			const side = c.lane * c.dir;
			const air = c.y > STREET_Y + 5;
			const y = c.y + ( air ? Math.sin( t * 0.9 + c.bob ) * 0.4 : 0 );
			const P = this.positions[ i ];
			if ( c.axis === 'x' ) P.set( c.s, y, c.line + side ); else P.set( c.line - side, y, c.s );
			const R = c.ground ? this.groundR : this.skyR;
			if ( ( P.x - this.focus.x ) ** 2 + ( P.z - this.focus.z ) ** 2 > R * R ) { this.respawn( c, i, R, cam ); continue; }
			if ( ! cam ) continue;

			// cull: too far, or outside the view frustum
			const d2 = P.distanceToSquared( cam );
			if ( d2 > far2 ) continue;
			this.sphere.center.copy( P );
			if ( ! this.frustum.intersectsSphere( this.sphere ) ) continue;
			if ( occ && d2 > 3600 ) { this.cbox.min.set( P.x - 3, P.y - 1, P.z - 3 ); this.cbox.max.set( P.x + 3, P.y + 2.5, P.z + 3 ); if ( occ.occluded( this.cbox ) ) continue; }

			const lod = d2 < near2 ? 0 : 1;
			o.position.copy( P );
			if ( c.axis === 'x' ) o.rotation.set( 0, c.dir > 0 ? - Math.PI / 2 : Math.PI / 2, air ? Math.sin( t * 0.7 + c.bob ) * 0.03 : 0 );
			else o.rotation.set( 0, c.dir > 0 ? Math.PI : 0, air ? Math.sin( t * 0.7 + c.bob ) * 0.03 : 0 );
			o.updateMatrix();
			const k = slot[ lod ][ c.design ] ++;
			const row = this.meshes[ lod ][ c.design ];
			for ( const im of row ) if ( im ) im.setMatrixAt( k, o.matrix );
			row[ 0 ].setColorAt( k, this.colors[ i ] );
			row[ 4 ].setColorAt( k, this.brakeT[ i ] > 0 ? CityTraffic.LAMP_ON : CityTraffic.LAMP_OFF );
			if ( lod === 0 || c.taxi ) this.visible.push( [ i, lod, o.matrix.clone() ] ); // drivers / roof lights only

		}

		// drivers in every near car, amber roof light on every visible cab
		const dn = [ 0, 0, 0 ];
		let rl = 0;
		for ( const [ i, lod, m ] of this.visible ) {

			const c = this.cars[ i ];
			if ( lod === 0 ) { this._m.makeTranslation( this.seat[ c.design ] ).premultiply( m ); this.drivers[ c.design ].setMatrixAt( dn[ c.design ] ++, this._m ); }
			if ( c.taxi ) { this._m.makeTranslation( 0, this.roofY, 0.2 ).premultiply( m ); this.roofLight.setMatrixAt( rl ++, this._m ); }

		}
		this.visible.length = 0;
		this.drivers.forEach( ( im, d ) => { im.count = dn[ d ]; if ( dn[ d ] ) im.instanceMatrix.needsUpdate = true; } );
		this.roofLight.count = rl; if ( rl ) this.roofLight.instanceMatrix.needsUpdate = true;

		let drawn = 0;
		for ( let lod = 0; lod < 2; lod ++ ) for ( let d = 0; d < 3; d ++ ) {

			const n = slot[ lod ][ d ];
			drawn += n;
			for ( const im of this.meshes[ lod ][ d ] ) {

				if ( ! im ) continue;
				im.count = n;
				if ( n ) { im.instanceMatrix.needsUpdate = true; im.instanceMatrix.clearUpdateRanges(); im.instanceMatrix.addUpdateRange( 0, n * 16 ); }

			}

			for ( const part of [ 0, 4 ] ) {

				const pc = this.meshes[ lod ][ d ][ part ].instanceColor;
				if ( pc && n ) { pc.needsUpdate = true; pc.clearUpdateRanges(); pc.addUpdateRange( 0, n * 3 ); }

			}

		}

		this.drawn = drawn;

	}

}
