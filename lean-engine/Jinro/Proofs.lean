import Jinro.Engine

/-!
# Properties of the engine

These are about `Jinro.Engine` itself — the definitions compiled into the wasm the web demo
runs — not about a translation of other code. Proofs are erased at compile time; they cost
nothing at run time.
-/

namespace Jinro

/-- What `liveActions` lets through: an action of a living creature, or a vote, a bite or a
    "carry on" of the system. -/
def Admissible (v : Village) (a : Action) : Prop :=
  match a.actor with
  | some c => c < v.roles.size ∧ isAlive v c = true
  | none => (isVote a || isBite a || isCarryOn a) = true

/-- Every action `liveActions` keeps has an actor that exists and is alive, or is a system vote or
    bite. -/
theorem mem_liveActions {v : Village} {s : Array Action} {a : Action}
    (h : a ∈ liveActions v s) : Admissible v a := by
  simp only [liveActions, isLiveAction, Array.mem_filter] at h
  unfold Admissible
  split <;> simp_all

/-- `processDay` records exactly the live actions as the new day. -/
theorem processDay_days (v : Village) (s : Array Action) :
    ∃ logs, (processDay v s).1.days = v.days.push ⟨liveActions v s, logs⟩ :=
  ⟨_, rfl⟩

/-- Dead creatures can neither act nor vote: every action of the day `processDay` adds has a
    living actor. -/
theorem dead_cannot_act (v : Village) (s : Array Action) (d : Day)
    (hd : (processDay v s).1.days.back? = some d) :
    ∀ a ∈ d.actions, Admissible v a := by
  obtain ⟨logs, h⟩ := processDay_days v s
  rw [h, Array.back?_push] at hd
  cases hd
  intro a ha
  exact mem_liveActions ha

/-- In-game death announcements never reveal a bite, a lovers' suicide or a hamster curse. -/
theorem publicDeathAction_hides (c : ActionType) :
    publicDeathAction c ≠ .bite ∧ publicDeathAction c ≠ .loversSuicide ∧
      publicDeathAction c ≠ .hamsterCurse := by
  cases c <;> decide

/-- Every role is on the team the rules say. -/
theorem teamOf_spec :
    teamOf .wolf = .wolves ∧ teamOf .madman = .wolves ∧ teamOf .lover = .lovers ∧
      teamOf .bitch = .lovers ∧ teamOf .villager = .villagers ∧ teamOf .hamster = .villagers :=
  by decide


/-! ## One day at a time -/

/-- `processDay` never changes who is who. -/
theorem processDay_roles (v : Village) (s : Array Action) :
    (processDay v s).1.roles = v.roles := rfl

/-- `processDay` appends exactly one day. -/
theorem processDay_days_size (v : Village) (s : Array Action) :
    (processDay v s).1.days.size = v.days.size + 1 := by
  obtain ⟨logs, h⟩ := processDay_days v s
  rw [h, Array.size_push]

/-- Adding a day never brings anyone back: whoever is alive afterwards was alive before. -/
theorem isAlive_of_push (v : Village) (d : Day) (c : Cid)
    (h : isAlive { v with days := v.days.push d } c = true) : isAlive v c = true := by
  simp only [isAlive, publicDeath, Array.findSome?_push, Option.isNone_iff_eq_none] at *
  cases hv : v.days.findSome? _ with
  | none => rfl
  | some x => rw [hv] at h; simp at h

/-- Nobody is revived by `processDay`. -/
theorem processDay_no_revive (v : Village) (s : Array Action) (c : Cid)
    (h : isAlive (processDay v s).1 c = true) : isAlive v c = true :=
  isAlive_of_push v _ c h

/-! ## The vote -/

/-- A vote of an earlier round is never counted. -/
theorem prevote_not_counted (a : Action) (h : a.actionType = .prevote) : isVote a = false := by
  simp [isVote, h]

/-- Nobody is executed on a tie, and a tie is reported only when nobody is executed. -/
theorem tiedVote_of_voted (as : Array Action) (n : Nat) (c : Cid)
    (h : computeVoteDeath as n = some c) : tiedVote as n = #[] := by
  unfold computeVoteDeath plurality at h
  unfold tiedVote
  dsimp only at h ⊢
  split at h
  · rename_i h1
    have : (topTargets as n isVote).size = 1 := by simpa using h1
    simp [this]
  · simp at h

/-! ## The bite -/

/-- A bite counts only if it is a wolf's or the system's. -/
theorem isWolfBite_actor (v : Village) (a : Action) (h : isWolfBite v a = true) :
    isBite a = true ∧ (a.actor = none ∨ ∃ c, a.actor = some c ∧ (v.roles[c]? == some .wolf) = true) := by
  unfold isWolfBite at h
  simp only [Bool.and_eq_true] at h
  refine ⟨h.1, ?_⟩
  have h2 := h.2
  split at h2
  · exact .inl ‹_›
  · exact .inr ⟨_, ‹_›, h2⟩

