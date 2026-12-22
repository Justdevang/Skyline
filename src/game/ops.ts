/**
 * Story operations: missions built from a chain of objectives, the way open-world games script them.
 *
 * Each step is one thing to do, with its own rules, its own HUD line and its own way to fail:
 *
 *  go        fly or drive to a place; `land` = set down on it, `ground` = the target is on the street
 *            (you can still fly there from anywhere)
 *  foot      step out of the car and walk to a spot (pick up / hand over / search)
 *  board     get back in the car
 *  collect   land at several places in any order (plan your own route)
 *  rings     a lane of rings, optionally against a rival flying the same lane
 *  race      point-to-point against a rival pilot: land at the destination first
 *  tail      follow a vehicle without being seen: not too close (spotted), not too far (lost)
 *  scan      keep a target in your sights (in view, in range, nothing in between) until the scan fills
 *  takedown  ram a fleeing vehicle until it's forced down
 *  escort    protect a slow vehicle: it only moves while you're near it, and it stops at blockers
 *            parked across its route until you ram them out of the way
 *  smash     knock down street lights in an area (they really break, see world/breakables.ts)
 *  evade     the police are called on you: lose every star (getting busted fails the mission)
 *
 * Steps can carry cargo: `fragile` (every hit and every second over `maxKmh` costs integrity) or
 * `hot` (food that cools by the second). Integrity sets the pay; at 15 % the cargo is lost.
 * Characters talk over the radio as each step starts.
 */
import { isTouch } from '../core/input';
import * as THREE from 'three/webgpu';
import { STREET_Y, pads, lowPads, CAR_SPAWN, type Pad } from '../world/layout';
import { ROAD_X, ROAD_Z } from '../world/streets';
import { buildCarGroup, type DesignName } from './carModels';
import type { Vehicle } from './vehicle';
import type { MissionRunner, MissionState } from './missions';
import { buildItem, buildSite, buildParcels, buildArrow, solidBox, type Item, type ItemKind, type SiteKind } from './props';

// ------------------------------------------------------------------ data

/** A place: a rooftop pad by name, the street in front of one, a spot on its roof beside the pad, home, or the current target vehicle. */
export type Where = { pad: string } | { street: string } | { roof: string } | { kerb: string } | { home: true } | { actor: true };
export type Line = [ who: Speaker, text: string ];
export type Speaker = 'nova' | 'tomas' | 'lena' | 'kai' | 'hale' | 'ada';
export const SPEAKER: Record<Speaker, string> = { nova: 'Nova Reyes · Kestrel dispatch', tomas: 'Tomas', lena: 'Dr Lena Sato', kai: 'Kai Vance', hale: 'Victor Hale', ada: 'Ada Quill · race control' };

/** A scripted vehicle: where it starts and goes, how fast, on the road or in the air. */
export interface ActorSpec { design: DesignName; paint: number; from: Where; to: Where; speed: number; ground?: boolean; alt?: number; name: string; /** streets it passes on the way (an escape route) */ via?: Where[] }
export interface Cargo { kind: 'fragile' | 'hot'; maxKmh?: number; name: string }

/** `carry`: you already have this object when the step starts (it shows in your hand on foot). */
interface Base { say?: Line[]; cargo?: Cargo; label?: string; carry?: ItemKind }
export type Step = Base & (
	| { do: 'go'; to: Where; land?: boolean; ground?: boolean; radius?: number }
	/** `take`: pick this object up here · `drop`: hand over what you carry · `site`: props dressing the spot */
	| { do: 'foot'; to: Where; hold?: number; action: string; take?: ItemKind; drop?: boolean; site?: SiteKind }
	| { do: 'board' }
	| { do: 'collect'; at: Where[] }
	| { do: 'rings'; count: number; altMin: number; altMax: number; seed: number; rival?: { name: string; speed: number; design: DesignName; paint: number } }
	| { do: 'race'; to: Where; rival: ActorSpec }
	| { do: 'tail'; actor: ActorSpec; near: number; far: number }
	| { do: 'scan'; actor?: ActorSpec; range: number; seconds: number }
	| { do: 'takedown'; actor?: ActorSpec; hits: number }
	| { do: 'escort'; actor: ActorSpec; range: number; blockers: number }
	| { do: 'smash'; around: Where; radius: number; count: number }
	| { do: 'evade'; stars: number; why: string }
);

/** What the game gives an operation to work with (set by main.ts). */
export interface MissionCtx {
	mode(): 'car' | 'foot';
	foot(): THREE.Vector3;
	camera: THREE.Camera;
	wanted( add: number, min: number, why: string ): void;
	stars(): number;
	/** nothing solid between a and b (ignoring the player's car) */
	los( a: THREE.Vector3, b: THREE.Vector3 ): boolean;
	/** metres to the first solid thing along `dir` (unit), up to `max`; our own car doesn't count */
	ahead: ( from: THREE.Vector3, dir: THREE.Vector3, max: number ) => number;
	say( who: string, text: string ): void;
	/** world position of the walking player's right hand (null: no model) */
	hand(): THREE.Vector3 | null;
	/** the walking player's facing (radians, 0 = -Z) */
	yaw(): number;
	/** height of the static world surface below (x, z), looking within 3 m of y (null: none) */
	ground( x: number, z: number, y: number ): number | null;
	/** add a removable static collider; returns its remover */
	solid( b: THREE.Box3 ): () => void;
}

// ------------------------------------------------------------------ places and routes

const allPads = () => [ ...pads, ...lowPads ];
export function padNamed( name: string ): Pad {

	return allPads().find( ( p ) => p.name === name ) ?? pads[ 0 ] ?? { pos: new THREE.Vector3( CAR_SPAWN.x, 0, CAR_SPAWN.z ), radius: 8, name };

}

const nearestOf = ( list: number[], v: number ) => list.reduce( ( a, b ) => Math.abs( b - v ) < Math.abs( a - v ) ? b : a, list[ 0 ] );

