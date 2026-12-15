/**
 * Pass-and-play: a whole game on one device, handed from player to player.
 *
 * This is a game master like the `/play` rooms, and it is built on them: the game is a
 * {@link Room} (`play/room.ts`) that lives in the browser instead of on the server, and every rule
 * of the room (dealing, what each player may do, the house options, what each player may see)
 * is the room's own. The engine decides the game; the room turns players into creatures and back.
 * What this file adds is only whose turn it is with the phone:
 *
 * - **Day 0.** Everyone, one at a time, sees their role and makes day 0's choice (the seer's
 *   divination). The night is resolved.
 * - **Every later day.** An announcement for everyone (who died, who won), then a *morning* round
 *   (each living player alone reads what they learned overnight), then the discussion, then an
 *   *action* round (each living player alone chooses everything for the day: the day-1 proposal,
 *   the vote, and the night's divination, guard or bite; a wolf also sees the bites the wolves
 *   before them chose, since the pack cannot talk). The day is resolved in one go, as the
 *   engine and the `/play` rooms resolve it: votes and execution first, then the night.
 *
 * Between two players the phone shows a hand-off screen with nothing on it but the next name, and
 * a player's turn starts only when they say they are alone with it. Everything here is a pure
 * function from one state to the next, so the page can keep the state in `localStorage` and a
 * reload loses nothing.
 */

import type { Action, Engine, Log, RoleType, Rule } from "../jinro.ts";
import {
  GameError,
  go,
  join,
  newRoom,
  phaseOf,
  playerView,
  revealed,
  type Room,
  roomView,
  submit,
} from "../play/room.ts";
import type {
  PlayerView,
  PublicVote,
  RoomOptions,
  SubmittedAction,
  Target,
  VisibleLog,
} from "../play/types.ts";

/**
 * What the game master does with a tie the engine leaves open (a tied vote, or the wolves' tied
 * bite). `none`: what the engine does, nobody is executed (or bitten), as in the `/play` rooms.
 * `random`: the game master adds one actor-less vote (or bite) for a random one of the tied, and
 * resolves the day again.
 */
export type TieBreak = "none" | "random";

export interface PassOptions extends RoomOptions {
  tieBreak: TieBreak;
}

export const DEFAULT_PASS_OPTIONS: PassOptions = {
  firstDivine: "free",
  consecutiveGuard: true,
  lastCouple: false,
  tieBreak: "none",
};

/** `morning`: read what you learned. `act`: choose today's actions (day 0: see your role). */
export type Round = "morning" | "act";

/** Where the phone is. Only `turn` is private; every other stage is for the whole table. */
export type Stage =
  /** "Pass the phone to `order[turn]`": shows that name and nothing else. */
  | { kind: "handoff"; round: Round; turn: number }
  /** `order[turn]`, alone with the phone. */
  | { kind: "turn"; round: Round; turn: number }
  /** What happened on `day` (resolved just now), for everyone. */
  | { kind: "announce"; day: number }
  /** Talk; then the action round. */
  | { kind: "discuss" }
  /** Somebody won: every role and every log, for everyone. */
  /**
   * The game is decided, and nothing of it is on the screen yet: a pause before `over`, so that
   * the result is opened on purpose, with everyone looking.
   */
  | { kind: "decided" }
  | { kind: "over" };

export interface PassGame {
  room: Room;
  tieBreak: TieBreak;
  /** The playIds who take a turn in the current round, in seat order. */
  order: string[];
  stage: Stage;
}

export type Shuffle = <T>(xs: T[]) => T[];

