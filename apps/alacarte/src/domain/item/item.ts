/**
 * 持ち物。**決まりは物の種類 (銃・投げる物) で書き、どの物がどの種類かはこの一覧が持つ。**
 * 物を足す時はここに 1 行足すだけで、体の決まり (player/) は変えない。
 *
 * 数は mgo の domain/item/weapons.ts を読んで書いた (M4 は RIFLE の弾倉 30、手榴弾は SUPPORT_SPECS の 3 個)。
 * 予備の弾と弾倉の入れ替えはまだ無い (弾倉 1 つ分だけ)
 */

/** 物の種類。銃は撃つ、投げる物は振りかぶって投げる */
export type Kind = 'gun' | 'throwable'

export interface Item {
  readonly kind: Kind
  /** 持てる数。銃は弾倉の弾の数、投げる物は個数 */
  readonly count: number
}

export const ITEMS = {
  m4: { kind: 'gun', count: 30 },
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

/** 残りの数 (物ごと)。湧いた時・補充した時は満杯 */
export type Ammo = Readonly<Record<ItemId, number>>

export function fullAmmo(): Ammo {
  return Object.fromEntries(ITEM_IDS.map((id) => [id, ITEMS[id].count])) as Record<ItemId, number>
}