/** The nearest point on a road centre-line, and which way that road runs ('x' road = runs along z). */
function snapToRoad( p: THREE.Vector3 ) {

	const rx = nearestOf( ROAD_X, p.x ), rz = nearestOf( ROAD_Z, p.z );
	return Math.abs( rx - p.x ) < Math.abs( rz - p.z )
		? { pt: new THREE.Vector3( rx, STREET_Y, p.z ), along: 'z' as const }
		: { pt: new THREE.Vector3( p.x, STREET_Y, rz ), along: 'x' as const };

}

/** The street in front of a pad's building: the nearest road, in the lane on the building's side. */
function streetBy( name: string, kerb = false ) {

	const pad = padNamed( name );
	const s = snapToRoad( pad.pos );
	const side = s.along === 'z' ? Math.sign( pad.pos.x - s.pt.x ) || 1 : Math.sign( pad.pos.z - s.pt.z ) || 1;
	const off = kerb ? 9.2 : 4; // lane centre / sidewalk
	if ( s.along === 'z' ) s.pt.x += side * off; else s.pt.z += side * off;
	return s.pt;

}

/** Which way is "back" at a place: from the road toward the building (kerb, street), or away from the pad (roof). */
function backOf( w: Where ) {

	const name = 'kerb' in w ? w.kerb : 'street' in w ? w.street : null;
	if ( ! name ) return new THREE.Vector3( 1, 0, 0 );
	const pad = padNamed( name );
	const s = snapToRoad( pad.pos );
	const side = s.along === 'z' ? Math.sign( pad.pos.x - s.pt.x ) || 1 : Math.sign( pad.pos.z - s.pt.z ) || 1;
	return s.along === 'z' ? new THREE.Vector3( side, 0, 0 ) : new THREE.Vector3( 0, 0, side );

}

/** A spot on the pad's roof beside the pad itself (for walking). */
function roofBy( name: string ) {

	const pad = padNamed( name );
	return pad.pos.clone().add( new THREE.Vector3( pad.radius + 2, 0, 0 ) );

}

/**
 * A route the way traffic would take it: along the road it's on to the junction toward the goal,
 * across, and down the goal's road. On the street it keeps to the right-hand lane; in the air it
 * flies the same corridors at `alt` (between the towers), climbing out of / descending onto pads.
 */
export function roadRoute( a: THREE.Vector3, b: THREE.Vector3, ground: boolean, alt: number ) {

	const A = snapToRoad( a ), B = snapToRoad( b );
	const y = ground ? STREET_Y : alt;
	const corners: THREE.Vector3[] = [ A.pt.clone() ];
	let c = A.pt.clone();
	// leave along our own road to the first junction toward the goal
	if ( A.along === 'z' ) { const z = nearestOf( ROAD_Z.filter( ( v ) => Math.sign( v - c.z ) === Math.sign( B.pt.z - c.z ) || Math.abs( v - c.z ) < 1 ), B.pt.z ); if ( z !== undefined ) c = new THREE.Vector3( c.x, y, z ); }
	else { const x = nearestOf( ROAD_X.filter( ( v ) => Math.sign( v - c.x ) === Math.sign( B.pt.x - c.x ) || Math.abs( v - c.x ) < 1 ), B.pt.x ); if ( x !== undefined ) c = new THREE.Vector3( x, y, c.z ); }
	corners.push( c.clone() );
	// across to the goal's road, then along it
	if ( B.along === 'z' ) corners.push( new THREE.Vector3( B.pt.x, y, c.z ) ); else corners.push( new THREE.Vector3( c.x, y, B.pt.z ) );
	corners.push( B.pt.clone() );
	corners.forEach( ( p ) => { p.y = y; } );
	// dense samples keep the spline on the road through the corners; the lane is offset to the right
	const pts: THREE.Vector3[] = [];
	for ( let i = 0; i < corners.length - 1; i ++ ) {

		const p = corners[ i ], q = corners[ i + 1 ], len = p.distanceTo( q );
		if ( len < 1 ) continue;
		const d = q.clone().sub( p ).normalize(), right = new THREE.Vector3( - d.z, 0, d.x );
		for ( let s = 0; s < len; s += 18 ) pts.push( p.clone().addScaledVector( d, s ).addScaledVector( right, ground ? 4 : 0 ) );

	}

	pts.push( corners[ corners.length - 1 ].clone() );
	if ( ! ground ) {

		// rooftop ends: lift straight up off the pad, cross over the roof edge at that height to the road,
		// and only then drop to the corridor (mirrored at the end). Never a diagonal through the building.
		if ( a.y > STREET_Y + 2 ) {

			const ys = Math.max( a.y + 10, y );
			pts.unshift( A.pt.clone().setY( ys ) ); pts.unshift( a.clone().setY( ys ) ); pts.unshift( a.clone() );

		}

		if ( b.y > STREET_Y + 2 ) {

			const ye = Math.max( b.y + 14, y );
			pts.push( B.pt.clone().setY( ye ), b.clone().setY( ye ), b.clone().setY( b.y + 0.3 ) );

		}

	}

	// drop consecutive duplicates (zero-length spans break the spline's arc length)
	return pts.filter( ( p, i ) => i === 0 || p.distanceTo( pts[ i - 1 ] ) > 0.5 );

}

// ------------------------------------------------------------------ scripted vehicles

class Actor {

	g: THREE.Group;
	curve: THREE.CatmullRomCurve3;
	L: number;
	t = 0;
	hp = 3;
	down = false; // forced down: drops to the street and stays
	parked = false; // reached the end of its route
	vel = new THREE.Vector3();
	private jolt = 0;
	private joltDir = new THREE.Vector3();
	private fall = 0;
	private beacon!: THREE.Mesh;

	constructor( public spec: { design: DesignName; paint: number; speed: number; name: string; ground?: boolean }, pts: THREE.Vector3[], group: THREE.Group ) {

		this.g = buildCarGroup( spec.design, spec.paint );
		const beacon = this.beacon = new THREE.Mesh( new THREE.SphereGeometry( 0.22, 10, 8 ), new THREE.MeshBasicNodeMaterial( { color: new THREE.Color( 3, 0.3, 0.2 ) } ) );
		beacon.position.y = 1.7;
		this.g.add( beacon );
		this.curve = new THREE.CatmullRomCurve3( pts.length > 1 ? pts : [ pts[ 0 ], pts[ 0 ].clone().add( new THREE.Vector3( 0, 0, - 1 ) ) ], false, 'centripetal' );
		this.L = Math.max( 1, this.curve.getLength() );
		group.add( this.g );
		this.place();

	}

