/**
 * Street races against computer drivers, started anywhere with K.
 *
 * The course is generated from where you are: from the nearest intersection it runs block by block
 * along the street grid (turning at corners), at street level if you're down among the shops or
 * between the towers if you're up high. Three rivals line up beside you, count down together and
 * race checkpoint to checkpoint with the shared AI driver (aiflyer.ts): they brake for corners,
 * dodge buildings and rubber-band a little so the race stays close. Finish position pays out XP
 * and credits.
 */
import * as THREE from 'three/webgpu';
import type RAPIER from '@dimforge/rapier3d-compat';
import { uniform } from 'three/tsl';
import { buildCarGroup, type DesignName } from './carModels';
import { emissiveMaterial } from '../materials/common';
import { makeFlyer, steer, type Flyer } from './aiflyer';
import type { SolidWorld } from './collision';
import type { Physics } from './physics';
import { GRID, STREET_Y, highwayPts } from '../world/layout';
import { mulberry } from '../materials/hologram';

interface Rival {
	name: string;
	f: Flyer;
	g: THREE.Group;
	body: RAPIER.RigidBody;
	k: number; // next checkpoint
	skill: number;
	done: number; // finish time (0 = racing)
	stuck: number;
}

const NAMES = [ 'Vex', 'Kade', 'Marlo', 'Juno', 'Sable', 'Rook', 'Nyx', 'Cass' ];
const PAINT = [ 0x0b0c0e, 0xb7bcc2, 0xe6e8eb, 0x3a3e44, 0x17191c ];
const DESIGNS: DesignName[] = [ 'arrow', 'interceptor', 'hauler' ];
const ORD = [ '1st', '2nd', '3rd', '4th' ];
const _a2 = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Euler();

export interface RaceResult { place: number; time: number; xp: number; credits: number }

export class Race {

	group = new THREE.Group();
	cps: THREE.Vector3[] = [];
	rivals: Rival[] = [];
	active = false;
	/** player's next checkpoint */
	k = 0;
	t = 0;
	countdown = 0;
	title = '';
	/** mission-panel / minimap / waypoint view of the race (same shape the HUD uses for missions) */
	state: any = null;
	onCount: ( n: number ) => void = () => {};
	onCheckpoint: () => void = () => {};
	onFinish: ( r: RaceResult ) => void = () => {};
	private rings: THREE.Mesh[] = [];
	private finishT = 0;
	private lastCount = 0;
	private startYaw = 0;
	private bodies: RAPIER.RigidBody[] = [];
	private seed = 1;

	constructor( scene: THREE.Scene, private phys: Physics, private world: SolidWorld ) {

		scene.add( this.group );
		const ringGeo = new THREE.TorusGeometry( 7.5, 0.32, 10, 64 );
		this.rings = [ emissiveMaterial( 0x3fe0ff, 9 ), emissiveMaterial( 0x3fe0ff, 2.5 ), emissiveMaterial( 0xffffff, 10 ) ].map( ( m ) => new THREE.Mesh( ringGeo, m ) );
		for ( const r of this.rings ) { r.visible = false; this.group.add( r ); }

	}

	get frozen() { return this.active && this.countdown > 0; }

