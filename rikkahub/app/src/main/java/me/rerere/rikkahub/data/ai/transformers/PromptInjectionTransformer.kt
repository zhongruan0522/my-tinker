package me.rerere.rikkahub.data.ai.transformers

import me.rerere.ai.core.MessageRole
import me.rerere.ai.ui.UIMessage
import me.rerere.ai.ui.UIMessagePart
import me.rerere.rikkahub.data.ai.ActivatedWorldInfo
import me.rerere.rikkahub.data.ai.MacroContext
import me.rerere.rikkahub.data.ai.WorldInfoChatMessage
import me.rerere.rikkahub.data.ai.WorldInfoDepthMessages
import me.rerere.rikkahub.data.ai.evaluateWorldInfo
import me.rerere.rikkahub.data.ai.parseExampleMessages
import me.rerere.rikkahub.data.datastore.WorldInfoSetting
import me.rerere.rikkahub.data.model.Assistant
import me.rerere.rikkahub.data.model.InjectionPosition
import me.rerere.rikkahub.data.model.Lorebook
import me.rerere.rikkahub.data.model.PromptInjection

/**
 * 提示词注入转换器
 *
 * 先应用 Assistant 关联的 ModeInjection，再按 SillyTavern World Info 的规则扫描并放置关联的世界书。
 * 落位和 SillyTavern 的聊天补全请求一致：
 *
 * - ↑Char / ↓Char：系统提示词前后的独立 system 消息（系统提示词对应酒馆的角色定义）
 * - ↑AN / ↓AN：聊天内深度 4 的 system 消息，即酒馆作者注释的默认位置
 * - @D：聊天内指定深度、指定角色的消息
 * - ↑EM / ↓EM：聊天历史之前的对话示例，格式和酒馆相同
 * - outlet：不直接插入，替换提示词里的 {{outlet::名称}}
 */
object PromptInjectionTransformer : InputMessageTransformer {
    override suspend fun transform(
        ctx: TransformerContext,
        messages: List<UIMessage>,
    ): List<UIMessage> {
        return transformMessages(
            messages = messages,
            assistant = ctx.assistant,
            modeInjections = ctx.settings.modeInjections,
            lorebooks = ctx.settings.lorebooks,
            worldInfoSetting = ctx.settings.worldInfoSetting,
            userName = ctx.settings.displaySetting.userNickname.ifBlank { "user" },
            charName = ctx.assistant.name.ifBlank { "assistant" },
            chatLength = ctx.chatLength,
            macroContext = MacroContext(modelId = ctx.model.modelId, chatId = ctx.conversationId),
        )
    }
}

/**
 * 核心注入逻辑（可测试的纯函数）
 */
internal fun transformMessages(
    messages: List<UIMessage>,
    assistant: Assistant,
    modeInjections: List<PromptInjection.ModeInjection>,
    lorebooks: List<Lorebook>,
    worldInfoSetting: WorldInfoSetting,
    userName: String,
    charName: String,
    chatLength: Int,
    macroContext: MacroContext = MacroContext(),
): List<UIMessage> {
    // 1. 关联的 ModeInjection
    val modes = modeInjections.filter { it.enabled && assistant.modeInjectionIds.contains(it.id) }
    val withModes = if (modes.isEmpty()) {
        messages
    } else {
        applyInjections(messages, modes.sortedByDescending { it.priority }.groupBy { it.position })
    }

    // 2. 关联的世界书：只扫描真实的聊天消息
    val chat = withModes.filter { it.role != MessageRole.SYSTEM && !it.isSynthetic }
    val worldInfo = evaluateWorldInfo(
        entries = lorebooks
            .filter { it.enabled && assistant.lorebookIds.contains(it.id) }
            .flatMap { it.entries },
        chat = chat.map { message ->
            val speaker = if (message.role == MessageRole.USER) userName else charName
            WorldInfoChatMessage(message.role, speaker, message.toText(), message.createdAt)
        },
        setting = worldInfoSetting,
        userName = userName,
        charName = charName,
        characterContext = withModes.filter { it.role == MessageRole.SYSTEM }.joinToString("\n") { it.toText() },
        chatLength = chatLength,
        macroContext = macroContext,
    )
    if (worldInfo.isEmpty) return withModes

    // outlet 条目的内容替换各处提示词里的 {{outlet::名称}}
    val placed = placeWorldInfo(withModes, worldInfo, userName, charName)
    return if (worldInfo.outlets.isEmpty()) placed else placed.map { it.withOutlets(worldInfo.outlets) }
}