	get pos() { return this.g.position; }
	get grounded() { return this.down && this.g.position.y <= STREET_Y + 0.1; }

	private place() {

		const p = this.curve.getPointAt( this.t ), q = this.curve.getPointAt( Math.min( 1, this.t + 2 / this.L ) );
		this.g.position.copy( p ).addScaledVector( this.joltDir, this.jolt );
		if ( q.distanceToSquared( p ) > 1e-4 ) { const fl = q.clone(); fl.y = p.y + ( q.y - p.y ) * 0.3; this.g.lookAt( fl.addScaledVector( this.joltDir, this.jolt ) ); this.g.rotateY( Math.PI ); }

	}

	/** Drive `speed` m/s along the route (0 = wait). Returns true at the end. */
	drive( dt: number, speed: number ) {

		const before = this.g.position.clone();
		if ( this.down ) {

			// forced down: falls to the street, skids, stops
			this.fall += dt;
			const floor = STREET_Y + 0.05;
			this.g.position.y = Math.max( floor, this.g.position.y - Math.min( 30, 4 + this.fall * 12 ) * dt );
			this.g.position.addScaledVector( this.vel.setY( 0 ), Math.max( 0, 1 - this.fall ) * dt );
			this.g.rotation.z = THREE.MathUtils.damp( this.g.rotation.z, 0.25, 2, dt );
			this.vel.copy( this.g.position ).sub( before ).divideScalar( Math.max( dt, 1e-4 ) );
			return false;

		}

		if ( ! this.parked ) this.t = Math.min( 1, this.t + speed * dt / this.L );
		this.jolt = THREE.MathUtils.damp( this.jolt, 0, 3, dt );
		this.place();
		if ( this.t >= 1 ) this.parked = true;
		this.vel.copy( this.g.position ).sub( before ).divideScalar( Math.max( dt, 1e-4 ) );
		return this.parked;

	}

	/** Hit from the player's car: knocked sideways along the hit. */
	hit( dir: THREE.Vector3 ) { this.hp --; this.joltDir.copy( dir ).setY( 0 ).normalize(); this.jolt = 2.5; if ( this.hp <= 0 ) { this.down = true; this.vel.copy( this.vel ); } }

	dispose() {

		this.g.removeFromParent();
		// free what this actor created (its own paint + beacon); car geometry and the other materials are shared
		const paint = this.g.getObjectByName( 'paint' ) as THREE.Mesh | undefined;
		( paint?.material as THREE.Material | undefined )?.dispose();
		this.beacon.geometry.dispose(); ( this.beacon.material as THREE.Material ).dispose();

	}

}

// ------------------------------------------------------------------ the running operation

export class Operation {

	i = - 1;
	step!: Step;
	stepT = 0;
	hold = 0;
	actor: Actor | null = null;
	others: Actor[] = []; // rivals, blockers
	cargo = 1; // 0..1 integrity
	cargoOn: Cargo | null = null;
	policeOn = false;
	private close = 0;
	private far = 0;
	private waitAway = 0;
	private smashed = 0;
	private left: THREE.Vector3[] = []; // collect: places still to visit
	private lastHull = 1;
	private ramCool = 0;
	private lines: Line[] = [];
	private lineT = 0;
	private evadeT = 0;
	private raised = false; // evade: the police have actually been called
	private rivalRing = 0; // rings the rival has flown through
	// props: what you carry, what waits at the spot, the dressing, and their colliders
	private held: Item | null = null;
	private resting: Item | null = null; // the object waiting at this step's pickup spot
	private lift = 1; // 0..1 blend from where it rested into the hand
	private liftFrom = new THREE.Vector3();
	private dropTo: { obj: THREE.Object3D; from: THREE.Vector3; to: THREE.Vector3; t: number } | null = null;
	private spot: THREE.Vector3 | null = null; // where cargo rests at this step's site
	private spotYaw = 0;
	private props: THREE.Object3D[] = [];
	private unsolid: ( () => void )[] = [];
	private parcels = new Map<THREE.Vector3, THREE.Object3D>();
	private arrow: THREE.Object3D | null = null; // "walk here" marker on foot steps
	private arrowAt: THREE.Vector3 | null = null;
	private clock = 0;

	constructor( private run: MissionRunner, private s: MissionState, private steps: Step[] ) {}

	where( w: Where ): THREE.Vector3 {

		if ( 'pad' in w ) return padNamed( w.pad ).pos.clone();
		if ( 'street' in w ) return streetBy( w.street );
		if ( 'kerb' in w ) return streetBy( w.kerb, true );
		if ( 'roof' in w ) return roofBy( w.roof );
		if ( 'actor' in w ) return this.actor ? this.actor.pos.clone() : new THREE.Vector3();
		return new THREE.Vector3( CAR_SPAWN.x, CAR_SPAWN.y + 0.4, CAR_SPAWN.z );

	}

	private padOf( w: Where ) { return 'pad' in w ? padNamed( w.pad ) : 'home' in w ? { radius: 8, name: 'Home' } : null; }

	private spawn( a: ActorSpec ) {

		const from = this.where( a.from ), to = this.where( a.to );
		const alt = a.alt ?? Math.min( Math.max( from.y, to.y, STREET_Y + 60 ) + 10, STREET_Y + 160 );
		// legs through each `via` street (street-level points: no pad climb in the middle of a route)
		const stops = [ from, ...( a.via ?? [] ).map( ( w ) => this.where( w ).setY( STREET_Y ) ), to ];
		const pts: THREE.Vector3[] = [];
		for ( let k = 0; k < stops.length - 1; k ++ ) {

			const leg = roadRoute( stops[ k ], stops[ k + 1 ], !! a.ground, alt );
			pts.push( ...( k ? leg.slice( 1 ) : leg ) );

		}
		if ( ! a.ground ) this.run.clearRoute( pts );
		return new Actor( a, pts, this.run.group );

	}

