/-!
# The jinro rule engine, in Lean

Written as ordinary Lean (arrays, folds, `filter`, `findSome?`): this is the code that runs (our
WasmGC backend, `WasmGC/Emit.lean`, compiles it to wasm) and the code the theorems in `Jinro.Proofs` are about. It started as a port
of an earlier Rust implementation and matched it response for response on 40 random games. The
rules have since moved on (`docs/CORE_SPEC.md` says what they are now);
`web/server/engine_games.fixture.json` records the current answers on such games.

Creatures are indices into `Village.roles`. The engine is stateless: a `Village` is the whole
history (roles + days), and everything else is derived from it.
-/

namespace Jinro

abbrev Cid := Nat

inductive Team where
  | villagers | wolves | lovers | hamsters
  /-- Not a team anyone is on: the "winner" of a game that ends with nobody alive. -/
  | nobody
  deriving BEq, DecidableEq, Repr, Inhabited

inductive RoleType where
  | villager | seer | bodyguard | wolf | madman | lover | bitch | medium | hamster
  deriving BEq, DecidableEq, Repr, Inhabited

inductive ActionType where
  | vote | bite | unknown | guard | divine | love | fakeLove | loversSuicide | medium
  | hamsterCurse
  /-- A vote of an earlier round, kept for the record only: it is never counted. -/
  | prevote
  /-- The game master's word (no actor, no target) that the day goes on into the night although
      the execution left the game decided. See `resolveDay`. -/
  | carryOn
  /-- Leaving the game by one's own hand: open to anyone alive, any day (a player who drops
      out). Also the cause of that death, which is announced as such. -/
  | suicide
  deriving BEq, DecidableEq, Repr, Inhabited

inductive CauseOfDeath where
  | executed | foundDead
  deriving BEq, DecidableEq, Repr, Inhabited

inductive LogResult where
  | dead | guarded | partnered | wolf | nonWolf | survived
  /-- A bite that killed nobody; the wolves are not told why. -/
  | failed
  deriving BEq, DecidableEq, Repr, Inhabited

inductive Receivers where
  /-- Visible to everyone during the game. -/
  | all
  /-- Visible to everyone once the game is over. -/
  | afterall
  /-- Visible only to the listed creatures. -/
  | only (rs : Array Cid)
  deriving BEq, Repr, Inhabited

structure Action where
  /-- `none` is the system: the game master's own vote or bite, to break a tie. -/
  actor : Option Cid
  actionType : ActionType
  target : Option Cid
  deriving BEq, Repr, Inhabited

structure Log where
  receivers : Receivers
  actionType : ActionType
  actor : Option Cid
  target : Option Cid
  result : Option LogResult
  deriving BEq, Repr, Inhabited

structure Day where
  actions : Array Action
  logs : Array Log
  deriving Repr, Inhabited

structure Village where
  roles : Array RoleType
  days : Array Day
  deriving Repr, Inhabited

structure AvailableAction where
  actionType : ActionType
  targets : Array Cid
  deriving Repr, Inhabited

/-- `village.days[day].logs[index]`. -/
structure LogRef where
  day : Nat
  index : Nat
  deriving Repr, Inhabited

structure CreatureStatus where
  role : RoleType
  team : Team
  availableActions : Array AvailableAction
  causeOfDeath : Option CauseOfDeath
  /-- Logs this creature is allowed to see right now. -/
  visibleLogs : Array LogRef
  deriving Repr, Inhabited

structure Today where
  dayNumber : Nat
  winner : Option Team
  creatureStatuses : Array CreatureStatus
  deriving Repr

structure Death where
  creature : Cid
  /-- True cause (vote, bite, loversSuicide, hamsterCurse). -/
  cause : ActionType
  deriving Repr, Inhabited

structure DayResult where
  voted : Option Cid
  /-- The candidates with the most votes, when they are several and so nobody is executed. -/
  tied : Array Cid
  /-- The candidates of a tied bite, when they are several and so nobody is bitten. -/
  biteTied : Array Cid
  deaths : Array Death
  logs : Array Log
  deriving Repr

