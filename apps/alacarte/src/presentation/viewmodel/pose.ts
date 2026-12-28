/**
 * 体の状態 → **どの型を流すか** (見た目の判断)。
 *
 * **型は全身に 1 本だけ流す。** 上半身と下半身に別の型を流す (mgo の分け方) のはやめた — 止まる型と
 * 動く型を繋ぐと、止まる側が不自然に揺れた (2026-12-28 本人)。銃の構えが要る所は、構えの型を全身に流す。
 * 組み合わせが足りない所は Blender で全身の型を作ってもらう
 *
 * 型の名前は素材 (packages/assets/models/soldier*.glb) の中の名前。どの体も同じ名前の型を持つ。
 * three も DOM も読まない。描く側 (scene) はここの答えを流すだけ
 */
import type { Body, Gait, Stance } from '../../domain/player/body'

export interface Pose {
  /** 全身に流す型 */
  readonly clip: string
  /** 止めて流すか (伏せて止まっている時は、這う型の 1 コマ目で止める。mgo も同じ) */
  readonly paused: boolean
  /** 手の銃の持ち方 (素手なら null)。名前は mgo の holds の持ち方の名前 */
  readonly hold: 'standHold' | 'crouchHold' | 'proneHold' | null
  /**
   * **この状態の型が素材に無い。** clip は代わりに流している型。Blender で作ってもらう印
   * (2026-12-28 本人「今ない型は toast で、Blender で作成してください」)
   */
  readonly missing: boolean
}

/** 表の 1 つ。名前だけなら本物の型、stand_in なら「本物が無いので代わりに流している」型 */
type Entry = string | { readonly standIn: string }
type Table = Record<Stance, Record<Gait, Entry>>

/** 本物の型が無い所。代わりにこの型を流して、無いことを知らせる */
const standIn = (clip: string): Entry => ({ standIn: clip })

/**
 * M4 を持っている時。rifle_*_relaxed は 1 コマだけの構えの型 (止まっている時)。
 * 銃を持って歩く型は無い — 素手の歩き (walk・crouch_f) を代わりに流す (腕が銃に合っていない)
 */
const M4: Table = {
  stand: { still: 'rifle_relaxed_idle', walk: standIn('walk'), run: 'relaxed_run' },
  crouch: { still: 'rifle_crouch_relaxed', walk: standIn('crouch_f'), run: 'rifle_crouch_run' },
  // 伏せて走ることはない (domain の gaitsFor)。表を埋めるためだけの値
  prone: { still: 'rifle_prone_relaxed', walk: 'crawl_f', run: 'crawl_f' },
}

/**
 * M4 を構えている時。rifle_*_aim は 1 コマだけの構えの型。
 * **構えて歩く・這う型は無い** (mgo は上半身だけ構えの型にして脚を歩きに任せていた。全身 1 本にしたので無い)。
 * 走りは domain が許さない (構えたまま走れない)。表を埋めるためだけの値
 */
const M4_AIM: Table = {
  stand: { still: 'rifle_aim', walk: standIn('rifle_aim'), run: standIn('rifle_aim') },
  crouch: { still: 'rifle_crouch_aim', walk: standIn('rifle_crouch_aim'), run: standIn('rifle_crouch_aim') },
  prone: { still: 'rifle_prone_aim', walk: standIn('rifle_prone_aim'), run: standIn('rifle_prone_aim') },
}

/** 素手の時 */
const UNARMED: Table = {
  stand: { still: 'idle', walk: 'walk_unarmed', run: 'run_unarmed' },
  crouch: { still: 'crouch_idle', walk: 'crouch_unarmed', run: 'crouch_unarmed' },
  prone: { still: 'crawl_f', walk: 'crawl_f', run: 'crawl_f' },
}

const tableOf = (body: Body): Table => (body.held === 'none' ? UNARMED : body.aiming ? M4_AIM : M4)
const HOLDS = { stand: 'standHold', crouch: 'crouchHold', prone: 'proneHold' } as const

export function poseOf(body: Body): Pose {
  const entry = tableOf(body)[body.stance][body.gait]
  const clip = typeof entry === 'string' ? entry : entry.standIn
  return {
    clip,
    missing: typeof entry !== 'string',
    // 這う型を止まっている時に流すなら 1 コマ目で止める
    paused: clip === 'crawl_f' && body.gait === 'still',
    hold: body.held === 'none' ? null : HOLDS[body.stance],
  }
}

/**
 * 撃った時の揺れ。**型は替えない** — 撃つ型 (fire) は AK の持ち方で、流すと M4 の持ち方が崩れる (mgo も同じ判断)。
 * 胸を後ろへ跳ね上げる角度 (rad) と、戻る速さ (1 秒で何分の 1 に減るか)。素手なら撃てない (null)
 */
export interface Shot {
  readonly kick: number
  readonly settle: number
}

export function shotOf(body: Body): Shot | null {
  if (body.held === 'none') return null
  // 構えている時は肩で受けるので揺れが小さい
  return { kick: body.aiming ? 0.05 : 0.09, settle: 0.0001 }
}
