"""
上半身と下半身を混ぜた型を作る (2026-12-31 本人「B かな」)。試写は全身 1 本の型を流すだけなので、混ぜるのは前もってここで。

    開いている Blender (MCP) で:  sys.argv = ['blender', '--', <ROOT>, <作る型>...]; exec(open(<この道具>).read())
    手で:  $BLENDER -b tools/raw/hangfixing.blend --python apps/alacarte/tools/compose/compose_upper_lower.py -- <ROOT>

--- 混ぜ方 ---
下半身 (腰と、背骨より下の骨) は LOWER の型をそのまま。上半身 (背骨から上: 背骨・首・頭・肩・腕・指) は UPPER の型の
1 コマ (構えの最後の形) を全コマに置く。

**腰の向きの差は、胸の向きを合わせて消す** (本人「気にしたいのは下半身と上半身の Z 軸回転方向のずれ」)。
上半身の骨は腰からの相対なので、そのまま載せると腰の向きの差だけ上半身が回る (構えは腰を +35° 開くので、
歩きの腰に載せると頭が -29° 右を向いた)。コマごとに、胸 (Spine2) の向き (骨格の空間) を UPPER の型の胸と
同じにし、その差は背骨 3 本に 1/3 ずつ分けて回す (1 本で回すとそこで折れる)。歩きの腰の揺れも背骨が吸う。

Soldier の骨格に書き、書き出す。.blend は保存しない
"""
import bpy, sys, os, json, struct, math
from mathutils import Matrix, Quaternion, Vector

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
ROOT = argv[0] if argv else '/Users/yuma/workspace/mgo2http'
OUT_DIR = os.path.join(ROOT, 'apps/alacarte/tools/clips')
ARMATURE = 'Soldier'