theorem addDeath_size_le (st : DayState) (c : Cid) (a : ActionType) :
    (st.addDeath c a).deaths.size ≤ st.deaths.size + 1 := by
  unfold DayState.addDeath
  split <;> simp

/-- The pack kills at most one creature a night, however many wolves bite. -/
theorem resolveBite_deaths (v : Village) (as : Array Action) (gone st : DayState) :
    (resolveBite v as gone st).deaths.size ≤ st.deaths.size + 1 := by
  unfold resolveBite
  split
  · omega
  · dsimp only
    split
    · simp [DayState.addLog]
    · split
      · simp [DayState.addLog]
      · split
        · simp [DayState.addLog]
        · exact addDeath_size_le _ _ _

/-! ## Winning -/

/-- Nobody wins before the game is over. -/
theorem gameOver_of_winner (v : Village) (t : Team) (h : winner v = some t) :
    gameOver v = true := by
  cases hg : gameOver v <;> simp_all [winner]

/-- Once the game is over, somebody wins. -/
theorem winner_isSome_of_gameOver (v : Village) (h : gameOver v = true) :
    (winner v).isSome = true := by
  unfold winner
  simp only [h]
  repeat' split
  all_goals first | rfl | simp_all

/-- The lovers win exactly when the game ends with a couple alive (so with someone alive). -/
theorem winner_lovers_iff (v : Village) :
    winner v = some .lovers ↔ gameOver v = true ∧ coupleAlive v = true ∧
      (aliveIds v).isEmpty = false := by
  cases hg : gameOver v <;> cases hc : coupleAlive v <;> cases he : (aliveIds v).isEmpty <;>
    simp_all [winner] <;> (repeat' split) <;> simp_all

/-- The hamsters win only while a hamster is alive, and never over a living couple. -/
theorem hamsterAlive_of_winner (v : Village) (h : winner v = some .hamsters) :
    hamsterAlive v = true ∧ coupleAlive v = false := by
  cases hg : gameOver v <;> cases hc : coupleAlive v <;> cases hh : hamsterAlive v <;>
    simp_all [winner] <;> (repeat' split at h) <;> simp_all

/-- The head count sees no wolf only when no wolf at all is alive: a loved wolf is still counted
    once the rest of the pack is gone. -/
theorem no_wolves_of_headCount (v : Village) (h : (headCount v).1 = 0) :
    (aliveIds v).filter (isWolf v) = #[] := by
  unfold headCount at h
  dsimp only at h
  split at h
  · exact Array.eq_empty_of_size_eq_zero h
  · rename_i hp
    exact absurd (Array.isEmpty_iff_size_eq_zero.mpr h) hp

/-- The village wins only with no wolf left alive. -/
theorem no_wolves_of_winner_villagers (v : Village) (h : winner v = some .villagers) :
    (aliveIds v).filter (isWolf v) = #[] := by
  apply no_wolves_of_headCount
  cases hg : gameOver v <;> cases he : (aliveIds v).isEmpty <;> cases hc : coupleAlive v <;>
    cases hh : hamsterAlive v <;> simp_all [winner] <;> (repeat' split at h) <;> simp_all

/-- Nobody wins exactly when the game ends with nobody alive. -/
theorem winner_nobody_iff (v : Village) :
    winner v = some .nobody ↔ gameOver v = true ∧ (aliveIds v).isEmpty = true := by
  cases hg : gameOver v <;> cases he : (aliveIds v).isEmpty <;> simp [winner, hg, he] <;>
    repeat' split
  all_goals simp_all

/-- Everyone can die in one day, without anyone leaving: a wolf, a lover who loves the wolf and
    a lover who loves that lover; the wolf bites its own partner, and both follow. Then nobody
    wins. Checked by running the engine at build time (`decide` cannot unfold the arrays). -/
def everyoneDies : Village :=
  let v := (processDay (createVillage #[.wolf, .lover, .lover]) #[]).1
  (processDay v #[⟨some 1, .love, some 0⟩, ⟨some 2, .love, some 1⟩, ⟨some 0, .bite, some 1⟩]).1

#guard (aliveIds everyoneDies).isEmpty && winner everyoneDies == some .nobody

/-! ## Roles and judgements -/

/-- The madman is a human: never a wolf to the seer, the medium, the bite or the head count. -/
theorem madman_not_wolf (v : Village) (c : Cid) (h : v.roles[c]? = some .madman) :
    isWolf v c = false := by
  simp only [isWolf, h]
  rfl

/-- The seer is told "a wolf" of wolves only; of everyone else, the madman included, "not a
    wolf". -/
theorem divineResult_spec (v : Village) (c : Cid) :
    divineResult v c = if v.roles[c]? = some .wolf then .wolf else .nonWolf := by
  unfold divineResult isWolf
  cases v.roles[c]? with
  | none => rfl
  | some r => cases r <;> rfl

/-! ## Validation -/

theorem ActionType.eq_of_beq {a b : ActionType} (h : (a == b) = true) : a = b := by
  cases a <;> cases b <;> first | rfl | exact absurd h (by decide)

/-- A creature's action that passes is one of its available actions (a prevote passes as a vote
    would), aimed at one of its targets. -/
theorem actionError_none {v : Village} {a : Action} {c : Cid} (hc : a.actor = some c)
    (h : actionError v a = none) :
    ∃ av ∈ availableActions v c v.days.size, av.actionType = actionKind a ∧
      ∃ t, a.target = some t ∧ t ∈ av.targets := by
  unfold actionError at h
  rw [hc] at h
  dsimp only at h
  split at h
  · simp at h
  · rename_i av hav
    split at h
    · simp at h
    · rename_i t ht
      split at h
      · rename_i hin
        exact ⟨av, Array.mem_of_find?_eq_some hav,
          ActionType.eq_of_beq (by simpa using Array.find?_some hav), t, ht, by simpa using hin⟩
      · simp at h

/-- Nothing is processed unless every action is valid and none that is due is missing: when
    `processDayChecked` answers, it answers what `processDay` does. -/
theorem processDayChecked_ok {v : Village} {s : Array Action} {r : Village × DayResult}
    (h : processDayChecked v s = .ok r) :
    firstInvalid v s = none ∧ firstMissing v s = none ∧ r = processDay v s := by
  unfold processDayChecked at h
  split at h
  · simp at h
  · rename_i hn
    rw [Option.or_eq_none_iff] at hn
    exact ⟨hn.1, hn.2, by cases h; rfl⟩

/-- A village that is created has at least three creatures, one of them a wolf. -/
theorem createVillageChecked_ok {roles : Array RoleType} {v : Village}
    (h : createVillageChecked roles = .ok v) :
    v.roles = roles ∧ 3 ≤ roles.size ∧ roles.contains .wolf = true := by
  unfold createVillageChecked villageError at h
  split at h
  · simp at h
  · rename_i hn
    cases h
    refine ⟨rfl, ?_⟩
    split at hn
    · simp at hn
    · split at hn
      · simp at hn
      · exact ⟨by omega, by simp_all⟩

/-- A suicide is announced as what it is. -/
theorem publicDeathAction_suicide : publicDeathAction .suicide = .suicide := rfl

/-! ## Who sees what -/

/-- In-game (before anyone wins), a creature sees a log only if it is public or addressed to it. -/
theorem canSee_in_game {l : Log} {c : Cid} (h : canSee l c false = true) :
    l.receivers = .all ∨ ∃ rs, l.receivers = .only rs ∧ c ∈ rs := by
  unfold canSee at h
  split at h
  · exact .inl ‹_›
  · simp at h
  · exact .inr ⟨_, ‹_›, by simpa using h⟩

/-- Every log reference in a creature's view points at a real log that creature may see. -/
theorem mem_visibleLogs {v : Village} {c : Cid} {go : Bool} {r : LogRef}
    (h : r ∈ visibleLogs v c go) :
    ∃ day l, v.days[r.day]? = some day ∧ day.logs[r.index]? = some l ∧ canSee l c go = true ∧
      (go = false → diedOn day c = true → isPrivate l = false) := by
  simp only [visibleLogs, Array.mem_flatMap, Array.mem_filterMap] at h
  obtain ⟨⟨day, d⟩, hd, ⟨l, i⟩, hl, hsome⟩ := h
  rw [Array.mem_zipIdx_iff_getElem?] at hd hl
  split at hsome
  · rename_i hc
    cases hsome
    simp only [Bool.and_eq_true, Bool.not_eq_true', Bool.and_eq_false_iff,
      Bool.not_eq_false'] at hc
    refine ⟨day, l, hd, hl, hc.1, fun hgo hdied => ?_⟩
    rcases hc.2 with h1 | h1
    · rcases h1 with h2 | h2
      · simp [hgo] at h2
      · simp [hdied] at h2
    · exact h1
  · cases hsome

/-- The dead learn nothing: in-game, nothing addressed to a creature on the day it died is in
    its view. -/
theorem dead_learn_nothing {v : Village} {c : Cid} {r : LogRef} (h : r ∈ visibleLogs v c false) :
    ∃ day l, v.days[r.day]? = some day ∧ day.logs[r.index]? = some l ∧
      (diedOn day c = true → isPrivate l = false) := by
  obtain ⟨day, l, hd, hl, _, hp⟩ := mem_visibleLogs h
  exact ⟨day, l, hd, hl, hp rfl⟩

/-- So, in-game, every log a creature is shown is public or addressed to it. -/
theorem visibleLogs_in_game {v : Village} {c : Cid} {r : LogRef} (h : r ∈ visibleLogs v c false) :
    ∃ day l, v.days[r.day]? = some day ∧ day.logs[r.index]? = some l ∧
      (l.receivers = .all ∨ ∃ rs, l.receivers = .only rs ∧ c ∈ rs) := by
  obtain ⟨day, l, hd, hl, hs, _⟩ := mem_visibleLogs h
  exact ⟨day, l, hd, hl, canSee_in_game hs⟩

end Jinro
