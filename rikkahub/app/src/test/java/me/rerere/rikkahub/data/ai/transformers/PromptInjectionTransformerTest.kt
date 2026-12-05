package me.rerere.rikkahub.data.ai.transformers

import me.rerere.ai.core.MessageRole
import me.rerere.ai.ui.UIMessage
import me.rerere.ai.ui.UIMessagePart
import me.rerere.rikkahub.data.ai.MacroContext
import me.rerere.rikkahub.data.datastore.WorldInfoSetting
import me.rerere.rikkahub.data.model.Assistant
import me.rerere.rikkahub.data.model.InjectionPosition
import me.rerere.rikkahub.data.model.Lorebook
import me.rerere.rikkahub.data.model.LorebookEntry
import me.rerere.rikkahub.data.model.PromptInjection
import me.rerere.rikkahub.data.model.WorldInfoPosition
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.uuid.Uuid

class PromptInjectionTransformerTest {

    // region Helper functions
    private fun createAssistant(
        modeInjectionIds: Set<Uuid> = emptySet(),
        lorebookIds: Set<Uuid> = emptySet(),
    ) = Assistant(
        modeInjectionIds = modeInjectionIds,
        lorebookIds = lorebookIds,
    )

    private fun createModeInjection(
        id: Uuid = Uuid.random(),
        name: String = "Test Injection",
        enabled: Boolean = true,
        priority: Int = 0,
        position: InjectionPosition = InjectionPosition.AFTER_SYSTEM_PROMPT,
        content: String = "Injected content",
        injectDepth: Int = 4,
        role: MessageRole = MessageRole.USER
    ) = PromptInjection.ModeInjection(
        id = id,
        name = name,
        enabled = enabled,
        priority = priority,
        position = position,
        content = content,
        injectDepth = injectDepth,
        role = role
    )

    private fun createEntry(
        key: String = "trigger",
        content: String = "World info content",
        position: Int = WorldInfoPosition.BEFORE_CHAR,
        order: Int = 100,
        configure: LorebookEntry.() -> LorebookEntry = { this },
    ) = LorebookEntry(
        key = listOf(key),
        content = content,
        position = position,
        order = order,
    ).configure()

    /** 只带模式注入，不关联世界书 */
    private fun transformModes(
        messages: List<UIMessage>,
        assistant: Assistant,
        modeInjections: List<PromptInjection.ModeInjection>,
    ) = transformMessages(
        messages = messages,
        assistant = assistant,
        modeInjections = modeInjections,
        lorebooks = emptyList(),
        worldInfoSetting = WorldInfoSetting(),
        userName = "user",
        charName = "assistant",
        chatLength = 0,
    )

    /** 传入的条目放进一本关联到助手的世界书 */
    private fun transformWorldInfo(
        messages: List<UIMessage>,
        vararg entries: LorebookEntry,
        setting: WorldInfoSetting = WorldInfoSetting(),
        macroContext: MacroContext = MacroContext(),
    ): List<UIMessage> {
        val lorebook = Lorebook(entries = entries.toList())
        return transformMessages(
            messages = messages,
            assistant = Assistant(lorebookIds = setOf(lorebook.id)),
            modeInjections = emptyList(),
            lorebooks = listOf(lorebook),
            worldInfoSetting = setting,
            userName = "user",
            charName = "assistant",
            chatLength = messages.size,
            macroContext = macroContext,
        )
    }

    private fun getMessageText(message: UIMessage): String {
        return message.parts
            .filterIsInstance<UIMessagePart.Text>()
            .joinToString("") { it.text }
    }

    private fun createAssistantWithUnexecutedTool(toolCallId: String, toolName: String): UIMessage {
        return UIMessage(
            role = MessageRole.ASSISTANT,
            parts = listOf(
                UIMessagePart.Tool(
                    toolCallId = toolCallId,
                    toolName = toolName,
                    input = "{}",
                    output = emptyList()
                )
            )
        )
    }

    private fun createAssistantWithExecutedTool(toolCallId: String, toolName: String): UIMessage {
        return UIMessage(
            role = MessageRole.ASSISTANT,
            parts = listOf(
                UIMessagePart.Tool(
                    toolCallId = toolCallId,
                    toolName = toolName,
                    input = "{}",
                    output = listOf(UIMessagePart.Text("result"))
                )
            )
        )
    }
    // endregion

