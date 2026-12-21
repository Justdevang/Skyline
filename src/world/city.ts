/**
 * Procedural tech city on a regular road grid.
 *
 *  - 140 m grid: 22 m roads (asphalt + sidewalks) around 118 m blocks.
 *  - Blocks become downtown towers (single giant on a podium), quads of mid-rises, or low
 *    blocks on the outskirts. Lots that would clip an elevated highway are left empty.
 *  - The column north of the hero roof is the Central Axis: a park with a reflecting pool,
 *    so the sun stays visible between two hero towers.
 *  - Three tower shapes (box / octagon / cylinder), setback crowns, shop-front podiums,
 *    vertical LED edge strips, crown light rings, rooftop landing pads (mission points),
 *    roof clutter, masts with aviation lights.
 *  - Everything is instanced: the whole city is ~15 draw calls.
 *  - Every solid volume is registered as an AABB in `solids` for the flying car.
 */
import * as THREE from 'three/webgpu';
import { vec3, float, mix } from 'three/tsl';
import { todU } from './tod';
import { towerMaterial } from '../materials/tower';
import { roadMaterial, waterMaterial } from '../materials/road';
import { steelMaterial, concreteMaterial, emissiveMaterial, darkMaterial, scanMaterial } from '../materials/common';
import { mulberry } from '../materials/hologram';
import { STREET_Y, steamVents, GRID, solids, solidShape, pads, lowPads, reservedBlocks } from './layout';
import type { QualityPreset } from '../core/settings';
import { ChunkGrid, OcclusionBuffer } from './chunks';

export type Shape = 0 | 1 | 2; // box, octagon, cylinder
export interface Tower { x: number; z: number; w: number; d: number; base: number; top: number; shape: Shape; seed: number; style: number; hero?: boolean }

const PITCH = GRID.pitch;
const BLOCK = PITCH - GRID.roadHalf * 2; // 118 m

export class City {

	group = new THREE.Group();
	towers: Tower[] = [];
	/** spatially chunked instances (towers, LEDs, roof detail) with culling + LOD */
	grid = new ChunkGrid( 560 );
	occ = new OcclusionBuffer();
	private occBox = new THREE.Box3();
	private fwd = new THREE.Vector3();
	private cand: { t: Tower; d: number }[] = [];
	private rnd = mulberry( 2027 );

	constructor( quality: QualityPreset, private avoid: THREE.Vector3[] ) {

		this.layout( quality );
		this.buildTowers();
		this.buildPads(); // first: roof clutter, masts and labs keep off the pads
		this.buildDetails();
		this.buildFacadeDetail();
		this.grid.build();
		this.grid.group.userData.noCollide = true; // its pieces register exact colliders themselves
		this.group.add( this.grid.group );
		this.buildCards( quality );
		this.buildNearBuildings();
		this.buildGround();
		for ( const t of this.towers ) {

			const b = new THREE.Box3( new THREE.Vector3( t.x - t.w / 2, t.base, t.z - t.d / 2 ), new THREE.Vector3( t.x + t.w / 2, t.top, t.z + t.d / 2 ) );
			solids.push( b );
			if ( t.shape ) solidShape.set( b, { kind: t.shape === 2 ? 'cyl' : 'oct', x: t.x, z: t.z, r: t.w / 2 } );

		}

	}

	/** True if a footprint (with margin) would clip an elevated highway / rail. */
	private hitsHighway( x: number, z: number, w: number, d: number, top: number ) {

		for ( const p of this.avoid ) {

			if ( p.y > top + 4 ) continue;
			if ( Math.abs( p.x - x ) < w / 2 + 12 && Math.abs( p.z - z ) < d / 2 + 12 ) return true;

		}

		return false;

	}

	private add( t: Tower ) {

		if ( ! t.hero && this.hitsHighway( t.x, t.z, t.w, t.d, t.top ) ) return false;
		this.towers.push( t );
		return true;

	}

