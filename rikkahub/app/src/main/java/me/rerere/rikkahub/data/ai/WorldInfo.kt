package me.rerere.rikkahub.data.ai

import kotlinx.datetime.LocalDateTime
import me.rerere.ai.core.MessageRole
import me.rerere.rikkahub.data.datastore.WorldInfoSetting
import me.rerere.rikkahub.data.model.LorebookEntry
import me.rerere.rikkahub.data.model.WorldInfoLogic
import me.rerere.rikkahub.data.model.WorldInfoPosition
import java.util.TreeSet
import kotlin.random.Random
import kotlin.uuid.Uuid

/** 参与世界书扫描的一条聊天消息；[name] 是说话者的名字，和消息文本一起参与匹配，[createdAt] 是发送时间 */
internal data class WorldInfoChatMessage(
    val role: MessageRole,
    val name: String,
    val text: String,
    val createdAt: LocalDateTime? = null,
)

/** 插入到聊天内指定深度的一组消息，角色固定按 system、user、assistant 排列 */
internal data class WorldInfoDepthMessages(val depth: Int, val messages: List<Pair<MessageRole, String>>)

/** 对话示例里的一条消息；[name] 是酒馆给示例消息标的 example_user / example_assistant */
internal data class WorldInfoExampleMessage(val name: String?, val content: String)

/**
 * 一轮世界书扫描激活的内容，按酒馆的落位分组。
 *
 * rikkahub 没有作者注释，作者注释上下的条目按酒馆作者注释的默认位置（聊天内深度 4、system 角色）落位。
 */
internal data class ActivatedWorldInfo(
    val beforeChar: List<String> = emptyList(),
    val afterChar: List<String> = emptyList(),
    val authorNote: List<String> = emptyList(),
    // 每个元素是一段以 <START> 分隔出来的对话示例
    val exampleBlocks: List<String> = emptyList(),
    val depthMessages: List<WorldInfoDepthMessages> = emptyList(),
    val outlets: Map<String, String> = emptyMap(),
) {
    val isEmpty: Boolean
        get() = beforeChar.isEmpty() && afterChar.isEmpty() && authorNote.isEmpty() &&
            exampleBlocks.isEmpty() && depthMessages.isEmpty() && outlets.isEmpty()
}

/** 酒馆作者注释的默认落位 */
private const val AUTHOR_NOTE_DEPTH = 4
private const val MAX_SCAN_DEPTH = 1000

// 每段扫描文本前都加一个分隔符，正则的 ^ 和整词匹配才不会把拼接处当成正文的开头
private const val MATCHER = "\u0001"
private val KNOWN_DECORATORS = listOf("@@activate", "@@dont_activate")

private enum class ScanState { RECURSION }

/** 扫描中的条目：[content] 是去掉装饰器后的内容，激活后替换成宏替换后的内容 */
private class ScanEntry(val entry: LorebookEntry, val decorators: List<String>, var content: String) {
    val id: Uuid get() = entry.id
}

/**
 * 按酒馆 World Info 的规则扫描聊天并确定每条激活条目的落位。
 *
 * [chat] 按时间顺序排列，只包含真实的聊天消息；[chatLength] 是会话里的消息总数，用于条目的 delay。
 * [characterContext] 代替酒馆的角色描述、性格、场景和角色深度提示，供条目的"匹配角色字段"开关使用。
 * 关键词和内容里的酒馆宏在匹配和激活时求值，需要的信息由 [macroContext] 提供。
 */