/**
 * 按酒馆聊天补全请求的结构放置世界书：角色定义前后 → 对话示例 → 聊天历史（含聊天内注入）
 */
private fun placeWorldInfo(
    messages: List<UIMessage>,
    worldInfo: ActivatedWorldInfo,
    userName: String,
    charName: String,
): List<UIMessage> {
    val systemCount = messages.indexOfFirst { it.role != MessageRole.SYSTEM }.takeIf { it >= 0 } ?: messages.size
    fun injected(role: MessageRole, content: String) =
        UIMessage(role = role, parts = listOf(UIMessagePart.Text(content)), isSynthetic = true)

    return buildList {
        if (worldInfo.beforeChar.isNotEmpty()) {
            add(injected(MessageRole.SYSTEM, worldInfo.beforeChar.joinToString("\n")))
        }
        // 系统提示词相当于酒馆的角色定义
        addAll(messages.take(systemCount))
        if (worldInfo.afterChar.isNotEmpty()) {
            add(injected(MessageRole.SYSTEM, worldInfo.afterChar.joinToString("\n")))
        }
        worldInfo.exampleBlocks.forEach { block ->
            add(injected(MessageRole.SYSTEM, EXAMPLE_CHAT_HEADER))
            parseExampleMessages(block, userName, charName).forEach { example ->
                add(injected(MessageRole.SYSTEM, example.content).copy(name = example.name))
            }
        }
        addAll(injectDepthMessages(messages.drop(systemCount), worldInfo.depthMessages, ::injected))
    }
}

/**
 * 把聊天内注入放进聊天历史。酒馆的做法是把聊天倒过来，从深度 0 开始依次插入：
 * 深度 0 在最后一条消息之后，深度 N 在倒数第 N 条消息之前，深度超过消息数时在聊天最前面。
 */
private fun injectDepthMessages(
    chat: List<UIMessage>,
    depthMessages: List<WorldInfoDepthMessages>,
    injected: (MessageRole, String) -> UIMessage,
): List<UIMessage> {
    val reversedChat = chat.filter { !it.isSynthetic }.reversed()
    val reversed = reversedChat.toMutableList()
    var inserted = 0
    depthMessages.forEach { group ->
        // 倒序的聊天里要反着放，整体转回时间顺序后才是 system、user、assistant
        val messages = group.messages.map { (role, content) -> injected(role, content) }.asReversed()
        reversed.addAll((group.depth + inserted).coerceAtMost(reversed.size), messages)
        inserted += messages.size
    }

    // 请求期间生成的临时消息（时间提醒、模式注入等）不参与深度计算，放回它们原来所在的消息前面
    val spliced = keepToolCallsTogether(reversed.reversed())
    val result = mutableListOf<UIMessage>()
    val pendingSynthetic = mutableListOf<UIMessage>()
    var index = 0
    chat.forEach { message ->
        if (message.isSynthetic) {
            pendingSynthetic.add(message)
        } else {
            while (index < spliced.size && spliced[index] !== message) result.add(spliced[index++])
            index++
            result.addAll(pendingSynthetic)
            pendingSynthetic.clear()
            result.add(message)
        }
    }
    result.addAll(pendingSynthetic)
    result.addAll(spliced.drop(index))
    return result
}