	private layout( q: QualityPreset ) {

		const r = this.rnd;
		for ( let i = GRID.iMin; i <= GRID.iMax; i ++ ) for ( let j = GRID.jMin; j <= GRID.jMax; j ++ ) {

			const cx = i * PITCH, cz = j * PITCH;
			if ( i === 0 && j === 0 ) continue; // hero block (hand-built)
			if ( i === 0 && j < 0 ) continue; // Central Axis park
			const reserved = reservedBlocks.get( `${i},${j}` );
			if ( reserved === 'plaza' ) {

				// Halcyon Spire: the city-centre landmark behind the plaza (the tallest tower in the city)
				this.add( { x: cx, z: cz - 30, w: 54, d: 54, base: STREET_Y, top: STREET_Y + 640, shape: 1, seed: 0.61, style: 0, hero: true } );
				this.add( { x: cx, z: cz - 30, w: 112, d: 52, base: STREET_Y, top: STREET_Y + 26, shape: 0, seed: 0.27, style: 1 } );
				continue;

			}
			if ( reserved ) continue;
			const dist = Math.hypot( cx, cz + 450 );
			if ( r() > q.cityDensity && dist > 700 ) continue;
			const downtown = Math.max( 0, 1 - dist / 1400 );
			const seed = r();

			// hero towers framing the sun on both sides of the Central Axis
			if ( Math.abs( i ) === 1 && ( j === - 2 || j === - 3 ) ) {

				const top = j === - 2 ? ( i < 0 ? 250 : 210 ) : ( i < 0 ? 330 : 380 );
				this.add( { x: cx + ( i < 0 ? 8 : - 8 ), z: cz, w: 70, d: 64, base: STREET_Y, top, shape: 0, seed, style: 0, hero: true } );
				this.podium( cx, cz, 104, 100, 22 + r() * 10, seed );
				continue;

			}

			const kind = r() < 0.25 + downtown * 0.5 ? 'giant' : r() < 0.75 ? 'quad' : 'low';
			if ( kind === 'giant' ) {

				const w = 56 + r() * 26, d = 56 + r() * 26;
				const top = STREET_Y + 120 + ( 160 + 320 * downtown ) * Math.pow( r(), 0.8 );
				const shape = ( r() < 0.65 ? 0 : r() < 0.5 ? 1 : 2 ) as Shape;
				this.add( { x: cx, z: cz, w: shape ? Math.min( w, d ) : w, d: shape ? Math.min( w, d ) : d, base: STREET_Y, top, shape, seed, style: 0 } );
				this.podium( cx, cz, 104 + r() * 8, 104 + r() * 8, 14 + r() * 18, seed );

			} else if ( kind === 'quad' ) {

				for ( const [ ox, oz ] of [ [ - 1, - 1 ], [ 1, - 1 ], [ - 1, 1 ], [ 1, 1 ] ] ) {

					if ( r() < 0.12 ) continue;
					const w = 34 + r() * 16, d = 34 + r() * 16;
					const top = STREET_Y + 40 + ( 70 + 230 * downtown ) * Math.pow( r(), 1.3 );
					const shape = ( r() < 0.72 ? 0 : r() < 0.5 ? 1 : 2 ) as Shape;
					const s = shape ? Math.min( w, d ) : 0;
					this.add( { x: cx + ox * 29, z: cz + oz * 29, w: s || w, d: s || d, base: STREET_Y, top, shape, seed: r(), style: r() < 0.5 ? 1 : 0 } );

				}

			} else {

				const w = 90 + r() * 20, d = 60 + r() * 40;
				this.add( { x: cx, z: cz, w, d, base: STREET_Y, top: STREET_Y + 18 + r() * 40, shape: 0, seed, style: 1 } );

			}

		}

	}

	/** Shop-front podium filling most of a block under a giant. */
	private podium( x: number, z: number, w: number, d: number, h: number, seed: number ) {

		this.add( { x, z, w: Math.min( w, BLOCK - 4 ), d: Math.min( d, BLOCK - 4 ), base: STREET_Y, top: STREET_Y + h, shape: 0, seed: ( seed * 7.3 ) % 1, style: 1 } );

	}

