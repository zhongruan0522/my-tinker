package me.rerere.rikkahub.data.ai

import kotlinx.datetime.LocalDateTime
import me.rerere.ai.core.MessageRole
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import java.util.TimeZone
import kotlin.time.Instant

class SillyTavernMacrosTest {
    private val defaultTimeZone = TimeZone.getDefault()

    @Before
    fun useUtc() {
        TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
    }

    @After
    fun restoreTimeZone() {
        TimeZone.setDefault(defaultTimeZone)
    }

    /** [chat] 里的每条消息写成 user:文本 或 assistant:文本 */
    private fun evaluate(
        content: String,
        chat: List<String> = emptyList(),
        chatLength: Int = chat.size,
        chatId: String = "conversation-1",
        random: () -> Double = { 0.0 },
        now: String = "2026-12-05T15:27:43Z",
    ): String = SillyTavernMacros.evaluate(
        content,
        MacroEnv(
            userName = "Alice",
            charName = "Bob",
            modelId = "gpt-4o",
            chatId = chatId,
            chat = chat.map {
                val role = if (it.startsWith("user:")) MessageRole.USER else MessageRole.ASSISTANT
                WorldInfoChatMessage(role, "name", it.substringAfter(':'))
            },
            chatLength = chatLength,
            now = { Instant.parse(now) },
            random = random,
        ),
    )

    /** 依次返回 [values]，用完以后一直返回最后一个值 */
    private fun sequence(vararg values: Double): () -> Double {
        val queue = values.toMutableList()
        return { if (queue.size > 1) queue.removeFirst() else queue.first() }
    }

    @Test
    fun `getStringHash and the seeded generator give the same numbers as the JavaScript versions`() {
        assertEquals(4625896200565286.0, getStringHash("hello"), 0.0)
        assertEquals(8636135896215621.0, getStringHash("hello", 11), 0.0)
        val random = SeedRandom("hello.")
        assertEquals(0.9282578795792454, random.nextDouble(), 1e-15)
        assertEquals(0.3752569768646784, random.nextDouble(), 1e-15)
        assertEquals(0.7316977468919549, random.nextDouble(), 1e-15)
        assertEquals(0.23144008215179881, SeedRandom("").nextDouble(), 1e-15)
    }

    // region Names

    @Test
    fun `names are replaced regardless of case`() {
        assertEquals("Alice greets Bob", evaluate("{{USER}} greets {{Char}}"))
        assertEquals("\n", evaluate("{{NEWLINE}}"))
    }

    @Test
    fun `legacy name markers become the matching macros`() {
        assertEquals("Alice-Bob-Bob", evaluate("<user>-<BOT>-<Char>"))
    }

    @Test
    fun `group macros hold the names of a chat with a single character`() {
        assertEquals("Bob|Bob|Bob|Alice", evaluate("{{group}}|{{charIfNotGroup}}|{{groupNotMuted}}|{{notChar}}"))
    }

    @Test
    fun `model and device macros describe the request`() {
        assertEquals("gpt-4o|true|", evaluate("{{model}}|{{isMobile}}|{{input}}"))
    }

    // endregion

    // region Text

    @Test
    fun `newline and space repeat as often as their count says`() {
        assertEquals("a\n\nb", evaluate("a{{newline::2}}b"))
        assertEquals("a   b", evaluate("a{{space::3}}b"))
        assertEquals("a b", evaluate("a{{space}}b"))
    }

    @Test
    fun `a macro called with a wrong number or type of arguments is kept`() {
        assertEquals("{{newline::x}}", evaluate("{{newline::x}}"))
        assertEquals("{{newline::-1}}", evaluate("{{newline::-1}}"))
        assertEquals("{{char::x}}", evaluate("{{char::x}}"))
        assertEquals("{{roll}}", evaluate("{{roll}}"))
        assertEquals("{{datetimeformat}}", evaluate("{{datetimeformat}}"))
    }

    @Test
    fun `trim removes itself together with the newlines around it`() {
        assertEquals("ab", evaluate("a\n{{trim}}\nb"))
        assertEquals("a\n\nb", evaluate("a\n{{noop}}\nb"))
    }

    @Test
    fun `scoped content loses its surrounding whitespace unless the macro has the hash flag`() {
        assertEquals("axb", evaluate("a{{trim}}  x  {{/trim}}b"))
        assertEquals("a  x  b", evaluate("a{{#trim}}  x  {{/trim}}b"))
        assertEquals("cba", evaluate("{{reverse}}abc{{/reverse}}"))
    }

