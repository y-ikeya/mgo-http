/**
 * 持ち物。**決まりは物の種類 (銃・投げる物) で書き、どの物がどの種類かはこの一覧が持つ。**
 * 物を足す時はここに 1 行足すだけで、体の決まり (player/) は変えない。
 *
 * 数は mgo の domain/item/weapons.ts を読んで書いた (M4 は RIFLE の弾倉 30・予備 90・リロード 2.5 秒、
 * 弾が移るのは動作の終わり (reloadLoadsAt の指定なし)。手榴弾は SUPPORT_SPECS の 3 個)
 */

/** 物の種類。銃は撃つ、投げる物は振りかぶって投げる */
export type Kind = 'gun' | 'throwable'

export interface Gun {
  readonly kind: 'gun'
  /** 弾倉に入る数 (装弾数)。**弾倉の中はこれを超えない** */
  readonly magazine: number
  /** 湧いた時の予備の弾 */
  readonly reserve: number
  /** リロードの長さ (秒) */
  readonly reload: number
  /**
   * 弾が弾倉へ移る位置 (リロードの長さに対する割合、0〜1)。**ここまで進む前にやめたら移らない**
   * (2026-12-29 本人「動作の最初の部分だけでキャンセルしたら充填されない」)
   */
  readonly loadsAt: number
}

export interface Throwable {
  readonly kind: 'throwable'
  /** 持てる個数 */
  readonly count: number
}

export type Item = Gun | Throwable

export const ITEMS = {
  m4: { kind: 'gun', magazine: 30, reserve: 90, reload: 2.5, loadsAt: 1 },
  grenade: { kind: 'throwable', count: 3 },
} as const satisfies Record<string, Item>

export type ItemId = keyof typeof ITEMS

/** 手に持っている物。素手は none */
export type Held = ItemId | 'none'

export const ITEM_IDS = Object.keys(ITEMS) as ItemId[]
export const HELDS: readonly Held[] = [...ITEM_IDS, 'none']

/** 持っている物の種類 (素手なら null) */
export function kindOf(held: Held): Kind | null {
  return held === 'none' ? null : ITEMS[held].kind
}

/** 銃の決まり (銃でなければ null) */
export function gunOf(held: Held): Gun | null {
  if (held === 'none') return null
  const item: Item = ITEMS[held]
  return item.kind === 'gun' ? item : null
}

/**
 * 物ごとの残り。**手元** (銃は弾倉の中、投げる物は個数) と **予備** (銃だけ。投げる物は 0)。
 * どちらも 0 未満にならない。弾倉の中は装弾数を超えない
 */
export type Ammo = Readonly<Record<ItemId, { readonly inHand: number; readonly reserve: number }>>

/** 満杯 (湧いた時・補充した時) */
export function fullAmmo(): Ammo {
  return Object.fromEntries(
    ITEM_IDS.map((id) => {
      const item: Item = ITEMS[id]
      return [id, item.kind === 'gun' ? { inHand: item.magazine, reserve: item.reserve } : { inHand: item.count, reserve: 0 }]
    }),
  ) as Ammo
}
