/**
 * 体の状態 → **どの型を流すか** (見た目の判断)。
 *
 * 体は下半身 (動き) と上半身 (持ち物の構え) に別々の型を流す — mgo と同じ分け方
 * (animation.ts の LOWER_CLIPS と武器ごとの上半身の表)。上半身が null なら、下半身の型を全身に流す。
 *
 * 型の名前は素材 (packages/assets/models/soldier*.glb) の中の名前。どの体も同じ名前の型を持つ。
 * three も DOM も読まない。描く側 (scene) はここの答えを流すだけ
 */
import type { Body, Gait, Held, Stance } from '../../domain/player/body'

export interface Pose {
  /** 下半身 (腰から下) に流す型 */
  readonly lower: string
  /** 上半身 (背骨から上) に流す型。null なら lower を全身に */
  readonly upper: string | null
  /** 止めて流すか (伏せて止まっている時は、這う型の 1 コマ目で止める。mgo も同じ) */
  readonly paused: boolean
  /** 手の銃の持ち方 (素手なら null)。名前は mgo の holds の持ち方の名前 */
  readonly hold: 'standHold' | 'crouchHold' | 'proneHold' | null
}

type Table = Record<Stance, Record<Gait, Omit<Pose, 'hold' | 'paused'>>>

/** M4 を持っている時 (mgo の m4: 体は AK と同じ型) */
const M4: Table = {
  stand: {
    still: { lower: 'idle', upper: 'rifle_relaxed_idle' },
    walk: { lower: 'walk', upper: null },
    run: { lower: 'run_f', upper: 'relaxed_run' },
  },
  crouch: {
    still: { lower: 'crouch_idle', upper: 'rifle_crouch_relaxed' },
    walk: { lower: 'crouch_f', upper: 'rifle_crouch_relaxed' },
    run: { lower: 'rifle_crouch_run', upper: null },
  },
  prone: {
    still: { lower: 'crawl_f', upper: 'rifle_prone_relaxed' },
    walk: { lower: 'crawl_f', upper: null },
    // 伏せて走ることはない (domain の gaitsFor)。表を埋めるためだけの行
    run: { lower: 'crawl_f', upper: null },
  },
}

/** 素手の時 (mgo の手ぶらの上半身の表) */
const UNARMED: Table = {
  stand: {
    still: { lower: 'idle', upper: null },
    walk: { lower: 'walk', upper: 'walk_unarmed' },
    run: { lower: 'run_f', upper: 'run_unarmed' },
  },
  crouch: {
    still: { lower: 'crouch_idle', upper: null },
    walk: { lower: 'crouch_f', upper: 'crouch_unarmed' },
    run: { lower: 'crouch_f', upper: 'crouch_unarmed' },
  },
  prone: {
    still: { lower: 'crawl_f', upper: null },
    walk: { lower: 'crawl_f', upper: null },
    run: { lower: 'crawl_f', upper: null },
  },
}

const TABLES: Record<Held, Table> = { m4: M4, none: UNARMED }
const HOLDS = { stand: 'standHold', crouch: 'crouchHold', prone: 'proneHold' } as const

export function poseOf(body: Body): Pose {
  const row = TABLES[body.held][body.stance][body.gait]
  return {
    ...row,
    paused: body.stance === 'prone' && body.gait === 'still',
    hold: body.held === 'none' ? null : HOLDS[body.stance],
  }
}