	/** Advance to the next step: set its markers, actors, radio lines and checkpoint. */
	next( car: Vehicle, ctx: MissionCtx ) {

		this.i ++;
		this.run.clearMarkers();
		this.others.forEach( ( o ) => o.dispose() ); this.others = [];
		if ( this.i >= this.steps.length ) { this.actor?.dispose(); this.actor = null; return this.run.complete(); }
		const st = this.step = this.steps[ this.i ];
		this.s.opStep = this.i;
		this.stepT = 0; this.hold = 0; this.raised = false; this.rivalRing = 0; this.close = 0; this.far = 0; this.waitAway = 0; this.smashed = 0; this.evadeT = 0;
		this.s.stage = 0; this.s.targets = [];
		if ( st.cargo !== undefined ) this.cargoOn = st.cargo;
		if ( st.carry && ! this.held ) { this.held = this.addItem( st.carry ); this.lift = 1; }
		this.spot = null; this.resting = null; this.arrowAt = null;
		// a new objective cuts off radio chatter still queued for the last one, so the lines always match what you're doing
		this.lines = st.say ? [ ...st.say ] : [];
		this.lineT = Math.min( this.lineT, 0.6 );
		if ( ctx.mode() === 'car' ) this.s.checkpoint = { pos: car.root.position.clone().setY( car.root.position.y + 2 ), yaw: car.yaw };
		const kind = ( k: 'rings' | 'delivery' | 'chase' ) => { this.s.kind = k; };
		switch ( st.do ) {

			case 'go': case 'foot': {

				kind( 'delivery' );
				const p = this.where( st.to );
				this.s.target.copy( p ); this.s.targets = [ p ];
				const pad = st.do === 'go' && st.land ? this.padOf( st.to ) : null;
				this.run.showBeam( p, st.do === 'foot' ? 1.6 : pad ? pad.radius : st.radius ?? 10, st.do === 'go' && !! st.land );
				if ( st.do === 'foot' ) {

					// on foot the floating arrow marks the spot; the light column would wash out the props under it
					this.dressFoot( st, p, ctx );
					if ( ! ( 'actor' in st.to ) ) { this.run.beam.visible = false; this.run.padMarker.visible = false; }

				}
				break;

			}
			case 'board': kind( 'delivery' ); this.s.target.copy( car.root.position ); break;
			case 'collect': {

				kind( 'delivery' );
				this.left = st.at.map( ( w ) => this.where( w ) );
				this.s.targets = this.left;
				this.left.forEach( ( p, k ) => {

					// the dropped load: a few parcels on the roof beside the pad
					const g = buildParcels( k + 3 );
					const at = p.clone();
					for ( const [ x, z ] of [ [ 3.5, 1.5 ], [ - 3.5, 1.5 ], [ 1.5, - 3.5 ], [ 0, 0 ] ] ) {

						const y = ctx.ground( p.x + x, p.z + z, p.y );
						if ( y !== null && Math.abs( y - p.y ) < 0.7 ) { at.set( p.x + x, y, p.z + z ); break; }

					}
					g.position.copy( at );
					this.run.group.add( g ); this.props.push( g ); this.parcels.set( p, g );

				} );
				this.nearestLeft( car.root.position );
				break;

			}
			case 'rings': {

				kind( 'rings' );
				const pts = this.run.buildRings( st.seed, st.count, st.altMin, st.altMax );
				this.s.targets = pts; this.s.target.copy( pts[ 0 ] );
				if ( st.rival ) {

					const r = new Actor( { ...st.rival }, [ pts[ 0 ].clone().addScaledVector( pts[ 0 ].clone().sub( pts[ 1 ] ).normalize(), 40 ), ...pts.map( ( p ) => p.clone() ), pts[ pts.length - 1 ].clone().add( pts[ pts.length - 1 ].clone().sub( pts[ pts.length - 2 ] ).normalize().multiplyScalar( 20 ) ) ], this.run.group );
					this.others.push( r );

				}

				// line up behind the first ring
				const pose = this.run.launchPose( pts[ 0 ], pts[ 1 ], 70 );
				this.s.checkpoint = pose;
				if ( ctx.mode() === 'car' ) { this.run.place( car, pose ); this.s.countdown = 3.2; }
				break;

			}
			case 'race': {

				kind( 'chase' );
				const p = this.where( st.to );
				this.s.target.copy( p ); this.s.targets = [ p ];
				const pad = this.padOf( st.to );
				this.run.showBeam( p, pad?.radius ?? 10, true );
				this.others.push( this.spawn( st.rival ) );
				break;

			}
			case 'tail': case 'escort': {

				kind( 'chase' );
				this.actor?.dispose();
				this.actor = this.spawn( st.actor );
				if ( st.do === 'escort' ) for ( let k = 0; k < st.blockers; k ++ ) {

					// a heavy hauler parked across the route ahead
					const t = ( k + 1 ) / ( st.blockers + 1 ) * 0.85;
					const pt = this.actor.curve.getPointAt( t ), ah = this.actor.curve.getPointAt( Math.min( 1, t + 0.01 ) );
					const b = new Actor( { design: 'hauler', paint: 0x17191c, speed: 0, name: 'Blocker' }, [ pt, pt.clone().add( new THREE.Vector3( ah.z - pt.z, 0, pt.x - ah.x ).normalize() ) ], this.run.group );
					b.hp = 1; ( b as any ).routeT = t;
					this.others.push( b );

				}

				this.s.target.copy( this.actor.pos );
				break;

			}
			case 'scan': case 'takedown': {

				kind( 'chase' );
				if ( st.actor ) { this.actor?.dispose(); this.actor = this.spawn( st.actor ); }
				if ( this.actor ) { this.actor.hp = st.do === 'takedown' ? st.hits : this.actor.hp; this.actor.parked = this.actor.parked && st.do !== 'takedown'; this.s.target.copy( this.actor.pos ); }
				break;

			}
			case 'smash': {

				kind( 'delivery' );
				const p = this.where( st.around );
				this.s.target.copy( p ); this.s.targets = [ p ];
				this.run.showBeam( p, st.radius * 0.25, false );
				break;

			}
			case 'evade': {

				kind( 'chase' );
				this.policeOn = true;
				ctx.wanted( 0, st.stars, st.why );
				break;

			}

		}

	}

