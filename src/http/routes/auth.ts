import { Router, type Request, type Response, type NextFunction } from "express";
import { AuthService } from "../../services/authService.js";
import { registerBodySchema, loginBodySchema, guestBodySchema, refreshBodySchema, logoutBodySchema } from "../schemas.js";
import { type AuthenticatedRequest, requireAuth } from "../middleware/authMiddleware.js";
import { createLogger } from "../../lib/logger.js";
import { audit, trackLoginFailure, clearLoginFailures } from "../../lib/audit.js";

const logger = createLogger({ level: "info" });

// Extend Request to include validatedBody
interface ValidatedRequest extends Request {
  validatedBody?: unknown;
}

// Combine AuthenticatedRequest and ValidatedRequest
interface AuthenticatedValidatedRequest extends AuthenticatedRequest {
  validatedBody?: unknown;
}

// Validation middleware factory
function validateBody(schema: ReturnType<typeof import("zod").strictObject>) {
  return (request: ValidatedRequest, response: Response, next: NextFunction): void => {
    const result = schema.safeParse(request.body);
    if (!result.success) {
      response.status(400).send({ error: "validation_error", message: "Invalid request body", details: result.error.flatten() });
      return;
    }
    // Replace request.body with validated data
    request.validatedBody = result.data;
    next();
  };
}

// Wrapper to catch async errors and pass to Express error handler
function asyncHandler(fn: (request: ValidatedRequest | AuthenticatedValidatedRequest, response: Response, next: NextFunction) => void | Promise<void>) {
  return (request: Request, response: Response, next: NextFunction): void => {
    Promise.resolve(fn(request as ValidatedRequest | AuthenticatedValidatedRequest, response, next)).catch(next);
  };
}

type RegisterBody = { username: string; password: string };
type LoginBody = { username: string; password: string };
type RefreshBody = { refreshToken: string };
type LogoutBody = { refreshToken: string };

function getValidatedBody<T>(request: ValidatedRequest | AuthenticatedValidatedRequest): T {
  return request.validatedBody as T;
}

export function authRoutes(authService: AuthService): Router {
  const router = Router();

  // Debug middleware to log all requests to this router
  router.use((req, _res, next) => {
    console.log(`[authRoutes] ${req.method} ${req.path}`);
    next();
  });

  router.post("/register", validateBody(registerBodySchema), asyncHandler(async (request: ValidatedRequest, response: Response) => {
    const { username, password } = getValidatedBody<RegisterBody>(request);
    const ip = request.ip ?? "unknown";
    try {
      const tokens = await authService.registerUser(username, password);
      audit.registerSuccess(tokens.accessToken ? "unknown" : "unknown", username, ip);
      // Note: We can't get userId from tokens directly, authService would need to return it
      response.status(201).send(tokens);
    } catch (error) {
      if (error instanceof Error && error.message === "username_taken") {
        audit.registerFailure(username, ip, "username_taken");
        response.status(409).send({ error: "username_taken", message: "Username already taken" });
        return;
      }
      logger.error({ err: error }, "Register error");
      response.status(500).send({ error: "internal_error", message: "Internal server error" });
    }
  }));

  router.post("/login", validateBody(loginBodySchema), asyncHandler(async (request: Request, response: Response) => {
    const { username, password } = getValidatedBody<LoginBody>(request);
    const ip = request.ip ?? "unknown";
    try {
      const tokens = await authService.loginUser(username, password);
      // Clear login failures on success
      clearLoginFailures(ip);
      // Note: We can't get userId from tokens directly
      audit.loginSuccess("unknown", username, ip);
      response.send(tokens);
    } catch (error) {
      if (error instanceof Error && error.message === "invalid_credentials") {
        trackLoginFailure(ip, username);
        audit.loginFailure(username, ip, "invalid_credentials");
        response.status(401).send({ error: "invalid_credentials", message: "Invalid username or password" });
        return;
      }
      logger.error({ err: error }, "Login error");
      response.status(500).send({ error: "internal_error", message: "Internal server error" });
    }
  }));

  router.post("/guest", validateBody(guestBodySchema), asyncHandler(async (_request: Request, response: Response) => {
    const ip = _request.ip ?? "unknown";
    try {
      const tokens = await authService.createGuest();
      audit.guestSuccess("unknown", "guest", ip);
      response.status(201).send(tokens);
    } catch (error) {
      logger.error({ err: error }, "Guest creation error");
      response.status(500).send({ error: "internal_error", message: "Internal server error" });
    }
  }));

  router.post("/refresh", validateBody(refreshBodySchema), asyncHandler(async (request: Request, response: Response) => {
    const { refreshToken } = getValidatedBody<RefreshBody>(request);
    const ip = request.ip ?? "unknown";
    try {
      const tokens = await authService.refreshAccessToken(refreshToken);
      audit.refreshSuccess("unknown", ip);
      response.send(tokens);
    } catch (error) {
      if (error instanceof Error && error.message === "invalid_refresh_token") {
        audit.refreshFailure("unknown", ip, "invalid_refresh_token");
        response.status(401).send({ error: "invalid_refresh_token", message: "Invalid or expired refresh token" });
        return;
      }
      if (error instanceof Error && error.message === "user_not_found") {
        audit.refreshFailure("unknown", ip, "user_not_found");
        response.status(401).send({ error: "user_not_found", message: "User not found" });
        return;
      }
      logger.error({ err: error }, "Token refresh error");
      response.status(500).send({ error: "internal_error", message: "Internal server error" });
    }
  }));

  router.post("/logout", validateBody(logoutBodySchema), requireAuth, asyncHandler(async (request: AuthenticatedValidatedRequest, response: Response) => {
    const { refreshToken } = getValidatedBody<LogoutBody>(request);
    const ip = request.ip ?? "unknown";
    const userId = request.user?.userId ?? "unknown";
    try {
      await authService.logout(refreshToken);
      audit.logout(userId, ip);
      response.send({ ok: true });
    } catch (error) {
      logger.error({ err: error }, "Logout error");
      response.status(500).send({ error: "internal_error", message: "Internal server error" });
    }
  }));

  return router;
}