	/** Generate a course from `from`, heading roughly along `yaw`. */
	private course( from: THREE.Vector3, yaw: number ) {

		const r = mulberry( this.seed * 7919 + Math.floor( from.x ) );
		const P = GRID.pitch, O = GRID.offset;
		const low = from.y < STREET_Y + 40;
		const altMin = low ? STREET_Y + 4 : THREE.MathUtils.clamp( from.y - 25, - 110, 120 );
		const altMax = low ? STREET_Y + 9 : altMin + 50;
		let x = O + Math.round( ( from.x - O ) / P ) * P, z = O + Math.round( ( from.z - O ) / P ) * P;
		// first leg: the axis closest to where you're facing
		const fx = - Math.sin( yaw ), fz = - Math.cos( yaw );
		let dir = Math.abs( fx ) > Math.abs( fz ) ? new THREE.Vector2( Math.sign( fx ), 0 ) : new THREE.Vector2( 0, Math.sign( fz ) );
		const xr = [ O + ( GRID.iMin - 1 ) * P, O + GRID.iMax * P ], zr = [ O + ( GRID.jMin - 1 ) * P, O + ( GRID.jMax - 1 ) * P ];
		// can't go that way (edge of the city): turn round
		if ( x + dir.x * P * 2 < xr[ 0 ] || x + dir.x * P * 2 > xr[ 1 ] || z + dir.y * P * 2 < zr[ 0 ] || z + dir.y * P * 2 > zr[ 1 ] ) dir.multiplyScalar( - 1 );
		const start = new THREE.Vector3( x, altMin + 1, z );
		const pts: THREE.Vector3[] = [];
		let alt = ( altMin + altMax ) / 2, along = 0, blocks = 0;
		const spacing = P / 2;
		const total = 9 + Math.floor( r() * 4 ); // blocks
		while ( blocks < total ) {

			x += dir.x * spacing; z += dir.y * spacing; along += spacing;
			if ( ! low ) alt = THREE.MathUtils.clamp( alt + ( r() - 0.5 ) * 30, altMin, altMax ); else alt = altMin + r() * ( altMax - altMin );
			const pt = new THREE.Vector3( x, alt, z );
			for ( const h of highwayPts ) if ( Math.abs( h.x - pt.x ) < 22 && Math.abs( h.z - pt.z ) < 22 && Math.abs( h.y - pt.y ) < 14 ) pt.y = h.y + 18;
			// lift out of anything solid (bridges, skywalks)
			for ( let s = 0; s < 30 && this.world.clearance( pt, 9 ) < 8; s ++ ) pt.y += 5;
			pts.push( pt );
			if ( along >= P - 1 ) {

				along = 0; blocks ++;
				const opts = [ dir.clone(), new THREE.Vector2( dir.y, - dir.x ), new THREE.Vector2( - dir.y, dir.x ) ]
					.filter( ( d ) => x + d.x * P > xr[ 0 ] && x + d.x * P < xr[ 1 ] && z + d.y * P > zr[ 0 ] && z + d.y * P < zr[ 1 ] );
				// a turn every block or two keeps it a street race, not a drag strip
				if ( opts.length ) dir = r() < 0.4 && blocks > 1 ? opts[ 0 ] : opts[ 1 + Math.floor( r() * ( opts.length - 1 ) ) ] ?? opts[ 0 ];

			}

		}

		this.startYaw = Math.atan2( - ( pts[ 0 ].x - start.x ), - ( pts[ 0 ].z - start.z ) );
		return { start, pts, low };

	}

	private makeRival( i: number, at: THREE.Vector3 ): Rival {

		const lamp = uniform( 1 );
		const g = buildCarGroup( DESIGNS[ i % DESIGNS.length ], PAINT[ ( i * 2 + this.seed ) % PAINT.length ], lamp );
		// neon underglow: the racers' one splash of colour
		const box = new THREE.Box3().setFromObject( g );
		const glow = new THREE.Mesh( new THREE.BoxGeometry( ( box.max.x - box.min.x ) * 0.8, 0.04, ( box.max.z - box.min.z ) * 0.85 ), emissiveMaterial( [ 0x3fe0ff, 0xff3fae, 0x8a7dff ][ i % 3 ], 8 ) );
		glow.position.set( ( box.min.x + box.max.x ) / 2, box.min.y + 0.05, ( box.min.z + box.max.z ) / 2 );
		g.add( glow );
		g.traverse( ( o ) => { o.castShadow = false; } );
		this.group.add( g );
		const R = this.phys.R;
		let body = this.bodies.pop();
		if ( ! body ) {

			body = this.phys.world.createRigidBody( R.RigidBodyDesc.kinematicPositionBased().setTranslation( 0, - 8000, 0 ) );
			this.phys.world.createCollider( R.ColliderDesc.roundCuboid( 0.85, 0.45, 2.2, 0.15 ).setTranslation( 0, 0.6, 0 ).setFriction( 0.4 ).setRestitution( 0.25 ), body );

		}
		body.setTranslation( { x: at.x, y: at.y, z: at.z }, true );
		const f = makeFlyer( at, this.startYaw ); f.lamp = lamp;
		return { name: NAMES[ ( i + this.seed ) % NAMES.length ], f, g, body, k: 0, skill: 0.9 + i * 0.035 + Math.random() * 0.04, done: 0, stuck: 0 };

	}

