/**
 * 見方を選ぶ立方体。**[3D] と、立方体の 6 面の展開図。** 面を押すとその面から見る。
 *
 * 回した立方体だと 3 面しか見えず残りが押せないので、6 面は十字の展開図に並べる
 * (上の下に前、前の左右に右・左、右の先に後、前の下に下)。色は軸ごと — X (右・左) は赤、Y (上・下) は緑、
 * Z (前・後) は青。体の側の面 (前・右・上) を濃く、裏 (後・左・下) を薄く
 */
import { For } from 'solid-js'
import type { Choice, View } from '../viewmodel/preview'
import './ViewCube.css'

/** 展開図の升目 (列, 行)。前を真ん中に、見る人から見た左右で並べる (前の右隣が右面) */
const NET: Record<Exclude<View, 'perspective'>, { readonly col: number; readonly row: number }> = {
  top: { col: 2, row: 1 },
  left: { col: 1, row: 2 },
  front: { col: 2, row: 2 },
  right: { col: 3, row: 2 },
  back: { col: 4, row: 2 },
  bottom: { col: 2, row: 3 },
}

export default function ViewCube(props: { choices: readonly Choice<View>[]; pick: (view: View) => void }) {
  const solid = () => props.choices.find((c) => c.id === 'perspective')
  const faces = () => props.choices.filter((c) => c.id !== 'perspective')
  return (
    <div class="vc">
      <button class={{ 'vc-3d': true, on: solid()?.on === true }} onClick={() => props.pick('perspective')} title="3D (回して見る)">
        {/* 3 面に色の付いた立方体 (上・前・右) */}
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <polygon class="vc-top" points="20,4 35,12 20,20 5,12" />
          <polygon class="vc-front" points="5,12 20,20 20,36 5,28" />
          <polygon class="vc-right" points="20,20 35,12 35,28 20,36" />
        </svg>
        <span>3D</span>
      </button>
      <div class="vc-net">
        <For each={faces()}>
          {(face) => {
            const cell = NET[face.id as Exclude<View, 'perspective'>]
            return (
              <button
                class={{ 'vc-face': true, [`vc-${face.id}`]: true, on: face.on }}
                style={{ 'grid-column': String(cell.col), 'grid-row': String(cell.row) }}
                onClick={() => props.pick(face.id)}
                title={`${face.label}から見る`}
              >
                {face.label}
              </button>
            )
          }}
        </For>
      </div>
    </div>
  )
}
