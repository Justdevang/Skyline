/**
 * Rigid-body physics (Rapier, a production physics engine compiled to WebAssembly).
 *
 *  - Fixed 120 Hz simulation step with an accumulator; renderers interpolate between the last two
 *    physics states (the standard "fix your timestep" loop used by games), so motion is smooth at
 *    any frame rate and physics behaves identically on every machine.
 *  - Every building / roof / walkway volume is a static cuboid collider; the ground is a slab.
 *  - Nearby traffic cars get kinematic colliders, so you can actually hit them.
 */
import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three/webgpu';
import { STREET_Y, solidShape, type ColliderSource } from '../world/layout';

export type R = typeof RAPIER;

/** Collision groups (Rapier packs membership in the high 16 bits, the groups it collides with in the low 16). */
export const GROUP_CAR = 0x0002, GROUP_TRAFFIC = 0x0004;
export const groups = ( member: number, filter = 0xffff ) => ( member << 16 ) | filter;

const _v1 = new THREE.Vector3(), _c = new THREE.Vector3(), _pos = new THREE.Vector3(), _scl = new THREE.Vector3(), _q = new THREE.Quaternion();

/** The octagonal towers' exact prism (8 sides, corners at radius r, rotated π/8 like the render). */
function octPrism( r: number, hy: number ) {

	const pts = new Float32Array( 16 * 3 );
	for ( let k = 0; k < 8; k ++ ) {

		const a = k * Math.PI / 4 + Math.PI / 8;
		for ( let s = 0; s < 2; s ++ ) {

			const o = ( k * 2 + s ) * 3;
			pts[ o ] = r * Math.sin( a ); pts[ o + 1 ] = s ? hy : - hy; pts[ o + 2 ] = r * Math.cos( a );

		}

	}

	return pts;

}

export class Physics {

	R!: R;
	world!: RAPIER.World;
	readonly h = 1 / 120;
	private acc = 0;
	/** 0..1 — how far between the previous and current physics state the render is */
	alpha = 1;
	private fixed!: RAPIER.RigidBody;
	private kin: RAPIER.RigidBody[] = [];

	static async create( solids: THREE.Box3[] ) {

		const p = new Physics();
		await RAPIER.init();
		p.R = RAPIER;
		p.world = new RAPIER.World( { x: 0, y: - 9.81, z: 0 } );
		p.world.timestep = p.h;
		p.fixed = p.world.createRigidBody( RAPIER.RigidBodyDesc.fixed() );
		// ground: tiles, not one slab. Contact precision falls with a shape's size: on a single 8 km slab the
		// character controller sank 15-20 cm into the street whenever it moved (feet inside the road). A 280 m
		// tile is exact to a few millimetres. Tile edges sit on block centres (multiples of 280 m), away from
		// the roads, and the tiles are coplanar, so nothing catches on a seam.
		const T = 140; // half tile
		for ( let x = - 4200; x < 4200; x += T * 2 ) for ( let z = - 4200; z < 4200; z += T * 2 ) {

			p.world.createCollider( RAPIER.ColliderDesc.cuboid( T, 2, T ).setTranslation( x + T, STREET_Y - 2, z + T ).setFriction( 0.8 ), p.fixed );

		}
		for ( const b of solids ) p.addBox( b );
		return p;

	}

	/** Collider counts by type, for the debug overlay and tests. */
	stats = { box: 0, cyl: 0, oct: 0, obox: 0, mesh: 0, tris: 0 };

	addBox( b: THREE.Box3 ) {

		const hx = ( b.max.x - b.min.x ) / 2, hy = ( b.max.y - b.min.y ) / 2, hz = ( b.max.z - b.min.z ) / 2;
		if ( hx <= 0.01 || hy <= 0.01 || hz <= 0.01 ) return;
		const sh = solidShape.get( b );
		let desc: RAPIER.ColliderDesc | null;
		if ( sh?.kind === 'cyl' ) {

			// round tower: a true cylinder, so turning past it never hits an invisible corner
			desc = this.R.ColliderDesc.cylinder( hy, sh.r ); this.stats.cyl ++;

		} else if ( sh?.kind === 'oct' ) {

			desc = this.R.ColliderDesc.convexHull( octPrism( sh.r, hy ) ); this.stats.oct ++;

		} else { desc = this.R.ColliderDesc.cuboid( hx, hy, hz ); this.stats.box ++; }
		if ( ! desc ) return;
		this.world.createCollider( desc.setTranslation( sh ? sh.x : b.min.x + hx, b.min.y + hy, sh ? sh.z : b.min.z + hz ).setFriction( 0.6 ).setRestitution( 0.1 ), this.fixed );

	}

