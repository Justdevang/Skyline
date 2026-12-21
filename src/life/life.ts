/**
 * Daily life in Halcyon: days, wallet, rent, homes, careers, story progress, inbox.
 * Saved separately from pilot progress (XP / cars / achievements live in game/progress.ts).
 */
import { progress, save as saveProgress } from '../game/progress';

export type Career = 'courier' | 'taxi' | 'racer' | 'patrol';
export type HomeId = 'pod' | 'flat' | 'penthouse';

export const HOMES: Record<HomeId, { name: string; area: string; rent: number; cost: number; minDay: number; blurb: string }> = {
	pod: { name: 'Pod 7B', area: 'Lowline', rent: 40, cost: 0, minDay: 1, blurb: 'Nine square metres, a bed that folds into the wall, and a window full of traffic.' },
	flat: { name: 'Flat 22', area: 'Meridian Heights', rent: 130, cost: 2500, minDay: 3, blurb: 'A real kitchen, a balcony and a view over the canyons.' },
	penthouse: { name: 'The Aurelia Penthouse', area: 'Crown District', rent: 380, cost: 12000, minDay: 6, blurb: 'Glass on three sides, a private landing pad, and the whole skyline at your feet.' }
};

export const CAREERS: Record<Career, { name: string; company: string; ranks: string[]; color: string }> = {
	courier: { name: 'Courier', company: 'Kestrel Courier', ranks: [ 'Rookie Runner', 'Runner', 'Senior Courier', 'Express Ace', 'Kestrel Legend' ], color: '#3fe0ff' },
	taxi: { name: 'Sky Taxi', company: 'Halcyon Cabs', ranks: [ 'New Driver', 'Cabbie', 'Five-Star Pilot', 'Night Owl', 'City Icon' ], color: '#ffb547' },
	racer: { name: 'Racer', company: 'Night League', ranks: [ 'Amateur', 'Contender', 'Pro', 'Champion', 'Legend' ], color: '#ff4d4f' },
	patrol: { name: 'Patrol', company: 'Halcyon Patrol', ranks: [ 'Volunteer', 'Officer', 'Sergeant', 'Hunter', 'Guardian' ], color: '#c58bff' }
};
export const RANK_REP = [ 0, 150, 450, 1000, 2000 ];

export interface InboxItem { id: string; from: string; text: string; day: number; read: boolean }
export interface LifeState {
	v: 1;
	started: boolean;
	day: number;
	hour: number; // saved time of day
	home: HomeId;
	owned: HomeId[];
	rentOwed: number;
	rep: Record<Career, number>;
	story: Record<string, 'done' | 'later'>;
	flags: Record<string, boolean>;
	jobsDone: string[]; // job ids completed today
	jobsTotal: number;
	inbox: InboxItem[];
	earnedToday: number;
}

const KEY = 'skyline:life:v1';
const fresh = (): LifeState => ( {
	v: 1, started: false, day: 1, hour: 8, home: 'pod', owned: [ 'pod' ], rentOwed: 0,
	rep: { courier: 0, taxi: 0, racer: 0, patrol: 0 }, story: {}, flags: {}, jobsDone: [], jobsTotal: 0, inbox: [], earnedToday: 0
} );

function load(): LifeState {

	try {

		const s = JSON.parse( localStorage.getItem( KEY ) || 'null' );
		if ( s && s.v === 1 ) return { ...fresh(), ...s, rep: { ...fresh().rep, ...s.rep } };

	} catch { /* storage unavailable */ }
	return fresh();

}

export const life: LifeState = load();

let saveTimer = 0;
export function saveLife( now = false ) {

	const write = () => { try { localStorage.setItem( KEY, JSON.stringify( life ) ); } catch { /* full / blocked */ } };
	if ( now ) { clearTimeout( saveTimer ); write(); saveProgress( true ); return; }
	clearTimeout( saveTimer );
	saveTimer = window.setTimeout( write, 600 );

}

export function resetLife() { Object.assign( life, fresh() ); saveLife( true ); }

export const credits = () => progress.credits;
export function pay( n: number ) { progress.credits += n; life.earnedToday += Math.max( 0, n ); saveLife(); }
export function spend( n: number ) { if ( progress.credits < n ) return false; progress.credits -= n; saveLife(); return true; }

export function rankOf( c: Career ) {

	const r = life.rep[ c ];
	let k = 0;
	for ( let i = 0; i < RANK_REP.length; i ++ ) if ( r >= RANK_REP[ i ] ) k = i;
	return k;

}

export function rankProgress( c: Career ) {

	const k = rankOf( c );
	if ( k >= RANK_REP.length - 1 ) return 1;
	return ( life.rep[ c ] - RANK_REP[ k ] ) / ( RANK_REP[ k + 1 ] - RANK_REP[ k ] );

}

/** Add reputation; returns true if it ranked up. */
export function addRep( c: Career, n: number ) {

	const before = rankOf( c );
	life.rep[ c ] += n;
	saveLife();
	return rankOf( c ) > before;

}

export function message( id: string, from: string, text: string ) {

	if ( life.inbox.some( ( m ) => m.id === id ) ) return false;
	life.inbox.unshift( { id, from, text, day: life.day, read: false } );
	if ( life.inbox.length > 60 ) life.inbox.length = 60;
	saveLife();
	return true;

}

export const unread = () => life.inbox.filter( ( m ) => ! m.read ).length;

/**
 * Sleep: pay rent (debt carries over, never game-over), start the next day at 07:30.
 * Returns a summary for the "new day" card.
 */
export function sleep() {

	const rent = HOMES[ life.home ].rent + life.rentOwed;
	let paid = 0;
	if ( progress.credits >= rent ) { progress.credits -= rent; paid = rent; life.rentOwed = 0; }
	else { paid = progress.credits; life.rentOwed = rent - progress.credits; progress.credits = 0; }
	const summary = { day: life.day, earned: life.earnedToday, jobs: life.jobsDone.length, rent: paid, owed: life.rentOwed };
	life.day ++;
	life.hour = 7.5;
	life.jobsDone = [];
	life.earnedToday = 0;
	saveLife( true );
	return summary;

}
