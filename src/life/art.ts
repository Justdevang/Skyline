/**
 * 2D art for life mode: character portraits, home interiors, scene backgrounds, brand logos.
 * Real images come from one pack file (assets/art/pack.b64.json: { key: base64 WebP/PNG }),
 * built with tools/build_artpack.py from a folder of PNG/JPG/WebP named <key>.<ext>.
 * Anything missing falls back to a generated placeholder, so the game is always complete.
 */
import { CAST, type Mood } from './cast';

const urls: Record<string, string> = {};

export async function loadArtPack( url: string ) {

	try {

		const res = await fetch( url );
		if ( ! res.ok ) return;
		const pack: Record<string, string> = await res.json();
		const types: Record<string, string> = {};
		for ( const [ k, b64 ] of Object.entries( pack ) ) {

			const bin = atob( b64 );
			const u8 = new Uint8Array( bin.length );
			for ( let i = 0; i < bin.length; i ++ ) u8[ i ] = bin.charCodeAt( i );
			const type = bin.startsWith( '\x89PNG' ) ? 'image/png' : bin.startsWith( '\xff\xd8' ) ? 'image/jpeg' : 'image/webp';
			types[ k ] = type;
			urls[ k ] = URL.createObjectURL( new Blob( [ u8 ], { type } ) );

		}

		// some hosts' content policy blocks blob: images; check one and fall back to data: URLs
		const first = Object.keys( urls )[ 0 ];
		if ( first ) {

			const ok = await new Promise<boolean>( ( resolve ) => {

				const img = new Image();
				img.onload = () => resolve( true );
				img.onerror = () => resolve( false );
				img.src = urls[ first ];
				setTimeout( () => resolve( false ), 4000 );

			} );
			if ( ! ok ) for ( const k of Object.keys( urls ) ) { URL.revokeObjectURL( urls[ k ] ); urls[ k ] = `data:${types[ k ]};base64,${pack[ k ]}`; }

		}

	} catch { /* no art pack yet: placeholders everywhere */ }

}

export const hasArt = ( key: string ) => !! urls[ key ];
export const artUrl = ( key: string ) => urls[ key ] ?? null;

/** Small brand mark for a job/story card, or '' when that logo hasn't been made yet. */
export function logoHtml( key: string ) {

	const u = urls[ `logo_${key}` ];
	return u ? `<img class="logo-mark" src="${u}" alt="" draggable="false">` : '';

}

/** <img> if the art exists, otherwise the placeholder markup. */
export function artHtml( key: string, fallback: () => string, cls = '' ) {

	const u = urls[ key ];
	return u ? `<img class="${cls}" src="${u}" alt="" draggable="false">` : fallback();

}

export function portraitHtml( who: string, mood: Mood = 'neutral' ) {

	const key = urls[ `portrait_${who}_${mood}` ] ? `portrait_${who}_${mood}` : `portrait_${who}_neutral`;
	return artHtml( key, () => placeholderPortrait( who, mood ), 'portrait-img' );

}

export function sceneHtml( key: string ) {

	return artHtml( key, () => placeholderScene( key ), 'scene-img' );

}

// ------------------------------------------------------------------ placeholders

function placeholderPortrait( who: string, mood: Mood ) {

	const c = CAST[ who ] ?? CAST.you;
	const initials = c.name.replace( /^(Dr\.|Mrs\.|Mr\.)\s*/, '' ).split( /\s+/ ).map( ( w ) => w[ 0 ] ).join( '' ).slice( 0, 2 );
	const brow = mood === 'worried' ? 'M70 92 q14 -8 26 0 M124 92 q12 -8 26 0' : mood === 'happy' ? 'M70 90 q14 -6 26 0 M124 90 q12 -6 26 0' : 'M70 90 h26 M124 90 h26';
	const mouth = mood === 'happy' ? 'M92 128 q18 14 36 0' : mood === 'worried' ? 'M94 134 q16 -8 32 0' : 'M96 130 h28';
	return `<svg class="portrait-img ph" viewBox="0 0 220 260" xmlns="http://www.w3.org/2000/svg" aria-label="${c.name}">
		<defs><radialGradient id="g-${who}" cx="0.3" cy="0.2" r="1"><stop offset="0" stop-color="${c.color}" stop-opacity="0.55"/><stop offset="0.6" stop-color="#0b0d10"/></radialGradient></defs>
		<rect width="220" height="260" fill="url(#g-${who})"/>
		<path d="M30 260 q10 -70 80 -78 q70 8 80 78z" fill="#15181d" stroke="${c.color}" stroke-opacity="0.6"/>
		<ellipse cx="110" cy="104" rx="46" ry="54" fill="#1b1f25" stroke="${c.color}" stroke-opacity="0.7"/>
		<path d="${brow}" stroke="#f4f6f8" stroke-opacity="0.7" stroke-width="3" fill="none" stroke-linecap="round"/>
		<circle cx="83" cy="104" r="4" fill="#f4f6f8"/><circle cx="137" cy="104" r="4" fill="#f4f6f8"/>
		<path d="${mouth}" stroke="#f4f6f8" stroke-opacity="0.8" stroke-width="3" fill="none" stroke-linecap="round"/>
		<text x="110" y="232" text-anchor="middle" font-family="Inter, sans-serif" font-size="22" font-weight="700" letter-spacing="4" fill="${c.color}" opacity="0.9">${initials}</text>
	</svg>`;

}

