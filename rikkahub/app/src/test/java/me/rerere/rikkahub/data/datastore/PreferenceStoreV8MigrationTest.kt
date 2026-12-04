package me.rerere.rikkahub.data.datastore

import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.jsonObject
import me.rerere.ai.core.MessageRole
import me.rerere.rikkahub.data.datastore.migration.SettingsJsonMigrator
import me.rerere.rikkahub.data.datastore.migration.migrateLorebookEntries
import me.rerere.rikkahub.data.model.Lorebook
import me.rerere.rikkahub.data.model.LorebookEntry
import me.rerere.rikkahub.data.model.WorldInfoPosition
import me.rerere.rikkahub.utils.JsonInstant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.uuid.Uuid

class PreferenceStoreV8MigrationTest {
    private fun migrateLorebooks(json: String): List<Lorebook> =
        JsonInstant.decodeFromString(ListSerializer(Lorebook.serializer()), migrateLorebookEntries(json))

    private fun entry(id: String, position: String, vararg fields: Pair<String, String>) =
        """{"id":"$id","name":"Entry $position","keywords":["dragon","sw/ord"],"content":"Lore of $position","enabled":true,"priority":100,"position":"$position","injectDepth":4,"role":"user","useRegex":true,"caseSensitive":false,"scanDepth":6,"constantActive":true""" +
            fields.joinToString(prefix = if (fields.isEmpty()) "" else ",") { """"${it.first}":${it.second}""" } + "}"

    @Test
    fun `entries are converted to the world info entry format`() {
        val id = "00000000-0000-0000-0000-000000000002"
        val lorebooks = migrateLorebooks("""[{"id":"00000000-0000-0000-0000-000000000001","name":"Book","description":"Notes","enabled":false,"entries":[${entry(id, "before_system_prompt")}]}]""")

        val book = lorebooks.single()
        assertEquals("Book", book.name)
        assertEquals("Notes", book.description)
        assertTrue(!book.enabled)
        assertEquals(
            listOf(
                LorebookEntry(
                    id = Uuid.parse(id), uid = 0, key = listOf("/dragon/i", "/sw\\/ord/i"), comment = "Entry before_system_prompt",
                    content = "Lore of before_system_prompt", constant = true, order = 100,
                    position = WorldInfoPosition.BEFORE_CHAR, depth = 4, role = MessageRole.USER, scanDepth = 6, caseSensitive = false,
                ),
            ),
            book.entries,
        )
    }

    @Test
    fun `positions are converted to the matching world info position`() {
        val id = "00000000-0000-0000-0000-000000000002"
        fun migratePosition(position: String, vararg fields: Pair<String, String>) = migrateLorebooks(
            """[{"entries":[${entry(id, position, *fields)}]}]"""
        ).single().entries.single()

        assertEquals(WorldInfoPosition.AFTER_CHAR, migratePosition("after_system_prompt").position)
        assertEquals(WorldInfoPosition.AT_DEPTH to 0, migratePosition("at_depth", "injectDepth" to "0").let { it.position to it.depth })
        assertEquals(WorldInfoPosition.AT_DEPTH to 1, migratePosition("bottom_of_chat").let { it.position to it.depth })
        assertEquals(WorldInfoPosition.AT_DEPTH to 1000, migratePosition("top_of_chat").let { it.position to it.depth })
    }

    @Test
    fun `disabled entries and plain keywords are kept as they are`() {
        val lorebooks = migrateLorebooks(
            """[{"entries":[${entry("00000000-0000-0000-0000-000000000002", "at_depth", "useRegex" to "false", "enabled" to "false", "injectDepth" to "2", "role" to "\"assistant\"")}]}]"""
        )

        val converted = lorebooks.single().entries.single()
        assertEquals(listOf("dragon", "sw/ord"), converted.key)
        assertTrue(converted.disable)
        assertEquals(MessageRole.ASSISTANT, converted.role)
        assertEquals(2, converted.depth)
    }

    @Test
    fun `lorebooks that cannot be converted are left untouched`() {
        assertEquals("not json", migrateLorebookEntries("not json"))
        assertEquals("""{"entries":[]}""", migrateLorebookEntries("""{"entries":[]}"""))
        assertEquals("""[{"entries":[{"position":"sideways"}]}]""", migrateLorebookEntries("""[{"entries":[{"position":"sideways"}]}]"""))
    }

    @Test
    fun `backup settings json converts lorebook entries`() {
        val migrated = SettingsJsonMigrator.migrate(
            """{"lorebooks":[{"id":"00000000-0000-0000-0000-000000000001","entries":[${entry("00000000-0000-0000-0000-000000000002", "after_system_prompt")}]}]}"""
        )

        val lorebooks = JsonInstant.decodeFromJsonElement(ListSerializer(Lorebook.serializer()), JsonInstant.parseToJsonElement(migrated).jsonObject["lorebooks"]!!)
        assertEquals(WorldInfoPosition.AFTER_CHAR, lorebooks.single().entries.single().position)
    }
}
