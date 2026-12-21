/**
 * Electric hyper-car drive sound, fully synthesised (Web Audio, no samples).
 *
 * Layers (each with its own gain so the mix can react to driving state):
 *  1. Motor whine    – PMSM / gear whine: sine fundamental + 2nd/3rd orders, pitch ∝ speed,
 *                      a little "load" bend from acceleration, slight inverter vibrato.
 *  2. Inverter hiss  – narrow high band of noise that rises with throttle (the switching sizzle).
 *  3. E-tone pad     – the designed "sci-fi" voice (think concept-EV sound design): detuned saw
 *                      chord through a resonant low-pass whose cutoff opens with speed + throttle.
 *  4. Hover thrum    – sub sine + amplitude-pulsed low noise, only while airborne.
 *  5. Road roll      – low brown-noise rumble of tyres, only on the ground.
 *  6. Air rush       – band-passed noise ∝ speed², brighter when fast.
 *  7. One-shots      – power-up spool, power-down, boost surge.
 * A small generated-impulse reverb glues it together.
 */

type Mix = { on: boolean; speed01: number; throttle: number; boost: boolean; flying: boolean; accel: number };

export class EvEngine {

	private out: GainNode;
	private rev: ConvolverNode;
	private revSend: GainNode;
	private whine: { o: OscillatorNode[]; g: GainNode[]; lfo: OscillatorNode; lfoG: GainNode; bus: GainNode };
	private hiss: { bp: BiquadFilterNode; g: GainNode };
	private pad: { o: OscillatorNode[]; lp: BiquadFilterNode; g: GainNode };
	private hover: { sub: OscillatorNode; subG: GainNode; am: OscillatorNode; amDepth: GainNode; lp: BiquadFilterNode; g: GainNode };
	private road: { lp: BiquadFilterNode; g: GainNode };
	private air: { bp: BiquadFilterNode; g: GainNode };
	private wasOn = false;
	private wasBoost = false;
	private lastWrite = - 1e9;

	constructor( private ctx: AudioContext, dest: AudioNode, private noise: AudioBuffer, private brown: AudioBuffer ) {

		const c = ctx;
		this.out = c.createGain(); this.out.gain.value = 0.9;
		this.out.connect( dest );
		// short bright reverb (generated impulse)
		this.rev = c.createConvolver();
		this.rev.buffer = this.impulse( 1.6, 2.8 );
		this.revSend = c.createGain(); this.revSend.gain.value = 0.18;
		this.revSend.connect( this.rev ).connect( this.out );
		const bus = ( g = 0 ) => { const n = c.createGain(); n.gain.value = g; n.connect( this.out ); n.connect( this.revSend ); return n; };

		// 1. motor whine
		const wBus = bus( 0 );
		const orders = [ 1, 2, 3.02, 0.5 ];
		const levels = [ 1, 0.38, 0.12, 0.25 ];
		const lfo = c.createOscillator(); lfo.frequency.value = 5.5;
		const lfoG = c.createGain(); lfoG.gain.value = 0;
		lfo.connect( lfoG ); lfo.start();
		const wO: OscillatorNode[] = [], wG: GainNode[] = [];
		orders.forEach( ( k, i ) => {

			const o = c.createOscillator(); o.type = i === 3 ? 'triangle' : 'sine'; o.frequency.value = 200 * k;
			lfoG.connect( o.detune );
			const g = c.createGain(); g.gain.value = levels[ i ];
			o.connect( g ).connect( wBus ); o.start();
			wO.push( o ); wG.push( g );

		} );
		this.whine = { o: wO, g: wG, lfo, lfoG, bus: wBus };

		// 2. inverter hiss
		const hs = this.loop( noise );
		const hbp = c.createBiquadFilter(); hbp.type = 'bandpass'; hbp.frequency.value = 6500; hbp.Q.value = 6;
		const hg = bus( 0 );
		hs.connect( hbp ).connect( hg );
		this.hiss = { bp: hbp, g: hg };

		// 3. designed e-tone pad: root, fifth, octave, detuned pairs
		const pBus = bus( 0 );
		const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 300; lp.Q.value = 7;
		lp.connect( pBus );
		const pO: OscillatorNode[] = [];
		for ( const [ ratio, det ] of [ [ 1, - 7 ], [ 1, 7 ], [ 1.5, - 4 ], [ 1.5, 5 ], [ 2, 0 ], [ 0.5, 0 ] ] as const ) {

			const o = c.createOscillator(); o.type = ratio === 0.5 ? 'sine' : 'sawtooth'; o.frequency.value = 55 * ratio; o.detune.value = det;
			const g = c.createGain(); g.gain.value = ratio === 0.5 ? 0.9 : 0.16;
			o.connect( g ).connect( lp ); o.start();
			( o as any ).ratio = ratio;
			pO.push( o );

		}

		this.pad = { o: pO, lp, g: pBus };

		// 4. hover thrum
		const hvBus = bus( 0 );
		const sub = c.createOscillator(); sub.type = 'sine'; sub.frequency.value = 42;
		const subG = c.createGain(); subG.gain.value = 0.8;
		sub.connect( subG ).connect( hvBus ); sub.start();
		const hn = this.loop( brown );
		const hlp = c.createBiquadFilter(); hlp.type = 'lowpass'; hlp.frequency.value = 180; hlp.Q.value = 2;
		const amG = c.createGain(); amG.gain.value = 0.6;
		const am = c.createOscillator(); am.frequency.value = 9;
		const amDepth = c.createGain(); amDepth.gain.value = 0.4;
		am.connect( amDepth ).connect( amG.gain ); am.start();
		hn.connect( hlp ).connect( amG ).connect( hvBus );
		this.hover = { sub, subG, am, amDepth, lp: hlp, g: hvBus };

		// 5. road roll
		const rn = this.loop( brown );
		const rlp = c.createBiquadFilter(); rlp.type = 'lowpass'; rlp.frequency.value = 300;
		const rg = bus( 0 );
		rn.connect( rlp ).connect( rg );
		this.road = { lp: rlp, g: rg };

		// 6. air rush
		const an = this.loop( noise );
		const abp = c.createBiquadFilter(); abp.type = 'bandpass'; abp.frequency.value = 700; abp.Q.value = 0.8;
		const ag = bus( 0 );
		an.connect( abp ).connect( ag );
		this.air = { bp: abp, g: ag };

	}

