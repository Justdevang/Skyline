/**
 * Missions: the story campaign (MISSIONS, built from game/ops.ts objectives) grouped into five chapters ("levels"), plus the runtime that
 * spawns their 3D markers, tracks objectives, timers and stars.
 *
 *  rings    – fly through a chain of holo-rings in order (routes follow the street grid, so they
 *             thread between real towers; canyon variants dive down between the buildings)
 *  delivery – land on a pickup pad, then a drop-off pad across town (optionally "fragile")
 *  chase    – keep a fleeing rogue car inside scan range until the scan bar fills
 */
import * as THREE from 'three/webgpu';
import { color, time, sin, float, uv, vec4, smoothstep, abs, mix } from 'three/tsl';
import { GRID, STREET_Y, pads, lowPads, highwayPts, type Pad } from '../world/layout';
import { mulberry } from '../materials/hologram';
import { buildCarGroup } from './carModels';
import { propWarmup } from './props';
import type { Vehicle } from './vehicle';
import { Operation, type Step, type Where, type MissionCtx } from './ops';

export type MissionType = 'rings' | 'delivery' | 'chase' | 'op';

export interface MissionDef {
	id: string; chapter: number; title: string; brief: string; type: MissionType; seed: number;
	/** arcade run: endless rings against a clock that each ring tops up; ends with a score */
	arcade?: boolean;
	rings?: number; altMin?: number; altMax?: number; // rings / chase route (y in world units)
	pickup?: number; drop?: number; fragile?: boolean; // delivery pad indices
	/** first job: on-screen key prompts, and the car eases off before the pad and before walls */
	coach?: boolean;
	/** street level: deliveries use the low-rise rooftop pads between the towers */
	low?: boolean;
	targetSpeed?: number; scanTime?: number; // chase
	time: number; gold: number; silver: number; xp: number; credits: number;
	/** life-mode metadata: panel eyebrow, career that gets the reputation, job / story ids */
	label?: string; career?: 'courier' | 'taxi' | 'racer' | 'patrol'; job?: string; story?: string;
	/** story operation: a chain of objectives (game/ops.ts); `start` is where the car waits (landed on a pad / street, or airborne near it) */
	steps?: Step[]; start?: { at: Where; landed?: boolean };
}

export const CHAPTERS = [
	{ n: 1, title: 'Rookie Runs', text: 'Your first days at Kestrel Courier.' },
	{ n: 2, title: 'Courier', text: 'Aurex wants Kestrel\'s contracts.' },
	{ n: 3, title: 'Street Canyon', text: 'Parcels go missing. The Night League calls.' },
	{ n: 4, title: 'Interceptor', text: 'Aurex stops playing fair.' },
	{ n: 5, title: 'Sky Legend', text: 'Take Hale down. Win the Grand Prix.' }
];

const AUREX = 0xe6e8eb, OBSIDIAN = 0x0b0c0e, GRAPHITE = 0x3a3e44, SILVER = 0xb7bcc2;

/**
 * The story campaign: Kestrel Courier (Nova Reyes) against Aurex Logistics (Victor Hale).
 * Every mission is a chain of different objectives (see game/ops.ts); no two play the same.
 */