	private buildTowers() {

		const r = this.rnd;
		const extra: Tower[] = [];
		// setback crowns on tall towers
		for ( const t of this.towers ) {

			const h = t.top - t.base;
			if ( t.style === 0 && h > 160 && r() < 0.6 ) {

				const s = 0.55 + r() * 0.3, ch = 14 + r() * 40;
				extra.push( { ...t, w: t.w * s, d: t.d * s, base: t.top, top: t.top + ch } );
				if ( r() < 0.45 ) extra.push( { ...t, w: t.w * s * 0.55, d: t.d * s * 0.55, base: t.top + ch, top: t.top + ch + 10 + r() * 24 } );

			}

			if ( t.z > - 520 && t.z < - 60 && t.top < 40 && t.top > - 60 && r() < 0.3 ) steamVents.push( new THREE.Vector3( t.x + ( r() - 0.5 ) * t.w * 0.5, t.top, t.z ) );

		}

		this.towers.push( ...extra );

		// LOD chain per shape: cylinders drop from 32 → 14 → 8 sides with distance
		const box = new THREE.BoxGeometry( 1, 1, 1 ).translate( 0, 0.5, 0 );
		const cyl = ( n: number ) => new THREE.CylinderGeometry( 1, 1, 1, n ).translate( 0, 0.5, 0 );
		const lods: Record<Shape, THREE.BufferGeometry[]> = {
			0: [ box ],
			1: [ new THREE.CylinderGeometry( 1, 1, 1, 8 ).rotateY( Math.PI / 8 ).translate( 0, 0.5, 0 ) ],
			2: [ cyl( 32 ), cyl( 14 ), cyl( 8 ) ]
		};
		const mat = towerMaterial( { instanced: true } );
		for ( const shape of [ 0, 1, 2 ] as Shape[] ) {

			const items = this.towers.filter( ( t ) => t.shape === shape ).map( ( t ) => {

				const sx = shape ? t.w / 2 : t.w, sz = shape ? t.d / 2 : t.d;
				const matrix = new THREE.Matrix4().compose( new THREE.Vector3( t.x, t.base, t.z ), new THREE.Quaternion(), new THREE.Vector3( sx, t.top - t.base, sz ) );
				const bx = new THREE.Box3( new THREE.Vector3( t.x - t.w / 2, t.base, t.z - t.d / 2 ), new THREE.Vector3( t.x + t.w / 2, t.top, t.z + t.d / 2 ) );
				return { matrix, box: bx, attrs: [ t.seed, shape ? 1 : 0, shape ? t.w / 2 : 1, t.style ] };

			} );
			if ( items.length ) this.grid.add( `tower${shape}`, lods[ shape ], mat, items, { lodDist: [ 750, 1500 ], attrNames: [ 'aSeed', 'aShape', 'aRadius', 'aStyle' ], castShadow: true, receiveShadow: true, collide: false } );

		}

	}

