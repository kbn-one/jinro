/**
 * The pass-and-play game master (`client/pass/game.ts`) on the real engine: whose turn it is with
 * the phone, what the one holding it sees, and how the day is resolved. Roles are dealt in seat
 * order (no shuffle), so the first name gets the first role. Needs `deno task wasm` first.
 */

import { assert, assertEquals, assertThrows } from "@std/assert";

import { getEngine } from "./game/engine.ts";
import {
  afterAnnounce,
  beginTurn,
  current,
  dayNumber,
  finishTurn,
  isPassGame,
  type PassGame,
  type PassOptions,
  showResult,
  startActions,
  startGame,
  tableLogs,
  tableVotes,
  turnView,
} from "../client/pass/game.ts";
import type { RoleType } from "../client/jinro.ts";
import type { SubmittedAction } from "../client/play/types.ts";
import { describeLog } from "../client/play/labels.ts";

const engine = await getEngine();
/** Keeps the order: roles go to the seats as listed, and a tie goes to the first candidate. */
const inOrder = <T>(xs: T[]) => xs;

const NAMES = ["A", "B", "C", "D", "E", "F"];
const idOf = (name: string) => `p${NAMES.indexOf(name) + 1}`;

function start(roles: RoleType[], options?: Partial<PassOptions>) {
  return startGame(
    { names: NAMES.slice(0, roles.length), roles, options },
    engine,
    inOrder,
  );
}

/**
 * Plays one round: hands the phone to each in turn, checks who it goes to, and submits what
 * `plan` gives for them (by name).
 */
function round(
  g: PassGame,
  expect: string[],
  plan: Record<string, Record<string, string>> = {},
): PassGame {
  const seen: string[] = [];
  while (g.stage.kind === "handoff") {
    const who = current(g)!.name;
    seen.push(who);
    g = beginTurn(g);
    const actions: SubmittedAction[] = Object.entries(plan[who] ?? {}).map((
      [actionType, target],
    ) => ({ actionType, target: idOf(target) } as SubmittedAction));
    g = finishTurn(g, actions, engine, inOrder);
  }
  assertEquals(seen, expect);
  return g;
}

const announced = (g: PassGame, day: number) =>
  tableLogs(g, day).map(describeLog);

Deno.test("a whole game on one phone: role, night, morning, talk, vote", () => {
  let g = start(["wolf", "seer", "villager", "villager"]);
  assertEquals(g.stage, { kind: "handoff", round: "act", turn: 0 });
  assertEquals(current(g)?.name, "A");

  // Day 0: the one holding the phone sees their own role and choices, nobody else's.
  g = beginTurn(g);
  const a = turnView(g).view;
  assertEquals(a.you.role, "wolf");
  assertEquals(a.you.choices, []);
  assert(a.room.players.every((p) => p.role === undefined));
  g = finishTurn(g, [], engine, inOrder);
  g = beginTurn(g);
  const b = turnView(g).view;
  assertEquals(b.you.role, "seer");
  assertEquals(b.you.choices.map((c) => c.actionType), ["divine"]);
  g = finishTurn(g, [{ actionType: "divine", target: idOf("A") }], engine);
  g = round(g, ["C", "D"]);
  assertEquals(g.stage, { kind: "announce", day: 0 });
  assertEquals(announced(g, 0), []);

  // Day 1 morning: only the seer learns something.
  g = afterAnnounce(g);
  assertEquals(dayNumber(g), 1);
  const news: Record<string, string[]> = {};
  while (g.stage.kind === "handoff") {
    g = beginTurn(g);
    const t = turnView(g);
    assertEquals(t.round, "morning");
    news[t.view.you.name] = t.news.map(describeLog);
    g = finishTurn(g, [], engine);
  }
  assertEquals(news, {
    A: [],
    B: ["B が A を占い → 人狼"],
    C: [],
    D: [],
  });
  assertEquals(g.stage, { kind: "discuss" });

  // The vote and the night, one turn each.
  g = startActions(g);
  g = round(g, ["A", "B", "C", "D"], {
    A: { vote: "B", bite: "C" },
    B: { vote: "A", divine: "C" },
    C: { vote: "A" },
    D: { vote: "A" },
  });
  assertEquals(g.stage, { kind: "announce", day: 1 });
  assertEquals(announced(g, 1), ["A は処刑された"]);

  g = afterAnnounce(g);
  // A pause first: the result is opened on purpose.
  assertEquals(g.stage, { kind: "decided" });
  g = showResult(g);
  assertEquals(g.stage, { kind: "over" });
  assertEquals(g.room.game!.today.winner, "villagers");
  // Once it is over, the table sees everything, the seer's result included.
  assert(tableLogs(g).map(describeLog).includes("B が A を占い → 人狼"));
});

