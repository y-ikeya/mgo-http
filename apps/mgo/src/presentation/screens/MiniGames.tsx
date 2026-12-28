import { useNavigate } from '@solidjs/router'
import { t } from '../../i18n'
import type { Identity } from '../../infra/auth/session'
import { usePadNav } from './padNav'
import './Lobby.css'
import './Home.css'

/**
 * ミニゲームの一覧 (/minigames、2026-12-27 本人)。**ひとりで遊ぶ小さな種目。**
 *
 * mgohttp の地形・体・銃をそのまま使って、対戦の外で遊べる物を並べる。いまはタイムアタックだけ。
 * 最初の画面と同じ大きな入口の形にする
 */
export default function MiniGames(props: { identity: Identity }) {
  const navigate = useNavigate()
  // クエリは持って行く (?server= などは先で読まれる。Home と同じ)
  const go = (path: string) => navigate(`${path}${location.search}`)
  // ○ で最初の画面へ戻る
  usePadNav({ back: () => go('/') })

  return (
    <div class="lobby">
      <header class="lobby-head">
        <div class="lobby-title">{t('minigames.title')}</div>
        <div class="lobby-who">
          {props.identity.displayName}
          <button class="lobby-signout" data-pad-skip onClick={() => go('/')}>
            {t('minigames.back')}
          </button>
        </div>
      </header>

      <div class="home-modes">
        <button class="home-mode" onClick={() => go('/minigames/time-attack')}>
          <span class="home-mode-label">{t('minigames.timeAttack')}</span>
          <span class="home-mode-hint">{t('minigames.timeAttackHint')}</span>
        </button>
      </div>
    </div>
  )
}