/** A random permutation (Fisher–Yates with `crypto.getRandomValues`). */
export const shuffle: Shuffle = <T>(xs: T[]): T[] => {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const [r] = crypto.getRandomValues(new Uint32Array(1));
    const j = r % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

/** The players' ids, in seat order: `p1`, `p2`, … */
const playIdOf = (i: number) => `p${i + 1}`;

/**
 * Seats `names` (in the order the phone will go round), deals `roles` and starts day 0. There
 * must be one role per name, and the names must differ.
 */
export function startGame(
  init: {
    names: string[];
    roles: RoleType[];
    rule?: Rule;
    options?: Partial<PassOptions>;
  },
  engine: Engine,
  deal: Shuffle = shuffle,
): PassGame {
  if (init.names.length !== init.roles.length) {
    throw new GameError(
      400,
      `${init.names.length} players for ${init.roles.length} roles`,
    );
  }
  const { tieBreak, ...options } = { ...DEFAULT_PASS_OPTIONS, ...init.options };
  if (tieBreak !== "none" && tieBreak !== "random") {
    throw new GameError(400, 'options.tieBreak must be "none" or "random"');
  }
  let room = newRoom({
    roomId: "pass",
    keyHash: "",
    roles: init.roles,
    rule: init.rule,
    options,
  });
  init.names.forEach((name, i) => {
    room = join(room, { playId: playIdOf(i), keyHash: "", name });
  });
  room = go(room, engine, deal);
  return {
    room,
    tieBreak,
    order: room.players.map((p) => p.playId),
    stage: { kind: "handoff", round: "act", turn: 0 },
  };
}

/** The player whose turn it is (on a hand-off screen: the one to hand the phone to). */
export function current(g: PassGame): Target | undefined {
  if (g.stage.kind !== "handoff" && g.stage.kind !== "turn") return undefined;
  const playId = g.order[g.stage.turn];
  const p = g.room.players.find((q) => q.playId === playId)!;
  return { playId, name: p.name };
}

/** The day being played (0 is the first night). */
export const dayNumber = (g: PassGame): number => g.room.game!.today.dayNumber;

/** The player said they are alone with the phone. */
export function beginTurn(g: PassGame): PassGame {
  if (g.stage.kind !== "handoff") {
    throw new GameError(409, "it is nobody's turn to take the phone");
  }
  return { ...g, stage: { ...g.stage, kind: "turn" } };
}

/**
 * What the player alone with the phone may see: their own view of the room, exactly as a `/play`
 * player sees theirs, plus what is new to them this round.
 */
export function turnView(g: PassGame): {
  round: Round;
  view: PlayerView;
  /** The private news of the night just resolved (morning round only). */
  news: VisibleLog[];
  /**
   * For a wolf in an action round: the bites the wolves before them in this round chose, in the
   * order they chose. On one phone the pack cannot talk, so a later wolf sees the earlier picks
   * and can follow them (the `/play` rooms show none: there the wolves talk elsewhere).
   */
  pack: PackPick[];
} {
  if (g.stage.kind !== "turn") {
    throw new GameError(409, "nobody is alone with the phone");
  }
  const view = playerView(g.room, g.order[g.stage.turn]);
  const night = dayNumber(g) - 1;
  const news = g.stage.round === "morning"
    ? view.you.logs.filter((l) => l.receivers === "only" && l.day === night)
    : [];
  return { round: g.stage.round, view, news, pack: packPicks(g, view) };
}

/** A bite that a wolf earlier in the round has already chosen. */
export interface PackPick {
  wolf: Target;
  target: Target;
}

function packPicks(g: PassGame, view: PlayerView): PackPick[] {
  if (g.stage.kind !== "turn" || g.stage.round !== "act") return [];
  if (!view.you.choices.some((c) => c.actionType === "bite")) return [];
  const named = (playId: string): Target => ({
    playId,
    name: g.room.players.find((p) => p.playId === playId)!.name,
  });
  // Only those who had the phone before this turn: `pending` holds today's choices, made in the
  // order of the round.
  return g.order.slice(0, g.stage.turn).flatMap((playId) => {
    const bite = g.room.pending[playId]?.find((a) => a.actionType === "bite");
    return bite ? [{ wolf: named(playId), target: named(bite.target) }] : [];
  });
}

/**
 * The player is done with the phone. In an action round `actions` are their choices for the day
 * (checked by the room, as a `/play` submission is); in a morning round there are none. The last
 * turn of an action round resolves the day.
 */
export function finishTurn(
  g: PassGame,
  actions: SubmittedAction[],
  engine: Engine,
  random: Shuffle = shuffle,
): PassGame {
  if (g.stage.kind !== "turn") {
    throw new GameError(409, "nobody is alone with the phone");
  }
  const { round, turn } = g.stage;
  let room = g.room;
  if (round === "act") room = submit(room, g.order[turn], actions);
  else if (actions.length) {
    throw new GameError(400, "there is nothing to choose in the morning");
  }
  if (turn + 1 < g.order.length) {
    return { ...g, room, stage: { kind: "handoff", round, turn: turn + 1 } };
  }
  if (round === "morning") return { ...g, room, stage: { kind: "discuss" } };
  const day = room.game!.today.dayNumber;
  return {
    ...g,
    room: resolve(room, engine, random, g.tieBreak),
    stage: { kind: "announce", day },
  };
}

/** Ends the day, breaking a tied vote and then a tied bite as `tieBreak` says. */
function resolve(
  room: Room,
  engine: Engine,
  random: Shuffle,
  tieBreak: TieBreak,
): Room {
  const system: Action[] = [];
  let next = go(room, engine, random, system);
  if (tieBreak === "random") {
    const tied = next.game!.results.at(-1)!.tied;
    if (tied?.length) {
      system.push({ actionType: "vote", target: random([...tied])[0] });
      next = go(room, engine, random, system);
    }
    const biteTied = next.game!.results.at(-1)!.biteTied;
    if (biteTied?.length) {
      system.push({ actionType: "bite", target: random([...biteTied])[0] });
      next = go(room, engine, random, system);
    }
  }
  return next;
}

/** From an announcement: the game is decided, or the living read their mornings. */
export function afterAnnounce(g: PassGame): PassGame {
  if (g.stage.kind !== "announce") {
    throw new GameError(409, "there is no announcement to close");
  }
  if (phaseOf(g.room) === "over") return { ...g, stage: { kind: "decided" } };
  return {
    ...g,
    order: alive(g.room),
    stage: { kind: "handoff", round: "morning", turn: 0 },
  };
}

/** From the pause after the last announcement: the winner, every role and every log. */
export function showResult(g: PassGame): PassGame {
  if (g.stage.kind !== "decided") {
    throw new GameError(409, "the game is not decided");
  }
  return { ...g, stage: { kind: "over" } };
}

/** From the discussion: the living choose today's actions, one at a time. */
export function startActions(g: PassGame): PassGame {
  if (g.stage.kind !== "discuss") {
    throw new GameError(409, "the discussion is not on");
  }
  return {
    ...g,
    order: alive(g.room),
    stage: { kind: "handoff", round: "act", turn: 0 },
  };
}

/** The living players' ids, in seat order. */
function alive(room: Room): string[] {
  const statuses = room.game!.today.creatureStatuses;
  return room.players.filter((_, i) => !statuses[i].causeOfDeath).map((p) =>
    p.playId
  );
}

/**
 * The logs of `day` that everyone at the table may see (its announcement). Without a day, once
 * the game is over: every log of the game, what each player learned and the true causes of death.
 */
export function tableLogs(g: PassGame, day?: number): VisibleLog[] {
  const game = g.room.game!;
  const over = day === undefined && phaseOf(g.room) === "over";
  const name = (creature: string | undefined): Target | undefined => {
    if (!creature) return undefined;
    const p = g.room.players[Number(creature.slice(1)) - 1];
    return p ? { playId: p.playId, name: p.name } : undefined;
  };
  const days = game.village.days.filter((d) =>
    day === undefined || d.dayNumber === day
  );
  // A death is logged twice, publicly and (with its true cause) for after the game: when the two
  // say the same, keep one — as the player's view does.
  const said = new Set(
    days.flatMap((d) =>
      d.logs.filter((l) => l.receivers.tag === "all").map((l) =>
        `${d.dayNumber}|${l.actionType}|${l.target}`
      )
    ),
  );
  const shown = (d: number, l: Log) =>
    l.receivers.tag === "all" ||
    (over && (l.receivers.tag === "only" ||
      !said.has(`${d}|${l.actionType}|${l.target}`)));
  return days.flatMap((d) =>
    d.logs.filter((l) => shown(d.dayNumber, l)).map((l) => {
      const log: VisibleLog = {
        id: l.id,
        day: d.dayNumber,
        actionType: l.actionType,
        receivers: l.receivers.tag,
      };
      const actor = name(l.actor), target = name(l.target);
      if (actor) log.actor = actor;
      if (target) log.target = target;
      if (l.logResult) log.result = l.logResult.tag;
      return over ? revealed(log, l) : log;
    })
  );
}

/** Who voted for whom on `day`, when the vote is public (nothing when it is not). */
export function tableVotes(g: PassGame, day: number): PublicVote[] {
  return (roomView(g.room).votes ?? []).filter((v) => v.day === day);
}

/** Checks a stored game enough to resume it (the shape, not the history). */
export function isPassGame(x: unknown): x is PassGame {
  const g = x as PassGame;
  return !!g && typeof g === "object" && !!g.room?.game &&
    Array.isArray(g.order) && typeof g.stage?.kind === "string" &&
    (g.tieBreak === "none" || g.tieBreak === "random");
}
