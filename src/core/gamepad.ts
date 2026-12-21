/**
 * Gamepad / arcade-stick support (standard mapping: Xbox, PlayStation, Switch Pro, most arcade
 * encoders). Polled once per frame.
 *
 * In play:  left stick steer / move · RT throttle · LT / X brake · A climb (jump on foot) · B descend
 *           RB boost (run on foot) · Y get in / out · right stick look
 *           Start pause · View/Select phone · LB checkpoint · D-pad down home · D-pad up time of day
 * In menus: D-pad / left stick moves between buttons · A press · B back
 */
import { input, emitKey, menuLayerOpen } from './input';

const DEAD = 0.18;
const dz = ( v: number ) => ( Math.abs( v ) < DEAD ? 0 : ( v - Math.sign( v ) * DEAD ) / ( 1 - DEAD ) );

/** Held buttons mapped onto the same key codes the keyboard uses. */
const HOLD: [ number, string ][] = [ [ 0, 'KeyQ' ], [ 1, 'KeyE' ], [ 5, 'ShiftLeft' ], [ 2, 'KeyB' ] ]; // A climb · B descend · RB boost · X / Square brake
/** Pressed buttons that fire a key once. */
const PRESS: [ number, string ][] = [ [ 3, 'KeyF' ], [ 9, 'Escape' ], [ 8, 'Tab' ], [ 4, 'KeyT' ], [ 13, 'KeyH' ], [ 12, 'KeyN' ], [ 11, 'KeyV' ] ]; // right-stick click = camera view

export class Gamepads {

	connected = false;
	private prev: boolean[] = [];
	private held = new Set<string>();
	private navCool = 0;
	private lastNav = '';

	/** `uiOpen` = a menu / dialog / phone is showing, so the pad drives focus instead of the car. */
	constructor( private uiOpen: () => boolean, private onConnect: ( name: string ) => void ) {

		window.addEventListener( 'gamepadconnected', ( e ) => { this.connected = true; this.onConnect( e.gamepad.id ); } );
		window.addEventListener( 'gamepaddisconnected', () => { this.connected = !! this.pad(); } );

	}

	private pad() {

		const list = navigator.getGamepads ? navigator.getGamepads() : [];
		for ( const p of list ) if ( p && p.connected ) return p;
		return null;

	}

	poll( dt: number ) {

		const p = this.pad();
		if ( ! p ) { this.release(); return; }
		this.connected = true;
		const b = ( i: number ) => !! p.buttons[ i ]?.pressed;
		const val = ( i: number ) => p.buttons[ i ]?.value ?? 0;
		const edge = ( i: number ) => b( i ) && ! this.prev[ i ];
		const ui = this.uiOpen();

		if ( ui ) {

			this.release();
			input.moveX = input.moveY = 0;
			this.menuNav( p, dt, edge );

		} else {

			// analog flight / walking
			const lx = dz( p.axes[ 0 ] ?? 0 ), ly = dz( p.axes[ 1 ] ?? 0 );
			input.moveX = lx;
			input.moveY = Math.max( - 1, Math.min( 1, - ly + val( 7 ) - val( 6 ) ) );
			const rx = dz( p.axes[ 2 ] ?? 0 ), ry = dz( p.axes[ 3 ] ?? 0 );
			input.lookDX += rx * 900 * dt;
			input.lookDY += ry * 600 * dt;
			const want = new Set<string>();
			for ( const [ i, code ] of HOLD ) if ( b( i ) ) want.add( code );
			for ( const code of this.held ) if ( ! want.has( code ) ) input.keys.delete( code );
			for ( const code of want ) if ( ! this.held.has( code ) ) { input.keys.add( code ); if ( code === 'KeyQ' ) input.jumpPressed = true; } // A: climb in the car, jump on foot
			this.held = want;
			for ( const [ i, code ] of PRESS ) if ( edge( i ) ) emitKey( code );

		}

		this.prev = p.buttons.map( ( x ) => x.pressed );

	}

	private release() {

		for ( const code of this.held ) input.keys.delete( code );
		this.held.clear();

	}

