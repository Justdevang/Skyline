/**
 * Steam plumes from rooftop vents: camera-facing soft particles (instanced quads),
 * curl-ish noise drift, depth-faded against the scene, and lit by the low sun so they glow
 * gold when backlit and stay cool grey when front-lit.
 */
import * as THREE from 'three/webgpu';
import {
	float, vec3, vec4, uv, attribute, positionWorld, positionView, cameraPosition, cameraNear, cameraFar, uniform, pow, max, mix, smoothstep, length,
	mx_noise_float, viewportDepthTexture, perspectiveDepthToViewZ, screenUV, color
} from 'three/tsl';
import { sunDirection, steamVents } from './layout';

interface Particle { vent: number; age: number; life: number; pos: THREE.Vector3; vel: THREE.Vector3; size: number; seed: number }

export class Steam {

	mesh: THREE.InstancedMesh;
	private parts: Particle[] = [];
	private fade: THREE.InstancedBufferAttribute;
	private seedAttr: THREE.InstancedBufferAttribute;
	private dummy = new THREE.Object3D();

	constructor( perVent: number, softDepth = true ) {

		const vents = steamVents.slice( 0, 12 );
		const n = Math.max( 1, vents.length * perVent );
		const geo = new THREE.PlaneGeometry( 1, 1 );
		this.fade = new THREE.InstancedBufferAttribute( new Float32Array( n ), 1 );
		this.seedAttr = new THREE.InstancedBufferAttribute( new Float32Array( n ), 1 );
		geo.setAttribute( 'aFade', this.fade );
		geo.setAttribute( 'aSeed', this.seedAttr );

		const mat = new THREE.MeshBasicNodeMaterial( { transparent: true, depthWrite: false } );
		const fadeA = attribute( 'aFade', 'float' );
		const seedA = attribute( 'aSeed', 'float' );
		const d = length( uv().sub( 0.5 ) ).mul( 2 );
		const puff = mx_noise_float( vec3( uv().mul( 3.2 ), seedA.mul( 17 ) ) ).mul( 0.5 ).add( 0.5 );
		let alpha: any = smoothstep( 1.0, 0.15, d ).mul( mix( 0.35, 1.0, puff ) ).mul( fadeA );
		if ( softDepth ) {

			const sceneZ = perspectiveDepthToViewZ( viewportDepthTexture( screenUV ).x, cameraNear, cameraFar );
			alpha = alpha.mul( smoothstep( 0.0, 1.8, positionView.z.sub( sceneZ ) ) );

		}

		const V = positionWorld.sub( cameraPosition ).normalize();
		const back = pow( max( V.dot( uniform( sunDirection ) ), 0 ), 5 );
		const lit = mix( color( 0.55, 0.55, 0.57 ), color( 3.2, 2.1, 1.1 ), back );
		mat.colorNode = vec4( lit, alpha.mul( 0.5 ) );
		mat.fog = true;

		this.mesh = new THREE.InstancedMesh( geo, mat, n );
		this.mesh.frustumCulled = false;
		this.mesh.renderOrder = 5;

		for ( let i = 0; i < n; i ++ ) {

			const p: Particle = { vent: i % Math.max( 1, vents.length ), age: 0, life: 1, pos: new THREE.Vector3(), vel: new THREE.Vector3(), size: 1, seed: Math.random() };
			this.respawn( p, vents, true );
			this.parts.push( p );
			this.seedAttr.setX( i, p.seed );

		}

		this.vents = vents;

	}

	private vents: THREE.Vector3[];

	private respawn( p: Particle, vents: THREE.Vector3[], initial = false ) {

		const v = vents[ p.vent ] ?? new THREE.Vector3( 0, - 999, 0 );
		const big = v.y > 5 || Math.abs( v.z ) > 30; // city vents are huge exhausts
		const s = big ? 6 : 1;
		p.life = ( big ? 7 : 4 ) * ( 0.7 + Math.random() * 0.6 );
		p.age = initial ? Math.random() * p.life : 0;
		p.pos.copy( v ).add( new THREE.Vector3( ( Math.random() - 0.5 ) * 0.3 * s, 0, ( Math.random() - 0.5 ) * 0.3 * s ) );
		p.vel.set( ( Math.random() - 0.5 ) * 0.3 * s, ( 1.1 + Math.random() * 0.6 ) * s, ( Math.random() - 0.5 ) * 0.3 * s );
		p.size = s * ( 0.6 + Math.random() * 0.4 );
		if ( initial ) p.pos.addScaledVector( p.vel, p.age * 0.7 );

	}

	update( dt: number, camera: THREE.Camera, t: number ) {

		const wind = new THREE.Vector3( 0.9, 0, 0.35 );
		this.parts.forEach( ( p, i ) => {

			p.age += dt;
			if ( p.age > p.life ) this.respawn( p, this.vents );
			const k = p.age / p.life;
			// curl-ish drift: rotate velocity with slow noise, damp vertical speed, add wind
			const swirl = Math.sin( t * 0.8 + p.seed * 20 + p.pos.y * 0.3 ) * 0.6;
			p.vel.x += ( wind.x + swirl ) * dt * 0.35;
			p.vel.z += ( wind.z + Math.cos( t * 0.6 + p.seed * 9 ) * 0.5 ) * dt * 0.35;
			p.vel.y *= 1 - dt * 0.35;
			p.pos.addScaledVector( p.vel, dt );
			const scale = p.size * ( 0.6 + k * 2.6 );
			this.dummy.position.copy( p.pos );
			this.dummy.quaternion.copy( camera.quaternion );
			this.dummy.rotateZ( p.seed * 6.28 + k * 0.6 );
			this.dummy.scale.setScalar( scale );
			this.dummy.updateMatrix();
			this.mesh.setMatrixAt( i, this.dummy.matrix );
			this.fade.setX( i, Math.sin( Math.PI * Math.min( 1, k * 1.2 ) ) * ( 1 - k * 0.5 ) );

		} );
		this.mesh.instanceMatrix.needsUpdate = true;
		this.fade.needsUpdate = true;

	}

}

export { float };