	/** LED edge strips, crown rings, roof clutter, masts + aviation lights. */
	private buildDetails() {

		const r = this.rnd;
		const box = new THREE.BoxGeometry( 1, 1, 1 ).translate( 0, 0.5, 0 );
		const m = new THREE.Matrix4(), q = new THREE.Quaternion();
		const led: { m: THREE.Matrix4, c: THREE.Color }[] = [];
		const clutter: THREE.Matrix4[] = [], masts: THREE.Matrix4[] = [], beacons: THREE.Matrix4[] = [];
		const palette = [ new THREE.Color( 0.3, 3.2, 4.0 ), new THREE.Color( 4.0, 0.5, 2.6 ), new THREE.Color( 3.6, 2.6, 1.2 ), new THREE.Color( 2.6, 2.8, 3.2 ) ];

		for ( const t of this.towers ) {

			const h = t.top - t.base;
			// vertical LED strips on the corners of tall boxes
			if ( t.shape === 0 && t.style === 0 && h > 120 && r() < 0.55 ) {

				const c = palette[ Math.floor( r() * palette.length ) ];
				const len = h * ( 0.35 + r() * 0.65 );
				for ( const [ sx, sz ] of [ [ - 1, - 1 ], [ 1, - 1 ], [ - 1, 1 ], [ 1, 1 ] ] ) {

					m.compose( new THREE.Vector3( t.x + sx * ( t.w / 2 + 0.15 ), t.top - len, t.z + sz * ( t.d / 2 + 0.15 ) ), q, new THREE.Vector3( 0.5, len, 0.5 ) );
					led.push( { m: m.clone(), c } );

				}

			}

			// crown light ring
			if ( t.style === 0 && h > 90 && r() < 0.5 ) {

				const c = palette[ Math.floor( r() * palette.length ) ];
				for ( const [ w, d, ox, oz ] of [ [ t.w + 0.6, 0.5, 0, t.d / 2 ], [ t.w + 0.6, 0.5, 0, - t.d / 2 ], [ 0.5, t.d + 0.6, t.w / 2, 0 ], [ 0.5, t.d + 0.6, - t.w / 2, 0 ] ] ) {

					if ( t.shape !== 0 ) continue;
					m.compose( new THREE.Vector3( t.x + ox, t.top - 2.2, t.z + oz ), q, new THREE.Vector3( w, 0.6, d ) );
					led.push( { m: m.clone(), c } );

				}

			}

			if ( t.z < - 1300 ) continue;
			// a landing pad on this roof: keep its circle (plus a car length) clear
			const pad = [ ...pads, ...lowPads ].find( ( p ) => Math.abs( p.pos.x - t.x ) < 0.1 && Math.abs( p.pos.z - t.z ) < 0.1 );
			const onPad = ( x: number, z: number, half: number ) => !! pad && Math.hypot( x - pad.pos.x, z - pad.pos.z ) < pad.radius + half + 3;
			const k = 1 + Math.floor( r() * 4 );
			for ( let i = 0; i < k; i ++ ) {

				const s = new THREE.Vector3( 2 + r() * 6, 1.5 + r() * 4, 2 + r() * 6 );
				const x = t.x + ( r() - 0.5 ) * t.w * 0.6, z = t.z + ( r() - 0.5 ) * t.d * 0.6;
				if ( onPad( x, z, Math.hypot( s.x, s.z ) / 2 ) ) continue;
				m.compose( new THREE.Vector3( x, t.top, z ), q, s );
				clutter.push( m.clone() );

			}

			if ( h > 140 && r() < 0.4 ) {

				const mh = 15 + r() * 45;
				const p = new THREE.Vector3( t.x + ( r() - 0.5 ) * t.w * 0.3, t.top, t.z + ( r() - 0.5 ) * t.d * 0.3 );
				if ( onPad( p.x, p.z, 1 ) ) continue;
				m.compose( p, q, new THREE.Vector3( 0.8, mh, 0.8 ) ); masts.push( m.clone() );
				m.compose( p.clone().setY( t.top + mh ), q, new THREE.Vector3( 1.4, 1.4, 1.4 ) ); beacons.push( m.clone() );
				solids.push( new THREE.Box3( new THREE.Vector3( p.x - 1, t.top, p.z - 1 ), new THREE.Vector3( p.x + 1, t.top + mh, p.z + 1 ) ) );

			}

		}

		const ledMat = new THREE.MeshBasicNodeMaterial( { color: 0xffffff } );
		ledMat.colorNode = vec3( 1 ).mul( mix( float( 0.35 ), float( 2.4 ), todU.lamps ) ); // LED trims brighten at night
		const bb = ( g: THREE.BufferGeometry, mm: THREE.Matrix4 ) => { if ( ! g.boundingBox ) g.computeBoundingBox(); return g.boundingBox!.clone().applyMatrix4( mm ); };
		this.grid.add( 'led', [ box ], ledMat, led.map( ( l ) => ( { matrix: l.m, box: bb( box, l.m ), color: l.c } ) ), { hideBeyond: 2400 } );
		const steel = steelMaterial( new THREE.Color( 0.2, 0.2, 0.21 ), { rust: 0.35 } );
		// small-object culling: roof clutter vanishes past 650 m, masts past 1200 m
		this.grid.add( 'roofdetail', [ box ], steel, [ ...clutter, ...masts ].map( ( mm ) => ( { matrix: mm, box: bb( box, mm ) } ) ), { castShadow: true, receiveShadow: true, hideBeyond: 800 } );
		const sphere = new THREE.SphereGeometry( 0.5, 8, 6 );
		this.grid.add( 'beacons', [ sphere ], emissiveMaterial( 0xff2a1a, 30 ), beacons.map( ( mm ) => ( { matrix: mm, box: bb( sphere, mm ) } ) ) );

	}

