import type { MemberRole, MemberStatus } from "@prisma/client";
import type { PublicUser } from "../services/auth.service";

export interface OrganizationContext {
  id: string;
  name: string;
  slug: string;
  isActive: boolean;
}

export interface OrganizationMembershipContext {
  id: string;
  organizationId: string;
  userId: string;
  role: MemberRole;
  status: MemberStatus;
}

declare global {
  namespace Express {
    interface Request {
      user?: PublicUser;
      sessionId?: string;
      organization?: OrganizationContext;
      membership?: OrganizationMembershipContext;
    }
  }
}

export {};
