/**
 * キャラの試写。**何も無い広い舞台の真ん中にキャラを置く。** 右は見方・明かり・記録だけ
 * (状態を変えるボタンは消した。2027-01-02 本人。操作はキーマウ・パッドで左の画面へ — これから)。
 *
 * 作った domain (体の状態の決まり) を目で確かめる画面。何を流すかは viewmodel が答え、ここはそれを並べるだけ
 */
import { For, createEffect, createSignal, onCleanup, onSettled, untrack } from 'solid-js'
import { aboveLeft, bodyOf, handle, start as startControl, type Command, type Control } from '../../application/control'
import { logLineOf, logged, stateLineOf, type LogLine } from '../viewmodel/log'
import { SHOT, poseOf } from '../viewmodel/pose'
import { boneLabel, bonesOf, previewOf, rulerOf, rulerShown, startFrom, viewsOf, type View } from '../viewmodel/preview'
import { PreviewStage } from '../scene/previewStage'
import { FIRST_READING, read, type Reading } from '../../application/input'
import { FIRST_CAMERA, eyepointOf, facing, follow, turn, type Camera } from '../../application/camera'
import { KeyMouse } from './keyMouse'
import type { Stage } from '../../application/stage'

/** ステージの置き場 (apps/alacarte/public/stages) と、置くステージ */
const STAGES = `${import.meta.env.BASE_URL}stages/`
const STAGE = 'practice'
import ViewCube from './ViewCube'
import LightingPanel from './LightingPanel'
import { lightingFrom, lightingQuery, type Lighting } from '../viewmodel/lighting'
import './CharacterPreview.css'

