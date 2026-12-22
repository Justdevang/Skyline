/**
 * Keyboard / mouse / pointer-lock / touch input, collected into a single state
 * object that the player controller and photo-mode camera read every frame.
 */

export interface InputState {
	keys: Set<string>;
	lookDX: number; // accumulated mouse delta since last frame (px)
	lookDY: number;
	moveX: number; // analog move from touch joystick (-1..1)
	moveY: number;
	touchRun: boolean;
	touchUp: boolean;
	touchDown: boolean;
	jumpPressed: boolean; // edge-triggered
	pointerLocked: boolean;
	dragging: boolean;
}

export const input: InputState = {
	keys: new Set(), lookDX: 0, lookDY: 0, moveX: 0, moveY: 0,
	touchRun: false, touchUp: false, touchDown: false, jumpPressed: false, pointerLocked: false, dragging: false
};

type KeyHandler = ( code: string ) => void;
const keyDownHandlers: KeyHandler[] = [];
export function onKeyDown( fn: KeyHandler ) { keyDownHandlers.push( fn ); }
/** Fire a key press from another device (gamepad, touch buttons). */
export function emitKey( code: string ) { keyDownHandlers.forEach( ( fn ) => fn( code ) ); }

/**
 * Flight controls (one place, so the car, gamepad, touch, autopilot and on-screen hints agree):
 * X boost · Space brake · Q climb · E descend · V camera · F get in / out. Older keys stay as alternatives.
 */
export const BIND = {
	boost: [ 'KeyX', 'ShiftLeft', 'ShiftRight' ],
	brake: [ 'Space', 'KeyB' ],
	up: [ 'KeyQ' ],
	down: [ 'KeyE', 'KeyC', 'ControlLeft' ],
};
export const held = ( list: string[] ) => list.some( ( k ) => input.keys.has( k ) );

/** A full-screen menu (start / pause, game menu, result, settings, online) is up: keyboard focus belongs to it. */
const MENU_LAYERS = '#overlay:not(.hidden), #menu:not(.hidden), #result:not(.hidden), #settings:not(.hidden), #online:not(.hidden), #credits:not(.hidden)';
export const menuLayerOpen = () => !! document.querySelector( MENU_LAYERS );
/** Story choices on screen: Tab moves between them (elsewhere in life mode Tab is the phone). */
const choicesOpen = () => !! document.querySelector( '#dialog:not(.hidden) [data-choice]' );
/** Screens where the arrow keys move between buttons: the menus plus the life screens. */
export const arrowNavOpen = () => menuLayerOpen() || choicesOpen() || !! document.querySelector( '#phone:not(.hidden), #home:not(.hidden), #newday:not(.hidden)' );

export const isTouch = matchMedia( '(pointer: coarse)' ).matches || 'ontouchstart' in window;

export function initInput( canvas: HTMLCanvasElement ) {

	window.addEventListener( 'keydown', ( e ) => {

		if ( ( e.target as HTMLElement )?.tagName === 'INPUT' || ( e.target as HTMLElement )?.tagName === 'SELECT' ) return;
		if ( e.code === 'Tab' && ( menuLayerOpen() || choicesOpen() ) ) return; // native Tab / Shift+Tab focus order inside menus
		if ( e.code === 'Space' || e.code === 'Tab' ) e.preventDefault();
		if ( ! input.keys.has( e.code ) ) {

			if ( e.code === 'Space' ) input.jumpPressed = true;
			keyDownHandlers.forEach( ( fn ) => fn( e.code ) );

		}

		input.keys.add( e.code );

	} );
	window.addEventListener( 'keyup', ( e ) => input.keys.delete( e.code ) );
	window.addEventListener( 'blur', () => input.keys.clear() );

	// Mouse look: pointer-lock deltas, or click-drag as a fallback (photo mode / sandboxed iframes).
	document.addEventListener( 'pointerlockchange', () => {

		input.pointerLocked = document.pointerLockElement === canvas;

	} );

	canvas.addEventListener( 'mousemove', ( e ) => {

		if ( input.pointerLocked || input.dragging ) {

			input.lookDX += e.movementX;
			input.lookDY += e.movementY;

		}

	} );
	canvas.addEventListener( 'mousedown', ( e ) => { if ( e.button === 0 || e.button === 2 ) input.dragging = true; } );
	window.addEventListener( 'mouseup', () => { input.dragging = false; } );
	canvas.addEventListener( 'contextmenu', ( e ) => e.preventDefault() );

	if ( isTouch ) initTouch( canvas );

}