	private menuNav( p: Gamepad, dt: number, edge: ( i: number ) => boolean ) {

		this.navCool -= dt;
		const ax = p.axes[ 0 ] ?? 0, ay = p.axes[ 1 ] ?? 0;
		let dir = '';
		if ( p.buttons[ 12 ]?.pressed || ay < - 0.6 ) dir = 'ArrowUp';
		else if ( p.buttons[ 13 ]?.pressed || ay > 0.6 ) dir = 'ArrowDown';
		else if ( p.buttons[ 14 ]?.pressed || ax < - 0.6 ) dir = 'ArrowLeft';
		else if ( p.buttons[ 15 ]?.pressed || ax > 0.6 ) dir = 'ArrowRight';
		if ( ! dir ) { this.lastNav = ''; this.navCool = 0; }
		else if ( dir !== this.lastNav || this.navCool <= 0 ) {

			this.navCool = dir === this.lastNav ? 0.12 : 0.38; // auto-repeat when held
			this.lastNav = dir;
			navigate( dir );

		}

		if ( edge( 0 ) ) { // A
			const el = document.activeElement as HTMLElement | null;
			if ( el && el !== document.body && visible( el ) ) el.click();
			else { const first = candidates()[ 0 ]; if ( first ) first.focus(); else emitKey( 'Space' ); }
		}

		if ( edge( 1 ) ) emitKey( 'Escape' ); // B = back
		if ( edge( 9 ) ) emitKey( 'Escape' ); // Start
		if ( edge( 8 ) ) emitKey( 'Tab' );

	}

}

// ------------------------------------------------------------------ spatial focus navigation

const SEL = 'button:not([disabled]), [data-tab], [data-job], [data-beat], [data-act], .mcard, .nav-item, a[href], input, select';

function visible( el: HTMLElement ) {

	const r = el.getBoundingClientRect();
	if ( r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth ) return false;
	// on top (not covered by another layer)
	const top = document.elementFromPoint( Math.min( innerWidth - 1, Math.max( 0, r.left + r.width / 2 ) ), Math.min( innerHeight - 1, Math.max( 0, r.top + r.height / 2 ) ) );
	return !! top && ( top === el || el.contains( top ) || top.contains( el ) );

}

function candidates() {

	return [ ...document.querySelectorAll<HTMLElement>( SEL ) ].filter( ( el ) => ! ( el as HTMLButtonElement ).disabled && visible( el ) );

}

function navigate( key: string ) {

	const cur = document.activeElement as HTMLElement | null;
	// let the focused control use the arrow first (initials, sliders, selects)
	if ( cur && cur !== document.body ) {

		const ev = new KeyboardEvent( 'keydown', { key, code: key, bubbles: true, cancelable: true } );
		if ( ! cur.dispatchEvent( ev ) ) return;

	}

	const list = candidates();
	if ( ! list.length ) return;
	if ( ! cur || cur === document.body || ! list.includes( cur ) ) { focusEl( list[ 0 ] ); return; }
	const a = cur.getBoundingClientRect();
	const ax = a.left + a.width / 2, ay = a.top + a.height / 2;
	const [ dx, dy ] = key === 'ArrowUp' ? [ 0, - 1 ] : key === 'ArrowDown' ? [ 0, 1 ] : key === 'ArrowLeft' ? [ - 1, 0 ] : [ 1, 0 ];
	let best: HTMLElement | null = null, bestScore = Infinity;
	for ( const el of list ) {

		if ( el === cur ) continue;
		const r = el.getBoundingClientRect();
		const ex = r.left + r.width / 2, ey = r.top + r.height / 2;
		const along = ( ex - ax ) * dx + ( ey - ay ) * dy;
		if ( along <= 4 ) continue;
		const across = Math.abs( ( ex - ax ) * dy - ( ey - ay ) * dx );
		const score = along + across * 2.2;
		if ( score < bestScore ) { bestScore = score; best = el; }

	}

	if ( best ) focusEl( best );

}

// keyboard arrows move focus the same way the D-pad does, while a menu is up
window.addEventListener( 'keydown', ( e ) => {

	if ( ! e.isTrusted || ! e.key.startsWith( 'Arrow' ) || ! menuLayerOpen() ) return; // isTrusted: navigate() re-dispatches arrows to the focused control
	const t = e.target as HTMLElement;
	if ( t.tagName === 'INPUT' || t.tagName === 'SELECT' ) return;
	e.preventDefault();
	navigate( e.key );

} );

function focusEl( el: HTMLElement ) {

	if ( el.tabIndex < 0 && ! /^(BUTTON|A|INPUT|SELECT)$/.test( el.tagName ) ) el.tabIndex = - 1;
	el.focus( { preventScroll: false } );
	el.scrollIntoView( { block: 'nearest' } );

}
