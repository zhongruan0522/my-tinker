package me.rerere.rikkahub.data.datastore.migration

import androidx.datastore.core.DataMigration
import androidx.datastore.preferences.core.Preferences
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import me.rerere.rikkahub.data.datastore.SettingsStore
import me.rerere.rikkahub.data.model.WorldInfoPosition
import me.rerere.rikkahub.utils.JsonInstant
import me.rerere.rikkahub.utils.jsonPrimitiveOrNull
import kotlin.uuid.Uuid

/**
 * 世界书条目改成了酒馆的条目格式，旧条目读取前要先换算，否则整份设置反序列化失败。
 */
class PreferenceStoreV8Migration : DataMigration<Preferences> {
    override suspend fun shouldMigrate(currentData: Preferences): Boolean {
        val version = currentData[SettingsStore.VERSION]
        return version == null || version < 8
    }

    override suspend fun migrate(currentData: Preferences): Preferences {
        val prefs = currentData.toMutablePreferences()

        prefs[SettingsStore.LOREBOOKS]?.let { json ->
            prefs[SettingsStore.LOREBOOKS] = migrateLorebookEntries(json)
        }

        prefs[SettingsStore.VERSION] = 8
        return prefs.toPreferences()
    }

    override suspend fun cleanUp() {}
}

/**
 * 把旧的世界书条目换算成酒馆的条目格式，解析失败时原样返回。
 *
 * 位置按原来的含义换算：系统提示词前后对应角色定义前后；"最新消息之前"对应深度 1；
 * "对话开头"对应深度 [TOP_OF_CHAT_DEPTH]，酒馆里深度超过消息数的注入落在聊天最前面。
 */
internal fun migrateLorebookEntries(lorebooksJson: String): String {
    return runCatching {
        val root = JsonInstant.parseToJsonElement(lorebooksJson) as? JsonArray
            ?: return@runCatching lorebooksJson

        val migrated = JsonArray(root.map { lorebook ->
            val book = lorebook as? JsonObject ?: return@map lorebook
            val entries = book["entries"] as? JsonArray ?: return@map lorebook
            JsonObject(book + ("entries" to JsonArray(entries.mapIndexed(::migrateLorebookEntry))))
        })

        JsonInstant.encodeToString(migrated)
    }.getOrDefault(lorebooksJson)
}

// 酒馆里深度超过消息数的注入落在聊天最前面，用这个深度表示"对话开头"
private const val TOP_OF_CHAT_DEPTH = 1000

private fun migrateLorebookEntry(index: Int, entry: JsonElement): JsonElement {
    val obj = entry as? JsonObject ?: throw IllegalArgumentException("Lorebook entry $index is not an object")
    val position = obj.string("position")
    val (worldInfoPosition, depth) = when (position) {
        "before_system_prompt" -> WorldInfoPosition.BEFORE_CHAR to obj.int("injectDepth")
        "after_system_prompt" -> WorldInfoPosition.AFTER_CHAR to obj.int("injectDepth")
        "at_depth" -> WorldInfoPosition.AT_DEPTH to obj.int("injectDepth")
        "bottom_of_chat" -> WorldInfoPosition.AT_DEPTH to 1
        "top_of_chat" -> WorldInfoPosition.AT_DEPTH to TOP_OF_CHAT_DEPTH
        else -> throw IllegalArgumentException("Unknown injection position $position")
    }
    val caseSensitive = obj.bool("caseSensitive")

    val keywords = (obj["keywords"] as? JsonArray ?: JsonArray(
        emptyList()
    )).map<JsonElement, JsonPrimitive> { keyword ->
        val text =
            keyword.jsonPrimitiveOrNull?.contentOrNull
                ?: throw IllegalArgumentException("Lorebook entry $index has an invalid keyword")
        // 旧条目的"使用正则"作用于全部关键词，换算成酒馆的正则字面量写法
        if (obj.bool("useRegex")) {
            JsonPrimitive("/${text.replace("/", "\\/")}/${if (caseSensitive) "" else "i"}")
        } else {
            JsonPrimitive(text)
        }
    }

    return JsonObject(
        buildMap {
            put("id", obj["id"] ?: JsonPrimitive(Uuid.random().toString()))
            put("uid", JsonPrimitive(index))
            put("key", JsonArray(keywords))
            put("comment", obj["name"] ?: JsonPrimitive(""))
            put("content", obj["content"] ?: JsonPrimitive(""))
            put("constant", JsonPrimitive(obj.bool("constantActive")))
            put("order", JsonPrimitive(obj.int("priority")))
            put("position", JsonPrimitive(worldInfoPosition))
            put("disable", JsonPrimitive(!obj.bool("enabled", default = true)))
            put("depth", JsonPrimitive(depth))
            put("role", obj["role"] ?: JsonPrimitive("user"))
            put("scanDepth", JsonPrimitive(obj.int("scanDepth", default = 4)))
            put("caseSensitive", JsonPrimitive(caseSensitive))
        }
    )
}

private fun JsonObject.string(key: String): String =
    this[key]?.jsonPrimitiveOrNull?.contentOrNull ?: throw IllegalArgumentException("Lorebook entry is missing $key")

private fun JsonObject.bool(key: String, default: Boolean = false): Boolean =
    this[key]?.jsonPrimitiveOrNull?.booleanOrNull ?: default

private fun JsonObject.int(key: String, default: Int = 4): Int =
    this[key]?.jsonPrimitiveOrNull?.intOrNull ?: default