/**
 * 把 USER 消息和紧跟其后的带工具调用的 ASSISTANT 消息之间的注入移到 USER 消息之前。
 *
 * 酒馆里工具调用和结果是独立的消息，注入不会插进这一组；rikkahub 把它们放在同一条 ASSISTANT 消息里，
 * 而部分提供商（如 deepseek）要求 USER 后面紧跟这条 ASSISTANT 消息。
 */
internal fun keepToolCallsTogether(messages: List<UIMessage>): List<UIMessage> {
    val result = messages.toMutableList()
    var index = 1
    while (index < result.size) {
        val previous = result[index - 1]
        val nextReal = result.drop(index).firstOrNull { !it.isSynthetic }
        val betweenUserAndToolCall = result[index].isSynthetic && !previous.isSynthetic &&
            previous.role == MessageRole.USER && nextReal?.role == MessageRole.ASSISTANT &&
            nextReal.getTools().isNotEmpty()
        if (!betweenUserAndToolCall) {
            index++
            continue
        }

        val injections = result.drop(index).takeWhile { it.isSynthetic }
        result.removeAll(injections)
        result.addAll(index - 1, injections)
    }
    return result
}

private val OUTLET_MACRO = Regex("\\{\\{outlet::(.+?)\\}\\}", RegexOption.IGNORE_CASE)

/** 酒馆对话示例块的标题，每段示例前面都有一条这样的 system 消息 */
private const val EXAMPLE_CHAT_HEADER = "[Example Chat]"

private fun UIMessage.withOutlets(outlets: Map<String, String>): UIMessage = copy(
    parts = parts.map { part ->
        if (part is UIMessagePart.Text) {
            part.copy(text = OUTLET_MACRO.replace(part.text) { outlets[it.groupValues[1].trim()].orEmpty() })
        } else {
            part
        }
    }
)

/**
 * 应用注入到消息列表
 */
