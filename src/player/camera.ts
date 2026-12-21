/**
 * Over-the-right-shoulder camera: spring-smoothed follow, collision-aware (pulls in when a wall
 * is between the shoulder and the lens), subtle head-bob + breathing sway, first-person toggle,
 * a free-fly photo-mode camera and the 3-second intro move.
 */
import * as THREE from 'three/webgpu';
import { input, takeLook } from '../core/input';
import { settings } from '../core/settings';
import type { Player } from './player';
import { SPAWN_YAW } from '../world/layout';

const easeInOut = ( t: number ) => t < 0.5 ? 4 * t * t * t : 1 - Math.pow( - 2 * t + 2, 3 ) / 2;

export class CameraRig {

	yaw = SPAWN_YAW;
	pitch = 0.1; // look slightly up at the skyline
	/** V cycles these on foot. */
	static VIEWS = [ { name: 'Third person', distance: 3.3, shoulder: 0.7, lift: 0.12 }, { name: 'Far third person', distance: 6.2, shoulder: 0.35, lift: 0.75 }, { name: 'First person', distance: 0, shoulder: 0, lift: 0 } ];
	view = 0;
	get firstPerson() { return this.view === 2; }
	set firstPerson( v: boolean ) { this.view = v ? 2 : 0; }
	get distance() { return CameraRig.VIEWS[ this.view ].distance; }
	get shoulder() { return CameraRig.VIEWS[ this.view ].shoulder; }
	/** Next camera view; returns its name. */
	cycleView() { this.view = ( this.view + 1 ) % CameraRig.VIEWS.length; return CameraRig.VIEWS[ this.view ].name; }
	angularSpeed = 0; // rad/s, drives "motion blur on fast turns"
	private pos = new THREE.Vector3();
	private bobPhase = 0;
	private intro: { t: number; dur: number; from: THREE.Vector3; fromLook: THREE.Vector3 } | null = null;
	private photo = { active: false, pos: new THREE.Vector3(), yaw: 0, pitch: 0, roll: 0, fov: 55, fov0: 55, vel: new THREE.Vector3() };
	private wheel = 0;

	constructor( public camera: THREE.PerspectiveCamera, private player: Player ) {}

	startIntro() {

		this.intro = { t: 0, dur: 3.2, from: new THREE.Vector3( 26, 34, 40 ), fromLook: new THREE.Vector3( - 10, 30, - 200 ) };

	}

	get introPlaying() { return this.intro !== null; }
	endIntro() { this.intro = null; }

	enterPhoto() {

		// start exactly where the current view is (on foot or in the car), then fly freely
		const ph = this.photo, e = new THREE.Euler().setFromQuaternion( this.camera.quaternion, 'YXZ' );
		ph.active = true;
		ph.pos.copy( this.camera.position ); ph.vel.set( 0, 0, 0 );
		ph.yaw = e.y; ph.pitch = e.x; ph.roll = 0;
		ph.fov = ph.fov0 = this.camera.fov;
		if ( ! this.onWheel ) { this.onWheel = ( ev: WheelEvent ) => { if ( this.photo.active ) this.wheel += ev.deltaY; }; addEventListener( 'wheel', this.onWheel, { passive: true } ); }

	}

	private onWheel: ( ( ev: WheelEvent ) => void ) | null = null;

	exitPhoto() {

		this.photo.active = false;
		this.camera.fov = this.photo.fov0; this.camera.updateProjectionMatrix();

	}

	/** Ideal over-shoulder camera pose for a given yaw/pitch. */
	private desired( out: THREE.Vector3, lookOut: THREE.Vector3 ) {

		const p = this.player.root.position;
		const pivot = new THREE.Vector3( p.x, p.y + 1.58, p.z );
		const fwd = new THREE.Vector3( - Math.sin( this.yaw ) * Math.cos( this.pitch ), Math.sin( this.pitch ), - Math.cos( this.yaw ) * Math.cos( this.pitch ) );
		const right = new THREE.Vector3( Math.cos( this.yaw ), 0, - Math.sin( this.yaw ) );
		const shoulder = pivot.clone().addScaledVector( right, this.shoulder ).add( new THREE.Vector3( 0, CameraRig.VIEWS[ this.view ].lift, 0 ) );
		// collision: pull the camera in if something is between the shoulder and the lens
		const back = fwd.clone().negate();
		const free = this.player.raycast( shoulder, back, this.distance + 0.3 ) - 0.3;
		const dist = Math.max( 0.35, Math.min( this.distance, free ) );
		out.copy( shoulder ).addScaledVector( back, dist );
		lookOut.copy( out ).add( fwd );

	}

