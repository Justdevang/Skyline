import { defineConfig } from 'vite';

// `npm run dev` / `npm run build` produce a normal multi-file site.
export default defineConfig( {
	base: './',
	build: {
		target: 'es2022',
		chunkSizeWarningLimit: 4000,
		// inline the UI font so the page works from hosts that only serve html/js/json
		assetsInlineLimit: ( file: string ) => file.endsWith( '.woff2' )
	},
	server: { host: true }
} );