export const MISSIONS: MissionDef[] = [
	// One short radio line per step; the HUD line under the title always says exactly what to do next.
	// ---------------- Chapter 1 · Rookie Runs
	{ id: 'op1', chapter: 1, type: 'op', title: 'First Lift', seed: 1, time: 540, gold: 290, silver: 400, xp: 220, credits: 150,
		brief: 'Your first day at Kestrel: fly, land, drive, and fly again.',
		start: { at: { home: true }, landed: true },
		steps: [
			{ do: 'go', to: { pad: 'Meridian One' }, land: true, say: [ [ 'nova', 'Morning, rookie. Q lifts off, W flies, E sets you down. Land on Meridian One.' ] ] },
			{ do: 'go', to: { street: 'Kessel Market' }, ground: true, radius: 20, say: [ [ 'nova', 'Now drop to the street with E and drive to Kessel Market.' ] ] },
			{ do: 'rings', count: 4, altMin: 20, altMax: 60, seed: 11, say: [ [ 'nova', 'Lift off with Q and fly the practice rings.' ] ] },
			{ do: 'go', to: { home: true }, land: true, say: [ [ 'nova', 'Bring it home. Welcome to Kestrel.' ] ] }
		] },
	{ id: 'op2', chapter: 1, type: 'op', title: 'Lunch Rush', seed: 2, time: 420, gold: 210, silver: 290, xp: 240, credits: 180,
		brief: 'Noodles from Dockside Noodle Bar to Meridian One, before they go cold.',
		start: { at: { pad: 'Halcyon Tower' } },
		steps: [
			{ do: 'go', to: { pad: 'Dockside Noodle Bar' }, land: true, say: [ [ 'nova', 'Order ready at Dockside Noodle Bar. Land on their roof.' ] ] },
			{ do: 'foot', to: { roof: 'Dockside Noodle Bar' }, action: 'Collect the order', take: 'noodles', site: 'kitchen', say: [ [ 'nova', 'Step out (F) and grab the bag off the counter.' ] ] },
			{ do: 'board', cargo: { kind: 'hot', name: 'noodles' }, say: [ [ 'nova', 'Back in the car. They cool slowly, so no rush.' ] ] },
			{ do: 'go', to: { pad: 'Meridian One' }, land: true },
			{ do: 'foot', to: { roof: 'Meridian One' }, action: 'Hand over the order', drop: true, site: 'office', say: [ [ 'nova', 'Leave it on the bench by the stair door.' ] ] }
		] },
	// ---------------- Chapter 2 · Courier
	{ id: 'op3', chapter: 2, type: 'op', title: 'Reactor Coupling', seed: 3, time: 420, gold: 210, silver: 290, xp: 300, credits: 260,
		brief: 'Carry a reactor coupling from Ferro Works to Saltline Garage.',
		start: { at: { street: 'Ferro Works' }, landed: true },
		steps: [
			{ do: 'foot', to: { kerb: 'Ferro Works' }, action: 'Load the coupling', take: 'coupling', site: 'industrial', say: [ [ 'nova', 'The coupling is on the pallet by the cones. Step out (F) and grab it.' ] ] },
			{ do: 'board', cargo: { kind: 'fragile', name: 'coupling' } },
			{ do: 'go', to: { street: 'Saltline Garage' }, ground: true, radius: 20, say: [ [ 'nova', 'Saltline Garage. Fly or drive, just park out front.' ] ] },
			{ do: 'foot', to: { kerb: 'Saltline Garage' }, action: 'Unload the coupling', drop: true, site: 'garage', say: [ [ 'nova', 'Set it on the empty pallet.' ] ] }
		] },
	{ id: 'op4', chapter: 2, type: 'op', title: 'Organ Run', seed: 4, time: 460, gold: 240, silver: 320, xp: 340, credits: 380, fragile: true,
		brief: 'A donor kidney, Rowan Clinic to Atlas Medical. Keep it steady.',
		start: { at: { pad: 'Rowan Clinic' }, landed: true },
		steps: [
			{ do: 'foot', to: { roof: 'Rowan Clinic' }, action: 'Take the transport case', take: 'medcase', site: 'clinic', say: [ [ 'lena', 'Lena Sato, Atlas Medical. The case is on the trolley. Step out (F).' ] ] },
			{ do: 'board', cargo: { kind: 'fragile', name: 'transport case', maxKmh: 190 }, say: [ [ 'lena', 'Under 190 km/h, and try not to hit anything.' ] ] },
			{ do: 'go', to: { pad: 'Atlas Medical' }, land: true },
			{ do: 'foot', to: { roof: 'Atlas Medical' }, action: 'Hand over the case', drop: true, site: 'clinic', say: [ [ 'lena', 'Put it on our trolley. Thank you. Really.' ] ] }
		] },
	{ id: 'op5', chapter: 2, type: 'op', title: 'Contract War', seed: 5, time: 420, gold: 170, silver: 240, xp: 380, credits: 420,
		brief: 'First courier to land the bid at Solace Hub wins the contract.',
		start: { at: { pad: 'Halcyon Tower' } },
		steps: [
			{ do: 'go', to: { pad: 'Kurei Heights' }, land: true, say: [ [ 'nova', 'Our sealed bid is at Kurei Heights. Land there.' ] ] },
			{ do: 'race', to: { pad: 'Solace Hub' }, carry: 'folio', rival: { name: 'the Aurex courier', design: 'interceptor', paint: AUREX, from: { pad: 'Kurei Heights' }, to: { pad: 'Solace Hub' }, speed: 42 },
				say: [ [ 'nova', 'Aurex is racing you. Beat them to Solace Hub!' ] ] },
			{ do: 'foot', to: { roof: 'Solace Hub' }, action: 'Deliver the bid', drop: true, site: 'office', say: [ [ 'nova', 'Bench by the stair door. Go!' ] ] }
		] },
	// ---------------- Chapter 3 · Street Canyon
	{ id: 'op6', chapter: 3, type: 'op', title: 'Shadow', seed: 6, time: 540, gold: 320, silver: 430, xp: 440, credits: 480,
		brief: 'An Aurex van is doing a strange route. Follow it without being seen.',
		start: { at: { street: 'Kurei Heights' } },
		steps: [
			{ do: 'tail', actor: { name: 'the Aurex van', design: 'hauler', paint: AUREX, from: { street: 'Kurei Heights' }, to: { street: 'Marrow St Deli' }, speed: 17, ground: true }, near: 18, far: 240,
				say: [ [ 'nova', 'Follow that van. Not too close, not too far.' ] ] },
			{ do: 'scan', range: 90, seconds: 3, say: [ [ 'nova', 'It stopped. Point your camera at the van to scan it.' ] ] },
			{ do: 'evade', stars: 1, why: 'Aurex security reported a prowler', say: [ [ 'nova', 'Their security called the police. Lose them.' ] ] },
			{ do: 'go', to: { home: true }, land: true, say: [ [ 'nova', 'Come home. I\'m calling a lawyer.' ] ] }
		] },
	{ id: 'op7', chapter: 3, type: 'op', title: 'Blackout', seed: 7, time: 540, gold: 320, silver: 430, xp: 480, credits: 520,
		brief: 'Kai Vance runs the Night League. Kill the street lights, then race.',
		start: { at: { pad: 'Corvid Records' } },
		steps: [
			{ do: 'go', to: { street: 'Corvid Records' }, radius: 24, say: [ [ 'kai', 'Meet me on the street outside Corvid Records.' ] ] },
			{ do: 'smash', around: { street: 'Corvid Records' }, radius: 170, count: 4, say: [ [ 'kai', 'Knock down four street lights on this block. Hit them fast.' ] ] },
			{ do: 'evade', stars: 1, why: 'Vandalism: street lights destroyed', say: [ [ 'kai', 'Police. Lose them, then we race.' ] ] },
			{ do: 'rings', count: 8, altMin: - 157, altMax: - 135, seed: 73, rival: { name: 'Kai', speed: 31, design: 'interceptor', paint: OBSIDIAN }, say: [ [ 'kai', 'Eight rings at street level. Beat me.' ] ] }
		] },
	{ id: 'op8', chapter: 3, type: 'op', title: 'Scattered', seed: 8, time: 540, gold: 320, silver: 450, xp: 500, credits: 560,
		brief: 'A pilot\'s parcels fell on three rooftops. Collect them all.',
		start: { at: { pad: 'Halcyon Tower' } },
		steps: [
			{ do: 'collect', at: [ { pad: 'Lantern Lofts' }, { pad: 'Ember Bakery' }, { pad: 'Northgate Laundry' } ],
				say: [ [ 'nova', 'Three roofs, any order. Land next to each pile of parcels.' ] ] },
			{ do: 'go', to: { pad: 'Halcyon Post' }, land: true, say: [ [ 'nova', 'All three! Drop them at Halcyon Post.' ] ] }
		] },
	// ---------------- Chapter 4 · Interceptor
	{ id: 'op9', chapter: 4, type: 'op', title: 'Data Thief', seed: 9, time: 540, gold: 310, silver: 420, xp: 600, credits: 700,
		brief: 'An Aurex interceptor stole Kestrel\'s client list. Force it down and take the drive.',
		start: { at: { pad: 'Axiom Spire' } },
		steps: [
			{ do: 'takedown', hits: 2, actor: { name: 'the Aurex interceptor', design: 'interceptor', paint: AUREX, from: { pad: 'Axiom Spire' }, to: { pad: 'Prism Arcade' }, speed: 37, via: [ { street: 'Lumen Deck' }, { street: 'Solace Hub' } ] },
				say: [ [ 'nova', 'That interceptor has our client list. Ram it twice.' ] ] },
			{ do: 'go', to: { actor: true }, land: true, radius: 20, say: [ [ 'nova', 'It\'s down! Land next to it.' ] ] },
			{ do: 'foot', to: { actor: true }, action: 'Pull the data drive', hold: 1.2, take: 'drive', say: [ [ 'nova', 'Step out and pull the drive from the dash.' ] ] },
			{ do: 'board' },
			{ do: 'evade', stars: 1, why: 'Assault on an Aurex vehicle', say: [ [ 'hale', 'Theft of corporate property. Enjoy the police.' ] ] },
			{ do: 'go', to: { pad: 'Halcyon Tower' }, land: true, say: [ [ 'nova', 'Bring the drive to Halcyon Tower.' ] ] }
		] },
	{ id: 'op10', chapter: 4, type: 'op', title: 'Clear Skies', seed: 10, time: 600, gold: 360, silver: 490, xp: 640, credits: 760,
		brief: 'Escort Lena\'s air ambulance to Atlas Medical. Clear the blocked lane.',
		start: { at: { pad: 'Rowan Clinic' } },
		steps: [
			{ do: 'escort', range: 130, blockers: 1, actor: { name: 'ambulance', design: 'arrow', paint: SILVER, from: { pad: 'Rowan Clinic' }, to: { pad: 'Atlas Medical' }, speed: 22, alt: STREET_Y + 70 },
				say: [ [ 'lena', 'Stay with us. If a hauler blocks the lane, ram it aside.' ] ] },
			{ do: 'go', to: { pad: 'Atlas Medical' }, land: true, say: [ [ 'lena', 'We\'re down safe. Land beside us.' ] ] }
		] },
	// ---------------- Chapter 5 · Sky Legend
	{ id: 'op11', chapter: 5, type: 'op', title: 'Ghost Runner', seed: 11, time: 540, gold: 290, silver: 400, xp: 800, credits: 900,
		brief: 'Hale\'s pilot, the Ghost, carries the evidence. Scan it, then stop it.',
		start: { at: { pad: 'Zenith Labs' } },
		steps: [
			{ do: 'scan', range: 80, seconds: 5, actor: { name: 'the Ghost', design: 'interceptor', paint: OBSIDIAN, from: { pad: 'Zenith Labs' }, to: { pad: 'Cobalt Exchange' }, speed: 40, alt: STREET_Y + 45, via: [ { street: 'Lumen Deck' }, { street: 'Nova Arc' }, { street: 'Kessel Market' } ] },
				say: [ [ 'nova', 'Keep the black interceptor in your camera until the scan fills.' ] ] },
			{ do: 'takedown', hits: 2, say: [ [ 'nova', 'Scan done. Ram it twice to force it down.' ] ] },
			{ do: 'go', to: { actor: true }, land: true, radius: 20, say: [ [ 'nova', 'It\'s down. Land next to it.' ] ] },
			{ do: 'foot', to: { actor: true }, action: 'Take the shipping logs', hold: 1.2, take: 'logs', say: [ [ 'nova', 'Grab the logs from the cockpit.' ] ] },
			{ do: 'board', say: [ [ 'hale', '…Ms Reyes. Perhaps we should talk.' ] ] }
		] },
	{ id: 'op12', chapter: 5, type: 'op', title: 'Golden Hour Grand Prix', seed: 12, time: 420, gold: 210, silver: 280, xp: 1200, credits: 3000,
		brief: 'Sixteen rings across the whole city. Kai is the favourite.',
		start: { at: { home: true } },
		steps: [
			{ do: 'rings', count: 16, altMin: - 120, altMax: 140, seed: 52, rival: { name: 'Kai', speed: 43, design: 'interceptor', paint: GRAPHITE },
				say: [ [ 'ada', 'The Golden Hour Grand Prix: sixteen rings, low and high. Go!' ] ] },
			{ do: 'go', to: { home: true }, land: true, say: [ [ 'nova', 'You won! Come home, champion.' ] ] }
		] }
];

