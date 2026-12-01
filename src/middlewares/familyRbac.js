const prisma = require("../config/prisma");
const { resolveMemoryAccess } = require("../services/memoryAccess.service");

/**
 * Centralized server-side RBAC middleware for Family Spaces / Circles.
 * Enforces role-based permissions (ADMIN, ADULT_MEMBER, CONTRIBUTOR, RESTRICTED_MINOR, GUEST)
 * and active membership status on backend API routes.
 */
const requireFamilyRole = (allowedRoles = []) => {
  return async (req, res, next) => {
    try {
      const userId = req.user?.id || req.user?.uid;
      if (!userId) {
        return res.status(401).json({
          success: false,
          message: "Authentication required.",
        });
      }

      const familyCircleId =
        req.params.familyCircleId ||
        req.params.id ||
        req.body?.familyCircleId ||
        req.query?.familyCircleId;

      if (!familyCircleId) {
        return res.status(400).json({
          success: false,
          message: "Family circle ID is required for access verification.",
        });
      }

      // Query membership
      const member = await prisma.familyMember.findFirst({
        where: {
          familyCircleId,
          userId,
        },
      });

      if (!member) {
        return res.status(403).json({
          success: false,
          message: "Access denied. You are not a member of this Family Space.",
        });
      }

      if (member.status === "SUSPENDED") {
        return res.status(403).json({
          success: false,
          message: "Access denied. Your Family Space membership is suspended.",
        });
      }

      // ADMIN always has full administrative rights
      if (member.role === "ADMIN") {
        req.familyMember = member;
        return next();
      }

      // Check allowed roles if specified (map legacy MEMBER or null role to ADULT_MEMBER for backwards compatibility)
      const effectiveRole = (member.role === "MEMBER" || !member.role) ? "ADULT_MEMBER" : member.role;
      if (allowedRoles.length > 0 && !allowedRoles.includes(member.role) && !allowedRoles.includes(effectiveRole)) {
        return res.status(403).json({
          success: false,
          message: `Access denied. Requires one of the following roles: ${allowedRoles.join(", ")}`,
        });
      }

      req.familyMember = member;
      next();
    } catch (error) {
      console.error("Family RBAC error:", error);
      return res.status(500).json({
        success: false,
        message: "Failed to verify family access permissions.",
      });
    }
  };
};

/**
 * Ensures user is either the original owner of a memory OR has active membership
 * in a Family Space where the memory has been linked.
 */
const requireMemoryAccess = async (req, res, next) => {
  try {
    const userId = req.user?.id || req.user?.uid;
    const memoryId = req.params.memoryId || req.params.id;

    if (!userId || !memoryId) {
      return res.status(400).json({
        success: false,
        message: "User ID and Memory ID are required.",
      });
    }

    const access = await resolveMemoryAccess({ memoryId, userId });
    if (!access.exists) {
      return res.status(404).json({
        success: false,
        message: "Memory not found.",
      });
    }
    if (!access.allowed) {
      return res.status(403).json({
        success: false,
        message: "Access denied to this memory.",
      });
    }
    req.memory = access.memory;
    return next();
  } catch (error) {
    console.error("Memory access check error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to verify memory access permissions.",
    });
  }
};

module.exports = {
  requireFamilyRole,
  requireMemoryAccess,
};
