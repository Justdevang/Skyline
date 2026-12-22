/**
 * Third-person character: loads the user's survival character (retargeted idle/walk/run),
 * capsule-vs-BVH collision (three-mesh-bvh), camera-relative movement, jump, stamina,
 * footstep events (metal vs grate) and a shoulder-mounted flashlight.
 */
import * as THREE from 'three/webgpu';
import { isPhone } from '../core/settings';
import { fetchPack, versioned } from '../core/assets';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { MeshBVH } from 'three-mesh-bvh';
import type RAPIER from '@dimforge/rapier3d-compat';
import { colliders, SPAWN, SPAWN_YAW, STREET_Y } from '../world/layout';
import type { Physics } from '../game/physics';
import type { SolidWorld } from '../game/collision';
import { input } from '../core/input';
import { emissiveMaterial } from '../materials/common';

const UP = new THREE.Vector3( 0, 1, 0 );

export type Surface = 'metal' | 'grate';

/** Where a rider's body meets a bike, in the vehicle's frame: saddle (hip), grips, footpegs (x = half spacing), tuck angle. */
export interface RiderRig { hip: THREE.Vector3; grip: THREE.Vector3; peg: THREE.Vector3; lean: number }

export class Player {

	root = new THREE.Group(); // feet position, yaw = facing
	model!: THREE.Object3D;
	clips: THREE.AnimationClip[] = []; // the loaded clips (the street crowd bakes Walk / Idle from them)
	mixer!: THREE.AnimationMixer;
	actions: Record<string, THREE.AnimationAction> = {};
	current = 'Idle';
	bvh!: MeshBVH;
	colliderMesh!: THREE.Mesh;
	velocity = new THREE.Vector3();
	onGround = true;
	facing = SPAWN_YAW;
	speed = 0;
	stamina = 1;
	/** out of breath: can't run again until stamina is back to RECOVER (no run/walk flicker at the limit) */
	winded = false;
	gaitRun = false; // Run vs Walk (animation, footsteps, camera bob), with hysteresis
	/** per clip: how far to raise the model so that clip's planted sole rests on the ground */
	private footLift: Record<string, number> = {};
	health = 0.86;
	headBone: THREE.Object3D | null = null;
	shoulderBone: THREE.Object3D | null = null;
	flashlight: THREE.SpotLight;
	flashLed: THREE.Mesh;
	flashOn = false;
	onStep: ( s: Surface, run: boolean ) => void = () => {};
	surfaceAt: ( p: THREE.Vector3 ) => Surface = () => 'metal';
	private stepDist = 0;
	/**
	 * Out in the city (anywhere off the home roof) the character moves with Rapier's character controller
	 * against the same colliders as the car: streets, rooftops, walls, props. The home roof keeps its
	 * detailed BVH (walkways, rails).
	 */
	city = false;
	private phys: Physics | null = null;
	private solidWorld: SolidWorld | null = null;
	private kcc: RAPIER.KinematicCharacterController | null = null;
	private body: RAPIER.Collider | null = null;
	private homeBox = new THREE.Box3();
	private lastSafe = new THREE.Vector3();
	private capsule = { radius: 0.32, segment: new THREE.Line3( new THREE.Vector3( 0, 0.32, 0 ), new THREE.Vector3( 0, 1.42, 0 ) ) };

	constructor( scene: THREE.Scene ) {

		this.root.position.copy( SPAWN );
		scene.add( this.root );
		this.buildCollider();

		// shoulder flashlight (cookie-projected spot with shadows)
		const fl = new THREE.SpotLight( 0xdff6ff, 0, 45, 0.42, 0.55, 1.6 );
		fl.castShadow = ! isPhone; // its shadow map redraws ~80 meshes every frame, torch on or off
		fl.shadow.mapSize.set( 1024, 1024 );
		fl.shadow.bias = - 0.0002;
		fl.map = cookieTexture();
		scene.add( fl, fl.target );
		this.flashlight = fl;
		this.flashLed = new THREE.Mesh( new THREE.SphereGeometry( 0.018, 10, 8 ), emissiveMaterial( 0x55eaff, 30 ) );
		scene.add( this.flashLed );

	}

