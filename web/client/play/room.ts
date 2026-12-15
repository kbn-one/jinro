/**
 * A room, as stored, and everything that can happen to one — as pure functions from a room to the
 * next room (or a {@link GameError}), so that the store can run them inside an atomic update.
 *
 * This is the game master for `/play`: the engine (pure, stateless) decides everything about the
 * game; this file only seats players, deals roles, collects actions, drives the engine and turns
 * the engine's ids (`c1`, `c2`, …) into players and back. A player is
 * creature `c{n}` where `n` is their place in `players` (join order); roles are shuffled when the
 * game starts, so the join order says nothing about who is what.
 */

import type {
  Action,
  AvailableAction,
  DayResult,
  Engine,
  Log,
  RoleType,
  Rule,
  Today,
  Village,
} from "../jinro.ts";
import type {
  OwnerView,
  Phase,
  PlayerView,
  PublicPlayer,
  RoomOptions,
  RoomView,
  SubmittedAction,
  Target,
  VisibleLog,
} from "./types.ts";

export const ROLE_TYPES: readonly RoleType[] = [
  "villager",
  "seer",
  "medium",
  "bodyguard",
  "wolf",
  "madman",
  "hamster",
  "lover",
  "bitch",
];

/** The engine refuses a village of fewer than three, or without a wolf. */
export const MIN_PLAYERS = 3;
export const MAX_PLAYERS = 30;
export const MAX_NAME_LENGTH = 40;

export interface StoredPlayer {
  playId: string;
  /** SHA-256 of the play key, hex. */
  keyHash: string;
  name: string;
}

export interface Game {
  village: Village;
  today: Today;
  results: DayResult[];
}

export interface Room {
  roomId: string;
  /** SHA-256 of the room key, hex. */
  keyHash: string;
  createdAt: string;
  rule: Rule;
  /** Absent in rooms stored before there were options: see {@link optionsOf}. */
  options?: RoomOptions;
  roles: RoleType[];
  /** In join order; player `i` is creature `c{i + 1}`. */
  players: StoredPlayer[];
  game: Game | null;
  /** Actions submitted for the current day, by playId. */
  pending: Record<string, SubmittedAction[]>;
  rev: number;
}

/** Something the caller asked for that the room does not allow; `status` is the HTTP status. */
export class GameError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const DEFAULT_OPTIONS: RoomOptions = {
  firstDivine: "free",
  consecutiveGuard: true,
  lastCouple: false,
};

/** Rooms stored before an option existed take its default. */
export const optionsOf = (room: Room): RoomOptions => ({
  ...DEFAULT_OPTIONS,
  ...room.options,
});

const creatureOf = (i: number) => `c${i + 1}`;
const indexOfCreature = (id: string) => Number(id.slice(1)) - 1;

/** Couples (creatures tied together by proposals, as one group each) with someone alive. */
function livingCouples(game: Game): number {
  const parent = new Map<string, string>();
  const find = (c: string): string => {
    const p = parent.get(c)!;
    if (p === c) return c;
    const root = find(p);
    parent.set(c, root);
    return root;
  };
  for (const d of game.village.days) {
    for (const l of d.logs) {
      // A real proposal is the one both ends were told of; a fake one binds nobody.
      const r = l.receivers;
      if (
        l.actionType === "love" && l.actor && l.target && r.tag === "only" &&
        r.val.includes(l.actor) && r.val.includes(l.target)
      ) {
        for (const c of [l.actor, l.target]) {
          if (!parent.has(c)) parent.set(c, c);
        }
        parent.set(find(l.actor), find(l.target));
      }
    }
  }
  return new Set(
    game.today.creatureStatuses
      .filter((s) => parent.has(s.id) && !s.causeOfDeath)
      .map((s) => find(s.id)),
  ).size;
}

/**
 * A fake proposal, as the engine records it: a proposal only its target was told of. In-game it
 * must read like a real one; once the game is over it is shown for what it was.
 */
export function isFakeLove(l: Log): boolean {
  const r = l.receivers;
  return l.actionType === "love" && !!l.actor && r.tag === "only" &&
    !r.val.includes(l.actor);
}

/** A log as shown once the game is over: a fake proposal named as one, binding nobody. */
export function revealed(log: VisibleLog, l: Log): VisibleLog {
  if (!isFakeLove(l)) return log;
  const { result: _, ...rest } = log;
  return { ...rest, actionType: "fake-love" };
}

/**
 * The engine judges the game decided, and this room plays on all the same: with the
 * `lastCouple` option, while a wolf is alive and more than one couple is.
 */
function playsOn(room: Room, game: Game): boolean {
  return !!game.today.winner && optionsOf(room).lastCouple &&
    game.today.creatureStatuses.some((s) =>
      s.roleType === "wolf" && !s.causeOfDeath
    ) && livingCouples(game) > 1;
}

