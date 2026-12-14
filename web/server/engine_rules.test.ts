/**
 * The rules of docs/CORE_SPEC.md, one situation at a time, on the real wasm engine. Needs
 * `deno task wasm` first. (`engine_regression.test.ts` covers breadth; this says what is meant.)
 */

import { assert, assertEquals, assertThrows } from "@std/assert";

import type { Action, Log, RoleType, Today, Village } from "../client/jinro.ts";
import { loadEngine } from "./engine_games.ts";

const engine = await loadEngine();

type Act = [actor: number, actionType: Action["actionType"], target: number];

/** A village of `roles` (creature `n` is `c{n}`), played through `days` of actions. */
function play(roles: RoleType[], ...days: Act[][]) {
  let [village, today]: [Village, Today] = engine.createVillage(
    roles.map((roleType) => ({ roleType, opts: [] })),
    { vote: { tag: "public" } },
  );
  let deads: string[] = [];
  for (const acts of days) {
    let result;
    [result, village, today] = engine.processDay(
      village,
      acts.map(([a, actionType, t]) => ({
        actor: `c${a}`,
        actionType,
        target: `c${t}`,
      })),
    );
    deads = result.deads;
  }
  const logs = village.days.flatMap((d) => d.logs);
  const status = (n: number) => today.creatureStatuses[n - 1];
  return {
    village,
    today,
    deads,
    logs,
    last: village.days.at(-1)?.logs ?? [],
    alive: (n: number) => !status(n).causeOfDeath,
    /** What creature `n` sees. */
    seen: (n: number): Log[] =>
      logs.filter((l) => status(n).logIds.includes(l.id)),
    targets: (n: number, actionType: string) =>
      status(n).availableActions.find((a) => a.actionType === actionType)
        ?.targets,
  };
}

const find = (logs: Log[], actionType: string, tag: string) =>
  logs.find((l) => l.actionType === actionType && l.logResult?.tag === tag);

Deno.test("the madman is a human: not a wolf to the seer or the medium, counted as human", () => {
  // c1 wolf, c2 madman, c3 seer, c4 medium, c5 villager
  const roles: RoleType[] = ["wolf", "madman", "seer", "medium", "villager"];
  const g = play(roles, [[3, "divine", 2]], [
    [1, "vote", 2],
    [3, "vote", 2],
    [4, "vote", 2],
  ]);
  assertEquals(g.seen(3)[0].logResult, { tag: "non-wolf" });
  assertEquals(find(g.seen(4), "medium", "non-wolf")?.target, "c2");
  // The wolves may bite the madman.
  assert(play(roles).targets(1, "bite") === undefined);
  assertEquals(play(roles, []).targets(1, "bite"), ["c2", "c3", "c4", "c5"]);
  // Wolf executed, madman alive: no wolf is left, the village wins.
  assertEquals(
    play(roles, [], [[2, "vote", 1], [3, "vote", 1], [4, "vote", 1]]).today
      .winner,
    "villagers",
  );
  // One wolf against madman and villager: 1 wolf, 2 humans — the game goes on.
  assertEquals(play(["wolf", "madman", "villager"]).today.winner, undefined);
});

Deno.test("a couple dies together, whoever proposed", () => {
  // c1 wolf, c2 lover, c3 villager (loved), c4..c6 villagers
  const roles: RoleType[] = [
    "wolf",
    "lover",
    "villager",
    "villager",
    "villager",
    "villager",
  ];
  // The lover is bitten: the loved one follows.
  const a = play(roles, [], [[2, "love", 3], [1, "bite", 2]]);
  assertEquals(a.deads.sort(), ["c2", "c3"]);
  // The loved one is executed: the lover follows, on the same day.
  const b = play(roles, [], [
    [2, "love", 3],
    [4, "vote", 3],
    [5, "vote", 3],
  ]);
  assertEquals(b.deads.sort(), ["c2", "c3"]);
  // A fake proposal binds nobody.
  const c = play(
    ["wolf", "bitch", "villager", "villager", "villager", "villager"],
    [],
    [[2, "love", 3], [2, "fake-love", 4]],
    [[1, "bite", 4]],
  );
  assertEquals(c.deads, ["c4"]);
  // …though its target was shown a proposal like any other.
  assertEquals(c.seen(4).filter((l) => l.actionType === "love").length, 1);
  assertEquals(c.seen(3).filter((l) => l.actionType === "love").length, 1);
});