    // region No injection tests
    @Test
    fun `no injections should return original messages`() {
        val messages = listOf(
            UIMessage.system("System prompt"),
            UIMessage.user("Hello"),
            UIMessage.assistant("Hi there!")
        )

        val result = transformModes(
            messages = messages,
            assistant = createAssistant(),
            modeInjections = emptyList(),
        )

        assertEquals(messages, result)
    }

    @Test
    fun `disabled mode injection should not be applied`() {
        val injectionId = Uuid.random()
        val injection = createModeInjection(
            id = injectionId,
            enabled = false,
            content = "Should not appear"
        )

        val messages = listOf(
            UIMessage.system("System prompt"),
            UIMessage.user("Hello")
        )

        val result = transformModes(
            messages = messages,
            assistant = createAssistant(modeInjectionIds = setOf(injectionId)),
            modeInjections = listOf(injection),
        )

        assertEquals(messages, result)
    }

    @Test
    fun `unlinked mode injection should not be applied`() {
        val injection = createModeInjection(content = "Should not appear")

        val messages = listOf(
            UIMessage.system("System prompt"),
            UIMessage.user("Hello")
        )

        val result = transformModes(
            messages = messages,
            assistant = createAssistant(), // No linked injections
            modeInjections = listOf(injection),
        )

        assertEquals(messages, result)
    }
    // endregion

    // region AFTER_SYSTEM_PROMPT tests
    @Test
    fun `mode injection with AFTER_SYSTEM_PROMPT should append to system message`() {
        val injectionId = Uuid.random()
        val injection = createModeInjection(
            id = injectionId,
            position = InjectionPosition.AFTER_SYSTEM_PROMPT,
            content = "Appended content"
        )

        val messages = listOf(
            UIMessage.system("Original system prompt"),
            UIMessage.user("Hello")
        )

        val result = transformModes(
            messages = messages,
            assistant = createAssistant(modeInjectionIds = setOf(injectionId)),
            modeInjections = listOf(injection),
        )

        assertEquals(2, result.size)
        assertTrue(result[0].isSynthetic)
        val systemText = getMessageText(result[0])
        assertTrue(systemText.startsWith("Original system prompt"))
        assertTrue(systemText.endsWith("Appended content"))
    }
    // endregion

    // region BEFORE_SYSTEM_PROMPT tests
    @Test
    fun `mode injection with BEFORE_SYSTEM_PROMPT should prepend to system message`() {
        val injectionId = Uuid.random()
        val injection = createModeInjection(
            id = injectionId,
            position = InjectionPosition.BEFORE_SYSTEM_PROMPT,
            content = "Prepended content"
        )

        val messages = listOf(
            UIMessage.system("Original system prompt"),
            UIMessage.user("Hello")
        )

        val result = transformModes(
            messages = messages,
            assistant = createAssistant(modeInjectionIds = setOf(injectionId)),
            modeInjections = listOf(injection),
        )

        assertEquals(2, result.size)
        val systemText = getMessageText(result[0])
        assertTrue(systemText.startsWith("Prepended content"))
        assertTrue(systemText.contains("Original system prompt"))
    }

    @Test
    fun `injection without existing system message should create new system message`() {
        val injectionId = Uuid.random()
        val injection = createModeInjection(
            id = injectionId,
            position = InjectionPosition.AFTER_SYSTEM_PROMPT,
            content = "New system content"
        )

        val messages = listOf(
            UIMessage.user("Hello"),
            UIMessage.assistant("Hi!")
        )

        val result = transformModes(
            messages = messages,
            assistant = createAssistant(modeInjectionIds = setOf(injectionId)),
            modeInjections = listOf(injection),
        )

        assertEquals(3, result.size)
        assertEquals(MessageRole.SYSTEM, result[0].role)
        assertTrue(result[0].isSynthetic)
        assertEquals("New system content", getMessageText(result[0]))
    }
    // endregion

