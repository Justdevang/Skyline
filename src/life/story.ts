/**
 * Main story: "Kestrel" — eight days in Halcyon.
 *
 * You arrive with a borrowed SkyCar and take a job at Kestrel Courier, the last independent
 * courier in a city that Aurex Logistics is quietly buying up. Along the way: a retired pilot
 * next door, a rival racer, a surgeon who has noticed the gravity grid failing, and a CEO who
 * wants everything. The finale is the Halcyon Grand Prix.
 *
 * Each beat unlocks on a day (and after an earlier beat), arrives as a phone message, and plays
 * as a dialogue scene. A beat can offer a choice and/or a story job; the outro plays on success.
 */
import { isTouch } from '../core/input';
import type { MissionDef } from '../game/missions';
import type { Mood } from './cast';

export interface Line { who: string; text: string; mood?: Mood }
export interface Choice { label: string; reply?: Line[]; accept?: boolean; later?: boolean; flag?: string }
export interface Beat {
	id: string;
	day: number;
	after?: string;
	from: string; // who the phone message is from
	preview: string; // inbox line
	scene: string; // background art key (scene_<key>)
	lines: Line[];
	choices?: Choice[];
	job?: Omit<MissionDef, 'id' | 'chapter' | 'xp' | 'credits'> & { pay: number; xp: number };
	tod?: 'day' | 'sunset' | 'night'; // story staging when the job starts
	outro?: Line[];
	reward?: { credits?: number; flag?: string };
	auto?: boolean; // plays immediately when unlocked (no need to open the phone)
}