/** Chapter n unlocks at pilot level n. */
export const chapterUnlocked = ( chapter: number, pilotLevel: number ) => pilotLevel >= chapter;

// ------------------------------------------------------------------ route generation

/** Random walk along the road grid starting near the hero block; points sit over road centre-lines. */
/** Arcade tuning */
export const ARCADE_START = 30, ARCADE_CRASH = 3, ARCADE_COMBO_WINDOW = 5;

/** An arcade run's definition: a fresh endless route every run. */
export function arcadeDef( seed = Math.floor( Math.random() * 1e6 ) ): MissionDef {

	return { id: 'arcade', chapter: 0, title: 'Arcade Run', brief: 'Rings add time. Chain them for a combo. Crashing costs 3 s.', type: 'rings', seed, rings: 300, altMin: - 120, altMax: 120, time: 1e9, gold: 0, silver: 0, xp: 0, credits: 0, arcade: true, label: 'Arcade' } as MissionDef;

}

export function gridRoute( seed: number, count: number, spacing: number, altMin: number, altMax: number ) {

	const r = mulberry( seed * 9973 );
	const P = GRID.pitch, O = GRID.offset;
	let x = O, z = - O; // intersection just NE of the hero block
	let dir = new THREE.Vector2( 0, - 1 ); // head north toward the sun first
	let alt = altMin + ( altMax - altMin ) * 0.5;
	const pts: THREE.Vector3[] = [];
	const xr = [ O + ( GRID.iMin - 1 ) * P, O + GRID.iMax * P ], zr = [ O + ( GRID.jMin - 1 ) * P, O + ( GRID.jMax - 1 ) * P ];
	let along = 0;
	while ( pts.length < count ) {

		x += dir.x * spacing; z += dir.y * spacing; along += spacing;
		alt = THREE.MathUtils.clamp( alt + ( r() - 0.5 ) * ( altMax - altMin ) * 0.55, altMin, altMax );
		const pt = new THREE.Vector3( x, alt, z );
		// hop over (or under) elevated highways and rails
		for ( const h of highwayPts ) if ( Math.abs( h.x - pt.x ) < 22 && Math.abs( h.z - pt.z ) < 22 && Math.abs( h.y - pt.y ) < 14 ) pt.y = h.y + ( h.y + 18 < altMax + 30 ? 18 : - 16 );
		pts.push( pt );
		// at intersections, maybe turn (never U-turn); stay inside the grid
		if ( along >= P - 1 ) {

			along = 0;
			const opts = [ dir.clone(), new THREE.Vector2( dir.y, - dir.x ), new THREE.Vector2( - dir.y, dir.x ) ]
				.filter( ( d ) => x + d.x * P > xr[ 0 ] && x + d.x * P < xr[ 1 ] && z + d.y * P > zr[ 0 ] && z + d.y * P < zr[ 1 ] );
			if ( opts.length ) dir = r() < 0.45 ? opts[ 0 ] : opts[ Math.floor( r() * opts.length ) ];

		}

	}

	return pts;

}

