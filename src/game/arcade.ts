/**
 * Arcade mode UI: the in-run HUD (score, clock, combo), the end-of-run card with initials entry,
 * and a local top-10 high-score table. Works with keyboard, mouse, touch and gamepad (the gamepad
 * layer turns the d-pad into arrow keys on the focused element).
 */
import type { MissionState } from './missions';

export interface ArcadeScore { name: string; score: number; rings: number; combo: number; date: number }

const KEY = 'skyline:arcade:v1';
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-';

export function loadScores(): ArcadeScore[] {

	try { const v = JSON.parse( localStorage.getItem( KEY ) || '[]' ); return Array.isArray( v ) ? v.slice( 0, 10 ) : []; } catch { return []; }

}

function saveScores( list: ArcadeScore[] ) { try { localStorage.setItem( KEY, JSON.stringify( list.slice( 0, 10 ) ) ); } catch { /* private mode */ } }

const esc = ( s: string ) => s.replace( /[&<>"]/g, ( c ) => ( { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ c ]! ) );
const fmtTime = ( t: number ) => `${Math.floor( t / 60 )}:${String( Math.floor( t % 60 ) ).padStart( 2, '0' )}.${Math.floor( ( t % 1 ) * 10 )}`;

export class ArcadeUI {

	onAgain: () => void = () => {};
	onMenu: () => void = () => {};
	open = false;
	private hud: HTMLElement;
	private over: HTMLElement;
	private lastName = ( () => { try { return localStorage.getItem( KEY + ':name' ) || 'ACE'; } catch { return 'ACE'; } } )();

	constructor() {

		this.hud = document.createElement( 'div' );
		this.hud.id = 'arcade-hud';
		this.hud.className = 'arcade-hud hidden';
		this.hud.innerHTML = '<div class="ah-time"><span>TIME</span><b id="ah-time">0:30.0</b></div><div class="ah-score"><span>SCORE</span><b id="ah-score">0</b></div><div class="ah-combo" id="ah-combo"></div>';
		this.over = document.createElement( 'div' );
		this.over.id = 'arcade-over';
		this.over.className = 'arcade-over hidden';
		document.body.append( this.hud, this.over );

	}

	showHud( on: boolean ) { this.hud.classList.toggle( 'hidden', ! on ); }

	updateHud( s: MissionState ) {

		const t = document.getElementById( 'ah-time' )!;
		t.textContent = fmtTime( s.timeLeft );
		t.parentElement!.classList.toggle( 'low', s.timeLeft < 8 );
		document.getElementById( 'ah-score' )!.textContent = s.score.toLocaleString();
		const c = document.getElementById( 'ah-combo' )!;
		c.textContent = s.combo > 1 ? `COMBO ×${s.combo}` : '';
		c.classList.toggle( 'on', s.combo > 1 );

	}

	/** End of a run: show the card; if it's a top-10 score, ask for initials first. */
	finish( s: MissionState ) {

		this.showHud( false );
		const list = loadScores();
		const rank = list.filter( ( e ) => e.score >= s.score ).length; // 0-based place
		const qualifies = s.score > 0 && rank < 10;
		const best = list[ 0 ]?.score ?? 0;
		this.open = true;
		const name = this.lastName.padEnd( 3, 'A' ).slice( 0, 3 ).split( '' );
		this.over.innerHTML = `
			<div class="ao-card">
				<span class="eyebrow">Arcade · run over</span>
				<div class="ao-score">${s.score.toLocaleString()}</div>
				<div class="ao-stats"><span><b>${s.stage}</b> rings</span><span><b>×${s.bestCombo}</b> best combo</span><span><b>${fmtTime( s.elapsed )}</b> flown</span></div>
				${s.score > best && best > 0 ? '<div class="ao-new">New high score!</div>' : ''}
				${qualifies ? `<div class="ao-entry"><span class="ao-place">#${rank + 1}</span>
					<div class="ao-initials" role="group" aria-label="Your initials">${name.map( ( ch, i ) => `<button class="ao-slot" data-slot="${i}" aria-label="Letter ${i + 1}">${esc( ch )}</button>` ).join( '' )}</div>
					<button class="btn primary" data-act="save">Save</button></div>
					<p class="ao-hint">Arrows or d-pad to change letters · Enter / A to save</p>` : ''}
				<ol class="ao-table" id="ao-table">${this.tableHtml( list )}</ol>
				<div class="ao-actions"><button class="btn primary" data-act="again">Play again</button><button class="btn" data-act="menu">Menu</button></div>
			</div>`;
		this.over.classList.remove( 'hidden' );
		const slots = [ ...this.over.querySelectorAll<HTMLButtonElement>( '.ao-slot' ) ];
		const bump = ( b: HTMLButtonElement, d: number ) => { const i = LETTERS.indexOf( b.textContent || 'A' ); b.textContent = LETTERS[ ( i + d + LETTERS.length ) % LETTERS.length ]; };
		let saved = ! qualifies;
		const save = () => {

			if ( saved ) return;
			saved = true;
			const nm = slots.map( ( b ) => b.textContent ).join( '' );
			this.lastName = nm;
			try { localStorage.setItem( KEY + ':name', nm ); } catch { /* ignore */ }
			const entry: ArcadeScore = { name: nm, score: s.score, rings: s.stage, combo: s.bestCombo, date: Date.now() };
			const l = loadScores(); l.push( entry ); l.sort( ( a, b ) => b.score - a.score ); saveScores( l );
			this.over.querySelector( '.ao-entry' )?.remove(); this.over.querySelector( '.ao-hint' )?.remove();
			document.getElementById( 'ao-table' )!.innerHTML = this.tableHtml( loadScores(), entry );
			this.over.querySelector<HTMLButtonElement>( '[data-act=again]' )!.focus();

		};

		slots.forEach( ( b, i ) => {

			// mouse / touch: tap cycles the letter · keyboard / gamepad press: confirm and move on
			b.addEventListener( 'click', ( e ) => { if ( e.detail > 0 ) bump( b, 1 ); else ( slots[ i + 1 ] ?? this.over.querySelector<HTMLButtonElement>( '[data-act=save]' ) )!.focus(); } );
			b.addEventListener( 'keydown', ( e ) => {

				if ( e.key === 'ArrowUp' ) { bump( b, 1 ); e.preventDefault(); }
				else if ( e.key === 'ArrowDown' ) { bump( b, - 1 ); e.preventDefault(); }
				else if ( e.key === 'ArrowLeft' && i > 0 ) { slots[ i - 1 ].focus(); e.preventDefault(); }
				else if ( e.key === 'ArrowRight' && i < 2 ) { slots[ i + 1 ].focus(); e.preventDefault(); }
				else if ( e.key === 'Enter' ) { save(); e.preventDefault(); }
				else if ( /^[a-z0-9]$/i.test( e.key ) ) { b.textContent = e.key.toUpperCase(); ( slots[ i + 1 ] ?? this.over.querySelector<HTMLButtonElement>( '[data-act=save]' ) )!.focus(); e.preventDefault(); }

			} );

		} );
		this.over.onclick = ( e ) => {

			const act = ( e.target as HTMLElement ).closest<HTMLElement>( '[data-act]' )?.dataset.act;
			if ( act === 'save' ) save();
			else if ( act === 'again' ) { save(); this.close(); this.onAgain(); }
			else if ( act === 'menu' ) { save(); this.close(); this.onMenu(); }

		};
		( slots[ 0 ] ?? this.over.querySelector<HTMLButtonElement>( '[data-act=again]' ) )!.focus();

	}

	close() { this.open = false; this.over.classList.add( 'hidden' ); }

	private tableHtml( list: ArcadeScore[], mine?: ArcadeScore ) {

		if ( ! list.length ) return '<li class="ao-empty">No scores yet: be the first.</li>';
		return list.map( ( e, i ) => `<li class="${e === mine || ( mine && e.date === mine.date ) ? 'me' : ''}"><span class="ao-rank">${i + 1}</span><span class="ao-name">${esc( e.name )}</span><span class="ao-rings">${e.rings} rings</span><b>${e.score.toLocaleString()}</b></li>` ).join( '' );

	}

	/** The high-score table for the main menu. */
	static boardHtml() {

		const l = loadScores();
		return l.length ? `<ol class="ao-table">${l.slice( 0, 5 ).map( ( e, i ) => `<li><span class="ao-rank">${i + 1}</span><span class="ao-name">${esc( e.name )}</span><b>${e.score.toLocaleString()}</b></li>` ).join( '' )}</ol>` : '';

	}

}
