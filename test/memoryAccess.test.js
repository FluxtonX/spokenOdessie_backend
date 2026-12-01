const test = require("node:test");
const assert = require("node:assert/strict");
const { canUserAccessMemory } = require("../src/services/memoryAccess.service");

function mockPrisma(memory, { viewer, ownerUser, membership, connection, released = false } = {}) {
  return {
    memory: { findUnique: async () => memory },
    user: { findUnique: async () => viewer || { id: "viewer-1", email: "viewer@example.com", googleId: "firebase-viewer" } },
    ...(ownerUser ? { user: { findUnique: async () => viewer || { id: "viewer-1", email: "viewer@example.com", googleId: "firebase-viewer" }, findFirst: async () => ownerUser } } : {}),
    familyMember: { findFirst: async () => membership || null },
    familyConnection: { findFirst: async () => connection || null },
    legacySettings: { findUnique: async () => ({ isReleased: released }) },
  };
}

const baseMemory = (overrides = {}) => ({
  id: "memory-1",
  ownerId: "owner-1",
  privacy: "Private",
  status: "published",
  taggedUserIds: [],
  familyLinks: [],
  isVaultLocked: false,
  unlockAt: null,
  ...overrides,
});

test("memory access allows public published posts and denies unpublished public posts", async () => {
  assert.equal(await canUserAccessMemory({ memoryId: "memory-1", userId: "viewer-1" }, { prisma: mockPrisma(baseMemory({ privacy: "Public" })) }), true);
  assert.equal(await canUserAccessMemory({ memoryId: "memory-1", userId: "viewer-1" }, { prisma: mockPrisma(baseMemory({ privacy: "Public", status: "draft" })) }), false);
});

test("private memory access is limited to the owner and tagged users", async () => {
  const memory = baseMemory({ taggedUserIds: ["tagged-user"] });
  assert.equal(await canUserAccessMemory({ memoryId: memory.id, userId: "owner-1" }, { prisma: mockPrisma(memory) }), true);
  assert.equal(await canUserAccessMemory({ memoryId: memory.id, userId: "tagged-user" }, { prisma: mockPrisma(memory) }), true);
  assert.equal(await canUserAccessMemory({ memoryId: memory.id, userId: "stranger" }, { prisma: mockPrisma(memory) }), false);
});

test("family memory access requires active membership in a linked circle", async () => {
  const memory = baseMemory({ privacy: "Family", familyLinks: [{ familyCircleId: "circle-1" }] });
  const activeMember = mockPrisma(memory, { membership: { id: "member-1" } });
  const inactiveMember = mockPrisma(memory);
  assert.equal(await canUserAccessMemory({ memoryId: memory.id, userId: "viewer-1" }, { prisma: activeMember }), true);
  assert.equal(await canUserAccessMemory({ memoryId: memory.id, userId: "viewer-1" }, { prisma: inactiveMember }), false);
});

test("family-circle links do not grant access to memories marked private", async () => {
  const memory = baseMemory({ privacy: "Private", familyLinks: [{ familyCircleId: "circle-1" }] });
  const prisma = mockPrisma(memory, { membership: { id: "member-1" } });
  assert.equal(await canUserAccessMemory({ memoryId: memory.id, userId: "viewer-1" }, { prisma }), false);
});

test("family connections can access family posts without a linked circle", async () => {
  const memory = baseMemory({ privacy: "Family", ownerId: "owner@example.com" });
  const prisma = mockPrisma(memory, { ownerUser: { id: "owner-1" }, connection: { id: "connection-1" } });
  assert.equal(await canUserAccessMemory({ memoryId: memory.id, userId: "viewer-1" }, { prisma }), true);
});

test("locked, archived, and removed memories follow their access restrictions", async () => {
  const locked = baseMemory({ isVaultLocked: true, unlockAt: new Date("2030-01-01T00:00:00.000Z"), taggedUserIds: ["viewer-1"] });
  assert.equal(await canUserAccessMemory({ memoryId: locked.id, userId: "viewer-1", now: new Date("2029-01-01T00:00:00.000Z") }, { prisma: mockPrisma(locked) }), false);
  assert.equal(await canUserAccessMemory({ memoryId: locked.id, userId: "viewer-1", now: new Date("2029-01-01T00:00:00.000Z") }, { prisma: mockPrisma(locked, { released: true }) }), true);
  assert.equal(await canUserAccessMemory({ memoryId: "memory-1", userId: "viewer-1" }, { prisma: mockPrisma(baseMemory({ status: "archived", taggedUserIds: ["viewer-1"] })) }), true);
  assert.equal(await canUserAccessMemory({ memoryId: "memory-1", userId: "owner-1" }, { prisma: mockPrisma(baseMemory({ status: "removed" })) }), false);
});