internal fun applyInjections(
    messages: List<UIMessage>,
    byPosition: Map<InjectionPosition, List<PromptInjection>>
): List<UIMessage> {
    val result = messages.toMutableList()

    // 找到系统消息的索引（通常是第一条）
    val systemIndex = result.indexOfFirst { it.role == MessageRole.SYSTEM }

    // 处理 BEFORE_SYSTEM_PROMPT 和 AFTER_SYSTEM_PROMPT
    if (systemIndex >= 0) {
        val beforeContent = byPosition[InjectionPosition.BEFORE_SYSTEM_PROMPT]
            ?.joinToString("\n") { it.content } ?: ""
        val afterContent = byPosition[InjectionPosition.AFTER_SYSTEM_PROMPT]
            ?.joinToString("\n") { it.content } ?: ""

        if (beforeContent.isNotEmpty() || afterContent.isNotEmpty()) {
            val systemMessage = result[systemIndex]
            val originalText = systemMessage.parts
                .filterIsInstance<UIMessagePart.Text>()
                .joinToString("") { it.text }

            val newText = buildString {
                if (beforeContent.isNotEmpty()) {
                    append(beforeContent)
                    appendLine()
                }
                append(originalText)
                if (afterContent.isNotEmpty()) {
                    appendLine()
                    append(afterContent)
                }
            }

            result[systemIndex] = systemMessage.copy(
                parts = listOf(UIMessagePart.Text(newText)),
                isSynthetic = true,
            )
        }
    } else {
        // 没有系统消息时，创建一个新的系统消息
        val beforeContent = byPosition[InjectionPosition.BEFORE_SYSTEM_PROMPT]
            ?.joinToString("\n") { it.content } ?: ""
        val afterContent = byPosition[InjectionPosition.AFTER_SYSTEM_PROMPT]
            ?.joinToString("\n") { it.content } ?: ""

        val combinedContent = buildString {
            if (beforeContent.isNotEmpty()) {
                append(beforeContent)
            }
            if (afterContent.isNotEmpty()) {
                if (isNotEmpty()) appendLine()
                append(afterContent)
            }
        }

        if (combinedContent.isNotEmpty()) {
            result.add(0, UIMessage.system(combinedContent).copy(isSynthetic = true))
        }
    }

    // 处理 TOP_OF_CHAT：在第一条用户消息之前插入
    val topInjections = byPosition[InjectionPosition.TOP_OF_CHAT]
    if (!topInjections.isNullOrEmpty()) {
        // 重新计算索引（因为可能插入了系统消息）
        var insertIndex = result.indexOfFirst { it.role == MessageRole.USER }
            .takeIf { it >= 0 } ?: result.size
        insertIndex = findSafeInsertIndex(result, insertIndex)
        createMergedInjectionMessages(topInjections).forEach { message ->
            result.add(insertIndex, message)
            insertIndex++
        }
    }

    // 处理 BOTTOM_OF_CHAT：在最后一条消息之前插入
    val bottomInjections = byPosition[InjectionPosition.BOTTOM_OF_CHAT]
    if (!bottomInjections.isNullOrEmpty()) {
        var insertIndex = (result.size - 1).coerceAtLeast(0)
        insertIndex = findSafeInsertIndex(result, insertIndex)
        createMergedInjectionMessages(bottomInjections).forEach { message ->
            result.add(insertIndex, message)
            insertIndex++
        }
    }

    // 处理 AT_DEPTH：在指定深度位置插入（从最新消息往前数）
    // 按 injectDepth 分组，相同深度的合并，按深度从大到小处理（避免索引变化问题）
    val atDepthInjections = byPosition[InjectionPosition.AT_DEPTH]
    if (!atDepthInjections.isNullOrEmpty()) {
        val byDepth = atDepthInjections.groupBy { it.injectDepth }
        byDepth.keys.sortedDescending().forEach { depth ->
            val injections = byDepth[depth] ?: return@forEach
            // 计算插入位置：result.size - depth，但要确保在有效范围内
            // depth=1 表示在最后一条消息之前，depth=2 表示在倒数第二条之前...
            // 溢出时 clamp 下界到 1 (system 消息之后) 而非 0, 避免注入消息插到 system 之前
            // 破坏消息序并可能触发带签名 thinking 块的前缀校验
            var insertIndex = (result.size - depth.coerceAtLeast(1)).coerceIn(1, maxOf(1, result.size))
            insertIndex = findSafeInsertIndex(result, insertIndex)
            createMergedInjectionMessages(injections).forEach { message ->
                result.add(insertIndex, message)
                insertIndex++
            }
        }
    }

    return result
}

/**
 * 将同一 role 的注入合并成消息列表
 * 按 role 分组后合并内容，返回合并后的消息列表
 */
private fun createMergedInjectionMessages(injections: List<PromptInjection>): List<UIMessage> {
    return injections
        .groupBy { it.role }
        .map { (role, grouped) ->
            val mergedContent = grouped.joinToString("\n") { it.content }
            when (role) {
                MessageRole.ASSISTANT -> UIMessage.assistant(mergedContent)
                else -> UIMessage.user(mergedContent)
            }.copy(
                isSynthetic = true,
            )
        }
}

/**
 * 查找安全的插入位置，避免注入到 USER → ASSISTANT(含Tool) 之间
 *
 * 某些提供商（如 deepseek）要求 USER 之后紧跟带工具的 ASSISTANT，
 * 在两者之间插入消息会导致报错或破坏推理连续性。
 */
internal fun findSafeInsertIndex(messages: List<UIMessage>, targetIndex: Int): Int {
    var index = targetIndex.coerceIn(0, messages.size)

    // 向前查找，直到找到一个安全的位置
    while (index > 0) {
        val prevMessage = messages.getOrNull(index - 1)
        val currentMessage = messages.getOrNull(index)

        // 不能插入到 USER → ASSISTANT(含Tool) 之间
        val isPrevUser = prevMessage?.role == MessageRole.USER
        val isCurrentAssistantWithTools = currentMessage?.role == MessageRole.ASSISTANT &&
            currentMessage.getTools().isNotEmpty()

        if (isPrevUser && isCurrentAssistantWithTools) {
            index--
        } else {
            break
        }
    }

    return index
}