internal fun evaluateWorldInfo(
    entries: List<LorebookEntry>,
    chat: List<WorldInfoChatMessage>,
    setting: WorldInfoSetting,
    userName: String,
    charName: String,
    characterContext: String,
    chatLength: Int,
    random: () -> Double = Random.Default::nextDouble,
    macroContext: MacroContext = MacroContext(),
): ActivatedWorldInfo {
    val sortedEntries = entries
        .map {
            val (decorators, content) = parseDecorators(it.content)
            ScanEntry(it, decorators, content)
        }
        .sortedByDescending { it.entry.order }
    val scanBuffer = WorldInfoScanBuffer(
        depthBuffer = chat.asReversed()
            .map { if (setting.includeNames) "${it.name}: ${it.text}" else it.text }
            .map { it.trim() }
            .take(MAX_SCAN_DEPTH),
        setting = setting,
    )
    val macroEnv = MacroEnv(
        userName = userName,
        charName = charName,
        modelId = macroContext.modelId,
        chatId = macroContext.chatId,
        chat = chat,
        chatLength = chatLength,
        now = macroContext.now,
        random = random,
    )
    val recurseBuffer = mutableListOf<String>()

    val activated = linkedMapOf<Uuid, ScanEntry>()
    val failedProbability = mutableSetOf<Uuid>()
    // 第一层先留给普通的递归扫描
    val pendingRecursionDelayLevels = TreeSet<Int>().apply {
        sortedEntries.filter { it.entry.delayUntilRecursion != 0 }.forEach { add(it.entry.delayUntilRecursion) }
    }
    var currentRecursionDelayLevel = pendingRecursionDelayLevels.pollFirst() ?: 0

    var scanState: ScanState? = ScanState.RECURSION
    var loops = 0
    while (scanState != null) {
        if (setting.maxRecursionSteps != 0 && setting.maxRecursionSteps <= loops) break
        loops++

        var nextState: ScanState? = null
        val activatedNow = linkedSetOf<ScanEntry>()
        fun textToScan(entry: LorebookEntry) = scanBuffer.get(entry, recurseBuffer, characterContext)

        for (scanEntry in sortedEntries) {
            val entry = scanEntry.entry
            if (entry.id in failedProbability || activated.containsKey(entry.id)) continue
            if (entry.disable) continue
            if (entry.triggers.isNotEmpty() && "normal" !in entry.triggers) continue
            if (entry.delay != null && chatLength < entry.delay) continue
            if (scanState != ScanState.RECURSION && entry.delayUntilRecursion != 0) continue
            if (scanState == ScanState.RECURSION && entry.delayUntilRecursion > currentRecursionDelayLevel) continue
            if (scanState == ScanState.RECURSION && setting.recursive && entry.excludeRecursion) continue

            when {
                "@@activate" in scanEntry.decorators -> {
                    activatedNow.add(scanEntry)
                    continue
                }

                "@@dont_activate" in scanEntry.decorators -> continue
                entry.constant -> {
                    activatedNow.add(scanEntry)
                    continue
                }

                entry.key.isEmpty() -> continue
            }

            val text = textToScan(entry)
            val primaryKeyMatch = entry.key.any { key ->
                val substituted = SillyTavernMacros.evaluate(key, macroEnv).trim()
                substituted.isNotEmpty() && matchKeys(text, substituted, entry, setting)
            }
            if (!primaryKeyMatch) continue

            if (matchesSecondaryKeys(entry, text, macroEnv, setting)) {
                activatedNow.add(scanEntry)
            }
        }

        val newEntries = activatedNow.toMutableList()
        filterByInclusionGroups(newEntries, activated.values, setting, userName, charName, random) { textToScan(it) }

        for (scanEntry in newEntries) {
            val entry = scanEntry.entry
            if (entry.useProbability && entry.probability != 100 && random() * 100 > entry.probability) {
                failedProbability.add(entry.id)
                continue
            }
            scanEntry.content = SillyTavernMacros.evaluate(scanEntry.content, macroEnv)
            activated[entry.id] = scanEntry
        }

        val newEntriesForRecursion = newEntries.filter { it.id !in failedProbability && !it.entry.preventRecursion }
        if (setting.recursive && newEntriesForRecursion.isNotEmpty()) {
            nextState = ScanState.RECURSION
        }
        // 普通扫描结束但还有未处理的延迟层级时，再扫一轮这些延迟条目
        if (nextState == null && pendingRecursionDelayLevels.isNotEmpty()) {
            nextState = ScanState.RECURSION
            currentRecursionDelayLevel = pendingRecursionDelayLevels.pollFirst()
        }

        scanState = nextState
        if (scanState != null) {
            val text = newEntriesForRecursion.joinToString("\n") { it.content }
            if (text.isNotEmpty()) recurseBuffer.add(text)
        }
    }

    return buildPrompt(activated, chat.any { it.role == MessageRole.USER })
}

