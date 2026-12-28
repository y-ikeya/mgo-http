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
import type { Body, Gait, Held, Stance } from '../../domain/player/body'

export interface Pose {
  /** 全身に流す型 */
  readonly clip: string
  /** 止めて流すか (伏せて止まっている時は、這う型の 1 コマ目で止める。mgo も同じ) */
  readonly paused: boolean
  /** 手の銃の持ち方 (素手なら null)。名前は mgo の holds の持ち方の名前 */
  readonly hold: 'standHold' | 'crouchHold' | 'proneHold' | null
}

type Table = Record<Stance, Record<Gait, string>>

/**
 * M4 を持っている時。rifle_*_relaxed は 1 コマだけの構えの型 (止まっている時)。
 * しゃがんで歩くは構えの型が無いので crouch_f (腕は銃に合っていないかもしれない)
 */
const M4: Table = {
  stand: { still: 'rifle_relaxed_idle', walk: 'walk', run: 'relaxed_run' },
  crouch: { still: 'rifle_crouch_relaxed', walk: 'crouch_f', run: 'rifle_crouch_run' },
  // 伏せて走ることはない (domain の gaitsFor)。表を埋めるためだけの値
  prone: { still: 'rifle_prone_relaxed', walk: 'crawl_f', run: 'crawl_f' },
}

/** 素手の時 */
const UNARMED: Table = {
  stand: { still: 'idle', walk: 'walk_unarmed', run: 'run_unarmed' },
  crouch: { still: 'crouch_idle', walk: 'crouch_unarmed', run: 'crouch_unarmed' },
  prone: { still: 'crawl_f', walk: 'crawl_f', run: 'crawl_f' },
}

const TABLES: Record<Held, Table> = { m4: M4, none: UNARMED }
const HOLDS = { stand: 'standHold', crouch: 'crouchHold', prone: 'proneHold' } as const

export function poseOf(body: Body): Pose {
  const clip = TABLES[body.held][body.stance][body.gait]
  return {
    clip,
    // 這う型を止まっている時に流すなら 1 コマ目で止める
    paused: clip === 'crawl_f' && body.gait === 'still',
    hold: body.held === 'none' ? null : HOLDS[body.stance],
  }
}
