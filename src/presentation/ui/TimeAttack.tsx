import { Show } from 'solid-js'
import { t } from '../../i18n'
import { formatRunTime } from '../../application/timeAttack'
import type { GameStats } from '../scene/stats'
import './TimeAttack.css'

/**
 * タイムアタック (ミニゲーム) の時計と点。画面上部の真ん中 (対戦の時計の場所)。
 *
 * ゴールしたら真ん中に時間と点を 1 回出す。**記録は残さない** (2026-12-27 本人)。
 * やり直しの釦は無い — 赤のトーチカへ戻ればやり直し (application/timeAttack.ts)
 */
export default function TimeAttack(props: { run: NonNullable<GameStats['timeAttack']> }) {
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
            {props.run.points} PTS · {props.run.takedowns} / {props.run.total} TARGETS
          </div>
          <div class="ta-hint">{t('ta.again')}</div>
        </div>
      </Show>
    </>
  )
}
