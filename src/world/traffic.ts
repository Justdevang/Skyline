/**
 * Things that move: quadcopter drones (spinning props, blinking nav lights), hovercars on
 * spline lanes between towers, a big orange-glowing transport hovering on the right of frame,
 * and a maglev pod running along the rail. Everything is instanced → a handful of draw calls.
 */
import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { color, instanceIndex, time, sin, hash, step, fract, float, uniform } from 'three/tsl';
import { darkMaterial, steelMaterial, emissiveMaterial } from '../materials/common';

export interface MovingAudioSource { object: THREE.Object3D; kind: 'drone' | 'car' }

export class Traffic {

	group = new THREE.Group();
	audioSources: MovingAudioSource[] = [];
	private drones: { base: THREE.Vector3; phase: number; r: number; obj: THREE.Object3D }[] = [];
	private droneBody!: THREE.InstancedMesh;
	private droneRotor!: THREE.InstancedMesh;
	private droneLights!: THREE.InstancedMesh;
	private cars: { curve: THREE.CatmullRomCurve3; t: number; speed: number; obj: THREE.Object3D }[] = [];
	private carBody!: THREE.InstancedMesh;
	private carLights!: THREE.InstancedMesh;
	private pod!: THREE.Mesh;
	private podT = 0;
	craft!: THREE.Group;
	craftLight!: THREE.PointLight;
	private tmp = new THREE.Object3D();

	constructor( private railCurve: THREE.CatmullRomCurve3 ) {

		this.buildDrones();
		// (street-grid traffic now lives in world/streets.ts → CityTraffic)
		this.buildCraft();
		this.buildPod();

	}

	private buildDrones() {

		// body: central pod + 4 arms (merged)
		const parts: THREE.BufferGeometry[] = [ new THREE.BoxGeometry( 0.55, 0.16, 0.55 ), new THREE.CylinderGeometry( 0.12, 0.12, 0.12, 12 ).translate( 0, - 0.12, 0.18 ) ];
		for ( let i = 0; i < 4; i ++ ) {

			const a = Math.PI / 4 + i * Math.PI / 2;
			const arm = new THREE.BoxGeometry( 0.7, 0.05, 0.07 ).translate( 0.35, 0, 0 ).rotateY( a );
			parts.push( arm );
			parts.push( new THREE.CylinderGeometry( 0.06, 0.06, 0.1, 10 ).translate( Math.cos( a ) * 0.7, 0.05, - Math.sin( a ) * 0.7 ) );

		}

		const body = mergeGeometries( parts.map( ( p ) => p.index ? p.toNonIndexed() : p ) );
		const homes = [
			[ - 26, 16, - 45 ], [ - 40, 10, - 70 ], [ 22, 14, - 60 ], [ - 12, 22, - 95 ], [ 40, 26, - 110 ], [ - 70, 30, - 130 ]
		];
		const n = homes.length;
		this.droneBody = new THREE.InstancedMesh( body, steelMaterial( new THREE.Color( 0.08, 0.085, 0.09 ), { rust: 0.05, rough: 0.35 } ), n );
		this.droneRotor = new THREE.InstancedMesh( new THREE.CylinderGeometry( 0.26, 0.26, 0.01, 18 ), darkMaterial( 0x111111, 0.4, 0.2 ), n * 4 );
		// nav lights: red/green, blinking per instance (TSL, no CPU work)
		const lightMat = new THREE.MeshBasicNodeMaterial();
		const blink = step( 0.82, fract( time.mul( 1.4 ).add( hash( instanceIndex ) ) ) );
		lightMat.colorNode = instanceIndex.mod( 2 ).equal( 0 ).select( color( 1, 0.08, 0.05 ), color( 0.1, 1, 0.3 ) ).mul( float( 2 ).add( blink.mul( 40 ) ) );
		this.droneLights = new THREE.InstancedMesh( new THREE.SphereGeometry( 0.05, 8, 6 ), lightMat, n * 2 );
		for ( let i = 0; i < n; i ++ ) {

			const obj = new THREE.Object3D();
			this.drones.push( { base: new THREE.Vector3( ...homes[ i ] as [ number, number, number ] ), phase: i * 1.7, r: 2 + ( i % 3 ) * 2.5, obj } );
			this.group.add( obj );
			this.audioSources.push( { object: obj, kind: 'drone' } );

		}

		for ( const m of [ this.droneBody, this.droneRotor, this.droneLights ] ) { m.frustumCulled = false; m.castShadow = m !== this.droneLights; this.group.add( m ); }

	}