    // region TOP_OF_CHAT tests
    @Test
    fun `mode injection with TOP_OF_CHAT should insert before first user message`() {
        val injectionId = Uuid.random()
        val injection = createModeInjection(
            id = injectionId,
            position = InjectionPosition.TOP_OF_CHAT,
            content = "Top of chat content"
        )

        val messages = listOf(
            UIMessage.system("System prompt"),
            UIMessage.user("Hello"),
            UIMessage.assistant("Hi!")
        )

        val result = transformModes(
            messages = messages,
            assistant = createAssistant(modeInjectionIds = setOf(injectionId)),
            modeInjections = listOf(injection),
        )

        assertEquals(4, result.size)
        assertEquals(MessageRole.SYSTEM, result[0].role)
        assertEquals("System prompt", getMessageText(result[0]))
        assertEquals(MessageRole.USER, result[1].role)
        assertTrue(result[1].isSynthetic)
        assertEquals("Top of chat content", getMessageText(result[1]))
        assertEquals(MessageRole.USER, result[2].role)
    }
    // endregion

    // region BOTTOM_OF_CHAT tests
    @Test
    fun `mode injection with BOTTOM_OF_CHAT should insert before last message`() {
        val injectionId = Uuid.random()
        val injection = createModeInjection(
            id = injectionId,
            position = InjectionPosition.BOTTOM_OF_CHAT,
            content = "Bottom of chat content"
        )

        val messages = listOf(
            UIMessage.system("System prompt"),
            UIMessage.user("Hello"),
            UIMessage.assistant("Hi!"),
            UIMessage.user("How are you?")
        )

        val result = transformModes(
            messages = messages,
            assistant = createAssistant(modeInjectionIds = setOf(injectionId)),
            modeInjections = listOf(injection),
        )

        assertEquals(5, result.size)
        assertEquals(MessageRole.USER, result[3].role)
        assertEquals("Bottom of chat content", getMessageText(result[3]))
        assertEquals(MessageRole.USER, result[4].role)
        assertEquals("How are you?", getMessageText(result[4]))
    }
    // endregion

    // region AT_DEPTH tests
    @Test
    fun `mode injection with AT_DEPTH should insert at specified depth from end`() {
        val injectionId = Uuid.random()
        val injection = createModeInjection(
            id = injectionId,
            position = InjectionPosition.AT_DEPTH,
            injectDepth = 2,
            content = "At depth 2 content"
        )

        val messages = listOf(
            UIMessage.system("System prompt"),
            UIMessage.user("Message 1"),
            UIMessage.assistant("Response 1"),
            UIMessage.user("Message 2"),
            UIMessage.assistant("Response 2")
        )

        val result = transformModes(
            messages = messages,
            assistant = createAssistant(modeInjectionIds = setOf(injectionId)),
            modeInjections = listOf(injection),
        )

        // depth=2 means insert before the 2nd message from the end
        // Original: [System, User1, Asst1, User2, Asst2] (5 messages)
        // Insert at index 5-2=3, so: [System, User1, Asst1, Injected, User2, Asst2]
        assertEquals(6, result.size)
        assertEquals(MessageRole.USER, result[3].role)
        assertEquals("At depth 2 content", getMessageText(result[3]))
        assertEquals(MessageRole.USER, result[4].role)
        assertEquals("Message 2", getMessageText(result[4]))
    }

    @Test
    fun `AT_DEPTH with depth 1 should insert before last message`() {
        val injectionId = Uuid.random()
        val injection = createModeInjection(
            id = injectionId,
            position = InjectionPosition.AT_DEPTH,
            injectDepth = 1,
            content = "Before last"
        )

        val messages = listOf(
            UIMessage.system("System prompt"),
            UIMessage.user("Hello"),
            UIMessage.assistant("Hi!")
        )

        val result = transformModes(
            messages = messages,
            assistant = createAssistant(modeInjectionIds = setOf(injectionId)),
            modeInjections = listOf(injection),
        )

        assertEquals(4, result.size)
        assertEquals("Before last", getMessageText(result[2]))
        assertEquals("Hi!", getMessageText(result[3]))
    }

    @Test
    fun `AT_DEPTH with depth larger than message count should insert after system`() {
        val injectionId = Uuid.random()
        val injection = createModeInjection(
            id = injectionId,
            position = InjectionPosition.AT_DEPTH,
            injectDepth = 100,
            content = "Large depth content"
        )

        val messages = listOf(
            UIMessage.system("System prompt"),
            UIMessage.user("Hello")
        )

        val result = transformModes(
            messages = messages,
            assistant = createAssistant(modeInjectionIds = setOf(injectionId)),
            modeInjections = listOf(injection),
        )

        // 溢出时应插到 system 之后 (index 1) 而非之前, 避免破坏消息序
        assertEquals(3, result.size)
        assertEquals(MessageRole.SYSTEM, result[0].role)
        assertEquals("System prompt", getMessageText(result[0]))
        assertEquals("Large depth content", getMessageText(result[1]))
    }

