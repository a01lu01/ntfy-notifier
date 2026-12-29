package app.ntfy.notifier

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AlertNotificationSlotPoolTest {
  @Test
  fun allocatesBoundedWindowAndWrapsAround() {
    val pool = AlertNotificationSlotPool(baseId = 2000, maxActive = 3)

    assertEquals(2000, pool.allocate())
    assertEquals(2001, pool.allocate())
    assertEquals(2002, pool.allocate())
    assertEquals(2000, pool.allocate())
    assertEquals(2001, pool.allocate())
  }

  @Test
  fun defaultWindowStaysBelowSystemCapAndAvoidsReservedIds() {
    val pool = AlertNotificationSlotPool()
    val allocated = (0 until NotificationService.MAX_ACTIVE_ALERTS * 2)
      .map { pool.allocate() }
      .toSet()

    assertEquals(NotificationService.MAX_ACTIVE_ALERTS, allocated.size)
    assertTrue(NotificationService.MAX_ACTIVE_ALERTS <= 20)
    assertTrue(allocated.all { it >= NotificationService.ALERT_ID_BASE })
    assertNotEquals(NotificationService.NOTIFICATION_ID_LATEST, NotificationService.NOTIFICATION_ID_ALERTS_SUMMARY)
    assertTrue(NotificationService.NOTIFICATION_ID_LATEST !in allocated)
    assertTrue(NotificationService.NOTIFICATION_ID_ALERTS_SUMMARY !in allocated)
  }
}
