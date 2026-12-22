/**
 * Game UI: pilot badge, mission panel, flight instruments, rotating minimap, prompts, toasts,
 * the Missions / Garage / Achievements menu and the mission result card.
 */
import * as THREE from 'three/webgpu';
import { progress, level, levelProgress, ACHIEVEMENTS, LEVEL_XP } from '../game/progress';
import { MISSIONS, CHAPTERS, chapterUnlocked, type MissionDef, type MissionState } from '../game/missions';
import { CARS, PAINT_SWATCHES, type CarId } from '../game/vehicle';
import type { Tower } from '../world/city';
import { GRID, pads, CAR_SPAWN } from '../world/layout';
import { isTouch } from '../core/input';

const $ = <T extends HTMLElement = HTMLElement>( id: string ) => document.getElementById( id ) as T;
const esc = ( s: string ) => s.replace( /[&<>"']/g, ( c ) => ( { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' } as any )[ c ] );
const STAR = '<svg viewBox="0 0 24 24"><path d="M12 2.6l2.9 6 6.6.8-4.9 4.6 1.3 6.5L12 17.3l-5.9 3.2 1.3-6.5L2.5 9.4l6.6-.8z"/></svg>';
const stars = ( n: number ) => [ 0, 1, 2 ].map( ( i ) => STAR.replace( '<svg', `<svg class="${i < n ? 'on' : 'off'}"` ) ).join( '' );
const TYPE_NAME: Record<string, string> = { rings: 'Ring race', delivery: 'Delivery', chase: 'Pursuit', op: 'Story' };
/** The objectives a story mission is made of, in order, for its card ("Land · On foot · Tail · Evade"). */
const STEP_NAME: Record<string, string> = { go: 'Fly', foot: 'On foot', board: '', collect: 'Collect', rings: 'Rings', race: 'Race', tail: 'Tail', scan: 'Scan', takedown: 'Takedown', escort: 'Escort', smash: 'Smash', evade: 'Evade police' };
const objectives = ( m: MissionDef ) => ( m.steps ?? [] ).flatMap( ( st: any ) => [
	st.cargo ? ( st.cargo.kind === 'hot' ? 'Hot food' : st.cargo.maxKmh ? `Fragile · max ${st.cargo.maxKmh} km/h` : 'Fragile cargo' ) : '',
	st.do === 'go' ? ( st.ground ? 'Drive only' : st.land ? 'Land' : 'Fly' ) : st.do === 'foot' ? ( /^hand/i.test( st.action ) ? 'Hand over' : st.action.split( ' ' )[ 0 ] ) : STEP_NAME[ st.do ]
] ).filter( Boolean ).filter( ( v, i, a ) => v !== a[ i - 1 ] ).join( ' · ' );
const fmt = ( s: number ) => `${Math.floor( s / 60 )}:${String( Math.floor( s % 60 ) ).padStart( 2, '0' )}`;

const TOUCH_NAMES: Record<string, string> = { Q: 'Climb', E: 'Down', W: 'Stick', S: 'Stick', Space: 'Brake' };

export class GameUI {

	private toastBox = $( 'toasts' );
	private mm = $<HTMLCanvasElement>( 'minimap' );
	private mmx = this.mm.getContext( '2d' )!;
	onStartMission: ( m: MissionDef ) => void = () => {};
	onSelectCar: ( id: CarId ) => void = () => {};
	onPaint: ( c: number ) => void = () => {};
	onClose: () => void = () => {};
	onRetry: () => void = () => {};
	onNext: () => void = () => {};
	onFree: () => void = () => {};
	tab: 'missions' | 'garage' | 'achievements' = 'missions';

	constructor( private towers: Tower[] ) {

		document.querySelectorAll<HTMLButtonElement>( '.menu-tabs button[data-tab]' ).forEach( ( b ) => b.addEventListener( 'click', () => this.openMenu( b.dataset.tab as any ) ) );
		$( 'menu-close' ).addEventListener( 'click', () => { this.closeMenu(); this.onClose(); } );
		$( 'r-retry' ).addEventListener( 'click', () => this.onRetry() );
		$( 'r-next' ).addEventListener( 'click', () => this.onNext() );
		$( 'r-free' ).addEventListener( 'click', () => this.onFree() );
		this.updatePilot();

	}

	show( on: boolean ) { $( 'game-hud' ).classList.toggle( 'hidden', ! on ); }
	get menuOpen() { return ! $( 'menu' ).classList.contains( 'hidden' ); }

	updatePilot() {

		const l = level();
		$( 'pilot-lvl' ).textContent = String( l );
		$( 'pilot-xp' ).style.width = `${Math.round( levelProgress() * 100 )}%`;

	}

	prompt( text: string ) {

		const p = $( 'prompt' );
		if ( p.dataset.t === text ) return;
		p.dataset.t = text;
		const m = /^(\w+) · (.*)$/.exec( text );
		// on touch, name the on-screen button instead of the key
		if ( m && isTouch ) m[ 1 ] = m[ 1 ] === 'F' ? $( 'touch-act' ).textContent! : TOUCH_NAMES[ m[ 1 ] ] ?? m[ 1 ];
		p.innerHTML = m ? `<kbd>${esc( m[ 1 ] )}</kbd>${esc( m[ 2 ] )}` : esc( text );
		p.classList.toggle( 'on', !! text );

	}

	/** world positions drawn on the minimap: police cruisers, rival racers */
	blips: THREE.Vector3[] = [];
	raceBlips: THREE.Vector3[] = [];

	/** Wanted level stars (top right); `searching`: they've lost sight of you (stars blink). */
	wanted( n: number, searching: boolean ) {

		const el = $( 'wanted' );
		el.classList.toggle( 'hidden', n <= 0 );
		el.classList.toggle( 'search', searching );
		el.classList.toggle( 'hot', n > 0 && ! searching );
		el.querySelectorAll( 'svg' ).forEach( ( s, i ) => s.classList.toggle( 'on', i < n ) );

	}

	toast( title: string, text: string, kind: '' | 'ach' = '' ) {

		const el = document.createElement( 'div' );
		el.className = 'toast ' + kind;
		el.innerHTML = `<b>${esc( title )}</b>${esc( text )}`;
		this.toastBox.appendChild( el );
		setTimeout( () => el.classList.add( 'out' ), 4200 );
		setTimeout( () => el.remove(), 4700 );

	}

	flight( on: boolean, kmh = 0, alt = 0, boost = 1, hull = 1 ) {

		$( 'flight' ).classList.toggle( 'hidden', ! on );
		if ( document.body.classList.contains( 'in-car' ) !== on ) {

			document.body.classList.toggle( 'in-car', on ); // the on-foot health bar steps aside for the vehicle meter
			// the same touch buttons drive the car (Jump climbs, Run boosts, Down descends): say what they do now
			$( 'touch-jump' ).textContent = on ? 'Climb' : 'Jump';
			$( 'touch-run' ).textContent = on ? 'Boost' : 'Run';
			$( 'touch-act' ).textContent = on ? 'Exit' : 'Use';

		}
		if ( ! on ) return;
		$( 'f-speed' ).textContent = String( Math.round( kmh ) );
		$( 'f-alt' ).textContent = String( Math.round( alt ) );
		$( 'f-boost' ).style.width = `${boost * 100}%`;
		$( 'f-veh' ).style.width = `${hull * 100}%`;
		$( 'f-veh-pct' ).textContent = `${Math.ceil( hull * 100 )}%`;
		const row = $( 'f-veh-row' );
		row.classList.toggle( 'warn', hull <= 0.5 && hull > 0.25 );
		row.classList.toggle( 'crit', hull <= 0.25 );

	}

	// ---- vehicle damage alert ----
	private alertTimer = 0;
	/** A hit took `lost` (0..1) of the hull: flash the screen edges and pop the loss next to the meter. */
	damageHit( lost: number ) {

		const f = $( 'dmg-flash' );
		f.style.setProperty( '--a', String( Math.min( 0.85, 0.25 + lost * 4 ) ) );
		f.classList.remove( 'hit' ); void f.offsetWidth; f.classList.add( 'hit' );
		requestAnimationFrame( () => requestAnimationFrame( () => f.classList.remove( 'hit' ) ) );
		const p = $( 'dmg-pop' );
		p.textContent = `−${Math.max( 1, Math.round( lost * 100 ) )}%`;
		p.classList.remove( 'on' ); void p.offsetWidth; p.classList.add( 'on' );

	}
	/** Banner under the top of the screen; `crit` = red. Stays up for `secs`. */
	hullAlert( title: string, text: string, crit: boolean, secs = 4 ) {

		const a = $( 'veh-alert' );
		$( 'va-title' ).textContent = title; $( 'va-text' ).textContent = text;
		a.classList.toggle( 'crit', crit ); a.classList.add( 'on' );
		clearTimeout( this.alertTimer );
		this.alertTimer = window.setTimeout( () => a.classList.remove( 'on' ), secs * 1000 );

	}
	/** Low-hull red glow around the screen while flying a car at ≤ 25 %. */
	hullCritical( on: boolean ) { $( 'dmg-flash' ).classList.toggle( 'crit', on ); }
	clearHullAlert() { clearTimeout( this.alertTimer ); $( 'veh-alert' ).classList.remove( 'on' ); this.hullCritical( false ); }

	mission( s: MissionState | null ) {

		$( 'mission-panel' ).classList.toggle( 'hidden', ! s );
		if ( ! s ) return;
		$( 'm-chapter' ).textContent = s.def.label ?? ( s.def.steps ? `Chapter ${s.def.chapter} · Objective ${( s.opStep ?? 0 ) + 1}/${s.def.steps.length}` : `${TYPE_NAME[ s.def.type ]} · Chapter ${s.def.chapter}` );
		// arcade runs have no mission time limit (def.time is a 1e9 sentinel); their clock is the arcade HUD
		const left = s.def.arcade ? Infinity : Math.max( 0, s.def.time - s.elapsed );
		$( 'm-timer' ).textContent = s.def.arcade ? '' : fmt( left );
		$( 'm-timer' ).classList.toggle( 'low', left < 15 );
		$( 'm-title' ).textContent = s.def.title;
		const warn = !! ( s.def.fragile && s.damaged );
		$( 'm-status' ).textContent = s.status + ( warn ? ' · cargo damaged' : '' );
		$( 'm-status' ).parentElement!.classList.toggle( 'warn', warn );
		$( 'm-dist' ).textContent = s.countdown > 0 ? '' : s.distance >= 1000 ? `${( s.distance / 1000 ).toFixed( 1 )} km` : `${Math.round( s.distance )} m`;
		$( 'm-progress' ).style.width = `${s.progress * 100}%`;

	}

	/** Top-down minimap that rotates with the camera heading, with the mission route + objective on top. */
	minimap( pos: THREE.Vector3, heading: number, ms: MissionState | null ) {

		const c = this.mmx, W = this.mm.width, R = W / 2, scale = R / 420; // 420 m radius
		const cs = Math.cos( heading ), sn = Math.sin( heading );
		const toScreen = ( p: THREE.Vector3 ) => { const dx = p.x - pos.x, dz = p.z - pos.z; return [ R + ( dx * cs - dz * sn ) * scale, R + ( dx * sn + dz * cs ) * scale ]; };
		const pulse = 0.5 + 0.5 * Math.sin( performance.now() / 220 );
		c.clearRect( 0, 0, W, W );
		c.save();
		c.beginPath(); c.arc( R, R, R - 1, 0, Math.PI * 2 ); c.clip();
		c.save();
		c.translate( R, R ); c.rotate( heading ); c.scale( scale, scale ); c.translate( - pos.x, - pos.z );
		// roads
		c.strokeStyle = 'rgba(255,255,255,0.07)';
		c.lineWidth = 22;
		const P = GRID.pitch, O = GRID.offset;
		const k0x = Math.floor( ( pos.x - 500 - O ) / P ), k0z = Math.floor( ( pos.z - 500 - O ) / P );
		c.beginPath();
		for ( let k = k0x; k < k0x + 9; k ++ ) { c.moveTo( O + k * P, pos.z - 520 ); c.lineTo( O + k * P, pos.z + 520 ); }
		for ( let k = k0z; k < k0z + 9; k ++ ) { c.moveTo( pos.x - 520, O + k * P ); c.lineTo( pos.x + 520, O + k * P ); }
		c.stroke();
		// buildings (lighter = taller than you)
		for ( const t of this.towers ) {

			if ( Math.abs( t.x - pos.x ) > 520 || Math.abs( t.z - pos.z ) > 520 ) continue;
			c.fillStyle = `rgba(195,201,208,${t.top > pos.y ? 0.42 : 0.18})`;
			c.fillRect( t.x - t.w / 2, t.z - t.d / 2, t.w, t.d );

		}

		// landing pads + home
		c.fillStyle = 'rgba(255,255,255,0.35)';
		for ( const p of pads ) { c.beginPath(); c.arc( p.pos.x, p.pos.z, 6, 0, Math.PI * 2 ); c.fill(); }
		c.fillStyle = '#ffffff'; c.fillRect( CAR_SPAWN.x - 9, CAR_SPAWN.z - 9, 18, 18 );
		c.restore();

		// ---- mission overlay (screen space so markers stay crisp and upright) ----
		const AMBER = '#ffb547', RED = '#ff4d4f';
		const next = ms ? ms.target : null;
		if ( ms ) {

			const kind = ms.kind ?? ms.def.type;
			const remaining = kind === 'rings' ? ms.targets.slice( ms.stage ) : kind === 'delivery' ? ms.targets.slice( ms.stage ) : [];
			const col = kind === 'chase' ? RED : AMBER;
			// route line: you → next → the rest
			c.setLineDash( [ 6, 5 ] ); c.lineWidth = 2.5; c.strokeStyle = col; c.globalAlpha = 0.85;
			c.beginPath(); c.moveTo( R, R );
			const [ nx, ny ] = toScreen( ms.target ); c.lineTo( nx, ny );
			c.stroke();
			c.setLineDash( [] );
			if ( remaining.length > 1 ) {

				c.globalAlpha = 0.45; c.lineWidth = 2; c.strokeStyle = '#ffffff';
				c.beginPath();
				remaining.forEach( ( p, i ) => { const [ x, y ] = toScreen( p ); if ( i ) c.lineTo( x, y ); else c.moveTo( x, y ); } );
				c.stroke();

			}

			c.globalAlpha = 1;
			// later checkpoints: small white dots (numbered for rings)
			c.font = '600 15px Inter, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
			remaining.forEach( ( p, i ) => {

				if ( i === 0 ) return;
				const [ x, y ] = toScreen( p );
				c.fillStyle = 'rgba(255,255,255,0.85)';
				c.beginPath(); c.arc( x, y, kind === 'delivery' ? 9 : 5, 0, Math.PI * 2 ); c.fill();
				if ( kind === 'delivery' ) { c.fillStyle = '#08090b'; c.fillText( 'D', x, y + 1 ); }

			} );
			// current objective: pulsing ring + solid core (+ label)
			const [ tx, ty ] = toScreen( ms.target );
			c.strokeStyle = col; c.lineWidth = 3; c.globalAlpha = 0.35 + 0.5 * ( 1 - pulse );
			c.beginPath(); c.arc( tx, ty, 12 + pulse * 10, 0, Math.PI * 2 ); c.stroke();
			c.globalAlpha = 1; c.fillStyle = col;
			c.beginPath(); c.arc( tx, ty, 10, 0, Math.PI * 2 ); c.fill();
			c.fillStyle = '#08090b';
			const label = kind === 'rings' ? String( ms.stage + 1 ) : kind === 'delivery' ? ( ms.stage === 0 ? 'P' : 'D' ) : '';
			if ( label ) c.fillText( label, tx, ty + 1 );

		}

		c.restore();

		// objective beyond the map edge: amber chevron on the rim pointing at it
		if ( next ) {

			const [ sx, sy ] = toScreen( next );
			let x = sx - R, y = sy - R;
			const d = Math.hypot( x, y );
			if ( d > R - 16 ) {

				x *= ( R - 16 ) / d; y *= ( R - 16 ) / d;
				const a = Math.atan2( y, x );
				c.save(); c.translate( R + x, R + y ); c.rotate( a );
				c.fillStyle = ( ms?.kind ?? ms?.def.type ) === 'chase' ? RED : AMBER;
				c.beginPath(); c.moveTo( 12, 0 ); c.lineTo( - 6, 9 ); c.lineTo( - 2, 0 ); c.lineTo( - 6, - 9 ); c.closePath(); c.fill();
				c.restore();

			}

		}

		// police cruisers: flashing red / blue dots
		const fl = Math.floor( performance.now() / 250 ) % 2;
		for ( const b of this.blips ) {

			const [ x, y ] = toScreen( b );
			const dx = x - R, dy = y - R, dd = Math.hypot( dx, dy ), k = dd > R - 10 ? ( R - 10 ) / dd : 1;
			c.fillStyle = fl ? '#ff2a40' : '#3a78ff'; c.strokeStyle = 'rgba(0,0,0,.6)'; c.lineWidth = 2;
			c.beginPath(); c.arc( R + dx * k, R + dy * k, 6, 0, Math.PI * 2 ); c.stroke(); c.fill();

		}
		for ( const b of this.raceBlips ) {

			const [ x, y ] = toScreen( b );
			const dx = x - R, dy = y - R, dd = Math.hypot( dx, dy ), k = dd > R - 10 ? ( R - 10 ) / dd : 1;
			c.fillStyle = '#3fe0ff'; c.strokeStyle = 'rgba(0,0,0,.6)'; c.lineWidth = 2;
			c.beginPath(); c.arc( R + dx * k, R + dy * k, 5, 0, Math.PI * 2 ); c.stroke(); c.fill();

		}

		// you (always pointing up)
		c.fillStyle = '#ffffff'; c.strokeStyle = 'rgba(0,0,0,.6)'; c.lineWidth = 2;
		c.beginPath(); c.moveTo( R, R - 12 ); c.lineTo( R + 8, R + 9 ); c.lineTo( R, R + 4 ); c.lineTo( R - 8, R + 9 ); c.closePath(); c.stroke(); c.fill();
		// north tick
		// world north (-Z) on the rotated map
		c.fillStyle = 'rgba(255,255,255,.75)'; c.font = '700 14px Inter, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
		c.fillText( 'N', R + sn * ( R - 14 ), R - cs * ( R - 14 ) );

	}

	/** Screen-space waypoint over the current objective. */
	waypoint( x: number, y: number, dist: number, edge: boolean, kind: string | null ) {

		const w = $( 'waypoint' );
		if ( ! kind ) { w.classList.add( 'hidden' ); return; }
		w.classList.remove( 'hidden' );
		w.classList.toggle( 'edge', edge );
		w.classList.toggle( 'chase', kind === 'chase' );
		// off-screen marker on touch: keep it in the clear band between the mission card and the controls
		const wide = innerWidth > innerHeight;
		if ( isTouch && ( edge || wide ) ) y = Math.min( y, innerHeight - ( wide ? 175 : 400 ) ); // wide: the instruments sit bottom centre, under the car
		if ( isTouch && edge ) y = Math.max( y, wide ? 165 : 230 );
		w.style.transform = `translate(${x.toFixed( 1 )}px, ${y.toFixed( 1 )}px) translate(-50%, -50%)`;
		$( 'wp-dist' ).textContent = dist >= 1000 ? `${( dist / 1000 ).toFixed( 1 )} km` : `${Math.round( dist )} m`;

	}

	/** Big centre-screen 3 · 2 · 1 · GO. */
	countdown( n: number ) {

		const el = $( 'countdown' );
		el.textContent = n > 0 ? String( n ) : 'GO';
		el.classList.toggle( 'go', n <= 0 );
		el.classList.remove( 'show' ); void el.offsetWidth; el.classList.add( 'show' );

	}

	// ------------------------------------------------------------------ menu

	openMenu( tab = this.tab ) {

		this.tab = tab;
		$( 'menu' ).classList.remove( 'hidden' );
		document.querySelectorAll<HTMLButtonElement>( '.menu-tabs button[data-tab]' ).forEach( ( b ) => b.classList.toggle( 'on', b.dataset.tab === tab ) );
		const body = $( 'menu-body' );
		if ( tab === 'missions' ) body.innerHTML = this.missionsHtml();
		else if ( tab === 'garage' ) body.innerHTML = this.garageHtml();
		else body.innerHTML = this.achievementsHtml();
		body.querySelectorAll<HTMLButtonElement>( '[data-mission]' ).forEach( ( b ) => b.addEventListener( 'click', () => {

			const m = MISSIONS.find( ( x ) => x.id === b.dataset.mission );
			if ( m ) { this.closeMenu(); this.onStartMission( m ); }

		} ) );
		body.querySelectorAll<HTMLElement>( '[data-car]' ).forEach( ( b ) => b.addEventListener( 'click', () => {

			if ( b.classList.contains( 'locked' ) ) return;
			this.onSelectCar( b.dataset.car as CarId );
			this.openMenu( 'garage' );

		} ) );
		body.querySelectorAll<HTMLElement>( '[data-paint]' ).forEach( ( b ) => b.addEventListener( 'click', () => {

			this.onPaint( parseInt( b.dataset.paint!, 10 ) );
			this.openMenu( 'garage' );

		} ) );

	}

	closeMenu() { $( 'menu' ).classList.add( 'hidden' ); }

	private missionsHtml() {

		const l = level();
		const done = MISSIONS.filter( ( m ) => progress.results[ m.id ] ).length;
		const starsWon = MISSIONS.reduce( ( a, m ) => a + ( progress.results[ m.id ]?.stars ?? 0 ), 0 );
		const sum = `<div class="menu-sum">
			<div><span class="eyebrow">Pilot level</span><b>${l}</b></div>
			<div><span class="eyebrow">Next level</span><b>${l < LEVEL_XP.length ? `${( LEVEL_XP[ l ] - progress.xp ).toLocaleString()} XP` : 'Max'}</b></div>
			<div><span class="eyebrow">Completed</span><b>${done} / ${MISSIONS.length}</b></div>
			<div><span class="eyebrow">Stars</span><b>${starsWon} / ${MISSIONS.length * 3}</b></div>
			<div><span class="eyebrow">Credits</span><b>${progress.credits.toLocaleString()}</b></div></div>`;
		return sum + CHAPTERS.map( ( ch ) => {

			const open = chapterUnlocked( ch.n, l );
			const cards = MISSIONS.filter( ( m ) => m.chapter === ch.n ).map( ( m ) => {

				const r = progress.results[ m.id ];
				return `<button class="mcard" data-mission="${m.id}" ${open ? '' : 'disabled'}>
					<div class="mc-top"><span class="mc-type">${m.steps ? `${m.steps.length} objectives` : TYPE_NAME[ m.type ]}</span><span class="mc-time">${fmt( m.time )} limit</span></div>
					<div class="t">${esc( m.title )}</div>
					<div class="b">${esc( m.brief )}</div>
					${m.steps ? `<div class="b" style="opacity:.75;margin-top:4px">${esc( objectives( m ) )}</div>` : ''}
					<div class="mc-foot"><span class="stars">${stars( r?.stars ?? 0 )}</span>
						<span class="reward">${r ? `Best ${fmt( r.time )} · ` : ''}+${m.xp} XP · ${m.credits} cr</span></div>
				</button>`;

			} ).join( '' );
			return `<section class="chapter"><div class="chapter-head"><span class="eyebrow">Chapter ${ch.n}</span><h3>${esc( ch.title )}</h3>${open ? '' : `<span class="lock">Unlocks at level ${ch.n}</span>`}</div>
				<p class="sub">${esc( ch.text )}</p><div class="cards">${cards}</div></section>`;

		} ).join( '' );

	}

	private garageHtml() {

		const l = level();
		const bar = ( label: string, v: number ) => `<div class="stat"><span>${label}</span><div><i style="width:${Math.round( Math.min( 1, v ) * 100 )}%"></i></div></div>`;
		const cards = ( Object.keys( CARS ) as CarId[] ).map( ( id ) => {

			const c = CARS[ id ];
			const locked = l < c.unlock;
			return `<div class="gcard ${progress.car === id ? 'on' : ''} ${locked ? 'locked' : ''}" data-car="${id}">
				<div class="t">${esc( c.name )}${progress.car === id ? '<small>Selected</small>' : ''}</div>
				<p class="g-line">${locked ? `Unlocks at pilot level ${c.unlock}` : esc( c.tagline )}</p>
				${bar( 'Speed', c.maxSpeed / 75 )}${bar( 'Boost', c.boostSpeed / 140 )}${bar( 'Handling', c.turn / 1.9 )}${bar( 'Climb', c.climb / 30 )}</div>`;

		} ).join( '' );
		const names: Record<number, string> = { 0x101214: 'Obsidian', 0xb7bcc2: 'Liquid silver', 0xe6e8eb: 'Pearl white', 0x3a3e44: 'Graphite', 0x6c7178: 'Gunmetal', 0x8e9399: 'Titanium' };
		const sw = PAINT_SWATCHES.map( ( p ) => `<button data-paint="${p}" class="${progress.paint === p ? 'on' : ''}" style="background:#${p.toString( 16 ).padStart( 6, '0' )}" title="${names[ p ] ?? ''}" aria-label="${names[ p ] ?? 'Paint'}"></button>` ).join( '' );
		return `<div class="garage">${cards}</div><div class="paint-row"><span class="eyebrow">Paint</span><div class="swatches">${sw}</div><span class="best">${names[ progress.paint ] ?? ''} · metallic clear-coat</span></div>`;

	}

	private achievementsHtml() {

		const got = ACHIEVEMENTS.filter( ( a ) => progress.achievements[ a.id ] ).length;
		const s = progress.stats;
		return `<div class="menu-sum">
			<div><span class="eyebrow">Unlocked</span><b>${got} / ${ACHIEVEMENTS.length}</b></div>
			<div><span class="eyebrow">Distance</span><b>${( s.distance / 1000 ).toFixed( 1 )} km</b></div>
			<div><span class="eyebrow">Top speed</span><b>${Math.round( s.topSpeed )} km/h</b></div>
			<div><span class="eyebrow">Missions</span><b>${s.missions}</b></div></div>
			<div class="achs">${ACHIEVEMENTS.map( ( a ) => `<div class="ach ${progress.achievements[ a.id ] ? 'on' : ''}"><div class="i">${a.icon}</div><div><b>${esc( a.title )}</b>${esc( a.text )}</div></div>` ).join( '' )}</div>`;

	}

	// ------------------------------------------------------------------ result

	result( ok: boolean, s: MissionState, nStars: number, lines: string[], hasNext: boolean ) {

		$( 'result' ).classList.remove( 'hidden' );
		const h = $( 'r-head' );
		h.innerHTML = `<small>${ok ? 'Mission complete' : 'Mission failed'}</small>${esc( s.def.title )}`;
		h.classList.toggle( 'fail', ! ok );
		$( 'r-stars' ).innerHTML = ok ? stars( nStars ) : '';
		// lines arrive as "Label: value" → stat tiles; anything else spans the full width
		$( 'r-lines' ).innerHTML = lines.map( ( line ) => {

			const i = line.indexOf( ':' );
			return i > 0 && i < 24 ? `<div><span>${esc( line.slice( 0, i ) )}</span><b>${esc( line.slice( i + 1 ).trim() )}</b></div>` : `<div class="full">${esc( line )}</div>`;

		} ).join( '' );
		$( 'r-next' ).style.display = ok && hasNext ? '' : 'none';

	}

	hideResult() { $( 'result' ).classList.add( 'hidden' ); }
	get resultOpen() { return ! $( 'result' ).classList.contains( 'hidden' ); }

}