# 作る型 → (上半身の型, その型の何コマ目 (-1 = 最後), 下半身の型[, 頭の上がり (m)[, 基準の型]])
# 何コマ目を '*' にすると、上半身の型を全コマ流し、下半身の型は 1 コマ目で止める (上半身だけ動く型。しゃがんで投げるなど)
# 頭の上がり: 動く間の頭の高さ (平均) を、基準の型 (無ければ上半身の型。止まっている全身の形) の 1 コマ目の頭よりこれだけ上までに抑える。
# 腰を下げ、足は元の位置に残して膝を深く曲げる (2 本の骨の IK)。共有のしゃがみ歩きは高く、構えて止まる時より
# 頭が 25cm 上がったので 15cm に抑えた (2026-12-31 本人「15cm くらいの上げにしてくれない？」)
TABLE = {
    'throw_windup_walk': ('throw_windup', -1, 'walk_grenade'),
    'throw_windup_run': ('throw_windup', -1, 'run_grenade'),
    'throw_windup_crouch': ('throw_windup', -1, 'crouch_idle_grenade'),
    # しゃがみ歩きは高い (しゃがんで止まる時より頭が 47cm 上がった) ので、しゃがんで構えて止まる型を基準に 15cm に抑える
    'throw_windup_crouch_walk': ('throw_windup', -1, 'src_crouch_walk_grenade', 0.15, 'throw_windup_crouch'),
    # しゃがんで投げる。今までは立って投げる throw_release を流していて、投げる間だけ立ち上がっていた (本人「crouch しながら granade を throw できてないよ」)
    'throw_release_crouch': ('throw_release', '*', 'crouch_idle_grenade'),
    # しゃがんで振りかぶる (構えた時の動作 windup)。今まではしゃがむと振りかぶり切った形 (throw_windup_crouch) をすぐ見せていて、
    # 懐から出す所が無かった (2027-01-02 本人「crouch の時に granade をかまえると懐から出すモーションが省略される」)
    'crouch_throw_windup': ('throw_windup', '*', 'crouch_idle_grenade'),
    # しゃがんでリロードする。今までは立ちの reload を流していて、リロードの間だけ立ち上がっていた (本人「しゃがんでリロードやって」)
    'reload_crouch': ('glb_reload', '*', 'rifle_crouch_relaxed'),
    # M4 を構えて動く (2026-12-31)。元は共有の glb の型 (import_glb_clips.py で glb_<名前> に写す)。伏せて這うのは腕で這うので混ぜない
    'rifle_aim_walk': ('glb_rifle_aim', 1, 'glb_walk'),
    'rifle_aim_run': ('glb_rifle_aim', 1, 'glb_relaxed_run'),
    'rifle_crouch_aim_walk': ('rifle_crouch_aim', 1, 'glb_crouch_f', 0.15),
    'rifle_crouch_aim_run': ('rifle_crouch_aim', 1, 'glb_rifle_crouch_run', 0.15),
    # M4 を持って立って歩く (構えていない)。今までは素手の walk を代わりに流していた (本人「m4 の stand walk ってまだないの？」)
    'rifle_walk': ('glb_rifle_relaxed_idle', 1, 'glb_walk'),
    # M4 を持ってしゃがんで歩く (構えていない)。今までは素手の crouch_f を代わりに流していた
    'rifle_crouch_walk': ('rifle_crouch_relaxed', 1, 'glb_crouch_f', 0.15),
}
# 胸の揺れを別の型から借りる → 揺れの型。上の混ぜ方だと胸は 1 コマの向きのまま止まるので、揺れの型の胸が
# 平均の向きからどれだけ回っているか (骨格の空間) を、コマごとに胸の向きへ足す。腕は胸に付いているので M4 も一緒に揺れる。
# 歩く速さが違うので、左足が一番前に出るコマ同士を対応させ、間は線形に割る
# (2026-12-31 本人「granade をもって walk する時の肩の動きを m4 にもいれてくれる？m4 の時上半身が静止しててこわい」)
SWAY = {
    'rifle_walk': 'walk_grenade',
    'rifle_crouch_walk': 'src_crouch_walk_grenade',
}
# 混ぜずに、頭の上がりだけ抑える型 → (元の型, 基準の型, 頭の上がり (m))。元の型は同じ名前で書き戻さないよう src_ にとっておく
# (src_crouch_walk_grenade は、共有の crouch_unarmed を写して右手の指を握りにした物。2026-12-31 本人「granade の walk さ、なんか頭高くない？」)
LOWER_ONLY = {
    'crouch_walk_grenade': ('src_crouch_walk_grenade', 'crouch_idle_grenade', 0.15),
    # 素手のしゃがみ歩き (しゃがんで走る時も)。共有の型は頭が 42cm 上がった (2026-12-31 本人「素手のしゃがむが頭の高さ高いかも」)
    'crouch_unarmed': ('glb_crouch_unarmed', 'crouch_idle_unarmed', 0.15),
}
# 型の始めと終わりを別の形にする → (元の型, 形の型 (1 コマ目), 腕を移し始めるコマ, 背骨・首を移し始めるコマ, 腕を元の型へ移し終えるコマ)。
# 終わり: 移し始めのコマから最後のコマまで、骨の向きを smoothstep で移し、最後のコマで形の型にそろえる
# (腕は Left/RightShoulder より下、背骨・首は Spine より下の残り)。
# 始め: 1 コマ目は腕を形の型にし、移し終えるコマまでに元の型の腕へ移す (0 なら始めは触らない)。
# 6 つ目を書くと、体 (腰・背骨・首) も同じように、1 コマ目を形の型にしてそのコマまでに元の型へ移す。
# rifle_roll: 共有の roll は起き上がりで M4 を目の高さに構える。構えずに M4 を持って立つ形で終える
# (2026-12-31 本人「いったん m4 の場合だけ roll 終了時に構えないやつをつくってみて」)。腕は 31 コマ目から上がり始める。
# 始めも 1 コマ目は構えている (手が 1.25m) ので、M4 を持って立つ形から入る (本人「最初の 3 コマくらいで m4 を構えちゃってる」)。
# 元の型の腕は 7〜10 コマ目で下がりきるので、8 コマ目までに移す。
# 体 (腰の位置・向き、背骨・首) も 1 コマ目を形の型にし、8 コマ目までに元の型へ移す。足は元の型の位置に残す。
# 終わりも腰の向きと高さを、背骨・首と同じく 40 コマ目から形の型へ移す (続けて転がった時に頭が縦 3cm・横 8cm 跳んだ)。
# 元は 1 コマ目から前かがみ (頭 1.30m・腰 0.81m) で、転がり終わり (頭 1.48m) から続けて転がると頭が跳んだ
# (本人「roll を連続で行うと前の motion の終わりと次のスタートでズレるっていうのが気持ち悪い」)
TAIL = {
    'rifle_roll': ('glb_roll', 'glb_rifle_relaxed_idle', 28, 40, 8, 8),
    # 素手・手榴弾のローリング。元の型は下の ARMS_FROM で作る (roll の体に DiveRoll の腕)
    'roll_unarmed': ('arms_roll_unarmed', 'idle_unarmed', 28, 40, 8, 8),
    'roll_grenade': ('arms_roll_grenade', 'idle_grenade', 28, 40, 8, 8),
}
# 全身の始めと終わりを別の形にする → (元の型, 始めの形の型, 終わりの形の型, 始めの形から元の型へ移し終えるコマ, 終わりの形へ移し始めるコマ)。
# TAIL と違い、脚も含めて全部の骨を移す (しゃがむ形で始めて・終えるには脚の形も変わるから)。腰の高さは足の高さからの差で合わせる
# (上へ乗り越える型は台の上で終わる)。前後左右の位置は元の型のまま。
# しゃがんで転がる・跳び越えると、しゃがんで終わる (2026-12-31 本人「しゃがんだまま roll した場合は crouch で終わって欲しい」)。
# 転がる型は 25 コマ目で腰が一番低く (0.19m)、そこから起き上がるので、22 コマ目からしゃがむ形へ移す。
# 6 つ目を書くと、そのコマから後は頭を終わりの形の頭より上げない (腰を下げ、足は残して膝を曲げる)。
# 形を移すだけだと起き上がりの勢いで頭が 1.18m (しゃがむ形より 21cm 上) まで上がった (2026-12-31 本人「後半でもっと立たないように」)
EASE = {
    'rifle_roll_crouch': ('glb_roll', 'rifle_crouch_relaxed', 'rifle_crouch_relaxed', 8, 22, 25),
    'roll_unarmed_crouch': ('arms_roll_unarmed', 'crouch_idle_unarmed', 'crouch_idle_unarmed', 8, 22, 25),
    'roll_grenade_crouch': ('arms_roll_grenade', 'crouch_idle_grenade', 'crouch_idle_grenade', 8, 22, 25),
    'vault_crouch': ('glb_vault', 'rifle_crouch_relaxed', 'rifle_crouch_relaxed', 6, 26),
    'vault_up_crouch': ('glb_vault_up', 'rifle_crouch_relaxed', 'rifle_crouch_relaxed', 6, 22),
}
# 型をつなぐ → (前の型, 重ね始めるコマ, 後ろの型[, 後ろの型を使い始めるコマ, 重ねるコマ数, 後ろの型の速さ, 終わりの形])。
# 前の型の「重ね始めるコマ」から、後ろの型と両方を動かしたまま重ねて移す。後ろの型は足の真ん中を前の型にそろえる。
# 終わりの形を書くと、最後の 10 コマでその型の 1 コマ目へ移す (終わって止まる型へ跳ばない)。
# 長押しで伏せて終わる転がり (application の ROLL_HOLD、2026-12-31 本人「ローリングから prone は？」「ローリングの勢いのまま伏せる」
# 「head がナチュラルに Z 軸と前後に動いてるか、急に止まったり上下が急にガクガクしたりしてないか」): 転がりの 28 コマ目 (起き上がる
# 途中、頭 0.65m) から 12 コマ、しゃがみから伏せる型の 9 コマ目から 1.25 倍で重ねる。頭は 0.94m までしか上がらない。
# 前は止まった形 (転がりの 32 コマ目) から移していて、継ぎ目で前へ進む速さが 1/3 に落ち、上下も 3 コマ止まった。
# 伏せる型は別の場所で焼かれていて、そろえないと頭が前へ 4m 跳んだ (試写は腰の前後左右を固定するので見えない。mgo の運び方だと跳ぶ)。
# 伏せて止まる型へ移る所で頭が前後に 15cm 跳んだので、終わりの形をそろえる。
# 転がりの途中で型が替わって同じ時間から続けるので、前の型は替わる前の型 (立ち: rifle_roll など、しゃがみ: <型>_crouch) そのもの。
# 転がりの終わりを伏せる形へ直に移すと、膝を突いて後ろへ伸びた脛が床に潜って体が持ち上がり、頭が 1.4m まで上がった
CHAIN = {
    'rifle_roll_prone': ('rifle_roll', 28, 'crouch_to_prone', 9, 12, 1.25, 'rifle_prone_relaxed'),
    'roll_unarmed_prone': ('roll_unarmed', 28, 'crouch_to_prone_unarmed', 9, 12, 1.25, 'glb_crawl_f'),
    'roll_grenade_prone': ('roll_grenade', 28, 'crouch_to_prone_grenade', 9, 12, 1.25, 'crawl_f_grenade'),
    'rifle_roll_crouch_prone': ('rifle_roll_crouch', 28, 'crouch_to_prone', 9, 12, 1.25, 'rifle_prone_relaxed'),
    'roll_unarmed_crouch_prone': ('roll_unarmed_crouch', 28, 'crouch_to_prone_unarmed', 9, 12, 1.25, 'glb_crawl_f'),
    'roll_grenade_crouch_prone': ('roll_grenade_crouch', 28, 'crouch_to_prone_grenade', 9, 12, 1.25, 'crawl_f_grenade'),
}
# 立ち上がる → (前の型, 重ね始めるコマ, 立って待つ型, 腕の作り方)。元は Mixamo の Crouch2Standing (tools/raw/Crouch2Standing.fbx、
# Prone2Crouch と同じ組の型で M4 を持っている。Blender の mx_crouch_to_stand)。始めに足が床に 9cm 埋まるので、コマごとに体の
# 一番低い点を床へ上げる。最後は銃を構えて上げる型なので、終わりへ向けて立って待つ形へ移す (最後のコマは立って待つ型と同じ)。
# 伏せから立つ (domain の proneStand、2026-12-31 本人「prone から stand になる時にモーションが欲しい」「Prone2Crouch の後半部分を
# うまく編集して Crouch2Stand をくっ付ければ」「もう少し滑らかにつないで」): 伏せからしゃがむ型の 20 コマ目 (片膝を突いて腰が
# 上がっている途中) から 8 コマ、Crouch2Standing の 3 コマ目からと**両方を動かしたまま重ねて**移す。前は止まった形 (前の型の
# 28 コマ目) から移していて、頭が 1.0m で 0.4 秒止まった。足の真ん中は前の型にそろえる。
# しゃがみから立つ (crouchStand、本人「crouch から stand」): 前の型にしゃがんで待つ型を書き、重ね始めるコマを 0 にすると、
# その形から Crouch2Standing の 5 コマ目へ 6 コマで移す。
# 腕が 'arms' の物は、元の型の腕を使わず、前の型の腕から立って待つ形の腕へ移す。元の型は途中で M4 を目の高さへ構えるので、
# M4 の型も 'arms' にする (2027-01-01 本人「crouch から stand の時に m4 を一瞬構えてない？」。手が頭の 10cm 下まで上がっていた)。
# 腕に型の名前を書いた物は、1 コマ目からその型 (伏せて待つ形) の腕で始め、立って待つ形の腕へ移す。M4 の伏せからしゃがむ型は
# Mixamo の腕のままで、1 コマ目から銃口を 15〜23° 上へ向け手を頭の近くへ上げている (伏せて待つ形は下へ 7°、本人「prone2stand も見直して」)。
# 伏せの腕から立ちの腕へ直に移すと途中で両手が 56cm 開いた (銃から左手が離れる) ので、しゃがんで待つ形の腕を、頭がしゃがみの
# 高さに来るコマ (STAND_UP_CROUCH_AT) に挟む
STAND_UP_CROUCH_AT = 24
STAND_UP = {
    'prone_to_stand': ('prone_to_crouch', 20, 'glb_rifle_relaxed_idle', ('rifle_prone_relaxed', 'rifle_crouch_relaxed')),
    'prone_to_stand_unarmed': ('prone_to_crouch_unarmed', 20, 'idle_unarmed', 'arms'),
    'prone_to_stand_grenade': ('prone_to_crouch_grenade', 20, 'idle_grenade', 'arms'),
    'crouch_to_stand': ('rifle_crouch_relaxed', 0, 'glb_rifle_relaxed_idle', 'arms'),
    'crouch_to_stand_unarmed': ('crouch_idle_unarmed', 0, 'idle_unarmed', 'arms'),
    'crouch_to_stand_grenade': ('crouch_idle_grenade', 0, 'idle_grenade', 'arms'),
}
STAND_UP_SRC = 'mx_crouch_to_stand'
# 立ちから伏せる (domain の standProne、2027-01-01 本人「stand から prone へのモーションは？」) → (しゃがみから立つ型, しゃがみから伏せる型, 伏せて待つ型)。
# しゃがみから立つ型 (上の STAND_UP が作る) を逆に流して腰を落とし、しゃがみ近くまで下がった所 (頭 1.07m) から、しゃがみから伏せる型の
# 腰を上げた所 (9 コマ目、頭 1.02m) へ 4 コマ、両方を動かしたまま重ねて移す。しゃがみで止めない (伏せる型の始め 4 コマは止まっている)。
# 頭 1.4m から重ねると、高さの差で頭が 3 コマで 31cm 落ちた。
# 逆に流した始めは立ったまま動かないので、その分を切り、1 コマ目は立って待つ形にする。最後は伏せて待つ型の 1 コマ目へ移す
# 腕が 'arms' の物は、しゃがみから伏せる型の腕を使わず、重ね始めの腕から伏せて待つ形の腕へ移す。M4 のしゃがみから伏せる型は
# Mixamo の腕のままで、始めに M4 を目の高さへ構えている (2027-01-01 本人「stand2prone もなんか m4 かまえてない？」)。
# 素手・手榴弾のしゃがみから伏せる型は、腕をもう移してあるのでそのまま使う
STAND_DOWN = {
    'stand_to_prone': ('crouch_to_stand', 'crouch_to_prone', 'glb_rifle_relaxed_idle', 'rifle_prone_relaxed', 'arms'),
    'stand_to_prone_unarmed': ('crouch_to_stand_unarmed', 'crouch_to_prone_unarmed', 'idle_unarmed', 'glb_crawl_f', None),
    'stand_to_prone_grenade': ('crouch_to_stand_grenade', 'crouch_to_prone_grenade', 'idle_grenade', 'crawl_f_grenade', None),
}
STAND_DOWN_SKIP, STAND_DOWN_CUT, STAND_DOWN_FROM, STAND_DOWN_OVERLAP, STAND_DOWN_SETTLE = 6, 12, 9, 4, 8
# はしご (2026-12-31 本人「ladder に登る時と登ってる最中と登り終えた時」。降りるはまだ)。元は共有の glb の climb (登る輪、
# mgo が腰を止めて体を運ぶ形。Blender の glb_climb) と climb_top (登り切る、glb_climb_top。ClimbingToTop.fbx)。
# - ladder_climb: 登る輪の腰を LADDER_LIFT 上げて、足を桟に、手を登り切る型の始めの高さにそろえる (そのまま登り切るへつながる)
# - ladder_mount: 立って待つ形から LADDER_MOUNT コマで登る輪へ移し、輪の最後のコマで終わる (そのまま輪の 1 コマ目へつながる)
# - ladder_top: 登り切る型を mgo と同じ 1.35 倍で流し (4.0 秒 → 3.0 秒)、最後の LADDER_SETTLE コマで立って待つ形へ移す
#   (縁の上 1.73m に立って終わる。試写は腰の上下を型のまま流すので、終わると床へ戻る。vault_up と同じ)
LADDER_LIFT = 0.49
LADDER_MOUNT = 16
LADDER_TOP_RATE = 1.35
LADDER_SETTLE = 15
# - ladder_mount_down: 上から掴んで降り始める (2026-12-31 本人「一旦君の今の実力で下り始めをやってみて」)。降りる型は素材に無い。
#   縁の上で外を向いて立つ → 回る型 (mx_turn_180、Mixamo の RifleTurn180.fbx。1.9 秒で 186°) で回り、縁に背を向ける (回り終わりの向きは登り切りにそろえる)
#   → 登り切る型を LADDER_DOWN_FROM コマ目から逆に流して縁の向こうへ下りる → 最後の LADDER_SETTLE コマで登る輪の 1 コマ目へ移す。
#   回ったら止まらずに下りる (2027-01-01 本人「turnしたら止まらずにすぐにladderに向かっておりて欲しい」): 回る型は止まりかける前の
#   LADDER_TURN_UNTIL コマ目で切り、登り切る型は左足が縁に着いた所 (78 コマ目) から始める (その後ろの、縁から歩いて離れる所を逆に流すと後ろへ歩いて見える。本人「せめて一歩分のback」)、LADDER_DOWN_CROSS コマ重ねる。
#   逆に流す所は、始めを (1 + LADDER_DOWN_EASE) 倍の速さで出て、掴む終わりを (1 - LADDER_DOWN_EASE) 倍にゆっくり置く
#   (LADDER_DOWN_EASE が 0 ならただの等速の逆回し)。全体の速さは LADDER_DOWN_RATE 倍
#   登り切る型の LADDER_DOWN_SLOW (コマの範囲) は、腕で縁を押して体を跳ね上げる所。降りる時に勢いはつけないので
#   (2027-01-01 本人「おりるときに勢いつけて降りないよね」)、ここは LADDER_DOWN_SLOW_RATE 倍にゆっくり流し、
#   腰は下り始めから一度も上げない (上がる分は足を残したまま膝で吸う)
LADDER_TURN_UNTIL = 35
LADDER_DOWN_FROM = 78
LADDER_DOWN_RATE = 1.0
LADDER_DOWN_EASE = 0.4
LADDER_DOWN_CROSS = 12
LADDER_DOWN_SLOW = (66, 90)
LADDER_DOWN_SLOW_RATE = 0.5
# 回る間は武器を見せないので、腕は素手の立ち姿 (LADDER_TURN_ARMS) の形に下ろす。回り終わりにかけて (LADDER_TURN_DIP_FROM コマ目から)
# 腰を LADDER_TURN_DIP 沈めて下りる構えに入る。沈めた高さより上へは、下り始めても戻さない (足を残して膝で吸う)
# (2027-01-01 本人「turnするところrifle持っちゃってるからこれ手を下ろしていい」「turnの終わりらへんは少しだけ腰のZ軸を下げる」)
LADDER_TURN_ARMS = 'idle_unarmed'
LADDER_TURN_DIP = 0.06
LADDER_TURN_DIP_FROM = 15
# 回り終わりから梯子に掴まるまで、腰の高さをなめらかに下ろす。登る型は桟 1 段ごとに体を引き上げるので、逆に流すと下がっては止まる
# 階段になる。上がる所を無くしてから、LADDER_DOWN_SMOOTH コマ (ガウスの幅) でならす。足は残して膝で合わせる。
# 頭は、縁へ屈み込む所で背骨が速く曲がって落ちるので、背骨と首の向きも同じ幅で時間の上でならす
# (2027-01-01 本人「ladderにいる時とturnの終わりのheadや腰のZ位置をなめらかに変えられる？」)
LADDER_DOWN_SMOOTH = 6
# 床 (縁の上) に着いている足は滑らせない (2027-01-01 本人「turnした直後に足がちょっとだけslideしちゃってる」)。足首が床の高さから
# LADDER_FOOT_CONTACT 以内のコマを着いているとみなし (床の高さは回る間で一番低い足首)、着いている間は一番動きの少ないコマの位置 (水平) に止める。宙にいる間は、
# 前後の止めた所とのずれをなめらかに移す (最後に床を離れた後は LADDER_FOOT_RELEASE コマで元の通り道に戻す)
LADDER_FOOT_CONTACT = 0.04
LADDER_FOOT_RELEASE = 8
# 床から床へ踏み替える間は、足を LADDER_FOOT_LIFT 余分に持ち上げる (回る型の踏み替えは足が低く、すり足に見える)
LADDER_FOOT_LIFT = 0.05
LADDER = ['ladder_climb', 'ladder_mount', 'ladder_top', 'ladder_mount_down']
# 体は 1 つの型、腕だけ別の型から借りる → (体の型, 腕の型, コマの対応 [(体のコマ, 腕のコマ)...], 右手の指の型 or None)。
# 長さや進み方の違う型の腕を借りるので、手が床に着く・頭が一番低い・立ち上がる所でコマを対応させ、間は線形に割る。
# 指の型を書くと、右手の指はずっとその型の 1 コマ目 (手榴弾の握り)。作った型は TAIL の元になる (書き出さない)。
# mx_dive_roll は Mixamo の DiveRoll (tools/raw/DiveRoll.fbx) を Soldier に写した物。跳び込む型なので体は使わず、腕だけ借りる
# (2026-12-31 本人「DiveRoll を素手/granade 時の roll に。そのまま使うっていうよりかは bone の動きを真似できるかも」)
ARMS_FROM = {
    'arms_roll_unarmed': ('glb_roll', 'mx_dive_roll', [(1, 1), (19, 37), (37, 67), (48, 79)], None),
    'arms_roll_grenade': ('glb_roll', 'mx_dive_roll', [(1, 1), (19, 37), (37, 67), (48, 79)], 'idle_grenade'),
}
# 床に着ける → 元の型。腰を上下に一定量ずらし、体の一番低い所 (型の全コマで一番低い所) を、立って待つ型 (GROUND_REF) の
# 一番低い所にそろえる。動きの形は変えない (宿題 2。しゃがんで構えると 7cm めり込み、伏せは 6cm 浮いていた。2026-12-31 本人 OK)
GROUND_REF = 'idle_unarmed'
GROUND = {
    'rifle_crouch_relaxed': 'glb_rifle_crouch_relaxed',
    'rifle_crouch_aim': 'glb_rifle_crouch_aim',
    'rifle_prone_relaxed': 'glb_rifle_prone_relaxed',
    'rifle_prone_aim': 'glb_rifle_prone_aim',
    'rifle_aim': 'glb_rifle_aim',
    'prone_throw_windup': 'glb_prone_throw_windup',
    'prone_throw_release': 'glb_prone_throw_release',
    'prone_death': 'glb_prone_death',
}
# 構えの出し入れで頭を動かさない → (元の型, 構えない時の型, 許す差 (m))。頭 (全コマの平均) が構えない時の型の 1 コマ目より
# 許す差を超えて低ければ、足を床に残したまま膝を伸ばして腰を上げる (宿題 6。3cm 以内。立って構える今の型が基準)。
# 伏せて振りかぶる型は、肘を突いて上半身を起こすのが動きなので外す (2026-12-31 本人)
HEAD_MATCH = {
    'rifle_aim': ('rifle_aim', 'glb_rifle_relaxed_idle', 0.03),
    'throw_windup': ('throw_windup', 'idle_grenade', 0.03),
}
# 作る型を名前で絞る (引数の 2 つ目から。無ければ全部)
ONLY = set(argv[1:])
SPINE = ['mixamorig:Spine', 'mixamorig:Spine1', 'mixamorig:Spine2']
CHEST = 'mixamorig:Spine2'