	/**
	 * Start a race from the player's car. Returns where the player should be held during the countdown.
	 */
	start( from: THREE.Vector3, yaw: number, same = false ) {

		this.stop();
		if ( ! same ) this.seed ++;
		const { start, pts, low } = this.course( from, yaw );
		this.cps = pts;
		this.title = low ? 'Street race' : 'Sky race';
		// grid: you front-left, rivals beside and behind
		const fwd = _a.set( - Math.sin( this.startYaw ), 0, - Math.cos( this.startYaw ) ).clone();
		const right = new THREE.Vector3( - fwd.z, 0, fwd.x );
		const slots = [ [ 3, 0 ], [ - 3, - 9 ], [ 3, - 9 ] ];
		for ( let i = 0; i < 3; i ++ ) this.rivals.push( this.makeRival( i, start.clone().addScaledVector( right, slots[ i ][ 0 ] ).addScaledVector( fwd, slots[ i ][ 1 ] ) ) );
		this.k = 0; this.t = 0; this.misses = 0; this.countdown = 3.999; this.lastCount = 4; this.finishT = 0;
		this.active = true;
		this.state = {
			def: { id: 'race', type: 'rings', chapter: 0, title: `${this.title} · ${this.rivals.length + 1} cars`, label: this.title, time: 1e9, arcade: true },
			target: pts[ 0 ], targets: pts, stage: 0, distance: 0, progress: 0, countdown: 4, status: '', elapsed: 0, done: false, failed: false, damaged: false
		};
		return { pos: start.clone().addScaledVector( right, - 3 ), yaw: this.startYaw };

	}

	stop() {

		for ( const r of this.rivals ) { this.group.remove( r.g ); r.body.setTranslation( { x: 0, y: - 8000 - this.bodies.length * 10, z: 0 }, true ); this.bodies.push( r.body ); }
		this.rivals = [];
		this.active = false; this.state = null;
		for ( const r of this.rings ) r.visible = false;

	}

	/** Back to the last checkpoint passed (T). */
	lastCheckpoint() {

		const i = Math.max( 0, this.k - 1 );
		const p = this.k === 0 ? this.cps[ 0 ].clone().sub( _b.copy( this.cps[ 1 ] ).sub( this.cps[ 0 ] ).setLength( 20 ) ) : this.cps[ i ].clone();
		const n = this.cps[ Math.min( this.cps.length - 1, i + 1 ) ];
		return { pos: p, yaw: Math.atan2( - ( n.x - p.x ), - ( n.z - p.z ) ) };

	}

	misses = 0;
	onMiss: ( n: number ) => void = () => {};

	/** Has p gone through the plane of checkpoint k (in the direction of travel)? */
	private throughPlane( k: number, p: THREE.Vector3 ) {

		const cp = this.cps[ k ], nx = this.cps[ Math.min( this.cps.length - 1, k + 1 ) ], pv = k > 0 ? this.cps[ k - 1 ] : null;
		const dir = nx !== cp ? _b.copy( nx ).sub( cp ) : _b.copy( cp ).sub( pv ?? cp );
		return _a2.copy( p ).sub( cp ).dot( dir.normalize() ) > 0;

	}

