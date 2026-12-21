/**
 * Halcyon Police Department: wanted level (0–5 stars), pursuit cruisers, evading and getting busted.
 *
 *  - Crimes (crashing into traffic, ramming a cruiser, stealing a car) raise the wanted level.
 *  - Cruisers (black-and-white interceptors with a red/blue light bar) spawn out of sight and chase you:
 *    in the air, down the streets, and on foot (they set down next to you). More stars → more, faster units.
 *  - They are kinematic bodies in the physics world, so they really ram your car and block it in.
 *  - Break line of sight long enough and the search is called off. Stop next to a cruiser for a few
 *    seconds and you're busted: a fine, and the slate is wiped.
 */
import * as THREE from 'three/webgpu';
import type RAPIER from '@dimforge/rapier3d-compat';
import { uniform } from 'three/tsl';
import { buildCarGroup } from './carModels';
import { emissiveMaterial } from '../materials/common';
import { makeFlyer, steer, type Flyer } from './aiflyer';
import type { SolidWorld } from './collision';
import type { Physics } from './physics';
import { STREET_Y } from '../world/layout';

interface Unit {
	f: Flyer;
	g: THREE.Group;
	red: THREE.Mesh; blue: THREE.Mesh;
	body: RAPIER.RigidBody;
	leaving: number; // > 0: called off, flying away (s left)
	slot: THREE.Vector3; // where around the suspect this unit wants to be
	phase: number;
}

const UNITS_FOR = [ 0, 2, 3, 4, 6, 8 ];
const SPEED_FOR = [ 0, 42, 52, 62, 74, 86 ];
const _q = new THREE.Quaternion(), _e = new THREE.Euler(), _t = new THREE.Vector3(), _dir = new THREE.Vector3();

export class Police {

	stars = 0;
	units: Unit[] = [];
	group = new THREE.Group();
	/** seconds since any unit last saw the suspect */
	unseen = 0;
	/** 0..1 how close the nearest cruiser is (siren loudness) */
	siren = 0;
	onBusted: ( fine: number ) => void = () => {};
	onEvaded: ( stars: number ) => void = () => {};
	onStars: ( n: number, searching: boolean ) => void = () => {};
	private lastCrime = - 99;
	private clock = 0;
	private bustT = 0;
	private spawnT = 0;
	private pool: Unit[] = [];
	private matRed = emissiveMaterial( 0xff2236, 14 );
	private matBlue = emissiveMaterial( 0x2a6bff, 16 );

	constructor( scene: THREE.Scene, private phys: Physics, private world: SolidWorld ) {

		scene.add( this.group );

	}

	/** Warm the shaders at load: one hidden unit drawn once. */
	warmup( on: boolean, at: THREE.Vector3 ) {

		if ( on ) { const u = this.spawnUnit( at ); u.g.visible = true; } else this.clear( true );

	}

	/** Something illegal happened. `min`: the wanted level it brings you to at least; `add`: stars on top. */
	crime( add: number, min = 0, why = '' ) {

		// the cooldown stops repeated bumps from stacking stars; raising the level to a floor (a scripted alert) always applies
		if ( this.clock - this.lastCrime < 1.2 && add < 2 && min <= this.stars ) return;
		this.lastCrime = this.clock;
		const before = this.stars;
		this.stars = Math.min( 5, Math.max( min, this.stars + add ) );
		this.unseen = 0;
		if ( this.stars !== before ) { this.onStars( this.stars, false ); this.why = why; }

	}

	why = '';

	clear( instant = false ) {

		this.stars = 0; this.unseen = 0; this.bustT = 0;
		for ( const u of this.units ) u.leaving = instant ? 0.001 : 10;
		this.onStars( 0, false );

	}