	/** Merge every collider box registered by the world into one BVH. */
	private buildCollider() {

		const geos = colliders.map( ( c ) => {

			const g = new THREE.BoxGeometry( c.size.x, c.size.y, c.size.z );
			g.rotateY( c.rotY );
			g.translate( c.center.x, c.center.y, c.center.z );
			g.deleteAttribute( 'uv' ); g.deleteAttribute( 'normal' );
			return g;

		} );
		const merged = mergeGeometries( geos );
		merged.computeBoundingBox();
		this.homeBox.copy( merged.boundingBox! ).expandByVector( new THREE.Vector3( 0.4, 3, 0.4 ) );
		this.bvh = new MeshBVH( merged );
		( merged as any ).boundsTree = this.bvh;
		this.colliderMesh = new THREE.Mesh( merged );
		this.colliderMesh.visible = false;

	}

	async load( url: string, onProgress?: ( p: number ) => void ) {

		const loader = new GLTFLoader();
		loader.setMeshoptDecoder( MeshoptDecoder );
		let gltf: any;
		if ( url.endsWith( '.b64.json' ) ) {

			// Hosts that won't serve .glb and block data: fetches get the GLB as base64 inside JSON.
			const { glb } = await fetchPack( url );
			onProgress?.( 0.6 );
			const bin = Uint8Array.from( atob( glb ), ( c ) => c.charCodeAt( 0 ) );
			gltf = await loader.parseAsync( bin.buffer, url.slice( 0, url.lastIndexOf( '/' ) + 1 ) );
			onProgress?.( 1 );

		} else {

			gltf = await loader.loadAsync( versioned( url ), ( e ) => { if ( e.total ) onProgress?.( e.loaded / e.total ); } );

		}
		const model = gltf.scene;
		model.rotation.y = Math.PI; // exported facing +Z; our forward is -Z
		model.traverse( ( o: any ) => {

			if ( o.isMesh ) {

				o.castShadow = true;
				o.receiveShadow = true;
				o.frustumCulled = false;
				const m = o.material;
				if ( m && /Hair|Brows/i.test( m.name ) ) {

					m.transparent = false;
					m.alphaTest = 0.42;
					m.side = THREE.DoubleSide;
					m.depthWrite = true;

				}

				if ( m && /Eye/i.test( m.name ) ) { m.roughness = 0.05; m.envMapIntensity = 1.5; }

			}

			if ( o.isBone ) {

				if ( o.name === 'head' ) this.headBone = o;
				if ( o.name === 'clavicle_r' ) this.shoulderBone = o;

			}

		} );
		this.model = model;
		this.root.add( model );
		this.mixer = new THREE.AnimationMixer( model );
		this.clips = gltf.animations;
		for ( const clip of gltf.animations ) this.actions[ clip.name ] = this.mixer.clipAction( clip );
		const run = gltf.animations.find( ( c ) => c.name === 'Run' );
		if ( run ) {

			// airborne pose: a frozen mid-stride frame of the run cycle
			const jump = run.clone(); jump.name = 'Jump';
			const a = this.mixer.clipAction( jump );
			a.timeScale = 0; a.time = run.duration * 0.28;
			this.actions.Jump = a;

		}

		if ( this.actions.Walk ) this.actions.Walk.timeScale = 1.05;
		if ( this.actions.Run ) this.actions.Run.timeScale = 1.05;
		this.actions.Idle?.play();
		this.root.rotation.y = this.facing;
		// stand the soles on the ground. The clips put the planted sole at different heights (walk and run ~3 cm
		// lower than idle), so feet showed sunk into the street while moving. Measure each clip's lowest sole
		// point once, then lift the model by the blend of the clips that are playing (see update()).
		const v = new THREE.Vector3(), shoes: THREE.SkinnedMesh[] = [];
		model.traverse( ( o: any ) => { if ( o.isSkinnedMesh && /Shoe/i.test( o.material?.name ?? '' ) ) shoes.push( o ); } );
		const probe = new THREE.AnimationMixer( model );
		model.position.y = 0;
		this.root.updateMatrixWorld( true );
		const toRoot = this.root.matrixWorld.clone().invert();
		for ( const name of [ 'Idle', 'Walk', 'Run' ] ) {

			const clip = this.actions[ name ]?.getClip();
			if ( ! clip || ! shoes.length ) continue;
			let low = Infinity;
			for ( let k = 0; k < 12; k ++ ) {

				probe.stopAllAction(); probe.clipAction( clip ).reset().play(); probe.setTime( clip.duration * k / 12 );
				this.root.updateMatrixWorld( true );
				for ( const m of shoes ) for ( let i = 0, n = m.geometry.attributes.position.count; i < n; i ++ ) low = Math.min( low, m.getVertexPosition( i, v ).applyMatrix4( m.matrixWorld ).applyMatrix4( toRoot ).y );

			}
			if ( Number.isFinite( low ) && Math.abs( low ) < 0.15 ) this.footLift[ name ] = - low;

		}
		probe.stopAllAction(); probe.uncacheRoot( model );
		this.mixer.update( 0 );

	}

