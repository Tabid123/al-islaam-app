package com.alislaam.delivery.service

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.assertFalse
import org.junit.Test

class MaamuusFlowTest {
    @Test
    fun explicitCarrierBalanceRejectionIsFailureNotTimeout() {
        assertTrue(CarrierFailureResponse.isInsufficientBalance("--Maamuus--\nHaraagaagu kuma filna. | OK"))
        assertTrue(CarrierFailureResponse.isInsufficientBalance("HARAAGAAGU KUGUMA FILNA"))
        assertTrue(CarrierFailureResponse.isInsufficientBalance("Insufficient balance"))
        assertFalse(CarrierFailureResponse.isInsufficientBalance("Haraagaagu waa 12 Dollar."))
        assertFalse(CarrierFailureResponse.isInsufficientBalance("Maamuus | OK"))
        assertFalse(CarrierFailureResponse.isInsufficientBalance(""))
        assertFalse(CarrierFailureResponse.isInsufficientBalance(null))
    }

    @Test
    fun wrongPinIsFailureNotDeliveredOrTimeout() {
        assertTrue(CarrierFailureResponse.isWrongPin("--Maamuus--\nPIN-ka aad galisay waa qalad | OK"))
        assertTrue(CarrierFailureResponse.isExplicitFailure("PIN-ka aad galisay waa qalad"))
        assertFalse(CarrierFailureResponse.isWrongPin("PIN-ka geli"))
        assertFalse(CarrierFailureResponse.isWrongPin(null))
    }

    @Test
    fun maamuusUsesLocalReceiverWithoutMenuSuffix() {
        assertEquals("*212*612345678#", Ussd870Flow.triggerCode("+252612345678", "*212*"))
        assertEquals("*212*612345678#", Ussd870Flow.triggerCode("0612345678", "*212*"))
        assertEquals("*212*612345678#", Ussd870Flow.triggerCode("612345678", "*212*"))
        assertEquals(listOf("Data iyo Kuhadal", "Internet iyo kuhadal"), Ussd870Flow.parseMenuPath("*212*612345678#|Data iyo Kuhadal,Internet iyo kuhadal"))
    }

    @Test
    fun maamuusIsInteractive() {
        assertTrue(Ussd870Flow.isFlow870("*212*612345678#|Data iyo Kuhadal,Internet iyo kuhadal"))
        assertEquals("*212*", Ussd870Flow.dialPrefix("*212*612345678#|Data iyo Kuhadal,Internet iyo kuhadal"))
    }
}