Deno.test("who wins: a surviving couple, then a surviving hamster, then the head count", () => {
  // c1 wolf, c2 lover, c3 villager, c4 hamster, c5 villager
  const roles: RoleType[] = [
    "wolf",
    "lover",
    "villager",
    "hamster",
    "villager",
  ];
  const votes: Act[] = [[2, "vote", 1], [3, "vote", 1], [5, "vote", 1]];
  // The wolf is executed with the couple alive: the lovers win, hamster or not.
  assertEquals(
    play(roles, [], [[2, "love", 3], ...votes]).today.winner,
    "lovers",
  );
  // No couple: the hamster takes it.
  assertEquals(
    play(["wolf", "villager", "villager", "hamster", "villager"], [], votes)
      .today.winner,
    "hamsters",
  );
  // The hamster is not counted: 1 wolf, 1 human and a hamster is over (for the hamster).
  assertEquals(play(["wolf", "villager", "hamster"]).today.winner, "hamsters");
  // The lover and the bitch are humans in the count: 1 wolf, 2 of them — not over.
  assertEquals(play(["wolf", "lover", "bitch"]).today.winner, undefined);
  // A wolf loved by the lover still counts as a wolf; alive together at the end, the lovers win.
  assertEquals(
    play(["wolf", "lover", "villager", "villager"], [], [
      [2, "love", 1],
      [1, "bite", 3],
      [1, "vote", 4],
      [2, "vote", 4],
    ]).today.winner,
    "lovers",
  );
});

Deno.test("a bite that kills nobody just fails, and the wolves are not told why", () => {
  // c1 wolf, c2 bodyguard, c3 hamster, c4 villager, c5 villager
  const roles: RoleType[] = [
    "wolf",
    "bodyguard",
    "hamster",
    "villager",
    "villager",
  ];
  const guarded = play(roles, [], [[1, "bite", 4], [2, "guard", 4]]);
  assertEquals(guarded.deads, []);
  const hamster = play(roles, [], [[1, "bite", 3]]);
  assertEquals(hamster.deads, []);
  const strip = (l: Log) => ({ ...l, target: undefined, id: undefined });
  assertEquals(
    guarded.seen(1).filter((l) => l.actionType === "bite").map(strip),
    hamster.seen(1).filter((l) => l.actionType === "bite").map(strip),
  );
  assertEquals(find(guarded.seen(1), "bite", "failed")?.target, "c4");
  // Why it failed on the hamster is told after the game.
  assertEquals(
    find(hamster.last, "bite", "survived")?.receivers.tag,
    "afterall",
  );
  // Nobody may guard themselves.
  assertEquals(play(roles, []).targets(2, "guard"), ["c1", "c3", "c4", "c5"]);
});

Deno.test("the execution comes first: the bite on the executed fails, the executed do nothing at night", () => {
  // c1 wolf, c2 seer, c3 villager, c4 villager, c5 villager, c6 wolf
  const roles: RoleType[] = [
    "wolf",
    "seer",
    "villager",
    "villager",
    "villager",
    "wolf",
  ];
  const g = play(roles, [], [
    [2, "vote", 3],
    [4, "vote", 3],
    [5, "vote", 3],
    [1, "bite", 3],
  ]);
  assertEquals(g.deads, ["c3"]);
  assertEquals(g.today.creatureStatuses[2].causeOfDeath, "executed");
  assertEquals(find(g.seen(1), "bite", "failed")?.target, "c3");
  // The pack shares the result.
  assertEquals(find(g.seen(6), "bite", "failed")?.target, "c3");
  // An executed wolf's bite does not happen (the other wolf did not bite).
  const h = play(roles, [], [
    [2, "vote", 1],
    [3, "vote", 1],
    [4, "vote", 1],
    [1, "bite", 5],
    [2, "divine", 1],
  ]);
  assertEquals(h.deads, ["c1"]);
  assert(!h.last.some((l) => l.actionType === "bite"));
  // Divining the executed works as on anyone else.
  assertEquals(find(h.seen(2), "divine", "wolf")?.target, "c1");
});