	private buildCars() {

		// sleek hovercar: tapered body + canopy + fins (merged)
		const shape = new THREE.Shape();
		shape.moveTo( - 0.95, - 2.3 ); shape.lineTo( 0.95, - 2.3 ); shape.lineTo( 1.05, 1.2 ); shape.lineTo( 0.6, 2.4 ); shape.lineTo( - 0.6, 2.4 ); shape.lineTo( - 1.05, 1.2 ); shape.closePath();
		const hull = new THREE.ExtrudeGeometry( shape, { depth: 0.7, bevelEnabled: true, bevelSize: 0.15, bevelThickness: 0.15, bevelSegments: 2 } ).rotateX( Math.PI / 2 ).translate( 0, 0.35, 0 );
		const canopy = new THREE.SphereGeometry( 0.75, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2 ).scale( 1, 0.55, 1.6 ).translate( 0, 0.35, - 0.2 );
		const geo = mergeGeometries( [ hull.index ? hull.toNonIndexed() : hull, canopy.toNonIndexed() ].map( ( g ) => { g.deleteAttribute( 'uv' ); return g; } ) );
		const C = ( pts: number[][] ) => new THREE.CatmullRomCurve3( pts.map( ( p ) => new THREE.Vector3( p[ 0 ], p[ 1 ], p[ 2 ] ) ), true, 'centripetal' );
		const lanes = [
			C( [ [ - 120, 18, - 60 ], [ - 20, 20, - 80 ], [ 90, 24, - 70 ], [ 120, 26, - 160 ], [ 0, 22, - 190 ], [ - 110, 20, - 150 ] ] ),
			C( [ [ - 200, 40, - 220 ], [ - 40, 44, - 260 ], [ 140, 46, - 200 ], [ 60, 40, - 120 ], [ - 100, 42, - 110 ] ] ),
			C( [ [ 30, 8, - 40 ], [ 70, 12, - 90 ], [ 30, 14, - 170 ], [ - 50, 10, - 120 ], [ - 30, 8, - 60 ] ] ),
			C( [ [ - 300, 60, - 400 ], [ 0, 70, - 450 ], [ 260, 66, - 380 ], [ 0, 62, - 330 ] ] ),
			C( [ [ - 60, - 10, - 30 ], [ - 20, - 6, - 140 ], [ - 90, - 8, - 240 ], [ - 150, - 10, - 100 ] ] )
		];
		const n = lanes.length;
		this.carBody = new THREE.InstancedMesh( geo, steelMaterial( new THREE.Color( 0.55, 0.56, 0.58 ), { rust: 0.0, rough: 0.22, metal: 0.9 } ), n );
		this.carLights = new THREE.InstancedMesh( new THREE.BoxGeometry( 1.6, 0.08, 0.06 ), emissiveMaterial( 0xff3a2a, 25, 0.4 ), n * 2 );
		lanes.forEach( ( curve, i ) => {

			const obj = new THREE.Object3D();
			this.cars.push( { curve, t: i / n, speed: 0.012 + ( i % 3 ) * 0.004, obj } );
			this.group.add( obj );
			this.audioSources.push( { object: obj, kind: 'car' } );

		} );
		for ( const m of [ this.carBody, this.carLights ] ) { m.frustumCulled = false; m.castShadow = m === this.carBody; this.group.add( m ); }

	}

	/** Big transport hovering right of frame with an orange glowing engine panel. */
	private buildCraft() {

		const g = new THREE.Group();
		const hullMat = steelMaterial( new THREE.Color( 0.16, 0.17, 0.18 ), { rust: 0.2, rough: 0.35 } );
		const hull = new THREE.Mesh( new THREE.BoxGeometry( 9, 2.6, 4.2 ), hullMat );
		const nose = new THREE.Mesh( new THREE.CylinderGeometry( 2.1, 2.1, 4.2, 24, 1, false, 0, Math.PI ).rotateX( Math.PI / 2 ).rotateZ( - Math.PI / 2 ), hullMat );
		nose.position.x = - 4.5; nose.scale.set( 0.6, 1.2, 1 );
		const glow = new THREE.Mesh( new THREE.BoxGeometry( 3.2, 1.4, 0.2 ), emissiveMaterial( 0xff7a1a, 14 ) );
		glow.position.set( 2.6, 0, 2.15 );
		const glow2 = glow.clone(); glow2.position.z = - 2.15;
		const thr = new THREE.Mesh( new THREE.CylinderGeometry( 0.7, 0.9, 0.4, 20 ), emissiveMaterial( 0xff9a40, 10 ) );
		thr.position.set( 3, - 1.4, 0 );
		g.add( hull, nose, glow, glow2, thr );
		g.traverse( ( o: any ) => { if ( o.isMesh ) { o.castShadow = true; o.receiveShadow = true; } } );
		g.position.set( 22, 14, - 40 );
		g.rotation.y = 0.5;
		this.craftLight = new THREE.PointLight( 0xff8a30, 400, 40, 2 );
		this.craftLight.position.set( 2.6, - 1, 4 );
		g.add( this.craftLight );
		this.group.add( g );
		this.craft = g;

	}

