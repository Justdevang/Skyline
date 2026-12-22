/**
 * Life director: runs the day-to-day loop and its UI.
 *   wake (new-day card + radio) → phone: jobs + messages → fly jobs / story missions →
 *   evening at home → sleep (rent) → next day.
 * Screens: life bar (HUD), phone (Tab), home interior (H at home), dialogue scenes, new-day card.
 */
import { isTouch } from '../core/input';
import type { MissionDef, MissionState } from '../game/missions';
import { reward } from '../game/progress';
import { life, saveLife, HOMES, CAREERS, RANK_REP, rankOf, rankProgress, addRep, message, unread, sleep, spend, credits, type Career, type HomeId } from './life';
import { CAST } from './cast';
import { STORY, RADIO, type Beat, type Line } from './story';
import { jobsForDay, type Job } from './jobs';
import { portraitHtml, sceneHtml, logoHtml } from './art';

export interface LifeHooks {
	startJob: ( def: MissionDef ) => void;
	setHour: ( h: number ) => void;
	getHour: () => number;
	atHome: () => boolean;
	pause: ( on: boolean ) => void;
	toast: ( title: string, text: string, kind?: string ) => void;
	sound: ( kind: 'chime' | 'success' | 'fail' | 'unlock' ) => void;
	openGarage: () => void;
	onPilotChange: () => void;
}

