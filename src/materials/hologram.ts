/**
 * Holographic screens & billboards.
 * Additive, unlit, with: scanlines, per-screen flicker, slight RGB split, edge (fresnel-like)
 * glow and a little horizontal noise distortion. Artwork is drawn procedurally to canvases
 * (invented brands only — no real-world logos).
 */
import * as THREE from 'three/webgpu';
import {
	float, vec2, vec3, vec4, color, uv, texture, time, sin, hash, floor, smoothstep, mix, abs, max, uniform, mx_noise_float, min
} from 'three/tsl';

export interface HoloOptions { tint?: THREE.ColorRepresentation; intensity?: number; opacity?: number; solid?: boolean; seed?: number }

export function hologramMaterial( map: THREE.Texture, opts: HoloOptions = {} ) {

	const m = new THREE.MeshBasicNodeMaterial( {
		transparent: true,
		depthWrite: false,
		side: THREE.DoubleSide,
		blending: opts.solid ? THREE.NormalBlending : THREE.AdditiveBlending
	} );
	const seed = uniform( opts.seed ?? Math.random() * 100 );
	const intensity = uniform( opts.intensity ?? 3 );
	const tint = color( new THREE.Color( opts.tint ?? 0xffffff ) );
	const t = time.add( seed );

	// noise distortion: occasional horizontal tearing
	const tear = smoothstep( 0.92, 1.0, mx_noise_float( vec2( t.mul( 0.7 ), seed ) ).mul( 0.5 ).add( 0.5 ) );
	const wob = mx_noise_float( vec2( uv().y.mul( 40 ), t.mul( 3 ) ) ).mul( 0.004 ).add( tear.mul( mx_noise_float( vec2( uv().y.mul( 9 ), t.mul( 20 ) ) ).mul( 0.03 ) ) );
	const st = uv().add( vec2( wob, 0 ) );

	// RGB split
	const split = float( 0.0025 ).add( tear.mul( 0.01 ) );
	const r = texture( map, st.add( vec2( split, 0 ) ) ).r;
	const g = texture( map, st ).g;
	const b = texture( map, st.sub( vec2( split, 0 ) ) ).b;
	const a = texture( map, st ).a;
	let col: any = vec3( r, g, b ).mul( tint );

	// scanlines + flicker
	const scan = sin( uv().y.mul( 520 ).add( t.mul( 12 ) ) ).mul( 0.5 ).add( 0.5 ).mul( 0.25 ).add( 0.75 );
	const flicker = hash( floor( t.mul( 14 ) ) ).mul( 0.18 ).add( 0.82 );
	// edge glow (screen frame)
	const e = min( min( uv().x, uv().x.oneMinus() ), min( uv().y, uv().y.oneMinus() ) );
	const edge = smoothstep( 0.03, 0.0, e );
	col = col.mul( scan ).mul( flicker ).add( tint.mul( edge ).mul( 0.6 ) );

	m.colorNode = vec4( col.mul( intensity ), max( a, edge ).mul( opts.opacity ?? 0.9 ) );
	return m;

}

// ------------------------------------------------------------------ procedural artwork

const BRANDS = [ 'NEOKAI', 'ZENITH//', 'HALCYON', 'ORBITAL', 'KUREI', 'AXIOM-7', 'VANTA', 'SOLACE', 'MERIDIAN', 'NOVA ARC' ];

function canvas( w: number, h: number ) {

	const c = document.createElement( 'canvas' );
	c.width = w; c.height = h;
	return [ c, c.getContext( '2d' )! ] as const;

}

function finish( c: HTMLCanvasElement ) {

	const t = new THREE.CanvasTexture( c );
	t.colorSpace = THREE.SRGBColorSpace;
	t.anisotropy = 4;
	return t;

}

