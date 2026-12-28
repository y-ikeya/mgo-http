import { Show } from 'solid-js'
import { t } from '../../i18n'
import { formatRunTime } from '../../domain/match/timeAttack'
import type { GameStats } from '../scene/stats'
import './TimeAttack.css'

/**
 * タイムアタック (ミニゲーム) の時計と点。画面上部の真ん中 (対戦の時計の場所)。
 *
 * ゴールしたら真ん中に時間と点と再挑戦の釦を出す。**記録は残さない** (2026-12-27 本人)。
 * やり直すのは再挑戦の釦だけ (2026-12-28 本人)。倒されても時計は止まらない
 */
/** 0..1 を「42%」の形に */
const percent = (rate: number) => `${Math.round(rate * 100)}%`

export default function TimeAttack(props: { run: NonNullable<GameStats['timeAttack']>; onRetry: () => void }) {
  return (
    <>
      <div class="ta-bar">
        <div class="ta-time">{formatRunTime(props.run.elapsed)}</div>
        <div class="ta-points">
          {props.run.points} <span class="ta-unit">PTS</span>
          {/* 残りの的。全部倒したかどうかがゴールの前に分かる */}
          <span class="ta-left">
            {props.run.total - props.run.takedowns} <span class="ta-unit">/ {props.run.total} LEFT</span>
          </span>
        </div>
        <Show when={props.run.phase === 'ready'}>
          <div class="ta-hint">{t('ta.ready')}</div>
        </Show>
      </div>
      <Show when={props.run.phase === 'done'}>
        <div class="ta-result">
          <div class="ta-result-title">{t('ta.goal')}</div>
          <div class="ta-result-time">{formatRunTime(props.run.elapsed)}</div>
          <div class="ta-result-points">
            {props.run.points} PTS · {props.run.takedowns} / {props.run.total} TARGETS · {props.run.deaths} DEATHS
          </div>
          {/* 命中率。撃った弾のうち、的の体 (頭も含む) と頭に当たった割合 */}
          <div class="ta-result-accuracy">
            HIT {percent(props.run.accuracy.hit)} · HEADSHOT {percent(props.run.accuracy.head)}
          </div>
          <button class="ta-retry" onClick={() => props.onRetry()}>
            {t('ta.retry')}
          </button>
        </div>
      </Show>
    </>
  )
}