	/** A removable static box (mission props); returns a function that takes it out again. */
	addTempBox( b: THREE.Box3 ) {

		const c = new THREE.Vector3(), h = new THREE.Vector3();
		b.getCenter( c ); b.getSize( h ).multiplyScalar( 0.5 );
		if ( h.x <= 0.01 || h.y <= 0.01 || h.z <= 0.01 ) return () => {};
		const col = this.world.createCollider( this.R.ColliderDesc.cuboid( h.x, h.y, h.z ).setTranslation( c.x, c.y, c.z ).setFriction( 0.6 ), this.fixed );
		return () => { if ( this.world.getCollider( col.handle ) ) this.world.removeCollider( col, false ); };

	}

	/**
	 * Colliders that match visible geometry exactly: box-shaped pieces become rotated boxes, anything
	 * else becomes a static triangle mesh (batched). `matrices` place copies of `geo` in the world.
	 */
	addGeometry( geo: THREE.BufferGeometry, matrices: THREE.Matrix4[] ) {

		if ( ! matrices.length ) return;
		const p: any = ( geo as any ).parameters;
		if ( geo.type === 'BoxGeometry' && p ) {

			geo.boundingBox || geo.computeBoundingBox();
			const c0 = geo.boundingBox!.getCenter( _v1 );
			for ( const m of matrices ) {

				m.decompose( _pos, _q, _scl );
				const hx = Math.abs( p.width * _scl.x ) / 2, hy = Math.abs( p.height * _scl.y ) / 2, hz = Math.abs( p.depth * _scl.z ) / 2;
				if ( hx < 0.02 || hy < 0.02 || hz < 0.02 ) continue;
				_c.copy( c0 ).applyMatrix4( m );
				this.world.createCollider( this.R.ColliderDesc.cuboid( hx, hy, hz ).setTranslation( _c.x, _c.y, _c.z )
					.setRotation( { x: _q.x, y: _q.y, z: _q.z, w: _q.w } ).setFriction( 0.6 ).setRestitution( 0.1 ), this.fixed );
				this.stats.obox ++;

			}

			return;

		}

		// triangle mesh: merge copies into batches of ~60k triangles
		const pos = geo.getAttribute( 'position' );
		const idx = geo.index ? geo.index.array : null;
		const triCount = idx ? idx.length / 3 : pos.count / 3;
		const per = Math.max( 1, Math.floor( 60000 / Math.max( 1, triCount ) ) );
		for ( let start = 0; start < matrices.length; start += per ) {

			const batch = matrices.slice( start, start + per );
			const verts = new Float32Array( batch.length * pos.count * 3 );
			const ind = new Uint32Array( batch.length * triCount * 3 );
			batch.forEach( ( m, k ) => {

				for ( let i = 0; i < pos.count; i ++ ) {

					_c.fromBufferAttribute( pos, i ).applyMatrix4( m );
					const o = ( k * pos.count + i ) * 3;
					verts[ o ] = _c.x; verts[ o + 1 ] = _c.y; verts[ o + 2 ] = _c.z;

				}

				const base = k * pos.count, io = k * triCount * 3;
				for ( let i = 0; i < triCount * 3; i ++ ) ind[ io + i ] = base + ( idx ? idx[ i ] : i );

			} );
			const d = this.R.ColliderDesc.trimesh( verts, ind );
			if ( d ) { this.world.createCollider( d.setFriction( 0.6 ).setRestitution( 0.1 ), this.fixed ); this.stats.mesh ++; this.stats.tris += ind.length / 3; }

		}

	}

	addSources( sources: ColliderSource[] ) { for ( const s of sources ) this.addGeometry( s.geo, s.matrices ); }

