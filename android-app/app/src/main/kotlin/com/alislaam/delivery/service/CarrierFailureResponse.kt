package com.alislaam.delivery.service

/** An explicit carrier balance rejection is not an ambiguous/expired USSD session. */
object CarrierFailureResponse {
    private val insufficientBalance = Regex(
        """\bharaag(?:g)?(?:aagu|a)\s+(?:kuma|kuguma)\s+filna(?:n)?\b|\b(?:your balance is insufficient|insufficient balance|insufficient funds)\b""",
        RegexOption.IGNORE_CASE
    )

    fun isInsufficientBalance(response: String?): Boolean =
        response != null && insufficientBalance.containsMatchIn(response)
}
