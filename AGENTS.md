# Jinro - Werewolf Game Engine

## Project Overview

A monorepo for a werewolf (人狼) game engine. The rules are written in Lean, proved in Lean, and compiled to WasmGC by our own backend (`lean-engine/WasmGC/`, no Lean C runtime), with bindings for JavaScript, Ruby, etc.

## Architecture

```
jinro/
├── docs/CORE_SPEC.md   # rule specification
├── lean-engine/     # the engine, in Lean; compiled to a WasmGC module: run(JSON string) -> JSON string
│   ├── Jinro/Engine.lean    # the rules
│   ├── Jinro/Wire.lean      # the JSON protocol (`run` is the module's export)
│   ├── Jinro/Proofs.lean    # theorems about Engine (checked on every build)
│   ├── WasmGC/Emit.lean     # the backend: Lean IR -> WasmGC text (`lake exe emitwasm`)
│   ├── WasmGC/strings.wat   # its hand-written runtime for String, Int, ByteArray
│   └── SIZE.md              # where the bytes go
├── research/wasmgc/ # how the backend came about: demos, the List Nat boundary, notes (see its README)
├── mise.toml        # tools (Deno, elan, wasm-tools) and the full build task
├── cloudflare.config.ts  # the `jinro` Worker (deployed by .github/workflows/cloudflare.yml)
├── web/             # Web app (Deno + Remix v3, from kuboon/deno-remix-tmpl)
│   ├── client/      # pages / islands; /wasm is the engine playground
│   └── server/      # router, API (incl. the room API in game/), Cloudflare Worker
├── bindings/
│   ├── js/         # JavaScript/TypeScript bindings
│   ├── python/     # Python bindings
│   └── ruby/       # Ruby bindings
```

## Core Module (Lean/WASM)

### Role System

Implemented roles:
- `villager` : 村人 (1日目以降投票のみ)
- `seer` :  占師 (0日目夜から占う。結果は人狼かどうか)
- `medium` : 霊媒師 (その日に投票で処刑された人物の人狼判定を知る)
- `bodyguard` : ボディーガード (自分以外を護衛)
- `wolf` : 人狼 (襲撃。群れで1晩に1人)
- `madman`: 狂人 (人狼チームの人間。占い、霊媒では人狼ではない、人数は人間として数える)
- `hamster`: ハムスター人間 (噛まれても死なない、占われると死体になる、人数に数えない)
- `lover` : 恋人 (自分以外の1人に求婚し、2人で恋人チームを形成する)
- `bitch` : 悪女 (恋人の亜種)

### 勝利条件
詳細と解決順は `docs/CORE_SPEC.md` (これが正)。

- ゲーム終了: 生存人狼がゼロ、または 生存人狼数 >= 生存している人間の数
  (人間 = 人狼でもハムスターでもない者。狂人、恋人、悪女も人間)
- 終了時、上から順に
  - 恋人が揃って生存していたら恋人陣営勝利
  - ハムスターが生存していればハムスター陣営勝利
  - 人狼がゼロなら村チーム勝利、そうでなければ人狼、狂人勝利
- 未決定: 恋狼 (求婚された人狼) を人狼として数えるか、恋狼の生存中は続行するか
  (今は数える、続行しない)

### Core Functions

```
type CreatureId = string
type LogId = string
enum Role
enum ActionType
enum Team
enum ActionResult {
  Wolf
  NonWolf
}
enum CauseOfDeath {
  Executed
  FoundDead
}

type Rule
type Creature {
  id: CreatureId
  role: Role
}
type Village {
  rule: Rule
  creatures: Array[Creature]
  days: Array[Day]
}
type Day {
  day_number: Int
  actions: Array[Action]
  logs: Array[Log]
}
type Action {
  actor: CreatureId
  action_type: ActionType
  target: Option[CreatureId]
}
type PossibleAction {
  action_type:
  targets: List[CreatureId]
}
type Log {
  id: LogId
  receivers: Array[CreatureId] | "all" | "afterall"
  action_type: ActionType
  actor: Option[CreatureId]
  target: Option[CreatureId]
  result: Option[ActionResult]
}

// 村作成。 CreatureId 発行 (days: [])、 0日目の Today 返却
fn create_village(roles: Array[Role], rule: Rule) -> (Village, Today)

// 翌日の情報を取得 (生存者一覧、実行可能なアクション、閲覧可能なログ)
type CreatureStatus {
  creature_id: CreatureId
  possible_actions: List[PossibleAction]
  cause_of_death: Option[CauseOfDeath]
  log_ids: Array[LogId]
}
type Today {
  day_number: Int
  winner: Option[Team] // ゲーム終了時に勝者が入る
  creature_statuses: Array[CreatureStatus]
}

// アクション実行 (先に全アクションを検査し、不正が1つでもあればエラー)
fn process_day(village: Village, actions: Array[Action]) -> (Village, Array[Log], Today)

```

### Example Flow
```psudo
rule = { vote: "public" }
roles = [
  { role_type: Villager, metadata: {} },
  { role_type: Wolf, metadata: {} },
  { role_type: Seer, metadata: {} }
]
village, today = create_village(roles, rule)
while(today.winner is null){
  actions = []
  today.creature_statuses.each {|status|
    status.possible_actions.each {|possible_action|
      target = await ask(possible_action)
      actions.add (
        actor: status.creature_id,
        action_type: possible_action.action_type,
        target
      )
    }
  }
  village, logs, today = process_day(village, actions)
  display(logs)
}
```

