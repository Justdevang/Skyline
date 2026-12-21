/**
 * Photo-scanned PBR texture sets (Poly Haven, CC0), packed for the web:
 *   <name>_col : RGB = albedo (sRGB), A = roughness
 *   <name>_nrm : RGB = tangent-space normal (OpenGL convention)
 * All sets ship in ONE json file of base64 WebP images (the artifact host serves json/js only),
 * decoded with createImageBitmap so no data: URL fetch is needed.
 *
 * Sampling helpers: world-space planar / triplanar projection with a cheap "de-tiling" trick
 * (a second, rotated + scaled sample blended by low-frequency noise) so repeats aren't visible.
 */
import * as THREE from 'three/webgpu';
import { texture, vec2, vec3, vec4, float, mix, abs, pow, mx_noise_float, normalize, dot, max } from 'three/tsl';

export type TexSet = { col: THREE.Texture; nrm: THREE.Texture };
export const TEX: Record<string, TexSet> = {};
export const texReady = () => Object.keys( TEX ).length > 0;

function b64ToBlob( b64: string, type = 'image/webp' ) {

	const bin = atob( b64 );
	const u8 = new Uint8Array( bin.length );
	for ( let i = 0; i < bin.length; i ++ ) u8[ i ] = bin.charCodeAt( i );
	return new Blob( [ u8 ], { type } );

}