    @Test
    fun `comments disappear`() {
        assertEquals("ab", evaluate("a{{// a note}}b"))
        assertEquals("ab", evaluate("a{{//a note}}b"))
        assertEquals("ab", evaluate("a{{comment::a note}}b"))
        assertEquals("ab", evaluate("a{{//}}First\nSecond{{///}}b"))
        assertEquals("{{//}}", evaluate("{{//}}"))
    }

    @Test
    fun `reverse reverses by character`() {
        assertEquals("anaL ma I", evaluate("{{reverse::I am Lana}}"))
        assertEquals("boB", evaluate("{{reverse::{{char}}}}"))
    }

    @Test
    fun `braces around a macro and escaped braces are preserved`() {
        assertEquals("{Bob}", evaluate("{{{char}}}"))
        assertEquals("{{char}}", evaluate("\\{\\{char\\}\\}"))
        assertEquals("{char}", evaluate("{char}"))
        assertEquals("{{1}}", evaluate("{{1}}"))
    }

    // endregion

    // region Kept macros

    @Test
    fun `macros that depend on data rikkahub does not have are kept`() {
        val text = "{{setvar::gold::10}} {{getvar::gold}} {{.gold}} {{\$gold}} {{description}}"
        assertEquals(text, evaluate(text))
    }

    @Test
    fun `macros inside the arguments of a kept macro are resolved`() {
        assertEquals("{{getvar::Bob-notes}}", evaluate("{{getvar::{{char}}-notes}}"))
    }

    @Test
    fun `closing tags without a matching opening tag are kept`() {
        assertEquals("yes{{/if}}", evaluate("yes{{/if}}"))
        assertEquals("{{/nosuch}}", evaluate("{{/nosuch}}"))
        assertEquals("{{if input}}yes", evaluate("{{if input}}yes"))
    }

    // endregion

    // region Random

    @Test
    fun `random picks one item of the list`() {
        assertEquals("a", evaluate("{{random::a::b::c}}"))
        assertEquals("c", evaluate("{{random::a::b::c}}", random = { 0.99 }))
        assertEquals("", evaluate("{{random::a::}}", random = { 0.99 }))
    }

    @Test
    fun `random accepts the comma separated forms`() {
        assertEquals("b", evaluate("{{random:a,b,c}}", random = { 0.5 }))
        assertEquals("b", evaluate("{{random: a, b , c}}", random = { 0.5 }))
        assertEquals("b", evaluate("{{random a,b,c}}", random = { 0.5 }))
        assertEquals("b", evaluate("{{random:a::b::c}}", random = { 0.5 }))
        assertEquals("b,c", evaluate("{{random:a,b\\,c}}", random = { 0.9 }))
    }

    @Test
    fun `pick keeps its choice for the same chat and position`() {
        val content = "Hair color: {{pick::black::brown::blonde}} {{pick::tall::short}}"
        assertEquals("Hair color: black short", evaluate(content))
        assertEquals("Hair color: black short", evaluate(content))
        assertEquals("Hair color: black", evaluate("Hair color: {{pick::black::brown::blonde}}"))
        assertEquals("Mood: calm", evaluate("Mood: {{pick::happy::sad::calm::angry}}", chatId = "c2"))
        assertEquals("Mood: angry", evaluate("Mood: {{pick::happy::sad::calm::angry}}", chatId = "chat-3"))
        assertEquals("Mood: happy", evaluate("Mood: {{pick::happy,sad,calm,angry}}", chatId = "c2"))
    }

    @Test
    fun `roll follows dice notation`() {
        assertEquals("1", evaluate("{{roll::1d6}}"))
        assertEquals("6", evaluate("{{roll::6}}", random = { 0.99 }))
        assertEquals("20", evaluate("{{roll:d20}}", random = { 0.99 }))
        assertEquals("8", evaluate("{{roll 1d20}}", random = { 0.35 }))
        assertEquals("14", evaluate("{{roll::3d6+3}}", random = sequence(0.0, 0.5, 0.99)))
        assertEquals("", evaluate("{{roll::1d0}}"))
        assertEquals("", evaluate("{{roll::wine}}"))
    }

    // endregion

    // region Conditions

    @Test
    fun `if keeps the content when the condition has a value`() {
        assertEquals("yes", evaluate("{{if char}}yes{{/if}}"))
        assertEquals("", evaluate("{{if input}}yes{{/if}}"))
        assertEquals("yes", evaluate("{{if !input}}yes{{/if}}"))
        assertEquals("else", evaluate("{{if input}}then{{else}}else{{/if}}"))
        assertEquals("then", evaluate("{{if !input}}then{{else}}else{{/if}}"))
        // 写在一行里的 if，条件前面也要有 ::
        assertEquals("", evaluate("{{if::input::shown}}"))
        assertEquals("shown", evaluate("{{if::char::shown}}"))
        assertEquals("{{if input::shown}}", evaluate("{{if input::shown}}"))
    }

