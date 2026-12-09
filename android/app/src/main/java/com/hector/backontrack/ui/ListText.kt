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
import androidx.compose.ui.text.ParagraphStyle
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.font.FontWeight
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
 *
 * 网页版（web/listtext.js）还能加这几种格式，规则两边完全一样，手机上照样显示：
 *   「{居中} 」「{居右} 」行首的对齐记号（可以跟标题、清单叠在一起：「{居中} # 标题」）
 *   「# 大标题」「## 中标题」「### 小标题」字号四档，不写就是正文
 *   「**加粗**」
 * 记号同样画成透明、而且缩到几乎没有宽度 —— 不然加粗的字两边会空出一截。
 */

enum class ListKind { Check, Bullet }

/**
 * 一行的清单标记。
 * lead 是行首对齐记号占几个字（没有就是 0），indent 是它后面的缩进空格数，
 * prefixLen 是从行首到正文开始一共几个字（对齐记号 + 缩进 + 「- [ ] 」或「- 」）
 */
private data class Marker(
    val kind: ListKind, val checked: Boolean, val indent: Int, val prefixLen: Int, val lead: Int = 0,
) {
    /** 「-」在这一行里的位置 */
    val at: Int get() = lead + indent
}

private val ALIGN_RE = Regex("""^\{(居中|居右)\} """)
private val HEADING_RE = Regex("""^(#{1,3}) """)
private val BOLD_RE = Regex("""\*\*(.+?)\*\*""")

/** 行首对齐记号占几个字；没有就是 0 */
private fun alignLen(line: String): Int = ALIGN_RE.find(line)?.value?.length ?: 0

private fun alignOf(line: String): androidx.compose.ui.text.style.TextAlign? =
    when (ALIGN_RE.find(line)?.groupValues?.get(1)) {
        "居中" -> androidx.compose.ui.text.style.TextAlign.Center
        "居右" -> androidx.compose.ui.text.style.TextAlign.End
        else -> null
    }

/** 标题级别（1 大标题 / 2 中标题 / 3 小标题）和记号长度（「# 」「## 」「### 」），不是标题返回 null */
private fun headingOf(line: String): Pair<Int, Int>? {
    val rest = line.substring(alignLen(line))
    val m = HEADING_RE.find(rest) ?: return null
    return m.groupValues[1].length to m.value.length
}

private val CHECK_RE = Regex("""^(\s*)- \[( |x|X)\] """)
private val BULLET_RE = Regex("""^(\s*)[-•] """)

