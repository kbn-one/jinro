/**
 * Pass-and-play (`/play/pass`): one phone, handed round the table. The game master is
 * `pass/game.ts` (a `/play` room that lives in this browser) and the engine runs here, so no
 * server is involved; the game is kept in `localStorage` so a reload or a locked screen loses
 * nothing.
 *
 * Only the `turn` screens are private. A hand-off screen shows nothing but the next name, and a
 * turn starts only when that player says they are alone with the phone.
 */

import { clientEntry, type Handle, on } from "@remix-run/component";

import type { ActionType, Engine, RoleType } from "../jinro.ts";
import { errorMessage, loadEngine } from "../jinro.ts";
import {
  afterAnnounce,
  beginTurn,
  current,
  dayNumber,
  DEFAULT_PASS_OPTIONS,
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
} from "../pass/game.ts";
import {
  ACTION_LABEL,
  CAUSE_LABEL,
  dayLabel,
  describeLog,
  PRESETS,
  ROLE_HELP,
  ROLE_LABEL,
  ROLES,
  rolesSummary,
  winnerLabel,
} from "../play/labels.ts";
import type {
  Choice,
  PublicVote,
  SubmittedAction,
  VisibleLog,
} from "../play/types.ts";
import {
  badgeStyle,
  buttonStyle,
  errorStyle,
  inputStyle,
  listStyle,
  mutedStyle,
  panelStyle,
  primaryButtonStyle,
  roleCellStyle,
  roleGridStyle,
  rootStyle,
  rowStyle,
  tableStyle,
  tinyButtonStyle,
} from "../play/styles.ts";

const STORAGE_KEY = "jinro:pass";

const load = (): PassGame | null => {
  try {
    const g = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    return isPassGame(g) ? g : null;
  } catch {
    return null;
  }
};
const save = (g: PassGame | null) => {
  if (g) localStorage.setItem(STORAGE_KEY, JSON.stringify(g));
  else localStorage.removeItem(STORAGE_KEY);
};

const fromPreset = (p: Partial<Record<RoleType, number>>) =>
  Object.fromEntries(ROLES.map((r) => [r, p[r] ?? 0])) as Record<
    RoleType,
    number
  >;

