package me.rerere.rikkahub.data.ai

import kotlinx.datetime.TimeZone
import kotlinx.datetime.toInstant
import me.rerere.ai.core.MessageRole
import java.time.ZoneId
import java.time.ZoneOffset
import kotlin.math.floor
import kotlin.time.Clock
import kotlin.time.Instant
import kotlin.time.toJavaInstant

/** 世界书扫描之外，评估酒馆宏还需要的信息 */
internal class MacroContext(
    val modelId: String = "",
    // 会话的标识，{{pick}} 用它让同一个会话里的选择保持不变
    val chatId: String = "",
    val now: () -> Instant = Clock.System::now,
)

/** 评估酒馆宏时可以取到的信息 */
internal class MacroEnv(
    val userName: String,
    val charName: String,
    val modelId: String,
    val chatId: String,
    // 按时间顺序排列的聊天消息
    val chat: List<WorldInfoChatMessage>,
    // 会话里的消息总数，不受上下文裁剪影响
    val chatLength: Int,
    val now: () -> Instant,
    val random: () -> Double,
)

/** 宏的参数个数或类型不对 */
internal class MacroException(message: String) : RuntimeException(message)

internal enum class MacroArgType {
    STRING {
        override fun matches(value: String) = true
    },
    INTEGER {
        override fun matches(value: String) = INTEGER_VALUE.matches(value.trimJs())
    };

    abstract fun matches(value: String): Boolean
}

/**
 * 一个宏的定义：接受 [minArgs] 到 [maxArgs] 个位置参数，[argTypes] 按位置检查类型；
 * [list] 为真时，位置参数之外的参数作为列表交给处理函数；
 * [delayArgResolution] 为真时参数里的宏不先求值，由处理函数决定对哪一部分求值。
 */
internal class MacroDefinition(
    val minArgs: Int,
    val maxArgs: Int = minArgs,
    val argTypes: List<MacroArgType> = List(maxArgs) { MacroArgType.STRING },
    val list: Boolean = false,
    val delayArgResolution: Boolean = false,
    val handler: (MacroCall) -> String,
)

internal class MacroCall(
    val env: MacroEnv,
    // 位置参数
    val unnamedArgs: List<String>,
    // 列表参数；宏不接受列表时为 null
    val list: List<String>?,
    val isScoped: Boolean,
    val preserveWhitespace: Boolean,
    // 宏在整段被求值的文本里的位置
    val globalOffset: Int,
    /** 整段被求值的文本的哈希 */
    val contentHash: Double,
    /** 用同样的环境求值一段文本 */
    val resolve: (String) -> String,
    /** 去掉首尾的空白，并按第一个非空行的缩进去掉各行开头的缩进 */
    val trimContent: (String) -> String,
)

private fun MutableMap<String, MacroDefinition>.register(
    name: String,
    vararg aliases: String,
    minArgs: Int = 0,
    maxArgs: Int = minArgs,
    argTypes: List<MacroArgType> = List(maxArgs) { MacroArgType.STRING },
    list: Boolean = false,
    delayArgResolution: Boolean = false,
    handler: (MacroCall) -> String,
) {
    val definition = MacroDefinition(minArgs, maxArgs, argTypes, list, delayArgResolution, handler)
    listOf(name, *aliases).forEach { this[it.lowercase()] = definition }
}

/**
 * SillyTavern 的 {{宏}}，写法和求值规则与酒馆的宏引擎一致：
 * - 参数之间用 :: 分隔；只有一个参数时也可以写成 {{宏: 参数}} 或 {{宏 参数}}
 * - 参数里的宏先求值；没有登记的宏、参数个数或类型不对的宏保留原样
 * - {{宏 参数}}内容{{/宏}} 把中间的内容作为最后一个参数，去掉首尾的空白，写成 {{#宏 参数}} 可以保留
 *
 * 变量（setvar、getvar 等）和角色卡字段的宏依赖 rikkahub 没有的数据，没有登记。
 * 酒馆里时间和日期的输出不随界面语言变化，这里同样固定为英文。
 */
internal object SillyTavernMacros {
    fun evaluate(content: String, env: MacroEnv): String =
        resolve(content, Context(env, getStringHash(content)), 0)

    private class Context(val env: MacroEnv, val contentHash: Double)