	/** Backpack on the upper spine, sat against the back (the model is centred, 2.2 units tall). */
	pack: THREE.Object3D | null = null;
	static PACK = { height: 0.56, back: 0.2, down: - 0.12 };
	async wear( url: string ) {

		const loader = new GLTFLoader();
		loader.setMeshoptDecoder( MeshoptDecoder );
		const { glb } = await fetchPack( url );
		const gltf: any = await loader.parseAsync( Uint8Array.from( atob( glb ), ( c ) => c.charCodeAt( 0 ) ).buffer, '' );
		const pack: THREE.Object3D = gltf.scene;
		pack.traverse( ( o: any ) => { if ( o.isMesh ) { o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false; } } );
		const spine = this.model?.getObjectByName( 'spine_05' );
		if ( ! spine ) return;
		const size = new THREE.Box3().setFromObject( pack ).getSize( new THREE.Vector3() );
		const s = Player.PACK.height / size.y;
		// where it should sit, in the character's own frame (forward -Z): behind the upper back
		this.root.updateMatrixWorld( true );
		const sp = spine.getWorldPosition( new THREE.Vector3() ).applyMatrix4( this.root.matrixWorld.clone().invert() );
		sp.add( new THREE.Vector3( 0, Player.PACK.down, Player.PACK.back ) );
		const want = this.root.matrixWorld.clone().multiply( new THREE.Matrix4().compose( sp, new THREE.Quaternion(), new THREE.Vector3( s, s, s ) ) );
		new THREE.Matrix4().copy( spine.matrixWorld ).invert().multiply( want ).decompose( pack.position, pack.quaternion, pack.scale );
		spine.add( pack );
		this.pack = pack;
		// the character's own (plain) backpack mesh would sit over the new one
		this.model!.traverse( ( o ) => { if ( o.name === 'Backpack' ) o.visible = false; } );

	}

