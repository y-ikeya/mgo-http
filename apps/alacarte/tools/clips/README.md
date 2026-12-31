# alacarte だけの型

`tools/in_place.ts` が写し (`public/models/`) を作る時に、ここの `<型の名前>.glb` で同じ名前の型を差し替える。
中身は骨格と型 1 本だけ。共有の `packages/assets` は変えない。

| 型 | 直したこと | 元 |
|---|---|---|
| `hang_climb` | 体を引き上げる間 (1〜11 コマ)、手を縁に留める (IK)。12〜15 コマで元の動きへ戻す。全体を 0.32m 上げて、始めの手を `hang_drop` の終わり (1.75m) にそろえた | `tools/raw/BracedHangToCrouch.fbx` |
| `hang_left` / `hang_right` | 腰を 0.59m 下げて、始めの手を 1.75m にそろえた。動きは変えていない | `tools/raw/BracedHangLeft.fbx` / `BracedHangRight.fbx` を `tools/retarget_clip.py` に通した物 |
| `hang_release` | 新しく組んだ型 (宿題 11)。ぶら下がって待つ形から 0.2 秒で手を離して足を下ろし、`jump down` の 10 コマ目 (足が床に着く直前) へつないで、膝で受けて立つ。宙で脚を縮める `jump loop` は入れない (試写では体が落ちないので、宙に浮いて見えた。2026-12-30 本人「落下中のモーションになってる」)。腕は足が床に着くまでに `rifle_relaxed_idle` の腕 (共有の soldier.glb から取った) で、持ち方 (standHold) が合い、立つ型へ腕が跳ばずにつながる。腰の前後はぶら下がりの位置にそろえた。グリップが尽きた時も同じ型 | `tools/raw/ProRiflePack/jump down.fbx` |
| `hang_release_hard` | 新しく組んだ型 (宿題 12、強着地)。ぶら下がりから 0.2 秒で `hardLanding` の 3 コマ目 (足が床に着く所) へつなぎ、深くかがんで堪えて起き上がる (2.13 秒)。腕は `rifle_relaxed_idle` の腕。宙の形 (1〜2 コマ目) は使わない | `tools/raw/HardLanding.fbx` |
| `hang_release_fatal` | 落ちて死ぬ時の着地 (dropFatal)。ぶら下がりから 0.2 秒で `hardLanding` の 3 コマ目へつなぎ、12 コマ目まで堪えて、0.27 秒で `crouch_death` の始めの形へ移して終わる (0.77 秒)。終わると domain がしゃがみで死んでいるにするので、そのまま `crouch_death` が流れて崩れる (2026-12-30 本人「しっかり着地した上で死んで欲しい」) | `tools/raw/HardLanding.fbx` / `CrouchFrontDeath.fbx` |
| `idle_unarmed` | 素手で立ち止まる (6 秒の輪)。Mixamo の Breathing Idle をそのまま | `tools/raw/BreathingIdle.fbx` |
| `crouch_idle_unarmed` | 素手でしゃがんで止まる。体は共有の glb の `crouch_idle` (ライフル)、腕は素手のしゃがみ歩き `crouch_unarmed` の腕を 1 周ならした形 (左手は膝の上、右手は腰の横)。どちらも共有の soldier glb から骨の向きで写した | 共有の `soldier.glb` |
| `idle_grenade`・`crouch_idle_grenade`・`crawl_f_grenade`・`walk_grenade`・`run_grenade`・`crouch_walk_grenade` | 手榴弾を持つ時。素手の型 (`idle_unarmed`・`crouch_idle_unarmed`・`crawl_f`・`walk_unarmed`・`run_unarmed`・`crouch_unarmed`) の**右手の指だけ**を握りにした。指はライフルの右手 (`rifle_relaxed_idle`) の握りで、人差し指は中指と同じ曲げ (引き金に掛けない)。手榴弾の置き場所は `tools/holds/export_grenade_hold.py` が見本 (`grenade_hold`) から書き出す。**`crouch_walk_grenade` は頭が 41cm 上がったので、混ぜる道具 (LOWER_ONLY) で腰を下げ膝を曲げて 15cm に抑えた** (元は Blender の `src_crouch_walk_grenade`) | 共有の `soldier.glb` / `tools/raw/BreathingIdle.fbx` |
| `throw_windup`・`throw_release` | 共有の型を直した写し。元は足を前後に入れ替えて 2 歩踏み込む (体の位置は止めるので、その場で足踏みに見えた)。**下半身 (腰・両脚) を投げる構え (左足が前、右足が後ろ。元の構えの最後のコマ) で止めた** — 構えは始めの 8 コマで足を揃えた形から移す。右の上腕が骨の軸まわりに 116° 捻れて肩の皮が絞れていたので、捻りを構え始めと同じくらい (-4°) に戻し、前腕の向きは元のまま (2026-12-31 本人) | 共有の `soldier.glb` |
| `throw_windup_walk`・`throw_windup_run`・`throw_windup_crouch`・`throw_windup_crouch_walk` | 手榴弾を構えたまま動く・しゃがむ。`tools/compose/compose_upper_lower.py` が作る: 上半身は `throw_windup` の最後の形、下半身は `walk_grenade`・`run_grenade`・`crouch_idle_grenade`・`crouch_walk_grenade`。胸 (Spine2) の向きをコマごとに構えの型と同じにそろえ、腰との差は背骨 3 本に分けて回す。**`throw_windup_crouch_walk` は頭が 47cm 上がったので 15cm に抑えた** (基準は `throw_windup_crouch`) | 上の型から |
| `throw_release_crouch` | しゃがんで投げる。混ぜる道具で上半身は `throw_release` をコマごとに、下半身は `crouch_idle_grenade` の 1 コマ目で止めた。今までは立って投げる型を流していて、投げる間だけ立ち上がっていた | 上の型から |
| `rifle_aim_walk`・`rifle_aim_run`・`rifle_crouch_aim_walk`・`rifle_crouch_aim_run` | M4 を構えて動く。`tools/compose/compose_upper_lower.py` が作る: 上半身は `rifle_aim`・`rifle_crouch_aim`、下半身は `walk`・`relaxed_run`・`crouch_f`・`rifle_crouch_run` (どれも共有の glb の型を `tools/compose/import_glb_clips.py` で `glb_<名前>` に写した物)。**しゃがんで構えて歩くは頭が 24cm 上がったので、腰を下げて膝を曲げ 15cm に抑えた** (表の「頭の上がり」) | 共有の `soldier.glb` |
| `rifle_roll` | M4 を持って転がる。共有の `roll` は起き上がりで M4 を目の高さに構えるので、混ぜる道具 (TAIL) で、腕は 28 コマ目から、背骨・首は 40 コマ目から `rifle_relaxed_idle` の形へ移し、最後のコマでそろえた。**始めも元は構えている (手が 1.25m) ので、1 コマ目は腕を `rifle_relaxed_idle` の形にし、8 コマ目までに元の型の腕へ移した**。体 (腰の位置・向き、背骨・首) も同じく 1 コマ目を立つ形にし、8 コマ目までに元の型へ移す (足は元の位置に残して膝で合わせる)。元は前かがみ (頭 1.30m) で始まり、続けて転がると頭が跳んだ。終わりも腰の向きと高さを 40 コマ目から立つ形へ移した | 共有の `soldier.glb` |
| `reload_crouch` | しゃがんでリロードする。混ぜる道具で上半身は `reload` をコマごとに、下半身は `rifle_crouch_relaxed` (床に着けた写し) で止めた。今までは立ちの `reload` を流していて、リロードの間だけ立ち上がっていた | 共有の `soldier.glb` |
| `roll_unarmed`・`roll_grenade` | 素手・手榴弾で転がる。体は共有の `roll`、腕は Mixamo の DiveRoll (`tools/raw/DiveRoll.fbx`。跳び込む型なので体は使わない) から借りた。手が床に着く・頭が一番低い・立ち上がる所でコマを対応させた (混ぜる道具の ARMS_FROM)。始めと終わりは `rifle_roll` と同じく立つ形 (`idle_unarmed`・`idle_grenade`) にそろえた。手榴弾は右手の指を握ったまま | 共有の `soldier.glb`・Mixamo |
| `rifle_walk` | M4 を持って立って歩く (構えていない)。混ぜる道具で上半身は `rifle_relaxed_idle`、下半身は `walk`。今までは素手の `walk` を代わりに流していた。胸は `walk_grenade` の揺れを足の運びに合わせて借りる (肩と M4 も揺れる) | 共有の `soldier.glb` |
| `rifle_crouch_walk` | M4 を持ってしゃがんで歩く (構えていない)。混ぜる道具で上半身は `rifle_crouch_relaxed`、下半身は `crouch_f`。頭の上がりは 15cm に抑えた。胸は手榴弾のしゃがみ歩きの揺れを借りる | 共有の `soldier.glb` |
| `prone_to_crouch`・`crouch_to_prone` | 伏せ ⇔ しゃがみ (domain の proneRise・proneDown)。M4 を持って伏せから片膝を突くまで起き上がる Mixamo の型 (35 コマ)。**型の腰の高さがこの体に合わず床に 6〜14cm 埋まっていたので、コマごとに体の一番低い点が床 (+1cm) に来るよう腰を上げた** (前後 5 コマでならす)。しゃがみから伏せるは、同じコマを逆に並べた物 (2026-12-31 本人「一旦これつかっちゃうか」) | `tools/raw/Prone2Crouch.fbx` |
| `prone_to_crouch_unarmed`・`crouch_to_prone_unarmed`・`prone_to_crouch_grenade`・`crouch_to_prone_grenade` | 素手・手榴弾の伏せ ⇔ しゃがみ。体 (腕より外) は上の M4 の型 (床に埋めない直しの後)。腕は、伏せの形 (`crawl_f_grenade` の 1 コマ目) からしゃがみの形 (`crouch_idle_unarmed`・`crouch_idle_grenade` の 1 コマ目) へ、型の進みに合わせて移す。素手は右手の指を開いた形、手榴弾は握ったまま | 上の型から |