Deno.test("the dead take no turn", () => {
  let g = start(["wolf", "villager", "villager", "villager", "villager"]);
  g = round(g, ["A", "B", "C", "D", "E"]);
  g = round(afterAnnounce(g), ["A", "B", "C", "D", "E"]);
  g = round(startActions(g), ["A", "B", "C", "D", "E"], {
    A: { vote: "B", bite: "C" },
    B: { vote: "E" },
    C: { vote: "B" },
    D: { vote: "B" },
    E: { vote: "B" },
  });
  assertEquals(announced(g, 1), [
    "B は処刑された",
    "C は無残な死体で見つかった",
  ]);
  g = round(afterAnnounce(g), ["A", "D", "E"]);
  g = round(startActions(g), ["A", "D", "E"]);
});

Deno.test("a tied vote: nobody is executed, unless the tie is broken at random", () => {
  const votes = {
    A: { vote: "B" },
    B: { vote: "A" },
    C: { vote: "A" },
    D: { vote: "B" },
    E: { vote: "C" },
  };
  const play = (tieBreak: PassOptions["tieBreak"]) => {
    let g = start(["villager", "villager", "wolf", "villager", "villager"], {
      tieBreak,
    });
    g = round(g, ["A", "B", "C", "D", "E"]);
    g = round(afterAnnounce(g), ["A", "B", "C", "D", "E"]);
    return round(startActions(g), ["A", "B", "C", "D", "E"], votes);
  };

  const none = play("none");
  assertEquals(none.room.game!.results.at(-1)!.tied, ["c1", "c2"]);
  assertEquals(announced(none, 1), []);

  const random = play("random");
  assertEquals(random.room.game!.results.at(-1)!.tied, undefined);
  assertEquals(announced(random, 1), ["A は処刑された"]);
  // The game master's vote is on the record, without an actor.
  assert(
    random.room.game!.village.days[1].actions.some((x) =>
      x.actionType === "vote" && x.actor === undefined && x.target === "c1"
    ),
  );
});

Deno.test("a tied bite: nobody is bitten, unless the tie is broken at random", () => {
  const play = (tieBreak: PassOptions["tieBreak"]) => {
    let g = start(
      ["wolf", "wolf", "villager", "villager", "villager", "villager"],
      { tieBreak },
    );
    g = round(g, NAMES);
    g = round(afterAnnounce(g), NAMES);
    return round(startActions(g), NAMES, {
      A: { vote: "F", bite: "C" },
      B: { vote: "F", bite: "D" },
      C: { vote: "F" },
      D: { vote: "F" },
      E: { vote: "F" },
    });
  };
  const none = play("none");
  assertEquals(none.room.game!.results.at(-1)!.biteTied, ["c3", "c4"]);
  assertEquals(announced(none, 1), ["F は処刑された"]);

  const random = play("random");
  assertEquals(announced(random, 1), [
    "F は処刑された",
    "C は無残な死体で見つかった",
  ]);
});

Deno.test("a later wolf sees the bites the earlier wolves chose; nobody else does", () => {
  let g = start([
    "wolf",
    "villager",
    "wolf",
    "villager",
    "villager",
    "villager",
  ]);
  g = round(g, NAMES);
  // Mornings show no picks.
  g = afterAnnounce(g);
  g = beginTurn(g);
  assertEquals(turnView(g).pack, []);
  g = finishTurn(g, [], engine);
  g = round(g, ["B", "C", "D", "E", "F"]);

  g = startActions(g);
  const picks: Record<string, string[]> = {};
  const plan: Record<string, SubmittedAction[]> = {
    A: [{ actionType: "bite", target: idOf("D") }],
    C: [{ actionType: "bite", target: idOf("E") }],
  };
  while (g.stage.kind === "handoff") {
    g = beginTurn(g);
    const t = turnView(g);
    picks[t.view.you.name] = t.pack.map((p) =>
      `${p.wolf.name}→${p.target.name}`
    );
    g = finishTurn(g, plan[t.view.you.name] ?? [], engine, inOrder);
  }
  assertEquals(picks, {
    A: [],
    B: [],
    C: ["A→D"],
    D: [],
    E: [],
    F: [],
  });
});

Deno.test("a turn takes only what the room allows, and nothing in the morning", () => {
  let g = beginTurn(start(["wolf", "seer", "villager"]));
  assertThrows(() =>
    finishTurn(g, [{ actionType: "bite", target: "p2" }], engine)
  );
  g = finishTurn(g, [], engine);
  assertThrows(() => finishTurn(g, [], engine), "not alone with the phone");
  g = round(g, ["B", "C"]);
  g = beginTurn(afterAnnounce(g));
  assertThrows(() =>
    finishTurn(g, [{ actionType: "vote", target: "p2" }], engine)
  );
});

