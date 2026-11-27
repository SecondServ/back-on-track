package com.hector.backontrack.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em

/*
 * 正文里的清单：方框（可以打勾）和圆点。
 *
 * 存的是 Markdown 写法，一行一项：
 *   「- [ ] 买牛奶」 没打勾的方框
 *   「- [x] 交房租」 打了勾的
 *   「- 一个要点」   圆点
 * 选 Markdown 是因为它是通用写法：复制到 Notion / Obsidian 直接就是清单，
 * 粘到微信里也只是多几个符号，照样能读；数据库也不用改。
 *
 * 编辑框里看不到这些符号：符号本身画成透明（字数不变，光标位置一一对应，
 * 撤回、语音插入都不受影响），再在它们的位置上画出方框和圆点。
 */

enum class ListKind { Check, Bullet }

/** 一行的清单标记。prefixLen 是「- [ ] 」或「- 」占几个字 */
private data class Marker(val kind: ListKind, val checked: Boolean, val indent: Int, val prefixLen: Int)

private val CHECK_RE = Regex("""^(\s*)- \[( |x|X)\] """)
private val BULLET_RE = Regex("""^(\s*)[-•] """)

private fun markerOf(line: String): Marker? {
    CHECK_RE.find(line)?.let {
        val indent = it.groupValues[1].length
        return Marker(ListKind.Check, it.groupValues[2] != " ", indent, it.value.length)
    }
    BULLET_RE.find(line)?.let {
        return Marker(ListKind.Bullet, false, it.groupValues[1].length, it.value.length)
    }
    return null
}

/** 每一行的起点（字符下标）和内容 */
private fun lines(text: String): List<Pair<Int, String>> {
    val out = ArrayList<Pair<Int, String>>()
    var start = 0
    while (true) {
        val nl = text.indexOf('\n', start)
        if (nl < 0) { out.add(start to text.substring(start)); break }
        out.add(start to text.substring(start, nl))
        start = nl + 1
    }
    return out
}

/** 列表页的预览：把标记换成看得懂的样子，不露出方括号 */
fun listPreview(text: String): String = text.lines().joinToString("\n") { line ->
    val m = markerOf(line) ?: return@joinToString line
    val body = line.substring(m.prefixLen)
    when {
        m.kind == ListKind.Bullet -> "· $body"
        m.checked -> "✓ $body"
        else -> "○ $body"
    }
}

/**
 * 编辑框的「显示层」：标记画成透明，打了勾的那行变淡、加删除线。
 * 字数一个不变，所以光标位置不用换算。
 */
class ListVisualTransformation(private val dim: Color) : VisualTransformation {
    override fun filter(text: AnnotatedString): TransformedText {
        val raw = text.text
        val out = buildAnnotatedString {
            append(text)
            for ((start, line) in lines(raw)) {
                val m = markerOf(line) ?: continue
                addStyle(SpanStyle(color = Color.Transparent), start + m.indent, start + m.prefixLen)
                // 「- 」本身很窄，圆点会贴着正文：把这两个字的间距拉开，跟方框那行的缩进差不多
                if (m.kind == ListKind.Bullet) {
                    addStyle(SpanStyle(letterSpacing = 0.45.em), start + m.indent, start + m.prefixLen)
                }
                if (m.kind == ListKind.Check && m.checked && line.length > m.prefixLen) {
                    addStyle(SpanStyle(color = dim, textDecoration = TextDecoration.LineThrough),
                        start + m.prefixLen, start + line.length)
                }
            }
        }
        return TransformedText(out, OffsetMapping.Identity)
    }
}

/** 某一行的方框画在哪：标记那几个字所占的位置，竖直方向跟着那一行居中 */
private fun boxRect(layout: TextLayoutResult, start: Int, m: Marker): Rect {
    val a = layout.getBoundingBox(start + m.indent)
    val b = layout.getBoundingBox(start + m.prefixLen - 1)
    val line = layout.getLineForOffset(start + m.indent)
    val top = layout.getLineTop(line)
    val bottom = layout.getLineBottom(line)
    val side = minOf((bottom - top) * 0.62f, b.right - a.left)
    val cy = (top + bottom) / 2
    // 从「-」的左边起算，不按整段标记居中：「x」比空格宽，居中的话打了勾的方框会往右偏
    val left = a.left + side * 0.05f
    return Rect(left, cy - side / 2, left + side, cy + side / 2)
}