/** 把激活的条目分到各自的落位。酒馆先按 order 降序处理，再逐条插到列表开头，所以同一落位里 order 小的在前 */
private fun buildPrompt(activated: Map<Uuid, ScanEntry>, addAuthorNote: Boolean): ActivatedWorldInfo {
    val beforeChar = mutableListOf<String>()
    val afterChar = mutableListOf<String>()
    val authorNoteTop = mutableListOf<String>()
    val authorNoteBottom = mutableListOf<String>()
    // before=true 表示放在对话示例之前
    val examples = mutableListOf<Pair<Boolean, String>>()
    val depthEntries = mutableListOf<Triple<Int, MessageRole, MutableList<String>>>()
    val outletEntries = linkedMapOf<String, MutableList<String>>()

    activated.values.sortedByDescending { it.entry.order }.forEach { scanEntry ->
        val content = scanEntry.content
        if (content.isEmpty()) return@forEach
        val entry = scanEntry.entry
        when (entry.position) {
            WorldInfoPosition.BEFORE_CHAR -> beforeChar.add(0, content)
            WorldInfoPosition.AFTER_CHAR -> afterChar.add(0, content)
            WorldInfoPosition.BEFORE_EXAMPLES -> examples.add(0, true to content)
            WorldInfoPosition.AFTER_EXAMPLES -> examples.add(0, false to content)
            WorldInfoPosition.BEFORE_AUTHOR_NOTE -> authorNoteTop.add(0, content)
            WorldInfoPosition.AFTER_AUTHOR_NOTE -> authorNoteBottom.add(0, content)
            WorldInfoPosition.AT_DEPTH -> {
                val group = depthEntries.find { it.first == entry.depth && it.second == entry.role }
                if (group != null) {
                    group.third.add(0, content)
                } else {
                    depthEntries.add(Triple(entry.depth, entry.role, mutableListOf(content)))
                }
            }

            WorldInfoPosition.OUTLET -> {
                if (entry.outletName.isNotEmpty()) {
                    outletEntries.getOrPut(entry.outletName) { mutableListOf() }.add(content)
                }
            }
        }
    }

    // 示例之前的部分逐个插到开头，顺序会反过来；示例之后的部分保持原顺序
    val exampleBlocks = mutableListOf<String>()
    examples.forEach { (before, content) ->
        val blocks = parseExampleBlocks(content)
        if (before) exampleBlocks.addAll(0, blocks) else exampleBlocks.addAll(blocks)
    }

    // 酒馆把作者注释上下的条目和作者注释文本拼成一条：之前的条目、注释文本、之后的条目各占一段
    val authorNote = if (addAuthorNote) authorNoteTop + authorNoteBottom else emptyList()
    val authorNoteText = if (authorNote.isEmpty()) {
        ""
    } else {
        authorNoteTop.joinToString("\n") + "\n\n" + authorNoteBottom.joinToString("\n")
    }

    val depthGroups = depthEntries.groupBy({ it.first }, { it.second to it.third }).toMutableMap()
    if (authorNoteText.isNotEmpty()) depthGroups.getOrPut(AUTHOR_NOTE_DEPTH) { emptyList() }
    val depthMessages = depthGroups
        .map { (depth, groups) ->
            fun text(role: MessageRole) = groups
                .filter { it.first == role }
                .joinToString("\n") { it.second.joinToString("\n") }
                .trim()

            // 酒馆把作者注释接在同一深度、同一角色的世界书条目后面
            val systemText = listOfNotNull(
                text(MessageRole.SYSTEM).takeIf { it.isNotEmpty() },
                authorNoteText.takeIf { it.isNotEmpty() && depth == AUTHOR_NOTE_DEPTH },
            ).joinToString("\n")
            val messages = listOf(
                MessageRole.SYSTEM to systemText,
                MessageRole.USER to text(MessageRole.USER),
                MessageRole.ASSISTANT to text(MessageRole.ASSISTANT),
            ).filter { it.second.isNotEmpty() }
            WorldInfoDepthMessages(depth, messages)
        }
        .sortedBy { it.depth }

    return ActivatedWorldInfo(
        beforeChar = beforeChar,
        afterChar = afterChar,
        authorNote = authorNote,
        exampleBlocks = exampleBlocks,
        depthMessages = depthMessages,
        outlets = outletEntries.mapValues { it.value.joinToString("\n") },
    )
}

/** 主关键词任意一个命中才继续判断次要关键词；次要关键词为空时直接激活 */
private fun matchesSecondaryKeys(
    entry: LorebookEntry,
    text: String,
    macroEnv: MacroEnv,
    setting: WorldInfoSetting,
): Boolean {
    if (!entry.selective || entry.keysecondary.isEmpty()) return true

    var anyMatch = false
    var allMatch = true
    for (key in entry.keysecondary) {
        val substituted = SillyTavernMacros.evaluate(key, macroEnv).trim()
        val matched = substituted.isNotEmpty() && matchKeys(text, substituted, entry, setting)
        if (matched) anyMatch = true
        if (!matched) allMatch = false

        when (entry.selectiveLogic) {
            WorldInfoLogic.AND_ANY -> if (matched) return true
            WorldInfoLogic.NOT_ALL -> if (!matched) return true
        }
    }
    return when (entry.selectiveLogic) {
        WorldInfoLogic.NOT_ANY -> !anyMatch
        WorldInfoLogic.AND_ALL -> allMatch
        else -> false
    }
}

