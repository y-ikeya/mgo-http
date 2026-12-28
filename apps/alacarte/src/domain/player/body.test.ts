import { describe, expect, test } from 'bun:test'
import { NEW_BODY, canBe, change, gaitsFor } from './body'

describe('体の状態', () => {
  test('湧いた時は立って止まり、M4 を持つ', () => {
    expect(NEW_BODY).toEqual({ gait: 'still', stance: 'stand', held: 'm4' })
  })

  test('伏せたまま走れない', () => {
    expect(gaitsFor('prone')).toEqual(['still', 'walk'])
    expect(canBe({ gait: 'run', stance: 'prone', held: 'm4' })).toBe(false)
    expect(canBe({ gait: 'run', stance: 'crouch', held: 'none' })).toBe(true)
  })

  test('走りながら伏せたら、這う (伏せの歩き) に落ちる', () => {
    const running = change(NEW_BODY, { gait: 'run' })
    expect(change(running, { stance: 'prone' })).toEqual({ gait: 'walk', stance: 'prone', held: 'm4' })
  })

  test('伏せている時に走りを選んでも、這うまで', () => {
    const prone = change(NEW_BODY, { stance: 'prone' })
    expect(change(prone, { gait: 'run' })).toEqual({ gait: 'walk', stance: 'prone', held: 'm4' })
  })

  test('持ち物を替えても動きと姿勢はそのまま', () => {
    const crouchRun = change(NEW_BODY, { gait: 'run', stance: 'crouch' })
    expect(change(crouchRun, { held: 'none' })).toEqual({ gait: 'run', stance: 'crouch', held: 'none' })
  })
})
