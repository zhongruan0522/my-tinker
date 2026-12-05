package me.rerere.rikkahub.data.ai

import kotlinx.datetime.LocalDateTime
import java.time.DateTimeException
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.time.temporal.IsoFields
import java.time.temporal.WeekFields
import kotlin.math.abs
import kotlin.math.floor

private val FORMATTING_TOKENS =
    Regex(
        """(\[[^\[]*\])|(\\)?([Hh]mm(?:ss)?|Mo|MM?M?M?|Do|DDDo|DD?D?D?|ddd?d?|do?|w[o|w]?|W[o|W]?|Qo?|YYYY|YY|Y|gg(?:ggg?)?|GG(?:GGG?)?|e|E|a|A|hh?|HH?|kk?|mm?|ss?|S{1,9}|x|X|zz?|ZZ?|.)"""
    )
private val LOCAL_DATE_TOKENS = Regex("""(\[[^\[]*\])|(\\)?(LTS|LT|LL?L?L?|l{1,4})""")
private val LOCAL_DATE_FORMATS = mapOf(
    "LT" to "h:mm A",
    "LTS" to "h:mm:ss A",
    "L" to "MM/DD/YYYY",
    "LL" to "MMMM D, YYYY",
    "LLL" to "MMMM D, YYYY h:mm A",
    "LLLL" to "dddd, MMMM D, YYYY h:mm A",
    "l" to "M/D/YYYY",
    "ll" to "MMM D, YYYY",
    "lll" to "MMM D, YYYY h:mm A",
    "llll" to "ddd, MMM D, YYYY h:mm A",
)
private val MONTHS = listOf(
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
)
private val WEEKDAYS = listOf(
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
)
private val ENGLISH_WEEK = WeekFields.of(DayOfWeek.SUNDAY, 1)
private val ISO_DATETIME = Regex("""(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?""")
private val CLOCK_TIME = Regex("""(\d{2}):(\d{2})(?::(\d{2}))?""")

/** 按 moment 的格式串输出时间。SillyTavern 不切换 moment 的语言，输出固定是英文 */
internal fun ZonedDateTime.formatMoment(format: String): String {
    val expanded = format.replace(LOCAL_DATE_TOKENS) { match ->
        match.groupValues[3].takeIf { it.isNotEmpty() }?.let { LOCAL_DATE_FORMATS.getValue(it) } ?: match.value
    }
    return expanded.replace(FORMATTING_TOKENS) { match ->
        val (literal, escaped, token) = match.destructured
        when {
            literal.isNotEmpty() -> literal.substring(1, literal.length - 1)
            escaped.isNotEmpty() -> token
            else -> formatToken(token)
        }
    }
}

private fun ZonedDateTime.formatToken(token: String): String {
    val hour12 = if (hour % 12 == 0) 12 else hour % 12
    val hour24 = if (hour == 0) 24 else hour
    val weekday = dayOfWeek.value % 7
    return when (token) {
        "a" -> if (hour > 11) "pm" else "am"
        "A" -> if (hour > 11) "PM" else "AM"
        "H" -> "$hour"
        "HH" -> zeroFill(hour)
        "h" -> "$hour12"
        "hh" -> zeroFill(hour12)
        "k" -> "$hour24"
        "kk" -> zeroFill(hour24)
        "Hmm" -> "${hour}${zeroFill(minute)}"
        "Hmmss" -> "${hour}${zeroFill(minute)}${zeroFill(second)}"
        "hmm" -> "${hour12}${zeroFill(minute)}"
        "hmmss" -> "${hour12}${zeroFill(minute)}${zeroFill(second)}"
        "m" -> "$minute"
        "mm" -> zeroFill(minute)
        "s" -> "$second"
        "ss" -> zeroFill(second)
        "S" -> "${nano / 100000000}"
        "SS" -> "${nano / 10000000}"
        "SSS" -> zeroFill(nano / 1000000, 3)
        "SSSS" -> zeroFill(nano / 100000, 4)
        "SSSSS" -> zeroFill(nano / 10000, 5)
        "SSSSSS" -> zeroFill(nano / 1000, 6)
        "SSSSSSS" -> zeroFill(nano / 100, 7)
        "SSSSSSSS" -> zeroFill(nano / 10, 8)
        "SSSSSSSSS" -> zeroFill(nano, 9)
        "M" -> "$monthValue"
        "MM" -> zeroFill(monthValue)
        "MMM" -> MONTHS[monthValue - 1].take(3)
        "MMMM" -> MONTHS[monthValue - 1]
        "Mo" -> ordinal(monthValue)
        "Q" -> "${(monthValue + 2) / 3}"
        "Qo" -> ordinal((monthValue + 2) / 3)
        "D" -> "$dayOfMonth"
        "DD" -> zeroFill(dayOfMonth)
        "Do" -> ordinal(dayOfMonth)
        "DDD" -> "$dayOfYear"
        "DDDD" -> zeroFill(dayOfYear, 3)
        "DDDo" -> ordinal(dayOfYear)
        "d", "e" -> "$weekday"
        "do" -> ordinal(weekday)
        "dd" -> WEEKDAYS[weekday].take(2)
        "ddd" -> WEEKDAYS[weekday].take(3)
        "dddd" -> WEEKDAYS[weekday]
        "E" -> "${dayOfWeek.value}"
        "w" -> "${get(ENGLISH_WEEK.weekOfWeekBasedYear())}"
        "wo" -> ordinal(get(ENGLISH_WEEK.weekOfWeekBasedYear()))
        "ww" -> zeroFill(get(ENGLISH_WEEK.weekOfWeekBasedYear()))
        "W" -> "${get(IsoFields.WEEK_OF_WEEK_BASED_YEAR)}"
        "Wo" -> ordinal(get(IsoFields.WEEK_OF_WEEK_BASED_YEAR))
        "WW" -> zeroFill(get(IsoFields.WEEK_OF_WEEK_BASED_YEAR))
        "gg" -> zeroFill(get(ENGLISH_WEEK.weekBasedYear()) % 100)
        "gggg" -> "${get(ENGLISH_WEEK.weekBasedYear())}"
        "GG" -> zeroFill(get(IsoFields.WEEK_BASED_YEAR) % 100)
        "GGGG" -> "${get(IsoFields.WEEK_BASED_YEAR)}"
        "Y" -> if (year <= 9999) zeroFill(year, 4) else "+$year"
        "YY" -> zeroFill(year % 100)
        "YYYY" -> zeroFill(year, 4)
        "X" -> "${toEpochSecond()}"
        "x" -> "${toInstant().toEpochMilli()}"
        "Z", "ZZ" -> {
            val seconds = abs(offset.totalSeconds)
            val sign = if (offset.totalSeconds < 0) "-" else "+"
            val hours = zeroFill(seconds / 3600)
            val minutes = zeroFill(seconds % 3600 / 60)
            if (token == "Z") "${sign}$hours:$minutes" else "${sign}${hours}$minutes"
        }
        // moment 不带时区库时，本地时间的时区名称是空的
        "z" -> if (zone is ZoneOffset) "UTC" else ""
        "zz" -> if (zone is ZoneOffset) "Coordinated Universal Time" else ""
        else -> token
    }
}