    // 文本里的一个 {{...}}
    private class MacroNode(
        // 变量的简写写法（{{.name}}、{{$name}}）不是这里登记的宏，name 为 null，整个保留原样
        val name: String?,
        // 各参数在文本里的范围；没有内容的参数是空范围
        val args: List<IntRange>,
        val isClosing: Boolean,
        val preserveWhitespace: Boolean,
        // 从 {{ 开始到 }} 之后
        val start: Int,
        val end: Int,
    )

    private val macros = buildMap<String, MacroDefinition> {
        register("user") { it.env.userName }
        register("char") { it.env.charName }
        // 酒馆的单人聊天里，群组相关的宏就是角色名和用户名
        register("group", "charIfNotGroup") { it.env.charName }
        register("groupNotMuted") { it.env.charName }
        register("notChar") { it.env.userName }
        register("model") { it.env.modelId }
        register("isMobile") { "true" }
        // 发送后输入框已经清空
        register("input") { "" }

        register("space", minArgs = 0, maxArgs = 1, argTypes = listOf(MacroArgType.INTEGER)) {
            " ".repeat(it.count())
        }
        register("newline", minArgs = 0, maxArgs = 1, argTypes = listOf(MacroArgType.INTEGER)) {
            "\n".repeat(it.count())
        }
        register("noop") { "" }
        // 单独的 {{trim}} 留给求值结束后的清理处理，连同前后的换行一起去掉
        register("trim", minArgs = 0, maxArgs = 1) { if (it.isScoped) it.unnamedArgs[0] else "{{trim}}" }
        register("if", minArgs = 2, maxArgs = 2, delayArgResolution = true, handler = ::evaluateIf)
        register("else") { ELSE_MARKER }
        register("reverse", minArgs = 1) { it.unnamedArgs[0].reversedByCodePoint() }
        register("//", "comment", minArgs = 1) { "" }
        register("banned", minArgs = 1) { "" }

        register("roll", minArgs = 1) { rollDice(it.unnamedArgs[0], it.env.random) }
        register("random", list = true) { call ->
            val items = call.macroList()
            if (items.isEmpty()) "" else items[floor(call.env.random() * items.size).toInt()]
        }
        register("pick", list = true) { call ->
            val items = call.macroList()
            if (items.isEmpty()) {
                ""
            } else {
                // 同一个会话、同一段文本、同一个位置的 pick 结果保持不变
                val seed = getStringHash(
                    "${number(getStringHash(call.env.chatId))}-${number(call.contentHash)}-${call.globalOffset}",
                )
                items[floor(SeedRandom(number(seed)).nextDouble() * items.size).toInt()]
            }
        }

        register("lastMessage") { it.env.chat.lastOrNull()?.text ?: "" }
        register("lastUserMessage") {
            it.env.chat.lastOrNull { message -> message.role == MessageRole.USER }?.text ?: ""
        }
        register("lastCharMessage") {
            it.env.chat.lastOrNull { message -> message.role != MessageRole.USER }?.text ?: ""
        }
        register("lastMessageId") { if (it.env.chatLength == 0) "" else "${it.env.chatLength - 1}" }
        register("allChatRange") { if (it.env.chatLength == 0) "" else "0-${it.env.chatLength - 1}" }
        register("firstIncludedMessageId") {
            if (it.env.chat.isEmpty()) "" else "${it.env.chatLength - it.env.chat.size}"
        }

        register("time", minArgs = 0, maxArgs = 1) { call ->
            // {{time::UTC+2}} 输出指定时区的时间
            val offset = call.unnamedArgs.firstOrNull()?.let { UTC_OFFSET.matchEntire(it) }
                ?.groupValues?.get(1)?.toLongOrNull()
            if (offset == null) {
                call.env.localTime().formatMoment("LT")
            } else {
                call.env.now().toJavaInstant().plusSeconds(offset * 3600).atZone(ZoneOffset.UTC).formatMoment("LT")
            }
        }
        register("date") { it.env.localTime().formatMoment("LL") }
        register("weekday") { it.env.localTime().formatMoment("dddd") }
        register("isotime") { it.env.localTime().formatMoment("HH:mm") }
        register("isodate") { it.env.localTime().formatMoment("YYYY-MM-DD") }
        register("datetimeformat", minArgs = 1) { it.env.localTime().formatMoment(it.unnamedArgs[0]) }
        register("idleDuration", "idle_duration") { it.idleDuration() }
        register("timeDiff", minArgs = 2) { call ->
            val zone = TimeZone.currentSystemDefault()
            val today = call.env.localTime().toLocalDate()
            val left = parseMoment(call.unnamedArgs[0], today)
            val right = parseMoment(call.unnamedArgs[1], today)
            if (left == null || right == null) {
                "Invalid date"
            } else {
                val duration = left.toInstant(zone) - right.toInstant(zone)
                humanizeDuration(duration.inWholeMilliseconds, withSuffix = true)
            }
        }
    }

