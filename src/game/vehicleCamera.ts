/**
 * Chase camera for the flying car: sits behind and above, pulls back and widens the FOV with
 * speed, leans into turns, can be orbited with the mouse (re-centres after a moment), avoids
 * clipping into buildings and shakes on impacts. V cycles chase / far chase / cockpit / bonnet views;
 * the first-person views sit at points measured from the current car's own bounds.
 */
import * as THREE from 'three/webgpu';
import { takeLook } from '../core/input';
import { settings } from '../core/settings';
import type { Vehicle } from './vehicle';
import type { SolidWorld } from './collision';

export class ChaseCamera {

	orbitYaw = 0;
	orbitPitch = 0.12;
	private idle = 0;
	private pos = new THREE.Vector3();
	private look = new THREE.Vector3();
	private shake = 0;
	angularSpeed = 0;
	fov = 55;
	/**
	 * Third-person presets, in metres from the car's pivot: `dist` back, `up` above, `pitch` down-angle,
	 * `look` metres ahead the camera aims, `follow` spring rate (higher = tighter), `lean` share of the bank.
	 * Cockpit and bonnet are rigid first-person views.
	 */
	static PRESETS = [
		{ name: 'Chase', dist: 6.4, up: 1.05, pitch: 0.1, look: 7, speedPull: 2.2, follow: 11, lean: 0.18 },
		{ name: 'Close chase', dist: 4.6, up: 0.75, pitch: 0.07, look: 5, speedPull: 1.2, follow: 15, lean: 0.12 },
		{ name: 'Far chase', dist: 11.5, up: 2.4, pitch: 0.16, look: 10, speedPull: 3.5, follow: 9, lean: 0.22 },
		{ name: 'Cockpit', dist: 0, up: 0, pitch: 0, look: 0, speedPull: 0, follow: 0, lean: 0 },
		{ name: 'Bonnet', dist: 0, up: 0, pitch: 0, look: 0, speedPull: 0, follow: 0, lean: 0 },
	];
	static VIEWS = ChaseCamera.PRESETS.map( ( p ) => p.name );
	view = 0;
	private get preset() { return ChaseCamera.PRESETS[ this.view ]; }
	private get fpv() { return this.view >= 3; }
	private bounds = new THREE.Box3();
	private boundsKey = '';
	private eye = new THREE.Vector3();
	private q = new THREE.Quaternion();
	private e = new THREE.Euler( 0, 0, 0, 'YXZ' );

	cycleView() { this.view = ( this.view + 1 ) % ChaseCamera.VIEWS.length; this.orbitYaw = 0; this.orbitPitch = this.fpv ? 0 : this.preset.pitch; this.update( 1 / 60, 0, true ); return ChaseCamera.VIEWS[ this.view ]; }

	/** The car body's box in the car's own frame (x right, y up, -z forward), cached per model. */
	private carBounds() {

		const car = this.car;
		const key = car.id + ':' + car.body.children.length;
		if ( key === this.boundsKey ) return this.bounds;
		const inv = new THREE.Matrix4().copy( car.root.matrixWorld ).invert(), m = new THREE.Matrix4(), b = new THREE.Box3();
		this.bounds.makeEmpty();
		car.root.updateMatrixWorld( true );
		car.body.traverse( ( o: any ) => {

			if ( ! o.isMesh || ! o.geometry ) return;
			if ( ! o.geometry.boundingBox ) o.geometry.computeBoundingBox();
			this.bounds.union( b.copy( o.geometry.boundingBox ).applyMatrix4( m.multiplyMatrices( inv, o.matrixWorld ) ) );

		} );
		if ( this.bounds.isEmpty() ) this.bounds.set( new THREE.Vector3( - 1, 0, - 2.3 ), new THREE.Vector3( 1, 1.4, 2.3 ) );
		this.boundsKey = key;
		return this.bounds;

	}

	constructor( private camera: THREE.PerspectiveCamera, private car: Vehicle, private world: SolidWorld ) {}

	kick( strength: number ) { this.shake = Math.min( 1.2, this.shake + strength * 0.04 ); }

	snap() { this.update( 1, 0, true ); }

