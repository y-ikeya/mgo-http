/**
 * 持ち物。**決まりは物の種類 (銃・投げる物) で書き、どの物がどの種類かはこの一覧が持つ。**
 * 物を足す時はここに 1 行足すだけで、体の決まり (player/) は変えない。
 *
 * 残りは種類ではなく**実体**が持つ (2026-12-30 本人「残りの弾数は銃に紐づく」「ammo は item が持つべき」)。
 * 一覧 (ITEMS) は種類ごとの数だけを持ち、実体 (ItemInstance) が弾倉の中・予備・個数を持つ。
 * だから落とした銃に弾が残る形や、同じ種類の物を複数持つ形へもそのままつながる。
 *
 * 将来の因子として**銃のロック**がある (2026-12-30 本人)。ロックは実体の状態としてここに足すが、
 * 掛ける・外す操作が未定なので今は入れない。
 *
 * 数は mgo の domain/item/weapons.ts を読んで書いた (M4 は RIFLE の弾倉 30・予備 90・リロード 2.5 秒、
 * 弾が移るのは動作の終わり (reloadLoadsAt の指定なし)。手榴弾は SUPPORT_SPECS の 3 個)
 */

/** 物の種類。銃は撃つ、投げる物は振りかぶって投げる */
export type Kind = 'gun' | 'throwable'

/** 物側の決まりの名前。**残り・弾倉・予備で断る時は、体ではなく物が断る** */
export type ItemRuleId =
  /** 残りが無ければ使えない (0 未満にならない) */
  | 'empty'
  /** リロードは銃だけ */
  | 'reload-not-gun'
  /** 弾倉が満杯ならリロードしない (装弾数を超えない) */
  | 'magazine-full'
  /** 予備が無ければリロードできない */
  | 'no-reserve'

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
}

export interface ThrowableSpec {
  readonly kind: 'throwable'
  /** 持てる個数 */
  readonly count: number
}

export type ItemSpec = GunSpec | ThrowableSpec

export const ITEMS = {
  m4: { kind: 'gun', magazine: 30, reserve: 90, reload: 2.5, loadsAt: 1 },
  grenade: { kind: 'throwable', count: 3 },
} as const satisfies Record<string, ItemSpec>

export type ItemId = keyof typeof ITEMS

/** 手に持っている物。素手は none */
export type Held = ItemId | 'none'

export const ITEM_IDS = Object.keys(ITEMS) as ItemId[]
export const HELDS: readonly Held[] = [...ITEM_IDS, 'none']

/** 持っている物の種類 (素手なら null) */
export function kindOf(held: Held): Kind | null {
  return held === 'none' ? null : ITEMS[held].kind
}

interface ItemState {
  readonly id: ItemId
  /** 手元。銃は弾倉の中、投げる物は個数。**0 未満にならない** */
  readonly left: number
  /** 予備。銃だけが持ち、投げる物は 0。**0 未満にならない** */
  readonly reserve: number
}

/**
 * 物の実体。**残りはここに紐づく。** 中身は外から触れず、変えるメソッドは新しい実体を返す。
 * 外では作れない (constructor は内側だけ)。湧く時は ItemInstance.spawn()。
 *
 * 使えるか・リロードできるかのうち、**物側の因子だけ**を答える。体側の因子 (構えているか・
 * ローリング中か等) と合わせるのは Player (domain/player/player.ts)。
 */
export class ItemInstance {
  readonly #s: ItemState

  private constructor(state: ItemState) {
    const spec: ItemSpec = ITEMS[state.id]
    // 壊れた残りを作らせない。弾倉の中は装弾数まで、どちらも 0 未満にしない
    this.#s = {
      id: state.id,
      left: Math.max(0, Math.min(state.left, spec.kind === 'gun' ? spec.magazine : spec.count)),
      reserve: spec.kind === 'gun' ? Math.max(0, state.reserve) : 0,
    }
  }

  /** 湧いた時の実体。満杯 */
  static spawn(id: ItemId): ItemInstance {
    const spec: ItemSpec = ITEMS[id]
    return new ItemInstance(
      spec.kind === 'gun' ? { id, left: spec.magazine, reserve: spec.reserve } : { id, left: spec.count, reserve: 0 },
    )
  }

  get id(): ItemId {
    return this.#s.id
  }

  get kind(): Kind {
    return ITEMS[this.#s.id].kind
  }

  /** 残り。銃は弾倉の中、投げる物は個数 */
  get left(): number {
    return this.#s.left
  }

  /** 予備。銃でなければ null */
  get reserve(): number | null {
    return this.kind === 'gun' ? this.#s.reserve : null
  }

  /** リロードの長さ (秒)。銃でなければ null */
  get reloadLength(): number | null {
    const spec: ItemSpec = ITEMS[this.#s.id]
    return spec.kind === 'gun' ? spec.reload : null
  }

  /** 弾が弾倉へ移る位置 (リロードの長さに対する割合)。銃でなければ null */
  get loadsAt(): number | null {
    const spec: ItemSpec = ITEMS[this.#s.id]
    return spec.kind === 'gun' ? spec.loadsAt : null
  }

  /** 使う時の物側の因子。残りが無ければ empty */
  useRules(): readonly ItemRuleId[] {
    return this.#s.left <= 0 ? ['empty'] : []
  }

  /** 1 つ使った後の実体。残りが無ければそのまま (0 未満にしない) */
  spent(): ItemInstance {
    return this.#s.left <= 0 ? this : new ItemInstance({ ...this.#s, left: this.#s.left - 1 })
  }

  /** リロードする時の物側の因子。駄目なものは全部返す (満杯かつ予備なし、も両方) */
  reloadRules(): readonly ItemRuleId[] {
    const spec: ItemSpec = ITEMS[this.#s.id]
    if (spec.kind !== 'gun') return ['reload-not-gun']
    return [
      ...(this.#s.left >= spec.magazine ? ['magazine-full' as const] : []),
      ...(this.#s.reserve <= 0 ? ['no-reserve' as const] : []),
    ]
  }

  /**
   * 弾が弾倉へ移った後の実体。移すのは「弾倉の空いている分」と「予備」の少ない方だけ
   * (装弾数を超えない・予備は 0 未満にならない)。銃でなければそのまま
   */
  loaded(): ItemInstance {
    const spec: ItemSpec = ITEMS[this.#s.id]
    if (spec.kind !== 'gun') return this
    const moved = Math.min(spec.magazine - this.#s.left, this.#s.reserve)
    return moved <= 0 ? this : new ItemInstance({ ...this.#s, left: this.#s.left + moved, reserve: this.#s.reserve - moved })
  }
}

/** 持ち物の実体の一式。種類ごとに 1 つ (今は M4 と手榴弾) */
export type Items = Readonly<Record<ItemId, ItemInstance>>

/** 満杯の一式 (湧いた時) */
export function fullItems(): Items {
  return Object.fromEntries(ITEM_IDS.map((id) => [id, ItemInstance.spawn(id)])) as Items
}
