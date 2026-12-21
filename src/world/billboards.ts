/**
 * Giant holographic ads on tower faces + small floating cyan holo-screens near the rooftop.
 * Also two small local lights so screen spill colours the nearby wet metal.
 */
import * as THREE from 'three/webgpu';
import { hologramMaterial, faceAd, panelAd, holoScreen, mulberry } from '../materials/hologram';

export class Billboards {

	group = new THREE.Group();
	floating: THREE.Mesh[] = [];

	constructor( towers: { x: number; z: number; w: number; d: number; base: number; top: number; shape: number; style: number }[] ) {

		// giant ads on tower faces that look toward the hero roof / Central Axis
		let seed = 3;
		const rnd = mulberry( 5150 );
		const cand = towers.filter( ( t ) => t.shape === 0 && t.style === 0 && t.top - t.base > 120 && t.z < - 90 && t.z > - 900 && Math.abs( t.x ) < 520 );
		cand.sort( ( a, b ) => Math.hypot( a.x, a.z + 300 ) - Math.hypot( b.x, b.z + 300 ) );
		for ( const t of cand.slice( 0, 16 ) ) {

			const kind = rnd() < 0.55 ? 'face' : rnd() < 0.5 ? 'wide' : 'panel';
			const hue = Math.floor( rnd() * 360 );
			const W = kind === 'face' ? Math.min( 26, t.w * 0.45 ) : Math.min( 34, t.w * 0.6 );
			const H = kind === 'face' ? W * 2 : kind === 'wide' ? W * 0.5 : W;
			const y = t.base + ( t.top - t.base ) * ( 0.45 + rnd() * 0.4 );
			// face toward the Central Axis if the tower is beside it, else toward the south (+Z)
			const side = Math.abs( t.x ) < 220 && rnd() < 0.6;
			const pos: [ number, number, number ] = side ? [ t.x - Math.sign( t.x ) * ( t.w / 2 + 0.4 ), y, t.z ] : [ t.x, y, t.z + t.d / 2 + 0.4 ];
			const rotY = side ? ( t.x > 0 ? - Math.PI / 2 : Math.PI / 2 ) : 0;
			const tex = kind === 'face' ? faceAd( seed, hue ) : panelAd( seed, hue, kind === 'wide' );
			const m = new THREE.Mesh( new THREE.PlaneGeometry( W, H ), hologramMaterial( tex, { intensity: 4, opacity: 0.95, solid: true, seed } ) );
			m.position.set( ...pos );
			m.rotation.y = rotY;
			m.renderOrder = 2;
			this.group.add( m );
			seed += 7;

		}

		// the round tower next to the roof and the industrial block
		for ( const a of [ { pos: [ - 21, - 4, - 24 ], size: [ 8, 15 ], rotY: 1.3, face: true, hue: 210 }, { pos: [ 33.8, 30, - 50 ], size: [ 8, 14 ], rotY: - Math.PI / 2, face: true, hue: 300 } ] as const ) {

			const m = new THREE.Mesh( new THREE.PlaneGeometry( a.size[ 0 ], a.size[ 1 ] ), hologramMaterial( faceAd( seed ++, a.hue ), { intensity: 4, opacity: 0.95, solid: true, seed } ) );
			m.position.set( a.pos[ 0 ], a.pos[ 1 ], a.pos[ 2 ] );
			m.rotation.y = a.rotY;
			this.group.add( m );

		}

		// floating translucent cyan screens (additive)
		const floats: [ number, number, number, number, number ][] = [
			[ - 24, 18, - 40, 0.35, 6 ], [ 14, 9, - 46, - 0.25, 5 ], [ - 40, 26, - 78, 0.3, 8 ], [ 26, 20, - 72, - 0.4, 6 ], [ - 6, 34, - 120, 0, 10 ]
		];
		floats.forEach( ( f, i ) => {

			const w = f[ 4 ];
			const m = new THREE.Mesh( new THREE.PlaneGeometry( w, w * 0.625 ), hologramMaterial( holoScreen( 40 + i ), { tint: 0x7ff0ff, intensity: 1.6, opacity: 0.8, seed: i * 7 } ) );
			m.position.set( f[ 0 ], f[ 1 ], f[ 2 ] );
			m.rotation.y = f[ 3 ];
			m.renderOrder = 3;
			this.group.add( m );
			this.floating.push( m );

		} );

		// spill light from the screen nearest to the rooftop onto the wet deck
		const spill = new THREE.PointLight( 0x40e0ff, 120, 30, 2 );
		spill.position.set( 12, 6, - 44 );
		this.group.add( spill );

	}

	update( t: number ) {

		this.floating.forEach( ( m, i ) => { m.position.y += Math.sin( t * 0.7 + i ) * 0.004; } );

	}

}
