/**
 * The room API end to end, through the router: create, join, go, act, until somebody wins — and
 * that a player sees only what is theirs to see. Rooms live in memory here (no Turso in tests).
 * Needs `deno task wasm` first.
 */

import { assert, assertEquals } from "@std/assert";

import router from "./router.tsx";
import type {
  CreateRoomResponse,
  JoinResponse,
  OwnerView,
  PlayerView,
  RoomView,
} from "../client/play/types.ts";

const call = async (
  method: string,
  path: string,
  key?: string,
  body?: unknown,
) => {
  const headers: Record<string, string> = {};
  if (key) headers.authorization = `Bearer ${key}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await router.fetch(
    new Request(`http://x/api/rooms${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, body: await res.json() };
};

async function roomOf(roles: string[], options?: unknown) {
  const created = await call("POST", "", undefined, { roles, options });
  assertEquals(created.status, 201);
  return created.body as CreateRoomResponse;
}

async function seat(roomId: string, names: string[]) {
  const out: (JoinResponse & { name: string })[] = [];
  for (const name of names) {
    const r = await call("POST", `/${roomId}/players`, undefined, { name });
    assertEquals(r.status, 201, JSON.stringify(r.body));
    out.push({ ...(r.body as JoinResponse), name });
  }
  return out;
}

