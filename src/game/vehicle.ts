/**
 * The player's flying car.
 *
 * Arcade flight model: thrust toward a target speed along the heading, lateral grip that lets the
 * car drift a little, independent climb/descend, boost with an energy budget, yaw with
 * speed-sensitive turn rate. The visual body banks into turns, pitches with climb rate and bobs
 * when hovering. Collision is sphere-vs-AABB against the whole city; hard hits cost hull.
 *
 * Models: the user's SkyCar (GLB; wheels swing down into hover thrusters when flying) or one of
 * the procedural designs.
 */
import * as THREE from 'three/webgpu';
import { fetchPack, versioned } from '../core/assets';
import type RAPIER from '@dimforge/rapier3d-compat';
import { GROUP_CAR, groups, type Physics } from './physics';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { texture, uniform, mix, float, step, max, min, smoothstep, vec3, dot, color } from 'three/tsl';
import { buildCarGroup, carPaint, type DesignName } from './carModels';
import { SolidWorld } from './collision';
import { input, BIND, held } from '../core/input';
import { CAR_SPAWN, CAR_SPAWN_YAW, STREET_Y } from '../world/layout';

/** Cars imported from GLB files (besides the SkyCar), loaded at start-up. */
export type GlbCarId = 'tourer' | 'bike';
const GLB_IDS: CarId[] = [ 'tourer', 'bike' ];
export type CarId = 'skycar' | GlbCarId | DesignName;

export interface CarStats { name: string; tagline: string; maxSpeed: number; boostSpeed: number; accel: number; turn: number; climb: number; unlock: number }

export const CARS: Record<CarId, CarStats> = {
	skycar: { name: 'Vespera SkyCar', tagline: 'Your ride. Balanced, glossy, a little wild.', maxSpeed: 62, boostSpeed: 105, accel: 22, turn: 1.55, climb: 24, unlock: 1 },
	tourer: { name: 'Onyx Tourer', tagline: 'Low, wide grand tourer. Quick, planted, made for the avenues.', maxSpeed: 68, boostSpeed: 118, accel: 25, turn: 1.6, climb: 24, unlock: 2 },
	bike: { name: 'Halo Cycle', tagline: 'Hubless hover-bike. Light, twitchy and the quickest thing in the city off the line.', maxSpeed: 66, boostSpeed: 128, accel: 32, turn: 2.0, climb: 28, unlock: 3 },
	arrow: { name: 'Arrow GT', tagline: 'Low-drag coupe. Fastest in a straight line.', maxSpeed: 72, boostSpeed: 125, accel: 26, turn: 1.35, climb: 22, unlock: 2 },
	hauler: { name: 'Hauler Cab', tagline: 'Sky taxi. Slow, but turns on a coin and climbs like a lift.', maxSpeed: 52, boostSpeed: 85, accel: 20, turn: 1.9, climb: 30, unlock: 3 },
	interceptor: { name: 'Interceptor', tagline: 'Patrol-grade. Brutal boost, razor handling.', maxSpeed: 70, boostSpeed: 140, accel: 30, turn: 1.75, climb: 28, unlock: 4 }
};

/** Obsidian black · liquid silver · pearl white · graphite · gunmetal · titanium */
export const PAINT_SWATCHES = [ 0x101214, 0xb7bcc2, 0xe6e8eb, 0x3a3e44, 0x6c7178, 0x8e9399 ];

const tmpV = new THREE.Vector3();
const UP = new THREE.Vector3( 0, 1, 0 );
const V0 = new THREE.Vector3(), V1 = new THREE.Vector3(), V2 = new THREE.Vector3(), V3 = new THREE.Vector3(), V4 = new THREE.Vector3();
const V5 = new THREE.Vector3(), V6 = new THREE.Vector3(), V7 = new THREE.Vector3(), V8 = new THREE.Vector3(), V9 = new THREE.Vector3();
const Q0 = new THREE.Quaternion(), Q1 = new THREE.Quaternion(), Q2 = new THREE.Quaternion(), Q3 = new THREE.Quaternion();
const E0 = new THREE.Euler();
const WV = Array.from( { length: 8 }, () => new THREE.Vector3() ); // scratch for the wheel code (the flight code owns V0–V9)

export class Vehicle {

	root = new THREE.Group(); // position + yaw
	body = new THREE.Group(); // visual bank / pitch / bob
	id: CarId = 'skycar';
	stats = CARS.skycar;
	velocity = new THREE.Vector3();
	yaw = CAR_SPAWN_YAW;
	yawRate = 0;
	hull = 1;
	boost = 1;
	boosting = false;
	braking = false;
	private reverseLit = false;
	private brakeMats: any[] = [];
	piloted = false;
	landed = true;
	airborne = 0; // seconds since takeoff
	throttle = 0;
	lastImpact = 0;
	onImpact: ( strength: number ) => void = () => {};
	private skycar: THREE.Object3D | null = null;
	private wheels: THREE.Object3D[] = [];
	private wheelBase: THREE.Quaternion[] = [];
	private hover = 0; // 0 = wheels down, 1 = thrusters out
	private thrusterGlow: THREE.Mesh[] = [];
	private headlight: THREE.SpotLight;
	private engineGlow: THREE.PointLight;
	private paintMat: THREE.Material | null = null;
	/** imported cars: model, its paint colour and wheels (swung into thrusters like the SkyCar's) */
	private glb = new Map<CarId, { model: THREE.Object3D; paint: any; src: Map<string, any>; wheels: THREE.Object3D[]; wheelBase: THREE.Quaternion[]; glow: THREE.Mesh[] }>();
	private skyWheels = { wheels: [] as THREE.Object3D[], wheelBase: [] as THREE.Quaternion[], glow: [] as THREE.Mesh[] };
	/** red tail-light strength on imported cars (1 normal, higher when braking or reversing) */
	private brakeLevel = uniform( 1 );

	constructor( scene: THREE.Scene, private world: SolidWorld ) {

		this.root.add( this.body );
		this.root.position.copy( CAR_SPAWN );
		this.root.rotation.y = this.yaw;
		scene.add( this.root );
		this.headlight = new THREE.SpotLight( 0xe8f4ff, 0, 90, 0.42, 0.5, 1.4 );
		this.headlight.position.set( 0, 0.8, - 2.4 );
		this.headlight.target.position.set( 0, - 2, - 30 );
		this.root.add( this.headlight, this.headlight.target );
		this.engineGlow = new THREE.PointLight( 0x47e3ff, 0, 10, 2 );
		this.engineGlow.position.set( 0, - 0.2, 0 );
		this.root.add( this.engineGlow );

	}