export const STORY: Beat[] = [
	{
		id: 'd1_welcome', day: 1, from: 'nova', auto: true, scene: 'office',
		preview: 'Welcome to Kestrel. Your first job is waiting.',
		lines: [
			{ who: 'nova', text: 'Morning, rookie. Nova Reyes, Kestrel Courier dispatch. You made it to Halcyon in one piece. Good start.', mood: 'happy' },
			{ who: 'nova', text: 'Quick tour: that rooftop is home, the pod below it is yours, and rent comes out every night when you sleep. Fly, get paid, don\'t crash. Easy.' },
			{ who: 'nova', text: 'Kestrel is small. Three pilots, one office above a noodle bar, and Aurex Logistics trying to swallow us whole. So every on-time drop matters.', mood: 'worried' },
			{ who: 'nova', text: 'First job: lunch order for the folks at Meridian One. Pick it up, drop it off, keep it warm.' }
		],
		choices: [ { label: 'Let\'s go', accept: true }, { label: 'Give me a minute', later: true, reply: [ { who: 'nova', text: `Sure. It's on your phone when you're ready.${isTouch ? '' : ' Press Tab.'}` } ] } ],
		job: { title: 'Lunch Run', brief: 'Pick up the lunch order and drop it at the office tower.', type: 'delivery', seed: 101, pickup: 0, drop: 1, coach: true, time: 170, gold: 65, silver: 100, pay: 160, xp: 220, label: 'Kestrel Courier · Story', career: 'courier' },
		outro: [
			{ who: 'nova', text: 'Delivered, warm, and nobody died. You might be good at this.', mood: 'happy' },
			{ who: 'nova', text: 'The job board on your phone has more work every day. Take what you like. Story stuff, I\'ll message you.' }
		]
	},
	{
		id: 'd1_tomas', day: 1, after: 'd1_welcome', from: 'tomas', scene: 'pod',
		preview: '*knock knock* Your neighbour wants to say hello.',
		lines: [
			{ who: 'tomas', text: 'You\'re the new one in 7B? Tomas. Next door. I\'d have brought cake, but the cake shop is a parking pad now.', mood: 'happy' },
			{ who: 'tomas', text: 'I flew these lanes when they were painted on the sky with searchlights. Forty years. Never lost a package, lost two marriages.' },
			{ who: 'tomas', text: 'Free advice: boost on the straights, brake before the turn, not in it. And look up at sunset. Most people in this city forget to.' }
		],
		choices: [ { label: 'Thanks, Tomas', reply: [ { who: 'tomas', text: 'Door\'s always open. Mostly because the lock is broken.' } ] } ],
		reward: { flag: 'metTomas' }
	},
	{
		id: 'd2_medical', day: 2, from: 'nova', scene: 'office',
		preview: 'We landed a contract with Aurora Medical. Don\'t scratch the cargo.',
		lines: [
			{ who: 'nova', text: 'Big news. Aurora Medical gave us a trial contract. If we\'re reliable, it\'s a year of work. If we\'re not, Aurex gets it.', mood: 'happy' },
			{ who: 'nova', text: 'Cargo is a cooled organ-transport case. Every bump damages it. Fly like you\'re carrying a sleeping baby made of glass.', mood: 'worried' }
		],
		choices: [ { label: 'On my way', accept: true }, { label: 'Later today', later: true } ],
		job: { title: 'Handle With Care', brief: 'Medical cargo for Aurora Medical. Any hit damages it.', type: 'delivery', seed: 102, pickup: 4, drop: 5, fragile: true, time: 170, gold: 70, silver: 105, pay: 340, xp: 320, label: 'Kestrel Courier · Story', career: 'courier' },
		outro: [
			{ who: 'lena', text: 'You\'re the Kestrel pilot? Lena Sato. That case had a kidney in it, and a twelve-year-old waiting for it downstairs.', mood: 'neutral' },
			{ who: 'lena', text: 'You flew that like it mattered. It did. Tell Nova she has her contract.', mood: 'happy' }
		],
		reward: { flag: 'auroraContract' }
	},
	{
		id: 'd3_kai', day: 3, from: 'kai', scene: 'garage',
		preview: 'Heard there\'s a new pilot who thinks they can fly. Prove it.',
		lines: [
			{ who: 'kai', text: 'So you\'re the courier everyone at the Night League is talking about. Kai Vance. You\'ve probably seen my face on a billboard.', mood: 'happy' },
			{ who: 'kai', text: 'Canyon run, tonight. Fourteen rings, below the rooftops, through the traffic. Beat my time and I\'ll stop calling you "the delivery kid".' }
		],
		choices: [
			{ label: 'You\'re on', accept: true },
			{ label: 'Not today', later: true, reply: [ { who: 'kai', text: 'Scared is fine. The offer stands. I\'ll be at the canyon.', mood: 'happy' } ] }
		],
		job: { title: 'Canyon Run', brief: 'Kai\'s challenge: fourteen rings low between the towers.', type: 'rings', seed: 31, rings: 14, altMin: - 150, altMax: - 70, time: 150, gold: 75, silver: 105, pay: 420, xp: 380, label: 'Night League · Story', career: 'racer' },
		tod: 'night',
		outro: [
			{ who: 'kai', text: '...Huh. Okay. Lucky lines through the crossings, but okay.', mood: 'worried' },
			{ who: 'kai', text: 'Night League has open time trials every day. Come lose to me properly some time.', mood: 'happy' }
		],
		reward: { flag: 'leagueOpen' }
	},
	{
		id: 'd4_lighthouse', day: 4, from: 'tomas', scene: 'pod',
		preview: 'Can you fly an old man somewhere at sunset?',
		lines: [
			{ who: 'tomas', text: 'Kid. I need a favour, and it\'s not a small one. My licence expired the year you were born.', mood: 'worried' },
			{ who: 'tomas', text: 'There\'s a tower downtown they call the Lighthouse. Before the lanes, before Aurex, a searchlight up there guided every pilot home. I flew my first route from that roof.' },
			{ who: 'tomas', text: 'They\'re tearing it down next week. I\'d like to see the sunset from up there one more time.' }
		],
		choices: [ { label: 'Get in, Tomas', accept: true }, { label: 'Let me finish work first', later: true, reply: [ { who: 'tomas', text: 'The sun sets every day. Even I can wait one more.', mood: 'happy' } ] } ],
		job: { title: 'The Lighthouse', brief: 'Fly Tomas to the old Lighthouse tower. Gently. He\'s not as young as the car.', type: 'delivery', seed: 104, pickup: 6, drop: 7, fragile: true, time: 200, gold: 90, silver: 130, pay: 0, xp: 420, label: 'A favour · Story', career: 'taxi' },
		tod: 'sunset',
		outro: [
			{ who: 'tomas', text: '...', mood: 'neutral' },
			{ who: 'tomas', text: 'Same view. Different city. The light used to sweep right across those towers, and you could see it from the sea.', mood: 'happy' },
			{ who: 'tomas', text: 'Thank you, kid. Here, take this. It\'s my old flight jacket patch. Every pilot should have something to touch before take-off.', mood: 'happy' }
		],
		reward: { flag: 'tomasPatch', credits: 300 }
	},
	{
		id: 'd5_flicker', day: 5, from: 'lena', scene: 'hospital',
		preview: 'URGENT. The gravity grid failed over Eastside.',
		lines: [
			{ who: 'lena', text: 'I need you. Now. The gravity grid flickered over Eastside for four seconds. Two cars fell. Both drivers are alive, for now.', mood: 'worried' },
			{ who: 'lena', text: 'We\'re out of their blood type. There\'s a cold pack at a donor clinic across town. You have three minutes and the pack cannot be shaken.', mood: 'worried' },
			{ who: 'lena', text: 'And... this is the third flicker this month. Nobody at City Hall is returning my calls.', mood: 'worried' }
		],
		choices: [ { label: 'Flying now', accept: true } ],
		job: { title: 'Cold Chain', brief: 'Rush the blood units to Aurora Medical. Fragile and urgent.', type: 'delivery', seed: 105, pickup: 8, drop: 5, fragile: true, time: 180, gold: 70, silver: 100, pay: 520, xp: 480, label: 'Aurora Medical · Story', career: 'courier' },
		outro: [
			{ who: 'lena', text: 'Both patients stable. You saved two people today. That\'s not a figure of speech.', mood: 'happy' },
			{ who: 'lena', text: 'The grid logs show the flickers started the day Aurex took over grid maintenance. I don\'t like coincidences.', mood: 'worried' }
		],
		reward: { flag: 'gridClue' }
	},
	{
		id: 'd6_hale', day: 6, from: 'hale', scene: 'office',
		preview: 'An offer from Aurex Logistics.',
		lines: [
			{ who: 'hale', text: 'You\'re the pilot keeping Kestrel alive. Impressive. Victor Hale, Aurex. I\'ll be brief, I bill by the minute.', mood: 'neutral' },
			{ who: 'hale', text: 'I\'ve offered Ms Reyes a generous price for her company. She declined. People like her decline until they can\'t.' },
			{ who: 'hale', text: 'Come and fly for us instead. Triple pay. A penthouse. Think about it.', mood: 'happy' }
		],
		choices: [
			{ label: 'Not interested', flag: 'refusedHale', reply: [ { who: 'hale', text: 'Everyone has a price. I\'ll find yours.', mood: 'neutral' }, { who: 'nova', text: 'He called you too? Forget him. Worse news: someone just broke into our servers. An Aurex drone is flying off with our whole client list. GET IT.', mood: 'worried' } ], accept: true }
		],
		job: { title: 'Data Heist', brief: 'An Aurex drone is fleeing with Kestrel\'s client list. Keep it in scan range.', type: 'chase', seed: 106, altMin: - 60, altMax: 80, targetSpeed: 42, scanTime: 14, time: 150, gold: 60, silver: 95, pay: 600, xp: 520, label: 'Kestrel Courier · Story', career: 'patrol' },
		outro: [
			{ who: 'nova', text: 'Scan complete, the drone\'s ID is logged, and our lawyers just had the best day of their lives.', mood: 'happy' },
			{ who: 'nova', text: 'Aurex can\'t touch us for a while. Thank you. Seriously.', mood: 'happy' }
		],
		reward: { flag: 'heistStopped' }
	},
	{
		id: 'd7_storm', day: 7, from: 'kai', scene: 'canyon',
		preview: 'MAYDAY. Grid failing. Canyon. Please',
		lines: [
			{ who: 'kai', text: 'Hey, it\'s Kai... the grid just dropped over the canyon, my lift is at thirty percent and falling, I can\'t hold altitude...', mood: 'worried' },
			{ who: 'kai', text: 'Everyone else flew off. Please. If you can get close enough, your car can lock a tow beam on mine.', mood: 'worried' }
		],
		choices: [ { label: 'Hold on, Kai!', accept: true } ],
		job: { title: 'Tow Line', brief: 'Kai\'s car is falling through the canyon. Stay in range until the tow beam locks.', type: 'chase', seed: 107, altMin: - 140, altMax: 10, targetSpeed: 36, scanTime: 12, time: 150, gold: 55, silver: 90, pay: 500, xp: 560, label: 'Rescue · Story', career: 'patrol' },
		tod: 'night',
		outro: [
			{ who: 'kai', text: '...I\'m on a roof. I\'m on an actual roof. Okay. Okay.', mood: 'worried' },
			{ who: 'kai', text: 'You didn\'t have to do that. Nobody else even slowed down.', mood: 'neutral' },
			{ who: 'kai', text: 'The Grand Prix is tomorrow. I was going to win it for the sponsors. Now I want to win it against you. Properly.', mood: 'happy' }
		],
		reward: { flag: 'kaiSaved' }
	},
	{
		id: 'd8_grandprix', day: 8, from: 'nova', scene: 'stadium',
		preview: 'The Halcyon Grand Prix. Kestrel is sponsoring you.',
		lines: [
			{ who: 'nova', text: 'I spent the last of our budget on one thing: your entry to the Halcyon Grand Prix, with KESTREL painted on the side.', mood: 'happy' },
			{ who: 'nova', text: 'The whole city watches this race. If a tiny courier wins it, every business in Halcyon will want to fly with us. Aurex knows it.', mood: 'worried' },
			{ who: 'ada', text: 'Good evening, Halcyon. Twenty-four rings, low and high, all the way to the sun. Favourites tonight: Kai Vance, and a newcomer nobody had heard of a week ago.', mood: 'happy' }
		],
		choices: [ { label: 'Let\'s win this', accept: true } ],
		job: { title: 'Halcyon Grand Prix', brief: 'Twenty-four rings across the whole city. Everything rides on this one.', type: 'rings', seed: 52, rings: 24, altMin: - 120, altMax: 140, time: 190, gold: 110, silver: 145, pay: 3000, xp: 1200, label: 'Grand Prix · Finale', career: 'racer' },
		tod: 'sunset',
		outro: [
			{ who: 'ada', text: 'UNBELIEVABLE! The Kestrel car takes the Halcyon Grand Prix! Kai Vance is second and, I am told, smiling!', mood: 'happy' },
			{ who: 'nova', text: 'We have four hundred new client requests. FOUR HUNDRED. I\'m making you a partner. No arguments.', mood: 'happy' },
			{ who: 'lena', text: 'Congratulations. Also: I took the grid logs to a journalist. Aurex has some explaining to do.', mood: 'happy' },
			{ who: 'hale', text: 'Enjoy it. This city has a long memory, and so do I.', mood: 'neutral' },
			{ who: 'tomas', text: 'I watched from the roof. You looked up at the sunset on the last straight, didn\'t you? I could tell.', mood: 'happy' }
		],
		reward: { flag: 'partner' }
	},
	{
		id: 'd9_life', day: 9, after: 'd8_grandprix', from: 'nova', scene: 'office',
		preview: 'Partner. What now?',
		lines: [
			{ who: 'nova', text: 'Morning, partner. That word still feels weird. Good weird.', mood: 'happy' },
			{ who: 'nova', text: 'The city is yours to fly. Every career pays better now, and the Crown District has a penthouse with your name on it, if you can afford the rent.' },
			{ who: 'nova', text: 'Kai wants a rematch every week, Lena still needs a fast pilot, and Tomas says the pigeons miss you. Halcyon never runs out of work.' }
		],
		choices: [ { label: 'See you up there', reply: [] } ],
		reward: { flag: 'epilogue', credits: 500 }
	}
];

/** Morning broadcast from ADA, one per day (cycles after the list ends). */
export const RADIO = [
	'Good morning, Halcyon. Clear skies, light traffic in the upper lanes, heavy in the canyons. Same as always.',
	'Day two of the heat wave. Aurex reports record deliveries. Nobody asked, Aurex.',
	'Night League time trials open tonight in the canyon. Kai Vance is, as usual, very available for interviews.',
	'Fog in the Lowline this morning. Fly low at your own risk, and say hi to Tomas if you see him.',
	'Three gravity flickers reported over Eastside this month. City Hall says there is "no cause for concern". I have concerns.',
	'Aurex Logistics announced record profits and a new drone fleet. Kestrel Courier announced it has a cat now.',
	'Storm warning over the canyon district tonight. Keep your lift above forty percent, pilots.',
	'It\'s Grand Prix day! Twenty-four rings, one city, and absolutely no one is getting any work done.',
	'Morning, Halcyon. The grid investigation continues. In other news, the sunset tonight will be spectacular. It usually is.'
];