/-! ## Roles -/

def teamOf : RoleType → Team
  | .wolf | .madman => .wolves
  | .lover | .bitch => .lovers
  -- The hamster has no base team: it is left out of the head count and wins on its own.
  | _ => .villagers

/-- A real wolf. The madman is on the wolves' team but is a human: the seer and the medium see
    "not a wolf", the wolves can bite them, and they count as a human when the game is decided. -/
def isWolf (v : Village) (c : Cid) : Bool :=
  v.roles[c]? == some .wolf

def isHamster (v : Village) (id : Cid) : Bool :=
  v.roles[id]? == some .hamster

def canDoAction (r : RoleType) (a : ActionType) (day : Nat) : Bool :=
  match a, r with
  | .vote, _ => day ≥ 1
  | .divine, .seer => true
  | .guard, .bodyguard => day ≥ 1
  | .bite, .wolf => day ≥ 1
  | .love, .lover | .love, .bitch => day == 1
  | .fakeLove, .bitch => day == 1
  | .suicide, _ => true
  | _, _ => false

/-! ## Life and death (derived from public logs) -/

def isDeadResult : Option LogResult → Bool
  | some .dead => true
  | _ => false

/-- A public (`all`) log saying `id` is dead. -/
def isPublicDeathOf (l : Log) (id : Cid) : Bool :=
  match l.receivers with
  | .all => isDeadResult l.result && l.target == some id
  | _ => false

/-- Public action type of the death of `id` (vote or unknown), if dead. -/
def publicDeath (v : Village) (id : Cid) : Option ActionType :=
  v.days.findSome? fun d => (d.logs.find? (isPublicDeathOf · id)).map (·.actionType)

def isAlive (v : Village) (id : Cid) : Bool :=
  (publicDeath v id).isNone

def causeOfDeath (v : Village) (id : Cid) : Option CauseOfDeath :=
  match publicDeath v id with
  | none => none
  | some .vote => some .executed
  | some _ => some .foundDead

def creatureIds (v : Village) : Array Cid :=
  Array.range v.roles.size

def aliveIds (v : Village) : Array Cid :=
  (creatureIds v).filter (isAlive v)

def aliveIdsExcept (v : Village) (except : Cid) : Array Cid :=
  (creatureIds v).filter fun c => c != except && isAlive v c

def aliveNonWolfIds (v : Village) : Array Cid :=
  (creatureIds v).filter fun c => isAlive v c && !isWolf v c

/-! ## Lovers -/

/-- A love log forms a partnership only if it is shared with both sides.
    (Fake love is shown to the target only, so it never forms one.) -/
def partnershipOfLog (l : Log) : Option (Cid × Cid) :=
  match l.actionType, l.result, l.actor, l.target, l.receivers with
  | .love, some .partnered, some a, some t, .only rs =>
    if rs.contains a && rs.contains t then some (a, t) else none
  | _, _, _, _, _ => none

def bondsLog (l : Log) (a b : Cid) : Bool :=
  match partnershipOfLog l with
  | some (x, y) => (x == a && y == b) || (x == b && y == a)
  | none => false

/-- `a` and `b` are bound to each other: one of them proposed to the other, today (`dayLogs`)
    or before. Every proposal binds, however many there are and in whatever order they came:
    someone proposed to twice is bound to both, and a lover who is proposed to is bound to that
    one and to their own choice. -/
def bonded (v : Village) (dayLogs : Array Log) (a b : Cid) : Bool :=
  dayLogs.any (bondsLog · a b) || v.days.any fun d => d.logs.any (bondsLog · a b)

/-- `c` is in some proposal, as the one who proposed or the one proposed to. -/
def hasBond (v : Village) (c : Cid) : Bool :=
  v.days.any fun d => d.logs.any fun l =>
    match partnershipOfLog l with
    | some (x, y) => x == c || y == c
    | none => false

/-! ## Available actions -/

