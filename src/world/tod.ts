/**
 * Time of day. One clock (hours, 0–24) drives the sun / moon, sky, fog, exposure and every
 * emissive in the city (windows, street lights, LED trims) through shared TSL uniforms, so
 * materials never need rebuilding when the time changes.
 *
 * Presets: Day (15:00), Sunset (18:25), Night (22:30). "Cycle" runs a 24-minute day.
 */
import * as THREE from 'three/webgpu';
import { uniform } from 'three/tsl';
import { sunDirection, SUN_COLOR } from './layout';

export type TodMode = 'day' | 'sunset' | 'night' | 'cycle';
export const TOD_HOURS: Record<Exclude<TodMode, 'cycle'>, number> = { day: 15.0, sunset: 18.42, night: 22.5 };
export const TOD_LABEL: Record<TodMode, string> = { day: 'Day', sunset: 'Sunset', night: 'Night', cycle: 'Live cycle' };

/** Shared uniforms read by materials. */
export const todU = {
	/** 0 = full daylight → 1 = deep night */
	night: uniform( 0 ),
	/** 0 = city lights off → 1 = all lamps / windows on (switches on through dusk) */
	lamps: uniform( 0 ),
	/** current key-light colour (sun or moon), linear */
	keyColor: uniform( new THREE.Color( 1, 0.95, 0.88 ) )
};

const smooth = ( a: number, b: number, x: number ) => { const t = THREE.MathUtils.clamp( ( x - a ) / ( b - a ), 0, 1 ); return t * t * ( 3 - 2 * t ); };
const lerp = THREE.MathUtils.lerp;

export interface TodState {
	hour: number;
	sunElev: number; // degrees, can be negative
	sunDir: THREE.Vector3;
	keyDir: THREE.Vector3; // sun by day, moon by night
	keyColor: THREE.Color;
	keyIntensity: number;
	night: number;
	lamps: number;
	envIntensity: number;
	hemiIntensity: number;
	exposure: number;
	turbidity: number;
	rayleigh: number;
	mie: number;
	mieG: number;
	fogDensity: number;
	fogHeight: number;
	haze: THREE.Color;
	sunHaze: THREE.Color;
	groundGlow: THREE.Color;
	shafts: number;
	/** bloom strength: restrained by day, neon-heavy at night */
	bloom: number;
}

const MOON = new THREE.Vector3().setFromSphericalCoords( 1, THREE.MathUtils.degToRad( 90 - 36 ), THREE.MathUtils.degToRad( 145 ) );

