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
  deriving BEq, DecidableEq, Repr, Inhabited

inductive RoleType where
  | villager | seer | bodyguard | wolf | madman | lover | bitch | medium | hamster
  deriving BEq, DecidableEq, Repr, Inhabited

inductive ActionType where
  | vote | bite | unknown | guard | divine | love | fakeLove | loversSuicide | medium
  | hamsterCurse
  deriving BEq, DecidableEq, Repr, Inhabited

inductive CauseOfDeath where
  | executed | foundDead
  deriving BEq, DecidableEq, Repr, Inhabited

inductive LogResult where
  | dead | guarded | partnered | wolf | nonWolf | survived
  /-- A bite that killed nobody; the wolves are not told why. Also a divination of someone
      already executed. -/
  | failed
  /-- What the seer learns: the target's role. -/
  | role (r : RoleType)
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
  actor : Cid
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
  deaths : Array Death
  logs : Array Log
  deriving Repr

/-! ## Roles -/

def teamOf : RoleType → Team
  | .wolf | .madman => .wolves
  | .lover | .bitch => .lovers
  -- The hamster has no team of its own here; it only takes the win when it survives.
  | _ => .villagers

/-- A real wolf. The madman is on the wolves' team but is a human: the medium sees "not a wolf",
    the wolves can bite them, and they count as a human when the game is decided. -/
def isWolf (v : Village) (id : Cid) : Bool :=
  v.roles[id]? == some .wolf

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
  (creatureIds v).filter fun c => isAlive v c && !isWolf v c

/-! ## Lovers -/

/-- A love log forms a partnership only if it is shared with both sides.
    (Fake love is shown to the target only, so it never forms one.) -/
def partnershipOfLog (l : Log) : Option (Cid × Cid) :=
  match l.actionType, l.result, l.actor, l.target, l.receivers with
  | .love, some .partnered, some a, some t, .only rs =>
    if rs.contains a && rs.contains t then some (a, t) else none
  | _, _, _, _, _ => none

def isPartnership (l : Log) (a b : Cid) : Bool :=
  match partnershipOfLog l with
  | some (x, y) => (x == a && y == b) || (x == b && y == a)
  | none => false

/-- `a` and `b` are a couple: one of them proposed to the other, today (`dayLogs`) or before.
    It binds both of them, whichever proposed. -/
def arePartners (v : Village) (dayLogs : Array Log) (a b : Cid) : Bool :=
  dayLogs.any (isPartnership · a b) || v.days.any fun d => d.logs.any (isPartnership · a b)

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
    | .bodyguard => pushIf out .guard (aliveIdsExcept v id)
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

/-- A proposal, real or fake. Resolved before anything else, so that today's couples already
    share today's deaths. -/
def resolveLove (v : Village) (st : DayState) (a : Action) : DayState :=
  match a.actionType, v.roles[a.actor]?, a.target with
  | .love, some .lover, some t | .love, some .bitch, some t => st.addLog (loveLog a.actor t true)
  | .fakeLove, some .bitch, some t => st.addLog (loveLog a.actor t false)
  | _, _, _ => st

def divineResult (v : Village) (t : Cid) : LogResult :=
  match v.roles[t]? with
  | some r => .role r
  | none => .nonWolf

/-- A seer's or a bodyguard's night. `gone` is the day as the execution left it: someone who is
    gone by night cannot be divined. -/
def resolveNight (v : Village) (gone : DayState) (st : DayState) (a : Action) : DayState :=
  match a.actionType, v.roles[a.actor]?, a.target with
  | .divine, some .seer, some t =>
    if gone.isDying t then
      st.addLog (privateLog a.actor .divine (some t) .failed)
    else
      let st := st.addLog (privateLog a.actor .divine (some t) (divineResult v t))
      if isHamster v t then st.addDeath t .hamsterCurse else st
  | .guard, some .bodyguard, some t => st.addLog (privateLog a.actor .guard (some t) .guarded)
  | _, _, _ => st

