import { describe, expect, test } from 'bun:test'
import {
  HEADSHOT_BONUS,
  TAKEDOWN_POINTS,
  elapsedOf,
  formatRunTime,
  newTimeAttack,
  scoreTakedown,
  stepTimeAttack,
} from './timeAttack'

const bases = { start: { x: 0, z: 0, y: 0 }, goal: { x: 50, z: 0, y: 0 } }
const inStart = { x: 0, y: 0, z: 0 }
const out = { x: 20, y: 0, z: 0 }
const inGoal = { x: 50, y: 0, z: 0 }

describe('タイムアタック', () => {
  test('トーチカを出たら時計が動き、相手のトーチカで止まる', () => {
    let s = stepTimeAttack(newTimeAttack(), inStart, bases, 1000)
    expect(s.phase).toBe('ready')
    s = stepTimeAttack(s, out, bases, 2000)
    expect(s.phase).toBe('running')
    expect(elapsedOf(s, 5000)).toBe(3000)
    s = stepTimeAttack(s, inGoal, bases, 9500)
    expect(s).toEqual({ phase: 'done', time: 7500, points: 0, takedowns: 0 })
    // 止まった後は動かない
    expect(elapsedOf(stepTimeAttack(s, out, bases, 20000), 20000)).toBe(7500)
  })

  test('倒した的は走っている間だけ点になる。頭は上乗せ', () => {
    let s = scoreTakedown(newTimeAttack(), false)
    expect(s.phase).toBe('ready')
    s = stepTimeAttack(s, out, bases, 0)
    s = scoreTakedown(s, false)
    s = scoreTakedown(s, true)
    expect(s.phase === 'running' && s.points).toBe(TAKEDOWN_POINTS * 2 + HEADSHOT_BONUS)
    expect(s.phase === 'running' && s.takedowns).toBe(2)
  })

  test('赤のトーチカへ戻るとやり直し (ゴールの後も)', () => {
    let s = stepTimeAttack(newTimeAttack(), out, bases, 0)
    s = stepTimeAttack(s, inGoal, bases, 100)
    expect(s.phase).toBe('done')
    s = stepTimeAttack(s, inStart, bases, 200)
    expect(s.phase).toBe('ready')
    s = stepTimeAttack(s, out, bases, 300)
    expect(s.phase === 'running' && s.startedAt).toBe(300)
  })

  test('時間の書き方', () => {
    expect(formatRunTime(0)).toBe('0:00.00')
    expect(formatRunTime(83_456)).toBe('1:23.45')
  })
})
