/**
 * スマホの操作板とタイムアタックの HUD を**本物のまま**重ねて描く。3D も通信も動かさない。
 *
 *     http://localhost:5173/tools/preview/touch.html?case=running   (running / ready / done / stick)
 *
 * 横向きのスマホの大きさ (844 × 390 など) で開いて、釦が親指で届くか・HUD と重ならないかを見る
 */
import { render } from '@solidjs/web'
import Hud from '../../src/presentation/ui/Hud'
import TouchControls from '../../src/presentation/ui/TouchControls'
import type { GameStats } from '../../src/presentation/scene/stats'

const params = new URLSearchParams(location.search)
const which = params.get('case') ?? 'running'
const runs = {
  ready: { phase: 'ready', elapsed: 0, points: 0, takedowns: 0, total: 11, deaths: 0 },
  running: { phase: 'running', elapsed: 42_380, points: 350, takedowns: 3, total: 11, deaths: 0 },
  stick: { phase: 'running', elapsed: 42_380, points: 350, takedowns: 3, total: 11, deaths: 0 },
  done: { phase: 'done', elapsed: 83_450, points: 850, takedowns: 9, total: 11, deaths: 1, accuracy: { hit: 0.42, head: 0.13 } },
} as const
const stats = {
  stage: 'BB', backend: 'webgpu', fps: 60, locked: true, ammo: 24, magazine: 30, reserve: 60,
  reloading: false, downed: false, aiming: false, spread: 1.2, crouching: false, hitZone: '', links: [],
  menuOpen: false, loadoutOpen: false, scoped: false, sight: null, equipped: 'm4', zoom: '', canZoom: false,
  scores: [], health: 100, maxHealth: 100, dead: false, kills: [], throwables: 0, grenades: 0, browsing: null,
  held: 'm4', weaponHeld: 'm4', tool: 'none', toolInHand: false, browsingFamily: null, switching: false,
  team: 'red', match: { phase: 'playing', mode: 'TA', endsAt: 0, present: 1, required: 2, players: [] },
  points: [], canPickUp: false, leaking: false,
  timeAttack: runs[which as keyof typeof runs] ?? runs.running,
} as unknown as GameStats

const sink = { touchMove() {}, touchLook() {}, touchFire() {}, touchAim() {}, touchKey() {} }

render(
  () => (
    <>
      <Hud stats={stats} selfId="me" onRetry={() => {}} touch={which !== 'done'} />
      {which !== 'done' && <TouchControls touch={sink} />}
    </>
  ),
  document.getElementById('root')!,
)

// スティックを出した姿 (左下を指で押さえて右上へ倒した)
if (which === 'stick') {
  requestAnimationFrame(() => {
    const area = document.querySelector('.touch-stick-area') as HTMLElement
    const opts = { bubbles: true, pointerId: 7, pointerType: 'touch' }
    area.dispatchEvent(new PointerEvent('pointerdown', { ...opts, clientX: 130, clientY: 280 }))
    area.dispatchEvent(new PointerEvent('pointermove', { ...opts, clientX: 165, clientY: 250 }))
  })
}