    /** 省略时为 1；负数或超出 Int 范围时宏保留原样 */
    private fun MacroCall.count(): Int {
        if (unnamedArgs.isEmpty()) return 1
        val value = unnamedArgs[0].trimJs().toLongOrNull() ?: throw MacroException("count is out of range")
        if (value < 0 || value > Int.MAX_VALUE) throw MacroException("count is out of range")
        return value.toInt()
    }

    // 只有一个参数时按旧写法拆分：有 :: 就按 :: 拆，否则按逗号拆，并去掉每一项首尾的空白
    private fun MacroCall.macroList(): List<String> {
        val items = list ?: return emptyList()
        if (items.size != 1) return items
        val single = items[0]
        if (single.contains("::")) return single.split("::").map { it.trimJs() }
        return single
            .replace(ESCAPED_COMMA, COMMA_PLACEHOLDER)
            .split(',')
            .map { it.trimJs().replace(COMMA_PLACEHOLDER, ",") }
    }

    /** 距离上一条用户消息过了多久 */
    private fun MacroCall.idleDuration(): String {
        // 最后一条规定是刚发出的消息，要越过它往前找用户消息
        var takeNext = false
        val lastUserMessage = env.chat.lastOrNull { message ->
            val found = message.role == MessageRole.USER && takeNext
            takeNext = true
            found
        }
        val sentAt = lastUserMessage?.createdAt ?: return "just now"
        val elapsed = env.now() - sentAt.toInstant(TimeZone.currentSystemDefault())
        return humanizeDuration(elapsed.inWholeMilliseconds)
    }

    private fun MacroEnv.localTime() = now().toJavaInstant().atZone(ZoneId.systemDefault())

    private fun evaluateIf(call: MacroCall): String {
        val negated = call.unnamedArgs[0].startsWith("!")
        var condition = call.unnamedArgs[0].removePrefix("!").trimJs()
        condition = call.resolve(condition)
        // 条件是一个不需要参数的宏名时，取这个宏的值
        if (macros[condition.lowercase()]?.minArgs == 0) condition = call.resolve("{{$condition}}")
        val falsy = (condition.isEmpty() || condition.trimJs().lowercase() in FALSY_VALUES) != negated
        val (thenBranch, elseBranch) = splitOnElse(call.unnamedArgs[1])
        val chosen = if (!falsy) thenBranch else elseBranch ?: return ""
        val result = call.resolve(chosen)
        return if (call.preserveWhitespace) result else call.trimContent(result)
    }

    /** 在 {{if}} 的内容里找到属于这一层 {{if}} 的 {{else}}，分成两段 */
    private fun splitOnElse(content: String): Pair<String, String?> {
        var depth = 0
        scan(content).forEach { node ->
            when {
                node.name == "if" && !node.isClosing && node.args.size == 1 -> depth++
                node.name == "if" && node.isClosing -> depth--
                node.name == "else" && depth == 0 -> {
                    return content.substring(0, node.start) to content.substring(node.end)
                }
            }
        }
        return content to null
    }

    /** 求值一段文本：先改写旧写法，再求值宏，最后清理 */
    private fun resolve(content: String, context: Context, contextOffset: Int): String {
        if (content.isEmpty()) return ""
        var text = content.replace(LEGACY_TIME) { "{{time::${it.groupValues[1]}}}" }
        LEGACY_MARKERS.forEach { (marker, name) ->
            text = text.replace(marker, "{{$name}}", ignoreCase = true)
        }
        return evaluateDocument(text, context, contextOffset)
            .replace(ESCAPED_BRACES) { it.groupValues[1] }
            .replace(TRIM_MACROS, "")
            .replace(ELSE_MARKER, "")
    }

