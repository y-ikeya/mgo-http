import { createMemo, Loading, Show } from 'solid-js'
import { t } from '../../i18n'
import { fetchTrainingRoom } from '../../infra/api/rooms'
import type { Identity } from '../../infra/auth/session'
import Play from './Play'
import './Lobby.css'

/**
 * 練習 (/training)。**自分だけの練習部屋へそのまま入る。**
 *
 * 入る部屋はサーバーに訊く (GET /training)。手元のサーバーなら検証場 (foxtrot、
 * 段・窓・梯子・的が揃っている)、公開しているサーバーは更地の練習場 (golf)。
 */
async function trainingRoom(): Promise<string> {
  try {
    return await fetchTrainingRoom()
  } catch {
    return 'golf'
  }
}

export default function Training(props: { identity: Identity }) {
  const room = createMemo(() => trainingRoom())
  return (
    <Loading
      fallback={
        <div class="lobby">
          <div class="lobby-empty">{t('lobby.loading')}</div>
        </div>
      }
    >
      {/*
        **部屋名が届いてから Play を作る。** Play は生成時に props.room の有無を
        1 回だけ読んで練習かどうかを決めるので、未着の値を生成途中で読ませない。
        Loading だけに寄せず、Solid 1 時代と同じ Show の形を内側に残す。
      */}
      <Show when={room()}>{(name) => <Play identity={props.identity} room={name()} />}</Show>
    </Loading>
  )
}