sc = bpy.context.scene
arm = bpy.data.objects[ARMATURE]
pb, bones, A = arm.pose.bones, arm.data.bones, bpy.data.actions


def under(name, root):
    b = bones[name]
    while b:
        if b.name == root:
            return True
        b = b.parent
    return False


UPPER_BONES = [b.name for b in bones if under(b.name, SPINE[0])]


def read(action, frames=None):
    a = A[action]
    arm.animation_data.action = a
    f0, f1 = int(a.frame_range[0]), int(a.frame_range[1])
    out = []
    for f in (frames or range(f0, f1 + 1)):
        sc.frame_set(f if f > 0 else f1 + 1 + f)
        out.append({b.name: (b.location.copy(), b.rotation_quaternion.copy()) for b in pb})
    return out


def rest_rel(n):
    b = bones[n]
    return b.parent.matrix_local.inverted() @ b.matrix_local if b.parent else b.matrix_local


def rot_of(p, n):
    """骨格の空間での骨の向き (位置は見ない)"""
    b = bones[n]
    q = rest_rel(n).to_quaternion() @ p[n][1]
    return rot_of(p, b.parent.name) @ q if b.parent else q


def compose(upper, lower, sway=None):
    """upper は 1 コマ (dict) か、lower と同じ長さのコマの列。sway は lower と同じ長さの、胸に足す回り (骨格の空間) の列"""
    uppers = upper if isinstance(upper, list) else [upper] * len(lower)
    out = []
    for i, (up, low) in enumerate(zip(uppers, lower)):
        target = rot_of(up, CHEST)
        if sway:
            target = sway[i] @ target
        p = dict(low)
        for n in UPPER_BONES:
            p[n] = (low[n][0], up[n][1])
        delta = target @ rot_of(p, CHEST).inverted()
        step = Quaternion().slerp(delta, 1 / len(SPINE))
        for n in SPINE:
            parent = rot_of(p, bones[n].parent.name) @ rest_rel(n).to_quaternion()
            world = step @ rot_of(p, n)
            p[n] = (p[n][0], (parent.inverted() @ world).normalized())
        out.append(p)
    return out