	/**
	 * Architectural geometry on the box towers, so they read as buildings rather than textured boxes:
	 * roof parapets with a projecting cornice, precast floor bands (mechanical floors), corner piers,
	 * vertical aluminium fins on some curtain walls, street-level entrance canopies with downlights,
	 * and water tanks on mid-rise roofs. All instanced per chunk (a handful of draw calls), culled with
	 * distance, and visual only (the collision shapes stay the tower boxes). Uses its own random stream
	 * so the rest of the city (pads, cards) lays out exactly as before.
	 */
	private buildFacadeDetail() {

		const box = new THREE.BoxGeometry( 1, 1, 1 ).translate( 0, 0.5, 0 );
		const tank = new THREE.CylinderGeometry( 1, 1, 1, 16 ).translate( 0, 0.5, 0 );
		const q = new THREE.Quaternion();
		const M = ( x: number, y: number, z: number, sx: number, sy: number, sz: number ) => new THREE.Matrix4().compose( new THREE.Vector3( x, y, z ), q, new THREE.Vector3( sx, sy, sz ) );
		const stone: THREE.Matrix4[] = [], metal: THREE.Matrix4[] = [], piers: THREE.Matrix4[] = [], tanks: THREE.Matrix4[] = [], lights: THREE.Matrix4[] = [];
		const street = STREET_Y + 0.5;

		for ( const t of this.towers ) {

			if ( t.shape !== 0 || t.hero ) continue;
			const r = mulberry( Math.floor( t.seed * 1e6 ) + 17 );
			const h = t.top - t.base, hw = t.w / 2, hd = t.d / 2;
			// faces: [centre x, centre z, along-x?, half-length, outward x, outward z]
			const faces: [ number, number, boolean, number, number, number ][] = [
				[ t.x, t.z + hd, true, hw, 0, 1 ], [ t.x, t.z - hd, true, hw, 0, - 1 ],
				[ t.x + hw, t.z, false, hd, 1, 0 ], [ t.x - hw, t.z, false, hd, - 1, 0 ]
			];
			/** a strip along a face: `out` metres proud of the wall, `th` deep, from y0 to y0 + sy */
			const strip = ( list: THREE.Matrix4[], f: typeof faces[ 0 ], y0: number, sy: number, out: number, th: number, len = f[ 3 ] * 2, along = 0 ) => {

				const [ cx, cz, ax, , ox, oz ] = f;
				const px = cx + ox * ( out - th / 2 ) + ( ax ? along : 0 ), pz = cz + oz * ( out - th / 2 ) + ( ax ? 0 : along );
				list.push( ax ? M( px, y0, pz, len, sy, th ) : M( px, y0, pz, th, sy, len ) );

			};

			// roof: parapet wall + projecting cornice
			if ( h > 8 ) for ( const f of faces ) {

				strip( stone, f, t.top, 1.1, 0.05, 0.35, f[ 3 ] * 2 + 0.1 );
				strip( stone, f, t.top - 0.7, 0.7, 0.45, 0.5, f[ 3 ] * 2 + 0.9 );

			}

			// precast floor bands every few storeys (mechanical floors / spandrel slabs)
			if ( h > 50 ) {

				const gap = 18 + Math.floor( r() * 4 ) * 6;
				for ( let y = t.base + ( t.base <= street ? 11 : gap ); y < t.top - 7; y += gap ) for ( const f of faces ) strip( stone, f, y, 0.75, 0.4, 0.55, f[ 3 ] * 2 + 0.8 );

			}

			// corner piers (not on the tall LED-strip towers: their light strips run up the corners)
			if ( h > 36 && h <= 120 && r() < 0.55 ) for ( const [ sx, sz ] of [ [ - 1, - 1 ], [ 1, - 1 ], [ - 1, 1 ], [ 1, 1 ] ] ) piers.push( M( t.x + sx * ( hw - 0.15 ), t.base, t.z + sz * ( hd - 0.15 ), 1.3, h - 0.7, 1.3 ) );

			// vertical aluminium fins on some modern towers
			if ( t.style === 0 && h > 70 && r() < 0.3 ) {

				const sp = 4 + r() * 2.5;
				for ( const f of faces ) {

					const n = Math.floor( ( f[ 3 ] * 2 - 2 ) / sp );
					for ( let i = 1; i < n; i ++ ) strip( metal, f, t.base + ( t.base <= street ? 6 : 0 ), h - 1.6 - ( t.base <= street ? 6 : 0 ), 0.7, 0.22, 0.7, - f[ 3 ] + 1 + i * ( f[ 3 ] * 2 - 2 ) / n );

				}

			}

			// street level: entrance canopies with a warm downlight strip under the front edge
			if ( t.base <= street && t.z > - 1500 ) for ( const f of faces ) {

				if ( r() < 0.35 || f[ 3 ] < 6 ) continue;
				const len = Math.min( f[ 3 ] * 1.4, 7 + r() * 12 ), at = ( r() - 0.5 ) * ( f[ 3 ] * 2 - len );
				strip( metal, f, t.base + 4.3, 0.3, 2.4, 2.4, len, at );
				strip( lights, f, t.base + 4.22, 0.08, 2.25, 0.12, len - 0.4, at );

			}

			// water tanks on mid-rise roofs
			if ( h > 15 && h < 130 && t.w > 16 && t.d > 16 && r() < 0.45 ) {

				const rad = 1.5 + r() * 1.2, th = 3 + r() * 2.5;
				const sx = r() < 0.5 ? - 1 : 1, sz = r() < 0.5 ? - 1 : 1;
				const tx = t.x + sx * ( hw - rad - 2 ), tz = t.z + sz * ( hd - rad - 2 );
				tanks.push( M( tx, t.top + 1.4, tz, rad, th, rad ) );
				for ( const [ lx, lz ] of [ [ - 0.6, - 0.6 ], [ 0.6, - 0.6 ], [ - 0.6, 0.6 ], [ 0.6, 0.6 ] ] ) metal.push( M( tx + lx * rad, t.top, tz + lz * rad, 0.18, 1.45, 0.18 ) );

			}

		}

		const bb = ( g: THREE.BufferGeometry, mm: THREE.Matrix4 ) => { if ( ! g.boundingBox ) g.computeBoundingBox(); return g.boundingBox!.clone().applyMatrix4( mm ); };
		const items = ( g: THREE.BufferGeometry, l: THREE.Matrix4[] ) => l.map( ( mm ) => ( { matrix: mm, box: bb( g, mm ) } ) );
		const opts = ( far: number, shadow: boolean ) => ( { castShadow: shadow, receiveShadow: true, hideBeyond: far, collide: false } );
		this.grid.add( 'fx-stone', [ box ], scanMaterial( 'precast', { tile: 2.4, level: 0.5, rough: 0.9 } ), items( box, stone ), opts( 1100, true ) );
		this.grid.add( 'fx-piers', [ box ], scanMaterial( 'cladding', { tile: 3, level: 0.7, rough: 0.7, metal: 0.4 } ), items( box, piers ), opts( 1300, true ) );
		this.grid.add( 'fx-metal', [ box ], steelMaterial( new THREE.Color( 0.07, 0.075, 0.08 ), { rough: 0.32, metal: 0.85 } ), items( box, metal ), opts( 700, false ) );
		this.grid.add( 'fx-tanks', [ tank ], steelMaterial( new THREE.Color( 0.22, 0.21, 0.2 ), { rust: 0.5 } ), items( tank, tanks ), opts( 700, true ) );
		this.grid.add( 'fx-lights', [ box ], emissiveMaterial( 0xffd7a8, 6, 0.15 ), items( box, lights ), opts( 600, false ) );
		console.info( '[skyline] facade detail', JSON.stringify( { stone: stone.length, piers: piers.length, metal: metal.length, tanks: tanks.length, lights: lights.length } ) );

	}