/** The game has ended. The engine reports who would win; ending the game is the room's call. */
const ended = (room: Room): boolean =>
  !!room.game?.today.winner && !playsOn(room, room.game);

export function phaseOf(room: Room): Phase {
  if (!room.game) return "lobby";
  return ended(room) ? "over" : "playing";
}

export function newRoom(
  init: {
    roomId: string;
    keyHash: string;
    roles: unknown;
    rule?: unknown;
    options?: unknown;
  },
): Room {
  const roles = init.roles;
  if (
    !Array.isArray(roles) || roles.length < MIN_PLAYERS ||
    roles.length > MAX_PLAYERS ||
    !roles.every((r) => ROLE_TYPES.includes(r as RoleType))
  ) {
    throw new GameError(
      400,
      `roles must be ${MIN_PLAYERS} to ${MAX_PLAYERS} of: ${
        ROLE_TYPES.join(", ")
      }`,
    );
  }
  if (!roles.includes("wolf")) {
    throw new GameError(400, "roles must include a wolf");
  }
  const rule = (init.rule ?? { vote: { tag: "public" } }) as Rule;
  if (rule?.vote?.tag !== "public" && rule?.vote?.tag !== "private") {
    throw new GameError(400, 'rule.vote.tag must be "public" or "private"');
  }
  const o = (init.options ?? {}) as Partial<RoomOptions>;
  const firstDivine = o.firstDivine ?? DEFAULT_OPTIONS.firstDivine;
  const consecutiveGuard = o.consecutiveGuard ??
    DEFAULT_OPTIONS.consecutiveGuard;
  if (firstDivine !== "free" && firstDivine !== "random") {
    throw new GameError(400, 'options.firstDivine must be "free" or "random"');
  }
  if (typeof consecutiveGuard !== "boolean") {
    throw new GameError(400, "options.consecutiveGuard must be a boolean");
  }
  const lastCouple = o.lastCouple ?? DEFAULT_OPTIONS.lastCouple;
  if (typeof lastCouple !== "boolean") {
    throw new GameError(400, "options.lastCouple must be a boolean");
  }
  return {
    roomId: init.roomId,
    keyHash: init.keyHash,
    createdAt: new Date().toISOString(),
    rule: { vote: { tag: rule.vote.tag } },
    options: { firstDivine, consecutiveGuard, lastCouple },
    roles: roles as RoleType[],
    players: [],
    game: null,
    pending: {},
    rev: 0,
  };
}

export function join(
  room: Room,
  player: { playId: string; keyHash: string; name: unknown },
): Room {
  if (room.game) throw new GameError(409, "the game has already started");
  if (room.players.length >= room.roles.length) {
    throw new GameError(409, "the room is full");
  }
  const name = typeof player.name === "string" ? player.name.trim() : "";
  if (!name || name.length > MAX_NAME_LENGTH) {
    throw new GameError(
      400,
      `name must be 1 to ${MAX_NAME_LENGTH} characters`,
    );
  }
  if (room.players.some((p) => p.name === name)) {
    throw new GameError(409, `the name "${name}" is taken`);
  }
  return {
    ...room,
    players: [...room.players, { ...player, name }],
    rev: room.rev + 1,
  };
}

/**
 * The owner's `go`: deals the roles and starts day 0 the first time, resolves the day after that.
 * `shuffle` deals the roles (a random permutation in production, fixed in tests). `system` are
 * the game master's own actions for the day, added to the players': the actor-less `vote` and
 * `bite` that break a tie (the `/play` rooms add none; the pass-and-play game master may).
 */