	/**
	 * A copy of the character (with the backpack) seated on a bike like a real rider: pelvis on the saddle,
	 * torso tucked forward, hands on the grips and feet on the pegs. Hands and feet are placed with analytic
	 * two-bone IK (shoulder-elbow-hand, hip-knee-foot), so they land exactly on the bike's controls whatever
	 * the character's proportions. `rig` points are in the vehicle's frame (x right, y up, -z forward).
	 */
	makeRider( rig: RiderRig ) {

		const g = new THREE.Group();
		const body = cloneSkinned( this.model! ); // keeps the model's half-turn, so it faces -Z like the vehicle
		g.add( body );
		const mx = new THREE.AnimationMixer( body );
		const idle = this.clips.find( ( c ) => c.name === 'Idle' );
		if ( idle ) { mx.clipAction( idle ).play(); mx.update( 0 ); }
		// (no stopAllAction: stopping makes the mixer restore every bone to the bind pose; just drop the mixer)
		const B = ( n: string ) => body.getObjectByName( n )!;
		const W = ( o: THREE.Object3D ) => { g.updateMatrixWorld( true ); return o.getWorldPosition( new THREE.Vector3() ); };
		const X = new THREE.Vector3( 1, 0, 0 );
		const turn = ( b: THREE.Object3D, q: THREE.Quaternion ) => {

			// apply a rotation given in the rider's frame to bone b
			g.updateMatrixWorld( true );
			const pq = b.parent!.getWorldQuaternion( new THREE.Quaternion() ), bq = b.getWorldQuaternion( new THREE.Quaternion() );
			b.quaternion.copy( pq.invert().multiply( q.clone().multiply( bq ) ) );

		};
		const aim = ( b: THREE.Object3D, child: THREE.Object3D, target: THREE.Vector3 ) => {

			const from = W( b ), cur = W( child ).sub( from ).normalize(), want = target.clone().sub( from ).normalize();
			turn( b, new THREE.Quaternion().setFromUnitVectors( cur, want ) );

		};
		const ik = ( a: string, m: string, e: string, target: THREE.Vector3, pole: THREE.Vector3 ) => {

			const A = B( a ), M = B( m ), E = B( e );
			const pa = W( A ), l1 = pa.distanceTo( W( M ) ), l2 = W( M ).distanceTo( W( E ) );
			const at = target.clone().sub( pa ), d = THREE.MathUtils.clamp( at.length(), Math.abs( l1 - l2 ) + 1e-3, l1 + l2 - 1e-3 );
			at.normalize();
			const along = ( l1 * l1 - l2 * l2 + d * d ) / ( 2 * d ), h = Math.sqrt( Math.max( 0, l1 * l1 - along * along ) );
			const side = pole.clone().sub( at.clone().multiplyScalar( pole.dot( at ) ) ).normalize();
			const joint = pa.clone().addScaledVector( at, along ).addScaledVector( side, h );
			aim( A, M, joint );
			aim( M, E, pa.clone().addScaledVector( at, d ) );

		};
		// 1. hips onto the saddle
		const off = rig.hip.clone().sub( W( B( 'pelvis' ) ) );
		body.position.add( off );
		// 2. tuck: lean the back over the tank, head up to see the road
		turn( B( 'spine_01' ), new THREE.Quaternion().setFromAxisAngle( X, - rig.lean * 0.55 ) );
		turn( B( 'spine_03' ), new THREE.Quaternion().setFromAxisAngle( X, - rig.lean * 0.3 ) );
		turn( B( 'spine_05' ), new THREE.Quaternion().setFromAxisAngle( X, - rig.lean * 0.15 ) );
		turn( B( 'neck_01' ), new THREE.Quaternion().setFromAxisAngle( X, rig.lean * 0.6 ) );
		turn( B( 'head' ), new THREE.Quaternion().setFromAxisAngle( X, rig.lean * 0.4 ) );
		// 3. legs: feet on the pegs, knees forward and tucked in against the tank
		for ( const s of [ - 1, 1 ] ) {

			const side = s < 0 ? 'l' : 'r';
			const x = s * rig.peg.x; // facing -z, the character's left side is -x
			ik( `thigh_${side}`, `calf_${side}`, `foot_${side}`, new THREE.Vector3( x, rig.peg.y, rig.peg.z ), new THREE.Vector3( s * 0.25, 0.2, - 1 ) );
			// foot flat on the peg, toes forward
			const f = B( `foot_${side}` ), ball = B( `ball_${side}` );
			aim( f, ball, W( f ).add( new THREE.Vector3( 0, - 0.04, - 0.16 ) ) );

		}
		// 4. arms: hands on the grips, elbows out and slightly down
		for ( const s of [ - 1, 1 ] ) {

			const side = s < 0 ? 'l' : 'r';
			const x = s * rig.grip.x;
			ik( `upperarm_${side}`, `lowerarm_${side}`, `hand_${side}`, new THREE.Vector3( x, rig.grip.y, rig.grip.z ), new THREE.Vector3( s, - 0.6, 0.3 ) );
			// wrist in line with the forearm, palm down over the grip
			const hnd = B( `hand_${side}` ), mid = B( `middle_01_${side}` );
			aim( hnd, mid, W( hnd ).add( new THREE.Vector3( s * 0.02, - 0.05, - 0.1 ) ) );
			// close the hand round the grip: each finger joint curls down (about the bar's axis), the thumb wraps under
			for ( const f of [ 'index', 'middle', 'ring', 'pinky' ] ) for ( let k = 1; k <= 3; k ++ ) {

				const b = body.getObjectByName( `${f}_0${k}_${side}` );
				if ( b ) turn( b, new THREE.Quaternion().setFromAxisAngle( X, - ( k === 1 ? 0.9 : 0.75 ) ) );

			}
			for ( let k = 1; k <= 3; k ++ ) {

				const b = body.getObjectByName( `thumb_0${k}_${side}` );
				if ( b ) turn( b, new THREE.Quaternion().setFromAxisAngle( new THREE.Vector3( 0, 0, 1 ), s * 0.35 ) );

			}

		}
		g.updateMatrixWorld( true );
		body.traverse( ( o: any ) => { if ( o.isMesh ) { o.castShadow = true; o.frustumCulled = false; } } );
		return g;

	}

