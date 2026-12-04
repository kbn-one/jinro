/-!
# The jinro rule engine, in Lean

Written as ordinary Lean (arrays, folds, `filter`, `findSome?`): this is the code that runs (our
WasmGC backend, `WasmGC/Emit.lean`, compiles it to wasm) and the code the theorems in `Jinro.Proofs` are about. It started as a port
of an earlier Rust implementation and matched it response for response on 40 random games; that
record lives on as `web/server/engine_games.fixture.json`.

Creatures are indices into `Village.roles`. The engine is stateless: a `Village` is the whole
history (roles + days), and everything else is derived from it.
-/

namespace Jinro

abbrev Cid := Nat

inductive Team where
  | villagers | wolves | lovers | hamsters
  deriving BEq, DecidableEq, Repr, Inhabited

inductive RoleType where
  | villager | seer | bodyguard | wolf | madman | lover | bitch | medium | hamster
  deriving BEq, DecidableEq, Repr, Inhabited

inductive ActionType where
  | vote | bite | unknown | guard | divine | love | fakeLove | loversSuicide | medium
  | hamsterCurse
  /-- A vote of an earlier round, kept for the record only: it is never counted. -/
  | prevote
  deriving BEq, DecidableEq, Repr, Inhabited

inductive CauseOfDeath where
  | executed | foundDead
  deriving BEq, DecidableEq, Repr, Inhabited

inductive LogResult where
  | dead | guarded | partnered | wolf | nonWolf | survived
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

/-- Used by divine and medium: any wolves-team role, madman included. -/
def isWolfRole (v : Village) (id : Cid) : Bool :=
  match v.roles[id]? with
  | some r => teamOf r == .wolves
  | none => false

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
  (creatureIds v).filter fun c => isAlive v c && !isWolfRole v c

/-! ## Lovers -/

/-- A love log forms a partnership only if it is shared with both sides.
    (Fake love is shown to the target only, so it never forms one.) -/
def partnershipOfLog (l : Log) : Option (Cid × Cid) :=
  match l.actionType, l.result, l.actor, l.target, l.receivers with
  | .love, some .partnered, some a, some t, .only rs =>
    if rs.contains a && rs.contains t then some (a, t) else none
  | _, _, _, _, _ => none

def partnerInLogs (logs : Array Log) (id : Cid) : Option Cid :=
  logs.findSome? fun l =>
    match partnershipOfLog l with
    | some (a, t) => if a == id then some t else if t == id then some a else none
    | none => none

/-- Partner of `id`: today's logs first, then past days in order. -/
def partnerOf (v : Village) (dayLogs : Array Log) (id : Cid) : Option Cid :=
  match partnerInLogs dayLogs id with
  | some p => some p
  | none => v.days.findSome? (partnerInLogs ·.logs id)

/-! ## Available actions -/

def availableActions (v : Village) (id : Cid) (day : Nat) : Array AvailableAction :=
  match v.roles[id]? with
  | none => #[]
  | some r =>
    if !isAlive v id then #[] else
    let pushIf (out : Array AvailableAction) (a : ActionType) (targets : Array Cid) :=
      if canDoAction r a day then out.push ⟨a, targets⟩ else out
    let out := pushIf #[] .vote (aliveIdsExcept v id)
    match r with
    | .seer => pushIf out .divine (aliveIdsExcept v id)
    | .bodyguard => pushIf out .guard (aliveIds v)
    | .wolf => pushIf out .bite (aliveNonWolfIds v)
    | .lover => pushIf out .love (aliveIdsExcept v id)
    | .bitch => pushIf (pushIf out .love (aliveIdsExcept v id)) .fakeLove (aliveIdsExcept v id)
    | _ => out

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

def firstGuardTarget (actions : Array Action) : Option Cid :=
  (actions.find? (·.actionType == .guard)).bind (·.target)

/-- Effect of one action other than a bite (`resolveBite`), according to the actor's role. -/
def resolveAction (v : Village) (st : DayState) (a : Action) : DayState :=
  match a.actor with
  | none => st
  | some actor =>
  match v.roles[actor]? with
  | none => st
  | some role =>
    match a.actionType, role, a.target with
    | .divine, .seer, some t =>
      let st := st.addLog (privateLog actor .divine (some t) (if isWolfRole v t then .wolf else .nonWolf))
      if isHamster v t then st.addDeath t .hamsterCurse else st
    | .guard, .bodyguard, _ => st.addLog (privateLog actor .guard a.target .guarded)
    | .love, .lover, some t | .love, .bitch, some t => st.addLog (loveLog actor t true)
    | .fakeLove, .bitch, some t => st.addLog (loveLog actor t false)
    | _, _, _ => st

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

/-- The pack's one bite. Its log goes to every living wolf, in the name of the first wolf that
    chose the target (no actor if only the system did). -/
