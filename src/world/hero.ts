/**
 * Hand-built hero area: the rooftop the player starts on and the long steel walkway that runs
 * off to the right over the void, plus railings, pipes, vents, crates and the building it sits on.
 * Every walkable / blocking piece also registers an oriented collider box (merged into a BVH).
 */
import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { deckMaterial, grateMaterial, edgePaintMaterial } from '../materials/deck';
import { steelMaterial, concreteMaterial, darkMaterial, emissiveMaterial } from '../materials/common';
import { towerMaterial } from '../materials/tower';
import { addCollider, steamVents, STREET_Y, solids } from './layout';

const V = ( x: number, y: number, z: number ) => new THREE.Vector3( x, y, z );

export class HeroArea {

	group = new THREE.Group();
	deckMat = deckMaterial();
	grateMat = grateMaterial();
	paintMat = edgePaintMaterial();
	steel = steelMaterial( new THREE.Color( 0.16, 0.17, 0.18 ), { rust: 0.5 } );
	rusty = steelMaterial( new THREE.Color( 0.22, 0.2, 0.18 ), { rust: 0.75, rough: 0.6 } );
	concrete = concreteMaterial( new THREE.Color( 0.38, 0.36, 0.33 ) );
	/** World-space surfaces tagged for footstep audio (grate vs metal) */
	grateZones: { center: THREE.Vector3, half: THREE.Vector2, rotY: number }[] = [];

	constructor() {

		this.buildRoof();
		this.buildWalkway();
		this.buildProps();

	}

	private add( geo: THREE.BufferGeometry, mat: THREE.Material, pos: THREE.Vector3, rotY = 0, shadow = true ) {

		const m = new THREE.Mesh( geo, mat );
		m.position.copy( pos ); m.rotation.y = rotY;
		m.castShadow = shadow; m.receiveShadow = true;
		this.group.add( m );
		return m;

	}

	/** The rooftop: x [-3, 16], z [-2.5, 22] on top of a tall building. */
	private buildRoof() {

		const x0 = - 3, x1 = 16, z0 = - 2.5, z1 = 22;
		const cx = ( x0 + x1 ) / 2, cz = ( z0 + z1 ) / 2, w = x1 - x0, d = z1 - z0;

		// building below
		const bld = new THREE.Mesh( new THREE.BoxGeometry( w, 1, d ).translate( 0, 0.5, 0 ), towerMaterial( { seed: 0.47 } ) );
		bld.position.set( cx, STREET_Y, cz ); bld.scale.y = - 0.35 - STREET_Y;
		bld.castShadow = true; bld.receiveShadow = true;
		this.group.add( bld );

		// deck slab with a cut-out where two grate panels sit (front-right of the player)
		const slab = new THREE.Shape();
		slab.moveTo( x0, - z0 ); slab.lineTo( x1, - z0 ); slab.lineTo( x1, - z1 ); slab.lineTo( x0, - z1 ); slab.closePath();
		const hole = new THREE.Path();
		hole.moveTo( 8.0, - 1.0 ); hole.lineTo( 12.4, - 1.0 ); hole.lineTo( 12.4, - 3.4 ); hole.lineTo( 8.0, - 3.4 ); hole.closePath();
		slab.holes.push( hole );
		const slabGeo = new THREE.ExtrudeGeometry( slab, { depth: 0.35, bevelEnabled: false } );
		slabGeo.rotateX( - Math.PI / 2 ); // shape XY → XZ (y up), extruded upward
		slabGeo.translate( 0, - 0.35, 0 );
		this.add( slabGeo, this.deckMat, V( 0, 0, 0 ) );
		addCollider( V( cx, - 0.2, cz ), V( w, 0.4, d ) );
		solids.push( new THREE.Box3( V( x0, STREET_Y, z0 ), V( x1, 0, z1 ) ) ); // flying car lands on the roof

		// grate panels in the hole (walkable)
		this.grate( V( 10.2, - 0.02, 2.2 ), 4.4, 2.4, 0 );

		// worn yellow curb along the drop edges (front z0 and left x0), plus invisible walls
		// the walkway joins the front edge between x = 0.87 and x = 10.08 → leave that open
		this.curb( V( x0, 0, z0 ), V( 0.87, 0, z0 ) );
		this.curb( V( 10.08, 0, z0 ), V( x1, 0, z0 ) );
		this.curb( V( x0, 0, z0 ), V( x0, 0, z1 ) );
		this.rail( V( x0 + 0.15, 0.12, z0 + 0.15 ), V( 0.7, 0.12, z0 + 0.15 ) );
		this.rail( V( 10.3, 0.12, z0 + 0.15 ), V( x1 - 0.15, 0.12, z0 + 0.15 ) );
		this.rail( V( x0 + 0.15, 0.12, z0 + 0.15 ), V( x0 + 0.15, 0.12, z1 - 0.3 ) );
		addCollider( V( ( x0 + 0.87 ) / 2, 0.9, z0 - 0.12 ), V( 0.87 - x0, 1.8, 0.2 ) );
		addCollider( V( ( 10.08 + x1 ) / 2, 0.9, z0 - 0.12 ), V( x1 - 10.08, 1.8, 0.2 ) );
		addCollider( V( x0 - 0.12, 0.9, cz ), V( 0.2, 1.8, d ) );
		addCollider( V( cx, 0.9, z1 + 0.1 ), V( w, 1.8, 0.2 ) );
		addCollider( V( x1 + 0.1, 0.9, cz + 6 ), V( 0.2, 1.8, d - 12 ) );

		// parapet wall on the back/right edges
		this.add( new THREE.BoxGeometry( w, 1.1, 0.35 ), this.concrete, V( cx, 0.55, z1 ) );
		this.add( new THREE.BoxGeometry( 0.35, 1.1, d - 12 ), this.concrete, V( x1, 0.55, cz + 6 ) );

	}