	private nearestLeft( from: THREE.Vector3 ) {

		let best = this.left[ 0 ];
		for ( const p of this.left ) if ( p.distanceTo( from ) < best.distanceTo( from ) ) best = p;
		this.s.target.copy( best );
		this.run.showBeam( best, 8, true );

	}

	/** A street light went down at `at`. */
	noteBreak( at: THREE.Vector3 ) {

		const st = this.step;
		if ( st?.do === 'smash' && at.distanceTo( this.s.target ) < st.radius ) this.smashed ++;

	}

	/** Where a crash puts you back: behind the target vehicle on its route, or the step's start. */
	respawnPose() {

		const a = this.actor ?? this.others[ 0 ];
		if ( a && ( this.step.do === 'tail' || this.step.do === 'takedown' || this.step.do === 'scan' || this.step.do === 'escort' || this.step.do === 'race' ) && ! a.down ) {

			const t = Math.max( 0, a.t - 60 / a.L );
			return this.run.launchPose( a.curve.getPointAt( t ).add( new THREE.Vector3( 0, a.spec.ground ? 12 : 0, 0 ) ), a.pos, 0 );

		}

		return this.s.checkpoint;

	}

	update( dt: number, car: Vehicle, ctx: MissionCtx ) {

		const s = this.s, st = this.step;

		this.stepT += dt;
		// radio: one line every 4.5 s
		this.lineT -= dt;
		if ( this.lines.length && this.lineT <= 0 ) { const [ who, text ] = this.lines.shift()!; ctx.say( SPEAKER[ who ], text ); this.lineT = 4.5; }

		const inCar = ctx.mode() === 'car';
		const me = inCar ? car.root.position : ctx.foot();
		this.updateProps( dt, ctx );
		s.distance = me.distanceTo( s.target );

		// cargo: knocks and speeding damage it, hot food cools
		if ( this.cargoOn && inCar ) {

			const knock = Math.max( 0, this.lastHull - car.hull );
			if ( this.cargoOn.kind === 'fragile' ) {

				this.cargo -= knock * 1.2;
				if ( this.cargoOn.maxKmh && car.kmh > this.cargoOn.maxKmh ) this.cargo -= 0.03 * dt;

			} else this.cargo -= ( knock * 0.8 + dt * 0.002 );
			this.cargo = Math.max( 0, this.cargo );
			s.damaged = this.cargo < 0.95;
			if ( this.cargo <= 0.1 ) return this.run.fail( this.cargoOn.kind === 'hot' ? 'The food went cold and the client cancelled' : `The ${this.cargoOn.name} was destroyed` );

		}

		this.lastHull = car.hull;
		this.ramCool -= dt;
		const cargoTxt = this.cargoOn ? ` · ${this.cargoOn.name} ${Math.round( this.cargo * 100 )}%` + ( this.cargoOn.maxKmh && car.kmh > this.cargoOn.maxKmh ? ` · SLOW DOWN (max ${this.cargoOn.maxKmh})` : '' ) : '';
		const say = ( t: string, prog: number ) => { t = t.charAt( 0 ).toUpperCase() + t.slice( 1 ); s.status = ( st.label ? `${st.label}: ` : '' ) + t + cargoTxt; s.progress = THREE.MathUtils.clamp( prog, 0, 1 ); };

		switch ( st.do ) {

			case 'go': {

				if ( 'actor' in st.to && this.actor ) { s.target.copy( this.actor.pos ); this.run.showBeam( s.target, st.radius ?? 10, !! st.land ); }
				const p = s.target, flat = Math.hypot( me.x - p.x, me.z - p.z );
				const r = st.radius ?? ( this.padOf( st.to )?.radius ?? 10 );
				if ( ! inCar ) { say( 'Get back in your car', 0 ); break; }

				// fly or drive, from anywhere: `ground` only says the target is down on the street
				const there = flat < r && Math.abs( car.root.position.y - p.y ) < ( st.land ? 3 : 25 );
				if ( st.land ) {

					const settled = there && car.landed && car.speed < 3;
					this.hold = settled ? this.hold + dt : Math.max( 0, this.hold - dt * 2 );
					if ( this.hold > 0.7 ) return this.next( car, ctx );
					say( there ? ( car.landed ? 'Hold it…' : 'Set down here (E)' ) : `Fly to ${this.name( st.to )} (${Math.round( flat )} m)`, this.hold / 0.7 );

				} else {

					if ( there ) return this.next( car, ctx );
					say( `Go to ${this.name( st.to )} (${Math.round( flat )} m)`, 1 - Math.min( 1, flat / 600 ) );

				}

				break;

			}
			case 'foot': {

				// the wreck: walk to the driver's door
				if ( 'actor' in st.to && this.actor ) s.target.copy( this.actor.pos ).add( new THREE.Vector3( 1.6, 0, 0 ).applyQuaternion( this.actor.g.quaternion ) );
				if ( inCar ) { say( car.landed && car.speed < 4 ? `Press ${isTouch ? 'Exit' : 'F'} to step out, then ${st.action.toLowerCase()}` : isTouch ? 'Set down (Down), then press Exit' : 'Set down (E), then press F to step out', 0 ); break; }
				const fd = Math.hypot( me.x - s.target.x, me.z - s.target.z );
				const near = fd < 3.5 && Math.abs( me.y - s.target.y ) < 3;
				this.hold = near ? this.hold + dt : Math.max( 0, this.hold - dt );
				const need = st.hold ?? 0.8;
				if ( this.hold >= need ) { this.footDone( st, ctx ); return this.next( car, ctx ); }
				say( near ? `${st.action}…` : `Walk to the arrow (${Math.round( fd )} m) to ${st.action.toLowerCase()}`, this.hold / need );
				break;

			}
			case 'board': {

				s.target.copy( car.root.position );
				if ( inCar ) return this.next( car, ctx );
				say( this.held ? `Carry it back to your car and press ${isTouch ? 'Use' : 'F'}` : `Get back in the car (${isTouch ? 'Use' : 'F'})`, 0 );
				break;

			}
			case 'collect': {

				if ( ! inCar ) { say( 'Get back in your car', 0 ); break; }
				const hit = this.left.find( ( p ) => Math.hypot( me.x - p.x, me.z - p.z ) < 12 && Math.abs( me.y - p.y ) < 3 );
				const settled = !! hit && car.landed && car.speed < 3;
				this.hold = settled ? this.hold + dt : Math.max( 0, this.hold - dt * 2 );
				if ( this.hold > 0.7 && hit ) {

					this.left = this.left.filter( ( p ) => p !== hit ); this.hold = 0; this.run.onCheckpoint();
					this.parcels.get( hit )?.removeFromParent(); this.parcels.delete( hit );
					if ( ! this.left.length ) return this.next( car, ctx );
					this.s.targets = this.left;

				}

				if ( this.left.length ) this.nearestLeft( me );
				const total = ( st.at.length );
				say( `Parcels ${total - this.left.length} / ${total}: land beside each pile, any order`, ( total - this.left.length + this.hold / 0.7 ) / total );
				break;

			}
			case 'rings': {

				const res = this.run.ringStep( dt, me );
				if ( res === 'done' ) {

					const rival = this.others[ 0 ];
					if ( rival && rival.parked ) return this.run.fail( `${rival.spec.name} crossed the line first` );
					return this.next( car, ctx );

				}

				const rival = this.others[ 0 ];
				if ( rival ) {

					const st2 = st as Extract<Step, { do: 'rings' }>;
					rival.drive( dt, st2.rival!.speed ); // its own pace: no rubber band
					if ( rival.parked ) return this.run.fail( `${rival.spec.name} crossed the line first` );
					// race position: rings flown through, then distance to the next ring
					const R = s.targets;
					while ( this.rivalRing < R.length && rival.pos.clone().sub( R[ this.rivalRing ] ).dot( ( R[ this.rivalRing + 1 ] ?? R[ this.rivalRing ].clone().multiplyScalar( 2 ).sub( R[ this.rivalRing - 1 ] ) ).clone().sub( R[ this.rivalRing ] ) ) > 0 ) this.rivalRing ++;
					const ahead = s.stage !== this.rivalRing ? s.stage > this.rivalRing : me.distanceTo( R[ s.stage ] ?? me ) <= rival.pos.distanceTo( R[ s.stage ] ?? rival.pos );
					say( `Ring ${s.stage + 1} / ${R.length} · ${ahead ? '1st' : '2nd'} vs ${rival.spec.name}`, s.stage / R.length );

				} else say( `Ring ${s.stage + 1} / ${s.targets.length}`, s.stage / s.targets.length );
				break;

			}
			case 'race': {

				const rival = this.others[ 0 ];
				rival.drive( dt, st.rival.speed );
				const p = s.target, pad = this.padOf( st.to );
				if ( rival.parked ) return this.run.fail( `${rival.spec.name} landed first. The contract is theirs` );
				const there = Math.hypot( me.x - p.x, me.z - p.z ) < ( pad?.radius ?? 10 ) && Math.abs( me.y - p.y ) < 3;
				this.hold = there && car.landed && car.speed < 3 ? this.hold + dt : Math.max( 0, this.hold - dt * 2 );
				if ( this.hold > 0.7 ) return this.next( car, ctx );
				const lead = me.distanceTo( p ) < rival.pos.distanceTo( p );
				say( `Land at ${this.name( st.to )} before ${rival.spec.name} · ${lead ? 'ahead' : 'behind'} by ${Math.round( Math.abs( me.distanceTo( p ) - rival.pos.distanceTo( p ) ) )} m`, 1 - me.distanceTo( p ) / Math.max( 1, me.distanceTo( p ) + rival.pos.distanceTo( p ) ) );
				break;

			}
			case 'tail': {

				const a = this.actor!;
				const d = a.pos.distanceTo( me );
				// a nervous driver: it notices someone right behind it and drives a little faster
				const done = a.drive( dt, st.actor.speed * ( d < st.near * 1.6 ? 1.06 : 1 ) );
				s.target.copy( a.pos );
				const seen = d < st.near && ctx.los( me, a.pos );
				this.close = seen ? this.close + dt : Math.max( 0, this.close - dt * 0.5 );
				this.far = d > st.far ? this.far + dt : Math.max( 0, this.far - dt );
				if ( this.close > 5 ) return this.run.fail( `${a.spec.name} spotted you` );
				if ( this.far > 18 ) return this.run.fail( `You lost ${a.spec.name}` );
				if ( done ) return this.next( car, ctx );
				say( seen ? `Too close! Drop back (${Math.round( d )} m)` : d > st.far ? `Losing them! Close in (${Math.round( d )} m)` : `Tail ${a.spec.name} · stay ${st.near}–${st.far} m (${Math.round( d )} m)`, a.t );
				break;

			}
			case 'scan': {

				const a = this.actor!;
				if ( ! a.down ) a.drive( dt, a.parked ? 0 : a.spec.speed );
				s.target.copy( a.pos );
				const cam = ctx.camera.position, fwd = new THREE.Vector3( 0, 0, - 1 ).applyQuaternion( ctx.camera.quaternion );
				const to = a.pos.clone().add( new THREE.Vector3( 0, 0.8, 0 ) ).sub( cam ), d = to.length();
				const inView = fwd.angleTo( to ) < THREE.MathUtils.degToRad( 18 );
				const ok = d < st.range && inView && ctx.los( cam, a.pos.clone().add( new THREE.Vector3( 0, 0.8, 0 ) ) );
				this.hold = ok ? this.hold + dt : Math.max( 0, this.hold - dt * 0.15 );
				if ( this.hold >= st.seconds ) return this.next( car, ctx );
				// a moving target that reaches the end of its run before the scan completes has got away
				if ( st.actor && a.parked ) return this.run.fail( `${a.spec.name} got away before the scan finished` );
				say( ok ? `Scanning ${a.spec.name}… ${Math.round( this.hold / st.seconds * 100 )}%` : d > st.range ? `Get within ${st.range} m (${Math.round( d )} m)` : ! inView ? 'Aim the camera at the target' : 'Something is in the way', this.hold / st.seconds );
				break;

			}
			case 'takedown': {

				const a = this.actor!;
				const d = a.pos.distanceTo( me );
				if ( ! a.down ) {

					// fleeing: floors it when you're on its tail
					a.drive( dt, a.spec.speed * ( d < 40 ? 1.0 : 0.92 ) );
					if ( a.parked && a.t >= 1 ) return this.run.fail( `${a.spec.name} got away` );
					if ( inCar ) this.ram( car, a );

				} else {

					// forced down: the step ends when the wreck is on the street (so "land by it" points at the ground)
					a.drive( dt, 0 );
					if ( a.grounded ) this.hold += dt;
					if ( this.hold > 1.0 ) return this.next( car, ctx );

				}

				s.target.copy( a.pos );
				say( a.down ? `${a.spec.name} is going down` : `Ram ${a.spec.name}: ${st.hits - a.hp} / ${st.hits} hits (${Math.round( d )} m)`, ( st.hits - a.hp ) / st.hits );
				break;

			}
			case 'escort': {

				const a = this.actor!;
				const d = a.pos.distanceTo( me );
				// stops short of a blocker that's still in the way
				const block = this.others.find( ( b ) => ! b.down && ( b as any ).routeT > a.t && ( ( b as any ).routeT - a.t ) * a.L < 45 );
				const near = d < st.range;
				const done = a.drive( dt, near && ! block ? st.actor.speed : 0 );
				this.waitAway = near ? Math.max( 0, this.waitAway - dt ) : this.waitAway + dt;
				if ( this.waitAway > 35 ) return this.run.fail( `You left the ${st.actor.name} unprotected` );
				for ( const b of this.others ) { b.drive( dt, 0 ); if ( inCar && ! b.down ) this.ram( car, b ); }
				if ( done ) return this.next( car, ctx );
				s.target.copy( block && near ? block.pos : a.pos );
				say( block && near ? 'A hauler is blocking the route: ram it out of the way' : ! near ? `Stay with the ${st.actor.name} (${Math.round( d )} m, it waits for you)` : `Escort the ${st.actor.name}`, a.t );
				break;

			}
			case 'smash': {

				if ( this.smashed >= st.count ) return this.next( car, ctx );
				const flat = Math.hypot( me.x - s.target.x, me.z - s.target.z );
				say( flat > st.radius ? `Go to the marked block (${Math.round( flat )} m)` : `Knock down street lights: ${this.smashed} / ${st.count} (drive into them fast)`, this.smashed / st.count );
				break;

			}
			case 'evade': {

				this.evadeT += dt;
				s.target.copy( me );
				if ( ctx.stars() > 0 ) this.raised = true;
				else if ( ! this.raised ) { ctx.wanted( 0, st.stars, st.why ); break; }
				if ( this.raised && ctx.stars() === 0 ) { this.policeOn = false; return this.next( car, ctx ); }
				say( `Lose the police ${'★'.repeat( ctx.stars() )}: break line of sight and hide`, 0 );
				break;

			}

		}

	}

