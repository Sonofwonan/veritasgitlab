import type { Pool } from "pg";
import { clearChatForUser } from "./chat";
import { clearNotificationsForUser } from "./notifications";
import {
  getExpiredSessionCutoffForUser,
  getExpiredSessionCutoffsForAllUsers,
} from "./security/store";

export async function clearUserSessionArtifacts(
  pool: Pool,
  userId: number,
  createdAtOrBefore?: Date | string,
): Promise<{ deletedChat: number; deletedNotifications: number }> {
  const [deletedChat, deletedNotifications] = await Promise.all([
    clearChatForUser(pool, userId, createdAtOrBefore),
    clearNotificationsForUser(pool, userId, createdAtOrBefore),
  ]);
  return { deletedChat, deletedNotifications };
}

export async function cleanupIfUserSessionExpired(pool: Pool, userId: number): Promise<boolean> {
  const cutoff = await getExpiredSessionCutoffForUser(userId);
  if (!cutoff) return false;
  await clearUserSessionArtifacts(pool, userId, cutoff);
  return true;
}

export async function purgeAllExpiredSessionArtifacts(pool: Pool): Promise<number> {
  const cutoffs = await getExpiredSessionCutoffsForAllUsers();
  if (cutoffs.size === 0) return 0;
  let totalDeleted = 0;
  for (const [userId, cutoff] of cutoffs.entries()) {
    const res = await clearUserSessionArtifacts(pool, userId, cutoff);
    totalDeleted += res.deletedChat + res.deletedNotifications;
  }
  return totalDeleted;
}
