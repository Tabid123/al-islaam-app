package com.alislaam.delivery.worker

import android.content.Context
import android.provider.Settings
import android.provider.Telephony
import android.telephony.SubscriptionManager
import android.util.Log
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.Data
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.alislaam.delivery.api.DeliveryApiClient
import com.alislaam.delivery.data.DeliveryDatabase
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.TimeUnit

/** Durable outgoing proof forwarding; never creates a payment or dials USSD. */
class SomtelConfirmationWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    companion object {
        private const val TAG = "SomtelSmsProof"
        fun isCarrierConfirmation(sender: String, body: String): Boolean {
            val t = body.lowercase()
            val success = t.contains("ku guulaysatay") || t.contains("ku guuleysatay")
            return success && when (sender.trim().lowercase()) {
                "reseller" -> t.contains("lambarkan") && t.contains("u wareejiso")
                "somtel" -> t.contains("ugu shubto")
                else -> false
            }
        }
        fun slotForSubscription(context: Context, subscriptionId: Int): Int? {
            if (subscriptionId < 0) return null
            return try {
                val manager = context.getSystemService(Context.TELEPHONY_SUBSCRIPTION_SERVICE) as SubscriptionManager
                manager.activeSubscriptionInfoList?.firstOrNull { it.subscriptionId == subscriptionId }?.simSlotIndex
                    ?.takeIf { it in 0..1 }?.plus(1)
            } catch (_: Exception) { null }
        }
        fun enqueue(context: Context, sender: String, body: String, timestamp: Long, slot: Int) {
            if (!isCarrierConfirmation(sender, body) || timestamp <= 0L || slot !in 1..2 || body.length > 800) return
            val id = Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID) ?: return
            val name = UUID.nameUUIDFromBytes(("$id|$slot|$timestamp|"+sender.trim().lowercase()+"|"+body).toByteArray()).toString()
            val input = Data.Builder().putString("sender", sender.trim()).putString("body", body)
                .putLong("received_at", timestamp).putInt("slot", slot).putString("id", name).build()
            val request = OneTimeWorkRequestBuilder<SomtelConfirmationWorker>()
                .setInputData(input)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS).build()
            WorkManager.getInstance(context.applicationContext).enqueueUniqueWork("somtel-proof-"+name, ExistingWorkPolicy.KEEP, request)
        }
        fun scanRecentInbox(context: Context) {
            try {
                val cutoff = System.currentTimeMillis() - TimeUnit.HOURS.toMillis(3)
                context.contentResolver.query(Telephony.Sms.Inbox.CONTENT_URI,
                    arrayOf(Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE, Telephony.Sms.SUBSCRIPTION_ID),
                    "${Telephony.Sms.DATE} >= ?", arrayOf(cutoff.toString()), "${Telephony.Sms.DATE} DESC")?.use { c ->
                    var count = 0
                    while (c.moveToNext() && count++ < 250) {
                        val sender = c.getString(0) ?: continue
                        val body = c.getString(1) ?: continue
                        if (!isCarrierConfirmation(sender, body)) continue
                        val slot = slotForSubscription(context, c.getInt(3)) ?: continue
                        enqueue(context, sender, body, c.getLong(2), slot)
                    }
                }
            } catch (e: Exception) { Log.w(TAG, "Carrier inbox recovery unavailable", e) }
        }
    }

    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val sender = inputData.getString("sender").orEmpty()
        val body = inputData.getString("body").orEmpty()
        val receivedAt = inputData.getLong("received_at", 0)
        val slot = inputData.getInt("slot", 0)
        if (!isCarrierConfirmation(sender, body) || receivedAt <= 0L || slot !in 1..2) return@withContext Result.failure()
        val deviceId = Settings.Secure.getString(applicationContext.contentResolver, Settings.Secure.ANDROID_ID)
            ?: return@withContext Result.failure()
        // The exact queue must also exist on this device. Never search the server
        // by receiver alone; overlapping local attempts are deliberately ambiguous.
        val receiverPattern = if (sender.trim().equals("reseller", true))
            Regex("""lambarkan\s+(?:252)?(\d{9})\s+u\s+wareejiso""", RegexOption.IGNORE_CASE)
        else Regex("""ugu\s+shubto\s+(?:252)?(\d{9})""", RegexOption.IGNORE_CASE)
        val receiver = receiverPattern.find(body)?.groupValues?.get(1)
            ?: return@withContext Result.failure()
        val candidates = DeliveryDatabase.getInstance(applicationContext).deliveryTaskDao().getRecentTasks().filter { task ->
            task.providerName.equals("somtel", true) &&
                task.receiverPhone.filter { it.isDigit() }.takeLast(9) == receiver &&
                receivedAt - task.createdAt in 0L..150000L
        }
        if (candidates.size != 1) return@withContext if (candidates.isEmpty() && runAttemptCount < 3) Result.retry() else Result.success()
        val payload = JSONObject().apply {
            put("queue_id", candidates.single().id)
            put("device_id", deviceId); put("sim_slot", slot)
            put("sender", sender); put("sms_body", body); put("received_at", receivedAt)
        }
        val token = DeliveryApiClient().getAnonKey()
        try {
            val request = Request.Builder()
                .url("https://iwdtpouuxbzqhcqhujfv.supabase.co/functions/v1/confirm-somtel-sms")
                .addHeader("Authorization", "Bearer $token").addHeader("apikey", token)
                .post(payload.toString().toRequestBody("application/json".toMediaType())).build()
            DeliveryApiClient.sharedHttpClient.newCall(request).execute().use { response ->
                if (response.isSuccessful) {
                    val result = JSONObject(response.body?.string().orEmpty())
                    val reason = result.optString("reason")
                    if (reason in setOf("no_exact_delivery","unknown_somtel_device","queue_changed") && runAttemptCount < 3) Result.retry()
                    else Result.success()
                }
                else if ((response.code == 429 || response.code >= 500) && runAttemptCount < 8) Result.retry()
                else Result.failure()
            }
        } catch (e: Exception) {
            if (runAttemptCount < 8) Result.retry() else Result.failure()
        }
    }
}