	/** Car-to-vehicle contact: a ram if we hit it hard enough. Bounces us off. */
	private ram( car: Vehicle, a: Actor ) {

		if ( this.ramCool > 0 ) return;
		const rel = car.root.position.clone().sub( a.pos );
		const local = rel.clone().applyQuaternion( a.g.quaternion.clone().invert() );
		if ( Math.abs( local.x ) > 2.0 || Math.abs( local.z ) > 4.4 || Math.abs( local.y ) > 1.8 ) return;
		const closing = car.velocity.clone().sub( a.vel ).dot( rel.clone().normalize().negate() );
		if ( closing < 5 ) return;
		this.ramCool = 0.8;
		a.hit( rel.clone().negate() );
		// bounce: keep the target's speed, plus a shove back out of it
		const n = rel.setY( 0 ).normalize();
		car.rb?.setLinvel( { x: a.vel.x * 0.9 + n.x * 6, y: Math.max( 1, car.velocity.y * 0.3 ), z: a.vel.z * 0.9 + n.z * 6 }, true );
		car.hull = Math.max( 0.05, car.hull - 0.04 );
		this.lastHull = car.hull; // our own rams don't count against the cargo
		car.onImpact( 10 + closing * 0.3 );
		this.run.onCheckpoint();

	}

	private name( w: Where ) {

		if ( 'pad' in w ) return w.pad;
		if ( 'street' in w ) return `the street by ${w.street}`;
		if ( 'kerb' in w ) return `the sidewalk by ${w.kerb}`;
		if ( 'roof' in w ) return `the roof of ${w.roof}`;
		if ( 'actor' in w ) return this.actor?.spec.name ?? 'the target';
		return 'the Kestrel roof';

	}