	private fadeTo( name: string, dur = 0.25 ) {

		if ( name === this.current || ! this.actions[ name ] ) return;
		const next = this.actions[ name ];
		const prev = this.actions[ this.current ];
		next.reset().setEffectiveWeight( 1 ).play();
		if ( name === 'Jump' ) next.time = next.getClip().duration * 0.28;
		if ( prev ) next.crossFadeFrom( prev, dur, true );
		this.current = name;

	}

	/** Join the physics world (after it exists): a capsule that collides with the whole city. */
	attachPhysics( phys: Physics, world: SolidWorld ) {

		const R = phys.R;
		this.phys = phys; this.solidWorld = world;
		this.body = phys.world.createCollider( R.ColliderDesc.capsule( 0.55, 0.32 ).setTranslation( 0, - 9999, 0 ) );
		this.body.setEnabled( false );
		const k = phys.world.createCharacterController( 0.03 );
		k.setUp( { x: 0, y: 1, z: 0 } );
		k.setMaxSlopeClimbAngle( 50 * Math.PI / 180 );
		k.setMinSlopeSlideAngle( 40 * Math.PI / 180 );
		k.enableAutostep( 0.5, 0.25, true ); // kerbs, steps
		k.enableSnapToGround( 0.45 );
		k.setApplyImpulsesToDynamicBodies( false );
		this.kcc = k;

	}

	/** Is this spot on the home roof (detailed collision) rather than out in the city? */
	onHome( p: THREE.Vector3 ) { return this.homeBox.containsPoint( p ); }

	/** Put the character at a spot (stepping out of the car anywhere): picks home or city collision. */
	placeAt( p: THREE.Vector3 ) {

		this.root.position.copy( p );
		this.velocity.set( 0, 0, 0 );
		this.setCity( ! this.onHome( p ) );
		this.lastSafe.copy( p );

	}

	/** Can the capsule stand at `p` without overlapping anything (except `ignore`)? */
	fits( p: THREE.Vector3, ignore?: RAPIER.Collider ) {

		if ( ! this.phys ) return true;
		const R = this.phys.R;
		const hit = this.phys.world.intersectionWithShape( { x: p.x, y: p.y + 0.89, z: p.z }, { x: 0, y: 0, z: 0, w: 1 }, new R.Capsule( 0.55, 0.32 ), undefined, undefined, this.body ?? undefined, undefined, ( c ) => c !== ignore );
		return ! hit;

	}

