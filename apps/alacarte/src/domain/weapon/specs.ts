/**
 * 持ち物。**決まりは物の種類 (銃・投げる物) で書き、どの物がどの種類かはこの一覧が持つ。**
 * 物を足す時はここに 1 行足すだけで、体の決まり (player/) は変えない。
 *
 * ここは**全員が読む決まった一覧** (種類と数) と、物の名前・種類の言葉だけ。
 * 残りを持つ武器 (Weapon) は、Player の集約の中身なので domain/player/weapon.ts にある (2026-12-30 本人)。
 * 地面に落ちた銃のように、Player の外にも武器が要るようになったら置き場を決め直す。
 *
 * 数は mgo の domain/item/weapons.ts を読んで書いた (M4 は RIFLE の弾倉 30・予備 90・リロード 2.5 秒、
 * 弾が移るのは動作の終わり (reloadLoadsAt の指定なし)。手榴弾は SUPPORT_SPECS の 3 個)
 */

/** 物の種類。銃は撃つ、投げる物は振りかぶって投げる */
export type Kind = 'gun' | 'throwable'

export interface GunSpec {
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
  /** 撃つ間隔 (秒)。mgo の fireInterval (M4 は 0.075 = 800 RPM) */
  readonly fireInterval: number
  /** 引き金を引いたままで撃ち続けるか (フルオート)。mgo の auto */
  readonly auto: boolean
}

export interface ThrowableSpec {
  readonly kind: 'throwable'
  /** 持てる個数 */
  readonly count: number
}

export type WeaponSpec = GunSpec | ThrowableSpec

export const WEAPON_SPECS = {
  m4: { kind: 'gun', magazine: 30, reserve: 90, reload: 2.5, loadsAt: 1, fireInterval: 0.075, auto: true },
  grenade: { kind: 'throwable', count: 3 },
} as const satisfies Record<string, WeaponSpec>

export type WeaponId = keyof typeof WEAPON_SPECS

/** 手に持っている物。素手は none */
export type Held = WeaponId | 'none'

export const WEAPON_IDS = Object.keys(WEAPON_SPECS) as WeaponId[]
export const HELDS: readonly Held[] = [...WEAPON_IDS, 'none']

/** 持っている物の種類 (素手なら null) */
export function kindOf(held: Held): Kind | null {
  return held === 'none' ? null : WEAPON_SPECS[held].kind
}