	update( dt: number, t: number ) {

		const cam = this.camera;
		const { dx, dy } = takeLook();
		const sens = 0.0021 * settings.sensitivity;
		const prevYaw = this.yaw, prevPitch = this.pitch;

		if ( this.photo.active ) { this.updatePhoto( dt, dx * sens, dy * sens ); return; }

		if ( ! this.intro ) {

			this.yaw -= dx * sens;
			this.pitch = THREE.MathUtils.clamp( this.pitch - dy * sens, - 1.1, 0.95 );

		}

		this.angularSpeed = THREE.MathUtils.damp( this.angularSpeed, Math.hypot( this.yaw - prevYaw, this.pitch - prevPitch ) / Math.max( dt, 1e-3 ), 10, dt );

		const target = new THREE.Vector3(), look = new THREE.Vector3();

		if ( this.firstPerson ) {

			this.player.eyePosition( target );
			const fwd = new THREE.Vector3( - Math.sin( this.yaw ) * Math.cos( this.pitch ), Math.sin( this.pitch ), - Math.cos( this.yaw ) * Math.cos( this.pitch ) );
			target.addScaledVector( new THREE.Vector3( fwd.x, 0, fwd.z ).normalize(), 0.16 );
			this.pos.copy( target );
			look.copy( target ).add( fwd );

		} else {

			this.desired( target, look );
			// critically-damped spring follow (stiffer vertically so jumps feel connected)
			const k = 1 - Math.exp( - dt * 14 );
			this.pos.x += ( target.x - this.pos.x ) * k;
			this.pos.z += ( target.z - this.pos.z ) * k;
			this.pos.y += ( target.y - this.pos.y ) * ( 1 - Math.exp( - dt * 9 ) );
			if ( this.pos.distanceTo( target ) > 4 ) this.pos.copy( target );
			look.sub( target ).add( this.pos );

		}

		// head-bob (only while moving on the ground) + breathing sway
		const moving = this.player.onGround ? this.player.speed : 0;
		this.bobPhase += dt * ( this.player.gaitRun ? 11 : 7.2 ) * Math.min( 1, moving );
		const bobAmp = Math.min( 1, moving / 4 ) * ( this.firstPerson ? 0.035 : 0.022 );
		const bob = new THREE.Vector3( Math.cos( this.bobPhase * 0.5 ) * bobAmp * 0.6, Math.abs( Math.sin( this.bobPhase ) ) * bobAmp, 0 );
		const breathe = Math.sin( t * 1.15 ) * 0.0045;

		cam.position.copy( this.pos ).add( bob );
		cam.lookAt( look.add( bob ).add( new THREE.Vector3( 0, breathe, 0 ) ) );

		// intro: ease from a high wide establishing shot into the shoulder framing
		if ( this.intro ) {

			this.intro.t += dt;
			const k = easeInOut( Math.min( 1, this.intro.t / this.intro.dur ) );
			const endPos = cam.position.clone();
			const endLook = new THREE.Vector3( 0, 0, - 1 ).applyQuaternion( cam.quaternion ).multiplyScalar( 50 ).add( endPos );
			cam.position.lerpVectors( this.intro.from, endPos, k );
			cam.lookAt( new THREE.Vector3().lerpVectors( this.intro.fromLook, endLook, k ) );
			if ( this.intro.t >= this.intro.dur ) this.intro = null;

		}

		this.player.model && ( this.player.model.visible = ! this.firstPerson );

	}

	private updatePhoto( dt: number, dYaw: number, dPitch: number ) {

		// free camera: any angle (full look up/down, roll), zoom, smooth movement for framing shots
		const ph = this.photo, k = input.keys;
		const zoomK = ph.fov / 55; // look slower when zoomed in, so framing stays precise
		ph.yaw -= dYaw * zoomK; ph.pitch = THREE.MathUtils.clamp( ph.pitch - dPitch * zoomK, - Math.PI / 2 + 0.001, Math.PI / 2 - 0.001 );
		if ( k.has( 'KeyZ' ) ) ph.roll += dt * 0.5;
		if ( k.has( 'KeyC' ) ) ph.roll -= dt * 0.5;
		if ( k.has( 'KeyR' ) ) { ph.roll = 0; ph.fov = ph.fov0; }
		if ( this.wheel ) { ph.fov = THREE.MathUtils.clamp( ph.fov * Math.exp( this.wheel * 0.0012 ), 10, 100 ); this.wheel = 0; }
		if ( k.has( 'Equal' ) || k.has( 'NumpadAdd' ) ) ph.fov = Math.max( 10, ph.fov * Math.exp( - dt * 0.9 ) );
		if ( k.has( 'Minus' ) || k.has( 'NumpadSubtract' ) ) ph.fov = Math.min( 100, ph.fov * Math.exp( dt * 0.9 ) );
		const q = new THREE.Quaternion().setFromEuler( new THREE.Euler( ph.pitch, ph.yaw, ph.roll, 'YXZ' ) );
		const fwd = new THREE.Vector3( 0, 0, - 1 ).applyQuaternion( q ), right = new THREE.Vector3( 1, 0, 0 ).applyQuaternion( q );
		const speed = k.has( 'ShiftLeft' ) || k.has( 'ShiftRight' ) ? 30 : k.has( 'AltLeft' ) || k.has( 'AltRight' ) ? 1 : 6;
		const want = new THREE.Vector3();
		if ( k.has( 'KeyW' ) ) want.add( fwd );
		if ( k.has( 'KeyS' ) ) want.sub( fwd );
		if ( k.has( 'KeyD' ) ) want.add( right );
		if ( k.has( 'KeyA' ) ) want.sub( right );
		if ( k.has( 'KeyQ' ) || k.has( 'Space' ) ) want.y += 1;
		if ( k.has( 'KeyE' ) ) want.y -= 1;
		if ( want.lengthSq() > 0 ) want.normalize().multiplyScalar( speed );
		ph.vel.lerp( want, 1 - Math.exp( - dt * 8 ) ); // eases in and out: no jerky frames
		ph.pos.addScaledVector( ph.vel, dt );
		this.camera.position.copy( ph.pos );
		this.camera.quaternion.copy( q );
		if ( Math.abs( this.camera.fov - ph.fov ) > 0.01 ) { this.camera.fov = ph.fov; this.camera.updateProjectionMatrix(); }
		this.angularSpeed = 0;

	}

	/** Snap the follow spring to its target (after teleport / on start). */
	snap() {

		const target = new THREE.Vector3(), look = new THREE.Vector3();
		this.desired( target, look );
		this.pos.copy( target );
		this.camera.position.copy( target );
		this.camera.lookAt( look );

	}

}