    @Test
    fun `multiple AT_DEPTH injections with different depths should all apply`() {
        val id1 = Uuid.random()
        val id2 = Uuid.random()

        val injections = listOf(
            createModeInjection(
                id = id1,
                position = InjectionPosition.AT_DEPTH,
                injectDepth = 1,
                content = "Depth 1"
            ),
            createModeInjection(
                id = id2,
                position = InjectionPosition.AT_DEPTH,
                injectDepth = 3,
                content = "Depth 3"
            )
        )

        val messages = listOf(
            UIMessage.system("System prompt"),
            UIMessage.user("Message 1"),
            UIMessage.assistant("Response 1"),
            UIMessage.user("Message 2"),
            UIMessage.assistant("Response 2")
        )

        val result = transformModes(
            messages = messages,
            assistant = createAssistant(modeInjectionIds = setOf(id1, id2)),
            modeInjections = injections,
        )

        // Both should be inserted
        assertEquals(7, result.size)
        assertTrue(result.any { getMessageText(it).contains("Depth 1") })
        assertTrue(result.any { getMessageText(it).contains("Depth 3") })
    }

    @Test
    fun `multiple AT_DEPTH injections with same depth should be merged`() {
        val id1 = Uuid.random()
        val id2 = Uuid.random()

        val injections = listOf(
            createModeInjection(
                id = id1,
                position = InjectionPosition.AT_DEPTH,
                injectDepth = 2,
                priority = 10,
                content = "Higher priority"
            ),
            createModeInjection(
                id = id2,
                position = InjectionPosition.AT_DEPTH,
                injectDepth = 2,
                priority = 5,
                content = "Lower priority"
            )
        )

        val messages = listOf(
            UIMessage.system("System prompt"),
            UIMessage.user("Hello"),
            UIMessage.assistant("Hi!")
        )

        val result = transformModes(
            messages = messages,
            assistant = createAssistant(modeInjectionIds = setOf(id1, id2)),
            modeInjections = injections,
        )

        // Same depth injections should be merged into one message
        assertEquals(4, result.size)
        val injectedText = getMessageText(result[1])
        assertTrue(injectedText.contains("Higher priority"))
        assertTrue(injectedText.contains("Lower priority"))
        // Higher priority should come first
        assertTrue(injectedText.indexOf("Higher priority") < injectedText.indexOf("Lower priority"))
    }
    // endregion

    // region Priority tests
    @Test
    fun `injections should be ordered by priority descending`() {
        val id1 = Uuid.random()
        val id2 = Uuid.random()
        val id3 = Uuid.random()

        val injections = listOf(
            createModeInjection(id = id1, priority = 1, content = "Priority 1"),
            createModeInjection(id = id2, priority = 3, content = "Priority 3"),
            createModeInjection(id = id3, priority = 2, content = "Priority 2")
        )

        val messages = listOf(
            UIMessage.system("System"),
            UIMessage.user("Hello")
        )

        val result = transformModes(
            messages = messages,
            assistant = createAssistant(modeInjectionIds = setOf(id1, id2, id3)),
            modeInjections = injections,
        )

        val systemText = getMessageText(result[0])
        // Higher priority should come first when joining
        assertTrue(systemText.contains("Priority 3"))
        assertTrue(systemText.indexOf("Priority 3") < systemText.indexOf("Priority 2"))
        assertTrue(systemText.indexOf("Priority 2") < systemText.indexOf("Priority 1"))
    }
    // endregion


    // region World info placement
    @Test
    fun `world info content resolves SillyTavern macros with the model and conversation of the request`() {
        val result = transformWorldInfo(
            chatMessages,
            createEntry(content = "{{model}} | {{pick::happy::sad::calm::angry}} | {{lastUserMessage}}"),
            macroContext = MacroContext(modelId = "gpt-4o", chatId = "c2"),
        )

        assertEquals(
            listOf("system: gpt-4o | sad | trigger") + chatMessages.describe(),
            result.describe(),
        )
    }

