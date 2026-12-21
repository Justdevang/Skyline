/**
 * The people of Halcyon. Portraits come from the art pack (portrait_<id>_<mood>.webp);
 * until those exist, a generated placeholder bust in the character's colour is shown.
 */
export type Mood = 'neutral' | 'happy' | 'worried';
export interface Character { id: string; name: string; role: string; color: string; bio: string }

export const CAST: Record<string, Character> = {
	you: { id: 'you', name: 'You', role: 'Pilot', color: '#f4f6f8', bio: 'New in Halcyon with a borrowed SkyCar and a one-way ticket.' },
	nova: { id: 'nova', name: 'Nova Reyes', role: 'Dispatcher, Kestrel Courier', color: '#3fe0ff', bio: 'Runs the last independent courier in the city from a cramped office above a noodle bar. Fast-talking, fiercely loyal.' },
	tomas: { id: 'tomas', name: 'Tomas Gray', role: 'Retired sky pilot, your neighbour', color: '#f2d18b', bio: 'Flew the first sky lanes forty years ago. Now he fixes radios, feeds the rooftop pigeons and gives unasked-for advice.' },
	kai: { id: 'kai', name: 'Kai Vance', role: 'Night League racer', color: '#ff4d4f', bio: 'Undefeated in the canyon races for two seasons. Cocky, brilliant, and more alone than he lets on.' },
	lena: { id: 'lena', name: 'Dr. Lena Sato', role: 'Trauma surgeon, Aurora Medical', color: '#7cf2c9', bio: 'Calm in every emergency. Has started to notice the gravity grid failing more often than anyone admits.' },
	ada: { id: 'ada', name: 'ADA', role: 'Halcyon FM, the city\'s AI radio host', color: '#c58bff', bio: 'Reads the news, the weather and the mood of eleven million people. Has opinions.' },
	hale: { id: 'hale', name: 'Victor Hale', role: 'CEO, Aurex Logistics', color: '#c3c9d0', bio: 'Owns most of the sky lanes and wants the rest.' }
};