	/** Rooftop landing pads on flat roofs that are reachable (mission pickup / drop-off points). */
	private buildPads() {

		const r = mulberry( 77 );
		// an elevated highway or the maglev passing over the roof would block the descent onto the pad
		const underDeck = ( t: Tower ) => { const rad = Math.min( 10, Math.min( t.w, t.d ) * 0.32 ) + 12; return this.avoid.some( ( p ) => p.y > t.top && Math.abs( p.x - t.x ) < t.w / 2 + rad && Math.abs( p.z - t.z ) < t.d / 2 + rad ); };
		const names = [ 'Halcyon Tower', 'Meridian One', 'Kurei Heights', 'Axiom Spire', 'Vanta Point', 'Solace Hub', 'Orbital Plaza', 'Neokai Center', 'Zenith Labs', 'Nova Arc', 'Helix Yard', 'Quantum Row', 'Ion Terrace', 'Lumen Deck', 'Cobalt Exchange', 'Atlas Medical', 'Echo Studios', 'Prism Arcade' ];
		const cand = this.towers.filter( ( t ) => t.shape === 0 && t.style === 0 && t.top - t.base > 80 && Math.hypot( t.x, t.z + 400 ) < 1200 && ! underDeck( t ) && ! this.towers.some( ( o ) => o !== t && o.base >= t.top - 0.5 && Math.abs( o.x - t.x ) < t.w / 2 && Math.abs( o.z - t.z ) < t.d / 2 ) );
		cand.sort( () => r() - 0.5 );
		const high = cand.slice( 0, names.length );
		// low-rise roofs (12–60 m) with open sky above: nothing taller covers the pad
		const lowNames = [ 'Kessel Market', 'Rowan Clinic', 'Dockside Noodle Bar', 'Ferro Works', 'Lantern Lofts', 'Corvid Records', 'Marrow St Deli', 'Halcyon Post', 'Tidewater Pharmacy', 'Saltline Garage', 'Ember Bakery', 'Northgate Laundry' ];
		const covered = ( t: Tower, rad: number ) => this.towers.some( ( o ) => o !== t && o.top > t.top + 0.5 && Math.abs( o.x - t.x ) < o.w / 2 + rad + 4 && Math.abs( o.z - t.z ) < o.d / 2 + rad + 4 );
		const low = this.towers.filter( ( t ) => t.shape === 0 && ! t.hero && t.top - t.base > 12 && t.top - t.base < 60 && Math.min( t.w, t.d ) > 18 && Math.hypot( t.x, t.z + 400 ) < 1100 && ! underDeck( t ) && ! covered( t, Math.min( 10, Math.min( t.w, t.d ) * 0.32 ) ) );
		low.sort( () => r() - 0.5 );
		const lowChosen = low.slice( 0, lowNames.length );
		const chosen = [ ...high, ...lowChosen ];
		const padGeo = new THREE.CylinderGeometry( 1, 1, 0.4, 40 ).translate( 0, 0.2, 0 );
		const ringGeo = new THREE.TorusGeometry( 1, 0.04, 6, 48 ).rotateX( Math.PI / 2 );
		const padMesh = new THREE.InstancedMesh( padGeo, scanMaterial( 'cladding', { tile: 3, level: 0.9, rough: 0.8, metal: 0.3 } ), chosen.length );
		const ringMesh = new THREE.InstancedMesh( ringGeo, emissiveMaterial( 0x45e6ff, 6, 0.3 ), chosen.length * 2 );
		const m = new THREE.Matrix4();
		chosen.forEach( ( t, i ) => {

			const rad = Math.min( 10, Math.min( t.w, t.d ) * 0.32 );
			const p = new THREE.Vector3( t.x, t.top, t.z );
			m.compose( p, new THREE.Quaternion(), new THREE.Vector3( rad, 1, rad ) ); padMesh.setMatrixAt( i, m );
			m.compose( p.clone().setY( t.top + 0.45 ), new THREE.Quaternion(), new THREE.Vector3( rad * 0.95, 1, rad * 0.95 ) ); ringMesh.setMatrixAt( i * 2, m );
			m.compose( p.clone().setY( t.top + 0.45 ), new THREE.Quaternion(), new THREE.Vector3( rad * 0.55, 1, rad * 0.55 ) ); ringMesh.setMatrixAt( i * 2 + 1, m );
			if ( i < high.length ) pads.push( { pos: p.clone().setY( t.top + 0.4 ), radius: rad, name: names[ i ] } );
			else lowPads.push( { pos: p.clone().setY( t.top + 0.4 ), radius: rad, name: lowNames[ i - high.length ] } );

		} );
		padMesh.receiveShadow = true;
		for ( const im of [ padMesh, ringMesh ] ) { im.computeBoundingSphere(); this.group.add( im ); }

	}