    private val chatMessages = listOf(
        UIMessage.user("u1"),
        UIMessage.assistant("a1"),
        UIMessage.user("u2"),
        UIMessage.assistant("a2"),
        UIMessage.user("trigger"),
    )

    /** 把消息写成 "role[name]: text"，方便断言消息的顺序 */
    private fun List<UIMessage>.describe() = map { message ->
        buildString {
            append(message.role.name.lowercase())
            message.name?.let { append("[").append(it).append("]") }
            append(": ").append(getMessageText(message))
        }
    }

    @Test
    fun `world info around the character definition wraps the system prompt`() {
        val result = transformWorldInfo(
            listOf(UIMessage.system("System prompt")) + chatMessages,
            createEntry(content = "second", order = 20),
            createEntry(content = "first", order = 10),
            createEntry(content = "after", position = WorldInfoPosition.AFTER_CHAR),
        )

        assertEquals(
            listOf("system: first\nsecond", "system: System prompt", "system: after") + chatMessages.describe(),
            result.describe(),
        )
        assertTrue(result[0].isSynthetic)
        assertFalse(result[1].isSynthetic)
        assertTrue(result[2].isSynthetic)
    }

    @Test
    fun `entries at a depth are inserted into the chat`() {
        val result = transformWorldInfo(
            chatMessages,
            createEntry(content = "depth 0", position = WorldInfoPosition.AT_DEPTH) { copy(depth = 0) },
            createEntry(content = "depth 1 user", position = WorldInfoPosition.AT_DEPTH) { copy(depth = 1, role = MessageRole.USER) },
            createEntry(content = "depth 4 assistant", position = WorldInfoPosition.AT_DEPTH) { copy(depth = 4, role = MessageRole.ASSISTANT) },
            createEntry(content = "beyond the chat", position = WorldInfoPosition.AT_DEPTH) { copy(depth = 100) },
        )

        assertEquals(
            listOf(
                "system: beyond the chat",
                "user: u1",
                "assistant: depth 4 assistant",
                "assistant: a1",
                "user: u2",
                "assistant: a2",
                "user: depth 1 user",
                "user: trigger",
                "system: depth 0",
            ),
            result.describe(),
        )
    }

    @Test
    fun `entries at the same depth are ordered by role and then by order value`() {
        val result = transformWorldInfo(
            chatMessages,
            createEntry(content = "assistant", position = WorldInfoPosition.AT_DEPTH) { copy(depth = 1, role = MessageRole.ASSISTANT) },
            createEntry(content = "user", position = WorldInfoPosition.AT_DEPTH) { copy(depth = 1, role = MessageRole.USER) },
            createEntry(content = "system 20", position = WorldInfoPosition.AT_DEPTH) { copy(depth = 1, order = 20) },
            createEntry(content = "system 10", position = WorldInfoPosition.AT_DEPTH) { copy(depth = 1, order = 10) },
        )

        assertEquals(
            chatMessages.take(4).describe() + listOf("system: system 10\nsystem 20", "user: user", "assistant: assistant", "user: trigger"),
            result.describe(),
        )
    }

    @Test
    fun `author note entries join the system entry at depth 4`() {
        val top = createEntry(content = "top", position = WorldInfoPosition.BEFORE_AUTHOR_NOTE)
        val bottom = createEntry(content = "bottom", position = WorldInfoPosition.AFTER_AUTHOR_NOTE)

        assertEquals(
            listOf("user: u1", "system: top\n\nbottom") + chatMessages.drop(1).describe(),
            transformWorldInfo(chatMessages, top, bottom).describe(),
        )
        assertEquals(
            listOf("user: u1", "system: depth entry\ntop\n\nbottom") + chatMessages.drop(1).describe(),
            transformWorldInfo(chatMessages, top, bottom, createEntry(content = "depth entry", position = WorldInfoPosition.AT_DEPTH)).describe(),
        )
    }

    @Test
    fun `example entries become example messages in front of the chat`() {
        val result = transformWorldInfo(
            chatMessages,
            createEntry(
                content = "{{user}}: Hello there\n{{char}}: Hi, welcome!\n*waves*\n<START>\nuser: How are you?\nassistant: Doing great.",
                position = WorldInfoPosition.BEFORE_EXAMPLES,
            ),
        )

        assertEquals(
            listOf(
                "system: [Example Chat]",
                "system[example_user]: Hello there",
                "system[example_assistant]: Hi, welcome!\n*waves*",
                "system: [Example Chat]",
                "system[example_user]: How are you?",
                "system[example_assistant]: Doing great.",
            ) + chatMessages.describe(),
            result.describe(),
        )
    }

