import type { Handle } from "@remix-run/component";

import { PassPlay } from "../../islands/pass_play.tsx";
import { routes } from "../../routes.ts";

export const title = "1 台のスマホで遊ぶ — jinro";
export const description =
  "1 台のスマホを順番に回して、その場の全員で人狼を遊ぶ。ゲームマスターは jinro。";

/** The page is an island: the game and the engine run in the browser, with no server. */
export const hydrate = true;

export default function Page(_handle: Handle) {
  return () => (
    <>
      <h1>1 台のスマホで遊ぶ</h1>
      <p>
        スマホを順番に回して、その場の全員で遊びます。自分の番が来たら、ほかの人に見えないようにして画面を見てください。サーバーは使わず、ゲームはこのブラウザの中だけで進みます。
        みんなの端末で遊ぶなら <a href={routes.play.index.href()}>部屋を作る</a>
        {" "}
        ほうへ。
      </p>
      <PassPlay />
    </>
  );
}