// ------------------------------------------------------------------ 3D markers

function ringMaterial( base: THREE.ColorRepresentation ) {

	const m = new THREE.MeshBasicNodeMaterial( { transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending } );
	const c = color( new THREE.Color( base ) );
	const pulse = sin( time.mul( 4 ) ).mul( 0.25 ).add( 1 );
	m.colorNode = vec4( c.mul( pulse ).mul( 3 ), 1 );
	return m;

}

function beamMaterial( base: THREE.ColorRepresentation ) {

	const m = new THREE.MeshBasicNodeMaterial( { transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending } );
	const fade = smoothstep( 1.0, 0.0, uv().y ).mul( smoothstep( 0.5, 0.0, abs( uv().x.sub( 0.5 ) ) ) );
	m.colorNode = vec4( color( new THREE.Color( base ) ).mul( 2.2 ), fade.mul( 0.55 ).mul( sin( time.mul( 3 ) ).mul( 0.2 ).add( 0.8 ) ) );
	return m;

}

export interface MissionState {
	def: MissionDef;
	elapsed: number;
	stage: number; // rings: next ring index · delivery: 0 pickup, 1 drop · chase: 0
	hold: number; // seconds held on a pad / scan progress
	target: THREE.Vector3; // current objective (for compass, minimap, arrow)
	targets: THREE.Vector3[]; // all ring positions (minimap)
	damaged: boolean;
	done: boolean;
	failed: string | null;
	status: string;
	/** coached missions: what to press now, as "KEY · what it does" */
	tip?: string;
	progress: number; // 0..1
	/** seconds of "3-2-1" left before the clock starts (car is held on the start line) */
	countdown: number;
	/** where a crash / T puts you back: the start line, then each checkpoint you clear */
	checkpoint: { pos: THREE.Vector3; yaw: number };
	/** metres to the current objective */
	distance: number;
	respawns: number;
	/** arcade: seconds left, score, current / best combo, time of the last ring */
	timeLeft: number; score: number; combo: number; bestCombo: number; lastRing: number;
	/** what the current objective looks like on the map (operations change it step by step) */
	kind?: 'rings' | 'delivery' | 'chase';
	/** story operations: index of the current objective */
	opStep?: number;
}

type Pose = { pos: THREE.Vector3; yaw: number };
/** Distance from a point to the nearest building (metres, capped). */
export type ClearanceFn = ( p: THREE.Vector3 ) => number;
const yawToward = ( d: THREE.Vector3 ) => Math.atan2( - d.x, - d.z ); // forward = (-sin yaw, 0, -cos yaw)

export class MissionRunner {

	group = new THREE.Group();
	state: MissionState | null = null;
	onComplete: ( s: MissionState, stars: number ) => void = () => {};
	onFail: ( s: MissionState, why: string ) => void = () => {};
	onCheckpoint: () => void = () => {};
	onRespawn: ( s: MissionState ) => void = () => {};
	onCountdown: ( n: number ) => void = () => {};
	clearance: ClearanceFn = () => 99;
	rings: THREE.Mesh[] = [];
	beam: THREE.Mesh;
	padMarker: THREE.Mesh;
	private rogue: THREE.Group | null = null;
	private route: THREE.CatmullRomCurve3 | null = null;
	private routeT = 0;
	matNext = ringMaterial( 0x37e8ff );
	matLater = ringMaterial( 0x1a5a70 );

	constructor( scene: THREE.Scene ) {

		scene.add( this.group );
		this.beam = new THREE.Mesh( new THREE.CylinderGeometry( 1, 1, 1, 24, 1, true ).translate( 0, 0.5, 0 ), beamMaterial( 0xffa840 ) );
		this.beam.visible = false;
		this.group.add( this.beam );
		this.padMarker = new THREE.Mesh( new THREE.TorusGeometry( 1, 0.06, 8, 64 ).rotateX( Math.PI / 2 ), ringMaterial( 0xffa840 ) );
		this.padMarker.visible = false;
		this.group.add( this.padMarker );

	}

