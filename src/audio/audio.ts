/**
 * Procedural soundscape (Web Audio, no samples to download):
 *  - distant city hum (filtered brown noise + low drone)
 *  - wind at height (band-passed noise with slow gusts)
 *  - drone buzz: detuned saws per drone, HRTF-panned in 3D
 *  - hovercar whooshes with a simulated Doppler shift (radial velocity → filter/pitch)
 *  - steam hiss near rooftop vents
 *  - footsteps: solid metal plates vs rattly open grates
 * Starts only after the first user gesture (browser autoplay rules).
 */
import * as THREE from 'three/webgpu';
import { settings } from '../core/settings';
import type { MovingAudioSource } from '../world/traffic';
import { EvEngine } from './evEngine';

export class Soundscape {

	ctx: AudioContext | null = null;
	private master!: GainNode;
	private noise!: AudioBuffer;
	private brown!: AudioBuffer;
	private windFilter!: BiquadFilterNode;
	private windGain!: GainNode;
	private movers: { src: MovingAudioSource; panner: PannerNode; gain: GainNode; filter?: BiquadFilterNode; osc?: OscillatorNode[]; last: THREE.Vector3 }[] = [];
	private vents: { panner: PannerNode }[] = [];
	started = false;

	start( sources: MovingAudioSource[], ventPositions: THREE.Vector3[] ) {

		if ( this.started ) { this.ctx?.resume(); return; }
		this.started = true;
		const ctx = new AudioContext();
		this.ctx = ctx;
		this.master = ctx.createGain();
		this.master.gain.value = settings.volume;
		const comp = ctx.createDynamicsCompressor();
		this.master.connect( comp ).connect( ctx.destination );
		this.noise = this.makeNoise( false );
		this.brown = this.makeNoise( true );

		// city hum
		const hum = this.loop( this.brown );
		const humLP = ctx.createBiquadFilter(); humLP.type = 'lowpass'; humLP.frequency.value = 220;
		const humGain = ctx.createGain(); humGain.gain.value = 0.5;
		hum.connect( humLP ).connect( humGain ).connect( this.master );
		const drone = ctx.createOscillator(); drone.frequency.value = 52; drone.type = 'sine';
		const dg = ctx.createGain(); dg.gain.value = 0.05;
		drone.connect( dg ).connect( this.master ); drone.start();

		// wind
		const wind = this.loop( this.noise );
		this.windFilter = ctx.createBiquadFilter(); this.windFilter.type = 'bandpass'; this.windFilter.frequency.value = 500; this.windFilter.Q.value = 0.7;
		this.windGain = ctx.createGain(); this.windGain.gain.value = 0.08;
		wind.connect( this.windFilter ).connect( this.windGain ).connect( this.master );

		// moving sources
		for ( const s of sources ) {

			const panner = this.panner( s.kind === 'drone' ? 4 : 12 );
			const gain = ctx.createGain();
			gain.connect( panner ).connect( this.master );
			if ( s.kind === 'drone' ) {

				const oscs = [ 0, 1, 2 ].map( ( k ) => {

					const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 170 + k * 3.3 + Math.random() * 20; o.start(); return o;

				} );
				const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1400;
				oscs.forEach( ( o ) => o.connect( lp ) );
				lp.connect( gain );
				gain.gain.value = 0.05;
				this.movers.push( { src: s, panner, gain, osc: oscs, last: s.object.position.clone() } );

			} else {

				const n = this.loop( this.noise );
				const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 420; bp.Q.value = 1.4;
				n.connect( bp ).connect( gain );
				gain.gain.value = 0.9;
				this.movers.push( { src: s, panner, gain, filter: bp, last: s.object.position.clone() } );

			}

		}

		// steam hiss at the nearest vents
		for ( const v of ventPositions.filter( ( p ) => p.length() < 40 ).slice( 0, 3 ) ) {

			const n = this.loop( this.noise );
			const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 2600;
			const g = ctx.createGain(); g.gain.value = 0.22;
			const panner = this.panner( 1.5 );
			panner.positionX.value = v.x; panner.positionY.value = v.y; panner.positionZ.value = v.z;
			n.connect( hp ).connect( g ).connect( panner ).connect( this.master );
			this.vents.push( { panner } );

		}

	}

	setVolume( v: number ) { if ( this.master ) this.master.gain.value = v; }

	// ---------------------------------------------------------------- flying car

	private eng: { osc: OscillatorNode[]; noise: AudioBufferSourceNode; filter: BiquadFilterNode; nf: BiquadFilterNode; gain: GainNode; ngain: GainNode } | null = null;

	private ensureEngine() {

		if ( this.eng || ! this.ctx ) return;
		const ctx = this.ctx;
		const gain = ctx.createGain(); gain.gain.value = 0;
		const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 600; filter.Q.value = 3;
		const osc = [ 0, 1, 2 ].map( ( k ) => { const o = ctx.createOscillator(); o.type = k === 2 ? 'square' : 'sawtooth'; o.frequency.value = 60; o.start(); o.connect( filter ); return o; } );
		filter.connect( gain ).connect( this.master );
		const noise = this.loop( this.noise );
		const nf = ctx.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = 900; nf.Q.value = 0.8;
		const ngain = ctx.createGain(); ngain.gain.value = 0;
		noise.connect( nf ).connect( ngain ).connect( this.master );
		this.eng = { osc, noise, filter, nf, gain, ngain };

	}