Deno.test("a whole game over the API, each player seeing only their own", async () => {
  const { roomId, roomKey } = await roomOf([
    "wolf",
    "seer",
    "villager",
    "villager",
  ]);
  const players = await seat(roomId, ["A", "B", "C", "D"]);

  // The room is public; the lobby knows no roles.
  const lobby = (await call("GET", `/${roomId}`)).body as RoomView;
  assertEquals(lobby.phase, "lobby");
  assertEquals(lobby.players.map((p) => p.name), ["A", "B", "C", "D"]);

  // Only the owner may go.
  assertEquals((await call("POST", `/${roomId}/go`)).status, 401);
  assertEquals(
    (await call("POST", `/${roomId}/go`, players[0].playKey)).status,
    401,
  );
  const started = await call("POST", `/${roomId}/go`, roomKey);
  assertEquals(started.status, 200, JSON.stringify(started.body));
  assertEquals((started.body as OwnerView).phase, "playing");
  assertEquals((started.body as OwnerView).dayNumber, 0);

  const view = async (i: number) => {
    const r = await call(
      "GET",
      `/${roomId}/players/${players[i].playId}`,
      players[i].playKey,
    );
    assertEquals(r.status, 200, JSON.stringify(r.body));
    return r.body as PlayerView;
  };
  // A player needs their own key; another's will not do.
  assertEquals(
    (await call(
      "GET",
      `/${roomId}/players/${players[0].playId}`,
      players[1].playKey,
    )).status,
    401,
  );

  const views = await Promise.all(players.map((_, i) => view(i)));
  const roleOf = (i: number) => views[i].you.role!;
  assertEquals(views.map((_, i) => roleOf(i)).sort(), [
    "seer",
    "villager",
    "villager",
    "wolf",
  ]);
  for (const v of views) {
    // Nobody's role but your own is in your view.
    assert(v.room.players.every((p) => p.role === undefined));
  }
  const wolf = views.findIndex((v) => v.you.role === "wolf");
  const seer = views.findIndex((v) => v.you.role === "seer");

  // Night 0: only the seer has something to do.
  assertEquals(views[seer].you.choices.map((c) => c.actionType), ["divine"]);
  assertEquals(views[wolf].you.choices, []);
  // A choice it does not have is refused.
  const bad = await call(
    "PUT",
    `/${roomId}/players/${players[wolf].playId}/actions`,
    players[wolf].playKey,
    { actions: [{ actionType: "bite", target: players[seer].playId }] },
  );
  assertEquals(bad.status, 400);
  const divined = await call(
    "PUT",
    `/${roomId}/players/${players[seer].playId}/actions`,
    players[seer].playKey,
    { actions: [{ actionType: "divine", target: players[wolf].playId }] },
  );
  assertEquals(divined.status, 200, JSON.stringify(divined.body));
  assertEquals((divined.body as PlayerView).you.submitted.length, 1);
  const owner = (await call("GET", `/${roomId}/owner`, roomKey))
    .body as OwnerView;
  assertEquals(owner.submitted, [players[seer].playId]);

  await call("POST", `/${roomId}/go`, roomKey);
  const seerAfter = await view(seer);
  const divine = seerAfter.you.logs.find((l) => l.actionType === "divine");
  assertEquals(divine?.target?.name, players[wolf].name);
  assertEquals(divine?.result, "wolf");
  // During the game nobody is told a team; a lone wolf has an empty pack.
  assertEquals(seerAfter.you.team, undefined);
  assertEquals((await view(wolf)).you.pack, []);
  assertEquals(seerAfter.you.pack, undefined);
  // The wolf does not see the seer's result.
  assert(!(await view(wolf)).you.logs.some((l) => l.actionType === "divine"));

  // Day 1: everyone votes the wolf out; the village wins.
  for (const [i, p] of players.entries()) {
    const target = i === wolf ? players[seer] : players[wolf];
    const r = await call(
      "PUT",
      `/${roomId}/players/${p.playId}/actions`,
      p.playKey,
      {
        actions: [{ actionType: "vote", target: target.playId }],
      },
    );
    assertEquals(r.status, 200, JSON.stringify(r.body));
  }
  const ended = (await call("POST", `/${roomId}/go`, roomKey))
    .body as OwnerView;
  assertEquals(ended.phase, "over");
  assertEquals(ended.winner, "villagers");
  // The vote was public: the room shows who voted for whom.
  assertEquals(
    ended.votes?.map((v) => [v.day, v.voter.name, v.target.name]).sort(),
    players.map((
      p,
      i,
    ) => [1, p.name, (i === wolf ? players[seer] : players[wolf]).name]).sort(),
  );
  // Once it is over, every log is open to everyone, and teams are shown.
  const wolfAfter = await view(wolf);
  assert(wolfAfter.you.logs.some((l) => l.actionType === "divine"));
  assertEquals(wolfAfter.you.team, "wolves");
  // Once it is over, everyone's role is public.
  assertEquals(ended.players[wolf].role, "wolf");
  assertEquals(ended.players[wolf].alive, false);
  assertEquals(ended.players[wolf].causeOfDeath, "executed");
  assertEquals((await call("POST", `/${roomId}/go`, roomKey)).status, 409);
});