private fun markerOf(line: String): Marker? {
    val lead = alignLen(line)
    val rest = line.substring(lead)
    CHECK_RE.find(rest)?.let {
        val indent = it.groupValues[1].length
        return Marker(ListKind.Check, it.groupValues[2] != " ", indent, lead + it.value.length, lead)
    }
    BULLET_RE.find(rest)?.let {
        return Marker(ListKind.Bullet, false, it.groupValues[1].length, lead + it.value.length, lead)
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
fun listPreview(text: String): String = text.lines().joinToString("\n") { raw ->
    // 对齐、标题、加粗的记号在预览里一概不露
    val line = raw.replace(BOLD_RE, "$1")
    val m = markerOf(line) ?: return@joinToString headingOf(line)
        ?.let { (_, len) -> line.substring(alignLen(line) + len) } ?: line.substring(alignLen(line))
    val body = line.substring(m.prefixLen)
    when {
        m.kind == ListKind.Bullet -> "· $body"
        m.checked -> "✓ $body"
        else -> "○ $body"
    }
}

/**
 * 编辑框的「显示层」：标记画成透明，打了勾的那行变淡、加删除线；
 * 标题放大加粗、**加粗** 的字加粗、居中 / 靠右的行对齐。
 * 字数一个不变，所以光标位置不用换算。
 */
class ListVisualTransformation(private val dim: Color) : VisualTransformation {
    override fun filter(text: AnnotatedString): TransformedText {
        val raw = text.text
        val all = lines(raw)

        // 居中 / 靠右要让那一行单独成一段（ParagraphStyle）。可 Compose 会把段落的边界
        // 当成一次换行，旁边原本的换行符再换一次，就多出一行空白。
        // 所以显示层里把挨着它的换行符换成零宽空格：字数不变、光标照样一一对应，
        // 换行交给段落边界来做。真正的正文里换行符原样还在。
        val aligned = all.mapNotNull { (start, line) -> alignOf(line)?.let { Triple(start, line, it) } }
        val shown = StringBuilder(raw)
        for ((start, line, _) in aligned) {
            if (start > 0) shown.setCharAt(start - 1, ZERO_WIDTH)
            val end = start + line.length
            if (end < raw.length) shown.setCharAt(end, ZERO_WIDTH)
        }

        val out = buildAnnotatedString {
            append(shown.toString())
            for ((start, line, align) in aligned) {
                val end = start + line.length
                // 段落连着它后面那个（已经换成零宽空格的）换行符，相邻两行都居中时中间不留缝
                addStyle(ParagraphStyle(textAlign = align), start, if (end < raw.length) end + 1 else end)
            }
            for ((start, line) in all) {
                val lead = alignLen(line)
                val heading = headingOf(line)
                val contentStart = lead + (heading?.second ?: 0)
                // 只有记号、还没有字的行，记号不能缩没 —— 不然这一行塌成一条线，光标都看不见
                val hasContent = line.length > contentStart
                if (lead > 0) hideMarker(start, start + lead, shrink = hasContent)
                if (heading != null) {
                    hideMarker(start + lead, start + contentStart, shrink = hasContent)
                    addStyle(SpanStyle(fontSize = when (heading.first) { 1 -> 1.5.em; 2 -> 1.3.em; else -> 1.12.em },
                        fontWeight = FontWeight.Bold), start + contentStart, start + line.length)
                }
                for (b in BOLD_RE.findAll(line)) {
                    val s0 = start + b.range.first
                    val e0 = start + b.range.last + 1
                    hideMarker(s0, s0 + 2, shrink = true)
                    hideMarker(e0 - 2, e0, shrink = true)
                    addStyle(SpanStyle(fontWeight = FontWeight.Bold), s0 + 2, e0 - 2)
                }
                val m = markerOf(line) ?: continue
                addStyle(SpanStyle(color = Color.Transparent), start + m.at, start + m.prefixLen)
                // 「- 」本身很窄，圆点会贴着正文：把这两个字的间距拉开，跟方框那行的缩进差不多
                if (m.kind == ListKind.Bullet) {
                    addStyle(SpanStyle(letterSpacing = 0.45.em), start + m.at, start + m.prefixLen)
                }
                if (m.kind == ListKind.Check && m.checked && line.length > m.prefixLen) {
                    addStyle(SpanStyle(color = dim, textDecoration = TextDecoration.LineThrough),
                        start + m.prefixLen, start + line.length)
                }
            }
        }
        return TransformedText(out, OffsetMapping.Identity)
    }

    /** 记号：透明；shrink 时再缩到几乎没有宽度，免得在字中间空出一截 */
    private fun AnnotatedString.Builder.hideMarker(from: Int, to: Int, shrink: Boolean) {
        addStyle(if (shrink) SpanStyle(color = Color.Transparent, fontSize = 0.05.em)
                 else SpanStyle(color = Color.Transparent), from, to)
    }
}

private const val ZERO_WIDTH = '\u200B'

/** 排版结果对得上当前文字吗（显示层换过几个字，所以只比长度） */
private fun TextLayoutResult.matches(text: String) = layoutInput.text.length == text.length

/** 某一行的方框画在哪：标记那几个字所占的位置，竖直方向跟着那一行居中 */
private fun boxRect(layout: TextLayoutResult, start: Int, m: Marker): Rect {
    val a = layout.getBoundingBox(start + m.at)
    val b = layout.getBoundingBox(start + m.prefixLen - 1)
    val line = layout.getLineForOffset(start + m.at)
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
    if (!l.matches(t)) return@drawBehind   // 排版还没跟上新文字
    for ((start, line) in lines(t)) {
        val m = markerOf(line) ?: continue
        if (start + m.prefixLen > t.length) continue
        val r = boxRect(l, start, m)
        when (m.kind) {
            // 圆点放在「- 」两个字所占位置的正中，离正文留出一点空
            ListKind.Bullet -> {
                val a = l.getBoundingBox(start + m.at)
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
        if (!l.matches(v.text)) return@awaitEachGesture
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
    val i = start + m.at + 3   // 「- [」之后那个字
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
        // 行首的对齐记号原样留着；标题变清单时去掉「# 」
        val lead = line.substring(0, alignLen(line))
        val rest = line.substring(lead.length)
        val indent = rest.takeWhile { it == ' ' || it == '\t' }
        val oldLen = m?.prefixLen ?: (lead.length + (headingOf(line)?.second ?: indent.length))
        val body = line.substring(oldLen)
        val newPrefix = when {
            removing -> ""
            kind == ListKind.Check -> "- [ ] "
            else -> "- "
        }
        val keepIndent = if (headingOf(line) != null) "" else indent
        val newLine = lead + keepIndent + newPrefix + body
        val delta = (lead.length + keepIndent.length + newPrefix.length) - oldLen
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
    val lead = line.substring(0, alignLen(line))
    val m = markerOf(line)
    if (m == null) {
        // 不是清单：居中 / 靠右的行回车，新的一行接着同样对齐（跟网页一样）
        if (lead.isEmpty()) return after
        val text = after.text.substring(0, at + 1) + lead + after.text.substring(at + 1)
        return TextFieldValue(text, TextRange(at + 1 + lead.length))
    }
    if (line.length == m.prefixLen) {
        // 空的清单项上回车：去掉这一行的清单标记（对齐留着），不换行
        val text = after.text.substring(0, lineStart) + lead + after.text.substring(at + 1)
        return TextFieldValue(text, TextRange(lineStart + lead.length))
    }
    val prefix = lead + " ".repeat(m.indent) + if (m.kind == ListKind.Check) "- [ ] " else "- "
    val text = after.text.substring(0, at + 1) + prefix + after.text.substring(at + 1)
    return TextFieldValue(text, TextRange(at + 1 + prefix.length))
}

/** 行首被藏起来的格式记号（对齐 + 标题）一共几个字；清单记号不算，它有自己的画法 */
private fun hiddenPrefixLen(line: String): Int = alignLen(line) + (headingOf(line)?.second ?: 0)

/**
 * 别让光标和退格碰到藏起来的格式记号。
 *
 * 记号是透明的、几乎没有宽度，人看不见它，却可能把光标点进它里面：
 * 居中那一行前面的换行符在显示层里换成了零宽空格（见 ListVisualTransformation），
 * 于是点上一行的末尾，光标会落到居中那行的最开头、记号前面 —— 这时候打字，
 * 「{居中} 」就被拆坏，原始符号全露出来了。
 *
 *   光标停在这种行的行首 → 挪回上一行末尾（点上一行末尾时本来就想去那儿）
 *   光标停在记号中间     → 挪到记号后面、正文开头
 *   退格删到了记号       → 整个记号一起去掉（等于去掉这一行的格式，跟网页一样）
 */
fun protectMarkers(before: TextFieldValue, after: TextFieldValue): TextFieldValue {
    // 退格删掉了记号里的一个字
    if (after.text.length == before.text.length - 1 && after.selection.collapsed) {
        val d = after.selection.start
        if (d in before.text.indices) {
            for ((start, line) in lines(before.text)) {
                val h = hiddenPrefixLen(line)
                if (h > 0 && d >= start && d < start + h) {
                    val text = before.text.substring(0, start) + before.text.substring(start + h)
                    return TextFieldValue(text, TextRange(start))
                }
            }
        }
        return after
    }
    // 只是挪了光标（点了一下）：看它是不是落进了记号里
    if (after.text != before.text || !after.selection.collapsed) return after
    val c = after.selection.start
    for ((start, line) in lines(after.text)) {
        val h = hiddenPrefixLen(line)
        if (h == 0 || c < start || c >= start + h) continue
        val to = if (c == start && start > 0 && alignLen(line) > 0) start - 1 else start + h
        return after.copy(selection = TextRange(to))
    }
    return after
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

/** 英文单词 / 数字：连在一起的算一个，带撇号或连字符的（don't、one-on-one）也算一个 */
private val LATIN_WORD_RE = Regex("""[A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*""")

/**
 * 字数，按中文写作的习惯数：一个汉字算 1，一个英文单词（或一串数字）算 1，
 * 标点、空格、换行不算。
 *
 * 先过一遍 listPreview，把对齐「{居中}」、标题 #、加粗 **、清单方框这些格式记号去掉 ——
 * 尤其「{居中}」本身是两个汉字，不去掉每个居中的行都会多算两个字。
 */
fun wordCount(text: String): Int {
    val plain = listPreview(text)
    var han = 0
    var i = 0
    while (i < plain.length) {
        val cp = plain.codePointAt(i)
        val script = Character.UnicodeScript.of(cp)
        if (script == Character.UnicodeScript.HAN ||
            script == Character.UnicodeScript.HIRAGANA ||
            script == Character.UnicodeScript.KATAKANA ||
            script == Character.UnicodeScript.HANGUL) han++
        i += Character.charCount(cp)
    }
    return han + LATIN_WORD_RE.findAll(plain).count()
}