def availableActions (v : Village) (id : Cid) (day : Nat) : Array AvailableAction :=
  match v.roles[id]? with
  | none => #[]
  | some r =>
    if !isAlive v id then #[] else
    let pushIf (out : Array AvailableAction) (a : ActionType) (targets : Array Cid) :=
      if canDoAction r a day then out.push ⟨a, targets⟩ else out
    let out := pushIf #[] .vote (aliveIdsExcept v id)
    let out := match r with
      | .seer => pushIf out .divine (aliveIdsExcept v id)
      | .bodyguard => pushIf out .guard (aliveIdsExcept v id)
      | .wolf => pushIf out .bite (aliveNonWolfIds v)
      | .lover => pushIf out .love (aliveIdsExcept v id)
      | .bitch => pushIf (pushIf out .love (aliveIdsExcept v id)) .fakeLove (aliveIdsExcept v id)
      | _ => out
    -- Suicide has one target: oneself.
    pushIf out .suicide #[id]

/-! ## Day resolution -/

/-- Accumulated effects while resolving one day. -/
structure DayState where
  logs : Array Log := #[]
  deaths : Array Death := #[]

def DayState.isDying (st : DayState) (id : Cid) : Bool :=
  st.deaths.any (·.creature == id)

def DayState.addDeath (st : DayState) (id : Cid) (cause : ActionType) : DayState :=
  if st.isDying id then st else { st with deaths := st.deaths.push ⟨id, cause⟩ }

def DayState.addLog (st : DayState) (l : Log) : DayState :=
  { st with logs := st.logs.push l }

def privateLog (actor : Cid) (a : ActionType) (target : Option Cid) (result : LogResult) : Log :=
  ⟨.only #[actor], a, some actor, target, some result⟩

def loveLog (actor target : Cid) (real : Bool) : Log :=
  ⟨.only (if real then #[actor, target] else #[target]), .love, some actor, some target,
    some .partnered⟩

/-- A proposal, real or fake. Resolved before anything else, so that today's couples already
    share today's deaths. -/
def resolveLove (v : Village) (st : DayState) (a : Action) : DayState :=
  match a.actor with
  | none => st
  | some actor =>
    match a.actionType, v.roles[actor]?, a.target with
    | .love, some .lover, some t | .love, some .bitch, some t => st.addLog (loveLog actor t true)
    | .fakeLove, some .bitch, some t => st.addLog (loveLog actor t false)
    | _, _, _ => st

/-- What the seer learns: a wolf or not, nothing more. -/
def divineResult (v : Village) (t : Cid) : LogResult :=
  if isWolf v t then .wolf else .nonWolf

/-- A seer's or a bodyguard's night. Divining someone executed today works as on anyone else. -/
def resolveNight (v : Village) (st : DayState) (a : Action) : DayState :=
  match a.actor with
  | none => st
  | some actor =>
    match a.actionType, v.roles[actor]?, a.target with
    | .divine, some .seer, some t =>
      let st := st.addLog (privateLog actor .divine (some t) (divineResult v t))
      if isHamster v t then st.addDeath t .hamsterCurse else st
    | .guard, some .bodyguard, some t => st.addLog (privateLog actor .guard (some t) .guarded)
    | _, _, _ => st

/-- Everyone guarded tonight: every bodyguard's guard counts. -/
def guardedIds (v : Village) (night : Array Action) : Array Cid :=
  night.filterMap fun a =>
    match a.actionType, a.actor.bind (v.roles[·]?), a.target with
    | .guard, some .bodyguard, some t => some t
    | _, _, _ => none

/-- The targets with the most of the actions `counted` picks out: one, several on a tie, or none
    when there is no such action. -/
def topTargets (actions : Array Action) (n : Nat) (counted : Action → Bool) : Array Cid :=
  let counts := actions.foldl (init := Array.replicate n 0) fun cs a =>
    match counted a, a.target with
    | true, some t => if t < n then cs.modify t (· + 1) else cs
    | _, _ => cs
  let mx := counts.foldl max 0
  if mx == 0 then #[] else (Array.range n).filter fun c => counts[c]! == mx

/-- The unique target with the most of the actions `counted` picks out (a tie gives nobody). -/
def plurality (actions : Array Action) (n : Nat) (counted : Action → Bool) : Option Cid :=
  let top := topTargets actions n counted
  if top.size == 1 then top[0]? else none

def isVote (a : Action) : Bool :=
  match a.actionType with
  | .vote => true
  | _ => false

/-- Executed creature: the unique target with the most votes (a tie executes nobody). The engine
    does not break ties: the game master can hold another round, or add a system vote. -/
def computeVoteDeath (actions : Array Action) (n : Nat) : Option Cid :=
  plurality actions n isVote

/-- The candidates of a tied vote; empty when somebody is executed or nobody was voted for. -/
def tiedVote (actions : Array Action) (n : Nat) : Array Cid :=
  let top := topTargets actions n isVote
  if top.size > 1 then top else #[]

def isBite (a : Action) : Bool :=
  match a.actionType with
  | .bite => true
  | _ => false

/-- A bite that counts: a wolf's, or the system's (no actor), added by the game master to break a
    tie. -/
def isWolfBite (v : Village) (a : Action) : Bool :=
  isBite a &&
    match a.actor with
    | none => true
    | some c => v.roles[c]? == some .wolf

/-- The pack bites one creature a night: the unique target most wolves chose (a tie bites
    nobody). -/
def computeBiteTarget (v : Village) (actions : Array Action) : Option Cid :=
  plurality actions v.roles.size (isWolfBite v)

/-- The candidates of a tied bite; empty when somebody is bitten or nobody was chosen. -/
def tiedBite (v : Village) (actions : Array Action) : Array Cid :=
  let top := topTargets actions v.roles.size (isWolfBite v)
  if top.size > 1 then top else #[]

/-- The pack's one bite, among the bites of the `night` (those of an executed wolf are not in
    it). It fails on someone already `gone` (executed, or dead with them), on a guarded creature
    and on a hamster; the wolves only learn that it failed. Its log goes to every wolf still
    there at night, in the name of the first wolf that chose the target (no actor if only the
    system did). -/