	/** Weathered guard rail: posts every ~1.8 m with a top rail and a knee rail (merged). */
	private rail( a: THREE.Vector3, b: THREE.Vector3, h = 1.05 ) {

		const len = a.distanceTo( b );
		const n = Math.max( 2, Math.round( len / 1.8 ) + 1 );
		const parts: THREE.BufferGeometry[] = [];
		const yaw = - Math.atan2( b.z - a.z, b.x - a.x );
		for ( let i = 0; i < n; i ++ ) {

			const p = a.clone().lerp( b, i / ( n - 1 ) );
			parts.push( new THREE.BoxGeometry( 0.07, h, 0.07 ).translate( p.x, h / 2, p.z ) );

		}

		const mid = a.clone().add( b ).multiplyScalar( 0.5 );
		for ( const [ y, r ] of [ [ h, 0.055 ], [ h * 0.5, 0.035 ] ] ) {

			parts.push( new THREE.CylinderGeometry( r, r, len, 10 ).rotateZ( Math.PI / 2 ).rotateY( yaw ).translate( mid.x, y, mid.z ) );

		}

		const m = new THREE.Mesh( mergeGeometries( parts.map( ( g ) => g.index ? g.toNonIndexed() : g ) ), this.rusty );
		m.castShadow = true; m.receiveShadow = true;
		this.group.add( m );

	}

	private curb( a: THREE.Vector3, b: THREE.Vector3 ) {

		const len = a.distanceTo( b );
		const g = new THREE.BoxGeometry( len, 0.12, 0.22 );
		const m = this.add( g, this.paintMat, a.clone().add( b ).multiplyScalar( 0.5 ).setY( 0.06 ), - Math.atan2( b.z - a.z, b.x - a.x ) );
		return m;

	}

	/** One framed grate panel (frame bars are solid steel; mesh in the middle is alpha-tested). */
	private grate( c: THREE.Vector3, w: number, d: number, rotY: number ) {

		const g = new THREE.Group();
		g.position.copy( c ); g.rotation.y = rotY;
		const mesh = new THREE.Mesh( new THREE.PlaneGeometry( w, d ).rotateX( - Math.PI / 2 ), this.grateMat );
		mesh.castShadow = true; mesh.receiveShadow = true;
		g.add( mesh );
		const bar = ( bx: number, bz: number, bw: number, bd: number ) => {

			const b = new THREE.Mesh( new THREE.BoxGeometry( bw, 0.06, bd ), this.steel );
			b.position.set( bx, - 0.02, bz ); b.castShadow = true; b.receiveShadow = true; g.add( b );

		};

		bar( 0, d / 2, w, 0.08 ); bar( 0, - d / 2, w, 0.08 ); bar( w / 2, 0, 0.08, d ); bar( - w / 2, 0, 0.08, d );
		for ( let i = 1; i < 3; i ++ ) bar( - w / 2 + ( w / 3 ) * i, 0, 0.05, d );
		this.group.add( g );
		this.grateZones.push( { center: c.clone(), half: new THREE.Vector2( w / 2, d / 2 ), rotY } );

	}

