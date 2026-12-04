package me.rerere.rikkahub.data.export

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.intOrNull
import me.rerere.ai.core.MessageRole
import me.rerere.rikkahub.data.model.DEFAULT_WORLD_INFO_DEPTH
import me.rerere.rikkahub.data.model.Lorebook
import me.rerere.rikkahub.data.model.LorebookEntry
import me.rerere.rikkahub.data.model.WorldInfoCharacterFilter
import me.rerere.rikkahub.data.model.WorldInfoLogic
import me.rerere.rikkahub.data.model.WorldInfoPosition
import me.rerere.rikkahub.utils.JsonInstant

/** 文件不是 SillyTavern 导出的世界书 */
class UnsupportedWorldInfoException(message: String) : IllegalArgumentException(message)

/**
 * SillyTavern 世界书文件（World Info 导出的 JSON）的读写。
 *
 * 文件结构是 {"entries": {"<uid>": {条目}}}，条目字段和 [LorebookEntry] 一一对应。
 */
internal object SillyTavernWorldInfo {
    private val json = Json {
        ignoreUnknownKeys = true
        coerceInputValues = true
    }

    fun decode(json: String, name: String): Lorebook {
        val root = Json.parseToJsonElement(json) as? JsonObject
            ?: throw UnsupportedWorldInfoException("World info must be a JSON object")
        val entries = root["entries"] as? JsonObject
            ?: throw UnsupportedWorldInfoException("World info must contain an entries object")

        // 条目按酒馆里的显示顺序排列：插入顺序（displayIndex），没有记录时按 uid 从小到大
        val lorebookEntries = entries.entries
            .map { (key, element) -> key to this.json.decodeFromJsonElement<SillyTavernEntry>(element) }
            .sortedWith(
                compareBy({ it.second.displayIndex ?: Int.MAX_VALUE }, { it.first.toIntOrNull() ?: Int.MAX_VALUE })
            )
            .map { (key, entry) ->
                entry.toLorebookEntry(
                    entry.uid ?: key.toIntOrNull() ?: throw UnsupportedWorldInfoException("Entry $key has no uid")
                )
            }
        return Lorebook(name = name, entries = lorebookEntries)
    }

    fun encode(lorebook: Lorebook): String {
        val entries = JsonObject(buildMap {
            lorebook.entries.forEachIndexed { index, entry ->
                put(entry.uid.toString(), JsonInstant.encodeToJsonElement(entry.toSillyTavernEntry(index)))
            }
        })
        return Json { prettyPrint = true }.encodeToString(
            JsonObject.serializer(),
            JsonObject(mapOf<String, JsonElement>("entries" to entries))
        )
    }
}

/** 酒馆条目在文件里的样子，字段顺序和酒馆的条目模板一致 */
@Serializable
private data class SillyTavernEntry(
    val uid: Int? = null,
    val key: List<String> = emptyList(),
    val keysecondary: List<String> = emptyList(),
    val comment: String = "",
    val content: String = "",
    val constant: Boolean = false,
    val vectorized: Boolean = false,
    val selective: Boolean = true,
    val selectiveLogic: Int = WorldInfoLogic.AND_ANY,
    val addMemo: Boolean = false,
    val order: Int = 100,
    val position: Int = WorldInfoPosition.BEFORE_CHAR,
    val disable: Boolean = false,
    val ignoreBudget: Boolean = false,
    val excludeRecursion: Boolean = false,
    val preventRecursion: Boolean = false,
    val matchPersonaDescription: Boolean = false,
    val matchCharacterDescription: Boolean = false,
    val matchCharacterPersonality: Boolean = false,
    val matchCharacterDepthPrompt: Boolean = false,
    val matchScenario: Boolean = false,
    val matchCreatorNotes: Boolean = false,
    // 酒馆里是 false、true 或递归层级
    val delayUntilRecursion: JsonElement? = null,
    val probability: Double = 100.0,
    val useProbability: Boolean = true,
    val depth: Int = DEFAULT_WORLD_INFO_DEPTH,
    val outletName: String = "",
    val group: String = "",
    val groupOverride: Boolean = false,
    val groupWeight: Int = 100,
    val scanDepth: Int? = null,
    val caseSensitive: Boolean? = null,
    val matchWholeWords: Boolean? = null,
    val useGroupScoring: Boolean? = null,
    val automationId: String = "",
    val role: Int = 0,
    val sticky: Int? = null,
    val cooldown: Int? = null,
    val delay: Int? = null,
    val triggers: List<String> = emptyList(),
    val characterFilter: WorldInfoCharacterFilter = WorldInfoCharacterFilter(),
    val displayIndex: Int? = null,
)