	/**
	 * Every visible solid mesh under `root` (meshes and instanced meshes). Skips subtrees marked
	 * `userData.noCollide`, transparent / additive effects, lines, points and sprites.
	 */
	addObject( root: THREE.Object3D ) {

		root.updateMatrixWorld( true );
		const visit = ( o: THREE.Object3D ) => {

			if ( o.userData.noCollide || ! o.visible ) return;
			const mesh = o as THREE.Mesh;
			if ( ( mesh as any ).isMesh && ! ( o as any ).isSkinnedMesh ) {

				const mat = mesh.material as THREE.Material;
				const effect = mat && ( mat.transparent || mat.blending === THREE.AdditiveBlending || mat.depthWrite === false );
				if ( ! effect ) {

					if ( ( o as any ).isInstancedMesh ) {

						const im = o as THREE.InstancedMesh, ms: THREE.Matrix4[] = [];
						for ( let i = 0; i < im.count; i ++ ) { const m = new THREE.Matrix4(); im.getMatrixAt( i, m ); ms.push( m.premultiply( im.matrixWorld ) ); }
						this.addGeometry( mesh.geometry, ms );

					} else this.addGeometry( mesh.geometry, [ mesh.matrixWorld.clone() ] );

				}

			}

			for ( const c of o.children ) visit( c );

		};
		visit( root );

	}

	/** Pool of kinematic boxes that follow the traffic cars nearest the player. */
	ensureKinematic( n: number ) {

		while ( this.kin.length < n ) {

			const b = this.world.createRigidBody( this.R.RigidBodyDesc.kinematicPositionBased().setTranslation( 0, - 5000 - this.kin.length * 10, 0 ) );
			this.world.createCollider( this.R.ColliderDesc.roundCuboid( 0.85, 0.45, 2.2, 0.15 ).setTranslation( 0, 0.6, 0 ).setFriction( 0.4 ).setRestitution( 0.2 )
				.setCollisionGroups( groups( GROUP_TRAFFIC ) ), b );
			this.kin.push( b );

		}

		return this.kin;

	}

	/**
	 * One fixed step. Rapier 0.21's `World.step()` ends with `mapNewSoftBodies()`, which re-syncs every body
	 * and collider handle with its JS wrapper (a wasm→JS callback per collider, plus a `contains` per mapped
	 * collider): with the city's thousands of static colliders that was ~6% of the main thread at 2 steps
	 * per frame. Here colliders are only added/removed through `createCollider` / `removeCollider`, which keep
	 * the wrappers in sync themselves, and the step never adds or removes anything (no soft bodies), so
	 * running the pipeline directly is equivalent. Falls back to `world.step()` if the internals change.
	 */
	private stepWorld() {

		const w = this.world as any;
		const pipe = w.physicsPipeline;
		if ( pipe?.step && w.islands && w.softBodies && w.ccdSolver ) {

			pipe.step( w.gravity, w.integrationParameters, w.islands, w.broadPhase, w.narrowPhase, w.bodies, w.colliders, w.softBodies, w.impulseJoints, w.multibodyJoints, w.ccdSolver, undefined, undefined );

		} else this.world.step();

	}

	/**
	 * Advance by a frame's dt in fixed steps. `before(h)` applies forces each step, `after()` records
	 * state after each step. Returns the number of steps taken.
	 */
	step( dt: number, before: ( h: number ) => void, after: () => void ) {

		this.acc = Math.min( this.acc + dt, this.h * 8 ); // never spiral: at most 8 steps per frame
		let n = 0;
		while ( this.acc >= this.h ) {

			before( this.h );
			this.stepWorld();
			after();
			this.acc -= this.h;
			n ++;

		}

		this.alpha = this.acc / this.h;
		if ( n ) this.stepped = true;
		return n;

	}

	private stepped = false;
	/**
	 * Rays only see colliders once the world has stepped (the broad phase is built in the step). Before
	 * the first real step (a mission started straight from the menu) take one microsecond-long step.
	 */
	syncQueries() {

		if ( this.stepped ) return;
		const ip = this.world.integrationParameters, dt = ip.dt;
		ip.dt = 1e-6;
		this.stepWorld();
		ip.dt = dt;
		this.stepped = true;

	}

}