def foot_front(seq):
    """左足が一番前に出るコマ (腰から見た z が山になる所。前へ進む型もあるので腰からの差で見る)"""
    z = [(mat_of(p, 'mixamorig:LeftFoot').translation - mat_of(p, 'mixamorig:Hips').translation).z for p in seq]
    return [i for i in range(1, len(z) - 1) if z[i] >= z[i - 1] and z[i] > z[i + 1]]


def chest_sway(lower, src):
    """src の胸の、平均の向きからの回りを、lower の足の運びに合わせて lower の各コマに割り当てる"""
    chest = [rot_of(p, CHEST) for p in src]
    acc = Quaternion((0, 0, 0, 0))
    for q in chest:
        acc = acc + (q if q.dot(chest[0]) >= 0 else -q)
    mean = acc.normalized()
    dev = [q @ mean.inverted() for q in chest]
    a, b = foot_front(lower), foot_front(src)
    # 揺れの型の 1 周 (山が 1 つしかなければ型の長さ)
    span_b = b[1] - b[0] if len(b) > 1 else len(src) - 1
    # 型は輪で、最後のコマは 1 コマ目と同じ。前後の輪の山も足して、つなぎ目で揺れが跳ばないようにする
    loop = len(lower) - 1
    a = [a[-1] - loop] + a + [a[0] + loop]
    out = []
    for i in range(len(lower)):
        k = max(j for j in range(len(a)) if a[j] <= i)
        t = (i - a[k]) / (a[k + 1] - a[k])
        f = b[0] + (t % 1) * span_b
        f0 = int(f) % (len(src) - 1)
        q = dev[f0].slerp(dev[f0 + 1], f - int(f))
        out.append(q)
    return out


def basis(l, r):
    return Matrix.Translation(l) @ r.to_matrix().to_4x4()


def mat_of(p, n):
    """骨格の空間での骨の行列 (位置は骨の根元)"""
    b = bones[n]
    m = rest_rel(n) @ basis(*p[n])
    return mat_of(p, b.parent.name) @ m if b.parent else m


def set_world_rot(p, n, world):
    parent = rot_of(p, bones[n].parent.name) @ rest_rel(n).to_quaternion()
    p[n] = (p[n][0], (parent.inverted() @ world).normalized())


def head_z(p):
    return (arm.matrix_world @ mat_of(p, 'mixamorig:Head').translation).z


