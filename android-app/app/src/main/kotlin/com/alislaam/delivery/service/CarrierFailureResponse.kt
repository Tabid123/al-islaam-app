package com.alislaam.delivery.service

/** Explicit carrier rejections are failures, never ambiguous timeouts or success. */
object CarrierFailureResponse {
    private val insufficientBalance = Regex(
        """\bharaag(?:g)?(?:aagu|a)\s+(?:kuma|kuguma)\s+filna(?:n)?\b|\b(?:your balance is insufficient|insufficient balance|insufficient funds)\b""",
        RegexOption.IGNORE_CASE
    )
    private val wrongPin = Regex(
        """\bpin(?:-ka|ka)?\s+(?:aad\s+)?galisay\s+waa\s+qalad\b|\b(?:wrong|incorrect|invalid)\s+pin\b""",
        RegexOption.IGNORE_CASE
    )

    fun isInsufficientBalance(response: String?): Boolean =
        response != null && insufficientBalance.containsMatchIn(response)

    fun isWrongPin(response: String?): Boolean =
        response != null && wrongPin.containsMatchIn(response)

    fun isExplicitFailure(response: String?): Boolean =
        isInsufficientBalance(response) || isWrongPin(response)
}