	update( m: Mix ) {

		const t = this.ctx.currentTime;
		const on = m.on;
		const s = Math.min( 1, Math.max( 0, m.speed01 ) );
		const thr = Math.max( 0, m.throttle );
		const load = Math.max( - 1, Math.min( 1, m.accel ) );
		const tc = 0.06; // smoothing time constant

		const edge = on !== this.wasOn || ( on && m.boost ) !== this.wasBoost;
		if ( on && ! this.wasOn ) this.powerUp();
		if ( ! on && this.wasOn ) this.powerDown();
		if ( on && m.boost && ! this.wasBoost ) this.boostSurge();
		this.wasOn = on; this.wasBoost = on && m.boost;

		// ~25 setTargetAtTime calls per update: each one adds an automation event to its AudioParam, and
		// at 60+ calls/s they piled up in Chrome (764 ms of main-thread time in an 8 s profile). The ramps
		// below take 60–250 ms, so updating at 20 Hz sounds the same; switches (on/off, boost) apply at once.
		const wall = performance.now();
		if ( ! edge && wall - this.lastWrite < 50 ) return;
		this.lastWrite = wall;

		// 1. whine: 140 Hz at rest → ~2.4 kHz flat out; boost pushes it higher, acceleration bends it up
		const f = 140 + Math.pow( s, 0.85 ) * 2100 + ( m.boost ? 380 : 0 ) + load * 60;
		this.whine.o.forEach( ( o, i ) => o.frequency.setTargetAtTime( f * [ 1, 2, 3.02, 0.5 ][ i ], t, tc ) );
		this.whine.lfoG.gain.setTargetAtTime( 4 + thr * 6, t, 0.2 );
		const wv = on ? 0.012 + thr * 0.03 + s * 0.035 + ( m.boost ? 0.025 : 0 ) : 0;
		this.whine.bus.gain.setTargetAtTime( wv, t, tc * 2 );
		this.whine.g[ 1 ].gain.setTargetAtTime( 0.3 + thr * 0.25, t, 0.1 ); // more 2nd order under load

		// 2. inverter sizzle
		this.hiss.bp.frequency.setTargetAtTime( 5200 + s * 3500, t, 0.1 );
		this.hiss.g.gain.setTargetAtTime( on ? 0.004 + thr * 0.02 : 0, t, 0.08 );

		// 3. e-tone pad: root glides A1 → A2 with speed; filter opens with throttle
		const root = 55 * Math.pow( 2, s * 1.0 + ( m.boost ? 0.25 : 0 ) );
		this.pad.o.forEach( ( o ) => o.frequency.setTargetAtTime( root * ( o as any ).ratio, t, 0.12 ) );
		this.pad.lp.frequency.setTargetAtTime( 180 + thr * 900 + s * 1400 + ( m.boost ? 1500 : 0 ), t, 0.08 );
		this.pad.g.gain.setTargetAtTime( on ? 0.05 + thr * 0.06 + s * 0.03 : 0, t, 0.15 );

		// 4. hover thrum (airborne)
		const hv = on && m.flying ? 0.18 + thr * 0.22 : 0;
		this.hover.g.gain.setTargetAtTime( hv, t, 0.25 );
		this.hover.sub.frequency.setTargetAtTime( 38 + thr * 14 + s * 10, t, 0.2 );
		this.hover.am.frequency.setTargetAtTime( 7 + thr * 9 + s * 8, t, 0.2 );
		this.hover.lp.frequency.setTargetAtTime( 140 + thr * 160, t, 0.2 );

		// 5. road roll (grounded)
		const rv = on && ! m.flying ? Math.min( 0.5, s * 1.8 ) * 0.45 : 0;
		this.road.g.gain.setTargetAtTime( rv, t, 0.15 );
		this.road.lp.frequency.setTargetAtTime( 200 + s * 900, t, 0.15 );

		// 6. air rush
		this.air.bp.frequency.setTargetAtTime( 450 + s * 2400, t, 0.1 );
		this.air.g.gain.setTargetAtTime( on ? s * s * 0.3 + ( m.boost ? 0.06 : 0 ) : 0, t, 0.15 );

	}

