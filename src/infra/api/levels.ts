/**
 * 名前の横に出す Lv。
 *
 * --- なぜここに置くか ---
 * Lv は**通算**から出るので、対戦サーバーは知らない (サーバーは DB を読まない)。
 * 成績表も部屋一覧も同じものが要るので、引き方を 1 か所にまとめる。
 *
 * 引けなかった人は 1 として扱う。まだ 1 試合も終えていない人と、DB へ届かなかった
 * ときの区別は付けない — **Lv が出ないより、1 と出るほうが画面が壊れない**。
 */
import { createEffect, createSignal, type Accessor } from 'solid-js'
import { fetchRecords, type Record_ } from './profile'
import { levelOf, pointsOf } from '../../domain/match/scoring'
import type { Identity } from '../auth/session'

/**
 * 何人ぶんかの Lv を引く。
 *
 * subjects が変わったときだけ引き直す。**中身が同じなら引き直さない** —
 * 部屋一覧は 2 秒ごとに一覧を取り直すので、そのたびに叩くと止まらなくなる。
 */
export function useLevels(
  subjects: Accessor<string[]>,
  identity: Identity,
): (subject: string) => number {
  /*
   * Solid 2 の async memo にはしていない。あれは入力が変わると**同じ更新に
   * 乗った他の画面まで答えが返るまで止める**ので、部屋一覧の更新が Lv の
   * 取得待ちになる。ここは「引けなければ 1」でよい物なので、取得は
   * 画面の更新と切り離して後から差し込む (Solid 1 の resource と同じ間合い)。
   */
  const [records, setRecords] = createSignal<Map<string, Record_>>()
  createEffect(
    () => [...subjects()].sort().join(','),
    (key) => {
      if (!key) {
        setRecords(new Map())
        return
      }
      let stale = false
      fetchRecords(key.split(','), identity).then(
        (found) => {
          if (!stale) setRecords(found)
        },
        () => {
          // 引けなかった人は 1 として扱う (冒頭の通り)。前の値があればそのまま
        },
      )
      return () => {
        stale = true
      }
    },
  )
  return (subject: string) => {
    const found = records()?.get(subject)
    return found ? levelOf(pointsOf(found)) : 1
  }
}