	update( dt: number, t: number, instant = false ) {

		const { dx, dy } = takeLook();
		const sens = 0.0024 * settings.sensitivity;
		if ( dx || dy ) {

			this.orbitYaw -= dx * sens; this.orbitPitch = THREE.MathUtils.clamp( this.orbitPitch + dy * sens, this.fpv ? - 0.6 : - 0.35, this.fpv ? 0.6 : 1.2 ); this.idle = 0;

		} else this.idle += dt;

		// mouse-look snaps back behind the car after a moment (sooner when moving fast)
		if ( this.idle > ( this.car.speed > 25 ? 0.8 : 1.4 ) ) {

			this.orbitYaw = THREE.MathUtils.damp( Math.atan2( Math.sin( this.orbitYaw ), Math.cos( this.orbitYaw ) ), 0, 4, dt );
			this.orbitPitch = THREE.MathUtils.damp( this.orbitPitch, this.fpv ? 0 : this.preset.pitch, 4, dt );

		}

		const car = this.car;
		const sf = Math.min( 1.4, car.speed / car.stats.maxSpeed );
		car.body.visible = true;
		if ( this.fpv ) { this.firstPerson( dt, t, sf ); return; }
		const P = this.preset;
		// sits squarely behind the heading (only a small lag into turns), pulls back a little with speed and boost
		const yaw = car.yaw + this.orbitYaw - THREE.MathUtils.clamp( car.yawRate, - 2, 2 ) * 0.06;
		const dist = P.dist + sf * P.speedPull + ( car.boosting ? P.speedPull * 0.5 : 0 );
		// looks a touch down on a climb and up on a dive, so you can see where you're going
		const pitch = this.orbitPitch - THREE.MathUtils.clamp( car.velocity.y / 60, - 0.12, 0.12 );
		const back = new THREE.Vector3( Math.sin( yaw ) * Math.cos( pitch ), Math.sin( pitch ), Math.cos( yaw ) * Math.cos( pitch ) );
		const pivot = car.root.position.clone().add( new THREE.Vector3( 0, 1.3, 0 ) );
		const free = this.world.raycast( pivot, back, dist + 1 ) - 0.6;
		const want = pivot.clone().addScaledVector( back, Math.max( 1.8, Math.min( dist, free ) ) ).add( new THREE.Vector3( 0, P.up, 0 ) );
		const lookAt = pivot.clone().add( car.forward.clone().multiplyScalar( P.look + sf * P.look ) ).add( new THREE.Vector3( 0, 0.3, 0 ) );
		if ( instant ) { this.pos.copy( want ); this.look.copy( lookAt ); }
		// tight spring: the car stays in the same spot on screen; snap closer instantly if a wall cuts in
		this.pos.lerp( want, 1 - Math.exp( - dt * P.follow ) );
		if ( free < dist ) this.pos.lerp( want, 0.5 );
		this.look.lerp( lookAt, 1 - Math.exp( - dt * ( P.follow + 6 ) ) );

		const prevQ = this.camera.quaternion.clone();
		this.camera.position.copy( this.pos );
		this.shake = Math.max( 0, this.shake - dt * 1.8 );
		if ( this.shake > 0 ) this.camera.position.add( new THREE.Vector3( Math.sin( t * 61 ), Math.sin( t * 47 ), Math.sin( t * 53 ) ).multiplyScalar( this.shake * 0.25 ) );
		this.camera.lookAt( this.look );
		this.camera.rotateZ( - car.body.rotation.z * P.lean ); // lean with the car a little
		this.angularSpeed = THREE.MathUtils.damp( this.angularSpeed, prevQ.angleTo( this.camera.quaternion ) / Math.max( dt, 1e-3 ), 8, dt );

		// speed FOV kick
		this.fov = THREE.MathUtils.damp( this.fov, 50 + sf * 14 + ( car.boosting ? 7 : 0 ), 3, dt );
		if ( Math.abs( this.camera.fov - this.fov ) > 0.05 ) { this.camera.fov = this.fov; this.camera.updateProjectionMatrix(); }

	}

	/** Cockpit (driver's eye behind the windscreen) or bonnet (low, at the nose) view, rigid to the car. */
	private firstPerson( dt: number, t: number, sf: number ) {

		const car = this.car, b = this.carBounds();
		const L = b.max.z - b.min.z, H = b.max.y - b.min.y;
		if ( this.view === 3 ) this.eye.set( ( b.min.x + b.max.x ) / 2, b.min.y + H * 0.8, ( b.min.z + b.max.z ) / 2 - L * 0.04 );
		else this.eye.set( ( b.min.x + b.max.x ) / 2, b.min.y + H * 0.62, b.min.z + L * 0.2 );
		const cam = this.camera;
		const prevQ = cam.quaternion.clone();
		cam.position.copy( this.eye ).applyMatrix4( car.root.matrixWorld );
		// follow the car's heading and pitch fully, but only part of its bank (easier on the stomach)
		this.e.setFromQuaternion( car.root.quaternion, 'YXZ' );
		this.e.set( this.e.x * 0.8 + this.orbitPitch * 0.9, this.e.y + this.orbitYaw, this.e.z * 0.45 );
		cam.quaternion.setFromEuler( this.e );
		this.shake = Math.max( 0, this.shake - dt * 1.8 );
		if ( this.shake > 0 ) cam.position.add( new THREE.Vector3( Math.sin( t * 61 ), Math.sin( t * 47 ), Math.sin( t * 53 ) ).multiplyScalar( this.shake * 0.06 ) );
		this.pos.copy( cam.position ); this.look.copy( cam.position ).add( car.forward );
		this.angularSpeed = THREE.MathUtils.damp( this.angularSpeed, prevQ.angleTo( cam.quaternion ) / Math.max( dt, 1e-3 ), 8, dt );
		this.fov = THREE.MathUtils.damp( this.fov, 68 + sf * 12 + ( car.boosting ? 6 : 0 ), 3, dt );
		if ( Math.abs( cam.fov - this.fov ) > 0.05 ) { cam.fov = this.fov; cam.updateProjectionMatrix(); }

	}

}
