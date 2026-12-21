/**
 * Sky Runner multiplayer relay.
 *
 * One process does two jobs on one port:
 *   - serves the built game (the `dist` folder) over HTTP, so players open this server's address;
 *   - relays player state between everyone in the same room over a WebSocket at /ws.
 * The server never simulates anything: each client is authoritative for its own player and the relay
 * forwards its (validated, size- and rate-limited) state to the rest of the room.
 *
 * usage: node relay.mjs [--port 8080] [--dir ../dist]
 * env:   PORT, GAME_DIR, MAX_ROOM (players per room, default 8), MAX_ROOMS (default 500)
 *
 * Protocol (JSON text frames):
 *   client → server  { t: 'join', room: 'ABC123', name: 'Nova' }     first message, once
 *                    { t: 's', p: [x, y, z], r: yaw, m: 0|1, a: 0..3, c: carIndex, k: paint, v: speed }
 *   server → client  { t: 'welcome', id, room, players: [{ id, name }] }
 *                    { t: 'joined', id, name }   { t: 'left', id }   { t: 's', id, ...state }
 *                    { t: 'error', msg }
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const arg = ( k, d ) => { const i = process.argv.indexOf( k ); return i > 0 ? process.argv[ i + 1 ] : d; };
const here = path.dirname( fileURLToPath( import.meta.url ) );
const PORT = + ( arg( '--port', process.env.PORT ?? 8080 ) );
const DIR = path.resolve( here, arg( '--dir', process.env.GAME_DIR ?? '../dist' ) );
const MAX_ROOM = + ( process.env.MAX_ROOM ?? 8 );
const MAX_ROOMS = + ( process.env.MAX_ROOMS ?? 500 );
const MAX_MSG = 512; // bytes
const RATE = 40; // messages per second per client (clients send ~15)

// ------------------------------------------------------------------ static files
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.md': 'text/plain; charset=utf-8', '.glb': 'model/gltf-binary', '.wasm': 'application/wasm', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' };
const server = http.createServer( ( req, res ) => {

	if ( req.method !== 'GET' && req.method !== 'HEAD' ) { res.writeHead( 405 ).end(); return; }
	let rel;
	try { rel = decodeURIComponent( new URL( req.url, 'http://x' ).pathname ); } catch { res.writeHead( 400 ).end(); return; }
	if ( rel === '/health' ) { res.writeHead( 200, { 'content-type': 'text/plain' } ).end( `ok ${rooms.size} rooms` ); return; }
	if ( rel.endsWith( '/' ) ) rel += 'index.html';
	const file = path.resolve( DIR, '.' + path.posix.normalize( rel ) );
	if ( ! file.startsWith( DIR + path.sep ) ) { res.writeHead( 403 ).end(); return; } // no path traversal
	fs.stat( file, ( err, st ) => {

		if ( err || ! st.isFile() ) { res.writeHead( 404 ).end( 'not found' ); return; }
		res.writeHead( 200, { 'content-type': TYPES[ path.extname( file ) ] ?? 'application/octet-stream', 'content-length': st.size, 'cache-control': rel.includes( '/assets/' ) ? 'public, max-age=3600' : 'no-cache', 'x-content-type-options': 'nosniff' } );
		if ( req.method === 'HEAD' ) res.end(); else fs.createReadStream( file ).pipe( res );

	} );

} );

// ------------------------------------------------------------------ rooms
/** @type {Map<string, Map<number, any>>} */
const rooms = new Map();
let nextId = 1;
const cleanName = ( s ) => String( s ?? '' ).replace( /[^\p{L}\p{N} _.\-]/gu, '' ).trim().slice( 0, 16 ) || 'Runner';
const cleanRoom = ( s ) => String( s ?? '' ).toUpperCase().replace( /[^A-Z0-9]/g, '' ).slice( 0, 8 );
const num = ( v, lim ) => ( typeof v === 'number' && Number.isFinite( v ) && Math.abs( v ) <= lim ? Math.round( v * 100 ) / 100 : 0 );
const int = ( v, max ) => ( Number.isInteger( v ) && v >= 0 && v <= max ? v : 0 );
const send = ( ws, o ) => { if ( ws.readyState === 1 ) ws.send( JSON.stringify( o ) ); };
const broadcast = ( room, o, except ) => { const s = JSON.stringify( o ); for ( const c of room.values() ) if ( c !== except && c.readyState === 1 ) c.send( s ); };

