package me.rerere.rikkahub.data.ai

import me.rerere.ai.core.MessageRole
import me.rerere.rikkahub.data.datastore.WorldInfoSetting
import me.rerere.rikkahub.data.model.LorebookEntry
import me.rerere.rikkahub.data.model.WorldInfoLogic
import me.rerere.rikkahub.data.model.WorldInfoPosition
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class WorldInfoTest {
    private fun chat(vararg texts: String) = texts.map { WorldInfoChatMessage(MessageRole.USER, "user", it) }

    private fun entry(
        key: String = "trigger",
        content: String = "content",
        position: Int = WorldInfoPosition.BEFORE_CHAR,
        order: Int = 100,
        keysecondary: List<String> = emptyList(),
        scanDepth: Int? = null,
        matchWholeWords: Boolean? = null,
        configure: LorebookEntry.() -> LorebookEntry = { this },
    ) = LorebookEntry(
        key = listOf(key),
        content = content,
        position = position,
        order = order,
        keysecondary = keysecondary,
        scanDepth = scanDepth,
        matchWholeWords = matchWholeWords,
    ).configure()

    private fun evaluate(
        vararg entries: LorebookEntry,
        chat: List<WorldInfoChatMessage> = chat("trigger"),
        setting: WorldInfoSetting = WorldInfoSetting(),
        userName: String = "user",
        charName: String = "assistant",
        characterContext: String = "",
        chatLength: Int = chat.size,
        random: () -> Double = { 0.0 },
        macroContext: MacroContext = MacroContext(),
    ) = evaluateWorldInfo(
        entries = entries.toList(),
        chat = chat,
        setting = setting,
        userName = userName,
        charName = charName,
        characterContext = characterContext,
        chatLength = chatLength,
        random = random,
        macroContext = macroContext,
    )

    // region Activation
    @Test
    fun `a keyword in the chat activates the entry`() {
        val result = evaluate(entry(key = "dragon", content = "Dragons live in the north."), chat = chat("A dragon appeared"))

        assertEquals(listOf("Dragons live in the north."), result.beforeChar)
    }

    @Test
    fun `a keyword that is not in the chat leaves the entry inactive`() {
        assertTrue(evaluate(entry(key = "dragon"), chat = chat("A wolf appeared")).isEmpty)
    }

    @Test
    fun `only the latest messages within the scan depth are scanned`() {
        val chat = chat("dragon", "wolf", "cat")

        assertTrue(evaluate(entry(key = "cat"), chat = chat).beforeChar.isNotEmpty())
        assertTrue(evaluate(entry(key = "wolf"), chat = chat).beforeChar.isNotEmpty())
        assertTrue(evaluate(entry(key = "dragon"), chat = chat).isEmpty)
        assertTrue(evaluate(entry(key = "dragon", scanDepth = 3), chat = chat).beforeChar.isNotEmpty())

        val setting = WorldInfoSetting(scanDepth = 1)
        assertTrue(evaluate(entry(key = "cat"), chat = chat, setting = setting).beforeChar.isNotEmpty())
        assertTrue(evaluate(entry(key = "wolf"), chat = chat, setting = setting).isEmpty)
        assertTrue(evaluate(entry(key = "cat", scanDepth = 0), chat = chat).isEmpty)
    }

    @Test
    fun `speaker names take part in matching`() {
        val chat = listOf(
            WorldInfoChatMessage(MessageRole.USER, "Alice", "hello"),
            WorldInfoChatMessage(MessageRole.ASSISTANT, "Bob", "hi"),
        )

        assertTrue(evaluate(entry(key = "alice"), chat = chat).beforeChar.isNotEmpty())
        assertTrue(evaluate(entry(key = "Bob:"), chat = chat).beforeChar.isNotEmpty())
        assertTrue(evaluate(entry(key = "alice"), chat = chat, setting = WorldInfoSetting(includeNames = false)).isEmpty)
        assertTrue(evaluate(entry(key = "hello"), chat = chat, setting = WorldInfoSetting(includeNames = false)).beforeChar.isNotEmpty())
    }

    @Test
    fun `matching ignores case unless the entry is case sensitive`() {
        val chat = chat("A DRAGON appeared")

        assertTrue(evaluate(entry(key = "dragon"), chat = chat).beforeChar.isNotEmpty())
        assertTrue(evaluate(entry(key = "dragon") { copy(caseSensitive = true) }, chat = chat).isEmpty)
        assertTrue(evaluate(entry(key = "DRAGON") { copy(caseSensitive = true) }, chat = chat).beforeChar.isNotEmpty())

        val setting = WorldInfoSetting(caseSensitive = true)
        assertTrue(evaluate(entry(key = "dragon"), chat = chat, setting = setting).isEmpty)
        assertTrue(evaluate(entry(key = "dragon") { copy(caseSensitive = false) }, chat = chat, setting = setting).beforeChar.isNotEmpty())
    }

    @Test
    fun `whole word matching`() {
        val chat = chat("he concatenated the notes")

        assertTrue(evaluate(entry(key = "cat"), chat = chat).beforeChar.isNotEmpty())
        assertTrue(evaluate(entry(key = "cat", matchWholeWords = true), chat = chat).isEmpty)
        assertTrue(evaluate(entry(key = "notes", matchWholeWords = true), chat = chat).beforeChar.isNotEmpty())
        // 多个词的关键词按子串匹配
        assertTrue(evaluate(entry(key = "the notes", matchWholeWords = true), chat = chat).beforeChar.isNotEmpty())

        val setting = WorldInfoSetting(matchWholeWords = true)
        assertTrue(evaluate(entry(key = "cat"), chat = chat, setting = setting).isEmpty)
        assertTrue(evaluate(entry(key = "cat") { copy(matchWholeWords = false) }, chat = chat, setting = setting).beforeChar.isNotEmpty())
    }

    @Test
    fun `keys written as regex literals are matched as regular expressions`() {
        assertTrue(evaluate(entry(key = "/h.llo/i"), chat = chat("Hello there")).beforeChar.isNotEmpty())
        // 扫描文本以分隔符和说话者名字开头，^ 匹配不到消息正文
        assertTrue(evaluate(entry(key = "/^hello/i"), chat = chat("Hello there")).isEmpty)
        assertTrue(evaluate(entry(key = "/there$/"), chat = chat("Hello there")).beforeChar.isNotEmpty())
        assertTrue(evaluate(entry(key = "/a\\/b/"), chat = chat("a/b")).beforeChar.isNotEmpty())
    }

    @Test
    fun `keys that are not valid regex literals are matched as plain text`() {
        assertTrue(evaluate(entry(key = "/(/"), chat = chat("a (/(/ b")).beforeChar.isNotEmpty())
        assertTrue(evaluate(entry(key = "/(a/"), chat = chat("(a")).isEmpty)
        // pattern 里没有转义的斜杠不算正则字面量，整个关键词按普通文本匹配
        assertTrue(evaluate(entry(key = "/a/b/"), chat = chat("a/b")).isEmpty)
        assertTrue(evaluate(entry(key = "/a/b/"), chat = chat("x /a/b/ y")).beforeChar.isNotEmpty())
    }

    @Test
    fun `any secondary keyword activates an AND ANY entry`() {
        val selective = entry(key = "dragon", keysecondary = listOf("gold", "fire"))

        assertTrue(evaluate(selective, chat = chat("a fire dragon")).beforeChar.isNotEmpty())
        assertTrue(evaluate(selective, chat = chat("a dragon")).isEmpty)
        assertTrue(evaluate(selective.copy(selective = false), chat = chat("a dragon")).beforeChar.isNotEmpty())
    }

    @Test
    fun `NOT ALL activates when any secondary keyword is missing`() {
        val selective = entry(key = "dragon", keysecondary = listOf("gold", "fire")) { copy(selectiveLogic = WorldInfoLogic.NOT_ALL) }

        assertTrue(evaluate(selective, chat = chat("a fire dragon")).beforeChar.isNotEmpty())
        assertTrue(evaluate(selective, chat = chat("a gold fire dragon")).isEmpty)
    }

    @Test
    fun `NOT ANY activates when no secondary keyword is present`() {
        val selective = entry(key = "dragon", keysecondary = listOf("gold", "fire")) { copy(selectiveLogic = WorldInfoLogic.NOT_ANY) }

        assertTrue(evaluate(selective, chat = chat("a dragon")).beforeChar.isNotEmpty())
        assertTrue(evaluate(selective, chat = chat("a fire dragon")).isEmpty)
    }

    @Test
    fun `AND ALL activates when every secondary keyword is present`() {
        val selective = entry(key = "dragon", keysecondary = listOf("gold", "fire")) { copy(selectiveLogic = WorldInfoLogic.AND_ALL) }

        assertTrue(evaluate(selective, chat = chat("a gold fire dragon")).beforeChar.isNotEmpty())
        assertTrue(evaluate(selective, chat = chat("a fire dragon")).isEmpty)
    }

    @Test
    fun `constant entries activate without keywords`() {
        val constant = entry(key = "", content = "always") { copy(constant = true) }

        assertEquals(listOf("always"), evaluate(constant, chat = chat("anything")).beforeChar)
        assertTrue(evaluate(entry(key = ""), chat = chat("anything")).isEmpty)
        assertTrue(evaluate(constant.copy(disable = true), chat = chat("anything")).isEmpty)
    }

    @Test
    fun `decorators force or prevent activation`() {
        assertEquals(listOf("forced"), evaluate(entry(key = "", content = "@@activate\nforced")).beforeChar)
        assertTrue(evaluate(entry(content = "@@dont_activate\nblocked")).isEmpty)
        // 装饰器之后的内容原样保留，包括看起来像装饰器的行
        assertEquals(
            listOf("line1\n@@looks like a decorator\nline2"),
            evaluate(entry(key = "", content = "@@activate\nline1\n@@looks like a decorator\nline2")).beforeChar,
        )
    }

    @Test
    fun `entries restricted to other generation types stay inactive`() {
        assertTrue(evaluate(entry { copy(triggers = listOf("swipe")) }).isEmpty)
        assertTrue(evaluate(entry { copy(triggers = listOf("normal")) }).beforeChar.isNotEmpty())
    }

    @Test
    fun `delayed entries wait for enough chat messages`() {
        val delayed = entry { copy(delay = 3) }

        assertTrue(evaluate(delayed, chatLength = 2).isEmpty)
        assertTrue(evaluate(delayed, chatLength = 3).beforeChar.isNotEmpty())
    }

    @Test
    fun `entries can match the system prompt the way character fields are matched`() {
        val castle = entry(key = "castle") { copy(matchCharacterDescription = true) }

        assertTrue(evaluate(castle, chat = chat("hello")).isEmpty)
        assertTrue(evaluate(castle, chat = chat("hello"), characterContext = "The castle stands on a hill").beforeChar.isNotEmpty())
    }

    @Test
    fun `user and character names are substituted in keys and content`() {
        val greeting = entry(key = "dear {{user}}", content = "{{char}} greets {{user}}")

        val result = evaluate(greeting, chat = chat("dear Alice"), userName = "Alice", charName = "Bob")

        assertEquals(listOf("Bob greets Alice"), result.beforeChar)
    }

    @Test
    fun `SillyTavern macros in the content are resolved when the entry activates`() {
        val loot = entry(
            key = "dragon",
            content = "{{char}} rolls {{roll::1d6}} and picks {{pick::red::blue}}",
        )

        val result = evaluate(loot, chat = chat("a dragon"), charName = "Bob", random = { 0.0 })

        assertEquals(listOf("Bob rolls 1 and picks red"), result.beforeChar)
    }

    @Test
    fun `SillyTavern macros in keys are resolved before matching`() {
        val greeting = entry(key = "{{roll::1}} dragon", content = "hello")

        assertEquals(listOf("hello"), evaluate(greeting, chat = chat("1 dragon"), random = { 0.5 }).beforeChar)
        assertTrue(evaluate(greeting, chat = chat("2 dragon"), random = { 0.5 }).isEmpty)
    }

    @Test
    fun `pick keeps its choice across scans of the same conversation`() {
        val mood = entry(key = "mood", content = "Mood: {{pick::happy::sad::calm::angry}}")

        val first = evaluate(mood, chat = chat("mood"), macroContext = MacroContext(chatId = "c2")).beforeChar
        val second = evaluate(mood, chat = chat("mood"), macroContext = MacroContext(chatId = "c2")).beforeChar
        val other = evaluate(mood, chat = chat("mood"), macroContext = MacroContext(chatId = "chat-3")).beforeChar

        assertEquals(listOf("Mood: calm"), first)
        assertEquals(first, second)
        assertEquals(listOf("Mood: angry"), other)
    }
    // endregion

    // region Inclusion groups and probability
    @Test
    fun `probability decides whether a matched entry activates`() {
        val likely = entry { copy(probability = 40, useProbability = true) }

        assertTrue(evaluate(likely, random = { 0.3 }).beforeChar.isNotEmpty())
        assertTrue(evaluate(likely, random = { 0.5 }).isEmpty)
        assertTrue(evaluate(likely.copy(useProbability = false, probability = 0), random = { 0.99 }).beforeChar.isNotEmpty())
    }

    @Test
    fun `one entry of an inclusion group is picked by weight`() {
        val first = entry(key = "dragon", content = "first") { copy(group = "beasts", groupWeight = 50) }
        val second = entry(key = "dragon", content = "second") { copy(group = "beasts", groupWeight = 50) }

        assertEquals(listOf("first"), evaluate(first, second, chat = chat("a dragon"), random = { 0.5 }).beforeChar)
        assertEquals(listOf("second"), evaluate(first, second, chat = chat("a dragon"), random = { 0.9 }).beforeChar)
    }

    @Test
    fun `group override wins over the roll`() {
        val first = entry(key = "dragon", content = "first", order = 10) { copy(group = "beasts", groupOverride = true) }
        val second = entry(key = "dragon", content = "second", order = 20) { copy(group = "beasts", groupOverride = true) }
        val third = entry(key = "dragon", content = "third") { copy(group = "beasts") }

        assertEquals(listOf("second"), evaluate(first, second, third, chat = chat("a dragon"), random = { 0.0 }).beforeChar)
    }

    @Test
    fun `an entry already activated in a group blocks the rest of the group`() {
        val source = entry(key = "dragon", content = "the castle guards a keep") { copy(group = "places") }
        val other = entry(key = "castle", content = "castle lore") { copy(group = "places") }
        val setting = WorldInfoSetting(recursive = true)

        assertEquals(listOf("the castle guards a keep"), evaluate(source, other, chat = chat("a dragon"), setting = setting).beforeChar)
    }

    @Test
    fun `group scoring keeps the entry that matches the most keys`() {
        val vague = entry(key = "dragon", content = "vague") { copy(group = "beasts") }
        val specific = entry(content = "specific") { copy(key = listOf("dragon", "fire"), group = "beasts") }
        val chat = chat("a fire dragon")
        val scoring = WorldInfoSetting(useGroupScoring = true)

        // 评分关闭时按权重抽取
        assertEquals(listOf("vague"), evaluate(vague, specific, chat = chat).beforeChar)
        assertEquals(listOf("specific"), evaluate(vague, specific, chat = chat, setting = scoring).beforeChar)
        assertEquals(listOf("specific"), evaluate(vague.copy(useGroupScoring = true), specific, chat = chat).beforeChar)

        // 条目自己关闭了分组评分时不会被淘汰
        assertEquals(listOf("vague"), evaluate(vague.copy(useGroupScoring = false), specific, chat = chat, setting = scoring).beforeChar)
        assertEquals(listOf("specific"), evaluate(vague.copy(useGroupScoring = false), specific, chat = chat, setting = scoring, random = { 0.9 }).beforeChar)
    }

    // endregion

    // region Recursion
    @Test
    fun `activated entries can trigger other entries when recursion is on`() {
        val source = entry(key = "dragon", content = "the dragon guards a castle")
        val triggered = entry(key = "castle", content = "castle lore")
        val setting = WorldInfoSetting(recursive = true)

        assertEquals(listOf("the dragon guards a castle"), evaluate(source, triggered, chat = chat("a dragon")).beforeChar)
        assertEquals(listOf("castle lore", "the dragon guards a castle"), evaluate(source, triggered, chat = chat("a dragon"), setting = setting).beforeChar)
    }

    @Test
    fun `entries can opt out of recursion`() {
        val source = entry(key = "dragon", content = "the dragon guards a castle")
        val triggered = entry(key = "castle", content = "castle lore")
        val chat = chat("a dragon")
        val setting = WorldInfoSetting(recursive = true)

        assertEquals(2, evaluate(source, triggered, chat = chat, setting = setting).beforeChar.size)
        assertEquals(1, evaluate(source, triggered.copy(excludeRecursion = true), chat = chat, setting = setting).beforeChar.size)
        assertEquals(1, evaluate(source.copy(preventRecursion = true), triggered, chat = chat, setting = setting).beforeChar.size)
    }

    @Test
    fun `max recursion steps limits the number of scans`() {
        val first = entry(key = "dragon", content = "castle")
        val second = entry(key = "castle", content = "keep")
        val third = entry(key = "keep", content = "tower")
        val chat = chat("a dragon")

        fun activated(maxRecursionSteps: Int) = evaluate(
            first, second, third,
            chat = chat,
            setting = WorldInfoSetting(recursive = true, maxRecursionSteps = maxRecursionSteps),
        ).beforeChar.size

        assertEquals(3, activated(0))
        assertEquals(1, activated(1))
        assertEquals(2, activated(2))
    }

    @Test
    fun `entries delayed until recursion are scanned in order of their level`() {
        val source = entry(key = "dragon", content = "castle")
        val levelOne = entry(key = "castle", content = "keep") { copy(delayUntilRecursion = 1) }
        val levelTwo = entry(key = "keep", content = "tower") { copy(delayUntilRecursion = 2) }
        val chat = chat("a dragon")
        val recursive = WorldInfoSetting(recursive = true)

        assertEquals(listOf("castle"), evaluate(source, levelOne, chat = chat).beforeChar)
        assertEquals(listOf("keep", "castle"), evaluate(source, levelOne, chat = chat, setting = recursive).beforeChar)
        assertEquals(listOf("keep", "castle"), evaluate(source, levelOne, levelTwo, chat = chat).beforeChar)
        assertEquals(listOf("tower", "keep", "castle"), evaluate(source, levelOne, levelTwo, chat = chat, setting = recursive).beforeChar)
    }
    // endregion

    // region Placement
    @Test
    fun `entries of the same position are ordered by ascending order value`() {
        val result = evaluate(
            entry(content = "third", order = 100),
            entry(content = "first", order = 10),
            entry(content = "second", order = 50),
        )

        assertEquals(listOf("first", "second", "third"), result.beforeChar)
        // 顺序号相同的条目，后激活的排在前面
        assertEquals(listOf("same-b", "same-a"), evaluate(entry(content = "same-a"), entry(content = "same-b")).beforeChar)
    }

    @Test
    fun `entries are placed by their position`() {
        val result = evaluate(
            entry(content = "top note", position = WorldInfoPosition.BEFORE_AUTHOR_NOTE),
            entry(content = "depth user", position = WorldInfoPosition.AT_DEPTH) { copy(depth = 1, role = MessageRole.USER) },
            entry(content = "example", position = WorldInfoPosition.BEFORE_EXAMPLES),
            entry(content = "after char", position = WorldInfoPosition.AFTER_CHAR),
            entry(content = "bottom note", position = WorldInfoPosition.AFTER_AUTHOR_NOTE),
            entry(content = "depth system", position = WorldInfoPosition.AT_DEPTH) { copy(depth = 4) },
            entry(content = "outlet", position = WorldInfoPosition.OUTLET) { copy(outletName = "lore") },
            entry(content = "unnamed outlet", position = WorldInfoPosition.OUTLET),
            entry(content = "", position = WorldInfoPosition.AFTER_CHAR),
        )

        assertTrue(result.beforeChar.isEmpty())
        assertEquals(listOf("after char"), result.afterChar)
        assertEquals(listOf("top note", "bottom note"), result.authorNote)
        assertEquals(listOf("example"), result.exampleBlocks)
        assertEquals(mapOf("lore" to "outlet"), result.outlets)
        assertEquals(
            listOf(
                WorldInfoDepthMessages(1, listOf(MessageRole.USER to "depth user")),
                WorldInfoDepthMessages(4, listOf(MessageRole.SYSTEM to "depth system\ntop note\n\nbottom note")),
            ),
            result.depthMessages,
        )
    }

    @Test
    fun `author note entries are only placed when the chat has a user message`() {
        val note = entry(content = "note", position = WorldInfoPosition.BEFORE_AUTHOR_NOTE)

        assertEquals(listOf("note"), evaluate(note).authorNote)
        assertTrue(evaluate(note, chat = listOf(WorldInfoChatMessage(MessageRole.ASSISTANT, "assistant", "trigger"))).isEmpty)
    }

    @Test
    fun `example messages are split into named messages`() {
        val block = "user: Hello there\nassistant: Hi, welcome!\n*waves*\n<START>\nuser: How are you?\nassistant: Doing great."

        assertEquals(
            listOf(
                WorldInfoExampleMessage("example_user", "Hello there"),
                WorldInfoExampleMessage("example_assistant", "Hi, welcome!\n*waves*"),
            ),
            parseExampleMessages(block.substringBefore("<START>").trim(), "user", "assistant"),
        )
        assertEquals(
            listOf(
                WorldInfoExampleMessage("example_user", "How are you?"),
                WorldInfoExampleMessage("example_assistant", "Doing great."),
            ),
            parseExampleMessages(block.substringAfter("<START>").trim(), "user", "assistant"),
        )
    }
    // endregion
}