private fun zeroFill(value: Int, length: Int = 2): String {
    val digits = abs(value).toString().padStart(length, '0')
    return if (value < 0) "-$digits" else digits
}

/** 英文的序数词：1st、2nd、3rd、4th */
private fun ordinal(value: Int): String {
    val suffix = when {
        value % 100 / 10 == 1 -> "th"
        value % 10 == 1 -> "st"
        value % 10 == 2 -> "nd"
        value % 10 == 3 -> "rd"
        else -> "th"
    }
    return "${value}$suffix"
}

/** moment 的 humanize：把时长写成 a few seconds、3 minutes 这样的说法 */
internal fun humanizeDuration(milliseconds: Long, withSuffix: Boolean = false): String {
    val elapsed = abs(milliseconds)
    val seconds = jsRound(elapsed / 1000.0)
    val minutes = jsRound(elapsed / 60000.0)
    val hours = jsRound(elapsed / 3600000.0)
    val days = jsRound(elapsed / 86400000.0)
    val months = jsRound(daysToMonths(elapsed / 86400000.0))
    val years = jsRound(daysToMonths(elapsed / 86400000.0) / 12)
    val text = when {
        seconds <= 44 -> "a few seconds"
        minutes <= 1 -> "a minute"
        minutes < 45 -> "$minutes minutes"
        hours <= 1 -> "an hour"
        hours < 22 -> "$hours hours"
        days <= 1 -> "a day"
        days < 26 -> "$days days"
        months <= 1 -> "a month"
        months < 11 -> "$months months"
        years <= 1 -> "a year"
        else -> "$years years"
    }
    return when {
        !withSuffix -> text
        milliseconds > 0 -> "in $text"
        else -> "$text ago"
    }
}

private fun daysToMonths(days: Double) = days * 480 / 146097

// JavaScript 的 Math.round
private fun jsRound(value: Double): Long = floor(value + 0.5).toLong()

/** 解析 moment 能识别的常见写法：YYYY-MM-DD、带时间的日期、只有时刻（算作今天）；无法识别时返回 null */
internal fun parseMoment(text: String, today: LocalDate): LocalDateTime? {
    val date = ISO_DATETIME.matchEntire(text)?.groupValues
    val time = ISO_DATETIME.matchEntire(text) ?: CLOCK_TIME.matchEntire(text) ?: return null
    val timeColumn = if (date != null) 4 else 1
    fun part(column: Int) = time.groupValues[column].ifEmpty { "0" }.toInt()
    val year = date?.get(1)?.toInt() ?: today.year
    val month = date?.get(2)?.toInt() ?: today.monthValue
    val day = date?.get(3)?.toInt() ?: today.dayOfMonth
    return try {
        LocalDate.of(year, month, day)
        require(part(timeColumn) < 24 && part(timeColumn + 1) < 60 && part(timeColumn + 2) < 60)
        LocalDateTime(year, month, day, part(timeColumn), part(timeColumn + 1), part(timeColumn + 2))
    } catch (e: DateTimeException) {
        null
    } catch (e: IllegalArgumentException) {
        null
    }
}
