/**
 * 物の実体。**Player の集約の中身** — 外 (domain の外) からは作らず、読まない。ゲートウェイ (index.ts) は出さない。
 *
 * 残りは種類ではなく**実体**が持つ (2026-12-30 本人「残りの弾数は銃に紐づく」「ammo は item が持つべき」)。
 * 一覧 (domain/item の ITEMS) は種類ごとの数だけを持ち、実体が弾倉の中・予備・個数を持つ。
 *
 * 将来の因子として**銃のロック**がある (2026-12-30 本人)。ロックは実体の状態としてここに足すが、
 * 掛ける・外す操作が未定なので今は入れない。
 */
import { ITEMS, type ItemId, type ItemSpec, type Kind } from '../item'

/** 物側の決まりの名前。**持っているか・残り・弾倉・予備で断る時は、体ではなく物が断る** */
export type ItemRuleId =
  /** 持っていない物には持ち替えられない (装備によっては何も持たずに湧く) */
  | 'not-carried'
  /** 残りが無ければ使えない (0 未満にならない) */
  | 'empty'
  /** リロードは銃だけ */
  | 'reload-not-gun'
  /** 弾倉が満杯ならリロードしない (装弾数を超えない) */
  | 'magazine-full'
  /** 予備が無ければリロードできない */
  | 'no-reserve'

interface ItemState {
  readonly id: ItemId
  /** 手元。銃は弾倉の中、投げる物は個数。**0 未満にならない** */
  readonly left: number
  /** 予備。銃だけが持ち、投げる物は 0。**0 未満にならない** */
  readonly reserve: number
}

/**
 * 物の実体。**残りはここに紐づく。** 中身は外から触れず、変えるメソッドは新しい実体を返す。
 * 外では作れない (constructor は内側だけ)。作る時は ItemInstance.spawn() (満杯。作るのは Player.spawn)。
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

/** 持っている物の実体。物ごとに 1 つ。**持っていない物は無い** (装備によっては空) */
export type Items = Readonly<Partial<Record<ItemId, ItemInstance>>>