	get allowFoot() { const st = this.step; return !! st && ( st.do === 'foot' || st.do === 'board' ); }

	// ---------------------------------------------------------------- props

	private addItem( kind: ItemKind ) {

		const it = buildItem( kind );
		// how far out from the leg it hangs: about half its depth, so wide cases clear the thigh
		const bb = new THREE.Box3().setFromObject( it.obj );
		it.obj.userData.out = Math.min( 0.14, Math.max( 0.04, ( bb.max.z - bb.min.z ) * 0.35 ) );
		this.run.group.add( it.obj ); this.props.push( it.obj );
		return it;

	}

	/** Dress a foot step's spot (site props on the ground, with colliders) and set out the object to pick up. */
	private dressFoot( st: Extract<Step, { do: 'foot' }>, at: THREE.Vector3, ctx: MissionCtx ) {

		const back = backOf( st.to );
		this.spotYaw = Math.atan2( back.x, back.z );
		if ( st.site && ! ( 'actor' in st.to ) ) {

			const site = buildSite( st.site );
			const g = site.group;
			g.position.copy( at ); g.rotation.y = this.spotYaw;
			g.updateMatrixWorld( true );
			// drop each piece onto the surface under it; leave out any that would overhang a roof edge or sit in something
			const b = new THREE.Box3(), c = new THREE.Vector3();
			for ( const p of [ ...g.children ] ) {

				solidBox( p, b ); b.getCenter( c );
				const ix = ( b.max.x - b.min.x ) * 0.4, iz = ( b.max.z - b.min.z ) * 0.4;
				let top = - Infinity, ok = true;
				for ( const [ x, z ] of [ [ c.x, c.z ], [ c.x - ix, c.z - iz ], [ c.x + ix, c.z - iz ], [ c.x - ix, c.z + iz ], [ c.x + ix, c.z + iz ] ] ) {

					const y = ctx.ground( x, z, at.y );
					if ( y === null || Math.abs( y - at.y ) > 0.7 ) { ok = false; break; }
					top = Math.max( top, y );

				}
				if ( ok ) p.position.y += top - at.y; else g.remove( p );

			}
			g.updateMatrixWorld( true );
			// solid only if it can't be in the way: behind the spot (away from the road / pad) or 2 m+ off it
			const near = new THREE.Vector3();
			for ( const p of g.children ) {

				if ( ! p.userData.solid ) continue;
				solidBox( p, b ); b.clampPoint( at, near );
				const behind = near.clone().sub( at ).dot( back ) > 0.4;
				if ( behind || Math.hypot( near.x - at.x, near.z - at.z ) > 2 ) this.unsolid.push( ctx.solid( b.clone() ) );

			}
			this.run.group.add( g ); this.props.push( g );
			let onSite = false; site.spot.traverseAncestors( ( a ) => { if ( a === g ) onSite = true; } );
			this.spot = onSite ? site.spot.getWorldPosition( new THREE.Vector3() ) : null;

		}
		if ( ! this.spot ) this.spot = at.clone().setY( ctx.ground( at.x, at.z, at.y ) ?? at.y );
		this.arrowAt = 'actor' in st.to ? null : this.spot.clone();

		// the thing to pick up waits at the spot (taken from a vehicle: it only appears once you have it)
		if ( st.take && ! ( 'actor' in st.to ) ) {

			const it = this.resting = this.addItem( st.take );
			it.obj.position.copy( this.spot ); it.obj.rotation.y = this.spotYaw;

		}

	}

