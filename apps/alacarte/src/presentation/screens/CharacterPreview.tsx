/**
 * キャラの試写。**右で状態を選ぶと、左の体がその通りに動く。**
 *
 * 作った domain (体の状態の決まり) を目で確かめる画面。押せるか・何を流すかは viewmodel が答え、
 * ここはそれを並べるだけ
 */
import { For, createEffect, createSignal, onCleanup, onSettled } from 'solid-js'
import { change, type Body } from '../../domain/player/body'
import { poseOf, shotOf } from '../viewmodel/pose'
import { finish, restock, roll, use } from '../../domain/player/action'
import { SKINS, boneLabel, bonesOf, previewOf, rulerOf, rulerShown, startFrom, viewsOf, type BoneView, type Choice, type Motion, type Skin, type View } from '../viewmodel/preview'
import { PreviewStage } from '../scene/previewStage'
import ViewCube from './ViewCube'
import LightingPanel from './LightingPanel'
import { lightingFrom, lightingQuery, type Lighting } from '../viewmodel/lighting'
import './CharacterPreview.css'

export default function CharacterPreview() {
  const start = startFrom(new URLSearchParams(location.search))
  const [body, setBody] = createSignal<Body>(start.body)
  const [skin, setSkin] = createSignal<Skin>(start.skin)
  const [view, setView] = createSignal<View>(start.view)
  const [boneView, setBoneView] = createSignal<BoneView>(start.bones)
  const [picked, setPicked] = createSignal<string | null>(null)
  const [toast, setToast] = createSignal<string | null>(null)
  const [lighting, setLighting] = createSignal<Lighting>(lightingFrom(new URLSearchParams(location.search)))
  let toastTimer: ReturnType<typeof setTimeout> | undefined
  const [rolling, setRolling] = createSignal(start.rolling)
  const model = () => previewOf(body(), rolling())
  let host!: HTMLDivElement
  let stage: PreviewStage | null = null

  onSettled(() => {
    stage = new PreviewStage(host)
    // 手元の開発の時だけ、コンソールから中を覗けるように
    if (import.meta.env.DEV) (window as unknown as { stage: PreviewStage }).stage = stage
    stage.character.setPose(poseOf(body()))
    stage.setRuler(rulerOf(body()), rulerShown(view()))
    stage.setView(view())
    stage.setLighting(lighting())
    stage.onPick = (bone) => setPicked(bone ? boneLabel(bone.name, bone.height) : null)
    stage.setBones(boneView(), bonesOf(boneView()).bodyOpacity)
    void stage.character.setSkin(skin())
  })
  onCleanup(() => stage?.dispose())

  createEffect(body, (next) => {
    stage?.character.setPose(poseOf(next))
    stage?.setRuler(rulerOf(next), rulerShown(view()))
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

  /** 一時停止。止めた時に、型のどこで止まったかを出す */
  const [frozen, setFrozen] = createSignal(false)
  const [progress, setProgress] = createSignal('')
  createEffect(frozen, (next) => {
    if (!stage) return
    stage.character.frozen = next
    const p = stage.character.progress
    setProgress(p ? `${p.time.toFixed(2)} / ${p.duration.toFixed(2)} 秒` : '')
  })

  /** 撃つ (銃が跳ねるだけ) か、投げる (最中の動作が始まる)。できるかは domain の use */
  const fire = () => {
    const outcome = use(body())
    if (!outcome) return
    setBody(outcome.body)
    if (outcome.event === 'shot') stage?.character.shoot(shotOf(outcome.body))
  }
  /** 最中の動作の型が流れ終わったら、domain に終わりを知らせる。ローリングを繰り返しているなら、また転がる */
  onSettled(() => {
    if (!stage) return
    stage.character.onFinished = () => {
      if (body().act === null) return
      setBody((b) => {
        const done = finish(b)
        return (rolling() && roll(done)?.body) || done
      })
    }
  })
  /** アクションの段。ローリングは繰り返しを始める (試写の見せ方)、ほかは動き */
  const pickMotion = (motion: Motion) => {
    if (motion === 'roll') {
      setRolling(true)
      setBody((b) => roll(b)?.body ?? b)
      return
    }
    setRolling(false)
    setBody((b) => change(b, { gait: motion }))
  }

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
  createEffect(boneView, (next) => stage?.setBones(next, bonesOf(next).bodyOpacity))
  createEffect(skin, (next) => void stage?.character.setSkin(next))

  const row = <T extends string>(title: string, choices: readonly Choice<T>[], pick: (id: T) => void) => (
    <div class="cp-row">
      <div class="cp-title">{title}</div>
      <div class="cp-choices">
        <For each={choices}>
          {(choice) => (
            <button
              class={{ 'cp-choice': true, on: choice.on }}
              disabled={choice.off}
              onClick={() => pick(choice.id)}
            >
              {choice.label}
            </button>
          )}
        </For>
      </div>
    </div>
  )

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
        {row('骨', bonesOf(boneView()).choices, setBoneView)}
        <div class="cp-row">
          <div class="cp-title">明かり</div>
          <LightingPanel lighting={lighting()} change={setLighting} />
        </div>
        {row(
          '体',
          SKINS.map((s) => ({ id: s.id, label: s.label, on: s.id === skin(), off: false })),
          setSkin,
        )}
        {row('アクション', model().gaits, pickMotion)}
        {row('姿勢', model().stances, (stance) => setBody((b) => change(b, { stance })))}
        {row('持ち物', model().helds, (held) => setBody((b) => change(b, { held })))}
        <div class="cp-row">
          <div class="cp-title">構え</div>
          <div class="cp-choices">
            <For each={model().aims}>
              {(choice) => (
                <button class={{ 'cp-choice': true, on: choice.on }} disabled={choice.off} onClick={() => setBody((b) => change(b, { aiming: choice.id }))}>
                  {choice.label}
                </button>
              )}
            </For>
            <button class="cp-choice" disabled={model().fire.off} onClick={fire}>
              {model().fire.label}
            </button>
            {model().left !== null && <span class="cp-progress">{model().left}</span>}
            <button class="cp-choice" onClick={() => setBody(restock)}>
              補充
            </button>
          </div>
        </div>
        <div class="cp-row">
          <div class="cp-title">再生</div>
          <div class="cp-choices">
            <button class={{ 'cp-choice': true, on: frozen() }} onClick={() => setFrozen((f) => !f)}>
              {frozen() ? '再生' : '一時停止'}
            </button>
            {frozen() && <span class="cp-progress">{progress()}</span>}
          </div>
        </div>
        <div class="cp-verdict">{model().verdict}</div>
      </div>
    </div>
  )
}