export default function CharacterPreview() {
  const start = startFrom(new URLSearchParams(location.search))
  /** 操作の状態 (体・構えのボタン・ローリングの繰り返し)。変えるのは application の handle だけ */
  // **最新は手元の変数に持つ。** Solid 2 は書き込みを後でまとめて反映するので、同じ瞬間に 2 つ押すと
  // 2 つ目が signal から古い状態を読む (構えない → M4 → ローリング が、構えたまま転がれずに終わった、2026-12-29)
  let current: Control = startControl(start.player)
  const [control, setControl] = createSignal<Control>(current)
  const player = () => control().player
  // 体と骨の見せ方は URL で選ぶ (右の段には出さない。2027-01-02 本人「見方と明かりと記録だけ右に欲しい」)
  const skin = () => start.skin
  const boneView = () => start.bones
  const [view, setView] = createSignal<View>(start.view)
  const [picked, setPicked] = createSignal<string | null>(null)
  const [toast, setToast] = createSignal<string | null>(null)
  const [lighting, setLighting] = createSignal<Lighting>(lightingFrom(new URLSearchParams(location.search)))
  let toastTimer: ReturnType<typeof setTimeout> | undefined
  const model = () => previewOf(player())
  let host!: HTMLDivElement
  let stage: PreviewStage | null = null
  let replayPending = false

  onSettled(() => {
    stage = new PreviewStage(host)
    // 手元の開発の時だけ、コンソールから中を覗けるように
    if (import.meta.env.DEV) (window as unknown as { stage: PreviewStage }).stage = stage
    stage.character.setPose(poseOf(player()))
    stage.setRuler(rulerOf(player()), rulerShown(view()))
    stage.setView(view())
    stage.setLighting(lighting())
    stage.onPick = (bone) => setPicked(bone ? boneLabel(bone.name, bone.height) : null)
    stage.setBones(boneView(), bonesOf(boneView()).bodyOpacity)
    void stage.character.setSkin(skin())
    // 練習ステージ (tools/raw/stage_practice.blend を apps/alacarte/tools/stage/export_stage.py で書き出した物)。
    // 見た目は scene に置き、固い物の事実 (json) は application に渡す — 歩ける所・当たる所は application が決める
    void stage.setStage(`${STAGES}${STAGE}.glb`)
    void fetch(`${STAGES}${STAGE}.json`)
      .then((r) => r.json())
      .then((loaded: Stage) => send({ type: 'stage', stage: loaded }))
  })
  onCleanup(() => stage?.dispose())

  createEffect(player, (next) => {
    // 跳び越える・乗る型を途中から流す所は application が縁までの距離で決める
    stage?.character.setPose({ ...poseOf(next), startAt: next.act === 'vault' || next.act === 'vaultUp' ? (current.vault?.start ?? null) : null })
    // 出来事が起きた後なら、1 回流し終えた型を流し直す (同じ型のまま、また転がった時)
    if (replayPending) stage?.character.replay()
    replayPending = false
    // 物差しを見せるかは view の effect が受け持つ。ここでは今の値を読むだけ (追わない)
    stage?.setRuler(rulerOf(next), rulerShown(untrack(view)))
  })
  // 型が素材に無い状態になったら知らせる (少しして消える)
  createEffect(
    () => model().missing,
    (missing) => {
      clearTimeout(toastTimer)
      setToast(missing)
      if (missing) toastTimer = setTimeout(() => setToast(null), 6000)
    },
  )
  onCleanup(() => clearTimeout(toastTimer))

  /**
   * 一時停止。止めた時に、型のどこで止まったかを出す。domain の時間も止まる (onFrame が来ない)。
   * 気になった所で止めて知らせるのに使う (2027-01-02 本人「君に知らせる時に使うでしょあれ」)。マウスを捕まえている間は P でも止める
   */
  const [frozen, setFrozen] = createSignal(false)
  /** 当たり判定のカプセルを描くか (記録の欄のボタン) */
  const [capsuleShown, setCapsuleShown] = createSignal(false)
  createEffect(
    () => ({ shown: capsuleShown(), body: bodyOf(control()) }),
    ({ shown, body }) => stage?.setCapsule(shown, body.radius, body.height),
  )
  const [progress, setProgress] = createSignal('')
  createEffect(frozen, (next) => {
    if (!stage) return
    stage.character.frozen = next
    const p = stage.character.progress
    setProgress(p ? `${p.time.toFixed(2)} / ${p.duration.toFixed(2)} 秒` : '')
  })
  const pauseKey = (e: KeyboardEvent) => {
    if (e.code === 'KeyP' && !(e.target instanceof HTMLInputElement)) setFrozen((f) => !f)
  }
  window.addEventListener('keydown', pauseKey)
  onCleanup(() => window.removeEventListener('keydown', pauseKey))

  /**
   * 記録 (console)。押した操作が、どの層の、どの決まりで、した・変えた・断ったか。**ボタンは押せない時も押せる** —
   * 押せない見た目 (薄い) のまま押して、断られることを記録で確かめる (2026-12-29 本人)
   */
  const LOG_MAX = 40
  let logId = 0
  const [log, setLog] = createSignal<{ id: number; time: string; line: LogLine }[]>([])

  /** ボタンを application に渡す。撃った時は銃を跳ねさせる (見た目) */
  const send = (cmd: Command) => {
    const result = handle(current, cmd)
    // 出来事が起きたら、次に体を描く時に止まっている型を流し直す (流し直すかは型の側が決める)。
    // 体を描く effect より先に立てる。消すのは effect だけ (出来事の無い送信で消さない)
    if (result.events.length > 0) replayPending = true
    current = result.control
    setControl(current)
    // 時間・型の終わりで何も起きなければ記録しない (毎コマ・型ごとに来る。log.ts の logged)
    if (logged(result.entry)) {
      const time = new Date().toLocaleTimeString('ja-JP', { hour12: false })
      setLog((lines) => [{ id: ++logId, time, line: logLineOf(result.entry) }, ...lines].slice(0, LOG_MAX))
    }
    if (result.events.includes('shot')) stage?.character.shoot(SHOT)
  }
  /**
   * 型の終わりと時間を、**そのまま** application に渡す。画面は何も判断しない — どの動作が型の終わりで終わり、
   * どれが時間で進むか (リロード) は domain と application が決める (2026-12-29 本人「presentation はただ表示するだけ」)
   */
  /**
   * キーマウ。**毎コマ、押しているボタンを application に読ませて (input.ts)、返ってきた Command を送る。**
   * 画面はどのキーが押されているかを渡すだけ — 何を頼むかは application が決める
   */
  let keyMouse: KeyMouse | null = null
  let reading: Reading = FIRST_READING
  /** カメラ (application の camera.ts)。毎コマ変わるので信号にはしない (画面の文字は描き直さない) */
  let camera: Camera = FIRST_CAMERA
  onSettled(() => {
    if (!stage) return
    const s = stage
    keyMouse = new KeyMouse(host)
    const keys = keyMouse
    s.character.onFinished = () => send({ type: 'actDone' })
    s.onFrame = (dt) => {
      s.mouseLook = keys.locked
      // カメラの向きは application が持つ。正面・横などの投影の間は、描画の側が決めた向き
      const look = keys.takeLook()
      const fixed = s.viewYaw
      camera = fixed === null ? turn(camera, look.yaw, look.pitch, current.player.aiming) : facing(camera, fixed)
      const next = read(reading, keys.buttons(), dt, current.player)
      reading = next.reading
      for (const cmd of next.commands) send(cmd)
      // 這う時の進み方は型の再生位置で決まる (mgo と同じ)。今流れている型の位置を渡す
      const progress = s.character.progress
      send({ type: 'tick', dt, yaw: camera.yaw, phase: progress && progress.duration > 0 ? (progress.time % progress.duration) / progress.duration : undefined })
      // 構えているか・姿勢でカメラの寄り・肩越し・見る点の高さが変わる (mgo の試合のカメラ)
      const place = current.place
      camera = follow(camera, current.player, s.head, place.y, dt)
      s.aimCamera(eyepointOf(camera, { x: place.x, y: place.y, z: place.z }))
    }
  })
  onCleanup(() => keyMouse?.dispose())
  createEffect(
    () => control().place,
    (place) => stage?.place(place.x, place.y, place.z, place.facing),
  )

  createEffect(view, (next) => {
    stage?.setView(next)
    stage?.showRuler(rulerShown(next))
  })
  // 明かりを変えたら URL にも書く (同じ明かりを人に渡せるように)
  createEffect(lighting, (next) => {
    stage?.setLighting(next)
    const query = new URLSearchParams(location.search)
    query.set('light', lightingQuery(next))
    history.replaceState(null, '', `${location.pathname}?${query}`)
  })

  return (
    <div class="cp">
      <div class="cp-view" ref={host}>
        {/* 選んだ骨 (関節の玉をクリック) */}
        {picked() && <div class="cp-picked">{picked()}</div>}
        {toast() && <div class="cp-toast">{toast()}</div>}
      </div>
      <div class="cp-panel">
        <div class="cp-row">
          <div class="cp-title">見方</div>
          <ViewCube choices={viewsOf(view())} pick={setView} />
        </div>
        <div class="cp-row">
          <div class="cp-title">明かり</div>
          <LightingPanel lighting={lighting()} change={setLighting} />
        </div>
        <div class="cp-row">
          <div class="cp-title">再生</div>
          <div class="cp-choices">
            <button class={{ 'cp-choice': true, on: frozen() }} onClick={() => setFrozen((f) => !f)}>
              {frozen() ? '再生' : '一時停止'} (P)
            </button>
            {frozen() && <span class="cp-progress">{progress()}</span>}
          </div>
        </div>
        <div class="cp-console">
          <div class="cp-console-head">
            <span>記録</span>
            <span>
              <button class={{ 'cp-console-clear': true, on: capsuleShown() }} onClick={() => setCapsuleShown((s) => !s)}>
                カプセル{capsuleShown() ? 'を隠す' : 'を出す'}
              </button>
              <button class="cp-console-clear" onClick={() => setLog([])}>
                消す
              </button>
            </span>
          </div>
          <div class="cp-console-lines">
            <For each={log()}>
              {(item) => (
                <div class={`cp-log cp-log-${item.line.outcome}`}>
                  <span class="cp-log-time">{item.time}</span>
                  <span class="cp-log-command">{item.line.command}</span>
                  <span class="cp-log-outcome">{item.line.outcomeText}</span>
                  <For each={item.line.reasons}>
                    {(r) => (
                      <span class="cp-log-reason">
                        <span class={`cp-log-layer cp-log-layer-${r.layer}`}>{r.layer}</span>
                        {r.text}
                      </span>
                    )}
                  </For>
                  <For each={item.line.changes}>{(c) => <span class="cp-log-change">{c}</span>}</For>
                </div>
              )}
            </For>
          </div>
          <div class="cp-console-state">{stateLineOf(player(), aboveLeft(control()))}</div>
        </div>
        <div class="cp-verdict">{model().verdict}</div>
      </div>
    </div>
  )
}
