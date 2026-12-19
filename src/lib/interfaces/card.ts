import type { CardSuit } from '$lib/constants';

export interface Card {
    suit: CardSuit;
    value: number;
    id?: number; // unique per game, used to track cards while they animate
}