export const PassPlay = clientEntry(
  import.meta.url,
  function PassPlay(handle: Handle) {
    let engine: Engine | null = null;
    let game: PassGame | null = null;
    let error: string | null = null;
    let ready = false;

    // setup
    let counts = fromPreset(PRESETS[0].counts);
    const names: string[] = [];
    let vote: "public" | "private" = "public";
    let options: PassOptions = { ...DEFAULT_PASS_OPTIONS };

    // a turn
    let picks: Partial<Record<ActionType, string>> = {};
    let decoy: string | undefined;
    let confirmUnpicked = false;
    let confirmQuit = false;

    handle.queueTask(async () => {
      game = load();
      try {
        engine = await loadEngine();
      } catch (e) {
        error = `エンジンを読み込めませんでした: ${errorMessage(e)}`;
      }
      ready = true;
      handle.update();
    });

    const roleList = () =>
      ROLES.flatMap((r) => Array.from({ length: counts[r] }, () => r));

    /** Runs a step of the game, saves it, and starts the next screen clean. */
    const step = (f: (g: PassGame) => PassGame) => {
      if (!game) return;
      try {
        game = f(game);
        save(game);
        error = null;
        picks = {};
        decoy = undefined;
        confirmUnpicked = false;
        confirmQuit = false;
      } catch (e) {
        error = errorMessage(e);
      }
      handle.update();
      scrollTo(0, 0);
    };

    const start = () => {
      if (!engine) return;
      const roles = roleList();
      const seated = roles.map((_, i) =>
        names[i]?.trim() || `プレイヤー${i + 1}`
      );
      try {
        game = startGame(
          { names: seated, roles, rule: { vote: { tag: vote } }, options },
          engine,
        );
        save(game);
        error = null;
      } catch (e) {
        error = errorMessage(e);
      }
      handle.update();
    };

    const quit = () => {
      if (!confirmQuit) {
        confirmQuit = true;
        handle.update();
        return;
      }
      game = null;
      save(null);
      confirmQuit = false;
      handle.update();
    };

    // ---- screens -------------------------------------------------------------------------

    const setupScreen = () => {
      const roles = roleList();
      return (
        <section mix={panelStyle}>
          <h2>役職と参加者</h2>
          <div mix={rowStyle}>
            {PRESETS.map((p) => (
              <button
                type="button"
                mix={[
                  buttonStyle,
                  on("click", () => {
                    counts = fromPreset(p.counts);
                    handle.update();
                  }),
                ]}
              >
                {p.label}
              </button>
            ))}
          </div>
          <div mix={roleGridStyle}>
            {ROLES.map((r) => (
              <div mix={roleCellStyle}>
                <span>{ROLE_LABEL[r]}</span>
                <button
                  type="button"
                  aria-label={`${ROLE_LABEL[r]}を減らす`}
                  disabled={counts[r] === 0}
                  mix={[
                    tinyButtonStyle,
                    on("click", () => {
                      counts = { ...counts, [r]: counts[r] - 1 };
                      handle.update();
                    }),
                  ]}
                >
                  −
                </button>
                <strong>{counts[r]}</strong>
                <button
                  type="button"
                  aria-label={`${ROLE_LABEL[r]}を増やす`}
                  mix={[
                    tinyButtonStyle,
                    on("click", () => {
                      counts = { ...counts, [r]: counts[r] + 1 };
                      handle.update();
                    }),
                  ]}
                >
                  ＋
                </button>
              </div>
            ))}
          </div>
          <p mix={mutedStyle}>
            座っている順に名前を入れてください。スマホはこの順に回ります。
          </p>
          <ol mix={listStyle}>
            {roles.map((_, i) => (
              <li>
                <input
                  aria-label={`${i + 1} 番目の人の名前`}
                  placeholder={`プレイヤー${i + 1}`}
                  maxLength={40}
                  defaultValue={names[i] ?? ""}
                  mix={[
                    inputStyle,
                    on("input", (e) => {
                      names[i] = (e.currentTarget as HTMLInputElement).value;
                    }),
                  ]}
                />
              </li>
            ))}
          </ol>
          {toggle<"public" | "private">(
            "投票",
            vote,
            [["public", "公開"], [
              "private",
              "非公開",
            ]],
            (v) => (vote = v),
          )}
          {toggle<PassOptions["firstDivine"]>(
            "0 日目の占い",
            options.firstDivine,
            [["free", "占い師が選ぶ"], ["random", "人間からランダム"]],
            (v) => (options = { ...options, firstDivine: v }),
          )}
          {toggle<boolean>(
            "連続護衛",
            options.consecutiveGuard,
            [[true, "許容"], [false, "禁止"]],
            (v) => (options = { ...options, consecutiveGuard: v }),
          )}
          {toggle<boolean>(
            "恋人の組が複数残ったとき",
            options.lastCouple,
            [[false, "そこで終了"], [true, "残り 1 組まで続行"]],
            (v) => (options = { ...options, lastCouple: v }),
          )}
          {toggle<PassOptions["tieBreak"]>(
            "同数のとき",
            options.tieBreak,
            [["none", "処刑なし・襲撃なし"], [
              "random",
              "同数の中からランダム",
            ]],
            (v) => (options = { ...options, tieBreak: v }),
          )}
          <div mix={rowStyle}>
            <button
              type="button"
              disabled={!engine || roles.length < 3 ||
                !roles.includes("wolf")}
              mix={[primaryButtonStyle, on("click", start)]}
            >
              {roles.length} 人で始める
            </button>
            <span mix={mutedStyle}>{rolesSummary(roles)}</span>
          </div>
        </section>
      );
    };

    /** A row of mutually exclusive buttons. */
    const toggle = <T,>(
      label: string,
      value: T,
      choices: [T, string][],
      set: (v: T) => void,
    ) => (
      <div mix={rowStyle}>
        <span>{label}:</span>
        {choices.map(([v, text]) => (
          <button
            type="button"
            aria-pressed={value === v ? "true" : "false"}
            mix={[
              buttonStyle,
              on("click", () => {
                set(v);
                handle.update();
              }),
            ]}
          >
            {text}
          </button>
        ))}
      </div>
    );

    const handoffScreen = (g: PassGame) => {
      const who = current(g)!;
      const morning = g.stage.kind === "handoff" && g.stage.round === "morning";
      return (
        <section mix={panelStyle}>
          <p mix={mutedStyle}>
            {dayLabel(dayNumber(g))}・{morning
              ? "朝の確認"
              : dayNumber(g) === 0
              ? "役職の確認"
              : "投票と夜の行動"}（{(g.stage as { turn: number }).turn + 1} /
            {g.order.length}）
          </p>
          <h2>{who.name} さんに渡してください</h2>
          <p>
            {who.name}{" "}
            さんは、ほかの人に画面が見えないようにしてから押してください。
          </p>
          <div mix={rowStyle}>
            <button
              type="button"
              mix={[primaryButtonStyle, on("click", () => step(beginTurn))]}
            >
              {who.name} です。ひとりで見ています
            </button>
          </div>
        </section>
      );
    };

    const turnScreen = (g: PassGame) => {
      const { round, view, news, pack } = turnView(g);
      const you = view.you;
      const past = you.logs.filter((l) =>
        l.receivers === "only" && !news.includes(l)
      );
      const choices = round === "act" ? you.choices : [];
      // A proposal is due on day 1, so the room has already chosen a partner at random: it
      // shows as picked, and stays unless another is picked.
      const preset = you.submitted.find((a) => a.actionType === "love")?.target;
      const picked = (c: Choice) =>
        picks[c.actionType] ?? (c.actionType === "love" ? preset : undefined);
      // A fake proposal is the bitch's to make or not: leaving it out is not an oversight.
      const unpicked = choices.filter((c) =>
        !picked(c) && c.actionType !== "fake-love"
      );
      const others = view.room.players.filter((p) =>
        p.alive && p.playId !== you.playId
      );
      const done = () => {
        if (round === "act" && unpicked.length && !confirmUnpicked) {
          confirmUnpicked = true;
          handle.update();
          return;
        }
        const actions: SubmittedAction[] = Object.entries(picks).map((
          [actionType, target],
        ) => ({ actionType: actionType as ActionType, target: target! }));
        step((x) => finishTurn(x, actions, engine!));
      };
      const pick = (c: Choice, target: string) => {
        const next = { ...picks };
        if (next[c.actionType] === target) delete next[c.actionType];
        else next[c.actionType] = target;
        picks = next;
        confirmUnpicked = false;
        handle.update();
      };
      return (
        <>
          <section mix={panelStyle}>
            <h2>
              {you.name} さん{" "}
              <span mix={badgeStyle}>
                {dayNumber(g) === 0
                  ? dayLabel(0)
                  : `${dayLabel(dayNumber(g))}・${
                    round === "morning" ? "朝" : "夜"
                  }`}
              </span>
            </h2>
            <p>
              あなたは <strong>{ROLE_LABEL[you.role!]}</strong> です。
            </p>
            <p mix={mutedStyle}>{ROLE_HELP[you.role!]}</p>
            {you.pack && you.pack.length > 0 && (
              <p>仲間の人狼: {you.pack.map((p) => p.name).join("、")}</p>
            )}
          </section>

          {round === "morning" && (
            <section mix={panelStyle}>
              <h2>昨夜わかったこと</h2>
              {news.length
                ? (
                  <ul mix={listStyle}>
                    {news.map((l) => <li key={l.id}>{describeLog(l)}</li>)}
                  </ul>
                )
                : <p>新しくわかったことはありません。</p>}
            </section>
          )}

          {round === "act" && (
            <section mix={panelStyle}>
              <h2>{dayNumber(g) === 0 ? "最初の夜" : "今日の行動"}</h2>
              {choices.map((c) => (
                <div>
                  <strong>{ACTION_LABEL[c.actionType]}</strong>
                  {c.actionType === "bite" && pack.length > 0 && (
                    // One phone: the pack cannot talk, so a later wolf sees what the earlier ones
                    // chose.
                    <p mix={mutedStyle}>
                      先に選んだ仲間:{" "}
                      {pack.map((p) => `${p.wolf.name} → ${p.target.name}`)
                        .join("、")}
                    </p>
                  )}
                  {c.actionType === "love" && preset && (
                    <p mix={mutedStyle}>
                      求婚は必須です。相手は最初からランダムに選ばれています（変えられます）。
                    </p>
                  )}
                  {c.actionType === "fake-love" && (
                    <p mix={mutedStyle}>
                      偽の求婚は任意です。選ばなくてもかまいません。
                    </p>
                  )}
                  <div mix={rowStyle}>
                    {c.targets.map((t) => (
                      <button
                        type="button"
                        aria-pressed={picked(c) === t.playId ? "true" : "false"}
                        mix={[
                          buttonStyle,
                          on("click", () => pick(c, t.playId)),
                        ]}
                      >
                        {t.name}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              {choices.length === 0 && (
                // Everyone taps a name, so that nobody can tell from across the table who had a
                // real choice to make. This one is not used for anything.
                <div>
                  <p>
                    今夜できることはありません。怪しいと思う人をひとり選んでください（誰にも伝わらず、ゲームにも影響しません）。
                  </p>
                  <div mix={rowStyle}>
                    {others.map((t) => (
                      <button
                        type="button"
                        aria-pressed={decoy === t.playId ? "true" : "false"}
                        mix={[
                          buttonStyle,
                          on("click", () => {
                            decoy = t.playId;
                            handle.update();
                          }),
                        ]}
                      >
                        {t.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {confirmUnpicked && (
                <p mix={errorStyle}>
                  {unpicked.map((c) => ACTION_LABEL[c.actionType]).join("・")}
                  を選んでいません。このまま終えるなら、もう一度「終わる」を押してください。
                </p>
              )}
            </section>
          )}

          {past.length > 0 && (
            <section mix={panelStyle}>
              <details>
                <summary>これまでにあなたにわかったこと</summary>
                <ul mix={listStyle}>
                  {past.map((l) => (
                    <li>
                      {dayLabel(l.day)}: {describeLog(l)}
                    </li>
                  ))}
                </ul>
              </details>
            </section>
          )}

          <section mix={panelStyle}>
            <div mix={rowStyle}>
              <button
                type="button"
                disabled={round === "act" && choices.length === 0 && !decoy}
                mix={[primaryButtonStyle, on("click", done)]}
              >
                終わる（画面を隠して次の人へ）
              </button>
            </div>
          </section>
        </>
      );
    };

    /** `votes`: the day's public votes, listed by whom they were cast for. */
    const playersTable = (
      g: PassGame,
      roles: boolean,
      votes: PublicVote[] = [],
    ) => {
      const statuses = g.room.game!.today.creatureStatuses;
      return (
        <table mix={tableStyle}>
          {votes.length > 0 && (
            <thead>
              <tr>
                <th>名前</th>
                <th>状態</th>
                <th>投票した人</th>
              </tr>
            </thead>
          )}
          <tbody>
            {g.room.players.map((p, i) => {
              const s = statuses[i];
              return (
                <tr data-dead={s.causeOfDeath ? "true" : "false"}>
                  <td>{p.name}</td>
                  <td>
                    {s.causeOfDeath
                      ? `死亡（${CAUSE_LABEL[s.causeOfDeath]}）`
                      : "生存"}
                  </td>
                  {roles && <td>{ROLE_LABEL[s.roleType]}</td>}
                  {votes.length > 0 && (
                    <td>
                      {(() => {
                        const from = votes.filter((v) =>
                          v.target.playId === p.playId
                        ).map((v) => v.voter.name);
                        return from.length
                          ? `${from.length} 票: ${from.join("、")}`
                          : "";
                      })()}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      );
    };

    const logList = (logs: VisibleLog[], empty: string) =>
      logs.length
        ? (
          <ul mix={listStyle}>
            {logs.map((l) => <li key={l.id}>{describeLog(l)}</li>)}
          </ul>
        )
        : <p>{empty}</p>;

    const announceScreen = (g: PassGame, day: number) => (
      <section mix={panelStyle}>
        <h2>{dayLabel(day)}の結果</h2>
        {logList(tableLogs(g, day), "誰も死にませんでした。")}
        {playersTable(g, false, tableVotes(g, day))}
        <div mix={rowStyle}>
          <button
            type="button"
            mix={[
              primaryButtonStyle,
              on("click", () =>
                step(afterAnnounce)),
            ]}
          >
            次へ
          </button>
        </div>
      </section>
    );

    /** Between the last day's announcement and the result: nothing is given away here. */
    const decidedScreen = () => (
      <section mix={panelStyle}>
        <h2>決着がつきました</h2>
        <p>
          ゲームはここまでです。全員が画面を見られるようにしてから、結果を開いてください。勝った陣営と、全員の役職、すべての出来事が表示されます。
        </p>
        <div mix={rowStyle}>
          <button
            type="button"
            mix={[primaryButtonStyle, on("click", () => step(showResult))]}
          >
            結果を見る
          </button>
        </div>
      </section>
    );

    const discussScreen = (g: PassGame) => (
      <section mix={panelStyle}>
        <h2>{dayLabel(dayNumber(g))}・話し合い</h2>
        <p>
          スマホを真ん中に置いて話し合ってください。終わったら、ひとりずつ投票と夜の行動を選びます。
        </p>
        {playersTable(g, false)}
        <div mix={rowStyle}>
          <button
            type="button"
            mix={[primaryButtonStyle, on("click", () => step(startActions))]}
          >
            投票へ進む
          </button>
        </div>
      </section>
    );

    const overScreen = (g: PassGame) => {
      const winner = g.room.game!.today.winner!;
      const logs = tableLogs(g);
      const days = [...new Set(logs.map((l) => l.day))];
      return (
        <>
          <section mix={panelStyle}>
            <h2>
              ゲーム終了 <span mix={badgeStyle}>{winnerLabel(winner)}</span>
            </h2>
            {playersTable(g, true)}
          </section>
          <section mix={panelStyle}>
            <h2>すべての出来事</h2>
            {days.map((d) => (
              <div>
                <h3>{dayLabel(d)}</h3>
                {logList(logs.filter((l) => l.day === d), "")}
              </div>
            ))}
          </section>
        </>
      );
    };

    return () => {
      if (!ready) {
        return (
          <div mix={rootStyle}>
            <p mix={mutedStyle}>読み込み中…</p>
          </div>
        );
      }
      const g = game;
      const shared = g && g.stage.kind !== "turn";
      return (
        <div mix={rootStyle}>
          {!g && setupScreen()}
          {g?.stage.kind === "handoff" && handoffScreen(g)}
          {g?.stage.kind === "turn" && turnScreen(g)}
          {g?.stage.kind === "announce" && announceScreen(g, g.stage.day)}
          {g?.stage.kind === "discuss" && discussScreen(g)}
          {g?.stage.kind === "decided" && decidedScreen()}
          {g?.stage.kind === "over" && overScreen(g)}
          {error && <p mix={errorStyle}>{error}</p>}
          {shared && (
            <div mix={rowStyle}>
              <button type="button" mix={[buttonStyle, on("click", quit)]}>
                {g!.stage.kind === "over"
                  ? "新しいゲーム"
                  : confirmQuit
                  ? "本当にやめる（もう一度押す）"
                  : "このゲームをやめる"}
              </button>
            </div>
          )}
        </div>
      );
    };
  },
);