	/** Rising electric spool when the drive powers on. */
	powerUp() {

		const c = this.ctx, at = c.currentTime;
		const o = c.createOscillator(); o.type = 'sine';
		o.frequency.setValueAtTime( 90, at ); o.frequency.exponentialRampToValueAtTime( 1400, at + 0.9 ); o.frequency.exponentialRampToValueAtTime( 260, at + 1.6 );
		const o2 = c.createOscillator(); o2.type = 'sawtooth';
		o2.frequency.setValueAtTime( 45, at ); o2.frequency.exponentialRampToValueAtTime( 110, at + 1.2 );
		const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 9;
		lp.frequency.setValueAtTime( 120, at ); lp.frequency.exponentialRampToValueAtTime( 2600, at + 0.8 ); lp.frequency.exponentialRampToValueAtTime( 400, at + 1.6 );
		const g = c.createGain(); g.gain.setValueAtTime( 0, at ); g.gain.linearRampToValueAtTime( 0.12, at + 0.15 ); g.gain.exponentialRampToValueAtTime( 0.0001, at + 1.8 );
		o.connect( g ); o2.connect( lp ).connect( g );
		g.connect( this.out ); g.connect( this.revSend );
		o.start( at ); o2.start( at ); o.stop( at + 1.9 ); o2.stop( at + 1.9 );
		this.blip( [ 1320, 1760 ], at + 0.95, 0.04 );

	}

	powerDown() {

		const c = this.ctx, at = c.currentTime;
		const o = c.createOscillator(); o.type = 'sine';
		o.frequency.setValueAtTime( 900, at ); o.frequency.exponentialRampToValueAtTime( 60, at + 1.1 );
		const g = c.createGain(); g.gain.setValueAtTime( 0.07, at ); g.gain.exponentialRampToValueAtTime( 0.0001, at + 1.2 );
		o.connect( g ); g.connect( this.out ); g.connect( this.revSend );
		o.start( at ); o.stop( at + 1.25 );

	}

	/** Boost: filtered noise swell + upward harmonic sweep. */
	boostSurge() {

		const c = this.ctx, at = c.currentTime;
		const n = c.createBufferSource(); n.buffer = this.noise;
		const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 3;
		bp.frequency.setValueAtTime( 400, at ); bp.frequency.exponentialRampToValueAtTime( 5000, at + 0.6 );
		const g = c.createGain(); g.gain.setValueAtTime( 0, at ); g.gain.linearRampToValueAtTime( 0.25, at + 0.08 ); g.gain.exponentialRampToValueAtTime( 0.0001, at + 0.9 );
		n.connect( bp ).connect( g ); g.connect( this.out ); g.connect( this.revSend );
		n.start( at, Math.random(), 1 );
		const o = c.createOscillator(); o.type = 'sawtooth';
		o.frequency.setValueAtTime( 220, at ); o.frequency.exponentialRampToValueAtTime( 880, at + 0.5 );
		const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2200; lp.Q.value = 6;
		const og = c.createGain(); og.gain.setValueAtTime( 0.05, at ); og.gain.exponentialRampToValueAtTime( 0.0001, at + 0.7 );
		o.connect( lp ).connect( og ); og.connect( this.out ); og.connect( this.revSend );
		o.start( at ); o.stop( at + 0.75 );

	}

	private blip( freqs: number[], at: number, vol: number ) {

		freqs.forEach( ( f, i ) => {

			const o = this.ctx.createOscillator(); o.type = 'sine'; o.frequency.value = f;
			const g = this.ctx.createGain(); const s = at + i * 0.08;
			g.gain.setValueAtTime( 0, s ); g.gain.linearRampToValueAtTime( vol, s + 0.01 ); g.gain.exponentialRampToValueAtTime( 0.0001, s + 0.35 );
			o.connect( g ); g.connect( this.out ); g.connect( this.revSend );
			o.start( s ); o.stop( s + 0.4 );

		} );

	}

	private loop( buf: AudioBuffer ) {

		const s = this.ctx.createBufferSource(); s.buffer = buf; s.loop = true;
		s.start( 0, Math.random() * buf.duration );
		return s;

	}

	private impulse( seconds: number, decay: number ) {

		const rate = this.ctx.sampleRate, len = Math.floor( rate * seconds );
		const b = this.ctx.createBuffer( 2, len, rate );
		for ( let ch = 0; ch < 2; ch ++ ) {

			const d = b.getChannelData( ch );
			for ( let i = 0; i < len; i ++ ) d[ i ] = ( Math.random() * 2 - 1 ) * Math.pow( 1 - i / len, decay ) * ( i < rate * 0.01 ? i / ( rate * 0.01 ) : 1 );

		}

		return b;

	}

}