	/** Height of the surface below `p` within `far` metres (null: none). */
	groundBelow( p: THREE.Vector3, far = 6, ignore?: RAPIER.Collider ) {

		if ( ! this.phys ) return null;
		const R = this.phys.R;
		const hit = this.phys.world.castRay( new R.Ray( { x: p.x, y: p.y + 1, z: p.z }, { x: 0, y: - 1, z: 0 } ), far + 1, true, undefined, undefined, this.body ?? undefined, undefined, ( c ) => c !== ignore );
		return hit ? p.y + 1 - hit.timeOfImpact : null;

	}

	setCity( on: boolean ) {

		this.city = on && !! this.kcc;
		if ( this.body ) {

			this.body.setEnabled( this.city );
			const p = this.root.position;
			this.body.setTranslation( this.city ? { x: p.x, y: p.y + 0.89, z: p.z } : { x: 0, y: - 9999, z: 0 } );

		}

	}

	/** In the car: the capsule leaves the world so it can't block anything. */
	hideBody() { this.body?.setEnabled( false ); this.body?.setTranslation( { x: 0, y: - 9999, z: 0 } ); }

	/** One simulation step. `camYaw` defines what "forward" means for WASD. */
	update( dt: number, camYaw: number, frozen = false ) {

		if ( ! this.mixer ) return;
		const k = input.keys;
		let fx = ( k.has( 'KeyD' ) || k.has( 'ArrowRight' ) ? 1 : 0 ) - ( k.has( 'KeyA' ) || k.has( 'ArrowLeft' ) ? 1 : 0 ) + input.moveX;
		let fz = ( k.has( 'KeyW' ) || k.has( 'ArrowUp' ) ? 1 : 0 ) - ( k.has( 'KeyS' ) || k.has( 'ArrowDown' ) ? 1 : 0 ) + input.moveY;
		if ( frozen ) { fx = 0; fz = 0; }
		const len = Math.min( 1, Math.hypot( fx, fz ) );
		// a single cut-off made running flicker every frame once stamina ran out (drain one frame, refill the next)
		if ( this.stamina <= 0.02 ) this.winded = true;
		else if ( this.winded && this.stamina >= 0.35 ) this.winded = false;
		const wantsRun = ( k.has( 'ShiftLeft' ) || k.has( 'ShiftRight' ) || input.touchRun ) && ! this.winded;
		const running = wantsRun && len > 0.1;
		const target = len > 0.1 ? ( running ? 4.3 : 1.6 ) * len : 0;
		this.speed = THREE.MathUtils.damp( this.speed, target, 8, dt );

		// stamina
		this.stamina = THREE.MathUtils.clamp( this.stamina + ( running ? - 0.16 : 0.12 ) * dt, 0, 1 );

		// camera-relative direction
		const fwd = new THREE.Vector3( - Math.sin( camYaw ), 0, - Math.cos( camYaw ) );
		const right = new THREE.Vector3( - fwd.z, 0, fwd.x );
		const move = new THREE.Vector3().addScaledVector( fwd, fz ).addScaledVector( right, fx );
		if ( move.lengthSq() > 1e-4 ) {

			move.normalize();
			const yaw = Math.atan2( - move.x, - move.z );
			let d = yaw - this.facing;
			d = Math.atan2( Math.sin( d ), Math.cos( d ) );
			this.facing += d * Math.min( 1, dt * 10 );
			this.root.rotation.y = this.facing;

		}

		// jump
		if ( input.jumpPressed && this.onGround && ! frozen ) { this.velocity.y = 6.2; this.onGround = false; }
		input.jumpPressed = false;

		if ( frozen && dt === 0 ) return;
		this.velocity.y = Math.max( - 55, this.velocity.y - 22 * dt );
		const horiz = move.multiplyScalar( this.speed );
		const prev = this.root.position.clone();
		if ( this.city && this.kcc && this.body ) {

			// city: Rapier character controller (slides along walls, steps up kerbs, stands on any roof)
			const want = { x: horiz.x * dt, y: this.velocity.y * dt, z: horiz.z * dt };
			this.kcc.computeColliderMovement( this.body, want );
			const m = this.kcc.computedMovement();
			this.root.position.x += m.x; this.root.position.y += m.y; this.root.position.z += m.z;
			this.body.setTranslation( { x: this.root.position.x, y: this.root.position.y + 0.89, z: this.root.position.z } );
			this.onGround = this.kcc.computedGrounded();
			if ( this.onGround && this.velocity.y < 0 ) this.velocity.y = 0;
			if ( m.y > want.y + 1e-4 && this.velocity.y > 0 && ! this.onGround ) this.velocity.y = 0; // head bump
			if ( this.onGround ) this.lastSafe.copy( this.root.position );
			// walked back onto the home roof
			if ( this.onHome( this.root.position ) && this.onGround ) this.setCity( false );

		} else {

			this.root.position.addScaledVector( horiz, dt );
			this.root.position.y += this.velocity.y * dt;
			this.collide( dt );
			if ( this.onGround && this.phys && ! this.onHome( this.root.position ) ) this.setCity( true );

		}

		// fell out of the world somehow → back to the last safe spot (or the home roof)
		if ( this.root.position.y < STREET_Y - 30 || ( ! this.city && this.root.position.y < - 25 && this.root.position.y > STREET_Y + 5 && ! this.phys ) ) {

			if ( this.city && this.lastSafe.y > STREET_Y - 5 ) this.root.position.copy( this.lastSafe ); else { this.root.position.copy( SPAWN ); this.setCity( false ); }
			this.velocity.set( 0, 0, 0 );

		}

		// animation state
		const moved = prev.distanceTo( this.root.position );
		if ( ! this.onGround && this.velocity.y > - 1 && this.actions.Jump ) this.fadeTo( 'Jump', 0.12 );
		else if ( ( this.gaitRun = this.speed > ( this.gaitRun ? 2.6 : 3.0 ) ) ) this.fadeTo( 'Run', 0.22 );
		else if ( this.speed > 0.3 ) this.fadeTo( 'Walk', 0.25 );
		else this.fadeTo( 'Idle', 0.35 );
		if ( this.actions.Walk ) this.actions.Walk.timeScale = THREE.MathUtils.clamp( this.speed / 1.6, 0.6, 1.3 ) * 1.05;
		this.mixer.update( frozen ? 0 : dt );
		if ( this.model ) {

			let lift = 0, wsum = 0;
			for ( const n in this.footLift ) { const w = this.actions[ n ]?.getEffectiveWeight() ?? 0; lift += w * this.footLift[ n ]; wsum += w; }
			this.model.position.y = wsum > 0 ? lift / wsum : ( this.footLift.Idle ?? 0 );

		}

		// footsteps
		if ( this.onGround && this.speed > 0.3 ) {

			this.stepDist += moved;
			const stride = this.gaitRun ? 1.45 : 0.82;
			if ( this.stepDist > stride ) { this.stepDist = 0; this.onStep( this.surfaceAt( this.root.position ), this.gaitRun ); }

		}

	}

