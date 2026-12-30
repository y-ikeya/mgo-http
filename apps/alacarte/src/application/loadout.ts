/**
 * 最初の装備。**何を持って湧くかはゲームごとに変える所なので application が決める** (2026-12-30 本人)。
 * 物の名前で渡し、domain は渡された装備で湧くだけ (Player.spawn が武器を作る)。何も持たない装備 (weapons: []) もあり得る。今は試写だけなので 1 通り: M4 と手榴弾が満杯で、M4 を手に持つ
 */
import type { Loadout } from '../domain/player'

export function firstLoadout(): Loadout {
  return { weapons: ['m4', 'grenade'], held: 'm4' }
}