document.body.classList.toggle( 'touch-ui', isTouch ); // the HUD has its own layout around the touch controls

/** Virtual joystick (left) + drag-to-look anywhere else. */
function initTouch( canvas: HTMLCanvasElement ) {

	const joy = document.getElementById( 'joy' )!;
	const knob = document.getElementById( 'joy-knob' )!;
	let joyId: number | null = null;
	let lookId: number | null = null;
	let lastX = 0, lastY = 0;

	joy.addEventListener( 'pointerdown', ( e ) => { joyId = e.pointerId; joy.setPointerCapture( e.pointerId ); } );
	joy.addEventListener( 'pointermove', ( e ) => {

		if ( e.pointerId !== joyId ) return;
		const r = joy.getBoundingClientRect();
		let dx = ( e.clientX - ( r.left + r.width / 2 ) ) / ( r.width / 2 );
		let dy = ( e.clientY - ( r.top + r.height / 2 ) ) / ( r.height / 2 );
		const len = Math.hypot( dx, dy );
		if ( len > 1 ) { dx /= len; dy /= len; }
		input.moveX = dx; input.moveY = - dy;
		knob.style.transform = `translate(${dx * 36}px, ${dy * 36}px)`;

	} );
	const endJoy = () => { joyId = null; input.moveX = 0; input.moveY = 0; knob.style.transform = ''; };
	joy.addEventListener( 'pointerup', endJoy );
	joy.addEventListener( 'pointercancel', endJoy );

	canvas.addEventListener( 'pointerdown', ( e ) => {

		if ( e.pointerType !== 'touch' ) return;
		lookId = e.pointerId; lastX = e.clientX; lastY = e.clientY;

	} );
	canvas.addEventListener( 'pointermove', ( e ) => {

		if ( e.pointerId !== lookId ) return;
		input.lookDX += ( e.clientX - lastX ) * 1.6;
		input.lookDY += ( e.clientY - lastY ) * 1.6;
		lastX = e.clientX; lastY = e.clientY;

	} );
	canvas.addEventListener( 'pointerup', ( e ) => { if ( e.pointerId === lookId ) lookId = null; } );

	// hold buttons release on up, cancel (OS gesture, incoming call) and when the finger slides off,
	// otherwise the car keeps climbing / sinking / braking
	const hold = ( id: string, on: () => void, off: () => void ) => {

		const b = document.getElementById( id );
		if ( ! b ) return;
		b.addEventListener( 'pointerdown', ( e ) => { b.setPointerCapture?.( e.pointerId ); on(); } );
		for ( const ev of [ 'pointerup', 'pointercancel', 'lostpointercapture' ] ) b.addEventListener( ev, off );

	};
	hold( 'touch-jump', () => { input.jumpPressed = true; input.touchUp = true; }, () => { input.touchUp = false; } );
	hold( 'touch-down', () => { input.touchDown = true; }, () => { input.touchDown = false; } );
	const brake = document.getElementById( 'touch-brake' );
	hold( 'touch-brake', () => { input.keys.add( 'KeyB' ); brake?.classList.add( 'on' ); }, () => { input.keys.delete( 'KeyB' ); brake?.classList.remove( 'on' ); } );
	document.getElementById( 'touch-cam' )?.addEventListener( 'pointerdown', () => keyDownHandlers.forEach( ( fn ) => fn( 'KeyV' ) ) );
	document.getElementById( 'touch-act' )?.addEventListener( 'pointerdown', () => keyDownHandlers.forEach( ( fn ) => fn( 'KeyF' ) ) );
	// buttons that stand in for a key (pause, phone, last checkpoint, restart). On click, not pointerdown:
	// the menu that opens would otherwise appear under the finger and take the release
	for ( const b of document.querySelectorAll<HTMLElement>( '[data-key]' ) ) b.addEventListener( 'click', () => { b.blur(); keyDownHandlers.forEach( ( fn ) => fn( b.dataset.key! ) ); } );
	const run = document.getElementById( 'touch-run' )!;
	run.addEventListener( 'pointerdown', () => { input.touchRun = ! input.touchRun; run.style.background = input.touchRun ? 'rgba(57,230,255,.3)' : ''; } );

}

/** Consume accumulated look deltas (call once per frame). */
export function takeLook() {

	const dx = input.lookDX, dy = input.lookDY;
	input.lookDX = 0; input.lookDY = 0;
	return { dx, dy };

}
