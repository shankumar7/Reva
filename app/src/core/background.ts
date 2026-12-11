// The background task: Android runs it when a silent wake-up arrives, even if the app was closed.
import * as TaskManager from 'expo-task-manager';
import * as Notifications from 'expo-notifications';
import { session } from './session';

const TASK = 'reva-wake';

export function registerBackgroundSync() {
  TaskManager.defineTask<Notifications.NotificationTaskPayload>(TASK, async ({ data }) => {
    if (!data || 'actionIdentifier' in data) return Notifications.BackgroundNotificationTaskResult.NoData; // a tap, not a wake-up
    // Android hands over { notification: null, data: { ...our fields } }, sometimes as a JSON string in data.dataString
    const raw = ((data as any).data ?? {}) as Record<string, unknown>;
    let d: Record<string, unknown> = raw;
    if (typeof raw.dataString === 'string') { try { d = { ...raw, ...JSON.parse(raw.dataString) }; } catch { /* keep raw */ } }
    if (d.wake !== '1' && d.wake !== 1) return Notifications.BackgroundNotificationTaskResult.NoData;
    try {
      await session.backgroundSync(String(d.kind ?? 'calculator'));
      return Notifications.BackgroundNotificationTaskResult.NewData;
    } catch {
      return Notifications.BackgroundNotificationTaskResult.Failed;
    }
  });
  Notifications.registerTaskAsync(TASK).catch(() => { /* this build has no push: nothing to wake */ });
}