	get active() { return !! this.state && ! this.state.done && ! this.state.failed; }

	/** the player's car, for markers (set each update) */
	carPos = new THREE.Vector3();
	/** the running story operation, if this mission is one */
	op: Operation | null = null;
	ctx: MissionCtx | null = null;
	get policeOn() { return !! this.op?.policeOn && this.active; }
	get allowFoot() { return !! this.op?.allowFoot && this.active; }
	noteBreak( at: THREE.Vector3 ) { this.op?.noteBreak( at ); }
	/** fail the running mission from outside (busted, quit) */
	abort( why: string ) { if ( this.active ) this.fail( why ); }

	private warm: THREE.Object3D[] = [];
	/** Shader warm-up: show one of every mission object so pipelines compile during loading. */
	warmup( on: boolean ) {

		if ( on ) {

			const geo = new THREE.TorusGeometry( 9, 0.45, 10, 56 );
			this.warm = [ new THREE.Mesh( geo, this.matNext ), new THREE.Mesh( geo, this.matLater ), buildCarGroup( 'interceptor', 0x0b0c0e ), buildCarGroup( 'arrow', 0x0b0c0e ),
				new THREE.Mesh( new THREE.SphereGeometry( 0.25, 10, 8 ), ringMaterial( 0xff3030 ) ), ...propWarmup() ];
			this.warm.forEach( ( o, i ) => { o.position.set( i * 12, - 400, 0 ); o.traverse( ( c ) => { c.frustumCulled = false; } ); this.group.add( o ); } );
			this.beam.visible = this.padMarker.visible = true;

		} else {

			this.warm.forEach( ( o ) => this.group.remove( o ) );
			this.warm = [];
			this.beam.visible = this.padMarker.visible = false;

		}

	}
	/** true while the car is held on the start line / after a respawn */
	get frozen() { return this.active && this.state!.countdown > 0; }

	/** A safe pose `back` metres behind `from` (relative to the heading toward `toward`), clear of buildings. */
	launchPose( from: THREE.Vector3, toward: THREE.Vector3, back: number ): Pose {

		const d = toward.clone().sub( from ).setY( 0 );
		if ( d.lengthSq() < 1 ) d.set( 0, 0, - 1 );
		d.normalize();
		for ( const b of [ back, back * 0.6, back * 0.3, 0 ] ) {

			const p = from.clone().addScaledVector( d, - b );
			if ( this.clearance( p ) > 7 ) return { pos: p, yaw: yawToward( d ) };

		}

		for ( let up = 10; up <= 80; up += 10 ) {

			const p = from.clone().setY( from.y + up );
			if ( this.clearance( p ) > 7 ) return { pos: p, yaw: yawToward( d ) };

		}

		return { pos: from.clone(), yaw: yawToward( d ) };

	}

	/** Put the car on a pose, airborne and still. */
	place( car: Vehicle, pose: Pose ) {

		car.hold( pose.pos, pose.yaw );
		car.landed = false;

	}

	/** Back to the last checkpoint: costs 5 s, short freeze so you can reorient. */
	respawn( car: Vehicle ) {

		const s = this.state;
		if ( ! s || ! this.active ) return;
		if ( this.op ) s.checkpoint = this.op.respawnPose();
		else if ( s.def.type === 'chase' && this.route && this.rogue ) {

			// re-launch a little behind the rogue, on its route
			const t = Math.max( 0, this.routeT - 0.015 );
			const a = this.route.getPointAt( t ), b = this.rogue.position;
			s.checkpoint = this.launchPose( a, b, 0 );

		}

		car.hull = 1; car.repair(); // back at the checkpoint in one piece: body dents too
		if ( s.def.fragile ) s.damaged = true;
		this.place( car, s.checkpoint );
		if ( s.def.arcade ) { s.timeLeft = Math.max( 0, s.timeLeft - ARCADE_CRASH ); s.combo = 1; } else s.elapsed += 5;
		s.respawns ++;
		s.countdown = 1.2;
		this.onRespawn( s );

	}

