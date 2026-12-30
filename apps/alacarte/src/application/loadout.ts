/**
 * 最初の装備。**何を持って湧くかはゲームごとに変える所なので application が決める** (2026-12-30 本人)。
 * domain は渡された装備で湧くだけ (Player.spawn)。今は試写だけなので 1 通り: M4 と手榴弾が満杯で、M4 を手に持つ
 */
import { ITEM_IDS, ItemInstance, type Items } from '../domain/item'
import type { Loadout } from '../domain/player'

export function firstLoadout(): Loadout {
  const items = Object.fromEntries(ITEM_IDS.map((id) => [id, ItemInstance.spawn(id)])) as Items
  return { items, held: 'm4' }
}
