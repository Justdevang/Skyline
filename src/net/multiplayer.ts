/**
 * Online multiplayer through the Sky Runner relay (server/relay.mjs).
 *
 * Each client owns its own player: it sends a compact state ~15 times a second (position, heading,
 * on foot or in a car, animation, car model and paint, speed) and draws everyone else from what the
 * relay forwards. Remote players are rendered ~120 ms in the past and interpolated between the two
 * snapshots around that time, so 15 Hz updates still move smoothly; a stale player extrapolates
 * briefly, then holds still.
 *
 * Remote avatars: a skeleton clone of the local character with its own animation mixer, or a copy of
 * their car with their paint, plus a name tag (DOM text, names are other people's input: textContent only).
 * Hosts that block WebSockets to other servers can't connect: the menu says so.
 */
import * as THREE from 'three/webgpu';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

export const ANIMS = [ 'Idle', 'Walk', 'Run', 'Jump' ];

export type NetState = { p: [ number, number, number ]; r: number; m: 0 | 1; a: number; c: number; k: number; v: number };
type Snap = NetState & { t: number };

const DELAY = 120; // ms of interpolation delay
const SEND_HZ = 15;

class Remote {

	root = new THREE.Group();
	foot: THREE.Object3D;
	mixer: THREE.AnimationMixer;
	actions: Record<string, THREE.AnimationAction> = {};
	current = '';
	car: THREE.Object3D | null = null;
	carKey = '';
	snaps: Snap[] = [];
	tag: HTMLDivElement;
	yaw = 0;

	constructor( public id: number, public name: string, model: THREE.Object3D, clips: THREE.AnimationClip[], tags: HTMLElement ) {

		this.foot = SkeletonUtils.clone( model );
		this.foot.position.set( 0, 0, 0 );
		this.foot.traverse( ( o: any ) => { if ( o.isMesh ) { o.frustumCulled = false; o.castShadow = true; } } );
		this.root.add( this.foot );
		this.mixer = new THREE.AnimationMixer( this.foot );
		for ( const c of clips ) this.actions[ c.name ] = this.mixer.clipAction( c );
		this.play( 'Idle' );
		this.tag = document.createElement( 'div' );
		this.tag.className = 'net-tag';
		this.tag.textContent = name;
		tags.appendChild( this.tag );
		this.root.visible = false;

	}

	play( name: string ) {

		const next = this.actions[ name ] ?? this.actions.Idle;
		if ( ! next || this.current === name ) return;
		const prev = this.actions[ this.current ];
		next.reset().play();
		if ( prev ) next.crossFadeFrom( prev, 0.25, false );
		this.current = name;

	}

	dispose() { this.root.removeFromParent(); this.tag.remove(); this.mixer.stopAllAction(); }

}

export class Multiplayer {

	status: 'off' | 'connecting' | 'online' | 'error' = 'off';
	room = '';
	id = 0;
	players = new Map<number, Remote>();
	/** join / leave / error messages for the HUD */
	onEvent: ( text: string ) => void = () => {};
	onStatus: () => void = () => {};
	private ws: WebSocket | null = null;
	private sendT = 0;
	private tags: HTMLElement;
	private v = new THREE.Vector3();

	constructor( private scene: THREE.Scene, private model: () => THREE.Object3D, private clips: () => THREE.AnimationClip[],
		private carModel: ( c: number, paint: number ) => THREE.Object3D ) {

		this.tags = document.createElement( 'div' );
		this.tags.id = 'net-tags';
		document.body.appendChild( this.tags );

	}