	private ev: EvEngine | null = null;
	private lastSpeed = 0;

	/** Electric hyper-car drive sound (see evEngine.ts). */
	engine( on: boolean, speed01: number, throttle: number, boost: boolean, flying = true, dt = 1 / 60 ) {

		if ( ! this.ctx ) return;
		this.ev ??= new EvEngine( this.ctx, this.master, this.noise, this.brown );
		const accel = ( speed01 - this.lastSpeed ) / Math.max( dt, 1e-3 ) * 2.5;
		this.lastSpeed = speed01;
		this.ev.update( { on, speed01, throttle, boost, flying, accel } );

	}

	private tone( freqs: number[], dur: number, type: OscillatorType = 'sine', vol = 0.15, gap = 0.08 ) {

		const ctx = this.ctx;
		if ( ! ctx ) return;
		freqs.forEach( ( f, i ) => {

			const at = ctx.currentTime + i * gap;
			const o = ctx.createOscillator(); o.type = type; o.frequency.value = f;
			const g = ctx.createGain(); g.gain.setValueAtTime( 0, at ); g.gain.linearRampToValueAtTime( vol, at + 0.01 ); g.gain.exponentialRampToValueAtTime( 0.0001, at + dur );
			o.connect( g ).connect( this.master ); o.start( at ); o.stop( at + dur + 0.05 );

		} );

	}

	/** Hull warning: two short falling beeps (critical: higher, harsher). */
	alarm( crit: boolean ) { crit ? this.tone( [ 988, 740 ], 0.16, 'square', 0.05, 0.14 ) : this.tone( [ 784, 587 ], 0.2, 'triangle', 0.07, 0.16 ); }
	chime() { this.tone( [ 880, 1320 ], 0.35, 'sine', 0.12, 0.06 ); }
	success() { this.tone( [ 523, 659, 784, 1047 ], 0.6, 'triangle', 0.14, 0.11 ); }
	fail() { this.tone( [ 330, 247, 196 ], 0.6, 'sawtooth', 0.06, 0.16 ); }
	unlockSfx() { this.tone( [ 1047, 1568, 2093 ], 0.5, 'sine', 0.08, 0.07 ); }
	board() { this.tone( [ 220, 440 ], 0.3, 'triangle', 0.08, 0.1 ); }
	busted() { this.tone( [ 392, 311, 233 ], 0.7, 'sawtooth', 0.07, 0.2 ); }
	evaded() { this.tone( [ 523, 659, 784 ], 0.45, 'triangle', 0.08, 0.09 ); }

	private sirenGain: GainNode | null = null;
	/** Police siren: a wailing two-oscillator sweep; `level` 0..1 is how close the nearest cruiser is. */
	siren( level: number ) {

		const ctx = this.ctx;
		if ( ! ctx || ! this.started ) return;
		if ( ! this.sirenGain ) {

			if ( level <= 0 ) return;
			const g = ctx.createGain(); g.gain.value = 0;
			const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2600;
			const lfo = ctx.createOscillator(); lfo.type = 'triangle'; lfo.frequency.value = 0.36;
			for ( const [ type, base, depth, vol ] of [ [ 'sawtooth', 860, 300, 0.6 ], [ 'square', 862, 302, 0.25 ] ] as [ OscillatorType, number, number, number ][] ) {

				const o = ctx.createOscillator(); o.type = type; o.frequency.value = base;
				const d = ctx.createGain(); d.gain.value = depth; lfo.connect( d ).connect( o.frequency );
				const v = ctx.createGain(); v.gain.value = vol;
				o.connect( v ).connect( lp ); o.start();

			}
			lfo.start();
			lp.connect( g ).connect( this.master );
			this.sirenGain = g;

		}
		this.sirenGain.gain.setTargetAtTime( level * level * 0.06, ctx.currentTime, 0.25 );

	}

	impact( strength: number ) {

		const ctx = this.ctx;
		if ( ! ctx ) return;
		const at = ctx.currentTime;
		const s = ctx.createBufferSource(); s.buffer = this.brown;
		const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 260;
		const g = ctx.createGain(); const v = Math.min( 1, strength / 30 );
		g.gain.setValueAtTime( 1.2 * v, at ); g.gain.exponentialRampToValueAtTime( 0.0001, at + 0.5 );
		s.connect( lp ).connect( g ).connect( this.master ); s.start( at, 0, 0.6 );
		this.tone( [ 140 + Math.random() * 60 ], 0.35, 'square', 0.04 * v );

	}

	private makeNoise( brown: boolean ) {

		const ctx = this.ctx!;
		const len = ctx.sampleRate * 3;
		const b = ctx.createBuffer( 1, len, ctx.sampleRate );
		const d = b.getChannelData( 0 );
		let last = 0;
		for ( let i = 0; i < len; i ++ ) {

			const w = Math.random() * 2 - 1;
			if ( brown ) { last = ( last + 0.02 * w ) / 1.02; d[ i ] = last * 3.5; } else d[ i ] = w;

		}

		return b;

	}