Deno.test("the game is judged after the execution: once decided, there is no night", () => {
  // The last wolf is executed: the day ends there, and the seer's divination never happens.
  const g = play(["wolf", "seer", "hamster", "villager", "villager"], [], [
    [2, "vote", 1],
    [3, "vote", 1],
    [4, "vote", 1],
    [2, "divine", 3],
  ]);
  assertEquals(g.deads, ["c1"]);
  assert(!g.last.some((l) => l.actionType === "divine"));
  assertEquals(g.today.winner, "hamsters");
  // Two wolves, three humans; a human is executed: 2 against 2, the wolves have it, and the
  // couple is not bitten apart that night.
  const h = play(["wolf", "wolf", "lover", "villager", "villager"], [], [
    [3, "love", 4],
    [1, "vote", 5],
    [2, "vote", 5],
    [1, "bite", 4],
    [2, "bite", 4],
  ]);
  assertEquals(h.deads, ["c5"]);
  assertEquals(h.today.winner, "lovers");
  // Not decided by the execution: the night happens.
  const n = play(["wolf", ...Array<RoleType>(5).fill("villager")], [], [
    [2, "vote", 3],
    [4, "vote", 3],
    [1, "bite", 5],
  ]);
  assertEquals(n.deads.sort(), ["c3", "c5"]);
});

Deno.test("the winner is a report: the view stays in-game, and the game master may carry on", () => {
  // Opening the logs at the end is the game master's part: the engine's view does not change.
  const g = play(["wolf", "seer", "villager", "villager"], [[2, "divine", 1]], [
    [2, "vote", 1],
    [3, "vote", 1],
  ]);
  assertEquals(g.today.winner, "villagers");
  assert(!g.seen(3).some((l) => l.actionType === "divine"));

  // c1, c2 wolves, c3 lover, c4 villager (loved), c5 villager. c5 is executed: 2 against 2.
  const roles: RoleType[] = ["wolf", "wolf", "lover", "villager", "villager"];
  const [created] = engine.createVillage(
    roles.map((roleType) => ({ roleType, opts: [] })),
    { vote: { tag: "public" } },
  );
  const day1 = engine.processDay(created, [])[1];
  const actions = [
    { actor: "c3", actionType: "love", target: "c4" },
    { actor: "c1", actionType: "vote", target: "c5" },
    { actor: "c2", actionType: "vote", target: "c5" },
    { actor: "c1", actionType: "bite", target: "c3" },
    { actor: "c2", actionType: "bite", target: "c3" },
  ] as const;
  // Decided at dusk, for the couple: no night.
  const [stopped, , today] = engine.processDay(day1, [...actions]);
  assertEquals(stopped.deads, ["c5"]);
  assertEquals(today.winner, "lovers");
  // The game master carries on: the night happens, and the judgement after it is another.
  const [went, next, after] = engine.processDay(day1, [
    ...actions,
    { actionType: "continue" },
  ]);
  assertEquals(went.deads.sort(), ["c3", "c4", "c5"]);
  assertEquals(after.winner, "wolves");
  assertEquals(next.days.at(-1)!.actions.at(-1), { actionType: "continue" });

  // With no wolf left there is no night to have, whatever the game master says.
  const [created2] = engine.createVillage(
    (["wolf", "seer", "hamster", "villager", "villager"] as const).map((
      roleType,
    ) => ({ roleType, opts: [] })),
    { vote: { tag: "public" } },
  );
  const [end] = engine.processDay(engine.processDay(created2, [])[1], [
    { actor: "c2", actionType: "vote", target: "c1" },
    { actor: "c4", actionType: "vote", target: "c1" },
    { actor: "c2", actionType: "divine", target: "c3" },
    { actionType: "continue" },
  ]);
  assertEquals(end.deads, ["c1"]);
  // Only the system may say it, and it takes no target.
  assertThrows(
    () => engine.processDay(day1, [{ actionType: "continue", target: "c1" }]),
    Error,
    "invalid action: continue by the system on c1",
  );
});