	/**
	 * The long walkway heading off to the front-right over the drop:
	 * left lane = solid wet plates, right lane = rows of open grates over a steel truss.
	 */
	private buildWalkway() {

		// starts under the roof slab (hidden) so the joint has no gap; its top sits 8 mm below the roof
		const start = V( 3.7, 0, - 0.22 );
		const inRoof = 5.8; // metres of the walkway that lie under the roof slab
		const dir = V( 0.62, 0, - 0.785 ).normalize();
		const len = 52;
		const width = 7.2;
		const rotY = Math.atan2( - dir.z, dir.x ) - Math.PI / 2; // local -Z along dir... compute frame below
		const right = V( - dir.z, 0, dir.x ); // perpendicular (to the right of travel)
		const yaw = Math.atan2( dir.x, dir.z ); // object rotation so local +Z aligns with dir

		// solid lane (left 3.6 m)
		const solidW = 3.6;
		const solidC = start.clone().addScaledVector( dir, len / 2 ).addScaledVector( right, - width / 2 + solidW / 2 );
		const solid = new THREE.BoxGeometry( solidW, 0.35, len );
		this.add( solid, this.deckMat, solidC.clone().setY( - 0.183 ), yaw );

		// grate lane (right 3.6 m): panels of 2.4 m with cross beams
		const grateW = width - solidW;
		const panelLen = 2.4;
		for ( let i = 0; i < Math.floor( len / panelLen ); i ++ ) {

			const c = start.clone().addScaledVector( dir, panelLen * ( i + 0.5 ) ).addScaledVector( right, width / 2 - grateW / 2 ).setY( - 0.03 );
			this.grate( c, grateW, panelLen, yaw );

		}

		// edge paint on the outer edges
		const l0 = start.clone().addScaledVector( right, - width / 2 ), l1 = l0.clone().addScaledVector( dir, len );
		const r0 = start.clone().addScaledVector( right, width / 2 ).addScaledVector( dir, inRoof ), r1 = start.clone().addScaledVector( right, width / 2 ).addScaledVector( dir, len );
		this.curb( l0, l1 ); this.curb( r0, r1 );
		this.rail( l0.clone().addScaledVector( right, 0.15 ), l1.clone().addScaledVector( right, 0.15 ) );
		this.rail( r0.clone().addScaledVector( right, - 0.15 ), r1.clone().addScaledVector( right, - 0.15 ) );

		// truss under the walkway
		const beams: THREE.BufferGeometry[] = [];
		const mk = ( a: THREE.Vector3, b: THREE.Vector3, s = 0.22 ) => {

			const l = a.distanceTo( b );
			const g = new THREE.BoxGeometry( s, s, l );
			const m = new THREE.Matrix4().lookAt( a, b, V( 0, 1, 0 ) );
			m.setPosition( a.clone().add( b ).multiplyScalar( 0.5 ) );
			g.applyMatrix4( m );
			beams.push( g );

		};

		for ( const side of [ - 1, 1 ] ) {

			const top0 = start.clone().addScaledVector( right, side * width / 2 ).setY( - 0.4 );
			const bot0 = top0.clone().setY( - 2.6 );
			mk( top0, top0.clone().addScaledVector( dir, len ), 0.3 );
			mk( bot0, bot0.clone().addScaledVector( dir, len ), 0.3 );
			for ( let i = 0; i <= 16; i ++ ) {

				const a = top0.clone().addScaledVector( dir, i * len / 16 );
				const b = bot0.clone().addScaledVector( dir, ( i + 1 ) * len / 16 );
				mk( a, a.clone().setY( - 2.6 ), 0.18 );
				if ( i < 16 ) mk( a, b, 0.14 );

			}

		}

		for ( let i = 0; i <= 16; i ++ ) {

			const a = start.clone().addScaledVector( dir, i * len / 16 ).addScaledVector( right, - width / 2 ).setY( - 0.45 );
			mk( a, a.clone().addScaledVector( right, width ), 0.2 );

		}

		const truss = new THREE.Mesh( mergeGeometries( beams ), this.rusty );
		truss.castShadow = true; truss.receiveShadow = true;
		this.group.add( truss );

		// flying-car collision: approximate the diagonal walkway with short AABB segments
		for ( let k = 0; k < 8; k ++ ) {

			const a = start.clone().addScaledVector( dir, len * k / 8 ), b = start.clone().addScaledVector( dir, len * ( k + 1 ) / 8 );
			const box = new THREE.Box3().setFromPoints( [ a, b ] );
			box.expandByVector( V( 3.2, 0, 3.2 ) ); box.min.y = - 2.8; box.max.y = 0;
			solids.push( box );

		}

		// colliders: walkway floor + invisible side walls
		const mid = start.clone().addScaledVector( dir, len / 2 );
		addCollider( mid.clone().setY( - 0.2 ), V( width, 0.4, len ), yaw );
		addCollider( mid.clone().addScaledVector( right, - width / 2 - 0.1 ).setY( 0.9 ), V( 0.2, 1.8, len ), yaw );
		const midR = start.clone().addScaledVector( dir, ( len + inRoof ) / 2 );
		addCollider( midR.addScaledVector( right, width / 2 + 0.1 ).setY( 0.9 ), V( 0.2, 1.8, len - inRoof ), yaw );
		addCollider( start.clone().addScaledVector( dir, len + 0.1 ).setY( 0.9 ), V( width, 1.8, 0.2 ), yaw );
		void rotY; void r1; void l1;

		// low pipe run along the right edge of the walkway (like the reference)
		const pipeA = r0.clone().addScaledVector( right, 0.35 ).setY( 0.35 );
		const pipeB = pipeA.clone().addScaledVector( dir, len - inRoof );
		const pipe = new THREE.Mesh( new THREE.TubeGeometry( new THREE.LineCurve3( pipeA, pipeB ), 8, 0.16, 12 ), this.rusty );
		pipe.castShadow = true; this.group.add( pipe );

	}