	async loadSkycar( url: string ) {

		const loader = new GLTFLoader();
		loader.setMeshoptDecoder( MeshoptDecoder );
		let gltf: any;
		if ( url.endsWith( '.b64.json' ) ) {

			const { glb } = await fetchPack( url );
			const bin = Uint8Array.from( atob( glb ), ( c ) => c.charCodeAt( 0 ) );
			gltf = await loader.parseAsync( bin.buffer, '' );

		} else gltf = await loader.loadAsync( versioned( url ) );
		const model = gltf.scene;
		model.traverse( ( o: any ) => {

			if ( ! o.isMesh ) return;
			o.castShadow = true; o.receiveShadow = true;
			const name = o.material?.name ?? '';
			if ( name === 'Trim' ) { o.material = carPaint( 0x101214 ); this.paintMat = o.material; }
			else if ( name === 'Glass' ) { o.material = new THREE.MeshPhysicalNodeMaterial( { color: 0x04070a, metalness: 0.1, roughness: 0.03, clearcoat: 1, clearcoatRoughness: 0.02 } ); }
			else if ( name === 'LightCyan' ) { o.material = o.material.clone(); o.material.emissive = new THREE.Color( 0x3fe0ff ); o.material.emissiveIntensity = 6; }
			else if ( name === 'LightRed' ) { o.material = o.material.clone(); o.material.emissive = new THREE.Color( 0xff2a20 ); o.material.emissiveIntensity = 5; this.brakeMats.push( o.material ); }

		} );
		for ( const n of [ 'WheelFL', 'WheelFR', 'WheelRL', 'WheelRR' ] ) {

			const w = model.getObjectByName( n );
			if ( w ) { this.wheels.push( w ); this.wheelBase.push( w.quaternion.clone() ); }

		}

		// thruster glow discs under each wheel (visible when the wheels swing down)
		const glowMat = new THREE.MeshBasicNodeMaterial( { color: new THREE.Color( 0.4, 3.5, 4.5 ), transparent: true, opacity: 0.9, depthWrite: false } );
		for ( const w of this.wheels ) {

			const g = new THREE.Mesh( new THREE.CircleGeometry( 0.32, 24 ).rotateY( Math.PI / 2 ), glowMat );
			g.position.set( Math.sign( w.position.x ) * 0.2, 0, 0 );
			g.visible = false;
			w.add( g );
			this.thrusterGlow.push( g );

		}

		this.skycar = model;
		this.skyWheels = { wheels: this.wheels, wheelBase: this.wheelBase, glow: this.thrusterGlow };
		if ( this.id === 'skycar' ) this.body.add( model );
		else if ( ! this.glb.has( this.id ) ) this.useWheels( null );

	}

	private async parseGlb( url: string ) {

		const loader = new GLTFLoader();
		loader.setMeshoptDecoder( MeshoptDecoder );
		if ( url.endsWith( '.b64.json' ) ) {

			const { glb } = await fetchPack( url );
			const bin = Uint8Array.from( atob( glb ), ( c ) => c.charCodeAt( 0 ) );
			return loader.parseAsync( bin.buffer, '' );

		}
		return loader.loadAsync( versioned( url ) );

	}

	/**
	 * An imported car. Its body texture carries a paint mask in alpha: masked panels take the garage paint
	 * (clear-coated), the rest keeps the printed trim, vents and glass. Red in the emissive map = tail lights.
	 */
	async loadGlbCar( id: GlbCarId, url: string ) {

		const gltf: any = await this.parseGlb( url );
		let model: THREE.Object3D = gltf.scene;
		if ( id === 'bike' ) {

			// the bike was modelled nose toward -X, any size: turn it to our -Z, 2.5 m long, centred, wheels on y = 0
			const inner = model; inner.rotation.y = - Math.PI / 2;
			model = new THREE.Group(); model.add( inner );
			const box = new THREE.Box3().setFromObject( model ), size = box.getSize( new THREE.Vector3() );
			const s = 2.5 / size.z; inner.scale.multiplyScalar( s );
			box.setFromObject( model );
			inner.position.set( - ( box.min.x + box.max.x ) / 2, - box.min.y, - ( box.min.z + box.max.z ) / 2 );

		}
		const paint = uniform( new THREE.Color( 0x101214 ) );
		const src = new Map<string, any>();
		model.traverse( ( o: any ) => {

			if ( ! o.isMesh ) return;
			o.castShadow = true; o.receiveShadow = true;
			src.set( o.name, o.material );
			o.material = id === 'bike' ? this.bikeMaterial( o.material, paint ) : this.glbMaterial( o.material, paint );

		} );
		const set = { model, paint, src, wheels: [] as THREE.Object3D[], wheelBase: [] as THREE.Quaternion[], glow: [] as THREE.Mesh[] };
		const glowMat = new THREE.MeshBasicNodeMaterial( { color: new THREE.Color( 0.4, 3.5, 4.5 ), transparent: true, opacity: 0.9, depthWrite: false } );
		for ( const n of [ 'WheelFL', 'WheelFR', 'WheelRL', 'WheelRR' ] ) {

			const w = model.getObjectByName( n );
			if ( ! w ) continue;
			set.wheels.push( w ); set.wheelBase.push( w.quaternion.clone() );
			const g = new THREE.Mesh( new THREE.CircleGeometry( 0.34, 24 ).rotateY( Math.PI / 2 ), glowMat );
			g.position.set( Math.sign( w.position.x ) * 0.24, 0, 0 ); g.visible = false;
			w.add( g ); set.glow.push( g );

		}
		this.glb.set( id, set );
		if ( this.id === id ) this.setCar( id, ( paint.value as THREE.Color ).getHex() );

	}

