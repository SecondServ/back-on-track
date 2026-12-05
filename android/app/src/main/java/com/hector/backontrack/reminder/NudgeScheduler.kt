package com.hector.backontrack.reminder

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import com.hector.backontrack.AppPrefs
import com.hector.backontrack.MainActivity
import com.hector.backontrack.R
import com.hector.backontrack.net.Api
import com.hector.backontrack.net.Session
import com.hector.backontrack.net.Task
import com.hector.backontrack.widget.TasksWidget
import com.hector.backontrack.widget.WidgetCache
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.temporal.ChronoUnit
import java.util.Calendar

/**
 * 每日轻推：每天上午 10 点，随机挑 1~3 条放了很久还没做的待办推一下（默认 3 条）。
 *
 * 待办和提醒事项是两种东西：设了时间的那些到点会响，而「回国后办张手机卡」
 * 这类没有时间点的，不推一把就会在列表里躺到天荒地老 —— 这正是 PRD 里
 * 「记下来了但不做」那一半痛点。
 *
 * 以前是每隔几天把所有没做完的列成一长串，条数一多反而一条都不看；
 * 现在每天只推一两条，由数据库挑（最久没推过的优先，轮着来），
 * 也由数据库记「今天推过了」—— 有好几台手机时，先到点的那台推，别的不再弹。
 * 挑选规则见 migrations/0027_daily_nudge.sql。
 *
 * 闹钟用不精确的（setAndAllowWhileIdle）：早一小时晚一小时都无所谓，
 * 没必要去占精确闹钟的配额，也更省电。
 */
object NudgeScheduler {

    /** 固定 requestCode —— 待发的轻推永远只有一个 */
    private const val REQUEST = 0x4E55
    private const val NOTIFY_ID = 0x4E56
    /** 检查的时刻：上午 10 点，不会吵到早上和半夜 */
    private const val HOUR = 10

    private fun pendingIntent(ctx: Context): PendingIntent = PendingIntent.getBroadcast(
        ctx, REQUEST,
        Intent(ctx, NudgeReceiver::class.java).setAction("com.hector.backontrack.NUDGE"),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    /** 排下一次；设成「关闭」时顺手把已排的撤掉 */
    fun schedule(ctx: Context) {
        val am = ctx.getSystemService(AlarmManager::class.java) ?: return
        val pi = pendingIntent(ctx)
        if (AppPrefs.nudgePerDay(ctx) <= 0) { am.cancel(pi); return }
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, nextFireAt(), pi)
    }

    fun cancel(ctx: Context) {
        ctx.getSystemService(AlarmManager::class.java)?.cancel(pendingIntent(ctx))
    }

    /** 下一个上午 10 点：今天还没到就今天，过了就明天 */
    private fun nextFireAt(): Long {
        val cal = Calendar.getInstance().apply {
            set(Calendar.HOUR_OF_DAY, HOUR)
            set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
        }
        if (cal.timeInMillis <= System.currentTimeMillis()) cal.add(Calendar.DAY_OF_YEAR, 1)
        return cal.timeInMillis
    }

    /** 记下来几天了，算不出就不写 */
    private fun ageDays(t: Task): Long? = t.createdAt?.let {
        runCatching {
            ChronoUnit.DAYS.between(OffsetDateTime.parse(it).toLocalDate(), LocalDate.now())
        }.getOrNull()
    }

    internal fun notifyPicked(ctx: Context, tasks: List<Task>) {
        Notifications.ensureChannel(ctx)
        val open = PendingIntent.getActivity(
            ctx, REQUEST,
            Intent(ctx, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val first = tasks.first()
        val title = if (tasks.size == 1) {
            ageDays(first)?.let { "这件事记下来 $it 天了" } ?: "这件事还没做"
        } else "这 ${tasks.size} 件事还挂着"
        val body = if (tasks.size == 1) first.title
        else tasks.joinToString("\n") { t ->
            "· ${t.title}" + (ageDays(t)?.let { "（$it 天）" } ?: "")
        }
        val n = Notification.Builder(ctx, Notifications.NUDGE_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title)
            .setContentText(if (tasks.size == 1) first.title else tasks.joinToString("、") { it.title })
            .setStyle(Notification.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setContentIntent(open)
            .build()
        ctx.getSystemService(NotificationManager::class.java)?.notify(NOTIFY_ID, n)
    }

}

/**
 * 每天上午 10 点跑一次：请数据库挑今天要推的待办，挑到了就弹通知。
 *
 * 每一步都打日志。它的失败路径全是静默的（没登录、没网、没有积压的、
 * 今天别的手机已经推过都是「什么都不发生」），不打日志的话，
 * "通知没弹" 这件事根本无从查起 —— 这个项目已经在一模一样的坑里栽过一次。
 */
class NudgeReceiver : BroadcastReceiver() {

    companion object { const val TAG = "BotNudge" }

    override fun onReceive(context: Context, intent: Intent) {
        Log.i(TAG, "轻推检查开始 action=${intent.action}")
        val pending = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val signedIn = Session.restoreInto(context)
                val perDay = AppPrefs.nudgePerDay(context)
                Log.i(TAG, "登录态=$signedIn 每天=$perDay")
                if (signedIn && perDay > 0) {
                    // 每天这一趟顺手让小组件也新鲜一次 ——
                    // 否则用户不开 App，桌面上那几行会一直是旧的
                    TasksWidget.rebuildCache(context)
                    TasksWidget.refresh(context)
                    val picked = Api.pickNudgeTasks(perDay)
                    Log.i(TAG, "挑到 ${picked.size} 条（0 = 没有积压的，或今天别的设备推过了）")
                    if (picked.isNotEmpty()) NudgeScheduler.notifyPicked(context, picked)
                }
            } catch (e: Exception) {
                Log.e(TAG, "轻推失败", e)
            } finally {
                // 不管成没成都要排下一次，否则这条链就此断掉
                NudgeScheduler.schedule(context)
                pending.finish()
            }
        }
    }
}
