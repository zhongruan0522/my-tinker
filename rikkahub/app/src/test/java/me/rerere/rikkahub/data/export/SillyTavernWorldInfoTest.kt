package me.rerere.rikkahub.data.export

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import me.rerere.ai.core.MessageRole
import me.rerere.rikkahub.data.model.Lorebook
import me.rerere.rikkahub.data.model.LorebookEntry
import me.rerere.rikkahub.data.model.WorldInfoLogic
import me.rerere.rikkahub.data.model.WorldInfoPosition
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import kotlin.uuid.Uuid

class SillyTavernWorldInfoTest {
    // 一份 SillyTavern 导出的世界书，条目在文件里是乱序的
    private val export = """
        {
          "entries": {
            "1": {
              "uid": 1, "key": ["dragon", "wyrm"], "keysecondary": ["gold"], "comment": "Dragons", "content": "Dragons hoard gold.",
              "constant": false, "vectorized": false, "selective": true, "selectiveLogic": 3, "addMemo": true, "order": 100,
              "position": 0, "disable": false, "excludeRecursion": false, "preventRecursion": true, "delayUntilRecursion": false,
              "probability": 50, "useProbability": true, "depth": 4, "group": "", "groupOverride": false, "groupWeight": 100,
              "scanDepth": null, "caseSensitive": null, "matchWholeWords": null, "useGroupScoring": null, "automationId": "",
              "role": null, "sticky": 0, "cooldown": 0, "delay": null, "displayIndex": 1
            },
            "0": {
              "uid": 0, "key": [], "keysecondary": [], "comment": "", "content": "{{char}}: *waves*",
              "constant": true, "selective": true, "selectiveLogic": 0, "order": 10, "position": 5, "disable": false,
              "delayUntilRecursion": true, "probability": 100, "useProbability": true, "depth": 0, "group": "greetings, moods",
              "groupOverride": true, "groupWeight": 60, "scanDepth": 7, "caseSensitive": true, "matchWholeWords": false,
              "useGroupScoring": true, "role": 2, "sticky": 3, "cooldown": 2, "delay": 4, "displayIndex": 0
            }
          }
        }
    """.trimIndent()

    private val firstEntry = LorebookEntry(
        uid = 0, comment = "", content = "{{char}}: *waves*", constant = true, order = 10,
        position = WorldInfoPosition.BEFORE_EXAMPLES, delayUntilRecursion = 1, depth = 0,
        group = "greetings, moods", groupOverride = true, groupWeight = 60, scanDepth = 7,
        caseSensitive = true, matchWholeWords = false, useGroupScoring = true,
        role = MessageRole.ASSISTANT, sticky = 3, cooldown = 2, delay = 4,
    )
    private val secondEntry = LorebookEntry(
        uid = 1, key = listOf("dragon", "wyrm"), keysecondary = listOf("gold"), comment = "Dragons",
        content = "Dragons hoard gold.", selectiveLogic = WorldInfoLogic.AND_ALL, order = 100,
        position = WorldInfoPosition.BEFORE_CHAR, preventRecursion = true, probability = 50, depth = 4, addMemo = true,
    )

    // 同一份世界书被酒馆写进角色卡 data.character_book 时的样子
    private val characterBook = Json.parseToJsonElement(
        """
        {
          "name": "Bestiary", "description": "Creatures of the realm", "entries": [
            {"id": 1, "keys": ["dragon", "wyrm"], "secondary_keys": ["gold"], "comment": "Dragons", "content": "Dragons hoard gold.",
             "constant": false, "selective": true, "insertion_order": 100, "enabled": true, "position": "before_char",
             "extensions": {"position": 0, "exclude_recursion": false, "display_index": 1, "probability": 50, "useProbability": true, "depth": 4,
               "selectiveLogic": 3, "group": "", "group_override": false, "group_weight": 100, "prevent_recursion": true,
               "delay_until_recursion": false, "role": 0, "ignore_budget": false}},
            {"id": 0, "keys": [], "secondary_keys": [], "comment": "", "content": "{{char}}: *waves*",
             "constant": true, "selective": true, "insertion_order": 10, "enabled": true, "position": "after_char",
             "extensions": {"position": 5, "display_index": 0, "probability": 100, "useProbability": true, "depth": 0, "selectiveLogic": 0,
               "group": "greetings, moods", "group_override": true, "group_weight": 60, "delay_until_recursion": true, "scan_depth": 7,
               "match_whole_words": false, "use_group_scoring": true, "case_sensitive": true, "role": 2, "sticky": 3, "cooldown": 2, "delay": 4}}
          ]
        }
        """
    )

    private fun withoutIds(lorebook: Lorebook) = lorebook.entries.map {
        it.copy(
            id = Uuid.parse("00000000-0000-0000-0000-000000000000")
        )
    }

    @Test
    fun `entries keep the order shown in SillyTavern`() {
        val lorebook = SillyTavernWorldInfo.decode(export, "Bestiary")

        assertEquals("Bestiary", lorebook.name)
        assertEquals(
            listOf(firstEntry, secondEntry).map { it.copy(id = Uuid.parse("00000000-0000-0000-0000-000000000000")) },
            withoutIds(lorebook)
        )
    }

