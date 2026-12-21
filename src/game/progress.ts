/**
 * Player progression: XP → pilot level, credits, unlocked cars, best mission results,
 * achievements and lifetime stats. Saved to localStorage (falls back to memory if blocked).
 */
import type { CarId } from './vehicle';

export const LEVEL_XP = [ 0, 350, 900, 1700, 2800, 4200, 6000, 8200, 11000, 14500 ]; // level 1..10

export interface MissionResult { stars: number; time: number }

export interface Progress {
	xp: number;
	credits: number;
	car: CarId;
	paint: number;
	results: Record<string, MissionResult>;
	achievements: Record<string, number>; // id → unlock timestamp
	stats: { distance: number; topSpeed: number; maxAlt: number; missions: number; nearMisses: number; flightTime: number; axisRun: number };
}

const KEY = 'skyline-golden-hour:progress:v1';
const fresh = (): Progress => ( {
	xp: 0, credits: 0, car: 'skycar', paint: 0x101214, results: {}, achievements: {},
	stats: { distance: 0, topSpeed: 0, maxAlt: 0, missions: 0, nearMisses: 0, flightTime: 0, axisRun: 0 }
} );

function load(): Progress {

	try {

		const raw = localStorage.getItem( KEY );
		if ( raw ) {

			const p = JSON.parse( raw ), f = fresh();
			const out: Progress = { ...f, ...p, stats: { ...f.stats, ...p.stats } };
			// a number saved as NaN comes back as null: fall back to the default instead of crashing the HUD
			for ( const k of [ 'xp', 'credits', 'paint' ] as const ) if ( ! Number.isFinite( out[ k ] ) ) out[ k ] = f[ k ];
			for ( const k of Object.keys( f.stats ) as ( keyof Progress[ 'stats' ] )[] ) if ( ! Number.isFinite( out.stats[ k ] ) ) out.stats[ k ] = f.stats[ k ];
			return out;

		}

	} catch ( e ) { /* sandboxed storage */ }

	return fresh();

}

export const progress: Progress = load();
let saveTimer = 0;
export function save( now = false ) {

	const write = () => { try { localStorage.setItem( KEY, JSON.stringify( progress ) ); } catch ( e ) { /* ignore */ } };
	clearTimeout( saveTimer );
	if ( now ) write(); else saveTimer = window.setTimeout( write, 800 );

}

export function resetProgress() { Object.assign( progress, fresh() ); save( true ); }

export function level( xp = progress.xp ) {

	let l = 1;
	for ( let i = 0; i < LEVEL_XP.length; i ++ ) if ( xp >= LEVEL_XP[ i ] ) l = i + 1;
	return l;

}

export function levelProgress() {

	const l = level();
	if ( l >= LEVEL_XP.length ) return 1;
	const a = LEVEL_XP[ l - 1 ], b = LEVEL_XP[ l ];
	return ( progress.xp - a ) / ( b - a );

}

// ------------------------------------------------------------------ achievements

export interface Achievement { id: string; title: string; text: string; icon: string }

export const ACHIEVEMENTS: Achievement[] = [
	{ id: 'liftoff', title: 'Liftoff', text: 'Board your car and leave the ground.', icon: '⬆' },
	{ id: 'v300', title: 'Redline', text: 'Hit 300 km/h.', icon: '➶' },
	{ id: 'v420', title: 'Ludicrous Speed', text: 'Hit 420 km/h on boost.', icon: '⚡' },
	{ id: 'alt500', title: 'Cloud Nine', text: 'Climb 500 m above the streets.', icon: '☁' },
	{ id: 'canyon', title: 'Down to Earth', text: 'Fly below 15 m over the streets at speed.', icon: '▼' },
	{ id: 'axis', title: 'Sunchaser', text: 'Fly 1.5 km up the Central Axis toward the sun.', icon: '☀' },
	{ id: 'nearmiss', title: 'Close Shave', text: 'Skim within 4 m of a building at 200+ km/h.', icon: '✦' },
	{ id: 'mission1', title: 'On the Clock', text: 'Complete your first mission.', icon: '✓' },
	{ id: 'gold', title: 'Threading the Needle', text: 'Earn gold on any mission.', icon: '★' },
	{ id: 'careful', title: 'Handle With Care', text: 'Finish a delivery without a scratch.', icon: '◆' },
	{ id: 'chase', title: 'Rogue Down', text: 'Win a pursuit mission.', icon: '◎' },
	{ id: 'lvl5', title: 'Veteran Pilot', text: 'Reach pilot level 5.', icon: 'V' },
	{ id: 'lvl10', title: 'Sky Legend', text: 'Reach pilot level 10.', icon: 'X' },
	{ id: 'garage', title: 'Collector', text: 'Unlock every car.', icon: '⌂' },
	{ id: 'long', title: 'Long Haul', text: 'Fly 50 km in total.', icon: '∞' }
];

type Listener = ( a: Achievement ) => void;
const listeners: Listener[] = [];
export function onAchievement( fn: Listener ) { listeners.push( fn ); }

export function unlock( id: string ) {

	if ( progress.achievements[ id ] ) return;
	const a = ACHIEVEMENTS.find( ( x ) => x.id === id );
	if ( ! a ) return;
	progress.achievements[ id ] = Date.now();
	save();
	listeners.forEach( ( fn ) => fn( a ) );

}

/** Grant XP/credits; returns levels gained. */
export function reward( xp: number, credits: number ) {

	const before = level();
	progress.xp += xp; progress.credits += credits;
	const after = level();
	if ( after >= 5 ) unlock( 'lvl5' );
	if ( after >= 10 ) unlock( 'lvl10' );
	if ( after >= 4 ) unlock( 'garage' );
	save();
	return after - before;

}