export function go(
  room: Room,
  engine: Engine,
  shuffle: <T>(xs: T[]) => T[],
  system: Action[] = [],
): Room {
  const phase = phaseOf(room);
  if (phase === "over") throw new GameError(409, "the game is over");
  if (!room.game) {
    if (room.players.length !== room.roles.length) {
      throw new GameError(
        409,
        `waiting for players: ${room.players.length} of ${room.roles.length} have joined`,
      );
    }
    const roles = shuffle([...room.roles]).map((roleType) => ({
      roleType,
      opts: [],
    }));
    const [village, today] = engine.createVillage(roles, room.rule);
    return {
      ...room,
      game: { village, today, results: [] },
      pending: {},
      rev: room.rev + 1,
    };
  }
  const actions: Action[] = [];
  room.players.forEach((p, i) => {
    for (const a of room.pending[p.playId] ?? []) {
      actions.push({
        actor: creatureOf(i),
        actionType: a.actionType,
        target: creatureOfPlay(room, a.target),
      });
    }
  });
  if (randomFirstDivine(room)) {
    // The room divines for every seer: a random human, never a wolf or a hamster.
    const roleOf = new Map(
      room.game.village.creatures.map((c) => [c.id, c.role.roleType]),
    );
    for (const s of room.game.today.creatureStatuses) {
      const humans = (s.availableActions.find((c) => c.actionType === "divine")
        ?.targets ?? []).filter((t) =>
          roleOf.get(t) !== "wolf" && roleOf.get(t) !== "hamster"
        );
      if (humans.length) {
        actions.push({
          actor: s.id,
          actionType: "divine",
          target: shuffle(humans)[0],
        });
      }
    }
  }
  actions.push(...system);
  let [result, village, today] = engine.processDay(room.game.village, actions);
  if (playsOn(room, { ...room.game, village, today })) {
    // Decided, but this room plays on: have the day again with its night. (The engine drops
    // the night of a day whose execution decides the game, unless told to carry on; where the
    // night had happened anyway, this changes nothing.)
    [result, village, today] = engine.processDay(room.game.village, [
      ...actions,
      { actionType: "continue" },
    ]);
  }
  const game: Game = {
    village,
    today,
    results: [...room.game.results, result],
  };
  // A proposal is due on day 1 (the engine insists): the room picks a partner at random for
  // every lover and bitch and shows it as already submitted; they may change it.
  const pending: Room["pending"] = {};
  if (today.dayNumber === 1 && !today.winner) {
    today.creatureStatuses.forEach((s, i) => {
      const targets = s.availableActions.find((c) => c.actionType === "love")
        ?.targets ?? [];
      const p = room.players[indexOfCreature(shuffle(targets)[0] ?? "")];
      if (p) {
        pending[room.players[i].playId] = [{
          actionType: "love",
          target: p.playId,
        }];
      }
    });
  }
  return {
    ...room,
    game,
    pending,
    rev: room.rev + 1,
  };
}

/** Day 0 of a room whose first divination is the room's to make. */
const randomFirstDivine = (room: Room): boolean =>
  optionsOf(room).firstDivine === "random" && room.game?.today.dayNumber === 0;

/**
 * What player `i` may do today: the engine's `availableActions`, narrowed by the room's options
 * (no divination to choose on a random first night; no guarding the same person twice running
 * where that is off; no suicide).
 */
function choicesOf(room: Room, i: number): AvailableAction[] {
  const game = room.game!;
  const me = creatureOf(i);
  const choices = game.today.creatureStatuses[i].availableActions;
  const lastGuard = optionsOf(room).consecutiveGuard
    ? undefined
    : game.village.days.at(-1)?.actions.find((a) =>
      a.actor === me && a.actionType === "guard"
    )?.target;
  return choices
    // Leaving the game is not offered to players here (the engine allows it to anyone).
    .filter((c) => c.actionType !== "suicide")
    .filter((c) => !(c.actionType === "divine" && randomFirstDivine(room)))
    .map((c) =>
      c.actionType === "guard" && lastGuard
        ? { ...c, targets: c.targets.filter((t) => t !== lastGuard) }
        : c
    );
}

function creatureOfPlay(room: Room, playId: string): string {
  const i = room.players.findIndex((p) => p.playId === playId);
  if (i < 0) throw new GameError(400, `no player ${playId}`);
  return creatureOf(i);
}

/** Replaces `playId`'s actions for today, after checking each against what they may do. */
export function submit(room: Room, playId: string, actions: unknown): Room {
  const i = room.players.findIndex((p) => p.playId === playId);
  if (i < 0) throw new GameError(404, `no player ${playId}`);
  if (phaseOf(room) !== "playing") {
    throw new GameError(409, "there is nothing to do: the game is not running");
  }
  if (!Array.isArray(actions)) {
    throw new GameError(400, "actions must be an array");
  }
  const choices = choicesOf(room, i);
  const seen = new Set<string>();
  const clean: SubmittedAction[] = actions.map((a) => {
    const actionType = a?.actionType, target = a?.target;
    const choice = choices.find((c) => c.actionType === actionType);
    if (!choice) {
      throw new GameError(
        400,
        `you cannot ${actionType} today; you can: ${
          choices.map((c) => c.actionType).join(", ") ||
          "nothing"
        }`,
      );
    }
    if (seen.has(actionType)) {
      throw new GameError(400, `${actionType} is given twice`);
    }
    seen.add(actionType);
    const t = room.players.findIndex((p) => p.playId === target);
    if (t < 0 || !choice.targets.includes(creatureOf(t))) {
      throw new GameError(
        400,
        `${String(target)} is not a target of ${actionType}`,
      );
    }
    return { actionType, target };
  });
  // A due proposal cannot be withdrawn, only changed: without a new one, the earlier one stays.
  const due = choices.some((c) => c.actionType === "love") &&
    !clean.some((a) => a.actionType === "love");
  const kept = due
    ? (room.pending[playId] ?? []).filter((a) => a.actionType === "love")
    : [];
  clean.push(...kept);
  const pending = { ...room.pending };
  if (clean.length) pending[playId] = clean;
  else delete pending[playId];
  return { ...room, pending, rev: room.rev + 1 };
}

