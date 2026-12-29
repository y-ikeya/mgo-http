/**
 * キャラの試写の画面に出す物。**釦の並び・押せるか・今の判断の一行。**
 *
 * 画面 (screens) はここの答えを並べるだけで、押せるかどうかを自分で決めない。
 * 押せるかは domain (body.ts・action.ts) が答える
 */
import { GAITS, HEAD_HEIGHT, NEW_BODY, STANCES, canAim, change, gaitsOf, isLocked, type Body, type Gait, type Stance } from '../../domain/player/body'
import { roll, use } from '../../domain/player/action'
import { HELDS, kindOf, type Held } from '../../domain/item/item'
import { poseOf } from './pose'

/**
 * 選べる体 (素材の名前)。**的は X Bot** (mgo の練習の的の見た目)。
 * **soldier と的だけ。** ミニゲームにキャラの個性 (体つきの違い) は持ち込まない (2026-12-29 本人)。
 * 名無し・pepa は mgo の体
 */
export type Skin = 'soldier' | 'soldier_xbot'
export const SKINS: readonly { id: Skin; label: string }[] = [
  { id: 'soldier', label: 'soldier' },
  { id: 'soldier_xbot', label: '的 (doll)' },
]

/**
 * 見方。**3D** は回して眺める透視、ほかは立方体の 6 面から見る正投影 (Blender のテンキー 1・3・7 と、その裏)。
 * 正投影は遠近で歪まないので、背丈や姿勢の高さを目盛りと比べられる。
 * 左右は**見る人から見て** (Blender と同じ。右面 = 正面から見て右の側から見る。体の左手の側になる)
 */
export type View = 'perspective' | 'front' | 'back' | 'right' | 'left' | 'top' | 'bottom'
const VIEW_LABEL: Record<View, string> = { perspective: '3D', front: '前', back: '後', right: '右', left: '左', top: '上', bottom: '下' }
export const VIEWS: readonly View[] = ['perspective', 'front', 'back', 'right', 'left', 'top', 'bottom']

export function viewsOf(current: View): readonly Choice<View>[] {
  return VIEWS.map((id) => ({ id, label: VIEW_LABEL[id], on: id === current, off: false }))
}

/**
 * 骨の見せ方。**線** (親の関節 → 子の関節) か **armature** (Blender 風の八面体)。
 * 骨を出している間は体を薄くして、骨を透かす
 */
export type BoneView = 'none' | 'lines' | 'armature'
const BONE_LABEL: Record<BoneView, string> = { none: '出さない', lines: '線', armature: 'armature' }
export const BONE_VIEWS: readonly BoneView[] = ['none', 'lines', 'armature']
/** 骨を出している間の体の濃さ */
const BODY_OPACITY_WITH_BONES = 0.3

export function bonesOf(current: BoneView): { readonly choices: readonly Choice<BoneView>[]; readonly bodyOpacity: number } {
  return {
    choices: BONE_VIEWS.map((id) => ({ id, label: BONE_LABEL[id], on: id === current, off: false })),
    bodyOpacity: current === 'none' ? 1 : BODY_OPACITY_WITH_BONES,
  }
}

/**
 * 選んだ骨の札。「Head · 1.52m」。骨の名前は Mixamo の mixamorig:〜 (three では「:」が落ちる) の頭を外す。
 * 高さは床から (目盛りと同じ物差し)
 */
export function boneLabel(name: string, height: number): string {
  return `${name.replace(/^mixamorig:?/, '')} · ${height.toFixed(2)}m`
}

/**
 * 目盛りを出すか。**正投影 (正面・側面) の時だけ。** 透視は遠近で縮むので、目盛りと比べても高さは読めない
 * (2026-12-28 本人「メモリは透視の時は出さなくていい」)。上下から見る時も出さない
 */
export function rulerShown(view: View): boolean {
  // 上下から見ると高さは見えない
  return view !== 'perspective' && view !== 'top' && view !== 'bottom'
}

/** 目盛りの 1 本 (床からの高さ m) */
export interface Tick {
  readonly height: number
  /** 数字を添えるか (50cm ごと) */
  readonly label: string | null
}

export interface Ruler {
  /** 10cm ごと、床から 2m まで */
  readonly ticks: readonly Tick[]
  /** 今の姿勢の判定の頭の高さ (domain の HEAD_HEIGHT) */
  readonly head: { readonly height: number; readonly label: string }
}

const RULER_TOP = 2
const RULER_STEP = 0.1

export function rulerOf(body: Body): Ruler {
  const ticks: Tick[] = []
  for (let i = 0; i * RULER_STEP <= RULER_TOP + 1e-9; i++) {
    const height = Math.round(i * RULER_STEP * 100) / 100
    ticks.push({ height, label: i % 5 === 0 ? `${height.toFixed(1)}m` : null })
  }
  const head = HEAD_HEIGHT[body.stance]
  return { ticks, head: { height: head, label: `頭 ${head.toFixed(2)}m (判定)` } }
}

/**
 * アクションの段の釦。止まる・歩く・走るは domain の動き。**ローリングは試写の見せ方** — domain では一度きりの
 * 動作 (action.ts の roll) で、試写は「終わったらまた転がる」を繰り返す (2026-12-29 本人「立っては転がる」)
 */