Deno.test("room options: a random first divination, no guarding the same person twice", async () => {
  const { roomId, roomKey } = await roomOf(
    ["wolf", "seer", "bodyguard", "hamster", "villager", "villager"],
    { firstDivine: "random", consecutiveGuard: false },
  );
  const players = await seat(roomId, ["A", "B", "C", "D", "E", "F"]);
  const started = (await call("POST", `/${roomId}/go`, roomKey))
    .body as OwnerView;
  assertEquals(started.options, {
    firstDivine: "random",
    consecutiveGuard: false,
    lastCouple: false,
  });
  const view = async (i: number) =>
    (await call(
      "GET",
      `/${roomId}/players/${players[i].playId}`,
      players[i].playKey,
    )).body as PlayerView;
  const act = (i: number, actions: unknown) =>
    call(
      "PUT",
      `/${roomId}/players/${players[i].playId}/actions`,
      players[i].playKey,
      { actions },
    );
  const views = await Promise.all(players.map((_, i) => view(i)));
  const at = (role: string) => views.findIndex((v) => v.you.role === role);
  const seer = at("seer"), guard = at("bodyguard");

  // Night 0: the seer has nothing to choose, and choosing anyway is refused.
  assertEquals(views[seer].you.choices, []);
  assertEquals(
    (await act(seer, [{
      actionType: "divine",
      target: players[at("wolf")].playId,
    }])).status,
    400,
  );
  await call("POST", `/${roomId}/go`, roomKey);
  // The room divined a human for them: nobody died, and it is not the wolf or the hamster.
  const first = (await view(seer)).you.logs.find((l) =>
    l.actionType === "divine"
  );
  assertEquals(first?.result, "non-wolf");
  assert((await view(seer)).room.players.every((p) => p.alive));

  // Day 1: the bodyguard guards someone (never themselves)…
  const choices = (await view(guard)).you.choices.find((c) =>
    c.actionType === "guard"
  )!;
  assert(!choices.targets.some((t) => t.playId === players[guard].playId));
  const kept = choices.targets[0].playId;
  assertEquals(
    (await act(guard, [{ actionType: "guard", target: kept }])).status,
    200,
  );
  await call("POST", `/${roomId}/go`, roomKey);
  // …and on day 2 may not guard the same person again.
  const next = (await view(guard)).you.choices.find((c) =>
    c.actionType === "guard"
  )!;
  assert(!next.targets.some((t) => t.playId === kept));
  assertEquals(
    (await act(guard, [{ actionType: "guard", target: kept }])).status,
    400,
  );
  for (const options of [{ firstDivine: "dice" }, { consecutiveGuard: 1 }]) {
    assertEquals(
      (await call("POST", "", undefined, {
        roles: ["wolf", "seer", "villager"],
        options,
      })).status,
      400,
    );
  }
});

Deno.test("a lover's proposal is chosen for them on day 1, and can be changed but not withdrawn", async () => {
  const { roomId, roomKey } = await roomOf([
    "wolf",
    "lover",
    "villager",
    "villager",
    "villager",
  ]);
  const players = await seat(roomId, ["A", "B", "C", "D", "E"]);
  await call("POST", `/${roomId}/go`, roomKey);
  const view = async (i: number) =>
    (await call(
      "GET",
      `/${roomId}/players/${players[i].playId}`,
      players[i].playKey,
    )).body as PlayerView;
  const act = async (i: number, actions: unknown) =>
    (await call(
      "PUT",
      `/${roomId}/players/${players[i].playId}/actions`,
      players[i].playKey,
      { actions },
    )).body as PlayerView;
  const views = await Promise.all(players.map((_, i) => view(i)));
  const lover = views.findIndex((v) => v.you.role === "lover");
  // Nobody is offered a suicide.
  assert(
    views.every((v) => v.you.choices.every((c) => c.actionType !== "suicide")),
  );
  await call("POST", `/${roomId}/go`, roomKey);

  // Day 1 opens with a partner already chosen: someone else.
  const chosen = (await view(lover)).you.submitted;
  assertEquals(chosen.map((a) => a.actionType), ["love"]);
  assert(chosen[0].target !== players[lover].playId);
  // Voting without proposing keeps the proposal; so does withdrawing everything.
  const other = players.find((p, i) =>
    i !== lover && p.playId !== chosen[0].target
  )!;
  const voted = await act(lover, [{
    actionType: "vote",
    target: other.playId,
  }]);
  assertEquals(voted.you.submitted.map((a) => a.actionType).sort(), [
    "love",
    "vote",
  ]);
  assertEquals((await act(lover, [])).you.submitted, chosen);
  // A new proposal replaces it.
  const changed = await act(lover, [{
    actionType: "love",
    target: other.playId,
  }]);
  assertEquals(changed.you.submitted, [{
    actionType: "love",
    target: other.playId,
  }]);
  // The day goes through, and the two are a couple.
  const next = await call("POST", `/${roomId}/go`, roomKey);
  assertEquals(next.status, 200, JSON.stringify(next.body));
  assert(
    (await view(lover)).you.logs.some((l) =>
      l.actionType === "love" && l.target?.playId === other.playId
    ),
  );
});