	start( def: MissionDef, car: Vehicle, clearance?: ClearanceFn ) {

		this.clear();
		this.prevZ = NaN;
		if ( clearance ) this.clearance = clearance;
		const s: MissionState = { def, elapsed: 0, stage: 0, hold: 0, target: new THREE.Vector3(), targets: [], damaged: false, done: false, failed: null, status: '', progress: 0,
			countdown: 3.2, checkpoint: { pos: new THREE.Vector3(), yaw: 0 }, distance: 0, respawns: 0,
			timeLeft: def.arcade ? ARCADE_START : 0, score: 0, combo: 1, bestCombo: 1, lastRing: - 99 };
		this.state = s;
		if ( def.steps ) {

			s.kind = 'delivery';
			this.op = new Operation( this, s, def.steps );
			const at = def.start?.at ?? { home: true };
			const op = this.op;
			const p = op.where( at );
			if ( def.start?.landed ) {

				// parked: on the street in the lane, or on the pad, facing the first objective
				const first = def.steps[ 0 ];
				const toward = 'to' in first && first.to ? op.where( first.to as Where ) : p.clone().add( new THREE.Vector3( 0, 0, - 50 ) );
				const d = toward.clone().sub( p ).setY( 0 );
				let yaw = d.lengthSq() > 1 ? yawToward( d.normalize() ) : 0;
				if ( 'street' in at ) { const rx = Math.abs( ( ( p.x - GRID.offset ) % GRID.pitch + GRID.pitch ) % GRID.pitch ); yaw = Math.min( rx, GRID.pitch - rx ) < 9 ? ( d.z > 0 ? Math.PI : 0 ) : ( d.x > 0 ? - Math.PI / 2 : Math.PI / 2 ); }
				s.checkpoint = { pos: p.clone().setY( p.y + 0.3 ), yaw };
				car.hull = 1; car.repair();
				car.hold( s.checkpoint.pos, yaw );
				car.landed = true;
				car.driving = true; // parked on its wheels: settles under gravity, not hovering
				s.countdown = 2.2;

			} else {

				const first = def.steps[ 0 ];
				const toward = 'to' in first && first.to ? op.where( first.to as Where ) : p;
				s.checkpoint = this.launchPose( p.clone().setY( Math.max( p.y + 40, STREET_Y + 70 ) ), toward, 60 );
				car.hull = 1; car.repair();
				this.place( car, s.checkpoint );

			}

			op.next( car, this.ctx! );
			return;

		}

		if ( def.type === 'rings' ) {

			const pts = this.clearRoute( gridRoute( def.seed, def.rings!, 70, STREET_Y + 170 + def.altMin!, STREET_Y + 170 + def.altMax! ) );
			const geo = new THREE.TorusGeometry( 9, 0.45, 10, 56 );
			pts.forEach( ( p, i ) => {

				const ring = new THREE.Mesh( geo, i === 0 ? this.matNext : this.matLater );
				ring.position.copy( p );
				const nxt = pts[ i + 1 ] ?? p.clone().add( p.clone().sub( pts[ i - 1 ] ) );
				ring.lookAt( nxt );
				this.group.add( ring );
				this.rings.push( ring );

			} );
			s.targets = pts;
			s.target.copy( pts[ 0 ] );
			// start line: 90 m behind the first ring, lined up with it
			s.checkpoint = this.launchPose( pts[ 0 ], pts[ 1 ], 90 );

		} else if ( def.type === 'delivery' ) {

			const pick = this.pad( def.pickup! ).pos, drop = this.pad( def.drop! ).pos;
			s.target.copy( pick );
			s.targets = [ pick.clone(), drop.clone() ];
			// start line: hovering over the nearest street intersection, facing the pickup pad
			const P = GRID.pitch, O = GRID.offset;
			const ix = new THREE.Vector3( O + Math.round( ( pick.x - O ) / P ) * P, Math.max( pick.y + 25, STREET_Y + 60 ), O + Math.round( ( pick.z - O ) / P ) * P );
			s.checkpoint = this.launchPose( ix, pick, 0 );

		} else {

			const pts = this.clearRoute( gridRoute( def.seed, 60, 70, STREET_Y + 170 + def.altMin!, STREET_Y + 170 + def.altMax! ) );
			this.route = new THREE.CatmullRomCurve3( pts, false, 'centripetal' );
			this.routeT = 0.02;
			this.rogue = buildCarGroup( def.targetSpeed! > 50 ? 'interceptor' : 'arrow', 0x0b0c0e );
			const beacon = new THREE.Mesh( new THREE.SphereGeometry( 0.25, 10, 8 ), ringMaterial( 0xff3030 ) );
			beacon.position.y = 1.6;
			this.rogue.add( beacon );
			this.group.add( this.rogue );
			this.route.getPointAt( this.routeT, s.target );
			s.checkpoint = this.launchPose( pts[ 0 ], pts[ 1 ], 40 );

		}

		car.hull = 1; car.repair();
		this.place( car, s.checkpoint );
		this.updateMarkers();

	}

	private pad( i: number ): Pad {

		const list = this.state?.def.low && lowPads.length >= 2 ? lowPads : pads;
		return list[ ( ( i % list.length ) + list.length ) % list.length ] ?? { pos: new THREE.Vector3( 0, 0, 0 ), radius: 8, name: 'Home' };

	}

	/** Lift any route point that sits too close to a building (landmarks span some roads) until a ring fits. */
	clearRoute( pts: THREE.Vector3[] ) {

		for ( const p of pts ) for ( let k = 0; k < 40 && this.clearance( p ) < 10; k ++ ) p.y += 6;
		return pts;

	}

	clear() {

		this.rings.forEach( ( r ) => this.group.remove( r ) );
		this.rings = [];
		if ( this.rogue ) this.group.remove( this.rogue );
		this.rogue = null; this.route = null;
		this.op?.dispose(); this.op = null;
		this.beam.visible = false; this.padMarker.visible = false;
		this.state = null;

	}

	// ---- helpers the operations use ----

	clearMarkers() {

		this.rings.forEach( ( r ) => this.group.remove( r ) );
		this.rings = [];
		this.beam.visible = false; this.padMarker.visible = false;
		this.prevZ = NaN;

	}

	/** Light column over an objective (+ a ring on the ground where you land). */
	showBeam( p: THREE.Vector3, radius: number, landing: boolean ) {

		this.beam.visible = true;
		this.beam.position.copy( p );
		this.beam.scale.set( Math.max( 1.2, radius * 0.7 ), 260, Math.max( 1.2, radius * 0.7 ) );
		this.padMarker.visible = landing || radius < 3;
		this.padMarker.position.copy( p ).setY( p.y + 0.6 );
		this.padMarker.scale.setScalar( radius );

	}

	/** Lay out a ring lane (same generator as ring races) and return the ring centres. */
	buildRings( seed: number, count: number, altMin: number, altMax: number ) {

		const pts = this.clearRoute( gridRoute( seed, count, 70, STREET_Y + 170 + altMin, STREET_Y + 170 + altMax ) );
		const geo = new THREE.TorusGeometry( 9, 0.45, 10, 56 );
		pts.forEach( ( p, i ) => {

			const ring = new THREE.Mesh( geo, i === 0 ? this.matNext : this.matLater );
			ring.position.copy( p );
			ring.lookAt( pts[ i + 1 ] ?? p.clone().add( p.clone().sub( pts[ i - 1 ] ) ) );
			this.group.add( ring );
			this.rings.push( ring );

		} );
		this.prevZ = NaN;
		this.updateMarkers();
		return pts;

	}

