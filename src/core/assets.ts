/**
 * Asset pack downloads: everything the menu needs is fetched at once, with one combined byte-accurate
 * progress figure for the loading bar. Sizes and content hashes come from vite.config.ts at build time:
 * the browser can't know a gzipped file's unpacked size up front, and the hash in the URL lets the host
 * cache files for good (public/_headers) while a changed file is still picked up at once.
 */
import { isPhone } from './settings';

declare const __ASSETS__: Record<string, { bytes: number; hash: string }>;

/** Phones get the half-size copy of a pack when there is one (tools/build_phone_packs.mjs). */
const forDevice = ( url: string ) => {

	const small = url.replace( /\.b64\.json$/, '.phone.b64.json' );
	return isPhone && small !== url && info( small ) ? small : url;

};

const info = ( url: string ) => __ASSETS__[ url.slice( url.indexOf( 'assets/' ) ) ];

/** The URL with its content hash, so it can be cached for good. */
export function versioned( url: string ) {

	const i = info( url );
	return i ? `${url}?v=${i.hash}` : url;

}

// Browsers skip big files in their ordinary HTTP cache (Chromium: over 1/8 of the cache), so those go in Cache
// Storage. It only exists on https / localhost, and may refuse (private window, full disk): then it's just a download.
const BIG = 5e6, STORE = 'skyline-assets';
const store = () => typeof caches === 'undefined' ? Promise.resolve( null ) : caches.open( STORE ).catch( () => null );

/** Drop stored files that a newer build no longer uses. */
async function tidy() {

	const c = await store();
	const current = new Set( Object.values( __ASSETS__ ).map( ( a ) => a.hash ) );
	for ( const r of await c?.keys() ?? [] ) if ( ! current.has( new URL( r.url ).searchParams.get( 'v' ) ?? '' ) ) await c!.delete( r );

}

async function download( pack: string, onBytes?: ( n: number ) => void ): Promise<any> {

	const url = forDevice( pack );
	for ( let attempt = 0; ; attempt ++ ) {

		let got = 0;
		try {

			const src = versioned( url ), c = ( info( url )?.bytes ?? 0 ) > BIG ? await store() : null;
			const kept = attempt === 0 ? await c?.match( src ).catch( () => undefined ) : undefined; // a retry skips a damaged copy
			const res = kept ?? await fetch( src );
			if ( ! res.ok || ! res.body ) throw new Error( `${res.status} ${url}` );
			const count = new TransformStream<Uint8Array, Uint8Array>( { transform( chunk, c ) { got += chunk.byteLength; onBytes?.( chunk.byteLength ); c.enqueue( chunk ); } } );
			const data = await new Response( res.body.pipeThrough( count as any ) ).blob();
			const pack = JSON.parse( await data.text() ); // only a file that parses is worth keeping
			if ( c && ! kept ) void c.put( src, new Response( data ) ).then( tidy ).catch( () => {} );
			return pack;

		} catch ( e ) {

			onBytes?.( - got ); // starts over
			if ( attempt >= 1 ) throw e;

		}

	}

}

const early = new Map<string, Promise<any>>();

/** Download these packs in parallel. Resolves when all have finished; a failed one is reported by whoever loads it. */
export async function prefetchPacks( urls: string[], onProgress: ( p: number ) => void ) {

	const total = urls.reduce( ( s, u ) => s + ( info( forDevice( u ) )?.bytes ?? 0 ), 0 ) || 1;
	let got = 0;
	await Promise.allSettled( urls.map( ( u ) => {

		const p = download( u, ( n ) => { got += n; onProgress( Math.max( 0, Math.min( 1, got / total ) ) ); } );
		early.set( u, p );
		return p;

	} ) );

}

/** A pack's parsed json: the prefetched copy if there is one (handed over once, so it can be freed), else a new download. */
export function fetchPack( url: string ): Promise<any> {

	const p = early.get( url );
	early.delete( url );
	return p ?? download( url );

}