const SCENE_TINT: Record<string, [ string, string ]> = {
	office: [ '#1a2a33', '#3fe0ff' ], pod: [ '#2a2018', '#f2d18b' ], garage: [ '#2a1416', '#ff4d4f' ], hospital: [ '#13282a', '#7cf2c9' ],
	canyon: [ '#14161f', '#c58bff' ], stadium: [ '#271d12', '#ffb547' ], home_pod_day: [ '#2a2520', '#f2d18b' ], home_pod_night: [ '#12131c', '#ffb547' ],
	home_flat_day: [ '#1d2630', '#9ad1ff' ], home_flat_night: [ '#0f1320', '#3fe0ff' ], home_penthouse_day: [ '#22303c', '#f4f6f8' ], home_penthouse_night: [ '#0b0e18', '#c58bff' ]
};

/** A stylised room / location: wall, window with a skyline, a lamp glow. */
function placeholderScene( key: string ) {

	const k = key.replace( /^scene_/, '' );
	const [ wall, light ] = SCENE_TINT[ k ] ?? [ '#15181d', '#3fe0ff' ];
	const night = k.includes( 'night' ) || k === 'canyon' || k === 'garage';
	const sky = night ? '#070912' : '#8fb7d8';
	let towers = '';
	for ( let i = 0; i < 16; i ++ ) {

		const x = 330 + i * 38, h = 80 + ( ( i * 53 ) % 170 ), w = 26 + ( i * 7 ) % 14;
		towers += `<rect x="${x}" y="${420 - h}" width="${w}" height="${h}" fill="${night ? '#10131c' : '#5b7590'}"/>`;
		if ( night ) for ( let j = 0; j < 5; j ++ ) towers += `<rect x="${x + 5 + ( j % 2 ) * 10}" y="${430 - h + j * 16}" width="4" height="6" fill="${light}" opacity="0.7"/>`;

	}

	const room = k.startsWith( 'home_' ) || k === 'pod';
	return `<svg class="scene-img ph" viewBox="0 0 1280 720" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
		<rect width="1280" height="720" fill="${wall}"/>
		<rect x="300" y="120" width="660" height="330" rx="6" fill="${sky}"/>
		<clipPath id="w-${k}"><rect x="300" y="120" width="660" height="330" rx="6"/></clipPath>
		<g clip-path="url(#w-${k})">${towers}</g>
		<path d="M300 285 h660 M630 120 v330" stroke="#000" stroke-opacity="0.35" stroke-width="6"/>
		<rect x="300" y="120" width="660" height="330" rx="6" fill="none" stroke="#000" stroke-opacity="0.45" stroke-width="12"/>
		<rect y="560" width="1280" height="160" fill="#000" opacity="0.35"/>
		${room ? `<rect x="60" y="470" width="300" height="110" rx="10" fill="#0d0f12" opacity="0.85"/><rect x="70" y="455" width="120" height="30" rx="10" fill="${light}" opacity="0.25"/>
		<rect x="900" y="430" width="240" height="140" rx="6" fill="#0d0f12" opacity="0.85"/><rect x="930" y="380" width="120" height="70" rx="4" fill="${light}" opacity="0.35"/>` : `<rect x="80" y="420" width="420" height="160" rx="8" fill="#0d0f12" opacity="0.7"/>`}
		<circle cx="1120" cy="150" r="220" fill="${light}" opacity="0.10"/>
		<text x="40" y="690" font-family="Inter, sans-serif" font-size="14" letter-spacing="3" fill="#ffffff" opacity="0.35">${k.toUpperCase().replace( /_/g, ' ' )} · PLACEHOLDER ART</text>
	</svg>`;

}