/** Big portrait billboard: stylised face profile made of glowing lines. */
export function faceAd( seed: number, hue: number ) {

	const [ c, x ] = canvas( 512, 1024 );
	const rnd = mulberry( seed );
	const g = x.createLinearGradient( 0, 0, 0, 1024 );
	g.addColorStop( 0, `hsla(${hue},80%,18%,0.95)` );
	g.addColorStop( 1, `hsla(${hue + 40},90%,8%,0.95)` );
	x.fillStyle = g; x.fillRect( 0, 0, 512, 1024 );
	// face profile (abstract): layered contour lines
	x.lineWidth = 2;
	for ( let k = 0; k < 26; k ++ ) {

		x.strokeStyle = `hsla(${hue + k * 3},100%,${55 + k}%,${0.15 + k / 40})`;
		x.beginPath();
		const s = 1 - k * 0.025;
		x.moveTo( 330 * s + 60, 120 );
		x.bezierCurveTo( 140 * s + 60, 140, 120 * s + 60, 330, 170 * s + 50, 420 );
		x.bezierCurveTo( 130 * s + 40, 470, 140 * s + 50, 520, 180 * s + 50, 540 );
		x.bezierCurveTo( 160 * s + 50, 590, 200 * s + 50, 640, 240 * s + 40, 650 );
		x.bezierCurveTo( 230 * s + 50, 720, 300 * s + 40, 780, 380 * s + 40, 800 );
		x.stroke();

	}

	// eye glint
	x.fillStyle = `hsla(${hue + 160},100%,70%,1)`;
	x.beginPath(); x.ellipse( 250, 400, 22, 8, 0, 0, Math.PI * 2 ); x.fill();
	// brand + copy
	x.fillStyle = '#fff';
	x.font = 'bold 64px monospace';
	x.fillText( BRANDS[ Math.floor( rnd() * BRANDS.length ) ], 30, 920 );
	x.font = '28px monospace';
	x.fillStyle = `hsla(${hue + 30},100%,75%,1)`;
	x.fillText( 'SEE FURTHER  ·  FEEL MORE', 30, 970 );
	return finish( c );

}

/** Wide ad / info panel with bars, glyphs and a headline. */
export function panelAd( seed: number, hue: number, wide = true ) {

	const w = wide ? 1024 : 512, h = wide ? 512 : 512;
	const [ c, x ] = canvas( w, h );
	const rnd = mulberry( seed );
	x.fillStyle = `hsla(${hue},70%,10%,0.85)`; x.fillRect( 0, 0, w, h );
	for ( let i = 0; i < 18; i ++ ) {

		x.fillStyle = `hsla(${hue + rnd() * 60},100%,${50 + rnd() * 30}%,${0.25 + rnd() * 0.6})`;
		x.fillRect( rnd() * w, rnd() * h, rnd() * w * 0.3, 2 + rnd() * 10 );

	}

	x.strokeStyle = `hsla(${hue},100%,70%,0.9)`; x.lineWidth = 3;
	x.beginPath();
	for ( let i = 0; i <= 40; i ++ ) x.lineTo( 40 + i * ( w - 80 ) / 40, h * 0.7 - Math.sin( i * 0.5 + seed ) * 40 - rnd() * 30 );
	x.stroke();
	x.fillStyle = '#fff';
	x.font = `bold ${wide ? 92 : 64}px monospace`;
	x.fillText( BRANDS[ Math.floor( rnd() * BRANDS.length ) ], 40, wide ? 140 : 120 );
	x.font = '30px monospace';
	x.fillStyle = `hsla(${hue + 20},100%,80%,1)`;
	x.fillText( [ 'SECTOR 7 TRANSIT ONLINE', 'AIR QUALITY 41 · GOOD', 'UPLINK 99.8%', 'NIGHT MARKET 21:00' ][ Math.floor( rnd() * 4 ) ], 40, wide ? 200 : 180 );
	return finish( c );

}

/** Small translucent cyan HUD-style holo screen (floating in the air). */
export function holoScreen( seed: number ) {

	const [ c, x ] = canvas( 512, 320 );
	const rnd = mulberry( seed );
	x.clearRect( 0, 0, 512, 320 );
	x.fillStyle = 'rgba(40,220,255,0.12)'; x.fillRect( 0, 0, 512, 320 );
	x.strokeStyle = 'rgba(80,235,255,0.9)'; x.lineWidth = 3; x.strokeRect( 6, 6, 500, 308 );
	x.fillStyle = 'rgba(120,240,255,0.95)';
	x.font = 'bold 34px monospace'; x.fillText( [ 'NAV//GRID', 'TRAFFIC', 'WEATHER', 'DRONE NET' ][ Math.floor( rnd() * 4 ) ], 24, 50 );
	x.font = '20px monospace';
	for ( let i = 0; i < 7; i ++ ) {

		x.globalAlpha = 0.5 + rnd() * 0.5;
		x.fillRect( 24, 80 + i * 30, 60 + rnd() * 300, 10 );

	}

	x.globalAlpha = 1;
	x.beginPath(); x.arc( 420, 190, 55, 0, Math.PI * 2 ); x.stroke();
	x.beginPath(); x.arc( 420, 190, 55, - 1.2, - 1.2 + rnd() * 4 ); x.lineWidth = 10; x.stroke();
	return finish( c );

}

export function mulberry( a: number ) {

	return function () {

		a |= 0; a = a + 0x6D2B79F5 | 0;
		let t = Math.imul( a ^ a >>> 15, 1 | a );
		t = t + Math.imul( t ^ t >>> 7, 61 | t ) ^ t;
		return ( ( t ^ t >>> 14 ) >>> 0 ) / 4294967296;

	};

}

export { vec3, mix, abs };
