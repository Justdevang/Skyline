/**
 * Breakable street furniture: lamp posts snap off when a car hits them fast enough.
 *
 * Every post has its own static cylinder collider, so at walking pace it is as solid as a real post.
 * A car arriving faster than BREAK_SPEED never meets that collider: the post is swapped for a
 * dynamic 80 kg rigid body the moment the car is about to reach it, and pushed with the momentum a
 * 1.5 t car hands to it. It folds over and flies off, and the car only loses the speed that costs it
 * (~10 %) instead of stopping dead against an unbreakable pole. Knocked-over posts are cleared after
 * a while and stand again once the player is well away (out of sight).
 */
import * as THREE from 'three/webgpu';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { Physics } from '../game/physics';
import type { StreetLights } from './streets';

const BREAK_SPEED = 5; // m/s (18 km/h): slower than this and the post holds
const POST_MASS = 80, CAR_MASS = 1500;
const MAX_DEBRIS = 14, DEBRIS_LIFE = 25, RESTORE_AFTER = 40, RESTORE_DIST = 260;
const CELL = 20;

interface Post { m: THREE.Matrix4; x: number; z: number; y: number; col: RAPIER.Collider | null; brokenAt: number }
interface Debris { body: RAPIER.RigidBody; mesh: THREE.Group; born: number }

export interface Rammer { root: THREE.Object3D; velocity: THREE.Vector3; rb: RAPIER.RigidBody | null }

export class Breakables {

	group = new THREE.Group();
	private posts: Post[] = [];
	private cells = new Map<string, Post[]>();
	private debris: Debris[] = [];
	private fixed: RAPIER.RigidBody;
	private time = 0;
	broken = 0;
	/** called with the hit's strength (m/s of speed the car gave the post) for camera shake + sound */
	onBreak: ( strength: number, at: THREE.Vector3 ) => void = () => {};

	constructor( private phys: Physics, private lights: StreetLights ) {

		this.fixed = phys.world.createRigidBody( phys.R.RigidBodyDesc.fixed() );
		const p = new THREE.Vector3();
		for ( const m of lights.posts ) {

			p.setFromMatrixPosition( m );
			const post: Post = { m, x: p.x, z: p.z, y: p.y, col: null, brokenAt: - 1 };
			post.col = this.solid( post );
			this.posts.push( post );
			const k = this.key( p.x, p.z );
			( this.cells.get( k ) ?? this.cells.set( k, [] ).get( k )! ).push( post );

		}

	}

	private key( x: number, z: number ) { return `${Math.floor( x / CELL )},${Math.floor( z / CELL )}`; }

	private solid( p: Post ) {

		const R = this.phys.R;
		return this.phys.world.createCollider( R.ColliderDesc.cylinder( 4.5, 0.16 ).setTranslation( p.x, p.y + 4.5, p.z ).setFriction( 0.6 ).setRestitution( 0.1 ), this.fixed );

	}