	private buildPod() {

		const pod = new THREE.Mesh( new THREE.CapsuleGeometry( 1.3, 14, 6, 16 ).rotateX( Math.PI / 2 ), steelMaterial( new THREE.Color( 0.7, 0.72, 0.74 ), { rust: 0, rough: 0.25, metal: 0.85 } ) );
		const band = new THREE.Mesh( new THREE.CylinderGeometry( 1.33, 1.33, 14, 20, 1, true ).rotateX( Math.PI / 2 ), emissiveMaterial( 0x50e6ff, 3 ) );
		band.scale.set( 1, 0.25, 1 );
		pod.add( band );
		pod.castShadow = true;
		this.pod = pod;
		this.group.add( pod );

	}

	update( dt: number, t: number ) {

		const o = this.tmp;
		// drones: lazy figure-eights with banking
		this.drones.forEach( ( d, i ) => {

			const a = t * 0.35 + d.phase;
			const p = d.base.clone().add( new THREE.Vector3( Math.sin( a ) * d.r, Math.sin( a * 2.3 ) * 0.6, Math.sin( a * 2 ) * d.r * 0.5 ) );
			d.obj.position.copy( p );
			o.position.copy( p );
			o.rotation.set( Math.cos( a * 2 ) * 0.12, a * 0.3, Math.cos( a ) * 0.15 );
			o.updateMatrix();
			this.droneBody.setMatrixAt( i, o.matrix );
			for ( let k = 0; k < 4; k ++ ) {

				const ang = Math.PI / 4 + k * Math.PI / 2;
				const r = new THREE.Object3D();
				r.position.set( Math.cos( ang ) * 0.7, 0.11, - Math.sin( ang ) * 0.7 );
				r.rotation.y = t * 60 * ( k % 2 ? 1 : - 1 );
				r.updateMatrix();
				this.droneRotor.setMatrixAt( i * 4 + k, o.matrix.clone().multiply( r.matrix ) );

			}

			for ( let k = 0; k < 2; k ++ ) {

				const l = new THREE.Matrix4().makeTranslation( k ? 0.3 : - 0.3, - 0.08, 0.3 );
				this.droneLights.setMatrixAt( i * 2 + k, o.matrix.clone().multiply( l ) );

			}

		} );
		this.droneBody.instanceMatrix.needsUpdate = true;
		this.droneRotor.instanceMatrix.needsUpdate = true;
		this.droneLights.instanceMatrix.needsUpdate = true;

		// hovercars along their lanes (legacy; unused when buildCars() is not called)
		if ( this.carBody ) this.cars.forEach( ( c, i ) => {

			c.t = ( c.t + dt * c.speed ) % 1;
			const p = c.curve.getPointAt( c.t );
			const tan = c.curve.getTangentAt( c.t );
			c.obj.position.copy( p );
			o.position.copy( p );
			o.lookAt( p.clone().add( tan ) );
			o.rotateZ( - tan.x * 0.15 );
			o.updateMatrix();
			this.carBody.setMatrixAt( i, o.matrix );
			for ( let k = 0; k < 2; k ++ ) {

				const l = new THREE.Matrix4().makeTranslation( k ? 0.55 : - 0.55, 0.45, - 2.5 );
				this.carLights.setMatrixAt( i * 2 + k, o.matrix.clone().multiply( l ) );

			}

		} );
		if ( this.carBody ) { this.carBody.instanceMatrix.needsUpdate = true; this.carLights.instanceMatrix.needsUpdate = true; }

		// craft bobbing
		this.craft.position.y = 14 + Math.sin( t * 0.6 ) * 0.35;
		this.craft.rotation.z = Math.sin( t * 0.4 ) * 0.03;
		this.craftLight.intensity = 380 + Math.sin( t * 9 ) * 25;

		// maglev pod
		this.podT = ( this.podT + dt * 0.03 ) % 1;
		const pp = this.railCurve.getPointAt( this.podT );
		this.pod.position.copy( pp ).add( new THREE.Vector3( 0, 1.7, 0 ) );
		this.pod.lookAt( this.railCurve.getPointAt( ( this.podT + 0.01 ) % 1 ).add( new THREE.Vector3( 0, 1.7, 0 ) ) );

	}

}

export { sin, uniform };