    private fun evaluateDocument(text: String, context: Context, contextOffset: Int): String {
        val nodes = scan(text)
        if (nodes.isEmpty()) return text

        // 作用域宏和同名的结束标记配对，中间的内容作为它最后一个参数
        val scopedContents = arrayOfNulls<IntRange>(nodes.size)
        val scopedEnds = IntArray(nodes.size)
        val keepRaw = BooleanArray(nodes.size)
        val matched = BooleanArray(nodes.size)
        val insideScope = BooleanArray(nodes.size)

        // 多出一个参数后参数个数仍然合法的宏，才能写成作用域的形式
        fun canAcceptScopedContent(index: Int): Boolean {
            val node = nodes[index]
            val definition = macros[node.name!!.lowercase()] ?: return true
            return !definition.list && node.args.size + 1 in definition.minArgs..definition.maxArgs
        }

        fun findClosing(opening: Int): Int {
            var depth = 1
            for (index in opening + 1 until nodes.size) {
                val node = nodes[index]
                if (node.name == null || !node.name.equals(nodes[opening].name, ignoreCase = true) || matched[index]) {
                    continue
                }
                if (node.isClosing) {
                    depth--
                    if (depth == 0) return index
                } else if (canAcceptScopedContent(index)) {
                    depth++
                }
            }
            return -1
        }

        nodes.indices.forEach { opening ->
            val node = nodes[opening]
            if (node.name == null || node.isClosing || matched[opening] || insideScope[opening]) return@forEach
            val closing = findClosing(opening)
            if (closing == -1) return@forEach
            matched[opening] = true
            matched[closing] = true
            if (canAcceptScopedContent(opening)) {
                scopedContents[opening] = node.end until nodes[closing].start
                scopedEnds[opening] = nodes[closing].end
                for (index in opening + 1 until closing) insideScope[index] = true
            } else {
                keepRaw[opening] = true
                keepRaw[closing] = true
            }
        }
        // 没有开始标记的结束标记保留原样
        nodes.indices.forEach { if (nodes[it].isClosing && !matched[it]) keepRaw[it] = true }

        val result = StringBuilder()
        var cursor = 0
        nodes.indices.forEach { index ->
            val node = nodes[index]
            // 配对成功的结束标记和作用域里面的内容，已经由开始的那个宏处理
            if (insideScope[index] || (matched[index] && node.isClosing)) return@forEach
            if (node.start > cursor) result.append(text, cursor, node.start)
            val scopedContent = scopedContents[index]
            if (keepRaw[index]) {
                result.append(text, node.start, node.end)
                cursor = node.end
            } else {
                result.append(evaluateNode(text, node, scopedContent, context, contextOffset))
                cursor = if (scopedContent == null) node.end else scopedEnds[index]
            }
        }
        if (cursor < text.length) result.append(text, cursor, text.length)
        return result.toString()
    }

    private fun evaluateNode(
        text: String,
        node: MacroNode,
        scopedContent: IntRange?,
        context: Context,
        contextOffset: Int,
    ): String {
        // 变量的简写写法保留原样
        node.name ?: return text.substring(node.start, node.end)
        val definition = macros[node.name.lowercase()]
        val globalOffset = contextOffset + node.start
        val evaluateAt: (String) -> String = { resolve(it, context, globalOffset) }

        val args = mutableListOf<String>()
        // 各个参数求值后的内容和它在原文里的位置
        val evaluated = mutableListOf<Pair<String, IntRange>>()
        val ranges = node.args.map { it to false } + listOfNotNull(scopedContent?.let { it to true })
        ranges.forEach { (range, scoped) ->
            val raw = if (range.isEmpty()) "" else text.substring(range.first, range.last + 1)
            val value = when {
                definition?.delayArgResolution == true -> raw
                range.isEmpty() -> ""
                scoped && !node.preserveWhitespace -> {
                    trimScopedContent(evaluateDocument(raw, context, contextOffset + range.first))
                }
                else -> evaluateDocument(raw, context, contextOffset + range.first)
            }
            args += value
            // 没有内容的参数不参与原文的还原
            if (!range.isEmpty()) evaluated += value to range
        }

        // 把各个参数换成求值结果，得到宏内部的原文
        val rawInner = buildString {
            var cursor = node.start + 2
            evaluated.forEach { (value, range) ->
                if (range.first > cursor) append(text, cursor, range.first)
                append(value)
                cursor = range.last + 1
            }
            if (cursor <= node.end - 2) append(text, cursor, node.end - 2)
        }
        val raw = "{{$rawInner}}"
        if (definition == null) return raw

        val count = args.size
        val validCount = if (definition.list) {
            count >= definition.minArgs
        } else {
            count in
                definition.minArgs..definition.maxArgs
        }
        val unnamedArgs = args.take(minOf(count, definition.maxArgs))
        val typesValid = unnamedArgs.indices.all { index ->
            definition.argTypes.getOrNull(index)?.matches(unnamedArgs[index]) != false
        }
        // 参数个数或类型不对的宏保留原样
        if (!validCount || !typesValid) return raw

        val call = MacroCall(
            env = context.env,
            unnamedArgs = unnamedArgs,
            list = if (definition.list) args.drop(unnamedArgs.size) else null,
            isScoped = scopedContent != null,
            preserveWhitespace = node.preserveWhitespace,
            globalOffset = globalOffset,
            contentHash = context.contentHash,
            resolve = evaluateAt,
            trimContent = ::trimScopedContent,
        )
        return try {
            definition.handler(call)
        } catch (e: MacroException) {
            raw
        }
    }

