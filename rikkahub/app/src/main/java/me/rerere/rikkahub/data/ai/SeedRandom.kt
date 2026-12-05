package me.rerere.rikkahub.data.ai

/**
 * SillyTavern 的 getStringHash（cyrb53），返回一个小于 2^53 的整数
 */
internal fun getStringHash(text: String, seed: Int = 0): Double {
    var h1 = 0xdeadbeef.toInt() xor seed
    var h2 = 0x41c6ce57 xor seed
    for (char in text) {
        h1 = (h1 xor char.code) * -1640531535
        h2 = (h2 xor char.code) * 1597334677
    }
    h1 = (h1 xor (h1 ushr 16)) * -2048144789 xor ((h2 xor (h2 ushr 13)) * -1028477387)
    h2 = (h2 xor (h2 ushr 16)) * -2048144789 xor ((h1 xor (h1 ushr 13)) * -1028477387)
    return 4294967296.0 * (2097151 and h2) + (h1.toLong() and 0xffffffffL)
}

/**
 * seedrandom 的默认生成器（3.0.5）：以字符串为种子的 RC4 流，相同的种子得到相同的序列
 */
internal class SeedRandom(seed: String) {
    private val s = IntArray(WIDTH) { it }
    private var i = 0
    private var j = 0

    init {
        // 把种子混进密钥
        val key = IntArray(WIDTH)
        var smear = 0
        seed.indices.forEach { index ->
            smear = smear xor (key[index and MASK] * 19)
            key[index and MASK] = (smear + seed[index].code) and MASK
        }
        var keyLength = seed.length.coerceAtMost(WIDTH)
        if (keyLength == 0) {
            key[0] = 0
            keyLength = 1
        }
        // 用密钥打乱顺序表
        var mix = 0
        for (index in 0 until WIDTH) {
            val temp = s[index]
            mix = (mix + key[index % keyLength] + temp) and MASK
            s[index] = s[mix]
            s[mix] = temp
        }
        // 丢弃最开始的 256 个输出
        next(WIDTH)
    }

    /** 返回 [0, 1) 之间的随机数 */
    fun nextDouble(): Double {
        var numerator = next(CHUNKS).toDouble()
        var denominator = START_DENOMINATOR
        var extra = 0.0
        while (numerator < SIGNIFICANCE) {
            numerator = (numerator + extra) * WIDTH
            denominator *= WIDTH
            extra = next(1).toDouble()
        }
        while (numerator >= OVERFLOW) {
            numerator /= 2
            denominator /= 2
            extra = Math.floor(extra / 2)
        }
        return (numerator + extra) / denominator
    }

    /** 接下来 count 个输出拼成的一个整数，小于 WIDTH 的 count 次方 */
    private fun next(count: Int): Long {
        var result = 0L
        repeat(count) {
            i = (i + 1) and MASK
            val temp = s[i]
            j = (j + temp) and MASK
            s[i] = s[j]
            s[j] = temp
            result = result * WIDTH + s[(s[i] + temp) and MASK]
        }
        return result
    }

    private companion object {
        const val WIDTH = 256
        const val MASK = WIDTH - 1
        const val CHUNKS = 6
        const val START_DENOMINATOR = 281474976710656.0

        // 2^52、2^53
        const val SIGNIFICANCE = 4503599627370496.0
        const val OVERFLOW = 9007199254740992.0
    }
}
