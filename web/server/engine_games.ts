/**
 * Seeded random games for regression-testing the engine.
 *
 * `playGame` drives an engine through one game — random role mix, legal actions, and now and
 * then one the UI would never offer (a dead actor, a wrong role, any target), which the engine
 * either drops (a dead actor) or refuses, in which case the day is played again without it — and
 * returns a SHA-256 of every response (canonical JSON, keys sorted; a refusal by its message). `engine_regression.test.ts` compares those against
 * `engine_games.fixture.json`.
 *
 * The fixture was recorded when the Lean engine replaced the Rust one, after 40 games had matched
 * between the two byte for byte, and re-recorded when the shuffle below changed. The WasmGC build
 * matched it when it replaced the Lasm build. It was re-recorded for the rules of 2026-12
 * (docs/CORE_SPEC.md: validation, execution before the night, the pack's one bite, …).
 * Regenerate it only for an intended change of the rules:
 *
 *   deno run -R -W --allow-env=BASE_URL web/server/engine_games.ts
 */

import {
  type Action,
  compileEngine,
  type Engine,
  engineFrom,
  type Role,
  type RoleType,
  runFrom,
} from "../client/jinro.ts";

export const SEEDS = Array.from({ length: 40 }, (_, i) => i + 1);
export const FIXTURE = new URL("./engine_games.fixture.json", import.meta.url);

const ROLES: RoleType[] = [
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

/** mulberry32: small, seeded, good enough to vary games reproducibly. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** JSON with object keys sorted, so the hash does not depend on key order. */
function canonical(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(canonical).join(",")}]`;
  if (x && typeof x === "object") {
    return `{${
      Object.keys(x).sort().map((k) =>
        `${JSON.stringify(k)}:${canonical((x as Record<string, unknown>)[k])}`
      ).join(",")
    }}`;
  }
  return JSON.stringify(x);
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(
    new Uint8Array(digest),
    (b) => b.toString(16).padStart(2, "0"),
  )
    .join("");
}

/** Plays game `seed` (a create and 12 days) and hashes each response. */
export async function playGame(
  engine: Engine,
  seed: number,
): Promise<string[]> {
  const rand = rng(seed);
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)];
  const n = 3 + Math.floor(rand() * 8);
  const roles: Role[] = Array.from({ length: n }, (_, i) => ({
    // Always at least one wolf, so games tend to end.
    roleType: i === 0 ? "wolf" : pick(ROLES),
    opts: [],
  }));
  const hashes: string[] = [];
  let [village, today] = engine.createVillage(roles, {
    vote: { tag: "public" },
  });
  hashes.push(await sha256(canonical([village, today])));
  const ids = village.creatures.map((c) => c.id);
  for (let day = 0; day < 12; day++) {
    const actions: Action[] = [];
    for (const s of today.creatureStatuses) {
      for (const a of s.availableActions) {
        // A proposal is due on day 1; leaving the game is rare.
        const p = a.actionType === "love"
          ? 1
          : a.actionType === "suicide"
          ? 0.03
          : 0.85;
        if (a.targets.length && rand() < p) {
          actions.push({
            actor: s.id,
            actionType: a.actionType,
            target: pick(a.targets),
          });
        }
      }
    }
    const legal = actions.length;
    if (rand() < 0.4) {
      actions.push({
        actor: pick(ids),
        actionType: pick(
          [
            "vote",
            "bite",
            "divine",
            "guard",
            "love",
            "fake-love",
            "suicide",
          ] as const,
        ),
        target: rand() < 0.9 ? pick(ids) : undefined,
      });
    }
    const extra = actions[legal];
    // Shuffle, since order matters (the pack's tie-break, logs follow action order). Fisher–Yates,
    // not `sort(() => rand() - 0.5)`: with an inconsistent comparator the order is
    // implementation-defined, and V8 really does sort differently once the JIT optimizes it.
    for (let i = actions.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [actions[i], actions[j]] = [actions[j], actions[i]];
    }
    let result;
    try {
      [result, village, today] = engine.processDay(village, actions);
    } catch (e) {
      // Only the off-path action can be refused: record the refusal, play the day without it.
      if (!extra) throw e;
      hashes.push(await sha256(String(e instanceof Error ? e.message : e)));
      [result, village, today] = engine.processDay(
        village,
        actions.filter((a) => a !== extra),
      );
    }
    hashes.push(await sha256(canonical([result, village, today])));
  }
  return hashes;
}

const WASM = new URL("../client/static/jinro/jinro.wasm", import.meta.url);

export async function loadEngine(): Promise<Engine> {
  return engineFrom(await compileEngine(await Deno.readFile(WASM)));
}

/** The engine as text in, text out (`run`), for checking responses byte for byte. */
export async function loadRaw(): Promise<(request: string) => string> {
  return runFrom(await compileEngine(await Deno.readFile(WASM)));
}

if (import.meta.main) {
  const engine = await loadEngine();
  const fixture: Record<string, string[]> = {};
  for (const seed of SEEDS) fixture[seed] = await playGame(engine, seed);
  await Deno.writeTextFile(FIXTURE, JSON.stringify(fixture, null, 2) + "\n");
  console.log(`wrote ${FIXTURE.pathname}`);
}
