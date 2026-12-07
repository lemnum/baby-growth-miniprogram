"""生成 tabBar 图标（6 张 81×81 PNG）。

为什么手写脚本而不是让设计给图：三个图标都是极简几何形状（房子 / 相框 / 人），
用形状描述比用像素文件更容易保持一致——线宽、圆角、留白都由同一组常量决定。

为什么是 81×81：微信官方建议 tabBar 图标 81×81 px，超过 40KB 会被压；
三倍超采样后缩下来边缘才不会毛（小程序不认 SVG）。

用法：python scripts/gen-tabbar-icons.py
"""
from PIL import Image, ImageDraw

OUT_DIR = "../assets/tabbar"
SCALE = 4                      # 81 * 4 = 324，缩小 4 倍得到抗锯齿
SIZE = 81
CANVAS = SIZE * SCALE

INACTIVE = (138, 138, 138, 255)   # #8a8a8a，与 app.json tabBar.color 一致
ACTIVE = (255, 138, 76, 255)      # #ff8a4c，与 tabBar.selectedColor 一致

# 统一的几何常量：换颜色/换粗细只改这里，三个图标一起变
STROKE = 6 * SCALE
PAD = 12 * SCALE
CORNER = 7 * SCALE


def canvas():
    img = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    return img, ImageDraw.Draw(img)


def rrect(d, box, radius, color, width=0):
    d.rounded_rectangle(box, radius=radius, outline=color, width=width)


def home(color):
    """房子：屋顶折线 + 屋身。屋顶用折线而不是三角，避免和屋身交叠处出现双层描边。"""
    img, d = canvas()
    left, right = PAD, CANVAS - PAD
    roof_y = 34 * SCALE
    body_top = roof_y + 2 * SCALE
    body_bottom = CANVAS - PAD

    # 屋顶：两条斜线（line 的 joint="curve" 让顶点不生硬）
    d.line([(left, roof_y), (CANVAS // 2, PAD + 2 * SCALE), (right, roof_y)],
           fill=color, width=STROKE, joint="curve")

    # 屋身：只画三边，上边交给屋顶，否则两条线会叠成一条粗边
    d.line([(left + STROKE // 2, body_top), (left + STROKE // 2, body_bottom)],
           fill=color, width=STROKE)
    d.line([(right - STROKE // 2, body_top), (right - STROKE // 2, body_bottom)],
           fill=color, width=STROKE)
    d.line([(left, body_bottom), (right, body_bottom)], fill=color, width=STROKE)

    # 门：一个窄矩形，让房子一眼是房子
    door_w = 14 * SCALE
    d.rectangle([(CANVAS // 2 - door_w // 2, body_bottom - 22 * SCALE),
                 (CANVAS // 2 + door_w // 2, body_bottom)],
                outline=color, width=STROKE - 1 * SCALE)
    return img


def album(color):
    """相框：外框 + 太阳 + 远山。山是折线，压在框底边上。"""
    img, d = canvas()
    box = (PAD, PAD + 4 * SCALE, CANVAS - PAD, CANVAS - PAD - 4 * SCALE)
    rrect(d, box, CORNER, color, STROKE)

    # 太阳
    r = 5 * SCALE
    cx, cy = PAD + 18 * SCALE, PAD + 18 * SCALE
    d.ellipse([(cx - r, cy - r), (cx + r, cy + r)], outline=color, width=STROKE - 1 * SCALE)

    # 远山：两个峰。两端点必须收在框的**内沿**（frame 内侧再让半个线宽），
    # 否则折线的端头会从框右边戳出去一格，缩到 81px 就是一小块毛刺
    base_y = CANVAS - PAD - 4 * SCALE - STROKE
    inner_left = PAD + STROKE
    inner_right = CANVAS - PAD - STROKE
    span = inner_right - inner_left
    d.line([(inner_left, base_y),
            (inner_left + int(span * 0.30), base_y - 30 * SCALE),
            (inner_left + int(span * 0.50), base_y - 16 * SCALE),
            (inner_left + int(span * 0.72), base_y - 32 * SCALE),
            (inner_right, base_y)],
           fill=color, width=STROKE - 1 * SCALE, joint="curve")
    return img


def person(color):
    """人：头 + 肩。肩用一段圆弧，端点落到底边，比实心方块轻。"""
    img, d = canvas()
    head_r = 15 * SCALE
    head_cy = PAD + head_r + 2 * SCALE
    d.ellipse([(CANVAS // 2 - head_r, head_cy - head_r),
               (CANVAS // 2 + head_r, head_cy + head_r)],
              outline=color, width=STROKE)

    # 肩：椭圆的下半段（弧），用 arc 从 180° 到 360°
    sh_top = head_cy + head_r + 6 * SCALE
    sh_left, sh_right = PAD + 2 * SCALE, CANVAS - PAD - 2 * SCALE
    d.arc([(sh_left, sh_top), (sh_right, sh_top + 2 * (CANVAS - PAD - sh_top))],
          start=180, end=360, fill=color, width=STROKE)
    return img


ICONS = {"home": home, "album": album, "me": person}


def main():
    import os
    os.makedirs(OUT_DIR, exist_ok=True)
    for name, draw_fn in ICONS.items():
        for suffix, color in (("", INACTIVE), ("-active", ACTIVE)):
            big = draw_fn(color)
            small = big.resize((SIZE, SIZE), Image.LANCZOS)
            path = os.path.join(OUT_DIR, f"{name}{suffix}.png")
            small.save(path, "PNG", optimize=True)
            print(f"{path}  {os.path.getsize(path)} bytes")


if __name__ == "__main__":
    main()