## Bindings

### JavaScript (TypeScript)
- publish to jsr
- Package name: `@kuboon/jinro`
- Export TypeScript types matching core types

### Ruby
- Gem Package name: `jinro`
- Use https://github.com/wasmerio/wasmer-ruby

## Web (`web/`)

- Derived from https://github.com/kuboon/deno-remix-tmpl; the template's
  server side and sample features are kept as-is for now.
- `deno task wasm` builds `lean-engine/` (needs elan and wasm-tools: `mise
  install` sets up both — elan through mise, Lean through elan) into
  `web/client/static/jinro/jinro.wasm` (generated, git-ignored); run it before
  `deno task test`, `deno task dev` or `deno task build`. Size breakdown:
  `lean-engine/SIZE.md` (~121 KB raw, ~34 KB brotli; proofs add nothing).
- `web/client/jinro.ts` instantiates it once and calls `run(request)`: a JSON
  string in, a JSON string out. Strings cross through the JS String Builtins,
  or JS stand-ins where those are missing, so only WasmGC is required. The wire
  format is `lean-engine/Jinro/Wire.lean`; the TypeScript types mirror it.
- `web/server/engine_regression.test.ts` replays 40 seeded random games
  (`engine_games.ts`) and compares each response's hash with
  `engine_games.fixture.json`. A rules change that alters answers must
  regenerate it on purpose (see `engine_games.ts`).
- `web/server/engine_rules.test.ts` plays the rules of `docs/CORE_SPEC.md` one situation at a
  time (the madman as a human, couples, who wins, a failed bite, the execution before the night,
  the dead learning nothing, the pack's one bite, validation).
- `web/server/engine_protocol.test.ts` checks the exact response text for
  malformed, non-ASCII and other off-path requests against
  `engine_protocol.fixture.json` (recorded from the former Lasm build).
- Landing pages: `/` offers three ways in — `/friends` (play with friends; the
  `/play` screens drawn from the islands' own styles), `/ai` (planned AI play)
  and `/dev` (the engine's interface). They are `bare` pages with their own
  header and footer and their own light palette (`web/client/landing/`), link
  the M PLUS Rounded 1c web font, ship no JavaScript, and send rule details to
  https://jinro-rule.kbn.one/.
- `/wasm` (`web/client/pages/wasm.tsx`, `islands/jinro_demo.tsx`) lets you
  create a village and step through days on the real wasm component.
- Playing for real (`/play`): `web/server/game/` (rooms as pure `Room → Room`
  steps, `room.ts`; one `@kuboon/kv` entry per room with optimistic retries,
  `store.ts` — Turso when `TURSO_DATABASE_URL` is set, memory otherwise; keys,
  `keys.ts`; the wasm engine on the server, `engine.ts`) behind
  `/api/rooms/*` (`controllers/api/rooms.ts`; JSON types in
  `web/client/play/types.ts`). Creating a room gives `roomId` + `roomKey`,
  joining gives `playId` + `playKey`; keys are `Authorization: Bearer`, stored
  only as SHA-256. No clock on the server: the owner's `go` starts the game,
  then ends each day with the actions submitted so far. House rules the
  engine leaves open are room `options` (`firstDivine`: `free` / `random`,
  `consecutiveGuard`), applied in `room.ts`. Pages (`/play`,
  `/play/owner`, `/play/join`, `/play/me`) carry ids and keys in the URL
  fragment and poll; a player's page shows only their own view and gives the
  agent instructions (`play/instructions.ts`) to copy. The pages need the API
  (local `deno task dev`, or the Cloudflare Worker, which gets `jinro.wasm` as a
  bundled module via `cf_build.ts`); on a static copy they point to the Worker.
- Deploys: `.github/workflows/cloudflare.yml` deploys the
  `jinro` Worker (https://jinro.kuboon.workers.dev, static assets + `/api/*`)
  on every push to main; GitHub Pages is no longer updated (the last published
  copy stays until Pages is turned off in the repository settings). It needs the repo secrets `CLOUDFLARE_API_TOKEN` and
  `TURSO_AUTH_TOKEN` (rooms live in the `jinro` Turso database;
  `RP_SIGNING_KEY_JWK` is generated on the first deploy by `cf_secrets.ts`). Tests: `web/server/rooms.test.ts`, `web/tests/rooms_turso.test.ts`.

## Development Flow

1. Change the rules in `lean-engine/Jinro/Engine.lean` (`cd lean-engine && lake build` checks it and the proofs quickly with a local Lean 4.35.0)
2. State and prove properties in `lean-engine/Jinro/Proofs.lean`
3. Build WASM: `deno task wasm` (`lake build`, `lake exe emitwasm`, `wasm-tools`)
4. Test: `deno task test` (regression fixture, protocol tests), and the `/wasm` page
5. Implement bindings for each language (same JSON protocol; the host needs WasmGC)
6. Write tests for bindings
7. CI/CD for automated build, publish

## References

- Existing TypeScript implementation: https://github.com/kuboon/jinro.ts
- Lasm (Lean 4 -> WebAssembly through Lean's C runtime; the engine's build until 2026-11-24): https://github.com/Millillion/lasm
- WebAssembly JS String Builtins: https://github.com/WebAssembly/js-string-builtins