	/** One frame of a ring lane inside an operation: through = next ring, wide = +3 s and on. */
	ringStep( dt: number, p: THREE.Vector3 ): 'done' | '' {

		const s = this.state!;
		const ring = this.rings[ s.stage ];
		if ( ! ring ) return 'done';
		ring.rotation.z += dt * 0.6;
		const local = ring.worldToLocal( p.clone().add( new THREE.Vector3( 0, 1, 0 ) ) );
		const r = Math.hypot( local.x, local.y );
		const through = Math.abs( local.z ) < 4.5 && r < 9.5;
		const missed = ! through && this.prevZ < 0 && local.z >= 0 && r < 80;
		this.prevZ = local.z;
		if ( missed ) { s.elapsed += 3; this.onMiss(); }
		if ( through || missed ) {

			s.stage ++; this.prevZ = NaN;
			if ( through ) this.onCheckpoint();
			if ( s.stage >= this.rings.length ) return 'done';
			s.target.copy( this.rings[ s.stage ].position );
			s.checkpoint = this.launchPose( ring.position, this.rings[ s.stage ].position, 0 );
			this.updateMarkers();

		}

		return '';

	}

	private updateMarkers() {

		const s = this.state;
		if ( ! s ) return;
		this.rings.forEach( ( r, i ) => {

			r.visible = i >= s.stage && i < s.stage + 6;
			r.material = i === s.stage ? this.matNext : this.matLater;

		} );
		if ( s.def.type === 'delivery' && ! s.done ) {

			const pad = this.pad( s.stage === 0 ? s.def.pickup! : s.def.drop! );
			this.beam.visible = true;
			this.beam.position.copy( pad.pos );
			this.beam.scale.set( pad.radius * 0.7, 260, pad.radius * 0.7 );
			this.padMarker.visible = true;
			this.padMarker.position.copy( pad.pos ).setY( pad.pos.y + 0.6 );
			this.padMarker.scale.setScalar( pad.radius );

		}

	}

	update( dt: number, car: Vehicle ) {

		this.carPos.copy( car.root.position );

		const s = this.state;
		if ( ! s || s.done || s.failed ) return;
		if ( this.op ) {

			if ( s.countdown > 0 ) {

				const before = Math.ceil( s.countdown );
				s.countdown = Math.max( 0, s.countdown - dt );
				// parked starts sit on their wheels; airborne starts are held on the start line
				if ( this.ctx?.mode() === 'car' && ! ( s.def.start?.landed && this.op.i === 0 ) ) car.hold( s.checkpoint.pos, s.checkpoint.yaw );
				if ( Math.ceil( s.countdown ) !== before ) this.onCountdown( Math.ceil( s.countdown ) );
				s.status = 'Get ready';
				return;

			}

			s.elapsed += dt;
			if ( s.elapsed > s.def.time ) return this.fail( 'Out of time' );
			if ( this.ctx?.mode() === 'car' && car.hull <= 0 ) return this.respawn( car );
			this.op.update( dt, car, this.ctx! );
			return;

		}

		const p = car.root.position.clone().add( new THREE.Vector3( 0, 1, 0 ) );
		s.distance = p.distanceTo( s.target );
		if ( s.countdown > 0 ) {

			// after a respawn the rogue keeps fleeing: nobody waits for you
			if ( s.respawns > 0 && this.route && this.rogue ) this.moveRogue( dt, p );
			// hold the car on the line; the clock doesn't run yet
			const before = Math.ceil( s.countdown );
			s.countdown = Math.max( 0, s.countdown - dt );
			car.hold( s.checkpoint.pos, s.checkpoint.yaw );
			if ( Math.ceil( s.countdown ) !== before ) this.onCountdown( Math.ceil( s.countdown ) );
			s.status = s.respawns && s.countdown < 1.3 && s.elapsed > 0 ? 'Back at the checkpoint' : 'Get ready';
			return;

		}

		s.elapsed += dt;
		if ( s.def.arcade ) {

			s.timeLeft -= dt;
			if ( s.timeLeft <= 0 ) { s.timeLeft = 0; return this.complete(); }
			if ( s.elapsed - s.lastRing > ARCADE_COMBO_WINDOW ) s.combo = 1;

		} else if ( s.elapsed > s.def.time ) return this.fail( 'Out of time' );
		if ( car.hull <= 0 ) return this.respawn( car );

		if ( s.def.type === 'rings' ) {

			const ring = this.rings[ s.stage ];
			ring.rotation.z += dt * 0.6;
			// passed = close to the ring centre, measured in the ring's plane
			const local = ring.worldToLocal( p.clone() );
			const r = Math.hypot( local.x, local.y );
			const through = Math.abs( local.z ) < 4.5 && r < 9.5;
			// flew past it wide: crossed the ring's plane (local +z faces the next ring) outside the hoop
			const missed = ! through && this.prevZ < 0 && local.z >= 0 && r < 80; // prevZ is NaN until we've seen this ring once
			this.prevZ = local.z;
			if ( missed ) {

				// a miss costs time (and the combo in arcade) but the run carries on to the next ring
				if ( s.def.arcade ) { s.timeLeft = Math.max( 0, s.timeLeft - 2 ); s.combo = 1; } else s.elapsed += 3;
				this.onMiss();

			}
			if ( through || missed ) {

				s.stage ++;
				this.prevZ = NaN;
				if ( s.def.arcade && through ) {

					// combo for rings chained quickly; each ring tops the clock up (a little less as you go)
					s.combo = s.elapsed - s.lastRing <= ARCADE_COMBO_WINDOW ? Math.min( 8, s.combo + 1 ) : 1;
					s.bestCombo = Math.max( s.bestCombo, s.combo );
					s.lastRing = s.elapsed;
					s.score += Math.round( ( 100 + Math.min( 200, car.kmh * 0.6 ) ) * s.combo );
					s.timeLeft = Math.min( 45, s.timeLeft + Math.max( 1.6, 4 - s.stage * 0.04 ) );

				}

				if ( through ) this.onCheckpoint();
				if ( s.stage >= this.rings.length ) return this.complete();
				s.target.copy( this.rings[ s.stage ].position );
				s.checkpoint = this.launchPose( ring.position, this.rings[ s.stage ].position, 0 );
				this.updateMarkers();

			}

			s.status = s.def.arcade ? `${s.stage} rings · combo ×${s.combo}` : `Ring ${s.stage + 1} / ${this.rings.length}`;
			s.progress = s.def.arcade ? Math.min( 1, s.timeLeft / 30 ) : s.stage / this.rings.length;

		} else if ( s.def.type === 'delivery' ) {

			const pad = this.pad( s.stage === 0 ? s.def.pickup! : s.def.drop! );
			const flat = Math.hypot( p.x - pad.pos.x, p.z - pad.pos.z );
			const onPad = flat < pad.radius && Math.abs( car.root.position.y - pad.pos.y ) < 2.5 && car.speed < 6;
			s.hold = onPad ? s.hold + dt : Math.max( 0, s.hold - dt * 2 );
			if ( s.hold > 1.5 ) {

				s.hold = 0;
				s.stage ++;
				this.onCheckpoint();
				if ( s.stage >= 2 ) return this.complete();
				s.target.copy( this.pad( s.def.drop! ).pos );
				s.checkpoint = this.launchPose( pad.pos.clone().setY( pad.pos.y + 8 ), s.target, 0 );
				this.updateMarkers();

			}

			if ( s.def.coach ) this.coach( dt, car, pad, flat );
			if ( s.def.fragile && car.hull < 0.999 ) s.damaged = true;
			s.status = s.stage === 0 ? `Pick up at ${pad.name}` : `Deliver to ${pad.name}`;
			s.progress = ( s.stage + Math.min( 1, s.hold / 1.5 ) ) / 2;

		} else if ( this.route && this.rogue ) {

			const dist = this.moveRogue( dt, p );
			const pos = this.rogue.position;
			const inRange = dist < 32;
			s.hold = inRange ? s.hold + dt : Math.max( 0, s.hold - dt * 0.25 );
			s.progress = Math.min( 1, s.hold / s.def.scanTime! );
			s.status = inRange ? `Scanning… ${Math.round( s.progress * 100 )}%` : `Get within 30 m (${Math.round( dist )} m)`;
			if ( s.progress >= 1 ) return this.complete();
			if ( this.routeT >= 0.995 ) return this.fail( 'The rogue escaped' );

		}

	}

