import type { Identity } from '../../infra/auth/session'
import Play from './Play'

/**
 * タイムアタック (/minigames/time-attack)。**自分だけのタイムアタックの部屋 (hotel、BB) へそのまま入る。**
 *
 * 練習 (/training) と同じく部屋を呼ぶ側が決めるので、自分だけの部屋 (?private=1) になる。
 * 出たらミニゲームの一覧へ戻る
 */
export default function TimeAttack(props: { identity: Identity }) {
  return <Play identity={props.identity} room="hotel" back="/minigames" />
}
