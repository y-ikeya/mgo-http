/**
 * キャラの試写の画面に出す物。**釦の並び・押せるか・今の判断の一行。**
 *
 * 画面 (screens) はここの答えを並べるだけで、押せるかどうかを自分で決めない。
 * 押せるかは domain (gaitsFor) が答える
 */
import { GAITS, HELDS, NEW_BODY, STANCES, change, gaitsFor, type Body, type Gait, type Held, type Stance } from '../../domain/player/body'
import { poseOf } from './pose'

/** 選べる体 (素材の名前)。**的は X Bot** (mgo の練習の的の見た目) */
export type Skin = 'soldier' | 'soldier_nanashi' | 'soldier_freya' | 'soldier_xbot'
export const SKINS: readonly { id: Skin; label: string }[] = [
  { id: 'soldier', label: 'soldier' },
  { id: 'soldier_nanashi', label: 'nanashi' },
  { id: 'soldier_freya', label: 'pepa' },
  { id: 'soldier_xbot', label: '的 (doll)' },
]

const GAIT_LABEL: Record<Gait, string> = { still: '止まる', walk: '歩く', run: '走る' }
const STANCE_LABEL: Record<Stance, string> = { stand: '立つ', crouch: 'しゃがむ', prone: '伏せる' }
const HELD_LABEL: Record<Held, string> = { m4: 'M4', none: '素手' }

export interface Choice<T> {
  readonly id: T
  readonly label: string
  readonly on: boolean
  /** 押せない (domain がその組み合わせを許さない) */
  readonly off: boolean
}

export interface PreviewModel {
  readonly gaits: readonly Choice<Gait>[]
  readonly stances: readonly Choice<Stance>[]
  readonly helds: readonly Choice<Held>[]
  /** 今の状態 → 流している型。例「走る · M4 · 立つ → 下 run_f / 上 relaxed_run」 */
  readonly verdict: string
}

/**
 * URL の後ろ (?skin=soldier_freya&gait=run&stance=crouch&held=none) から始めの状態を読む。
 * 試写を撮る時と、人に状態ごと渡す時のため。**決まりは domain を通す** (伏せて走る、は這うに落ちる)
 */
export function startFrom(query: URLSearchParams): { body: Body; skin: Skin } {
  const pick = <T extends string>(key: string, from: readonly T[]): T | undefined => {
    const value = query.get(key)
    return from.find((v) => v === value)
  }
  const gait = pick('gait', GAITS)
  const stance = pick('stance', STANCES)
  const held = pick('held', HELDS)
  const patch: Partial<Body> = { ...(stance && { stance }), ...(gait && { gait }), ...(held && { held }) }
  return {
    body: change(NEW_BODY, patch),
    skin: pick('skin', SKINS.map((s) => s.id)) ?? 'soldier',
  }
}

export function previewOf(body: Body): PreviewModel {
  const allowed = gaitsFor(body.stance)
  const pose = poseOf(body)
  const clips = pose.upper ? `下 ${pose.lower} / 上 ${pose.upper}` : `全身 ${pose.lower}`
  return {
    gaits: GAITS.map((id) => ({ id, label: GAIT_LABEL[id], on: body.gait === id, off: !allowed.includes(id) })),
    stances: STANCES.map((id) => ({ id, label: STANCE_LABEL[id], on: body.stance === id, off: false })),
    helds: HELDS.map((id) => ({ id, label: HELD_LABEL[id], on: body.held === id, off: false })),
    verdict: `${GAIT_LABEL[body.gait]} · ${HELD_LABEL[body.held]} · ${STANCE_LABEL[body.stance]} → ${clips}${pose.paused ? ' (止める)' : ''}`,
  }
}
