import { Router } from "express";
import {
  loginController,
  logoutController,
  meController,
  refreshController,
  registerController,
} from "../controllers/auth.controller";
import { requireCsrfProtection } from "../middleware/csrf";
import { authRateLimiter } from "../middleware/rateLimit";
import { requireAuth } from "../middleware/requireAuth";

export const authRouter = Router();

authRouter.post("/register", authRateLimiter, registerController);
authRouter.post("/login", authRateLimiter, loginController);
authRouter.post("/refresh", authRateLimiter, requireCsrfProtection, refreshController);
authRouter.post("/logout", authRateLimiter, requireCsrfProtection, logoutController);
authRouter.get("/me", requireAuth, meController);