def resolveBite (v : Village) (guarded : Option Cid) (actions : Array Action) (st : DayState) :
    DayState :=
  match computeBiteTarget v actions with
  | none => st
  | some t =>
    let lead := (actions.find? fun a => isWolfBite v a && a.target == some t && a.actor.isSome).bind
      (·.actor)
    let pack := (creatureIds v).filter fun c => isAlive v c && v.roles[c]? == some .wolf
    let packLog (r : LogResult) : Log := ⟨.only pack, .bite, lead, some t, some r⟩
    if guarded == some t then st.addLog (packLog .guarded)
    else if isHamster v t then
      -- A hamster survives a bite; nobody learns of it during the game, not even the wolves.
      st.addLog ⟨.afterall, .bite, lead, some t, some .survived⟩
    else (st.addLog (packLog .dead)).addDeath t .bite

/-- The medium learns whether the executed creature was a wolf. -/
def notifyExecution (v : Village) (st : DayState) (executed : Cid) : DayState :=
  let res := if isWolfRole v executed then LogResult.wolf else .nonWolf
  (creatureIds v).foldl (init := st) fun st c =>
    if isAlive v c && !st.isDying c && v.roles[c]? == some .medium then
      st.addLog (privateLog c .medium (some executed) res)
    else st

/-- Partners follow each other in death: the one who loved and the one who was loved alike. -/
def notifyDeath (v : Village) (st : DayState) (dead : Cid) : DayState :=
  (creatureIds v).foldl (init := st) fun st c =>
    if isAlive v c && !st.isDying c && partnerOf v st.logs c == some dead then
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

/-- An action counts only if its actor exists and is alive at the start of the day. The system
    (no actor) can only vote and bite. -/
def isLiveAction (v : Village) (a : Action) : Bool :=
  match a.actor with
  | some c => c < v.roles.size && isAlive v c
  | none => isVote a || isBite a

/-- Dead creatures can neither act nor vote: their actions are dropped first. -/
def liveActions (v : Village) (submitted : Array Action) : Array Action :=
  submitted.filter (isLiveAction v)

/-- Resolve one full cycle (night actions + vote) and append it to the village. -/
def processDay (v : Village) (submitted : Array Action) : Village × DayResult :=
  let actions := liveActions v submitted
  let guarded := firstGuardTarget actions
  let st := actions.foldl (resolveAction v) (resolveBite v guarded actions {})
  let voted := computeVoteDeath actions v.roles.size
  let st := match voted with
    | some t => notifyExecution v (st.addDeath t .vote) t
    | none => st
  let st := publishDeaths (resolveDeathChain v st)
  ({ v with days := v.days.push ⟨actions, st.logs⟩ },
    ⟨voted, tiedVote actions v.roles.size, tiedBite v actions, st.deaths, st.logs⟩)

/-! ## Victory -/

/-- `c` and its partner are both alive. -/
def inLivingCouple (v : Village) (c : Cid) : Bool :=
  isAlive v c &&
    match partnerOf v #[] c with
    | some p => isAlive v p && partnerOf v #[] p == some c
    | none => false

def coupleAlive (v : Village) : Bool :=
  (creatureIds v).any (inLivingCouple v)

def hamsterAlive (v : Village) : Bool :=
  (creatureIds v).any fun c => v.roles[c]? == some .hamster && isAlive v c

def isWolf (v : Village) (c : Cid) : Bool :=
  v.roles[c]? == some .wolf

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

/-- Who wins once the game is over: a living couple first, then a living hamster, then the
    village if no wolf is left, the wolves otherwise. -/
def winner (v : Village) : Option Team :=
  if !gameOver v then none
  else if coupleAlive v then some .lovers
  else if hamsterAlive v then some .hamsters
  else if (headCount v).1 == 0 then some .villagers
  else some .wolves

/-- The team a creature plays for: whoever has a partner is with the lovers, whatever the role. -/
def teamIn (v : Village) (c : Cid) (r : RoleType) : Team :=
  if (partnerOf v #[] c).isSome then .lovers else teamOf r

/-! ## Views -/

def canSee (l : Log) (viewer : Cid) (gameOver : Bool) : Bool :=
  match l.receivers with
  | .all => true
  | .afterall => gameOver
  | .only rs => rs.contains viewer

/-- The logs `viewer` may see, as references into `v.days`, in order. -/
def visibleLogs (v : Village) (viewer : Cid) (gameOver : Bool) : Array LogRef :=
  v.days.zipIdx.flatMap fun (day, d) =>
    day.logs.zipIdx.filterMap fun (l, i) =>
      if canSee l viewer gameOver then some ⟨d, i⟩ else none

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
        visibleLogs := visibleLogs v c w.isSome } }

def createVillage (roles : Array RoleType) : Village :=
  ⟨roles, #[]⟩

end Jinro