Deno.test("a proposal is due on day 1; anyone may leave the game", () => {
  // c1 wolf, c2 lover, c3 villager, c4 villager, c5 medium, c6 villager
  const roles: RoleType[] = [
    "wolf",
    "lover",
    "villager",
    "villager",
    "medium",
    "villager",
  ];
  assertThrows(
    () => play(roles, [], [[3, "vote", 1]]),
    Error,
    "invalid action: love by c2: it is required today",
  );
  // Leaving on day 0: announced as a suicide, and a proposal is no longer due from the dead.
  const g = play(roles, [[2, "suicide", 2]], []);
  assertEquals(g.deads, []);
  assertEquals(
    find(g.village.days[0].logs, "suicide", "dead")?.receivers.tag,
    "all",
  );
  assertEquals(g.today.creatureStatuses[1].causeOfDeath, "found-dead");
  // Whoever leaves takes their partner along; their vote does not count, and votes for them
  // are lost — c4 is executed with one vote, though c3 had two.
  const h = play(roles, [], [
    [2, "love", 3],
    [3, "suicide", 3],
    [3, "vote", 4],
    [1, "vote", 4],
    [4, "vote", 3],
    [6, "vote", 3],
  ]);
  assertEquals(h.deads.sort(), ["c2", "c3", "c4"]);
  assertEquals(find(h.seen(5), "medium", "non-wolf")?.target, "c4");
  // Only oneself.
  assertThrows(
    () => play(roles, [[1, "suicide", 2]]),
    Error,
    "that is not one of its targets",
  );
});

Deno.test("every proposal binds, in any order: those tied together die together", () => {
  // c1 wolf, c2 lover, c3 lover, c4 villager (proposed to by both), c5..c8 villagers
  const roles: RoleType[] = [
    "wolf",
    "lover",
    "lover",
    ...Array<RoleType>(5).fill("villager"),
  ];
  // Whichever of the three dies, and whichever proposal came first, all three go.
  for (
    const loves of [[[2, "love", 4], [3, "love", 4]], [[3, "love", 4], [
      2,
      "love",
      4,
    ]]] as Act[][]
  ) {
    for (const bitten of [2, 3, 4]) {
      const g = play(roles, [], [...loves, [1, "bite", bitten]]);
      assertEquals(g.deads.sort(), ["c2", "c3", "c4"]);
    }
  }
  // A chain: c2 proposes to c3, c3 to c4. The ends are tied through the middle.
  for (const bitten of [2, 3, 4]) {
    const g = play(roles, [], [[2, "love", 3], [3, "love", 4], [
      1,
      "bite",
      bitten,
    ]]);
    assertEquals(g.deads.sort(), ["c2", "c3", "c4"]);
  }
  // Two separate couples stay separate, and one of them alive at the end is enough.
  const g = play(roles, [], [
    [2, "love", 4],
    [3, "love", 5],
    [1, "bite", 5],
    [6, "vote", 1],
    [7, "vote", 1],
    [8, "vote", 1],
  ]);
  // The wolf is executed first: the game is over before the night, both couples alive.
  assertEquals(g.deads, ["c1"]);
  assertEquals(g.today.winner, "lovers");
  const h = play(roles, [], [[2, "love", 4], [3, "love", 5], [1, "bite", 5]]);
  assertEquals(h.deads.sort(), ["c3", "c5"]);
  assert(h.alive(2) && h.alive(4));
});

Deno.test("a chain of couples can take everyone in one night; then nobody wins", () => {
  // c1 wolf, c2 lover (loves the wolf), c3 lover (loves c2); the wolf bites its own partner.
  const g = play(["wolf", "lover", "lover"], [], [
    [2, "love", 1],
    [3, "love", 2],
    [1, "bite", 2],
  ]);
  assertEquals(g.deads.sort(), ["c1", "c2", "c3"]);
  assertEquals(g.today.winner, "nobody");
});

Deno.test("a village needs three creatures and a wolf", () => {
  assertThrows(
    () => play(["wolf", "villager"]),
    Error,
    "invalid village: it needs at least 3 creatures",
  );
  assertThrows(
    () => play(["seer", "villager", "villager"]),
    Error,
    "invalid village: it needs a wolf",
  );
});