Deno.test("room option lastCouple: with two couples and wolves alive, the game plays on", async () => {
  const roles = ["wolf", "wolf", "lover", "lover", "villager"];
  for (const lastCouple of [false, true]) {
    const { roomId, roomKey } = await roomOf(roles, { lastCouple });
    const players = await seat(roomId, ["A", "B", "C", "D", "E"]);
    await call("POST", `/${roomId}/go`, roomKey);
    const view = async (i: number) =>
      (await call(
        "GET",
        `/${roomId}/players/${players[i].playId}`,
        players[i].playKey,
      )).body as PlayerView;
    const act = async (i: number, actions: unknown) => {
      const r = await call(
        "PUT",
        `/${roomId}/players/${players[i].playId}/actions`,
        players[i].playKey,
        { actions },
      );
      assertEquals(r.status, 200, JSON.stringify(r.body));
    };
    const views = await Promise.all(players.map((_, i) => view(i)));
    const of = (role: string) =>
      views.flatMap((v, i) => v.you.role === role ? [i] : []);
    const [w1, w2] = of("wolf"), [l1, l2] = of("lover"), [v] = of("villager");
    const id = (i: number) => players[i].playId;
    await call("POST", `/${roomId}/go`, roomKey);

    // Day 1: each lover proposes to a wolf; the villager is executed; the wolves bite l2.
    // That leaves two wolves against two humans, and two couples.
    await act(l1, [{ actionType: "love", target: id(w1) }, {
      actionType: "vote",
      target: id(v),
    }]);
    await act(l2, [{ actionType: "love", target: id(w2) }, {
      actionType: "vote",
      target: id(v),
    }]);
    for (const w of [w1, w2]) {
      await act(w, [{ actionType: "bite", target: id(l2) }]);
    }
    const day1 = (await call("POST", `/${roomId}/go`, roomKey))
      .body as OwnerView;
    const dead = day1.players.filter((p) => p.alive === false).map((p) =>
      p.name
    ).sort();
    if (!lastCouple) {
      // Decided at dusk: the lovers have it, and there was no night.
      assertEquals(day1.phase, "over");
      assertEquals(day1.winner, "lovers");
      assertEquals(dead, [players[v].name]);
    } else {
      // The room played on into the night: l2 was bitten and took w2 along. One couple is
      // left, so now it is over.
      assertEquals(dead, [v, l2, w2].map((i) => players[i].name).sort());
      assertEquals(day1.phase, "over");
      assertEquals(day1.winner, "lovers");
      assertEquals(day1.options.lastCouple, true);
    }
  }
});

Deno.test("the lobby: a full room, a taken name, too early a go", async () => {
  const { roomId, roomKey } = await roomOf(["wolf", "villager", "villager"]);
  await seat(roomId, ["A", "Z"]);
  assertEquals(
    (await call("POST", `/${roomId}/players`, undefined, { name: "A" })).status,
    409,
  );
  const early = await call("POST", `/${roomId}/go`, roomKey);
  assertEquals(early.status, 409);
  assert(String(early.body.detail).includes("2 of 3"));
  await seat(roomId, ["B"]);
  assertEquals(
    (await call("POST", `/${roomId}/players`, undefined, { name: "C" })).status,
    409,
  );
});

Deno.test("bad requests are problems with a detail", async () => {
  for (
    const roles of [
      [],
      ["dragon"],
      "wolf",
      ["wolf", "seer"],
      ["seer", "villager", "villager"],
    ]
  ) {
    const r = await call("POST", "", undefined, { roles });
    assertEquals(r.status, 400);
    assert(typeof r.body.detail === "string");
  }
  assertEquals((await call("GET", "/nope")).status, 404);
  assertEquals(
    (await call("POST", "/nope/players", undefined, { name: "A" })).status,
    404,
  );
});
