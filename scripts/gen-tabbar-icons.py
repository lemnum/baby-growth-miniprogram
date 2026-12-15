"""生成 tabBar 图标：SVG 矢量源 + 81×81 PNG（3 组 × 常态/选中）。

为什么手写脚本而不是让设计给图：三个图标都是极简几何形状（房子 / 相框 / 人），
用形状描述比用像素文件更容易保持一致——线宽、圆角、留白都由同一组常量决定。

为什么同一份几何同时导出 SVG 和 PNG：
- SVG 是矢量母版（viewBox 81×81，可直接在浏览器/设计工具里预览和修改）；
- 小程序 tabBar 的 iconPath 只认 PNG（官方建议 81×81 px，单张不超过 40KB），
  所以运行时引用的仍是 PNG，SVG 只作源文件留在仓库里（不被代码引用）。
  几何只有这一份，两个格式不会各改各的。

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


# ---------------------------------------------------------------------------
# 几何描述（坐标都在 324×324 的超采样空间里，与原始 PIL 参数一一对应）
#
# op 列表元素：
#   ("polyline", points, width, round_join)
#   ("rect",     box, width)                      # PIL outline 语义：描边在 box 内侧
#   ("rrect",    box, radius, width)              # 同上，内侧描边
#   ("ellipse",  box, width)                      # 同上，内侧描边
#   ("arc",      box, start, end, width)          # 同上，内侧描边；角度同 PIL
# ---------------------------------------------------------------------------

def home_ops():
    """房子：屋顶折线 + 屋身。屋顶用折线而不是三角，避免和屋身交叠处出现双层描边。"""
    left, right = PAD, CANVAS - PAD
    roof_y = 34 * SCALE
    body_top = roof_y + 2 * SCALE
    body_bottom = CANVAS - PAD
    door_w = 14 * SCALE
    return [
        # 屋顶：两条斜线（joint="curve" 让顶点不生硬）
        ("polyline", [(left, roof_y), (CANVAS // 2, PAD + 2 * SCALE), (right, roof_y)], STROKE, True),
        # 屋身：只画三边，上边交给屋顶，否则两条线会叠成一条粗边
        ("polyline", [(left + STROKE // 2, body_top), (left + STROKE // 2, body_bottom)], STROKE, False),
        ("polyline", [(right - STROKE // 2, body_top), (right - STROKE // 2, body_bottom)], STROKE, False),
        ("polyline", [(left, body_bottom), (right, body_bottom)], STROKE, False),
        # 门：一个窄矩形，让房子一眼是房子
        ("rect", (CANVAS // 2 - door_w // 2, body_bottom - 22 * SCALE,
                  CANVAS // 2 + door_w // 2, body_bottom), STROKE - 1 * SCALE),
    ]


def album_ops():
    """相框：外框 + 太阳 + 远山。山是折线，压在框底边上。"""
    box = (PAD, PAD + 4 * SCALE, CANVAS - PAD, CANVAS - PAD - 4 * SCALE)
    # 太阳
    r = 5 * SCALE
    cx, cy = PAD + 18 * SCALE, PAD + 18 * SCALE
    # 远山：两个峰。两端点必须收在框的**内沿**（frame 内侧再让半个线宽），
    # 否则折线的端头会从框右边戳出去一格，缩到 81px 就是一小块毛刺
    base_y = CANVAS - PAD - 4 * SCALE - STROKE
    inner_left = PAD + STROKE
    inner_right = CANVAS - PAD - STROKE
    span = inner_right - inner_left
    return [
        ("rrect", box, CORNER, STROKE),
        ("ellipse", (cx - r, cy - r, cx + r, cy + r), STROKE - 1 * SCALE),
        ("polyline", [(inner_left, base_y),
                      (inner_left + int(span * 0.30), base_y - 30 * SCALE),
                      (inner_left + int(span * 0.50), base_y - 16 * SCALE),
                      (inner_left + int(span * 0.72), base_y - 32 * SCALE),
                      (inner_right, base_y)], STROKE - 1 * SCALE, True),
    ]


def person_ops():
    """人：头 + 肩。肩用一段圆弧，端点落到底边，比实心方块轻。"""
    head_r = 15 * SCALE
    head_cy = PAD + head_r + 2 * SCALE
    sh_top = head_cy + head_r + 6 * SCALE
    sh_left, sh_right = PAD + 2 * SCALE, CANVAS - PAD - 2 * SCALE
    return [
        ("ellipse", (CANVAS // 2 - head_r, head_cy - head_r,
                     CANVAS // 2 + head_r, head_cy + head_r), STROKE),
        # 肩：椭圆弧，PIL 角度 180→360（屏幕上看是过顶点的上半弧）
        ("arc", (sh_left, sh_top, sh_right, sh_top + 2 * (CANVAS - PAD - sh_top)), 180, 360, STROKE),
    ]


ICONS = {"home": home_ops, "album": album_ops, "me": person_ops}


# ---------------------------------------------------------------------------
# PIL 后端 → 81×81 PNG（4 倍超采样后 LANCZOS 缩小）
# ---------------------------------------------------------------------------

def draw_png(ops, color):
    img = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    for op in ops:
        kind = op[0]
        if kind == "polyline":
            _, pts, width, round_join = op
            if round_join:
                d.line(pts, fill=color, width=width, joint="curve")
            else:
                d.line(pts, fill=color, width=width)
        elif kind == "rect":
            _, box, width = op
            d.rectangle(box, outline=color, width=width)
        elif kind == "rrect":
            _, box, radius, width = op
            d.rounded_rectangle(box, radius=radius, outline=color, width=width)
        elif kind == "ellipse":
            _, box, width = op
            d.ellipse(box, outline=color, width=width)
        elif kind == "arc":
            _, box, start, end, width = op
            d.arc(box, start=start, end=end, fill=color, width=width)
        else:
            raise ValueError(f"unknown op: {kind}")
    return img.resize((SIZE, SIZE), Image.LANCZOS)


# ---------------------------------------------------------------------------
# SVG 后端 → 81×81 矢量源
#
# PIL 的 rect/rrect/ellipse/arc 描边都画在 bbox 内侧，SVG 描边默认骑在路径中心，
# 所以这里把几何统一向 bbox 内收半个线宽，让 SVG 渲染结果与 PNG 对齐。
# ---------------------------------------------------------------------------

def _u(v):
    """324 空间坐标 → 81 空间数字字符串（去掉多余的 0）。"""
    s = f"{v / SCALE:.2f}".rstrip("0").rstrip(".")
    return "0" if s in ("", "-0") else s


def _hex(color):
    return "#%02x%02x%02x" % color[:3]


def draw_svg(ops, color):
    stroke = _hex(color)
    lines = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {SIZE} {SIZE}" width="{SIZE}" height="{SIZE}">'
    ]
    for op in ops:
        kind = op[0]
        if kind == "polyline":
            _, pts, width, round_join = op
            points = " ".join(f"{_u(x)},{_u(y)}" for x, y in pts)
            extra = ' stroke-linejoin="round"' if round_join else ""
            lines.append(
                f'  <polyline points="{points}" fill="none" stroke="{stroke}" '
                f'stroke-width="{_u(width)}"{extra}/>'
            )
        elif kind == "rect":
            _, (x0, y0, x1, y1), width = op
            lines.append(
                f'  <rect x="{_u(x0 + width / 2)}" y="{_u(y0 + width / 2)}" '
                f'width="{_u(x1 - x0 - width)}" height="{_u(y1 - y0 - width)}" '
                f'fill="none" stroke="{stroke}" stroke-width="{_u(width)}"/>'
            )
        elif kind == "rrect":
            _, (x0, y0, x1, y1), radius, width = op
            rx = max(radius - width / 2, 0)
            lines.append(
                f'  <rect x="{_u(x0 + width / 2)}" y="{_u(y0 + width / 2)}" '
                f'width="{_u(x1 - x0 - width)}" height="{_u(y1 - y0 - width)}" '
                f'rx="{_u(rx)}" ry="{_u(rx)}" fill="none" '
                f'stroke="{stroke}" stroke-width="{_u(width)}"/>'
            )
        elif kind == "ellipse":
            _, (x0, y0, x1, y1), width = op
            cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
            rx = (x1 - x0) / 2 - width / 2
            ry = (y1 - y0) / 2 - width / 2
            lines.append(
                f'  <ellipse cx="{_u(cx)}" cy="{_u(cy)}" rx="{_u(rx)}" ry="{_u(ry)}" '
                f'fill="none" stroke="{stroke}" stroke-width="{_u(width)}"/>'
            )
        elif kind == "arc":
            _, (x0, y0, x1, y1), start, end, width = op
            if (start, end) != (180, 360):
                raise ValueError("SVG 后端目前只支持 PIL 的 180→360 上半弧")
            cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
            rx = (x1 - x0) / 2 - width / 2
            ry = (y1 - y0) / 2 - width / 2
            # 从椭圆左端点沿上半个弧到右端点（SVG 屏幕坐标 y 向下，顺时针 sweep=1 即从左向上绕到右）
            lines.append(
                f'  <path d="M {_u(cx - rx)} {_u(cy)} A {_u(rx)} {_u(ry)} 0 0 1 '
                f'{_u(cx + rx)} {_u(cy)}" fill="none" stroke="{stroke}" '
                f'stroke-width="{_u(width)}"/>'
            )
        else:
            raise ValueError(f"unknown op: {kind}")
    lines.append("</svg>")
    return "\n".join(lines) + "\n"


def main():
    import os
    os.makedirs(OUT_DIR, exist_ok=True)
    for name, ops_fn in ICONS.items():
        ops = ops_fn()
        for suffix, color in (("", INACTIVE), ("-active", ACTIVE)):
            svg_path = os.path.join(OUT_DIR, f"{name}{suffix}.svg")
            with open(svg_path, "w", encoding="utf-8", newline="\n") as f:
                f.write(draw_svg(ops, color))
            png_path = os.path.join(OUT_DIR, f"{name}{suffix}.png")
            draw_png(ops, color).save(png_path, "PNG", optimize=True)
            print(f"{svg_path}  {os.path.getsize(svg_path)} bytes")
            print(f"{png_path}  {os.path.getsize(png_path)} bytes")


if __name__ == "__main__":
    main()