def resolveBite (v : Village) (night : Array Action) (gone : DayState) (st : DayState) :
    DayState :=
  match computeBiteTarget v night with
  | none => st
  | some t =>
    let lead := (night.find? fun a => isWolfBite v a && a.target == some t && a.actor.isSome).bind
      (·.actor)
    let pack := (creatureIds v).filter fun c => isAlive v c && isWolf v c && !gone.isDying c
    let packLog (r : LogResult) : Log := ⟨.only pack, .bite, lead, some t, some r⟩
    if gone.isDying t then st.addLog (packLog .failed)
    else if (guardedIds v night).contains t then st.addLog (packLog .failed)
    else if isHamster v t then
      -- The true reason is told once the game is over.
      (st.addLog (packLog .failed)).addLog ⟨.afterall, .bite, lead, some t, some .survived⟩
    else (st.addLog (packLog .dead)).addDeath t .bite

/-- The medium learns whether the executed creature was a wolf. -/
def notifyExecution (v : Village) (st : DayState) (executed : Cid) : DayState :=
  let res := if isWolf v executed then LogResult.wolf else .nonWolf
  (creatureIds v).foldl (init := st) fun st c =>
    if isAlive v c && !st.isDying c && v.roles[c]? == some .medium then
      st.addLog (privateLog c .medium (some executed) res)
    else st

/-- Those bound to each other die together, whoever proposed. Through the death chain this
    reaches everyone tied to the dead by any string of proposals. -/
def notifyDeath (v : Village) (st : DayState) (dead : Cid) : DayState :=
  (creatureIds v).foldl (init := st) fun st c =>
    if isAlive v c && !st.isDying c && bonded v st.logs c dead then
      st.addDeath c .loversSuicide
    else st

/-- Process the death chain. Deaths can be added while we go, but each is a distinct creature,
    so `roles.size + 1` steps are always enough. -/