	/** `https://host` or `host:port` → `wss://host/ws` (`ws://` for plain http / localhost). */
	static socketUrl( server: string ) {

		let s = server.trim() || location.origin;
		if ( ! /^[a-z]+:\/\//i.test( s ) ) s = ( /^(localhost|127\.|192\.168\.|10\.)/.test( s ) ? 'http://' : 'https://' ) + s;
		const u = new URL( s );
		u.protocol = u.protocol === 'https:' || u.protocol === 'wss:' ? 'wss:' : 'ws:';
		u.pathname = '/ws'; u.search = ''; u.hash = '';
		return u.toString();

	}

	static newRoomCode() {

		const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
		let s = '';
		const r = crypto.getRandomValues( new Uint8Array( 6 ) );
		for ( const b of r ) s += A[ b % A.length ];
		return s;

	}

	connect( server: string, room: string, name: string ): Promise<void> {

		this.leave();
		this.status = 'connecting'; this.onStatus();
		return new Promise( ( resolve, reject ) => {

			let url: string;
			try { url = Multiplayer.socketUrl( server ); } catch { this.fail( 'That server address is not valid.' ); reject(); return; }
			let ws: WebSocket;
			try { ws = new WebSocket( url ); } catch { this.fail( 'This page is not allowed to open connections to other servers.' ); reject(); return; }
			this.ws = ws;
			const timer = setTimeout( () => { if ( this.status === 'connecting' ) { ws.close(); this.fail( 'No answer from the server. Is the address right, and is the relay running?' ); reject(); } }, 6000 );
			ws.onopen = () => ws.send( JSON.stringify( { t: 'join', room, name } ) );
			ws.onerror = () => { clearTimeout( timer ); if ( this.status === 'connecting' ) { this.fail( 'Could not reach the server. Check the address and that the relay is running.' ); reject(); } };
			ws.onclose = () => {

				clearTimeout( timer );
				if ( this.status === 'online' ) { this.onEvent( 'Disconnected from the server' ); this.clearPlayers(); this.status = 'error'; this.onStatus(); }
				// closed before the welcome (relay restarting / refused the join): settle the promise, or the menu hangs on "Connecting…"
				else if ( this.status === 'connecting' ) { this.fail( 'The server closed the connection before you joined. Try again in a moment.' ); reject(); }

			};
			ws.onmessage = ( e ) => {

				let m: any;
				try { m = JSON.parse( e.data ); } catch { return; }
				if ( m.t === 'welcome' ) {

					clearTimeout( timer );
					this.id = m.id; this.room = m.room; this.status = 'online';
					for ( const p of m.players ?? [] ) this.add( p.id, p.name );
					this.onStatus(); this.onEvent( `Online in room ${m.room}` ); resolve();

				} else if ( m.t === 'error' ) {

					clearTimeout( timer ); ws.close(); this.fail( String( m.msg ) ); reject();

				} else if ( m.t === 'joined' ) { this.add( m.id, m.name ); this.onEvent( `${m.name} joined` ); this.onStatus(); }
				else if ( m.t === 'left' ) { const p = this.players.get( m.id ); if ( p ) { this.onEvent( `${p.name} left` ); p.dispose(); this.players.delete( m.id ); this.onStatus(); } }
				else if ( m.t === 's' ) {

					const p = this.players.get( m.id );
					if ( ! p || ! Array.isArray( m.p ) ) return;
					p.snaps.push( { t: performance.now(), p: m.p, r: m.r, m: m.m, a: m.a, c: m.c, k: m.k, v: m.v } );
					if ( p.snaps.length > 30 ) p.snaps.splice( 0, p.snaps.length - 30 );

				}

			};

		} );

	}

	private fail( msg: string ) { this.status = 'error'; this.onEvent( msg ); this.onStatus(); }

	leave() {

		if ( this.ws ) { this.ws.onclose = null; this.ws.close(); this.ws = null; }
		this.clearPlayers();
		if ( this.status !== 'off' ) { this.status = 'off'; this.onStatus(); }

	}

	private clearPlayers() { for ( const p of this.players.values() ) p.dispose(); this.players.clear(); }

	private add( id: number, name: string ) {

		if ( this.players.has( id ) ) return;
		const r = new Remote( id, String( name ).slice( 0, 16 ), this.model(), this.clips(), this.tags );
		this.players.set( id, r );
		this.scene.add( r.root );

	}

	/** Call every frame with the local player's state; sends at SEND_HZ. */
	send( dt: number, s: NetState ) {

		if ( this.status !== 'online' || ! this.ws || this.ws.readyState !== 1 ) return;
		this.sendT += dt;
		if ( this.sendT < 1 / SEND_HZ ) return;
		this.sendT = 0;
		const q = ( v: number ) => Math.round( v * 100 ) / 100;
		this.ws.send( JSON.stringify( { t: 's', p: [ q( s.p[ 0 ] ), q( s.p[ 1 ] ), q( s.p[ 2 ] ) ], r: q( s.r ), m: s.m, a: s.a, c: s.c, k: s.k, v: q( s.v ) } ) );

	}

	update( dt: number, camera: THREE.PerspectiveCamera ) {

		if ( ! this.players.size ) return;
		const now = performance.now(), t = now - DELAY;
		const w = window.innerWidth, h = window.innerHeight;
		for ( const p of this.players.values() ) {

			const S = p.snaps;
			if ( ! S.length ) { p.tag.style.display = 'none'; continue; }
			while ( S.length > 2 && S[ 1 ].t <= t ) S.shift();
			const a = S[ 0 ], b = S[ 1 ] ?? S[ 0 ];
			const span = Math.max( 1, b.t - a.t );
			const k = Math.min( 1.5, Math.max( 0, ( t - a.t ) / span ) ); // up to 50 % extrapolation, then hold
			const P = p.root.position.set( a.p[ 0 ] + ( b.p[ 0 ] - a.p[ 0 ] ) * k, a.p[ 1 ] + ( b.p[ 1 ] - a.p[ 1 ] ) * k, a.p[ 2 ] + ( b.p[ 2 ] - a.p[ 2 ] ) * k );
			let dy = b.r - a.r; dy = Math.atan2( Math.sin( dy ), Math.cos( dy ) );
			p.root.rotation.y = a.r + dy * Math.min( 1, k );
			p.root.visible = true;

			// on foot or in a car
			const inCar = b.m === 1;
			if ( inCar ) {

				const key = `${b.c}:${b.k}`;
				if ( p.carKey !== key ) { p.car?.removeFromParent(); p.car = this.carModel( b.c, b.k ); p.root.add( p.car ); p.carKey = key; }

			}
			if ( p.car ) p.car.visible = inCar;
			p.foot.visible = ! inCar;
			if ( ! inCar ) { p.play( ANIMS[ b.a ] ?? 'Idle' ); p.mixer.update( dt ); }

			// name tag above the head / roof
			this.v.copy( P ); this.v.y += inCar ? 2.2 : 2.1;
			const dist = camera.position.distanceTo( this.v );
			this.v.project( camera );
			const on = this.v.z < 1 && Math.abs( this.v.x ) < 1.1 && Math.abs( this.v.y ) < 1.1 && dist < 900;
			p.tag.style.display = on ? 'block' : 'none';
			if ( on ) p.tag.style.transform = `translate(${( this.v.x * 0.5 + 0.5 ) * w}px, ${( - this.v.y * 0.5 + 0.5 ) * h}px) translate(-50%, -100%)`;

		}

	}

	/** Positions of remote players (for the crowd to step aside). */
	avoiders( out: { p: THREE.Vector3; r: number }[] ) {

		for ( const p of this.players.values() ) if ( p.root.visible ) out.push( { p: p.root.position, r: p.car?.visible ? 2.6 : 0.4 } );
		return out;

	}

	get count() { return this.players.size + ( this.status === 'online' ? 1 : 0 ); }

}