/**
 * 同一分组（inclusion group）里只保留一条：按分组覆盖、权重随机依次决出胜者，
 * 开启分组评分时先淘汰匹配关键词数少的条目。
 */
private fun filterByInclusionGroups(
    newEntries: MutableList<ScanEntry>,
    activated: Collection<ScanEntry>,
    setting: WorldInfoSetting,
    userName: String,
    charName: String,
    random: () -> Double,
    textToScan: (LorebookEntry) -> String,
) {
    val grouped = linkedMapOf<String, MutableList<ScanEntry>>()
    newEntries.filter { it.entry.group.isNotEmpty() }.forEach { scanEntry ->
        scanEntry.entry.group.split(Regex(",\\s*")).filter { it.isNotEmpty() }.forEach { group ->
            grouped.getOrPut(group) { mutableListOf() }.add(scanEntry)
        }
    }
    if (grouped.isEmpty()) return

    fun removeAllBut(group: List<ScanEntry>, chosen: ScanEntry?) {
        group.forEach { if (it !== chosen) newEntries.remove(it) }
    }

    for ((_, group) in grouped) {
        if (!setting.useGroupScoring && group.none { it.entry.useGroupScoring == true }) continue
        val textByEntry = group.associateWith { textToScan(it.entry) }
        val maxScore = group.maxOf { score(it.entry, textByEntry.getValue(it), userName, charName, setting) }
        val losers = group.filter { scanEntry ->
            val scored = scanEntry.entry.useGroupScoring ?: setting.useGroupScoring
            scored && score(scanEntry.entry, textByEntry.getValue(scanEntry), userName, charName, setting) < maxScore
        }
        losers.forEach {
            newEntries.remove(it)
            group.remove(it)
        }
    }

    for ((key, group) in grouped) {
        // 这个分组已经有条目在之前的扫描里激活，其余的都不再激活
        if (activated.any { it.entry.group == key }) {
            removeAllBut(group, null)
            continue
        }
        if (group.size <= 1) continue

        val priority = group.filter { it.entry.groupOverride }.maxByOrNull { it.entry.order }
        if (priority != null) {
            removeAllBut(group, priority)
            continue
        }

        val totalWeight = group.sumOf { it.entry.groupWeight }
        val rollValue = random() * totalWeight
        var currentWeight = 0
        var winner: ScanEntry? = null
        for (scanEntry in group) {
            currentWeight += scanEntry.entry.groupWeight
            if (rollValue <= currentWeight) {
                winner = scanEntry
                break
            }
        }
        // 权重全是 0 时抽不出胜者，整组都保留
        if (winner == null) continue
        removeAllBut(group, winner)
    }
}

/** 条目在其扫描文本里命中的关键词数，只算正面匹配 */
private fun score(
    entry: LorebookEntry,
    text: String,
    userName: String,
    charName: String,
    setting: WorldInfoSetting,
): Int {
    val primaryScore = entry.key.count { matchKeys(text, it, entry, setting) }
    if (entry.key.isEmpty()) return 0

    val secondaryScore = entry.keysecondary.count { matchKeys(text, it, entry, setting) }
    return when (entry.selectiveLogic) {
        WorldInfoLogic.AND_ANY -> primaryScore + secondaryScore
        WorldInfoLogic.AND_ALL -> if (secondaryScore ==
            entry.keysecondary.size) {
            primaryScore + secondaryScore
        } else {
            primaryScore
        }
        else -> primaryScore
    }
}

/** 一条关键词是否命中。写成 /pattern/flags 的是正则，其余按普通文本匹配 */
private fun matchKeys(haystack: String, needle: String, entry: LorebookEntry, setting: WorldInfoSetting): Boolean {
    parseRegexFromString(needle)?.let { return it.containsMatchIn(haystack) }

    val caseSensitive = entry.caseSensitive ?: setting.caseSensitive
    val target = if (caseSensitive) haystack else haystack.lowercase()
    val pattern = if (caseSensitive) needle else needle.lowercase()
    val matchWholeWords = entry.matchWholeWords ?: setting.matchWholeWords
    if (!matchWholeWords) return target.contains(pattern)

    // 多个词的关键词没法按整词边界匹配，直接按子串匹配
    return if (pattern.split(Regex("\\s+")).size > 1) {
        target.contains(pattern)
    } else {
        Regex("(?:^|\\W)(" + Regex.escape(pattern) + ")(?:$|\\W)").containsMatchIn(target)
    }
}

