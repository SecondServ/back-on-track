package com.hector.backontrack

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import com.hector.backontrack.ui.ListKind
import com.hector.backontrack.ui.continueList
import com.hector.backontrack.ui.listPreview
import com.hector.backontrack.ui.protectMarkers
import com.hector.backontrack.ui.toggleListKind
import org.junit.Assert.assertEquals
import org.junit.Test

/** 正文格式规则：跟网页 web/listtext.js 是同一套，这里守住手机这一半 */
class ListTextTest {

    @Test fun previewHidesAllMarkers() {
        val text = "{居中} # 大**标题**\n## 中标题\n### 小标题\n#### 不是标题\n{居右} - [x] 交房租\n- 要点\n普通**粗**字"
        assertEquals("大标题\n中标题\n小标题\n#### 不是标题\n✓ 交房租\n· 要点\n普通粗字", listPreview(text))
    }

    /** 在文字末尾敲一个回车，返回处理后的结果 */
    private fun enterAtEnd(text: String): TextFieldValue {
        val before = TextFieldValue(text, TextRange(text.length))
        val after = TextFieldValue(text + "\n", TextRange(text.length + 1))
        return continueList(before, after)
    }

    @Test fun enterContinuesCenteredChecklist() {
        val r = enterAtEnd("{居中} - [x] 买牛奶")
        assertEquals("{居中} - [x] 买牛奶\n{居中} - [ ] ", r.text)
        assertEquals(r.text.length, r.selection.end)
    }

    @Test fun enterOnEmptyCenteredItemKeepsAlignment() {
        val r = enterAtEnd("a\n{居中} - [ ] ")
        assertEquals("a\n{居中} ", r.text)
    }

    @Test fun enterAfterCenteredParagraphStaysCentered() {
        assertEquals("{居右} 落款\n{居右} ", enterAtEnd("{居右} 落款").text)
    }

    @Test fun enterAfterPlainLineIsUntouched() {
        assertEquals("普通\n", enterAtEnd("普通").text)
    }

    @Test fun checklistButtonKeepsAlignmentAndDropsHeading() {
        val v = TextFieldValue("{居中} # 标题", TextRange(5))
        assertEquals("{居中} - [ ] 标题", toggleListKind(v, ListKind.Check).text)
        val back = toggleListKind(TextFieldValue("{居中} - [ ] 标题", TextRange(9)), ListKind.Check)
        assertEquals("{居中} 标题", back.text)
    }

    @Test fun caretAtStartOfCenteredLineGoesToPreviousLineEnd() {
        val t = "最后一行\n{居中} 标题"
        val r = protectMarkers(TextFieldValue(t, TextRange(0)), TextFieldValue(t, TextRange(5)))
        assertEquals(4, r.selection.start)
    }

    @Test fun caretInsideMarkerGoesToContentStart() {
        val t = "a\n{居中} # 标题"
        val r = protectMarkers(TextFieldValue(t, TextRange(0)), TextFieldValue(t, TextRange(4)))
        assertEquals(t.indexOf("标题"), r.selection.start)
    }

    @Test fun backspaceIntoMarkerRemovesWholeMarker() {
        val t = "a\n{居中} 标题"
        val content = t.indexOf("标题")
        val before = TextFieldValue(t, TextRange(content))
        val after = TextFieldValue(t.removeRange(content - 1, content), TextRange(content - 1))
        val r = protectMarkers(before, after)
        assertEquals("a\n标题", r.text)
        assertEquals(2, r.selection.start)
    }
}