def lower_hips(seq, ref_head, rise):
    """腰を下げて頭の平均を ref_head + rise に。足は元の位置・向きに残し、膝を曲げて届かせる"""
    mean = sum(head_z(p) for p in seq) / len(seq)
    drop = mean - (ref_head + rise)
    if drop <= 0:
        return seq, 0.0
    down = arm.matrix_world.inverted().to_3x3() @ Vector((0, 0, -drop))
    hips = bones['mixamorig:Hips']
    out = []
    for p in seq:
        p = dict(p)
        legs = legs_of(p)
        l, r = p[hips.name]
        p[hips.name] = (l + hips.matrix_local.to_3x3().inverted() @ down, r)
        reach_legs(p, legs)
        out.append(p)
    return out, drop


def move_hips(p, dz, keep_feet):
    """腰を世界の上へ dz 動かす。keep_feet なら足を元の位置・向きに残して膝で届かせる"""
    p = dict(p)
    legs = legs_of(p) if keep_feet else None
    hips = bones['mixamorig:Hips']
    up = arm.matrix_world.inverted().to_3x3() @ Vector((0, 0, dz))
    l, r = p[hips.name]
    p[hips.name] = (l + hips.matrix_local.to_3x3().inverted() @ up, r)
    if keep_feet:
        reach_legs(p, legs)
    return p


def lowest(seq):
    """体 (肉) の一番低い所の世界の高さ。全コマで一番低い所"""
    body = next(o for o in arm.children if o.type == 'MESH')
    keep_act = arm.animation_data.action
    arm.animation_data.action = None
    low = 1e9
    for p in seq:
        for n, (l, r) in p.items():
            pb[n].location, pb[n].rotation_quaternion = l, r
        bpy.context.view_layer.update()
        ev = body.evaluated_get(bpy.context.evaluated_depsgraph_get())
        m = ev.to_mesh()
        mw = ev.matrix_world
        low = min(low, min((mw @ v.co).z for v in m.vertices))
        ev.to_mesh_clear()
    arm.animation_data.action = keep_act
    return low


def legs_of(p):
    """両脚の付け根・膝・足首の位置と足の向き (骨格の空間)"""
    legs = {}
    for side in ('Left', 'Right'):
        up, knee, foot = (f'mixamorig:{side}{k}' for k in ('UpLeg', 'Leg', 'Foot'))
        legs[side] = (mat_of(p, up).translation, mat_of(p, knee).translation, mat_of(p, foot).translation, rot_of(p, foot))
    return legs


def reach_legs(p, legs):
    """腰を動かした後で、足を legs の位置・向きに戻す (2 本の骨の IK。膝は元の曲がる向きへ)"""
    if True:
        for side, (a0, b0, c0, foot_rot) in legs.items():
            up, knee, foot = (f'mixamorig:{side}{k}' for k in ('UpLeg', 'Leg', 'Foot'))
            l1, l2 = (b0 - a0).length, (c0 - b0).length
            a = mat_of(p, up).translation
            to = c0 - a
            d = min(to.length, l1 + l2 - 1e-4)
            u = to.normalized()
            bend = (b0 - a0) - (b0 - a0).dot((c0 - a0).normalized()) * (c0 - a0).normalized()
            perp = (bend - bend.dot(u) * u).normalized()
            ang = math.acos(max(-1.0, min(1.0, (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d))))
            knee_at = a + l1 * (math.cos(ang) * u + math.sin(ang) * perp)
            cur = mat_of(p, knee).translation - a
            set_world_rot(p, up, cur.rotation_difference(knee_at - a) @ rot_of(p, up))
            kb = mat_of(p, knee).translation
            cur = mat_of(p, foot).translation - kb
            set_world_rot(p, knee, cur.rotation_difference(c0 - kb) @ rot_of(p, knee))
            set_world_rot(p, foot, foot_rot)


def write(name, seq):
    old = A.get(name)
    if old:
        A.remove(old)
    act = A.new(name)
    act.use_fake_user = True
    arm.animation_data.action = act
    for i, p in enumerate(seq):
        for n, (l, r) in p.items():
            b = pb[n]
            b.location, b.rotation_quaternion, b.scale = l, r, (1, 1, 1)
            for k in ('location', 'rotation_quaternion', 'scale'):
                b.keyframe_insert(k, frame=i + 1)
    return act


def export(name, length):
    sc.frame_start, sc.frame_end = 1, length
    # 本人が姿勢モードなどで触っている時も書き出せるように、物体モードにしてから選ぶ (モードは最後に戻す)
    if bpy.context.mode != 'OBJECT':
        bpy.ops.object.mode_set(mode='OBJECT')
    bpy.ops.object.select_all(action='DESELECT')
    arm.select_set(True)
    bpy.context.view_layer.objects.active = arm
    path = os.path.join(OUT_DIR, f'{name}.glb')
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_animations=True,
                              export_animation_mode='ACTIVE_ACTIONS', export_nla_strips_merged_animation_name=name,
                              export_force_sampling=True, export_yup=True)
    b = open(path, 'rb').read()
    j = json.loads(b[20:20 + struct.unpack('<I', b[12:16])[0]])
    return [a['name'] for a in j['animations']]


pins = [c for b in pb for c in b.constraints if c.name.startswith('pin_')]
for c in pins:
    c.mute = True
# 名前で覚える (作り直す型を流していると、write が消して作り直すので参照が切れる)
keep = arm.animation_data.action.name if arm.animation_data.action else None
keep_mode, keep_active = bpy.context.mode, bpy.context.view_layer.objects.active
def limited(seq, ref, rise):
    ref_head = head_z(read(ref, [1])[0]) if isinstance(ref, str) else head_z(ref)
    mean = lambda q: sum(head_z(p) for p in q) / len(q)
    before = mean(seq) - ref_head
    seq, drop = lower_hips(seq, ref_head, rise)
    return seq, f' (頭の上がり {before * 100:.0f}cm → {(mean(seq) - ref_head) * 100:.0f}cm、腰を {drop * 100:.0f}cm 下げた)'


ARM_BONES = {b.name for b in bones if under(b.name, 'mixamorig:LeftShoulder') or under(b.name, 'mixamorig:RightShoulder')}


def slerp_to(r, q, t):
    return r.slerp(q, t) if r.dot(q) >= 0 else r.slerp(-q, t)


LEG_BONES = {b.name for b in bones if under(b.name, 'mixamorig:LeftUpLeg') or under(b.name, 'mixamorig:RightUpLeg')}


def ease_tail(seq, end, arm_from, spine_from, arm_until=0, body_until=0):
    hips = 'mixamorig:Hips'
    out = []
    for i, p in enumerate(seq):
        f = i + 1
        p = dict(p)
        if f < body_until:
            t = (f - 1) / (body_until - 1)
            t = t * t * (3 - 2 * t)
            legs = legs_of(p)
            (l0, r0), (l1, r1) = end[hips], p[hips]
            p[hips] = (l0.lerp(l1, t), slerp_to(r0, r1, t))
            for n in UPPER_BONES:
                if n not in ARM_BONES:
                    l, r = p[n]
                    p[n] = (l, slerp_to(end[n][1], r, t))
            reach_legs(p, legs)
            # 脚も 1 コマ目は形の型にする (足の幅が立って待つ型と違い、切り替えで足が動いて見えた)
            for n in LEG_BONES:
                l, r = p[n]
                p[n] = (l, slerp_to(end[n][1], r, t))
        if body_until and f > spine_from:
            # 終わりも腰の向きと高さを形の型へ (前への進みは元の型のまま)。足は元の位置に残す
            t = (f - spine_from) / max(1, len(seq) - spine_from)
            t = t * t * (3 - 2 * t)
            legs = legs_of(p)
            mw = arm.matrix_world
            cur_z = (mw @ mat_of(p, hips).translation).z
            want_z = (mw @ mat_of(end, hips).translation).z
            up = mw.inverted().to_3x3() @ Vector((0, 0, (want_z - cur_z) * t))
            l, r = p[hips]
            p[hips] = (l + bones[hips].matrix_local.to_3x3().inverted() @ up, slerp_to(r, end[hips][1], t))
            reach_legs(p, legs)
            # 脚も最後のコマで形の型にそろえる (2026-12-31 本人「ローリングの終わりと stand idle で足の開く幅が違うから、
            # 終わった後に謎の足の移動がある」)。足は転がりの起き上がりの間に立つ形の幅へ動く
            for n in LEG_BONES:
                l, r = p[n]
                p[n] = (l, slerp_to(r, end[n][1], t))
        if f < arm_until:
            t = (f - 1) / (arm_until - 1)
            t = t * t * (3 - 2 * t)
            for n in ARM_BONES:
                l, r = p[n]
                p[n] = (l, slerp_to(end[n][1], r, t))
        for n in UPPER_BONES:
            start = arm_from if n in ARM_BONES else spine_from
            if f < start:
                continue
            t = (f - start) / max(1, len(seq) - start)
            t = t * t * (3 - 2 * t)
            l, r = p[n]
            p[n] = (l, r.slerp(end[n][1], t) if r.dot(end[n][1]) >= 0 else r.slerp(-end[n][1], t))
        out.append(p)
    return out


