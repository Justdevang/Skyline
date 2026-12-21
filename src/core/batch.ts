/**
 * Static batching (the classic game-engine trick): every mesh under `root` that never moves is
 * merged into ONE mesh per (material, shadow flags). 190 little rooftop props become ~10 draw
 * calls for the camera and ~10 per shadow cascade, instead of 190 each.
 *
 * Skipped: instanced / skinned meshes, anything named in `keep` (animated objects) and their
 * subtrees, and meshes whose geometry lacks the common attributes.
 */
import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export function staticBatch( root: THREE.Object3D, keep: string[] = [] ) {

	root.updateMatrixWorld( true );
	const inv = new THREE.Matrix4().copy( root.matrixWorld ).invert();
	const buckets = new Map<string, { mat: THREE.Material; cast: boolean; recv: boolean; geos: THREE.BufferGeometry[]; meshes: THREE.Mesh[] }>();

	const visit = ( o: THREE.Object3D ) => {

		if ( keep.includes( o.name ) ) return;
		const m = o as THREE.Mesh;
		if ( m.isMesh && m.children.length === 0 && ! ( m as any ).isInstancedMesh && ! ( m as any ).isSkinnedMesh && ! Array.isArray( m.material ) && m.visible && m.geometry.attributes.position && m.geometry.attributes.normal ) {

			const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
			for ( const k of Object.keys( g.attributes ) ) if ( k !== 'position' && k !== 'normal' && k !== 'uv' ) g.deleteAttribute( k );
			if ( ! g.attributes.uv ) g.setAttribute( 'uv', new THREE.Float32BufferAttribute( new Float32Array( g.attributes.position.count * 2 ), 2 ) );
			g.morphAttributes = {};
			g.applyMatrix4( new THREE.Matrix4().multiplyMatrices( inv, m.matrixWorld ) );
			const key = `${( m.material as THREE.Material ).uuid}|${m.castShadow}|${m.receiveShadow}`;
			let b = buckets.get( key );
			if ( ! b ) buckets.set( key, b = { mat: m.material as THREE.Material, cast: m.castShadow, recv: m.receiveShadow, geos: [], meshes: [] } );
			b.geos.push( g ); b.meshes.push( m );

		}

		for ( const c of [ ...o.children ] ) visit( c );

	};

	visit( root );
	let before = 0, after = 0;
	for ( const b of buckets.values() ) {

		before += b.meshes.length;
		if ( b.meshes.length < 2 ) continue; // nothing to gain
		const merged = mergeGeometries( b.geos, false );
		if ( ! merged ) continue;
		merged.computeBoundingSphere(); merged.computeBoundingBox();
		for ( const m of b.meshes ) { m.parent?.remove( m ); }
		const mesh = new THREE.Mesh( merged, b.mat );
		mesh.castShadow = b.cast; mesh.receiveShadow = b.recv;
		mesh.name = 'batched';
		mesh.matrixAutoUpdate = false;
		root.add( mesh );
		after ++;

	}

	return { before, after };

}