    /** 找出文本里不在其它宏内部的 {{...}} */
    private fun scan(text: String): List<MacroNode> {
        val nodes = mutableListOf<MacroNode>()
        var index = text.indexOf("{{")
        while (index >= 0) {
            val node = parseMacro(text, index)
            if (node != null) {
                nodes += node
                index = text.indexOf("{{", node.end)
            } else {
                // 连着三个以上的 { 时，后面一个 {{ 仍可能是一个宏的开始
                index = text.indexOf("{{", index + 1)
            }
        }
        return nodes
    }

    private fun parseMacro(text: String, start: Int): MacroNode? {
        var index = start + 2
        var isClosing = false
        var preserveWhitespace = false
        while (true) {
            while (index < text.length && text[index].isJsWhitespace()) index++
            // 紧挨着的两个斜杠是注释宏的名字
            val isFlag = index < text.length && text[index] in FLAGS && !text.startsWith("//", index)
            if (!isFlag) break
            when (text[index]) {
                '/' -> isClosing = true
                '#' -> preserveWhitespace = true
            }
            index++
        }
        if (index >= text.length) return null

        val name: String?
        val argsStart: Int
        if (text.startsWith("//", index)) {
            name = "//"
            argsStart = index + 2
        } else if (text[index] == '.' || text[index] == '$') {
            name = null
            argsStart = index
        } else {
            val identifier = IDENTIFIER.matchAt(text, index) ?: return null
            name = identifier.value
            index += identifier.value.length
            // 名字后面只能是空白、冒号、竖线或结束的括号
            val next = text.getOrNull(index)
            if (next != null && next != ':' && next != '|' && next != '}' && !next.isJsWhitespace()) return null
            argsStart = index
        }

        val end: Int
        val args: List<IntRange>
        if (text.startsWith("}}", argsStart)) {
            end = argsStart + 2
            args = emptyList()
        } else {
            end = findMacroEnd(text, argsStart) ?: return null
            args = parseArgs(text, argsStart, end - 2) ?: return null
        }
        // {{///}} 是注释宏的结束标记
        val closesComment = name == "//" && args.firstOrNull()?.let {
            !it.isEmpty() && text[it.first] == '/'
        } == true
        return MacroNode(name, args, isClosing || closesComment, preserveWhitespace, start, end)
    }

    /** 从 [from] 起找到宏结束的 }}，中间嵌套的 {{...}} 跳过；找不到时返回 null */
    private fun findMacroEnd(text: String, from: Int): Int? {
        var depth = 0
        var index = from
        while (index < text.length) {
            when {
                text.startsWith("{{", index) -> {
                    depth++
                    index += 2
                }
                text.startsWith("}}", index) -> {
                    if (depth == 0) return index + 2
                    depth--
                    index += 2
                }
                else -> index++
            }
        }
        return null
    }

    /** 解析宏的参数；写法不合法时返回 null */
    private fun parseArgs(text: String, from: Int, to: Int): List<IntRange>? {
        val start = skipJsWhitespace(text, from, to)
        if (start == to) return emptyList()
        if (!text.startsWith("::", start)) {
            // 单个参数，前面可以带一个冒号
            val arg = text.trimRange(if (text[start] == ':') start + 1 else start, to)
            return if (arg.isEmpty()) null else listOf(arg)
        }

        // 用 :: 分隔的参数列表
        val args = mutableListOf<IntRange>()
        var argStart = start + 2
        var index = argStart
        var depth = 0
        while (index < to) {
            when {
                depth == 0 && text.startsWith("::", index) -> {
                    args += text.trimRange(argStart, index)
                    index += 2
                    argStart = index
                }
                text.startsWith("{{", index) -> {
                    depth++
                    index += 2
                }
                depth > 0 && text.startsWith("}}", index) -> {
                    depth--
                    index += 2
                }
                else -> index++
            }
        }
        args += text.trimRange(argStart, to)
        return args
    }