export type Motion = Gait | 'roll'
const MOTIONS: readonly Motion[] = [...GAITS, 'roll']
const GAIT_LABEL: Record<Motion, string> = { still: '止まる', walk: '歩く', run: '走る', roll: 'ローリング' }
const STANCE_LABEL: Record<Stance, string> = { stand: '立つ', crouch: 'しゃがむ', prone: '伏せる' }
const HELD_LABEL: Record<Held, string> = { m4: 'M4', grenade: '手榴弾', none: '素手' }

export interface Choice<T> {
  readonly id: T
  readonly label: string
  readonly on: boolean
  /** 押せない (domain がその組み合わせを許さない) */
  readonly off: boolean
}

export interface PreviewModel {
  readonly gaits: readonly Choice<Motion>[]
  readonly stances: readonly Choice<Stance>[]
  readonly helds: readonly Choice<Held>[]
  /** 構えない / 構える */
  readonly aims: readonly Choice<boolean>[]
  /**
   * 構えの段の 3 つ目のボタン。銃なら「撃つ」、投げる物なら「投擲」。押せるかは domain の use。
   * 素手は押せない「撃つ」
   */
  readonly fire: { readonly label: string; readonly off: boolean }
  /** 残りの数 (素手なら null)。例「残り 2 / 3」 */
  readonly left: string | null
  /**
   * 素材に無い物の知らせ (無ければ null)。型が glb に無い・持ち方が holds に無い。
   * 「〜の型が glb にありません。Blender で作ってください」
   */
  readonly missing: string | null
  /** 今の状態 → 流している型。例「走る · M4 · 立つ → 下 run_f / 上 relaxed_run」 */
  readonly verdict: string
}

/**
 * URL の後ろ (?skin=soldier_xbot&gait=run&stance=crouch&held=none&view=front) から始めの状態を読む。
 * 試写を撮る時と、人に状態ごと渡す時のため。**決まりは domain を通す** (伏せて走る、は這うに落ちる)
 */
export function startFrom(query: URLSearchParams): { body: Body; rolling: boolean; skin: Skin; view: View; bones: BoneView } {
  const pick = <T extends string>(key: string, from: readonly T[]): T | undefined => {
    const value = query.get(key)
    return from.find((v) => v === value)
  }
  const gait = pick('gait', GAITS)
  const stance = pick('stance', STANCES)
  const held = pick('held', HELDS)
  const aiming = query.get('aim') === '1'
  const patch = { ...(stance && { stance }), ...(gait && { gait }), ...(held && { held }), aiming }
  const body = change(NEW_BODY, patch)
  // ?gait=roll はローリングの繰り返し (domain では動きではなく動作)
  const rolled = query.get('gait') === 'roll' ? roll(body) : null
  return {
    body: rolled?.body ?? body,
    rolling: rolled !== null,
    skin: pick('skin', SKINS.map((s) => s.id)) ?? 'soldier',
    view: pick('view', VIEWS) ?? 'perspective',
    bones: pick('bones', BONE_VIEWS) ?? 'none',
  }
}

/** rolling: 試写がローリングを繰り返しているか */
export function previewOf(body: Body, rolling: boolean): PreviewModel {
  const allowed = gaitsOf(body)
  const pose = poseOf(body)
  const motion: Motion = body.act === 'roll' || rolling ? 'roll' : body.gait
  const condition = [HELD_LABEL[body.held], ...(body.aiming ? ['構える'] : []), STANCE_LABEL[body.stance], GAIT_LABEL[motion]].join(' · ')
  const locked = (key: keyof Body) => isLocked(body, key)
  const kind = kindOf(body.held)
  return {
    gaits: MOTIONS.map((id) => ({
      id,
      label: GAIT_LABEL[id],
      on: motion === id,
      off: id === 'roll' ? !rolling && roll(body) === null : !allowed.includes(id),
    })),
    stances: STANCES.map((id) => ({ id, label: STANCE_LABEL[id], on: body.stance === id, off: locked('stance') })),
    helds: HELDS.map((id) => ({ id, label: HELD_LABEL[id], on: body.held === id, off: locked('held') })),
    aims: [false, true].map((id) => ({
      id,
      label: id ? '構える' : '構えない',
      on: body.aiming === id,
      off: locked('aiming') || (id && (!canAim(body.held) || rolling)),
    })),
    fire: { label: kind === 'throwable' ? '投擲' : '撃つ', off: use(body) === null },
    left: body.held === 'none' ? null : `残り ${body.ammo[body.held]}`,
    missing:
      [
        ...(pose.missing ? [`「${condition}」の型が glb にありません。Blender で作ってください (今は ${pose.clip} を代わりに流しています)`] : []),
        ...(pose.holdMissing ? [`${HELD_LABEL[body.held]}の持ち方が holds にありません。Blender で作ってください (手には出していません)`] : []),
      ].join('\n') || null,
    verdict: `${condition} → ${pose.clip}${pose.missing ? ' (代わり)' : ''}${pose.paused ? ' (止める)' : ''}`,
  }
}