def resolveDeathChain (v : Village) (st : DayState) : DayState :=
  go (v.roles.size + 1) 0 st
where
  go : Nat → Nat → DayState → DayState
    | 0, _, st => st
    | fuel + 1, i, st =>
      match st.deaths[i]? with
      | some d => go fuel (i + 1) (notifyDeath v st d.creature)
      | none => st

/-- In-game, only executions are revealed; other causes look the same. -/
def publicDeathAction : ActionType → ActionType
  | .bite | .loversSuicide | .hamsterCurse => .unknown
  | a => a

def publishDeaths (st : DayState) : DayState :=
  st.deaths.foldl (init := st) fun st d =>
    (st.addLog ⟨.all, publicDeathAction d.cause, none, some d.creature, some .dead⟩).addLog
      ⟨.afterall, d.cause, none, some d.creature, some .dead⟩

def isCarryOn (a : Action) : Bool :=
  match a.actionType, a.actor with
  | .carryOn, none => true
  | _, _ => false

/-- An action counts only if its actor exists and is alive at the start of the day. The system
    (no actor) can only vote, bite and carry on. -/
def isLiveAction (v : Village) (a : Action) : Bool :=
  match a.actor with
  | some c => c < v.roles.size && isAlive v c
  | none => isVote a || isBite a || isCarryOn a

/-- Dead creatures can neither act nor vote: their actions are dropped first. -/
def liveActions (v : Village) (submitted : Array Action) : Array Action :=
  submitted.filter (isLiveAction v)

/-! ## Victory -/

/-- `c` is alive and so is someone bound to it. -/
def inLivingCouple (v : Village) (c : Cid) : Bool :=
  isAlive v c && (creatureIds v).any fun p => isAlive v p && bonded v #[] c p

def coupleAlive (v : Village) : Bool :=
  (creatureIds v).any (inLivingCouple v)

def hamsterAlive (v : Village) : Bool :=
  (creatureIds v).any fun c => v.roles[c]? == some .hamster && isAlive v c

/-- Living wolves and living humans. The count is by species, not by team: wolves are the `wolf`
    role only; everyone else but the hamster is a human (madman, lover and bitch included); the
    hamster is on neither side.

    A wolf in a living couple has left the pack: while any other wolf is alive it is on neither
    side. Once it is the only kind of wolf left, it counts as a wolf again. -/
def headCount (v : Village) : Nat × Nat :=
  let alive := aliveIds v
  let wolves := alive.filter (isWolf v)
  let pack := wolves.filter (!inLivingCouple v ·)
  let humans := alive.filter fun c =>
    match v.roles[c]? with
    | some RoleType.wolf | some RoleType.hamster | none => false
    | some _ => true
  (if pack.isEmpty then wolves.size else pack.size, humans.size)

/-- The game ends when no wolf is left, or when the wolves (`headCount`) are as many as the
    humans. -/
def gameOver (v : Village) : Bool :=
  let (wolves, humans) := headCount v
  wolves == 0 || wolves ≥ humans

/-- Who wins once the game is over: nobody if nobody is left alive (a chain of couples can take
    everyone in one night); otherwise a living couple first, then a living hamster, then the
    village if no wolf is left, the wolves otherwise. -/
def winner (v : Village) : Option Team :=
  if !gameOver v then none
  else if (aliveIds v).isEmpty then some .nobody
  else if coupleAlive v then some .lovers
  else if hamsterAlive v then some .hamsters
  else if (headCount v).1 == 0 then some .villagers
  else some .wolves

/-- The team a creature plays for: whoever has a partner is with the lovers, whatever the role. -/
def teamIn (v : Village) (c : Cid) (r : RoleType) : Team :=
  if hasBond v c then .lovers else teamOf r

/-- One day's outcome for the living's actions. In order: the suicides; the proposals; the vote and the
    execution (with whoever dies along); then, unless that decided the game (`gameOver`), the
    night, for those still there — divining, guarding, the bite — and the deaths that follow
    from it. The game is judged twice a day: after the execution and after the night.

    The judgement (`winner`) is a report: who would win if the game ended now. Ending it is the
    game master's call, and a game master may play on — while a wolf is alive — by adding a
    system `carryOn` to the day, which keeps the night although the execution decided the game.
    (Without it a decided game has no night; with no wolf left it never has one.) -/