    /** 作用域宏的内容：去掉首尾的空白，并按第一个非空行的缩进去掉各行开头的缩进 */
    private fun trimScopedContent(content: String): String {
        if (content.isEmpty()) return ""
        val lines = content.split('\n')
        val baseIndent = lines.firstOrNull { it.trimJs().isNotEmpty() }
            ?.takeWhile { it == ' ' || it == '\t' }?.length ?: return content.trimJs()
        if (baseIndent == 0) return content.trimJs()
        return lines.joinToString("\n") { line ->
            val indent = line.takeWhile { it == ' ' || it == '\t' }.length
            if (indent >= baseIndent) line.substring(baseIndent) else line.trimStartJs()
        }.trimJs()
    }
}

/** 按 droll 的写法掷骰子，公式无效时返回空字符串 */
private fun rollDice(formula: String, random: () -> Double): String {
    // 只写了数字时按 1d数字 处理
    val match = DICE.matchEntire(if (DIGITS.matches(formula)) "1d$formula" else formula) ?: return ""
    val count = match.groupValues[1].ifEmpty { "1" }.toIntOrNull() ?: return ""
    val sides = match.groupValues[2].toIntOrNull() ?: return ""
    val modifier = match.groupValues[3].toIntOrNull() ?: 0
    return ((1..count).sumOf { 1 + floor(random() * sides).toInt() } + modifier).toString()
}

// JavaScript 里 String(number) 对整数的写法
private fun number(value: Double) = value.toLong().toString()

private fun skipJsWhitespace(text: String, from: Int, to: Int): Int {
    var index = from
    while (index < to && text[index].isJsWhitespace()) index++
    return index
}

/** [from] 到 [to] 之间的内容，去掉首尾的空白 */
private fun String.trimRange(from: Int, to: Int): IntRange {
    val start = skipJsWhitespace(this, from, to)
    var end = to
    while (end > start && this[end - 1].isJsWhitespace()) end--
    return if (start < end) start until end else IntRange.EMPTY
}

private fun String.reversedByCodePoint(): String {
    val codes = codePoints().toArray()
    codes.reverse()
    return buildString { codes.forEach { appendCodePoint(it) } }
}

// JavaScript 正则里 \s 能匹配的空白字符
private fun Char.isJsWhitespace(): Boolean =
    this in '\t'..'\r' || this == ' ' || this == '\u00A0' || this == '\u1680' || this in '\u2000'..'\u200A' ||
        this == '\u2028' || this == '\u2029' || this == '\u202F' || this == '\u205F' || this == '\u3000' ||
        this == '\uFEFF'
private fun String.trimJs() = trim { it.isJsWhitespace() }

private fun String.trimStartJs() = trimStart { it.isJsWhitespace() }

private val ELSE_MARKER = "\u0000\u001FELSE\u001F\u0000"
private val FALSY_VALUES = listOf("off", "false", "0")
private val INTEGER_VALUE = Regex("""-?\d+""")
private val FLAGS = "!?~>#/"
private val IDENTIFIER = Regex("""[a-zA-Z][\w-]*""")
private val UTC_OFFSET = Regex("""UTC([+-]\d+)""")
private val DICE = Regex("""([1-9]\d*)?d([1-9]\d*)([+-]\d+)?""", RegexOption.IGNORE_CASE)
private val DIGITS = Regex("""\d+""")
private val LEGACY_TIME = Regex("""\{\{time_(UTC[+-]\d+)\}\}""", RegexOption.IGNORE_CASE)
private val LEGACY_MARKERS = listOf(
    "<USER>" to "user",
    "<BOT>" to "char",
    "<CHAR>" to "char",
    "<GROUP>" to "group",
    "<CHARIFNOTGROUP>" to "charIfNotGroup",
)
private val ESCAPED_BRACES = Regex("""\\([{}])""")
private val TRIM_MACROS = Regex("""(?:\r?\n)*\{\{trim\}\}(?:\r?\n)*""", RegexOption.IGNORE_CASE)
private val ESCAPED_COMMA = Regex("""\\,""")
private const val COMMA_PLACEHOLDER = "##�COMMA�##"