const wss = new WebSocketServer( { server, path: '/ws', maxPayload: MAX_MSG } );
wss.on( 'connection', ( ws ) => {

	ws.alive = true; ws.id = 0; ws.room = null; ws.bucket = RATE; ws.last = Date.now();
	ws.on( 'pong', () => { ws.alive = true; } );
	ws.on( 'error', () => ws.terminate() ); // oversized / malformed frames: drop that client, never crash the server
	ws.on( 'message', ( data, isBinary ) => {

		// token bucket: drop floods instead of relaying them
		const now = Date.now();
		ws.bucket = Math.min( RATE, ws.bucket + ( now - ws.last ) * RATE / 1000 ); ws.last = now;
		if ( ws.bucket < 1 ) return;
		ws.bucket -= 1;
		if ( isBinary ) return;
		let m;
		try { m = JSON.parse( data.toString() ); } catch { return; }
		if ( ! m || typeof m !== 'object' ) return;

		if ( m.t === 'join' && ! ws.room ) {

			const code = cleanRoom( m.room );
			if ( code.length < 4 ) { send( ws, { t: 'error', msg: 'Room codes are 4–8 letters or digits.' } ); return; }
			let room = rooms.get( code );
			if ( ! room ) {

				if ( rooms.size >= MAX_ROOMS ) { send( ws, { t: 'error', msg: 'The server is full, try again later.' } ); return; }
				room = new Map(); rooms.set( code, room );

			}
			if ( room.size >= MAX_ROOM ) { send( ws, { t: 'error', msg: `Room ${code} is full (${MAX_ROOM} players).` } ); return; }
			ws.id = nextId ++; ws.name = cleanName( m.name ); ws.room = code;
			send( ws, { t: 'welcome', id: ws.id, room: code, players: [ ...room.values() ].map( ( c ) => ( { id: c.id, name: c.name } ) ) } );
			broadcast( room, { t: 'joined', id: ws.id, name: ws.name } );
			room.set( ws.id, ws );
			return;

		}

		if ( m.t === 's' && ws.room ) {

			const room = rooms.get( ws.room );
			if ( ! room || ! Array.isArray( m.p ) ) return;
			broadcast( room, {
				t: 's', id: ws.id,
				p: [ num( m.p[ 0 ], 1e5 ), num( m.p[ 1 ], 1e5 ), num( m.p[ 2 ], 1e5 ) ],
				r: num( m.r, 100 ), m: int( m.m, 1 ), a: int( m.a, 3 ), c: int( m.c, 15 ), k: int( m.k, 0xffffff ), v: num( m.v, 1000 )
			}, ws );

		}

	} );
	ws.on( 'close', () => {

		const room = ws.room && rooms.get( ws.room );
		if ( ! room ) return;
		room.delete( ws.id );
		if ( room.size ) broadcast( room, { t: 'left', id: ws.id } ); else rooms.delete( ws.room );

	} );

} );

// drop connections that stopped answering (closed laptops, dead mobile links)
setInterval( () => { for ( const ws of wss.clients ) { if ( ! ws.alive ) { ws.terminate(); continue; } ws.alive = false; ws.ping(); } }, 15000 );

wss.on( 'error', ( e ) => console.error( 'websocket server error', e.message ) );
server.listen( PORT, () => console.log( `Sky Runner relay on http://localhost:${PORT}  (game: ${DIR}, websocket: /ws)` ) );