	/**
	 * First-flight help. Pads sit on rooftops below the flight line, so a new pilot who just holds W used to sail
	 * over the pickup into the tower behind it. Horizontal speed is eased down near the pad and ahead of walls
	 * (steering, climbing and descending stay fully manual), and `tip` says which key to press next.
	 */
	private coach( dt: number, car: Vehicle, pad: Pad, flat: number ) {

		const s = this.state!, p = car.root.position, v = car.velocity;
		const speed = Math.hypot( v.x, v.z ), over = p.y - pad.pos.y;
		let cap = Infinity, wall = Infinity;
		if ( flat < 80 ) {

			const closing = v.x * ( pad.pos.x - p.x ) + v.z * ( pad.pos.z - p.z ) > 0;
			cap = flat < pad.radius ? 0.5 : closing ? Math.max( 2, ( flat - pad.radius * 0.5 ) * 0.5 ) : 3; // all but stops over the pad

		}
		if ( speed > 1 && this.ctx ) {

			wall = this.ctx.ahead( new THREE.Vector3( p.x, p.y + 0.8, p.z ), new THREE.Vector3( v.x / speed, 0, v.z / speed ), 80 );
			cap = Math.min( cap, Math.max( 2.5, ( wall - 8 ) * 0.8 ) );

		}
		if ( speed > cap && car.rb ) {

			const k = ( cap + ( speed - cap ) * Math.exp( - dt * 12 ) ) / speed, lv = car.rb.linvel();
			car.rb.setLinvel( { x: lv.x * k, y: lv.y, z: lv.z * k }, true );

		}

		if ( flat < pad.radius ) s.tip = over > 2 ? 'E · Hold to land on the pad' : over < - 1 ? 'Q · Climb, the pad is above you' : 'Space · Hold still on the pad';
		else if ( flat < 80 && car.forward.x * ( pad.pos.x - p.x ) + car.forward.z * ( pad.pos.z - p.z ) < 0 ) s.tip = 'S · Back up, the pad is behind you';
		else if ( wall < 30 ) s.tip = 'Q · Climb over the building, or steer around it';
		else if ( over < 3 ) s.tip = 'Q · Climb, the pad is above you';
		else s.tip = 'W · Fly to the orange beam of light';

	}

	private prevZ = NaN;
	onMiss: () => void = () => {};

	/**
	 * The rogue drives its route at its own pace: it doesn't wait or slow for you. It does react like
	 * a fleeing driver: floors it when you're right behind, eases a touch on long straights when clear.
	 */
	private moveRogue( dt: number, p: THREE.Vector3 ) {

		const s = this.state!, rogue = this.rogue!, route = this.route!;
		const L = route.getLength();
		const dist = rogue.position.distanceTo( p );
		const speed = s.def.targetSpeed! * ( dist < 45 ? 1.12 : 1 );
		this.routeT = Math.min( 0.995, this.routeT + ( speed * dt ) / L );
		const pos = route.getPointAt( this.routeT );
		const ahead = route.getPointAt( Math.min( 1, this.routeT + 0.003 ) );
		rogue.position.copy( pos );
		rogue.lookAt( ahead );
		rogue.rotateY( Math.PI ); // model forward is -Z
		s.target.copy( pos );
		return dist;

	}

	complete() {

		const s = this.state!;
		s.done = true;
		const stars = s.elapsed <= s.def.gold ? 3 : s.elapsed <= s.def.silver ? 2 : 1;
		this.beam.visible = false; this.padMarker.visible = false;
		this.onComplete( s, stars );

	}

	fail( why: string ) {

		const s = this.state!;
		why = why.charAt( 0 ).toUpperCase() + why.slice( 1 ); // "The Aurex courier landed first"
		s.failed = why;
		this.onFail( s, why );

	}

}

export { float, mix };
