/**
 * Global, persisted user settings + quality presets.
 * Presets scale the expensive parts of the frame: render scale, shadow maps,
 * SSR / GTAO / god-ray sample counts and particle budgets.
 */

export type QualityName = 'low' | 'medium' | 'high' | 'ultra';

export interface QualityPreset {
	renderScale: number; // internal scene resolution relative to the native output (temporal upscaling)
	maxPixelRatio: number;
	shadowMapSize: number;
	cascades: number;
	ssr: boolean;
	ssrQuality: number; // 0..1
	ao: boolean;
	godraySamples: number;
	steamPerVent: number;
	bloom: boolean;
	lensflare: boolean;
	probeRes: number; // light-probe grid density factor
	cityDensity: number; // 0..1 fraction of distant towers kept
}

export const PRESETS: Record<QualityName, QualityPreset> = {
	low: { renderScale: 0.8, maxPixelRatio: 1, shadowMapSize: 1024, cascades: 2, ssr: false, ssrQuality: 0.3, ao: false, godraySamples: 24, steamPerVent: 14, bloom: true, lensflare: false, probeRes: 1, cityDensity: 0.55 },
	medium: { renderScale: 0.72, maxPixelRatio: 1, shadowMapSize: 2048, cascades: 2, ssr: true, ssrQuality: 0.35, ao: true, godraySamples: 32, steamPerVent: 22, bloom: true, lensflare: true, probeRes: 1, cityDensity: 0.75 },
	// High caps the native output at 1.5x like Medium: shafts, bloom, flare, motion blur and CAS run at output
	// resolution, and at 2x (2880x1514 on a 14" Retina) they doubled the frame time on an M4 (31 ms → 16.7 ms at 1.5x)
	high: { renderScale: 0.75, maxPixelRatio: 1, shadowMapSize: 2048, cascades: 3, ssr: true, ssrQuality: 0.5, ao: true, godraySamples: 48, steamPerVent: 30, bloom: true, lensflare: true, probeRes: 2, cityDensity: 1.0 },
	ultra: { renderScale: 0.9, maxPixelRatio: 2, shadowMapSize: 4096, cascades: 4, ssr: true, ssrQuality: 0.8, ao: true, godraySamples: 64, steamPerVent: 40, bloom: true, lensflare: true, probeRes: 2, cityDensity: 1.0 }
};

export interface UserSettings {
	quality: QualityName | null; // null = auto-pick via benchmark
	fov: number; // vertical degrees
	sensitivity: number;
	motionBlur: boolean;
	grain: boolean;
	showFps: boolean;
	volume: number;
	timeMode: 'day' | 'sunset' | 'night' | 'cycle';
	/** false once the player picks a graphics preset by hand (stops automatic downgrades) */
	qualityAuto: boolean;
}

const KEY = 'skyline-golden-hour:settings:v2';

const DEFAULTS: UserSettings = { quality: null, fov: 38, sensitivity: 1, motionBlur: true, grain: true, showFps: false, volume: 0.7, timeMode: 'night', qualityAuto: true };

function load(): UserSettings {

	try {

		const raw = localStorage.getItem( KEY );
		if ( raw ) {

			const saved = JSON.parse( raw );
			// the city's look is now built around night: move players who never chose a time once
			if ( ! localStorage.getItem( KEY + ':night' ) ) { localStorage.setItem( KEY + ':night', '1' ); if ( saved.timeMode === 'day' ) saved.timeMode = 'night'; }
			return { ...DEFAULTS, ...saved };

		}

	} catch ( e ) { /* storage may be unavailable (sandboxed iframe) */ }

	return { ...DEFAULTS };

}

export const settings: UserSettings = load();

export function saveSettings() {

	try { localStorage.setItem( KEY, JSON.stringify( settings ) ); } catch ( e ) { /* ignore */ }

}

/** Small event bus so systems can react to settings changes. */
type Listener = ( key: keyof UserSettings ) => void;
const listeners: Listener[] = [];
export function onSettingsChange( fn: Listener ) { listeners.push( fn ); }
export function setSetting<K extends keyof UserSettings>( key: K, value: UserSettings[ K ] ) {

	settings[ key ] = value;
	saveSettings();
	listeners.forEach( ( fn ) => fn( key ) );

}
