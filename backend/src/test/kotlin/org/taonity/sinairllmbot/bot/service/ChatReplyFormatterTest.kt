package org.taonity.sinairllmbot.bot.service

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import tools.jackson.module.kotlin.jacksonObjectMapper

class ChatReplyFormatterTest {
    private val mapper = jacksonObjectMapper()
    private val renderer = ReplyDocumentRenderer(mapper)

    @Test
    fun `strips unsupported bold outside code only`() {
        assertThat(ChatReplyFormatter.normalize("**Important**\n```\nvalue = 2 ** 3\n```"))
            .isEqualTo("Important```value = 2 ** 3```")
    }

    @Test
    fun `preserves blank lines and first line inside code`() {
        val code = "fun example() {\n\n    println(1)\n}"
        assertThat(renderer.render("```\n$code\n```" )).isEqualTo("Подробности:```$code```")
    }

    @Test
    fun `both long prose and short existing blocks have an outside lead`() {
        assertThat(renderer.render("a".repeat(1081))).startsWith("Подробности:```")
        assertThat(renderer.render("```short details```" )).startsWith("Подробности:```")
    }

    @Test
    fun `long plain prose keeps its first line outside the collapsed body`() {
        val details = (1..9).joinToString("\n") { "- detail $it" }
        assertThat(renderer.render("My conclusion.\n$details")).isEqualTo("My conclusion.```$details```")
    }

    @Test
    fun `eight visible lines stay plain and a ninth line triggers collapsing`() {
        val lines = (1..8).joinToString("\n") { "line $it" }
        assertThat(renderer.render(lines)).isEqualTo(lines)
        assertThat(renderer.render("a".repeat(1080))).isEqualTo("a".repeat(1080))
        assertThat(renderer.render("$lines\nline 9")).isEqualTo("line 1```" + lines.substringAfter('\n') + "\nline 9```")
    }

    @Test
    fun `short prose blocks render as normal text without generated labels`() {
        val paragraphs = listOf(
            "Workers Free — 100 000 запросов/день, 10 мс CPU на вызов.",
            "Paid — 5 долларов в месяц, 10 млн запросов включено.",
            "Для небольшого вебхук-бота достаточно бесплатного тарифа.",
        )
        val response = mapper.writeValueAsString(mapOf(
            "lead" to "Для вебхук-бота подходит.",
            "blocks" to paragraphs.map { mapOf("kind" to "prose", "text" to it) },
        ))

        assertThat(renderer.render(response))
            .isEqualTo((listOf("Для вебхук-бота подходит.") + paragraphs).joinToString("\n"))
            .doesNotContain("```", "Подробности:")
    }

    @Test
    fun `long structured prose is collapsed after the lead`() {
        val details = (1..9).joinToString("\n") { "- requested item $it" }
        val response = mapper.writeValueAsString(mapOf(
            "lead" to "Requested items.",
            "blocks" to listOf(mapOf("kind" to "prose", "text" to details)),
        ))

        assertThat(renderer.render(response)).isEqualTo("Requested items.```$details```")
    }

    @Test
    fun `renders typed blocks without guessing where the header ends`() {
        val code = "fun example() {\n\n    println(1)\n}"
        val response = mapper.writeValueAsString(mapOf(
            "lead" to "Working example.",
            "blocks" to listOf(
                mapOf("kind" to "code", "text" to code),
                mapOf("kind" to "prose", "text" to "This prints one."),
            ),
        ))
        assertThat(renderer.render(response)).isEqualTo("Working example.```$code```\nThis prints one.")
    }

    @Test
    fun `renders only the last structured reply when reasoning and drafts are concatenated`() {
        val first = mapper.writeValueAsString(mapOf("lead" to "First draft.", "blocks" to emptyList<Any>()))
        val final = mapper.writeValueAsString(mapOf(
            "lead" to "Final answer.",
            "blocks" to listOf(mapOf("kind" to "prose", "text" to "Useful detail.")),
        ))
        val raw = "We need to reconsider the answer.\n$first\nThat draft is too vague.\n```json\n$final\n```"

        assertThat(renderer.render(raw))
            .isEqualTo("Final answer.\nUseful detail.")
            .doesNotContain("reconsider", "First draft", "too vague")
        assertThat(renderer.isStructured(raw)).isTrue()
    }

    @Test
    fun `quotes remain outside detail blocks`() {
        val response = mapper.writeValueAsString(mapOf(
            "lead" to "The distinction matters.",
            "blocks" to listOf(mapOf("kind" to "quote", "text" to "original"), mapOf("kind" to "prose", "text" to "explanation")),
        ))
        assertThat(renderer.render(response)).isEqualTo("The distinction matters.\n> original\nexplanation")
    }

    @Test
    fun `short replies stay short and malformed JSON is not leaked`() {
        assertThat(renderer.render("short answer")).isEqualTo("short answer")
        assertThat(renderer.render("{\"lead\":\"unfinished")).doesNotContain("{", "lead")
    }

    @Test
    fun `closes an unfinished legacy block`() {
        assertThat(renderer.render("Description.```details")).isEqualTo("Description.```details```")
    }

    @Test
    fun `chat size limit never leaves partial executable code`() {
        val code = "println(1)\n".repeat(100)
        val rendered = ChatReplyFormatter.limit("Example.```$code```", 100)
        assertThat(rendered).hasSizeLessThanOrEqualTo(100).contains("не поместилась").doesNotContain("println", "```")
        assertThat(ChatReplyFormatter.limit("Example.```println(1)```", 100)).isEqualTo("Example.```println(1)```")
    }
}