def resample(seq, start, speed):
    """seq の start コマ目 (1 から) から、speed 倍の速さで流した列 (間のコマは向きを球面で・位置を線形で割る)"""
    out, t = [], float(start - 1)
    while t <= len(seq) - 1:
        i = int(t)
        j, w = min(i + 1, len(seq) - 1), t - i
        out.append({n: (seq[i][n][0].lerp(seq[j][n][0], w), slerp_to(seq[i][n][1], seq[j][n][1], w)) for n in seq[i]})
        t += speed
    if out[-1] is not seq[-1]:
        out[-1] = dict(seq[-1])
    return out


def foot_z(p):
    mw = arm.matrix_world
    return min((mw @ mat_of(p, f'mixamorig:{side}Foot').translation).z for side in ('Left', 'Right'))


def ease_pose(seq, first, last, first_until, last_from, cap_from=0):
    """全身を、1 コマ目は first の形に、最後のコマは last の形にする (間は smoothstep で元の型へ・から移す)"""
    hips = 'mixamorig:Hips'
    mw = arm.matrix_world
    smooth = lambda t: t * t * (3 - 2 * t)
    # 腰の高さは足からの差で持つ (台の上で終わる型もあるので)
    z_first = (mw @ mat_of(first, hips).translation).z - foot_z(first) + foot_z(seq[0])
    z_last = (mw @ mat_of(last, hips).translation).z - foot_z(last) + foot_z(seq[-1])
    out = []
    for i, p in enumerate(seq):
        f = i + 1
        a = 1 - smooth((f - 1) / (first_until - 1)) if f < first_until else 0.0
        b = smooth((f - last_from) / max(1, len(seq) - last_from)) if f > last_from else 0.0
        src = (mw @ mat_of(p, hips).translation)
        q = dict(p)
        for n in p:
            r = p[n][1]
            if a:
                r = slerp_to(r, first[n][1], a)
            if b:
                r = slerp_to(r, last[n][1], b)
            q[n] = (p[n][0], r)
        z = src.z + (z_first - src.z) * a
        z = z + (z_last - z) * b
        want = mw.inverted() @ Vector((src.x, src.y, z))
        delta = want - mat_of(q, hips).translation
        l, r = q[hips]
        q[hips] = (l + bones[hips].matrix_local.to_3x3().inverted() @ delta, r)
        if cap_from and f >= cap_from:
            over = head_z(q) - head_z(last)
            if over > 0:
                q = move_hips(q, -over, True)
        if a or b:
            # 形を移している間に脚の形が混ざって、床にめり込むことがある (転がり終わりで 6cm)。元の型より低くなった分だけ腰を上げる
            sink = min(lowest([p]), lowest([first if a else last])) - lowest([q])
            if sink > 0:
                q = move_hips(q, sink, False)
        out.append(q)
    return out


FINGER_BONES = {b.name for b in bones if under(b.name, 'mixamorig:RightHand') and b.name != 'mixamorig:RightHand'}


def borrow_arms(body, arms, pairs, grip):
    out = []
    for i, p in enumerate(body):
        f = i + 1
        k = next(j for j in range(len(pairs) - 1) if pairs[j][0] <= f <= pairs[j + 1][0]) if f <= pairs[-1][0] else len(pairs) - 2
        (b0, a0), (b1, a1) = pairs[k], pairs[k + 1]
        x = a0 + (a1 - a0) * (f - b0) / (b1 - b0)
        x = min(max(x, 1), len(arms))
        lo = int(x)
        hi = min(lo + 1, len(arms))
        t = x - lo
        p = dict(p)
        for n in ARM_BONES:
            p[n] = (p[n][0], slerp_to(arms[lo - 1][n][1], arms[hi - 1][n][1], t))
        if grip:
            for n in FINGER_BONES:
                p[n] = (p[n][0], grip[n][1])
        out.append(p)
    return out


def feet_mid(p):
    return (arm.matrix_world @ mat_of(p, 'mixamorig:LeftFoot').translation + arm.matrix_world @ mat_of(p, 'mixamorig:RightFoot').translation) / 2


def shift_hips(p, d):
    """腰を世界で d 動かす (足ごと)"""
    p = dict(p)
    hips = bones['mixamorig:Hips']
    l, r = p[hips.name]
    p[hips.name] = (l + hips.matrix_local.to_3x3().inverted() @ (arm.matrix_world.inverted().to_3x3() @ d), r)
    return p


def cross(a, b):
    """動いている 2 つの列を、同じ長さだけ重ねて a から b へ移す"""
    smooth = lambda t: t * t * (3 - 2 * t)
    n = len(a)
    return [{k: (a[i][k][0].lerp(b[i][k][0], smooth((i + 1) / (n + 1))), slerp_to(a[i][k][1], b[i][k][1], smooth((i + 1) / (n + 1)))) for k in a[i]} for i in range(n)]


if any(n in GROUND or n in STAND_UP for n in ONLY) or not ONLY:
    floor = lowest(read(GROUND_REF, [1]))
for name, src in GROUND.items():
    if ONLY and name not in ONLY:
        continue
    seq = read(src)
    dz = floor - lowest(seq)
    seq = [move_hips(p, dz, False) for p in seq]
    write(name, seq)
    print(f'GROUND {name}: {len(seq)} コマ、腰を {dz * 100:+.1f}cm → {export(name, len(seq))}')
for name, (src, ref, slack) in HEAD_MATCH.items():
    if ONLY and name not in ONLY:
        continue
    seq = read(src)
    ref_head = head_z(read(ref, [1])[0])
    mean = sum(head_z(p) for p in seq) / len(seq)
    dz = max(0.0, (ref_head - slack) - mean)
    if dz > 0:
        seq = [move_hips(p, dz, True) for p in seq]
    after = sum(head_z(p) for p in seq) / len(seq)
    write(name, seq)
    print(f'HEAD {name}: 頭 {mean:.3f} → {after:.3f}m (構えない時 {ref_head:.3f}m)、腰を {dz * 100:+.1f}cm → {export(name, len(seq))}')
MADE = {}
for name, (body, arms, pairs, grip) in ARMS_FROM.items():
    if ONLY and not any(TAIL.get(o, (None,))[0] == name or EASE.get(o, (None,))[0] == name for o in ONLY):
        continue
    MADE[name] = borrow_arms(read(body), read(arms), pairs, read(grip, [1])[0] if grip else None)
for name, (src, end, arm_from, spine_from, *head) in TAIL.items():
    if ONLY and name not in ONLY:
        continue
    seq = ease_tail(MADE[src] if src in MADE else read(src), read(end, [1])[0], arm_from, spine_from, *head)
    write(name, seq)
    print(f'TAIL {name}: {len(seq)} コマ → {export(name, len(seq))}')
for name, (src, first, last, first_until, last_from, *cap) in EASE.items():
    if ONLY and name not in ONLY:
        continue
    seq = ease_pose(MADE[src] if src in MADE else read(src), read(first, [1])[0], read(last, [1])[0], first_until, last_from, *cap)
    write(name, seq)
    print(f'EASE {name}: {len(seq)} コマ → {export(name, len(seq))}')