Deno.test("the dead learn nothing", () => {
  // c1 wolf, c2 seer, c3 medium, c4 villager, c5 villager, c6 villager
  const roles: RoleType[] = [
    "wolf",
    "seer",
    "medium",
    "villager",
    "villager",
    "villager",
  ];
  const g = play(roles, [], [
    [2, "divine", 1],
    [1, "bite", 2],
    [4, "vote", 5],
    [6, "vote", 5],
  ]);
  assertEquals(g.deads.sort(), ["c2", "c5"]);
  // The divination happened (the game master has it) but the bitten seer does not see it.
  assertEquals(find(g.last, "divine", "wolf")?.target, "c1");
  assert(!g.seen(2).some((l) => l.actionType === "divine"));
  // The medium lived, and knows.
  assertEquals(find(g.seen(3), "medium", "non-wolf")?.target, "c5");
});

Deno.test("the pack bites one creature a night; every bodyguard counts", () => {
  // c1..c3 wolves, c4, c5 bodyguards, c6..c10 villagers
  const roles: RoleType[] = [
    "wolf",
    "wolf",
    "wolf",
    "bodyguard",
    "bodyguard",
    ...Array<RoleType>(8).fill("villager"),
  ];
  // Two wolves choose c7, one (first) chooses c6: c7 it is.
  const g = play(roles, [], [[1, "bite", 6], [2, "bite", 7], [3, "bite", 7]]);
  assertEquals(g.deads, ["c7"]);
  // A tie bites nobody (the game master may break it: see engine_scenarios.test.ts).
  assertEquals(
    play(roles, [], [[1, "bite", 6], [2, "bite", 7]]).deads,
    [],
  );
  // Both guards hold, whichever was given first.
  for (const t of [6, 7]) {
    assertEquals(
      play(roles, [], [[4, "guard", 6], [5, "guard", 7], [1, "bite", t]]).deads,
      [],
    );
  }
});

Deno.test("actions are validated before anything is processed", () => {
  const roles: RoleType[] = [
    "wolf",
    "seer",
    "villager",
    "villager",
    "villager",
  ];
  const refused = (message: string, ...days: Act[][]) =>
    assertThrows(() => play(roles, ...days), Error, message);
  refused("invalid action: vote by c1 on c2: the actor cannot do that today", [
    [1, "vote", 2],
  ]);
  refused(
    "invalid action: bite by c2 on c3: the actor cannot do that today",
    [],
    [
      [2, "bite", 3],
    ],
  );
  refused(
    "invalid action: vote by c3 on c3: that is not one of its targets",
    [],
    [
      [3, "vote", 3],
    ],
  );
  refused(
    "invalid action: bite by c1 on c1: that is not one of its targets",
    [],
    [
      [1, "bite", 1],
    ],
  );
  refused("invalid action: vote by c3 on c4: it is given twice", [], [
    [3, "vote", 1],
    [3, "vote", 4],
  ]);
  const [village] = engine.createVillage(
    roles.map((roleType) => ({ roleType, opts: [] })),
    { vote: { tag: "public" } },
  );
  assertThrows(
    () => engine.processDay(village, [{ actor: "c2", actionType: "divine" }]),
    Error,
    "invalid action: divine by c2: it needs a target",
  );
  // The system's vote and bite are checked too: a day with a vote, a living target, no wolf.
  for (
    const [system, message] of [
      [{ actionType: "vote", target: "c2" }, "the actor cannot do that today"],
      [{ actionType: "bite", target: "c1" }, "that is not one of its targets"],
    ] as const
  ) {
    const day1 = engine.processDay(village, [])[1];
    assertThrows(
      () =>
        engine.processDay(system.actionType === "vote" ? village : day1, [
          system,
        ]),
      Error,
      `invalid action: ${system.actionType} by the system on ${system.target}: ${message}`,
    );
  }
  // A dead target is refused; a dead actor's action is dropped, as before.
  const dead: Act[][] = [[], [[1, "bite", 3]]];
  refused("that is not one of its targets", ...dead, [[4, "vote", 3]]);
  const g = play(roles, ...dead, [[3, "vote", 2], [4, "vote", 1]]);
  assertEquals(g.village.days.at(-1)!.actions, [
    { actor: "c4", actionType: "vote", target: "c1" },
  ]);
  assertEquals(g.deads, ["c1"]);
});