	/** A foot step finished: the object goes into your hand, or onto the drop spot. */
	private footDone( st: Extract<Step, { do: 'foot' }>, ctx: MissionCtx ) {

		if ( st.take ) {

			const it = this.resting ?? this.addItem( st.take );
			if ( this.resting ) this.liftFrom.copy( it.obj.position ); else this.liftFrom.copy( ctx.hand() ?? ctx.foot() ).y -= it.grip;
			this.held = it; this.resting = null; this.lift = 0;

		} else if ( st.drop && this.held ) {

			const o = this.held.obj;
			o.visible = true;
			this.dropTo = { obj: o, from: o.position.clone(), to: ( this.spot ?? ctx.foot() ).clone(), t: 0 };
			o.rotation.y = this.spotYaw;
			this.held = null;

		}

	}

	/** Carried objects hang from the right hand on foot and ride inside the car. */
	private updateProps( dt: number, ctx: MissionCtx ) {

		// the arrow: over this step's spot (over the target vehicle's door, over your car when boarding), on foot only
		this.clock += dt;
		const st = this.step;
		let aim: THREE.Vector3 | null = null;
		if ( ctx.mode() === 'foot' && st ) {

			if ( st.do === 'foot' ) aim = 'actor' in st.to ? this.s.target : this.arrowAt;
			else if ( st.do === 'board' ) aim = this.run.carPos;

		}
		if ( aim ) {

			if ( ! this.arrow ) { this.arrow = buildArrow(); this.run.group.add( this.arrow ); this.props.push( this.arrow ); }
			this.arrow.visible = true;
			this.arrow.position.set( aim.x, aim.y + ( st!.do === 'board' ? 2.6 : 2.1 ) + Math.sin( this.clock * 3 ) * 0.12, aim.z );
			this.arrow.rotation.y = this.clock * 1.2;

		} else if ( this.arrow ) this.arrow.visible = false;

		const d = this.dropTo;
		if ( d ) {

			d.t = Math.min( 1, d.t + dt / 0.35 );
			const k = d.t * d.t * ( 3 - 2 * d.t );
			d.obj.position.lerpVectors( d.from, d.to, k );
			if ( d.t >= 1 ) this.dropTo = null;

		}
		const h = this.held;
		if ( ! h ) return;
		const onFoot = ctx.mode() === 'foot';
		h.obj.visible = onFoot;
		if ( ! onFoot ) { this.lift = 1; return; }
		const hand = ctx.hand();
		if ( ! hand ) return;
		const yaw = ctx.yaw();
		// palm a little below the wrist joint, the object a touch out from the leg
		const want = _hold.copy( hand ).add( _side.set( Math.cos( yaw ), 0, - Math.sin( yaw ) ).multiplyScalar( h.obj.userData.out ?? 0.05 ) );
		want.y -= h.grip + 0.06;
		if ( this.lift < 1 ) {

			this.lift = Math.min( 1, this.lift + dt / 0.35 );
			const k = this.lift * this.lift * ( 3 - 2 * this.lift );
			h.obj.position.lerpVectors( this.liftFrom, want, k );

		} else h.obj.position.copy( want );
		h.obj.rotation.set( 0, yaw + Math.PI / 2, 0 ); // long side along the direction you walk

	}

	dispose() {

		this.actor?.dispose(); this.actor = null; this.others.forEach( ( o ) => o.dispose() ); this.others = [];
		// geometry is per prop; materials are shared (props.ts) and stay
		this.props.forEach( ( o ) => { o.removeFromParent(); o.traverse( ( m ) => ( m as THREE.Mesh ).geometry?.dispose() ); } ); this.props = [];
		this.unsolid.forEach( ( f ) => f() ); this.unsolid = [];
		this.held = this.resting = null; this.dropTo = null; this.parcels.clear();

	}

}

const _hold = new THREE.Vector3(), _side = new THREE.Vector3();
