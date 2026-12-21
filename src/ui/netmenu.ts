/**
 * Multiplayer panel (start / pause menu → Multiplayer): name, relay server address, room code.
 * Remembers name + server in localStorage.
 */
import { Multiplayer } from '../net/multiplayer';

const $ = <T extends HTMLElement = HTMLElement>( id: string ) => document.getElementById( id ) as T;
const KEY = 'skyline:net';

export function initNetMenu( net: Multiplayer, onJoined: () => void ) {

	let saved: { name?: string; server?: string } = {};
	try { saved = JSON.parse( localStorage.getItem( KEY ) || '{}' ); } catch { /* private mode */ }
	const name = $<HTMLInputElement>( 'net-name' ), server = $<HTMLInputElement>( 'net-server' ), room = $<HTMLInputElement>( 'net-room' );
	const join = $<HTMLButtonElement>( 'net-join' ), leave = $<HTMLButtonElement>( 'net-leave' ), status = $( 'net-status' );
	const panel = $( 'online' );
	name.value = saved.name ?? '';
	// served by the relay itself (or any web server) → that's the server; otherwise use the last one typed
	const sameOrigin = /^https?:$/.test( location.protocol );
	server.value = saved.server ?? ( sameOrigin ? location.origin : '' );
	room.value = Multiplayer.newRoomCode();

	const say = ( text: string, err = false ) => { status.textContent = text; status.classList.toggle( 'err', err ); };
	const open = ( on: boolean ) => { panel.classList.toggle( 'hidden', ! on ); if ( on ) ( name.value ? room : name ).focus(); };
	$( 'btn-online' ).addEventListener( 'click', () => open( true ) );
	$( 'online-close' ).addEventListener( 'click', () => open( false ) );
	panel.addEventListener( 'keydown', ( e ) => { if ( e.key === 'Escape' ) { e.stopPropagation(); open( false ); } if ( e.key === 'Enter' && document.activeElement !== join ) join.click(); } );
	$( 'net-new' ).addEventListener( 'click', () => { room.value = Multiplayer.newRoomCode(); } );

	join.addEventListener( 'click', async () => {

		const code = room.value.toUpperCase().replace( /[^A-Z0-9]/g, '' );
		if ( code.length < 4 ) { say( 'Room codes are 4 to 8 letters or digits.', true ); return; }
		if ( ! server.value.trim() ) { say( 'Enter the address of your relay server.', true ); server.focus(); return; }
		try { localStorage.setItem( KEY, JSON.stringify( { name: name.value, server: server.value.trim() } ) ); } catch { /* fine */ }
		join.disabled = true; say( 'Connecting…' );
		try {

			await net.connect( server.value, code, name.value || 'Runner' );
			say( `Online in room ${net.room}. Share the code so friends can join.` );
			open( false ); onJoined();

		} catch { /* net.onEvent has said why */ } finally { join.disabled = false; }

	} );
	leave.addEventListener( 'click', () => { net.leave(); say( 'Left the room.' ); } );

	// badge + toasts
	const badge = $( 'net-badge' ), toast = $( 'net-toast' );
	let tt = 0;
	net.onEvent = ( text ) => {

		if ( net.status === 'error' ) say( text, true );
		toast.textContent = text; toast.classList.add( 'on' );
		clearTimeout( tt ); tt = window.setTimeout( () => toast.classList.remove( 'on' ), 3500 );

	};
	net.onStatus = () => {

		const on = net.status === 'online';
		badge.classList.toggle( 'hidden', ! on );
		if ( on ) badge.textContent = `Room ${net.room} · ${net.count} ${net.count === 1 ? 'player' : 'players'}`;
		leave.classList.toggle( 'hidden', ! on );
		join.textContent = on ? 'Switch room' : 'Join room';

	};

	return { open };

}