/** 解析 /pattern/flags 形式的正则；不是这种写法或正则无效时返回 null */
private fun parseRegexFromString(input: String): Regex? {
    val match = Regex("\\A/([\\w\\W]+?)/([gimsuy]*)\\z").find(input) ?: return null
    val (pattern, flags) = match.destructured
    // pattern 里没有转义的 / 不是合法的正则字面量
    if (Regex("(^|[^\\\\])/").containsMatchIn(pattern)) return null

    val options = buildSet {
        if ('i' in flags) add(RegexOption.IGNORE_CASE)
        if ('m' in flags) add(RegexOption.MULTILINE)
        if ('s' in flags) add(RegexOption.DOT_MATCHES_ALL)
    }
    return try {
        Regex(pattern.replace("\\/", "/"), options)
    } catch (e: Exception) {
        null
    }
}

/**
 * 取出内容开头的装饰器（@@activate、@@dont_activate），返回装饰器和去掉装饰器之后的内容。
 */
private fun parseDecorators(content: String): Pair<List<String>, String> {
    if (!content.startsWith("@@")) return emptyList<String>() to content

    val lines = content.split('\n')
    val decorators = mutableListOf<String>()
    var fallbacked = false
    for (i in lines.indices) {
        val line = lines[i]
        // 第一个不以 @@ 开头的行开始才是正文
        if (!line.startsWith("@@")) return decorators to lines.drop(i).joinToString("\n")

        // @@@ 开头的行默认当作转义后的正文跳过，直到遇到不认识的 @@ 行为止
        if (line.startsWith("@@@") && !fallbacked) continue
        val decorator = if (line.startsWith("@@@")) line.substring(1) else line
        if (KNOWN_DECORATORS.any { decorator.startsWith(it) }) {
            decorators.add(decorator)
            fallbacked = false
        } else {
            fallbacked = true
        }
    }
    return decorators to content
}

/**
 * 按酒馆的规则把一段内容切成对话示例块：没有 <START> 时整段是一个块，否则取每对 <START> 之间的内容。
 */
private fun parseExampleBlocks(content: String): List<String> {
    if (content.isEmpty() || content == "<START>") return emptyList()
    val examples = if (!content.startsWith("<START>")) "<START>\n" + content.trim() else content
    return Regex("<START>", RegexOption.IGNORE_CASE).split(examples).drop(1).map { it.trim() }
}

/** 把一段对话示例拆成一条条消息：以"用户名:"开头的行开始一条用户示例，以"角色名:"开头的行开始一条角色示例，其余的行并入当前这条 */
internal fun parseExampleMessages(block: String, userName: String, charName: String): List<WorldInfoExampleMessage> {
    val lines = block.split('\n')
    val messages = mutableListOf<WorldInfoExampleMessage>()
    var currentLines = mutableListOf<String>()
    var inUser = false
    var inBot = false

    fun addMessage(name: String, exampleName: String) {
        val text = currentLines.joinToString("\n")
        // 去掉开头的"名字:"前缀；名字里可能出现在正文中间，只去掉第一次出现的
        val prefixIndex = text.indexOf("$name:")
        val content = (if (prefixIndex >=
            0) {
            text.removeRange(prefixIndex, prefixIndex + name.length + 1)
        } else {
            text
        }).trim()
        messages.add(WorldInfoExampleMessage(exampleName, content))
        currentLines = mutableListOf()
    }

    for (line in lines) {
        when {
            line.startsWith("$userName:") -> {
                inUser = true
                if (inBot) addMessage(charName, "example_assistant")
                inBot = false
            }

            line.startsWith("$charName:") -> {
                inBot = true
                if (inUser) addMessage(userName, "example_user")
                inUser = false
            }
        }
        currentLines.add(line)
    }
    if (inUser) {
        addMessage(userName, "example_user")
    } else if (inBot) {
        addMessage(charName, "example_assistant")
    }
    return messages
}

private class WorldInfoScanBuffer(
    private val depthBuffer: List<String>,
    private val setting: WorldInfoSetting,
) {
    /** 最近 scanDepth 条消息，加上递归扫描时前面各轮激活的内容 */
    fun get(entry: LorebookEntry, recurseBuffer: List<String>, characterContext: String): String {
        val depth = entry.scanDepth ?: setting.scanDepth
        if (depth <= 0) return ""

        val sections = depthBuffer.take(depth.coerceAtMost(MAX_SCAN_DEPTH)).toMutableList()
        val matchesCharacter = entry.matchCharacterDescription || entry.matchCharacterPersonality ||
            entry.matchCharacterDepthPrompt || entry.matchScenario
        if (matchesCharacter && characterContext.isNotEmpty()) sections.add(characterContext)
        sections.addAll(recurseBuffer)
        return sections.joinToString("\n$MATCHER", prefix = MATCHER)
    }
}