/** 在编辑框背后，照着排版结果把方框和圆点画上去 */
fun Modifier.drawListMarkers(
    layout: State<TextLayoutResult?>,
    text: State<String>,
    box: Color,
    checkedFill: Color,
    checkMark: Color,
): Modifier = drawBehind {
    val l = layout.value ?: return@drawBehind
    val t = text.value
    if (l.layoutInput.text.text != t) return@drawBehind   // 排版还没跟上新文字
    for ((start, line) in lines(t)) {
        val m = markerOf(line) ?: continue
        if (start + m.prefixLen > t.length) continue
        val r = boxRect(l, start, m)
        when (m.kind) {
            // 圆点放在「- 」两个字所占位置的正中，离正文留出一点空
            ListKind.Bullet -> {
                val a = l.getBoundingBox(start + m.indent)
                val b = l.getBoundingBox(start + m.prefixLen - 1)
                drawCircle(box, r.width * 0.2f, Offset((a.left + b.right) / 2, r.center.y))
            }
            ListKind.Check -> drawCheckbox(r, m.checked, box, checkedFill, checkMark)
        }
    }
}

private fun DrawScope.drawCheckbox(r: Rect, checked: Boolean, box: Color, fill: Color, mark: Color) {
    val corner = CornerRadius(r.width * 0.2f)
    if (checked) {
        drawRoundRect(fill, r.topLeft, r.size, corner)
        val p = Path().apply {
            moveTo(r.left + r.width * 0.24f, r.top + r.height * 0.52f)
            lineTo(r.left + r.width * 0.43f, r.top + r.height * 0.70f)
            lineTo(r.left + r.width * 0.77f, r.top + r.height * 0.32f)
        }
        drawPath(p, mark, style = Stroke(r.width * 0.13f, cap = StrokeCap.Round, join = StrokeJoin.Round))
    } else {
        val w = r.width * 0.09f
        drawRoundRect(box, r.topLeft + Offset(w / 2, w / 2), Size(r.width - w, r.height - w),
            corner, style = Stroke(w))
    }
}

/**
 * 点方框打勾。点在方框上（左右放宽一点，手指粗）就切换勾选、吃掉这次点击；
 * 点在别处照常放光标、选字。
 */
fun Modifier.tapToToggleChecks(
    layout: State<TextLayoutResult?>,
    value: State<TextFieldValue?>,
    onToggle: (TextFieldValue) -> Unit,
): Modifier = pointerInput(Unit) {
    val slop = 10.dp.toPx()
    awaitEachGesture {
        val down = awaitFirstDown(pass = PointerEventPass.Initial)
        val l = layout.value ?: return@awaitEachGesture
        val v = value.value ?: return@awaitEachGesture
        if (l.layoutInput.text.text != v.text) return@awaitEachGesture
        val hit = lines(v.text).firstOrNull { (start, line) ->
            val m = markerOf(line)
            m?.kind == ListKind.Check && boxRect(l, start, m).inflate(slop).contains(down.position)
        } ?: return@awaitEachGesture
        down.consume()
        // 等手指抬起再切换；抬起事件也吃掉，免得编辑框把光标挪过来、弹出键盘
        val up = waitForUpOrCancellation(PointerEventPass.Initial) ?: return@awaitEachGesture
        up.consume()
        onToggle(toggleCheck(v, hit.first, hit.second))
    }
}

private suspend fun androidx.compose.ui.input.pointer.AwaitPointerEventScope.waitForUpOrCancellation(
    pass: PointerEventPass,
): androidx.compose.ui.input.pointer.PointerInputChange? {
    while (true) {
        val e = awaitPointerEvent(pass)
        val c = e.changes.firstOrNull() ?: return null
        if (!c.pressed) return c
        // 手指拖出去了（在滚动页面）就不算点
        if (c.isConsumed) return null
    }
}

/** 把某一行的「- [ ]」和「- [x]」互换。光标原样不动 */
private fun toggleCheck(v: TextFieldValue, start: Int, line: String): TextFieldValue {
    val m = markerOf(line) ?: return v
    val i = start + m.indent + 3   // 「- [」之后那个字
    val now = v.text[i]
    val text = v.text.substring(0, i) + (if (now == ' ') 'x' else ' ') + v.text.substring(i + 1)
    return v.copy(text = text)
}

