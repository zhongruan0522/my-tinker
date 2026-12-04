package me.rerere.rikkahub.data.datastore.migration

import androidx.datastore.core.DataMigration
import androidx.datastore.preferences.core.Preferences
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import me.rerere.rikkahub.data.datastore.SettingsStore
import me.rerere.rikkahub.utils.JsonInstant
import me.rerere.rikkahub.utils.jsonPrimitiveOrNull

/**
 * 屏幕时间、日历、剪贴板工具已移除，LocalToolOption 不再有这几个子类，留在助手的 localTools 里会让整份设置反序列化失败，
 * 读取前必须删掉。
 */
class PreferenceStoreV7Migration : DataMigration<Preferences> {
    override suspend fun shouldMigrate(currentData: Preferences): Boolean {
        val version = currentData[SettingsStore.VERSION]
        return version == null || version < 7
    }

    override suspend fun migrate(currentData: Preferences): Preferences {
        val prefs = currentData.toMutablePreferences()

        prefs[SettingsStore.ASSISTANTS]?.let { json ->
            prefs[SettingsStore.ASSISTANTS] = migrateAssistantsRemoveRetiredLocalTools(json)
        }

        prefs[SettingsStore.VERSION] = 7
        return prefs.toPreferences()
    }

    override suspend fun cleanUp() {}
}

/** 从助手的 localTools 里移除已下线的本地工具，解析失败时原样返回 */
internal fun migrateAssistantsRemoveRetiredLocalTools(assistantsJson: String): String {
    return runCatching {
        val root = JsonInstant.parseToJsonElement(assistantsJson) as? JsonArray
            ?: return@runCatching assistantsJson

        val migratedAssistants = JsonArray(
            root.map { assistant ->
                val assistantObj = assistant as? JsonObject
                    ?: return@map assistant
                val localTools = assistantObj[LOCAL_TOOLS] as? JsonArray
                    ?: return@map assistant

                JsonObject(
                    assistantObj.toMutableMap().apply {
                        put(LOCAL_TOOLS, JsonArray(localTools.filterNot(::isRetiredLocalTool)))
                    }
                )
            }
        )

        JsonInstant.encodeToString(migratedAssistants)
    }.getOrDefault(assistantsJson)
}

private fun isRetiredLocalTool(option: JsonElement): Boolean {
    val obj = option as? JsonObject ?: return false
    return obj["type"]?.jsonPrimitiveOrNull?.contentOrNull in RETIRED_LOCAL_TOOLS
}

private const val LOCAL_TOOLS = "localTools"

private val RETIRED_LOCAL_TOOLS = setOf("clipboard", "screen_time", "calendar")