	/** Checkpoint k counts as passed inside the ring, or once you're through its plane nearby. */
	private passed( k: number, p: THREE.Vector3 ) {

		const cp = this.cps[ k ], d = p.distanceTo( cp );
		if ( d < 12 ) return true;
		if ( d > 30 ) return false;
		const nx = this.cps[ Math.min( this.cps.length - 1, k + 1 ) ], pv = k > 0 ? this.cps[ k - 1 ] : null;
		const dir = nx !== cp ? _b.copy( nx ).sub( cp ) : _b.copy( cp ).sub( pv ?? cp );
		return _a2.copy( p ).sub( cp ).dot( dir.normalize() ) > 0;

	}

	private progressOf( k: number, p: THREE.Vector3 ) { return k >= this.cps.length ? 1e6 : k * 1000 - p.distanceTo( this.cps[ k ] ); }

	update( dt: number, player: THREE.Vector3, playerMax: number ) {

		if ( ! this.active ) return;
		const n = this.cps.length;
		if ( this.countdown > 0 ) {

			this.countdown -= dt;
			const c = Math.ceil( this.countdown );
			if ( c !== this.lastCount ) { this.lastCount = c; this.onCount( c ); }

		} else if ( this.k < n ) this.t += dt;

		// player checkpoints: through the ring counts; going past it wide (through its plane, or on to the
		// next one) is a miss: a time penalty and the race carries on, nobody waits and you don't have to turn back
		let hit = false, miss = false;
		if ( this.countdown <= 0 && this.k < n ) {

			const cp = this.cps[ this.k ], d = player.distanceTo( cp );
			if ( d < 11 ) hit = true;
			else if ( d < 80 && this.throughPlane( this.k, player ) ) miss = true;
			else if ( this.k + 1 < n && player.distanceTo( this.cps[ this.k + 1 ] ) < 11 ) miss = true;

		}
		if ( hit || miss ) {

			this.k ++;
			if ( miss ) { this.t += 3; this.misses ++; this.onMiss( this.misses ); } else this.onCheckpoint();
			if ( this.k === n ) {

				const place = 1 + this.rivals.filter( ( r ) => r.done > 0 ).length;
				this.place = place;
				const xp = [ 320, 180, 100, 50 ][ place - 1 ], cr = [ 220, 110, 50, 0 ][ place - 1 ];
				this.onFinish( { place, time: this.t, xp, credits: cr } );
				this.finishT = 5;

			}

		}

		// rivals
		const me = this.progressOf( this.k, player );
		for ( const r of this.rivals ) {

			const f = r.f;
			if ( this.countdown <= 0 ) {

				if ( r.k < n && this.passed( r.k, f.pos ) ) { r.k ++; r.stuck = 0; if ( r.k === n ) r.done = this.t; }
				// wedged against something for a while: put it back on the course at the next checkpoint (as racing games do)
				r.stuck = f.vel.length() < 4 && r.k < n ? r.stuck + dt : 0;
				if ( r.stuck > 2.5 ) {

					const cp = this.cps[ r.k ], pv = r.k > 0 ? this.cps[ r.k - 1 ] : f.pos;
					f.pos.copy( cp ).add( _b.copy( pv ).sub( cp ).setLength( Math.min( 25, pv.distanceTo( cp ) * 0.5 ) ) );
					f.vel.copy( cp ).sub( f.pos ).setLength( 15 ); f.yaw = Math.atan2( - f.vel.x, - f.vel.z ); r.stuck = 0;

				}
				let goal: THREE.Vector3, max: number;
				if ( r.k < n ) {

					const cp = this.cps[ r.k ], nx = this.cps[ Math.min( n - 1, r.k + 1 ) ], pv = r.k > 0 ? this.cps[ r.k - 1 ] : f.pos;
					const d = f.pos.distanceTo( cp );
					// aim a little past the checkpoint toward the next one (racing line), brake for sharp corners
					const turn = _b.copy( cp ).sub( pv ).setY( 0 ).normalize().dot( new THREE.Vector3().copy( nx ).sub( cp ).setY( 0 ).normalize() );
					// racing line on straights only: at a street corner, aim at the corner itself (cutting it hits the building)
					goal = _a.copy( cp ).lerp( nx, turn > 0.9 ? THREE.MathUtils.clamp( 1 - d / 45, 0, 0.45 ) : 0 );
					// each rival races at its own pace (skill); nobody slows down or waits for the player
					max = Math.min( 92, playerMax * 1.02 ) * r.skill;
					if ( turn < 0.5 && d < 70 ) max = Math.min( max, 24 + d * 0.35 );

				} else {

					// crossed the line: carry on down the road, easing off (never stop dead in the air)
					const dir = _b.copy( this.cps[ n - 1 ] ).sub( this.cps[ n - 2 ] ).setY( 0 ).normalize();
					goal = _a.copy( f.pos ).addScaledVector( dir, 80 ); goal.y = this.cps[ n - 1 ].y;
					max = Math.max( 22, f.vel.length() - 6 * dt );

				}
				steer( f, goal, null, { maxSpeed: max, grip: 3.2, arrive: 4 }, dt, this.world );
				// don't fly through each other
				for ( const o of this.rivals ) if ( o !== r ) { const d = f.pos.distanceTo( o.f.pos ); if ( d < 4.5 && d > 0.01 ) f.pos.addScaledVector( _b.copy( f.pos ).sub( o.f.pos ), ( 4.5 - d ) / d * 0.5 ); }

			}

			_e.set( 0, f.yaw, f.bank, 'YXZ' );
			r.g.position.copy( f.pos ); r.g.rotation.copy( _e );
			_q.setFromEuler( _e );
			r.body.setNextKinematicTranslation( { x: f.pos.x, y: f.pos.y, z: f.pos.z } );
			r.body.setNextKinematicRotation( _q );

		}

		// rings: next (bright), the one after (dim), finish in white
		const [ a, b, fin ] = this.rings;
		const place = ( m: THREE.Mesh, i: number ) => {

			if ( i >= n ) { m.visible = false; return; }
			m.visible = true;
			m.position.copy( this.cps[ i ] );
			const prev = i > 0 ? this.cps[ i - 1 ] : this.cps[ 0 ].clone().sub( _b.copy( this.cps[ 1 ] ).sub( this.cps[ 0 ] ) );
			m.lookAt( _b.copy( this.cps[ i ] ).add( this.cps[ i ] ).sub( prev ) );

		};
		if ( this.k < n - 1 ) { place( a, this.k ); place( b, this.k + 1 ); fin.visible = false; if ( this.k + 1 === n - 1 ) { b.visible = false; place( fin, n - 1 ); } }
		else { a.visible = false; b.visible = false; place( fin, this.k ); }

		// HUD view
		const s = this.state;
		const pos = 1 + this.rivals.filter( ( r ) => this.progressOf( r.k, r.f.pos ) > me ).length;
		s.stage = this.k; s.target = this.cps[ Math.min( n - 1, this.k ) ];
		s.distance = player.distanceTo( s.target );
		s.progress = this.k / n; s.countdown = Math.max( 0, this.countdown );
		const tt = `${Math.floor( this.t / 60 )}:${( this.t % 60 ).toFixed( 1 ).padStart( 4, '0' )}`;
		s.status = this.k >= n ? `Finished ${ORD[ this.finishPlace() - 1 ]} · ${tt}` : `${ORD[ pos - 1 ]} of ${this.rivals.length + 1} · checkpoint ${this.k + 1}/${n} · ${tt}`;

		if ( this.finishT > 0 ) { this.finishT -= dt; if ( this.finishT <= 0 ) this.stop(); }

	}

	private place = 1;
	private finishPlace() { return this.place; }

	/** Rival positions for the minimap. */
	positions() { return this.rivals.map( ( r ) => r.f.pos ); }

}
