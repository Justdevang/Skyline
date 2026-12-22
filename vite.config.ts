import { defineConfig } from 'vite';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';

// size + content hash of every asset, for the loading bar and cache-safe URLs (src/core/assets.ts)
const assets = Object.fromEntries( ( readdirSync( new URL( './public/assets', import.meta.url ), { recursive: true } ) as string[] )
	.filter( ( f ) => /\.(json|glb)$/.test( f ) ).map( ( f ) => {

		const data = readFileSync( new URL( `./public/assets/${f}`, import.meta.url ) );
		return [ `assets/${f.replaceAll( '\\', '/' )}`, { bytes: data.length, hash: createHash( 'sha256' ).update( data ).digest( 'hex' ).slice( 0, 10 ) } ];

	} ) );

// `npm run dev` / `npm run build` produce a normal multi-file site.
export default defineConfig( {
	base: './',
	define: { __ASSETS__: JSON.stringify( assets ) },
	build: {
		target: 'es2022',
		chunkSizeWarningLimit: 4000,
		// inline the UI font so the page works from hosts that only serve html/js/json
		assetsInlineLimit: ( file: string ) => file.endsWith( '.woff2' )
	},
	server: { host: true }
} );