const CAREER_LOGO: Record<Career, string> = { courier: 'kestrel', taxi: 'cabs', racer: 'league', patrol: 'patrol' };
const STORY_LOGO: Record<string, string> = { nova: 'kestrel', kai: 'league', lena: 'aurora', hale: 'aurex' };
const esc = ( s: string ) => s.replace( /[&<>"]/g, ( c ) => ( { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ c ]! ) );
const DAYS = [ 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday' ];
const fmtHour = ( h: number ) => { const hh = Math.floor( h ) % 24, mm = Math.floor( ( h % 1 ) * 60 ); return `${String( hh ).padStart( 2, '0' )}:${String( mm ).padStart( 2, '0' )}`; };
const cr = ( n: number ) => `${Math.round( n ).toLocaleString()} cr`;

export class LifeDirector {

	/** true while any life screen (phone / home / dialogue / new day) is open */
	open = false;
	/** player asked for directions home */
	homeTarget = false;
	private el: Record<string, HTMLElement> = {};
	private tab: 'jobs' | 'messages' | 'career' | 'home' = 'jobs';
	private dialogQueue: Line[] = [];
	private dialogDone: ( () => void ) | null = null;
	private typing = 0;
	private lateWarnedDay = 0;
	private activeBeat: Beat | null = null;
	private hourSaveT = 0;

	constructor( private hooks: LifeHooks ) {

		const root = document.createElement( 'div' );
		root.id = 'life';
		root.innerHTML = `
			<div id="life-bar" class="life-bar hidden"></div>
			<div id="phone" class="phone hidden" role="dialog" aria-label="Phone">
				<div class="phone-top"><span id="phone-clock"></span><span class="phone-title">Halcyon</span><button class="x" data-act="close" aria-label="Close phone">Tab</button></div>
				<nav class="phone-tabs">
					<button data-tab="jobs">Jobs</button><button data-tab="messages">Messages<i id="phone-badge"></i></button>
					<button data-tab="career">Career</button><button data-tab="home">Home</button>
				</nav>
				<div id="phone-body" class="phone-body"></div>
			</div>
			<div id="home" class="home hidden">
				<div id="home-art" class="home-art"></div>
				<div class="home-head"><span id="home-area" class="eyebrow"></span><h2 id="home-name"></h2><span id="home-meta"></span></div>
				<div class="home-dock">
					<button data-act="sleep"><b>Sleep</b><span>End the day · pay rent</span></button>
					<button data-act="phone-jobs"><b>Job board</b><span>Today's work</span></button>
					<button data-act="phone-messages"><b>Messages</b><span id="home-unread">No new messages</span></button>
					<button data-act="garage"><b>Garage</b><span>Cars and paint</span></button>
					<button data-act="phone-home"><b>Move house</b><span>Upgrade your home</span></button>
					<button data-act="leave" class="primary"><b>Go out</b><span>Back to the roof</span></button>
				</div>
			</div>
			<div id="dialog" class="dialog hidden">
				<div id="dialog-scene" class="dialog-scene"></div>
				<div id="dialog-portrait" class="dialog-portrait"></div>
				<div class="dialog-box">
					<div class="dialog-name"><b id="dialog-who"></b><span id="dialog-role"></span></div>
					<p id="dialog-text"></p>
					<div id="dialog-choices" class="dialog-choices"></div>
					<div class="dialog-hint">${isTouch ? 'Tap to continue' : '<kbd>Space</kbd> Continue'}</div>
				</div>
			</div>
			<div id="newday" class="newday hidden"><div class="newday-card"><span class="eyebrow" id="nd-eyebrow"></span><h2 id="nd-title"></h2><div id="nd-lines" class="nd-lines"></div><p id="nd-radio" class="nd-radio"></p><button class="btn primary" data-act="startday">Start the day</button></div></div>`;
		document.body.appendChild( root );
		for ( const id of [ 'life-bar', 'phone', 'phone-body', 'phone-clock', 'phone-badge', 'home', 'home-art', 'home-area', 'home-name', 'home-meta', 'home-unread', 'dialog', 'dialog-scene', 'dialog-portrait', 'dialog-who', 'dialog-role', 'dialog-text', 'dialog-choices', 'newday', 'nd-eyebrow', 'nd-title', 'nd-lines', 'nd-radio' ] ) this.el[ id ] = document.getElementById( id )!;

		root.addEventListener( 'click', ( e ) => this.onClick( e ) );
		this.el.dialog.addEventListener( 'click', ( e ) => { if ( ! ( e.target as HTMLElement ).closest( 'button' ) ) this.advance(); } );

	}

	// ------------------------------------------------------------------ public

	/** Called once the player is in the city. Starts day 1 the first time. */
	begin() {

		this.el[ 'life-bar' ].classList.remove( 'hidden' );
		if ( ! life.started ) {

			life.started = true;
			life.hour = 20; // first evening in Halcyon: the city is at its best after dark
			saveLife( true );
			this.hooks.setHour( life.hour );
			this.radio();

		} else this.hooks.setHour( life.hour );
		this.checkBeats();

	}

	/** Every frame (while playing). */
	update( dt: number, playing: boolean ) {

		const h = this.hooks.getHour();
		this.el[ 'life-bar' ].innerHTML = `<span>Day ${life.day}</span><span>${fmtHour( h )}</span><b>${cr( credits() )}</b>${life.rentOwed ? `<em>Owe ${cr( life.rentOwed )}</em>` : `<span class="lb-rent">Rent ${HOMES[ life.home ].rent}/night</span>`}${unread() ? `<i class="dot-badge">${unread()}</i>` : ''}`;
		this.hourSaveT += dt;
		if ( this.hourSaveT > 5 ) { this.hourSaveT = 0; life.hour = h; saveLife(); }
		if ( playing && ( h >= 23.25 || h < 4 ) && this.lateWarnedDay !== life.day ) {

			this.lateWarnedDay = life.day;
			this.hooks.toast( 'It\'s getting late', isTouch ? 'Fly home, then open Home on your phone to sleep. Rent is paid overnight.' : 'Fly home and press H to sleep. Rent is paid overnight.' );

		}

	}

	togglePhone( tab?: LifeDirector[ 'tab' ] ) {

		if ( ! this.el.phone.classList.contains( 'hidden' ) && ! tab ) return this.closeAll();
		this.closeScreens();
		if ( tab ) this.tab = tab;
		this.el.phone.classList.remove( 'hidden' );
		this.setOpen( true );
		this.renderPhone();

	}

	openHome() {

		if ( ! this.hooks.atHome() ) {

			this.homeTarget = true;
			this.hooks.toast( 'Head home', 'Your home rooftop is marked on the map and compass.' );
			return;

		}

		this.homeTarget = false;
		this.closeScreens();
		const h = this.hooks.getHour();
		const night = h >= 19 || h < 6;
		this.el[ 'home-art' ].innerHTML = sceneHtml( `home_${life.home}_${night ? 'night' : 'day'}` );
		const home = HOMES[ life.home ];
		this.el[ 'home-area' ].textContent = home.area;
		this.el[ 'home-name' ].textContent = home.name;
		this.el[ 'home-meta' ].textContent = `${fmtHour( h )} · ${cr( credits() )} · rent ${cr( home.rent )} a night${life.rentOwed ? ` · you owe ${cr( life.rentOwed )}` : ''}`;
		this.el[ 'home-unread' ].textContent = unread() ? `${unread()} new` : 'No new messages';
		this.el.home.classList.remove( 'hidden' );
		this.setOpen( true );

	}

	closeAll() { this.closeScreens(); this.setOpen( false ); }

	/** Mission finished: pay, reputation, story progress. Returns result-card lines (jobs) or null (story: plays an outro instead). */
	complete( s: MissionState, stars: number ): { lines: string[]; credits: number; xp: number } | null {

		const d = s.def;
		const career = d.career as Career | undefined;
		let creditsPaid = d.credits * ( d.fragile && s.damaged ? 0.5 : 1 ) * ( 1 + ( stars - 1 ) * 0.15 );
		if ( career === 'taxi' ) creditsPaid *= 1 + stars * 0.08; // tips
		creditsPaid = Math.round( creditsPaid );
		const xp = Math.round( d.xp * ( 1 + ( stars - 1 ) * 0.2 ) );
		const lines: string[] = [];
		let rankedUp = false;
		if ( career ) {

			const gain = Math.round( ( d.story ? 120 : 45 + rankOf( career ) * 10 ) * ( 0.7 + stars * 0.15 ) );
			rankedUp = addRep( career, gain );
			lines.push( `${CAREERS[ career ].name} rep: +${gain}` );

		}

		reward( xp, creditsPaid );
		life.earnedToday += creditsPaid;
		if ( d.job && ! life.jobsDone.includes( d.job ) ) life.jobsDone.push( d.job );
		life.jobsTotal ++;
		saveLife( true );
		this.hooks.onPilotChange();
		if ( rankedUp && career ) this.hooks.toast( 'Promotion!', `${CAREERS[ career ].company}: you are now ${CAREERS[ career ].ranks[ rankOf( career ) ]}. Jobs pay more.`, 'ach' );

		if ( d.story ) {

			const beat = STORY.find( ( b ) => b.id === d.story );
			if ( beat ) setTimeout( () => this.playLines( beat.outro ?? [], beat.scene, () => this.finishBeat( beat, creditsPaid ) ), 700 );
			return null;

		}

		return { lines, credits: creditsPaid, xp };

	}

	failed( s: MissionState ) {

		if ( s.def.story ) {

			const beat = STORY.find( ( b ) => b.id === s.def.story );
			if ( beat ) { life.story[ beat.id ] = 'later'; saveLife(); }

		}

	}

	// ------------------------------------------------------------------ story

	private unlocked( b: Beat ) {

		return life.day >= b.day && ( ! b.after || life.story[ b.after ] === 'done' ) && life.story[ b.id ] !== 'done'
			&& STORY.slice( 0, STORY.indexOf( b ) ).filter( ( p ) => ! p.after && p.day < b.day ).every( ( p ) => life.story[ p.id ] === 'done' );

	}

	/** Post messages for newly unlocked beats; auto-play the first if it wants to. */
	checkBeats() {

		for ( const b of STORY ) {

			if ( ! this.unlocked( b ) ) continue;
			if ( message( b.id, b.from, b.preview ) ) {

				this.hooks.toast( `Message from ${CAST[ b.from ].name}`, isTouch ? b.preview : `${b.preview}  (Tab)` );
				this.hooks.sound( 'chime' );
				if ( b.auto && ! this.open ) setTimeout( () => this.playBeat( b ), 1200 );

			}

		}

	}

	playBeat( b: Beat ) {

		const m = life.inbox.find( ( x ) => x.id === b.id );
		if ( m ) m.read = true;
		this.activeBeat = b;
		this.playLines( b.lines, b.scene, () => this.showChoices( b ) );

	}

	private choicesAt = 0;
	private showChoices( b: Beat ) {

		const choices = b.choices ?? [ { label: b.job ? 'Accept' : 'Continue', accept: !! b.job } ];
		const box = this.el[ 'dialog-choices' ];
		box.innerHTML = choices.map( ( c, i ) => `<button class="btn ${i === 0 ? 'primary' : ''}" data-choice="${i}">${esc( c.label )}</button>` ).join( '' );
		// keyboard: the first choice takes focus after a beat, so mashing Space through the lines can't accept a job
		const shown = this.choicesAt = performance.now();
		setTimeout( () => { if ( this.choicesAt === shown ) box.querySelector<HTMLButtonElement>( '[data-choice]' )?.focus(); }, 350 );
		box.onkeydown = ( e ) => { if ( e.repeat && ( e.code === 'Enter' || e.code === 'NumpadEnter' ) ) e.preventDefault(); }; // a held Enter is not an answer
		box.onclick = ( e ) => {

			const i = Number( ( e.target as HTMLElement ).closest<HTMLButtonElement>( '[data-choice]' )?.dataset.choice );
			if ( Number.isNaN( i ) ) return;
			const c = choices[ i ];
			box.innerHTML = '';
			if ( c.flag ) life.flags[ c.flag ] = true;
			const after = () => {

				if ( c.later ) { life.story[ b.id ] = 'later'; saveLife(); this.closeAll(); return; }
				if ( c.accept && b.job ) { this.closeAll(); this.startStoryJob( b ); return; }
				this.finishBeat( b, 0 );

			};
			if ( c.reply?.length ) this.playLines( c.reply, b.scene, after ); else after();

		};

	}

	private startStoryJob( b: Beat ) {

		const j = b.job!;
		const def: MissionDef = { ...j, id: `story-${b.id}`, chapter: 0, story: b.id, credits: j.pay, xp: j.xp } as MissionDef;
		if ( b.tod ) this.hooks.setHour( b.tod === 'sunset' ? 18.2 : b.tod === 'night' ? 21.5 : 14 );
		this.hooks.startJob( def );

	}

	private finishBeat( b: Beat, paid: number ) {

		life.story[ b.id ] = 'done';
		if ( b.reward?.credits ) reward( 0, b.reward.credits );
		if ( b.reward?.flag ) life.flags[ b.reward.flag ] = true;
		saveLife( true );
		this.hooks.onPilotChange();
		this.closeAll();
		if ( b.job ) this.hooks.toast( 'Story complete', `${b.job.title}${paid ? ` · +${cr( paid )}` : ''}${b.reward?.credits ? ` · bonus ${cr( b.reward.credits )}` : ''}`, 'ach' );
		this.hooks.sound( 'success' );
		this.activeBeat = null;
		setTimeout( () => this.checkBeats(), 1500 );

	}

	// ------------------------------------------------------------------ dialogue

	playLines( lines: Line[], scene: string, done: () => void ) {

		this.closeScreens();
		this.setOpen( true );
		this.el[ 'dialog-scene' ].innerHTML = sceneHtml( `scene_${scene}` );
		this.el[ 'dialog-choices' ].innerHTML = '';
		this.el.dialog.classList.remove( 'hidden' );
		this.dialogQueue = [ ...lines ];
		this.dialogDone = done;
		this.advance();

	}

	/** Next line (or finish typing the current one). */
	advance() {

		if ( this.el.dialog.classList.contains( 'hidden' ) || this.el[ 'dialog-choices' ].children.length ) return;
		const t = this.el[ 'dialog-text' ];
		if ( this.typing ) { clearInterval( this.typing ); this.typing = 0; t.textContent = t.dataset.full ?? ''; return; }
		const line = this.dialogQueue.shift();
		if ( ! line ) { const d = this.dialogDone; this.dialogDone = null; d?.(); return; }
		const c = CAST[ line.who ] ?? CAST.you;
		this.el[ 'dialog-portrait' ].innerHTML = portraitHtml( line.who, line.mood );
		this.el[ 'dialog-portrait' ].style.setProperty( '--accent', c.color );
		this.el[ 'dialog-who' ].textContent = c.name;
		this.el[ 'dialog-who' ].style.color = c.color;
		this.el[ 'dialog-role' ].textContent = c.role;
		t.dataset.full = line.text;
		t.textContent = '';
		let i = 0;
		this.typing = window.setInterval( () => {

			i += 2;
			t.textContent = line.text.slice( 0, i );
			if ( i >= line.text.length ) { clearInterval( this.typing ); this.typing = 0; }

		}, 16 );

	}

	// ------------------------------------------------------------------ sleep / new day

	private doSleep() {

		const s = sleep();
		this.closeScreens();
		this.el.newday.classList.remove( 'hidden' );
		this.setOpen( true );
		this.el[ 'nd-eyebrow' ].textContent = `Day ${life.day} · ${DAYS[ ( life.day - 1 ) % 7 ]}`;
		this.el[ 'nd-title' ].textContent = 'Good morning, Halcyon';
		this.el[ 'nd-lines' ].innerHTML = [
			[ `Yesterday (day ${s.day})`, '' ], [ 'Jobs done', String( s.jobs ) ], [ 'Earned', cr( s.earned ) ], [ 'Rent paid', cr( s.rent ) ],
			...( s.owed ? [ [ 'Still owed', cr( s.owed ) ] ] : [] ), [ 'Wallet', cr( credits() ) ]
		].map( ( [ a, b ] ) => b === '' ? `<div class="nd-h">${a}</div>` : `<div><span>${a}</span><b>${b}</b></div>` ).join( '' );
		this.el[ 'nd-radio' ].innerHTML = `<b>Halcyon FM · ADA</b> ${esc( RADIO[ ( life.day - 1 ) % RADIO.length ] )}`;
		this.hooks.setHour( 7.5 );

	}

	private radio() {

		message( `radio-${life.day}`, 'ada', RADIO[ ( life.day - 1 ) % RADIO.length ] );

	}

	// ------------------------------------------------------------------ phone

	private renderPhone() {

		document.querySelectorAll<HTMLButtonElement>( '.phone-tabs [data-tab]' ).forEach( ( b ) => b.classList.toggle( 'on', b.dataset.tab === this.tab ) );
		this.el[ 'phone-clock' ].textContent = `Day ${life.day} · ${fmtHour( this.hooks.getHour() )}`;
		const n = unread();
		this.el[ 'phone-badge' ].textContent = n ? String( n ) : '';
		const body = this.el[ 'phone-body' ];
		if ( this.tab === 'jobs' ) body.innerHTML = this.jobsHtml();
		else if ( this.tab === 'messages' ) body.innerHTML = this.messagesHtml();
		else if ( this.tab === 'career' ) body.innerHTML = this.careerHtml();
		else body.innerHTML = this.homeHtml();

	}

	private jobsHtml() {

		const story = STORY.filter( ( b ) => b.job && this.unlocked( b ) && life.inbox.some( ( m ) => m.id === b.id ) );
		const storyHtml = story.map( ( b ) => `<button class="job story" data-beat="${b.id}">
			<span class="job-top">${logoHtml( STORY_LOGO[ b.from ] ?? '' )}<span class="tag gold">Story</span><span>${esc( CAST[ b.from ].name )}</span></span>
			<b>${esc( b.job!.title )}</b><span class="job-brief">${esc( b.preview )}</span>
			<span class="job-foot"><span>${b.job!.pay ? cr( b.job!.pay ) : 'A favour'}</span><span class="go">Open</span></span></button>` ).join( '' );
		const jobs = jobsForDay();
		const jobsHtml = jobs.map( ( j: Job ) => {

			const done = life.jobsDone.includes( j.def.id );
			const c = CAREERS[ j.career ];
			return `<button class="job" data-job="${j.def.id}" ${done ? 'disabled' : ''} style="--c:${c.color}">
				<span class="job-top">${logoHtml( CAREER_LOGO[ j.career ] )}<span class="tag">${c.name}</span><span>${esc( c.company )}</span>${j.tag ? `<span class="tag soft">${esc( j.tag )}</span>` : ''}</span>
				<b>${esc( j.def.title )}</b><span class="job-brief">${esc( j.def.brief )}</span>
				<span class="job-foot"><span>${cr( j.pay )} · +${j.repGain} rep</span><span class="go">${done ? 'Done' : 'Accept'}</span></span></button>`;

		} ).join( '' );
		return `${story.length ? `<div class="ph-h">Story</div>${storyHtml}` : ''}<div class="ph-h">Today's jobs <span>${life.jobsDone.length} done</span></div>${jobsHtml}
			<p class="ph-note">New jobs every morning. Higher ranks pay more.</p>`;

	}

	private messagesHtml() {

		if ( ! life.inbox.length ) return '<p class="ph-note">No messages yet.</p>';
		return life.inbox.map( ( m ) => {

			const c = CAST[ m.from ] ?? CAST.you;
			const beat = STORY.find( ( b ) => b.id === m.id );
			const playable = beat && life.story[ beat.id ] !== 'done';
			return `<button class="msg ${m.read ? '' : 'unread'}" ${playable ? `data-beat="${beat!.id}"` : `data-read="${m.id}"`}>
				<span class="msg-av" style="--c:${c.color}">${portraitHtml( m.from )}</span>
				<span class="msg-body"><span class="msg-top"><b>${esc( c.name )}</b><span>Day ${m.day}</span></span><span class="msg-text">${esc( m.text )}</span>${playable ? '<span class="go">Open</span>' : ''}</span>
			</button>`;

		} ).join( '' );

	}

	private careerHtml() {

		return ( Object.keys( CAREERS ) as Career[] ).map( ( k ) => {

			const c = CAREERS[ k ], r = rankOf( k );
			const next = r < RANK_REP.length - 1 ? `${life.rep[ k ]} / ${RANK_REP[ r + 1 ]} rep` : 'Max rank';
			return `<div class="career" style="--c:${c.color}"><div class="career-top"><b>${c.name}</b><span>${esc( c.company )}</span></div>
				<div class="career-rank">${esc( c.ranks[ r ] )}</div><div class="career-bar"><i style="width:${Math.round( rankProgress( k ) * 100 )}%"></i></div><span class="career-next">${next}</span></div>`;

		} ).join( '' ) + `<p class="ph-note">${life.jobsTotal} jobs completed in total.</p>`;

	}

	private homeHtml() {

		const cur = HOMES[ life.home ];
		const list = ( Object.keys( HOMES ) as HomeId[] ).map( ( id ) => {

			const h = HOMES[ id ];
			const owned = life.owned.includes( id ), here = life.home === id, locked = life.day < h.minDay;
			const action = here ? '<span class="go">You live here</span>' : owned ? `<button class="btn" data-move="${id}">Move back</button>`
				: locked ? `<span class="go">Available day ${h.minDay}</span>` : `<button class="btn primary" data-buy="${id}" ${credits() < h.cost ? 'disabled' : ''}>Move in · ${cr( h.cost )}</button>`;
			return `<div class="homecard ${here ? 'here' : ''}"><div class="homecard-art">${sceneHtml( `home_${id}_day` )}</div><div class="homecard-body"><span class="eyebrow">${esc( h.area )}</span><b>${esc( h.name )}</b>
				<span>${esc( h.blurb )}</span><span class="homecard-foot"><span>Rent ${cr( h.rent )}/night</span>${action}</span></div></div>`;

		} ).join( '' );
		return `<div class="ph-h">Home <span>${esc( cur.name )}</span></div>
			<button class="btn wide" data-act="${this.hooks.atHome() ? 'go-home' : 'mark-home'}">${this.hooks.atHome() ? 'Go inside' : 'Mark home on the map'}</button>
			${life.rentOwed ? `<p class="ph-note warn">You owe ${cr( life.rentOwed )} in rent. It comes out of tomorrow's wallet.</p>` : ''}${list}`;

	}

	// ------------------------------------------------------------------ events

	private onClick( e: Event ) {

		const t = e.target as HTMLElement;
		const b = t.closest<HTMLElement>( '[data-act],[data-tab],[data-job],[data-beat],[data-read],[data-buy],[data-move]' );
		if ( ! b ) return;
		const d = b.dataset;
		if ( d.tab ) { this.tab = d.tab as any; this.renderPhone(); return; }
		if ( d.job ) {

			const j = jobsForDay().find( ( x ) => x.def.id === d.job );
			if ( j ) { this.closeAll(); this.hooks.startJob( j.def ); }
			return;

		}

		if ( d.beat ) { const beat = STORY.find( ( x ) => x.id === d.beat ); if ( beat ) this.playBeat( beat ); return; }
		if ( d.read ) { const m = life.inbox.find( ( x ) => x.id === d.read ); if ( m ) { m.read = true; saveLife(); this.renderPhone(); } return; }
		if ( d.buy ) {

			const h = HOMES[ d.buy as HomeId ];
			if ( spend( h.cost ) ) {

				life.owned.push( d.buy as HomeId ); life.home = d.buy as HomeId; saveLife( true );
				this.hooks.toast( 'New home!', `Welcome to ${h.name}, ${h.area}.`, 'ach' ); this.hooks.sound( 'unlock' ); this.hooks.onPilotChange();
				this.renderPhone();

			}

			return;

		}

		if ( d.move ) { life.home = d.move as HomeId; saveLife( true ); this.renderPhone(); return; }
		switch ( d.act ) {

			case 'close': this.closeAll(); break;
			case 'sleep': this.doSleep(); break;
			case 'startday': this.closeAll(); this.radio(); this.checkBeats(); break;
			case 'phone-jobs': this.togglePhone( 'jobs' ); break;
			case 'phone-messages': this.togglePhone( 'messages' ); break;
			case 'phone-home': this.togglePhone( 'home' ); break;
			case 'garage': this.closeAll(); this.hooks.openGarage(); break;
			case 'leave': this.closeAll(); break;
			case 'go-home': this.openHome(); break;
			case 'mark-home': this.homeTarget = true; this.closeAll(); this.hooks.toast( 'Home marked', 'Follow the compass and minimap marker.' ); break;

		}

	}

	private closeScreens() {

		for ( const k of [ 'phone', 'home', 'dialog', 'newday' ] ) this.el[ k ].classList.add( 'hidden' );
		if ( this.typing ) { clearInterval( this.typing ); this.typing = 0; }

	}

	private setOpen( on: boolean ) {

		if ( this.open === on ) return;
		this.open = on;
		this.hooks.pause( on );

	}

	/** Keyboard while a life screen is open: Space/Enter advances dialogue, Esc/Tab closes the phone. */
	key( code: string ) {

		if ( ! this.open ) return false;
		if ( ! this.el.dialog.classList.contains( 'hidden' ) ) {

			const on = ( document.activeElement as HTMLElement | null )?.closest<HTMLButtonElement>( '[data-choice]' );
			if ( this.el[ 'dialog-choices' ].children.length ) { if ( code === 'Space' ) on?.click(); return true; } // Enter clicks the focused button by itself
			if ( code === 'Space' || code === 'Enter' ) { this.advance(); return true; }
			return true;

		}

		if ( code === 'Escape' || code === 'Tab' || ( code === 'KeyH' && ! this.el.home.classList.contains( 'hidden' ) ) ) { this.closeAll(); return true; }
		return true;

	}

}