/**
 * 工具栏按钮：把选中的几行（没选就是光标所在那行）变成方框 / 圆点。
 * 已经全是这种了就去掉，再点一下变回普通文字。
 */
fun toggleListKind(v: TextFieldValue, kind: ListKind): TextFieldValue {
    val text = v.text
    val selStart = minOf(v.selection.start, v.selection.end)
    val selEnd = maxOf(v.selection.start, v.selection.end)
    val all = lines(text)
    val touched = all.filter { (start, line) ->
        start <= selEnd && start + line.length >= selStart
    }.ifEmpty { return v }
    val removing = touched.all { markerOf(it.second)?.kind == kind }

    val sb = StringBuilder()
    var cursorShift = 0
    var startShift = 0
    var endShift = 0
    var prev = 0
    for ((start, line) in touched) {
        sb.append(text, prev, start)
        val m = markerOf(line)
        val indent = line.takeWhile { it == ' ' || it == '\t' }
        val body = if (m != null) line.substring(m.prefixLen) else line.substring(indent.length)
        val newPrefix = when {
            removing -> ""
            kind == ListKind.Check -> "- [ ] "
            else -> "- "
        }
        val oldLen = m?.prefixLen ?: indent.length
        val newLine = indent + newPrefix + body
        val delta = (indent.length + newPrefix.length) - oldLen
        sb.append(newLine)
        if (start <= v.selection.end) cursorShift += delta
        if (start <= selStart) startShift += delta
        if (start <= selEnd) endShift += delta
        prev = start + line.length
    }
    sb.append(text, prev, text.length)
    val sel = if (v.selection.collapsed) TextRange((v.selection.end + cursorShift).coerceIn(0, sb.length))
              else TextRange((selStart + startShift).coerceIn(0, sb.length),
                             (selEnd + endShift).coerceIn(0, sb.length))
    return TextFieldValue(sb.toString(), sel)
}

/**
 * 打字时的清单手感，跟手机备忘录一样：
 *   在清单项末尾回车 → 下一行自动带上方框 / 圆点（新方框总是没打勾的）
 *   在空的清单项上回车 → 退出清单，那一行变回空行
 * 不是「刚敲了一个回车」的改动原样返回。
 */
fun continueList(before: TextFieldValue, after: TextFieldValue): TextFieldValue {
    if (after.text.length != before.text.length + 1) return after
    if (!after.selection.collapsed) return after
    val at = after.selection.end - 1
    if (at < 0 || after.text[at] != '\n') return after
    if (after.text.substring(0, at) + after.text.substring(at + 1) != before.text) return after

    val lineStart = after.text.lastIndexOf('\n', at - 1) + 1
    val line = after.text.substring(lineStart, at)
    val m = markerOf(line) ?: return after
    if (line.length == m.prefixLen) {
        // 空的清单项上回车：去掉这一行的标记，不换行
        val text = after.text.substring(0, lineStart) + after.text.substring(at + 1)
        return TextFieldValue(text, TextRange(lineStart))
    }
    val prefix = " ".repeat(m.indent) + if (m.kind == ListKind.Check) "- [ ] " else "- "
    val text = after.text.substring(0, at + 1) + prefix + after.text.substring(at + 1)
    return TextFieldValue(text, TextRange(at + 1 + prefix.length))
}

/** 键盘上方的小工具栏：方框、圆点 */
@Composable
fun ListToolbar(onCheck: () -> Unit, onBullet: () -> Unit, modifier: Modifier = Modifier) {
    val ink = MaterialTheme.colorScheme.onSurface
    Surface(
        shape = RoundedCornerShape(20.dp),
        color = MaterialTheme.colorScheme.surfaceVariant,
        tonalElevation = 3.dp,
        shadowElevation = 2.dp,
        modifier = modifier,
    ) {
        Row(Modifier.padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = onCheck) {
                Canvas(Modifier.size(16.dp)) {
                    drawCheckbox(Rect(Offset.Zero, size), false, ink, ink, ink)
                }
                Spacer(Modifier.width(6.dp))
                Text("清单", color = ink)
            }
            TextButton(onClick = onBullet) {
                Canvas(Modifier.size(16.dp)) {
                    drawCircle(ink, size.width * 0.2f, center)
                }
                Spacer(Modifier.width(2.dp))
                Text("圆点", color = ink)
            }
        }
    }
}