	private tmpSeg = new THREE.Line3();
	private tmpBox = new THREE.Box3();
	private triPoint = new THREE.Vector3();
	private capPoint = new THREE.Vector3();

	/** Capsule vs BVH resolution (adapted from three-mesh-bvh's character controller example). */
	private collide( dt: number ) {

		const r = this.capsule.radius;
		const seg = this.tmpSeg.copy( this.capsule.segment );
		seg.start.add( this.root.position ); seg.end.add( this.root.position );
		const box = this.tmpBox.makeEmpty();
		box.expandByPoint( seg.start ); box.expandByPoint( seg.end );
		box.min.addScalar( - r ); box.max.addScalar( r );
		this.bvh.shapecast( {
			intersectsBounds: ( b: THREE.Box3 ) => b.intersectsBox( box ),
			intersectsTriangle: ( tri: any ) => {

				const dist = tri.closestPointToSegment( seg, this.triPoint, this.capPoint );
				if ( dist < r ) {

					const depth = r - dist;
					const dir = this.capPoint.sub( this.triPoint ).normalize();
					seg.start.addScaledVector( dir, depth );
					seg.end.addScaledVector( dir, depth );

				}

			}
		} );
		const newPos = seg.start.clone().sub( this.capsule.segment.start );
		const delta = newPos.clone().sub( this.root.position );
		this.onGround = delta.y > Math.abs( dt * this.velocity.y * 0.25 );
		const offset = Math.max( 0, delta.length() - 1e-5 );
		delta.normalize().multiplyScalar( offset );
		this.root.position.add( delta );
		if ( this.onGround ) this.velocity.y = 0;
		else { delta.normalize(); this.velocity.addScaledVector( delta, - delta.dot( this.velocity ) ); }

	}

