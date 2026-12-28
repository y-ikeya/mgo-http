import { atBase } from '../domain/rule/resupply'
import type { Spot } from '../domain/stage'

/**
 * タイムアタック (ミニゲーム) の時計と点。**画面が数える。**
 *
 *     ready    自分のトーチカ (赤) の中。時計は 0 のまま
 *     running  トーチカを出た。時計が動く。的を倒すと点
 *     done     相手のトーチカ (青) に入った。時間と点を出す
 *
 * **やり直しは再挑戦の釦だけ** (2026-12-28 本人)。押すとサーバーが倒した的を全部起こし、赤のトーチカで
 * 湧き直させる (server/match.ts の retryCourse)。**倒されても時計は止めない** — 湧き直した赤のトーチカを
 * 出直して、そのまま続きを走る。倒した的も起きない
 *
 * サーバーに数えさせないのは、記録を残さないから (2026-12-27 本人「まずは記録はしなくていい」)。
 * 残すようになったら、出た・入った・倒したをサーバーが確かめる形に移す
 */
export type TimeAttack =
  | { phase: 'ready' }
  | ({ phase: 'running'; startedAt: number } & Tally)
  | ({ phase: 'done'; time: number } & Tally)

/** 走っている間に数える物。ゴールした後もそのまま持つ */
interface Tally {
  points: number
  /** 倒した的の id (1 体 1 回) */
  downed: readonly string[]
  deaths: number
  /** 撃った弾 */
  shots: number
  /** 的に当たった弾 (頭も含む) */
  hits: number
  /** 的の頭に当たった弾 */
  heads: number
}

const EMPTY_TALLY: Tally = { points: 0, downed: [], deaths: 0, shots: 0, hits: 0, heads: 0 }

/** 的 1 つの点 */
export const TAKEDOWN_POINTS = 100
/** 頭に当てて倒した時に足す点 */
export const HEADSHOT_BONUS = 50
/** 倒された時に引く点 (2026-12-28 本人「death をすると point がマイナスされる」)。的 1 つと同じ重さ */
export const DEATH_PENALTY = 100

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
  if (state.phase === 'ready') {
    if (atBase(at.x, at.y, at.z, bases.start)) return state
    return { phase: 'running', startedAt: now, ...EMPTY_TALLY }
  }
  if (state.phase === 'running' && atBase(at.x, at.y, at.z, bases.goal)) {
    const { phase: _, startedAt, ...tally } = state
    return { phase: 'done', time: now - startedAt, ...tally }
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

/**
 * 倒された。**走っている間だけ点を引く** (0 を下回ってもよい)。時計は止めない — 赤の基地で湧き直して続きを走る
 */
export function scoreDeath(state: TimeAttack): TimeAttack {
  if (state.phase !== 'running') return state
  return { ...state, points: state.points - DEATH_PENALTY, deaths: state.deaths + 1 }
}

/**
 * 1 発撃った。**的の体に当たったか・頭に当たったか**を数える (命中率、2026-12-28 本人)。
 * 味方や壁に当たった弾は外れとして数える。走っている間だけ
 */
export function scoreShot(state: TimeAttack, hit: 'miss' | 'body' | 'head'): TimeAttack {
  if (state.phase !== 'running') return state
  return {
    ...state,
    shots: state.shots + 1,
    hits: state.hits + (hit === 'miss' ? 0 : 1),
    heads: state.heads + (hit === 'head' ? 1 : 0),
  }
}

/** 命中率 (0..1)。体 (頭も含む) と頭。撃っていなければ 0 */
export function accuracyOf(state: TimeAttack): { hit: number; head: number } {
  if (state.phase === 'ready' || state.shots === 0) return { hit: 0, head: 0 }
  return { hit: state.hits / state.shots, head: state.heads / state.shots }
}

/** 倒された回数。ready は 0 */
export function deathsOf(state: TimeAttack): number {
  return state.phase === 'ready' ? 0 : state.deaths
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