for name, (head, cut, tail, *more) in CHAIN.items():
    if ONLY and name not in ONLY:
        continue
    tail_from, blend, speed, end_name = (list(more) + [None])[:4] if more else (1, 8, 1.0, None)
    whole = MADE[head] if head in MADE else read(head)
    back = resample(read(tail), tail_from, speed)
    # 前の型の cut コマ目から blend コマ、後ろの型と両方を動かしたまま重ねて移す (止まった形から移すと、継ぎ目で頭が止まった)。
    # 後ろの型は足の真ん中を前の型にそろえる (別の場所で焼かれていて、頭が前へ 4m 跳んだ)
    d = feet_mid(whole[cut - 1]) - feet_mid(back[0])
    d.z = 0
    back = [shift_hips(p, d) for p in back]
    seq = whole[:cut - 1] + cross(whole[cut - 1:cut - 1 + blend], back[:blend]) + back[blend:]
    if end_name:
        seq = ease_pose(seq, seq[0], read(end_name, [1])[0], 1, len(seq) - 10)
    front = whole[:cut - 1]
    write(name, seq)
    print(f'CHAIN {name}: {len(front)} + {len(back)} コマ → {export(name, len(seq))}')
if any(n in STAND_UP for n in ONLY) or not ONLY:
    rise = read(STAND_UP_SRC)
    dz = [max(0.0, floor - lowest([p])) for p in rise]
    dz = [max(d, sum(dz[max(0, i - 2):i + 3]) / len(dz[max(0, i - 2):i + 3])) for i, d in enumerate(dz)]
    rise = [move_hips(p, d, False) for p, d in zip(rise, dz)]
for name, (head, at, end_name, arms) in STAND_UP.items():
    if ONLY and name not in ONLY:
        continue
    end = read(end_name, [1])[0]
    if at:
        front = read(head)
        overlap, src_from = 8, 3
        d = feet_mid(front[at - 1]) - feet_mid(rise[src_from - 1])
        d.z = 0
        moved = [shift_hips(p, d) for p in rise]
        seq = front[:at - 1] + cross(front[at - 1:at - 1 + overlap], moved[src_from - 1:src_from - 1 + overlap])
        rest = moved[src_from - 1 + overlap:]
        arms_from = front[at - 1]
    else:
        start = read(head, [1])[0]
        # Crouch2Standing の始めはしゃがみより 10cm 低いので、頭がしゃがみの高さに来る 5 コマ目から (1 コマ目からだと一度沈んだ)
        seq, rest = [], ease_pose(rise[4:], start, rise[-1], 6, len(rise))
        arms_from = start
    rest = ease_pose(rest, rest[0], end, 1, 1)
    if arms:
        arm_bones = [b.name for b in bones if under(b.name, 'mixamorig:LeftShoulder') or under(b.name, 'mixamorig:RightShoulder')]
        smooth = lambda t: t * t * (3 - 2 * t)
        n0 = len(seq) - (8 if at else 0)
        keys = None
        if arms != 'arms':
            first, mid = arms
            n0, arms_from = 0, read(first, [1])[0]
            keys = (read(mid, [1])[0], STAND_UP_CROUCH_AT)
        whole = seq + rest
        for f in range(max(0, n0), len(whole)):
            if keys:
                mid, m = keys
                a, b, t = (arms_from, mid, smooth(f / m)) if f < m else (mid, end, smooth((f - m) / (len(whole) - 1 - m)))
            else:
                a, b, t = arms_from, end, smooth((f - n0) / (len(whole) - 1 - n0))
            for n in arm_bones:
                whole[f][n] = (whole[f][n][0], slerp_to(a[n][1], b[n][1], t))
        seq, rest = whole, []
    seq = seq + rest
    write(name, seq)
    print(f'STAND_UP {name}: {len(seq)} コマ → {export(name, len(seq))}')
for name, (up_name, down_name, stand_name, prone_name, arms) in STAND_DOWN.items():
    if ONLY and name not in ONLY:
        continue
    rev = read(up_name)[::-1][STAND_DOWN_SKIP:]
    down = read(down_name)
    c, j, ov = STAND_DOWN_CUT, STAND_DOWN_FROM - 1, STAND_DOWN_OVERLAP
    # 伏せる型の足の真ん中を、重ね始めの立つ型の足の真ん中にそろえる
    d = feet_mid(rev[c]) - feet_mid(down[j])
    d.z = 0
    down = [shift_hips(p, d) for p in down]
    seq = rev[:c] + cross(rev[c:c + ov], down[j:j + ov]) + down[j + ov:]
    stand = read(stand_name, [1])[0]
    prone = shift_hips(read(prone_name, [1])[0], feet_mid(seq[-1]) - feet_mid(read(prone_name, [1])[0]))
    seq = ease_pose(seq, stand, prone, 4, len(seq) - STAND_DOWN_SETTLE)
    if arms:
        arm_bones = [b.name for b in bones if under(b.name, 'mixamorig:LeftShoulder') or under(b.name, 'mixamorig:RightShoulder')]
        smooth = lambda t: t * t * (3 - 2 * t)
        arms_from = seq[c]
        for f in range(c, len(seq)):
            t = smooth((f - c) / (len(seq) - 1 - c))
            for n in arm_bones:
                seq[f][n] = (seq[f][n][0], slerp_to(arms_from[n][1], prone[n][1], t))
    write(name, seq)
    print(f'STAND_DOWN {name}: {len(seq)} コマ → {export(name, len(seq))}')