	private spawnUnit( near: THREE.Vector3 ) {

		let u = this.pool.pop();
		if ( ! u ) {

			const lamp = uniform( 1 );
			const g = buildCarGroup( 'interceptor', 0xeef0f2, lamp );
			g.traverse( ( o ) => { o.castShadow = false; } );
			// black lower half: a slim dark skirt box so the cruiser reads black-and-white
			const box = new THREE.Box3().setFromObject( g );
			const skirt = new THREE.Mesh( new THREE.BoxGeometry( ( box.max.x - box.min.x ) * 1.01, ( box.max.y - box.min.y ) * 0.28, ( box.max.z - box.min.z ) * 0.86 ), new THREE.MeshStandardNodeMaterial( { color: 0x0b0c0e, roughness: 0.35, metalness: 0.6 } ) );
			skirt.position.set( ( box.min.x + box.max.x ) / 2, box.min.y + ( box.max.y - box.min.y ) * 0.2, ( box.min.z + box.max.z ) / 2 );
			g.add( skirt );
			// light bar
			const bar = new THREE.Mesh( new THREE.BoxGeometry( 1.2, 0.1, 0.26 ), new THREE.MeshStandardNodeMaterial( { color: 0x15171a, roughness: 0.4, metalness: 0.7 } ) );
			bar.position.set( 0, box.max.y + 0.04, ( box.min.z + box.max.z ) / 2 + 0.1 );
			const red = new THREE.Mesh( new THREE.BoxGeometry( 0.52, 0.12, 0.24 ), this.matRed );
			const blue = new THREE.Mesh( new THREE.BoxGeometry( 0.52, 0.12, 0.24 ), this.matBlue );
			red.position.set( - 0.3, 0.06, 0 ); blue.position.set( 0.3, 0.06, 0 );
			bar.add( red, blue );
			g.add( bar );
			const R = this.phys.R;
			const body = this.phys.world.createRigidBody( R.RigidBodyDesc.kinematicPositionBased().setTranslation( 0, - 7000, 0 ) );
			this.phys.world.createCollider( R.ColliderDesc.roundCuboid( 0.85, 0.45, 2.2, 0.15 ).setTranslation( 0, 0.6, 0 ).setFriction( 0.4 ).setRestitution( 0.25 ), body );
			u = { f: Object.assign( makeFlyer( near ), { lamp } ), g, red, blue, body, leaving: 0, slot: new THREE.Vector3(), phase: Math.random() * 10 };

		}

		u.f.pos.copy( near ); u.f.vel.set( 0, 0, 0 ); u.leaving = 0;
		u.body.setTranslation( { x: near.x, y: near.y, z: near.z }, true );
		u.g.visible = true;
		this.group.add( u.g );
		this.units.push( u );
		return u;

	}

	private removeUnit( i: number ) {

		const u = this.units[ i ];
		this.units.splice( i, 1 );
		this.group.remove( u.g );
		u.body.setTranslation( { x: 0, y: - 7000 - this.pool.length * 10, z: 0 }, true );
		this.pool.push( u );

	}

	/** Spawn point out of sight, `r` metres from the suspect, clear of buildings. */
	private spawnSpot( p: THREE.Vector3, camera: THREE.Camera ) {

		const fwd = _dir.set( 0, 0, - 1 ).applyQuaternion( camera.quaternion ).setY( 0 ).normalize();
		for ( let k = 0; k < 12; k ++ ) {

			const a = Math.atan2( - fwd.x, - fwd.z ) + Math.PI + ( Math.random() - 0.5 ) * 2.4; // mostly behind the camera
			const r = 170 + Math.random() * 110;
			_t.set( p.x - Math.sin( a ) * r, Math.max( STREET_Y + 6, p.y + 10 + Math.random() * 25 ), p.z - Math.cos( a ) * r );
			if ( this.world.clearance( _t, 6 ) >= 5 ) return _t.clone();

		}
		return new THREE.Vector3( p.x, p.y + 120, p.z );

	}

