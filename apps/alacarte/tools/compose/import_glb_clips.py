"""
共有の soldier.glb の型を、開いている .blend の Soldier の骨格へ写す (Action `glb_<名前>` を作る)。
混ぜる道具 (compose_upper_lower.py) や、型の直しの元にする。

    開いている Blender (MCP) で:
        sys.argv = ['blender', '--', <ROOT>, <ほどいた glb>, <型の名前>...]; exec(open(<この道具>).read())

<ほどいた glb> は共有の packages/assets/models/soldier.glb を gltfpack でほどいた物 (圧縮のままだと Blender が読めない):
    node_modules/.bin/gltfpack -i packages/assets/models/soldier.glb -o <置き場>/soldier_unpacked.glb -kn -km -ke -vpf -vt 16 -af 0

--- 写し方 ---
骨ごとに**世界での向きの、素の姿勢からの差**を写す (どちらも素の姿勢は T ポーズ)。腰だけは位置も写す。
骨の名前は同じ (mixamorig:)。読み込んだ物と、使わない動きは消す。.blend は保存しない
"""
import bpy, sys
from mathutils import Matrix

argv = sys.argv[sys.argv.index('--') + 1:]
ROOT, GLB, NAMES = argv[0], argv[1], argv[2:]
ARMATURE = 'Soldier'

sc = bpy.context.scene
arm = bpy.data.objects[ARMATURE]
pb, bones, A = arm.pose.bones, arm.data.bones, bpy.data.actions

before, before_actions = set(sc.objects), set(A)
bpy.ops.import_scene.gltf(filepath=GLB)
objs = [o for o in sc.objects if o not in before]
added = [a for a in A if a not in before_actions]
src = next(o for o in objs if o.type == 'ARMATURE')
for o in objs:
    o.hide_set(True)

order = []


def walk(b):
    order.append(b)
    for c in b.children:
        walk(c)


for b in bones:
    if b.parent is None:
        walk(b)
mw_inv = arm.matrix_world.inverted()


def retarget(name):
    a = A[name]
    src.animation_data_create()
    src.animation_data.action = a
    if src.animation_data.action_slot is None and len(a.slots):
        src.animation_data.action_slot = a.slots[0]
    frames = []
    for f in range(int(a.frame_range[0]), int(a.frame_range[1]) + 1):
        sc.frame_set(f)
        M, pose = {}, {}
        for b in order:
            sb, srest = src.pose.bones[b.name], src.data.bones[b.name]
            delta = (src.matrix_world @ sb.matrix).to_quaternion() @ (src.matrix_world @ srest.matrix_local).to_quaternion().inverted()
            rot = (mw_inv.to_quaternion() @ delta @ (arm.matrix_world @ b.matrix_local).to_quaternion()).to_matrix().to_4x4()
            if b.parent is None:
                Mb = Matrix.Translation(mw_inv @ (src.matrix_world @ sb.head)) @ rot
                basis = b.matrix_local.inverted() @ Mb
            else:
                P = M[b.parent.name] @ (b.parent.matrix_local.inverted() @ b.matrix_local)
                Mb = Matrix.Translation(P.translation) @ rot
                basis = P.inverted() @ Mb
            M[b.name] = Mb
            l, r, _ = basis.decompose()
            pose[b.name] = (l, r)
        frames.append(pose)
    return frames


seqs = {n: retarget(n) for n in NAMES}
for o in objs:
    bpy.data.objects.remove(o, do_unlink=True)
for x in added:
    if x.users == 0:
        A.remove(x)

keep = arm.animation_data.action
for name, seq in seqs.items():
    out = f'glb_{name}'
    old = A.get(out)
    if old:
        A.remove(old)
    act = A.new(out)
    act.use_fake_user = True
    arm.animation_data.action = act
    for i, p in enumerate(seq):
        for n, (l, r) in p.items():
            b = pb[n]
            b.location, b.rotation_quaternion, b.scale = l, r, (1, 1, 1)
            for k in ('location', 'rotation_quaternion', 'scale'):
                b.keyframe_insert(k, frame=i + 1)
    print(f'IMPORT {out}: {len(seq)} コマ')
arm.animation_data.action = keep