def resolveDay (v : Village) (submitted : Array Action) : DayResult :=
  -- Those who leave by their own hand go first, and whoever dies with them; nothing else they
  -- gave counts, and nobody can vote them out any more.
  let left := resolveDeathChain v (submitted.foldl (init := {}) fun st a =>
    match a.actionType, a.actor with
    | .suicide, some c => st.addDeath c .suicide
    | _, _ => st)
  let actions := submitted.filter fun a =>
    match a.actor with
    | some c => !left.isDying c
    | none => true
  let st := resolveDeathChain v (actions.foldl (resolveLove v) left)
  let ballots := actions.filter fun a =>
    match a.target with
    | some t => !st.isDying t
    | none => true
  let voted := computeVoteDeath ballots v.roles.size
  let tied := tiedVote ballots v.roles.size
  let gone := match voted with
    | some t => notifyExecution v (resolveDeathChain v (st.addDeath t .vote)) t
    | none => st
  let dusk := publishDeaths gone
  let atDusk : Village := { v with days := v.days.push ⟨submitted, dusk.logs⟩ }
  -- With no wolf left there is no night to have; otherwise the game master may carry on.
  if gameOver atDusk && ((headCount atDusk).1 == 0 || !submitted.any isCarryOn) then
    ⟨voted, tied, #[], dusk.deaths, dusk.logs⟩
  else
    let night := actions.filter fun a =>
      match a.actor with
      | some c => !gone.isDying c
      | none => true
    let st := resolveBite v night gone (night.foldl (resolveNight v) gone)
    let st := publishDeaths (resolveDeathChain v st)
    ⟨voted, tied, tiedBite v night, st.deaths, st.logs⟩

/-- Resolve one full cycle (`resolveDay`) and append it to the village. -/
def processDay (v : Village) (submitted : Array Action) : Village × DayResult :=
  let actions := liveActions v submitted
  let r := resolveDay v actions
  ({ v with days := v.days.push ⟨actions, r.logs⟩ }, r)

/-! ## Validation -/

inductive ActionError where
  /-- The actor cannot do this today (wrong role, wrong day). -/
  | notAvailable
  | noTarget
  /-- Not one of the targets `availableActions` offers. -/
  | badTarget
  /-- The same actor gave the same action twice. -/
  | duplicate
  /-- An action the actor must give today is missing (a lover's or a bitch's proposal on
      day 1). -/
  | required
  deriving BEq, DecidableEq, Repr, Inhabited

/-- The action whose `availableActions` entry decides whether `a` is allowed: a prevote is held
    to what a vote is. -/
def actionKind (a : Action) : ActionType :=
  match a.actionType with
  | .prevote => .vote
  | t => t

/-- What is wrong with `a` today, if anything. A creature's action must be one of its
    `availableActions`, aimed at one of its targets. The system's vote or bite (no actor) needs a
    day with a vote, and a living target (for a bite, not a wolf). -/
def actionError (v : Village) (a : Action) : Option ActionError :=
  match a.actor with
  | some c =>
    match (availableActions v c v.days.size).find? (·.actionType == actionKind a) with
    | none => some .notAvailable
    | some av =>
      match a.target with
      | none => some .noTarget
      | some t => if av.targets.contains t then none else some .badTarget
  | none =>
    if v.days.size == 0 then some .notAvailable else
    if isCarryOn a then (if a.target.isSome then some .badTarget else none) else
    match a.target with
    | none => some .noTarget
    | some t =>
      if t < v.roles.size && isAlive v t && (isVote a || !isWolf v t) then none
      else some .badTarget

