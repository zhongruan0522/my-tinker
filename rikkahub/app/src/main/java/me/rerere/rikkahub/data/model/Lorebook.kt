package me.rerere.rikkahub.data.model

import kotlinx.serialization.Serializable
import me.rerere.ai.core.MessageRole
import kotlin.uuid.Uuid

/** 世界书条目的插入位置，取值与酒馆条目的 position 字段一致 */
object WorldInfoPosition {
    const val BEFORE_CHAR = 0
    const val AFTER_CHAR = 1
    const val BEFORE_AUTHOR_NOTE = 2
    const val AFTER_AUTHOR_NOTE = 3
    const val AT_DEPTH = 4
    const val BEFORE_EXAMPLES = 5
    const val AFTER_EXAMPLES = 6
    const val OUTLET = 7
}

/** 次要关键词的判定逻辑，取值与酒馆条目的 selectiveLogic 字段一致 */
object WorldInfoLogic {
    const val AND_ANY = 0
    const val NOT_ALL = 1
    const val NOT_ANY = 2
    const val AND_ALL = 3
}

const val DEFAULT_WORLD_INFO_DEPTH = 4

@Serializable
data class Lorebook(
    val id: Uuid = Uuid.random(),
    val name: String = "",
    val description: String = "",
    val enabled: Boolean = true,
    val entries: List<LorebookEntry> = emptyList(),
)

/**
 * 世界书条目。除 [id] 外，字段名和默认值都沿用酒馆的条目格式，导入导出时一一对应。
 *
 * [scanDepth]、[caseSensitive]、[matchWholeWords]、[useGroupScoring] 为 null 表示跟随全局的世界书设置。
 */
@Serializable
data class LorebookEntry(
    val id: Uuid = Uuid.random(),
    val uid: Int = 0,
    val key: List<String> = emptyList(),
    val keysecondary: List<String> = emptyList(),
    val comment: String = "",
    val content: String = "",
    val constant: Boolean = false,
    val selective: Boolean = true,
    val selectiveLogic: Int = WorldInfoLogic.AND_ANY,
    val order: Int = 100,
    val position: Int = WorldInfoPosition.BEFORE_CHAR,
    val disable: Boolean = false,
    val depth: Int = DEFAULT_WORLD_INFO_DEPTH,
    val role: MessageRole = MessageRole.SYSTEM,
    val probability: Int = 100,
    val useProbability: Boolean = true,
    val scanDepth: Int? = null,
    val caseSensitive: Boolean? = null,
    val matchWholeWords: Boolean? = null,
    val useGroupScoring: Boolean? = null,
    val group: String = "",
    val groupOverride: Boolean = false,
    val groupWeight: Int = 100,
    val excludeRecursion: Boolean = false,
    val preventRecursion: Boolean = false,
    // 酒馆里可以是 false / true / 递归层级，这里统一成层级：0 表示不延迟
    val delayUntilRecursion: Int = 0,
    val delay: Int? = null,
    val outletName: String = "",
    val matchCharacterDescription: Boolean = false,
    val matchCharacterPersonality: Boolean = false,
    val matchCharacterDepthPrompt: Boolean = false,
    val matchScenario: Boolean = false,
    val vectorized: Boolean = false,
    val sticky: Int? = null,
    val cooldown: Int? = null,
    val automationId: String = "",
    val triggers: List<String> = emptyList(),
    val addMemo: Boolean = false,
    val ignoreBudget: Boolean = false,
    val matchPersonaDescription: Boolean = false,
    val matchCreatorNotes: Boolean = false,
    val characterFilter: WorldInfoCharacterFilter = WorldInfoCharacterFilter(),
)

/** 条目的角色过滤条件；rikkahub 的世界书按助手绑定，不按角色名过滤，这个字段只在导入导出时保留 */
@Serializable
data class WorldInfoCharacterFilter(
    val isExclude: Boolean = false,
    val names: List<String> = emptyList(),
    val tags: List<String> = emptyList(),
)