	/** Raycast against the collision world (used by the camera to avoid clipping into walls). */
	raycast( origin: THREE.Vector3, dir: THREE.Vector3, far: number ) {

		if ( this.city && this.solidWorld ) return this.solidWorld.raycast( origin, dir, far );
		const ray = new THREE.Ray( origin, dir );
		const hit = this.bvh.raycastFirst( ray, THREE.DoubleSide );
		return hit && hit.distance < far ? hit.distance : far;

	}

	/** World position of the eyes (for first-person) */
	eyePosition( out = new THREE.Vector3() ) {

		if ( this.headBone ) { this.headBone.getWorldPosition( out ); out.y += 0.08; return out; }
		return out.copy( this.root.position ).add( new THREE.Vector3( 0, 1.68, 0 ) );

	}

	toggleFlashlight() {

		this.flashOn = ! this.flashOn;
		this.flashlight.intensity = this.flashOn ? 260 : 0;
		this.flashLed.visible = true;

	}

	/** Place flashlight on the right shoulder, aimed where the camera looks. */
	updateFlashlight( camera: THREE.Camera ) {

		const p = new THREE.Vector3();
		if ( this.shoulderBone ) this.shoulderBone.getWorldPosition( p );
		else p.copy( this.root.position ).add( new THREE.Vector3( 0.2, 1.45, 0 ) );
		const fwd = new THREE.Vector3( 0, 0, - 1 ).applyQuaternion( camera.quaternion );
		const right = new THREE.Vector3( - Math.cos( this.facing ), 0, Math.sin( this.facing ) ).multiplyScalar( - 1 );
		p.addScaledVector( right, 0.08 ).add( new THREE.Vector3( 0, 0.06, 0 ) ).addScaledVector( new THREE.Vector3( - Math.sin( this.facing ), 0, - Math.cos( this.facing ) ), 0.12 );
		this.flashLed.position.copy( p );
		( this.flashLed.material as any ).emissiveNode && ( this.flashLed.scale.setScalar( this.flashOn ? 1.6 : 0.8 ) );
		this.flashlight.position.copy( p );
		this.flashlight.target.position.copy( p ).addScaledVector( fwd, 10 );
		this.flashlight.target.updateMatrixWorld();

	}

}

/** Procedural flashlight cookie: hot centre, soft rings, a little lens dirt. */
function cookieTexture() {

	const c = document.createElement( 'canvas' );
	c.width = c.height = 256;
	const x = c.getContext( '2d' )!;
	const g = x.createRadialGradient( 128, 128, 0, 128, 128, 128 );
	g.addColorStop( 0, '#ffffff' ); g.addColorStop( 0.25, '#f2f2f2' ); g.addColorStop( 0.33, '#9a9a9a' );
	g.addColorStop( 0.4, '#d8d8d8' ); g.addColorStop( 0.7, '#555' ); g.addColorStop( 1, '#000' );
	x.fillStyle = g; x.fillRect( 0, 0, 256, 256 );
	for ( let i = 0; i < 60; i ++ ) { x.fillStyle = `rgba(0,0,0,${Math.random() * 0.15})`; x.beginPath(); x.arc( Math.random() * 256, Math.random() * 256, Math.random() * 10, 0, 7 ); x.fill(); }
	const t = new THREE.CanvasTexture( c );
	t.colorSpace = THREE.SRGBColorSpace;
	return t;

}

export { UP };