/-- Everyone guarded tonight: every bodyguard's guard counts. -/
def guardedIds (v : Village) (night : Array Action) : Array Cid :=
  night.filterMap fun a =>
    match a.actionType, v.roles[a.actor]?, a.target with
    | .guard, some .bodyguard, some t => some t
    | _, _, _ => none

/-- The pack bites one creature a night: the target most wolves chose, and among equals the one
    chosen first. Returns the wolf who chose it and the target. -/
def packBite (v : Village) (night : Array Action) : Option (Cid × Cid) :=
  let bites := night.filterMap fun a =>
    match a.actionType, v.roles[a.actor]?, a.target with
    | .bite, some .wolf, some t => some (a.actor, t)
    | _, _, _ => none
  let score (t : Cid) := (bites.filter (·.2 == t)).size
  bites.foldl (init := none) fun best b =>
    match best with
    | some c => if score b.2 > score c.2 then some b else best
    | none => some b

/-- The bite. It fails on someone already gone (executed, or dead with them), on a guarded
    creature and on a hamster; the wolves only learn that it failed. Every wolf still there at
    night gets the result. -/
def resolveBite (v : Village) (night : Array Action) (gone : DayState) (st : DayState) :
    DayState :=
  match packBite v night with
  | none => st
  | some (actor, t) =>
    let pack := (creatureIds v).filter fun c => isWolf v c && isAlive v c && !gone.isDying c
    let log (r : LogResult) : Log := ⟨.only pack, .bite, some actor, some t, some r⟩
    if gone.isDying t then st.addLog (log .failed)
    else if (guardedIds v night).contains t then st.addLog (log .failed)
    else if isHamster v t then
      -- The true reason is told once the game is over.
      (st.addLog (log .failed)).addLog ⟨.afterall, .bite, some actor, some t, some .survived⟩
    else (st.addLog (log .dead)).addDeath t .bite

/-- Executed creature: the unique target with the most votes (a tie executes nobody). -/
def computeVoteDeath (actions : Array Action) (n : Nat) : Option Cid :=
  let counts := actions.foldl (init := Array.replicate n 0) fun cs a =>
    match a.actionType, a.target with
    | .vote, some t => if t < n then cs.modify t (· + 1) else cs
    | _, _ => cs
  let (_, best, tie) := (Array.range n).foldl (init := ((0 : Nat), (none : Option Cid), false))
    fun (mx, best, tie) c =>
      let k := counts[c]!
      if k > mx then (k, some c, false)
      else if k == mx && mx > 0 then (mx, best, true)
      else (mx, best, tie)
  if tie then none else best

/-- The medium learns whether the executed creature was a wolf. -/
def notifyExecution (v : Village) (st : DayState) (executed : Cid) : DayState :=
  let res := if isWolf v executed then LogResult.wolf else .nonWolf
  (creatureIds v).foldl (init := st) fun st c =>
    if isAlive v c && !st.isDying c && v.roles[c]? == some .medium then
      st.addLog (privateLog c .medium (some executed) res)
    else st

/-- A couple dies together: whoever proposed, the other follows. -/
def notifyDeath (v : Village) (st : DayState) (dead : Cid) : DayState :=
  (creatureIds v).foldl (init := st) fun st c =>
    if isAlive v c && !st.isDying c && arePartners v st.logs c dead then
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

/-- An action counts only if its actor exists and is alive at the start of the day. -/
def isLiveAction (v : Village) (a : Action) : Bool :=
  a.actor < v.roles.size && isAlive v a.actor

/-- Dead creatures can neither act nor vote: their actions are dropped first. -/
def liveActions (v : Village) (submitted : Array Action) : Array Action :=
  submitted.filter (isLiveAction v)

/-- Resolve one full cycle and append it to the village. In order: the proposals; the vote and
    the execution (with whoever dies along); then the night, for those still there — divining,
    guarding, the bite — and the deaths that follow from it. -/