	/**
	 * @param target  the suspect (car root or player feet)
	 * @param tvel    their velocity
	 * @param onFoot  on foot: units set down beside them instead of ramming
	 * @param still   suspect is stopped (for busting)
	 */
	update( dt: number, target: THREE.Vector3, tvel: THREE.Vector3, onFoot: boolean, still: boolean, camera: THREE.Camera, active: boolean ) {

		this.clock += dt;
		if ( ! active && this.stars > 0 ) this.clear( true );

		// reinforcements
		const want = UNITS_FOR[ this.stars ];
		const chasing = this.units.filter( ( u ) => ! u.leaving ).length;
		this.spawnT -= dt;
		if ( chasing < want && this.spawnT <= 0 ) { this.spawnUnit( this.spawnSpot( target, camera ) ); this.spawnT = 2.5; }

		// line of sight + bust check
		let seen = false, nearest = 1e9;
		const t = this.clock;
		this.units.forEach( ( u, i ) => {

			const d = u.f.pos.distanceTo( target );
			nearest = Math.min( nearest, d );
			if ( ! seen && ! u.leaving && d < 160 ) {

				_dir.copy( target ).sub( u.f.pos ).normalize();
				if ( this.world.raycast( u.f.pos, _dir, d ) >= d - 2 ) seen = true;

			}
			// spread out around the suspect: one behind, the others flanking / boxing in
			const k = i % 6, ang = [ 0, 2.4, - 2.4, 1.2, - 1.2, Math.PI ][ k ];
			u.slot.set( Math.sin( ang ), 0, Math.cos( ang ) );

		} );
		if ( this.stars > 0 ) {

			this.unseen = seen ? 0 : this.unseen + dt;
			const giveUp = 9 + this.stars * 3;
			this.onStars( this.stars, this.unseen > 2 );
			if ( this.unseen > giveUp ) { const s = this.stars; this.clear(); this.onEvaded( s ); }

			if ( still && nearest < ( onFoot ? 7 : 9 ) ) {

				this.bustT += dt;
				if ( this.bustT > 3 ) { const fine = 120 * this.stars; this.clear(); this.onBusted( fine ); }

			} else this.bustT = Math.max( 0, this.bustT - dt * 2 );

		}

		this.siren = this.stars > 0 || this.units.some( ( u ) => ! u.leaving ) ? THREE.MathUtils.clamp( 1 - ( nearest - 25 ) / 380, 0, 1 ) : 0;

		// drive
		const maxS = SPEED_FOR[ Math.max( 1, this.stars ) ];
		for ( let i = this.units.length - 1; i >= 0; i -- ) {

			const u = this.units[ i ];
			if ( u.leaving ) {

				u.leaving -= dt;
				_t.copy( u.f.pos ).add( _dir.set( u.f.pos.x - target.x, 0, u.f.pos.z - target.z ).normalize().multiplyScalar( 200 ) ).setY( u.f.pos.y + 80 );
				steer( u.f, _t, null, { maxSpeed: 50, grip: 2, arrive: 5 }, dt, this.world );
				if ( u.leaving <= 0 || u.f.pos.distanceTo( target ) > 600 ) { this.removeUnit( i ); continue; }

			} else {

				// lead the suspect a little; stop beside them on foot, ram from the slot when driving
				// box the suspect in: close up when they stop, hang off their flanks while they run
				const off = still ? ( onFoot ? 4.5 : 5 ) : onFoot ? 5.5 : Math.max( 0, 9 - tvel.length() * 0.15 );
				const yawT = Math.atan2( - tvel.x, - tvel.z );
				const sx = u.slot.x * Math.cos( yawT ) + u.slot.z * Math.sin( yawT ), sz = - u.slot.x * Math.sin( yawT ) + u.slot.z * Math.cos( yawT );
				_t.copy( target ).addScaledVector( tvel, onFoot ? 0 : 0.35 );
				_t.x += sx * off; _t.z += sz * off; _t.y += onFoot ? 0.2 : 0.3;
				steer( u.f, _t, tvel, { maxSpeed: maxS, grip: 2.6, arrive: onFoot ? 14 : 10 }, dt, this.world );
				// keep apart from each other
				for ( const o of this.units ) if ( o !== u ) { const d = u.f.pos.distanceTo( o.f.pos ); if ( d < 6 && d > 0.01 ) u.f.pos.addScaledVector( _dir.copy( u.f.pos ).sub( o.f.pos ), ( 6 - d ) / d * 0.5 ); }

			}

			// draw + physics proxy
			const f = u.f;
			_e.set( 0, f.yaw, f.bank, 'YXZ' );
			u.g.position.copy( f.pos ); u.g.rotation.copy( _e );
			_q.setFromEuler( _e );
			u.body.setNextKinematicTranslation( { x: f.pos.x, y: f.pos.y, z: f.pos.z } );
			u.body.setNextKinematicRotation( _q );
			// light bar: alternating red / blue double flash
			const ph = ( t * 2.2 + u.phase ) % 1;
			const flash = ( x: number ) => ( x % 0.5 < 0.08 || ( x % 0.5 > 0.14 && x % 0.5 < 0.22 ) );
			u.red.visible = ph < 0.5 && flash( ph );
			u.blue.visible = ph >= 0.5 && flash( ph );

		}

	}

	/** Positions of active cruisers (minimap blips, crowd avoidance). */
	positions() { return this.units.map( ( u ) => u.f.pos ); }

	/** Is a cruiser within `r` of p? */
	near( p: THREE.Vector3, r: number ) { return this.units.some( ( u ) => u.f.pos.distanceTo( p ) < r ); }

}