	private loop( buf: AudioBuffer ) {

		const s = this.ctx!.createBufferSource();
		s.buffer = buf; s.loop = true; s.loopStart = Math.random(); s.start( 0, Math.random() * 2 );
		return s;

	}

	private panner( ref: number ) {

		const p = this.ctx!.createPanner();
		p.panningModel = 'HRTF'; p.distanceModel = 'inverse'; p.refDistance = ref; p.rolloffFactor = 1.3; p.maxDistance = 600;
		return p;

	}

	/** Footstep: metal plate = dull thump + short ring; grate = rattly clicks. */
	step( surface: 'metal' | 'grate', run: boolean ) {

		const ctx = this.ctx;
		if ( ! ctx ) return;
		const t = ctx.currentTime;
		const vol = run ? 0.55 : 0.35;
		const burst = ( at: number, f: number, q: number, dur: number, g: number, type: BiquadFilterType = 'bandpass' ) => {

			const s = ctx.createBufferSource(); s.buffer = this.noise;
			const bp = ctx.createBiquadFilter(); bp.type = type; bp.frequency.value = f; bp.Q.value = q;
			const gn = ctx.createGain();
			gn.gain.setValueAtTime( g, at ); gn.gain.exponentialRampToValueAtTime( 0.0001, at + dur );
			s.connect( bp ).connect( gn ).connect( this.master );
			s.start( at, Math.random() * 2, dur + 0.05 );

		};

		const ring = ( at: number, f: number, dur: number, g: number ) => {

			const o = ctx.createOscillator(); o.frequency.value = f * ( 0.95 + Math.random() * 0.1 );
			const gn = ctx.createGain();
			gn.gain.setValueAtTime( g, at ); gn.gain.exponentialRampToValueAtTime( 0.0001, at + dur );
			o.connect( gn ).connect( this.master ); o.start( at ); o.stop( at + dur + 0.05 );

		};

		if ( surface === 'metal' ) {

			burst( t, 160, 0.8, 0.09, vol * 1.6, 'lowpass' );
			burst( t, 2400, 2, 0.05, vol * 0.5 );
			ring( t, 1150, 0.18, vol * 0.05 );

		} else {

			for ( let i = 0; i < 3; i ++ ) burst( t + i * 0.018 + Math.random() * 0.01, 3800 + Math.random() * 1500, 3, 0.03, vol * 0.55 );
			burst( t, 220, 0.7, 0.07, vol * 1.1, 'lowpass' );
			ring( t, 640, 0.22, vol * 0.07 );

		}

	}

	private spatialDt = 0;
	private fwd = new THREE.Vector3(); private up = new THREE.Vector3(); private vel = new THREE.Vector3(); private toL = new THREE.Vector3();

	update( camera: THREE.Camera, dt: number, t: number ) {

		const ctx = this.ctx;
		if ( ! ctx ) return;
		// 30 Hz is plenty for listener / panner positions and doppler, and every AudioParam write is an
		// automation event in Chrome: writing ~20 params at the display rate (60–120 Hz) is wasted main-thread time
		this.spatialDt += dt;
		if ( this.spatialDt < 1 / 30 ) return;
		dt = this.spatialDt; this.spatialDt = 0;
		const L = ctx.listener;
		const p = camera.position;
		const f = this.fwd.set( 0, 0, - 1 ).applyQuaternion( camera.quaternion );
		const u = this.up.set( 0, 1, 0 ).applyQuaternion( camera.quaternion );
		if ( L.positionX ) {

			L.positionX.value = p.x; L.positionY.value = p.y; L.positionZ.value = p.z;
			L.forwardX.value = f.x; L.forwardY.value = f.y; L.forwardZ.value = f.z;
			L.upX.value = u.x; L.upY.value = u.y; L.upZ.value = u.z;

		}

		// gusty wind
		this.windGain.gain.value = 0.06 + 0.05 * ( 0.5 + 0.5 * Math.sin( t * 0.23 ) * Math.sin( t * 0.71 ) );
		this.windFilter.frequency.value = 380 + 260 * ( 0.5 + 0.5 * Math.sin( t * 0.31 ) );

		const c = 343;
		for ( const m of this.movers ) {

			const pos = m.src.object.position;
			m.panner.positionX.value = pos.x; m.panner.positionY.value = pos.y; m.panner.positionZ.value = pos.z;
			const vel = this.vel.copy( pos ).sub( m.last ).divideScalar( Math.max( dt, 1e-3 ) );
			m.last.copy( pos );
			const toListener = this.toL.copy( p ).sub( pos ).normalize();
			const vr = THREE.MathUtils.clamp( vel.dot( toListener ), - 120, 120 ); // + = approaching
			const doppler = c / ( c - vr );
			if ( m.filter ) m.filter.frequency.value = 420 * doppler * doppler;
			if ( m.osc ) m.osc.forEach( ( o, k ) => { o.frequency.value = ( 170 + k * 3.3 ) * doppler; } );

		}

	}

}
