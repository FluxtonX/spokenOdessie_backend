async function resolveMemoryAccess({ memoryId, userId, now = new Date() }, dependencies = {}) {
  const db = dependencies.prisma || require("../config/prisma");
  if (!memoryId || !userId) return { memory: null, exists: false, allowed: false };

  const memory = await db.memory.findUnique({
    where: { id: memoryId },
    include: { familyLinks: true },
  });
  if (!memory) return { memory: null, exists: false, allowed: false };
  if (memory.status === "removed") return { memory, exists: true, allowed: false };

  let owner = memory.ownerId === userId;
  let canonicalOwnerId = owner ? userId : null;
  let viewer = null;
  if (!owner && db.user?.findUnique) {
    viewer = await db.user.findUnique({ where: { id: userId }, select: { id: true, email: true, googleId: true } });
    owner = [viewer?.id, viewer?.email, viewer?.googleId].filter(Boolean).includes(memory.ownerId);
  }
  if (!owner && db.user?.findFirst && memory.ownerId) {
    const ownerUser = await db.user.findFirst({
      where: { OR: [{ id: memory.ownerId }, { email: memory.ownerId }, { googleId: memory.ownerId }] },
      select: { id: true },
    });
    canonicalOwnerId = ownerUser?.id || null;
  } else if (owner) {
    canonicalOwnerId = userId;
  }

  const capsuleLocked = Boolean(memory.isVaultLocked && memory.unlockAt && new Date(memory.unlockAt) > now);
  if (capsuleLocked && !owner) {
    const ownerSettings = await db.legacySettings.findUnique({
      where: { userId: memory.ownerId },
      select: { isReleased: true },
    });
    if (!ownerSettings?.isReleased) return { memory, exists: true, allowed: false };
  }

  if (owner) return { memory, exists: true, allowed: true };
  if (Array.isArray(memory.taggedUserIds) && memory.taggedUserIds.includes(userId)) {
    return { memory, exists: true, allowed: true };
  }
  if (memory.status === "archived") return { memory, exists: true, allowed: false };

  const privacy = String(memory.privacy || "").trim().toLowerCase();
  if (privacy === "public") {
    return { memory, exists: true, allowed: memory.status === "published" };
  }
  // A family link must never make a memory explicitly marked Private visible.
  if (!privacy.includes("family")) return { memory, exists: true, allowed: false };

  const circleIds = (memory.familyLinks || []).map((link) => link.familyCircleId).filter(Boolean);
  if (circleIds.length) {
    const membership = await db.familyMember.findFirst({
      where: { familyCircleId: { in: circleIds }, userId, status: "ACTIVE" },
      select: { id: true },
    });
    if (membership) return { memory, exists: true, allowed: true };
  }

  // Family feeds also expose Family and Family Circle posts shared through an
  // accepted FamilyConnection, even when no Family Circle link exists.
  if (["family", "family circle"].includes(privacy) && canonicalOwnerId && db.familyConnection?.findFirst) {
    const connection = await db.familyConnection.findFirst({
      where: {
        OR: [
          { user1Id: canonicalOwnerId, user2Id: userId },
          { user1Id: userId, user2Id: canonicalOwnerId },
        ],
      },
      select: { id: true },
    });
    if (connection) return { memory, exists: true, allowed: true };
  }

  return { memory, exists: true, allowed: false };
}

async function canUserAccessMemory(params, dependencies) {
  const result = await resolveMemoryAccess(params, dependencies);
  return result.allowed;
}

module.exports = { resolveMemoryAccess, canUserAccessMemory };
