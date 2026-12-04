package me.rerere.rikkahub.data.datastore

import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.jsonObject
import me.rerere.rikkahub.data.ai.tools.local.LocalToolOption
import me.rerere.rikkahub.data.datastore.migration.SettingsJsonMigrator
import me.rerere.rikkahub.data.datastore.migration.migrateAssistantsRemoveRetiredLocalTools
import me.rerere.rikkahub.data.model.Assistant
import me.rerere.rikkahub.utils.JsonInstant
import org.junit.Assert.assertEquals
import org.junit.Test

class PreferenceStoreV7MigrationTest {
    private fun migrate(json: String): List<Assistant> =
        JsonInstant.decodeFromString(migrateAssistantsRemoveRetiredLocalTools(json))

    @Test
    fun `retired local tools are dropped and the others kept`() {
        val assistants = migrate(
            """[
                {"id":"00000000-0000-0000-0000-000000000001","name":"A","localTools":[{"type":"time_info"},{"type":"clipboard"},{"type":"tts"}]},
                {"id":"00000000-0000-0000-0000-000000000002","name":"B","localTools":[{"type":"screen_time"},{"type":"calendar"}]},
                {"id":"00000000-0000-0000-0000-000000000003","name":"C","localTools":[{"type":"ask_user"}]}
            ]"""
        )

        assertEquals(listOf(LocalToolOption.TimeInfo, LocalToolOption.Tts), assistants[0].localTools)
        assertEquals(emptyList<LocalToolOption>(), assistants[1].localTools)
        assertEquals(listOf(LocalToolOption.AskUser), assistants[2].localTools)
        assertEquals("B", assistants[1].name)
    }

    @Test
    fun `migration can be applied again without changing the result`() {
        val once = migrateAssistantsRemoveRetiredLocalTools(
            """[{"id":"00000000-0000-0000-0000-000000000001","localTools":[{"type":"clipboard"}]}]"""
        )

        assertEquals(once, migrateAssistantsRemoveRetiredLocalTools(once))
    }

    @Test
    fun `unparseable assistants are left untouched`() {
        assertEquals("not json", migrateAssistantsRemoveRetiredLocalTools("not json"))
    }

    @Test
    fun `backup settings json drops retired local tools`() {
        val migrated = SettingsJsonMigrator.migrate(
            """{"assistants":[{"id":"00000000-0000-0000-0000-000000000001","localTools":[{"type":"clipboard"},{"type":"tts"}]}]}"""
        )

        val assistants = JsonInstant.parseToJsonElement(migrated).jsonObject["assistants"]!!
        val assistant = JsonInstant.decodeFromJsonElement(ListSerializer(Assistant.serializer()), assistants).single()
        assertEquals(listOf(LocalToolOption.Tts), assistant.localTools)
    }
}