// ---- views ---------------------------------------------------------------------------------

export function roomView(room: Room): RoomView {
  const game = room.game;
  const over = phaseOf(room) === "over";
  const players: PublicPlayer[] = room.players.map((p, i) => {
    const out: PublicPlayer = { playId: p.playId, name: p.name };
    const s = game?.today.creatureStatuses[i];
    if (s) {
      out.alive = !s.causeOfDeath;
      if (s.causeOfDeath) out.causeOfDeath = s.causeOfDeath;
      if (over) out.role = s.roleType;
    }
    return out;
  });
  const view: RoomView = {
    roomId: room.roomId,
    phase: phaseOf(room),
    rule: room.rule,
    options: optionsOf(room),
    roles: room.roles,
    players,
    rev: room.rev,
  };
  if (game) view.dayNumber = game.today.dayNumber;
  if (over) view.winner = game!.today.winner;
  if (game && room.rule.vote.tag === "public") {
    const who = (creature: string | undefined): Target | undefined => {
      const q = creature && room.players[indexOfCreature(creature)];
      return q ? { playId: q.playId, name: q.name } : undefined;
    };
    view.votes = game.village.days.flatMap((d) =>
      d.actions.flatMap((a) => {
        const voter = who(a.actor), target = who(a.target);
        return a.actionType === "vote" && voter && target
          ? [{ day: d.dayNumber, voter, target }]
          : [];
      })
    );
  }
  return view;
}

export function ownerView(room: Room): OwnerView {
  return { ...roomView(room), submitted: Object.keys(room.pending) };
}

export function playerView(room: Room, playId: string): PlayerView {
  const i = room.players.findIndex((p) => p.playId === playId);
  if (i < 0) throw new GameError(404, `no player ${playId}`);
  const p = room.players[i];
  const target = (creature: string | undefined): Target | undefined => {
    if (!creature) return undefined;
    const q = room.players[indexOfCreature(creature)];
    return q ? { playId: q.playId, name: q.name } : undefined;
  };
  const you: PlayerView["you"] = {
    playId,
    name: p.name,
    choices: [],
    submitted: room.pending[playId] ?? [],
    logs: [],
  };
  const game = room.game;
  if (game) {
    const s = game.today.creatureStatuses[i];
    you.role = s.roleType;
    const over = ended(room);
    if (over) you.team = s.team;
    if (s.roleType === "wolf") {
      you.pack = game.today.creatureStatuses.flatMap((o, j) =>
        j !== i && o.roleType === "wolf" ? [target(o.id)!] : []
      );
    }
    you.alive = !s.causeOfDeath;
    if (s.causeOfDeath) you.causeOfDeath = s.causeOfDeath;
    if (!over) {
      you.choices = choicesOf(room, i).map((c) => ({
        actionType: c.actionType,
        targets: c.targets.map((t) => target(t)!),
      }));
    }
    const byId = new Map<string, [number, Log]>();
    game.village.days.forEach((d) =>
      d.logs.forEach((l) => byId.set(l.id, [d.dayNumber, l]))
    );
    // The engine logs every death twice: publicly (`all`, an execution or "found dead") and with
    // the true cause once the game is over (`afterall`). When the two say the same, keep one.
    const said = new Set(
      game.village.days.flatMap((d) =>
        d.logs.filter((l) => l.receivers.tag === "all").map((l) =>
          `${d.dayNumber}|${l.actionType}|${l.target}`
        )
      ),
    );
    // The engine always gives the in-game view; once the room has ended the game, every log
    // is open to everyone.
    const ids = over ? [...byId.keys()] : s.logIds;
    you.logs = ids.flatMap((id) => {
      const hit = byId.get(id);
      if (!hit) return [];
      const [day, l] = hit;
      if (
        l.receivers.tag === "afterall" &&
        said.has(`${day}|${l.actionType}|${l.target}`)
      ) return [];
      const log: VisibleLog = {
        id,
        day,
        actionType: l.actionType,
        receivers: l.receivers.tag,
      };
      const actor = target(l.actor), tgt = target(l.target);
      if (actor) log.actor = actor;
      if (tgt) log.target = tgt;
      if (l.logResult) log.result = l.logResult.tag;
      return [over ? revealed(log, l) : log];
    });
  }
  return { room: roomView(room), you };
}