	/** Once per frame, after the car moved: break any post the car is about to hit at speed. */
	update( dt: number, car: Rammer, player: THREE.Vector3, camera: THREE.Camera ) {

		this.time += dt;
		const v = car.velocity, speed = Math.hypot( v.x, v.z );
		if ( speed > BREAK_SPEED && car.rb ) {

			const c = car.root.position;
			const q = car.root.quaternion, inv = _q.copy( q ).invert();
			// the car's footprint (1.9 × 4.8 m) plus where it will be over the next frame or two
			const ahead = speed * Math.max( dt, 1 / 60 ) * 2 + 0.35;
			const cx = Math.floor( c.x / CELL ), cz = Math.floor( c.z / CELL );
			for ( let i = - 1; i <= 1; i ++ ) for ( let j = - 1; j <= 1; j ++ ) for ( const p of this.cells.get( `${cx + i},${cz + j}` ) ?? [] ) {

				if ( ! p.col || c.y < p.y - 1.5 || c.y > p.y + 9.2 ) continue;
				const l = _a.set( p.x - c.x, 0, p.z - c.z ).applyQuaternion( inv ); // post in the car's frame (x right, -z ahead)
				const lv = _b.copy( v ).applyQuaternion( inv );
				// grow the box in the direction the car is moving
				const ex = 0.95 + 0.16 + ( Math.sign( l.x ) === Math.sign( lv.x ) ? Math.abs( lv.x ) / speed * ahead : 0 );
				const ez = 2.4 + 0.16 + ( Math.sign( l.z ) === Math.sign( lv.z ) ? Math.abs( lv.z ) / speed * ahead : 0 );
				if ( Math.abs( l.x ) < ex && Math.abs( l.z ) < ez ) this.knock( p, car, c.y );

			}

		}

		// debris follows its rigid body; old pieces are cleared, posts stand again once out of sight
		for ( const d of this.debris ) {

			const t = d.body.translation(), r = d.body.rotation();
			d.mesh.position.set( t.x, t.y, t.z ); d.mesh.quaternion.set( r.x, r.y, r.z, r.w );

		}

		while ( this.debris.length > MAX_DEBRIS || ( this.debris.length && this.time - this.debris[ 0 ].born > DEBRIS_LIFE && this.debris[ 0 ].mesh.position.distanceTo( camera.position ) > 60 ) ) this.clear( this.debris.shift()! );
		if ( this.broken ) for ( const p of this.posts ) {

			if ( p.col || this.time - p.brokenAt < RESTORE_AFTER || Math.hypot( p.x - player.x, p.z - player.z ) < RESTORE_DIST ) continue;
			p.col = this.solid( p ); this.lights.grid.setItemVisible( p.m, true ); this.broken --;

		}

	}

	private knock( p: Post, car: Rammer, carY: number ) {

		const W = this.phys.world, R = this.phys.R;
		W.removeCollider( p.col!, false ); p.col = null; p.brokenAt = this.time; this.broken ++;
		this.lights.grid.setItemVisible( p.m, false );
		// the same post as a free body: origin at its base, mass in its 9 m column (centre of mass 4.5 m up)
		const q = _q.setFromRotationMatrix( p.m );
		const body = W.createRigidBody( R.RigidBodyDesc.dynamic().setTranslation( p.x, p.y + 0.02, p.z ).setRotation( q ).setCcdEnabled( true ).setAngularDamping( 0.2 ).setLinearDamping( 0.05 ) );
		W.createCollider( R.ColliderDesc.cylinder( 4.5, 0.16 ).setTranslation( 0, 4.5, 0 ).setMass( POST_MASS ).setFriction( 0.7 ).setRestitution( 0.2 ), body );
		// elastic-ish hit at bumper height: the post leaves at up to ~1.9 × the car's speed (2M/(M+m)),
		// the car keeps (M - m)/(M + m) ≈ 90 % of its speed along the hit
		const v = car.velocity;
		const k = 2 * CAR_MASS / ( CAR_MASS + POST_MASS ) * 0.8;
		const hitY = THREE.MathUtils.clamp( carY + 0.6 - p.y, 0.3, 8.5 );
		body.applyImpulseAtPoint( { x: v.x * POST_MASS * k, y: Math.max( 0, v.y ) * POST_MASS * k + POST_MASS * 2, z: v.z * POST_MASS * k }, { x: p.x, y: p.y + hitY, z: p.z }, true );
		const keep = ( CAR_MASS - POST_MASS * 0.8 ) / ( CAR_MASS + POST_MASS );
		const lv = car.rb!.linvel();
		car.rb!.setLinvel( { x: lv.x * keep, y: lv.y, z: lv.z * keep }, true );
		const mesh = new THREE.Group();
		mesh.add( new THREE.Mesh( this.lights.postGeo, this.lights.postMat ), new THREE.Mesh( this.lights.headGeo, this.lights.headMat ) );
		mesh.children.forEach( ( c ) => { c.castShadow = true; } );
		mesh.position.set( p.x, p.y, p.z ); mesh.quaternion.copy( q );
		this.group.add( mesh );
		this.debris.push( { body, mesh, born: this.time } );
		this.onBreak( Math.hypot( v.x, v.z ), _a.set( p.x, carY, p.z ) );

	}

	private clear( d: Debris ) { this.phys.world.removeRigidBody( d.body ); this.group.remove( d.mesh ); }

}

const _q = new THREE.Quaternion(), _a = new THREE.Vector3(), _b = new THREE.Vector3();