Deno.test("random first divination and no guarding the same person twice, as in /play", () => {
  let g = start(["seer", "bodyguard", "wolf", "villager", "villager"], {
    firstDivine: "random",
    consecutiveGuard: false,
  });
  g = beginTurn(g);
  assertEquals(turnView(g).view.you.choices, []);
  g = finishTurn(g, [], engine);
  g = round(g, ["B", "C", "D", "E"]);
  g = beginTurn(afterAnnounce(g));
  // The room divined a human for the seer.
  assertEquals(turnView(g).news.length, 1);
  g = finishTurn(g, [], engine);
  g = round(g, ["B", "C", "D", "E"]);
  g = round(startActions(g), ["A", "B", "C", "D", "E"], {
    A: { vote: "C" },
    B: { vote: "D", guard: "D" },
    C: { vote: "E", bite: "E" },
    D: { vote: "E" },
    E: { vote: "D" },
  });
  // E was bitten (D was guarded); the vote was tied, so nobody was executed.
  g = round(afterAnnounce(g), ["A", "B", "C", "D"]);
  g = startActions(g);
  while (current(g)?.name !== "B") {
    g = finishTurn(beginTurn(g), [], engine);
  }
  g = beginTurn(g);
  const guard = turnView(g).view.you.choices.find((c) =>
    c.actionType === "guard"
  )!;
  assert(!guard.targets.some((t) => t.name === "D"));
});

Deno.test("a lover's partner is chosen for them on day 1; wolves are told their pack; votes are public", () => {
  // A, B wolves; C lover; D, E, F villagers. With `inOrder` the room's random pick is the first
  // target: the lover is given A.
  let g = start(["wolf", "wolf", "lover", "villager", "villager", "villager"]);
  g = round(g, NAMES);
  g = afterAnnounce(g);
  g = round(g, NAMES);
  g = startActions(g);

  // The wolf with the phone sees the other wolf, and no team; a villager sees neither.
  g = beginTurn(g);
  assertEquals(turnView(g).view.you.pack?.map((p) => p.name), ["B"]);
  assertEquals(turnView(g).view.you.team, undefined);
  g = finishTurn(g, [{ actionType: "vote", target: idOf("F") }], engine);
  g = finishTurn(beginTurn(g), [], engine);

  // The lover opens their turn with a partner already chosen, and may just vote: it stays.
  g = beginTurn(g);
  assertEquals(turnView(g).view.you.submitted, [
    { actionType: "love", target: idOf("A") },
  ]);
  g = finishTurn(g, [{ actionType: "vote", target: idOf("F") }], engine);
  g = round(g, ["D", "E", "F"]);

  // The day went through (the proposal was there), and the public vote is on the table.
  assertEquals(g.stage, { kind: "announce", day: 1 });
  assertEquals(
    tableVotes(g, 1).map((v) => `${v.voter.name}>${v.target.name}`),
    ["A>F", "C>F"],
  );
  assert(announced(g, 1).some((l) => l.includes("F")));
});

Deno.test("a fake proposal reads like a real one in-game, and is named once the game is over", () => {
  // A wolf, B bitch, C, D villagers. B is given A (the first target) and fake-proposes to C.
  let g = start(["wolf", "bitch", "villager", "villager"]);
  g = round(g, NAMES.slice(0, 4));
  g = afterAnnounce(g);
  g = round(g, NAMES.slice(0, 4));
  g = startActions(g);
  // Everyone votes the wolf out: the bitch's partner dies, and so does she.
  g = round(g, NAMES.slice(0, 4), {
    B: { "fake-love": "C", vote: "A" },
    C: { vote: "A" },
    D: { vote: "A" },
  });
  // In the day's announcement nothing of it shows; the end screen has every log.
  assertEquals(g.stage, { kind: "announce", day: 1 });
  g = afterAnnounce(g);
  // A pause first: the result is opened on purpose.
  assertEquals(g.stage, { kind: "decided" });
  g = showResult(g);
  assertEquals(g.stage, { kind: "over" });
  const all = tableLogs(g).map(describeLog);
  assert(all.includes("B が A を求婚 → 恋人成立"), all.join(" / "));
  assert(all.includes("B が C を偽求婚"), all.join(" / "));
});

Deno.test("a game survives being saved and read back", () => {
  let g = start(["wolf", "seer", "villager"]);
  g = round(g, ["A", "B", "C"]);
  const back = JSON.parse(JSON.stringify(g));
  assert(isPassGame(back));
  assertEquals(round(afterAnnounce(back), ["A", "B", "C"]).stage, {
    kind: "discuss",
  });
  assert(!isPassGame({ room: {}, order: [], stage: {} }));
});

Deno.test("one name per role", () => {
  assertThrows(() =>
    startGame({ names: ["A"], roles: ["wolf", "seer"] }, engine)
  );
  assertThrows(() =>
    startGame({ names: ["A", "A"], roles: ["wolf", "seer"] }, engine)
  );
});
