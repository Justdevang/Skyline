/**
 * Daily job board. Each day gets a fresh, seeded set of jobs across the four careers; pay and
 * difficulty scale with your rank in that career. Jobs reuse the mission runner (rings /
 * delivery / chase), so they get start lines, checkpoints, the waypoint and the minimap.
 */
import type { MissionDef } from '../game/missions';
import { pads } from '../world/layout';
import { mulberry } from '../materials/hologram';
import { life, rankOf, CAREERS, type Career } from './life';

export interface Job { def: MissionDef; career: Career; client: string; pay: number; repGain: number; tag?: string }

const ITEMS = [ 'a crate of fresh mangoes', 'a server blade', 'wedding flowers', 'a prototype drone', 'concert tickets', 'a birthday cake', 'replacement lift coils', 'a signed contract', 'six hot pizzas', 'a vintage vinyl record', 'lab samples', 'a lost cat (in a carrier)' ];
const SENDERS = [ 'Mirae Foods', 'Orbit Labs', 'Bloom & Co.', 'Helix Robotics', 'Static Records', 'Lumen Bakery', 'Vantage Legal', 'Noodle Bar 88', 'Prism Arcade', 'Atlas Medical' ];
const PAX = [ 'Ishaan, a nervous intern', 'Mrs. Okoye and her very large hat', 'two tourists who want photos', 'a DJ late for his set', 'a chef carrying a soup pot', 'a jogger who gave up', 'an executive on three calls', 'a kid going to the science fair' ];
const PERPS = [ 'a stolen hover-bike', 'a joyriding taxi', 'an unlicensed drone', 'a speeding delivery van', 'a getaway car' ];

/** Jobs for a given day (deterministic, so the board doesn't change on reload). */
export function jobsForDay( day = life.day ): Job[] {

	const r = mulberry( 1000 + day * 37 );
	const pick = <T>( a: T[] ) => a[ Math.floor( r() * a.length ) ];
	const pad = () => Math.floor( r() * Math.max( 1, pads.length ) );
	const out: Job[] = [];
	const careers: Career[] = [ 'courier', 'taxi', 'courier', 'racer', 'patrol', 'taxi' ];
	careers.forEach( ( career, k ) => {

		const rank = rankOf( career );
		const mult = 1 + rank * 0.25;
		const id = `job-d${day}-${k}`;
		const seed = day * 100 + k * 7 + 3;
		const label = `${CAREERS[ career ].company} · Job`;
		let def: MissionDef, client: string, pay: number, tag: string | undefined;
		if ( career === 'courier' ) {

			let a = pad(), b = pad(); if ( b === a ) b = ( a + 3 ) % Math.max( 2, pads.length );
			const fragile = r() < 0.3;
			const item = pick( ITEMS );
			client = pick( SENDERS );
			pay = Math.round( ( 150 + r() * 120 ) * mult * ( fragile ? 1.4 : 1 ) );
			tag = fragile ? 'Fragile' : undefined;
			def = { id, chapter: 0, label, career, job: id, title: `Deliver ${item}`, brief: `${client} needs ${item} delivered${fragile ? '. Fragile: any hit halves the pay' : ''}.`, type: 'delivery', seed, pickup: a, drop: b, fragile, time: 170 - rank * 8, gold: 70, silver: 105, xp: 120 + rank * 30, credits: pay };

		} else if ( career === 'taxi' ) {

			let a = pad(), b = pad(); if ( b === a ) b = ( a + 5 ) % Math.max( 2, pads.length );
			client = pick( PAX );
			pay = Math.round( ( 170 + r() * 110 ) * mult );
			tag = 'Tips for speed';
			def = { id, chapter: 0, label, career, job: id, title: 'Sky taxi fare', brief: `Pick up ${client} and fly them across the city. A smooth ride earns tips.`, type: 'delivery', seed, pickup: a, drop: b, fragile: r() < 0.5, time: 150 - rank * 8, gold: 62, silver: 95, xp: 130 + rank * 30, credits: pay };

		} else if ( career === 'racer' ) {

			const rings = 10 + Math.floor( r() * 6 ) + rank * 2;
			const low = r() < 0.5;
			client = 'Night League';
			pay = Math.round( ( 240 + r() * 140 ) * mult );
			tag = low ? 'Canyon' : 'High lanes';
			def = { id, chapter: 0, label, career, job: id, title: low ? 'Canyon time trial' : 'Skyline time trial', brief: `${rings} rings ${low ? 'low between the towers' : 'through the upper lanes'}. Beat the gold time for a bonus.`, type: 'rings', seed, rings, altMin: low ? - 150 : 20, altMax: low ? - 60 : 160, time: 40 + rings * 8, gold: 18 + rings * 4, silver: 28 + rings * 5, xp: 150 + rank * 40, credits: pay };

		} else {

			client = 'Halcyon Patrol';
			const perp = pick( PERPS );
			pay = Math.round( ( 300 + r() * 160 ) * mult );
			tag = 'Bounty';
			def = { id, chapter: 0, label, career, job: id, title: `Bounty: ${perp}`, brief: `Stay within scan range of ${perp} until the ID scan completes.`, type: 'chase', seed, altMin: - 80, altMax: 80, targetSpeed: 30 + rank * 5 + r() * 6, scanTime: 10 + rank, time: 130, gold: 50, silver: 85, xp: 170 + rank * 40, credits: pay };

		}

		out.push( { def, career, client, pay, repGain: 40 + rank * 10, tag } );

	} );
	return out;

}
