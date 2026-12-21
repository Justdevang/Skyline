/**
 * HUD: top-centre compass strip (heading ticks, cardinal letters, degree numbers and an orange
 * diamond waypoint that tracks a world position) + bottom-left health / stamina bars + FPS.
 */
import * as THREE from 'three/webgpu';

const $ = ( id: string ) => document.getElementById( id )!;

export class Hud {

	private strip = $( 'compass-strip' );
	private wp: HTMLDivElement;
	private health = $( 'health-fill' );
	private stamina = $( 'stamina-fill' );
	private fpsEl = $( 'fps' );
	/** extra perf text (render scale, quality) shown next to the fps */
	extra = '';
	private ticks: { el: HTMLElement; deg: number }[] = [];
	private fovSpan = 150; // degrees visible across the strip
	private frames = 0;
	private acc = 0;

	constructor() {

		for ( let d = 0; d < 360; d += 5 ) {

			const major = d % 15 === 0;
			const el = document.createElement( 'div' );
			el.className = 'tick' + ( major ? ' major' : '' );
			this.strip.appendChild( el );
			this.ticks.push( { el, deg: d } );
			if ( d % 45 === 0 ) {

				const lbl = document.createElement( 'div' );
				const card = ( { 0: 'N', 90: 'E', 180: 'S', 270: 'W', 45: 'NE', 135: 'SE', 225: 'SW', 315: 'NW' } as any )[ d ];
				lbl.className = 'lbl' + ( d % 90 === 0 ? ' card' : '' );
				lbl.textContent = card;
				this.strip.appendChild( lbl );
				this.ticks.push( { el: lbl, deg: d } );

			} else if ( d % 15 === 0 ) {

				const lbl = document.createElement( 'div' );
				lbl.className = 'lbl';
				lbl.textContent = String( d );
				this.strip.appendChild( lbl );
				this.ticks.push( { el: lbl, deg: d } );

			}

		}

		this.wp = document.createElement( 'div' );
		this.wp.className = 'wp';
		this.strip.appendChild( this.wp );

	}

	/** heading: camera yaw in radians (0 = facing -Z = "north"). */
	update( camera: THREE.Camera, waypoint: THREE.Vector3, health: number, stamina: number, dt: number, showFps: boolean ) {

		const f = new THREE.Vector3( 0, 0, - 1 ).applyQuaternion( camera.quaternion );
		const heading = ( THREE.MathUtils.radToDeg( Math.atan2( f.x, - f.z ) ) + 360 ) % 360;
		const w = this.strip.clientWidth;
		const place = ( el: HTMLElement, deg: number ) => {

			let d = deg - heading;
			d = ( ( d + 540 ) % 360 ) - 180;
			const x = 0.5 + d / this.fovSpan;
			el.style.display = x < - 0.05 || x > 1.05 ? 'none' : '';
			el.style.left = ( x * w ).toFixed( 1 ) + 'px';

		};

		for ( const t of this.ticks ) place( t.el, t.deg );
		const to = waypoint.clone().sub( camera.position );
		place( this.wp, ( THREE.MathUtils.radToDeg( Math.atan2( to.x, - to.z ) ) + 360 ) % 360 );

		this.health.style.width = ( health * 100 ).toFixed( 1 ) + '%';
		this.stamina.style.width = ( stamina * 100 ).toFixed( 1 ) + '%';

		this.frames ++; this.acc += dt;
		if ( this.acc > 0.5 ) {

			const ms = ( this.acc / this.frames ) * 1000;
			this.fpsEl.textContent = showFps ? `${Math.round( this.frames / this.acc )} fps · ${ms.toFixed( 1 )} ms${this.extra ? ' · ' + this.extra : ''}` : '';
			this.frames = 0; this.acc = 0;

		}

	}

}
