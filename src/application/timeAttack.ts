import { atBase } from '../domain/rule/resupply'
import type { Spot } from '../domain/stage'

/**
 * タイムアタック (ミニゲーム) の時計と点。**画面が数える。**
 *
 *     ready    自分のトーチカ (赤) の中。時計は 0 のまま
 *     running  トーチカを出た。時計が動く。的を倒すと点
 *     done     相手のトーチカ (青) に入った。時間と点を出す
 *
 * **やり直しは、赤のトーチカへ戻ること。** 戻れば ready に戻り、サーバーも倒した的を起こす
 * (server/match.ts の resetCourse)。倒されて湧き直した時も同じトーチカなので、そのまま最初から。
 *
 * サーバーに数えさせないのは、記録を残さないから (2026-12-27 本人「まずは記録はしなくていい」)。
 * 残すようになったら、出た・入った・倒したをサーバーが確かめる形に移す
 */
export type TimeAttack =
  | { phase: 'ready' }
  | { phase: 'running'; startedAt: number; points: number; downed: readonly string[] }
  | { phase: 'done'; time: number; points: number; downed: readonly string[] }

/** 的 1 つの点 */
export const TAKEDOWN_POINTS = 100
/** 頭に当てて倒した時に足す点 */
export const HEADSHOT_BONUS = 50

export function newTimeAttack(): TimeAttack {
  return { phase: 'ready' }
}

/** 毎コマ。**どこに居るかだけで段階が移る** */
export function stepTimeAttack(
  state: TimeAttack,
  at: { x: number; y: number; z: number },
  bases: { start: Spot; goal: Spot },
  now: number,
): TimeAttack {
  const home = atBase(at.x, at.y, at.z, bases.start)
  if (home) return state.phase === 'ready' ? state : { phase: 'ready' }
  if (state.phase === 'ready') return { phase: 'running', startedAt: now, points: 0, downed: [] }
  if (state.phase === 'running' && atBase(at.x, at.y, at.z, bases.goal)) {
    return { phase: 'done', time: now - state.startedAt, points: state.points, downed: state.downed }
  }
  return state
}

/**
 * 的を倒した (撃ち倒した・眠らせた)。**走っている間だけ、1 体 1 回だけ数える** — 眠らせてから
 * ナイフで仕留めると知らせが 2 回来るが、的は 1 体
 */
export function scoreTakedown(state: TimeAttack, target: string, headshot: boolean): TimeAttack {
  if (state.phase !== 'running' || state.downed.includes(target)) return state
  return {
    ...state,
    points: state.points + TAKEDOWN_POINTS + (headshot ? HEADSHOT_BONUS : 0),
    downed: [...state.downed, target],
  }
}

/** 倒した的の数。ready は 0 */
export function takedownsOf(state: TimeAttack): number {
  return state.phase === 'ready' ? 0 : state.downed.length
}

/** 走った時間。ready は 0、done は止まった時間 */
export function elapsedOf(state: TimeAttack, now: number): number {
  if (state.phase === 'running') return now - state.startedAt
  if (state.phase === 'done') return state.time
  return 0
}

/** 「1:23.45」の形。分・秒・100 分の 1 秒 */
export function formatRunTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 10))
  const cs = total % 100
  const s = Math.floor(total / 100) % 60
  const m = Math.floor(total / 6000)
  return `${m}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
}
