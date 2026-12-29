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
import type { Body, Gait, Stance } from '../../domain/player'

export interface Pose {
  /** 全身に流す型 */
  readonly clip: string
  /** 止めて流すか (伏せて止まっている時は、這う型の 1 コマ目で止める。mgo も同じ) */
  readonly paused: boolean
  /** 1 回だけ流して最後のコマで止めるか (振りかぶり・最中の動作)。でなければ繰り返す */
  readonly once: boolean
  /**
   * 流す長さ (秒)。domain が長さを持つ動作 (リロード) だけ — 型をこの長さに伸び縮みさせて、
   * 弾が移る時・終わる時と見た目を揃える。ほかは null (型の長さのまま)
   */
  readonly length: number | null
  /** 手の M4 の持ち方 (M4 でなければ null)。名前は mgo の holds の持ち方の名前 */
  readonly hold: 'standHold' | 'crouchHold' | 'proneHold' | null
  /**
   * **手に持つ物の持ち方が holds に無い** (手榴弾)。持ち方は Blender から書き出す (make holds) — コードで位置を
   * 当てて合わせない。届くまで手には何も出さない
   */
  readonly holdMissing: boolean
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
 * 転がる型。**素のローリングの型は無い** — 今ある roll は起き上がりで M4 を目の高さに構える作りで、
 * 「転がって構える」はおかしい (2026-12-29 本人「シンプルなローリングだけが欲しい」)。Blender で、構えずに転がって
 * 立つ型を作ってもらうまで roll を代わりに流す。持ち物によらず同じ
 */
const ROLL = standIn('roll')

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
 * 構えたまま走る型も無い (構えたまま走れる。mgo は速さが落ちるだけ)
 */
const M4_AIM: Table = {
  stand: { still: 'rifle_aim', walk: standIn('rifle_aim'), run: standIn('rifle_aim') },
  crouch: { still: 'rifle_crouch_aim', walk: standIn('rifle_crouch_aim'), run: standIn('rifle_crouch_aim') },
  prone: { still: 'rifle_prone_aim', walk: standIn('rifle_prone_aim'), run: standIn('rifle_prone_aim') },
}

/**
 * 素手の時。**素手で止まる型は無い** — idle・crouch_idle はライフルを構えた腕の全身の型 (mgo は脚にだけ使っていた)。
 * 代わりに、腕が一番下がっている relaxed_idle (腰の高さで銃を持つ形) と crouch_idle を流す (2026-12-28 本人「構えてない?」)
 */
const UNARMED: Table = {
  stand: { still: standIn('relaxed_idle'), walk: 'walk_unarmed', run: 'run_unarmed' },
  crouch: { still: standIn('crouch_idle'), walk: 'crouch_unarmed', run: 'crouch_unarmed' },
  prone: { still: 'crawl_f', walk: 'crawl_f', run: 'crawl_f' },
}

/**
 * 手榴弾を振りかぶっている時。throw_windup は振りかぶって止まる型 (1 回流して最後で止める)。
 * しゃがんで振りかぶる型・振りかぶって動く型は無い
 */
const GRENADE_AIM: Table = {
  stand: { still: 'throw_windup', walk: standIn('throw_windup'), run: standIn('throw_windup') },
  crouch: { still: standIn('throw_windup'), walk: standIn('throw_windup'), run: standIn('throw_windup') },
  prone: { still: 'prone_throw_windup', walk: standIn('prone_throw_windup'), run: standIn('prone_throw_windup') },
}

/** リロードの型。**しゃがんでリロードする型は無い** — 立ちの型を代わりに流す */
const RELOAD: Record<Stance, Entry> = { stand: 'reload', crouch: standIn('reload'), prone: 'prone_reload' }

/** 振りかぶりの型 (1 回流して止める) */
const WINDUPS = new Set(['throw_windup', 'prone_throw_windup'])

/** 投げる物を構えていない時は、手の空いた型 (手榴弾は小さく、腕の形は素手と同じ) */
const tableOf = (body: Body): Table => {
  const kind = body.kind
  if (kind === 'gun') return body.aiming ? M4_AIM : M4
  if (kind === 'throwable' && body.aiming) return GRENADE_AIM
  return UNARMED
}

/** 最中の動作の型 (1 回流して、終わったら domain の finish)。投げるは伏せなら伏せて投げる型 */
const actEntry = (body: Body): Entry | null => {
  if (body.act === 'roll') return ROLL
  if (body.act === 'throw') return body.stance === 'prone' ? 'prone_throw_release' : 'throw_release'
  if (body.act === 'reload') return RELOAD[body.stance]
  return null
}
const HOLDS = { stand: 'standHold', crouch: 'crouchHold', prone: 'proneHold' } as const

export function poseOf(body: Body): Pose {
  const act = actEntry(body)
  const entry = act ?? tableOf(body)[body.stance][body.gait]
  const clip = typeof entry === 'string' ? entry : entry.standIn
  return {
    clip,
    missing: typeof entry !== 'string',
    // 這う型を止まっている時に流すなら 1 コマ目で止める
    paused: clip === 'crawl_f' && body.gait === 'still',
    once: act !== null || WINDUPS.has(clip),
    length: body.actLength,
    hold: body.kind === 'gun' ? HOLDS[body.stance] : null,
    holdMissing: body.kind === 'throwable',
  }
}

/**
 * 撃った時の銃の跳ね。**体は動かさず、銃だけを肩の方へ引いて銃口を上げ、すぐ戻す。**
 * 型は替えない — 撃つ型 (fire) は AK の持ち方で、流すと M4 の持ち方が崩れる (mgo も同じ判断)。
 * 胸を反らす揺れは一度入れて「きもい」と言われた (2026-12-28 本人)。mgo も体は跳ねさせていない
 */
export interface Shot {
  /** 銃を引く長さ (m、銃の向きで) */
  readonly back: number
  /** 銃口を上げる角度 (rad) */
  readonly lift: number
  /** 戻るまでの目安 (秒、e 分の 1 になるまで) */
  readonly recover: number
}

export function shotOf(body: Body): Shot {
  // 構えている時は肩で受けるので跳ねが小さい
  return body.aiming ? { back: 0.025, lift: 0.03, recover: 0.06 } : { back: 0.035, lift: 0.06, recover: 0.07 }
}