	/** Far skyline impostor cards behind the grid, sitting in the thickest haze. */
	private buildCards( q: QualityPreset ) {

		const r = this.rnd;
		const plane = new THREE.PlaneGeometry( 1, 1 ); plane.translate( 0, 0.5, 0 );
		const n = Math.round( 220 * q.cityDensity );
		const attrs = { seed: new Float32Array( n ), shape: new Float32Array( n ), rad: new Float32Array( n ).fill( 1 ), style: new Float32Array( n ) };
		const mesh = new THREE.InstancedMesh( plane, towerMaterial( { instanced: true } ), n );
		const m = new THREE.Matrix4();
		for ( let i = 0; i < n; i ++ ) {

			const z = GRID.jMin * PITCH - 320 - r() * 900, x = ( r() * 2 - 1 ) * 3200;
			const w = 40 + r() * 90, h = 160 + r() * 460 * ( 1 - Math.abs( x ) / 3600 );
			m.compose( new THREE.Vector3( x, STREET_Y, z ), new THREE.Quaternion(), new THREE.Vector3( w, h, 1 ) );
			mesh.setMatrixAt( i, m );
			attrs.seed[ i ] = r();

		}

		plane.setAttribute( 'aSeed', new THREE.InstancedBufferAttribute( attrs.seed, 1 ) );
		plane.setAttribute( 'aShape', new THREE.InstancedBufferAttribute( attrs.shape, 1 ) );
		plane.setAttribute( 'aRadius', new THREE.InstancedBufferAttribute( attrs.rad, 1 ) );
		plane.setAttribute( 'aStyle', new THREE.InstancedBufferAttribute( attrs.style, 1 ) );
		mesh.computeBoundingSphere();
		this.group.add( mesh );

	}