def processDay (v : Village) (submitted : Array Action) : Village × DayResult :=
  let actions := liveActions v submitted
  let st := actions.foldl (resolveLove v) {}
  let voted := computeVoteDeath actions v.roles.size
  let gone := match voted with
    | some t => notifyExecution v (resolveDeathChain v (st.addDeath t .vote)) t
    | none => st
  let night := actions.filter fun a => !gone.isDying a.actor
  let st := resolveBite v night gone (night.foldl (resolveNight v gone) gone)
  let st := publishDeaths (resolveDeathChain v st)
  ({ v with days := v.days.push ⟨actions, st.logs⟩ }, ⟨voted, st.deaths, st.logs⟩)

/-! ## Validation -/

inductive ActionError where
  /-- The actor cannot do this today (wrong role, wrong day). -/
  | notAvailable
  | noTarget
  /-- Not one of the targets `availableActions` offers. -/
  | badTarget
  /-- The same actor gave the same action twice. -/
  | duplicate
  deriving BEq, DecidableEq, Repr, Inhabited

/-- What is wrong with `a` today, if anything: it must be one of the actor's `availableActions`,
    aimed at one of its targets. -/
def actionError (v : Village) (a : Action) : Option ActionError :=
  match (availableActions v a.actor v.days.size).find? (·.actionType == a.actionType) with
  | none => some .notAvailable
  | some av =>
    match a.target with
    | none => some .noTarget
    | some t => if av.targets.contains t then none else some .badTarget

/-- The first action that cannot be accepted. The dead are not judged: their actions are
    dropped, as always. -/
def firstInvalid (v : Village) (submitted : Array Action) : Option (Action × ActionError) :=
  let live := liveActions v submitted
  (Array.range live.size).findSome? fun i =>
    let a := live[i]!
    if (live.extract 0 i).any fun b => b.actor == a.actor && b.actionType == a.actionType then
      some (a, .duplicate)
    else (actionError v a).map (a, ·)

/-- `processDay`, after checking the actions: nothing is processed unless all of them are valid. -/
def processDayChecked (v : Village) (submitted : Array Action) :
    Except (Action × ActionError) (Village × DayResult) :=
  match firstInvalid v submitted with
  | some e => .error e
  | none => .ok (processDay v submitted)

/-! ## Victory -/

/-- A couple both of whom are alive. -/
def loversAlive (v : Village) : Bool :=
  v.days.any fun d => d.logs.any fun l =>
    match partnershipOfLog l with
    | some (a, t) => isAlive v a && isAlive v t
    | none => false

def hamsterAlive (v : Village) : Bool :=
  (creatureIds v).any fun c => v.roles[c]? == some .hamster && isAlive v c

/-- Whether the game is over, by heads: wolves against humans. The madman, the lover and the
    bitch are humans; the hamster is not counted at all. -/
def baseWinner (v : Village) : Option Team :=
  let (wolves, humans) := (aliveIds v).foldl (init := (0, 0)) fun (w, h) c =>
    match v.roles[c]? with
    | some .wolf => (w + 1, h)
    | some .hamster => (w, h)
    | _ => (w, h + 1)
  if wolves == 0 then some .villagers
  else if wolves ≥ humans then some .wolves
  else none

/-- Once the game is over: a surviving couple wins it; failing that a surviving hamster; failing
    that the side that won by heads. -/
def winner (v : Village) : Option Team :=
  (baseWinner v).map fun t =>
    if loversAlive v then .lovers else if hamsterAlive v then .hamsters else t

/-! ## Views -/

def canSee (l : Log) (viewer : Cid) (gameOver : Bool) : Bool :=
  match l.receivers with
  | .all => true
  | .afterall => gameOver
  | .only rs => rs.contains viewer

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
        team := teamOf r
        availableActions := availableActions v c day
        causeOfDeath := causeOfDeath v c
        visibleLogs := visibleLogs v c w.isSome } }

def createVillage (roles : Array RoleType) : Village :=
  ⟨roles, #[]⟩

end Jinro