	private buildProps() {

		// HVAC units + vents on the roof (behind the player — seen when turning around)
		const hvac = ( p: THREE.Vector3, s: THREE.Vector3 ) => {

			this.add( new THREE.BoxGeometry( s.x, s.y, s.z ), this.steel, p.clone().setY( s.y / 2 ) );
			const fan = new THREE.Mesh( new THREE.CylinderGeometry( s.x * 0.32, s.x * 0.32, 0.05, 24 ), darkMaterial() );
			fan.position.copy( p ).setY( s.y + 0.03 ); this.group.add( fan );
			addCollider( p.clone().setY( s.y / 2 ), s );

		};

		hvac( V( 12, 0, 8 ), V( 2.6, 1.6, 3.4 ) );
		hvac( V( 12, 0, 13.5 ), V( 2.6, 1.6, 3.4 ) );

		// vent stacks that steam
		for ( const p of [ V( 9.5, 0, 3.2 ), V( - 1.4, 0, 12 ) ] ) {

			this.add( new THREE.CylinderGeometry( 0.45, 0.55, 2.4, 20 ), this.rusty, p.clone().setY( 1.2 ) );
			addCollider( p.clone().setY( 1.2 ), V( 1.1, 2.4, 1.1 ) );
			steamVents.push( p.clone().setY( 2.45 ) );

		}

		// crates, a cable drum, a toolbox — clutter that sells scale
		const crate = ( p: THREE.Vector3, s: number, r: number ) => {

			this.add( new THREE.BoxGeometry( s, s * 0.8, s ), this.rusty, p.clone().setY( s * 0.4 ), r );
			addCollider( p.clone().setY( s * 0.4 ), V( s, s * 0.8, s ), r );

		};

		crate( V( 9.5, 0, 6.2 ), 1.1, 0.3 );
		crate( V( 10.4, 0, 6.9 ), 0.8, - 0.2 );
		crate( V( - 1.6, 0, 6.5 ), 0.9, 0.1 );
		const drum = this.add( new THREE.CylinderGeometry( 0.6, 0.6, 0.8, 24 ), this.concrete, V( 1.8, 0.4, 9 ) );
		drum.rotation.z = Math.PI / 2;
		addCollider( V( 1.8, 0.4, 9 ), V( 0.8, 1.2, 1.2 ) );

		// a satellite dish + antenna mast at the back
		const mast = this.add( new THREE.CylinderGeometry( 0.08, 0.1, 7, 8 ), this.steel, V( 14.5, 3.5, 19 ) );
		void mast;
		const lamp = new THREE.Mesh( new THREE.SphereGeometry( 0.12, 12, 8 ), emissiveMaterial( 0xff2a1a, 40 ) );
		lamp.position.set( 14.5, 7.05, 19 ); lamp.name = 'blinker';
		this.group.add( lamp );

		// overhead cable bundle from the right block back to the roof
		const cable = ( a: THREE.Vector3, b: THREE.Vector3, sag: number, r = 0.05 ) => {

			const mid = a.clone().add( b ).multiplyScalar( 0.5 ); mid.y -= sag;
			const c = new THREE.QuadraticBezierCurve3( a, mid, b );
			const m = new THREE.Mesh( new THREE.TubeGeometry( c, 40, r, 6 ), darkMaterial( 0x08090a, 0.55 ) );
			m.castShadow = true; this.group.add( m );

		};

		for ( let i = 0; i < 4; i ++ ) cable( V( 15.5, 6 + i * 0.4, 14 ), V( 34, 22 + i * 0.6, - 40 + i ), 5 + i, 0.05 + i * 0.01 );
		for ( let i = 0; i < 3; i ++ ) cable( V( 34, 30 + i, - 60 ), V( - 28, 34 + i * 1.5, - 40 ), 9 + i * 2, 0.08 );
		for ( let i = 0; i < 3; i ++ ) cable( V( 34, 12 + i, - 30 ), V( 90, 40 + i * 2, - 120 ), 6 + i * 2, 0.1 );

	}

}
