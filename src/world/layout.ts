/**
 * Shared world layout numbers. Units: metres, Y-up. The player's rooftop deck is at y = 0,
 * street level is far below at STREET_Y, the sun sits low in the -Z direction (north) so the
 * default view looks straight into golden-hour backlight.
 */
import * as THREE from 'three/webgpu';

export const STREET_Y = - 170;
export const SUN_ELEVATION_DEG = 10.5;
export const SUN_AZIMUTH_DEG = 3.5; // + = toward +X (right)
export const SUN_COLOR = new THREE.Color( '#FFC98A' );

export const sunDirection = new THREE.Vector3().setFromSphericalCoords(
	1,
	THREE.MathUtils.degToRad( 90 - SUN_ELEVATION_DEG ),
	THREE.MathUtils.degToRad( 180 - SUN_AZIMUTH_DEG ) // three's theta=0 is +Z; 180° is -Z
);

/** Player spawn on the rooftop, near the front-left drop. */
export const SPAWN = new THREE.Vector3( 0.4, 0, - 0.9 );
export const SPAWN_YAW = 0.06; // radians, 0 = facing -Z (toward the sun)

/** Waypoint shown on the compass (top of the right-hand hero tower). */
export const WAYPOINT = new THREE.Vector3( 70, 160, - 330 );

/** Steam vents (world positions of vent outlets). Filled by hero / city builders. */
export const steamVents: THREE.Vector3[] = [];

/** Collider boxes (oriented) collected by world builders, merged into one BVH by the player. */
export interface ColliderBox { center: THREE.Vector3; size: THREE.Vector3; rotY: number }
export const colliders: ColliderBox[] = [];
export function addCollider( center: THREE.Vector3, size: THREE.Vector3, rotY = 0 ) {

	colliders.push( { center: center.clone(), size: size.clone(), rotY } );

}

// ------------------------------------------------------------------ city grid (game)

/**
 * Regular road grid: road centre-lines at x = offset + k·pitch and z = offset + k·pitch.
 * The hero rooftop block is centred on the origin; the column x ∈ (-59, 59) north of it is the
 * Central Axis park + reflecting pool, which keeps the view to the sun open.
 */
export const GRID = {
	pitch: 140,
	offset: 70,
	roadHalf: 11, // half-width of road incl. sidewalks
	sidewalk: 3,
	iMin: - 13, iMax: 13, // block columns (block centre x = i·pitch)
	jMin: - 17, jMax: 8 // block rows (block centre z = j·pitch)
};

/** Where the player's car waits on the rooftop (also the "home pad" for missions). */
export const CAR_SPAWN = new THREE.Vector3( 5.2, 0, 14.5 );
export const CAR_SPAWN_YAW = 0;

/** Axis-aligned solid boxes the flying car collides with (filled by the city / hero builders). */
export const solids: THREE.Box3[] = [];

/** Round / octagonal towers: their entry in `solids` is only the bounding box; the real shape is here,
 *  so physics, the chase camera and near-miss scoring use the wall you can actually see. */
export interface SolidShape { kind: 'cyl' | 'oct'; x: number; z: number; r: number }
export const solidShape = new Map<THREE.Box3, SolidShape>();

/** Visible static geometry that also needs a collider (instanced props, lamp posts, highway pillars…).
 *  Physics builds exact rotated boxes for box geometry and triangle meshes for everything else. */
export interface ColliderSource { name: string; geo: THREE.BufferGeometry; matrices: THREE.Matrix4[] }
export const colliderSources: ColliderSource[] = [];

/** Rooftop landing pads (mission pickup / drop-off points). */
export interface Pad { pos: THREE.Vector3; radius: number; name: string }
export const pads: Pad[] = [];
/** Pads on low-rise roofs down between the towers (street-level missions). */
export const lowPads: Pad[] = [];

/** Sample points along elevated highways / rails (mission routes keep clear of them). */
export const highwayPts: THREE.Vector3[] = [];

/** Blocks taken by landmark districts ("i,j" → district); the City leaves them empty. */
export const reservedBlocks = new Map<string, string>();
