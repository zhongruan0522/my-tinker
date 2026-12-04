package me.rerere.ai.provider.providers

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import me.rerere.ai.core.MessageRole
import me.rerere.ai.provider.Modality
import me.rerere.ai.provider.Model
import me.rerere.ai.provider.ModelAbility
import me.rerere.ai.provider.ProviderSetting
import me.rerere.ai.provider.TextGenerationParams
import me.rerere.ai.provider.providers.claude.ClaudeProvider
import me.rerere.ai.provider.providers.google.GoogleProvider
import me.rerere.ai.provider.providers.google.InteractionsAPI
import me.rerere.ai.provider.providers.openai.ChatCompletionsAPI
import me.rerere.ai.provider.providers.openai.ReasoningReplayFormat
import me.rerere.ai.provider.providers.openai.ResponseAPI
import me.rerere.ai.provider.providers.openai.resolveResponseProviderCapabilities
import me.rerere.ai.ui.UIMessage
import me.rerere.ai.ui.UIMessagePart
import me.rerere.ai.util.KeyRoulette
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 世界书会在系统提示词前后和聊天内插入 system 消息。各接口和 SillyTavern 一样，
 * 把开头的 system 消息放进系统提示词，聊天中间的 system 消息按该接口接受的形式发送。
 */
class SystemPromptRequestTest {
    private val messages = listOf(
        UIMessage.system("World info before"),
        UIMessage.system("System prompt"),
        UIMessage.user("hello"),
        UIMessage.assistant("hi"),
        UIMessage.system("World info at depth"),
        UIMessage.user("again"),
    )

    private val params = TextGenerationParams(
        model = Model(modelId = "test-model", abilities = listOf(ModelAbility.TOOL)),
    )

    private fun JsonObject.role() = this["role"]!!.jsonPrimitive.content

    private fun List<kotlinx.serialization.json.JsonElement>.occurrences(text: String) =
        joinToString().split(text).size - 1

    @Test
    fun `the leading system messages form the system prompt`() {
        val split =
            UIMessage(role = MessageRole.SYSTEM, parts = listOf(UIMessagePart.Text("a"), UIMessagePart.Text("b")))
        val chat = listOf(UIMessage.system("first"), split, UIMessage.user("hello"), UIMessage.system("late"))

        assertEquals(listOf("first", "a", "b"), chat.systemPromptTexts())
        assertEquals(chat.drop(2), chat.chatAfterSystemPrompt())
        assertEquals(emptyList<String>(), listOf<UIMessage>(UIMessage.user("hello")).systemPromptTexts())
    }

    @Test
    fun `claude gets one system block per leading system message`() {
        val method = ClaudeProvider::class.java.getDeclaredMethod(
            "buildMessageRequest",
            ProviderSetting.Claude::class.java,
            List::class.java,
            TextGenerationParams::class.java,
            Boolean::class.javaPrimitiveType!!,
        )
        method.isAccessible = true
        val request = method.invoke(
            ClaudeProvider(OkHttpClient()),
            ProviderSetting.Claude(promptCaching = false),
            messages,
            params,
            false
        ) as JsonObject

        val systemTexts = request["system"]!!.jsonArray.map { it.jsonObject["text"]!!.jsonPrimitive.content }
        assertEquals(listOf("World info before", "System prompt"), systemTexts)

        val chat = request["messages"]!!.jsonArray
        assertEquals(listOf("user", "assistant"), chat.take(2).map { it.jsonObject.role() })
        assertTrue(chat.none { it.jsonObject.role() == "system" })
        assertEquals(1, chat.occurrences("World info at depth"))
    }

    @Test
    fun `google gets one system instruction part per leading system message`() {
        val method = GoogleProvider::class.java.getDeclaredMethod(
            "buildCompletionRequestBody",
            List::class.java,
            TextGenerationParams::class.java
        )
        method.isAccessible = true
        val request = method.invoke(GoogleProvider(OkHttpClient()), messages, params) as JsonObject

        val parts = request["systemInstruction"]!!.jsonObject["parts"]!!.jsonArray
        assertEquals(
            listOf("World info before", "System prompt"),
            parts.map { it.jsonObject["text"]!!.jsonPrimitive.content }
        )

        val contents = request["contents"]!!.jsonArray
        assertEquals(listOf("user", "model"), contents.take(2).map { it.jsonObject.role() })
        assertEquals("user", contents.single { it.toString().contains("World info at depth") }.jsonObject.role())
    }

    @Test
    fun `interactions api joins the leading system messages into system_instruction`() {
        val request = InteractionsAPI(OkHttpClient()).buildRequestBody(messages, params, false)

        assertEquals("World info before\nSystem prompt", request["system_instruction"]!!.jsonPrimitive.content)
        val input = request["input"]!!.jsonArray
        assertEquals(
            listOf("user_input", "model_output"),
            input.take(2).map { it.jsonObject["type"]!!.jsonPrimitive.content }
        )
        assertEquals(
            "user_input",
            input.single { it.toString().contains("World info at depth") }.jsonObject["type"]!!.jsonPrimitive.content
        )
    }

    @Test
    fun `responses api joins the leading system messages into the instructions`() {
        val request = ResponseAPI(
            OkHttpClient()
        ).buildRequestBody(resolveResponseProviderCapabilities("api.openai.com"), messages, params, false)

        assertEquals("World info before\nSystem prompt", request["instructions"]!!.jsonPrimitive.content)
        val input = request["input"]!!.jsonArray
        assertEquals(listOf("user", "assistant"), input.take(2).map { it.jsonObject.role() })
        // Responses API 的消息项本身支持 system 角色
        assertEquals("system", input.single { it.toString().contains("World info at depth") }.jsonObject.role())
    }

    @Test
    fun `chat completions keeps system messages in place and sends the speaker name`() {
        val method = ChatCompletionsAPI::class.java.getDeclaredMethod(
            "buildMessages",
            List::class.java,
            Boolean::class.javaPrimitiveType!!,
            ReasoningReplayFormat::class.java,
            List::class.java,
        )
        method.isAccessible = true
        val chat = listOf(
            UIMessage.system("System prompt"),
            UIMessage(
                role = MessageRole.SYSTEM,
                parts = listOf(UIMessagePart.Text("An example")),
                name = "example_user"
            ),
            UIMessage.user("hello"),
        )

        val request = method.invoke(
            ChatCompletionsAPI(OkHttpClient(), KeyRoulette.default()),
            chat,
            true,
            ReasoningReplayFormat.REASONING_CONTENT,
            listOf(Modality.TEXT, Modality.IMAGE)
        ) as JsonArray

        val systemMessages = request.map { it.jsonObject }.filter { it.role() == "system" }
        assertEquals(
            listOf("System prompt", "An example"),
            systemMessages.map { it["content"]!!.jsonPrimitive.content }
        )
        assertEquals("example_user", systemMessages[1]["name"]!!.jsonPrimitive.content)
        assertTrue(systemMessages[0].containsKey("name").not())
    }
}