    @Test
    fun `an if condition that names a macro takes the value of that macro`() {
        assertEquals("off", evaluate("{{if off}}on{{else}}off{{/if}}"))
        assertEquals("no", evaluate("{{if 0}}yes{{else}}no{{/if}}"))
        // 没有登记的名字不会被求值，条件就是这段文字本身
        assertEquals("shown", evaluate("{{if nosuchmacro}}shown{{/if}}"))
    }

    @Test
    fun `nested if blocks keep their own else`() {
        assertEquals("inner", evaluate("{{if input}}x{{else}}{{if char}}inner{{else}}out{{/if}}{{/if}}"))
        assertEquals("out", evaluate("{{if input}}x{{else}}{{if input}}inner{{else}}out{{/if}}{{/if}}"))
        assertEquals("", evaluate("{{else}}"))
    }

    @Test
    fun `scoped if content is trimmed unless the hash flag is used`() {
        assertEquals("ayesb", evaluate("a{{if char}}\n  yes\n{{/if}}b"))
        assertEquals("a  yes  b", evaluate("a{{#if char}}  yes  {{/if}}b"))
    }

    // endregion

    // region Time

    @Test
    fun `time and date are written in English like in SillyTavern`() {
        assertEquals("3:27 PM", evaluate("{{time}}"))
        assertEquals("15:27", evaluate("{{isotime}}"))
        assertEquals("December 5, 2026", evaluate("{{date}}"))
        assertEquals("Saturday", evaluate("{{weekday}}"))
        assertEquals("2026-12-05", evaluate("{{isodate}}"))
        assertEquals("2026-12-05 15:27:43", evaluate("{{datetimeformat::YYYY-MM-DD HH:mm:ss}}"))
        assertEquals("Saturday, December 5, 2026 3:27 PM", evaluate("{{datetimeformat::LLLL}}"))
    }

    @Test
    fun `time can use a UTC offset`() {
        assertEquals("5:27 PM", evaluate("{{time::UTC+2}}"))
        assertEquals("8:27 AM", evaluate("{{time::UTC-7}}"))
        assertEquals("3:27 PM", evaluate("{{time::utc+2}}"))
        assertEquals("8:27 AM", evaluate("{{time_UTC-7}}"))
    }

    @Test
    fun `hours follow the moment tokens`() {
        assertEquals("24 24 0 00 12 12 AM", evaluate("{{datetimeformat::k kk H HH h hh A}}", now = "2026-12-05T00:05:00Z"))
    }

    @Test
    fun `timeDiff describes the distance between two times`() {
        assertEquals("3 hours ago", evaluate("{{timeDiff::2023-01-01 12:00:00::2023-01-01 15:00:00}}"))
        assertEquals("in 3 hours", evaluate("{{timeDiff::2023-01-01 15:00:00::2023-01-01 12:00:00}}"))
        assertEquals("14 hours ago", evaluate("{{timeDiff::08:00::22:00}}"))
        assertEquals("Invalid date", evaluate("{{timeDiff::soon::later}}"))
    }

    @Test
    fun `idle_duration measures the time since the previous user message`() {
        fun idle(vararg minutesAgo: Int): String {
            val now = LocalDateTime(2026, 12, 5, 15, 27)
            val chat = minutesAgo.map {
                val role = if (it % 2 == 0) MessageRole.USER else MessageRole.ASSISTANT
                WorldInfoChatMessage(role, "name", "text", LocalDateTime(2026, 12, 5, 15, 27 - it))
            }
            return SillyTavernMacros.evaluate(
                "{{idle_duration}}",
                MacroEnv("Alice", "Bob", "gpt-4o", "conversation-1", chat, chat.size, { Instant.parse("2026-12-05T15:27:00Z") }, { 0.0 }),
            )
        }

        assertEquals("10 minutes", idle(10, 9, 0))
        assertEquals("10 minutes", idle(10, 9, 5, 0))
        assertEquals("a few seconds", idle(0, 0))
        assertEquals("just now", idle(0))
    }

    // endregion

    // region Chat

    @Test
    fun `chat macros read the messages of the conversation`() {
        val chat = listOf("user:first", "assistant:second", "user:third")
        val content = "{{lastMessage}}|{{lastUserMessage}}|{{lastCharMessage}}|{{lastMessageId}}|{{allChatRange}}|{{firstIncludedMessageId}}"
        assertEquals("third|third|second|4|0-4|2", evaluate(content, chat = chat, chatLength = 5))
        assertEquals("|||||", evaluate(content))
    }

    // endregion
}
