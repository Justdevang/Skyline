/**
 * Shared driving brain for computer-flown cars (police pursuit, street racers).
 *
 * Steering behaviours (seek / arrive) with obstacle avoidance against the city's solids: a probe
 * ray along the heading; if a wall is coming, the car picks the clearest of up / left / right /
 * over-the-top and swings that way, harder the closer the wall. A final sphere push-out keeps it
 * from ever ending up inside a building. Everything is plain maths on Vector3s (no allocation per
 * frame), so dozens of these cost well under a tenth of a millisecond.
 */
import * as THREE from 'three/webgpu';
import type { SolidWorld } from './collision';
import { STREET_Y } from '../world/layout';

const UP = new THREE.Vector3( 0, 1, 0 );
const _to = new THREE.Vector3(), _want = new THREE.Vector3(), _dir = new THREE.Vector3(), _side = new THREE.Vector3(), _cand = new THREE.Vector3(), _best = new THREE.Vector3();

export interface Flyer {
	pos: THREE.Vector3;
	vel: THREE.Vector3;
	yaw: number;
	bank: number;
	/** tail-light strength uniform of this car's model (1 normal, brighter while braking) */
	lamp?: { value: number };
	lastSpeed: number;
	decel: number; // averaged deceleration, m/s²
	braking: number; // seconds the brake lights stay on (so a short lift doesn't flicker them)
}

export interface SteerOpts {
	maxSpeed: number;
	/** how quickly velocity turns into the wanted velocity (1/s) */
	grip: number;
	/** within this distance of the goal the car slows to the goal's own speed */
	arrive: number;
	/** lowest allowed height (world y) */
	floor?: number;
	/** ride height above the floor when it hugs the street */
	radius?: number;
}

export function makeFlyer( pos: THREE.Vector3, yaw = 0 ): Flyer {

	return { pos: pos.clone(), vel: new THREE.Vector3(), yaw, bank: 0, lastSpeed: 0, decel: 0, braking: 0 };

}

/** One step towards `goal` (moving at `goalVel`). Returns the distance to the goal. */
export function steer( f: Flyer, goal: THREE.Vector3, goalVel: THREE.Vector3 | null, o: SteerOpts, dt: number, world: SolidWorld ) {

	const p = f.pos, v = f.vel;
	_to.copy( goal ).sub( p );
	const d = _to.length();
	const gv = goalVel ? goalVel.length() : 0;
	// arrive: full speed far away, ease down to the goal's own speed inside `arrive`
	const spd = d > o.arrive ? Math.min( o.maxSpeed, gv + Math.sqrt( 2 * 26 * ( d - o.arrive ) ) ) : gv * Math.min( 1, d / Math.max( 1, o.arrive ) ) + d * 0.6;
	_want.copy( _to ).multiplyScalar( d > 1e-3 ? Math.min( o.maxSpeed, spd ) / d : 0 );
	if ( goalVel && d < o.arrive * 2 ) _want.addScaledVector( goalVel, 0.6 );

	// obstacle probe along the way we're going (or want to go when slow)
	const sp = v.length();
	_dir.copy( sp > 3 ? v : _want ).normalize();
	if ( _dir.lengthSq() > 0.5 ) {

		const look = 10 + sp * 1.2;
		const hit = world.raycast( p, _dir, look );
		if ( hit < look ) {

			_side.crossVectors( _dir, UP ).normalize();
			let bestFree = - 1;
			for ( const [ a, b, c ] of [ [ 0, 1.3, 1 ], [ 1, 0.15, 1 ], [ - 1, 0.15, 1 ], [ 0, 3, 0.25 ], [ 1.4, 0.4, 0.2 ], [ - 1.4, 0.4, 0.2 ] ] ) {

				_cand.copy( _dir ).multiplyScalar( c ).addScaledVector( _side, a ).addScaledVector( UP, b ).normalize();
				let free = world.raycast( p, _cand, look );
				// prefer the side the goal is on
				free += _cand.dot( _to ) / Math.max( 1, d ) * 6;
				if ( free > bestFree ) { bestFree = free; _best.copy( _cand ); }

			}
			const urgency = 1 - hit / look;
			_want.lerp( _best.multiplyScalar( Math.max( o.maxSpeed * 0.6, sp ) ), Math.min( 1, 0.35 + urgency * 1.2 ) );

		}

	}

	v.lerp( _want, Math.min( 1, o.grip * dt ) );
	p.addScaledVector( v, dt );

	// never inside a building; slide along walls
	const r = o.radius ?? 1.8;
	for ( const c of world.resolve( p, r ) ) { const into = v.dot( c.normal ); if ( into < 0 ) v.addScaledVector( c.normal, - into ); }
	const floor = Math.max( o.floor ?? - Infinity, STREET_Y + 0.9 );
	if ( p.y < floor ) { p.y = floor; if ( v.y < 0 ) v.y = 0; }

	// heading + bank from horizontal velocity
	const h = Math.hypot( v.x, v.z );
	if ( h > 1.5 ) {

		const yaw = Math.atan2( - v.x, - v.z );
		let dy = yaw - f.yaw; dy = Math.atan2( Math.sin( dy ), Math.cos( dy ) );
		f.yaw += dy * Math.min( 1, dt * 6 );
		f.bank += ( THREE.MathUtils.clamp( - dy * 1.6, - 0.45, 0.45 ) - f.bank ) * Math.min( 1, dt * 4 );

	} else f.bank *= 1 - Math.min( 1, dt * 3 );
	brakeLights( f, dt );
	return d;

}

/**
 * Brake lights from what the car actually does: on while it really sheds speed (> 7 m/s², measured on
 * an averaged deceleration so steering wobble of a few m/s² doesn't flicker them) or sits still.
 */
export function brakeLights( f: Flyer, dt: number ) {

	if ( dt <= 0 ) return;
	const raw = f.vel.length();
	f.decel += ( ( f.lastSpeed - raw ) / dt - f.decel ) * Math.min( 1, dt / 0.12 );
	f.lastSpeed = raw;
	if ( f.decel > 6 || raw < 1.5 ) f.braking = 0.15; else f.braking = Math.max( 0, f.braking - dt );
	if ( f.lamp ) f.lamp.value += ( ( f.braking > 0 ? 3.2 : 1 ) - f.lamp.value ) * Math.min( 1, dt * 14 );

}
