import { type Request, type Response, type NextFunction } from "express";
import { AuthService } from "../../services/authService.js";
import { Redis } from "ioredis";
import { createLogger } from "../../lib/logger.js";

export interface AuthenticatedRequest extends Request {
  user?: { userId: string };
}

// Create AuthService once, not per request
let authServiceInstance: AuthService | null = null;

export function createAuthMiddleware(redis: Redis) {
  if (!authServiceInstance) {
    authServiceInstance = new AuthService({ redis });
  }
  const authService = authServiceInstance;
  const logger = createLogger({ level: "info" });

  return (request: AuthenticatedRequest, _response: Response, next: NextFunction): void => {
    const authHeader = request.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      next();
      return;
    }

    const token = authHeader.slice(7);

    // Properly handle async with promise
    const promise = (async () => {
      try {
        const payload = await authService.verifyAccessToken(token);
        if (payload) {
          request.user = { userId: payload.userId };
        }
      } catch (error) {
        // Token verification failed - log but don't block, let routes handle auth requirements
        logger.debug({ err: error }, "Access token verification failed");
      }
    })();

    // Wait for the promise to complete before calling next
    promise.then(() => next()).catch(next);
  };
}

export function requireAuth(request: AuthenticatedRequest, response: Response, next: NextFunction): void {
  if (!request.user) {
    response.status(401).send({ error: "unauthorized", message: "Authentication required" });
    return;
  }
  next();
}

export function optionalAuth(_request: AuthenticatedRequest, _response: Response, next: NextFunction): void {
  next();
}