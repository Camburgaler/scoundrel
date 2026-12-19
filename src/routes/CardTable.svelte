<script lang="ts">
    // Imports
    import { INITIAL_DECK_CONTENTS, VALUE_TO_DAMAGE, VALUE_TO_RANK } from '$lib/constants';
    import type { AssetRow } from '$lib/interfaces/assets';
    import type { Card } from '$lib/interfaces/card';
    import { fade, scale } from 'svelte/transition';
    import { onMount } from 'svelte';

    // Constants
    const MARGIN = 6;
    const MAX_HEALTH = 20;
    const TRANSPARENT = 'transparent';
    const BLACK_BACKGROUND = 'rgba(0, 0, 0, 0.2)';
    const WHITE_BACKGROUND = 'rgba(255, 255, 255, 0.2)';
    const RED_BACKGROUND = 'rgba(255, 0, 0, 0.2)';
    const GREEN_BACKGROUND = 'rgba(0, 255, 0, 0.2)';

    // Animation Constants (times in ms, distances in card widths)
    const FLIGHT_SETTLE = 50; // grace after a flight lands before cleanup
    const DECK_SLIDE_IN_DURATION = 350;
    const SHUFFLE_HALF_SPREAD = 150; // the deck splitting into two halves
    const SHUFFLE_CARD_INTERVAL = 65; // one riffled card every interval
    const SHUFFLE_CARD_DURATION = 90;
    const SHUFFLE_FADE_DURATION = 280;
    const SHUFFLE_REVEAL_DURATION = 300; // the last card back returning to the deck slot
    const SHUFFLE_REVEAL_OVERLAP = 120; // the deck fades in during the last card back's fade out
    const DEAL_STAGGER = 130;
    const DEAL_DURATION = 320;
    const MOVE_DURATION = 320;
    const FADE_DURATION = 280;
    const HALF_SPREAD = 0.7; // shuffle halves' distance from the table center
    const PEEL_TRAVEL = 0.28; // outward slide of each riffled card

    // Animation Types
    interface Rect {
        left: number;
        top: number;
        width: number;
        height: number;
    }

    interface Flight {
        id: number;
        firstUrl?: string; // the image shown when the flight starts
        secondUrl?: string; // if set, the flight flips to this image halfway through
        from: Rect;
        to: Rect;
        duration: number;
        delay: number;
        fadeOut?: boolean; // shrink and fade away instead of landing
        persist?: boolean; // stay after landing; removed manually
        onArrive?: () => void;
    }

    // Props
    let {
        deckAssets,
        cardBackAsset,
        dieAssets,
    }: { deckAssets: AssetRow[]; cardBackAsset: AssetRow | undefined; dieAssets: AssetRow[] } =
        $props();

    // Reactive Value
    let cardTable: HTMLDivElement;
    let cardSize = $state({ width: 100, height: 145 });
    let deck: Card[] = $state([...INITIAL_DECK_CONTENTS]);
    let room: Card[] = $state([]); // cards in the room
    let weapon: number = $state(0);
    let defeatedMonsters: Card[] = $state([]);
    let isGameStarted = $state(false); // whether the game has started
    let health = $state(20); // player health
    let isPotionUsed = $state(false); // whether a potion has been used in this room
    let ranFromPreviousRoom = $state(false); // whether the player ran from the previous room
    let isShuffling = $state(false); // whether the shuffle animation is playing
    let flights = $state<Flight[]>([]); // in-flight card animation overlays
    let hiddenIds = $state<number[]>([]); // ids of room cards hidden while they fly elsewhere
    let weaponHidden = $state(false); // whether the equipped weapon is mid-flight
    let nextFlightId = 1;
    let nextCardId = 1;

    // Slot bindings used as flight sources and destinations
    let deckSlot: HTMLDivElement;
    let healthSlot: HTMLElement;
    let weaponSlot: HTMLDivElement;
    let roomSlots: HTMLDivElement[] = [];
    let defeatedSlots: HTMLDivElement[] = [];

    // Interaction is blocked while cards are in flight so commits stay ordered
    const isBusy = $derived(isShuffling || flights.length > 0);

    // Hovered States
    let hovered = $state({
        monster: 0,
        roomWeapon: 0,
        potion: 0,
        equippedWeapon: false,
        run: false,
    });

    // Lifecycle: Resize Handling
    onMount(() => {
        const resize = new ResizeObserver(([entry]) => {
            const { width, height } = entry.contentRect;
            const ratio = width / height;

            const cardWidth =
                ratio < 2.75
                    ? width / 8 - MARGIN * 2
                    : (height / 2 - MARGIN * 2 - height / 10) / 1.45;
            const cardHeight =
                ratio < 2.75 ? cardWidth * 1.45 : height / 2 - MARGIN * 2 - height / 10;

            cardSize = { width: cardWidth, height: cardHeight };
        });

        resize.observe(cardTable);
        return () => resize.disconnect();
    });

    // Derived/Helper Functions
    const isThisRoomCardHovered = (index: number) => {
        return (
            (hovered.monster && hovered.monster - 1 === index) ||
            (hovered.roomWeapon && hovered.roomWeapon - 1 === index) ||
            (hovered.potion && hovered.potion - 1 === index)
        );
    };

    function canUseWeapon(monster: Card): boolean {
        // if there are defeated monsters,
        //     then return whether the monster's value is less than the value of the last defeated monster
        // else
        //     return whether the equipped weapon is greater than 0
        return defeatedMonsters.length
            ? VALUE_TO_DAMAGE.get(monster.value)! <
                  VALUE_TO_DAMAGE.get(defeatedMonsters.at(-1)!.value)!
            : weapon > 0;
    }

    function getEffectiveWeaponValue(monsterIndex: number): number {
        const monster = room[monsterIndex];

        if (!canUseWeapon(monster)) {
            return 0;
        }

        if (defeatedMonsters.length === 0) {
            return weapon;
        }

        return Math.min(weapon, VALUE_TO_DAMAGE.get(defeatedMonsters.at(-1)!.value)!);
    }

    function getNewHealth(monsterIndex: number): number {
        const damage = Math.max(
            0,
            VALUE_TO_DAMAGE.get(room[monsterIndex].value)! - getEffectiveWeaponValue(monsterIndex),
        );
        return Math.max(health - damage, 0);
    }

    function findDeckAssetByCard(card: Card): AssetRow | undefined {
        return deckAssets.find((a) => a.suit === card.suit && a.value === card.value);
    }

    function isCardHidden(card: Card): boolean {
        return card.id !== undefined && hiddenIds.includes(card.id);
    }

    // Flight Helpers
    function rectOf(el: HTMLElement): Rect {
        const tableRect = cardTable.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        return {
            left: r.left - tableRect.left,
            top: r.top - tableRect.top,
            width: r.width,
            height: r.height,
        };
    }

    function spawnFlight(flight: Omit<Flight, 'id'>): number {
        const id = nextFlightId++;
        flights = [...flights, { ...flight, id }];
        return id;
    }

    function removeFlight(id: number) {
        flights = flights.filter((f) => f.id !== id);
    }

    function hideCard(card: Card) {
        if (card.id !== undefined) {
            hiddenIds = [...hiddenIds, card.id];
        }
    }

    function unhideCard(card: Card) {
        if (card.id !== undefined) {
            hiddenIds = hiddenIds.filter((id) => id !== card.id);
        }
    }

    function flightStyle(flight: Flight): string {
        const d = flight.duration;
        const fade = Math.round(flight.duration * 0.6);
        return (
            'left: ' + flight.from.left + 'px; ' +
            'top: ' + flight.from.top + 'px; ' +
            'width: ' + flight.from.width + 'px; ' +
            'height: ' + flight.from.height + 'px; ' +
            'transition: left ' + d + 'ms ease-in-out, ' +
            'top ' + d + 'ms ease-in-out, ' +
            'width ' + d + 'ms ease-in-out, ' +
            'height ' + d + 'ms ease-in-out, ' +
            'transform 100ms ease-in-out, ' +
            'opacity ' + fade + 'ms ease-in-out;'
        );
    }

    function runFlight(node: HTMLDivElement, flight: Flight) {
        const timeouts: ReturnType<typeof setTimeout>[] = [];
        const at = (ms: number, fn: () => void) => timeouts.push(setTimeout(fn, ms));
        const img = node.querySelector('img');
        const secondUrl = flight.secondUrl;

        // movement
        at(flight.delay, () => {
            node.style.left = flight.to.left + 'px';
            node.style.top = flight.to.top + 'px';
            node.style.width = flight.to.width + 'px';
            node.style.height = flight.to.height + 'px';
        });

        // flip: firstUrl -> secondUrl halfway through
        if (secondUrl && img) {
            at(flight.delay + flight.duration * 0.45, () => {
                node.style.transform = 'scaleX(0.05)';
            });
            at(flight.delay + flight.duration * 0.5, () => {
                img.src = secondUrl;
            });
            at(flight.delay + flight.duration * 0.55, () => {
                node.style.transform = 'scaleX(1)';
            });
        }

        // shrink and fade away instead of landing
        if (flight.fadeOut) {
            at(flight.delay + flight.duration * 0.4, () => {
                node.style.transform = 'scale(0.5)';
                node.style.opacity = '0';
            });
        }

        if (!flight.persist) {
            at(flight.delay + flight.duration + FLIGHT_SETTLE, () => {
                flight.onArrive?.();
                removeFlight(flight.id);
            });
        }

        return {
            destroy() {
                timeouts.forEach(clearTimeout);
            },
        };
    }

    // Game Logic
    function startGame() {
        if (isBusy) return;

        // reset the deck
        deck = [...INITIAL_DECK_CONTENTS]
            .sort(() => Math.random() - 0.5)
            .map((card) => ({ ...card, id: nextCardId++ }));

        // reset room
        room = [];

        // reset weapon
        weapon = 0;
        weaponHidden = false;

        // reset defeated monsters
        defeatedMonsters = [];

        // reset health
        health = MAX_HEALTH;

        // reset isPotionUsed
        isPotionUsed = false;

        // reset ranFromPreviousRoom
        ranFromPreviousRoom = false;

        // reset animation state
        hiddenIds = [];

        // reset hovered states
        hovered = {
            monster: 0,
            roomWeapon: 0,
            potion: 0,
            equippedWeapon: false,
            run: false,
        };

        // the entire deck slides in from off screen, shuffles at the center of
        // the table, and settles back into the deck slot before the room is dealt
        isGameStarted = false;
        isShuffling = true;
        shuffleAnimation();
    }

    function shuffleAnimation() {
        const backUrl = cardBackAsset?.url;
        const cardWidth = cardSize.width;
        const cardHeight = cardSize.height;
        const tableRect = cardTable.getBoundingClientRect();
        const center: Rect = {
            left: (tableRect.width - cardWidth) / 2,
            top: (tableRect.height - cardHeight) / 2,
            width: cardWidth,
            height: cardHeight,
        };
        const spread = HALF_SPREAD * cardWidth;
        const leftHalf: Rect = { ...center, left: center.left - spread };
        const rightHalf: Rect = { ...center, left: center.left + spread };
        const deckRect = rectOf(deckSlot);

        // 1. the entire deck quickly slides in from off screen
        spawnFlight({
            firstUrl: backUrl,
            from: { ...center, left: -2 * cardWidth },
            to: center,
            duration: DECK_SLIDE_IN_DURATION,
            delay: 0,
        });

        // 2. the deck splits into two halves at the center of the table
        const halvesDelay = DECK_SLIDE_IN_DURATION;
        const leftHalfId = spawnFlight({
            firstUrl: backUrl,
            from: center,
            to: leftHalf,
            duration: SHUFFLE_HALF_SPREAD,
            delay: halvesDelay,
            persist: true,
        });
        const rightHalfId = spawnFlight({
            firstUrl: backUrl,
            from: center,
            to: rightHalf,
            duration: SHUFFLE_HALF_SPREAD,
            delay: halvesDelay,
            persist: true,
        });

        // 3. a third card back slides into the center between the two halves and persists
        const thirdDelay = halvesDelay + SHUFFLE_HALF_SPREAD;
        const thirdId = spawnFlight({
            firstUrl: backUrl,
            from: rightHalf,
            to: center,
            duration: SHUFFLE_HALF_SPREAD,
            delay: thirdDelay,
            persist: true,
        });

        // 4. riffle: one card back per card of the deck, alternating halves,
        //    each sliding away from its half and fading out
        const riffleDelay = thirdDelay + SHUFFLE_HALF_SPREAD;
        for (let k = 0; k < deck.length; k++) {
            const isRight = k % 2 === 1;
            const from = isRight ? rightHalf : leftHalf;
            const to = {
                ...from,
                left: from.left + (isRight ? 1 : -1) * PEEL_TRAVEL * cardWidth,
            };
            spawnFlight({
                firstUrl: backUrl,
                from,
                to,
                duration: SHUFFLE_CARD_DURATION,
                delay: riffleDelay + k * SHUFFLE_CARD_INTERVAL,
                fadeOut: true,
            });
        }
        const riffleEnd =
            riffleDelay + deck.length * SHUFFLE_CARD_INTERVAL + SHUFFLE_CARD_DURATION;

        // 5. the halves fade away as the riffle ends
        spawnFlight({
            firstUrl: backUrl,
            from: leftHalf,
            to: leftHalf,
            duration: SHUFFLE_FADE_DURATION,
            delay: riffleEnd,
            fadeOut: true,
        });
        spawnFlight({
            firstUrl: backUrl,
            from: rightHalf,
            to: rightHalf,
            duration: SHUFFLE_FADE_DURATION,
            delay: riffleEnd,
            fadeOut: true,
        });
        setTimeout(() => {
            removeFlight(leftHalfId);
            removeFlight(rightHalfId);
        }, riffleEnd + 10);

        // 6. the third card back slides back to the deck's slot, fading out
        //    while the actual deck asset fades in
        const revealDelay = riffleEnd + SHUFFLE_FADE_DURATION * 0.5;
        setTimeout(() => {
            removeFlight(thirdId);
            spawnFlight({
                firstUrl: backUrl,
                from: center,
                to: deckRect,
                duration: SHUFFLE_REVEAL_DURATION,
                delay: 0,
                fadeOut: true,
            });
        }, revealDelay);
        setTimeout(() => {
            isGameStarted = true;
        }, revealDelay + SHUFFLE_REVEAL_OVERLAP);
        setTimeout(() => {
            isShuffling = false;
            getRoom();
        }, revealDelay + SHUFFLE_REVEAL_DURATION + FLIGHT_SETTLE);
    }

    function getRoom() {
        const drawn: Card[] = [];
        while (room.length + drawn.length < 4 && deck.length > 0) {
            drawn.push(deck[room.length + drawn.length]);
        }
        if (drawn.length === 0) {
            return;
        }
        isPotionUsed = false;

        // spawn a card back on top of the deck, then simultaneously slide it into
        // its spot in the room and flip it over to reveal the card
        drawn.forEach((card, i) => {
            spawnFlight({
                firstUrl: cardBackAsset?.url,
                secondUrl: findDeckAssetByCard(card)?.url,
                from: rectOf(deckSlot),
                to: rectOf(roomSlots[room.length + i]),
                duration: DEAL_DURATION,
                delay: i * DEAL_STAGGER,
                onArrive: () => {
                    deck.shift();
                    room.push(card);
                },
            });
        });
    }

    function equipWeapon(index: number) {
        if (weapon > 0 || isBusy) return;

        const card = room[index];
        hideCard(card);

        // slide the weapon card from its spot in the room to the weapon slot
        spawnFlight({
            firstUrl: findDeckAssetByCard(card)?.url,
            from: rectOf(roomSlots[index]),
            to: rectOf(weaponSlot),
            duration: MOVE_DURATION,
            delay: 0,
            onArrive: () => {
                weapon = card.value;
                room.splice(index, 1);
                unhideCard(card);
                hovered.roomWeapon = 0;
                ranFromPreviousRoom = false;
                maybeRefillRoom();
            },
        });
    }

    function drinkPotion(index: number) {
        if (isBusy) return;

        const card = room[index];
        const shouldHeal = !isPotionUsed;
        hideCard(card);

        // slide the potion card from its spot in the room to the health die,
        // shrinking and fading out as its value is absorbed
        spawnFlight({
            firstUrl: findDeckAssetByCard(card)?.url,
            from: rectOf(roomSlots[index]),
            to: rectOf(healthSlot),
            duration: MOVE_DURATION,
            delay: 0,
            fadeOut: true,
            onArrive: () => {
                if (shouldHeal) {
                    health = Math.min(health + card.value, MAX_HEALTH);
                }
                room.splice(index, 1);
                isPotionUsed = true;
                unhideCard(card);
                hovered.potion = 0;
                ranFromPreviousRoom = false;
                maybeRefillRoom();
            },
        });
    }

    function fightMonster(index: number) {
        if (isBusy) return;

        const card = room[index];
        const effective = getEffectiveWeaponValue(index);
        const monsterValue = VALUE_TO_DAMAGE.get(card.value)!;
        const willDefeatWithWeapon = weapon > 0 && canUseWeapon(card);

        // damage lands on the strike
        if (effective < monsterValue) {
            health = getNewHealth(index);
        }

        hideCard(card);

        if (willDefeatWithWeapon) {
            // slide the monster card from its spot in the room to the defeated pile
            spawnFlight({
                firstUrl: findDeckAssetByCard(card)?.url,
                from: rectOf(roomSlots[index]),
                to: rectOf(defeatedSlots[0]),
                duration: MOVE_DURATION,
                delay: 0,
                onArrive: () => {
                    defeatedMonsters.push(card);
                    room.splice(index, 1);
                    unhideCard(card);
                    finishFight();
                },
            });
        } else {
            // bare-handed: the monster dies where it stands
            spawnFlight({
                firstUrl: findDeckAssetByCard(card)?.url,
                from: rectOf(roomSlots[index]),
                to: rectOf(roomSlots[index]),
                duration: FADE_DURATION,
                delay: 0,
                fadeOut: true,
                onArrive: () => {
                    room.splice(index, 1);
                    unhideCard(card);
                    finishFight();
                },
            });
        }
    }

    function finishFight() {
        hovered.monster = 0;
        ranFromPreviousRoom = false;

        if (health === 0) {
            isGameStarted = false;
            room = [];
            weapon = 0;
            defeatedMonsters = [];
        } else if (room.length === 1) {
            getRoom();
        }
    }

    function maybeRefillRoom() {
        if (isGameStarted && room.length === 1) {
            getRoom();
        }
    }

    function discardWeapon() {
        if (isBusy) return;

        weaponHidden = true;

        // the discarded weapon shrinks and fades away in its slot
        spawnFlight({
            firstUrl: deckAssets.find((c) => c.value === weapon && c.suit === 'diamonds')?.url,
            from: rectOf(weaponSlot),
            to: rectOf(weaponSlot),
            duration: FADE_DURATION,
            delay: 0,
            fadeOut: true,
            onArrive: () => {
                weapon = 0;
                defeatedMonsters = [];
                weaponHidden = false;
                hovered.equippedWeapon = false;
            },
        });
    }

    function runFromRoom() {
        if (isBusy) return;

        // the cards return to the deck in a random order, flipping face down
        const leaving = [...room].sort(() => Math.random() - 0.5);
        let remaining = leaving.length;

        leaving.forEach((card, i) => {
            const index = room.indexOf(card);
            hideCard(card);
            spawnFlight({
                firstUrl: findDeckAssetByCard(card)?.url,
                secondUrl: cardBackAsset?.url,
                from: rectOf(roomSlots[index]),
                to: rectOf(deckSlot),
                duration: MOVE_DURATION,
                delay: i * DEAL_STAGGER,
                onArrive: () => {
                    room.splice(room.indexOf(card), 1);
                    deck.push(card);
                    unhideCard(card);
                    remaining--;
                    if (remaining === 0) {
                        ranFromPreviousRoom = true;
                        getRoom();
                    }
                },
            });
        });
    }

    function interactWithRoom(index: number) {
        if (isBusy) return;
        if (hovered.roomWeapon) equipWeapon(index);
        if (hovered.potion) drinkPotion(index);
        if (hovered.monster) fightMonster(index);
    }

    function isHoveredMonsterDamageGreaterThanWeapon(): boolean {
        return (
            hovered.monster > 0 &&
            VALUE_TO_DAMAGE.get(room[hovered.monster - 1].value)! -
                getEffectiveWeaponValue(hovered.monster - 1) >
                0
        );
    }

    function interpretMove(): string {
        if (hovered.monster) {
            const index = hovered.monster - 1;
            const lostHealth = health - getNewHealth(index);

            return 'DAMAGE: ' + lostHealth + (getNewHealth(index) === 0 ? ' (THIS WILL KILL YOU)' : '');
        }

        if (hovered.roomWeapon)
            return weapon > 0 ? 'DISCARD CURRENT WEAPON TO EQUIP THIS ONE' : 'EQUIP WEAPON';
        if (hovered.equippedWeapon) return 'DISCARD WEAPON';
        if (hovered.potion)
            return isPotionUsed
                ? 'DISCARD POTION'
                : 'RECOVER: ' +
                      Math.min(MAX_HEALTH - health, room[hovered.potion - 1].value).toString();
        if (hovered.run && isGameStarted)
            return ranFromPreviousRoom ? 'YOU ARE STUCK HERE' : 'RUN FROM THIS ROOM';
        return '';
    }