    @Test
    fun `example entries keep the order of the chat completion request`() {
        val result = transformWorldInfo(
            chatMessages,
            createEntry(content = "{{user}}: before high", position = WorldInfoPosition.BEFORE_EXAMPLES, order = 100),
            createEntry(content = "{{user}}: before low", position = WorldInfoPosition.BEFORE_EXAMPLES, order = 10),
            createEntry(content = "{{char}}: after high", position = WorldInfoPosition.AFTER_EXAMPLES, order = 100),
            createEntry(content = "{{char}}: after low", position = WorldInfoPosition.AFTER_EXAMPLES, order = 10),
        )

        // 对话示例之前的条目顺序号大的在前，之后的条目顺序号小的在前
        assertEquals(
            listOf(
                "system: [Example Chat]",
                "system[example_user]: before high",
                "system: [Example Chat]",
                "system[example_user]: before low",
                "system: [Example Chat]",
                "system[example_assistant]: after low",
                "system: [Example Chat]",
                "system[example_assistant]: after high",
            ) + chatMessages.describe(),
            result.describe(),
        )
    }

    @Test
    fun `outlet entries fill the outlet macros in the system prompt`() {
        val messages = listOf(UIMessage.system("Head\n{{outlet::lore}}\n{{OUTLET:: unused }}\nTail")) + chatMessages
        val first = createEntry(content = "first", position = WorldInfoPosition.OUTLET) { copy(outletName = "lore") }
        val second = createEntry(content = "second", position = WorldInfoPosition.OUTLET) { copy(outletName = "lore", order = 10) }

        assertEquals(
            // 没有内容的出口替换成空字符串
            listOf("system: Head\nfirst\nsecond\n\nTail") + chatMessages.describe(),
            transformWorldInfo(messages, first, second).describe(),
        )
        assertEquals(messages, transformWorldInfo(messages, first.copy(outletName = "")))
    }

    @Test
    fun `system prompts and temporary messages are not scanned`() {
        val messages = listOf(
            UIMessage.system("trigger in the system prompt"),
            UIMessage.user("trigger").copy(isSynthetic = true),
            UIMessage.user("hello"),
        )

        assertEquals(messages, transformWorldInfo(messages, createEntry()))
        // 关闭"包含名字"后，说话者的名字也不参与匹配
        assertEquals(messages, transformWorldInfo(messages, createEntry(key = "user"), setting = WorldInfoSetting(includeNames = false)))
        assertEquals(4, transformWorldInfo(messages, createEntry(key = "user")).size)
    }

    @Test
    fun `keywords are looked up in the latest messages only`() {
        val messages = listOf(UIMessage.system("System prompt"), UIMessage.user("trigger"), UIMessage.assistant("ok"), UIMessage.user("hello"))

        assertEquals(messages, transformWorldInfo(messages, createEntry()))
        assertEquals(
            listOf("system: World info content") + messages.describe(),
            transformWorldInfo(messages, createEntry(), setting = WorldInfoSetting(scanDepth = 3)).describe(),
        )
    }

    @Test
    fun `disabled and unlinked lorebooks are not applied`() {
        val entry = createEntry()
        val messages = listOf(UIMessage.system("System prompt"), UIMessage.user("trigger"))
        val lorebooks = listOf(Lorebook(entries = listOf(entry), enabled = false), Lorebook(entries = listOf(entry)))

        fun transform(lorebookIds: Set<Uuid>) = transformMessages(
            messages = messages,
            assistant = Assistant(lorebookIds = lorebookIds),
            modeInjections = emptyList(),
            lorebooks = lorebooks,
            worldInfoSetting = WorldInfoSetting(),
            userName = "user",
            charName = "assistant",
            chatLength = 2,
        )

        assertEquals(messages, transform(setOf(lorebooks[0].id)))
        assertEquals(messages, transform(emptySet()))
        assertEquals(3, transform(setOf(lorebooks[1].id)).size)
    }

