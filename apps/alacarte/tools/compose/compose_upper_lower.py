"""
上半身と下半身を混ぜた型を作る (2026-12-31 本人「B かな」)。試写は全身 1 本の型を流すだけなので、混ぜるのは前もってここで。

    開いている Blender (MCP) で:  exec(open(<この道具>).read())   ← 書き出し先は OUT_DIR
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
import bpy, sys, os, json, struct
from mathutils import Quaternion

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
ROOT = argv[0] if argv else '/Users/yuma/workspace/mgo2http'
OUT_DIR = os.path.join(ROOT, 'apps/alacarte/tools/clips')
ARMATURE = 'Soldier'

# 作る型 → (上半身の型, その型の何コマ目 (-1 = 最後), 下半身の型)
TABLE = {
    'throw_windup_walk': ('throw_windup', -1, 'walk_grenade'),
    'throw_windup_run': ('throw_windup', -1, 'run_grenade'),
    'throw_windup_crouch': ('throw_windup', -1, 'crouch_idle_grenade'),
    'throw_windup_crouch_walk': ('throw_windup', -1, 'crouch_walk_grenade'),
}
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


def compose(upper, lower):
    target = rot_of(upper, CHEST)
    out = []
    for low in lower:
        p = dict(low)
        for n in UPPER_BONES:
            p[n] = (low[n][0], upper[n][1])
        delta = target @ rot_of(p, CHEST).inverted()
        step = Quaternion().slerp(delta, 1 / len(SPINE))
        for n in SPINE:
            parent = rot_of(p, bones[n].parent.name) @ rest_rel(n).to_quaternion()
            world = step @ rot_of(p, n)
            p[n] = (p[n][0], (parent.inverted() @ world).normalized())
        out.append(p)
    return out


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
keep = arm.animation_data.action
for name, (up, frame, low) in TABLE.items():
    seq = compose(read(up, [frame])[0], read(low))
    write(name, seq)
    print(f'COMPOSE {name}: {len(seq)} コマ → {export(name, len(seq))}')
arm.animation_data.action = keep
for c in pins:
    c.mute = False
arm.select_set(False)
