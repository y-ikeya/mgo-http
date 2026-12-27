import { createSignal, onSettled, Show } from 'solid-js'
import { createRouter, useNavigate } from '@solidjs/router'
import { AUTH_READY, restore, type Identity } from './infra/auth/session'
import { checkGpu } from './presentation/scene/util/gpu'
import GpuBlocked from './presentation/ui/GpuBlocked'
import Login from './presentation/screens/Login'
import Lobby from './presentation/screens/Lobby'
import Play from './presentation/screens/Play'
import Home from './presentation/screens/Home'
import Training from './presentation/screens/Training'
import MiniGames from './presentation/screens/MiniGames'
import TimeAttack from './presentation/screens/TimeAttack'
import './App.css'

/**
 * 画面の出し分け。
 *
 *   /              対戦か練習かを選ぶ
 *   /rooms         部屋の一覧
 *   /rooms/:room   対戦
 *   /rooms/:room/standby  試合前の支度 (待合室)。開き直せば部屋へ入り、今の段に書き換わる
 *   /training      練習の部屋へそのまま入る
 *
 * ログインしていなければ、どの経路でも入り口を出す。行き先を覚えたまま
 * 入り口を被せるだけなので、ログインしたらそのまま元の場所へ進む。
 */

/*
 * 誰として入っているか。**経路の定義がモジュール側に移った** (Solid Router 2 は
 * createRouter を 1 回だけ作る形) ので、各画面へ渡す identity もここに置く。
 * Router を出すのは identity がある間だけなので、画面が作られる時点で必ずある。
 */
const [identity, setIdentity] = createSignal<Identity | null>(null)

/**
 * 知らない経路は最初の画面へ。
 *
 * クエリを持ったまま飛ばす。`?server=` や `?panel=open` は
 * この先で読まれるので、ここで落とすと効かない
 * (手元の画面から本番のサーバーへ繋ぐ、ができなくなる)。
 */
function ToHome() {
  const navigate = useNavigate()
  navigate(`/${location.search}`, { replace: true })
  return null
}

const Router = createRouter({
  routes: [
    { path: '/', component: () => <Home identity={identity()!} /> },
    { path: '/training', component: () => <Training identity={identity()!} /> },
    // ミニゲーム (2026-12-27 本人)。一覧と、自分だけの部屋へそのまま入る種目
    { path: '/minigames', component: () => <MiniGames identity={identity()!} /> },
    { path: '/minigames/time-attack', component: () => <TimeAttack identity={identity()!} /> },
    { path: '/rooms', component: () => <Lobby identity={identity()!} /> },
    { path: '/rooms/:room', component: () => <Play identity={identity()!} /> },
    /*
     * 試合の札を付けた形。**画面は同じ** — 部屋に入って、いま走って
     * いる試合の札が届いたらそちらへ書き換わる。古い札で入っても
     * 部屋へは入れる (その試合はもう無いので、今の札に置き換わる)。
     */
    { path: '/rooms/:room/standby', component: () => <Play identity={identity()!} /> },
    { path: '/rooms/:room/match/:match', component: () => <Play identity={identity()!} /> },
    { path: '*404', component: ToHome },
  ],
})

export default function App() {
  const [checking, setChecking] = createSignal(AUTH_READY)

  // 前回の token が生きていれば入り直さない
  onSettled(() => {
    if (!AUTH_READY) return
    void restore().then((restored) => {
      setIdentity(restored)
      setChecking(false)
    })
  })

  /**
   * 描ける機械か。**ログインより手前で見る。**
   *
   * 判定に通信は要らない (画面を 1 枚も描かずに、環境として分かる) ので、
   * 部屋に入る前どころか、名前を入れる前に止められる。直し方を出しても
   * 直さずに進める意味が無いので、逃げ道は置かない。
   */
  const gpu = checkGpu()

  return (
    <>
      <Show when={!gpu.ok}>
        <GpuBlocked verdict={gpu} />
      </Show>

      <Show when={gpu.ok && !AUTH_READY}>
        <div class="app-misconfigured">
          .env に VITE_SUPABASE_URL と VITE_SUPABASE_ANON_KEY が要る
        </div>
      </Show>

      <Show when={gpu.ok && AUTH_READY && !checking() && !identity()}>
        <Login onDone={setIdentity} />
      </Show>

      <Show when={gpu.ok && identity()}>
        <Router>{(props) => props.children}</Router>
      </Show>
    </>
  )
}