/-- Two actions one creature may not give together: the same kind twice. (Prevotes, one per
    earlier round, and the system's votes and bites may repeat.) -/
def clashes (a b : Action) : Bool :=
  a.actor.isSome && a.actor == b.actor && a.actionType == b.actionType && a.actionType != .prevote

/-- The first action that cannot be accepted. The dead are not judged: their actions are
    dropped, as always. -/
def firstInvalid (v : Village) (submitted : Array Action) : Option (Action × ActionError) :=
  let live := liveActions v submitted
  (Array.range live.size).findSome? fun i =>
    let a := live[i]!
    if (live.extract 0 i).any (clashes a) then some (a, .duplicate)
    else (actionError v a).map (a, ·)

/-- `c` must propose today: a living lover or bitch on day 1, with someone to propose to. -/
def mustLove (v : Village) (c : Cid) : Bool :=
  (availableActions v c v.days.size).any fun av => av.actionType == .love && !av.targets.isEmpty

/-- A proposal that is due and was not given (leaving the game excuses it), as the action that
    is missing. -/
def firstMissing (v : Village) (submitted : Array Action) : Option (Action × ActionError) :=
  (creatureIds v).findSome? fun c =>
    let gave (t : ActionType) := submitted.any fun a => a.actor == some c && a.actionType == t
    if mustLove v c && !gave .love && !gave .suicide then some (⟨some c, .love, none⟩, .required)
    else none

/-- `processDay`, after checking the actions: nothing is processed unless all of them are valid. -/
def processDayChecked (v : Village) (submitted : Array Action) :
    Except (Action × ActionError) (Village × DayResult) :=
  match (firstInvalid v submitted).or (firstMissing v submitted) with
  | some e => .error e
  | none => .ok (processDay v submitted)

/-! ## Views -/

/-- What `viewer` may see of a log. With `gameOver` — a game the game master has ended — every
    log is open to everyone; `buildToday` never assumes that. -/
def canSee (l : Log) (viewer : Cid) (gameOver : Bool) : Bool :=
  match l.receivers with
  | .all => true
  | .afterall => gameOver
  | .only rs => gameOver || rs.contains viewer

def isPrivate (l : Log) : Bool :=
  match l.receivers with
  | .only _ => true
  | _ => false

/-- `id` died on this day. -/
def diedOn (d : Day) (id : Cid) : Bool :=
  d.logs.any (isPublicDeathOf · id)

/-- The logs `viewer` may see, as references into `v.days`, in order. The dead learn nothing:
    what was addressed to `viewer` on the day they died stays hidden until the game is over. -/
def visibleLogs (v : Village) (viewer : Cid) (gameOver : Bool) : Array LogRef :=
  v.days.zipIdx.flatMap fun (day, d) =>
    let tooLate := !gameOver && diedOn day viewer
    day.logs.zipIdx.filterMap fun (l, i) =>
      if canSee l viewer gameOver && !(tooLate && isPrivate l) then some ⟨d, i⟩ else none

def buildToday (v : Village) : Today :=
  let day := v.days.size
  let w := winner v
  { dayNumber := day
    winner := w
    creatureStatuses := (creatureIds v).map fun c =>
      let r := v.roles[c]!
      { role := r
        team := teamIn v c r
        availableActions := availableActions v c day
        causeOfDeath := causeOfDeath v c
        -- Always the in-game view: when the game is really over is the game master's to say,
        -- and opening every log then is its part.
        visibleLogs := visibleLogs v c false } }

inductive VillageError where
  /-- Fewer than three creatures. -/
  | tooFew
  | noWolf
  deriving BEq, DecidableEq, Repr, Inhabited

/-- A village needs at least three creatures, one of them a wolf. -/
def villageError (roles : Array RoleType) : Option VillageError :=
  if roles.size < 3 then some .tooFew
  else if !roles.contains .wolf then some .noWolf
  else none

def createVillage (roles : Array RoleType) : Village :=
  ⟨roles, #[]⟩

/-- `createVillage`, after checking the roles. -/
def createVillageChecked (roles : Array RoleType) : Except VillageError Village :=
  match villageError roles with
  | some e => .error e
  | none => .ok (createVillage roles)

end Jinro