/** `src`: the pack's URL, or an already-fetched pack (a higher-resolution pack loaded on top replaces those sets). */
export async function loadTexturePack( src: string | Record<string, string>, anisotropy = 8, onProgress?: ( p: number ) => void ) {

	try {

		let pack: Record<string, string>;
		if ( typeof src === 'string' ) {

			const res = await fetch( src );
			if ( ! res.ok ) throw new Error( `${res.status}` );
			pack = await res.json();

		} else pack = src;
		const names = Object.keys( pack );
		let done = 0;
		await Promise.all( names.map( async ( key ) => {

			const bmp = await createImageBitmap( b64ToBlob( pack[ key ] ), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' } as ImageBitmapOptions );
			const t = new THREE.Texture( bmp as any );
			t.wrapS = t.wrapT = THREE.RepeatWrapping;
			t.flipY = false;
			t.anisotropy = anisotropy;
			t.generateMipmaps = true;
			t.minFilter = THREE.LinearMipmapLinearFilter;
			t.magFilter = THREE.LinearFilter;
			const [ set, kind ] = [ key.slice( 0, key.lastIndexOf( '_' ) ), key.slice( key.lastIndexOf( '_' ) + 1 ) ];
			t.colorSpace = kind === 'col' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
			t.needsUpdate = true;
			( TEX[ set ] ??= {} as TexSet )[ kind as 'col' | 'nrm' ] = t;
			onProgress?.( ++ done / names.length );

		} ) );

	} catch ( e ) {

		if ( typeof src !== 'string' ) { console.warn( '[skyline] HD texture pack skipped', e ); return; }
		console.info( '[skyline] no local texture pack, streaming scans from Poly Haven', e );
		await loadFromPolyHaven( anisotropy, onProgress );

	}

}

/** Poly Haven asset id → our set name. CC0, https://polyhaven.com */
export const PH_SETS: Record<string, string> = {
	asphalt_02: 'asphalt', concrete_tiles: 'sidewalk', concrete_floor_worn_001: 'plaza', concrete_wall_008: 'wall',
	rusty_metal_02: 'rust', metal_plate: 'metal', gravel_concrete: 'roof'
};

/**
 * Fallback: fetch the 1K JPG maps straight from Poly Haven's CDN (CORS-enabled) and pack
 * albedo + roughness into one RGBA texture in the browser. Never blocks the game for long:
 * a set that fails just stays procedural.
 */
async function loadFromPolyHaven( anisotropy: number, onProgress?: ( p: number ) => void, res = '1k' ) {

	const base = 'https://dl.polyhaven.org/file/ph-assets/Textures/jpg';
	const ids = Object.keys( PH_SETS );
	let done = 0;
	const pixels = async ( url: string ) => {

		const r = await fetch( url, { mode: 'cors' } );
		if ( ! r.ok ) throw new Error( `${r.status} ${url}` );
		const bmp = await createImageBitmap( await r.blob(), { colorSpaceConversion: 'none' } as ImageBitmapOptions );
		const c = new OffscreenCanvas( bmp.width, bmp.height );
		const x = c.getContext( '2d', { willReadFrequently: true } )!;
		x.drawImage( bmp, 0, 0 );
		return x.getImageData( 0, 0, bmp.width, bmp.height );

	};

	const mk = ( data: Uint8Array, w: number, h: number, srgb: boolean ) => {

		const t = new THREE.DataTexture( data, w, h, THREE.RGBAFormat );
		t.wrapS = t.wrapT = THREE.RepeatWrapping;
		t.anisotropy = anisotropy;
		t.generateMipmaps = true;
		t.minFilter = THREE.LinearMipmapLinearFilter;
		t.magFilter = THREE.LinearFilter;
		t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
		t.needsUpdate = true;
		return t;

	};

	const withTimeout = <T>( p: Promise<T>, ms: number ) => Promise.race( [ p, new Promise<T>( ( _, rej ) => setTimeout( () => rej( new Error( 'timeout' ) ), ms ) ) ] );
	await Promise.all( ids.map( async ( id ) => {

		try {

			const u = ( k: string ) => `${base}/${res}/${id}/${id}_${k}_${res}.jpg`;
			const [ diff, rough, nrm ] = await withTimeout( Promise.all( [ pixels( u( 'diff' ) ), pixels( u( 'rough' ) ), pixels( u( 'nor_gl' ) ) ] ), 25000 );
			const { width: w, height: h } = diff;
			const col = new Uint8Array( diff.data.buffer.slice( 0 ) );
			for ( let i = 0; i < w * h; i ++ ) col[ i * 4 + 3 ] = rough.data[ i * 4 ];
			// rows load top-first (v grows down the image), so flip the GL normal's green to match
			const n8 = new Uint8Array( nrm.data.buffer.slice( 0 ) );
			for ( let i = 0; i < w * h; i ++ ) n8[ i * 4 + 1 ] = 255 - n8[ i * 4 + 1 ];
			TEX[ PH_SETS[ id ] ] = { col: mk( col, w, h, true ), nrm: mk( n8, w, h, false ) };

		} catch ( e ) {

			console.warn( `[skyline] texture ${id} unavailable`, e );

		}

		onProgress?.( ++ done / ids.length );

	} ) );

}

/**
 * Sample a set on a horizontal plane (xz in metres) with de-tiling.
 * Returns { col (vec3 albedo), rough (float), nrm (vec3 tangent-space normal, xz-plane) }.
 */
export function samplePlanar( set: TexSet, xz: any, metresPerTile: number ) {

	const uv = xz.div( metresPerTile );
	// second sample: rotated ~37°, scaled 0.73, offset — blended by large-scale noise
	const c = Math.cos( 0.65 ), s = Math.sin( 0.65 );
	const uv2 = vec2( uv.x.mul( c ).sub( uv.y.mul( s ) ), uv.x.mul( s ).add( uv.y.mul( c ) ) ).mul( 0.73 ).add( vec2( 0.31, 0.57 ) );
	const w = mx_noise_float( vec3( xz.x, 0, xz.y ).mul( 0.6 / metresPerTile ) ).mul( 0.5 ).add( 0.5 ).smoothstep( 0.35, 0.65 );
	const a = texture( set.col, uv ), b = texture( set.col, uv2 );
	const na = texture( set.nrm, uv ), nb = texture( set.nrm, uv2 );
	const col4 = mix( a, b, w );
	const n = mix( na.xyz, nb.xyz, w );
	return { col: col4.rgb, rough: col4.a, nrm: n, mask: w };

}

/**
 * World-space triplanar for arbitrary geometry (walls, props). `p` world position, `n` world normal.
 * Normal returned already in WORLD space (whiteout-blended), for use as a bump-free normalNode
 * via `transformNormalToView`.
 */
export function sampleTriplanar( set: TexSet, p: any, n: any, metresPerTile: number ) {

	const bw = pow( abs( n ), vec3( 4 ) );
	const wsum = bw.x.add( bw.y ).add( bw.z );
	const w = bw.div( wsum );
	const sx = p.zy.div( metresPerTile ), sy = p.xz.div( metresPerTile ), sz = p.xy.div( metresPerTile );
	const cx = texture( set.col, sx ), cy = texture( set.col, sy ), cz = texture( set.col, sz );
	const col4 = cx.mul( w.x ).add( cy.mul( w.y ) ).add( cz.mul( w.z ) );
	// whiteout normal blend
	const tn = ( t: any ) => t.xyz.mul( 2 ).sub( 1 );
	const nx = tn( texture( set.nrm, sx ) ), ny = tn( texture( set.nrm, sy ) ), nz = tn( texture( set.nrm, sz ) );
	const sgn = n.sign();
	const wnX = vec3( nx.z.mul( sgn.x ), nx.y, nx.x ); // tangent (zy) → world
	const wnY = vec3( ny.x, ny.z.mul( sgn.y ), ny.y );
	const wnZ = vec3( nz.x, nz.y, nz.z.mul( sgn.z ) );
	const wn = normalize( wnX.mul( w.x ).add( wnY.mul( w.y ) ).add( wnZ.mul( w.z ) ).add( n.mul( 0.5 ) ) );
	return { col: col4.rgb, rough: col4.a, nrmWorld: wn };

}

export { vec4, float, dot, max };
