import { describe, expect, test } from 'bun:test'
import {
  DEATH_PENALTY,
  accuracyOf,
  scoreShot,
  HEADSHOT_BONUS,
  deathsOf,
  scoreDeath,
  TAKEDOWN_POINTS,
  elapsedOf,
  formatRunTime,
  newTimeAttack,
  scoreTakedown,
  stepTimeAttack,
  takedownsOf,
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
    expect(s).toEqual({ phase: 'done', time: 7500, points: 0, downed: [], deaths: 0, shots: 0, hits: 0, heads: 0 })
    // 止まった後は動かない
    expect(elapsedOf(stepTimeAttack(s, out, bases, 20000), 20000)).toBe(7500)
  })

  test('倒した的は走っている間だけ点になる。頭は上乗せ', () => {
    let s = scoreTakedown(newTimeAttack(), 'target-0', false)
    expect(s.phase).toBe('ready')
    s = stepTimeAttack(s, out, bases, 0)
    s = scoreTakedown(s, 'target-0', false)
    s = scoreTakedown(s, 'target-1', true)
    expect(s.phase === 'running' && s.points).toBe(TAKEDOWN_POINTS * 2 + HEADSHOT_BONUS)
    expect(takedownsOf(s)).toBe(2)
  })

  test('命中率: 体 (頭も含む) と頭を、撃った弾で割る', () => {
    let s = stepTimeAttack(newTimeAttack(), out, bases, 0)
    s = scoreShot(s, 'miss')
    s = scoreShot(s, 'body')
    s = scoreShot(s, 'head')
    s = scoreShot(s, 'miss')
    expect(accuracyOf(s)).toEqual({ hit: 0.5, head: 0.25 })
    // ゴールした後も持つ
    s = stepTimeAttack(s, inGoal, bases, 100)
    expect(accuracyOf(s)).toEqual({ hit: 0.5, head: 0.25 })
    expect(accuracyOf(newTimeAttack())).toEqual({ hit: 0, head: 0 })
  })

  test('倒されると点を引く (走っている間だけ、0 を下回ってもよい)', () => {
    let s = scoreDeath(newTimeAttack())
    expect(s.phase).toBe('ready')
    s = stepTimeAttack(s, out, bases, 0)
    s = scoreDeath(s)
    expect(s.phase === 'running' && s.points).toBe(-DEATH_PENALTY)
    s = scoreTakedown(s, 'target-0', false)
    expect(s.phase === 'running' && s.points).toBe(TAKEDOWN_POINTS - DEATH_PENALTY)
    expect(deathsOf(s)).toBe(1)
  })

  test('眠らせてから仕留めても、同じ的は 1 回だけ', () => {
    let s = stepTimeAttack(newTimeAttack(), out, bases, 0)
    s = scoreTakedown(s, 'target-3', false)
    s = scoreTakedown(s, 'target-3', true)
    expect(takedownsOf(s)).toBe(1)
    expect(s.phase === 'running' && s.points).toBe(TAKEDOWN_POINTS)
  })

  test('倒されて赤のトーチカで湧き直しても、時計は止まらない', () => {
    let s = stepTimeAttack(newTimeAttack(), out, bases, 0)
    s = scoreTakedown(s, 'target-0', false)
    s = stepTimeAttack(s, inStart, bases, 4000)
    expect(s.phase).toBe('running')
    expect(elapsedOf(s, 6000)).toBe(6000)
    expect(takedownsOf(s)).toBe(1)
  })

  test('ゴールの後は動かない。やり直すのは再挑戦 (newTimeAttack) だけ', () => {
    let s = stepTimeAttack(newTimeAttack(), out, bases, 0)
    s = stepTimeAttack(s, inGoal, bases, 100)
    s = stepTimeAttack(s, inStart, bases, 200)
    expect(s.phase).toBe('done')
    s = stepTimeAttack(newTimeAttack(), inStart, bases, 300)
    expect(s.phase).toBe('ready')
    s = stepTimeAttack(s, out, bases, 400)
    expect(s.phase === 'running' && s.startedAt).toBe(400)
  })

  test('時間の書き方', () => {
    expect(formatRunTime(0)).toBe('0:00.00')
    expect(formatRunTime(83_456)).toBe('1:23.45')
  })
})