/** Evaluate every lighting parameter for a given hour. Pure function of `hour`. */
export function evalTod( hour: number, out?: TodState ): TodState {

	const h = ( ( hour % 24 ) + 24 ) % 24;
	// sun path: rises ~6:15, sets ~18:45, peaks at 48°; azimuth swings so sunset sits in -Z (down the main avenue)
	const elev = 48 * Math.sin( Math.PI * ( h - 6.3 ) / 12.6 );
	const az = ( h - 18.42 ) / 12 * 180 + 3.5;
	const sunDir = new THREE.Vector3().setFromSphericalCoords( 1, THREE.MathUtils.degToRad( 90 - elev ), THREE.MathUtils.degToRad( 180 - az ) );

	const day = smooth( - 4, 10, elev ); // 0 at dusk-dark → 1 in proper daylight
	const golden = smooth( 22, 4, elev ) * smooth( - 3, 2, elev ); // peaks with a low sun
	const night = 1 - smooth( - 9, 1, elev );
	const lamps = 1 - smooth( - 3, 7, elev ); // street lamps flick on around sunset, full by dusk

	// key light: sun above the horizon, moon after dark (cross-fade around -2°..-6°)
	const sunW = smooth( - 3, 1.5, elev );
	const keyDir = sunW > 0.02 ? sunDir.clone() : MOON.clone();
	const sunCol = new THREE.Color().setRGB( 1.0, lerp( 0.96, 0.6, golden ), lerp( 0.9, 0.32, golden ) );
	const moonCol = new THREE.Color( 0.55, 0.68, 1.0 );
	const keyColor = sunW > 0.02 ? sunCol : moonCol;
	const keyIntensity = sunW > 0.02 ? lerp( 2.2, 5.2, smooth( 0, 30, elev ) ) * sunW : 0.32 * night;

	const s: TodState = out ?? ( {} as TodState );
	Object.assign( s, {
		hour: h,
		sunElev: elev,
		sunDir,
		keyDir,
		keyColor,
		keyIntensity,
		night,
		lamps,
		envIntensity: lerp( 0.55, 0.95, day ) * lerp( 1, 0.8, golden ) + night * 0.18,
		hemiIntensity: lerp( 0.05, 0.0, day ) + night * 0.16,
		exposure: lerp( lerp( 0.62, 0.72, golden ), 0.95, night ), // night: exposed for the lit city (bloom no longer fakes the light)
		turbidity: lerp( 2.2, 3.4, golden ),
		rayleigh: lerp( 1.0, 2.4, golden ) + night * 1.5,
		mie: lerp( 0.0035, 0.005, golden ),
		mieG: lerp( 0.82, 0.9, golden ),
		fogDensity: lerp( 0.000095, 0.0002, golden ) + night * 0.00032,
		fogHeight: lerp( 0.0006, 0.0016, golden ) + night * 0.0042, // street-level mist that the signs glow through
		haze: new THREE.Color().setRGB(
			lerp( lerp( 0.36, 0.5, golden ), 0.016, night ), // night haze: city glow scattered in the mist (deep blue)
			lerp( lerp( 0.48, 0.46, golden ), 0.03, night ),
			lerp( lerp( 0.7, 0.42, golden ), 0.068, night ) ),
		sunHaze: new THREE.Color().setRGB( 1.0, lerp( 0.85, 0.55, golden ), lerp( 0.7, 0.28, golden ) ).multiplyScalar( lerp( 0.3, 0.6, golden ) * sunW ),
		// what glass reflects from below: warm ground by day, a cold dark-blue street glow at night (a warm
		// night value made every curtain wall read as beige stripes when seen from the street)
		groundGlow: new THREE.Color().setRGB( lerp( 0.16, 0.014, night ), lerp( 0.14, 0.02, night ), lerp( 0.12, 0.036, night ) ),
		shafts: lerp( 0.25, 0.75, golden ) * sunW,
		bloom: lerp( 0.08, 0.14, night )
	} );
	return s;

}

/** Clock that eases between presets (always forward in time) or runs the live cycle. */
export class TodClock {

	hour: number;
	mode: TodMode;
	private target: number | null = null;
	/** game-hours per real second in cycle mode (24 h in 24 min) */
	cycleRate = 1 / 60;

	constructor( mode: TodMode ) {

		this.mode = mode;
		this.hour = mode === 'cycle' ? TOD_HOURS.sunset - 0.6 : TOD_HOURS[ mode ];

	}

	setMode( mode: TodMode, instant = false ) {

		this.mode = mode;
		if ( mode === 'cycle' ) { this.target = null; return; }
		const t = TOD_HOURS[ mode ];
		if ( instant ) { this.hour = t; this.target = null; return; }
		this.target = t;

	}

	/** Advance; returns true while the hour is changing. */
	tick( dt: number ) {

		if ( this.mode === 'cycle' ) {

			// night runs at half speed and day a little faster: ~2/3 of real time is spent after dark
			const night = this.hour >= 19.5 || this.hour < 5.5;
			this.hour = ( this.hour + dt * this.cycleRate * ( night ? 0.5 : 1.3 ) ) % 24;
			return true;

		}
		if ( this.target === null ) return false;
		let d = ( this.target - this.hour + 24 ) % 24; // forward distance
		if ( d < 1e-3 ) { this.hour = this.target; this.target = null; return true; }
		const step = Math.max( 0.6, d * 1.6 ) * dt; // ~3-4 s transitions
		if ( step >= d ) { this.hour = this.target; this.target = null; } else this.hour = ( this.hour + step ) % 24;
		return true;

	}

}

/** Push a state into the shared uniforms and the legacy shared vectors (sunDirection / SUN_COLOR). */
export function applyTodGlobals( s: TodState ) {

	todU.night.value = s.night;
	todU.lamps.value = s.lamps;
	( todU.keyColor.value as THREE.Color ).copy( s.keyColor );
	sunDirection.copy( s.sunDir );
	SUN_COLOR.copy( s.keyColor );

}
