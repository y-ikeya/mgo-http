/**
 * キャラの試写。**右で状態を選ぶと、左の体がその通りに動く。**
 *
 * 作った domain (体の状態の決まり) を目で確かめる画面。押せるか・何を流すかは viewmodel が答え、
 * ここはそれを並べるだけ
 */
import { For, createEffect, createSignal, onCleanup, onSettled } from 'solid-js'
import { change, type Body } from '../../domain/player/body'
import { poseOf } from '../viewmodel/pose'
import { SKINS, previewOf, rulerOf, startFrom, viewsOf, type Choice, type Skin, type View } from '../viewmodel/preview'
import { PreviewStage } from '../scene/previewStage'
import './CharacterPreview.css'

export default function CharacterPreview() {
  const start = startFrom(new URLSearchParams(location.search))
  const [body, setBody] = createSignal<Body>(start.body)
  const [skin, setSkin] = createSignal<Skin>(start.skin)
  const [view, setView] = createSignal<View>(start.view)
  const model = () => previewOf(body())
  let host!: HTMLDivElement
  let stage: PreviewStage | null = null

  onSettled(() => {
    stage = new PreviewStage(host)
    stage.character.setPose(poseOf(body()))
    stage.setRuler(rulerOf(body()))
    stage.setView(view())
    void stage.character.setSkin(skin())
  })
  onCleanup(() => stage?.dispose())

  createEffect(body, (next) => {
    stage?.character.setPose(poseOf(next))
    stage?.setRuler(rulerOf(next))
  })
  createEffect(view, (next) => stage?.setView(next))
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
      <div class="cp-view" ref={host} />
      <div class="cp-panel">
        {row('見方', viewsOf(view()), setView)}
        {row(
          '体',
          SKINS.map((s) => ({ id: s.id, label: s.label, on: s.id === skin(), off: false })),
          setSkin,
        )}
        {row('動き', model().gaits, (gait) => setBody((b) => change(b, { gait })))}
        {row('姿勢', model().stances, (stance) => setBody((b) => change(b, { stance })))}
        {row('持ち物', model().helds, (held) => setBody((b) => change(b, { held })))}
        <div class="cp-verdict">{model().verdict}</div>
      </div>
    </div>
  )
}
