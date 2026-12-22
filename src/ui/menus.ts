/**
 * Loader progress, start/pause overlay, settings panel and photo-mode panel wiring.
 */
import { settings, setSetting, type QualityName } from '../core/settings';

const $ = <T extends HTMLElement = HTMLElement>( id: string ) => document.getElementById( id ) as T;

export const loader = {

	set( p: number, status?: string ) {

		$( 'loader-fill' ).style.width = `${Math.round( p * 100 )}%`;
		if ( status ) $( 'loader-status' ).textContent = status;

	},
	hide() {

		const l = $( 'loader' );
		l.classList.add( 'fade' );
		setTimeout( () => l.classList.add( 'hidden' ), 1000 );

	}
};

export function showError( msg: string ) {

	const e = $( 'error' );
	e.textContent = msg;
	e.classList.remove( 'hidden' );

}

export interface MenuHooks {
	onPlay: () => void;
	onQuality: ( q: QualityName ) => void;
	onFov: ( v: number ) => void;
	onPost: () => void; // motion blur toggled → rebuild pipeline
	onGrain: ( on: boolean ) => void;
	onVolume: ( v: number ) => void;
	onPhotoClose: () => void;
	onPhotoSave: () => void;
	onExposure: ( v: number ) => void;
	onDof: ( on: boolean, focus: number, aperture: number ) => void;
}

export function initMenus( h: MenuHooks, currentQuality: QualityName ) {

	$( 'btn-play' ).addEventListener( 'click', () => h.onPlay() );
	$( 'btn-settings' ).addEventListener( 'click', () => $( 'settings' ).classList.remove( 'hidden' ) );
	$( 'settings-close' ).addEventListener( 'click', () => $( 'settings' ).classList.add( 'hidden' ) );

	$( 'btn-credits' ).addEventListener( 'click', () => { $( 'credits' ).classList.remove( 'hidden' ); $( 'credits-close' ).focus(); } );
	$( 'credits-close' ).addEventListener( 'click', () => $( 'credits' ).classList.add( 'hidden' ) );

	const q = $<HTMLSelectElement>( 'set-quality' );
	q.value = currentQuality;
	q.addEventListener( 'change', () => { setSetting( 'quality', q.value as QualityName ); h.onQuality( q.value as QualityName ); } );

	const bindRange = ( id: string, out: string, key: 'fov' | 'sensitivity' | 'volume', fmt: ( v: number ) => string, cb?: ( v: number ) => void ) => {

		const el = $<HTMLInputElement>( id );
		el.value = String( settings[ key ] );
		$( out ).textContent = fmt( settings[ key ] as number );
		el.addEventListener( 'input', () => {

			const v = parseFloat( el.value );
			setSetting( key, v );
			$( out ).textContent = fmt( v );
			cb?.( v );

		} );

	};

	bindRange( 'set-fov', 'out-fov', 'fov', ( v ) => `${v}°`, h.onFov );
	bindRange( 'set-sens', 'out-sens', 'sensitivity', ( v ) => v.toFixed( 2 ) );
	bindRange( 'set-vol', 'out-vol', 'volume', ( v ) => `${Math.round( v * 100 )}%`, h.onVolume );

	const bindCheck = ( id: string, key: 'motionBlur' | 'grain' | 'showFps' | 'cap30', cb?: () => void ) => {

		const el = $<HTMLInputElement>( id );
		el.checked = settings[ key ];
		el.addEventListener( 'change', () => { setSetting( key, el.checked ); cb?.(); } );

	};

	bindCheck( 'set-mblur', 'motionBlur', h.onPost );
	bindCheck( 'set-grain', 'grain', () => h.onGrain( settings.grain ) );
	bindCheck( 'set-fps', 'showFps' );
	bindCheck( 'set-cap30', 'cap30' );

	// photo mode
	const exp = $<HTMLInputElement>( 'ph-exp' ), focus = $<HTMLInputElement>( 'ph-focus' ), ap = $<HTMLInputElement>( 'ph-ap' ), dof = $<HTMLInputElement>( 'ph-dof' );
	exp.value = '1'; focus.value = '6'; ap.value = '2.5';
	const syncOut = () => {

		$( 'out-exp' ).textContent = parseFloat( exp.value ).toFixed( 2 );
		$( 'out-focus' ).textContent = `${parseFloat( focus.value ).toFixed( 1 )} m`;
		$( 'out-ap' ).textContent = parseFloat( ap.value ).toFixed( 1 );

	};

	syncOut();
	exp.addEventListener( 'input', () => { syncOut(); h.onExposure( parseFloat( exp.value ) ); } );
	const dofCb = () => { syncOut(); h.onDof( dof.checked, parseFloat( focus.value ), parseFloat( ap.value ) ); };
	focus.addEventListener( 'input', dofCb ); ap.addEventListener( 'input', dofCb ); dof.addEventListener( 'change', dofCb );
	$( 'photo-close' ).addEventListener( 'click', () => h.onPhotoClose() );
	$( 'ph-save' ).addEventListener( 'click', () => h.onPhotoSave() );

}

export const ui: {
	overlay: ( s: boolean ) => void; hud: ( s: boolean ) => void; photo: ( s: boolean ) => void; settings: ( s: boolean ) => void;
	touch: ( s: boolean ) => void; hint: ( t: string ) => void; setQualityLabel: ( q: QualityName ) => void;
	onTime: ( m: string ) => void; setTimeLabel: ( m: string ) => void;
} = {
	overlay: ( show: boolean ) => $( 'overlay' ).classList.toggle( 'hidden', ! show ),
	hud: ( show: boolean ) => $( 'hud' ).classList.toggle( 'hidden', ! show ),
	photo: ( show: boolean ) => $( 'photo' ).classList.toggle( 'hidden', ! show ),
	settings: ( show: boolean ) => $( 'settings' ).classList.toggle( 'hidden', ! show ),
	touch: ( show: boolean ) => $( 'touch' ).classList.toggle( 'hidden', ! show ),
	hint: ( text: string ) => { const e = $( 'hint' ); e.textContent = text; e.style.opacity = text ? '0.92' : '0'; },
	setQualityLabel: ( q: QualityName ) => { $<HTMLSelectElement>( 'set-quality' ).value = q; },
	onTime: () => {},
	setTimeLabel: ( m: string ) => {

		document.querySelectorAll<HTMLButtonElement>( '[data-time]' ).forEach( ( b ) => b.setAttribute( 'aria-pressed', String( b.dataset.time === m ) ) );

	}
};

// time-of-day segmented controls (main menu + settings)
document.addEventListener( 'click', ( e ) => {

	const b = ( e.target as HTMLElement ).closest<HTMLButtonElement>( '[data-time]' );
	if ( b ) { ui.onTime( b.dataset.time! ); ui.setTimeLabel( b.dataset.time! ); }

} );