    @Test
    fun `depth entries stay out of a user message and the assistant tool call after it`() {
        val messages = listOf(
            UIMessage.system("System prompt"),
            UIMessage.user("trigger"),
            createAssistantWithUnexecutedTool("call_1", "tool"),
            UIMessage.user("thanks"),
        )

        // 深度 2 落在带工具调用的 ASSISTANT 之前
        val result = transformWorldInfo(messages, createEntry(key = "thanks", position = WorldInfoPosition.AT_DEPTH) { copy(depth = 2) })

        assertEquals(
            listOf("system: System prompt", "system: World info content", "user: trigger", "assistant: ", "user: thanks"),
            result.describe(),
        )
    }

    @Test
    fun `mode injections and world info entries are applied together`() {
        val injection = createModeInjection(position = InjectionPosition.BEFORE_SYSTEM_PROMPT, content = "Mode content")
        val lorebook = Lorebook(entries = listOf(createEntry()))

        val result = transformMessages(
            messages = listOf(UIMessage.system("System prompt")) + chatMessages,
            assistant = Assistant(modeInjectionIds = setOf(injection.id), lorebookIds = setOf(lorebook.id)),
            modeInjections = listOf(injection),
            lorebooks = listOf(lorebook),
            worldInfoSetting = WorldInfoSetting(),
            userName = "user",
            charName = "assistant",
            chatLength = chatMessages.size,
        )

        assertEquals(listOf("system: World info content", "system: Mode content\nSystem prompt") + chatMessages.describe(), result.describe())
    }

    @Test
    fun `temporary messages stay in front of the message they were added to`() {
        val injection = createModeInjection(position = InjectionPosition.BOTTOM_OF_CHAT, content = "Mode content")
        val lorebook = Lorebook(entries = listOf(createEntry(position = WorldInfoPosition.AT_DEPTH) { copy(depth = 1) }))

        val result = transformMessages(
            messages = chatMessages,
            assistant = Assistant(modeInjectionIds = setOf(injection.id), lorebookIds = setOf(lorebook.id)),
            modeInjections = listOf(injection),
            lorebooks = listOf(lorebook),
            worldInfoSetting = WorldInfoSetting(),
            userName = "user",
            charName = "assistant",
            chatLength = chatMessages.size,
        )

        assertEquals(
            chatMessages.take(4).describe() + listOf("system: World info content", "user: Mode content", "user: trigger"),
            result.describe(),
        )
    }
    // endregion



    // region applyInjections tests
    @Test
    fun `applyInjections with empty map should return original messages`() {
        val messages = listOf(
            UIMessage.system("System"),
            UIMessage.user("Hello")
        )

        val result = applyInjections(messages, emptyMap())

        assertEquals(messages, result)
    }

    @Test
    fun `applyInjections should handle messages without system message`() {
        val injection = createModeInjection(
            position = InjectionPosition.BEFORE_SYSTEM_PROMPT,
            content = "Before content"
        )

        val messages = listOf(
            UIMessage.user("Hello"),
            UIMessage.assistant("Hi!")
        )

        val result = applyInjections(
            messages,
            mapOf(InjectionPosition.BEFORE_SYSTEM_PROMPT to listOf(injection))
        )

        assertEquals(3, result.size)
        assertEquals(MessageRole.SYSTEM, result[0].role)
        assertEquals("Before content", getMessageText(result[0]))
    }
    // endregion

    // region findSafeInsertIndex tests
    @Test
    fun `findSafeInsertIndex should not insert between USER and ASSISTANT with tools`() {
        val messages = listOf(
            UIMessage.system("System prompt"),
            UIMessage.user("Call a tool"),
            createAssistantWithUnexecutedTool("call_1", "tool")
        )

        // 尝试在索引 2（USER 和 ASSISTANT(tool) 之间）插入，应该移到 USER 之前
        val safeIndex = findSafeInsertIndex(messages, 2)
        assertEquals(1, safeIndex)
    }

    @Test
    fun `findSafeInsertIndex should allow insert before ASSISTANT without tools`() {
        val messages = listOf(
            UIMessage.system("System prompt"),
            UIMessage.user("Hello"),
            UIMessage.assistant("Hi!")
        )

        // ASSISTANT 没有 tool，直接插入不受限制
        val safeIndex = findSafeInsertIndex(messages, 2)
        assertEquals(2, safeIndex)
    }