</script>

<div bind:this={cardTable} class="table-area">
    <!-- deck -->
    <div
        bind:this={deckSlot}
        style="
        width: {cardSize.width}px;
        height: {cardSize.height}px;
        object-fit: contain;
        margin: {MARGIN}px;
        background-color: {TRANSPARENT};
        border: none;
        "
    >
        {#if isGameStarted}
            <button
                class="button-wrapper"
                style="
                width: 100%;
                height: 100%;
                background-color: {TRANSPARENT};
                border: none;
                "
            >
                {#if deck.length > 0}
                    <img
                        class="button-img"
                        in:fade={{ duration: 200 }}
                        src={cardBackAsset?.url}
                        alt="card back"
                        style="
                        width: 100%;
                        height: 100%;
                        "
                    />
                    <div class="overlay">
                        {deck.length}
                    </div>
                {:else}
                    <div
                        style="
                    width: {cardSize.width}px;
                    height: {cardSize.height}px;
                    object-fit: contain;
                    margin: {MARGIN}px;
                    background-color: {BLACK_BACKGROUND};
                    border-radius: 1rem;
                    "
                    ></div>
                {/if}
            </button>
        {:else if isShuffling}
            <div
                style="
            width: {cardSize.width}px;
            height: {cardSize.height}px;
            object-fit: contain;
            margin: {MARGIN}px;
            background-color: {BLACK_BACKGROUND};
            border-radius: 1rem;
            "
            ></div>
        {:else}
            <button
                style="
            width: 100%;
            height: 100%;
            background-color: {WHITE_BACKGROUND};
            border-radius: 1rem;
            font-size: 2rem;
            "
                onclick={startGame}
            >
                {health == 0 ? 'TRY AGAIN?' : 'START GAME'}
            </button>
        {/if}
    </div>

    <!-- information -->
    <div
        style="
            width: {cardSize.width}px;
            height: {cardSize.height}px;
            object-fit: contain;
            margin: {MARGIN}px;
            font-size: 1.5rem;
            "
    >
        {interpretMove()}
    </div>

    <!-- buffer -->
    {#each [0, 1] as _}
        <div
            style="
            width: {cardSize.width}px;
            height: {cardSize.height}px;
            object-fit: contain;
            margin: {MARGIN}px;
            "
        ></div>
    {/each}

    <!-- current room -->
    {#each [0, 1, 2, 3] as i}
        <div
            bind:this={roomSlots[i]}
            style="
                width: {cardSize.width}px;
                height: {cardSize.height}px;
                object-fit: contain;
                margin: {MARGIN}px;
                background-color: {room[i] ? TRANSPARENT : BLACK_BACKGROUND};
                border-radius: 1rem;
                "
        >
            {#if room[i]}
                <button
                    disabled={isBusy}
                    style="
                    width: 100%;
                    height: 100%;
                    background-color: {isThisRoomCardHovered(i)
                        ? (hovered.potion && isPotionUsed) || (hovered.roomWeapon && weapon > 0)
                            ? RED_BACKGROUND
                            : WHITE_BACKGROUND
                        : TRANSPARENT};
                    border: none;
                    border-radius: 1rem;
                    "
                    onclick={() => interactWithRoom(i)}
                >
                    <img
                        src={findDeckAssetByCard(room[i])?.url}
                        alt="{VALUE_TO_RANK.get(
                            findDeckAssetByCard(room[i])?.value!,
                        )} of {findDeckAssetByCard(room[i])?.suit}"
                        style="
                        width: 100%;
                        height: 100%;
                        visibility: {isCardHidden(room[i]) ? 'hidden' : 'visible'};
                        "
                        onmouseenter={() => {
                            hovered.monster = ['spades', 'clubs'].includes(room[i].suit)
                                ? i + 1
                                : 0;
                            hovered.roomWeapon = room[i].suit === 'diamonds' ? i + 1 : 0;
                            hovered.potion = room[i].suit === 'hearts' ? i + 1 : 0;
                        }}
                        onmouseleave={() => {
                            hovered.monster = 0;
                            hovered.roomWeapon = 0;
                            hovered.potion = 0;
                        }}
                    /></button
                >
            {/if}
        </div>
    {/each}

    <hr style="width: 100%; background-color: #fff; height: 1px; border: none; " />

    <!-- health -->
    {#if dieAssets && deckAssets.find((asset: AssetRow) => asset.suit === 'jokers')}
        <button
            bind:this={healthSlot}
            style="
            width: {cardSize.width}px;
            height: {cardSize.height}px;
            object-fit: contain;
            margin: {MARGIN}px;
            background-color: {isHoveredMonsterDamageGreaterThanWeapon()
                ? RED_BACKGROUND
                : hovered.potion && !isPotionUsed
                  ? GREEN_BACKGROUND
                  : TRANSPARENT};
            border: none;
            border-radius: 1rem;
            "
        >
            {#key health}
                <img
                    in:scale={{ start: 0.85, duration: 150 }}
                    src={health === 0
                        ? deckAssets.find((asset: AssetRow) => asset.suit === 'jokers')?.url
                        : dieAssets.find((d) => d.value === health)?.url}
                    alt="{health} health"
                    style="
                    width: 100%;
                    "
                />
            {/key}
        </button>
    {:else}
        <div
            bind:this={healthSlot}
            style="
            width: {cardSize.width}px;
            height: {cardSize.height}px;
            object-fit: contain;
            margin: {MARGIN}px;
            background-color: {BLACK_BACKGROUND};
            border-radius: 1rem;
            font-size: 2rem;
            "
        >
            {health}
        </div>
    {/if}

    <!-- weapon -->
    <div
        bind:this={weaponSlot}
        style="
        width: {cardSize.width}px;
        height: {cardSize.height}px;
        object-fit: contain;
        margin: {MARGIN}px;
        background-color: {weapon
            ? hovered.equippedWeapon || (hovered.monster && canUseWeapon(room[hovered.monster - 1]))
                ? RED_BACKGROUND
                : TRANSPARENT
            : hovered.roomWeapon
              ? GREEN_BACKGROUND
              : BLACK_BACKGROUND};
        border-radius: 1rem;
        "
    >
        {#if weapon}
            <button
                disabled={isBusy}
                style="
                width: 100%;
                height: 100%;
                background-color: transparent;
                border: none;
                "
                onclick={discardWeapon}
            >
                <img
                    src={deckAssets.find((c) => c.value === weapon && c.suit === 'diamonds')?.url}
                    alt="{weapon} of diamonds"
                    style="
                width: 100%;
                height: 100%;
                visibility: {weaponHidden ? 'hidden' : 'visible'};
                "
                    onmouseenter={() => (hovered.equippedWeapon = true)}
                    onmouseleave={() => (hovered.equippedWeapon = false)}
                />
            </button>
        {/if}
    </div>

    <!-- enemies fought with the weapon -->
    {#each [0, 1, 2, 3, 4, 5] as i}
        <div
            bind:this={defeatedSlots[i]}
            style="
            width: {cardSize.width}px;
            height: {cardSize.height}px;
            object-fit: contain;
            margin: {MARGIN}px;
            "
        >
            {#if defeatedMonsters[defeatedMonsters.length - 1 - i]}
                <button
                    class="image-container"
                    style="
                    height: 100%;
                    width: 100%;
                    background-color: {TRANSPARENT};
                    border: none;
                    "
                >
                    <img
                        src={deckAssets.find(
                            (c) =>
                                c.value ===
                                    defeatedMonsters[defeatedMonsters.length - 1 - i]?.value &&
                                c.suit === defeatedMonsters[defeatedMonsters.length - 1 - i]?.suit,
                        )?.url}
                        alt="{VALUE_TO_RANK.get(
                            defeatedMonsters[defeatedMonsters.length - 1 - i]?.value,
                        )} of {defeatedMonsters[defeatedMonsters.length - 1 - i]?.suit}"
                        style="
                        width: 100%;
                        height: 100%;
                        "
                    />
                    <svg class="x-overlay" viewBox="0 0 100 100" preserveAspectRatio="none">
                        <line
                            x1="0"
                            y1="0"
                            x2="100"
                            y2="100"
                            stroke="red"
                            stroke-width="10"
                            stroke-opacity="0.5"
                        />
                        <line
                            x1="100"
                            y1="0"
                            x2="0"
                            y2="100"
                            stroke="red"
                            stroke-width="10"
                            stroke-opacity="0.5"
                        />
                    </svg>
                </button>
            {:else}
                <div
                    style="
                    width: {cardSize.width}px;
                    height: {cardSize.height}px;
                    background-color: {BLACK_BACKGROUND};
                    border-radius: 1rem;
                    "
                ></div>
            {/if}
        </div>
    {/each}

    <!-- run button -->
    <button
        style="
        width: 100%;
        height: 10%;
        border-radius: 1rem;
        font-size: 2rem;
        "
        onclick={runFromRoom}
        disabled={ranFromPreviousRoom || room.length < 4 || isBusy}
        onmouseenter={() => (hovered.run = true)}
        onmouseleave={() => (hovered.run = false)}
        >RUN!
    </button>

    <!-- card flight animations -->
    {#each flights as flight (flight.id)}
        <div class="flight" style={flightStyle(flight)} use:runFlight={flight}>
            {#if flight.firstUrl}
                <img
                    src={flight.firstUrl}
                    alt="card"
                    draggable="false"
                    style="
                    width: 100%;
                    height: 100%;
                    "
                />
            {:else}
                <div
                    class="flight-placeholder"
                    style="
                    width: 100%;
                    height: 100%;
                    "
                ></div>
            {/if}
        </div>
    {/each}
</div>

<style>
    .table-area {
        position: relative;
        overflow: hidden;
        display: flex;
        flex-wrap: wrap;
        align-content: flex-start;
        justify-content: center;
        padding: 2rem;
        width: 100%;
        max-width: 90vw;
        height: 75vh;
        box-sizing: border-box;
        background-color: #35654d;
        border-radius: 2rem;
        box-shadow: inset 0 0 30px rgba(0, 0, 0, 0.4);
    }

    .flight {
        position: absolute;
        z-index: 50;
        pointer-events: none;
    }

    .flight-placeholder {
        background-color: rgba(0, 0, 0, 0.5);
        border-radius: 1rem;
        box-sizing: border-box;
    }

    .image-container {
        position: relative;
        display: inline-block;
    }

    .image-container img {
        display: block;
    }

    .x-overlay {
        position: absolute;
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
        pointer-events: none;
        border-radius: 1rem;
    }

    .button-wrapper {
        position: relative;
        display: inline-block;
        padding: 0;
        border: none;
        background: none;
    }

    .overlay {
        position: absolute;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        pointer-events: none; /* allows clicks to pass through */
        font-size: 2rem;
        width: auto;
        height: auto;
        background-color: rgba(255, 255, 255, 0.7);
        padding: 0.5rem;
        border-radius: 1rem;
    }
</style>