private fun SillyTavernEntry.toLorebookEntry(uid: Int) = LorebookEntry(
    uid = uid,
    key = key,
    keysecondary = keysecondary,
    comment = comment,
    content = content,
    constant = constant,
    vectorized = vectorized,
    selective = selective,
    selectiveLogic = selectiveLogic,
    addMemo = addMemo,
    order = order,
    position = position,
    disable = disable,
    ignoreBudget = ignoreBudget,
    excludeRecursion = excludeRecursion,
    preventRecursion = preventRecursion,
    matchPersonaDescription = matchPersonaDescription,
    matchCharacterDescription = matchCharacterDescription,
    matchCharacterPersonality = matchCharacterPersonality,
    matchCharacterDepthPrompt = matchCharacterDepthPrompt,
    matchScenario = matchScenario,
    matchCreatorNotes = matchCreatorNotes,
    delayUntilRecursion = when (val value = delayUntilRecursion) {
        null, is JsonNull -> 0
        is JsonPrimitive -> value.booleanOrNull?.let { if (it) 1 else 0 }
            ?: value.intOrNull
            ?: throw UnsupportedWorldInfoException("Entry $uid has an invalid delayUntilRecursion")
        else -> throw UnsupportedWorldInfoException("Entry $uid has an invalid delayUntilRecursion")
    },
    probability = probability.toInt(),
    useProbability = useProbability,
    depth = depth,
    outletName = outletName,
    group = group,
    groupOverride = groupOverride,
    groupWeight = groupWeight,
    scanDepth = scanDepth,
    caseSensitive = caseSensitive,
    matchWholeWords = matchWholeWords,
    useGroupScoring = useGroupScoring,
    automationId = automationId,
    role = when (role) {
        1 -> MessageRole.USER
        2 -> MessageRole.ASSISTANT
        // 酒馆遇到不认识的 role 也按 system 处理
        else -> MessageRole.SYSTEM
    },
    // 0 和 null 都表示未启用
    sticky = sticky?.takeIf { it != 0 },
    cooldown = cooldown?.takeIf { it != 0 },
    delay = delay?.takeIf { it != 0 },
    characterFilter = characterFilter,
)

private fun LorebookEntry.toSillyTavernEntry(displayIndex: Int) = SillyTavernEntry(
    uid = uid,
    key = key,
    keysecondary = keysecondary,
    comment = comment,
    content = content,
    constant = constant,
    vectorized = vectorized,
    selective = selective,
    selectiveLogic = selectiveLogic,
    addMemo = addMemo,
    order = order,
    position = position,
    disable = disable,
    ignoreBudget = ignoreBudget,
    excludeRecursion = excludeRecursion,
    preventRecursion = preventRecursion,
    matchPersonaDescription = matchPersonaDescription,
    matchCharacterDescription = matchCharacterDescription,
    matchCharacterPersonality = matchCharacterPersonality,
    matchCharacterDepthPrompt = matchCharacterDepthPrompt,
    matchScenario = matchScenario,
    matchCreatorNotes = matchCreatorNotes,
    delayUntilRecursion = JsonPrimitive(delayUntilRecursion),
    probability = probability.toDouble(),
    useProbability = useProbability,
    depth = depth,
    outletName = outletName,
    group = group,
    groupOverride = groupOverride,
    groupWeight = groupWeight,
    scanDepth = scanDepth,
    caseSensitive = caseSensitive,
    matchWholeWords = matchWholeWords,
    useGroupScoring = useGroupScoring,
    automationId = automationId,
    role = when (role) {
        MessageRole.USER -> 1
        MessageRole.ASSISTANT -> 2
        else -> 0
    },
    sticky = sticky,
    cooldown = cooldown,
    delay = delay,
    triggers = triggers,
    characterFilter = characterFilter,
    displayIndex = displayIndex,
)