	/** Node material for an imported car's mesh; the body takes `paint` on its masked panels. */
	private glbMaterial( src: any, paint: any ) {

		const m = new THREE.MeshPhysicalNodeMaterial();
		for ( const k of [ 'map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'roughness', 'metalness', 'emissiveIntensity', 'side' ] ) ( m as any )[ k ] = src[ k ];
		m.normalScale.copy( src.normalScale ); m.emissive.copy( src.emissive ); m.name = src.name;
		if ( src.map && /Body/.test( src.name ) ) {

			const base = texture( src.map );
			m.colorNode = mix( base.rgb, paint, base.a );
			// Painted panels are automotive paint, not bare metal: a coloured base coat with a little metallic flake
			// under a glossy clear coat. (The scanned maps mark the panels fully metallic; a metal's albedo only
			// tints its reflections, so at night every paint read as the same dark chrome and the garage colour
			// seemed not to change.) Trim, grilles and glass keep the scanned metal/roughness.
			const mr = src.metalnessMap ?? src.roughnessMap;
			if ( mr ) {

				const t = texture( mr );
				m.metalnessNode = mix( t.b.mul( src.metalness ?? 1 ), float( 0.3 ), base.a );
				m.roughnessNode = mix( t.g.mul( src.roughness ?? 1 ), float( 0.34 ), base.a );

			} else { m.metalnessNode = mix( float( src.metalness ?? 0.5 ), float( 0.3 ), base.a ); m.roughnessNode = mix( float( src.roughness ?? 0.5 ), float( 0.34 ), base.a ); }
			m.clearcoatNode = base.a; m.clearcoatRoughnessNode = float( 0.04 );
			if ( src.emissiveMap ) {

				const e = texture( src.emissiveMap ).rgb;
				const red = step( 0.25, e.r.sub( max( e.g, e.b ) ) );
				m.emissiveNode = e.mul( mix( float( 1 ), this.brakeLevel, red ) ).mul( 5 );

			}

		}
		return m;

	}

	/**
	 * The bike's single texture: its yellow panels take the garage paint (black, silver, white…) as clear-coated
	 * paint, keeping the texture's shading; red marks are tail lights (brighter on the brake), blue bits glow cyan.
	 */
	private bikeMaterial( src: any, paint: any ) {

		const m = new THREE.MeshPhysicalNodeMaterial();
		for ( const k of [ 'map', 'normalMap', 'roughnessMap', 'metalnessMap', 'roughness', 'metalness', 'side' ] ) ( m as any )[ k ] = src[ k ];
		m.normalScale.copy( src.normalScale ); m.name = src.name;
		if ( ! src.map ) return m;
		const c = texture( src.map ).rgb;
		const lum = dot( c, vec3( 0.299, 0.587, 0.114 ) );
		const yellow = smoothstep( 0.1, 0.25, min( c.r, c.g ).sub( c.b ) ).mul( smoothstep( 0.25, 0.4, c.r ) );
		const red = smoothstep( 0.15, 0.3, c.r.sub( max( c.g, c.b ) ) ).mul( float( 1 ).sub( yellow ) );
		const blue = smoothstep( 0.12, 0.25, c.b.sub( max( c.r, c.g ) ) );
		m.colorNode = mix( c, paint.mul( lum.mul( 1.5 ).clamp( 0.35, 1.25 ) ), yellow );
		const mr = src.metalnessMap ?? src.roughnessMap;
		const t = mr ? texture( mr ) : null;
		m.metalnessNode = mix( t ? t.b.mul( src.metalness ?? 1 ) : float( src.metalness ?? 0.5 ), float( 0.3 ), yellow );
		m.roughnessNode = mix( t ? t.g.mul( src.roughness ?? 1 ) : float( src.roughness ?? 0.5 ), float( 0.32 ), yellow );
		m.clearcoatNode = yellow; m.clearcoatRoughnessNode = float( 0.04 );
		m.emissiveNode = color( 0xff2a20 ).mul( red ).mul( this.brakeLevel ).mul( 4 ).add( color( 0x3fe0ff ).mul( blue ).mul( 5 ) );
		return m;

	}

	/** The player's double, posed riding; shown on the bike while you ride it. */
	private rider: THREE.Object3D | null = null;
	/** The bike's rider points, in its frame (measured on the model as placed: 2.5 m long, wheels on y = 0). */
	// grips: the clip-on bar ends measured on the mesh are at x ±0.27–0.31, y 0.66, z -0.62; `grip` is the wrist, just
	// behind and above them, so the palm closes over the bar. The rider's arm is 0.55 m, so the bars are only in reach
	// with a race tuck (lean 1.7 ≈ 68°) and the hips a little forward on the saddle
	static BIKE_RIG = { hip: new THREE.Vector3( 0, 0.88, 0.12 ), grip: new THREE.Vector3( 0.25, 0.7, - 0.55 ), peg: new THREE.Vector3( 0.2, 0.36, 0.2 ), lean: 1.7 };
	setRider( r: THREE.Object3D ) { this.rider = r; r.visible = false; if ( this.id === 'bike' ) this.body.add( r ); }
	showRider( on: boolean ) { if ( this.rider ) this.rider.visible = on && this.id === 'bike'; }

	/** Point the wheel / thruster animation at the shown model's wheels (none for procedural designs). */
	private useWheels( w: { wheels: THREE.Object3D[]; wheelBase: THREE.Quaternion[]; glow: THREE.Mesh[] } | null ) {

		this.wheels = w?.wheels ?? []; this.wheelBase = w?.wheelBase ?? []; this.thrusterGlow = w?.glow ?? [];

	}

	/** Swap the visible model (garage). */
	setCar( id: CarId, paint: number ) {

		this.repair();

		this.id = id;
		this.stats = CARS[ id ];
		this.body.clear();
		const imported = this.glb.get( id );
		if ( id === 'skycar' && this.skycar ) {

			this.body.add( this.skycar );
			( this.paintMat as any )?.color?.set( paint );
			this.useWheels( this.skyWheels );

		} else if ( imported ) {

			this.body.add( imported.model );
			( imported.paint.value as THREE.Color ).set( paint );
			this.useWheels( imported );
			if ( id === 'bike' && this.rider ) this.body.add( this.rider );

		} else if ( id !== 'skycar' ) {

			// an imported car that hasn't loaded yet stands in as the Arrow until it arrives
			const g = buildCarGroup( ( GLB_IDS.includes( id ) ? 'arrow' : id ) as DesignName, paint, this.brakeLevel );
			this.body.add( g );
			this.useWheels( null );

		}

	}

	/** A separate copy of a car's model with its own paint (other players' cars in multiplayer). */
	makeModel( id: CarId, paint: number ): THREE.Object3D {

		if ( id === 'skycar' && this.skycar ) {

			const g = this.skycar.clone( true );
			g.traverse( ( o: any ) => { if ( o.isMesh && o.material === this.paintMat ) { o.material = o.material.clone(); o.material.color?.set( paint ); } } );
			return g;

		}
		const imported = this.glb.get( id );
		if ( imported ) {

			// own paint colour: clone the body material with a separate paint uniform
			const g = imported.model.clone( true ), own = uniform( new THREE.Color( paint ) );
			g.traverse( ( o: any ) => { const sm = o.isMesh && imported.src.get( o.name ); if ( ! sm ) return; if ( id === 'bike' ) o.material = this.bikeMaterial( sm, own ); else if ( /Body/.test( sm.name ) ) o.material = this.glbMaterial( sm, own ); } );
			return g;

		}
		return buildCarGroup( ( id === 'skycar' || GLB_IDS.includes( id ) ? 'arrow' : id ) as DesignName, paint );

	}

	setPaint( paint: number ) {

		if ( this.id === 'skycar' ) ( this.paintMat as any )?.color?.set( paint );
		else if ( this.glb.has( this.id ) ) ( this.glb.get( this.id )!.paint.value as THREE.Color ).set( paint );
		else this.body.traverse( ( o: any ) => { if ( o.isMesh && o.name === 'paint' ) o.material.color.set( paint ); } );

	}

	get speed() { return this.velocity.length(); }
	get kmh() { return this.velocity.length() * 3.6; }
	get altitude() { return this.root.position.y - STREET_Y; }
	get forward() { return tmpV.set( - Math.sin( this.yaw ), 0, - Math.cos( this.yaw ) ); }

	reset( pos = CAR_SPAWN, yaw = CAR_SPAWN_YAW ) {

		this.hull = 1; this.boost = 1;
		this.repair();
		this.hold( pos, yaw );
		this.landed = true;

	}

	/** Teleport and stop dead (start lines, respawns, countdown hold). */
	hold( pos: THREE.Vector3, yaw: number ) {

		this.yaw = yaw; this.yawRate = 0;
		this.velocity.set( 0, 0, 0 );
		this.root.position.copy( pos );
		this.root.quaternion.setFromAxisAngle( UP, yaw );
		if ( this.rb ) {

			this.rb.setTranslation( pos, true );
			this.rb.setRotation( this.root.quaternion, true );
			this.rb.setLinvel( { x: 0, y: 0, z: 0 }, true );
			this.rb.setAngvel( { x: 0, y: 0, z: 0 }, true );
			this.prevPos.copy( pos ); this.currPos.copy( pos );
			this.prevQuat.copy( this.root.quaternion ); this.currQuat.copy( this.root.quaternion );

		}

	}

	// ------------------------------------------------------------------ rigid-body physics

	private phys: Physics | null = null;
	rb: RAPIER.RigidBody | null = null;
	private prevPos = new THREE.Vector3();
	private currPos = new THREE.Vector3();
	private prevQuat = new THREE.Quaternion();
	private currQuat = new THREE.Quaternion();
	private input = { fwd: 0, steer: 0, vert: 0, brake: 0, active: false };
	/** "F in the air" auto-landing: descend no faster than the car can stop before the surface below */
	landAssist = false;
	private vBefore = new THREE.Vector3();
	private impactAcc = 0;
	private impactDir = new THREE.Vector3();
	/** dented meshes → their factory geometry (restored by repair()) */
	private dented = new Map<THREE.Mesh, THREE.BufferGeometry>();
	private clock = 0;

	/** Create the car's rigid body: ~1.5 t, rounded box hull, continuous collision detection. */
	attachPhysics( p: Physics ) {

		const R = p.R;
		this.phys = p;
		const pos = this.root.position;
		this.rb = p.world.createRigidBody( R.RigidBodyDesc.dynamic()
			.setTranslation( pos.x, pos.y, pos.z )
			.setRotation( new THREE.Quaternion().setFromAxisAngle( UP, this.yaw ) )
			.setCcdEnabled( true )
			.setAngularDamping( 0.6 )
			.setLinearDamping( 0.02 )
			.setCanSleep( true ) );
		// hull: 1.9 × 1.1 × 4.8 m with a chamfered nose and tail under the belly, so curbs, ramps and roof edges
		// lift the car instead of catching a square edge. Rounded by 8 cm.
		const hull: number[] = [];
		for ( const x of [ - 0.77, 0.77 ] ) hull.push(
			x, 0.3, - 1.55, x, 0.3, 1.6, // flat belly between the axles
			x, 0.55, - 2.22, x, 0.5, 2.22, // nose and tail rise from the belly
			x, 1.0, - 2.22, x, 1.0, 2.22 ); // roof line
		const desc = R.ColliderDesc.roundConvexHull( new Float32Array( hull ), 0.08 ) ?? R.ColliderDesc.roundCuboid( 0.85, 0.42, 2.28, 0.12 ).setTranslation( 0, 0.66, 0 );
		// centre of mass pulled down to 0.35 m (the real one of a 1.1 m-tall body would be ~0.6 m): it leans into
		// fast corners instead of rolling over. Box inertia of a 1.9 × 1.3 × 4.8 m, 1.5 t body.
		desc.setMassProperties( 1500, { x: 0, y: 0.35, z: 0 }, { x: 3040, y: 3330, z: 660 }, { x: 0, y: 0, z: 0, w: 1 } );
		p.world.createCollider( desc.setFriction( 0.35 ).setRestitution( 0.12 ).setCollisionGroups( groups( GROUP_CAR ) ), this.rb );
		this.hold( pos.clone(), this.yaw );

	}

	/** Forces + torques for one fixed step (the flight model). */
	private applyForces( h: number ) {

		const rb = this.rb!, s = this.stats, R = this.input;
		const m = rb.mass();
		const lv = rb.linvel(), av = rb.angvel(), rq = rb.rotation();
		const v = V0.set( lv.x, lv.y, lv.z ), w = V1.set( av.x, av.y, av.z );
		Q0.set( rq.x, rq.y, rq.z, rq.w );
		const f = V2.set( 0, 0, - 1 ).applyQuaternion( Q0 );
		const heading = Math.atan2( - f.x, - f.z );
		const ff = V3.set( - Math.sin( heading ), 0, - Math.cos( heading ) ); // flat forward
		const rr = V4.set( - ff.z, 0, ff.x ); // flat right
		const vf = v.dot( ff ), vl = v.dot( rr );
		const vh = Math.hypot( v.x, v.z );
		const F = V5.set( 0, 0, 0 ), T = V6.set( 0, 0, 0 );

		// --- wheels: four suspension rays (springs act on the body whether or not we're "driving") ---
		const contacts = this.suspension( h, Q0, v );
		if ( ! R.active ) this.driving = contacts > 0;
		else if ( R.vert > 0 ) { this.driving = false; this.driveAir = 0; } // Q: thrusters on, take off
		else if ( contacts >= 2 ) { this.driving = true; this.driveAir = 0; }
		else if ( this.driving && contacts === 0 && ( this.driveAir += h ) > 0.35 ) this.driving = false; // off a ledge: thrusters catch it

		if ( R.active && this.driving ) {

			// --- on the road: gravity holds the car on its springs, the tyres do the rest ---
			const k = m * s.accel / ( s.maxSpeed * s.maxSpeed );
			let thrust = 0;
			if ( R.fwd > 0 ) thrust = ( this.boosting ? k * s.boostSpeed * s.boostSpeed : m * s.accel ) * R.fwd;
			else if ( R.fwd < 0 ) thrust = vf > 1 ? - m * 9 * - R.fwd : - m * 5 * - R.fwd; // S: brakes (~0.9 g), then reverse
			// traction limit: the driven wheels can only push as hard as they're loaded
			thrust = THREE.MathUtils.clamp( thrust, - this.load * 1.1, this.load * 1.1 );
			const v0 = rb.linvel();
			this.tyres( h, Q0, m, thrust, R.steer, vf, R.brake > 0 );
			// keeps it from tipping on its side; the bike's body is held upright (its lean into the turn is drawn
			// on the model in update(), so the tyre forces can't tip it out of the turn)
			const bike = this.id === 'bike';
			T.y -= 3330 * Vehicle.GRIP.yawDamp * w.y;
			this.attitude( T, Q0, w, heading, Math.asin( THREE.MathUtils.clamp( f.y, - 1, 1 ) ), 0, 1500, bike ? 40 : 3, bike ? 12 : 2 );
			// air drag only (rolling resistance is in the tyres)
			F.addScaledVector( v, - k * Math.hypot( vh, v.y * 0.6 ) );
			rb.applyImpulse( V7.copy( F ).multiplyScalar( h ), true );
			rb.applyTorqueImpulse( V7.copy( T ).multiplyScalar( h ), true );
			// expected velocity: tyre impulses are ours, not a crash, so they count as expected
			const v1 = rb.linvel();
			this.vBefore.copy( v ).addScaledVector( F, h / m ).add( V7.set( v1.x - v0.x, v1.y - v0.y, v1.z - v0.z ) ).y -= 9.81 * h;
			return;

		}

		if ( R.active ) {

			// --- lift: anti-grav thrusters hold a commanded vertical speed (PD on climb rate) ---
			// High gain + powered descent (force may point down) so Q / E respond almost instantly
			// and let go of them and the car stops climbing or sinking just as fast.
			let vyT = R.vert * s.climb * ( R.vert < 0 ? 1.5 : 1.35 );
			if ( vyT < 0 ) {

				// ground flare: powered descent (up to 5 g) used to slam into the surface at 30-45 m/s and cost ~20 %
				// hull on every landing. Cap the sink rate to what the thrusters can cancel over the height left:
				// full dive speed high up, ~4 m/s at touchdown (under the 8 m/s impact threshold). Auto-land is gentler.
				const p = this.phys!, Rr = p.R, o = this.currPos;
				const hit = p.world.castRay( new Rr.Ray( { x: o.x, y: o.y + 0.3, z: o.z }, { x: 0, y: - 1, z: 0 } ), 120, true, undefined, undefined, undefined, rb );
				if ( hit ) {

					const h = Math.max( 0, hit.timeOfImpact - 0.9 ), decel = this.landAssist ? 6 : 9;
					vyT = Math.max( vyT, - Math.max( 1.5, Math.sqrt( 2 * decel * h ) ) );

				}

			}
			F.y += m * THREE.MathUtils.clamp( 9.81 + 16 * ( vyT - v.y ), - 9.81 * 4, 9.81 * 6 ); // ±5 g net either way
			// --- thrust along the flat heading; quadratic drag sets the top speed ---
			const k = m * s.accel / ( s.maxSpeed * s.maxSpeed ); // ½ρC_dA, tuned so thrust = drag at top speed
			let thrust = 0;
			if ( R.fwd > 0 ) thrust = ( this.boosting ? k * s.boostSpeed * s.boostSpeed : m * s.accel ) * R.fwd;
			else if ( R.fwd < 0 ) thrust = vf > 1 ? - m * s.accel * 1.6 * - R.fwd : - m * 6 * - R.fwd; // brake, then gentle reverse
			F.addScaledVector( ff, thrust );
			// --- air brake (B): hard deceleration of all horizontal motion, up to ~4.3 g, eases off near a stop ---
			if ( R.brake ) { const bf = m * Math.min( 42, 5 + vh * 1.6 ) / Math.max( vh, 0.4 ); F.x -= v.x * bf; F.z -= v.z * bf; }
			// --- side-slip grip (aero side force): small drift that grows with speed ---
			const grip = 2.6 + 3 / ( 1 + Math.abs( vf ) * 0.05 );
			F.addScaledVector( rr, - m * grip * vl );
			// --- yaw: torque toward a target turn rate ---
			const sf = Math.min( 1, Math.abs( vf ) / s.maxSpeed );
			const wT = - R.steer * s.turn * ( 1.1 - 0.35 * sf ) * ( vf < - 0.5 ? - 1 : 1 );
			const Iy = 1500 * ( 0.85 * 0.85 + 2.28 * 2.28 ) / 3; // box inertia about y
			T.y += Iy * 7 * ( wT - w.y );
			// --- attitude: PD controller toward a banked, slightly pitched pose (coordinated turn) ---
			const bank = THREE.MathUtils.clamp( - w.y * sf * 0.42 - vl * 0.015, - 0.6, 0.6 );
			const pitch = THREE.MathUtils.clamp( v.y * 0.012 + ( this.boosting ? - 0.05 : 0 ) - R.fwd * 0.03 * sf, - 0.35, 0.35 );
			this.attitude( T, Q0, w, heading, pitch, bank, 1500, 46, 13 );

		} else {

			// unpiloted: no lift; the body settles on whatever it sits on, and rights itself gently
			this.attitude( T, Q0, w, heading, 0, 0, 1500, 18, 8 );

		}

		// air drag (all directions) + a little linear damping so it coasts to a stop
		const k = m * s.accel / ( s.maxSpeed * s.maxSpeed );
		F.addScaledVector( v, - k * Math.hypot( vh, v.y * 0.6 ) - m * 0.05 );
		// soft world bounds / ceiling
		const p = rb.translation();
		if ( p.y > 1100 ) F.y -= m * ( p.y - 1100 ) * 2;
		if ( Math.abs( p.x ) > 2600 ) F.x -= Math.sign( p.x ) * m * 20;
		if ( p.z < - 2600 || p.z > 1200 ) F.z -= Math.sign( p.z + 700 ) * m * 20;

		rb.applyImpulse( V7.copy( F ).multiplyScalar( h ), true );
		rb.applyTorqueImpulse( V7.copy( T ).multiplyScalar( h ), true );
		this.vBefore.copy( v ).addScaledVector( F, h / m ).y -= 9.81 * h; // expected velocity without contacts

	}

	// ---------------------------------------------------------------- driving on the ground (raycast vehicle)
	// No rolling wheel bodies (they snag and jitter at speed): each wheel is a ray fired down from its mount on
	// the body. Its hit gives a spring-damper force (Hooke's law), and the tyre forces are applied at the contact.
	/** wheel mounts in the body frame: x half-track, z axle position (front first) */
	private static WHEELS: Record<string, [ number, number ][]> = {
		car: [ [ - 0.8, - 1.45 ], [ 0.8, - 1.45 ], [ - 0.8, 1.45 ], [ 0.8, 1.45 ] ],
		bike: [ [ - 0.12, - 0.95 ], [ 0.12, - 0.95 ], [ - 0.12, 0.95 ], [ 0.12, 0.95 ] ]
	};
	/** tyre grip (μ) normally and on the rear wheels with the handbrake on, and how hard the handbrake bites */
	static GRIP = { mu: 1.25, rearHandbrake: 0.85, handbrakeBite: 0.5, yawDamp: 1.0 }; // tuned: handbrake drift builds to ~25° and recovers on release
	private static SUSP = { mount: 0.5, rest: 0.35, radius: 0.3, k: 26000, c: 3200 }; // ~0.14 m static sag, half-critical damping
	driving = false;
	private lean = 0;
	private driveAir = 0;
	private load = 0; // total spring force on the ground (N)
	private wheelHit = [ false, false, false, false ];
	private wheelLoad = [ 0, 0, 0, 0 ];
	private wheelPt = [ new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3() ];
	private wheelN = [ new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3() ];
	private wheelComp = [ 0, 0, 0, 0 ];
	private steerAngle = 0;
	private wheelRoll = 0;
	private ray: any = null;

	private suspension( h: number, q: THREE.Quaternion, v: THREE.Vector3 ) {

		const rb = this.rb!, p = this.phys!, S = Vehicle.SUSP, W = WV;
		const mounts = Vehicle.WHEELS[ this.id === 'bike' ? 'bike' : 'car' ];
		const t = rb.translation();
		const down = W[ 0 ].set( 0, - 1, 0 ).applyQuaternion( q );
		this.ray ??= new p.R.Ray( { x: 0, y: 0, z: 0 }, { x: 0, y: - 1, z: 0 } );
		let n = 0; this.load = 0;
		for ( let i = 0; i < 4; i ++ ) {

			const o = W[ 1 ].set( mounts[ i ][ 0 ], S.mount, mounts[ i ][ 1 ] ).applyQuaternion( q ).add( t as THREE.Vector3 );
			this.ray.origin = o; this.ray.dir = down;
			const hit = p.world.castRayAndGetNormal( this.ray, S.rest + S.radius, true, undefined, undefined, undefined, rb );
			this.wheelHit[ i ] = !! hit; this.wheelLoad[ i ] = 0;
			if ( ! hit ) { this.wheelComp[ i ] = 0; continue; }
			const comp = S.rest + S.radius - hit.timeOfImpact;
			const pt = this.wheelPt[ i ].copy( o ).addScaledVector( down, hit.timeOfImpact );
			this.wheelN[ i ].set( hit.normal.x, hit.normal.y, hit.normal.z );
			// spring + damper along the body's up axis, on the compression rate measured by the ray
			const rate = ( comp - this.wheelComp[ i ] ) / h;
			this.wheelComp[ i ] = comp;
			const Fs = Math.max( 0, S.k * comp + S.c * rate );
			this.wheelLoad[ i ] = Fs; this.load += Fs; n ++;
			rb.applyImpulseAtPoint( { x: - down.x * Fs * h, y: - down.y * Fs * h, z: - down.z * Fs * h }, { x: pt.x, y: pt.y, z: pt.z }, true );

		}

		if ( n ) { const lv = rb.linvel(); v.set( lv.x, lv.y, lv.z ); } // the springs changed it: the rest of the step sees the new velocity
		return n;

	}

	/** Tyre forces at each loaded contact: all-wheel drive, brakes, and the lateral grip that steers (and lets it drift). */
	private tyres( h: number, q: THREE.Quaternion, m: number, thrust: number, steer: number, vf: number, handbrake: boolean ) {

		const rb = this.rb!, W = WV;
		const fwd = W[ 0 ].set( 0, 0, - 1 ).applyQuaternion( q );
		const upB = W[ 1 ].set( 0, 1, 0 ).applyQuaternion( q );
		// steering lock shrinks with speed (0.55 rad parked → ~0.12 rad at 60 m/s), like a real rack
		this.steerAngle = - steer * 0.55 / ( 1 + Math.abs( vf ) * 0.06 );
		const n = this.wheelHit.filter( Boolean ).length || 1;
		const share = m / n;
		const com = rb.worldCom();
		for ( let i = 0; i < 4; i ++ ) {

			if ( ! this.wheelHit[ i ] ) continue;
			const front = i < 2, nrm = this.wheelN[ i ], pt = this.wheelPt[ i ];
			const lv = rb.linvel(), av = rb.angvel();
			// wheel heading in the ground plane, and its sideways axis
			const wf = W[ 2 ].copy( fwd ); if ( front ) wf.applyAxisAngle( upB, this.steerAngle );
			wf.addScaledVector( nrm, - wf.dot( nrm ) ).normalize();
			const ws = W[ 3 ].crossVectors( wf, nrm ).normalize();
			// velocity of the contact patch
			const r = W[ 4 ].set( pt.x - com.x, pt.y - com.y, pt.z - com.z );
			const vp = W[ 5 ].set( av.x, av.y, av.z ).cross( r ).add( W[ 6 ].set( lv.x, lv.y, lv.z ) );
			const slipSide = vp.dot( ws ), slipFwd = vp.dot( wf );
			// friction circle: μ·load, shared between drive/brake and cornering
			const G = Vehicle.GRIP;
			const mu = ! front && handbrake ? G.rearHandbrake : G.mu; // handbrake (Space): the rear lets go and the tail steps out
			const Fmax = mu * this.wheelLoad[ i ] * h;
			// rolling resistance: 1.5 % of the wheel's load, against its rolling direction (fades to 0 at a stop)
			let Jf = - Math.sign( slipFwd ) * Math.min( Math.abs( slipFwd ) * share, 0.015 * this.wheelLoad[ i ] ) * h;
			Jf += thrust * h / n; // electric all-wheel drive: every wheel on the ground pulls
			if ( ! front && handbrake ) Jf -= Math.sign( slipFwd ) * Math.min( Math.abs( slipFwd ) * share * 0.5, Fmax * G.handbrakeBite );
			Jf = THREE.MathUtils.clamp( Jf, - Fmax, Fmax );
			const left = Math.sqrt( Math.max( 0, Fmax * Fmax - Jf * Jf ) );
			const Js = THREE.MathUtils.clamp( - slipSide * share * 0.9, - left, left ); // past the limit it slides: a drift
			const J = W[ 7 ].copy( wf ).multiplyScalar( Jf ).addScaledVector( ws, Js );
			rb.applyImpulseAtPoint( { x: J.x, y: J.y, z: J.z }, { x: pt.x, y: pt.y, z: pt.z }, true );

		}

		this.wheelRoll += vf * h / Vehicle.SUSP.radius;

	}

	/** PD torque that turns the body toward (yaw, pitch, roll) — about pitch/roll axes only. */
	private attitude( T: THREE.Vector3, q: THREE.Quaternion, w: THREE.Vector3, yaw: number, pitch: number, roll: number, I: number, kp: number, kd: number ) {

		Q1.setFromEuler( E0.set( pitch, yaw, roll, 'YXZ' ) );
		Q2.copy( Q1 ).multiply( Q3.copy( q ).invert() ); // error rotation (world frame)
		if ( Q2.w < 0 ) Q2.set( - Q2.x, - Q2.y, - Q2.z, - Q2.w );
		const ang = 2 * Math.acos( Math.min( 1, Q2.w ) );
		const sn = Math.sqrt( Math.max( 1e-9, 1 - Q2.w * Q2.w ) );
		V8.set( Q2.x / sn, Q2.y / sn, Q2.z / sn ).multiplyScalar( ang );
		V8.y = 0; // yaw is handled by the steering torque
		const Ixz = I * ( 0.85 * 0.85 + 0.5 * 0.5 + 2.28 * 2.28 ) / 3 * 0.75;
		T.x += Ixz * ( kp * V8.x - kd * w.x );
		T.z += Ixz * ( kp * V8.z - kd * w.z );

	}

	/** After each step: record state for interpolation, measure contact impulses (damage). */
	private afterStep() {

		const rb = this.rb!;
		const t = rb.translation(), q = rb.rotation(), lv = rb.linvel();
		this.prevPos.copy( this.currPos ); this.prevQuat.copy( this.currQuat );
		this.currPos.set( t.x, t.y, t.z ); this.currQuat.set( q.x, q.y, q.z, q.w );
		// Δv that the solver added on top of our forces + gravity = collision impulse / mass
		const dvv = V9.set( lv.x, lv.y, lv.z ).sub( this.vBefore ), dv = dvv.length();
		if ( dv > this.impactAcc * 0.9 ) this.impactDir.copy( dvv ); // which way the hit pushed us
		this.impactAcc = Math.max( this.impactAcc * 0.9, dv );
		this.clock += this.phys!.h;
		if ( this.impactAcc > 6 && this.clock - this.lastImpact > 0.35 ) {

			const impact = this.impactAcc;
			this.lastImpact = this.clock; this.impactAcc = 0;
			this.hull = Math.max( 0, this.hull - Math.min( 0.45, ( impact - 6 ) * 0.014 ) );
			if ( impact > 8 ) this.dent( this.impactDir, impact );
			this.onImpact( impact );

		}

	}

	/**
	 * Crumple the body where it was hit: the contact is where a ray from the hull's centre, against the
	 * push the crash gave us, leaves the 1.9 × 1.1 × 4.8 m hull. Every vertex of the shown model within
	 * `r` of it is pushed in along the hit, by up to `depth` (smooth falloff), and the normals are rebuilt
	 * so the dent catches the light. Meshes get their own copy of the geometry on the first dent (models
	 * are shared with rivals and the garage); repair() puts the factory geometry back.
	 */
	private dent( push: THREE.Vector3, impact: number ) {

		if ( push.lengthSq() < 1e-6 ) return;
		this.body.updateMatrixWorld( true );
		const toBody = new THREE.Matrix4().copy( this.body.matrixWorld ).invert();
		const into = push.clone().normalize().applyQuaternion( this.root.quaternion.clone().invert() ); // in the body frame
		const out = into.clone().negate(); // from the centre toward the contact
		const C = new THREE.Vector3( 0, 0.62, 0 ), H = new THREE.Vector3( 0.95, 0.5, 2.4 );
		const t = Math.min( ...[ 'x', 'y', 'z' ].map( ( a ) => Math.abs( ( out as any )[ a ] ) > 1e-4 ? ( H as any )[ a ] / Math.abs( ( out as any )[ a ] ) : Infinity ) );
		const hit = C.clone().addScaledVector( out, t );
		const depth = Math.min( 0.14, ( impact - 8 ) * 0.01 + 0.03 ), r = 0.45 + Math.min( 0.45, ( impact - 8 ) * 0.025 );
		const v = new THREE.Vector3();
		this.body.traverse( ( o: any ) => {

			if ( ! o.isMesh || o.isSkinnedMesh || ( this.rider && isUnder( o, this.rider ) ) || this.thrusterGlow.includes( o ) ) return;
			const mt = o.material as THREE.Material;
			if ( ! mt || mt.transparent || mt.blending === THREE.AdditiveBlending ) return;
			const m2b = new THREE.Matrix4().multiplyMatrices( toBody, o.matrixWorld ), b2m = m2b.clone().invert();
			// cheap reject: is the dent sphere near this mesh at all?
			o.geometry.boundingBox || o.geometry.computeBoundingBox();
			if ( o.geometry.boundingBox.clone().applyMatrix4( m2b ).distanceToPoint( hit ) > r ) return;
			if ( ! this.dented.has( o ) ) {

				// own, float copy (meshopt-quantised positions can't hold the new values)
				this.dented.set( o, o.geometry );
				const g = o.geometry.clone();
				for ( const n of [ 'position', 'normal' ] ) {

					const at = g.getAttribute( n );
					if ( ! at || at.array instanceof Float32Array && ! at.isInterleavedBufferAttribute ) continue;
					const f = new Float32Array( at.count * 3 );
					for ( let i = 0; i < at.count; i ++ ) { f[ i * 3 ] = at.getX( i ); f[ i * 3 + 1 ] = at.getY( i ); f[ i * 3 + 2 ] = at.getZ( i ); }
					g.setAttribute( n, new THREE.BufferAttribute( f, 3 ) );

				}

				o.geometry = g;

			}

			const pos = o.geometry.getAttribute( 'position' );
			const near = new Uint8Array( pos.count );
			let moved = 0;
			for ( let i = 0; i < pos.count; i ++ ) {

				v.fromBufferAttribute( pos, i ).applyMatrix4( m2b );
				const d = v.distanceTo( hit );
				if ( d < r * 1.25 ) near[ i ] = 1;
				if ( d >= r ) continue;
				const k = 1 - d / r;
				v.addScaledVector( into, depth * k * k * ( 3 - 2 * k ) ).applyMatrix4( b2m );
				pos.setXYZ( i, v.x, v.y, v.z ); moved ++;

			}

			if ( moved ) {

				pos.needsUpdate = true;
				// new normals only in and around the dent: elsewhere keep the model's authored shading
				const nrm = o.geometry.getAttribute( 'normal' ), old = nrm ? ( nrm.array as Float32Array ).slice() : null;
				o.geometry.computeVertexNormals();
				if ( old ) { const a = o.geometry.getAttribute( 'normal' ).array as Float32Array; for ( let i = 0; i < near.length; i ++ ) if ( ! near[ i ] ) { a[ i * 3 ] = old[ i * 3 ]; a[ i * 3 + 1 ] = old[ i * 3 + 1 ]; a[ i * 3 + 2 ] = old[ i * 3 + 2 ]; } }
				o.geometry.computeBoundingSphere();

			}

		} );

	}

	/** Undo every dent (garage, respawn, new car). */
	repair() {

		for ( const [ mesh, g ] of this.dented ) { mesh.geometry.dispose(); mesh.geometry = g; }
		this.dented.clear();

	}

	/** Ray straight down: are we resting on something? */
	private groundCheck() {

		const p = this.phys!, R = p.R;
		const o = this.currPos;
		const hit = p.world.castRay( new R.Ray( { x: o.x, y: o.y + 0.5, z: o.z }, { x: 0, y: - 1, z: 0 } ), 1.0, true, undefined, undefined, undefined, this.rb! );
		return !! hit;

	}

	update( dt: number, t: number, frozen: boolean ) {

		const k = input.keys;
		const s = this.stats;
		const active = this.piloted && ! frozen;
		const fwdIn = active ? ( ( k.has( 'KeyW' ) || k.has( 'ArrowUp' ) ? 1 : 0 ) - ( k.has( 'KeyS' ) || k.has( 'ArrowDown' ) ? 1 : 0 ) + input.moveY ) : 0;
		const steer = active ? ( ( k.has( 'KeyD' ) || k.has( 'ArrowRight' ) ? 1 : 0 ) - ( k.has( 'KeyA' ) || k.has( 'ArrowLeft' ) ? 1 : 0 ) + input.moveX ) : 0;
		const vert = active ? ( ( held( BIND.up ) || input.touchUp ? 1 : 0 ) - ( held( BIND.down ) || input.touchDown ? 1 : 0 ) ) : 0;
		const brake = active && held( BIND.brake ) ? 1 : 0;
		if ( this.braking !== !! brake || ( fwdIn < 0 ) !== this.reverseLit ) {

			this.braking = !! brake; this.reverseLit = fwdIn < 0;
			for ( const mt of this.brakeMats ) mt.emissiveIntensity = this.braking || fwdIn < 0 ? 16 : 5; // brake lights
			this.brakeLevel.value = this.braking || fwdIn < 0 ? 3.2 : 1;

		}
		this.boosting = active && ( held( BIND.boost ) || input.touchRun ) && this.boost > 0.02 && fwdIn > 0;
		this.boost = THREE.MathUtils.clamp( this.boost + ( this.boosting ? - 0.22 : 0.12 ) * dt, 0, 1 );
		this.throttle = THREE.MathUtils.damp( this.throttle, Math.abs( fwdIn ) + Math.abs( vert ) * 0.4, 6, dt );

		this.input.fwd = brake ? 0 : fwdIn; this.input.steer = steer; this.input.vert = vert; this.input.brake = brake; this.input.active = active;
		if ( this.rb && this.phys ) {

			if ( ! frozen ) {

				this.phys.step( dt, ( h ) => this.applyForces( h ), () => this.afterStep() );

			}

			// interpolate between the last two physics states (smooth at any frame rate)
			const a = this.phys.alpha;
			this.root.position.lerpVectors( this.prevPos, this.currPos, a );
			this.root.quaternion.slerpQuaternions( this.prevQuat, this.currQuat, a );
			const lv = this.rb.linvel(), av = this.rb.angvel();
			this.velocity.set( lv.x, lv.y, lv.z );
			this.yawRate = av.y;
			const f = V2.set( 0, 0, - 1 ).applyQuaternion( this.root.quaternion );
			this.yaw = Math.atan2( - f.x, - f.z );
			this.landed = this.driving || ( this.groundCheck() && this.velocity.y < 1.5 );

		}

		const sf = Math.min( 1, this.speed / s.maxSpeed );
		const vy = this.velocity.y;
		this.airborne = this.landed ? 0 : this.airborne + dt;

		// --- visual body motion ---
		const hoverAnim = this.landed ? 0 : 1;
		const bob = hoverAnim * ( Math.sin( t * 2.1 ) * 0.06 + Math.sin( t * 3.7 ) * 0.025 );
		// bank + pitch now come from the rigid body itself; only a little thruster shimmer is cosmetic
		void sf; void vy;
		// bike on the road: lean into the turn by the real balance angle atan(v·ω / g), pivoting on the tyres
		const leanT = this.id === 'bike' && this.driving ? THREE.MathUtils.clamp( Math.atan( this.velocity.dot( this.forward ) * this.yawRate / 9.81 ), - 0.75, 0.75 ) : 0;
		this.lean = THREE.MathUtils.damp( this.lean, leanT, 6, dt );
		this.body.rotation.set( 0, 0, this.lean );
		this.body.position.y = THREE.MathUtils.damp( this.body.position.y, bob * 0.5, 4, dt );

		// SkyCar: wheels swing down into thrusters when airborne
		// ...and stay down, rolling and steering, while it drives on the road
		this.hover = THREE.MathUtils.damp( this.hover, this.driving || ( this.landed && this.speed < 3 ) ? 0 : 1, this.driving ? 8 : 3, dt );
		this.wheels.forEach( ( w, i ) => {

			const side = Math.sign( w.position.x ) || 1;
			const q = new THREE.Quaternion().setFromAxisAngle( new THREE.Vector3( 0, 0, 1 ), side * this.hover * Math.PI / 2 );
			const front = w.position.z < 0;
			const roll = new THREE.Quaternion().setFromAxisAngle( new THREE.Vector3( 1, 0, 0 ), - this.wheelRoll * ( 1 - this.hover ) );
			const steerQ = new THREE.Quaternion().setFromAxisAngle( UP, front ? this.steerAngle * ( 1 - this.hover ) : 0 );
			w.quaternion.copy( this.wheelBase[ i ] ).premultiply( roll ).premultiply( steerQ ).premultiply( q );
			this.thrusterGlow[ i ].visible = this.hover > 0.6;
			this.thrusterGlow[ i ].scale.setScalar( 0.8 + this.throttle * 0.6 + ( this.boosting ? 0.6 : 0 ) );

		} );

		this.headlight.intensity = this.piloted ? 220 : 0;
		this.engineGlow.intensity = this.piloted ? 40 + this.throttle * 80 + ( this.boosting ? 120 : 0 ) : 0;

	}

}

const isUnder = ( o: THREE.Object3D, root: THREE.Object3D ) => { for ( let p: THREE.Object3D | null = o; p; p = p.parent ) if ( p === root ) return true; return false; };

export { STREET_Y };