if any(n in LADDER for n in ONLY) or not ONLY:
    climb = [move_hips(p, LADDER_LIFT, False) for p in read('glb_climb')]
    idle = read('glb_rifle_relaxed_idle', [1])[0]
    smooth = lambda t: t * t * (3 - 2 * t)
    mount = [{k: (idle[k][0].lerp(climb[i][k][0], smooth(i / (LADDER_MOUNT - 1))), slerp_to(idle[k][1], climb[i][k][1], smooth(i / (LADDER_MOUNT - 1)))) for k in idle} for i in range(LADDER_MOUNT)] + climb[LADDER_MOUNT:]
    top = resample(read('glb_climb_top'), 1, LADDER_TOP_RATE)
    top = ease_pose(top, top[0], idle, 1, len(top) - LADDER_SETTLE)
    hips = bones['mixamorig:Hips']
    up = (hips.matrix_local.to_3x3().inverted() @ arm.matrix_world.inverted().to_3x3() @ Vector((0, 0, 1))).normalized()

    def turned(p, deg, pivot=Vector()):
        """体ごと (腰の位置と向き) を、腰の位置 pivot を通る縦の軸で deg 回す"""
        q, p = Quaternion(up, math.radians(deg)), dict(p)
        l, r = p[hips.name]
        p[hips.name] = (pivot + q @ (l - pivot), q @ r)
        return p

    def angle(a, b):
        return math.degrees(math.atan2(a.x * b.y - a.y * b.x, a.dot(b)))

    def facing(p):
        f = (arm.matrix_world @ mat_of(p, hips.name)).to_3x3() @ Vector((0, 0, 1))
        return Vector((f.x, f.y)).normalized()

    turn = read('mx_turn_180')[:LADDER_TURN_UNTIL]
    hang = read(LADDER_TURN_ARMS)
    turn = [{**p, **{n: hang[i % len(hang)][n] for n in ARM_BONES}} for i, p in enumerate(turn)]
    back = read('glb_climb_top')[LADDER_DOWN_FROM - 1::-1]
    turn = [turned(p, angle(facing(turn[-1]), facing(back[0]))) for p in turn]
    d = back[0][hips.name][0] - turn[-1][hips.name][0]
    turn = [{**p, hips.name: (p[hips.name][0] + d, p[hips.name][1])} for p in turn]
    # 途中で切った分、回る量が 180° に足りない。足りない分を回る間に少しずつ足し、始めはちょうど外 (梯子の反対) を向く
    short, pivot = angle(facing(turn[0]), -facing(back[0])), turn[-1][hips.name][0]
    turn = [turned(p, short * (1 - smooth(i / (len(turn) - 1))), pivot) for i, p in enumerate(turn)]
    last = len(back) - 1

    def back_at(x):
        i = int(x)
        j, w = min(i + 1, last), x - i
        return {k: (back[i][k][0].lerp(back[j][k][0], w), slerp_to(back[i][k][1], back[j][k][1], w)) for k in back[i]}

    slow_hi, slow_lo = LADDER_DOWN_FROM - LADDER_DOWN_SLOW[0], LADDER_DOWN_FROM - LADDER_DOWN_SLOW[1]  # back の添字の範囲

    def speed(x):
        ramp = 6
        inside = min(smooth(min(max((x - slow_lo + ramp) / ramp, 0), 1)), smooth(min(max((slow_hi + ramp - x) / ramp, 0), 1)))
        return LADDER_DOWN_RATE * (1 + LADDER_DOWN_EASE * (1 - 2 * smooth(x / last))) * (1 + (LADDER_DOWN_SLOW_RATE - 1) * inside)

    down, x = [], 0.0
    while x < last:
        down.append(back_at(x))
        x += speed(x)
    down.append(back_at(last))
    # 腰を上げない: 押す所を過ぎるまで、腰の高さを下り始めからの一番低い所に抑える
    wz = lambda p: (arm.matrix_world @ mat_of(p, hips.name).translation).z
    low, x = wz(down[0]), 0.0
    for i, p in enumerate(down):
        if x > slow_hi + 6:
            break
        z = wz(p)
        if z > low:
            down[i] = move_hips(p, low - z, True)
        low = min(low, z)
        x += speed(x)
    c = LADDER_DOWN_CROSS
    mount_down = turn[:-c] + cross(turn[-c:], down[:c]) + down[c:]
    stand, span = wz(mount_down[0]), len(turn) - 1 - LADDER_TURN_DIP_FROM
    for i in range(LADDER_TURN_DIP_FROM, len(mount_down)):
        cap = stand - LADDER_TURN_DIP * smooth(min((i - LADDER_TURN_DIP_FROM) / span, 1))
        z = wz(mount_down[i])
        if z > cap:
            mount_down[i] = move_hips(mount_down[i], cap - z, True)
    mount_down = ease_pose(mount_down, mount_down[0], climb[0], 1, len(mount_down) - LADDER_SETTLE)
    zs = [wz(p) for p in mount_down]
    for i in range(LADDER_TURN_DIP_FROM + 1, len(zs)):
        zs[i] = min(zs[i], zs[i - 1])
    k = [math.exp(-0.5 * (j / LADDER_DOWN_SMOOTH) ** 2) for j in range(-3 * LADDER_DOWN_SMOOTH, 3 * LADDER_DOWN_SMOOTH + 1)]
    r = 3 * LADDER_DOWN_SMOOTH
    blur = lambda v: [sum(w * v[min(max(i + j - r, 0), len(v) - 1)] for j, w in enumerate(k)) / sum(k) for i in range(len(v))]
    # ならした線が元より高い所は脚が届かず足が浮くので、はみ出た分を (前後に広げてから) ならして引き、元より上に出さない
    smooth_z = blur(zs)
    over = [max(0.0, a - b) for a, b in zip(smooth_z, zs)]
    over = blur([max(over[max(i - r, 0):i + r + 1]) for i in range(len(over))])
    smooth_z = [min(a - o, b) for a, o, b in zip(smooth_z, over, zs)]
    for i in range(LADDER_TURN_DIP_FROM, len(zs)):
        mount_down[i] = move_hips(mount_down[i], smooth_z[i] - wz(mount_down[i]), True)
    bend = SPINE + ['mixamorig:Neck', 'mixamorig:Head']
    src = [{n: p[n][1] for n in bend} for p in mount_down]
    for i in range(LADDER_TURN_DIP_FROM, len(mount_down) - LADDER_SETTLE):
        p = dict(mount_down[i])
        for n in bend:
            ref, acc = src[i][n], Quaternion((0, 0, 0, 0))
            for j, w in enumerate(k):
                q = src[min(max(i + j - 3 * LADDER_DOWN_SMOOTH, 0), len(src) - 1)][n]
                acc = acc + (q if q.dot(ref) >= 0 else -q) * w
            p[n] = (p[n][0], acc.normalized())
        mount_down[i] = p
    mw = arm.matrix_world
    floor_z = min((mw @ mat_of(p, f'mixamorig:{s}Foot').translation).z for p in mount_down[:len(turn)] for s in ('Left', 'Right'))
    targets = {}
    for side in ('Left', 'Right'):
        at = [mw @ mat_of(p, f'mixamorig:{side}Foot').translation for p in mount_down]
        on = [abs(v.z - floor_z) < LADDER_FOOT_CONTACT for v in at]
        runs, i = [], 0
        while i < len(on):
            if on[i]:
                j = i
                while j + 1 < len(on) and on[j + 1]:
                    j += 1
                runs.append((i, j))
                i = j + 1
            else:
                i += 1
        off = [None] * len(at)
        for a, b in runs:
            still = min(range(a, b + 1), key=lambda m: (at[min(m + 1, b)] - at[max(m - 1, a)]).xy.length)
            for m in range(a, b + 1):
                off[m] = Vector((at[still].x - at[m].x, at[still].y - at[m].y, 0))
        for (_, e), (s2, _) in zip(runs, runs[1:]):
            for m in range(e + 1, s2):
                off[m] = off[e].lerp(off[s2], smooth((m - e) / (s2 - e))) + Vector((0, 0, LADDER_FOOT_LIFT * math.sin(math.pi * (m - e) / (s2 - e))))
        if runs:
            e = runs[-1][1]
            for m in range(e + 1, len(at)):
                off[m] = off[e].lerp(Vector(), smooth(min((m - e) / LADDER_FOOT_RELEASE, 1)))
            for m in range(0, runs[0][0]):
                off[m] = off[runs[0][0]]
        targets[side] = [(mw.inverted() @ (v + o)) if o is not None else None for v, o in zip(at, off)]
    for i, p in enumerate(mount_down):
        p = dict(p)
        legs = legs_of(p)
        # 脚の長さと膝の曲がる向きは元のまま、足首の行き先だけ替える (付け根と膝も同じだけずらして渡す)
        for sd, (a0, b0, c0, r0) in list(legs.items()):
            t = targets[sd][i]
            if t is not None:
                legs[sd] = (a0 + (t - c0), b0 + (t - c0), t, r0)
        reach_legs(p, legs)
        mount_down[i] = p
    for name, seq in (('ladder_climb', climb), ('ladder_mount', mount), ('ladder_top', top), ('ladder_mount_down', mount_down)):
        if ONLY and name not in ONLY:
            continue
        write(name, seq)
        print(f'LADDER {name}: {len(seq)} コマ → {export(name, len(seq))}')
for name, (src, ref, rise) in LOWER_ONLY.items():
    if ONLY and name not in ONLY:
        continue
    seq, note = limited(read(src), ref, rise)
    write(name, seq)
    print(f'LOWER {name}: {len(seq)} コマ{note} → {export(name, len(seq))}')
for name, (up, frame, low, *rest) in TABLE.items():
    if ONLY and name not in ONLY:
        continue
    if frame == '*':
        ups = read(up)
        upper = ups[0]
        seq = compose(ups, read(low, [1]) * len(ups))
    else:
        upper = read(up, [frame])[0]
        lows = read(low)
        seq = compose(upper, lows, chest_sway(lows, read(SWAY[name])) if name in SWAY else None)
    note = ''
    if rest:
        seq, note = limited(seq, rest[1] if len(rest) > 1 else upper, rest[0])
    write(name, seq)
    print(f'COMPOSE {name}: {len(seq)} コマ{note} → {export(name, len(seq))}')
arm.animation_data.action = A.get(keep) if keep else None
for c in pins:
    c.mute = False
arm.select_set(False)
if keep_mode == 'POSE' and keep_active == arm:
    arm.select_set(True)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode='POSE')