    @Test
    fun `entries without a display order are sorted by uid`() {
        val lorebook = SillyTavernWorldInfo.decode(
            """{"entries":{"2":{"uid":2,"content":"c"},"0":{"uid":0,"content":"a"},"10":{"uid":10,"content":"d"}}}""",
            "Book",
        )

        assertEquals(listOf("a", "c", "d"), lorebook.entries.map { it.content })
        assertEquals(listOf(0, 2, 10), lorebook.entries.map { it.uid })
    }

    @Test
    fun `only world info files exported by SillyTavern are accepted`() {
        assertThrows(UnsupportedWorldInfoException::class.java) { SillyTavernWorldInfo.decode("[]", "Book") }
        assertThrows(UnsupportedWorldInfoException::class.java) { SillyTavernWorldInfo.decode("{}", "Book") }
        // 角色卡内嵌的世界书和 Agnai 的记忆书都是别的格式
        assertThrows(
            UnsupportedWorldInfoException::class.java
        ) { SillyTavernWorldInfo.decode("""{"entries":[{"key":["dragon"]}]}""", "Book") }
        assertThrows(
            UnsupportedWorldInfoException::class.java
        ) { SillyTavernWorldInfo.decode("""{"data":{"0":{"key":"dragon"}}}""", "Book") }
    }

    @Test
    fun `exported files can be read back unchanged`() {
        val lorebook = Lorebook(name = "Bestiary", entries = listOf(secondEntry, firstEntry))

        val decoded = SillyTavernWorldInfo.decode(SillyTavernWorldInfo.encode(lorebook), "Bestiary")

        assertEquals(withoutIds(lorebook), withoutIds(decoded))
    }

    @Test
    fun `exported files use the SillyTavern world info layout`() {
        val entry =
            LorebookEntry(
                uid = 3,
                key = listOf("/dragon/i"),
                role = MessageRole.USER,
                delayUntilRecursion = 2,
                outletName = "lore"
            )
        val file = Json.parseToJsonElement(SillyTavernWorldInfo.encode(Lorebook(entries = listOf(entry)))).jsonObject
        val exported = file["entries"]!!.jsonObject["3"]!!.jsonObject

        assertEquals(setOf("entries"), file.keys)
        assertEquals("/dragon/i", exported["key"]!!.jsonArray.single().jsonPrimitive.content)
        assertEquals(1, exported["role"]!!.jsonPrimitive.int)
        assertEquals(2, exported["delayUntilRecursion"]!!.jsonPrimitive.int)
        assertEquals("lore", exported["outletName"]!!.jsonPrimitive.content)
        assertEquals(0, exported["displayIndex"]!!.jsonPrimitive.int)
    }

    @Test
    fun `the export file name follows the lorebook name`() {
        assertEquals("Bestiary.json", LorebookSerializer.getExportFileName(Lorebook(name = "Bestiary")))
        assertEquals("lorebook.json", LorebookSerializer.getExportFileName(Lorebook()))
    }

    @Test
    fun `a character book decodes like the world info SillyTavern exports from it`() {
        val lorebook = SillyTavernWorldInfo.decodeCharacterBook(characterBook, "Dragon")

        assertEquals("Bestiary", lorebook.name)
        assertEquals("Creatures of the realm", lorebook.description)
        assertEquals(withoutIds(SillyTavernWorldInfo.decode(export, "Bestiary")), withoutIds(lorebook))
    }

    @Test
    fun `entries following the character card spec are read`() {
        // 酒馆把没有写 enabled 的条目当作停用
        val lorebook = SillyTavernWorldInfo.decodeCharacterBook(
            Json.parseToJsonElement(
                """
                {"entries": [
                  {"keys": ["sword"], "content": "A blade.", "position": "after_char"},
                  {"id": 7, "keys": ["king"], "content": "The ruler.", "position": "before_char", "comment": "King", "enabled": false}
                ]}
                """
            ),
            "Roland",
        )

        assertEquals("Roland's Lorebook", lorebook.name)
        assertEquals(
            withoutIds(
                Lorebook(
                    entries = listOf(
                        LorebookEntry(
                            key = listOf("sword"),
                            content = "A blade.",
                            selective = false,
                            position = WorldInfoPosition.AFTER_CHAR,
                            disable = true,
                        ),
                        LorebookEntry(
                            uid = 7,
                            key = listOf("king"),
                            content = "The ruler.",
                            selective = false,
                            comment = "King",
                            addMemo = true,
                            disable = true,
                        ),
                    )
                )
            ),
            withoutIds(lorebook)
        )
    }

    @Test
    fun `entries without an id are numbered by position and a repeated id keeps the last entry`() {
        val lorebook = SillyTavernWorldInfo.decodeCharacterBook(
            Json.parseToJsonElement("""{"entries":[{"content":"a"},{"id":0,"content":"b"}]}"""),
            "Roland",
        )

        assertEquals(listOf("b"), lorebook.entries.map { it.content })
    }

    @Test
    fun `a character book must be a JSON object`() {
        assertThrows(UnsupportedWorldInfoException::class.java) {
            SillyTavernWorldInfo.decodeCharacterBook(Json.parseToJsonElement("[]"), "Roland")
        }
    }
}