	/** Hand-placed buildings in the hero block: round glass tower (left) and an industrial block (right). */
	private buildNearBuildings() {

		const R = 17;
		const cyl = new THREE.Mesh( new THREE.CylinderGeometry( R, R, 1, 64 ).translate( 0, 0.5, 0 ), towerMaterial( { cylindrical: true, radius: R, seed: 0.05, glassTint: new THREE.Color( 0.05, 0.07, 0.08 ) } ) );
		cyl.position.set( - 38, STREET_Y, - 30 ); cyl.scale.y = 230 - STREET_Y;
		cyl.castShadow = true; cyl.receiveShadow = true; cyl.userData.noCollide = true;
		this.group.add( cyl );
		// its collider is registered from this.towers below, as a true cylinder
		const ring = new THREE.Mesh( new THREE.CylinderGeometry( R + 1.2, R + 1.2, 3, 64, 1, true ), steelMaterial( new THREE.Color( 0.12, 0.12, 0.13 ), { rust: 0.2 } ) );
		ring.position.set( - 38, 40, - 30 );
		this.group.add( ring );

		const block = new THREE.Mesh( new THREE.BoxGeometry( 25, 1, 34 ).translate( 0, 0.5, 0 ), towerMaterial( { seed: 0.93 } ) );
		block.position.set( 46.5, STREET_Y, - 42 ); block.scale.y = 70 - STREET_Y;
		block.castShadow = true; block.receiveShadow = true; block.userData.noCollide = true;
		this.group.add( block );
		this.towers.push( { x: 46.5, z: - 42, w: 25, d: 34, base: STREET_Y, top: 70, shape: 0, seed: 0.93, style: 0, hero: true } );
		this.towers.push( { x: - 38, z: - 30, w: 34, d: 34, base: STREET_Y, top: 230, shape: 2, seed: 0.05, style: 0, hero: true } );

	}

	private buildGround() {

		const g = new THREE.Mesh( new THREE.PlaneGeometry( 9000, 9000 ), roadMaterial() );
		g.rotation.x = - Math.PI / 2;
		g.position.y = STREET_Y;
		g.receiveShadow = true; g.userData.noCollide = true; // physics has a ground slab
		this.group.add( g );

		// Central Axis reflecting pool + stone edge
		const len = 1750, z0 = - 82;
		const pool = new THREE.Mesh( new THREE.PlaneGeometry( 34, len ), waterMaterial() );
		pool.rotation.x = - Math.PI / 2;
		pool.position.set( 0, STREET_Y + 0.25, z0 - len / 2 ); pool.userData.noCollide = true;
		this.group.add( pool );
		const edge = concreteMaterial( new THREE.Color( 0.4, 0.38, 0.35 ) );
		for ( const sx of [ - 1, 1 ] ) {

			const e = new THREE.Mesh( new THREE.BoxGeometry( 1.2, 0.8, len ), edge );
			e.position.set( sx * 17.6, STREET_Y + 0.4, z0 - len / 2 );
			e.receiveShadow = true;
			this.group.add( e );

		}

		solids.push( new THREE.Box3( new THREE.Vector3( - 4500, STREET_Y - 50, - 4500 ), new THREE.Vector3( 4500, STREET_Y, 4500 ) ) );

	}


	/**
	 * Per-frame visibility: rasterise the biggest nearby towers into the occlusion buffer, then
	 * cull + LOD the chunks. Returns the buffer so traffic can be occlusion-tested too.
	 */
	updateVisibility( camera: THREE.PerspectiveCamera ) {

		const occ = this.occ;
		occ.begin( camera );
		const c = camera.position;
		const fwd = this.fwd.set( 0, 0, - 1 ).applyQuaternion( camera.quaternion );
		// candidate occluders: tall, wide towers within 700 m, in front of the camera, nearest first
		const cand = this.cand;
		cand.length = 0;
		for ( const t of this.towers ) {

			if ( t.top - t.base < 35 || Math.min( t.w, t.d ) < 14 ) continue;
			const dx = t.x - c.x, dz = t.z - c.z;
			const d = Math.hypot( dx, dz );
			if ( d > 700 || dx * fwd.x + dz * fwd.z < - 40 ) continue;
			cand.push( { t, d } );

		}

		cand.sort( ( a, b ) => a.d - b.d );
		for ( let i = 0; i < Math.min( 40, cand.length ); i ++ ) {

			const t = cand[ i ].t;
			// round towers: use the inscribed square so the occluder never covers more than the tower
			const k = t.shape === 0 ? 0.5 : 0.35;
			this.occBox.min.set( t.x - t.w * k, t.base, t.z - t.d * k );
			this.occBox.max.set( t.x + t.w * k, t.top, t.z + t.d * k );
			if ( this.occBox.containsPoint( c ) ) continue;
			occ.addOccluder( this.occBox );

		}

		this.grid.update( camera, occ );
		return occ;

	}

}

export { darkMaterial };