書き出しは Blender から (2026-12-30)。体の形と絵は入れない (骨格だけ選んで書き出す)。

X Bot は体つきを soldier の骨に合わせて作り直した体 (`../bodies/soldier_xbot.glb`) を使うので、ここの型がそのまま合う。
| `rifle_crouch_relaxed`・`rifle_crouch_aim`・`rifle_prone_relaxed`・`rifle_prone_aim`・`rifle_aim`・`prone_throw_windup`・`prone_throw_release`・`prone_death` | 床に着けた (宿題 2)。混ぜる道具 (GROUND) が腰を上下に一定量ずらし、体の一番低い所を立って待つ型 (`idle_unarmed`) にそろえる。動きの形は変えない。元はしゃがんで構えると 7cm・しゃがむと 4cm・伏せて投げると 11〜16cm・伏せて死ぬと 7〜14cm めり込み、伏せは 6cm・立って構えると 3cm 浮いていた | 共有の `soldier.glb` |
| `rifle_aim`・`throw_windup` (頭) | 構えの出し入れで頭を動かさない (宿題 6、3cm 以内)。混ぜる道具 (HEAD_MATCH) が、足を床に残したまま膝を伸ばして腰を上げ、頭の平均を構えない時 (`rifle_relaxed_idle`・`idle_grenade`) の 3cm 下までにした (`rifle_aim` +1.9cm、`throw_windup` +1.6cm)。しゃがみ・伏せの M4 は床を直すと 3cm 以内に収まった。伏せて振りかぶる型は、肘を突いて上半身を起こすのが動きなので外した (2026-12-31 本人) | 上の型から |
| `crouch_unarmed` | 素手でしゃがんで歩く・走る。共有の型は頭が止まる時 (`crouch_idle_unarmed`) より 41cm 上がったので、混ぜる道具 (LOWER_ONLY) で腰を 26cm 下げ、足は元の位置に残して膝を曲げ 15cm に抑えた (2026-12-31 本人「素手のしゃがむが頭の高さ高いかも」) | 共有の `soldier.glb` |
| `rifle_roll_crouch`・`roll_unarmed_crouch`・`roll_grenade_crouch`・`vault_crouch`・`vault_up_crouch` | しゃがんで転がる・跳び越える・乗り越えると、しゃがんで終わる (domain の ENDS、2026-12-31 本人「しゃがんだまま roll した場合は crouch で終わって欲しい」)。混ぜる道具 (EASE) が、脚も含めた全身を、1 コマ目はしゃがんで止まる形 (`rifle_crouch_relaxed`・`crouch_idle_unarmed`・`crouch_idle_grenade`) に、最後のコマも同じ形にする (転がりは 8 コマ目まで・30 コマ目から、跳び越えは 6 コマ目まで・26 (乗り越えは 22) コマ目から)。腰の高さは足からの差で合わせる (乗り越えは台の上でしゃがむ)。形を移す間に元の型より床へめり込んだ分は腰を上げる。跳び越え・乗り越えは持ち物によらず 1 本 (腕は M4) | 共有の `soldier.glb` (`roll`・`vault`・`vault_up`)・上の型から |