    @Test
    fun `findSafeInsertIndex should return original index when no tools`() {
        val messages = listOf(
            UIMessage.system("System prompt"),
            UIMessage.user("Hello"),
            UIMessage.assistant("Hi!"),
            UIMessage.user("How are you?")
        )

        assertEquals(3, findSafeInsertIndex(messages, 3))
        assertEquals(2, findSafeInsertIndex(messages, 2))
        assertEquals(0, findSafeInsertIndex(messages, 0))
    }

    @Test
    fun `BOTTOM_OF_CHAT should not inject between USER and ASSISTANT with tools`() {
        val injectionId = Uuid.random()
        val injection = createModeInjection(
            id = injectionId,
            position = InjectionPosition.BOTTOM_OF_CHAT,
            content = "Bottom injection"
        )

        // 消息序列: SYSTEM -> USER -> ASSISTANT(tool)
        val messages = listOf(
            UIMessage.system("System prompt"),
            UIMessage.user("Call a tool"),
            createAssistantWithUnexecutedTool("call_1", "tool")
        )

        val result = transformModes(
            messages = messages,
            assistant = createAssistant(modeInjectionIds = setOf(injectionId)),
            modeInjections = listOf(injection),
        )

        assertEquals(4, result.size)

        // 注入应该在 USER 之前，而不是 USER 和 ASSISTANT(tool) 之间
        val injectedIndex = result.indexOfFirst { getMessageText(it).contains("Bottom injection") }
        val originalUserIndex = result.indexOfFirst { getMessageText(it).contains("Call a tool") }
        val assistantWithToolIndex = result.indexOfFirst { it.getTools().isNotEmpty() }

        assertTrue(injectedIndex < originalUserIndex)
        assertEquals(originalUserIndex + 1, assistantWithToolIndex)
    }

    @Test
    fun `AT_DEPTH should not inject between USER and ASSISTANT with tools`() {
        val injectionId = Uuid.random()
        val injection = createModeInjection(
            id = injectionId,
            position = InjectionPosition.AT_DEPTH,
            injectDepth = 1,
            content = "Depth injection"
        )

        // 消息序列: SYSTEM -> USER -> ASSISTANT(tool)
        val messages = listOf(
            UIMessage.system("System prompt"),
            UIMessage.user("Call a tool"),
            createAssistantWithUnexecutedTool("call_1", "tool")
        )

        val result = transformModes(
            messages = messages,
            assistant = createAssistant(modeInjectionIds = setOf(injectionId)),
            modeInjections = listOf(injection),
        )

        assertEquals(4, result.size)

        val injectedIndex = result.indexOfFirst { getMessageText(it).contains("Depth injection") }
        val originalUserIndex = result.indexOfFirst { getMessageText(it).contains("Call a tool") }
        val assistantWithToolIndex = result.indexOfFirst { it.getTools().isNotEmpty() }

        assertTrue(injectedIndex < originalUserIndex)
        assertEquals(originalUserIndex + 1, assistantWithToolIndex)
    }

    @Test
    fun `injection after ASSISTANT with tools should work normally`() {
        val injectionId = Uuid.random()
        val injection = createModeInjection(
            id = injectionId,
            position = InjectionPosition.BOTTOM_OF_CHAT,
            content = "Bottom injection"
        )

        // 消息序列: SYSTEM -> USER -> ASSISTANT(executed tool) -> ASSISTANT(final) -> USER
        val messages = listOf(
            UIMessage.system("System prompt"),
            UIMessage.user("Call a tool"),
            createAssistantWithExecutedTool("call_1", "tool"),
            UIMessage.assistant("Here's the result"),
            UIMessage.user("Thanks!")
        )

        val result = transformModes(
            messages = messages,
            assistant = createAssistant(modeInjectionIds = setOf(injectionId)),
            modeInjections = listOf(injection),
        )

        assertEquals(6, result.size)

        // 注入应该在最后一条用户消息之前
        val injectedIndex = result.indexOfFirst { getMessageText(it).contains("Bottom injection") }
        val lastUserIndex = result.indexOfLast { it.role == MessageRole.USER && getMessageText(it) == "Thanks!" }
        assertEquals(lastUserIndex - 1, injectedIndex)
    }
    // endregion
}
